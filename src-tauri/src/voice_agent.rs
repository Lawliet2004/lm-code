//! Background Voice Agent (ChatGPT / Revoice style).
//!
//! Runs even when LM Code's main window is hidden in the system tray:
//! - Wakes via global desktop hotkey (`locallm-voice-trigger` -> Unix domain
//!   socket `$XDG_RUNTIME_DIR/locallm-voice.sock` or `lm-code --voice-toggle`)
//! - Captures microphone audio natively via PipeWire (`pw-record`) / ALSA
//!   (`arecord`) / `ffmpeg` with real-time RMS silence VAD
//! - Transcribes via local Whisper, OpenAI Whisper API, official Gemini API,
//!   custom STT command, or browser Web Speech fallback
//! - Executes safe local desktop quick actions (open YouTube/URLs, launch
//!   apps, switch default external harness, show/hide window) instantly
//! - Routes general instructions directly to the active external harness
//!   (Antigravity, Codex/ChatGPT, or Claude Code) and speaks a concise summary
//!   aloud via system TTS (`spd-say`, `espeak-ng`, `say`, etc.) + desktop
//!   notification (`notify-send`).

use crate::{
    desktop_actions::{
        launch_app, open_url, parse_desktop_intent, validate_app_aliases, AppAlias, DesktopIntent,
    },
    external_harnesses::{self, HarnessKind},
    store::Store,
    AppState,
};
use base64::Engine;
use process_wrap::tokio::{CommandWrap, KillOnDrop};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    io::AsyncReadExt,
    process::Command,
};

pub const CONFIG_KEY: &str = "voice_agent.config";
pub const VOICE_STATE_EVENT: &str = "locallm://voice-state";
const SAMPLE_RATE: u32 = 16_000;
const CHANNELS: u16 = 1;
const BITS_PER_SAMPLE: u16 = 16;
const MAX_SPOKEN_CHARS: usize = 380;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum SttBackend {
    #[default]
    Auto,
    LocalWhisper,
    #[serde(rename = "openai-whisper")]
    OpenAiWhisper,
    GeminiAudio,
    CustomCommand,
    Browser,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum TtsBackend {
    #[default]
    Auto,
    System,
    #[serde(rename = "openai-tts")]
    OpenAiTts,
    Browser,
    Off,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum VoicePhase {
    #[default]
    Idle,
    Listening,
    Transcribing,
    Thinking,
    Speaking,
    Error,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioInputDevice {
    pub id: String,
    pub label: String,
    pub is_default: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceAgentConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub keep_running_in_background: bool,
    #[serde(default = "default_hotkey")]
    pub hotkey: String,
    #[serde(default)]
    pub microphone: String,
    #[serde(default = "default_speech_language")]
    pub speech_language: String,
    #[serde(default = "default_true")]
    pub remove_filler_words: bool,
    #[serde(default)]
    pub stt_backend: SttBackend,
    #[serde(default)]
    pub whisper_executable: String,
    #[serde(default)]
    pub whisper_model_path: String,
    #[serde(default)]
    pub custom_stt_command: String,
    #[serde(default)]
    pub stt_provider_id: Option<String>,
    #[serde(default)]
    pub tts_backend: TtsBackend,
    #[serde(default)]
    pub tts_voice: String,
    #[serde(default)]
    pub tts_rate: i32,
    #[serde(default = "default_silence_timeout_ms")]
    pub silence_timeout_ms: u64,
    #[serde(default = "default_max_record_seconds")]
    pub max_record_seconds: u64,
    #[serde(default = "default_true")]
    pub speak_replies: bool,
    #[serde(default = "default_true")]
    pub desktop_notifications: bool,
    #[serde(default = "default_true")]
    pub allow_desktop_actions: bool,
    #[serde(default)]
    pub voice_conversation_id: Option<String>,
    #[serde(default)]
    pub custom_apps: Vec<AppAlias>,
}

fn default_true() -> bool {
    true
}

fn default_hotkey() -> String {
    "Meta+Shift+Space".into()
}

fn default_speech_language() -> String {
    "auto".into()
}

fn default_silence_timeout_ms() -> u64 {
    1800
}

fn default_max_record_seconds() -> u64 {
    45
}

impl Default for VoiceAgentConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            keep_running_in_background: true,
            hotkey: default_hotkey(),
            microphone: String::new(),
            speech_language: default_speech_language(),
            remove_filler_words: true,
            stt_backend: SttBackend::Auto,
            whisper_executable: String::new(),
            whisper_model_path: String::new(),
            custom_stt_command: String::new(),
            stt_provider_id: None,
            tts_backend: TtsBackend::Auto,
            tts_voice: String::new(),
            tts_rate: 0,
            silence_timeout_ms: default_silence_timeout_ms(),
            max_record_seconds: default_max_record_seconds(),
            speak_replies: true,
            desktop_notifications: true,
            allow_desktop_actions: true,
            voice_conversation_id: None,
            custom_apps: Vec::new(),
        }
    }
}

