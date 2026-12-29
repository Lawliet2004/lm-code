//! The AI gateway: OpenAI- and Claude-compatible endpoints in front of
//! approved providers.
//!
//! The request body is read completely before it is inspected, so nothing can
//! hide across a chunk boundary. Responses stream through unchanged while a
//! copy is read for token counts. Model output is not inspected.

use crate::app::{App, RequestId};
use crate::audit;
use crate::budgets::{self, Charge, DEFAULT_OUTPUT_TOKENS};
use crate::db;
use crate::error::{Error, Result};
use crate::permission::Permission;
use crate::policy::Target;
use crate::principal::{self, Principal};
use crate::usage::{self, Record, Tokens};
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{header, request::Parts, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use bytes::Bytes;
use chrono::Utc;
use futures_util::StreamExt;
use lmcode_enterprise_core::audit::{AuditEvent, Category, Outcome};
use lmcode_enterprise_core::classify::{Level, Subject};
use lmcode_enterprise_core::dlp::{Action, Scanner};
use lmcode_enterprise_core::evaluate::{api_provider_id, InferenceRequest, Route};
use lmcode_enterprise_core::policy::AccountType;
use lmcode_enterprise_core::{Decision, Effect, EffectivePolicy};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use uuid::Uuid;

const BODY_LIMIT: usize = 64 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Api {
    Chat,
    Responses,
    Embeddings,
    Messages,
}

impl Api {
    fn format(self) -> &'static str {
        if self == Self::Messages { "anthropic" } else { "openai" }
    }
    fn path(self) -> &'static str {
        match self {
            Self::Chat => "/chat/completions",
            Self::Responses => "/responses",
            Self::Embeddings => "/embeddings",
            Self::Messages => "/messages",
        }
    }
}

/// Errors in the shape the client's SDK expects.
fn failure(api: Api, error: Error) -> Response {
    if let Error::Internal(detail) = &error {
        tracing::error!(detail, "gateway request failed");
    }
    let (status, code, message) = error.parts();
    let body = if api == Api::Messages {
        let kind = match status.as_u16() {
            401 => "authentication_error",
            402 | 403 => "permission_error",
            404 => "not_found_error",
            413 => "request_too_large",
            429 => "rate_limit_error",
            400..=499 => "invalid_request_error",
            _ => "api_error",
        };
        json!({"type": "error", "error": {"type": kind, "message": message}})
    } else {
        json!({"error": {"message": message, "type": code, "param": null, "code": code}})
    };
    let mut response = (status, Json(body)).into_response();
    if let Error::RateLimited { retry_after } = error {
        response.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from(retry_after));
    }
    response
}

async fn authenticate(app: &App, parts: &mut Parts) -> Result<Principal> {
    use axum::extract::FromRequestParts;
    // Claude SDKs send the key in x-api-key.
    let key = parts.headers.get("x-api-key").and_then(|value| value.to_str().ok()).or_else(|| principal::bearer(parts)).map(str::to_string);
    let caller = match key {
        Some(key) if key.starts_with("lmcg_") => principal::from_gateway_key(app, &key).await?,
        Some(_) if principal::bearer(parts).is_some() => Principal::from_request_parts(parts, app).await?,
        // Cookies are not accepted: a web page must not be able to spend money.
        _ => return Err(Error::Unauthorized("Use a gateway key.".into())),
    };
    caller.require(Permission::GatewayUse)?;
    app.limits.check(&format!("gateway:{}", caller.user), 240, 60)?;
    Ok(caller)
}

#[derive(Clone, sqlx::FromRow)]
struct Upstream {
    name: String,
    upstream_name: String,
    max_output_tokens: Option<i32>,
    context_tokens: Option<i32>,
    fallback_id: Option<Uuid>,
    provider_id: Uuid,
    api: String,
    base_url: String,
    credential: Option<Vec<u8>>,
    timeout_seconds: i32,
    max_retries: i32,
}

const MODEL: &str = "SELECT m.name, m.upstream_name, m.max_output_tokens, m.context_tokens, m.fallback_id, p.id AS provider_id, p.api, p.base_url, p.credential, p.timeout_seconds, p.max_retries
     FROM models m JOIN providers p ON p.org_id = m.org_id AND p.id = m.provider_id WHERE m.org_id = $1 AND m.enabled AND p.enabled";

