//! Linear. A team is one source of issues; its key makes the issue names.
use super::*;

pub(super) struct Linear;

const ROW: &str = "id identifier number title url createdAt updatedAt completedAt canceledAt
  state { id name type } creator { displayName avatarUrl } assignee { id displayName avatarUrl }
  labels(first: 20) { nodes { id name color description } }";

fn team(cx: &Cx) -> &str {
    cx.binding.as_ref().map_or("", |b| b.scope.as_str())
}

fn user(value: &Value) -> Value {
    person(text(value, "/displayName"), text(value, "/avatarUrl"))
}

fn closed(kind: &str) -> bool {
    matches!(kind, "completed" | "canceled" | "duplicate")
}

fn labels(value: &Value) -> Vec<Value> {
    list(value).map(|l| label(text(l, "/name"), text(l, "/color"), text(l, "/description"))).collect()
}

fn row(item: &Value) -> Value {
    let kind = text(item, "/state/type");
    let assignee = user(&item["assignee"]);
    json!({
        "id": item["id"], "key": item["identifier"], "number": item["number"], "title": item["title"],
        "state": if closed(kind) { "CLOSED" } else { "OPEN" }, "status": item.pointer("/state/name"),
        "stateReason": matches!(kind, "canceled" | "duplicate").then_some("NOT_PLANNED"), "url": item["url"],
        "createdAt": item["createdAt"], "updatedAt": item["updatedAt"],
        "closedAt": item["completedAt"].as_str().or(item["canceledAt"].as_str()), "author": user(&item["creator"]),
        "assignees": if assignee.is_null() { vec![] } else { vec![assignee] }, "labels": labels(&item["labels"]["nodes"]),
    })
}

impl Linear {
    async fn ask(&self, cx: &Cx, query: &str, variables: Value) -> R {
        let reply = cx.api.post("/graphql", json!({ "query": query, "variables": variables })).await?;
        if let Some(error) = list(&reply["errors"]).next() {
            let why = error.pointer("/extensions/userPresentableMessage").and_then(Value::as_str).unwrap_or(text(error, "/message"));
            let signed_out = text(error, "/extensions/code") == "AUTHENTICATION_ERROR" || text(error, "/extensions/type") == "authentication error";
            return Err(if signed_out { "Linear did not accept the saved sign-in.".into() } else { format!("Linear: {why}") });
        }
        Ok(reply["data"].clone())
    }

    /// Reads the issue by its name, such as `ENG-12`, and answers with its own ID.
    async fn read(&self, cx: &Cx, number: u64, fields: &str) -> R {
        let key = cx.binding.as_ref().map_or("", |b| b.key.as_str());
        let query = format!("query($id: String!) {{ issue(id: $id) {{ id {fields} }} }}");
        let found = self.ask(cx, &query, json!({ "id": format!("{key}-{number}") })).await?;
        if found["issue"].is_null() { Err("Linear could not find this issue.".into()) } else { Ok(found["issue"].clone()) }
    }

    async fn update(&self, cx: &Cx, number: u64, input: Value) -> R<()> {
        let id = self.read(cx, number, "").await?["id"].clone();
        let query = "mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }";
        let done = self.ask(cx, query, json!({ "id": id, "input": input })).await?;
        if done.pointer("/issueUpdate/success") == Some(&json!(true)) { Ok(()) } else { Err("Linear did not make this change.".into()) }
    }

    async fn team(&self, cx: &Cx) -> R {
        let query = "query($id: String!) { team(id: $id) {
          states(first: 50) { nodes { id name type position } }
          labels(first: 200) { nodes { id name color description isGroup } }
          members(first: 200) { nodes { id displayName avatarUrl active } } } }";
        Ok(self.ask(cx, query, json!({ "id": team(cx) })).await?["team"].clone())
    }

    async fn label_ids(&self, cx: &Cx, names: &[String]) -> R<Vec<Value>> {
        if names.is_empty() {
            return Ok(vec![]);
        }
        let team = self.team(cx).await?;
        names
            .iter()
            .map(|name| {
                let found = list(&team["labels"]["nodes"]).find(|l| l["name"] == name.as_str());
                found.map(|l| l["id"].clone()).ok_or_else(|| format!("There is no label named {name}."))
            })
            .collect()
    }
}

#[async_trait]
impl Forge for Linear {
    async fn viewer(&self, cx: &Cx) -> R<(String, String)> {
        let found = self.ask(cx, "{ viewer { email displayName } organization { name } }", json!({})).await?;
        Ok((text(&found, "/viewer/email").into(), format!("{} · {}", text(&found, "/viewer/displayName"), text(&found, "/organization/name"))))
    }

