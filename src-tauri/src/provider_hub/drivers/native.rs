//! Stdio transport, approvals and transcript shared by the two interactive agents.
//! The child owns execution. LM Code never dispatches a reported tool a second time.
use crate::{
    chat::{emit_session_event, ChatEvent, ToolStreamEvent},
    provider_hub::{
        config::save_external_session,
        process::{read_json_line, wrap_stdio_command, write_json_line},
        registry::{NativeTurnContext, ProtocolTurnResult},
        types::{ProviderDriverKind, ProviderModelInfo},
    },
};
use process_wrap::tokio::ChildWrapper;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, BufReader},
    process::{ChildStdin, ChildStdout, Command},
    task::JoinHandle,
};

/// A stored model is a preference, never evidence of access for this account.
/// Callers only check an explicit selection. An omitted model stays with the agent.
pub(super) fn require_model(
    model: &str,
    models: &[ProviderModelInfo],
    hidden: &[String],
) -> Result<(), String> {
    if !hidden.iter().any(|id| id.trim() == model)
        && models
            .iter()
            .any(|entry| !entry.hidden && entry.id == model)
    {
        return Ok(());
    }
    Err(
        "The selected model is unavailable for this account. Refresh models and choose another."
            .into(),
    )
}

const MAX_STDERR_TAIL_BYTES: usize = 64 * 1024;

pub(crate) struct Rpc {
    child: Box<dyn ChildWrapper>,
    stdin: Option<ChildStdin>,
    reader: BufReader<ChildStdout>,
    stderr_task: Option<JoinHandle<String>>,
    buf: Vec<u8>,
    id: u64,
    cancel: Option<tokio::sync::watch::Receiver<bool>>,
    /// The last command list an ACP agent announced, which can come before the
    /// answer to the request that opened its session.
    pub announced: Option<Value>,
}

impl Rpc {
    pub fn launch(ctx: &NativeTurnContext<'_>) -> Result<Self, String> {
        let mut rpc = Self::from_invocation(ctx.invocation, ctx.instance.effective_display_name())?;
        rpc.cancel = Some(ctx.cancellation.clone());
        Ok(rpc)
    }

    pub fn from_invocation(
        invocation: &crate::provider_hub::types::CliInvocation,
        label: &str,
    ) -> Result<Self, String> {
        let mut cmd = Command::new(&invocation.executable);
        cmd.current_dir(&invocation.cwd).args(&invocation.args);
        for key in &invocation.env_removals {
            cmd.env_remove(key);
        }
        if let Some(path) = crate::provider_hub::process::path_with(&invocation.executable) {
            cmd.env("PATH", path);
        }
        cmd.envs(invocation.env_vars.iter().map(|(k, v)| (k, v)));
        Self::spawn(cmd, label)
    }

    /// Requests stop waiting as soon as this turns true.
    pub fn cancelled_by(&mut self, cancel: Option<tokio::sync::watch::Receiver<bool>>) {
        self.cancel = cancel;
    }

    pub fn spawn(cmd: Command, label: &str) -> Result<Self, String> {
        Self::spawn_inner(cmd, label, false)
    }

    pub fn spawn_with_stderr(cmd: Command, label: &str) -> Result<Self, String> {
        Self::spawn_inner(cmd, label, true)
    }

