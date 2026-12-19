//! ChatGPT / Codex authorization discovery, JWT inspection, silent refresh,
//! and official `codex login` flow for Voice Agent cloud dictation.
//!
//! Credentials are read exclusively from the user's official Codex `auth.json`
//! (either a Connected Agents Codex profile, LM Code's dedicated Voice Agent
//! `voice-codex` home, or `~/.codex/auth.json`). Tokens are never logged or
//! echoed in errors.

use crate::{
    provider_hub::{
        config as hub_config,
        drivers::native::Rpc,
        process::{expand_tilde, is_executable_file, resolve_binary, user_home_dir},
        shadow_home::resolve_codex_home_layout,
        types::ProviderDriverKind,
    },
    AppState,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceCodexInstanceOption {
    pub id: String,
    pub name: String,
    pub auth_path: String,
    pub connected: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceAgentAuthStatus {
    pub connected: bool,
    pub source_label: String,
    pub auth_path: Option<String>,
    pub account_email: Option<String>,
    pub plan_type: Option<String>,
    pub expires_at: Option<i64>,
    pub codex_installed: bool,
    pub codex_path: Option<String>,
    pub codex_instances: Vec<VoiceCodexInstanceOption>,
    pub login_in_progress: bool,
    pub detail: String,
}

#[derive(Clone, Debug)]
pub struct ResolvedCodexToken {
    pub access_token: String,
    pub auth_path: PathBuf,
    pub expires_at: Option<i64>,
    pub account_email: Option<String>,
    pub plan_type: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct JwtMetadata {
    pub expires_at: Option<i64>,
    pub email: Option<String>,
    pub plan_type: Option<String>,
}

static REFRESH_GATE: std::sync::OnceLock<Mutex<()>> = std::sync::OnceLock::new();

fn refresh_gate() -> &'static Mutex<()> {
    REFRESH_GATE.get_or_init(|| Mutex::new(()))
}

pub fn voice_codex_home(data_dir: &Path) -> PathBuf {
    data_dir.join("voice-codex")
}

pub fn voice_codex_auth_path(data_dir: &Path) -> PathBuf {
    voice_codex_home(data_dir).join("auth.json")
}

pub fn default_codex_auth_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Ok(explicit) = std::env::var("CODEX_HOME") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            paths.push(expand_tilde(trimmed).join("auth.json"));
        }
    }
    if let Some(home) = user_home_dir() {
        let candidate = home.join(".codex").join("auth.json");
        if !paths.contains(&candidate) {
            paths.push(candidate);
        }
    }
    #[cfg(target_os = "windows")]
    if let Ok(appdata) = std::env::var("APPDATA") {
        let candidate = PathBuf::from(appdata).join("codex").join("auth.json");
        if !paths.contains(&candidate) {
            paths.push(candidate);
        }
    }
    paths
}

pub fn resolve_codex_binary() -> Option<PathBuf> {
    if let Some(bin) = resolve_binary(Some("codex"), "") {
        return Some(bin);
    }
    for bundled in [
        "/usr/lib/chatgpt/resources/codex",
        "/Applications/ChatGPT.app/Contents/Resources/codex",
        "/Applications/Codex.app/Contents/Resources/codex",
    ] {
        let path = Path::new(bundled);
        if is_executable_file(path) {
            return Some(path.to_path_buf());
        }
    }
    None
}

/// Safely decode unverified JWT payload metadata (`exp`, `email`, `chatgpt_plan_type`)
/// for expiry checks and UI labels. Never returns or logs the token itself.
pub fn parse_jwt_metadata(token: &str) -> JwtMetadata {
    let mut meta = JwtMetadata::default();
    let Some(payload) = token.split('.').nth(1) else {
        return meta;
    };
    if payload.len() > 64 * 1024 {
        return meta;
    }
    let Ok(bytes) = URL_SAFE_NO_PAD.decode(payload) else {
        return meta;
    };
    let Ok(claims) = serde_json::from_slice::<Value>(&bytes) else {
        return meta;
    };
    meta.expires_at = claims.get("exp").and_then(Value::as_i64);
    meta.email = claims
        .get("email")
        .and_then(Value::as_str)
        .or_else(|| {
            claims
                .pointer("/https:~1~1api.openai.com~1profile/email")
                .and_then(Value::as_str)
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    meta.plan_type = claims
        .pointer("/https:~1~1api.openai.com~1auth/chatgpt_plan_type")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    meta
}

pub fn read_codex_auth_file(path: &Path) -> Result<ResolvedCodexToken, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|_| format!("Could not read Codex sign-in file at {}.", path.display()))?;
    parse_codex_auth_json(&raw, path)
}

