//! Global desktop shortcuts (KDE Plasma 6.1+ KGlobalAccel + pure-Rust Wayland
//! `org_kde_kwin_keystate`, XDG Portal fallback), shortcut conflict validation,
//! and the hold-to-talk / double-press hands-free gesture state machine.

use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

// Must NOT end with `.desktop` — KDE KGlobalAccel treats `.desktop` names as
// installed KServiceActionComponent files and rejects dynamic `setShortcutKeys`.
pub const APP_ID: &str = "app.lmcode.LMCode";
pub const ACTION_NEW: &str = "voice-agent-new";
pub const ACTION_FOLLOWUP: &str = "voice-agent-followup";
pub const DOUBLE_PRESS_MS: u64 = 380;
pub const MODIFIER_CONFIRM_MS: u64 = 220;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VoiceAction {
    NewTask,
    FollowUp,
}

impl VoiceAction {
    pub fn action_id(self) -> &'static str {
        match self {
            Self::NewTask => ACTION_NEW,
            Self::FollowUp => ACTION_FOLLOWUP,
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Self::NewTask => "Voice Agent: New task",
            Self::FollowUp => "Voice Agent: Follow-up to previous task",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedShortcut {
    pub canonical: String,
    pub modifiers: Vec<&'static str>,
    pub key: Option<String>,
    pub modifier_only: bool,
    pub qt_key: i32,
    pub kwin_mask: u32,
}

const MODIFIER_ORDER: &[&str] = &["Ctrl", "Shift", "Alt", "Super"];

fn normalize_modifier(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ctrl" | "control" => Some("Ctrl"),
        "shift" => Some("Shift"),
        "alt" | "option" => Some("Alt"),
        "super" | "meta" | "win" | "windows" | "cmd" | "command" | "logo" => Some("Super"),
        _ => None,
    }
}

fn qt_modifier_bit(name: &str) -> i32 {
    match name {
        "Ctrl" => 0x0400_0000,
        "Shift" => 0x0200_0000,
        "Alt" => 0x0800_0000,
        "Super" => 0x1000_0000,
        _ => 0,
    }
}

/// Bit positions matching `org_kde_kwin_keystate` (`alt=3, control=4, shift=5, meta=6`).
pub fn kwin_modifier_bit(name: &str) -> u32 {
    match name {
        "Alt" => 1 << 3,
        "Ctrl" => 1 << 4,
        "Shift" => 1 << 5,
        "Super" => 1 << 6,
        _ => 0,
    }
}

fn named_qt_key(name: &str) -> Option<(&'static str, i32, bool)> {
    // Returns (canonical_name, qt_keycode, standalone_allowed)
    let lower = name.trim().to_ascii_lowercase();
    if let Some(num) = lower.strip_prefix('f').and_then(|s| s.parse::<u8>().ok()) {
        if (1..=24).contains(&num) {
            let canonical: &'static str = match num {
                1 => "F1",
                2 => "F2",
                3 => "F3",
                4 => "F4",
                5 => "F5",
                6 => "F6",
                7 => "F7",
                8 => "F8",
                9 => "F9",
                10 => "F10",
                11 => "F11",
                12 => "F12",
                13 => "F13",
                14 => "F14",
                15 => "F15",
                16 => "F16",
                17 => "F17",
                18 => "F18",
                19 => "F19",
                20 => "F20",
                21 => "F21",
                22 => "F22",
                23 => "F23",
                _ => "F24",
            };
            return Some((canonical, 0x0100_002F + i32::from(num), true));
        }
    }
    match lower.as_str() {
        "space" | " " => Some(("Space", 0x20, false)),
        "tab" => Some(("Tab", 0x0100_0001, false)),
        "backspace" => Some(("Backspace", 0x0100_0003, false)),
        "enter" | "return" => Some(("Enter", 0x0100_0004, false)),
        "escape" | "esc" => Some(("Escape", 0x0100_0000, false)),
        "insert" => Some(("Insert", 0x0100_0006, true)),
        "delete" => Some(("Delete", 0x0100_0007, false)),
        "pause" => Some(("Pause", 0x0100_0008, true)),
        "print" | "printscreen" => Some(("Print", 0x0100_0009, true)),
        "home" => Some(("Home", 0x0100_0010, false)),
        "end" => Some(("End", 0x0100_0011, false)),
        "left" | "arrowleft" => Some(("Left", 0x0100_0012, false)),
        "up" | "arrowup" => Some(("Up", 0x0100_0013, false)),
        "right" | "arrowright" => Some(("Right", 0x0100_0014, false)),
        "down" | "arrowdown" => Some(("Down", 0x0100_0015, false)),
        "pageup" => Some(("PageUp", 0x0100_0016, false)),
        "pagedown" => Some(("PageDown", 0x0100_0017, false)),
        "scrolllock" => Some(("ScrollLock", 0x0100_0026, true)),
        "menu" | "contextmenu" => Some(("Menu", 0x0100_0055, true)),
        "grave" | "`" | "backquote" => Some(("Grave", 0x60, false)),
        "minus" | "-" => Some(("Minus", 0x2D, false)),
        "equal" | "=" => Some(("Equal", 0x3D, false)),
        "bracketleft" | "[" => Some(("BracketLeft", 0x5B, false)),
        "bracketright" | "]" => Some(("BracketRight", 0x5D, false)),
        "backslash" | "\\" => Some(("Backslash", 0x5C, false)),
        "semicolon" | ";" => Some(("Semicolon", 0x3B, false)),
        "apostrophe" | "'" | "quote" => Some(("Apostrophe", 0x27, false)),
        "comma" | "," => Some(("Comma", 0x2C, false)),
        "period" | "." => Some(("Period", 0x2E, false)),
        "slash" | "/" => Some(("Slash", 0x2F, false)),
        _ => None,
    }
}

