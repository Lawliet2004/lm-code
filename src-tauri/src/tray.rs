//! System tray presence and hide-to-tray background management.
//!
//! Keeps LocalLM running silently in the background when the user closes the
//! main window (when `voice_agent.keep_running_in_background` is enabled),
//! exposing quick access to the Voice Agent, default external harness
//! switching, showing the window, and cleanly quitting.

use crate::{
    external_harnesses::{self, HarnessKind},
    voice_agent,
    AppState,
};
use std::sync::atomic::Ordering;
use tauri::{
    image::Image,
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

const TRAY_ICON_PNG: &[u8] = include_bytes!("../icons/32x32.png");

fn load_tray_icon() -> Option<Image<'static>> {
    let decoded = image::load_from_memory(TRAY_ICON_PNG).ok()?.into_rgba8();
    let (width, height) = decoded.dimensions();
    Some(Image::new_owned(decoded.into_raw(), width, height))
}

fn switch_default_harness_from_tray(app: &AppHandle, kind: HarnessKind) {
    let state = app.state::<AppState>();
    let updated = state.database().ok().and_then(|store| {
        let mut cfg = external_harnesses::load_config(&store).ok()?;
        cfg.default_harness = kind.id().to_string();
        external_harnesses::save_config(&store, &cfg).ok()?;
        Some(cfg)
    });
    if updated.is_some() {
        state.voice_agent.update_state(Some(app), |s| {
            s.active_harness = kind;
            s.last_action = Some(format!("Switched to {}", kind.display_name()));
        });
        voice_agent::send_desktop_notification(
            "LocalLM Default Harness",
            &format!("Active harness: {}", kind.display_name()),
        );
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn setup_tray(app: &AppHandle) -> Result<(), String> {
    let talk = MenuItemBuilder::with_id("voice_toggle", "Talk now (Voice Agent)")
        .build(app)
        .map_err(|e| e.to_string())?;
    let show = MenuItemBuilder::with_id("show_main", "Open LocalLM")
        .build(app)
        .map_err(|e| e.to_string())?;
    let agy = MenuItemBuilder::with_id("harness_antigravity", "Default: Antigravity")
        .build(app)
        .map_err(|e| e.to_string())?;
    let codex = MenuItemBuilder::with_id("harness_codex", "Default: Codex")
        .build(app)
        .map_err(|e| e.to_string())?;
    let claude = MenuItemBuilder::with_id("harness_claude", "Default: Claude")
        .build(app)
        .map_err(|e| e.to_string())?;
    let grok = MenuItemBuilder::with_id("harness_grok", "Default: Grok")
        .build(app)
        .map_err(|e| e.to_string())?;
    let native = MenuItemBuilder::with_id("harness_native", "Default: LocalLM Native")
        .build(app)
        .map_err(|e| e.to_string())?;
    let quit = MenuItemBuilder::with_id("quit_app", "Quit LocalLM")
        .build(app)
        .map_err(|e| e.to_string())?;

    let menu = MenuBuilder::new(app)
        .item(&talk)
        .item(&show)
        .separator()
        .item(&agy)
        .item(&codex)
        .item(&claude)
        .item(&grok)
        .item(&native)
        .separator()
        .item(&quit)
        .build()
        .map_err(|e| e.to_string())?;

    let mut builder = TrayIconBuilder::with_id("locallm-tray")
        .menu(&menu)
        .tooltip("LocalLM · Providers & Voice Agent")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "voice_toggle" => {
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = voice_agent::handle_trigger_command(&app_clone, "toggle").await;
                });
            }
            "show_main" => show_main_window(app),
            "harness_antigravity" => switch_default_harness_from_tray(app, HarnessKind::Antigravity),
            "harness_claude" => switch_default_harness_from_tray(app, HarnessKind::Claude),
            "harness_codex" => switch_default_harness_from_tray(app, HarnessKind::Codex),
            "harness_grok" => switch_default_harness_from_tray(app, HarnessKind::Grok),
            "harness_native" => switch_default_harness_from_tray(app, HarnessKind::Native),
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