impl Upstream {
    fn provider(&self) -> &'static str {
        match api_provider_id(&self.base_url) {
            // Loopback here means a model on the server, not on the device.
            "local" => "api:custom",
            id => id,
        }
    }
    fn route(&self, app: &App) -> Route {
        let host = url::Url::parse(&self.base_url).ok().and_then(|url| url.host_str().map(str::to_string)).unwrap_or_default();
        let inside = app.config.internal_hosts.iter().any(|entry| lmcode_enterprise_core::pattern::host(entry, &host));
        if inside { Route::RelayedInside } else { Route::RelayedOutside }
    }
}

/// Counts that the policy and the budget need, without looking at meaning.
#[derive(Default)]
struct Shape {
    text_bytes: usize,
    images: usize,
    files: usize,
}

fn measure(value: &Value, shape: &mut Shape) {
    match value {
        Value::String(text) if text.starts_with("data:image/") => {}
        Value::String(text) => shape.text_bytes += text.len(),
        Value::Array(items) => items.iter().for_each(|item| measure(item, shape)),
        Value::Object(map) => {
            match map.get("type").and_then(Value::as_str) {
                Some("image_url" | "input_image" | "image") => {
                    shape.images += 1;
                    return;
                }
                Some("input_file" | "file" | "document" | "input_audio") => shape.files += 1,
                _ => {}
            }
            for (key, item) in map {
                shape.text_bytes += key.len();
                measure(item, shape);
            }
        }
        Value::Number(_) | Value::Bool(_) => shape.text_bytes += 4,
        Value::Null => {}
    }
}

impl Shape {
    /// Deliberately on the high side: it reserves budget, it is not billed
    /// when the provider reports the real number.
    fn tokens(&self) -> i64 {
        (self.text_bytes as i64 + 2) / 3 + self.images as i64 * 2_000
    }
}

/// The output limit the client asked for, whichever name it used.
fn output_limit(body: &Value) -> Option<i64> {
    let limit = ["max_completion_tokens", "max_output_tokens", "max_tokens"].iter().find_map(|key| body[*key].as_i64())?;
    Some(limit.saturating_mul(body["n"].as_i64().unwrap_or(1).max(1)))
}

fn enforce(decision: &Decision, policy: &EffectivePolicy) -> Result<()> {
    // Nobody is present to answer a question, so "ask" is a refusal here.
    let fatal = decision.effect != Effect::Allow;
    if fatal && !policy.is_empty() {
        let rule = decision.reasons.first().map(|reason| reason.rule.clone()).unwrap_or_default();
        return Err(Error::Policy { rule, message: decision.explain() });
    }
    Ok(())
}

struct Ready {
    body: Value,
    target: Upstream,
    policy: EffectivePolicy,
    level: Level,
    shape: Shape,
}

async fn note(app: &App, caller: &Principal, event: AuditEvent) -> Result<()> {
    let mut tx = caller.tx(app).await?;
    audit::append(&mut tx, caller.org, "gateway", caller.into(), event).await?;
    tx.commit().await?;
    Ok(())
}

fn check(app: &App, api: Api, ready: &Ready, target: &Upstream) -> Decision {
    ready.policy.inference(InferenceRequest {
        provider: target.provider(),
        endpoint: Some(&target.base_url),
        account: AccountType::Gateway,
        model: &target.name,
        images: ready.shape.images > 0,
        files: ready.shape.files > 0,
        context_tokens: Some(ready.shape.tokens() as u64),
        output_tokens: output_limit(&ready.body).filter(|_| api != Api::Embeddings).map(|n| n.max(0) as u64),
        level: ready.level,
        route: target.route(app),
    })
}

