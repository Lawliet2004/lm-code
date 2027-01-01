//! Background Voice Agent subsystem.
//!
//! Captures voice anywhere on the desktop via two configurable global shortcuts
//! (`Shift+Super` for a new agent task, `Alt+Super` for a follow-up to the
//! previous voice agent conversation), transcribes using ChatGPT's cloud
//! dictation WebSocket via official Codex auth, dispatches directly to the
//! user's selected default agent (e.g. Antigravity + Gemini 4 Hydrogen + medium
//! effort) in the background, and notifies on completion or approval needed.

pub mod auth;
pub mod dictation;
pub mod dispatch;
pub mod mic;
pub mod notify;
pub mod pill;
pub mod shortcuts;

use crate::{provider_hub::config as hub_config, store::Store, AppState};
use auth::VoiceAgentAuthStatus;
use dispatch::FollowUpQueues;
use mic::{AudioInputDevice, MicrophoneTestResult};
use pill::PillConfig;
use serde::{Deserialize, Serialize};
use shortcuts::{
    parse_shortcut, GestureCommand, GestureEngine, ShortcutRegistrationReport, ShortcutService,
    ShortcutSignal, VoiceAction,
};
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{mpsc, oneshot};

const SETTINGS_KEY: &str = "voice_agent_v1";
const PROVISIONAL_PILL_DELAY_MS: u64 = 120;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceAgentConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub keep_running_in_background: bool,
    #[serde(default = "default_auth_source")]
    pub auth_source: String,
    #[serde(default)]
    pub codex_auth_path: String,
    #[serde(default)]
    pub microphone: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub remove_filler_words: bool,
    /// One word a line, or `heard = written`.
    #[serde(default)]
    pub dictionary: String,
    #[serde(default = "default_shortcut_new")]
    pub shortcut_new: String,
    #[serde(default = "default_shortcut_followup")]
    pub shortcut_followup: String,
    #[serde(default = "default_true")]
    pub hold_to_talk: bool,
    #[serde(default)]
    pub target_instance_id: String,
    #[serde(default)]
    pub target_model: String,
    #[serde(default)]
    pub target_reasoning_effort: String,
    #[serde(default = "default_approval_mode")]
    pub target_approval_mode: String,
    #[serde(default)]
    pub default_workspace: String,
    #[serde(default = "default_true")]
    pub smart_project_routing: bool,
    #[serde(default = "default_busy_followup")]
    pub busy_followup_behavior: String,
    #[serde(default = "default_true")]
    pub desktop_notifications: bool,
    #[serde(default = "default_pill_position")]
    pub pill_position: String,
    #[serde(default)]
    pub pill_style: String,
    #[serde(default = "default_pill_size")]
    pub pill_size: String,
    #[serde(default = "default_pill_surface")]
    pub pill_surface: String,
    #[serde(default = "default_pill_waveform")]
    pub pill_waveform: String,
    #[serde(default = "default_true")]
    pub pill_live_transcript: bool,
    #[serde(default)]
    pub last_voice_conversation_id: Option<String>,
}

fn default_true() -> bool {
    true
}
fn default_auth_source() -> String {
    "auto".into()
}
fn default_shortcut_new() -> String {
    "Shift+Super".into()
}
fn default_shortcut_followup() -> String {
    "Alt+Super".into()
}
fn default_approval_mode() -> String {
    "auto".into()
}
fn default_busy_followup() -> String {
    "queue".into()
}
fn default_pill_position() -> String {
    "bottom".into()
}
fn default_pill_style() -> String {
    "standard".into()
}
fn default_pill_size() -> String {
    "regular".into()
}
fn default_pill_surface() -> String {
    "charcoal".into()
}
fn default_pill_waveform() -> String {
    "bars".into()
}

impl Default for VoiceAgentConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            keep_running_in_background: true,
            auth_source: default_auth_source(),
            codex_auth_path: String::new(),
            microphone: String::new(),
            language: String::new(),
            remove_filler_words: false,
            dictionary: String::new(),
            shortcut_new: default_shortcut_new(),
            shortcut_followup: default_shortcut_followup(),
            hold_to_talk: true,
            target_instance_id: String::new(),
            target_model: String::new(),
            target_reasoning_effort: String::new(),
            target_approval_mode: default_approval_mode(),
            default_workspace: String::new(),
            smart_project_routing: true,
            busy_followup_behavior: default_busy_followup(),
            desktop_notifications: true,
            pill_position: default_pill_position(),
            pill_style: default_pill_style(),
            pill_size: default_pill_size(),
            pill_surface: default_pill_surface(),
            pill_waveform: default_pill_waveform(),
            pill_live_transcript: false,
            last_voice_conversation_id: None,
        }
    }
}

