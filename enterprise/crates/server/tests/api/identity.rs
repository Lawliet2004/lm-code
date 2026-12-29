use crate::support::*;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use lmcode_enterprise_server::crypto;
use reqwest::Method;
use ring::rand::SystemRandom;
use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING as ES256};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// A small identity provider with real signatures.
struct Idp {
    fake: Fake,
    claims: Arc<Mutex<Value>>,
    expected_challenge: Arc<Mutex<String>>,
}

fn key() -> EcdsaKeyPair {
    let random = SystemRandom::new();
    let document = EcdsaKeyPair::generate_pkcs8(&ES256, &random).unwrap();
    EcdsaKeyPair::from_pkcs8(&ES256, document.as_ref(), &random).unwrap()
}

impl Idp {
    async fn start() -> Self {
        let claims: Arc<Mutex<Value>> = Default::default();
        let expected_challenge: Arc<Mutex<String>> = Default::default();
        let (told, challenge, pair) = (claims.clone(), expected_challenge.clone(), Arc::new(key()));
        let fake = Fake::start(move |request| {
            let (claims, challenge, pair) = (told.clone(), challenge.clone(), pair.clone());
            async move {
                let base = format!("http://{}", request.header("host"));
                match request.path.as_str() {
                    "/.well-known/openid-configuration" => reply(200, json!({
                        "issuer": base, "authorization_endpoint": format!("{base}/authorize"), "token_endpoint": format!("{base}/token"), "jwks_uri": format!("{base}/keys"),
                        "response_types_supported": ["code"], "subject_types_supported": ["public"], "id_token_signing_alg_values_supported": ["ES256"],
                    })),
                    "/keys" => {
                        let point = pair.public_key().as_ref();
                        reply(200, json!({"keys": [{"kty": "EC", "crv": "P-256", "kid": "k1", "use": "sig", "alg": "ES256", "x": B64.encode(&point[1..33]), "y": B64.encode(&point[33..65])}]}))
                    }
                    "/token" => {
                        let form: HashMap<String, String> = url::form_urlencoded::parse(&request.body).into_owned().collect();
                        if form["code"] != "good-code" || crypto::challenge(&form["code_verifier"]) != *challenge.lock().unwrap() {
                            return reply(400, json!({"error": "invalid_grant"}));
                        }
                        let now = chrono::Utc::now().timestamp();
                        let mut body = json!({"iss": base, "aud": "lmcode", "iat": now, "exp": now + 300});
                        for (key, value) in claims.lock().unwrap().as_object().unwrap() {
                            body[key] = value.clone();
                        }
                        let signer = if body["forged"] == true { Arc::new(key()) } else { pair };
                        let text = format!("{}.{}", B64.encode(r#"{"alg":"ES256","kid":"k1"}"#), B64.encode(body.to_string()));
                        let signature = signer.sign(&SystemRandom::new(), text.as_bytes()).unwrap();
                        reply(200, json!({"access_token": "synthetic", "token_type": "Bearer", "expires_in": 300, "id_token": format!("{text}.{}", B64.encode(signature.as_ref()))}))
                    }
                    _ => reply(404, json!({})),
                }
            }
        })
        .await;
        Self { fake, claims, expected_challenge }
    }

    /// Run a sign-in up to the answer of the callback.
    async fn login(&self, server: &Server, query: &str, mut claims: Value) -> reqwest::Response {
        let options = server.get(&Who::Nobody, "/v1/auth/options?organization=acme").await.1;
        let connection = options["connections"][0]["id"].as_str().unwrap();
        let response = server.http.get(format!("{}/v1/auth/oidc/start?organization=acme&connection={connection}{query}", server.base)).send().await.unwrap();
        assert_eq!(response.status(), 303, "{}", response.text().await.unwrap());
        let cookie = response.headers()["set-cookie"].to_str().unwrap().split(';').next().unwrap().to_string();
        let location: url::Url = response.headers()["location"].to_str().unwrap().parse().unwrap();
        assert!(location.as_str().starts_with(&self.fake.url));
        let asked: HashMap<String, String> = location.query_pairs().into_owned().collect();
        assert_eq!(asked["code_challenge_method"], "S256");
        *self.expected_challenge.lock().unwrap() = asked["code_challenge"].clone();
        if claims["nonce"].is_null() {
            claims["nonce"] = json!(asked["nonce"]);
        }
        *self.claims.lock().unwrap() = claims;
        server.http.get(format!("{}/v1/auth/oidc/callback?code=good-code&state={}", server.base, asked["state"])).header("cookie", cookie).send().await.unwrap()
    }
}

fn target(response: &reqwest::Response) -> &str {
    response.headers()["location"].to_str().unwrap()
}

async fn connect(acme: &Org<'_>, idp: &Idp, extra: Value) -> String {
    let mut body = json!({"name": "Test", "kind": "oidc", "issuer": idp.fake.url, "clientId": "lmcode", "clientSecret": "synthetic-client-secret", "provision": true, "defaultRole": "developer", "allowedDomains": ["acme.test"]});
    for (key, value) in extra.as_object().unwrap() {
        body[key] = value.clone();
    }
    acme.create("/v1/sign-in-connections", body).await.to_string()
}

#[tokio::test]
async fn single_sign_on_verifies_the_token_and_creates_members() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let idp = Idp::start().await;
    connect(&acme, &idp, json!({"requireMfa": true})).await;
    let person = |extra: Value| {
        let mut claims = json!({"sub": "s-1", "email": "ann@acme.test", "email_verified": true, "name": "Ann", "amr": ["pwd", "mfa"]});
        extra.as_object().unwrap().iter().for_each(|(key, value)| claims[key] = value.clone());
        claims
    };
    for (claims, expected) in [
        (person(json!({"forged": true})), "/sign-in?error=1"),
        (person(json!({"aud": "another-app"})), "/sign-in?error=1"),
        (person(json!({"nonce": "replayed"})), "/sign-in?error=1"),
        (person(json!({"exp": 1})), "/sign-in?error=1"),
        (person(json!({"iss": "https://evil.test"})), "/sign-in?error=1"),
        (person(json!({"email_verified": false})), "/sign-in?error=emailNotVerified"),
        (person(json!({"email": "ann@evil.test"})), "/sign-in?error=domainNotAllowed"),
        (person(json!({"amr": ["pwd"]})), "/sign-in?error=mfaRequired"),
    ] {
        assert_eq!(target(&idp.login(&server, "", claims.clone()).await), expected, "{claims}");
    }
    assert_eq!(acme.count("SELECT count(*) FROM users WHERE org_id = $1").await, 1);

    let response = idp.login(&server, "", person(json!({}))).await;
    assert_eq!(target(&response), "/");
    let cookie = response.headers().get_all("set-cookie").iter().map(|value| value.to_str().unwrap()).find(|value| value.starts_with("lmcode_session=")).unwrap();
    let ann = Who::Cookie(cookie.split(';').next().unwrap().into());
    let me = server.get(&ann, "/v1/me").await.1;
    assert_eq!((me["user"]["email"].as_str(), me["roles"][0].as_str()), (Some("ann@acme.test"), Some("developer")), "{me}");
    // The same address with another subject is a different person.
    assert_eq!(target(&idp.login(&server, "", person(json!({"sub": "s-2"}))).await), "/sign-in?error=addressReassigned");
    // Deactivation wins over a valid login.
    let id = me["user"]["id"].as_str().unwrap();
    server.ok(&acme.owner.who, Method::PUT, &format!("/v1/members/{id}"), json!({"active": false})).await;
    assert_eq!(target(&idp.login(&server, "", person(json!({}))).await), "/sign-in?error=deactivated");
    assert_eq!(server.get(&ann, "/v1/me").await.0, 401);
    // A state belongs to one browser and works once.
    let stolen = server.http.get(format!("{}/v1/auth/oidc/callback?code=good-code&state=guess", server.base)).header("cookie", "lmcode_login=x").send().await.unwrap();
    assert_eq!(target(&stolen), "/sign-in?error=1");
    let listed = server.get(&acme.owner.who, "/v1/sign-in-connections").await.1;
    assert!(!listed.to_string().contains("synthetic-client-secret"));
}

#[tokio::test]
async fn desktop_sign_in_uses_pkce_and_a_loopback_address() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let idp = Idp::start().await;
    let connection = connect(&acme, &idp, json!({})).await;
    // Without a domain anyone the provider knows could join.
    assert_eq!(server.put(&acme.owner.who, &format!("/v1/sign-in-connections/{connection}"), json!({"name": "Test", "kind": "oidc", "issuer": idp.fake.url, "clientId": "lmcode", "provision": true})).await.0, 400);
    let verifier = "v".repeat(43);
    let query = |redirect: &str| format!("&redirectUri={redirect}&state={}&codeChallenge={}", "s".repeat(20), crypto::challenge(&verifier));
    for bad in ["https://evil.test/cb", "http://127.0.0.1.evil.test:80/cb", "http://192.168.1.4:9000/cb", "http://user@127.0.0.1:9000/callback"] {
        let response = server.http.get(format!("{}/v1/auth/oidc/start?organization=acme&connection={connection}{}", server.base, query(bad))).send().await.unwrap();
        assert_eq!(response.status(), 400, "{bad}");
    }
    let claims = json!({"sub": "s-1", "email": "ann@acme.test", "email_verified": true});
    let code = |response: &reqwest::Response| {
        let url: url::Url = target(response).parse().unwrap();
        assert_eq!((url.host_str(), url.port()), (Some("127.0.0.1"), Some(9000)));
        let pairs: HashMap<String, String> = url.query_pairs().into_owned().collect();
        assert_eq!(pairs["state"], "s".repeat(20));
        pairs["code"].clone()
    };
    let exchange = |code: String, verifier: String| json!({"grantType": "authorization_code", "code": code, "codeVerifier": verifier, "device": device_info()});
    let first = code(&idp.login(&server, &query("http://127.0.0.1:9000/callback"), claims.clone()).await);
    assert_eq!(server.post(&Who::Nobody, "/v1/auth/token", exchange(first.clone(), "w".repeat(43))).await.0, 401);
    // The wrong attempt used up the code.
    assert_eq!(server.post(&Who::Nobody, "/v1/auth/token", exchange(first, verifier.clone())).await.0, 401);
    let second = code(&idp.login(&server, &query("http://127.0.0.1:9000/callback"), claims).await);
    let (status, value) = server.post(&Who::Nobody, "/v1/auth/token", exchange(second, verifier)).await;
    assert_eq!(status, 200, "{value}");
    assert!(value["policyKeys"][0]["publicKey"].is_string());
}

