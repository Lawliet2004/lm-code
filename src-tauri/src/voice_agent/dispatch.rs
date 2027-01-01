//! Headless background agent dispatch, smart workspace routing,
//! per-conversation FIFO follow-up queueing (plus optional interrupt-and-steer),
//! approval-needed alerts, and completion notifications.

use super::{
    notify::{send_notification, summarize_reply_for_notification, NotifyUrgency},
    shortcuts::VoiceAction,
    VoiceAgentConfig,
};
use crate::{
    provider_hub::{
        config as hub_config,
        process::expand_tilde,
        types::{ConversationProviderOverride, ProviderDriverKind},
    },
    workspace_ui::Project,
    AppState,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Emitter, Manager};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ResolvedWorkspace {
    RegisteredProject { project_id: String, path: String },
    ExplicitPath(String),
    None,
}

/// Normalize a name for fuzzy folder/project matching (e.g. `"lm-code"`, `"LM Code"`, `"lm_code"`).
fn normalize_name(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn transcript_mentions_name(normalized_transcript: &str, name: &str) -> bool {
    let needle = normalize_name(name);
    if needle.len() < 3 {
        return false;
    }
    let haystack = format!(" {normalized_transcript} ");
    let spaced = format!(" {needle} ");
    if haystack.contains(&spaced) {
        return true;
    }
    // Also match collapsed form for spoken compound names like "lmcode" vs "lm-code".
    let compact_needle = needle.replace(' ', "");
    if compact_needle.len() >= 4 {
        let compact_haystack = format!(" {} ", normalized_transcript.replace(' ', ""));
        if compact_haystack.contains(&compact_needle) {
            return true;
        }
    }
    false
}

/// Resolve the target workspace for a new Voice Agent task.
/// - When `smart_routing` is enabled, checks registered LM Code projects and
///   direct child folders of `default_workspace` for an unambiguous name match.
/// - Otherwise binds cleanly to `default_workspace` (or None to let LM Code's
///   normal workspace resolution apply).
pub fn resolve_workspace_for_prompt(
    transcript: &str,
    default_workspace: &str,
    smart_routing: bool,
    registered_projects: &[Project],
) -> ResolvedWorkspace {
    let normalized_prompt = normalize_name(transcript);
    let expanded_default = {
        let trimmed = default_workspace.trim();
        if trimmed.is_empty() {
            None
        } else {
            let p = expand_tilde(trimmed);
            p.is_dir().then(|| p.to_string_lossy().into_owned())
        }
    };

    if smart_routing && !normalized_prompt.is_empty() {
        // 1. Check registered LM Code projects (prefer longest name match to avoid ambiguity).
        let mut matched_projects: Vec<&Project> = registered_projects
            .iter()
            .filter(|p| {
                Path::new(&p.path).is_dir()
                    && (transcript_mentions_name(&normalized_prompt, &p.name)
                        || Path::new(&p.path)
                            .file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|dir_name| {
                                transcript_mentions_name(&normalized_prompt, dir_name)
                            }))
            })
            .collect();
        matched_projects.sort_by_key(|a| std::cmp::Reverse(a.name.len()));
        if matched_projects.len() == 1 {
            let proj = matched_projects[0];
            return ResolvedWorkspace::RegisteredProject {
                project_id: proj.id.clone(),
                path: proj.path.clone(),
            };
        }

        // 2. Check direct subdirectories of `default_workspace` (e.g. `~/Desktop/Projects/dynavec`).
        if let Some(ref root_str) = expanded_default {
            if let Ok(entries) = std::fs::read_dir(root_str) {
                let mut child_matches: Vec<(String, PathBuf)> = entries
                    .flatten()
                    .filter_map(|entry| {
                        let path = entry.path();
                        if !path.is_dir() {
                            return None;
                        }
                        let name = entry.file_name().to_string_lossy().into_owned();
                        if name.starts_with('.') {
                            return None;
                        }
                        if transcript_mentions_name(&normalized_prompt, &name) {
                            Some((name, path))
                        } else {
                            None
                        }
                    })
                    .collect();
                child_matches.sort_by_key(|a| std::cmp::Reverse(a.0.len()));
                if child_matches.len() == 1 {
                    let (_, matched_path) = &child_matches[0];
                    // If this child is also a registered project, prefer filing under it.
                    if let Some(proj) = registered_projects
                        .iter()
                        .find(|p| Path::new(&p.path) == matched_path.as_path())
                    {
                        return ResolvedWorkspace::RegisteredProject {
                            project_id: proj.id.clone(),
                            path: proj.path.clone(),
                        };
                    }
                    return ResolvedWorkspace::ExplicitPath(
                        matched_path.to_string_lossy().into_owned(),
                    );
                }
            }
        }
    }

    if let Some(root) = expanded_default {
        if let Some(proj) = registered_projects
            .iter()
            .find(|p| Path::new(&p.path) == Path::new(&root))
        {
            return ResolvedWorkspace::RegisteredProject {
                project_id: proj.id.clone(),
                path: proj.path.clone(),
            };
        }
        return ResolvedWorkspace::ExplicitPath(root);
    }

    ResolvedWorkspace::None
}

