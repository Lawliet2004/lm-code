use crate::support::*;
use lmcode_enterprise_core::bundle::{follow_rotation, Endorsement, Expectation, SignedBundle};
use lmcode_enterprise_core::policy::ToolCategory;
use lmcode_enterprise_core::{Effect, EffectivePolicy};
use reqwest::Method;
use serde_json::{json, Value};

async fn bundle(server: &Server, org: &Org<'_>, person: &Person, device: &Device) -> lmcode_enterprise_core::bundle::BundlePayload {
    let value = server.ok(&device.who, Method::GET, "/v1/policy/bundle", Value::Null).await;
    let signed: SignedBundle = serde_json::from_value(value["bundle"].clone()).unwrap();
    let mut keys = vec![device.key.clone()];
    let endorsements: Vec<Endorsement> = serde_json::from_value(value["endorsements"].clone()).unwrap();
    follow_rotation(&mut keys, &endorsements);
    let (org, user, device) = (org.id.to_string(), person.id.to_string(), device.id.to_string());
    signed.open(&keys, Expectation { organization_id: &org, user_id: Some(&user), device_id: Some(&device), min_revision: 0, now: chrono::Utc::now().timestamp() }).unwrap()
}

#[tokio::test]
async fn devices_receive_every_layer_that_applies_and_only_those() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    let (person, device) = acme.device("dev", "developer").await;
    assert!(bundle(&server, &acme, &person, &device).await.layers.is_empty());

    let department = acme.create("/v1/teams", json!({"name": "Engineering", "department": true})).await;
    let team = acme.create("/v1/teams", json!({"name": "Core", "parentId": department})).await;
    let elsewhere = acme.create("/v1/teams", json!({"name": "Sales"})).await;
    server.ok(o, Method::PUT, &format!("/v1/teams/{team}/members/{}", person.id), json!({})).await;
    let project = acme.create("/v1/projects", json!({"name": "Payments", "matchers": ["payments"], "classification": "confidential", "teamId": team})).await;
    let deny = |category: &str| json!({"tools": {"categories": {category: "deny"}}});
    acme.policy("Org", json!({"tools": {"categories": {"shell": "ask"}}, "offline": {"maxAgeHours": 5}}), everywhere()).await;
    acme.policy("Department", deny("shell"), json!([{"scope": "department", "scopeId": department}])).await;
    acme.policy("Sales only", deny("fileRead"), json!([{"scope": "team", "scopeId": elsewhere}])).await;
    acme.policy("Project", deny("browser"), json!([{"scope": "project", "scopeId": project}])).await;
    acme.policy("Person", deny("computer"), json!([{"scope": "user", "scopeId": person.id}])).await;
    acme.policy("Device", deny("plugin"), json!([{"scope": "device", "scopeId": device.id}])).await;

    let payload = bundle(&server, &acme, &person, &device).await;
    let names: Vec<&str> = payload.layers.iter().map(|layer| layer.name.as_str()).collect();
    assert_eq!(names, ["Org", "Project classification", "Department", "Project", "Person", "Device"]);
    assert_eq!(payload.expires_at - payload.issued_at, 5 * 3600);
    assert_eq!(payload.projects[0].id, project.to_string());
    let policy = EffectivePolicy::new(payload.layers);
    assert_eq!(policy.category(ToolCategory::Shell).effect, Effect::Deny);
    assert_eq!(policy.category(ToolCategory::FileRead).effect, Effect::Allow);

    // Another person's bundle has none of the personal layers.
    let (second, second_device) = acme.device("second", "developer").await;
    let names: Vec<String> = bundle(&server, &acme, &second, &second_device).await.layers.into_iter().map(|layer| layer.name).collect();
    assert_eq!(names, ["Org", "Project classification"]);
    // The console and simulation agree with the bundle.
    let effective = server.get(o, &format!("/v1/policy/effective?userId={}&deviceId={}", person.id, device.id)).await.1;
    assert!(effective["summary"]["deniedTools"].as_array().unwrap().contains(&json!("shell")));
    let result = server.ok(o, Method::POST, "/v1/policy/simulate", json!({"who": {"userId": person.id}, "scenario": {"kind": "tool", "name": "shell", "category": "shell"}})).await;
    assert_eq!(result["decision"]["effect"], "deny");
    assert_eq!(server.get(&second.who, &format!("/v1/policy/effective?userId={}", person.id)).await.0, 403);

    // A team with a policy cannot be deleted by accident.
    assert_eq!(server.delete(o, &format!("/v1/teams/{department}")).await.0, 409);
}

