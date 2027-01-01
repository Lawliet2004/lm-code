//! Shared subprocess resolution, safe process-group lifecycle, home-path
//! expansion, ANSI sanitization, and JSON-RPC 2.0 stdio framing helpers.

use process_wrap::tokio::{CommandWrap, KillOnDrop};
use serde_json::Value;
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

pub const MAX_RPC_LINE_BYTES: usize = 8 * 1024 * 1024;
pub const DEFAULT_PROBE_TIMEOUT: Duration = Duration::from_secs(15);

/// A slow CLI is not a sign-out. Keep execution failures distinct from a
/// successful model listing so callers can retry discovery without logging in.
pub async fn probe_models_command(
    executable: &Path,
    env: &[(String, String)],
    label: &str,
) -> Result<std::process::Output, String> {
    probe_models_command_with_args(executable, env, &[], label).await
}

/// Same as `probe_models_command`, forwarding additional CLI arguments after `models`.
pub async fn probe_models_command_with_args(
    executable: &Path,
    env: &[(String, String)],
    extra_args: &[&str],
    label: &str,
) -> Result<std::process::Output, String> {
    let mut cmd = Command::new(executable);
    cmd.arg("models")
        .args(extra_args)
        .kill_on_drop(true)
        .env("NO_COLOR", "1")
        .envs(env.iter().map(|(k, v)| (k, v)))
        .stdin(Stdio::null());
    let output = tokio::time::timeout(DEFAULT_PROBE_TIMEOUT, cmd.output())
        .await
        .map_err(|_| format!("{label} model discovery timed out."))?
        .map_err(|e| format!("Could not start {label} model discovery: {e}"))?;
    // Some CLIs give up on their own network requests before our deadline.
    // Do not expose their raw diagnostics (which can include account data).
    if !output.status.success() {
        let timed_out = [&output.stderr, &output.stdout].iter().any(|bytes| {
            let text = String::from_utf8_lossy(bytes).to_ascii_lowercase();
            text.contains("timed out") || text.contains("timeout") || text.contains("etimedout")
        });
        if timed_out {
            return Err(format!("{label} model discovery timed out."));
        }
    }
    Ok(output)
}

pub fn user_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// Expand leading `~` or `~/` using the current user's home directory.
pub fn expand_tilde(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        if let Some(home) = user_home_dir() {
            return home;
        }
    }
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        if let Some(home) = user_home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(trimmed)
}

/// Create private directories without changing permissions on existing user paths.
pub fn prepare_account_dir(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("Choose an absolute path for this account.".into());
    }
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(path)
        .map_err(|e| format!("Cannot open account folder {}: {e}", path.display()))
}

pub fn candidate_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_var));
    }
    if let Some(home) = user_home_dir() {
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join(".opencode/bin"));
        dirs.push(home.join(".npm-global/bin"));
        dirs.push(home.join(".bun/bin"));
        dirs.push(home.join(".cargo/bin"));
        let nvm_dir = home.join(".nvm/versions/node");
        if let Ok(entries) = std::fs::read_dir(&nvm_dir) {
            let mut versions: Vec<PathBuf> = entries
                .flatten()
                .map(|entry| entry.path().join("bin"))
                .filter(|path| path.is_dir())
                .collect();
            versions.sort();
            versions.reverse();
            dirs.extend(versions);
        }
    }
    #[cfg(unix)]
    {
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/bin"));
    }
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(appdata).join("npm"));
        }
    }
    let mut seen = HashSet::new();
    dirs.retain(|dir| seen.insert(dir.clone()));
    dirs
}

/// The search path with the folder of `program` in it, when that is missing. A
/// script such as `npx` looks for `node` there, and an app started from the
/// desktop often has a shorter path than a terminal.
pub fn path_with(program: &Path) -> Option<std::ffi::OsString> {
    let folder = program.parent().filter(|dir| dir.is_absolute())?;
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<PathBuf> = std::env::split_paths(&path).collect();
    if dirs.iter().any(|dir| dir == folder) {
        return None;
    }
    dirs.push(folder.to_path_buf());
    std::env::join_paths(dirs).ok()
}

pub fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

pub fn find_in_dirs(name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    #[cfg(windows)]
    let names: Vec<String> = if Path::new(name).extension().is_some() {
        vec![name.to_string()]
    } else {
        vec![
            format!("{name}.exe"),
            format!("{name}.cmd"),
            format!("{name}.bat"),
            name.to_string(),
        ]
    };
    #[cfg(not(windows))]
    let names = vec![name.to_string()];

    for dir in dirs {
        for candidate_name in &names {
            let full = dir.join(candidate_name);
            if is_executable_file(&full) {
                return Some(full);
            }
        }
    }
    None
}

