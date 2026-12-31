//! Jira Cloud. A project is one source of issues; its key makes the issue names.
use super::*;

pub(super) struct Jira;

fn key(cx: &Cx) -> &str {
    cx.binding.as_ref().map_or("", |b| b.key.as_str())
}

fn path(cx: &Cx, number: u64) -> String {
    format!("/issue/{}-{number}", seg(key(cx)))
}

fn user(value: &Value) -> Value {
    person(text(value, "/displayName"), text(value, "/avatarUrls/48x48"))
}

/// Jira writes `2026-01-02T03:04:05.000+0000`, which browsers read differently.
fn time(value: &Value) -> Value {
    value
        .as_str()
        .and_then(|t| chrono::DateTime::parse_from_str(t, "%Y-%m-%dT%H:%M:%S%.3f%z").ok())
        .map_or_else(|| value.clone(), |t| json!(t.to_utc().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)))
}

fn row(cx: &Cx, item: &Value) -> Value {
    let fields = &item["fields"];
    let name = text(item, "/key");
    let done = fields.pointer("/status/statusCategory/key").is_some_and(|k| k == "done");
    let assignee = user(&fields["assignee"]);
    json!({
        "id": name, "key": name, "number": name.rsplit('-').next().and_then(|n| n.parse::<u64>().ok()),
        "title": fields["summary"], "state": if done { "CLOSED" } else { "OPEN" }, "status": fields.pointer("/status/name"),
        "url": format!("{}/browse/{name}", cx.place.web), "createdAt": time(&fields["created"]), "updatedAt": time(&fields["updated"]),
        "closedAt": time(&fields["resolutiondate"]), "author": user(&fields["reporter"]),
        "assignees": if assignee.is_null() { vec![] } else { vec![assignee] },
        "labels": list(&fields["labels"]).filter_map(Value::as_str).map(|l| label(l, "", "")).collect::<Vec<_>>(),
        "commentsCount": fields.pointer("/comment/total"),
    })
}

/// Quote a value for JQL.
fn quoted(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

impl Jira {
    async fn count(&self, cx: &Cx, jql: String) -> Value {
        cx.api.post("/search/approximate-count", json!({ "jql": jql })).await.map_or(Value::Null, |v| v["count"].clone())
    }

    async fn people(&self, cx: &Cx) -> R<Vec<Value>> {
        let query = [("project", key(cx).to_string()), ("maxResults", "100".into())];
        let found = cx.api.get("/user/assignable/search", &query).await?;
        Ok(list(&found).filter(|p| p["active"] != false).cloned().collect())
    }

    async fn transitions(&self, cx: &Cx, number: u64) -> R<Vec<Value>> {
        let found = cx.api.get(&format!("{}/transitions", path(cx, number)), &[]).await?;
        Ok(list(&found["transitions"]).cloned().collect())
    }
}

fn category(transition: &Value) -> &'static str {
    if transition.pointer("/to/statusCategory/key").is_some_and(|k| k == "done") { "closed" } else { "open" }
}

#[async_trait]
impl Forge for Jira {
    async fn viewer(&self, cx: &Cx) -> R<(String, String)> {
        let me = cx.api.get("/myself", &[]).await?;
        Ok((text(&me, "/emailAddress").into(), text(&me, "/displayName").into()))
    }

    async fn scopes(&self, cx: &Cx) -> R<Vec<(String, String, String, String)>> {
        let mut all = Vec::new();
        loop {
            let query = [("maxResults", "100".to_string()), ("startAt", all.len().to_string()), ("orderBy", "name".into())];
            let found = cx.api.get("/project/search", &query).await?;
            let before = all.len();
            all.extend(list(&found["values"]).map(|p| {
                let key = text(p, "/key").to_string();
                let url = format!("{}/browse/{key}", cx.place.web);
                (text(p, "/id").to_string(), key, text(p, "/name").to_string(), url)
            }));
            if found["isLast"] != false || all.len() == before || all.len() >= 1000 {
                return Ok(all);
            }
        }
    }