    fn spawn_inner(cmd: Command, label: &str, capture_stderr: bool) -> Result<Self, String> {
        let mut child = wrap_stdio_command(cmd, capture_stderr)
            .spawn()
            .map_err(|e| format!("Could not start {label}: {e}"))?;
        let stdin = child.stdin().take().ok_or("Agent stdin unavailable")?;
        let reader = BufReader::new(child.stdout().take().ok_or("Agent stdout unavailable")?);
        let stderr_task = if capture_stderr {
            child.stderr().take().map(|mut pipe| {
                tokio::spawn(async move {
                    let mut tail = Vec::new();
                    let mut chunk = [0u8; 4096];
                    loop {
                        match pipe.read(&mut chunk).await {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                if n >= MAX_STDERR_TAIL_BYTES {
                                    tail.clear();
                                    tail.extend_from_slice(&chunk[n - MAX_STDERR_TAIL_BYTES..n]);
                                } else {
                                    let overflow =
                                        (tail.len() + n).saturating_sub(MAX_STDERR_TAIL_BYTES);
                                    if overflow > 0 {
                                        tail.drain(..overflow);
                                    }
                                    tail.extend_from_slice(&chunk[..n]);
                                }
                            }
                        }
                    }
                    String::from_utf8_lossy(&tail).into_owned()
                })
            })
        } else {
            None
        };
        Ok(Self {
            child,
            stdin: Some(stdin),
            reader,
            stderr_task,
            buf: vec![],
            id: 0,
            cancel: None,
            announced: None,
        })
    }

    pub async fn take_stderr(&mut self) -> String {
        let Some(handle) = self.stderr_task.take() else {
            return String::new();
        };
        let abort = handle.abort_handle();
        match tokio::time::timeout(Duration::from_millis(500), handle).await {
            Ok(Ok(text)) => text,
            _ => {
                abort.abort();
                String::new()
            }
        }
    }

    pub async fn send(&mut self, msg: Value) -> Result<(), String> {
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| "Agent stdin closed.".to_owned())?;
        write_json_line(stdin, &msg).await
    }

    pub async fn request(&mut self, method: &str, params: Value) -> Result<u64, String> {
        self.id += 1;
        self.send(json!({"jsonrpc":"2.0","id":self.id,"method":method,"params":params}))
            .await?;
        Ok(self.id)
    }

    pub async fn next(&mut self) -> Result<Value, String> {
        let message = read_json_line(&mut self.reader, &mut self.buf)
            .await?
            .ok_or_else(|| "Agent disconnected before completing the request.".to_owned())?;
        let update = &message["params"]["update"];
        if update["sessionUpdate"] == "available_commands_update" {
            self.announced = Some(update.clone());
        }
        Ok(message)
    }

    // Server-initiated requests have their own ID namespace. Never let one
    // impersonate an outstanding client response or hang setup indefinitely.
    pub async fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.call_within(method, params, Duration::from_secs(45)).await
    }

    /// For requests that wait for a download or for the user.
    pub async fn call_within(&mut self, method: &str, params: Value, limit: Duration) -> Result<Value, String> {
        let mut cancel = self.cancel.clone();
        let id = self.request(method, params).await?;
        tokio::time::timeout(limit, async {
            loop {
                let mut msg = if let Some(rx) = cancel.as_mut() {
                    if *rx.borrow() {
                        return Err("Generation cancelled.".into());
                    }
                    tokio::select! {
                        biased;
                        _=rx.changed()=>return Err("Generation cancelled.".into()),
                        result=self.next()=>result?,
                    }
                } else {
                    self.next().await?
                };
                if msg.get("method").is_some() {
                    if let Some(request) = msg.get("id") {
                        self.unsupported(request).await?;
                    }
                } else if msg["id"] == id {
                    if let Some(error) = msg.get("error") {
                        return Err(format!(
                            "{method}: {}",
                            error["message"]
                                .as_str()
                                .unwrap_or("Agent rejected request.")
                        ));
                    }
                    return Ok(msg["result"].take());
                }
            }
        })
        .await
        .map_err(|_| format!("Agent timed out during {method}."))?
    }

    pub async fn unsupported(&mut self, id: &Value) -> Result<(), String> {
        self.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported agent request"}})).await
    }

    pub async fn stop(&mut self) {
        // Close stdin first so ACP/RPC servers can flush pending token writes and exit cleanly.
        self.stdin.take();
        if matches!(self.child.try_wait(), Ok(Some(_))) {
            return;
        }
        if tokio::time::timeout(Duration::from_secs(2), self.child.wait())
            .await
            .is_ok()
        {
            return;
        }
        #[cfg(unix)]
        if let Some(pid) = self
            .child
            .id()
            .filter(|&id| id > 0 && id <= i32::MAX as u32)
        {
            if let Some(pgid) = rustix::process::Pid::from_raw(pid as i32) {
                let _ = rustix::process::kill_process_group(pgid, rustix::process::Signal::TERM);
            }
            if tokio::time::timeout(Duration::from_secs(2), self.child.wait())
                .await
                .is_ok()
            {
                return;
            }
        }
        let _ = self.child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(2), self.child.wait()).await;
    }
}

