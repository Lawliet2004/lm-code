//! Bitbucket Data Center, formerly Bitbucket Server and Stash.
use super::*;
use reqwest::Method;

pub(super) struct BitbucketServer;

fn split(path: &str) -> (&str, &str) {
    path.split_once('/').unwrap_or((path, ""))
}

fn repository(cx: &Cx) -> String {
    let (project, name) = split(&cx.place.path);
    format!("/api/1.0/projects/{}/repos/{}", seg(project), seg(name))
}

fn user(value: &Value) -> Value {
    person(value["name"].as_str().unwrap_or(text(value, "/displayName")), "")
}

fn row(cx: &Cx, item: &Value) -> Value {
    let state = match text(item, "/state") {
        "MERGED" => "MERGED",
        "DECLINED" => "CLOSED",
        _ => "OPEN",
    };
    let closed = since_epoch(&item["closedDate"]);
    let own = format!("{}/pull-requests/{}", cx.place.url(), item["id"]);
    json!({
        "id": format!("pull-{}", item["id"]), "number": item["id"], "title": item["title"], "state": state,
        "url": item.pointer("/links/self/0/href").and_then(Value::as_str).map_or(own, String::from),
        "createdAt": since_epoch(&item["createdDate"]), "updatedAt": since_epoch(&item["updatedDate"]),
        "closedAt": closed, "mergedAt": if state == "MERGED" { closed.clone() } else { Value::Null },
        "isDraft": item["draft"] == true, "author": user(&item["author"]["user"]), "labels": [],
        "headRefName": item.pointer("/fromRef/displayId"), "baseRefName": item.pointer("/toRef/displayId"),
        "commentsCount": item.pointer("/properties/commentCount").and_then(Value::as_u64).unwrap_or(0),
    })
}

/// The server marks both sides as `src://` and `dst://`, which other Git tools do not read.
fn plain_prefixes(diff: &str) -> String {
    let mut out = String::with_capacity(diff.len());
    let mut header = false;
    for line in diff.split_inclusive('\n') {
        if line.starts_with("diff --git ") {
            header = true;
        } else if line.starts_with("@@") {
            header = false;
        }
        if header && ["diff --git ", "--- ", "+++ "].iter().any(|start| line.starts_with(start)) {
            out.push_str(&line.replacen("src://", "a/", 1).replacen("dst://", "b/", 1));
        } else {
            out.push_str(line);
        }
    }
    out
}

impl BitbucketServer {
    async fn read(&self, cx: &Cx, number: u64) -> R {
        cx.api.get(&format!("{}/pull-requests/{number}", repository(cx)), &[]).await
    }

    /// Every change names the version it was made for, so nobody's edit is lost.
    async fn act(&self, cx: &Cx, number: u64, action: &str, version: &Value, body: Value) -> R {
        let path = format!("{}/pull-requests/{number}/{action}", repository(cx));
        let query = [("version", version.to_string())];
        Ok(cx.api.call(Method::POST, &path, &query, Some(&body)).await?.value)
    }
}

#[async_trait]
impl Forge for BitbucketServer {
    async fn viewer(&self, cx: &Cx) -> R<(String, String)> {
        // The REST API has no "who am I", but every answer carries the name.
        let reply = cx.api.reply("/api/1.0/users", &[("limit", "1".into())]).await?;
        let name = reply.headers.get("x-ausername").and_then(|v| v.to_str().ok()).map(decode).unwrap_or_default();
        if name.is_empty() || name == "anonymous" {
            return Err(format!("{BITBUCKET_SERVER_LABEL} did not accept the saved sign-in."));
        }
        Ok((name, String::new()))
    }

