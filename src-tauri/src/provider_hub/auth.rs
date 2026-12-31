//! In-app CLI authorization manager (`ProviderAuthManager`).
//!
//! Spawns official CLI login/logout commands per provider instance with
//! isolated environment/home directories, extracts live `https://` OAuth URLs
//! and device codes from stdout/stderr, emits `lmcode://provider-auth` events
//! to the UI, supports clean process-group cancellation, and provides an
//! interactive terminal launcher fallback for CLIs requiring a full TTY.

use crate::provider_hub::{
    process::{candidate_search_dirs, find_in_dirs, strip_ansi, wrap_stdio_command},
    registry::DriverAuthCommand,
    types::ProviderAuthFlowState,
};
use std::{
    collections::HashMap,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::{mpsc, watch},
};

pub const PROVIDER_AUTH_EVENT: &str = "lmcode://provider-auth";
const MAX_OUTPUT_LINES: usize = 40;
const MAX_AUTH_INPUT_BYTES: usize = 4096;
const AUTH_FLOW_TIMEOUT: Duration = Duration::from_secs(300);

struct ActiveAuthFlow {
    flow_id: String,
    cancel_tx: watch::Sender<bool>,
    stdin_tx: Option<mpsc::Sender<String>>,
}

#[derive(Default)]
pub struct ProviderAuthManager {
    states: Mutex<HashMap<String, ProviderAuthFlowState>>,
    active: Mutex<HashMap<String, ActiveAuthFlow>>,
}

impl ProviderAuthManager {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub fn state(&self, instance_id: &str) -> ProviderAuthFlowState {
        self.states
            .lock()
            .ok()
            .and_then(|map| map.get(instance_id).cloned())
            .unwrap_or_else(|| ProviderAuthFlowState::idle(instance_id))
    }

    pub fn is_active(&self, instance_id: &str) -> bool {
        self.active
            .lock()
            .ok()
            .is_some_and(|map| map.contains_key(instance_id))
    }

    fn set_state(&self, app: Option<&AppHandle>, state: ProviderAuthFlowState) {
        if let Ok(mut map) = self.states.lock() {
            map.insert(state.instance_id.clone(), state.clone());
        }
        if let Some(handle) = app {
            let _ = handle.emit(PROVIDER_AUTH_EVENT, state);
        }
    }

    fn update_state(
        &self,
        app: Option<&AppHandle>,
        instance_id: &str,
        f: impl FnOnce(&mut ProviderAuthFlowState),
    ) -> ProviderAuthFlowState {
        let snapshot = {
            let mut map = self.states.lock().unwrap_or_else(|e| e.into_inner());
            let current = map
                .entry(instance_id.to_string())
                .or_insert_with(|| ProviderAuthFlowState::idle(instance_id));
            f(current);
            current.updated_at = crate::store::now();
            current.clone()
        };
        if let Some(handle) = app {
            let _ = handle.emit(PROVIDER_AUTH_EVENT, &snapshot);
        }
        snapshot
    }

    // A replaced or cancelled subprocess must never update its successor.
    fn update_flow(
        &self,
        app: Option<&AppHandle>,
        instance_id: &str,
        flow_id: &str,
        f: impl FnOnce(&mut ProviderAuthFlowState),
    ) {
        self.update_state(app, instance_id, |state| {
            if state.flow_id.as_deref() == Some(flow_id) && state.phase != "cancelled" {
                f(state);
            }
        });
    }

    /// Cancel any active sign-in flow for `instance_id`.
    pub fn cancel(&self, app: Option<&AppHandle>, instance_id: &str) -> ProviderAuthFlowState {
        let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(flow) = active.remove(instance_id) {
            let _ = flow.cancel_tx.send(true);
        }
        self.update_state(app, instance_id, |s| {
            s.phase = "cancelled".into();
            s.auth_url = None;
            s.device_code = None;
            s.output_lines.clear();
            s.awaiting_input = false;
            s.message = "Sign-in cancelled.".into();
        })
    }

