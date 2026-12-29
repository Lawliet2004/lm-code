use crate::support::*;
use lmcode_enterprise_server::{collaboration, db};
use reqwest::Method;
use serde_json::{json, Value};

#[tokio::test]
async fn resources_need_a_second_person_and_a_signature() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    let author = acme.person("author", "administrator").await;
    let (_, device) = acme.device("dev", "developer").await;
    let id = server.ok(&author.who, Method::POST, "/v1/resources", json!({"kind": "skill", "name": "Review", "content": {"text": "Review the change.", "allowedTools": ["shell"]}})).await["id"].as_str().unwrap().to_string();
    let step = |version: i32| format!("/v1/resources/{id}/versions/{version}");
    let act = |action: &str| json!({"action": action});
    let catalog = async || server.get(&device.who, "/v1/resources/catalog").await.1;
    assert!(!catalog().await.to_string().contains("Review the change"));
    assert_eq!(server.post(&author.who, &step(1), act("publish")).await.0, 409);
    server.ok(&author.who, Method::POST, &step(1), act("submit")).await;
    assert_eq!(server.post(&author.who, &step(1), act("approve")).await.0, 403);
    assert_eq!(server.post(&device.who, &step(1), act("approve")).await.0, 404);
    server.ok(o, Method::POST, &step(1), act("approve")).await;
    server.ok(o, Method::POST, &step(1), act("publish")).await;
    let list = catalog().await;
    assert!(list.to_string().contains("Review the change") && list.to_string().contains("tool:shell"), "{list}");

    // A new version stays invisible until it went through the same steps.
    server.ok(&author.who, Method::POST, &format!("/v1/resources/{id}/versions"), json!({"content": {"text": "Version two", "files": [{"path": "run.sh", "text": "echo hi"}]}})).await;
    assert!(!catalog().await.to_string().contains("Version two"));
    for (who, action) in [(&author.who, "submit"), (o, "approve"), (o, "publish")] {
        server.ok(who, Method::POST, &step(2), act(action)).await;
    }
    assert!(catalog().await.to_string().contains("\"script\""));
    server.ok(&device.who, Method::POST, &format!("/v1/resources/{id}/install"), json!({"version": 2})).await;
    assert_eq!(server.post(&device.who, &format!("/v1/resources/{id}/install"), json!({"version": 1})).await.0, 409);
    server.ok(o, Method::POST, &step(1), act("rollback")).await;
    assert!(catalog().await.to_string().contains("Review the change"));

    // Limited to a team, it disappears for everyone else.
    let team = acme.create("/v1/teams", json!({"name": "T"})).await;
    server.ok(o, Method::PUT, &format!("/v1/resources/{id}"), json!({"description": "", "category": "", "mandatory": true, "teamIds": [team]})).await;
    assert!(!catalog().await.to_string().contains("Review the change"));
    assert_eq!(server.get(&device.who, &format!("/v1/resources/{id}")).await.0, 404);
}

fn share(audience: Value, text: &str) -> Value {
    json!({"title": "Result", "audience": audience, "payload": {"kind": "conversation", "messages": [{"role": "user", "text": text}]}})
}

