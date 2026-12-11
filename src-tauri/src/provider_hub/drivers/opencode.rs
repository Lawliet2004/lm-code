//! OpenCode (`opencode`) provider driver.
//!
//! Discovers models dynamically via `opencode models`, streams headless turns
//! via `opencode run --format json`, and authorizes via `opencode auth login`.
//! Zero hardcoded model catalogs.

use crate::provider_hub::{
    process::{non_empty_str, probe_cli_version, resolve_binary, strip_ansi},
    registry::{BoxFuture, DriverAuthCommand, DriverProbeOutput, ProviderDriver},
    types::{
        CliInvocation, DriverDescriptor, DriverFieldDescriptor, ExternalEvent, ProviderAuthStatus,
        ProviderDriverKind, ProviderInstanceConfig, ProviderModelInfo,
    },
};
use serde_json::{json, Value};
use std::{collections::HashSet, path::Path, process::Stdio, time::Duration};
use tokio::process::Command;

pub struct OpenCodeDriver;

/// Parse `opencode models` stdout lines (`<provider>/<model>`).
pub fn parse_opencode_models_output(raw: &str) -> Vec<ProviderModelInfo> {
    let clean = strip_ansi(raw);
    let mut models = Vec::new();
    let mut seen = HashSet::new();
    for line in clean.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.contains(' ')
            || !trimmed.contains('/')
            || trimmed.starts_with("http")
        {
            continue;
        }
        if !seen.insert(trimmed.to_string()) {
            continue;
        }
        let name = trimmed
            .split_once('/')
            .map(|(provider, model)| format!("{model} ({provider})"))
            .unwrap_or_else(|| trimmed.to_string());
        models.push(ProviderModelInfo {
            id: trimmed.to_string(),
            name,
            description: String::new(),
            is_default: models.is_empty(),
            is_custom: false,
            hidden: false,
            supported_efforts: Vec::new(),
            default_effort: None,
        });
    }
    models
}

/// Parse one JSON event line from `opencode run --format json`.
pub fn parse_opencode_json_event(line: &str) -> Vec<ExternalEvent> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        return Vec::new();
    };
    let mut events = Vec::new();
    if let Some(sid) = non_empty_str(val.get("sessionID"))
        .or_else(|| non_empty_str(val.get("session_id")))
        .or_else(|| non_empty_str(val.pointer("/part/sessionID")))
    {
        events.push(ExternalEvent::SessionId(sid));
    }
    match val.get("type").and_then(Value::as_str).unwrap_or("") {
        "text" => {
            if let Some(text) = non_empty_str(val.pointer("/part/text"))
                .or_else(|| non_empty_str(val.get("text")))
            {
                events.push(ExternalEvent::TextDelta(text));
            }
        }
        "reasoning" => {
            if let Some(text) = non_empty_str(val.pointer("/part/text"))
                .or_else(|| non_empty_str(val.get("text")))
            {
                events.push(ExternalEvent::ReasoningDelta(text));
            }
        }
        "tool_use" => {
            let call_id = non_empty_str(val.pointer("/part/callID"))
                .or_else(|| non_empty_str(val.pointer("/part/id")))
                .unwrap_or_else(|| format!("opencode-tool-{}", uuid::Uuid::new_v4()));
            let name = non_empty_str(val.pointer("/part/tool"))
                .unwrap_or_else(|| "tool".into());
            let state = val.pointer("/part/state").unwrap_or(&Value::Null);
            let input = state.get("input").cloned().unwrap_or_else(|| json!({}));
            events.push(ExternalEvent::ToolStarted {
                call_id: call_id.clone(),
                name,
                command: non_empty_str(input.get("command")),
                arguments: input,
            });
            if state.get("status").and_then(Value::as_str) == Some("completed") {
                events.push(ExternalEvent::ToolFinished {
                    call_id,
                    exit_code: Some(0),
                    output: non_empty_str(state.get("output")),
                    error: None,
                });
            }
        }
        "step_finish" => {
            events.push(ExternalEvent::Done);
        }
        "error" => {
            let msg = non_empty_str(val.pointer("/error/message"))
                .or_else(|| non_empty_str(val.get("message")))
                .unwrap_or_else(|| "OpenCode error.".into());
            events.push(ExternalEvent::Error(msg));
        }
        _ => {}
    }
    events
}

impl ProviderDriver for OpenCodeDriver {
    fn kind(&self) -> ProviderDriverKind {
        ProviderDriverKind::OpenCode
    }

