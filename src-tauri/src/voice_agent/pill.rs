//! Floating always-on-top, non-focus-stealing Voice Agent pill overlay window.
//!
//! On Linux Wayland (KDE Plasma, Sway, Hyprland, etc.), dynamically loads
//! `libgtk-layer-shell.so.0` and anchors the Tauri WebviewWindow to `OVERLAY`
//! with `KeyboardMode::None` so it stays centered top/bottom on the active
//! monitor without ever stealing focus from full-screen apps or browsers.
//! Falls back cleanly to `GdkWindowTypeHint::Notification` on X11/GNOME.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

pub const PILL_LABEL: &str = "voice-pill";
const EDGE_MARGIN: i32 = 16;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PillConfig {
    pub position: String, // "bottom" | "top"
    #[serde(default = "default_pill_style")]
    pub style: String, // "minimal" | "standard" | "transcript"
    pub size: String,     // "compact" | "regular" | "large"
    pub surface: String, // "charcoal" | "obsidian" | "slate" | "cobalt" | "paper" | "frosted" | "theme"
    pub waveform: String, // "bars" | "ribbon" | "ink" | "dots"
    pub live_transcript: bool,
}

fn default_pill_style() -> String {
    "standard".into()
}

impl Default for PillConfig {
    fn default() -> Self {
        Self {
            position: "bottom".into(),
            style: default_pill_style(),
            size: "regular".into(),
            surface: "charcoal".into(),
            waveform: "bars".into(),
            live_transcript: false,
        }
    }
}

/// Whether the overlay window should use its expanded dimensions for a given phase.
pub fn pill_expanded_for_phase(config: &PillConfig, phase: &str) -> bool {
    match config.style.as_str() {
        "transcript" => matches!(phase, "listening" | "transcribing"),
        "minimal" => matches!(phase, "sent" | "error"),
        _ => false,
    }
}

/// Logical window dimensions including soft drop-shadow padding (4px per side).
pub fn pill_window_size(style: &str, size: &str, expanded: bool) -> (u32, u32) {
    match style {
        "minimal" => {
            if expanded {
                // Brief sent/error confirmation needs room for a status message.
                match size {
                    "large" => (292, 54),
                    "regular" => (256, 48),
                    _ => (224, 44),
                }
            } else {
                match size {
                    "large" => (176, 50),
                    "regular" => (148, 44),
                    _ => (124, 38),
                }
            }
        }
        "transcript" => {
            if expanded {
                match size {
                    "large" => (444, 124),
                    "regular" => (392, 110),
                    _ => (344, 98),
                }
            } else {
                match size {
                    "large" => (340, 58),
                    "regular" => (292, 50),
                    _ => (252, 44),
                }
            }
        }
        _ => match size {
            "large" => (340, 58),
            "regular" => (292, 50),
            _ => (252, 44),
        },
    }
}

/// Create the hidden overlay at first use, or prewarm it for returning voice users.
pub fn ensure_pill_window(app: &AppHandle, config: &PillConfig) -> Result<(), String> {
    if app.get_webview_window(PILL_LABEL).is_some() {
        return Ok(());
    }
    let (w, h) = pill_window_size(&config.style, &config.size, false);
    let builder = WebviewWindowBuilder::new(
        app,
        PILL_LABEL,
        WebviewUrl::App("index.html?window=voice-pill".into()),
    )
    .title("LM Code Voice Agent")
    .inner_size(f64::from(w), f64::from(h))
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .resizable(true)
    .visible(false)
    .shadow(false);
    // Tauri offers transparent windows on macOS only with its private API feature.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.transparent(true);

    let window = builder
        .build()
        .map_err(|e| format!("Could not create Voice Agent pill window: {e}"))?;

    #[cfg(target_os = "linux")]
    {
        let win = window.clone();
        let cfg = config.clone();
        let _ = window.run_on_main_thread(move || {
            linux_layer::configure_pill_gtk(&win, &cfg, false);
        });
    }

    Ok(())
}

