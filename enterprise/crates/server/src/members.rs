//! Members, roles, sessions and devices.

use crate::app::{name, App, Body, Path, Q};
use crate::audit;
use crate::db::Tx;
use crate::error::{Error, Result};
use crate::permission::{builtin, Permission, BUILTIN};
use crate::principal::Principal;
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use lmcode_enterprise_core::audit::{AuditEvent, Category};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

pub fn email(value: &str) -> Result<String> {
    let value = value.trim().to_lowercase();
    let valid = value.len() <= 254
        && !value.chars().any(|c| c.is_whitespace() || c.is_control())
        && value.split_once('@').is_some_and(|(user, domain)| !user.is_empty() && domain.contains('.') && !domain.contains('@') && !domain.starts_with('.') && !domain.ends_with('.'));
    if valid { Ok(value) } else { Err(Error::bad("Enter a valid email address.")) }
}

/// Give a built-in, organization-wide role. The caller has checked authority.
pub async fn grant(tx: &mut Tx, org: Uuid, user: Uuid, role: &str, by: Option<Uuid>) -> Result<()> {
    let added = sqlx::query("INSERT INTO role_assignments (id, org_id, user_id, builtin, granted_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING").bind(Uuid::new_v4()).bind(org).bind(user).bind(role).bind(by).execute(&mut **tx).await?;
    if added.rows_affected() > 0 {
        sqlx::query("INSERT INTO role_history (org_id, user_id, role, scope, change, changed_by) VALUES ($1,$2,$3,'organization','granted',$4)").bind(org).bind(user).bind(role).bind(by).execute(&mut **tx).await?;
    }
    Ok(())
}

/// Stop every way this person can act, at once.
pub async fn deactivate(tx: &mut Tx, org: Uuid, user: Uuid) -> Result<()> {
    if is_last_owner(tx, org, user).await? {
        return Err(Error::conflict("This is the last owner. Add another owner first."));
    }
    sqlx::query("UPDATE users SET status = 'deactivated', deactivated_at = now() WHERE org_id = $1 AND id = $2").bind(org).bind(user).execute(&mut **tx).await?;
    sqlx::query("UPDATE sessions SET revoked_at = now() WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL").bind(org).bind(user).execute(&mut **tx).await?;
    sqlx::query("UPDATE api_tokens SET revoked_at = now() WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL").bind(org).bind(user).execute(&mut **tx).await?;
    sqlx::query("DELETE FROM setup_codes WHERE org_id = $1 AND user_id = $2 AND used_at IS NULL").bind(org).bind(user).execute(&mut **tx).await?;
    crate::organization::bump_revision(tx, org).await?;
    Ok(())
}

async fn is_last_owner(tx: &mut Tx, org: Uuid, user: Uuid) -> Result<bool> {
    // Lock the organization row, so two owners cannot remove each other.
    sqlx::query("SELECT 1 FROM organizations WHERE id = $1 FOR UPDATE").bind(org).execute(&mut **tx).await?;
    let owners: Vec<Uuid> = sqlx::query_scalar("SELECT a.user_id FROM role_assignments a JOIN users u ON u.org_id = a.org_id AND u.id = a.user_id WHERE a.org_id = $1 AND a.builtin = 'owner' AND a.scope = 'organization' AND u.status <> 'deactivated'").bind(org).fetch_all(&mut **tx).await?;
    Ok(owners == [user])
}

