/// What this crate says about its own problems also goes to the log file.
/// It is declared before the modules, so all of them use it.
macro_rules! eprintln {
    ($($text:tt)*) => { $crate::log::error(&format!($($text)*)) };
}

mod log;
pub mod agent_run;
pub mod approval;
pub mod artifacts;
mod attachments;
mod authoring;
mod automation;
pub mod capabilities;
mod change_text;
mod chat;
mod check_tools;
mod claude_adapter;
mod clipboard_image;
mod command_line;
mod commands;
pub mod compaction;
mod connectors;
mod context;
pub mod continuation;
mod conversation_title;
pub mod delegation;
mod development_tools;
mod dev_servers;
mod environment;
mod devices;
mod diagnostics;
mod document_index;
mod retrieval;
mod drop_intake;
mod edit_match;
mod editor;
mod enterprise;
pub mod error;
mod execution;
mod export;
mod external_editors;
pub mod external_harnesses;
mod file_preview;
mod findings;
mod formatter;
mod git_tools;
pub mod harness;
mod history;
mod hooks;
mod html_preview;
mod http_client;
mod inference;
mod inference_retry;
mod browser_pick;
mod browser_profiles;
mod browser_recording;
mod inspector_browser;
mod instructions;
pub mod knowledge;
mod knowledge_store;
mod live_voice;
pub mod local_mcp_config;
pub mod local_mcp_process;
pub mod local_only;
mod maintenance;
mod mcp_http;
mod mcp_input;
mod mcp_protocol;
mod media;
mod next_prompt;
pub mod memory;
mod oauth;
mod package_install;
mod permission_rules;
mod power;
mod permissions;
pub mod plans;
mod prompt_links;
mod plugin_bundles;
mod plugins;
mod presentation;
mod presentation_store;
mod presets;
#[cfg(target_os = "linux")]
mod process_guardian;
mod process_tools;
mod prompt;
mod provider_capabilities;
pub mod provider_hub;
mod providers;
mod research_tasks;
mod remote_mcp_config;
mod responses_adapter;
pub mod sandbox;
pub mod session_runs;
mod scheduler;
mod sharing;
mod small_http;
mod secret_refs;
mod security;
pub mod session_tools;
pub mod sessions;
pub mod skills;
pub mod snapshots;
mod source_inventory;
mod sse;
mod store;
mod storage;
mod transcript;
pub mod subagents;
pub mod subscription_auth;
pub mod system_tools;
mod task_goal;
pub mod tasks;
pub mod taste;
mod telemetry;
mod terminal_ui;
#[cfg(test)]
mod test_support;
mod tool_calls;
#[cfg(test)]
mod tool_contract_regressions;
mod tool_discovery;
mod tool_envelope;
pub mod tool_spec;
mod tool_validation;
pub mod tray;
pub mod turn_items;
mod read_aloud;
mod screen_capture;
mod tunnels;
pub mod turn_trees;
pub mod private_values;
pub mod repositories;
pub mod thread_file;
mod thread_windows;
mod updates;
mod vault;
mod verification_observer;
mod verification_progress;
mod verification_tools;
pub mod voice_agent;
mod workspace;
mod workspace_preview;
mod workspace_ui;
mod worktrees;
mod written_text;

use std::sync::Mutex;
use tauri::Manager;

/// The gate between model turns and exclusive operations.
///
/// A model turn holds a **shared** lease, so several conversations can run at
/// once. An exclusive operation — a provider edit, a credential change, a
/// model install — takes the **exclusive** lease, so it cannot run while a
/// turn is in flight, and a turn cannot start while one is.
///
/// The exclusive API is unchanged (`try_lock`), so every existing caller keeps
/// its behaviour and its message. What changes is that a turn no longer takes
/// the exclusive lease: it used to, which serialised the whole application
/// behind a single model operation.
pub struct OperationGate(tokio::sync::RwLock<()>);

/// The error an exclusive or shared lease reports when the gate is busy.
pub type TryLockError = tokio::sync::TryLockError;

impl OperationGate {
    /// Take the exclusive lease, or report that a turn or another exclusive
    /// operation is in progress.
    pub fn try_lock(&self) -> Result<tokio::sync::RwLockWriteGuard<'_, ()>, TryLockError> {
        self.0.try_write()
    }
    /// Take the exclusive lease, waiting for it.
    pub async fn lock(&self) -> tokio::sync::RwLockWriteGuard<'_, ()> {
        self.0.write().await
    }
    /// Take the shared lease a model turn holds for its duration.
    ///
    /// It fails fast while an exclusive operation holds the gate, so a turn
    /// never queues behind one.
    pub fn try_shared(&self) -> Result<tokio::sync::RwLockReadGuard<'_, ()>, TryLockError> {
        self.0.try_read()
    }
}

impl Default for OperationGate {
    fn default() -> Self {
        Self(tokio::sync::RwLock::new(()))
    }
}

/// One model turn at a time per conversation.
///
/// Different conversations run in parallel; the same conversation does not.
/// The per-conversation entry is removed when the turn ends, so the map does
/// not grow with the number of conversations ever used.
pub struct TurnLocks {
    locks:
        std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>,
}

impl Default for TurnLocks {
    fn default() -> Self {
        Self {
            locks: std::sync::Mutex::new(std::collections::HashMap::new()),
        }
    }
}

/// The held turn lock, released when the guard is dropped.
pub struct TurnGuard<'a> {
    locks: &'a TurnLocks,
    conversation_id: String,
    guard: Option<tokio::sync::OwnedMutexGuard<()>>,
}