pub fn parse_codex_auth_json(raw: &str, path: &Path) -> Result<ResolvedCodexToken, String> {
    let trimmed = raw.trim_start_matches('\u{feff}');
    let data: Value = serde_json::from_str(trimmed)
        .map_err(|_| "Codex sign-in file contains invalid JSON.".to_string())?;
    let token = data
        .pointer("/tokens/access_token")
        .or_else(|| data.get("access_token"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.contains('\0'))
        .ok_or_else(|| "No ChatGPT access token found in that Codex sign-in file.".to_string())?;
    let jwt = parse_jwt_metadata(token);
    let expires_at = data
        .pointer("/tokens/expires_at")
        .or_else(|| data.get("expires_at"))
        .and_then(Value::as_i64)
        .or(jwt.expires_at);
    let plan_type = data
        .get("plan_type")
        .or_else(|| data.get("plan"))
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or(jwt.plan_type);
    Ok(ResolvedCodexToken {
        access_token: token.to_string(),
        auth_path: path.to_path_buf(),
        expires_at,
        account_email: jwt.email,
        plan_type,
    })
}

pub fn list_codex_instance_options(state: &AppState) -> Vec<VoiceCodexInstanceOption> {
    let Ok(store) = state.database() else {
        return Vec::new();
    };
    let Ok(cfg) = hub_config::load_config(&store, Some(&state.vault)) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for inst in cfg
        .instances
        .iter()
        .filter(|i| i.driver == ProviderDriverKind::Codex)
    {
        let resolved_env = hub_config::resolve_instance_env(inst, Some(&state.vault));
        let inherited = resolved_env
            .iter()
            .rev()
            .find(|(k, _)| k == "CODEX_HOME")
            .map(|(_, v)| v.as_str())
            .map(str::to_owned)
            .or_else(|| std::env::var("CODEX_HOME").ok());
        let layout = resolve_codex_home_layout(
            &inst.home_path,
            &inst.shadow_home_path,
            inherited.as_deref(),
        );
        let auth_path = layout
            .effective_home
            .unwrap_or(layout.shared_home)
            .join("auth.json");
        let connected = auth_path.is_file() && read_codex_auth_file(&auth_path).is_ok();
        out.push(VoiceCodexInstanceOption {
            id: inst.id.clone(),
            name: inst.effective_display_name().to_string(),
            auth_path: auth_path.to_string_lossy().into_owned(),
            connected,
        });
    }
    out
}

pub fn resolve_auth_candidates(
    state: &AppState,
    auth_source: &str,
    custom_auth_path: &str,
) -> Vec<(String, PathBuf)> {
    let source = auth_source.trim();
    let voice_path = voice_codex_auth_path(&state.data_dir);
    let instances = list_codex_instance_options(state);

    if source == "voice-codex" {
        return vec![("Voice Agent ChatGPT sign-in".into(), voice_path)];
    }
    if source == "default-codex" {
        return default_codex_auth_paths()
            .into_iter()
            .map(|p| ("System Codex (~/.codex)".into(), p))
            .collect();
    }
    if source == "custom" {
        let trimmed = custom_auth_path.trim();
        if !trimmed.is_empty() {
            return vec![("Custom Codex auth.json".into(), expand_tilde(trimmed))];
        }
        return Vec::new();
    }
    if let Some(inst_id) = source.strip_prefix("codex-instance:") {
        if let Some(inst) = instances.iter().find(|i| i.id == inst_id) {
            return vec![(
                format!("Connected agent ({})", inst.name),
                PathBuf::from(&inst.auth_path),
            )];
        }
        return Vec::new();
    }

    // "auto": prefer Voice Agent's own sign-in, then connected Codex accounts, then system ~/.codex.
    let mut candidates = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut push = |label: String, path: PathBuf| {
        if seen.insert(path.clone()) {
            candidates.push((label, path));
        }
    };
    push("Voice Agent ChatGPT sign-in".into(), voice_path);
    for inst in instances {
        push(
            format!("Connected agent ({})", inst.name),
            PathBuf::from(inst.auth_path),
        );
    }
    for path in default_codex_auth_paths() {
        push("System Codex (~/.codex)".into(), path);
    }
    candidates
}

pub fn inspect_auth_status(
    state: &AppState,
    auth_source: &str,
    custom_auth_path: &str,
    login_in_progress: bool,
) -> VoiceAgentAuthStatus {
    let codex_bin = resolve_codex_binary();
    let codex_instances = list_codex_instance_options(state);
    let candidates = resolve_auth_candidates(state, auth_source, custom_auth_path);

    for (label, path) in &candidates {
        if path.is_file() {
            if let Ok(resolved) = read_codex_auth_file(path) {
                let mut detail = format!("Connected via {label}");
                if let Some(email) = &resolved.account_email {
                    detail = format!("{email} · {label}");
                } else if let Some(plan) = &resolved.plan_type {
                    detail = format!("ChatGPT ({plan}) · {label}");
                }
                return VoiceAgentAuthStatus {
                    connected: true,
                    source_label: label.clone(),
                    auth_path: Some(path.to_string_lossy().into_owned()),
                    account_email: resolved.account_email,
                    plan_type: resolved.plan_type,
                    expires_at: resolved.expires_at,
                    codex_installed: codex_bin.is_some(),
                    codex_path: codex_bin.map(|p| p.to_string_lossy().into_owned()),
                    codex_instances,
                    login_in_progress,
                    detail,
                };
            }
        }
    }

    let detail = if codex_bin.is_none() {
        "Install the official Codex CLI (`codex`) or connect a Codex auth.json file.".into()
    } else if login_in_progress {
        "Finish signing in with ChatGPT in your browser…".into()
    } else {
        "Sign in with ChatGPT to enable cloud voice-to-text.".into()
    };

    VoiceAgentAuthStatus {
        connected: false,
        source_label: "Not connected".into(),
        auth_path: None,
        account_email: None,
        plan_type: None,
        expires_at: None,
        codex_installed: codex_bin.is_some(),
        codex_path: codex_bin.map(|p| p.to_string_lossy().into_owned()),
        codex_instances,
        login_in_progress,
        detail,
    }
}

/// Ask the official `codex app-server` under the given `CODEX_HOME` to read/refresh
/// its ChatGPT account session, then re-read `auth.json`.
pub async fn silent_refresh_codex_auth(auth_path: &Path) -> Result<ResolvedCodexToken, String> {
    let _guard = refresh_gate().lock().await;
    let bin = resolve_codex_binary().ok_or_else(|| {
        "Codex CLI not found. Reconnect ChatGPT in Settings → Voice Agent.".to_string()
    })?;
    let home = auth_path
        .parent()
        .ok_or_else(|| "Invalid Codex auth file path.".to_string())?;

    let mut cmd = tokio::process::Command::new(&bin);
    cmd.arg("app-server")
        .env("CODEX_HOME", home)
        .env_remove("OPENAI_API_KEY")
        .env_remove("CODEX_API_KEY")
        .env_remove("CODEX_ACCESS_TOKEN");

    let mut rpc = Rpc::spawn(cmd, "ChatGPT")?;
    let refresh_result = tokio::time::timeout(Duration::from_secs(15), async {
        rpc.call(
            "initialize",
            json!({
                "clientInfo": {
                    "name": "lm-code",
                    "title": "LM Code",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }),
        )
        .await?;
        let _ = rpc
            .send(json!({"jsonrpc": "2.0", "method": "initialized", "params": {}}))
            .await;
        // Request account info with token refresh enabled if supported.
        let _ = rpc
            .call("account/read", json!({"refreshToken": true}))
            .await
            .or(rpc.call("account/read", json!({})).await);
        Ok::<(), String>(())
    })
    .await;
    rpc.stop().await;

    if let Err(_) = refresh_result {
        return Err(
            "Timed out refreshing ChatGPT sign-in. Reconnect in Settings → Voice Agent.".into(),
        );
    }
    read_codex_auth_file(auth_path)
}

/// Obtain a usable ChatGPT dictation bearer token, silently refreshing via the
/// official `codex` CLI if the JWT is near expiry or `force_refresh` is true.
pub async fn get_valid_dictation_token(
    state: &AppState,
    auth_source: &str,
    custom_auth_path: &str,
    force_refresh: bool,
) -> Result<ResolvedCodexToken, String> {
    let candidates = resolve_auth_candidates(state, auth_source, custom_auth_path);
    let found = candidates
        .into_iter()
        .find_map(|(_, path)| {
            path.is_file()
                .then(|| read_codex_auth_file(&path).ok())
                .flatten()
        })
        .ok_or_else(|| {
            "Connect your ChatGPT sign-in in Settings → Voice Agent before using Voice Agent."
                .to_string()
        })?;

    let now_secs = crate::store::now() / 1000;
    let expiring = found
        .expires_at
        .is_some_and(|exp| exp <= now_secs.saturating_add(180));

    if force_refresh || expiring {
        match silent_refresh_codex_auth(&found.auth_path).await {
            Ok(refreshed) => return Ok(refreshed),
            Err(err) => {
                if force_refresh || found.expires_at.is_some_and(|exp| exp <= now_secs) {
                    return Err(err);
                }
            }
        }
    }

    Ok(found)
}

/// Launch official `codex login` into `<data_dir>/voice-codex` and watch for
/// `auth.json` to appear/update. Emits `lmcode://voice-agent-auth` on completion.
pub async fn start_codex_login(
    app: AppHandle,
    in_progress: Arc<std::sync::atomic::AtomicBool>,
) -> Result<String, String> {
    let bin = resolve_codex_binary().ok_or_else(|| {
        "Install the official Codex CLI (`codex`) first, then click Sign in with ChatGPT."
            .to_string()
    })?;

    if in_progress.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Ok("ChatGPT sign-in is already in progress. Finish in your browser.".into());
    }

    let data_dir = app.state::<AppState>().data_dir.clone();
    let home = voice_codex_home(&data_dir);
    let auth_path = voice_codex_auth_path(&data_dir);
    if let Err(err) = crate::provider_hub::process::prepare_account_dir(&home) {
        in_progress.store(false, std::sync::atomic::Ordering::SeqCst);
        return Err(err);
    }

    let before_mtime = std::fs::metadata(&auth_path)
        .and_then(|m| m.modified())
        .ok();

    let mut cmd = tokio::process::Command::new(&bin);
    cmd.arg("login")
        .env("CODEX_HOME", &home)
        .env_remove("OPENAI_API_KEY")
        .env_remove("CODEX_API_KEY")
        .env_remove("CODEX_ACCESS_TOKEN")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => {
            in_progress.store(false, std::sync::atomic::Ordering::SeqCst);
            return Err(format!("Could not launch `codex login`: {err}"));
        }
    };

    tokio::spawn(async move {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(300);
        let mut connected = false;
        loop {
            if tokio::time::Instant::now() >= deadline {
                let _ = child.kill().await;
                break;
            }
            if auth_path.is_file() {
                let changed = std::fs::metadata(&auth_path)
                    .and_then(|m| m.modified())
                    .ok()
                    != before_mtime;
                if changed && read_codex_auth_file(&auth_path).is_ok() {
                    connected = true;
                    break;
                }
            }
            match child.try_wait() {
                Ok(Some(_)) => {
                    if auth_path.is_file() && read_codex_auth_file(&auth_path).is_ok() {
                        connected = true;
                    }
                    break;
                }
                Ok(None) => tokio::time::sleep(Duration::from_millis(450)).await,
                Err(_) => break,
            }
        }
        in_progress.store(false, std::sync::atomic::Ordering::SeqCst);
        if connected {
            // Persist `voice-codex` if the user wasn't explicitly bound to a Connected Agent.
            if let Ok(store) = app.state::<AppState>().database() {
                if let Ok(mut cfg) = super::load_config(&store) {
                    if cfg.auth_source.is_empty()
                        || cfg.auth_source == "auto"
                        || cfg.auth_source == "voice-codex"
                    {
                        cfg.auth_source = "voice-codex".into();
                        let _ = super::save_config_only(&store, &cfg);
                    }
                }
            }
        }
        let status = super::current_auth_status(&app);
        let _ = app.emit("lmcode://voice-agent-auth", status);
    });

    Ok(
        "Browser opened for ChatGPT sign-in. LM Code will connect automatically once finished."
            .into(),
    )
}

