//! OpenCode (`opencode`) provider driver.
//!
//! Discovers models dynamically via `opencode models`, streams headless turns
//! via `opencode run --format json`, and authorizes via `opencode auth login`.
//! Zero hardcoded model catalogs.

use crate::provider_hub::commands::AgentCommand;
use crate::provider_hub::{
    process::{
        non_empty_str, plain_prompt, probe_cli_version, probe_models_command, probe_models_command_with_args,
        resolve_binary, strip_ansi, user_home_dir,
    },
    registry::{BoxFuture, DriverAuthCommand, DriverProbeOutput, ProviderDriver},
    types::{
        CliInvocation, DriverDescriptor, DriverFieldDescriptor, ExternalEvent, ProviderAuthStatus,
        ProviderDriverKind, ProviderInstanceConfig, ProviderModelInfo,
    },
};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

pub struct OpenCodeDriver;

fn default_xdg_data_base() -> Option<PathBuf> {
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
        let path = PathBuf::from(xdg);
        if !path.as_os_str().is_empty() {
            return Some(path);
        }
    }
    user_home_dir().map(|home| home.join(".local").join("share"))
}

/// Detect whether the user manages OpenCode credentials via OpenCode Desktop
/// (`<xdg_data_base>/opencode-desktop/opencode/auth.json`) rather than the CLI
/// (`<xdg_data_base>/opencode/auth.json`).
///
/// Only inspects filesystem metadata (existence, non-empty size, mtime) — never
/// reads or parses credential contents.
fn detect_desktop_xdg_data_home(xdg_data_base: &Path) -> Option<PathBuf> {
    let desktop_xdg = xdg_data_base.join("opencode-desktop");
    let desktop_auth = desktop_xdg.join("opencode").join("auth.json");
    let desktop_meta = std::fs::metadata(&desktop_auth).ok()?;
    if !desktop_meta.is_file() || desktop_meta.len() <= 2 {
        return None;
    }

    let cli_auth = xdg_data_base.join("opencode").join("auth.json");
    match std::fs::metadata(&cli_auth) {
        Ok(cli_meta) if cli_meta.is_file() && cli_meta.len() > 2 => {
            let desktop_mtime = desktop_meta.modified().ok()?;
            let cli_mtime = cli_meta.modified().ok()?;
            (desktop_mtime > cli_mtime).then_some(desktop_xdg)
        }
        _ => Some(desktop_xdg),
    }
}

fn has_env_key(env: &[(String, String)], key: &str) -> bool {
    env.iter()
        .any(|(k, v)| k.eq_ignore_ascii_case(key) && !v.trim().is_empty())
}

fn has_server_or_standalone_flag(launch_args: &[String]) -> (bool, bool) {
    let mut has_server = false;
    let mut has_standalone = false;
    for arg in launch_args {
        if arg == "--server" || arg.starts_with("--server=") {
            has_server = true;
        } else if arg == "--standalone" {
            has_standalone = true;
        }
    }
    (has_server, has_standalone)
}

/// Resolve effective environment variables and whether `--standalone` should be
/// passed so `opencode` CLI uses OpenCode Desktop's data directory when Desktop
/// holds the user's provider credentials (bypassing any background CLI service
/// bound to `~/.local/share/opencode`).
fn resolve_opencode_runtime_with_base(
    resolved_env: &[(String, String)],
    launch_args: &[String],
    xdg_data_base: Option<&Path>,
) -> (Vec<(String, String)>, bool) {
    let mut env = resolved_env.to_vec();
    let (has_server, has_standalone) = has_server_or_standalone_flag(launch_args);
    if has_server || has_env_key(&env, "XDG_DATA_HOME") {
        return (env, false);
    }
    let Some(base) = xdg_data_base else {
        return (env, false);
    };
    let Some(desktop_xdg) = detect_desktop_xdg_data_home(base) else {
        return (env, false);
    };
    env.push((
        "XDG_DATA_HOME".into(),
        desktop_xdg.to_string_lossy().into_owned(),
    ));
    (env, !has_standalone)
}