impl Drop for TurnGuard<'_> {
    fn drop(&mut self) {
        self.guard.take();
        if let Ok(mut locks) = self.locks.locks.lock() {
            if let Some(lock) = locks.get(&self.conversation_id) {
                // Only the map still holds the lock: no other turn is waiting
                // for it, so the entry can go.
                if std::sync::Arc::strong_count(lock) == 1 {
                    locks.remove(&self.conversation_id);
                }
            }
        }
    }
}

impl TurnLocks {
    /// Take the turn lock for one conversation.
    pub fn acquire(&self, conversation_id: &str) -> Result<TurnGuard<'_>, String> {
        let lock = {
            let mut locks = self
                .locks
                .lock()
                .map_err(|_| "Turn state is unavailable.".to_string())?;
            locks
                .entry(conversation_id.to_string())
                .or_insert_with(|| std::sync::Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        };
        let guard = lock.try_lock_owned().map_err(|_| {
            "Another model operation is in progress in this conversation.".to_string()
        })?;
        Ok(TurnGuard {
            locks: self,
            conversation_id: conversation_id.to_string(),
            guard: Some(guard),
        })
    }
}

pub struct AppState {
    retrieval: retrieval::service::Service,
    automation: std::sync::Arc<automation::Manager>,
    pub vault: std::sync::Arc<vault::Vault>,
    skills: tokio::sync::Mutex<skills::Skills>,
    approvals: approval::Approvals,
    pub ask_user: approval::ChoiceApprovals,
    /// Typed MCP input (form elicitation / MRTR) registry shared by every
    /// connector session; resolved only by the dedicated UI command.
    pub mcp_inputs: std::sync::Arc<mcp_input::Registry>,
    store: Mutex<store::Store>,
    /// The gate between model turns and exclusive operations.
    operation: OperationGate,
    /// One model turn at a time per conversation.
    turns: TurnLocks,
    cancel: tokio::sync::watch::Sender<bool>,
    pub run_control: std::sync::Mutex<agent_run::RunControl>,
    pub session_runs: session_runs::Registry,
    connectors: tokio::sync::Mutex<connectors::McpHub>,
    oauth_operation: tokio::sync::Mutex<()>,
    oauth_cancel: tokio::sync::watch::Sender<bool>,
    pub subagents: std::sync::Arc<subagents::SubagentRegistry>,
    pub terminals: tokio::sync::Mutex<sandbox::TerminalRegistry>,
    pub processes: process_tools::ProcessRegistry,
    pub previews: workspace_preview::Manager,
    pub verification_observers: verification_observer::Registry,
    /// Interactive PTY shells for the inspector terminal panel.
    pub pty_sessions: terminal_ui::PtyRegistry,
    /// Shared turn budgets by run id. Nested tool dispatch (programmatic
    /// plans, child calls) charges the same counters the parent loop uses,
    /// before running the tool.
    pub turn_budgets: Mutex<
        std::collections::HashMap<String, std::sync::Arc<std::sync::Mutex<continuation::Budgets>>>,
    >,
    /// Non-retryable call signatures by run id. A failed/uncertain/denied
    /// call blocks the same signature for the rest of the turn — including
    /// replays hidden inside later programmatic plans.
    pub turn_blocked: Mutex<
        std::collections::HashMap<
            String,
            std::sync::Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
        >,
    >,
    pub provider_auth: std::sync::Arc<provider_hub::auth::ProviderAuthManager>,
    pub tray_ready: std::sync::atomic::AtomicBool,
    pub quitting: std::sync::atomic::AtomicBool,
    pub db_path: std::path::PathBuf,
    pub data_dir: std::path::PathBuf,
}
impl AppState {
    fn database(&self) -> Result<std::sync::MutexGuard<'_, store::Store>, String> {
        self.store
            .lock()
            .map_err(|_| "Database lock is unavailable. Restart the application.".into())
    }
    pub fn cancel_requested(&self) -> bool {
        *self.cancel_signal().borrow()
    }
    pub fn cancel_signal(&self) -> tokio::sync::watch::Sender<bool> {
        session_runs::cancellation(&self.cancel)
    }
    pub fn with_run_control<T>(
        &self,
        f: impl FnOnce(&mut agent_run::RunControl) -> T,
    ) -> Result<T, String> {
        session_runs::with_control(&self.run_control, f)
    }
}

/// Where a panic is recorded, on every supported platform.
fn crash_log_path() -> Option<std::path::PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var_os("LOCALAPPDATA")?;
        return Some(
            std::path::PathBuf::from(base)
                .join("app.lmcode.desktop")
                .join("lm-code-panic.log"),
        );
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME")?;
        return Some(
            std::path::PathBuf::from(home)
                .join("Library")
                .join("Logs")
                .join("LM Code")
                .join("lm-code-panic.log"),
        );
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let base = std::env::var_os("XDG_STATE_HOME")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME")
                    .map(|home| std::path::PathBuf::from(home).join(".local").join("state"))
            })?;
        return Some(base.join("lmcode").join("lm-code-panic.log"));
    }
    #[allow(unreachable_code)]
    None
}

fn append_crash_log(message: &str) {
    if let Some(path) = crash_log_path() {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        // Keep the log bounded: a repeating panic or renderer crash must not fill the disk.
        let append_allowed = std::fs::metadata(&path)
            .map(|m| m.len() < 64 * 1024)
            .unwrap_or(false);
        if append_allowed {
            if let Ok(mut file) = std::fs::OpenOptions::new().append(true).open(&path) {
                use std::io::Write as _;
                let _ = file.write_all(format!("---\n{message}").as_bytes());
            } else {
                let _ = std::fs::write(&path, message);
            }
        } else {
            let _ = std::fs::write(&path, message);
        }
    }
}

