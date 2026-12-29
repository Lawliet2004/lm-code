use crate::support::*;
use lmcode_enterprise_server::{budgets, db};
use reqwest::Method;
use serde_json::{json, Value};

fn report(id: &str, input: Value, output: Value, basis: &str) -> Value {
    json!({"requestId": id, "occurredAt": chrono::Utc::now(), "path": "chat", "provider": "api:openai", "model": "m", "tokens": {"input": input, "output": output}, "tokenBasis": basis, "latencyMs": 100})
}
fn hold(id: &str) -> Value {
    // 100 input tokens and no output cost 100 micros at the test price.
    json!({"requestId": id, "provider": "api:openai", "model": "m", "inputTokens": 100, "maxOutputTokens": 0})
}

async fn priced(acme: &Org<'_>) {
    acme.server.ok(&acme.owner.who, Method::POST, "/v1/prices", json!({"provider": "api:openai", "model": "m", "inputMicros": 1_000_000, "outputMicros": 1_000_000})).await;
}
async fn current(acme: &Org<'_>) -> (i64, i64) {
    let value = acme.server.get(&acme.owner.who, "/v1/budgets").await.1[0]["current"].clone();
    (value["spentMicros"].as_i64().unwrap(), value["reservedMicros"].as_i64().unwrap())
}

#[tokio::test]
async fn parallel_requests_cannot_pass_a_hard_limit() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    priced(&acme).await;
    acme.create("/v1/budgets", json!({"name": "A", "scope": "organization", "period": "monthly", "limitMicros": 1000, "hard": true})).await;
    acme.create("/v1/budgets", json!({"name": "B", "scope": "provider", "scopeValue": "api:openai", "period": "daily", "limitMicros": 5000, "hard": true})).await;
    let (_, one) = acme.device("one", "developer").await;
    let (_, two) = acme.device("two", "developer").await;
    let jobs = (0..40).map(|n| {
        let (server, who) = (&server, if n % 2 == 0 { &one.who } else { &two.who });
        async move { server.post(who, "/v1/spending/reserve", hold(&format!("r{n}"))).await.0 }
    });
    let answers = futures_util::future::join_all(jobs).await;
    assert_eq!(answers.iter().filter(|status| **status == 200).count(), 10, "{answers:?}");
    assert!(answers.iter().all(|status| matches!(status, 200 | 402)), "{answers:?}");
    assert_eq!(current(&acme).await, (0, 1000));
}

#[tokio::test]
async fn usage_is_charged_once() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    priced(&acme).await;
    acme.create("/v1/budgets", json!({"name": "A", "scope": "organization", "period": "monthly", "limitMicros": 1000, "hard": true})).await;
    let (_, device) = acme.device("dev", "developer").await;
    let send = async |body: Value| server.ok(&device.who, Method::POST, "/v1/usage/report", json!([body])).await;
    server.ok(&device.who, Method::POST, "/v1/spending/reserve", hold("a")).await;
    // The same reservation twice does not hold twice.
    assert_ne!(server.post(&device.who, "/v1/spending/reserve", hold("a")).await.0, 200);
    assert_eq!(current(&acme).await, (0, 100));
    send(report("a", json!(60), json!(10), "reported")).await;
    send(report("a", json!(60), json!(10), "reported")).await;
    assert_eq!(current(&acme).await, (70, 0));
    // Nothing measured: the reserved amount is charged.
    server.ok(&device.who, Method::POST, "/v1/spending/reserve", hold("b")).await;
    send(report("b", Value::Null, Value::Null, "reported")).await;
    assert_eq!(current(&acme).await, (170, 0));
    // Never sent: the hold goes back.
    server.ok(&device.who, Method::POST, "/v1/spending/reserve", hold("c")).await;
    server.ok(&device.who, Method::POST, "/v1/spending/release", json!({"requestId": "c"})).await;
    assert_eq!(current(&acme).await, (170, 0));
    // Never reported back: charged when it expires.
    server.ok(&device.who, Method::POST, "/v1/spending/reserve", hold("d")).await;
    let mut tx = db::system(&server.app.pool).await.unwrap();
    sqlx::query("UPDATE budget_reservations SET expires_at = now() - interval '1 minute' WHERE status = 'held'").execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(budgets::expire(&server.app).await.unwrap(), 1);
    assert_eq!(current(&acme).await, (270, 0));

    // Numbers a client does not have are shown as missing, never as zero.
    send(json!({"requestId": "e", "occurredAt": chrono::Utc::now(), "path": "agent", "provider": "agent:claude", "tokenBasis": "unavailable"})).await;
    let by_provider = server.get(&acme.owner.who, "/v1/usage?group=provider").await.1;
    let agent = by_provider.as_array().unwrap().iter().find(|row| row["key"] == "agent:claude").unwrap();
    assert_eq!((&agent["inputTokens"], &agent["pricedMicros"], &agent["unmeasured"]), (&Value::Null, &Value::Null, &json!(1)));
    // A new price does not rewrite the past.
    server.ok(&acme.owner.who, Method::POST, "/v1/prices", json!({"provider": "api:openai", "model": "m", "inputMicros": 9_000_000, "outputMicros": 9_000_000})).await;
    let model = server.get(&acme.owner.who, "/v1/usage?group=model&provider=api:openai").await.1;
    assert_eq!(model[0]["pricedMicros"], 70);
    // People see their own usage only.
    let (_, other) = acme.device("other", "developer").await;
    assert_eq!(server.get(&other.who, "/v1/usage").await.1, json!([]));
    assert_eq!(server.get(&device.who, "/v1/usage").await.1[0]["requests"], 3);
}

