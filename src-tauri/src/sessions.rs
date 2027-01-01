//! Session management, search hits, and conversation event types (Phase 1).

use serde::{Deserialize, Serialize};

/// A lightweight invalidation, not a second copy of tool/model payloads.
/// Readers fetch committed journal rows through the existing cursor command.
pub(crate) static ACTIVITY_TARGET: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

pub fn initialize_activity_events(app: tauri::AppHandle) {
    let _ = ACTIVITY_TARGET.set(app);
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ActivityNotification<'a> {
    conversation_id: &'a str,
    seq: u64,
}

pub(crate) fn runs_changed(){
    crate::sharing::changed();
    use tauri::Emitter;
    if let Some(app)=ACTIVITY_TARGET.get(){let _=app.emit("lmcode://runs-changed",());}
}

pub fn notify_activity(conversation_id: &str, seq: u64) {
    crate::sharing::changed();
    use tauri::Emitter;
    if let Some(app) = ACTIVITY_TARGET.get() {
        let _ = app.emit(
            "lmcode://session-activity",
            ActivityNotification {
                conversation_id,
                seq,
            },
        );
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub conversation_id: String,
    pub conversation_title: String,
    pub message_id: String,
    pub role: String,
    pub excerpt: String,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionEvent {
    pub id: String,
    pub conversation_id: String,
    pub run_id: Option<String>,
    pub seq: u64,
    pub step_id: Option<String>,
    pub tool_call_id: Option<String>,
    pub event_type: String,
    pub payload: serde_json::Value,
    pub ignorable: bool,
    pub created_at: i64,
}

#[tauri::command]
pub async fn get_session_events(
    state: tauri::State<'_, crate::AppState>,
    conversation_id: String,
    from_seq: Option<u64>,
    limit: Option<u32>,
    before_seq: Option<u64>,
    latest: Option<bool>,
) -> Result<Vec<SessionEvent>, String> {
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || {
        let store = crate::store::Store::open_secondary(&db_path)?;
        if let Some(before) = before_seq.or_else(|| latest.unwrap_or(false).then_some(u64::MAX)) {
            return store.session_events_before(&conversation_id, before, limit);
        }
        store.session_events(&conversation_id, from_seq, limit)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn search_sessions(
    state: tauri::State<'_, crate::AppState>,
    query: String,
    limit: Option<usize>,
    conversation_ids: Option<Vec<String>>,
    offset: Option<usize>,
    role: Option<String>,
) -> Result<Vec<Hit>, String> {
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || {
        let store = crate::store::Store::open_secondary(&db_path)?;
        store.search_filtered(
            &query,
            limit.unwrap_or(50),
            conversation_ids.as_deref(),
            offset.unwrap_or_default(),
            role.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Find within one conversation. Only message ids and counts are returned.
#[tauri::command]
pub async fn find_in_conversation(
    state: tauri::State<'_, crate::AppState>,
    conversation_id: String,
    query: String,
) -> Result<Vec<crate::store::search::Found>, String> {
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || {
        crate::store::Store::open_secondary(&db_path)?.find_in_conversation(&conversation_id, &query)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The messages behind saved bookmarks, from any thread. The bookmarks and
/// their names stay in the window's own storage.
#[tauri::command]
pub async fn bookmarked_messages(
    state: tauri::State<'_, crate::AppState>,
    message_ids: Vec<String>,
    query: String,
) -> Result<Vec<crate::store::search::Bookmarked>, String> {
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || {
        crate::store::Store::open_secondary(&db_path)?.bookmarked_messages(&message_ids, &query)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The few messages a reference or handoff quotes, without the whole history.
#[tauri::command]
pub async fn conversation_excerpts(
    state: tauri::State<'_, crate::AppState>,
    conversation_id: String,
) -> Result<Vec<crate::store::search::Excerpt>, String> {
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || {
        crate::store::Store::open_secondary(&db_path)?.conversation_excerpts(&conversation_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod activity_notification_tests {
    #[test]
    fn invalidation_contains_only_committed_cursor_and_conversation() {
        let value = serde_json::to_value(super::ActivityNotification {
            conversation_id: "chat",
            seq: 42,
        })
        .unwrap();
        assert_eq!(value, serde_json::json!({"conversationId":"chat","seq":42}));
        // Store-only/test environments have no app handle and remain supported.
        super::notify_activity("chat", 42);
    }
}