/// Resolve an explicit binary path (supporting `~/...` and bare executable names)
/// or search PATH + standard user CLI install folders for `default_binary`.
pub fn resolve_binary(default_binary: Option<&str>, custom_binary: &str) -> Option<PathBuf> {
    let trimmed = custom_binary.trim();
    if !trimmed.is_empty() {
        let candidate = expand_tilde(trimmed);
        if candidate.is_absolute()
            || trimmed.contains(std::path::MAIN_SEPARATOR)
            || trimmed.starts_with('~')
        {
            return is_executable_file(&candidate).then_some(candidate);
        }
        return find_in_dirs(trimmed, &candidate_search_dirs());
    }
    let binary = default_binary?;
    find_in_dirs(binary, &candidate_search_dirs())
}

/// Wrap a Tokio command with `KillOnDrop` + OS process-group/job isolation so
/// cancelled turns or dropped probes never leave orphaned child processes.
pub fn wrap_stdio_command(mut cmd: Command, capture_stderr: bool) -> CommandWrap {
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(if capture_stderr {
            Stdio::piped()
        } else {
            Stdio::null()
        });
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
    wrapped
}

pub async fn write_json_line(
    stdin: &mut tokio::process::ChildStdin,
    value: &Value,
) -> Result<(), String> {
    let mut line = serde_json::to_string(value).map_err(|e| e.to_string())?;
    line.push('\n');
    stdin
        .write_all(line.as_bytes())
        .await
        .map_err(|e| format!("Failed writing JSON-RPC frame: {e}"))?;
    stdin
        .flush()
        .await
        .map_err(|e| format!("Failed flushing JSON-RPC frame: {e}"))
}

pub async fn read_json_line(
    reader: &mut BufReader<tokio::process::ChildStdout>,
    buf: &mut Vec<u8>,
) -> Result<Option<Value>, String> {
    loop {
        // read_until preserves partial frames when a concurrent write wins select!.
        let n = (&mut *reader)
            .take((MAX_RPC_LINE_BYTES + 1 - buf.len()) as u64)
            .read_until(b'\n', buf)
            .await
            .map_err(|e| format!("Failed reading JSON-RPC frame: {e}"))?;
        if n == 0 {
            return Ok(None);
        }
        if buf.len() > MAX_RPC_LINE_BYTES {
            return Err("Agent JSON-RPC frame exceeds 8 MiB.".into());
        }
        let text = String::from_utf8_lossy(buf);
        let trimmed = text.trim();
        if trimmed.is_empty() || !trimmed.starts_with('{') {
            buf.clear();
            continue;
        }
        let frame = serde_json::from_str::<Value>(trimmed);
        buf.clear();
        return frame
            .map(Some)
            .map_err(|err| format!("Invalid agent JSON-RPC frame: {err}"));
    }
}

/// Probe `<executable> --version` with a bounded timeout and extract a clean version string.
pub async fn probe_cli_version(
    executable: &Path,
    env_vars: &[(String, String)],
    env_removals: &[String],
) -> Result<String, String> {
    let mut cmd = Command::new(executable);
    cmd.arg("--version")
        .kill_on_drop(true)
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for key in env_removals {
        cmd.env_remove(key);
    }
    for (k, v) in env_vars {
        cmd.env(k, v);
    }
    let output = tokio::time::timeout(Duration::from_secs(5), cmd.output())
        .await
        .map_err(|_| "CLI version check timed out after 5s.".to_string())?
        .map_err(|error| format!("Could not execute {}: {error}", executable.display()))?;
    let stdout = strip_ansi(&String::from_utf8_lossy(&output.stdout));
    let stderr = strip_ansi(&String::from_utf8_lossy(&output.stderr));
    let first_line = if !stdout.trim().is_empty() {
        stdout.lines().next().unwrap_or_default().trim().to_string()
    } else {
        stderr.lines().next().unwrap_or_default().trim().to_string()
    };
    if output.status.success() {
        Ok(extract_semver(&first_line).unwrap_or_else(|| {
            if first_line.is_empty() {
                "installed".into()
            } else {
                first_line
            }
        }))
    } else {
        Err(if first_line.is_empty() {
            format!("CLI exited with status {}", output.status)
        } else {
            first_line
        })
    }
}

/// Extract clean semver token like `0.174.0` or `1.5.24` from CLI version output.
pub fn extract_semver(raw: &str) -> Option<String> {
    for token in raw.split(|c: char| c.is_whitespace() || c == '(' || c == ')' || c == ',') {
        let candidate = token.trim_start_matches('v').trim();
        let parts: Vec<&str> = candidate.split('.').collect();
        if parts.len() >= 2
            && parts.len() <= 4
            && parts[0].chars().all(|c| c.is_ascii_digit())
            && !parts[0].is_empty()
            && parts[1]
                .chars()
                .take_while(|c| *c != '-' && *c != '+')
                .all(|c| c.is_ascii_digit())
            && !parts[1].is_empty()
        {
            return Some(candidate.to_string());
        }
    }
    None
}