impl VoiceAgentConfig {
    pub fn validate(&self) -> Result<(), String> {
        if self.hotkey.trim().is_empty()
            || self.hotkey.len() > 64
            || self.hotkey.chars().any(char::is_control)
        {
            return Err("Global shortcut must be 1-64 non-control characters.".into());
        }
        if !(400..=10_000).contains(&self.silence_timeout_ms) {
            return Err("Silence timeout must be between 400 ms and 10000 ms.".into());
        }
        if !(5..=180).contains(&self.max_record_seconds) {
            return Err("Maximum recording length must be between 5 and 180 seconds.".into());
        }
        if !(-100..=100).contains(&self.tts_rate) {
            return Err("Speech rate offset must be between -100 and 100.".into());
        }
        for field in [
            &self.microphone,
            &self.speech_language,
            &self.whisper_executable,
            &self.whisper_model_path,
            &self.custom_stt_command,
            &self.tts_voice,
        ] {
            if field.len() > 512 || field.chars().any(char::is_control) {
                return Err("Voice configuration field contains invalid characters or exceeds 512 characters.".into());
            }
        }
        validate_app_aliases(&self.custom_apps)?;
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStateSnapshot {
    pub phase: VoicePhase,
    pub active_harness: HarnessKind,
    pub audio_level: f32,
    pub last_transcript: String,
    pub last_reply: String,
    pub last_action: Option<String>,
    pub error: Option<String>,
    pub conversation_id: Option<String>,
    pub updated_at: i64,
}

impl Default for VoiceStateSnapshot {
    fn default() -> Self {
        Self {
            phase: VoicePhase::Idle,
            active_harness: HarnessKind::Native,
            audio_level: 0.0,
            last_transcript: String::new(),
            last_reply: String::new(),
            last_action: None,
            error: None,
            conversation_id: None,
            updated_at: crate::store::now(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceDiagnostics {
    pub platform: String,
    pub session_type: String,
    pub desktop_env: String,
    pub recorder_tool: Option<String>,
    pub stt_ready: bool,
    pub stt_detail: String,
    pub tts_tool: Option<String>,
    pub notify_tool: Option<String>,
    pub opener_tool: Option<String>,
    pub socket_path: String,
    pub shortcut_trigger_command: String,
    pub kde_shortcut_supported: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MicrophoneTestResult {
    pub ok: bool,
    pub peak_level: f32,
    pub avg_level: f32,
    pub heard_audio: bool,
    pub recorder: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceShortcutInstallResult {
    pub ok: bool,
    pub hotkey: String,
    pub trigger_script: String,
    pub desktop_file: Option<String>,
    pub kde_registered: bool,
    pub message: String,
}

pub fn load_config(store: &Store) -> Result<VoiceAgentConfig, String> {
    let loaded: Option<VoiceAgentConfig> = store.setting(CONFIG_KEY)?;
    Ok(loaded.unwrap_or_default())
}

pub fn save_config(store: &Store, config: &VoiceAgentConfig) -> Result<(), String> {
    config.validate()?;
    store.save_setting(CONFIG_KEY, config)
}

/// Encode 16-bit mono PCM samples into a standard 44-byte RIFF/WAV buffer.
pub fn encode_wav_pcm16(samples: &[i16], sample_rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let riff_len = 36u32.saturating_add(data_len);
    let byte_rate = sample_rate * u32::from(CHANNELS) * u32::from(BITS_PER_SAMPLE / 8);
    let block_align = CHANNELS * (BITS_PER_SAMPLE / 8);

    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_len.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&CHANNELS.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&BITS_PER_SAMPLE.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for sample in samples {
        out.extend_from_slice(&sample.to_le_bytes());
    }
    out
}

/// Simple energy-based Voice Activity Detector (VAD) for end-of-utterance detection.
#[derive(Clone, Debug)]
pub struct SilenceDetector {
    pub speech_threshold: f32,
    pub silence_timeout_ms: u64,
    pub max_duration_ms: u64,
    pub speech_detected: bool,
    pub trailing_silence_ms: u64,
    pub elapsed_ms: u64,
}

impl SilenceDetector {
    pub fn new(silence_timeout_ms: u64, max_record_seconds: u64) -> Self {
        Self {
            speech_threshold: 0.018,
            silence_timeout_ms,
            max_duration_ms: max_record_seconds.saturating_mul(1000),
            speech_detected: false,
            trailing_silence_ms: 0,
            elapsed_ms: 0,
        }
    }

    /// Feed a frame of 16-bit PCM samples. Returns `(normalized_rms_level, should_stop)`.
    pub fn feed(&mut self, samples: &[i16], frame_ms: u64) -> (f32, bool) {
        self.elapsed_ms = self.elapsed_ms.saturating_add(frame_ms);
        let rms = if samples.is_empty() {
            0.0
        } else {
            let sum_sq: f64 = samples
                .iter()
                .map(|&s| {
                    let norm = f64::from(s) / 32768.0;
                    norm * norm
                })
                .sum();
            (sum_sq / samples.len() as f64).sqrt() as f32
        };

        if rms >= self.speech_threshold {
            self.speech_detected = true;
            self.trailing_silence_ms = 0;
        } else if self.speech_detected {
            self.trailing_silence_ms = self.trailing_silence_ms.saturating_add(frame_ms);
        }

        let timed_out = self.elapsed_ms >= self.max_duration_ms;
        let speech_ended =
            self.speech_detected && self.trailing_silence_ms >= self.silence_timeout_ms;
        ((rms * 6.0).clamp(0.0, 1.0), timed_out || speech_ended)
    }
}

/// Remove standalone spoken filler words ("um", "uh", "umm", "uhh", "hmm", "er")
/// while preserving meaningful text and punctuation.
pub fn strip_filler_words(text: &str) -> String {
    let mut kept = Vec::new();
    for token in text.split_whitespace() {
        let bare = token
            .trim_matches(|c: char| matches!(c, ',' | '.' | ';' | ':' | '!' | '?' | '"' | '\''))
            .to_ascii_lowercase();
        if matches!(
            bare.as_str(),
            "um" | "umm" | "ummm" | "uh" | "uhh" | "uhhh" | "hmm" | "hmmm" | "er" | "erm"
        ) {
            continue;
        }
        kept.push(token);
    }
    let joined = kept.join(" ");
    let trimmed = joined.trim();
    if trimmed.is_empty() {
        text.trim().to_string()
    } else {
        trimmed.to_string()
    }
}

/// Convert markdown/code assistant output into concise, natural spoken text.
pub fn format_spoken_summary(markdown: &str) -> String {
    let mut cleaned = String::new();
    let mut in_fence = false;
    let mut saw_code_block = false;

    for line in markdown.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            if in_fence {
                saw_code_block = true;
            }
            continue;
        }
        if in_fence {
            continue;
        }
        let without_heading = trimmed.trim_start_matches('#').trim();
        let without_bullet = without_heading
            .strip_prefix("- ")
            .or_else(|| without_heading.strip_prefix("* "))
            .unwrap_or(without_heading);
        if without_bullet.is_empty() {
            continue;
        }
        if !cleaned.is_empty() {
            cleaned.push(' ');
        }
        cleaned.push_str(without_bullet);
    }

    // Strip markdown links `[label](url)` -> `label`
    let mut stripped = String::with_capacity(cleaned.len());
    let chars: Vec<char> = cleaned.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '[' {
            if let Some(close_bracket) = chars[i + 1..].iter().position(|&c| c == ']') {
                let close_idx = i + 1 + close_bracket;
                if close_idx + 1 < chars.len() && chars[close_idx + 1] == '(' {
                    if let Some(close_paren) = chars[close_idx + 2..].iter().position(|&c| c == ')') {
                        for &ch in &chars[i + 1..close_idx] {
                            stripped.push(ch);
                        }
                        i = close_idx + 2 + close_paren + 1;
                        continue;
                    }
                }
            }
        }
        let ch = chars[i];
        if !matches!(ch, '`' | '*' | '_') {
            stripped.push(ch);
        }
        i += 1;
    }

    let collapsed = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut final_text = if collapsed.is_empty() && saw_code_block {
        "Done. I generated the code in LM Code.".to_string()
    } else {
        collapsed
    };

    if final_text.chars().count() > MAX_SPOKEN_CHARS {
        let truncated: String = final_text.chars().take(MAX_SPOKEN_CHARS).collect();
        if let Some(boundary) = truncated.rfind(['.', '!', '?']) {
            if boundary > 80 {
                final_text = truncated[..=boundary].trim().to_string();
            } else {
                final_text = format!("{}…", truncated.trim());
            }
        } else {
            final_text = format!("{}…", truncated.trim());
        }
    }

    final_text
}

fn find_on_path(bin: &str) -> Option<PathBuf> {
    if bin.trim().is_empty() {
        return None;
    }
    let path = Path::new(bin.trim());
    if path.is_absolute() {
        return path.is_file().then(|| path.to_path_buf());
    }
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(bin.trim());
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let exe = dir.join(format!("{}.exe", bin.trim()));
            if exe.is_file() {
                return Some(exe);
            }
        }
    }
    None
}

pub fn detect_recorder_tool() -> Option<String> {
    #[cfg(target_os = "linux")]
    let candidates = ["pw-record", "arecord", "rec", "ffmpeg"];
    #[cfg(target_os = "macos")]
    let candidates = ["rec", "ffmpeg"];
    #[cfg(target_os = "windows")]
    let candidates = ["ffmpeg"];
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    let candidates: [&str; 0] = [];

    for tool in candidates {
        if find_on_path(tool).is_some() {
            return Some(tool.to_string());
        }
    }
    None
}

pub fn detect_tts_tool() -> Option<String> {
    #[cfg(target_os = "linux")]
    let candidates = ["spd-say", "espeak-ng", "espeak", "piper"];
    #[cfg(target_os = "macos")]
    let candidates = ["say"];
    #[cfg(target_os = "windows")]
    let candidates = ["powershell"];
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    let candidates: [&str; 0] = [];

    for tool in candidates {
        if find_on_path(tool).is_some() {
            return Some(tool.to_string());
        }
    }
    None
}

pub fn detect_local_whisper_bin(custom: &str) -> Option<PathBuf> {
    if !custom.trim().is_empty() {
        return find_on_path(custom.trim());
    }
    for bin in ["whisper-cli", "whisper-cpp", "faster-whisper", "whisper"] {
        if let Some(path) = find_on_path(bin) {
            return Some(path);
        }
    }
    None
}

/// Path to the local Unix domain socket used for `<5 ms` background hotkey triggers.
pub fn voice_socket_path(data_dir: &Path) -> PathBuf {
    #[cfg(unix)]
    {
        if let Some(runtime_dir) = std::env::var_os("XDG_RUNTIME_DIR") {
            let dir = PathBuf::from(runtime_dir);
            if dir.is_dir() {
                return dir.join("locallm-voice.sock");
            }
        }
    }
    data_dir.join("locallm-voice.sock")
}

/// Fast synchronous trigger client used by CLI flags (`lm-code --voice-toggle`)
/// before starting GTK/WebKit.
#[cfg(unix)]
pub fn send_socket_trigger(socket_path: &Path, command: &str) -> Result<String, String> {
    use std::io::{Read, Write};
    use std::os::unix::net::UnixStream;

    let mut stream = UnixStream::connect(socket_path).map_err(|error| {
        format!(
            "LM Code voice daemon is not listening at {}: {error}",
            socket_path.display()
        )
    })?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    stream
        .write_all(format!("{}\n", command.trim()).as_bytes())
        .map_err(|error| format!("Failed sending voice command: {error}"))?;
    let _ = stream.shutdown(std::net::Shutdown::Write);
    let mut reply = String::new();
    let _ = stream.read_to_string(&mut reply);
    Ok(reply.trim().to_string())
}

#[cfg(not(unix))]
pub fn send_socket_trigger(_socket_path: &Path, _command: &str) -> Result<String, String> {
    Err("Unix trigger socket is only available on Unix platforms.".into())
}

/// Try to deliver `--voice-*` CLI flags to an already-running background daemon
/// BEFORE initializing Tauri GUI. Returns `Some(exit_code)` if handled.
pub fn try_handle_cli_trigger_args(args: &[String]) -> Option<i32> {
    let command = parse_cli_voice_command(args)?;
    #[cfg(unix)]
    {
        let fallback_dir = std::env::var_os("HOME")
            .map(|h| PathBuf::from(h).join(".local/share/app.locallm.desktop"))
            .unwrap_or_else(|| PathBuf::from("/tmp"));
        let sock = voice_socket_path(&fallback_dir);
        if sock.exists() {
            if let Ok(resp) = send_socket_trigger(&sock, &command) {
                if !resp.is_empty() {
                    println!("{resp}");
                }
                return Some(0);
            }
        }
    }
    let _ = command;
    None
}

pub fn parse_cli_voice_command(args: &[String]) -> Option<String> {
    let mut iter = args.iter().skip(1);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--voice-toggle" => return Some("toggle".into()),
            "--voice-start" => return Some("start".into()),
            "--voice-stop" => return Some("stop".into()),
            "--voice-status" => return Some("status".into()),
            "--voice-prompt" => {
                if let Some(text) = iter.next() {
                    let clean = text.trim();
                    if !clean.is_empty() {
                        return Some(format!("prompt:{clean}"));
                    }
                }
            }
            other => {
                if let Some(text) = other.strip_prefix("--voice-prompt=") {
                    let clean = text.trim();
                    if !clean.is_empty() {
                        return Some(format!("prompt:{clean}"));
                    }
                }
            }
        }
    }
    None
}

pub struct VoiceAgentManager {
    state: Mutex<VoiceStateSnapshot>,
    record_stop: Mutex<Option<tokio::sync::watch::Sender<bool>>>,
    tts_cancel: Mutex<Option<tokio::sync::watch::Sender<bool>>>,
    abort_capture: std::sync::atomic::AtomicBool,
    op_lock: tokio::sync::Mutex<()>,
}

impl Default for VoiceAgentManager {
    fn default() -> Self {
        Self {
            state: Mutex::new(VoiceStateSnapshot::default()),
            record_stop: Mutex::new(None),
            tts_cancel: Mutex::new(None),
            abort_capture: std::sync::atomic::AtomicBool::new(false),
            op_lock: tokio::sync::Mutex::new(()),
        }
    }
}

impl VoiceAgentManager {
    pub fn snapshot(&self) -> VoiceStateSnapshot {
        self.state
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    pub fn update_state(
        &self,
        app: Option<&AppHandle>,
        mutator: impl FnOnce(&mut VoiceStateSnapshot),
    ) -> VoiceStateSnapshot {
        let next = {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            mutator(&mut guard);
            guard.updated_at = crate::store::now();
            guard.clone()
        };
        if let Some(handle) = app {
            let _ = handle.emit(VOICE_STATE_EVENT, &next);
        }
        next
    }

    pub fn stop_recording_signal(&self) -> bool {
        if let Ok(mut guard) = self.record_stop.lock() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(true);
                return true;
            }
        }
        false
    }