pub fn parse_shortcut(raw: &str) -> Result<ParsedShortcut, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Choose a key or key combination.".into());
    }
    let mut mods: Vec<&'static str> = Vec::new();
    let mut key_name: Option<String> = None;
    let mut key_code: i32 = 0;
    let mut standalone = false;

    for part in trimmed.split('+') {
        let part = part.trim();
        if part.is_empty() {
            return Err("Choose a valid key combination.".into());
        }
        if let Some(m) = normalize_modifier(part) {
            if !mods.contains(&m) {
                mods.push(m);
            }
        } else if key_name.is_none() {
            if let Some((canonical, code, allow_standalone)) = named_qt_key(part) {
                key_name = Some(canonical.to_string());
                key_code = code;
                standalone = allow_standalone;
            } else if part.len() == 1
                && part.is_ascii()
                && part.chars().next().unwrap().is_ascii_alphanumeric()
            {
                let ch = part.chars().next().unwrap().to_ascii_uppercase();
                key_name = Some(ch.to_string());
                key_code = ch as i32;
            } else {
                return Err(format!("Unsupported key `{part}` in shortcut."));
            }
        } else {
            return Err("Use modifiers (Ctrl, Shift, Alt, Super) and at most one key.".into());
        }
    }

    let ordered_mods: Vec<&'static str> = MODIFIER_ORDER
        .iter()
        .copied()
        .filter(|m| mods.contains(m))
        .collect();

    let modifier_only = key_name.is_none();
    if modifier_only && ordered_mods.len() < 2 {
        return Err(
            "Choose at least two modifier keys (e.g. Shift+Super), a modifier + key, or a function key."
                .into(),
        );
    }
    if !modifier_only && ordered_mods.is_empty() && !standalone {
        return Err(
            "Add a modifier key (Ctrl, Shift, Alt, or Super), or choose a function/special key."
                .into(),
        );
    }

    let mut parts: Vec<String> = ordered_mods.iter().map(|m| (*m).to_string()).collect();
    if let Some(ref k) = key_name {
        parts.push(k.clone());
    }
    let canonical = parts.join("+");
    let qt_mods: i32 = ordered_mods.iter().map(|m| qt_modifier_bit(m)).sum();
    let kwin_mask: u32 = if modifier_only {
        ordered_mods.iter().map(|m| kwin_modifier_bit(m)).sum()
    } else {
        0
    };

    Ok(ParsedShortcut {
        canonical,
        modifiers: ordered_mods,
        key: key_name,
        modifier_only,
        qt_key: qt_mods | key_code,
        kwin_mask,
    })
}

/// Pure, deterministic hold-to-talk + double-press hands-free gesture state machine.
/// Enforces strict action isolation between `NewTask` (`Shift+Super`) and `FollowUp` (`Alt+Super`).
#[derive(Debug, Default)]
pub struct GestureEngine {
    pub capturing_shortcut: bool,
    pub hold_enabled: bool,
    pub can_hold: bool,
    state: GesturePhase,
    active_action: Option<VoiceAction>,
    intent: Option<(VoiceAction, GestureIntent)>,
    started_at: Option<Instant>,
    tap_deadline: Option<Instant>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum GesturePhase {
    #[default]
    Idle,
    Recording,
    HandsFree,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GestureIntent {
    Toggle,
    Start,
    Lock,
    Stop,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GestureCommand {
    None,
    StartRecording {
        action: VoiceAction,
        provisional: bool,
    },
    ConfirmRecording {
        action: VoiceAction,
        tap_window_ms: Option<u64>,
    },
    LockHandsFree {
        action: VoiceAction,
    },
    StopAndSend {
        action: VoiceAction,
    },
    Cancel,
}

impl GestureEngine {
    pub fn new(hold_enabled: bool, can_hold: bool) -> Self {
        Self {
            hold_enabled,
            can_hold,
            ..Default::default()
        }
    }

    pub fn reset_to_idle(&mut self) {
        self.state = GesturePhase::Idle;
        self.active_action = None;
        self.intent = None;
        self.started_at = None;
        self.tap_deadline = None;
    }

    pub fn on_press(
        &mut self,
        action: VoiceAction,
        provisional: bool,
        now: Instant,
    ) -> GestureCommand {
        if self.capturing_shortcut {
            return GestureCommand::None;
        }
        if self.intent.is_some() {
            return GestureCommand::None;
        }

        if !self.hold_enabled || !self.can_hold {
            if self.state == GesturePhase::Idle {
                if provisional {
                    self.intent = Some((action, GestureIntent::Toggle));
                    return GestureCommand::None;
                }
                self.state = GesturePhase::HandsFree;
                self.active_action = Some(action);
                return GestureCommand::StartRecording {
                    action,
                    provisional: false,
                };
            }
            if self.active_action != Some(action) {
                return GestureCommand::None;
            }
            if provisional {
                self.intent = Some((action, GestureIntent::Toggle));
                return GestureCommand::None;
            }
            self.reset_to_idle();
            return GestureCommand::StopAndSend { action };
        }

        match self.state {
            GesturePhase::Idle => {
                self.state = GesturePhase::Recording;
                self.active_action = Some(action);
                self.started_at = Some(now);
                self.intent = Some((action, GestureIntent::Start));
                GestureCommand::StartRecording {
                    action,
                    provisional,
                }
            }
            GesturePhase::Recording => {
                // Only the SAME action can lock hands-free or stop the active recording.
                if self.active_action != Some(action) {
                    return GestureCommand::None;
                }
                if let Some(deadline) = self.tap_deadline.take() {
                    if now <= deadline {
                        self.intent = Some((action, GestureIntent::Lock));
                        return GestureCommand::None;
                    }
                }
                if provisional {
                    self.intent = Some((action, GestureIntent::Stop));
                    GestureCommand::None
                } else {
                    self.reset_to_idle();
                    GestureCommand::StopAndSend { action }
                }
            }
            GesturePhase::HandsFree => {
                if self.active_action != Some(action) {
                    return GestureCommand::None;
                }
                if provisional {
                    self.intent = Some((action, GestureIntent::Stop));
                    GestureCommand::None
                } else {
                    self.reset_to_idle();
                    GestureCommand::StopAndSend { action }
                }
            }
        }
    }

    pub fn on_release(&mut self, action: VoiceAction, now: Instant) -> GestureCommand {
        let Some((intent_action, intent)) = self.intent.take() else {
            return GestureCommand::None;
        };
        if intent_action != action {
            // Re-store mismatch if another key released.
            self.intent = Some((intent_action, intent));
            return GestureCommand::None;
        }
        match intent {
            GestureIntent::Toggle => {
                if self.state == GesturePhase::Idle {
                    self.state = GesturePhase::HandsFree;
                    self.active_action = Some(action);
                    GestureCommand::StartRecording {
                        action,
                        provisional: false,
                    }
                } else {
                    self.reset_to_idle();
                    GestureCommand::StopAndSend { action }
                }
            }
            GestureIntent::Start if self.state == GesturePhase::Recording => {
                let elapsed = self
                    .started_at
                    .map(|s| now.saturating_duration_since(s))
                    .unwrap_or_default();
                let window = Duration::from_millis(DOUBLE_PRESS_MS);
                if elapsed < window {
                    let remaining = (window - elapsed).as_millis().max(1) as u64;
                    self.tap_deadline = Some(now + Duration::from_millis(remaining));
                    GestureCommand::ConfirmRecording {
                        action,
                        tap_window_ms: Some(remaining),
                    }
                } else {
                    // Held longer than double-press window -> hold-to-talk release finishes recording.
                    self.reset_to_idle();
                    GestureCommand::StopAndSend { action }
                }
            }
            GestureIntent::Lock if self.state == GesturePhase::Recording => {
                self.state = GesturePhase::HandsFree;
                self.tap_deadline = None;
                GestureCommand::LockHandsFree { action }
            }
            GestureIntent::Stop if self.state != GesturePhase::Idle => {
                self.reset_to_idle();
                GestureCommand::StopAndSend { action }
            }
            _ => GestureCommand::None,
        }
    }

    /// Fires when the double-press window expires after a single short tap.
    pub fn on_tap_timeout(&mut self, now: Instant) -> GestureCommand {
        if let Some(deadline) = self.tap_deadline {
            if now + Duration::from_millis(2) >= deadline && self.state == GesturePhase::Recording {
                let action = self.active_action.unwrap_or(VoiceAction::NewTask);
                self.reset_to_idle();
                return GestureCommand::StopAndSend { action };
            }
        }
        GestureCommand::None
    }

    /// Aborts a provisional modifier chord that turned into a 3-key shortcut (e.g. Shift+Super+S).
    pub fn on_abort(&mut self) -> GestureCommand {
        let should_cancel = matches!(
            self.intent,
            Some((_, GestureIntent::Start | GestureIntent::Lock))
        ) || self.tap_deadline.is_some();
        self.intent = None;
        self.tap_deadline = None;
        if should_cancel {
            self.reset_to_idle();
            GestureCommand::Cancel
        } else {
            GestureCommand::None
        }
    }
}

// ============================================================================
// Pure-Rust Wayland `org_kde_kwin_keystate` wire-protocol client (Linux)
// ============================================================================

#[cfg(unix)]
pub mod wayland_keystate {
    use super::*;
    use std::os::unix::net::UnixStream;

    const WL_DISPLAY_ID: u32 = 1;
    const WL_REGISTRY_ID: u32 = 2;
    const SYNC_INIT_ID: u32 = 3;
    const KEYSTATE_ID: u32 = 4;
    const SYNC_READY_ID: u32 = 5;

    const KEY_ALT: u32 = 3;
    const KEY_ALTGR: u32 = 7;
    const STATE_PRESSED: u32 = 3;

    fn write_msg(
        stream: &mut UnixStream,
        obj: u32,
        opcode: u16,
        payload: &[u8],
    ) -> std::io::Result<()> {
        let size = (8 + payload.len()) as u32;
        let mut buf = Vec::with_capacity(size as usize);
        buf.extend_from_slice(&obj.to_ne_bytes());
        buf.extend_from_slice(&((size << 16) | u32::from(opcode)).to_ne_bytes());
        buf.extend_from_slice(payload);
        stream.write_all(&buf)
    }

    fn encode_wl_string(s: &str) -> Vec<u8> {
        let bytes = s.as_bytes();
        let len_with_nul = (bytes.len() + 1) as u32;
        let padded = (len_with_nul as usize + 3) & !3;
        let mut out = Vec::with_capacity(4 + padded);
        out.extend_from_slice(&len_with_nul.to_ne_bytes());
        out.extend_from_slice(bytes);
        out.resize(4 + padded, 0);
        out
    }

    fn read_msg(stream: &mut UnixStream) -> std::io::Result<(u32, u16, Vec<u8>)> {
        let mut header = [0u8; 8];
        stream.read_exact(&mut header)?;
        let obj = u32::from_ne_bytes(header[0..4].try_into().unwrap());
        let word = u32::from_ne_bytes(header[4..8].try_into().unwrap());
        let size = (word >> 16) as usize;
        let opcode = (word & 0xffff) as u16;
        if !(8..=64 * 1024).contains(&size) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "Invalid Wayland message size",
            ));
        }
        let mut payload = vec![0u8; size - 8];
        if !payload.is_empty() {
            stream.read_exact(&mut payload)?;
        }
        Ok((obj, opcode, payload))
    }

