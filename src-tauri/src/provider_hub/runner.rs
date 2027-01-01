//! Unified external provider turn runner.
//!
//! Executes a single chat turn against any configured provider instance via
//! `DriverRegistry`, preferring the driver's native persistent protocol (Codex
//! App Server / Antigravity ACP). A failed native request must never be
//! resubmitted through a noninteractive CLI with different permissions.

use crate::{
    delegation::Host,
    agent_run::{RunRecord, RunState},
    chat::ChatEvent,
    provider_hub::{
        agent_tools::{self, Caller},
        commands::AgentCommand,
        config::{
            conversation_override, load_config, load_external_session, resolve_instance_env,
            save_external_session, set_conversation_override,
        },
        drivers::{
            antigravity::prepare_acp_session,
            native::{flush_due, Turn},
            registry,
        },
        handoff,
        registry::{NativeTurnContext, ProtocolTurnResult, ProviderDriver},
        types::{
            CliInvocation, ConversationProviderOverride, ExternalEvent, ProviderDriverKind,
            ProviderInstanceConfig,
        },
    },
    store::PendingTurn,
    AppState,
};
use process_wrap::tokio::{CommandWrap, KillOnDrop};
use serde_json::json;
use std::{
    collections::HashSet,
    path::PathBuf,
    process::Stdio,
    time::{Duration, Instant},
};
use tauri::ipc::Channel;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

const MAX_LINE_BYTES: usize = 4 * 1024 * 1024;
const MAX_STDERR_BYTES: usize = 32 * 1024;

#[derive(Clone, Debug)]
pub struct ExternalTurnOutcome {
    pub assistant_message_id: String,
    pub answer: String,
    pub session_id: Option<String>,
}

fn looks_like_stale_session_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    (lower.contains("session") || lower.contains("thread") || lower.contains("conversation"))
        && (lower.contains("not found")
            || lower.contains("expired")
            || lower.contains("invalid")
            || lower.contains("unknown")
            || lower.contains("does not exist")
            || lower.contains("no rollout"))
        || lower.contains("cannot reopen saved sessions")
}

/// What an agent reads: the part of the thread it missed, then the message.
fn with_handoff(content: &str, hint: Option<&str>, missed: Option<&handoff::Handoff>) -> String {
    let before: Vec<&str> = missed
        .map(|missed| missed.text.as_str())
        .into_iter()
        .chain(hint)
        .collect();
    let before = (!before.is_empty()).then(|| before.join("\n\n"));
    crate::knowledge::provider_prompt(content, before.as_deref()).into_owned()
}

/// Whether the agent did anything in this run. Then it must not start over.
fn has_steps(state: &AppState, run: &str) -> bool {
    state.database().map_or(true, |store| {
        store
            .connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM session_events WHERE run_id=?1 AND event_type='tool_call')",
                [run],
                |row| row.get(0),
            )
            .unwrap_or(true)
    })
}

/// Owns the agent's stdin: the prompt first, then one JSON line per reply for
/// interactive agents. Dropping the sender closes stdin, which ends the turn.
fn spawn_stdin_writer(
    mut stdin: tokio::process::ChildStdin,
    prompt: String,
    mut replies: tokio::sync::mpsc::UnboundedReceiver<String>,
) -> tokio::task::JoinHandle<Result<(), String>> {
    tokio::spawn(async move {
        let written = tokio::time::timeout(Duration::from_secs(60), async {
            stdin.write_all(prompt.as_bytes()).await?;
            stdin.flush().await
        })
        .await;
        let mut result = match written {
            Ok(result) => result,
            Err(_) => return Err("input timed out".into()),
        };
        while result.is_ok() {
            let Some(line) = replies.recv().await else {
                break;
            };
            result = async {
                stdin.write_all(line.as_bytes()).await?;
                stdin.write_all(b"\n").await?;
                stdin.flush().await
            }
            .await;
        }
        let _ = stdin.shutdown().await;
        match result {
            // Some CLIs close stdin early and still return a valid result.
            Err(error) if error.kind() != std::io::ErrorKind::BrokenPipe => {
                Err(format!("input failed: {error}"))
            }
            _ => Ok(()),
        }
    })
}

/// Ask the agent to stop so it can save its session, then insist.
async fn stop_child(child: &mut Box<dyn process_wrap::tokio::ChildWrapper>) {
    #[cfg(unix)]
    if let Some(pid) = child
        .id()
        .and_then(|pid| rustix::process::Pid::from_raw(pid as i32))
    {
        let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::TERM);
        if tokio::time::timeout(Duration::from_millis(1500), child.wait())
            .await
            .is_ok()
        {
            return;
        }
    }
    let _ = child.start_kill();
}

/// Keep journal rows small when an agent writes a large file. The recorded
/// diff is built from the full value first.
fn bounded_arguments(mut value: serde_json::Value) -> serde_json::Value {
    const MAX_ARGUMENT: usize = 16 * 1024;
    match &mut value {
        serde_json::Value::String(text) if text.len() > MAX_ARGUMENT => {
            let mut short = String::new();
            push_bounded(&mut short, text, MAX_ARGUMENT);
            short.push_str("\n… truncated …");
            *text = short;
        }
        serde_json::Value::Array(items) => {
            for item in items {
                *item = bounded_arguments(item.take());
            }
        }
        serde_json::Value::Object(map) => {
            for item in map.values_mut() {
                *item = bounded_arguments(item.take());
            }
        }
        _ => {}
    }
    value
}

