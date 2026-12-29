//! Cross-platform 16 kHz mono PCM16 microphone capture and input device
//! enumeration for Voice Agent.
//!
//! Linux uses PipeWire (`pw-record`), PulseAudio (`parec`), or ALSA (`arecord`)
//! with automatic fallback if the preferred backend exits without producing audio.

use crate::provider_hub::process::resolve_binary;
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::{
    io::AsyncReadExt,
    process::{Child, Command},
    sync::mpsc,
};

pub const RATE: u32 = 16_000;
pub const BYTES_PER_SECOND: usize = (RATE as usize) * 2;
pub const CHUNK_BYTES: usize = BYTES_PER_SECOND / 10; // 100 ms = 3,200 bytes
pub const MAX_BUFFERED_CHUNKS: usize = 3_000; // ~5 minutes in RAM (~9.6 MB max)

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioInputDevice {
    pub id: String,
    pub label: String,
    pub is_default: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MicrophoneTestResult {
    pub ok: bool,
    pub peak_level: f32,
    pub avg_level: f32,
    pub heard_audio: bool,
    pub recorder: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CaptureCandidate {
    pub backend: String,
    pub program: String,
    pub args: Vec<String>,
}

/// Maintain even 2-byte PCM16 sample alignment across arbitrary stream read boundaries.
#[derive(Default)]
pub struct PcmAligner {
    carry: Option<u8>,
}

impl PcmAligner {
    pub fn push(&mut self, incoming: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(incoming.len() + 1);
        if let Some(prev) = self.carry.take() {
            out.push(prev);
        }
        out.extend_from_slice(incoming);
        if out.len() % 2 == 1 {
            self.carry = out.pop();
        }
        out
    }
}

/// Perceptual 0.0..=1.0 microphone level matching Revoice's waveform curve.
pub fn compute_rms_level(pcm: &[u8]) -> f32 {
    let sample_count = pcm.len() / 2;
    if sample_count == 0 {
        return 0.0;
    }
    let mut sum_sq: f64 = 0.0;
    for pair in pcm.as_chunks::<2>().0 {
        let sample = i16::from_le_bytes([pair[0], pair[1]]) as f64;
        sum_sq += sample * sample;
    }
    let rms = (sum_sq / sample_count as f64).sqrt();
    ((rms / 3800.0).sqrt()).min(1.0) as f32
}

fn pipewire_running() -> bool {
    if std::env::var_os("PIPEWIRE_REMOTE").is_some_and(|v| !v.is_empty()) {
        return true;
    }
    std::env::var_os("XDG_RUNTIME_DIR")
        .map(|dir| Path::new(&dir).join("pipewire-0").exists())
        .unwrap_or(false)
}

pub fn audio_capture_candidates(device: &str) -> Vec<CaptureCandidate> {
    let mut candidates = Vec::new();
    let device = device.trim();

    #[cfg(target_os = "linux")]
    {
        let is_alsa = device.starts_with("alsa:");
        let alsa_dev = device.strip_prefix("alsa:").unwrap_or("");
        let pw_bin = resolve_binary(Some("pw-record"), "");
        let pw_candidate = (!is_alsa)
            .then(|| {
                pw_bin.as_ref().map(|bin| {
                    let mut args = vec![
                        "--rate".into(),
                        RATE.to_string(),
                        "--channels".into(),
                        "1".into(),
                        "--format".into(),
                        "s16".into(),
                        "--latency".into(),
                        "40ms".into(),
                        "--media-role".into(),
                        "Communication".into(),
                    ];
                    if !device.is_empty() {
                        args.push(format!("--target={device}"));
                    }
                    args.push("-".into());
                    CaptureCandidate {
                        backend: "pw-record".into(),
                        program: bin.to_string_lossy().into_owned(),
                        args,
                    }
                })
            })
            .flatten();

        if pipewire_running() {
            if let Some(pw) = pw_candidate.clone() {
                candidates.push(pw);
            }
        }

        if !is_alsa {
            if let Some(bin) = resolve_binary(Some("parec"), "") {
                let mut args = vec![
                    format!("--rate={RATE}"),
                    "--channels=1".into(),
                    "--format=s16le".into(),
                    "--latency-msec=40".into(),
                    "--raw".into(),
                ];
                if !device.is_empty() {
                    args.push(format!("--device={device}"));
                }
                candidates.push(CaptureCandidate {
                    backend: "parec".into(),
                    program: bin.to_string_lossy().into_owned(),
                    args,
                });
            }
        }

        if let Some(bin) = resolve_binary(Some("arecord"), "") {
            let mut args = vec![
                "-q".into(),
                "-t".into(),
                "raw".into(),
                "-f".into(),
                "S16_LE".into(),
                "-r".into(),
                RATE.to_string(),
                "-c".into(),
                "1".into(),
            ];
            if !alsa_dev.is_empty() {
                args.push("-D".into());
                args.push(alsa_dev.to_string());
            }
            candidates.push(CaptureCandidate {
                backend: "arecord".into(),
                program: bin.to_string_lossy().into_owned(),
                args,
            });
        }

        if let Some(pw) = pw_candidate {
            if !candidates.iter().any(|c| c.backend == "pw-record") {
                candidates.push(pw);
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(bin) = resolve_binary(Some("rec"), "") {
            candidates.push(CaptureCandidate {
                backend: "sox-rec".into(),
                program: bin.to_string_lossy().into_owned(),
                args: vec![
                    "-q".into(),
                    "-t".into(),
                    "raw".into(),
                    "-b".into(),
                    "16".into(),
                    "-e".into(),
                    "signed-integer".into(),
                    "-c".into(),
                    "1".into(),
                    "-r".into(),
                    RATE.to_string(),
                    "-".into(),
                ],
            });
        }
        if let Some(bin) = resolve_binary(Some("ffmpeg"), "") {
            let input = if device.is_empty() {
                ":default".to_string()
            } else {
                format!(":{device}")
            };
            candidates.push(CaptureCandidate {
                backend: "ffmpeg".into(),
                program: bin.to_string_lossy().into_owned(),
                args: vec![
                    "-loglevel".into(),
                    "error".into(),
                    "-f".into(),
                    "avfoundation".into(),
                    "-i".into(),
                    input,
                    "-ac".into(),
                    "1".into(),
                    "-ar".into(),
                    RATE.to_string(),
                    "-f".into(),
                    "s16le".into(),
                    "pipe:1".into(),
                ],
            });
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(bin) = resolve_binary(Some("ffmpeg"), "") {
            let input = if device.is_empty() {
                "audio=default".to_string()
            } else {
                format!("audio={device}")
            };
            candidates.push(CaptureCandidate {
                backend: "ffmpeg".into(),
                program: bin.to_string_lossy().into_owned(),
                args: vec![
                    "-loglevel".into(),
                    "error".into(),
                    "-f".into(),
                    "dshow".into(),
                    "-i".into(),
                    input,
                    "-ac".into(),
                    "1".into(),
                    "-ar".into(),
                    RATE.to_string(),
                    "-f".into(),
                    "s16le".into(),
                    "pipe:1".into(),
                ],
            });
        }
    }

    candidates
}

pub async fn list_audio_inputs() -> Vec<AudioInputDevice> {
    let mut devices = vec![AudioInputDevice {
        id: String::new(),
        label: "System default microphone".into(),
        is_default: true,
    }];

    #[cfg(target_os = "linux")]
    {
        const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
        if let Some(pactl) = resolve_binary(Some("pactl"), "") {
            let mut cmd = Command::new(pactl);
            cmd.args(["list", "short", "sources"])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true);
            if let Ok(Ok(output)) = tokio::time::timeout(PROBE_TIMEOUT, cmd.output()).await {
                if output.status.success() {
                    let stdout = String::from_utf8_lossy(&output.stdout);
                    for line in stdout.lines() {
                        let cols: Vec<&str> = line.split('\t').collect();
                        let Some(name) = cols.get(1).copied().map(str::trim) else {
                            continue;
                        };
                        if name.is_empty() || name.ends_with(".monitor") {
                            continue;
                        }
                        let label = name
                            .strip_prefix("alsa_input.")
                            .unwrap_or(name)
                            .replace(['_', '.'], " ");
                        devices.push(AudioInputDevice {
                            id: name.to_string(),
                            label,
                            is_default: false,
                        });
                    }
                    if devices.len() > 1 {
                        return devices;
                    }
                }
            }
        }
        if let Some(arecord) = resolve_binary(Some("arecord"), "") {
            let mut cmd = Command::new(arecord);
            cmd.arg("-L")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true);
            if let Ok(Ok(output)) = tokio::time::timeout(PROBE_TIMEOUT, cmd.output()).await {
                if output.status.success() {
                    let stdout = String::from_utf8_lossy(&output.stdout);
                    for line in stdout.lines() {
                        if line.starts_with(' ') || line.starts_with('\t') {
                            continue;
                        }
                        let trimmed = line.trim();
                        if trimmed.is_empty() || trimmed == "null" {
                            continue;
                        }
                        if trimmed.starts_with("default")
                            || trimmed.starts_with("plughw:")
                            || trimmed.starts_with("hw:")
                            || trimmed.starts_with("pipewire")
                            || trimmed.starts_with("pulse")
                        {
                            devices.push(AudioInputDevice {
                                id: format!("alsa:{trimmed}"),
                                label: format!("ALSA: {trimmed}"),
                                is_default: false,
                            });
                        }
                    }
                }
            }
        }
    }

    devices
}

fn spawn_candidate(candidate: &CaptureCandidate) -> Result<Child, String> {
    let mut cmd = Command::new(&candidate.program);
    cmd.args(&candidate.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn()
        .map_err(|e| format!("Could not start {}: {e}", candidate.backend))
}

pub struct CaptureOutcome {
    pub backend: String,
    pub total_bytes: usize,
    pub error: Option<String>,
}

/// Stream 16 kHz mono PCM16 chunks into `tx` until `stop_flag` is set or EOF.
/// Automatically falls back to the next audio backend if the first exits with 0 bytes.
pub async fn run_capture_loop<F>(
    device: String,
    tx: mpsc::Sender<Vec<u8>>,
    stop_flag: Arc<AtomicBool>,
    mut on_level: F,
) -> CaptureOutcome
where
    F: FnMut(f32) + Send + 'static,
{
    let mut candidates = audio_capture_candidates(&device).into_iter();
    let mut current = loop {
        let Some(candidate) = candidates.next() else {
            return CaptureOutcome {
                backend: String::new(),
                total_bytes: 0,
                error: Some(
                    "No microphone recorder found. Install pipewire-bin, pulseaudio-utils, or alsa-utils."
                        .into(),
                ),
            };
        };
        if let Ok(child) = spawn_candidate(&candidate) {
            break (candidate.backend, child);
        }
    };

    let mut aligner = PcmAligner::default();
    let mut total_bytes: usize = 0;
    let mut buf = vec![0u8; CHUNK_BYTES];
    let mut capture_error: Option<String> = None;

    loop {
        if stop_flag.load(Ordering::Acquire) {
            break;
        }
        let Some(stdout) = current.1.stdout.as_mut() else {
            capture_error = Some("Microphone stream is unavailable.".into());
            break;
        };

        let read_res = tokio::time::timeout(Duration::from_millis(80), stdout.read(&mut buf)).await;
        match read_res {
            Err(_) => {
                // Poll stop_flag promptly even if the mic backend is momentarily silent.
                continue;
            }
            Ok(Ok(0)) => {
                if stop_flag.load(Ordering::Acquire) {
                    break;
                }
                if total_bytes == 0 {
                    let _ = current.1.start_kill();
                    let mut switched = false;
                    for candidate in candidates.by_ref() {
                        if let Ok(child) = spawn_candidate(&candidate) {
                            current = (candidate.backend, child);
                            switched = true;
                            break;
                        }
                    }
                    if switched {
                        continue;
                    }
                }
                capture_error = Some(
                    "The microphone stopped unexpectedly. Check your input device in Settings."
                        .into(),
                );
                break;
            }
            Ok(Ok(n)) => {
                let aligned = aligner.push(&buf[..n]);
                if aligned.is_empty() {
                    continue;
                }
                total_bytes += aligned.len();
                let lvl = compute_rms_level(&aligned);
                on_level(lvl);
                match tx.try_send(aligned) {
                    Ok(()) => {}
                    Err(mpsc::error::TrySendError::Full(_)) => {
                        capture_error =
                            Some("Recording buffer exceeded maximum duration (~5 min).".into());
                        break;
                    }
                    Err(mpsc::error::TrySendError::Closed(_)) => break,
                }
            }
            Ok(Err(_)) => {
                if !stop_flag.load(Ordering::Acquire) {
                    capture_error = Some(
                        "Could not read audio from microphone. Check your input in Settings."
                            .into(),
                    );
                }
                break;
            }
        }
    }

    let _ = current.1.start_kill();
    let _ = tokio::time::timeout(Duration::from_millis(400), current.1.wait()).await;

    CaptureOutcome {
        backend: current.0,
        total_bytes,
        error: capture_error,
    }
}

pub async fn test_microphone(device: String) -> MicrophoneTestResult {
    let (tx, mut rx) = mpsc::channel::<Vec<u8>>(64);
    let stop = Arc::new(AtomicBool::new(false));
    let stop_clone = stop.clone();

    let capture = tokio::spawn(run_capture_loop(device, tx, stop_clone, |_| {}));
    let started = Instant::now();
    let mut peak: f32 = 0.0;
    let mut sum: f32 = 0.0;
    let mut frames: usize = 0;

    while started.elapsed() < Duration::from_millis(1200) {
        match tokio::time::timeout(Duration::from_millis(120), rx.recv()).await {
            Ok(Some(chunk)) => {
                let lvl = compute_rms_level(&chunk);
                peak = peak.max(lvl);
                sum += lvl;
                frames += 1;
            }
            Ok(None) => break,
            Err(_) => {}
        }
    }
    stop.store(true, Ordering::Release);
    drop(rx);
    let outcome = capture.await.unwrap_or(CaptureOutcome {
        backend: String::new(),
        total_bytes: 0,
        error: Some("Microphone test task interrupted.".into()),
    });

    if let Some(err) = outcome.error {
        return MicrophoneTestResult {
            ok: false,
            peak_level: 0.0,
            avg_level: 0.0,
            heard_audio: false,
            recorder: (!outcome.backend.is_empty()).then_some(outcome.backend),
            message: err,
        };
    }
    let avg = if frames > 0 { sum / frames as f32 } else { 0.0 };
    let heard = peak >= 0.04;
    let message = if outcome.total_bytes == 0 {
        "No audio received from the microphone.".into()
    } else if heard {
        format!(
            "Microphone working via {} (peak {}%).",
            outcome.backend,
            (peak * 100.0).round() as u32
        )
    } else {
        format!(
            "Connected via {}, but input was very quiet. Speak louder or check mic gain.",
            outcome.backend
        )
    };
    MicrophoneTestResult {
        ok: outcome.total_bytes > 0,
        peak_level: peak,
        avg_level: avg,
        heard_audio: heard,
        recorder: (!outcome.backend.is_empty()).then_some(outcome.backend),
        message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rms_level_ignores_trailing_odd_byte_and_bounds_output() {
        assert_eq!(compute_rms_level(&[]), 0.0);
        assert_eq!(compute_rms_level(&[42]), 0.0);
        let silence = vec![0u8; 64];
        assert_eq!(compute_rms_level(&silence), 0.0);
        let loud: Vec<u8> = [i16::MAX; 32]
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .chain(std::iter::once(0x7f))
            .collect();
        assert!((compute_rms_level(&loud) - 1.0).abs() < 1e-6);
    }

    #[test]
    fn aligner_preserves_sample_alignment_across_odd_chunks() {
        let mut aligner = PcmAligner::default();
        assert_eq!(aligner.push(&[1, 2, 3]), vec![1, 2]);
        assert_eq!(aligner.push(&[4, 5]), vec![3, 4]);
        assert_eq!(aligner.push(&[6]), vec![5, 6]);
    }
}