/// Only an owner can act on an owner.
async fn protect_owner(tx: &mut Tx, principal: &Principal, user: Uuid) -> Result<()> {
    let owner: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM role_assignments WHERE org_id = $1 AND user_id = $2 AND builtin = 'owner')").bind(principal.org).bind(user).fetch_one(&mut **tx).await?;
    if owner && !principal.is_owner() {
        return Err(Error::Forbidden("Only an owner can change another owner.".into()));
    }
    Ok(())
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Member {
    id: Uuid,
    email: String,
    name: String,
    status: String,
    source: String,
    created_at: DateTime<Utc>,
    last_seen_at: Option<DateTime<Utc>>,
    roles: Value,
    teams: Value,
    devices: i64,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct MemberFilter {
    search: Option<String>,
    status: Option<String>,
    team_id: Option<Uuid>,
    sort: Option<String>,
    offset: i64,
    limit: Option<i64>,
}

async fn list(State(app): State<App>, principal: Principal, Q(filter): Q<MemberFilter>) -> Result<Json<Value>> {
    principal.require(Permission::MembersRead)?;
    let order = match filter.sort.as_deref() {
        None | Some("email") => "u.email",
        Some("name") => "lower(u.name), u.email",
        Some("lastSeen") => "u.last_seen_at DESC NULLS LAST, u.email",
        Some("created") => "u.created_at DESC",
        Some(_) => return Err(Error::bad("Sort by email, name, lastSeen or created.")),
    };
    let like = filter.search.as_ref().map(|text| format!("%{}%", text.trim().replace(['%', '_', '\\'], "")));
    let mut tx = principal.tx(&app).await?;
    let condition = "u.org_id = $1 AND ($2::text IS NULL OR u.email ILIKE $2 OR u.name ILIKE $2) AND ($3::text IS NULL OR u.status = $3)
         AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM team_members m WHERE m.org_id = u.org_id AND m.user_id = u.id AND m.team_id = $4))";
    let sql = format!(
        "SELECT u.id, u.email, u.name, u.status, u.source, u.created_at, u.last_seen_at,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'role', COALESCE(a.builtin, r.id::text), 'name', COALESCE(r.name, a.builtin), 'scope', a.scope, 'scopeId', COALESCE(a.team_id, a.project_id)) ORDER BY a.granted_at)
                FROM role_assignments a LEFT JOIN roles r ON r.org_id = a.org_id AND r.id = a.role_id WHERE a.org_id = u.org_id AND a.user_id = u.id), '[]') AS roles,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) ORDER BY t.name) FROM team_members m JOIN teams t ON t.org_id = m.org_id AND t.id = m.team_id WHERE m.org_id = u.org_id AND m.user_id = u.id), '[]') AS teams,
            (SELECT count(*) FROM devices d WHERE d.org_id = u.org_id AND d.user_id = u.id AND d.revoked_at IS NULL) AS devices
         FROM users u WHERE {condition} ORDER BY {order} LIMIT $5 OFFSET $6"
    );
    let members: Vec<Member> = sqlx::query_as(sqlx::AssertSqlSafe(sql)).bind(principal.org).bind(&like).bind(&filter.status).bind(filter.team_id).bind(filter.limit.unwrap_or(50).clamp(1, 200)).bind(filter.offset.max(0)).fetch_all(&mut *tx).await?;
    let total: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM users u WHERE {condition}"))).bind(principal.org).bind(&like).bind(&filter.status).bind(filter.team_id).fetch_one(&mut *tx).await?;
    Ok(Json(json!({"items": members, "total": total})))
}

