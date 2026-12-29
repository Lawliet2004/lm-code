//! Who is calling, and what they may do.

use crate::app::App;
use crate::crypto;
use crate::db::{self, Tx};
use crate::error::{Error, Result};
use crate::permission::{builtin, scopable, Permission};
use axum::extract::FromRequestParts;
use axum::http::{header, request::Parts, Method};
use uuid::Uuid;

pub const COOKIE: &str = "lmcode_session";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Console,
    Desktop,
    /// A key used by an application instead of a person at a browser.
    GatewayKey,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GrantScope {
    Organization,
    Team(Uuid),
    Project(Uuid),
}

#[derive(Clone, Debug)]
pub struct Grant {
    pub role: String,
    pub scope: GrantScope,
    pub permissions: Vec<Permission>,
}

#[derive(Clone, Debug)]
pub struct Principal {
    pub org: Uuid,
    pub user: Uuid,
    pub email: String,
    pub name: String,
    pub kind: Kind,
    pub session: Option<Uuid>,
    pub device: Option<Uuid>,
    /// Set on a gateway key that is limited to one project.
    pub project: Option<Uuid>,
    pub grants: Vec<Grant>,
    /// Teams and departments, including the parents of each.
    pub teams: Vec<Uuid>,
    /// Projects with a direct membership.
    pub projects: Vec<Uuid>,
    /// Projects this person manages.
    pub managed_projects: Vec<Uuid>,
}

impl Principal {
    pub fn can(&self, permission: Permission) -> bool {
        self.grants.iter().any(|grant| grant.scope == GrantScope::Organization && grant.permissions.contains(&permission))
    }

    pub fn can_in(&self, permission: Permission, scope: GrantScope) -> bool {
        self.can(permission) || (scopable(permission) && self.grants.iter().any(|grant| grant.scope == scope && grant.permissions.contains(&permission)))
    }

    pub fn require(&self, permission: Permission) -> Result<()> {
        if self.can(permission) {
            Ok(())
        } else {
            Err(denied(permission))
        }
    }

    pub fn require_in(&self, permission: Permission, scope: GrantScope) -> Result<()> {
        if self.can_in(permission, scope) {
            Ok(())
        } else {
            Err(denied(permission))
        }
    }

    /// Teams where a team-level role grants the permission.
    pub fn teams_with(&self, permission: Permission) -> Vec<Uuid> {
        self.grants
            .iter()
            .filter(|grant| scopable(permission) && grant.permissions.contains(&permission))
            .filter_map(|grant| match grant.scope {
                GrantScope::Team(id) => Some(id),
                _ => None,
            })
            .collect()
    }

    pub fn is_owner(&self) -> bool {
        self.grants.iter().any(|grant| grant.role == "owner" && grant.scope == GrantScope::Organization)
    }

    pub fn can_open_project(&self, project: Uuid, team: Option<Uuid>) -> bool {
        self.can(Permission::ProjectsManage)
            || self.projects.contains(&project)
            || team.is_some_and(|team| self.teams.contains(&team))
            || self.can_in(Permission::ProjectsManage, GrantScope::Project(project))
    }

    /// The names an access list can contain for this person.
    pub fn audience(&self) -> Vec<String> {
        let mut out = vec!["organization".to_string(), format!("user:{}", self.user), format!("email:{}", self.email)];
        out.extend(self.teams.iter().map(|id| format!("team:{id}")));
        out.extend(self.projects.iter().map(|id| format!("project:{id}")));
        out
    }

    pub async fn tx(&self, app: &App) -> Result<Tx> {
        db::tenant(&app.pool, self.org).await
    }
}

fn denied(permission: Permission) -> Error {
    Error::Forbidden(format!("Your role does not include \"{}\".", permission.label()))
}

