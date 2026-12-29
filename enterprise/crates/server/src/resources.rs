//! The shared library: skills, prompts, standards, workflows, plugins,
//! connectors and agent configurations.

use crate::app::{name, App, Body, Path, Q};
use crate::audit;
use crate::db::Tx;
use crate::error::{Error, Result};
use crate::permission::Permission;
use crate::principal::Principal;
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use lmcode_enterprise_core::audit::{AuditEvent, Category, Outcome};
use lmcode_enterprise_core::canonical;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use uuid::Uuid;

const CONTENT_LIMIT: usize = 1024 * 1024;

/// Work out what a resource asks for. Authors cannot leave this out, so a
/// new version that gains a permission is visible to its reviewer and to
/// everyone who already installed it.
fn capabilities(kind: &str, content: &Value) -> Result<Vec<String>> {
    let text = |key: &str| content[key].as_str().map(str::trim).filter(|value| !value.is_empty());
    let mut out: BTreeSet<String> = BTreeSet::new();
    let allowed: &[&str] = match kind {
        "prompt" | "standard" | "instructions" => {
            text("text").ok_or(Error::bad("Enter the text."))?;
            &["text"]
        }
        "checklist" => {
            let items = content["items"].as_array().ok_or(Error::bad("Add at least one item."))?;
            if items.is_empty() || items.iter().any(|item| !item.is_string()) {
                return Err(Error::bad("Add at least one item."));
            }
            &["items"]
        }
        "skill" => {
            text("text").ok_or(Error::bad("Enter the skill instructions."))?;
            for file in content["files"].as_array().into_iter().flatten() {
                let path = file["path"].as_str().unwrap_or_default();
                let safe = !path.is_empty() && !path.starts_with(['/', '\\']) && !path.contains(':') && !path.split(['/', '\\']).any(|part| part.is_empty() || part == "." || part == "..");
                if !safe || !file["text"].is_string() {
                    return Err(Error::bad("Skill files need a relative path and text."));
                }
                let lower = path.to_ascii_lowercase();
                if [".py", ".sh", ".js", ".ts", ".rb", ".ps1", ".bat", ".cmd", ".pl"].iter().any(|end| lower.ends_with(end)) || file["text"].as_str().is_some_and(|text| text.starts_with("#!")) {
                    out.insert("script".into());
                }
            }
            for tool in content["allowedTools"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                out.insert(format!("tool:{tool}"));
            }
            &["text", "files", "allowedTools"]
        }
        "workflow" => {
            let steps = content["steps"].as_array().filter(|steps| !steps.is_empty()).ok_or(Error::bad("Add at least one step."))?;
            for step in steps {
                if !step["prompt"].is_string() {
                    return Err(Error::bad("Each step needs a prompt."));
                }
                for tool in step["tools"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                    out.insert(format!("tool:{tool}"));
                }
            }
            &["steps"]
        }
        "connector" => {
            match (text("url"), text("command")) {
                (Some(url), None) => {
                    let parsed: url::Url = url.parse().map_err(|_| Error::bad("Enter a valid connector address."))?;
                    if parsed.scheme() != "https" && !lmcode_enterprise_core::pattern::is_loopback(url) {
                        return Err(Error::bad("Use an https address."));
                    }
                    out.insert(format!("network:{}", parsed.host_str().unwrap_or_default()));
                }
                (None, Some(command)) => {
                    out.insert(format!("run:{command}"));
                }
                _ => return Err(Error::bad("Enter an address or a command, not both.")),
            }
            for name in content["environment"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                out.insert(format!("environment:{name}"));
            }
            &["url", "command", "args", "environment", "description"]
        }
        "plugin" => {
            let source = text("source").ok_or(Error::bad("Enter the plugin source."))?;
            let digest = text("sha256").filter(|hash| hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit())).ok_or(Error::bad("Enter the SHA-256 of the approved plugin package."))?;
            out.insert(format!("plugin:{source}@{}", &digest[..12]));
            for item in content["permissions"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                out.insert(format!("plugin-permission:{item}"));
            }
            &["source", "sha256", "permissions"]
        }
        "projectTemplate" => {
            let files = content["files"].as_array().filter(|files| !files.is_empty()).ok_or(Error::bad("Add at least one file."))?;
            for file in files {
                let path = file["path"].as_str().unwrap_or_default();
                if path.is_empty() || path.starts_with(['/', '\\']) || path.contains(':') || path.split(['/', '\\']).any(|part| part.is_empty() || part == ".." || part == ".") || !file["text"].is_string() {
                    return Err(Error::bad("Template files need a relative path and text."));
                }
            }
            out.insert("write-files".into());
            &["files"]
        }
        "agent" => {
            text("driver").ok_or(Error::bad("Choose an agent."))?;
            if let Some(mode) = text("approvalMode") {
                out.insert(format!("approval-mode:{mode}"));
            }
            out.insert(format!("agent:{}", text("driver").unwrap_or_default()));
            &["driver", "model", "approvalMode", "description"]
        }
        _ => return Err(Error::bad("Unknown resource type.")),
    };
    // An ignored field could hide something the reviewer should have seen.
    if let Some(extra) = content.as_object().ok_or(Error::bad("The content must be an object."))?.keys().find(|key| !allowed.contains(&key.as_str())) {
        return Err(Error::bad(format!("\"{extra}\" is not a setting of this resource type.")));
    }
    // Secrets do not belong in a library that many people install.
    let scanner = lmcode_enterprise_core::dlp::Scanner::new(&[credential_rules("block")?]).map_err(Error::Internal)?;
    let report = scanner.scan_json(&mut content.clone());
    if !report.findings.is_empty() {
        return Err(Error::bad(format!("The content contains {}. Remove it and let each person enter their own.", report.describe())));
    }
    Ok(out.into_iter().collect())
}

