//! Requests to the organization's server. Nothing here runs in personal use.

use chrono::{DateTime, Utc};
use reqwest::{Method, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

const MAX_ANSWER: usize = 16 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Failure {
    /// The server did not answer, or answered that it is not available.
    Offline(String),
    Refused {
        status: u16,
        code: String,
        message: String,
        /// The policy rule behind the refusal, when there is one.
        rule: String,
    },
    /// The session ended. The cached policy stays in force.
    SignedOut,
    /// The device or the account was revoked.
    Revoked,
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Offline(message) | Self::Refused { message, .. } => message,
            Self::SignedOut => "Your organization session has ended. Sign in again.",
            Self::Revoked => "Your organization revoked access for this device or account.",
        })
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    access_token: String,
    refresh_token: String,
    expires_at: DateTime<Utc>,
    pub session_ends_at: DateTime<Utc>,
}

/// Check an address a person typed or a file supplied. Credentials travel to
/// this server, so only a server on this computer may use plain HTTP.
pub fn server_url(text: &str) -> Result<Url, String> {
    let text = text.trim();
    let text = if text.contains("://") {
        text.to_string()
    } else {
        format!("https://{text}")
    };
    let mut url =
        Url::parse(&text).map_err(|_| "Enter the address of your organization's server.")?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "https" && !(url.scheme() == "http" && loopback) {
        return Err("The server address must use HTTPS.".into());
    }
    if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        return Err("Enter the server address without a user name or password.".into());
    }
    url.set_query(None);
    url.set_fragment(None);
    if !url.path().ends_with('/') {
        let path = format!("{}/", url.path());
        url.set_path(&path);
    }
    Ok(url)
}

/// One request without a session.
pub async fn send(
    server: &Url,
    method: Method,
    path: &str,
    token: Option<&str>,
    body: Option<&Value>,
) -> Result<Value, Failure> {
    let internal = |_| Failure::Offline("The server address is not valid.".into());
    let url = server.join(path).map_err(internal)?;
    // A redirect could carry the session to another host.
    let mut policy = crate::http_client::Policy::no_redirects(Duration::from_secs(30));
    policy.https_only = server.scheme() == "https";
    let client = crate::http_client::client(policy, "Could not prepare the connection.")
        .map_err(Failure::Offline)?;
    let mut request = client.request(method, url);
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    if let Some(body) = body {
        request = request.json(body);
    }
    let offline = || Failure::Offline("Your organization's server cannot be reached.".into());
    let response = request.send().await.map_err(|_| offline())?;
    let status = response.status();
    let text = crate::providers::bounded_body(response, MAX_ANSWER)
        .await
        .map_err(|_| offline())?;
    if status.is_success() {
        if text.is_empty() {
            return Ok(Value::Null);
        }
        return serde_json::from_str(&text).map_err(|_| {
            Failure::Offline("The server sent an answer LM Code cannot read.".into())
        });
    }
    let answer: Value = serde_json::from_str(&text).unwrap_or_default();
    let field = |name: &str| {
        answer["error"][name]
            .as_str()
            .unwrap_or_default()
            .to_string()
    };
    let (code, message) = (field("code"), field("message"));
    if code == "access_revoked" {
        return Err(Failure::Revoked);
    }
    if status.is_server_error() || status.as_u16() == 429 || code.is_empty() {
        // An answer without a code comes from a proxy, not from the server.
        let text = format!("Your organization's server is not available ({status}).");
        return Err(Failure::Offline(if message.is_empty() {
            text
        } else {
            message
        }));
    }
    Err(Failure::Refused {
        status: status.as_u16(),
        code,
        message,
        rule: field("rule"),
    })
}

pub struct Client {
    pub server: Url,
    credential: String,
    vault: Arc<crate::vault::Vault>,
    session: tokio::sync::Mutex<Option<Session>>,
}

impl Client {
    pub fn new(
        server: &str,
        organization_id: &str,
        vault: Arc<crate::vault::Vault>,
    ) -> Result<Self, String> {
        Ok(Self {
            server: server_url(server)?,
            credential: format!("enterprise-{}", organization_id.to_ascii_lowercase()),
            vault,
            session: tokio::sync::Mutex::new(None),
        })
    }

    pub fn same_as(&self, other: &Self) -> bool {
        self.server == other.server && self.credential == other.credential
    }

    /// Store a new session. The operating system's credential store protects
    /// the key, so this can block.
    pub async fn keep(&self, session: Session) -> Result<(), String> {
        let mut slot = self.session.lock().await;
        self.store(&session).await?;
        *slot = Some(session);
        Ok(())
    }

