//! GitCafe. Its public API reads issues but does not write them yet.
use super::*;

pub(super) struct GitCafe;

fn repository(cx: &Cx) -> String {
    format!("/repos/{}", segs(&cx.place.path))
}

fn actor(cx: &Cx, value: &Value) -> Value {
    let name = value["handle"].as_str().or(value["login"].as_str()).unwrap_or("");
    let avatar = text(value, "/avatarUrl");
    let avatar = if avatar.starts_with('/') { format!("{}{avatar}", cx.place.web) } else { avatar.into() };
    person(name, &avatar)
}

fn labels(value: &Value) -> Vec<Value> {
    list(value).map(|l| label(text(l, "/name"), text(l, "/color"), text(l, "/description"))).collect()
}

fn pull_row(cx: &Cx, item: &Value) -> Value {
    json!({
        "id": format!("pull-{}", item["number"]), "number": item["number"], "title": item["title"],
        "state": text(item, "/state").to_ascii_uppercase(), "url": format!("{}/pull/{}", cx.place.url(), item["number"]),
        "createdAt": item["createdAt"], "updatedAt": item["updatedAt"], "closedAt": item["closedAt"],
        "mergedAt": item["mergedAt"].as_str().or(item.pointer("/providerMerge/mergedAt").and_then(Value::as_str)),
        "isDraft": item["draft"] == true, "author": actor(cx, &item["author"]), "labels": labels(&item["labels"]),
        "headRefName": item["sourceBranch"], "baseRefName": item["targetBranch"],
    })
}

fn issue_row(cx: &Cx, item: &Value) -> Value {
    json!({
        "id": format!("issue-{}", item["number"]), "number": item["number"], "title": item["title"],
        "state": if item["closedAt"].is_null() { "OPEN" } else { "CLOSED" },
        "stateReason": (item["stateType"] == "canceled").then_some("NOT_PLANNED"),
        "url": format!("{}/issues/{}", cx.place.url(), item["number"]),
        "createdAt": item["createdAt"], "updatedAt": item["updatedAt"], "closedAt": item["closedAt"],
        "author": actor(cx, &item["author"]), "labels": labels(&item["labels"]),
        "assignees": list(&item["assignees"]).map(|a| actor(cx, &a["actor"])).filter(|a| !a.is_null()).collect::<Vec<_>>(),
    })
}

fn patch(file: &Value) -> String {
    let path = text(file, "/path");
    let mut hunks = String::new();
    for hunk in list(&file["hunks"]) {
        hunks.push_str(&format!("@@ -{},{} +{},{} @@\n", hunk["oldStart"], hunk["oldLines"], hunk["newStart"], hunk["newLines"]));
        for line in list(&hunk["lines"]) {
            let origin = text(line, "/origin");
            let content = text(line, "/content");
            hunks.push_str(if matches!(origin, "+" | "-") { origin } else { " " });
            hunks.push_str(content.strip_suffix('\n').unwrap_or(content));
            hunks.push('\n');
        }
    }
    file_patch(file["oldPath"].as_str().unwrap_or(path), path, text(file, "/status"), &hunks)
}

impl GitCafe {
    async fn page(&self, cx: &Cx, path: &str, extra: &[(&str, String)], pages: usize) -> R<Vec<Value>> {
        let mut items = Vec::new();
        let mut after: Option<String> = None;
        for _ in 0..pages {
            let mut query = vec![("limit", "100".to_string())];
            query.extend(extra.iter().cloned());
            query.extend(after.take().map(|a| ("after", a)));
            let found = cx.api.get(path, &query).await?;
            items.extend(list(&found["items"]).cloned());
            after = found["next"].as_str().map(String::from);
            if after.is_none() {
                break;
            }
        }
        Ok(items)
    }

    async fn read(&self, cx: &Cx, number: u64) -> R {
        cx.api.get(&format!("{}/pulls/{number}", repository(cx)), &[]).await
    }

