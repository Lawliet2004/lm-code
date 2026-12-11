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
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

pub const MAX_RPC_LINE_BYTES: usize = 8 * 1024 * 1024;
pub const DEFAULT_PROBE_TIMEOUT: Duration = Duration::from_secs(10);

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
        buf.clear();
        let n = reader
            .read_until(b'\n', buf)
            .await
            .map_err(|e| format!("Failed reading JSON-RPC frame: {e}"))?;
        if n == 0 {
            return Ok(None);
        }
        if buf.len() > MAX_RPC_LINE_BYTES {
            buf.truncate(MAX_RPC_LINE_BYTES);
        }
        let text = String::from_utf8_lossy(buf);
        let trimmed = text.trim();
        if trimmed.is_empty() || !trimmed.starts_with('{') {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            return Ok(Some(val));
        }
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

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(
            extract_semver("opencode v2.2.6"),
            Some("2.2.6".to_string())
        );
        assert_eq!(extract_semver("1.5.24"), Some("1.5.24".to_string()));
        assert_eq!(extract_semver("not a version"), None);
    }

    #[test]
    fn strips_ansi_color_and_hyperlink_sequences() {
        let raw = "\x1b[32mOpen:\x1b[0m https://auth.example.com/login";
        assert_eq!(strip_ansi(raw), "Open: https://auth.example.com/login");
    }
}