    pub fn stop_tts(&self) {
        if let Ok(mut guard) = self.tts_cancel.lock() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(true);
            }
        }
    }

    pub fn abort_capture_requested(&self) -> bool {
        self.abort_capture.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn stop_all(&self, app: Option<&AppHandle>) -> VoiceStateSnapshot {
        self.abort_capture
            .store(true, std::sync::atomic::Ordering::SeqCst);
        self.stop_recording_signal();
        self.stop_tts();
        self.update_state(app, |s| {
            s.phase = VoicePhase::Idle;
            s.audio_level = 0.0;
        })
    }

    /// Atomically transition from Idle/Error into Listening so rapid hotkey
    /// double-presses never spawn overlapping audio recorders.
    pub fn try_begin_listening(
        &self,
        app: Option<&AppHandle>,
        harness: HarnessKind,
    ) -> bool {
        let next = {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if !matches!(guard.phase, VoicePhase::Idle | VoicePhase::Error) {
                return false;
            }
            self.abort_capture
                .store(false, std::sync::atomic::Ordering::SeqCst);
            guard.phase = VoicePhase::Listening;
            guard.active_harness = harness;
            guard.audio_level = 0.0;
            guard.error = None;
            guard.updated_at = crate::store::now();
            guard.clone()
        };
        if let Some(handle) = app {
            let _ = handle.emit(VOICE_STATE_EVENT, &next);
        }
        true
    }
}

/// Parse `pactl list sources` output into clean user-selectable microphones,
/// skipping monitor loopback sinks.
pub fn parse_pactl_sources(output: &str, default_name: Option<&str>) -> Vec<AudioInputDevice> {
    let mut devices = Vec::new();
    let mut current_name: Option<String> = None;
    let mut current_desc: Option<String> = None;

    let flush = |name: Option<String>, desc: Option<String>, out: &mut Vec<AudioInputDevice>| {
        if let Some(id) = name {
            if !id.ends_with(".monitor") && !id.is_empty() {
                let label = desc.filter(|d| !d.is_empty()).unwrap_or_else(|| id.clone());
                let is_default = default_name.is_some_and(|def| def == id);
                out.push(AudioInputDevice {
                    id,
                    label,
                    is_default,
                });
            }
        }
    };

    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("Source #") {
            flush(current_name.take(), current_desc.take(), &mut devices);
        } else if let Some(rest) = trimmed.strip_prefix("Name:") {
            current_name = Some(rest.trim().to_string());
        } else if let Some(rest) = trimmed.strip_prefix("Description:") {
            current_desc = Some(rest.trim().to_string());
        }
    }
    flush(current_name, current_desc, &mut devices);
    devices
}

pub fn discover_audio_inputs() -> Vec<AudioInputDevice> {
    let mut list = vec![AudioInputDevice {
        id: String::new(),
        label: "System default microphone".into(),
        is_default: true,
    }];
    #[cfg(target_os = "linux")]
    {
        if find_on_path("pactl").is_some() {
            let default_source = std::process::Command::new("pactl")
                .args(["get-default-source"])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .filter(|s| !s.is_empty());
            if let Ok(output) = std::process::Command::new("pactl")
                .args(["list", "sources"])
                .output()
            {
                if output.status.success() {
                    let parsed = parse_pactl_sources(
                        &String::from_utf8_lossy(&output.stdout),
                        default_source.as_deref(),
                    );
                    list.extend(parsed);
                }
            }
        }
    }
    list
}

/// Start listening on the local Unix domain socket for background hotkey commands.
#[cfg(unix)]
pub fn start_trigger_listener(app: AppHandle, socket_path: PathBuf) {
    tauri::async_runtime::spawn(async move {
        use std::os::unix::fs::PermissionsExt;
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        use tokio::net::UnixListener;

        if let Some(parent) = socket_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::remove_file(&socket_path);
        let listener = match UnixListener::bind(&socket_path) {
            Ok(listener) => listener,
            Err(error) => {
                eprintln!(
                    "Could not bind voice trigger socket {}: {error}",
                    socket_path.display()
                );
                return;
            }
        };
        if let Err(error) =
            std::fs::set_permissions(&socket_path, std::fs::Permissions::from_mode(0o600))
        {
            eprintln!("Could not secure voice socket permissions: {error}");
        }

        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                continue;
            };
            let app_clone = app.clone();
            tokio::spawn(async move {
                let (reader_half, mut writer_half) = stream.split();
                let mut reader = BufReader::new(reader_half.take(4096));
                let mut line = String::new();
                if let Ok(Ok(_)) =
                    tokio::time::timeout(Duration::from_secs(2), reader.read_line(&mut line)).await
                {
                    let response = handle_trigger_command(&app_clone, line.trim()).await;
                    let _ = writer_half
                        .write_all(format!("{response}\n").as_bytes())
                        .await;
                }
            });
        }
    });
}

#[cfg(not(unix))]
pub fn start_trigger_listener(_app: AppHandle, _socket_path: PathBuf) {}

pub async fn handle_trigger_command(app: &AppHandle, command: &str) -> String {
    let trimmed = command.trim();
    if trimmed == "status" {
        let state = app.state::<AppState>();
        return serde_json::to_string(&state.voice_agent.snapshot()).unwrap_or_default();
    }
    if trimmed == "stop" {
        let state = app.state::<AppState>();
        cancel_active_voice_turn(&state);
        state.voice_agent.stop_all(Some(app));
        return "stopped".into();
    }
    if let Some(prompt) = trimmed.strip_prefix("prompt:") {
        let prompt = prompt.trim().to_string();
        if !prompt.is_empty() {
            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                let state = app_clone.state::<AppState>();
                let _ = process_voice_transcript(&state, Some(&app_clone), &prompt).await;
            });
            return "accepted".into();
        }
    }
    if trimmed == "toggle" || trimmed == "start" {
        let state = app.state::<AppState>();
        let current_phase = state.voice_agent.snapshot().phase;
        if trimmed == "toggle" && current_phase == VoicePhase::Listening {
            state.voice_agent.stop_recording_signal();
            return "finishing".into();
        }
        if trimmed == "toggle"
            && matches!(current_phase, VoicePhase::Speaking | VoicePhase::Thinking)
        {
            cancel_active_voice_turn(&state);
            state.voice_agent.stop_all(Some(app));
            return "cancelled".into();
        }
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            let state = app_clone.state::<AppState>();
            let _ = run_native_voice_capture_cycle(&state, Some(&app_clone)).await;
        });
        return "listening".into();
    }
    "unknown".into()
}

