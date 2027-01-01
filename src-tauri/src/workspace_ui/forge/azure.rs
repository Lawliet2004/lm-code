//! Azure DevOps: pull requests of Azure Repos, and work items as issues.
use super::*;
use std::time::Duration;

pub(super) struct Azure;

const V: &str = "7.1";
const CREATE_TYPES: [&str; 5] = ["Issue", "Bug", "Task", "User Story", "Product Backlog Item"];
const FIELDS: &str = "System.Id,System.Title,System.State,System.WorkItemType,System.CreatedDate,System.ChangedDate,System.CreatedBy,System.AssignedTo,System.CommentCount,System.Tags,Microsoft.VSTS.Common.ClosedDate";

/// The organization becomes part of the server's address, the project part of the name.
pub(super) fn place(host: &str, path: &str) -> Option<(String, String)> {
    let parts: Vec<&str> = path.split('/').collect();
    let (organization, rest): (String, &[&str]) = match host {
        "ssh.dev.azure.com" | "vs-ssh.visualstudio.com" => match parts.as_slice() {
            ["v3", organization, rest @ ..] => (organization.to_string(), rest),
            _ => return None,
        },
        "dev.azure.com" => (parts.first()?.to_string(), &parts[1..]),
        _ => {
            let rest = if parts.first().is_some_and(|p| p.eq_ignore_ascii_case("DefaultCollection")) { &parts[1..] } else { &parts[..] };
            (host.strip_suffix(".visualstudio.com")?.to_string(), rest)
        }
    };
    let (project, name) = match rest {
        [project, "_git", name] | [project, name] if *project != "_git" => (*project, *name),
        // The first repository of a project may leave its name out.
        ["_git", name] => (*name, *name),
        _ => return None,
    };
    Some((format!("https://dev.azure.com/{}", seg(&organization)), format!("{project}/{name}")))
}

fn split(cx: &Cx) -> (String, String) {
    let (project, name) = cx.place.path.split_once('/').unwrap_or((&cx.place.path, ""));
    (seg(project), seg(name))
}

fn repository(cx: &Cx) -> String {
    let (project, name) = split(cx);
    format!("/{project}/_apis/git/repositories/{name}")
}

fn version(value: &str) -> (&'static str, String) {
    ("api-version", value.to_string())
}

fn user(value: &Value) -> Value {
    person(value["displayName"].as_str().unwrap_or(text(value, "/uniqueName")), "")
}

fn branch(reference: &str) -> &str {
    reference.strip_prefix("refs/heads/").unwrap_or(reference)
}

fn row(cx: &Cx, item: &Value) -> Value {
    let state = match text(item, "/status") {
        "completed" => "MERGED",
        "abandoned" => "CLOSED",
        _ => "OPEN",
    };
    json!({
        "id": format!("pull-{}", item["pullRequestId"]), "number": item["pullRequestId"], "title": item["title"],
        "state": state, "url": format!("{}/pullrequest/{}", cx.place.url(), item["pullRequestId"]),
        "createdAt": item["creationDate"], "updatedAt": item["closedDate"].as_str().unwrap_or(text(item, "/creationDate")),
        "closedAt": item["closedDate"], "mergedAt": if state == "MERGED" { item["closedDate"].clone() } else { Value::Null },
        "isDraft": item["isDraft"] == true, "author": user(&item["createdBy"]),
        "labels": list(&item["labels"]).map(|l| label(text(l, "/name"), "", "")).collect::<Vec<_>>(),
        "headRefName": branch(text(item, "/sourceRefName")), "baseRefName": branch(text(item, "/targetRefName")),
        "reviewDecision": decision(item),
    })
}

/// Votes are numbers: 10 and 5 approve, -5 waits for the author, -10 rejects.
fn decision(item: &Value) -> &'static str {
    let votes: Vec<i64> = list(&item["reviewers"]).filter_map(|r| r["vote"].as_i64()).collect();
    if votes.iter().any(|v| *v < 0) {
        "CHANGES_REQUESTED"
    } else if list(&item["reviewers"]).any(|r| r["isRequired"] == true && r["vote"] == 0) {
        "REVIEW_REQUIRED"
    } else if votes.iter().any(|v| *v > 0) {
        "APPROVED"
    } else {
        ""
    }
}

