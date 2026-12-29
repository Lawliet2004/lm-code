//! Security incidents derived from audit events.

use crate::app::{App, Body, Path, Q};
use crate::audit::{self, Actor};
use crate::db::Tx;
use crate::error::{Error, Result};
use crate::permission::Permission;
use crate::principal::Principal;
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use lmcode_enterprise_core::audit::{AuditEvent, Category, Outcome};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

/// `(kind, severity, title)` for events a security team should see.
fn classify(event: &AuditEvent) -> Option<(&'static str, &'static str, String)> {
    let denied = event.outcome == Outcome::Denied;
    let rule = event.metadata.get("rule").and_then(Value::as_str).unwrap_or("");
    match (event.category, event.action.as_str()) {
        (_, "device.auditGap") => Some(("auditGap", "high", "Audit events are missing from a device".into())),
        (_, "session.refreshReuse") => Some(("tokenReuse", "critical", "A session token was used twice".into())),
        (_, "device.policyFailed") => Some(("policyFailure", "high", "A device could not apply its policy".into())),
        (Category::Dlp, _) if denied => Some(("dlpBlocked", "high", "Sensitive content was blocked".into())),
        (Category::Dlp, _) if event.outcome == Outcome::Redacted => Some(("dlpRedacted", "low", "Sensitive content was removed before sending".into())),
        (Category::FileAccess, _) if denied => Some(("protectedFile", "medium", "Access to a protected file was refused".into())),
        (Category::PolicyViolation, _) if denied && (rule.starts_with("providers.") || rule.starts_with("agents.")) => {
            Some(("unapprovedProvider", "medium", "An unapproved AI provider was requested".into()))
        }
        (Category::PolicyViolation, _) if denied && rule.starts_with("models.") => Some(("unapprovedModel", "low", "An unapproved model was requested".into())),
        (Category::PolicyViolation, _) if denied => Some(("policyViolation", "medium", "An action was refused by policy".into())),
        _ => None,
    }
}

