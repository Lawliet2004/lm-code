use crate::support::*;
use lmcode_enterprise_server::{audit, db, integrations, privacy};
use reqwest::Method;
use serde_json::{json, Value};

fn event(seq: i64, category: &str, action: &str, extra: Value) -> Value {
    let mut value = json!({"deviceSeq": seq, "id": uuid::Uuid::new_v4(), "occurredAt": chrono::Utc::now().timestamp_millis(), "category": category, "action": action});
    extra.as_object().unwrap().iter().for_each(|(key, item)| value[key] = item.clone());
    value
}

#[tokio::test]
async fn device_events_arrive_once_and_gaps_are_noticed() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let (person, device) = acme.device("dev", "developer").await;
    let batch = json!({"events": [
        event(1, "toolExecution", "tool.run", json!({"outcome": "allowed", "metadata": {"tool": "shell", "command": "cat /etc/shadow", "prompt": "secret plan"}})),
        event(2, "dlp", "content.blocked", json!({"outcome": "denied", "metadata": {"rule": "dlp", "detectors": {"awsAccessKey": 1}}})),
    ]});
    let first = server.ok(&device.who, Method::POST, "/v1/audit/ingest", batch.clone()).await;
    assert_eq!(first["accepted"].as_array().unwrap().len(), 2);
    server.ok(&device.who, Method::POST, "/v1/audit/ingest", batch).await;
    let list = server.get(&acme.owner.who, "/v1/audit?category=toolExecution").await.1;
    assert_eq!(list["events"].as_array().unwrap().len(), 1);
    let stored = &list["events"][0];
    assert_eq!((stored["userId"].as_str(), stored["deviceId"].as_str()), (Some(person.id.to_string().as_str()), Some(device.id.to_string().as_str())));
    // Content never reaches the trail, even when a device sends it.
    assert_eq!(stored["metadata"]["tool"], "shell");
    assert!(!list.to_string().contains("shadow") && !list.to_string().contains("secret plan"));
    // Events 3 and 4 never arrived.
    server.ok(&device.who, Method::POST, "/v1/audit/ingest", json!({"events": [event(5, "toolExecution", "tool.run", json!({}))], "backlog": 7})).await;
    assert_eq!(server.get(&acme.owner.who, "/v1/security").await.1["auditSync"]["waitingEvents"], 7);
    let kinds: Vec<Value> = server.get(&acme.owner.who, "/v1/incidents").await.1["items"].as_array().unwrap().iter().map(|item| item["kind"].clone()).collect();
    assert!(kinds.contains(&json!("auditGap")) && kinds.contains(&json!("dlpBlocked")), "{kinds:?}");
    // A device cannot write administration events.
    let forged = server.ok(&device.who, Method::POST, "/v1/audit/ingest", json!({"events": [event(6, "policyChange", "policy.publish", json!({}))]})).await;
    assert_eq!(forged["rejected"].as_array().unwrap().len(), 1);
    let health = server.get(&acme.owner.who, "/v1/security").await.1;
    assert_eq!((&health["dlp"], &health["openIncidents"]["high"]), (&json!(1), &json!(2)), "{health}");
}

