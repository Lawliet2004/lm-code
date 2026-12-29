//! The organization's audit trail: append, search, export and verify.

use crate::app::{App, Body, Q};
use crate::crypto;
use crate::db::{self, Tx};
use crate::error::{Error, Result};
use crate::permission::Permission;
use crate::principal::Principal;
use axum::extract::State;
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, TimeZone, Utc};
use lmcode_enterprise_core::audit::{self as chain, AuditEvent, Category, Outcome};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

/// Who caused an event. Taken from the session, never from the event itself.
#[derive(Clone, Copy, Debug, Default)]
pub struct Actor {
    pub user: Option<Uuid>,
    pub device: Option<Uuid>,
}

impl From<&Principal> for Actor {
    fn from(principal: &Principal) -> Self {
        Self { user: Some(principal.user), device: principal.device }
    }
}

/// Add an event to the chain inside the caller's transaction, so a change and
/// its record are stored together or not at all. Returns false for a repeat.
pub async fn append(tx: &mut Tx, org: Uuid, source: &str, actor: Actor, event: AuditEvent) -> Result<bool> {
    let event = event.sanitize();
    // The lock orders writers of one organization. Others are not affected.
    let (seq, previous): (i64, String) = sqlx::query_as("SELECT seq, hash FROM audit_heads WHERE org_id = $1 FOR UPDATE").bind(org).fetch_one(&mut **tx).await?;
    let repeated: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM audit_events WHERE org_id = $1 AND id = $2)").bind(org).bind(event.id).fetch_one(&mut **tx).await?;
    if repeated {
        return Ok(false);
    }
    let seq = seq + 1;
    let now = Utc::now().timestamp_millis();
    // A device clock can be wrong, but never by enough to hide an event.
    let occurred = event.occurred_at.clamp(now - 90 * 86_400_000, now + 300_000);
    let record = json!({
        "organizationId": org, "seq": seq, "id": event.id, "occurredAt": occurred, "receivedAt": now, "source": source,
        "userId": actor.user, "deviceId": actor.device, "projectId": event.project_id, "category": event.category,
        "action": event.action, "outcome": event.outcome, "execution": event.execution, "target": event.target,
        "policyId": event.policy_id, "policyVersion": event.policy_version, "correlationId": event.correlation_id,
        "metadata": event.metadata,
    });
    let text = lmcode_enterprise_core::canonical::to_string(&record);
    let hash = chain::link_text(&previous, &text);
    let time = |millis: i64| Utc.timestamp_millis_opt(millis).single().ok_or(Error::internal("timestamp out of range"));
    sqlx::query(
        "INSERT INTO audit_events (org_id, seq, id, occurred_at, received_at, source, user_id, device_id, project_id, category, action,
            outcome, execution, target, policy_id, policy_version, correlation_id, metadata, record, hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)",
    )
    .bind(org).bind(seq).bind(event.id).bind(time(occurred)?).bind(time(now)?).bind(source)
    .bind(actor.user).bind(actor.device).bind(&event.project_id).bind(event.category.as_str()).bind(&event.action)
    .bind(event.outcome.as_str()).bind(&event.execution).bind(&event.target).bind(&event.policy_id).bind(event.policy_version)
    .bind(&event.correlation_id).bind(Value::Object(event.metadata.clone())).bind(&text).bind(&hash)
    .execute(&mut **tx).await?;
    sqlx::query("UPDATE audit_heads SET seq = $2, hash = $3 WHERE org_id = $1").bind(org).bind(seq).bind(&hash).execute(&mut **tx).await?;
    crate::incidents::observe(tx, org, actor, &event).await?;
    Ok(true)
}

