//! User-configured shell hooks around tool dispatch and run completion.
//! Configured only through the Settings UI / Tauri commands — never exposed
//! as model tools. Each hook receives a JSON event on stdin; `pre_tool_use`
//! may veto a call (exit 2), `post_tool_use` may attach a note to the
//! model-visible result, and `run_finished` is fire-and-forget.

use crate::execution::{capture_command, CaptureError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::process::Stdio;
use std::time::Duration;

pub const HOOKS_KEY: &str = "hooks_v1";
pub const EVENT_PRE_TOOL: &str = "pre_tool_use";
pub const EVENT_POST_TOOL: &str = "post_tool_use";
pub const EVENT_RUN_FINISHED: &str = "run_finished";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Hook {
    pub id: String,
    pub event: String,
    pub matcher: String,
    pub command: String,
    #[serde(default = "default_timeout")]
    pub timeout_secs: u32,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}
fn default_timeout() -> u32 {
    30
}
fn default_enabled() -> bool {
    true
}

fn validate(hooks: &[Hook]) -> Result<(), String> {
    if hooks.len() > 50 {
        return Err("Keep at most 50 hooks.".into());
    }
    for hook in hooks {
        if hook.id.is_empty() || hook.id.len() > 80 {
            return Err("Each hook needs an id of 1-80 characters.".into());
        }
        if !matches!(
            hook.event.as_str(),
            EVENT_PRE_TOOL | EVENT_POST_TOOL | EVENT_RUN_FINISHED
        ) {
            return Err(format!("Unknown hook event '{}'.", hook.event));
        }
        if hook.matcher.is_empty() || hook.matcher.len() > 200 {
            return Err("Each hook needs a matcher (glob like 'workspace_*' or '*').".into());
        }
        if hook.command.is_empty() || hook.command.len() > 8192 {
            return Err("Each hook needs a command of 1-8192 characters.".into());
        }
        if !(1..=600).contains(&hook.timeout_secs) {
            return Err("Hook timeout must be 1-600 seconds.".into());
        }
    }
    Ok(())
}

pub fn hooks(store: &crate::store::Store) -> Result<Vec<Hook>, String> {
    store.setting(HOOKS_KEY)
}
/// What a message calls a hook: the start of its command, which the user wrote.
fn title(hook: &Hook) -> String {
    let line = hook.command.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or(&hook.id);
    let mut title: String = line.chars().take(48).collect();
    if line.chars().count() > 48 {
        title.push('…');
    }
    title
}
fn save(store: &crate::store::Store, hooks: &[Hook]) -> Result<(), String> {
    validate(hooks)?;
    store.save_setting(HOOKS_KEY, &hooks.to_vec())
}

/// Simple single-star glob: `*`, `prefix*`, `*suffix`, `*middle*`, or exact.
fn matcher_matches(matcher: &str, alias: &str) -> bool {
    if matcher == "*" {
        return true;
    }
    match (matcher.strip_prefix('*'), matcher.strip_suffix('*')) {
        (Some(middle), _)
            if matcher.starts_with('*') && matcher.ends_with('*') && matcher.len() > 1 =>
        {
            alias.contains(middle.trim_end_matches('*'))
        }
        (_, Some(prefix)) if matcher.ends_with('*') => alias.starts_with(prefix),
        (Some(suffix), _) => alias.ends_with(suffix),
        _ => matcher == alias,
    }
}

fn matching<'a>(
    hooks: &'a [Hook],
    event: &'a str,
    alias: &'a str,
) -> impl Iterator<Item = &'a Hook> {
    hooks.iter().filter(move |hook| {
        hook.enabled && hook.event == event && matcher_matches(&hook.matcher, alias)
    })
}

