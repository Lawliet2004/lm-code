//! On-demand logical usage. Keep table scans off the main connection and
//! always revalidate the exact preview before pruning any checkpoint.
use crate::{snapshots, store::Store, AppState};
use serde::Serialize;

const KEEP: &str = "snapshot_retention_v1";
const OPTIONS: [usize; 5] = [1, 5, 10, 32, 64];

fn validate(keep: usize) -> Result<usize, String> {
    if OPTIONS.contains(&keep) {
        Ok(keep)
    } else {
        Err("Choose a supported checkpoint limit.".into())
    }
}

pub(crate) fn retention(store: &Store) -> Result<usize, String> {
    validate(store.setting::<Option<usize>>(KEEP)?.unwrap_or(32))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Usage {
    id: String,
    title: String,
    messages: i64,
    artifacts: i64,
    snapshots: i64,
    count: i64,
    removable: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    conversations: Vec<Usage>,
    keep: usize,
    pending: i64,
    artifact_limit_mib: i64,
}

fn report(store: &Store, preview: Option<usize>) -> Result<Report, String> {
    let tx = store
        .connection
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    let keep = retention(store)?;
    let artifact_limit_mib = store.artifact_limit_mib()?;
    let limit = validate(preview.unwrap_or(keep))?;
    let pending = tx
        .query_row("SELECT COUNT(*) FROM snapshot_cleanup", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let mut statement = tx.prepare(
        "WITH chat AS (
           SELECT conversation_id, SUM(length(CAST(content AS BLOB))+length(CAST(reasoning AS BLOB))) AS bytes
           FROM messages GROUP BY conversation_id
         ), tools AS (
           SELECT conversation_id, SUM(size_bytes) AS bytes FROM artifacts GROUP BY conversation_id
         ), files AS (
           SELECT s.conversation_id, COUNT(DISTINCT s.id) AS count, SUM(f.size) AS bytes
           FROM snapshots s LEFT JOIN snapshot_files f ON f.snapshot_id=s.id AND f.deleted=0
           GROUP BY s.conversation_id
         )
         SELECT c.id, c.title, COALESCE(chat.bytes,0), COALESCE(tools.bytes,0),
           COALESCE(files.bytes,0), COALESCE(files.count,0)
         FROM conversations c LEFT JOIN chat ON c.id=chat.conversation_id
           LEFT JOIN tools ON c.id=tools.conversation_id LEFT JOIN files ON c.id=files.conversation_id
         ORDER BY c.updated_at DESC"
    ).map_err(|e| e.to_string())?;
    let mut conversations = statement
        .query_map([], |r| {
            Ok(Usage {
                id: r.get(0)?,
                title: r.get(1)?,
                messages: r.get(2)?,
                artifacts: r.get(3)?,
                snapshots: r.get(4)?,
                count: r.get(5)?,
                removable: Vec::new(),
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(statement);
    let index = crate::workspace_ui::index(store)?;
    conversations.retain(|row| !index.tasks.get(&row.id).is_some_and(|t| t.side_chat));
    for row in conversations
        .iter_mut()
        .filter(|row| row.count > limit as i64)
    {
        row.removable = snapshots::removable(store, &row.id, limit)?;
    }
    conversations.sort_by_key(|u| std::cmp::Reverse(u.messages + u.artifacts + u.snapshots));
    tx.commit().map_err(|e| e.to_string())?;
    Ok(Report {
        conversations,
        artifact_limit_mib,
        keep,
        pending,
    })
}

#[tauri::command]
pub async fn storage_usage(
    state: tauri::State<'_, AppState>,
    preview: Option<usize>,
) -> Result<Report, String> {
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || report(&Store::open_secondary(&db_path)?, preview))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
pub fn save_artifact_retention(state: tauri::State<'_, AppState>, mib: i64) -> Result<(), String> {
    state.database()?.save_artifact_limit(mib)
}

#[tauri::command(async)]
pub fn save_snapshot_retention(
    state: tauri::State<'_, AppState>,
    keep: usize,
) -> Result<(), String> {
    state.database()?.save_setting(KEEP, &validate(keep)?)
}

#[tauri::command]
pub async fn clean_snapshots(
    state: tauri::State<'_, AppState>,
    id: String,
    keep: usize,
    expected: Vec<String>,
) -> Result<usize, String> {
    let _op = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the active operation.")?;
    let _turn = state
        .turns
        .acquire(&id)
        .map_err(|_| "Wait for this thread to finish.")?;
    let keep = validate(keep)?;
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || {
        let store = Store::open_secondary(&db_path)?;
        snapshots::prune_reviewed(&store, &id, keep, Some(&expected))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn retry_snapshot_cleanup(state: tauri::State<'_, AppState>) -> Result<usize, String> {
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || snapshots::retry_cleanup(&Store::open_secondary(&db_path)?))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn runtime_diagnostics(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    let db_path = state.db_path.clone();
    let running = state.session_runs.running_count();
    let queued = state.session_runs.active_count().saturating_sub(running);
    let shells = state
        .pty_sessions
        .lock()
        .ok()
        .map(|sessions| sessions.len());
    let processes = state.processes.running_count();
    tokio::task::spawn_blocking(move || {
        let store = Store::open_secondary(&db_path)?;
        let mut metrics = database_metrics(&store)?;
        metrics["running"] = running.into();
        metrics["queued"] = queued.into();
        metrics["shells"] = shells.into();
        metrics["processes"] = processes.into();
        #[cfg(target_os = "linux")]
        {
            let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
            for (field, prefix) in [("residentBytes", "VmRSS:"), ("peakResidentBytes", "VmHWM:")] {
                metrics[field] = status
                    .lines()
                    .find_map(|line| {
                        line.strip_prefix(prefix)?
                            .split_whitespace()
                            .next()?
                            .parse::<u64>()
                            .ok()?
                            .checked_mul(1024)
                    })
                    .into();
            }
        }
        Ok(metrics)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn database_metrics(store: &Store) -> Result<serde_json::Value, String> {
    let db = &store.connection;
    let since = crate::store::now() - 86_400_000;
    db.query_row(
        "SELECT (SELECT page_count FROM pragma_page_count)*(SELECT page_size FROM pragma_page_size),
                (SELECT freelist_count FROM pragma_freelist_count)*(SELECT page_size FROM pragma_page_size),
                (SELECT COUNT(*) FROM session_events WHERE event_type='tool_result' AND created_at>=?1
                  AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.result.status') IN ('failure','error') END),
                (SELECT AVG(json_extract(metrics_json,'$.rounds[0].firstTokenMs'))
                   FROM message_inference i JOIN messages m ON m.id=i.message_id
                   WHERE m.created_at>=?1 AND json_valid(metrics_json)),
                EXISTS(SELECT 1 FROM sqlite_schema WHERE name='message_search')",
        [since], |row| Ok(serde_json::json!({
            "databaseBytes": row.get::<_, i64>(0)?, "reusableBytes": row.get::<_, i64>(1)?,
            "failedTools": row.get::<_, i64>(2)?, "firstTokenMs": row.get::<_, Option<f64>>(3)?,
            "indexed": row.get::<_, bool>(4)?
        })),
    ).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn clear_search_cache(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for active operations to finish.")?;
    clear_index(&*state.database()?)
}

fn clear_index(store: &Store) -> Result<(), String> {
    let tx = store
        .connection
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    tx.execute_batch(crate::store::search::DROP_INDEX)
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    store.fts_initialized.set(false);
    Ok(())
}

#[cfg(test)]
#[test]
fn clearing_search_cache_preserves_messages_and_rebuilds_on_demand() {
    let store = Store::open_memory().unwrap();
    let id = store.create_conversation().unwrap().id;
    store
        .append_message(&id, "user", "private draft", "complete")
        .unwrap();
    assert_eq!(store.search_sessions("draft", 1).unwrap().len(), 1);
    let report = database_metrics(&store).unwrap();
    assert_eq!(report["indexed"], true);
    assert!(!report.to_string().contains("private"));
    clear_index(&store).unwrap();
    assert_eq!(database_metrics(&store).unwrap()["indexed"], false);
    assert_eq!(store.search_sessions("draft", 1).unwrap().len(), 1);
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_excludes_staged_items_and_detects_changed_history() {
        let store = Store::open_memory().unwrap();
        let owner = store.create_conversation().unwrap().id;
        store
            .append_message(&owner, "user", "abc", "complete")
            .unwrap();
        let workspace = tempfile::tempdir().unwrap();
        std::fs::write(workspace.path().join("a.txt"), "test").unwrap();
        let capture =
            |n| snapshots::capture(&store, &owner, n, workspace.path(), &["a.txt".into()]).unwrap();
        let first = capture(1);
        capture(2);
        capture(3);
        let preview = report(&store, Some(1)).unwrap();
        let item = &preview.conversations[0];
        assert_eq!((item.messages, item.snapshots, item.count), (3, 12, 3));
        assert_eq!(item.removable.len(), 2);
        store.connection.execute("INSERT INTO staged_reverts(id,conversation_id,snapshot_id,created_at) VALUES('r',?1,?2,1)", [&owner,&first.id]).unwrap();
        assert!(snapshots::prune_reviewed(&store, &owner, 1, Some(&item.removable)).is_err());
        let preview = report(&store, Some(1)).unwrap();
        let ids = &preview.conversations[0].removable;
        assert_eq!(ids.len(), 1);
        assert_eq!(
            snapshots::prune_reviewed(&store, &owner, 1, Some(ids)).unwrap(),
            1
        );
        assert_eq!(report(&store, None).unwrap().conversations[0].count, 2);
        assert!(validate(0).is_err());
    }
}