/// Everything that must succeed before a byte leaves the server.
async fn prepare(app: &App, api: Api, caller: &Principal, correlation: &str, mut body: Value) -> Result<Ready> {
    let requested = body["model"].as_str().unwrap_or_default().to_string();
    let mut tx = caller.tx(app).await?;
    let target: Option<Upstream> = sqlx::query_as(sqlx::AssertSqlSafe(format!("{MODEL} AND m.name = $2"))).bind(caller.org).bind(&requested).fetch_optional(&mut *tx).await?;
    let policy = crate::policy::effective(&mut tx, caller.org, Target { user: Some(caller.user), device: caller.device, project: caller.project }).await?;
    tx.commit().await?;
    let project = caller.project.map(|id| id.to_string());
    let Some(target) = target.filter(|target| target.api == api.format()) else {
        let event = AuditEvent::new(Category::PolicyViolation, "gateway.request").outcome(Outcome::Denied).project(project).correlation(Some(correlation.into())).with("rule", "models.notAvailable").with("model", requested.chars().take(100).collect::<String>());
        note(app, caller, event).await?;
        return Err(Error::Policy { rule: "models.notAvailable".into(), message: "Your organization does not offer this model through the gateway.".into() });
    };
    let scanner = Scanner::new(&policy.layers).map_err(Error::Internal)?;
    let report = scanner.scan_json(&mut body);
    let detectors = report.detectors();
    let level = policy.classify(Subject { project_id: project.as_deref(), detectors: &detectors, ..Default::default() });
    if report.action != Action::Allow {
        let blocked = report.action != Action::Redact && report.action != Action::Warn;
        let outcome = if blocked { Outcome::Denied } else if report.action == Action::Redact { Outcome::Redacted } else { Outcome::Allowed };
        let event = AuditEvent::new(Category::Dlp, "gateway.inspect").outcome(outcome).project(project.clone()).correlation(Some(correlation.into())).with("rule", "dlp").with("action", report.action.as_str()).with("detectors", json!(report.summary()));
        note(app, caller, event).await?;
        if blocked {
            return Err(Error::Policy { rule: "dlp".into(), message: format!("The request contains {}. Your organization does not allow sending it.", report.describe()) });
        }
    }
    let mut shape = Shape::default();
    measure(&body, &mut shape);
    let mut ready = Ready { body, target, policy, level, shape };
    if let (Some(limit), Some(asked)) = (ready.target.max_output_tokens, output_limit(&ready.body)) {
        if asked > i64::from(limit) {
            return Err(Error::bad(format!("This model allows at most {limit} output tokens.")));
        }
    }
    if ready.target.context_tokens.is_some_and(|limit| ready.shape.text_bytes as i64 / 8 > i64::from(limit)) {
        return Err(Error::TooLarge);
    }
    // Make a policy limit effective when the client sets none.
    let ceiling = ready.policy.max_output_tokens().map(i64::from).into_iter().chain(ready.target.max_output_tokens.map(i64::from)).min();
    if let (Some(ceiling), None, true) = (ceiling, output_limit(&ready.body), api != Api::Embeddings) {
        let key = match api { Api::Responses => "max_output_tokens", Api::Messages => "max_tokens", _ => "max_completion_tokens" };
        ready.body[key] = json!(ceiling);
    }
    let decision = check(app, api, &ready, &ready.target);
    if let Err(error) = enforce(&decision, &ready.policy) {
        let event = AuditEvent::new(Category::PolicyViolation, "gateway.request").project(project).correlation(Some(correlation.into())).with("provider", ready.target.provider()).with("model", ready.target.name.clone()).decided_by(&decision).outcome(Outcome::Denied);
        note(app, caller, event).await?;
        return Err(error);
    }
    Ok(ready)
}

/// Headers a client may set. Credentials are never forwarded.
const FORWARD: [&str; 3] = ["anthropic-beta", "anthropic-version", "openai-beta"];
const RETURN: [&str; 5] = ["content-type", "retry-after", "request-id", "x-request-id", "anthropic-ratelimit-requests-remaining"];

