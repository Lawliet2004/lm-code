//! Cloud speech-to-text streaming over ChatGPT's dictation WebSocket
//! (`wss://chatgpt.com/backend-api/dictation/stream`), matching Revoice's
//! proven protocol with provisional buffering, 240s session rotation,
//! unfinalized audio replay, and clean close handling.

use super::mic::{compute_rms_level, BYTES_PER_SECOND, MAX_BUFFERED_CHUNKS, RATE};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    future::Future,
    pin::Pin,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{
        client::IntoClientRequest, http::HeaderValue, Error as WsError, Message as WsMessage,
    },
};

pub const STREAM_URL: &str = "wss://chatgpt.com/backend-api/dictation/stream";
const USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36";
const SEGMENT_SECONDS: u64 = 240;
const SEGMENT_BYTES: usize = (SEGMENT_SECONDS as usize) * BYTES_PER_SECOND;
const PAUSE_SPLIT_BYTES: usize = ((SEGMENT_SECONDS - 15) as usize) * BYTES_PER_SECOND;
const CLOSE_TIMEOUT_SECONDS: u64 = 30;
const MAX_SESSION_RETRIES: usize = 5;
const RETRY_BACKOFF_MS: [u64; 5] = [500, 1000, 2000, 4000, 5000];
const MIN_AUDIO_BYTES: usize = BYTES_PER_SECOND / 5; // 200 ms

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DictationError {
    Cancelled,
    AuthExpired(String),
    NoSpeech,
    Message(String),
}

impl std::fmt::Display for DictationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Cancelled => write!(f, "Recording cancelled."),
            Self::AuthExpired(m) | Self::Message(m) => write!(f, "{m}"),
            Self::NoSpeech => write!(f, "No speech was detected."),
        }
    }
}

/// Writes names the way the person writes them. A line is a word, or `heard = written`.
fn with_own_words(text: String, dictionary: &str) -> String {
    let mut text = text;
    for line in dictionary.lines().take(500) {
        let (heard, written) = line.split_once('=').unwrap_or((line, line));
        let (heard, written) = (heard.trim(), written.trim());
        if heard.is_empty() || written.is_empty() || heard.len() > 100 || written.len() > 200 {
            continue;
        }
        // Spaces may be heard anywhere between the parts of a name.
        let parts: Vec<_> = heard.split_whitespace().map(regex::escape).collect();
        let Ok(find) = regex::RegexBuilder::new(&parts.join(r"\s+")).case_insensitive(true).build() else { continue };
        let mut next = String::with_capacity(text.len());
        let mut done = 0;
        for found in find.find_iter(&text) {
            // Only whole words: `code` stays as it is in `encode`.
            let inside = text[..found.start()].chars().next_back().is_some_and(char::is_alphanumeric) || text[found.end()..].chars().next().is_some_and(char::is_alphanumeric);
            next.push_str(&text[done..found.start()]);
            next.push_str(if inside { found.as_str() } else { written });
            done = found.end();
        }
        next.push_str(&text[done..]);
        text = next;
    }
    text
}

/// Conservative opt-in cleanup for filler words and extra spaces.
pub fn clean_transcript(text: &str) -> String {
    static RE_FILLERS: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"(?i)\b(?:um+|uh+|erm+)\b,?").unwrap());
    static RE_PUNCT: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"[ \t]+([,.;!?])").unwrap());
    static RE_SPACES: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"[ \t]{2,}").unwrap());

    let s = RE_FILLERS.replace_all(text, "");
    let s = RE_PUNCT.replace_all(&s, "$1");
    let s = RE_SPACES.replace_all(&s, " ");
    let cleaned = s
        .lines()
        .map(str::trim)
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string();
    if cleaned.is_empty() {
        text.trim().to_string()
    } else {
        cleaned
    }
}

fn valid_text(value: Option<&Value>) -> Option<&str> {
    let s = value?.as_str()?;
    if s.contains('\0') {
        return None;
    }
    Some(s)
}

fn http_status_message(status: u16) -> DictationError {
    match status {
        401 | 403 => DictationError::AuthExpired(
            "ChatGPT sign-in expired or was declined. Reconnect in Settings → Voice Agent.".into(),
        ),
        429 => DictationError::Message(
            "ChatGPT dictation usage limit was reached. Try again later.".into(),
        ),
        code => DictationError::Message(format!("The transcription service returned HTTP {code}.")),
    }
}

