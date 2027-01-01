//! Interactive user-facing terminal: a real PTY (ConPTY on Windows, forkpty
//! elsewhere) running the system shell inside the workspace directory.
//!
//! Sessions persist while the app runs so the inspector can close and reattach
//! without killing the shell. A capped scrollback buffer replays on attach.
//! This is separate from the model's `sandbox::TerminalRegistry`, which is a
//! sentinel-driven command pipe, not an interactive console.

use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// Scrollback replayed when the UI reattaches to a live session.
const REPLAY_CAP: usize = 256 * 1024;
const MAX_SESSIONS: usize = 8;
const MAX_INPUT: usize = 64 * 1024;
const MAX_OSC_BYTES: usize = 4096;
const MAX_META_TEXT_CHARS: usize = 256;
const META_SETTLE_DELAY: Duration = Duration::from_millis(120);
const META_POLL_INTERVAL: Duration = Duration::from_millis(1000);
const META_OUTPUT_THROTTLE: Duration = Duration::from_millis(200);

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalMeta {
    pub cwd: Option<String>,
    pub home: Option<String>,
    pub title: Option<String>,
    pub process_name: Option<String>,
}

#[derive(Debug, Default)]
enum OscState {
    #[default]
    Normal,
    Esc,
    OscBuf,
    OscEsc,
}

#[derive(Debug, Default)]
struct OscParser {
    state: OscState,
    buf: String,
    overflow: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum OscEvent {
    Title(Option<String>),
    Cwd { path: String, remote: bool },
}

fn sanitize_meta_text(raw: &str) -> Option<String> {
    let mut cleaned = String::with_capacity(raw.len().min(MAX_META_TEXT_CHARS));
    for ch in raw.chars() {
        if ch.is_control() {
            cleaned.push(' ');
        } else {
            cleaned.push(ch);
        }
    }
    let normalized = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() {
        return None;
    }
    Some(normalized.chars().take(MAX_META_TEXT_CHARS).collect())
}

fn percent_decode_path(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// This computer's name as the user wrote it.
pub(crate) fn machine_name() -> Option<String> {
    static HOSTNAME: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    HOSTNAME
        .get_or_init(|| {
            std::env::var("HOSTNAME")
                .or_else(|_| std::env::var("COMPUTERNAME"))
                .ok()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    std::fs::read_to_string("/etc/hostname")
                        .ok()
                        .map(|s| s.trim().to_owned())
                        .filter(|s| !s.is_empty())
                })
        })
        .clone()
}

fn local_hostname() -> Option<String> {
    machine_name().map(|name| name.to_ascii_lowercase())
}

