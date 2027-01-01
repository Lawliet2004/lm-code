//! Forgejo and Gitea, on Codeberg or on a server of one's own.
use super::*;
use reqwest::Method;

pub(super) struct Forgejo;

fn repository(cx: &Cx) -> String {
    format!("/repos/{}", segs(&cx.place.path))
}

fn user(value: &Value) -> Value {
    person(text(value, "/login"), text(value, "/avatar_url"))
}

fn labels(value: &Value) -> Vec<Value> {
    list(value).map(|l| label(text(l, "/name"), text(l, "/color"), text(l, "/description"))).collect()
}

fn issue_row(item: &Value) -> Value {
    json!({
        "id": format!("issue-{}", item["number"]), "number": item["number"], "title": item["title"],
        "state": if item["state"] == "closed" { "CLOSED" } else { "OPEN" },
        "url": item["html_url"], "createdAt": item["created_at"], "updatedAt": item["updated_at"],
        "closedAt": item["closed_at"], "author": user(&item["user"]),
        "assignees": list(&item["assignees"]).map(user).collect::<Vec<_>>(),
        "labels": labels(&item["labels"]), "commentsCount": item["comments"],
    })
}

/// A pull request, or the issue that stands for it in a search.
fn pull_row(item: &Value) -> Value {
    let merged = item["merged"] == true || item.pointer("/pull_request/merged") == Some(&json!(true));
    let title = text(item, "/title");
    let mut row = issue_row(item);
    row["id"] = json!(format!("pull-{}", item["number"]));
    row["state"] = json!(if merged { "MERGED" } else if item["state"] == "closed" { "CLOSED" } else { "OPEN" });
    row["isDraft"] = json!(item["draft"] == true || without_draft(title).len() < title.trim_start().len());
    row["mergedAt"] = item["merged_at"].clone();
    row["isCrossRepository"] = json!(item.pointer("/head/repo_id") != item.pointer("/base/repo_id"));
    for (key, pointer) in [
        ("headRefName", "/head/ref"),
        ("baseRefName", "/base/ref"),
        ("additions", "/additions"),
        ("deletions", "/deletions"),
    ] {
        row[key] = item.pointer(pointer).cloned().unwrap_or_default();
    }
    row
}

fn reaction_list(value: &Value, me: Option<&str>) -> Vec<Value> {
    reactions(list(value).filter_map(|r| {
        let (content, ..) = REACTIONS.iter().find(|(_, name, _)| r["content"] == *name)?;
        Some((*content, me.is_some_and(|me| text(r, "/user/login") == me)))
    }))
}

fn sort(filter: &Filter) -> String {
    match filter.sort {
        Sort::Updated => "recentupdate",
        Sort::Newest => "newest",
        Sort::Oldest => "oldest",
    }
    .into()
}