pub fn disconnect_voice_codex(data_dir: &Path) -> Result<(), String> {
    let auth_path = voice_codex_auth_path(data_dir);
    if auth_path.exists() {
        std::fs::remove_file(&auth_path)
            .map_err(|e| format!("Could not remove Voice Agent sign-in: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_codex_auth_json_and_jwt_metadata() {
        let payload = json!({
            "exp": 1_900_000_000i64,
            "https://api.openai.com/profile": {"email": "dev@example.com"},
            "https://api.openai.com/auth": {"chatgpt_plan_type": "free"}
        });
        let encoded = URL_SAFE_NO_PAD.encode(payload.to_string().as_bytes());
        let jwt = format!("eyJhbGciOiJSUzI1NiJ9.{encoded}.sig");
        let auth_json = json!({
            "tokens": {
                "access_token": jwt,
                "refresh_token": "rt_dummy"
            }
        })
        .to_string();
        let parsed = parse_codex_auth_json(&auth_json, Path::new("/tmp/auth.json")).unwrap();
        assert_eq!(parsed.expires_at, Some(1_900_000_000));
        assert_eq!(parsed.account_email.as_deref(), Some("dev@example.com"));
        assert_eq!(parsed.plan_type.as_deref(), Some("free"));
    }

    #[test]
    fn rejects_missing_or_null_byte_tokens() {
        assert!(parse_codex_auth_json(r#"{"tokens":{}}"#, Path::new("/tmp/a.json")).is_err());
        assert!(parse_codex_auth_json(
            r#"{"tokens":{"access_token":"abc\u0000def"}}"#,
            Path::new("/tmp/a.json")
        )
        .is_err());
    }
}
