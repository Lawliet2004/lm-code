//! Usage records, prices and analytics.

use crate::app::{App, Body, Path, Q};
use crate::audit;
use crate::db::Tx;
use crate::error::{Error, Result};
use crate::permission::Permission;
use crate::principal::Principal;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{DateTime, Duration, Utc};
use lmcode_enterprise_core::audit::{AuditEvent, Category};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

/// Prices per million tokens, in millionths of a US dollar.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Price {
    pub input_micros: i64,
    pub output_micros: i64,
    pub cached_micros: Option<i64>,
    pub request_micros: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Tokens {
    /// All input tokens, including the cached ones.
    pub input: Option<i64>,
    pub output: Option<i64>,
    pub cached: Option<i64>,
    pub reasoning: Option<i64>,
}

impl Price {
    /// Rounded up, so many small requests cannot slip under a budget.
    pub fn cost(&self, tokens: Tokens) -> Option<i64> {
        let input = i128::from(tokens.input?.max(0));
        let output = i128::from(tokens.output?.max(0));
        let cached = i128::from(tokens.cached.unwrap_or(0).max(0)).min(input);
        let cached_price = i128::from(self.cached_micros.unwrap_or(self.input_micros));
        let total = (input - cached) * i128::from(self.input_micros) + cached * cached_price + output * i128::from(self.output_micros);
        i64::try_from((total + 999_999) / 1_000_000 + i128::from(self.request_micros)).ok()
    }
}

/// The newest price for a model. An exact model name wins over a pattern.
pub async fn price(tx: &mut Tx, org: Uuid, provider: &str, model: &str, at: DateTime<Utc>) -> Result<Option<Price>> {
    type Row = (String, String, i64, i64, Option<i64>, i64);
    let rows: Vec<Row> = sqlx::query_as("SELECT DISTINCT ON (provider, model) provider, model, input_micros, output_micros, cached_micros, request_micros FROM prices WHERE org_id = $1 AND effective_from <= $2 ORDER BY provider, model, effective_from DESC")
        .bind(org).bind(at).fetch_all(&mut **tx).await?;
    use lmcode_enterprise_core::pattern::matches;
    Ok(rows
        .into_iter()
        .filter(|(p, m, ..)| matches(p, provider) && matches(m, model))
        // The longest text before a wildcard is the most specific rule.
        .max_by_key(|(p, m, ..)| (!m.contains('*'), m.len(), !p.contains('*'), p.len()))
        .map(|(_, _, input_micros, output_micros, cached_micros, request_micros)| Price { input_micros, output_micros, cached_micros, request_micros }))
}

#[derive(Clone, Debug)]
pub struct Record {
    pub request_id: String,
    pub occurred_at: DateTime<Utc>,
    pub user: Uuid,
    pub device: Option<Uuid>,
    pub project: Option<Uuid>,
    pub source: &'static str,
    pub path: String,
    pub provider: String,
    pub model: String,
    pub tokens: Tokens,
    /// `reported`, `estimated` or `unavailable`.
    pub token_basis: &'static str,
    pub tool_calls: i32,
    pub latency_ms: Option<i64>,
    pub failed: bool,
}

/// Store one request once. Returns its cost, or `None` when it is unknown.
/// The boolean is false for a repeat, which must not be charged again.
pub async fn store(tx: &mut Tx, org: Uuid, record: &Record) -> Result<(Option<i64>, bool)> {
    let cost = match record.token_basis {
        "unavailable" => None,
        _ => price(tx, org, &record.provider, &record.model, record.occurred_at).await?.and_then(|price| price.cost(record.tokens)),
    };
    let basis = match (cost, record.token_basis) {
        (None, _) => "unavailable",
        (Some(_), "reported") => "priced",
        _ => "estimated",
    };
    let team: Option<Uuid> = sqlx::query_scalar("SELECT m.team_id FROM team_members m JOIN teams t ON t.org_id = m.org_id AND t.id = m.team_id WHERE m.org_id = $1 AND m.user_id = $2 ORDER BY t.kind = 'department', m.added_at LIMIT 1").bind(org).bind(record.user).fetch_optional(&mut **tx).await?;
    let added = sqlx::query(
        "INSERT INTO usage_records (id, org_id, request_id, occurred_at, user_id, device_id, project_id, team_id, source, path, provider, model,
            input_tokens, output_tokens, cached_tokens, reasoning_tokens, tool_calls, latency_ms, failed, token_basis, cost_micros, cost_basis, cost_label)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,(SELECT cost_label FROM projects WHERE org_id = $2 AND id = $7)) ON CONFLICT (org_id, request_id) DO NOTHING",
    )
    .bind(Uuid::new_v4()).bind(org).bind(&record.request_id).bind(record.occurred_at).bind(record.user).bind(record.device).bind(record.project).bind(team)
    .bind(record.source).bind(&record.path).bind(&record.provider).bind(&record.model).bind(record.tokens.input).bind(record.tokens.output).bind(record.tokens.cached)
    .bind(record.tokens.reasoning).bind(record.tool_calls).bind(record.latency_ms).bind(record.failed).bind(record.token_basis).bind(cost).bind(basis)
    .execute(&mut **tx).await?;
    Ok((cost, added.rows_affected() > 0))
}