impl Forgejo {
    async fn list(&self, cx: &Cx, path: &str, mut query: Vec<(&'static str, String)>, filter: &Filter) -> R<(Vec<Value>, Option<String>)> {
        let page = filter.page()?;
        query.extend([("limit", "50".to_string()), ("page", page.to_string()), ("sort", sort(filter))]);
        let state = if filter.state == "merged" { "closed" } else { filter.state };
        query.push(("state", state.into()));
        if let Some(text) = &filter.search {
            query.push(("q", text.clone()));
        }
        // The server splits this list at commas.
        query.extend(filter.label.clone().filter(|name| !name.contains(',')).map(|name| ("labels", name)));
        let reply = cx.api.reply(&format!("{}{path}", repository(cx)), &query).await?;
        let items: Vec<Value> = list(&reply.value).cloned().collect();
        // A server may cap a page below the 50 asked for, so its own link decides.
        let more = match reply.headers.get("link").and_then(|v| v.to_str().ok()) {
            Some(link) => link.contains("rel=\"next\""),
            None => items.len() == 50,
        };
        Ok((items, more.then(|| (page + 1).to_string())))
    }

    async fn count(&self, cx: &Cx, kind: &str, state: &str) -> Value {
        let query = [("type", kind.to_string()), ("state", state.into()), ("limit", "1".into())];
        let reply = cx.api.reply(&format!("{}/issues", repository(cx)), &query).await;
        reply.ok().and_then(|r| r.number("x-total-count")).map_or(Value::Null, |n| json!(n))
    }

    /// Labels of the repository and of its organization, with their numbers.
    async fn all_labels(&self, cx: &Cx) -> R<Vec<Value>> {
        let all = [("limit", "100".to_string())];
        let owner = cx.place.path.split('/').next().unwrap_or("");
        let (own, shared) = (format!("{}/labels", repository(cx)), format!("/orgs/{}/labels", seg(owner)));
        let (own, shared) = tokio::join!(cx.api.get(&own, &all), cx.api.get(&shared, &all));
        Ok(list(&own?).chain(list(&shared.unwrap_or_default())).cloned().collect())
    }

    async fn label_numbers(&self, cx: &Cx, names: &[String]) -> R<Vec<Value>> {
        let known = self.all_labels(cx).await?;
        names
            .iter()
            .map(|name| {
                let found = known.iter().find(|l| l["name"] == name.as_str());
                found.map(|l| l["id"].clone()).ok_or_else(|| format!("There is no label named {name}."))
            })
            .collect()
    }

    /// Comments and events come from one timeline. Older servers only list comments.
    async fn history(&self, cx: &Cx, number: u64) -> R<(Vec<Value>, Vec<Value>)> {
        let path = format!("{}/issues/{number}", repository(cx));
        let all = [("limit", "200".to_string())];
        let entries = match cx.api.get(&format!("{path}/timeline"), &all).await {
            Ok(entries) if entries.is_array() => entries,
            _ => cx.api.get(&format!("{path}/comments"), &all).await?,
        };
        let (mut comments, mut events) = (Vec::new(), Vec::new());
        for entry in list(&entries) {
            let kind = entry["type"].as_str().unwrap_or("comment");
            let mut push = |kind: &str, key: &str, value: Value| {
                let mut item = event(kind, user(&entry["user"]), entry["created_at"].clone());
                item[key] = value;
                events.push(item);
            };
            match kind {
                "comment" => comments.push(json!({
                    "id": format!("comment-{}", entry["id"]), "author": user(&entry["user"]), "body": entry["body"],
                    "createdAt": entry["created_at"], "updatedAt": entry["updated_at"], "url": entry["html_url"],
                })),
                "close" => push("closed", "stateReason", Value::Null),
                "reopen" => push("reopened", "stateReason", Value::Null),
                "label" if entry["label"].is_object() => {
                    let kind = if text(entry, "/body") == "1" { "labeled" } else { "unlabeled" };
                    push(kind, "label", labels(&json!([entry["label"]])).remove(0));
                }
                "assignees" => {
                    let kind = if entry["removed_assignee"] == true { "unassigned" } else { "assigned" };
                    push(kind, "assignee", user(&entry["assignee"]));
                }
                "change_title" => push("renamed", "currentTitle", entry["new_title"].clone()),
                _ => {}
            }
        }
        Ok((comments, events))
    }
}

#[async_trait]
impl Forge for Forgejo {
    async fn viewer(&self, cx: &Cx) -> R<(String, String)> {
        let me = cx.api.get("/user", &[]).await?;
        Ok((text(&me, "/login").into(), text(&me, "/full_name").into()))
    }

    async fn issues(&self, cx: &Cx, filter: &Filter) -> R {
        let (page, open, closed) = tokio::join!(
            self.list(cx, "/issues", vec![("type", "issues".into())], filter),
            self.count(cx, "issues", "open"),
            self.count(cx, "issues", "closed"),
        );
        let (items, next) = page?;
        // Gitea before 1.13 ignores the type and mixes pull requests in.
        let rows = items.iter().filter(|i| i["pull_request"].is_null()).map(issue_row).collect();
        Ok(cx.page("issues", rows, next, json!({ "open": open, "closed": closed })))
    }

    async fn issue(&self, cx: &Cx, number: u64) -> R {
        let path = format!("{}/issues/{number}", repository(cx));
        let reactions_path = format!("{path}/reactions");
        let (item, history, found) = tokio::join!(
            cx.api.get(&path, &[]),
            self.history(cx, number),
            cx.api.get(&reactions_path, &[]),
        );
        let (item, (mut comments, events)) = (item?, history?);
        let me = cx.login.as_deref();
        // One request for each comment, so only the first ones are asked.
        let base = repository(cx);
        let paths: Vec<String> = comments
            .iter()
            .take(30)
            .map(|c| format!("{base}/issues/comments/{}/reactions", text(c, "/id").trim_start_matches("comment-")))
            .collect();
        let found_there = futures_util::future::join_all(paths.iter().map(|p| cx.api.get(p, &[]))).await;
        for (comment, found) in comments.iter_mut().zip(found_there) {
            comment["reactions"] = json!(reaction_list(&found.unwrap_or_default(), me));
        }
        let mut issue = issue_row(&item);
        issue["body"] = json!(text(&item, "/body"));
        issue["reactions"] = json!(reaction_list(&found.unwrap_or_default(), me));
        issue["comments"] = json!(comments);
        issue["events"] = json!(events);
        Ok(issue)
    }

