//! Deletion requests and evidence for external audits.

use crate::app::{App, Body, Path};
use crate::audit::{self, Actor};
use crate::db::{self, Tx};
use crate::error::{Error, Result};
use crate::organization::settings;
use crate::permission::Permission;
use crate::principal::Principal;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{delete, get};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use lmcode_enterprise_core::audit::{AuditEvent, Category};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Write;
use uuid::Uuid;

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Deletion {
    id: Uuid,
    user_id: Uuid,
    user_email: Option<String>,
    reason: String,
    status: String,
    run_after: DateTime<Utc>,
    completed_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Deletion>>> {
    principal.require(Permission::AuditManage)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(sqlx::query_as("SELECT d.id, d.user_id, u.email AS user_email, d.reason, d.status, d.run_after, d.completed_at, d.created_at FROM deletion_requests d LEFT JOIN users u ON u.org_id = d.org_id AND u.id = d.user_id WHERE d.org_id = $1 ORDER BY d.created_at DESC LIMIT 200").bind(principal.org).fetch_all(&mut *tx).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    user_id: Uuid,
    #[serde(default)]
    reason: String,
}

async fn create(State(app): State<App>, principal: Principal, Body(body): Body<Input>) -> Result<Json<Value>> {
    principal.require(Permission::AuditManage)?;
    let mut tx = principal.tx(&app).await?;
    let status: String = sqlx::query_scalar("SELECT status FROM users WHERE org_id = $1 AND id = $2").bind(principal.org).bind(body.user_id).fetch_one(&mut *tx).await?;
    if status != "deactivated" {
        return Err(Error::conflict("Deactivate this account first."));
    }
    let days = settings(&mut tx, principal.org).await?.deletion_delay_days;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO deletion_requests (id, org_id, user_id, reason, requested_by, run_after) VALUES ($1,$2,$3,$4,$5, now() + make_interval(days => $6))").bind(id).bind(principal.org).bind(body.user_id).bind(body.reason.trim()).bind(principal.user).bind(days as i32).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "deletion.request").target(format!("user:{}", body.user_id)).with("days", days)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id})))
}

async fn cancel(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::AuditManage)?;
    let mut tx = principal.tx(&app).await?;
    if sqlx::query("UPDATE deletion_requests SET status = 'cancelled' WHERE org_id = $1 AND id = $2 AND status = 'scheduled'").bind(principal.org).bind(id).execute(&mut *tx).await?.rows_affected() == 0 {
        return Err(Error::conflict("This request can no longer be cancelled."));
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "deletion.cancel").target(format!("deletion:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Erase a person's data. The audit trail keeps a random ID in place of the
/// person until its own retention ends; without the user row that ID no
/// longer names anyone.
async fn erase(tx: &mut Tx, org: Uuid, user: Uuid) -> Result<()> {
    for sql in [
        "DELETE FROM shares WHERE org_id = $1 AND owner_id = $2",
        "UPDATE usage_records SET user_id = NULL, device_id = NULL WHERE org_id = $1 AND user_id = $2",
        "UPDATE knowledge_documents SET acl = array_remove(acl, 'user:' || $2::text) WHERE org_id = $1 AND acl @> ARRAY['user:' || $2::text]",
        "DELETE FROM policy_assignments WHERE org_id = $1 AND user_id = $2",
        "DELETE FROM role_history WHERE org_id = $1 AND user_id = $2",
        "DELETE FROM users WHERE org_id = $1 AND id = $2",
    ] {
        sqlx::query(sql).bind(org).bind(user).execute(&mut **tx).await?;
    }
    Ok(())
}

pub async fn run_due(app: &App) -> Result<usize> {
    let mut tx = db::system(&app.pool).await?;
    let due: Vec<(Uuid, Uuid, Uuid)> = sqlx::query_as("SELECT id, org_id, user_id FROM deletion_requests WHERE status = 'scheduled' AND run_after < now() ORDER BY run_after LIMIT 20 FOR UPDATE SKIP LOCKED").fetch_all(&mut *tx).await?;
    for (id, org, user) in &due {
        let active: Option<String> = sqlx::query_scalar("SELECT status FROM users WHERE org_id = $1 AND id = $2").bind(org).bind(user).fetch_optional(&mut *tx).await?;
        if active.as_deref().is_some_and(|status| status != "deactivated") {
            sqlx::query("UPDATE deletion_requests SET status = 'cancelled' WHERE id = $1").bind(id).execute(&mut *tx).await?;
            continue;
        }
        erase(&mut tx, *org, *user).await?;
        sqlx::query("UPDATE deletion_requests SET status = 'completed', completed_at = now(), reason = '' WHERE id = $1").bind(id).execute(&mut *tx).await?;
        audit::append(&mut tx, *org, "server", Actor::default(), AuditEvent::new(Category::Administration, "deletion.complete").target(format!("user:{user}"))).await?;
    }
    tx.commit().await?;
    Ok(due.len())
}

/// Configuration and records an auditor asks for, as one archive. It shows
/// how controls are set up. It is not a statement of compliance.
async fn evidence(State(app): State<App>, principal: Principal) -> Result<Response> {
    principal.require(Permission::AuditExport)?;
    let org = principal.org;
    let mut tx = principal.tx(&app).await?;
    let queries = [
        ("organization.json", "SELECT name, slug, settings, policy_revision, created_at FROM organizations WHERE id = $1"),
        ("members-and-roles.json", "SELECT u.id, u.email, u.status, u.source, u.created_at, u.deactivated_at, u.last_seen_at, a.builtin, r.name AS custom_role, a.scope, a.granted_at FROM users u LEFT JOIN role_assignments a ON a.org_id = u.org_id AND a.user_id = u.id LEFT JOIN roles r ON r.org_id = a.org_id AND r.id = a.role_id WHERE u.org_id = $1 ORDER BY u.email"),
        ("custom-roles.json", "SELECT id, name, permissions, created_at FROM roles WHERE org_id = $1 ORDER BY name"),
        ("role-history.json", "SELECT user_id, role, scope, scope_id, change, changed_by, changed_at FROM role_history WHERE org_id = $1 ORDER BY id"),
        ("sign-in.json", "SELECT name, kind, issuer, allowed_domains, provision, require_mfa, enabled FROM auth_connections WHERE org_id = $1 ORDER BY created_at"),
        ("policies.json", "SELECT p.name, p.published_version, v.version, v.document, v.note, v.author_id, v.created_at, v.published_by, v.published_at, v.restored_from FROM policies p JOIN policy_versions v ON v.org_id = p.org_id AND v.policy_id = p.id WHERE p.org_id = $1 ORDER BY p.name, v.version"),
        ("policy-assignments.json", "SELECT p.name, a.scope, a.team_id, a.project_id, a.user_id, a.device_id, a.assigned_at FROM policy_assignments a JOIN policies p ON p.org_id = a.org_id AND p.id = a.policy_id WHERE a.org_id = $1 ORDER BY p.name"),
        ("devices.json", "SELECT id, user_id, name, platform, os_version, app_version, os_managed, enrolled_at, last_seen_at, revoked_at, policy_revision, policy_status FROM devices WHERE org_id = $1 ORDER BY enrolled_at"),
        ("providers.json", "SELECT name, api, base_url, enabled, credential IS NOT NULL AS has_credential FROM providers WHERE org_id = $1 ORDER BY name"),
        ("incidents.json", "SELECT id, kind, severity, title, status, occurrences, resolution, created_at, resolved_at FROM incidents WHERE org_id = $1 ORDER BY created_at"),
        ("deletion-requests.json", "SELECT id, user_id, status, run_after, completed_at, created_at FROM deletion_requests WHERE org_id = $1 ORDER BY created_at"),
        ("event-delivery.json", "SELECT name, format, categories, enabled, last_success_at, failures FROM webhooks WHERE org_id = $1 ORDER BY created_at"),
        ("audit-checkpoints.json", "SELECT seq, hash, signed_at, key_id, signature FROM audit_checkpoints WHERE org_id = $1 ORDER BY seq"),
        ("signing-keys.json", "SELECT key_id, public_key, created_at, retired_at FROM signing_keys WHERE org_id = $1 ORDER BY created_at"),
    ];
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    for (file, sql) in queries {
        let rows: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COALESCE(jsonb_agg(to_jsonb(q)), '[]') FROM ({sql}) q"))).bind(org).fetch_one(&mut *tx).await?;
        files.push((file.into(), serde_json::to_vec_pretty(&rows)?));
    }
    files.push(("audit-verification.json".into(), serde_json::to_vec_pretty(&audit::verify(&mut tx, org).await?)?));
    files.push(("README.txt".into(), format!("LM Code Enterprise evidence export\nOrganization: {org}\nCreated: {}\n\nThis archive shows how controls are configured and what was recorded.\nIt does not certify compliance with any standard or law.\nAudit events are exported separately from the Audit Logs page.\n", Utc::now().to_rfc3339()).into_bytes()));
    audit::record(&mut tx, &principal, AuditEvent::new(Category::DataExport, "evidence.export").with("files", files.len())).await?;
    tx.commit().await?;
    let mut archive = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    let mut manifest = String::new();
    for (file, bytes) in &files {
        manifest.push_str(&format!("{}  {file}\n", lmcode_enterprise_core::canonical::sha256_hex(bytes)));
        archive.start_file(file.as_str(), options).map_err(Error::internal)?;
        archive.write_all(bytes).map_err(Error::internal)?;
    }
    archive.start_file("SHA256SUMS", options).map_err(Error::internal)?;
    archive.write_all(manifest.as_bytes()).map_err(Error::internal)?;
    Ok(audit::download("evidence.zip", "application/zip", archive.finish().map_err(Error::internal)?.into_inner()))
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/deletion-requests", get(list).post(create))
        .route("/v1/deletion-requests/{id}", delete(cancel))
        .route("/v1/evidence", get(evidence))
}