async fn send(app: &App, org: Uuid, api: Api, target: &Upstream, body: &Value, headers: &HeaderMap) -> Result<reqwest::Response> {
    let credential = target.credential.as_ref().map(|sealed| app.sealer.open_text(org, "provider", sealed)).transpose()?;
    let mut body = body.clone();
    body["model"] = json!(target.upstream_name);
    let bytes = Bytes::from(serde_json::to_vec(&body)?);
    let streaming = body["stream"] == true;
    let mut attempt = 0;
    loop {
        let mut request = app.http.post(&format!("{}{}", target.base_url, api.path()))?.header(header::CONTENT_TYPE, "application/json").body(bytes.clone());
        // A stream may run longer than the limit for a single answer.
        request = request.timeout(Duration::from_secs(if streaming { 3600 } else { target.timeout_seconds as u64 }));
        for name in FORWARD {
            if let Some(value) = headers.get(name) {
                request = request.header(name, value);
            }
        }
        let version_set = headers.contains_key("anthropic-version");
        request = match (target.api.as_str(), &credential) {
            ("anthropic", Some(key)) if version_set => request.header("x-api-key", key),
            ("anthropic", None) if version_set => request,
            (kind, key) => crate::providers::authorize(request, kind, key.as_deref()),
        };
        let first_byte = tokio::time::timeout(Duration::from_secs(target.timeout_seconds as u64), request.send()).await;
        let (retry, wait) = match &first_byte {
            Ok(Ok(response)) => {
                let after = response.headers().get(header::RETRY_AFTER).and_then(|value| value.to_str().ok()?.parse::<u64>().ok());
                (matches!(response.status().as_u16(), 429 | 502 | 503 | 504 | 529), after)
            }
            // Only a failed connection is safe to repeat. After that the
            // provider may already be working on the request.
            Ok(Err(error)) => (error.is_connect(), None),
            Err(_) => (false, None),
        };
        if retry && attempt < target.max_retries && wait.unwrap_or(0) <= 20 {
            let backoff = Duration::from_millis(400 << attempt.min(6));
            tokio::time::sleep(wait.map_or(backoff, Duration::from_secs)).await;
            attempt += 1;
            app.metrics.add("gateway_retries", 1);
            continue;
        }
        return match first_byte {
            Ok(Ok(response)) => Ok(response),
            Ok(Err(error)) => Err(Error::Upstream(crate::http::describe(error))),
            Err(_) => Err(Error::Upstream("The provider did not answer in time.".into())),
        };
    }
}

/// Reads token counts from a response as it passes.
struct Meter {
    api: Api,
    streaming: bool,
    buffer: Vec<u8>,
    tokens: Tokens,
    output_bytes: usize,
    tool_calls: i32,
}

impl Meter {
    fn usage(&mut self, usage: &Value) {
        let first = |keys: &[&str]| keys.iter().find_map(|key| usage.pointer(key).and_then(Value::as_i64));
        let set = |slot: &mut Option<i64>, value: Option<i64>| *slot = value.or(*slot);
        let cached = first(&["/prompt_tokens_details/cached_tokens", "/input_tokens_details/cached_tokens", "/cache_read_input_tokens"]);
        let mut input = first(&["/prompt_tokens", "/input_tokens"]);
        if self.api == Api::Messages {
            // Claude reports cached tokens separately from input tokens.
            input = input.map(|n| n + cached.unwrap_or(0) + first(&["/cache_creation_input_tokens"]).unwrap_or(0));
        }
        // Claude repeats a partial usage at the end without the cache fields.
        if self.api != Api::Messages || self.tokens.input.is_none() {
            set(&mut self.tokens.input, input);
        }
        set(&mut self.tokens.cached, cached);
        set(&mut self.tokens.output, first(&["/completion_tokens", "/output_tokens"]).or((self.api == Api::Embeddings).then_some(0)));
        set(&mut self.tokens.reasoning, first(&["/completion_tokens_details/reasoning_tokens", "/output_tokens_details/reasoning_tokens"]));
    }

    fn event(&mut self, value: &Value) {
        for usage in [&value["usage"], &value["response"]["usage"], &value["message"]["usage"]] {
            if usage.is_object() {
                self.usage(usage);
            }
        }
        let calls = match value["type"].as_str() {
            Some("content_block_start") => usize::from(value["content_block"]["type"] == "tool_use"),
            Some("response.output_item.added") => usize::from(value["item"]["type"] == "function_call"),
            Some("message") => value["content"].as_array().map_or(0, |items| items.iter().filter(|item| item["type"] == "tool_use").count()),
            Some(_) => 0,
            None if self.streaming => value.pointer("/choices/0/delta/tool_calls").and_then(Value::as_array).map_or(0, |calls| calls.iter().filter(|call| call["id"].is_string()).count()),
            None => value.pointer("/choices/0/message/tool_calls").and_then(Value::as_array).map_or(0, Vec::len)
                + value["output"].as_array().map_or(0, |items| items.iter().filter(|item| item["type"] == "function_call").count()),
        };
        self.tool_calls += calls as i32;
    }

