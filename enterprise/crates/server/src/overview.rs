//! Figures for the console's overview and security pages.

use crate::app::{App, Q};
use crate::error::Result;
use crate::permission::Permission;
use crate::principal::Principal;
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

/// Each part appears only when the caller may see it. The console shows no
/// tile for a missing part, never a zero.
async fn overview(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    let mut tx = principal.tx(&app).await?;
    let mut out = json!({});
    let org = principal.org;
    if principal.can(Permission::MembersRead) {
        let row: (i64, i64) = sqlx::query_as("SELECT count(*) FILTER (WHERE status = 'active'), count(*) FILTER (WHERE status = 'active' AND last_seen_at > now() - interval '30 days') FROM users WHERE org_id = $1").bind(org).fetch_one(&mut *tx).await?;
        out["members"] = json!({"total": row.0, "active30Days": row.1});
    }
    if principal.can(Permission::DevicesRead) {
        let row: (i64, i64, i64) = sqlx::query_as("SELECT count(*), count(*) FILTER (WHERE d.policy_status = 'applied' AND d.policy_revision >= o.policy_revision), count(*) FILTER (WHERE d.policy_status = 'failed') FROM devices d JOIN organizations o ON o.id = d.org_id WHERE d.org_id = $1 AND d.revoked_at IS NULL").bind(org).fetch_one(&mut *tx).await?;
        out["devices"] = json!({"total": row.0, "upToDate": row.1, "failed": row.2});
    }
    if principal.can(Permission::UsageRead) {
        let month = "date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'";
        let row: (Option<i64>, Option<i64>, i64, i64, i64) = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT (sum(cost_micros) FILTER (WHERE cost_basis = 'priced'))::bigint, (sum(cost_micros) FILTER (WHERE cost_basis = 'estimated'))::bigint, count(*) FILTER (WHERE cost_basis = 'unavailable'), count(*), count(*) FILTER (WHERE failed) FROM usage_records WHERE org_id = $1 AND occurred_at >= {month}"
        ))).bind(org).fetch_one(&mut *tx).await?;
        out["spend"] = json!({"pricedMicros": row.0, "estimatedMicros": row.1, "requestsWithoutCost": row.2, "requests": row.3, "failed": row.4});
        let models: Vec<(String, String, i64)> = sqlx::query_as("SELECT provider, model, count(*) FROM usage_records WHERE org_id = $1 AND occurred_at > now() - interval '30 days' GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2 LIMIT 5").bind(org).fetch_all(&mut *tx).await?;
        out["models"] = json!(models.into_iter().map(|(provider, model, requests)| json!({"provider": provider, "model": model, "requests": requests})).collect::<Vec<_>>());
        let days: Vec<(NaiveDate, i64, Option<i64>)> = sqlx::query_as("SELECT d::date, count(r.id), sum(r.cost_micros)::bigint FROM generate_series((now() AT TIME ZONE 'UTC')::date - 29, (now() AT TIME ZONE 'UTC')::date, interval '1 day') d LEFT JOIN usage_records r ON r.org_id = $1 AND (r.occurred_at AT TIME ZONE 'UTC')::date = d::date AND r.occurred_at > now() - interval '31 days' GROUP BY 1 ORDER BY 1").bind(org).fetch_all(&mut *tx).await?;
        out["trend"] = json!(days.into_iter().map(|(day, requests, cost)| json!({"date": day, "requests": requests, "costMicros": cost})).collect::<Vec<_>>());
    }
    if principal.can(Permission::BudgetsRead) {
        out["budgets"] = json!(crate::budgets::status(&mut tx, org).await?.into_iter().filter(|budget| budget["enabled"] == true).take(5).collect::<Vec<_>>());
    }
    if principal.can(Permission::IncidentsRead) {
        let row: (i64, i64) = sqlx::query_as("SELECT count(*) FILTER (WHERE status <> 'resolved'), count(*) FILTER (WHERE status <> 'resolved' AND severity IN ('high', 'critical')) FROM incidents WHERE org_id = $1").bind(org).fetch_one(&mut *tx).await?;
        out["incidents"] = json!({"open": row.0, "serious": row.1});
    }
    if principal.can(Permission::AuditRead) {
        let denied: i64 = sqlx::query_scalar("SELECT count(*) FROM audit_events WHERE org_id = $1 AND outcome = 'denied' AND occurred_at > now() - interval '30 days'").bind(org).fetch_one(&mut *tx).await?;
        out["violations30Days"] = json!(denied);
    }
    let pending: i64 = sqlx::query_scalar("SELECT count(*) FROM approvals WHERE org_id = $1 AND status = 'pending' AND expires_at > now() AND requester_id <> $2 AND ((kind = 'dlp' AND $3) OR (kind = 'budget' AND $4))")
        .bind(org).bind(principal.user).bind(principal.can(Permission::SecurityApprove)).bind(principal.can(Permission::BudgetApprove)).fetch_one(&mut *tx).await?;
    out["pendingApprovals"] = json!(pending);
    if principal.can(Permission::ProvidersRead) {
        type Row = (String, String, Option<DateTime<Utc>>, Option<String>);
        let providers: Vec<Row> = sqlx::query_as("SELECT name, health, health_checked_at, health_error FROM providers WHERE org_id = $1 AND enabled ORDER BY lower(name)").bind(org).fetch_all(&mut *tx).await?;
        out["providers"] = json!(providers.into_iter().map(|(name, health, at, error)| json!({"name": name, "health": health, "checkedAt": at, "error": error})).collect::<Vec<_>>());
    }
    if principal.can(Permission::IntegrationsManage) {
        let failing: i64 = sqlx::query_scalar("SELECT count(*) FROM webhooks WHERE org_id = $1 AND enabled AND failures > 0").bind(org).fetch_one(&mut *tx).await?;
        out["failingWebhooks"] = json!(failing);
    }
    Ok(Json(out))
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Range {
    days: Option<i32>,
}

