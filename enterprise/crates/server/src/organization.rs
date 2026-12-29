//! Organization settings, teams, projects, sign-in connections and API tokens.

use crate::app::{name, App, Body, Path};
use crate::audit;
use crate::crypto;
use crate::db::{self, Tx};
use crate::error::{Error, Result};
use crate::permission::Permission;
use crate::principal::{GrantScope, Principal};
use axum::extract::State;
use axum::http::{request::Parts, StatusCode};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use lmcode_enterprise_core::audit::{AuditEvent, Category};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Settings {
    /// Only single sign-on is accepted, except for operator recovery codes.
    pub require_sso: bool,
    pub session_hours: u32,
    pub desktop_session_days: u32,
    /// A policy must be published by someone other than its author.
    pub require_second_approver: bool,
    pub audit_retention_days: u32,
    pub usage_retention_days: u32,
    /// Longest time a shared item can stay available.
    pub share_max_days: u32,
    /// Days between a deletion request and the deletion.
    pub deletion_delay_days: u32,
    /// Gateway model that turns text into vectors for semantic search.
    pub embedding_model: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            require_sso: false,
            session_hours: 8,
            desktop_session_days: 30,
            require_second_approver: false,
            audit_retention_days: 365,
            usage_retention_days: 730,
            share_max_days: 30,
            deletion_delay_days: 14,
            embedding_model: None,
        }
    }
}

impl Settings {
    /// A row that cannot be read falls back to the defaults, except that it
    /// must not turn single sign-on off.
    pub fn read(value: Value) -> Self {
        let require_sso = value["requireSso"] == true;
        serde_json::from_value(value).unwrap_or(Self { require_sso, ..Self::default() })
    }

    fn validate(&self) -> Result<()> {
        let ranges = [
            ("Console session", self.session_hours, 1, 72),
            ("Desktop session", self.desktop_session_days, 1, 90),
            ("Audit retention", self.audit_retention_days, 30, 3650),
            ("Usage retention", self.usage_retention_days, 30, 3650),
            ("Sharing time", self.share_max_days, 1, 365),
            ("Deletion delay", self.deletion_delay_days, 0, 90),
        ];
        for (label, value, low, high) in ranges {
            if !(low..=high).contains(&value) {
                return Err(Error::bad(format!("{label}: choose a value from {low} to {high}.")));
            }
        }
        Ok(())
    }
}

pub async fn settings(tx: &mut Tx, org: Uuid) -> Result<Settings> {
    let value: Value = sqlx::query_scalar("SELECT settings FROM organizations WHERE id = $1").bind(org).fetch_one(&mut **tx).await?;
    Ok(Settings::read(value))
}

/// Tell devices to fetch their policy again.
pub async fn bump_revision(tx: &mut Tx, org: Uuid) -> Result<i64> {
    Ok(sqlx::query_scalar("UPDATE organizations SET policy_revision = policy_revision + 1 WHERE id = $1 RETURNING policy_revision").bind(org).fetch_one(&mut **tx).await?)
}

/// Create an organization with its first owner. Returns a one-time code.
pub async fn create(app: &App, slug: &str, display_name: &str, owner_email: &str) -> Result<(Uuid, String)> {
    let slug = slug.trim().to_ascii_lowercase();
    let valid = slug.len() >= 2 && slug.len() <= 63 && slug.starts_with(|c: char| c.is_ascii_alphanumeric()) && slug.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if !valid {
        return Err(Error::bad("Use 2 to 63 lowercase letters, digits or hyphens for the organization ID."));
    }
    let display_name = name(display_name, 120)?;
    let email = crate::members::email(owner_email)?;
    let mut tx = db::system(&app.pool).await?;
    let (org, owner) = (Uuid::new_v4(), Uuid::new_v4());
    sqlx::query("INSERT INTO organizations (id, slug, name, settings) VALUES ($1,$2,$3,$4)").bind(org).bind(&slug).bind(&display_name).bind(serde_json::to_value(Settings::default())?).execute(&mut *tx).await?;
    audit::initialize(&mut tx, org).await?;
    crate::policy::create_key(app, &mut tx, org).await?;
    sqlx::query("INSERT INTO users (id, org_id, email, status) VALUES ($1,$2,$3,'invited')").bind(owner).bind(org).bind(&email).execute(&mut *tx).await?;
    crate::members::grant(&mut tx, org, owner, "owner", None).await?;
    let code = setup_code(&mut tx, org, owner, "setup", None, 72).await?;
    let event = AuditEvent::new(Category::Administration, "organization.create").target(format!("organization:{org}"));
    audit::append(&mut tx, org, "server", Default::default(), event).await?;
    tx.commit().await?;
    Ok((org, code))
}

