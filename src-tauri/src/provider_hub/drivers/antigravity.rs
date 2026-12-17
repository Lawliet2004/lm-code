//! Antigravity (`agy`) provider driver.
//!
//! Matches T3 Code's `AntigravityDriver` architecture:
//! - Native Agent Client Protocol (ACP) JSON-RPC 2.0 over stdio (`agy acp --stdio`)
//! - Live discovery of `configOptions` (`model`, `thought_level`, `mode`) and
//!   `models.availableModels`
//! - Full multi-instance support: each Antigravity instance can point to its own
//!   `--gemini-dir` profile directory to keep separate Google accounts isolated
//! - Zero hardcoded model catalogs.

use super::native::{input, require_model, Rpc, Turn};
use crate::provider_hub::{
    process::{expand_tilde, non_empty_str, probe_cli_version, resolve_binary, user_home_dir},
    registry::{
        BoxFuture, DriverAuthCommand, DriverProbeOutput, NativeTurnContext, ProtocolTurnResult,
        ProviderDriver,
    },
    types::{
        AccountVerification, CliInvocation, DriverDescriptor, DriverEnvFieldDescriptor, DriverFieldDescriptor,
        ProviderAuthStatus, ProviderDriverKind, ProviderInstanceConfig, ProviderModelInfo,
    },
};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;

pub struct AntigravityDriver;

const AUTH_ENV: &[&str] = &["GEMINI_API_KEY", "AGY_ADC_AUTH"];
/// Antigravity ACP cold start can include a Google OAuth token refresh over slow links;
/// killing the process at 15s cancels the refresh mid-flight and can look like a sign-out.
const ANTIGRAVITY_PROBE_TIMEOUT: Duration = Duration::from_secs(45);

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

fn default_keyring_unavailable() -> bool {
    #[cfg(target_os = "linux")]
    {
        if let Some(home) = user_home_dir() {
            let gemini = home.join(".gemini");
            return gemini
                .join("antigravity-cli/cache/antigravity-keyring-unavailable")
                .is_file()
                || gemini
                    .join("cache/antigravity-keyring-unavailable")
                    .is_file();
        }
    }
    false
}

/// The ACP data path alone does not isolate the Linux Secret Service. Each
/// profile also needs its own credential scope and no shared session bus.
fn antigravity_profile_env(
    instance: &ProviderInstanceConfig,
    resolved_env: &[(String, String)],
) -> (Option<PathBuf>, Vec<(String, String)>, bool) {
    let profile = resolved_profile_dir(instance);
    let isolated = is_isolated_profile(profile.as_deref());
    let mut env = resolved_env.to_vec();
    if let Some(dir) = profile.as_ref().filter(|_| isolated) {
        for (key, value) in [
            ("HOME", dir.join("cli-home").to_string_lossy().into_owned()),
            (
                "XDG_CONFIG_HOME",
                dir.join("xdg-config").to_string_lossy().into_owned(),
            ),
            (
                "XDG_DATA_HOME",
                dir.join("xdg-data").to_string_lossy().into_owned(),
            ),
            ("AGY_ACP_FORCE_FILE_STORAGE", "1".into()),
            ("DBUS_SESSION_BUS_ADDRESS", "disabled:".into()),
        ] {
            env.retain(|(name, _)| name != key);
            env.push((key.into(), value));
        }
    } else if default_keyring_unavailable()
        && !env.iter().any(|(name, _)| name == "AGY_ACP_FORCE_FILE_STORAGE")
    {
        // Avoid hourly keyring-vs-file flip-flops on Linux hosts where the OS keyring
        // has already timed out, without disabling standard D-Bus access for `~/.gemini`.
        env.push(("AGY_ACP_FORCE_FILE_STORAGE".into(), "1".into()));
    }
    (profile, env, isolated)
}