#[tokio::test]
async fn refresh_tokens_rotate_and_reuse_ends_the_session() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let (_, device) = acme.device("dev", "developer").await;
    let refresh = |token: &str| json!({"grantType": "refresh_token", "refreshToken": token});
    let (status, next) = server.post(&Who::Nobody, "/v1/auth/token", refresh(&device.refresh)).await;
    assert_eq!(status, 200, "{next}");
    let tokens = if next["tokens"].is_object() { &next["tokens"] } else { &next };
    let access = Who::Bearer(tokens["accessToken"].as_str().unwrap().into());
    assert_eq!(server.get(&access, "/v1/me").await.0, 200);
    assert_eq!(server.get(&device.who, "/v1/me").await.0, 401);
    // Someone replays the first token.
    assert_eq!(server.post(&Who::Nobody, "/v1/auth/token", refresh(&device.refresh)).await.0, 401);
    assert_eq!(server.get(&access, "/v1/me").await.0, 401);
    assert_eq!(server.post(&Who::Nobody, "/v1/auth/token", refresh(tokens["refreshToken"].as_str().unwrap())).await.0, 401);
    let incidents = server.get(&acme.owner.who, "/v1/incidents").await.1;
    assert!(incidents["items"].as_array().unwrap().iter().any(|item| item["kind"] == "tokenReuse"));
}