/// Build a concise conversation title from the first ~56 characters of a voice prompt.
pub fn derive_conversation_title(transcript: &str) -> String {
    let single_line = transcript.split_whitespace().collect::<Vec<_>>().join(" ");
    if single_line.is_empty() {
        return "Voice task".into();
    }
    let max_chars = 56;
    if single_line.chars().count() <= max_chars {
        return single_line;
    }
    let cut: String = single_line.chars().take(max_chars).collect();
    if let Some(idx) = cut.rfind(' ') {
        if idx >= 18 {
            return format!("{}…", cut[..idx].trim_end());
        }
    }
    format!("{}…", cut.trim_end())
}

#[derive(Default)]
pub struct FollowUpQueues {
    queues: Mutex<HashMap<String, VecDeque<QueuedFollowUp>>>,
    draining: Mutex<HashSet<String>>,
}

#[derive(Clone, Debug)]
struct QueuedFollowUp {
    transcript: String,
    desktop_notifications: bool,
}

impl FollowUpQueues {
    pub fn total_queued(&self) -> usize {
        self.queues
            .lock()
            .map(|map| map.values().map(VecDeque::len).sum())
            .unwrap_or(0)
    }

    fn push(&self, conversation_id: &str, item: QueuedFollowUp) -> usize {
        const MAX_PER_CONVERSATION: usize = 16;
        const MAX_TOTAL_QUEUED: usize = 64;
        let mut map = self.queues.lock().unwrap_or_else(|e| e.into_inner());
        let total: usize = map.values().map(VecDeque::len).sum();
        if total >= MAX_TOTAL_QUEUED {
            // Drop the oldest queued item across any non-empty queue so total memory stays bounded.
            if let Some(oldest_key) = map
                .iter()
                .find(|(_, q)| !q.is_empty())
                .map(|(k, _)| k.clone())
            {
                if let Some(q) = map.get_mut(&oldest_key) {
                    q.pop_front();
                    if q.is_empty() {
                        map.remove(&oldest_key);
                    }
                }
            }
        }
        let q = map.entry(conversation_id.to_string()).or_default();
        while q.len() >= MAX_PER_CONVERSATION {
            q.pop_front();
        }
        q.push_back(item);
        q.len()
    }

    pub fn clear(&self, conversation_id: &str) {
        if let Ok(mut map) = self.queues.lock() {
            map.remove(conversation_id);
        }
        if let Ok(mut set) = self.draining.lock() {
            set.remove(conversation_id);
        }
    }

    fn pop(&self, conversation_id: &str) -> Option<QueuedFollowUp> {
        let mut map = self.queues.lock().unwrap_or_else(|e| e.into_inner());
        let item = map.get_mut(conversation_id)?.pop_front();
        if map.get(conversation_id).is_some_and(VecDeque::is_empty) {
            map.remove(conversation_id);
        }
        item
    }

    fn try_begin_drain(&self, conversation_id: &str) -> bool {
        let mut set = self.draining.lock().unwrap_or_else(|e| e.into_inner());
        set.insert(conversation_id.to_string())
    }

    fn end_drain(&self, conversation_id: &str) {
        let mut set = self.draining.lock().unwrap_or_else(|e| e.into_inner());
        set.remove(conversation_id);
    }
}

pub struct DispatchAccepted {
    pub conversation_id: String,
    pub title: String,
    pub queued: bool,
    pub fallback_new: bool,
}

