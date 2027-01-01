//! Clickable OS corner desktop notifications for Voice Agent task completion,
//! approval alerts, and errors.
//!
//! Uses `org.freedesktop.Notifications` over Session D-Bus on Linux so clicking
//! the notification raises LM Code and opens the exact conversation directly.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{AppHandle, Emitter};

/// Convert an assistant's markdown reply into a crisp, readable 1-line preview.
pub fn summarize_reply_for_notification(text: &str, max_chars: usize) -> String {
    let mut cleaned_lines = Vec::new();
    let mut in_fence = false;
    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.is_empty() {
            continue;
        }
        let line = trimmed
            .trim_start_matches('#')
            .trim_start_matches(['-', '*', '>'])
            .trim()
            .replace("**", "")
            .replace("__", "")
            .replace('`', "");
        if !line.is_empty() {
            cleaned_lines.push(line);
        }
        if cleaned_lines.len() >= 3 {
            break;
        }
    }
    let joined = cleaned_lines
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if joined.is_empty() {
        return "Task finished.".into();
    }
    if joined.chars().count() <= max_chars {
        return joined;
    }
    let truncated: String = joined.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{}…", truncated.trim_end())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotifyUrgency {
    Normal,
    Urgent,
}

#[cfg(target_os = "linux")]
static CLICK_MAP: OnceLock<Arc<Mutex<HashMap<u32, String>>>> = OnceLock::new();
#[cfg(target_os = "linux")]
static LISTENER_STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(target_os = "linux")]
fn click_map() -> &'static Arc<Mutex<HashMap<u32, String>>> {
    CLICK_MAP.get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
}

#[cfg(target_os = "linux")]
fn ensure_action_listener(app: AppHandle) {
    if LISTENER_STARTED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let Ok(conn) = zbus::Connection::session().await else {
            LISTENER_STARTED.store(false, std::sync::atomic::Ordering::SeqCst);
            return;
        };
        let Ok(proxy) = zbus::Proxy::new(
            &conn,
            "org.freedesktop.Notifications",
            "/org/freedesktop/Notifications",
            "org.freedesktop.Notifications",
        )
        .await
        else {
            LISTENER_STARTED.store(false, std::sync::atomic::Ordering::SeqCst);
            return;
        };
        let Ok(mut invoked) = proxy.receive_signal("ActionInvoked").await else {
            LISTENER_STARTED.store(false, std::sync::atomic::Ordering::SeqCst);
            return;
        };
        let Ok(mut closed) = proxy.receive_signal("NotificationClosed").await else {
            LISTENER_STARTED.store(false, std::sync::atomic::Ordering::SeqCst);
            return;
        };

        use futures_util::StreamExt;
        loop {
            tokio::select! {
                Some(msg) = invoked.next() => {
                    if let Ok((id, _action_key)) = msg.body().deserialize::<(u32, String)>() {
                        let conv_id = click_map()
                            .lock()
                            .ok()
                            .and_then(|mut map| map.remove(&id));
                        if let Some(conversation_id) = conv_id {
                            crate::tray::show_main_window(&app);
                            let _ = app.emit(
                                "lmcode://open-conversation",
                                serde_json::json!({ "conversationId": conversation_id }),
                            );
                        }
                    }
                }
                Some(msg) = closed.next() => {
                    if let Ok((id, _reason)) = msg.body().deserialize::<(u32, u32)>() {
                        if let Ok(mut map) = click_map().lock() {
                            map.remove(&id);
                        }
                    }
                }
                else => break,
            }
        }
        LISTENER_STARTED.store(false, std::sync::atomic::Ordering::SeqCst);
    });
}

/// A notification for the interface, which knows what the person is looking at.
#[tauri::command]
pub fn show_notification(app: AppHandle, title: String, body: String, conversation_id: Option<String>, urgent: bool) {
    let short = |text: String, limit: usize| text.chars().take(limit).collect::<String>();
    let urgency = if urgent { NotifyUrgency::Urgent } else { NotifyUrgency::Normal };
    send_notification(&app, short(title, 120), short(body, 400), conversation_id.filter(|id| id.len() <= 128), urgency);
}