pub fn send_desktop_notification(title: &str, body: &str) {
    #[cfg(target_os = "linux")]
    {
        if find_on_path("notify-send").is_some() {
            let _ = std::process::Command::new("notify-send")
                .args(["-a", "LM Code Voice", "-t", "4500", title, body])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn();
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (title, body);
    }
}

async fn capture_native_wav(
    state: &AppState,
    app: Option<&AppHandle>,
    config: &VoiceAgentConfig,
) -> Result<Vec<u8>, String> {
    let recorder = detect_recorder_tool().ok_or_else(|| {
        "No system audio recorder found (`pw-record`, `arecord`, `rec`, or `ffmpeg`). Install pipewire-utils/alsa-utils or use the in-app microphone button.".to_string()
    })?;

    let mic = config.microphone.trim();
    let mut cmd = match recorder.as_str() {
        "pw-record" => {
            let mut c = Command::new("pw-record");
            if !mic.is_empty() {
                c.args(["--target", mic]);
            }
            c.args(["--format", "s16", "--rate", "16000", "--channels", "1", "-"]);
            c
        }
        "arecord" => {
            let mut c = Command::new("arecord");
            if !mic.is_empty() {
                c.args(["-D", mic]);
            }
            c.args(["-f", "S16_LE", "-r", "16000", "-c", "1", "-t", "raw", "-q", "-"]);
            c
        }
        "rec" => {
            let mut c = Command::new("rec");
            c.args(["-q", "-r", "16000", "-c", "1", "-b", "16", "-e", "signed-integer", "-t", "raw", "-"]);
            c
        }
        _ => {
            let mut c = Command::new("ffmpeg");
            #[cfg(target_os = "macos")]
            c.args(["-f", "avfoundation", "-i", ":0"]);
            #[cfg(target_os = "windows")]
            c.args(["-f", "dshow", "-i", "audio=default"]);
            #[cfg(target_os = "linux")]
            c.args(["-f", "pulse", "-i", "default"]);
            c.args(["-ac", "1", "-ar", "16000", "-f", "s16le", "-loglevel", "quiet", "pipe:1"]);
            c
        }
    };
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut wrapped = CommandWrap::from(cmd);
    wrapped.wrap(KillOnDrop);
    #[cfg(unix)]
    wrapped.wrap(process_wrap::tokio::ProcessGroup::leader());
    #[cfg(windows)]
    {
        wrapped.wrap(process_wrap::tokio::CreationFlags(
            windows::Win32::System::Threading::CREATE_NO_WINDOW,
        ));
        wrapped.wrap(process_wrap::tokio::JobObject);
    }

    let mut child = wrapped
        .spawn()
        .map_err(|error| format!("Could not start audio recorder `{recorder}`: {error}"))?;
    let mut stdout = child
        .stdout()
        .take()
        .ok_or("Audio recorder stdout pipe unavailable.")?;

    let (stop_tx, mut stop_rx) = tokio::sync::watch::channel(false);
    if let Ok(mut guard) = state.voice_agent.record_stop.lock() {
        *guard = Some(stop_tx);
    }

    let mut detector = SilenceDetector::new(config.silence_timeout_ms, config.max_record_seconds);
    let mut all_samples: Vec<i16> = Vec::with_capacity(SAMPLE_RATE as usize * 8);
    // 100 ms chunks at 16 kHz mono 16-bit = 3200 bytes
    let mut buf = [0u8; 3200];

    loop {
        let read_res = tokio::select! {
            biased;
            _ = stop_rx.changed() => {
                let _ = child.start_kill();
                break;
            }
            res = stdout.read(&mut buf) => res,
        };
        match read_res {
            Ok(0) => break,
            Ok(n) => {
                let even = n - (n % 2);
                let mut frame = Vec::with_capacity(even / 2);
                for pair in buf[..even].chunks_exact(2) {
                    frame.push(i16::from_le_bytes([pair[0], pair[1]]));
                }
                let frame_ms = ((frame.len() as u64) * 1000) / u64::from(SAMPLE_RATE);
                let (level, should_stop) = detector.feed(&frame, frame_ms.max(1));
                all_samples.extend_from_slice(&frame);
                state.voice_agent.update_state(app, |s| {
                    s.audio_level = level;
                });
                if should_stop {
                    let _ = child.start_kill();
                    break;
                }
            }
            Err(_) => {
                let _ = child.start_kill();
                break;
            }
        }
    }

    let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
    if let Ok(mut guard) = state.voice_agent.record_stop.lock() {
        *guard = None;
    }

    if state.voice_agent.abort_capture_requested() {
        return Err("Voice capture cancelled.".into());
    }
    if all_samples.len() < (SAMPLE_RATE as usize / 5) {
        return Err("No speech was captured.".into());
    }
    Ok(encode_wav_pcm16(&all_samples, SAMPLE_RATE))
}

fn resolve_cloud_key_and_base(
    state: &AppState,
    config: &VoiceAgentConfig,
    for_gemini: bool,
) -> Option<(String, String)> {
    // 1. User-selected provider from LM Code's encrypted vault
    if let Ok(store) = state.database() {
        if let Ok(providers) = store.providers() {
            let candidate = config
                .stt_provider_id
                .as_deref()
                .and_then(|id| providers.iter().find(|p| p.id == id))
                .or_else(|| {
                    providers.iter().find(|p| {
                        let url = p.base_url.to_ascii_lowercase();
                        if for_gemini {
                            url.contains("generativelanguage.googleapis.com")
                        } else {
                            url.contains("api.openai.com")
                        }
                    })
                });
            if let Some(provider) = candidate {
                if let Ok(Some(bytes)) = state
                    .daytona_vault
                    .load(&crate::providers::credential_id(&provider.id))
                {
                    if let Ok(key) = String::from_utf8(bytes) {
                        let key = key.trim().to_string();
                        if !key.is_empty() {
                            return Some((key, provider.base_url.trim_end_matches('/').to_string()));
                        }
                    }
                }
            }
        }
    }

    // 2. Standard environment variables
    if for_gemini {
        for var in ["GEMINI_API_KEY", "GOOGLE_API_KEY"] {
            if let Ok(key) = std::env::var(var) {
                if !key.trim().is_empty() {
                    return Some((
                        key.trim().to_string(),
                        "https://generativelanguage.googleapis.com/v1beta".into(),
                    ));
                }
            }
        }
    } else if let Ok(key) = std::env::var("OPENAI_API_KEY") {
        if !key.trim().is_empty() {
            return Some((key.trim().to_string(), "https://api.openai.com/v1".into()));
        }
    }
    None
}

async fn transcribe_local_whisper(
    config: &VoiceAgentConfig,
    wav_bytes: &[u8],
) -> Result<String, String> {
    let bin = detect_local_whisper_bin(&config.whisper_executable).ok_or_else(|| {
        "Local Whisper CLI (`whisper-cli` or `whisper`) was not found on PATH.".to_string()
    })?;
    let temp = tempfile::tempdir().map_err(|e| format!("Temp dir error: {e}"))?;
    let wav_path = temp.path().join("voice.wav");
    std::fs::write(&wav_path, wav_bytes).map_err(|e| format!("Could not write WAV: {e}"))?;

    let bin_name = bin
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let lang = config.speech_language.trim();
    let explicit_lang = (!lang.is_empty() && !lang.eq_ignore_ascii_case("auto")).then_some(lang);
    let mut cmd = Command::new(&bin);
    if bin_name.contains("whisper-cli") || bin_name.contains("whisper-cpp") {
        if config.whisper_model_path.trim().is_empty() {
            return Err("Set your Whisper GGUF/GGML model path in Settings → Voice Agent.".into());
        }
        cmd.args([
            "-m",
            config.whisper_model_path.trim(),
            "-f",
            &wav_path.to_string_lossy(),
            "--no-timestamps",
            "-nt",
        ]);
        if let Some(l) = explicit_lang {
            cmd.args(["-l", l]);
        }
    } else {
        cmd.args([
            &wav_path.to_string_lossy(),
            "--output_format",
            "txt",
            "--output_dir",
            &temp.path().to_string_lossy(),
        ]);
        if !config.whisper_model_path.trim().is_empty() {
            cmd.args(["--model", config.whisper_model_path.trim()]);
        }
        if let Some(l) = explicit_lang {
            cmd.args(["--language", l]);
        }
    }

    let output = tokio::time::timeout(Duration::from_secs(60), cmd.output())
        .await
        .map_err(|_| "Local Whisper transcription timed out.".to_string())?
        .map_err(|e| format!("Could not run local Whisper: {e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("Local Whisper failed: {err}"));
    }
    let txt_file = temp.path().join("voice.txt");
    let raw = if txt_file.is_file() {
        std::fs::read_to_string(&txt_file).unwrap_or_default()
    } else {
        String::from_utf8_lossy(&output.stdout).into_owned()
    };
    let text = raw.trim().to_string();
    if text.is_empty() {
        Err("Local Whisper returned an empty transcript.".into())
    } else {
        Ok(text)
    }
}

async fn transcribe_openai_whisper(
    state: &AppState,
    config: &VoiceAgentConfig,
    wav_bytes: &[u8],
) -> Result<String, String> {
    let (api_key, base_url) = resolve_cloud_key_and_base(state, config, false).ok_or_else(|| {
        "OpenAI Whisper STT requires an OpenAI API provider in Models & runtime or OPENAI_API_KEY."
            .to_string()
    })?;
    if state.database()?.setting::<bool>("offline_mode")?
        && !crate::providers::is_loopback_base_url(&base_url)
    {
        return Err("Offline mode is enabled: remote speech-to-text is disabled.".into());
    }
    let endpoint = if base_url.ends_with("/v1") {
        format!("{base_url}/audio/transcriptions")
    } else {
        format!("{base_url}/v1/audio/transcriptions")
    };
    let part = reqwest::multipart::Part::bytes(wav_bytes.to_vec())
        .file_name("voice.wav")
        .mime_str("audio/wav")
        .map_err(|e| e.to_string())?;
    let mut form = reqwest::multipart::Form::new()
        .text("model", "whisper-1")
        .part("file", part);
    let lang = config.speech_language.trim();
    if !lang.is_empty() && !lang.eq_ignore_ascii_case("auto") {
        form = form.text("language", lang.to_string());
    }
    let client = crate::providers::client_for_url(&base_url)?;
    let resp = client
        .post(&endpoint)
        .timeout(Duration::from_secs(45))
        .bearer_auth(api_key)
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("OpenAI Whisper request failed: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("OpenAI Whisper returned {status}: {body}"));
    }
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Whisper JSON response: {e}"))?;
    let text = val
        .get("text")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .trim()
        .to_string();
    if text.is_empty() {
        Err("OpenAI Whisper returned an empty transcript.".into())
    } else {
        Ok(text)
    }
}

async fn transcribe_gemini_audio(
    state: &AppState,
    config: &VoiceAgentConfig,
    wav_bytes: &[u8],
) -> Result<String, String> {
    if state.database()?.setting::<bool>("offline_mode")? {
        return Err("Offline mode is enabled: remote speech-to-text is disabled.".into());
    }
    let (api_key, _base) = resolve_cloud_key_and_base(state, config, true).ok_or_else(|| {
        "Gemini Audio STT requires a Gemini API key (GEMINI_API_KEY) or configured Gemini provider."
            .to_string()
    })?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(wav_bytes);
    let endpoint = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
    let lang = config.speech_language.trim();
    let prompt_text = if !lang.is_empty() && !lang.eq_ignore_ascii_case("auto") {
        format!(
            "Transcribe the user's spoken request verbatim in language `{lang}`. Return only the transcript text with no commentary."
        )
    } else {
        "Transcribe the user's spoken request verbatim. Return only the transcript text with no commentary.".to_string()
    };
    let body = json!({
        "contents": [{
            "parts": [
                { "text": prompt_text },
                { "inline_data": { "mime_type": "audio/wav", "data": b64 } }
            ]
        }]
    });
    let client = crate::http_client::model_provider()?;
    let resp = client
        .post(endpoint)
        .timeout(Duration::from_secs(45))
        .header("x-goog-api-key", api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Gemini Audio STT request failed: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let err_body = resp.text().await.unwrap_or_default();
        return Err(format!("Gemini Audio STT returned {status}: {err_body}"));
    }
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Gemini STT JSON: {e}"))?;
    let text = val
        .pointer("/candidates/0/content/parts/0/text")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .trim()
        .to_string();
    if text.is_empty() {
        Err("Gemini Audio returned an empty transcript.".into())
    } else {
        Ok(text)
    }
}

async fn transcribe_custom_command(
    config: &VoiceAgentConfig,
    wav_bytes: &[u8],
) -> Result<String, String> {
    let template = config.custom_stt_command.trim();
    if template.is_empty() {
        return Err("Enter a custom STT command in Settings → Voice Agent (use {audio} for the WAV path).".into());
    }
    let tokens: Vec<&str> = template.split_whitespace().collect();
    if tokens.is_empty() {
        return Err("Custom STT command is empty.".into());
    }
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let wav_path = temp.path().join("voice.wav");
    std::fs::write(&wav_path, wav_bytes).map_err(|e| e.to_string())?;
    let wav_str = wav_path.to_string_lossy().into_owned();

    let mut cmd = Command::new(tokens[0]);
    for arg in &tokens[1..] {
        cmd.arg(arg.replace("{audio}", &wav_str));
    }
    let output = tokio::time::timeout(Duration::from_secs(45), cmd.output())
        .await
        .map_err(|_| "Custom STT command timed out.".to_string())?
        .map_err(|e| format!("Could not run custom STT command: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("Custom STT command failed: {stderr}"));
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() {
        Err("Custom STT command produced empty output.".into())
    } else {
        Ok(text)
    }
}

pub async fn transcribe_wav(
    state: &AppState,
    config: &VoiceAgentConfig,
    wav_bytes: &[u8],
) -> Result<String, String> {
    match config.stt_backend {
        SttBackend::LocalWhisper => transcribe_local_whisper(config, wav_bytes).await,
        SttBackend::OpenAiWhisper => transcribe_openai_whisper(state, config, wav_bytes).await,
        SttBackend::GeminiAudio => transcribe_gemini_audio(state, config, wav_bytes).await,
        SttBackend::CustomCommand => transcribe_custom_command(config, wav_bytes).await,
        SttBackend::Browser => Err(
            "Browser Speech Recognition only runs inside the open window. Choose Local Whisper, OpenAI Whisper, Gemini Audio, or Custom STT for headless background dictation.".into(),
        ),
        SttBackend::Auto => {
            if detect_local_whisper_bin(&config.whisper_executable).is_some()
                && (!config.whisper_model_path.trim().is_empty()
                    || !detect_local_whisper_bin(&config.whisper_executable)
                        .as_deref()
                        .and_then(|p| p.file_name())
                        .and_then(|n| n.to_str())
                        .unwrap_or_default()
                        .contains("whisper-cli"))
            {
                return transcribe_local_whisper(config, wav_bytes).await;
            }
            if resolve_cloud_key_and_base(state, config, false).is_some() {
                return transcribe_openai_whisper(state, config, wav_bytes).await;
            }
            if resolve_cloud_key_and_base(state, config, true).is_some() {
                return transcribe_gemini_audio(state, config, wav_bytes).await;
            }
            if !config.custom_stt_command.trim().is_empty() {
                return transcribe_custom_command(config, wav_bytes).await;
            }
            Err("No speech-to-text backend is ready yet. Install `whisper` / `whisper-cli`, set GEMINI_API_KEY or OPENAI_API_KEY, or add a custom STT command in Settings → Voice Agent.".into())
        }
    }
}

pub async fn speak_text(state: &AppState, config: &VoiceAgentConfig, text: &str) {
    if !config.speak_replies || config.tts_backend == TtsBackend::Off || text.trim().is_empty() {
        return;
    }
    let spoken = format_spoken_summary(text);
    if spoken.is_empty() {
        return;
    }
    let Some(tool) = detect_tts_tool() else {
        return;
    };

    let mut cmd = match tool.as_str() {
        "spd-say" => {
            let mut c = Command::new("spd-say");
            c.arg("-w");
            if config.tts_rate != 0 {
                c.args(["-r", &config.tts_rate.to_string()]);
            }
            if !config.tts_voice.trim().is_empty() {
                c.args(["-t", config.tts_voice.trim()]);
            }
            c.arg("--").arg(&spoken);
            c
        }
        "espeak-ng" | "espeak" => {
            let mut c = Command::new(&tool);
            if !config.tts_voice.trim().is_empty() {
                c.args(["-v", config.tts_voice.trim()]);
            }
            c.arg("--").arg(&spoken);
            c
        }
        "say" => {
            let mut c = Command::new("say");
            if !config.tts_voice.trim().is_empty() {
                c.args(["-v", config.tts_voice.trim()]);
            }
            c.arg(&spoken);
            c
        }
        _ => return,
    };
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    let mut wrapped = CommandWrap::from(cmd);
    wrapped.wrap(KillOnDrop);
    #[cfg(unix)]
    wrapped.wrap(process_wrap::tokio::ProcessGroup::leader());
    let Ok(mut child) = wrapped.spawn() else {
        return;
    };
    let (cancel_tx, mut cancel_rx) = tokio::sync::watch::channel(false);
    if let Ok(mut guard) = state.voice_agent.tts_cancel.lock() {
        *guard = Some(cancel_tx);
    }
    tokio::select! {
        biased;
        _ = cancel_rx.changed() => {
            let _ = child.start_kill();
            let _ = child.wait().await;
        }
        _ = child.wait() => {}
    }
    if let Ok(mut guard) = state.voice_agent.tts_cancel.lock() {
        *guard = None;
    }
}

fn ensure_voice_conversation(
    store: &Store,
    config: &mut VoiceAgentConfig,
) -> Result<String, String> {
    if let Some(id) = config.voice_conversation_id.as_deref() {
        if !id.trim().is_empty() && store.conversation_exists(id)? {
            return Ok(id.to_string());
        }
    }
    let conv = store.create_conversation()?;
    let _ = store.rename_conversation(&conv.id, "Voice Agent");
    let _ = crate::workspace_ui::file_task(store, &conv.id, None);
    config.voice_conversation_id = Some(conv.id.clone());
    let _ = save_config(store, config);
    Ok(conv.id)
}

/// Process a recognized spoken transcript: run fast local desktop actions when
/// matched, otherwise dispatch to the active external harness (Antigravity /
/// Codex / Claude Code) and optionally speak + notify the reply.
pub async fn process_voice_transcript(
    state: &AppState,
    app: Option<&AppHandle>,
    transcript: &str,
) -> Result<VoiceStateSnapshot, String> {
    let _guard = state.voice_agent.op_lock.lock().await;
    state.voice_agent.stop_tts();

    let clean = transcript.trim();
    if clean.is_empty() {
        return Err("Transcript is empty.".into());
    }

    let (mut config, default_harness) = {
        let store = state.database()?;
        (
            load_config(&store)?,
            external_harnesses::default_harness_kind(&store)?,
        )
    };

    let processed = if config.remove_filler_words {
        strip_filler_words(clean)
    } else {
        clean.to_string()
    };
    let clean = processed.as_str();

    state.voice_agent.update_state(app, |s| {
        s.phase = VoicePhase::Thinking;
        s.active_harness = default_harness;
        s.audio_level = 0.0;
        s.last_transcript = clean.to_string();
        s.error = None;
    });

    // 1. Safe desktop quick actions (YouTube, URLs, app launch, harness switch, window control)
    if config.allow_desktop_actions {
        if let Some(intent) = parse_desktop_intent(clean, &config.custom_apps) {
            let outcome = match intent {
                DesktopIntent::CancelActive => {
                    state.voice_agent.stop_all(app);
                    Ok(("Cancelled".into(), "Stopped.".into()))
                }
                DesktopIntent::ShowWindow => {
                    if let Some(handle) = app {
                        if let Some(window) = handle.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                        }
                    }
                    Ok(("Showed LM Code".into(), "Opening LM Code.".into()))
                }
                DesktopIntent::HideWindow => {
                    if let Some(handle) = app {
                        if let Some(window) = handle.get_webview_window("main") {
                            let _ = window.hide();
                        }
                    }
                    Ok(("Hid LM Code".into(), "Running in the background.".into()))
                }
                DesktopIntent::SwitchHarness { harness } => {
                    let store = state.database()?;
                    let mut hcfg = external_harnesses::load_config(&store)?;
                    hcfg.default_harness = harness.id().to_string();
                    external_harnesses::save_config(&store, &hcfg)?;
                    Ok((
                        format!("Switched to {}", harness.display_name()),
                        format!("Default harness set to {}.", harness.display_name()),
                    ))
                }
                DesktopIntent::OpenUrl { label, url } => open_url(&url).map(|_| {
                    (
                        format!("Opened {label}"),
                        format!("Opening {label}."),
                    )
                }),
                DesktopIntent::LaunchApp { query } => {
                    launch_app(&query, &config.custom_apps).map(|name| {
                        (
                            format!("Launched {name}"),
                            format!("Launching {name}."),
                        )
                    })
                }
            };

            return match outcome {
                Ok((action, reply)) => {
                    let updated_harness = state
                        .database()
                        .ok()
                        .and_then(|store| external_harnesses::default_harness_kind(&store).ok())
                        .unwrap_or(default_harness);
                    if config.desktop_notifications {
                        send_desktop_notification("LM Code Voice", &reply);
                    }
                    state.voice_agent.update_state(app, |s| {
                        s.phase = VoicePhase::Speaking;
                        s.active_harness = updated_harness;
                        s.last_action = Some(action.clone());
                        s.last_reply = reply.clone();
                    });
                    speak_text(state, &config, &reply).await;
                    let final_snap = state.voice_agent.update_state(app, |s| {
                        s.phase = VoicePhase::Idle;
                    });
                    Ok(final_snap)
                }
                Err(error) => {
                    if config.desktop_notifications {
                        send_desktop_notification("LM Code Voice", &error);
                    }
                    state.voice_agent.update_state(app, |s| {
                        s.phase = VoicePhase::Error;
                        s.error = Some(error.clone());
                    });
                    Err(error)
                }
            };
        }
    }

    // 2. Route to the active harness (Antigravity / Codex / Claude Code / LM Code)
    let conversation_id = {
        let store = state.database()?;
        ensure_voice_conversation(&store, &mut config)?
    };
    let effective = {
        let store = state.database()?;
        external_harnesses::effective_harness(&store, &conversation_id)?
    };

    state.voice_agent.update_state(app, |s| {
        s.active_harness = effective;
        s.conversation_id = Some(conversation_id.clone());
        s.last_action = Some(format!("Routed to {}", effective.display_name()));
    });

    if config.desktop_notifications {
        send_desktop_notification(
            &format!("LM Code → {}", effective.display_name()),
            clean,
        );
    }

    match crate::chat::run_background_prompt(state, conversation_id.clone(), clean.to_string()).await
    {
        Ok(reply) => {
            let spoken = format_spoken_summary(&reply);
            if config.desktop_notifications {
                send_desktop_notification(effective.display_name(), &spoken);
            }
            state.voice_agent.update_state(app, |s| {
                s.phase = VoicePhase::Speaking;
                s.last_reply = reply.clone();
                s.error = None;
            });
            speak_text(state, &config, &spoken).await;
            let final_snap = state.voice_agent.update_state(app, |s| {
                s.phase = VoicePhase::Idle;
            });
            Ok(final_snap)
        }
        Err(error) => {
            if config.desktop_notifications {
                send_desktop_notification("LM Code Voice Error", &error);
            }
            state.voice_agent.update_state(app, |s| {
                s.phase = VoicePhase::Error;
                s.error = Some(error.clone());
            });
            Err(error)
        }
    }
}

pub async fn run_native_voice_capture_cycle(
    state: &AppState,
    app: Option<&AppHandle>,
) -> Result<VoiceStateSnapshot, String> {
    let (config, default_harness) = {
        let store = state.database()?;
        (
            load_config(&store)?,
            external_harnesses::default_harness_kind(&store)?,
        )
    };
    if !config.enabled {
        return Err("Voice Agent is disabled in Settings → Voice Agent.".into());
    }
    state.voice_agent.stop_tts();
    if !state
        .voice_agent
        .try_begin_listening(app, default_harness)
    {
        return Ok(state.voice_agent.snapshot());
    }
    if config.desktop_notifications {
        send_desktop_notification(
            "LM Code Voice Listening",
            &format!("Speak now ({})…", default_harness.display_name()),
        );
    }

    let wav_bytes = match capture_native_wav(state, app, &config).await {
        Ok(bytes) => bytes,
        Err(error) => {
            if state.voice_agent.abort_capture_requested() {
                state.voice_agent.update_state(app, |s| {
                    s.phase = VoicePhase::Idle;
                    s.audio_level = 0.0;
                    s.error = None;
                });
                return Ok(state.voice_agent.snapshot());
            }
            state.voice_agent.update_state(app, |s| {
                s.phase = VoicePhase::Error;
                s.audio_level = 0.0;
                s.error = Some(error.clone());
            });
            return Err(error);
        }
    };

    state.voice_agent.update_state(app, |s| {
        s.phase = VoicePhase::Transcribing;
        s.audio_level = 0.0;
    });

    let transcript = match transcribe_wav(state, &config, &wav_bytes).await {
        Ok(text) => text,
        Err(error) => {
            if config.desktop_notifications {
                send_desktop_notification("LM Code Voice STT", &error);
            }
            state.voice_agent.update_state(app, |s| {
                s.phase = VoicePhase::Error;
                s.error = Some(error.clone());
            });
            return Err(error);
        }
    };

    process_voice_transcript(state, app, &transcript).await
}

fn trigger_script_path() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/bin/locallm-voice-trigger"))
}

/// Write a fast desktop global-shortcut trigger script and (on KDE Plasma 6)
/// register the hotkey in `kglobalshortcutsrc` so pressing it wakes the
/// background Voice Agent even on Wayland.
pub fn install_desktop_shortcut(
    data_dir: &Path,
    hotkey: &str,
) -> Result<VoiceShortcutInstallResult, String> {
    let clean_hotkey = hotkey.trim();
    if clean_hotkey.is_empty() || clean_hotkey.chars().any(char::is_control) {
        return Err("Invalid hotkey.".into());
    }
    let _sock = voice_socket_path(data_dir);
    let current_exe = std::env::current_exe()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| "locallm".into());

    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        let script_path = trigger_script_path()
            .ok_or("HOME directory is unavailable for installing shortcut script.")?;
        if let Some(parent) = script_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create ~/.local/bin: {e}"))?;
        }
        let quoted_data_dir = data_dir.to_string_lossy().replace('\'', "'\"'\"'");
        let script = format!(
            "#!/bin/sh\nDATA_DIR='{}'\nSOCK=\"${{XDG_RUNTIME_DIR:-$DATA_DIR}}/locallm-voice.sock\"\nif [ -S \"$SOCK\" ] && command -v python3 >/dev/null 2>&1; then\n  python3 -c 'import socket,sys; s=socket.socket(socket.AF_UNIX); s.connect(sys.argv[1]); s.sendall(b\"toggle\\n\"); s.close()' \"$SOCK\" && exit 0\nfi\nexec \"{}\" --voice-toggle\n",
            quoted_data_dir,
            current_exe.replace('\\', "\\\\").replace('"', "\\\"")
        );
        std::fs::write(&script_path, script)
            .map_err(|e| format!("Could not write trigger script: {e}"))?;
        std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| format!("Could not mark trigger script executable: {e}"))?;

        let home = PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
        let desktop_dir = home.join(".local/share/applications");
        std::fs::create_dir_all(&desktop_dir)
            .map_err(|e| format!("Could not create applications dir: {e}"))?;
        let desktop_path = desktop_dir.join("locallm-voice-trigger.desktop");
        let quoted_script = script_path
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        let desktop_content = format!(
            "[Desktop Entry]\nType=Application\nName=LM Code Voice Agent\nComment=Toggle LM Code background voice assistant\nExec=\"{}\"\nIcon=audio-input-microphone\nNoDisplay=true\nTerminal=false\n",
            quoted_script
        );
        std::fs::write(&desktop_path, desktop_content)
            .map_err(|e| format!("Could not write .desktop entry: {e}"))?;

        let mut kde_registered = false;
        if find_on_path("kwriteconfig6").is_some() {
            let kde_binding = format!("{clean_hotkey},none,Toggle LM Code Voice Agent");
            let status = std::process::Command::new("kwriteconfig6")
                .args([
                    "--file",
                    "kglobalshortcutsrc",
                    "--group",
                    "services",
                    "--group",
                    "locallm-voice-trigger.desktop",
                    "--key",
                    "_launch",
                    &kde_binding,
                ])
                .status();
            if status.is_ok_and(|s| s.success()) {
                kde_registered = true;
                if find_on_path("qdbus6").is_some() {
                    let _ = std::process::Command::new("qdbus6")
                        .args(["org.kde.kglobalaccel", "/kglobalaccel", "org.kde.KGlobalAccel.reloadConfig"])
                        .status();
                }
            }
        }

        let message = if kde_registered {
            format!(
                "Installed trigger script and registered `{clean_hotkey}` in KDE Plasma shortcuts. If Plasma caches shortcuts, toggle it once in System Settings → Shortcuts → LM Code Voice Agent."
            )
        } else {
            format!(
                "Installed trigger script at `{}`. Bind `{clean_hotkey}` in your desktop Shortcuts settings to run that command.",
                script_path.display()
            )
        };

        return Ok(VoiceShortcutInstallResult {
            ok: true,
            hotkey: clean_hotkey.to_string(),
            trigger_script: script_path.to_string_lossy().into_owned(),
            desktop_file: Some(desktop_path.to_string_lossy().into_owned()),
            kde_registered,
            message,
        });
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = sock;
        Ok(VoiceShortcutInstallResult {
            ok: true,
            hotkey: clean_hotkey.to_string(),
            trigger_script: format!("\"{current_exe}\" --voice-toggle"),
            desktop_file: None,
            kde_registered: false,
            message: format!(
                "Bind `{clean_hotkey}` in your OS shortcut manager to run `\"{current_exe}\" --voice-toggle`."
            ),
        })
    }
}

