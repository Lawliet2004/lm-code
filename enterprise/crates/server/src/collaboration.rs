//! Sharing, comments, reviews, shared runs, activity and notifications.

use crate::app::{name, App, Body, Path, Q};
use crate::audit;
use crate::db::Tx;
use crate::error::{Error, Result};
use crate::organization::{open_project, settings};
use crate::permission::Permission;
use crate::policy::{effective, Target};
use crate::principal::Principal;
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use lmcode_enterprise_core::audit::{AuditEvent, Category, Outcome};
use lmcode_enterprise_core::classify::{Level, Subject};
use lmcode_enterprise_core::dlp::{Action, Scanner};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

// --- Helpers for other modules ---------------------------------------------

pub async fn notify(tx: &mut Tx, org: Uuid, user: Uuid, kind: &str, title: &str, link: Option<&str>) -> Result<()> {
    sqlx::query("INSERT INTO notifications (org_id, user_id, kind, title, link) VALUES ($1,$2,$3,$4,$5)").bind(org).bind(user).bind(kind).bind(title.chars().take(300).collect::<String>()).bind(link).execute(&mut **tx).await?;
    Ok(())
}

/// Active people with an organization-wide permission.
pub async fn holders(tx: &mut Tx, org: Uuid, permission: Permission) -> Result<Vec<Uuid>> {
    let builtin: Vec<&str> = crate::permission::BUILTIN.iter().filter(|role| role.permissions.contains(&permission)).map(|role| role.id).collect();
    Ok(sqlx::query_scalar(
        "SELECT DISTINCT a.user_id FROM role_assignments a JOIN users u ON u.org_id = a.org_id AND u.id = a.user_id LEFT JOIN roles r ON r.org_id = a.org_id AND r.id = a.role_id
         WHERE a.org_id = $1 AND a.scope = 'organization' AND u.status = 'active' AND (a.builtin = ANY ($2) OR $3 = ANY (r.permissions))",
    )
    .bind(org).bind(builtin).bind(permission.as_str()).fetch_all(&mut **tx).await?)
}

pub async fn activity(tx: &mut Tx, principal: &Principal, project: Uuid, action: &str, subject: &str, id: Option<Uuid>) -> Result<()> {
    sqlx::query("INSERT INTO activity (org_id, project_id, actor_id, action, subject, subject_id) VALUES ($1,$2,$3,$4,$5,$6)").bind(principal.org).bind(project).bind(principal.user).bind(action).bind(subject.chars().take(200).collect::<String>()).bind(id).execute(&mut **tx).await?;
    Ok(())
}

/// Check an access list: known groups only, all inside this organization.
pub async fn check_audience(tx: &mut Tx, org: Uuid, audience: &[String]) -> Result<Vec<String>> {
    if audience.len() > 200 {
        return Err(Error::bad("Choose at most 200 people and teams."));
    }
    let mut out = Vec::new();
    for entry in audience {
        if entry == "organization" {
            out.push(entry.clone());
            continue;
        }
        let (kind, id) = entry.split_once(':').ok_or(Error::bad("Unknown audience."))?;
        let table = match kind { "user" => "users", "team" => "teams", "project" => "projects", _ => return Err(Error::bad("Unknown audience.")) };
        let id: Uuid = id.parse().map_err(|_| Error::bad("Unknown audience."))?;
        let known: bool = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE org_id = $1 AND id = $2)"))).bind(org).bind(id).fetch_one(&mut **tx).await?;
        if !known {
            return Err(Error::bad("One of the chosen people, teams or projects does not exist."));
        }
        out.push(format!("{kind}:{id}"));
    }
    out.sort();
    out.dedup();
    Ok(out)
}

// --- Shares ----------------------------------------------------------------