/// Shell hooks have opaque side effects, including hooks with empty stdout.
/// A list that cannot be read counts as a hook, so the run reports it.
fn has_tool_hook(state: &crate::AppState, workspace: &str, alias: &str, event: &str) -> bool {
    workspace_available(workspace)
        && hook_context(state)
            .map_or(true, |(hooks, _)| matching(&hooks, event, alias).next().is_some())
}
pub fn has_post_use(state: &crate::AppState, workspace: &str, alias: &str) -> bool {
    has_tool_hook(state, workspace, alias, EVENT_POST_TOOL)
}
pub fn has_pre_use(state: &crate::AppState, workspace: &str, alias: &str) -> bool {
    has_tool_hook(state, workspace, alias, EVENT_PRE_TOOL)
}

/// One hook invocation. Returns (exit_code, stdout, stderr) — or a synthetic
/// timeout result so callers can apply their own severity.
async fn run_hook(
    workspace: &str,
    config: &crate::execution::ExecutionConfig,
    command: &str,
    stdin_json: &Value,
    timeout_secs: u32,
) -> Result<(i32, String, String), String> {
    if !workspace_available(workspace) {
        return Err("The execution workspace is unavailable.".into());
    }
    crate::enterprise::guard::feature(lmcode_enterprise_core::policy::ToolCategory::Hook)?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(timeout_secs.into());
    let mut process = tokio::process::Command::new(&config.bash_path);
    let stem = std::path::Path::new(&config.bash_path)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if stem.contains("powershell") || stem == "pwsh" {
        process.args(["-NoProfile", "-NonInteractive", "-Command", command]);
    } else {
        process.args(["-c", command]);
    }
    process
        .current_dir(workspace)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for name in crate::execution::SYSTEM_ENV {
        if let Some(value) = std::env::var_os(name) {
            process.env(name, value);
        }
    }
    let payload = stdin_json.to_string();
    let (status, stdout, stderr) = capture_command(
        process,
        Some(payload.as_bytes()),
        deadline,
        16 * 1024,
    )
    .await
    .map_err(|error| match error {
        CaptureError::Spawn(error) => format!("Hook command failed to start: {error}"),
        CaptureError::Io(error) => {
            format!("Hook failed: {error}. Hook side effects may already have occurred.")
        }
        CaptureError::Timeout => format!(
            "Hook timed out after {timeout_secs}s. Hook side effects may already have occurred."
        ),
    })?;
    Ok((status.code().unwrap_or(-1), stdout, stderr))
}

fn hook_context(
    state: &crate::AppState,
) -> Result<(Vec<Hook>, crate::execution::ExecutionConfig), String> {
    let store = state.database()?;
    let config = store.execution_config()?;
    let hooks = if config.bash.enabled {
        hooks(&store)?
    } else {
        Vec::new()
    };
    Ok((hooks, config))
}

/// The execution snapshot already names the tool's workspace. A removed
/// worktree or a replaced path cannot redirect a hook to another project.
fn workspace_available(workspace: &str) -> bool {
    let path = std::path::Path::new(workspace);
    path.is_absolute()
        && dunce::canonicalize(path).is_ok_and(|canonical| {
            crate::workspace::same_canonical_path(&canonical, path) && canonical.is_dir()
        })
}

pub struct PreUse {
    /// stderr to surface to the model as a hook-blocked failure envelope.
    pub blocked: Option<String>,
    /// Non-fatal hook problems surfaced as a tool notice.
    pub notices: Vec<String>,
}

