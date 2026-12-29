//! Application state, request handling shared by every route, and the router.

use crate::config::Config;
use crate::crypto::Sealer;
use crate::error::{Error, Result};
use axum::extract::{FromRequest, FromRequestParts, Request, State};
use axum::http::{header, request::Parts, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::de::DeserializeOwned;
use serde_json::json;
use sqlx::PgPool;
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub struct Inner {
    pub config: Config,
    pub pool: PgPool,
    pub sealer: Sealer,
    pub http: crate::http::Client,
    pub limits: Limits,
    pub metrics: Metrics,
}

#[derive(Clone)]
pub struct App(Arc<Inner>);

impl std::ops::Deref for App {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

impl App {
    pub fn new(config: Config, pool: PgPool) -> Result<Self> {
        Ok(Self(Arc::new(Inner {
            sealer: Sealer::new(&config.master_key, config.previous_master_key.as_deref())?,
            http: crate::http::Client::new(&config)?,
            limits: Limits::default(),
            metrics: Metrics::default(),
            config,
            pool,
        })))
    }

    /// The browser origin of the public URL.
    pub fn origin(&self) -> String {
        self.config.public_url.origin().ascii_serialization()
    }

    pub fn url(&self, path: &str) -> String {
        format!("{}{path}", self.config.public_url.as_str().trim_end_matches('/'))
    }

    pub fn secure_cookies(&self) -> bool {
        self.config.public_url.scheme() == "https"
    }
}

/// Fixed-window limits kept in memory. With several server processes each one
/// counts on its own, so the effective limit is multiplied by their number.
#[derive(Default)]
pub struct Limits(Mutex<HashMap<String, (Instant, u32)>>);

impl Limits {
    pub fn check(&self, key: &str, limit: u32, seconds: u64) -> Result<()> {
        let window = Duration::from_secs(seconds);
        let now = Instant::now();
        let mut map = self.0.lock().map_err(|_| Error::internal("rate limiter lock"))?;
        if map.len() > 50_000 {
            map.retain(|_, (start, _)| now.duration_since(*start) < Duration::from_secs(3600));
        }
        let entry = map.entry(key.to_string()).or_insert((now, 0));
        if now.duration_since(entry.0) >= window {
            *entry = (now, 0);
        }
        entry.1 += 1;
        if entry.1 > limit {
            return Err(Error::RateLimited { retry_after: (window - now.duration_since(entry.0)).as_secs().max(1) });
        }
        Ok(())
    }
}

/// Counters in the Prometheus text format.
#[derive(Default)]
pub struct Metrics {
    counters: Mutex<BTreeMap<String, u64>>,
    in_flight: AtomicU64,
    duration_ms: AtomicU64,
}

impl Metrics {
    pub fn add(&self, name: &str, value: u64) {
        if let Ok(mut counters) = self.counters.lock() {
            *counters.entry(name.to_string()).or_insert(0) += value;
        }
    }

    fn render(&self, pool: &PgPool) -> String {
        let mut out = String::new();
        if let Ok(counters) = self.counters.lock() {
            let mut previous = "";
            for (name, value) in counters.iter() {
                let base = name.split('{').next().unwrap_or(name);
                if base != previous {
                    out.push_str(&format!("# TYPE lmcode_{base}_total counter\n"));
                    previous = base;
                }
                let labels = &name[base.len()..];
                out.push_str(&format!("lmcode_{base}_total{labels} {value}\n"));
            }
        }
        for (name, value) in [
            ("requests_in_flight", self.in_flight.load(Ordering::Relaxed)),
            ("request_duration_milliseconds_sum", self.duration_ms.load(Ordering::Relaxed)),
            ("database_connections", u64::from(pool.size())),
            ("database_connections_idle", pool.num_idle() as u64),
        ] {
            out.push_str(&format!("# TYPE lmcode_{name} gauge\nlmcode_{name} {value}\n"));
        }
        out
    }
}

/// JSON body whose errors use the same shape as every other error.
pub struct Body<T>(pub T);
impl<T: DeserializeOwned> FromRequest<App> for Body<T> {
    type Rejection = Error;
    async fn from_request(request: Request, app: &App) -> Result<Self> {
        match Json::<T>::from_request(request, app).await {
            Ok(Json(value)) => Ok(Self(value)),
            Err(rejection) if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE => Err(Error::TooLarge),
            Err(rejection) => Err(Error::BadRequest(rejection.body_text())),
        }
    }
}

pub struct Q<T>(pub T);
impl<T: DeserializeOwned> FromRequestParts<App> for Q<T> {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self> {
        axum::extract::Query::<T>::from_request_parts(parts, app).await.map(|query| Self(query.0)).map_err(|rejection| Error::BadRequest(rejection.body_text()))
    }
}

pub struct Path<T>(pub T);
impl<T: DeserializeOwned + Send> FromRequestParts<App> for Path<T> {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self> {
        axum::extract::Path::<T>::from_request_parts(parts, app).await.map(|path| Self(path.0)).map_err(|_| Error::NotFound)
    }
}

/// The address used for rate limits on endpoints without a session.
pub struct ClientAddress(pub String);
impl FromRequestParts<App> for ClientAddress {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self> {
        let forwarded = app
            .config
            .trust_proxy
            .then(|| parts.headers.get("x-forwarded-for")?.to_str().ok()?.rsplit(',').next().map(|last| last.trim().to_string()))
            .flatten();
        let direct = parts.extensions.get::<axum::extract::ConnectInfo<std::net::SocketAddr>>().map(|info| info.0.ip().to_string());
        Ok(Self(forwarded.or(direct).unwrap_or_else(|| "unknown".into())))
    }
}

/// Short text a person typed as a name or title.
pub fn name(value: &str, limit: usize) -> Result<String> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > limit || value.chars().any(char::is_control) {
        return Err(Error::bad(format!("Enter a name with 1 to {limit} characters.")));
    }
    Ok(value.to_string())
}

/// The correlation ID of the current request.
#[derive(Clone, Debug)]
pub struct RequestId(pub String);

async fn observe(State(app): State<App>, mut request: Request, next: Next) -> Response {
    let supplied = request.headers().get("x-request-id").and_then(|value| value.to_str().ok()).filter(|id| (8..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    let id = supplied.map_or_else(|| uuid::Uuid::new_v4().to_string(), str::to_string);
    request.extensions_mut().insert(RequestId(id.clone()));
    let method = request.method().clone();
    let route = request.extensions().get::<axum::extract::MatchedPath>().map_or("unmatched", |path| path.as_str()).to_string();
    let started = Instant::now();
    app.metrics.in_flight.fetch_add(1, Ordering::Relaxed);
    let mut response = next.run(request).await;
    app.metrics.in_flight.fetch_sub(1, Ordering::Relaxed);
    let elapsed = started.elapsed().as_millis() as u64;
    app.metrics.duration_ms.fetch_add(elapsed, Ordering::Relaxed);
    let status = response.status().as_u16();
    app.metrics.add(&format!("requests{{method=\"{method}\",route=\"{route}\",status=\"{status}\"}}"), 1);
    // The route template is logged, not the URL: queries can carry codes.
    if !matches!(route.as_str(), "/healthz" | "/readyz" | "/metrics") {
        tracing::info!(request_id = id, %method, route, status, elapsed_ms = elapsed, "request");
    }
    if let Ok(value) = HeaderValue::from_str(&id) {
        response.headers_mut().insert("x-request-id", value);
    }
    response
}

async fn security_headers(State(app): State<App>, request: Request, next: Next) -> Response {
    let api = request.uri().path().starts_with("/v1") || request.uri().path().starts_with("/scim") || request.uri().path().starts_with("/gateway");
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    let mut set = |name: HeaderName, value: &'static str| {
        headers.entry(name).or_insert(HeaderValue::from_static(value));
    };
    set(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    set(header::X_FRAME_OPTIONS, "DENY");
    set(header::REFERRER_POLICY, "no-referrer");
    set(HeaderName::from_static("permissions-policy"), "camera=(), microphone=(), geolocation=()");
    set(
        header::CONTENT_SECURITY_POLICY,
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' http://127.0.0.1:*",
    );
    if api {
        set(header::CACHE_CONTROL, "no-store");
    }
    if app.secure_cookies() {
        set(header::STRICT_TRANSPORT_SECURITY, "max-age=31536000; includeSubDomains");
    }
    response
}

async fn ready(State(app): State<App>) -> Response {
    if crate::db::is_current(&app.pool).await {
        Json(json!({"status": "ready"})).into_response()
    } else {
        (StatusCode::SERVICE_UNAVAILABLE, Json(json!({"status": "unavailable", "reason": "The database is unreachable or not migrated."}))).into_response()
    }
}

async fn metrics(State(app): State<App>, parts: Parts) -> Result<Response> {
    let expected = app.config.metrics_token.as_deref().ok_or(Error::NotFound)?;
    if !crate::principal::bearer(&parts).is_some_and(|token| crate::crypto::same(token, expected)) {
        return Err(Error::Unauthorized("A metrics token is required.".into()));
    }
    Ok(([(header::CONTENT_TYPE, "text/plain; version=0.0.4")], app.metrics.render(&app.pool)).into_response())
}

/// What this server supports, for clients that adapt to older servers.
async fn capabilities() -> Json<serde_json::Value> {
    Json(json!({
        "product": "lmcode-enterprise",
        "version": env!("CARGO_PKG_VERSION"),
        "api": ["v1"],
        "policySchema": lmcode_enterprise_core::policy::POLICY_SCHEMA,
        "bundleSchema": lmcode_enterprise_core::bundle::BUNDLE_SCHEMA,
        "features": ["policies", "audit", "budgets", "approvals", "knowledge", "resources", "sharing", "gateway", "scim"],
    }))
}

const JSON_LIMIT: usize = 4 * 1024 * 1024;

pub fn router(app: App) -> Router {
    let api = Router::new()
        .merge(crate::auth::routes())
        .merge(crate::organization::routes())
        .merge(crate::members::routes())
        .merge(crate::policy::routes())
        .merge(crate::audit::routes())
        .merge(crate::incidents::routes())
        .merge(crate::overview::routes())
        .merge(crate::integrations::routes())
        .merge(crate::providers::routes())
        .merge(crate::usage::routes())
        .merge(crate::budgets::routes())
        .merge(crate::resources::routes())
        .merge(crate::collaboration::routes())
        .merge(crate::privacy::routes())
        .merge(crate::scim::routes())
        .route("/v1/capabilities", get(capabilities))
        .layer(axum::extract::DefaultBodyLimit::max(JSON_LIMIT));
    // These set their own, larger limits.
    let large = Router::new().merge(crate::knowledge::routes()).merge(crate::gateway::routes());
    let mut router = Router::new()
        .merge(api)
        .merge(large)
        .route("/healthz", get(|| async { Json(json!({"status": "ok"})) }))
        .route("/readyz", get(ready))
        .route("/metrics", get(metrics));
    if let Some(dir) = &app.config.console_dir {
        // The console routes in the browser, so unknown paths get its page.
        let index = tower_http::services::ServeFile::new(dir.join("index.html"));
        let files = tower_http::services::ServeDir::new(dir).append_index_html_on_directories(true).fallback(index);
        router = router.fallback_service(files);
    } else {
        router = router.fallback(|method: Method| async move {
            if method == Method::GET { (StatusCode::NOT_FOUND, "The administration console is not installed on this server.").into_response() } else { Error::NotFound.into_response() }
        });
    }
    router
        .layer(middleware::from_fn_with_state(app.clone(), security_headers))
        .layer(middleware::from_fn_with_state(app.clone(), observe))
        .layer(tower_http::catch_panic::CatchPanicLayer::custom(|_: Box<dyn std::any::Any + Send>| Error::internal("a handler panicked").into_response()))
        .with_state(app)
}