#[tauri::command]
pub fn get_voice_agent_config(state: State<'_, AppState>) -> Result<VoiceAgentConfig, String> {
    load_config(&*state.database()?)
}

#[tauri::command]
pub fn save_voice_agent_config(
    state: State<'_, AppState>,
    config: VoiceAgentConfig,
) -> Result<VoiceAgentConfig, String> {
    save_config(&*state.database()?, &config)?;
    Ok(config)
}

#[tauri::command]
pub fn get_voice_agent_state(state: State<'_, AppState>) -> Result<VoiceStateSnapshot, String> {
    let mut snap = state.voice_agent.snapshot();
    if let Ok(store) = state.database() {
        if let Ok(kind) = external_harnesses::default_harness_kind(&store) {
            snap.active_harness = kind;
        }
    }
    Ok(snap)
}

#[tauri::command]
pub fn voice_agent_diagnostics(state: State<'_, AppState>) -> Result<VoiceDiagnostics, String> {
    let config = load_config(&*state.database()?)?;
    let recorder = detect_recorder_tool();
    let tts = detect_tts_tool();
    let notify = find_on_path("notify-send").map(|_| "notify-send".to_string());
    #[cfg(target_os = "linux")]
    let opener = find_on_path("xdg-open").map(|_| "xdg-open".to_string());
    #[cfg(target_os = "macos")]
    let opener = Some("open".to_string());
    #[cfg(target_os = "windows")]
    let opener = Some("rundll32".to_string());

    let (stt_ready, stt_detail) = match config.stt_backend {
        SttBackend::Browser => (true, "Browser Web Speech API (available when window is open)".into()),
        SttBackend::LocalWhisper => {
            if let Some(path) = detect_local_whisper_bin(&config.whisper_executable) {
                (true, format!("Local Whisper: {}", path.display()))
            } else {
                (false, "Local Whisper binary not found on PATH.".into())
            }
        }
        SttBackend::OpenAiWhisper => {
            if resolve_cloud_key_and_base(&state, &config, false).is_some() {
                (true, "OpenAI Whisper API key available".into())
            } else {
                (false, "Add an OpenAI provider key or set OPENAI_API_KEY.".into())
            }
        }
        SttBackend::GeminiAudio => {
            if resolve_cloud_key_and_base(&state, &config, true).is_some() {
                (true, "Gemini API key available for audio transcription".into())
            } else {
                (false, "Add a Gemini provider key or set GEMINI_API_KEY.".into())
            }
        }
        SttBackend::CustomCommand => {
            if !config.custom_stt_command.trim().is_empty() {
                (true, format!("Custom command: {}", config.custom_stt_command.trim()))
            } else {
                (false, "No custom STT command configured.".into())
            }
        }
        SttBackend::Auto => {
            if let Some(path) = detect_local_whisper_bin(&config.whisper_executable) {
                (true, format!("Auto -> Local Whisper ({})", path.display()))
            } else if resolve_cloud_key_and_base(&state, &config, false).is_some() {
                (true, "Auto -> OpenAI Whisper API".into())
            } else if resolve_cloud_key_and_base(&state, &config, true).is_some() {
                (true, "Auto -> Gemini Audio API".into())
            } else if !config.custom_stt_command.trim().is_empty() {
                (true, "Auto -> Custom STT command".into())
            } else {
                (false, "Install `whisper`, set GEMINI_API_KEY / OPENAI_API_KEY, or use in-app Browser Speech.".into())
            }
        }
    };

    let trigger_cmd = trigger_script_path()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "lm-code --voice-toggle".into());

    Ok(VoiceDiagnostics {
        platform: std::env::consts::OS.to_string(),
        session_type: std::env::var("XDG_SESSION_TYPE").unwrap_or_else(|_| "unknown".into()),
        desktop_env: std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_else(|_| "unknown".into()),
        recorder_tool: recorder,
        stt_ready,
        stt_detail,
        tts_tool: tts,
        notify_tool: notify,
        opener_tool: opener,
        socket_path: voice_socket_path(&state.data_dir)
            .to_string_lossy()
            .into_owned(),
        shortcut_trigger_command: trigger_cmd,
        kde_shortcut_supported: find_on_path("kwriteconfig6").is_some(),
    })
}

