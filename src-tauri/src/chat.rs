use crate::{
    inference::{Backend, InferenceProvider},
    sse::SseDecoder,
    AppState,
};
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, State};

#[derive(Clone, Serialize, Debug, PartialEq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ToolStreamEvent {
    Started {
        tool_call_id: String,
        tool_name: String,
        command: Option<String>,
        language: Option<String>,
        cwd: Option<String>,
        arguments: Value,
    },
    OutputChunk {
        tool_call_id: String,
        stream: String,
        chunk: String,
    },
    /// Readable text of a call the model is still writing. Display only.
    Written {
        tool_call_id: String,
        item_id: String,
        chunk: String,
    },
    Finished {
        tool_call_id: String,
        exit_code: Option<i32>,
        duration_ms: u128,
        error: Option<String>,
    },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatEvent {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_turn_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presentation: Option<crate::presentation::Record>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seq: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
    pub message_id: String,
    pub content: String,
    pub reasoning: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replace_draft: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_secs: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub round_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_stream: Option<ToolStreamEvent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item: Option<crate::sessions::SessionEvent>,
}

impl ChatEvent {
    fn draft(
        run: &crate::agent_run::RunRecord,
        step_id: &str,
        seq: u32,
        activity: &str,
        message_id: &str,
        content: &str,
        reasoning: &str,
    ) -> Self {
        let mut event = Self::new(
            run,
            Some(step_id),
            seq,
            activity,
            message_id,
            content,
            reasoning,
            None,
            None,
        );
        event.replace_draft = Some(true);
        event
    }

    pub fn progress(
        run_id: &str,
        step_id: &str,
        message_id: &str,
        activity: &str,
        approval: Option<Value>,
    ) -> Self {
        // Channel-only progress emission (durable log comes from audit rows).
        Self {
            run_id: Some(run_id.to_string()),
            step_id: Some(step_id.to_string()),
            seq: Some(0),
            state: None,
            activity: Some(activity.to_string()),
            context: None,
            pending_turn_id: None,
            notice: None,
            message_id: message_id.to_string(),
            content: String::new(),
            reasoning: String::new(),
            replace_draft: None,
            approval,
            elapsed_secs: None,
            round_index: None,
            presentation: None,
            tool_stream: None,
            item: None,
        }
    }
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        run: &crate::agent_run::RunRecord,
        step_id: Option<&str>,
        seq: u32,
        activity: &str,
        message_id: &str,
        content: &str,
        reasoning: &str,
        context: Option<Value>,
        approval: Option<Value>,
    ) -> Self {
        Self {
            run_id: Some(run.id.clone()),
            step_id: step_id.map(String::from),
            seq: Some(seq),
            state: Some(run.status.as_str().to_string()),
            activity: Some(activity.to_string()),
            context,
            pending_turn_id: None,
            notice: None,
            message_id: message_id.to_string(),
            content: content.to_string(),
            reasoning: reasoning.to_string(),
            replace_draft: None,
            approval,
            elapsed_secs: None,
            round_index: None,
            presentation: None,
            tool_stream: None,
            item: None,
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn emit_session_event(
    store: &crate::store::Store,
    conversation_id: &str,
    run_id: Option<&str>,
    step_id: Option<&str>,
    tool_call_id: Option<&str>,
    event_type: &str,
    payload: Value,
    ignorable: bool,
) {
    let ev = crate::sessions::SessionEvent {
        id: uuid::Uuid::new_v4().to_string(),
        conversation_id: conversation_id.to_string(),
        run_id: run_id.map(String::from),
        seq: 0,
        step_id: step_id.map(String::from),
        tool_call_id: tool_call_id.map(String::from),
        event_type: event_type.to_string(),
        payload,
        ignorable,
        created_at: crate::store::now(),
    };
    match store.append_session_event(&ev) {
        Ok(seq) => crate::sessions::notify_activity(conversation_id, seq),
        Err(error) => eprintln!("Could not persist session event {event_type}: {error}"),
    }
}

mod answer_text;
mod ledger;
pub mod preflight;
mod read_groups;
mod stream_recovery;
mod turn_policy;
pub use answer_text::{decide_text_tool_call, TextCallDecision, ThinkFilter};
use answer_text::*;
pub use ledger::{begin_catalog_op, persist_tool_outcome, run_catalog_and_record};
use ledger::*;
use read_groups::*;
pub(crate) use stream_recovery::is_context_overflow_error;
use stream_recovery::*;
use turn_policy::*;

mod assembly;
pub use assembly::TurnPlan;
pub(crate) use assembly::direct_api_backend;
use assembly::{assemble_turn_for_task, build_turn_messages, frozen_system_for, TurnOptions};
#[cfg(test)]
pub(crate) use assembly::assemble_turn;
#[cfg(test)]
use assembly::{append_workspace_tools, freeze_tool_catalog};

/// Removes a run's shared budget cell on any exit path so nested dispatch
/// never charges a finished turn's counters.
struct TurnBudgetRegistration<'a> {
    map: &'a std::sync::Mutex<
        std::collections::HashMap<
            String,
            std::sync::Arc<std::sync::Mutex<crate::continuation::Budgets>>,
        >,
    >,
    run_id: String,
}
impl<'a> Drop for TurnBudgetRegistration<'a> {
    fn drop(&mut self) {
        if let Ok(mut map) = self.map.lock() {
            map.remove(&self.run_id);
        }
    }
}

/// Removes a run's shared blocked-signature set on any exit path so nested
/// dispatch never consults a finished turn's replay guards.
/// A correction is part of the turn, so later turns replay it too.
fn record_correction(state: &AppState, conversation: &str, run: &str, text: &str, read: bool) {
    if let Ok(store) = state.database() {
        let mut payload = json!({"content":text});
        if !read {
            payload["unread"] = json!(true);
        }
        emit_session_event(&store, conversation, Some(run), None, None, "turn_steered", payload, false);
    }
}

struct TurnBlockedRegistration<'a> {
    map: &'a std::sync::Mutex<
        std::collections::HashMap<
            String,
            std::sync::Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
        >,
    >,
    run_id: String,
}
impl<'a> Drop for TurnBlockedRegistration<'a> {
    fn drop(&mut self) {
        if let Ok(mut map) = self.map.lock() {
            map.remove(&self.run_id);
        }
    }
}

/// The model that writes short texts about a thread: names and suggestions.
///
/// A CLI conversation must not leak its messages to a separate HTTP provider
/// just because that provider is also configured. A model the person picked for
/// short texts is another matter.
pub(crate) fn short_text_model(
    state: &AppState,
    id: &str,
    chosen: Option<&crate::providers::ModelSelection>,
) -> Result<Option<crate::providers::ModelSelection>, String> {
    let store = state.database()?;
    let chosen = chosen.filter(|model| model.provider_id.is_some() && !model.model_id.is_empty());
    if chosen.is_none()
        && crate::external_harnesses::effective_instance(&store, id)? != crate::external_harnesses::HarnessKind::Native.id()
    {
        return Ok(None);
    }
    let missing = |model: &crate::providers::ModelSelection| -> Result<bool, String> { Ok(!store.provider_exists(model.provider_id.as_deref().unwrap_or(""))?) };
    let (mut selection, mut required) = match chosen {
        Some(model) => (model.clone(), missing(model)?),
        None => store.conversation_model(id)?,
    };
    if !required && selection.provider_id.is_none() {
        let preferred = store.preferred_model()?;
        if preferred.provider_id.is_some() {
            required = missing(&preferred)?;
            selection = preferred;
        }
    }
    if required {
        return Err("Choose a provider for this thread first.".into());
    }
    Ok(selection.provider_id.is_some().then_some(selection))
}

/// Generate a title from the persisted first user prompt. The two title checks
/// deliberately bracket the network call: one avoids wasted requests after a
/// manual rename, and the conditional SQL update closes the response race.
#[tauri::command]
pub async fn generate_conversation_title(
    state: State<'_, AppState>,
    id: String,
    expected_title: String,
    options: Option<crate::conversation_title::TitleOptions>,
) -> Result<Option<String>, String> {
    let state = state.inner();
    let options = options.unwrap_or_default();
    let Some(prompt) = state.database()?.title_generation_prompt(&id, &expected_title)? else {
        return Ok(None);
    };
    let Some(selection) = short_text_model(state, &id, options.model.as_ref())? else {
        return Ok(None);
    };
    let (backend, _) = direct_api_backend(state, &selection).await?;
    let title = crate::conversation_title::generate(&backend, &prompt, &options).await?;
    let renamed = state
        .database()?
        .rename_conversation_if_title(&id, &expected_title, &title)?;
    Ok(renamed.then_some(title))
}

/// The mutable state one model turn's round loop carries.
///
/// The round loop was previously an inline async block inside
/// `send_message_inner`, which made the turn orchestration a single
/// 1,700-line function. Holding the state in one struct lets the loop be a
/// named, testable unit and keeps the call site readable.
struct TurnRounds<'a> {
    state: &'a AppState,
    channel: &'a Channel<ChatEvent>,
    run: &'a mut crate::agent_run::RunRecord,
    assistant: &'a crate::store::Message,
    conversation_id: String,
    plan: &'a TurnPlan,
    messages: &'a mut Vec<serde_json::Value>,
    answer: &'a mut String,
    reasoning: &'a mut String,
    research_fallback: Option<String>,
    finalization_retried: bool,
    replay_answer: Option<serde_json::Value>,
    last_model_message_id: String,
    response_metrics: &'a mut crate::inference::ResponseMetrics,
    active_measurement: &'a mut Option<(Instant, crate::inference::InferenceRound)>,
    input_tokens: u64,
    /// The event sequence counter for this turn.
    seq: u32,
    plan_mode: bool,
    presentation_mode: crate::presentation::Mode,
    cancellation: tokio::sync::watch::Receiver<bool>,
    run_generation: u64,
    access_mode: crate::permissions::AccessMode,
    preset_id: String,
    snapshot: &'a mut crate::subagents::BackendSnapshot,
    response_started: Instant,
    recovery_only: bool,
    failed_model_round: bool,
    outcome: Option<Value>,
    partial_work: bool,
    budget_exhausted: bool,
    research_task_id: Option<String>,
    initial_task: Option<(
        crate::research_tasks::ResearchTask,
        std::collections::HashSet<String>,
    )>,
}

impl<'a> TurnRounds<'a> {
    async fn run(&mut self) -> Result<bool, String> {
        // Bind the turn state to locals with the names the loop body uses, so
        // the body reads exactly as it did when it was an inline block.
        let state = self.state;
        let channel = self.channel;
        let run = &mut *self.run;
        let assistant = self.assistant;
        let conversation_id = self.conversation_id.clone();
        let plan = self.plan;
        let messages = &mut *self.messages;
        let answer = &mut *self.answer;
        let reasoning = &mut *self.reasoning;
        let response_metrics = &mut *self.response_metrics;
        let mut active_measurement = &mut *self.active_measurement;
        let plan_mode = self.plan_mode;
        let _presentation_mode = self.presentation_mode;
        let mut cancellation = self.cancellation.clone();
        let run_generation = self.run_generation;
        let _access_mode = self.access_mode;
        let preset_id = self.preset_id.clone();
        let snapshot = &mut *self.snapshot;
        let response_started = self.response_started;
        self.seq += 1;
        channel
            .send(ChatEvent::new(
                run,
                None,
                self.seq,
                "Preparing turn",
                &assistant.id,
                "",
                "",
                None,
                None,
            ))
            .map_err(|error| error.to_string())?;

        let thread_depth = crate::delegation::depth(&*state.database()?, &conversation_id)?;
        let mailbox = crate::provider_hub::steering::Mailbox::new(&conversation_id, &run.id);
        let mut tool_use_denied = false;
        // Loop-hygiene streaks: consecutive identical calls, guarded centrally.
        let mut recent_calls: Vec<(String, String)> = Vec::new();
        let mut research_progress = ResearchProgress::default();
        let mut research_evidence: Vec<(String, String)> = Vec::new();
        // The turn's budget cell is shared: nested dispatch paths (plan
        // steps, parallel reads) charge searches/fetches against the same
        // counters before they run, so loops cannot overspend the turn.
        let (mut task, resumed_blocks) = self
            .initial_task
            .take()
            .ok_or("Task intake was not committed.")?;
        if task.context.goal.is_some() {
            let store = state.database()?;
            task.context.verification.refresh_goal_evidence(
                &store,
                &conversation_id,
                &snapshot.workspace_path,
            );
            store.save_research_task(&task)?;
        }
        let turn_started_wall = tokio::time::Instant::now();
        const MAX_WORK_SEGMENTS: usize = 12;
        const MAX_TURN_WALL_CLOCK: Duration = Duration::from_secs(4 * 3600);
        let mut segment_started = tokio::time::Instant::now();
        let segment_lifetime = Duration::from_secs(task.budgets.task_timeout_secs);
        let mut segment = 1;
        let mut segment_made_progress = false;
        let mut completed_calls = std::collections::HashSet::new();
        let operation_lifetime = task.budgets.operation_timeout_secs;
        let max_model_retries = if self.recovery_only {
            0
        } else {
            task.budgets.max_retries
        };
        let budgets = std::sync::Arc::new(std::sync::Mutex::new(
            crate::continuation::Budgets::for_task(&task.budgets),
        ));
        if let Ok(mut map) = state.turn_budgets.lock() {
            map.insert(run.id.clone(), budgets.clone());
        }
        let _budget_registration = TurnBudgetRegistration {
            map: &state.turn_budgets,
            run_id: run.id.clone(),
        };
        let mut corrections_used = 0u32;
        // Plan mode: mutating tools refuse until plan_submit is approved.
        let mut plan_approved = false;
        let mut verification = task.context.verification.clone();
        let result = async {
    let development_task = plan.injections.iter().any(|(kind, _)| kind == "development_task");
    let mut loop_state = crate::continuation::LoopState::default();
    let check_run_offered = plan.tools.iter().any(|tool| matches!(tool.alias.as_str(), "check_run" | "verification_run"));
    let mut repairs_used = 0u32;
    let mut output_recoveries = 0u32;
    // Set when a round was cut off mid-text and the next one carries on.
    let mut continues_text = false;
    let mut answered_before_correction = false;
    let mut model_retries = 0;
    let mut round_preferences = plan.preferences.clone();
    // Non-retryable signatures are shared for the run: nested dispatch
    // paths refuse to replay them even inside a later plan in this turn.
    let blocked_calls = std::sync::Arc::new(std::sync::Mutex::new(resumed_blocks));
    if let Ok(mut map) = state.turn_blocked.lock() { map.insert(run.id.clone(), blocked_calls.clone()); }
    let _blocked_registration = TurnBlockedRegistration { map: &state.turn_blocked, run_id: run.id.clone() };
    let mut paused_exit = false;
    let mut evidence_note: Option<String> = None;
    let mut file_tracker = crate::workspace::FileReadTracker::new();
    file_tracker.seed_from_messages(messages);
    let mut ledger = Some(task);
    if let Some(task) = ledger.as_ref() {
        self.research_task_id = Some(task.id.clone());
    }
    'rounds: for round in 0.. {
        if self.recovery_only && round > 0 { break; }
        // Only the last executed round may provide the saved model content;
        // an earlier round's value must not survive into a finishing exit.
        self.replay_answer = None;
        if cancel_applies(state, run_generation) { return Ok(false); }
        if state.with_run_control(|control| control.pause).unwrap_or(false) {
            if let Some(task) = ledger.as_mut() {
                if task.status == crate::research_tasks::TaskStatus::Running {
                    task.pending_work.push("Continue the interrupted request from the saved checkpoint.".into());
                    let _ = task.pause();
                    save_ledger(state, task);
                }
            }
            return Ok(false);
        }
        let step_id = format!("step-{round}");
        for text in mailbox.take() {
            record_correction(state, &conversation_id, &run.id, &text, true);
            messages.push(json!({"role":"user","_continuation":true,"content":format!(
                "[The user sent this while you were working. Take it into account from here on.]\n{text}")}));
        }
        if model_retries == 0 && !self.recovery_only && !tool_use_denied && self.research_fallback.is_none() && !self.finalization_retried {
            let mut budget = budgets.lock().map_err(|_| "The turn budget is unavailable.")?;
            let limit = budget.limit_reason()
                .or_else(|| (segment_started.elapsed() >= segment_lifetime).then_some("elapsed_time"))
                .or_else(|| (turn_started_wall.elapsed() >= MAX_TURN_WALL_CLOCK).then_some("max_wall_clock"));
            if let Some(reason) = limit {
                // Renew only at a settled round boundary, up to MAX_WORK_SEGMENTS
                // and MAX_TURN_WALL_CLOCK so runaway loops cannot burn budget forever.
                if segment_made_progress
                    && segment < MAX_WORK_SEGMENTS
                    && reason != "max_wall_clock"
                {
                    budget.reset_usage();
                    segment += 1;
                    segment_started = tokio::time::Instant::now();
                    segment_made_progress = false;
                    // Reset deduplicated call signatures across segment boundaries so
                    // repeating checks or re-reading edited files in later hours counts as progress.
                    completed_calls.clear();
                    if let Some(task) = ledger.as_mut() {
                        task.context.verification = verification.clone();
                        save_ledger(state, task);
                    }
                    let store = state.database()?;
                    emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), None,
                        "work_segment_continued", json!({"segment":segment,"reason":reason}), true);
                    let _ = channel.send(ChatEvent::progress(&run.id, &step_id, &assistant.id, "Continuing task…", None));
                } else {
                    self.partial_work = true;
                    self.budget_exhausted = true;
                    let handoff = if reason == "max_wall_clock" || segment >= MAX_WORK_SEGMENTS {
                        "Partial result. The turn reached its maximum work-segment or time limit. Report confirmed results, what was completed, and what remains unfinished."
                    } else {
                        "Partial result. The work segment ended without progress. Report confirmed results, the blocker, and what remains unfinished."
                    };
                    self.research_fallback = Some(handoff.into());
                    messages.push(json!({"role":"user","_continuation":true,"content":handoff}));
                }
            }
        }
        let finalizing = self.recovery_only || self.research_fallback.is_some() || self.finalization_retried;
        let final_budget_round = self.budget_exhausted;
        let recount_needed = round > 0 || loop_state.retrying_same_round;
        if loop_state.take_round_charge() {
            if let Ok(mut b) = budgets.lock() { b.note_round(); }
        }
        let _ = run.transition_to(crate::agent_run::RunState::Generating);
        let _ = state.database()?.update_run_status(&run.id, run.status, None, Some(&step_id));
        self.seq += 1;
        let _ = state.database()?.append_run_event(&crate::agent_run::RunEvent {
            run_id: run.id.clone(),
            seq: self.seq as u64,
            step_id: step_id.clone(),
            tool_call_id: None,
            event_type: "step_start".into(),
            payload: json!({"round": round, "segment": segment}),
            created_at: crate::store::now(),
        });
        if let Ok(store) = state.database() {
            emit_session_event(
                &store,
                &conversation_id,
                Some(&run.id),
                Some(&step_id),
                None,
                "step_start",
                json!({"round": round, "segment": segment}),
                false,
            );
        }