#[cfg(any(target_os = "linux", test))]
#[derive(Default)]
struct WebProcessRecovery {
    recent: Vec<std::time::Instant>,
}

#[cfg(any(target_os = "linux", test))]
impl WebProcessRecovery {
    const MAX_AUTO_RELOADS: usize = 3;
    const WINDOW: std::time::Duration = std::time::Duration::from_secs(60);

    fn record_termination(
        &mut self,
        now: std::time::Instant,
        is_api_termination: bool,
    ) -> Option<std::time::Duration> {
        if is_api_termination {
            return None;
        }
        self.recent
            .retain(|timestamp| now.saturating_duration_since(*timestamp) <= Self::WINDOW);
        if self.recent.len() >= Self::MAX_AUTO_RELOADS {
            return None;
        }
        self.recent.push(now);
        let delay_ms = match self.recent.len() {
            1 => 250,
            2 => 1000,
            _ => 3000,
        };
        Some(std::time::Duration::from_millis(delay_ms))
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn install_web_process_recovery(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use webkit2gtk::glib::object::ObjectExt;
    use webkit2gtk::{glib, HardwareAccelerationPolicy, SettingsExt, WebProcessTerminationReason, WebViewExt};

    let app_handle = window.app_handle().clone();
    window.with_webview(move |webview| {
        let view = webview.inner();
        let recovery = std::cell::RefCell::new(WebProcessRecovery::default());
        view.connect_web_process_terminated(move |view, reason| {
            if app_handle
                .state::<AppState>()
                .quitting
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                return;
            }
            let is_api_termination =
                matches!(reason, WebProcessTerminationReason::TerminatedByApi);
            let delay = recovery
                .borrow_mut()
                .record_termination(std::time::Instant::now(), is_api_termination);
            let message = match delay {
                Some(delay) => format!(
                    "[LM Code WebView] WebKitWebProcess terminated ({reason:?}); reloading in {}ms\nTime: {:?}\n",
                    delay.as_millis(),
                    std::time::SystemTime::now(),
                ),
                None if is_api_termination => format!(
                    "[LM Code WebView] WebKitWebProcess terminated by API ({reason:?}); skipping reload\nTime: {:?}\n",
                    std::time::SystemTime::now(),
                ),
                None => format!(
                    "[LM Code WebView] WebKitWebProcess terminated ({reason:?}); auto-reload paused after {} crashes in 60s\nTime: {:?}\n",
                    WebProcessRecovery::MAX_AUTO_RELOADS,
                    std::time::SystemTime::now(),
                ),
            };
            eprintln!("{message}");
            append_crash_log(&message);
            let Some(delay) = delay else {
                return;
            };
            let weak_view = view.downgrade();
            let app_handle = app_handle.clone();
            // Defer reload past WebKit's termination signal callback.
            glib::timeout_add_local_once(delay, move || {
                if app_handle
                    .state::<AppState>()
                    .quitting
                    .load(std::sync::atomic::Ordering::SeqCst)
                {
                    return;
                }
                if let Some(view) = weak_view.upgrade() {
                    // Recover from compositor failures without forcing software
                    // rendering for healthy sessions or overriding a GPU opt-in.
                    if std::env::var_os("WEBKIT_FORCE_DMABUF_RENDERER").is_none() {
                        if let Some(settings) = view.settings() {
                            settings.set_hardware_acceleration_policy(HardwareAccelerationPolicy::Never);
                        }
                    }
                    view.reload();
                }
            });
        });
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub use provider_hub::agent_tools::{bridge as agent_tools_bridge, FLAG as AGENT_TOOLS_FLAG};

pub fn run() {
    environment::adopt();
    std::panic::set_hook(Box::new(|info| {
        let message = format!(
            "[LM Code PANIC] {}\nLocation: {}\nThread: {:?}\nTime: {:?}\n",
            info,
            info.location()
                .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
                .unwrap_or_else(|| "unknown".into()),
            std::thread::current().name().unwrap_or("unnamed"),
            std::time::SystemTime::now(),
        );
        eprintln!("{message}");
        // The crash log must land somewhere a user can find it on every
        // platform. Windows uses `%LOCALAPPDATA%`, macOS uses the user's
        // Library logs directory, and Linux follows XDG_STATE_HOME. The
        // previous version only wrote on Windows, so two of the three
        // supported platforms produced no diagnostics at all.
        append_crash_log(&message);
    }));
    let app = tauri::Builder::default()
        .manage(html_preview::HtmlPreviewStore::default())
        .manage(inspector_browser::BrowserNavState::default())
        .register_uri_scheme_protocol(html_preview::SCHEME, |ctx, request| {
            ctx.app_handle()
                .state::<html_preview::HtmlPreviewStore>()
                .handle_request(request.method(), request.uri())
        })
        .manage(media::MediaStore::default())
        .register_asynchronous_uri_scheme_protocol(media::SCHEME, |ctx, request, responder| {
            // Pages in the preview browser never get project media.
            let label = ctx.webview_label();
            if label != "main" && thread_windows::conversation(label).is_none() {
                return responder.respond(media::refused());
            }
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(app.state::<media::MediaStore>().respond(&request));
            });
        })
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            if let Some(link) = prompt_links::among(args) {
                prompt_links::arrived(app, link);
            }
        }))
        .manage(prompt_links::Waiting::default())
        .on_window_event(|window, event| {
            if window.label() == voice_agent::pill::PILL_LABEL {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&[voice_agent::pill::PILL_LABEL])
                .with_filter(|label| thread_windows::conversation(label).is_none())
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Some(link) = prompt_links::among(std::env::args()) {
                prompt_links::arrived(app.handle(), link);
            }
            app.manage(live_voice::Calls::default());
            app.manage(browser_profiles::jars(app.handle().clone()));
            app.manage(voice_agent::VoiceAgentManager::default());
            #[cfg(target_os = "linux")]
            live_voice::enable_microphone(app)?;
            sessions::initialize_activity_events(app.handle().clone());
            let data = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data)?;
            security::make_private(&data);
            log::start(&data.join("logs"));
            log::info(&format!("LM Code {} started on {} {}", app.package_info().version, std::env::consts::OS, std::env::consts::ARCH));
            let store =
                store::Store::open(&data.join("lm-code.sqlite")).map_err(std::io::Error::other)?;
            let vault = std::sync::Arc::new(vault::Vault::new(data.join("credentials")));
            // Before anything can run: a managed device must never start open.
            enterprise::initialize(&data, &store, &vault);
            app.manage(AppState {
                retrieval: Default::default(),
                automation: std::sync::Arc::new(automation::Manager::default()),
                vault: vault.clone(),
                skills: tokio::sync::Mutex::new(skills::Skills::new(data.join("skills"))),
                approvals: approval::Approvals::default(),
                ask_user: approval::ChoiceApprovals::default(),
                mcp_inputs: std::sync::Arc::new(mcp_input::Registry::default()),
                store: Mutex::new(store),
                operation: OperationGate::default(),
                turns: TurnLocks::default(),
                cancel: tokio::sync::watch::channel(false).0,
                run_control: std::sync::Mutex::new(agent_run::RunControl::default()),
                session_runs: session_runs::Registry::default(),
                connectors: tokio::sync::Mutex::new(connectors::McpHub::new(vault)),
                oauth_operation: tokio::sync::Mutex::new(()),
                oauth_cancel: tokio::sync::watch::channel(false).0,
                subagents: subagents::global_registry(),
                terminals: tokio::sync::Mutex::new(sandbox::TerminalRegistry::new()),
                processes: process_tools::ProcessRegistry::default(),
                previews: workspace_preview::Manager::default(),
                verification_observers: verification_observer::Registry::default(),
                pty_sessions: std::sync::Mutex::new(std::collections::HashMap::new()),
                turn_budgets: Mutex::new(std::collections::HashMap::new()),
                turn_blocked: Mutex::new(std::collections::HashMap::new()),
                provider_auth: provider_hub::auth::ProviderAuthManager::new(),
                tray_ready: std::sync::atomic::AtomicBool::new(false),
                quitting: std::sync::atomic::AtomicBool::new(false),
                db_path: data.join("lm-code.sqlite"),
                data_dir: data.clone(),
            });
            app.state::<AppState>()
                .retrieval
                .attach(app.handle().clone());
            #[cfg(target_os = "linux")]
            if let Some(main) = app.get_webview_window("main") {
                install_web_process_recovery(&main)?;
            }
            match tray::setup_tray(app.handle()) {
                Ok(_) => {
                    app.state::<AppState>()
                        .tray_ready
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                }
                Err(error) => {
                    eprintln!("Could not initialize system tray: {error}");
                }
            }
            app.state::<voice_agent::VoiceAgentManager>()
                .initialize(app.handle());
            let mut interrupted = Vec::new();
            match app.state::<AppState>().database() {
                Ok(store) => {
                    interrupted = maintenance::interrupted(&store).unwrap_or_default();
                    // Crash recovery runs exactly once, here, on the authoritative
                    // connection. `Store::open` deliberately does not recover, so
                    // a second connection to the live database can never mark a
                    // running tool's audit row as interrupted.
                    if let Err(error) = store.recover_interrupted() {
                        eprintln!("Could not recover interrupted sessions: {error}");
                    }
                    if let Err(error) = research_tasks::recover_interrupted(&store) {
                        eprintln!("Could not recover interrupted research tasks: {error}");
                    }
                    if let Err(error) = store.connection.execute("DELETE FROM transcript_watch", []) {
                        eprintln!("Could not clear stale transcript subscriptions: {error}");
                    }
                    if let Err(error) = workspace_ui::repair_index(&store) {
                        eprintln!("Could not restore project associations: {error}");
                    }
                    if let Err(error) = workspace_ui::sweep_ephemeral_side_chats(&store) {
                        eprintln!("Could not sweep ephemeral side chats: {error}");
                    }
                }
                Err(error) => {
                    eprintln!("Could not open database for startup recovery: {error}");
                }
            }
            #[cfg(target_os = "linux")]
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = media::serve(handle).await {
                        eprintln!("Could not start media playback: {error}");
                    }
                });
            }
            scheduler::start(app.handle().clone())?;
            sharing::start(app.handle().clone());
            tunnels::start(&app.state::<AppState>());
            enterprise::sync::start(app.handle().clone());
            maintenance::start(app.handle().clone(), interrupted);
            updates::start(app.handle().clone());
            diagnostics::start();
            telemetry::start(app.handle());
            environment::refresh(data.clone());
            // Defer recursive filesystem sweeps (Chromium user-data directories
            // and unreferenced snapshot blobs) off the synchronous startup path
            // so the main window becomes interactive immediately.
            let bg_data = data.clone();
            let bg_db_path = data.join("lm-code.sqlite");
            tauri::async_runtime::spawn_blocking(move || {
                if let Ok(store) = store::Store::open_secondary(&bg_db_path) {
                    turn_trees::sweep(&store, &bg_data);
                    if let Ok(profiles) = browser_profiles::list(&store) {
                        browser_profiles::sweep(&profiles, &bg_data);
                    }
                    if let Err(error) = snapshots::retry_cleanup(&store) {
                        eprintln!("Could not clean snapshots: {error}");
                    }
                }
                if let Err(error) = automation::sweep_browser_sessions(&bg_data) {
                    eprintln!("Could not sweep stale browser sessions: {error}");
                }
            });
            Ok(())
        })
        .invoke_handler({
            let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                automation::get_automation_config,
                automation::save_automation_config,
                automation::automation_diagnostics,
                automation::reset_automation,
                automation::install_browser_engine,
                commands::bootstrap,
                clipboard_image::read_clipboard_image,
                drop_intake::read_dropped_paths,
                execution::get_execution_config,
                process_tools::get_owned_process,
                process_tools::stop_owned_process,
                artifacts::preview_execution_artifact,
                artifacts::save_artifact_copy,
                compaction::compact_conversation_cmd,
                compaction::compaction_status,
                permission_rules::list_permission_rules,
                permission_rules::save_permission_rules,
                permission_rules::try_permission_rules,
                storage::storage_usage,
                storage::runtime_diagnostics,
                storage::clear_search_cache,
                storage::save_snapshot_retention,
                storage::save_artifact_retention,
                storage::clean_snapshots,
                storage::retry_snapshot_cleanup,
                snapshots::list_snapshots,
                snapshots::get_staged_revert,
                snapshots::stage_revert,
                snapshots::discard_revert,
                snapshots::commit_revert,
                snapshots::capture_snapshot,
                plugins::list_plugins,
                plugins::save_plugin,
                plugins::remove_plugin,
                plugin_bundles::list_plugin_bundles,
                plugin_bundles::install_plugin_bundle,
                plugin_bundles::remove_plugin_bundle,
                execution::save_execution_config,
                execution::detect_interpreters,
                execution::test_interpreter,
                workspace_ui::open_workspace_path,
                external_editors::detect_editors,
                external_editors::open_in_editor,
                workspace::get_workspace,
                workspace::set_workspace,
                workspace_ui::set_task_workspace,
                skills::list_skills,
                skills::install_skill,
                skills::remove_skill,
                skills::set_skill_active,
                skills::read_skill_file,
                skills::skill_update_status,
                skills::skill_dependencies,
                commands::create_conversation,
                commands::fork_conversation,
                commands::rename_conversation,
                commands::delete_conversation,
                commands::delete_conversations,
                commands::usage_history,
                commands::get_messages,
                commands::transcript_page,
                transcript::recover_transcript,
                thread_file::read_thread_file,
                thread_file::save_thread_file,
                thread_file::open_thread_file,
                export::export_conversation,
                export::thread_reference,
                export::export_project,
                commands::get_conversation_tools,
                commands::save_conversation_tools,
                commands::get_remembered_tools,
                commands::save_remembered_tools,
                commands::save_provider,
                commands::list_providers,
                commands::delete_provider,
                commands::delete_provider_api_key,
                commands::test_provider,
                commands::test_provider_draft,
                commands::list_provider_models,
                commands::list_provider_models_draft,
                commands::probe_model_tools_draft,
                commands::preferred_model,
                commands::save_preferred_model,
                commands::save_conversation_model,
                commands::save_preferences,
                commands::test_provider_inference,
                commands::get_run,
                commands::get_conversation_run,
                commands::get_pending_turn,
                commands::discard_pending_turn,
                commands::list_active_runs,
                commands::get_run_events,
                capabilities::list_capabilities,
                capabilities::set_capability_enabled,
                presets::list_presets,
                presets::get_preset,
                presets::set_preset,
                sessions::get_session_events,
                sessions::search_sessions,
                sessions::find_in_conversation,
                sessions::bookmarked_messages,
                sessions::conversation_excerpts,
                plans::get_todos,
                plans::get_goal,
                plans::clear_todos,
                subagents::list_subagent_runs,
                subagents::inspect_subagent,
                subagents::interrupt_subagent,
                turn_trees::turn_tree_changes,
                turn_trees::turn_rewind_preview,
                turn_trees::turn_rewind_apply,
                repositories::thread_repositories,
                thread_windows::thread_windows,
                thread_windows::open_thread_window,
                thread_windows::close_thread_window,
                thread_windows::show_in_main_window,
                private_values::private_values,
                subagents::message_subagent,
                subagents::pending_subagent_approvals,
                memory::list_facts,
                memory::teach_fact_cmd,
                memory::forget_fact,
                workspace_ui::workspace_index,
                workspace_ui::project_branches,
                scheduler::scheduled_tasks,
                store::prompt_stash::stash_prompt,
                store::prompt_stash::list_stashed_prompts,
                store::prompt_stash::read_stashed_prompt,
                store::prompt_stash::delete_stashed_prompt,
                connectors::tasks::connector_task,
                workspace_ui::project_repositories,
                workspace_ui::save_project,
                workspace_ui::remove_project,
                workspace_ui::recover_project,
                workspace_ui::save_task_meta,
                workspace_ui::thread_moves::move_threads,
                workspace_ui::workspace_inspect,
                workspace_ui::workspace_search,
                workspace_ui::workspace_git,
                workspace_ui::workspace_git_action,
                workspace_ui::forge::connections::source_connections,
                workspace_ui::forge::publish::repository_publish,
                workspace_ui::forge::publish::repository_clone,
                workspace_ui::forge::publish::repository_clone_cancel,
                editor::editor_read,
                editor::editor_read_media,
                editor::editor_read_pdf_text,
                editor::editor_save,
                editor::editor_mutate,
                file_preview::editor_preview_file,
                media::media_open,
                media::media_preview,
                media::media_cancel,
                media::media_thumbnail,
                media::media_strip,
                media::media_frame,
                media::media_loudness,
                media::media_export,
                media::media_save_edit,
                media::media_library,
                media::media_lookup,
                html_preview::register_html_preview,
                html_preview::release_html_preview,
                terminal_ui::terminal_open,
                terminal_ui::terminal_attach,
                terminal_ui::terminal_ack,
                terminal_ui::terminal_input,
                terminal_ui::terminal_resize,
                terminal_ui::terminal_close,
                inspector_browser::browser_show,
                inspector_browser::browser_hide,
                inspector_browser::browser_close,
                inspector_browser::browser_navigate,
                inspector_browser::browser_reload,
                inspector_browser::browser_go_back,
                inspector_browser::browser_go_forward,
                inspector_browser::browser_url,
                inspector_browser::browser_hard_reload,
                inspector_browser::browser_open_devtools,
                inspector_browser::browser_find,
                inspector_browser::browser_set_zoom,
                dev_servers::dev_servers,
                sharing::sharing,
                sharing::sharing_outside,
                tunnels::tunnels,
                read_aloud::read_aloud,
                screen_capture::capture_screen,
                environment::environment_info,
                environment::environment_tools,
                environment::save_environment,
                inspector_browser::browser_set_scheme,
                browser_profiles::browser_profiles,
                browser_recording::browser_record,
                browser_pick::browser_pick,
                inspector_browser::browser_clear_shared,
                inspector_browser::browser_clear_cookies,
                inspector_browser::browser_clear_cache,
                inspector_browser::browser_open_window,
                inspector_browser::browser_screenshot,
                local_only::get_offline_mode,
                local_only::set_offline_mode,
                commands::get_artifact,
                chat::send_message,
                chat::generate_conversation_title,
                next_prompt::suggest_next_prompt,
                power::power_source,
                next_prompt::recent_prompts,
                presentation::get_presentation_mode,
                presentation::set_presentation_mode,
                presentation::get_presentations,
                presentation::save_visual_state,
                presentation::reject_presentation,
                knowledge::list_knowledge_artifacts,
                knowledge::save_knowledge_artifact,
                knowledge::delete_knowledge_artifact,
                knowledge::get_learning_progress,
                knowledge::save_learning_progress,
                knowledge::list_custom_templates,
                knowledge::save_custom_template,
                knowledge::delete_custom_template,
                retrieval::service::retrieval_status,
                retrieval::service::retrieval_model,
                retrieval::service::retrieval_index_action,
                retrieval::service::retrieval_search,
                retrieval::sharing::retrieval_sharing,
                retrieval::sharing::retrieval_configure,
                retrieval::recall::retrieval_recall_preview,
                retrieval::folders::retrieval_folders,
                retrieval::folders::retrieval_pick_folder,
                retrieval::folders::retrieval_folder_action,
                retrieval::folders::retrieval_disconnect_folder,
                retrieval::folders::retrieval_search_notes,
                retrieval::folders::retrieval_read_note,
                retrieval::folders::retrieval_open_note,
                retrieval::folders::retrieval_export_note,
                store::memory_records::memory_facts_page,
                store::memory_records::memory_update_fact,
                store::memory_records::memory_save_summary,
                store::memory_records::memory_summaries,
                store::memory_records::memory_update_summary,
                document_index::document_index_status,
                document_index::save_document_index,
                document_index::search_document_index,
                chat::preflight::context_preflight,
                chat::cancel_generation,
                provider_hub::steering::steer_generation,
                chat::pause_generation,
                chat::resume_generation,
                chat::restart_generation,
                approval::resolve_tool_approval,
                approval::resolve_ask_user,
                hooks::get_hooks,
                hooks::save_hooks,
                hooks::try_hook,
                provider_capabilities::probe_model_tools_command,
                change_text::draft_change_text,
                devices::device_list,
                devices::device_power,
                devices::device_picture,
                devices::device_do,
                telemetry::telemetry,
                telemetry::telemetry_test,
                diagnostics::about_app,
                diagnostics::diagnostics_failures,
                diagnostics::diagnostics_log,
                diagnostics::diagnostics_report,
                diagnostics::diagnostics_resources,
                diagnostics::diagnostics_stop,
                diagnostics::open_app_folder,
                diagnostics::save_diagnostic_report,
                maintenance::compact_database,
                maintenance::maintenance,
                maintenance::run_maintenance,
                security::check_vault,
                security::security_overview,
                updates::check_for_updates,
                updates::updates,
                voice_agent::notify::show_notification,
                worktrees::worktree_settings,
                worktrees::start_thread_worktree,
                worktrees::leave_thread_worktree,
                worktrees::join_thread_worktree,
                worktrees::thread_worktree,
                worktrees::worktree_overview,
                worktrees::worktree_details,
                worktrees::show_worktree,
                worktrees::remove_worktree,
                worktrees::clean_worktrees,
                git_tools::conversation_worktree,
                git_tools::enter_conversation_worktree,
                git_tools::exit_conversation_worktree,
                mcp_input::resolve_mcp_input,
                connectors::list_connectors,
                connectors::list_local_connectors,
                connectors::read_local_connector,
                connectors::save_local_connector,
                connectors::remove_local_connector,
                connectors::save_remote_connector,
                connectors::remove_remote_connector,
                connectors::resolve_connector_command,
                connectors::connect_connector,
                connectors::disconnect_connector,
                connectors::sign_in_connector,
                connectors::cancel_connector_sign_in,
                external_harnesses::get_external_harness_config,
                external_harnesses::save_external_harness_config,
                external_harnesses::detect_external_harnesses,
                external_harnesses::list_harness_models,
                external_harnesses::test_external_harness,
                external_harnesses::launch_harness_login,
                external_harnesses::get_conversation_harness,
                external_harnesses::set_conversation_harness,
                external_harnesses::thread_agents,
                external_harnesses::clear_harness_session,
                provider_hub::list_provider_drivers,
                provider_hub::get_provider_hub_snapshot,
                provider_hub::save_provider_hub_config,
                provider_hub::create_provider_instance,
                provider_hub::acp_registry::acp_registry_agents,
                provider_hub::acp_registry::acp_registry_install,
                provider_hub::acp_registry::acp_sign_in,
                provider_hub::acp_registry::acp_registry_cancel,
                provider_hub::upsert_provider_instance,
                provider_hub::remove_provider_instance,
                provider_hub::prepare_agent,
                provider_hub::list_agent_commands,
                provider_hub::set_project_provider_override,
                provider_hub::probe_provider_instance,
                provider_hub::antigravity_usage_limits,
                provider_hub::list_provider_instance_models,
                provider_hub::test_provider_instance,
                provider_hub::start_provider_auth,
                provider_hub::open_provider_auth_terminal,
                provider_hub::submit_provider_auth_input,
                provider_hub::cancel_provider_auth,
                provider_hub::get_provider_auth_state,
                provider_hub::logout_provider_instance,
                live_voice::live_voice_options,
                live_voice::live_voice_save,
                live_voice::live_voice_start,
                live_voice::live_voice_audio,
                live_voice::live_voice_control,
                live_voice::live_voice_text,
                live_voice::live_voice_stop,
                voice_agent::voice_agent_get_config,
                voice_agent::voice_agent_save_config,
                voice_agent::voice_agent_get_state,
                voice_agent::voice_agent_auth_status,
                voice_agent::voice_agent_start_auth,
                voice_agent::voice_agent_disconnect_auth,
                voice_agent::voice_agent_list_microphones,
                voice_agent::voice_agent_test_microphone,
                voice_agent::voice_agent_set_shortcut_capture,
                voice_agent::voice_agent_trigger,
                voice_agent::voice_agent_cancel,
                voice_agent::voice_agent_clear_last_session,
                voice_agent::voice_agent_pill_ready,
                voice_agent::voice_agent_pill_action,
                enterprise::commands::enterprise_status,
                enterprise::commands::enterprise_policy,
                enterprise::commands::enterprise_sign_in_options,
                enterprise::commands::enterprise_sign_in,
                enterprise::commands::enterprise_cancel_sign_in,
                enterprise::commands::enterprise_sync,
                enterprise::commands::enterprise_sign_out,
                enterprise::commands::enterprise_leave,
                enterprise::commands::enterprise_switch,
                enterprise::commands::enterprise_answer,
                enterprise::commands::enterprise_request_approval,
                enterprise::commands::enterprise_request,
                enterprise::commands::enterprise_resources,
                enterprise::commands::enterprise_install_resource,
                enterprise::commands::enterprise_apply_template,
                enterprise::commands::enterprise_share,
                tray::finish_quit,
                tray::quit_app,
                prompt_links::take_prompt_link,
                tray::restart_app,
                tray::hide_to_tray,
            ];
            move |invoke| {
                // Inspector pages are untrusted browsing surfaces. They must not
                // invoke application commands, regardless of their URL or scripts.
                let label = invoke.message.webview_ref().label();
                if label == "main"
                    || thread_windows::conversation(label).is_some()
                        && thread_windows::allowed(invoke.message.command())
                    || label == voice_agent::pill::PILL_LABEL
                    && matches!(
                        invoke.message.command(),
                        "voice_agent_pill_ready" | "voice_agent_pill_action"
                    )
                {
                    if enterprise::current().is_some() {
                        let refused = match invoke.message.payload() {
                            tauri::ipc::InvokeBody::Json(args) => {
                                enterprise::guard::command(invoke.message.command(), args)
                            }
                            tauri::ipc::InvokeBody::Raw(_) => {
                                enterprise::guard::command(invoke.message.command(), &serde_json::Value::Null)
                            }
                        };
                        if let Err(message) = refused {
                            invoke.resolver.reject(message);
                            return true;
                        }
                    }
                    handler(invoke)
                } else {
                    invoke
                        .resolver
                        .reject("Web pages cannot use LM Code native commands.");
                    true
                }
            }
        })
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(error) => {
            let message = format!("Unable to initialize LM Code: {error}");
            eprintln!("{message}");
            append_crash_log(&format!("[LM Code STARTUP ERROR] {message}\n"));
            show_startup_error_dialog(&message);
            std::process::exit(1);
        }
    };
    app.run(|app, event| {
        // macOS hands addresses over as an event, not as an argument.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &event {
            for url in urls {
                prompt_links::arrived(app, url.to_string());
            }
        }
        if let tauri::RunEvent::Exit = event {
            let state = app.state::<AppState>();
            state
                .quitting
                .store(true, std::sync::atomic::Ordering::SeqCst);
            state.provider_auth.cancel_all();
            tunnels::stop();
            app.state::<live_voice::Calls>().disconnect();
            app.state::<voice_agent::VoiceAgentManager>().shutdown(app);
            state.cancel.send_replace(true);
            state.session_runs.cancel_all();
            state.subagents.interrupt_all();
            if let Ok(mut sessions) = state.pty_sessions.lock() {
                for (_, session) in sessions.drain() {
                    session.kill();
                }
            }
            // Terminate every child this app owns under a bounded outer
            // deadline so a hung external service or MCP server cannot freeze
            // application quit indefinitely.
            tauri::async_runtime::block_on(async {
                let _ = tokio::time::timeout(std::time::Duration::from_secs(6), async {
                    let processes = async {
                        if let Err(error) = tokio::time::timeout(
                            std::time::Duration::from_secs(4),
                            state.processes.shutdown(),
                        )
                        .await
                        .unwrap_or_else(|_| Err("Process shutdown timed out.".into()))
                        {
                            eprintln!("{error}");
                        }
                    };
                    let automation = async {
                        let _ = tokio::time::timeout(
                            std::time::Duration::from_secs(3),
                            state.automation.stop_all(),
                        )
                        .await;
                    };
                    let terminals = async {
                        let _ = tokio::time::timeout(std::time::Duration::from_secs(3), async {
                            state.terminals.lock().await.close_all().await;
                        })
                        .await;
                    };
                    let connectors = async {
                        let _ = tokio::time::timeout(std::time::Duration::from_secs(4), async {
                            state.connectors.lock().await.disconnect_all().await;
                        })
                        .await;
                    };
                    state.previews.stop_all();
                    tokio::join!(processes, automation, terminals, connectors);
                })
                .await;
            });
            if let Ok(store) = state.database() {
                let _ = store.checkpoint_wal();
            };
        }
    });
}

