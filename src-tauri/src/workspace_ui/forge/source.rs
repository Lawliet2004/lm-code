//! TanStack Source.
use super::*;
use reqwest::Method;

pub(super) struct TanStack;

fn repository(cx: &Cx) -> String {
    format!("/repos/{}", segs(&cx.place.path))
}

fn who(value: &Value) -> Value {
    person(value.as_str().unwrap_or(text(value, "/username")), "")
}

fn labels(value: &Value) -> Vec<Value> {
    list(value).filter_map(Value::as_str).map(|name| label(name, "", "")).collect()
}

fn row(cx: &Cx, item: &Value, pull: bool) -> Value {
    let kind = if pull { "pull" } else { "issues" };
    let created = since_epoch(&item["createdAt"]);
    json!({
        "id": format!("{kind}-{}", item["number"]), "number": item["number"], "title": item["title"],
        "state": text(item, "/state").to_ascii_uppercase(),
        "url": item["htmlUrl"].as_str().map_or_else(|| format!("{}/{kind}/{}", cx.place.url(), item["number"]), String::from),
        "createdAt": created, "updatedAt": created, "mergedAt": since_epoch(&item["mergedAt"]),
        "author": who(&item["author"]), "labels": labels(&item["labels"]), "commentsCount": item["comments"],
        "assignees": list(&item["assignees"]).map(who).collect::<Vec<_>>(),
        "isDraft": item["draft"] == true, "headRefName": item["head"], "baseRefName": item["base"],
    })
}

/// Comments and events share one timeline, for issues and pull requests alike.
fn history(timeline: &Value) -> (Vec<Value>, Vec<Value>, Vec<Value>) {
    let (mut comments, mut reviews, mut events) = (Vec::new(), Vec::new(), Vec::new());
    for entry in list(timeline).filter(|e| e["moderation"].as_str().is_none_or(|m| m == "visible")) {
        let at = since_epoch(&entry["at"]);
        let body = text(entry, "/comment");
        if let Some(kind) = entry["event"].as_str() {
            let kind = if kind == "linked_from" { "referenced" } else { kind };
            events.push(event(kind, who(&entry["actor"]), at));
        } else if let Some(verdict) = entry["review"].as_str() {
            let state = match verdict {
                "approved" => "APPROVED",
                "changes_requested" => "CHANGES_REQUESTED",
                _ => "COMMENTED",
            };
            reviews.push(json!({ "id": format!("review-{}", entry["id"]), "author": who(&entry["author"]), "body": body, "submittedAt": at, "state": state }));
        } else if !body.is_empty() {
            comments.push(json!({ "id": format!("comment-{}", entry["id"]), "author": who(&entry["author"]), "body": body, "createdAt": at }));
        }
    }
    (comments, reviews, events)
}

impl TanStack {
    async fn list(&self, cx: &Cx, what: &str, filter: &Filter) -> R<(Vec<Value>, Option<String>)> {
        let mut query = vec![("state", filter.state.to_string())];
        query.extend(filter.search.clone().map(|q| ("query", q)));
        query.extend(filter.after.clone().map(|a| ("cursor", a)));
        let found = cx.api.get(&format!("{}/{what}", repository(cx)), &query).await?;
        let mut rows: Vec<Value> = list(&found["items"]).map(|i| row(cx, i, what == "pulls")).collect();
        if filter.sort == Sort::Oldest {
            rows.reverse();
        }
        Ok((rows, found["next"].as_str().map(String::from)))
    }

    async fn replace(&self, cx: &Cx, number: u64, field: &str, add: &[String], remove: &[String]) -> R<()> {
        let path = format!("{}/issues/{number}", repository(cx));
        let item = cx.api.get(&path, &[]).await?;
        let mut names: Vec<String> = list(&item[field])
            .map(|v| v.as_str().unwrap_or(text(v, "/username")).to_string())
            .filter(|name| !remove.contains(name))
            .collect();
        for name in add {
            if !names.contains(name) {
                names.push(name.clone());
            }
        }
        cx.api.put(&format!("{path}/{field}"), json!({ field: names })).await.map(drop)
    }
}

#[async_trait]
impl Forge for TanStack {
    async fn viewer(&self, cx: &Cx) -> R<(String, String)> {
        let me = cx.api.get("/user", &[]).await?;
        Ok((text(&me, "/username").into(), text(&me, "/name").into()))
    }

    async fn issues(&self, cx: &Cx, filter: &Filter) -> R {
        let (rows, next) = self.list(cx, "issues", filter).await?;
        Ok(cx.page("issues", rows, next, json!({})))
    }

