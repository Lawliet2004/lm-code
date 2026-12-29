use crate::support::*;
use lmcode_enterprise_server::{db, knowledge};
use reqwest::Method;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

async fn upload(server: &Server, who: &Who, source: &str, files: &[(&str, &str)]) -> Value {
    let mut form = reqwest::multipart::Form::new();
    for (name, text) in files {
        form = form.part("file", reqwest::multipart::Part::bytes(text.as_bytes().to_vec()).file_name(name.to_string()));
    }
    let response = server.request(who, Method::POST, &format!("/v1/knowledge/sources/{source}/documents")).multipart(form).send().await.unwrap();
    assert_eq!(response.status(), 200, "{}", response.text().await.unwrap());
    response.json().await.unwrap()
}

async fn titles(server: &Server, who: &Who, query: Value) -> Vec<String> {
    let value = server.ok(who, Method::POST, "/v1/knowledge/search", query).await;
    assert_eq!(value["untrusted"], true);
    value["results"].as_array().unwrap().iter().map(|hit| hit["title"].as_str().unwrap().to_string()).collect()
}

async fn sync(server: &Server, acme: &Org<'_>, source: uuid::Uuid) -> Value {
    server.send(&acme.owner.who, Method::POST, &format!("/v1/knowledge/sources/{source}/sync"), None).await;
    assert!(knowledge::sync_next(&server.app).await.unwrap());
    server.get(&acme.owner.who, "/v1/knowledge/sources").await.1.as_array().unwrap().iter().find(|row| row["id"] == source.to_string()).unwrap().clone()
}

#[tokio::test]
async fn search_returns_only_what_the_person_may_read() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    let (ann, bob) = (acme.person("ann", "developer").await, acme.person("bob", "developer").await);
    let team = acme.create("/v1/teams", json!({"name": "Security"})).await;
    server.ok(o, Method::PUT, &format!("/v1/teams/{team}/members/{}", ann.id), json!({})).await;
    let project = acme.create("/v1/projects", json!({"name": "Secret"})).await;
    let source = async |name: &str, extra: Value| {
        let mut body = json!({"name": name, "kind": "upload"});
        extra.as_object().unwrap().iter().for_each(|(key, value)| body[key] = value.clone());
        acme.create("/v1/knowledge/sources", body).await.to_string()
    };
    let everyone = source("Handbook", json!({"audience": ["organization"], "category": "handbook"})).await;
    let secured = source("Security", json!({"audience": [format!("team:{team}")]})).await;
    let nobody = source("Draft", json!({})).await;
    let bound = source("Project", json!({"audience": ["organization"], "projectId": project})).await;
    for (id, name) in [(&everyone, "open.md"), (&secured, "team.md"), (&nobody, "nobody.md"), (&bound, "project.md")] {
        let result = upload(&server, o, id, &[(name, "# Deployment\n\nRotate the database password every quarter."), ("bad.pdf", "%PDF-broken")]).await;
        assert_eq!((result["added"].as_i64(), result["failed"].as_array().unwrap().len()), (Some(1), 1));
    }
    let query = json!({"query": "how often do we rotate database passwords?"});
    let mut found = titles(&server, &ann.who, query.clone()).await;
    found.sort();
    assert_eq!(found, ["open.md", "team.md"]);
    assert_eq!(titles(&server, &bob.who, query.clone()).await, ["open.md"]);
    // The narrower search cannot open a project either.
    let hit = titles(&server, &bob.who, json!({"query": "rotate password", "projectId": project})).await;
    assert_eq!(hit, ["open.md"]);
    assert!(titles(&server, &bob.who, json!({"query": "rotate password", "category": "other"})).await.is_empty());
    // Leaving the team ends access at once.
    server.ok(o, Method::DELETE, &format!("/v1/teams/{team}/members/{}", ann.id), Value::Null).await;
    assert_eq!(titles(&server, &ann.who, query.clone()).await, ["open.md"]);

    // A new version replaces the old text; citations carry the version.
    upload(&server, o, &everyone, &[("open.md", "# Deployment\n\nUse the vault instead.")]).await;
    assert!(titles(&server, &bob.who, query.clone()).await.is_empty());
    let value = server.ok(&bob.who, Method::POST, "/v1/knowledge/search", json!({"query": "vault"})).await;
    assert_eq!((value["results"][0]["version"].as_i64(), value["results"][0]["heading"].as_str(), value["mode"].as_str()), (Some(2), Some("open.md › Deployment"), Some("text")));
    // The question is not recorded.
    assert!(!server.get(o, "/v1/audit?category=knowledge").await.1.to_string().contains("rotate database passwords"));
    assert_eq!(server.post(&bob.who, "/v1/knowledge/sources", json!({"name": "x", "kind": "upload"})).await.0, 403);

    let case = json!({"name": "Basics", "cases": [{"question": "where is the vault", "expected": ["open.md"]}, {"question": "holiday calendar", "expected": ["missing.md"]}]});
    let id = acme.create("/v1/knowledge/evaluations", case).await;
    let result = server.ok(o, Method::POST, &format!("/v1/knowledge/evaluations/{id}"), json!({})).await;
    assert_eq!((result["modes"].as_array().unwrap().len(), result["modes"][0]["recallAt5"].as_f64()), (1, Some(0.5)));
    server.ok(o, Method::DELETE, &format!("/v1/knowledge/sources/{everyone}"), Value::Null).await;
    assert!(titles(&server, &bob.who, json!({"query": "vault"})).await.is_empty());
}