pub fn show_pill(app: &AppHandle, config: &PillConfig, expanded: bool) {
    if ensure_pill_window(app, config).is_err() {
        return;
    }
    let Some(window) = app.get_webview_window(PILL_LABEL) else {
        return;
    };
    let (w, h) = pill_window_size(&config.style, &config.size, expanded);

    #[cfg(target_os = "linux")]
    {
        let win = window.clone();
        let cfg = config.clone();
        let _ = window.run_on_main_thread(move || {
            linux_layer::apply_pill_layout(&win, &cfg, w as i32, h as i32, true);
        });
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = window.set_size(tauri::LogicalSize::new(f64::from(w), f64::from(h)));
        position_fallback(&window, &config.position, w, h);
        let _ = window.show();
    }
}

pub fn update_pill_layout(app: &AppHandle, config: &PillConfig, expanded: bool, visible: bool) {
    let Some(window) = app.get_webview_window(PILL_LABEL) else {
        return;
    };
    let (w, h) = pill_window_size(&config.style, &config.size, expanded);

    #[cfg(target_os = "linux")]
    {
        let win = window.clone();
        let cfg = config.clone();
        let _ = window.run_on_main_thread(move || {
            linux_layer::apply_pill_layout(&win, &cfg, w as i32, h as i32, visible);
        });
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = window.set_size(tauri::LogicalSize::new(f64::from(w), f64::from(h)));
        if visible {
            position_fallback(&window, &config.position, w, h);
        }
    }
}

pub fn hide_pill(app: &AppHandle) {
    let Some(window) = app.get_webview_window(PILL_LABEL) else {
        return;
    };
    #[cfg(target_os = "linux")]
    {
        let win = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(gtk_win) = win.gtk_window() {
                use gtk::prelude::WidgetExt;
                gtk_win.hide();
            } else {
                let _ = win.hide();
            }
        });
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = window.hide();
    }
}

#[cfg(not(target_os = "linux"))]
fn position_fallback(window: &tauri::WebviewWindow, position: &str, width: u32, height: u32) {
    if let Ok(Some(monitor)) = window.current_monitor() {
        let scale = monitor.scale_factor();
        let size = monitor.size().to_logical::<f64>(scale);
        let origin = monitor.position().to_logical::<f64>(scale);
        let x = origin.x + (size.width - f64::from(width)) / 2.0;
        let y = if position == "top" {
            origin.y + f64::from(EDGE_MARGIN)
        } else {
            origin.y + size.height - f64::from(height) - f64::from(EDGE_MARGIN)
        };
        let _ = window.set_position(tauri::LogicalPosition::new(x, y));
    }
}

#[cfg(target_os = "linux")]
mod linux_layer {
    use super::*;
    use gdk::prelude::{DeviceExt, MonitorExt, SeatExt};
    use gtk::glib::object::ObjectType;
    use gtk::prelude::{GtkWindowExt, WidgetExt};
    use std::ffi::{c_char, c_int, c_void, CString};
    use std::sync::OnceLock;
    use webkit2gtk::WebViewExt;

    // gtk-layer-shell enum values from gtk-layer-shell.h
    const LAYER_OVERLAY: c_int = 3;
    const KEYBOARD_NONE: c_int = 0;
    const EDGE_TOP: c_int = 2;
    const EDGE_BOTTOM: c_int = 3;

    struct LayerShellApi {
        is_supported: unsafe extern "C" fn() -> c_int,
        init_for_window: unsafe extern "C" fn(*mut c_void),
        is_layer_window: unsafe extern "C" fn(*mut c_void) -> c_int,
        set_namespace: unsafe extern "C" fn(*mut c_void, *const c_char),
        set_layer: unsafe extern "C" fn(*mut c_void, c_int),
        set_keyboard_mode: unsafe extern "C" fn(*mut c_void, c_int),
        set_anchor: unsafe extern "C" fn(*mut c_void, c_int, c_int),
        set_margin: unsafe extern "C" fn(*mut c_void, c_int, c_int),
        set_monitor: unsafe extern "C" fn(*mut c_void, *mut c_void),
    }

    // Safety: function pointers live for the lifetime of the loaded shared object.
    unsafe impl Send for LayerShellApi {}
    unsafe impl Sync for LayerShellApi {}

    static LAYER_SHELL: OnceLock<Option<LayerShellApi>> = OnceLock::new();