    fn parse_registry_global(payload: &[u8]) -> Option<(u32, String, u32)> {
        if payload.len() < 12 {
            return None;
        }
        let name = u32::from_ne_bytes(payload[0..4].try_into().ok()?);
        let str_len = u32::from_ne_bytes(payload[4..8].try_into().ok()?) as usize;
        if str_len == 0 || 8 + str_len > payload.len() {
            return None;
        }
        let padded = (str_len + 3) & !3;
        if 8 + padded + 4 > payload.len() {
            return None;
        }
        let iface = std::str::from_utf8(&payload[8..8 + str_len - 1])
            .ok()?
            .to_string();
        let version = u32::from_ne_bytes(payload[8 + padded..12 + padded].try_into().ok()?);
        Some((name, iface, version))
    }

    pub fn wayland_socket_path() -> Option<PathBuf> {
        let display = std::env::var_os("WAYLAND_DISPLAY")?;
        let display_path = PathBuf::from(&display);
        if display_path.is_absolute() {
            return Some(display_path);
        }
        let runtime = std::env::var_os("XDG_RUNTIME_DIR")?;
        Some(PathBuf::from(runtime).join(display_path))
    }

    /// Connect to a Wayland socket stream, bind `org_kde_kwin_keystate` v5, and
    /// invoke `on_mask` whenever the modifier bitmask changes.
    pub fn run_on_stream<F>(
        mut stream: UnixStream,
        stop: Arc<AtomicBool>,
        mut on_mask: F,
    ) -> Result<(), String>
    where
        F: FnMut(u32),
    {
        stream
            .set_read_timeout(Some(Duration::from_millis(120)))
            .map_err(|e| e.to_string())?;

        // 1. wl_display.get_registry(2) + wl_display.sync(3)
        write_msg(&mut stream, WL_DISPLAY_ID, 1, &WL_REGISTRY_ID.to_ne_bytes())
            .map_err(|e| e.to_string())?;
        write_msg(&mut stream, WL_DISPLAY_ID, 0, &SYNC_INIT_ID.to_ne_bytes())
            .map_err(|e| e.to_string())?;

        let mut bound = false;
        let deadline = Instant::now() + Duration::from_secs(3);
        while !stop.load(Ordering::Acquire) {
            if Instant::now() >= deadline {
                return Err("Timed out waiting for Wayland registry.".into());
            }
            match read_msg(&mut stream) {
                Ok((WL_REGISTRY_ID, 0, payload)) => {
                    if let Some((name, iface, version)) = parse_registry_global(&payload) {
                        if iface == "org_kde_kwin_keystate" && version >= 5 && !bound {
                            let mut bind_payload = Vec::new();
                            bind_payload.extend_from_slice(&name.to_ne_bytes());
                            bind_payload.extend_from_slice(&encode_wl_string(&iface));
                            bind_payload.extend_from_slice(&5u32.to_ne_bytes());
                            bind_payload.extend_from_slice(&KEYSTATE_ID.to_ne_bytes());
                            write_msg(&mut stream, WL_REGISTRY_ID, 0, &bind_payload)
                                .map_err(|e| e.to_string())?;
                            bound = true;
                        }
                    }
                }
                Ok((SYNC_INIT_ID, 0, _)) => break,
                Ok(_) => {}
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) =>
                {
                    continue
                }
                Err(e) => return Err(e.to_string()),
            }
        }