    fn comments(cx: &Cx, items: &[Value]) -> Vec<Value> {
        items
            .iter()
            .filter(|c| c["deletedAt"].is_null() && c["body"].is_string())
            .map(|c| json!({
                "id": format!("comment-{}", text(c, "/id")), "author": actor(cx, &c["author"]), "body": c["body"], "createdAt": c["createdAt"],
            }))
            .collect()
    }
}

#[async_trait]
impl Forge for GitCafe {
    async fn viewer(&self, cx: &Cx) -> R<(String, String)> {
        let me = cx.api.get("/auth/principal", &[]).await?;
        Ok((text(&me, "/handle").into(), String::new()))
    }

    async fn issues(&self, cx: &Cx, filter: &Filter) -> R {
        let mut query = vec![
            ("limit", "50".to_string()),
            ("sort", if filter.sort == Sort::Updated { "updated" } else { "created" }.into()),
            ("direction", if filter.descending() { "desc" } else { "asc" }.into()),
        ];
        if filter.state != "all" {
            query.push(("statuses", filter.state.into()));
        }
        query.extend(filter.search.clone().map(|q| ("q", q)));
        query.extend(filter.after.clone().map(|a| ("after", a)));
        let found = cx.api.get(&format!("{}/issues/", repository(cx)), &query).await?;
        let rows = list(&found["items"]).map(|i| issue_row(cx, i)).collect();
        Ok(cx.page("issues", rows, found["next"].as_str().map(String::from), json!({})))
    }

    async fn issue(&self, cx: &Cx, number: u64) -> R {
        let path = format!("{}/issues/{number}", repository(cx));
        let comments_path = format!("{path}/comments/");
        let (item, comments) = tokio::join!(cx.api.get(&path, &[]), self.page(cx, &comments_path, &[], 5));
        let item = item?;
        let comments = Self::comments(cx, &comments?);
        let mut issue = issue_row(cx, &item);
        issue["body"] = json!(text(&item, "/description"));
        issue["commentsCount"] = json!(comments.len());
        issue["comments"] = json!(comments);
        issue["events"] = json!([]);
        Ok(issue)
    }

    async fn pulls(&self, cx: &Cx, filter: &Filter) -> R {
        let mut query = vec![("limit", "50".to_string()), ("sort", "newest".into())];
        if filter.sort == Sort::Oldest {
            query[1].1 = "oldest".into();
        }
        if filter.state != "all" {
            query.push(("state", filter.state.into()));
        }
        query.extend(filter.search.clone().map(|q| ("q", q)));
        query.extend(filter.after.clone().map(|a| ("after", a)));
        let found = cx.api.get(&format!("{}/pulls", repository(cx)), &query).await?;
        let rows = list(&found["items"]).map(|i| pull_row(cx, i)).collect();
        Ok(cx.page("pullRequests", rows, found["next"].as_str().map(String::from), json!({})))
    }