/// Answer one `can_use_tool` style request from an interactive agent.
async fn answer_control_request(
    turn: &mut Turn<'_>,
    closed: &mut HashSet<String>,
    message: &serde_json::Value,
) -> Result<String, String> {
    let request = &message["request"];
    let request_id = &message["request_id"];
    if request["subtype"] != "can_use_tool" {
        return Ok(json!({"type":"control_response","response":{
            "subtype":"error","request_id":request_id,
            "error":"LM Code does not support this request."
        }})
        .to_string());
    }
    let name = request["tool_name"].as_str().unwrap_or("tool");
    let id = request["tool_use_id"].as_str().unwrap_or(name).to_owned();
    let mut input = request["input"].clone();
    let deny = |text: &str| json!({"behavior":"deny","message":text});
    let plan_mode = matches!(turn.ctx.approval_mode, "plan" | "read-only");
    let decision = if agent_tools::is_harmless(name) {
        json!({"behavior":"allow","updatedInput":input})
    } else if name == "AskUserQuestion" {
        let mut answers = serde_json::Map::new();
        for question in input["questions"].as_array().into_iter().flatten() {
            let Some(text) = question["question"].as_str() else {
                continue;
            };
            let options: Vec<_> = question["options"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|option| option["label"].as_str())
                .collect();
            if let Some(answer) = turn.ask(text, &options).await? {
                answers.insert(text.into(), json!(answer));
            }
        }
        if answers.is_empty() {
            deny("The user did not answer. Continue with a sensible default or stop.")
        } else {
            input["answers"] = answers.into();
            json!({"behavior":"allow","updatedInput":input})
        }
    } else if name == "ExitPlanMode" && plan_mode {
        // The plan is the answer of a planning turn. Show it, and let the user
        // decide in the composer instead of recording a failed tool.
        if let Some(plan) = input["plan"].as_str().filter(|plan| !plan.trim().is_empty()) {
            let separator = if turn.result.answer.is_empty() { "" } else { "\n\n" };
            turn.delta(&format!("{separator}{plan}"), false);
        }
        turn.finish(&id, Some(0), None, json!({}));
        closed.insert(id);
        deny("The plan was shown to the user. End your turn now and wait for their reply.")
    } else if turn.approve(&id, name, &input).await? {
        json!({"behavior":"allow","updatedInput":input})
    } else if plan_mode {
        deny("Plan mode is read-only. Continue without this tool.")
    } else {
        deny("The user denied this action. Do not retry it.")
    };
    Ok(json!({"type":"control_response","response":{
        "subtype":"success","request_id":request_id,"response":decision
    }})
    .to_string())
}

/// Text state that decides when streamed prose needs a paragraph break and
/// when a repeated whole block must be skipped.
#[derive(Default)]
struct Block {
    pending_break: bool,
    streamed: bool,
}

impl Block {
    fn append(&mut self, turn: &mut Turn<'_>, text: &str, thought: bool) {
        let current = if thought {
            &turn.result.reasoning
        } else {
            &turn.result.answer
        };
        let needs_break =
            self.pending_break && !current.is_empty() && !current.ends_with("\n\n");
        self.pending_break = false;
        if needs_break {
            turn.delta(&format!("\n\n{text}"), thought);
        } else {
            turn.delta(text, thought);
        }
    }

    fn snapshot(&mut self, turn: &mut Turn<'_>, text: &str, thought: bool) {
        let current = if thought {
            &turn.result.reasoning
        } else {
            &turn.result.answer
        };
        if std::mem::take(&mut self.streamed) || current.trim_end().ends_with(text.trim()) {
            return;
        }
        self.pending_break = true;
        self.append(turn, text, thought);
    }
}