    async fn issues(&self, cx: &Cx, filter: &Filter) -> R {
        let project = format!("project = {}", quoted(key(cx)));
        let mut jql = project.clone();
        match filter.state {
            "open" => jql.push_str(" AND statusCategory != Done"),
            "closed" => jql.push_str(" AND statusCategory = Done"),
            _ => {}
        }
        if let Some(words) = &filter.search {
            // Somebody who types a full name wants exactly that issue.
            let named = words.rsplit_once('-').is_some_and(|(k, n)| k.eq_ignore_ascii_case(key(cx)) && n.parse::<u64>().is_ok());
            jql.push_str(&if named { format!(" AND key = {}", quoted(words)) } else { format!(" AND text ~ {}", quoted(words)) });
        }
        if let Some(name) = &filter.label {
            jql.push_str(&format!(" AND labels = {}", quoted(name)));
        }
        jql.push_str(match filter.sort {
            Sort::Updated => " ORDER BY updated DESC",
            Sort::Newest => " ORDER BY created DESC",
            Sort::Oldest => " ORDER BY created ASC",
        });
        let mut body = json!({
            "jql": jql, "maxResults": 50,
            "fields": ["summary", "status", "created", "updated", "resolutiondate", "reporter", "assignee", "labels"],
        });
        if let Some(after) = &filter.after {
            body["nextPageToken"] = json!(after);
        }
        let (found, open, closed) = tokio::join!(
            cx.api.post("/search/jql", body),
            self.count(cx, format!("{project} AND statusCategory != Done")),
            self.count(cx, format!("{project} AND statusCategory = Done")),
        );
        let found = found?;
        let rows = list(&found["issues"]).map(|i| row(cx, i)).collect();
        Ok(cx.page("issues", rows, found["nextPageToken"].as_str().map(String::from), json!({ "open": open, "closed": closed })))
    }

    async fn issue(&self, cx: &Cx, number: u64) -> R {
        let base = path(cx, number);
        let paths = ["comment", "changelog"].map(|part| format!("{base}/{part}"));
        let fields = [("fields", "summary,description,status,created,updated,resolutiondate,reporter,assignee,labels,comment".to_string())];
        let recent = [("maxResults", "100".to_string()), ("orderBy", "created".into())];
        let hundred = [("maxResults", "100".to_string())];
        let (item, comments, changes, transitions) = tokio::join!(
            cx.api.get(&base, &fields),
            cx.api.get(&paths[0], &recent),
            cx.api.get(&paths[1], &hundred),
            self.transitions(cx, number),
        );
        let item = item?;
        let mut events = Vec::new();
        for change in list(&changes.unwrap_or_default()["values"]) {
            let (who, at) = (user(&change["author"]), time(&change["created"]));
            for part in list(&change["items"]) {
                let (from, to) = (text(part, "/fromString"), text(part, "/toString"));
                let mut push = |kind: &str, key: &str, value: Value| {
                    let mut entry = event(kind, who.clone(), at.clone());
                    entry[key] = value;
                    events.push(entry);
                };
                match text(part, "/field") {
                    "status" => push("status", "text", json!(to)),
                    "summary" => push("renamed", "currentTitle", json!(to)),
                    "assignee" if to.is_empty() => push("unassigned", "assignee", person(from, "")),
                    "assignee" => push("assigned", "assignee", person(to, "")),
                    "labels" => {
                        let (old, new): (Vec<&str>, Vec<&str>) = (from.split(' ').collect(), to.split(' ').collect());
                        for name in new.iter().filter(|n| !n.is_empty() && !old.contains(n)) {
                            push("labeled", "label", label(name, "", ""));
                        }
                        for name in old.iter().filter(|n| !n.is_empty() && !new.contains(n)) {
                            push("unlabeled", "label", label(name, "", ""));
                        }
                    }
                    _ => {}
                }
            }
        }
        let (body, whole) = adf::to_markdown(&item["fields"]["description"]);
        let mut statuses = vec![json!({
            "id": "", "name": item.pointer("/fields/status/name"),
            "category": if item.pointer("/fields/status/statusCategory/key").is_some_and(|k| k == "done") { "closed" } else { "open" },
        })];
        statuses.extend(transitions.unwrap_or_default().iter().map(|t| {
            json!({ "id": t["id"], "name": t.pointer("/to/name"), "category": category(t) })
        }));
        let mut issue = row(cx, &item);
        issue["body"] = json!(body);
        issue["bodyLocked"] = json!(!whole);
        issue["statuses"] = json!(statuses);
        issue["comments"] = list(&comments?["comments"])
            .map(|c| json!({
                "id": format!("comment-{}", text(c, "/id")), "author": user(&c["author"]), "body": adf::to_markdown(&c["body"]).0,
                "createdAt": time(&c["created"]), "updatedAt": time(&c["updated"]),
            }))
            .collect();
        issue["events"] = json!(events);
        Ok(issue)
    }