    async fn issue(&self, cx: &Cx, number: u64) -> R {
        let item = cx.api.get(&format!("{}/issues/{number}", repository(cx)), &[]).await?;
        let (comments, _, events) = history(&item["timeline"]);
        let mut issue = row(cx, &item, false);
        issue["body"] = json!(text(&item, "/body"));
        issue["comments"] = json!(comments);
        issue["events"] = json!(events);
        Ok(issue)
    }

    async fn issue_meta(&self, cx: &Cx) -> R {
        let path = format!("{}/labels", repository(cx));
        let (known, me) = tokio::join!(cx.api.get(&path, &[]), self.viewer(cx));
        Ok(json!({
            "labels": list(&known?).map(|l| label(text(l, "/name"), text(l, "/color"), text(l, "/description"))).collect::<Vec<_>>(),
            // The service lists no members, so only the own account can be offered.
            "assignableUsers": me.ok().map(|(login, _)| person(&login, "")).into_iter().collect::<Vec<_>>(),
        }))
    }

    async fn issue_create(&self, cx: &Cx, title: &str, body: &str, labels: &[String]) -> R<String> {
        let path = format!("{}/issues", repository(cx));
        let made = cx.api.post(&path, json!({ "title": title, "body": body })).await?;
        let number = made["number"].as_u64().ok_or("TanStack Source did not name the new issue.")?;
        if !labels.is_empty() {
            cx.api.put(&format!("{path}/{number}/labels"), json!({ "labels": labels })).await
                .map_err(|e| format!("The issue #{number} was created without its labels. {e}"))?;
        }
        Ok(format!("{}/issues/{number}", cx.place.url()))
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
        self.replace(cx, number, "labels", add, remove).await
    }

    async fn issue_assignees(&self, cx: &Cx, number: u64, add: &[String], remove: &[String]) -> R<()> {
        self.replace(cx, number, "assignees", add, remove).await
    }

    async fn pulls(&self, cx: &Cx, filter: &Filter) -> R {
        let (rows, next) = self.list(cx, "pulls", filter).await?;
        Ok(cx.page("pullRequests", rows, next, json!({})))
    }

    async fn pull(&self, cx: &Cx, number: u64) -> R {
        let base = repository(cx);
        let path = format!("{base}/pulls/{number}");
        let item = cx.api.get(&path, &[]).await?;
        let (timeline_path, commits_path, files_path) = (format!("{base}/issues/{number}"), format!("{path}/commits"), format!("{path}/files"));
        let (runs_path, merge_path) = (format!("{base}/check-runs"), format!("{path}/checks"));
        let sha = [("sha", text(&item, "/headSha").to_string())];
        let (timeline, commits, files, runs, merge) = tokio::join!(
            cx.api.get(&timeline_path, &[]),
            cx.api.get(&commits_path, &[]),
            cx.api.get(&files_path, &[]),
            cx.api.get(&runs_path, &sha),
            cx.api.get(&merge_path, &[]),
        );
        let (comments, reviews, _) = history(&timeline?["timeline"]);
        let (commits, files, merge) = (commits.unwrap_or_default(), files.unwrap_or_default(), merge.unwrap_or_default());
        let checks: Vec<Value> = list(&runs.unwrap_or_default())
            .map(|c| {
                let result = match text(c, "/conclusion") {
                    "" => "PENDING",
                    "success" => "SUCCESS",
                    "neutral" => "NEUTRAL",
                    "skipped" | "cancelled" => "SKIPPED",
                    _ => "FAILURE",
                };
                check(text(c, "/name"), result, text(c, "/url"))
            })
            .collect();
        let files: Vec<Value> = list(&files["files"])
            .map(|f| json!({ "path": f["path"], "additions": f["additions"].as_u64().unwrap_or(0), "deletions": f["deletions"].as_u64().unwrap_or(0) }))
            .collect();
        let sum = |key: &str| files.iter().filter_map(|f| f[key].as_u64()).sum::<u64>();
        let (mergeable, status) = match item["mergeable"].as_bool() {
            Some(false) => ("CONFLICTING", "DIRTY"),
            Some(true) if merge["mayMerge"] == false => ("MERGEABLE", "BLOCKED"),
            Some(true) => ("MERGEABLE", "CLEAN"),
            None => ("UNKNOWN", "UNKNOWN"),
        };
        let mut pull = row(cx, &item, true);
        let more = json!({
            "body": text(&item, "/body"), "headRefOid": item["headSha"],
            "additions": sum("additions"), "deletions": sum("deletions"),
            "changedFiles": item["changedFiles"].as_u64().unwrap_or(files.len() as u64), "files": files,
            "commits": list(&commits["commits"]).map(|c| json!({
                "oid": c["sha"], "messageHeadline": c["title"], "committedDate": since_epoch(&c["author"]["timestamp"]),
            })).collect::<Vec<_>>(),
            "comments": comments, "reviewDecision": forgejo::decision(&reviews), "reviews": reviews,
            "mergeable": mergeable, "mergeStateStatus": status, "statusCheckRollup": checks,
        });
        pull.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        Ok(pull)
    }