/// Entry point called once ChatGPT dictation produces a final transcript.
/// Creates or selects the target conversation, queues if busy, and spawns
/// the headless background agent turn.
pub fn dispatch_transcript(
    app: AppHandle,
    queues: Arc<FollowUpQueues>,
    action: VoiceAction,
    transcript: String,
    config: VoiceAgentConfig,
) -> Result<DispatchAccepted, String> {
    let state = app.state::<AppState>();

    // Determine whether we are continuing the previous voice conversation or starting new.
    let (conversation_id, title, fallback_new) = match action {
        VoiceAction::FollowUp => {
            let existing = config.last_voice_conversation_id.as_deref().and_then(|id| {
                let store = state.database().ok()?;
                if !store.conversation_exists(id).ok()? {
                    return None;
                }
                let conv_title = store
                    .list_conversations()
                    .ok()
                    .and_then(|list| list.into_iter().find(|c| c.id == id).map(|c| c.title))
                    .unwrap_or_else(|| "Previous voice task".into());
                Some((id.to_string(), conv_title))
            });
            if let Some((id, conv_title)) = existing {
                (id, conv_title, false)
            } else {
                let (id, title) = create_voice_conversation(&state, &transcript, &config)?;
                (id, title, true)
            }
        }
        VoiceAction::NewTask => {
            let (id, title) = create_voice_conversation(&state, &transcript, &config)?;
            (id, title, false)
        }
    };

    // Persist last_voice_conversation_id so subsequent Alt+Super follow-ups target it.
    if let Ok(store) = state.database() {
        if let Ok(mut saved) = super::load_config(&store) {
            saved.last_voice_conversation_id = Some(conversation_id.clone());
            let _ = super::save_config_only(&store, &saved);
        }
    }

    let _ = app.emit(
        "lmcode://voice-agent-updated",
        json!({
            "conversationId": conversation_id,
            "title": title,
            "status": "started",
        }),
    );

    // Check if the target conversation is currently executing another turn.
    let is_busy = state
        .session_runs
        .is_active(&conversation_id)
        .unwrap_or(false);
    if is_busy {
        if config.busy_followup_behavior == "interrupt" {
            if let Ok(Some(signals)) = state.session_runs.target(Some(&conversation_id)) {
                let _ = signals.request_cancel();
            }
        }
        queues.push(
            &conversation_id,
            QueuedFollowUp {
                transcript,
                desktop_notifications: config.desktop_notifications,
            },
        );
        spawn_queue_drainer(app.clone(), queues, conversation_id.clone(), title.clone());
        return Ok(DispatchAccepted {
            conversation_id,
            title,
            queued: true,
            fallback_new,
        });
    }

    let app_for_turn = app.clone();
    let queues_for_turn = queues.clone();
    let conv_for_turn = conversation_id.clone();
    let title_for_turn = title.clone();
    let notify = config.desktop_notifications;
    tauri::async_runtime::spawn(async move {
        execute_headless_turn(
            &app_for_turn,
            &conv_for_turn,
            &title_for_turn,
            transcript,
            notify,
        )
        .await;
        // Drain any follow-ups that arrived while this turn ran.
        spawn_queue_drainer(app_for_turn, queues_for_turn, conv_for_turn, title_for_turn);
    });

    Ok(DispatchAccepted {
        conversation_id,
        title,
        queued: false,
        fallback_new,
    })
}

/// The approval choices of connected agents, for threads on an API model.
fn access_mode(chosen: &str) -> crate::permissions::AccessMode {
    use crate::permissions::AccessMode;
    match chosen {
        "auto" | "auto-edit" => AccessMode::AutoApprove,
        "turbo" | "full-auto" | "full-access" => AccessMode::FullAccess,
        _ => AccessMode::Ask,
    }
}

