//! Antigravity (`agy`) provider driver.
//!
//! Matches T3 Code's `AntigravityDriver` architecture:
//! - Native Agent Client Protocol (ACP) JSON-RPC 2.0 over stdio (`agy acp --stdio`)
//! - Live discovery of `configOptions` (`model`, `thought_level`, `mode`) and
//!   `models.availableModels` with `agy models` stdout parser fallback
//! - Full multi-instance support: each Antigravity instance can point to its own
//!   `--gemini-dir` profile directory to keep separate Google accounts isolated
//! - Zero hardcoded model catalogs.

use crate::{
    chat::{ChatEvent, ToolStreamEvent},
    provider_hub::{
        config::save_external_session,
        drivers::claude::parse_claude_stream_event,
        process::{
            expand_tilde, extract_content_text, non_empty_str, probe_cli_version, read_json_line,
            resolve_binary, user_home_dir, wrap_stdio_command, write_json_line,
            DEFAULT_PROBE_TIMEOUT,
        },
        registry::{
            BoxFuture, DriverAuthCommand, DriverProbeOutput, NativeTurnContext, ProtocolTurnResult,
            ProviderDriver,
        },
        types::{
            CliInvocation, DriverDescriptor, DriverEnvFieldDescriptor, DriverFieldDescriptor,
            ExternalEvent, ProviderAuthStatus, ProviderDriverKind, ProviderInstanceConfig,
            ProviderModelInfo,
        },
    },
};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::BufReader, process::Command};

pub struct AntigravityDriver;

fn resolved_profile_dir(instance: &ProviderInstanceConfig) -> Option<PathBuf> {
    let trimmed = instance.home_path.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(expand_tilde(trimmed))
    }
}

fn paths_match(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => a == b,
    }
}

/// True when `profile_dir` points to an account-specific directory distinct from the
/// user's default `~/.gemini` folder. Isolated profiles must not share the host OS
/// keyring or `~/.config/antigravity` with the primary Google account.
fn is_isolated_profile(profile_dir: Option<&Path>) -> bool {
    let Some(dir) = profile_dir else {
        return false;
    };
    if let Some(home) = user_home_dir() {
        let default_gemini = home.join(".gemini");
        if paths_match(dir, &default_gemini) {
            return false;
        }
    }
    true
}

fn has_env_key(env: &[(String, String)], key: &str) -> bool {
    env.iter().any(|(k, _)| k == key)
}

/// Build effective environment variables for spawning `agy acp` for a given instance.
///
/// For isolated multi-account profiles (`--gemini-dir <account-dir>`), forces `agy acp`
/// to use file-based token storage inside `<account-dir>` instead of loading or
/// overwriting the primary account's token in the shared OS D-Bus keyring.
fn antigravity_profile_env(
    instance: &ProviderInstanceConfig,
    resolved_env: &[(String, String)],
) -> (Option<PathBuf>, Vec<(String, String)>, bool) {
    let profile_dir = resolved_profile_dir(instance);
    let isolated = is_isolated_profile(profile_dir.as_deref());
    let mut env = resolved_env.to_vec();

    if isolated {
        if let Some(dir) = profile_dir.as_deref() {
            let xdg_config = dir.join("xdg-config");
            let xdg_data = dir.join("xdg-data");
            let _ = std::fs::create_dir_all(&xdg_config);
            let _ = std::fs::create_dir_all(&xdg_data);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
                let _ =
                    std::fs::set_permissions(&xdg_config, std::fs::Permissions::from_mode(0o700));
                let _ = std::fs::set_permissions(&xdg_data, std::fs::Permissions::from_mode(0o700));
            }
            if !has_env_key(&env, "XDG_CONFIG_HOME") {
                env.push((
                    "XDG_CONFIG_HOME".into(),
                    xdg_config.to_string_lossy().into_owned(),
                ));
            }
            if !has_env_key(&env, "XDG_DATA_HOME") {
                env.push((
                    "XDG_DATA_HOME".into(),
                    xdg_data.to_string_lossy().into_owned(),
                ));
            }
            if !has_env_key(&env, "AGY_ACP_FORCE_FILE_STORAGE") {
                env.push(("AGY_ACP_FORCE_FILE_STORAGE".into(), "1".into()));
            }
            #[cfg(unix)]
            if !has_env_key(&env, "DBUS_SESSION_BUS_ADDRESS") {
                // Prevent `agy acp` from reading/overwriting the shared Linux Secret Service
                // keyring so each profile stores its OAuth token strictly inside `--gemini-dir`.
                env.push(("DBUS_SESSION_BUS_ADDRESS".into(), "disabled:".into()));
            }
        }
    }

    (profile_dir, env, isolated)
}

