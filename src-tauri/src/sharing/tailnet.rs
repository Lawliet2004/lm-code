//! HTTPS for the page through Tailscale, which has a certificate for every
//! device. LM Code only asks Tailscale's own program and changes one entry: the
//! one that leads to this page.
use super::{lock, R};
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, sync::Mutex, time::Duration};

/// 443 may already serve something else.
const PORTS: [u16; 3] = [443, 8443, 10000];
static ADDRESS: Mutex<Option<String>> = Mutex::new(None);

/// Where the page is reached through HTTPS, while it is.
pub(super) fn address() -> Option<String> {
    lock(&ADDRESS).clone()
}
fn program() -> Option<PathBuf> {
    crate::provider_hub::process::resolve_binary(Some("tailscale"), "").or_else(|| Some(PathBuf::from("/Applications/Tailscale.app/Contents/MacOS/Tailscale")).filter(|path| path.is_file()))
}
async fn ask(program: &Path, args: &[&str]) -> R<String> {
    let mut command = tokio::process::Command::new(program);
    command.args(args).stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let done = tokio::time::timeout(Duration::from_secs(20), command.output()).await.map_err(|_| "Tailscale did not answer.")?.map_err(|error| format!("Tailscale could not start: {error}"))?;
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).trim().to_string();
    if done.status.success() {
        return Ok(text(&done.stdout));
    }
    let said = [text(&done.stderr), text(&done.stdout)].into_iter().find(|text| !text.is_empty()).unwrap_or_else(|| "it gave no reason".into());
    Err(if said.contains("operator") || said.contains("access denied") || said.contains("permission denied") {
        "Tailscale wants permission first. Run once in a terminal: sudo tailscale set --operator=$USER".into()
    } else if said.contains("HTTPS") && said.contains("enabl") || said.contains("does not have HTTPS") {
        "Turn HTTPS on for your tailnet first: login.tailscale.com, DNS, HTTPS certificates.".into()
    } else {
        format!("Tailscale refused: {}", said.lines().next().unwrap_or_default().chars().take(200).collect::<String>())
    })
}

/// The entry of `serve status` that leads to a local port, and its public port.
fn entry(status: &Value, port: u16) -> Option<u16> {
    let ours = [format!("http://127.0.0.1:{port}"), format!("http://localhost:{port}")];
    status["Web"].as_object()?.iter().find(|(_, site)| site["Handlers"]["/"]["Proxy"].as_str().is_some_and(|proxy| ours.iter().any(|one| one == proxy)))?.0.rsplit_once(':')?.1.parse().ok()
}
fn taken(status: &Value, public: u16) -> bool {
    status["TCP"].as_object().is_some_and(|ports| ports.contains_key(&public.to_string()))
}
fn link(name: &str, public: u16) -> String {
    if public == 443 { format!("https://{name}") } else { format!("https://{name}:{public}") }
}

/// What the settings page shows: whether Tailscale is there, runs, and leads here.
pub(super) async fn status(port: u16) -> Value {
    let Some(program) = program() else { *lock(&ADDRESS) = None; return json!({"installed": false}) };
    status_of(&program, port).await
}
async fn status_of(program: &Path, port: u16) -> Value {
    let about: Value = ask(program, &["status", "--json"]).await.ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
    let name = about["Self"]["DNSName"].as_str().unwrap_or_default().trim_end_matches('.').to_string();
    let running = about["BackendState"] == "Running" && !name.is_empty();
    let serving: Value = if running { ask(program, &["serve", "status", "--json"]).await.ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default() } else { Value::Null };
    let found = entry(&serving, port).map(|public| link(&name, public));
    *lock(&ADDRESS) = found.clone();
    json!({"installed": true, "running": running, "address": found})
}
pub(super) async fn set(port: u16, on: bool) -> R<Value> {
    let program = program().ok_or("Install Tailscale first.")?;
    set_with(&program, port, on).await
}
async fn set_with(program: &Path, port: u16, on: bool) -> R<Value> {
    let serving: Value = serde_json::from_str(&ask(program, &["serve", "status", "--json"]).await?).unwrap_or_default();
    match (entry(&serving, port), on) {
        (None, true) => {
            let public = PORTS.into_iter().find(|public| !taken(&serving, *public)).ok_or("Tailscale already serves something on every port that works with HTTPS.")?;
            ask(program, &["serve", "--bg", &format!("--https={public}"), &format!("http://127.0.0.1:{port}")]).await?;
        }
        (Some(public), false) => {
            ask(program, &["serve", &format!("--https={public}"), "off"]).await?;
        }
        _ => {}
    }
    Ok(status_of(program, port).await)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_the_entry_for_this_page_is_touched() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let program = temp.path().join("tailscale");
        // Another site of the person is served on 443.
        std::fs::write(&program, r#"#!/bin/sh
here=$(dirname "$0"); echo "$*" >> "$here/heard"
other='"TCP":{"443":{"HTTPS":true}},"Web":{"box.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3000"}}}}'
case "$*" in
  "status --json") echo '{"BackendState":"Running","Self":{"DNSName":"box.tail1.ts.net."}}' ;;
  "serve status --json") if [ -f "$here/on" ]; then echo '{"TCP":{"443":{},"8443":{}},"Web":{"box.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3000"}}},"box.tail1.ts.net:8443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:47832"}}}}}'; else echo "{$other}"; fi ;;
  "serve --bg --https=8443 http://127.0.0.1:47832") touch "$here/on" ;;
  "serve --https=8443 off") rm "$here/on" ;;
  *) echo "sending serve config: access denied: serve config denied. Use 'sudo tailscale'" >&2; exit 1 ;;
esac
"#).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(status_of(&program, 47832).await, json!({"installed": true, "running": true, "address": null}));
        assert_eq!(set_with(&program, 47832, true).await.unwrap()["address"], "https://box.tail1.ts.net:8443");
        assert_eq!(address().as_deref(), Some("https://box.tail1.ts.net:8443"));
        set_with(&program, 47832, true).await.unwrap();
        assert!(set_with(&program, 47832, false).await.unwrap()["address"].is_null());
        let heard = std::fs::read_to_string(temp.path().join("heard")).unwrap();
        assert_eq!(heard.matches("--bg").count(), 1, "an entry that is there stays");
        assert!(!heard.contains("--https=443") && !heard.contains("reset"));
        assert!(ask(&program, &["serve", "--bg", "x"]).await.unwrap_err().contains("--operator"));
    }
}