/// Tracks ordered utterance segments and unfinalized PCM chunks inside a single WebSocket session.
#[derive(Default)]
pub struct SessionTracker {
    order: Vec<String>,
    finals: HashMap<String, String>,
    active: HashMap<String, String>,
    utterance_start: HashMap<String, usize>,
    pending_audio: VecDeque<(usize, Vec<u8>)>,
    chunk_seq: usize,
    pub closed: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum TrackerOutcome {
    None,
    Started,
    Partial(String),
    Finalized(String),
    Closed,
}

impl SessionTracker {
    pub fn record_chunk(&mut self, pcm: Vec<u8>) {
        if pcm.is_empty() {
            return;
        }
        self.pending_audio.push_back((self.chunk_seq, pcm));
        self.chunk_seq += 1;
        while self.pending_audio.len() > MAX_BUFFERED_CHUNKS {
            self.pending_audio.pop_front();
        }
    }

    pub fn current_finals(&self) -> String {
        self.order
            .iter()
            .filter_map(|id| self.finals.get(id))
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }

    pub fn current_preview(&self) -> String {
        self.order
            .iter()
            .filter_map(|id| self.finals.get(id).or_else(|| self.active.get(id)))
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }

    pub fn has_active_utterances(&self) -> bool {
        !self.active.is_empty()
    }

    pub fn has_pending_audio(&self) -> bool {
        !self.pending_audio.is_empty()
    }

    pub fn take_unfinalized_audio(&mut self) -> Vec<Vec<u8>> {
        self.pending_audio.drain(..).map(|(_, pcm)| pcm).collect()
    }