fn quoted(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn tags(fields: &Value) -> Vec<String> {
    text(fields, "/System.Tags").split(';').map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect()
}

fn body_field(fields: &Value) -> &'static str {
    let steps = "Microsoft.VSTS.TCM.ReproSteps";
    if text(fields, "/System.Description").trim().is_empty() && (fields["System.WorkItemType"] == "Bug" || fields[steps].is_string()) {
        steps
    } else {
        "System.Description"
    }
}

fn item_row(cx: &Cx, item: &Value, closed: &[String]) -> Value {
    let fields = &item["fields"];
    let state = text(fields, "/System.State");
    let (project, _) = split(cx);
    let assignee = user(&fields["System.AssignedTo"]);
    json!({
        "id": format!("item-{}", item["id"]), "number": item["id"], "title": fields["System.Title"],
        "state": if closed.iter().any(|c| c == state) { "CLOSED" } else { "OPEN" }, "status": state,
        "url": format!("{}/{project}/_workitems/edit/{}", cx.place.web, item["id"]),
        "createdAt": fields["System.CreatedDate"], "updatedAt": fields["System.ChangedDate"],
        "closedAt": fields["Microsoft.VSTS.Common.ClosedDate"], "author": user(&fields["System.CreatedBy"]),
        "assignees": if assignee.is_null() { vec![] } else { vec![assignee] },
        "labels": tags(fields).iter().map(|t| label(t, "", "")).collect::<Vec<_>>(),
        "commentsCount": fields["System.CommentCount"],
    })
}

impl Azure {
    async fn types(&self, cx: &Cx) -> R<Vec<Value>> {
        let (project, _) = split(cx);
        let found = cx.api.get(&format!("/{project}/_apis/wit/workitemtypes"), &[version(V)]).await?;
        Ok(list(&found["value"]).filter(|t| t["isDisabled"] != true).cloned().collect())
    }

    /// Each process names its states differently. Their category says which ones are done.
    fn closed(types: &[Value]) -> Vec<String> {
        let mut names: Vec<String> = types
            .iter()
            .flat_map(|t| list(&t["states"]))
            .filter(|s| matches!(text(s, "/category"), "Completed" | "Removed"))
            .map(|s| text(s, "/name").to_string())
            .collect();
        names.sort();
        names.dedup();
        if names.is_empty() {
            names = ["Closed", "Done", "Removed"].map(String::from).into();
        }
        names
    }

    async fn find(&self, cx: &Cx, condition: &str, order: &str) -> R<Vec<u64>> {
        let (project, _) = split(cx);
        let query = format!("SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project{condition} ORDER BY {order}");
        let path = format!("/{project}/_apis/wit/wiql");
        let reply = cx
            .api
            .call(reqwest::Method::POST, &path, &[("$top", "2000".into()), version(V)], Some(&json!({ "query": query })))
            .await?;
        Ok(list(&reply.value["workItems"]).filter_map(|w| w["id"].as_u64()).collect())
    }

    async fn item(&self, cx: &Cx, number: u64) -> R {
        cx.api.get(&format!("/_apis/wit/workitems/{number}"), &[version(V)]).await
    }

    async fn update(&self, cx: &Cx, number: u64, changes: Value) -> R<()> {
        self.write_item(cx, reqwest::Method::PATCH, &format!("/_apis/wit/workitems/{number}"), changes).await.map(drop)
    }

    async fn write_item(&self, cx: &Cx, method: reqwest::Method, path: &str, changes: Value) -> R {
        // Work items take a list of changes, which has its own content type.
        cx.api.call_as(method, path, &[version(V)], &changes, "application/json-patch+json").await
    }

    async fn people(&self, cx: &Cx) -> R<Vec<Value>> {
        let (project, _) = split(cx);
        let base = format!("/_apis/projects/{project}/teams");
        let teams = cx.api.get(&base, &[("$top", "20".into()), version(V)]).await?;
        let paths: Vec<String> = list(&teams["value"]).map(|t| format!("{base}/{}/members", text(t, "/id"))).collect();
        let query = [("$top", "200".to_string()), version(V)];
        let found = futures_util::future::join_all(paths.iter().map(|p| cx.api.get(p, &query))).await;
        let mut people: Vec<Value> = Vec::new();
        for members in found.into_iter().flatten() {
            for member in list(&members["value"]) {
                let who = &member["identity"];
                if who["isContainer"] != true && !people.iter().any(|p| p["uniqueName"] == who["uniqueName"]) {
                    people.push(who.clone());
                }
            }
        }
        people.sort_by_key(|p| text(p, "/displayName").to_lowercase());
        Ok(people)
    }