#[tauri::command]
pub async fn voice_agent_toggle(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<VoiceStateSnapshot, String> {
    let phase = state.voice_agent.snapshot().phase;
    if phase == VoicePhase::Listening {
        state.voice_agent.stop_recording_signal();
        return Ok(state.voice_agent.snapshot());
    }
    if matches!(phase, VoicePhase::Thinking | VoicePhase::Speaking) {
        cancel_active_voice_turn(&state);
        return Ok(state.voice_agent.stop_all(Some(&app)));
    }
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app_clone.state::<AppState>();
        let _ = run_native_voice_capture_cycle(&state, Some(&app_clone)).await;
    });
    Ok(state.voice_agent.snapshot())
}

#[tauri::command]
pub async fn voice_agent_start(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<VoiceStateSnapshot, String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app_clone.state::<AppState>();
        let _ = run_native_voice_capture_cycle(&state, Some(&app_clone)).await;
    });
    Ok(state.voice_agent.snapshot())
}

fn cancel_active_voice_turn(state: &AppState) {
    if let Some(conv_id) = state.voice_agent.snapshot().conversation_id {
        if let Ok(Some(signals)) = state.session_runs.target(Some(&conv_id)) {
            let _ = signals.request_cancel();
        }
    }
}

#[tauri::command]
pub fn voice_agent_stop(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<VoiceStateSnapshot, String> {
    cancel_active_voice_turn(&state);
    Ok(state.voice_agent.stop_all(Some(&app)))
}

#[tauri::command]
pub fn list_audio_inputs() -> Result<Vec<AudioInputDevice>, String> {
    Ok(discover_audio_inputs())
}

#[tauri::command]
pub async fn test_microphone(state: State<'_, AppState>) -> Result<MicrophoneTestResult, String> {
    let config = load_config(&*state.database()?)?;
    let Some(recorder) = detect_recorder_tool() else {
        return Ok(MicrophoneTestResult {
            ok: false,
            peak_level: 0.0,
            avg_level: 0.0,
            heard_audio: false,
            recorder: None,
            message: "No system audio recorder found (`pw-record`, `arecord`, `rec`, or `ffmpeg`).".into(),
        });
    };

    let mic = config.microphone.trim();
    let mut cmd = match recorder.as_str() {
        "pw-record" => {
            let mut c = Command::new("pw-record");
            if !mic.is_empty() {
                c.args(["--target", mic]);
            }
            c.args(["--format", "s16", "--rate", "16000", "--channels", "1", "-"]);
            c
        }
        "arecord" => {
            let mut c = Command::new("arecord");
            if !mic.is_empty() {
                c.args(["-D", mic]);
            }
            c.args(["-f", "S16_LE", "-r", "16000", "-c", "1", "-t", "raw", "-q", "-"]);
            c
        }
        "rec" => {
            let mut c = Command::new("rec");
            c.args(["-q", "-r", "16000", "-c", "1", "-b", "16", "-e", "signed-integer", "-t", "raw", "-"]);
            c
        }
        _ => {
            let mut c = Command::new("ffmpeg");
            #[cfg(target_os = "macos")]
            c.args(["-f", "avfoundation", "-i", ":0"]);
            #[cfg(target_os = "windows")]
            c.args(["-f", "dshow", "-i", "audio=default"]);
            #[cfg(target_os = "linux")]
            c.args(["-f", "pulse", "-i", "default"]);
            c.args(["-ac", "1", "-ar", "16000", "-f", "s16le", "-loglevel", "quiet", "pipe:1"]);
            c
        }
    };
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut wrapped = CommandWrap::from(cmd);
    wrapped.wrap(KillOnDrop);
    #[cfg(unix)]
    wrapped.wrap(process_wrap::tokio::ProcessGroup::leader());

    let mut child = match wrapped.spawn() {
        Ok(c) => c,
        Err(error) => {
            return Ok(MicrophoneTestResult {
                ok: false,
                peak_level: 0.0,
                avg_level: 0.0,
                heard_audio: false,
                recorder: Some(recorder),
                message: format!("Could not start microphone test: {error}"),
            });
        }
    };
    let Some(mut stdout) = child.stdout().take() else {
        let _ = child.start_kill();
        return Ok(MicrophoneTestResult {
            ok: false,
            peak_level: 0.0,
            avg_level: 0.0,
            heard_audio: false,
            recorder: Some(recorder),
            message: "Audio recorder stdout pipe unavailable.".into(),
        });
    };

    let mut peak: f32 = 0.0;
    let mut sum: f32 = 0.0;
    let mut frames: u32 = 0;
    let mut buf = [0u8; 3200];
    let deadline = tokio::time::Instant::now() + Duration::from_millis(1400);

    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            break;
        }
        match tokio::time::timeout(remaining, stdout.read(&mut buf)).await {
            Ok(Ok(0)) => break,
            Ok(Ok(n)) => {
                let even = n - (n % 2);
                if even == 0 {
                    continue;
                }
                let mut sum_sq: f64 = 0.0;
                let count = even / 2;
                for pair in buf[..even].chunks_exact(2) {
                    let s = i16::from_le_bytes([pair[0], pair[1]]);
                    let norm = f64::from(s) / 32768.0;
                    sum_sq += norm * norm;
                }
                let rms = (sum_sq / count as f64).sqrt() as f32;
                let level = (rms * 6.0).clamp(0.0, 1.0);
                if level > peak {
                    peak = level;
                }
                sum += level;
                frames += 1;
            }
            _ => break,
        }
    }

    let _ = child.start_kill();
    let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;

    let avg = if frames > 0 { sum / frames as f32 } else { 0.0 };
    let heard = peak >= 0.06;
    let message = if frames == 0 {
        format!("No audio frames received from {recorder}. Check your microphone selection and permissions.")
    } else if heard {
        format!("Microphone is live via {recorder} (peak {}%).", (peak * 100.0).round() as u32)
    } else {
        format!("Connected via {recorder}, but only quiet room noise was heard (peak {}%). Try speaking while testing.", (peak * 100.0).round() as u32)
    };
    Ok(MicrophoneTestResult {
        ok: frames > 0,
        peak_level: peak,
        avg_level: avg,
        heard_audio: heard,
        recorder: Some(recorder),
        message,
    })
}

