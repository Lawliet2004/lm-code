// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
fn should_disable_dmabuf_renderer(
    disable_dmabuf: Option<&std::ffi::OsStr>,
    force_dmabuf: Option<&std::ffi::OsStr>,
) -> bool {
    disable_dmabuf.is_none() && force_dmabuf.is_none()
}

#[cfg(target_os = "linux")]
fn configure_linux_webkit() {
    // Work around WebKitGTK/Mesa DMA-BUF GBM crashes on hybrid-GPU Linux
    // systems unless the user explicitly chose a DMA-BUF mode.
    // Keep GPU accelerated compositing enabled (do NOT set
    // WEBKIT_DISABLE_COMPOSITING_MODE=1), because disabling compositing forces
    // full-window CPU software painting (~10-15 FPS). If a session ever hits a
    // compositor crash, WebProcessRecovery in lib.rs automatically falls back
    // to HardwareAccelerationPolicy::Never and reloads.
    if should_disable_dmabuf_renderer(
        std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").as_deref(),
        std::env::var_os("WEBKIT_FORCE_DMABUF_RENDERER").as_deref(),
    ) {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

fn main() {
    // Started by a connected agent to reach the running app. No window here.
    if std::env::args().nth(1).as_deref() == Some(tauri_app_lib::AGENT_TOOLS_FLAG) {
        std::process::exit(tauri_app_lib::agent_tools_bridge());
    }
    #[cfg(target_os = "linux")]
    configure_linux_webkit();
    tauri_app_lib::run()
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::should_disable_dmabuf_renderer;
    use std::ffi::OsStr;

    #[test]
    fn disables_dmabuf_by_default_without_disabling_compositing() {
        assert!(should_disable_dmabuf_renderer(None, None));
        assert!(!should_disable_dmabuf_renderer(None, Some(OsStr::new("1"))));
        assert!(!should_disable_dmabuf_renderer(Some(OsStr::new("0")), None));
    }
}