#[tokio::test]
async fn sharing_is_explicit_checked_and_can_end() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    let (ann, bob, eve) = (acme.person("ann", "developer").await, acme.person("bob", "developer").await, acme.person("eve", "developer").await);
    let to_bob = json!([format!("user:{}", bob.id)]);
    let id = server.ok(&ann.who, Method::POST, "/v1/shares", share(to_bob.clone(), "plan")).await["id"].as_str().unwrap().to_string();
    let path = format!("/v1/shares/{id}");
    assert_eq!(server.get(&bob.who, &path).await.0, 200);
    // Not even the owner of the organization, because it was not shared with them.
    for who in [&eve.who, o] {
        assert_eq!(server.get(who, &path).await.0, 404);
    }
    assert_eq!(server.get(&eve.who, "/v1/shares").await.1, json!([]));
    assert_eq!(server.post(&ann.who, "/v1/shares", share(json!([]), "x")).await.0, 400);
    // A team the person is not in.
    let team = acme.create("/v1/teams", json!({"name": "T"})).await;
    assert_eq!(server.post(&ann.who, "/v1/shares", share(json!([format!("team:{team}")]), "x")).await.0, 403);

    // Someone without access cannot be mentioned, so the title stays private.
    let comment = |who: Value| json!({"body": "look", "mentions": who});
    assert_eq!(server.post(&bob.who, &format!("{path}/comments"), comment(json!([eve.id, ann.id]))).await.0, 400);
    server.ok(&bob.who, Method::POST, &format!("{path}/comments"), comment(json!([ann.id]))).await;
    assert!(!server.get(&eve.who, "/v1/notifications").await.1.to_string().contains("Result"));
    assert!(server.get(&ann.who, "/v1/notifications").await.1.to_string().contains("Result"));
    assert_eq!(server.post(&ann.who, &format!("{path}/reviews"), json!({"reviewerId": eve.id})).await.0, 400);
    server.ok(&ann.who, Method::POST, &format!("{path}/reviews"), json!({"reviewerId": bob.id})).await;
    server.ok(&bob.who, Method::PUT, &format!("{path}/reviews"), json!({"status": "approved"})).await;

    // Credentials are not shared by accident.
    let secret = "AKIAIOSFODNN7ABCDEFG";
    let (status, refused) = server.post(&ann.who, "/v1/shares", share(to_bob.clone(), secret)).await;
    assert_eq!((status, refused["error"]["rule"].as_str()), (403, Some("dlp.confirm")), "{refused}");
    let mut titled = share(to_bob.clone(), "plan");
    titled["title"] = json!(secret);
    assert_eq!(server.post(&ann.who, "/v1/shares", titled.clone()).await.0, 403);
    titled["confirmed"] = json!(true);
    assert_eq!(server.post(&ann.who, "/v1/shares", titled.clone()).await.0, 200);
    assert_eq!(server.post(&bob.who, &format!("{path}/comments"), json!({"body": secret})).await.0, 403);
    // Confirming does not help against an organization's own rule.
    acme.policy("Block", json!({"dlp": {"detectors": {"cloudCredential": "block"}}}), everywhere()).await;
    assert_eq!(server.post(&ann.who, "/v1/shares", titled).await.0, 403);
    acme.policy("Export", json!({"tools": {"categories": {"workspaceExport": "deny"}}}), json!([{"scope": "user", "scopeId": eve.id}])).await;
    assert_eq!(server.post(&eve.who, "/v1/shares", share(to_bob.clone(), "x")).await.0, 403);

    assert_eq!(server.delete(&eve.who, &path).await.0, 404);
    server.ok(&ann.who, Method::DELETE, &path, Value::Null).await;
    assert_eq!(server.get(&bob.who, &path).await.0, 404);
    let second = server.ok(&ann.who, Method::POST, "/v1/shares", share(to_bob, "plan")).await["id"].as_str().unwrap().to_string();
    let mut tx = db::system(&server.app.pool).await.unwrap();
    sqlx::query("UPDATE shares SET expires_at = now() - interval '1 minute'").execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(server.get(&bob.who, &format!("/v1/shares/{second}")).await.0, 404);
    let mut tx = db::system(&server.app.pool).await.unwrap();
    collaboration::expire(&mut tx).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(acme.count("SELECT count(*) FROM shares WHERE org_id = $1 AND payload::text LIKE '%plan%'").await, 0);
}

#[tokio::test]
async fn shared_workflows_run_on_one_members_device() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    let (ann, bob) = (acme.person("ann", "developer").await, acme.person("bob", "developer").await);
    let project = acme.create("/v1/projects", json!({"name": "P"})).await;
    for person in [&ann, &bob] {
        server.ok(o, Method::PUT, &format!("/v1/projects/{project}/members/{}", person.id), json!({"role": "member"})).await;
    }
    let run = server.ok(&ann.who, Method::POST, &format!("/v1/projects/{project}/runs"), json!({"title": "Release notes"})).await["id"].as_str().unwrap().to_string();
    let path = format!("/v1/runs/{run}");
    server.ok(&bob.who, Method::PUT, &path, json!({"status": "running"})).await;
    assert_eq!(server.put(&ann.who, &path, json!({"status": "running"})).await.0, 409);
    assert_eq!(server.put(&ann.who, &path, json!({"status": "succeeded"})).await.0, 409);
    server.ok(&bob.who, Method::PUT, &path, json!({"status": "succeeded"})).await;
    let activity = server.get(&ann.who, &format!("/v1/projects/{project}/activity")).await.1.to_string();
    assert!(activity.contains("run.requested") && activity.contains("run.succeeded"));
    let outsider = acme.person("eve", "developer").await;
    assert_eq!(server.put(&outsider.who, &path, json!({"status": "cancelled"})).await.0, 404);
}