/// Parse ACP `session/new` response into live models (with thinking levels) and modes.
pub fn parse_acp_session_setup(result: &Value) -> (Vec<ProviderModelInfo>, Vec<String>) {
    let mut supported_efforts = Vec::new();
    let mut default_effort = None;
    let mut modes = Vec::new();

    if let Some(options) = result.get("configOptions").and_then(Value::as_array) {
        for opt in options {
            let id = opt.get("id").and_then(Value::as_str).unwrap_or("");
            let cat = opt.get("category").and_then(Value::as_str).unwrap_or("");
            if id == "thought_level" || cat == "thought_level" {
                default_effort = non_empty_str(opt.get("currentValue"));
                if let Some(entries) = opt.get("options").and_then(Value::as_array) {
                    for entry in entries {
                        if let Some(val) = non_empty_str(entry.get("value")) {
                            supported_efforts.push(val);
                        }
                    }
                }
            } else if id == "mode" || cat == "mode" {
                if let Some(entries) = opt.get("options").and_then(Value::as_array) {
                    for entry in entries {
                        if let Some(val) = non_empty_str(entry.get("value")) {
                            modes.push(val);
                        }
                    }
                }
            }
        }
    }

    if modes.is_empty() {
        if let Some(avail) = result
            .pointer("/modes/availableModes")
            .and_then(Value::as_array)
        {
            for m in avail {
                if let Some(id) = non_empty_str(m.get("id")) {
                    modes.push(id);
                }
            }
        }
    }

    let mut models = Vec::new();
    let mut seen = HashSet::new();
    let current_model = non_empty_str(result.pointer("/models/currentModelId"));

    // Prefer clean base models from `configOptions[id=model]` so thinking levels stay orthogonal.
    if let Some(options) = result.get("configOptions").and_then(Value::as_array) {
        for opt in options {
            if opt.get("id").and_then(Value::as_str) == Some("model")
                || opt.get("category").and_then(Value::as_str) == Some("model")
            {
                let cur = non_empty_str(opt.get("currentValue"));
                if let Some(entries) = opt.get("options").and_then(Value::as_array) {
                    for entry in entries {
                        let Some(id) = non_empty_str(entry.get("value")) else {
                            continue;
                        };
                        if !seen.insert(id.clone()) {
                            continue;
                        }
                        let name = non_empty_str(entry.get("name")).unwrap_or_else(|| id.clone());
                        let description =
                            non_empty_str(entry.get("description")).unwrap_or_default();
                        models.push(ProviderModelInfo {
                            id: id.clone(),
                            name,
                            description,
                            is_default: cur.as_deref() == Some(id.as_str()),
                            is_custom: false,
                            hidden: false,
                            supported_efforts: supported_efforts.clone(),
                            default_effort: default_effort.clone(),
                        });
                    }
                }
            }
        }
    }

    if models.is_empty() {
        if let Some(avail) = result
            .pointer("/models/availableModels")
            .and_then(Value::as_array)
        {
            for item in avail {
                let Some(id) = non_empty_str(item.get("modelId"))
                    .or_else(|| non_empty_str(item.get("id")))
                else {
                    continue;
                };
                if !seen.insert(id.clone()) {
                    continue;
                }
                let name = non_empty_str(item.get("name")).unwrap_or_else(|| id.clone());
                let description = non_empty_str(item.get("description")).unwrap_or_default();
                let is_default = current_model.as_deref() == Some(id.as_str());
                models.push(ProviderModelInfo {
                    id,
                    name,
                    description,
                    is_default,
                    is_custom: false,
                    hidden: false,
                    supported_efforts: supported_efforts.clone(),
                    default_effort: default_effort.clone(),
                });
            }
        }
    }

    if !models.is_empty() && !models.iter().any(|m| m.is_default) {
        models[0].is_default = true;
    }

    (models, modes)
}

/// Parse `agy models` stdout lines (`<slug>\t<Display Name>`).
pub fn parse_agy_models_output(stdout: &str) -> Vec<ProviderModelInfo> {
    let mut models = Vec::new();
    let mut seen = HashSet::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("Fetching ")
            || trimmed.starts_with("Available ")
            || trimmed.starts_with("Error")
        {
            continue;
        }
        let (slug, label) = if let Some((id, name)) = trimmed.split_once('\t') {
            (id.trim(), name.trim())
        } else if let Some((id, name)) = trimmed.split_once("  ") {
            (id.trim(), name.trim())
        } else {
            (trimmed, trimmed)
        };
        if !slug.is_empty() && !slug.contains(' ') && seen.insert(slug.to_string()) {
            models.push(ProviderModelInfo {
                id: slug.to_string(),
                name: if label.is_empty() {
                    slug.to_string()
                } else {
                    label.to_string()
                },
                description: String::new(),
                is_default: models.is_empty(),
                is_custom: false,
                hidden: false,
                supported_efforts: vec![
                    "low".into(),
                    "medium".into(),
                    "high".into(),
                    "xhigh".into(),
                ],
                default_effort: Some("high".into()),
            });
        }
    }
    models
}

fn pick_acp_permission_option(options: Option<&Value>, plan_only: bool) -> Option<String> {
    let items = options?.as_array()?;
    if plan_only {
        for opt in items {
            let kind = opt.get("kind").and_then(Value::as_str).unwrap_or("");
            if kind.starts_with("reject") {
                if let Some(id) = non_empty_str(opt.get("optionId")) {
                    return Some(id);
                }
            }
        }
        return None;
    }
    for preferred in ["allow_once", "allow_always"] {
        for opt in items {
            if opt.get("kind").and_then(Value::as_str) == Some(preferred) {
                if let Some(id) = non_empty_str(opt.get("optionId")) {
                    return Some(id);
                }
            }
        }
    }
    items
        .first()
        .and_then(|opt| non_empty_str(opt.get("optionId")))
}

/// Fallback parser for `agy --print --output-format stream-json` (supports both
/// Claude-compatible blocks and Gemini/Antigravity JSONL message frames).
pub fn parse_antigravity_stream_event(line: &str) -> Vec<ExternalEvent> {
    let claude = parse_claude_stream_event(line);
    if !claude.is_empty() {
        return claude;
    }
    parse_gemini_json_event(line)
}