fn parse_osc7_cwd(payload: &str) -> Option<(String, bool)> {
    let url = tauri::Url::parse(payload.trim()).ok()?;
    if url.scheme() != "file" {
        return None;
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let remote = !host.is_empty()
        && host != "localhost"
        && local_hostname().as_deref() != Some(host.as_str());
    let mut path = percent_decode_path(url.path());
    if path.is_empty() {
        return None;
    }
    // Windows file URIs encode drive paths as `/C:/Users/...`.
    let bytes = path.as_bytes();
    if bytes.len() >= 3 && bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() && bytes[2] == b':' {
        path.remove(0);
    }
    let clean = sanitize_meta_text(&path)?;
    Some((clean, remote))
}

impl OscParser {
    fn feed(&mut self, text: &str) -> Vec<OscEvent> {
        let mut events = Vec::new();
        for ch in text.chars() {
            match self.state {
                OscState::Normal => {
                    if ch == '\x1b' {
                        self.state = OscState::Esc;
                    }
                }
                OscState::Esc => match ch {
                    ']' => {
                        self.buf.clear();
                        self.overflow = false;
                        self.state = OscState::OscBuf;
                    }
                    '\x1b' => {}
                    _ => self.state = OscState::Normal,
                },
                OscState::OscBuf => match ch {
                    '\x07' => {
                        if !self.overflow {
                            if let Some(ev) = Self::dispatch(&self.buf) {
                                events.push(ev);
                            }
                        }
                        self.buf.clear();
                        self.overflow = false;
                        self.state = OscState::Normal;
                    }
                    '\x1b' => self.state = OscState::OscEsc,
                    _ => {
                        if self.buf.len() + ch.len_utf8() <= MAX_OSC_BYTES {
                            self.buf.push(ch);
                        } else {
                            self.overflow = true;
                        }
                    }
                },
                OscState::OscEsc => match ch {
                    '\\' | '\x07' => {
                        if !self.overflow {
                            if let Some(ev) = Self::dispatch(&self.buf) {
                                events.push(ev);
                            }
                        }
                        self.buf.clear();
                        self.overflow = false;
                        self.state = OscState::Normal;
                    }
                    '\x1b' => {}
                    _ => {
                        self.buf.clear();
                        self.overflow = false;
                        self.state = OscState::Normal;
                    }
                },
            }
        }
        events
    }

    fn dispatch(raw: &str) -> Option<OscEvent> {
        let (code, payload) = raw.split_once(';')?;
        match code {
            "0" | "2" => Some(OscEvent::Title(sanitize_meta_text(payload))),
            "7" => parse_osc7_cwd(payload).map(|(path, remote)| OscEvent::Cwd { path, remote }),
            _ => None,
        }
    }
}

fn normalized_shell_name(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(raw)
        .trim_start_matches('-')
        .to_ascii_lowercase();
    base.strip_suffix(".exe").unwrap_or(&base).to_string()
}

#[derive(Default)]
struct MetaState {
    osc: OscParser,
    osc_cwd: Option<String>,
    osc_cwd_remote: bool,
    osc_title: Option<String>,
    current: TerminalMeta,
    last_emitted: TerminalMeta,
    last_probe: Option<Instant>,
}

#[derive(Default)]
struct MetaWake {
    dirty: bool,
    attached: bool,
    exited: bool,
}

/// Folders with an open terminal, so nothing removes them.
pub(crate) fn folders(state: &crate::AppState) -> Vec<std::path::PathBuf> {
    let Ok(sessions) = state.pty_sessions.lock() else { return Vec::new() };
    sessions
        .values()
        .filter(|session| session.exit_code.lock().is_ok_and(|code| code.is_none()))
        .filter_map(|session| session.meta.lock().ok()?.current.cwd.clone())
        .map(std::path::PathBuf::from)
        .collect()
}

pub struct PtySession {
    id: String,
    // MasterPty is Send but not Sync; the mutex makes the session shareable.
    master: Mutex<Box<dyn MasterPty + Send>>,
    // Bounded channel to a dedicated writer thread so a paused/stalled shell
    // (Ctrl-S / SIGSTOP) never wedges Tokio worker threads or the UI thread.
    input_tx: Mutex<Option<std::sync::mpsc::SyncSender<Vec<u8>>>>,
    child: Mutex<Box<dyn Child + Send + Sync>>,
    // Separate handle for termination: the exit watcher holds `child` across
    // wait(), so locking `child` to kill a live shell would deadlock.
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    output: Mutex<OutputState>,
    meta: Mutex<MetaState>,
    meta_wake: Arc<(Mutex<MetaWake>, Condvar)>,
    shell_name: String,
    exit_code: Mutex<Option<u32>>,
    #[cfg(unix)]
    pid: Option<u32>,
}

#[derive(Default)]
struct OutputState {
    buffer: String,
    pending: Vec<u8>,
    sink: Option<tauri::ipc::Channel<Value>>,
    queued: String,
    inflight: Option<u64>,
    next_seq: u64,
    skipped: usize,
}

fn queue_output(output: &mut OutputState, text: &str) {
    if output.sink.is_none() {
        return;
    }
    output.queued.push_str(text);
    if output.queued.len() > REPLAY_CAP {
        let mut excess = output.queued.len() - REPLAY_CAP;
        while !output.queued.is_char_boundary(excess) {
            excess += 1;
        }
        output.queued.drain(..excess);
        output.skipped += excess;
    }
}
fn send_pending(output: &mut OutputState) {
    if output.inflight.is_some() || output.queued.is_empty() {
        return;
    }
    let Some(sink) = output.sink.as_ref() else {
        return;
    };
    let mut end = output.queued.len().min(64 * 1024);
    while !output.queued.is_char_boundary(end) {
        end -= 1;
    }
    let mut data: String = output.queued.drain(..end).collect();
    if output.skipped > 0 {
        data = format!(
            "\r\n[LM Code skipped {} output bytes while the terminal was busy]\r\n{data}",
            output.skipped
        );
        output.skipped = 0;
    }
    output.next_seq = output.next_seq.wrapping_add(1);
    let seq = output.next_seq;
    output.inflight = Some(seq);
    if sink
        .send(json!({"type":"output", "data":data, "seq":seq}))
        .is_err()
    {
        output.sink = None;
        output.inflight = None;
        output.queued.clear();
    }
}

// PTYs split arbitrary bytes, including the middle of UTF-8 characters.
pub(crate) fn decode(pending: &mut Vec<u8>, bytes: &[u8], eof: bool) -> String {
    pending.extend_from_slice(bytes);
    let mut text = String::new();
    let mut consumed = 0;
    while consumed < pending.len() {
        match std::str::from_utf8(&pending[consumed..]) {
            Ok(rest) => {
                text.push_str(rest);
                consumed = pending.len();
            }
            Err(error) => {
                let end = consumed + error.valid_up_to();
                text.push_str(std::str::from_utf8(&pending[consumed..end]).unwrap_or_default());
                consumed = end;
                if let Some(length) = error.error_len() {
                    text.push('\u{fffd}');
                    consumed += length;
                } else {
                    break;
                }
            }
        }
    }
    pending.drain(..consumed);
    if eof && !pending.is_empty() {
        text.push_str(&String::from_utf8_lossy(pending));
        pending.clear();
    }
    text
}

impl PtySession {
    fn wake_meta(&self, dirty: bool, attached: Option<bool>, exited: Option<bool>) {
        let (lock, cvar) = &*self.meta_wake;
        if let Ok(mut wake) = lock.lock() {
            if dirty {
                wake.dirty = true;
            }
            if let Some(value) = attached {
                wake.attached = value;
            }
            if let Some(value) = exited {
                wake.exited = value;
            }
            cvar.notify_one();
        }
    }

    pub fn kill(&self) {
        self.wake_meta(false, Some(false), Some(true));
        if let Ok(mut tx) = self.input_tx.lock() {
            let _ = tx.take();
        }
        if self.exit_code.lock().is_ok_and(|code| code.is_some()) {
            return;
        }
        #[cfg(unix)]
        let foreground = self
            .master
            .lock()
            .ok()
            .and_then(|master| master.process_group_leader());
        if let Ok(mut killer) = self.killer.lock() {
            let _ = killer.kill();
        }
        #[cfg(unix)]
        for group in [foreground, self.pid.and_then(|pid| i32::try_from(pid).ok())]
            .into_iter()
            .flatten()
        {
            if let Some(pid) = rustix::process::Pid::from_raw(group) {
                let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::KILL);
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn probe_linux_proc(session: &PtySession) -> (Option<String>, Option<String>) {
    let fg_pgrp = session
        .master
        .lock()
        .ok()
        .and_then(|master| master.process_group_leader())
        .filter(|pg| *pg > 0)
        .map(|pg| pg as u32);
    let shell_pid = session.pid;
    let process_name = fg_pgrp.and_then(|pg| {
        if Some(pg) == shell_pid {
            return None;
        }
        let comm = std::fs::read_to_string(format!("/proc/{pg}/comm")).ok()?;
        let clean = sanitize_meta_text(&comm)?;
        if normalized_shell_name(&clean) == session.shell_name {
            None
        } else {
            Some(clean)
        }
    });
    let fg_cwd = fg_pgrp
        .and_then(|pg| std::fs::read_link(format!("/proc/{pg}/cwd")).ok())
        .and_then(|p| p.to_str().map(ToOwned::to_owned));
    let shell_cwd = shell_pid
        .and_then(|pid| std::fs::read_link(format!("/proc/{pid}/cwd")).ok())
        .and_then(|p| p.to_str().map(ToOwned::to_owned));
    (fg_cwd.or(shell_cwd), process_name)
}

#[cfg(not(target_os = "linux"))]
fn probe_linux_proc(_session: &PtySession) -> (Option<String>, Option<String>) {
    (None, None)
}

fn emit_meta_if_changed(session: &PtySession, snapshot: TerminalMeta) {
    let payload = json!({
        "type": "meta",
        "cwd": snapshot.cwd,
        "home": snapshot.home,
        "title": snapshot.title,
        "processName": snapshot.process_name,
    });
    emit(session, payload);
}

fn refresh_meta(session: &PtySession, emit_event: bool) -> TerminalMeta {
    let exited = session.exit_code.lock().is_ok_and(|slot| slot.is_some());
    let (proc_cwd, proc_name) = if exited {
        (None, None)
    } else {
        probe_linux_proc(session)
    };
    let (snapshot, changed) = {
        let Ok(mut meta) = session.meta.lock() else {
            return TerminalMeta::default();
        };
        meta.last_probe = Some(Instant::now());
        let is_ssh_remote = meta.osc_cwd_remote
            && proc_name
                .as_deref()
                .is_some_and(|name| name.eq_ignore_ascii_case("ssh"));
        if !is_ssh_remote {
            if let Some(cwd) = proc_cwd {
                meta.current.cwd = Some(cwd);
            } else if let Some(cwd) = meta.osc_cwd.clone() {
                meta.current.cwd = Some(cwd);
            }
        } else if let Some(cwd) = meta.osc_cwd.clone() {
            meta.current.cwd = Some(cwd);
        }
        meta.current.process_name = if exited { None } else { proc_name };
        meta.current.title = meta.osc_title.clone();
        let snap = meta.current.clone();
        let changed = snap != meta.last_emitted;
        if changed && emit_event {
            meta.last_emitted = snap.clone();
        }
        (snap, changed)
    };
    if changed && emit_event {
        emit_meta_if_changed(session, snapshot.clone());
    }
    snapshot
}

pub type PtyRegistry = Mutex<HashMap<String, Arc<PtySession>>>;

fn emit(session: &PtySession, event: Value) {
    if let Ok(output) = session.output.lock() {
        if let Some(channel) = output.sink.as_ref() {
            let _ = channel.send(event);
        }
    }
}

fn lock<'a, T>(mutex: &'a Mutex<T>) -> Result<std::sync::MutexGuard<'a, T>, String> {
    mutex
        .lock()
        .map_err(|_| "Terminal state lock is unavailable.".into())
}

fn spawn_session(
    cwd: &str,
    cols: u16,
    rows: u16,
    configured_shell: Option<&str>,
) -> Result<Arc<PtySession>, String> {
    #[cfg(windows)]
    let shell = "powershell.exe";
    #[cfg(not(windows))]
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());

    let shell = configured_shell
        .filter(|shell| !shell.is_empty())
        .unwrap_or(shell.as_ref());
    let mut command = CommandBuilder::new(shell);
    if shell.to_ascii_lowercase().contains("powershell")
        || shell.to_ascii_lowercase().contains("pwsh")
    {
        command.arg("-NoLogo");
    }
    command.env("TERM", "xterm-256color");
    let shell_name = normalized_shell_name(shell);
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()
        .filter(|value| !value.is_empty());
    let initial_cwd = if cwd.is_empty() {
        home.clone()
    } else {
        Some(cwd.to_string())
    };
    if let Some(dir) = initial_cwd.as_deref() {
        command.cwd(dir);
    }
    spawn_command(command, cols, rows, initial_cwd, home, shell_name)
}

/// Launch a provider directly, never interpolating account settings into a shell.
pub(crate) fn open_agent(
    state: &crate::AppState,
    command: CommandBuilder,
) -> Result<String, String> {
    let session = spawn_command(command, 96, 20, None, None, String::new())?;
    insert_session(&mut *lock(&state.pty_sessions)?, session)
}

pub(crate) fn agent_exited(state: &crate::AppState, id: &str) -> bool {
    state
        .pty_sessions
        .lock()
        .ok()
        .and_then(|sessions| sessions.get(id).cloned())
        .is_none_or(|s| s.exit_code.lock().map_or(true, |code| code.is_some()))
}

fn spawn_command(
    command: CommandBuilder,
    cols: u16,
    rows: u16,
    initial_cwd: Option<String>,
    home: Option<String>,
    shell_name: String,
) -> Result<Arc<PtySession>, String> {
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: rows.clamp(1, 500),
            cols: cols.clamp(1, 500),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| format!("Could not allocate a terminal: {error}"))?;

    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| format!("Could not start the shell: {error}"))?;
    let killer = child.clone_killer();
    #[cfg(unix)]
    let pid = child.process_id();
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|error| format!("Could not read terminal output: {error}"))?;
    let mut writer = pair
        .master
        .take_writer()
        .map_err(|error| format!("Could not open terminal input: {error}"))?;
    let (input_tx, input_rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(64);
    std::thread::spawn(move || {
        while let Ok(bytes) = input_rx.recv() {
            if writer.write_all(&bytes).is_err() || writer.flush().is_err() {
                break;
            }
        }
    });

    let initial_meta = TerminalMeta {
        cwd: initial_cwd,
        home,
        title: None,
        process_name: None,
    };
    let session = Arc::new(PtySession {
        id: format!("pty-{}", uuid::Uuid::new_v4()),
        master: Mutex::new(pair.master),
        input_tx: Mutex::new(Some(input_tx)),
        child: Mutex::new(child),
        killer: Mutex::new(killer),
        output: Mutex::new(OutputState::default()),
        meta: Mutex::new(MetaState {
            current: initial_meta.clone(),
            last_emitted: initial_meta,
            ..Default::default()
        }),
        meta_wake: Arc::new((Mutex::new(MetaWake::default()), Condvar::new())),
        shell_name,
        exit_code: Mutex::new(None),
        #[cfg(unix)]
        pid,
    });
    let _ = refresh_meta(&session, false);

    // PTY output -> capped scrollback buffer + OSC title/cwd parser + UI channel.
    let output_session = session.clone();
    std::thread::spawn(move || {
        let mut chunk = [0u8; 8192];
        loop {
            let count = reader.read(&mut chunk).unwrap_or(0);
            let text = if let Ok(mut output) = output_session.output.lock() {
                let text = decode(&mut output.pending, &chunk[..count], count == 0);
                output.buffer.push_str(&text);
                if output.buffer.len() > REPLAY_CAP * 2 {
                    let mut excess = output.buffer.len() - REPLAY_CAP;
                    while !output.buffer.is_char_boundary(excess) {
                        excess += 1;
                    }
                    output.buffer.drain(..excess);
                }
                queue_output(&mut output, &text);
                send_pending(&mut output);
                text
            } else {
                String::new()
            };
            if !text.is_empty() {
                let (osc_changed, should_probe) = if let Ok(mut meta) = output_session.meta.lock() {
                    let events = meta.osc.feed(&text);
                    let mut osc_changed = false;
                    for event in events {
                        match event {
                            OscEvent::Title(next_title) => {
                                if meta.osc_title != next_title {
                                    meta.osc_title = next_title;
                                    osc_changed = true;
                                }
                            }
                            OscEvent::Cwd { path, remote } => {
                                if meta.osc_cwd.as_deref() != Some(path.as_str())
                                    || meta.osc_cwd_remote != remote
                                {
                                    if remote {
                                        meta.current.cwd = Some(path.clone());
                                    }
                                    meta.osc_cwd = Some(path);
                                    meta.osc_cwd_remote = remote;
                                    osc_changed = true;
                                }
                            }
                        }
                    }
                    let should_probe = meta
                        .last_probe
                        .is_none_or(|t| t.elapsed() >= META_OUTPUT_THROTTLE);
                    (osc_changed, should_probe)
                } else {
                    (false, false)
                };
                if osc_changed || should_probe {
                    output_session.wake_meta(true, None, None);
                }
            }
            if count == 0 {
                break;
            }
        }
    });

    // Wakeable metadata monitor: refreshes foreground process & cwd after
    // input/output activity and gently while attached, exiting cleanly on close.
    let meta_weak = Arc::downgrade(&session);
    let meta_wake = session.meta_wake.clone();
    std::thread::spawn(move || loop {
        let (dirty, attached, exited) = {
            let (lock, cvar) = &*meta_wake;
            let Ok(mut wake) = lock.lock() else {
                break;
            };
            if wake.exited {
                break;
            }
            if !wake.attached {
                wake = match cvar.wait(wake) {
                    Ok(guard) => guard,
                    Err(_) => break,
                };
            } else if wake.dirty {
                let _ = cvar.wait_timeout(wake, META_SETTLE_DELAY);
                wake = match lock.lock() {
                    Ok(guard) => guard,
                    Err(_) => break,
                };
            } else {
                let (guard, _) = match cvar.wait_timeout(wake, META_POLL_INTERVAL) {
                    Ok(res) => res,
                    Err(_) => break,
                };
                wake = guard;
            }
            let dirty = wake.dirty;
            wake.dirty = false;
            (dirty, wake.attached, wake.exited)
        };
        if exited {
            break;
        }
        let Some(live) = meta_weak.upgrade() else {
            break;
        };
        if attached || dirty {
            let _ = refresh_meta(&live, attached);
        }
    });

    // Exit watcher: records the code and notifies the attached UI so it can
    // offer a restart instead of silently freezing.
    let exit_session = session.clone();
    std::thread::spawn(move || {
        let code = exit_session
            .child
            .lock()
            .map(|mut child| child.wait().map(|status| status.exit_code()).unwrap_or(1))
            .unwrap_or(1);
        if let Ok(mut slot) = exit_session.exit_code.lock() {
            *slot = Some(code);
        }
        let _ = refresh_meta(&exit_session, true);
        exit_session.wake_meta(false, Some(false), Some(true));
        emit(&exit_session, json!({"type":"exit","code":code}));
    });

    Ok(session)
}

