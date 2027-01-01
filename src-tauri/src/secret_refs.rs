//! A saved key can point to a password manager instead of holding the key.
//!
//! `op://vault/item/field` is read with 1Password's own program each time it is
//! needed. The key itself is never written to disk by LM Code, and changing it
//! in 1Password is enough to change it here.
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

type R<T> = Result<T, String>;
/// 1Password may wait for a fingerprint.
const WAIT: Duration = Duration::from_secs(60);
/// Every message of a thread would ask otherwise.
const KEEP: Duration = Duration::from_secs(5 * 60);
const PREFIX: &str = "op://";

type Read = HashMap<String, (Instant, Vec<u8>)>;
static READ: Mutex<Option<Read>> = Mutex::new(None);

pub fn is_reference(bytes: &[u8]) -> bool {
    bytes.trim_ascii().starts_with(PREFIX.as_bytes())
}

/// The reference when it has a vault, an item and a field.
fn checked(bytes: &[u8]) -> R<&str> {
    let text = std::str::from_utf8(bytes.trim_ascii()).unwrap_or_default();
    let parts: Vec<&str> = text.strip_prefix(PREFIX).unwrap_or_default().split('/').collect();
    if text.len() > 512 || text.chars().any(char::is_control) || !(3..=4).contains(&parts.len()) || parts.iter().any(|part| part.trim().is_empty()) {
        return Err("A 1Password reference looks like op://vault/item/field.".into());
    }
    Ok(text)
}

/// Refuses a reference that cannot work before it is saved.
pub fn check(text: &str) -> R<()> {
    forget();
    if is_reference(text.as_bytes()) { checked(text.as_bytes()).map(drop) } else { Ok(()) }
}

/// The secret behind a saved value: the value itself, or what it points to.
pub fn open(bytes: Vec<u8>) -> R<Vec<u8>> {
    if !is_reference(&bytes) {
        return Ok(bytes);
    }
    let reference = checked(&bytes)?;
    let mut kept = READ.lock().unwrap_or_else(|e| e.into_inner());
    let kept = kept.get_or_insert_default();
    kept.retain(|_, (at, _)| at.elapsed() < KEEP);
    if let Some((_, secret)) = kept.get(reference) {
        return Ok(secret.clone());
    }
    let program = crate::provider_hub::process::resolve_binary(Some("op"), "").ok_or("Install the 1Password CLI (op) to use a reference that starts with op://.")?;
    let secret = ask(&program, reference)?;
    kept.insert(reference.into(), (Instant::now(), secret.clone()));
    Ok(secret)
}
/// The key behind something a person just typed, to try it before it is saved.
pub async fn open_typed(text: &str) -> R<String> {
    if !is_reference(text.as_bytes()) {
        return Ok(text.into());
    }
    let bytes = text.as_bytes().to_vec();
    forget();
    let secret = tokio::task::spawn_blocking(move || open(bytes)).await.map_err(|error| error.to_string())??;
    String::from_utf8(secret).map_err(|_| "1Password did not return text.".into())
}
/// After a key was saved again, the next request reads it fresh.
pub fn forget() {
    READ.lock().unwrap_or_else(|e| e.into_inner()).take();
}

fn ask(program: &std::path::Path, reference: &str) -> R<Vec<u8>> {
    use std::{io::Read, process::{Command, Stdio}};
    let mut command = Command::new(program);
    command.args(["read", "--no-newline", reference]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(path) = crate::provider_hub::process::path_with(program) {
        command.env("PATH", path);
    }
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x08000000);
    let mut child = command.spawn().map_err(|error| format!("The 1Password CLI could not start: {error}"))?;
    // Both ends are small, but a full pipe must not stop the program.
    let reader = |stream: Option<Box<dyn Read + Send>>| std::thread::spawn(move || { let mut bytes = Vec::new(); if let Some(stream) = stream { let _ = stream.take(64 * 1024).read_to_end(&mut bytes); } bytes });
    let out = reader(child.stdout.take().map(|stream| Box::new(stream) as Box<dyn Read + Send>));
    let said = reader(child.stderr.take().map(|stream| Box::new(stream) as Box<dyn Read + Send>));
    let begun = Instant::now();
    let status = loop {
        match child.try_wait().map_err(|error| error.to_string())? {
            Some(status) => break status,
            None if begun.elapsed() > WAIT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("1Password did not answer. Unlock it and try again.".into());
            }
            None => std::thread::sleep(Duration::from_millis(40)),
        }
    };
    let (secret, said) = (out.join().unwrap_or_default(), said.join().unwrap_or_default());
    if !status.success() || secret.is_empty() {
        let said = String::from_utf8_lossy(&said);
        // `[ERROR] 2026/01/01 10:00:00 text`
        let line = said.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("it gave no reason").trim();
        let line = line.strip_prefix("[ERROR]").map_or(line, |rest| rest.trim().splitn(3, ' ').nth(2).unwrap_or(rest));
        return Err(format!("1Password could not read {reference}: {}", line.chars().take(200).collect::<String>()));
    }
    Ok(secret)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_whole_references_are_followed() {
        assert_eq!(open(b"sk-plain".to_vec()).unwrap(), b"sk-plain");
        assert!(is_reference(b" op://a/b/c\n") && !is_reference(b"https://op://"));
        assert_eq!(checked(b"op://Private/Open AI/credential").unwrap(), "op://Private/Open AI/credential");
        assert!(checked(b"op://Private/item/section/field").is_ok());
        for bad in [&b"op://"[..], b"op://a/b", b"op://a//c", b"op://a/b/c/d/e", b"op://a/b/c\nd"] {
            assert!(checked(bad).is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_program_answers_with_the_key_or_a_reason() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let program = temp.path().join("op");
        std::fs::write(&program, "#!/bin/sh\n[ \"$1 $2\" = 'read --no-newline' ] || exit 9\ncase \"$3\" in *locked*) echo '[ERROR] 2026/01/01 10:00:00 session expired, sign in' >&2; exit 1;; *) printf 'sk-from-op';; esac\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(ask(&program, "op://Private/key/credential").unwrap(), b"sk-from-op");
        assert_eq!(ask(&program, "op://Private/locked/credential").unwrap_err(), "1Password could not read op://Private/locked/credential: session expired, sign in");
    }
}
