//! Budgets, reservations and spending requests.
//!
//! A request reserves its highest possible cost before it runs and settles
//! the real cost afterwards. The reservation locks the budget periods in a
//! fixed order, so concurrent requests cannot overspend a hard limit or
//! deadlock.

use crate::app::{name, App, Body, Path, Q};
use crate::audit::{self, Actor};
use crate::db::{self, Tx};
use crate::error::{Error, Result};
use crate::permission::Permission;
use crate::principal::Principal;
use crate::usage::{self, Record, Tokens};
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Datelike, Duration, NaiveDate, TimeZone, Utc};
use lmcode_enterprise_core::audit::{AuditEvent, Category, Outcome};
use lmcode_enterprise_core::pattern;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Budget {
    id: Uuid,
    name: String,
    scope: String,
    scope_value: Option<String>,
    period: String,
    period_days: Option<i32>,
    anchor: NaiveDate,
    limit_micros: i64,
    hard: bool,
    block_unmeasured: bool,
    thresholds: Vec<i32>,
    enabled: bool,
}

const COLUMNS: &str = "id, name, scope, scope_value, period, period_days, anchor, limit_micros, hard, block_unmeasured, thresholds, enabled";

fn midnight(date: NaiveDate) -> DateTime<Utc> {
    Utc.from_utc_datetime(&date.and_hms_opt(0, 0, 0).unwrap_or_default())
}

/// Start and end of the period that contains `at`. Periods follow UTC days.
fn period(budget: &Budget, at: DateTime<Utc>) -> (DateTime<Utc>, DateTime<Utc>) {
    let day = at.date_naive();
    match (budget.period.as_str(), budget.period_days) {
        ("monthly", _) => {
            let start = day.with_day(1).unwrap_or(day);
            let next = if start.month() == 12 { NaiveDate::from_ymd_opt(start.year() + 1, 1, 1) } else { NaiveDate::from_ymd_opt(start.year(), start.month() + 1, 1) };
            (midnight(start), midnight(next.unwrap_or(start)))
        }
        ("custom", Some(days)) => {
            let index = (day - budget.anchor).num_days().div_euclid(i64::from(days));
            let start = budget.anchor + Duration::days(index * i64::from(days));
            (midnight(start), midnight(start + Duration::days(i64::from(days))))
        }
        _ => (midnight(day), midnight(day + Duration::days(1))),
    }
}

/// What a request is charged to.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Charge {
    pub provider: String,
    pub model: String,
    pub project: Option<Uuid>,
}

async fn applicable(tx: &mut Tx, principal: &Principal, charge: &Charge) -> Result<Vec<Budget>> {
    let label: Option<String> = match charge.project {
        Some(project) => sqlx::query_scalar("SELECT cost_label FROM projects WHERE org_id = $1 AND id = $2").bind(principal.org).bind(project).fetch_optional(&mut **tx).await?.flatten(),
        None => None,
    };
    // Ordered by ID, which is also the locking order.
    let all: Vec<Budget> = sqlx::query_as(sqlx::AssertSqlSafe(format!("SELECT {COLUMNS} FROM budgets WHERE org_id = $1 AND enabled ORDER BY id"))).bind(principal.org).fetch_all(&mut **tx).await?;
    Ok(all
        .into_iter()
        .filter(|budget| {
            let value = budget.scope_value.as_deref().unwrap_or_default();
            let is = |id: Uuid| value == id.to_string();
            match budget.scope.as_str() {
                "organization" => true,
                "team" | "department" => principal.teams.iter().any(|team| is(*team)),
                "user" => is(principal.user),
                "project" => charge.project.is_some_and(is),
                "provider" => pattern::matches(value, &charge.provider),
                "model" => pattern::matches(value, &charge.model),
                "label" => label.as_deref().is_some_and(|label| label.eq_ignore_ascii_case(value)),
                _ => false,
            }
        })
        .collect())
}

/// Lock the current period row, creating it when needed.
/// Returns spent, reserved, extra and the highest alert sent.
async fn lock_period(tx: &mut Tx, org: Uuid, budget: &Budget, starts: DateTime<Utc>, ends: DateTime<Utc>) -> Result<(i64, i64, i64, i32)> {
    sqlx::query("INSERT INTO budget_periods (org_id, budget_id, starts_at, ends_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING").bind(org).bind(budget.id).bind(starts).bind(ends).execute(&mut **tx).await?;
    Ok(sqlx::query_as("SELECT spent_micros, reserved_micros, extra_micros, alerted FROM budget_periods WHERE org_id = $1 AND budget_id = $2 AND starts_at = $3 FOR UPDATE").bind(org).bind(budget.id).bind(starts).fetch_one(&mut **tx).await?)
}