    /// Submit a pasted authorization code or callback URL to a waiting in-app sign-in process.
    /// The submitted value is piped directly to the child's stdin and is NEVER written to
    /// `output_lines` or status messages.
    pub fn submit_input(
        &self,
        app: Option<&AppHandle>,
        instance_id: &str,
        raw_input: &str,
    ) -> Result<ProviderAuthFlowState, String> {
        let trimmed = raw_input.trim();
        if trimmed.is_empty() {
            return Err("Paste the authorization code or callback URL first.".into());
        }
        if trimmed.len() > MAX_AUTH_INPUT_BYTES {
            return Err("Authorization code or URL is too long.".into());
        }
        if trimmed.chars().any(char::is_control) {
            return Err("Authorization code contains invalid control characters.".into());
        }

        let active = self
            .active
            .lock()
            .map_err(|_| "Could not access active sign-in flows.")?;
        let flow = active
            .get(instance_id)
            .ok_or("No active sign-in flow is waiting for an authorization code.")?;
        let tx = flow
            .stdin_tx
            .as_ref()
            .ok_or("This sign-in does not require a code.")?;
        let current = self.state(instance_id);
        if !current.awaiting_input || current.flow_id.as_ref() != Some(&flow.flow_id) {
            return Err("This sign-in is not waiting for a code.".into());
        }
        let permit = tx
            .try_reserve()
            .map_err(|_| "The sign-in process is no longer accepting input.")?;
        let state = self.update_state(app, instance_id, |s| {
            s.phase = "verifying".into();
            s.awaiting_input = false;
            s.message = "Verifying authorization code…".into();
        });
        permit.send(trimmed.to_string());
        Ok(state)
    }

    /// Cancel all running sign-in flows cleanly (called on application exit).
    pub fn cancel_all(&self) {
        if let Ok(mut active) = self.active.lock() {
            for (_, flow) in active.drain() {
                let _ = flow.cancel_tx.send(true);
            }
        }
    }

