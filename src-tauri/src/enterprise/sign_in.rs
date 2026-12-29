//! Signing in to an organization in the system browser.

use super::client::server_url;
use serde_json::{json, Value};
use std::time::Duration;
use tauri_plugin_opener::OpenerExt;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;

const WAIT: Duration = Duration::from_secs(300);

/// The page the browser opens. The server continues to the company's own
/// sign-in page, so LM Code never sees a password.
fn address(
    server: &str,
    organization: &str,
    connection: &str,
    redirect: &str,
    state: &str,
    challenge: &str,
) -> Result<reqwest::Url, String> {
    let mut url = server_url(server)?
        .join("v1/auth/oidc/start")
        .map_err(|_| "The server address is not valid.")?;
    url.query_pairs_mut().extend_pairs([
        ("organization", organization),
        ("connection", connection),
        ("redirectUri", redirect),
        ("state", state),
        ("codeChallenge", challenge),
    ]);
    Ok(url)
}

/// The code from the callback, if it answers this sign-in.
fn code(target: &str, state: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(&format!("http://127.0.0.1{target}"))
        .map_err(|_| "The sign-in answer cannot be read.")?;
    let field = |name: &str| {
        let mut pairs = url.query_pairs();
        pairs
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    if field("state").as_deref() != Some(state) {
        return Err("The sign-in answer does not belong to this request. Try again.".into());
    }
    field("code").filter(|code| !code.is_empty()).ok_or_else(|| {
        let reason = field("error").unwrap_or_default();
        format!("Your organization did not accept the sign-in ({reason}). Contact your administrator.")
    })
}

/// Returns the grant that `sync::join` exchanges for a session.
pub async fn browser(
    app: &tauri::AppHandle,
    server: &str,
    organization: &str,
    connection: &str,
    mut cancel: tokio::sync::watch::Receiver<bool>,
) -> Result<Value, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "Could not open the local sign-in callback listener.")?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let redirect = format!("http://127.0.0.1:{port}/callback");
    let (verifier, challenge) = crate::subscription_auth::generate_pkce();
    let (state, _) = crate::subscription_auth::generate_pkce();
    let url = address(
        server,
        organization,
        connection,
        &redirect,
        &state,
        &challenge,
    )?;
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|_| "Could not open the browser for sign-in.")?;
    let wait = async {
        loop {
            let (mut socket, target) = crate::oauth::receive_callback(&listener).await?;
            let result = code(&target, &state);
            let (status, body) = match &result {
                Ok(_) => (
                    "200 OK",
                    "Sign-in complete. Return to LM Code. You can close this tab.",
                ),
                Err(_) => (
                    "400 Bad Request",
                    "The sign-in did not work. Return to LM Code.",
                ),
            };
            let _ = socket
                .write_all(crate::oauth::page(status, body).as_bytes())
                .await;
            // Another program can open the port, so only a real answer counts.
            if target.contains(&state) {
                return result;
            }
        }
    };
    let code = tokio::select! {
        _ = cancel.changed() => return Err("Sign-in cancelled.".into()),
        result = tokio::time::timeout(WAIT, wait) => result.map_err(|_| "Sign-in expired after five minutes. Try again.")??,
    };
    Ok(json!({"grantType": "authorization_code", "code": code, "codeVerifier": verifier}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_answer_to_this_request_is_accepted() {
        assert_eq!(
            code("/callback?code=abc&state=mine", "mine"),
            Ok("abc".into())
        );
        assert!(code("/callback?code=abc&state=theirs", "mine").is_err());
        assert!(code("/callback?code=abc", "mine").is_err());
        assert!(code("/callback?error=deactivated&state=mine", "mine")
            .unwrap_err()
            .contains("deactivated"));
        let url = address(
            "https://acme.test/lm",
            "acme",
            "c",
            "http://127.0.0.1:5/callback",
            "s&t",
            "x",
        )
        .unwrap();
        assert!(url
            .as_str()
            .starts_with("https://acme.test/lm/v1/auth/oidc/start?"));
        assert!(url.query().unwrap().contains("state=s%26t"));
    }
}
