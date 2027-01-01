//! Reads a reply aloud with the voice of the system. The text stays on this computer.
use std::{path::PathBuf, process::Stdio, sync::{Mutex, PoisonError}};
use tokio::{io::AsyncWriteExt, sync::watch};

const MOST: usize = 60_000;
static NOW: Mutex<Option<watch::Sender<bool>>> = Mutex::new(None);

/// A program that reads what it is given on its input, or as its last argument.
struct Voice {
    program: PathBuf,
    arguments: Vec<&'static str>,
    piped: bool,
}
fn voice() -> Option<Voice> {
    let find = |name: &str| crate::provider_hub::process::resolve_binary(Some(name), "");
    let made = |name: &str, arguments: &[&'static str], piped| find(name).map(|program| Voice { program, arguments: arguments.into(), piped });
    if cfg!(target_os = "macos") {
        made("say", &["-f", "-"], true)
    } else if cfg!(windows) {
        made("powershell", &["-NoProfile", "-NonInteractive", "-Command", "[Console]::InputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak([Console]::In.ReadToEnd())"], true)
    } else {
        made("spd-say", &["--wait", "--"], false).or_else(|| made("espeak-ng", &["--stdin"], true)).or_else(|| made("espeak", &["--stdin"], true))
    }
}
fn silence() {
    if let Some(before) = NOW.lock().unwrap_or_else(PoisonError::into_inner).take() {
        let _ = before.send(true);
    }
}
async fn speak(voice: &Voice, text: &str, stop: &mut watch::Receiver<bool>) -> Result<(), String> {
    let mut command = tokio::process::Command::new(&voice.program);
    command.args(&voice.arguments).stdin(if voice.piped { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::null()).stderr(Stdio::null());
    if !voice.piped {
        command.arg(text);
    }
    let mut child = crate::execution::managed_spawn(command).map_err(|e| format!("The voice could not start: {e}"))?;
    if let Some(mut input) = child.stdin().take() {
        let _ = input.write_all(text.as_bytes()).await;
    }
    let ended = tokio::select! { _ = stop.changed() => None, ended = child.wait() => Some(ended) };
    match ended {
        None => {
            let _ = child.start_kill();
            let _ = child.wait().await;
            // The speech service goes on without the program that asked it.
            if !voice.piped {
                let _ = tokio::process::Command::new(&voice.program).arg("--cancel").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().await;
            }
            Ok(())
        }
        Some(Ok(status)) if status.success() => Ok(()),
        Some(_) => Err("The voice of this system did not work. Check its speech settings.".into()),
    }
}

/// Answers when everything was read. Without a text it stops what is being read.
#[tauri::command]
pub async fn read_aloud(text: Option<String>) -> Result<(), String> {
    silence();
    let Some(text) = text.map(|text| text.chars().filter(|c| *c != '\0').take(MOST).collect::<String>()).filter(|text| !text.trim().is_empty()) else { return Ok(()) };
    let voice = voice().ok_or(if cfg!(target_os = "linux") { "Install Speech Dispatcher (spd-say) or eSpeak NG first." } else { "This system has no voice." })?;
    let (stop, mut stopped) = watch::channel(false);
    *NOW.lock().unwrap_or_else(PoisonError::into_inner) = Some(stop);
    speak(&voice, &text, &mut stopped).await
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[tokio::test]
    async fn the_voice_gets_the_text_as_text_and_stops_at_once() {
        let folder = tempfile::tempdir().unwrap();
        let heard = folder.path().join("heard");
        let make = |name: &str, body: &str| { let path = folder.path().join(name); std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap(); std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap(); path };
        let (stop, mut stopped) = watch::channel(false);
        let piped = Voice { program: make("piped", &format!("cat > '{}'", heard.display())), arguments: vec![], piped: true };
        speak(&piped, "-x $(id) “é”", &mut stopped).await.unwrap();
        assert_eq!(std::fs::read_to_string(&heard).unwrap(), "-x $(id) “é”");
        let argument = Voice { program: make("argument", &format!("printf %s \"$2\" > '{}'", heard.display())), arguments: vec!["--"], piped: false };
        speak(&argument, "--cancel", &mut stopped).await.unwrap();
        assert_eq!(std::fs::read_to_string(&heard).unwrap(), "--cancel");
        assert!(speak(&Voice { program: make("broken", "exit 3"), arguments: vec![], piped: true }, "a", &mut stopped).await.is_err());
        let long = Voice { program: make("long", "exec sleep 30"), arguments: vec![], piped: true };
        let begun = std::time::Instant::now();
        let (done, ()) = tokio::join!(speak(&long, "a", &mut stopped), async { tokio::time::sleep(std::time::Duration::from_millis(100)).await; stop.send(true).unwrap(); });
        assert!(done.is_ok() && begun.elapsed().as_secs() < 5);
    }
}