    async fn pull(&self, cx: &Cx, number: u64) -> R {
        let path = format!("{}/pulls/{number}", repository(cx));
        let item = self.read(cx, number).await?;
        let paths = ["comments/", "reviews", "commits", "changes"].map(|part| format!("{path}/{part}"));
        let checks_path = format!("{}/commits/{}/checks", repository(cx), seg(text(&item, "/headOid")));
        let changes_query = [("expectedVersion", item["version"].to_string())];
        let (comments, reviews, commits, files, checks) = tokio::join!(
            self.page(cx, &paths[0], &[], 5),
            self.page(cx, &paths[1], &[], 2),
            self.page(cx, &paths[2], &[], 2),
            self.page(cx, &paths[3], &changes_query, 10),
            self.page(cx, &checks_path, &[], 2),
        );
        let checks: Vec<Value> = checks
            .unwrap_or_default()
            .iter()
            .map(|c| {
                let result = match (text(c, "/status"), text(c, "/conclusion")) {
                    ("completed", "success") => "SUCCESS",
                    ("completed", "neutral") => "NEUTRAL",
                    ("completed", "skipped" | "cancelled") => "SKIPPED",
                    ("completed", _) => "FAILURE",
                    _ => "PENDING",
                };
                check(text(c, "/name"), result, text(c, "/detailsUrl"))
            })
            .collect();
        let reviews: Vec<Value> = reviews
            .unwrap_or_default()
            .iter()
            .map(|r| {
                let state = match text(r, "/verdict") {
                    _ if r["dismissedAt"].is_string() => "DISMISSED",
                    "approve" => "APPROVED",
                    "request_changes" => "CHANGES_REQUESTED",
                    _ => "COMMENTED",
                };
                json!({ "id": format!("review-{}", text(r, "/id")), "author": actor(cx, &r["author"]), "body": text(r, "/body"),
                    "submittedAt": r["createdAt"], "state": state })
            })
            .collect();
        let files: Vec<Value> = files
            .unwrap_or_default()
            .iter()
            .map(|f| json!({ "path": f["path"], "additions": f["additions"].as_u64().unwrap_or(0), "deletions": f["deletions"].as_u64().unwrap_or(0) }))
            .collect();
        let sum = |key: &str| files.iter().filter_map(|f| f[key].as_u64()).sum::<u64>();
        let mut pull = pull_row(cx, &item);
        let more = json!({
            "body": text(&item, "/description"), "headRefOid": item["headOid"],
            "additions": sum("additions"), "deletions": sum("deletions"), "changedFiles": files.len(), "files": files,
            "commits": commits.unwrap_or_default().iter().rev().map(|c| json!({
                "oid": c["oid"], "messageHeadline": c["summary"], "committedDate": commit_time(&c["time"]),
            })).collect::<Vec<_>>(),
            "comments": Self::comments(cx, &comments?), "reviewDecision": forgejo::decision(&reviews), "reviews": reviews,
            "mergeable": "UNKNOWN",
            "mergeStateStatus": if item["mergeRoute"] == "unsupported" { "BLOCKED" } else { "UNKNOWN" },
            "statusCheckRollup": checks,
        });
        pull.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        Ok(pull)
    }

    async fn diff(&self, cx: &Cx, number: u64) -> R<(String, bool, Value, Value)> {
        let path = format!("{}/pulls/{number}", repository(cx));
        let item = self.read(cx, number).await?;
        let version = [("expectedVersion", item["version"].to_string())];
        let files = self.page(cx, &format!("{path}/changes"), &version, 10).await?;
        let names: Vec<&Value> = files.iter().map(|f| &f["path"]).collect();
        let mut patches = Vec::new();
        for some in names.chunks(50) {
            let found = cx.api.post(&format!("{path}/diff-files"), json!({ "paths": some, "expectedVersion": item["version"] })).await?;
            patches.extend(list(found.get("items").unwrap_or(&found)).cloned());
        }
        let held_back = patches.iter().any(|f| f["tooLarge"] == true || f["hunksOmitted"] == true);
        let (diff, cut) = join_patches(patches.iter().map(patch));
        Ok((diff, cut || held_back, pull_row(cx, &item)["url"].clone(), item["headOid"].clone()))
    }