// --- Prices ----------------------------------------------------------------

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct PriceRow {
    id: Uuid,
    provider: String,
    model: String,
    input_micros: i64,
    output_micros: i64,
    cached_micros: Option<i64>,
    request_micros: i64,
    effective_from: DateTime<Utc>,
}

async fn prices(State(app): State<App>, principal: Principal) -> Result<Json<Vec<PriceRow>>> {
    principal.require(Permission::BudgetsRead)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(sqlx::query_as("SELECT id, provider, model, input_micros, output_micros, cached_micros, request_micros, effective_from FROM prices WHERE org_id = $1 ORDER BY provider, model, effective_from DESC").bind(principal.org).fetch_all(&mut *tx).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PriceInput {
    provider: String,
    model: String,
    input_micros: i64,
    output_micros: i64,
    cached_micros: Option<i64>,
    #[serde(default)]
    request_micros: i64,
}

async fn add_price(State(app): State<App>, principal: Principal, Body(body): Body<PriceInput>) -> Result<Json<Value>> {
    principal.require(Permission::BudgetsManage)?;
    for pattern in [&body.provider, &body.model] {
        lmcode_enterprise_core::pattern::validate(pattern).map_err(Error::BadRequest)?;
    }
    let id = Uuid::new_v4();
    let mut tx = principal.tx(&app).await?;
    // A price never changes in place, so past costs stay explainable.
    sqlx::query("INSERT INTO prices (id, org_id, provider, model, input_micros, output_micros, cached_micros, request_micros, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)")
        .bind(id).bind(principal.org).bind(&body.provider).bind(&body.model).bind(body.input_micros).bind(body.output_micros).bind(body.cached_micros).bind(body.request_micros).bind(principal.user).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Budget, "price.add").target(format!("price:{id}")).with("provider", body.provider).with("model", body.model).with("inputMicros", body.input_micros).with("outputMicros", body.output_micros)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id})))
}