/// Strip ANSI CSI/OSC escape sequences so CLI logs and auth URLs parse cleanly.
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek() {
                Some('[') => {
                    chars.next();
                    while let Some(&nc) = chars.peek() {
                        chars.next();
                        if ('@'..='~').contains(&nc) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(nc) = chars.next() {
                        if nc == '\x07' {
                            break;
                        }
                        if nc == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                _ => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

pub fn non_empty_str(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

pub fn extract_content_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| {
                item.as_str()
                    .map(str::to_owned)
                    .or_else(|| item.get("text").and_then(Value::as_str).map(str::to_owned))
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Some(Value::Object(map)) => map
            .get("text")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_default(),
        _ => String::new(),
    }
}

/// Turn LM Code's attachment envelope into plain text plus image files for
/// CLIs that cannot take inline image blocks. The JSON envelope itself must
/// never reach an agent: it is app transport, not something the user wrote.
pub fn plain_prompt(prompt: &str) -> Result<(String, Vec<PathBuf>), String> {
    let content = crate::attachments::model_content(prompt)?;
    let Some(parts) = content.as_array() else {
        return Ok((prompt.to_string(), Vec::new()));
    };
    let mut text = Vec::new();
    let mut images = Vec::new();
    for part in parts {
        if let Some(value) = part["text"].as_str() {
            text.push(value.to_string());
        } else if let Some(url) = part["image_url"]["url"].as_str() {
            images.push(save_image(url)?);
        } else {
            return Err("This agent accepts text and image attachments only.".into());
        }
    }
    Ok((text.join("\n\n"), images))
}

fn save_image(url: &str) -> Result<PathBuf, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let (mime, data) = url
        .trim_start_matches("data:")
        .split_once(";base64,")
        .ok_or("Invalid image.")?;
    let bytes = STANDARD.decode(data).map_err(|_| "Invalid image data.")?;
    let extension = match mime {
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        _ => "png",
    };
    // `tempfile` creates the file privately under an unguessable name.
    let mut file = tempfile::Builder::new()
        .prefix("lm-code-image-")
        .suffix(&format!(".{extension}"))
        .tempfile()
        .map_err(|e| format!("Could not prepare image attachment: {e}"))?;
    std::io::Write::write_all(&mut file, &bytes)
        .map_err(|e| format!("Could not prepare image attachment: {e}"))?;
    let (_, path) = file
        .keep()
        .map_err(|e| format!("Could not prepare image attachment: {e}"))?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_prompt_never_forwards_the_attachment_envelope() {
        assert_eq!(plain_prompt("/review").unwrap().0, "/review");
        let envelope = serde_json::json!({"kind":"lmcode-attachments-v1","text":"Look","attachments":[
            {"name":"a.png","imageUrl":"data:image/png;base64,aGVsbG8="},
            {"name":"n.txt","content":"notes"}]})
        .to_string();
        let (text, images) = plain_prompt(&envelope).unwrap();
        assert!(text.starts_with("Look") && text.contains("notes"));
        assert!(!text.contains("lmcode-attachments") && !text.contains("base64"));
        assert_eq!(std::fs::read(&images[0]).unwrap(), b"hello");
        std::fs::remove_file(&images[0]).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cli_network_timeout_is_not_an_empty_catalog() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let cli = dir.path().join("cli");
        std::fs::write(
            &cli,
            "#!/bin/sh\necho 'private-account: ETIMEDOUT' >&2\nexit 1\n",
        )
        .unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).unwrap();
        let error = probe_models_command(&cli, &[], "OpenCode")
            .await
            .unwrap_err();
        assert_eq!(error, "OpenCode model discovery timed out.");
    }

    #[test]
    fn extracts_clean_semver_from_cli_version_lines() {
        assert_eq!(
            extract_semver("codex-cli 0.174.0"),
            Some("0.174.0".to_string())
        );
        assert_eq!(
            extract_semver("grok 1.0.100 (a43f92cc35ed) [stable]"),
            Some("1.0.100".to_string())
        );
        assert_eq!(extract_semver("opencode v2.2.6"), Some("2.2.6".to_string()));
        assert_eq!(extract_semver("1.5.24"), Some("1.5.24".to_string()));
        assert_eq!(extract_semver("not a version"), None);
    }

    #[test]
    fn strips_ansi_color_and_hyperlink_sequences() {
        let raw = "\x1b[32mOpen:\x1b[0m https://auth.example.com/login";
        assert_eq!(strip_ansi(raw), "Open: https://auth.example.com/login");
    }
}