    fn descriptor(&self) -> DriverDescriptor {
        DriverDescriptor {
            kind: ProviderDriverKind::OpenCode,
            display_name: "OpenCode".into(),
            short_description: "OpenCode CLI with live multi-provider model discovery.".into(),
            protocol_label: "CLI JSON".into(),
            default_binary: "opencode".into(),
            default_home_dir: "~/.config/opencode".into(),
            supports_multiple_instances: true,
            supports_shadow_home: false,
            supports_in_app_auth: true,
            featured: false,
            safety_note: "Connects to the official `opencode` CLI using your configured OpenCode providers and credentials. Never spoofs client IDs, user-agents or OAuth apps, and never reads tokens from other apps.".into(),
            runtime_fields: vec![
                DriverFieldDescriptor {
                    key: "binaryPath".into(),
                    label: "Binary path".into(),
                    description: "Path to the OpenCode binary.".into(),
                    placeholder: "opencode".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "launchArgs".into(),
                    label: "Launch arguments".into(),
                    description: "Additional CLI arguments passed to `opencode run`.".into(),
                    placeholder: "Optional".into(),
                    control: "args".into(),
                    options: Vec::new(),
                },
            ],
            env_fields: Vec::new(),
        }
    }

    fn probe<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        resolved_env: &'a [(String, String)],
        _probe_cwd: &'a Path,
    ) -> BoxFuture<'a, DriverProbeOutput> {
        Box::pin(async move {
            let mut out = DriverProbeOutput {
                supported_modes: vec!["default".into(), "auto".into()],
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
            let resolved = resolve_binary(Some("opencode"), &instance.binary_path);
            out.installed = resolved.is_some();
            out.resolved_path = resolved.clone();

            let Some(bin) = resolved else {
                out.auth = ProviderAuthStatus {
                    status: "not_installed".into(),
                    hint: "Install OpenCode (`opencode`) or set Binary path.".into(),
                    ..Default::default()
                };
                return out;
            };

            match probe_cli_version(&bin, resolved_env, &[]).await {
                Ok(v) => out.version = Some(v),
                Err(err) => out.error = Some(err),
            }

            let mut cmd = Command::new(&bin);
            cmd.arg("models")
                .env("NO_COLOR", "1")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            for (k, v) in resolved_env {
                cmd.env(k, v);
            }
            if let Ok(Ok(res)) = tokio::time::timeout(Duration::from_secs(8), cmd.output()).await {
                let parsed = parse_opencode_models_output(&String::from_utf8_lossy(&res.stdout));
                if !parsed.is_empty() {
                    out.auth = ProviderAuthStatus {
                        status: "authenticated".into(),
                        plan_label: Some("OpenCode configured".into()),
                        method: Some("opencode".into()),
                        hint: format!("{} live models available", parsed.len()),
                        ..Default::default()
                    };
                    out.models = parsed;
                    return out;
                }
            }

            out.auth = ProviderAuthStatus {
                status: "unauthenticated".into(),
                hint: "Click Authorize or run `opencode auth login` to connect a provider.".into(),
                ..Default::default()
            };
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
        let executable = resolve_binary(Some("opencode"), &instance.binary_path).ok_or_else(|| {
            "OpenCode CLI (`opencode`) was not found. Install it or set Binary path in Settings → Providers."
                .to_string()
        })?;
        let mut args = vec!["run".into(), "--format".into(), "json".into()];
        if let Some(session_id) = resume_session_id.filter(|s| !s.trim().is_empty()) {
            args.push("--session".into());
            args.push(session_id.trim().to_string());
        }
        if !instance.model.trim().is_empty() {
            args.push("--model".into());
            args.push(instance.model.trim().to_string());
        }
        if matches!(
            instance.approval_mode.as_str(),
            "auto" | "auto-edit" | "accept-edits" | "acceptEdits" | "full-auto" | "bypassPermissions"
        ) {
            args.push("--auto".into());
        }
        args.extend(instance.launch_args.iter().cloned());
        args.push(prompt.to_string());

        Ok(CliInvocation {
            executable,
            args,
            env_vars: resolved_env.to_vec(),
            env_removals: Vec::new(),
            stdin_prompt: None,
            cwd: cwd.to_path_buf(),
        })
    }

    fn parse_stream_line(&self, line: &str) -> Vec<ExternalEvent> {
        parse_opencode_json_event(line)
    }

    fn build_login_command(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Result<DriverAuthCommand, String> {
        let executable = resolve_binary(Some("opencode"), &instance.binary_path)
            .ok_or_else(|| "OpenCode CLI (`opencode`) was not found on PATH.".to_string())?;
        let args = vec!["auth".into(), "login".into()];
        let display_command = format!("{} auth login", executable.display());
        Ok(DriverAuthCommand {
            executable,
            args,
            env_vars: resolved_env.to_vec(),
            env_removals: Vec::new(),
            display_command,
            requires_tty: true,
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
            let executable = resolve_binary(Some("opencode"), &instance.binary_path)
                .ok_or_else(|| "OpenCode CLI (`opencode`) was not found on PATH.".to_string())?;
            let args = vec!["auth".into(), "logout".into()];
            let display_command = format!("{} auth logout", executable.display());
            Ok(DriverAuthCommand {
                executable,
                args,
                env_vars: resolved_env.to_vec(),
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
    fn parses_opencode_models_list_dynamically() {
        let sample = "google/gemini-3.8-flash\nopencode/beam-free\nnot a model line\n";
        let models = parse_opencode_models_output(sample);
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "google/gemini-3.8-flash");
        assert!(models[0].is_default);
        assert_eq!(models[1].id, "opencode/beam-free");
    }
}