    fn line(&mut self, line: &[u8]) -> Option<Value> {
        let data = line.strip_prefix(b"data:")?;
        let value: Value = serde_json::from_slice(data).ok()?;
        self.output_bytes += data.len();
        self.event(&value);
        Some(value)
    }
}

/// Settles the budget and records usage exactly once, also when the client
/// disconnects and the response is dropped halfway.
struct Finish {
    app: App,
    caller: Principal,
    request_id: String,
    correlation: String,
    target: Upstream,
    api: Api,
    estimate: i64,
    started: Instant,
    status: u16,
    fallback: bool,
    meter: Meter,
    completed: bool,
    done: bool,
}

impl Finish {
    async fn run(mut self) {
        self.done = true;
        if let Err(error) = self.settle().await {
            tracing::error!(?error, request = self.request_id, "could not record gateway usage; the reservation will be charged when it expires");
        }
    }

    async fn settle(&self) -> Result<()> {
        let failed = !(200..300).contains(&self.status);
        let mut tokens = self.meter.tokens;
        let reported = tokens.input.is_some() && tokens.output.is_some();
        let basis = if reported { "reported" } else if failed { "unavailable" } else { "estimated" };
        if basis == "estimated" {
            tokens = Tokens { input: Some(tokens.input.unwrap_or(self.estimate)), output: Some(tokens.output.unwrap_or(0).max(self.meter.output_bytes as i64 / 4)), ..tokens };
        }
        let record = Record {
            request_id: self.request_id.clone(), occurred_at: Utc::now(), user: self.caller.user, device: self.caller.device, project: self.caller.project,
            source: "gateway", path: format!("{:?}", self.api).to_lowercase(), provider: self.target.provider().into(), model: self.target.name.clone(),
            tokens: if basis == "unavailable" { Tokens::default() } else { tokens }, token_basis: basis, tool_calls: self.meter.tool_calls,
            latency_ms: Some(self.started.elapsed().as_millis() as i64), failed,
        };
        let mut tx = self.caller.tx(&self.app).await?;
        let (cost, fresh) = usage::store(&mut tx, self.caller.org, &record).await?;
        budgets::settle(&mut tx, &self.caller, &record, cost, fresh).await?;
        let mut event = AuditEvent::new(Category::ModelUsage, "gateway.request").outcome(Outcome::Allowed)
            .execution(if failed { "failed" } else if self.completed { "ok" } else { "cancelled" })
            .project(self.caller.project.map(|id| id.to_string())).correlation(Some(self.correlation.clone())).target(format!("provider:{}", self.target.provider_id))
            .with("provider", self.target.provider()).with("model", self.target.name.clone()).with("status", self.status).with("tokenBasis", basis)
            .with("inputTokens", json!(record.tokens.input)).with("outputTokens", json!(record.tokens.output)).with("costMicros", json!(cost));
        if self.fallback {
            event = event.with("fallback", true);
        }
        audit::append(&mut tx, self.caller.org, "gateway", (&self.caller).into(), event).await?;
        tx.commit().await?;
        self.app.metrics.add(&format!("gateway_requests{{provider=\"{}\",failed=\"{failed}\"}}", self.target.provider()), 1);
        Ok(())
    }
}

/// Runs the settlement when the body is dropped before its end.
struct Guard(Option<Finish>);
impl Drop for Guard {
    fn drop(&mut self) {
        if let Some(finish) = self.0.take().filter(|finish| !finish.done) {
            tokio::spawn(finish.run());
        }
    }
}