#[tokio::test]
async fn revoked_devices_stay_out_and_codes_work_once() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let (_, code) = acme.invite("dev", "developer").await;
    let body = json!({"grantType": "setup_code", "organization": "acme", "code": code, "device": device_info()});
    let (status, first) = server.post(&Who::Nobody, "/v1/auth/token", body.clone()).await;
    assert_eq!(status, 200);
    assert_eq!(server.post(&Who::Nobody, "/v1/auth/token", body.clone()).await.0, 401);
    let id = first["deviceId"].as_str().unwrap();
    server.ok(&acme.owner.who, Method::DELETE, &format!("/v1/devices/{id}"), Value::Null).await;
    let access = Who::Bearer(first["tokens"]["accessToken"].as_str().unwrap().into());
    assert_eq!(server.get(&access, "/v1/policy/bundle").await.0, 401);
    let (status, refused) = server.post(&Who::Nobody, "/v1/auth/token", json!({"grantType": "refresh_token", "refreshToken": first["tokens"]["refreshToken"]})).await;
    assert_eq!((status, refused["error"]["code"].as_str()), (401, Some("access_revoked")));
    // Guessing codes is limited.
    let mut last = 0;
    for _ in 0..12 {
        last = server.post(&Who::Nobody, "/v1/auth/token", body.clone()).await.0;
    }
    assert_eq!(last, 429);
}