    async fn issue_meta(&self, cx: &Cx) -> R {
        let path = format!("{}/assignees", repository(cx));
        let (known, people) = tokio::join!(self.all_labels(cx), cx.api.get(&path, &[]));
        let people = people.unwrap_or_default();
        Ok(json!({ "labels": labels(&json!(known?)), "assignableUsers": list(&people).map(user).collect::<Vec<_>>() }))
    }

    async fn issue_create(&self, cx: &Cx, title: &str, body: &str, names: &[String]) -> R<String> {
        let labels = if names.is_empty() { vec![] } else { self.label_numbers(cx, names).await? };
        let made = cx
            .api
            .post(&format!("{}/issues", repository(cx)), json!({ "title": title, "body": body, "labels": labels }))
            .await?;
        Ok(text(&made, "/html_url").into())
    }

    async fn issue_edit(&self, cx: &Cx, number: u64, title: &str, body: &str) -> R<()> {
        let path = format!("{}/issues/{number}", repository(cx));
        cx.api.patch(&path, json!({ "title": title, "body": body })).await.map(drop)
    }

    async fn issue_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        if !matches!(state, "open" | "closed") {
            return cx.cannot("this state");
        }
        cx.api.patch(&format!("{}/issues/{number}", repository(cx)), json!({ "state": state })).await.map(drop)
    }