        if !plan.recalled.is_empty() && !crate::retrieval::recall::current(
            state, &plan.workspace_path, plan.selection.provider_id.as_deref(), plan.ranked_facts, &plan.recalled,
        ) {
            crate::retrieval::recall::forget_turn(messages);
        }
        if recount_needed {
            let tokens = tokio::select! {
                _ = cancellation.changed() => return Ok(false),
                result = prepare_context_or_compact(
                    state,
                    &conversation_id,
                    plan,
                    &round_preferences,
                    messages,
                    tool_use_denied,
                    finalizing,
                    true,
                    Some(&run.id),
                    Some(&step_id),
                ) => result?,
            };
            self.input_tokens = tokens;
        }
        let mut request = request_payload(
            messages, &plan.tool_definitions, &round_preferences, tool_use_denied, finalizing,
        );
        request["lmcode_cache_key"] = json!(crate::inference::prompt_cache_key(&conversation_id));
        let payload = plan.backend.payload(&request)?;
        self.seq += 1;
        let _ = channel.send(ChatEvent::new(
            run,
            Some(&step_id),
            self.seq,
            "Generating response…",
            &assistant.id,
            "",
            "",
            Some(json!({"inputTokens":self.input_tokens,"responseReserve":round_preferences.max_tokens,"contextLength":plan.context_length,"estimated":plan.backend.context_is_estimate()})),
            None,
        ));