async fn delete_price(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::BudgetsManage)?;
    let mut tx = principal.tx(&app).await?;
    if sqlx::query("DELETE FROM prices WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Budget, "price.delete").target(format!("price:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Reports from devices --------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Report {
    request_id: String,
    occurred_at: DateTime<Utc>,
    project_id: Option<Uuid>,
    path: String,
    provider: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    tokens: Tokens,
    token_basis: String,
    #[serde(default)]
    tool_calls: i32,
    latency_ms: Option<i64>,
    #[serde(default)]
    failed: bool,
}

async fn ingest(State(app): State<App>, principal: Principal, Body(body): Body<Vec<Report>>) -> Result<Json<Value>> {
    let device = principal.device.ok_or(Error::Forbidden("Only a registered device can report usage.".into()))?;
    if body.len() > 500 {
        return Err(Error::TooLarge);
    }
    let mut tx = principal.tx(&app).await?;
    let mut accepted = Vec::new();
    for item in body {
        let known = |n: Option<i64>| n.is_some_and(|n| n >= 0);
        let basis = match item.token_basis.as_str() {
            "reported" if known(item.tokens.input) && known(item.tokens.output) => "reported",
            "estimated" if known(item.tokens.input) && known(item.tokens.output) => "estimated",
            // Never turn a missing number into a zero.
            _ => "unavailable",
        };
        if item.request_id.is_empty() || item.request_id.len() > 100 || item.provider.len() > 200 || item.model.len() > 200 {
            continue;
        }
        let project = match item.project_id {
            Some(id) => sqlx::query_scalar::<_, Option<Uuid>>("SELECT team_id FROM projects WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_optional(&mut *tx).await?.filter(|team| principal.can_open_project(id, *team)).map(|_| id),
            None => None,
        };
        // The device ID in the key keeps one device from claiming another's request.
        let record = Record {
            request_id: format!("{device}/{}", item.request_id),
            occurred_at: item.occurred_at.clamp(Utc::now() - Duration::days(90), Utc::now()),
            user: principal.user,
            device: Some(device),
            project,
            source: "device",
            path: item.path.chars().take(40).collect(),
            provider: item.provider,
            model: item.model,
            tokens: if basis == "unavailable" { Tokens::default() } else { item.tokens },
            token_basis: basis,
            tool_calls: item.tool_calls.max(0),
            latency_ms: item.latency_ms.map(|ms| ms.max(0)),
            failed: item.failed,
        };
        let (cost, fresh) = store(&mut tx, principal.org, &record).await?;
        crate::budgets::settle(&mut tx, &principal, &record, cost, fresh).await?;
        accepted.push(item.request_id);
    }
    tx.commit().await?;
    Ok(Json(json!({"accepted": accepted})))
}

// --- Analytics -------------------------------------------------------------

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Query {
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    group: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    user_id: Option<Uuid>,
    team_id: Option<Uuid>,
    project_id: Option<Uuid>,
    format: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub key: Option<String>,
    pub label: Option<String>,
    pub requests: i64,
    pub failed: i64,
    pub tool_calls: i64,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub cached_tokens: Option<i64>,
    pub reasoning_tokens: Option<i64>,
    /// Cost from reported tokens and an administrator's price.
    pub priced_micros: Option<i64>,
    /// Cost from estimated tokens.
    pub estimated_micros: Option<i64>,
    /// Requests with no known cost. Never shown as zero cost.
    pub unpriced: i64,
    pub unmeasured: i64,
    pub users: i64,
    pub projects: i64,
    pub average_latency_ms: Option<f64>,
    pub p95_latency_ms: Option<f64>,
}

const AGGREGATES: &str = "count(*) AS requests, count(*) FILTER (WHERE r.failed) AS failed, COALESCE(sum(r.tool_calls), 0)::bigint AS tool_calls,
    sum(r.input_tokens)::bigint AS input_tokens, sum(r.output_tokens)::bigint AS output_tokens, sum(r.cached_tokens)::bigint AS cached_tokens,
    sum(r.reasoning_tokens)::bigint AS reasoning_tokens, (sum(r.cost_micros) FILTER (WHERE r.cost_basis = 'priced'))::bigint AS priced_micros,
    (sum(r.cost_micros) FILTER (WHERE r.cost_basis = 'estimated'))::bigint AS estimated_micros, count(*) FILTER (WHERE r.cost_basis = 'unavailable') AS unpriced,
    count(*) FILTER (WHERE r.token_basis = 'unavailable') AS unmeasured, count(DISTINCT r.user_id) AS users, count(DISTINCT r.project_id) AS projects,
    avg(r.latency_ms)::float8 AS average_latency_ms, percentile_cont(0.95) WITHIN GROUP (ORDER BY r.latency_ms) AS p95_latency_ms";

pub async fn analyze(tx: &mut Tx, principal: &Principal, query: &Query) -> Result<Vec<Group>> {
    // Without the permission people see their own usage and their teams'.
    let all = principal.can(Permission::UsageRead);
    let teams = principal.teams_with(Permission::UsageRead);
    let (key, label, join) = match query.group.as_deref().unwrap_or("total") {
        "total" => ("NULL::text", "NULL::text", ""),
        "day" => ("to_char(r.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')", "NULL::text", ""),
        "month" => ("to_char(r.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM')", "NULL::text", ""),
        "user" => ("r.user_id::text", "max(u.email)", "LEFT JOIN users u ON u.org_id = r.org_id AND u.id = r.user_id"),
        "team" => ("r.team_id::text", "max(t.name)", "LEFT JOIN teams t ON t.org_id = r.org_id AND t.id = r.team_id"),
        "project" => ("r.project_id::text", "max(p.name)", "LEFT JOIN projects p ON p.org_id = r.org_id AND p.id = r.project_id"),
        "provider" => ("r.provider", "NULL::text", ""),
        "model" => ("r.provider || ' / ' || COALESCE(NULLIF(r.model, ''), 'not reported')", "NULL::text", ""),
        "label" => ("r.cost_label", "NULL::text", ""),
        "path" => ("r.path", "NULL::text", ""),
        _ => return Err(Error::bad("Group by total, day, month, user, team, project, provider, model, label or path.")),
    };
    let to = query.to.unwrap_or_else(Utc::now);
    let from = query.from.unwrap_or(to - Duration::days(30));
    if to - from > Duration::days(800) {
        return Err(Error::bad("Choose a range of at most 800 days."));
    }
    let sql = format!(
        "SELECT {key} AS key, {label} AS label, {AGGREGATES} FROM usage_records r {join}
         WHERE r.org_id = $1 AND r.occurred_at >= $2 AND r.occurred_at < $3 AND ($4 OR r.user_id = $5 OR r.team_id = ANY ($6))
           AND ($7::text IS NULL OR r.provider = $7) AND ($8::text IS NULL OR r.model = $8) AND ($9::uuid IS NULL OR r.user_id = $9)
           AND ($10::uuid IS NULL OR r.team_id = $10) AND ($11::uuid IS NULL OR r.project_id = $11)
         GROUP BY 1 ORDER BY {} LIMIT 1000",
        if matches!(query.group.as_deref(), Some("day" | "month")) { "1" } else { "requests DESC, 1" }
    );
    let rows: Vec<Group> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(principal.org).bind(from).bind(to).bind(all).bind(principal.user).bind(teams).bind(&query.provider).bind(&query.model).bind(query.user_id).bind(query.team_id).bind(query.project_id)
        .fetch_all(&mut **tx).await?;
    // Grouping nothing still produces one row for a total.
    Ok(if query.group.is_none() || query.group.as_deref() == Some("total") { rows.into_iter().filter(|row| row.requests > 0).collect() } else { rows })
}

async fn usage(State(app): State<App>, principal: Principal, Q(query): Q<Query>) -> Result<Json<Vec<Group>>> {
    let mut tx = principal.tx(&app).await?;
    Ok(Json(analyze(&mut tx, &principal, &query).await?))
}

async fn export(State(app): State<App>, principal: Principal, Q(query): Q<Query>) -> Result<Response> {
    let mut tx = principal.tx(&app).await?;
    let rows = analyze(&mut tx, &principal, &query).await?;
    let format = query.format.as_deref().unwrap_or("csv");
    audit::record(&mut tx, &principal, AuditEvent::new(Category::DataExport, "usage.export").with("format", format).with("group", query.group.clone().unwrap_or("total".into()))).await?;
    tx.commit().await?;
    if format == "json" {
        return Ok(audit::download("usage.json", "application/json", serde_json::to_vec_pretty(&rows)?));
    }
    let mut writer = csv::Writer::from_writer(Vec::new());
    writer.write_record(["key", "label", "requests", "failed", "toolCalls", "inputTokens", "outputTokens", "cachedTokens", "reasoningTokens", "pricedUsd", "estimatedUsd", "requestsWithoutCost", "requestsWithoutTokens", "users", "averageLatencyMs"]).map_err(Error::internal)?;
    let number = |value: Option<i64>| value.map(|n| n.to_string()).unwrap_or_default();
    let dollars = |value: Option<i64>| value.map(|n| format!("{:.6}", n as f64 / 1e6)).unwrap_or_default();
    for row in rows {
        writer
            .write_record([
                audit::csv_safe(&row.key.unwrap_or_default()), audit::csv_safe(&row.label.unwrap_or_default()), row.requests.to_string(), row.failed.to_string(), row.tool_calls.to_string(),
                number(row.input_tokens), number(row.output_tokens), number(row.cached_tokens), number(row.reasoning_tokens), dollars(row.priced_micros), dollars(row.estimated_micros),
                row.unpriced.to_string(), row.unmeasured.to_string(), row.users.to_string(), row.average_latency_ms.map(|ms| format!("{ms:.0}")).unwrap_or_default(),
            ])
            .map_err(Error::internal)?;
    }
    Ok(audit::download("usage.csv", "text/csv; charset=utf-8", writer.into_inner().map_err(Error::internal)?))
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/usage", get(usage))
        .route("/v1/usage/export", get(export))
        .route("/v1/usage/report", post(ingest))
        .route("/v1/prices", get(prices).post(add_price))
        .route("/v1/prices/{id}", delete(delete_price))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cost_uses_cached_prices_rounds_up_and_needs_token_counts() {
        let price = Price { input_micros: 3_000_000, output_micros: 15_000_000, cached_micros: Some(300_000), request_micros: 0 };
        assert_eq!(price.cost(Tokens { input: Some(1_000_000), output: Some(100_000), cached: Some(500_000), reasoning: None }), Some(1_500_000 + 150_000 + 1_500_000));
        assert_eq!(price.cost(Tokens { input: Some(1), output: Some(0), ..Default::default() }), Some(3));
        assert_eq!(Price { input_micros: 1, ..price }.cost(Tokens { input: Some(1), output: Some(0), ..Default::default() }), Some(1));
        assert_eq!(price.cost(Tokens { input: Some(5), output: None, ..Default::default() }), None);
    }
}
