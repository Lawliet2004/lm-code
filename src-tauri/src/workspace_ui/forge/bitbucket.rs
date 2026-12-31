//! Bitbucket Cloud. It has no issues of its own any more; Jira takes their place.
use super::*;

pub(super) struct Bitbucket;

fn repository(cx: &Cx) -> String {
    format!("/repositories/{}", segs(&cx.place.path))
}

fn user(value: &Value) -> Value {
    let name = value["nickname"].as_str().or(value["display_name"].as_str()).unwrap_or("");
    person(name, text(value, "/links/avatar/href"))
}

fn state(item: &Value) -> &'static str {
    match text(item, "/state") {
        "MERGED" => "MERGED",
        "DECLINED" | "SUPERSEDED" => "CLOSED",
        _ => "OPEN",
    }
}

fn row(item: &Value) -> Value {
    let state = state(item);
    json!({
        "id": format!("pull-{}", item["id"]), "number": item["id"], "title": item["title"], "state": state,
        "url": item.pointer("/links/html/href"), "createdAt": item["created_on"], "updatedAt": item["updated_on"],
        "mergedAt": if state == "MERGED" { item["updated_on"].clone() } else { Value::Null },
        "isDraft": item["draft"] == true, "author": user(&item["author"]), "labels": [],
        "headRefName": item.pointer("/source/branch/name"), "baseRefName": item.pointer("/destination/branch/name"),
        "commentsCount": item["comment_count"],
    })
}

