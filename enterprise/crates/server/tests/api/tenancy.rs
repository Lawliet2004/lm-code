use crate::support::*;
use lmcode_enterprise_server::db;
use reqwest::Method;
use serde_json::json;
use uuid::Uuid;

#[tokio::test]
async fn another_organization_cannot_reach_anything() {
    let server = Server::start().await;
    let (acme, evil) = (server.organization("acme").await, server.organization("evil").await);
    let o = &acme.owner.who;
    let (member, _) = acme.device("dev", "developer").await;
    let team = acme.create("/v1/teams", json!({"name": "Core"})).await;
    let project = acme.create("/v1/projects", json!({"name": "Secret"})).await;
    let policy = acme.policy("Base", json!({}), everywhere()).await;
    let budget = acme.create("/v1/budgets", json!({"name": "All", "scope": "organization", "period": "monthly", "limitMicros": 1000})).await;
    let provider = acme.create("/v1/providers", json!({"name": "P", "api": "openai", "baseUrl": "http://127.0.0.1:9/v1", "credential": "synthetic"})).await;
    let model = acme.create("/v1/models", json!({"providerId": provider, "name": "m"})).await;
    let webhook = acme.create("/v1/webhooks", json!({"name": "W", "url": "http://127.0.0.1:9/hook"})).await;
    let source = acme.create("/v1/knowledge/sources", json!({"name": "Docs", "kind": "upload", "audience": ["organization"]})).await;
    let resource = acme.create("/v1/resources", json!({"kind": "prompt", "name": "R", "content": {"text": "x"}})).await;
    let share = acme.create("/v1/shares", json!({"title": "S", "audience": ["organization"], "payload": {"kind": "artifact", "name": "a", "mediaType": "text/plain", "text": "t"}})).await;
    let device: Uuid = server.get(o, "/v1/devices").await.1["items"][0]["id"].as_str().unwrap().parse().unwrap();

    let attacker = &evil.owner.who;
    let attempts = [
        (Method::GET, format!("/v1/teams/{team}/members"), None),
        (Method::PUT, format!("/v1/teams/{team}"), Some(json!({"name": "x"}))),
        (Method::DELETE, format!("/v1/teams/{team}"), None),
        (Method::PUT, format!("/v1/teams/{team}/members/{}", evil.owner.id), Some(json!({}))),
        (Method::PUT, format!("/v1/projects/{project}"), Some(json!({"name": "x"}))),
        (Method::GET, format!("/v1/projects/{project}/members"), None),
        (Method::GET, format!("/v1/projects/{project}/activity"), None),
        (Method::GET, format!("/v1/projects/{project}/runs"), None),
        (Method::GET, format!("/v1/policies/{policy}"), None),
        (Method::POST, format!("/v1/policies/{policy}/publish"), Some(json!({"version": 1}))),
        (Method::PUT, format!("/v1/policies/{policy}/assignments"), Some(json!([]))),
        (Method::DELETE, format!("/v1/budgets/{budget}"), None),
        (Method::DELETE, format!("/v1/providers/{provider}"), None),
        (Method::POST, format!("/v1/providers/{provider}/test"), None),
        (Method::DELETE, format!("/v1/models/{model}"), None),
        (Method::DELETE, format!("/v1/webhooks/{webhook}"), None),
        (Method::POST, format!("/v1/webhooks/{webhook}/test"), None),
        (Method::DELETE, format!("/v1/knowledge/sources/{source}"), None),
        (Method::GET, format!("/v1/resources/{resource}"), None),
        (Method::GET, format!("/v1/shares/{share}"), None),
        (Method::DELETE, format!("/v1/shares/{share}"), None),
        (Method::DELETE, format!("/v1/devices/{device}"), None),
        (Method::PUT, format!("/v1/members/{}", member.id), Some(json!({"active": false}))),
    ];
    for (method, path, body) in attempts {
        let (status, value) = server.send(attacker, method.clone(), &path, body).await;
        assert_eq!(status, 404, "{method} {path}: {value}");
    }
    // References inside a body are refused as well.
    for (path, body) in [
        ("/v1/models", json!({"providerId": provider, "name": "m"})),
        ("/v1/budgets", json!({"name": "b", "scope": "team", "scopeValue": team, "period": "daily", "limitMicros": 1})),
        ("/v1/shares", json!({"title": "S", "audience": [format!("user:{}", member.id)], "payload": {"kind": "artifact", "name": "a", "mediaType": "text/plain", "text": "t"}})),
    ] {
        let (status, _) = server.post(attacker, path, body).await;
        assert_eq!(status, 400, "{path}");
    }
    for path in ["/v1/teams", "/v1/projects", "/v1/policies", "/v1/budgets", "/v1/providers", "/v1/models", "/v1/webhooks", "/v1/knowledge/sources", "/v1/resources", "/v1/shares", "/v1/usage?group=user"] {
        let (status, value) = server.get(attacker, path).await;
        assert_eq!((status, value.as_array().map(Vec::len)), (200, Some(0)), "{path}");
    }
    assert_eq!(server.get(attacker, "/v1/members").await.1["total"], 1);
    assert_eq!(server.get(o, "/v1/teams").await.1.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn row_security_holds_when_a_query_forgets_its_filter() {
    let server = Server::start().await;
    let (acme, _evil) = (server.organization("acme").await, server.organization("evil").await);
    let pool = &server.app.pool;
    let mut tx = db::tenant(pool, acme.id).await.unwrap();
    let seen: Vec<Uuid> = sqlx::query_scalar("SELECT org_id FROM users").fetch_all(&mut *tx).await.unwrap();
    assert_eq!(seen, [acme.id]);
    assert_eq!(sqlx::query_scalar::<_, i64>("SELECT count(*) FROM organizations").fetch_one(&mut *tx).await.unwrap(), 1);
    // Writing a row for another tenant is refused.
    let foreign = sqlx::query("INSERT INTO teams (id, org_id, name) VALUES (gen_random_uuid(), $1, 'x')").bind(Uuid::new_v4()).execute(&mut *tx).await;
    assert!(foreign.unwrap_err().to_string().contains("row-level security"));
    drop(tx);
    // No tenant set, no rows. The setting must not survive in the pool.
    for _ in 0..20 {
        let mut plain = pool.begin().await.unwrap();
        assert_eq!(sqlx::query_scalar::<_, i64>("SELECT count(*) FROM users").fetch_one(&mut *plain).await.unwrap(), 0);
    }
    let unprotected: Vec<String> = sqlx::query_scalar(
        "SELECT c.relname::text FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND NOT (c.relrowsecurity AND c.relforcerowsecurity)",
    )
    .fetch_all(pool).await.unwrap();
    assert!(unprotected.is_empty(), "{unprotected:?}");
}

#[tokio::test]
async fn requests_need_a_session_and_come_from_the_console() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    assert_eq!(server.get(&Who::Nobody, "/v1/me").await.0, 401);
    assert_eq!(server.get(&Who::Bearer("lmca_wrong".into()), "/v1/me").await.0, 401);
    let Who::Cookie(cookie) = &acme.owner.who else { unreachable!() };
    // A form on another site can send the cookie but not the header.
    let forged = server.http.post(format!("{}/v1/teams", server.base)).header("cookie", cookie).json(&json!({"name": "x"})).send().await.unwrap();
    assert_eq!(forged.status(), 403);
    let foreign = server.request(&acme.owner.who, Method::POST, "/v1/teams").header("origin", "https://evil.test").json(&json!({"name": "x"})).send().await.unwrap();
    assert_eq!(foreign.status(), 403);
    // A cookie never works as a bearer token, and never at the gateway.
    assert_eq!(server.get(&Who::Bearer(cookie.split_once('=').unwrap().1.into()), "/v1/me").await.0, 401);
    assert_eq!(server.get(&acme.owner.who, "/gateway/v1/models").await.0, 401);
    let response = server.request(&acme.owner.who, Method::GET, "/v1/me").send().await.unwrap();
    for header in ["content-security-policy", "x-content-type-options", "x-frame-options", "x-request-id"] {
        assert!(response.headers().contains_key(header), "{header}");
    }
    assert_eq!(response.headers()["cache-control"], "no-store");
    // Internal details stay in the log.
    let (status, value) = server.post(&acme.owner.who, "/v1/teams", json!({"name": "a", "parentId": Uuid::new_v4()})).await;
    assert_eq!(status, 400);
    assert!(!value.to_string().contains("constraint") && !value.to_string().contains("SELECT"));
    assert_eq!(server.get(&Who::Nobody, "/healthz").await.0, 200);
    assert_eq!(server.get(&Who::Nobody, "/readyz").await.0, 200);
    assert_eq!(server.get(&Who::Nobody, "/metrics").await.0, 401);
    let (status, text) = server.get(&Who::Bearer("metrics-token-for-tests-01234567890".into()), "/metrics").await;
    assert!(status == 200 && text.as_str().unwrap().contains("lmcode_requests_total{method=\"GET\""));
}

#[tokio::test]
async fn migrations_run_twice_and_a_superuser_is_refused() {
    let server = Server::start().await;
    db::migrate(&server.app.pool).await.unwrap();
    assert!(db::is_current(&server.app.pool).await);
    assert!(db::check_role(&server.app.pool, false).await.is_ok());
    // The second role is only available where the operator provides it.
    if let Ok(url) = std::env::var("LMCODE_TEST_SUPERUSER_URL") {
        let pool = db::connect(&url, 1).await.unwrap();
        assert!(db::check_role(&pool, false).await.is_err());
        assert!(db::check_role(&pool, true).await.is_ok());
    }
    let status = server.http.post(format!("{}/v1/platform/organizations", server.base)).bearer_auth("wrong").json(&json!({"slug": "x1", "name": "X", "ownerEmail": "a@x1.test"})).send().await.unwrap().status();
    assert_eq!(status, 401);
    let (status, value) = server.post(&Who::Bearer("platform-token-for-tests-0123456789".into()), "/v1/platform/organizations", json!({"slug": "x1", "name": "X", "ownerEmail": "a@x1.test"})).await;
    assert_eq!(status, 201, "{value}");
    server.sign_in("x1", value["setupCode"].as_str().unwrap()).await;
}

#[tokio::test]
async fn a_master_key_change_keeps_every_stored_secret() {
    use lmcode_enterprise_server::{app::App, config::Config, master_key};
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    server.ok(&acme.owner.who, Method::POST, "/v1/providers", json!({"name": "Upstream", "api": "openai", "baseUrl": "https://upstream.example/v1", "credential": "synthetic-credential", "enabled": true})).await;
    server.ok(&acme.owner.who, Method::POST, "/v1/webhooks", json!({"name": "Events", "url": "https://events.example/hook", "format": "json", "categories": [], "enabled": true})).await;

    // A new encrypted column has to join the list, or a key change loses it.
    let mut stored: Vec<String> = sqlx::query_scalar("SELECT table_name || '.' || column_name FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'bytea' AND column_name <> 'pkce_verifier' AND table_name <> '_sqlx_migrations'").fetch_all(&server.app.pool).await.unwrap();
    let mut listed: Vec<String> = master_key::SEALED.iter().map(|(table, column, _)| format!("{table}.{column}")).collect();
    stored.sort();
    listed.sort();
    assert_eq!(stored, listed);

    let with_keys = |master_key: Vec<u8>, previous_master_key: Option<Vec<u8>>| App::new(Config { master_key, previous_master_key, ..server.app.config.clone() }, server.app.pool.clone()).unwrap();
    let (old, new) = (vec![7; 32], vec![8; 32]);
    assert!(master_key::check(&server.app).await.is_ok());
    assert!(master_key::check(&with_keys(new.clone(), None)).await.is_err(), "a server with the wrong key must not start");
    let changing = with_keys(new.clone(), Some(old));
    master_key::check(&changing).await.unwrap();
    assert_eq!(master_key::reencrypt(&changing).await.unwrap(), 3);
    assert_eq!(master_key::reencrypt(&changing).await.unwrap(), 0);

    let finished = with_keys(new, None);
    master_key::check(&finished).await.unwrap();
    let mut tx = db::tenant(&finished.pool, acme.id).await.unwrap();
    let sealed: Vec<u8> = sqlx::query_scalar("SELECT credential FROM providers").fetch_one(&mut *tx).await.unwrap();
    assert_eq!(finished.sealer.open(acme.id, "provider", &sealed).unwrap(), b"synthetic-credential");
}