fn create_voice_conversation(
    state: &AppState,
    transcript: &str,
    config: &VoiceAgentConfig,
) -> Result<(String, String), String> {
    let store = state.database()?;
    let hub = hub_config::load_config(&store, Some(&state.vault))?;
    let projects = crate::workspace_ui::registered_projects(&store)?;

    let instance_id = {
        let configured = config.target_instance_id.trim();
        if !configured.is_empty() {
            if configured != ProviderDriverKind::Native.id() && hub.instance(configured).is_none() {
                return Err("The selected voice agent is unavailable. Choose a new target in Voice Agent settings.".into());
            }
            configured.to_string()
        } else if !hub.default_instance_id.trim().is_empty() {
            hub.default_instance_id.trim().to_string()
        } else {
            ProviderDriverKind::Native.id().to_string()
        }
    };

    let resolved_ws = resolve_workspace_for_prompt(
        transcript,
        &config.default_workspace,
        config.smart_project_routing,
        &projects,
    );

    // Fail fast with a clear message if the target account is disabled for the matched project.
    if let ResolvedWorkspace::RegisteredProject { ref project_id, .. } = resolved_ws {
        if instance_id != ProviderDriverKind::Native.id()
            && !hub.is_instance_enabled_for_project(&instance_id, Some(project_id.as_str()))
        {
            return Err(format!(
                "Agent `{instance_id}` is disabled for that project. Enable it in Settings → Connected agents."
            ));
        }
    }

    let conv = store.create_conversation()?;
    let title = derive_conversation_title(transcript);
    let _ = store.rename_conversation(&conv.id, &title);

    if instance_id == ProviderDriverKind::Native.id() {
        let mut tools = store.new_thread_tools(!matches!(resolved_ws, ResolvedWorkspace::None))?;
        tools.access_mode = access_mode(config.target_approval_mode.trim());
        store.save_conversation_tools(&conv.id, &tools)?;
    }
    match resolved_ws {
        ResolvedWorkspace::RegisteredProject { project_id, .. } => {
            let _ = crate::workspace_ui::bind_background_task_workspace(
                &store,
                &conv.id,
                Some(&project_id),
                None,
            );
        }
        ResolvedWorkspace::ExplicitPath(path) => {
            let _ = crate::workspace_ui::bind_background_task_workspace(
                &store,
                &conv.id,
                None,
                Some(&path),
            );
        }
        ResolvedWorkspace::None => {}
    }

    let model = {
        let m = config.target_model.trim();
        (!m.is_empty()).then(|| m.to_string())
    };
    let reasoning_effort = {
        let e = config.target_reasoning_effort.trim();
        (!e.is_empty()).then(|| e.to_string())
    };
    let approval_mode = {
        let a = config.target_approval_mode.trim();
        (!a.is_empty()).then(|| a.to_string())
    };

    hub_config::set_conversation_override(
        &store,
        &conv.id,
        Some(ConversationProviderOverride {
            instance_id,
            model,
            reasoning_effort,
            approval_mode,
        }),
    )?;

    Ok((conv.id, title))
}

fn spawn_queue_drainer(
    app: AppHandle,
    queues: Arc<FollowUpQueues>,
    conversation_id: String,
    title: String,
) {
    if !queues.try_begin_drain(&conversation_id) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            // Wait until no active run holds this conversation.
            let state = app.state::<AppState>();
            let wait_started = tokio::time::Instant::now();
            while state
                .session_runs
                .is_active(&conversation_id)
                .unwrap_or(false)
            {
                if wait_started.elapsed() > Duration::from_secs(1800) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(250)).await;
            }

            let Some(next) = queues.pop(&conversation_id) else {
                break;
            };
            super::refresh_queued_count(&app);
            execute_headless_turn(
                &app,
                &conversation_id,
                &title,
                next.transcript,
                next.desktop_notifications,
            )
            .await;
        }
        queues.end_drain(&conversation_id);
        super::refresh_queued_count(&app);
    });
}

