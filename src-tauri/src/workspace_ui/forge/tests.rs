//! Each service against a small local server that answers as its documentation says.
use super::*;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[derive(Clone, Debug)]
struct Asked {
    method: String,
    /// Path and query, decoded.
    path: String,
    headers: String,
    body: Value,
}

struct Server {
    web: String,
    asked: Arc<Mutex<Vec<Asked>>>,
}

/// `METHOD path` with an optional `?part` of the query, the answer, and extra headers.
type Route = (&'static str, Value, &'static str);

impl Server {
    async fn start(routes: Vec<Route>) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let web = format!("http://{}", listener.local_addr().unwrap());
        let asked: Arc<Mutex<Vec<Asked>>> = Default::default();
        let (log, own) = (asked.clone(), web.clone());
        let routes = Arc::new(routes);
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let (log, routes, own) = (log.clone(), routes.clone(), own.clone());
                tokio::spawn(async move {
                    let mut bytes = Vec::new();
                    let mut chunk = [0u8; 8192];
                    let (head, length) = loop {
                        let read = stream.read(&mut chunk).await.unwrap_or(0);
                        if read == 0 {
                            return;
                        }
                        bytes.extend_from_slice(&chunk[..read]);
                        if let Some(end) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                            let head = String::from_utf8_lossy(&bytes[..end]).into_owned();
                            let length = head
                                .lines()
                                .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap()))
                                .unwrap_or(0);
                            break (head, end + 4 + length);
                        }
                    };
                    while bytes.len() < length {
                        let read = stream.read(&mut chunk).await.unwrap_or(0);
                        if read == 0 {
                            return;
                        }
                        bytes.extend_from_slice(&chunk[..read]);
                    }
                    let start = head.len() + 4;
                    let mut words = head.split_whitespace();
                    let method = words.next().unwrap().to_string();
                    let path = decode(&words.next().unwrap().replace('+', " "));
                    let body = serde_json::from_slice(&bytes[start..length]).unwrap_or(Value::Null);
                    log.lock().unwrap().push(Asked { method: method.clone(), path: path.clone(), headers: head, body });
                    let (bare, query) = path.split_once('?').unwrap_or((&path, ""));
                    let found = routes.iter().find(|(route, ..)| {
                        let (verb, wanted) = route.split_once(' ').unwrap();
                        let (wanted, part) = wanted.split_once('?').unwrap_or((wanted, ""));
                        verb == method && wanted == bare && query.contains(part)
                    });
                    let (status, answer, extra) = match found {
                        Some((_, answer, extra)) => (extra.split_once('|').map_or("200 OK", |(s, _)| s), answer.clone(), extra.split_once('|').map_or(*extra, |(_, e)| e)),
                        None => ("404 Not Found", json!({ "message": "no such route" }), ""),
                    };
                    let text = answer.as_str().map(String::from).unwrap_or_else(|| answer.to_string()).replace("{web}", &own);
                    let extra = extra.replace("{web}", &own);
                    let extra = if extra.is_empty() { extra } else { format!("{extra}\r\n") };
                    let reply = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n{extra}\r\n{text}", text.len());
                    let _ = stream.write_all(reply.as_bytes()).await;
                });
            }
        });
        Self { web, asked }
    }

    fn cx(&self, kind: Kind, path: &str) -> Cx {
        let base = match kind {
            Kind::Bitbucket | Kind::Origin | Kind::Linear => self.web.clone(),
            _ => kind.api_base(&self.web),
        };
        Cx {
            root: String::new(),
            place: Place { kind, web: self.web.clone(), path: path.into() },
            remote: "origin".into(),
            api: Api { label: kind.label(), base, auth: Auth::Bearer("secret".into()) },
            login: Some("me".into()),
            binding: None,
        }
    }

    fn tracker(&self, kind: Kind, scope: &str, key: &str) -> Cx {
        let mut cx = self.cx(kind, scope);
        cx.binding = Some(connections::Binding {
            id: "b".into(), connection: "c".into(), scope: scope.into(), key: key.into(), name: "Engine".into(), url: "https://x.test".into(),
        });
        cx
    }

    /// Everything that was written, as `METHOD path body`.
    fn writes(&self) -> Vec<String> {
        let asked = self.asked.lock().unwrap();
        asked.iter().filter(|a| a.method != "GET").map(|a| format!("{} {} {}", a.method, a.path, a.body)).collect()
    }
}

fn action(value: Value) -> GitAction {
    serde_json::from_value(value).unwrap()
}

async fn ok(cx: &Cx, request: Value) -> Value {
    run(cx, action(request.clone())).await.unwrap_or_else(|e| panic!("{request}: {e}"))
}

fn place_of(url: &str) -> Option<(Kind, String, String)> {
    place(url, &[]).map(|p| (p.kind, p.web.clone(), p.path))
}

#[test]
fn a_git_address_names_its_service() {
    for (url, kind, web, path) in [
        ("https://github.com/o/r.git", Kind::GitHub, "https://github.com", "o/r"),
        ("git@gitlab.com:group/sub/app.git", Kind::GitLab, "https://gitlab.com", "group/sub/app"),
        ("https://me@gitlab.com/o/r", Kind::GitLab, "https://gitlab.com", "o/r"),
        ("ssh://git@gitlab.corp.com:2222/o/r.git", Kind::GitLab, "https://gitlab.corp.com", "o/r"),
        ("https://codeberg.org/o/r", Kind::Forgejo, "https://codeberg.org", "o/r"),
        ("https://git.corp.com:3000/x", Kind::GitHub, "", ""),
        ("https://gitea.corp.com:3000/base/o/r.git", Kind::Forgejo, "https://gitea.corp.com:3000/base", "o/r"),
        ("git@bitbucket.org:team/app.git", Kind::Bitbucket, "https://bitbucket.org", "team/app"),
        ("https://bitbucket.corp.com/scm/PROJ/app.git", Kind::BitbucketServer, "https://bitbucket.corp.com", "PROJ/app"),
        ("ssh://git@bitbucket.corp.com:7999/~kim/app.git", Kind::BitbucketServer, "https://bitbucket.corp.com", "~kim/app"),
        ("git@ssh.dev.azure.com:v3/acme/Web%20Shop/app", Kind::Azure, "https://dev.azure.com/acme", "Web Shop/app"),
        ("https://git.cafe/o/r.git", Kind::GitCafe, "https://git.cafe", "o/r"),
        ("https://origin.cursor.com/o/r.git", Kind::Origin, "https://origin.cursor.com", "o/r"),
        ("https://source.tanstack.com/@o/r.git", Kind::TanStack, "https://source.tanstack.com", "o/r"),
    ] {
        let expected = (!web.is_empty()).then(|| (kind, web.to_string(), path.to_string()));
        assert_eq!(place_of(url), expected, "{url}");
    }
    // Any other server stays with the GitHub CLI, which may know it.
    for url in ["git@github.corp.com:o/r.git", "/home/me/repo", "C:\\repo", "https://example.com/o/r", "https://gitlab.com/../x"] {
        assert!(place_of(url).is_none_or(|(kind, ..)| kind != Kind::GitLab), "{url}");
    }
}