    async fn issue_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        cx.api.post(&format!("{}/issues/{number}/comments", repository(cx)), json!({ "body": body })).await.map(drop)
    }

    async fn issue_labels(&self, cx: &Cx, number: u64, add: &[String], remove: &[String]) -> R<()> {
        let path = format!("{}/issues/{number}/labels", repository(cx));
        if !add.is_empty() {
            let labels = self.label_numbers(cx, add).await?;
            cx.api.post(&path, json!({ "labels": labels })).await?;
        }
        if !remove.is_empty() {
            for id in self.label_numbers(cx, remove).await? {
                cx.api.call(Method::DELETE, &format!("{path}/{id}"), &[], None).await?;
            }
        }
        Ok(())
    }

    async fn issue_assignees(&self, cx: &Cx, number: u64, add: &[String], remove: &[String]) -> R<()> {
        let path = format!("{}/issues/{number}", repository(cx));
        let item = cx.api.get(&path, &[]).await?;
        let mut names: Vec<String> = list(&item["assignees"])
            .map(|p| text(p, "/login").to_string())
            .filter(|name| !remove.contains(name))
            .collect();
        names.extend(add.iter().filter(|name| !names.contains(name)).cloned().collect::<Vec<_>>());
        cx.api.patch(&path, json!({ "assignees": names })).await.map(drop)
    }

    async fn reaction(&self, cx: &Cx, subject: &str, content: &str, remove: bool) -> R<()> {
        let (kind, id) = subject.split_once('-').ok_or("Choose a comment first.")?;
        let id: u64 = id.parse().map_err(|_| "Choose a comment first.")?;
        let base = repository(cx);
        let path = match kind {
            "issue" => format!("{base}/issues/{id}/reactions"),
            "comment" => format!("{base}/issues/comments/{id}/reactions"),
            _ => return Err("Choose a comment first.".into()),
        };
        let (_, name, _) = REACTIONS.iter().find(|(c, ..)| *c == content).ok_or("Unsupported reaction.")?;
        let method = if remove { Method::DELETE } else { Method::POST };
        cx.api.call(method, &path, &[], Some(&json!({ "content": name }))).await.map(drop)
    }

    async fn pulls(&self, cx: &Cx, filter: &Filter) -> R {
        // Only the list of issues can be searched, and it names no branches.
        let list = if filter.search.is_some() || filter.label.is_some() {
            self.list(cx, "/issues", vec![("type", "pulls".into())], filter)
        } else {
            self.list(cx, "/pulls", vec![], filter)
        };
        // Merged ones are counted as closed, so only the open total is exact.
        let (page, open) = tokio::join!(list, self.count(cx, "pulls", "open"));
        let (items, next) = page?;
        let rows = items
            .iter()
            .map(pull_row)
            .filter(|row| match filter.state {
                "merged" => row["state"] == "MERGED",
                "closed" => row["state"] == "CLOSED",
                _ => true,
            })
            .collect();
        Ok(cx.page("pullRequests", rows, next, json!({ "open": open, "closed": null, "merged": null })))
    }

    async fn pull(&self, cx: &Cx, number: u64) -> R {
        let path = format!("{}/pulls/{number}", repository(cx));
        let all = [("limit", "100".to_string())];
        let (files_path, commits_path, reviews_path) = (format!("{path}/files"), format!("{path}/commits"), format!("{path}/reviews"));
        let (item, history, files, commits, reviews) = tokio::join!(
            cx.api.get(&path, &[]),
            self.history(cx, number),
            cx.api.get(&files_path, &all),
            cx.api.get(&commits_path, &all),
            cx.api.get(&reviews_path, &all),
        );
        let (item, (comments, _)) = (item?, history?);
        let (files, commits, reviews) = (files.unwrap_or_default(), commits.unwrap_or_default(), reviews.unwrap_or_default());
        let sha = text(&item, "/head/sha");
        let status = if sha.is_empty() {
            Value::Null
        } else {
            cx.api.get(&format!("{}/commits/{}/status", repository(cx), seg(sha)), &[]).await.unwrap_or_default()
        };
        let checks: Vec<Value> = list(&status["statuses"])
            .map(|s| {
                let result = match s["status"].as_str().or(s["state"].as_str()).unwrap_or("") {
                    "success" => "SUCCESS",
                    "pending" => "PENDING",
                    "warning" => "NEUTRAL",
                    "skipped" => "SKIPPED",
                    _ => "FAILURE",
                };
                check(text(s, "/context"), result, text(s, "/target_url"))
            })
            .collect();
        let reviews: Vec<Value> = list(&reviews)
            .filter(|r| r["state"] != "PENDING" && r["state"] != "REQUEST_REVIEW")
            .map(|r| {
                let state = match text(r, "/state") {
                    _ if r["dismissed"] == true => "DISMISSED",
                    "APPROVED" => "APPROVED",
                    "REQUEST_CHANGES" => "CHANGES_REQUESTED",
                    _ => "COMMENTED",
                };
                json!({ "id": format!("review-{}", r["id"]), "author": user(&r["user"]), "body": text(r, "/body"),
                    "submittedAt": r["submitted_at"], "state": state })
            })
            .collect();
        let mut pull = pull_row(&item);
        // A draft is never "mergeable", which says nothing about conflicts.
        let (mergeable, status) = match (item["state"] == "closed", pull["isDraft"] == true, item["mergeable"] == true) {
            (true, ..) | (_, true, false) => ("UNKNOWN", "UNKNOWN"),
            (.., true) => ("MERGEABLE", "CLEAN"),
            _ => ("CONFLICTING", "DIRTY"),
        };
        let more = json!({
            "body": text(&item, "/body"), "headRefOid": item.pointer("/head/sha"),
            "changedFiles": item["changed_files"].as_u64().unwrap_or(list(&files).count() as u64),
            "additions": item["additions"].as_u64().unwrap_or(0), "deletions": item["deletions"].as_u64().unwrap_or(0),
            "files": list(&files).map(|f| json!({
                "path": f["filename"], "additions": f["additions"], "deletions": f["deletions"],
            })).collect::<Vec<_>>(),
            "commits": list(&commits).collect::<Vec<_>>().into_iter().rev().map(|c| json!({
                "oid": c["sha"], "messageHeadline": subject(text(c, "/commit/message")),
                "committedDate": c.pointer("/commit/committer/date"),
            })).collect::<Vec<_>>(),
            "comments": comments, "reviewDecision": decision(&reviews), "reviews": reviews,
            "mergeable": mergeable, "mergeStateStatus": status, "statusCheckRollup": checks,
        });
        pull.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        Ok(pull)
    }

    async fn diff(&self, cx: &Cx, number: u64) -> R<(String, bool, Value, Value)> {
        let path = format!("{}/pulls/{number}", repository(cx));
        let (diff, cut) = cx.api.text(&format!("{path}.diff"), &[], DIFF_LIMIT).await?;
        let item = cx.api.get(&path, &[]).await?;
        Ok((diff, cut, item["html_url"].clone(), item.pointer("/head/sha").cloned().unwrap_or_default()))
    }

    async fn pull_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        self.issue_comment(cx, number, body).await
    }

    async fn review(&self, cx: &Cx, number: u64, approve: bool, body: &str) -> R<()> {
        let event = if approve { "APPROVED" } else { "REQUEST_CHANGES" };
        let path = format!("{}/pulls/{number}/reviews", repository(cx));
        cx.api.post(&path, json!({ "event": event, "body": body })).await.map(drop)
    }

    async fn pull_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        let path = format!("{}/pulls/{number}", repository(cx));
        let body = if state == "ready" {
            json!({ "title": without_draft(text(&cx.api.get(&path, &[]).await?, "/title")) })
        } else {
            json!({ "state": state })
        };
        cx.api.patch(&path, body).await.map(drop)
    }

    async fn pull_base(&self, cx: &Cx, number: u64, base: &str) -> R<()> {
        cx.api.patch(&format!("{}/pulls/{number}", repository(cx)), json!({ "base": base })).await.map(drop)
    }

    async fn merge(&self, cx: &Cx, number: u64, method: &str, head: &str) -> R<()> {
        let path = format!("{}/pulls/{number}/merge", repository(cx));
        cx.api.post(&path, json!({ "Do": method, "head_commit_id": head })).await.map(drop)
    }

    async fn pull_create(&self, cx: &Cx, new: &NewPull) -> R<String> {
        let base = match &new.base {
            Some(base) => base.clone(),
            None => text(&cx.api.get(&repository(cx), &[]).await?, "/default_branch").into(),
        };
        let head = match new.fork.as_deref().and_then(|f| f.split('/').next()) {
            Some(owner) => format!("{owner}:{}", new.head),
            None => new.head.clone(),
        };
        let title = if new.draft { format!("WIP: {}", new.title) } else { new.title.clone() };
        let made = cx
            .api
            .post(&format!("{}/pulls", repository(cx)), json!({ "title": title, "body": new.body, "head": head, "base": base }))
            .await?;
        Ok(text(&made, "/html_url").into())
    }

    async fn head(&self, cx: &Cx, number: u64) -> R<Head> {
        let item = cx.api.get(&format!("{}/pulls/{number}", repository(cx)), &[]).await?;
        Ok(Head {
            branch: text(&item, "/head/ref").into(),
            same_repository: item["state"] == "open"
                && item.pointer("/head/repo_id").is_some()
                && item.pointer("/head/repo_id") == item.pointer("/base/repo_id"),
            reference: Some(format!("refs/pull/{number}/head")),
            fork_url: None,
        })
    }

    async fn owners(&self, cx: &Cx) -> R<Vec<String>> {
        let all = [("limit", "50".to_string())];
        let (me, groups) = tokio::join!(self.viewer(cx), cx.api.get("/user/orgs", &all));
        let mut owners = vec![me?.0];
        owners.extend(list(&groups.unwrap_or_default()).map(|g| {
            g["username"].as_str().or(g["name"].as_str()).unwrap_or("").to_string()
        }).filter(|name| !name.is_empty()));
        Ok(owners)
    }

    async fn create_repository(&self, cx: &Cx, owner: &str, name: &str, private: bool) -> R<Created> {
        let path = if owner == self.viewer(cx).await?.0 { "/user/repos".to_string() } else { format!("/orgs/{}/repos", seg(owner)) };
        let made = cx.api.post(&path, json!({ "name": name, "private": private, "auto_init": false })).await?;
        Ok(Created {
            https: text(&made, "/clone_url").into(),
            ssh: made["ssh_url"].as_str().map(String::from),
            url: text(&made, "/html_url").into(),
        })
    }
}

/// The last decision of each reviewer counts, and one request for changes outweighs approvals.
pub(super) fn decision(reviews: &[Value]) -> &'static str {
    let mut last = std::collections::BTreeMap::new();
    for review in reviews {
        if matches!(text(review, "/state"), "APPROVED" | "CHANGES_REQUESTED" | "DISMISSED") {
            last.insert(text(review, "/author/login"), text(review, "/state"));
        }
    }
    if last.values().any(|s| *s == "CHANGES_REQUESTED") {
        "CHANGES_REQUESTED"
    } else if last.values().any(|s| *s == "APPROVED") {
        "APPROVED"
    } else {
        ""
    }
}