fn resolve_opencode_runtime(
    resolved_env: &[(String, String)],
    launch_args: &[String],
) -> (Vec<(String, String)>, bool) {
    let base = default_xdg_data_base();
    resolve_opencode_runtime_with_base(resolved_env, launch_args, base.as_deref())
}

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
            if let Some(text) =
                non_empty_str(val.pointer("/part/text")).or_else(|| non_empty_str(val.get("text")))
            {
                // Each event carries one finished part, never a fragment.
                events.push(ExternalEvent::BlockStart);
                events.push(ExternalEvent::TextDelta(text));
            }
        }
        "reasoning" => {
            if let Some(text) =
                non_empty_str(val.pointer("/part/text")).or_else(|| non_empty_str(val.get("text")))
            {
                events.push(ExternalEvent::BlockStart);
                events.push(ExternalEvent::ReasoningDelta(text));
            }
        }
        "tool_use" => {
            let call_id = non_empty_str(val.pointer("/part/callID"))
                .or_else(|| non_empty_str(val.pointer("/part/id")))
                .unwrap_or_else(|| format!("opencode-tool-{}", uuid::Uuid::new_v4()));
            let name = non_empty_str(val.pointer("/part/tool")).unwrap_or_else(|| "tool".into());
            let state = val.pointer("/part/state").unwrap_or(&Value::Null);
            let input = state.get("input").cloned().unwrap_or_else(|| json!({}));
            events.push(ExternalEvent::ToolStarted {
                call_id: call_id.clone(),
                name,
                command: non_empty_str(input.get("command")),
                arguments: input,
            });
            match state.get("status").and_then(Value::as_str) {
                Some("completed") => {
                    if let (Some(diff), Some(path)) = (
                        non_empty_str(state.pointer("/metadata/diff")),
                        non_empty_str(state.pointer("/input/filePath")),
                    ) {
                        events.push(ExternalEvent::ToolChanges {
                            call_id: call_id.clone(),
                            changes: json!([{"path":path,"kind":"update","diff":diff}]),
                        });
                    }
                    events.push(ExternalEvent::ToolFinished {
                        call_id,
                        exit_code: Some(0),
                        output: non_empty_str(state.get("output")),
                        error: None,
                    });
                }
                Some(status @ ("error" | "failed" | "cancelled" | "canceled" | "timeout")) => {
                    let err_msg = non_empty_str(state.get("error"))
                        .or_else(|| non_empty_str(state.pointer("/error/message")))
                        .or_else(|| Some(format!("Tool {status}.")));
                    events.push(ExternalEvent::ToolFinished {
                        call_id,
                        exit_code: Some(1),
                        output: non_empty_str(state.get("output")),
                        error: err_msg,
                    });
                }
                _ => {}
            }
        }
        "step_finish" => {
            let part = &val["part"];
            let tokens = &part["tokens"];
            if let Some(usage) = crate::inference::InferenceUsage::from_token_parts(
                tokens["input"].as_u64(),
                tokens["output"].as_u64(),
                tokens["cache"]["read"].as_u64(),
                tokens["cache"]["write"].as_u64(),
                tokens["reasoning"].as_u64(),
                tokens["total"].as_u64(),
            ) {
                events.push(ExternalEvent::StepUsage {
                    id: non_empty_str(part.get("id")),
                    usage,
                });
            }
            events.push(ExternalEvent::Done);
        }
        "error" => {
            let msg = non_empty_str(val.pointer("/error/data/message"))
                .or_else(|| non_empty_str(val.pointer("/error/message")))
                .or_else(|| non_empty_str(val.pointer("/error/name")))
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

            let (effective_env, use_standalone) =
                resolve_opencode_runtime(resolved_env, &instance.launch_args);

            match probe_cli_version(&bin, &effective_env, &[]).await {
                Ok(v) => out.version = Some(v),
                Err(err) => out.error = Some(err),
            }

            let res = if use_standalone {
                match probe_models_command_with_args(
                    &bin,
                    &effective_env,
                    &["--standalone"],
                    "OpenCode",
                )
                .await
                {
                    Ok(output) if output.status.success() => output,
                    Ok(output) => {
                        let stderr = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
                        if stderr.contains("unknown") && stderr.contains("standalone") {
                            match probe_models_command(&bin, &effective_env, "OpenCode").await {
                                Ok(fallback) => fallback,
                                Err(error) => {
                                    out.auth.hint = error.clone();
                                    out.error = Some(error);
                                    return out;
                                }
                            }
                        } else {
                            output
                        }
                    }
                    Err(error) => {
                        out.auth.hint = error.clone();
                        out.error = Some(error);
                        return out;
                    }
                }
            } else {
                match probe_models_command(&bin, &effective_env, "OpenCode").await {
                    Ok(output) => output,
                    Err(error) => {
                        out.auth.hint = error.clone();
                        out.error = Some(error);
                        return out;
                    }
                }
            };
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
        let (effective_env, use_standalone) =
            resolve_opencode_runtime(resolved_env, &instance.launch_args);
        let mut args = vec!["run".into()];
        if use_standalone {
            args.push("--standalone".into());
        }
        args.push("--format".into());
        args.push("json".into());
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
            "auto"
                | "auto-edit"
                | "accept-edits"
                | "acceptEdits"
                | "full-auto"
                | "bypassPermissions"
        ) {
            args.push("--auto".into());
        }
        args.extend(instance.launch_args.iter().cloned());
        // Keep prompts safely below Linux's 128 KiB MAX_ARG_STRLEN (E2BIG) by
        // piping oversized prompts on stdin instead of argv.
        const MAX_ARGV_PROMPT_BYTES: usize = 64 * 1024;
        let (prompt, temp_files) = plain_prompt(prompt)?;
        for file in &temp_files {
            args.push("--file".into());
            args.push(file.to_string_lossy().into_owned());
        }
        let stdin_prompt = if prompt.len() > MAX_ARGV_PROMPT_BYTES {
            Some(prompt)
        } else {
            args.push("--".into());
            args.push(prompt);
            None
        };

        Ok(CliInvocation {
            interactive: false,
            temp_files,
            executable,
            args,
            env_vars: effective_env,
            env_removals: Vec::new(),
            stdin_prompt,
            cwd: cwd.to_path_buf(),
        })
    }

    fn parse_stream_line(&self, line: &str) -> Vec<ExternalEvent> {
        parse_opencode_json_event(line)
    }

    fn list_commands<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        invocation: &'a CliInvocation,
        _resume: Option<&'a str>,
        _tools: bool,
    ) -> Option<BoxFuture<'a, Result<Vec<AgentCommand>, String>>> {
        Some(Box::pin(crate::provider_hub::commands::opencode(instance, invocation)))
    }

    fn build_login_command(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Result<DriverAuthCommand, String> {
        let executable = resolve_binary(Some("opencode"), &instance.binary_path)
            .ok_or_else(|| "OpenCode CLI (`opencode`) was not found on PATH.".to_string())?;
        let (effective_env, use_standalone) =
            resolve_opencode_runtime(resolved_env, &instance.launch_args);
        let mut args = vec!["auth".into(), "login".into()];
        if use_standalone {
            args.push("--standalone".into());
        }
        let display_command = format!("{} {}", executable.display(), args.join(" "));
        Ok(DriverAuthCommand {
            executable,
            args,
            env_vars: effective_env,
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
            let (effective_env, use_standalone) =
                resolve_opencode_runtime(resolved_env, &instance.launch_args);
            let mut args = vec!["auth".into(), "logout".into()];
            if use_standalone {
                args.push("--standalone".into());
            }
            let display_command = format!("{} {}", executable.display(), args.join(" "));
            Ok(DriverAuthCommand {
                executable,
                args,
                env_vars: effective_env,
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
    fn opencode_step_usage_preserves_step_identity_and_cache() {
        let events = parse_opencode_json_event(
            r#"{"type":"step_finish","part":{"id":"step-1",
            "tokens":{"input":50,"output":5,"reasoning":12,"total":147,"cache":{"read":70,"write":10}}}}"#,
        );
        let ExternalEvent::StepUsage { id, usage } = &events[0] else {
            panic!("missing report")
        };
        assert_eq!(id.as_deref(), Some("step-1"));
        assert_eq!(usage.input_tokens, Some(130));
        assert_eq!(usage.output_tokens, Some(17));
        assert_eq!(usage.cache_write_tokens, Some(10));
        assert_eq!(
            parse_opencode_json_event(r#"{"type":"step_finish"}"#),
            vec![ExternalEvent::Done]
        );
    }

    #[test]
    fn edits_and_api_errors_keep_their_detail() {
        let events = parse_opencode_json_event(
            r#"{"type":"tool_use","part":{"callID":"c","tool":"edit","state":{"status":"completed",
            "input":{"filePath":"a.rs"},"output":"ok","metadata":{"diff":"-a\n+b"}}}}"#,
        );
        assert!(events.iter().any(|event| matches!(event,
            ExternalEvent::ToolChanges { changes, .. } if changes[0]["diff"] == "-a\n+b")));
        assert_eq!(
            parse_opencode_json_event(
                r#"{"type":"error","error":{"name":"APIError","data":{"message":"Quota reached"}}}"#
            ),
            vec![ExternalEvent::Error("Quota reached".into())]
        );
    }

    #[test]
    fn parses_opencode_models_list_dynamically() {
        let sample = "google/gemini-3.8-flash\nopencode/beam-free\nnot a model line\n";
        let models = parse_opencode_models_output(sample);
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "google/gemini-3.8-flash");
        assert!(models[0].is_default);
        assert_eq!(models[1].id, "opencode/beam-free");
    }

    #[test]
    fn detects_desktop_xdg_data_home_when_cli_auth_missing() {
        let tmp = tempfile::tempdir().unwrap();
        let desktop_auth = tmp.path().join("opencode-desktop/opencode/auth.json");
        std::fs::create_dir_all(desktop_auth.parent().unwrap()).unwrap();
        std::fs::write(&desktop_auth, r#"{"tokenrouter2":{"type":"api"}}"#).unwrap();

        let (env, standalone) = resolve_opencode_runtime_with_base(&[], &[], Some(tmp.path()));
        assert!(standalone);
        assert_eq!(
            env,
            vec![(
                "XDG_DATA_HOME".to_string(),
                tmp.path()
                    .join("opencode-desktop")
                    .to_string_lossy()
                    .into_owned(),
            )]
        );
    }

    #[test]
    fn ignores_empty_desktop_auth_file() {
        let tmp = tempfile::tempdir().unwrap();
        let desktop_auth = tmp.path().join("opencode-desktop/opencode/auth.json");
        std::fs::create_dir_all(desktop_auth.parent().unwrap()).unwrap();
        std::fs::write(&desktop_auth, "{}").unwrap();

        let (env, standalone) = resolve_opencode_runtime_with_base(&[], &[], Some(tmp.path()));
        assert!(!standalone);
        assert!(env.is_empty());
    }

    #[test]
    fn respects_explicit_xdg_data_home_and_server_flags() {
        let tmp = tempfile::tempdir().unwrap();
        let desktop_auth = tmp.path().join("opencode-desktop/opencode/auth.json");
        std::fs::create_dir_all(desktop_auth.parent().unwrap()).unwrap();
        std::fs::write(&desktop_auth, r#"{"tokenrouter2":{"type":"api"}}"#).unwrap();

        let custom_env = vec![("XDG_DATA_HOME".to_string(), "/custom/xdg".to_string())];
        let (env, standalone) =
            resolve_opencode_runtime_with_base(&custom_env, &[], Some(tmp.path()));
        assert!(!standalone);
        assert_eq!(env, custom_env);

        let server_args = vec!["--server".to_string(), "http://127.0.0.1:4096".to_string()];
        let (env, standalone) =
            resolve_opencode_runtime_with_base(&[], &server_args, Some(tmp.path()));
        assert!(!standalone);
        assert!(env.is_empty());

        let standalone_args = vec!["--standalone".to_string()];
        let (env, standalone) =
            resolve_opencode_runtime_with_base(&[], &standalone_args, Some(tmp.path()));
        assert!(!standalone);
        assert_eq!(env.len(), 1);
    }

    #[test]
    fn prefers_newer_auth_file_when_both_cli_and_desktop_exist() {
        let tmp = tempfile::tempdir().unwrap();
        let desktop_auth = tmp.path().join("opencode-desktop/opencode/auth.json");
        let cli_auth = tmp.path().join("opencode/auth.json");
        std::fs::create_dir_all(desktop_auth.parent().unwrap()).unwrap();
        std::fs::create_dir_all(cli_auth.parent().unwrap()).unwrap();

        // Desktop older than CLI -> keep CLI default.
        std::fs::write(&desktop_auth, r#"{"tokenrouter2":{"type":"api"}}"#).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&cli_auth, r#"{"xai":{"type":"oauth"}}"#).unwrap();

        let (env, standalone) = resolve_opencode_runtime_with_base(&[], &[], Some(tmp.path()));
        assert!(!standalone);
        assert!(env.is_empty());

        // Update Desktop auth so it's newer than CLI -> switch to Desktop.
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(
            &desktop_auth,
            r#"{"tokenrouter2":{"type":"api"},"newprov":{"type":"api"}}"#,
        )
        .unwrap();

        let (env, standalone) = resolve_opencode_runtime_with_base(&[], &[], Some(tmp.path()));
        assert!(standalone);
        assert_eq!(env.len(), 1);
    }
}
