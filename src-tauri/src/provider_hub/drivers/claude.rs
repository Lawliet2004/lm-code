//! Claude Code provider driver.
//!
//! Matches T3 Code's `ClaudeProvider.ts` + `ClaudeHome.ts` architecture:
//! - Strips nested host `CLAUDECODE*` env variables so spawned `claude` never
//!   inherits a parent session's socket/id
//! - Supports per-instance `CLAUDE_CONFIG_DIR` isolation and custom env vars
//! - Live capability/model/account discovery via Claude CLI's native
//!   stream-json control handshake (`control_request: initialize`) — NO prompt
//!   sent and NO tokens spent
//! - **ZERO hardcoded Claude model catalogs**: when disabled, missing, or
//!   unauthenticated, returns an empty model list so the user is prompted to
//!   authorize instead of seeing fake/static models.

use crate::provider_hub::commands::AgentCommand;
use crate::provider_hub::{
    process::{
        expand_tilde, extract_content_text, non_empty_str, probe_cli_version, read_json_line,
        resolve_binary, strip_ansi, wrap_stdio_command, write_json_line, DEFAULT_PROBE_TIMEOUT,
    },
    registry::{BoxFuture, DriverAuthCommand, DriverProbeOutput, ProviderDriver},
    types::{
        CliInvocation, DriverDescriptor, DriverEnvFieldDescriptor, DriverFieldDescriptor,
        ExternalEvent, ProviderAuthStatus, ProviderDriverKind, ProviderInstanceConfig,
        ProviderModelInfo,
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

pub struct ClaudeDriver;

/// Host session variables exported by a parent Claude Code session that MUST
/// be stripped before spawning child Claude processes (matching T3 Code's `ClaudeHome.ts`).
const CLAUDE_HOST_SESSION_VARS: &[&str] = &[
    "CLAUDECODE",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_HOST_SESSION_ID",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_MESSAGING_SOCKET",
    "CLAUDE_CODE_MESSAGING_TOKEN",
    "CLAUDE_CODE_EXECPATH",
    "CLAUDE_CODE_DESKTOP_APP_VERSION",
    "CLAUDE_EFFORT",
    "CLAUDE_PID",
    "CLAUDE_AGENT_SDK_VERSION",
];

fn claude_env_removals() -> Vec<String> {
    CLAUDE_HOST_SESSION_VARS
        .iter()
        .map(|s| (*s).to_string())
        .collect()
}

fn build_claude_env(
    instance: &ProviderInstanceConfig,
    resolved_env: &[(String, String)],
) -> (Vec<(String, String)>, Option<PathBuf>) {
    let mut env = resolved_env.to_vec();
    env.push(("CLAUDE_CODE_AUTO_CONNECT_IDE".into(), "0".into()));
    env.push(("CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL".into(), "1".into()));

    let config_dir = if !instance.home_path.trim().is_empty() {
        let dir = expand_tilde(&instance.home_path);
        env.retain(|(k, _)| k != "CLAUDE_CONFIG_DIR");
        env.push((
            "CLAUDE_CONFIG_DIR".into(),
            dir.to_string_lossy().into_owned(),
        ));
        Some(dir)
    } else {
        env.iter()
            .rev()
            .find(|(k, _)| k == "CLAUDE_CONFIG_DIR")
            .map(|(_, v)| expand_tilde(v))
            .or_else(|| {
                std::env::var("CLAUDE_CONFIG_DIR")
                    .ok()
                    .map(|v| expand_tilde(&v))
            })
    };

    (env, config_dir)
}

fn format_subscription_label(raw: &str) -> String {
    let norm: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    match norm.as_str() {
        "max" | "maxplan" | "max5" | "claudemaxsubscription" | "claudemax5xsubscription" => {
            "Claude Max Subscription".into()
        }
        "max20" | "claudemax20xsubscription" => "Claude Ultra Subscription".into(),
        "pro" | "claudeprosubscription" => "Claude Pro Subscription".into(),
        "team" | "claudeteamsubscription" => "Claude Team Subscription".into(),
        "enterprise" | "claudeenterprisesubscription" => "Claude Enterprise Subscription".into(),
        "free" | "claudefreesubscription" => "Claude Free Subscription".into(),
        _ => raw.trim().to_string(),
    }
}

/// Parse Claude CLI control-protocol `initialize` response into live account & models.
pub fn parse_claude_control_initialize(
    response: &Value,
) -> (ProviderAuthStatus, Vec<ProviderModelInfo>) {
    let payload = response
        .pointer("/response/response")
        .or_else(|| response.get("response"))
        .unwrap_or(response);

    let account = payload.get("account").unwrap_or(&Value::Null);
    let email = non_empty_str(account.get("email"));
    let subscription_type = non_empty_str(account.get("subscriptionType"))
        .or_else(|| non_empty_str(account.get("subscription_type")));
    let token_source = non_empty_str(account.get("tokenSource"))
        .or_else(|| non_empty_str(account.get("token_source")));
    let api_key_source = non_empty_str(account.get("apiKeySource"))
        .or_else(|| non_empty_str(account.get("api_key_source")));
    let api_provider = non_empty_str(account.get("apiProvider"))
        .or_else(|| non_empty_str(account.get("api_provider")));

    let has_api_key = api_key_source
        .as_deref()
        .is_some_and(|s| !s.is_empty() && !s.eq_ignore_ascii_case("none"));
    let non_first_party = api_provider
        .as_deref()
        .is_some_and(|s| !s.eq_ignore_ascii_case("firstParty"));
    let authenticated = non_first_party
        || token_source
            .as_deref()
            .is_some_and(|s| !s.eq_ignore_ascii_case("none"))
        || has_api_key
        || email.is_some()
        || subscription_type.is_some();

    let auth = if authenticated {
        let plan_label = if has_api_key {
            Some("Claude API Key".into())
        } else if let Some(sub) = subscription_type.as_deref() {
            Some(format_subscription_label(sub))
        } else if non_first_party {
            api_provider.clone()
        } else {
            Some("Claude Account".into())
        };
        let hint = plan_label
            .clone()
            .unwrap_or_else(|| "Claude CLI authenticated".into());
        ProviderAuthStatus {
            methods: vec![],
            status: "authenticated".into(),
            usage_label: None,
            usage_windows: Vec::new(),
            email,
            plan_label,
            method: if has_api_key {
                Some("apiKey".into())
            } else {
                subscription_type
            },
            hint,
        }
    } else {
        ProviderAuthStatus {
            methods: vec![],
            status: "unauthenticated".into(),
            usage_label: None,
            usage_windows: Vec::new(),
            email: None,
            plan_label: None,
            method: None,
            hint: "Authorize Claude to discover available models.".into(),
        }
    };

    let mut models = Vec::new();
    let mut seen = HashSet::new();
    if let Some(items) = payload.get("models").and_then(Value::as_array) {
        for item in items {
            let slug = non_empty_str(item.get("value"))
                .or_else(|| non_empty_str(item.get("id")))
                .or_else(|| non_empty_str(item.get("model")));
            let Some(slug) = slug else {
                continue;
            };
            if slug == "default" || !seen.insert(slug.clone()) {
                continue;
            }
            let name = non_empty_str(item.get("displayName"))
                .or_else(|| non_empty_str(item.get("name")))
                .unwrap_or_else(|| slug.clone());
            let description = non_empty_str(item.get("description")).unwrap_or_default();
            let supports_effort = item
                .get("supportsEffort")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let supported_efforts = if supports_effort {
                item.get("supportedEffortLevels")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(str::to_owned))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            let default_effort = non_empty_str(item.get("defaultEffort")).or_else(|| {
                supported_efforts
                    .contains(&"high".to_string())
                    .then(|| "high".into())
            });
            models.push(ProviderModelInfo {
                id: slug,
                name,
                description,
                is_default: models.is_empty(),
                is_custom: false,
                hidden: false,
                supported_efforts,
                default_effort,
            });
        }
    }

    (auth, models)
}

/// Probe `claude` CLI over its stream-json control handshake (`initialize`) to
/// read live account metadata and live models without sending a prompt.
async fn probe_claude_control_initialize(
    executable: &Path,
    cwd: &Path,
    env: &[(String, String)],
    removals: &[String],
) -> Result<(ProviderAuthStatus, Vec<ProviderModelInfo>), String> {
    let mut cmd = Command::new(executable);
    cmd.args([
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
        "--allowedTools",
        "",
    ]);
    cmd.current_dir(cwd);
    for key in removals {
        cmd.env_remove(key);
    }
    for (k, v) in env {
        cmd.env(k, v);
    }

    let mut child = wrap_stdio_command(cmd, false)
        .spawn()
        .map_err(|e| format!("Could not start claude probe: {e}"))?;
    let mut stdin = child.stdin().take().ok_or("claude stdin unavailable")?;
    let stdout = child.stdout().take().ok_or("claude stdout unavailable")?;
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();

    let run = async {
        write_json_line(
            &mut stdin,
            &json!({
                "type": "control_request",
                "request_id": "lmcode-init-1",
                "request": { "subtype": "initialize" }
            }),
        )
        .await?;

        while let Some(msg) = read_json_line(&mut reader, &mut buf).await? {
            if msg.get("type").and_then(Value::as_str) == Some("control_response") {
                return Ok::<_, String>(parse_claude_control_initialize(&msg));
            }
        }
        Err("Claude CLI closed before responding to control initialize.".into())
    };

    let result = tokio::time::timeout(DEFAULT_PROBE_TIMEOUT, run)
        .await
        .map_err(|_| "Claude capability probe timed out.".to_string());
    let _ = child.start_kill();
    let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;
    result?
}

/// Read-only `claude auth status` fallback when control-protocol init is unavailable.
async fn probe_claude_auth_status(
    executable: &Path,
    env: &[(String, String)],
    removals: &[String],
    config_dir: Option<&Path>,
) -> ProviderAuthStatus {
    let mut cmd = Command::new(executable);
    cmd.args(["auth", "status", "--json"])
        .kill_on_drop(true)
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for key in removals {
        cmd.env_remove(key);
    }
    for (k, v) in env {
        cmd.env(k, v);
    }
    let Ok(output) = tokio::time::timeout(Duration::from_secs(5), cmd.output()).await else {
        return ProviderAuthStatus {
            methods: vec![],
            status: "error".into(),
            hint: "Claude account check timed out.".into(),
            ..Default::default()
        };
    };
    if let Ok(output) = output {
        let text = strip_ansi(&String::from_utf8_lossy(&output.stdout));
        if let Ok(val) = serde_json::from_str::<Value>(text.trim()) {
            let logged_in = val
                .get("loggedIn")
                .or_else(|| val.get("authenticated"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if logged_in {
                let email = non_empty_str(val.get("email"));
                let sub = non_empty_str(val.get("subscriptionType"))
                    .or_else(|| non_empty_str(val.get("authMethod")));
                let plan_label = sub.as_deref().map(format_subscription_label);
                return ProviderAuthStatus {
                    methods: vec![],
                    status: "authenticated".into(),
                    usage_label: None,
                    usage_windows: Vec::new(),
                    email,
                    plan_label: plan_label.clone(),
                    method: sub,
                    hint: plan_label.unwrap_or_else(|| "Claude CLI authenticated".into()),
                };
            }
            return ProviderAuthStatus {
                methods: vec![],
                status: "unauthenticated".into(),
                hint: "Click Authorize or run `claude auth login` to sign in.".into(),
                ..Default::default()
            };
        }
    }

    // A stray env var or credentials file is NOT proof of a live login. Only the
    // official CLI's own status/control-protocol answer counts.
    let _ = config_dir;
    ProviderAuthStatus {
        methods: vec![],
        status: "unauthenticated".into(),
        hint: "Could not confirm Claude login. Click Authorize or run `claude auth login`.".into(),
        ..Default::default()
    }
}

/// Separate a command's own exit code and output from a tool failure, so the
/// transcript shows the reason instead of a generic error.
fn claude_tool_finished(call_id: String, is_error: bool, output: String) -> ExternalEvent {
    let some = |text: &str| Some(text.trim().to_owned()).filter(|s| !s.is_empty());
    if !is_error {
        return ExternalEvent::ToolFinished {
            call_id,
            exit_code: Some(0),
            output: Some(output).filter(|s| !s.is_empty()),
            error: None,
        };
    }
    let text = output.trim();
    let text = text
        .strip_prefix("<tool_use_error>")
        .map(|t| t.strip_suffix("</tool_use_error>").unwrap_or(t))
        .unwrap_or(text);
    if let Some((code, rest)) = text.strip_prefix("Exit code ").and_then(|rest| {
        let (code, body) = rest.split_once('\n').unwrap_or((rest, ""));
        Some((code.trim().parse::<i32>().ok()?, body))
    }) {
        return ExternalEvent::ToolFinished {
            call_id,
            exit_code: Some(code),
            output: some(rest),
            error: None,
        };
    }
    ExternalEvent::ToolFinished {
        call_id,
        exit_code: Some(1),
        output: None,
        error: some(text),
    }
}

/// Parse one stdout line from `claude -p --output-format stream-json --verbose`
/// (shared with compatible stream-json CLIs like Grok and Antigravity fallback).
pub fn parse_claude_stream_event(line: &str) -> Vec<ExternalEvent> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        return Vec::new();
    };
    let mut events = Vec::new();
    if let Some(session_id) = non_empty_str(val.get("session_id"))
        .or_else(|| non_empty_str(val.get("conversation_id")))
        .or_else(|| non_empty_str(val.get("conversationId")))
    {
        events.push(ExternalEvent::SessionId(session_id));
    }

    // Subagent prose is addressed to the parent agent, not to the user. Its
    // tools stay visible because they are real work in the workspace.
    let subagent = non_empty_str(val.get("parent_tool_use_id")).is_some();
    match val.get("type").and_then(Value::as_str).unwrap_or("") {
        "control_request" => events.push(ExternalEvent::ControlRequest(val.clone())),
        "stream_event" if subagent => {}
        "stream_event" => {
            if let Some(inner) = val.get("event") {
                if inner.get("type").and_then(Value::as_str) == Some("content_block_start") {
                    events.push(ExternalEvent::BlockStart);
                }
                if inner.get("type").and_then(Value::as_str) == Some("content_block_delta") {
                    if let Some(delta) = inner.get("delta") {
                        match delta.get("type").and_then(Value::as_str).unwrap_or("") {
                            "text_delta" => {
                                if let Some(text) = delta.get("text").and_then(Value::as_str) {
                                    if !text.is_empty() {
                                        events.push(ExternalEvent::TextDelta(text.to_string()));
                                    }
                                }
                            }
                            "thinking_delta" => {
                                if let Some(thinking) =
                                    delta.get("thinking").and_then(Value::as_str)
                                {
                                    if !thinking.is_empty() {
                                        events.push(ExternalEvent::ReasoningDelta(
                                            thinking.to_string(),
                                        ));
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
        "assistant" => {
            if let Some(content) = val
                .pointer("/message/content")
                .or_else(|| val.get("content"))
                .and_then(Value::as_array)
            {
                for block in content {
                    match block.get("type").and_then(Value::as_str).unwrap_or("") {
                        "text" | "thinking" if subagent => {}
                        "text" => {
                            if let Some(text) = block.get("text").and_then(Value::as_str) {
                                if !text.is_empty() {
                                    events.push(ExternalEvent::TextSnapshot(text.to_string()));
                                }
                            }
                        }
                        "thinking" => {
                            if let Some(thinking) = block.get("thinking").and_then(Value::as_str) {
                                if !thinking.is_empty() {
                                    events.push(ExternalEvent::ReasoningSnapshot(
                                        thinking.to_string(),
                                    ));
                                }
                            }
                        }
                        "tool_use" => {
                            let call_id = non_empty_str(block.get("id"))
                                .unwrap_or_else(|| format!("tool-{}", uuid::Uuid::new_v4()));
                            let name =
                                non_empty_str(block.get("name")).unwrap_or_else(|| "tool".into());
                            let input = block.get("input").cloned().unwrap_or_else(|| json!({}));
                            let command = non_empty_str(input.get("command"));
                            events.push(ExternalEvent::ToolStarted {
                                call_id,
                                name,
                                command,
                                arguments: input,
                            });
                        }
                        _ => {}
                    }
                }
            } else if let Some(text) = val
                .pointer("/message/text")
                .or_else(|| val.get("text"))
                .and_then(Value::as_str)
            {
                if !text.is_empty() && !subagent {
                    events.push(ExternalEvent::TextSnapshot(text.to_string()));
                }
            }
        }
        "user" => {
            if let Some(content) = val
                .pointer("/message/content")
                .or_else(|| val.get("content"))
                .and_then(Value::as_array)
            {
                for block in content {
                    if block.get("type").and_then(Value::as_str) == Some("tool_result") {
                        let call_id = non_empty_str(block.get("tool_use_id"))
                            .unwrap_or_else(|| "tool".into());
                        let is_error = block
                            .get("is_error")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let output = extract_content_text(block.get("content"));
                        if let Some(changes) = val
                            .get("tool_use_result")
                            .filter(|_| !is_error)
                            .and_then(crate::provider_hub::edits::from_claude_result)
                        {
                            events.push(ExternalEvent::ToolChanges {
                                call_id: call_id.clone(),
                                changes,
                            });
                        }
                        events.push(claude_tool_finished(call_id, is_error, output));
                    }
                }
            }
        }
        "result" => {
            let is_error = val
                .get("is_error")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if let Some(usage) = val.get("usage") {
                events.push(ExternalEvent::Usage(usage.clone()));
            }
            if is_error {
                let err = non_empty_str(val.get("result"))
                    .or_else(|| non_empty_str(val.get("error")))
                    .unwrap_or_else(|| "External harness returned an error.".into());
                events.push(ExternalEvent::Error(err));
            } else if let Some(result_text) = val
                .get("result")
                .or_else(|| val.get("response"))
                .and_then(Value::as_str)
            {
                if !result_text.is_empty() {
                    events.push(ExternalEvent::TextFinal(result_text.to_string()));
                }
            }
            events.push(ExternalEvent::Done);
        }
        "error" => {
            let msg = non_empty_str(val.pointer("/error/message"))
                .or_else(|| non_empty_str(val.get("message")))
                .unwrap_or_else(|| "External harness error.".into());
            events.push(ExternalEvent::Error(msg));
        }
        _ => {}
    }
    events
}

impl ProviderDriver for ClaudeDriver {
    fn kind(&self) -> ProviderDriverKind {
        ProviderDriverKind::Claude
    }

    fn descriptor(&self) -> DriverDescriptor {
        DriverDescriptor {
            kind: ProviderDriverKind::Claude,
            display_name: "Claude".into(),
            short_description: "Anthropic Claude Code CLI with live model discovery and isolated config directories.".into(),
            protocol_label: "Stream JSON".into(),
            default_binary: "claude".into(),
            default_home_dir: "~/.claude".into(),
            supports_multiple_instances: true,
            supports_shadow_home: false,
            supports_in_app_auth: true,
            featured: true,
            safety_note: "Spawns the official `claude` CLI subprocess using your own Anthropic login or API key. Models are discovered dynamically from your authorized CLI. Never spoofs client IDs, user-agents or OAuth apps, and never reads tokens from other apps.".into(),
            runtime_fields: vec![
                DriverFieldDescriptor {
                    key: "binaryPath".into(),
                    label: "Binary path".into(),
                    description: "Path to the Claude binary used by this instance.".into(),
                    placeholder: "claude".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "homePath".into(),
                    label: "CLAUDE_CONFIG_DIR path".into(),
                    description: "Custom Claude home and config directory. Keeps .claude.json and .claude separate.".into(),
                    placeholder: "~/.claude".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "launchArgs".into(),
                    label: "Launch arguments".into(),
                    description: "Additional CLI arguments passed on session start.".into(),
                    placeholder: "e.g. --chrome".into(),
                    control: "args".into(),
                    options: Vec::new(),
                },
            ],
            env_fields: vec![
                DriverEnvFieldDescriptor {
                    name: "ANTHROPIC_API_KEY".into(),
                    label: "Anthropic API key".into(),
                    description: "Optional. Overrides Claude account browser sign-in for this instance.".into(),
                    placeholder: "sk-ant-...".into(),
                    sensitive: true,
                },
                DriverEnvFieldDescriptor {
                    name: "ANTHROPIC_BASE_URL".into(),
                    label: "Anthropic Base URL".into(),
                    description: "Optional gateway or Bedrock/Vertex proxy URL.".into(),
                    placeholder: "https://api.anthropic.com".into(),
                    sensitive: false,
                },
            ],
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
                    "acceptEdits".into(),
                    "dontAsk".into(),
                    "bypassPermissions".into(),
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
            let (env, config_dir) = build_claude_env(instance, resolved_env);
            let removals = claude_env_removals();
            let resolved = resolve_binary(Some("claude"), &instance.binary_path);
            out.installed = resolved.is_some();
            out.resolved_path = resolved.clone();

            let Some(bin) = resolved else {
                out.auth = ProviderAuthStatus {
                    status: "not_installed".into(),
                    hint: "Install Claude Code (`claude`) or set Binary path, then authorize."
                        .into(),
                    ..Default::default()
                };
                return out;
            };

            match probe_cli_version(&bin, &env, &removals).await {
                Ok(v) => out.version = Some(v),
                Err(err) => out.error = Some(err),
            }

            // Live control-protocol discovery (returns real models + account without hardcoding).
            match probe_claude_control_initialize(&bin, probe_cwd, &env, &removals).await {
                Ok((auth, models)) => {
                    out.auth = auth;
                    if out.auth.is_authenticated() {
                        out.models = models;
                    }
                }
                Err(error) => {
                    out.auth =
                        probe_claude_auth_status(&bin, &env, &removals, config_dir.as_deref())
                            .await;
                    if out.auth.status == "error" {
                        out.error = Some(out.auth.hint.clone());
                    } else if out.auth.is_authenticated() {
                        out.error = Some(error);
                    }
                }
            }
            // NEVER inject hardcoded Claude models if discovery returned none.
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
        let executable = resolve_binary(Some("claude"), &instance.binary_path).ok_or_else(|| {
            "Claude Code CLI (`claude`) was not found. Install it or set Binary path in Settings → Providers."
                .to_string()
        })?;
        let (env_vars, _) = build_claude_env(instance, resolved_env);

        let mut args = vec![
            "-p".into(),
            "--output-format".into(),
            "stream-json".into(),
            "--verbose".into(),
            "--include-partial-messages".into(),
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
                args.push("--permission-mode".into());
                args.push("plan".into());
            }
            "acceptEdits" | "auto-edit" | "accept-edits" => {
                args.push("--permission-mode".into());
                args.push("acceptEdits".into());
            }
            "dontAsk" => {
                args.push("--permission-mode".into());
                args.push("dontAsk".into());
            }
            "bypassPermissions" | "full-auto" | "danger-full-access" => {
                args.push("--permission-mode".into());
                args.push("bypassPermissions".into());
            }
            _ => {}
        }
        let content = crate::attachments::model_content(prompt)?;
        if content
            .as_array()
            .is_some_and(|parts| parts.iter().any(|part| part["type"] == "video_url"))
        {
            return Err("Claude Code does not accept video attachments.".into());
        }
        // Without a prompt handler Claude denies every tool that needs a
        // decision, which used to surface as unexplained red errors. Route the
        // request to LM Code unless the user chose "never ask" or their own
        // handler.
        let interactive = instance.approval_mode != "dontAsk"
            && !instance.launch_args.iter().any(|arg| {
                arg.starts_with("--permission-prompt") || arg.starts_with("--input-format")
            });
        if interactive {
            args.extend(["--permission-prompt-tool".into(), "stdio".into()]);
        }
        let stdin_prompt = if interactive || content.is_array() {
            args.extend(["--input-format".into(), "stream-json".into()]);
            let content = if content.is_array() {
                crate::claude_adapter::user_content(content)
            } else {
                json!(prompt)
            };
            let input = json!({"type":"user","message":{"role":"user","content":content}});
            format!("{input}\n")
        } else {
            prompt.to_string()
        };
        args.extend(instance.launch_args.iter().cloned());

        Ok(CliInvocation {
            interactive,
            temp_files: Vec::new(),
            executable,
            args,
            env_vars,
            env_removals: claude_env_removals(),
            stdin_prompt: Some(stdin_prompt),
            cwd: cwd.to_path_buf(),
        })
    }

    fn parse_stream_line(&self, line: &str) -> Vec<ExternalEvent> {
        parse_claude_stream_event(line)
    }

    fn list_commands<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        invocation: &'a CliInvocation,
        _resume: Option<&'a str>,
        _tools: bool,
    ) -> Option<BoxFuture<'a, Result<Vec<AgentCommand>, String>>> {
        Some(Box::pin(crate::provider_hub::commands::claude(
            invocation,
            instance.effective_display_name(),
        )))
    }

    fn build_login_command(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Result<DriverAuthCommand, String> {
        let executable = resolve_binary(Some("claude"), &instance.binary_path)
            .ok_or_else(|| "Claude Code CLI (`claude`) was not found on PATH.".to_string())?;
        let (env_vars, _) = build_claude_env(instance, resolved_env);
        let args = vec!["auth".into(), "login".into()];
        let display_command = format!("{} auth login", executable.display());
        Ok(DriverAuthCommand {
            executable,
            args,
            env_vars,
            env_removals: claude_env_removals(),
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
            let executable = resolve_binary(Some("claude"), &instance.binary_path)
                .ok_or_else(|| "Claude Code CLI (`claude`) was not found on PATH.".to_string())?;
            let (env_vars, _) = build_claude_env(instance, resolved_env);
            let args = vec!["auth".into(), "logout".into()];
            let display_command = format!("{} auth logout", executable.display());
            Ok(DriverAuthCommand {
                executable,
                args,
                env_vars,
                env_removals: claude_env_removals(),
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
    fn result_includes_cache_reads_and_creations_once() {
        let raw = serde_json::json!({"type":"result","usage":{
            "input_tokens": 10, "cache_read_input_tokens": 90,
            "cache_creation_input_tokens": 5, "output_tokens": 7
        }});
        let events = parse_claude_stream_event(&raw.to_string());
        let mut counters = crate::inference::InferenceUsage::default();
        for event in events {
            if let ExternalEvent::Usage(usage) = event {
                counters.observe(&serde_json::json!({"usage":usage}));
            }
        }
        assert_eq!(counters.input_tokens, Some(105));
        assert_eq!(counters.cached_tokens, Some(90));
        assert_eq!(counters.cache_write_tokens, Some(5));
        assert_eq!(counters.output_tokens, Some(7));
    }

    #[test]
    fn tool_failures_keep_their_reason_and_exit_code() {
        let finish = |text: &str| {
            parse_claude_stream_event(
                &json!({"type":"user","message":{"content":[{"type":"tool_result",
                    "tool_use_id":"t","is_error":true,"content":text}]}})
                .to_string(),
            )
        };
        assert_eq!(
            finish("<tool_use_error>File does not exist.</tool_use_error>"),
            vec![ExternalEvent::ToolFinished {
                call_id: "t".into(),
                exit_code: Some(1),
                output: None,
                error: Some("File does not exist.".into()),
            }]
        );
        assert_eq!(
            finish("Exit code 127\nsh: nope: not found"),
            vec![ExternalEvent::ToolFinished {
                call_id: "t".into(),
                exit_code: Some(127),
                output: Some("sh: nope: not found".into()),
                error: None,
            }]
        );
    }

    #[test]
    fn subagent_prose_is_hidden_but_its_tools_are_not() {
        let events = parse_claude_stream_event(
            &json!({"type":"assistant","parent_tool_use_id":"task","message":{"content":[
                {"type":"text","text":"internal"},
                {"type":"thinking","thinking":"internal"},
                {"type":"tool_use","id":"r","name":"Read","input":{}}]}})
            .to_string(),
        );
        assert_eq!(events.len(), 1);
        assert!(matches!(&events[0], ExternalEvent::ToolStarted { name, .. } if name == "Read"));
    }

    #[test]
    fn parses_live_claude_control_initialize_models_and_account() {
        let frame = json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": "lmcode-init-1",
                "response": {
                    "account": {
                        "email": "ada@anthropic.test",
                        "subscriptionType": "max",
                        "tokenSource": "oauth",
                        "apiKeySource": "none"
                    },
                    "models": [
                        { "value": "default", "displayName": "Default" },
                        {
                            "value": "claude-sonnet-live-1",
                            "displayName": "Claude Sonnet Live",
                            "supportsEffort": true,
                            "supportedEffortLevels": ["low", "medium", "high"]
                        }
                    ]
                }
            }
        });
        let (auth, models) = parse_claude_control_initialize(&frame);
        assert!(auth.is_authenticated());
        assert_eq!(auth.email.as_deref(), Some("ada@anthropic.test"));
        assert_eq!(auth.plan_label.as_deref(), Some("Claude Max Subscription"));
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "claude-sonnet-live-1");
        assert_eq!(models[0].supported_efforts, vec!["low", "medium", "high"]);
    }

    #[tokio::test]
    async fn uninstalled_or_disabled_claude_never_returns_hardcoded_models() {
        let driver = ClaudeDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Claude, true);
        inst.binary_path = "/nonexistent/path/to/claude".into();
        let out = driver.probe(&inst, &[], Path::new(".")).await;
        assert!(!out.installed);
        assert!(
            out.models.is_empty(),
            "Claude must never fabricate hardcoded models when binary is absent"
        );
    }

    #[tokio::test]
    async fn missing_claude_binary_has_no_models_even_with_api_key_or_config_file() {
        let home = tempfile::tempdir().unwrap();
        std::fs::write(home.path().join(".claude.json"), "{}").unwrap();
        std::fs::write(home.path().join(".credentials.json"), "{}").unwrap();
        let driver = ClaudeDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Claude, true);
        inst.binary_path = "/nonexistent/path/to/claude".into();
        inst.home_path = home.path().to_string_lossy().into_owned();
        let env = vec![("ANTHROPIC_API_KEY".to_string(), "sk-ant-test".to_string())];
        let out = driver.probe(&inst, &env, Path::new(".")).await;
        assert!(!out.installed);
        assert_eq!(out.auth.status, "not_installed");
        assert!(!out.auth.is_authenticated());
        assert!(out.models.is_empty());
    }

    #[tokio::test]
    async fn api_key_env_and_config_file_alone_do_not_authenticate() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".credentials.json"), "{}").unwrap();
        // `false` exits non-zero without JSON, so the official status probe fails.
        let env = vec![("ANTHROPIC_API_KEY".to_string(), "sk-ant-test".to_string())];
        let auth =
            probe_claude_auth_status(Path::new("/bin/false"), &env, &[], Some(dir.path())).await;
        assert!(!auth.is_authenticated());
    }

    #[cfg(unix)]
    #[test]
    fn builds_cli_flags_for_claude_native_permission_modes() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let fake_bin = dir.path().join("claude");
        std::fs::write(&fake_bin, "#!/bin/sh\nexit 0\n").unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let driver = ClaudeDriver;
        let mut account = ProviderInstanceConfig::default_for(ProviderDriverKind::Claude, true);
        account.binary_path = fake_bin.to_string_lossy().into_owned();
        let prompt = json!({"kind":"lmcode-attachments-v1","text":"inspect","attachments":[
            {"name":"screen.png","imageUrl":"data:image/png;base64,aGVsbG8="}
        ]}).to_string();
        let invocation = driver.build_cli_invocation(&account, &[], &prompt, dir.path(), None).unwrap();
        assert!(invocation.args.windows(2).any(|w| w == ["--input-format", "stream-json"]));
        let input: Value = serde_json::from_str(&invocation.stdin_prompt.unwrap()).unwrap();
        assert_eq!(input["message"]["content"][0]["text"], "inspect");
        assert_eq!(input["message"]["content"][2]["source"]["media_type"], "image/png");

        for (mode, expected) in [
            ("plan", "plan"),
            ("acceptEdits", "acceptEdits"),
            ("dontAsk", "dontAsk"),
            ("bypassPermissions", "bypassPermissions"),
        ] {
            let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Claude, true);
            inst.binary_path = fake_bin.to_string_lossy().into_owned();
            inst.approval_mode = mode.into();
            let inv = driver
                .build_cli_invocation(&inst, &[], "hi", dir.path(), None)
                .unwrap();
            assert!(
                inv.args
                    .windows(2)
                    .any(|w| w == ["--permission-mode", expected]),
                "expected --permission-mode {expected} in {:?}",
                inv.args
            );
            assert_eq!(inv.interactive, mode != "dontAsk");
            assert_eq!(
                inv.args.iter().any(|arg| arg == "--permission-prompt-tool"),
                inv.interactive
            );
        }
    }
}