/// Resolves when `Turn::flush_deadline` is reached, and never without one.
pub(in crate::provider_hub) async fn flush_due(deadline: Option<tokio::time::Instant>) {
    match deadline {
        Some(deadline) => tokio::time::sleep_until(deadline).await,
        None => std::future::pending().await,
    }
}

struct Tool {
    name: String,
    started: Instant,
    output: String,
    changes: Value,
}

const STEP: &str = "external_tool";
const MAX_OUTPUT: usize = 128 * 1024;
const IPC_COALESCE_INTERVAL: Duration = Duration::from_millis(34);
const DB_CHECKPOINT_INTERVAL: Duration = Duration::from_millis(2000);

pub(in crate::provider_hub) struct Turn<'a> {
    pub ctx: NativeTurnContext<'a>,
    pub result: ProtocolTurnResult,
    tools: HashMap<String, Tool>,
    last_save: Instant,
    last_ipc_flush: Option<Instant>,
    pending_answer: String,
    pending_reasoning: String,
    denied: HashSet<String>,
    answer_offset: usize,
    thought_offset: usize,
}

impl<'a> Turn<'a> {
    pub fn new(ctx: NativeTurnContext<'a>, session_id: String) -> Result<Self, String> {
        let mut turn = Self::open(ctx, None);
        turn.set_session(session_id)?;
        Ok(turn)
    }

    /// JSONL agents only name their session once the stream has started.
    pub fn open(ctx: NativeTurnContext<'a>, session_id: Option<String>) -> Self {
        Self {
            ctx,
            result: ProtocolTurnResult {
                usage: Vec::new(),
                answer: String::new(),
                reasoning: String::new(),
                session_id,
                cancelled: false,
                error: None,
            },
            tools: HashMap::new(),
            last_save: Instant::now(),
            last_ipc_flush: None,
            pending_answer: String::new(),
            pending_reasoning: String::new(),
            denied: HashSet::new(),
            answer_offset: 0,
            thought_offset: 0,
        }
    }

    pub fn set_session(&mut self, session_id: String) -> Result<(), String> {
        if self.result.session_id.as_deref() == Some(&session_id) {
            return Ok(());
        }
        if session_id.is_empty()
            || session_id.len() > 256
            || session_id.chars().any(char::is_control)
        {
            return Err("Invalid agent session ID.".into());
        }
        save_external_session(
            &*self.ctx.state.database()?,
            self.ctx.conversation_id,
            &self.ctx.instance.id,
            Some(&session_id),
        )?;
        self.result.session_id = Some(session_id);
        Ok(())
    }

    pub fn is_active(&self, id: &str) -> bool {
        self.tools.contains_key(id)
    }

    /// Show the agent's question and wait for the user's choice.
    pub async fn ask(
        &mut self,
        question: &str,
        options: &[&str],
    ) -> Result<Option<String>, String> {
        self.flush_deltas();
        let ctx = &mut self.ctx;
        let (id, decision) = ctx.state.ask_user.request_choice()?;
        let _guard = ctx.state.ask_user.guard(&id);
        let prompt = json!({"kind":"ask_user","id":id,"connector":ctx.instance.effective_display_name(),"name":"ask_user","arguments":{"question":question,"options":options}});
        ctx.channel
            .send(ChatEvent::progress(
                &ctx.run.id,
                STEP,
                ctx.assistant_id,
                "Awaiting answer",
                Some(prompt),
            ))
            .map_err(|e| e.to_string())?;
        let answer = tokio::select! {
            _ = ctx.cancellation.changed() => None,
            result = tokio::time::timeout(crate::approval::CHOICE_WAIT, decision) => result.ok().and_then(Result::ok).flatten(),
        };
        let _ = ctx.channel.send(ChatEvent::progress(
            &ctx.run.id,
            STEP,
            ctx.assistant_id,
            "Question closed",
            Some(json!({"id":id,"closed":true})),
        ));
        Ok(answer)
    }

