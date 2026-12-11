//! Codex (OpenAI) provider driver.
//!
//! Matches T3 Code's Codex architecture:
//! - Live `codex app-server` JSON-RPC 2.0 discovery (`model/list`, `account/read`)
//! - Native persistent-protocol streaming turns (`thread/start`, `thread/resume`,
//!   `turn/start`, `turn/interrupt`) with `codex exec --json` fallback
//! - Shadow home symlink overlay (`shadow_home_path`) isolating `auth.json` and
//!   `models_cache.json` per instance while sharing sessions/skills/plugins
//! - Zero hardcoded model lists.

use crate::{
    chat::{ChatEvent, ToolStreamEvent},
    provider_hub::{
        config::save_external_session,
        process::{
            extract_content_text, non_empty_str, probe_cli_version, read_json_line, resolve_binary,
            wrap_stdio_command, write_json_line, DEFAULT_PROBE_TIMEOUT,
        },
        registry::{
            BoxFuture, DriverAuthCommand, DriverProbeOutput, NativeTurnContext, ProtocolTurnResult,
            ProviderDriver,
        },
        shadow_home::{materialize_codex_shadow_home, resolve_codex_home_layout},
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
    time::Duration,
};
use tokio::{io::BufReader, process::Command};

pub struct CodexDriver;

fn inherited_codex_home(resolved_env: &[(String, String)]) -> Option<String> {
    resolved_env
        .iter()
        .rev()
        .find(|(k, _)| k == "CODEX_HOME")
        .map(|(_, v)| v.clone())
        .or_else(|| std::env::var("CODEX_HOME").ok())
}

fn build_codex_env(
    instance: &ProviderInstanceConfig,
    resolved_env: &[(String, String)],
) -> (Vec<(String, String)>, PathBuf) {
    let mut env = resolved_env.to_vec();
    let layout = resolve_codex_home_layout(
        &instance.home_path,
        &instance.shadow_home_path,
        inherited_codex_home(resolved_env).as_deref(),
    );
    let active_dir = layout
        .effective_home
        .clone()
        .unwrap_or_else(|| layout.shared_home.clone());
    if let Some(effective) = layout.effective_home {
        env.retain(|(k, _)| k != "CODEX_HOME");
        env.push((
            "CODEX_HOME".into(),
            effective.to_string_lossy().into_owned(),
        ));
    }
    (env, active_dir)
}

/// Parse `codex app-server` `model/list` (or `models_cache.json`) into dynamic models.
pub fn parse_codex_app_server_models(result: &Value) -> Vec<ProviderModelInfo> {
    let list = result
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| result.get("models").and_then(Value::as_array))
        .or_else(|| result.as_array());
    let Some(items) = list else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in items {
        let id = non_empty_str(item.get("id"))
            .or_else(|| non_empty_str(item.get("model")))
            .or_else(|| non_empty_str(item.get("slug")));
        let Some(id) = id else {
            continue;
        };
        if !seen.insert(id.clone()) {
            continue;
        }
        let name = non_empty_str(item.get("displayName"))
            .or_else(|| non_empty_str(item.get("display_name")))
            .or_else(|| non_empty_str(item.get("name")))
            .unwrap_or_else(|| id.clone());
        let description = non_empty_str(item.get("description")).unwrap_or_default();
        let hidden = item
            .get("hidden")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let is_default = item
            .get("isDefault")
            .or_else(|| item.get("is_default"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let default_effort = non_empty_str(item.get("defaultReasoningEffort"))
            .or_else(|| non_empty_str(item.get("default_reasoning_level")));
        let supported_efforts = item
            .get("supportedReasoningEfforts")
            .or_else(|| item.get("supported_reasoning_levels"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|entry| {
                        entry
                            .as_str()
                            .map(str::to_owned)
                            .or_else(|| non_empty_str(entry.get("reasoningEffort")))
                            .or_else(|| non_empty_str(entry.get("effort")))
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();

        out.push(ProviderModelInfo {
            id,
            name,
            description,
            is_default,
            is_custom: false,
            hidden,
            supported_efforts,
            default_effort,
        });
    }
    if !out.is_empty() && !out.iter().any(|m| m.is_default) {
        if let Some(first_visible) = out.iter_mut().find(|m| !m.hidden) {
            first_visible.is_default = true;
        }
    }
    out
}

/// Parse `codex app-server` `account/read` into structured `ProviderAuthStatus`.
pub fn parse_codex_account_read(result: &Value) -> ProviderAuthStatus {
    let Some(account) = result.get("account").filter(|v| !v.is_null()) else {
        return ProviderAuthStatus {
            status: "unauthenticated".into(),
            email: None,
            plan_label: None,
            method: None,
            hint: "Authorize Codex with your ChatGPT account or OpenAI API key.".into(),
        };
    };
    let kind = non_empty_str(account.get("type")).unwrap_or_default();
    let email = non_empty_str(account.get("email"));
    let plan = non_empty_str(account.get("planType"))
        .or_else(|| non_empty_str(account.get("plan_type")));

    let plan_label = match plan.as_deref().map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("free") => "ChatGPT Free Subscription".to_string(),
        Some("plus") => "ChatGPT Plus Subscription".to_string(),
        Some("pro") => "ChatGPT Pro Subscription".to_string(),
        Some("team") => "ChatGPT Team Subscription".to_string(),
        Some("enterprise") => "ChatGPT Enterprise".to_string(),
        _ if kind.eq_ignore_ascii_case("chatgpt") => "ChatGPT Subscription".to_string(),
        _ if kind.eq_ignore_ascii_case("apikey") || kind.eq_ignore_ascii_case("api_key") => {
            "OpenAI API Key".to_string()
        }
        _ => "Codex Account".to_string(),
    };

    ProviderAuthStatus {
        status: "authenticated".into(),
        email,
        plan_label: Some(plan_label.clone()),
        method: (!kind.is_empty()).then_some(kind),
        hint: plan_label,
    }
}

/// Parse `codex exec --json` stdout line.
pub fn parse_codex_exec_event(line: &str) -> Vec<ExternalEvent> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        return Vec::new();
    };
    let mut events = Vec::new();

    if let Some(thread_id) =
        non_empty_str(val.get("thread_id")).or_else(|| non_empty_str(val.get("session_id")))
    {
        events.push(ExternalEvent::SessionId(thread_id));
    }

    match val.get("type").and_then(Value::as_str).unwrap_or("") {
        "thread.started" => {
            if let Some(id) = non_empty_str(val.pointer("/thread/id")) {
                events.push(ExternalEvent::SessionId(id));
            }
        }
        "item.started" => {
            if let Some(item) = val.get("item") {
                let item_type = item.get("type").and_then(Value::as_str).unwrap_or("");
                let call_id = non_empty_str(item.get("id"))
                    .unwrap_or_else(|| format!("codex-item-{}", uuid::Uuid::new_v4()));
                match item_type {
                    "command_execution" => {
                        let command = non_empty_str(item.get("command"));
                        events.push(ExternalEvent::ToolStarted {
                            call_id,
                            name: "command_execution".into(),
                            command: command.clone(),
                            arguments: json!({ "command": command }),
                        });
                    }
                    "file_change" => {
                        let changes = item.get("changes").cloned().unwrap_or_else(|| json!([]));
                        events.push(ExternalEvent::ToolStarted {
                            call_id,
                            name: "file_change".into(),
                            command: None,
                            arguments: json!({ "changes": changes }),
                        });
                    }
                    "mcp_tool_call" => {
                        let tool_name = non_empty_str(item.get("tool"))
                            .or_else(|| non_empty_str(item.get("name")))
                            .unwrap_or_else(|| "mcp_tool_call".into());
                        let arguments = item
                            .get("arguments")
                            .cloned()
                            .unwrap_or_else(|| json!({}));
                        events.push(ExternalEvent::ToolStarted {
                            call_id,
                            name: tool_name,
                            command: None,
                            arguments,
                        });
                    }
                    _ => {}
                }
            }
        }
        "item.updated" => {
            if let Some(item) = val.get("item") {
                if item.get("type").and_then(Value::as_str) == Some("command_execution") {
                    if let Some(delta) = item
                        .get("delta")
                        .or_else(|| item.get("output_delta"))
                        .and_then(Value::as_str)
                    {
                        if !delta.is_empty() {
                            let call_id = non_empty_str(item.get("id"))
                                .unwrap_or_else(|| "codex-cmd".into());
                            events.push(ExternalEvent::ToolOutput {
                                call_id,
                                stream: "stdout".into(),
                                chunk: delta.to_string(),
                            });
                        }
                    }
                }
            }
        }
        "item.completed" => {
            if let Some(item) = val.get("item") {
                let item_type = item.get("type").and_then(Value::as_str).unwrap_or("");
                let call_id = non_empty_str(item.get("id"))
                    .unwrap_or_else(|| format!("codex-item-{}", uuid::Uuid::new_v4()));
                match item_type {
                    "agent_message" | "assistant_message" | "message" => {
                        let text = item
                            .get("text")
                            .and_then(Value::as_str)
                            .map(str::to_owned)
                            .unwrap_or_else(|| extract_content_text(item.get("content")));
                        if !text.is_empty() {
                            events.push(ExternalEvent::TextDelta(text));
                        }
                    }
                    "reasoning" => {
                        let text = item
                            .get("text")
                            .and_then(Value::as_str)
                            .map(str::to_owned)
                            .unwrap_or_else(|| extract_content_text(item.get("summary")));
                        if !text.is_empty() {
                            events.push(ExternalEvent::ReasoningDelta(text));
                        }
                    }
                    "command_execution" => {
                        let output = item
                            .get("aggregated_output")
                            .or_else(|| item.get("output"))
                            .and_then(Value::as_str)
                            .map(str::to_owned);
                        let exit_code = item
                            .get("exit_code")
                            .and_then(Value::as_i64)
                            .map(|code| code as i32);
                        let failed =
                            item.get("status").and_then(Value::as_str) == Some("failed")
                                || exit_code.is_some_and(|code| code != 0);
                        events.push(ExternalEvent::ToolFinished {
                            call_id,
                            exit_code,
                            output: output.clone(),
                            error: if failed {
                                Some(
                                    output
                                        .filter(|s| !s.trim().is_empty())
                                        .unwrap_or_else(|| "Command failed".into()),
                                )
                            } else {
                                None
                            },
                        });
                    }
                    "file_change" => {
                        let summary = item
                            .get("changes")
                            .and_then(Value::as_array)
                            .map(|changes| {
                                changes
                                    .iter()
                                    .filter_map(|c| {
                                        let path = c.get("path").and_then(Value::as_str)?;
                                        let kind = c
                                            .get("kind")
                                            .and_then(Value::as_str)
                                            .unwrap_or("edit");
                                        Some(format!("{kind}: {path}"))
                                    })
                                    .collect::<Vec<_>>()
                                    .join("\n")
                            })
                            .filter(|s| !s.is_empty());
                        events.push(ExternalEvent::ToolFinished {
                            call_id,
                            exit_code: Some(0),
                            output: summary,
                            error: None,
                        });
                    }
                    "mcp_tool_call" => {
                        let error = non_empty_str(item.pointer("/error/message"))
                            .or_else(|| non_empty_str(item.get("error")));
                        let output = item.get("result").map(|res| {
                            res.as_str()
                                .map(str::to_owned)
                                .unwrap_or_else(|| res.to_string())
                        });
                        events.push(ExternalEvent::ToolFinished {
                            call_id,
                            exit_code: Some(if error.is_some() { 1 } else { 0 }),
                            output,
                            error,
                        });
                    }
                    _ => {}
                }
            }
        }
        "turn.completed" => {
            if let Some(usage) = val.get("usage") {
                let input_tokens = usage
                    .get("input_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let output_tokens = usage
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
            events.push(ExternalEvent::Done);
        }
        "turn.failed" | "error" => {
            let msg = non_empty_str(val.pointer("/error/message"))
                .or_else(|| non_empty_str(val.get("message")))
                .unwrap_or_else(|| "Codex turn failed.".into());
            events.push(ExternalEvent::Error(msg));
        }
        _ => {}
    }

    events
}

fn read_models_cache_in_dir(dir: &Path) -> Vec<ProviderModelInfo> {
    let primary = dir.join("models_cache.json");
    if let Ok(raw) = std::fs::read_to_string(&primary) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            let parsed = parse_codex_app_server_models(&val);
            if !parsed.is_empty() {
                return parsed;
            }
        }
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("models_cache.") && name.ends_with(".json") {
                if let Ok(raw) = std::fs::read_to_string(entry.path()) {
                    if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                        let parsed = parse_codex_app_server_models(&val);
                        if !parsed.is_empty() {
                            return parsed;
                        }
                    }
                }
            }
        }
    }
    Vec::new()
}