async fn relay(app: App, api: Api, mut parts: Parts, bytes: Bytes) -> Result<Response> {
    let caller = authenticate(&app, &mut parts).await?;
    let correlation = parts.extensions.get::<RequestId>().map(|id| id.0.clone()).unwrap_or_else(|| Uuid::new_v4().to_string());
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| Error::bad("The request body is not valid JSON."))?;
    if !body.is_object() {
        return Err(Error::bad("The request body must be a JSON object."));
    }
    // A stored response could be continued by anyone who shares the
    // organization's credential.
    if api == Api::Responses && (!body["previous_response_id"].is_null() || !body["conversation"].is_null() || body["background"] == true) {
        return Err(Error::bad("Send the full conversation. Stored and background responses are not available through the gateway."));
    }
    let mut ready = prepare(&app, api, &caller, &correlation, body).await?;
    if api == Api::Responses {
        ready.body["store"] = json!(false);
    }
    // Ask for token counts at the end of the stream, and hide them again when
    // the client did not want them.
    let streaming = ready.body["stream"] == true;
    let hide_usage = api == Api::Chat && streaming && ready.body.pointer("/stream_options/include_usage") != Some(&json!(true));
    if hide_usage {
        if !ready.body["stream_options"].is_object() {
            ready.body["stream_options"] = json!({});
        }
        ready.body["stream_options"]["include_usage"] = json!(true);
    }

    let request_id = format!("gw/{}", Uuid::new_v4());
    let expected = Tokens { input: Some(ready.shape.tokens()), output: Some(if api == Api::Embeddings { 0 } else { output_limit(&ready.body).unwrap_or(DEFAULT_OUTPUT_TOKENS) }), ..Default::default() };
    let mut charge = Charge { provider: ready.target.provider().into(), model: ready.target.name.clone(), project: caller.project };
    let hold = async |charge: &Charge| -> Result<()> {
        let mut tx = caller.tx(&app).await?;
        let estimate = usage::price(&mut tx, caller.org, &charge.provider, &charge.model, Utc::now()).await?.and_then(|price| price.cost(expected));
        match budgets::reserve(&mut tx, &caller, &request_id, charge, estimate, expected).await {
            Ok(_) => Ok(tx.commit().await?),
            Err(error @ Error::Budget(_)) => {
                drop(tx);
                budgets::refused(&app, &caller, charge).await?;
                Err(error)
            }
            Err(error) => Err(error),
        }
    };
    hold(&charge).await?;

    let started = Instant::now();
    let mut target = ready.target.clone();
    let mut answer = send(&app, caller.org, api, &target, &ready.body, &parts.headers).await;
    let mut fallback = false;
    let failing = |answer: &Result<reqwest::Response>| match answer {
        Ok(response) => response.status().is_server_error() || response.status().as_u16() == 429,
        Err(_) => true,
    };
    if failing(&answer) && ready.policy.fallback() == Effect::Allow && !ready.policy.is_empty() {
        if let Some(id) = target.fallback_id {
            let mut tx = caller.tx(&app).await?;
            let next: Option<Upstream> = sqlx::query_as(sqlx::AssertSqlSafe(format!("{MODEL} AND m.id = $2"))).bind(caller.org).bind(id).fetch_optional(&mut *tx).await?;
            tx.commit().await?;
            // The other provider has to pass every check on its own.
            if let Some(next) = next.filter(|next| next.api == api.format() && enforce(&check(&app, api, &ready, next), &ready.policy).is_ok()) {
                let mut tx = caller.tx(&app).await?;
                budgets::release(&mut tx, caller.org, &request_id).await?;
                sqlx::query("DELETE FROM budget_reservations WHERE org_id = $1 AND request_id = $2").bind(caller.org).bind(&request_id).execute(&mut *tx).await?;
                tx.commit().await?;
                charge = Charge { provider: next.provider().into(), model: next.name.clone(), project: caller.project };
                hold(&charge).await?;
                answer = send(&app, caller.org, api, &next, &ready.body, &parts.headers).await;
                (target, fallback) = (next, true);
                app.metrics.add("gateway_fallbacks", 1);
            }
        }
    }

    let meter = Meter { api, streaming, buffer: Vec::new(), tokens: Tokens::default(), output_bytes: 0, tool_calls: 0 };
    let status = answer.as_ref().map_or(502, |response| response.status().as_u16());
    let mut finish = Finish { app: app.clone(), caller, request_id, correlation, target: target.clone(), api, estimate: ready.shape.tokens(), started, status, fallback, meter, completed: true, done: false };
    let upstream = match answer {
        Ok(response) => response,
        Err(error) => {
            finish.run().await;
            return Err(error);
        }
    };
    let mut response = Response::builder().status(StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY));
    for name in RETURN {
        if let Some(value) = upstream.headers().get(name) {
            // The gateway sets its own x-request-id.
            response = response.header(if name == "x-request-id" { "x-upstream-request-id" } else { name }, value);
        }
    }
    response = response.header("x-lmcode-model", HeaderValue::from_str(&target.name).unwrap_or(HeaderValue::from_static("unknown")));
    if fallback {
        response = response.header("x-lmcode-fallback", "true");
    }
    let is_stream = upstream.headers().get(header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).is_some_and(|kind| kind.starts_with("text/event-stream"));
    if !is_stream {
        let body = crate::http::body(upstream, BODY_LIMIT).await;
        if let Ok(value) = body.as_deref().map(|bytes| serde_json::from_slice::<Value>(bytes).unwrap_or_default()) {
            finish.meter.streaming = false;
            finish.meter.event(&value);
        }
        finish.completed = body.is_ok();
        finish.run().await;
        return response.body(Body::from(body?)).map_err(Error::internal);
    }

    finish.completed = false;
    let mut guard = Guard(Some(finish));
    let mut source = upstream.bytes_stream();
    let stream = async_stream(move |out| async move {
        let mut skip_blank = false;
        while let Some(chunk) = source.next().await {
            let Ok(chunk) = chunk else {
                // End the connection abnormally, so the client sees an
                // interrupted stream instead of a short answer.
                let _ = out.send(Err(std::io::Error::other("the provider closed the connection"))).await;
                return;
            };
            let Some(finish) = guard.0.as_mut() else { return };
            finish.meter.buffer.extend_from_slice(&chunk);
            let mut ready = Vec::with_capacity(chunk.len());
            while let Some(end) = finish.meter.buffer.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = finish.meter.buffer.drain(..=end).collect();
                let event = finish.meter.line(line.trim_ascii_end());
                let only_usage = hide_usage && event.is_some_and(|event| event["choices"].as_array().is_some_and(Vec::is_empty) && event["usage"].is_object());
                if only_usage || (skip_blank && line.trim_ascii().is_empty()) {
                    skip_blank = only_usage;
                    continue;
                }
                skip_blank = false;
                ready.extend_from_slice(&line);
            }
            if !ready.is_empty() && out.send(Ok(Bytes::from(ready))).await.is_err() {
                return;
            }
        }
        if let Some(mut finish) = guard.0.take() {
            let rest = std::mem::take(&mut finish.meter.buffer);
            finish.meter.line(rest.trim_ascii_end());
            finish.completed = true;
            // Record first, so usage is visible when the client sees the end.
            finish.run().await;
            if !rest.is_empty() {
                let _ = out.send(Ok(Bytes::from(rest))).await;
            }
        }
    });
    response.header(header::CACHE_CONTROL, "no-store").body(Body::from_stream(stream)).map_err(Error::internal)
}