/// Run one JSONL agent process, recording it exactly like a protocol agent.
async fn execute_cli_attempt(
    driver: &dyn ProviderDriver,
    ctx: NativeTurnContext<'_>,
) -> Result<ProtocolTurnResult, String> {
    let invocation = ctx.invocation;
    let session = ctx.resume_session_id.map(str::to_owned);
    let mut turn = Turn::open(ctx, session);
    if *turn.ctx.cancellation.borrow() {
        turn.result.cancelled = true;
        return Ok(turn.complete());
    }

    let label = turn.ctx.instance.effective_display_name().to_string();
    let mut command = Command::new(&invocation.executable);
    command
        .args(&invocation.args)
        .current_dir(&invocation.cwd)
        .env("NO_COLOR", "1")
        .stdin(if invocation.stdin_prompt.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for key in &invocation.env_removals {
        command.env_remove(key);
    }
    for (k, v) in &invocation.env_vars {
        command.env(k, v);
    }

    let mut wrapped = CommandWrap::from(command);
    wrapped.wrap(KillOnDrop);
    #[cfg(windows)]
    {
        wrapped.wrap(process_wrap::tokio::CreationFlags(
            windows::Win32::System::Threading::CREATE_NO_WINDOW,
        ));
        wrapped.wrap(process_wrap::tokio::JobObject);
    }
    #[cfg(unix)]
    wrapped.wrap(process_wrap::tokio::ProcessGroup::leader());

    let mut child = wrapped.spawn().map_err(|error| {
        format!(
            "Could not launch {label} (`{}`): {error}",
            invocation.executable.display()
        )
    })?;

    // Drain both output pipes while the child consumes a potentially large prompt.
    let (reply_tx, reply_rx) = tokio::sync::mpsc::unbounded_channel();
    let mut replies = invocation.interactive.then_some(reply_tx);
    let mut writer = child
        .stdin()
        .take()
        .zip(invocation.stdin_prompt.clone())
        .map(|(stdin, prompt)| spawn_stdin_writer(stdin, prompt, reply_rx));

    let stdout = child
        .stdout()
        .take()
        .ok_or_else(|| format!("{label} stdout pipe unavailable."))?;
    let stderr_handle = child.stderr().take().map(|mut err_pipe| {
        tokio::spawn(async move {
            let mut buf = Vec::new();
            let mut limited = (&mut err_pipe).take(MAX_STDERR_BYTES as u64);
            let _ = limited.read_to_end(&mut buf).await;
            let _ = tokio::io::copy(&mut err_pipe, &mut tokio::io::sink()).await;
            String::from_utf8_lossy(&buf).trim().to_string()
        })
    });

    let mut reader = BufReader::new(stdout);
    let mut line_buf = Vec::new();
    let mut started = false;
    let mut reported_steps = HashSet::new();
    let mut closed: HashSet<String> = HashSet::new();
    let mut fallback_plain = String::new();
    let mut last_error: Option<String> = None;
    let mut answer = Block::default();
    let mut thought = Block::default();
    const MAX_ANSWER_BYTES: usize = 4 * 1024 * 1024;
    const MAX_REASONING_BYTES: usize = 2 * 1024 * 1024;
    const MAX_FALLBACK_BYTES: usize = 256 * 1024;
    const IDLE_TIMEOUT: Duration = Duration::from_secs(600);

    // Claude reads a message that arrives while it works before its next step.
    let mut corrections = replies.as_ref().map(|_| {
        crate::provider_hub::steering::Route::new(turn.ctx.conversation_id, &turn.ctx.run.id)
    });

    'output: loop {
        if replies.is_none() {
            corrections = None;
        }
        if *turn.ctx.cancellation.borrow() {
            turn.result.cancelled = true;
            break;
        }
        line_buf.clear();
        let mut bounded = (&mut reader).take(MAX_LINE_BYTES as u64 + 1);
        let idle_deadline = tokio::time::Instant::now() + IDLE_TIMEOUT;
        // Keep the same read (including any partial JSON) and idle deadline
        // when stdin finishes while stdout is mid-event.
        let read_result = {
            let read = bounded.read_until(b'\n', &mut line_buf);
            tokio::pin!(read);
            loop {
                let flush = turn.flush_deadline();
                tokio::select! {
                    biased;
                    _ = turn.ctx.cancellation.changed() => {
                        turn.result.cancelled = true;
                        break 'output;
                    }
                    _ = flush_due(flush) => turn.flush_deltas(),
                    Some(correction) = async { corrections.as_mut().unwrap().inbox.recv().await }, if corrections.is_some() => {
                        if correction.receipt.is_closed() { continue; }
                        let message = json!({"type":"user","message":{"role":"user","content":correction.text}});
                        let sent = replies.as_ref().is_some_and(|sender| sender.send(message.to_string()).is_ok());
                        if sent {
                            turn.steered(&correction.text);
                        }
                        let _ = correction.receipt.send(if sent { Ok(()) } else {
                            Err("The agent is no longer accepting live corrections.".into())
                        });
                    }
                    _ = tokio::time::sleep_until(idle_deadline) => {
                        last_error = Some(format!("{label} stopped responding for 10 minutes."));
                        break 'output;
                    }
                    result = async { writer.as_mut().unwrap().await }, if writer.is_some() => {
                        writer = None;
                        if let Ok(Err(error)) = result {
                            last_error = Some(format!("{label} {error}."));
                            break 'output;
                        }
                    }
                    res = &mut read => break res,
                }
            }
        };
        match read_result {
            Ok(0) => break,
            Ok(_) if line_buf.len() > MAX_LINE_BYTES => {
                last_error = Some(format!("{label} output line exceeded 4 MiB."));
                break;
            }
            Ok(_) => {}
            Err(error) => {
                last_error = Some(format!("Failed reading {label} output: {error}"));
                break;
            }
        }
        let line = String::from_utf8_lossy(&line_buf);
        let parsed = driver.parse_stream_line(&line);
        if parsed.is_empty() {
            let trimmed = line.trim();
            if !trimmed.is_empty() && !trimmed.starts_with('{') {
                if !fallback_plain.is_empty() {
                    push_bounded(&mut fallback_plain, "\n", MAX_FALLBACK_BYTES);
                }
                push_bounded(&mut fallback_plain, trimmed, MAX_FALLBACK_BYTES);
            }
            continue;
        }
        if !std::mem::replace(&mut started, true) {
            turn.working();
        }
        for event in parsed {
            match event {
                // An odd ID must not lose the answer; the session just is not resumable.
                ExternalEvent::SessionId(id) => {
                    let _ = turn.set_session(id);
                }
                ExternalEvent::BlockStart => {
                    answer.pending_break = true;
                    thought.pending_break = true;
                }
                ExternalEvent::TextDelta(text) => {
                    if turn.result.answer.len() + text.len() > MAX_ANSWER_BYTES {
                        last_error = Some(format!("{label} output exceeded 4 MiB."));
                        break 'output;
                    }
                    answer.streamed = true;
                    answer.append(&mut turn, &text, false);
                }
                ExternalEvent::TextSnapshot(text) => {
                    if turn.result.answer.len() + text.len() <= MAX_ANSWER_BYTES {
                        answer.snapshot(&mut turn, &text, false);
                    }
                }
                ExternalEvent::TextFinal(text) => {
                    if turn.result.answer.is_empty() {
                        turn.delta(&text, false);
                    }
                }
                ExternalEvent::ReasoningDelta(text) => {
                    if turn.result.reasoning.len() + text.len() <= MAX_REASONING_BYTES {
                        thought.streamed = true;
                        thought.append(&mut turn, &text, true);
                    }
                }
                ExternalEvent::ReasoningSnapshot(text) => {
                    if turn.result.reasoning.len() + text.len() <= MAX_REASONING_BYTES {
                        thought.snapshot(&mut turn, &text, true);
                    }
                }
                ExternalEvent::ToolStarted {
                    call_id,
                    name,
                    command,
                    arguments,
                } => {
                    let changes = super::edits::from_arguments(&name, &arguments);
                    turn.start(&call_id, &name, command, bounded_arguments(arguments));
                    if let Some(changes) = changes {
                        turn.changes(&call_id, changes);
                    }
                    answer.pending_break = true;
                    thought.pending_break = true;
                }
                ExternalEvent::ToolOutput { call_id, chunk } => {
                    turn.output(&call_id, &chunk, false);
                }
                ExternalEvent::ToolChanges { call_id, changes } => {
                    turn.changes(&call_id, changes);
                }
                ExternalEvent::ToolFinished {
                    call_id,
                    exit_code,
                    output,
                    error,
                } => {
                    if closed.contains(&call_id) {
                        continue;
                    }
                    if !turn.is_active(&call_id) {
                        turn.start(&call_id, "tool", None, json!({}));
                    }
                    if let Some(text) = output {
                        turn.output(&call_id, &text, true);
                    }
                    turn.finish(&call_id, exit_code, error, json!({}));
                    closed.insert(call_id);
                }
                ExternalEvent::ControlRequest(message) => {
                    match answer_control_request(&mut turn, &mut closed, &message).await {
                        Ok(reply) => {
                            if let Some(sender) = &replies {
                                let _ = sender.send(reply);
                            }
                        }
                        Err(error) => {
                            last_error = Some(error);
                            break 'output;
                        }
                    }
                }
                ExternalEvent::StepUsage {
                    id,
                    usage: counters,
                } => {
                    if id.is_none_or(|id| reported_steps.insert(id)) {
                        turn.result.usage.push(counters);
                    }
                }
                ExternalEvent::Usage(raw) => {
                    let mut counters = crate::inference::InferenceUsage::default();
                    counters.observe(&json!({"usage": raw}));
                    if counters.reported() {
                        turn.result.usage = vec![counters];
                    }
                }
                // Closing stdin tells an interactive agent that no reply follows.
                ExternalEvent::Done => replies = None,
                ExternalEvent::Error(message) => last_error = Some(message),
            }
        }
    }

    drop(replies);
    if turn.result.cancelled || last_error.is_some() {
        stop_child(&mut child).await;
    }
    let exit_status = tokio::time::timeout(Duration::from_secs(5), child.wait())
        .await
        .ok()
        .and_then(Result::ok);
    if exit_status.is_none() {
        let _ = child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
    }
    if let Some(writer) = writer {
        writer.abort();
    }
    let stderr_text = match stderr_handle {
        Some(mut handle) => match tokio::time::timeout(Duration::from_secs(2), &mut handle).await {
            Ok(result) => result.unwrap_or_default(),
            Err(_) => {
                handle.abort();
                String::new()
            }
        },
        None => String::new(),
    };

    if turn.result.answer.trim().is_empty() && !fallback_plain.trim().is_empty() {
        turn.delta(&fallback_plain, false);
    }
    let exited_ok = exit_status.is_some_and(|status| status.success());
    if !turn.result.cancelled && (!exited_ok || last_error.is_some()) {
        turn.result.error = Some(last_error.unwrap_or_else(|| {
            if !stderr_text.is_empty() {
                format!("{label} error: {stderr_text}")
            } else {
                format!(
                    "{label} exited with status {}.",
                    exit_status
                        .and_then(|s| s.code())
                        .map(|c| c.to_string())
                        .unwrap_or_else(|| "unknown".into())
                )
            }
        }));
    }
    Ok(turn.complete())
}