    /// Start an in-app authorization subprocess for `instance_id`.
    /// For drivers whose login requires a full TTY (`requires_tty == true`),
    /// opens an external terminal directly and records status cleanly.
    pub fn start_login(
        self: &Arc<Self>,
        app: Option<AppHandle>,
        instance_id: String,
        cmd_spec: DriverAuthCommand,
    ) -> Result<ProviderAuthFlowState, String> {
        // Cancel any previous in-flight flow for the same instance.
        let mut active = self
            .active
            .lock()
            .map_err(|_| "Could not access active sign-in flows.")?;
        if let Some(prev) = active.remove(&instance_id) {
            let _ = prev.cancel_tx.send(true);
        }

        if cmd_spec.requires_tty {
            let msg = launch_in_terminal(&cmd_spec)?;
            let state = ProviderAuthFlowState {
                instance_id: instance_id.clone(),
                flow_id: Some(uuid::Uuid::new_v4().to_string()),
                phase: "waiting".into(),
                auth_url: None,
                device_code: None,
                awaiting_input: false,
                input_prompt: None,
                command: cmd_spec.display_command,
                message: msg,
                output_lines: Vec::new(),
                updated_at: crate::store::now(),
            };
            self.set_state(app.as_ref(), state.clone());
            return Ok(state);
        }

        let flow_id = uuid::Uuid::new_v4().to_string();
        let (cancel_tx, mut cancel_rx) = watch::channel(false);
        let (stdin_tx, stdin_rx) = if cmd_spec.accepts_stdin {
            let (tx, rx) = mpsc::channel::<String>(4);
            (Some(tx), Some(rx))
        } else {
            (None, None)
        };

        let accepts_stdin = cmd_spec.accepts_stdin;
        let input_prompt = cmd_spec.input_prompt.clone();

        let initial = ProviderAuthFlowState {
            instance_id: instance_id.clone(),
            flow_id: Some(flow_id.clone()),
            phase: "starting".into(),
            auth_url: None,
            device_code: None,
            awaiting_input: false,
            input_prompt: input_prompt.clone(),
            command: cmd_spec.display_command.clone(),
            message: format!("Starting `{}`…", cmd_spec.display_command),
            output_lines: Vec::new(),
            updated_at: crate::store::now(),
        };
        self.set_state(app.as_ref(), initial.clone());

        active.insert(
            instance_id.clone(),
            ActiveAuthFlow {
                flow_id: flow_id.clone(),
                cancel_tx,
                stdin_tx,
            },
        );
        drop(active);

        let manager = Arc::clone(self);
        let iid = instance_id.clone();
        let fid = flow_id.clone();
        tokio::spawn(async move {
            let mut cmd = Command::new(&cmd_spec.executable);
            cmd.args(&cmd_spec.args).env("NO_COLOR", "1");
            for key in &cmd_spec.env_removals {
                cmd.env_remove(key);
            }
            if cmd_spec.suppress_auto_browser {
                #[cfg(unix)]
                {
                    for key in [
                        "DISPLAY",
                        "WAYLAND_DISPLAY",
                        "KDE_FULL_SESSION",
                        "XDG_CURRENT_DESKTOP",
                        "DESKTOP_SESSION",
                    ] {
                        cmd.env_remove(key);
                    }
                    cmd.env("BROWSER", "/bin/true");
                }
            }
            for (k, v) in &cmd_spec.env_vars {
                cmd.env(k, v);
            }

            let mut child = match wrap_stdio_command(cmd, true).spawn() {
                Ok(child) => child,
                Err(e) => {
                    manager.finish_flow(&iid, &fid);
                    manager.update_flow(app.as_ref(), &iid, &fid, |s| {
                        s.phase = "failed".into();
                        s.awaiting_input = false;
                        s.message = format!("Could not launch sign-in command: {e}");
                    });
                    return;
                }
            };

            if let Some(mut rx) = stdin_rx {
                if let Some(mut child_stdin) = child.stdin().take() {
                    tokio::spawn(async move {
                        while let Some(code_line) = rx.recv().await {
                            let mut payload = code_line.into_bytes();
                            payload.push(b'\n');
                            if child_stdin.write_all(&payload).await.is_err() {
                                break;
                            }
                            if child_stdin.flush().await.is_err() {
                                break;
                            }
                        }
                    });
                }
            } else {
                drop(child.stdin().take());
            }

            let stdout = child.stdout().take();
            let stderr = child.stderr().take();
            let (line_tx, mut line_rx) = mpsc::channel::<String>(64);

            if let Some(out) = stdout {
                let tx = line_tx.clone();
                tokio::spawn(async move {
                    let mut reader = BufReader::new(out).lines();
                    while let Ok(Some(line)) = reader.next_line().await {
                        if tx.send(line).await.is_err() {
                            break;
                        }
                    }
                });
            }
            if let Some(err) = stderr {
                let tx = line_tx.clone();
                tokio::spawn(async move {
                    let mut reader = BufReader::new(err).lines();
                    while let Ok(Some(line)) = reader.next_line().await {
                        if tx.send(line).await.is_err() {
                            break;
                        }
                    }
                });
            }
            drop(line_tx);

            manager.update_flow(app.as_ref(), &iid, &fid, |s| {
                s.phase = "waiting".into();
                s.message = if accepts_stdin {
                    "Preparing Google sign-in link…".into()
                } else {
                    "Waiting for sign-in to finish in your browser…".into()
                };
            });

            let deadline = tokio::time::sleep(AUTH_FLOW_TIMEOUT);
            tokio::pin!(deadline);

            let mut cancelled = false;
            let mut timed_out = false;
            loop {
                tokio::select! {
                    biased;
                    _ = cancel_rx.changed() => {
                        if *cancel_rx.borrow() {
                            cancelled = true;
                            let _ = child.start_kill();
                            break;
                        }
                    }
                    _ = &mut deadline => {
                        timed_out = true;
                        let _ = child.start_kill();
                        break;
                    }
                    maybe_line = line_rx.recv() => {
                        match maybe_line {
                            Some(raw_line) => {
                                let clean = strip_ansi(&raw_line).trim().to_string();
                                if clean.is_empty() {
                                    continue;
                                }
                                let found_url = extract_https_url(&clean);
                                let found_code = extract_device_code(&clean);
                                let prompt_ready = accepts_stdin
                                    && (found_url.is_some() || looks_like_auth_code_prompt(&clean));
                                manager.update_flow(app.as_ref(), &iid, &fid, |s| {
                                    // Never forward echoes of a pasted one-time code or callback.
                                    if s.phase == "verifying" {
                                        return;
                                    }
                                    if let Some(url) = found_url {
                                        if s.auth_url.as_ref().is_none_or(|old| old.starts_with("http://")) {
                                            s.auth_url = Some(url);
                                        }
                                        if !accepts_stdin {
                                            s.message = "Finish signing in using your browser.".into();
                                        }
                                    }
                                    if let Some(code) = found_code {
                                        s.device_code = Some(code);
                                    }
                                    if prompt_ready {
                                        s.awaiting_input = true;
                                        if s.input_prompt.is_none() {
                                            s.input_prompt = input_prompt.clone().or_else(|| {
                                                Some("Paste the authorization code or callback URL".into())
                                            });
                                        }
                                        s.message = "Copy or open the link, sign in with your Google account, then paste the authorization code below.".into();
                                    }
                                    if !clean.contains("https://") && !clean.contains("http://") {
                                        s.output_lines.push(clean.chars().take(512).collect());
                                    }
                                    if s.output_lines.len() > MAX_OUTPUT_LINES {
                                        let excess = s.output_lines.len() - MAX_OUTPUT_LINES;
                                        s.output_lines.drain(0..excess);
                                    }
                                });
                            }
                            None => break,
                        }
                    }
                }
            }

            let status = tokio::time::timeout(Duration::from_secs(5), child.wait())
                .await
                .ok()
                .and_then(Result::ok);
            manager.finish_flow(&iid, &fid);

            if cancelled {
                return;
            }
            if timed_out {
                manager.update_flow(app.as_ref(), &iid, &fid, |s| {
                    s.phase = "failed".into();
                    s.awaiting_input = false;
                    s.message =
                        "Sign-in timed out after 5 minutes. Try again or use Terminal sign-in."
                            .into();
                });
                return;
            }
            if status.is_some_and(|st| st.success()) {
                manager.update_flow(app.as_ref(), &iid, &fid, |s| {
                    s.phase = "succeeded".into();
                    s.awaiting_input = false;
                    s.message = "Signed in successfully.".into();
                });
            } else {
                manager.update_flow(app.as_ref(), &iid, &fid, |s| {
                    let verifying = s.phase == "verifying";
                    s.phase = "failed".into();
                    s.awaiting_input = false;
                    if verifying {
                        s.message = "The CLI could not verify this code. Start a new sign-in.".into();
                        return;
                    }
                    let detail = s.output_lines.last().cloned().unwrap_or_else(|| {
                        "Sign-in did not complete. Try Terminal sign-in if the CLI needs an interactive prompt.".into()
                    });
                    s.message = detail;
                });
            }
        });

        Ok(initial)
    }