    fn event(&mut self, step: &str, activity: &str) -> ChatEvent {
        *self.ctx.seq += 1;
        ChatEvent::new(
            self.ctx.run,
            Some(step),
            *self.ctx.seq,
            activity,
            self.ctx.assistant_id,
            "",
            "",
            None,
            None,
        )
    }

    /// The user corrected this turn, and the agent has it.
    pub fn steered(&self, text: &str) {
        if let Ok(store) = self.ctx.state.database() {
            emit_session_event(
                &store,
                self.ctx.conversation_id,
                Some(&self.ctx.run.id),
                Some("external_harness"),
                None,
                "turn_steered",
                json!({"content":text}),
                false,
            );
        }
    }

    /// The prompt is with the agent. Until now the turn was only starting it.
    pub fn working(&mut self) {
        let label = self.ctx.instance.effective_display_name();
        let event = self.event("external_harness", &format!("Running {label}…"));
        let _ = self.ctx.channel.send(event);
    }

    /// When text held back to be sent together is due. Agents stream in bursts,
    /// so the end of one must not wait for the start of the next.
    pub fn flush_deadline(&self) -> Option<tokio::time::Instant> {
        if self.pending_answer.is_empty() && self.pending_reasoning.is_empty() {
            return None;
        }
        self.last_ipc_flush
            .map(|last| tokio::time::Instant::from_std(last + IPC_COALESCE_INTERVAL))
    }

    pub fn flush_deltas(&mut self) {
        if self.pending_answer.is_empty() && self.pending_reasoning.is_empty() {
            return;
        }
        let label = self.ctx.instance.effective_display_name();
        let mut event = self.event("external_harness", &format!("Running {label}…"));
        event.content = std::mem::take(&mut self.pending_answer);
        event.reasoning = std::mem::take(&mut self.pending_reasoning);
        let _ = self.ctx.channel.send(event);
        self.last_ipc_flush = Some(Instant::now());
    }

    pub fn delta(&mut self, text: &str, thought: bool) {
        if text.is_empty() {
            return;
        }
        if thought {
            self.result.reasoning.push_str(text);
            self.pending_reasoning.push_str(text);
        } else {
            self.result.answer.push_str(text);
            self.pending_answer.push_str(text);
        }
        let should_flush = match self.last_ipc_flush {
            None => true,
            Some(last) => last.elapsed() >= IPC_COALESCE_INTERVAL,
        };
        if should_flush {
            self.flush_deltas();
        }
        if self.last_save.elapsed() >= DB_CHECKPOINT_INTERVAL {
            if let Ok(store) = self.ctx.state.database() {
                let _ = store.update_message(
                    self.ctx.assistant_id,
                    &self.result.answer,
                    &self.result.reasoning,
                    "streaming",
                );
            }
            self.last_save = Instant::now();
        }
    }

    fn tool(&mut self, activity: &str, tool: ToolStreamEvent) {
        let mut event = self.event(STEP, activity);
        event.state = Some("executing_tools".into());
        event.tool_stream = Some(tool);
        let _ = self.ctx.channel.send(event);
    }

    fn record(&self, id: &str, kind: &str, payload: Value) {
        if let Ok(store) = self.ctx.state.database() {
            emit_session_event(
                &store,
                self.ctx.conversation_id,
                Some(&self.ctx.run.id),
                Some(STEP),
                Some(id),
                kind,
                payload,
                false,
            );
        }
    }

