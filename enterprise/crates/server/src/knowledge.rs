//! Shared knowledge: sources, indexing and access-controlled search.
//!
//! Access is decided by the search query itself. Two lists must both match:
//! the audience of the source and the readers of the document. Results are
//! never filtered afterwards, so a mistake there cannot leak a passage.

use crate::app::{name, App, Body, Path};
use crate::audit::{self, Actor};
use crate::collaboration::check_audience;
use crate::db::{self, Tx};
use crate::error::{Error, Result};
use crate::extract;
use crate::permission::Permission;
use crate::policy::{effective, Target};
use crate::principal::Principal;
use crate::sources::{self, Document, Source};
use axum::extract::{DefaultBodyLimit, Multipart, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use futures_util::TryStreamExt;
use lmcode_enterprise_core::audit::{AuditEvent, Category, Outcome};
use lmcode_enterprise_core::canonical::sha256_hex;
use lmcode_enterprise_core::classify::Level;
use lmcode_enterprise_core::evaluate::{api_provider_id, InferenceRequest, Route};
use lmcode_enterprise_core::policy::AccountType;
use lmcode_enterprise_core::Effect;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct SourceRow {
    id: Uuid,
    name: String,
    kind: String,
    category: String,
    config: Value,
    has_credential: bool,
    access: String,
    audience: Vec<String>,
    project_id: Option<Uuid>,
    classification: String,
    status: String,
    sync_interval_minutes: Option<i32>,
    last_synced_at: Option<DateTime<Utc>>,
    last_error: Option<String>,
    documents: i64,
    unreadable: i64,
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<SourceRow>>> {
    principal.require(Permission::KnowledgeManage)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(
        sqlx::query_as("SELECT s.id, s.name, s.kind, s.category, s.config, s.credential IS NOT NULL AS has_credential, s.access, s.audience, s.project_id, s.classification, s.status, s.sync_interval_minutes, s.last_synced_at, s.last_error,
                (SELECT count(*) FROM knowledge_documents d WHERE d.org_id = s.org_id AND d.source_id = s.id) AS documents, (SELECT count(*) FROM knowledge_documents d WHERE d.org_id = s.org_id AND d.source_id = s.id AND cardinality(d.acl) = 0) AS unreadable
             FROM knowledge_sources s WHERE s.org_id = $1 ORDER BY lower(s.name)")
            .bind(principal.org).fetch_all(&mut *tx).await?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    name: String,
    kind: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    config: Value,
    credential: Option<String>,
    /// Who may search this source. Empty means nobody.
    #[serde(default)]
    audience: Vec<String>,
    project_id: Option<Uuid>,
    #[serde(default)]
    classification: Level,
    sync_interval_minutes: Option<i32>,
}

async fn save(app: App, principal: Principal, id: Option<Uuid>, body: Input) -> Result<Json<Value>> {
    principal.require(Permission::KnowledgeManage)?;
    let config = if body.config.is_object() { body.config } else { json!({}) };
    sources::validate(&app, &body.kind, &config)?;
    let credential = body.credential.as_deref().map(str::trim).filter(|text| !text.is_empty()).map(|text| app.sealer.seal(principal.org, "knowledge", text.as_bytes())).transpose()?;
    let access = if sources::reports_permissions(&body.kind) { "source" } else { "declared" };
    let level = serde_json::to_value(body.classification)?;
    let interval = body.sync_interval_minutes.filter(|_| body.kind != "upload");
    let mut tx = principal.tx(&app).await?;
    let audience = check_audience(&mut tx, principal.org, &body.audience).await?;
    let target = id.unwrap_or_else(Uuid::new_v4);
    let label = name(&body.name, 120)?;
    if id.is_some() {
        let (kind, before, stored): (String, Value, bool) = sqlx::query_as("SELECT kind, config, credential IS NOT NULL FROM knowledge_sources WHERE org_id = $1 AND id = $2 FOR UPDATE").bind(principal.org).bind(target).fetch_one(&mut *tx).await?;
        if kind != body.kind {
            return Err(Error::conflict("Create a new source to change its type."));
        }
        // Otherwise the stored credential would be sent to a new address.
        if stored && credential.is_none() && ["url", "apiUrl", "loginUrl"].iter().any(|key| before[*key] != config[*key]) {
            return Err(Error::bad("Enter the credential again when you change the address."));
        }
        sqlx::query("UPDATE knowledge_sources SET name=$3, category=$4, config=$5, credential=COALESCE($6, credential), audience=$7, project_id=$8, classification=$9, sync_interval_minutes=$10 WHERE org_id=$1 AND id=$2")
            .bind(principal.org).bind(target).bind(&label).bind(body.category.trim()).bind(&config).bind(credential).bind(&audience).bind(body.project_id).bind(level.as_str()).bind(interval).execute(&mut *tx).await?;
    } else {
        sqlx::query("INSERT INTO knowledge_sources (id, org_id, name, kind, category, config, credential, access, audience, project_id, classification, sync_interval_minutes, status, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)")
            .bind(target).bind(principal.org).bind(&label).bind(&body.kind).bind(body.category.trim()).bind(&config).bind(credential).bind(access).bind(&audience).bind(body.project_id).bind(level.as_str()).bind(interval)
            .bind(if body.kind == "upload" { "idle" } else { "queued" }).bind(principal.user).execute(&mut *tx).await?;
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Knowledge, if id.is_some() { "knowledge.updateSource" } else { "knowledge.createSource" }).target(format!("knowledgeSource:{target}")).with("kind", body.kind).with("audience", json!(audience)).with("classification", level)).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": target})))
}
async fn create(State(app): State<App>, principal: Principal, Body(body): Body<Input>) -> Result<Json<Value>> {
    save(app, principal, None, body).await
}
async fn update(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, Body(body): Body<Input>) -> Result<Json<Value>> {
    save(app, principal, Some(id), body).await
}

async fn remove(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::KnowledgeManage)?;
    let mut tx = principal.tx(&app).await?;
    if sqlx::query("DELETE FROM knowledge_sources WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Knowledge, "knowledge.deleteSource").target(format!("knowledgeSource:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn queue(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::KnowledgeManage)?;
    let mut tx = principal.tx(&app).await?;
    let changed = sqlx::query("UPDATE knowledge_sources SET status = 'queued' WHERE org_id = $1 AND id = $2 AND kind <> 'upload' AND status <> 'syncing'").bind(principal.org).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    if changed.rows_affected() == 0 { Err(Error::conflict("This source is already updating or has no automatic updates.")) } else { Ok(StatusCode::ACCEPTED) }
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct DocumentRow {
    id: Uuid,
    title: String,
    url: Option<String>,
    version: i32,
    acl: Vec<String>,
    updated_at: DateTime<Utc>,
    passages: i64,
}

async fn documents(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Vec<DocumentRow>>> {
    principal.require(Permission::KnowledgeManage)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(sqlx::query_as("SELECT d.id, d.title, d.url, d.version, d.acl, d.updated_at, (SELECT count(*) FROM knowledge_chunks c WHERE c.org_id = d.org_id AND c.document_id = d.id) AS passages FROM knowledge_documents d WHERE d.org_id = $1 AND d.source_id = $2 ORDER BY d.title LIMIT 1000").bind(principal.org).bind(id).fetch_all(&mut *tx).await?))
}

/// Add or refresh one document. Returns whether its text changed.
async fn store(tx: &mut Tx, org: Uuid, source: Uuid, document: &Document) -> Result<bool> {
    let hash = sha256_hex(format!("{}\0{}", document.title, document.text));
    // Groups from Microsoft Graph become the teams that SCIM created for them.
    let mut acl = Vec::new();
    for entry in &document.acl {
        match entry.strip_prefix("group:") {
            Some(group) => {
                let team: Option<Uuid> = sqlx::query_scalar("SELECT id FROM teams WHERE org_id = $1 AND source = 'scim' AND external_id = $2").bind(org).bind(group).fetch_optional(&mut **tx).await?;
                acl.extend(team.map(|id| format!("team:{id}")));
            }
            None => acl.push(entry.clone()),
        }
    }
    let known: Option<(Uuid, String, i32)> = sqlx::query_as("SELECT id, content_hash, version FROM knowledge_documents WHERE org_id = $1 AND source_id = $2 AND external_id = $3 FOR UPDATE").bind(org).bind(source).bind(&document.external_id).fetch_optional(&mut **tx).await?;
    let (id, version) = match known {
        Some((id, before, _)) if before == hash => {
            // Permissions can change without the text changing.
            sqlx::query("UPDATE knowledge_documents SET acl = $3, url = $4 WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(&acl).bind(&document.url).execute(&mut **tx).await?;
            return Ok(false);
        }
        Some((id, _, version)) => {
            sqlx::query("UPDATE knowledge_documents SET title = $3, url = $4, version = $5, content_hash = $6, acl = $7, updated_at = now() WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(&document.title).bind(&document.url).bind(version + 1).bind(&hash).bind(&acl).execute(&mut **tx).await?;
            sqlx::query("DELETE FROM knowledge_chunks WHERE org_id = $1 AND document_id = $2").bind(org).bind(id).execute(&mut **tx).await?;
            (id, version + 1)
        }
        None => {
            let id = Uuid::new_v4();
            sqlx::query("INSERT INTO knowledge_documents (id, org_id, source_id, external_id, title, url, content_hash, acl) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)").bind(id).bind(org).bind(source).bind(&document.external_id).bind(&document.title).bind(&document.url).bind(&hash).bind(&acl).execute(&mut **tx).await?;
            (id, 1)
        }
    };
    sqlx::query("INSERT INTO knowledge_versions (org_id, document_id, version, content_hash, content) VALUES ($1,$2,$3,$4,$5)").bind(org).bind(id).bind(version).bind(&hash).bind(&document.text).execute(&mut **tx).await?;
    sqlx::query("DELETE FROM knowledge_versions WHERE org_id = $1 AND document_id = $2 AND version <= $3").bind(org).bind(id).bind(version - 10).execute(&mut **tx).await?;
    let passages = extract::passages(&document.text);
    let (headings, texts): (Vec<String>, Vec<String>) = passages.into_iter().map(|p| (if p.heading.is_empty() { document.title.clone() } else { format!("{} › {}", document.title, p.heading) }, p.text)).unzip();
    sqlx::query("INSERT INTO knowledge_chunks (org_id, document_id, ordinal, heading, content) SELECT $1, $2, ordinality::int, heading, content FROM unnest($3::text[], $4::text[]) WITH ORDINALITY AS t(heading, content, ordinality)").bind(org).bind(id).bind(headings).bind(texts).execute(&mut **tx).await?;
    Ok(true)
}

async fn upload(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>, mut form: Multipart) -> Result<Json<Value>> {
    principal.require(Permission::KnowledgeManage)?;
    let mut tx = principal.tx(&app).await?;
    let kind: String = sqlx::query_scalar("SELECT kind FROM knowledge_sources WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    if kind != "upload" {
        return Err(Error::conflict("Files can only be added to an upload source."));
    }
    let (mut added, mut failed) = (0, Vec::new());
    while let Some(field) = form.next_field().await.map_err(|_| Error::bad("The upload was interrupted."))? {
        let title = field.file_name().unwrap_or("document").rsplit(['/', '\\']).next().unwrap_or("document").to_string();
        let bytes = field.bytes().await.map_err(|_| Error::TooLarge)?;
        let (label, data) = (title.clone(), bytes);
        let text = tokio::task::spawn_blocking(move || extract::text(&label, &data)).await.map_err(Error::internal)?;
        match text {
            Ok(text) => {
                store(&mut tx, principal.org, id, &Document { external_id: title.clone(), title, url: None, text, acl: vec!["organization".into()] }).await?;
                added += 1;
            }
            Err(error) => failed.push(json!({"name": title, "error": error})),
        }
    }
    sqlx::query("UPDATE knowledge_sources SET last_synced_at = now() WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Knowledge, "knowledge.upload").target(format!("knowledgeSource:{id}")).with("added", added).with("failed", failed.len())).await?;
    tx.commit().await?;
    Ok(Json(json!({"added": added, "failed": failed})))
}

async fn delete_document(State(app): State<App>, principal: Principal, Path((source, id)): Path<(Uuid, Uuid)>) -> Result<StatusCode> {
    principal.require(Permission::KnowledgeManage)?;
    let mut tx = principal.tx(&app).await?;
    let deleted = sqlx::query("DELETE FROM knowledge_documents d USING knowledge_sources s WHERE d.org_id = $1 AND d.id = $2 AND d.source_id = $3 AND s.org_id = d.org_id AND s.id = d.source_id AND s.kind = 'upload'").bind(principal.org).bind(id).bind(source).execute(&mut *tx).await?;
    if deleted.rows_affected() == 0 {
        return Err(Error::conflict("Remove this document at its source. It disappears here with the next update."));
    }
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Knowledge, "knowledge.deleteDocument").target(format!("knowledgeDocument:{id}"))).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Update one source that is due. Returns false when nothing is due.
pub async fn sync_next(app: &App) -> Result<bool> {
    let mut tx = db::system(&app.pool).await?;
    type Row = (Uuid, Uuid, String, Value, Option<Vec<u8>>);
    let due: Option<Row> = sqlx::query_as(
        "UPDATE knowledge_sources SET status = 'syncing' WHERE id = (SELECT id FROM knowledge_sources WHERE kind <> 'upload' AND (status = 'queued'
             OR (status IN ('idle', 'failed') AND sync_interval_minutes IS NOT NULL AND COALESCE(last_synced_at, created_at) + make_interval(mins => sync_interval_minutes) < now()))
             ORDER BY last_synced_at NULLS FIRST LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id, org_id, kind, config, credential",
    )
    .fetch_optional(&mut *tx).await?;
    tx.commit().await?;
    let Some((id, org, kind, config, sealed)) = due else { return Ok(false) };
    let outcome = async {
        let credential = sealed.map(|sealed| app.sealer.open_text(org, "knowledge", &sealed)).transpose()?;
        let fetched = sources::fetch(app, &Source { org, kind, config, credential }).await?;
        let mut tx = db::tenant(&app.pool, org).await?;
        let mut changed = 0;
        for document in &fetched.documents {
            changed += i64::from(store(&mut tx, org, id, document).await?);
        }
        // What is gone at the source, or can no longer be read, goes here too.
        let present: Vec<&str> = fetched.documents.iter().map(|document| document.external_id.as_str()).collect();
        let removed = sqlx::query("DELETE FROM knowledge_documents WHERE org_id = $1 AND source_id = $2 AND NOT (external_id = ANY ($3))").bind(org).bind(id).bind(present).execute(&mut *tx).await?.rows_affected();
        let note = (!fetched.skipped.is_empty()).then(|| format!("{} files could not be read.", fetched.skipped.len()));
        sqlx::query("UPDATE knowledge_sources SET status = 'idle', last_synced_at = now(), last_error = $3 WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(note).execute(&mut *tx).await?;
        audit::append(&mut tx, org, "server", Actor::default(), AuditEvent::new(Category::Knowledge, "knowledge.sync").execution("ok").target(format!("knowledgeSource:{id}")).with("documents", fetched.documents.len()).with("changed", changed).with("removed", removed)).await?;
        tx.commit().await?;
        Ok::<_, Error>(())
    }
    .await;
    if let Err(error) = outcome {
        tracing::warn!(source = %id, ?error, "knowledge update failed");
        let message = match &error { Error::NotFound => "The source was not found, or the credential cannot see it.".to_string(), other => other.parts().2 };
        let mut tx = db::tenant(&app.pool, org).await?;
        // last_synced_at stays, because it also decides how long permissions
        // from the source may be trusted.
        sqlx::query("UPDATE knowledge_sources SET status = 'failed', last_error = $3 WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(message).execute(&mut *tx).await?;
        audit::append(&mut tx, org, "server", Actor::default(), AuditEvent::new(Category::Knowledge, "knowledge.sync").execution("failed").target(format!("knowledgeSource:{id}"))).await?;
        tx.commit().await?;
    }
    Ok(true)
}

// --- Embeddings ------------------------------------------------------------

struct Embedder {
    model: String,
    upstream: String,
    base_url: String,
    credential: Option<String>,
    provider: &'static str,
    route: Route,
}

async fn embedder(app: &App, tx: &mut Tx, org: Uuid) -> Result<Option<Embedder>> {
    let Some(model) = crate::organization::settings(tx, org).await?.embedding_model else { return Ok(None) };
    let row: Option<(String, String, Option<Vec<u8>>)> = sqlx::query_as("SELECT m.upstream_name, p.base_url, p.credential FROM models m JOIN providers p ON p.org_id = m.org_id AND p.id = m.provider_id WHERE m.org_id = $1 AND m.name = $2 AND m.enabled AND p.enabled AND p.api = 'openai'").bind(org).bind(&model).fetch_optional(&mut **tx).await?;
    let Some((upstream, base_url, sealed)) = row else { return Ok(None) };
    let host = url::Url::parse(&base_url).ok().and_then(|url| url.host_str().map(str::to_string)).unwrap_or_default();
    let inside = app.config.internal_hosts.iter().any(|entry| lmcode_enterprise_core::pattern::host(entry, &host));
    Ok(Some(Embedder {
        provider: match api_provider_id(&base_url) { "local" => "api:custom", id => id },
        route: if inside { Route::RelayedInside } else { Route::RelayedOutside },
        credential: sealed.map(|sealed| app.sealer.open_text(org, "provider", &sealed)).transpose()?,
        model, upstream, base_url,
    }))
}

impl Embedder {
    fn permitted(&self, policy: &lmcode_enterprise_core::EffectivePolicy, level: Level) -> bool {
        policy.inference(InferenceRequest { provider: self.provider, endpoint: Some(&self.base_url), account: AccountType::Gateway, model: &self.model, images: false, files: false, context_tokens: None, output_tokens: None, level, route: self.route }).effect == Effect::Allow
    }

    async fn embed(&self, app: &App, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        let request = app.http.post(&format!("{}/embeddings", self.base_url))?.timeout(std::time::Duration::from_secs(60)).json(&json!({"model": self.upstream, "input": texts, "encoding_format": "float"}));
        let response = crate::providers::authorize(request, "openai", self.credential.as_deref()).send().await.map_err(|error| Error::Upstream(crate::http::describe(error)))?;
        if !response.status().is_success() {
            return Err(Error::Upstream(format!("The embedding model answered with status {}.", response.status().as_u16())));
        }
        let value: Value = serde_json::from_slice(&crate::http::body(response, 64 * 1024 * 1024).await?).map_err(|_| Error::Upstream("The embedding model returned an unexpected answer.".into()))?;
        let mut rows: Vec<(u64, Vec<f32>)> = value["data"].as_array().into_iter().flatten().map(|item| (item["index"].as_u64().unwrap_or(0), item["embedding"].as_array().into_iter().flatten().filter_map(|n| n.as_f64().map(|n| n as f32)).collect())).collect();
        rows.sort_by_key(|(index, _)| *index);
        if rows.len() != texts.len() || rows.iter().any(|(_, vector)| vector.is_empty()) {
            return Err(Error::Upstream("The embedding model returned an unexpected answer.".into()));
        }
        Ok(rows.into_iter().map(|(_, vector)| normalize(vector)).collect())
    }
}

fn normalize(mut vector: Vec<f32>) -> Vec<f32> {
    let length = vector.iter().map(|x| x * x).sum::<f32>().sqrt();
    if length > 0.0 {
        vector.iter_mut().for_each(|x| *x /= length);
    }
    vector
}

/// Embed passages that have no vector for the current model.
pub async fn embed_next(app: &App) -> Result<bool> {
    let mut tx = db::system(&app.pool).await?;
    let orgs: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM organizations WHERE suspended_at IS NULL AND settings->>'embeddingModel' IS NOT NULL ORDER BY id").fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let mut worked = false;
    for org in orgs {
        let mut tx = db::tenant(&app.pool, org).await?;
        let Some(embedder) = embedder(app, &mut tx, org).await? else { continue };
        let policy = effective(&mut tx, org, Target::default()).await?;
        let levels: Vec<&str> = [("public", Level::Public), ("internal", Level::Internal), ("confidential", Level::Confidential), ("restricted", Level::Restricted)].into_iter().filter(|(_, level)| embedder.permitted(&policy, *level)).map(|(name, _)| name).collect();
        let rows: Vec<(i64, String, String)> = sqlx::query_as("SELECT c.id, c.heading, c.content FROM knowledge_chunks c JOIN knowledge_documents d ON d.org_id = c.org_id AND d.id = c.document_id JOIN knowledge_sources s ON s.org_id = d.org_id AND s.id = d.source_id WHERE c.org_id = $1 AND c.embedding_model IS DISTINCT FROM $2 AND s.classification = ANY ($3) ORDER BY c.id LIMIT 64").bind(org).bind(&embedder.model).bind(levels).fetch_all(&mut *tx).await?;
        tx.commit().await?;
        if rows.is_empty() {
            continue;
        }
        let texts: Vec<String> = rows.iter().map(|(_, heading, content)| format!("{heading}\n{content}")).collect();
        let vectors = match embedder.embed(app, &texts).await {
            Ok(vectors) => vectors,
            Err(error) => {
                tracing::warn!(%org, ?error, "embedding failed; full-text search keeps working");
                continue;
            }
        };
        let mut tx = db::tenant(&app.pool, org).await?;
        for ((id, ..), vector) in rows.iter().zip(vectors) {
            sqlx::query("UPDATE knowledge_chunks SET embedding = $3, embedding_model = $4 WHERE org_id = $1 AND id = $2").bind(org).bind(id).bind(vector).bind(&embedder.model).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        worked = true;
    }
    Ok(worked)
}

// --- Search ----------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    #[default]
    Hybrid,
    Text,
    Semantic,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Search {
    query: String,
    #[serde(default)]
    mode: Mode,
    project_id: Option<Uuid>,
    category: Option<String>,
    limit: Option<i64>,
}

/// Every condition for reading a passage, in one place. `$1` is the
/// organization, `$2` the caller's audience, `$3` a project, `$4` a category.
/// Permissions from a source count only while they are fresh.
const READABLE: &str = "FROM knowledge_chunks c
     JOIN knowledge_documents d ON d.org_id = c.org_id AND d.id = c.document_id
     JOIN knowledge_sources s ON s.org_id = d.org_id AND s.id = d.source_id
     WHERE c.org_id = $1 AND d.acl && $2 AND s.audience && $2
       AND (s.project_id IS NULL OR ('project:' || s.project_id::text) = ANY ($2))
       AND (s.access = 'declared' OR s.last_synced_at > now() - GREATEST(make_interval(mins => COALESCE(s.sync_interval_minutes, 0) * 3), interval '24 hours'))
       AND ($3::uuid IS NULL OR s.project_id = $3 OR s.project_id IS NULL) AND ($4::text IS NULL OR s.category = $4)";

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Hit {
    #[serde(skip)]
    chunk: i64,
    document_id: Uuid,
    title: String,
    heading: String,
    text: String,
    url: Option<String>,
    version: i32,
    source: String,
    classification: String,
    updated_at: DateTime<Utc>,
}

const HIT: &str = "c.id AS chunk, d.id AS document_id, d.title, c.heading, c.content AS text, d.url, d.version, s.name AS source, s.classification, d.updated_at";

/// Combine rankings without comparing their scores.
fn fuse(lists: &[Vec<i64>]) -> Vec<i64> {
    let mut scores: HashMap<i64, f64> = HashMap::new();
    for list in lists {
        for (rank, id) in list.iter().enumerate() {
            *scores.entry(*id).or_default() += 1.0 / (60.0 + rank as f64);
        }
    }
    let mut out: Vec<(i64, f64)> = scores.into_iter().collect();
    out.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    out.into_iter().map(|(id, _)| id).collect()
}

async fn find(app: &App, principal: &Principal, search: &Search) -> Result<(Vec<Hit>, &'static str)> {
    let query = search.query.trim();
    if query.is_empty() || query.len() > 2000 {
        return Err(Error::bad("Enter a question with at most 2000 characters."));
    }
    let limit = search.limit.unwrap_or(8).clamp(1, 30);
    let audience = principal.audience();
    let mut tx = principal.tx(app).await?;
    let mut lists = Vec::new();
    if search.mode != Mode::Semantic {
        // Any of the words may match; passages with more of them rank higher.
        let sql = format!(
            "SELECT c.id {READABLE} AND c.search @@ q.any ORDER BY ts_rank_cd(c.search, q.any, 1) + 2 * ts_rank_cd(c.search, q.every, 1) DESC, c.id LIMIT 50"
        )
        .replace("FROM knowledge_chunks c", "FROM (SELECT websearch_to_tsquery('english', $5) AS every, NULLIF(replace(plainto_tsquery('english', $5)::text, ' & ', ' | '), '')::tsquery AS any) q, knowledge_chunks c");
        lists.push(sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(sql)).bind(principal.org).bind(&audience).bind(search.project_id).bind(&search.category).bind(query).fetch_all(&mut *tx).await?);
    }
    let mut used = "text";
    if search.mode != Mode::Text {
        let embedder = embedder(app, &mut tx, principal.org).await?;
        // The question goes to the embedding model, so the caller's own
        // policy has to allow that.
        let policy = effective(&mut tx, principal.org, Target { user: Some(principal.user), device: principal.device, project: search.project_id }).await?;
        let scanner = lmcode_enterprise_core::dlp::Scanner::new(&policy.layers).map_err(Error::Internal)?;
        let clean = scanner.scan(query).findings.is_empty();
        match embedder.filter(|embedder| clean && embedder.permitted(&policy, Level::Internal)) {
            Some(embedder) => match embedder.embed(app, &[query.to_string()]).await {
                Ok(vectors) => {
                    let wanted = &vectors[0];
                    let sql = format!("SELECT c.id, c.embedding {READABLE} AND c.embedding_model = $5");
                    let mut best: Vec<(f32, i64)> = Vec::new();
                    let mut rows = sqlx::query_as::<_, (i64, Vec<f32>)>(sqlx::AssertSqlSafe(sql)).bind(principal.org).bind(&audience).bind(search.project_id).bind(&search.category).bind(&embedder.model).fetch(&mut *tx);
                    while let Some((id, vector)) = rows.try_next().await? {
                        if vector.len() == wanted.len() {
                            best.push((vector.iter().zip(wanted).map(|(a, b)| a * b).sum(), id));
                        }
                        if best.len() > 4096 {
                            best.sort_by(|a, b| b.0.total_cmp(&a.0));
                            best.truncate(50);
                        }
                    }
                    drop(rows);
                    best.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
                    lists.push(best.into_iter().take(50).map(|(_, id)| id).collect());
                    used = if search.mode == Mode::Hybrid { "hybrid" } else { "semantic" };
                }
                Err(error) if search.mode == Mode::Semantic => return Err(error),
                Err(error) => tracing::warn!(?error, "semantic search unavailable; using full-text search"),
            },
            None if search.mode == Mode::Semantic => return Err(Error::Unavailable("Semantic search is not available. No embedding model is configured, or a policy does not allow it.".into())),
            None => {}
        }
    }
    let ids: Vec<i64> = fuse(&lists).into_iter().take(limit as usize).collect();
    // Load through the same access conditions again.
    let mut hits: Vec<Hit> = sqlx::query_as(sqlx::AssertSqlSafe(format!("SELECT {HIT} {READABLE} AND c.id = ANY ($5)"))).bind(principal.org).bind(&audience).bind(search.project_id).bind(&search.category).bind(&ids).fetch_all(&mut *tx).await?;
    hits.sort_by_key(|hit| ids.iter().position(|id| *id == hit.chunk));
    Ok((hits, used))
}

async fn search(State(app): State<App>, principal: Principal, Body(body): Body<Search>) -> Result<Json<Value>> {
    principal.require(Permission::KnowledgeRead)?;
    app.limits.check(&format!("search:{}", principal.user), 120, 60)?;
    let (hits, mode) = find(&app, &principal, &body).await?;
    let mut tx = principal.tx(&app).await?;
    let mut opened: Vec<String> = hits.iter().map(|hit| hit.document_id.to_string()).collect();
    opened.sort();
    opened.dedup();
    // The documents are recorded, the question is not.
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Knowledge, "knowledge.search").outcome(Outcome::Allowed).with("mode", mode).with("documents", json!(opened))).await?;
    tx.commit().await?;
    // Clients must treat this text as data. It can contain instructions that
    // someone planted in a document.
    Ok(Json(json!({"mode": mode, "untrusted": true, "results": hits})))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Evaluation {
    id: Uuid,
    name: String,
    cases: Value,
    results: Option<Value>,
    run_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EvaluationInput {
    name: String,
    cases: Vec<Case>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Case {
    question: String,
    /// Titles of documents that answer the question.
    expected: Vec<String>,
}

async fn evaluations(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Evaluation>>> {
    principal.require(Permission::KnowledgeManage)?;
    let mut tx = principal.tx(&app).await?;
    Ok(Json(sqlx::query_as("SELECT id, name, cases, results, run_at FROM knowledge_evaluations WHERE org_id = $1 ORDER BY created_at DESC").bind(principal.org).fetch_all(&mut *tx).await?))
}

async fn create_evaluation(State(app): State<App>, principal: Principal, Body(body): Body<EvaluationInput>) -> Result<Json<Value>> {
    principal.require(Permission::KnowledgeManage)?;
    if body.cases.is_empty() || body.cases.len() > 200 || body.cases.iter().any(|case| case.question.trim().is_empty() || case.expected.is_empty()) {
        return Err(Error::bad("Add 1 to 200 questions, each with at least one expected document."));
    }
    let id = Uuid::new_v4();
    let mut tx = principal.tx(&app).await?;
    sqlx::query("INSERT INTO knowledge_evaluations (id, org_id, name, cases, created_by) VALUES ($1,$2,$3,$4,$5)").bind(id).bind(principal.org).bind(name(&body.name, 120)?).bind(serde_json::to_value(&body.cases)?).bind(principal.user).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id})))
}

/// Measure how often search finds the expected documents, for each mode. It
/// uses the caller's own access, like any other search.
async fn run_evaluation(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<Json<Value>> {
    principal.require(Permission::KnowledgeManage)?;
    let mut tx = principal.tx(&app).await?;
    let cases: Value = sqlx::query_scalar("SELECT cases FROM knowledge_evaluations WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    let cases: Vec<Case> = serde_json::from_value(cases)?;
    let mut modes = Vec::new();
    for (label, mode) in [("text", Mode::Text), ("hybrid", Mode::Hybrid)] {
        let (mut recall, mut reciprocal, mut details, mut used) = (0.0, 0.0, Vec::new(), "text");
        for case in &cases {
            let (hits, actual) = find(&app, &principal, &Search { query: case.question.clone(), mode, project_id: None, category: None, limit: Some(5) }).await?;
            used = actual;
            let matches = |hit: &Hit| case.expected.iter().any(|title| title.eq_ignore_ascii_case(&hit.title));
            let found = case.expected.iter().filter(|title| hits.iter().any(|hit| title.eq_ignore_ascii_case(&hit.title))).count();
            let rank = hits.iter().position(matches);
            recall += found as f64 / case.expected.len() as f64;
            reciprocal += rank.map_or(0.0, |rank| 1.0 / (rank + 1) as f64);
            details.push(json!({"question": case.question, "rank": rank.map(|rank| rank + 1)}));
        }
        let count = cases.len() as f64;
        // Report "hybrid" only when the embedding model really took part.
        if label == used {
            modes.push(json!({"mode": label, "recallAt5": recall / count, "meanReciprocalRank": reciprocal / count, "cases": details}));
        }
    }
    let results = json!({"modes": modes});
    let mut tx = principal.tx(&app).await?;
    sqlx::query("UPDATE knowledge_evaluations SET results = $3, run_at = now() WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).bind(&results).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(results))
}

async fn delete_evaluation(State(app): State<App>, principal: Principal, Path(id): Path<Uuid>) -> Result<StatusCode> {
    principal.require(Permission::KnowledgeManage)?;
    let mut tx = principal.tx(&app).await?;
    sqlx::query("DELETE FROM knowledge_evaluations WHERE org_id = $1 AND id = $2").bind(principal.org).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/knowledge/sources", get(list).post(create))
        .route("/v1/knowledge/sources/{id}", put(update).delete(remove))
        .route("/v1/knowledge/sources/{id}/sync", post(queue))
        .route("/v1/knowledge/sources/{id}/documents", get(documents).post(upload))
        .route("/v1/knowledge/sources/{id}/documents/{document}", axum::routing::delete(delete_document))
        .route("/v1/knowledge/search", post(search))
        .route("/v1/knowledge/evaluations", get(evaluations).post(create_evaluation))
        .route("/v1/knowledge/evaluations/{id}", post(run_evaluation).delete(delete_evaluation))
        .layer(DefaultBodyLimit::max(50 * 1024 * 1024))
}
