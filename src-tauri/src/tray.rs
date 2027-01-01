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

    let mut builder = TrayIconBuilder::with_id("lmcode-tray")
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
                    "lmcode://open-settings",
                    serde_json::json!({ "page": "voice-agent" }),
                );
            }
            "quit_app" => {
                show_main_window(app);
                let _ = app.emit_to("main", "lmcode://quit-requested", ());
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

/// `asked` hides the window because the person just chose that, whatever the settings say.
#[tauri::command]
pub fn hide_to_tray(app: AppHandle, asked: Option<bool>) -> Result<bool, String> {
    let ready = app.state::<AppState>().tray_ready.load(Ordering::SeqCst);
    if !(asked == Some(true) && ready) && !crate::voice_agent::should_hide_to_tray(&app) {
        return Ok(false);
    }
    let window = app.get_webview_window("main").ok_or("Main window unavailable")?;
    window.hide().map_err(|error| error.to_string())?;
    app.state::<crate::live_voice::Calls>().disconnect();
    let _ = app.emit_to("main", "live-voice-disconnect", ());
    Ok(true)
}

#[tauri::command]
pub fn finish_quit(app: AppHandle, state: tauri::State<'_, AppState>, restart: Option<bool>) -> Result<(), String> {
    state.quitting.store(true, Ordering::SeqCst);
    if restart == Some(true) {
        // Otherwise the new one finds this one still here and leaves again.
        tauri_plugin_single_instance::destroy(&app);
        app.restart();
    }
    app.exit(0);
    Ok(())
}

/// Closes the app the usual way, with its questions.
#[tauri::command]
pub fn quit_app(app: AppHandle) -> Result<(), String> {
    app.emit_to("main", "lmcode://quit-requested", ()).map_err(|error| error.to_string())
}

/// Closes the app the usual way, with its questions, and starts it again.
#[tauri::command]
pub fn restart_app(app: AppHandle) -> Result<(), String> {
    app.emit_to("main", "lmcode://quit-requested", true).map_err(|error| error.to_string())
}