/// Run all enabled pre_tool_use hooks for a call about to execute. The first
/// exit-2 blocks the call; other failures are notices, never vetoes.
pub async fn pre_use(
    state: &crate::AppState,
    conversation_id: &str,
    workspace: &str,
    alias: &str,
    arguments: &Value,
) -> PreUse {
    let mut verdict = PreUse {
        blocked: None,
        notices: Vec::new(),
    };
    let (hooks, config) = match hook_context(state) {
        Ok(context) => context,
        Err(error) => {
            // A guard that silently stopped guarding would be worse than a refusal.
            verdict.blocked = Some(format!("Your hooks could not be read, so nothing was run. Open Settings, Hooks. {error}"));
            return verdict;
        }
    };
    if !workspace_available(workspace) {
        if matching(&hooks, EVENT_PRE_TOOL, alias).next().is_some() {
            if workspace.trim().is_empty() {
                verdict.notices.push("Pre-tool hooks skipped because this thread has no folder.".into());
            } else {
                // The tool may still reach the folder another way, past its guard.
                verdict.blocked = Some("The project folder was moved or replaced, so your hooks cannot run in it and nothing was done. Open the folder as a project again.".into());
            }
        }
        return verdict;
    }
    let stdin = json!({"event": EVENT_PRE_TOOL, "conversationId": conversation_id, "workspace": workspace, "tool": alias, "arguments": arguments});
    for hook in matching(&hooks, EVENT_PRE_TOOL, alias) {
        match run_hook(workspace, &config, &hook.command, &stdin, hook.timeout_secs).await {
            Ok((2, _, stderr)) => {
                verdict.blocked = Some(if stderr.trim().is_empty() {
                    format!("Hook '{}' blocked the call.", title(hook))
                } else {
                    stderr.trim().chars().take(2048).collect()
                });
                return verdict;
            }
            Ok((code, _, stderr)) => {
                if code != 0 {
                    verdict.notices.push(format!(
                        "Hook '{}' exited {code}: {}",
                        title(hook),
                        stderr.trim().chars().take(300).collect::<String>()
                    ));
                }
            }
            Err(error) => verdict
                .notices
                .push(format!("Hook '{}' failed: {error}", title(hook))),
        }
    }
    verdict
}

/// Run all enabled post_tool_use hooks; returns the combined note (stdout,
/// capped at 4 KiB) appended to the model-visible result.
pub async fn post_use(
    state: &crate::AppState,
    conversation_id: &str,
    workspace: &str,
    alias: &str,
    arguments: &Value,
    result: &Value,
    decision: &str,
) -> Option<String> {
    let Ok((hooks, config)) = hook_context(state) else {
        return None;
    };
    if !workspace_available(workspace) {
        return matching(&hooks, EVENT_POST_TOOL, alias).next().map(|_| {
            "Post-tool hooks skipped because the execution workspace is unavailable.".into()
        });
    }
    let stdin = json!({"event": EVENT_POST_TOOL, "conversationId": conversation_id, "workspace": workspace, "tool": alias,
        "arguments": arguments, "result": result, "decision": decision});
    let mut note = String::new();
    for hook in matching(&hooks, EVENT_POST_TOOL, alias) {
        let detail = match run_hook(workspace, &config, &hook.command, &stdin, hook.timeout_secs)
            .await
        {
            Ok((0, stdout, _)) => stdout,
            Ok((code, _, stderr)) => format!("Hook '{}' exited {code}: {}", title(hook), stderr.trim()),
            Err(error) => format!("Hook '{}' failed: {error}", title(hook)),
        };
        if !detail.trim().is_empty() && note.chars().count() < 4096 {
            if !note.is_empty() {
                note.push('\n');
            }
            note.extend(detail.trim().chars().take(4096 - note.chars().count()));
        }
    }
    (!note.is_empty()).then_some(note)
}

/// Fire-and-forget run_finished hooks. Call once per run completion.
pub fn run_finished(
    state: &crate::AppState,
    conversation_id: &str,
    workspace: &str,
    detail: Value,
) {
    let Ok((hooks, config)) = hook_context(state) else {
        return;
    };
    if !workspace_available(workspace) {
        return;
    }
    let stdin = json!({"event": EVENT_RUN_FINISHED, "conversationId": conversation_id, "workspace": workspace, "result": detail});
    for hook in hooks
        .iter()
        .filter(|hook| hook.enabled && hook.event == EVENT_RUN_FINISHED)
        .cloned()
        .collect::<Vec<_>>()
    {
        let (config, workspace, stdin) = (config.clone(), workspace.to_string(), stdin.clone());
        tokio::spawn(async move {
            if !workspace_available(&workspace) {
                return;
            }
            let _ = run_hook(
                &workspace,
                &config,
                &hook.command,
                &stdin,
                hook.timeout_secs,
            )
            .await;
        });
    }
}