#[derive(Debug)]
pub struct Reservation {
    pub id: Option<Uuid>,
    pub amount: i64,
    /// Soft limits this request goes past.
    pub warnings: Vec<String>,
}

fn dollars(micros: i64) -> String {
    format!("${:.2}", micros as f64 / 1e6)
}

/// Hold the highest possible cost of a request. `estimate` is `None` when no
/// price is known or the provider reports no usage.
pub async fn reserve(tx: &mut Tx, principal: &Principal, request_id: &str, charge: &Charge, estimate: Option<i64>, expected: Tokens) -> Result<Reservation> {
    let budgets = applicable(tx, principal, charge).await?;
    if budgets.is_empty() {
        return Ok(Reservation { id: None, amount: 0, warnings: Vec::new() });
    }
    let now = Utc::now();
    let amount = estimate.unwrap_or(0);
    let mut warnings = Vec::new();
    let mut holds = Vec::new();
    for budget in &budgets {
        let (starts, ends) = period(budget, now);
        let (spent, reserved, extra, _) = lock_period(tx, principal.org, budget, starts, ends).await?;
        let limit = budget.limit_micros + extra;
        if estimate.is_none() && budget.hard && budget.block_unmeasured {
            return Err(Error::Budget(format!("The cost of {} cannot be measured, and the budget \"{}\" has a hard limit. Ask a billing administrator to add a price for this model.", if charge.model.is_empty() { &charge.provider } else { &charge.model }, budget.name)));
        }
        if spent + reserved + amount > limit {
            if budget.hard {
                return Err(Error::Budget(format!("The budget \"{}\" has {} left until {}. This request can cost up to {}.", budget.name, dollars((limit - spent - reserved).max(0)), ends.format("%Y-%m-%d"), dollars(amount))));
            }
            warnings.push(budget.name.clone());
        }
        holds.push((budget.id, starts));
    }
    let id = Uuid::new_v4();
    let usage = json!({"charge": charge, "tokens": expected, "deviceId": principal.device});
    // The unique request ID makes a retried reservation fail instead of
    // holding money twice.
    sqlx::query("INSERT INTO budget_reservations (id, org_id, request_id, user_id, amount_micros, usage, expires_at) VALUES ($1,$2,$3,$4,$5,$6, now() + interval '2 hours')")
        .bind(id).bind(principal.org).bind(request_id).bind(principal.user).bind(amount).bind(usage).execute(&mut **tx).await?;
    for (budget, starts) in holds {
        sqlx::query("UPDATE budget_periods SET reserved_micros = reserved_micros + $4 WHERE org_id = $1 AND budget_id = $2 AND starts_at = $3").bind(principal.org).bind(budget).bind(starts).bind(amount).execute(&mut **tx).await?;
        sqlx::query("INSERT INTO budget_holds (org_id, reservation_id, budget_id, starts_at) VALUES ($1,$2,$3,$4)").bind(principal.org).bind(id).bind(budget).bind(starts).execute(&mut **tx).await?;
    }
    Ok(Reservation { id: Some(id), amount, warnings })
}

/// Replace a hold with the real cost. Charging happens once per usage record:
/// `fresh` is false when the record was already stored.
pub async fn settle(tx: &mut Tx, principal: &Principal, record: &Record, cost: Option<i64>, fresh: bool) -> Result<()> {
    let held: Option<(Uuid, i64)> = sqlx::query_as("UPDATE budget_reservations SET status = 'settled' WHERE org_id = $1 AND request_id = $2 AND status = 'held' RETURNING id, amount_micros").bind(principal.org).bind(&record.request_id).fetch_optional(&mut **tx).await?;
    // Unknown cost after a reservation: charge what was reserved. Releasing it
    // would let requests without a usage report bypass a hard limit.
    let charged = match (cost, &held) {
        (Some(cost), _) => cost,
        (None, Some((_, amount))) if !record.failed => *amount,
        _ => 0,
    };
    let mut touched: Vec<(Uuid, DateTime<Utc>, i64)> = Vec::new();
    if let Some((id, amount)) = held {
        let holds: Vec<(Uuid, DateTime<Utc>)> = sqlx::query_as("SELECT budget_id, starts_at FROM budget_holds WHERE org_id = $1 AND reservation_id = $2 ORDER BY budget_id").bind(principal.org).bind(id).fetch_all(&mut **tx).await?;
        touched.extend(holds.into_iter().map(|(budget, starts)| (budget, starts, amount)));
    } else if fresh && charged > 0 {
        // Reported without a reservation, for example after working offline.
        let charge = Charge { provider: record.provider.clone(), model: record.model.clone(), project: record.project };
        for budget in applicable(tx, principal, &charge).await? {
            let (starts, ends) = period(&budget, record.occurred_at);
            lock_period(tx, principal.org, &budget, starts, ends).await?;
            touched.push((budget.id, starts, 0));
        }
    }
    let spent = if fresh { charged } else { 0 };
    for (budget, starts, release) in touched {
        sqlx::query("UPDATE budget_periods SET reserved_micros = GREATEST(reserved_micros - $4, 0), spent_micros = spent_micros + $5 WHERE org_id = $1 AND budget_id = $2 AND starts_at = $3")
            .bind(principal.org).bind(budget).bind(starts).bind(release).bind(spent).execute(&mut **tx).await?;
        alert(tx, principal.org, budget, starts).await?;
    }
    Ok(())
}

