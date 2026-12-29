use axum::body::Bytes;
use axum::extract::Request;
use axum::response::{IntoResponse, Response};
use lmcode_enterprise_server::app::{router, App};
use lmcode_enterprise_server::config::{Config, Outbound};
use lmcode_enterprise_server::{db, organization};
use reqwest::Method;
use serde_json::{json, Value};
use sqlx::{Connection, PgConnection};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

pub struct Server {
    pub app: App,
    pub base: String,
    pub http: reqwest::Client,
    database: String,
}

#[derive(Clone)]
pub enum Who {
    /// A browser session.
    Cookie(String),
    /// A device or an API key.
    Bearer(String),
    Nobody,
}

pub fn database_url() -> String {
    std::env::var("LMCODE_TEST_DATABASE_URL").expect("set LMCODE_TEST_DATABASE_URL, for example postgres://lmcode_test:…@127.0.0.1:55432/postgres")
}

pub fn with_database(name: &str) -> String {
    let mut url: url::Url = database_url().parse().unwrap();
    url.set_path(name);
    url.to_string()
}

/// A migrated database to copy, so each test starts in milliseconds.
async fn template() -> &'static str {
    static READY: tokio::sync::OnceCell<String> = tokio::sync::OnceCell::const_new();
    READY
        .get_or_init(|| async {
            let version: String = db::MIGRATOR.iter().map(|m| lmcode_enterprise_server::crypto::hash(&format!("{:?}", m.checksum))[..4].to_string()).collect();
            let name = format!("lmcode_template_{version}");
            let mut admin = PgConnection::connect(&database_url()).await.expect("test database");
            // Test processes can start together.
            sqlx::query("SELECT pg_advisory_lock(7203)").execute(&mut admin).await.unwrap();
            let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)").bind(&name).fetch_one(&mut admin).await.unwrap();
            if !exists {
                let building = format!("{name}_new");
                sqlx::query(sqlx::AssertSqlSafe(format!("DROP DATABASE IF EXISTS {building}"))).execute(&mut admin).await.unwrap();
                sqlx::query(sqlx::AssertSqlSafe(format!("CREATE DATABASE {building}"))).execute(&mut admin).await.unwrap();
                let pool = db::connect(&with_database(&building), 1).await.unwrap();
                db::migrate(&pool).await.unwrap();
                pool.close().await;
                sqlx::query(sqlx::AssertSqlSafe(format!("ALTER DATABASE {building} RENAME TO {name}"))).execute(&mut admin).await.unwrap();
            }
            sqlx::query("SELECT pg_advisory_unlock(7203)").execute(&mut admin).await.unwrap();
            name
        })
        .await
}

impl Server {
    pub async fn start() -> Self {
        let template = template().await;
        let database = format!("lmcode_test_{}", Uuid::new_v4().simple());
        let mut admin = PgConnection::connect(&database_url()).await.unwrap();
        // Copying fails while another copy of the template is running.
        let mut tries = 0;
        while let Err(error) = sqlx::query(sqlx::AssertSqlSafe(format!("CREATE DATABASE {database} TEMPLATE {template}"))).execute(&mut admin).await {
            tries += 1;
            assert!(tries < 200, "{error}");
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let config = Config {
            listen: listener.local_addr().unwrap(),
            database_url: with_database(&database),
            database_connections: 12,
            public_url: base.parse().unwrap(),
            master_key: vec![7; 32],
            previous_master_key: None,
            platform_token: Some("platform-token-for-tests-0123456789".into()),
            metrics_token: Some("metrics-token-for-tests-01234567890".into()),
            console_dir: None,
            data_dir: std::env::temp_dir(),
            outbound: Outbound::Public,
            internal_hosts: vec!["127.0.0.1".into()],
            trust_proxy: false,
            allow_privileged_database_role: false,
            run_jobs: false,
        };
        let pool = db::connect(&config.database_url, config.database_connections).await.unwrap();
        db::check_role(&pool, false).await.expect("the test role must not be a superuser");
        let app = App::new(config, pool).unwrap();
        let service = router(app.clone()).into_make_service_with_connect_info::<std::net::SocketAddr>();
        tokio::spawn(async move { axum::serve(listener, service).await.unwrap() });
        let http = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).no_proxy().build().unwrap();
        Self { app, base, http, database }
    }