impl VoiceAgentConfig {
    fn resolved_pill_style(&self) -> &'static str {
        match self.pill_style.as_str() {
            "minimal" => "minimal",
            "standard" => "standard",
            "transcript" => "transcript",
            _ => {
                if self.pill_size == "mini" {
                    "minimal"
                } else if self.pill_live_transcript {
                    "transcript"
                } else {
                    "standard"
                }
            }
        }
    }

    pub fn pill_config(&self) -> PillConfig {
        let style = self.resolved_pill_style();
        let size = match self.pill_size.as_str() {
            "mini" | "compact" => "compact",
            "large" => "large",
            _ => "regular",
        };
        PillConfig {
            position: if self.pill_position == "top" {
                "top"
            } else {
                "bottom"
            }
            .into(),
            style: style.into(),
            size: size.into(),
            surface: match self.pill_surface.as_str() {
                "obsidian" => "obsidian",
                "slate" => "slate",
                "cobalt" => "cobalt",
                "paper" => "paper",
                "frosted" => "frosted",
                "theme" => "theme",
                _ => "charcoal",
            }
            .into(),
            waveform: match self.pill_waveform.as_str() {
                "ribbon" => "ribbon",
                "ink" => "ink",
                "dots" => "dots",
                _ => "bars",
            }
            .into(),
            live_transcript: style == "transcript",
        }
    }

    fn should_prewarm_pill(&self) -> bool {
        self.enabled && self.last_voice_conversation_id.is_some()
    }

    pub fn sanitize(mut self) -> Self {
        if let Ok(parsed) = parse_shortcut(&self.shortcut_new) {
            self.shortcut_new = parsed.canonical;
        }
        if let Ok(parsed) = parse_shortcut(&self.shortcut_followup) {
            self.shortcut_followup = parsed.canonical;
        }
        if !matches!(self.busy_followup_behavior.as_str(), "queue" | "interrupt") {
            self.busy_followup_behavior = default_busy_followup();
        }
        if !matches!(self.pill_position.as_str(), "bottom" | "top") {
            self.pill_position = default_pill_position();
        }
        let resolved_style = self.resolved_pill_style();
        self.pill_style = resolved_style.into();
        if self.pill_size == "mini" {
            self.pill_size = "compact".into();
        } else if !matches!(self.pill_size.as_str(), "compact" | "regular" | "large") {
            self.pill_size = default_pill_size();
        }
        self.pill_live_transcript = self.pill_style == "transcript";
        if !matches!(
            self.pill_surface.as_str(),
            "charcoal" | "obsidian" | "slate" | "cobalt" | "paper" | "frosted" | "theme"
        ) {
            self.pill_surface = default_pill_surface();
        }
        if !matches!(
            self.pill_waveform.as_str(),
            "bars" | "ribbon" | "ink" | "dots"
        ) {
            self.pill_waveform = default_pill_waveform();
        }
        self
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceAgentState {
    pub phase: String, // "idle" | "listening" | "transcribing" | "sent" | "error"
    pub action: Option<VoiceAction>,
    pub hands_free: bool,
    pub provisional: bool,
    pub audio_level: f32,
    pub live_transcript: String,
    pub status_label: String,
    pub detail: String,
    pub error: Option<String>,
    pub last_conversation_id: Option<String>,
    pub last_conversation_title: Option<String>,
    pub queued_followups: usize,
    pub shortcut_backend: String,
    pub shortcut_can_hold: bool,
    pub shortcut_new_error: Option<String>,
    pub shortcut_followup_error: Option<String>,
    pub pill: PillConfig,
    pub updated_at: i64,
}

impl Default for VoiceAgentState {
    fn default() -> Self {
        Self {
            phase: "idle".into(),
            action: None,
            hands_free: false,
            provisional: false,
            audio_level: 0.0,
            live_transcript: String::new(),
            status_label: String::new(),
            detail: String::new(),
            error: None,
            last_conversation_id: None,
            last_conversation_title: None,
            queued_followups: 0,
            shortcut_backend: String::new(),
            shortcut_can_hold: false,
            shortcut_new_error: None,
            shortcut_followup_error: None,
            pill: PillConfig::default(),
            updated_at: 0,
        }
    }
}

struct ActiveCapture {
    generation: u64,
    stop_mic: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
    confirm_tx: Option<oneshot::Sender<()>>,
    pill_shown: Arc<AtomicBool>,
}

pub struct VoiceAgentManager {
    state: Mutex<VoiceAgentState>,
    gesture: Mutex<GestureEngine>,
    active: Mutex<Option<ActiveCapture>>,
    generation: AtomicU64,
    shortcuts: ShortcutService,
    queues: Arc<FollowUpQueues>,
    login_in_progress: Arc<AtomicBool>,
    last_level_emit: Mutex<Instant>,
}

impl Default for VoiceAgentManager {
    fn default() -> Self {
        Self {
            state: Mutex::new(VoiceAgentState::default()),
            gesture: Mutex::new(GestureEngine::new(true, false)),
            active: Mutex::new(None),
            generation: AtomicU64::new(0),
            shortcuts: ShortcutService::default(),
            queues: Arc::new(FollowUpQueues::default()),
            login_in_progress: Arc::new(AtomicBool::new(false)),
            last_level_emit: Mutex::new(Instant::now()),
        }
    }
}

impl VoiceAgentManager {
    pub fn clear_conversation(&self, conversation_id: &str) {
        self.queues.clear(conversation_id);
    }
}

pub fn load_config(store: &Store) -> Result<VoiceAgentConfig, String> {
    let saved: Option<VoiceAgentConfig> = store.setting(SETTINGS_KEY)?;
    Ok(saved.unwrap_or_default().sanitize())
}

pub fn save_config_only(store: &Store, cfg: &VoiceAgentConfig) -> Result<(), String> {
    store.save_setting(SETTINGS_KEY, cfg)
}

pub fn should_hide_to_tray(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    if state.quitting.load(Ordering::SeqCst) || !state.tray_ready.load(Ordering::SeqCst) {
        return false;
    }
    state.database().is_ok_and(|store| {
        crate::maintenance::settings(&store).is_ok_and(|settings| settings.close_to_tray)
            || load_config(&store).is_ok_and(|cfg| cfg.enabled && cfg.keep_running_in_background)
    })
}

pub fn current_auth_status(app: &AppHandle) -> VoiceAgentAuthStatus {
    let state = app.state::<AppState>();
    let manager = app.state::<VoiceAgentManager>();
    let cfg = state
        .database()
        .ok()
        .and_then(|s| load_config(&s).ok())
        .unwrap_or_default();
    let in_progress = manager.login_in_progress.load(Ordering::Acquire);
    auth::inspect_auth_status(&state, &cfg.auth_source, &cfg.codex_auth_path, in_progress)
}

pub fn refresh_queued_count(app: &AppHandle) {
    let manager = app.state::<VoiceAgentManager>();
    let queued = manager.queues.total_queued();
    manager.update_state(app, |s| {
        s.queued_followups = queued;
    });
}

impl VoiceAgentManager {
    pub fn initialize(&self, app: &AppHandle) {
        let cfg = app
            .state::<AppState>()
            .database()
            .ok()
            .and_then(|s| load_config(&s).ok())
            .unwrap_or_default();

        // Voice is enabled by default. Reserve a second WebView at startup only for
        // returning voice users. The first shortcut still creates it via show_pill.
        if cfg.should_prewarm_pill() {
            let _ = pill::ensure_pill_window(app, &cfg.pill_config());
        }
        self.apply_config(app, &cfg);
    }

    pub fn shutdown(&self, app: &AppHandle) {
        self.cancel_active(app);
        self.shortcuts.shutdown();
        pill::hide_pill(app);
    }

    pub fn snapshot(&self) -> VoiceAgentState {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn update_state<F>(&self, app: &AppHandle, f: F) -> VoiceAgentState
    where
        F: FnOnce(&mut VoiceAgentState),
    {
        let snap = {
            let mut s = self.state.lock().unwrap_or_else(|e| e.into_inner());
            f(&mut s);
            s.updated_at = crate::store::now();
            s.clone()
        };
        let _ = app.emit("lmcode://voice-agent-state", &snap);
        snap
    }

    pub fn apply_config(
        &self,
        app: &AppHandle,
        cfg: &VoiceAgentConfig,
    ) -> ShortcutRegistrationReport {
        let app_for_signals = app.clone();
        let report = self.shortcuts.start(
            cfg.enabled,
            cfg.shortcut_new.clone(),
            cfg.shortcut_followup.clone(),
            move |signal| {
                let mgr = app_for_signals.state::<VoiceAgentManager>();
                mgr.handle_shortcut_signal(&app_for_signals, signal);
            },
        );

        {
            let mut g = self.gesture.lock().unwrap_or_else(|e| e.into_inner());
            g.hold_enabled = cfg.hold_to_talk;
            g.can_hold = report.can_hold;
        }

        let (last_id, last_title) = resolve_last_conversation_meta(app, cfg);
        let pill_cfg = cfg.pill_config();
        let queued = self.queues.total_queued();

        let snap = self.update_state(app, |s| {
            s.shortcut_backend = report.backend.clone();
            s.shortcut_can_hold = report.can_hold;
            s.shortcut_new_error = report.new_error.clone();
            s.shortcut_followup_error = report.followup_error.clone();
            s.last_conversation_id = last_id;
            s.last_conversation_title = last_title;
            s.queued_followups = queued;
            s.pill = pill_cfg.clone();
        });

        let visible = snap.phase != "idle";
        let expanded = pill::pill_expanded_for_phase(&pill_cfg, &snap.phase);
        pill::update_pill_layout(app, &pill_cfg, expanded, visible);
        report
    }

    fn handle_shortcut_signal(&self, app: &AppHandle, signal: ShortcutSignal) {
        let now = Instant::now();
        let cmd = {
            let mut g = self.gesture.lock().unwrap_or_else(|e| e.into_inner());
            match signal {
                ShortcutSignal::Press {
                    action,
                    provisional,
                } => g.on_press(action, provisional, now),
                ShortcutSignal::Release { action } => g.on_release(action, now),
                ShortcutSignal::Abort => g.on_abort(),
            }
        };
        self.execute_gesture_command(app, cmd);
    }

    fn execute_gesture_command(&self, app: &AppHandle, cmd: GestureCommand) {
        match cmd {
            GestureCommand::None => {}
            GestureCommand::StartRecording {
                action,
                provisional,
            } => {
                self.begin_recording(app, action, provisional);
            }
            GestureCommand::ConfirmRecording {
                action: _,
                tap_window_ms,
            } => {
                self.confirm_active(app);
                if let Some(delay) = tap_window_ms {
                    let app_t = app.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(Duration::from_millis(delay)).await;
                        let mgr = app_t.state::<VoiceAgentManager>();
                        let timeout_cmd = {
                            let mut g = mgr.gesture.lock().unwrap_or_else(|e| e.into_inner());
                            g.on_tap_timeout(Instant::now())
                        };
                        mgr.execute_gesture_command(&app_t, timeout_cmd);
                    });
                }
            }
            GestureCommand::LockHandsFree { action: _ } => {
                self.confirm_active(app);
                self.update_state(app, |s| {
                    s.hands_free = true;
                    s.provisional = false;
                });
            }
            GestureCommand::StopAndSend { action: _ } => {
                self.confirm_active(app);
                self.stop_active_for_send(app);
            }
            GestureCommand::Cancel => {
                self.cancel_active(app);
            }
        }
    }

    fn begin_recording(&self, app: &AppHandle, action: VoiceAction, provisional: bool) {
        // Mutual exclusion with Live Voice calls.
        if app.state::<crate::live_voice::Calls>().is_active() {
            self.gesture
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .reset_to_idle();
            self.show_transient_error(
                app,
                action,
                "End your active Live Voice call before using Voice Agent.".into(),
            );
            return;
        }

        let cfg = app
            .state::<AppState>()
            .database()
            .ok()
            .and_then(|s| load_config(&s).ok())
            .unwrap_or_default();

        if !cfg.enabled {
            self.gesture
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .reset_to_idle();
            return;
        }

        // Verify a ChatGPT token file exists before opening the mic.
        let auth_status = current_auth_status(app);
        if !auth_status.connected {
            self.gesture
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .reset_to_idle();
            self.show_transient_error(
                app,
                action,
                "Sign in with ChatGPT in Settings → Voice Agent first.".into(),
            );
            return;
        }

        let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let stop_mic = Arc::new(AtomicBool::new(false));
        let cancelled = Arc::new(AtomicBool::new(false));
        let pill_shown = Arc::new(AtomicBool::new(false));
        let (confirm_tx, confirm_rx) = if provisional {
            let (tx, rx) = oneshot::channel();
            (Some(tx), Some(rx))
        } else {
            (None, None)
        };

        let status_label = build_status_label(app, &cfg, action);
        let pill_cfg = cfg.pill_config();
        let (last_id, last_title) = resolve_last_conversation_meta(app, &cfg);

        {
            let mut slot = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(prev) = slot.take() {
                prev.cancelled.store(true, Ordering::SeqCst);
                prev.stop_mic.store(true, Ordering::SeqCst);
            }
            *slot = Some(ActiveCapture {
                generation: gen,
                stop_mic: stop_mic.clone(),
                cancelled: cancelled.clone(),
                confirm_tx,
                pill_shown: pill_shown.clone(),
            });
        }

        self.update_state(app, |s| {
            s.phase = "listening".into();
            s.action = Some(action);
            s.hands_free = !cfg.hold_to_talk || !s.shortcut_can_hold;
            s.provisional = provisional;
            s.audio_level = 0.0;
            s.live_transcript.clear();
            s.status_label = status_label.clone();
            s.detail.clear();
            s.error = None;
            s.last_conversation_id = last_id;
            s.last_conversation_title = last_title;
            s.pill = pill_cfg.clone();
        });

        // Delay showing the pill slightly on provisional modifier chords so quick
        // 3-key desktop shortcuts (e.g. Shift+Super+S) never cause a visual flicker.
        if provisional {
            let app_show = app.clone();
            let shown_flag = pill_shown.clone();
            let pill_cfg_show = pill_cfg.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(PROVISIONAL_PILL_DELAY_MS)).await;
                let mgr = app_show.state::<VoiceAgentManager>();
                let still_active = mgr
                    .active
                    .lock()
                    .ok()
                    .and_then(|s| {
                        s.as_ref()
                            .map(|a| a.generation == gen && !a.cancelled.load(Ordering::Acquire))
                    })
                    .unwrap_or(false);
                if still_active && !shown_flag.swap(true, Ordering::SeqCst) {
                    let expanded = pill::pill_expanded_for_phase(&pill_cfg_show, "listening");
                    pill::show_pill(&app_show, &pill_cfg_show, expanded);
                }
            });
        } else {
            pill_shown.store(true, Ordering::SeqCst);
            let expanded = pill::pill_expanded_for_phase(&pill_cfg, "listening");
            pill::show_pill(app, &pill_cfg, expanded);
        }

        // Spawn audio capture + ChatGPT cloud dictation pipeline.
        let (audio_tx, audio_rx) = mpsc::channel::<Vec<u8>>(mic::MAX_BUFFERED_CHUNKS);
        let app_mic = app.clone();
        let stop_mic_task = stop_mic.clone();
        let device = cfg.microphone.clone();
        let capture_task = tauri::async_runtime::spawn(async move {
            mic::run_capture_loop(device, audio_tx, stop_mic_task, move |lvl| {
                let mgr = app_mic.state::<VoiceAgentManager>();
                let should_emit = {
                    let mut last = mgr
                        .last_level_emit
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    if last.elapsed() >= Duration::from_millis(45) {
                        *last = Instant::now();
                        true
                    } else {
                        false
                    }
                };
                if should_emit && mgr.is_generation_active(gen) {
                    mgr.update_state(&app_mic, |s| {
                        s.audio_level = lvl;
                    });
                }
            })
            .await
        });

        let app_dict = app.clone();
        let cancelled_dict = cancelled.clone();
        let cfg_dict = cfg.clone();
        tauri::async_runtime::spawn(async move {
            let initial_token = {
                let state = app_dict.state::<AppState>();
                auth::get_valid_dictation_token(
                    &state,
                    &cfg_dict.auth_source,
                    &cfg_dict.codex_auth_path,
                    false,
                )
                .await
            };

            let token_str = match initial_token {
                Ok(t) => t.access_token,
                Err(err) => {
                    stop_mic.store(true, Ordering::Release);
                    let _ = capture_task.await;
                    let mgr = app_dict.state::<VoiceAgentManager>();
                    mgr.finish_generation_error(&app_dict, gen, action, err);
                    return;
                }
            };

            let app_refresh = app_dict.clone();
            let auth_source = cfg_dict.auth_source.clone();
            let custom_path = cfg_dict.codex_auth_path.clone();
            let refresh_fn: dictation::TokenRefreshFn = Box::new(move |force| {
                let app_r = app_refresh.clone();
                let src = auth_source.clone();
                let custom = custom_path.clone();
                Box::pin(async move {
                    let state = app_r.state::<AppState>();
                    auth::get_valid_dictation_token(&state, &src, &custom, force)
                        .await
                        .map(|t| t.access_token)
                })
            });

            let app_partial = app_dict.clone();
            let pill_cfg_p = cfg_dict.pill_config();
            let expanded_once = Arc::new(AtomicBool::new(false));
            let expanded_cb = expanded_once.clone();

            let result = dictation::dictate_stream(
                audio_rx,
                confirm_rx,
                token_str,
                dictation::DictationOptions {
                    language: cfg_dict.language.clone(),
                    remove_filler_words: cfg_dict.remove_filler_words,
                    dictionary: cfg_dict.dictionary.clone(),
                    cancelled: cancelled_dict.clone(),
                },
                refresh_fn,
                move |partial_text| {
                    let mgr = app_partial.state::<VoiceAgentManager>();
                    if !mgr.is_generation_active(gen) {
                        return;
                    }
                    let has_text = !partial_text.trim().is_empty();
                    mgr.update_state(&app_partial, |s| {
                        s.live_transcript = partial_text;
                    });
                    if pill_cfg_p.live_transcript
                        && has_text
                        && !expanded_cb.swap(true, Ordering::SeqCst)
                    {
                        pill::update_pill_layout(&app_partial, &pill_cfg_p, true, true);
                    }
                },
            )
            .await;

            stop_mic.store(true, Ordering::Release);
            let capture_out = capture_task.await.ok();

            let mgr = app_dict.state::<VoiceAgentManager>();
            if !mgr.clear_generation_if_current(gen) {
                return;
            }
            mgr.gesture
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .reset_to_idle();

            match result {
                Err(dictation::DictationError::Cancelled) => {
                    mgr.return_to_idle(&app_dict);
                }
                Err(dictation::DictationError::NoSpeech) => {
                    if let Some(err) = capture_out.and_then(|c| c.error) {
                        mgr.show_transient_error(&app_dict, action, err);
                    } else {
                        mgr.show_transient_error(&app_dict, action, "No speech detected.".into());
                    }
                }
                Err(err) => {
                    let msg = capture_out
                        .and_then(|c| c.error)
                        .unwrap_or_else(|| err.to_string());
                    mgr.show_transient_error(&app_dict, action, msg);
                }
                Ok(transcript) => {
                    // Dispatch straight to the configured background agent!
                    let latest_cfg = app_dict
                        .state::<AppState>()
                        .database()
                        .ok()
                        .and_then(|s| load_config(&s).ok())
                        .unwrap_or(cfg_dict);
                    match dispatch::dispatch_transcript(
                        app_dict.clone(),
                        mgr.queues.clone(),
                        action,
                        transcript,
                        latest_cfg.clone(),
                    ) {
                        Ok(accepted) => {
                            let detail = if accepted.queued {
                                format!("Queued follow-up · {}", accepted.title)
                            } else if accepted.fallback_new {
                                format!("Started new task · {}", accepted.title)
                            } else {
                                format!("Sent · {}", accepted.title)
                            };
                            let queued = mgr.queues.total_queued();
                            mgr.update_state(&app_dict, |s| {
                                s.phase = "sent".into();
                                s.audio_level = 0.0;
                                s.hands_free = false;
                                s.provisional = false;
                                s.detail = detail;
                                s.error = None;
                                s.last_conversation_id = Some(accepted.conversation_id.clone());
                                s.last_conversation_title = Some(accepted.title.clone());
                                s.queued_followups = queued;
                            });
                            let latest_pill = latest_cfg.pill_config();
                            let expanded = pill::pill_expanded_for_phase(&latest_pill, "sent");
                            pill::show_pill(&app_dict, &latest_pill, expanded);
                            let app_hide = app_dict.clone();
                            tauri::async_runtime::spawn(async move {
                                tokio::time::sleep(Duration::from_millis(1100)).await;
                                let mgr2 = app_hide.state::<VoiceAgentManager>();
                                if mgr2.generation.load(Ordering::SeqCst) == gen {
                                    mgr2.return_to_idle(&app_hide);
                                }
                            });
                        }
                        Err(err) => {
                            mgr.show_transient_error(&app_dict, action, err);
                        }
                    }
                }
            }
        });
    }

    fn confirm_active(&self, app: &AppHandle) {
        let show_now = {
            let mut slot = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(active) = slot.as_mut() {
                if let Some(tx) = active.confirm_tx.take() {
                    let _ = tx.send(());
                }
                !active.pill_shown.swap(true, Ordering::SeqCst)
            } else {
                false
            }
        };
        if show_now {
            let pill_cfg = self.snapshot().pill;
            let expanded = pill::pill_expanded_for_phase(&pill_cfg, "listening");
            pill::show_pill(app, &pill_cfg, expanded);
        }
        self.update_state(app, |s| {
            if s.phase == "listening" {
                s.provisional = false;
            }
        });
    }

    fn stop_active_for_send(&self, app: &AppHandle) {
        let stopped = {
            let slot = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(active) = slot.as_ref() {
                active.stop_mic.store(true, Ordering::Release);
                true
            } else {
                false
            }
        };
        if stopped {
            self.update_state(app, |s| {
                s.phase = "transcribing".into();
                s.audio_level = 0.0;
                s.hands_free = false;
                s.provisional = false;
            });
        }
    }

    pub fn cancel_active(&self, app: &AppHandle) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        {
            let mut slot = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(active) = slot.take() {
                active.cancelled.store(true, Ordering::SeqCst);
                active.stop_mic.store(true, Ordering::SeqCst);
                drop(active.confirm_tx);
            }
        }
        self.gesture
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .reset_to_idle();
        self.return_to_idle(app);
    }

    fn is_generation_active(&self, gen: u64) -> bool {
        self.active
            .lock()
            .ok()
            .and_then(|slot| {
                slot.as_ref()
                    .map(|a| a.generation == gen && !a.cancelled.load(Ordering::Acquire))
            })
            .unwrap_or(false)
    }

    fn clear_generation_if_current(&self, gen: u64) -> bool {
        let mut slot = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if slot.as_ref().is_some_and(|a| a.generation == gen) {
            *slot = None;
            true
        } else {
            false
        }
    }

    fn finish_generation_error(
        &self,
        app: &AppHandle,
        gen: u64,
        action: VoiceAction,
        message: String,
    ) {
        if !self.clear_generation_if_current(gen) {
            return;
        }
        self.gesture
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .reset_to_idle();
        self.show_transient_error(app, action, message);
    }

    fn show_transient_error(&self, app: &AppHandle, action: VoiceAction, message: String) {
        let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let pill_cfg = self.snapshot().pill;
        self.update_state(app, |s| {
            s.phase = "error".into();
            s.action = Some(action);
            s.hands_free = false;
            s.provisional = false;
            s.audio_level = 0.0;
            s.detail = message.clone();
            s.error = Some(message);
        });
        let expanded = pill::pill_expanded_for_phase(&pill_cfg, "error");
        pill::show_pill(app, &pill_cfg, expanded);
        let app_hide = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(2600)).await;
            let mgr = app_hide.state::<VoiceAgentManager>();
            if mgr.generation.load(Ordering::SeqCst) == gen {
                mgr.return_to_idle(&app_hide);
            }
        });
    }

    fn return_to_idle(&self, app: &AppHandle) {
        self.update_state(app, |s| {
            s.phase = "idle".into();
            s.action = None;
            s.hands_free = false;
            s.provisional = false;
            s.audio_level = 0.0;
            s.live_transcript.clear();
            s.detail.clear();
            s.error = None;
        });
        pill::hide_pill(app);
    }

    pub fn set_shortcut_capture(&self, capturing: bool) {
        let mut g = self.gesture.lock().unwrap_or_else(|e| e.into_inner());
        g.capturing_shortcut = capturing;
    }

    pub fn trigger_manual(&self, app: &AppHandle, action: VoiceAction) {
        let current = self.snapshot();
        if current.phase == "listening" {
            self.stop_active_for_send(app);
            self.gesture
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .reset_to_idle();
        } else if current.phase == "idle" || current.phase == "error" || current.phase == "sent" {
            self.gesture
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .reset_to_idle();
            self.begin_recording(app, action, false);
        }
    }

    pub fn handle_pill_action(&self, app: &AppHandle, action: &str) {
        match action {
            "cancel" => self.cancel_active(app),
            "stop" => {
                self.confirm_active(app);
                self.stop_active_for_send(app);
                self.gesture
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .reset_to_idle();
            }
            _ => {}
        }
    }
}