/// Record something a signed-in person did on the server.
pub async fn record(tx: &mut Tx, principal: &Principal, event: AuditEvent) -> Result<()> {
    append(tx, principal.org, "server", principal.into(), event).await.map(drop)
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct EventRow {
    pub seq: i64,
    pub id: Uuid,
    pub occurred_at: DateTime<Utc>,
    pub received_at: DateTime<Utc>,
    pub source: String,
    pub user_id: Option<Uuid>,
    pub user_email: Option<String>,
    pub device_id: Option<Uuid>,
    pub device_name: Option<String>,
    pub project_id: Option<String>,
    pub category: String,
    pub action: String,
    pub outcome: String,
    pub execution: Option<String>,
    pub target: Option<String>,
    pub policy_id: Option<String>,
    pub policy_version: Option<i32>,
    pub correlation_id: Option<String>,
    pub metadata: Value,
    pub hash: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Filter {
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
    pub category: Option<String>,
    pub outcome: Option<String>,
    pub user_id: Option<Uuid>,
    pub device_id: Option<Uuid>,
    pub action: Option<String>,
    pub correlation_id: Option<String>,
    /// Matches the action, target and user.
    pub search: Option<String>,
    /// Return events older than this sequence number.
    pub before: Option<i64>,
    pub limit: Option<i64>,
    pub format: Option<String>,
}

const SELECT: &str = "SELECT e.seq, e.id, e.occurred_at, e.received_at, e.source, e.user_id, u.email AS user_email, e.device_id,
        d.name AS device_name, e.project_id, e.category, e.action, e.outcome, e.execution, e.target, e.policy_id,
        e.policy_version, e.correlation_id, e.metadata, e.hash
     FROM audit_events e
     LEFT JOIN users u ON u.org_id = e.org_id AND u.id = e.user_id
     LEFT JOIN devices d ON d.org_id = e.org_id AND d.id = e.device_id
     WHERE e.org_id = $1";

async fn search(tx: &mut Tx, org: Uuid, filter: &Filter, limit: i64) -> Result<Vec<EventRow>> {
    let sql = format!(
        "{SELECT} AND ($2::timestamptz IS NULL OR e.occurred_at >= $2) AND ($3::timestamptz IS NULL OR e.occurred_at < $3)
           AND ($4::text IS NULL OR e.category = $4) AND ($5::text IS NULL OR e.outcome = $5)
           AND ($6::uuid IS NULL OR e.user_id = $6) AND ($7::uuid IS NULL OR e.device_id = $7)
           AND ($8::text IS NULL OR e.action = $8) AND ($9::text IS NULL OR e.correlation_id = $9)
           AND ($10::text IS NULL OR e.action ILIKE $10 OR e.target ILIKE $10 OR u.email ILIKE $10)
           AND ($11::bigint IS NULL OR e.seq < $11)
         ORDER BY e.seq DESC LIMIT $12"
    );
    let like = filter.search.as_ref().map(|text| format!("%{}%", text.replace(['%', '_', '\\'], "")));
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(org).bind(filter.from).bind(filter.to).bind(&filter.category).bind(&filter.outcome).bind(filter.user_id)
        .bind(filter.device_id).bind(&filter.action).bind(&filter.correlation_id).bind(like).bind(filter.before).bind(limit)
        .fetch_all(&mut **tx).await?)
}

async fn list(State(app): State<App>, principal: Principal, Q(filter): Q<Filter>) -> Result<Json<Value>> {
    principal.require(Permission::AuditRead)?;
    let limit = filter.limit.unwrap_or(50).clamp(1, 200);
    let mut tx = principal.tx(&app).await?;
    let mut events = search(&mut tx, principal.org, &filter, limit + 1).await?;
    let more = events.len() as i64 > limit;
    events.truncate(limit as usize);
    let next = more.then(|| events.last().map(|event| event.seq)).flatten();
    Ok(Json(json!({"events": events, "nextBefore": next})))
}

const EXPORT_LIMIT: i64 = 50_000;

/// Spreadsheet programs run a cell that starts with these characters.
pub fn csv_safe(value: &str) -> String {
    if value.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{value}")
    } else {
        value.to_string()
    }
}

pub fn download(name: &str, kind: &'static str, bytes: Vec<u8>) -> Response {
    ([(header::CONTENT_TYPE, kind.to_string()), (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\""))], bytes).into_response()
}