        if !bound {
            return Err("Compositor does not expose org_kde_kwin_keystate v5.".into());
        }

        // 2. org_kde_kwin_keystate.fetchStates() + wl_display.sync(5)
        write_msg(&mut stream, KEYSTATE_ID, 0, &[]).map_err(|e| e.to_string())?;
        write_msg(&mut stream, WL_DISPLAY_ID, 0, &SYNC_READY_ID.to_ne_bytes())
            .map_err(|e| e.to_string())?;

        let mut pressed: u32 = 0;
        let mut ready = false;

        while !stop.load(Ordering::Acquire) {
            match read_msg(&mut stream) {
                Ok((KEYSTATE_ID, 0, payload)) if payload.len() >= 8 => {
                    let key = u32::from_ne_bytes(payload[0..4].try_into().unwrap());
                    let state = u32::from_ne_bytes(payload[4..8].try_into().unwrap());
                    if (KEY_ALT..=KEY_ALTGR).contains(&key) {
                        let old = pressed;
                        if state == STATE_PRESSED {
                            pressed |= 1u32 << key;
                        } else {
                            pressed &= !(1u32 << key);
                        }
                        if ready && pressed != old {
                            on_mask(pressed);
                        }
                    }
                }
                Ok((SYNC_READY_ID, 0, _)) => {
                    ready = true;
                    on_mask(pressed);
                }
                Ok(_) => {}
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) =>
                {
                    continue
                }
                Err(_) => break,
            }
        }
        Ok(())
    }

    pub fn spawn_monitor<F>(
        stop: Arc<AtomicBool>,
        on_mask: F,
    ) -> Option<std::thread::JoinHandle<()>>
    where
        F: FnMut(u32) + Send + 'static,
    {
        let path = wayland_socket_path()?;
        let stream = UnixStream::connect(path).ok()?;
        Some(std::thread::spawn(move || {
            let _ = run_on_stream(stream, stop, on_mask);
        }))
    }
}

// ============================================================================
// Multi-action Modifier Chord Tracker (Improved staggered-release algorithm)
// ============================================================================

#[derive(Debug, Default)]
pub struct MultiChordTracker {
    bindings: HashMap<VoiceAction, u32>,
    active_chord: Option<(VoiceAction, u32)>,
    releasing_chord: Option<(VoiceAction, u32)>,
    confirmed: HashMap<VoiceAction, Instant>,
    pending_validation: Option<(VoiceAction, Instant)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChordEvent {
    None,
    ProvisionalPress(VoiceAction),
    ConfirmedRelease(VoiceAction),
    Abort,
    StartValidationTimer { action: VoiceAction, delay_ms: u64 },
}

impl MultiChordTracker {
    pub fn set_chord(&mut self, action: VoiceAction, mask: u32) {
        if mask == 0 {
            self.bindings.remove(&action);
        } else {
            self.bindings.insert(action, mask);
        }
        self.reset();
    }

    pub fn reset(&mut self) {
        self.active_chord = None;
        self.releasing_chord = None;
        self.confirmed.clear();
        self.pending_validation = None;
    }

    /// Process a live modifier bitmask update from `org_kde_kwin_keystate`.
    pub fn on_modifier_mask(&mut self, previous: u32, current: u32, now: Instant) -> ChordEvent {
        // 1. If a chord is currently held down:
        if let Some((action, chord)) = self.active_chord {
            if current == chord {
                return ChordEvent::None;
            }
            if (current & !chord) != 0 {
                // Extra modifier pressed (e.g. Shift+Super+Alt) -> immediately abort.
                self.reset();
                return ChordEvent::Abort;
            }
            self.active_chord = None;
            if current != 0 {
                // User lifted one modifier slightly before the other (staggered release).
                // Stay pending until all modifiers release or KWin confirms.
                self.releasing_chord = Some((action, chord));
                if self.confirmed.remove(&action).is_some_and(|at| {
                    now.saturating_duration_since(at) < Duration::from_millis(MODIFIER_CONFIRM_MS)
                }) {
                    self.releasing_chord = None;
                    return ChordEvent::ConfirmedRelease(action);
                }
                return ChordEvent::None;
            }
            // All modifiers released cleanly at once.
            return self.finish_release(action, now);
        }

        // 2. If mid-way through staggered release:
        if let Some((action, chord)) = self.releasing_chord {
            if (current & !chord) != 0 {
                self.reset();
                return ChordEvent::Abort;
            }
            if current == 0 {
                self.releasing_chord = None;
                return self.finish_release(action, now);
            }
            return ChordEvent::None;
        }

        // 3. Idle: check if `current` matches one of our registered modifier-only chords.
        for (&action, &chord) in &self.bindings {
            if current == chord && (previous & chord) != chord {
                self.pending_validation = None;
                self.active_chord = Some((action, chord));
                return ChordEvent::ProvisionalPress(action);
            }
        }

        ChordEvent::None
    }

    fn finish_release(&mut self, action: VoiceAction, now: Instant) -> ChordEvent {
        if self.confirmed.remove(&action).is_some_and(|at| {
            now.saturating_duration_since(at) < Duration::from_millis(MODIFIER_CONFIRM_MS)
        }) {
            return ChordEvent::ConfirmedRelease(action);
        }
        self.pending_validation = Some((action, now + Duration::from_millis(MODIFIER_CONFIRM_MS)));
        ChordEvent::StartValidationTimer {
            action,
            delay_ms: MODIFIER_CONFIRM_MS,
        }
    }

    /// Process a KDE `globalShortcutPressed` D-Bus signal for a modifier-only action.
    pub fn on_kwin_confirm(&mut self, action: VoiceAction, now: Instant) -> ChordEvent {
        if let Some((pending_action, _)) = self.pending_validation {
            if pending_action == action {
                self.pending_validation = None;
                self.releasing_chord = None;
                return ChordEvent::ConfirmedRelease(action);
            }
        }
        if self.releasing_chord.is_some_and(|(a, _)| a == action) {
            self.releasing_chord = None;
            return ChordEvent::ConfirmedRelease(action);
        }
        self.confirmed.insert(action, now);
        ChordEvent::None
    }