fn show_startup_error_dialog(message: &str) {
    #[cfg(target_os = "linux")]
    {
        for (cmd, args) in [
            ("zenity", vec!["--error", "--title=LM Code", "--text", message]),
            ("kdialog", vec!["--error", message, "--title", "LM Code"]),
        ] {
            if let Ok(mut child) = std::process::Command::new(cmd)
                .args(&args)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
            {
                let _ = child.wait();
                return;
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        let escaped = message.replace('\\', "\\\\").replace('"', "\\\"");
        let _ = std::process::Command::new("osascript")
            .args([
                "-e",
                &format!(
                    "display dialog \"{escaped}\" with title \"LM Code\" buttons {{\"OK\"}} with icon stop"
                ),
            ])
            .status();
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = message;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two conversations must be able to run at the same time. The gate used
    /// to be exclusive for the whole turn, which serialised the entire
    /// application behind one model operation.
    #[test]
    fn two_turns_can_hold_the_gate_at_once() {
        let gate = OperationGate::default();
        let first = gate
            .try_shared()
            .expect("first turn takes the shared lease");
        let second = gate
            .try_shared()
            .expect("second turn takes the shared lease");
        drop(first);
        drop(second);
    }

    /// An exclusive operation — a provider edit, a credential change — must
    /// still be refused while a turn is in flight, so the selected credential
    /// cannot change under a pending approval.
    #[test]
    fn an_exclusive_operation_is_refused_while_a_turn_holds_the_gate() {
        let gate = OperationGate::default();
        let lease = gate.try_shared().expect("turn takes the shared lease");
        assert!(gate.try_lock().is_err());
        drop(lease);
        assert!(gate.try_lock().is_ok());
    }

    /// A turn in one conversation must not block a turn in another.
    #[test]
    fn turns_in_different_conversations_do_not_block_each_other() {
        let turns = TurnLocks::default();
        let first = turns.acquire("conversation-a").expect("first turn");
        let second = turns.acquire("conversation-b").expect("second turn");
        drop(first);
        drop(second);
    }

    /// The same conversation runs one turn at a time.
    #[test]
    fn one_turn_at_a_time_per_conversation() {
        let turns = TurnLocks::default();
        let first = turns.acquire("conversation-a").expect("first turn");
        assert!(turns.acquire("conversation-a").is_err());
        drop(first);
        assert!(turns.acquire("conversation-a").is_ok());
    }

    /// A finished turn must not leave an entry behind for every conversation
    /// the user ever opened.
    #[test]
    fn a_finished_turn_releases_its_entry() {
        let turns = TurnLocks::default();
        {
            let _guard = turns.acquire("conversation-a").expect("turn");
        }
        let remaining = turns
            .locks
            .lock()
            .map(|locks| locks.len())
            .unwrap_or_default();
        assert_eq!(remaining, 0);
    }

    #[test]
    fn web_process_recovery_backs_off_and_caps_rapid_crashes() {
        let mut recovery = WebProcessRecovery::default();
        let start = std::time::Instant::now();

        assert_eq!(
            recovery.record_termination(start, false),
            Some(std::time::Duration::from_millis(250))
        );
        assert_eq!(
            recovery.record_termination(start + std::time::Duration::from_secs(5), false),
            Some(std::time::Duration::from_millis(1000))
        );
        assert_eq!(
            recovery.record_termination(start + std::time::Duration::from_secs(10), false),
            Some(std::time::Duration::from_millis(3000))
        );
        assert_eq!(
            recovery.record_termination(start + std::time::Duration::from_secs(15), false),
            None
        );
        // After the 60s window expires, automatic recovery resumes.
        assert_eq!(
            recovery.record_termination(start + std::time::Duration::from_secs(75), false),
            Some(std::time::Duration::from_millis(250))
        );
    }

    #[test]
    fn web_process_recovery_skips_api_termination() {
        let mut recovery = WebProcessRecovery::default();
        assert_eq!(
            recovery.record_termination(std::time::Instant::now(), true),
            None
        );
    }
}

#[cfg(test)]
mod audit_fixes_tests;

#[cfg(test)]
mod harness_comparison_tests;
#[cfg(test)]
mod harness_endurance_tests;
#[cfg(test)]
mod harness_reliability_tests;