pub fn parse_gemini_json_event(line: &str) -> Vec<ExternalEvent> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        return Vec::new();
    };
    let mut events = Vec::new();

    if let Some(session_id) = non_empty_str(val.get("session_id"))
        .or_else(|| non_empty_str(val.get("sessionId")))
        .or_else(|| non_empty_str(val.get("conversation_id")))
    {
        events.push(ExternalEvent::SessionId(session_id));
    }

    match val.get("type").and_then(Value::as_str).unwrap_or("") {
        "init" => {}
        "message" => {
            let role = val.get("role").and_then(Value::as_str).unwrap_or("");
            if role == "assistant" || role == "model" {
                let text = val
                    .get("content")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or_else(|| extract_content_text(val.get("content")));
                if !text.is_empty() {
                    let is_delta = val.get("delta").and_then(Value::as_bool).unwrap_or(true);
                    if is_delta {
                        events.push(ExternalEvent::TextDelta(text));
                    } else {
                        events.push(ExternalEvent::TextFinal(text));
                    }
                }
            }
        }
        "thought" | "reasoning" => {
            if let Some(text) = val
                .get("content")
                .or_else(|| val.get("text"))
                .and_then(Value::as_str)
            {
                if !text.is_empty() {
                    events.push(ExternalEvent::ReasoningDelta(text.to_string()));
                }
            }
        }
        "tool_use" => {
            let call_id = non_empty_str(val.get("tool_id"))
                .or_else(|| non_empty_str(val.get("id")))
                .unwrap_or_else(|| format!("agy-tool-{}", uuid::Uuid::new_v4()));
            let name = non_empty_str(val.get("tool_name"))
                .or_else(|| non_empty_str(val.get("name")))
                .unwrap_or_else(|| "tool".into());
            let args = val
                .get("parameters")
                .or_else(|| val.get("args"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            let command = non_empty_str(args.get("command"));
            events.push(ExternalEvent::ToolStarted {
                call_id,
                name,
                command,
                arguments: args,
            });
        }
        "tool_result" => {
            let call_id = non_empty_str(val.get("tool_id"))
                .or_else(|| non_empty_str(val.get("id")))
                .unwrap_or_else(|| "agy-tool".into());
            let status = val.get("status").and_then(Value::as_str).unwrap_or("success");
            let is_error = status != "success" && status != "ok";
            let output = val.get("output").map(|o| {
                o.as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| o.to_string())
            });
            let error = non_empty_str(val.pointer("/error/message"))
                .or_else(|| non_empty_str(val.get("error")))
                .or_else(|| if is_error { output.clone() } else { None });
            events.push(ExternalEvent::ToolFinished {
                call_id,
                exit_code: Some(if is_error { 1 } else { 0 }),
                output: (!is_error).then_some(output).flatten(),
                error,
            });
        }
        "result" => {
            if let Some(stats) = val.get("stats") {
                let input_tokens = stats
                    .get("input_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let output_tokens = stats
                    .get("output_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                if input_tokens > 0 || output_tokens > 0 {
                    events.push(ExternalEvent::Usage {
                        input_tokens,
                        output_tokens,
                    });
                }
            }
            if val.get("status").and_then(Value::as_str) == Some("error") {
                let msg = non_empty_str(val.pointer("/error/message"))
                    .or_else(|| non_empty_str(val.get("error")))
                    .unwrap_or_else(|| "Antigravity returned an error.".into());
                events.push(ExternalEvent::Error(msg));
            } else if let Some(response) = val.get("response").and_then(Value::as_str) {
                if !response.is_empty() {
                    events.push(ExternalEvent::TextFinal(response.to_string()));
                }
            }
            events.push(ExternalEvent::Done);
        }
        "error" => {
            let msg = non_empty_str(val.pointer("/error/message"))
                .or_else(|| non_empty_str(val.get("message")))
                .unwrap_or_else(|| "Antigravity error.".into());
            events.push(ExternalEvent::Error(msg));
        }
        _ => {}
    }

    events
}

fn fallback_auth_presence(
    profile_dir: Option<&Path>,
    _resolved_env: &[(String, String)],
) -> ProviderAuthStatus {
    // A stray env var or local profile directory is NOT proof of a live login.
    // Only the official `agy acp --stdio` protocol answer counts.
    let hint = if let Some(dir) = profile_dir {
        format!(
            "Could not confirm Antigravity login for profile `{}`. Click Authorize to sign in.",
            dir.display()
        )
    } else {
        "Could not confirm Antigravity login. Click Authorize or run `agy` to sign in.".into()
    };
    ProviderAuthStatus {
        status: "unauthenticated".into(),
        hint,
        ..Default::default()
    }
}

async fn probe_antigravity_acp(
    executable: &Path,
    cwd: &Path,
    profile_dir: Option<&Path>,
    env: &[(String, String)],
) -> Result<(Option<String>, ProviderAuthStatus, Vec<ProviderModelInfo>, Vec<String>), String> {
    let mut cmd = Command::new(executable);
    cmd.args(["acp", "--stdio"]);
    if let Some(dir) = profile_dir {
        cmd.arg("--gemini-dir").arg(dir);
    }
    for (k, v) in env {
        cmd.env(k, v);
    }
    cmd.current_dir(cwd);

    let mut child = wrap_stdio_command(cmd, false)
        .spawn()
        .map_err(|e| format!("Could not start agy acp: {e}"))?;
    let mut stdin = child.stdin().take().ok_or("agy stdin unavailable")?;
    let stdout = child.stdout().take().ok_or("agy stdout unavailable")?;
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();

    let run = async {
        write_json_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": 1,
                    "clientInfo": { "name": "locallm", "title": "LocalLM", "version": "0.1.0" },
                    "clientCapabilities": {
                        "fs": { "readTextFile": false, "writeTextFile": false },
                        "terminal": false
                    }
                }
            }),
        )
        .await?;

        let mut version = None;
        while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
            if msg.get("id").and_then(Value::as_i64) == Some(1) {
                version = non_empty_str(msg.pointer("/result/agentInfo/version"));
                break;
            }
        }

        write_json_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "session/new",
                "params": {
                    "cwd": cwd.to_string_lossy(),
                    "mcpServers": []
                }
            }),
        )
        .await?;

        let mut auth = ProviderAuthStatus::default();
        let mut models = Vec::new();
        let mut modes = Vec::new();
        while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
            if msg.get("id").and_then(Value::as_i64) == Some(2) {
                if let Some(res) = msg.get("result") {
                    let tier_name = non_empty_str(res.pointer("/_meta/antigravity/tier/name"));
                    let plan_label = tier_name.unwrap_or_else(|| "Google account".into());
                    let email = non_empty_str(res.pointer("/account/email"))
                        .or_else(|| non_empty_str(res.pointer("/_meta/antigravity/email")));
                    auth = ProviderAuthStatus {
                        status: "authenticated".into(),
                        email,
                        plan_label: Some(plan_label.clone()),
                        method: Some("google".into()),
                        hint: plan_label,
                    };
                    let (m, md) = parse_acp_session_setup(res);
                    models = m;
                    modes = md;
                } else if let Some(err) = msg.get("error") {
                    let message = non_empty_str(err.get("message")).unwrap_or_default();
                    let lower = message.to_ascii_lowercase();
                    if lower.contains("auth") || lower.contains("login") || lower.contains("sign") {
                        auth = ProviderAuthStatus {
                            status: "unauthenticated".into(),
                            hint: "Sign in with Google required.".into(),
                            ..Default::default()
                        };
                    }
                }
                break;
            }
        }
        Ok::<_, String>((version, auth, models, modes))
    };

    let result = tokio::time::timeout(DEFAULT_PROBE_TIMEOUT, run)
        .await
        .map_err(|_| "Antigravity ACP probe timed out.".to_string())?;
    let _ = child.start_kill();
    let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;
    result
}