/// Load roles, teams and projects for an active user.
pub async fn load(tx: &mut Tx, org: Uuid, user: Uuid, kind: Kind) -> Result<Principal> {
    let (email, name): (String, String) = sqlx::query_as(
        "SELECT u.email, u.name FROM users u JOIN organizations o ON o.id = u.org_id
         WHERE u.org_id = $1 AND u.id = $2 AND u.status = 'active' AND o.suspended_at IS NULL",
    )
    .bind(org)
    .bind(user)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(Error::Unauthorized("This account is not active.".into()))?;

    type Row = (Option<String>, Option<Vec<String>>, Option<String>, Option<Uuid>, Option<Uuid>);
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT a.builtin, r.permissions, r.name, a.team_id, a.project_id
         FROM role_assignments a LEFT JOIN roles r ON r.org_id = a.org_id AND r.id = a.role_id
         WHERE a.org_id = $1 AND a.user_id = $2",
    )
    .bind(org)
    .bind(user)
    .fetch_all(&mut **tx)
    .await?;
    let grants = rows
        .into_iter()
        .map(|(builtin_id, custom, custom_name, team, project)| {
            let permissions = match (&builtin_id, custom) {
                (Some(id), _) => builtin(id).map(|role| role.permissions.to_vec()).unwrap_or_default(),
                (None, Some(names)) => names.iter().filter_map(|name| Permission::parse(name)).collect(),
                _ => Vec::new(),
            };
            Grant {
                role: builtin_id.or(custom_name).unwrap_or_default(),
                permissions,
                scope: match (team, project) {
                    (Some(id), _) => GrantScope::Team(id),
                    (_, Some(id)) => GrantScope::Project(id),
                    _ => GrantScope::Organization,
                },
            }
        })
        .collect();

    let teams: Vec<Uuid> = sqlx::query_scalar(
        "WITH RECURSIVE mine AS (
             SELECT t.id, t.parent_id FROM teams t JOIN team_members m ON m.org_id = t.org_id AND m.team_id = t.id
             WHERE t.org_id = $1 AND m.user_id = $2
             UNION SELECT p.id, p.parent_id FROM teams p JOIN mine ON p.id = mine.parent_id WHERE p.org_id = $1)
         SELECT DISTINCT id FROM mine",
    )
    .bind(org)
    .bind(user)
    .fetch_all(&mut **tx)
    .await?;
    let memberships: Vec<(Uuid, String)> = sqlx::query_as("SELECT project_id, role FROM project_members WHERE org_id = $1 AND user_id = $2").bind(org).bind(user).fetch_all(&mut **tx).await?;

    Ok(Principal {
        org,
        user,
        email,
        name,
        kind,
        session: None,
        device: None,
        project: None,
        grants,
        teams,
        managed_projects: memberships.iter().filter(|(_, role)| role == "manager").map(|(id, _)| *id).collect(),
        projects: memberships.into_iter().map(|(id, _)| id).collect(),
    })
}

pub fn bearer(parts: &Parts) -> Option<&str> {
    let value = parts.headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.split_once(' ')?;
    scheme.eq_ignore_ascii_case("bearer").then(|| token.trim())
}

pub fn cookie<'a>(parts: &'a Parts, name: &str) -> Option<&'a str> {
    parts
        .headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value)
}

/// A browser sends cookies with requests that other sites trigger. Those
/// requests cannot set this header without a CORS preflight, which is refused.
fn check_same_origin(app: &App, parts: &Parts) -> Result<()> {
    if matches!(parts.method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return Ok(());
    }
    let origin_ok = parts.headers.get(header::ORIGIN).and_then(|value| value.to_str().ok()).is_none_or(|origin| origin == app.origin());
    if origin_ok && parts.headers.contains_key("x-lmcode-request") {
        Ok(())
    } else {
        Err(Error::Forbidden("This request did not come from the administration console.".into()))
    }
}

