//! SCIM 2.0 provisioning (RFC 7643, RFC 7644) for users and groups.
//!
//! Supported filters are `userName eq`, `externalId eq` and `displayName eq`,
//! which is what identity providers send to find an existing record.

use crate::app::App;
use crate::audit::{self, Actor};
use crate::db::{self, Tx};
use crate::error::{Error, Result};
use crate::principal::api_token;
use axum::extract::{FromRequest, FromRequestParts, Path, Query, Request, State};
use axum::http::{header, request::Parts, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use lmcode_enterprise_core::audit::{AuditEvent, Category};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

const USER: &str = "urn:ietf:params:scim:schemas:core:2.0:User";
const GROUP: &str = "urn:ietf:params:scim:schemas:core:2.0:Group";

struct ScimError(Error);
impl From<Error> for ScimError {
    fn from(error: Error) -> Self {
        Self(error)
    }
}
impl From<sqlx::Error> for ScimError {
    fn from(error: sqlx::Error) -> Self {
        Self(error.into())
    }
}
impl IntoResponse for ScimError {
    fn into_response(self) -> Response {
        if let Error::Internal(detail) = &self.0 {
            tracing::error!(detail, "SCIM request failed");
        }
        let (status, _, message) = self.0.parts();
        let mut body = json!({"schemas": ["urn:ietf:params:scim:api:messages:2.0:Error"], "status": status.as_u16().to_string(), "detail": message});
        if status == StatusCode::CONFLICT {
            body["scimType"] = json!("uniqueness");
        }
        scim(status, body)
    }
}
type Answer = std::result::Result<Response, ScimError>;

fn scim(status: StatusCode, body: Value) -> Response {
    (status, [(header::CONTENT_TYPE, "application/scim+json")], body.to_string()).into_response()
}

struct Caller(Uuid);
impl FromRequestParts<App> for Caller {
    type Rejection = ScimError;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> std::result::Result<Self, ScimError> {
        let (org, token) = api_token(app, parts, "scim").await?;
        app.limits.check(&format!("scim:{token}"), 1200, 60)?;
        Ok(Self(org))
    }
}

/// Identity providers send `application/scim+json`, which `Json` refuses.
struct Input(Value);
impl FromRequest<App> for Input {
    type Rejection = ScimError;
    async fn from_request(request: Request, _: &App) -> std::result::Result<Self, ScimError> {
        let bytes = axum::body::to_bytes(request.into_body(), 4 * 1024 * 1024).await.map_err(|_| Error::TooLarge)?;
        Ok(Self(serde_json::from_slice(&bytes).map_err(|_| Error::bad("The body is not valid JSON."))?))
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Page {
    filter: Option<String>,
    start_index: Option<i64>,
    count: Option<i64>,
}

/// `attribute eq "value"`.
fn parse_filter(filter: &str) -> Result<(String, String)> {
    let unsupported = || Error::bad("Only filters of the form attribute eq \"value\" are supported.");
    let (attribute, rest) = filter.trim().split_once(' ').ok_or_else(unsupported)?;
    let (operator, value) = rest.trim().split_once(' ').ok_or_else(unsupported)?;
    let value: String = serde_json::from_str(value.trim()).map_err(|_| unsupported())?;
    if !operator.eq_ignore_ascii_case("eq") {
        return Err(unsupported());
    }
    Ok((attribute.to_ascii_lowercase(), value))
}

fn truthy(value: &Value) -> Option<bool> {
    // Entra ID sends booleans as strings.
    value.as_bool().or_else(|| match value.as_str()?.to_ascii_lowercase().as_str() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    })
}

async fn log(tx: &mut Tx, org: Uuid, action: &str, target: String) -> Result<()> {
    audit::append(tx, org, "server", Actor::default(), AuditEvent::new(Category::Membership, action).target(target).with("method", "scim")).await.map(drop)
}

type UserRow = (Uuid, String, String, String, Option<String>);

fn user_json(app: &App, (id, email, name, status, external): UserRow) -> Value {
    json!({
        "schemas": [USER], "id": id, "externalId": external, "userName": email, "displayName": name, "name": {"formatted": name},
        "active": status != "deactivated", "emails": [{"value": email, "primary": true}],
        "meta": {"resourceType": "User", "location": app.url(&format!("/scim/v2/Users/{id}"))},
    })
}

async fn user_row(tx: &mut Tx, org: Uuid, id: Uuid) -> Result<UserRow> {
    Ok(sqlx::query_as("SELECT id, email, name, status, external_id FROM users WHERE org_id = $1 AND id = $2").bind(org).bind(id).fetch_one(&mut **tx).await?)
}

async fn list_users(State(app): State<App>, Caller(org): Caller, Query(page): Query<Page>) -> Answer {
    let (start, count) = (page.start_index.unwrap_or(1).max(1), page.count.unwrap_or(100).clamp(0, 200));
    let (mut email, mut external) = (None, None);
    if let Some(filter) = &page.filter {
        match parse_filter(filter)? {
            (attribute, value) if attribute == "username" || attribute == "emails.value" => email = Some(value.trim().to_lowercase()),
            (attribute, value) if attribute == "externalid" => external = Some(value),
            _ => return Err(Error::bad("Filter by userName or externalId.").into()),
        }
    }
    let mut tx = db::tenant(&app.pool, org).await?;
    let condition = "org_id = $1 AND ($2::text IS NULL OR email = $2) AND ($3::text IS NULL OR external_id = $3)";
    let total: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM users WHERE {condition}"))).bind(org).bind(&email).bind(&external).fetch_one(&mut *tx).await?;
    let rows: Vec<UserRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!("SELECT id, email, name, status, external_id FROM users WHERE {condition} ORDER BY created_at, id LIMIT $4 OFFSET $5"))).bind(org).bind(&email).bind(&external).bind(count).bind(start - 1).fetch_all(&mut *tx).await?;
    let items: Vec<Value> = rows.into_iter().map(|row| user_json(&app, row)).collect();
    Ok(scim(StatusCode::OK, list_json(total, start, items)))
}

