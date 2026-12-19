//! Unified external provider turn runner.
//!
//! Executes a single chat turn against any configured provider instance via
//! `DriverRegistry`, preferring the driver's native persistent protocol (Codex
//! App Server / Antigravity ACP). A failed native request must never be
//! resubmitted through a noninteractive CLI with different permissions.

use crate::{
    agent_run::{RunRecord, RunState},
    chat::{ChatEvent, ToolStreamEvent},
    provider_hub::{
        config::{
            conversation_override, load_config, load_external_session, resolve_instance_env,
            save_external_session, set_conversation_override,
        },
        drivers::registry,
        registry::{NativeTurnContext, ProviderDriver},
        types::{
            CliInvocation, ConversationProviderOverride, ExternalEvent, ProviderInstanceConfig,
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
            || lower.contains("does not exist"))
}

struct SubprocessRunResult {
    usage: Vec<crate::inference::InferenceUsage>,
    answer: String,
    reasoning: String,
    session_id: Option<String>,
    cancelled: bool,
    error: Option<String>,
    exited_ok: bool,
}

#[allow(clippy::too_many_arguments)]
async fn execute_cli_attempt(
    state: &AppState,
    driver: &dyn ProviderDriver,
    instance: &ProviderInstanceConfig,
    conversation_id: &str,
    run: &RunRecord,
    assistant_id: &str,
    invocation: &CliInvocation,
    initial_session: Option<String>,
    channel: &Channel<ChatEvent>,
    cancellation: &mut tokio::sync::watch::Receiver<bool>,
    seq: &mut u32,
    started: Instant,
) -> Result<SubprocessRunResult, String> {
    if *cancellation.borrow() {
        return Ok(SubprocessRunResult {
            usage: Vec::new(),
            answer: String::new(),
            reasoning: String::new(),
            session_id: initial_session,
            cancelled: true,
            error: None,
            exited_ok: false,
        });
    }

    let label = instance.effective_display_name();
    let activity_label = format!("Running {label}…");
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
    let input = child.stdin().take().zip(invocation.stdin_prompt.as_deref());
    let mut input_pending = input.is_some();
    let write_prompt = async move {
        if let Some((mut stdin, prompt)) = input {
            stdin.write_all(prompt.as_bytes()).await?;
            stdin.shutdown().await?;
        }
        Ok::<_, std::io::Error>(())
    };
    let write_prompt = tokio::time::timeout(Duration::from_secs(60), write_prompt);
    tokio::pin!(write_prompt);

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
    let mut usage = Vec::new();
    let mut reported_steps = HashSet::new();
    let mut answer = String::new();
    let mut reasoning = String::new();
    let mut fallback_plain = String::new();
    let mut captured_session = initial_session;
    let mut last_error: Option<String> = None;
    let mut cancelled = false;
    let mut saw_text_deltas = false;
    let mut active_tools: HashSet<String> = HashSet::new();
    let mut last_checkpoint = Instant::now();
    let checkpoint_interval = Duration::from_millis(500);

    loop {
        if *cancellation.borrow() {
            cancelled = true;
            let _ = child.start_kill();
            break;
        }
        line_buf.clear();
        let mut bounded = (&mut reader).take(MAX_LINE_BYTES as u64 + 1);
        let read_result = tokio::select! {
            biased;
            _ = cancellation.changed() => {
                cancelled = true;
                let _ = child.start_kill();
                break;
            }
            result = &mut write_prompt, if input_pending => {
                input_pending = false;
                match result {
                    Ok(Ok(())) => continue,
                    // Some CLIs close stdin early and still return a valid result.
                    Ok(Err(error)) if error.kind() == std::io::ErrorKind::BrokenPipe => continue,
                    Ok(Err(error)) => last_error = Some(format!("Failed writing {label} input: {error}")),
                    Err(_) => last_error = Some(format!("{label} input timed out.")),
                }
                let _ = child.start_kill();
                break;
            }
            res = bounded.read_until(b'\n', &mut line_buf) => res,
        };
        match read_result {
            Ok(0) => break,
            Ok(_) => {
                if line_buf.len() > MAX_LINE_BYTES {
                    last_error = Some(format!("{label} output line exceeded 4 MiB."));
                    let _ = child.start_kill();
                    break;
                }
                let line = String::from_utf8_lossy(&line_buf);
                let parsed = driver.parse_stream_line(&line);
                if parsed.is_empty() {
                    let trimmed = line.trim();
                    if !trimmed.is_empty() && !trimmed.starts_with('{') {
                        if !fallback_plain.is_empty() {
                            fallback_plain.push('\n');
                        }
                        fallback_plain.push_str(trimmed);
                    }
                    continue;
                }
                for event in parsed {
                    match event {
                        ExternalEvent::SessionId(id) => {
                            captured_session = Some(id.clone());
                            if let Ok(store) = state.database() {
                                let _ = save_external_session(
                                    &store,
                                    conversation_id,
                                    &instance.id,
                                    Some(&id),
                                );
                            }
                        }
                        ExternalEvent::TextDelta(delta) => {
                            if delta.is_empty() {
                                continue;
                            }
                            saw_text_deltas = true;
                            answer.push_str(&delta);
                            *seq += 1;
                            let _ = channel.send(ChatEvent::new(
                                run,
                                Some("external_harness"),
                                *seq,
                                &activity_label,
                                assistant_id,
                                &delta,
                                "",
                                None,
                                None,
                            ));
                            if last_checkpoint.elapsed() >= checkpoint_interval {
                                if let Ok(store) = state.database() {
                                    let _ = store.update_message(
                                        assistant_id,
                                        &answer,
                                        &reasoning,
                                        "streaming",
                                    );
                                }
                                last_checkpoint = Instant::now();
                            }
                        }
                        ExternalEvent::TextSnapshot(snapshot_text) => {
                            if snapshot_text.is_empty() || saw_text_deltas {
                                continue;
                            }
                            let delta = if !answer.is_empty() {
                                format!("\n\n{snapshot_text}")
                            } else {
                                snapshot_text
                            };
                            answer.push_str(&delta);
                            *seq += 1;
                            let _ = channel.send(ChatEvent::new(
                                run,
                                Some("external_harness"),
                                *seq,
                                &activity_label,
                                assistant_id,
                                &delta,
                                "",
                                None,
                                None,
                            ));
                            if last_checkpoint.elapsed() >= checkpoint_interval {
                                if let Ok(store) = state.database() {
                                    let _ = store.update_message(
                                        assistant_id,
                                        &answer,
                                        &reasoning,
                                        "streaming",
                                    );
                                }
                                last_checkpoint = Instant::now();
                            }
                        }
                        ExternalEvent::TextFinal(final_text) => {
                            if answer.is_empty() && !final_text.is_empty() {
                                answer = final_text.clone();
                                *seq += 1;
                                let _ = channel.send(ChatEvent::new(
                                    run,
                                    Some("external_harness"),
                                    *seq,
                                    &activity_label,
                                    assistant_id,
                                    &final_text,
                                    "",
                                    None,
                                    None,
                                ));
                                if let Ok(store) = state.database() {
                                    let _ = store.update_message(
                                        assistant_id,
                                        &answer,
                                        &reasoning,
                                        "streaming",
                                    );
                                }
                                last_checkpoint = Instant::now();
                            }
                        }
                        ExternalEvent::ReasoningDelta(chunk) => {
                            if chunk.is_empty() {
                                continue;
                            }
                            if !reasoning.is_empty() && !reasoning.ends_with('\n') {
                                reasoning.push('\n');
                            }
                            reasoning.push_str(&chunk);
                            *seq += 1;
                            let _ = channel.send(ChatEvent::new(
                                run,
                                Some("external_harness"),
                                *seq,
                                &format!("{label} is thinking…"),
                                assistant_id,
                                "",
                                &chunk,
                                None,
                                None,
                            ));
                        }
                        ExternalEvent::ToolStarted {
                            call_id,
                            name,
                            command,
                            arguments,
                        } => {
                            active_tools.insert(call_id.clone());
                            *seq += 1;
                            let mut ev = ChatEvent::new(
                                run,
                                Some("external_tool"),
                                *seq,
                                &format!("{label}: {name}"),
                                assistant_id,
                                "",
                                "",
                                None,
                                None,
                            );
                            ev.state = Some("ExecutingTools".into());
                            ev.tool_stream = Some(ToolStreamEvent::Started {
                                tool_call_id: call_id,
                                tool_name: name,
                                command,
                                language: None,
                                cwd: Some(invocation.cwd.to_string_lossy().into_owned()),
                                arguments,
                            });
                            let _ = channel.send(ev);
                        }
                        ExternalEvent::ToolOutput {
                            call_id,
                            stream,
                            chunk,
                        } => {
                            *seq += 1;
                            let mut ev = ChatEvent::new(
                                run,
                                Some("external_tool"),
                                *seq,
                                &activity_label,
                                assistant_id,
                                "",
                                "",
                                None,
                                None,
                            );
                            ev.tool_stream = Some(ToolStreamEvent::OutputChunk {
                                tool_call_id: call_id,
                                stream,
                                chunk,
                            });
                            let _ = channel.send(ev);
                        }
                        ExternalEvent::ToolFinished {
                            call_id,
                            exit_code,
                            output,
                            error,
                        } => {
                            if !active_tools.contains(&call_id) {
                                active_tools.insert(call_id.clone());
                                *seq += 1;
                                let mut start_ev = ChatEvent::new(
                                    run,
                                    Some("external_tool"),
                                    *seq,
                                    &activity_label,
                                    assistant_id,
                                    "",
                                    "",
                                    None,
                                    None,
                                );
                                start_ev.tool_stream = Some(ToolStreamEvent::Started {
                                    tool_call_id: call_id.clone(),
                                    tool_name: "tool".into(),
                                    command: None,
                                    language: None,
                                    cwd: Some(invocation.cwd.to_string_lossy().into_owned()),
                                    arguments: json!({}),
                                });
                                let _ = channel.send(start_ev);
                            }
                            if let Some(text) = output.filter(|s| !s.is_empty()) {
                                *seq += 1;
                                let mut out_ev = ChatEvent::new(
                                    run,
                                    Some("external_tool"),
                                    *seq,
                                    &activity_label,
                                    assistant_id,
                                    "",
                                    "",
                                    None,
                                    None,
                                );
                                out_ev.tool_stream = Some(ToolStreamEvent::OutputChunk {
                                    tool_call_id: call_id.clone(),
                                    stream: "stdout".into(),
                                    chunk: text,
                                });
                                let _ = channel.send(out_ev);
                            }
                            *seq += 1;
                            let mut fin_ev = ChatEvent::new(
                                run,
                                Some("external_tool"),
                                *seq,
                                &activity_label,
                                assistant_id,
                                "",
                                "",
                                None,
                                None,
                            );
                            fin_ev.tool_stream = Some(ToolStreamEvent::Finished {
                                tool_call_id: call_id,
                                exit_code,
                                duration_ms: started.elapsed().as_millis(),
                                error,
                            });
                            let _ = channel.send(fin_ev);
                        }
                        ExternalEvent::StepUsage {
                            id,
                            usage: counters,
                        } => {
                            if id.is_none_or(|id| reported_steps.insert(id)) {
                                usage.push(counters);
                            }
                        }
                        ExternalEvent::Usage(raw) => {
                            let mut counters = crate::inference::InferenceUsage::default();
                            counters.observe(&json!({"usage": raw}));
                            if counters.reported() {
                                usage = vec![counters];
                            }
                        }
                        ExternalEvent::Done => {}
                        ExternalEvent::Error(msg) => {
                            last_error = Some(msg);
                        }
                    }
                }
            }
            Err(error) => {
                last_error = Some(format!("Failed reading {label} output: {error}"));
                break;
            }
        }
    }

    let exit_status = tokio::time::timeout(Duration::from_secs(5), child.wait())
        .await
        .ok()
        .and_then(Result::ok);
    if exit_status.is_none() {
        let _ = child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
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

    if answer.trim().is_empty() && !fallback_plain.trim().is_empty() {
        answer = fallback_plain;
        *seq += 1;
        let _ = channel.send(ChatEvent::new(
            run,
            Some("external_harness"),
            *seq,
            &activity_label,
            assistant_id,
            &answer,
            "",
            None,
            None,
        ));
    }

    let exited_ok = exit_status.is_some_and(|status| status.success());
    let err = if !exited_ok || last_error.is_some() {
        Some(last_error.unwrap_or_else(|| {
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
        }))
    } else {
        None
    };

    Ok(SubprocessRunResult {
        usage,
        answer,
        reasoning,
        session_id: captured_session,
        cancelled,
        error: err,
        exited_ok,
    })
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
    let (config, conv_override, resume_session_id, workspace_path, inline_hint) = {
        let store = state.database()?;
        let config = load_config(&store, Some(&state.vault))?;
        let conv_override = conversation_override(&store, conversation_id)?;
        let session = load_external_session(&store, conversation_id, instance_id)?;
        let ws = crate::workspace_ui::task_workspace(&store, conversation_id)?
            .unwrap_or(store.workspace_path()?);
        let project = crate::workspace_ui::project_at_path(&store, &ws)?;
        if !config
            .is_instance_enabled_for_project(instance_id, project.as_ref().map(|p| p.id.as_str()))
        {
            return Err(
                "This agent account is unavailable for this project. Select another account."
                    .into(),
            );
        }
        let capability_policy = crate::capabilities::ToolPolicy::resolve(&store);
        let mut hints = Vec::new();
        if let Some(workflow) = crate::knowledge::workflow_guidance(content) {
            hints.push(workflow);
        }
        if capability_policy.denial("workspace_files").is_none() {
            if let Some(mentions) = crate::knowledge::mentioned_files_guidance(&store, &ws, content)
            {
                hints.push(mentions);
            }
        }
        if let Some(visual) = crate::knowledge::inline_guidance(&store, conversation_id, content) {
            hints.push(visual);
        }
        let hint = (!hints.is_empty()).then(|| hints.join("\n\n"));
        (config, conv_override, session, ws, hint)
    };
    let prompt = crate::knowledge::provider_prompt(content, inline_hint.as_deref());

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
        if let Some(m) = ov.model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            instance.model = m.to_string();
        }
        // An explicit empty effort clears the previous model's preference.
        if let Some(eff) = ov.reasoning_effort.as_deref().map(str::trim) {
            instance.reasoning_effort = eff.to_string();
        }
        if let Some(mode) = ov
            .approval_mode
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            instance.approval_mode = mode.to_string();
        }
    }

    if plan_mode {
        instance.approval_mode = "plan".into();
    }
    let cwd = if !workspace_path.trim().is_empty() {
        PathBuf::from(&workspace_path)
    } else {
        // Never turn the user's entire home into a writable project.
        let id = uuid::Uuid::parse_str(conversation_id).map_err(|_| "Select a project folder.")?;
        let path = state.data_dir.join("agent-workspaces").join(id.to_string());
        std::fs::create_dir_all(&path)
            .map_err(|e| format!("Could not create chat workspace: {e}"))?;
        path
    };
    if !cwd.is_dir() {
        return Err(format!(
            "Workspace folder `{}` does not exist.",
            cwd.display()
        ));
    }

    let resolved_env = resolve_instance_env(&instance, Some(&state.vault));
    super::drivers::codex::select_cli(&mut instance).await;
    let invocation = driver.build_cli_invocation(
        &instance,
        &resolved_env,
        &prompt,
        &cwd,
        resume_session_id.as_deref(),
    )?;

    let run_id = format!("run-{}", uuid::Uuid::new_v4());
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
        tx.commit().map_err(|error| error.to_string())?;
        (assistant, start_seq)
    };
    crate::sessions::notify_activity(conversation_id, start_seq);

    let activity_label = format!("Running {label}…");
    let mut seq: u32 = 1;
    let _ = channel.send(ChatEvent::new(
        &run,
        Some("external_harness"),
        seq,
        &activity_label,
        &assistant.id,
        "",
        "",
        None,
        None,
    ));

    let eff_model = (!instance.model.trim().is_empty()).then_some(instance.model.trim());
    let eff_effort =
        (!instance.reasoning_effort.trim().is_empty()).then_some(instance.reasoning_effort.trim());

    let native_result = {
        let native_future = driver.run_native_turn(NativeTurnContext {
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
            cancellation,
            seq: &mut seq,
        });
        match native_future {
            Some(fut) => Some(fut.await),
            None => None,
        }
    };

    let legacy_cli = native_result.is_none();
    let mut attempt = match native_result {
        Some(Ok(res)) => SubprocessRunResult {
            usage: res.usage,
            answer: res.answer,
            reasoning: res.reasoning,
            session_id: res.session_id,
            cancelled: res.cancelled,
            exited_ok: res.error.is_none(),
            error: res.error,
        },
        Some(Err(_)) if *cancellation.borrow() => SubprocessRunResult {
            usage: Vec::new(),
            answer: String::new(),
            reasoning: String::new(),
            session_id: resume_session_id.clone(),
            cancelled: true,
            exited_ok: false,
            error: None,
        },
        Some(Err(err)) => {
            finalize_external_failure(state, &mut run, &assistant.id, "", "", &err);
            return Err(err);
        }
        _ => match execute_cli_attempt(
            state,
            driver,
            &instance,
            conversation_id,
            &run,
            &assistant.id,
            &invocation,
            resume_session_id.clone(),
            channel,
            cancellation,
            &mut seq,
            started,
        )
        .await
        {
            Ok(res) => res,
            Err(message) => {
                finalize_external_failure(state, &mut run, &assistant.id, "", "", &message);
                return Err(message);
            }
        },
    };

    // Automatic stale-session recovery: clear expired external session ID and retry once fresh.
    if legacy_cli
        && !attempt.cancelled
        && attempt.answer.trim().is_empty()
        && resume_session_id.is_some()
        && attempt
            .error
            .as_deref()
            .is_some_and(looks_like_stale_session_error)
    {
        if let Ok(store) = state.database() {
            let _ = save_external_session(&store, conversation_id, &instance.id, None);
        }
        if let Ok(fresh_invocation) =
            driver.build_cli_invocation(&instance, &resolved_env, &prompt, &cwd, None)
        {
            let mut notice = ChatEvent::progress(
                &run.id,
                "external_harness",
                &assistant.id,
                &format!("Starting fresh {label} session…"),
                None,
            );
            notice.notice = Some(format!(
                "Previous {label} session expired; started a fresh session."
            ));
            let _ = channel.send(notice);
            if let Ok(retry_res) = execute_cli_attempt(
                state,
                driver,
                &instance,
                conversation_id,
                &run,
                &assistant.id,
                &fresh_invocation,
                None,
                channel,
                cancellation,
                &mut seq,
                started,
            )
            .await
            {
                attempt = retry_res;
            }
        }
    }

    if !attempt.usage.is_empty() {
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
        if let Err(error) = state
            .database()
            .and_then(|db| db.save_message_metrics(&assistant.id, &metrics))
        {
            eprintln!("Failed saving external usage: {error}");
        }
    }

    if attempt.cancelled {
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

    if !attempt.exited_ok || attempt.error.is_some() {
        let err_message = attempt.error.unwrap_or_else(|| format!("{label} failed."));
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