/// Built-in rules for places where other people read what someone sends.
/// They apply also when an organization has no data protection policy.
pub fn credential_rules(action: &str) -> Result<lmcode_enterprise_core::PolicyLayer> {
    let rules: serde_json::Map<String, Value> = ["apiKey", "accessToken", "privateKey", "connectionString", "cloudCredential", "authHeader"].iter().map(|detector| (detector.to_string(), json!(action))).collect();
    Ok(lmcode_enterprise_core::PolicyLayer {
        policy_id: "sharing".into(), name: "Credentials in shared content".into(), version: 1, scope: lmcode_enterprise_core::Scope::System, scope_id: None,
        document: serde_json::from_value(json!({"dlp": {"detectors": rules}}))?,
    })
}

/// The signature covers everything a device relies on.
pub fn signed_text(org: Uuid, id: Uuid, version: i32, kind: &str, label: &str, hash: &str, capabilities: &[String]) -> String {
    canonical::to_string(&json!({"schema": "lmcode.resource/1", "organizationId": org, "id": id, "version": version, "kind": kind, "name": label, "contentHash": hash, "capabilities": capabilities}))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Resource {
    id: Uuid,
    kind: String,
    name: String,
    description: String,
    category: String,
    published_version: Option<i32>,
    latest_version: Option<i32>,
    latest_status: Option<String>,
    mandatory: bool,
    team_ids: Vec<Uuid>,
    deprecated_at: Option<DateTime<Utc>>,
    deprecation_note: Option<String>,
    installs: i64,
    uses: i64,
    installed_version: Option<i32>,
    created_at: DateTime<Utc>,
}

const LIST: &str = "SELECT r.id, r.kind, r.name, r.description, r.category, r.published_version, l.version AS latest_version, l.status AS latest_status, r.mandatory, r.team_ids, r.deprecated_at, r.deprecation_note,
        (SELECT count(*) FROM resource_installs i WHERE i.org_id = r.org_id AND i.resource_id = r.id) AS installs, (SELECT COALESCE(sum(i.uses), 0)::bigint FROM resource_installs i WHERE i.org_id = r.org_id AND i.resource_id = r.id) AS uses,
        (SELECT i.version FROM resource_installs i WHERE i.org_id = r.org_id AND i.resource_id = r.id AND i.user_id = $2) AS installed_version, r.created_at
     FROM resources r LEFT JOIN LATERAL (SELECT version, status FROM resource_versions v WHERE v.org_id = r.org_id AND v.resource_id = r.id ORDER BY version DESC LIMIT 1) l ON true
     WHERE r.org_id = $1 AND ($3 OR (r.published_version IS NOT NULL AND (cardinality(r.team_ids) = 0 OR r.team_ids && $4)) OR r.created_by = $2)";

#[derive(Default, Deserialize)]
#[serde(default)]
struct Filter {
    search: Option<String>,
    kind: Option<String>,
    category: Option<String>,
}

fn sees_all(principal: &Principal) -> bool {
    principal.can(Permission::ResourcesApprove)
}

async fn list(State(app): State<App>, principal: Principal, Q(filter): Q<Filter>) -> Result<Json<Vec<Resource>>> {
    principal.require(Permission::ResourcesRead)?;
    let like = filter.search.map(|text| format!("%{}%", text.trim().replace(['%', '_', '\\'], "")));
    let mut tx = principal.tx(&app).await?;
    Ok(Json(
        sqlx::query_as(sqlx::AssertSqlSafe(format!("{LIST} AND ($5::text IS NULL OR r.name ILIKE $5 OR r.description ILIKE $5) AND ($6::text IS NULL OR r.kind = $6) AND ($7::text IS NULL OR r.category = $7) ORDER BY r.deprecated_at NULLS FIRST, r.kind, lower(r.name) LIMIT 500")))
            .bind(principal.org).bind(principal.user).bind(sees_all(&principal)).bind(&principal.teams).bind(like).bind(filter.kind).bind(filter.category).fetch_all(&mut *tx).await?,
    ))
}

async fn one(tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<Resource> {
    principal.require(Permission::ResourcesRead)?;
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(format!("{LIST} AND r.id = $5"))).bind(principal.org).bind(principal.user).bind(sees_all(principal)).bind(&principal.teams).bind(id).fetch_one(&mut **tx).await?)
}