fn fallback_auth_presence(_active_dir: &Path, _env: &[(String, String)]) -> ProviderAuthStatus {
    // A stray env var or auth.json file is NOT proof of a live login. Only the
    // official `codex app-server` protocol answer counts.
    ProviderAuthStatus {
        status: "unauthenticated".into(),
        email: None,
        plan_label: None,
        method: None,
        hint: "Could not confirm Codex login. Click Authorize or run `codex login`.".into(),
    }
}

async fn probe_codex_app_server(
    executable: &Path,
    env: &[(String, String)],
    launch_args: &[String],
) -> Result<(Option<String>, ProviderAuthStatus, Vec<ProviderModelInfo>), String> {
    let mut cmd = Command::new(executable);
    cmd.args(["app-server", "-c", "thread_unload_delay_secs=0"]);
    cmd.args(launch_args);
    for (k, v) in env {
        cmd.env(k, v);
    }
    let mut child = wrap_stdio_command(cmd, false)
        .spawn()
        .map_err(|e| format!("Could not start codex app-server: {e}"))?;
    let mut stdin = child.stdin().take().ok_or("codex stdin unavailable")?;
    let stdout = child.stdout().take().ok_or("codex stdout unavailable")?;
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
                    "clientInfo": { "name": "locallm", "title": "LocalLM", "version": "0.1.0" },
                    "capabilities": { "experimentalApi": true }
                }
            }),
        )
        .await?;

        let mut version: Option<String> = None;
        while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
            if msg.get("id").and_then(Value::as_i64) == Some(1) {
                if let Some(ua) = non_empty_str(msg.pointer("/result/userAgent")) {
                    if let Some(ver) = ua
                        .split('/')
                        .nth(1)
                        .and_then(|s| s.split_whitespace().next())
                    {
                        version = Some(ver.to_string());
                    }
                }
                break;
            }
        }

        write_json_line(
            &mut stdin,
            &json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} }),
        )
        .await?;
        write_json_line(
            &mut stdin,
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "model/list", "params": {} }),
        )
        .await?;
        write_json_line(
            &mut stdin,
            &json!({ "jsonrpc": "2.0", "id": 3, "method": "account/read", "params": {} }),
        )
        .await?;

        let mut got_models = false;
        let mut got_account = false;
        let mut models = Vec::new();
        let mut auth = ProviderAuthStatus::default();
        while !(got_models && got_account) {
            let Some(msg) = read_json_line(&mut reader, &mut buf).await? else {
                break;
            };
            match msg.get("id").and_then(Value::as_i64) {
                Some(2) => {
                    got_models = true;
                    if let Some(res) = msg.get("result") {
                        models = parse_codex_app_server_models(res);
                    }
                }
                Some(3) => {
                    got_account = true;
                    if let Some(res) = msg.get("result") {
                        auth = parse_codex_account_read(res);
                    }
                }
                _ => {}
            }
        }
        Ok::<_, String>((version, auth, models))
    };

    let result = tokio::time::timeout(DEFAULT_PROBE_TIMEOUT, run)
        .await
        .map_err(|_| "codex app-server probe timed out.".to_string())?;
    let _ = child.start_kill();
    let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;
    result
}