/// Everyone can look up colleagues to share with or mention, but only by name.
async fn directory(State(app): State<App>, principal: Principal, Q(filter): Q<MemberFilter>) -> Result<Json<Vec<Value>>> {
    principal.require(Permission::SharingRead)?;
    let like = format!("%{}%", filter.search.unwrap_or_default().trim().replace(['%', '_', '\\'], ""));
    let mut tx = principal.tx(&app).await?;
    let rows: Vec<(Uuid, String, String)> = sqlx::query_as("SELECT id, email, name FROM users WHERE org_id = $1 AND status = 'active' AND (email ILIKE $2 OR name ILIKE $2) ORDER BY email LIMIT 20").bind(principal.org).bind(like).fetch_all(&mut *tx).await?;
    Ok(Json(rows.into_iter().map(|(id, email, name)| json!({"id": id, "email": email, "name": name})).collect()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Invite {
    email: String,
    #[serde(default)]
    name: String,
    #[serde(default = "member_role")]
    role: String,
}
fn member_role() -> String {
    "member".into()
}

async fn invite(State(app): State<App>, principal: Principal, Body(body): Body<Invite>) -> Result<Json<Value>> {
    principal.require(Permission::MembersManage)?;
    let address = email(&body.email)?;
    let mut tx = principal.tx(&app).await?;
    check_grantable(&mut tx, &principal, &body.role).await?;
    let user = Uuid::new_v4();
    sqlx::query("INSERT INTO users (id, org_id, email, name, status) VALUES ($1,$2,$3,$4,'invited')").bind(user).bind(principal.org).bind(&address).bind(body.name.trim()).execute(&mut *tx).await?;
    assign(&mut tx, &principal, user, &AssignInput { role: body.role.clone(), team_id: None, project_id: None }).await?;
    let sso = crate::organization::settings(&mut tx, principal.org).await?.require_sso;
    let code = if sso { None } else { Some(crate::organization::setup_code(&mut tx, principal.org, user, "invite", Some(principal.user), 72).await?) };
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Membership, "member.invite").target(format!("user:{user}")).with("role", body.role)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": user, "inviteCode": code})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateMember {
    name: Option<String>,
    active: Option<bool>,
}

async fn update(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<UpdateMember>) -> Result<StatusCode> {
    principal.require(Permission::MembersManage)?;
    let mut tx = principal.tx(&app).await?;
    let source: String = sqlx::query_scalar("SELECT source FROM users WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    protect_owner(&mut tx, &principal, id).await?;
    if let Some(new_name) = &body.name {
        sqlx::query("UPDATE users SET name = $3 WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).bind(new_name.trim()).execute(&mut *tx).await?;
    }
    match body.active {
        Some(false) => {
            deactivate(&mut tx, principal.org, id).await?;
            audit::record(&mut tx, &principal, AuditEvent::new(Category::Membership, "member.deactivate").target(format!("user:{id}"))).await?;
        }
        Some(true) if source == "scim" => return Err(Error::conflict("Your identity provider manages this account. Reactivate it there.")),
        Some(true) => {
            sqlx::query("UPDATE users SET status = 'active', deactivated_at = NULL WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?;
            audit::record(&mut tx, &principal, AuditEvent::new(Category::Membership, "member.reactivate").target(format!("user:{id}"))).await?;
        }
        None => {}
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Roles -----------------------------------------------------------------

async fn roles(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    principal.require(Permission::RolesRead)?;
    let mut tx = principal.tx(&app).await?;
    let custom: Vec<(Uuid, String, String, Vec<String>, i64)> = sqlx::query_as("SELECT r.id, r.name, r.description, r.permissions, (SELECT count(*) FROM role_assignments a WHERE a.org_id = r.org_id AND a.role_id = r.id) FROM roles r WHERE r.org_id = $1 ORDER BY r.name").bind(principal.org).fetch_all(&mut *tx).await?;
    let counts: Vec<(String, i64)> = sqlx::query_as("SELECT builtin, count(*) FROM role_assignments WHERE org_id = $1 AND builtin IS NOT NULL GROUP BY builtin").bind(principal.org).fetch_all(&mut *tx).await?;
    let mut items: Vec<Value> = BUILTIN
        .iter()
        .map(|role| json!({"id": role.id, "name": role.name, "description": role.description, "builtin": true, "permissions": role.permissions.iter().map(|p| p.as_str()).collect::<Vec<_>>(), "assigned": counts.iter().find(|(id, _)| id == role.id).map_or(0, |(_, count)| *count)}))
        .collect();
    items.extend(custom.into_iter().map(|(id, name, description, permissions, assigned)| json!({"id": id, "name": name, "description": description, "builtin": false, "permissions": permissions, "assigned": assigned})));
    let permissions: Vec<Value> = Permission::ALL.iter().map(|p| json!({"id": p.as_str(), "label": p.label(), "scopable": crate::permission::scopable(*p)})).collect();
    Ok(Json(json!({"roles": items, "permissions": permissions})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RoleInput {
    name: String,
    #[serde(default)]
    description: String,
    permissions: Vec<String>,
}

/// Nobody can hand out a permission they do not have.
fn held(principal: &Principal, permissions: &[Permission]) -> Result<()> {
    match permissions.iter().find(|permission| !principal.can(**permission)) {
        Some(missing) if !principal.is_owner() => Err(Error::Forbidden(format!("You cannot grant \"{}\", because you do not have it.", missing.label()))),
        _ => Ok(()),
    }
}

async fn save_role(app: App, principal: Principal, id: Option<Uuid>, body: RoleInput) -> Result<Json<Value>> {
    principal.require(Permission::RolesManage)?;
    let mut permissions = body.permissions.iter().map(|p| Permission::parse(p).ok_or_else(|| Error::bad(format!("\"{p}\" is not a permission.")))).collect::<Result<Vec<_>>>()?;
    permissions.sort_unstable();
    permissions.dedup();
    if permissions.is_empty() {
        return Err(Error::bad("Choose at least one permission."));
    }
    held(&principal, &permissions)?;
    let names: Vec<&str> = permissions.iter().map(|p| p.as_str()).collect();
    let label = name(&body.name, 80)?;
    if BUILTIN.iter().any(|role| role.name.eq_ignore_ascii_case(&label) || role.id.eq_ignore_ascii_case(&label)) {
        return Err(Error::conflict("A built-in role already has this name."));
    }
    let target = id.unwrap_or_else(Uuid::new_v4);
    let mut tx = principal.tx(&app).await?;
    if id.is_some() {
        let before: Vec<String> = sqlx::query_scalar("SELECT permissions FROM roles WHERE org_id = $1 AND id = $2 FOR UPDATE").bind(principal.org).bind(target).fetch_one(&mut *tx).await?;
        // Editing a role that exceeds your own permissions would let you
        // quietly remove or keep access you cannot judge.
        held(&principal, &before.iter().filter_map(|p| Permission::parse(p)).collect::<Vec<_>>())?;
        sqlx::query("UPDATE roles SET name = $3, description = $4, permissions = $5 WHERE org_id = $1 AND id = $2").bind(principal.org).bind(target).bind(&label).bind(&body.description).bind(&names).execute(&mut *tx).await?;
    } else {
        sqlx::query("INSERT INTO roles (id, org_id, name, description, permissions, created_by) VALUES ($1,$2,$3,$4,$5,$6)").bind(target).bind(principal.org).bind(&label).bind(&body.description).bind(&names).bind(principal.user).execute(&mut *tx).await?;
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, if id.is_some() { "role.update" } else { "role.create" }).target(format!("role:{target}")).with("permissions", json!(names))).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": target})))
}
async fn create_role(State(app): State<App>, principal: Principal, Body(body): Body<RoleInput>) -> Result<Json<Value>> {
    save_role(app, principal, None, body).await
}
async fn update_role(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<RoleInput>) -> Result<Json<Value>> {
    save_role(app, principal, Some(id), body).await
}
async fn delete_role(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::RolesManage)?;
    let mut tx = principal.tx(&app).await?;
    let used: i64 = sqlx::query_scalar("SELECT count(*) FROM role_assignments WHERE org_id = $1 AND role_id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    if used > 0 {
        return Err(Error::conflict("This role is still assigned. Remove it from its members first."));
    }
    sqlx::query("DELETE FROM roles WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "role.delete").target(format!("role:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Check that the caller may give this role to someone.
async fn check_grantable(tx: &mut Tx, principal: &Principal, role: &str) -> Result<(Option<String>, Option<Uuid>)> {
    if let Some(found) = builtin(role) {
        if role == "owner" && !principal.is_owner() {
            return Err(Error::Forbidden("Only an owner can add another owner.".into()));
        }
        // The default roles for new people need no extra authority.
        if !matches!(role, "member" | "developer") {
            principal.require(Permission::RolesAssign)?;
            // An administrator may appoint the roles that check administrators.
            // Everyone else can only pass on what they have.
            let appoint = principal.can(Permission::RolesManage) && matches!(role, "auditor" | "teamManager" | "securityAdministrator" | "billingAdministrator" | "administrator");
            if !appoint {
                held(principal, found.permissions)?;
            }
        }
        return Ok((Some(role.to_string()), None));
    }
    principal.require(Permission::RolesAssign)?;
    let id: Uuid = role.parse().map_err(|_| Error::bad("This role does not exist."))?;
    let permissions: Vec<String> = sqlx::query_scalar("SELECT permissions FROM roles WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_optional(&mut **tx).await?.ok_or(Error::bad("This role does not exist."))?;
    held(principal, &permissions.iter().filter_map(|p| Permission::parse(p)).collect::<Vec<_>>())?;
    Ok((None, Some(id)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssignInput {
    role: String,
    team_id: Option<Uuid>,
    project_id: Option<Uuid>,
}

async fn assign(tx: &mut Tx, principal: &Principal, user: Uuid, body: &AssignInput) -> Result<Uuid> {
    let (built, custom) = check_grantable(tx, principal, &body.role).await?;
    let (scope, scope_id) = match (body.team_id, body.project_id) {
        (None, None) => ("organization", None),
        (Some(id), None) => ("team", Some(id)),
        (None, Some(id)) => ("project", Some(id)),
        _ => return Err(Error::bad("Choose a team or a project, not both.")),
    };
    if scope != "organization" && body.role == "owner" {
        return Err(Error::bad("The owner role applies to the whole organization."));
    }
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO role_assignments (id, org_id, user_id, builtin, role_id, scope, team_id, project_id, granted_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)")
        .bind(id).bind(principal.org).bind(user).bind(built).bind(custom).bind(scope).bind(body.team_id).bind(body.project_id).bind(principal.user).execute(&mut **tx).await?;
    sqlx::query("INSERT INTO role_history (org_id, user_id, role, scope, scope_id, change, changed_by) VALUES ($1,$2,$3,$4,$5,'granted',$6)").bind(principal.org).bind(user).bind(&body.role).bind(scope).bind(scope_id).bind(principal.user).execute(&mut **tx).await?;
    audit::record(tx, principal, AuditEvent::new(Category::Membership, "role.assign").target(format!("user:{user}")).with("role", body.role.clone()).with("scope", scope)).await?;
    Ok(id)
}

async fn assign_route(State(app): State<App>, principal: Principal, Path(user): Path<Uuid>, Body(body): Body<AssignInput>) -> Result<Json<Value>> {
    principal.require(Permission::RolesAssign)?;
    // Otherwise one administrator could collect the separated duties.
    if user == principal.user && !principal.is_owner() {
        return Err(Error::Forbidden("You cannot change your own roles.".into()));
    }
    let mut tx = principal.tx(&app).await?;
    let id = assign(&mut tx, &principal, user, &body).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id})))
}

async fn unassign(State(app): State<App>, principal: Principal, Path((user, id)): Path<(Uuid, Uuid)>) -> Result<StatusCode> {
    principal.require(Permission::RolesAssign)?;
    let mut tx = principal.tx(&app).await?;
    type Row = (Option<String>, Option<Uuid>, String, Option<Uuid>, Option<Uuid>);
    let (built, custom, scope, team, project): Row = sqlx::query_as("SELECT builtin, role_id, scope, team_id, project_id FROM role_assignments WHERE org_id = $1 AND id = $2 AND user_id = $3").bind(principal.org).bind(id).bind(user).fetch_one(&mut *tx).await?;
    if built.as_deref() == Some("owner") {
        protect_owner(&mut tx, &principal, user).await?;
        if is_last_owner(&mut tx, principal.org, user).await? {
            return Err(Error::conflict("This is the last owner. Add another owner first."));
        }
    }
    sqlx::query("DELETE FROM role_assignments WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?;
    let role = built.unwrap_or_else(|| custom.map(|id| id.to_string()).unwrap_or_default());
    sqlx::query("INSERT INTO role_history (org_id, user_id, role, scope, scope_id, change, changed_by) VALUES ($1,$2,$3,$4,$5,'revoked',$6)").bind(principal.org).bind(user).bind(&role).bind(&scope).bind(team.or(project)).bind(principal.user).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Membership, "role.revoke").target(format!("user:{user}")).with("role", role).with("scope", scope)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct History {
    role: String,
    role_name: Option<String>,
    scope: String,
    scope_id: Option<Uuid>,
    change: String,
    changed_by_email: Option<String>,
    changed_at: DateTime<Utc>,
}

/// What a person can do, and how that came about.
async fn access(State(app): State<App>, principal: Principal, Path(user): Path<Uuid>) -> Result<Json<Value>> {
    if user != principal.user {
        principal.require(Permission::RolesRead)?;
    }
    let mut tx = principal.tx(&app).await?;
    let history: Vec<History> = sqlx::query_as(
        "SELECT h.role, r.name AS role_name, h.scope, h.scope_id, h.change, u.email AS changed_by_email, h.changed_at FROM role_history h
         LEFT JOIN users u ON u.org_id = h.org_id AND u.id = h.changed_by LEFT JOIN roles r ON r.org_id = h.org_id AND r.id::text = h.role
         WHERE h.org_id = $1 AND h.user_id = $2 ORDER BY h.id DESC LIMIT 200",
    )
    .bind(principal.org).bind(user).fetch_all(&mut *tx).await?;
    let subject = crate::principal::load(&mut tx, principal.org, user, crate::principal::Kind::Console).await;
    let grants: Vec<Value> = match subject {
        Ok(subject) => subject.grants.iter().map(|grant| {
            let scope = match grant.scope {
                crate::principal::GrantScope::Organization => json!({"kind": "organization"}),
                crate::principal::GrantScope::Team(id) => json!({"kind": "team", "id": id}),
                crate::principal::GrantScope::Project(id) => json!({"kind": "project", "id": id}),
            };
            json!({"role": grant.role, "scope": scope, "permissions": grant.permissions.iter().map(|p| p.as_str()).collect::<Vec<_>>()})
        }).collect(),
        // Deactivated or invited people have no access.
        Err(Error::Unauthorized(_)) => Vec::new(),
        Err(error) => return Err(error),
    };
    Ok(Json(json!({"grants": grants, "history": history})))
}

// --- Sessions and devices --------------------------------------------------

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct SessionRow {
    id: Uuid,
    kind: String,
    method: String,
    client: String,
    device_name: Option<String>,
    created_at: DateTime<Utc>,
    last_seen_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
}

async fn sessions(State(app): State<App>, principal: Principal, Path(user): Path<Uuid>) -> Result<Json<Vec<SessionRow>>> {
    if user != principal.user {
        principal.require(Permission::DevicesRead)?;
    }
    let mut tx = principal.tx(&app).await?;
    Ok(Json(sqlx::query_as("SELECT s.id, s.kind, s.method, s.client, d.name AS device_name, s.created_at, s.last_seen_at, s.ends_at FROM sessions s LEFT JOIN devices d ON d.org_id = s.org_id AND d.id = s.device_id WHERE s.org_id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL AND s.ends_at > now() ORDER BY s.last_seen_at DESC").bind(principal.org).bind(user).fetch_all(&mut *tx).await?))
}

async fn revoke_sessions(State(app): State<App>, principal: Principal, Path(user): Path<Uuid>) -> Result<StatusCode> {
    if user != principal.user && !principal.can(Permission::MembersManage) {
        principal.require(Permission::DevicesManage)?;
    }
    let mut tx = principal.tx(&app).await?;
    let ended = sqlx::query("UPDATE sessions SET revoked_at = now() WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL AND id IS DISTINCT FROM $3").bind(principal.org).bind(user).bind(principal.session).execute(&mut *tx).await?.rows_affected();
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Authentication, "session.revokeAll").target(format!("user:{user}")).with("ended", ended)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Device {
    id: Uuid,
    name: String,
    platform: String,
    os_version: String,
    app_version: String,
    os_managed: bool,
    user_id: Uuid,
    user_email: String,
    enrolled_at: DateTime<Utc>,
    last_seen_at: DateTime<Utc>,
    revoked_at: Option<DateTime<Utc>>,
    policy_revision: Option<i64>,
    policy_status: String,
    policy_error: Option<String>,
    policy_reported_at: Option<DateTime<Utc>>,
    audit_backlog: i64,
    up_to_date: bool,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct DeviceFilter {
    search: Option<String>,
    status: Option<String>,
    offset: i64,
    limit: Option<i64>,
}

async fn devices(State(app): State<App>, principal: Principal, Q(filter): Q<DeviceFilter>) -> Result<Json<Value>> {
    let all = principal.can(Permission::DevicesRead);
    let like = filter.search.as_ref().map(|text| format!("%{}%", text.trim().replace(['%', '_', '\\'], "")));
    let mut tx = principal.tx(&app).await?;
    let items: Vec<Device> = sqlx::query_as(
        "SELECT d.id, d.name, d.platform, d.os_version, d.app_version, d.os_managed, d.user_id, u.email AS user_email, d.enrolled_at, d.last_seen_at, d.revoked_at,
                d.policy_revision, d.policy_status, d.policy_error, d.policy_reported_at, d.audit_backlog,
                d.policy_status = 'applied' AND COALESCE(d.policy_revision, 0) >= o.policy_revision AS up_to_date
         FROM devices d JOIN users u ON u.org_id = d.org_id AND u.id = d.user_id JOIN organizations o ON o.id = d.org_id
         WHERE d.org_id = $1 AND ($2 OR d.user_id = $3) AND ($4::text IS NULL OR d.name ILIKE $4 OR u.email ILIKE $4)
           AND CASE $5::text WHEN 'revoked' THEN d.revoked_at IS NOT NULL WHEN 'active' THEN d.revoked_at IS NULL WHEN 'failed' THEN d.revoked_at IS NULL AND d.policy_status = 'failed'
                    WHEN 'outdated' THEN d.revoked_at IS NULL AND NOT (d.policy_status = 'applied' AND COALESCE(d.policy_revision, 0) >= o.policy_revision) ELSE true END ORDER BY d.last_seen_at DESC LIMIT $6 OFFSET $7",
    )
    .bind(principal.org).bind(all).bind(principal.user).bind(&like).bind(&filter.status).bind(filter.limit.unwrap_or(50).clamp(1, 200)).bind(filter.offset.max(0)).fetch_all(&mut *tx).await?;
    let total: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM devices d JOIN users u ON u.org_id = d.org_id AND u.id = d.user_id JOIN organizations o ON o.id = d.org_id
         WHERE d.org_id = $1 AND ($2 OR d.user_id = $3) AND ($4::text IS NULL OR d.name ILIKE $4 OR u.email ILIKE $4)
           AND CASE $5::text WHEN 'revoked' THEN d.revoked_at IS NOT NULL WHEN 'active' THEN d.revoked_at IS NULL WHEN 'failed' THEN d.revoked_at IS NULL AND d.policy_status = 'failed'
                    WHEN 'outdated' THEN d.revoked_at IS NULL AND NOT (d.policy_status = 'applied' AND COALESCE(d.policy_revision, 0) >= o.policy_revision) ELSE true END",
    )
    .bind(principal.org).bind(all).bind(principal.user).bind(&like).bind(&filter.status).fetch_one(&mut *tx).await?;
    Ok(Json(json!({"items": items, "total": total})))
}

async fn revoke_device(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    let mut tx = principal.tx(&app).await?;
    let owner: Uuid = sqlx::query_scalar("SELECT user_id FROM devices WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    if owner != principal.user {
        principal.require(Permission::DevicesManage)?;
    }
    sqlx::query("UPDATE devices SET revoked_at = COALESCE(revoked_at, now()), revoked_by = COALESCE(revoked_by, $3) WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).bind(principal.user).execute(&mut *tx).await?;
    sqlx::query("UPDATE sessions SET revoked_at = now() WHERE org_id = $1 AND device_id = $2 AND revoked_at IS NULL").bind(principal.org).bind(id).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Device, "device.revoke").target(format!("device:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/members", get(list).post(invite))
        .route("/v1/directory", get(directory))
        .route("/v1/members/{id}", put(update))
        .route("/v1/members/{id}/access", get(access))
        .route("/v1/members/{id}/roles", post(assign_route))
        .route("/v1/members/{id}/roles/{assignment}", delete(unassign))
        .route("/v1/members/{id}/sessions", get(sessions).delete(revoke_sessions))
        .route("/v1/roles", get(roles).post(create_role))
        .route("/v1/roles/{id}", put(update_role).delete(delete_role))
        .route("/v1/devices", get(devices))
        .route("/v1/devices/{id}", delete(revoke_device))
}