async fn logout_antigravity_acp(
    executable: &Path,
    profile_dir: Option<&Path>,
    env: &[(String, String)],
) -> Result<String, String> {
    let mut cmd = Command::new(executable);
    cmd.args(["acp", "--stdio"]);
    if let Some(dir) = profile_dir {
        cmd.arg("--gemini-dir").arg(dir);
    }
    for (k, v) in env {
        cmd.env(k, v);
    }

    let mut child = wrap_stdio_command(cmd, false)
        .spawn()
        .map_err(|e| format!("Could not start agy acp for sign-out: {e}"))?;
    let mut stdin = child.stdin().take().ok_or("agy stdin unavailable")?;
    let stdout = child.stdout().take().ok_or("agy stdout unavailable")?;
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();

    let run = async {
        write_json_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": 1,
                    "clientInfo": { "name": "locallm", "title": "LocalLM", "version": "0.1.0" },
                    "clientCapabilities": {
                        "fs": { "readTextFile": false, "writeTextFile": false },
                        "terminal": false
                    }
                }
            }),
        )
        .await?;

        while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
            if msg.get("id").and_then(Value::as_i64) == Some(1) {
                break;
            }
        }

        write_json_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "logout",
                "params": {}
            }),
        )
        .await?;

        while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
            if msg.get("id").and_then(Value::as_i64) == Some(2) {
                if let Some(err) = msg.get("error") {
                    let detail = non_empty_str(err.get("message"))
                        .unwrap_or_else(|| "Antigravity sign-out failed.".into());
                    return Err(detail);
                }
                return Ok("Signed out of Antigravity.".to_string());
            }
        }
        Err("Antigravity ACP closed before confirming sign-out.".to_string())
    };

    let result = tokio::time::timeout(DEFAULT_PROBE_TIMEOUT, run)
        .await
        .map_err(|_| "Antigravity sign-out timed out.".to_string())?;
    let _ = child.start_kill();
    let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;
    result
}