fn resolve_last_conversation_meta(
    app: &AppHandle,
    cfg: &VoiceAgentConfig,
) -> (Option<String>, Option<String>) {
    let Some(ref id) = cfg.last_voice_conversation_id else {
        return (None, None);
    };
    let state = app.state::<AppState>();
    let Ok(store) = state.database() else {
        return (Some(id.clone()), None);
    };
    if !store.conversation_exists(id).unwrap_or(false) {
        return (None, None);
    }
    let title = store
        .list_conversations()
        .ok()
        .and_then(|list| list.into_iter().find(|c| c.id == *id).map(|c| c.title));
    (Some(id.clone()), title)
}

fn build_status_label(app: &AppHandle, cfg: &VoiceAgentConfig, action: VoiceAction) -> String {
    match action {
        VoiceAction::FollowUp => {
            let (_, title) = resolve_last_conversation_meta(app, cfg);
            match title {
                Some(t) if !t.trim().is_empty() => format!("Follow-up · {t}"),
                _ => "Follow-up · New task".into(),
            }
        }
        VoiceAction::NewTask => {
            if !cfg.target_model.trim().is_empty() {
                return format!("New · {}", cfg.target_model.trim());
            }
            let target_name = app
                .state::<AppState>()
                .database()
                .ok()
                .and_then(|store| hub_config::load_config(&store, None).ok())
                .and_then(|hub| {
                    let id = if cfg.target_instance_id.trim().is_empty() {
                        hub.default_instance_id.as_str()
                    } else {
                        cfg.target_instance_id.as_str()
                    };
                    hub.instance(id)
                        .map(|i| i.effective_display_name().to_string())
                })
                .unwrap_or_else(|| "Default agent".into());
            format!("New · {target_name}")
        }
    }
}