pub async fn setup_code(tx: &mut Tx, org: Uuid, user: Uuid, purpose: &str, by: Option<Uuid>, hours: i32) -> Result<String> {
    let code = crypto::token("lmcsetup")?;
    sqlx::query("INSERT INTO setup_codes (code_hash, org_id, user_id, purpose, created_by, expires_at) VALUES ($1,$2,$3,$4,$5, now() + make_interval(hours => $6))")
        .bind(crypto::hash(&code)).bind(org).bind(user).bind(purpose).bind(by).bind(hours).execute(&mut **tx).await?;
    Ok(code)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    slug: String,
    name: String,
    owner_email: String,
}

async fn create_route(State(app): State<App>, parts: Parts, Body(body): Body<Create>) -> Result<(StatusCode, Json<Value>)> {
    let expected = app.config.platform_token.as_deref().ok_or(Error::NotFound)?;
    if !crate::principal::bearer(&parts).is_some_and(|token| crypto::same(token, expected)) {
        return Err(Error::Unauthorized("A platform token is required.".into()));
    }
    let (id, code) = create(&app, &body.slug, &body.name, &body.owner_email).await?;
    Ok((StatusCode::CREATED, Json(json!({"id": id, "setupCode": code}))))
}

async fn get_org(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    principal.require(Permission::OrgRead)?;
    let mut tx = principal.tx(&app).await?;
    let (org_name, slug, settings, created, revision): (String, String, Value, DateTime<Utc>, i64) =
        sqlx::query_as("SELECT name, slug, settings, created_at, policy_revision FROM organizations WHERE id = $1").bind(principal.org).fetch_one(&mut *tx).await?;
    let (members, teams, projects, devices): (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM users WHERE org_id = $1 AND status = 'active'), (SELECT count(*) FROM teams WHERE org_id = $1),
                (SELECT count(*) FROM projects WHERE org_id = $1 AND archived_at IS NULL), (SELECT count(*) FROM devices WHERE org_id = $1 AND revoked_at IS NULL)",
    )
    .bind(principal.org).fetch_one(&mut *tx).await?;
    Ok(Json(json!({"id": principal.org, "name": org_name, "slug": slug, "settings": Settings::read(settings), "createdAt": created, "policyRevision": revision,
        "counts": {"members": members, "teams": teams, "projects": projects, "devices": devices}})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateOrg {
    name: Option<String>,
    settings: Option<Settings>,
}

async fn update_org(State(app): State<App>, principal: Principal, Body(body): Body<UpdateOrg>) -> Result<Json<Value>> {
    let mut tx = principal.tx(&app).await?;
    if let Some(new_name) = &body.name {
        principal.require(Permission::OrgManage)?;
        sqlx::query("UPDATE organizations SET name = $2 WHERE id = $1").bind(principal.org).bind(name(new_name, 120)?).execute(&mut *tx).await?;
    }
    if let Some(settings) = &body.settings {
        settings.validate()?;
        let before = self::settings(&mut tx, principal.org).await?;
        // Each setting needs the permission of the control it belongs to.
        let changed = |f: fn(&Settings) -> u32| f(&before) != f(settings);
        if before.require_sso != settings.require_sso || changed(|s| s.session_hours) || changed(|s| s.desktop_session_days) {
            principal.require(Permission::IdentityManage)?;
        }
        if before.require_second_approver != settings.require_second_approver {
            principal.require(Permission::PoliciesPublish)?;
        }
        if changed(|s| s.audit_retention_days) || changed(|s| s.usage_retention_days) || changed(|s| s.deletion_delay_days) {
            principal.require(Permission::AuditManage)?;
        }
        if before.embedding_model != settings.embedding_model {
            // It decides where the text of every document is sent.
            principal.require(Permission::ProvidersManage)?;
        }
        if changed(|s| s.share_max_days) && !principal.can(Permission::AuditManage) {
            principal.require(Permission::OrgManage)?;
        }
        if settings.require_sso && !before.require_sso {
            let connections: i64 = sqlx::query_scalar("SELECT count(*) FROM identities i JOIN auth_connections c ON c.org_id = i.org_id AND c.id = i.connection_id WHERE i.org_id = $1 AND c.enabled AND i.user_id = $2").bind(principal.org).bind(principal.user).fetch_one(&mut *tx).await?;
            if connections == 0 {
                return Err(Error::conflict("Sign in once with single sign-on before you require it. This avoids locking everyone out."));
            }
        }
        sqlx::query("UPDATE organizations SET settings = $2 WHERE id = $1").bind(principal.org).bind(serde_json::to_value(settings)?).execute(&mut *tx).await?;
        audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "organization.settings").with("before", serde_json::to_value(&before)?).with("after", serde_json::to_value(settings)?)).await?;
    }
    if body.name.is_some() {
        audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "organization.rename")).await?;
    }
    tx.commit().await?;
    get_org(State(app), principal).await
}