/// What may be shared. The shape is closed on purpose: a client cannot attach
/// tool results, file contents or settings that the person did not see.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
enum Payload {
    Conversation { messages: Vec<Message> },
    Artifact { name: String, media_type: String, text: String },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Message {
    role: Role,
    text: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Role {
    User,
    Assistant,
    /// A tool result the person chose to include.
    Tool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewShare {
    title: String,
    payload: Payload,
    audience: Vec<String>,
    project_id: Option<Uuid>,
    expires_in_days: Option<u32>,
    /// May raise the detected level, never lower it.
    classification: Option<Level>,
    /// The person confirmed the warning about what was found.
    #[serde(default)]
    confirmed: bool,
}

async fn create_share(State(app): State<App>, principal: Principal, Body(body): Body<NewShare>) -> Result<Json<Value>> {
    principal.require(Permission::SharingCreate)?;
    app.limits.check(&format!("share:{}", principal.user), 60, 3600)?;
    let mut tx = principal.tx(&app).await?;
    let audience = check_audience(&mut tx, principal.org, &body.audience).await?;
    if audience.is_empty() {
        return Err(Error::bad("Choose who can open this."));
    }
    // Sharing with a team or project you do not belong to would be a way to
    // push content at people outside your own work.
    let mine = principal.audience();
    if let Some(outside) = audience.iter().find(|entry| !entry.starts_with("user:") && !mine.contains(entry)) {
        return Err(Error::Forbidden(format!("You are not part of {}.", outside.split(':').next().unwrap_or("this group"))));
    }
    if let Some(project) = body.project_id {
        open_project(&mut tx, &principal, project).await?;
    }
    let policy = effective(&mut tx, principal.org, Target { user: Some(principal.user), device: principal.device, project: body.project_id }).await?;
    let export = policy.category(lmcode_enterprise_core::policy::ToolCategory::WorkspaceExport);
    if export.denied() {
        return Err(Error::Policy { rule: "tools.categories".into(), message: export.explain() });
    }
    let kind = match body.payload { Payload::Conversation { .. } => "conversation", Payload::Artifact { .. } => "artifact" };
    let mut layers = policy.layers.clone();
    layers.push(crate::resources::credential_rules("confirm")?);
    // The title is visible in notifications, so it is checked as well.
    let mut checked = json!([body.title, &body.payload]);
    let report = Scanner::new(&layers).map_err(Error::Internal)?.scan_json(&mut checked);
    let (title, payload) = (name(checked[0].as_str().unwrap_or_default(), 200)?, checked[1].take());
    let project = body.project_id.map(|id| id.to_string());
    let detectors = report.detectors();
    let level = policy.classify(Subject { project_id: project.as_deref(), detectors: &detectors, ..Default::default() }).max(body.classification.unwrap_or(Level::Public));
    let stop = match report.action {
        Action::Block | Action::RequireApproval => Some(format!("This contains {}. Your organization does not allow sharing it.", report.describe())),
        Action::Confirm | Action::Warn if !body.confirmed => Some(format!("This contains {}. Confirm that you want to share it.", report.describe())),
        _ => None,
    };
    if let Some(message) = stop {
        let needs_confirmation = report.action < Action::Redact;
        if !needs_confirmation {
            audit::record(&mut tx, &principal, AuditEvent::new(Category::Dlp, "share.inspect").outcome(Outcome::Denied).project(project).with("rule", "dlp").with("detectors", json!(report.summary()))).await?;
            tx.commit().await?;
        }
        return Err(Error::Policy { rule: if needs_confirmation { "dlp.confirm" } else { "dlp" }.into(), message });
    }
    if level == Level::Restricted && audience.iter().any(|entry| entry == "organization") {
        return Err(Error::Policy { rule: "classification".into(), message: "Restricted content can only be shared with named people, teams or projects.".into() });
    }
    let limit = settings(&mut tx, principal.org).await?.share_max_days;
    let days = body.expires_in_days.unwrap_or(limit.min(14));
    if !(1..=limit).contains(&days) {
        return Err(Error::bad(format!("Choose an expiry from 1 to {limit} days.")));
    }
    let bytes = serde_json::to_vec(&payload)?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO shares (id, org_id, project_id, kind, title, owner_id, classification, payload, payload_hash, audience, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now() + make_interval(days => $11))")
        .bind(id).bind(principal.org).bind(body.project_id).bind(kind).bind(&title).bind(principal.user).bind(serde_json::to_value(level)?.as_str()).bind(app.sealer.seal(principal.org, "share", &bytes)?)
        .bind(lmcode_enterprise_core::canonical::sha256_hex(&bytes)).bind(&audience).bind(days as i32).execute(&mut *tx).await?;
    for user in audience.iter().filter_map(|entry| entry.strip_prefix("user:")?.parse::<Uuid>().ok()).filter(|id| *id != principal.user) {
        notify(&mut tx, principal.org, user, "share", &format!("{} shared \"{title}\" with you", principal.email), Some(&format!("/shared/{id}"))).await?;
    }
    if let Some(project) = body.project_id {
        activity(&mut tx, &principal, project, "share.created", &title, Some(id)).await?;
    }
    let redacted = report.action == Action::Redact;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Collaboration, "share.create").outcome(if redacted { Outcome::Redacted } else { Outcome::Allowed }).target(format!("share:{id}")).project(project).with("kind", kind).with("audience", json!(audience)).with("classification", json!(level)).with("days", days)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id, "classification": level, "redacted": redacted})))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Share {
    id: Uuid,
    project_id: Option<Uuid>,
    project_name: Option<String>,
    kind: String,
    title: String,
    owner_id: Uuid,
    owner_email: String,
    classification: String,
    audience: Vec<String>,
    created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
    revoked_at: Option<DateTime<Utc>>,
    comments: i64,
    reviews: Value,
}