// Interactive agy has no --gemini-dir, and recent ACP versions also look
// under HOME during silent sign-in. Both clients must resolve the same CLI
// directory, without copying credentials or exposing the default profile.
#[cfg(target_os = "linux")]
fn prepare_cli_home(profile: &Path) -> Result<(), String> {
    let home = profile.join("cli-home");
    let root = home.join(".gemini");
    let target = profile.join("antigravity-cli");
    for path in [&home, &root, &target] {
        if path.is_symlink() {
            return Err("Antigravity profile directories cannot be symlinks.".into());
        }
        crate::provider_hub::process::prepare_account_dir(path)?;
    }
    let link = root.join("antigravity-cli");
    if let Err(error) = std::os::unix::fs::symlink(&target, &link) {
        if error.kind() != std::io::ErrorKind::AlreadyExists || !link.is_symlink()
            || !paths_match(&link, &target) {
            return Err(format!("Cannot isolate the Antigravity CLI profile: {error}"));
        }
    }
    Ok(())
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

    // An explicit config list is authoritative, including an empty list.
    // Older agents only provide models.availableModels. Both forms are scoped
    // to this exact session, unlike a separate `agy models` invocation.
    let option = result["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|opt| opt["id"] == "model" || opt["category"] == "model");
    let (entries, current) = if let Some(opt) = option {
        (&opt["options"], non_empty_str(opt.get("currentValue")))
    } else {
        (
            &result["models"]["availableModels"],
            non_empty_str(result.pointer("/models/currentModelId")),
        )
    };
    let mut models = Vec::new();
    let mut seen = HashSet::new();
    let visible = |entry: &Value| {
        entry["hidden"] != true && entry["disabled"] != true && entry["_meta"]["hidden"] != true
    };
    for group in entries
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| visible(entry))
    {
        // ACP select options may be grouped by provider.
        let choices = group["options"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_else(|| std::slice::from_ref(group));
        for entry in choices.iter().filter(|entry| visible(entry)) {
            let id = if option.is_some() {
                non_empty_str(entry.get("value"))
            } else {
                non_empty_str(entry.get("modelId")).or_else(|| non_empty_str(entry.get("id")))
            };
            let Some(id) = id.filter(|id| seen.insert(id.clone())) else {
                continue;
            };
            models.push(ProviderModelInfo {
                name: non_empty_str(entry.get("name")).unwrap_or_else(|| id.clone()),
                description: non_empty_str(entry.get("description")).unwrap_or_default(),
                is_default: current.as_deref() == Some(&id),
                id,
                is_custom: false,
                hidden: false,
                supported_efforts: supported_efforts.clone(),
                default_effort: default_effort.clone(),
            });
        }
    }
    (models, modes)
}

fn account_error(message: String) -> String {
    let lower = message.to_ascii_lowercase();
    if lower.contains("validation_required") || lower.contains("verify your account to continue") {
        return format!(
            "Google requires an extra verification step for this Antigravity account. Complete the Google verification prompt for this account, then retry.\n{message}"
        );
    }
    message
}

// The CLI can return a normal session and catalog while the Google service
// rejects access. Inspect only the current probe's private, short-lived log.
fn verification_challenge(log: &str) -> Option<AccountVerification> {
    if !log.contains("VALIDATION_REQUIRED") && !log.contains("Verify your account to continue") {
        return None;
    }
    let url = log.lines().find_map(|line| {
        let value = line.trim().strip_prefix("\"validation_url\"")?
            .trim_start().strip_prefix(':')?.trim().trim_end_matches(',');
        let raw: String = serde_json::from_str(value).ok()?;
        let url = reqwest::Url::parse(&raw).ok()?;
        (url.origin().ascii_serialization() == "https://accounts.google.com"
            && url.username().is_empty() && url.password().is_none()
            && url.path() == "/v3/signin/continue").then(|| url.to_string())
    });
    Some(AccountVerification { url })
}

fn read_probe_log(path: &Path) -> Option<String> {
    use std::io::Read;
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(512 * 1024)
        .read_to_end(&mut bytes)
        .ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Detect when `agy` failed an OAuth token refresh due to a transient network/cancellation
/// error rather than a revoked or missing login, so LM Code does not mark the account signed out.
fn is_transient_refresh_log(log: &str) -> bool {
    let lower = log.to_ascii_lowercase();
    lower.contains("token refresh failed due to network error")
        || lower.contains("token validation failed due to network error")
        || (lower.contains("token refresh failed")
            && (lower.contains("context canceled")
                || lower.contains("context deadline exceeded")
                || lower.contains("dial tcp")
                || lower.contains("server misbehaving")
                || lower.contains("no such host")
                || lower.contains("i/o timeout")
                || lower.contains("tls handshake timeout")))
}

/// Probe and sign-out share exactly the same profile and ACP initialization.
async fn account_request(
    executable: &Path,
    profile_dir: Option<&Path>,
    env: &[(String, String)],
    cwd: Option<&Path>,
) -> Result<(Option<String>, Value, Option<AccountVerification>), String> {
    let mut cmd = Command::new(executable);
    cmd.args(["acp", "--stdio"]);
    if let Some(dir) = profile_dir {
        cmd.arg("--gemini-dir").arg(dir);
    }
    for key in AUTH_ENV {
        cmd.env_remove(key);
    }
    cmd.envs(env.iter().map(|(k, v)| (k, v)));
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    let log_dir = cwd.map(|_| tempfile::tempdir()).transpose()
        .map_err(|_| "Could not create a private Antigravity check directory.".to_string())?;
    let log = log_dir.as_ref().map(|dir| dir.path().join("probe.log"));
    if let Some(path) = &log {
        cmd.arg("--log-file").arg(path);
    }
    let mut rpc = Rpc::spawn(cmd, "Antigravity")?;
    let run = async {
        let init = rpc.call("initialize", json!({
            "protocolVersion": 1,
            "clientInfo": {"name":"lm-code", "title":"LM Code", "version":env!("CARGO_PKG_VERSION")},
            "clientCapabilities": {}
        })).await?;
        let version = non_empty_str(init.pointer("/agentInfo/version"));
        let result = if let Some(dir) = cwd {
            let session = rpc
                .call("session/new", json!({"cwd":dir, "mcpServers":[]}))
                .await?;
            let id = session["sessionId"]
                .as_str()
                .ok_or("No Antigravity session returned.")?;
            if init
                .pointer("/agentCapabilities/sessionCapabilities/close")
                .is_some()
            {
                let _ = tokio::time::timeout(
                    Duration::from_millis(500),
                    rpc.call("session/close", json!({"sessionId":id})),
                )
                .await;
            }
            session
        } else {
            rpc.call("logout", json!({})).await?
        };
        Ok::<_, String>((version, result))
    };
    let result = tokio::time::timeout(ANTIGRAVITY_PROBE_TIMEOUT, run).await;
    rpc.stop().await;
    let probe_log = log.as_deref().and_then(read_probe_log);
    let (version, session) = match result {
        Err(_) => return Err("Antigravity account request timed out.".to_string()),
        Ok(Err(err)) => {
            if err.to_ascii_lowercase().contains("authentication required")
                && probe_log.as_deref().is_some_and(is_transient_refresh_log)
            {
                return Err(
                    "Antigravity could not refresh your Google session over the network. Retry when your connection stabilizes."
                        .to_string(),
                );
            }
            return Err(account_error(err));
        }
        Ok(Ok(pair)) => pair,
    };
    let verification = probe_log.as_deref().and_then(verification_challenge);
    Ok((version, session, verification))
}

pub(crate) fn acp_mode(mode: &str) -> &str {
    match mode {
        "plan" | "read-only" => "plan",
        "auto-edit" | "accept-edits" | "acceptEdits" => "accept-edits",
        "default" | "request-review" | "ask" | "" => "default",
        "auto" | "turbo" | "full-auto" | "bypassPermissions" | "bypass-permissions" | "dontAsk" => "auto",
        other => other,
    }
}

async fn run_antigravity_acp_turn(
    ctx: NativeTurnContext<'_>,
) -> Result<ProtocolTurnResult, String> {
    let prompt = input(&ctx)?;
    let mut rpc = Rpc::launch(&ctx)?;
    let info=rpc.call("initialize",json!({
        "protocolVersion":1,
        "clientInfo":{"name":"lm-code","title":"LM Code","version":env!("CARGO_PKG_VERSION")},
        "clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}
    })).await?;
    let mut params = json!({"cwd":ctx.cwd,"mcpServers":[]});
    let setup = if let Some(saved) = ctx.resume_session_id {
        params["sessionId"] = json!(saved);
        let resume = if info
            .pointer("/agentCapabilities/sessionCapabilities/resume")
            .is_some()
        {
            "session/resume"
        } else {
            "session/load"
        };
        rpc.call(resume, params).await.map_err(|err| {
            format!("{err} Start a new chat or clear this account’s saved session to start fresh.")
        })?
    } else {
        rpc.call("session/new", params).await?
    };
    let id = non_empty_str(setup.get("sessionId"))
        .or_else(|| ctx.resume_session_id.map(str::to_owned))
        .ok_or("Antigravity did not return a session ID.")?;
    let config = |name: &str| {
        setup["configOptions"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|entry| entry["category"] == name || entry["id"] == name)
    };
    if let Some(model) = ctx.model {
        let (models, _) = parse_acp_session_setup(&setup);
        require_model(model, &models, &ctx.instance.hidden_models)?;
    }
    let mode = acp_mode(ctx.approval_mode);
    for (name, value) in [
        ("mode", Some(mode)),
        ("model", ctx.model),
        ("thought_level", ctx.effort),
    ] {
        let Some(value) = value else {
            continue;
        };
        if let Some(option) = config(name) {
            if option["currentValue"] != value {
                rpc.call(
                    "session/set_config_option",
                    json!({"sessionId":id,"configId":option["id"],"value":value}),
                )
                .await?;
            }
        } else if name == "model" {
            rpc.call("session/set_model", json!({"sessionId":id,"modelId":value}))
                .await?;
        } else if name == "mode" {
            if setup
                .pointer("/modes/currentModeId")
                .and_then(Value::as_str)
                != Some(value)
            {
                rpc.call("session/set_mode", json!({"sessionId":id,"modeId":value}))
                    .await?;
            }
        } else {
            rpc.call(
                "session/set_config_option",
                json!({"sessionId":id,"configId":name,"value":value}),
            )
            .await?;
        }
    }
    let mut turn = Turn::new(ctx, id.clone())?;
    let prompt_id = rpc
        .request("session/prompt", json!({"sessionId":id,"prompt":prompt}))
        .await?;
    loop {
        if turn.result.cancelled || *turn.ctx.cancellation.borrow() {
            turn.result.cancelled = true;
            let _ = rpc
                .send(json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":id}}))
                .await;
            break;
        }
        let msg = tokio::select! {
            biased;
            _=turn.ctx.cancellation.changed()=>{turn.result.cancelled=true;continue;},
            result=rpc.next()=>match result{
                Ok(msg)=>msg,
                Err(e)=>{turn.result.error=Some(e);break;}
            }
        };
        if msg.get("method").is_none() && msg["id"] == prompt_id {
            if msg.get("error").is_some() {
                turn.result.error = Some(account_error(
                    non_empty_str(msg.pointer("/error/message"))
                        .unwrap_or_else(|| "Antigravity prompt failed.".into()),
                ));
            } else {
                match msg.pointer("/result/stopReason").and_then(Value::as_str) {
                    Some("end_turn") => {}
                    Some("cancelled") => turn.result.cancelled = true,
                    reason => {
                        turn.result.error = Some(format!(
                            "Antigravity stopped: {}",
                            reason.unwrap_or("missing stop reason")
                        ))
                    }
                }
            }
            break;
        }
        let params = &msg["params"];
        if params["sessionId"]
            .as_str()
            .is_some_and(|session| session != id)
        {
            if let Some(key) = msg.get("id") {
                rpc.unsupported(key).await?;
            }
            continue;
        }
        if let Some(key) = msg.get("id") {
            if msg["method"] != "session/request_permission" {
                rpc.unsupported(key).await?;
                continue;
            }
            let tool = &params["toolCall"];
            let name = tool["title"].as_str().unwrap_or("Antigravity tool");
            let call = tool["toolCallId"].as_str().unwrap_or("approval");
            let option = |kind: &str| {
                params["options"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|o| o["kind"] == kind)
                    .and_then(|o| o["optionId"].as_str())
            };
            let allow_once = option("allow_once");
            let choice = if allow_once.is_some() && turn.approve(call, name, tool).await? {
                allow_once
            } else {
                option("reject_once")
            };
            if allow_once.is_none() {
                turn.deny(call, name, tool);
            }
            let outcome = match choice {
                Some(option_id) => json!({"outcome":"selected","optionId":option_id}),
                None => json!({"outcome":"cancelled"}),
            };
            rpc.send(json!({"jsonrpc":"2.0","id":key,"result":{"outcome":outcome}}))
                .await?;
        } else if msg["method"] == "session/update" {
            let update = &params["update"];
            match update["sessionUpdate"].as_str() {
                Some("agent_message_chunk" | "agent_thought_chunk") => turn.delta(
                    update["content"]["text"].as_str().unwrap_or_default(),
                    update["sessionUpdate"] == "agent_thought_chunk",
                ),
                Some("tool_call" | "tool_call_update") => acp_tool(&mut turn, update),
                _ => {}
            }
        }
    }
    rpc.stop().await;
    Ok(turn.complete())
}

fn acp_tool(turn: &mut Turn<'_>, update: &Value) {
    let Some(id) = update["toolCallId"].as_str() else {
        return;
    };
    let name = update["title"]
        .as_str()
        .or_else(|| update["kind"].as_str())
        .unwrap_or("tool");
    let mut args = update["rawInput"]
        .as_object()
        .cloned()
        .map(Value::Object)
        .unwrap_or_else(|| json!({}));
    args["acpKind"] = update["kind"].clone();
    let command =
        non_empty_str(args.get("command")).or_else(|| non_empty_str(args.get("CommandLine")));
    if let Some(cmd) = &command {
        args["command"] = json!(cmd);
    }
    if args["query"].is_null() {
        args["query"] = args["Query"].clone();
    }
    if args["path"].is_null() {
        args["path"] = update["locations"][0]["path"].clone();
    }
    turn.start(id, name, command, args);
    let raw = &update["rawOutput"];
    let mut changes = Vec::new();
    let mut output = Vec::new();
    for part in update["content"].as_array().into_iter().flatten() {
        if let Some(text) = part["content"]["text"].as_str() {
            output.push(text);
        }
        if let (Some(path), Some(new)) = (part["path"].as_str(), part["newText"].as_str()) {
            let old = part["oldText"].as_str();
            changes.push(json!({"path":path,"kind":if old.is_some(){"update"}else{"add"},"diff":crate::workspace::unified_diff(path,old.unwrap_or_default(),new)}));
        }
    }
    if !changes.is_empty() {
        turn.changes(id, Value::Array(changes));
    }
    let result = output.join("\n");
    let text = raw["combinedOutput"]
        .as_str()
        .or_else(|| raw["stdout"].as_str())
        .or_else(|| raw.as_str())
        .unwrap_or(&result);
    turn.output(id, text, true);
    if let Some(status @ ("completed" | "failed" | "cancelled")) = update["status"].as_str() {
        let error = (status != "completed")
            .then(|| non_empty_str(raw.get("error")).unwrap_or_else(|| format!("Tool {status}.")));
        let exit = raw["exitCode"]
            .as_i64()
            .map(|n| n as i32)
            .or_else(|| (status == "failed").then_some(1));
        let mut result = json!({});
        for key in ["stderr", "sources"] {
            if !raw[key].is_null() {
                result[key] = raw[key].clone();
            }
        }
        turn.finish(id, exit, error, result);
    }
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

    fn prepare_runtime(
        &self,
        instance: &ProviderInstanceConfig,
        _resolved_env: &[(String, String)],
    ) -> Result<(), String> {
        let profile = resolved_profile_dir(instance);
        if let Some(dir) = profile
            .as_ref()
            .filter(|_| is_isolated_profile(profile.as_deref()))
        {
            if !cfg!(target_os = "linux") {
                return Err("Separate Antigravity sign-ins require Linux keyring isolation on this version.".into());
            }
            for path in [dir.clone(), dir.join("xdg-config"), dir.join("xdg-data")] {
                crate::provider_hub::process::prepare_account_dir(&path)?;
            }
            #[cfg(target_os = "linux")]
            prepare_cli_home(dir)?;
        } else if instance.id != self.kind().id() {
            return Err("Choose a private Antigravity directory for this account.".into());
        }
        if instance.launch_args.iter().any(|arg| {
            matches!(
                arg.split('=')
                    .next()
                    .unwrap_or_default()
                    .trim_start_matches('-'),
                "gemini-dir" | "gemini_dir" | "app-data-dir" | "app_data_dir" | "cli_dir_name"
            )
        }) {
            return Err(
                "Set the profile directory in account settings, not launch arguments.".into(),
            );
        }
        Ok(())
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
                    "auto".into(),
                    "turbo".into(),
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
            let (profile_dir, effective_env, _) = antigravity_profile_env(instance, resolved_env);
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

            if let Err(error) = self.prepare_runtime(instance, resolved_env) {
                out.auth.hint = error.clone();
                out.error = Some(error);
                return out;
            }
            match account_request(
                &bin,
                profile_dir.as_deref(),
                &effective_env,
                Some(probe_cwd),
            )
            .await
            {
                Ok((version, session, verification)) => {
                    out.version = version;
                    let plan = non_empty_str(session.pointer("/_meta/antigravity/tier/name"))
                        .unwrap_or_else(|| "Google account".into());
                    out.auth = ProviderAuthStatus {
                        status: "authenticated".into(),
                        email: non_empty_str(session.pointer("/account/email"))
                            .or_else(|| non_empty_str(session.pointer("/_meta/antigravity/email"))),
                        plan_label: Some(plan.clone()),
                        method: Some("google".into()),
                        hint: plan,
                        ..Default::default()
                    };
                    if verification.is_some() {
                        out.verification = verification;
                        out.auth.hint = "Google verification required".into();
                        out.error = Some("This account is signed in. Complete Google verification before using models, then retry.".into());
                        return out;
                    }
                    let (models, _modes) = parse_acp_session_setup(&session);
                    out.models = models;
                }
                Err(error) if error.to_lowercase().contains("authentication required") => {
                    out.auth.status = "unauthenticated".into();
                    out.auth.hint = "Sign in with Google to connect Antigravity.".into();
                }
                Err(error) => {
                    out.auth.hint = error.clone();
                    out.error = Some(error);
                    return out;
                }
            }

            if out.version.is_none() {
                match probe_cli_version(&bin, &effective_env, &[]).await {
                    Ok(v) => out.version = Some(v),
                    Err(err) => out.error = Some(err),
                }
            }

            out
        })
    }

    fn build_cli_invocation(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
        _prompt: &str,
        cwd: &Path,
        _resume_session_id: Option<&str>,
    ) -> Result<CliInvocation, String> {
        if !instance.enabled {
            return Err(format!(
                "{} provider is disabled in Providers settings.",
                instance.effective_display_name()
            ));
        }
        self.prepare_runtime(instance, resolved_env)?;
        let executable = resolve_binary(Some("agy"), &instance.binary_path).ok_or_else(|| {
            "Antigravity CLI (`agy`) was not found. Install it or set Binary path in Settings → Providers."
                .to_string()
        })?;
        let (profile, effective_env, _) = antigravity_profile_env(instance, resolved_env);

        let mut args = vec!["acp".into(), "--stdio".into()];
        if let Some(dir) = profile {
            args.push("--gemini-dir".into());
            args.push(dir.to_string_lossy().into_owned());
        }
        if matches!(
            instance.approval_mode.as_str(),
            "turbo" | "full-auto" | "bypassPermissions" | "bypass-permissions"
        ) {
            args.push("--dangerously-skip-permissions".into());
        }
        args.extend(instance.launch_args.iter().cloned());
        Ok(CliInvocation {
            executable,
            args,
            env_vars: effective_env,
            env_removals: AUTH_ENV.iter().map(|key| key.to_string()).collect(),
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

    fn build_login_command(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Result<DriverAuthCommand, String> {
        self.prepare_runtime(instance, resolved_env)?;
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
            env_removals: AUTH_ENV.iter().map(|k| k.to_string()).collect(),
            display_command,
            requires_tty: false,
            accepts_stdin: true,
            input_prompt: Some(
                "Paste the authorization code or callback URL from your browser".into(),
            ),
            suppress_auto_browser: true,
        })
    }

    fn run_logout<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        resolved_env: &'a [(String, String)],
    ) -> Option<BoxFuture<'a, Result<String, String>>> {
        Some(Box::pin(async move {
            self.prepare_runtime(instance, resolved_env)?;
            let executable = resolve_binary(Some("agy"), &instance.binary_path)
                .ok_or_else(|| "Antigravity CLI (`agy`) was not found on PATH.".to_string())?;
            let (profile_dir, effective_env, _) = antigravity_profile_env(instance, resolved_env);
            account_request(&executable, profile_dir.as_deref(), &effective_env, None).await?;
            Ok("Signed out of Antigravity.".into())
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verification_challenge_only_offers_google_continuation() {
        assert!(verification_challenge("ordinary session").is_none());
        let challenge = |host| verification_challenge(&format!(
            "VALIDATION_REQUIRED\n  \"validation_url\": \"https://{host}/v3/signin/continue?x=1\","
        )).unwrap().url;
        assert!(challenge("accounts.google.com").is_some());
        assert!(challenge("accounts.google.com.example.org").is_none());
        assert!(challenge("accounts.google.com@other.example").is_none());
    }

    #[test]
    fn transient_network_refresh_log_is_not_treated_as_sign_out() {
        assert!(is_transient_refresh_log(
            r#"W1215 11:14:58 browser.go:403] token refresh failed due to network error: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: server misbehaving"#
        ));
        assert!(is_transient_refresh_log(
            r#"W1204 21:36:03 browser.go:258] token refresh failed: context canceled"#
        ));
        assert!(!is_transient_refresh_log(
            r#"W1215 11:14:58 browser.go:403] token refresh failed: oauth2: "invalid_grant""#
        ));
    }

    #[test]
    fn verification_is_distinct_from_sign_in_failure() {
        for message in ["VALIDATION_REQUIRED", "403: Verify your account to continue."] {
            let error = account_error(message.into());
            assert!(error.contains("Google verification"));
            assert!(error.ends_with(message));
        }
        assert_eq!(account_error("Authentication required".into()), "Authentication required");
    }

    #[test]
    fn session_catalog_excludes_hidden_and_unlisted_models() {
        let mut session = json!({
            "configOptions":[{"id":"model","currentValue":"private","options":[
                {"value":"private","hidden":true},
                {"group":"active","options":[{"value":"available"},{"value":"disabled","disabled":true}]}
            ]}],
            "models":{"availableModels":[{"modelId":"unlisted"},{"modelId":"hidden","hidden":true}]}
        });
        let (models, _) = parse_acp_session_setup(&session);
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "available");
        assert!(!models[0].is_default);
        assert!(require_model("unlisted", &models, &[]).is_err());
        session["configOptions"][0]["options"] = json!([]);
        assert!(parse_acp_session_setup(&session).0.is_empty());
        session["configOptions"] = json!([]);
        let (legacy, _) = parse_acp_session_setup(&session);
        assert_eq!(legacy.len(), 1);
        assert_eq!(legacy[0].id, "unlisted");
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

    #[cfg(target_os = "linux")]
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
        assert!(paths_match(&profile_dir.join("cli-home/.gemini/antigravity-cli"), &profile_dir.join("antigravity-cli")));
        assert!(cmd.env_vars.iter().any(|(key,value)| key=="HOME" && Path::new(value)==profile_dir.join("cli-home")));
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
            cmd.env_vars.iter().any(|(k, v)| k == "XDG_CONFIG_HOME"
                && v.starts_with(&profile_dir.to_string_lossy().into_owned())),
            "isolated Antigravity profile must isolate XDG_CONFIG_HOME"
        );
    }

    #[cfg(target_os = "linux")]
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
  if [ "$5" = "--log-file" ] && [ "$CHECK_BLOCKED" = "1" ]; then
    echo 'VALIDATION_REQUIRED' > "$6"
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
        assert_eq!(
            probed.supported_modes,
            vec!["default".to_string(), "auto".to_string(), "turbo".to_string()]
        );

        let blocked = driver.probe(&inst, &[("CHECK_BLOCKED".into(), "1".into())], temp.path()).await;
        assert!(blocked.auth.is_authenticated());
        assert!(blocked.verification.is_some());
        assert!(blocked.models.is_empty());
        assert!(blocked.error.is_some());
        let restored = driver.probe(&inst, &[], temp.path()).await;
        assert!(restored.verification.is_none());
        assert_eq!(restored.models.len(), 1);

        let logout_msg = driver.run_logout(&inst, &[]).unwrap().await.unwrap();
        assert!(logout_msg.contains("Signed out"));
        assert!(
            logout_marker.exists(),
            "ACP logout RPC must have been called"
        );
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn antigravity_probe_does_not_mark_network_refresh_failure_as_unauthenticated() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake_bin = temp.path().join("agy-net-err");
        std::fs::write(
            &fake_bin,
            r#"#!/bin/sh
if [ "$1" = "acp" ] && [ "$2" = "--stdio" ]; then
  if [ "$5" = "--log-file" ]; then
    echo 'W1215 11:14:58 browser.go:403] token refresh failed due to network error: dial tcp: server misbehaving' > "$6"
  fi
  while IFS= read -r line; do
    case "$line" in
      *'"method":"initialize"'*)
        echo '{"jsonrpc":"2.0","id":1,"result":{"agentInfo":{"version":"1.5.31"}}}'
        ;;
      *'"method":"session/new"'*)
        echo '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Authentication required"}}'
        ;;
    esac
  done
fi
"#,
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let profile_dir = temp.path().join("isolated-net-err");
        let driver = AntigravityDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.id = "antigravity-3".into();
        inst.binary_path = fake_bin.to_string_lossy().into_owned();
        inst.home_path = profile_dir.to_string_lossy().into_owned();

        let probed = driver.probe(&inst, &[], temp.path()).await;
        assert_ne!(probed.auth.status, "unauthenticated");
        assert!(probed
            .error
            .as_deref()
            .is_some_and(|msg| msg.contains("over the network")));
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
    fn maps_antigravity_modes_and_cli_flags() {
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
        for mode in ["default", "auto", "turbo", "full-auto"] {
            let mut inst =
                ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
            inst.binary_path = fake_bin.to_string_lossy().into_owned();
            inst.approval_mode = mode.into();
            let inv = driver
                .build_cli_invocation(&inst, &[], "secret prompt", temp.path(), None)
                .unwrap();
            assert_eq!(&inv.args[..2], ["acp", "--stdio"]);
            assert!(!inv.args.iter().any(|arg| arg.contains("secret prompt")));
            assert_eq!(
                inv.args
                    .iter()
                    .any(|arg| arg == "--dangerously-skip-permissions"),
                matches!(mode, "turbo" | "full-auto")
            );
            assert_eq!(
                acp_mode(mode),
                match mode {
                    "turbo" | "full-auto" => "auto",
                    _ => mode,
                }
            );
        }
    }
}