async fn execute_headless_turn(
    app: &AppHandle,
    conversation_id: &str,
    title: &str,
    content: String,
    desktop_notifications: bool,
) {
    let state = app.state::<AppState>();
    let seen_approvals = Arc::new(Mutex::new(HashSet::<String>::new()));

    // Retry briefly if an exclusive operation (like saving settings) momentarily holds the gate.
    let mut attempt = 0;
    let outcome = loop {
        let app_cb = app.clone();
        let conv_cb = conversation_id.to_string();
        let title_cb = title.to_string();
        let seen_cb = seen_approvals.clone();
        let notify_enabled = desktop_notifications;

        let channel: Channel<tauri::ipc::InvokeResponseBody> = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    if notify_enabled {
                        if let Some(approval) = val.get("approval").filter(|v| v.is_object()) {
                            let closed = approval
                                .get("closed")
                                .and_then(Value::as_bool)
                                .unwrap_or(false);
                            if !closed {
                                if let Some(id) = approval.get("id").and_then(Value::as_str) {
                                    let is_new = seen_cb
                                        .lock()
                                        .map(|mut s| s.insert(id.to_string()))
                                        .unwrap_or(false);
                                    if is_new {
                                        let tool_name = approval
                                            .get("name")
                                            .and_then(Value::as_str)
                                            .unwrap_or("Tool action");
                                        send_notification(
                                            &app_cb,
                                            format!("Action needed · {title_cb}"),
                                            format!("{tool_name} is waiting for your approval. Click to open."),
                                            Some(conv_cb.clone()),
                                            NotifyUrgency::Urgent,
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Ok(())
        });

        let result = crate::chat::send_registered_turn(
            &state,
            None,
            conversation_id.to_string(),
            content.clone(),
            None,
            None,
            Some(false),
            None,
            channel,
            None,
            None,
            None,
        )
        .await;

        match result {
            Err(ref msg) if attempt < 6 && msg.contains("Another operation is in progress") => {
                attempt += 1;
                tokio::time::sleep(Duration::from_millis(500)).await;
                continue;
            }
            other => break other,
        }
    };

    match outcome {
        Ok(()) => {
            let reply_summary = state
                .database()
                .ok()
                .and_then(|store| store.messages(conversation_id).ok())
                .and_then(|msgs| {
                    msgs.into_iter()
                        .rev()
                        .find(|m| m.role == "assistant")
                        .map(|m| summarize_reply_for_notification(&m.content, 140))
                })
                .unwrap_or_else(|| "Task completed.".into());

            let _ = app.emit(
                "lmcode://voice-agent-updated",
                json!({
                    "conversationId": conversation_id,
                    "title": title,
                    "status": "completed",
                    "summary": reply_summary,
                }),
            );

            if desktop_notifications {
                send_notification(
                    app,
                    format!("Task completed · {title}"),
                    reply_summary,
                    Some(conversation_id.to_string()),
                    NotifyUrgency::Normal,
                );
            }
        }
        Err(err) => {
            let cancelled = err.to_ascii_lowercase().contains("cancelled");
            let _ = app.emit(
                "lmcode://voice-agent-updated",
                json!({
                    "conversationId": conversation_id,
                    "title": title,
                    "status": if cancelled { "cancelled" } else { "error" },
                    "error": err,
                }),
            );

            if desktop_notifications && !cancelled {
                send_notification(
                    app,
                    format!("Task failed · {title}"),
                    summarize_reply_for_notification(&err, 140),
                    Some(conversation_id.to_string()),
                    NotifyUrgency::Normal,
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smart_routing_matches_registered_project_and_child_folders() {
        let root = tempfile::tempdir().unwrap();
        let lm_dir = root.path().join("lm-code");
        let dynavec_dir = root.path().join("dynavec");
        std::fs::create_dir(&lm_dir).unwrap();
        std::fs::create_dir(&dynavec_dir).unwrap();

        let projects = vec![Project {
            id: "p-lm".into(),
            name: "lm-code".into(),
            path: lm_dir.to_string_lossy().into_owned(),
        }];

        // Matches registered project ("LM Code" spoken with space)
        let r1 = resolve_workspace_for_prompt(
            "Check if my PRs in LM Code are merged",
            root.path().to_str().unwrap(),
            true,
            &projects,
        );
        assert_eq!(
            r1,
            ResolvedWorkspace::RegisteredProject {
                project_id: "p-lm".into(),
                path: lm_dir.to_string_lossy().into_owned(),
            }
        );

        // Matches unregistered child folder under default workspace root
        let r2 = resolve_workspace_for_prompt(
            "Check if the dynavec backend build is green",
            root.path().to_str().unwrap(),
            true,
            &projects,
        );
        assert_eq!(
            r2,
            ResolvedWorkspace::ExplicitPath(dynavec_dir.to_string_lossy().into_owned())
        );

        // General task falls back to default root
        let r3 = resolve_workspace_for_prompt(
            "Create a budget spreadsheet on Desktop",
            root.path().to_str().unwrap(),
            true,
            &projects,
        );
        assert_eq!(
            r3,
            ResolvedWorkspace::ExplicitPath(root.path().to_string_lossy().into_owned())
        );

        // Disabled smart routing always uses default root
        let r4 = resolve_workspace_for_prompt(
            "Check my PRs in LM Code",
            root.path().to_str().unwrap(),
            false,
            &projects,
        );
        assert_eq!(
            r4,
            ResolvedWorkspace::ExplicitPath(root.path().to_string_lossy().into_owned())
        );
    }

    #[test]
    fn derives_clean_short_titles_from_voice_prompts() {
        assert_eq!(
            derive_conversation_title("  Check my Dynavec PRs  "),
            "Check my Dynavec PRs"
        );
        let long = "Create a new folder on my desktop and generate a complete quarterly revenue spreadsheet";
        let title = derive_conversation_title(long);
        assert!(title.chars().count() <= 57);
        assert!(title.ends_with('…'));
    }
}
