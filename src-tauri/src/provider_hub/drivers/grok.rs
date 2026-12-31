//! Grok Build (`grok`) provider driver.
//!
//! Discovers authentication status and available models live from `grok models`
//! (e.g. `You are logged in with grok.com.`, `Default model: ...`, `Available models:`),
//! runs streaming turns over `grok -p --output-format stream-json --include-partial-messages`,
//! and supports `grok login` / `grok logout` + per-instance `GROK_HOME` isolation.
//! Zero hardcoded model catalogs.

use crate::provider_hub::{
    drivers::claude::parse_claude_stream_event,
    process::{
        expand_tilde, probe_cli_version, probe_models_command, resolve_binary, strip_ansi,
        user_home_dir,
    },
    registry::{BoxFuture, DriverAuthCommand, DriverProbeOutput, ProviderDriver},
    types::{
        CliInvocation, DriverDescriptor, DriverEnvFieldDescriptor, DriverFieldDescriptor,
        ExternalEvent, ProviderAuthStatus, ProviderDriverKind, ProviderInstanceConfig,
        ProviderModelInfo,
    },
};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

pub struct GrokDriver;

fn build_grok_env(
    instance: &ProviderInstanceConfig,
    resolved_env: &[(String, String)],
) -> (Vec<(String, String)>, Option<PathBuf>) {
    let mut env = resolved_env.to_vec();
    let home = if !instance.home_path.trim().is_empty() {
        let dir = expand_tilde(&instance.home_path);
        env.retain(|(k, _)| k != "GROK_HOME");
        env.push(("GROK_HOME".into(), dir.to_string_lossy().into_owned()));
        Some(dir)
    } else {
        env.iter()
            .rev()
            .find(|(k, _)| k == "GROK_HOME")
            .map(|(_, v)| expand_tilde(v))
            .or_else(|| std::env::var("GROK_HOME").ok().map(|v| expand_tilde(&v)))
            .or_else(|| user_home_dir().map(|h| h.join(".grok")))
    };
    (env, home)
}

/// Parse live output of `grok models`, e.g.:
/// ```text
/// You are logged in with grok.com.
///
/// Default model: grok-4.7
///
/// Available models:
///   * grok-4.7 (default)
///   - grok-4.7-build-fast
///   - grok-4.6
/// ```
pub fn parse_grok_models_output(raw: &str) -> (Option<ProviderAuthStatus>, Vec<ProviderModelInfo>) {
    let clean = strip_ansi(raw);
    let mut auth: Option<ProviderAuthStatus> = None;
    let mut default_slug: Option<String> = None;
    let mut models = Vec::new();
    let mut seen = HashSet::new();
    let mut in_models_section = false;

    for line in clean.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.contains("not logged in")
            || lower.contains("unauthenticated")
            || lower.contains("not authenticated")
            || lower.contains("sign in required")
            || lower.contains("run `grok login`")
        {
            auth = Some(ProviderAuthStatus {
                methods: vec![],
                status: "unauthenticated".into(),
                usage_label: None,
                usage_windows: Vec::new(),
                email: None,
                plan_label: None,
                method: None,
                hint: "Click Authorize or run `grok login` to sign in with your Grok account."
                    .into(),
            });
            continue;
        }
        if lower.contains("logged in") || lower.contains("authenticated") {
            let plan_label = if lower.contains("grok.com") {
                "Grok account".to_string()
            } else if lower.contains("api key") || lower.contains("xai") {
                "xAI API key".to_string()
            } else {
                "Grok account".to_string()
            };
            auth = Some(ProviderAuthStatus {
                methods: vec![],
                status: "authenticated".into(),
                usage_label: None,
                usage_windows: Vec::new(),
                email: None,
                plan_label: Some(plan_label.clone()),
                method: Some("grok".into()),
                hint: trimmed.to_string(),
            });
            continue;
        }
        if let Some(rest) = trimmed
            .strip_prefix("Default model:")
            .or_else(|| trimmed.strip_prefix("default model:"))
        {
            let slug = rest.trim();
            if !slug.is_empty() {
                default_slug = Some(slug.to_string());
            }
            continue;
        }
        if lower.starts_with("available models") {
            in_models_section = true;
            continue;
        }
        if in_models_section {
            let entry = trimmed
                .trim_start_matches('*')
                .trim_start_matches('-')
                .trim_start_matches('•')
                .trim();
            if entry.is_empty() {
                continue;
            }
            let is_marked_default = entry.ends_with("(default)");
            let slug = entry.split_whitespace().next().unwrap_or("").trim();
            if slug.is_empty() || !seen.insert(slug.to_string()) {
                continue;
            }
            let is_default = is_marked_default || default_slug.as_deref() == Some(slug);
            models.push(ProviderModelInfo {
                id: slug.to_string(),
                name: format_grok_display_name(slug),
                description: String::new(),
                is_default,
                is_custom: false,
                hidden: false,
                supported_efforts: vec!["low".into(), "medium".into(), "high".into()],
                default_effort: None,
            });
        }
    }

    if !models.is_empty() && !models.iter().any(|m| m.is_default) {
        models[0].is_default = true;
    }

    (auth, models)
}