    /// A new organization with a signed-in owner.
    pub async fn organization(&self, slug: &str) -> Org<'_> {
        let (id, code) = organization::create(&self.app, slug, &slug.to_uppercase(), &format!("owner@{slug}.test")).await.unwrap();
        let owner = self.sign_in(slug, &code).await;
        let user = self.get(&owner, "/v1/me").await.1["user"]["id"].as_str().unwrap().parse().unwrap();
        Org { server: self, slug: slug.into(), id, owner: Person { who: owner, id: user } }
    }

    pub async fn sign_in(&self, slug: &str, code: &str) -> Who {
        let response = self.http.post(format!("{}/v1/auth/code", self.base)).header("x-lmcode-request", "1").json(&json!({"organization": slug, "code": code})).send().await.unwrap();
        assert_eq!(response.status(), 200, "{}", response.text().await.unwrap());
        let cookie = response.headers()["set-cookie"].to_str().unwrap().to_string();
        assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"));
        Who::Cookie(cookie.split(';').next().unwrap().to_string())
    }

    pub fn request(&self, who: &Who, method: Method, path: &str) -> reqwest::RequestBuilder {
        let request = self.http.request(method, format!("{}{path}", self.base));
        match who {
            Who::Cookie(cookie) => request.header("cookie", cookie).header("x-lmcode-request", "1"),
            Who::Bearer(token) => request.bearer_auth(token),
            Who::Nobody => request,
        }
    }

    pub async fn send(&self, who: &Who, method: Method, path: &str, body: Option<Value>) -> (u16, Value) {
        let mut request = self.request(who, method, path);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        let text = response.text().await.unwrap();
        (status, serde_json::from_str(&text).unwrap_or(Value::String(text)))
    }
    pub async fn get(&self, who: &Who, path: &str) -> (u16, Value) {
        self.send(who, Method::GET, path, None).await
    }
    pub async fn post(&self, who: &Who, path: &str, body: Value) -> (u16, Value) {
        self.send(who, Method::POST, path, Some(body)).await
    }
    pub async fn put(&self, who: &Who, path: &str, body: Value) -> (u16, Value) {
        self.send(who, Method::PUT, path, Some(body)).await
    }
    pub async fn delete(&self, who: &Who, path: &str) -> (u16, Value) {
        self.send(who, Method::DELETE, path, None).await
    }
    /// A request that has to succeed.
    pub async fn ok(&self, who: &Who, method: Method, path: &str, body: Value) -> Value {
        let (status, value) = self.send(who, method.clone(), path, (!body.is_null()).then_some(body)).await;
        assert!((200..300).contains(&status), "{method} {path}: {status} {value}");
        value
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        // Runs on its own thread, because a test runtime cannot block here.
        let database = std::mem::take(&mut self.database);
        std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
                if let Ok(mut admin) = PgConnection::connect(&database_url()).await {
                    sqlx::query(sqlx::AssertSqlSafe(format!("DROP DATABASE IF EXISTS {database} WITH (FORCE)"))).execute(&mut admin).await.ok();
                }
            });
        })
        .join()
        .ok();
    }
}

#[derive(Clone)]
pub struct Person {
    pub who: Who,
    pub id: Uuid,
}

pub struct Org<'a> {
    pub server: &'a Server,
    pub slug: String,
    pub id: Uuid,
    pub owner: Person,
}

pub struct Device {
    pub who: Who,
    pub id: Uuid,
    pub refresh: String,
    pub key: lmcode_enterprise_core::bundle::TrustedKey,
}

pub fn device_info() -> Value {
    json!({"name": "Test laptop", "platform": "linux", "appVersion": "1.0.0"})
}

