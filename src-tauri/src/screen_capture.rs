//! Takes a picture of a window or a part of the screen with the system's own
//! tool. The person chooses what is in it each time, and nothing is taken without that.
use crate::clipboard_image::{build_clipboard_image, ClipboardImage};
use std::time::Duration;

type R<T> = Result<T, String>;
const PATIENCE: Duration = Duration::from_secs(120);

/// `None` when the person changed their mind.
#[tauri::command]
pub async fn capture_screen(app: tauri::AppHandle) -> R<Option<ClipboardImage>> {
    static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = BUSY.try_lock().map_err(|_| "A screenshot is being taken already.")?;
    choose(&app).await?.map(|bytes| build_clipboard_image(&bytes, Some(&format!("screenshot {}.png", chrono::Local::now().format("%H.%M.%S"))))).transpose()
}

#[cfg(target_os = "linux")]
async fn choose(_app: &tauri::AppHandle) -> R<Option<Vec<u8>>> {
    use futures_util::StreamExt;
    use std::collections::HashMap;
    use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};
    const DESKTOP: &str = "org.freedesktop.portal.Desktop";
    let missing = |error: zbus::Error| format!("This desktop offers no screenshots to apps: {error}");
    let bus = zbus::Connection::session().await.map_err(missing)?;
    let token = format!("lmcode{}", uuid::Uuid::new_v4().simple());
    let sender = bus.unique_name().ok_or("The desktop did not answer.")?.trim_start_matches(':').replace('.', "_");
    // The answer may come before the call returns, so listen first.
    let request = zbus::Proxy::new(&bus, DESKTOP, format!("/org/freedesktop/portal/desktop/request/{sender}/{token}"), "org.freedesktop.portal.Request").await.map_err(missing)?;
    let mut answers = request.receive_signal("Response").await.map_err(missing)?;
    let portal = zbus::Proxy::new(&bus, DESKTOP, "/org/freedesktop/portal/desktop", "org.freedesktop.portal.Screenshot").await.map_err(missing)?;
    let options = HashMap::from([("handle_token", Value::from(token.as_str())), ("interactive", Value::from(true)), ("modal", Value::from(false))]);
    let _handle: OwnedObjectPath = portal.call("Screenshot", &("", options)).await.map_err(missing)?;
    let Ok(Some(answer)) = tokio::time::timeout(PATIENCE, answers.next()).await else {
        let _ = request.call_method("Close", &()).await;
        return Ok(None);
    };
    let (code, results): (u32, HashMap<String, OwnedValue>) = answer.body().deserialize().map_err(|e| e.to_string())?;
    if code != 0 {
        return Ok(None);
    }
    let uri = results.get("uri").and_then(|uri| uri.downcast_ref::<&str>().ok()).ok_or("The desktop gave no picture.")?;
    let path = crate::clipboard_image::decode_file_uri(uri).ok_or("The desktop gave no picture.")?;
    read(&path).await.map(Some)
}

#[cfg(target_os = "macos")]
async fn choose(_app: &tauri::AppHandle) -> R<Option<Vec<u8>>> {
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let path = folder.path().join("shot.png");
    // Space switches between an area and a window, Escape stops.
    let work = tokio::process::Command::new("/usr/sbin/screencapture").args(["-i", "-x", "-o"]).arg(&path).stdin(std::process::Stdio::null()).kill_on_drop(true).status();
    match tokio::time::timeout(PATIENCE, work).await {
        Ok(Ok(_)) if path.is_file() => read(&path).await.map(Some),
        Ok(Err(error)) => Err(format!("The screenshot could not start: {error}")),
        _ => Ok(None),
    }
}

#[cfg(windows)]
async fn choose(app: &tauri::AppHandle) -> R<Option<Vec<u8>>> {
    use base64::Engine;
    use tauri_plugin_opener::OpenerExt;
    // The system's tool answers through the clipboard only.
    let now = |app: tauri::AppHandle| async move { crate::clipboard_image::read_clipboard_image(app).await.ok().flatten().map(|image| image.base64) };
    let before = now(app.clone()).await;
    app.opener().open_url("ms-screenclip:", None::<&str>).map_err(|e| e.to_string())?;
    let begun = std::time::Instant::now();
    while begun.elapsed() < PATIENCE {
        tokio::time::sleep(Duration::from_millis(400)).await;
        let shot = now(app.clone()).await;
        if let Some(shot) = shot.filter(|shot| before.as_ref() != Some(shot)) {
            return base64::engine::general_purpose::STANDARD.decode(shot).map(Some).map_err(|e| e.to_string());
        }
    }
    Ok(None)
}

#[cfg(unix)]
async fn read(path: &std::path::Path) -> R<Vec<u8>> {
    let size = tokio::fs::metadata(path).await.map_err(|e| format!("The picture could not be read: {e}"))?.len();
    if size > crate::clipboard_image::MAX_CLIPBOARD_IMAGE_BYTES as u64 {
        return Err("This picture is over 10 MiB. Choose a smaller part.".into());
    }
    tokio::fs::read(path).await.map_err(|e| format!("The picture could not be read: {e}"))
}
