//! Policy authoring, distribution and inspection.

use crate::app::{name, App, Body, Path, Q};
use crate::audit;
use crate::db::Tx;
use crate::error::{Error, Result};
use crate::organization::{bump_revision, settings};
use crate::permission::Permission;
use crate::principal::Principal;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use lmcode_enterprise_core::audit::{AuditEvent, Category, Outcome};
use lmcode_enterprise_core::bundle::{BundlePayload, BundleProject, Endorsement, SignedBundle, Signer, TrustedKey, BUNDLE_SCHEMA};
use lmcode_enterprise_core::policy::Problem;
use lmcode_enterprise_core::review::{self, Scenario};
use lmcode_enterprise_core::{EffectivePolicy, PolicyDocument, PolicyLayer, Scope};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

/// How long a device may use a bundle when no policy says otherwise.
const DEFAULT_OFFLINE_HOURS: i64 = 72;

// --- Signing keys ----------------------------------------------------------

pub async fn create_key(app: &App, tx: &mut Tx, org: Uuid) -> Result<Signer> {
    let (signer, private) = Signer::generate().map_err(Error::Internal)?;
    let previous: Option<(String, Vec<u8>)> = sqlx::query_as("SELECT key_id, private_key FROM signing_keys WHERE org_id = $1 AND retired_at IS NULL FOR UPDATE").bind(org).fetch_optional(&mut **tx).await?;
    let mut endorsement = (None, None);
    if let Some((key_id, sealed)) = previous {
        let old = Signer::from_pkcs8(&app.sealer.open(org, "signing", &sealed)?).map_err(Error::Internal)?;
        endorsement = (Some(key_id), Some(old.sign_bytes(Endorsement::text(&signer.trusted_key()).as_bytes())));
        sqlx::query("UPDATE signing_keys SET retired_at = now() WHERE org_id = $1 AND retired_at IS NULL").bind(org).execute(&mut **tx).await?;
    }
    sqlx::query("INSERT INTO signing_keys (org_id, key_id, public_key, private_key, endorsed_by, endorsement) VALUES ($1,$2,$3,$4,$5,$6)")
        .bind(org).bind(&signer.key_id).bind(signer.trusted_key().public_key).bind(app.sealer.seal(org, "signing", &private)?).bind(endorsement.0).bind(endorsement.1)
        .execute(&mut **tx).await?;
    Ok(signer)
}

pub async fn signer(app: &App, tx: &mut Tx, org: Uuid) -> Result<Signer> {
    let sealed: Vec<u8> = sqlx::query_scalar("SELECT private_key FROM signing_keys WHERE org_id = $1 AND retired_at IS NULL").bind(org).fetch_one(&mut **tx).await?;
    Signer::from_pkcs8(&app.sealer.open(org, "signing", &sealed)?).map_err(Error::Internal)
}

async fn endorsements(tx: &mut Tx, org: Uuid) -> Result<Vec<Endorsement>> {
    let rows: Vec<(String, String, String, String)> = sqlx::query_as("SELECT key_id, public_key, endorsed_by, endorsement FROM signing_keys WHERE org_id = $1 AND endorsement IS NOT NULL ORDER BY created_at").bind(org).fetch_all(&mut **tx).await?;
    Ok(rows.into_iter().map(|(key_id, public_key, endorsed_by, signature)| Endorsement { key: TrustedKey { key_id, public_key }, endorsed_by, signature }).collect())
}

// --- Effective policy ------------------------------------------------------

/// Whose policies to collect.
#[derive(Clone, Copy, Debug, Default)]
pub struct Target {
    pub user: Option<Uuid>,
    pub device: Option<Uuid>,
    pub project: Option<Uuid>,
}