    pub fn on_validation_timeout(&mut self, now: Instant) -> ChordEvent {
        if let Some((_, deadline)) = self.pending_validation {
            if now + Duration::from_millis(2) >= deadline {
                self.pending_validation = None;
                self.releasing_chord = None;
                return ChordEvent::Abort;
            }
        }
        ChordEvent::None
    }
}

// ============================================================================
// Platform Global Shortcut Service (KDE KGlobalAccel + Wayland Keystate)
// ============================================================================

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutRegistrationReport {
    pub backend: String,
    pub can_hold: bool,
    pub new_shortcut: String,
    pub followup_shortcut: String,
    pub new_error: Option<String>,
    pub followup_error: Option<String>,
}

#[derive(Debug, Clone)]
pub enum ShortcutSignal {
    Press {
        action: VoiceAction,
        provisional: bool,
    },
    Release {
        action: VoiceAction,
    },
    Abort,
}

pub struct ShortcutService {
    stop: Mutex<Arc<AtomicBool>>,
    handle: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

impl Default for ShortcutService {
    fn default() -> Self {
        Self {
            stop: Mutex::new(Arc::new(AtomicBool::new(false))),
            handle: Mutex::new(None),
        }
    }
}

impl ShortcutService {
    fn signal_stop_and_rotate(&self) -> Arc<AtomicBool> {
        let fresh = Arc::new(AtomicBool::new(false));
        let mut slot = self.stop.lock().unwrap_or_else(|e| e.into_inner());
        let old = std::mem::replace(&mut *slot, fresh.clone());
        // Permanently mark the previous generation's flag true so every prior
        // Wayland monitor thread observes it and exits cleanly.
        old.store(true, Ordering::SeqCst);
        fresh
    }

    pub fn shutdown(&self) {
        let _ = self.signal_stop_and_rotate();
        if let Ok(mut slot) = self.handle.lock() {
            if let Some(h) = slot.take() {
                h.abort();
            }
        }
        #[cfg(target_os = "linux")]
        {
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let _ = deactivate_kde_shortcuts_sync();
                let _ = tx.send(());
            });
            // Never stall application exit indefinitely on an unresponsive D-Bus daemon.
            let _ = rx.recv_timeout(Duration::from_millis(800));
        }
    }