    async fn store(&self, session: &Session) -> Result<(), String> {
        let bytes = serde_json::to_vec(session).map_err(|error| error.to_string())?;
        let (vault, id) = (self.vault.clone(), self.credential.clone());
        tokio::task::spawn_blocking(move || vault.save(&id, &bytes))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Read the session from the vault again after a new sign-in.
    pub async fn reset(&self) {
        *self.session.lock().await = None;
    }

    /// Whether this device holds a session. It says nothing about the server.
    pub async fn signed_in(&self) -> bool {
        if self.session.lock().await.is_some() {
            return true;
        }
        let (vault, id) = (self.vault.clone(), self.credential.clone());
        tokio::task::spawn_blocking(move || matches!(vault.load(&id), Ok(Some(_))))
            .await
            .unwrap_or(false)
    }

    pub async fn forget(&self) -> Result<(), String> {
        let mut slot = self.session.lock().await;
        *slot = None;
        let (vault, id) = (self.vault.clone(), self.credential.clone());
        tokio::task::spawn_blocking(move || vault.clear(&id))
            .await
            .map_err(|error| error.to_string())?
    }

    /// A token that is valid for at least another half minute. Holding the
    /// lock during the refresh means one refresh token is never used twice.
    pub(super) async fn access(&self, renew: Option<&str>) -> Result<String, Failure> {
        let mut slot = self.session.lock().await;
        if slot.is_none() {
            let (vault, id) = (self.vault.clone(), self.credential.clone());
            let stored = tokio::task::spawn_blocking(move || vault.load(&id))
                .await
                .map_err(|error| Failure::Offline(error.to_string()))?
                .map_err(Failure::Offline)?;
            *slot = stored.and_then(|bytes| serde_json::from_slice(&bytes).ok());
        }
        let Some(session) = slot.as_ref() else {
            return Err(Failure::SignedOut);
        };
        let fresh = session.expires_at > Utc::now() + chrono::Duration::seconds(30);
        if fresh && renew != Some(session.access_token.as_str()) {
            return Ok(session.access_token.clone());
        }
        let body = json!({"grantType": "refresh_token", "refreshToken": session.refresh_token});
        let answer = send(
            &self.server,
            Method::POST,
            "v1/auth/token",
            None,
            Some(&body),
        )
        .await;
        let session: Session = match answer {
            Ok(mut answer) => serde_json::from_value(answer["tokens"].take())
                .map_err(|_| Failure::Offline("The server sent an unknown session.".into()))?,
            Err(Failure::Refused { .. }) => {
                *slot = None;
                return Err(Failure::SignedOut);
            }
            Err(error) => return Err(error),
        };
        self.store(&session).await.map_err(Failure::Offline)?;
        let token = session.access_token.clone();
        *slot = Some(session);
        Ok(token)
    }

    pub async fn call(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, Failure> {
        let token = self.access(None).await?;
        match send(&self.server, method.clone(), path, Some(&token), body).await {
            Err(Failure::Refused { status: 401, .. }) => {
                let token = self.access(Some(&token)).await?;
                match send(&self.server, method, path, Some(&token), body).await {
                    Err(Failure::Refused { status: 401, .. }) => Err(Failure::SignedOut),
                    answer => answer,
                }
            }
            answer => answer,
        }
    }

    pub async fn get(&self, path: &str) -> Result<Value, Failure> {
        self.call(Method::GET, path, None).await
    }
    pub async fn post(&self, path: &str, body: &Value) -> Result<Value, Failure> {
        self.call(Method::POST, path, Some(body)).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_secure_or_local_server_addresses_are_accepted() {
        let ok = |text: &str| server_url(text).map(|url| url.to_string());
        assert_eq!(ok("ai.acme.test").unwrap(), "https://ai.acme.test/");
        assert_eq!(
            ok("https://acme.test/lmcode?x=1#y").unwrap(),
            "https://acme.test/lmcode/"
        );
        assert_eq!(
            ok("http://127.0.0.1:8787").unwrap(),
            "http://127.0.0.1:8787/"
        );
        for bad in [
            "http://acme.test",
            "http://127.0.0.1.acme.test",
            "https://u:p@acme.test",
            "ftp://acme.test",
            "",
        ] {
            assert!(server_url(bad).is_err(), "{bad}");
        }
        let base = server_url("https://acme.test/lmcode").unwrap();
        assert_eq!(
            base.join("v1/me").unwrap().as_str(),
            "https://acme.test/lmcode/v1/me"
        );
    }
}