/// Insert a freshly spawned session, honouring the session cap.
///
/// The caller spawns the shell first and inserts it afterwards, so the
/// registry lock is never held across PTY allocation or process spawn. The
/// cap is re-checked here because other sessions may have opened while this
/// shell was starting; a session that does not fit is killed instead of being
/// left running without a handle.
fn insert_session(
    sessions: &mut HashMap<String, Arc<PtySession>>,
    session: Arc<PtySession>,
) -> Result<String, String> {
    if sessions.len() >= MAX_SESSIONS {
        session.kill();
        return Err("Too many open terminals; close one first.".into());
    }
    let id = session.id.clone();
    sessions.insert(id.clone(), session);
    Ok(id)
}

fn resolve_terminal_root(
    root: Option<String>,
    bind: impl FnOnce(&str) -> Result<String, String>,
    fallback: impl FnOnce() -> Result<String, String>,
) -> Result<String, String> {
    match root {
        Some(root) if root.trim().is_empty() => Ok(String::new()),
        Some(root) => bind(&root),
        None => fallback(),
    }
}

/// Spawn a fresh shell in the workspace root. Opening is separate from
/// attaching so a remounted UI can reattach without duplicating sessions.
#[tauri::command(async)]
pub fn terminal_open(
    state: tauri::State<'_, crate::AppState>,
    cols: u16,
    rows: u16,
    root: Option<String>,
) -> Result<Value, String> {
    let root = resolve_terminal_root(
        root,
        |requested| crate::workspace_ui::bound_root(&state, requested),
        || state.database()?.workspace_path(),
    )?;
    let config = state.database()?.execution_config()?;
    // The session is created first: allocating a PTY, spawning the shell and
    // starting the reader/exit threads must never happen while the registry
    // lock is held, or one slow spawn blocks every other terminal command.
    let session = spawn_session(&root, cols, rows, Some(&config.bash_path))?;
    let initial = session
        .meta
        .lock()
        .map(|m| m.current.clone())
        .unwrap_or_default();
    let mut sessions = lock(&state.pty_sessions)?;
    let id = insert_session(&mut sessions, session)?;
    Ok(json!({
        "id": id,
        "cwd": initial.cwd,
        "home": initial.home,
    }))
}