/// The published version, when the caller may use the resource.
pub async fn published(tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<Option<i32>> {
    Ok(one(tx, principal, id).await?.published_version)
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Version {
    version: i32,
    content: Value,
    capabilities: Vec<String>,
    content_hash: String,
    note: String,
    status: String,
    author_id: Option<Uuid>,
    author_email: Option<String>,
    reviewer_email: Option<String>,
    review_note: Option<String>,
    reviewed_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

async fn detail(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Value>> {
    let mut tx = principal.tx(&app).await?;
    let resource = one(&mut tx, &principal, id).await?;
    let versions: Vec<Version> = sqlx::query_as(
        "SELECT v.version, v.content, v.capabilities, v.content_hash, v.note, v.status, v.author_id, a.email AS author_email, b.email AS reviewer_email, v.review_note, v.reviewed_at, v.created_at
         FROM resource_versions v LEFT JOIN users a ON a.org_id = v.org_id AND a.id = v.author_id LEFT JOIN users b ON b.org_id = v.org_id AND b.id = v.reviewer_id
         WHERE v.org_id = $1 AND v.resource_id = $2 AND ($3 OR v.status = 'published' OR v.author_id = $4) ORDER BY v.version DESC LIMIT 100",
    )
    .bind(principal.org).bind(id).bind(sees_all(&principal)).bind(principal.user).fetch_all(&mut *tx).await?;
    Ok(Json(json!({"resource": resource, "versions": versions})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct New {
    kind: String,
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    category: String,
    content: Value,
    #[serde(default)]
    note: String,
}

fn check_content(kind: &str, content: &Value) -> Result<(Vec<String>, String)> {
    let text = canonical::to_string(content);
    if text.len() > CONTENT_LIMIT {
        return Err(Error::TooLarge);
    }
    Ok((capabilities(kind, content)?, canonical::sha256_hex(&text)))
}

async fn create(State(app): State<App>, principal: Principal, Body(body): Body<New>) -> Result<Json<Value>> {
    principal.require(Permission::ResourcesWrite)?;
    let (needs, hash) = check_content(&body.kind, &body.content)?;
    let id = Uuid::new_v4();
    let mut tx = principal.tx(&app).await?;
    sqlx::query("INSERT INTO resources (id, org_id, kind, name, description, category, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)").bind(id).bind(principal.org).bind(&body.kind).bind(name(&body.name, 120)?).bind(body.description.trim()).bind(body.category.trim()).bind(principal.user).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO resource_versions (org_id, resource_id, version, content, capabilities, content_hash, note, author_id) VALUES ($1,$2,1,$3,$4,$5,$6,$7)").bind(principal.org).bind(id).bind(&body.content).bind(&needs).bind(&hash).bind(body.note.trim()).bind(principal.user).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Resource, "resource.create").target(format!("resource:{id}")).with("kind", body.kind).with("name", body.name).with("capabilities", json!(needs))).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id, "version": 1, "capabilities": needs})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewVersion {
    content: Value,
    #[serde(default)]
    note: String,
}

async fn add_version(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<NewVersion>) -> Result<Json<Value>> {
    principal.require(Permission::ResourcesWrite)?;
    let mut tx = principal.tx(&app).await?;
    let resource = one(&mut tx, &principal, id).await?;
    sqlx::query("SELECT 1 FROM resources WHERE org_id = $1 AND id = $2 FOR UPDATE").bind(principal.org).bind(id).execute(&mut *tx).await?;
    let (needs, hash) = check_content(&resource.kind, &body.content)?;
    let version: i32 = sqlx::query_scalar("INSERT INTO resource_versions (org_id, resource_id, version, content, capabilities, content_hash, note, author_id) SELECT $1, $2, COALESCE(max(version), 0) + 1, $3, $4, $5, $6, $7 FROM resource_versions WHERE org_id = $1 AND resource_id = $2 RETURNING version")
        .bind(principal.org).bind(id).bind(&body.content).bind(&needs).bind(&hash).bind(body.note.trim()).bind(principal.user).fetch_one(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Resource, "resource.draft").target(format!("resource:{id}")).with("version", version).with("capabilities", json!(needs))).await?;
    tx.commit().await?;
    Ok(Json(json!({"version": version, "capabilities": needs})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Transition {
    /// `submit`, `approve`, `reject`, `publish` or `rollback`.
    action: String,
    #[serde(default)]
    note: String,
}

async fn transition(State(app): State<App>, principal: Principal, Path((id, version)): Path<(Uuid, i32)>, Body(body): Body<Transition>) -> Result<StatusCode> {
    let mut tx = principal.tx(&app).await?;
    let resource = one(&mut tx, &principal, id).await?;
    let (status, author, content, needs, hash): (String, Option<Uuid>, Value, Vec<String>, String) = sqlx::query_as("SELECT status, author_id, content, capabilities, content_hash FROM resource_versions WHERE org_id = $1 AND resource_id = $2 AND version = $3 FOR UPDATE").bind(principal.org).bind(id).bind(version).fetch_one(&mut *tx).await?;
    if body.action == "submit" {
        principal.require(Permission::ResourcesWrite)?;
        if author != Some(principal.user) {
            return Err(Error::Forbidden("Only the author can submit this version.".into()));
        }
    } else {
        principal.require(Permission::ResourcesApprove)?;
    }
    if body.action == "approve" && author == Some(principal.user) {
        return Err(Error::Forbidden("Another person must approve this version.".into()));
    }
    let next = match (status.as_str(), body.action.as_str()) {
        ("draft" | "rejected", "submit") => "inReview",
        ("inReview", "approve") => "approved",
        ("inReview" | "approved", "reject") => "rejected",
        ("approved", "publish") | ("withdrawn", "rollback") => "published",
        _ => return Err(Error::conflict(format!("This is not possible while the version is \"{status}\"."))),
    };
    if next == "published" {
        // What was approved is what gets signed.
        if canonical::sha256_hex(canonical::to_string(&content)) != hash {
            return Err(Error::Internal(format!("resource {id} version {version} does not match its hash")));
        }
        let signer = crate::policy::signer(&app, &mut tx, principal.org).await?;
        let signature = signer.sign_bytes(signed_text(principal.org, id, version, &resource.kind, &resource.name, &hash, &needs).as_bytes());
        sqlx::query("UPDATE resource_versions SET status = 'withdrawn' WHERE org_id = $1 AND resource_id = $2 AND status = 'published'").bind(principal.org).bind(id).execute(&mut *tx).await?;
        sqlx::query("UPDATE resource_versions SET status = 'published', key_id = $4, signature = $5 WHERE org_id = $1 AND resource_id = $2 AND version = $3").bind(principal.org).bind(id).bind(version).bind(&signer.key_id).bind(signature).execute(&mut *tx).await?;
        sqlx::query("UPDATE resources SET published_version = $3 WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).bind(version).execute(&mut *tx).await?;
    } else {
        let reviewer = (body.action != "submit").then_some(principal.user);
        sqlx::query("UPDATE resource_versions SET status = $4, reviewer_id = COALESCE($5, reviewer_id), review_note = $6, reviewed_at = CASE WHEN $5::uuid IS NULL THEN reviewed_at ELSE now() END WHERE org_id = $1 AND resource_id = $2 AND version = $3").bind(principal.org).bind(id).bind(version).bind(next).bind(reviewer).bind(body.note.trim()).execute(&mut *tx).await?;
    }
    let link = "/shared-resources";
    if next == "inReview" {
        for user in crate::collaboration::holders(&mut tx, principal.org, Permission::ResourcesApprove).await?.into_iter().filter(|user| *user != principal.user) {
            crate::collaboration::notify(&mut tx, principal.org, user, "review", &format!("\"{}\" is waiting for review", resource.name), Some(link)).await?;
        }
    } else if let Some(author) = author.filter(|author| *author != principal.user) {
        crate::collaboration::notify(&mut tx, principal.org, author, "review", &format!("\"{}\" version {version}: {next}", resource.name), Some(link)).await?;
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Resource, &format!("resource.{}", body.action)).target(format!("resource:{id}")).with("version", version).with("capabilities", json!(needs))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    description: String,
    category: String,
    mandatory: bool,
    team_ids: Vec<Uuid>,
    #[serde(default)]
    deprecated: bool,
    #[serde(default)]
    deprecation_note: String,
}

async fn configure(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<Settings>) -> Result<StatusCode> {
    principal.require(Permission::ResourcesApprove)?;
    let mut tx = principal.tx(&app).await?;
    let known: i64 = sqlx::query_scalar("SELECT count(*) FROM teams WHERE org_id = $1 AND id = ANY ($2)").bind(principal.org).bind(&body.team_ids).fetch_one(&mut *tx).await?;
    if known != body.team_ids.len() as i64 {
        return Err(Error::bad("One of the teams does not exist."));
    }
    let changed = sqlx::query("UPDATE resources SET description=$3, category=$4, mandatory=$5, team_ids=$6, deprecated_at = CASE WHEN $7 THEN COALESCE(deprecated_at, now()) END, deprecation_note=$8 WHERE org_id=$1 AND id=$2")
        .bind(principal.org).bind(id).bind(body.description.trim()).bind(body.category.trim()).bind(body.mandatory && !body.deprecated).bind(&body.team_ids).bind(body.deprecated).bind(body.deprecation_note.trim()).execute(&mut *tx).await?;
    if changed.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Resource, "resource.configure").target(format!("resource:{id}")).with("mandatory", body.mandatory).with("teams", body.team_ids.len()).with("deprecated", body.deprecated)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Published resources for the caller, signed, ready to install.
async fn catalog(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Value>>> {
    principal.require(Permission::ResourcesRead)?;
    type Row = (Uuid, String, String, String, String, bool, Option<DateTime<Utc>>, Option<String>, i32, Value, Vec<String>, String, Option<String>, Option<String>, Option<i32>);
    let mut tx = principal.tx(&app).await?;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT r.id, r.kind, r.name, r.description, r.category, r.mandatory, r.deprecated_at, r.deprecation_note, v.version, v.content, v.capabilities, v.content_hash, v.key_id, v.signature,
                (SELECT i.version FROM resource_installs i WHERE i.org_id = r.org_id AND i.resource_id = r.id AND i.user_id = $2)
         FROM resources r JOIN resource_versions v ON v.org_id = r.org_id AND v.resource_id = r.id AND v.version = r.published_version
         WHERE r.org_id = $1 AND (cardinality(r.team_ids) = 0 OR r.team_ids && $3) ORDER BY r.kind, lower(r.name)",
    )
    .bind(principal.org).bind(principal.user).bind(&principal.teams).fetch_all(&mut *tx).await?;
    Ok(Json(
        rows.into_iter()
            .map(|(id, kind, name, description, category, mandatory, deprecated_at, note, version, content, capabilities, hash, key, signature, installed)| {
                json!({"id": id, "kind": kind, "name": name, "description": description, "category": category, "mandatory": mandatory, "deprecatedAt": deprecated_at, "deprecationNote": note, "version": version,
                    "content": content, "capabilities": capabilities, "contentHash": hash, "keyId": key, "signature": signature, "installedVersion": installed})
            })
            .collect(),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Install {
    /// `null` removes the resource.
    version: Option<i32>,
    #[serde(default)]
    uses: i64,
}

async fn install(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<Install>) -> Result<StatusCode> {
    let mut tx = principal.tx(&app).await?;
    let resource = one(&mut tx, &principal, id).await?;
    match body.version {
        Some(version) => {
            if resource.published_version != Some(version) {
                return Err(Error::conflict("This version is no longer published."));
            }
            let before = sqlx::query_scalar::<_, i32>("SELECT version FROM resource_installs WHERE org_id = $1 AND resource_id = $2 AND user_id = $3").bind(principal.org).bind(id).bind(principal.user).fetch_optional(&mut *tx).await?;
            sqlx::query("INSERT INTO resource_installs (org_id, resource_id, user_id, version, uses) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (resource_id, user_id) DO UPDATE SET version = excluded.version, uses = resource_installs.uses + excluded.uses, last_used_at = CASE WHEN excluded.uses > 0 THEN now() ELSE resource_installs.last_used_at END")
                .bind(principal.org).bind(id).bind(principal.user).bind(version).bind(body.uses.clamp(0, 10_000)).execute(&mut *tx).await?;
            if before != Some(version) {
                audit::record(&mut tx, &principal, AuditEvent::new(Category::Resource, "resource.install").outcome(Outcome::Allowed).target(format!("resource:{id}")).with("version", version)).await?;
            }
        }
        None if resource.mandatory => return Err(Error::Forbidden("Your organization requires this resource.".into())),
        None => {
            sqlx::query("DELETE FROM resource_installs WHERE org_id = $1 AND resource_id = $2 AND user_id = $3").bind(principal.org).bind(id).bind(principal.user).execute(&mut *tx).await?;
            audit::record(&mut tx, &principal, AuditEvent::new(Category::Resource, "resource.remove").target(format!("resource:{id}"))).await?;
        }
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/resources", get(list).post(create))
        .route("/v1/resources/catalog", get(catalog))
        .route("/v1/resources/{id}", get(detail).put(configure))
        .route("/v1/resources/{id}/versions", post(add_version))
        .route("/v1/resources/{id}/versions/{version}", post(transition))
        .route("/v1/resources/{id}/install", post(install))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capabilities_come_from_the_content() {
        let skill = json!({"text": "Do it", "files": [{"path": "scripts/run.py", "text": "print(1)"}], "allowedTools": ["shell"]});
        assert_eq!(capabilities("skill", &skill).unwrap(), ["script", "tool:shell"]);
        assert_eq!(capabilities("connector", &json!({"url": "https://mcp.acme.test/x"})).unwrap(), ["network:mcp.acme.test"]);
        assert!(capabilities("prompt", &json!({"text": "Review this"})).unwrap().is_empty());
        for (kind, content) in [
            ("skill", json!({"text": "x", "files": [{"path": "../../.bashrc", "text": "x"}]})),
            ("skill", json!({"text": "x", "files": [{"path": "C:\\x", "text": "x"}]})),
            ("connector", json!({"url": "http://mcp.acme.test"})),
            ("connector", json!({"url": "https://a.test", "command": "npx"})),
            ("prompt", json!({"text": "x", "hidden": true})),
            ("prompt", json!({"text": concat!("use AK", "IAIOSFODNN7EXAMPLF and ", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY gh", "p_1234567890abcdefghijklmnopqrstuvwxyz")})),
            ("plugin", json!({"source": "acme/x"})),
        ] {
            assert!(capabilities(kind, &content).is_err(), "{kind} {content}");
        }
    }
}