    pub fn start(&mut self, id: &str, name: &str, command: Option<String>, arguments: Value) {
        self.flush_deltas();
        if self.tools.contains_key(id) {
            return;
        }
        // Commentary is also in the assistant message. Store exact slices so the
        // timeline can interleave it with tools without repeating it.
        if let Ok(store) = self.ctx.state.database() {
            for (kind, slice) in [
                ("reasoning", &self.result.reasoning[self.thought_offset..]),
                ("model_response", &self.result.answer[self.answer_offset..]),
            ] {
                if !slice.is_empty() {
                    let payload = if kind == "reasoning" {
                        json!({"text":slice})
                    } else {
                        json!({"content":slice,"final":false})
                    };
                    emit_session_event(
                        &store,
                        self.ctx.conversation_id,
                        Some(&self.ctx.run.id),
                        Some(STEP),
                        None,
                        kind,
                        payload,
                        false,
                    );
                }
            }
            self.answer_offset = self.result.answer.len();
            self.thought_offset = self.result.reasoning.len();
        }
        self.tools.insert(
            id.into(),
            Tool {
                name: name.into(),
                started: Instant::now(),
                output: String::new(),
                changes: arguments["changes"].clone(),
            },
        );
        self.record(id,"tool_call",json!({"callId":id,"connector":self.ctx.instance.effective_display_name(),"name":name,"arguments":arguments}));
        self.tool(
            name,
            ToolStreamEvent::Started {
                tool_call_id: id.into(),
                tool_name: name.into(),
                command,
                language: None,
                cwd: Some(
                    arguments["cwd"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| self.ctx.cwd.to_string_lossy().into_owned()),
                ),
                arguments,
            },
        );
    }

    pub fn changes(&mut self, id: &str, changes: Value) {
        if let Some(tool) = self.tools.get_mut(id) {
            tool.changes = changes;
        }
    }

    pub fn output(&mut self, id: &str, text: &str, snapshot: bool) {
        let Some(tool) = self.tools.get_mut(id) else {
            return;
        };
        let delta = if snapshot {
            text.strip_prefix(&tool.output).unwrap_or(text)
        } else {
            text
        };
        if delta.is_empty() || tool.output.len() >= MAX_OUTPUT {
            return;
        }
        let mut end = delta.len().min(MAX_OUTPUT - tool.output.len());
        while !delta.is_char_boundary(end) {
            end -= 1;
        }
        let mut chunk = delta[..end].to_owned();
        if end < delta.len() {
            chunk.push_str("\n… output truncated …");
        }
        tool.output.push_str(&chunk);
        self.tool(
            "Running tool…",
            ToolStreamEvent::OutputChunk {
                tool_call_id: id.into(),
                stream: "stdout".into(),
                chunk,
            },
        );
    }

    pub fn finish(
        &mut self,
        id: &str,
        exit_code: Option<i32>,
        error: Option<String>,
        mut result: Value,
    ) {
        let Some(tool) = self.tools.remove(id) else {
            return;
        };
        let duration_ms = result["durationMs"]
            .as_u64()
            .map(u128::from)
            .unwrap_or_else(|| tool.started.elapsed().as_millis());
        result["stdout"] = json!(tool.output);
        result["exitCode"] = json!(exit_code);
        result["durationMs"] = json!(duration_ms);
        if let Some(detail) = &error {
            result["error"] = json!(detail);
        }
        if error.is_some() || exit_code.is_some_and(|code| code != 0) {
            result["isError"] = json!(true);
        }
        let denied = self.denied.remove(id);
        let failed = error.is_some() || exit_code.is_some_and(|code| code != 0);
        if !denied && !failed && !tool.changes.is_null() && result["changes"].is_null() {
            result["changes"] = tool.changes;
        }
        let decision = if denied { "denied" } else { "approved" };
        let (mut bounded, artifact) = crate::artifacts::bound_tool_result(
            result,
            &tool.name,
            self.ctx.conversation_id,
            Some(&self.ctx.run.id),
            64 * 1024,
        );
        if let Some(artifact) = artifact {
            if let Ok(store) = self.ctx.state.database() {
                let _ = store.save_artifact(&artifact);
            }
            // A generic artifact excerpt can omit command-specific fields.
            bounded["exitCode"] = json!(exit_code);
            bounded["durationMs"] = json!(duration_ms);
        }
        self.record(
            id,
            "tool_result",
            json!({"callId":id,"name":tool.name,"decision":decision,"result":bounded}),
        );
        self.tool(
            &tool.name,
            ToolStreamEvent::Finished {
                tool_call_id: id.into(),
                exit_code,
                duration_ms,
                error,
            },
        );
    }