    async fn issue_meta(&self, cx: &Cx) -> R {
        let query = [("maxResults", "1000".to_string())];
        let (labels, people) = tokio::join!(cx.api.get("/label", &query), self.people(cx));
        Ok(json!({
            "labels": list(&labels?["values"]).filter_map(Value::as_str).map(|l| label(l, "", "")).collect::<Vec<_>>(),
            "assignableUsers": people.unwrap_or_default().iter().map(user).collect::<Vec<_>>(),
        }))
    }

    async fn issue_create(&self, cx: &Cx, title: &str, body: &str, labels: &[String]) -> R<String> {
        let types = cx.api.get(&format!("/issue/createmeta/{}/issuetypes", seg(key(cx))), &[("maxResults", "100".into())]).await?;
        let usable: Vec<&Value> = list(types.get("issueTypes").unwrap_or(&types["values"])).filter(|t| t["subtask"] != true).collect();
        let kind = ["Task", "Story", "Bug"]
            .iter()
            .find_map(|name| usable.iter().find(|t| t["name"] == *name))
            .or(usable.iter().find(|t| t["hierarchyLevel"].as_i64().is_none_or(|level| level == 0)))
            .ok_or("This project has no type of issue you can create.")?;
        let mut fields = json!({ "project": { "key": key(cx) }, "issuetype": { "id": kind["id"] }, "summary": title });
        if !body.trim().is_empty() {
            fields["description"] = adf::from_markdown(body);
        }
        if !labels.is_empty() {
            fields["labels"] = json!(labels);
        }
        let made = cx.api.post("/issue", json!({ "fields": fields })).await?;
        Ok(format!("{}/browse/{}", cx.place.web, text(&made, "/key")))
    }

    async fn issue_edit(&self, cx: &Cx, number: u64, title: &str, body: &str) -> R<()> {
        let item = cx.api.get(&path(cx, number), &[("fields", "description".into())]).await?;
        let (now, whole) = adf::to_markdown(&item["fields"]["description"]);
        let mut fields = json!({ "summary": title });
        if now != body.trim() {
            if !whole {
                return Err("This description has files, tables or mentions that would be lost. Edit it in Jira.".into());
            }
            fields["description"] = if body.trim().is_empty() { Value::Null } else { adf::from_markdown(body) };
        }
        cx.api.put(&path(cx, number), json!({ "fields": fields })).await.map(drop)
    }

    async fn issue_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        let id = match state.strip_prefix("status:") {
            Some(id) => id.to_string(),
            None => self
                .transitions(cx, number)
                .await?
                .iter()
                .find(|t| category(t) == state)
                .map(|t| text(t, "/id").to_string())
                .ok_or("This project's workflow does not allow that step from here.")?,
        };
        cx.api.post(&format!("{}/transitions", path(cx, number)), json!({ "transition": { "id": id } })).await.map(drop)
    }

    async fn issue_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        cx.api.post(&format!("{}/comment", path(cx, number)), json!({ "body": adf::from_markdown(body) })).await.map(drop)
    }

    async fn issue_labels(&self, cx: &Cx, number: u64, add: &[String], remove: &[String]) -> R<()> {
        if add.iter().any(|l| l.contains(char::is_whitespace)) {
            return Err("A Jira label cannot contain spaces.".into());
        }
        let changes: Vec<Value> = add.iter().map(|l| json!({ "add": l })).chain(remove.iter().map(|l| json!({ "remove": l }))).collect();
        cx.api.put(&path(cx, number), json!({ "update": { "labels": changes } })).await.map(drop)
    }

    async fn issue_assignees(&self, cx: &Cx, number: u64, add: &[String], _: &[String]) -> R<()> {
        let account = match add.last() {
            Some(name) => {
                let people = self.people(cx).await?;
                let found = people.iter().find(|p| p["displayName"] == name.as_str());
                found.ok_or("Choose a member of this project.")?["accountId"].clone()
            }
            None => Value::Null,
        };
        cx.api.put(&format!("{}/assignee", path(cx, number)), json!({ "accountId": account })).await.map(drop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_written_the_common_way() {
        assert_eq!(time(&json!("2026-01-02T03:04:05.000+0200")), "2026-01-02T01:04:05Z");
        assert_eq!(time(&Value::Null), Value::Null);
        assert_eq!(quoted("a\" OR project = \"B"), "\"a\\\" OR project = \\\"B\"");
    }
}