fn format_grok_display_name(slug: &str) -> String {
    slug.split('-')
        .enumerate()
        .map(|(i, part)| {
            if i == 0 && part.eq_ignore_ascii_case("grok") {
                "Grok".to_string()
            } else if part.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                part.to_string()
            } else {
                let mut chars = part.chars();
                match chars.next() {
                    Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                    None => String::new(),
                }
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn fallback_auth_presence(
    _grok_home: Option<&Path>,
    _env: &[(String, String)],
) -> ProviderAuthStatus {
    // A stray env var or auth.json file is NOT proof of a live login. Only the
    // official `grok` CLI status/models probe counts.
    ProviderAuthStatus {
        methods: vec![],
        status: "unauthenticated".into(),
        hint: "Could not confirm Grok login. Click Authorize or run `grok login`.".into(),
        ..Default::default()
    }
}

impl ProviderDriver for GrokDriver {
    fn kind(&self) -> ProviderDriverKind {
        ProviderDriverKind::Grok
    }

    fn descriptor(&self) -> DriverDescriptor {
        DriverDescriptor {
            kind: ProviderDriverKind::Grok,
            display_name: "Grok".into(),
            short_description: "Grok Build CLI with live `grok models` discovery and streaming JSON turns.".into(),
            protocol_label: "Stream JSON".into(),
            default_binary: "grok".into(),
            default_home_dir: "~/.grok".into(),
            supports_multiple_instances: true,
            supports_shadow_home: false,
            supports_in_app_auth: true,
            featured: true,
            safety_note: "Connects to the official `grok` CLI using your own Grok login or API key. Models are discovered live via `grok models`. Never spoofs client IDs, user-agents or OAuth apps, and never reads tokens from other apps.".into(),
            runtime_fields: vec![
                DriverFieldDescriptor {
                    key: "binaryPath".into(),
                    label: "Binary path".into(),
                    description: "Path to the Grok CLI binary used by this instance.".into(),
                    placeholder: "grok".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "homePath".into(),
                    label: "GROK_HOME path".into(),
                    description: "Custom Grok home directory for account isolation.".into(),
                    placeholder: "~/.grok".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "launchArgs".into(),
                    label: "Launch arguments".into(),
                    description: "Additional CLI arguments passed to `grok` on session start.".into(),
                    placeholder: "Optional".into(),
                    control: "args".into(),
                    options: Vec::new(),
                },
            ],
            env_fields: vec![
                DriverEnvFieldDescriptor {
                    name: "XAI_API_KEY".into(),
                    label: "Grok / xAI API key".into(),
                    description: "Optional. Overrides browser sign-in for this instance.".into(),
                    placeholder: "xai-...".into(),
                    sensitive: true,
                },
                DriverEnvFieldDescriptor {
                    name: "GROK_SANDBOX".into(),
                    label: "Sandbox profile".into(),
                    description: "Optional sandbox override (`enabled` or `disabled`).".into(),
                    placeholder: "enabled".into(),
                    sensitive: false,
                },
            ],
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
                supported_modes: vec![
                    "default".into(),
                    "plan".into(),
                    "acceptEdits".into(),
                    "auto".into(),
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
            let (env, grok_home) = build_grok_env(instance, resolved_env);
            let resolved = resolve_binary(Some("grok"), &instance.binary_path);
            out.installed = resolved.is_some();
            out.resolved_path = resolved.clone();

            let Some(bin) = resolved else {
                out.auth = ProviderAuthStatus {
                    status: "not_installed".into(),
                    hint: "Install Grok CLI (`grok`) or set Binary path.".into(),
                    ..Default::default()
                };
                return out;
            };

            match probe_cli_version(&bin, &env, &[]).await {
                Ok(v) => out.version = Some(v),
                Err(err) => out.error = Some(err),
            }

            let res = match probe_models_command(&bin, &env, "Grok").await {
                Ok(output) => output,
                Err(error) => {
                    out.auth.hint = error.clone();
                    out.error = Some(error);
                    return out;
                }
            };
            let combined = format!(
                "{}\n{}",
                String::from_utf8_lossy(&res.stdout),
                String::from_utf8_lossy(&res.stderr)
            );
            let (parsed_auth, parsed_models) = parse_grok_models_output(&combined);
            if let Some(auth) = parsed_auth {
                out.auth = auth;
            } else {
                out.auth = fallback_auth_presence(grok_home.as_deref(), &env);
            }
            if out.auth.is_authenticated() {
                out.models = parsed_models;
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
        let executable = resolve_binary(Some("grok"), &instance.binary_path).ok_or_else(|| {
            "Grok CLI (`grok`) was not found. Install it or set Binary path in Settings → Providers."
                .to_string()
        })?;
        let (env_vars, _) = build_grok_env(instance, resolved_env);

        let mut args = vec![
            "-p".into(),
            "--output-format".into(),
            "stream-json".into(),
            "--include-partial-messages".into(),
            "--cwd".into(),
            cwd.to_string_lossy().into_owned(),
        ];
        if let Some(session_id) = resume_session_id.filter(|s| !s.trim().is_empty()) {
            args.push("-r".into());
            args.push(session_id.trim().to_string());
        }
        if !instance.model.trim().is_empty() {
            args.push("-m".into());
            args.push(instance.model.trim().to_string());
        }
        if !instance.reasoning_effort.trim().is_empty() {
            args.push("--reasoning-effort".into());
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
            "auto" => {
                args.push("--permission-mode".into());
                args.push("auto".into());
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
        args.extend(instance.launch_args.iter().cloned());
        // Headless Grok takes text on stdin, so give it readable image paths.
        let (mut prompt, temp_files) = crate::provider_hub::process::plain_prompt(prompt)?;
        for file in &temp_files {
            prompt.push_str(&format!("\n\nAttached image: {}", file.display()));
        }

        Ok(CliInvocation {
            interactive: false,
            temp_files,
            executable,
            args,
            env_vars,
            env_removals: Vec::new(),
            stdin_prompt: Some(prompt),
            cwd: cwd.to_path_buf(),
        })
    }

    fn parse_stream_line(&self, line: &str) -> Vec<ExternalEvent> {
        parse_claude_stream_event(line)
    }

    fn build_login_command(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Result<DriverAuthCommand, String> {
        let executable = resolve_binary(Some("grok"), &instance.binary_path)
            .ok_or_else(|| "Grok CLI (`grok`) was not found on PATH.".to_string())?;
        let (env_vars, _) = build_grok_env(instance, resolved_env);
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
            let executable = resolve_binary(Some("grok"), &instance.binary_path)
                .ok_or_else(|| "Grok CLI (`grok`) was not found on PATH.".to_string())?;
            let (env_vars, _) = build_grok_env(instance, resolved_env);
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
    fn parses_real_grok_models_output() {
        let sample = "\
You are logged in with grok.com.

Default model: grok-4.7

Available models:
  * grok-4.7 (default)
  - grok-4.7-build-fast
  - grok-4.6
  - grok-4.5
";
        let (auth, models) = parse_grok_models_output(sample);
        let auth = auth.expect("auth parsed");
        assert!(auth.is_authenticated());
        assert_eq!(auth.plan_label.as_deref(), Some("Grok account"));
        assert_eq!(models.len(), 4);
        assert_eq!(models[0].id, "grok-4.7");
        assert!(models[0].is_default);
        assert_eq!(models[1].id, "grok-4.7-build-fast");
        assert!(!models[1].is_default);
    }

    #[test]
    fn negative_grok_auth_phrases_never_report_authenticated() {
        for sample in [
            "Not logged in",
            "You are not logged in.",
            "Unauthenticated — please sign in.",
            "Status: not authenticated",
        ] {
            let (auth, _) = parse_grok_models_output(sample);
            let auth = auth.expect("negative auth parsed");
            assert_eq!(auth.status, "unauthenticated", "sample={sample}");
            assert!(!auth.is_authenticated(), "sample={sample}");
        }
    }

    #[tokio::test]
    async fn missing_grok_binary_returns_zero_models() {
        let driver = GrokDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Grok, true);
        inst.binary_path = "/nonexistent/grok".into();
        let out = driver.probe(&inst, &[], Path::new(".")).await;
        assert!(!out.installed);
        assert!(out.models.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn builds_cli_flags_for_all_six_grok_permission_modes() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let fake_bin = dir.path().join("grok");
        std::fs::write(&fake_bin, "#!/bin/sh\nexit 0\n").unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let driver = GrokDriver;
        for (mode, expected) in [
            ("plan", "plan"),
            ("acceptEdits", "acceptEdits"),
            ("auto", "auto"),
            ("dontAsk", "dontAsk"),
            ("bypassPermissions", "bypassPermissions"),
        ] {
            let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Grok, true);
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
        }
    }
}