    pub fn deny(&mut self, id: &str, name: &str, arguments: &Value) {
        self.start(
            id,
            name,
            arguments["command"].as_str().map(str::to_owned),
            arguments.clone(),
        );
        self.denied.insert(id.into());
    }

    pub fn complete(mut self) -> ProtocolTurnResult {
        self.flush_deltas();
        for id in self.denied.clone() {
            self.finish(&id, None, Some("Permission denied.".into()), json!({}));
        }
        // Close any remaining active tools so the UI never leaves spinners stuck
        // if a turn exits early, cancels, or hits an RPC error.
        let remaining: Vec<String> = self.tools.keys().cloned().collect();
        let reason = if self.result.cancelled {
            "Turn cancelled."
        } else {
            self.result
                .error
                .as_deref()
                .unwrap_or("Turn ended before tool finished.")
        }
        .to_string();
        for id in remaining {
            self.finish(&id, None, Some(reason.clone()), json!({}));
        }
        self.result
    }

    /// What the person's permission rules say about a request. Rules that cannot
    /// be read answer nothing, so the person is asked.
    pub fn ruled(&self, id: &str, name: &str, arguments: &Value) -> Option<crate::permission_rules::Decision> {
        use crate::permission_rules::{decide_for_connected_agent, load_checked, Decision};
        let rules = self.ctx.state.database().ok().and_then(|store| load_checked(&store).ok())?;
        let mut arguments = arguments.clone();
        if let Some(tool) = self.tools.get(id).filter(|tool| !tool.changes.is_null()) {
            arguments["changes"] = tool.changes.clone();
        }
        // An organization may want to see what a rule here would wave through.
        decide_for_connected_agent(&rules, name, &arguments, std::path::Path::new(self.ctx.cwd))
            .filter(|decision| !matches!(decision, Decision::Allow(_)) || crate::enterprise::current().is_none())
    }

    pub async fn approve(
        &mut self,
        id: &str,
        name: &str,
        arguments: &Value,
    ) -> Result<bool, String> {
        self.flush_deltas();
        if matches!(self.ctx.approval_mode, "plan" | "read-only") || *self.ctx.cancellation.borrow()
        {
            self.deny(id, name, arguments);
            return Ok(false);
        }
        match self.ruled(id, name, arguments) {
            Some(crate::permission_rules::Decision::Allow(_)) => return Ok(true),
            Some(crate::permission_rules::Decision::Deny(_)) => {
                self.deny(id, name, arguments);
                return Ok(false);
            }
            _ => {}
        }
        let (key, decision) = self.ctx.state.approvals.request()?;
        let _guard = self.ctx.state.approvals.guard(&key);
        let mut item = crate::turn_items::ApprovalItem::new(
            self.ctx.state,
            self.ctx.channel,
            self.ctx.conversation_id,
            &self.ctx.run.id,
            STEP,
            self.ctx.assistant_id,
            0,
            id,
            name,
        );
        let mut event = self.event(STEP, &format!("Awaiting approval: {name}"));
        event.state = Some("awaiting_approval".into());
        let mut arguments = arguments.clone();
        if let Some(tool) = self.tools.get(id) {
            if !tool.changes.is_null() {
                arguments["changes"] = tool.changes.clone();
            }
        }
        event.approval = Some(
            json!({"id":key,"connector":self.ctx.instance.effective_display_name(),"name":name,"arguments":arguments,"purpose":arguments.get("reason")}),
        );
        self.ctx.channel.send(event).map_err(|e| e.to_string())?;
        let allowed = tokio::select! {
            biased;
            _ = self.ctx.cancellation.changed()=>false,
            response=tokio::time::timeout(crate::approval::CHOICE_WAIT,decision)=>matches!(response,Ok(Ok(true))),
        };
        item.finish(if allowed { "approved" } else { "denied" });
        let mut close = self.event(STEP, "Approval decision recorded");
        close.approval = Some(json!({"id":key,"closed":true}));
        let _ = self.ctx.channel.send(close);
        if !allowed {
            self.deny(id, name, &arguments);
        }
        Ok(allowed)
    }
}

