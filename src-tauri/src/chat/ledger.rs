//! The durable record of a turn: which tools started and how each one ended.
use super::*;

pub(super) fn save_ledger(state: &AppState, task: &crate::research_tasks::ResearchTask) {
    if let Ok(store) = state.database() {
        let _ = store.save_research_task(task);
    }
}

pub(super) fn start_turn_ledger(
    store: &crate::store::Store,
    conversation: &str,
    content: &str,
    run: &str,
    plan: &TurnPlan,
    resume_task_id: Option<&str>,
) -> Result<
    (
        crate::research_tasks::ResearchTask,
        std::collections::HashSet<String>,
    ),
    String,
> {
    use crate::research_tasks::{ResearchTask, TaskBudgets};
    let mut blocked = std::collections::HashSet::new();
    let mut task = if let Some(id) = resume_task_id {
        let mut task = store
            .research_task(id)?
            .filter(|task| task.conversation_id == conversation)
            .ok_or("The saved research checkpoint is unavailable.")?;
        task.resume()?;
        if let Some(workspace) = &task.context.workspace {
            workspace.verify(std::path::Path::new(&plan.workspace_path))?;
        }
        restore_resume_guard(store, &mut task, &plan.tools, &mut blocked)?;
        task
    } else {
        let mut question = content.chars().take(4000).collect::<String>();
        while question.len() > 8000 {
            question.pop();
        }
        let mut task = ResearchTask::new(
            conversation,
            if question.trim().is_empty() {
                "continue"
            } else {
                &question
            },
            TaskBudgets::for_parent(),
        )?;
        task.context.goal = plan.goal.clone();
        task
    };
    if task.context.workspace.is_none() && !plan.workspace_path.is_empty() {
        task.context.workspace =
            crate::snapshots::WorkspacePin::open(std::path::Path::new(&plan.workspace_path))
                .map(|(pin, _)| pin)
                .ok();
    }
    if task.context.goal.is_some() && task.context.workspace.is_none() {
        return Err("The goal needs a workspace whose identity can be recorded.".into());
    }
    // Reuse the checkpoint and transfer ownership to the new run. Creating a
    // second ledger here would strand the resumed task in its old state.
    store.start_research_task(&task, run)?;
    Ok((task, blocked))
}

pub fn persist_tool_outcome(
    store: &crate::store::Store,
    task: &mut crate::research_tasks::ResearchTask,
    name: &str,
    summary: Option<String>,
    result: &Value,
    may_mutate: bool,
) -> Result<(), String> {
    // Lifecycle tools persist their transition inside dispatch, while this
    // loop still owns an older ledger copy. Preserve the authoritative state
    // and uncertain operations instead of overwriting it with cached Running.
    if let Some(durable) = store.research_task(&task.id)? {
        task.context.goal = durable.context.goal;
        if matches!(
            name,
            "research_pause" | "research_resume" | "research_cancel"
        ) || matches!(
            durable.status,
            crate::research_tasks::TaskStatus::Paused
                | crate::research_tasks::TaskStatus::Cancelled
        ) {
            task.status = durable.status;
            for saved in durable.operations {
                if saved.status != crate::research_tasks::OperationStatus::Unknown {
                    continue;
                }
                if let Some(operation) = task
                    .operations
                    .iter_mut()
                    .find(|operation| operation.id == saved.id)
                {
                    if matches!(
                        operation.status,
                        crate::research_tasks::OperationStatus::Pending
                            | crate::research_tasks::OperationStatus::Running
                    ) {
                        *operation = saved;
                    }
                } else {
                    task.operations.push(saved);
                }
            }
        }
    }
    task.checkpoint_operation(name, operation_outcome(result, may_mutate), summary);
    if let Some(operation) = task.operations.last_mut() {
        operation.error = result
            .pointer("/error/message")
            .and_then(Value::as_str)
            .map(str::to_owned);
    }
    store.save_research_task(task)
}

pub fn begin_catalog_op(
    store: &crate::store::Store,
    task: &mut crate::research_tasks::ResearchTask,
    call_id: &str,
    name: &str,
) {
    let id = format!("op-{call_id}");
    if task.operations.iter().any(|op| op.id == id) {
        return;
    }
    task.operations.push(crate::research_tasks::TaskOperation {
        id,
        kind: name.to_string(),
        status: crate::research_tasks::OperationStatus::Running,
        attempts: 1,
        result_summary: None,
        error: None,
        updated_at: crate::store::now(),
    });
    let _ = store.save_research_task(task);
}