#[test]
fn a_saved_account_names_a_server_that_gives_no_hint() {
    let saved = [
        connections::Connection::at(Kind::GitLab, "https://code.corp.com/gitlab"),
        connections::Connection::at(Kind::Forgejo, "https://git.corp.com"),
    ];
    let at = |url: &str| place(url, &saved).map(|p| (p.kind, p.web.clone(), p.path.clone(), p.url()));
    let app = Some((Kind::GitLab, "https://code.corp.com/gitlab".into(), "o/r".into(), "https://code.corp.com/gitlab/o/r".into()));
    assert_eq!(at("https://code.corp.com/gitlab/o/r.git"), app);
    assert_eq!(at("git@code.corp.com:o/r.git"), app);
    assert_eq!(at("git@git.corp.com:o/r.git").unwrap().0, Kind::Forgejo);
    // The same machine on another port is another server.
    assert!(at("https://git.corp.com:8443/o/r.git").is_none());
}

#[tokio::test]
async fn a_token_never_follows_a_redirect_to_another_server() {
    let other = Server::start(vec![("GET /stolen", json!({}), "")]).await;
    let to_other: &'static str = Box::leak(format!("302 Found|Location: {}/stolen", other.web).into_boxed_str());
    let server = Server::start(vec![
        ("GET /api/v4/user", json!({}), to_other),
        ("GET /api/v4/near", json!({}), "302 Found|Location: {web}/api/v4/here"),
        ("GET /api/v4/here", json!({ "ok": 1 }), ""),
        ("GET /api/v4/page", json!("<html>Sign in</html>"), ""),
        ("GET /api/v4/denied", json!({ "message": "401 Unauthorized" }), "401 Unauthorized|X: y"),
    ])
    .await;
    let cx = server.cx(Kind::GitLab, "o/r");
    assert!(cx.api.get("/user", &[]).await.unwrap_err().contains("redirected to another address"));
    assert!(other.asked.lock().unwrap().is_empty());
    assert_eq!(cx.api.get("/near", &[]).await.unwrap()["ok"], 1);
    assert!(cx.api.get("/page", &[]).await.unwrap_err().contains("did not answer with data"));
    assert!(cx.api.get("/denied", &[]).await.unwrap_err().contains("Reconnect it in Settings"));
    let headers = server.asked.lock().unwrap()[0].headers.to_ascii_lowercase();
    assert!(headers.contains("authorization: bearer secret") && headers.contains("user-agent: lm-code-desktop"));
    let mut open = cx.clone();
    open.api.auth = Auth::None;
    assert!(open.api.get("/denied", &[]).await.unwrap_err().starts_with("Connect GitLab"));
}