/// Every published policy that applies. `all_projects` returns the layers of
/// each project the user belongs to, for a device that switches workspaces.
async fn assigned(tx: &mut Tx, org: Uuid, target: Target, all_projects: bool) -> Result<Vec<PolicyLayer>> {
    type Row = (Uuid, String, i32, String, Option<Uuid>, Value);
    let rows: Vec<Row> = sqlx::query_as(
        "WITH RECURSIVE mine AS (
             SELECT t.id, t.parent_id FROM teams t JOIN team_members m ON m.org_id = t.org_id AND m.team_id = t.id WHERE t.org_id = $1 AND m.user_id = $2
             UNION SELECT p.id, p.parent_id FROM teams p JOIN mine ON p.id = mine.parent_id WHERE p.org_id = $1),
         visible AS (
             SELECT p.id FROM projects p WHERE p.org_id = $1 AND p.archived_at IS NULL AND (p.id = $4 OR ($5 AND (p.team_id IN (SELECT id FROM mine)
                 OR EXISTS (SELECT 1 FROM project_members m WHERE m.org_id = p.org_id AND m.project_id = p.id AND m.user_id = $2)))))
         SELECT p.id, p.name, v.version, a.scope, COALESCE(a.team_id, a.project_id, a.user_id, a.device_id), v.document
         FROM policy_assignments a
         JOIN policies p ON p.org_id = a.org_id AND p.id = a.policy_id AND p.archived_at IS NULL
         JOIN policy_versions v ON v.org_id = p.org_id AND v.policy_id = p.id AND v.version = p.published_version
         WHERE a.org_id = $1 AND (a.scope = 'organization' OR (a.scope IN ('team', 'department') AND a.team_id IN (SELECT id FROM mine))
             OR (a.scope = 'user' AND a.user_id = $2) OR (a.scope = 'device' AND a.device_id = $3)
             OR (a.scope = 'project' AND a.project_id IN (SELECT id FROM visible)))
         ORDER BY a.assigned_at",
    )
    .bind(org).bind(target.user).bind(target.device).bind(target.project).bind(all_projects).fetch_all(&mut **tx).await?;
    rows.into_iter()
        .map(|(id, name, version, scope, scope_id, document)| {
            Ok(PolicyLayer {
                policy_id: id.to_string(),
                name,
                version,
                scope: serde_json::from_value(json!(scope))?,
                scope_id: scope_id.map(|id| id.to_string()),
                // A stored policy that cannot be read must not be skipped.
                document: PolicyDocument::parse(&document).map_err(|problems| Error::Internal(format!("stored policy {id} is not valid: {problems:?}")))?,
            })
        })
        .collect()
}

/// Project labels become classification rules, so one engine decides.
async fn project_labels(tx: &mut Tx, org: Uuid) -> Result<Option<PolicyLayer>> {
    let rows: Vec<(Uuid, String)> = sqlx::query_as("SELECT id, classification FROM projects WHERE org_id = $1 AND archived_at IS NULL AND classification <> 'internal' ORDER BY id").bind(org).fetch_all(&mut **tx).await?;
    if rows.is_empty() {
        return Ok(None);
    }
    let rules: Vec<Value> = rows.into_iter().map(|(id, level)| json!({"by": "project", "value": id, "level": level})).collect();
    Ok(Some(PolicyLayer {
        policy_id: "project-classification".into(),
        name: "Project classification".into(),
        version: 1,
        scope: Scope::Organization,
        scope_id: None,
        document: serde_json::from_value(json!({"classification": {"rules": rules}}))?,
    }))
}

pub async fn effective(tx: &mut Tx, org: Uuid, target: Target) -> Result<EffectivePolicy> {
    let mut layers = assigned(tx, org, target, false).await?;
    layers.extend(project_labels(tx, org).await?);
    Ok(EffectivePolicy::new(layers))
}