/// Send a corner desktop notification. Clicking it opens LM Code to `conversation_id`.
pub fn send_notification(
    app: &AppHandle,
    title: String,
    body: String,
    conversation_id: Option<String>,
    urgency: NotifyUrgency,
) {
    crate::sharing::push::tell(app, &title, &body, conversation_id.as_deref(), urgency == NotifyUrgency::Urgent);
    #[cfg(target_os = "linux")]
    {
        let app_clone = app.clone();
        ensure_action_listener(app_clone);
        tauri::async_runtime::spawn(async move {
            if send_linux_dbus_notification(&title, &body, conversation_id.as_deref(), urgency)
                .await
                .is_err()
            {
                let _ = send_linux_notify_send_fallback(&title, &body, urgency).await;
            }
        });
    }

    #[cfg(target_os = "macos")]
    {
        let _ = (app, conversation_id, urgency);
        tauri::async_runtime::spawn(async move {
            let safe_title = title.replace(['"', '\\'], " ");
            let safe_body = body.replace(['"', '\\'], " ");
            let script =
                format!("display notification \"{safe_body}\" with title \"{safe_title}\"");
            let _ = tokio::process::Command::new("osascript")
                .args(["-e", &script])
                .output()
                .await;
        });
        return;
    }

    #[cfg(target_os = "windows")]
    {
        let _ = (app, conversation_id, urgency);
        tauri::async_runtime::spawn(async move {
            let safe_title = title.replace(['\'', '"', '`', '$'], " ");
            let safe_body = body.replace(['\'', '"', '`', '$'], " ");
            let script = format!(
                "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null; \
                 $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02); \
                 $texts = $xml.GetElementsByTagName('text'); \
                 $texts.Item(0).AppendChild($xml.CreateTextNode('{safe_title}')) > $null; \
                 $texts.Item(1).AppendChild($xml.CreateTextNode('{safe_body}')) > $null; \
                 $toast = [Windows.UI.Notifications.ToastNotification]::new($xml); \
                 [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('LM Code').Show($toast)"
            );
            let mut cmd = tokio::process::Command::new("powershell");
            cmd.args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script]);
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
            let _ = cmd.output().await;
        });
    }
}

#[cfg(target_os = "linux")]
async fn send_linux_dbus_notification(
    title: &str,
    body: &str,
    conversation_id: Option<&str>,
    urgency: NotifyUrgency,
) -> Result<(), String> {
    let conn = zbus::Connection::session()
        .await
        .map_err(|e| e.to_string())?;
    let proxy = zbus::Proxy::new(
        &conn,
        "org.freedesktop.Notifications",
        "/org/freedesktop/Notifications",
        "org.freedesktop.Notifications",
    )
    .await
    .map_err(|e| e.to_string())?;

    let actions: Vec<&str> = if conversation_id.is_some() {
        vec!["default", "Open in LM Code"]
    } else {
        vec![]
    };
    let mut hints: HashMap<&str, zbus::zvariant::Value<'_>> = HashMap::new();
    hints.insert(
        "desktop-entry",
        zbus::zvariant::Value::from("app.lmcode.desktop"),
    );
    hints.insert("x-kde-appname", zbus::zvariant::Value::from("LM Code"));
    let urgency_byte: u8 = match urgency {
        NotifyUrgency::Normal => 1,
        NotifyUrgency::Urgent => 2,
    };
    hints.insert("urgency", zbus::zvariant::Value::from(urgency_byte));

    let timeout_ms: i32 = match urgency {
        NotifyUrgency::Normal => 8000,
        NotifyUrgency::Urgent => 0, // Stays visible until dismissed or clicked.
    };

    let notif_id: u32 = proxy
        .call(
            "Notify",
            &(
                "LM Code",
                0u32,
                "app.lmcode.desktop",
                title,
                body,
                actions,
                hints,
                timeout_ms,
            ),
        )
        .await
        .map_err(|e| e.to_string())?;

    if let Some(conv_id) = conversation_id {
        if let Ok(mut map) = click_map().lock() {
            // Cap map size cleanly.
            if map.len() >= 64 {
                map.clear();
            }
            map.insert(notif_id, conv_id.to_string());
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
async fn send_linux_notify_send_fallback(
    title: &str,
    body: &str,
    urgency: NotifyUrgency,
) -> Result<(), String> {
    let level = match urgency {
        NotifyUrgency::Normal => "normal",
        NotifyUrgency::Urgent => "critical",
    };
    tokio::process::Command::new("notify-send")
        .args(["-a", "LM Code", "-u", level, title, body])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summarizes_markdown_reply_into_clean_single_line() {
        let reply = "## Summary\n\n- **Done**: Checked `dynavec` PRs.\n```sh\ngit status\n```\nAll 2 PRs are merged.";
        let summary = summarize_reply_for_notification(reply, 120);
        assert!(!summary.contains("```"));
        assert!(!summary.contains("**"));
        assert!(summary.contains("Checked dynavec PRs."));
        assert!(summary.contains("All 2 PRs are merged."));
    }

    #[test]
    fn truncates_long_reply_on_char_boundary() {
        let long = "Checking project files ".repeat(20);
        let summary = summarize_reply_for_notification(&long, 40);
        assert!(summary.chars().count() <= 40);
        assert!(summary.ends_with('…'));
    }
}