async fn run_codex_app_server_turn(ctx: NativeTurnContext<'_>) -> Result<ProtocolTurnResult, String> {
    let (env, _) = build_codex_env(ctx.instance, ctx.resolved_env);
    let mut cmd = Command::new(ctx.executable);
    cmd.args(["app-server", "-c", "thread_unload_delay_secs=0"]);
    cmd.args(&ctx.instance.launch_args);
    for (k, v) in &env {
        cmd.env(k, v);
    }
    cmd.current_dir(ctx.cwd);

    let mut child = wrap_stdio_command(cmd, false)
        .spawn()
        .map_err(|e| format!("Could not start codex app-server: {e}"))?;
    let mut stdin = child.stdin().take().ok_or("codex stdin unavailable")?;
    let stdout = child.stdout().take().ok_or("codex stdout unavailable")?;
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    let mut next_id: i64 = 1;

    let init_id = next_id;
    next_id += 1;
    if write_json_line(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": init_id,
            "method": "initialize",
            "params": {
                "clientInfo": { "name": "locallm", "title": "LocalLM", "version": "0.1.0" },
                "capabilities": { "experimentalApi": true }
            }
        }),
    )
    .await
    .is_err()
    {
        let _ = child.start_kill();
        return Err("UNSUPPORTED_PROTOCOL".into());
    }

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
        return Err("UNSUPPORTED_PROTOCOL".into());
    }

    write_json_line(
        &mut stdin,
        &json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} }),
    )
    .await?;

    let mut thread_id: Option<String> = None;
    if let Some(saved_id) = ctx.resume_session_id.filter(|s| !s.trim().is_empty()) {
        let rid = next_id;
        next_id += 1;
        write_json_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": rid,
                "method": "thread/resume",
                "params": {
                    "threadId": saved_id.trim(),
                    "cwd": ctx.cwd.to_string_lossy()
                }
            }),
        )
        .await?;
        while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
            if msg.get("id").and_then(Value::as_i64) == Some(rid) {
                if let Some(id) = non_empty_str(msg.pointer("/result/thread/id")) {
                    thread_id = Some(id);
                }
                break;
            }
        }
    }

    if thread_id.is_none() {
        let sid = next_id;
        next_id += 1;
        let mut params = json!({ "cwd": ctx.cwd.to_string_lossy() });
        if let Some(m) = ctx.model.filter(|s| !s.trim().is_empty()) {
            params["model"] = json!(m.trim());
        }
        write_json_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": sid,
                "method": "thread/start",
                "params": params
            }),
        )
        .await?;
        while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
            if msg.get("id").and_then(Value::as_i64) == Some(sid) {
                if let Some(err) = msg.get("error") {
                    let detail = non_empty_str(err.get("message"))
                        .unwrap_or_else(|| "Codex could not start a thread.".into());
                    let _ = child.start_kill();
                    return Err(detail);
                }
                thread_id = non_empty_str(msg.pointer("/result/thread/id"));
                break;
            }
        }
    }

    let Some(active_thread_id) = thread_id else {
        let _ = child.start_kill();
        return Err("Codex app-server did not return a thread ID.".into());
    };
    if let Ok(store) = ctx.state.database() {
        let _ = save_external_session(
            &store,
            ctx.conversation_id,
            &ctx.instance.id,
            Some(&active_thread_id),
        );
    }

    let turn_req_id = next_id;
    next_id += 1;
    let (approval_policy, sandbox_policy) = match ctx.approval_mode {
        "plan" | "read-only" => ("on-request", json!({ "type": "readOnly" })),
        "full-auto" | "danger-full-access" | "bypassPermissions" => {
            ("never", json!({ "type": "dangerFullAccess" }))
        }
        "auto-edit" | "workspace-write" | "accept-edits" | "acceptEdits" | "auto" => (
            "never",
            json!({
                "type": "workspaceWrite",
                "writableRoots": [ctx.cwd.to_string_lossy()],
                "networkAccess": false
            }),
        ),
        _ => (
            "on-request",
            json!({
                "type": "workspaceWrite",
                "writableRoots": [ctx.cwd.to_string_lossy()],
                "networkAccess": false
            }),
        ),
    };
    let mut turn_params = json!({
        "threadId": active_thread_id,
        "input": [{ "type": "text", "text": ctx.prompt }],
        "cwd": ctx.cwd.to_string_lossy(),
        "approvalPolicy": approval_policy,
        "sandboxPolicy": sandbox_policy
    });
    if let Some(m) = ctx.model.filter(|s| !s.trim().is_empty()) {
        turn_params["model"] = json!(m.trim());
    }
    if let Some(eff) = ctx.effort.filter(|s| !s.trim().is_empty()) {
        turn_params["effort"] = json!(eff.trim());
    }
    write_json_line(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": turn_req_id,
            "method": "turn/start",
            "params": turn_params
        }),
    )
    .await?;

    let mut answer = String::new();
    let mut reasoning = String::new();
    let mut saw_deltas = false;
    let mut active_turn_id: Option<String> = None;
    let mut cancelled = false;
    let mut turn_error: Option<String> = None;
    let activity = format!("Running {}…", ctx.instance.effective_display_name());

    loop {
        if *ctx.cancellation.borrow() {
            cancelled = true;
            if let Some(tid) = active_turn_id.as_deref() {
                let _ = write_json_line(
                    &mut stdin,
                    &json!({
                        "jsonrpc": "2.0",
                        "id": next_id,
                        "method": "turn/interrupt",
                        "params": { "threadId": active_thread_id, "turnId": tid }
                    }),
                )
                .await;
            }
            let _ = child.start_kill();
            break;
        }

        let next_msg = tokio::select! {
            biased;
            _ = ctx.cancellation.changed() => {
                cancelled = true;
                if let Some(tid) = active_turn_id.as_deref() {
                    let _ = write_json_line(
                        &mut stdin,
                        &json!({
                            "jsonrpc": "2.0",
                            "id": next_id,
                            "method": "turn/interrupt",
                            "params": { "threadId": active_thread_id, "turnId": tid }
                        }),
                    ).await;
                }
                let _ = child.start_kill();
                break;
            }
            res = read_json_line(&mut reader, &mut buf) => res,
        };

        let Some(msg) = next_msg? else {
            break;
        };

        if msg.get("id").and_then(Value::as_i64) == Some(turn_req_id) {
            if let Some(err) = msg.get("error") {
                turn_error = Some(
                    non_empty_str(err.get("message"))
                        .unwrap_or_else(|| "Codex could not start turn.".into()),
                );
                break;
            }
            active_turn_id = non_empty_str(msg.pointer("/result/turn/id"));
            continue;
        }

        if msg.get("id").is_some() && msg.get("method").is_some() {
            let req_id = msg.get("id").cloned().unwrap_or(json!(0));
            let decision = if matches!(ctx.approval_mode, "plan" | "read-only") {
                "decline"
            } else {
                "accept"
            };
            let _ = write_json_line(
                &mut stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": { "decision": decision }
                }),
            )
            .await;
            continue;
        }

        let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
        let params = msg.get("params").unwrap_or(&Value::Null);
        match method {
            "turn/started" => {
                if active_turn_id.is_none() {
                    active_turn_id = non_empty_str(params.pointer("/turn/id"));
                }
            }
            "item/agentMessage/delta" => {
                if let Some(delta) = params.get("delta").and_then(Value::as_str) {
                    if !delta.is_empty() {
                        saw_deltas = true;
                        answer.push_str(delta);
                        *ctx.seq += 1;
                        let _ = ctx.channel.send(ChatEvent::new(
                            ctx.run,
                            Some("external_harness"),
                            *ctx.seq,
                            &activity,
                            ctx.assistant_id,
                            delta,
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
            "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                if let Some(delta) = params.get("delta").and_then(Value::as_str) {
                    if !delta.is_empty() {
                        reasoning.push_str(delta);
                        *ctx.seq += 1;
                        let _ = ctx.channel.send(ChatEvent::new(
                            ctx.run,
                            Some("external_harness"),
                            *ctx.seq,
                            &format!("{} is thinking…", ctx.instance.effective_display_name()),
                            ctx.assistant_id,
                            "",
                            delta,
                            None,
                            None,
                        ));
                    }
                }
            }
            "item/started" => {
                if let Some(item) = params.get("item") {
                    let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
                    let call_id = non_empty_str(item.get("id"))
                        .unwrap_or_else(|| format!("codex-{}", uuid::Uuid::new_v4()));
                    if matches!(
                        kind,
                        "commandExecution"
                            | "command_execution"
                            | "fileChange"
                            | "file_change"
                            | "mcpToolCall"
                    ) {
                        let cmd_str = non_empty_str(item.get("command"));
                        *ctx.seq += 1;
                        let mut ev = ChatEvent::new(
                            ctx.run,
                            Some("external_tool"),
                            *ctx.seq,
                            &format!("{}: {kind}", ctx.instance.effective_display_name()),
                            ctx.assistant_id,
                            "",
                            "",
                            None,
                            None,
                        );
                        ev.state = Some("ExecutingTools".into());
                        ev.tool_stream = Some(ToolStreamEvent::Started {
                            tool_call_id: call_id,
                            tool_name: kind.to_string(),
                            command: cmd_str,
                            language: None,
                            cwd: Some(ctx.cwd.to_string_lossy().into_owned()),
                            arguments: item.clone(),
                        });
                        let _ = ctx.channel.send(ev);
                    }
                }
            }
            "item/commandExecution/outputDelta" => {
                let call_id =
                    non_empty_str(params.get("itemId")).unwrap_or_else(|| "codex-cmd".into());
                if let Some(chunk) = params.get("delta").and_then(Value::as_str) {
                    if !chunk.is_empty() {
                        *ctx.seq += 1;
                        let mut ev = ChatEvent::new(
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
                        ev.tool_stream = Some(ToolStreamEvent::OutputChunk {
                            tool_call_id: call_id,
                            stream: "stdout".into(),
                            chunk: chunk.to_string(),
                        });
                        let _ = ctx.channel.send(ev);
                    }
                }
            }
            "item/completed" => {
                if let Some(item) = params.get("item") {
                    let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
                    let call_id =
                        non_empty_str(item.get("id")).unwrap_or_else(|| "codex-item".into());
                    match kind {
                        "agentMessage" | "agent_message" if !saw_deltas => {
                            if let Some(text) = non_empty_str(item.get("text")) {
                                answer.push_str(&text);
                                *ctx.seq += 1;
                                let _ = ctx.channel.send(ChatEvent::new(
                                    ctx.run,
                                    Some("external_harness"),
                                    *ctx.seq,
                                    &activity,
                                    ctx.assistant_id,
                                    &text,
                                    "",
                                    None,
                                    None,
                                ));
                            }
                        }
                        "commandExecution"
                        | "command_execution"
                        | "fileChange"
                        | "file_change"
                        | "mcpToolCall" => {
                            let exit_code = item
                                .get("exitCode")
                                .or_else(|| item.get("exit_code"))
                                .and_then(Value::as_i64)
                                .map(|c| c as i32);
                            *ctx.seq += 1;
                            let mut ev = ChatEvent::new(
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
                            ev.tool_stream = Some(ToolStreamEvent::Finished {
                                tool_call_id: call_id,
                                exit_code,
                                duration_ms: ctx.started.elapsed().as_millis(),
                                error: non_empty_str(item.pointer("/error/message")),
                            });
                            let _ = ctx.channel.send(ev);
                        }
                        _ => {}
                    }
                }
            }
            "turn/completed" => {
                if params.pointer("/turn/status").and_then(Value::as_str) == Some("failed") {
                    turn_error = non_empty_str(params.pointer("/turn/error/message"))
                        .or_else(|| Some("Codex turn failed.".into()));
                }
                break;
            }
            "error" => {
                let will_retry = params
                    .get("willRetry")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if !will_retry {
                    turn_error = non_empty_str(params.pointer("/error/message"))
                        .or_else(|| non_empty_str(params.get("message")))
                        .or_else(|| Some("Codex app-server error.".into()));
                    break;
                }
            }
            _ => {}
        }
    }

    let _ = child.start_kill();
    let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;

    Ok(ProtocolTurnResult {
        answer,
        reasoning,
        session_id: Some(active_thread_id),
        cancelled,
        error: turn_error,
    })
}

impl ProviderDriver for CodexDriver {
    fn kind(&self) -> ProviderDriverKind {
        ProviderDriverKind::Codex
    }

    fn descriptor(&self) -> DriverDescriptor {
        DriverDescriptor {
            kind: ProviderDriverKind::Codex,
            display_name: "Codex".into(),
            short_description: "OpenAI Codex CLI over native App Server with ChatGPT or API key sign-in.".into(),
            protocol_label: "App Server".into(),
            default_binary: "codex".into(),
            default_home_dir: "~/.codex".into(),
            supports_multiple_instances: true,
            supports_shadow_home: true,
            supports_in_app_auth: true,
            featured: true,
            safety_note: "Connects to the official `codex` CLI over App Server (`codex app-server`) using your own ChatGPT/OpenAI login or API key. Never spoofs client IDs, user-agents or OAuth apps, and never reads tokens from other apps.".into(),
            runtime_fields: vec![
                DriverFieldDescriptor {
                    key: "binaryPath".into(),
                    label: "Binary path".into(),
                    description: "Path to the Codex binary used by this instance.".into(),
                    placeholder: "codex".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "homePath".into(),
                    label: "CODEX_HOME path".into(),
                    description: "Custom Codex home and config directory.".into(),
                    placeholder: "~/.codex".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "shadowHomePath".into(),
                    label: "Shadow home path".into(),
                    description: "Account-specific Codex home. Keeps auth.json separate while sharing state from CODEX_HOME.".into(),
                    placeholder: "~/.codex-t3/personal".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "launchArgs".into(),
                    label: "Launch arguments".into(),
                    description: "Additional CLI arguments passed to codex app-server on session start.".into(),
                    placeholder: "Optional".into(),
                    control: "args".into(),
                    options: Vec::new(),
                },
            ],
            env_fields: vec![
                DriverEnvFieldDescriptor {
                    name: "OPENAI_API_KEY".into(),
                    label: "OpenAI API key".into(),
                    description: "Optional. Overrides ChatGPT browser login for this instance.".into(),
                    placeholder: "sk-...".into(),
                    sensitive: true,
                },
                DriverEnvFieldDescriptor {
                    name: "OPENAI_BASE_URL".into(),
                    label: "OpenAI Base URL".into(),
                    description: "Optional custom OpenAI-compatible API endpoint.".into(),
                    placeholder: "https://api.openai.com/v1".into(),
                    sensitive: false,
                },
            ],
        }
    }

    fn prepare_runtime(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Result<(), String> {
        let layout = resolve_codex_home_layout(
            &instance.home_path,
            &instance.shadow_home_path,
            inherited_codex_home(resolved_env).as_deref(),
        );
        materialize_codex_shadow_home(&layout)
    }

    fn probe<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        resolved_env: &'a [(String, String)],
        _probe_cwd: &'a Path,
    ) -> BoxFuture<'a, DriverProbeOutput> {
        Box::pin(async move {
            let mut out = DriverProbeOutput {
                supported_modes: vec![
                    "default".into(),
                    "plan".into(),
                    "auto-edit".into(),
                    "full-auto".into(),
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
            if let Err(err) = self.prepare_runtime(instance, resolved_env) {
                out.error = Some(err);
                return out;
            }
            let (env, active_dir) = build_codex_env(instance, resolved_env);
            let resolved = resolve_binary(Some("codex"), &instance.binary_path);
            out.installed = resolved.is_some();
            out.resolved_path = resolved.clone();

            let Some(bin) = resolved else {
                out.auth = ProviderAuthStatus {
                    status: "not_installed".into(),
                    hint: "Install Codex CLI (`codex`) or set Binary path.".into(),
                    ..Default::default()
                };
                return out;
            };

            match probe_codex_app_server(&bin, &env, &instance.launch_args).await {
                Ok((ver, auth, models)) => {
                    out.version = ver;
                    out.auth = auth;
                    out.models = models;
                }
                Err(_) => {
                    out.auth = fallback_auth_presence(&active_dir, &env);
                }
            }

            if out.version.is_none() {
                match probe_cli_version(&bin, &env, &[]).await {
                    Ok(v) => out.version = Some(v),
                    Err(err) => out.error = Some(err),
                }
            }

            // Fallback ONLY to the live CLI's own local cache file (never hardcoded models).
            if out.models.is_empty() && out.auth.is_authenticated() {
                out.models = read_models_cache_in_dir(&active_dir);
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
        self.prepare_runtime(instance, resolved_env)?;
        let executable = resolve_binary(Some("codex"), &instance.binary_path).ok_or_else(|| {
            "Codex CLI (`codex`) was not found. Install it or set Binary path in Settings → Providers."
                .to_string()
        })?;
        let (env_vars, _) = build_codex_env(instance, resolved_env);

        let mut args = vec!["exec".to_string()];
        if let Some(session_id) = resume_session_id.filter(|s| !s.trim().is_empty()) {
            args.push("resume".into());
            args.push("--json".into());
            if !instance.model.trim().is_empty() {
                args.push("-m".into());
                args.push(instance.model.trim().to_string());
            }
            if !instance.reasoning_effort.trim().is_empty() {
                args.push("-c".into());
                args.push(format!(
                    "model_reasoning_effort=\"{}\"",
                    instance.reasoning_effort.trim()
                ));
            }
            args.extend(instance.launch_args.iter().cloned());
            args.push(session_id.trim().to_string());
            args.push("-".into());
        } else {
            args.push("--json".into());
            args.push("--skip-git-repo-check".into());
            args.push("-C".into());
            args.push(cwd.to_string_lossy().into_owned());
            if !instance.model.trim().is_empty() {
                args.push("-m".into());
                args.push(instance.model.trim().to_string());
            }
            if !instance.reasoning_effort.trim().is_empty() {
                args.push("-c".into());
                args.push(format!(
                    "model_reasoning_effort=\"{}\"",
                    instance.reasoning_effort.trim()
                ));
            }
            match instance.approval_mode.as_str() {
                "plan" | "read-only" => {
                    args.push("-s".into());
                    args.push("read-only".into());
                }
                "full-auto" | "danger-full-access" | "bypassPermissions" => {
                    args.push("--dangerously-bypass-approvals-and-sandbox".into());
                }
                _ => {
                    args.push("-s".into());
                    args.push("workspace-write".into());
                }
            }
            args.extend(instance.launch_args.iter().cloned());
            args.push("-".into());
        }

        Ok(CliInvocation {
            executable,
            args,
            env_vars,
            env_removals: Vec::new(),
            stdin_prompt: Some(prompt.to_string()),
            cwd: cwd.to_path_buf(),
        })
    }

    fn run_native_turn<'a>(
        &'a self,
        ctx: NativeTurnContext<'a>,
    ) -> Option<BoxFuture<'a, Result<ProtocolTurnResult, String>>> {
        Some(Box::pin(run_codex_app_server_turn(ctx)))
    }

    fn parse_stream_line(&self, line: &str) -> Vec<ExternalEvent> {
        parse_codex_exec_event(line)
    }

    fn build_login_command(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Result<DriverAuthCommand, String> {
        self.prepare_runtime(instance, resolved_env)?;
        let executable = resolve_binary(Some("codex"), &instance.binary_path)
            .ok_or_else(|| "Codex CLI (`codex`) was not found on PATH.".to_string())?;
        let (env_vars, _) = build_codex_env(instance, resolved_env);
        let args = vec!["login".into()];
        let display_command = format!("{} login", executable.display());
        Ok(DriverAuthCommand {
            executable,
            args,
            env_vars,
            env_removals: Vec::new(),
            display_command,
            requires_tty: false,
            accepts_stdin: false,
            input_prompt: None,
            suppress_auto_browser: false,
        })
    }

    fn build_logout_command(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Option<Result<DriverAuthCommand, String>> {
        Some((|| {
            let executable = resolve_binary(Some("codex"), &instance.binary_path)
                .ok_or_else(|| "Codex CLI (`codex`) was not found on PATH.".to_string())?;
            let (env_vars, _) = build_codex_env(instance, resolved_env);
            let args = vec!["logout".into()];
            let display_command = format!("{} logout", executable.display());
            Ok(DriverAuthCommand {
                executable,
                args,
                env_vars,
                env_removals: Vec::new(),
                display_command,
                requires_tty: false,
                accepts_stdin: false,
                input_prompt: None,
                suppress_auto_browser: false,
            })
        })())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_codex_account_and_models_without_hardcoded_fallback() {
        let acct = parse_codex_account_read(&json!({
            "account": {
                "type": "chatgpt",
                "email": "dev@example.com",
                "planType": "free"
            }
        }));
        assert!(acct.is_authenticated());
        assert_eq!(acct.email.as_deref(), Some("dev@example.com"));
        assert_eq!(acct.plan_label.as_deref(), Some("ChatGPT Free Subscription"));

        let unauth = parse_codex_account_read(&json!({ "account": null }));
        assert!(!unauth.is_authenticated());

        let models = parse_codex_app_server_models(&json!({
            "data": [{
                "id": "gpt-5.4",
                "displayName": "GPT-5.4",
                "isDefault": true,
                "defaultReasoningEffort": "high",
                "supportedReasoningEfforts": [
                    { "reasoningEffort": "low" },
                    { "reasoningEffort": "high" }
                ]
            }]
        }));
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "gpt-5.4");
        assert_eq!(models[0].supported_efforts, vec!["low", "high"]);
    }

    #[tokio::test]
    async fn disabled_codex_returns_zero_models() {
        let driver = CodexDriver;
        let inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Codex, false);
        let out = driver.probe(&inst, &[], Path::new(".")).await;
        assert!(out.models.is_empty());
    }
}