    pub fn start<F>(
        &self,
        enabled: bool,
        shortcut_new: String,
        shortcut_followup: String,
        on_signal: F,
    ) -> ShortcutRegistrationReport
    where
        F: Fn(ShortcutSignal) + Send + Sync + 'static,
    {
        // Stop any previous listener cleanly by retiring its dedicated stop flag.
        let shared_stop = self.signal_stop_and_rotate();
        if let Ok(mut slot) = self.handle.lock() {
            if let Some(h) = slot.take() {
                h.abort();
            }
        }

        if !enabled {
            #[cfg(target_os = "linux")]
            let _ = deactivate_kde_shortcuts_sync();
            return ShortcutRegistrationReport {
                backend: "Disabled".into(),
                can_hold: false,
                new_shortcut: shortcut_new,
                followup_shortcut: shortcut_followup,
                new_error: None,
                followup_error: None,
            };
        }

        #[cfg(target_os = "linux")]
        {
            let (report, task) = start_linux_shortcuts(
                shared_stop,
                shortcut_new,
                shortcut_followup,
                Arc::new(on_signal),
            );
            if let Ok(mut slot) = self.handle.lock() {
                *slot = task;
            }
            report
        }

        #[cfg(not(target_os = "linux"))]
        {
            let _ = (shared_stop, on_signal);
            let parsed_new = parse_shortcut(&shortcut_new);
            let parsed_follow = parse_shortcut(&shortcut_followup);
            ShortcutRegistrationReport {
                backend: "Desktop Shortcuts".into(),
                can_hold: false,
                new_shortcut: parsed_new
                    .as_ref()
                    .map(|p| p.canonical.clone())
                    .unwrap_or(shortcut_new),
                followup_shortcut: parsed_follow
                    .as_ref()
                    .map(|p| p.canonical.clone())
                    .unwrap_or(shortcut_followup),
                new_error: parsed_new.err(),
                followup_error: parsed_follow.err(),
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn is_kde_desktop() -> bool {
    std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .split(':')
        .any(|part| matches!(part.to_ascii_lowercase().as_str(), "kde" | "plasma"))
}

#[cfg(target_os = "linux")]
fn deactivate_kde_shortcuts_sync() -> Result<(), String> {
    if !is_kde_desktop() {
        return Ok(());
    }
    let conn = zbus::blocking::Connection::session().map_err(|e| e.to_string())?;
    let proxy = zbus::blocking::Proxy::new(
        &conn,
        "org.kde.kglobalaccel",
        "/kglobalaccel",
        "org.kde.KGlobalAccel",
    )
    .map_err(|e| e.to_string())?;
    for action in [VoiceAction::NewTask, VoiceAction::FollowUp] {
        let id = vec![
            APP_ID.to_string(),
            action.action_id().to_string(),
            "LM Code".to_string(),
            action.description().to_string(),
        ];
        let _: Result<(), _> = proxy.call("setInactive", &(id,));
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn check_kwin_supports_modifier_only(conn: &zbus::blocking::Connection) -> bool {
    let Ok(proxy) = zbus::blocking::Proxy::new(conn, "org.kde.KWin", "/KWin", "org.kde.KWin")
    else {
        return false;
    };
    let Ok(info): Result<String, _> = proxy.call("supportInformation", &()) else {
        return false;
    };
    static RE: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"KWin version:\s*(\d+)\.(\d+)").unwrap());
    if let Some(caps) = RE.captures(&info) {
        let major: u32 = caps[1].parse().unwrap_or(0);
        let minor: u32 = caps[2].parse().unwrap_or(0);
        return (major, minor) >= (6, 1);
    }
    false
}

#[cfg(target_os = "linux")]
fn register_kde_action(
    proxy: &zbus::blocking::Proxy<'_>,
    action: VoiceAction,
    parsed: &ParsedShortcut,
    kwin_mod_only_ok: bool,
) -> Result<(), String> {
    if parsed.modifier_only && !kwin_mod_only_ok {
        return Err("Modifier-only shortcuts require KDE Plasma 6.1 or later.".into());
    }
    let action_id = vec![
        APP_ID.to_string(),
        action.action_id().to_string(),
        "LM Code".to_string(),
        action.description().to_string(),
    ];
    let seq: (Vec<i32>,) = (vec![parsed.qt_key, 0, 0, 0],);

    let available: bool = proxy
        .call("globalShortcutAvailable", &(seq.clone(), APP_ID))
        .unwrap_or(true);
    if !available {
        let owners: Vec<(String, String, String, String)> = proxy
            .call("getGlobalShortcutsByKey", &(parsed.qt_key,))
            .unwrap_or_default();
        let conflict = owners
            .iter()
            .find(|o| o.0 != action.action_id() || o.2 != APP_ID);
        if let Some(owner) = conflict {
            let owner_app = if !owner.3.is_empty() {
                &owner.3
            } else if !owner.2.is_empty() {
                &owner.2
            } else {
                &owner.0
            };
            return Err(format!(
                "`{}` is already assigned to {} ({}). Choose a different shortcut.",
                parsed.canonical, owner_app, owner.1
            ));
        }
    }

    let _: () = proxy
        .call("doRegister", &(action_id.clone(),))
        .map_err(|e| format!("Could not register shortcut with KDE: {e}"))?;

    // SET_PRESENT (2) | NO_AUTOLOAD (4) = 6
    let result: Vec<(Vec<i32>,)> = proxy
        .call("setShortcutKeys", &(action_id, vec![seq], 6u32))
        .map_err(|e| format!("KDE rejected shortcut `{}`: {e}", parsed.canonical))?;

    let applied = result
        .first()
        .and_then(|s| s.0.first())
        .copied()
        .unwrap_or(0);
    if applied != parsed.qt_key {
        return Err(format!("KDE could not apply `{}`.", parsed.canonical));
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn start_linux_shortcuts(
    stop: Arc<AtomicBool>,
    shortcut_new: String,
    shortcut_followup: String,
    on_signal: Arc<dyn Fn(ShortcutSignal) + Send + Sync>,
) -> (
    ShortcutRegistrationReport,
    Option<tauri::async_runtime::JoinHandle<()>>,
) {
    let mut report = ShortcutRegistrationReport {
        backend: if is_kde_desktop() {
            "KDE Global Shortcuts".into()
        } else {
            "Desktop Shortcuts".into()
        },
        can_hold: false,
        new_shortcut: shortcut_new.clone(),
        followup_shortcut: shortcut_followup.clone(),
        new_error: None,
        followup_error: None,
    };

    let parsed_new = parse_shortcut(&shortcut_new);
    let parsed_followup = parse_shortcut(&shortcut_followup);
    if let Ok(ref p) = parsed_new {
        report.new_shortcut = p.canonical.clone();
    } else if let Err(ref e) = parsed_new {
        report.new_error = Some(e.clone());
    }
    if let Ok(ref p) = parsed_followup {
        report.followup_shortcut = p.canonical.clone();
    } else if let Err(ref e) = parsed_followup {
        report.followup_error = Some(e.clone());
    }
    if let (Ok(ref a), Ok(ref b)) = (&parsed_new, &parsed_followup) {
        if a.canonical == b.canonical {
            report.followup_error =
                Some("Follow-up shortcut must differ from the New Task shortcut.".into());
            return (report, None);
        }
    }

    if !is_kde_desktop() {
        if report.new_error.is_none() && parsed_new.as_ref().is_ok_and(|p| p.modifier_only) {
            report.new_error = Some(
                "Modifier-only shortcuts require KDE Plasma 6.1+ Wayland. Use a modifier + key on this desktop."
                    .into(),
            );
        }
        if report.followup_error.is_none()
            && parsed_followup.as_ref().is_ok_and(|p| p.modifier_only)
        {
            report.followup_error = Some(
                "Modifier-only shortcuts require KDE Plasma 6.1+ Wayland. Use a modifier + key on this desktop."
                    .into(),
            );
        }
        return (report, None);
    }

    let conn = match zbus::blocking::Connection::session() {
        Ok(c) => c,
        Err(err) => {
            report.new_error = Some(format!("Session D-Bus unavailable: {err}"));
            return (report, None);
        }
    };
    let accel = match zbus::blocking::Proxy::new(
        &conn,
        "org.kde.kglobalaccel",
        "/kglobalaccel",
        "org.kde.KGlobalAccel",
    ) {
        Ok(p) => p,
        Err(err) => {
            report.new_error = Some(format!("KDE Global Shortcuts unavailable: {err}"));
            return (report, None);
        }
    };

    let kwin_mod_only = check_kwin_supports_modifier_only(&conn);
    let mut active_bindings: HashMap<VoiceAction, ParsedShortcut> = HashMap::new();

    if let Ok(ref p) = parsed_new {
        match register_kde_action(&accel, VoiceAction::NewTask, p, kwin_mod_only) {
            Ok(()) => {
                active_bindings.insert(VoiceAction::NewTask, p.clone());
            }
            Err(e) => report.new_error = Some(e),
        }
    }
    if let Ok(ref p) = parsed_followup {
        match register_kde_action(&accel, VoiceAction::FollowUp, p, kwin_mod_only) {
            Ok(()) => {
                active_bindings.insert(VoiceAction::FollowUp, p.clone());
            }
            Err(e) => report.followup_error = Some(e),
        }
    }

    if active_bindings.is_empty() {
        return (report, None);
    }

    let component_path: zbus::zvariant::OwnedObjectPath =
        match accel.call("getComponent", &(APP_ID,)) {
            Ok(path) => path,
            Err(err) => {
                report.new_error = Some(format!("Could not bind KDE shortcut component: {err}"));
                return (report, None);
            }
        };

    let has_wayland = wayland_keystate::wayland_socket_path().is_some();
    let has_modifier_only = active_bindings.values().any(|p| p.modifier_only);
    report.can_hold = !has_modifier_only || has_wayland;
    if has_wayland && has_modifier_only {
        report.backend = "KDE Global Shortcuts + Wayland Keystate".into();
    }

    let tracker = Arc::new(Mutex::new(MultiChordTracker::default()));
    {
        let mut t = tracker.lock().unwrap_or_else(|e| e.into_inner());
        for (&action, parsed) in &active_bindings {
            if parsed.modifier_only {
                t.set_chord(action, parsed.kwin_mask);
            }
        }
    }

    // Spawn pure-Rust Wayland modifier monitor when running on Wayland.
    if has_wayland {
        let stop_wl = stop.clone();
        let tracker_wl = tracker.clone();
        let signal_wl = on_signal.clone();
        let prev_mask = Arc::new(Mutex::new(None::<u32>));
        let _ = wayland_keystate::spawn_monitor(stop_wl.clone(), move |mask| {
            let mut prev_slot = prev_mask.lock().unwrap_or_else(|e| e.into_inner());
            let prev = match *prev_slot {
                None => {
                    *prev_slot = Some(mask);
                    return;
                }
                Some(old) => {
                    *prev_slot = Some(mask);
                    old
                }
            };
            drop(prev_slot);
            let event = {
                let mut t = tracker_wl.lock().unwrap_or_else(|e| e.into_inner());
                t.on_modifier_mask(prev, mask, Instant::now())
            };
            dispatch_chord_event(event, tracker_wl.clone(), signal_wl.clone());
        });
    }

    // Spawn async D-Bus signal listener for KGlobalAccel press/release events.
    let task = tauri::async_runtime::spawn(async move {
        let Ok(async_conn) = zbus::Connection::session().await else {
            return;
        };
        let Ok(component) = zbus::Proxy::new(
            &async_conn,
            "org.kde.kglobalaccel",
            component_path,
            "org.kde.kglobalaccel.Component",
        )
        .await
        else {
            return;
        };
        let Ok(mut pressed_stream) = component.receive_signal("globalShortcutPressed").await else {
            return;
        };
        let Ok(mut released_stream) = component.receive_signal("globalShortcutReleased").await
        else {
            return;
        };

        use futures_util::StreamExt;
        loop {
            if stop.load(Ordering::Acquire) {
                break;
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(200)) => continue,
                Some(msg) = pressed_stream.next() => {
                    if let Ok((comp, act, _ts)) = msg.body().deserialize::<(String, String, i64)>() {
                        if comp.split('|').next() != Some(APP_ID) {
                            continue;
                        }
                        let Some(action) = (match act.as_str() {
                            ACTION_NEW => Some(VoiceAction::NewTask),
                            ACTION_FOLLOWUP => Some(VoiceAction::FollowUp),
                            _ => None,
                        }) else {
                            continue;
                        };
                        let is_mod_only = active_bindings
                            .get(&action)
                            .is_some_and(|p| p.modifier_only);
                        if is_mod_only && has_wayland {
                            let ev = {
                                let mut t = tracker.lock().unwrap_or_else(|e| e.into_inner());
                                t.on_kwin_confirm(action, Instant::now())
                            };
                            dispatch_chord_event(ev, tracker.clone(), on_signal.clone());
                        } else {
                            on_signal(ShortcutSignal::Press { action, provisional: false });
                        }
                    }
                }
                Some(msg) = released_stream.next() => {
                    if let Ok((comp, act, _ts)) = msg.body().deserialize::<(String, String, i64)>() {
                        if comp.split('|').next() != Some(APP_ID) {
                            continue;
                        }
                        let Some(action) = (match act.as_str() {
                            ACTION_NEW => Some(VoiceAction::NewTask),
                            ACTION_FOLLOWUP => Some(VoiceAction::FollowUp),
                            _ => None,
                        }) else {
                            continue;
                        };
                        let is_mod_only = active_bindings
                            .get(&action)
                            .is_some_and(|p| p.modifier_only);
                        if !is_mod_only {
                            on_signal(ShortcutSignal::Release { action });
                        }
                    }
                }
            }
        }
    });

    (report, Some(task))
}

#[cfg(target_os = "linux")]
fn dispatch_chord_event(
    event: ChordEvent,
    tracker: Arc<Mutex<MultiChordTracker>>,
    on_signal: Arc<dyn Fn(ShortcutSignal) + Send + Sync>,
) {
    match event {
        ChordEvent::None => {}
        ChordEvent::ProvisionalPress(action) => {
            on_signal(ShortcutSignal::Press {
                action,
                provisional: true,
            });
        }
        ChordEvent::ConfirmedRelease(action) => {
            on_signal(ShortcutSignal::Release { action });
        }
        ChordEvent::Abort => {
            on_signal(ShortcutSignal::Abort);
        }
        ChordEvent::StartValidationTimer { delay_ms, .. } => {
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                let timeout_ev = {
                    let mut t = tracker.lock().unwrap_or_else(|e| e.into_inner());
                    t.on_validation_timeout(Instant::now())
                };
                if matches!(timeout_ev, ChordEvent::Abort) {
                    on_signal(ShortcutSignal::Abort);
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kglobalaccel_component_id_never_ends_with_desktop() {
        assert!(!APP_ID.ends_with(".desktop"));
    }

    #[test]
    fn parses_modifier_only_and_regular_shortcuts() {
        let new_sc = parse_shortcut("win+shift").unwrap();
        assert_eq!(new_sc.canonical, "Shift+Super");
        assert!(new_sc.modifier_only);
        assert_eq!(new_sc.kwin_mask, (1 << 5) | (1 << 6));

        let follow_sc = parse_shortcut("alt+meta").unwrap();
        assert_eq!(follow_sc.canonical, "Alt+Super");
        assert!(follow_sc.modifier_only);
        assert_eq!(follow_sc.kwin_mask, (1 << 3) | (1 << 6));

        let regular = parse_shortcut("ctrl+shift+k").unwrap();
        assert_eq!(regular.canonical, "Ctrl+Shift+K");
        assert!(!regular.modifier_only);

        let fn_key = parse_shortcut("f9").unwrap();
        assert_eq!(fn_key.canonical, "F9");
        assert!(!fn_key.modifier_only);

        assert!(parse_shortcut("Super").is_err());
        assert!(parse_shortcut("K").is_err());
        assert!(parse_shortcut("").is_err());
    }

    #[test]
    fn gesture_engine_supports_hold_and_double_press_and_isolates_actions() {
        let mut g = GestureEngine::new(true, true);
        let t0 = Instant::now();

        // Hold > DOUBLE_PRESS_MS -> sends on release
        assert_eq!(
            g.on_press(VoiceAction::NewTask, true, t0),
            GestureCommand::StartRecording {
                action: VoiceAction::NewTask,
                provisional: true,
            }
        );
        assert_eq!(
            g.on_release(VoiceAction::NewTask, t0 + Duration::from_millis(900)),
            GestureCommand::StopAndSend {
                action: VoiceAction::NewTask
            }
        );

        // Double press within window -> locks hands-free; pressing OTHER action is ignored; same action stops.
        let t1 = t0 + Duration::from_secs(2);
        g.on_press(VoiceAction::FollowUp, true, t1);
        assert!(matches!(
            g.on_release(VoiceAction::FollowUp, t1 + Duration::from_millis(80)),
            GestureCommand::ConfirmRecording {
                action: VoiceAction::FollowUp,
                tap_window_ms: Some(_)
            }
        ));
        // Wrong action during double-press window is ignored:
        assert_eq!(
            g.on_press(VoiceAction::NewTask, true, t1 + Duration::from_millis(140)),
            GestureCommand::None
        );
        // Same action locks hands-free:
        assert_eq!(
            g.on_press(VoiceAction::FollowUp, true, t1 + Duration::from_millis(180)),
            GestureCommand::None
        );
        assert_eq!(
            g.on_release(VoiceAction::FollowUp, t1 + Duration::from_millis(230)),
            GestureCommand::LockHandsFree {
                action: VoiceAction::FollowUp
            }
        );
        // While hands-free, tapping NewTask is ignored; tapping FollowUp stops and sends:
        assert_eq!(
            g.on_press(VoiceAction::NewTask, false, t1 + Duration::from_secs(5)),
            GestureCommand::None
        );
        assert_eq!(
            g.on_press(VoiceAction::FollowUp, false, t1 + Duration::from_secs(6)),
            GestureCommand::StopAndSend {
                action: VoiceAction::FollowUp
            }
        );
    }

    #[test]
    fn chord_tracker_handles_staggered_release_and_aborts_three_key_chords() {
        let mut t = MultiChordTracker::default();
        let shift = kwin_modifier_bit("Shift");
        let super_key = kwin_modifier_bit("Super");
        let alt = kwin_modifier_bit("Alt");
        t.set_chord(VoiceAction::NewTask, shift | super_key);
        t.set_chord(VoiceAction::FollowUp, alt | super_key);

        let t0 = Instant::now();
        assert_eq!(
            t.on_modifier_mask(shift, shift | super_key, t0),
            ChordEvent::ProvisionalPress(VoiceAction::NewTask)
        );
        // Staggered release: lift Shift 180ms before lifting Super (must NOT abort!)
        assert_eq!(
            t.on_modifier_mask(
                shift | super_key,
                super_key,
                t0 + Duration::from_millis(180)
            ),
            ChordEvent::None
        );
        // Lift Super -> starts validation timer; KWin confirms -> ConfirmedRelease
        assert!(matches!(
            t.on_modifier_mask(super_key, 0, t0 + Duration::from_millis(360)),
            ChordEvent::StartValidationTimer {
                action: VoiceAction::NewTask,
                ..
            }
        ));
        assert_eq!(
            t.on_kwin_confirm(VoiceAction::NewTask, t0 + Duration::from_millis(380)),
            ChordEvent::ConfirmedRelease(VoiceAction::NewTask)
        );

        // Extra modifier pressed (Shift+Super+Alt) -> immediate Abort!
        let t1 = t0 + Duration::from_secs(2);
        assert_eq!(
            t.on_modifier_mask(0, shift | super_key, t1),
            ChordEvent::ProvisionalPress(VoiceAction::NewTask)
        );
        assert_eq!(
            t.on_modifier_mask(
                shift | super_key,
                shift | super_key | alt,
                t1 + Duration::from_millis(50)
            ),
            ChordEvent::Abort
        );
    }

    #[cfg(unix)]
    #[test]
    fn wayland_keystate_wire_protocol_round_trips_over_unix_socket() {
        use std::os::unix::net::UnixStream;

        let (client, mut server) = UnixStream::pair().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_server = stop.clone();

        let server_thread = std::thread::spawn(move || {
            let mut hdr = [0u8; 8];
            let mut read_pkt = |s: &mut UnixStream| -> (u32, u16, Vec<u8>) {
                s.read_exact(&mut hdr).unwrap();
                let obj = u32::from_ne_bytes(hdr[0..4].try_into().unwrap());
                let w = u32::from_ne_bytes(hdr[4..8].try_into().unwrap());
                let size = (w >> 16) as usize;
                let op = (w & 0xffff) as u16;
                let mut p = vec![0u8; size - 8];
                if !p.is_empty() {
                    s.read_exact(&mut p).unwrap();
                }
                (obj, op, p)
            };
            let send_pkt = |s: &mut UnixStream, obj: u32, op: u16, payload: &[u8]| {
                let sz = (8 + payload.len()) as u32;
                let mut out = Vec::new();
                out.extend_from_slice(&obj.to_ne_bytes());
                out.extend_from_slice(&((sz << 16) | u32::from(op)).to_ne_bytes());
                out.extend_from_slice(payload);
                s.write_all(&out).unwrap();
            };

            // Client sends get_registry(2) and sync(3)
            let (obj, op, _) = read_pkt(&mut server);
            assert_eq!((obj, op), (1, 1));
            let (obj, op, _) = read_pkt(&mut server);
            assert_eq!((obj, op), (1, 0));

            // Server advertises org_kde_kwin_keystate v5 then callback done(3)
            let iface = b"org_kde_kwin_keystate\0";
            let mut global_payload = Vec::new();
            global_payload.extend_from_slice(&42u32.to_ne_bytes());
            global_payload.extend_from_slice(&(iface.len() as u32).to_ne_bytes());
            global_payload.extend_from_slice(iface);
            while global_payload.len() % 4 != 0 {
                global_payload.push(0);
            }
            global_payload.extend_from_slice(&5u32.to_ne_bytes());
            send_pkt(&mut server, 2, 0, &global_payload);
            send_pkt(&mut server, 3, 0, &0u32.to_ne_bytes());

            // Client sends bind(42 -> 4), fetchStates(4), sync(5)
            let (obj, op, _) = read_pkt(&mut server);
            assert_eq!((obj, op), (2, 0));
            let (obj, op, _) = read_pkt(&mut server);
            assert_eq!((obj, op), (4, 0));
            let (obj, op, _) = read_pkt(&mut server);
            assert_eq!((obj, op), (1, 0));

            // Server sends initial done(5), then Shift pressed (key=5, state=3) + Meta pressed (key=6, state=3)
            send_pkt(&mut server, 5, 0, &0u32.to_ne_bytes());
            let mut ev1 = Vec::new();
            ev1.extend_from_slice(&5u32.to_ne_bytes());
            ev1.extend_from_slice(&3u32.to_ne_bytes());
            send_pkt(&mut server, 4, 0, &ev1);

            let mut ev2 = Vec::new();
            ev2.extend_from_slice(&6u32.to_ne_bytes());
            ev2.extend_from_slice(&3u32.to_ne_bytes());
            send_pkt(&mut server, 4, 0, &ev2);

            std::thread::sleep(Duration::from_millis(60));
            stop_server.store(true, Ordering::SeqCst);
        });

        let seen = Arc::new(Mutex::new(Vec::<u32>::new()));
        let seen_cb = seen.clone();
        wayland_keystate::run_on_stream(client, stop, move |mask| {
            seen_cb.lock().unwrap().push(mask);
        })
        .unwrap();
        server_thread.join().unwrap();

        let observed = seen.lock().unwrap().clone();
        assert_eq!(observed, vec![0, 1 << 5, (1 << 5) | (1 << 6)]);
    }
}