const SHARE: &str = "SELECT s.id, s.project_id, p.name AS project_name, s.kind, s.title, s.owner_id, u.email AS owner_email, s.classification, s.audience, s.created_at, s.expires_at, s.revoked_at,
        (SELECT count(*) FROM comments c WHERE c.org_id = s.org_id AND c.share_id = s.id AND c.deleted_at IS NULL) AS comments,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('reviewerId', r.reviewer_id, 'email', ru.email, 'status', r.status, 'note', r.note) ORDER BY r.created_at) FROM reviews r JOIN users ru ON ru.org_id = r.org_id AND ru.id = r.reviewer_id WHERE r.org_id = s.org_id AND r.share_id = s.id), '[]') AS reviews
     FROM shares s JOIN users u ON u.org_id = s.org_id AND u.id = s.owner_id LEFT JOIN projects p ON p.org_id = s.org_id AND p.id = s.project_id
     WHERE s.org_id = $1 AND (s.owner_id = $2 OR (s.audience && $3 AND s.revoked_at IS NULL AND s.expires_at > now()))";

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ShareFilter {
    project_id: Option<Uuid>,
}

async fn shares(State(app): State<App>, principal: Principal, Q(filter): Q<ShareFilter>) -> Result<Json<Vec<Share>>> {
    principal.require(Permission::SharingRead)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(sqlx::query_as(sqlx::AssertSqlSafe(format!("{SHARE} AND ($4::uuid IS NULL OR s.project_id = $4) ORDER BY s.created_at DESC LIMIT 200"))).bind(principal.org).bind(principal.user).bind(principal.audience()).bind(filter.project_id).fetch_all(&mut *tx).await?))
}