async fn run_antigravity_acp_turn(
    ctx: NativeTurnContext<'_>,
) -> Result<ProtocolTurnResult, String> {
    let (profile_dir, effective_env, isolated) =
        antigravity_profile_env(ctx.instance, ctx.resolved_env);
    let mut cmd = Command::new(ctx.executable);
    cmd.args(["acp", "--stdio"]);
    if let Some(dir) = profile_dir.as_deref() {
        cmd.arg("--gemini-dir").arg(dir);
    }
    if matches!(
        ctx.approval_mode,
        "full-auto" | "bypassPermissions" | "bypass-permissions"
    ) {
        cmd.arg("--dangerously-skip-permissions");
    }
    cmd.args(&ctx.instance.launch_args);
    for (k, v) in &effective_env {
        cmd.env(k, v);
    }
    cmd.current_dir(ctx.cwd);

    let mut child = wrap_stdio_command(cmd, false)
        .spawn()
        .map_err(|e| format!("Could not start agy acp: {e}"))?;
    let mut stdin = child.stdin().take().ok_or("agy stdin unavailable")?;
    let stdout = child.stdout().take().ok_or("agy stdout unavailable")?;
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    let mut next_id: i64 = 1;

    let init_id = next_id;
    next_id += 1;
    write_json_line(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": init_id,
            "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "clientInfo": { "name": "locallm", "title": "LocalLM", "version": "0.1.0" },
                "clientCapabilities": {
                    "fs": { "readTextFile": false, "writeTextFile": false },
                    "terminal": false
                }
            }
        }),
    )
    .await?;

    let init_ok = tokio::time::timeout(Duration::from_secs(6), async {
        while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
            if msg.get("id").and_then(Value::as_i64) == Some(init_id) {
                return Ok::<bool, String>(msg.get("result").is_some());
            }
        }
        Ok(false)
    })
    .await
    .unwrap_or(Ok(false))?;

    if !init_ok {
        let _ = child.start_kill();
        if isolated {
            return Err(
                "Antigravity ACP failed to initialize for this isolated account profile.".into(),
            );
        }
        return Err("UNSUPPORTED_PROTOCOL".into());
    }

    let mut session_id: Option<String> = None;
    if let Some(saved_id) = ctx.resume_session_id.filter(|s| !s.trim().is_empty()) {
        let rid = next_id;
        next_id += 1;
        write_json_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": rid,
                "method": "session/resume",
                "params": {
                    "sessionId": saved_id.trim(),
                    "cwd": ctx.cwd.to_string_lossy(),
                    "mcpServers": []
                }
            }),
        )
        .await?;
        while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
            if msg.get("id").and_then(Value::as_i64) == Some(rid) {
                if msg.get("result").is_some() {
                    session_id = non_empty_str(msg.pointer("/result/sessionId"))
                        .or_else(|| Some(saved_id.trim().to_string()));
                }
                break;
            }
        }
    }

    if session_id.is_none() {
        let sid = next_id;
        next_id += 1;
        write_json_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": sid,
                "method": "session/new",
                "params": {
                    "cwd": ctx.cwd.to_string_lossy(),
                    "mcpServers": []
                }
            }),
        )
        .await?;
        while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
            if msg.get("id").and_then(Value::as_i64) == Some(sid) {
                if let Some(err) = msg.get("error") {
                    let detail = non_empty_str(err.get("message"))
                        .unwrap_or_else(|| "Antigravity could not start session.".into());
                    let _ = child.start_kill();
                    return Err(detail);
                }
                session_id = non_empty_str(msg.pointer("/result/sessionId"));
                break;
            }
        }
    }

    let Some(active_session_id) = session_id else {
        let _ = child.start_kill();
        return Err("Antigravity ACP did not return a session ID.".into());
    };
    if let Ok(store) = ctx.state.database() {
        let _ = save_external_session(
            &store,
            ctx.conversation_id,
            &ctx.instance.id,
            Some(&active_session_id),
        );
    }

    if let Some(m) = ctx.model.filter(|s| !s.trim().is_empty()) {
        let cfg_id = next_id;
        next_id += 1;
        write_json_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": cfg_id,
                "method": "session/set_config_option",
                "params": {
                    "sessionId": active_session_id,
                    "configId": "model",
                    "value": m.trim()
                }
            }),
        )
        .await?;
        let cfg_ok = tokio::time::timeout(Duration::from_secs(4), async {
            while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
                if msg.get("id").and_then(Value::as_i64) == Some(cfg_id) {
                    return Ok::<bool, String>(msg.get("error").is_none());
                }
            }
            Ok(false)
        })
        .await
        .unwrap_or(Ok(false))
        .unwrap_or(false);

        if !cfg_ok {
            let mid = next_id;
            next_id += 1;
            write_json_line(
                &mut stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "id": mid,
                    "method": "session/set_model",
                    "params": { "sessionId": active_session_id, "modelId": m.trim() }
                }),
            )
            .await?;
            let _ = tokio::time::timeout(Duration::from_secs(4), async {
                while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
                    if msg.get("id").and_then(Value::as_i64) == Some(mid) {
                        break;
                    }
                }
                Ok::<(), String>(())
            })
            .await;
        }
    }

    if let Some(eff) = ctx.effort.filter(|s| !s.trim().is_empty()) {
        let eid = next_id;
        next_id += 1;
        write_json_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": eid,
                "method": "session/set_config_option",
                "params": {
                    "sessionId": active_session_id,
                    "configId": "thought_level",
                    "value": eff.trim()
                }
            }),
        )
        .await?;
        let _ = tokio::time::timeout(Duration::from_secs(4), async {
            while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
                if msg.get("id").and_then(Value::as_i64) == Some(eid) {
                    break;
                }
            }
            Ok::<(), String>(())
        })
        .await;
    }

    let acp_mode = match ctx.approval_mode {
        "plan" | "read-only" => "plan",
        "auto-edit" | "accept-edits" | "acceptEdits" => "accept-edits",
        "default" | "ask" | "" => "default",
        "auto" | "full-auto" | "bypassPermissions" | "bypass-permissions" | "dontAsk" => "auto",
        other => other,
    };
    let mode_req = next_id;
    next_id += 1;
    write_json_line(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": mode_req,
            "method": "session/set_mode",
            "params": { "sessionId": active_session_id, "modeId": acp_mode }
        }),
    )
    .await?;
    let _ = tokio::time::timeout(Duration::from_secs(4), async {
        while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
            if msg.get("id").and_then(Value::as_i64) == Some(mode_req) {
                break;
            }
        }
        Ok::<(), String>(())
    })
    .await;

    let prompt_id = next_id;
    write_json_line(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": prompt_id,
            "method": "session/prompt",
            "params": {
                "sessionId": active_session_id,
                "prompt": [{ "type": "text", "text": ctx.prompt }]
            }
        }),
    )
    .await?;

    let mut answer = String::new();
    let mut reasoning = String::new();
    let mut cancelled = false;
    let mut turn_error: Option<String> = None;
    let activity = format!("Running {}…", ctx.instance.effective_display_name());

    loop {
        if *ctx.cancellation.borrow() {
            cancelled = true;
            let _ = write_json_line(
                &mut stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/cancel",
                    "params": { "sessionId": active_session_id }
                }),
            )
            .await;
            let _ = child.start_kill();
            break;
        }

        let next_msg = tokio::select! {
            biased;
            _ = ctx.cancellation.changed() => {
                cancelled = true;
                let _ = write_json_line(
                    &mut stdin,
                    &json!({
                        "jsonrpc": "2.0",
                        "method": "session/cancel",
                        "params": { "sessionId": active_session_id }
                    }),
                ).await;
                let _ = child.start_kill();
                break;
            }
            res = read_json_line(&mut reader, &mut buf) => res,
        };

        let Some(msg) = next_msg? else {
            break;
        };

        if msg.get("id").and_then(Value::as_i64) == Some(prompt_id) {
            if let Some(err) = msg.get("error") {
                turn_error = Some(
                    non_empty_str(err.get("message"))
                        .unwrap_or_else(|| "Antigravity prompt failed.".into()),
                );
            }
            break;
        }

        if msg.get("id").is_some()
            && msg.get("method").and_then(Value::as_str) == Some("session/request_permission")
        {
            let req_id = msg.get("id").cloned().unwrap_or(json!(0));
            let chosen = pick_acp_permission_option(
                msg.pointer("/params/options"),
                matches!(ctx.approval_mode, "plan" | "read-only"),
            );
            let outcome = match chosen {
                Some(option_id) => json!({ "outcome": "selected", "optionId": option_id }),
                None => json!({ "outcome": "cancelled" }),
            };
            let _ = write_json_line(
                &mut stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": { "outcome": outcome }
                }),
            )
            .await;
            continue;
        }

        if msg.get("method").and_then(Value::as_str) == Some("session/update") {
            let update = msg.pointer("/params/update").unwrap_or(&Value::Null);
            let kind = update
                .get("sessionUpdate")
                .and_then(Value::as_str)
                .unwrap_or("");
            match kind {
                "agent_message_chunk" => {
                    if let Some(text) = update.pointer("/content/text").and_then(Value::as_str) {
                        if !text.is_empty() {
                            answer.push_str(text);
                            *ctx.seq += 1;
                            let _ = ctx.channel.send(ChatEvent::new(
                                ctx.run,
                                Some("external_harness"),
                                *ctx.seq,
                                &activity,
                                ctx.assistant_id,
                                text,
                                "",
                                None,
                                None,
                            ));
                            if let Ok(store) = ctx.state.database() {
                                let _ = store.update_message(
                                    ctx.assistant_id,
                                    &answer,
                                    &reasoning,
                                    "streaming",
                                );
                            }
                        }
                    }
                }
                "agent_thought_chunk" => {
                    if let Some(text) = update.pointer("/content/text").and_then(Value::as_str) {
                        if !text.is_empty() {
                            reasoning.push_str(text);
                            *ctx.seq += 1;
                            let _ = ctx.channel.send(ChatEvent::new(
                                ctx.run,
                                Some("external_harness"),
                                *ctx.seq,
                                &format!("{} is thinking…", ctx.instance.effective_display_name()),
                                ctx.assistant_id,
                                "",
                                text,
                                None,
                                None,
                            ));
                        }
                    }
                }
                "tool_call" => {
                    let call_id = non_empty_str(update.get("toolCallId"))
                        .unwrap_or_else(|| format!("agy-tool-{}", uuid::Uuid::new_v4()));
                    let title = non_empty_str(update.get("title"))
                        .or_else(|| non_empty_str(update.get("kind")))
                        .unwrap_or_else(|| "tool".into());
                    let raw_input = update.get("rawInput").cloned().unwrap_or_else(|| json!({}));
                    let cmd_str = non_empty_str(raw_input.get("command"))
                        .or_else(|| non_empty_str(raw_input.get("CommandLine")));
                    *ctx.seq += 1;
                    let mut ev = ChatEvent::new(
                        ctx.run,
                        Some("external_tool"),
                        *ctx.seq,
                        &format!("{}: {title}", ctx.instance.effective_display_name()),
                        ctx.assistant_id,
                        "",
                        "",
                        None,
                        None,
                    );
                    ev.state = Some("ExecutingTools".into());
                    ev.tool_stream = Some(ToolStreamEvent::Started {
                        tool_call_id: call_id,
                        tool_name: title,
                        command: cmd_str,
                        language: None,
                        cwd: Some(ctx.cwd.to_string_lossy().into_owned()),
                        arguments: raw_input,
                    });
                    let _ = ctx.channel.send(ev);
                }
                "tool_call_update" => {
                    let call_id = non_empty_str(update.get("toolCallId"))
                        .unwrap_or_else(|| "agy-tool".into());
                    let status = update.get("status").and_then(Value::as_str).unwrap_or("");
                    if let Some(output) = non_empty_str(update.pointer("/rawOutput/combinedOutput"))
                        .or_else(|| non_empty_str(update.pointer("/rawOutput/stdout")))
                    {
                        *ctx.seq += 1;
                        let mut out_ev = ChatEvent::new(
                            ctx.run,
                            Some("external_tool"),
                            *ctx.seq,
                            &activity,
                            ctx.assistant_id,
                            "",
                            "",
                            None,
                            None,
                        );
                        out_ev.tool_stream = Some(ToolStreamEvent::OutputChunk {
                            tool_call_id: call_id.clone(),
                            stream: "stdout".into(),
                            chunk: output,
                        });
                        let _ = ctx.channel.send(out_ev);
                    }
                    if matches!(status, "completed" | "failed") {
                        *ctx.seq += 1;
                        let mut fin_ev = ChatEvent::new(
                            ctx.run,
                            Some("external_tool"),
                            *ctx.seq,
                            &activity,
                            ctx.assistant_id,
                            "",
                            "",
                            None,
                            None,
                        );
                        fin_ev.tool_stream = Some(ToolStreamEvent::Finished {
                            tool_call_id: call_id,
                            exit_code: Some(if status == "failed" { 1 } else { 0 }),
                            duration_ms: ctx.started.elapsed().as_millis(),
                            error: (status == "failed").then(|| "Tool call failed".into()),
                        });
                        let _ = ctx.channel.send(fin_ev);
                    }
                }
                _ => {}
            }
        }
    }

    let _ = child.start_kill();
    let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;

    Ok(ProtocolTurnResult {
        answer,
        reasoning,
        session_id: Some(active_session_id),
        cancelled,
        error: turn_error,
    })
}