/// Removes attachment copies however the turn ends.
struct TempFiles(Vec<PathBuf>);

impl Drop for TempFiles {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// What a thread chose over the defaults of its account.
fn apply_choice(instance: &mut ProviderInstanceConfig, chosen: &ConversationProviderOverride) {
    let given = |value: &Option<String>| {
        value
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    if let Some(model) = given(&chosen.model) {
        instance.model = model;
    }
    // An explicit empty effort clears the previous model's preference.
    if let Some(effort) = chosen.reasoning_effort.as_deref() {
        instance.reasoning_effort = effort.trim().to_string();
    }
    if let Some(mode) = given(&chosen.approval_mode) {
        instance.approval_mode = mode;
    }
}

/// The thread's own folder, for one that belongs to no project. Never turn the
/// user's entire home into a writable project.
fn own_folder(state: &AppState, conversation_id: &str) -> Result<PathBuf, String> {
    let id = uuid::Uuid::parse_str(conversation_id).map_err(|_| "Select a project folder.")?;
    let path = state
        .data_dir
        .join("agent-workspaces")
        .join(id.to_string());
    std::fs::create_dir_all(&path).map_err(|e| format!("Could not create chat workspace: {e}"))?;
    Ok(path)
}

/// Start the agent a thread uses while its message is still being written, if it
/// is one that takes seconds. A new thread has a project but no ID yet.
pub async fn prepare_provider_turn(
    state: &AppState,
    conversation_id: Option<&str>,
    project_id: Option<&str>,
    chosen: &ConversationProviderOverride,
) -> Result<(), String> {
    // An organization's rules are checked with the message, so nothing starts before it.
    if crate::enterprise::current().is_some() {
        return Ok(());
    }
    if let Some(id) = conversation_id {
        if state.session_runs.is_active(id)? {
            return Ok(());
        }
    }
    let Some(agent) = thread_agent(state, conversation_id, project_id, chosen, false).await? else {
        return Ok(());
    };
    if agent.speaks_acp() {
        let invocation = agent.invocation(agent.session.as_deref())?;
        prepare_acp_session(
            &agent.instance,
            &invocation,
            agent.session.as_deref(),
            agent.tools,
        );
    }
    Ok(())
}

/// The commands and skills the agent of a thread offers. Without a project the
/// list holds what the agent has everywhere.
pub async fn list_agent_commands(
    state: &AppState,
    conversation_id: Option<&str>,
    project_id: Option<&str>,
    chosen: &ConversationProviderOverride,
) -> Result<Vec<AgentCommand>, String> {
    // Asking an agent starts it, which an organization's rules decide with the message.
    if crate::enterprise::current().is_some() {
        return Ok(Vec::new());
    }
    let Some(mut agent) = thread_agent(state, conversation_id, project_id, chosen, true).await?
    else {
        return Ok(Vec::new());
    };
    // ACP agents list the commands of a session, so it is the one the message will use.
    let session = agent.session.take().filter(|_| agent.speaks_acp());
    if agent.instance.driver == ProviderDriverKind::Claude {
        // Its answers are only structured in a mode that can ask.
        agent.instance.approval_mode = "default".into();
    }
    let invocation = agent.invocation(session.as_deref())?;
    let list = agent
        .driver
        .list_commands(&agent.instance, &invocation, session.as_deref(), agent.tools);
    let found = match list {
        Some(list) => list.await,
        None => Ok(Vec::new()),
    };
    found
}

/// The agent of a thread and where it works, before there is a message.
struct ThreadAgent {
    driver: &'static dyn ProviderDriver,
    instance: ProviderInstanceConfig,
    env: Vec<(String, String)>,
    cwd: PathBuf,
    session: Option<String>,
    /// Whether its turn will offer LM Code's own tools.
    tools: bool,
}

impl ThreadAgent {
    fn speaks_acp(&self) -> bool {
        self.instance.driver.speaks_acp()
    }

    fn invocation(&self, session: Option<&str>) -> Result<CliInvocation, String> {
        self.driver
            .build_cli_invocation(&self.instance, &self.env, "", &self.cwd, session)
    }
}

/// `anywhere` also serves a new thread without a project, whose own folder does
/// not exist yet.
async fn thread_agent(
    state: &AppState,
    conversation_id: Option<&str>,
    project_id: Option<&str>,
    chosen: &ConversationProviderOverride,
    anywhere: bool,
) -> Result<Option<ThreadAgent>, String> {
    let (config, session, folder) = {
        let store = state.database()?;
        let config = load_config(&store, Some(&state.vault))?;
        let folder = match (conversation_id, project_id) {
            (Some(id), _) => crate::workspace_ui::task_workspace(&store, id)?
                .unwrap_or(store.workspace_path()?),
            (None, Some(project)) => crate::workspace_ui::index(&store)?
                .projects
                .into_iter()
                .find(|entry| entry.id == project)
                .map(|entry| entry.path)
                .unwrap_or_default(),
            (None, None) => String::new(),
        };
        let project = match conversation_id {
            Some(id) => crate::workspace_ui::thread_project(&store, id, &folder)?,
            None => crate::workspace_ui::project_at_path(&store, &folder)?,
        };
        if !config.is_instance_enabled_for_project(
            &chosen.instance_id,
            project.as_ref().map(|p| p.id.as_str()),
        ) {
            return Ok(None);
        }
        let session = conversation_id
            .map(|id| load_external_session(&store, id, &chosen.instance_id))
            .transpose()?
            .flatten();
        (config, session, folder)
    };
    let cwd = match (folder.trim(), conversation_id) {
        ("", Some(id)) => own_folder(state, id)?,
        // The folder of a thread without a project is named after the thread.
        ("", None) if anywhere => {
            let shared = state.data_dir.join("agent-workspaces");
            std::fs::create_dir_all(&shared)
                .map_err(|e| format!("Could not create chat workspace: {e}"))?;
            shared
        }
        ("", None) => return Ok(None),
        (path, _) => PathBuf::from(path),
    };
    let Some(mut instance) = config.instance(&chosen.instance_id).cloned() else {
        return Ok(None);
    };
    let Some(driver) = registry().get(instance.driver).filter(|_| cwd.is_dir()) else {
        return Ok(None);
    };
    instance.enabled = true;
    apply_choice(&mut instance, chosen);
    let tools = agent_tools::offered(&*state.database()?, instance.driver);
    let env = {
        let (instance, vault) = (instance.clone(), state.vault.clone());
        tokio::task::spawn_blocking(move || resolve_instance_env(&instance, Some(&vault)))
            .await
            .map_err(|e| format!("Failed resolving provider environment: {e}"))?
    };
    Ok(Some(ThreadAgent {
        driver,
        instance,
        env,
        cwd,
        session,
        tools,
    }))
}

/// The user can see in the turn that earlier messages went to this agent.
fn record_handoff(
    store: &crate::store::Store,
    conversation_id: &str,
    run: &str,
    agent: &str,
    missed: &handoff::Handoff,
) -> Result<(), String> {
    store
        .append_session_event(&crate::sessions::SessionEvent {
            id: uuid::Uuid::new_v4().to_string(),
            conversation_id: conversation_id.to_string(),
            run_id: Some(run.to_string()),
            seq: 0,
            step_id: Some("turn_start".into()),
            tool_call_id: None,
            event_type: "context_handoff".into(),
            payload: json!({
                "agent":agent,"messages":missed.missed,"included":missed.included,
                "bytes":missed.text.len()
            }),
            ignorable: true,
            created_at: crate::store::now(),
        })
        .map(drop)
}

/// Execute a chat turn against the resolved provider instance (`instance_id`).
#[allow(clippy::too_many_arguments)]
pub async fn run_provider_turn(
    state: &AppState,
    instance_id: &str,
    conversation_id: &str,
    content: &str,
    pending: Option<&PendingTurn>,
    plan_mode: bool,
    channel: &Channel<ChatEvent>,
    cancellation: &mut tokio::sync::watch::Receiver<bool>,
) -> Result<ExternalTurnOutcome, String> {
    if *cancellation.borrow() {
        return Err("Message cancelled before generation; it was not saved.".into());
    }

    let started = Instant::now();
    let (config, conv_override, mut resume_session_id, workspace_path, inline_hint, tools, mut missed) = {
        let store = state.database()?;
        let config = load_config(&store, Some(&state.vault))?;
        let conv_override = conversation_override(&store, conversation_id)?;
        let session = load_external_session(&store, conversation_id, instance_id)?;
        let ws = crate::workspace_ui::task_workspace(&store, conversation_id)?
            .unwrap_or(store.workspace_path()?);
        let project = crate::workspace_ui::thread_project(&store, conversation_id, &ws)?;
        if !config
            .is_instance_enabled_for_project(instance_id, project.as_ref().map(|p| p.id.as_str()))
        {
            return Err(
                "This agent account is unavailable for this project. Select another account."
                    .into(),
            );
        }
        // Agents receive exactly what was typed. Workflow prompts, inlined files
        // and LM Code tool names belong to API models only.
        let hint = crate::knowledge::connected_agent_guidance(&store, conversation_id, content);
        let tools = config
            .instance(instance_id)
            .is_some_and(|instance| agent_tools::offered(&store, instance.driver));
        let missed = handoff::build(
            &store,
            conversation_id,
            instance_id,
            session.as_deref(),
            None,
            handoff::FULL,
            tools,
            content,
        )?;
        (config, conv_override, session, ws, hint, tools, missed)
    };
    // A command must stay first. What the agent missed then waits for the next message.
    let mut postponed = false;
    if missed.is_some() && handoff::is_command(content) {
        missed = None;
        postponed = true;
    }
    let mut prompt = with_handoff(content, inline_hint.as_deref(), missed.as_ref());

    let mut instance = config.instance(instance_id).cloned().ok_or_else(|| {
        format!("Provider instance '{instance_id}' is not configured. Open Settings → Connected agents.")
    })?;
    let driver = registry()
        .get(instance.driver)
        .ok_or_else(|| format!("Driver '{}' is not registered.", instance.driver.id()))?;

    // An explicit project override can enable an otherwise disabled account.
    instance.enabled = true;
    if let Some(ov) = conv_override.as_ref() {
        if ov.instance_id != instance.id {
            return Err("The selected agent changed while sending. Please retry.".into());
        }
        apply_choice(&mut instance, ov);
    }

    if plan_mode {
        instance.approval_mode = "plan".into();
    }
    let cwd = if !workspace_path.trim().is_empty() {
        PathBuf::from(&workspace_path)
    } else {
        own_folder(state, conversation_id)?
    };
    if !cwd.is_dir() {
        return Err(format!(
            "Workspace folder `{}` does not exist.",
            cwd.display()
        ));
    }

    let mut managed =
        crate::enterprise::agent::begin(state, &config, &mut instance, &prompt, &cwd).await?;
    let resolved_env = {
        let instance_clone = instance.clone();
        let vault = state.vault.clone();
        tokio::task::spawn_blocking(move || resolve_instance_env(&instance_clone, Some(&vault)))
            .await
            .map_err(|e| format!("Failed resolving provider environment: {e}"))?
    };
    super::drivers::codex::select_cli(&mut instance).await;
    let mut invocation = driver.build_cli_invocation(
        &instance,
        &resolved_env,
        &prompt,
        &cwd,
        resume_session_id.as_deref(),
    )?;
    let mut temp_files = vec![TempFiles(invocation.temp_files.clone())];

    let run_id = format!("run-{}", uuid::Uuid::new_v4());
    if let Some(managed) = &mut managed {
        managed.accept_corrections(&run_id);
    }
    let now = crate::store::now();
    let label = instance.effective_display_name().to_string();
    let model_label = if instance.model.trim().is_empty() {
        label.clone()
    } else {
        instance.model.trim().to_string()
    };

    let mut run = RunRecord {
        id: run_id.clone(),
        conversation_id: conversation_id.to_string(),
        status: RunState::Generating,
        model_provider: Some(instance.id.clone()),
        model_id: Some(model_label.clone()),
        checkpoint: None,
        error: None,
        created_at: now,
        updated_at: now,
    };

    let (assistant, start_seq) = {
        let store = state.database()?;
        let tx = rusqlite::Transaction::new_unchecked(
            &store.connection,
            rusqlite::TransactionBehavior::Immediate,
        )
        .map_err(|error| error.to_string())?;
        if conversation_override(&store, conversation_id)?.as_ref() != conv_override.as_ref() {
            return Err("The selected agent changed while sending. Please retry.".into());
        }
        if conv_override.is_none() {
            set_conversation_override(
                &store,
                conversation_id,
                Some(ConversationProviderOverride {
                    instance_id: instance.id.clone(),
                    model: None,
                    reasoning_effort: None,
                    approval_mode: None,
                }),
            )?;
        }
        let model_content = crate::attachments::model_content(content.trim())?;
        let assistant = if let Some(request) = pending {
            store.begin_pending_turn(conversation_id, content, &model_content, &request.id)?
        } else {
            store.begin_turn_with_model_content(conversation_id, content, &model_content)?
        };
        // Name the chat from the first request without a second provider call.
        if let Ok(Some(first)) = store.title_generation_prompt(conversation_id, "New conversation") {
            if let Some(title) = crate::conversation_title::normalize_title_prompt(&first)
                .and_then(|prompt| crate::conversation_title::clean_title(&prompt, crate::conversation_title::TITLE_LIMIT))
            {
                let _ = store.rename_conversation_if_title(conversation_id, "New conversation", &title);
            }
        }
        store.save_run(&run)?;
        let user_msg_id = store.turn_user_message_id(&assistant.id)?;
        let _ = store.append_session_event(&crate::sessions::SessionEvent {
            id: uuid::Uuid::new_v4().to_string(),
            conversation_id: conversation_id.to_string(),
            run_id: Some(run.id.clone()),
            seq: 0,
            step_id: Some("turn_start".into()),
            tool_call_id: None,
            event_type: "user_msg".into(),
            payload: json!({
                "role": "user",
                "content": content.trim(),
                "messageId": user_msg_id,
            }),
            ignorable: false,
            created_at: crate::store::now(),
        })?;
        let start_seq = store.append_session_event(&crate::sessions::SessionEvent {
            id: uuid::Uuid::new_v4().to_string(),
            conversation_id: conversation_id.to_string(),
            run_id: Some(run.id.clone()),
            seq: 0,
            step_id: Some("turn_start".into()),
            tool_call_id: None,
            event_type: "turn_start".into(),
            payload: json!({
                "runId": run.id,
                "messageId": assistant.id,
                "externalHarness": instance.id,
                "providerDriver": instance.driver.id(),
                "modelProvider": instance.id,
                "modelId": model_label,
                "reasoningEffort": instance.reasoning_effort,
                "resumedSessionId": resume_session_id,
            }),
            ignorable: false,
            created_at: crate::store::now(),
        })?;
        if let Some(missed) = &missed {
            record_handoff(&store, conversation_id, &run.id, &label, missed)?;
        }
        tx.commit().map_err(|error| error.to_string())?;
        (assistant, start_seq)
    };
    crate::sessions::notify_activity(conversation_id, start_seq);
    let mut turn_guard = ProviderTurnGuard::new(state, &run, &assistant.id);

    let activity_label = format!("Running {label}…");
    let mut seq: u32 = 1;
    let _ = channel.send(ChatEvent::new(
        &run,
        Some("external_harness"),
        seq,
        &format!("Starting {label}…"),
        &assistant.id,
        "",
        "",
        None,
        None,
    ));

    let eff_model = (!instance.model.trim().is_empty()).then_some(instance.model.trim());
    let eff_effort =
        (!instance.reasoning_effort.trim().is_empty()).then_some(instance.reasoning_effort.trim());

    let caller = Host::current().filter(|_| tools).map(|host| Caller {
        host,
        parent: crate::delegation::parent_for_agent(conversation_id, &run.id, &cwd, &instance),
    });
    // ACP agents get the tools with their session. Others get them at launch.
    let ticket = match (&caller, instance.driver) {
        (Some(_), ProviderDriverKind::Claude | ProviderDriverKind::Codex) => agent_tools::issue().await,
        _ => None,
    };
    let _seat = ticket
        .as_ref()
        .zip(caller.clone())
        .map(|(ticket, caller)| ticket.seat(caller));
    let equip = |invocation: &mut CliInvocation| {
        if let Some(ticket) = &ticket {
            invocation.env_vars.extend(ticket.environment());
            invocation.args.extend(match instance.driver {
                ProviderDriverKind::Claude => ticket.claude(),
                _ => ticket.codex(),
            });
        }
    };
    equip(&mut invocation);

    let mut restarted = false;
    let result = loop {
        macro_rules! context {
            () => {
                NativeTurnContext {
                    state,
                    instance: &instance,
                    invocation: &invocation,
                    cwd: &cwd,
                    conversation_id,
                    prompt: &prompt,
                    model: eff_model,
                    effort: eff_effort,
                    approval_mode: &instance.approval_mode,
                    resume_session_id: resume_session_id.as_deref(),
                    run: &run,
                    assistant_id: &assistant.id,
                    channel,
                    cancellation: &mut *cancellation,
                    seq: &mut seq,
                    caller: caller.clone(),
                }
            };
        }
        let native = match driver.run_native_turn(context!()) {
            Some(turn) => Some(turn.await),
            None => None,
        };
        let result = match native {
            Some(result) => result,
            None => execute_cli_attempt(driver, context!()).await,
        };

        // A session that expired or is full cannot take the message. A new one
        // can, because the thread goes with it. This happens once, and only
        // while the agent has not done anything.
        let failure = match &result {
            Err(message) => Some(message.as_str()),
            Ok(turn) if !turn.cancelled && turn.answer.trim().is_empty() => turn.error.as_deref(),
            Ok(_) => None,
        };
        let stale = failure.is_some_and(looks_like_stale_session_error);
        let full = failure.is_some_and(crate::chat::is_context_overflow_error);
        if restarted
            || !(stale || full)
            || resume_session_id.is_none()
            || postponed
            || handoff::is_command(content)
            || *cancellation.borrow()
            || has_steps(state, &run.id)
        {
            break result;
        }
        restarted = true;
        let fresh = {
            let store = state.database()?;
            let sent = store.turn_user_message_id(&assistant.id).ok();
            handoff::build(
                &store,
                conversation_id,
                &instance.id,
                None,
                sent.as_deref(),
                if full { handoff::TIGHT } else { handoff::FULL },
                tools,
                content,
            )
        };
        let fresh = match fresh {
            Ok(fresh) => fresh,
            Err(_) => break result,
        };
        let fresh_prompt = with_handoff(content, inline_hint.as_deref(), fresh.as_ref());
        // An organization's rules apply to everything that is sent.
        if crate::enterprise::agent::correction(&run.id, &fresh_prompt).await.is_err() {
            break result;
        }
        let Ok(mut next) = driver.build_cli_invocation(&instance, &resolved_env, &fresh_prompt, &cwd, None)
        else {
            break result;
        };
        equip(&mut next);
        temp_files.push(TempFiles(next.temp_files.clone()));
        if stale {
            if let Ok(store) = state.database() {
                let _ = save_external_session(&store, conversation_id, &instance.id, None);
            }
        }
        invocation = next;
        prompt = fresh_prompt;
        resume_session_id = None;
        let mut notice = ChatEvent::progress(
            &run.id,
            "external_harness",
            &assistant.id,
            &format!("Starting fresh {label} session…"),
            None,
        );
        notice.notice = Some(if full {
            format!("{label} ran out of context. It continues in a new session with a shorter history of this thread.")
        } else {
            format!("Previous {label} session expired; started a fresh session with this thread's history.")
        });
        let _ = channel.send(notice);
        if let (Some(fresh), Ok(store)) = (&fresh, state.database()) {
            let _ = record_handoff(&store, conversation_id, &run.id, &label, fresh);
        }
    };
    let attempt = match result {
        Ok(result) => result,
        Err(_) if *cancellation.borrow() => ProtocolTurnResult {
            usage: Vec::new(),
            answer: String::new(),
            reasoning: String::new(),
            session_id: resume_session_id.clone(),
            cancelled: true,
            error: None,
        },
        Err(message) => {
            turn_guard.disarm();
            crate::delegation::parent_ended(state, &run.id, false);
            finalize_external_failure(state, &mut run, &assistant.id, "", "", &message);
            return Err(message);
        }
    };
    // The session now knows the thread up to here. When it is unclear whether the
    // message arrived, the next turn repeats it instead of losing it.
    let arrived = (!attempt.cancelled && attempt.error.is_none())
        || !attempt.answer.trim().is_empty()
        || !attempt.reasoning.trim().is_empty()
        || has_steps(state, &run.id);
    if let Some(session) = attempt.session_id.as_deref().filter(|_| arrived && !postponed) {
        if let Ok(store) = state.database() {
            let _ = handoff::mark_seen(&store, conversation_id, &instance.id, session, &assistant.id);
        }
    }
    crate::delegation::parent_ended(state, &run.id, attempt.cancelled);

    if let Some(managed) = managed {
        let ok = !attempt.cancelled && attempt.error.is_none();
        managed.finish(&attempt.usage, ok);
    }
    let had_usage = !attempt.usage.is_empty();
    {
        let metrics = crate::inference::ResponseMetrics {
            model: model_label,
            total_ms: started.elapsed().as_secs_f64() * 1000.0,
            rounds: attempt
                .usage
                .into_iter()
                .map(|usage| crate::inference::InferenceRound {
                    usage,
                    complete: !attempt.cancelled && attempt.error.is_none(),
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        };
        crate::telemetry::answered(instance.driver.id(), !attempt.cancelled && attempt.error.is_none(), &metrics);
        let saved = if had_usage { state.database().and_then(|db| db.save_message_metrics(&assistant.id, &metrics)) } else { Ok(()) };
        if let Err(error) = saved {
            eprintln!("Failed saving external usage: {error}");
        }
    }

    if attempt.cancelled {
        turn_guard.disarm();
        run.status = RunState::Cancelled;
        run.updated_at = crate::store::now();
        run.error = Some("Cancelled by user.".into());
        if let Ok(store) = state.database() {
            let _ = store.update_message(
                &assistant.id,
                &attempt.answer,
                &attempt.reasoning,
                "interrupted",
            );
            let _ = store.save_run(&run);
            crate::chat::emit_session_event(
                &store,
                conversation_id,
                Some(&run.id),
                Some("turn_end"),
                None,
                "turn_end",
                json!({
                    "runId": run.id,
                    "messageId": assistant.id,
                    "status": "interrupted",
                    "externalHarness": instance.id,
                }),
                false,
            );
        }
        return Err("Generation cancelled.".into());
    }

    if let Some(err_message) = attempt.error {
        turn_guard.disarm();
        finalize_external_failure(
            state,
            &mut run,
            &assistant.id,
            &attempt.answer,
            &attempt.reasoning,
            &err_message,
        );
        return Err(err_message);
    }

    let mut answer = attempt.answer;
    if answer.trim().is_empty() {
        answer = format!("{label} completed without returning text output.");
        seq += 1;
        let _ = channel.send(ChatEvent::new(
            &run,
            Some("external_harness"),
            seq,
            &activity_label,
            &assistant.id,
            &answer,
            "",
            None,
            None,
        ));
    }

    turn_guard.disarm();
    run.status = RunState::Completed;
    run.updated_at = crate::store::now();
    if let Ok(store) = state.database() {
        let _ = store.update_message(&assistant.id, &answer, &attempt.reasoning, "complete");
        let _ = store.save_run(&run);
        crate::chat::emit_session_event(
            &store,
            conversation_id,
            Some(&run.id),
            Some("turn_end"),
            None,
            "turn_end",
            json!({
                "runId": run.id,
                "messageId": assistant.id,
                "status": "complete",
                "externalHarness": instance.id,
                "externalSessionId": attempt.session_id,
                "elapsedMs": started.elapsed().as_millis(),
            }),
            false,
        );
    }

    Ok(ExternalTurnOutcome {
        assistant_message_id: assistant.id,
        answer,
        session_id: attempt.session_id,
    })
}

fn push_bounded<'a>(buf: &mut String, addition: &'a str, max_bytes: usize) -> &'a str {
    let remaining = max_bytes.saturating_sub(buf.len());
    if remaining == 0 {
        return "";
    }
    let slice = if addition.len() <= remaining {
        addition
    } else {
        let mut end = remaining;
        while end > 0 && !addition.is_char_boundary(end) {
            end -= 1;
        }
        &addition[..end]
    };
    buf.push_str(slice);
    slice
}

struct ProviderTurnGuard<'a> {
    state: &'a AppState,
    run: RunRecord,
    assistant_id: String,
    armed: bool,
}

impl<'a> ProviderTurnGuard<'a> {
    fn new(state: &'a AppState, run: &RunRecord, assistant_id: &str) -> Self {
        Self {
            state,
            run: run.clone(),
            assistant_id: assistant_id.to_string(),
            armed: true,
        }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for ProviderTurnGuard<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        crate::delegation::parent_ended(self.state, &self.run.id, true);
        self.run.status = RunState::Cancelled;
        self.run.updated_at = crate::store::now();
        self.run.error = Some("Provider turn interrupted before settlement.".into());
        if let Ok(store) = self.state.database() {
            let _ = store.mark_message_interrupted(&self.assistant_id, self.run.error.as_deref());
            let _ = store.save_run(&self.run);
        }
    }
}

fn finalize_external_failure(
    state: &AppState,
    run: &mut RunRecord,
    assistant_id: &str,
    answer: &str,
    reasoning: &str,
    message: &str,
) {
    run.status = RunState::Failed;
    run.updated_at = crate::store::now();
    run.error = Some(message.to_string());
    if let Ok(store) = state.database() {
        let _ = store.finish_message(assistant_id, answer, reasoning, "error", Some(message));
        let _ = store.save_run(run);
        crate::chat::emit_session_event(
            &store,
            &run.conversation_id,
            Some(&run.id),
            Some("turn_end"),
            None,
            "turn_end",
            json!({
                "runId": run.id,
                "messageId": assistant_id,
                "status": "error",
                "error": message,
            }),
            false,
        );
    }
}
