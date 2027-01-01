//! GitLab.com and self-managed GitLab servers.
use super::*;

pub(super) struct GitLab;

fn project(cx: &Cx) -> String {
    format!("/projects/{}", seg(&cx.place.path))
}

fn user(value: &Value) -> Value {
    person(text(value, "/username"), text(value, "/avatar_url"))
}

/// Lists answer with full labels, single items with names only.
fn labels(value: &Value, known: &[Value]) -> Vec<Value> {
    list(value)
        .map(|item| match item.as_str() {
            Some(name) => known
                .iter()
                .find(|l| l["name"] == name)
                .cloned()
                .unwrap_or_else(|| label(name, "", "")),
            None => label(text(item, "/name"), text(item, "/color"), text(item, "/description")),
        })
        .collect()
}

fn issue_row(item: &Value, known: &[Value]) -> Value {
    json!({
        "id": format!("issue-{}", item["iid"]), "number": item["iid"], "title": item["title"],
        "state": if item["state"] == "closed" { "CLOSED" } else { "OPEN" },
        "url": item["web_url"], "createdAt": item["created_at"], "updatedAt": item["updated_at"],
        "closedAt": item["closed_at"], "author": user(&item["author"]),
        "assignees": list(&item["assignees"]).map(user).collect::<Vec<_>>(),
        "labels": labels(&item["labels"], known), "commentsCount": item["user_notes_count"],
    })
}

fn pull_row(item: &Value, known: &[Value]) -> Value {
    let state = match text(item, "/state") {
        "merged" => "MERGED",
        "closed" => "CLOSED",
        _ => "OPEN",
    };
    json!({
        "id": format!("pull-{}", item["iid"]), "number": item["iid"], "title": item["title"], "state": state,
        "url": item["web_url"], "createdAt": item["created_at"], "updatedAt": item["updated_at"],
        "closedAt": item["closed_at"], "mergedAt": item["merged_at"],
        "isDraft": item["draft"] == true || item["work_in_progress"] == true,
        "author": user(&item["author"]), "labels": labels(&item["labels"], known),
        "headRefName": item["source_branch"], "baseRefName": item["target_branch"],
        "isCrossRepository": item["source_project_id"] != item["target_project_id"],
        "commentsCount": item["user_notes_count"],
    })
}

/// `3/6a9c…`: the merge request and one of its conversations.
fn talk(id: &str) -> R<(u64, &str)> {
    id.split_once('/')
        .and_then(|(number, talk)| Some((number.parse().ok()?, talk)))
        .filter(|(_, talk)| !talk.is_empty() && talk.len() <= 100 && talk.bytes().all(|c| c.is_ascii_alphanumeric()))
        .ok_or_else(|| "Load the merge request again.".into())
}

fn job(status: &str) -> &'static str {
    match status {
        "success" => "SUCCESS",
        "failed" => "FAILURE",
        "canceled" | "canceling" | "skipped" => "SKIPPED",
        "manual" | "scheduled" => "NEUTRAL",
        _ => "PENDING",
    }
}

fn patch(file: &Value) -> String {
    let flag = |name: &str| file[name] == true;
    let status = if flag("new_file") { "added" } else if flag("deleted_file") { "deleted" } else { "changed" };
    file_patch(text(file, "/old_path"), text(file, "/new_path"), status, text(file, "/diff"))
}

impl GitLab {
    async fn list(&self, cx: &Cx, filter: &Filter, what: &str) -> R<(Vec<Value>, Option<String>, Option<u64>)> {
        let state = match filter.state {
            "open" => "opened",
            other => other,
        };
        let mut query = vec![
            ("state", state.to_string()),
            ("order_by", if filter.sort == Sort::Updated { "updated_at" } else { "created_at" }.into()),
            ("sort", if filter.descending() { "desc" } else { "asc" }.into()),
            ("per_page", "50".into()),
            ("page", filter.page()?.to_string()),
            ("with_labels_details", "true".into()),
        ];
        if let Some(text) = &filter.search {
            query.push(("search", text.clone()));
        }
        query.extend(filter.label.clone().map(|name| ("labels", name)));
        let reply = cx.api.reply(&format!("{}/{what}", project(cx)), &query).await?;
        let next = reply.number("x-next-page").map(|page| page.to_string());
        let total = reply.number("x-total");
        Ok((list(&reply.value).cloned().collect(), next, total))
    }