/// Release a hold for a request that never reached the provider.
pub async fn release(tx: &mut Tx, org: Uuid, request_id: &str) -> Result<()> {
    let held: Option<(Uuid, i64)> = sqlx::query_as("UPDATE budget_reservations SET status = 'released' WHERE org_id = $1 AND request_id = $2 AND status = 'held' RETURNING id, amount_micros").bind(org).bind(request_id).fetch_optional(&mut **tx).await?;
    if let Some((id, amount)) = held {
        unhold(tx, org, id, amount, 0).await?;
    }
    Ok(())
}

async fn unhold(tx: &mut Tx, org: Uuid, reservation: Uuid, amount: i64, charge: i64) -> Result<()> {
    let holds: Vec<(Uuid, DateTime<Utc>)> = sqlx::query_as("SELECT budget_id, starts_at FROM budget_holds WHERE org_id = $1 AND reservation_id = $2 ORDER BY budget_id").bind(org).bind(reservation).fetch_all(&mut **tx).await?;
    for (budget, starts) in holds {
        sqlx::query("UPDATE budget_periods SET reserved_micros = GREATEST(reserved_micros - $4, 0), spent_micros = spent_micros + $5 WHERE org_id = $1 AND budget_id = $2 AND starts_at = $3")
            .bind(org).bind(budget).bind(starts).bind(amount).bind(charge).execute(&mut **tx).await?;
        alert(tx, org, budget, starts).await?;
    }
    Ok(())
}

/// Settle reservations nobody reported back on. The full amount is charged,
/// because the request may have run.
pub async fn expire(app: &App) -> Result<usize> {
    let mut tx = db::system(&app.pool).await?;
    let rows: Vec<(Uuid, Uuid, i64, String)> = sqlx::query_as(
        "UPDATE budget_reservations SET status = 'expired' WHERE id IN (SELECT id FROM budget_reservations WHERE status = 'held' AND expires_at < now() ORDER BY id LIMIT 500 FOR UPDATE SKIP LOCKED)
         RETURNING id, org_id, amount_micros, request_id",
    )
    .fetch_all(&mut *tx).await?;
    for (id, org, amount, request) in &rows {
        unhold(&mut tx, *org, *id, *amount, *amount).await?;
        let event = AuditEvent::new(Category::Budget, "budget.reservationExpired").with("requestId", request.clone()).with("chargedMicros", *amount);
        audit::append(&mut tx, *org, "server", Actor::default(), event).await?;
    }
    tx.commit().await?;
    Ok(rows.len())
}

/// Tell billing administrators once for each threshold.
async fn alert(tx: &mut Tx, org: Uuid, budget: Uuid, starts: DateTime<Utc>) -> Result<()> {
    let (label, limit, thresholds, spent, alerted): (String, i64, Vec<i32>, i64, i32) = sqlx::query_as(
        "SELECT b.name, b.limit_micros + p.extra_micros, b.thresholds, p.spent_micros, p.alerted FROM budgets b JOIN budget_periods p ON p.org_id = b.org_id AND p.budget_id = b.id WHERE b.org_id = $1 AND b.id = $2 AND p.starts_at = $3",
    )
    .bind(org).bind(budget).bind(starts).fetch_one(&mut **tx).await?;
    let percent = (i128::from(spent) * 100 / i128::from(limit.max(1))) as i64;
    let Some(reached) = thresholds.into_iter().filter(|t| i64::from(*t) <= percent && *t > alerted).max() else { return Ok(()) };
    sqlx::query("UPDATE budget_periods SET alerted = $4 WHERE org_id = $1 AND budget_id = $2 AND starts_at = $3").bind(org).bind(budget).bind(starts).bind(reached).execute(&mut **tx).await?;
    let title = format!("Budget \"{label}\" reached {reached}% ({} of {})", dollars(spent), dollars(limit));
    for user in crate::collaboration::holders(tx, org, Permission::BudgetsManage).await? {
        crate::collaboration::notify(tx, org, user, "budget", &title, Some("/budgets")).await?;
    }
    audit::append(tx, org, "server", Actor::default(), AuditEvent::new(Category::Budget, "budget.threshold").target(format!("budget:{budget}")).with("percent", reached).with("spentMicros", spent)).await?;
    Ok(())
}