#[tauri::command(async)]
pub fn get_hooks(state: tauri::State<'_, crate::AppState>) -> Result<Vec<Hook>, String> {
    // Unreadable hooks are an error here: an empty list in the editor would
    // be saved over them.
    state.database()?.setting(HOOKS_KEY)
}

#[tauri::command(async)]
pub fn save_hooks(
    state: tauri::State<'_, crate::AppState>,
    hooks: Vec<Hook>,
) -> Result<(), String> {
    let store = state.database()?;
    save(&store, &hooks)
}

/// What the settings page shows after "Try it".
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trial {
    code: i32,
    stdout: String,
    stderr: String,
    millis: u64,
    /// The event the hook read, so its author can see the fields.
    input: Value,
}

/// Runs one hook with an example event. Nothing has to be saved first, and no
/// tool runs.
async fn attempt(state: &crate::AppState, hook: Hook) -> Result<Trial, String> {
    validate(std::slice::from_ref(&hook))?;
    let (config, workspace) = {
        let store = state.database()?;
        (store.execution_config()?, store.workspace_path()?)
    };
    if !config.bash.enabled {
        return Err("Hooks are off because running commands is turned off in Execution.".into());
    }
    if !workspace_available(&workspace) {
        return Err("Choose a project folder first. Hooks run inside it.".into());
    }
    let tool = if hook.matcher == "*" { "workspace_edit_file".to_string() } else { hook.matcher.replace('*', "example") };
    let input = match hook.event.as_str() {
        EVENT_RUN_FINISHED => json!({"event": hook.event, "conversationId": "example", "workspace": workspace, "result": {"status": "completed"}}),
        EVENT_POST_TOOL => json!({"event": hook.event, "conversationId": "example", "workspace": workspace, "tool": tool,
            "arguments": {"path": "README.md"}, "result": {"ok": true}, "decision": "approved"}),
        _ => json!({"event": hook.event, "conversationId": "example", "workspace": workspace, "tool": tool, "arguments": {"path": "README.md"}}),
    };
    let started = std::time::Instant::now();
    let (code, stdout, stderr) = run_hook(&workspace, &config, &hook.command, &input, hook.timeout_secs).await?;
    let short = |text: String| text.trim().chars().take(4096).collect::<String>();
    Ok(Trial { code, stdout: short(stdout), stderr: short(stderr), millis: started.elapsed().as_millis() as u64, input })
}