    fn layer_shell() -> Option<&'static LayerShellApi> {
        LAYER_SHELL
            .get_or_init(|| unsafe {
                let lib_name = CString::new("libgtk-layer-shell.so.0").ok()?;
                let handle = libc::dlopen(lib_name.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
                if handle.is_null() {
                    return None;
                }
                macro_rules! load {
                    ($sym:literal, $ty:ty) => {{
                        let Some(cname) = CString::new($sym).ok() else {
                            libc::dlclose(handle);
                            return None;
                        };
                        let ptr = libc::dlsym(handle, cname.as_ptr());
                        if ptr.is_null() {
                            libc::dlclose(handle);
                            return None;
                        }
                        std::mem::transmute::<*mut c_void, $ty>(ptr)
                    }};
                }
                let api = LayerShellApi {
                    is_supported: load!("gtk_layer_is_supported", unsafe extern "C" fn() -> c_int),
                    init_for_window: load!(
                        "gtk_layer_init_for_window",
                        unsafe extern "C" fn(*mut c_void)
                    ),
                    is_layer_window: load!(
                        "gtk_layer_is_layer_window",
                        unsafe extern "C" fn(*mut c_void) -> c_int
                    ),
                    set_namespace: load!(
                        "gtk_layer_set_namespace",
                        unsafe extern "C" fn(*mut c_void, *const c_char)
                    ),
                    set_layer: load!(
                        "gtk_layer_set_layer",
                        unsafe extern "C" fn(*mut c_void, c_int)
                    ),
                    set_keyboard_mode: load!(
                        "gtk_layer_set_keyboard_mode",
                        unsafe extern "C" fn(*mut c_void, c_int)
                    ),
                    set_anchor: load!(
                        "gtk_layer_set_anchor",
                        unsafe extern "C" fn(*mut c_void, c_int, c_int)
                    ),
                    set_margin: load!(
                        "gtk_layer_set_margin",
                        unsafe extern "C" fn(*mut c_void, c_int, c_int)
                    ),
                    set_monitor: load!(
                        "gtk_layer_set_monitor",
                        unsafe extern "C" fn(*mut c_void, *mut c_void)
                    ),
                };
                if (api.is_supported)() != 0 {
                    Some(api)
                } else {
                    libc::dlclose(handle);
                    None
                }
            })
            .as_ref()
    }

    pub fn configure_pill_gtk(window: &tauri::WebviewWindow, config: &PillConfig, show: bool) {
        let Ok(gtk_win) = window.gtk_window() else {
            return;
        };
        gtk_win.set_decorated(false);
        gtk_win.set_accept_focus(false);
        gtk_win.set_focus_on_map(false);
        gtk_win.set_skip_taskbar_hint(true);
        gtk_win.set_skip_pager_hint(true);
        gtk_win.set_keep_above(true);
        gtk_win.set_app_paintable(true);

        if let Some(screen) = gtk::prelude::WidgetExt::screen(&gtk_win) {
            if let Some(visual) = screen.rgba_visual() {
                gtk_win.set_visual(Some(&visual));
            }
        }

        // Ensure WebKitGTK surface is genuinely transparent.
        let _ = window.with_webview(|wv| {
            let view = wv.inner();
            view.set_background_color(&gdk::RGBA::new(0.0, 0.0, 0.0, 0.0));
            view.set_can_focus(false);
        });

        let ptr = gtk_win.as_ptr() as *mut c_void;
        if let Some(api) = layer_shell() {
            unsafe {
                if (api.is_layer_window)(ptr) == 0 && !gtk_win.is_realized() {
                    (api.init_for_window)(ptr);
                    if let Ok(ns) = CString::new("lm-code-voice-pill") {
                        (api.set_namespace)(ptr, ns.as_ptr());
                    }
                    (api.set_layer)(ptr, LAYER_OVERLAY);
                    (api.set_keyboard_mode)(ptr, KEYBOARD_NONE);
                }
            }
        } else {
            gtk_win.set_type_hint(gdk::WindowTypeHint::Notification);
        }

        let (w, h) = pill_window_size(&config.style, &config.size, false);
        apply_pill_layout(window, config, w as i32, h as i32, show);
    }