    fn finish_flow(&self, instance_id: &str, flow_id: &str) {
        if let Ok(mut active) = self.active.lock() {
            if active
                .get(instance_id)
                .is_some_and(|flow| flow.flow_id == flow_id)
            {
                active.remove(instance_id);
            }
        }
    }
}

/// Run an official CLI logout command to completion with bounded timeout.
pub async fn run_logout_command(cmd_spec: &DriverAuthCommand) -> Result<String, String> {
    let mut cmd = Command::new(&cmd_spec.executable);
    cmd.args(&cmd_spec.args)
        .kill_on_drop(true)
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for key in &cmd_spec.env_removals {
        cmd.env_remove(key);
    }
    for (k, v) in &cmd_spec.env_vars {
        cmd.env(k, v);
    }
    let output = tokio::time::timeout(Duration::from_secs(10), cmd.output())
        .await
        .map_err(|_| "Sign-out command timed out.".to_string())?
        .map_err(|e| format!("Could not run sign-out command: {e}"))?;
    let stdout = strip_ansi(&String::from_utf8_lossy(&output.stdout))
        .trim()
        .to_string();
    let stderr = strip_ansi(&String::from_utf8_lossy(&output.stderr))
        .trim()
        .to_string();
    if output.status.success() {
        Ok(if !stdout.is_empty() {
            stdout
        } else {
            "Signed out.".into()
        })
    } else {
        Err(if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            format!("Sign-out failed with status {}", output.status)
        })
    }
}

