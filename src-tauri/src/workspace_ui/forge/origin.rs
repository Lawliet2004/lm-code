//! Cursor Origin. Its `origin` command signs in; the API has pull requests but no issues.
use super::*;

pub(super) struct Origin;

fn repository(cx: &Cx) -> String {
    format!("/repos/{}", segs(&cx.place.path))
}

/// Large whole numbers arrive as text.
fn number(value: &Value) -> Value {
    value.as_str().and_then(|text| text.parse::<u64>().ok()).map_or_else(|| value.clone(), |n| json!(n))
}

fn actor(value: &Value) -> Value {
    let name = ["/user/handle", "/user/email", "/user/displayName", "/app/displayName", "/serviceAccount/displayName"]
        .iter()
        .map(|pointer| text(value, pointer).trim())
        .find(|name| !name.is_empty());
    person(name.unwrap_or(""), "")
}

fn row(item: &Value) -> Value {
    let merged = item["merged"] == true || item["mergedAt"].is_string();
    json!({
        "id": format!("pull-{}", number(&item["number"])), "number": number(&item["number"]), "title": item["title"],
        "state": if merged { "MERGED" } else if item["state"] == "closed" { "CLOSED" } else { "OPEN" },
        "url": item["webUrl"], "createdAt": item["createdAt"], "updatedAt": item["updatedAt"].as_str().unwrap_or(text(item, "/createdAt")),
        "closedAt": item["closedAt"], "mergedAt": item["mergedAt"], "isDraft": item["draft"] == true, "author": actor(&item["author"]),
        "labels": list(&item["labels"]).map(|l| label(text(l, "/name"), text(l, "/color"), text(l, "/description"))).collect::<Vec<_>>(),
        "headRefName": branch(text(item, "/head/ref")), "baseRefName": branch(text(item, "/base/ref")),
        "additions": number(&item["additions"]), "deletions": number(&item["deletions"]),
    })
}

fn branch(reference: &str) -> &str {
    reference.strip_prefix("refs/heads/").unwrap_or(reference)
}

fn patch(file: &Value) -> String {
    let path = text(file, "/filename");
    let status = match text(file, "/status") {
        "removed" => "deleted",
        other => other,
    };
    file_patch(file["previousFilename"].as_str().filter(|p| !p.is_empty()).unwrap_or(path), path, status, text(file, "/patch"))
}

impl Origin {
    async fn all(&self, cx: &Cx, path: &str, field: &str, pages: usize) -> R<(Vec<Value>, bool)> {
        let mut items = Vec::new();
        let mut token = String::new();
        for _ in 0..pages {
            let mut query = vec![("pageSize", "100".to_string())];
            if !token.is_empty() {
                query.push(("pageToken", token));
            }
            let found = cx.api.get(path, &query).await?;
            items.extend(list(&found[field]).cloned());
            token = text(&found, "/nextPageToken").to_string();
            if token.is_empty() {
                return Ok((items, false));
            }
        }
        Ok((items, true))
    }

    async fn read(&self, cx: &Cx, number: u64) -> R {
        let found = cx.api.get(&format!("{}/pulls/{number}", repository(cx)), &[]).await?;
        Ok(if found["pullRequest"].is_object() { found["pullRequest"].clone() } else { found })
    }
}

#[async_trait]
impl Forge for Origin {
    async fn viewer(&self, cx: &Cx) -> R<(String, String)> {
        cx.api.get("/namespaces", &[]).await?;
        Ok(("Cursor account".into(), String::new()))
    }

    async fn pulls(&self, cx: &Cx, filter: &Filter) -> R {
        if filter.search.is_some() {
            return cx.cannot("search");
        }
        let mut query = vec![
            ("state", filter.state.to_string()),
            ("pageSize", "50".into()),
            ("sortBy", if filter.sort == Sort::Updated { "updated" } else { "created" }.into()),
        ];
        query.extend(filter.after.clone().map(|a| ("pageToken", a)));
        let found = cx.api.get(&format!("{}/pulls", repository(cx)), &query).await?;
        let mut rows: Vec<Value> = list(&found["pullRequests"]).map(row).collect();
        if filter.sort == Sort::Oldest {
            rows.reverse();
        }
        let next = found["nextPageToken"].as_str().filter(|t| !t.is_empty()).map(String::from);
        Ok(cx.page("pullRequests", rows, next, json!({})))
    }