    async fn scopes(&self, cx: &Cx) -> R<Vec<(String, String, String, String)>> {
        let found = self.ask(cx, "{ organization { urlKey } teams(first: 200) { nodes { id key name } } }", json!({})).await?;
        let space = text(&found, "/organization/urlKey");
        Ok(list(&found["teams"]["nodes"])
            .map(|t| {
                let key = text(t, "/key").to_string();
                let url = format!("https://linear.app/{space}/team/{key}");
                (text(t, "/id").to_string(), key, text(t, "/name").to_string(), url)
            })
            .collect())
    }

    async fn issues(&self, cx: &Cx, filter: &Filter) -> R {
        let done = json!(["completed", "canceled", "duplicate"]);
        let mut wanted = json!({ "team": { "id": { "eq": team(cx) } } });
        match filter.state {
            "open" => wanted["state"] = json!({ "type": { "nin": done } }),
            "closed" => wanted["state"] = json!({ "type": { "in": done } }),
            _ => {}
        }
        if let Some(words) = &filter.search {
            let number = words.rsplit('-').next().and_then(|n| n.parse::<u64>().ok());
            let mut any = vec![
                json!({ "title": { "containsIgnoreCase": words } }),
                json!({ "description": { "containsIgnoreCase": words } }),
            ];
            any.extend(number.map(|n| json!({ "number": { "eq": n } })));
            wanted["or"] = json!(any);
        }
        if let Some(name) = &filter.label {
            wanted["labels"] = json!({ "some": { "name": { "eqIgnoreCase": name } } });
        }
        // Linear only sorts from new to old, so the oldest are read from the end.
        let (page, cursor) = if filter.sort == Sort::Oldest { ("last: 50, before: $at", "startCursor") } else { ("first: 50, after: $at", "endCursor") };
        let query = format!(
            "query($filter: IssueFilter, $at: String, $order: PaginationOrderBy) {{
              issues(filter: $filter, {page}, orderBy: $order) {{
                nodes {{ {ROW} }} pageInfo {{ hasNextPage hasPreviousPage endCursor startCursor }} }} }}"
        );
        let order = if filter.sort == Sort::Updated { "updatedAt" } else { "createdAt" };
        let found = self.ask(cx, &query, json!({ "filter": wanted, "at": filter.after, "order": order })).await?["issues"].clone();
        let mut rows: Vec<Value> = list(&found["nodes"]).map(row).collect();
        let mut more = "hasNextPage";
        if filter.sort == Sort::Oldest {
            rows.reverse();
            more = "hasPreviousPage";
        }
        let next = (found["pageInfo"][more] == true).then(|| text(&found["pageInfo"], &format!("/{cursor}")).to_string());
        Ok(cx.page("issues", rows, next, json!({})))
    }

    async fn issue(&self, cx: &Cx, number: u64) -> R {
        let fields = format!(
            "{ROW} description comments(first: 100) {{ nodes {{ id body createdAt updatedAt url user {{ displayName avatarUrl }} botActor {{ name }} }} }}
            history(first: 50) {{ nodes {{ createdAt actor {{ displayName avatarUrl }} toTitle
              toState {{ name }} fromAssignee {{ displayName }} toAssignee {{ displayName }}
              addedLabels {{ name color }} removedLabels {{ name color }} }} }}"
        );
        let (item, team) = tokio::join!(self.read(cx, number, &fields), self.team(cx));
        let (item, team) = (item?, team?);
        let mut events = Vec::new();
        for change in list(&item["history"]["nodes"]) {
            let mut push = |kind: &str, key: &str, value: Value| {
                let mut entry = event(kind, user(&change["actor"]), change["createdAt"].clone());
                entry[key] = value;
                events.push(entry);
            };
            if change["toState"].is_object() {
                push("status", "text", change["toState"]["name"].clone());
            }
            if change["toTitle"].is_string() {
                push("renamed", "currentTitle", change["toTitle"].clone());
            }
            if change["toAssignee"].is_object() {
                push("assigned", "assignee", user(&change["toAssignee"]));
            } else if change["fromAssignee"].is_object() {
                push("unassigned", "assignee", user(&change["fromAssignee"]));
            }
            for (kind, field) in [("labeled", "addedLabels"), ("unlabeled", "removedLabels")] {
                for label in labels(&change[field]) {
                    push(kind, "label", label);
                }
            }
        }
        let mut states: Vec<&Value> = list(&team["states"]["nodes"]).collect();
        let rank = |s: &Value| {
            let order = ["triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate"];
            order.iter().position(|kind| s["type"] == *kind).unwrap_or(9)
        };
        states.sort_by(|a, b| {
            let at = |s: &Value| s["position"].as_f64().unwrap_or(0.0);
            rank(a).cmp(&rank(b)).then(at(a).total_cmp(&at(b)))
        });
        let mut comments: Vec<Value> = list(&item["comments"]["nodes"])
            .map(|c| json!({
                "id": c["id"], "body": c["body"], "createdAt": c["createdAt"], "updatedAt": c["updatedAt"], "url": c["url"],
                "author": if c["user"].is_object() { user(&c["user"]) } else { person(text(c, "/botActor/name"), "") },
            }))
            .collect();
        comments.sort_by(|a, b| text(a, "/createdAt").cmp(text(b, "/createdAt")));
        let mut issue = row(&item);
        issue["body"] = json!(text(&item, "/description"));
        issue["commentsCount"] = json!(comments.len());
        issue["comments"] = json!(comments);
        issue["events"] = json!(events);
        issue["statuses"] = states
            .iter()
            .map(|s| json!({ "id": s["id"], "name": s["name"], "category": if closed(text(s, "/type")) { "closed" } else { "open" } }))
            .collect();
        Ok(issue)
    }

    async fn issue_meta(&self, cx: &Cx) -> R {
        let team = self.team(cx).await?;
        // A group holds labels but cannot be put on an issue itself.
        let own: Vec<Value> = list(&team["labels"]["nodes"]).filter(|l| l["isGroup"] != true).cloned().collect();
        Ok(json!({
            "labels": labels(&json!(own)),
            "assignableUsers": list(&team["members"]["nodes"]).filter(|m| m["active"] != false).map(user).collect::<Vec<_>>(),
        }))
    }

    async fn issue_create(&self, cx: &Cx, title: &str, body: &str, labels: &[String]) -> R<String> {
        let input = json!({ "teamId": team(cx), "title": title, "description": body, "labelIds": self.label_ids(cx, labels).await? });
        let query = "mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { url } } }";
        let made = self.ask(cx, query, json!({ "input": input })).await?;
        Ok(text(&made, "/issueCreate/issue/url").into())
    }

    async fn issue_edit(&self, cx: &Cx, number: u64, title: &str, body: &str) -> R<()> {
        self.update(cx, number, json!({ "title": title, "description": body })).await
    }

    async fn issue_state(&self, cx: &Cx, number: u64, state: &str) -> R<()> {
        let id = match state.strip_prefix("status:") {
            Some(id) => json!(id),
            None => {
                let kinds: &[&str] = match state {
                    "closed" => &["completed"],
                    "not_planned" => &["canceled"],
                    _ => &["unstarted", "backlog", "triage"],
                };
                let team = self.team(cx).await?;
                let found = kinds.iter().find_map(|kind| {
                    list(&team["states"]["nodes"])
                        .filter(|s| s["type"] == *kind)
                        .min_by(|a, b| a["position"].as_f64().unwrap_or(0.0).total_cmp(&b["position"].as_f64().unwrap_or(0.0)))
                });
                found.ok_or("This team has no such state.")?["id"].clone()
            }
        };
        self.update(cx, number, json!({ "stateId": id })).await
    }

    async fn issue_comment(&self, cx: &Cx, number: u64, body: &str) -> R<()> {
        let id = self.read(cx, number, "").await?["id"].clone();
        let query = "mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }";
        self.ask(cx, query, json!({ "input": { "issueId": id, "body": body } })).await.map(drop)
    }

    async fn issue_labels(&self, cx: &Cx, number: u64, add: &[String], remove: &[String]) -> R<()> {
        let input = json!({ "addedLabelIds": self.label_ids(cx, add).await?, "removedLabelIds": self.label_ids(cx, remove).await? });
        self.update(cx, number, input).await
    }

    async fn issue_assignees(&self, cx: &Cx, number: u64, add: &[String], _: &[String]) -> R<()> {
        let id = match add.last() {
            Some(name) => {
                let team = self.team(cx).await?;
                let found = list(&team["members"]["nodes"]).find(|m| m["displayName"] == name.as_str());
                found.ok_or("Choose a member of this team.")?["id"].clone()
            }
            None => Value::Null,
        };
        self.update(cx, number, json!({ "assigneeId": id })).await
    }
}