impl ProviderDriver for AntigravityDriver {
    fn kind(&self) -> ProviderDriverKind {
        ProviderDriverKind::Antigravity
    }

    fn descriptor(&self) -> DriverDescriptor {
        DriverDescriptor {
            kind: ProviderDriverKind::Antigravity,
            display_name: "Antigravity".into(),
            short_description: "Google Antigravity CLI over native ACP with multi-account profile support.".into(),
            protocol_label: "ACP".into(),
            default_binary: "agy".into(),
            default_home_dir: "~/.gemini".into(),
            supports_multiple_instances: true,
            supports_shadow_home: false,
            supports_in_app_auth: true,
            featured: true,
            safety_note: "Connects to the official `agy` CLI over ACP (`agy acp --stdio`) using your own Google/Antigravity sign-in. Never extracts or reuses private OAuth tokens. Never spoofs client IDs, user-agents or OAuth apps, and never reads tokens from other apps.".into(),
            runtime_fields: vec![
                DriverFieldDescriptor {
                    key: "binaryPath".into(),
                    label: "Binary path".into(),
                    description: "Path to the Antigravity (`agy`) binary used by this instance.".into(),
                    placeholder: "agy".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "homePath".into(),
                    label: "Profile directory (--gemini-dir)".into(),
                    description: "Account-specific Antigravity directory so multiple Google accounts stay separate.".into(),
                    placeholder: "~/.gemini".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "launchArgs".into(),
                    label: "Launch arguments".into(),
                    description: "Additional CLI arguments passed to `agy acp` on session start.".into(),
                    placeholder: "Optional".into(),
                    control: "args".into(),
                    options: Vec::new(),
                },
            ],
            env_fields: vec![DriverEnvFieldDescriptor {
                name: "GEMINI_API_KEY".into(),
                label: "Gemini API key".into(),
                description: "Optional. Overrides Google account sign-in when using API key billing.".into(),
                placeholder: "AIza...".into(),
                sensitive: true,
            }],
        }
    }