    async fn pull(&self, cx: &Cx, number_: u64) -> R {
        let path = format!("{}/pulls/{number_}", repository(cx));
        let item = self.read(cx, number_).await?;
        let paths = ["comments", "reviews", "commits", "files"].map(|part| format!("{path}/{part}"));
        let checks_path = format!("{}/commits/{}/check-runs", repository(cx), seg(text(&item, "/head/sha")));
        let (comments, reviews, commits, files, checks) = tokio::join!(
            self.all(cx, &paths[0], "comments", 3),
            self.all(cx, &paths[1], "reviews", 2),
            self.all(cx, &paths[2], "commits", 2),
            self.all(cx, &paths[3], "files", 5),
            self.all(cx, &checks_path, "checkRuns", 2),
        );
        let items = |found: R<(Vec<Value>, bool)>| found.map(|(items, _)| items).unwrap_or_default();
        let checks: Vec<Value> = items(checks)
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
        let reviews: Vec<Value> = items(reviews)
            .iter()
            .map(|r| {
                let state = match text(r, "/verdict") {
                    _ if r.pointer("/dismissal/dismissedAt").is_some_and(Value::is_string) => "DISMISSED",
                    "approve" => "APPROVED",
                    "request_changes" => "CHANGES_REQUESTED",
                    _ => "COMMENTED",
                };
                json!({ "id": format!("review-{}", text(r, "/id")), "author": actor(&r["author"]), "body": text(r, "/body"),
                    "submittedAt": r["submittedAt"], "state": state })
            })
            .collect();
        let files: Vec<Value> = items(files)
            .iter()
            .map(|f| {
                let (additions, deletions) = changed_lines(&patch(f));
                json!({ "path": f["filename"], "additions": additions, "deletions": deletions })
            })
            .collect();
        let (mergeable, status) = match text(&item, "/version/potentialMergeCommit/state") {
            "prepared" => ("MERGEABLE", "CLEAN"),
            "merge_conflict" => ("CONFLICTING", "DIRTY"),
            _ => ("UNKNOWN", "UNKNOWN"),
        };
        let mut pull = row(&item);
        let more = json!({
            "body": text(&item, "/body"), "headRefOid": item.pointer("/head/sha"),
            "additions": number(&item["additions"]).as_u64().unwrap_or(0), "deletions": number(&item["deletions"]).as_u64().unwrap_or(0),
            "changedFiles": number(&item["changedFiles"]).as_u64().unwrap_or(files.len() as u64), "files": files,
            "commits": items(commits).iter().map(|c| json!({
                "oid": c["sha"], "messageHeadline": subject(text(c, "/commit/message")),
                "committedDate": c.pointer("/commit/committer/date").or(c.pointer("/commit/author/date")),
            })).collect::<Vec<_>>(),
            "comments": comments?.0.iter().map(|c| json!({
                "id": format!("comment-{}", text(c, "/id")), "author": actor(&c["author"]), "body": text(c, "/body"), "createdAt": c["createdAt"],
            })).collect::<Vec<_>>(),
            "reviewDecision": forgejo::decision(&reviews), "reviews": reviews,
            "mergeable": mergeable, "mergeStateStatus": status, "statusCheckRollup": checks,
        });
        pull.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        Ok(pull)
    }

    async fn diff(&self, cx: &Cx, number: u64) -> R<(String, bool, Value, Value)> {
        let path = format!("{}/pulls/{number}/files", repository(cx));
        let (files, more) = self.all(cx, &path, "files", 10).await?;
        let item = self.read(cx, number).await?;
        let (diff, cut) = join_patches(files.iter().map(patch));
        Ok((diff, cut || more, item["webUrl"].clone(), item.pointer("/head/sha").cloned().unwrap_or_default()))
    }

    async fn pull_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        cx.api.post(&format!("{}/pulls/{number}/comments", repository(cx)), json!({ "body": body })).await.map(drop)
    }

    async fn review(&self, cx: &Cx, number: u64, approve: bool, body: &str) -> R<()> {
        let verdict = if approve { "approve" } else { "request_changes" };
        let review = json!({ "verdict": verdict, "body": body, "comments": [] });
        cx.api.post(&format!("{}/pulls/{number}/reviews", repository(cx)), review).await.map(drop)
    }

    async fn pull_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        let body = if state == "ready" { json!({ "draft": false }) } else { json!({ "state": state }) };
        cx.api.patch(&format!("{}/pulls/{number}", repository(cx)), body).await.map(drop)
    }

    async fn merge(&self, cx: &Cx, number: u64, method: &str, head: &str) -> R<()> {
        // The API has no way to name the reviewed commit, so it is compared first.
        let item = self.read(cx, number).await?;
        if text(&item, "/head/sha") != head {
            return Err("This pull request has new commits. Review them before merging.".into());
        }
        cx.api.post(&format!("{}/pulls/{number}/merge", repository(cx)), json!({ "mergeMethod": method })).await.map(drop)
    }

    async fn pull_create(&self, cx: &Cx, new: &NewPull) -> R<String> {
        if new.fork.is_some() {
            return cx.cannot("pull requests from forks");
        }
        let base = match &new.base {
            Some(base) => base.clone(),
            None => text(&cx.api.get(&repository(cx), &[]).await?, "/defaultBranch").into(),
        };
        // Pull requests start as drafts unless told otherwise.
        let body = json!({ "title": new.title, "body": new.body, "head": new.head, "base": base, "draft": new.draft });
        let made = cx.api.post(&format!("{}/pulls", repository(cx)), body).await?;
        let made = if made["pullRequest"].is_object() { &made["pullRequest"] } else { &made };
        Ok(text(made, "/webUrl").into())
    }

    async fn head(&self, cx: &Cx, number: u64) -> R<Head> {
        let item = self.read(cx, number).await?;
        Ok(Head { branch: branch(text(&item, "/head/ref")).into(), same_repository: true, reference: None, fork_url: None })
    }
}