pub async fn bundle(app: &App, tx: &mut Tx, org: Uuid, target: Target) -> Result<(SignedBundle, i64)> {
    let (org_name, revision): (String, i64) = sqlx::query_as("SELECT name, policy_revision FROM organizations WHERE id = $1").bind(org).fetch_one(&mut **tx).await?;
    let mut layers = assigned(tx, org, target, target.user.is_some()).await?;
    layers.extend(project_labels(tx, org).await?);
    let policy = EffectivePolicy::new(layers);
    let projects: Vec<(Uuid, String, Vec<String>)> = sqlx::query_as(
        "SELECT p.id, p.name, p.matchers FROM projects p WHERE p.org_id = $1 AND p.archived_at IS NULL AND cardinality(p.matchers) > 0
           AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM project_members m WHERE m.org_id = p.org_id AND m.project_id = p.id AND m.user_id = $2)
                OR p.team_id IN (SELECT team_id FROM team_members WHERE org_id = $1 AND user_id = $2)) ORDER BY p.id",
    )
    .bind(org).bind(target.user).fetch_all(&mut **tx).await?;
    let now = Utc::now().timestamp();
    let hours = policy.max_offline_hours().map_or(DEFAULT_OFFLINE_HOURS, i64::from);
    let payload = BundlePayload {
        schema: BUNDLE_SCHEMA.into(),
        organization_id: org.to_string(),
        organization_name: org_name,
        user_id: target.user.map(|id| id.to_string()),
        device_id: target.device.map(|id| id.to_string()),
        projects: projects.into_iter().map(|(id, name, matchers)| BundleProject { id: id.to_string(), name, matchers }).collect(),
        revision,
        issued_at: now,
        expires_at: now + hours * 3600,
        layers: policy.layers,
    };
    Ok((signer(app, tx, org).await?.sign(&payload).map_err(Error::Internal)?, revision))
}

async fn device_bundle(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    let device = principal.device.ok_or(Error::Forbidden("Only a registered device can fetch its policy.".into()))?;
    let mut tx = principal.tx(&app).await?;
    let (bundle, revision) = bundle(&app, &mut tx, principal.org, Target { user: Some(principal.user), device: Some(device), project: None }).await?;
    let endorsements = endorsements(&mut tx, principal.org).await?;
    tx.commit().await?;
    app.metrics.add("policy_bundles", 1);
    Ok(Json(json!({"bundle": bundle, "revision": revision, "endorsements": endorsements})))
}

/// A cheap check a device can make often.
async fn revision(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    let mut tx = principal.tx(&app).await?;
    let revision: i64 = sqlx::query_scalar("SELECT policy_revision FROM organizations WHERE id = $1").bind(principal.org).fetch_one(&mut *tx).await?;
    Ok(Json(json!({"revision": revision})))
}