// --- Teams -----------------------------------------------------------------

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Team {
    id: Uuid,
    kind: String,
    parent_id: Option<Uuid>,
    name: String,
    description: String,
    source: String,
    members: i64,
}

async fn teams(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Team>>> {
    let all = principal.can(Permission::TeamsRead);
    let mut tx = principal.tx(&app).await?;
    let visible: Vec<Uuid> = principal.teams.iter().copied().chain(principal.teams_with(Permission::TeamsRead)).collect();
    Ok(Json(
        sqlx::query_as("SELECT t.id, t.kind, t.parent_id, t.name, t.description, t.source, (SELECT count(*) FROM team_members m WHERE m.org_id = t.org_id AND m.team_id = t.id) AS members FROM teams t WHERE t.org_id = $1 AND ($2 OR t.id = ANY ($3)) ORDER BY t.kind, t.name")
            .bind(principal.org).bind(all).bind(visible).fetch_all(&mut *tx).await?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TeamInput {
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    department: bool,
    parent_id: Option<Uuid>,
}

async fn save_team(app: App, principal: Principal, id: Option<Uuid>, body: TeamInput) -> Result<Json<Value>> {
    match id {
        Some(id) => principal.require_in(Permission::TeamsManage, GrantScope::Team(id))?,
        None => principal.require(Permission::TeamsManage)?,
    }
    let kind = if body.department { "department" } else { "team" };
    let mut tx = principal.tx(&app).await?;
    if let (Some(id), Some(parent)) = (id, body.parent_id) {
        let cycle: bool = sqlx::query_scalar("WITH RECURSIVE up AS (SELECT id, parent_id FROM teams WHERE org_id = $1 AND id = $2 UNION SELECT t.id, t.parent_id FROM teams t JOIN up ON t.id = up.parent_id WHERE t.org_id = $1) SELECT EXISTS (SELECT 1 FROM up WHERE id = $3)")
            .bind(principal.org).bind(parent).bind(id).fetch_one(&mut *tx).await?;
        if cycle {
            return Err(Error::conflict("A team cannot be inside itself."));
        }
    }
    let target = id.unwrap_or_else(Uuid::new_v4);
    let label = name(&body.name, 120)?;
    if id.is_some() {
        // Moving a team changes which policies apply, so it needs the
        // organization-wide permission.
        let parent: Option<Uuid> = sqlx::query_scalar("SELECT parent_id FROM teams WHERE org_id = $1 AND id = $2").bind(principal.org).bind(target).fetch_one(&mut *tx).await?;
        if parent != body.parent_id {
            principal.require(Permission::TeamsManage)?;
        }
        sqlx::query("UPDATE teams SET name = $3, description = $4, kind = $5, parent_id = $6 WHERE org_id = $1 AND id = $2").bind(principal.org).bind(target).bind(&label).bind(&body.description).bind(kind).bind(body.parent_id).execute(&mut *tx).await?;
    } else {
        sqlx::query("INSERT INTO teams (id, org_id, name, description, kind, parent_id) VALUES ($1,$2,$3,$4,$5,$6)").bind(target).bind(principal.org).bind(&label).bind(&body.description).bind(kind).bind(body.parent_id).execute(&mut *tx).await?;
    }
    bump_revision(&mut tx, principal.org).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Membership, if id.is_some() { "team.update" } else { "team.create" }).target(format!("team:{target}")).with("name", label)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": target})))
}

async fn create_team(State(app): State<App>, principal: Principal, Body(body): Body<TeamInput>) -> Result<Json<Value>> {
    save_team(app, principal, None, body).await
}
async fn update_team(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<TeamInput>) -> Result<Json<Value>> {
    save_team(app, principal, Some(id), body).await
}

async fn delete_team(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::TeamsManage)?;
    let mut tx = principal.tx(&app).await?;
    let policies: i64 = sqlx::query_scalar("SELECT count(*) FROM policy_assignments WHERE org_id = $1 AND team_id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    if policies > 0 {
        return Err(Error::conflict("A policy is assigned to this team. Remove the assignment first, so members do not lose a restriction by accident."));
    }
    let removed = sqlx::query("DELETE FROM teams WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?;
    if removed.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    bump_revision(&mut tx, principal.org).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Membership, "team.delete").target(format!("team:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Person {
    id: Uuid,
    email: String,
    name: String,
    role: Option<String>,
}

async fn team_members(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Vec<Person>>> {
    if !principal.teams.contains(&id) {
        principal.require_in(Permission::TeamsRead, GrantScope::Team(id))?;
    }
    let mut tx = principal.tx(&app).await?;
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM teams WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    Ok(Json(sqlx::query_as("SELECT u.id, u.email, u.name, NULL::text AS role FROM team_members m JOIN users u ON u.org_id = m.org_id AND u.id = m.user_id WHERE m.org_id = $1 AND m.team_id = $2 ORDER BY u.email").bind(principal.org).bind(id).fetch_all(&mut *tx).await?))
}

async fn change_team_member(app: App, principal: Principal, team: Uuid, user: Uuid, add: bool) -> Result<StatusCode> {
    principal.require_in(Permission::TeamsManage, GrantScope::Team(team))?;
    let mut tx = principal.tx(&app).await?;
    let source: String = sqlx::query_scalar("SELECT source FROM teams WHERE org_id = $1 AND id = $2").bind(principal.org).bind(team).fetch_one(&mut *tx).await?;
    if source == "scim" {
        return Err(Error::conflict("Your identity provider manages the members of this team."));
    }
    // A team manager could otherwise leave a team to drop its policies.
    if !add && user == principal.user && !principal.can(Permission::TeamsManage) {
        return Err(Error::Forbidden("Ask an administrator to remove you from this team.".into()));
    }
    if add {
        sqlx::query("INSERT INTO team_members (org_id, team_id, user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING").bind(principal.org).bind(team).bind(user).execute(&mut *tx).await?;
    } else {
        sqlx::query("DELETE FROM team_members WHERE org_id = $1 AND team_id = $2 AND user_id = $3").bind(principal.org).bind(team).bind(user).execute(&mut *tx).await?;
    }
    bump_revision(&mut tx, principal.org).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Membership, if add { "team.addMember" } else { "team.removeMember" }).target(format!("team:{team}")).with("userId", user.to_string())).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
async fn add_team_member(State(app): State<App>, principal: Principal, Path((team, user)): Path<(Uuid, Uuid)>) -> Result<StatusCode> {
    change_team_member(app, principal, team, user, true).await
}
async fn remove_team_member(State(app): State<App>, principal: Principal, Path((team, user)): Path<(Uuid, Uuid)>) -> Result<StatusCode> {
    change_team_member(app, principal, team, user, false).await
}

// --- Projects --------------------------------------------------------------

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub team_id: Option<Uuid>,
    pub team_name: Option<String>,
    pub matchers: Vec<String>,
    pub classification: String,
    pub cost_label: Option<String>,
    pub created_at: DateTime<Utc>,
    pub archived_at: Option<DateTime<Utc>>,
    pub members: i64,
}

async fn projects(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Project>>> {
    principal.require(Permission::ProjectsRead)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(
        sqlx::query_as(
            "SELECT p.id, p.name, p.description, p.team_id, t.name AS team_name, p.matchers, p.classification, p.cost_label, p.created_at, p.archived_at,
                    (SELECT count(*) FROM project_members m WHERE m.org_id = p.org_id AND m.project_id = p.id) AS members
             FROM projects p LEFT JOIN teams t ON t.org_id = p.org_id AND t.id = p.team_id
             WHERE p.org_id = $1 AND ($2 OR p.id = ANY ($3) OR p.team_id = ANY ($4)) ORDER BY p.archived_at NULLS FIRST, p.name",
        )
        .bind(principal.org).bind(principal.can(Permission::ProjectsManage)).bind(&principal.projects).bind(&principal.teams).fetch_all(&mut *tx).await?,
    ))
}

/// The project's team, when the caller may see the project.
pub async fn open_project(tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<Option<Uuid>> {
    let team: Option<Uuid> = sqlx::query_scalar("SELECT team_id FROM projects WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_one(&mut **tx).await?;
    if principal.can_open_project(id, team) {
        Ok(team)
    } else {
        Err(Error::NotFound)
    }
}

async fn manage_project(tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<()> {
    let team = open_project(tx, principal, id).await?;
    if principal.managed_projects.contains(&id) || team.is_some_and(|team| principal.can_in(Permission::ProjectsManage, GrantScope::Team(team))) {
        return Ok(());
    }
    principal.require_in(Permission::ProjectsManage, GrantScope::Project(id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProjectInput {
    name: String,
    #[serde(default)]
    description: String,
    team_id: Option<Uuid>,
    #[serde(default)]
    matchers: Vec<String>,
    classification: Option<String>,
    cost_label: Option<String>,
    #[serde(default)]
    archived: bool,
}

async fn save_project(app: App, principal: Principal, id: Option<Uuid>, body: ProjectInput) -> Result<Json<Value>> {
    let mut tx = principal.tx(&app).await?;
    match (id, body.team_id) {
        (Some(id), _) => manage_project(&mut tx, &principal, id).await?,
        (None, Some(team)) => principal.require_in(Permission::ProjectsManage, GrantScope::Team(team))?,
        (None, None) => principal.require(Permission::ProjectsManage)?,
    }
    let matchers: Vec<String> = body.matchers.iter().map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).collect();
    if matchers.len() > 50 || matchers.iter().any(|m| m.len() > 300) {
        return Err(Error::bad("Use at most 50 repository or folder names with 300 characters each."));
    }
    let label = name(&body.name, 120)?;
    let classification = body.classification.unwrap_or("internal".into());
    let target = id.unwrap_or_else(Uuid::new_v4);
    if id.is_some() {
        let (before, team): (String, Option<Uuid>) = sqlx::query_as("SELECT classification, team_id FROM projects WHERE org_id = $1 AND id = $2 FOR UPDATE").bind(principal.org).bind(target).fetch_one(&mut *tx).await?;
        // Lowering a label or moving the project loosens what applies to it.
        let rank = |level: &str| ["public", "internal", "confidential", "restricted"].iter().position(|l| *l == level);
        if rank(&classification) < rank(&before) || team != body.team_id {
            principal.require(Permission::ProjectsManage)?;
        }
        sqlx::query("UPDATE projects SET name=$3, description=$4, team_id=$5, matchers=$6, classification=$7, cost_label=$8, archived_at = CASE WHEN $9 THEN COALESCE(archived_at, now()) END WHERE org_id=$1 AND id=$2")
            .bind(principal.org).bind(target).bind(&label).bind(&body.description).bind(body.team_id).bind(&matchers).bind(&classification).bind(&body.cost_label).bind(body.archived).execute(&mut *tx).await?;
    } else {
        sqlx::query("INSERT INTO projects (id, org_id, name, description, team_id, matchers, classification, cost_label, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)")
            .bind(target).bind(principal.org).bind(&label).bind(&body.description).bind(body.team_id).bind(&matchers).bind(&classification).bind(&body.cost_label).bind(principal.user).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO project_members (org_id, project_id, user_id, role) VALUES ($1,$2,$3,'manager')").bind(principal.org).bind(target).bind(principal.user).execute(&mut *tx).await?;
    }
    bump_revision(&mut tx, principal.org).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, if id.is_some() { "project.update" } else { "project.create" }).project(Some(target.to_string())).with("classification", classification).with("name", label)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": target})))
}
async fn create_project(State(app): State<App>, principal: Principal, Body(body): Body<ProjectInput>) -> Result<Json<Value>> {
    save_project(app, principal, None, body).await
}
async fn update_project(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<ProjectInput>) -> Result<Json<Value>> {
    save_project(app, principal, Some(id), body).await
}

async fn project_members(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Vec<Person>>> {
    let mut tx = principal.tx(&app).await?;
    open_project(&mut tx, &principal, id).await?;
    Ok(Json(sqlx::query_as("SELECT u.id, u.email, u.name, m.role FROM project_members m JOIN users u ON u.org_id = m.org_id AND u.id = m.user_id WHERE m.org_id = $1 AND m.project_id = $2 ORDER BY u.email").bind(principal.org).bind(id).fetch_all(&mut *tx).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MemberRole {
    role: String,
}

async fn set_project_member(State(app): State<App>, principal: Principal, Path((id, user)): Path<(Uuid, Uuid)>, Body(body): Body<MemberRole>) -> Result<StatusCode> {
    let mut tx = principal.tx(&app).await?;
    manage_project(&mut tx, &principal, id).await?;
    sqlx::query("INSERT INTO project_members (org_id, project_id, user_id, role) VALUES ($1,$2,$3,$4) ON CONFLICT (project_id, user_id) DO UPDATE SET role = excluded.role").bind(principal.org).bind(id).bind(user).bind(&body.role).execute(&mut *tx).await?;
    bump_revision(&mut tx, principal.org).await?;
    crate::collaboration::activity(&mut tx, &principal, id, "member.added", "project", Some(user)).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Membership, "project.setMember").project(Some(id.to_string())).with("userId", user.to_string()).with("role", body.role)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_project_member(State(app): State<App>, principal: Principal, Path((id, user)): Path<(Uuid, Uuid)>) -> Result<StatusCode> {
    let mut tx = principal.tx(&app).await?;
    manage_project(&mut tx, &principal, id).await?;
    sqlx::query("DELETE FROM project_members WHERE org_id = $1 AND project_id = $2 AND user_id = $3").bind(principal.org).bind(id).bind(user).execute(&mut *tx).await?;
    bump_revision(&mut tx, principal.org).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Membership, "project.removeMember").project(Some(id.to_string())).with("userId", user.to_string())).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Sign-in connections ---------------------------------------------------

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct ConnectionRow {
    id: Uuid,
    name: String,
    kind: String,
    issuer: String,
    client_id: String,
    has_secret: bool,
    allowed_domains: Vec<String>,
    provision: bool,
    default_role: String,
    require_mfa: bool,
    enabled: bool,
}

async fn connections(State(app): State<App>, principal: Principal) -> Result<Json<Vec<ConnectionRow>>> {
    principal.require(Permission::IdentityManage)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(sqlx::query_as("SELECT id, name, kind, issuer, client_id, client_secret IS NOT NULL AS has_secret, allowed_domains, provision, default_role, require_mfa, enabled FROM auth_connections WHERE org_id = $1 ORDER BY created_at").bind(principal.org).fetch_all(&mut *tx).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConnectionInput {
    name: String,
    kind: String,
    issuer: String,
    client_id: String,
    /// Leave empty to keep the stored secret.
    client_secret: Option<String>,
    #[serde(default)]
    allowed_domains: Vec<String>,
    #[serde(default)]
    provision: bool,
    #[serde(default)]
    require_mfa: bool,
    default_role: Option<String>,
    #[serde(default = "yes")]
    enabled: bool,
}
fn yes() -> bool {
    true
}

async fn save_connection(app: App, principal: Principal, id: Option<Uuid>, body: ConnectionInput) -> Result<Json<Value>> {
    principal.require(Permission::IdentityManage)?;
    let issuer = body.issuer.trim().to_string();
    let domains: Vec<String> = body.allowed_domains.iter().map(|d| d.trim().trim_start_matches('@').to_ascii_lowercase()).filter(|d| !d.is_empty()).collect();
    if body.kind == "entra" && ["/common/", "/organizations/", "/consumers/"].iter().any(|shared| issuer.contains(shared)) {
        return Err(Error::bad("Use the issuer of your own tenant: https://login.microsoftonline.com/<tenant ID>/v2.0. The shared endpoints accept every Microsoft customer."));
    }
    if domains.is_empty() && (body.kind == "google" || body.provision) {
        return Err(Error::bad("Add at least one email domain. Otherwise anyone the identity provider knows could join."));
    }
    crate::auth::probe(&app, &issuer).await?;
    let secret = body.client_secret.filter(|s| !s.trim().is_empty()).map(|s| app.sealer.seal(principal.org, "oidc", s.trim().as_bytes())).transpose()?;
    let target = id.unwrap_or_else(Uuid::new_v4);
    let label = name(&body.name, 80)?;
    let role = body.default_role.unwrap_or("member".into());
    let mut tx = principal.tx(&app).await?;
    if id.is_some() {
        let before: String = sqlx::query_scalar("SELECT issuer FROM auth_connections WHERE org_id = $1 AND id = $2").bind(principal.org).bind(target).fetch_one(&mut *tx).await?;
        if before != issuer {
            // Subjects are only unique within one issuer.
            sqlx::query("DELETE FROM identities WHERE org_id = $1 AND connection_id = $2").bind(principal.org).bind(target).execute(&mut *tx).await?;
        }
        sqlx::query("UPDATE auth_connections SET name=$3, kind=$4, issuer=$5, client_id=$6, client_secret=COALESCE($7, client_secret), allowed_domains=$8, provision=$9, require_mfa=$10, default_role=$11, enabled=$12 WHERE org_id=$1 AND id=$2")
            .bind(principal.org).bind(target).bind(&label).bind(&body.kind).bind(&issuer).bind(body.client_id.trim()).bind(secret).bind(&domains).bind(body.provision).bind(body.require_mfa).bind(&role).bind(body.enabled).execute(&mut *tx).await?;
    } else {
        sqlx::query("INSERT INTO auth_connections (id, org_id, name, kind, issuer, client_id, client_secret, allowed_domains, provision, require_mfa, default_role, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)")
            .bind(target).bind(principal.org).bind(&label).bind(&body.kind).bind(&issuer).bind(body.client_id.trim()).bind(secret).bind(&domains).bind(body.provision).bind(body.require_mfa).bind(&role).bind(body.enabled).execute(&mut *tx).await?;
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "signIn.configure").target(format!("connection:{target}")).with("kind", body.kind).with("issuer", issuer).with("requireMfa", body.require_mfa).with("provision", body.provision).with("enabled", body.enabled)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": target})))
}
async fn create_connection(State(app): State<App>, principal: Principal, Body(body): Body<ConnectionInput>) -> Result<Json<Value>> {
    save_connection(app, principal, None, body).await
}
async fn update_connection(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<ConnectionInput>) -> Result<Json<Value>> {
    save_connection(app, principal, Some(id), body).await
}
async fn delete_connection(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::IdentityManage)?;
    let mut tx = principal.tx(&app).await?;
    let others: i64 = sqlx::query_scalar("SELECT count(*) FROM auth_connections WHERE org_id = $1 AND id <> $2 AND enabled").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    if settings(&mut tx, principal.org).await?.require_sso && others == 0 {
        return Err(Error::conflict("This is the only sign-in connection and your organization requires single sign-on."));
    }
    sqlx::query("DELETE FROM auth_connections WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "signIn.delete").target(format!("connection:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- API tokens ------------------------------------------------------------

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct TokenRow {
    id: Uuid,
    name: String,
    purpose: String,
    hint: String,
    user_email: Option<String>,
    project_id: Option<Uuid>,
    created_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
    expires_at: Option<DateTime<Utc>>,
    revoked_at: Option<DateTime<Utc>>,
}

fn token_permission(purpose: &str) -> Result<Permission> {
    match purpose {
        "scim" => Ok(Permission::IdentityManage),
        "siem" => Ok(Permission::IntegrationsManage),
        "gateway" => Ok(Permission::GatewayUse),
        _ => Err(Error::bad("Choose scim, siem or gateway.")),
    }
}

async fn tokens(State(app): State<App>, principal: Principal) -> Result<Json<Vec<TokenRow>>> {
    let mut tx = principal.tx(&app).await?;
    // Everyone sees their own gateway keys. Service tokens need the matching permission.
    Ok(Json(
        sqlx::query_as(
            "SELECT t.id, t.name, t.purpose, t.hint, u.email AS user_email, t.project_id, t.created_at, t.last_used_at, t.expires_at, t.revoked_at
             FROM api_tokens t LEFT JOIN users u ON u.org_id = t.org_id AND u.id = t.user_id
             WHERE t.org_id = $1 AND ((t.purpose = 'gateway' AND (t.user_id = $2 OR $5)) OR (t.purpose = 'scim' AND $3) OR (t.purpose = 'siem' AND $4)) ORDER BY t.created_at DESC",
        )
        .bind(principal.org).bind(principal.user).bind(principal.can(Permission::IdentityManage)).bind(principal.can(Permission::IntegrationsManage)).bind(principal.can(Permission::ProvidersManage))
        .fetch_all(&mut *tx).await?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TokenInput {
    name: String,
    purpose: String,
    project_id: Option<Uuid>,
    expires_in_days: Option<i32>,
}

async fn create_token(State(app): State<App>, principal: Principal, Body(body): Body<TokenInput>) -> Result<Json<Value>> {
    principal.require(token_permission(&body.purpose)?)?;
    if body.expires_in_days.is_some_and(|days| !(1..=730).contains(&days)) {
        return Err(Error::bad("Choose an expiry from 1 to 730 days."));
    }
    let mut tx = principal.tx(&app).await?;
    if let Some(project) = body.project_id {
        open_project(&mut tx, &principal, project).await?;
    }
    let token = crypto::token(match body.purpose.as_str() { "gateway" => "lmcg", "scim" => "lmcx", _ => "lmcq" })?;
    let (id, gateway) = (Uuid::new_v4(), body.purpose == "gateway");
    let days = body.expires_in_days.or(gateway.then_some(90));
    sqlx::query("INSERT INTO api_tokens (id, org_id, name, purpose, token_hash, hint, user_id, project_id, created_by, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + make_interval(days => $10))")
        .bind(id).bind(principal.org).bind(name(&body.name, 80)?).bind(&body.purpose).bind(crypto::hash(&token)).bind(format!("…{}", &token[token.len() - 4..]))
        .bind(gateway.then_some(principal.user)).bind(body.project_id.filter(|_| gateway)).bind(principal.user).bind(days).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "apiToken.create").target(format!("apiToken:{id}")).with("purpose", body.purpose)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id, "value": token})))
}

async fn revoke_token(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    let mut tx = principal.tx(&app).await?;
    let (purpose, owner): (String, Option<Uuid>) = sqlx::query_as("SELECT purpose, user_id FROM api_tokens WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    if owner != Some(principal.user) {
        principal.require(if purpose == "gateway" { Permission::ProvidersManage } else { token_permission(&purpose)? })?;
    }
    sqlx::query("UPDATE api_tokens SET revoked_at = COALESCE(revoked_at, now()) WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "apiToken.revoke").target(format!("apiToken:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/platform/organizations", post(create_route))
        .route("/v1/organization", get(get_org).patch(update_org))
        .route("/v1/teams", get(teams).post(create_team))
        .route("/v1/teams/{id}", put(update_team).delete(delete_team))
        .route("/v1/teams/{id}/members", get(team_members))
        .route("/v1/teams/{id}/members/{user}", put(add_team_member).delete(remove_team_member))
        .route("/v1/projects", get(projects).post(create_project))
        .route("/v1/projects/{id}", put(update_project))
        .route("/v1/projects/{id}/members", get(project_members))
        .route("/v1/projects/{id}/members/{user}", put(set_project_member).delete(remove_project_member))
        .route("/v1/sign-in-connections", get(connections).post(create_connection))
        .route("/v1/sign-in-connections/{id}", put(update_connection).delete(delete_connection))
        .route("/v1/api-tokens", get(tokens).post(create_token))
        .route("/v1/api-tokens/{id}", axum::routing::delete(revoke_token))
}