type Item = std::result::Result<Bytes, std::io::Error>;

/// Run a producer in its own task and return what it sends as a stream. The
/// producer stops at its next send after the client disconnects.
fn async_stream<F, Fut>(produce: F) -> impl futures_util::Stream<Item = Item>
where
    F: FnOnce(tokio::sync::mpsc::Sender<Item>) -> Fut,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let (sender, receiver) = tokio::sync::mpsc::channel::<Item>(16);
    let closed = sender.clone();
    let work = produce(sender);
    tokio::spawn(async move {
        tokio::select! {
            () = work => {}
            // Notice a disconnect also while the provider is silent.
            () = closed.closed() => {}
        }
    });
    futures_util::stream::unfold(receiver, |mut receiver| async move { receiver.recv().await.map(|item| (item, receiver)) })
}

async fn handle(app: App, api: Api, request: axum::extract::Request) -> Response {
    let (parts, body) = request.into_parts();
    let bytes = match axum::body::to_bytes(body, BODY_LIMIT).await {
        Ok(bytes) => bytes,
        Err(_) => return failure(api, Error::TooLarge),
    };
    relay(app, api, parts, bytes).await.unwrap_or_else(|error| failure(api, error))
}

async fn chat(State(app): State<App>, request: axum::extract::Request) -> Response {
    handle(app, Api::Chat, request).await
}
async fn responses(State(app): State<App>, request: axum::extract::Request) -> Response {
    handle(app, Api::Responses, request).await
}
async fn embeddings(State(app): State<App>, request: axum::extract::Request) -> Response {
    handle(app, Api::Embeddings, request).await
}
async fn messages(State(app): State<App>, request: axum::extract::Request) -> Response {
    handle(app, Api::Messages, request).await
}