    fn probe<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        resolved_env: &'a [(String, String)],
        probe_cwd: &'a Path,
    ) -> BoxFuture<'a, DriverProbeOutput> {
        Box::pin(async move {
            let mut out = DriverProbeOutput {
                supported_modes: vec![
                    "default".into(),
                    "plan".into(),
                    "accept-edits".into(),
                    "auto".into(),
                ],
                ..Default::default()
            };
            if !instance.enabled {
                out.auth = ProviderAuthStatus {
                    status: "unknown".into(),
                    hint: "Disabled in Providers settings.".into(),
                    ..Default::default()
                };
                return out;
            }
            let (profile_dir, effective_env, isolated) =
                antigravity_profile_env(instance, resolved_env);
            let resolved = resolve_binary(Some("agy"), &instance.binary_path);
            out.installed = resolved.is_some();
            out.resolved_path = resolved.clone();

            let Some(bin) = resolved else {
                out.auth = ProviderAuthStatus {
                    status: "not_installed".into(),
                    hint: "Install Antigravity CLI (`agy`) or set Binary path.".into(),
                    ..Default::default()
                };
                return out;
            };

            match probe_antigravity_acp(&bin, probe_cwd, profile_dir.as_deref(), &effective_env)
                .await
            {
                Ok((ver, auth, models, modes)) => {
                    out.version = ver;
                    out.auth = auth;
                    out.models = models;
                    if !modes.is_empty() {
                        out.supported_modes = modes;
                    }
                }
                Err(_) => {
                    out.auth = fallback_auth_presence(profile_dir.as_deref(), &effective_env);
                }
            }

            if out.version.is_none() {
                match probe_cli_version(&bin, &effective_env, &[]).await {
                    Ok(v) => out.version = Some(v),
                    Err(err) => out.error = Some(err),
                }
            }

            // `agy models` does not support `--gemini-dir`, so only use it as a fallback for the
            // default `~/.gemini` profile to avoid ever leaking models from another account.
            if !isolated && out.models.is_empty() && out.auth.is_authenticated() {
                let mut cmd = Command::new(&bin);
                cmd.arg("models");
                for (k, v) in &effective_env {
                    cmd.env(k, v);
                }
                cmd.stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                if let Ok(Ok(res)) = tokio::time::timeout(Duration::from_secs(6), cmd.output()).await
                {
                    out.models = parse_agy_models_output(&String::from_utf8_lossy(&res.stdout));
                }
            }

            out
        })
    }

    fn build_cli_invocation(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
        prompt: &str,
        cwd: &Path,
        resume_session_id: Option<&str>,
    ) -> Result<CliInvocation, String> {
        if !instance.enabled {
            return Err(format!(
                "{} provider is disabled in Providers settings.",
                instance.effective_display_name()
            ));
        }
        let executable = resolve_binary(Some("agy"), &instance.binary_path).ok_or_else(|| {
            "Antigravity CLI (`agy`) was not found. Install it or set Binary path in Settings → Providers."
                .to_string()
        })?;
        let (_, effective_env, _) = antigravity_profile_env(instance, resolved_env);

        let mut args = vec![
            "--output-format".into(),
            "stream-json".into(),
            "--print".into(),
            prompt.to_string(),
        ];
        if let Some(session_id) = resume_session_id.filter(|s| !s.trim().is_empty()) {
            args.push("--resume".into());
            args.push(session_id.trim().to_string());
        }
        if !instance.model.trim().is_empty() {
            args.push("--model".into());
            args.push(instance.model.trim().to_string());
        }
        if !instance.reasoning_effort.trim().is_empty() {
            args.push("--effort".into());
            args.push(instance.reasoning_effort.trim().to_string());
        }
        match instance.approval_mode.as_str() {
            "plan" | "read-only" => {
                args.push("--mode".into());
                args.push("plan".into());
            }
            "auto-edit" | "accept-edits" | "acceptEdits" => {
                args.push("--mode".into());
                args.push("accept-edits".into());
            }
            "full-auto" | "bypassPermissions" | "bypass-permissions" | "dontAsk" => {
                args.push("--dangerously-skip-permissions".into());
            }
            "auto" => {
                args.push("--mode".into());
                args.push("auto".into());
            }
            _ => {}
        }
        args.extend(instance.launch_args.iter().cloned());

        Ok(CliInvocation {
            executable,
            args,
            env_vars: effective_env,
            env_removals: Vec::new(),
            stdin_prompt: None,
            cwd: cwd.to_path_buf(),
        })
    }

    fn run_native_turn<'a>(
        &'a self,
        ctx: NativeTurnContext<'a>,
    ) -> Option<BoxFuture<'a, Result<ProtocolTurnResult, String>>> {
        Some(Box::pin(run_antigravity_acp_turn(ctx)))
    }

    fn parse_stream_line(&self, line: &str) -> Vec<ExternalEvent> {
        parse_antigravity_stream_event(line)
    }

    fn build_login_command(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Result<DriverAuthCommand, String> {
        let executable = resolve_binary(Some("agy"), &instance.binary_path)
            .ok_or_else(|| "Antigravity CLI (`agy`) was not found on PATH.".to_string())?;
        let (profile_dir, effective_env, _) = antigravity_profile_env(instance, resolved_env);
        let mut args = vec!["acp".to_string()];
        if let Some(dir) = profile_dir.as_deref() {
            args.push("--gemini-dir".into());
            args.push(dir.to_string_lossy().into_owned());
        }
        args.push("--login".into());
        let display_command = format!("{} {}", executable.display(), args.join(" "));
        Ok(DriverAuthCommand {
            executable,
            args,
            env_vars: effective_env,
            env_removals: Vec::new(),
            display_command,
            requires_tty: false,
            accepts_stdin: true,
            input_prompt: Some("Paste the authorization code or callback URL from your browser".into()),
            suppress_auto_browser: true,
        })
    }

    fn run_logout<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        resolved_env: &'a [(String, String)],
    ) -> Option<BoxFuture<'a, Result<String, String>>> {
        Some(Box::pin(async move {
            let executable = resolve_binary(Some("agy"), &instance.binary_path)
                .ok_or_else(|| "Antigravity CLI (`agy`) was not found on PATH.".to_string())?;
            let (profile_dir, effective_env, _) = antigravity_profile_env(instance, resolved_env);
            logout_antigravity_acp(&executable, profile_dir.as_deref(), &effective_env).await
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_agy_models_output_dynamically() {
        let out = "Fetching available models...\ngemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)\n";
        let models = parse_agy_models_output(out);
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "gemini-4-hydrogen-high");
        assert!(models[0].is_default);
        assert_eq!(models[1].name, "Gemini 4 Hydrogen (XHigh)");
    }

    #[tokio::test]
    async fn missing_antigravity_binary_returns_zero_models() {
        let driver = AntigravityDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.binary_path = "/nonexistent/agy".into();
        let out = driver.probe(&inst, &[], Path::new(".")).await;
        assert!(!out.installed);
        assert!(out.models.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn isolated_antigravity_login_uses_acp_login_and_isolates_keyring_env() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake_bin = temp.path().join("agy");
        std::fs::write(&fake_bin, "#!/bin/sh\nexit 0\n").unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let profile_dir = temp.path().join("account-2");
        let driver = AntigravityDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.id = "antigravity-2".into();
        inst.binary_path = fake_bin.to_string_lossy().into_owned();
        inst.home_path = profile_dir.to_string_lossy().into_owned();

        let cmd = driver.build_login_command(&inst, &[]).unwrap();
        assert_eq!(
            cmd.args,
            vec![
                "acp".to_string(),
                "--gemini-dir".to_string(),
                profile_dir.to_string_lossy().into_owned(),
                "--login".to_string(),
            ]
        );
        assert!(
            !cmd.requires_tty,
            "Antigravity login must run in-app so users can copy the link and paste the auth code"
        );
        assert!(cmd.accepts_stdin);
        assert!(cmd.suppress_auto_browser);
        assert!(cmd.input_prompt.is_some());
        assert!(
            cmd.env_vars
                .iter()
                .any(|(k, v)| k == "DBUS_SESSION_BUS_ADDRESS" && v == "disabled:"),
            "isolated Antigravity profile must disable shared D-Bus keyring access"
        );
        assert!(
            cmd.env_vars
                .iter()
                .any(|(k, v)| k == "XDG_CONFIG_HOME" && v.starts_with(&profile_dir.to_string_lossy().into_owned())),
            "isolated Antigravity profile must isolate XDG_CONFIG_HOME"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn antigravity_probe_extracts_tier_and_logout_invokes_acp_logout_rpc() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake_bin = temp.path().join("agy-mock");
        let logout_marker = temp.path().join("logged-out");
        std::fs::write(
            &fake_bin,
            format!(
                r#"#!/bin/sh
if [ "$1" = "acp" ] && [ "$2" = "--stdio" ]; then
  if [ "$DBUS_SESSION_BUS_ADDRESS" != "disabled:" ]; then
    echo '{{"jsonrpc":"2.0","id":1,"error":{{"code":-1,"message":"leaked dbus"}}}}'
    exit 1
  fi
  while IFS= read -r line; do
    case "$line" in
      *'"method":"initialize"'*)
        echo '{{"jsonrpc":"2.0","id":1,"result":{{"agentInfo":{{"version":"1.5.24"}}}}}}'
        ;;
      *'"method":"session/new"'*)
        echo '{{"jsonrpc":"2.0","id":2,"result":{{"sessionId":"s1","_meta":{{"antigravity":{{"tier":{{"name":"Google AI Pro · Trial"}}}}}},"configOptions":[{{"id":"model","currentValue":"gemini-4-neon","options":[{{"value":"gemini-4-neon","name":"Gemini 4 Neon"}}]}}],"models":{{"availableModels":[]}}}}}}'
        ;;
      *'"method":"logout"'*)
        touch "{}"
        echo '{{"jsonrpc":"2.0","id":2,"result":{{}}}}'
        exit 0
        ;;
    esac
  done
fi
"#,
                logout_marker.display()
            ),
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let profile_dir = temp.path().join("isolated-account");
        let driver = AntigravityDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.id = "antigravity-2".into();
        inst.binary_path = fake_bin.to_string_lossy().into_owned();
        inst.home_path = profile_dir.to_string_lossy().into_owned();

        let probed = driver.probe(&inst, &[], temp.path()).await;
        assert!(probed.installed);
        assert!(probed.auth.is_authenticated());
        assert_eq!(
            probed.auth.plan_label.as_deref(),
            Some("Google AI Pro · Trial")
        );
        assert_eq!(probed.models.len(), 1);
        assert_eq!(probed.models[0].id, "gemini-4-neon");

        let logout_msg = driver.run_logout(&inst, &[]).unwrap().await.unwrap();
        assert!(logout_msg.contains("Signed out"));
        assert!(logout_marker.exists(), "ACP logout RPC must have been called");
    }

    #[cfg(unix)]
    #[test]
    fn default_antigravity_login_uses_acp_login_without_disabling_keyring() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake_bin = temp.path().join("agy");
        std::fs::write(&fake_bin, "#!/bin/sh\nexit 0\n").unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let driver = AntigravityDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.binary_path = fake_bin.to_string_lossy().into_owned();
        inst.home_path.clear();

        let cmd = driver.build_login_command(&inst, &[]).unwrap();
        assert_eq!(cmd.args, vec!["acp".to_string(), "--login".to_string()]);
        assert!(!cmd.requires_tty);
        assert!(
            !cmd.env_vars
                .iter()
                .any(|(k, _)| k == "DBUS_SESSION_BUS_ADDRESS"),
            "default ~/.gemini instance must keep standard keyring access"
        );
    }

    #[test]
    fn parses_antigravity_four_acp_modes_and_maps_cli_flags() {
        let setup = json!({
            "configOptions": [{
                "id": "mode",
                "currentValue": "default",
                "options": [
                    { "value": "default", "name": "Default" },
                    { "value": "accept-edits", "name": "Accept Edits" },
                    { "value": "auto", "name": "Auto" },
                    { "value": "plan", "name": "Plan" }
                ]
            }]
        });
        let (_models, modes) = parse_acp_session_setup(&setup);
        assert_eq!(modes, vec!["default", "accept-edits", "auto", "plan"]);

        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake_bin = temp.path().join("agy");
        std::fs::write(&fake_bin, "#!/bin/sh\nexit 0\n").unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let driver = AntigravityDriver;
        for (mode, expected_args) in [
            ("plan", vec!["--mode", "plan"]),
            ("accept-edits", vec!["--mode", "accept-edits"]),
            ("auto-edit", vec!["--mode", "accept-edits"]),
            ("auto", vec!["--mode", "auto"]),
            ("full-auto", vec!["--dangerously-skip-permissions"]),
        ] {
            let mut inst =
                ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
            inst.binary_path = fake_bin.to_string_lossy().into_owned();
            inst.approval_mode = mode.into();
            let inv = driver
                .build_cli_invocation(&inst, &[], "hi", temp.path(), None)
                .unwrap();
            for flag in expected_args {
                assert!(
                    inv.args.iter().any(|a| a == flag),
                    "expected {flag} in {:?} for mode {mode}",
                    inv.args
                );
            }
        }
    }
}