#[tokio::test]
async fn changes_to_the_trail_are_blocked_and_detected() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    acme.create("/v1/teams", json!({"name": "A"})).await;
    acme.create("/v1/teams", json!({"name": "B"})).await;
    audit::checkpoint(&server.app, acme.id).await.unwrap();
    let verify = async || server.get(&acme.owner.who, "/v1/audit/verify").await.1;
    let good = verify().await;
    assert_eq!((good["ok"].as_bool(), good["checkpoints"].as_i64()), (Some(true), Some(1)), "{good}");
    // The signature leaves the server as an event, so another system can prove
    // what the trail contained. Without news there is no second one.
    audit::checkpoint(&server.app, acme.id).await.unwrap();
    let events = server.get(&acme.owner.who, "/v1/audit?action=audit.checkpoint").await.1["events"].clone();
    assert_eq!(events.as_array().unwrap().len(), 1, "{events}");
    let proof = &events[0]["metadata"];
    let mut tx = db::tenant(&server.app.pool, acme.id).await.unwrap();
    let key = lmcode_enterprise_server::policy::signer(&server.app, &mut tx, acme.id).await.unwrap().trusted_key();
    drop(tx);
    let at = chrono::DateTime::from_timestamp(proof["signedAt"].as_i64().unwrap(), 0).unwrap();
    let text = audit::checkpoint_text(acme.id, proof["seq"].as_i64().unwrap(), proof["hash"].as_str().unwrap(), at);
    assert!(lmcode_enterprise_core::bundle::verify_bytes(&key, text.as_bytes(), proof["signature"].as_str().unwrap()));
    for sql in ["UPDATE audit_events SET action = 'x' WHERE org_id = $1", "DELETE FROM audit_events WHERE org_id = $1"] {
        let mut tx = db::tenant(&server.app.pool, acme.id).await.unwrap();
        assert!(sqlx::query(sql).bind(acme.id).execute(&mut *tx).await.is_err(), "{sql}");
    }
    // The owner of the tables can switch the trigger off. The chain still
    // shows it.
    for (change, position) in [("UPDATE audit_events SET action = 'harmless' WHERE org_id = $1 AND seq = 3", 3), ("DELETE FROM audit_events WHERE org_id = $1 AND seq = 2", 2)] {
        let mut tx = db::tenant(&server.app.pool, acme.id).await.unwrap();
        sqlx::query("ALTER TABLE audit_events DISABLE TRIGGER USER").execute(&mut *tx).await.unwrap();
        sqlx::query(change).bind(acme.id).execute(&mut *tx).await.unwrap();
        let result = audit::verify(&mut tx, acme.id).await.unwrap();
        assert_eq!((result.ok, result.broken_at), (false, Some(position)), "{change}");
    }
    let mut tx = db::tenant(&server.app.pool, acme.id).await.unwrap();
    sqlx::query("ALTER TABLE audit_events DISABLE TRIGGER USER").execute(&mut *tx).await.unwrap();
    sqlx::query("DELETE FROM audit_events WHERE org_id = $1 AND seq = (SELECT max(seq) FROM audit_events WHERE org_id = $1)").bind(acme.id).execute(&mut *tx).await.unwrap();
    assert!(!audit::verify(&mut tx, acme.id).await.unwrap().ok);
    drop(tx);
    assert_eq!(verify().await["ok"], true);
}

#[tokio::test]
async fn retention_keeps_the_rest_verifiable() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    for name in ["A", "B", "C"] {
        acme.create("/v1/teams", json!({"name": name})).await;
    }
    assert_eq!(audit::prune(&server.app, acme.id, 30).await.unwrap(), 0);
    let mut tx = db::tenant(&server.app.pool, acme.id).await.unwrap();
    sqlx::query("ALTER TABLE audit_events DISABLE TRIGGER USER").execute(&mut *tx).await.unwrap();
    sqlx::query("UPDATE audit_events SET received_at = now() - interval '40 days' WHERE org_id = $1 AND seq <= 3").bind(acme.id).execute(&mut *tx).await.unwrap();
    sqlx::query("ALTER TABLE audit_events ENABLE TRIGGER USER").execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(audit::prune(&server.app, acme.id, 30).await.unwrap(), 3);
    let result = server.get(&acme.owner.who, "/v1/audit/verify").await.1;
    assert_eq!((result["ok"].as_bool(), result["fromSeq"].as_i64()), (Some(true), Some(4)));
}

