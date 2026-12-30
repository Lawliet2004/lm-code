//! One extra window per thread. It runs the same frontend, locked to a single
//! conversation. The main window keeps app-wide work such as quitting.
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const PREFIX: &str = "thread-";
const CHANGED: &str = "lmcode://thread-windows";
const REVEAL: &str = "lmcode://reveal-message";

/// The conversation a window label belongs to. Only this module creates such
/// labels, so a page in the preview browser can never have one.
pub(crate) fn conversation(label: &str) -> Option<&str> {
    label
        .strip_prefix(PREFIX)
        .filter(|id| uuid::Uuid::parse_str(id).is_ok())
}

/// Quitting belongs to the main window, which checks for unsaved work first.
pub(crate) fn allowed(command: &str) -> bool {
    !matches!(command, "finish_quit" | "hide_to_tray")
}

fn open_ids(app: &AppHandle) -> Vec<String> {
    app.webview_windows()
        .keys()
        .filter_map(|label| conversation(label).map(str::to_owned))
        .collect()
}

#[tauri::command]
pub fn thread_windows(app: AppHandle) -> Vec<String> {
    open_ids(&app)
}

/// Opens the thread's window, or brings it forward and, when a message is
/// named, scrolls to it. The main window lists which threads have one.
// Building a window in a synchronous command can deadlock on Windows.
#[tauri::command]
pub async fn open_thread_window(
    app: AppHandle,
    state: tauri::State<'_, crate::AppState>,
    conversation_id: String,
    message_id: Option<String>,
) -> Result<(), String> {
    let label = format!("{PREFIX}{conversation_id}");
    if conversation(&label).is_none() {
        return Err("That thread no longer exists.".into());
    }
    let title: String = state
        .database()?
        .connection
        .query_row(
            "SELECT title FROM conversations WHERE id=?1",
            [&conversation_id],
            |row| row.get(0),
        )
        .map_err(|_| "That thread no longer exists.")?;
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.unminimize();
        if let Some(message) = message_id {
            let _ = app.emit_to(label.as_str(), REVEAL, message);
        }
        return window.set_focus().map_err(|e| e.to_string());
    }
    let window = WebviewWindowBuilder::new(
        &app,
        &label,
        WebviewUrl::App(format!("index.html?thread={conversation_id}").into()),
    )
    .title(format!("{title} · LM Code"))
    .decorations(false)
    // The same as the main window, so opening never flashes white.
    .background_color(tauri::window::Color(25, 26, 27, 255))
    .inner_size(960.0, 780.0)
    .min_inner_size(480.0, 480.0)
    .build()
    .map_err(|e| format!("Could not open a window for this thread: {e}"))?;
    #[cfg(target_os = "linux")]
    if let Err(error) = crate::install_web_process_recovery(&window) {
        eprintln!("Could not watch the thread window: {error}");
    }
    let handle = app.clone();
    let closed = conversation_id.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            let mut ids = open_ids(&handle);
            ids.retain(|id| *id != closed);
            let _ = handle.emit(CHANGED, ids);
        }
    });
    let _ = app.emit(CHANGED, open_ids(&app));
    Ok(())
}

#[tauri::command]
pub fn close_thread_window(app: AppHandle, conversation_id: String) -> Result<(), String> {
    match app.get_webview_window(&format!("{PREFIX}{conversation_id}")) {
        Some(window) => window.destroy().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

/// The message a copied thread was opened to edit. The main window restores its
/// attachments from the original.
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditedMessage {
    conversation_id: String,
    message_id: String,
}

/// Thread windows show one thread. Everything else opens in the main window.
#[tauri::command]
pub fn show_in_main_window(
    app: AppHandle,
    conversation_id: Option<String>,
    message_id: Option<String>,
    page: Option<String>,
    edited: Option<EditedMessage>,
) {
    crate::tray::show_main_window(&app);
    let _ = app.emit_to(
        "main",
        "lmcode://main-navigate",
        serde_json::json!({ "conversationId": conversation_id, "messageId": message_id, "page": page, "edited": edited }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_thread_labels_may_call_the_app_and_never_quit_it() {
        let id = uuid::Uuid::new_v4().to_string();
        assert_eq!(conversation(&format!("thread-{id}")), Some(id.as_str()));
        for label in ["thread-", "thread-../main", "browser-1", "main"] {
            assert_eq!(conversation(label), None, "{label}");
        }
        assert!(!allowed("finish_quit"));
        assert!(allowed("send_message"));
    }
}