/// Organization-wide policies as a file for devices that never go online.
async fn export_bundle(State(app): State<App>, principal: Principal) -> Result<Response> {
    principal.require(Permission::PoliciesPublish)?;
    let mut tx = principal.tx(&app).await?;
    let (bundle, revision) = bundle(&app, &mut tx, principal.org, Target::default()).await?;
    let key = signer(&app, &mut tx, principal.org).await?.trusted_key();
    audit::record(&mut tx, &principal, AuditEvent::new(Category::PolicyChange, "policy.exportBundle").with("revision", revision)).await?;
    tx.commit().await?;
    let file = json!({
        "schema": "lmcode.managed/1",
        "organizationId": principal.org,
        "trustedKeys": [key],
        "bundle": bundle,
    });
    Ok(audit::download("managed.json", "application/json", serde_json::to_vec_pretty(&file)?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Status {
    revision: i64,
    status: String,
    error: Option<String>,
    #[serde(default)]
    app_version: String,
    #[serde(default)]
    os_managed: bool,
}

async fn report_status(State(app): State<App>, principal: Principal, Body(body): Body<Status>) -> Result<StatusCode> {
    let device = principal.device.ok_or(Error::Forbidden("Only a registered device can report its policy.".into()))?;
    if !matches!(body.status.as_str(), "applied" | "stale" | "failed") {
        return Err(Error::bad("Unknown status."));
    }
    let error: Option<String> = body.error.map(|text| text.chars().filter(|c| !c.is_control()).take(300).collect());
    let mut tx = principal.tx(&app).await?;
    let before: String = sqlx::query_scalar("SELECT policy_status FROM devices WHERE org_id = $1 AND id = $2 FOR UPDATE").bind(principal.org).bind(device).fetch_one(&mut *tx).await?;
    sqlx::query("UPDATE devices SET policy_revision = $3, policy_status = $4, policy_error = $5, policy_reported_at = now(), os_managed = $6, app_version = CASE WHEN $7 = '' THEN app_version ELSE left($7, 40) END WHERE org_id = $1 AND id = $2")
        .bind(principal.org).bind(device).bind(body.revision).bind(&body.status).bind(&error).bind(body.os_managed).bind(&body.app_version).execute(&mut *tx).await?;
    if body.status == "failed" && before != "failed" {
        audit::record(&mut tx, &principal, AuditEvent::new(Category::Device, "device.policyFailed").outcome(Outcome::Denied).target(format!("device:{device}")).with("revision", body.revision)).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn deployment(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    principal.require(Permission::PoliciesRead)?;
    let mut tx = principal.tx(&app).await?;
    let row: (i64, i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT o.policy_revision, count(d.id), count(d.id) FILTER (WHERE d.policy_status = 'applied' AND d.policy_revision >= o.policy_revision),
                count(d.id) FILTER (WHERE d.policy_status IN ('applied', 'pending') AND COALESCE(d.policy_revision, 0) < o.policy_revision),
                count(d.id) FILTER (WHERE d.policy_status = 'failed'), count(d.id) FILTER (WHERE d.policy_status = 'stale')
         FROM organizations o LEFT JOIN devices d ON d.org_id = o.id AND d.revoked_at IS NULL WHERE o.id = $1 GROUP BY o.policy_revision",
    )
    .bind(principal.org).fetch_one(&mut *tx).await?;
    Ok(Json(json!({"revision": row.0, "devices": row.1, "upToDate": row.2, "waiting": row.3, "failed": row.4, "stale": row.5})))
}

async fn rotate_key(State(app): State<App>, principal: Principal) -> Result<Json<TrustedKey>> {
    principal.require(Permission::PoliciesPublish)?;
    let mut tx = principal.tx(&app).await?;
    let key = create_key(&app, &mut tx, principal.org).await?.trusted_key();
    bump_revision(&mut tx, principal.org).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::PolicyChange, "policy.rotateKey").target(format!("signingKey:{}", key.key_id))).await?;
    tx.commit().await?;
    Ok(Json(key))
}

// --- Authoring -------------------------------------------------------------

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Summary {
    id: Uuid,
    name: String,
    description: String,
    published_version: Option<i32>,
    latest_version: Option<i32>,
    archived_at: Option<DateTime<Utc>>,
    updated_at: Option<DateTime<Utc>>,
    assignments: Value,
}

const SUMMARY: &str = "SELECT p.id, p.name, p.description, p.published_version, p.archived_at,
        (SELECT max(version) FROM policy_versions v WHERE v.org_id = p.org_id AND v.policy_id = p.id) AS latest_version,
        (SELECT max(COALESCE(published_at, created_at)) FROM policy_versions v WHERE v.org_id = p.org_id AND v.policy_id = p.id) AS updated_at,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('scope', a.scope, 'scopeId', COALESCE(a.team_id, a.project_id, a.user_id, a.device_id),
            'name', COALESCE(t.name, pr.name, u.email, d.name)) ORDER BY a.assigned_at) FROM policy_assignments a
            LEFT JOIN teams t ON t.org_id = a.org_id AND t.id = a.team_id LEFT JOIN projects pr ON pr.org_id = a.org_id AND pr.id = a.project_id
            LEFT JOIN users u ON u.org_id = a.org_id AND u.id = a.user_id LEFT JOIN devices d ON d.org_id = a.org_id AND d.id = a.device_id
            WHERE a.org_id = p.org_id AND a.policy_id = p.id), '[]') AS assignments
     FROM policies p WHERE p.org_id = $1";

#[derive(Default, Deserialize)]
#[serde(default)]
struct ListFilter {
    search: Option<String>,
    archived: bool,
}

async fn list(State(app): State<App>, principal: Principal, Q(filter): Q<ListFilter>) -> Result<Json<Vec<Summary>>> {
    principal.require(Permission::PoliciesRead)?;
    let like = filter.search.map(|text| format!("%{}%", text.trim().replace(['%', '_', '\\'], "")));
    let mut tx = principal.tx(&app).await?;
    let sql = format!("{SUMMARY} AND (p.archived_at IS NOT NULL) = $2 AND ($3::text IS NULL OR p.name ILIKE $3 OR p.description ILIKE $3) ORDER BY lower(p.name)");
    Ok(Json(sqlx::query_as(sqlx::AssertSqlSafe(sql)).bind(principal.org).bind(filter.archived).bind(like).fetch_all(&mut *tx).await?))
}

