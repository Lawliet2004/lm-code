//! Sign-in for the console and the desktop app.
//!
//! OpenID Connect does the authentication. Desktop apps use the system
//! browser with PKCE and a loopback redirect (RFC 8252).

use crate::app::{App, Body, ClientAddress, Q};
use crate::audit::{self, Actor};
use crate::crypto;
use crate::db::{self, Tx};
use crate::error::{Error, Result};
use crate::organization::Settings;
use crate::principal::{self, Kind, Principal, COOKIE};
use axum::extract::State;
use axum::http::{header, request::Parts, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Duration, Utc};
use lmcode_enterprise_core::audit::{AuditEvent, Category, Outcome};
use openidconnect::core::{CoreAuthenticationFlow, CoreClient, CoreProviderMetadata};
use openidconnect::{AuthorizationCode, ClientId, ClientSecret, CsrfToken, HttpRequest, HttpResponse, IssuerUrl, Nonce, PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, Scope, TokenResponse};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

const LOGIN_COOKIE: &str = "lmcode_login";
const ACCESS_MINUTES: i64 = 60;

/// One answer for every failed sign-in, so it does not reveal which
/// organizations or accounts exist.
fn refused() -> Error {
    Error::Unauthorized("Sign-in failed. Check the organization and try again, or ask your administrator.".into())
}

async fn organization(tx: &mut Tx, slug: &str) -> Result<(Uuid, String, Settings)> {
    let (id, name, settings): (Uuid, String, Value) = sqlx::query_as("SELECT id, name, settings FROM organizations WHERE slug = $1 AND suspended_at IS NULL")
        .bind(slug.trim().to_ascii_lowercase())
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(refused)?;
    Ok((id, name, Settings::read(settings)))
}

#[derive(Deserialize)]
struct OrgQuery {
    organization: String,
}