/// The command as one line for a POSIX shell, with the account's own environment.
#[cfg(any(test, target_os = "macos"))]
fn shell_line(command: &DriverAuthCommand) -> String {
    let quote = |text: &str| format!("'{}'", text.replace('\'', r"'\''"));
    let mut words = Vec::new();
    if !command.env_vars.is_empty() || !command.env_removals.is_empty() {
        words.push("env".to_string());
        words.extend(command.env_removals.iter().map(|name| format!("-u {}", quote(name))));
        words.extend(command.env_vars.iter().map(|(name, value)| quote(&format!("{name}={value}"))));
    }
    words.push(quote(&command.executable.to_string_lossy()));
    words.extend(command.args.iter().map(|arg| quote(arg)));
    words.join(" ")
}

/// Launch an official CLI auth command inside the user's native terminal emulator.
pub fn launch_in_terminal(cmd_spec: &DriverAuthCommand) -> Result<String, String> {
    #[cfg(target_os = "linux")]
    {
        let terminals: &[(&str, &[&str])] = &[
            ("konsole", &["-e"]),
            ("gnome-terminal", &["--"]),
            ("kitty", &[]),
            ("alacritty", &["-e"]),
            ("wezterm", &["start", "--"]),
            ("xterm", &["-e"]),
        ];
        for (term, prefix) in terminals {
            if let Some(path) = find_in_dirs(term, &candidate_search_dirs()) {
                let mut cmd = std::process::Command::new(path);
                cmd.args(*prefix);
                // Pass isolated env overrides to the inner CLI via `env` instead of mutating
                // the terminal emulator's own desktop D-Bus/session environment.
                let has_env_overrides =
                    !cmd_spec.env_vars.is_empty() || !cmd_spec.env_removals.is_empty();
                if has_env_overrides {
                    cmd.arg("env");
                    for key in &cmd_spec.env_removals {
                        cmd.arg("-u").arg(key);
                    }
                    for (k, v) in &cmd_spec.env_vars {
                        cmd.arg(format!("{k}={v}"));
                    }
                }
                cmd.arg(&cmd_spec.executable);
                cmd.args(&cmd_spec.args);
                cmd.stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());
                if cmd.spawn().is_ok() {
                    return Ok(format!(
                        "Opened {term} to sign in (`{}`). Click Refresh once sign-in finishes.",
                        cmd_spec.display_command
                    ));
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        let escaped = shell_line(cmd_spec).replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!("tell application \"Terminal\" to do script \"{escaped}\"");
        if std::process::Command::new("osascript")
            .args(["-e", &script])
            .spawn()
            .is_ok()
        {
            return Ok(format!(
                "Opened Terminal to sign in (`{}`). Click Refresh once sign-in finishes.",
                cmd_spec.display_command
            ));
        }
    }

    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("cmd");
        cmd.args(["/C", "start", "cmd", "/K"]);
        cmd.arg(&cmd_spec.executable);
        cmd.args(&cmd_spec.args);
        for key in &cmd_spec.env_removals {
            cmd.env_remove(key);
        }
        for (k, v) in &cmd_spec.env_vars {
            cmd.env(k, v);
        }
        if cmd.spawn().is_ok() {
            return Ok(format!(
                "Opened terminal to sign in (`{}`). Click Refresh once sign-in finishes.",
                cmd_spec.display_command
            ));
        }
    }

    Err("No supported terminal could be opened. Use in-app sign-in for this account.".into())
}

/// Extract the first safe `https://` (or `http://127.0.0.1` / `http://localhost`) URL from a CLI line.
pub fn extract_https_url(line: &str) -> Option<String> {
    for token in line.split_whitespace() {
        let clean = token.trim_matches(|c: char| {
            matches!(
                c,
                '(' | ')' | '[' | ']' | '<' | '>' | '"' | '\'' | ',' | '.'
            )
        });
        if clean.len() > 8192 || clean.chars().any(char::is_control) {
            continue;
        }
        let Ok(url) = reqwest::Url::parse(clean) else {
            continue;
        };
        let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        if (url.scheme() == "https" || (url.scheme() == "http" && local))
            && url.username().is_empty()
            && url.password().is_none()
            && !url
                .query_pairs()
                .any(|(key, _)| matches!(key.as_ref(), "code" | "access_token" | "id_token"))
        {
            return Some(clean.to_string());
        }
    }
    None
}

/// Detect CLI lines asking the user to paste an OAuth authorization code or callback URL.
pub fn looks_like_auth_code_prompt(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains("authorization code")
        || (lower.contains("paste") && (lower.contains("code") || lower.contains("url")))
        || lower.contains("press enter")
}

/// Extract a device verification code such as `ABCD-1234` from CLI OAuth output.
pub fn extract_device_code(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    if line.split_whitespace().count() > 1 && !(lower.contains("code") || lower.contains("enter")) {
        return None;
    }
    for token in line.split_whitespace() {
        let clean = token.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-');
        if clean.len() >= 7 && clean.len() <= 12 && clean.contains('-') {
            let parts: Vec<&str> = clean.split('-').collect();
            if parts.len() == 2
                && parts.iter().all(|p| {
                    p.len() >= 3
                        && p.chars()
                            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
                })
            {
                return Some(clean.to_string());
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_terminal_gets_the_command_with_its_account() {
        let command = DriverAuthCommand {
            executable: "/Users/me/Application Support/agent".into(),
            args: vec!["login".into(), "it's".into()],
            env_vars: vec![("FX_HOME".into(), "/a b".into())],
            env_removals: vec!["KEY".into()],
            display_command: String::new(),
            requires_tty: true,
            accepts_stdin: false,
            input_prompt: None,
            suppress_auto_browser: false,
        };
        assert_eq!(shell_line(&command), r"env -u 'KEY' 'FX_HOME=/a b' '/Users/me/Application Support/agent' 'login' 'it'\''s'");
    }

    #[test]
    fn extracts_oauth_url_and_device_code_safely() {
        assert_eq!(
            extract_https_url(
                "Open https://auth.openai.com/oauth/authorize?client_id=abc in your browser."
            ),
            Some("https://auth.openai.com/oauth/authorize?client_id=abc".into())
        );
        assert_eq!(
            extract_https_url("javascript:alert(1) or file:///etc/passwd"),
            None
        );
        assert_eq!(
            extract_device_code("Enter one-time code: WXYZ-9876 to continue"),
            Some("WXYZ-9876".into())
        );
        assert_eq!(extract_device_code("Regular log line without code"), None);
        assert_eq!(
            extract_device_code("WXYZ-9876").as_deref(),
            Some("WXYZ-9876")
        );
        assert_eq!(extract_https_url("http://localhost.example.org/"), None);
        assert_eq!(
            extract_https_url("http://localhost:3200/callback?code=private"),
            None
        );
    }

    #[tokio::test]
    async fn in_app_auth_flow_captures_url_and_completes() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir = tempfile::tempdir().unwrap();
            let script = dir.path().join("mock-login.sh");
            std::fs::write(
                &script,
                "#!/bin/sh\necho 'Open https://auth.example.test/login?state=123'\necho 'Enter code: ABCD-1234'\nexit 0\n",
            )
            .unwrap();
            let mut perms = std::fs::metadata(&script).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&script, perms).unwrap();

            let mgr = ProviderAuthManager::new();
            mgr.start_login(
                None,
                "codex".into(),
                DriverAuthCommand {
                    executable: script,
                    args: vec![],
                    env_vars: vec![],
                    env_removals: vec![],
                    display_command: "mock-login".into(),
                    requires_tty: false,
                    accepts_stdin: false,
                    input_prompt: None,
                    suppress_auto_browser: false,
                },
            )
            .unwrap();

            for _ in 0..50 {
                let st = mgr.state("codex");
                if st.phase == "succeeded" {
                    assert_eq!(
                        st.auth_url.as_deref(),
                        Some("https://auth.example.test/login?state=123")
                    );
                    assert_eq!(st.device_code.as_deref(), Some("ABCD-1234"));
                    return;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            panic!("auth flow did not finish: {:?}", mgr.state("codex"));
        }
    }

    #[tokio::test]
    async fn in_app_auth_flow_accepts_pasted_code_and_never_logs_it() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir = tempfile::tempdir().unwrap();
            let script = dir.path().join("mock-agy-login.sh");
            std::fs::write(
                &script,
                r#"#!/bin/sh
echo "Open this link in a browser to log in with Google:"
echo "  https://accounts.google.com/o/oauth2/auth?client_id=test&state=xyz"
echo "Then paste the authorization code, or the full URL of the page you land on, and press Enter:"
read -r code
echo "$code"
if [ "$code" = "4/0A-secret-oauth-code" ]; then
  echo "Logged in cleanly."
  exit 0
fi
echo "invalid code"
exit 1
"#,
            )
            .unwrap();
            let mut perms = std::fs::metadata(&script).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&script, perms).unwrap();

            let mgr = ProviderAuthManager::new();
            mgr.start_login(
                None,
                "antigravity-2".into(),
                DriverAuthCommand {
                    executable: script,
                    args: vec![],
                    env_vars: vec![],
                    env_removals: vec![],
                    display_command: "agy acp --login".into(),
                    requires_tty: false,
                    accepts_stdin: true,
                    input_prompt: Some("Paste authorization code or callback URL".into()),
                    suppress_auto_browser: true,
                },
            )
            .unwrap();

            // Wait for URL + awaiting_input
            assert!(mgr.is_active("antigravity-2"));
            let mut ready = false;
            for _ in 0..80 {
                let st = mgr.state("antigravity-2");
                if st.awaiting_input && st.auth_url.is_some() {
                    assert_eq!(
                        st.auth_url.as_deref(),
                        Some("https://accounts.google.com/o/oauth2/auth?client_id=test&state=xyz")
                    );
                    ready = true;
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            assert!(
                ready,
                "auth flow did not reach awaiting_input: {:?}",
                mgr.state("antigravity-2")
            );

            // Reject invalid inputs
            assert!(mgr.submit_input(None, "antigravity-2", "   ").is_err());
            assert!(mgr.submit_input(None, "antigravity-2", "abc\ndef").is_err());

            // Submit the authorization code
            let verifying = mgr
                .submit_input(None, "antigravity-2", "  4/0A-secret-oauth-code  ")
                .unwrap();
            assert_eq!(verifying.phase, "verifying");
            assert!(!verifying.awaiting_input);

            for _ in 0..80 {
                let st = mgr.state("antigravity-2");
                if st.phase == "succeeded" {
                    assert!(
                        !st.output_lines
                            .iter()
                            .any(|l| l.contains("4/0A-secret-oauth-code")),
                        "submitted OAuth code must NEVER be echoed into output_lines"
                    );
                    assert!(!st.message.contains("4/0A-secret-oauth-code"));
                    assert!(!st.awaiting_input);
                    return;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            panic!(
                "auth flow did not succeed: {:?}",
                mgr.state("antigravity-2")
            );
        }
    }
}