    async fn read(&self, cx: &Cx, number: u64) -> R {
        cx.api.get(&format!("{}/pullrequests/{number}", repository(cx)), &[version(V)]).await
    }

    async fn me(&self, cx: &Cx) -> R {
        Ok(cx.api.get("/_apis/connectionData", &[version("7.1-preview")]).await?["authenticatedUser"].clone())
    }

    async fn count(&self, cx: &Cx, condition: &str) -> Value {
        match self.find(cx, condition, "[System.Id]").await {
            Ok(ids) if ids.len() < 2000 => json!(ids.len()),
            _ => Value::Null,
        }
    }

    /// Make both commits of a pull request available locally, without a branch for them.
    async fn fetch(&self, cx: &Cx, item: &Value) -> R<(String, String)> {
        let side = |name: &str| text(item, &format!("/{name}/commitId")).to_string();
        let (base, head) = (side("lastMergeTargetCommit"), side("lastMergeSourceCommit"));
        validate_commit_id(&base)?;
        validate_commit_id(&head)?;
        validate_remote_name(&cx.remote)?;
        let root = cx.root.as_str();
        let have = |id: String| async move {
            git(root, &["cat-file", "-e", &format!("{id}^{{commit}}")]).await.is_ok()
        };
        if have(base.clone()).await && have(head.clone()).await {
            return Ok((base, head));
        }
        // The merge commit has both sides, also those of a fork. It is missing after a conflict.
        let merge = format!("refs/pull/{}/merge", item["pullRequestId"]);
        let fetch = ["fetch", "--no-tags", "--no-write-fetch-head", &cx.remote];
        let both = [text(item, "/sourceRefName"), text(item, "/targetRefName")];
        if git(root, &[&fetch[..], &[&merge]].concat()).await.is_err() || !have(head.clone()).await {
            git(root, &[&fetch[..], &both].concat()).await?;
        }
        if have(base.clone()).await && have(head.clone()).await {
            Ok((base, head))
        } else {
            Err("Git could not fetch the commits of this pull request.".into())
        }
    }

    /// Azure has no patch in its API, so Git compares the commits.
    async fn patch(&self, cx: &Cx, item: &Value) -> R<(String, bool)> {
        let (base, head) = self.fetch(cx, item).await?;
        let range = format!("{base}...{head}");
        let (diff, cut, _) = git_capture(&cx.root, &["diff", "--no-color", "--no-ext-diff", "--find-renames", &range], &[], false).await?;
        let end = if cut { diff.rfind('\n').map_or(0, |end| end + 1) } else { diff.len() };
        Ok((diff[..end].to_string(), cut))
    }
}

#[async_trait]
impl Forge for Azure {
    async fn viewer(&self, cx: &Cx) -> R<(String, String)> {
        let me = self.me(cx).await?;
        if me["id"].is_null() || text(&me, "/id") == "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" {
            // An anonymous request to a public organization also succeeds.
            return Err("Azure DevOps did not accept the saved sign-in.".into());
        }
        Ok((text(&me, "/properties/Account/$value").into(), text(&me, "/providerDisplayName").into()))
    }

    async fn issues(&self, cx: &Cx, filter: &Filter) -> R {
        let closed = Self::closed(&self.types(cx).await?);
        let names = closed.iter().map(|c| quoted(c)).collect::<Vec<_>>().join(", ");
        let (open_only, closed_only) = (format!(" AND [System.State] NOT IN ({names})"), format!(" AND [System.State] IN ({names})"));
        let mut condition = match filter.state {
            "open" => open_only.clone(),
            "closed" => closed_only.clone(),
            _ => String::new(),
        };
        if let Some(words) = &filter.search {
            condition.push_str(&format!(" AND [System.Title] CONTAINS {}", quoted(words)));
        }
        if let Some(name) = &filter.label {
            condition.push_str(&format!(" AND [System.Tags] CONTAINS {}", quoted(name)));
        }
        let order = match filter.sort {
            Sort::Updated => "[System.ChangedDate] DESC",
            Sort::Newest => "[System.CreatedDate] DESC",
            Sort::Oldest => "[System.CreatedDate] ASC",
        };
        let from = filter.after.as_deref().unwrap_or("0").parse::<usize>().map_err(|_| "Invalid page cursor.")?;
        let (ids, open, done) = tokio::join!(self.find(cx, &condition, order), self.count(cx, &open_only), self.count(cx, &closed_only));
        let ids = ids?;
        let page: Vec<String> = ids.iter().skip(from).take(50).map(u64::to_string).collect();
        let next = (ids.len() > from + 50).then(|| (from + 50).to_string());
        let mut rows = Vec::new();
        if !page.is_empty() {
            let query = [("ids", page.join(",")), ("fields", FIELDS.into()), version(V)];
            let found = cx.api.get("/_apis/wit/workitems", &query).await?;
            // The answer is in the order of the numbers, not of the search.
            rows = page
                .iter()
                .filter_map(|id| list(&found["value"]).find(|w| w["id"].as_u64() == id.parse().ok()))
                .map(|w| item_row(cx, w, &closed))
                .collect();
        }
        Ok(cx.page("issues", rows, next, json!({ "open": open, "closed": done })))
    }