/// Attach the UI to a live session: replays scrollback, retargets output to
/// this channel, and reports the exit code if the shell already ended.
#[tauri::command(async)]
pub fn terminal_attach(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    channel: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    let sessions = lock(&state.pty_sessions)?;
    let session = sessions
        .get(&id)
        .cloned()
        .ok_or("Terminal session no longer exists.")?;
    let exit = *lock(&session.exit_code)?;
    let snapshot = refresh_meta(&session, false);
    if let Ok(mut meta) = session.meta.lock() {
        meta.last_emitted = snapshot.clone();
    }
    {
        // Replay and live delivery share one lock: output can neither be
        // duplicated nor slip between replay and channel installation.
        let mut output = lock(&session.output)?;
        output.sink = Some(channel);
        output.inflight = None;
        output.queued = output.buffer.clone();
        output.skipped = 0;
        send_pending(&mut output);
    }
    session.wake_meta(false, Some(exit.is_none()), None);
    if let Some(code) = exit {
        emit(&session, json!({"type":"exit","code":code}));
    }
    Ok(json!({
        "id": session.id,
        "exited": exit.is_some(),
        "cwd": snapshot.cwd,
        "home": snapshot.home,
        "title": snapshot.title,
        "processName": snapshot.process_name,
    }))
}

