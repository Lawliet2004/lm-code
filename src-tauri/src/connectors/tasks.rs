//! A delegated request is polled by ID only. Never replay tools/call.
use super::*;
use rmcp::model::{CancelTaskParams, GetTaskParams, Task, TaskPayload, UpdateTaskParams};
use serde_json::json;
use tauri::Manager;
const KEY: &str = "mcp_pending_tasks_v1";
#[derive(Clone, serde::Deserialize, serde::Serialize)]
struct Pending {
    server: String,
    id: String,
    tool: String,
}
fn remember(task: &Pending, remove: bool) -> Result<(), String> {
    let Some(app) = crate::sessions::ACTIVITY_TARGET.get() else {
        return Ok(());
    };
    let state = app.state::<crate::AppState>();
    let db = state.database()?;
    let mut rows = db.setting::<Vec<Pending>>(KEY)?;
    rows.retain(|r| r.server != task.server || r.id != task.id);
    if !remove {
        rows.push(task.clone());
    }
    db.save_setting(KEY, &rows)
}
fn completed(result: serde_json::Map<String, Value>) -> Result<Value, String> {
    let value = Value::Object(result);
    if super::text_size(&value) > 262_144 {
        return Err("Task result exceeds 256 KiB.".into());
    }
    serde_json::from_value::<rmcp::model::CallToolResult>(value.clone())
        .map_err(|_| "Invalid delegated tool result.")?;
    Ok(value)
}
async fn get(
    peer: &rmcp::Peer<RoleClient>,
    entry: &Pending,
) -> Result<rmcp::model::DetailedTask, String> {
    let response = peer
        .get_task(GetTaskParams::new(&entry.id))
        .await
        .map_err(|_| "Task status unavailable. Reconnect in Connectors. Do not retry the tool.")?;
    if response.task.task.task_id != entry.id {
        return Err("Connector returned an unrelated task.".into());
    }
    Ok(response.task)
}
pub(super) async fn poll(
    peer: &rmcp::Peer<RoleClient>,
    server: &str,
    name: &str,
    task: Task,
    scope: &crate::mcp_input::InputScope,
) -> Result<Value, String> {
    if task.task_id.is_empty() || task.task_id.len() > 1024 {
        return Err("Invalid delegated task ID. Do not retry.".into());
    }
    let entry = Pending {
        server: server.into(),
        tool: name.into(),
        id: task.task_id,
    };
    remember(&entry, false)?;
    let mut delay = task.poll_interval_ms;
    let mut rounds = 0;
    loop {
        tokio::time::sleep(Duration::from_millis(delay.unwrap_or(1000).max(250))).await;
        if scope.cancelled() {
            let _ = peer.cancel_task(CancelTaskParams::new(&entry.id)).await;
            return Err(
                "Task cancellation requested. Check Connectors for the final state.".into(),
            );
        }
        let current = get(peer, &entry).await?;
        delay = current.task.poll_interval_ms;
        match current.payload {
            TaskPayload::Working => continue,
            TaskPayload::InputRequired { input_requests } => {
                rounds += 1;
                if !scope.live() || rounds > crate::mcp_input::MAX_CONTINUATION_ROUNDS {
                    return Err("Delegated task needs interactive input. Do not retry.".into());
                }
                let inputs = scope.fulfill(Some(input_requests)).await?;
                peer.update_task(UpdateTaskParams::new(&entry.id, inputs))
                    .await
                    .map_err(|_| "Task input outcome unknown. Do not retry.")?;
            }
            TaskPayload::Completed { result } => {
                if scope.cancelled() {
                    return Err("Call cancelled before completion.".into());
                }
                let value = completed(result)?;
                remember(&entry, true)?;
                return Ok(value);
            }
            TaskPayload::Cancelled | TaskPayload::Failed { .. } => {
                remember(&entry, true)?;
                return Err(
                    "Delegated task failed or was cancelled. Do not retry automatically.".into(),
                );
            }
            _ => return Err("Unknown delegated task status.".into()),
        }
    }
}
#[tauri::command]
pub async fn connector_task(
    state: tauri::State<'_, crate::AppState>,
    action: String,
    server: Option<String>,
    id: Option<String>,
) -> Result<Value, String> {
    let rows = state.database()?.setting::<Vec<Pending>>(KEY)?;
    if action == "list" {
        return Ok(json!(rows));
    }
    let entry = rows
        .iter()
        .find(|r| Some(&r.server) == server.as_ref() && Some(&r.id) == id.as_ref())
        .ok_or("Task is no longer pending.")?;
    if state.database()?.setting::<bool>("offline_mode")? {
        return Err("Offline mode is on.".into());
    }
    if !matches!(action.as_str(), "check" | "cancel") {
        return Err("Unknown task operation.".into());
    }
    // The connection may be older than the current rules. Cancelling stays possible.
    if action == "check" {
        let url = super::preset(&entry.server).map(|item| item.url);
        crate::enterprise::guard::connector(&entry.server, &url.unwrap_or_default())?;
    }
    restore_connections(&state, Some((std::slice::from_ref(&entry.server), &[]))).await?;
    let (peer, session) = {
        let hub = state.connectors.lock().await;
        let c = hub
            .connections
            .get(&entry.server)
            .ok_or("Reconnect the original server first.")?;
        (c.service.peer(), c.input.clone())
    };
    tokio::time::timeout(Duration::from_secs(15), async {
        if action == "cancel" {
            peer.cancel_task(CancelTaskParams::new(&entry.id))
                .await
                .map_err(|_| "Server did not confirm cancellation.")?;
            return Ok(json!({"status":"Cancellation requested"}));
        }
        let _scope = session.enter(None, &entry.tool).await?;
        let current = get(&peer, entry).await?;
        let result = match current.payload {
            TaskPayload::Completed { result } => {
                json!({"status":"Completed","result":completed(result)?})
            }
            TaskPayload::Failed { .. } => json!({"status":"Failed"}),
            TaskPayload::Cancelled => json!({"status":"Cancelled"}),
            TaskPayload::Working => return Ok(json!({"status":"Working"})),
            _ => return Ok(json!({"status":"Input required in the original live call"})),
        };
        remember(entry, true)?;
        Ok(result)
    })
    .await
    .map_err(|_| "Task check timed out. The original request was not repeated.")?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_completed_payloads() {
        assert!(completed(json!({"content":[]}).as_object().unwrap().clone()).is_ok());
        for bad in [json!({}), json!({"content":[],"text":"a".repeat(262145)})] {
            assert!(completed(bad.as_object().unwrap().clone()).is_err())
        }
    }
}