    pub fn apply_pill_layout(
        window: &tauri::WebviewWindow,
        config: &PillConfig,
        width: i32,
        height: i32,
        show: bool,
    ) {
        let Ok(gtk_win) = window.gtk_window() else {
            return;
        };
        gtk_win.set_accept_focus(false);
        gtk_win.set_focus_on_map(false);

        let geom = gdk::Geometry::new(
            width,
            height,
            width,
            height,
            width,
            height,
            0,
            0,
            0.0,
            0.0,
            gdk::Gravity::NorthWest,
        );
        gtk_win.set_geometry_hints(
            None::<&gtk::Widget>,
            Some(&geom),
            gdk::WindowHints::MIN_SIZE | gdk::WindowHints::MAX_SIZE,
        );
        gtk_win.set_size_request(width, height);
        gtk_win.set_default_size(width, height);
        gtk_win.resize(width, height);

        let top = config.position == "top";
        let monitor = pointer_monitor(&gtk_win);
        let ptr = gtk_win.as_ptr() as *mut c_void;

        if let Some(api) = layer_shell() {
            unsafe {
                if (api.is_layer_window)(ptr) != 0 {
                    if let Some(ref mon) = monitor {
                        let mon_ptr = mon.as_ptr() as *mut c_void;
                        (api.set_monitor)(ptr, mon_ptr);
                    }
                    (api.set_anchor)(ptr, EDGE_TOP, i32::from(top));
                    (api.set_anchor)(ptr, EDGE_BOTTOM, i32::from(!top));
                    (api.set_margin)(ptr, EDGE_TOP, if top { EDGE_MARGIN } else { 0 });
                    (api.set_margin)(ptr, EDGE_BOTTOM, if top { 0 } else { EDGE_MARGIN });
                }
            }
        } else if let Some(ref mon) = monitor {
            let workarea = mon.workarea();
            let x = workarea.x() + (workarea.width() - width) / 2;
            let y = if top {
                workarea.y() + EDGE_MARGIN
            } else {
                workarea.y() + workarea.height() - height - EDGE_MARGIN
            };
            gtk_win.move_(x, y);
        }

        if show {
            gtk_win.show_all();
            if let Some(gdk_win) = gtk_win.window() {
                gdk_win.set_accept_focus(false);
                // Match rounded pill bounds so transparent shadow padding stays click-through.
                let pad = 4;
                let rect = cairo::RectangleInt::new(
                    pad,
                    pad,
                    (width - pad * 2).max(1),
                    (height - pad * 2).max(1),
                );
                let region = cairo::Region::create_rectangle(&rect);
                gdk_win.input_shape_combine_region(&region, 0, 0);
            }
        }
    }

    fn pointer_monitor(gtk_win: &gtk::ApplicationWindow) -> Option<gdk::Monitor> {
        let display = gtk_win.display();
        if let Some(seat) = display.default_seat() {
            if let Some(pointer) = seat.pointer() {
                let (_, x, y) = pointer.position();
                if let Some(mon) = display.monitor_at_point(x, y) {
                    return Some(mon);
                }
            }
        }
        display.primary_monitor().or_else(|| display.monitor(0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pill_sizes_scale_cleanly_across_styles_and_sizes() {
        let (mcw, mch) = pill_window_size("minimal", "compact", false);
        let (mrw, mrh) = pill_window_size("minimal", "regular", false);
        let (mlw, mlh) = pill_window_size("minimal", "large", false);
        assert!(mcw < mrw && mrw < mlw);
        assert!(mch < mrh && mrh < mlh);

        let (scw, sch) = pill_window_size("standard", "compact", false);
        let (srw, srh) = pill_window_size("standard", "regular", false);
        let (slw, slh) = pill_window_size("standard", "large", false);
        assert!(mlw < scw);
        assert!(scw < srw && srw < slw);
        assert!(sch < srh && srh < slh);

        let (tcw, tch) = pill_window_size("transcript", "compact", true);
        let (trw, trh) = pill_window_size("transcript", "regular", true);
        let (tlw, tlh) = pill_window_size("transcript", "large", true);
        assert!(tcw > scw && tch > sch);
        assert!(tcw < trw && trw < tlw);
        assert!(tch < trh && trh < tlh);

        let (tsw, tsh) = pill_window_size("transcript", "regular", false);
        assert_eq!((tsw, tsh), (srw, srh));

        let (mew, _) = pill_window_size("minimal", "regular", true);
        assert!(mew > mrw);
    }
}