/// The first useful line of a failed tool's output. Agents often report only a
/// status and leave the actual reason in the output.
pub(super) fn failure_reason(output: &str, status: &str) -> String {
    output
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(300).collect())
        .unwrap_or_else(|| format!("Tool {status}."))
}

/// Convert the validated attachment envelope, never forwarding a serialized
/// blob as instructions or interpreting a remote URL as an image.
pub(super) fn input(ctx: &NativeTurnContext<'_>) -> Result<Value, String> {
    let codex = ctx.instance.driver == ProviderDriverKind::Codex;
    let text = |s: &str| {
        if codex {
            json!({"type":"text","text":s,"text_elements":[]})
        } else {
            json!({"type":"text","text":s})
        }
    };
    let content = crate::attachments::model_content(ctx.prompt)?;
    let Some(parts) = content.as_array() else {
        return Ok(json!([text(ctx.prompt)]));
    };
    let mut result = Vec::new();
    for part in parts {
        if let Some(s) = part["text"].as_str() {
            result.push(text(s));
        } else if let Some(url) = part["image_url"]["url"].as_str() {
            if codex {
                result.push(json!({"type":"image","url":url}));
            } else {
                let (mime, data) = url
                    .trim_start_matches("data:")
                    .split_once(";base64,")
                    .ok_or("Invalid image.")?;
                result.push(json!({"type":"image","data":data,"mimeType":mime}));
            }
        } else {
            return Err("Connected agents support text and image attachments only.".into());
        }
    }
    Ok(Value::Array(result))
}

#[cfg(all(test, unix))]
#[tokio::test]
async fn stale_account_models_never_receive_the_prompt() {
    use crate::provider_hub::{
        config::save_config,
        runner::run_provider_turn,
        types::{ProviderHubConfig, ProviderInstanceConfig},
    };
    use std::{fs, os::unix::fs::PermissionsExt};
    let temp = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(temp.path());
    let cli = temp.path().join("agent");
    fs::write(&cli,r#"#!/bin/sh
while IFS= read -r line; do
  echo "$line" >> log
  case "$line" in
    *'"method":"initialize"'*) echo '{"id":1,"result":{}}';;
    *'"method":"initialized"'*) ;;
    *'"method":"account/read"'*) echo '{"id":2,"result":{"account":{"type":"chatgpt"}}}';;
    *'"method":"model/list"'*) echo '{"id":3,"result":{"data":[{"id":"stale","hidden":true}]}}';;
    *'"method":"session/new"'*) echo '{"id":2,"result":{"sessionId":"s","models":{"availableModels":[{"modelId":"other"}]}}}';;
    *) exit 1;;
  esac
done
"#).unwrap();
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
    for driver in [ProviderDriverKind::Codex, ProviderDriverKind::Antigravity] {
        let chat = {
            let store = state.database().unwrap();
            store
                .save_workspace_path(temp.path().to_str().unwrap())
                .unwrap();
            let mut instance = ProviderInstanceConfig::default_for(driver, true);
            instance.model = "stale".into();
            instance.binary_path = cli.to_string_lossy().into_owned();
            save_config(
                &store,
                Some(&state.vault),
                &ProviderHubConfig {
                    default_instance_id: driver.id().into(),
                    instances: vec![instance],
                    ..Default::default()
                },
            )
            .unwrap();
            store.create_conversation().unwrap().id
        };
        let (_sender, mut cancel) = tokio::sync::watch::channel(false);
        let error = run_provider_turn(
            &state,
            driver.id(),
            &chat,
            "private prompt",
            None,
            false,
            &tauri::ipc::Channel::new(|_| Ok(())),
            &mut cancel,
        )
        .await
        .unwrap_err();
        assert!(error.contains("model is unavailable"), "{error}");
    }
    let log = fs::read_to_string(temp.path().join("log")).unwrap();
    assert!(!log.contains("private prompt"));
    assert!(!log.contains("thread/start"));
    assert!(!log.contains("session/prompt"));
}