fn parse(value: &Value) -> Result<PolicyDocument> {
    PolicyDocument::parse(value).map_err(|problems| {
        let text: Vec<String> = problems.iter().map(|problem| format!("{}: {}", problem.setting, problem.message)).collect();
        Error::BadRequest(text.join(" "))
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    name: String,
    #[serde(default)]
    description: String,
    document: Value,
    #[serde(default)]
    note: String,
}

async fn create(State(app): State<App>, principal: Principal, Body(body): Body<Create>) -> Result<Json<Value>> {
    principal.require(Permission::PoliciesWrite)?;
    let document = parse(&body.document)?;
    let id = Uuid::new_v4();
    let mut tx = principal.tx(&app).await?;
    sqlx::query("INSERT INTO policies (id, org_id, name, description, created_by) VALUES ($1,$2,$3,$4,$5)").bind(id).bind(principal.org).bind(name(&body.name, 120)?).bind(body.description.trim()).bind(principal.user).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO policy_versions (org_id, policy_id, version, document, note, author_id) VALUES ($1,$2,1,$3,$4,$5)").bind(principal.org).bind(id).bind(serde_json::to_value(&document)?).bind(body.note.trim()).bind(principal.user).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::PolicyChange, "policy.create").target(format!("policy:{id}")).with("name", body.name)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id, "version": 1})))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Version {
    version: i32,
    note: String,
    author_email: Option<String>,
    created_at: DateTime<Utc>,
    published_at: Option<DateTime<Utc>>,
    published_by_email: Option<String>,
    restored_from: Option<i32>,
    document: Value,
}

async fn detail(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Value>> {
    principal.require(Permission::PoliciesRead)?;
    let mut tx = principal.tx(&app).await?;
    let summary: Summary = sqlx::query_as(sqlx::AssertSqlSafe(format!("{SUMMARY} AND p.id = $2"))).bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    let versions: Vec<Version> = sqlx::query_as(
        "SELECT v.version, v.note, a.email AS author_email, v.created_at, v.published_at, b.email AS published_by_email, v.restored_from, v.document
         FROM policy_versions v LEFT JOIN users a ON a.org_id = v.org_id AND a.id = v.author_id LEFT JOIN users b ON b.org_id = v.org_id AND b.id = v.published_by
         WHERE v.org_id = $1 AND v.policy_id = $2 ORDER BY v.version DESC LIMIT 200",
    )
    .bind(principal.org).bind(id).fetch_all(&mut *tx).await?;
    Ok(Json(json!({"policy": summary, "versions": versions})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdatePolicy {
    name: String,
    #[serde(default)]
    description: String,
}

async fn rename(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<UpdatePolicy>) -> Result<StatusCode> {
    principal.require(Permission::PoliciesWrite)?;
    let mut tx = principal.tx(&app).await?;
    let changed = sqlx::query("UPDATE policies SET name = $3, description = $4 WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).bind(name(&body.name, 120)?).bind(body.description.trim()).execute(&mut *tx).await?;
    if changed.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::PolicyChange, "policy.rename").target(format!("policy:{id}")).with("name", body.name)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn archive(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::PoliciesPublish)?;
    let mut tx = principal.tx(&app).await?;
    let used: i64 = sqlx::query_scalar("SELECT count(*) FROM policy_assignments WHERE org_id = $1 AND policy_id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    if used > 0 {
        return Err(Error::conflict("Remove this policy's assignments before you archive it."));
    }
    let changed = sqlx::query("UPDATE policies SET archived_at = now() WHERE org_id = $1 AND id = $2 AND archived_at IS NULL").bind(principal.org).bind(id).execute(&mut *tx).await?;
    if changed.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::PolicyChange, "policy.archive").target(format!("policy:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Lock the policy and return its next version number.
async fn next_version(tx: &mut Tx, org: Uuid, id: Uuid) -> Result<i32> {
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM policies WHERE org_id = $1 AND id = $2 AND archived_at IS NULL FOR UPDATE").bind(org).bind(id).fetch_one(&mut **tx).await?;
    Ok(sqlx::query_scalar("SELECT COALESCE(max(version), 0) + 1 FROM policy_versions WHERE org_id = $1 AND policy_id = $2").bind(org).bind(id).fetch_one(&mut **tx).await?)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewVersion {
    document: Value,
    #[serde(default)]
    note: String,
    /// The version this edit started from.
    based_on: i32,
}

async fn add_version(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<NewVersion>) -> Result<Json<Value>> {
    principal.require(Permission::PoliciesWrite)?;
    let document = parse(&body.document)?;
    let mut tx = principal.tx(&app).await?;
    let version = next_version(&mut tx, principal.org, id).await?;
    if body.based_on != version - 1 {
        return Err(Error::conflict("Someone saved a newer version while you were editing. Compare it with your changes and save again."));
    }
    sqlx::query("INSERT INTO policy_versions (org_id, policy_id, version, document, note, author_id) VALUES ($1,$2,$3,$4,$5,$6)").bind(principal.org).bind(id).bind(version).bind(serde_json::to_value(&document)?).bind(body.note.trim()).bind(principal.user).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::PolicyChange, "policy.draft").target(format!("policy:{id}")).with("version", version)).await?;
    tx.commit().await?;
    Ok(Json(json!({"version": version})))
}

async fn publish_version(tx: &mut Tx, principal: &Principal, id: Uuid, version: i32) -> Result<i64> {
    let (author, document): (Option<Uuid>, Value) = sqlx::query_as("SELECT author_id, document FROM policy_versions WHERE org_id = $1 AND policy_id = $2 AND version = $3").bind(principal.org).bind(id).bind(version).fetch_one(&mut **tx).await?;
    parse(&document)?;
    if settings(tx, principal.org).await?.require_second_approver && author == Some(principal.user) {
        return Err(Error::Forbidden("Another person must publish this version, because your organization requires a second approver.".into()));
    }
    sqlx::query("UPDATE policy_versions SET published_at = now(), published_by = $4 WHERE org_id = $1 AND policy_id = $2 AND version = $3").bind(principal.org).bind(id).bind(version).bind(principal.user).execute(&mut **tx).await?;
    sqlx::query("UPDATE policies SET published_version = $3 WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).bind(version).execute(&mut **tx).await?;
    bump_revision(tx, principal.org).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Publish {
    version: i32,
}

async fn publish(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<Publish>) -> Result<Json<Value>> {
    principal.require(Permission::PoliciesPublish)?;
    let mut tx = principal.tx(&app).await?;
    if next_version(&mut tx, principal.org, id).await? <= body.version {
        return Err(Error::NotFound);
    }
    let before: Option<i32> = sqlx::query_scalar("SELECT published_version FROM policies WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    if before.is_some_and(|before| body.version < before) {
        return Err(Error::conflict("This version is older than the published one. Use rollback, so the history shows it."));
    }
    let revision = publish_version(&mut tx, &principal, id, body.version).await?;
    let mut event = AuditEvent::new(Category::PolicyChange, "policy.publish").target(format!("policy:{id}")).with("previousVersion", json!(before));
    event.policy_id = Some(id.to_string());
    event.policy_version = Some(body.version);
    audit::record(&mut tx, &principal, event).await?;
    tx.commit().await?;
    Ok(Json(json!({"revision": revision})))
}

async fn rollback(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<Publish>) -> Result<Json<Value>> {
    principal.require(Permission::PoliciesPublish)?;
    let mut tx = principal.tx(&app).await?;
    let version = next_version(&mut tx, principal.org, id).await?;
    // A rollback is a new version, so versions only ever move forward. Only
    // content that was published before qualifies, so it was already approved.
    let restored = sqlx::query(
        "INSERT INTO policy_versions (org_id, policy_id, version, document, note, author_id, restored_from)
         SELECT org_id, policy_id, $4, document, 'Restored from version ' || version, author_id, version FROM policy_versions WHERE org_id = $1 AND policy_id = $2 AND version = $3 AND published_at IS NOT NULL",
    )
    .bind(principal.org).bind(id).bind(body.version).bind(version).execute(&mut *tx).await?;
    if restored.rows_affected() == 0 {
        return Err(Error::conflict("Only a version that was published before can be restored."));
    }
    let revision = publish_version(&mut tx, &principal, id, version).await?;
    let mut event = AuditEvent::new(Category::PolicyChange, "policy.rollback").target(format!("policy:{id}")).with("restoredFrom", body.version);
    event.policy_id = Some(id.to_string());
    event.policy_version = Some(version);
    audit::record(&mut tx, &principal, event).await?;
    tx.commit().await?;
    Ok(Json(json!({"version": version, "revision": revision})))
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Assignment {
    scope: String,
    scope_id: Option<Uuid>,
}

async fn assign(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<Vec<Assignment>>) -> Result<Json<Value>> {
    principal.require(Permission::PoliciesPublish)?;
    if body.len() > 500 {
        return Err(Error::TooLarge);
    }
    let mut tx = principal.tx(&app).await?;
    next_version(&mut tx, principal.org, id).await?;
    sqlx::query("DELETE FROM policy_assignments WHERE org_id = $1 AND policy_id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?;
    for item in &body {
        let pick = |scopes: &[&str]| item.scope_id.filter(|_| scopes.contains(&item.scope.as_str()));
        let known = matches!(item.scope.as_str(), "organization" | "department" | "team" | "project" | "user" | "device");
        if !known || (item.scope == "organization") != item.scope_id.is_none() {
            return Err(Error::bad("Choose where the policy applies."));
        }
        if matches!(item.scope.as_str(), "team" | "department") {
            let kind: Option<String> = sqlx::query_scalar("SELECT kind FROM teams WHERE org_id = $1 AND id = $2").bind(principal.org).bind(item.scope_id).fetch_optional(&mut *tx).await?;
            if kind.as_deref() != Some(item.scope.as_str()) {
                return Err(Error::bad("This team or department does not exist."));
            }
        }
        sqlx::query("INSERT INTO policy_assignments (id, org_id, policy_id, scope, team_id, project_id, user_id, device_id, assigned_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)")
            .bind(Uuid::new_v4()).bind(principal.org).bind(id).bind(&item.scope).bind(pick(&["team", "department"])).bind(pick(&["project"])).bind(pick(&["user"])).bind(pick(&["device"])).bind(principal.user)
            .execute(&mut *tx).await?;
    }
    let revision = bump_revision(&mut tx, principal.org).await?;
    let targets: Vec<String> = body.iter().take(20).map(|item| item.scope_id.map_or(item.scope.clone(), |id| format!("{}:{id}", item.scope))).collect();
    audit::record(&mut tx, &principal, AuditEvent::new(Category::PolicyChange, "policy.assign").target(format!("policy:{id}")).with("targets", json!(targets)).with("count", body.len())).await?;
    tx.commit().await?;
    Ok(Json(json!({"revision": revision})))
}

// --- Inspection ------------------------------------------------------------

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct Who {
    user_id: Option<Uuid>,
    device_id: Option<Uuid>,
    project_id: Option<Uuid>,
}

impl Who {
    /// Members may inspect what applies to them. Anything else needs permission.
    fn authorize(&self, principal: &Principal) -> Result<Target> {
        let own = self.user_id.is_none_or(|id| id == principal.user) && self.device_id.is_none_or(|id| Some(id) == principal.device) && self.project_id.is_none_or(|id| principal.projects.contains(&id));
        if !own {
            principal.require(Permission::PoliciesRead)?;
        }
        Ok(Target { user: Some(self.user_id.unwrap_or(principal.user)), device: self.device_id.or(principal.device.filter(|_| own)), project: self.project_id })
    }
}

async fn effective_route(State(app): State<App>, principal: Principal, Q(who): Q<Who>) -> Result<Json<Value>> {
    let target = who.authorize(&principal)?;
    let mut tx = principal.tx(&app).await?;
    let policy = effective(&mut tx, principal.org, target).await?;
    Ok(Json(json!({
        "layers": policy.layers,
        "conflicts": review::conflicts(&policy),
        "summary": {
            "deniedTools": policy.denied_categories(),
            "maxAccessMode": policy.access_ceiling(),
            "maxAgentMode": policy.approval_ceiling(),
            "maxContextTokens": policy.max_context_tokens(),
            "maxOutputTokens": policy.max_output_tokens(),
            "maxOfflineHours": policy.max_offline_hours(),
            "auditRequired": policy.audit_required(),
        },
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Validate {
    document: Value,
    #[serde(default)]
    who: Who,
    /// The policy this draft replaces.
    policy_id: Option<Uuid>,
    /// Compare with the published version of `policy_id`.
    #[serde(default)]
    compare: bool,
    scenario: Option<Scenario>,
}

async fn validate(State(app): State<App>, principal: Principal, Body(body): Body<Validate>) -> Result<Json<Value>> {
    principal.require(Permission::PoliciesRead)?;
    let document = match PolicyDocument::parse(&body.document) {
        Ok(document) => document,
        Err(problems) => return Ok(Json(json!({"valid": false, "problems": problems}))),
    };
    let target = body.who.authorize(&principal)?;
    let mut tx = principal.tx(&app).await?;
    let mut layers = effective(&mut tx, principal.org, target).await?.layers;
    let id = body.policy_id.map(|id| id.to_string()).unwrap_or_default();
    let (mut label, mut scope, mut published) = ("This draft".to_string(), Scope::Organization, None);
    if let Some(policy) = body.policy_id {
        let row: (String, Option<Value>) = sqlx::query_as("SELECT p.name, v.document FROM policies p LEFT JOIN policy_versions v ON v.org_id = p.org_id AND v.policy_id = p.id AND v.version = p.published_version WHERE p.org_id = $1 AND p.id = $2").bind(principal.org).bind(policy).fetch_one(&mut *tx).await?;
        (label, published) = row;
    }
    if let Some(existing) = layers.iter().find(|layer| layer.policy_id == id) {
        scope = existing.scope;
    }
    layers.retain(|layer| layer.policy_id != id);
    layers.push(PolicyLayer { policy_id: id, name: label, version: 0, scope, scope_id: None, document: document.clone() });
    let policy = EffectivePolicy::new(layers);
    let changes = match published {
        Some(value) if body.compare => review::diff(&parse(&value)?, &document),
        _ if body.compare => review::diff(&PolicyDocument::default(), &document),
        _ => Vec::new(),
    };
    let result = body.scenario.map(|scenario| review::simulate(&policy, &scenario)).transpose().map_err(Error::BadRequest)?;
    Ok(Json(json!({"valid": true, "problems": Vec::<Problem>::new(), "conflicts": review::conflicts(&policy), "changes": changes, "result": result})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Simulate {
    #[serde(default)]
    who: Who,
    scenario: Scenario,
}

async fn simulate(State(app): State<App>, principal: Principal, Body(body): Body<Simulate>) -> Result<Json<Value>> {
    let target = body.who.authorize(&principal)?;
    let mut tx = principal.tx(&app).await?;
    let policy = effective(&mut tx, principal.org, target).await?;
    Ok(Json(serde_json::to_value(review::simulate(&policy, &body.scenario).map_err(Error::BadRequest)?)?))
}

async fn templates(principal: Principal) -> Result<Json<Value>> {
    principal.require(Permission::PoliciesRead)?;
    Ok(Json(json!(lmcode_enterprise_core::templates::all())))
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/policies", get(list).post(create))
        .route("/v1/policies/{id}", get(detail).put(rename).delete(archive))
        .route("/v1/policies/{id}/versions", post(add_version))
        .route("/v1/policies/{id}/publish", post(publish))
        .route("/v1/policies/{id}/rollback", post(rollback))
        .route("/v1/policies/{id}/assignments", put(assign))
        .route("/v1/policy/templates", get(templates))
        .route("/v1/policy/validate", post(validate))
        .route("/v1/policy/simulate", post(simulate))
        .route("/v1/policy/effective", get(effective_route))
        .route("/v1/policy/deployment", get(deployment))
        .route("/v1/policy/keys/rotate", post(rotate_key))
        .route("/v1/policy/export-bundle", get(export_bundle))
        .route("/v1/policy/revision", get(revision))
        .route("/v1/policy/bundle", get(device_bundle))
        .route("/v1/policy/status", post(report_status))
}