pub(super) fn settle_catalog_op(
    store: &crate::store::Store,
    task: &mut crate::research_tasks::ResearchTask,
    call_id: &str,
    result: &Value,
) {
    let id = format!("op-{call_id}");
    if let Some(op) = task.operations.iter_mut().find(|op| op.id == id) {
        op.status = operation_outcome(result, op.kind != "file_read");
        op.error = result
            .pointer("/error/message")
            .and_then(Value::as_str)
            .or_else(|| result["message"].as_str())
            .map(str::to_owned);
        op.result_summary = result
            .pointer("/data/result")
            .map(Value::to_string)
            .or_else(|| result["content"].as_str().map(str::to_owned));
        op.updated_at = crate::store::now();
    }
    let _ = store.save_research_task(task);
}

pub(super) fn settle_interrupted_catalog_read(
    store: &crate::store::Store,
    task: &mut crate::research_tasks::ResearchTask,
    call_id: &str,
    outcome: &Option<Result<Result<Value, String>, tokio::time::error::Elapsed>>,
) {
    let message = match outcome {
        Some(Ok(Err(error))) => error.as_str(),
        Some(Err(_)) => "Catalog read timed out.",
        _ => "Catalog read interrupted before its result was collected.",
    };
    settle_catalog_op(
        store,
        task,
        call_id,
        &json!({"status":"failure","message":message}),
    );
}

pub(super) fn operation_outcome(result: &Value, may_mutate: bool) -> crate::research_tasks::OperationStatus {
    use crate::research_tasks::OperationStatus;
    if result["denied"] == true || result["paused"] == true {
        return OperationStatus::Skipped;
    }
    // A cancelled or missing outcome may have started. A definite failure
    // (validation, nonzero exit, harness-killed tree) is Failed, so the next
    // segment is not told the outcome is missing.
    if may_mutate
        && matches!(
            crate::tool_envelope::operation_status(result),
            Some("unknown" | "cancelled")
        )
    {
        return OperationStatus::Unknown;
    }
    if crate::tool_envelope::failed(result) {
        OperationStatus::Failed
    } else {
        OperationStatus::Completed
    }
}

#[cfg(test)]
#[test]
fn a_known_tool_failure_is_not_an_unknown_outcome() {
    let killed = json!({"status":"failure","isError":true,"error":{"code":"timeout","message":"Configured process timeout exceeded; process tree stopped.","sideEffects":"unknown"}});
    assert_eq!(
        operation_outcome(&killed, true),
        crate::research_tasks::OperationStatus::Failed
    );
    let lost =
        json!({"status":"unknown","error":{"sideEffects":"unknown","message":"interrupted"}});
    assert_eq!(
        operation_outcome(&lost, true),
        crate::research_tasks::OperationStatus::Unknown
    );
}

/// Catalog dispatch without the ledger settle — shared by the sequential
/// catalog path and concurrent read groups, where the durable op row must be
/// settled on the shared ledger in result order instead of racing per-call
/// task saves.
pub(super) async fn catalog_dispatch(
    db_path: &std::path::Path,
    workspace_path: &str,
    config: crate::execution::ExecutionConfig,
    name: &str,
    arguments: Value,
) -> Result<Value, String> {
    // Capability kills gate even direct catalog dispatch (frozen/stale calls).
    match crate::capabilities::harness_alias_capability(name) {
        Some(capability) => match crate::store::Store::open(db_path) {
            Ok(store) => {
                match crate::capabilities::ToolPolicy::resolve(&store).denial(capability) {
                    Some(reason) => Err(reason),
                    None => {
                        crate::harness::execute_workspace_tool(
                            workspace_path,
                            config,
                            name,
                            arguments,
                        )
                        .await
                    }
                }
            }
            Err(error) => Err(format!(
                "Cannot verify capability settings before {name}: {error}"
            )),
        },
        None => {
            crate::harness::execute_workspace_tool(workspace_path, config, name, arguments).await
        }
    }
}

/// Execute one catalog tool. The running row from [`begin_catalog_op`] becomes
/// settled using the actual dispatch result.
pub async fn run_catalog_and_record(
    db_path: &std::path::Path,
    task_id: &str,
    workspace_path: &str,
    config: crate::execution::ExecutionConfig,
    call_id: &str,
    name: &str,
    arguments: Value,
) -> Result<Value, String> {
    let executed = catalog_dispatch(db_path, workspace_path, config, name, arguments).await;
    if let Ok(store) = crate::store::Store::open(db_path) {
        if let Ok(Some(mut task)) = store.research_task(task_id) {
            match &executed {
                Ok(value) => settle_catalog_op(&store, &mut task, call_id, value),
                Err(error) => settle_catalog_op(
                    &store,
                    &mut task,
                    call_id,
                    &json!({"isError":true,"status":if name == "file_read" { "failure" } else { "unknown" },"message":error}),
                ),
            }
        }
    }
    executed
}