    pub fn handle_event(
        &mut self,
        event: &Value,
    ) -> Result<TrackerOutcome, (bool, DictationError)> {
        let kind = event.get("type").and_then(Value::as_str).unwrap_or("");
        if kind.is_empty() {
            return Ok(TrackerOutcome::None);
        }
        if kind == "session.started" {
            return Ok(TrackerOutcome::Started);
        }
        if matches!(kind, "session.error" | "transcript.failed" | "error") {
            let code = event
                .get("error")
                .and_then(|e| e.get("code"))
                .and_then(Value::as_str);
            if matches!(
                code,
                Some("unauthorized" | "invalid_token" | "permission_denied")
            ) {
                return Err((
                    false,
                    DictationError::AuthExpired(
                        "ChatGPT sign-in expired or was declined. Reconnect in Settings → Voice Agent."
                            .into(),
                    ),
                ));
            }
            return Err((
                true,
                DictationError::Message(
                    "ChatGPT couldn't finish this dictation. Try a new recording.".into(),
                ),
            ));
        }

        let key = match event.get("utterance_id") {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => s.clone(),
            Some(_) => {
                return Err((
                    false,
                    DictationError::Message(
                        "ChatGPT returned an invalid dictation response.".into(),
                    ),
                ))
            }
        };

        if matches!(
            kind,
            "speech.started" | "transcript.segment" | "transcript.final"
        )
            && !self.order.iter().any(|existing| existing == &key) {
                self.order.push(key.clone());
            }
        if matches!(kind, "speech.started" | "transcript.segment") {
            self.utterance_start
                .entry(key.clone())
                .or_insert_with(|| self.chunk_seq.saturating_sub(10));
        }
        if matches!(kind, "transcript.segment" | "transcript.final") {
            let Some(text) = valid_text(event.get("text")) else {
                return Err((
                    false,
                    DictationError::Message("ChatGPT returned an invalid transcript.".into()),
                ));
            };
            if kind == "transcript.segment" && !self.finals.contains_key(&key) {
                self.active.insert(key, text.to_string());
                return Ok(TrackerOutcome::Partial(self.current_preview()));
            }
            if kind == "transcript.final" {
                self.finals.insert(key.clone(), text.trim().to_string());
                self.active.remove(&key);
                self.utterance_start.remove(&key);
                if self.active.is_empty() && self.utterance_start.is_empty() {
                    self.pending_audio.clear();
                } else if let Some(&earliest) = self.utterance_start.values().min() {
                    while self
                        .pending_audio
                        .front()
                        .is_some_and(|(seq, _)| *seq < earliest)
                    {
                        self.pending_audio.pop_front();
                    }
                }
                return Ok(TrackerOutcome::Finalized(self.current_finals()));
            }
        }
        if kind == "session.updated"
            && event.get("status").and_then(Value::as_str) == Some("closed")
        {
            self.closed = true;
            return Ok(TrackerOutcome::Closed);
        }

        Ok(TrackerOutcome::None)
    }
}

struct SessionInterrupted {
    recoverable: bool,
    error: DictationError,
    finalized_text: String,
    pending_audio: Vec<Vec<u8>>,
    finished: bool,
    allow_clean_finish: bool,
}

async fn next_audio_chunk(
    audio_rx: &mut mpsc::Receiver<Vec<u8>>,
    replay: &mut VecDeque<Option<Vec<u8>>>,
    timeout: Option<Duration>,
) -> Option<Option<Vec<u8>>> {
    if let Some(item) = replay.pop_front() {
        return Some(item);
    }
    match timeout {
        None => Some(audio_rx.recv().await),
        Some(limit) => tokio::time::timeout(limit, audio_rx.recv()).await.ok(),
    }
}

pub struct DictationOptions {
    pub language: String,
    pub remove_filler_words: bool,
    pub dictionary: String,
    pub cancelled: Arc<AtomicBool>,
}

async fn run_single_session<F>(
    audio_rx: &mut mpsc::Receiver<Vec<u8>>,
    replay: &mut VecDeque<Option<Vec<u8>>>,
    first_chunk: Vec<u8>,
    token: &str,
    options: &DictationOptions,
    earlier: &[String],
    on_partial: &mut F,
) -> Result<(String, bool), SessionInterrupted>
where
    F: FnMut(String),
{
    let language = &options.language;
    let cancelled = &options.cancelled;
    if cancelled.load(Ordering::Acquire) {
        return Err(SessionInterrupted {
            recoverable: false,
            error: DictationError::Cancelled,
            finalized_text: String::new(),
            pending_audio: Vec::new(),
            finished: false,
            allow_clean_finish: false,
        });
    }

    let mut request = STREAM_URL
        .into_client_request()
        .map_err(|_| SessionInterrupted {
            recoverable: false,
            error: DictationError::Message("Invalid dictation endpoint URL.".into()),
            finalized_text: String::new(),
            pending_audio: vec![first_chunk.clone()],
            finished: false,
            allow_clean_finish: false,
        })?;
    let protocol_header = format!("chatgpt-dictation, openai-bearer.{token}");
    let proto_val = HeaderValue::from_str(&protocol_header).map_err(|_| SessionInterrupted {
        recoverable: false,
        error: DictationError::AuthExpired(
            "Saved ChatGPT token is malformed. Reconnect in Settings → Voice Agent.".into(),
        ),
        finalized_text: String::new(),
        pending_audio: vec![first_chunk.clone()],
        finished: false,
        allow_clean_finish: false,
    })?;
    request
        .headers_mut()
        .insert("Sec-WebSocket-Protocol", proto_val);
    request
        .headers_mut()
        .insert("User-Agent", HeaderValue::from_static(USER_AGENT));

    let mut tracker = SessionTracker::default();
    tracker.record_chunk(first_chunk.clone());

    let connect_res = tokio::time::timeout(Duration::from_secs(8), connect_async(request)).await;
    let (mut ws, _) = match connect_res {
        Ok(Ok(pair)) => pair,
        Ok(Err(WsError::Http(response))) => {
            let status = response.status().as_u16();
            let err = http_status_message(status);
            let recoverable = !matches!(status, 401 | 403 | 429);
            return Err(SessionInterrupted {
                recoverable,
                error: err,
                finalized_text: String::new(),
                pending_audio: tracker.take_unfinalized_audio(),
                finished: false,
                allow_clean_finish: false,
            });
        }
        Ok(Err(_)) | Err(_) => {
            return Err(SessionInterrupted {
                recoverable: true,
                error: DictationError::Message(
                    "Couldn't reach ChatGPT's dictation service. Check your connection.".into(),
                ),
                finalized_text: String::new(),
                pending_audio: tracker.take_unfinalized_audio(),
                finished: false,
                allow_clean_finish: false,
            });
        }
    };

    let mut config = json!({
        "input_audio_format": "pcm16",
        "sample_rate_hz": RATE,
        "num_channels": 1,
        "max_buffer_size_bytes": 4 * 1024 * 1024,
        "max_utterance_duration_ms": 30_000,
        "session_ttl_ms": 300_000,
        "provider_mode": "streaming_sse",
        "transcript_delivery_mode": "segment",
        "session_asset_mode": "none",
        "vad": {
            "type": "server_vad",
            "threshold": 0.5,
            "prefix_padding_ms": 300,
            "silence_duration_ms": 500
        }
    });
    if !language.trim().is_empty() {
        config["language"] = json!(language.trim());
    }

    let start_msg = json!({"type": "session.start", "config": config}).to_string();
    if ws.send(WsMessage::Text(start_msg.into())).await.is_err() {
        return Err(SessionInterrupted {
            recoverable: true,
            error: DictationError::Message("Dictation connection closed during startup.".into()),
            finalized_text: String::new(),
            pending_audio: tracker.take_unfinalized_audio(),
            finished: false,
            allow_clean_finish: false,
        });
    }

    let join_with_earlier = |text: String| -> String {
        earlier
            .iter()
            .map(String::as_str)
            .chain(std::iter::once(text.as_str()))
            .filter(|s| !s.trim().is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    };

    // Wait for `session.started`.
    let start_deadline = Instant::now() + Duration::from_secs(8);
    loop {
        if cancelled.load(Ordering::Acquire) {
            let _ = ws.close(None).await;
            return Err(SessionInterrupted {
                recoverable: false,
                error: DictationError::Cancelled,
                finalized_text: String::new(),
                pending_audio: Vec::new(),
                finished: false,
                allow_clean_finish: false,
            });
        }
        if Instant::now() >= start_deadline {
            return Err(SessionInterrupted {
                recoverable: true,
                error: DictationError::Message("ChatGPT took too long to start dictation.".into()),
                finalized_text: tracker.current_finals(),
                pending_audio: tracker.take_unfinalized_audio(),
                finished: false,
                allow_clean_finish: false,
            });
        }
        match tokio::time::timeout(Duration::from_millis(100), ws.next()).await {
            Err(_) => continue,
            Ok(Some(Ok(WsMessage::Text(txt)))) => {
                let parsed: Value = serde_json::from_str(&txt).map_err(|_| SessionInterrupted {
                    recoverable: false,
                    error: DictationError::Message(
                        "ChatGPT returned an invalid dictation response.".into(),
                    ),
                    finalized_text: tracker.current_finals(),
                    pending_audio: tracker.take_unfinalized_audio(),
                    finished: false,
                    allow_clean_finish: false,
                })?;
                match tracker.handle_event(&parsed) {
                    Ok(TrackerOutcome::Started) => break,
                    Ok(TrackerOutcome::Partial(p)) => on_partial(join_with_earlier(p)),
                    Ok(_) => {}
                    Err((recoverable, error)) => {
                        return Err(SessionInterrupted {
                            recoverable,
                            error,
                            finalized_text: tracker.current_finals(),
                            pending_audio: tracker.take_unfinalized_audio(),
                            finished: false,
                            allow_clean_finish: false,
                        });
                    }
                }
            }
            Ok(Some(Ok(WsMessage::Ping(data)))) => {
                let _ = ws.send(WsMessage::Pong(data)).await;
            }
            Ok(Some(Ok(_))) => {}
            Ok(Some(Err(_))) | Ok(None) => {
                return Err(SessionInterrupted {
                    recoverable: true,
                    error: DictationError::Message(
                        "Dictation connection dropped before starting.".into(),
                    ),
                    finalized_text: tracker.current_finals(),
                    pending_audio: tracker.take_unfinalized_audio(),
                    finished: false,
                    allow_clean_finish: false,
                });
            }
        }
    }

    // Stream PCM chunks + drain incoming transcript events.
    let rotate_at = Instant::now() + Duration::from_secs(SEGMENT_SECONDS);
    let mut session_bytes: usize = 0;
    let mut bytes_since_flush: usize = 0;
    let mut quiet_chunks: usize = 0;
    let mut current_pcm: Option<Vec<u8>> = Some(first_chunk);
    let mut finished = false;

    while !cancelled.load(Ordering::Acquire) {
        if let Some(pcm) = current_pcm.take() {
            if !pcm.is_empty() {
                let encoded = STANDARD.encode(&pcm);
                let frame = json!({"type": "audio.append", "audio": encoded}).to_string();
                if ws.send(WsMessage::Text(frame.into())).await.is_err() {
                    return Err(SessionInterrupted {
                        recoverable: true,
                        error: DictationError::Message(
                            "Lost connection while streaming audio.".into(),
                        ),
                        finalized_text: tracker.current_finals(),
                        pending_audio: tracker.take_unfinalized_audio(),
                        finished,
                        allow_clean_finish: false,
                    });
                }
                session_bytes += pcm.len();
                bytes_since_flush += pcm.len();
                if compute_rms_level(&pcm) < 0.26 {
                    quiet_chunks += 1;
                } else {
                    quiet_chunks = 0;
                }
                if bytes_since_flush >= BYTES_PER_SECOND * 40
                    || (bytes_since_flush >= BYTES_PER_SECOND * 22 && quiet_chunks >= 4)
                {
                    let flush = json!({"type": "audio.flush", "reason": "client"}).to_string();
                    let _ = ws.send(WsMessage::Text(flush.into())).await;
                    bytes_since_flush = 0;
                }
            }
        }

        // Drain any immediately available server frames.
        while let Ok(incoming) = tokio::time::timeout(Duration::from_millis(1), ws.next()).await {
            match incoming {
                Some(Ok(WsMessage::Text(txt))) => {
                    if let Ok(parsed) = serde_json::from_str::<Value>(&txt) {
                        match tracker.handle_event(&parsed) {
                            Ok(TrackerOutcome::Partial(p)) => on_partial(join_with_earlier(p)),
                            Ok(TrackerOutcome::Closed) => {
                                return Err(SessionInterrupted {
                                    recoverable: true,
                                    error: DictationError::Message(
                                        "ChatGPT closed the session while you were speaking."
                                            .into(),
                                    ),
                                    finalized_text: tracker.current_finals(),
                                    pending_audio: tracker.take_unfinalized_audio(),
                                    finished,
                                    allow_clean_finish: false,
                                });
                            }
                            Ok(_) => {}
                            Err((recoverable, error)) => {
                                return Err(SessionInterrupted {
                                    recoverable,
                                    error,
                                    finalized_text: tracker.current_finals(),
                                    pending_audio: tracker.take_unfinalized_audio(),
                                    finished,
                                    allow_clean_finish: false,
                                });
                            }
                        }
                    }
                }
                Some(Ok(WsMessage::Ping(data))) => {
                    let _ = ws.send(WsMessage::Pong(data)).await;
                }
                Some(Ok(WsMessage::Close(_))) | Some(Err(_)) | None => {
                    return Err(SessionInterrupted {
                        recoverable: true,
                        error: DictationError::Message(
                            "Dictation connection dropped mid-recording.".into(),
                        ),
                        finalized_text: tracker.current_finals(),
                        pending_audio: tracker.take_unfinalized_audio(),
                        finished,
                        allow_clean_finish: false,
                    });
                }
                _ => {}
            }
        }

        if Instant::now() >= rotate_at
            || session_bytes >= SEGMENT_BYTES
            || (session_bytes >= PAUSE_SPLIT_BYTES && quiet_chunks >= 4)
        {
            break;
        }

        match next_audio_chunk(audio_rx, replay, Some(Duration::from_millis(25))).await {
            Some(None) => {
                finished = true;
                break;
            }
            Some(Some(pcm)) => {
                tracker.record_chunk(pcm.clone());
                current_pcm = Some(pcm);
            }
            None => {}
        }
    }

    if cancelled.load(Ordering::Acquire) {
        let _ = ws.close(None).await;
        return Err(SessionInterrupted {
            recoverable: false,
            error: DictationError::Cancelled,
            finalized_text: String::new(),
            pending_audio: Vec::new(),
            finished: false,
            allow_clean_finish: false,
        });
    }

    // Flush and cleanly close the session, waiting for final transcripts.
    if bytes_since_flush > 0 {
        let flush = json!({"type": "audio.flush", "reason": "client"}).to_string();
        let _ = ws.send(WsMessage::Text(flush.into())).await;
    }
    let close_req = json!({"type": "session.close"}).to_string();
    let _ = ws.send(WsMessage::Text(close_req.into())).await;

    let close_deadline = Instant::now() + Duration::from_secs(CLOSE_TIMEOUT_SECONDS);
    while !tracker.closed && !cancelled.load(Ordering::Acquire) {
        if Instant::now() >= close_deadline {
            let clean = !tracker.has_active_utterances() && !tracker.has_pending_audio();
            return Err(SessionInterrupted {
                recoverable: true,
                error: DictationError::Message(
                    "ChatGPT timed out while finishing the transcript.".into(),
                ),
                finalized_text: tracker.current_finals(),
                pending_audio: tracker.take_unfinalized_audio(),
                finished,
                allow_clean_finish: clean,
            });
        }
        match tokio::time::timeout(Duration::from_millis(100), ws.next()).await {
            Err(_) => continue,
            Ok(Some(Ok(WsMessage::Text(txt)))) => {
                if let Ok(parsed) = serde_json::from_str::<Value>(&txt) {
                    match tracker.handle_event(&parsed) {
                        Ok(TrackerOutcome::Partial(p)) => on_partial(join_with_earlier(p)),
                        Ok(TrackerOutcome::Closed) => break,
                        Ok(_) => {}
                        Err((recoverable, error)) => {
                            return Err(SessionInterrupted {
                                recoverable,
                                error,
                                finalized_text: tracker.current_finals(),
                                pending_audio: tracker.take_unfinalized_audio(),
                                finished,
                                allow_clean_finish: false,
                            });
                        }
                    }
                }
            }
            Ok(Some(Ok(WsMessage::Ping(data)))) => {
                let _ = ws.send(WsMessage::Pong(data)).await;
            }
            Ok(Some(Ok(WsMessage::Close(frame)))) => {
                let normal = frame.as_ref().is_some_and(|f| u16::from(f.code) == 1000);
                if normal && !tracker.has_active_utterances() {
                    break;
                }
                let clean = !tracker.has_active_utterances() && !tracker.has_pending_audio();
                return Err(SessionInterrupted {
                    recoverable: true,
                    error: DictationError::Message(
                        "The dictation connection closed before the transcript was ready.".into(),
                    ),
                    finalized_text: tracker.current_finals(),
                    pending_audio: tracker.take_unfinalized_audio(),
                    finished,
                    allow_clean_finish: clean,
                });
            }
            Ok(Some(Err(_))) | Ok(None) => {
                let clean = !tracker.has_active_utterances() && !tracker.has_pending_audio();
                if clean {
                    break;
                }
                return Err(SessionInterrupted {
                    recoverable: true,
                    error: DictationError::Message(
                        "The dictation connection closed before the transcript was ready.".into(),
                    ),
                    finalized_text: tracker.current_finals(),
                    pending_audio: tracker.take_unfinalized_audio(),
                    finished,
                    allow_clean_finish: false,
                });
            }
            _ => {}
        }
    }

    if cancelled.load(Ordering::Acquire) {
        return Err(SessionInterrupted {
            recoverable: false,
            error: DictationError::Cancelled,
            finalized_text: String::new(),
            pending_audio: Vec::new(),
            finished: false,
            allow_clean_finish: false,
        });
    }

    if tracker.has_active_utterances() {
        return Err(SessionInterrupted {
            recoverable: true,
            error: DictationError::Message(
                "ChatGPT closed the session before all transcript segments were ready.".into(),
            ),
            finalized_text: tracker.current_finals(),
            pending_audio: tracker.take_unfinalized_audio(),
            finished,
            allow_clean_finish: false,
        });
    }

    Ok((tracker.current_finals(), finished))
}

pub type TokenRefreshFn =
    Box<dyn Fn(bool) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send>> + Send + Sync>;

/// Full multi-session streaming transcription driver:
/// - Buffers audio locally in RAM while provisional (zero network calls until confirmed).
/// - Rotates cleanly across 240s session boundaries and replays unfinalized audio on drops.
/// - Refreshes the ChatGPT access token once automatically on HTTP 401/403 or expiry.
pub async fn dictate_stream<F>(
    mut audio_rx: mpsc::Receiver<Vec<u8>>,
    confirm_rx: Option<oneshot::Receiver<()>>,
    mut initial_token: String,
    options: DictationOptions,
    refresh_token: TokenRefreshFn,
    mut on_partial: F,
) -> Result<String, DictationError>
where
    F: FnMut(String) + Send,
{
    crate::enterprise::agent::voice(
        "chatgpt-dictation",
        lmcode_enterprise_core::policy::AccountType::Unknown,
        None,
    )
    .map_err(DictationError::Message)?;
    let cancelled = &options.cancelled;
    let remove_filler_words = options.remove_filler_words;
    let dictionary = options.dictionary.clone();
    let mut replay: VecDeque<Option<Vec<u8>>> = VecDeque::new();
    let mut total_bytes: usize = 0;

    // Provisional phase: buffer locally until the shortcut is confirmed.
    if let Some(mut confirm) = confirm_rx {
        let mut audio_closed = false;
        loop {
            if cancelled.load(Ordering::Acquire) {
                return Err(DictationError::Cancelled);
            }
            tokio::select! {
                biased;
                res = &mut confirm => {
                    if res.is_err() {
                        return Err(DictationError::Cancelled);
                    }
                    break;
                }
                chunk = audio_rx.recv(), if !audio_closed => {
                    match chunk {
                        Some(pcm) => {
                            total_bytes += pcm.len();
                            if replay.len() < MAX_BUFFERED_CHUNKS {
                                replay.push_back(Some(pcm));
                            }
                        }
                        None => {
                            audio_closed = true;
                            replay.push_back(None);
                        }
                    }
                }
            }
        }
    }

    if cancelled.load(Ordering::Acquire) {
        return Err(DictationError::Cancelled);
    }

    let mut transcripts: Vec<String> = Vec::new();
    let mut finished = false;
    let mut consecutive_failures: usize = 0;
    let mut sessions_started: usize = 0;
    let mut auth_retried = false;

    while !finished && !cancelled.load(Ordering::Acquire) {
        let first = match next_audio_chunk(&mut audio_rx, &mut replay, None).await {
            Some(Some(pcm)) => {
                total_bytes += pcm.len();
                pcm
            }
            Some(None) | None => break,
        };

        if sessions_started > 0 {
            if let Ok(fresh) = refresh_token(false).await {
                if !fresh.is_empty() {
                    initial_token = fresh;
                }
            }
        }
        sessions_started += 1;

        match run_single_session(
            &mut audio_rx,
            &mut replay,
            first,
            &initial_token,
            &options,
            &transcripts,
            &mut on_partial,
        )
        .await
        {
            Ok((text, done)) => {
                consecutive_failures = 0;
                if !text.trim().is_empty() {
                    transcripts.push(text.trim().to_string());
                }
                finished = done;
            }
            Err(interrupted) => {
                if cancelled.load(Ordering::Acquire)
                    || matches!(interrupted.error, DictationError::Cancelled)
                {
                    return Err(DictationError::Cancelled);
                }
                if !interrupted.finalized_text.trim().is_empty() {
                    transcripts.push(interrupted.finalized_text.trim().to_string());
                }
                if !interrupted.pending_audio.is_empty() {
                    for chunk in interrupted.pending_audio.into_iter().rev() {
                        replay.push_front(Some(chunk));
                    }
                }
                if interrupted.finished {
                    if !replay.is_empty() {
                        if !matches!(replay.back(), Some(None)) {
                            replay.push_back(None);
                        }
                    } else if interrupted.allow_clean_finish || !transcripts.is_empty() {
                        break;
                    } else {
                        return Err(interrupted.error);
                    }
                }

                // One silent token refresh retry on 401/403.
                if matches!(interrupted.error, DictationError::AuthExpired(_)) && !auth_retried {
                    auth_retried = true;
                    if let Ok(fresh) = refresh_token(true).await {
                        if !fresh.is_empty() {
                            initial_token = fresh;
                            continue;
                        }
                    }
                    return Err(interrupted.error);
                }

                if !interrupted.recoverable {
                    return Err(interrupted.error);
                }

                if !interrupted.finalized_text.trim().is_empty() {
                    consecutive_failures = 0;
                } else {
                    consecutive_failures += 1;
                    if consecutive_failures > MAX_SESSION_RETRIES {
                        if !transcripts.is_empty() {
                            break;
                        }
                        return Err(interrupted.error);
                    }
                }

                let backoff = RETRY_BACKOFF_MS[consecutive_failures
                    .saturating_sub(1)
                    .min(RETRY_BACKOFF_MS.len() - 1)];
                tokio::time::sleep(Duration::from_millis(backoff)).await;
            }
        }
    }

    if cancelled.load(Ordering::Acquire) {
        return Err(DictationError::Cancelled);
    }

    let joined = transcripts.join(" ").trim().to_string();
    if joined.is_empty() {
        if total_bytes < MIN_AUDIO_BYTES {
            return Err(DictationError::NoSpeech);
        }
        return Err(DictationError::NoSpeech);
    }

    let result = if remove_filler_words {
        clean_transcript(&joined)
    } else {
        joined
    };
    Ok(with_own_words(result, &dictionary))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracker_preserves_order_and_prunes_finalized_audio() {
        let mut t = SessionTracker::default();
        t.record_chunk(vec![1, 2, 3, 4]);
        t.record_chunk(vec![5, 6, 7, 8]);
        assert_eq!(
            t.handle_event(&json!({"type": "session.started"})).unwrap(),
            TrackerOutcome::Started
        );
        assert_eq!(
            t.handle_event(&json!({"type": "speech.started", "utterance_id": "u1"}))
                .unwrap(),
            TrackerOutcome::None
        );
        assert_eq!(
            t.handle_event(
                &json!({"type": "transcript.segment", "utterance_id": "u1", "text": "check my"})
            )
            .unwrap(),
            TrackerOutcome::Partial("check my".into())
        );
        assert!(t.has_active_utterances());
        assert_eq!(
            t.handle_event(
                &json!({"type": "transcript.final", "utterance_id": "u1", "text": "Check my PRs"})
            )
            .unwrap(),
            TrackerOutcome::Finalized("Check my PRs".into())
        );
        assert!(!t.has_active_utterances());
        assert!(!t.has_pending_audio());

        t.record_chunk(vec![9, 10]);
        t.handle_event(
            &json!({"type": "transcript.segment", "utterance_id": "u2", "text": "in dynavec"}),
        )
        .unwrap();
        assert_eq!(t.current_preview(), "Check my PRs in dynavec");
        assert_eq!(t.current_finals(), "Check my PRs");
        assert_eq!(t.take_unfinalized_audio(), vec![vec![9, 10]]);
    }

    #[test]
    fn tracker_treats_auth_errors_as_fatal() {
        let mut t = SessionTracker::default();
        let err = t
            .handle_event(&json!({
                "type": "session.error",
                "error": {"code": "unauthorized"}
            }))
            .unwrap_err();
        assert!(!err.0);
        assert!(matches!(err.1, DictationError::AuthExpired(_)));
    }

    #[test]
    fn own_words_are_written_as_the_person_writes_them() {
        let list = "LM Code\nteam speak = T3's\nPostgreSQL\n= x\nc++ = C++";
        assert_eq!(with_own_words("Open lm  code, postgresql postgresql and c++.".into(), list), "Open LM Code, PostgreSQL PostgreSQL and C++.");
        assert_eq!(with_own_words("Team speak $1 teams".into(), list), "T3's $1 teams");
        assert_eq!(with_own_words("encode".into(), "code = CODE"), "encode");
    }

    #[test]
    fn clean_transcript_removes_fillers_conservatively() {
        assert_eq!(
            clean_transcript("Um, check my, uh, LM Code PRs please."),
            "check my, LM Code PRs please."
        );
        assert_eq!(
            clean_transcript("umbrella stays intact"),
            "umbrella stays intact"
        );
    }

    #[tokio::test]
    async fn cancelled_provisional_dictation_never_opens_network() {
        let (tx, rx) = mpsc::channel(4);
        let (confirm_tx, confirm_rx) = oneshot::channel();
        let cancelled = Arc::new(AtomicBool::new(false));
        tx.send(vec![1, 2, 3, 4]).await.unwrap();
        drop(confirm_tx);
        let res = dictate_stream(
            rx,
            Some(confirm_rx),
            "unused".into(),
            DictationOptions { language: String::new(), remove_filler_words: false, dictionary: String::new(), cancelled },
            Box::new(|_| Box::pin(async { Ok(String::new()) })),
            |_| {},
        )
        .await;
        assert_eq!(res, Err(DictationError::Cancelled));
    }
}