        if response_metrics.preparation_ms.is_none() {
            response_metrics.preparation_ms = Some(response_started.elapsed().as_secs_f64() * 1000.0);
            response_metrics.reasoning_effort = payload.get("reasoning_effort").or_else(|| payload.pointer("/reasoning/effort"))
                .and_then(Value::as_str).map(str::to_owned);
        }
        let round_start_time = Instant::now();
        *active_measurement = Some((round_start_time, crate::inference::InferenceRound {
            phase: None, usage: Default::default(), first_token_ms: None, first_visible_answer_ms: None, reasoning_ms: None, duration_ms: 0.0, complete: false,
        }));
        self.failed_model_round = true;
        let mut decoder = SseDecoder::inference();
        let mut protocol = crate::sse::ModelStream::for_backend(&plan.backend);
        let mut usage = crate::inference::InferenceUsage::default();
        let mut checkpoint = Instant::now();
        let mut calls = crate::tool_calls::ToolCalls::default();
        let mut round_answer = String::new();
        let mut round_reasoning = String::new();
        let mut reasoning_item = crate::turn_items::ReasoningItem::new(state, channel, &conversation_id, &run.id, &step_id, &assistant.id, round);
        let mut tool_drafts = crate::turn_items::ToolDraftItems::new(state, channel, &conversation_id, &run.id, &step_id, &assistant.id, round);
        let mut reasoning_started: Option<Instant> = None;
        let mut reasoning_last: Option<Instant> = None;
        let mut finish_reason = String::new();
        let mut think_filter = ThinkFilter::new();
        // A call attempt on a no-tool round is not a visible answer — but
        // its markup is stripped from the answer text all the same.
        let mut suppressed_call = false;
        // A finalizing round whose calls were suppressed is already
        // recorded in the transcript. The retry path must not record the
        // same round a second time.
        let mut suppressed_round_recorded = false;
        let answer_len_before_round = answer.len();
        let resumes_text = std::mem::take(&mut continues_text);
        let reasoning_len_before_round = reasoning.len();
        // The verbatim-loop detector needs enough output to compare; it
        // then runs once per further ~1 KiB of generated text.
        let allow_repetition = messages.iter().rev()
            .find(|m| m["role"] == "user" && m["_continuation"] != true)
            .and_then(|m| m["content"].as_str()).is_some_and(|request| {
                let request = request.to_lowercase();
                ["repeat", "repetition", "duplicate", "copies", "boilerplate", " times", "identical"].iter().any(|word| request.contains(word))
            });
        let mut next_rep_check = 1_200usize;
        let mut repetition_stopped = false;
        // Coalesce high-frequency streaming text/reasoning IPC events (~34 ms window)
        // while sending the first token immediately with zero added latency.
        const STREAM_IPC_INTERVAL: Duration = Duration::from_millis(34);
        let mut pending_ans = String::new();
        let mut pending_thought = String::new();
        let mut last_ipc_flush: Option<Instant> = None;
        let mut pending_thinking_phase = false;
        let interrupted = 'attempt: {
        let response = tokio::select! {
            _ = cancellation.changed() => return Ok(false),
            result = tokio::time::timeout(Duration::from_secs(600), plan.backend.stream(&payload)) => result,
        };
        let mut stream = match response {
            Ok(Ok(response)) => response.bytes_stream(),
            Ok(Err(error)) => {
                if is_context_overflow_error(&error) && loop_state.consecutive_compactions < crate::continuation::LoopState::MAX_CONSECUTIVE_COMPACTIONS {
                    break 'attempt Some(("context_overflow", error));
                }
                if is_transient_stream_error(&error) {
                    break 'attempt Some(("provider_transient_error", error));
                }
                return Err(error);
            }
            Err(_) => break 'attempt Some(("response_timeout", "Model did not respond within ten minutes.".into())),
        };
        // SSE keepalives can keep a stalled connection open indefinitely.
        // Bound silence, never the total lifetime of an active response.
        const MODEL_IDLE: Duration = Duration::from_secs(600);
        let mut progress_deadline = tokio::time::Instant::now() + MODEL_IDLE;
        'stream: loop {
            if tokio::time::Instant::now() >= progress_deadline {
                break 'attempt Some(("stream_idle_timeout", "No model output or tool progress for ten minutes.".into()));
            }
            let ipc_deadline = if !pending_ans.is_empty() || !pending_thought.is_empty() {
                last_ipc_flush.map(|t| tokio::time::Instant::from_std(t + STREAM_IPC_INTERVAL))
            } else { None };
            let flush_deadline = [reasoning_item.flush_deadline(), tool_drafts.flush_deadline(), ipc_deadline].into_iter().flatten().min();
            let next = tokio::select! {
                _ = cancellation.changed() => {
                    if !pending_ans.is_empty() || !pending_thought.is_empty() {
                        self.seq += 1;
                        let mut evt = ChatEvent::new(run, Some(&step_id), self.seq, if pending_thinking_phase { "Thinking…" } else { "Streaming response…" }, &assistant.id, &pending_ans, &pending_thought, None, None);
                        evt.elapsed_secs = Some(round_start_time.elapsed().as_secs_f64());
                        evt.round_index = Some(round);
                        let _ = channel.send(evt);
                        pending_ans.clear();
                        pending_thought.clear();
                    }
                    return Ok(false);
                },
                _ = tokio::time::sleep_until(flush_deadline.unwrap_or_else(tokio::time::Instant::now)), if flush_deadline.is_some() => {
                    reasoning_item.flush_pending();
                    tool_drafts.flush_pending();
                    if (!pending_ans.is_empty() || !pending_thought.is_empty())
                        && last_ipc_flush.is_none_or(|t| t.elapsed() >= STREAM_IPC_INTERVAL)
                    {
                        self.seq += 1;
                        let mut evt = ChatEvent::new(run, Some(&step_id), self.seq, if pending_thinking_phase { "Thinking…" } else { "Streaming response…" }, &assistant.id, &pending_ans, &pending_thought, None, None);
                        evt.elapsed_secs = Some(round_start_time.elapsed().as_secs_f64());
                        evt.round_index = Some(round);
                        channel.send(evt).map_err(|error| error.to_string())?;
                        pending_ans.clear();
                        pending_thought.clear();
                        last_ipc_flush = Some(Instant::now());
                    }
                    continue;
                },
                _ = tokio::time::sleep_until(progress_deadline) => continue,
                next = tokio::time::timeout(Duration::from_secs(300), stream.next()) => next,
            };
            let bytes = match next {
                Ok(Some(Ok(bytes))) => bytes,
                Ok(Some(Err(error))) => {
                    let reason = if error.is_timeout() { "provider_read_timeout" } else { "stream_interrupted" };
                    break 'attempt Some((reason, plan.backend.stream_read_error(error)));
                }
                Ok(None) => break 'attempt Some(("stream_interrupted", decoder.finish().err()
                    .unwrap_or_else(|| "Model stream ended without a completion marker.".into()))),
                Err(_) => break 'attempt Some(("stream_idle_timeout", "The model stopped sending data for five minutes.".into())),
            };
            for event in decoder.push(&bytes)? {
                let value = protocol.push(&event)?;
                let Some(value) = value else {if protocol.done{break 'stream;}continue;};
                if let Some(error) = value.get("error") {
                    let message = plan.backend.stream_error(error);
                    if is_context_overflow_error(&message) && loop_state.consecutive_compactions < crate::continuation::LoopState::MAX_CONSECUTIVE_COMPACTIONS {
                        break 'attempt Some(("context_overflow", message));
                    }
                    let retryable_code = error["code"]
                        .as_str()
                        .or_else(|| error["type"].as_str())
                        .is_some_and(|code| {
                            matches!(
                                code.to_ascii_lowercase().as_str(),
                                "inference_timeout"
                                    | "overloaded_error"
                                    | "overloaded"
                                    | "server_error"
                                    | "internal_server_error"
                                    | "upstream_error"
                                    | "temporarily_unavailable"
                                    | "bad_gateway"
                                    | "gateway_timeout"
                                    | "rate_limit_error"
                                    | "rate_limit_exceeded"
                                    | "api_error"
                                    | "internal_error"
                                    | "service_unavailable"
                                    | "resource_exhausted"
                                    | "unavailable"
                                    | "timeout"
                                    | "429"
                                    | "500"
                                    | "502"
                                    | "503"
                                    | "504"
                            )
                        })
                        || error["code"]
                            .as_u64()
                            .or_else(|| error["status"].as_u64())
                            .is_some_and(|n| matches!(n, 429 | 500 | 502 | 503 | 504));
                    if retryable_code {
                        break 'attempt Some(("provider_stream_error", message));
                    }
                    return Err(message);
                }
                usage.observe(&value);
                if let Some(reason) = value["choices"][0]["finish_reason"].as_str() { finish_reason = reason.to_string(); }
                let delta = &value["choices"][0]["delta"];
                calls.push(delta)?;
                let raw_content = delta["content"].as_str().unwrap_or("");
                let api_thought = delta["reasoning_content"].as_str().or_else(|| delta["reasoning"].as_str()).unwrap_or("");
                let progressed = !raw_content.is_empty() || !api_thought.is_empty() || has_tool_progress(delta);
                if progressed {
                    progress_deadline = tokio::time::Instant::now() + MODEL_IDLE;
                }
                if let Some((_, measurement)) = &mut active_measurement {
                    measurement.usage = usage.clone();
                    if measurement.first_token_ms.is_none() && progressed {
                        measurement.first_token_ms = Some(round_start_time.elapsed().as_secs_f64() * 1000.0);
                    }
                }

                let (ans_chunk, filter_thought) = if plan.backend.uses_inline_thinking() {
                    think_filter.feed(raw_content)
                } else { (raw_content.to_string(), String::new()) };
                let break_before = if resumes_text { "" } else { round_break(answer, &round_answer, &ans_chunk) };
                let mut thought_chunk = filter_thought;
                if !api_thought.is_empty() {
                    thought_chunk.push_str(api_thought);
                }

                if !thought_chunk.is_empty() {
                    let now = Instant::now();
                    reasoning_started.get_or_insert(now);
                    reasoning_last = Some(now);
                }
                if let Some((_, measurement)) = &mut active_measurement {
                    if !ans_chunk.trim().is_empty() && measurement.first_visible_answer_ms.is_none() {
                        measurement.first_visible_answer_ms = Some(response_started.elapsed().as_secs_f64() * 1000.0);
                    }
                    measurement.reasoning_ms = reasoning_started.zip(reasoning_last)
                        .map(|(start, end)| end.duration_since(start).as_secs_f64() * 1000.0);
                }
                answer.push_str(break_before);
                answer.push_str(&ans_chunk); round_answer.push_str(&ans_chunk);
                reasoning.push_str(&thought_chunk); round_reasoning.push_str(&thought_chunk);
                if answer.len() + reasoning.len() > 4_194_304 { return Err("Model output exceeded 4 MiB.".into()); }
                reasoning_item.push(&thought_chunk);
                if delta.get("tool_calls").is_some_and(|calls| !calls.is_null()) { tool_drafts.observe(&calls); }
                if round_answer.len() >= next_rep_check && !allow_repetition {
                    next_rep_check = round_answer.len() + 1024;
                    // A loop may have re-emitted the block more than once;
                    // keep cutting until only the first copy remains.
                    let mut removed = 0usize;
                    while let Some(cut) = repetition_cut(&round_answer) {
                        removed += round_answer.len() - cut;
                        round_answer.truncate(cut);
                    }
                    if removed > 0 {
                        repetition_stopped = true;
                        answer.truncate(answer.len().saturating_sub(removed));
                        pending_ans.clear();
                        pending_thought.clear();
                        let mut event = ChatEvent::progress(&run.id, &step_id, &assistant.id, "Stopping repeated output…", None);
                        event.notice = Some("The model began repeating its earlier output verbatim; the repeated text was removed.".into());
                        let _ = channel.send(event);
                        break 'stream;
                    }
                }
                if !ans_chunk.is_empty() || !thought_chunk.is_empty() {
                    pending_ans.push_str(break_before);
                    pending_ans.push_str(&ans_chunk);
                    pending_thought.push_str(&thought_chunk);
                    pending_thinking_phase = think_filter.is_thinking() || !thought_chunk.is_empty();
                    let should_flush = last_ipc_flush.is_none_or(|t| t.elapsed() >= STREAM_IPC_INTERVAL);
                    if should_flush {
                        self.seq += 1;
                        let elapsed_secs = round_start_time.elapsed().as_secs_f64();
                        let mut evt = ChatEvent::new(
                            run,
                            Some(&step_id),
                            self.seq,
                            if pending_thinking_phase { "Thinking…" } else { "Streaming response…" },
                            &assistant.id,
                            &pending_ans,
                            &pending_thought,
                            None,
                            None,
                        );
                        evt.elapsed_secs = Some(elapsed_secs);
                        evt.round_index = Some(round);
                        channel.send(evt).map_err(|error| error.to_string())?;
                        pending_ans.clear();
                        pending_thought.clear();
                        last_ipc_flush = Some(Instant::now());
                    }
                }
                if checkpoint.elapsed() > Duration::from_millis(2000) {
                    state.database()?.update_message(&assistant.id,answer,reasoning,"streaming")?;
                    checkpoint = Instant::now();
                }
                if protocol.done{break 'stream;}
            }
        }
        None
        };
        if !pending_ans.is_empty() || !pending_thought.is_empty() {
            if interrupted.as_ref().is_none_or(|(reason, _)| *reason != "context_overflow") {
                self.seq += 1;
                let mut evt = ChatEvent::new(run, Some(&step_id), self.seq, if pending_thinking_phase { "Thinking…" } else { "Streaming response…" }, &assistant.id, &pending_ans, &pending_thought, None, None);
                evt.elapsed_secs = Some(round_start_time.elapsed().as_secs_f64());
                evt.round_index = Some(round);
                let _ = channel.send(evt);
            }
            pending_ans.clear();
            pending_thought.clear();
        }
        if let Some((reason, error)) = interrupted {
            if reason == "context_overflow" {
                drop(reasoning_item);
                drop(tool_drafts);
                answer.truncate(answer_len_before_round);
                reasoning.truncate(reasoning_len_before_round);
                if let Some((start, mut measurement)) = active_measurement.take() {
                    measurement.duration_ms = start.elapsed().as_secs_f64() * 1000.0;
                    response_metrics.rounds.push(measurement);
                }
                let compacted = force_compact_messages(
                    state,
                    &conversation_id,
                    messages,
                    true,
                    // The provider refused a request that should have fit.
                    0.5,
                    plan.context_length,
                )?;
                if compacted.is_none() || !loop_state.note_compaction() {
                    return Err(error);
                }
                loop_state.mark_retry_same_round();
                run.transition_to(crate::agent_run::RunState::PreparingNextRound)?;
                {
                    let store = state.database()?;
                    store.update_message(&assistant.id, answer, reasoning, "streaming")?;
                    store.update_run_status(&run.id, run.status, None, Some(&step_id))?;
                    emit_session_event(
                        &store,
                        &conversation_id,
                        Some(&run.id),
                        Some(&step_id),
                        None,
                        "compaction",
                        json!({"artifact": compacted, "auto": true, "reason": "provider_context_overflow", "attempt": loop_state.consecutive_compactions}),
                        true,
                    );
                }
                self.seq += 1;
                let mut evt = ChatEvent::draft(
                    run,
                    &step_id,
                    self.seq,
                    "Context limit reached · compacting and retrying…",
                    &assistant.id,
                    answer,
                    reasoning,
                );
                evt.notice = Some("Provider context limit reached. Older activity was archived; retrying this round.".into());
                let _ = channel.send(evt);
                continue 'rounds;
            }
            if model_retries >= max_model_retries {
                return Err(error);
            }
            // The terminal event is the dispatch boundary. Only this
            // attempt's uncommitted draft is discarded; past tools stay in
            // the request history and are never executed by the retry.
            drop(reasoning_item);
            drop(tool_drafts);
            answer.truncate(answer_len_before_round);
            reasoning.truncate(reasoning_len_before_round);
            if let Some((start, mut measurement)) = active_measurement.take() {
                measurement.duration_ms = start.elapsed().as_secs_f64() * 1000.0;
                response_metrics.rounds.push(measurement);
            }
            model_retries += 1;
            loop_state.mark_retry_same_round();
            run.transition_to(crate::agent_run::RunState::PreparingNextRound)?;
            {
                let store = state.database()?;
                store.update_message(&assistant.id, answer, reasoning, "streaming")?;
                store.update_run_status(&run.id, run.status, None, Some(&step_id))?;
                emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), None,
                    "model_round_retry", json!({"reason":reason,"attempt":model_retries}), true);
            }
            self.seq += 1;
            let _ = channel.send(ChatEvent::draft(run, &step_id, self.seq, "Model connection interrupted · retrying…",
                &assistant.id, answer, reasoning));
            tokio::select! {
                _ = cancellation.changed() => return Ok(false),
                _ = tokio::time::sleep(Duration::from_millis(retry_backoff_ms(model_retries))) => {},
            }
            continue 'rounds;
        }
        model_retries = 0;
        loop_state.reset_compactions();
        self.failed_model_round = false;
        if repetition_stopped {
            if !calls.is_empty() {
                return Err("Model output repeated before its tool calls completed. Unfinished tool calls were not executed.".into());
            }
            return Err("Response interrupted after the model repeated earlier output. The visible response is partial; send a follow-up to continue.".into());
        }
        if let Some((start, mut measurement)) = active_measurement.take() {
            measurement.duration_ms = start.elapsed().as_secs_f64() * 1000.0;
            measurement.complete = !repetition_stopped;
            response_metrics.rounds.push(measurement);
        }
        if usage.reported() {
            let context = usage.context(self.input_tokens, round_preferences.max_tokens, plan.context_length, plan.backend.context_is_estimate());
            self.seq += 1;
            let _ = channel.send(ChatEvent::new(run, Some(&step_id), self.seq, "Model usage measured", &assistant.id, "", "", Some(context), None));
            if let Ok(store) = state.database() {
                emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), None,
                    "inference_usage", json!({"round":round,"usage":usage}), false);
            }
        }
        let (flush_ans, flush_th) = think_filter.flush();
        if !flush_ans.is_empty() || !flush_th.is_empty() {
            if let Some(measurement) = response_metrics.rounds.last_mut() {
                if measurement.first_visible_answer_ms.is_none() && !flush_ans.trim().is_empty() {
                    measurement.first_visible_answer_ms = Some(response_started.elapsed().as_secs_f64() * 1000.0);
                }
                if !flush_th.is_empty() {
                    let now = Instant::now(); reasoning_started.get_or_insert(now); reasoning_last = Some(now);
                    measurement.reasoning_ms = reasoning_started.zip(reasoning_last).map(|(start, end)| end.duration_since(start).as_secs_f64() * 1000.0);
                }
            }
            let flush_break = if resumes_text { "" } else { round_break(answer, &round_answer, &flush_ans) };
            answer.push_str(flush_break);
            answer.push_str(&flush_ans); round_answer.push_str(&flush_ans);
            reasoning.push_str(&flush_th); round_reasoning.push_str(&flush_th);
            reasoning_item.push(&flush_th);
            self.seq += 1;
            let mut evt = ChatEvent::new(
                run,
                Some(&step_id),
                self.seq,
                "Streaming response…",
                &assistant.id,
                &format!("{flush_break}{flush_ans}"),
                &flush_th,
                None,
                None,
            );
            evt.elapsed_secs = Some(round_start_time.elapsed().as_secs_f64());
            evt.round_index = Some(round);
            let _ = channel.send(evt);
        }
        reasoning_item.finish();
        drop(reasoning_item);
        tool_drafts.finish(finish_reason != "length" && calls.validated().is_ok());
        drop(tool_drafts);
        // Handle length BEFORE empty-answer finalization and text-call repair.
        // Otherwise a thinking-only cutoff disables tools on the next round,
        // and an unfinished file call can never become a real write.
        if finish_reason == "length" {
            if finalizing || tool_use_denied || output_recoveries >= OUTPUT_RECOVERY_LIMIT {
                check_finish_reason(&finish_reason)?;
            }
            output_recoveries += 1;
            let unfinished_call = !calls.is_empty() || is_text_tool_call(&round_answer);
            if unfinished_call {
                // Do not replay invalid provider items or malformed JSON, and
                // never dispatch any sibling calls from this truncated batch.
                answer.truncate(answer_len_before_round);
            } else if !round_answer.trim().is_empty() {
                continues_text = true;
                let continued = protocol.assistant_message(&round_answer, &[]);
                messages.push(if crate::history::saved_native_message(&continued).is_some() {
                    continued
                } else {
                    json!({"role":"assistant","content":round_answer})
                });
            }
            messages.push(json!({"role":"user","_continuation":true,"content":if unfinished_call || round_answer.trim().is_empty() {
                RETRY_TRUNCATED_CALL
            } else {
                crate::prompt::CONTINUE_INSTRUCTION
            }}));
            // API rounds already request the configured model maximum (or
            // omit the limit for a provider-managed default). Recovery must
            // neither override that choice nor impose the local 32K ceiling.
            let previous_budget = round_preferences.max_tokens;
            if previous_budget > 0 {
                if let Some(model_limit) = plan.backend.response_limit() {
                    if previous_budget < model_limit {
                        let room = u64::from(plan.context_length)
                            .saturating_sub(self.input_tokens.saturating_add(512))
                            .min(u64::from(model_limit)) as u32;
                        round_preferences.max_tokens = previous_budget
                            .saturating_mul(2)
                            .min(model_limit)
                            .min(room)
                            .max(previous_budget);
                    }
                }
            }
            let store = state.database()?;
            emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), None,
                "step_end", json!({"continuing":true,"reason":"response_token_limit",
                    "retry":output_recoveries,"unfinishedToolCall":unfinished_call,
                    "responseReserve":round_preferences.max_tokens}), false);
            let mut notice = ChatEvent::progress(&run.id, &step_id, &assistant.id, "Output limit reached · retrying…", None);
            let continuation = if round_preferences.max_tokens > previous_budget {
                "Continuing with a larger response budget."
            } else {
                "Continuing in another response."
            };
            notice.notice = Some(format!("The model reached this response's output limit. {continuation}{}",
                if unfinished_call { " Unfinished tool calls were not executed." } else { "" }));
            let _ = channel.send(notice);
            let _ = run.transition_to(crate::agent_run::RunState::PreparingNextRound);
            store.update_run_status(&run.id, run.status, None, Some(&step_id))?;
            continue;
        }
        let mut text_parsed_calls = false;
        if !finalizing && calls.is_empty() && finish_reason != "refusal" && plan.backend.uses_text_tool_calls() {
            match decide_text_tool_call(&round_answer, repairs_used) {
                // Some templates emit literal tool-call text;
                // execute it through the normal permissioned dispatch.
                TextCallDecision::Execute(parsed) => {
                    calls = parsed;
                    text_parsed_calls = true;
                    let stripped = crate::tool_calls::strip_text_tool_calls(&round_answer);
                    if answer.ends_with(&round_answer) {
                        answer.truncate(answer.len() - round_answer.len());
                        answer.push_str(&stripped);
                    }
                    round_answer = stripped;
                }
                TextCallDecision::Repair { error } => {
                    repairs_used += 1;
                    answer.truncate(answer_len_before_round);
                    let repaired = protocol.assistant_message(&round_answer, &[]);
                    if crate::history::saved_native_message(&repaired).is_some() {
                        messages.push(repaired);
                    }
                    messages.push(json!({"role":"user","_continuation":true,"content":format!("The previous tool call was malformed and was not executed. Validation error: {error}. Reply with one valid tool call or a final answer.")}));
                    let _ = run.transition_to(crate::agent_run::RunState::PreparingNextRound);
                    state.database()?.update_run_status(&run.id, run.status, None, Some(&step_id))?;
                    continue;
                }
                TextCallDecision::Fail { error } => {
                    return Err(format!("Tool call repair failed: {error}. Later turns can still call tools."));
                }
                TextCallDecision::NotACall => {}
            }
        }
        check_finish_reason(&finish_reason)?;
        let reminder = if !finalizing && !tool_use_denied && calls.is_empty() && finish_reason == "stop"
            && loop_state.can_nudge_finish(verification.revision()) {
            unfinished_work_reminder(&*state.database()?, &conversation_id, ledger.as_ref(), &verification, check_run_offered)?
        } else { None };
        if let Some(reminder) = reminder {
            loop_state.mark_finish_nudged(verification.revision());
            answer.truncate(answer_len_before_round);
            state.database()?.update_message(&assistant.id, answer, reasoning, "streaming")?;
            self.seq += 1;
            let _ = channel.send(ChatEvent::draft(run, &step_id, self.seq, "Checking remaining work…", &assistant.id, answer, reasoning));
            if !wait_for_pending_checks(state, &conversation_id, &snapshot.workspace_path, verification.pending_processes(),
                || { let _ = channel.send(ChatEvent::progress(&run.id, &step_id, &assistant.id, "Waiting for checks to finish…", None)); },
                &mut cancellation).await { return Ok(false); }
            let nudge_reply = protocol.assistant_message(&round_answer, &[]);
            if crate::history::saved_native_message(&nudge_reply).is_some() {
                messages.push(nudge_reply);
            } else {
                messages.push(json!({"role":"assistant","content":round_answer}));
            }
            messages.push(json!({"role":"user","_continuation":true,"content":reminder}));
            if let Ok(store) = state.database() {
                emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), None,
                    "verify_before_finish", json!({"round":round}), false);
            }
            channel.send(ChatEvent::progress(&run.id, &step_id, &assistant.id, "Requesting checks…", None)).map_err(|e| e.to_string())?;
            let _ = run.transition_to(crate::agent_run::RunState::PreparingNextRound);
            state.database()?.update_run_status(&run.id, run.status, None, Some(&step_id))?;
            continue;
        }
        if finalizing {
            // A finalizing round answers in text. Any call it still makes is
            // suppressed: stripped from the answer and judged as no visible
            // answer for the retry/fallback decision.
            let has_markup = finish_reason != "refusal" && plan.backend.uses_text_tool_calls() && is_text_tool_call(&round_answer);
            if has_markup {
                let stripped = strip_call_markup(&round_answer);
                if answer.ends_with(&round_answer) {
                    answer.truncate(answer.len() - round_answer.len());
                    answer.push_str(&stripped);
                }
                round_answer = stripped;
                suppressed_call = true;
            }
            if !calls.is_empty() {
                suppressed_call = true;
                // Validate without consuming: a malformed call is a real
                // error, not an empty round, and the caller still needs to
                // see that this round produced calls.
                let finished = calls.validated()?;
                    // The round produced calls while finalizing, so they are
                    // suppressed rather than dispatched. The round is still
                    // recorded: the model emitted calls, and the transcript
                    // must carry them together with an explicit
                    // unknown-outcome result for each. Without this the next
                    // provider request would carry a native function_call
                    // with no matching canonical tool_call, which the
                    // Responses adapter rejects outright and which leaves a
                    // Claude `tool_use` without its `tool_result`.
                    let message = protocol.assistant_message(&round_answer, &finished);
                    messages.push(if crate::history::saved_native_message(&message).is_some() {
                        message
                    } else {
                        json!({"role":"assistant","content":round_answer,"tool_calls":finished.iter().map(|finished_call| finished_call.model_value()).collect::<Vec<_>>()})
                    });
                    for finished_call in &finished {
                        let content = crate::tool_envelope::failure_notice("suppressed-tool-call","This call was suppressed on a finalizing round and was not dispatched. Its outcome is unknown; do not automatically repeat it.",false,crate::tool_envelope::SIDE_UNKNOWN,&json!({})).to_string();
                        messages.push(json!({"role":"tool","tool_call_id":finished_call.id,"content":content}));
                    }
                    suppressed_round_recorded = true;
                    // The calls are recorded, not dispatched.
                    calls = crate::tool_calls::ToolCalls::default();
            }
        }
        let mut stalled_uncited = false;
        if needs_final_answer(finalizing, !calls.is_empty(), &round_answer) {
            // On a finalizing round a suppressed call attempt still counts
            // as no visible answer; retry once, then use the grounded result.
            let final_answer = if calls.is_empty() && !suppressed_call { &round_answer } else { "" };
            match finalization_action(final_answer, self.research_fallback.as_deref(), self.finalization_retried || final_budget_round, research_progress.stopped()) {
                FinalizationAction::Complete => {
                    // A retried stalled answer is accepted without URL
                    // citations; the collected sources are attached
                    // deterministically before the turn completes.
                    stalled_uncited = research_progress.stopped() && !answer_cites_evidence(final_answer);
                }
                FinalizationAction::Retry => {
                    self.finalization_retried = true;
                    // The superseded draft stays in the transcript for
                    // context but leaves the visible answer, so a
                    // regenerated attempt does not stack a second copy.
                    answer.truncate(answer_len_before_round);
                    // Preserve provider-owned replay context for a completed
                    // draft; suppressed calls never acquire synthetic results.
                    // A round whose suppressed calls were already recorded
                    // must not be recorded again.
                    if !suppressed_round_recorded {
                        let native_reply=protocol.assistant_message(&round_answer,&[]);
                        if calls.is_empty()&&crate::history::saved_native_message(&native_reply).is_some(){messages.push(native_reply);}
                        else if !round_answer.trim().is_empty() && !is_text_tool_call(&round_answer) {
                            messages.push(json!({"role":"assistant","content":round_answer}));
                        }
                    }
                    messages.push(json!({"role":"user","_continuation":true,"content":if research_progress.stopped() { RESEARCH_STALLED } else { FINAL_ANSWER_INSTRUCTION }}));
                    if let Ok(store) = state.database() {
                        emit_session_event(
                            &store,
                            &conversation_id,
                            Some(&run.id),
                            Some(&step_id),
                            None,
                            "finalization_retry",
                            json!({"round": round, "reason": "no_visible_answer", "finishReason": finish_reason, "reasoningLength": round_reasoning.len()}),
                            false,
                        );
                    }
                    let _ = run.transition_to(crate::agent_run::RunState::PreparingNextRound);
                    state.database()?.update_run_status(&run.id, run.status, None, Some(&step_id))?;
                    continue;
                }
                FinalizationAction::Fallback(fallback) => {
                    self.replay_answer = Some(json!(fallback));
                    *answer = strip_call_markup(answer);
                    if !answer.trim().is_empty() {
                        answer.push_str("\n\n");
                    }
                    answer.push_str(&fallback);
                    self.seq += 1;
                    channel.send(ChatEvent::new(
                        run,
                        Some(&step_id),
                        self.seq,
                        "Using completed research answer…",
                        &assistant.id,
                        &fallback,
                        "",
                        None,
                        None,
                    )).map_err(|error| error.to_string())?;
                    if let Ok(store) = state.database() {
                        emit_session_event(
                            &store,
                            &conversation_id,
                            Some(&run.id),
                            Some(&step_id),
                            None,
                            "research_answer_fallback",
                            json!({"round": round, "answerLength": fallback.len()}),
                            false,
                        );
                    }
                    return Ok(true);
                }
                FinalizationAction::Error => return Err(EMPTY_FINAL_ANSWER_ERROR.into()),
            }
        }
        let calls = calls.finish()?;
        if finish_reason == "tool_calls" && calls.is_empty() {
            return Err("Model reported tool calls but returned none.".into());
        }
        self.replay_answer = Some(if calls.is_empty() {crate::history::saved_native_message(&protocol.assistant_message(&round_answer,&calls)).unwrap_or_else(||json!(round_answer))} else {Value::Null});
        if let Ok(store) = state.database() {
            if !round_reasoning.is_empty() {
                emit_session_event(
                    &store,
                    &conversation_id,
                    Some(&run.id),
                    Some(&step_id),
                    None,
                    "reasoning",
                    json!({"text": round_reasoning, "durationMs": reasoning_started.zip(reasoning_last).map(|(start, end)| end.duration_since(start).as_secs_f64() * 1000.0)}),
                    true,
                );
            }
        }
        {
            let store = state.database()?;
            emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), None,
                "model_response", json!({"content":round_answer,"final":calls.is_empty()}), false);
        }
        if calls.is_empty() && !finalizing && !round_answer.trim().is_empty() && !mailbox.close_if_empty() {
            // The user said something while this answer was written.
            let reply = protocol.assistant_message(&round_answer, &[]);
            messages.push(if crate::history::saved_native_message(&reply).is_some() {
                reply
            } else {
                json!({"role":"assistant","content":round_answer})
            });
            answered_before_correction = true;
            let _ = run.transition_to(crate::agent_run::RunState::PreparingNextRound);
            state.database()?.update_run_status(&run.id, run.status, None, Some(&step_id))?;
            continue;
        }
        if calls.is_empty() {
            if round_answer.trim().is_empty() {
                return Err(EMPTY_FINAL_ANSWER_ERROR.into());
            }
            // Both parts of the answer count, so its whole text is replayed later.
            if answered_before_correction { self.replay_answer = None; }
            if let Some(measurement) = response_metrics.rounds.last_mut() { measurement.phase = Some("answer".into()); }
            if stalled_uncited {
                if let Some(footer) = sources_footer(&research_evidence) {
                    answer.push_str(&footer);
                    self.seq += 1;
                    channel.send(ChatEvent::new(
                        run,
                        Some(&step_id),
                        self.seq,
                        "Attaching collected sources",
                        &assistant.id,
                        &footer,
                        "",
                        None,
                        None,
                    )).map_err(|error| error.to_string())?;
                }
            }
            if let Ok(store) = state.database() {
                emit_session_event(
                    &store,
                    &conversation_id,
                    Some(&run.id),
                    Some(&step_id),
                    None,
                    "step_end",
                    json!({"round": round, "content": round_answer, "toolCallsCount": 0}),
                    false,
                );
            }
            return Ok(true);
        }
        if tool_use_denied { return Err("Tool use stopped after your denial. Send a new message to authorize further actions.".into()); }
        let mut round_model_message=protocol.assistant_message(&round_answer,&calls);
        if text_parsed_calls { crate::sse::canonicalize_text_calls(&mut round_model_message); }
        let mut round_model_saved=false;
        messages.push(round_model_message.clone());
        if let Ok(store) = state.database() {
            for call in &calls {
                emit_session_event(
                    &store,
                    &conversation_id,
                    Some(&run.id),
                    Some(&step_id),
                    Some(&call.id),
                    "tool_call",
                    json!({
                        "callId": call.id,
                        "name": call.name,
                        "arguments": call.arguments,
                    }),
                    false,
                );
            }
        }
        let tool_calls_count = calls.len();
        let research_calls_before = research_progress.calls;
        // Bounded concurrency for independent reads: consecutive
        // auto-allowed trusted reads are dispatched as a group; every
        // other call is an ordered barrier on the sequential path.
        struct PrefetchedGuard<'a> {
            state: &'a AppState,
            map: std::collections::HashMap<String, Prefetched>,
        }
        impl std::ops::Deref for PrefetchedGuard<'_> {
            type Target = std::collections::HashMap<String, Prefetched>;
            fn deref(&self) -> &Self::Target { &self.map }
        }
        impl std::ops::DerefMut for PrefetchedGuard<'_> {
            fn deref_mut(&mut self) -> &mut Self::Target { &mut self.map }
        }
        impl Drop for PrefetchedGuard<'_> {
            fn drop(&mut self) {
                for (_, mut entry) in self.map.drain() {
                    if let Some(row) = entry.audit_row.take() {
                        if let Ok(store) = self.state.database() {
                            let notice = crate::tool_envelope::failure_notice(
                                "interrupted",
                                "Prefetched read did not settle before the turn exited.",
                                false,
                                crate::tool_envelope::SIDE_NONE,
                                &json!({}),
                            );
                            let _ = store.update_message(&row.id, &json!({"request": {"interrupted": true}, "result": notice}).to_string(), "", "interrupted");
                        }
                    }
                }
            }
        }
        let mut prefetched = PrefetchedGuard { state, map: std::collections::HashMap::new() };
        let mut call_index = 0usize;
        while call_index < calls.len() {
            let mut call = calls[call_index].clone();
            let resolved = crate::tool_discovery::resolve_advertised(
                &plan.tools, &plan.tool_definitions, &call.name, call.arguments.clone(),
            );
            let (tool,arguments)=match resolved {
                Ok(resolved)=>resolved,
                Err(error)=>{
                    let store = state.database()?;
                    let rules = crate::permission_rules::load_checked(&store).ok();
                    let (decision, result) = crate::tool_discovery::rejected_call(rules.as_ref(), &call, &error);
                    tool_use_denied |= decision == "denied";
                    let row=store.append_message(&conversation_id,"tool",&json!({"request":{"connector":"Unavailable","name":call.name,"arguments":call.arguments,"callId":call.id,"runId":run.id,"stepId":step_id,"decision":decision},"result":result}).to_string(),"complete")?;
                    crate::history::remember_native_round(&store,&row,&round_model_message,&mut round_model_saved)?;
                    emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), Some(&call.id), "tool_result", json!({"messageId":row.id,"callId":call.id,"name":call.name,"decision":decision,"result":result}), false);
                    messages.push(json!({"role":"tool","tool_call_id":call.id,"content":result.to_string()}));call_index+=1;continue;
                },
            };
            let discovery_invocation=call.name!=tool.alias;
            call.name=tool.alias.clone();call.arguments=arguments;
            // Group dispatch honours every pre-dispatch gate the sequential
            // path applies: an already-recorded cancellation, a pending
            // pause, a call the repetition guard would suppress, and the
            // per-call eligibility check all decide BEFORE any dispatch.
            let group_end=if !discovery_invocation && !prefetched.contains_key(&call.id)
                && !(*cancellation.borrow() && cancel_applies(state,run_generation))
                && crate::sandbox::check_repetition(&recent_calls,&call.name,&call.arguments.to_string()).is_none() {
                blocked_calls.lock().ok().and_then(|blocked|{
                    if concurrent_read_ok(&call,plan,state,&blocked,tool_use_denied){Some(read_group_end(&calls,call_index,plan,state,&blocked,tool_use_denied,&recent_calls))}else{None}
                })
            }else{None};
            if let Some(end)=group_end.filter(|end|*end>call_index+1){
                let reserved = crate::history::reserve_native_read_round(&*state.database()?,&conversation_id,
                    &json!({"connector":tool.connector,"localServerName":tool.local_server_name(),"name":tool.tool.name,"arguments":call.arguments,"decision":"allowed","accessMode":plan.access_mode,"authorization":"auto-approved read group (reserved before dispatch)","callId":call.id,"runId":run.id,"stepId":step_id,"assistantContent":round_answer}),
                    &round_model_message,&mut round_model_saved)?;
                if calls[call_index..end].iter().any(|call| crate::hooks::has_pre_use(state, &snapshot.workspace_path, &call.name)) {
                    verification.invalidate();
                }
                prefetch_read_group(state,plan,snapshot,&conversation_id,run,&step_id,&assistant.id,round,channel,&cancellation,&mut ledger,&calls[call_index..end],&mut prefetched).await;
                if let Some(entry)=prefetched.get_mut(&call.id){entry.audit_row=reserved;}
            }
            let hook_workspace = snapshot.workspace_path.clone();
            let was_prefetched = prefetched.contains_key(&call.id);
            let prefetched_dispatched = prefetched.get(&call.id).is_some_and(|entry| entry.dispatched);
            call_index += 1;

            // Capability kills are re-checked at dispatch: a frozen catalog
            // entry offered before the kill must still deny visibly. A
            // prefetched member passed this exact gate at dispatch — its
            // real outcome is already recorded, so it is never re-labelled.
            let capability_denial = if was_prefetched { None } else { crate::capabilities::tool_capability(tool).and_then(|capability| {
                crate::capabilities::ToolPolicy::guard(state.database()).denial(capability)
            }) };
            if let Some(reason) = capability_denial {
                let result = crate::tool_envelope::failure_notice("capability-disabled", &reason, false, crate::tool_envelope::SIDE_NONE, &json!({}));
                let store = state.database()?;
                let recorded=store.append_message(&conversation_id, "tool", &json!({"request":{"connector":tool.connector,"name":tool.tool.name,"arguments":call.arguments,"callId":call.id,"runId":run.id,"stepId":step_id,"decision":"denied","authorization":"capability disabled"},"result":result}).to_string(), "complete")?;
                crate::history::remember_native_round(&store,&recorded,&round_model_message,&mut round_model_saved)?;
                emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), Some(&call.id), "tool_result", json!({"messageId":recorded.id,"result":result}), false);
                messages.push(json!({"role":"tool","tool_call_id":call.id,"content":result.to_string()}));
                continue;
            }
            if plan_mode && !plan_approved
                && !tool.trusted_read()
                && !matches!(call.name.as_str(), "plan_submit" | "ask_user" | "todo_write" | "todo_add" | "todo_update")
            {
                let result = crate::tool_envelope::failure_notice("plan-approval-required", "Plan mode: call plan_submit and get the plan approved before running mutating tools. Read-only tools, todos and plan_submit stay available.", true, crate::tool_envelope::SIDE_NONE, &json!({}));
                let store = state.database()?;
                let recorded = store.append_message(&conversation_id, "tool", &json!({"request":{"connector":tool.connector,"name":tool.tool.name,"arguments":call.arguments,"callId":call.id,"runId":run.id,"stepId":step_id,"decision":"denied","authorization":"plan approval pending"},"result":result}).to_string(), "complete")?;
                crate::history::remember_native_round(&store,&recorded,&round_model_message,&mut round_model_saved)?;
                emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), Some(&call.id), "tool_result", json!({"messageId":recorded.id,"result":result}), false);
                messages.push(json!({"role":"tool","tool_call_id":call.id,"content":result.to_string()}));
                continue;
            }
            if *cancellation.borrow() && cancel_applies(state, run_generation) {
                settle_unconsumed_reads(state, plan, &conversation_id, run, &step_id, &mut ledger, &calls, &mut prefetched, messages, &mut self.seq);
                return Ok(false);
            }
            if state.with_run_control(|control| crate::agent_run::pause_blocks_new_tool(control.pause)).unwrap_or(false) {
                let notice = crate::agent_run::pause_notice(false);
                if let Some(task) = ledger.as_mut() {
                    let _ = task.pause_before_new_tool(&call.name);
                    save_ledger(state, task);
                }
                let paused = crate::tool_envelope::failure_notice("paused", notice, false, crate::tool_envelope::SIDE_NONE, &json!({"paused":true}));
                messages.push(json!({"role":"tool","tool_call_id":call.id,"content":paused.to_string()}));
                paused_exit = true;
                settle_unconsumed_reads(state, plan, &conversation_id, run, &step_id, &mut ledger, &calls, &mut prefetched, messages, &mut self.seq);
                break;
            }
            if was_prefetched {
                // Use the exact prepared arguments that the group used.
                // Re-validating after dispatch can erase a real outcome.
                if let Some(arguments) = prefetched.get(&call.id).and_then(|entry| entry.prepared_arguments.clone()) {
                    call.arguments = arguments;
                }
            } else {
              file_tracker.inject_expected_sha256(&tool.alias, &mut call.arguments);
              match tool.prepare_arguments(call.arguments.clone()) {
                Ok(arguments) => call.arguments = arguments,
                Err(error) => {
                    let result = crate::tool_envelope::failure_notice("invalid-arguments", &error, false, crate::tool_envelope::SIDE_NONE, &json!({}));
                    let store = state.database()?;
                    let recorded=store.append_message(&conversation_id, "tool", &json!({"request":{"connector":tool.connector,"name":tool.tool.name,"arguments":call.arguments,"callId":call.id,"runId":run.id,"stepId":step_id,"decision":"invalid"},"result":result}).to_string(), "complete")?;
                crate::history::remember_native_round(&store,&recorded,&round_model_message,&mut round_model_saved)?;
                    emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), Some(&call.id), "tool_result", json!({"messageId":recorded.id,"result":result}), false);
                    messages.push(json!({"role":"tool","tool_call_id":call.id,"content":result.to_string()}));
                    continue;
                }
              }
            }
            let signature = crate::continuation::tool_signature(tool, &call.arguments);
            // A prefetched member is never "re-dispatched": its outcome is
            // real, so an uncertain sibling cannot retroactively suppress it.
            if !was_prefetched && blocked_calls.lock().map(|set|set.contains(&signature)).unwrap_or(true) {
                let skipped = crate::tool_envelope::failure_notice("uncertain-outcome-not-repeated", "A previous attempt was already recorded or may have changed data. This action was not repeated. Inspect the saved outcome.", false, crate::tool_envelope::SIDE_NONE, &json!({}));
                let store=state.database()?;let row=store.append_message(&conversation_id,"tool",&json!({"request":{"connector":tool.connector,"name":tool.tool.name,"arguments":call.arguments,"callId":call.id,"runId":run.id,"stepId":step_id,"decision":"denied","authorization":"turn replay protection"},"result":skipped}).to_string(),"complete")?;
                crate::history::remember_native_round(&store,&row,&round_model_message,&mut round_model_saved)?;
                emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), Some(&call.id), "tool_result", json!({"messageId":row.id,"result":skipped}), false);
                messages.push(json!({"role":"tool","tool_call_id":call.id,"content":skipped.to_string()}));
                continue;
            }
            // Permission rules are evaluated before the access mode: a
            // user's explicit rule is authoritative, and the access mode
            // only decides the calls no rule matched. Rules come from
            // persisted settings only — never from model output.
            let rule_decision = if was_prefetched {
                // The group passed permission checks before dispatch. A rule
                // changed afterward cannot retroactively erase its outcome.
                crate::permission_rules::Decision::Allow("auto-approved read group")
            } else {
                match crate::permission_rules::load_checked(&*state.database()?) {
                    Ok(rule_set) => crate::permission_rules::decide_for_agent_tool(&rule_set, plan.access_mode, tool, &call.arguments),
                    Err(_) => crate::permission_rules::Decision::Deny("Permission settings are unavailable or invalid.".into()),
                }
            };
            let automatic_reason = match rule_decision {
                crate::permission_rules::Decision::Allow(reason) => Some(reason),
                crate::permission_rules::Decision::Ask => None,
                crate::permission_rules::Decision::Deny(reason) => {
                    let skipped = crate::tool_envelope::failure_notice(
                        "permission-denied",
                        &reason,
                        false,
                        crate::tool_envelope::SIDE_NONE,
                        &json!({}),
                    );
                    let store = state.database()?;
                    let row = store.append_message(&conversation_id, "tool", &json!({"request":{"connector":tool.connector,"name":tool.tool.name,"arguments":call.arguments,"callId":call.id,"runId":run.id,"stepId":step_id,"decision":"denied","authorization":"permission rule"},"result":skipped}).to_string(), "complete")?;
                    crate::history::remember_native_round(&store, &row, &round_model_message, &mut round_model_saved)?;
                    emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), Some(&call.id), "tool_result", json!({"callId":call.id,"name":tool.tool.name,"decision":"denied","result":skipped,"messageId":row.id}), false);
                    messages.push(json!({"role":"tool","tool_call_id":call.id,"content":skipped.to_string()}));
                    tool_use_denied = true;
                    continue;
                }
            };
            // Freeze the exact target before approval. Never pass a model
            // command or mutable post-hook arguments to the privileged runner.
            let install = if tool.is_package_install() {
                match crate::package_install::Install::parse(&call.arguments) {
                    Ok(parsed) => Some(parsed),
                    Err(error) => {
                        let result = crate::tool_envelope::failure_notice(
                            "invalid-arguments",
                            &error,
                            false,
                            crate::tool_envelope::SIDE_NONE,
                            &json!({}),
                        );
                        let store = state.database()?;
                        let recorded = store.append_message(
                            &conversation_id,
                            "tool",
                            &json!({"request":{"connector":tool.connector,"name":tool.tool.name,"arguments":call.arguments,"callId":call.id,"runId":run.id,"stepId":step_id,"decision":"invalid"},"result":result}).to_string(),
                            "complete",
                        )?;
                        crate::history::remember_native_round(&store, &recorded, &round_model_message, &mut round_model_saved)?;
                        emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), Some(&call.id), "tool_result", json!({"messageId":recorded.id,"result":result}), false);
                        messages.push(json!({"role":"tool","tool_call_id":call.id,"content":result.to_string()}));
                        continue;
                    }
                }
            } else {
                None
            };
            let automatic_reason = if install.is_some() { None } else { automatic_reason };
            let blocked_by_denial = tool_use_denied;
            let allow = if blocked_by_denial { false } else if automatic_reason.is_some() { true } else {
                let _ = run.transition_to(crate::agent_run::RunState::AwaitingApproval);
                let _ = state.database()?.update_run_status(&run.id, run.status, None, Some(&step_id));
                let purpose = state.database()?.todos(&conversation_id).unwrap_or_default().into_iter()
                    .find(|todo| todo.status == crate::plans::IN_PROGRESS).map(|todo| todo.text);
                let (approval_id, decision) = state.approvals.request()?;
                let _pending = state.approvals.guard(&approval_id);
                let mut approval_item = crate::turn_items::ApprovalItem::new(state, channel, &conversation_id,
                    &run.id, &step_id, &assistant.id, round, &call.id, &call.name);
                self.seq += 1;
                let sent = channel.send(ChatEvent::new(
                    run,
                    Some(&step_id),
                    self.seq,
                    &format!("Awaiting approval: {}", tool.tool.name),
                    &assistant.id,
                    "",
                    "",
                    None,
                    Some(json!({"id":approval_id,"installCommand":install.as_ref().map(|request| request.preview()),"connector":tool.connector,"localServerName":tool.local_server_name(),"name":tool.tool.name,"arguments":call.arguments,"purpose":purpose})),
                ));
                if sent.is_err() { state.approvals.remove(&approval_id); return Err("The approval interface disconnected.".into()); }
                let approval_started = Instant::now();
                let decision = tokio::select! {
                    _ = cancellation.changed() => None,
                    result = tokio::time::timeout(Duration::from_secs(600),decision) => Some(match result {
                        Ok(Ok(true)) => (true, "approved"),
                        Ok(Ok(false)) => (false, "denied"),
                        Ok(Err(_)) => (false, "withdrawn"),
                        Err(_) => (false, "expired"),
                    }),
                };
                response_metrics.approval_ms = Some(response_metrics.approval_ms.unwrap_or(0.0) + approval_started.elapsed().as_secs_f64() * 1000.0);
                state.approvals.remove(&approval_id);
                if let Some((_, outcome)) = decision { approval_item.finish(outcome); }
                self.seq += 1;
                channel.send(ChatEvent::new(
                    run,
                    Some(&step_id),
                    self.seq,
                    "Approval decision recorded",
                    &assistant.id,
                    "",
                    "",
                    None,
                    Some(Value::Null),
                )).map_err(|error| error.to_string())?;
                let Some((allow, _)) = decision else {
                    settle_unconsumed_reads(state, plan, &conversation_id, run, &step_id, &mut ledger, &calls, &mut prefetched, messages, &mut self.seq);
                    return Ok(false);
                };
                allow
            };
            let approval_was_granted = allow;
            let mut gate_failure: Option<(&str, String, &str)> = None;
            if allow && !was_prefetched {
                if let Err(reason) = crate::permission_rules::recheck_nested_call(
                    state, plan.access_mode, tool, &call.arguments, automatic_reason.is_none(),
                ) {
                    gate_failure = Some(("authorization-changed", reason, "permission rule"));
                } else if let Some(reason) = crate::capabilities::tool_capability(tool).and_then(|capability| {
                    crate::capabilities::ToolPolicy::guard(state.database()).denial(capability)
                }) {
                    gate_failure = Some(("capability-disabled", reason, "capability disabled"));
                }
            }
            let budget_error = if allow && !was_prefetched && gate_failure.is_none() {
                crate::continuation::admit_tool(state, &run.id, &call.name, &call.arguments).err()
            } else { None };
            if allow && budget_error.is_none() && !was_prefetched && gate_failure.is_none() {
                // Approval and hooks can take time. Do not announce execution
                // or dispatch until current permissions and capabilities have
                // been checked again after the hook finishes.
                if crate::hooks::has_pre_use(state, &snapshot.workspace_path, &call.name) {
                    crate::snapshots::capture_before_tool(state, &conversation_id, round, &snapshot.workspace_path, None);
                    verification.invalidate();
                }
                let verdict = tokio::select! {
                    _ = cancellation.changed() => {
                        settle_unconsumed_reads(state, plan, &conversation_id, run, &step_id, &mut ledger, &calls, &mut prefetched, messages, &mut self.seq);
                        return Ok(false);
                    }
                    verdict = crate::hooks::pre_use(state, &conversation_id, &snapshot.workspace_path, &call.name, &call.arguments) => verdict,
                };
                for notice in verdict.notices {
                    let _ = channel.send(ChatEvent::progress(&run.id, &step_id, &assistant.id, &notice, None));
                }
                if *cancellation.borrow() && cancel_applies(state, run_generation) {
                    settle_unconsumed_reads(state, plan, &conversation_id, run, &step_id, &mut ledger, &calls, &mut prefetched, messages, &mut self.seq);
                    return Ok(false);
                }
                if state.with_run_control(|control| crate::agent_run::pause_blocks_new_tool(control.pause)).unwrap_or(true) {
                    let notice = crate::agent_run::pause_notice(false);
                    if let Some(task) = ledger.as_mut() {
                        let _ = task.pause_before_new_tool(&call.name);
                        save_ledger(state, task);
                    }
                    let paused = crate::tool_envelope::failure_notice("paused", notice, false, crate::tool_envelope::SIDE_NONE, &json!({"paused":true}));
                    messages.push(json!({"role":"tool","tool_call_id":call.id,"content":paused.to_string()}));
                    paused_exit = true;
                    settle_unconsumed_reads(state, plan, &conversation_id, run, &step_id, &mut ledger, &calls, &mut prefetched, messages, &mut self.seq);
                    break;
                }
                if let Some(reason) = verdict.blocked {
                    gate_failure = Some(("hook-blocked", reason, "pre-use hook"));
                } else if let Err(reason) = crate::permission_rules::recheck_nested_call(
                    state, plan.access_mode, tool, &call.arguments, automatic_reason.is_none(),
                ) {
                    gate_failure = Some(("authorization-changed", reason, "permission rule"));
                } else if let Some(reason) = crate::capabilities::tool_capability(tool).and_then(|capability| {
                    crate::capabilities::ToolPolicy::guard(state.database()).denial(capability)
                }) {
                    gate_failure = Some(("capability-disabled", reason, "capability disabled"));
                }
            }
            let allow = allow && gate_failure.is_none();
            if !allow { tool_use_denied = true; }
            let dispatched_or_ready = allow && budget_error.is_none() && (!was_prefetched || prefetched_dispatched);
            let authorization = if let Some((_, _, reason)) = &gate_failure { *reason } else if was_prefetched && !prefetched_dispatched { "group stopped before dispatch" } else if budget_error.is_some() {"turn tool-budget admission denied"} else if blocked_by_denial { "blocked by an earlier denial in this turn" } else { automatic_reason.unwrap_or("user approval decision") };
            let audit = json!({"connector":tool.connector,"localServerName":tool.local_server_name(),"name":tool.tool.name,"arguments":call.arguments,"decision":if dispatched_or_ready { "allowed" } else { "denied" },"accessMode":plan.access_mode,"authorization":authorization,"callId":call.id,"runId":run.id,"stepId":step_id,"assistantContent":round_answer});
            let row = if let Some(row)=prefetched.get_mut(&call.id).and_then(|entry|entry.audit_row.take()) {
                state.database()?.update_message(&row.id,&audit.to_string(),"","streaming")?;
                row
            } else {
                // Keep the native-context anchor streaming until its final
                // result replaces this audit payload, including denials.
                state.database()?.append_message(&conversation_id,"tool",&audit.to_string(),"streaming")?
            };
            self.last_model_message_id = row.id.clone();
            if let Err(err) = crate::history::remember_native_round(&*state.database()?, &row, &round_model_message, &mut round_model_saved) {
                if let Ok(store) = state.database() {
                    let notice = crate::tool_envelope::failure_notice(
                        "internal-error",
                        &err,
                        false,
                        crate::tool_envelope::SIDE_NONE,
                        &json!({}),
                    );
                    let _ = store.update_message(&row.id, &json!({"request": audit, "result": notice}).to_string(), "", "error");
                }
                return Err(err);
            }

            let _ = run.transition_to(crate::agent_run::RunState::ExecutingTools);
            let _ = state.database()?.update_run_status(&run.id, run.status, None, Some(&step_id));
            self.seq += 1;
            channel.send(ChatEvent::new(
                run,
                Some(&step_id),
                self.seq,
                &format!("{} {}", if dispatched_or_ready {"Executing"} else {"Blocked"}, tool.tool.name),
                &assistant.id,
                "",
                "",
                None,
                None,
            )).map_err(|error| error.to_string())?;

            let tool_exec_start = Instant::now();
            if dispatched_or_ready {
                let cmd_arg = if tool.tool.name == "execute_command" {
                    call.arguments.get("command").and_then(|v| v.as_str()).map(String::from)
                } else {
                    call.arguments.get("code").and_then(|v| v.as_str()).map(String::from)
                };
                let lang_arg = call.arguments.get("language").and_then(|v| v.as_str()).map(String::from);
                let cwd_arg = call.arguments.get("cwd").and_then(|v| v.as_str()).map(String::from);
                self.seq += 1;
                let _ = channel.send(ChatEvent {
                    run_id: Some(run.id.clone()),
                    step_id: Some(step_id.clone()),
                    seq: Some(self.seq),
                    state: Some(run.status.as_str().to_string()),
                    activity: Some(format!("Running {}", tool.tool.name)),
                    context: None,
                    pending_turn_id: None,
                    notice: None,
                    message_id: assistant.id.clone(),
                    content: String::new(),
                    reasoning: String::new(),
                    replace_draft: None,
                    approval: None,
                    elapsed_secs: Some(0.0),
                    round_index: Some(round),
                    presentation: None,
                    item: None,
                    tool_stream: Some(ToolStreamEvent::Started {
                        tool_call_id: call.id.clone(),
                        tool_name: tool.tool.name.clone(),
                        command: cmd_arg,
                        language: lang_arg,
                        cwd: cwd_arg,
                        arguments: json!({"path":call.arguments["path"],"query":call.arguments["query"],"url":call.arguments["url"]}),
                    }),
                });
            }

            let mut result = if let Some((code, reason, _)) = &gate_failure { crate::tool_envelope::failure_notice(code, reason, false, crate::tool_envelope::SIDE_NONE, &json!({"denied":true})) } else if let Some(error)=budget_error {crate::tool_envelope::failure_notice("tool-budget-blocked",&error,false,crate::tool_envelope::SIDE_NONE,&json!({"budget":true}))} else if !allow { crate::tool_envelope::failure_notice("denied", "The user denied this tool request. Do not repeat it without a new instruction.", false, crate::tool_envelope::SIDE_NONE, &json!({"denied":true})) } else {
                let args_text = call.arguments.to_string();
                // Guard: three identical calls in a row end loudly, not in a loop.
                if let Some(note) = (!was_prefetched).then(|| crate::sandbox::check_repetition(&recent_calls, &call.name, &args_text)).flatten() {
                    recent_calls.push((call.name.clone(), args_text));
                    crate::tool_envelope::failure_notice("repeated-call", &note, false, crate::tool_envelope::SIDE_NONE, &json!({}))
                } else {
                    recent_calls.push((call.name.clone(), args_text));
                    if !was_prefetched {
                        let workspace_write = call.name.strip_prefix("workspace_").is_some_and(crate::workspace::is_write_call)
                            || matches!(call.name.as_str(), "file_write" | "format_paths" | "lsp_rename" | "lsp_apply_edit");
                        // An edit of other repositories saves its own versions, with their roots.
                        let elsewhere = call.name.strip_prefix("workspace_") == Some(crate::repositories::EDIT);
                        if (workspace_write && !elsewhere) || matches!(call.name.as_str(), "shell_run" | "process_start" | "process_write" | "ptc_run" | "run_code" | "local_run_code" | "local_execute_command" | "local_install_package" | "lsp_execute_command") {
                            crate::snapshots::capture_before_tool(state, &conversation_id, round, &snapshot.workspace_path,
                                workspace_write.then_some(&call.arguments));
                        }
                    }
                    let timeout_secs = state
                        .database()
                        .map(|store| crate::sandbox::effective_timeout_secs(&store, tool.timeout().as_secs()))
                        .unwrap_or(tool.timeout().as_secs())
                        .min(operation_lifetime);
                    let execution_budget = Duration::from_secs(timeout_secs);
                    let mut dispatch_args = call.arguments.clone();
                    crate::process_tools::limit_wait(&call.name, &mut dispatch_args, execution_budget);
                    let app_state: &AppState = state;
                    let mut pending_events: Vec<crate::harness::PendingEvent> = Vec::new();
                    let emit_tool_channel = channel.clone();
                    let emit_tool_call_id = call.id.clone();
                    let emit_tool_run_id = run.id.clone();
                    let emit_tool_step_id = step_id.clone();
                    let emit_tool_msg_id = assistant.id.clone();
                    let emit_tool_state = run.status.as_str().to_string();
                    let emit_tool_act = format!("Executing {}", tool.tool.name);
                    let tool_chunk_cb: crate::execution::ChunkCallback = std::sync::Arc::new(move |stream_name, chunk_text| {
                        let _ = emit_tool_channel.send(ChatEvent {
                            run_id: Some(emit_tool_run_id.clone()),
                            step_id: Some(emit_tool_step_id.clone()),
                            seq: Some(0),
                            state: Some(emit_tool_state.clone()),
                            activity: Some(emit_tool_act.clone()),
                            context: None,
                            pending_turn_id: None,
                            notice: None,
                            message_id: emit_tool_msg_id.clone(),
                            content: String::new(),
                            reasoning: String::new(),
                            replace_draft: None,
                            approval: None,
                            elapsed_secs: Some(tool_exec_start.elapsed().as_secs_f64()),
                            round_index: Some(round),
                            presentation: None,
                            item: None,
                            tool_stream: Some(ToolStreamEvent::OutputChunk {
                                tool_call_id: emit_tool_call_id.clone(),
                                stream: stream_name.to_string(),
                                chunk: chunk_text.to_string(),
                            }),
                        });
                    });
                    let catalog_name = matches!(call.name.as_str(), "run_code" | "file_write" | "file_read");
                    if !was_prefetched && dispatched_or_ready && catalog_name {
                        if let Some(task) = ledger.as_mut() {
                            if let Ok(store) = state.database() {
                                begin_catalog_op(&store, task, &call.id, &call.name);
                            }
                        }
                    }
                    let catalog_db = state.db_path.clone();
                    let catalog_task = ledger.as_ref().map(|task| task.id.clone()).unwrap_or_default();
                    // The outcome keeps the Elapsed variant so timeout is
                    // normalized with a typed cause, not a magic string.
                    // A prefetched group member consumes its already
                    // dispatched outcome; the durable catalog op settles
                    // here on the shared ledger in call order.
                    let outcome = if let Some(pre) = prefetched.remove(&call.id) {
                        pending_events.extend(pre.events);
                        if pre.catalog {
                            if let Some(task) = ledger.as_mut() {
                                if let Ok(store) = state.database() {
                                    if let Ok(Some(fresh)) = store.research_task(&task.id) {
                                        *task = fresh;
                                    }
                                    match &pre.outcome {
                                        Some(Ok(Ok(value))) => settle_catalog_op(&store, task, &call.id, value),
                                        outcome => settle_interrupted_catalog_read(&store, task, &call.id, outcome),
                                    }
                                }
                            }
                        }
                        pre.outcome
                    } else {
                    tokio::select! {
                        _ = cancellation.changed() => None,
                        result = tokio::time::timeout(tool.call_deadline(execution_budget, true), async {
                            if let Some(request) = install {
                                if !approval_was_granted || automatic_reason.is_some() || was_prefetched {
                                    return Err("Missing one-time package approval.".into());
                                }
                                request.run(state).await
                            } else if tool.is_harness() {
                                let emit_run = run.id.clone();
                                let emit_step = step_id.clone();
                                let emit_message = assistant.id.clone();
                                let emit_channel = channel.clone();
                                let emit: std::sync::Arc<dyn Fn(String, Option<Value>) + Send + Sync> =
                                    std::sync::Arc::new(move |activity, approval| {
                                        // Channel-only progress (self.seq 0); durability comes from audit rows.
                                        let _ = emit_channel.send(ChatEvent::progress(
                                            &emit_run,
                                            &emit_step,
                                            &emit_message,
                                            &activity,
                                            approval,
                                        ));
                                    });
                                let ctx = crate::harness::HarnessCtx {
                                    state: app_state,
                                    snapshot: snapshot.clone(),
                                    conversation_id: conversation_id.clone(),
                                    run_id: run.id.clone(),
                                    step_id: step_id.clone(),
                                    access_mode: plan.access_mode,
                                    depth: thread_depth,
                                    preset_id: preset_id.clone(),
                                    inherit_tools: &plan.tools,
                                    emit,
                                };
                                let catalog = matches!(call.name.as_str(), "run_code" | "file_write" | "file_read");
                                if catalog {
                                    let config = state.database()?.execution_config()?;
                                    let path = snapshot.workspace_path.clone();
                                    let value = run_catalog_and_record(&catalog_db, &catalog_task, &path, config, &call.id, &call.name, call.arguments.clone()).await?;
                                    if let Some(task) = ledger.as_mut() {
                                        if let Ok(store) = state.database() {
                                            if let Ok(Some(fresh)) = store.research_task(&task.id) {
                                                *task = fresh;
                                            }
                                        }
                                    }
                                    Ok(value)
                                } else {
                                    match crate::harness::execute_for_call(&ctx, &call.name, dispatch_args, Some(&call.id)).await {
                                        Ok(outcome) => {
                                            pending_events.extend(outcome.events);
                                            Ok(outcome.value)
                                        }
                                        Err(error) => Err(error),
                                    }
                                }
                            } else {
                                let mcp_ui = tool.is_mcp().then(|| {
                                    crate::mcp_input::CallUi::new(
                                        state.mcp_inputs.clone(),
                                        progress_emit(channel, &run.id, &step_id, &assistant.id),
                                    )
                                });
                                tool.call_with_execution_budget(call.arguments.clone(), Some(tool_chunk_cb), mcp_ui, execution_budget).await
                            }
                        }) => Some(result),
                    }
                    };
                    for event in pending_events.drain(..) {
                        self.seq += 1;
                        let _ = state.database()?.append_run_event(&crate::agent_run::RunEvent {
                            run_id: run.id.clone(),
                            seq: self.seq as u64,
                            step_id: step_id.clone(),
                            tool_call_id: Some(call.id.clone()),
                            event_type: event.event_type,
                            payload: event.payload,
                            created_at: crate::store::now(),
                        });
                    }
                    let duration_ms = tool_exec_start.elapsed().as_millis();
                    if dispatched_or_ready {
                        response_metrics.tools_ms = Some(response_metrics.tools_ms.unwrap_or(0.0) + tool_exec_start.elapsed().as_secs_f64() * 1000.0);
                        let exit_code = match &outcome {
                            Some(Ok(Ok(val))) => val.get("exitCode").and_then(|v| v.as_i64()).map(|c| c as i32),
                            _ => None,
                        };
                        let error_info = match &outcome {
                            Some(Ok(Ok(val))) => tool_execution_error(val),
                            Some(Ok(Err(err))) => Some(err.clone()),
                            Some(Err(_)) => Some("Tool request timed out.".into()),
                            None => Some("Cancelled".into()),
                        };
                        self.seq += 1;
                        let _ = channel.send(ChatEvent {
                        run_id: Some(run.id.clone()),
                        step_id: Some(step_id.clone()),
                        seq: Some(self.seq),
                        state: Some(run.status.as_str().to_string()),
                        activity: Some(format!("Finished {}", tool.tool.name)),
                        context: None,
                        pending_turn_id: None,
                        notice: None,
                        message_id: assistant.id.clone(),
                        content: String::new(),
                        reasoning: String::new(),
                            replace_draft: None,
                        approval: None,
                        elapsed_secs: Some(tool_exec_start.elapsed().as_secs_f64()),
                        round_index: Some(round),
                        presentation: None,
                        item: None,
                        tool_stream: Some(ToolStreamEvent::Finished {
                            tool_call_id: call.id.clone(),
                            exit_code,
                            duration_ms,
                            error: error_info,
                        }),
                        });
                    }
                    match outcome {
                        None => {
                            let processes = state.processes.settle_cancelled_shells(&run.id).await;
                            let mut cancelled = crate::tool_envelope::normalize_error(
                                "Cancelled; the action may already have changed data.",
                                crate::tool_envelope::Cause { cancelled: true, ..Default::default() },
                                tool.envelope_family(),
                            );
                            if let Some(process) = processes.first() {
                                cancelled["data"] = process.clone();
                                cancelled["data"]["processes"] = json!(processes);
                            }
                            let store = state.database()?;
                            store.update_message(&row.id,&json!({"request":audit,"result":cancelled}).to_string(),"","interrupted")?;
                            verification.observe(&call.name, &call.arguments, &cancelled, development_task);
                            if let Some(task) = ledger.as_mut() {
                                task.context.verification = verification.clone();
                                persist_tool_outcome(&store, task, &call.name, Some(call.id.clone()), &cancelled, !tool.trusted_read())?;
                            }
                            emit_session_event(&store, &conversation_id, Some(&run.id), Some(&step_id), Some(&call.id),
                                "tool_result", json!({"messageId":row.id,"name":tool.tool.name,"result":cancelled}), false);
                            drop(store);
                            settle_unconsumed_reads(state, plan, &conversation_id, run, &step_id, &mut ledger, &calls, &mut prefetched, messages, &mut self.seq);
                            return Ok(false);
                        },
                        // Model-visible results normalize once at this
                        // boundary: backend values keep their typed data
                        // (envelopes pass through), dispatch errors become
                        // failure envelopes, and caller-side timeouts are
                        // explicitly unknown-side-effect outcomes.
                        Some(Ok(Ok(value))) => crate::tool_envelope::normalize(value, tool.envelope_family()),
                        Some(Ok(Err(error))) => crate::tool_envelope::normalize_error(&error, crate::tool_envelope::Cause::default(), tool.envelope_family()),
                        Some(Err(_)) => {
                            let processes = state.processes.settle_cancelled_shells(&run.id).await;
                            let mut timed_out = crate::tool_envelope::normalize_error("Tool request timed out. Its outcome may be unknown.", crate::tool_envelope::Cause { timeout: true, ..Default::default() }, tool.envelope_family());
                            if let Some(process) = processes.first() {
                                timed_out["data"] = process.clone();
                                timed_out["data"]["processes"] = json!(processes);
                            }
                            timed_out
                        },
                    }
                }
            };

            file_tracker.observe_result(&result);
            let web_calls = research_progress.calls;
            let evidence_count = research_progress.evidence.len();
            research_progress.observe(&tool.tool.name, &result);
            if research_progress.calls != web_calls {
                if research_progress.evidence.len() > evidence_count {
                    segment_made_progress = true;
                    loop_state.note_progress();
                }
            } else if dispatched_or_ready && !crate::tool_envelope::failed(&result)
                && !matches!(result["responseStatus"].as_str(), Some("declined" | "withdrawn" | "unanswered"))
            {
                let new_call = completed_calls.insert(signature);
                let mutated = !tool.trusted_read();
                if mutated {
                    // After a mutation, re-reading edited files or re-running the
                    // same build/test command reflects new state and counts as progress.
                    completed_calls.clear();
                }
                let waited_for_process = matches!(call.name.as_str(), "process_poll" | "check_report" | "verification_report")
                    && tool_exec_start.elapsed() >= Duration::from_secs(1);
                if new_call || mutated || waited_for_process {
                    segment_made_progress = true;
                    loop_state.note_progress();
                }
            }
            // The taste profile learns from DECISIONS the user made, not
            // from calls the access mode approved on their own. An
            // auto-approved call carries no signal about the user's
            // taste, so it is deliberately not recorded.
            if !blocked_by_denial && !was_prefetched && automatic_reason.is_none() {
                let decision = if approval_was_granted {
                    crate::taste::Decision::Accepted
                } else {
                    crate::taste::Decision::Rejected
                };
                if let Ok(store) = state.database() {
                    let _ = crate::taste::record(
                        &store,
                        &conversation_id,
                        &tool.tool.name,
                        decision,
                        &call.arguments,
                        &result,
                    );
                }
            }
            if matches!(tool.tool.name.as_str(), "weather" | "get_weather" | "search" | "visit" | "web_search" | "web_open" | "web_find" | "web_fetch" | "web_fetch_url") {
                collect_evidence(&result, &mut research_evidence);
            }
            if plan_mode && !plan_approved && call.name == "plan_submit"
                && result["data"]["approved"] == Value::Bool(true)
            {
                plan_approved = true;
                let submitted = call.arguments["plan"].as_str().unwrap_or_default().trim().to_string();
                if let Ok(store) = state.database() {
                    if store.todos(&conversation_id).unwrap_or_default().is_empty() {
                        let seeded = crate::plans::parse_plan_steps(&submitted);
                        if !seeded.is_empty() { let _ = store.save_todos(&conversation_id, &seeded); }
                    }
                }
            }
            verification.observe(&tool.verification_name(), &call.arguments, &result, development_task);
            if matches!(call.name.as_str(), "worktree_enter" | "worktree_exit")
                && !crate::tool_envelope::failed(&result)
            {
                if let Ok(store) = state.database() {
                    if let Ok(Some(path)) = crate::workspace_ui::task_workspace(&store, &conversation_id) {
                        snapshot.workspace_path = path;
                    }
                }
            }
            let deliverable_missing = matches!(call.name.as_str(), "file_write" | "create_file" | "run_code")
                && result["isError"] == Value::Bool(true);
            let mut follow_up: Option<String> = None;
            match crate::continuation::continuation_after_tool(plan_mode, &call.name, &result, corrections_used, deliverable_missing) {
                crate::continuation::Continuation::Proceed { evidence } => {
                    if evidence_note.is_none() {
                        evidence_note = evidence;
                    }
                }
                crate::continuation::Continuation::CorrectOnce { reason } => {
                    corrections_used = corrections_used.saturating_add(1);
                    follow_up = Some(format!("{reason} Correct the failed step using the tool result, then continue the remaining work."));
                }
                crate::continuation::Continuation::Partial { unresolved } => {
                    self.partial_work = true;
                    let named = unresolved.join("; ");
                    self.research_fallback = Some(format!("Partial result. Unresolved: {named}"));
                    self.finalization_retried = false;
                    follow_up = Some(format!("Budget or checklist limit reached. Answer from the results already collected and name this unresolved work: {named}. Do not call tools."));
                }
                crate::continuation::Continuation::Stop { message, retryable } => {
                    if !retryable {
                        if let Ok(mut set) = blocked_calls.lock() { set.insert(crate::continuation::tool_signature(tool, &call.arguments)); }
                    }
                    if result["denied"] == Value::Bool(true) {
                        tool_use_denied = true;
                    }
                    let _ = message;
                }
            }

            // Image bytes never enter the audit row or the model transcript:
            // automation captures and workspace document reads both strip
            // image parts into conversation-owned artifacts that
            // add_model_images rehydrates only for vision-capable models.
            if matches!(tool.connector.as_str(), "Browser" | "Computer" | "Device")
                || (tool.connector == "Workspace" && matches!(tool.tool.name.as_str(), "document_read" | "view_image" | "media_inspect"))
            {
                if let Err(error) = crate::automation::capture_images(&mut result, &*state.database()?, &conversation_id, &run.id, &tool.tool.name) {
                    result = crate::tool_envelope::normalize_error(&error, crate::tool_envelope::Cause::default(), tool.envelope_family());
                }
            }

            if tool.is_mcp() {
                crate::automation::capture_connector_images(&mut result, &*state.database()?, &conversation_id, &run.id, &tool.tool.name);
            }

            // Excerpt size follows the tokens still free after the counted
            // input and response reserve; full results stay in artifacts.
            let catalog_recorded = matches!(call.name.as_str(), "run_code" | "file_write" | "file_read") && dispatched_or_ready;
            let excerpt_chars = crate::artifacts::excerpt_budget(
                plan.context_length,
                self.input_tokens,
                round_preferences.max_tokens,
            );
            if plan.goal.is_some() {
                result["metadata"]["auditId"] = json!(row.id);
            }
            let (bounded_val, artifact_id) = crate::artifacts::capture_tool_result(
                result,
                &tool.tool.name,
                &conversation_id,
                Some(&run.id),
                excerpt_chars,
                |artifact| state.database()?.save_artifact(artifact),
            );
            let mut bounded_val = bounded_val;
            if dispatched_or_ready {
                if !*cancellation.borrow() && crate::hooks::has_post_use(state, &hook_workspace, &call.name) {
                    // A post hook runs after check reporting and may rewrite
                    // files even when it returns no note or is interrupted.
                    crate::snapshots::capture_before_tool(state, &conversation_id, round, &hook_workspace, None);
                    verification.invalidate();
                }
                let note = if *cancellation.borrow() {
                    None
                } else {
                    tokio::select! {
                        biased;
                        _ = cancellation.changed() => Some("Post-tool hook interrupted; its side effects may already have occurred.".into()),
                        note = crate::hooks::post_use(state, &conversation_id, &hook_workspace, &call.name, &call.arguments, &bounded_val, "approved") => note,
                    }
                };
                if let Some(note) = note {
                    // Survives artifact bounding: applied after it, separate field.
                    bounded_val["hookNote"] = json!(note);
                }
            }
            state.database()?.update_message(&row.id,&json!({"request":audit,"result":bounded_val}).to_string(),"","complete")?;
            let mut reply = json!({"role":"tool","tool_call_id":call.id,"content":bounded_val.to_string()});
            if tool.alias == "workspace_read_file" && tool.connector == "Workspace" && call.arguments["force_full"] != true {
                reply["_lmcode_read_root"] = json!(crate::retrieval::recall::hash(&snapshot.workspace_path));
            }
            messages.push(reply);
            if let Some(task) = ledger.as_mut() {
                task.context.verification = verification.clone();
                let store = state.database()?;
                if catalog_recorded {
                    store.save_research_task(task)?;
                } else {
                    persist_tool_outcome(&store, task, &call.name, Some(call.id.clone()), &bounded_val, !tool.trusted_read())?;
                }
            }
            if let Some(follow_up) = follow_up {
                messages.push(json!({"role":"user","_continuation":true,"content":follow_up}));
            }
            if let Ok(store) = state.database() {
                emit_session_event(
                    &store,
                    &conversation_id,
                    Some(&run.id),
                    Some(&step_id),
                    Some(&call.id),
                    "tool_result",
                    json!({
                        "callId": call.id,
                        "name": tool.tool.name,
                        "decision": if dispatched_or_ready { "allowed" } else { "denied" },
                        "result": bounded_val,
                        "artifactId": artifact_id,
                        "messageId":row.id,
                    }),
                    false,
                );
            }
        }
        if plan_mode && plan_approved && !paused_exit {
            let todos = state.database()?.todos(&conversation_id)?;
            refresh_plan_focus(messages, &todos);
        }
        if plan.supports_images {
            if let Ok(store) = state.database() {
                if let Err(err) = crate::automation::add_model_images(messages, &store, &conversation_id) {
                    eprintln!("Could not rehydrate model images for round: {err}");
                }
            }
        }
        if paused_exit {
            return Ok(false);
        }
        if !tool_use_denied && research_progress.stopped() {
            self.partial_work = true;
            let unresolved = "Unresolved: repeated lookups provided no new evidence.";
            self.research_fallback = Some(format!("{RESEARCH_STALLED_FALLBACK}\n\n{unresolved}"));
            messages.push(json!({"role":"user","_continuation":true,"content":format!("{RESEARCH_STALLED}\n\n{unresolved}")}));
            let mut event = ChatEvent::progress(&run.id, &step_id, &assistant.id, "Research stopped · preparing answer…", None);
            event.notice = Some("Recent lookups provided no new evidence. Preparing an answer from the collected results.".into());
            channel.send(event).map_err(|e| e.to_string())?;
        } else if !tool_use_denied && research_progress.calls > research_calls_before && research_progress.stagnant == 2 {
            messages.push(json!({"role":"user","_continuation":true,"content":"The last web calls added no new evidence. Do not rephrase the same search. Read an unvisited source, change the source or research approach, or answer from existing evidence and explain the gap."}));
        }
        let _ = run.transition_to(crate::agent_run::RunState::PreparingNextRound);
        let _ = state.database()?.update_run_status(&run.id, run.status, None, Some(&step_id));
        if let Ok(store) = state.database() {
            emit_session_event(
                &store,
                &conversation_id,
                Some(&run.id),
                Some(&step_id),
                None,
                "step_end",
                json!({"round": round, "content": round_answer, "toolCallsCount": tool_calls_count}),
                false,
            );
        }
    }
    Err(EMPTY_FINAL_ANSWER_ERROR.into())
    }.await;
        for text in mailbox.close() {
            // The run ended first. The next turn of this thread still sees it.
            record_correction(state, &conversation_id, &run.id, &text, false);
        }
        if let (Some(task_id), true) = (self.research_task_id.as_deref(), plan.goal.is_some()) {
            if let Ok(store) = state.database() {
                verification.refresh_goal_evidence(&store, &conversation_id, &snapshot.workspace_path);
                if let Ok(Some(mut task)) = store.research_task(task_id) {
                    task.context.verification = verification.clone();
                    if let Err(err) = store.save_research_task(&task) {
                        eprintln!("Could not save goal verification state: {err}");
                    }
                }
            }
        }
        self.outcome = Some(verification.outcome());
        result
    }
}