#[tokio::test]
async fn permissions_and_deletions_follow_the_source() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let (ann, bob) = (acme.person("ann", "developer").await, acme.person("bob", "developer").await);
    // page id -> (parent, readers, group restricted)
    type Pages = Vec<(&'static str, Option<&'static str>, Vec<&'static str>, bool)>;
    let pages: Arc<Mutex<Pages>> = Arc::new(Mutex::new(vec![("1", None, vec![], false), ("2", None, vec!["ann@acme.test"], false), ("3", Some("2"), vec!["ann@acme.test", "bob@acme.test"], false), ("4", None, vec![], true)]));
    let state = pages.clone();
    let wiki = Fake::start(move |request| {
        let pages = state.lock().unwrap().clone();
        async move {
            if request.header("authorization").is_empty() {
                return reply(401, json!({}));
            }
            if let Some(rest) = request.path.strip_prefix("/wiki/rest/api/content/") {
                let id = rest.split('/').next().unwrap();
                let (_, _, readers, group) = pages.iter().find(|page| page.0 == id).unwrap();
                let users: Vec<Value> = readers.iter().map(|email| json!({"email": email})).collect();
                let groups = if *group { json!([{"name": "legal"}]) } else { json!([]) };
                return reply(200, json!({"read": {"restrictions": {"user": {"results": users}, "group": {"results": groups}}}}));
            }
            let results: Vec<Value> = pages.iter().map(|(id, parent, ..)| json!({"id": id, "title": format!("Page {id}"), "ancestors": parent.map(|id| json!([{"id": id}])).unwrap_or(json!([])), "body": {"storage": {"value": format!("<p>Budget planning {id}</p>")}}, "_links": {"webui": format!("/p/{id}")}})).collect();
            reply(200, json!({"results": results}))
        }
    })
    .await;
    let source = acme.create("/v1/knowledge/sources", json!({"name": "Wiki", "kind": "confluence", "audience": ["organization"], "credential": "synthetic", "config": {"url": format!("{}/wiki", wiki.url), "space": "ENG", "email": "bot@acme.test"}})).await;
    let state = sync(&server, &acme, source).await;
    assert_eq!((state["status"].as_str(), state["documents"].as_i64(), state["unreadable"].as_i64()), (Some("idle"), Some(4), Some(1)), "{state}");
    let query = json!({"query": "budget planning"});
    let list = async |who: &Who| {
        let mut found = titles(&server, who, query.clone()).await;
        found.sort();
        found
    };
    assert_eq!(list(&ann.who).await, ["Page 1", "Page 2", "Page 3"]);
    // Page 3 allows Bob, but the page above it does not.
    assert_eq!(list(&bob.who).await, ["Page 1"]);
    {
        let mut pages = pages.lock().unwrap();
        pages[1].2 = vec!["bob@acme.test"];
        pages.remove(0);
    }
    sync(&server, &acme, source).await;
    assert_eq!(list(&ann.who).await, Vec::<String>::new());
    assert_eq!(list(&bob.who).await, ["Page 2", "Page 3"]);
    assert_eq!(acme.count("SELECT count(*) FROM knowledge_chunks WHERE org_id = $1 AND content LIKE '%planning 1%'").await, 0);
    // Old permission data is not trusted.
    let mut tx = db::system(&server.app.pool).await.unwrap();
    sqlx::query("UPDATE knowledge_sources SET last_synced_at = now() - interval '25 hours'").execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    assert!(list(&bob.who).await.is_empty());
}