/// Open or extend an incident. Called for every appended event.
pub async fn observe(tx: &mut Tx, org: Uuid, actor: Actor, event: &AuditEvent) -> Result<()> {
    let Some((kind, severity, title)) = classify(event) else { return Ok(()) };
    let detail = event.metadata.get("rule").and_then(Value::as_str).unwrap_or("");
    let fingerprint = lmcode_enterprise_core::canonical::sha256_hex(format!("{kind}/{detail}/{:?}/{:?}", actor.user, actor.device));
    sqlx::query(
        "INSERT INTO incidents (id, org_id, kind, severity, title, fingerprint, user_id, device_id, first_event_id, last_event_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
         ON CONFLICT (org_id, fingerprint) WHERE status <> 'resolved'
         DO UPDATE SET occurrences = incidents.occurrences + 1, last_event_id = excluded.last_event_id, updated_at = now()",
    )
    .bind(Uuid::new_v4()).bind(org).bind(kind).bind(severity).bind(title).bind(fingerprint).bind(actor.user).bind(actor.device).bind(event.id)
    .execute(&mut **tx).await?;
    Ok(())
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Incident {
    id: Uuid,
    kind: String,
    severity: String,
    title: String,
    status: String,
    occurrences: i32,
    user_id: Option<Uuid>,
    user_email: Option<String>,
    device_id: Option<Uuid>,
    device_name: Option<String>,
    first_event_id: Option<Uuid>,
    last_event_id: Option<Uuid>,
    assignee_id: Option<Uuid>,
    assignee_email: Option<String>,
    resolution: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    resolved_at: Option<DateTime<Utc>>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct Filter {
    status: Option<String>,
    severity: Option<String>,
    offset: i64,
    limit: Option<i64>,
}

async fn list(State(app): State<App>, principal: Principal, Q(filter): Q<Filter>) -> Result<Json<Value>> {
    principal.require(Permission::IncidentsRead)?;
    let mut tx = principal.tx(&app).await?;
    let items: Vec<Incident> = sqlx::query_as(
        "SELECT i.id, i.kind, i.severity, i.title, i.status, i.occurrences, i.user_id, u.email AS user_email, i.device_id, d.name AS device_name,
                i.first_event_id, i.last_event_id, i.assignee_id, a.email AS assignee_email, i.resolution, i.created_at, i.updated_at, i.resolved_at
         FROM incidents i LEFT JOIN users u ON u.org_id = i.org_id AND u.id = i.user_id LEFT JOIN users a ON a.org_id = i.org_id AND a.id = i.assignee_id
         LEFT JOIN devices d ON d.org_id = i.org_id AND d.id = i.device_id
         WHERE i.org_id = $1 AND ($2::text IS NULL OR i.status = $2) AND ($3::text IS NULL OR i.severity = $3)
         ORDER BY (i.status = 'resolved'), array_position(ARRAY['critical','high','medium','low'], i.severity), i.updated_at DESC LIMIT $4 OFFSET $5",
    )
    .bind(principal.org).bind(&filter.status).bind(&filter.severity).bind(filter.limit.unwrap_or(50).clamp(1, 200)).bind(filter.offset.max(0))
    .fetch_all(&mut *tx).await?;
    let total: i64 = sqlx::query_scalar("SELECT count(*) FROM incidents WHERE org_id = $1 AND ($2::text IS NULL OR status = $2) AND ($3::text IS NULL OR severity = $3)")
        .bind(principal.org).bind(&filter.status).bind(&filter.severity).fetch_one(&mut *tx).await?;
    Ok(Json(json!({"items": items, "total": total})))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Note {
    change: String,
    note: String,
    author_email: Option<String>,
    created_at: DateTime<Utc>,
}

async fn notes(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Vec<Note>>> {
    principal.require(Permission::IncidentsRead)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(
        sqlx::query_as("SELECT n.change, n.note, u.email AS author_email, n.created_at FROM incident_notes n LEFT JOIN users u ON u.org_id = n.org_id AND u.id = n.author_id WHERE n.org_id = $1 AND n.incident_id = $2 ORDER BY n.id")
            .bind(principal.org).bind(id).fetch_all(&mut *tx).await?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Update {
    status: Option<String>,
    assignee_id: Option<Uuid>,
    #[serde(default)]
    note: String,
}

async fn update(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<Update>) -> Result<Json<Value>> {
    principal.require(Permission::IncidentsManage)?;
    if body.note.len() > 4000 {
        return Err(Error::bad("A note can have at most 4000 characters."));
    }
    if body.status.as_deref() == Some("resolved") && body.note.trim().is_empty() {
        return Err(Error::bad("Describe how the incident was resolved."));
    }
    let mut tx = principal.tx(&app).await?;
    let current: String = sqlx::query_scalar("SELECT status FROM incidents WHERE org_id = $1 AND id = $2 FOR UPDATE").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    let change = match (body.status.as_deref(), body.assignee_id) {
        (Some("open"), _) if current == "resolved" => return Err(Error::conflict("A resolved incident cannot be reopened. A new event opens a new incident.")),
        (Some(status @ ("open" | "acknowledged" | "resolved")), _) => status.to_string(),
        (Some(_), _) => return Err(Error::bad("Choose open, acknowledged or resolved.")),
        (None, Some(_)) => "assigned".into(),
        (None, None) => "note".into(),
    };
    sqlx::query(
        "UPDATE incidents SET status = COALESCE($3, status), assignee_id = COALESCE($4, assignee_id), updated_at = now(),
            resolution = CASE WHEN $3 = 'resolved' THEN $5 ELSE resolution END, resolved_at = CASE WHEN $3 = 'resolved' THEN now() ELSE resolved_at END
         WHERE org_id = $1 AND id = $2",
    )
    .bind(principal.org).bind(id).bind(&body.status).bind(body.assignee_id).bind(&body.note).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO incident_notes (org_id, incident_id, author_id, change, note) VALUES ($1,$2,$3,$4,$5)").bind(principal.org).bind(id).bind(principal.user).bind(&change).bind(&body.note).execute(&mut *tx).await?;
    if let Some(assignee) = body.assignee_id {
        crate::collaboration::notify(&mut tx, principal.org, assignee, "incident", "A security incident was assigned to you", Some("/security-incidents")).await?;
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "incident.update").target(format!("incident:{id}")).with("change", change)).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok": true})))
}

pub fn routes() -> Router<App> {
    Router::new().route("/v1/incidents", get(list)).route("/v1/incidents/{id}", get(notes).patch(update))
}