async fn options(State(app): State<App>, address: ClientAddress, Q(query): Q<OrgQuery>) -> Result<Json<Value>> {
    app.limits.check(&format!("login:{}", address.0), 60, 60)?;
    let mut tx = db::system(&app.pool).await?;
    let (org, name, settings) = organization(&mut tx, &query.organization).await?;
    let connections: Vec<(Uuid, String, String)> = sqlx::query_as("SELECT id, name, kind FROM auth_connections WHERE org_id = $1 AND enabled ORDER BY created_at").bind(org).fetch_all(&mut *tx).await?;
    let connections: Vec<Value> = connections.into_iter().map(|(id, name, kind)| json!({"id": id, "name": name, "kind": kind})).collect();
    Ok(Json(json!({"organization": {"id": org, "name": name, "slug": query.organization}, "connections": connections, "codes": !settings.require_sso})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Start {
    organization: String,
    connection: Uuid,
    redirect_uri: Option<String>,
    state: Option<String>,
    code_challenge: Option<String>,
}

/// Only a listener on this computer may receive a desktop sign-in.
fn check_loopback(uri: &str) -> Result<()> {
    let parsed: url::Url = uri.parse().map_err(|_| Error::bad("Invalid redirect address."))?;
    let host_ok = matches!(parsed.host_str(), Some("127.0.0.1" | "[::1]"));
    let clean = parsed.username().is_empty() && parsed.password().is_none() && parsed.query().is_none() && parsed.fragment().is_none();
    if parsed.scheme() == "http" && host_ok && clean && parsed.port().is_some() && parsed.path() == "/callback" {
        Ok(())
    } else {
        Err(Error::bad("The redirect address must be http://127.0.0.1:<port>/callback."))
    }
}

struct Connection {
    id: Uuid,
    kind: String,
    issuer: String,
    client_id: String,
    secret: Option<String>,
    allowed_domains: Vec<String>,
    provision: bool,
    default_role: String,
    require_mfa: bool,
}

async fn connection(app: &App, tx: &mut Tx, org: Uuid, id: Uuid) -> Result<Connection> {
    type Row = (String, String, String, Option<Vec<u8>>, Vec<String>, bool, String, bool);
    let (kind, issuer, client_id, secret, allowed_domains, provision, default_role, require_mfa): Row =
        sqlx::query_as("SELECT kind, issuer, client_id, client_secret, allowed_domains, provision, default_role, require_mfa FROM auth_connections WHERE org_id = $1 AND id = $2 AND enabled")
            .bind(org).bind(id).fetch_optional(&mut **tx).await?.ok_or_else(refused)?;
    let secret = secret.map(|sealed| app.sealer.open_text(org, "oidc", &sealed)).transpose()?;
    Ok(Connection { id, kind, issuer, client_id, secret, allowed_domains, provision, default_role, require_mfa })
}

async fn send(app: App, request: HttpRequest) -> std::result::Result<HttpResponse, std::io::Error> {
    let fail = |message: String| std::io::Error::other(message);
    let (parts, body) = request.into_parts();
    let mut builder = app.http.request(parts.method, &parts.uri.to_string()).map_err(|error| fail(error.parts().2))?.timeout(std::time::Duration::from_secs(20)).body(body);
    for (name, value) in &parts.headers {
        builder = builder.header(name, value);
    }
    let response = builder.send().await.map_err(|error| fail(crate::http::describe(error)))?;
    let mut out = axum::http::Response::builder().status(response.status());
    for (name, value) in response.headers() {
        out = out.header(name, value);
    }
    let bytes = crate::http::body(response, 1024 * 1024).await.map_err(|error| fail(error.parts().2))?;
    out.body(bytes).map_err(|error| fail(error.to_string()))
}

async fn discover(app: &App, issuer: &str) -> Result<CoreProviderMetadata> {
    let issuer = IssuerUrl::new(issuer.to_string()).map_err(|_| Error::bad("The issuer is not a valid URL."))?;
    let http = |request: HttpRequest| send(app.clone(), request);
    CoreProviderMetadata::discover_async(issuer, &http).await.map_err(|error| {
        tracing::warn!(%error, "identity provider discovery failed");
        Error::Upstream("The identity provider did not return a valid configuration.".into())
    })
}

/// Check a connection before an administrator relies on it.
pub async fn probe(app: &App, issuer: &str) -> Result<()> {
    discover(app, issuer).await.map(drop)
}

fn set_cookie(app: &App, name: &str, value: &str, seconds: i64, same_site: &str) -> HeaderValue {
    let secure = if app.secure_cookies() { "; Secure" } else { "" };
    HeaderValue::from_str(&format!("{name}={value}; Path=/; HttpOnly; SameSite={same_site}; Max-Age={seconds}{secure}")).unwrap_or(HeaderValue::from_static(""))
}

async fn start(State(app): State<App>, address: ClientAddress, Q(query): Q<Start>) -> Result<Response> {
    app.limits.check(&format!("login:{}", address.0), 60, 60)?;
    let desktop = match (query.redirect_uri, query.state, query.code_challenge) {
        (None, None, None) => None,
        (Some(uri), Some(state), Some(challenge)) if challenge.len() == 43 && (16..=256).contains(&state.len()) => {
            check_loopback(&uri)?;
            Some((uri, state, challenge))
        }
        _ => return Err(Error::bad("A desktop sign-in needs redirectUri, state and codeChallenge.")),
    };
    let mut tx = db::system(&app.pool).await?;
    let (org, _, _) = organization(&mut tx, &query.organization).await?;
    let connection = connection(&app, &mut tx, org, query.connection).await?;
    let metadata = discover(&app, &connection.issuer).await?;
    let (pkce, verifier) = PkceCodeChallenge::new_random_sha256();
    let client = CoreClient::from_provider_metadata(metadata, ClientId::new(connection.client_id), connection.secret.map(ClientSecret::new))
        .set_redirect_uri(RedirectUrl::new(app.url("/v1/auth/oidc/callback")).map_err(Error::internal)?);
    let mut request = client
        .authorize_url(CoreAuthenticationFlow::AuthorizationCode, CsrfToken::new_random, Nonce::new_random)
        .add_scope(Scope::new("email".into()))
        .add_scope(Scope::new("profile".into()))
        .set_pkce_challenge(pkce);
    if connection.kind == "google" {
        if let Some(domain) = connection.allowed_domains.first() {
            request = request.add_extra_param("hd", domain.clone());
        }
    }
    let (location, state, nonce) = request.url();
    let browser = crypto::token("lmcl")?;
    let (redirect, desktop_state, challenge) = desktop.map_or((None, None, None), |(a, b, c)| (Some(a), Some(b), Some(c)));
    sqlx::query(
        "INSERT INTO login_transactions (id, org_id, connection_id, state_hash, nonce, pkce_verifier, browser_hash, desktop_redirect, desktop_state, desktop_challenge, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now() + interval '10 minutes')",
    )
    .bind(Uuid::new_v4()).bind(org).bind(connection.id).bind(crypto::hash(state.secret())).bind(nonce.secret())
    .bind(app.sealer.seal(org, "pkce", verifier.secret().as_bytes())?).bind(crypto::hash(&browser)).bind(redirect).bind(desktop_state).bind(challenge)
    .execute(&mut *tx).await?;
    tx.commit().await?;
    let mut response = Redirect::to(location.as_str()).into_response();
    // Lax, because the identity provider returns here with a top-level GET.
    response.headers_mut().append(header::SET_COOKIE, set_cookie(&app, LOGIN_COOKIE, &browser, 600, "Lax"));
    Ok(response)
}

#[derive(Deserialize)]
struct Callback {
    code: Option<String>,
    state: Option<String>,
}

/// Everything the token said about the person, after verification.
struct Identity {
    subject: String,
    email: String,
    email_verified: Option<bool>,
    name: String,
    methods: Vec<String>,
    hosted_domain: Option<String>,
}

fn acceptable(connection: &Connection, identity: &Identity) -> std::result::Result<(), &'static str> {
    if identity.email_verified == Some(false) {
        return Err("emailNotVerified");
    }
    let domain = identity.email.rsplit_once('@').map(|(_, domain)| domain).unwrap_or_default();
    if !connection.allowed_domains.is_empty() && !connection.allowed_domains.iter().any(|allowed| allowed.eq_ignore_ascii_case(domain)) {
        return Err("domainNotAllowed");
    }
    // Anyone can create a Google account for an address they once controlled.
    // Only the hd claim proves membership in the Workspace organization.
    if connection.kind == "google" && !identity.hosted_domain.as_deref().is_some_and(|hd| connection.allowed_domains.iter().any(|allowed| allowed.eq_ignore_ascii_case(hd))) {
        return Err("notWorkspaceAccount");
    }
    let strong = ["mfa", "otp", "hwk", "swk", "fpt", "face", "sc", "ngcmfa", "webauthn"];
    if connection.require_mfa && !identity.methods.iter().any(|method| strong.contains(&method.as_str())) {
        return Err("mfaRequired");
    }
    Ok(())
}

/// Find or create the account for a verified identity.
async fn resolve_user(tx: &mut Tx, org: Uuid, connection: &Connection, identity: &Identity) -> Result<std::result::Result<Uuid, &'static str>> {
    let linked: Option<(Uuid, String)> = sqlx::query_as("SELECT u.id, u.status FROM identities i JOIN users u ON u.org_id = i.org_id AND u.id = i.user_id WHERE i.org_id = $1 AND i.connection_id = $2 AND i.subject = $3")
        .bind(org).bind(connection.id).bind(&identity.subject).fetch_optional(&mut **tx).await?;
    if let Some((user, status)) = linked {
        return Ok(if status == "deactivated" { Err("deactivated") } else { Ok(user) });
    }
    let by_email: Option<(Uuid, String, bool)> = sqlx::query_as(
        "SELECT u.id, u.status, EXISTS (SELECT 1 FROM identities i WHERE i.org_id = u.org_id AND i.user_id = u.id AND i.connection_id = $3) FROM users u WHERE u.org_id = $1 AND u.email = $2",
    )
    .bind(org).bind(&identity.email).bind(connection.id).fetch_optional(&mut **tx).await?;
    let user = match by_email {
        Some((_, status, _)) if status == "deactivated" => return Ok(Err("deactivated")),
        // The address now belongs to someone else at the identity provider.
        Some((_, _, true)) => return Ok(Err("addressReassigned")),
        Some((user, _, false)) => {
            sqlx::query("UPDATE users SET status = 'active', name = CASE WHEN name = '' THEN $3 ELSE name END WHERE org_id = $1 AND id = $2").bind(org).bind(user).bind(&identity.name).execute(&mut **tx).await?;
            user
        }
        None if connection.provision => {
            let user = Uuid::new_v4();
            sqlx::query("INSERT INTO users (id, org_id, email, name, source) VALUES ($1,$2,$3,$4,'sso')").bind(user).bind(org).bind(&identity.email).bind(&identity.name).execute(&mut **tx).await?;
            crate::members::grant(tx, org, user, &connection.default_role, None).await?;
            let event = AuditEvent::new(Category::Membership, "member.provisioned").target(format!("user:{user}")).with("method", "sso");
            audit::append(tx, org, "server", Actor { user: Some(user), device: None }, event).await?;
            user
        }
        None => return Ok(Err("noAccount")),
    };
    sqlx::query("INSERT INTO identities (org_id, connection_id, subject, user_id) VALUES ($1,$2,$3,$4)").bind(org).bind(connection.id).bind(&identity.subject).bind(user).execute(&mut **tx).await?;
    Ok(Ok(user))
}

async fn callback(State(app): State<App>, address: ClientAddress, parts: Parts, Q(query): Q<Callback>) -> Result<Response> {
    app.limits.check(&format!("login:{}", address.0), 60, 60)?;
    let failed = || Redirect::to("/sign-in?error=1").into_response();
    let (Some(state), Some(browser)) = (query.state, principal::cookie(&parts, LOGIN_COOKIE)) else { return Ok(failed()) };
    let mut tx = db::system(&app.pool).await?;
    type Row = (Uuid, Uuid, String, Vec<u8>, Option<String>, Option<String>, Option<String>);
    // Deleting the row makes the state usable once.
    let found: Option<Row> = sqlx::query_as(
        "DELETE FROM login_transactions WHERE state_hash = $1 AND browser_hash = $2 AND expires_at > now()
         RETURNING org_id, connection_id, nonce, pkce_verifier, desktop_redirect, desktop_state, desktop_challenge",
    )
    .bind(crypto::hash(&state)).bind(crypto::hash(browser)).fetch_optional(&mut *tx).await?;
    let Some((org, connection_id, nonce, verifier, redirect, desktop_state, challenge)) = found else { return Ok(failed()) };
    let connection = connection(&app, &mut tx, org, connection_id).await?;
    tx.commit().await?;
    let Some(code) = query.code else { return Ok(failed()) };

    let metadata = discover(&app, &connection.issuer).await?;
    let client = CoreClient::from_provider_metadata(metadata, ClientId::new(connection.client_id.clone()), connection.secret.clone().map(ClientSecret::new))
        .set_redirect_uri(RedirectUrl::new(app.url("/v1/auth/oidc/callback")).map_err(Error::internal)?);
    let http = |request: HttpRequest| send(app.clone(), request);
    let tokens = client
        .exchange_code(AuthorizationCode::new(code))
        .map_err(|_| Error::Upstream("The identity provider has no token endpoint.".into()))?
        .set_pkce_verifier(PkceCodeVerifier::new(app.sealer.open_text(org, "pkce", &verifier)?))
        .request_async(&http)
        .await;
    let tokens = match tokens {
        Ok(tokens) => tokens,
        Err(error) => {
            tracing::warn!(%error, "code exchange failed");
            return Ok(failed());
        }
    };
    let Some(id_token) = tokens.id_token() else { return Ok(failed()) };
    let claims = match id_token.claims(&client.id_token_verifier(), &Nonce::new(nonce)) {
        Ok(claims) => claims,
        Err(error) => {
            tracing::warn!(%error, "identity token refused");
            return Ok(failed());
        }
    };
    // The signature is verified above. This reads claims the library does not model.
    let extra: Value = id_token
        .to_string()
        .split('.')
        .nth(1)
        .and_then(|part| base64::Engine::decode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, part).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let email = claims.email().map(|email| email.to_string()).or_else(|| claims.preferred_username().map(|name| name.to_string())).unwrap_or_default().trim().to_lowercase();
    let identity = Identity {
        subject: claims.subject().to_string(),
        email,
        email_verified: claims.email_verified(),
        name: claims.name().and_then(|name| name.get(None)).map(|name| name.to_string()).unwrap_or_default().chars().filter(|c| !c.is_control()).take(120).collect(),
        methods: claims.auth_method_refs().map(|list| list.iter().map(|method| method.to_string()).collect()).unwrap_or_default(),
        hosted_domain: extra["hd"].as_str().map(str::to_string),
    };

    let mut tx = db::tenant(&app.pool, org).await?;
    let outcome = match acceptable(&connection, &identity) {
        Ok(()) if identity.email.contains('@') => resolve_user(&mut tx, org, &connection, &identity).await?,
        Ok(()) => Err("noEmail"),
        Err(reason) => Err(reason),
    };
    let user = match outcome {
        Ok(user) => user,
        Err(reason) => {
            let event = AuditEvent::new(Category::Authentication, "session.signIn").outcome(Outcome::Denied).with("reason", reason).with("method", connection.kind.clone());
            audit::append(&mut tx, org, "server", Actor::default(), event).await?;
            tx.commit().await?;
            return Ok(Redirect::to(&format!("/sign-in?error={reason}")).into_response());
        }
    };
    let method = connection.kind.clone();
    let mut response = match (redirect, desktop_state, challenge) {
        (Some(redirect), Some(desktop_state), Some(challenge)) => {
            let code = crypto::token("lmcc")?;
            sqlx::query("INSERT INTO auth_codes (code_hash, org_id, user_id, challenge, method, expires_at) VALUES ($1,$2,$3,$4,$5, now() + interval '2 minutes')")
                .bind(crypto::hash(&code)).bind(org).bind(user).bind(challenge).bind(&method).execute(&mut *tx).await?;
            tx.commit().await?;
            let target = url::Url::parse_with_params(&redirect, [("code", &code), ("state", &desktop_state)]).map_err(Error::internal)?;
            Redirect::to(target.as_str()).into_response()
        }
        _ => {
            let cookie = console_session(&app, &mut tx, org, user, &method, &parts).await?;
            tx.commit().await?;
            let mut response = Redirect::to("/").into_response();
            response.headers_mut().append(header::SET_COOKIE, cookie);
            response
        }
    };
    response.headers_mut().append(header::SET_COOKIE, set_cookie(&app, LOGIN_COOKIE, "", 0, "Lax"));
    Ok(response)
}

fn client_name(parts: &Parts) -> String {
    parts.headers.get(header::USER_AGENT).and_then(|value| value.to_str().ok()).unwrap_or("").chars().filter(|c| !c.is_control()).take(200).collect()
}

async fn settings(tx: &mut Tx, org: Uuid) -> Result<Settings> {
    let value: Value = sqlx::query_scalar("SELECT settings FROM organizations WHERE id = $1").bind(org).fetch_one(&mut **tx).await?;
    Ok(Settings::read(value))
}

async fn console_session(app: &App, tx: &mut Tx, org: Uuid, user: Uuid, method: &str, parts: &Parts) -> Result<HeaderValue> {
    let hours = i64::from(settings(tx, org).await?.session_hours);
    let token = crypto::token("lmcs")?;
    let ends = Utc::now() + Duration::hours(hours);
    let session = Uuid::new_v4();
    sqlx::query("INSERT INTO sessions (id, org_id, user_id, kind, token_hash, method, expires_at, ends_at, client) VALUES ($1,$2,$3,'console',$4,$5,$6,$6,$7)")
        .bind(session).bind(org).bind(user).bind(crypto::hash(&token)).bind(method).bind(ends).bind(client_name(parts)).execute(&mut **tx).await?;
    let event = AuditEvent::new(Category::Authentication, "session.signIn").outcome(Outcome::Allowed).target(format!("session:{session}")).with("method", method).with("client", "console");
    audit::append(tx, org, "server", Actor { user: Some(user), device: None }, event).await?;
    Ok(set_cookie(app, COOKIE, &token, hours * 3600, "Strict"))
}

/// Use a one-time code. Returns the account and what the code was for.
async fn redeem(tx: &mut Tx, slug: &str, code: &str) -> Result<(Uuid, Uuid, String)> {
    let (org, _, settings) = organization(tx, slug).await?;
    let (user, purpose): (Uuid, String) = sqlx::query_as(
        "UPDATE setup_codes SET used_at = now() WHERE code_hash = $1 AND org_id = $2 AND used_at IS NULL AND expires_at > now() RETURNING user_id, purpose",
    )
    .bind(crypto::hash(code.trim())).bind(org).fetch_optional(&mut **tx).await?.ok_or_else(refused)?;
    // Recovery codes come from the server operator and keep working, so a
    // broken identity provider cannot lock everyone out.
    if settings.require_sso && purpose != "recovery" {
        return Err(refused());
    }
    let changed = sqlx::query("UPDATE users SET status = 'active' WHERE org_id = $1 AND id = $2 AND status <> 'deactivated'").bind(org).bind(user).execute(&mut **tx).await?;
    if changed.rows_affected() == 0 {
        return Err(refused());
    }
    Ok((org, user, purpose))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CodeLogin {
    organization: String,
    code: String,
}

async fn code_login(State(app): State<App>, address: ClientAddress, parts: Parts, Body(body): Body<CodeLogin>) -> Result<Response> {
    app.limits.check(&format!("code:{}", address.0), 10, 300)?;
    if !parts.headers.contains_key("x-lmcode-request") {
        return Err(Error::Forbidden("This request did not come from the administration console.".into()));
    }
    let mut tx = db::system(&app.pool).await?;
    let (org, user, purpose) = redeem(&mut tx, &body.organization, &body.code).await?;
    let cookie = console_session(&app, &mut tx, org, user, &format!("{purpose}Code"), &parts).await?;
    tx.commit().await?;
    let mut response = Json(json!({"ok": true})).into_response();
    response.headers_mut().append(header::SET_COOKIE, cookie);
    Ok(response)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeviceInfo {
    pub id: Option<Uuid>,
    pub name: String,
    pub platform: String,
    #[serde(default)]
    pub os_version: String,
    #[serde(default)]
    pub app_version: String,
    #[serde(default)]
    pub os_managed: bool,
}

#[derive(Deserialize)]
#[serde(tag = "grantType", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
enum TokenRequest {
    AuthorizationCode { code: String, code_verifier: String, device: DeviceInfo },
    SetupCode { organization: String, code: String, device: DeviceInfo },
    RefreshToken { refresh_token: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Tokens {
    access_token: String,
    refresh_token: String,
    expires_at: DateTime<Utc>,
    session_ends_at: DateTime<Utc>,
}

async fn register_device(tx: &mut Tx, org: Uuid, user: Uuid, info: &DeviceInfo) -> Result<Uuid> {
    let clip = |text: &str, limit: usize| text.chars().filter(|c| !c.is_control()).take(limit).collect::<String>();
    let name = crate::app::name(&clip(&info.name, 120), 120)?;
    if let Some(id) = info.id {
        let known: Option<(Uuid, bool)> = sqlx::query_as("SELECT user_id, revoked_at IS NOT NULL FROM devices WHERE org_id = $1 AND id = $2").bind(org).bind(id).fetch_optional(&mut **tx).await?;
        match known {
            Some((_, true)) => return Err(Error::Forbidden("This device was revoked. Ask your administrator to approve it again.".into())),
            Some((owner, false)) if owner == user => {
                sqlx::query("UPDATE devices SET name = $3, os_version = $4, app_version = $5, os_managed = $6, last_seen_at = now() WHERE org_id = $1 AND id = $2")
                    .bind(org).bind(id).bind(&name).bind(clip(&info.os_version, 80)).bind(clip(&info.app_version, 40)).bind(info.os_managed).execute(&mut **tx).await?;
                return Ok(id);
            }
            _ => {}
        }
    }
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO devices (id, org_id, user_id, name, platform, os_version, app_version, os_managed) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)")
        .bind(id).bind(org).bind(user).bind(&name).bind(clip(&info.platform, 40)).bind(clip(&info.os_version, 80)).bind(clip(&info.app_version, 40)).bind(info.os_managed)
        .execute(&mut **tx).await?;
    let event = AuditEvent::new(Category::Device, "device.register").target(format!("device:{id}")).with("platform", info.platform.clone()).with("osManaged", info.os_managed);
    audit::append(tx, org, "server", Actor { user: Some(user), device: Some(id) }, event).await?;
    Ok(id)
}

async fn desktop_session(tx: &mut Tx, org: Uuid, user: Uuid, device: Uuid, method: &str) -> Result<Tokens> {
    let days = i64::from(settings(tx, org).await?.desktop_session_days);
    let now = Utc::now();
    let tokens = Tokens { access_token: crypto::token("lmca")?, refresh_token: crypto::token("lmcr")?, expires_at: now + Duration::minutes(ACCESS_MINUTES), session_ends_at: now + Duration::days(days) };
    // One session per device: signing in again replaces the old one.
    sqlx::query("UPDATE sessions SET revoked_at = now() WHERE org_id = $1 AND device_id = $2 AND revoked_at IS NULL").bind(org).bind(device).execute(&mut **tx).await?;
    let session = Uuid::new_v4();
    sqlx::query("INSERT INTO sessions (id, org_id, user_id, kind, token_hash, refresh_hash, device_id, method, expires_at, ends_at, client) VALUES ($1,$2,$3,'desktop',$4,$5,$6,$7,$8,$9,'LM Code')")
        .bind(session).bind(org).bind(user).bind(crypto::hash(&tokens.access_token)).bind(crypto::hash(&tokens.refresh_token)).bind(device).bind(method).bind(tokens.expires_at).bind(tokens.session_ends_at)
        .execute(&mut **tx).await?;
    let event = AuditEvent::new(Category::Authentication, "session.signIn").outcome(Outcome::Allowed).target(format!("session:{session}")).with("method", method).with("client", "desktop");
    audit::append(tx, org, "server", Actor { user: Some(user), device: Some(device) }, event).await?;
    Ok(tokens)
}

/// What the desktop app needs to start working in the organization.
async fn enrollment(app: &App, tx: &mut Tx, org: Uuid, user: Uuid, device: Uuid, tokens: Tokens) -> Result<Json<Value>> {
    let (org_name, slug): (String, String) = sqlx::query_as("SELECT name, slug FROM organizations WHERE id = $1").bind(org).fetch_one(&mut **tx).await?;
    let (email, name): (String, String) = sqlx::query_as("SELECT email, name FROM users WHERE org_id = $1 AND id = $2").bind(org).bind(user).fetch_one(&mut **tx).await?;
    let signer = crate::policy::signer(app, tx, org).await?;
    Ok(Json(json!({
        "tokens": tokens,
        "organization": {"id": org, "name": org_name, "slug": slug},
        "user": {"id": user, "email": email, "name": name},
        "deviceId": device,
        "policyKeys": [signer.trusted_key()],
    })))
}

async fn token(State(app): State<App>, address: ClientAddress, Body(body): Body<TokenRequest>) -> Result<Json<Value>> {
    app.limits.check(&format!("token:{}", address.0), 120, 60)?;
    let mut tx = db::system(&app.pool).await?;
    match body {
        TokenRequest::AuthorizationCode { code, code_verifier, device } => {
            let (org, user, challenge, method): (Uuid, Uuid, String, String) =
                sqlx::query_as("DELETE FROM auth_codes WHERE code_hash = $1 AND expires_at > now() RETURNING org_id, user_id, challenge, method")
                    .bind(crypto::hash(&code)).fetch_optional(&mut *tx).await?.ok_or_else(refused)?;
            if !crypto::same(&crypto::challenge(&code_verifier), &challenge) {
                // Keep the code used up, so a stolen one cannot be retried.
                tx.commit().await?;
                return Err(refused());
            }
            let device = register_device(&mut tx, org, user, &device).await?;
            let tokens = desktop_session(&mut tx, org, user, device, &method).await?;
            let response = enrollment(&app, &mut tx, org, user, device, tokens).await?;
            tx.commit().await?;
            Ok(response)
        }
        TokenRequest::SetupCode { organization, code, device } => {
            app.limits.check(&format!("code:{}", address.0), 10, 300)?;
            let (org, user, purpose) = redeem(&mut tx, &organization, &code).await?;
            let device = register_device(&mut tx, org, user, &device).await?;
            let tokens = desktop_session(&mut tx, org, user, device, &format!("{purpose}Code")).await?;
            let response = enrollment(&app, &mut tx, org, user, device, tokens).await?;
            tx.commit().await?;
            Ok(response)
        }
        TokenRequest::RefreshToken { refresh_token } => {
            let presented = crypto::hash(&refresh_token);
            type Row = (Uuid, Uuid, Uuid, Option<Uuid>, Option<String>, DateTime<Utc>, bool, bool);
            let (session, org, user, device, current, ends, blocked, over): Row = sqlx::query_as(
                "SELECT s.id, s.org_id, s.user_id, s.device_id, s.refresh_hash, s.ends_at,
                        u.status <> 'active' OR o.suspended_at IS NOT NULL OR d.revoked_at IS NOT NULL, s.revoked_at IS NOT NULL OR s.ends_at <= now()
                 FROM sessions s JOIN users u ON u.org_id = s.org_id AND u.id = s.user_id JOIN organizations o ON o.id = s.org_id
                 LEFT JOIN devices d ON d.org_id = s.org_id AND d.id = s.device_id
                 WHERE s.refresh_hash = $1 OR $1 = ANY (s.used_refresh_hashes) FOR UPDATE OF s",
            )
            .bind(&presented).fetch_optional(&mut *tx).await?.ok_or(Error::Unauthorized("Your session has ended. Sign in again.".into()))?;
            if blocked {
                return Err(Error::Revoked);
            }
            if over {
                return Err(Error::Unauthorized("Your session has ended. Sign in again.".into()));
            }
            if current.as_deref() != Some(presented.as_str()) {
                sqlx::query("UPDATE sessions SET revoked_at = now() WHERE id = $1").bind(session).execute(&mut *tx).await?;
                let event = AuditEvent::new(Category::Authentication, "session.refreshReuse").outcome(Outcome::Denied).target(format!("session:{session}"));
                audit::append(&mut tx, org, "server", Actor { user: Some(user), device }, event).await?;
                tx.commit().await?;
                return Err(Error::Unauthorized("Your session has ended. Sign in again.".into()));
            }
            let tokens = Tokens { access_token: crypto::token("lmca")?, refresh_token: crypto::token("lmcr")?, expires_at: (Utc::now() + Duration::minutes(ACCESS_MINUTES)).min(ends), session_ends_at: ends };
            sqlx::query("UPDATE sessions SET token_hash = $2, refresh_hash = $3, used_refresh_hashes = (array_prepend($4, used_refresh_hashes))[1:50], expires_at = $5, last_seen_at = now() WHERE id = $1")
                .bind(session).bind(crypto::hash(&tokens.access_token)).bind(crypto::hash(&tokens.refresh_token)).bind(&presented).bind(tokens.expires_at).execute(&mut *tx).await?;
            tx.commit().await?;
            Ok(Json(json!({"tokens": tokens})))
        }
    }
}

async fn sign_out(State(app): State<App>, principal: Principal) -> Result<Response> {
    let mut tx = principal.tx(&app).await?;
    sqlx::query("UPDATE sessions SET revoked_at = now() WHERE org_id = $1 AND id = $2").bind(principal.org).bind(principal.session).execute(&mut *tx).await?;
    audit::record(&mut tx, &principal, AuditEvent::new(Category::Authentication, "session.signOut")).await?;
    tx.commit().await?;
    let mut response = StatusCode::NO_CONTENT.into_response();
    response.headers_mut().append(header::SET_COOKIE, set_cookie(&app, COOKIE, "", 0, "Strict"));
    Ok(response)
}

async fn me(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    let mut tx = principal.tx(&app).await?;
    let (name, slug): (String, String) = sqlx::query_as("SELECT name, slug FROM organizations WHERE id = $1").bind(principal.org).fetch_one(&mut *tx).await?;
    let unread: i64 = sqlx::query_scalar("SELECT count(*) FROM notifications WHERE org_id = $1 AND user_id = $2 AND read_at IS NULL").bind(principal.org).bind(principal.user).fetch_one(&mut *tx).await?;
    let mut permissions: Vec<&str> = principal.grants.iter().filter(|grant| grant.scope == principal::GrantScope::Organization).flat_map(|grant| &grant.permissions).map(|permission| permission.as_str()).collect();
    permissions.sort_unstable();
    permissions.dedup();
    let scoped: Vec<Value> = principal.grants.iter().filter_map(|grant| {
        let (scope, id) = match grant.scope {
            principal::GrantScope::Organization => return None,
            principal::GrantScope::Team(id) => ("team", id),
            principal::GrantScope::Project(id) => ("project", id),
        };
        Some(json!({"role": grant.role, "scope": scope, "id": id, "permissions": grant.permissions.iter().map(|p| p.as_str()).collect::<Vec<_>>()}))
    }).collect();
    Ok(Json(json!({
        "user": {"id": principal.user, "email": principal.email, "name": principal.name},
        "organization": {"id": principal.org, "name": name, "slug": slug},
        "roles": principal.grants.iter().map(|grant| &grant.role).collect::<Vec<_>>(),
        "permissions": permissions,
        "scoped": scoped,
        "teams": principal.teams,
        "deviceId": principal.device,
        "client": if principal.kind == Kind::Console { "console" } else { "desktop" },
        "unreadNotifications": unread,
    })))
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/v1/auth/options", get(options))
        .route("/v1/auth/oidc/start", get(start))
        .route("/v1/auth/oidc/callback", get(callback))
        .route("/v1/auth/code", post(code_login))
        .route("/v1/auth/token", post(token))
        .route("/v1/auth/sign-out", post(sign_out))
        .route("/v1/me", get(me))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection(kind: &str, domains: &[&str], mfa: bool) -> Connection {
        Connection { id: Uuid::nil(), kind: kind.into(), issuer: String::new(), client_id: String::new(), secret: None, allowed_domains: domains.iter().map(|d| d.to_string()).collect(), provision: true, default_role: "member".into(), require_mfa: mfa }
    }
    fn identity(email: &str) -> Identity {
        Identity { subject: "s".into(), email: email.into(), email_verified: Some(true), name: String::new(), methods: vec![], hosted_domain: None }
    }

    #[test]
    fn identity_rules_are_enforced() {
        assert!(acceptable(&connection("okta", &["acme.test"], false), &identity("a@acme.test")).is_ok());
        assert_eq!(acceptable(&connection("okta", &["acme.test"], false), &identity("a@evil.test")), Err("domainNotAllowed"));
        assert_eq!(acceptable(&connection("okta", &["acme.test"], false), &Identity { email_verified: Some(false), ..identity("a@acme.test") }), Err("emailNotVerified"));
        assert_eq!(acceptable(&connection("okta", &[], true), &identity("a@acme.test")), Err("mfaRequired"));
        assert!(acceptable(&connection("okta", &[], true), &Identity { methods: vec!["pwd".into(), "mfa".into()], ..identity("a@acme.test") }).is_ok());
        // A consumer Google account registered with a company address.
        assert_eq!(acceptable(&connection("google", &["acme.test"], false), &identity("a@acme.test")), Err("notWorkspaceAccount"));
        assert!(acceptable(&connection("google", &["acme.test"], false), &Identity { hosted_domain: Some("acme.test".into()), ..identity("a@acme.test") }).is_ok());
    }

    #[test]
    fn desktop_redirects_only_go_to_this_computer() {
        assert!(check_loopback("http://127.0.0.1:49152/callback").is_ok());
        for bad in ["https://127.0.0.1:1/callback", "http://localhost:1/callback", "http://127.0.0.1.evil.test:1/callback", "http://evil.test/callback", "http://127.0.0.1/callback", "http://127.0.0.1:1/other", "http://a@127.0.0.1:1/callback", "http://127.0.0.1:1/callback?x=1", "javascript:alert(1)"] {
            assert!(check_loopback(bad).is_err(), "{bad}");
        }
    }
}