#[tokio::test]
async fn directory_sync_creates_moves_and_deactivates_people() {
    let server = Server::start().await;
    let acme = server.organization("acme").await;
    let token = server.ok(&acme.owner.who, Method::POST, "/v1/api-tokens", json!({"name": "idp", "purpose": "scim"})).await["value"].as_str().unwrap().to_string();
    let idp = Who::Bearer(token);
    assert_eq!(server.get(&Who::Nobody, "/scim/v2/Users").await.0, 401);
    assert_eq!(server.get(&acme.owner.who, "/scim/v2/Users").await.0, 401);
    // The token opens nothing else.
    assert_eq!(server.get(&idp, "/v1/members").await.0, 401);
    let user = server.ok(&idp, Method::POST, "/scim/v2/Users", json!({"schemas": ["urn:ietf:params:scim:schemas:core:2.0:User"], "userName": "Ann@acme.test", "externalId": "e1", "name": {"givenName": "Ann", "familyName": "Lee"}, "active": true})).await;
    let id = user["id"].as_str().unwrap().to_string();
    assert_eq!(server.post(&idp, "/scim/v2/Users", json!({"userName": "ann@acme.test"})).await.0, 409);
    let found = server.get(&idp, "/scim/v2/Users?filter=userName%20eq%20%22ann@acme.test%22").await.1;
    assert_eq!((found["totalResults"].as_i64(), found["Resources"][0]["id"].as_str()), (Some(1), Some(id.as_str())));
    let group = server.ok(&idp, Method::POST, "/scim/v2/Groups", json!({"displayName": "Engineers", "externalId": "g1", "members": [{"value": id}]})).await["id"].as_str().unwrap().to_string();
    let members = server.get(&acme.owner.who, &format!("/v1/teams/{group}/members")).await.1;
    assert_eq!(members[0]["email"], "ann@acme.test");
    // The console cannot fight the identity provider.
    assert_eq!(server.put(&acme.owner.who, &format!("/v1/teams/{group}/members/{}", acme.owner.id), json!({})).await.0, 409);
    // The filter form that Entra ID sends.
    server.ok(&idp, Method::PATCH, &format!("/scim/v2/Groups/{group}"), json!({"schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], "Operations": [{"op": "Remove", "path": format!("members[value eq \"{id}\"]")}]})).await;
    assert_eq!(server.get(&acme.owner.who, &format!("/v1/teams/{group}/members")).await.1, json!([]));
    // Entra ID sends booleans as text.
    server.ok(&idp, Method::PATCH, &format!("/scim/v2/Users/{id}"), json!({"Operations": [{"op": "Replace", "path": "active", "value": "False"}]})).await;
    assert_eq!(server.get(&idp, &format!("/scim/v2/Users/{id}")).await.1["active"], false);
    let member = server.get(&acme.owner.who, "/v1/members?search=ann").await.1["items"][0].clone();
    assert_eq!(member["status"], "deactivated");
    let missing = server.get(&idp, "/scim/v2/Users/00000000-0000-0000-0000-000000000000").await;
    assert_eq!((missing.0, missing.1["schemas"][0].as_str()), (404, Some("urn:ietf:params:scim:api:messages:2.0:Error")));
}