/// A share the caller may open right now.
async fn visible(tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<Share> {
    principal.require(Permission::SharingRead)?;
    let share: Share = sqlx::query_as(sqlx::AssertSqlSafe(format!("{SHARE} AND s.id = $4"))).bind(principal.org).bind(principal.user).bind(principal.audience()).bind(id).fetch_one(&mut **tx).await?;
    Ok(share)
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Comment {
    id: Uuid,
    author_id: Uuid,
    author_email: String,
    body: String,
    mentions: Vec<Uuid>,
    created_at: DateTime<Utc>,
}

async fn open_share(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Value>> {
    let mut tx = principal.tx(&app).await?;
    let share = visible(&mut tx, &principal, id).await?;
    let sealed: Option<Vec<u8>> = sqlx::query_scalar("SELECT payload FROM shares WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    let payload: Option<Value> = sealed.map(|sealed| app.sealer.open(principal.org, "share", &sealed)).transpose()?.map(|bytes| serde_json::from_slice(&bytes)).transpose()?;
    let comments: Vec<Comment> = sqlx::query_as("SELECT c.id, c.author_id, u.email AS author_email, c.body, c.mentions, c.created_at FROM comments c JOIN users u ON u.org_id = c.org_id AND u.id = c.author_id WHERE c.org_id = $1 AND c.share_id = $2 AND c.deleted_at IS NULL ORDER BY c.created_at").bind(principal.org).bind(id).fetch_all(&mut *tx).await?;
    if share.owner_id != principal.user {
        audit::record(&mut tx, &principal, AuditEvent::new(Category::Collaboration, "share.open").outcome(Outcome::Allowed).target(format!("share:{id}"))).await?;
        tx.commit().await?;
    }
    Ok(Json(json!({"share": share, "payload": payload, "comments": comments})))
}

async fn revoke_share(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    let mut tx = principal.tx(&app).await?;
    let owner: Uuid = sqlx::query_scalar("SELECT owner_id FROM shares WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    if owner != principal.user && !principal.can(Permission::IncidentsManage) {
        return Err(Error::NotFound);
    }
    // The content goes with the access.
    sqlx::query("UPDATE shares SET revoked_at = COALESCE(revoked_at, now()), payload = NULL WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Collaboration, "share.revoke").target(format!("share:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Remove the content of expired shares.
pub async fn expire(tx: &mut Tx) -> Result<u64> {
    Ok(sqlx::query("UPDATE shares SET payload = NULL WHERE expires_at < now() AND payload IS NOT NULL").execute(&mut **tx).await?.rows_affected())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewComment {
    body: String,
    #[serde(default)]
    mentions: Vec<Uuid>,
}

/// Whether another person can open the share, so a mention or a review
/// request does not reveal its title to someone without access.
async fn can_open(tx: &mut Tx, org: Uuid, share: &Share, user: Uuid) -> Result<bool> {
    if user == share.owner_id {
        return Ok(true);
    }
    match crate::principal::load(tx, org, user, crate::principal::Kind::Console).await {
        Ok(person) => Ok(person.audience().iter().any(|entry| share.audience.contains(entry))),
        Err(Error::Unauthorized(_)) => Ok(false),
        Err(error) => Err(error),
    }
}

async fn comment(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<NewComment>) -> Result<Json<Value>> {
    let mut tx = principal.tx(&app).await?;
    let share = visible(&mut tx, &principal, id).await?;
    let policy = effective(&mut tx, principal.org, Target { user: Some(principal.user), device: principal.device, project: share.project_id }).await?;
    let mut text = json!(body.body.trim());
    let mut layers = policy.layers.clone();
    layers.push(crate::resources::credential_rules("block")?);
    let report = Scanner::new(&layers).map_err(Error::Internal)?.scan_json(&mut text);
    if report.action > Action::Redact {
        return Err(Error::Policy { rule: "dlp".into(), message: format!("This comment contains {}. Your organization does not allow sharing it.", report.describe()) });
    }
    let mentions: Vec<Uuid> = body.mentions.into_iter().take(20).collect();
    for user in &mentions {
        if !can_open(&mut tx, principal.org, &share, *user).await? {
            return Err(Error::bad("You can only mention people who can open this item."));
        }
    }
    let comment = Uuid::new_v4();
    sqlx::query("INSERT INTO comments (id, org_id, share_id, author_id, body, mentions) VALUES ($1,$2,$3,$4,$5,$6)").bind(comment).bind(principal.org).bind(id).bind(principal.user).bind(text.as_str().unwrap_or_default()).bind(&mentions).execute(&mut *tx).await?;
    let link = format!("/shared/{id}");
    for user in mentions.iter().filter(|user| **user != principal.user) {
        notify(&mut tx, principal.org, *user, "mention", &format!("{} mentioned you in \"{}\"", principal.email, share.title), Some(&link)).await?;
    }
    if share.owner_id != principal.user && !mentions.contains(&share.owner_id) {
        notify(&mut tx, principal.org, share.owner_id, "comment", &format!("{} commented on \"{}\"", principal.email, share.title), Some(&link)).await?;
    }
    if let Some(project) = share.project_id {
        activity(&mut tx, &principal, project, "comment.added", &share.title, Some(id)).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"id": comment})))
}

async fn delete_comment(State(app): State<App>, principal: Principal, Path((_, id)): Path<(Uuid, Uuid)>) -> Result<StatusCode> {
    let mut tx = principal.tx(&app).await?;
    let changed = sqlx::query("UPDATE comments SET deleted_at = now(), body = '(deleted)' WHERE org_id = $1 AND id = $2 AND author_id = $3 AND deleted_at IS NULL").bind(principal.org).bind(id).bind(principal.user).execute(&mut *tx).await?;
    tx.commit().await?;
    if changed.rows_affected() == 0 { Err(Error::NotFound) } else { Ok(StatusCode::NO_CONTENT) }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReviewRequest {
    reviewer_id: Uuid,
}

async fn request_review(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<ReviewRequest>) -> Result<StatusCode> {
    let mut tx = principal.tx(&app).await?;
    let share = visible(&mut tx, &principal, id).await?;
    if share.owner_id != principal.user {
        return Err(Error::Forbidden("Only the person who shared this can ask for a review.".into()));
    }
    if body.reviewer_id == principal.user || !can_open(&mut tx, principal.org, &share, body.reviewer_id).await? {
        return Err(Error::bad("Choose another person who can open this item."));
    }
    sqlx::query("INSERT INTO reviews (id, org_id, share_id, requester_id, reviewer_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (share_id, reviewer_id) DO UPDATE SET status = 'pending', note = '', decided_at = NULL").bind(Uuid::new_v4()).bind(principal.org).bind(id).bind(principal.user).bind(body.reviewer_id).execute(&mut *tx).await?;
    notify(&mut tx, principal.org, body.reviewer_id, "review", &format!("{} asked you to review \"{}\"", principal.email, share.title), Some(&format!("/shared/{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReviewDecision {
    status: String,
    #[serde(default)]
    note: String,
}

async fn decide_review(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<ReviewDecision>) -> Result<StatusCode> {
    if !matches!(body.status.as_str(), "approved" | "changesRequested") {
        return Err(Error::bad("Choose approved or changesRequested."));
    }
    let mut tx = principal.tx(&app).await?;
    let share = visible(&mut tx, &principal, id).await?;
    let changed = sqlx::query("UPDATE reviews SET status = $4, note = $5, decided_at = now() WHERE org_id = $1 AND share_id = $2 AND reviewer_id = $3").bind(principal.org).bind(id).bind(principal.user).bind(&body.status).bind(body.note.chars().take(4000).collect::<String>()).execute(&mut *tx).await?;
    if changed.rows_affected() == 0 {
        return Err(Error::Forbidden("Nobody asked you to review this item.".into()));
    }
    notify(&mut tx, principal.org, share.owner_id, "review", &format!("{} reviewed \"{}\"", principal.email, share.title), Some(&format!("/shared/{id}"))).await?;
    if let Some(project) = share.project_id {
        activity(&mut tx, &principal, project, "review.decided", &share.title, Some(id)).await?;
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Collaboration, "review.decide").target(format!("share:{id}")).with("status", body.status)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Projects: activity and shared runs ------------------------------------

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct ActivityRow {
    id: i64,
    actor_email: Option<String>,
    action: String,
    subject: String,
    subject_id: Option<Uuid>,
    created_at: DateTime<Utc>,
}

async fn project_activity(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Vec<ActivityRow>>> {
    let mut tx = principal.tx(&app).await?;
    open_project(&mut tx, &principal, id).await?;
    Ok(Json(sqlx::query_as("SELECT a.id, u.email AS actor_email, a.action, a.subject, a.subject_id, a.created_at FROM activity a LEFT JOIN users u ON u.org_id = a.org_id AND u.id = a.actor_id WHERE a.org_id = $1 AND a.project_id = $2 ORDER BY a.id DESC LIMIT 100").bind(principal.org).bind(id).fetch_all(&mut *tx).await?))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Run {
    id: Uuid,
    title: String,
    status: String,
    resource_id: Option<Uuid>,
    resource_name: Option<String>,
    resource_version: Option<i32>,
    requested_by_email: String,
    executed_by_email: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

async fn runs(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Vec<Run>>> {
    let mut tx = principal.tx(&app).await?;
    open_project(&mut tx, &principal, id).await?;
    Ok(Json(
        sqlx::query_as("SELECT w.id, w.title, w.status, w.resource_id, r.name AS resource_name, w.resource_version, u.email AS requested_by_email, e.email AS executed_by_email, w.created_at, w.updated_at
             FROM workflow_runs w JOIN users u ON u.org_id = w.org_id AND u.id = w.requested_by LEFT JOIN users e ON e.org_id = w.org_id AND e.id = w.executed_by LEFT JOIN resources r ON r.org_id = w.org_id AND r.id = w.resource_id
             WHERE w.org_id = $1 AND w.project_id = $2 ORDER BY w.created_at DESC LIMIT 200")
            .bind(principal.org).bind(id).fetch_all(&mut *tx).await?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewRun {
    title: String,
    resource_id: Option<Uuid>,
}

/// Ask the project to run a published workflow. The server never runs it: a
/// member starts it on a device, where their own policy and approvals apply.
async fn request_run(State(app): State<App>, principal: Principal, Path(project): Path<Uuid>, Body(body): Body<NewRun>) -> Result<Json<Value>> {
    let mut tx = principal.tx(&app).await?;
    open_project(&mut tx, &principal, project).await?;
    principal.require(Permission::SharingCreate)?;
    let version: Option<i32> = match body.resource_id {
        Some(resource) => Some(crate::resources::published(&mut tx, &principal, resource).await?.ok_or(Error::bad("This workflow is not published."))?),
        None => None,
    };
    let id = Uuid::new_v4();
    let title = name(&body.title, 200)?;
    sqlx::query("INSERT INTO workflow_runs (id, org_id, project_id, resource_id, resource_version, title, status, requested_by) VALUES ($1,$2,$3,$4,$5,$6,'requested',$7)").bind(id).bind(principal.org).bind(project).bind(body.resource_id).bind(version).bind(&title).bind(principal.user).execute(&mut *tx).await?;
    activity(&mut tx, &principal, project, "run.requested", &title, Some(id)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RunStatus {
    status: String,
}

async fn update_run(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<RunStatus>) -> Result<StatusCode> {
    let mut tx = principal.tx(&app).await?;
    let (project, title, status, executed): (Uuid, String, String, Option<Uuid>) = sqlx::query_as("SELECT project_id, title, status, executed_by FROM workflow_runs WHERE org_id = $1 AND id = $2 FOR UPDATE").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    open_project(&mut tx, &principal, project).await?;
    principal.require(Permission::SharingCreate)?;
    let valid = match (status.as_str(), body.status.as_str()) {
        ("requested", "running" | "cancelled") => true,
        ("running", "succeeded" | "failed" | "cancelled") => executed == Some(principal.user),
        _ => false,
    };
    if !valid {
        return Err(Error::conflict("Someone else runs this workflow, or it has already finished."));
    }
    sqlx::query("UPDATE workflow_runs SET status = $3, updated_at = now(), executed_by = CASE WHEN $3 = 'running' THEN $4 ELSE executed_by END WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).bind(&body.status).bind(principal.user).execute(&mut *tx).await?;
    activity(&mut tx, &principal, project, &format!("run.{}", body.status), &title, Some(id)).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Collaboration, "run.update").project(Some(project.to_string())).target(format!("run:{id}")).with("status", body.status)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Notifications ---------------------------------------------------------

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Notification {
    id: i64,
    kind: String,
    title: String,
    link: Option<String>,
    created_at: DateTime<Utc>,
    read_at: Option<DateTime<Utc>>,
}

async fn notifications(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Notification>>> {
    let mut tx = principal.tx(&app).await?;
    Ok(Json(sqlx::query_as("SELECT id, kind, title, link, created_at, read_at FROM notifications WHERE org_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT 100").bind(principal.org).bind(principal.user).fetch_all(&mut *tx).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MarkRead {
    through: i64,
}

async fn mark_read(State(app): State<App>, principal: Principal, Body(body): Body<MarkRead>) -> Result<StatusCode> {
    let mut tx = principal.tx(&app).await?;
    sqlx::query("UPDATE notifications SET read_at = now() WHERE org_id = $1 AND user_id = $2 AND id <= $3 AND read_at IS NULL").bind(principal.org).bind(principal.user).bind(body.through).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/shares", get(shares).post(create_share))
        .route("/v1/shares/{id}", get(open_share).delete(revoke_share))
        .route("/v1/shares/{id}/comments", post(comment))
        .route("/v1/shares/{id}/comments/{comment}", delete(delete_comment))
        .route("/v1/shares/{id}/reviews", post(request_review).put(decide_review))
        .route("/v1/projects/{id}/activity", get(project_activity))
        .route("/v1/projects/{id}/runs", get(runs).post(request_run))
        .route("/v1/runs/{id}", put(update_run))
        .route("/v1/notifications", get(notifications))
        .route("/v1/notifications/read", post(mark_read))
}