async fn security(State(app): State<App>, principal: Principal, Q(range): Q<Range>) -> Result<Json<Value>> {
    principal.require(Permission::AuditRead)?;
    let days = range.days.unwrap_or(30).clamp(1, 366);
    let org = principal.org;
    let mut tx = principal.tx(&app).await?;
    let totals: (i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE outcome = 'denied'), count(*) FILTER (WHERE category = 'dlp' AND outcome IN ('denied', 'redacted')), count(*) FILTER (WHERE category = 'fileAccess' AND outcome = 'denied'),
                count(*) FILTER (WHERE category = 'policyViolation' AND outcome = 'denied' AND (metadata->>'rule' LIKE 'providers.%' OR metadata->>'rule' LIKE 'agents.%' OR metadata->>'rule' LIKE 'models.%')),
                count(*) FILTER (WHERE category = 'policyViolation' AND outcome = 'denied')
         FROM audit_events WHERE org_id = $1 AND occurred_at > now() - make_interval(days => $2)",
    )
    .bind(org).bind(days).fetch_one(&mut *tx).await?;
    let trend: Vec<(NaiveDate, i64, i64, i64)> = sqlx::query_as(
        "SELECT d::date, count(e.seq) FILTER (WHERE e.category = 'policyViolation'), count(e.seq) FILTER (WHERE e.category = 'dlp'), count(e.seq) FILTER (WHERE e.category = 'fileAccess')
         FROM generate_series((now() AT TIME ZONE 'UTC')::date - ($2 - 1), (now() AT TIME ZONE 'UTC')::date, interval '1 day') d
         LEFT JOIN audit_events e ON e.org_id = $1 AND (e.occurred_at AT TIME ZONE 'UTC')::date = d::date AND e.outcome IN ('denied', 'redacted') AND e.occurred_at > now() - make_interval(days => $2 + 1) GROUP BY 1 ORDER BY 1",
    )
    .bind(org).bind(days).fetch_all(&mut *tx).await?;
    let rules: Vec<(String, i64)> = sqlx::query_as("SELECT COALESCE(metadata->>'rule', category), count(*) FROM audit_events WHERE org_id = $1 AND outcome = 'denied' AND occurred_at > now() - make_interval(days => $2) GROUP BY 1 ORDER BY 2 DESC LIMIT 10").bind(org).bind(days).fetch_all(&mut *tx).await?;
    let sync: (i64, i64, Option<DateTime<Utc>>, Option<i64>) = sqlx::query_as(
        "SELECT count(*), count(*) FILTER (WHERE last_seen_at < now() - interval '3 days'), min(last_seen_at), sum(audit_backlog)::bigint FROM devices WHERE org_id = $1 AND revoked_at IS NULL",
    )
    .bind(org).fetch_one(&mut *tx).await?;
    let severities: Vec<(String, i64)> = sqlx::query_as("SELECT severity, count(*) FROM incidents WHERE org_id = $1 AND status <> 'resolved' GROUP BY 1").bind(org).fetch_all(&mut *tx).await?;
    let checkpoint: Option<(i64, DateTime<Utc>)> = sqlx::query_as("SELECT seq, signed_at FROM audit_checkpoints WHERE org_id = $1 ORDER BY seq DESC LIMIT 1").bind(org).fetch_optional(&mut *tx).await?;
    Ok(Json(json!({
        "days": days,
        "blocked": totals.0, "dlp": totals.1, "protectedFiles": totals.2, "unapprovedAi": totals.3, "violations": totals.4,
        "trend": trend.into_iter().map(|(day, policy, dlp, files)| json!({"date": day, "policy": policy, "dlp": dlp, "files": files})).collect::<Vec<_>>(),
        "topRules": rules.into_iter().map(|(rule, count)| json!({"rule": rule, "count": count})).collect::<Vec<_>>(),
        "openIncidents": severities.into_iter().map(|(severity, count)| (severity, json!(count))).collect::<serde_json::Map<_, _>>(),
        "auditSync": {"devices": sync.0, "silentDevices": sync.1, "oldestContact": sync.2, "waitingEvents": sync.3.unwrap_or(0)},
        "lastCheckpoint": checkpoint.map(|(seq, at)| json!({"seq": seq, "signedAt": at})),
    })))
}

pub fn routes() -> Router<App> {
    Router::new().route("/v1/overview", get(overview)).route("/v1/security", get(security))
}