#[tokio::test]
async fn exports_feeds_and_webhooks_deliver_every_event() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    let working = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let switch = working.clone();
    let receiver = Fake::start(move |_| {
        let ok = switch.load(std::sync::atomic::Ordering::SeqCst);
        async move { reply(if ok { 200 } else { 500 }, json!({})) }
    })
    .await;
    let created = server.ok(o, Method::POST, "/v1/webhooks", json!({"name": "SIEM", "url": format!("{}/hook", receiver.url), "categories": ["membership"]})).await;
    let secret = created["signingSecret"].as_str().unwrap().to_string();
    acme.invite("ann", "developer").await;
    assert!(integrations::deliver_next(&server.app).await.unwrap());
    let state = server.get(o, "/v1/webhooks").await.1[0].clone();
    assert_eq!((state["failures"].as_i64(), state["lastSuccessAt"].is_null()), (Some(1), true));
    assert!(!state.to_string().contains(&secret));
    // It waits before the next attempt.
    assert!(!integrations::deliver_next(&server.app).await.unwrap());
    working.store(true, std::sync::atomic::Ordering::SeqCst);
    let mut tx = db::system(&server.app.pool).await.unwrap();
    sqlx::query("UPDATE webhooks SET next_attempt_at = now()").execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    while integrations::deliver_next(&server.app).await.unwrap() {}
    let last = receiver.seen().pop().unwrap();
    let signed = format!("{}.{}", last.header("x-lmcode-timestamp"), String::from_utf8_lossy(&last.body));
    assert_eq!(last.header("x-lmcode-signature"), format!("v1={}", lmcode_enterprise_server::crypto::hmac_hex(secret.as_bytes(), signed.as_bytes())));
    assert!(last.json()["events"].as_array().unwrap().iter().all(|event| event["category"] == "membership"));
    // The stored secret is not sent to a changed address.
    let id = created["id"].as_str().unwrap();
    assert_eq!(server.put(o, &format!("/v1/webhooks/{id}"), json!({"name": "SIEM", "url": "http://127.0.0.1:9/other"})).await.0, 400);
    for url in ["http://169.254.169.254/latest", "http://10.0.0.1/x", "file:///etc/passwd", "http://localhost:1/x"] {
        assert_eq!(server.post(o, "/v1/webhooks", json!({"name": "x", "url": url})).await.0, 400, "{url}");
    }

    let token = server.ok(o, Method::POST, "/v1/api-tokens", json!({"name": "siem", "purpose": "siem"})).await["value"].as_str().unwrap().to_string();
    let siem = Who::Bearer(token);
    let (mut after, mut total) = (0, 0);
    loop {
        let page = server.get(&siem, &format!("/v1/audit/stream?after={after}&limit=2")).await.1;
        let count = page["events"].as_array().unwrap().len();
        if count == 0 {
            break;
        }
        total += count as i64;
        after = page["next"].as_i64().unwrap();
    }
    assert_eq!(total, acme.count("SELECT count(*) FROM audit_events WHERE org_id = $1").await);
    let csv = server.get(o, "/v1/audit/export?format=csv").await;
    assert!(csv.0 == 200 && csv.1.as_str().unwrap().lines().count() > 3);
    let auditor = acme.person("auditor", "auditor").await;
    assert_eq!(server.get(&auditor.who, "/v1/audit").await.0, 200);
    let evidence = server.request(&auditor.who, Method::GET, "/v1/evidence").send().await.unwrap();
    assert_eq!(evidence.status(), 200);
    let bytes = evidence.bytes().await.unwrap();
    let archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    assert!(archive.len() > 10);
}

#[tokio::test]
async fn incidents_and_deletion_follow_their_workflow() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    let (person, device) = acme.device("dev", "developer").await;
    for seq in 1..=2 {
        server.ok(&device.who, Method::POST, "/v1/audit/ingest", json!({"events": [event(seq, "fileAccess", "file.read", json!({"outcome": "denied", "metadata": {"rule": "files.protected"}}))]})).await;
    }
    let item = server.get(o, "/v1/incidents").await.1["items"][0].clone();
    assert_eq!((item["kind"].as_str(), item["occurrences"].as_i64()), (Some("protectedFile"), Some(2)));
    let path = format!("/v1/incidents/{}", item["id"].as_str().unwrap());
    assert_eq!(server.send(&person.who, Method::PATCH, &path, Some(json!({"status": "resolved", "note": "x"}))).await.0, 403);
    server.ok(o, Method::PATCH, &path, json!({"assigneeId": acme.owner.id})).await;
    server.ok(o, Method::PATCH, &path, json!({"status": "acknowledged"})).await;
    assert_eq!(server.send(o, Method::PATCH, &path, Some(json!({"status": "resolved"}))).await.0, 400);
    server.ok(o, Method::PATCH, &path, json!({"status": "resolved", "note": "Test file"})).await;
    assert_eq!(server.get(o, &path).await.1.as_array().unwrap().len(), 3);

    let request = json!({"userId": person.id, "reason": "Left"});
    assert_eq!(server.post(o, "/v1/deletion-requests", request.clone()).await.0, 409);
    server.ok(o, Method::PUT, &format!("/v1/members/{}", person.id), json!({"active": false})).await;
    server.ok(o, Method::POST, "/v1/deletion-requests", request).await;
    assert_eq!(privacy::run_due(&server.app).await.unwrap(), 0);
    let mut tx = db::system(&server.app.pool).await.unwrap();
    sqlx::query("UPDATE deletion_requests SET run_after = now() - interval '1 minute'").execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(privacy::run_due(&server.app).await.unwrap(), 1);
    assert_eq!(server.get(o, "/v1/members").await.1["total"], 1);
    assert_eq!(server.get(o, "/v1/audit/verify").await.1["ok"], true);
}
