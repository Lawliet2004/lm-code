//! System tray presence and hide-to-tray background management.
//!
//! Exposes quick access to reopen the LM Code window and cleanly quit.

use crate::AppState;
use std::sync::atomic::Ordering;
use tauri::{
    image::Image,
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};

const TRAY_ICON_PNG: &[u8] = include_bytes!("../icons/32x32.png");

fn load_tray_icon() -> Option<Image<'static>> {
    let decoded = image::load_from_memory(TRAY_ICON_PNG).ok()?.into_rgba8();
    let (width, height) = decoded.dimensions();
    Some(Image::new_owned(decoded.into_raw(), width, height))
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn setup_tray(app: &AppHandle) -> Result<(), String> {
    let show = MenuItemBuilder::with_id("show_main", "Open LM Code")
        .build(app)
        .map_err(|e| e.to_string())?;
    let voice_new = MenuItemBuilder::with_id("voice_new_task", "Voice Agent: New task")
        .build(app)
        .map_err(|e| e.to_string())?;
    let voice_settings = MenuItemBuilder::with_id("voice_settings", "Voice Agent settings")
        .build(app)
        .map_err(|e| e.to_string())?;
    let quit = MenuItemBuilder::with_id("quit_app", "Quit LM Code")
        .build(app)
        .map_err(|e| e.to_string())?;

    let menu = MenuBuilder::new(app)
        .item(&show)
        .separator()
        .item(&voice_new)
        .item(&voice_settings)
        .separator()
        .item(&quit)
        .build()
        .map_err(|e| e.to_string())?;

    let mut builder = TrayIconBuilder::with_id("locallm-tray")
        .menu(&menu)
        .tooltip("LM Code")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show_main" => show_main_window(app),
            "voice_new_task" => {
                app.state::<crate::voice_agent::VoiceAgentManager>()
                    .trigger_manual(app, crate::voice_agent::shortcuts::VoiceAction::NewTask);
            }
            "voice_settings" => {
                show_main_window(app);
                let _ = app.emit(
                    "locallm://open-settings",
                    serde_json::json!({ "page": "voice-agent" }),
                );
            }
            "quit_app" => {
                let state = app.state::<AppState>();
                state.quitting.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = load_tray_icon() {
        builder = builder.icon(icon);
    }

    builder.build(app).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn quit_app(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<(), String> {
    state.quitting.store(true, Ordering::SeqCst);
    app.exit(0);
    Ok(())
}