/// xterm acknowledges only after parsing a chunk. At most one output chunk
/// can be queued in IPC; unsent output stays bounded in native memory.
#[tauri::command]
pub fn terminal_ack(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    seq: u64,
) -> Result<(), String> {
    let session = lock(&state.pty_sessions)?
        .get(&id)
        .cloned()
        .ok_or("Terminal session no longer exists.")?;
    let mut output = lock(&session.output)?;
    if output.inflight == Some(seq) {
        output.inflight = None;
        send_pending(&mut output);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn terminal_input(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    data: String,
) -> Result<(), String> {
    if data.len() > MAX_INPUT {
        return Err("Terminal input is limited to 64 KiB.".into());
    }
    let session = lock(&state.pty_sessions)?
        .get(&id)
        .cloned()
        .ok_or("Terminal session no longer exists.")?;
    let tx = lock(&session.input_tx)?
        .clone()
        .ok_or("Terminal input is closed.")?;
    let bytes = data.as_bytes().to_vec();
    match tx.try_send(bytes) {
        Ok(()) => {}
        Err(std::sync::mpsc::TrySendError::Full(_)) => {
            return Err("Terminal input buffer is full (shell may be paused).".into());
        }
        Err(std::sync::mpsc::TrySendError::Disconnected(_)) => {
            return Err("Terminal write failed: session closed.".into());
        }
    }
    if data
        .bytes()
        .any(|b| b == b'\r' || b == b'\n' || b == 0x03 || b == 0x04)
    {
        session.wake_meta(true, None, None);
    }
    Ok(())
}

#[tauri::command]
pub fn terminal_resize(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let session = lock(&state.pty_sessions)?
        .get(&id)
        .cloned()
        .ok_or("Terminal session no longer exists.")?;
    let master = lock(&session.master)?;
    master
        .resize(PtySize {
            rows: rows.clamp(1, 500),
            cols: cols.clamp(1, 500),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| format!("Terminal resize failed: {error}"))
}

#[tauri::command(async)]
pub fn terminal_close(state: tauri::State<'_, crate::AppState>, id: String) -> Result<(), String> {
    close_agent(&state, &id)
}

pub(crate) fn close_agent(state: &crate::AppState, id: &str) -> Result<(), String> {
    // Drop the registry guard before killing: a wedged registry would block
    // every other terminal command, and kill must never run under it.
    let session = lock(&state.pty_sessions)?.remove(id);
    if let Some(session) = session {
        session.kill();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn output_waits_for_acknowledgement_and_bounds_backlog() {
        let events = Arc::new(Mutex::new(Vec::<Value>::new()));
        let collected = events.clone();
        let sink = tauri::ipc::Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(value) = body {
                collected
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(&value).unwrap());
            }
            Ok(())
        });
        let mut output = OutputState {
            sink: Some(sink),
            ..Default::default()
        };
        queue_output(&mut output, "first");
        send_pending(&mut output);
        assert_eq!(events.lock().unwrap().len(), 1);
        for _ in 0..100 {
            queue_output(&mut output, &"世界".repeat(1024));
            send_pending(&mut output);
        }
        assert_eq!(events.lock().unwrap().len(), 1);
        assert!(output.queued.len() <= REPLAY_CAP);
        assert!(output.skipped > 0);
        output.inflight = None;
        send_pending(&mut output);
        let events = events.lock().unwrap();
        assert_eq!(events.len(), 2);
        assert!(events[1]["data"].as_str().unwrap().contains("skipped"));
        assert!(!events[1]["data"].as_str().unwrap().contains('\u{fffd}'));
        assert_ne!(events[0]["seq"], events[1]["seq"]);
    }
    #[cfg(unix)]
    #[test]
    fn closing_pty_terminates_foreground_process_group() {
        let temp = tempfile::tempdir().unwrap();
        let session = spawn_session(temp.path().to_str().unwrap(), 80, 24, None).unwrap();
        session
            .input_tx
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .send(b"sleep 2; touch orphan-marker\n".to_vec())
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(300));
        session.kill();
        std::thread::sleep(std::time::Duration::from_millis(2200));
        assert!(!temp.path().join("orphan-marker").exists());
    }
    #[test]
    fn decodes_unicode_across_pty_chunk_boundaries() {
        let mut pending = Vec::new();
        assert_eq!(decode(&mut pending, &[b'a', 0xf0, 0x9f], false), "a");
        assert_eq!(decode(&mut pending, &[0x98, 0x80, b'b'], false), "😀b");
        assert!(pending.is_empty());
        assert_eq!(decode(&mut pending, &[0xff, b'x', 0xe2], false), "�x");
        assert_eq!(decode(&mut pending, &[], true), "�");
    }

    #[cfg(unix)]
    #[test]
    fn the_session_cap_is_enforced_at_insertion_and_rejects_the_extra_shell() {
        let temp = tempfile::tempdir().unwrap();
        let mut sessions: HashMap<String, Arc<PtySession>> = HashMap::new();
        for _ in 0..MAX_SESSIONS {
            let session = spawn_session(temp.path().to_str().unwrap(), 80, 24, None).unwrap();
            insert_session(&mut sessions, session).unwrap();
        }
        assert_eq!(sessions.len(), MAX_SESSIONS);
        // The extra shell is spawned first and only rejected when it is
        // inserted; it must be killed instead of left running untracked.
        let extra = spawn_session(temp.path().to_str().unwrap(), 80, 24, None).unwrap();
        let extra_id = extra.id.clone();
        assert!(insert_session(&mut sessions, extra).is_err());
        assert_eq!(sessions.len(), MAX_SESSIONS);
        assert!(!sessions.contains_key(&extra_id));
        for session in sessions.values() {
            session.kill();
        }
    }

    // Killing a live shell must not block: the exit watcher holds `child`
    // across wait(), so kill() has to go through the cloned killer.
    #[test]
    fn kill_live_session_does_not_deadlock() {
        let session = spawn_session("", 80, 24, None).expect("spawn shell");
        let (tx, rx) = std::sync::mpsc::channel();
        let target = session.clone();
        std::thread::spawn(move || {
            target.kill();
            let _ = tx.send(());
        });
        rx.recv_timeout(std::time::Duration::from_secs(10))
            .expect("kill() deadlocked on the child mutex");
    }

    #[test]
    fn resolve_terminal_root_uses_project_or_home_when_empty() {
        let dir = tempfile::tempdir().unwrap();
        let project_a = dir.path().join("alpha");
        let project_b = dir.path().join("beta");
        std::fs::create_dir_all(&project_a).unwrap();
        std::fs::create_dir_all(&project_b).unwrap();
        let index = crate::workspace_ui::WorkspaceIndex {
            projects: vec![crate::workspace_ui::Project {
                id: "proj-b".into(),
                name: "beta".into(),
                path: project_b.to_string_lossy().into_owned(),
            }],
            tasks: Default::default(),
            ..Default::default()
        };
        let saved_a = project_a.to_string_lossy().into_owned();
        let bind = |requested: &str| {
            crate::workspace_ui::resolve_search_root(&index, &saved_a, None, Some(requested))
                .map(|(_, resolved, _)| resolved)
        };
        // Explicit empty root means no project is open -> home folder (empty string),
        // even when a previous workspace_path is saved in the database.
        assert_eq!(
            resolve_terminal_root(Some(String::new()), bind, || Ok(saved_a.clone())).unwrap(),
            ""
        );
        // Explicit project root resolves to that open project folder.
        assert_eq!(
            resolve_terminal_root(Some(project_b.to_string_lossy().into_owned()), bind, || Ok(
                saved_a.clone()
            ),)
            .unwrap(),
            project_b.to_string_lossy()
        );
        // Omitted root falls back to the saved workspace path.
        assert_eq!(
            resolve_terminal_root(None, bind, || Ok(saved_a.clone())).unwrap(),
            saved_a
        );
    }

    #[cfg(unix)]
    #[test]
    fn spawn_session_starts_in_requested_directory_or_home() {
        let temp = tempfile::tempdir().unwrap();
        let expected = std::fs::canonicalize(temp.path()).unwrap();
        let session = spawn_session(expected.to_str().unwrap(), 80, 24, Some("/bin/sh")).unwrap();
        session
            .input_tx
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .send(b"pwd; exit\n".to_vec())
            .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut output = String::new();
        while std::time::Instant::now() < deadline {
            output = session.output.lock().unwrap().buffer.clone();
            if output.contains(expected.to_str().unwrap()) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        session.kill();
        assert!(
            output.contains(expected.to_str().unwrap()),
            "expected shell pwd {:?} in output {:?}",
            expected,
            output
        );
    }

    #[test]
    fn osc_parser_handles_chunk_boundaries_bel_st_clear_and_overflow() {
        let mut parser = OscParser::default();
        assert_eq!(parser.feed("hello \x1b]0;My"), vec![]);
        assert_eq!(
            parser.feed(" Server\x07world"),
            vec![OscEvent::Title(Some("My Server".into()))]
        );
        // ST terminator (ESC \) and control char sanitization
        assert_eq!(
            parser.feed("\x1b]2;Vim\t—\nApp.tsx\x1b\\"),
            vec![OscEvent::Title(Some("Vim — App.tsx".into()))]
        );
        // Empty title clears the OSC title
        assert_eq!(parser.feed("\x1b]0;\x07"), vec![OscEvent::Title(None)]);
        // OSC 7 local path with percent encoding
        assert_eq!(
            parser.feed("\x1b]7;file://localhost/home/papan/my%20project\x07"),
            vec![OscEvent::Cwd {
                path: "/home/papan/my project".into(),
                remote: false,
            }]
        );
        // Oversized OSC payload is dropped cleanly without corrupting later events
        let huge = format!("\x1b]2;{}\x07\x1b]2;ok\x07", "x".repeat(MAX_OSC_BYTES + 10));
        assert_eq!(parser.feed(&huge), vec![OscEvent::Title(Some("ok".into()))]);
    }

    #[test]
    fn parse_osc7_cwd_decodes_paths_and_windows_drives() {
        assert_eq!(
            parse_osc7_cwd("file:///home/papan/Desktop/lm-code"),
            Some(("/home/papan/Desktop/lm-code".into(), false))
        );
        assert_eq!(
            parse_osc7_cwd("file://other-host.example/srv/app%20one"),
            Some(("/srv/app one".into(), true))
        );
        assert_eq!(
            parse_osc7_cwd("file:///C:/Users/Alice/repo"),
            Some(("C:/Users/Alice/repo".into(), false))
        );
        assert_eq!(parse_osc7_cwd("https://example.com/nope"), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_pty_tracks_live_cwd_after_cd_without_osc() {
        let temp = tempfile::tempdir().unwrap();
        let sub = temp.path().join("nested-dir");
        std::fs::create_dir_all(&sub).unwrap();
        let expected = std::fs::canonicalize(&sub).unwrap();
        let session =
            spawn_session(temp.path().to_str().unwrap(), 80, 24, Some("/bin/sh")).unwrap();
        let cmd = format!("cd '{}'\n", expected.to_str().unwrap());
        session
            .input_tx
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .send(cmd.into_bytes())
            .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut cwd = None;
        while std::time::Instant::now() < deadline {
            let meta = refresh_meta(&session, false);
            if meta.cwd.as_deref() == expected.to_str() {
                cwd = meta.cwd;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        session.kill();
        assert_eq!(cwd.as_deref(), expected.to_str());
    }
}
