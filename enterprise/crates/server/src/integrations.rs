//! Event delivery to a SIEM or another system.
//!
//! A webhook has a position in the audit trail. Delivery moves it forward
//! only after the receiver accepted a batch, so nothing is skipped during an
//! outage. A batch can arrive twice; every event has a stable ID.

use crate::app::{name, App, Body, Path};
use crate::audit;
use crate::crypto;
use crate::db;
use crate::error::{Error, Result};
use crate::permission::Permission;
use crate::principal::Principal;
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use lmcode_enterprise_core::audit::{AuditEvent, Category};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

const BATCH: i64 = 200;

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Webhook {
    id: Uuid,
    name: String,
    url: String,
    format: String,
    categories: Vec<String>,
    enabled: bool,
    failures: i32,
    last_success_at: Option<DateTime<Utc>>,
    last_error: Option<String>,
    waiting: i64,
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Webhook>>> {
    principal.require(Permission::IntegrationsManage)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(sqlx::query_as("SELECT w.id, w.name, w.url, w.format, w.categories, w.enabled, w.failures, w.last_success_at, w.last_error, GREATEST(h.seq - w.cursor_seq, 0) AS waiting FROM webhooks w JOIN audit_heads h ON h.org_id = w.org_id WHERE w.org_id = $1 ORDER BY w.created_at").bind(principal.org).fetch_all(&mut *tx).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    name: String,
    url: String,
    #[serde(default = "json_format")]
    format: String,
    #[serde(default)]
    categories: Vec<String>,
    #[serde(default = "yes")]
    enabled: bool,
    /// Splunk: the HTTP Event Collector token. JSON webhooks get a generated
    /// signing secret instead.
    secret: Option<String>,
}
fn json_format() -> String {
    "json".into()
}
fn yes() -> bool {
    true
}

async fn save(app: App, principal: Principal, id: Option<Uuid>, body: Input) -> Result<Json<Value>> {
    principal.require(Permission::IntegrationsManage)?;
    let url = app.http.check(body.url.trim())?.to_string();
    if let Some(unknown) = body.categories.iter().find(|category| !lmcode_enterprise_core::audit::Category::ALL.iter().any(|known| known.as_str() == category.as_str())) {
        return Err(Error::bad(format!("\"{unknown}\" is not an event category.")));
    }
    let given = body.secret.as_deref().map(str::trim).filter(|secret| !secret.is_empty());
    let mut revealed = None;
    let mut tx = principal.tx(&app).await?;
    let secret = match (given, id, body.format.as_str()) {
        (Some(secret), _, _) => Some(secret.to_string()),
        (None, None, "splunk") => return Err(Error::bad("Enter the HTTP Event Collector token.")),
        (None, None, _) => {
            revealed = Some(crypto::token("lmcwh")?);
            revealed.clone()
        }
        _ => None,
    };
    let sealed = secret.map(|secret| app.sealer.seal(principal.org, "webhook", secret.as_bytes())).transpose()?;
    let target = id.unwrap_or_else(Uuid::new_v4);
    if id.is_some() {
        let before: String = sqlx::query_scalar("SELECT url FROM webhooks WHERE org_id = $1 AND id = $2").bind(principal.org).bind(target).fetch_one(&mut *tx).await?;
        if before != url && sealed.is_none() {
            return Err(Error::bad("Enter the secret again when you change the address."));
        }
        sqlx::query("UPDATE webhooks SET name=$3, url=$4, format=$5, categories=$6, enabled=$7, secret=COALESCE($8, secret), failures=0, next_attempt_at=now() WHERE org_id=$1 AND id=$2").bind(principal.org).bind(target).bind(name(&body.name, 80)?).bind(&url).bind(&body.format).bind(&body.categories).bind(body.enabled).bind(sealed).execute(&mut *tx).await?;
    } else {
        // Start with new events. Older ones are available through export.
        sqlx::query("INSERT INTO webhooks (id, org_id, name, url, format, categories, enabled, secret, cursor_seq) SELECT $1,$2,$3,$4,$5,$6,$7,$8, seq FROM audit_heads WHERE org_id = $2").bind(target).bind(principal.org).bind(name(&body.name, 80)?).bind(&url).bind(&body.format).bind(&body.categories).bind(body.enabled).bind(sealed).execute(&mut *tx).await?;
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, if id.is_some() { "webhook.update" } else { "webhook.create" }).target(format!("webhook:{target}")).with("format", body.format).with("enabled", body.enabled)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": target, "signingSecret": revealed})))
}
async fn create(State(app): State<App>, principal: Principal, Body(body): Body<Input>) -> Result<Json<Value>> {
    save(app, principal, None, body).await
}
async fn update(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<Input>) -> Result<Json<Value>> {
    save(app, principal, Some(id), body).await
}
async fn remove(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::IntegrationsManage)?;
    let mut tx = principal.tx(&app).await?;
    if sqlx::query("DELETE FROM webhooks WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "webhook.delete").target(format!("webhook:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Delivery {
    from_seq: i64,
    to_seq: i64,
    ok: bool,
    status: Option<i32>,
    error: Option<String>,
    attempted_at: DateTime<Utc>,
}

async fn deliveries(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Vec<Delivery>>> {
    principal.require(Permission::IntegrationsManage)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(sqlx::query_as("SELECT from_seq, to_seq, ok, status, error, attempted_at FROM webhook_deliveries WHERE org_id = $1 AND webhook_id = $2 ORDER BY id DESC LIMIT 50").bind(principal.org).bind(id).fetch_all(&mut *tx).await?))
}

async fn test(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Value>> {
    principal.require(Permission::IntegrationsManage)?;
    app.limits.check(&format!("webhook-test:{}", principal.org), 20, 60)?;
    let mut tx = principal.tx(&app).await?;
    let (url, format, secret): (String, String, Vec<u8>) = sqlx::query_as("SELECT url, format, secret FROM webhooks WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    let secret = app.sealer.open(principal.org, "webhook", &secret)?;
    let sample = json!({"id": Uuid::new_v4(), "action": "webhook.test", "category": "administration", "occurredAt": Utc::now()});
    Ok(Json(match send(&app, &url, &format, &secret, vec![sample]).await {
        Ok(status) => json!({"ok": true, "status": status}),
        Err((status, error)) => json!({"ok": false, "status": status, "error": error}),
    }))
}

async fn send(app: &App, url: &str, format: &str, secret: &[u8], events: Vec<Value>) -> std::result::Result<i32, (Option<i32>, String)> {
    let fail = |error: Error| (None, error.parts().2);
    let request = app.http.post(url).map_err(fail)?.timeout(std::time::Duration::from_secs(20)).header("content-type", "application/json");
    let request = if format == "splunk" {
        let lines: Vec<String> = events
            .iter()
            .map(|event| {
                let time = event["occurredAt"].as_str().and_then(|text| text.parse::<DateTime<Utc>>().ok()).unwrap_or_else(Utc::now).timestamp_millis() as f64 / 1000.0;
                json!({"time": time, "source": "lmcode-enterprise", "sourcetype": "_json", "event": event}).to_string()
            })
            .collect();
        request.header("authorization", format!("Splunk {}", String::from_utf8_lossy(secret))).body(lines.join("\n"))
    } else {
        let body = json!({"schema": "lmcode.audit-events/1", "events": events}).to_string();
        let time = Utc::now().timestamp();
        // The time is signed, so a receiver can refuse a replay.
        let signature = crypto::hmac_hex(secret, format!("{time}.{body}").as_bytes());
        request.header("x-lmcode-timestamp", time).header("x-lmcode-signature", format!("v1={signature}")).body(body)
    };
    let response = request.send().await.map_err(|error| (None, crate::http::describe(error)))?;
    let status = i32::from(response.status().as_u16());
    if response.status().is_success() { Ok(status) } else { Err((Some(status), format!("The receiver answered with status {status}."))) }
}

/// Deliver one batch for one webhook that is due. Returns false when idle.
pub async fn deliver_next(app: &App) -> Result<bool> {
    let mut tx = db::system(&app.pool).await?;
    type Row = (Uuid, Uuid, String, String, Vec<u8>, Vec<String>, i64, i32);
    // The lease keeps other server processes away during the request.
    let due: Option<Row> = sqlx::query_as(
        "UPDATE webhooks SET next_attempt_at = now() + interval '1 minute' WHERE id = (SELECT w.id FROM webhooks w JOIN audit_heads h ON h.org_id = w.org_id WHERE w.enabled AND w.next_attempt_at <= now() AND w.cursor_seq < h.seq ORDER BY w.next_attempt_at LIMIT 1 FOR UPDATE OF w SKIP LOCKED)
         RETURNING id, org_id, url, format, secret, categories, cursor_seq, failures",
    )
    .fetch_optional(&mut *tx).await?;
    tx.commit().await?;
    let Some((id, org, url, format, secret, categories, cursor, failures)) = due else { return Ok(false) };
    let secret = app.sealer.open(org, "webhook", &secret)?;
    let mut tx = db::tenant(&app.pool, org).await?;
    let events = audit::after(&mut tx, org, cursor, BATCH).await?;
    tx.commit().await?;
    let Some(last) = events.last().map(|event| event.seq) else { return Ok(false) };
    let chosen: Vec<Value> = events.iter().filter(|event| categories.is_empty() || categories.contains(&event.category)).map(serde_json::to_value).collect::<std::result::Result<_, _>>()?;
    let outcome = if chosen.is_empty() { None } else { Some(send(app, &url, &format, &secret, chosen).await) };
    let mut tx = db::tenant(&app.pool, org).await?;
    match &outcome {
        None => {
            sqlx::query("UPDATE webhooks SET cursor_seq = $3, next_attempt_at = now() WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(last).execute(&mut *tx).await?;
        }
        Some(Ok(_)) => {
            sqlx::query("UPDATE webhooks SET cursor_seq = $3, failures = 0, last_error = NULL, last_success_at = now(), next_attempt_at = now() WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(last).execute(&mut *tx).await?;
        }
        Some(Err((_, error))) => {
            // 30 seconds, doubling up to one hour. It never gives up.
            let wait = (30_i64 << failures.clamp(0, 7)).min(3600);
            sqlx::query("UPDATE webhooks SET failures = failures + 1, last_error = $3, next_attempt_at = now() + make_interval(secs => $4) WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(error).bind(wait as f64).execute(&mut *tx).await?;
            app.metrics.add("webhook_failures", 1);
            if failures + 1 == 5 {
                for user in crate::collaboration::holders(&mut tx, org, Permission::IntegrationsManage).await? {
                    crate::collaboration::notify(&mut tx, org, user, "integration", "Event delivery keeps failing. Events are kept and will be sent later.", Some("/integrations")).await?;
                }
            }
        }
    }
    if let Some(outcome) = outcome {
        let (ok, status, error) = match outcome { Ok(status) => (true, Some(status), None), Err((status, error)) => (false, status, Some(error)) };
        sqlx::query("INSERT INTO webhook_deliveries (org_id, webhook_id, from_seq, to_seq, ok, status, error) VALUES ($1,$2,$3,$4,$5,$6,$7)").bind(org).bind(id).bind(cursor + 1).bind(last).bind(ok).bind(status).bind(error).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(true)
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/webhooks", get(list).post(create))
        .route("/v1/webhooks/{id}", put(update).delete(remove))
        .route("/v1/webhooks/{id}/test", post(test))
        .route("/v1/webhooks/{id}/deliveries", get(deliveries))
}