#[tauri::command]
pub fn reset_voice_conversation(state: State<'_, AppState>) -> Result<(), String> {
    let store = state.database()?;
    let mut cfg = load_config(&store)?;
    cfg.voice_conversation_id = None;
    save_config(&store, &cfg)?;
    state.voice_agent.update_state(None, |s| {
        s.conversation_id = None;
    });
    Ok(())
}

#[tauri::command]
pub async fn voice_agent_submit_text(
    app: AppHandle,
    state: State<'_, AppState>,
    transcript: String,
) -> Result<VoiceStateSnapshot, String> {
    process_voice_transcript(&state, Some(&app), &transcript).await
}

#[tauri::command]
pub async fn voice_agent_submit_audio(
    app: AppHandle,
    state: State<'_, AppState>,
    wav_base64: String,
) -> Result<VoiceStateSnapshot, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(wav_base64.trim())
        .map_err(|_| "Invalid base64 WAV audio payload.".to_string())?;
    if bytes.is_empty() || bytes.len() > 25 * 1024 * 1024 {
        return Err("Audio payload must be between 1 byte and 25 MiB.".into());
    }
    let config = load_config(&*state.database()?)?;
    state.voice_agent.update_state(Some(&app), |s| {
        s.phase = VoicePhase::Transcribing;
        s.error = None;
    });
    let transcript = transcribe_wav(&state, &config, &bytes).await?;
    process_voice_transcript(&state, Some(&app), &transcript).await
}

