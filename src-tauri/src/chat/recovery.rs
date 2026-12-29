//! Durable checkpoints, operation reconciliation and disconnected views.
use super::*;

pub(super) fn restore_resume_guard(
    store: &crate::store::Store,
    task: &mut crate::research_tasks::ResearchTask,
    tools: &[crate::connectors::AgentTool],
    blocked: &mut std::collections::HashSet<String>,
) -> Result<(), String> {
    use crate::research_tasks::{OperationStatus, TaskOperation};
    store.visit_research_resume_audits(&task.conversation_id, &task.id, |id, content| {
        let audit: Value = serde_json::from_str(content)
            .map_err(|_| "The saved checkpoint contains an invalid tool audit.")?;
        let request = audit.get("request").unwrap_or(&audit);
        if request["decision"] != "allowed" {
            return Ok(());
        }
        let saved = &audit["result"];
        // Recover the outcome from an older excerpt's complete artifact.
        let original =
            if saved["status"] == "partial" && saved["metadata"]["outcomeStatus"].is_null() {
                if let Some(id) = saved["_artifactId"].as_str() {
                    store
                        .artifact(id)?
                        .filter(|record| record.conversation_id == task.conversation_id)
                        .and_then(|record| serde_json::from_str::<Value>(&record.content).ok())
                } else {
                    None
                }
            } else {
                None
            };
        let result = original.as_ref().unwrap_or(saved);
        if request["name"] == "verification_run"
            && request["arguments"]["command"]
                .as_str()
                .is_some_and(|command| {
                    task.context
                        .goal
                        .as_ref()
                        .is_some_and(|goal| goal.requires_command(command))
                        && task.context.verification.settled_gate(command)
                })
        {
            // A named acceptance gate with a collected terminal outcome can
            // run again under the current policy, for example after a patch.
            return Ok(());
        }
        if request["connector"] == "Harness"
            && (matches!(
                request["name"].as_str(),
                Some(
                    "research_pause"
                        | "research_resume"
                        | "research_progress"
                        | "ask_user"
                        | "plan_submit"
                )
            ) || (request["name"] == "ptc_run" && result["data"]["workspaceEffects"] == "none"))
        {
            return Ok(());
        }
        let effects = result
            .pointer("/error/sideEffects")
            .or_else(|| result.pointer("/metadata/sideEffects"));
        if effects.and_then(Value::as_str).is_some_and(|value| {
            matches!(
                value,
                crate::tool_envelope::SIDE_NONE | crate::tool_envelope::SIDE_ROLLED_BACK
            )
        }) {
            return Ok(());
        }
        let tool = tools.iter().find(|tool| {
            request["connector"] == tool.connector && request["name"] == tool.tool.name
        });
        if tool.is_some_and(|tool| tool.trusted_read()) {
            return Ok(());
        }
        if let Some(tool) = tool {
            blocked.insert(crate::continuation::tool_signature(
                tool,
                &request["arguments"],
            ));
        }
        if result.is_null()
            || crate::tool_envelope::failed(result)
            || crate::tool_envelope::operation_status(result) == Some("partial")
        {
            let id = format!("resume-audit-{id}");
            if !task.operations.iter().any(|operation| operation.id == id) {
                task.operations.push(TaskOperation {
                    id,
                    kind: request["name"].as_str().unwrap_or("tool").into(),
                    status: OperationStatus::Unknown,
                    attempts: 1,
                    result_summary: None,
                    error: Some("A previous segment did not confirm this action's outcome.".into()),
                    updated_at: crate::store::now(),
                });
            }
        }
        Ok(())
    })
}

pub struct StagedResume {
    pub task_id: String,
    pub question: String,
    pub pending: Vec<String>,
    pub completed: Vec<String>,
    pub checkpoint: String,
}

/// Prepare the checkpoint for a particular task. Only an accepted request
/// carrying that task ID can adopt it.
pub fn prepare_task_resume(
    store: &crate::store::Store,
    conversation_id: &str,
    task_id: Option<&str>,
) -> Result<StagedResume, String> {
    let task = store
        .recoverable_research_tasks(conversation_id)?
        .into_iter()
        .find(|task| {
            task_id.is_none_or(|id| task.id == id)
                && matches!(
                    task.status,
                    crate::research_tasks::TaskStatus::Paused
                        | crate::research_tasks::TaskStatus::BudgetExhausted
                )
        })
        .ok_or("No matching task checkpoint to resume.")?;
    let completed: Vec<String> = task
        .operations
        .iter()
        .filter(|op| op.status == crate::research_tasks::OperationStatus::Completed)
        .map(|op| op.id.clone())
        .collect();
    let checkpoint = format!(
        "Paused checkpoint. Original request: {}. Completed operation ids: {}. Do not repeat them. For goal verification, inspect goal_status for saved handles and rerun settled gates when fresh evidence is needed. Pending: {}.",
        task.question, completed.join(", "), task.pending_work.join(", ")
    );
    Ok(StagedResume {
        task_id: task.id,
        question: task.question,
        pending: task.pending_work,
        completed,
        checkpoint,
    })
}

#[derive(serde::Serialize, serde::Deserialize)]
pub(super) struct FailedModelRound {
    pub(super) assistant_id: String,
    pub(super) request: String,
    pub(super) selection: crate::providers::ModelSelection,
    pub(super) history: Vec<Value>,
    pub(super) verification: Value,
}

pub(super) fn failed_round_key(conversation_id: &str) -> String {
    format!("failed_model_round:{conversation_id}")
}

pub(super) fn recoverable_chat_channel(
    signals: std::sync::Arc<crate::session_runs::Signals>,
    channel: Channel<tauri::ipc::InvokeResponseBody>,
) -> Channel<ChatEvent> {
    // A missing old webview must not decide a pending approval or abort a turn.
    // Approval authority stays with the existing explicit resolution commands.
    // Forward the already-serialized InvokeResponseBody::Json directly without
    // deserializing the full ChatEvent into serde_json::Value and re-serializing it.
    Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(json) = body {
            signals.observe_json(&json);
            let _ = channel.send(tauri::ipc::InvokeResponseBody::Json(json));
        }
        Ok(())
    })
}
