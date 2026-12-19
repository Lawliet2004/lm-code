// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
fn configure_linux_webkit() {
    // DMA-BUF and accelerated compositing are independent. On hybrid
    // Wayland systems WebKit can still composite on NVIDIA while GTK presents
    // on the integrated GPU. Choose the backing store before the first paint.
    let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some()
        && std::env::var("GDK_BACKEND").as_deref() != Ok("x11");
    let hybrid = std::path::Path::new("/proc/driver/nvidia/gpus").is_dir()
        && std::fs::read_dir("/sys/class/drm")
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().starts_with("renderD"))
            .any(|entry| {
                std::fs::read_to_string(entry.path().join("device/vendor"))
                    .is_ok_and(|vendor| matches!(vendor.trim(), "0x1002" | "0x8086"))
            });
    if wayland
        && hybrid
        && [
            "WEBKIT_DISABLE_COMPOSITING_MODE",
            "WEBKIT_FORCE_COMPOSITING_MODE",
            "WEBKIT_FORCE_DMABUF_RENDERER",
        ]
        .iter()
        .all(|key| std::env::var_os(key).is_none())
    {
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
    }

    // Work around WebKitGTK/Mesa DMA-BUF GBM crashes on hybrid-GPU Linux
    // systems unless the user explicitly chose a DMA-BUF mode.
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
        && std::env::var_os("WEBKIT_FORCE_DMABUF_RENDERER").is_none()
    {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    configure_linux_webkit();
    tauri_app_lib::run()
}