#[tauri::command(async)]
pub fn cancel_generation(
    state: State<'_, AppState>,
    conversation_id: Option<String>,
) -> Result<(), String> {
    if let Some(signals) = state.session_runs.target(conversation_id.as_deref())? {
        signals.request_cancel()?;
    } else {
        state.with_run_control(|control| {
            crate::agent_run::request_cancel(control);
            state.cancel_signal().send_replace(true);
        })?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn pause_generation(
    state: State<'_, AppState>,
    conversation_id: Option<String>,
) -> Result<(), String> {
    if let Some(signals) = state.session_runs.target(conversation_id.as_deref())? {
        crate::agent_run::apply_pause(
            &mut *signals
                .control
                .lock()
                .map_err(|_| "Run control is unavailable.")?,
        );
    } else {
        state.with_run_control(crate::agent_run::apply_pause)?;
    }
    Ok(())
}

mod recovery;
pub use recovery::prepare_task_resume;
use recovery::{failed_round_key, recoverable_chat_channel, restore_resume_guard, FailedModelRound};

pub(crate) fn append_checkpoint(messages: &mut [Value], note: &str) -> bool {
    let Some(message) = messages
        .iter_mut()
        .rev()
        .find(|message| message["role"] == "user")
    else {
        return false;
    };
    match message.get_mut("content") {
        Some(Value::String(text)) => {
            text.push_str("\n\n");
            text.push_str(note);
            true
        }
        Some(Value::Array(parts)) => {
            parts.push(json!({"type":"text","text":note}));
            true
        }
        _ => false,
    }
}

#[tauri::command(async)]
pub fn resume_generation(
    state: State<'_, AppState>,
    conversation_id: String,
    task_id: Option<String>,
) -> Result<Value, String> {
    let _turn = state.turns.acquire(&conversation_id)?;
    let staged = prepare_task_resume(&*state.database()?, &conversation_id, task_id.as_deref())?;
    Ok(json!({
        "taskId": staged.task_id,
        "question": staged.question,
        "pending": staged.pending,
        "completed": staged.completed,
        "checkpoint": staged.checkpoint,
    }))
}

#[tauri::command(async)]
pub fn restart_generation(
    state: State<'_, AppState>,
) -> Result<crate::agent_run::RestartReport, String> {
    let _lease = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for active responses to finish before recovering interrupted tasks.")?;
    let store = state.database()?;
    crate::research_tasks::recover_interrupted(&store)
}

fn cancel_applies(state: &AppState, generation: u64) -> bool {
    *state.cancel_signal().borrow()
        && state
            .with_run_control(|control| {
                crate::agent_run::cancel_matches(control.cancel_generation, generation)
            })
            .unwrap_or(true)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn send_message(
    state: State<'_, AppState>,
    expected_harness: Option<String>,
    conversation_id: String,
    content: String,
    connector_ids: Option<Vec<String>>,
    connector_tools: Option<Vec<crate::connectors::ToolSelection>>,
    plan_mode: Option<bool>,
    reasoning_mode: Option<crate::store::ReasoningMode>,
    channel: Channel<tauri::ipc::InvokeResponseBody>,
    recovery_id: Option<String>,
    resume_failed_message_id: Option<String>,
    resume_task_id: Option<String>,
) -> Result<(), String> {
    send_registered_turn(
        &state,
        expected_harness,
        conversation_id,
        content,
        connector_ids,
        connector_tools,
        plan_mode,
        reasoning_mode,
        channel,
        recovery_id,
        resume_failed_message_id,
        resume_task_id,
    )
    .await
}

/// Shared by IPC and loopback integration tests so queue ownership and the
/// model turn are exercised together.
#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn send_registered_message(
    state: &AppState,
    conversation_id: String,
    content: String,
    connector_ids: Option<Vec<String>>,
    connector_tools: Option<Vec<crate::connectors::ToolSelection>>,
    plan_mode: Option<bool>,
    reasoning_mode: Option<crate::store::ReasoningMode>,
    channel: Channel<tauri::ipc::InvokeResponseBody>,
    recovery_id: Option<String>,
) -> Result<(), String> {
    send_registered_turn(
        state,
        None,
        conversation_id,
        content,
        connector_ids,
        connector_tools,
        plan_mode,
        reasoning_mode,
        channel,
        recovery_id,
        None,
        None,
    )
    .await
}

mod registered_turn;
pub(crate) use registered_turn::send_registered_turn;

/// The real parent turn, callable with a plain `&AppState` so tests can drive
/// the same orchestration the IPC command exposes.
#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn send_message_inner(
    state: &AppState,
    conversation_id: String,
    content: String,
    connector_ids: Option<Vec<String>>,
    connector_tools: Option<Vec<crate::connectors::ToolSelection>>,
    plan_mode: Option<bool>,
    reasoning_mode: Option<crate::store::ReasoningMode>,
    channel: Channel<ChatEvent>,
) -> Result<(), String> {
    send_message_with_pending(
        state,
        None,
        conversation_id,
        content,
        connector_ids,
        connector_tools,
        plan_mode,
        reasoning_mode,
        channel,
        None,
        None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn send_message_with_pending(
    state: &AppState,
    pinned: Option<String>,
    conversation_id: String,
    content: String,
    connector_ids: Option<Vec<String>>,
    connector_tools: Option<Vec<crate::connectors::ToolSelection>>,
    plan_mode: Option<bool>,
    reasoning_mode: Option<crate::store::ReasoningMode>,
    channel: Channel<ChatEvent>,
    pending: Option<crate::store::PendingTurn>,
    resume: Option<FailedModelRound>,
) -> Result<(), String> {
    let recovery_only = resume.is_some();
    let content = resume
        .as_ref()
        .map_or(content, |saved| saved.request.clone());
    let response_started = Instant::now();
    // A model turn holds the **shared** lease of the operation gate: several
    // conversations can run at once, and an exclusive operation (a provider
    // edit, a credential change) still cannot run while any turn is in
    // flight. The per-conversation lock keeps one turn at a time per
    // conversation.
    let _lease = state
        .operation
        .try_shared()
        .map_err(|_| "Another operation is in progress. Try again when it finishes.")?;
    // Registered turns already hold this lock while queued. Direct test
    // callers still acquire it here, as before.
    let _turn = if pending.is_none() && !recovery_only {
        Some(state.turns.acquire(&conversation_id)?)
    } else {
        None
    };
    // Establish the run and its interrupt subscription before any preparation
    // awaits. A Stop/Pause during assembly belongs to this generation.
    let (run_generation, mut cancellation) = state.with_run_control(|control| {
        let cancel = state.cancel_signal();
        if crate::session_runs::in_session_scope() {
            crate::session_runs::begin_pending_generation(control, &cancel)
        } else {
            Ok(crate::agent_run::begin_generation(control, &cancel))
        }
    })??;
    if content.trim().is_empty() || crate::attachments::exceeds_message_limit(&content) {
        return Err(
            "Enter a message within 1 MiB of text or 16 MiB with encoded attachments.".into(),
        );
    }
    {
        let store = state.database()?;
        if let Some(path) = crate::workspace_ui::task_workspace(&store, &conversation_id)?
            .filter(|path| !path.is_empty())
        {
            crate::workspace::Workspace::open(&path)?;
        }
    }
    // Resolve the pinned account before any direct API preparation. CLI
    // drivers own their session history, tool permissions and image transport.
    let instance = crate::external_harnesses::effective_instance(&*state.database()?, &conversation_id)?;
    if pinned.as_ref().is_some_and(|id| id != &instance) {
        return Err("The agent changed while this request was queued. Review the saved request.".into());
    }
    if instance != crate::external_harnesses::HarnessKind::Native.id() {
        if recovery_only || pending.as_ref().is_some_and(|p| p.resume_task_id.is_some()) {
            return Err("Switch back to the original API provider to resume this task.".into());
        }
        return crate::provider_hub::runner::run_provider_turn(
            state,
            &instance,
            &conversation_id,
            &content,
            pending.as_ref(),
            plan_mode.unwrap_or(false),
            &channel,
            &mut cancellation,
        )
        .await
        .map(|_| ());
    }
    // A turn nobody composed in the window names no tools: a scheduled task, a
    // task of another thread, a phone, the voice agent. Its thread has its own.
    let (connector_ids, connector_tools) = match connector_ids {
        Some(ids) => (ids, connector_tools),
        None => {
            let saved = state.database()?.conversation_tools(&conversation_id)?;
            (saved.sources, Some(saved.tools))
        }
    };
    let resumed_task = if let Some(id) = pending
        .as_ref()
        .and_then(|request| request.resume_task_id.as_deref())
    {
        Some(
            state
                .database()?
                .research_task(id)?
                .filter(|task| task.conversation_id == conversation_id)
                .ok_or("The saved task is unavailable.")?,
        )
    } else {
        None
    };
    let mut plan = tokio::select! {
        biased;
        _ = cancellation.changed() => return Err("Message cancelled before generation; it was not saved.".into()),
        result = assemble_turn_for_task(
        state,
        &conversation_id,
        &content,
        connector_ids,
        connector_tools,
        TurnOptions {
            reasoning_override: reasoning_mode,
            plan_mode: !recovery_only && plan_mode.unwrap_or(false),
            resumed_task: resumed_task.as_ref(),
            retry_failed_round: recovery_only,
            restore_connectors: true,
            ..Default::default()
        },
        ) => result?,
    };
    let presentation_mode = state
        .database()?
        .presentation_mode(Some(&conversation_id))?
        .effective_mode;
    let plan_mode = !recovery_only && plan_mode.unwrap_or(false);
    if let Some(saved) = &resume {
        if saved.selection != plan.selection {
            return Err(
                "Select the model used by the failed response before continuing it.".into(),
            );
        }
        let shares = crate::retrieval::sharing::shares(
            &*state.database()?,
            &plan.workspace_path,
            plan.selection.provider_id.as_deref(),
        );
        if let Some(source) = crate::retrieval::recall::withdrawn(&saved.history, shares) {
            return Err(format!("The saved request includes {source} you no longer share with this provider. Send a new message instead."));
        }
        if crate::retrieval::recall::legacy_history(&saved.history) {
            return Err("This older retry contains saved project context. Send a new message to refresh it.".into());
        }
        plan.tools.clear();
        plan.tool_definitions.clear();
    }
    if let Some(notice) = &plan.tool_notice {
        let mut event = ChatEvent::progress("", "", "", "Preparing request…", None);
        event.notice = Some(notice.clone());
        let _ = channel.send(event);
    }
    if plan.reopened {
        // This model has room for turns an earlier one had to leave out.
        state.database()?.reopen_compaction(&conversation_id)?;
    }
    let mut messages = build_turn_messages(&plan);
    if let Some(saved) = &resume {
        messages = saved.history.clone();
        messages.push(json!({
            "role":"user", "_continuation":true,
            "content":"Finish the original request using the recorded tool outcomes. Report unresolved or uncertain work explicitly. This recovery round has no tools."
        }));
    } else if let Some(task_id) = pending
        .as_ref()
        .and_then(|request| request.resume_task_id.as_deref())
    {
        let staged = prepare_task_resume(&*state.database()?, &conversation_id, Some(task_id))?;
        append_checkpoint(&mut messages, &staged.checkpoint);
    }
    let input_tokens = tokio::select! {
        biased;
        _ = cancellation.changed() => return Err("Message cancelled before generation; it was not saved.".into()),
        result = prepare_context_or_compact(
            state,
            &conversation_id,
            &plan,
            &plan.preferences,
            &mut messages,
            false,
            recovery_only,
            false,
            None,
            Some("turn_start"),
        ) => result?,
    };
    let model_content = &messages.last().ok_or("Missing current user message.")?["content"];
    let mut snapshot = tokio::select! {
        biased;
        _ = cancellation.changed() => return Err("Message cancelled before generation; it was not saved.".into()),
        result = crate::subagents::snapshot_for_conversation(state, &conversation_id) => result?,
    };
    snapshot.workspace_path.clone_from(&plan.workspace_path);
    snapshot.allowed_tool_aliases = plan.tools.iter().map(|tool| tool.alias.clone()).collect();
    let run_id = format!("run-{}", uuid::Uuid::new_v4());
    let now = crate::store::now();
    let mut run = crate::agent_run::RunRecord {
        id: run_id.clone(),
        conversation_id: conversation_id.clone(),
        status: crate::agent_run::RunState::Preparing,
        model_provider: plan.selection.provider_id.clone(),
        model_id: Some(plan.selection.model_id.clone()),
        checkpoint: None,
        error: None,
        created_at: now,
        updated_at: now,
    };
    let (assistant, initial_task, start_seq) = {
        let store = state.database()?;
        let tx = rusqlite::Transaction::new_unchecked(
            &store.connection,
            rusqlite::TransactionBehavior::Immediate,
        )
        .map_err(|error| error.to_string())?;
        let assistant = if recovery_only {
            store.save_setting(
                &failed_round_key(&conversation_id),
                &Option::<FailedModelRound>::None,
            )?;

            store.insert_message_row(
                &conversation_id,
                "assistant",
                "",
                "streaming",
                store.next_message_time(&conversation_id)?,
            )?
        } else if let Some(request) = &pending {
            store.begin_pending_turn(&conversation_id, &content, model_content, &request.id)?
        } else {
            store.begin_turn_with_model_content(&conversation_id, &content, model_content)?
        };
        store.save_run(&run)?;
        let initial_task = start_turn_ledger(
            &store,
            &conversation_id,
            &content,
            &run.id,
            &plan,
            pending
                .as_ref()
                .and_then(|request| request.resume_task_id.as_deref()),
        )?;
        let record_start = |event_type: &str, payload: Value| {
            store.append_session_event(&crate::sessions::SessionEvent {
                id: uuid::Uuid::new_v4().to_string(),
                conversation_id: conversation_id.clone(),
                run_id: Some(run.id.clone()),
                seq: 0,
                step_id: Some("turn_start".into()),
                tool_call_id: None,
                event_type: event_type.into(),
                payload,
                ignorable: false,
                created_at: crate::store::now(),
            })
        };
        if let Some(saved) = &resume {
            record_start(
                "model_round_resumed",
                json!({"failedMessageId":saved.assistant_id}),
            )?;
        } else {
            record_start(
                "user_msg",
                json!({"role":"user","content":content.trim(),"messageId":store.turn_user_message_id(&assistant.id)?}),
            )?;
        }
        record_start(
            "system_prompt",
            json!({"role":"system","content":frozen_system_for(&plan)}),
        )?;
        for (kind, text) in &plan.injections {
            record_start(
                "context_injection",
                json!({"kind":kind,"chars":text.len(),"content":text}),
            )?;
        }
        let start_seq = record_start(
            "turn_start",
            json!({
                    "runId": run.id,
                    "messageId": assistant.id,
                    "taskId": initial_task.0.id,
                    "modelProvider": plan.selection.provider_id,
                    "modelId": plan.selection.model_id,
                    "usagePricing": plan.backend.usage_pricing(),
                    "contextLength": plan.context_length,
                    "inputTokens": input_tokens,
            }),
        )?;
        tx.commit().map_err(|error| error.to_string())?;
        (assistant, initial_task, start_seq)
    };
    crate::sessions::notify_activity(&conversation_id, start_seq);
    struct StreamingTurnGuard<'a> {
        state: &'a AppState,
        assistant_id: String,
        run_id: String,
        armed: bool,
    }
    impl Drop for StreamingTurnGuard<'_> {
        fn drop(&mut self) {
            if !self.armed {
                return;
            }
            if let Ok(store) = self.state.database() {
                let _ = store.mark_message_interrupted(
                    &self.assistant_id,
                    Some("Turn ended unexpectedly before settlement."),
                );
                let _ = store.update_run_status(
                    &self.run_id,
                    crate::agent_run::RunState::Cancelled,
                    Some("Turn ended unexpectedly before settlement."),
                    None,
                );
            }
        }
    }
    let mut turn_guard = StreamingTurnGuard {
        state,
        assistant_id: assistant.id.clone(),
        run_id: run.id.clone(),
        armed: true,
    };
    let mut seq: u32 = 0;
    // Model-visible ⟺ logged: every injected context block lands in the log.
    for (kind, text) in &plan.injections {
        seq += 1;
        let _ = state
            .database()?
            .append_run_event(&crate::agent_run::RunEvent {
                run_id: run.id.clone(),
                seq: seq as u64,
                step_id: "turn_start".into(),
                tool_call_id: None,
                event_type: "context_injection".into(),
                payload: json!({"kind": kind, "chars": text.len()}),
                created_at: crate::store::now(),
            });
    }
    let preset_id = plan.preset.id.clone();
    let mut answer = String::new();
    let mut reasoning = String::new();
    let research_fallback: Option<String> = None;
    let finalization_retried = false;
    let mut replay_answer = None;
    let mut last_model_message_id = assistant.id.clone();
    let mut response_metrics = crate::inference::ResponseMetrics {
        model: if plan.selection.model_id.is_empty() {
            "API model".to_string()
        } else {
            plan.selection.model_id.clone()
        },
        ..Default::default()
    };
    let mut active_measurement: Option<(Instant, crate::inference::InferenceRound)> = None;
    let mut rounds = TurnRounds {
        seq,
        state,
        channel: &channel,
        run: &mut run,
        assistant: &assistant,
        conversation_id: conversation_id.clone(),
        plan: &plan,
        messages: &mut messages,
        answer: &mut answer,
        reasoning: &mut reasoning,
        research_fallback,
        finalization_retried,
        replay_answer,
        last_model_message_id,
        response_metrics: &mut response_metrics,
        active_measurement: &mut active_measurement,
        input_tokens,
        plan_mode,
        presentation_mode,
        cancellation: cancellation.clone(),
        run_generation,
        access_mode: plan.access_mode,
        preset_id: preset_id.clone(),
        snapshot: &mut snapshot,
        response_started,
        recovery_only,
        failed_model_round: false,
        outcome: None,
        partial_work: false,
        budget_exhausted: false,
        research_task_id: None,
        initial_task: Some(initial_task),
    };
    // The tool loop contains large dispatch state machines. Keep its storage
    // off the caller's stack, including on ordinary 2 MiB runtime workers.
    let result: Result<bool, String> = Box::pin(rounds.run()).await;
    // The round loop owns these while it runs; take them back for the
    // post-turn bookkeeping.
    replay_answer = rounds.replay_answer;
    last_model_message_id = rounds.last_model_message_id;
    let failed_model_round = rounds.failed_model_round;
    let partial_work = rounds.partial_work;
    let budget_exhausted = rounds.budget_exhausted;
    let research_task_id = rounds.research_task_id;
    let verification_outcome = resume
        .as_ref()
        .map(|saved| saved.verification.clone())
        .or(rounds.outcome)
        .unwrap_or_else(|| json!({"status":"unverified"}));
    if let Some((start, mut measurement)) = active_measurement.take() {
        measurement.duration_ms = start.elapsed().as_secs_f64() * 1000.0;
        response_metrics.rounds.push(measurement);
    }
    let final_run_state = crate::agent_run::settled_state(
        result.as_ref().ok().copied(),
        state
            .with_run_control(|control| control.pause)
            .unwrap_or(false),
        cancel_applies(state, run_generation),
    );
    let paused = final_run_state == crate::agent_run::RunState::Paused;
    let status = if paused {
        "paused"
    } else {
        match &result {
            Ok(true) => "complete",
            Ok(false) => "interrupted",
            Err(_) => "error",
        }
    };
    // Gather secondary diagnostics best-effort before authoritative settlement so
    // non-critical ledger/metrics reads can never roll back a completed answer.
    let (unfinished, unfinished_tasks, unresolved_operations, pending_goal, audit_ids) = {
        match state.database() {
            Ok(store) => {
                let unfinished = store
                    .todos(&conversation_id)
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|todo| todo.status != crate::plans::COMPLETED)
                    .collect::<Vec<_>>();
                let unfinished_tasks = store
                    .tasks(&conversation_id)
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|task| {
                        !matches!(
                            task.state.as_str(),
                            crate::tasks::COMPLETED | crate::tasks::CANCELLED
                        )
                    })
                    .collect::<Vec<_>>();
                let unresolved_operations = match research_task_id.as_deref() {
                    Some(id) => store
                        .research_task(id)
                        .ok()
                        .flatten()
                        .map(|task| {
                            task.operations
                                .into_iter()
                                .filter(|operation| {
                                    matches!(
                                        operation.status,
                                        crate::research_tasks::OperationStatus::Running
                                            | crate::research_tasks::OperationStatus::Unknown
                                    )
                                })
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default(),
                    None => Vec::new(),
                };
                let goal_task = research_task_id
                    .as_deref()
                    .and_then(|id| store.research_task(id).ok().flatten());
                let pending_goal = goal_task
                    .as_ref()
                    .and_then(|task| {
                        task.context
                            .goal
                            .as_ref()
                            .map(|goal| goal.pending(&task.context.verification))
                    })
                    .unwrap_or_default();
                let audit_ids = store
                    .latest_turn_audit_ids(&conversation_id)
                    .unwrap_or_default();
                (unfinished, unfinished_tasks, unresolved_operations, pending_goal, audit_ids)
            }
            Err(_) => (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new()),
        }
    };
    let partial = partial_work
        || !unfinished.is_empty()
        || !unfinished_tasks.is_empty()
        || !unresolved_operations.is_empty()
        || !pending_goal.is_empty()
        || verification_outcome["status"] == "unverified";
    let task_state = if partial
        && final_run_state == crate::agent_run::RunState::Completed
        && !recovery_only
    {
        crate::agent_run::RunState::Paused
    } else {
        final_run_state
    };
    if run.status != task_state {
        if let Err(err) = run.transition_to(task_state) {
            eprintln!("Settling run {} with fallback transition: {err}", run.id);
            run.status = task_state;
            run.updated_at = crate::store::now();
        }
    }

    // Secondary task-ledger settlement (best-effort; never blocks authoritative answer commit).
    let task = if let Some(task_id) = research_task_id.as_deref() {
        let mut pending_list = unfinished
            .iter()
            .map(|todo| todo.text.clone())
            .chain(unfinished_tasks.iter().map(|task| task.title.clone()))
            .chain(pending_goal)
            .collect::<Vec<_>>();
        if partial && pending_list.is_empty() && unresolved_operations.is_empty() {
            pending_list.push("Continue unfinished work from the recorded outcomes; resolve uncertain operations and collect fresh verification before claiming completion.".into());
        }
        state
            .database()
            .ok()
            .and_then(|store| {
                if let Err(err) = crate::research_tasks::settle_turn(
                    &store,
                    task_id,
                    run.status,
                    budget_exhausted,
                    pending_list,
                ) {
                    eprintln!("Could not settle research task {task_id}: {err}");
                }
                store.research_task(task_id).ok().flatten()
            })
    } else {
        None
    };

    crate::retrieval::recall::forget_turn(&mut messages);
    // Transaction 1 (authoritative): commit final assistant message, run state, and turn_end.
    let (end_payload, end_seq) = {
        let store = state.database()?;
        let tx = rusqlite::Transaction::new_unchecked(
            &store.connection,
            rusqlite::TransactionBehavior::Immediate,
        )
        .map_err(|error| error.to_string())?;
        store.finish_message(
            &assistant.id,
            &answer,
            &reasoning,
            status,
            result.as_ref().err().map(String::as_str),
        )?;
        let mut recovery_available = false;
        if status == "error" && failed_model_round && !recovery_only && plan.goal.is_none() {
            let saved = FailedModelRound {
                assistant_id: assistant.id.clone(),
                request: content.clone(),
                selection: plan.selection.clone(),
                history: messages.clone(),
                verification: verification_outcome.clone(),
            };
            if serde_json::to_vec(&saved)
                .is_ok_and(|value| value.len() <= 2 * crate::tool_spec::MAX_ROUND_ARGUMENT_BYTES)
            {
                if let Err(err) = store.save_setting(&failed_round_key(&conversation_id), &Some(saved)) {
                    eprintln!("Could not save failed round recovery checkpoint: {err}");
                } else {
                    recovery_available = true;
                }
            }
        }
        store.update_run_status(
            &run.id,
            run.status,
            if paused {
                Some(crate::agent_run::pause_notice(false))
            } else {
                result.as_ref().err().map(String::as_str)
            },
            None,
        )?;
        let stop_reason = match task.as_ref().map(|task| &task.status) {
            Some(crate::research_tasks::TaskStatus::BudgetExhausted) => "budget_exhausted",
            Some(crate::research_tasks::TaskStatus::Paused) if status == "complete" => {
                "pending_work"
            }
            _ => run.status.as_str(),
        };
        let end_payload = json!({
            "status": status,
            "stopReason": stop_reason,
            "taskId": task.as_ref().map(|task| &task.id),
            "taskStatus": task.as_ref().map(|task| task.status.as_str()),
            "resumeTaskId": task.as_ref().filter(|task| matches!(task.status, crate::research_tasks::TaskStatus::Paused | crate::research_tasks::TaskStatus::BudgetExhausted)).map(|task| &task.id),
            "pendingWork": task.as_ref().map(|task| task.pending_work.as_slice()).unwrap_or_default(),
            "error": result.as_ref().err().map(String::as_str),
            "messageId": assistant.id,
            "delivered":status == "complete",
            "recoveryAvailable":recovery_available,
            "toolAuditIds":audit_ids,
            "partial":partial || status != "complete",
            "unfinishedTodos":unfinished,
            "unfinishedTasks":unfinished_tasks,
            "unresolvedOperations":unresolved_operations,
            "verification":verification_outcome,
            "answerLength": answer.len(),
            "reasoningLength": reasoning.len(),
        });
        let end_seq = store.append_session_event(&crate::sessions::SessionEvent {
            id: uuid::Uuid::new_v4().to_string(),
            conversation_id: conversation_id.clone(),
            run_id: Some(run.id.clone()),
            seq: 0,
            step_id: None,
            tool_call_id: None,
            event_type: "turn_end".into(),
            payload: end_payload.clone(),
            ignorable: false,
            created_at: crate::store::now(),
        })?;
        tx.commit().map_err(|error| error.to_string())?;
        turn_guard.armed = false;
        (end_payload, end_seq)
    };

    // Secondary post-commit replay & metrics persistence (isolated from authoritative turn_end).
    if let Ok(store) = state.database() {
        if status == "complete" {
            if let Some(content) = &replay_answer {
                if let Err(err) = store.save_model_content(&assistant.id, content) {
                    eprintln!("Could not save model content for {}: {err}", assistant.id);
                }
                if !content.is_null() && content.as_str() != Some("") {
                    match crate::history::assistant_from_saved(content) {
                        Ok(msg) => messages.push(msg),
                        Err(err) => eprintln!("Could not reconstruct saved assistant content: {err}"),
                    }
                }
            } else if !answer.is_empty() {
                messages.push(json!({"role":"assistant","content":answer}));
            }
            if let Some(tail) = messages.get(1..) {
                if let Err(err) = store.save_model_history(&conversation_id, &last_model_message_id, tail) {
                    eprintln!("Could not save model history for {conversation_id}: {err}");
                }
            }
        }
        response_metrics.total_ms = response_started.elapsed().as_secs_f64() * 1000.0;
        response_metrics.children = crate::subagents::usage_for_parent(&store, &conversation_id, &run.id)
            .unwrap_or_default();
        crate::telemetry::answered("api", status == "complete", &response_metrics);
        if !response_metrics.rounds.is_empty() {
            if let Err(err) = store.save_message_metrics(&assistant.id, &response_metrics) {
                eprintln!("Could not save message metrics for {}: {err}", assistant.id);
            }
        }
    }
    crate::sessions::notify_activity(&conversation_id, end_seq);
    if status == "complete" && !recovery_only {
        crate::hooks::run_finished(
            state,
            &conversation_id,
            &snapshot.workspace_path,
            json!({
                "status": if end_payload["partial"] == true { "partial" } else { "completed" },
                "stopReason": end_payload["stopReason"],
                "pendingWork": end_payload["pendingWork"],
            }),
        );
    }
    if status == "complete" && !recovery_only {
        match crate::presentation::generate(
            state,
            &plan,
            crate::presentation::FinalAnswer {
                conversation: &conversation_id,
                message: &assistant.id,
                question: &content,
                answer: &answer,
                mode: presentation_mode,
                run_id: &run.id,
            },
            &channel,
            &mut cancellation,
        )
        .await
        {
            Ok(Some(measurement)) => {
                response_metrics.rounds.push(measurement);
                response_metrics.total_ms = response_started.elapsed().as_secs_f64() * 1000.0;
                if let Ok(store) = state.database() {
                    response_metrics.children =
                        crate::subagents::usage_for_parent(&store, &conversation_id, &run.id)
                            .unwrap_or_default();
                    if let Err(err) = store.save_message_metrics(&assistant.id, &response_metrics) {
                        eprintln!("Could not save presentation metrics for {}: {err}", assistant.id);
                    }
                }
            }
            Ok(None) => {}
            Err(error) => {
                let mut event = ChatEvent::progress(
                    &run.id,
                    "presentation",
                    &assistant.id,
                    "Text answer preserved",
                    None,
                );
                event.notice = Some(format!("Visual presentation unavailable: {error}"));
                let _ = channel.send(event);
            }
        }
    }
    result.map(|_| ())
}

fn check_finish_reason(reason: &str) -> Result<(), String> {
    match reason {
        "stop" | "tool_calls" => Ok(()),
        // A refusal is a completed answer. The model's text is the refusal
        // the user should see, so it is delivered like any other answer.
        "refusal" => Ok(()),
        // A server-tool pause is a resumable stop, not a failure.
        "pause_turn" => Err("The model paused this turn to run a server-side tool. Send another message to continue.".into()),
        "length" => Err("Response token limit reached before the model finished. Review the model's maximum output tokens in API providers or ask for a shorter response. Any partial output has been saved; unfinished tool calls were not executed.".into()),
        "content_filter" => Err("The model runtime stopped this response because of its content filter.".into()),
        _ => Err(format!("Model returned an unsupported finish reason: '{reason}'. Unfinished tool calls were not executed.")),
    }
}

/// Select once before freezing; explicit file/execution/connector tools remain.
fn quick_omits_harness(alias: &str, prompt: &str) -> bool {
    let prompt = prompt.to_lowercase();
    if [
        "agent", "workflow", "memory", "remember", "recall", "goal", "parallel",
    ]
    .iter()
    .any(|word| prompt.contains(word))
    {
        return false;
    }
    [
        "subagent",
        "send_message",
        "interrupt_agent",
        "list_agents",
        "list_subagent_models",
        "workflow_run",
        "ralph_run",
        "memory_teach",
        "memory_recall",
    ]
    .contains(&alias)
}

fn request_payload(
    messages: &[Value],
    tools: &[Value],
    preferences: &crate::store::Preferences,
    denied: bool,
    finalizing: bool,
) -> Value {
    let mut payload = json!({"messages":messages,"temperature":preferences.temperature,"top_p":preferences.top_p,"max_tokens":preferences.max_tokens,"stream":true,"cache_prompt":true,"stream_options":{"include_usage":true}});
    if let Some(rows) = payload["messages"].as_array_mut() {
        crate::history::compact_reads(rows);
    }
    for message in payload["messages"].as_array_mut().into_iter().flatten() {
        if let Some(Value::String(prefix)) = message
            .as_object_mut()
            .and_then(|m| m.remove(crate::retrieval::recall::TURN_ONLY))
        {
            *message = crate::prompt::with_volatile_prefix(message, Some(&prefix));
        }
        if let Some(message) = message.as_object_mut() {
            message.remove("_continuation");
            message.remove("_plan_focus");
            message.remove(crate::compaction::HANDOFF_FIELD);
        }
    }
    // Keep the tools array byte-identical across all rounds (including finalizing)
    // to preserve provider prompt-cache prefixes.
    if !tools.is_empty() {
        payload["tools"] = json!(tools);
    }
    if !tools.is_empty() && (denied || finalizing) {
        payload["tool_choice"] = json!("none");
        payload["lmcode_allow_omit_tools"] = json!(true);
    }
    payload["lmcode_reasoning_mode"] = json!(preferences.reasoning_mode);
    payload
}

#[cfg(test)]
mod finish_tests;

/// One assembled turn: the offered tool names and the injected context.
#[cfg(test)]
pub(crate) async fn assemble_for_test(
    state: &AppState,
    conversation_id: &str,
    content: &str,
) -> (Vec<String>, Vec<(String, String)>) {
    let turn = assemble_turn_for_task(
        state,
        conversation_id,
        content,
        vec!["__workspace".into()],
        None,
        TurnOptions::default(),
    )
    .await
    .unwrap();
    (
        turn.tools.iter().map(|tool| tool.alias.clone()).collect(),
        turn.injections,
    )
}

#[cfg(test)]
mod reasoning_preference_tests;

#[cfg(test)]
mod quick_catalog_tests;

#[cfg(test)]
mod capability_dispatch_tests;

// --- A07: bounded concurrent independent reads in the parent batch ---
#[cfg(test)]
mod read_group_tests;

#[cfg(test)]
mod output_recovery_tests;

#[cfg(test)]
mod audit_fixes_repetition;

#[cfg(test)]
#[path = "chat_reliability_tests.rs"]
mod reliability_regressions;