#[tokio::test]
async fn versions_publish_roll_back_and_detect_concurrent_edits() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    let (person, device) = acme.device("dev", "developer").await;
    let limit = |n: u32| json!({"models": {"maxOutputTokens": n}});
    let id = acme.policy("Limits", limit(100), everywhere()).await;
    let base = format!("/v1/policies/{id}");
    let first = bundle(&server, &acme, &person, &device).await;

    // A draft changes nothing on devices.
    server.ok(o, Method::POST, &format!("{base}/versions"), json!({"document": limit(200), "basedOn": 1})).await;
    assert_eq!(bundle(&server, &acme, &person, &device).await.revision, first.revision);
    assert_eq!(server.post(o, &format!("{base}/versions"), json!({"document": limit(300), "basedOn": 1})).await.0, 409);
    for bad in [json!({"tools": {"unknownSetting": true}}), json!({"schema": "lmcode.policy/9"}), json!({"models": {"maxOutputTokens": 0}})] {
        assert_eq!(server.post(o, &format!("{base}/versions"), json!({"document": bad, "basedOn": 2})).await.0, 400);
    }
    server.ok(o, Method::POST, &format!("{base}/publish"), json!({"version": 2})).await;
    let second = bundle(&server, &acme, &person, &device).await;
    assert!(second.revision > first.revision);
    assert_eq!(second.layers[0].document.models.max_output_tokens, Some(200));
    // Going back needs an explicit rollback, which moves the version forward.
    assert_eq!(server.post(o, &format!("{base}/publish"), json!({"version": 1})).await.0, 409);
    let restored = server.ok(o, Method::POST, &format!("{base}/rollback"), json!({"version": 1})).await;
    assert_eq!(restored["version"], 3);
    let third = bundle(&server, &acme, &person, &device).await;
    assert!(third.revision > second.revision && third.layers[0].document.models.max_output_tokens == Some(100));
    // A draft that nobody approved cannot be restored.
    server.ok(o, Method::POST, &format!("{base}/versions"), json!({"document": limit(400), "basedOn": 3})).await;
    assert_eq!(server.post(o, &format!("{base}/rollback"), json!({"version": 4})).await.0, 409);

    let review = server.ok(o, Method::POST, "/v1/policy/validate", json!({"document": limit(50), "policyId": id, "compare": true, "scenario": {"kind": "inference", "provider": "api:openai", "model": "m", "outputTokens": 80}})).await;
    assert_eq!(review["changes"][0]["setting"], "models.maxOutputTokens");
    assert_eq!(review["result"]["decision"]["effect"], "deny");
    let invalid = server.ok(o, Method::POST, "/v1/policy/validate", json!({"document": {"nope": 1}})).await;
    assert_eq!(invalid["valid"], false);
    assert_eq!(server.get(o, "/v1/policy/templates").await.1.as_array().unwrap().len(), 7);
    let history: Vec<String> = server.get(o, "/v1/audit?category=policyChange").await.1["events"].as_array().unwrap().iter().map(|e| e["action"].as_str().unwrap().to_string()).collect();
    assert!(history.contains(&"policy.rollback".to_string()) && history.contains(&"policy.publish".to_string()));
}

#[tokio::test]
async fn a_second_approver_and_key_rotation() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    let (person, device) = acme.device("dev", "developer").await;
    let security = acme.person("sec", "securityAdministrator").await;
    let mut settings = server.get(o, "/v1/organization").await.1["settings"].clone();
    settings["requireSecondApprover"] = json!(true);
    server.ok(o, Method::PATCH, "/v1/organization", json!({"settings": settings})).await;
    let id = acme.create("/v1/policies", json!({"name": "P", "document": {}})).await;
    assert_eq!(server.post(o, &format!("/v1/policies/{id}/publish"), json!({"version": 1})).await.0, 403);
    server.ok(&security.who, Method::POST, &format!("/v1/policies/{id}/publish"), json!({"version": 1})).await;

    // A device that pinned the first key accepts the third.
    server.ok(o, Method::POST, "/v1/policy/keys/rotate", json!({})).await;
    server.ok(o, Method::POST, "/v1/policy/keys/rotate", json!({})).await;
    bundle(&server, &acme, &person, &device).await;

    let file = server.ok(o, Method::GET, "/v1/policy/export-bundle", Value::Null).await;
    assert_eq!(file["schema"], "lmcode.managed/1");
    server.ok(&device.who, Method::POST, "/v1/policy/status", json!({"revision": 1, "status": "failed", "error": "bad signature"})).await;
    let deployment = server.ok(o, Method::GET, "/v1/policy/deployment", Value::Null).await;
    assert_eq!((deployment["devices"].as_i64(), deployment["failed"].as_i64()), (Some(1), Some(1)));
    let incidents = server.get(o, "/v1/incidents").await.1;
    assert_eq!(incidents["items"][0]["kind"], "policyFailure");
}