// --- Desktop requests ------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReserveInput {
    request_id: String,
    provider: String,
    #[serde(default)]
    model: String,
    project_id: Option<Uuid>,
    /// Counted by the device. The output is the request's own limit.
    input_tokens: Option<i64>,
    max_output_tokens: Option<i64>,
}

/// Output assumed when a request does not limit it.
pub const DEFAULT_OUTPUT_TOKENS: i64 = 16_384;

async fn reserve_route(State(app): State<App>, principal: Principal, Body(body): Body<ReserveInput>) -> Result<Json<Value>> {
    let device = principal.device.ok_or(Error::Forbidden("Only a registered device can reserve spending.".into()))?;
    let mut tx = principal.tx(&app).await?;
    let project = match body.project_id {
        Some(id) => {
            crate::organization::open_project(&mut tx, &principal, id).await?;
            Some(id)
        }
        None => None,
    };
    let charge = Charge { provider: body.provider, model: body.model, project };
    let expected = Tokens { input: body.input_tokens, output: body.input_tokens.map(|_| body.max_output_tokens.unwrap_or(DEFAULT_OUTPUT_TOKENS)), ..Default::default() };
    let estimate = usage::price(&mut tx, principal.org, &charge.provider, &charge.model, Utc::now()).await?.and_then(|price| price.cost(expected));
    let result = reserve(&mut tx, &principal, &format!("{device}/{}", body.request_id), &charge, estimate, expected).await;
    match result {
        Ok(held) => {
            tx.commit().await?;
            Ok(Json(json!({"reserved": held.id.is_some(), "amountMicros": held.amount, "warnings": held.warnings})))
        }
        Err(error @ Error::Budget(_)) => {
            drop(tx);
            refused(&app, &principal, &charge).await?;
            Err(error)
        }
        Err(error) => Err(error),
    }
}