async fn export(State(app): State<App>, principal: Principal, Q(filter): Q<Filter>) -> Result<Response> {
    principal.require(Permission::AuditExport)?;
    let mut tx = principal.tx(&app).await?;
    let events = search(&mut tx, principal.org, &filter, EXPORT_LIMIT).await?;
    let format = filter.format.as_deref().unwrap_or("csv");
    record(&mut tx, &principal, AuditEvent::new(Category::DataExport, "audit.export").with("format", format).with("count", events.len())).await?;
    tx.commit().await?;
    match format {
        "json" => Ok(download("audit-events.json", "application/json", serde_json::to_vec_pretty(&json!({"events": events, "truncated": events.len() as i64 == EXPORT_LIMIT}))?)),
        "csv" => {
            let mut writer = csv::Writer::from_writer(Vec::new());
            let header = ["seq", "id", "occurredAt", "receivedAt", "source", "user", "device", "project", "category", "action", "outcome", "execution", "target", "policy", "policyVersion", "correlationId", "metadata", "hash"];
            writer.write_record(header).map_err(Error::internal)?;
            for event in events {
                let text = |value: Option<String>| csv_safe(&value.unwrap_or_default());
                writer
                    .write_record([
                        event.seq.to_string(), event.id.to_string(), event.occurred_at.to_rfc3339(), event.received_at.to_rfc3339(), event.source,
                        text(event.user_email.or(event.user_id.map(|id| id.to_string()))), text(event.device_name), text(event.project_id),
                        event.category, csv_safe(&event.action), event.outcome, text(event.execution), text(event.target), text(event.policy_id),
                        event.policy_version.map(|v| v.to_string()).unwrap_or_default(), text(event.correlation_id), csv_safe(&event.metadata.to_string()), event.hash,
                    ])
                    .map_err(Error::internal)?;
            }
            Ok(download("audit-events.csv", "text/csv; charset=utf-8", writer.into_inner().map_err(Error::internal)?))
        }
        _ => Err(Error::bad("Choose csv or json.")),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Verification {
    pub ok: bool,
    pub checked: i64,
    /// First sequence number whose stored data does not match its hash.
    pub broken_at: Option<i64>,
    pub from_seq: i64,
    pub to_seq: i64,
    /// Signed checkpoints that match the chain.
    pub checkpoints: i64,
}

/// Recompute the chain and compare it with the signed checkpoints.
pub async fn verify(tx: &mut Tx, org: Uuid) -> Result<Verification> {
    let (head, head_hash, pruned, pruned_hash): (i64, String, i64, String) =
        sqlx::query_as("SELECT seq, hash, pruned_seq, pruned_hash FROM audit_heads WHERE org_id = $1").bind(org).fetch_one(&mut **tx).await?;
    let checkpoints: Vec<(i64, String, DateTime<Utc>, String, String)> =
        sqlx::query_as("SELECT c.seq, c.hash, c.signed_at, k.public_key, c.signature FROM audit_checkpoints c JOIN signing_keys k ON k.org_id = c.org_id AND k.key_id = c.key_id WHERE c.org_id = $1 AND c.seq > $2 ORDER BY c.seq")
            .bind(org).bind(pruned).fetch_all(&mut **tx).await?;
    let mut signed = checkpoints.into_iter().peekable();
    let mut result = Verification { ok: true, checked: 0, broken_at: None, from_seq: pruned + 1, to_seq: head, checkpoints: 0 };
    let (mut previous, mut position) = (pruned_hash, pruned);
    loop {
        type Row = (i64, String, String, String, String, String, Option<Uuid>, Value);
        let rows: Vec<Row> = sqlx::query_as("SELECT seq, record, hash, category, action, outcome, user_id, metadata FROM audit_events WHERE org_id = $1 AND seq > $2 ORDER BY seq LIMIT 2000")
            .bind(org).bind(position).fetch_all(&mut **tx).await?;
        if rows.is_empty() {
            break;
        }
        for (seq, record, hash, category, action, outcome, user, metadata) in rows {
            let parsed: Value = serde_json::from_str(&record).unwrap_or_default();
            // The searchable columns must agree with the hashed text.
            let same = parsed["category"] == category && parsed["action"] == action && parsed["outcome"] == outcome && parsed["userId"] == json!(user) && parsed["metadata"] == metadata && parsed["seq"] == seq;
            if seq != position + 1 || !same || chain::link_text(&previous, &record) != hash {
                result.ok = false;
                result.broken_at = Some(position + 1);
                return Ok(result);
            }
            while let Some((_, expected, at, key, signature)) = signed.next_if(|(at_seq, ..)| *at_seq == seq) {
                let trusted = lmcode_enterprise_core::bundle::TrustedKey { key_id: String::new(), public_key: key };
                if expected != hash || !lmcode_enterprise_core::bundle::verify_bytes(&trusted, checkpoint_text(org, seq, &expected, at).as_bytes(), &signature) {
                    result.ok = false;
                    result.broken_at = Some(seq);
                    return Ok(result);
                }
                result.checkpoints += 1;
            }
            (previous, position) = (hash, seq);
            result.checked += 1;
        }
    }
    // Cutting events off the end leaves the head or a checkpoint behind.
    if position != head || previous != head_hash || signed.peek().is_some() {
        result.ok = false;
        result.broken_at = Some(position + 1);
    }
    Ok(result)
}

pub fn checkpoint_text(org: Uuid, seq: i64, hash: &str, at: DateTime<Utc>) -> String {
    format!("lmcode.audit-checkpoint/1\n{org}\n{seq}\n{hash}\n{}", at.timestamp())
}

/// Sign the current end of the chain. Publishing checkpoints through event
/// delivery gives another system proof of what the trail contained.
pub async fn checkpoint(app: &App, org: Uuid) -> Result<()> {
    let mut tx = db::tenant(&app.pool, org).await?;
    let (seq, hash): (i64, String) = sqlx::query_as("SELECT seq, hash FROM audit_heads WHERE org_id = $1 FOR UPDATE").bind(org).fetch_one(&mut *tx).await?;
    let last: i64 = sqlx::query_scalar("SELECT COALESCE(max(seq), 0) FROM audit_checkpoints WHERE org_id = $1").bind(org).fetch_one(&mut *tx).await?;
    // The event below follows every checkpoint. Alone it is nothing new.
    if seq == 0 || (last > 0 && seq <= last + 1) {
        return Ok(());
    }
    let signer = crate::policy::signer(app, &mut tx, org).await?;
    let at = Utc.timestamp_opt(Utc::now().timestamp(), 0).single().ok_or(Error::internal("clock"))?;
    let signature = signer.sign_bytes(checkpoint_text(org, seq, &hash, at).as_bytes());
    sqlx::query("INSERT INTO audit_checkpoints (org_id, seq, hash, signed_at, key_id, signature) VALUES ($1,$2,$3,$4,$5,$6)")
        .bind(org).bind(seq).bind(&hash).bind(at).bind(&signer.key_id).bind(&signature)
        .execute(&mut *tx).await?;
    let event = AuditEvent::new(Category::Administration, "audit.checkpoint")
        .with("seq", seq).with("hash", hash).with("signedAt", at.timestamp()).with("keyId", signer.key_id.as_str()).with("signature", signature);
    append(&mut tx, org, "server", Default::default(), event).await?;
    tx.commit().await?;
    Ok(())
}

async fn verify_route(State(app): State<App>, principal: Principal) -> Result<Json<Verification>> {
    principal.require(Permission::AuditRead)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(verify(&mut tx, principal.org).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Ingest {
    events: Vec<DeviceEvent>,
    /// Events still waiting on the device.
    #[serde(default)]
    backlog: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceEvent {
    /// Position in the device's own queue, used to notice missing events.
    device_seq: i64,
    #[serde(flatten)]
    event: AuditEvent,
}

async fn ingest(State(app): State<App>, principal: Principal, Body(body): Body<Ingest>) -> Result<Json<Value>> {
    let device = principal.device.ok_or(Error::Forbidden("Only a registered device can upload events.".into()))?;
    if body.events.len() > 500 {
        return Err(Error::TooLarge);
    }
    let mut tx = principal.tx(&app).await?;
    let last: i64 = sqlx::query_scalar("SELECT last_audit_seq FROM devices WHERE org_id = $1 AND id = $2 FOR UPDATE").bind(principal.org).bind(device).fetch_one(&mut *tx).await?;
    let (mut accepted, mut rejected, mut expected) = (Vec::new(), Vec::new(), last);
    for item in body.events {
        if !item.event.category.from_device() || item.event.action.is_empty() {
            rejected.push(item.event.id);
            continue;
        }
        if item.device_seq > expected + 1 {
            let gap = AuditEvent::new(Category::Device, "device.auditGap").outcome(Outcome::None).target(format!("device:{device}")).with("missing", item.device_seq - expected - 1);
            append(&mut tx, principal.org, "server", (&principal).into(), gap).await?;
        }
        expected = expected.max(item.device_seq);
        let (id, mut event) = (item.event.id, item.event);
        event.metadata.insert("deviceSeq".into(), json!(item.device_seq));
        append(&mut tx, principal.org, "device", (&principal).into(), event).await?;
        accepted.push(id);
    }
    sqlx::query("UPDATE devices SET last_audit_seq = $3, audit_backlog = $4 WHERE org_id = $1 AND id = $2").bind(principal.org).bind(device).bind(expected).bind(body.backlog.max(0)).execute(&mut *tx).await?;
    tx.commit().await?;
    app.metrics.add("audit_events_ingested", accepted.len() as u64);
    Ok(Json(json!({"accepted": accepted, "rejected": rejected})))
}

/// Cursor-based feed for a SIEM that pulls.
async fn stream(State(app): State<App>, parts: axum::http::request::Parts) -> Result<Json<Value>> {
    #[derive(Deserialize)]
    struct Cursor {
        after: Option<i64>,
        limit: Option<i64>,
    }
    let (org, _) = crate::principal::api_token(&app, &parts, "siem").await?;
    let cursor: Cursor = axum::extract::Query::try_from_uri(&parts.uri).map(|query| query.0).map_err(|_| Error::bad("Use after and limit."))?;
    let after = cursor.after.unwrap_or(0);
    let mut tx = db::tenant(&app.pool, org).await?;
    let sql = format!("{SELECT} AND e.seq > $2 ORDER BY e.seq LIMIT $3");
    let events: Vec<EventRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql)).bind(org).bind(after).bind(cursor.limit.unwrap_or(500).clamp(1, 1000)).fetch_all(&mut *tx).await?;
    let next = events.last().map_or(after, |event| event.seq);
    Ok(Json(json!({"events": events, "next": next})))
}

/// Events after a position, for webhook delivery.
pub async fn after(tx: &mut Tx, org: Uuid, seq: i64, limit: i64) -> Result<Vec<EventRow>> {
    let sql = format!("{SELECT} AND e.seq > $2 ORDER BY e.seq LIMIT $3");
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(sql)).bind(org).bind(seq).bind(limit).fetch_all(&mut **tx).await?)
}

/// Start the chain of a new organization.
pub async fn initialize(tx: &mut Tx, org: Uuid) -> Result<()> {
    // A random start ties the chain to this organization.
    let start = crypto::hash(&crypto::token("chain")?);
    sqlx::query("INSERT INTO audit_heads (org_id, hash, pruned_hash) VALUES ($1, $2, $2)").bind(org).bind(start).execute(&mut **tx).await?;
    Ok(())
}

/// Remove events older than the retention period. The chain stays verifiable
/// from the last removed event.
pub async fn prune(app: &App, org: Uuid, days: i64) -> Result<u64> {
    let mut tx = db::tenant(&app.pool, org).await?;
    let last: Option<(i64, String)> = sqlx::query_as(
        "SELECT e.seq, e.hash FROM audit_events e WHERE e.org_id = $1 AND e.received_at < now() - make_interval(days => $2)
           AND e.seq <= COALESCE((SELECT min(cursor_seq) FROM webhooks WHERE org_id = $1 AND enabled), e.seq)
         ORDER BY e.seq DESC LIMIT 1",
    )
    .bind(org).bind(days as i32).fetch_optional(&mut *tx).await?;
    let Some((seq, hash)) = last else { return Ok(0) };
    sqlx::query("SELECT set_config('app.audit_prune', 'on', true)").execute(&mut *tx).await?;
    let removed = sqlx::query("DELETE FROM audit_events WHERE org_id = $1 AND seq <= $2").bind(org).bind(seq).execute(&mut *tx).await?.rows_affected();
    sqlx::query("SELECT set_config('app.audit_prune', 'off', true)").execute(&mut *tx).await?;
    sqlx::query("DELETE FROM audit_checkpoints WHERE org_id = $1 AND seq <= $2").bind(org).bind(seq).execute(&mut *tx).await?;
    sqlx::query("UPDATE audit_heads SET pruned_seq = $2, pruned_hash = $3 WHERE org_id = $1").bind(org).bind(seq).bind(hash).execute(&mut *tx).await?;
    append(&mut tx, org, "server", Actor::default(), AuditEvent::new(Category::Administration, "audit.retention").with("removed", removed).with("throughSeq", seq)).await?;
    tx.commit().await?;
    Ok(removed)
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/audit", get(list))
        .route("/v1/audit/export", get(export))
        .route("/v1/audit/verify", get(verify_route))
        .route("/v1/audit/ingest", post(ingest))
        .route("/v1/audit/stream", get(stream))
}