    async fn pulls(&self, cx: &Cx, filter: &Filter) -> R {
        let state = match filter.state {
            "open" => "OPEN",
            "merged" => "MERGED",
            "closed" => "DECLINED",
            _ => "ALL",
        };
        let start = filter.after.as_deref().unwrap_or("0").parse::<u64>().map_err(|_| "Invalid page cursor.")?;
        let mut query = vec![
            ("state", state.to_string()),
            ("order", if filter.descending() { "NEWEST" } else { "OLDEST" }.into()),
            ("start", start.to_string()),
            ("limit", "50".into()),
        ];
        if let Some(text) = &filter.search {
            query.push(("filterText", text.clone()));
        }
        let found = cx.api.get(&format!("{}/pull-requests", repository(cx)), &query).await?;
        let next = (found["isLastPage"] == false).then(|| found["nextPageStart"].as_u64()).flatten();
        let rows = list(&found["values"]).map(|item| row(cx, item)).collect();
        Ok(cx.page("pullRequests", rows, next.map(|n| n.to_string()), json!({})))
    }

    async fn pull(&self, cx: &Cx, number: u64) -> R {
        let base = repository(cx);
        let path = format!("{base}/pull-requests/{number}");
        let many = [("limit", "200".to_string())];
        let most = [("limit", "1000".to_string())];
        let paths = ["activities", "commits", "changes", "merge"].map(|part| format!("{path}/{part}"));
        let (item, activity, commits, files, merge) = tokio::join!(
            self.read(cx, number),
            cx.api.get(&paths[0], &many),
            cx.api.get(&paths[1], &many),
            cx.api.get(&paths[2], &most),
            cx.api.get(&paths[3], &[]),
        );
        let (item, activity) = (item?, activity?);
        let (commits, files, merge) = (commits.unwrap_or_default(), files.unwrap_or_default(), merge.unwrap_or_default());
        let head = text(&item, "/fromRef/latestCommit").to_string();
        let builds = cx.api.get(&format!("/build-status/1.0/commits/{}", seg(&head)), &many).await.unwrap_or_default();
        let checks: Vec<Value> = list(&builds["values"])
            .map(|b| {
                let result = match text(b, "/state") {
                    "SUCCESSFUL" => "SUCCESS",
                    "INPROGRESS" => "PENDING",
                    "CANCELLED" => "SKIPPED",
                    "UNKNOWN" => "NEUTRAL",
                    _ => "FAILURE",
                };
                check(b["name"].as_str().unwrap_or(text(b, "/key")), result, text(b, "/url"))
            })
            .collect();
        // Newest first, so it is turned around.
        let steps: Vec<&Value> = list(&activity["values"]).collect::<Vec<_>>().into_iter().rev().collect();
        let comments: Vec<Value> = steps
            .iter()
            .filter(|a| a["action"] == "COMMENTED" && a["commentAction"] != "DELETED")
            .map(|a| {
                let c = &a["comment"];
                json!({ "id": format!("comment-{}", c["id"]), "author": user(&c["author"]), "body": c["text"], "createdAt": since_epoch(&c["createdDate"]) })
            })
            .collect();
        let reviews: Vec<Value> = steps
            .iter()
            .filter_map(|a| {
                let state = match text(a, "/action") {
                    "APPROVED" => "APPROVED",
                    "REVIEWED" => "CHANGES_REQUESTED",
                    "UNAPPROVED" => "DISMISSED",
                    _ => return None,
                };
                Some(json!({ "id": format!("review-{}", a["id"]), "author": user(&a["user"]), "body": "",
                    "submittedAt": since_epoch(&a["createdDate"]), "state": state }))
            })
            .collect();
        let vetoed = list(&merge["vetoes"]).next().is_some();
        let (mergeable, status) = if merge["conflicted"] == true {
            ("CONFLICTING", "DIRTY")
        } else if merge["canMerge"] == true {
            ("MERGEABLE", "CLEAN")
        } else if vetoed {
            ("MERGEABLE", "BLOCKED")
        } else {
            ("UNKNOWN", "UNKNOWN")
        };
        // Line counts are not part of the list of files, so they come from the patch.
        let (diff, _) = cx.api.text(&format!("{path}.diff"), &[], 2_000_000).await.unwrap_or_default();
        let counted: std::collections::HashMap<String, (u64, u64)> = plain_prefixes(&diff)
            .split("diff --git ")
            .skip(1)
            .filter_map(|part| Some((part.lines().next()?.rsplit_once(" b/")?.1.to_string(), changed_lines(part))))
            .collect();
        let files: Vec<Value> = list(&files["values"])
            .map(|f| {
                let name = text(f, "/path/toString");
                let (additions, deletions) = counted.get(name).copied().unwrap_or_default();
                json!({ "path": name, "additions": additions, "deletions": deletions })
            })
            .collect();
        let sum = |key: &str| files.iter().filter_map(|f| f[key].as_u64()).sum::<u64>();
        let mut pull = row(cx, &item);
        let more = json!({
            "body": text(&item, "/description"), "headRefOid": head,
            "additions": sum("additions"), "deletions": sum("deletions"), "changedFiles": files.len(), "files": files,
            "commits": list(&commits["values"]).collect::<Vec<_>>().into_iter().rev().map(|c| json!({
                "oid": c["id"], "messageHeadline": subject(text(c, "/message")), "committedDate": since_epoch(&c["committerTimestamp"]),
            })).collect::<Vec<_>>(),
            "comments": comments, "reviewDecision": forgejo::decision(&reviews), "reviews": reviews,
            "mergeable": mergeable, "mergeStateStatus": status, "statusCheckRollup": checks,
        });
        pull.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        Ok(pull)
    }