#[tokio::test]
async fn meaning_is_searched_only_when_policy_lets_text_leave() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    // Texts about cars share a vector, whatever words they use.
    let model = Fake::start(|request| async move {
        let texts = request.json()["input"].as_array().unwrap().clone();
        let data: Vec<Value> = texts.iter().enumerate().map(|(index, text)| {
            let text = text.as_str().unwrap().to_lowercase();
            let car = ["car", "vehicle", "automobile"].iter().any(|word| text.contains(word));
            json!({"index": index, "embedding": if car { [1.0, 0.1] } else { [0.0, 1.0] }})
        }).collect();
        reply(200, json!({"data": data}))
    })
    .await;
    let provider = acme.create("/v1/providers", json!({"name": "E", "api": "openai", "baseUrl": format!("{}/v1", model.url)})).await;
    acme.create("/v1/models", json!({"providerId": provider, "name": "embed"})).await;
    let mut settings = server.get(o, "/v1/organization").await.1["settings"].clone();
    settings["embeddingModel"] = json!("embed");
    server.ok(o, Method::PATCH, "/v1/organization", json!({"settings": settings})).await;
    let source = acme.create("/v1/knowledge/sources", json!({"name": "S", "kind": "upload", "audience": ["organization"]})).await.to_string();
    let secret = acme.create("/v1/knowledge/sources", json!({"name": "Hidden", "kind": "upload", "audience": []})).await.to_string();
    upload(&server, o, &source, &[("fleet.md", "Company vehicles are inspected yearly."), ("lunch.md", "The kitchen opens at noon.")]).await;
    upload(&server, o, &secret, &[("hidden.md", "The automobile merger is secret.")]).await;
    while knowledge::embed_next(&server.app).await.unwrap() {}
    let semantic = json!({"query": "automobile", "mode": "semantic"});
    let found = titles(&server, o, semantic.clone()).await;
    assert_eq!(found, ["fleet.md", "lunch.md"]);
    assert!(titles(&server, o, json!({"query": "automobile", "mode": "text"})).await.is_empty());
    let both = server.ok(o, Method::POST, "/v1/knowledge/search", json!({"query": "automobile"})).await;
    assert_eq!((both["mode"].as_str(), both["results"][0]["title"].as_str()), (Some("hybrid"), Some("fleet.md")));

    acme.policy("No models", json!({"models": {"blocked": ["embed"]}}), everywhere()).await;
    let before = model.seen().len();
    upload(&server, o, &source, &[("new.md", "A new car park.")]).await;
    assert!(!knowledge::embed_next(&server.app).await.unwrap());
    assert_eq!(server.post(o, "/v1/knowledge/search", semantic).await.0, 503);
    let text = server.ok(o, Method::POST, "/v1/knowledge/search", json!({"query": "car park"})).await;
    assert_eq!((text["mode"].as_str(), text["results"][0]["title"].as_str()), (Some("text"), Some("new.md")));
    assert_eq!(model.seen().len(), before);
}

/// `git http-backend` behind a test server.
async fn git_server(root: std::path::PathBuf) -> Fake {
    Fake::start(move |request| {
        let root = root.clone();
        async move {
            use tokio::io::AsyncWriteExt;
            if request.header("authorization") != "Basic eC1hY2Nlc3MtdG9rZW46c3ludGhldGlj" {
                return reply(401, json!({}));
            }
            let (path, query) = request.path.split_once('?').unwrap_or((&request.path, ""));
            let mut child = tokio::process::Command::new("git").arg("http-backend")
                .env("GIT_PROJECT_ROOT", &root).env("GIT_HTTP_EXPORT_ALL", "1").env("PATH_INFO", path).env("QUERY_STRING", query).env("REQUEST_METHOD", &request.method)
                .env("CONTENT_TYPE", request.header("content-type")).env("GIT_PROTOCOL", request.header("git-protocol")).env("CONTENT_LENGTH", request.body.len().to_string()).env("HTTP_CONTENT_ENCODING", request.header("content-encoding"))
                .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).spawn().unwrap();
            let mut input = child.stdin.take().unwrap();
            input.write_all(&request.body).await.unwrap();
            drop(input);
            let output = child.wait_with_output().await.unwrap().stdout;
            let split = output.windows(4).position(|part| part == b"\r\n\r\n").unwrap();
            let mut response = axum::response::Response::builder();
            for line in String::from_utf8_lossy(&output[..split]).lines() {
                let (name, value) = line.split_once(": ").unwrap();
                response = if name == "Status" { response.status(value[..3].parse::<u16>().unwrap()) } else { response.header(name, value) };
            }
            response.body(axum::body::Body::from(output[split + 4..].to_vec())).unwrap()
        }
    })
    .await
}