#[tauri::command]
pub fn install_voice_shortcut(
    state: State<'_, AppState>,
    hotkey: Option<String>,
) -> Result<VoiceShortcutInstallResult, String> {
    let mut config = load_config(&*state.database()?)?;
    if let Some(hk) = hotkey.filter(|s| !s.trim().is_empty()) {
        config.hotkey = hk.trim().to_string();
        save_config(&*state.database()?, &config)?;
    }
    install_desktop_shortcut(&state.data_dir, &config.hotkey)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voice_config_defaults_validate_and_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("test.sqlite")).unwrap();
        let mut cfg = load_config(&store).unwrap();
        assert!(cfg.enabled);
        assert!(cfg.keep_running_in_background);
        assert_eq!(cfg.hotkey, "Meta+Shift+Space");

        cfg.hotkey = "Meta+Shift+V".into();
        cfg.silence_timeout_ms = 2200;
        cfg.custom_apps.push(AppAlias {
            name: "editor".into(),
            target: "code".into(),
        });
        save_config(&store, &cfg).unwrap();
        assert_eq!(load_config(&store).unwrap(), cfg);

        cfg.silence_timeout_ms = 50;
        assert!(cfg.validate().is_err());
    }

    #[test]
    fn encodes_valid_pcm16_wav_header() {
        let samples = vec![0i16, 1000, -1000, 500];
        let wav = encode_wav_pcm16(&samples, 16_000);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(wav.len(), 44 + samples.len() * 2);
        let data_size = u32::from_le_bytes([wav[40], wav[41], wav[42], wav[43]]);
        assert_eq!(data_size, 8);
    }

    #[test]
    fn silence_detector_waits_for_speech_then_stops_on_trailing_silence() {
        let mut vad = SilenceDetector::new(400, 10);
        let quiet = vec![0i16; 1600];
        let loud = vec![6000i16; 1600];

        // Ambient silence before speaking must not trigger end-of-utterance.
        for _ in 0..5 {
            let (_, stop) = vad.feed(&quiet, 100);
            assert!(!stop);
        }
        assert!(!vad.speech_detected);

        // User speaks.
        let (level, stop) = vad.feed(&loud, 100);
        assert!(level > 0.2);
        assert!(!stop);
        assert!(vad.speech_detected);

        // Trailing silence reaches 400ms -> stop!
        assert!(!vad.feed(&quiet, 100).1);
        assert!(!vad.feed(&quiet, 100).1);
        assert!(!vad.feed(&quiet, 100).1);
        assert!(vad.feed(&quiet, 100).1);
    }

    #[test]
    fn formats_spoken_summary_without_code_or_markdown_noise() {
        let md = "## Done\n\nI updated [App.tsx](file:///src/App.tsx) and fixed `bug`.\n\n```rust\nfn main() { println!(\"noise\"); }\n```\n\nAll tests pass.";
        let spoken = format_spoken_summary(md);
        assert!(!spoken.contains("```"));
        assert!(!spoken.contains("println"));
        assert!(!spoken.contains("file:///"));
        assert!(spoken.contains("I updated App.tsx and fixed bug."));
        assert!(spoken.contains("All tests pass."));

        let only_code = "```python\nprint(123)\n```";
        assert_eq!(
            format_spoken_summary(only_code),
            "Done. I generated the code in LM Code."
        );
    }

    #[test]
    fn parses_cli_voice_flags() {
        let args = vec!["locallm".into(), "--voice-toggle".into()];
        assert_eq!(parse_cli_voice_command(&args).as_deref(), Some("toggle"));

        let args2 = vec![
            "locallm".into(),
            "--voice-prompt".into(),
            "open youtube".into(),
        ];
        assert_eq!(
            parse_cli_voice_command(&args2).as_deref(),
            Some("prompt:open youtube")
        );

        let normal = vec!["locallm".into()];
        assert_eq!(parse_cli_voice_command(&normal), None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn unix_socket_trigger_round_trip() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        use tokio::net::UnixListener;

        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("test-voice.sock");
        let listener = UnixListener::bind(&sock).unwrap();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let (r, mut w) = stream.split();
            let mut line = String::new();
            BufReader::new(r).read_line(&mut line).await.unwrap();
            assert_eq!(line.trim(), "toggle");
            w.write_all(b"listening\n").await.unwrap();
        });

        let sock_clone = sock.clone();
        let reply = tokio::task::spawn_blocking(move || send_socket_trigger(&sock_clone, "toggle"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(reply, "listening");
        server.await.unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn voice_transcript_switches_harness_and_routes_to_external_mock() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path().join("workspace");
        std::fs::create_dir_all(&ws).unwrap();

        let script = dir.path().join("mock-codex.sh");
        std::fs::write(
            &script,
            r#"#!/bin/sh
[ "$1" = app-server ] || exit 1
while IFS= read -r line; do
  case "$line" in
    *'"initialize"'*) echo '{"id":1,"result":{}}' ;;
    *'"thread/start"'*) echo '{"id":2,"result":{"thread":{"id":"thr-voice-1"}}}' ;;
    *'"turn/start"'*)
      echo '{"id":3,"result":{"turn":{"id":"turn"}}}'
      echo '{"method":"item/completed","params":{"item":{"id":"m1","type":"agentMessage","text":"Your repository has zero uncommitted errors."}}}'
      echo '{"method":"turn/completed","params":{"turn":{"status":"completed"}}}' ;;
  esac
done
"#,
        )
        .unwrap();
        let mut perms = std::fs::metadata(&script).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script, perms).unwrap();

        let state = crate::test_support::app_state(dir.path());
        {
            let store = state.database().unwrap();
            store.save_workspace_path(&ws.to_string_lossy()).unwrap();
            let mut vcfg = VoiceAgentConfig::default();
            vcfg.speak_replies = false;
            vcfg.desktop_notifications = false;
            save_config(&store, &vcfg).unwrap();

            let mut hcfg = external_harnesses::ExternalHarnessConfig::default();
            hcfg.connectors.get_mut("codex").unwrap().executable =
                script.to_string_lossy().into_owned();
            external_harnesses::save_config(&store, &hcfg).unwrap();
        }

        // Voice command switches default harness to Codex.
        let switched = process_voice_transcript(&state, None, "switch harness to chatgpt")
            .await
            .unwrap();
        assert_eq!(switched.active_harness, HarnessKind::Codex);
        assert_eq!(switched.phase, VoicePhase::Idle);

        // Next voice command routes directly to Codex mock CLI.
        let replied = process_voice_transcript(&state, None, "check my repo status")
            .await
            .unwrap();
        assert_eq!(replied.phase, VoicePhase::Idle);
        assert_eq!(
            replied.last_reply,
            "Your repository has zero uncommitted errors."
        );
        assert!(replied.conversation_id.is_some());
    }

    #[test]
    fn parses_pactl_sources_and_excludes_monitors() {
        let sample = "\
Source #5656
\tState: RUNNING
\tName: alsa_output.pci-0000_06_00.6.HiFi__Speaker__sink.monitor
\tDescription: Monitor of Family 17h/19h HD Audio Controller Speaker

Source #5657
\tState: SUSPENDED
\tName: alsa_input.pci-0000_06_00.6.HiFi__Mic1__source
\tDescription: Ryzen HD Audio Controller Digital Microphone
";
        let devices = parse_pactl_sources(
            sample,
            Some("alsa_input.pci-0000_06_00.6.HiFi__Mic1__source"),
        );
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].id, "alsa_input.pci-0000_06_00.6.HiFi__Mic1__source");
        assert_eq!(
            devices[0].label,
            "Ryzen HD Audio Controller Digital Microphone"
        );
        assert!(devices[0].is_default);
    }

    #[test]
    fn try_begin_listening_blocks_concurrent_double_start() {
        let mgr = VoiceAgentManager::default();
        assert!(mgr.try_begin_listening(None, HarnessKind::Antigravity));
        assert!(!mgr.try_begin_listening(None, HarnessKind::Antigravity));
        assert_eq!(mgr.snapshot().phase, VoicePhase::Listening);
        mgr.stop_all(None);
        assert!(mgr.try_begin_listening(None, HarnessKind::Codex));
    }

    #[test]
    fn strips_spoken_filler_words_cleanly() {
        assert_eq!(
            strip_filler_words("Um, open uh YouTube and hmm search Rust"),
            "open YouTube and search Rust"
        );
        assert_eq!(strip_filler_words("um"), "um");
        assert_eq!(strip_filler_words("check umbrella status"), "check umbrella status");
    }
}