impl Org<'_> {
    pub async fn invite(&self, name: &str, role: &str) -> (Uuid, String) {
        let value = self.server.ok(&self.owner.who, Method::POST, "/v1/members", json!({"email": format!("{name}@{}.test", self.slug), "role": role})).await;
        (value["id"].as_str().unwrap().parse().unwrap(), value["inviteCode"].as_str().unwrap().to_string())
    }
    pub async fn person(&self, name: &str, role: &str) -> Person {
        let (id, code) = self.invite(name, role).await;
        Person { who: self.server.sign_in(&self.slug, &code).await, id }
    }
    pub async fn device(&self, name: &str, role: &str) -> (Person, Device) {
        let (id, code) = self.invite(name, role).await;
        let (status, value) = self.server.post(&Who::Nobody, "/v1/auth/token", json!({"grantType": "setup_code", "organization": self.slug, "code": code, "device": device_info()})).await;
        assert_eq!(status, 200, "{value}");
        let who = Who::Bearer(value["tokens"]["accessToken"].as_str().unwrap().into());
        let device = Device { who: who.clone(), id: value["deviceId"].as_str().unwrap().parse().unwrap(), refresh: value["tokens"]["refreshToken"].as_str().unwrap().into(), key: serde_json::from_value(value["policyKeys"][0].clone()).unwrap() };
        (Person { who, id }, device)
    }
    /// Create and publish a policy, then assign it.
    pub async fn policy(&self, name: &str, document: Value, assignments: Value) -> Uuid {
        let id = self.server.ok(&self.owner.who, Method::POST, "/v1/policies", json!({"name": name, "document": document})).await["id"].as_str().unwrap().to_string();
        self.server.ok(&self.owner.who, Method::POST, &format!("/v1/policies/{id}/publish"), json!({"version": 1})).await;
        self.server.ok(&self.owner.who, Method::PUT, &format!("/v1/policies/{id}/assignments"), assignments).await;
        id.parse().unwrap()
    }
    pub async fn create(&self, path: &str, body: Value) -> Uuid {
        self.server.ok(&self.owner.who, Method::POST, path, body).await["id"].as_str().unwrap().parse().unwrap()
    }
    pub async fn count(&self, sql: &'static str) -> i64 {
        let mut tx = db::tenant(&self.server.app.pool, self.id).await.unwrap();
        sqlx::query_scalar(sql).bind(self.id).fetch_one(&mut *tx).await.unwrap()
    }
}

pub fn everywhere() -> Value {
    json!([{"scope": "organization"}])
}

// --- A server that stands in for outside systems ---------------------------

#[derive(Clone, Debug)]
pub struct Received {
    pub method: String,
    pub path: String,
    pub headers: axum::http::HeaderMap,
    pub body: Bytes,
}

impl Received {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or_default()
    }
    pub fn header(&self, name: &str) -> &str {
        self.headers.get(name).and_then(|value| value.to_str().ok()).unwrap_or("")
    }
}

pub struct Fake {
    pub url: String,
    pub requests: Arc<Mutex<Vec<Received>>>,
}

type Reply = Pin<Box<dyn Future<Output = Response> + Send>>;

impl Fake {
    pub async fn start<F, Fut>(handler: F) -> Self
    where
        F: Fn(Received) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Response> + Send + 'static,
    {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let requests: Arc<Mutex<Vec<Received>>> = Default::default();
        let (log, handler) = (requests.clone(), Arc::new(handler));
        let app = axum::Router::new().fallback(move |request: Request| {
            let (log, handler) = (log.clone(), handler.clone());
            let reply: Reply = Box::pin(async move {
                let (parts, body) = request.into_parts();
                let received = Received { method: parts.method.to_string(), path: parts.uri.to_string(), headers: parts.headers, body: axum::body::to_bytes(body, 1 << 28).await.unwrap_or_default() };
                log.lock().unwrap().push(received.clone());
                handler(received).await
            });
            reply
        });
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self { url, requests }
    }
    pub fn seen(&self) -> Vec<Received> {
        self.requests.lock().unwrap().clone()
    }
}

pub fn reply(status: u16, body: Value) -> Response {
    (axum::http::StatusCode::from_u16(status).unwrap(), axum::Json(body)).into_response()
}