#[tokio::test]
async fn every_source_type_is_read() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    let folder = tempfile::tempdir().unwrap();
    let work = folder.path().join("work");
    std::fs::create_dir_all(work.join("docs")).unwrap();
    std::fs::write(work.join("docs/guide.md"), "# Guide\n\nzebra instructions").unwrap();
    std::fs::write(work.join("other.md"), "zebra outside the folder").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink("/etc/hostname", work.join("docs/link.md")).unwrap();
    for args in [vec!["init", "-q", "-b", "main"], vec!["add", "."], vec!["-c", "user.name=T", "-c", "user.email=t@acme.test", "-c", "commit.gpgsign=false", "commit", "-qm", "x"], vec!["clone", "-q", "--bare", ".", "../repo.git"]] {
        assert!(std::process::Command::new("git").args(&args).current_dir(&work).status().unwrap().success(), "{args:?}");
    }
    let git = git_server(folder.path().to_path_buf()).await;
    let web = Fake::start(|request| async move {
        let base = format!("http://{}", request.header("host"));
        let path = request.path.clone();
        let file = |id: &str, name: &str| json!({"id": id, "name": name, "webUrl": "https://sp.test/x", "size": 10, "@microsoft.graph.downloadUrl": format!("{base}/download/{id}")});
        match path.split('?').next().unwrap() {
            "/repos/acme/book" => reply(200, json!({"default_branch": "main", "html_url": "https://github.test/acme/book"})),
            "/repos/acme/book/git/trees/main" => reply(200, json!({"tree": [{"path": "a b.md", "type": "blob", "sha": "s1", "mode": "100644", "size": 5}, {"path": "code.rs", "type": "blob", "sha": "s2", "mode": "100644"}, {"path": "l.md", "type": "blob", "sha": "s3", "mode": "120000"}]})),
            "/repos/acme/book/git/blobs/s1" => axum::response::IntoResponse::into_response("giraffe github"),
            "/gl/projects/acme%2Fbook" => reply(200, json!({"default_branch": "main", "web_url": "https://gitlab.test/acme/book"})),
            "/gl/projects/acme%2Fbook/repository/tree" => reply(200, json!([{"path": "docs/x.md", "type": "blob", "mode": "100644"}])),
            "/gl/projects/acme%2Fbook/repository/files/docs%2Fx.md/raw" => axum::response::IntoResponse::into_response("giraffe gitlab"),
            "/v1/search" => reply(200, json!({"results": [{"id": "n1", "url": "https://notion.test/n1", "properties": {"Name": {"type": "title", "title": [{"plain_text": "Notion page"}]}}}], "next_cursor": null})),
            "/v1/blocks/n1/children" => reply(200, json!({"results": [{"id": "b1", "type": "toggle", "toggle": {"rich_text": [{"plain_text": "giraffe"}]}, "has_children": true}], "next_cursor": null})),
            "/v1/blocks/b1/children" => reply(200, json!({"results": [{"id": "b2", "type": "paragraph", "paragraph": {"rich_text": [{"plain_text": "notion inner"}]}, "has_children": false}], "next_cursor": null})),
            "/tenant/oauth2/v2.0/token" => reply(200, json!({"access_token": "graph"})),
            "/graph/drives/d1/root/children" => reply(200, json!({"value": [{"id": "f", "name": "Folder", "folder": {}}, file("open", "open.md")], "@odata.nextLink": format!("{base}/graph/page2")})),
            "/graph/page2" => reply(200, json!({"value": [file("ann", "ann.md")]})),
            "/graph/drives/d1/items/f/children" => reply(200, json!({"value": [file("team", "team.md")]})),
            "/graph/drives/d1/items/open/permissions" => reply(200, json!({"value": [{"link": {"scope": "organization"}}]})),
            "/graph/drives/d1/items/ann/permissions" => reply(200, json!({"value": [{"grantedToV2": {"user": {"email": "Ann@acme.test"}}}]})),
            "/graph/drives/d1/items/team/permissions" => reply(200, json!({"value": [{"grantedToV2": {"group": {"id": "g1"}}}]})),
            // A token for Graph must not reach the download host.
            path if path.starts_with("/download/") && request.header("authorization").is_empty() => axum::response::IntoResponse::into_response("giraffe sharepoint"),
            _ => reply(404, json!({"path": path})),
        }
    })
    .await;
    let add = async |name: &str, kind: &str, config: Value| {
        let id = acme.create("/v1/knowledge/sources", json!({"name": name, "kind": kind, "audience": ["organization"], "credential": "synthetic", "config": config})).await;
        let state = sync(&server, &acme, id).await;
        assert_eq!((state["status"].as_str(), state["lastError"].is_null()), (Some("idle"), true), "{state}");
        state["documents"].as_i64().unwrap()
    };
    assert_eq!(add("Git", "git", json!({"url": format!("{}/repo.git", git.url), "folder": "docs"})).await, 1);
    assert_eq!(titles(&server, o, json!({"query": "zebra"})).await, ["docs/guide.md"]);
    assert_eq!(add("GitHub", "github", json!({"apiUrl": web.url, "repository": "acme/book"})).await, 1);
    assert_eq!(add("GitLab", "gitlab", json!({"apiUrl": format!("{}/gl", web.url), "repository": "acme/book"})).await, 1);
    assert_eq!(add("Notion", "notion", json!({"apiUrl": web.url})).await, 1);
    assert_eq!(add("SharePoint", "sharepoint", json!({"apiUrl": format!("{}/graph", web.url), "loginUrl": web.url, "tenantId": "tenant", "clientId": "c", "driveId": "d1"})).await, 3);
    let scim = Who::Bearer(server.ok(o, Method::POST, "/v1/api-tokens", json!({"name": "idp", "purpose": "scim"})).await["value"].as_str().unwrap().into());
    let ann = acme.person("ann", "developer").await;
    let query = json!({"query": "giraffe", "limit": 20});
    let list = async |who: &Who| {
        let mut found = titles(&server, who, query.clone()).await;
        found.sort();
        found
    };
    assert_eq!(list(o).await, ["Notion page", "a b.md", "docs/x.md", "open.md"]);
    assert_eq!(list(&ann.who).await, ["Notion page", "a b.md", "ann.md", "docs/x.md", "open.md"]);
    // The Microsoft group becomes readable once directory sync knows it.
    server.ok(&scim, Method::POST, "/scim/v2/Groups", json!({"displayName": "G", "externalId": "g1", "members": [{"value": ann.id}]})).await;
    let sharepoint = server.get(o, "/v1/knowledge/sources").await.1.as_array().unwrap().iter().find(|row| row["kind"] == "sharepoint").unwrap()["id"].as_str().unwrap().parse().unwrap();
    sync(&server, &acme, sharepoint).await;
    assert!(list(&ann.who).await.contains(&"team.md".to_string()));
    assert!(!list(o).await.contains(&"team.md".to_string()));

    // A wrong address or credential is reported without details of the host.
    let id = acme.create("/v1/knowledge/sources", json!({"name": "Bad", "kind": "git", "credential": "wrong", "config": {"url": format!("{}/repo.git", git.url)}})).await;
    let state = sync(&server, &acme, id).await;
    assert_eq!(state["status"], "failed");
    assert!(state["lastError"].as_str().unwrap().contains("could not be cloned"));
    for config in [json!({"url": "file:///etc"}), json!({"url": "http://169.254.169.254/x.git"}), json!({"url": "ext::sh -c id"}), json!({"url": format!("{}/r.git", git.url), "branch": "--upload-pack=x"})] {
        assert_eq!(server.post(o, "/v1/knowledge/sources", json!({"name": "x", "kind": "git", "config": config})).await.0, 400, "{config}");
    }
}
