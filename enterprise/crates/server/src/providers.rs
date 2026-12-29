//! Approved AI providers and models for the gateway.

use crate::app::{name, App, Body, Path};
use crate::audit;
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

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Provider {
    id: Uuid,
    name: String,
    api: String,
    base_url: String,
    has_credential: bool,
    enabled: bool,
    timeout_seconds: i32,
    max_retries: i32,
    health: String,
    health_checked_at: Option<DateTime<Utc>>,
    health_error: Option<String>,
    models: i64,
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Provider>>> {
    principal.require(Permission::ProvidersRead)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(sqlx::query_as("SELECT p.id, p.name, p.api, p.base_url, p.credential IS NOT NULL AS has_credential, p.enabled, p.timeout_seconds, p.max_retries, p.health, p.health_checked_at, p.health_error, (SELECT count(*) FROM models m WHERE m.org_id = p.org_id AND m.provider_id = p.id) AS models FROM providers p WHERE p.org_id = $1 ORDER BY lower(p.name)").bind(principal.org).fetch_all(&mut *tx).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProviderInput {
    name: String,
    api: String,
    base_url: String,
    /// Leave empty to keep the stored credential.
    credential: Option<String>,
    #[serde(default)]
    remove_credential: bool,
    #[serde(default = "yes")]
    enabled: bool,
    #[serde(default = "timeout")]
    timeout_seconds: i32,
    #[serde(default = "retries")]
    max_retries: i32,
}
fn yes() -> bool {
    true
}
fn timeout() -> i32 {
    600
}
fn retries() -> i32 {
    2
}

async fn save(app: App, principal: Principal, id: Option<Uuid>, body: ProviderInput) -> Result<Json<Value>> {
    principal.require(Permission::ProvidersManage)?;
    let base = app.http.check(body.base_url.trim())?;
    if base.query().is_some() || base.fragment().is_some() {
        return Err(Error::bad("Enter the base URL without a query."));
    }
    let base = base.as_str().trim_end_matches('/').to_string();
    let credential = body.credential.as_deref().map(str::trim).filter(|key| !key.is_empty()).map(|key| app.sealer.seal(principal.org, "provider", key.as_bytes())).transpose()?;
    let target = id.unwrap_or_else(Uuid::new_v4);
    let label = name(&body.name, 80)?;
    let mut tx = principal.tx(&app).await?;
    if id.is_some() {
        let before: String = sqlx::query_scalar("SELECT base_url FROM providers WHERE org_id = $1 AND id = $2 FOR UPDATE").bind(principal.org).bind(target).fetch_one(&mut *tx).await?;
        // Otherwise a changed address would receive the stored credential.
        if before != base && credential.is_none() && !body.remove_credential {
            let stored: bool = sqlx::query_scalar("SELECT credential IS NOT NULL FROM providers WHERE org_id = $1 AND id = $2").bind(principal.org).bind(target).fetch_one(&mut *tx).await?;
            if stored {
                return Err(Error::bad("Enter the credential again when you change the address."));
            }
        }
        sqlx::query("UPDATE providers SET name=$3, api=$4, base_url=$5, credential = CASE WHEN $7 THEN NULL ELSE COALESCE($6, credential) END, enabled=$8, timeout_seconds=$9, max_retries=$10, health='unknown', health_error=NULL WHERE org_id=$1 AND id=$2")
            .bind(principal.org).bind(target).bind(&label).bind(&body.api).bind(&base).bind(&credential).bind(body.remove_credential).bind(body.enabled).bind(body.timeout_seconds).bind(body.max_retries).execute(&mut *tx).await?;
    } else {
        sqlx::query("INSERT INTO providers (id, org_id, name, api, base_url, credential, enabled, timeout_seconds, max_retries) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)")
            .bind(target).bind(principal.org).bind(&label).bind(&body.api).bind(&base).bind(&credential).bind(body.enabled).bind(body.timeout_seconds).bind(body.max_retries).execute(&mut *tx).await?;
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, if id.is_some() { "provider.update" } else { "provider.create" }).target(format!("provider:{target}")).with("name", label).with("host", app.http.check(&base)?.host_str().unwrap_or_default()).with("enabled", body.enabled).with("credentialChanged", credential.is_some() || body.remove_credential)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": target})))
}
async fn create(State(app): State<App>, principal: Principal, Body(body): Body<ProviderInput>) -> Result<Json<Value>> {
    save(app, principal, None, body).await
}
async fn update(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<ProviderInput>) -> Result<Json<Value>> {
    save(app, principal, Some(id), body).await
}
async fn delete_provider(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::ProvidersManage)?;
    let mut tx = principal.tx(&app).await?;
    if sqlx::query("DELETE FROM providers WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "provider.delete").target(format!("provider:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Ask the provider for its model list. This costs nothing and shows whether
/// the address and the credential work.
pub async fn check(app: &App, org: Uuid, id: Uuid) -> Result<(String, Option<String>, Vec<String>)> {
    let mut tx = crate::db::tenant(&app.pool, org).await?;
    let (api, base, sealed): (String, String, Option<Vec<u8>>) = sqlx::query_as("SELECT api, base_url, credential FROM providers WHERE org_id = $1 AND id = $2").bind(org).bind(id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    let credential = sealed.map(|sealed| app.sealer.open_text(org, "provider", &sealed)).transpose()?;
    let outcome = async {
        let request = app.http.get(&format!("{base}/models")).map_err(|error| error.parts().2)?.timeout(std::time::Duration::from_secs(15));
        let response = authorize(request, &api, credential.as_deref()).send().await.map_err(crate::http::describe)?;
        let status = response.status();
        if !status.is_success() {
            return Err(match status.as_u16() {
                401 | 403 => "The provider refused the credential.".to_string(),
                code => format!("The provider answered with status {code}."),
            });
        }
        let body = crate::http::body(response, 8 * 1024 * 1024).await.map_err(|error| error.parts().2)?;
        let value: Value = serde_json::from_slice(&body).map_err(|_| "The provider did not return a model list.".to_string())?;
        Ok(value["data"].as_array().map(|items| items.iter().filter_map(|item| item["id"].as_str().map(str::to_string)).collect::<Vec<_>>()).unwrap_or_default())
    }
    .await;
    let (health, error, models) = match outcome {
        Ok(models) => ("healthy", None, models),
        Err(error) => ("down", Some(error), Vec::new()),
    };
    let mut tx = crate::db::tenant(&app.pool, org).await?;
    sqlx::query("UPDATE providers SET health = $3, health_error = $4, health_checked_at = now() WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(health).bind(&error).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok((health.into(), error, models))
}

pub fn authorize(request: reqwest::RequestBuilder, api: &str, credential: Option<&str>) -> reqwest::RequestBuilder {
    match (api, credential) {
        ("anthropic", Some(key)) => request.header("x-api-key", key).header("anthropic-version", "2023-06-01"),
        ("anthropic", None) => request.header("anthropic-version", "2023-06-01"),
        (_, Some(key)) => request.bearer_auth(key),
        _ => request,
    }
}

async fn test(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Value>> {
    principal.require(Permission::ProvidersManage)?;
    app.limits.check(&format!("provider-test:{}", principal.org), 30, 60)?;
    let (health, error, models) = check(&app, principal.org, id).await?;
    Ok(Json(json!({"health": health, "error": error, "models": models})))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Model {
    id: Uuid,
    provider_id: Uuid,
    provider_name: String,
    name: String,
    upstream_name: String,
    enabled: bool,
    context_tokens: Option<i32>,
    max_output_tokens: Option<i32>,
    fallback_id: Option<Uuid>,
}

async fn models(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Model>>> {
    principal.require(Permission::ProvidersRead)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(sqlx::query_as("SELECT m.id, m.provider_id, p.name AS provider_name, m.name, m.upstream_name, m.enabled, m.context_tokens, m.max_output_tokens, m.fallback_id FROM models m JOIN providers p ON p.org_id = m.org_id AND p.id = m.provider_id WHERE m.org_id = $1 ORDER BY m.name").bind(principal.org).fetch_all(&mut *tx).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ModelInput {
    provider_id: Uuid,
    name: String,
    upstream_name: Option<String>,
    #[serde(default = "yes")]
    enabled: bool,
    context_tokens: Option<i32>,
    max_output_tokens: Option<i32>,
    fallback_id: Option<Uuid>,
}

async fn save_model(app: App, principal: Principal, id: Option<Uuid>, body: ModelInput) -> Result<Json<Value>> {
    principal.require(Permission::ProvidersManage)?;
    let target = id.unwrap_or_else(Uuid::new_v4);
    let label = name(&body.name, 200)?;
    let upstream = body.upstream_name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).unwrap_or(label.clone());
    let mut tx = principal.tx(&app).await?;
    if let Some(fallback) = body.fallback_id {
        let apis: Vec<String> = sqlx::query_scalar("SELECT DISTINCT api FROM providers WHERE org_id = $1 AND (id = $2 OR id = (SELECT provider_id FROM models WHERE org_id = $1 AND id = $3))").bind(principal.org).bind(body.provider_id).bind(fallback).fetch_all(&mut *tx).await?;
        if apis.len() != 1 {
            return Err(Error::bad("The fallback model must use the same API format."));
        }
    }
    if id.is_some() {
        let changed = sqlx::query("UPDATE models SET provider_id=$3, name=$4, upstream_name=$5, enabled=$6, context_tokens=$7, max_output_tokens=$8, fallback_id=$9 WHERE org_id=$1 AND id=$2")
            .bind(principal.org).bind(target).bind(body.provider_id).bind(&label).bind(&upstream).bind(body.enabled).bind(body.context_tokens).bind(body.max_output_tokens).bind(body.fallback_id).execute(&mut *tx).await?;
        if changed.rows_affected() == 0 {
            return Err(Error::NotFound);
        }
    } else {
        sqlx::query("INSERT INTO models (id, org_id, provider_id, name, upstream_name, enabled, context_tokens, max_output_tokens, fallback_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)")
            .bind(target).bind(principal.org).bind(body.provider_id).bind(&label).bind(&upstream).bind(body.enabled).bind(body.context_tokens).bind(body.max_output_tokens).bind(body.fallback_id).execute(&mut *tx).await?;
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, if id.is_some() { "model.update" } else { "model.create" }).target(format!("model:{target}")).with("name", label).with("enabled", body.enabled)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": target})))
}
async fn create_model(State(app): State<App>, principal: Principal, Body(body): Body<ModelInput>) -> Result<Json<Value>> {
    save_model(app, principal, None, body).await
}
async fn update_model(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<ModelInput>) -> Result<Json<Value>> {
    save_model(app, principal, Some(id), body).await
}
async fn delete_model(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::ProvidersManage)?;
    let mut tx = principal.tx(&app).await?;
    if sqlx::query("DELETE FROM models WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Administration, "model.delete").target(format!("model:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/providers", get(list).post(create))
        .route("/v1/providers/{id}", put(update).delete(delete_provider))
        .route("/v1/providers/{id}/test", post(test))
        .route("/v1/models", get(models).post(create_model))
        .route("/v1/models/{id}", put(update_model).delete(delete_model))
}
