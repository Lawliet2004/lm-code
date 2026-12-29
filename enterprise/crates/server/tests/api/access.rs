use crate::support::*;
use reqwest::Method;
use serde_json::json;

#[tokio::test]
async fn nobody_can_raise_their_own_access() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let admin = acme.person("admin", "administrator").await;
    let security = acme.person("security", "securityAdministrator").await;
    let developer = acme.person("dev", "developer").await;
    let roles = |id| format!("/v1/members/{id}/roles");

    // A developer cannot manage anything.
    for (method, path, body) in [
        (Method::POST, "/v1/members".to_string(), json!({"email": "x@acme.test"})),
        (Method::POST, roles(developer.id), json!({"role": "administrator"})),
        (Method::POST, "/v1/policies".into(), json!({"name": "x", "document": {}})),
        (Method::POST, "/v1/roles".into(), json!({"name": "x", "permissions": ["audit.read"]})),
        (Method::PATCH, "/v1/organization".into(), json!({"name": "x"})),
        (Method::GET, "/v1/audit".into(), json!(null)),
        (Method::GET, "/v1/members".into(), json!(null)),
    ] {
        let (status, _) = server.send(&developer.who, method, &path, (!body.is_null()).then_some(body)).await;
        assert_eq!(status, 403, "{path}");
    }
    // An administrator cannot change their own roles, create an owner, act on
    // an owner, or build a role with permissions they lack.
    assert_eq!(server.post(&admin.who, &roles(admin.id), json!({"role": "securityAdministrator"})).await.0, 403);
    assert_eq!(server.post(&admin.who, &roles(developer.id), json!({"role": "owner"})).await.0, 403);
    assert_eq!(server.post(&admin.who, "/v1/members", json!({"email": "o@acme.test", "role": "owner"})).await.0, 403);
    assert_eq!(server.put(&admin.who, &format!("/v1/members/{}", acme.owner.id), json!({"active": false})).await.0, 403);
    assert_eq!(server.post(&admin.who, "/v1/roles", json!({"name": "Sneaky", "permissions": ["policies.publish"]})).await.0, 403);
    assert_eq!(server.post(&admin.who, "/v1/roles", json!({"name": "Bad", "permissions": ["everything"]})).await.0, 400);
    // Separated duties.
    assert_eq!(server.post(&security.who, &roles(developer.id), json!({"role": "administrator"})).await.0, 403);
    let mut settings = server.get(&acme.owner.who, "/v1/organization").await.1["settings"].clone();
    settings["auditRetentionDays"] = json!(30);
    assert_eq!(server.send(&admin.who, Method::PATCH, "/v1/organization", Some(json!({"settings": settings}))).await.0, 403);
    assert_eq!(server.send(&security.who, Method::PATCH, "/v1/organization", Some(json!({"settings": settings}))).await.0, 200);

    // What an administrator may do.
    let role = server.ok(&admin.who, Method::POST, "/v1/roles", json!({"name": "Reader", "permissions": ["members.read"]})).await["id"].clone();
    server.ok(&admin.who, Method::POST, &roles(developer.id), json!({"role": role})).await;
    assert_eq!(server.get(&developer.who, "/v1/members").await.0, 200);
    // Used roles cannot disappear, and history shows both changes.
    assert_eq!(server.delete(&admin.who, &format!("/v1/roles/{}", role.as_str().unwrap())).await.0, 409);
    let assignment = server.get(&admin.who, "/v1/members?search=dev@").await.1["items"][0]["roles"].as_array().unwrap().iter().find(|r| r["name"] == "Reader").unwrap()["id"].clone();
    server.ok(&admin.who, Method::DELETE, &format!("{}/{}", roles(developer.id), assignment.as_str().unwrap()), json!(null)).await;
    assert_eq!(server.get(&developer.who, "/v1/members").await.0, 403);
    let access = server.get(&acme.owner.who, &format!("/v1/members/{}/access", developer.id)).await.1;
    let changes: Vec<&str> = access["history"].as_array().unwrap().iter().map(|h| h["change"].as_str().unwrap()).collect();
    assert_eq!(changes, ["revoked", "granted", "granted"]);
}

#[tokio::test]
async fn the_last_owner_stays_and_deactivation_ends_everything() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    assert_eq!(server.put(&acme.owner.who, &format!("/v1/members/{}", acme.owner.id), json!({"active": false})).await.0, 409);
    let (person, device) = acme.device("dev", "developer").await;
    let key = server.ok(&person.who, Method::POST, "/v1/api-tokens", json!({"name": "ci", "purpose": "gateway"})).await["value"].as_str().unwrap().to_string();
    assert_eq!(server.get(&Who::Bearer(key.clone()), "/gateway/v1/models").await.0, 200);
    server.ok(&acme.owner.who, Method::PUT, &format!("/v1/members/{}", person.id), json!({"active": false})).await;
    assert_eq!(server.get(&device.who, "/v1/me").await.0, 401);
    assert_eq!(server.get(&Who::Bearer(key), "/gateway/v1/models").await.0, 401);
    let (status, body) = server.post(&Who::Nobody, "/v1/auth/token", json!({"grantType": "refresh_token", "refreshToken": device.refresh})).await;
    assert_eq!((status, body["error"]["code"].as_str()), (401, Some("access_revoked")));
}

#[tokio::test]
async fn team_and_project_roles_stay_inside_their_scope() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let o = &acme.owner.who;
    let (red, blue) = (acme.create("/v1/teams", json!({"name": "Red"})).await, acme.create("/v1/teams", json!({"name": "Blue"})).await);
    let lead = acme.person("lead", "member").await;
    let other = acme.person("other", "developer").await;
    server.ok(o, Method::POST, &format!("/v1/members/{}/roles", lead.id), json!({"role": "teamManager", "teamId": red})).await;
    assert_eq!(server.put(&lead.who, &format!("/v1/teams/{red}/members/{}", other.id), json!({})).await.0, 204);
    assert_eq!(server.put(&lead.who, &format!("/v1/teams/{blue}/members/{}", other.id), json!({})).await.0, 403);
    // Reparenting would change which policies apply.
    assert_eq!(server.put(&lead.who, &format!("/v1/teams/{red}"), json!({"name": "Red", "parentId": blue})).await.0, 403);
    assert_eq!(server.post(&lead.who, "/v1/teams", json!({"name": "New"})).await.0, 403);

    let secret = acme.create("/v1/projects", json!({"name": "Secret", "classification": "restricted"})).await;
    let shared = server.ok(&lead.who, Method::POST, "/v1/projects", json!({"name": "Shared", "teamId": red, "classification": "confidential"})).await["id"].as_str().unwrap().to_string();
    let visible = |value: serde_json::Value| value.as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(visible(server.get(&other.who, "/v1/projects").await.1), ["Shared"]);
    assert_eq!(server.get(&other.who, &format!("/v1/projects/{secret}/members")).await.0, 404);
    // A project manager may not lower the label.
    assert_eq!(server.put(&lead.who, &format!("/v1/projects/{shared}"), json!({"name": "Shared", "teamId": red, "classification": "public"})).await.0, 403);
    // A cycle in the team tree is refused.
    server.ok(o, Method::PUT, &format!("/v1/teams/{red}"), json!({"name": "Red", "parentId": blue})).await;
    assert_eq!(server.put(o, &format!("/v1/teams/{blue}"), json!({"name": "Blue", "parentId": red})).await.0, 409);
}