    /// Every list request names how many there are in all, so one row is enough to count.
    async fn count(&self, cx: &Cx, what: &str, state: &str) -> Value {
        let query = [("state", state.to_string()), ("per_page", "1".into())];
        let reply = cx.api.reply(&format!("{}/{what}", project(cx)), &query).await;
        reply.ok().and_then(|r| r.number("x-total")).map_or(Value::Null, |n| json!(n))
    }

    async fn all_labels(&self, cx: &Cx) -> Vec<Value> {
        let found = cx.api.get(&format!("{}/labels", project(cx)), &[("per_page", "100".into())]).await;
        labels(&found.unwrap_or_default(), &[])
    }

    async fn people(&self, cx: &Cx) -> R<Vec<Value>> {
        let found = cx.api.get(&format!("{}/members/all", project(cx)), &[("per_page", "100".into())]).await?;
        Ok(list(&found).filter(|m| m["state"].as_str().is_none_or(|s| s == "active")).cloned().collect())
    }

    async fn notes(&self, cx: &Cx, path: &str) -> R<Vec<Value>> {
        let query = [("sort", "asc".to_string()), ("order_by", "created_at".into()), ("per_page", "100".into())];
        Ok(list(&cx.api.get(&format!("{path}/notes"), &query).await?).cloned().collect())
    }
}

fn comment(note: &Value) -> Value {
    json!({
        "id": format!("note-{}", note["id"]), "author": user(&note["author"]), "body": note["body"],
        "createdAt": note["created_at"], "updatedAt": note["updated_at"],
    })
}

#[async_trait]
impl Forge for GitLab {
    async fn viewer(&self, cx: &Cx) -> R<(String, String)> {
        let me = cx.api.get("/user", &[]).await?;
        Ok((text(&me, "/username").into(), text(&me, "/name").into()))
    }

    async fn issues(&self, cx: &Cx, filter: &Filter) -> R {
        let (page, open, closed) = tokio::join!(
            self.list(cx, filter, "issues"),
            self.count(cx, "issues", "opened"),
            self.count(cx, "issues", "closed"),
        );
        let (items, next, _) = page?;
        let rows = items.iter().map(|i| issue_row(i, &[])).collect();
        Ok(cx.page("issues", rows, next, json!({ "open": open, "closed": closed })))
    }

    async fn issue(&self, cx: &Cx, number: u64) -> R {
        let path = format!("{}/issues/{number}", project(cx));
        let all = [("per_page", "100".to_string())];
        let (labels_path, states_path, awards_path) = (
            format!("{path}/resource_label_events"),
            format!("{path}/resource_state_events"),
            format!("{path}/award_emoji"),
        );
        let (item, notes, known, labelled, states, awards) = tokio::join!(
            cx.api.get(&path, &[]),
            self.notes(cx, &path),
            self.all_labels(cx),
            cx.api.get(&labels_path, &all),
            cx.api.get(&states_path, &all),
            cx.api.get(&awards_path, &all),
        );
        let (item, notes) = (item?, notes?);
        let me = cx.login.as_deref();
        let mut events: Vec<Value> = Vec::new();
        for change in list(&labelled.unwrap_or_default()).filter(|c| c["label"].is_object()) {
            let kind = if change["action"] == "remove" { "unlabeled" } else { "labeled" };
            let mut entry = event(kind, user(&change["user"]), change["created_at"].clone());
            entry["label"] = labels(&json!([change["label"]]), &[]).remove(0);
            events.push(entry);
        }
        for change in list(&states.unwrap_or_default()) {
            let state = text(change, "/state");
            if matches!(state, "closed" | "reopened") {
                events.push(event(state, user(&change["user"]), change["created_at"].clone()));
            }
        }
        for note in notes.iter().filter(|n| n["system"] == true) {
            let mut entry = event("note", user(&note["author"]), note["created_at"].clone());
            entry["text"] = json!(subject(text(note, "/body")));
            events.push(entry);
        }
        let mut issue = issue_row(&item, &known);
        let awards = awards.unwrap_or_default();
        issue["reactions"] = json!(reactions(list(&awards).filter_map(|award| {
            let (content, ..) = REACTIONS.iter().find(|(.., name)| award["name"] == *name)?;
            Some((*content, me.is_some_and(|me| text(award, "/user/username") == me)))
        })));
        issue["body"] = json!(text(&item, "/description"));
        issue["comments"] = notes.iter().filter(|n| n["system"] != true).map(comment).collect();
        issue["events"] = json!(events);
        Ok(issue)
    }