/// Models this caller may use, in the shape both SDKs accept.
async fn models(State(app): State<App>, mut parts: Parts) -> Response {
    let list = async {
        let caller = authenticate(&app, &mut parts).await?;
        let mut tx = db::tenant(&app.pool, caller.org).await?;
        let policy = crate::policy::effective(&mut tx, caller.org, Target { user: Some(caller.user), device: caller.device, project: caller.project }).await?;
        let rows: Vec<Upstream> = sqlx::query_as(sqlx::AssertSqlSafe(format!("{MODEL} ORDER BY m.name"))).bind(caller.org).fetch_all(&mut *tx).await?;
        let project = caller.project.map(|id| id.to_string());
        let level = policy.classify(Subject { project_id: project.as_deref(), ..Default::default() });
        let ready = |target: &Upstream| Ready { body: json!({}), target: target.clone(), policy: policy.clone(), level, shape: Shape::default() };
        let items: Vec<Value> = rows
            .iter()
            .filter(|target| check(&app, Api::Chat, &ready(target), target).effect == Effect::Allow)
            .map(|target| json!({"id": target.name, "object": "model", "type": "model", "display_name": target.name, "owned_by": target.provider(), "api": target.api, "context_length": target.context_tokens, "max_output_tokens": target.max_output_tokens}))
            .collect();
        Ok::<_, Error>(json!({"object": "list", "data": items, "has_more": false}))
    };
    match list.await {
        Ok(value) => Json(value).into_response(),
        Err(error) => failure(Api::Chat, error),
    }
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/gateway/v1/models", get(models))
        .route("/gateway/v1/chat/completions", post(chat))
        .route("/gateway/v1/responses", post(responses))
        .route("/gateway/v1/embeddings", post(embeddings))
        .route("/gateway/v1/messages", post(messages))
        .layer(DefaultBodyLimit::disable())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meter(api: Api, streaming: bool) -> Meter {
        Meter { api, streaming, buffer: vec![], tokens: Tokens::default(), output_bytes: 0, tool_calls: 0 }
    }

    #[test]
    fn usage_is_read_from_every_format() {
        let mut chat = meter(Api::Chat, true);
        chat.line(br#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","function":{"name":"f"}}]}}],"usage":null}"#);
        chat.line(br#"data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":4},"completion_tokens_details":{"reasoning_tokens":2}}}"#);
        assert_eq!(chat.tokens, Tokens { input: Some(10), output: Some(5), cached: Some(4), reasoning: Some(2) });
        assert_eq!(chat.tool_calls, 1);

        let mut claude = meter(Api::Messages, true);
        claude.line(br#"data: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":100,"cache_creation_input_tokens":5,"output_tokens":1}}}"#);
        claude.line(br#"data: {"type":"content_block_start","content_block":{"type":"tool_use"}}"#);
        claude.line(br#"data: {"type":"message_delta","usage":{"output_tokens":50}}"#);
        assert_eq!(claude.tokens, Tokens { input: Some(115), output: Some(50), cached: Some(100), reasoning: None });
        assert_eq!(claude.tool_calls, 1);

        let mut responses = meter(Api::Responses, true);
        responses.line(br#"data: {"type":"response.completed","response":{"usage":{"input_tokens":7,"output_tokens":3,"output_tokens_details":{"reasoning_tokens":1}}}}"#);
        assert_eq!((responses.tokens.input, responses.tokens.output, responses.tokens.reasoning), (Some(7), Some(3), Some(1)));
        assert_eq!(meter(Api::Chat, true).line(b"data: [DONE]"), None);
    }

    #[test]
    fn attachments_are_counted_without_their_bytes() {
        let mut shape = Shape::default();
        measure(&json!({"messages": [{"content": [{"type": "image_url", "image_url": {"url": format!("data:image/png;base64,{}", "A".repeat(9000))}}, {"type": "text", "text": "hi"}, {"type": "input_file"}]}]}), &mut shape);
        assert_eq!((shape.images, shape.files), (1, 1));
        assert!(shape.text_bytes < 100);
        assert_eq!(output_limit(&json!({"max_tokens": 100, "n": 3})), Some(300));
    }
}