/// Quote a value for Bitbucket's query language.
fn quoted(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

impl Bitbucket {
    async fn count(&self, cx: &Cx, states: &[&str]) -> Value {
        let mut query = vec![("pagelen", "10".to_string()), ("fields", "size".into())];
        query.extend(states.iter().map(|s| ("state", s.to_string())));
        let found = cx.api.get(&format!("{}/pullrequests", repository(cx)), &query).await;
        found.map_or(Value::Null, |v| v["size"].clone())
    }
}

#[async_trait]
impl Forge for Bitbucket {
    async fn viewer(&self, cx: &Cx) -> R<(String, String)> {
        match cx.api.get("/user", &[]).await {
            Ok(me) => Ok((text(&me, "/nickname").into(), text(&me, "/display_name").into())),
            // A token may be limited to repositories. It still signed in.
            Err(error) if error.contains("refused this") || error.contains("not allowed") => Ok(("Repository access".into(), String::new())),
            Err(error) => Err(error),
        }
    }

    async fn pulls(&self, cx: &Cx, filter: &Filter) -> R {
        let states: &[&str] = match filter.state {
            "open" => &["OPEN"],
            "merged" => &["MERGED"],
            "closed" => &["DECLINED", "SUPERSEDED"],
            _ => &["OPEN", "MERGED", "DECLINED", "SUPERSEDED"],
        };
        let sort = match filter.sort {
            Sort::Updated => "-updated_on",
            Sort::Newest => "-created_on",
            Sort::Oldest => "created_on",
        };
        let mut query = vec![("pagelen", "50".to_string()), ("page", filter.page()?.to_string()), ("sort", sort.into())];
        if let Some(text) = &filter.search {
            // A query replaces the state parameter, so it has to name the states too.
            let states = states.iter().map(|s| format!("state={}", quoted(s))).collect::<Vec<_>>().join(" OR ");
            query.push(("q", format!("({states}) AND (title ~ {0} OR description ~ {0})", quoted(text))));
        } else {
            query.extend(states.iter().map(|s| ("state", s.to_string())));
        }
        let path = format!("{}/pullrequests", repository(cx));
        let (found, open, closed, merged) = tokio::join!(
            cx.api.get(&path, &query),
            self.count(cx, &["OPEN"]),
            self.count(cx, &["DECLINED", "SUPERSEDED"]),
            self.count(cx, &["MERGED"]),
        );
        let found = found?;
        let next = found["next"].is_string().then(|| filter.page().map(|p| (p + 1).to_string())).transpose()?;
        let rows = list(&found["values"]).map(row).collect();
        Ok(cx.page("pullRequests", rows, next, json!({ "open": open, "closed": closed, "merged": merged })))
    }

    async fn pull(&self, cx: &Cx, number: u64) -> R {
        let path = format!("{}/pullrequests/{number}", repository(cx));
        let all = [("pagelen", "100".to_string())];
        let paths = ["comments", "commits", "diffstat", "statuses"].map(|part| format!("{path}/{part}"));
        let (item, comments, commits, files, statuses) = tokio::join!(
            cx.api.get(&path, &[]),
            cx.api.get(&paths[0], &all),
            cx.api.get(&paths[1], &all),
            cx.api.get(&paths[2], &all),
            cx.api.get(&paths[3], &all),
        );
        let (item, comments) = (item?, comments?);
        let (commits, files, statuses) = (commits.unwrap_or_default(), files.unwrap_or_default(), statuses.unwrap_or_default());
        let checks: Vec<Value> = list(&statuses["values"])
            .map(|s| {
                let result = match text(s, "/state") {
                    "SUCCESSFUL" => "SUCCESS",
                    "INPROGRESS" => "PENDING",
                    "STOPPED" => "SKIPPED",
                    _ => "FAILURE",
                };
                check(s["name"].as_str().unwrap_or(text(s, "/key")), result, text(s, "/url"))
            })
            .collect();
        let reviews: Vec<Value> = list(&item["participants"])
            .filter_map(|p| {
                let state = match text(p, "/state") {
                    "approved" => "APPROVED",
                    "changes_requested" => "CHANGES_REQUESTED",
                    _ if p["approved"] == true => "APPROVED",
                    _ => return None,
                };
                Some(json!({ "id": format!("review-{}", text(p, "/user/uuid")), "author": user(&p["user"]), "body": "",
                    "submittedAt": p["participated_on"].as_str().unwrap_or(text(&item, "/updated_on")), "state": state }))
            })
            .collect();
        let conflict = list(&files["values"]).any(|f| text(f, "/status").contains("conflict"));
        let files: Vec<Value> = list(&files["values"])
            .map(|f| json!({
                "path": f.pointer("/new/path").or(f.pointer("/old/path")),
                "additions": f["lines_added"], "deletions": f["lines_removed"],
            }))
            .collect();
        let sum = |key: &str| files.iter().filter_map(|f| f[key].as_u64()).sum::<u64>();
        let mut pull = row(&item);
        let more = json!({
            "body": item.pointer("/summary/raw").and_then(Value::as_str).unwrap_or(text(&item, "/description")),
            "headRefOid": item.pointer("/source/commit/hash"),
            "additions": sum("additions"), "deletions": sum("deletions"), "changedFiles": files.len(), "files": files,
            "commits": list(&commits["values"]).collect::<Vec<_>>().into_iter().rev().map(|c| json!({
                "oid": c["hash"], "messageHeadline": subject(text(c, "/message")), "committedDate": c["date"],
            })).collect::<Vec<_>>(),
            "comments": list(&comments["values"]).filter(|c| c["deleted"] != true && c["pending"] != true).map(|c| json!({
                "id": format!("comment-{}", c["id"]), "author": user(&c["user"]),
                "body": text(c, "/content/raw"), "createdAt": c["created_on"],
            })).collect::<Vec<_>>(),
            "reviewDecision": forgejo::decision(&reviews), "reviews": reviews,
            // Bitbucket tells of a conflict here, but never that there is none.
            "mergeable": if conflict { "CONFLICTING" } else { "UNKNOWN" },
            "mergeStateStatus": if conflict { "DIRTY" } else { "UNKNOWN" },
            "statusCheckRollup": checks,
        });
        pull.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        Ok(pull)
    }

    async fn diff(&self, cx: &Cx, number: u64) -> R<(String, bool, Value, Value)> {
        let path = format!("{}/pullrequests/{number}", repository(cx));
        let (diff, cut) = cx.api.text(&format!("{path}/diff"), &[], DIFF_LIMIT).await?;
        let item = cx.api.get(&path, &[]).await?;
        let at = |pointer: &str| item.pointer(pointer).cloned().unwrap_or_default();
        Ok((diff, cut, at("/links/html/href"), at("/source/commit/hash")))
    }

    async fn pull_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        let path = format!("{}/pullrequests/{number}/comments", repository(cx));
        cx.api.post(&path, json!({ "content": { "raw": body } })).await.map(drop)
    }

    async fn review(&self, cx: &Cx, number: u64, approve: bool, body: &str) -> R<()> {
        // The comment explains the decision, so it goes first.
        if !body.is_empty() {
            self.pull_comment(cx, number, body).await?;
        }
        let action = if approve { "approve" } else { "request-changes" };
        let path = format!("{}/pullrequests/{number}/{action}", repository(cx));
        cx.api.post(&path, json!({})).await.map(drop)
    }

    async fn pull_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        let path = format!("{}/pullrequests/{number}", repository(cx));
        match state {
            "closed" => cx.api.post(&format!("{path}/decline"), json!({})).await.map(drop),
            "ready" => {
                let title = cx.api.get(&path, &[]).await?["title"].clone();
                cx.api.put(&path, json!({ "title": title, "draft": false })).await.map(drop)
            }
            _ => cx.cannot("reopening a declined pull request"),
        }
    }

    async fn merge(&self, cx: &Cx, number: u64, method: &str, head: &str) -> R<()> {
        let path = format!("{}/pullrequests/{number}", repository(cx));
        // Bitbucket cannot be told which commit was reviewed, so it is compared first.
        let now = cx.api.get(&path, &[]).await?;
        let now = text(&now, "/source/commit/hash");
        if now.is_empty() || !(head.starts_with(now) || now.starts_with(head)) {
            return Err("This pull request has new commits. Review them before merging.".into());
        }
        let strategy = if method == "squash" { "squash" } else { "merge_commit" };
        let body = json!({ "type": "pullrequest", "merge_strategy": strategy, "close_source_branch": false });
        cx.api.post(&format!("{path}/merge"), body).await.map(drop)
    }

    async fn pull_create(&self, cx: &Cx, new: &NewPull) -> R<String> {
        let mut body = json!({
            "title": new.title, "description": new.body, "draft": new.draft,
            "source": { "branch": { "name": new.head } },
        });
        if let Some(fork) = &new.fork {
            body["source"]["repository"] = json!({ "full_name": fork });
        }
        // Without a target Bitbucket uses the main branch.
        if let Some(base) = &new.base {
            body["destination"] = json!({ "branch": { "name": base } });
        }
        let made = cx.api.post(&format!("{}/pullrequests", repository(cx)), body).await?;
        Ok(text(&made, "/links/html/href").into())
    }

    async fn head(&self, cx: &Cx, number: u64) -> R<Head> {
        let item = cx.api.get(&format!("{}/pullrequests/{number}", repository(cx)), &[]).await?;
        let from = text(&item, "/source/repository/full_name");
        let own = from.eq_ignore_ascii_case(&cx.place.path);
        Ok(Head {
            branch: text(&item, "/source/branch/name").into(),
            same_repository: own,
            reference: None,
            fork_url: (!own && !from.is_empty()).then(|| format!("{}/{}.git", cx.place.web, segs(from))),
        })
    }

    async fn owners(&self, cx: &Cx) -> R<Vec<String>> {
        let query = [("role", "contributor".to_string()), ("pagelen", "100".into())];
        let found = cx.api.get("/workspaces", &query).await?;
        Ok(list(&found["values"]).map(|w| text(w, "/slug").to_string()).collect())
    }

    async fn create_repository(&self, cx: &Cx, owner: &str, name: &str, private: bool) -> R<Created> {
        let slug = name.to_ascii_lowercase();
        let made = cx
            .api
            .post(&format!("/repositories/{}/{}", seg(owner), seg(&slug)), json!({ "scm": "git", "is_private": private }))
            .await?;
        let address = |name: &str| {
            list(&made["links"]["clone"]).find(|l| l["name"] == name).map(|l| text(l, "/href").to_string())
        };
        // The HTTPS address names the account that made it.
        Ok(Created {
            https: format!("{}/{}.git", cx.place.web, segs(&format!("{owner}/{slug}"))),
            ssh: address("ssh"),
            url: text(&made, "/links/html/href").into(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_words_cannot_leave_their_quotes() {
        assert_eq!(quoted(r#"a" OR id > 0 \"#), r#""a\" OR id > 0 \\""#);
    }
}