    async fn issue(&self, cx: &Cx, number: u64) -> R {
        let (project, _) = split(cx);
        let comments_path = format!("/{project}/_apis/wit/workItems/{number}/comments");
        let comments_query = [("$top", "200".to_string()), ("order", "asc".into()), version("7.1-preview.4")];
        let updates_path = format!("/_apis/wit/workItems/{number}/updates");
        let updates_query = [("$top", "200".to_string()), version(V)];
        let (item, types, comments, updates) = tokio::join!(
            self.item(cx, number),
            self.types(cx),
            cx.api.get(&comments_path, &comments_query),
            cx.api.get(&updates_path, &updates_query),
        );
        let (item, types) = (item?, types?);
        let fields = &item["fields"];
        let closed = Self::closed(&types);
        let mut events = Vec::new();
        for update in list(&updates.unwrap_or_default()["value"]) {
            let changes = &update["fields"];
            let at = changes["System.ChangedDate"]["newValue"].clone();
            if at.is_null() || update["rev"] == 1 {
                continue;
            }
            let who = user(&update["revisedBy"]);
            let mut push = |kind: &str, key: &str, value: Value| {
                let mut entry = event(kind, who.clone(), at.clone());
                entry[key] = value;
                events.push(entry);
            };
            if changes["System.State"]["newValue"].is_string() {
                push("status", "text", changes["System.State"]["newValue"].clone());
            }
            if changes["System.Title"]["newValue"].is_string() {
                push("renamed", "currentTitle", changes["System.Title"]["newValue"].clone());
            }
            match user(&changes["System.AssignedTo"]["newValue"]) {
                Value::Null if !changes["System.AssignedTo"]["oldValue"].is_null() => {
                    push("unassigned", "assignee", user(&changes["System.AssignedTo"]["oldValue"]));
                }
                Value::Null => {}
                assignee => push("assigned", "assignee", assignee),
            }
        }
        let statuses: Vec<Value> = types
            .iter()
            .filter(|t| t["name"] == fields["System.WorkItemType"])
            .flat_map(|t| list(&t["states"]))
            .map(|s| json!({
                "id": s["name"], "name": s["name"],
                "category": if matches!(text(s, "/category"), "Completed" | "Removed") { "closed" } else { "open" },
            }))
            .collect();
        let mut issue = item_row(cx, &item, &closed);
        issue["body"] = json!(html::to_markdown(text(fields, &format!("/{}", body_field(fields)))));
        issue["statuses"] = json!(statuses);
        issue["comments"] = list(&comments.unwrap_or_default()["comments"])
            .filter(|c| c["isDeleted"] != true)
            .map(|c| {
                let raw = text(c, "/text");
                let body = if c["format"] == "markdown" { raw.to_string() } else { html::to_markdown(raw) };
                json!({ "id": format!("comment-{}", c["id"]), "author": user(&c["createdBy"]), "body": body, "createdAt": c["createdDate"] })
            })
            .collect();
        issue["events"] = json!(events);
        Ok(issue)
    }

    async fn issue_meta(&self, cx: &Cx) -> R {
        let (project, _) = split(cx);
        let path = format!("/{project}/_apis/wit/tags");
        let query = [version(V)];
        let (tags, people) = tokio::join!(cx.api.get(&path, &query), self.people(cx));
        Ok(json!({
            "labels": list(&tags?["value"]).map(|t| label(text(t, "/name"), "", "")).collect::<Vec<_>>(),
            "assignableUsers": people.unwrap_or_default().iter().map(user).collect::<Vec<_>>(),
        }))
    }