#[test]
fn a_label_is_taken_out_of_the_search() {
    let filter = |text: &str| Filter::new("open", Some(text.into()), None, None).unwrap();
    let both = filter("label:\"needs triage\" crash  on start");
    assert_eq!((both.label.as_deref(), both.search.as_deref()), (Some("needs triage"), Some("crash on start")));
    let plain = filter("crash");
    assert_eq!((plain.label.as_deref(), plain.search.as_deref()), (None, Some("crash")));
    let rows = json!({ "issues": [{ "labels": [{ "name": "Needs triage" }] }, { "labels": [] }] });
    assert_eq!(both.narrow(rows.clone(), "issues")["issues"].as_array().unwrap().len(), 1);
    assert_eq!(plain.narrow(rows, "issues")["issues"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn gitlab_reads_and_writes() {
    let issue = json!({ "iid": 7, "title": "Broken", "state": "opened", "web_url": "https://g/i/7", "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-02T00:00:00Z", "author": { "username": "kim" }, "assignees": [{ "id": 1, "username": "kim" }],
        "labels": ["bug"], "user_notes_count": 1, "description": "It breaks" });
    let pull = json!({ "iid": 3, "title": "Draft: Fix", "state": "opened", "draft": true, "web_url": "https://g/m/3", "sha": "abc123",
        "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-02T00:00:00Z", "author": { "username": "kim" }, "labels": [],
        "source_branch": "fix", "target_branch": "main", "source_project_id": 9, "target_project_id": 9, "project_id": 9,
        "detailed_merge_status": "mergeable", "changes_count": "1", "head_pipeline": { "id": 5, "project_id": 9 } });
    let base = "/api/v4/projects/o/r";
    let route = |text: &str| -> &'static str { Box::leak(text.replace("{p}", base).into_boxed_str()) };
    let server = Server::start(vec![
        (route("GET {p}/issues?per_page=1&"), json!([]), "x-total: 4"),
        (route("GET {p}/issues?state=opened&order_by"), json!([issue]), "x-next-page: 2"),
        (route("GET {p}/issues?per_page=1"), json!([]), "x-total: 4"),
        (route("GET {p}/issues/7"), issue.clone(), ""),
        (route("GET {p}/issues/7/notes"), json!([
            { "id": 1, "body": "Me too", "system": false, "author": { "username": "lee" }, "created_at": "2026-01-01T01:00:00Z" },
            { "id": 2, "body": "assigned to @kim", "system": true, "author": { "username": "kim" }, "created_at": "2026-01-01T02:00:00Z" },
        ]), ""),
        (route("GET {p}/issues/7/award_emoji"), json!([{ "id": 11, "name": "thumbsup", "user": { "username": "me" } }]), ""),
        (route("GET {p}/labels"), json!([{ "name": "bug", "color": "#d9534f", "description": null }]), ""),
        (route("GET {p}/members/all"), json!([{ "id": 1, "username": "kim", "state": "active" }, { "id": 2, "username": "lee", "state": "active" }]), ""),
        (route("PUT {p}/issues/7"), json!({}), ""),
        (route("POST {p}/issues/7/award_emoji"), json!({}), ""),
        (route("DELETE {p}/issues/7/award_emoji/11"), json!(""), "204 No Content|X: y"),
        ("GET /api/v4/user", json!({ "username": "me" }), ""),
        (route("GET {p}/merge_requests/3"), pull.clone(), ""),
        (route("GET {p}/merge_requests/3/notes"), json!([]), ""),
        (route("GET {p}/merge_requests/3/commits"), json!([{ "id": "b" , "title": "second" }, { "id": "a", "title": "first" }]), ""),
        (route("GET {p}/merge_requests/3/diffs"), json!([{ "old_path": "a.rs", "new_path": "a.rs", "diff": "@@ -1 +1,2 @@\n-x\n+y\n+z\n" }]), ""),
        (route("GET {p}/merge_requests/3/reviewers"), json!([{ "user": { "id": 2, "username": "lee" }, "state": "requested_changes" }]), ""),
        ("GET /api/v4/projects/9/pipelines/5/jobs", json!([{ "name": "test", "status": "failed" }, { "name": "lint", "status": "failed", "allow_failure": true }]), ""),
        (route("PUT {p}/merge_requests/3"), json!({}), ""),
        (route("PUT {p}/merge_requests/3/merge"), json!({}), ""),
    ])
    .await;
    let cx = server.cx(Kind::GitLab, "o/r");
    let page = ok(&cx, json!({ "action": "ghIssues" })).await;
    assert_eq!((page["issues"][0]["number"].as_u64(), page["next"].as_str()), (Some(7), Some("2")));
    assert_eq!(page["counts"]["open"], 4);
    let found = ok(&cx, json!({ "action": "ghIssueDetail", "number": 7 })).await["issue"].clone();
    assert_eq!((&found["body"], &found["labels"][0]["color"]), (&json!("It breaks"), &json!("d9534f")));
    assert_eq!((found["comments"].as_array().unwrap().len(), &found["events"][0]["text"]), (1, &json!("assigned to @kim")));
    assert_eq!(found["reactions"][0], json!({ "content": "THUMBS_UP", "count": 1, "viewerHasReacted": true }));
    let pull = ok(&cx, json!({ "action": "ghPullRequestDetail", "number": 3 })).await["pullRequest"].clone();
    assert_eq!((&pull["isDraft"], &pull["mergeable"], &pull["reviewDecision"]), (&json!(true), &json!("MERGEABLE"), &json!("CHANGES_REQUESTED")));
    assert_eq!((&pull["additions"], &pull["deletions"], &pull["commits"][0]["messageHeadline"]), (&json!(2), &json!(1), &json!("first")));
    let states: Vec<&Value> = pull["statusCheckRollup"].as_array().unwrap().iter().map(|c| &c["state"]).collect();
    assert_eq!(states, ["FAILURE", "NEUTRAL"]);
    let diff = ok(&cx, json!({ "action": "ghPullRequestDiff", "number": 3 })).await;
    assert!(diff["diff"].as_str().unwrap().starts_with("diff --git a/a.rs b/a.rs\n--- a/a.rs\n+++ b/a.rs\n@@"));
    assert_eq!((&diff["url"], &diff["headRefOid"]), (&pull["url"], &pull["headRefOid"]));
    ok(&cx, json!({ "action": "ghIssueAssignees", "number": 7, "add": ["lee"] })).await;
    ok(&cx, json!({ "action": "ghIssueState", "number": 7, "state": "closed" })).await;
    ok(&cx, json!({ "action": "ghIssueReaction", "subjectId": "issue-7", "content": "THUMBS_UP", "remove": true })).await;
    ok(&cx, json!({ "action": "ghPullRequestState", "number": 3, "state": "ready" })).await;
    ok(&cx, json!({ "action": "ghPullRequestBase", "number": 3, "base": "main" })).await;
    ok(&cx, json!({ "action": "ghPullRequestMerge", "number": 3, "method": "squash", "headOid": "abc123", "confirmed": true })).await;
    assert_eq!(server.writes(), [
        r#"PUT /api/v4/projects/o/r/issues/7 {"assignee_ids":[1,2]}"#,
        r#"PUT /api/v4/projects/o/r/issues/7 {"state_event":"close"}"#,
        "DELETE /api/v4/projects/o/r/issues/7/award_emoji/11 null",
        r#"PUT /api/v4/projects/o/r/merge_requests/3 {"title":"Fix"}"#,
        r#"PUT /api/v4/projects/o/r/merge_requests/3 {"target_branch":"main"}"#,
        r#"PUT /api/v4/projects/o/r/merge_requests/3/merge {"sha":"abc123","should_remove_source_branch":false,"squash":true}"#,
    ]);
    // The project's name is one segment of the address.
    assert!(server.asked.lock().unwrap()[0].headers.contains("/projects/o%2Fr/"));
    for refused in [
        json!({ "action": "ghPullRequestMerge", "number": 3, "method": "rebase", "headOid": "abc123", "confirmed": true }),
        json!({ "action": "ghPullRequestMerge", "number": 3, "method": "squash", "headOid": "abc123", "confirmed": false }),
        json!({ "action": "ghPullRequestReview", "number": 3, "event": "requestChanges", "body": "No" }),
        json!({ "action": "ghIssueState", "number": 7, "state": "not_planned" }),
    ] {
        assert!(run(&cx, action(refused.clone())).await.is_err(), "{refused}");
    }
}

#[tokio::test]
async fn gitlab_line_comments_are_sent_together_or_not_at_all() {
    let mr = "/api/v4/projects/o/r/merge_requests/3";
    let route = |text: &str| -> &'static str { Box::leak(text.replace("{m}", mr).into_boxed_str()) };
    let note = |kind: &str, position: Value| json!({ "id": 1, "type": kind, "body": "Why?", "author": { "username": "lee" }, "created_at": "2026-01-01T00:00:00Z", "resolvable": true, "resolved": false, "position": position });
    let server = Server::start(vec![
        (route("GET {m}/discussions"), json!([
            { "id": "abc1", "notes": [note("DiffNote", json!({ "position_type": "text", "new_path": "a.rs", "old_path": "a.rs", "new_line": 2, "old_line": null })), { "id": 2, "system": true, "body": "changed this line" }] },
            { "id": "abc2", "notes": [note("DiscussionNote", Value::Null)] },
        ]), ""),
        (route("GET {m}"), json!({ "diff_refs": { "base_sha": "b", "start_sha": "s", "head_sha": "h" } }), ""),
        (route("POST {m}/discussions/abc1/notes"), json!({}), ""),
        (route("PUT {m}/discussions/abc1"), json!({}), ""),
        (route("POST {m}/draft_notes/bulk_publish"), json!(""), "204 No Content|X: y"),
        (route("POST {m}/draft_notes"), json!({ "id": 40 }), ""),
        (route("POST {m}/approve"), json!({}), ""),
    ])
    .await;
    let cx = server.cx(Kind::GitLab, "o/r");
    let found = ok(&cx, json!({ "action": "ghPullRequestThreads", "number": 3 })).await;
    assert_eq!(found["threads"].as_array().unwrap().len(), 1, "a remark about the whole is not a line comment");
    let thread = &found["threads"][0];
    assert_eq!((&thread["id"], &thread["line"], &thread["side"], thread["comments"].as_array().unwrap().len()), (&json!("3/abc1"), &json!(2), &json!("after"), 1));
    ok(&cx, json!({ "action": "ghPullRequestThreadReply", "threadId": "3/abc1", "body": "Because" })).await;
    ok(&cx, json!({ "action": "ghPullRequestThreadResolve", "threadId": "3/abc1", "resolved": true })).await;
    ok(&cx, json!({ "action": "ghPullRequestReview", "number": 3, "event": "approve", "body": "Nice", "comments": [{ "path": "a.rs", "line": 2, "side": "after", "otherLine": 1, "body": "Rename this" }] })).await;
    assert_eq!(server.writes(), [
        r#"POST /api/v4/projects/o/r/merge_requests/3/discussions/abc1/notes {"body":"Because"}"#,
        r#"PUT /api/v4/projects/o/r/merge_requests/3/discussions/abc1 {"resolved":true}"#,
        r#"POST /api/v4/projects/o/r/merge_requests/3/draft_notes {"note":"Rename this","position":{"base_sha":"b","head_sha":"h","new_line":2,"new_path":"a.rs","old_line":1,"old_path":"a.rs","position_type":"text","start_sha":"s"}}"#,
        r#"POST /api/v4/projects/o/r/merge_requests/3/draft_notes {"note":"Nice"}"#,
        "POST /api/v4/projects/o/r/merge_requests/3/draft_notes/bulk_publish {}",
        "POST /api/v4/projects/o/r/merge_requests/3/approve {}",
    ]);
    for refused in [
        json!({ "action": "ghPullRequestThreadReply", "threadId": "../3/abc1", "body": "x" }),
        json!({ "action": "ghPullRequestReview", "number": 3, "event": "requestChanges", "body": "x", "comments": [{ "path": "a.rs", "line": 2, "side": "after", "body": "x" }] }),
        json!({ "action": "ghPullRequestReview", "number": 3, "event": "comment", "comments": [] }),
        json!({ "action": "ghPullRequestReview", "number": 3, "event": "comment", "comments": [{ "path": "a.rs", "line": 0, "side": "after", "body": "x" }] }),
    ] {
        assert!(run(&cx, action(refused.clone())).await.is_err(), "{refused}");
    }
}

#[tokio::test]
async fn forgejo_reads_and_writes() {
    let pull = json!({ "number": 4, "title": "Fix", "state": "open", "html_url": "https://f/p/4", "user": { "login": "kim" }, "labels": [],
        "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z", "mergeable": true, "body": "Text",
        "head": { "ref": "fix", "sha": "beef01", "repo_id": 1 }, "base": { "ref": "main", "repo_id": 1 }, "changed_files": 1, "additions": 2, "deletions": 0 });
    let server = Server::start(vec![
        ("GET /api/v1/repos/o/r/issues?limit=1", json!([]), "x-total-count: 3"),
        ("GET /api/v1/repos/o/r/issues", json!([
            { "number": 1, "title": "A", "state": "open", "html_url": "u", "user": { "login": "kim" }, "labels": [{ "id": 8, "name": "bug", "color": "ff0000" }] },
            { "number": 4, "title": "Fix", "state": "open", "pull_request": { "merged": false } },
        ]), "Link: <x>; rel=\"next\""),
        ("GET /api/v1/repos/o/r/issues/1", json!({ "number": 1, "title": "A", "state": "open", "body": "B", "assignees": [{ "login": "kim" }] }), ""),
        ("GET /api/v1/repos/o/r/issues/1/timeline", json!([
            { "id": 5, "type": "comment", "body": "Hi", "user": { "login": "lee" }, "created_at": "2026-01-01T00:00:00Z" },
            { "id": 6, "type": "label", "body": "1", "user": { "login": "lee" }, "label": { "name": "bug", "color": "ff0000" }, "created_at": "2026-01-01T00:00:00Z" },
            { "id": 7, "type": "unknown_new_kind", "user": { "login": "lee" } },
        ]), ""),
        ("GET /api/v1/repos/o/r/issues/comments/5/reactions", json!([{ "content": "heart", "user": { "login": "lee" } }]), ""),
        ("GET /api/v1/repos/o/r/labels", json!([{ "id": 8, "name": "bug", "color": "ff0000" }]), ""),
        ("POST /api/v1/repos/o/r/issues", json!({ "html_url": "https://f/i/9" }), "201 Created|X: y"),
        ("DELETE /api/v1/repos/o/r/issues/1/labels/8", json!(""), "204 No Content|X: y"),
        ("GET /api/v1/repos/o/r/pulls", json!([pull]), ""),
        ("GET /api/v1/repos/o/r/pulls/4", pull.clone(), ""),
        ("GET /api/v1/repos/o/r/issues/4/timeline", json!([]), ""),
        ("GET /api/v1/repos/o/r/pulls/4/reviews", json!([
            { "id": 1, "state": "REQUEST_CHANGES", "user": { "login": "lee" }, "submitted_at": "2026-01-01T00:00:00Z" },
            { "id": 2, "state": "APPROVED", "user": { "login": "lee" }, "submitted_at": "2026-01-02T00:00:00Z" },
        ]), ""),
        ("GET /api/v1/repos/o/r/commits/beef01/status", json!({ "statuses": [{ "context": "ci", "status": "success", "target_url": "https://ci" }] }), ""),
        ("GET /api/v1/repos/o/r/pulls/4.diff", json!("diff --git a/x b/x\n"), ""),
        ("GET /api/v1/repos/o/r", json!({ "default_branch": "main" }), ""),
        ("POST /api/v1/repos/o/r/pulls/4/merge", json!(""), ""),
        ("POST /api/v1/repos/o/r/pulls", json!({ "html_url": "https://f/p/5" }), ""),
    ])
    .await;
    let cx = server.cx(Kind::Forgejo, "o/r");
    let page = ok(&cx, json!({ "action": "ghIssues", "search": "a b" })).await;
    assert_eq!(page["issues"].as_array().unwrap().len(), 1, "pull requests are not issues");
    assert_eq!((page["next"].as_str(), &page["counts"]["closed"]), (Some("2"), &json!(3)));
    let issue = ok(&cx, json!({ "action": "ghIssueDetail", "number": 1 })).await["issue"].clone();
    assert_eq!((&issue["comments"][0]["reactions"][0]["content"], &issue["events"][0]["kind"]), (&json!("HEART"), &json!("labeled")));
    assert_eq!(issue["events"].as_array().unwrap().len(), 1);
    let pulls = ok(&cx, json!({ "action": "ghPullRequests" })).await;
    assert_eq!((&pulls["pullRequests"][0]["headRefName"], &pulls["next"]), (&json!("fix"), &Value::Null));
    let pull = ok(&cx, json!({ "action": "ghPullRequestDetail", "number": 4 })).await["pullRequest"].clone();
    // The later approval of the same person replaces the request for changes.
    assert_eq!((&pull["reviewDecision"], &pull["mergeStateStatus"]), (&json!("APPROVED"), &json!("CLEAN")));
    assert_eq!(pull["statusCheckRollup"][0]["conclusion"], "SUCCESS");
    assert_eq!(ok(&cx, json!({ "action": "ghPullRequestDiff", "number": 4 })).await["diff"], "diff --git a/x b/x\n");
    let made = ok(&cx, json!({ "action": "ghIssueCreate", "title": "New", "body": "", "labels": ["bug"] })).await;
    assert_eq!(made["url"], "https://f/i/9");
    assert!(run(&cx, action(json!({ "action": "ghIssueCreate", "title": "New", "labels": ["nope"] }))).await.is_err());
    ok(&cx, json!({ "action": "ghIssueLabels", "number": 1, "remove": ["bug"] })).await;
    ok(&cx, json!({ "action": "ghPullRequestMerge", "number": 4, "method": "rebase", "headOid": "beef01", "confirmed": true })).await;
    let new = NewPull { title: "T".into(), body: "B".into(), head: "fix".into(), fork: Some("me/r".into()), base: None, draft: true };
    assert_eq!(forgejo::Forgejo.pull_create(&cx, &new).await.unwrap(), "https://f/p/5");
    assert_eq!(server.writes(), [
        r#"POST /api/v1/repos/o/r/issues {"body":"","labels":[8],"title":"New"}"#,
        "DELETE /api/v1/repos/o/r/issues/1/labels/8 null",
        r#"POST /api/v1/repos/o/r/pulls/4/merge {"Do":"rebase","head_commit_id":"beef01"}"#,
        r#"POST /api/v1/repos/o/r/pulls {"base":"main","body":"B","head":"me:fix","title":"WIP: T"}"#,
    ]);
}

#[tokio::test]
async fn bitbucket_reads_and_writes() {
    let pull = json!({ "id": 2, "title": "Fix", "state": "OPEN", "links": { "html": { "href": "https://b/2" } }, "author": { "nickname": "kim" },
        "source": { "branch": { "name": "fix" }, "commit": { "hash": "abcdef123456" }, "repository": { "full_name": "fork/r" } },
        "destination": { "branch": { "name": "main" } }, "created_on": "2026-01-01T00:00:00Z", "updated_on": "2026-01-02T00:00:00Z",
        "participants": [{ "user": { "nickname": "lee", "uuid": "{1}" }, "approved": true, "state": "approved" }], "summary": { "raw": "Text" } });
    let server = Server::start(vec![
        ("GET /repositories/o/r/pullrequests?fields=size", json!({ "size": 5 }), ""),
        ("GET /repositories/o/r/pullrequests", json!({ "values": [pull], "next": "https://api/next" }), ""),
        ("GET /repositories/o/r/pullrequests/2", pull.clone(), ""),
        ("GET /repositories/o/r/pullrequests/2/comments", json!({ "values": [
            { "id": 1, "content": { "raw": "Nice" }, "user": { "nickname": "lee" }, "created_on": "2026-01-01T00:00:00Z" }, { "id": 2, "deleted": true },
        ] }), ""),
        ("GET /repositories/o/r/pullrequests/2/diffstat", json!({ "values": [
            { "new": { "path": "a" }, "lines_added": 3, "lines_removed": 1, "status": "modified" }, { "old": { "path": "b" }, "lines_added": 0, "lines_removed": 2, "status": "removed" },
        ] }), ""),
        ("GET /repositories/o/r/pullrequests/2/diff", json!(""), "302 Found|Location: {web}/spec"),
        ("GET /spec", json!("diff --git a/a b/a\n"), ""),
        ("POST /repositories/o/r/pullrequests/2/comments", json!({}), ""),
        ("POST /repositories/o/r/pullrequests/2/request-changes", json!({}), ""),
        ("POST /repositories/o/r/pullrequests/2/merge", json!({}), ""),
    ])
    .await;
    let cx = server.cx(Kind::Bitbucket, "o/r");
    let page = ok(&cx, json!({ "action": "ghPullRequests", "search": "say \"hi\"" })).await;
    assert_eq!((page["next"].as_str(), &page["counts"]["merged"]), (Some("2"), &json!(5)));
    let query = server.asked.lock().unwrap().iter().find(|a| a.path.contains("&q=")).unwrap().path.clone();
    assert!(query.contains(r#"q=(state="OPEN") AND (title ~ "say \"hi\"""#), "{query}");
    let pull = ok(&cx, json!({ "action": "ghPullRequestDetail", "number": 2 })).await["pullRequest"].clone();
    assert_eq!((&pull["additions"], &pull["deletions"], &pull["reviewDecision"]), (&json!(3), &json!(3), &json!("APPROVED")));
    assert_eq!((pull["comments"].as_array().unwrap().len(), &pull["mergeable"]), (1, &json!("UNKNOWN")));
    assert_eq!(ok(&cx, json!({ "action": "ghPullRequestDiff", "number": 2 })).await["diff"], "diff --git a/a b/a\n");
    let head = bitbucket::Bitbucket.head(&cx, 2).await.unwrap();
    assert!(!head.same_repository && head.fork_url.unwrap().ends_with("/fork/r.git"));
    ok(&cx, json!({ "action": "ghPullRequestReview", "number": 2, "event": "requestChanges", "body": "Why?" })).await;
    // New commits since the review stop the merge.
    let merge = |oid: &str| json!({ "action": "ghPullRequestMerge", "number": 2, "method": "merge", "headOid": oid, "confirmed": true });
    assert!(run(&cx, action(merge("999999"))).await.unwrap_err().contains("new commits"));
    ok(&cx, merge("abcdef123456")).await;
    assert_eq!(server.writes(), [
        r#"POST /repositories/o/r/pullrequests/2/comments {"content":{"raw":"Why?"}}"#,
        "POST /repositories/o/r/pullrequests/2/request-changes {}",
        r#"POST /repositories/o/r/pullrequests/2/merge {"close_source_branch":false,"merge_strategy":"merge_commit","type":"pullrequest"}"#,
    ]);
    let issues = run(&cx, action(json!({ "action": "ghIssues" }))).await.unwrap_err();
    assert!(issues.contains("does not support issues"));
}

#[tokio::test]
async fn bitbucket_data_center_reads_and_writes() {
    let pull = json!({ "id": 6, "version": 3, "title": "Fix", "state": "OPEN", "open": true, "createdDate": 1767225600000i64, "updatedDate": 1767225600000i64,
        "author": { "user": { "name": "kim" } }, "links": { "self": [{ "href": "https://d/6" }] },
        "reviewers": [{ "user": { "name": "lee" } }],
        "fromRef": { "id": "refs/heads/fix", "displayId": "fix", "latestCommit": "feed01", "repository": { "id": 1 } },
        "toRef": { "displayId": "main", "repository": { "id": 1 } } });
    let base = "/rest/api/1.0/projects/P/repos/r/pull-requests";
    let route = |text: &str| -> &'static str { Box::leak(text.replace("{p}", base).into_boxed_str()) };
    let server = Server::start(vec![
        (route("GET {p}"), json!({ "values": [pull], "isLastPage": false, "nextPageStart": 50 }), ""),
        (route("GET {p}/6"), pull.clone(), ""),
        (route("GET {p}/6/activities"), json!({ "values": [
            { "id": 2, "action": "REVIEWED", "user": { "name": "lee" }, "createdDate": 1767225700000i64 },
            { "id": 1, "action": "COMMENTED", "commentAction": "ADDED", "comment": { "id": 9, "text": "Hm", "author": { "name": "lee" }, "createdDate": 1767225600000i64 } },
        ] }), ""),
        (route("GET {p}/6/changes"), json!({ "values": [{ "path": { "toString": "src/a.rs" } }] }), ""),
        (route("GET {p}/6/merge"), json!({ "canMerge": false, "conflicted": false, "vetoes": [{ "summaryMessage": "Needs approval" }] }), ""),
        (route("GET {p}/6.diff"), json!("diff --git src://src/a.rs dst://src/a.rs\n--- src://src/a.rs\n+++ dst://src/a.rs\n@@ -1 +1 @@\n-a\n+b\n"), ""),
        ("GET /rest/build-status/1.0/commits/feed01", json!({ "values": [{ "state": "INPROGRESS", "key": "ci" }] }), ""),
        ("GET /rest/api/1.0/projects/P/repos/r/settings/pull-requests", json!({ "mergeConfig": { "strategies": [{ "id": "ff", "enabled": true }, { "id": "no-ff", "enabled": false }] } }), ""),
        ("GET /rest/api/1.0/users", json!({ "values": [] }), "X-AUSERNAME: kim%40corp"),
        (route("PUT {p}/6"), json!({}), ""),
        (route("PUT {p}/6/participants/kim@corp"), json!({}), ""),
        (route("POST {p}/6/merge"), json!({}), ""),
    ])
    .await;
    let cx = server.cx(Kind::BitbucketServer, "P/r");
    let page = ok(&cx, json!({ "action": "ghPullRequests", "state": "all" })).await;
    assert_eq!((page["next"].as_str(), &page["pullRequests"][0]["createdAt"]), (Some("50"), &json!("2026-01-01T00:00:00Z")));
    let pull = ok(&cx, json!({ "action": "ghPullRequestDetail", "number": 6 })).await["pullRequest"].clone();
    assert_eq!((&pull["mergeStateStatus"], &pull["reviewDecision"], &pull["files"][0]["additions"]), (&json!("BLOCKED"), &json!("CHANGES_REQUESTED"), &json!(1)));
    assert_eq!((&pull["comments"][0]["body"], &pull["statusCheckRollup"][0]["state"]), (&json!("Hm"), &json!("PENDING")));
    ok(&cx, json!({ "action": "ghPullRequestReview", "number": 6, "event": "approve" })).await;
    ok(&cx, json!({ "action": "ghPullRequestState", "number": 6, "state": "ready" })).await;
    ok(&cx, json!({ "action": "ghPullRequestMerge", "number": 6, "method": "merge", "headOid": "feed01", "confirmed": true })).await;
    let squash = json!({ "action": "ghPullRequestMerge", "number": 6, "method": "squash", "headOid": "feed01", "confirmed": true });
    assert!(run(&cx, action(squash)).await.unwrap_err().contains("does not allow"));
    let writes = server.writes();
    assert!(writes[0].ends_with(r#"/participants/kim@corp {"approved":true,"status":"APPROVED","user":{"name":"kim@corp"}}"#), "{}", writes[0]);
    // Marking it ready keeps its reviewers.
    assert!(writes[1].contains(r#""reviewers":[{"user":{"name":"lee"}}]"#) && writes[1].contains(r#""version":3"#));
    assert!(writes[2].ends_with(r#"/6/merge?version=3 {"strategyId":"ff"}"#), "{}", writes[2]);
}

#[tokio::test]
async fn azure_work_items_are_issues() {
    let item = json!({ "id": 12, "rev": 4, "fields": { "System.Title": "Crash", "System.State": "Active", "System.WorkItemType": "Bug", "System.Tags": "ui; old",
        "System.CreatedBy": { "displayName": "Kim" }, "System.CreatedDate": "2026-01-01T00:00:00Z", "System.ChangedDate": "2026-01-02T00:00:00Z",
        "Microsoft.VSTS.TCM.ReproSteps": "<p>Click <b>it</b></p>" } });
    let types = json!({ "value": [{ "name": "Bug", "states": [
        { "name": "New", "category": "Proposed" }, { "name": "Active", "category": "InProgress" }, { "name": "Shipped", "category": "Completed" }] }] });
    let server = Server::start(vec![
        ("GET /proj/_apis/wit/workitemtypes", types, ""),
        ("POST /proj/_apis/wit/wiql", json!({ "workItems": [{ "id": 12 }, { "id": 11 }] }), ""),
        ("GET /_apis/wit/workitems", json!({ "value": [{ "id": 11, "fields": { "System.Title": "Old", "System.State": "Shipped" } }, item] }), ""),
        ("GET /_apis/wit/workitems/12", item.clone(), ""),
        ("GET /proj/_apis/wit/workItems/12/comments", json!({ "comments": [{ "id": 1, "text": "<div>Same</div>", "createdBy": { "displayName": "Lee" }, "createdDate": "2026-01-02T00:00:00Z" }] }), ""),
        ("GET /_apis/wit/workItems/12/updates", json!({ "value": [{ "rev": 2, "revisedBy": { "displayName": "Lee" },
            "fields": { "System.ChangedDate": { "newValue": "2026-01-02T00:00:00Z" }, "System.State": { "oldValue": "New", "newValue": "Active" } } }] }), ""),
        ("PATCH /_apis/wit/workitems/12", json!({}), ""),
        ("POST /proj/_apis/wit/workitems/$Bug", json!({ "id": 13 }), ""),
    ])
    .await;
    let cx = server.cx(Kind::Azure, "proj/app");
    let page = ok(&cx, json!({ "action": "ghIssues", "state": "open", "search": "it's" })).await;
    let rows = page["issues"].as_array().unwrap();
    assert_eq!((rows[0]["number"].as_u64(), &rows[1]["state"]), (Some(12), &json!("CLOSED")), "the order of the search is kept");
    let query = server.asked.lock().unwrap().iter().find(|a| a.body["query"].to_string().contains("CONTAINS")).unwrap().body["query"].to_string();
    assert!(query.contains("NOT IN ('Shipped')") && query.contains("CONTAINS 'it''s'"), "{query}");
    let issue = ok(&cx, json!({ "action": "ghIssueDetail", "number": 12 })).await["issue"].clone();
    assert_eq!((&issue["body"], &issue["status"], &issue["comments"][0]["body"]), (&json!("Click **it**"), &json!("Active"), &json!("Same")));
    assert_eq!((issue["statuses"].as_array().unwrap().len(), &issue["events"][0]["text"]), (3, &json!("Active")));
    ok(&cx, json!({ "action": "ghIssueState", "number": 12, "state": "closed" })).await;
    ok(&cx, json!({ "action": "ghIssueLabels", "number": 12, "add": ["new"], "remove": ["old"] })).await;
    // A title change leaves an untouched HTML description alone.
    ok(&cx, json!({ "action": "ghIssueEdit", "number": 12, "title": "Crash!", "body": "Click **it**" })).await;
    let made = ok(&cx, json!({ "action": "ghIssueCreate", "title": "T", "body": "B" })).await;
    assert!(made["url"].as_str().unwrap().ends_with("/proj/_workitems/edit/13"));
    let writes: Vec<String> = server.writes().into_iter().filter(|w| !w.contains("wiql")).collect();
    assert!(writes[0].ends_with(r#"[{"op":"add","path":"/fields/System.State","value":"Shipped"}]"#), "{}", writes[0]);
    assert!(writes[1].contains(r#""value":"ui; new""#) && writes[1].contains(r#"{"op":"test","path":"/rev","value":4}"#), "{}", writes[1]);
    assert!(!writes[2].contains("ReproSteps"), "{}", writes[2]);
    let headers = server.asked.lock().unwrap().iter().find(|a| a.method == "PATCH").unwrap().headers.to_ascii_lowercase();
    assert!(headers.contains("content-type: application/json-patch+json"));
}

/// A server repository with a pull request branch, and a clone of it.
async fn repositories() -> (tempfile::TempDir, String, String, String) {
    let dir = tempfile::tempdir().unwrap();
    let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
    let (server, work) = (at("server"), at("work"));
    std::fs::create_dir(&server).unwrap();
    let steps: &[&[&str]] = &[
        &["init", "-b", "main"], &["config", "user.name", "T"], &["config", "user.email", "t@example.com"], &["commit", "--allow-empty", "-m", "base"],
        &["switch", "-c", "fix"], &["commit", "--allow-empty", "-m", "one"],
    ];
    for step in steps {
        git(&server, step).await.unwrap();
    }
    std::fs::write(dir.path().join("server/a.txt"), "hello\n").unwrap();
    git(&server, &["add", "a.txt"]).await.unwrap();
    git(&server, &["commit", "-m", "file"]).await.unwrap();
    let head = git(&server, &["rev-parse", "HEAD"]).await.unwrap().trim().to_string();
    git(&server, &["update-ref", "refs/merge-requests/3/head", &head]).await.unwrap();
    git(&server, &["switch", "main"]).await.unwrap();
    git(dir.path().to_str().unwrap(), &["clone", "--single-branch", &server, &work]).await.unwrap();
    git(&work, &["config", "user.name", "T"]).await.unwrap();
    git(&work, &["config", "user.email", "t@example.com"]).await.unwrap();
    (dir, server, work, head)
}

#[tokio::test]
async fn a_checkout_only_moves_a_branch_forward() {
    let (_dir, server_root, work, head) = repositories().await;
    let pull = |source: u64| json!({ "iid": 3, "state": "opened", "source_branch": "fix", "source_project_id": source, "target_project_id": 9 });
    let own = Server::start(vec![("GET /api/v4/projects/o/r/merge_requests/3", pull(9), "")]).await;
    let mut cx = own.cx(Kind::GitLab, "o/r");
    cx.root = work.clone();
    checkout(&cx, 3).await.unwrap();
    let now = |root: String| async move { (git(&root, &["branch", "--show-current"]).await.unwrap().trim().to_string(), git(&root, &["rev-parse", "HEAD"]).await.unwrap().trim().to_string()) };
    assert_eq!(now(work.clone()).await, ("fix".into(), head.clone()));
    assert_eq!(git(&work, &["config", "branch.fix.remote"]).await.unwrap().trim(), "origin");
    // New commits on the server are taken over; local ones are never thrown away.
    git(&server_root, &["switch", "fix"]).await.unwrap();
    git(&server_root, &["commit", "--allow-empty", "-m", "more"]).await.unwrap();
    git(&server_root, &["switch", "main"]).await.unwrap();
    checkout(&cx, 3).await.unwrap();
    assert_ne!(now(work.clone()).await.1, head);
    git(&work, &["reset", "--hard", &head]).await.unwrap();
    git(&work, &["commit", "--allow-empty", "-m", "mine"]).await.unwrap();
    let mine = now(work.clone()).await;
    assert!(checkout(&cx, 3).await.unwrap_err().contains("its own commits"));
    assert_eq!(now(work.clone()).await, mine);
    // A fork's branch gets a name of its own, so it cannot be mistaken for a local one.
    let fork = Server::start(vec![("GET /api/v4/projects/o/r/merge_requests/3", pull(10), "")]).await;
    let mut cx = fork.cx(Kind::GitLab, "o/r");
    cx.root = work.clone();
    checkout(&cx, 3).await.unwrap();
    assert_eq!(now(work.clone()).await, ("pr-3".into(), head));
}

#[tokio::test]
async fn azure_compares_commits_with_git() {
    let (_dir, _server, work, head) = repositories().await;
    let base = git(&work, &["rev-parse", "HEAD"]).await.unwrap().trim().to_string();
    let pull = json!({ "pullRequestId": 5, "title": "Fix", "status": "active", "sourceRefName": "refs/heads/fix", "targetRefName": "refs/heads/main",
        "creationDate": "2026-01-01T00:00:00Z", "createdBy": { "displayName": "Kim" }, "mergeStatus": "succeeded", "repository": { "project": { "id": "p1" } },
        "reviewers": [{ "id": "r", "displayName": "Lee", "vote": -5 }],
        "lastMergeSourceCommit": { "commitId": head }, "lastMergeTargetCommit": { "commitId": base } });
    let server = Server::start(vec![
        ("GET /proj/_apis/git/repositories/app/pullrequests/5", pull, ""),
        ("GET /proj/_apis/git/repositories/app/pullrequests/5/threads", json!({ "value": [{ "id": 1, "comments": [
            { "id": 1, "content": "Hello", "author": { "displayName": "Lee" }, "publishedDate": "2026-01-01T00:00:00Z", "commentType": "text" },
            { "id": 2, "content": "voted -5", "commentType": "system" }] }] }), ""),
        ("GET /proj/_apis/policy/evaluations?CodeReviewId/p1/5", json!({ "value": [
            { "status": "running", "configuration": { "isBlocking": true, "type": { "displayName": "Build" }, "settings": { "displayName": "CI" } }, "context": { "buildId": 77 } }] }), ""),
    ])
    .await;
    let mut cx = server.cx(Kind::Azure, "proj/app");
    cx.root = work.clone();
    let pull = ok(&cx, json!({ "action": "ghPullRequestDetail", "number": 5 })).await["pullRequest"].clone();
    assert_eq!((&pull["additions"], &pull["files"][0]["path"], &pull["reviewDecision"]), (&json!(1), &json!("a.txt"), &json!("CHANGES_REQUESTED")));
    assert_eq!((&pull["mergeStateStatus"], pull["comments"].as_array().unwrap().len()), (&json!("BLOCKED"), 1));
    assert!(pull["statusCheckRollup"][0]["detailsUrl"].as_str().unwrap().ends_with("buildId=77"));
    let diff = ok(&cx, json!({ "action": "ghPullRequestDiff", "number": 5 })).await;
    assert!(diff["diff"].as_str().unwrap().contains("+hello"));
    // Reading a pull request leaves the checkout and its branches alone.
    assert_eq!(git(&work, &["branch", "--format=%(refname:short)"]).await.unwrap().trim(), "main");
}

#[tokio::test]
async fn jira_reads_and_writes() {
    let status = |name: &str, key: &str| json!({ "name": name, "statusCategory": { "key": key } });
    let item = json!({ "key": "ENG-5", "fields": { "summary": "Slow", "status": status("Doing", "indeterminate"), "created": "2026-01-01T00:00:00.000+0000",
        "updated": "2026-01-01T00:00:00.000+0000", "labels": ["perf"], "assignee": { "displayName": "Kim" },
        "description": { "type": "doc", "content": [{ "type": "mediaSingle" }, { "type": "paragraph", "content": [{ "type": "text", "text": "See" }] }] } } });
    let server = Server::start(vec![
        ("POST /rest/api/3/search/jql", json!({ "issues": [item], "nextPageToken": "n==" }), ""),
        ("POST /rest/api/3/search/approximate-count", json!({ "count": 9 }), ""),
        ("GET /rest/api/3/issue/ENG-5", item.clone(), ""),
        ("GET /rest/api/3/issue/ENG-5/comment", json!({ "comments": [{ "id": "1", "author": { "displayName": "Lee" }, "body": adf::from_markdown("**Yes**"), "created": "2026-01-02T00:00:00.000+0000" }] }), ""),
        ("GET /rest/api/3/issue/ENG-5/changelog", json!({ "values": [{ "author": { "displayName": "Lee" }, "created": "2026-01-02T00:00:00.000+0000",
            "items": [{ "field": "labels", "fromString": "old perf", "toString": "perf new" }] }] }), ""),
        ("GET /rest/api/3/issue/ENG-5/transitions", json!({ "transitions": [{ "id": "31", "to": status("Done", "done") }, { "id": "21", "to": status("Review", "indeterminate") }] }), ""),
        ("POST /rest/api/3/issue/ENG-5/transitions", json!(""), "204 No Content|X: y"),
        ("POST /rest/api/3/issue/ENG-5/comment", json!({}), ""),
        ("PUT /rest/api/3/issue/ENG-5", json!(""), "204 No Content|X: y"),
        ("GET /rest/api/3/issue/createmeta/ENG/issuetypes", json!({ "issueTypes": [{ "id": "1", "name": "Sub-task", "subtask": true }, { "id": "2", "name": "Work" }] }), ""),
        ("POST /rest/api/3/issue", json!({ "key": "ENG-6" }), ""),
    ])
    .await;
    let cx = server.tracker(Kind::Jira, "10001", "ENG");
    let page = ok(&cx, json!({ "action": "ghIssues", "search": "a\"b" })).await;
    assert_eq!((&page["issues"][0]["key"], page["next"].as_str(), &page["counts"]["open"]), (&json!("ENG-5"), Some("n=="), &json!(9)));
    let jql = server.asked.lock().unwrap().iter().find(|a| a.path.ends_with("/jql")).unwrap().body["jql"].as_str().unwrap().to_string();
    assert_eq!(jql, r#"project = "ENG" AND statusCategory != Done AND text ~ "a\"b" ORDER BY updated DESC"#);
    let issue = ok(&cx, json!({ "action": "ghIssueDetail", "number": 5 })).await["issue"].clone();
    assert_eq!((&issue["bodyLocked"], &issue["comments"][0]["body"], &issue["repo"]), (&json!(true), &json!("**Yes**"), &json!("Engine")));
    let kinds: Vec<&Value> = issue["events"].as_array().unwrap().iter().map(|e| &e["kind"]).collect();
    assert_eq!(kinds, ["labeled", "unlabeled"]);
    assert_eq!(issue["statuses"][1], json!({ "id": "31", "name": "Done", "category": "closed" }));
    ok(&cx, json!({ "action": "ghIssueState", "number": 5, "state": "closed" })).await;
    ok(&cx, json!({ "action": "ghIssueState", "number": 5, "state": "status:21" })).await;
    ok(&cx, json!({ "action": "ghIssueLabels", "number": 5, "add": ["x"], "remove": ["perf"] })).await;
    // The attachment in the description would be lost, so only the title may change.
    let edit = |body: &str| json!({ "action": "ghIssueEdit", "number": 5, "title": "Slower", "body": body });
    assert!(run(&cx, action(edit("New text"))).await.unwrap_err().contains("Edit it in Jira"));
    ok(&cx, edit(issue["body"].as_str().unwrap())).await;
    let made = ok(&cx, json!({ "action": "ghIssueCreate", "title": "T", "body": "- a" })).await;
    assert!(made["url"].as_str().unwrap().ends_with("/browse/ENG-6"));
    let writes: Vec<String> = server.writes().into_iter().filter(|w| !w.contains("/search/")).collect();
    assert_eq!(writes[0], r#"POST /rest/api/3/issue/ENG-5/transitions {"transition":{"id":"31"}}"#);
    assert_eq!(writes[1], r#"POST /rest/api/3/issue/ENG-5/transitions {"transition":{"id":"21"}}"#);
    assert_eq!(writes[2], r#"PUT /rest/api/3/issue/ENG-5 {"update":{"labels":[{"add":"x"},{"remove":"perf"}]}}"#);
    assert_eq!(writes[3], r#"PUT /rest/api/3/issue/ENG-5 {"fields":{"summary":"Slower"}}"#);
    assert!(writes[4].contains(r#""issuetype":{"id":"2"}"#) && writes[4].contains("bulletList"), "{}", writes[4]);
    assert!(run(&cx, action(json!({ "action": "ghPullRequests" }))).await.is_err());
}

#[tokio::test]
async fn linear_reads_and_names_its_errors() {
    let issue = json!({ "id": "uuid", "identifier": "ENG-5", "number": 5, "title": "Slow", "url": "https://linear.app/x/issue/ENG-5", "createdAt": "2026-01-01T00:00:00Z",
        "updatedAt": "2026-01-01T00:00:00Z", "state": { "name": "Canceled", "type": "canceled" }, "labels": { "nodes": [{ "name": "perf", "color": "#ff0000" }] } });
    let server = Server::start(vec![("POST /graphql", json!({ "data": { "issues": { "nodes": [issue], "pageInfo": { "hasNextPage": true, "endCursor": "c1" } } } }), "")]).await;
    let cx = server.tracker(Kind::Linear, "team-1", "ENG");
    let page = ok(&cx, json!({ "action": "ghIssues", "state": "closed", "search": "ENG-5" })).await;
    let row = &page["issues"][0];
    assert_eq!((&row["key"], &row["state"], &row["stateReason"], page["next"].as_str()), (&json!("ENG-5"), &json!("CLOSED"), &json!("NOT_PLANNED"), Some("c1")));
    let filter = server.asked.lock().unwrap()[0].body["variables"]["filter"].clone();
    assert_eq!((&filter["team"]["id"]["eq"], &filter["or"][2]["number"]["eq"]), (&json!("team-1"), &json!(5)));
    let refusing = Server::start(vec![("POST /graphql", json!({ "errors": [{ "message": "x", "extensions": { "userPresentableMessage": "Not in this team" } }] }), "")]).await;
    let error = run(&refusing.tracker(Kind::Linear, "team-1", "ENG"), action(json!({ "action": "ghIssueDetail", "number": 5 }))).await.unwrap_err();
    assert_eq!(error, "Linear: Not in this team");
}

#[tokio::test]
async fn cursor_origin_gitcafe_and_tanstack_read_pull_requests() {
    let server = Server::start(vec![
        ("GET /repos/o/r/pulls", json!({ "pullRequests": [{ "number": "8", "title": "Fix", "state": "open", "head": { "ref": "fix" }, "base": { "ref": "main" },
            "webUrl": "https://cursor.com/x", "additions": "12", "author": { "user": { "handle": "kim" } } }], "nextPageToken": "" }), ""),
    ])
    .await;
    let page = ok(&server.cx(Kind::Origin, "o/r"), json!({ "action": "ghPullRequests" })).await;
    let row = &page["pullRequests"][0];
    assert_eq!((&row["number"], &row["additions"], &row["author"]["login"], &page["next"]), (&json!(8), &json!(12), &json!("kim"), &Value::Null));

    let pull = json!({ "id": "p", "number": 2, "title": "Fix", "state": "open", "draft": false, "sourceBranch": "fix", "targetBranch": "main", "headOid": "aa11bb",
        "author": { "kind": "local", "handle": "kim" }, "version": 4, "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z" });
    let server = Server::start(vec![
        ("GET /api/repos/o/r/pulls/2", pull, ""),
        ("GET /api/repos/o/r/pulls/2/comments/", json!({ "items": [], "next": null }), ""),
        ("GET /api/repos/o/r/pulls/2/changes?expectedVersion=4", json!({ "items": [{ "path": "a" }], "next": null }), ""),
        ("POST /api/repos/o/r/pulls/2/diff-files", json!([{ "path": "a", "status": "added", "hunks": [] }]), ""),
        ("GET /api/repos/o/r/commit?refs/heads/main", json!({ "oid": "base01" }), ""),
        ("POST /api/repos/o/r/pulls/2/merge", json!({}), ""),
    ])
    .await;
    let cx = server.cx(Kind::GitCafe, "o/r");
    let pull = ok(&cx, json!({ "action": "ghPullRequestDetail", "number": 2 })).await["pullRequest"].clone();
    assert_eq!((&pull["state"], &pull["changedFiles"]), (&json!("OPEN"), &json!(1)));
    let diff = ok(&cx, json!({ "action": "ghPullRequestDiff", "number": 2 })).await;
    assert_eq!((diff["diff"].as_str(), &diff["url"]), (Some("diff --git a/a b/a\nnew file mode 100644\n"), &pull["url"]));
    ok(&cx, json!({ "action": "ghPullRequestMerge", "number": 2, "method": "squash", "headOid": "aa11bb", "confirmed": true })).await;
    let merge = server.asked.lock().unwrap().last().unwrap().body.clone();
    assert_eq!((&merge["baseOid"], &merge["expectedVersion"], &merge["strategy"]), (&json!("base01"), &json!(4), &json!("squash")));

    let server = Server::start(vec![
        ("GET /api/v1/repos/o/r/issues/3", json!({ "number": 3, "title": "A", "state": "open", "author": "kim", "createdAt": 1767225600000i64, "body": "B", "labels": ["bug"],
            "timeline": [{ "id": 1, "comment": "Hi", "author": "lee", "at": 1767225600000i64 }, { "event": "labeled", "actor": "lee", "at": 1767225600000i64 }] }), ""),
        ("PUT /api/v1/repos/o/r/issues/3/labels", json!({}), ""),
    ])
    .await;
    let cx = server.cx(Kind::TanStack, "o/r");
    let issue = ok(&cx, json!({ "action": "ghIssueDetail", "number": 3 })).await["issue"].clone();
    assert_eq!((&issue["comments"][0]["body"], &issue["events"][0]["kind"], &issue["createdAt"]), (&json!("Hi"), &json!("labeled"), &json!("2026-01-01T00:00:00Z")));
    ok(&cx, json!({ "action": "ghIssueLabels", "number": 3, "add": ["new"], "remove": ["bug"] })).await;
    assert_eq!(server.writes(), [r#"PUT /api/v1/repos/o/r/issues/3/labels {"labels":["new"]}"#]);
}

#[test]
fn every_service_says_what_it_can_do() {
    for kind in Kind::HOSTS.into_iter().chain(Kind::TRACKERS) {
        let can = capabilities(kind);
        assert_eq!(can["pulls"] == true, !Kind::TRACKERS.contains(&kind));
        assert!(can["issues"] == true || can["pulls"] == true, "{kind:?}");
        assert_eq!(serde_json::from_value::<Kind>(json!(kind.id())).unwrap(), kind);
        assert!(!kind.label().is_empty());
    }
}