#[tauri::command(async)]
pub async fn try_hook(state: tauri::State<'_, crate::AppState>, hook: Hook) -> Result<Trial, String> {
    attempt(&state, hook).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Hooks are written for the shell of the computer: PowerShell on Windows.
    const ECHO: &str = if cfg!(windows) { "[Console]::Out.Write([Console]::In.ReadToEnd())" } else { "cat" };
    const REFUSE: &str = if cfg!(windows) { "[Console]::Error.WriteLine('no'); exit 2" } else { "echo no >&2; exit 2" };

    fn fixture() -> (tempfile::TempDir, crate::AppState) {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(dir.path());
        crate::test_support::select_fixture_model(&state, dir.path());
        state
            .database()
            .unwrap()
            .save_workspace_path(dir.path().to_str().unwrap())
            .unwrap();
        (dir, state)
    }

    #[tokio::test]
    // The database guard is explicitly dropped before the await below;
    // `await_holding_lock` does not model an explicit `drop`.
    #[allow(clippy::await_holding_lock)]
    async fn pre_hook_exit_2_blocks_with_stderr_and_matcher_globs() {
        let (dir, state) = fixture();
        let store = state.database().unwrap();
        save(
            &store,
            &[
                Hook {
                    id: "guard".into(),
                    event: EVENT_PRE_TOOL.into(),
                    matcher: "workspace_*".into(),
                    command: REFUSE.into(),
                    timeout_secs: if cfg!(windows) { 60 } else { 10 },
                    enabled: true,
                },
                Hook {
                    id: "other".into(),
                    event: EVENT_PRE_TOOL.into(),
                    matcher: "check_run".into(),
                    command: "exit 2".into(),
                    timeout_secs: if cfg!(windows) { 60 } else { 10 },
                    enabled: true,
                },
            ],
        )
        .unwrap();
        drop(store);
        let verdict = pre_use(
            &state,
            "conv",
            dir.path().to_str().unwrap(),
            "workspace_edit_file",
            &json!({}),
        )
        .await;
        assert_eq!(
            verdict.blocked.as_deref(),
            Some("no"),
            "{:?}",
            verdict.notices
        );
        // Non-matching aliases are untouched.
        let verdict = pre_use(
            &state,
            "conv",
            dir.path().to_str().unwrap(),
            "check_report",
            &json!({}),
        )
        .await;
        assert!(verdict.blocked.is_none());
    }

    #[tokio::test]
    async fn post_hook_stdout_becomes_a_bounded_note() {
        let (dir, state) = fixture();
        state
            .database()
            .unwrap()
            .save_setting(
                HOOKS_KEY,
                &vec![Hook {
                    id: "note".into(),
                    event: EVENT_POST_TOOL.into(),
                    matcher: "*".into(),
                    command: "echo reviewed".into(),
                    timeout_secs: if cfg!(windows) { 60 } else { 10 },
                    enabled: true,
                }],
            )
            .unwrap();
        let note = post_use(
            &state,
            "conv",
            dir.path().to_str().unwrap(),
            "check_run",
            &json!({}),
            &json!({"ok": true}),
            "approved",
        )
        .await;
        assert_eq!(note.as_deref(), Some("reviewed"));
    }

    #[tokio::test]
    async fn pre_hook_nonzero_and_timeout_are_notices_not_blocks() {
        let (dir, state) = fixture();
        state
            .database()
            .unwrap()
            .save_setting(
                HOOKS_KEY,
                &vec![
                    Hook {
                        id: "warn".into(),
                        event: EVENT_PRE_TOOL.into(),
                        matcher: "*".into(),
                        command: "exit 1".into(),
                        timeout_secs: if cfg!(windows) { 60 } else { 10 },
                        enabled: true,
                    },
                    Hook {
                        id: "slow".into(),
                        event: EVENT_PRE_TOOL.into(),
                        matcher: "*".into(),
                        command: "sleep 5".into(),
                        timeout_secs: 1,
                        enabled: true,
                    },
                ],
            )
            .unwrap();
        let verdict = pre_use(
            &state,
            "conv",
            dir.path().to_str().unwrap(),
            "check_run",
            &json!({}),
        )
        .await;
        assert!(verdict.blocked.is_none());
        assert_eq!(verdict.notices.len(), 2, "{:?}", verdict.notices);
    }

    #[test]
    fn hooks_validate_and_match() {
        assert!(matcher_matches("workspace_*", "workspace_edit_file"));
        assert!(matcher_matches("*", "anything"));
        assert!(matcher_matches("*_rename", "lsp_rename"));
        assert!(matcher_matches("check_run", "check_run"));
        assert!(!matcher_matches("workspace_*", "check_run"));
        assert!(!matcher_matches("*_rename", "check_run"));
        let mut hook = Hook {
            id: "h".into(),
            event: "bogus".into(),
            matcher: "*".into(),
            command: "true".into(),
            timeout_secs: 30,
            enabled: true,
        };
        assert!(validate(&[hook.clone()]).is_err());
        hook.event = EVENT_PRE_TOOL.into();
        hook.timeout_secs = 0;
        assert!(validate(&[hook.clone()]).is_err());
        hook.timeout_secs = 30;
        hook.command.clear();
        assert!(validate(&[hook]).is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn deadline_covers_stdin_and_stops_descendants_in_the_selected_workspace() {
        let (global, state) = fixture();
        let selected = tempfile::tempdir().unwrap();
        state
            .database()
            .unwrap()
            .save_setting(
                HOOKS_KEY,
                &vec![Hook {
                    id: "workspace".into(),
                    event: EVENT_PRE_TOOL.into(),
                    matcher: "*".into(),
                    command: "pwd > cwd; (sleep 1.4; touch late) & wait".into(),
                    timeout_secs: 1,
                    enabled: true,
                }],
            )
            .unwrap();
        let workspace = selected.path().to_str().unwrap();
        let verdict = pre_use(
            &state,
            "conv",
            workspace,
            "write",
            &json!({"content":"x".repeat(512 * 1024)}),
        )
        .await;
        assert!(verdict
            .notices
            .iter()
            .any(|note| note.contains("timed out")));
        assert!(selected.path().join("cwd").exists());
        assert!(!global.path().join("cwd").exists());
        tokio::time::sleep(Duration::from_millis(550)).await;
        assert!(!selected.path().join("late").exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_guard_that_cannot_run_in_the_moved_folder_stops_the_call() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(dir.path());
        let hook = Hook { id: "guard".into(), event: EVENT_PRE_TOOL.into(), matcher: "workspace_*".into(), command: "exit 0".into(), timeout_secs: 5, enabled: true };
        save(&state.database().unwrap(), &[hook]).unwrap();
        let (moved, link) = (dir.path().join("moved"), dir.path().join("project"));
        std::fs::create_dir(&moved).unwrap();
        std::os::unix::fs::symlink(&moved, &link).unwrap();
        for folder in [link.to_str().unwrap(), "/gone/for/good"] {
            let verdict = pre_use(&state, "conv", folder, "workspace_edit_file", &json!({})).await;
            assert!(verdict.blocked.unwrap().contains("moved or replaced"), "{folder}");
        }
        // Tools the guard is not for go on, and so does a thread without a folder.
        assert!(pre_use(&state, "conv", link.to_str().unwrap(), "web_search", &json!({})).await.blocked.is_none());
        let verdict = pre_use(&state, "conv", "", "workspace_edit_file", &json!({})).await;
        assert!(verdict.blocked.is_none() && verdict.notices[0].contains("no folder"));
    }

    #[tokio::test]
    async fn a_hook_can_be_tried_before_it_is_saved() {
        let (_dir, state) = fixture();
        let hook = |event: &str, command: &str| Hook { id: "new".into(), event: event.into(), matcher: "workspace_*".into(), command: command.into(), timeout_secs: if cfg!(windows) { 60 } else { 10 }, enabled: false };
        let trial = attempt(&state, hook(EVENT_PRE_TOOL, &format!("{ECHO}; {REFUSE}"))).await.unwrap();
        assert_eq!((trial.code, trial.stderr.as_str()), (2, "no"));
        // It read the same fields a real call sends.
        let seen: Value = serde_json::from_str(&trial.stdout).unwrap();
        assert_eq!(seen, trial.input);
        assert_eq!(seen["tool"], "workspace_example");
        assert_eq!(attempt(&state, hook(EVENT_RUN_FINISHED, ECHO)).await.unwrap().input["event"], EVENT_RUN_FINISHED);
        assert!(attempt(&state, hook(EVENT_PRE_TOOL, "")).await.is_err());
        assert!(state.database().unwrap().setting::<Vec<Hook>>(HOOKS_KEY).unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_unreadable_list_stops_the_call_instead_of_the_guards() {
        let (dir, state) = fixture();
        state.database().unwrap().save_setting(HOOKS_KEY, &json!([{"id": "guard", "later": true}])).unwrap();
        let workspace = dir.path().to_str().unwrap();
        assert!(has_pre_use(&state, workspace, "workspace_edit_file"));
        let verdict = pre_use(&state, "conv", workspace, "workspace_edit_file", &json!({})).await;
        assert!(verdict.blocked.unwrap().starts_with("Your hooks could not be read"));
    }
}