#[tokio::test]
async fn limits_warn_notify_and_can_be_raised() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    priced(&acme).await;
    let budget = acme.create("/v1/budgets", json!({"name": "Soft", "scope": "organization", "period": "monthly", "limitMicros": 100, "thresholds": [50, 100]})).await;
    let (_, device) = acme.device("dev", "developer").await;
    server.ok(&device.who, Method::POST, "/v1/usage/report", json!([report("a", json!(60), json!(0), "reported")])).await;
    let warned = server.ok(&device.who, Method::POST, "/v1/spending/reserve", hold("b")).await;
    assert_eq!(warned["warnings"], json!(["Soft"]));
    let notes = server.get(o, "/v1/notifications").await.1.to_string();
    assert!(notes.contains("reached 50%"), "{notes}");
    server.ok(o, Method::PUT, &format!("/v1/budgets/{budget}"), json!({"name": "Hard", "scope": "organization", "period": "monthly", "limitMicros": 100, "hard": true})).await;
    assert_eq!(server.post(&device.who, "/v1/spending/reserve", hold("c")).await.0, 402);
    // Agents without measurable cost are refused by a hard limit too.
    assert_eq!(server.post(&device.who, "/v1/spending/reserve", json!({"requestId": "x", "provider": "agent:claude"})).await.0, 402);
    let request = server.ok(&device.who, Method::POST, "/v1/approvals", json!({"kind": "budget", "budgetId": budget, "extraMicros": 1000, "reason": "Release week"})).await["id"].as_str().unwrap().to_string();
    assert_eq!(server.put(&device.who, &format!("/v1/approvals/{request}"), json!({"approve": true})).await.0, 403);
    let billing = acme.person("billing", "billingAdministrator").await;
    server.ok(&billing.who, Method::PUT, &format!("/v1/approvals/{request}"), json!({"approve": true})).await;
    assert_eq!(server.post(&device.who, "/v1/spending/reserve", hold("c")).await.0, 200);
    // Nobody approves their own request.
    let own = server.ok(&billing.who, Method::POST, "/v1/approvals", json!({"kind": "budget", "budgetId": budget, "extraMicros": 1000})).await["id"].as_str().unwrap().to_string();
    assert_eq!(server.put(&billing.who, &format!("/v1/approvals/{own}"), json!({"approve": true})).await.0, 403);
}

#[tokio::test]
async fn a_content_approval_covers_one_resend_by_one_person() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let (_, device) = acme.device("dev", "developer").await;
    let (_, other) = acme.device("other", "developer").await;
    let print = "ab".repeat(32);
    let path = format!("/v1/approvals/redeem/{print}");
    let redeem = async |who: &Who| server.ok(who, Method::POST, &path, json!({})).await["approved"].as_bool().unwrap();
    let id = server.ok(&device.who, Method::POST, "/v1/approvals", json!({"kind": "dlp", "fingerprint": print, "summary": "1 AWS key"})).await["id"].as_str().unwrap().to_string();
    assert!(!redeem(&device.who).await);
    let security = acme.person("sec", "securityAdministrator").await;
    server.ok(&security.who, Method::PUT, &format!("/v1/approvals/{id}"), json!({"approve": true})).await;
    assert!(!redeem(&other.who).await);
    assert!(redeem(&device.who).await);
    assert!(!redeem(&device.who).await);
}

#[tokio::test]
async fn the_overview_counts_real_data() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let empty = server.get(&acme.owner.who, "/v1/overview").await;
    assert_eq!(empty.0, 200, "{}", empty.1);
    priced(&acme).await;
    let (_, device) = acme.device("dev", "developer").await;
    server.ok(&device.who, Method::POST, "/v1/usage/report", json!([report("a", json!(60), json!(10), "reported")])).await;
    let filled = server.get(&acme.owner.who, "/v1/overview").await.1;
    assert_ne!(empty.1, filled);
    assert!(filled.to_string().contains("70"), "{filled}");
    let member = acme.person("plain", "member").await;
    let limited = server.get(&member.who, "/v1/overview").await;
    assert!(limited.0 == 403 || !limited.1.to_string().contains("\"spentMicros\":70"), "{}", limited.1);
}

#[tokio::test]
async fn members_see_only_how_full_their_own_budgets_are() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    priced(&acme).await;
    let (_, device) = acme.device("dev", "developer").await;
    let other = acme.create("/v1/teams", json!({"name": "Other"})).await;
    acme.create("/v1/budgets", json!({"name": "All", "scope": "organization", "period": "monthly", "limitMicros": 1000, "hard": true})).await;
    acme.create("/v1/budgets", json!({"name": "Hidden", "scope": "team", "scopeValue": other, "period": "monthly", "limitMicros": 1000})).await;
    server.ok(&device.who, Method::POST, "/v1/spending/reserve", hold("a")).await;
    assert_eq!(server.get(&device.who, "/v1/budgets").await.0, 403);
    let (status, mine) = server.get(&device.who, "/v1/budgets/mine").await;
    assert_eq!((status, mine.as_array().unwrap().len()), (200, 1), "{mine}");
    assert_eq!((&mine[0]["name"], &mine[0]["percent"]), (&json!("All"), &json!(10)));
    assert!(mine[0].get("limitMicros").is_none() && mine[0].get("current").is_none(), "{mine}");
}
