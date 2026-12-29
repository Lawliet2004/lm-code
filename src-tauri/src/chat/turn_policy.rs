//! When a turn keeps working, plans, or has to give its final answer.
use super::*;

pub(super) const FINAL_ANSWER_INSTRUCTION: &str =
    "Provide the final answer now from the recorded tool results. State unresolved work or missing evidence plainly. Do not call tools or expose private reasoning.";
pub(super) const EMPTY_FINAL_ANSWER_ERROR: &str =
    "The model finished without a visible answer after tool work completed. Please retry the request.";
pub(super) const RESEARCH_STALLED: &str = "Repeated web calls added no new evidence. Answer from the results already collected with source URLs (https://…), state open gaps clearly, and do not call tools.";
pub(super) const RESEARCH_STALLED_FALLBACK: &str = "Research stopped after repeated unproductive web calls. Collected tool results remain available; unresolved claims are unverified.";

#[derive(Default)]
pub(super) struct ResearchProgress {
    pub(super) evidence: std::collections::HashSet<u64>,
    pub(super) domains: std::collections::HashSet<String>,
    pub(super) calls: usize,
    pub(super) stagnant: usize,
}

impl ResearchProgress {
    pub(super) fn observe(&mut self, name: &str, result: &Value) {
        if self.stopped() {
            return;
        }
        if !matches!(
            name,
            "web_search"
                | "web_open"
                | "web_fetch"
                | "web_fetch_url"
                | "web_find"
                | "search"
                | "visit"
        ) {
            return;
        }
        self.calls += 1;
        let before = self.evidence.len();
        let domains_before = self.domains.len();
        if result["isError"] != true {
            Self::collect(result, &mut self.evidence, &mut self.domains, false);
        }
        // Discovery calls only make progress by surfacing a new domain.
        // Junk-but-novel hits on the same engines (e.g. fresh arxiv papers for
        // a weather query) used to reset the counter forever.
        // A new passage is progress even on a domain we already saw. Repeating
        // the same passage is not. Discovery does not require a new domain.
        let _ = domains_before;
        let progressed = self.evidence.len() > before;
        self.stagnant = if progressed { 0 } else { self.stagnant + 1 };
    }

    pub(super) fn collect(
        value: &Value,
        seen: &mut std::collections::HashSet<u64>,
        domains: &mut std::collections::HashSet<String>,
        evidence: bool,
    ) {
        use std::hash::{Hash, Hasher};
        match value {
            Value::Object(fields) => {
                if fields.get("isError") == Some(&Value::Bool(true)) {
                    return;
                }
                for (key, value) in fields {
                    // ponytail: explicit evidence fields ignore query IDs/timing; extend for new web result schemas.
                    let evidence = matches!(
                        key.as_str(),
                        "url"
                            | "text"
                            | "content"
                            | "snippet"
                            | "excerpt"
                            | "excerpts"
                            | "answer"
                            | "markdown"
                            | "passage"
                            | "body"
                    );
                    if matches!(key.as_str(), "url" | "canonicalUrl" | "source_url") {
                        if let Some(host) = value.as_str().and_then(Self::host_of) {
                            domains.insert(host);
                        }
                    }
                    Self::collect(value, seen, domains, evidence);
                }
            }
            Value::Array(values) => {
                for value in values {
                    Self::collect(value, seen, domains, evidence);
                }
            }
            Value::String(text) if evidence => {
                // MCP servers can wrap structured results in a text content block.
                if let Ok(nested) = serde_json::from_str::<Value>(text) {
                    if nested.is_object() || nested.is_array() {
                        Self::collect(&nested, seen, domains, false);
                        return;
                    }
                }
                let normalized = text.split_whitespace().collect::<Vec<_>>().join(" ");
                if !normalized.is_empty() {
                    let mut hash = std::collections::hash_map::DefaultHasher::new();
                    normalized.hash(&mut hash);
                    seen.insert(hash.finish());
                }
            }
            _ => {}
        }
    }

    pub(super) fn host_of(url: &str) -> Option<String> {
        let host = url
            .split("://")
            .nth(1)?
            .split('/')
            .next()?
            .split(':')
            .next()?
            .trim();
        (!host.is_empty()).then(|| host.to_lowercase())
    }