    async fn issue_meta(&self, cx: &Cx) -> R {
        let (labels, people) = tokio::join!(self.all_labels(cx), self.people(cx));
        Ok(json!({ "labels": labels, "assignableUsers": people?.iter().map(user).collect::<Vec<_>>() }))
    }

    async fn issue_create(&self, cx: &Cx, title: &str, body: &str, labels: &[String]) -> R<String> {
        let made = cx
            .api
            .post(&format!("{}/issues", project(cx)), json!({ "title": title, "description": body, "labels": labels.join(",") }))
            .await?;
        Ok(text(&made, "/web_url").into())
    }

    async fn issue_edit(&self, cx: &Cx, number: u64, title: &str, body: &str) -> R<()> {
        let path = format!("{}/issues/{number}", project(cx));
        cx.api.put(&path, json!({ "title": title, "description": body })).await.map(drop)
    }

    async fn issue_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        let event = match state {
            "open" => "reopen",
            "closed" => "close",
            _ => return cx.cannot("this state"),
        };
        let path = format!("{}/issues/{number}", project(cx));
        cx.api.put(&path, json!({ "state_event": event })).await.map(drop)
    }

    async fn issue_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        cx.api.post(&format!("{}/issues/{number}/notes", project(cx)), json!({ "body": body })).await.map(drop)
    }

    async fn issue_labels(&self, cx: &Cx, number: u64, add: &[String], remove: &[String]) -> R<()> {
        let mut body = json!({});
        if !add.is_empty() {
            body["add_labels"] = json!(add.join(","));
        }
        if !remove.is_empty() {
            body["remove_labels"] = json!(remove.join(","));
        }
        cx.api.put(&format!("{}/issues/{number}", project(cx)), body).await.map(drop)
    }

    async fn issue_assignees(&self, cx: &Cx, number: u64, add: &[String], remove: &[String]) -> R<()> {
        let path = format!("{}/issues/{number}", project(cx));
        let (item, people) = tokio::join!(cx.api.get(&path, &[]), self.people(cx));
        let (item, people) = (item?, people?);
        let mut ids: Vec<Value> = list(&item["assignees"])
            .filter(|p| !remove.iter().any(|name| p["username"] == name.as_str()))
            .map(|p| p["id"].clone())
            .collect();
        for name in add {
            let person = people.iter().find(|p| p["username"] == name.as_str()).ok_or("Choose a member of this project.")?;
            if !ids.contains(&person["id"]) {
                ids.push(person["id"].clone());
            }
        }
        if ids.is_empty() {
            ids.push(json!(0));
        }
        cx.api.put(&path, json!({ "assignee_ids": ids })).await.map(drop)
    }

    async fn reaction(&self, cx: &Cx, subject: &str, content: &str, remove: bool) -> R<()> {
        let number: u64 = subject
            .strip_prefix("issue-")
            .and_then(|n| n.parse().ok())
            .ok_or("Reactions to comments are not available for GitLab here.")?;
        let (.., name) = REACTIONS.iter().find(|(c, ..)| *c == content).ok_or("Unsupported reaction.")?;
        let path = format!("{}/issues/{number}/award_emoji", project(cx));
        if !remove {
            return cx.api.post(&path, json!({ "name": name })).await.map(drop);
        }
        let me = self.viewer(cx).await?.0;
        let awards = cx.api.get(&path, &[("per_page", "100".into())]).await?;
        let Some(mine) = list(&awards).find(|a| a["name"] == *name && text(a, "/user/username") == me) else {
            return Ok(());
        };
        cx.api.call(reqwest::Method::DELETE, &format!("{path}/{}", mine["id"]), &[], None).await.map(drop)
    }

    async fn pulls(&self, cx: &Cx, filter: &Filter) -> R {
        let (page, open, closed, merged) = tokio::join!(
            self.list(cx, filter, "merge_requests"),
            self.count(cx, "merge_requests", "opened"),
            self.count(cx, "merge_requests", "closed"),
            self.count(cx, "merge_requests", "merged"),
        );
        let (items, next, _) = page?;
        let rows = items.iter().map(|i| pull_row(i, &[])).collect();
        Ok(cx.page("pullRequests", rows, next, json!({ "open": open, "closed": closed, "merged": merged })))
    }

    async fn pull(&self, cx: &Cx, number: u64) -> R {
        let path = format!("{}/merge_requests/{number}", project(cx));
        let all = [("per_page", "100".to_string())];
        let (files_path, commits_path, approvals_path, reviewers_path) = (
            format!("{path}/diffs"),
            format!("{path}/commits"),
            format!("{path}/approvals"),
            format!("{path}/reviewers"),
        );
        let (item, notes, files, commits, approvals, reviewers, known) = tokio::join!(
            cx.api.get(&path, &[]),
            self.notes(cx, &path),
            cx.api.get(&files_path, &all),
            cx.api.get(&commits_path, &all),
            cx.api.get(&approvals_path, &[]),
            cx.api.get(&reviewers_path, &[]),
            self.all_labels(cx),
        );
        let item = item?;
        let (notes, files, commits) = (notes?, files.unwrap_or_default(), commits.unwrap_or_default());
        // Approval rules are a paid feature. Without them there is nothing to wait for.
        let (approvals, reviewers) = (approvals.unwrap_or_default(), reviewers.unwrap_or_default());
        let mut checks = Vec::new();
        if let Some(pipeline) = item["head_pipeline"].as_object() {
            let owner = pipeline.get("project_id").unwrap_or(&item["project_id"]);
            let jobs = cx.api.get(&format!("/projects/{owner}/pipelines/{}/jobs", pipeline["id"]), &all).await;
            checks = list(&jobs.unwrap_or_default())
                .map(|j| {
                    let allowed = j["allow_failure"] == true && j["status"] == "failed";
                    let result = if allowed { "NEUTRAL" } else { job(text(j, "/status")) };
                    check(text(j, "/name"), result, text(j, "/web_url"))
                })
                .collect();
            if checks.is_empty() {
                checks.push(check("Pipeline", job(text(&item, "/head_pipeline/status")), text(&item, "/head_pipeline/web_url")));
            }
        }
        let files: Vec<Value> = list(&files)
            .map(|f| {
                let (additions, deletions) = changed_lines(text(f, "/diff"));
                json!({ "path": f["new_path"], "additions": additions, "deletions": deletions })
            })
            .collect();
        let sum = |key: &str| files.iter().filter_map(|f| f[key].as_u64()).sum::<u64>();
        let changes_requested = list(&reviewers).any(|r| r["state"] == "requested_changes");
        let approved_by: Vec<&Value> = list(&approvals["approved_by"]).collect();
        let decision = if changes_requested {
            "CHANGES_REQUESTED"
        } else if approvals["approvals_left"].as_u64().is_some_and(|n| n > 0) {
            "REVIEW_REQUIRED"
        } else if !approved_by.is_empty() {
            "APPROVED"
        } else {
            ""
        };
        let mut reviews: Vec<Value> = approved_by
            .iter()
            .map(|a| {
                json!({ "id": format!("approval-{}", a["user"]["id"]), "author": user(&a["user"]), "body": "",
                    "submittedAt": a["approved_at"].as_str().unwrap_or(text(&item, "/updated_at")), "state": "APPROVED" })
            })
            .collect();
        reviews.extend(list(&reviewers).filter(|r| r["state"] == "requested_changes").map(|r| {
            json!({ "id": format!("reviewer-{}", r["user"]["id"]), "author": user(&r["user"]), "body": "",
                "submittedAt": item["updated_at"], "state": "CHANGES_REQUESTED" })
        }));
        let (mergeable, status) = match text(&item, "/detailed_merge_status") {
            "mergeable" => ("MERGEABLE", "CLEAN"),
            "conflict" | "broken_status" => ("CONFLICTING", "DIRTY"),
            "need_rebase" => ("MERGEABLE", "BEHIND"),
            "unchecked" | "checking" | "preparing" | "approvals_syncing" | "" => ("UNKNOWN", "UNKNOWN"),
            _ => ("MERGEABLE", "BLOCKED"),
        };
        let (mergeable, status) = if item["has_conflicts"] == true { ("CONFLICTING", "DIRTY") } else { (mergeable, status) };
        let mut pull = pull_row(&item, &known);
        let more = json!({
            "body": text(&item, "/description"), "headRefOid": item["sha"],
            "additions": sum("additions"), "deletions": sum("deletions"),
            // `changes_count` is text and may say `1000+`.
            "changedFiles": text(&item, "/changes_count").trim_end_matches('+').parse::<u64>().unwrap_or(files.len() as u64),
            "files": files,
            "commits": list(&commits).collect::<Vec<_>>().into_iter().rev().map(|c| json!({
                "oid": c["id"], "messageHeadline": c["title"], "committedDate": c["committed_date"],
            })).collect::<Vec<_>>(),
            "comments": notes.iter().filter(|n| n["system"] != true).map(comment).collect::<Vec<_>>(),
            "reviews": reviews, "reviewDecision": decision, "mergeable": mergeable, "mergeStateStatus": status,
            "statusCheckRollup": checks,
        });
        pull.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        Ok(pull)
    }

    async fn diff(&self, cx: &Cx, number: u64) -> R<(String, bool, Value, Value)> {
        let path = format!("{}/merge_requests/{number}", project(cx));
        let mut files = Vec::new();
        let mut page = Some(1);
        while let Some(at) = page.filter(|_| files.len() < 1000) {
            let query = [("per_page", "100".to_string()), ("page", at.to_string())];
            let reply = cx.api.reply(&format!("{path}/diffs"), &query).await?;
            files.extend(list(&reply.value).cloned());
            page = reply.number("x-next-page");
        }
        let item = cx.api.get(&path, &[]).await?;
        let held_back = page.is_some() || files.iter().any(|f| f["too_large"] == true || f["collapsed"] == true);
        let (diff, cut) = join_patches(files.iter().map(patch));
        Ok((diff, cut || held_back, item["web_url"].clone(), item["sha"].clone()))
    }

    async fn pull_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        cx.api.post(&format!("{}/merge_requests/{number}/notes", project(cx)), json!({ "body": body })).await.map(drop)
    }

    async fn review(&self, cx: &Cx, number: u64, approve: bool, body: &str) -> R<()> {
        if !approve {
            return cx.cannot("requesting changes");
        }
        cx.api.post(&format!("{}/merge_requests/{number}/approve", project(cx)), json!({})).await?;
        if body.is_empty() {
            return Ok(());
        }
        self.pull_comment(cx, number, body).await.map_err(|e| format!("Approved, but the comment was not added. {e}"))
    }

    async fn threads(&self, cx: &Cx, number: u64) -> R {
        let path = format!("{}/merge_requests/{number}/discussions", project(cx));
        let (mut found, mut page) = (Vec::new(), Some(1));
        while let Some(at) = page.filter(|_| found.len() < 1000) {
            let reply = cx.api.reply(&path, &[("per_page", "100".to_string()), ("page", at.to_string())]).await?;
            found.extend(list(&reply.value).cloned());
            page = reply.number("x-next-page");
        }
        let threads: Vec<_> = found.iter().filter_map(|talk| {
            let first = &talk["notes"][0];
            let place = &first["position"];
            if first["type"] != "DiffNote" || place["position_type"] != "text" {
                return None;
            }
            let after = !place["new_line"].is_null();
            let comments: Vec<_> = list(&talk["notes"]).filter(|note| note["system"] != true).map(|note| json!({
                "id": note["id"].to_string(), "author": note["author"]["username"], "body": note["body"], "createdAt": note["created_at"],
                "url": format!("{}/-/merge_requests/{number}#note_{}", cx.url(), note["id"]),
            })).collect();
            Some(json!({
                "id": format!("{number}/{}", text(talk, "/id")), "path": place[if after { "new_path" } else { "old_path" }],
                "line": place[if after { "new_line" } else { "old_line" }], "startLine": place["line_range"]["start"][if after { "new_line" } else { "old_line" }],
                "side": if after { "after" } else { "before" }, "resolved": first["resolved"] == true, "outdated": false,
                "canResolve": first["resolvable"] == true, "canReply": true, "hunk": "", "comments": comments,
            }))
        }).collect();
        Ok(json!({ "threads": threads, "more": 0 }))
    }

    async fn thread_reply(&self, cx: &Cx, id: &str, body: &str) -> R<()> {
        let (number, talk) = talk(id)?;
        cx.api.post(&format!("{}/merge_requests/{number}/discussions/{talk}/notes", project(cx)), json!({ "body": body })).await.map(drop)
    }

    async fn thread_resolve(&self, cx: &Cx, id: &str, resolved: bool) -> R<()> {
        let (number, talk) = talk(id)?;
        cx.api.put(&format!("{}/merge_requests/{number}/discussions/{talk}", project(cx)), json!({ "resolved": resolved })).await.map(drop)
    }

    /// Notes stay drafts until all of them are there, so nobody sees half a review.
    async fn line_review(&self, cx: &Cx, number: u64, body: &str, comments: &[LineComment]) -> R<()> {
        let request = format!("{}/merge_requests/{number}", project(cx));
        let drafts = format!("{request}/draft_notes");
        let refs = if comments.is_empty() { Value::Null } else { cx.api.get(&request, &[]).await?["diff_refs"].clone() };
        let mut notes: Vec<Value> = comments.iter().map(|said| {
            let (new, old) = if said.side == "after" { (Some(said.line), said.other_line) } else { (said.other_line, Some(said.line)) };
            json!({ "note": said.body, "position": {
                "position_type": "text", "base_sha": refs["base_sha"], "start_sha": refs["start_sha"], "head_sha": refs["head_sha"],
                "new_path": said.path, "old_path": said.old_path.as_deref().unwrap_or(&said.path), "new_line": new, "old_line": old,
            } })
        }).collect();
        if !body.is_empty() {
            notes.push(json!({ "note": body }));
        }
        let mut made = Vec::new();
        for note in notes {
            match cx.api.post(&drafts, note).await {
                Ok(draft) => made.push(draft["id"].to_string()),
                Err(error) => {
                    for id in made {
                        let _ = cx.api.call(reqwest::Method::DELETE, &format!("{drafts}/{id}"), &[], None).await;
                    }
                    return Err(format!("Nothing was sent. {error}"));
                }
            }
        }
        cx.api.post(&format!("{drafts}/bulk_publish"), json!({})).await.map(drop)
    }

    async fn pull_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        let path = format!("{}/merge_requests/{number}", project(cx));
        let body = match state {
            "open" => json!({ "state_event": "reopen" }),
            "closed" => json!({ "state_event": "close" }),
            _ => {
                let item = cx.api.get(&path, &[]).await?;
                json!({ "title": without_draft(text(&item, "/title")) })
            }
        };
        cx.api.put(&path, body).await.map(drop)
    }

    async fn pull_base(&self, cx: &Cx, number: u64, base: &str) -> R<()> {
        cx.api.put(&format!("{}/merge_requests/{number}", project(cx)), json!({ "target_branch": base })).await.map(drop)
    }

    async fn merge(&self, cx: &Cx, number: u64, method: &str, head: &str) -> R<()> {
        let path = format!("{}/merge_requests/{number}/merge", project(cx));
        let body = json!({ "sha": head, "squash": method == "squash", "should_remove_source_branch": false });
        cx.api.put(&path, body).await.map(drop)
    }

    async fn pull_create(&self, cx: &Cx, new: &NewPull) -> R<String> {
        let target = cx.api.get(&project(cx), &[]).await?;
        let base = new.base.as_deref().unwrap_or(text(&target, "/default_branch"));
        let title = if new.draft { format!("Draft: {}", new.title) } else { new.title.clone() };
        let from = new.fork.as_deref().map_or_else(|| project(cx), |fork| format!("/projects/{}", seg(fork)));
        let made = cx
            .api
            .post(&format!("{from}/merge_requests"), json!({
                "source_branch": new.head, "target_branch": base, "title": title,
                "description": new.body, "target_project_id": target["id"],
            }))
            .await?;
        Ok(text(&made, "/web_url").into())
    }

    async fn head(&self, cx: &Cx, number: u64) -> R<Head> {
        let item = cx.api.get(&format!("{}/merge_requests/{number}", project(cx)), &[]).await?;
        Ok(Head {
            branch: text(&item, "/source_branch").into(),
            same_repository: item["source_project_id"] == item["target_project_id"] && item["state"] == "opened",
            reference: Some(format!("refs/merge-requests/{number}/head")),
            fork_url: None,
        })
    }

    async fn owners(&self, cx: &Cx) -> R<Vec<String>> {
        let groups_query = [("min_access_level", "30".to_string()), ("per_page", "100".into())];
        let (me, groups) = tokio::join!(self.viewer(cx), cx.api.get("/groups", &groups_query));
        let mut owners = vec![me?.0];
        owners.extend(list(&groups.unwrap_or_default()).map(|g| text(g, "/full_path").to_string()));
        Ok(owners)
    }

    async fn create_repository(&self, cx: &Cx, owner: &str, name: &str, private: bool) -> R<Created> {
        let mut body = json!({ "name": name, "path": name, "visibility": if private { "private" } else { "public" } });
        if owner != self.viewer(cx).await?.0 {
            body["namespace_id"] = cx.api.get(&format!("/groups/{}", seg(owner)), &[]).await?["id"].clone();
        }
        let made = cx.api.post("/projects", body).await?;
        Ok(Created {
            https: text(&made, "/http_url_to_repo").into(),
            ssh: made["ssh_url_to_repo"].as_str().map(String::from),
            url: text(&made, "/web_url").into(),
        })
    }
}