/// Record a refusal in its own transaction, because the reservation rolled back.
pub async fn refused(app: &App, principal: &Principal, charge: &Charge) -> Result<()> {
    let mut tx = principal.tx(app).await?;
    let event = AuditEvent::new(Category::Budget, "budget.refused").outcome(Outcome::Denied).project(charge.project.map(|id| id.to_string())).with("provider", charge.provider.clone()).with("model", charge.model.clone());
    audit::record(&mut tx, principal, event).await?;
    tx.commit().await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReleaseInput {
    request_id: String,
}

async fn release_route(State(app): State<App>, principal: Principal, Body(body): Body<ReleaseInput>) -> Result<StatusCode> {
    let device = principal.device.ok_or(Error::Forbidden("Only a registered device can release a reservation.".into()))?;
    let mut tx = principal.tx(&app).await?;
    release(&mut tx, principal.org, &format!("{device}/{}", body.request_id)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Administration --------------------------------------------------------

/// Spending so far, extended to the end of the period at the same rate.
fn forecast(spent: i64, starts: DateTime<Utc>, ends: DateTime<Utc>, now: DateTime<Utc>) -> Option<i64> {
    let elapsed = (now.min(ends) - starts).num_minutes();
    let total = (ends - starts).num_minutes();
    // The first hours say little about the rest of the period.
    (elapsed * 20 >= total && elapsed > 0).then(|| (i128::from(spent) * i128::from(total) / i128::from(elapsed)) as i64)
}

pub async fn status(tx: &mut Tx, org: Uuid) -> Result<Vec<Value>> {
    let budgets: Vec<Budget> = sqlx::query_as(sqlx::AssertSqlSafe(format!("SELECT {COLUMNS} FROM budgets WHERE org_id = $1 ORDER BY lower(name)"))).bind(org).fetch_all(&mut **tx).await?;
    let now = Utc::now();
    let mut out = Vec::new();
    for budget in budgets {
        let (starts, ends) = period(&budget, now);
        let row: Option<(i64, i64, i64)> = sqlx::query_as("SELECT spent_micros, reserved_micros, extra_micros FROM budget_periods WHERE org_id = $1 AND budget_id = $2 AND starts_at = $3").bind(org).bind(budget.id).bind(starts).fetch_optional(&mut **tx).await?;
        let (spent, reserved, extra) = row.unwrap_or_default();
        let label: Option<String> = match budget.scope.as_str() {
            "team" | "department" => sqlx::query_scalar("SELECT name FROM teams WHERE org_id = $1 AND id::text = $2").bind(org).bind(&budget.scope_value).fetch_optional(&mut **tx).await?,
            "user" => sqlx::query_scalar("SELECT email FROM users WHERE org_id = $1 AND id::text = $2").bind(org).bind(&budget.scope_value).fetch_optional(&mut **tx).await?,
            "project" => sqlx::query_scalar("SELECT name FROM projects WHERE org_id = $1 AND id::text = $2").bind(org).bind(&budget.scope_value).fetch_optional(&mut **tx).await?,
            _ => budget.scope_value.clone(),
        };
        let mut item = serde_json::to_value(&budget)?;
        item["scopeLabel"] = json!(label);
        item["current"] = json!({"startsAt": starts, "endsAt": ends, "spentMicros": spent, "reservedMicros": reserved, "extraMicros": extra, "forecastMicros": forecast(spent, starts, ends, now)});
        out.push(item);
    }
    Ok(out)
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Value>>> {
    principal.require(Permission::BudgetsRead)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(status(&mut tx, principal.org).await?))
}

/// The budgets that apply to the caller, so anyone can ask for more. Amounts
/// that other people spent stay hidden: only a percentage is returned.
async fn mine(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Value>>> {
    let mut tx = principal.tx(&app).await?;
    let own = |scope: &str, value: &str| match scope {
        "team" | "department" => principal.teams.iter().any(|id| id.to_string() == value),
        "project" => principal.projects.iter().any(|id| id.to_string() == value),
        "user" => principal.user.to_string() == value,
        _ => true,
    };
    let items = status(&mut tx, principal.org).await?.into_iter().filter(|item| item["enabled"] == true && own(item["scope"].as_str().unwrap_or_default(), item["scopeValue"].as_str().unwrap_or_default()));
    Ok(Json(
        items
            .map(|item| {
                let now = &item["current"];
                let amount = |value: &Value| value.as_i64().unwrap_or_default();
                let limit = (amount(&item["limitMicros"]) + amount(&now["extraMicros"])).max(1);
                let used = i128::from(amount(&now["spentMicros"]) + amount(&now["reservedMicros"])) * 100 / i128::from(limit);
                json!({"id": item["id"], "name": item["name"], "scope": item["scope"], "hard": item["hard"], "endsAt": now["endsAt"], "percent": used as i64})
            })
            .collect(),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    name: String,
    scope: String,
    scope_value: Option<String>,
    period: String,
    period_days: Option<i32>,
    limit_micros: i64,
    #[serde(default)]
    hard: bool,
    #[serde(default = "yes")]
    block_unmeasured: bool,
    thresholds: Option<Vec<i32>>,
    #[serde(default = "yes")]
    enabled: bool,
}
fn yes() -> bool {
    true
}

async fn save(app: App, principal: Principal, id: Option<Uuid>, body: Input) -> Result<Json<Value>> {
    principal.require(Permission::BudgetsManage)?;
    let mut tx = principal.tx(&app).await?;
    let value = body.scope_value.filter(|_| body.scope != "organization");
    match (body.scope.as_str(), &value) {
        ("organization", _) => {}
        (_, None) => return Err(Error::bad("Choose what this budget applies to.")),
        ("provider" | "model" | "label", Some(text)) => pattern::validate(text).map_err(Error::BadRequest)?,
        (scope @ ("team" | "department" | "user" | "project"), Some(text)) => {
            let target: Uuid = text.parse().map_err(|_| Error::bad("Choose what this budget applies to."))?;
            let table = match scope { "user" => "users", "project" => "projects", _ => "teams" };
            let exists: bool = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE org_id = $1 AND id = $2)"))).bind(principal.org).bind(target).fetch_one(&mut *tx).await?;
            if !exists {
                return Err(Error::bad("Choose what this budget applies to."));
            }
        }
        _ => return Err(Error::bad("Unknown budget scope.")),
    }
    let mut thresholds = body.thresholds.unwrap_or(vec![50, 80, 100]);
    if thresholds.len() > 10 || thresholds.iter().any(|t| !(1..=500).contains(t)) {
        return Err(Error::bad("Use at most 10 thresholds from 1 to 500 percent."));
    }
    thresholds.sort_unstable();
    thresholds.dedup();
    let target = id.unwrap_or_else(Uuid::new_v4);
    let days = body.period_days.filter(|_| body.period == "custom");
    let label = name(&body.name, 120)?;
    if id.is_some() {
        let changed = sqlx::query("UPDATE budgets SET name=$3, scope=$4, scope_value=$5, period=$6, period_days=$7, limit_micros=$8, hard=$9, block_unmeasured=$10, thresholds=$11, enabled=$12 WHERE org_id=$1 AND id=$2")
            .bind(principal.org).bind(target).bind(&label).bind(&body.scope).bind(&value).bind(&body.period).bind(days).bind(body.limit_micros).bind(body.hard).bind(body.block_unmeasured).bind(&thresholds).bind(body.enabled).execute(&mut *tx).await?;
        if changed.rows_affected() == 0 {
            return Err(Error::NotFound);
        }
    } else {
        sqlx::query("INSERT INTO budgets (id, org_id, name, scope, scope_value, period, period_days, limit_micros, hard, block_unmeasured, thresholds, enabled, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)")
            .bind(target).bind(principal.org).bind(&label).bind(&body.scope).bind(&value).bind(&body.period).bind(days).bind(body.limit_micros).bind(body.hard).bind(body.block_unmeasured).bind(&thresholds).bind(body.enabled).bind(principal.user).execute(&mut *tx).await?;
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Budget, if id.is_some() { "budget.update" } else { "budget.create" }).target(format!("budget:{target}")).with("limitMicros", body.limit_micros).with("hard", body.hard).with("scope", body.scope).with("enabled", body.enabled)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": target})))
}
async fn create(State(app): State<App>, principal: Principal, Body(body): Body<Input>) -> Result<Json<Value>> {
    save(app, principal, None, body).await
}
async fn update(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<Input>) -> Result<Json<Value>> {
    save(app, principal, Some(id), body).await
}
async fn delete_budget(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::BudgetsManage)?;
    let mut tx = principal.tx(&app).await?;
    if sqlx::query("DELETE FROM budgets WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Budget, "budget.delete").target(format!("budget:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Days whose cost is far above the four weeks before.
async fn anomalies(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Value>>> {
    principal.require(Permission::BudgetsRead)?;
    let mut tx = principal.tx(&app).await?;
    let days: Vec<(NaiveDate, i64)> = sqlx::query_as(
        "SELECT d::date, COALESCE(sum(r.cost_micros), 0)::bigint FROM generate_series((now() AT TIME ZONE 'UTC')::date - 58, (now() AT TIME ZONE 'UTC')::date, interval '1 day') d
         LEFT JOIN usage_records r ON r.org_id = $1 AND (r.occurred_at AT TIME ZONE 'UTC')::date = d::date GROUP BY 1 ORDER BY 1",
    )
    .bind(principal.org).fetch_all(&mut *tx).await?;
    Ok(Json(unusual(&days).into_iter().map(|(day, cost, typical)| json!({"date": day, "costMicros": cost, "typicalMicros": typical})).collect()))
}

/// Compare each day with the median of the 28 days before it. A median is
/// not moved by one earlier spike.
fn unusual(days: &[(NaiveDate, i64)]) -> Vec<(NaiveDate, i64, i64)> {
    let median = |mut values: Vec<i64>| {
        values.sort_unstable();
        values.get(values.len() / 2).copied().unwrap_or(0)
    };
    (28..days.len())
        .filter_map(|index| {
            let window: Vec<i64> = days[index - 28..index].iter().map(|(_, cost)| *cost).filter(|cost| *cost > 0).collect();
            if window.len() < 7 {
                return None;
            }
            let typical = median(window.clone());
            let spread = median(window.iter().map(|cost| (cost - typical).abs()).collect());
            let (day, cost) = days[index];
            // At least double, one dollar more, and outside the usual spread.
            (cost > typical * 2 && cost - typical > 1_000_000 && cost - typical > spread * 5).then_some((day, cost, typical))
        })
        .collect()
}

// --- Approval requests -----------------------------------------------------

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Approval {
    id: Uuid,
    kind: String,
    requester_id: Uuid,
    requester_email: String,
    summary: String,
    details: Value,
    reason: String,
    status: String,
    decided_by_email: Option<String>,
    decided_at: Option<DateTime<Utc>>,
    decision_note: String,
    created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ApprovalFilter {
    status: Option<String>,
    mine: bool,
}

async fn approvals(State(app): State<App>, principal: Principal, Q(filter): Q<ApprovalFilter>) -> Result<Json<Vec<Approval>>> {
    let mut tx = principal.tx(&app).await?;
    Ok(Json(
        sqlx::query_as(
            "SELECT a.id, a.kind, a.requester_id, u.email AS requester_email, a.summary, a.details, a.reason, CASE WHEN a.status = 'pending' AND a.expires_at < now() THEN 'expired' ELSE a.status END AS status,
                    d.email AS decided_by_email, a.decided_at, a.decision_note, a.created_at, a.expires_at
             FROM approvals a JOIN users u ON u.org_id = a.org_id AND u.id = a.requester_id LEFT JOIN users d ON d.org_id = a.org_id AND d.id = a.decided_by
             WHERE a.org_id = $1 AND (a.requester_id = $2 OR (NOT $3 AND ((a.kind = 'dlp' AND $4) OR (a.kind = 'budget' AND $5))))
               AND ($6::text IS NULL OR a.status = $6) ORDER BY a.created_at DESC LIMIT 200",
        )
        .bind(principal.org).bind(principal.user).bind(filter.mine).bind(principal.can(Permission::SecurityApprove)).bind(principal.can(Permission::BudgetApprove)).bind(filter.status)
        .fetch_all(&mut *tx).await?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    kind: String,
    /// `dlp`: the hash of the content. The content itself is not accepted.
    #[serde(default)]
    fingerprint: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    reason: String,
    budget_id: Option<Uuid>,
    extra_micros: Option<i64>,
}

async fn request_approval(State(app): State<App>, principal: Principal, Body(body): Body<Request>) -> Result<Json<Value>> {
    app.limits.check(&format!("approval:{}", principal.user), 30, 3600)?;
    let clean = |text: &str, limit: usize| text.chars().filter(|c| !c.is_control()).take(limit).collect::<String>();
    let mut tx = principal.tx(&app).await?;
    let (fingerprint, summary, details, permission) = match body.kind.as_str() {
        "dlp" => {
            if body.fingerprint.len() != 64 || !body.fingerprint.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err(Error::bad("The fingerprint is not valid."));
            }
            (body.fingerprint.to_lowercase(), clean(&body.summary, 300), json!({}), Permission::SecurityApprove)
        }
        "budget" => {
            let budget = body.budget_id.ok_or(Error::bad("Choose a budget."))?;
            let extra = body.extra_micros.filter(|extra| (1..=1_000_000_000_000).contains(extra)).ok_or(Error::bad("Enter an amount."))?;
            let label: String = sqlx::query_scalar("SELECT name FROM budgets WHERE org_id = $1 AND id = $2").bind(principal.org).bind(budget).fetch_one(&mut *tx).await?;
            (budget.to_string(), format!("{} more for \"{label}\"", dollars(extra)), json!({"budgetId": budget, "extraMicros": extra}), Permission::BudgetApprove)
        }
        _ => return Err(Error::bad("Unknown request.")),
    };
    // An expired request would otherwise block a new one for the same content.
    sqlx::query("UPDATE approvals SET status = 'expired' WHERE org_id = $1 AND status = 'pending' AND expires_at < now()").bind(principal.org).execute(&mut *tx).await?;
    let existing: Option<Uuid> = sqlx::query_scalar("SELECT id FROM approvals WHERE org_id = $1 AND requester_id = $2 AND kind = $3 AND fingerprint = $4 AND status = 'pending'").bind(principal.org).bind(principal.user).bind(&body.kind).bind(&fingerprint).fetch_optional(&mut *tx).await?;
    if let Some(id) = existing {
        return Ok(Json(json!({"id": id})));
    }
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO approvals (id, org_id, kind, requester_id, device_id, fingerprint, summary, details, reason, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + interval '3 days')")
        .bind(id).bind(principal.org).bind(&body.kind).bind(principal.user).bind(principal.device).bind(&fingerprint).bind(&summary).bind(details).bind(clean(&body.reason, 1000)).execute(&mut *tx).await?;
    for user in crate::collaboration::holders(&mut tx, principal.org, permission).await? {
        crate::collaboration::notify(&mut tx, principal.org, user, "approval", &format!("{} asks for approval: {summary}", principal.email), Some("/approvals")).await?;
    }
    audit::record(&mut tx, &principal, AuditEvent::new(if body.kind == "dlp" { Category::Dlp } else { Category::Budget }, "approval.request").outcome(Outcome::Asked).target(format!("approval:{id}"))).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Decide {
    approve: bool,
    #[serde(default)]
    note: String,
}

async fn decide(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<Decide>) -> Result<StatusCode> {
    let mut tx = principal.tx(&app).await?;
    let (kind, requester, details, status, expired): (String, Uuid, Value, String, bool) = sqlx::query_as("SELECT kind, requester_id, details, status, expires_at < now() FROM approvals WHERE org_id = $1 AND id = $2 FOR UPDATE").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    principal.require(if kind == "dlp" { Permission::SecurityApprove } else { Permission::BudgetApprove })?;
    if requester == principal.user {
        return Err(Error::Forbidden("Someone else must decide your own request.".into()));
    }
    if status != "pending" || expired {
        return Err(Error::conflict("This request was already decided or has expired."));
    }
    // A DLP approval is short-lived: it covers one resend of the same content.
    sqlx::query("UPDATE approvals SET status = $3, decided_by = $4, decided_at = now(), decision_note = $5, expires_at = CASE WHEN $3 = 'approved' THEN now() + interval '24 hours' ELSE expires_at END WHERE org_id = $1 AND id = $2")
        .bind(principal.org).bind(id).bind(if body.approve { "approved" } else { "denied" }).bind(principal.user).bind(body.note.chars().take(1000).collect::<String>()).execute(&mut *tx).await?;
    if let (true, Some(budget), Some(extra)) = (body.approve, details["budgetId"].as_str().and_then(|id| id.parse::<Uuid>().ok()), details["extraMicros"].as_i64()) {
        let found: Budget = sqlx::query_as(sqlx::AssertSqlSafe(format!("SELECT {COLUMNS} FROM budgets WHERE org_id = $1 AND id = $2"))).bind(principal.org).bind(budget).fetch_one(&mut *tx).await?;
        let (starts, ends) = period(&found, Utc::now());
        lock_period(&mut tx, principal.org, &found, starts, ends).await?;
        sqlx::query("UPDATE budget_periods SET extra_micros = extra_micros + $4 WHERE org_id = $1 AND budget_id = $2 AND starts_at = $3").bind(principal.org).bind(budget).bind(starts).bind(extra).execute(&mut *tx).await?;
    }
    crate::collaboration::notify(&mut tx, principal.org, requester, "approval", if body.approve { "Your request was approved" } else { "Your request was declined" }, Some("/approvals")).await?;
    let category = if kind == "dlp" { Category::Dlp } else { Category::Budget };
    // Not `denied`: declining a request is not a data protection incident.
    audit::record(&mut tx, &principal, AuditEvent::new(category, if body.approve { "approval.approve" } else { "approval.decline" }).target(format!("approval:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Whether the caller has a valid approval for this exact content. It is used
/// up by the answer.
async fn redeem(State(app): State<App>, principal: Principal, Path(fingerprint): Path<String>) -> Result<Json<Value>> {
    let mut tx = principal.tx(&app).await?;
    let id: Option<Uuid> = sqlx::query_scalar("UPDATE approvals SET status = 'expired' WHERE id = (SELECT id FROM approvals WHERE org_id = $1 AND requester_id = $2 AND kind = 'dlp' AND fingerprint = $3 AND status = 'approved' AND expires_at > now() LIMIT 1 FOR UPDATE) RETURNING id")
        .bind(principal.org).bind(principal.user).bind(fingerprint.to_lowercase()).fetch_optional(&mut *tx).await?;
    if let Some(id) = id {
        audit::record(&mut tx, &principal, AuditEvent::new(Category::Dlp, "approval.use").outcome(Outcome::Allowed).target(format!("approval:{id}"))).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"approved": id.is_some()})))
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/budgets", get(list).post(create))
        .route("/v1/budgets/{id}", put(update).delete(delete_budget))
        .route("/v1/budgets/mine", get(mine))
        .route("/v1/budgets/anomalies", get(anomalies))
        .route("/v1/spending/reserve", post(reserve_route))
        .route("/v1/spending/release", post(release_route))
        .route("/v1/approvals", get(approvals).post(request_approval))
        .route("/v1/approvals/{id}", put(decide))
        .route("/v1/approvals/redeem/{fingerprint}", post(redeem))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn budget(kind: &str, days: Option<i32>) -> Budget {
        Budget { id: Uuid::nil(), name: "b".into(), scope: "organization".into(), scope_value: None, period: kind.into(), period_days: days, anchor: NaiveDate::from_ymd_opt(2026, 1, 5).unwrap(), limit_micros: 1, hard: true, block_unmeasured: true, thresholds: vec![], enabled: true }
    }

    #[test]
    fn periods_cover_every_moment_once() {
        let at = |text: &str| text.parse::<DateTime<Utc>>().unwrap();
        assert_eq!(period(&budget("monthly", None), at("2026-12-31T23:59:59Z")), (at("2026-12-01T00:00:00Z"), at("2027-01-01T00:00:00Z")));
        assert_eq!(period(&budget("daily", None), at("2026-02-28T12:00:00Z")).1, at("2026-03-01T00:00:00Z"));
        assert_eq!(period(&budget("custom", Some(14)), at("2026-01-18T23:00:00Z")).0, at("2026-01-05T00:00:00Z"));
        assert_eq!(period(&budget("custom", Some(14)), at("2026-01-19T00:00:00Z")).0, at("2026-01-19T00:00:00Z"));
        assert_eq!(period(&budget("custom", Some(14)), at("2026-01-04T00:00:00Z")).0, at("2025-12-22T00:00:00Z"));
    }

    #[test]
    fn forecasts_wait_for_enough_data() {
        let (starts, ends) = (Utc::now() - Duration::days(10), Utc::now() + Duration::days(20));
        assert_eq!(forecast(10_000_000, starts, ends, starts + Duration::hours(2)), None);
        assert_eq!(forecast(10_000_000, starts, ends, starts + Duration::days(10)), Some(30_000_000));
    }

    #[test]
    fn a_spike_is_unusual_but_normal_variation_is_not() {
        let start = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
        let mut days: Vec<(NaiveDate, i64)> = (0..40).map(|i| (start + Duration::days(i), 10_000_000 + (i % 5) * 1_000_000)).collect();
        assert!(unusual(&days).is_empty());
        days[35].1 = 90_000_000;
        assert_eq!(unusual(&days).iter().map(|x| x.0).collect::<Vec<_>>(), [days[35].0]);
    }
}