// ============================================================================
// Tauri Commands
// ============================================================================

#[tauri::command(async)]
pub fn voice_agent_get_config(state: State<'_, AppState>) -> Result<VoiceAgentConfig, String> {
    let store = state.database()?;
    load_config(&store)
}

#[tauri::command(async)]
pub fn voice_agent_save_config(
    app: AppHandle,
    state: State<'_, AppState>,
    manager: State<'_, VoiceAgentManager>,
    config: VoiceAgentConfig,
) -> Result<VoiceAgentConfig, String> {
    let sanitized = config.sanitize();
    {
        let store = state.database()?;
        save_config_only(&store, &sanitized)?;
    }
    if sanitized.enabled {
        let _ = pill::ensure_pill_window(&app, &sanitized.pill_config());
    }
    manager.apply_config(&app, &sanitized);
    Ok(sanitized)
}

#[tauri::command]
pub fn voice_agent_get_state(
    manager: State<'_, VoiceAgentManager>,
) -> Result<VoiceAgentState, String> {
    Ok(manager.snapshot())
}

#[tauri::command(async)]
pub fn voice_agent_auth_status(app: AppHandle) -> Result<VoiceAgentAuthStatus, String> {
    Ok(current_auth_status(&app))
}

#[tauri::command]
pub async fn voice_agent_start_auth(
    app: AppHandle,
    manager: State<'_, VoiceAgentManager>,
) -> Result<String, String> {
    auth::start_codex_login(app, manager.login_in_progress.clone()).await
}