fn list_json(total: i64, start: i64, items: Vec<Value>) -> Value {
    json!({"schemas": ["urn:ietf:params:scim:api:messages:2.0:ListResponse"], "totalResults": total, "startIndex": start, "itemsPerPage": items.len(), "Resources": items})
}

fn user_name(body: &Value) -> String {
    let text = |value: &Value| value.as_str().map(str::trim).filter(|text| !text.is_empty()).map(str::to_string);
    text(&body["displayName"])
        .or_else(|| text(&body["name"]["formatted"]))
        .or_else(|| Some(format!("{} {}", text(&body["name"]["givenName"])?, text(&body["name"]["familyName"])?)))
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect()
}

async fn create_user(State(app): State<App>, Caller(org): Caller, Input(body): Input) -> Answer {
    let email = crate::members::email(body["userName"].as_str().unwrap_or_default())?;
    let external = body["externalId"].as_str().map(str::to_string);
    let mut tx = db::tenant(&app.pool, org).await?;
    let existing: Option<(Uuid, String)> = sqlx::query_as("SELECT id, source FROM users WHERE org_id = $1 AND email = $2").bind(org).bind(&email).fetch_optional(&mut *tx).await?;
    let id = match existing {
        Some((_, source)) if source == "scim" => return Err(Error::conflict("A user with this userName already exists.").into()),
        // Take over an account that was created by hand.
        Some((id, _)) => {
            sqlx::query("UPDATE users SET source = 'scim', external_id = $3 WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(&external).execute(&mut *tx).await?;
            id
        }
        None => {
            let id = Uuid::new_v4();
            sqlx::query("INSERT INTO users (id, org_id, email, name, source, external_id) VALUES ($1,$2,$3,$4,'scim',$5)").bind(id).bind(org).bind(&email).bind(user_name(&body)).bind(&external).execute(&mut *tx).await?;
            crate::members::grant(&mut tx, org, id, "member", None).await?;
            id
        }
    };
    if truthy(&body["active"]) == Some(false) {
        crate::members::deactivate(&mut tx, org, id).await?;
    }
    log(&mut tx, org, "member.provisioned", format!("user:{id}")).await?;
    let row = user_row(&mut tx, org, id).await?;
    tx.commit().await?;
    Ok(scim(StatusCode::CREATED, user_json(&app, row)))
}

async fn get_user(State(app): State<App>, Caller(org): Caller, Path(id): Path<Uuid>) -> Answer {
    let mut tx = db::tenant(&app.pool, org).await?;
    let row = user_row(&mut tx, org, id).await?;
    Ok(scim(StatusCode::OK, user_json(&app, row)))
}

#[derive(Default)]
struct UserChange {
    email: Option<String>,
    name: Option<String>,
    external: Option<String>,
    active: Option<bool>,
}

async fn apply_user(app: &App, org: Uuid, id: Uuid, change: UserChange) -> Answer {
    let mut tx = db::tenant(&app.pool, org).await?;
    let before = user_row(&mut tx, org, id).await?;
    let email = change.email.map(|email| crate::members::email(&email)).transpose()?;
    sqlx::query("UPDATE users SET email = COALESCE($3, email), name = COALESCE($4, name), external_id = COALESCE($5, external_id), source = 'scim' WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(email).bind(change.name).bind(change.external).execute(&mut *tx).await?;
    match change.active {
        Some(false) if before.3 != "deactivated" => {
            crate::members::deactivate(&mut tx, org, id).await?;
            log(&mut tx, org, "member.deactivate", format!("user:{id}")).await?;
        }
        Some(true) if before.3 == "deactivated" => {
            sqlx::query("UPDATE users SET status = 'active', deactivated_at = NULL WHERE org_id = $1 AND id = $2").bind(org).bind(id).execute(&mut *tx).await?;
            log(&mut tx, org, "member.reactivate", format!("user:{id}")).await?;
        }
        _ => {}
    }
    let row = user_row(&mut tx, org, id).await?;
    tx.commit().await?;
    Ok(scim(StatusCode::OK, user_json(app, row)))
}

async fn replace_user(State(app): State<App>, Caller(org): Caller, Path(id): Path<Uuid>, Input(body): Input) -> Answer {
    let change = UserChange { email: body["userName"].as_str().map(str::to_string), name: Some(user_name(&body)).filter(|name| !name.is_empty()), external: body["externalId"].as_str().map(str::to_string), active: Some(truthy(&body["active"]).unwrap_or(true)) };
    apply_user(&app, org, id, change).await
}

fn operations(body: &Value) -> Result<Vec<(String, String, Value)>> {
    body["Operations"]
        .as_array()
        .ok_or(Error::bad("Operations are required."))?
        .iter()
        .map(|item| Ok((item["op"].as_str().unwrap_or_default().to_ascii_lowercase(), item["path"].as_str().unwrap_or_default().to_string(), item["value"].clone())))
        .collect()
}

async fn patch_user(State(app): State<App>, Caller(org): Caller, Path(id): Path<Uuid>, Input(body): Input) -> Answer {
    let mut change = UserChange::default();
    let mut set = |path: &str, value: &Value| match path.to_ascii_lowercase().as_str() {
        "active" => change.active = truthy(value).or(change.active),
        "username" => change.email = value.as_str().map(str::to_string),
        "displayname" | "name.formatted" => change.name = value.as_str().map(|name| name.chars().take(120).collect()),
        "externalid" => change.external = value.as_str().map(str::to_string),
        // Attributes LM Code does not store.
        _ => {}
    };
    for (operation, path, value) in operations(&body)? {
        match (operation.as_str(), path.is_empty()) {
            ("add" | "replace", true) => value.as_object().into_iter().flatten().for_each(|(key, value)| set(key, value)),
            ("add" | "replace", false) => set(&path, &value),
            ("remove", _) => {}
            _ => return Err(Error::bad("Unknown operation.").into()),
        }
    }
    apply_user(&app, org, id, change).await
}

/// Deleting deactivates. Erasing a person's data is a separate, delayed step.
async fn delete_user(State(app): State<App>, Caller(org): Caller, Path(id): Path<Uuid>) -> Answer {
    let mut tx = db::tenant(&app.pool, org).await?;
    user_row(&mut tx, org, id).await?;
    crate::members::deactivate(&mut tx, org, id).await?;
    log(&mut tx, org, "member.deactivate", format!("user:{id}")).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn group_json(app: &App, tx: &mut Tx, org: Uuid, id: Uuid) -> Result<Value> {
    let (name, external): (String, Option<String>) = sqlx::query_as("SELECT name, external_id FROM teams WHERE org_id = $1 AND id = $2").bind(org).bind(id).fetch_one(&mut **tx).await?;
    let members: Vec<(Uuid, String)> = sqlx::query_as("SELECT u.id, u.email FROM team_members m JOIN users u ON u.org_id = m.org_id AND u.id = m.user_id WHERE m.org_id = $1 AND m.team_id = $2 ORDER BY u.email").bind(org).bind(id).fetch_all(&mut **tx).await?;
    Ok(json!({
        "schemas": [GROUP], "id": id, "externalId": external, "displayName": name,
        "members": members.into_iter().map(|(id, email)| json!({"value": id, "display": email})).collect::<Vec<_>>(),
        "meta": {"resourceType": "Group", "location": app.url(&format!("/scim/v2/Groups/{id}"))},
    }))
}

async fn list_groups(State(app): State<App>, Caller(org): Caller, Query(page): Query<Page>) -> Answer {
    let (start, count) = (page.start_index.unwrap_or(1).max(1), page.count.unwrap_or(100).clamp(0, 200));
    let (mut name, mut external) = (None, None);
    if let Some(filter) = &page.filter {
        match parse_filter(filter)? {
            (attribute, value) if attribute == "displayname" => name = Some(value),
            (attribute, value) if attribute == "externalid" => external = Some(value),
            _ => return Err(Error::bad("Filter by displayName or externalId.").into()),
        }
    }
    let mut tx = db::tenant(&app.pool, org).await?;
    let ids: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM teams WHERE org_id = $1 AND source = 'scim' AND ($2::text IS NULL OR name = $2) AND ($3::text IS NULL OR external_id = $3) ORDER BY created_at, id").bind(org).bind(name).bind(external).fetch_all(&mut *tx).await?;
    let mut items = Vec::new();
    for id in ids.iter().skip(start as usize - 1).take(count as usize) {
        items.push(group_json(&app, &mut tx, org, *id).await?);
    }
    Ok(scim(StatusCode::OK, list_json(ids.len() as i64, start, items)))
}

fn member_ids(value: &Value) -> Vec<Uuid> {
    let read = |item: &Value| item["value"].as_str().or(item.as_str()).and_then(|id| id.parse().ok());
    match value {
        Value::Array(items) => items.iter().filter_map(read).collect(),
        other => read(other).into_iter().collect(),
    }
}

async fn set_members(tx: &mut Tx, org: Uuid, team: Uuid, users: &[Uuid], add: bool) -> Result<()> {
    if add {
        sqlx::query("INSERT INTO team_members (org_id, team_id, user_id) SELECT $1, $2, id FROM users WHERE org_id = $1 AND id = ANY ($3) ON CONFLICT DO NOTHING").bind(org).bind(team).bind(users).execute(&mut **tx).await?;
    } else {
        sqlx::query("DELETE FROM team_members WHERE org_id = $1 AND team_id = $2 AND user_id = ANY ($3)").bind(org).bind(team).bind(users).execute(&mut **tx).await?;
    }
    Ok(())
}

/// Only groups that came from the identity provider can be changed here.
async fn own_group(tx: &mut Tx, org: Uuid, id: Uuid) -> Result<()> {
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM teams WHERE org_id = $1 AND id = $2 AND source = 'scim' FOR UPDATE").bind(org).bind(id).fetch_one(&mut **tx).await?;
    Ok(())
}

async fn finish_group(app: &App, mut tx: Tx, org: Uuid, id: Uuid, action: &str, status: StatusCode) -> Answer {
    crate::organization::bump_revision(&mut tx, org).await?;
    log(&mut tx, org, action, format!("team:{id}")).await?;
    let body = group_json(app, &mut tx, org, id).await?;
    tx.commit().await?;
    Ok(scim(status, body))
}

async fn create_group(State(app): State<App>, Caller(org): Caller, Input(body): Input) -> Answer {
    let name = crate::app::name(body["displayName"].as_str().unwrap_or_default(), 120)?;
    let id = Uuid::new_v4();
    let mut tx = db::tenant(&app.pool, org).await?;
    sqlx::query("INSERT INTO teams (id, org_id, name, source, external_id) VALUES ($1,$2,$3,'scim',$4)").bind(id).bind(org).bind(name).bind(body["externalId"].as_str()).execute(&mut *tx).await?;
    set_members(&mut tx, org, id, &member_ids(&body["members"]), true).await?;
    finish_group(&app, tx, org, id, "team.create", StatusCode::CREATED).await
}

async fn get_group(State(app): State<App>, Caller(org): Caller, Path(id): Path<Uuid>) -> Answer {
    let mut tx = db::tenant(&app.pool, org).await?;
    Ok(scim(StatusCode::OK, group_json(&app, &mut tx, org, id).await?))
}

async fn replace_group(State(app): State<App>, Caller(org): Caller, Path(id): Path<Uuid>, Input(body): Input) -> Answer {
    let mut tx = db::tenant(&app.pool, org).await?;
    own_group(&mut tx, org, id).await?;
    sqlx::query("UPDATE teams SET name = $3, external_id = COALESCE($4, external_id) WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(crate::app::name(body["displayName"].as_str().unwrap_or_default(), 120)?).bind(body["externalId"].as_str()).execute(&mut *tx).await?;
    let members = member_ids(&body["members"]);
    sqlx::query("DELETE FROM team_members WHERE org_id = $1 AND team_id = $2 AND NOT (user_id = ANY ($3))").bind(org).bind(id).bind(&members).execute(&mut *tx).await?;
    set_members(&mut tx, org, id, &members, true).await?;
    finish_group(&app, tx, org, id, "team.update", StatusCode::OK).await
}

async fn patch_group(State(app): State<App>, Caller(org): Caller, Path(id): Path<Uuid>, Input(body): Input) -> Answer {
    let mut tx = db::tenant(&app.pool, org).await?;
    own_group(&mut tx, org, id).await?;
    for (operation, path, value) in operations(&body)? {
        let lower = path.to_ascii_lowercase();
        // `members[value eq "id"]` names one member in the path.
        let named: Option<Uuid> = lower.strip_prefix("members[").and_then(|rest| parse_filter(rest.trim_end_matches(']')).ok()).and_then(|(_, id)| id.parse().ok());
        let (name, members) = if path.is_empty() { (value["displayName"].as_str(), value.get("members")) } else if lower == "displayname" { (value.as_str(), None) } else if lower == "members" { (None, Some(&value)) } else { (None, None) };
        if let Some(name) = name {
            sqlx::query("UPDATE teams SET name = $3 WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(crate::app::name(name, 120)?).execute(&mut *tx).await?;
        }
        match (operation.as_str(), members, named) {
            ("remove", _, Some(user)) => set_members(&mut tx, org, id, &[user], false).await?,
            ("remove", Some(Value::Null), None) => {
                sqlx::query("DELETE FROM team_members WHERE org_id = $1 AND team_id = $2").bind(org).bind(id).execute(&mut *tx).await?;
            }
            ("remove", Some(members), None) => set_members(&mut tx, org, id, &member_ids(members), false).await?,
            ("add", Some(members), _) => set_members(&mut tx, org, id, &member_ids(members), true).await?,
            ("replace", Some(members), _) => {
                sqlx::query("DELETE FROM team_members WHERE org_id = $1 AND team_id = $2").bind(org).bind(id).execute(&mut *tx).await?;
                set_members(&mut tx, org, id, &member_ids(members), true).await?;
            }
            ("add" | "replace" | "remove", None, None) => {}
            _ => return Err(Error::bad("Unknown operation.").into()),
        }
    }
    finish_group(&app, tx, org, id, "team.update", StatusCode::OK).await
}

async fn delete_group(State(app): State<App>, Caller(org): Caller, Path(id): Path<Uuid>) -> Answer {
    let mut tx = db::tenant(&app.pool, org).await?;
    own_group(&mut tx, org, id).await?;
    let used: i64 = sqlx::query_scalar("SELECT count(*) FROM policy_assignments WHERE org_id = $1 AND team_id = $2").bind(org).bind(id).fetch_one(&mut *tx).await?;
    if used > 0 {
        return Err(Error::conflict("A policy is assigned to this group. Remove the assignment in LM Code first.").into());
    }
    sqlx::query("DELETE FROM teams WHERE org_id = $1 AND id = $2").bind(org).bind(id).execute(&mut *tx).await?;
    crate::organization::bump_revision(&mut tx, org).await?;
    log(&mut tx, org, "team.delete", format!("team:{id}")).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn config(Caller(_): Caller) -> Response {
    let off = json!({"supported": false});
    scim(StatusCode::OK, json!({
        "schemas": ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"], "patch": {"supported": true}, "bulk": {"supported": false, "maxOperations": 0, "maxPayloadSize": 0},
        "filter": {"supported": true, "maxResults": 200}, "changePassword": off, "sort": off, "etag": off,
        "authenticationSchemes": [{"type": "oauthbearertoken", "name": "Bearer token", "description": "A token created in the administration console"}],
    }))
}

async fn resource_types(Caller(_): Caller) -> Response {
    let kind = |name: &str, schema: &str| json!({"schemas": ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"], "id": name, "name": name, "endpoint": format!("/{name}s"), "schema": schema});
    scim(StatusCode::OK, list_json(2, 1, vec![kind("User", USER), kind("Group", GROUP)]))
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/scim/v2/ServiceProviderConfig", get(config))
        .route("/scim/v2/ResourceTypes", get(resource_types))
        .route("/scim/v2/Users", get(list_users).post(create_user))
        .route("/scim/v2/Users/{id}", get(get_user).put(replace_user).patch(patch_user).delete(delete_user))
        .route("/scim/v2/Groups", get(list_groups).post(create_group))
        .route("/scim/v2/Groups/{id}", get(get_group).put(replace_group).patch(patch_group).delete(delete_group))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_and_booleans_from_common_providers_are_read() {
        assert_eq!(parse_filter("userName eq \"a@b.test\"").unwrap(), ("username".into(), "a@b.test".into()));
        assert!(parse_filter("userName co \"a\"").is_err() && parse_filter("userName eq a or 1=1").is_err());
        assert_eq!((truthy(&json!("False")), truthy(&json!(true)), truthy(&json!(1))), (Some(false), Some(true), None));
        let id = Uuid::new_v4();
        assert_eq!(member_ids(&json!([{"value": id.to_string()}, {"value": "not-a-uuid"}])), [id]);
    }
}