    async fn issue_create(&self, cx: &Cx, title: &str, body: &str, labels: &[String]) -> R<String> {
        let (project, _) = split(cx);
        let types = self.types(cx).await?;
        let names: Vec<&str> = types.iter().map(|t| text(t, "/name")).collect();
        let kind = CREATE_TYPES.iter().find(|t| names.contains(t)).ok_or("This project has no kind of work item for new issues.")?;
        let field = if *kind == "Bug" { "Microsoft.VSTS.TCM.ReproSteps" } else { "System.Description" };
        let mut changes = vec![json!({ "op": "add", "path": "/fields/System.Title", "value": title })];
        if !body.trim().is_empty() {
            changes.push(json!({ "op": "add", "path": format!("/fields/{field}"), "value": body }));
            changes.push(json!({ "op": "add", "path": format!("/multilineFieldsFormat/{field}"), "value": "Markdown" }));
        }
        if !labels.is_empty() {
            changes.push(json!({ "op": "add", "path": "/fields/System.Tags", "value": labels.join("; ") }));
        }
        let path = format!("/{project}/_apis/wit/workitems/${}", seg(kind));
        let made = self.write_item(cx, reqwest::Method::POST, &path, json!(changes)).await?;
        Ok(format!("{}/{project}/_workitems/edit/{}", cx.place.web, made["id"]))
    }

    async fn issue_edit(&self, cx: &Cx, number: u64, title: &str, body: &str) -> R<()> {
        let item = self.item(cx, number).await?;
        let field = body_field(&item["fields"]);
        let mut changes = vec![json!({ "op": "add", "path": "/fields/System.Title", "value": title })];
        // An untouched description keeps the formatting that Markdown cannot show.
        if html::to_markdown(text(&item["fields"], &format!("/{field}"))) != body.trim() {
            changes.push(json!({ "op": "add", "path": format!("/fields/{field}"), "value": body }));
            changes.push(json!({ "op": "add", "path": format!("/multilineFieldsFormat/{field}"), "value": "Markdown" }));
        }
        self.update(cx, number, json!(changes)).await
    }