    pub(super) fn stopped(&self) -> bool {
        self.stagnant >= 3
    }
}
pub(super) fn tool_execution_error(value: &Value) -> Option<String> {
    let error = value["error"]
        .as_str()
        .or_else(|| value["error"]["message"].as_str());
    if let Some(error) = error.filter(|s| !s.is_empty()) {
        return Some(error.to_string());
    }
    if value["isError"] == true || value["status"] == "failure" || value["status"] == "cancelled" {
        return Some(
            value["message"]
                .as_str()
                .unwrap_or("Tool execution failed. Inspect the result for details.")
                .to_string(),
        );
    }
    None
}

pub(super) const PLAN_MODE_INSTRUCTION: &str = "Plan mode is on. Investigate with read-only tools first, then call plan_submit with a concise numbered plan (one action per step, 3-12 steps). Do not modify files or run mutating commands until the plan is approved.";
pub(super) const PLAN_IMPLEMENT_INSTRUCTION: &str = "The plan above is ready. Implement it in order, one task at a time. Work only on the current in_progress task. When it is done, mark it completed with the offered todo tools (todo_write saves the whole list) and start the next pending task. Do not skip ahead or start two tasks at once. Use local_run_code when offered for exact math. Continue while making progress, then summarize the result. Report any step you could not finish.";

#[derive(Debug, PartialEq, Eq)]
pub(super) enum FinalizationAction {
    Complete,
    Retry,
    Fallback(String),
    Error,
}

#[cfg(test)]
pub(super) fn research_answer_fallback(tool_name: &str, result: &Value) -> Option<String> {
    if tool_name != "web_search" || result["isError"] == Value::Bool(true) {
        return None;
    }
    result["answer"]
        .as_str()
        .map(str::trim)
        .filter(|answer| !answer.is_empty())
        .map(String::from)
}

/// A grounded search answer is evidence. It does not lock tools in ordinary
/// chat or in Plan mode; both use `continuation_after_tool`.
#[cfg(test)]
pub(super) fn arm_research_finalization(plan_mode: bool, tool_name: &str, result: &Value) -> Option<String> {
    let _ = (plan_mode, tool_name, result);
    None
}

pub(super) fn plan_focus_message(todos: &[crate::plans::Todo]) -> String {
    match crate::plans::current_task_line(todos) {
        Some(focus) => format!("{PLAN_IMPLEMENT_INSTRUCTION}\n\n{focus}"),
        None => PLAN_IMPLEMENT_INSTRUCTION.to_string(),
    }
}

pub(super) fn unfinished_work_reminder(
    store: &crate::store::Store,
    conversation: &str,
    task: Option<&crate::research_tasks::ResearchTask>,
    verification: &crate::verification_progress::Progress,
    checks_offered: bool,
) -> Result<Option<String>, String> {
    let mut notes = Vec::new();
    let pending_reports = verification.pending_reports();
    if !pending_reports.is_empty() {
        notes.push(format!("Collect the terminal check_report or verification_report results before handing off: {}. Do not start duplicate commands.", pending_reports.join(", ")));
    } else if checks_offered && verification.needs_verification() {
        notes.push(verification.reminder());
    }
    if task
        .and_then(|task| task.context.goal.as_ref())
        .is_some_and(|goal| goal.has_actionable_work(verification))
    {
        notes.push("Pending goal items remain. Call goal_status, complete the remaining independent work, and record concrete blockers.".into());
    }
    if task.is_some_and(|task| {
        task.operations.iter().any(|op| {
            matches!(
                op.kind.as_str(),
                "todo_add"
                    | "todo_update"
                    | "todo_write"
                    | "task_create"
                    | "task_update"
                    | "plan_submit"
            )
        })
    }) {
        let unfinished_todos = store
            .todos(conversation)?
            .into_iter()
            .any(|todo| todo.status != crate::plans::COMPLETED);
        let unfinished_tasks = store.tasks(conversation)?.into_iter().any(|task| {
            matches!(
                task.state.as_str(),
                crate::tasks::PENDING | crate::tasks::IN_PROGRESS
            )
        });
        if unfinished_todos || unfinished_tasks {
            notes.push("The active checklist has unfinished work. Continue the actionable steps and update their status before handing off.".into());
        }
    }
    Ok((!notes.is_empty()).then(|| notes.join(" ")))
}