async fn from_session(app: &App, token: &str, expected: Kind) -> Result<Principal> {
    let mut tx = db::system(&app.pool).await?;
    type Row = (Uuid, Uuid, Uuid, Option<Uuid>, bool);
    let (session, org, user, device, stale): Row = sqlx::query_as(
        "SELECT s.id, s.org_id, s.user_id, s.device_id, s.last_seen_at < now() - interval '1 minute'
         FROM sessions s LEFT JOIN devices d ON d.org_id = s.org_id AND d.id = s.device_id
         WHERE s.token_hash = $1 AND s.kind = $2 AND s.revoked_at IS NULL AND s.expires_at > now() AND s.ends_at > now()
           AND d.revoked_at IS NULL",
    )
    .bind(crypto::hash(token))
    .bind(if expected == Kind::Console { "console" } else { "desktop" })
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Error::Unauthorized("Your session has ended. Sign in again.".into()))?;
    let mut principal = load(&mut tx, org, user, expected).await?;
    principal.session = Some(session);
    principal.device = device;
    if stale {
        sqlx::query("UPDATE sessions SET last_seen_at = now() WHERE id = $1").bind(session).execute(&mut *tx).await?;
        sqlx::query("UPDATE users SET last_seen_at = now() WHERE org_id = $1 AND id = $2").bind(org).bind(user).execute(&mut *tx).await?;
        if let Some(device) = device {
            sqlx::query("UPDATE devices SET last_seen_at = now() WHERE org_id = $1 AND id = $2").bind(org).bind(device).execute(&mut *tx).await?;
        }
    }
    tx.commit().await?;
    Ok(principal)
}

/// A gateway key acts for its owner with one permission.
pub async fn from_gateway_key(app: &App, token: &str) -> Result<Principal> {
    let mut tx = db::system(&app.pool).await?;
    let (id, org, user, project): (Uuid, Uuid, Uuid, Option<Uuid>) = sqlx::query_as(
        "UPDATE api_tokens SET last_used_at = now()
         WHERE token_hash = $1 AND purpose = 'gateway' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
         RETURNING id, org_id, user_id, project_id",
    )
    .bind(crypto::hash(token))
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Error::Unauthorized("This gateway key is not valid.".into()))?;
    let mut principal = load(&mut tx, org, user, Kind::GatewayKey).await?;
    if !principal.can(Permission::GatewayUse) {
        return Err(denied(Permission::GatewayUse));
    }
    principal.grants = vec![Grant { role: format!("gatewayKey:{id}"), scope: GrantScope::Organization, permissions: vec![Permission::GatewayUse] }];
    principal.project = project;
    tx.commit().await?;
    Ok(principal)
}

impl FromRequestParts<App> for Principal {
    type Rejection = Error;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self> {
        let principal = if let Some(token) = bearer(parts) {
            from_session(app, token, Kind::Desktop).await?
        } else if let Some(token) = cookie(parts, COOKIE).map(str::to_string) {
            check_same_origin(app, parts)?;
            from_session(app, &token, Kind::Console).await?
        } else {
            return Err(Error::Unauthorized("Sign in to continue.".into()));
        };
        app.limits.check(&format!("user:{}", principal.user), 1200, 60)?;
        Ok(principal)
    }
}

/// Permissions for an API token such as SCIM. Returns the organization.
pub async fn api_token(app: &App, parts: &Parts, purpose: &str) -> Result<(Uuid, Uuid)> {
    let token = bearer(parts).ok_or(Error::Unauthorized("A token is required.".into()))?;
    let mut tx = db::system(&app.pool).await?;
    let found: Option<(Uuid, Uuid)> = sqlx::query_as(
        "UPDATE api_tokens t SET last_used_at = now() FROM organizations o
         WHERE t.token_hash = $1 AND t.purpose = $2 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now())
           AND o.id = t.org_id AND o.suspended_at IS NULL
         RETURNING t.org_id, t.id",
    )
    .bind(crypto::hash(token))
    .bind(purpose)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    found.ok_or(Error::Unauthorized("This token is not valid.".into()))
}