    async fn pull_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        cx.api.post(&format!("{}/pulls/{number}/comments/", repository(cx)), json!({ "body": body })).await.map(drop)
    }

    async fn review(&self, cx: &Cx, number: u64, approve: bool, body: &str) -> R<()> {
        let item = self.read(cx, number).await?;
        let mut review = json!({
            "verdict": if approve { "approve" } else { "request_changes" }, "commitOid": item["headOid"],
            "expectedVersion": item["version"], "requestId": uuid::Uuid::new_v4(),
        });
        if !body.is_empty() {
            review["body"] = json!(body);
        }
        cx.api.post(&format!("{}/pulls/{number}/reviews", repository(cx)), review).await.map(drop)
    }

    async fn pull_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        let version = self.read(cx, number).await?["version"].clone();
        let action = match state {
            "open" => "reopen",
            "closed" => "close",
            _ => "ready",
        };
        cx.api.post(&format!("{}/pulls/{number}/{action}", repository(cx)), json!({ "expectedVersion": version })).await.map(drop)
    }

    async fn merge(&self, cx: &Cx, number: u64, method: &str, head: &str) -> R<()> {
        let item = self.read(cx, number).await?;
        if text(&item, "/headOid") != head {
            return Err("This pull request has new commits. Review them before merging.".into());
        }
        let mut body = json!({
            "requestId": uuid::Uuid::new_v4(), "expectedVersion": item["version"], "headOid": head, "strategy": method,
        });
        if item["mergeRoute"] != "provider" {
            let reference = format!("refs/heads/{}", text(&item, "/targetBranch"));
            body["baseOid"] = cx.api.get(&format!("{}/commit", repository(cx)), &[("ref", reference)]).await?["oid"].clone();
        }
        cx.api.post(&format!("{}/pulls/{number}/merge", repository(cx)), body).await.map(drop)
    }

    async fn pull_create(&self, cx: &Cx, new: &NewPull) -> R<String> {
        let from = new.fork.as_deref().unwrap_or(&cx.place.path);
        let head = cx.api.get(&format!("/repos/{}", segs(from)), &[]).await?;
        let base = match &new.base {
            Some(base) => base.clone(),
            None => {
                let target = cx.api.get(&repository(cx), &[]).await?;
                target["defaultBranch"].as_str().unwrap_or("main").to_string()
            }
        };
        let mut body = json!({ "repo": head["id"], "source": new.head, "target": base, "title": new.title });
        if !new.body.trim().is_empty() {
            body["description"] = json!(new.body);
        }
        if new.draft {
            body["draft"] = json!(true);
        }
        let made = cx.api.post(&format!("{}/pulls", repository(cx)), body).await?;
        Ok(text(&pull_row(cx, &made), "/url").into())
    }

    async fn head(&self, cx: &Cx, number: u64) -> R<Head> {
        let item = self.read(cx, number).await?;
        let from = item["sourceRepo"].is_object()
            .then(|| format!("{}/{}", text(&item, "/sourceRepo/owner"), text(&item, "/sourceRepo/name")));
        let own = from.as_deref().is_none_or(|f| f.eq_ignore_ascii_case(&cx.place.path));
        Ok(Head {
            branch: text(&item, "/sourceBranch").into(),
            same_repository: own,
            reference: None,
            fork_url: from.filter(|_| !own).map(|f| format!("{}/{}.git", cx.place.web, segs(&f))),
        })
    }

    async fn owners(&self, cx: &Cx) -> R<Vec<String>> {
        Ok(vec![self.viewer(cx).await?.0])
    }

    async fn create_repository(&self, cx: &Cx, owner: &str, name: &str, private: bool) -> R<Created> {
        let body = json!({
            "name": name, "requestKey": uuid::Uuid::new_v4(), "defaultBranch": "main",
            "visibility": if private { "private" } else { "public" },
        });
        cx.api.post(&format!("/orgs/{}/repos", seg(owner)), body).await?;
        let url = format!("{}/{}", cx.place.web, segs(&format!("{owner}/{name}")));
        Ok(Created { https: format!("{url}.git"), ssh: None, url })
    }
}

/// Seconds since 1970, or milliseconds.
fn commit_time(value: &Value) -> Value {
    let Some(at) = value.as_f64() else { return Value::Null };
    since_epoch(&json!(if at < 1e11 { at * 1000.0 } else { at } as i64))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn structured_hunks_become_a_patch() {
        let file = json!({ "path": "a.txt", "status": "modified", "hunks": [{ "oldStart": 1, "oldLines": 2, "newStart": 1, "newLines": 2,
            "lines": [{ "origin": " ", "content": "same\n" }, { "origin": "-", "content": "old\n" }, { "origin": "+", "content": "new" }] }] });
        assert_eq!(patch(&file), "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n same\n-old\n+new\n");
        assert_eq!(commit_time(&json!(1_700_000_000)), commit_time(&json!(1_700_000_000_000i64)));
    }
}