pub(super) async fn wait_for_pending_checks(
    state: &AppState,
    conversation: &str,
    workspace: &str,
    processes: Vec<&str>,
    waiting: impl FnOnce(),
    cancellation: &mut tokio::sync::watch::Receiver<bool>,
) -> bool {
    if processes.is_empty() {
        return true;
    }
    waiting();
    let lifetime = Duration::from_secs(crate::execution::MAX_MANAGED_SHELL_SECONDS + 5);
    let complete = futures_util::future::join_all(processes.into_iter().map(|id| {
        state
            .processes
            .wait_for_terminal(conversation, workspace, id, lifetime)
    }));
    tokio::pin!(complete);
    let mut pace = tokio::time::interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            biased;
            _ = cancellation.changed() => return false,
            _ = &mut complete => return true,
            _ = pace.tick() => {
                if state.with_run_control(|control| control.pause).unwrap_or(true) {
                    return false;
                }
            }
        }
    }
}

/// Append focus after a settled tool exchange. Earlier prompts stay stable,
/// including any user text that happens to quote the implementation guidance.
pub(super) fn refresh_plan_focus(messages: &mut Vec<Value>, todos: &[crate::plans::Todo]) {
    let text = plan_focus_message(todos);
    let last_focus = messages
        .iter()
        .rev()
        .find(|message| message["_plan_focus"] == true);
    if last_focus.is_some_and(|message| message["content"] == text) {
        return;
    }
    messages.push(json!({"role":"user","_continuation":true,"_plan_focus":true,"content":text}));
}

pub(super) fn inject_plan_mode(
    plan: &mut TurnPlan,
    plan_mode: bool,
    rules: Option<&crate::permission_rules::RuleSet>,
) {
    if plan_mode {
        plan.injections
            .push(("plan_mode".into(), PLAN_MODE_INSTRUCTION.into()));
        // Approval needs plan_submit even under presets that do not list it.
        if plan.backend.supports_tools()
            && rules.is_none_or(|rules| rules.may_offer_tool("plan_submit"))
            && !plan.tools.iter().any(|tool| tool.alias == "plan_submit")
        {
            if let Ok(tool) = crate::connectors::AgentTool::harness("plan_submit") {
                plan.tool_definitions.push(tool.definition());
                plan.tools.push(tool);
            }
        }
    }
}

/// A research answer that cites no source is narration, not a result — small
/// models emit "Let me synthesize…" process talk that reads like an answer
/// but carries no grounded claim. Only enforced on stalled turns: ordinary
/// completions keep their text regardless of citation shape.
pub(super) fn answer_cites_evidence(text: &str) -> bool {
    text.contains("http://") || text.contains("https://")
}

pub(super) fn finalization_action(
    round_answer: &str,
    fallback: Option<&str>,
    retried: bool,
    stalled: bool,
) -> FinalizationAction {
    if !round_answer.trim().is_empty() && !is_text_tool_call(round_answer)
        // On a stalled turn the first answer without URL citations earns one
        // retry; rejecting the retry too only guarantees the disowning
        // fallback after a second full generation.
        && !(stalled && !retried && !answer_cites_evidence(round_answer))
    {
        return FinalizationAction::Complete;
    }
    if !retried {
        return FinalizationAction::Retry;
    }
    match fallback {
        Some(answer) => FinalizationAction::Fallback(format!("Research result:\n\n{answer}")),
        None => FinalizationAction::Error,
    }
}

/// Each model round is its own paragraph. Without a break, a progress note and
/// the next round's text join into one run-on sentence.
pub(super) fn round_break(answer: &str, round_answer: &str, chunk: &str) -> &'static str {
    if chunk.trim().is_empty() || !round_answer.trim().is_empty() || answer.trim().is_empty() {
        return "";
    }
    if answer.ends_with("\n\n") {
        ""
    } else if answer.ends_with('\n') {
        "\n"
    } else {
        "\n\n"
    }
}

pub(super) fn needs_final_answer(finalizing: bool, has_calls: bool, round_answer: &str) -> bool {
    finalizing || (!has_calls && round_answer.trim().is_empty())
}

/// Recovery never executes a truncated call or changes the user's saved
/// settings. Reserve room for a fresh, complete call on the next round.
#[cfg(test)]
pub(super) fn recovery_response_budget(
    current: u32,
    input: u64,
    context: u32,
    model_limit: Option<u32>,
) -> u32 {
    let room = u64::from(context)
        .saturating_sub(input.saturating_add(512))
        .min(32768) as u32;
    current
        .saturating_mul(2)
        .max(8192)
        .min(model_limit.unwrap_or(32768))
        .min(room)
        .max(current)
}