#[tauri::command(async)]
pub fn voice_agent_disconnect_auth(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<VoiceAgentAuthStatus, String> {
    auth::disconnect_voice_codex(&state.data_dir)?;
    let status = current_auth_status(&app);
    let _ = app.emit("lmcode://voice-agent-auth", &status);
    Ok(status)
}

#[tauri::command]
pub async fn voice_agent_list_microphones() -> Result<Vec<AudioInputDevice>, String> {
    Ok(mic::list_audio_inputs().await)
}

#[tauri::command]
pub async fn voice_agent_test_microphone(device: String) -> Result<MicrophoneTestResult, String> {
    Ok(mic::test_microphone(device).await)
}

#[tauri::command]
pub fn voice_agent_set_shortcut_capture(
    manager: State<'_, VoiceAgentManager>,
    capturing: bool,
) -> Result<(), String> {
    manager.set_shortcut_capture(capturing);
    Ok(())
}

#[tauri::command]
pub fn voice_agent_trigger(
    app: AppHandle,
    manager: State<'_, VoiceAgentManager>,
    mode: String,
) -> Result<(), String> {
    let action = match mode.as_str() {
        "followup" | "followUp" => VoiceAction::FollowUp,
        _ => VoiceAction::NewTask,
    };
    manager.trigger_manual(&app, action);
    Ok(())
}

#[tauri::command]
pub fn voice_agent_cancel(
    app: AppHandle,
    manager: State<'_, VoiceAgentManager>,
) -> Result<(), String> {
    manager.cancel_active(&app);
    Ok(())
}

#[tauri::command]
pub fn voice_agent_clear_last_session(
    app: AppHandle,
    state: State<'_, AppState>,
    manager: State<'_, VoiceAgentManager>,
) -> Result<VoiceAgentConfig, String> {
    let mut cfg = {
        let store = state.database()?;
        load_config(&store)?
    };
    cfg.last_voice_conversation_id = None;
    {
        let store = state.database()?;
        save_config_only(&store, &cfg)?;
    }
    manager.update_state(&app, |s| {
        s.last_conversation_id = None;
        s.last_conversation_title = None;
    });
    Ok(cfg)
}

#[tauri::command]
pub fn voice_agent_pill_ready(
    app: AppHandle,
    manager: State<'_, VoiceAgentManager>,
) -> Result<VoiceAgentState, String> {
    let snap = manager.snapshot();
    let _ = app.emit_to(pill::PILL_LABEL, "lmcode://voice-agent-state", &snap);
    Ok(snap)
}

#[tauri::command]
pub fn voice_agent_pill_action(
    app: AppHandle,
    manager: State<'_, VoiceAgentManager>,
    action: String,
) -> Result<(), String> {
    manager.handle_pill_action(&app, &action);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voice_agent_commands_are_registered() {
        let handler = include_str!("lib.rs")
            .split_once("generate_handler![")
            .unwrap()
            .1
            .split_once("];")
            .unwrap()
            .0;
        for command in [
            "voice_agent_get_config",
            "voice_agent_save_config",
            "voice_agent_get_state",
            "voice_agent_auth_status",
            "voice_agent_start_auth",
            "voice_agent_disconnect_auth",
            "voice_agent_list_microphones",
            "voice_agent_test_microphone",
            "voice_agent_set_shortcut_capture",
            "voice_agent_trigger",
            "voice_agent_cancel",
            "voice_agent_clear_last_session",
            "voice_agent_pill_ready",
            "voice_agent_pill_action",
        ] {
            assert!(
                handler.contains(&format!("voice_agent::{command},")),
                "Missing command registration: {command}"
            );
        }
    }

    #[test]
    fn voice_overlay_only_prewarms_for_returning_voice_users() {
        let mut cfg = VoiceAgentConfig::default();
        assert!(cfg.enabled);
        assert!(!cfg.should_prewarm_pill());
        cfg.last_voice_conversation_id = Some("voice-thread".into());
        assert!(cfg.should_prewarm_pill());
        cfg.enabled = false;
        assert!(!cfg.should_prewarm_pill());
    }

    #[test]
    fn default_config_uses_non_colliding_shortcuts() {
        let cfg = VoiceAgentConfig::default();
        assert_eq!(cfg.shortcut_new, "Shift+Super");
        assert_eq!(cfg.shortcut_followup, "Alt+Super");
        assert_ne!(cfg.shortcut_new, "Ctrl+Super"); // Keeps Revoice's default free
        assert!(cfg.hold_to_talk);
        assert!(cfg.smart_project_routing);
        assert_eq!(cfg.pill_style, "standard");
        assert_eq!(cfg.pill_size, "regular");
    }

    #[test]
    fn legacy_pill_configs_migrate_to_style_and_size() {
        let mini_cfg: VoiceAgentConfig = serde_json::from_str(
            r#"{"pillSize":"mini","pillSurface":"cobalt","pillWaveform":"ribbon","pillLiveTranscript":true}"#,
        )
        .unwrap();
        let mini_sanitized = mini_cfg.sanitize();
        assert_eq!(mini_sanitized.pill_style, "minimal");
        assert_eq!(mini_sanitized.pill_size, "compact");
        assert_eq!(mini_sanitized.pill_surface, "cobalt");
        assert_eq!(mini_sanitized.pill_waveform, "ribbon");
        assert!(!mini_sanitized.pill_live_transcript);

        let transcript_cfg: VoiceAgentConfig =
            serde_json::from_str(r#"{"pillSize":"large","pillLiveTranscript":true}"#).unwrap();
        let transcript_sanitized = transcript_cfg.sanitize();
        assert_eq!(transcript_sanitized.pill_style, "transcript");
        assert_eq!(transcript_sanitized.pill_size, "large");
        assert!(transcript_sanitized.pill_live_transcript);

        let standard_cfg: VoiceAgentConfig =
            serde_json::from_str(r#"{"pillSize":"compact","pillLiveTranscript":false}"#).unwrap();
        let standard_sanitized = standard_cfg.sanitize();
        assert_eq!(standard_sanitized.pill_style, "standard");
        assert_eq!(standard_sanitized.pill_size, "compact");
        assert!(!standard_sanitized.pill_live_transcript);
    }
}