    async fn diff(&self, cx: &Cx, number: u64) -> R<(String, bool, Value, Value)> {
        let path = format!("{}/pulls/{number}", repository(cx));
        let found = cx.api.get(&format!("{path}/diff"), &[]).await?;
        let item = cx.api.get(&path, &[]).await?;
        let (diff, cut) = join_patches([text(&found, "/patch").to_string()].into_iter());
        Ok((diff, cut || found["truncated"] == true, row(cx, &item, true)["url"].clone(), item["headSha"].clone()))
    }

    async fn pull_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        self.issue_comment(cx, number, body).await
    }

    async fn review(&self, cx: &Cx, number: u64, approve: bool, body: &str) -> R<()> {
        let mut review = json!({ "verdict": if approve { "approved" } else { "changes_requested" } });
        if !body.is_empty() {
            review["body"] = json!(body);
        }
        cx.api.post(&format!("{}/pulls/{number}/reviews", repository(cx)), review).await.map(drop)
    }

    async fn pull_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        let path = format!("{}/pulls/{number}", repository(cx));
        if state == "ready" {
            return cx.api.call(Method::PUT, &format!("{path}/ready"), &[], None).await.map(drop);
        }
        cx.api.patch(&path, json!({ "state": state })).await.map(drop)
    }

    async fn merge(&self, cx: &Cx, number: u64, method: &str, head: &str) -> R<()> {
        let path = format!("{}/pulls/{number}/merge", repository(cx));
        cx.api.put(&path, json!({ "merge_method": method, "sha": head })).await.map(drop)
    }

    async fn pull_create(&self, cx: &Cx, new: &NewPull) -> R<String> {
        let base = match &new.base {
            Some(base) => base.clone(),
            None => text(&cx.api.get(&repository(cx), &[]).await?, "/defaultBranch").into(),
        };
        let head = match new.fork.as_deref().and_then(|f| f.split('/').next()) {
            Some(owner) => format!("{owner}:{}", new.head),
            None => new.head.clone(),
        };
        let mut body = json!({ "title": new.title, "head": head, "base": base });
        if !new.body.trim().is_empty() {
            body["body"] = json!(new.body);
        }
        if new.draft {
            body["draft"] = json!(true);
        }
        let made = cx.api.post(&format!("{}/pulls", repository(cx)), body).await?;
        Ok(format!("{}/pull/{}", cx.place.url(), made["number"]))
    }

    async fn head(&self, cx: &Cx, number: u64) -> R<Head> {
        let item = cx.api.get(&format!("{}/pulls/{number}", repository(cx)), &[]).await?;
        let from = item["headRepo"].as_str().map(|f| f.trim_start_matches('@').to_string());
        let own = from.as_deref().is_none_or(|f| f.eq_ignore_ascii_case(&cx.place.path));
        Ok(Head {
            branch: text(&item, "/head").rsplit(':').next().unwrap_or("").into(),
            same_repository: own,
            reference: None,
            fork_url: from.filter(|_| !own).map(|f| format!("{}/@{}.git", cx.place.web, segs(&f))),
        })
    }

    async fn owners(&self, cx: &Cx) -> R<Vec<String>> {
        Ok(vec![self.viewer(cx).await?.0])
    }

    async fn create_repository(&self, cx: &Cx, owner: &str, name: &str, private: bool) -> R<Created> {
        let visibility = if private { "private" } else { "public" };
        let made = cx.api.post("/repos", json!({ "name": name, "owner": owner, "visibility": visibility })).await?;
        let url = format!("{}/@{}", cx.place.web, segs(&format!("{owner}/{name}")));
        Ok(Created { https: made["cloneUrl"].as_str().map_or_else(|| format!("{url}.git"), String::from), ssh: None, url })
    }
}