    async fn issue_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        let target = match state.strip_prefix("status:") {
            Some(name) => name.to_string(),
            None => {
                let (item, types) = tokio::join!(self.item(cx, number), self.types(cx));
                let (item, types) = (item?, types?);
                let category = if state == "closed" { "Completed" } else { "Proposed" };
                let name = types
                    .iter()
                    .filter(|t| t["name"] == item["fields"]["System.WorkItemType"])
                    .flat_map(|t| list(&t["states"]))
                    .find(|s| s["category"] == category)
                    .map(|s| text(s, "/name").to_string());
                name.ok_or("This work item has no such state.")?
            }
        };
        self.update(cx, number, json!([{ "op": "add", "path": "/fields/System.State", "value": target }])).await
    }

    async fn issue_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        let (project, _) = split(cx);
        let path = format!("/{project}/_apis/wit/workItems/{number}/comments");
        let query = [("format", "markdown".to_string()), version("7.1-preview.4")];
        cx.api.call(reqwest::Method::POST, &path, &query, Some(&json!({ "text": body }))).await.map(drop)
    }

    async fn issue_labels(&self, cx: &Cx, number: u64, add: &[String], remove: &[String]) -> R<()> {
        let item = self.item(cx, number).await?;
        let same = |a: &str, b: &str| a.eq_ignore_ascii_case(b);
        let mut now = tags(&item["fields"]);
        now.retain(|t| !remove.iter().any(|r| same(r, t)));
        for tag in add {
            if tag.contains([';', ',']) {
                return Err("A tag cannot contain a comma or a semicolon.".into());
            }
            if !now.iter().any(|t| same(t, tag)) {
                now.push(tag.clone());
            }
        }
        // The revision refuses the change when somebody edited the item meanwhile.
        self.update(cx, number, json!([
            { "op": "test", "path": "/rev", "value": item["rev"] },
            { "op": "add", "path": "/fields/System.Tags", "value": now.join("; ") },
        ])).await
    }

    async fn issue_assignees(&self, cx: &Cx, number: u64, add: &[String], _: &[String]) -> R<()> {
        // A work item has one owner, so choosing somebody replaces the previous one.
        let who = match add.last() {
            Some(name) => {
                let people = self.people(cx).await?;
                let found = people.iter().find(|p| p["displayName"] == name.as_str());
                text(found.ok_or("Choose a member of this project.")?, "/uniqueName").to_string()
            }
            None => String::new(),
        };
        self.update(cx, number, json!([{ "op": "add", "path": "/fields/System.AssignedTo", "value": who }])).await
    }

    async fn pulls(&self, cx: &Cx, filter: &Filter) -> R {
        let status = match filter.state {
            "open" => "active",
            "merged" => "completed",
            "closed" => "abandoned",
            _ => "all",
        };
        let from = filter.after.as_deref().unwrap_or("0").parse::<u64>().map_err(|_| "Invalid page cursor.")?;
        let mut query = vec![
            ("searchCriteria.status", status.to_string()),
            ("$top", "50".into()),
            ("$skip", from.to_string()),
            version(V),
        ];
        if let Some(words) = &filter.search {
            query.push(("searchCriteria.title", words.clone()));
        }
        let found = cx.api.get(&format!("{}/pullrequests", repository(cx)), &query).await?;
        let mut rows: Vec<Value> = list(&found["value"]).map(|item| row(cx, item)).collect();
        let next = (rows.len() == 50).then(|| (from + 50).to_string());
        if !filter.descending() {
            rows.reverse();
        }
        Ok(cx.page("pullRequests", rows, next, json!({})))
    }

    async fn pull(&self, cx: &Cx, number: u64) -> R {
        let path = format!("{}/pullrequests/{number}", repository(cx));
        let paths = ["threads", "commits", "statuses"].map(|part| format!("{path}/{part}"));
        let one = [version(V)];
        let (item, threads, commits, statuses) = tokio::join!(
            self.read(cx, number),
            cx.api.get(&paths[0], &one),
            cx.api.get(&paths[1], &one),
            cx.api.get(&paths[2], &one),
        );
        let (item, threads) = (item?, threads?);
        let (commits, statuses) = (commits.unwrap_or_default(), statuses.unwrap_or_default());
        let (project, _) = split(cx);
        let artifact = format!("vstfs:///CodeReview/CodeReviewId/{}/{number}", text(&item, "/repository/project/id"));
        let policies_path = format!("/{project}/_apis/policy/evaluations");
        let policies_query = [("artifactId", artifact), version("7.1-preview.1")];
        let (policies, diff) = tokio::join!(cx.api.get(&policies_path, &policies_query), self.patch(cx, &item));
        let mut checks: Vec<Value> = Vec::new();
        let mut blocked = false;
        for policy in list(&policies.unwrap_or_default()["value"]) {
            let result = match text(policy, "/status") {
                "approved" => "SUCCESS",
                "notApplicable" => continue,
                "running" | "queued" => "PENDING",
                _ => "FAILURE",
            };
            let required = policy["configuration"]["isBlocking"] == true;
            blocked |= required && result != "SUCCESS";
            // A policy that waits for a review is no failed check.
            let build = policy["context"]["buildId"].as_u64();
            if build.is_none() && result == "FAILURE" {
                continue;
            }
            let name = policy.pointer("/configuration/settings/displayName").and_then(Value::as_str)
                .unwrap_or(text(policy, "/configuration/type/displayName"));
            let url = build.map(|id| format!("{}/{project}/_build/results?buildId={id}", cx.place.web)).unwrap_or_default();
            checks.push(check(name, result, &url));
        }
        // Newer entries of the same check replace the older ones.
        let mut latest = std::collections::BTreeMap::new();
        for status in list(&statuses["value"]) {
            latest.insert(format!("{}/{}", text(status, "/context/genre"), text(status, "/context/name")), status);
        }
        checks.extend(latest.into_iter().map(|(name, s)| {
            let result = match text(s, "/state") {
                "succeeded" => "SUCCESS",
                "pending" | "notSet" => "PENDING",
                "notApplicable" => "SKIPPED",
                _ => "FAILURE",
            };
            check(name.trim_start_matches('/'), result, text(s, "/targetUrl"))
        }));
        let patch = diff.map(|(patch, _)| patch).unwrap_or_default();
        let files: Vec<Value> = patch
            .split("diff --git ")
            .skip(1)
            .filter_map(|part| {
                let (_, name) = part.lines().next()?.rsplit_once(" b/")?;
                let (additions, deletions) = changed_lines(part);
                Some(json!({ "path": name, "additions": additions, "deletions": deletions }))
            })
            .collect();
        let sum = |key: &str| files.iter().filter_map(|f| f[key].as_u64()).sum::<u64>();
        let comments: Vec<Value> = list(&threads["value"])
            .filter(|t| t["isDeleted"] != true)
            .flat_map(|t| list(&t["comments"]).map(move |c| (t, c)))
            .filter(|(_, c)| c["commentType"] != "system" && c["isDeleted"] != true && !text(c, "/content").is_empty())
            .map(|(t, c)| json!({
                "id": format!("comment-{}-{}", t["id"], c["id"]), "author": user(&c["author"]),
                "body": c["content"], "createdAt": c["publishedDate"],
            }))
            .collect();
        let reviews: Vec<Value> = list(&item["reviewers"])
            .filter_map(|r| {
                let state = match r["vote"].as_i64()? {
                    0 => return None,
                    vote if vote > 0 => "APPROVED",
                    _ => "CHANGES_REQUESTED",
                };
                Some(json!({ "id": format!("review-{}", text(r, "/id")), "author": user(r), "body": "",
                    "submittedAt": item["creationDate"], "state": state }))
            })
            .collect();
        let (mergeable, status) = match text(&item, "/mergeStatus") {
            "conflicts" => ("CONFLICTING", "DIRTY"),
            "rejectedByPolicy" => ("MERGEABLE", "BLOCKED"),
            "succeeded" if blocked => ("MERGEABLE", "BLOCKED"),
            "succeeded" => ("MERGEABLE", "CLEAN"),
            _ => ("UNKNOWN", "UNKNOWN"),
        };
        let mut pull = row(cx, &item);
        let more = json!({
            "body": text(&item, "/description"), "headRefOid": item.pointer("/lastMergeSourceCommit/commitId"),
            "additions": sum("additions"), "deletions": sum("deletions"), "changedFiles": files.len(), "files": files,
            "commits": list(&commits["value"]).collect::<Vec<_>>().into_iter().rev().map(|c| json!({
                "oid": c["commitId"], "messageHeadline": subject(text(c, "/comment")), "committedDate": c.pointer("/committer/date"),
            })).collect::<Vec<_>>(),
            "comments": comments, "reviews": reviews, "mergeable": mergeable, "mergeStateStatus": status, "statusCheckRollup": checks,
        });
        pull.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        Ok(pull)
    }

    async fn diff(&self, cx: &Cx, number: u64) -> R<(String, bool, Value, Value)> {
        let item = self.read(cx, number).await?;
        let (diff, cut) = self.patch(cx, &item).await?;
        let head = item.pointer("/lastMergeSourceCommit/commitId").cloned().unwrap_or_default();
        Ok((diff, cut, row(cx, &item)["url"].clone(), head))
    }

    async fn pull_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        let path = format!("{}/pullrequests/{number}/threads", repository(cx));
        let thread = json!({ "comments": [{ "parentCommentId": 0, "content": body, "commentType": 1 }], "status": 1 });
        cx.api.call(reqwest::Method::POST, &path, &[version(V)], Some(&thread)).await.map(drop)
    }

    async fn review(&self, cx: &Cx, number: u64, approve: bool, body: &str) -> R<()> {
        if !body.is_empty() {
            self.pull_comment(cx, number, body).await?;
        }
        let me = self.me(cx).await?;
        let path = format!("{}/pullrequests/{number}/reviewers/{}", repository(cx), seg(text(&me, "/id")));
        let vote = json!({ "vote": if approve { 10 } else { -5 } });
        cx.api.call(reqwest::Method::PUT, &path, &[version(V)], Some(&vote)).await.map(drop)
    }

    async fn pull_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        let body = match state {
            "open" => json!({ "status": "active" }),
            "closed" => json!({ "status": "abandoned" }),
            _ => json!({ "isDraft": false }),
        };
        let path = format!("{}/pullrequests/{number}", repository(cx));
        cx.api.call(reqwest::Method::PATCH, &path, &[version(V)], Some(&body)).await.map(drop)
    }

    async fn merge(&self, cx: &Cx, number: u64, method: &str, head: &str) -> R<()> {
        let strategy = match method {
            "squash" => "squash",
            "rebase" => "rebase",
            _ => "noFastForward",
        };
        let path = format!("{}/pullrequests/{number}", repository(cx));
        let body = json!({
            "status": "completed", "lastMergeSourceCommit": { "commitId": head },
            "completionOptions": { "mergeStrategy": strategy, "deleteSourceBranch": false },
        });
        cx.api.call(reqwest::Method::PATCH, &path, &[version(V)], Some(&body)).await?;
        // The merge itself runs afterwards and may still fail.
        for _ in 0..12 {
            let item = self.read(cx, number).await?;
            match (text(&item, "/status"), text(&item, "/mergeStatus")) {
                ("completed", _) => return Ok(()),
                (_, "conflicts") => return Err("Azure DevOps found conflicts with the target branch.".into()),
                (_, "rejectedByPolicy" | "failure") => {
                    let why = text(&item, "/mergeFailureMessage");
                    return Err(format!("Azure DevOps did not merge this. {why}").trim_end().into());
                }
                _ => tokio::time::sleep(Duration::from_secs(1)).await,
            }
        }
        Err("Azure DevOps accepted the merge but has not finished it. Refresh in a moment.".into())
    }

    async fn pull_create(&self, cx: &Cx, new: &NewPull) -> R<String> {
        let target = cx.api.get(&repository(cx), &[version(V)]).await?;
        let base = new.base.as_deref().unwrap_or(branch(text(&target, "/defaultBranch")));
        let mut body = json!({
            "title": new.title, "description": new.body, "isDraft": new.draft,
            "sourceRefName": format!("refs/heads/{}", new.head), "targetRefName": format!("refs/heads/{base}"),
        });
        if let Some((project, name)) = new.fork.as_deref().and_then(|f| f.split_once('/')) {
            let fork = cx.api.get(&format!("/{}/_apis/git/repositories/{}", seg(project), seg(name)), &[version(V)]).await?;
            body["forkSource"] = json!({ "repository": { "id": fork["id"] } });
        }
        let path = format!("{}/pullrequests", repository(cx));
        let made = cx.api.call(reqwest::Method::POST, &path, &[version(V)], Some(&body)).await?.value;
        Ok(text(&row(cx, &made), "/url").into())
    }

    async fn head(&self, cx: &Cx, number: u64) -> R<Head> {
        let item = self.read(cx, number).await?;
        Ok(Head {
            branch: branch(text(&item, "/sourceRefName")).into(),
            same_repository: item["forkSource"].is_null() && item["status"] == "active",
            reference: None,
            fork_url: item.pointer("/forkSource/repository/remoteUrl").and_then(Value::as_str).map(String::from),
        })
    }

    async fn owners(&self, cx: &Cx) -> R<Vec<String>> {
        let found = cx.api.get("/_apis/projects", &[("$top", "200".into()), version(V)]).await?;
        Ok(list(&found["value"]).map(|p| text(p, "/name").to_string()).collect())
    }

    async fn create_repository(&self, cx: &Cx, owner: &str, name: &str, _: bool) -> R<Created> {
        let path = format!("/{}/_apis/git/repositories", seg(owner));
        let made = cx.api.call(reqwest::Method::POST, &path, &[version(V)], Some(&json!({ "name": name }))).await?.value;
        Ok(Created {
            https: text(&made, "/remoteUrl").into(),
            ssh: made["sshUrl"].as_str().map(String::from),
            url: text(&made, "/webUrl").into(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_spelling_of_an_azure_repository_is_the_same_place() {
        let expected = Some(("https://dev.azure.com/acme".to_string(), "Web Shop/app".to_string()));
        for (host, path) in [
            ("dev.azure.com", "acme/Web Shop/_git/app"),
            ("ssh.dev.azure.com", "v3/acme/Web Shop/app"),
            ("acme.visualstudio.com", "Web Shop/_git/app"),
            ("acme.visualstudio.com", "DefaultCollection/Web Shop/_git/app"),
        ] {
            assert_eq!(place(host, path), expected, "{host}/{path}");
        }
        assert_eq!(place("dev.azure.com", "acme/_git/app").unwrap().1, "app/app");
        assert_eq!(place("dev.azure.com", "acme/project"), None);
    }

    #[test]
    fn one_negative_vote_outweighs_approvals() {
        let with = |votes: &[i64]| json!({ "reviewers": votes.iter().map(|v| json!({ "vote": v })).collect::<Vec<_>>() });
        assert_eq!(decision(&with(&[10, -5])), "CHANGES_REQUESTED");
        assert_eq!(decision(&with(&[10, 0])), "APPROVED");
        assert_eq!(decision(&with(&[0])), "");
        assert_eq!(quoted("it's"), "'it''s'");
    }
}