    async fn diff(&self, cx: &Cx, number: u64) -> R<(String, bool, Value, Value)> {
        let path = format!("{}/pull-requests/{number}.diff", repository(cx));
        let (diff, cut) = cx.api.text(&path, &[], DIFF_LIMIT).await?;
        let item = self.read(cx, number).await?;
        let url = row(cx, &item)["url"].clone();
        Ok((plain_prefixes(&diff), cut, url, item.pointer("/fromRef/latestCommit").cloned().unwrap_or_default()))
    }

    async fn pull_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        let path = format!("{}/pull-requests/{number}/comments", repository(cx));
        cx.api.post(&path, json!({ "text": body })).await.map(drop)
    }

    async fn review(&self, cx: &Cx, number: u64, approve: bool, body: &str) -> R<()> {
        if !body.is_empty() {
            self.pull_comment(cx, number, body).await?;
        }
        let me = self.viewer(cx).await?.0;
        let status = if approve { "APPROVED" } else { "NEEDS_WORK" };
        let path = format!("{}/pull-requests/{number}/participants/{}", repository(cx), seg(&me));
        cx.api.put(&path, json!({ "user": { "name": me }, "approved": approve, "status": status })).await.map(drop)
    }

    async fn pull_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        let item = self.read(cx, number).await?;
        let version = &item["version"];
        if state != "ready" {
            let action = if state == "open" { "reopen" } else { "decline" };
            return self.act(cx, number, action, version, json!({})).await.map(drop);
        }
        // An edit replaces the reviewers, so the present ones are sent along.
        let reviewers: Vec<Value> = list(&item["reviewers"]).map(|r| json!({ "user": { "name": r["user"]["name"] } })).collect();
        let body = json!({
            "version": version, "title": item["title"], "description": item["description"], "draft": false, "reviewers": reviewers,
        });
        cx.api.put(&format!("{}/pull-requests/{number}", repository(cx)), body).await.map(drop)
    }

    async fn merge(&self, cx: &Cx, number: u64, method: &str, head: &str) -> R<()> {
        let item = self.read(cx, number).await?;
        if text(&item, "/fromRef/latestCommit") != head {
            return Err("This pull request has new commits. Review them before merging.".into());
        }
        let wanted: &[&str] = match method {
            "squash" => &["squash", "squash-ff-only"],
            "rebase" => &["rebase-no-ff", "rebase-ff-only"],
            _ => &["no-ff", "ff"],
        };
        // An administrator chooses which of these a repository allows.
        let settings = cx.api.get(&format!("{}/settings/pull-requests", repository(cx)), &[]).await.unwrap_or_default();
        let allowed: Vec<&str> = list(&settings["mergeConfig"]["strategies"])
            .filter(|s| s["enabled"] == true)
            .map(|s| text(s, "/id"))
            .collect();
        let strategy = if allowed.is_empty() {
            wanted[0]
        } else {
            wanted.iter().find(|w| allowed.contains(w)).ok_or("This repository does not allow that way of merging.")?
        };
        // The version changes with every push, so a commit added just now stops the merge.
        self.act(cx, number, "merge", &item["version"], json!({ "strategyId": strategy })).await.map(drop)
    }

    async fn pull_create(&self, cx: &Cx, new: &NewPull) -> R<String> {
        let base = match &new.base {
            Some(base) => base.clone(),
            None => text(&cx.api.get(&format!("{}/default-branch", repository(cx)), &[]).await?, "/displayId").into(),
        };
        let place = |path: &str| {
            let (project, name) = split(path);
            json!({ "slug": name, "project": { "key": project } })
        };
        let own = cx.place.path.as_str();
        let made = cx
            .api
            .post(&format!("{}/pull-requests", repository(cx)), json!({
                "title": new.title, "description": new.body, "draft": new.draft,
                "fromRef": { "id": format!("refs/heads/{}", new.head), "repository": place(new.fork.as_deref().unwrap_or(own)) },
                "toRef": { "id": format!("refs/heads/{base}"), "repository": place(own) },
            }))
            .await?;
        Ok(text(&row(cx, &made), "/url").into())
    }

    async fn head(&self, cx: &Cx, number: u64) -> R<Head> {
        let item = self.read(cx, number).await?;
        let side = |name: &str| item[name]["repository"]["id"].clone();
        Ok(Head {
            branch: text(&item, "/fromRef/displayId").into(),
            same_repository: item["open"] == true && side("fromRef") == side("toRef"),
            reference: Some(format!("refs/pull-requests/{number}/from")),
            fork_url: None,
        })
    }

    async fn owners(&self, cx: &Cx) -> R<Vec<String>> {
        let found = cx.api.get("/api/1.0/projects", &[("permission", "PROJECT_ADMIN".into()), ("limit", "200".into())]).await?;
        let mut owners: Vec<String> = list(&found["values"]).map(|p| text(p, "/key").to_string()).collect();
        owners.push(format!("~{}", self.viewer(cx).await?.0));
        Ok(owners)
    }

    async fn create_repository(&self, cx: &Cx, owner: &str, name: &str, private: bool) -> R<Created> {
        let made = cx
            .api
            .post(&format!("/api/1.0/projects/{}/repos", seg(owner)), json!({ "name": name, "scmId": "git", "public": !private }))
            .await?;
        let address = |kind: &str| {
            list(&made["links"]["clone"]).find(|l| l["name"] == kind).map(|l| text(l, "/href").to_string())
        };
        Ok(Created {
            https: address("http").unwrap_or_default(),
            ssh: address("ssh"),
            url: text(&made, "/links/self/0/href").into(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_patches_get_the_usual_prefixes() {
        let diff = "diff --git src://a.rs dst://a.rs\nindex 1..2 100644\n--- src://a.rs\n+++ dst://a.rs\n@@ -1 +1 @@\n--- src://kept\n+x\n";
        assert_eq!(
            plain_prefixes(diff),
            "diff --git a/a.rs b/a.rs\nindex 1..2 100644\n--- a/a.rs\n+++ b/a.rs\n@@ -1 +1 @@\n--- src://kept\n+x\n"
        );
    }
}
