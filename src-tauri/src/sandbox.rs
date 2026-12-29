//! Sandboxing, persistent terminal, FS policy, web tools, guards (Phase 5).
//!
//! Local execution is NOT an isolation boundary (see SPEC). Docker is the
//! opt-in boundary; every Docker call fails loud when the daemon is missing.
//! Approval answers WHETHER a tool runs; the sandbox provider answers WHERE.

use cap_fs_ext::DirExt;
use cap_std::{ambient_authority, fs::Dir};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;

pub const PROVIDER_KEY: &str = "sandbox.provider";
pub const DOCKER_IMAGE_KEY: &str = "sandbox.docker_image";
pub const TOOL_TIMEOUT_KEY: &str = "guards.tool_timeout_secs";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SandboxProvider {
    Local,
    Docker,
}

pub fn provider(store: &crate::store::Store) -> SandboxProvider {
    let name: String = store.setting(PROVIDER_KEY).unwrap_or_default();
    if name == "docker" {
        SandboxProvider::Docker
    } else {
        SandboxProvider::Local
    }
}

pub fn docker_image(store: &crate::store::Store) -> String {
    let image: String = store.setting(DOCKER_IMAGE_KEY).unwrap_or_default();
    if image.trim().is_empty() {
        if cfg!(windows) {
            "mcr.microsoft.com/windows/servercore:ltsc2022".to_string()
        } else {
            "alpine:3.20".to_string()
        }
    } else {
        image
    }
}

/// Validate a container image reference.
///
/// The image occupies the **image slot** of a `docker run` command line.
/// Docker's CLI stops flag parsing at the first positional argument, so a
/// value that begins with `-` is read as a `docker run` flag — which would let
/// a caller ask for `--privileged`, `--net=host`, or mount the Docker socket.
/// A reference is therefore restricted to the characters a registry
/// reference can actually contain, and may not start with a dash.
pub fn validate_image(image: &str) -> Result<(), String> {
    let trimmed = image.trim();
    if trimmed.is_empty() || trimmed.len() > 255 {
        return Err("Container image must be 1-255 characters.".into());
    }
    if trimmed.starts_with('-') {
        return Err("Container image must not start with '-'.".into());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/' | ':' | '@'))
    {
        return Err("Container image may only contain letters, digits and . _ - / : @".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn sandbox_status(
    state: tauri::State<'_, crate::AppState>,
) -> Result<serde_json::Value, String> {
    let active = {
        let store = state.database()?;
        provider(&store)
    };
    let docker = tokio::process::Command::new("docker")
        .args(["info", "--format", "{{.ServerVersion}}"])
        .output()
        .await
        .map_err(|_| "docker-not-found".to_string());
    Ok(serde_json::json!({
        "provider": format!("{active:?}").to_lowercase(),
        "warning": "Local execution is NOT an isolation boundary. Use Docker for untrusted work.",
        "docker": match docker {
            Ok(output) if output.status.success() => String::from_utf8_lossy(&output.stdout).trim().to_string(),
            _ => "unavailable".to_string(),
        },
    }))
}

#[tauri::command]
pub async fn set_sandbox_provider(
    state: tauri::State<'_, crate::AppState>,
    provider_name: String,
    image: Option<String>,
) -> Result<(), String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the active operation before changing the sandbox provider.")?;
    if provider_name != "local" && provider_name != "docker" {
        return Err("Sandbox provider must be 'local' or 'docker'.".into());
    }
    let store = state.database()?;
    store.save_setting(PROVIDER_KEY, &provider_name)?;
    if let Some(image) = image {
        if image.len() > 300 {
            return Err("Docker image reference is too long.".into());
        }
        // The pinned image is still validated here: it lands in the image slot
        // of a `docker run` command line, and a reference that begins with `-`
        // would be read by Docker as a run option.
        validate_image(&image)?;
        store.save_setting(DOCKER_IMAGE_KEY, &image)?;
    }
    Ok(())
}

// ---- Persistent terminal sessions ----

pub struct TerminalSession {
    child: crate::execution::ExecutionChild,
    input: tokio::process::ChildStdin,
    output: tokio::process::ChildStdout,
    errors: tokio::process::ChildStderr,
    owner: String,
    powershell: bool,
    timeout: Duration,
}

pub struct TerminalRegistry {
    sessions: HashMap<String, TerminalSession>,
}
impl TerminalRegistry {
    pub fn new() -> Self {
        Self {
            sessions: HashMap::new(),
        }
    }
    pub fn create(
        &mut self,
        config: &crate::execution::ExecutionConfig,
        workspace: &str,
        owner: &str,
    ) -> Result<String, String> {
        if self.sessions.len() >= 8 {
            return Err("At most 8 persistent terminal sessions.".into());
        }
        if !config.bash.enabled || config.bash_path.is_empty() {
            return Err("Enable and configure Bash/shell execution in Settings first.".into());
        }
        let execution = crate::execution::LocalExecution::new(config.clone(), workspace)?;
        let cwd = execution.shell_directory()?;
        let powershell = config.bash_path.to_ascii_lowercase().contains("powershell")
            || config.bash_path.to_ascii_lowercase().contains("pwsh");
        let mut command = tokio::process::Command::new(&config.bash_path);
        if powershell {
            command.args(["-NoProfile", "-NonInteractive", "-Command", "-"]);
        } else {
            command.args(["--noprofile", "--norc", "-s"]);
        }
        command
            .current_dir(cwd)
            .envs(&config.bash.environment)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        crate::execution::memory_limit(&mut command, &config.bash);
        let mut child = crate::execution::managed_spawn(command)
            .map_err(|e| format!("Could not start terminal shell: {e}"))?;
        let input = child.stdin().take().ok_or("Missing terminal input")?;
        let output = child.stdout().take().ok_or("Missing terminal output")?;
        let errors = child.stderr().take().ok_or("Missing terminal errors")?;
        let id = format!("term-{}", uuid::Uuid::new_v4());
        self.sessions.insert(
            id.clone(),
            TerminalSession {
                child,
                input,
                output,
                errors,
                owner: owner.into(),
                powershell,
                timeout: Duration::from_secs(config.bash.timeout_seconds),
            },
        );
        Ok(id)
    }
    pub async fn send(
        &mut self,
        id: &str,
        input: &str,
        owner: &str,
    ) -> Result<serde_json::Value, String> {
        use tokio::io::AsyncWriteExt;
        if input.is_empty() || input.len() > 8192 {
            return Err("Terminal input must contain 1–8192 bytes.".into());
        }
        if self
            .sessions
            .get(id)
            .is_none_or(|session| session.owner != owner)
        {
            return Err("Terminal session does not belong to this conversation.".into());
        }
        // Removing before await makes cancellation drop the child/tree, not
        // leave a half-executed command in the persistent registry.
        let mut session = self
            .sessions
            .remove(id)
            .ok_or("Terminal session no longer exists.")?;
        let sentinel = format!("__LMCODE_DONE_{}__", uuid::Uuid::new_v4().simple());
        let payload = if session.powershell {
            format!("[Console]::InputEncoding=[System.Text.UTF8Encoding]::new(); [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new(); $OutputEncoding=[Console]::OutputEncoding\n$global:LASTEXITCODE=0\n{input}\n$lmcode_status=if ($?) {{0}} elseif ($LASTEXITCODE) {{$LASTEXITCODE}} else {{1}}\n[Console]::Out.WriteLine(\"{sentinel}:$lmcode_status\"); [Console]::Error.WriteLine(\"{sentinel}:$lmcode_status\")\n")
        } else {
            format!("{input}\n__lmcode_status=$?\nprintf '\\n{sentinel}:%s\\n' \"$__lmcode_status\"\nprintf '\\n{sentinel}:%s\\n' \"$__lmcode_status\" >&2\n")
        };
        let started = std::time::Instant::now();
        let operation = async {
            session
                .input
                .write_all(payload.as_bytes())
                .await
                .map_err(|e| e.to_string())?;
            session.input.flush().await.map_err(|e| e.to_string())?;
            tokio::try_join!(
                read_until_sentinel(&mut session.output, &sentinel),
                read_until_sentinel(&mut session.errors, &sentinel)
            )
        };
        let ((stdout, exit), (stderr, _)) = tokio::time::timeout(session.timeout, operation).await
            .map_err(|_| "Terminal command timed out. The process tree was stopped and this session is closed.".to_string())??;
        self.sessions.insert(id.to_string(), session);
        Ok(
            serde_json::json!({"stdout":stdout,"stderr":stderr,"exitCode":exit,"isError":exit != 0,"durationMs":started.elapsed().as_millis()}),
        )
    }
    pub async fn close(&mut self, id: &str, owner: &str) -> Result<(), String> {
        if self
            .sessions
            .get(id)
            .is_none_or(|session| session.owner != owner)
        {
            return Err("Terminal session does not belong to this conversation.".into());
        }
        let mut session = self
            .sessions
            .remove(id)
            .ok_or("Terminal session no longer exists.")?;
        let _ = session.child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(3), session.child.wait()).await;
        Ok(())
    }
    /// Close every terminal session.
    ///
    /// Tauri ends the application with `std::process::exit`, so no destructor
    /// runs and the `Drop`-based kill never fires. This is the graceful path
    /// that terminates each shell and reaps it before the process exits.
    pub async fn close_all(&mut self) {
        let ids: Vec<String> = self.sessions.keys().cloned().collect();
        for id in ids {
            let Some(mut session) = self.sessions.remove(&id) else {
                continue;
            };
            let _ = session.child.start_kill();
            let _ = tokio::time::timeout(Duration::from_secs(3), session.child.wait()).await;
        }
    }
    /// Close every terminal session owned by one conversation.
    ///
    /// Deleting a conversation must not leave its shells running with no
    /// reachable handle.
    pub async fn close_owned(&mut self, owner: &str) {
        let owned: Vec<String> = self
            .sessions
            .iter()
            .filter(|(_, session)| session.owner == owner)
            .map(|(id, _)| id.clone())
            .collect();
        for id in owned {
            let Some(mut session) = self.sessions.remove(&id) else {
                continue;
            };
            let _ = session.child.start_kill();
            let _ = tokio::time::timeout(Duration::from_secs(3), session.child.wait()).await;
        }
    }
    pub fn ids(&self) -> Vec<String> {
        self.sessions.keys().cloned().collect()
    }
}
impl Default for TerminalRegistry {
    fn default() -> Self {
        Self::new()
    }
}

async fn read_until_sentinel(
    stream: &mut (impl tokio::io::AsyncRead + Unpin),
    sentinel: &str,
) -> Result<(String, i32), String> {
    use tokio::io::AsyncReadExt;
    let mut collected = Vec::new();
    let mut buffer = [0; 4096];
    loop {
        let count = stream.read(&mut buffer).await.map_err(|e| e.to_string())?;
        if count == 0 {
            return Err("Terminal exited before command completion. The session is closed.".into());
        }
        collected.extend_from_slice(&buffer[..count]);
        if collected.len() > 65536 + sentinel.len() + 32 {
            return Err("Terminal output exceeded 64 KiB. The process tree was stopped and this session is closed.".into());
        }
        let text = String::from_utf8_lossy(&collected);
        if let Some(position) = text.find(sentinel) {
            if let Some(end) = text[position..].find('\n') {
                let code = text[position + sentinel.len()..position + end]
                    .trim()
                    .strip_prefix(':')
                    .and_then(|s| s.parse::<i32>().ok())
                    .ok_or("Invalid terminal completion marker")?;
                let output = text[..position]
                    .strip_suffix('\n')
                    .unwrap_or(&text[..position]);
                if output.len() > 65536 {
                    return Err("Terminal output exceeded 64 KiB. The session is closed.".into());
                }
                return Ok((output.to_string(), code));
            }
        }
    }
}

// ---- FS policy over workspace.rs ----

const DENY_BASENAMES: [&str; 3] = [".env", "id_rsa", "id_ed25519"];
const DENY_SUFFIXES: [&str; 2] = [".pem", ".pfx"];
const DENY_DIRS: [&str; 1] = [".ssh"];

/// Allowlist = workspace root; deny exfiltration patterns, binaries, oversize.
pub fn check_fs_path(root: &str, request: &str, for_write: bool) -> Result<(), String> {
    if request.len() > 4096 {
        return Err("File path is too long.".into());
    }
    let lowered = request.replace('\\', "/").to_lowercase();
    for part in lowered.split('/') {
        if part == ".lmcode-transactions" || part.starts_with(".lmcode-txn-") {
            return Err(
                "Internal workspace transaction files are only accessible through recover_patch."
                    .into(),
            );
        }
        if DENY_DIRS.contains(&part) {
            return Err("Access under .ssh is never allowed.".into());
        }
    }
    if let Some(base) = lowered.rsplit('/').next() {
        if DENY_BASENAMES
            .iter()
            .any(|denied| base == *denied || base.starts_with(".env."))
        {
            return Err(
                "Credential files (.env, private keys) are never readable by the model.".into(),
            );
        }
        if DENY_SUFFIXES.iter().any(|suffix| base.ends_with(suffix)) {
            return Err("Private key material is never readable by the model.".into());
        }
    }
    let _ = (root, for_write);
    Ok(())
}

pub fn check_bytes(bytes: &[u8], limit: usize) -> Result<(), String> {
    if bytes.len() > limit {
        return Err(format!(
            "File exceeds the {} KiB tool limit; read a smaller range.",
            limit / 1024
        ));
    }
    if bytes.iter().take(8192).any(|byte| *byte == 0) {
        return Err("Binary files are not readable as text.".into());
    }
    Ok(())
}

// ---- Outbound address checks ----

/// Whether an address is inside a range the app must never reach: loopback,
/// link-local, private, or otherwise reserved.
///
/// Every outbound HTTP path uses this so a model, a hostile page or a
/// malicious MCP server cannot use one tool to reach a service the other
/// tools refuse.
pub fn is_blocked_ip(ip: &std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_link_local()
                || o[0] == 0
                || o[0] >= 224
                || o[0] == 10
                || (o[0] == 172 && (16..=31).contains(&o[1]))
                || (o[0] == 192 && o[1] == 168)
                || (o[0] == 169 && o[1] == 254)
                || (o[0] == 100 && (64..=127).contains(&o[1]))
                || (o[0] == 192 && o[1] == 0 && o[2] == 2)
                || (o[0] == 192 && o[1] == 0 && o[2] == 0)
                || (o[0] == 198 && o[1] == 51 && o[2] == 100)
                || (o[0] == 198 && (18..=19).contains(&o[1]))
                || (o[0] == 203 && o[1] == 0 && o[2] == 113)
                || (o[0] == 192 && o[1] == 88 && o[2] == 99)
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_blocked_ip(&std::net::IpAddr::V4(mapped));
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xe000) != 0x2000
                || (v6.segments()[0] == 0x2001 && (v6.segments()[1] & 0xfe00) == 0)
                || (v6.segments()[0] == 0x2001 && v6.segments()[1] == 0x0db8)
                || v6.segments()[0] == 0x2002
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

/// DNS answers that were validated for one fetch hop. The addresses are
/// pinned onto the reqwest client that performs the request so the socket
/// cannot re-resolve the name to a different (rebound) answer.
/// A URL whose host has been resolved and checked against the private-address
/// policy. The vetted addresses are pinned onto the client that performs the
/// request, so the socket cannot re-resolve the name to a different answer.
pub struct VettedTarget {
    /// Hostname for `resolve_to_addrs` when DNS pinning applies; `None` for
    /// literal-IP URLs, which reqwest dials directly.
    pub domain: Option<String>,
    /// Every validated address for the host (URL port applied by reqwest).
    pub addrs: Vec<std::net::SocketAddr>,
}

// Test-only authority for one exact, explicitly scoped loopback fixture. It
// cannot be configured by tools, environment variables, or production builds.
#[cfg(test)]
tokio::task_local! { pub(crate) static HTTP_TEST_ORIGIN: reqwest::Url; }

#[cfg(test)]
pub(crate) fn is_http_test_origin(url: &reqwest::Url) -> bool {
    url.host_str() == Some("127.0.0.1")
        && HTTP_TEST_ORIGIN
            .try_with(|origin| origin.origin() == url.origin())
            .unwrap_or(false)
}

/// Resolve a URL's host once and refuse private, loopback, link-local and
/// cloud-metadata answers.
///
/// `allow_private` opts into the private range; it exists for the user's own
/// loopback fixtures and is never set by a model-facing tool.
pub async fn vet_fetch_target(
    url: &reqwest::Url,
    allow_private: bool,
) -> Result<VettedTarget, String> {
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("The URL requires HTTP(S) without embedded credentials.".into());
    }
    let host = url.host_str().ok_or("The URL needs a host.")?;
    #[cfg(test)]
    let allow_private = allow_private || is_http_test_origin(url);
    let port = url.port_or_known_default().unwrap_or(443);
    // IPv6 literals arrive bracketed (host_str gives "[::1]"); validate the
    // literal address rather than attempting a DNS lookup on the brackets.
    let literal = host
        .strip_prefix('[')
        .and_then(|inner| inner.strip_suffix(']'))
        .unwrap_or(host);
    if let Ok(ip) = literal.parse::<std::net::IpAddr>() {
        if !allow_private && is_blocked_ip(&ip) {
            return Err(
                "Address blocked: loopback, link-local, and private addresses are not fetchable."
                    .into(),
            );
        }
        return Ok(VettedTarget {
            domain: None,
            addrs: Vec::new(),
        });
    }
    let addrs: Vec<std::net::SocketAddr> = tokio::time::timeout(
        Duration::from_secs(4),
        tokio::net::lookup_host((host, port)),
    )
    .await
    .map_err(|_| "Host resolution timed out.".to_string())?
    .map_err(|_| "Could not resolve the host.".to_string())?
    .collect();
    if addrs.is_empty() {
        return Err("Could not resolve the host.".to_string());
    }
    for addr in &addrs {
        if !allow_private && is_blocked_ip(&addr.ip()) {
            return Err(
                "Address blocked: host resolves to a loopback, link-local, or private address."
                    .into(),
            );
        }
    }
    Ok(VettedTarget {
        domain: Some(host.to_string()),
        addrs,
    })
}

/// Fixed-string file search inside the workspace. Traversal and opens go
/// through capability `Dir` handles, so no path component — including one
/// swapped for a link mid-walk — can resolve outside the root. Links are
/// never entered or read, `check_fs_path` credential policy applies to every
/// candidate file, and per-file/aggregate read budgets keep total work
/// bounded. Skips hidden dirs, target-style build output, and dependency
/// folders.
#[cfg(test)]
pub fn file_search(root: &std::path::Path, needle: &str) -> Result<Vec<String>, String> {
    file_search_with_rules(root, needle, &crate::permission_rules::RuleSet::default())
}

pub fn file_search_with_rules(
    root: &std::path::Path,
    needle: &str,
    rules: &crate::permission_rules::RuleSet,
) -> Result<Vec<String>, String> {
    use std::io::Read;
    if needle.is_empty() || needle.len() > 200 {
        return Err("Search text must be 1-200 characters.".into());
    }
    const SKIP: [&str; 6] = [
        ".git",
        "node_modules",
        "target",
        ".venv",
        "dist",
        "__pycache__",
    ];
    const MAX_FILES: usize = 2000;
    const MAX_HITS: usize = 50;
    const MAX_FILE_BYTES: u64 = 524_288;
    const MAX_DEPTH: usize = 32;
    const READ_BUDGET: usize = 8 * 1024 * 1024;
    let canonical_root =
        std::fs::canonicalize(root).map_err(|_| "Could not identify search workspace.")?;
    let root_dir = Dir::open_ambient_dir(&canonical_root, ambient_authority())
        .map_err(|error| format!("Could not search workspace: {error}"))?;
    let permissions = crate::permission_rules::SearchPermissions::with_canonical_root(
        rules.clone(),
        root.to_path_buf(),
        canonical_root,
        "file_search",
    );
    let mut hits = Vec::new();
    let mut files_seen = 0usize;
    let mut entries_seen = 0usize;
    let mut bytes_read = 0usize;
    let mut budget_exhausted = false;
    let mut restricted = false;
    let mut stack = vec![(root_dir, String::new(), 0usize)];
    'walk: while let Some((dir, prefix, depth)) = stack.pop() {
        let entries = dir
            .entries()
            .map_err(|error| format!("Could not search workspace: {error}"))?;
        for entry in entries.filter_map(|entry| entry.ok()) {
            entries_seen += 1;
            if entries_seen > 20_000 {
                hits.push("… (file_search stopped at its directory entry limit; results may be incomplete)".into());
                break 'walk;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || SKIP.contains(&name.as_str()) {
                continue;
            }
            let kind = match entry.file_type() {
                Ok(kind) => kind,
                Err(_) => continue,
            };
            // Links are never followed or reported, at any depth.
            if kind.is_symlink() {
                continue;
            }
            let relative = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            if kind.is_dir() {
                if depth < MAX_DEPTH {
                    if let Ok(child) = dir.open_dir_nofollow(&name) {
                        stack.push((child, relative, depth + 1));
                    }
                }
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            if !permissions.allows(&relative) {
                restricted = true;
                continue;
            }
            files_seen += 1;
            if files_seen > MAX_FILES {
                return Err(
                    "Workspace is too large for file_search; narrow the workspace folder.".into(),
                );
            }
            // Same sensitive-file policy as the workspace tools.
            if check_fs_path("", &relative, false).is_err() {
                continue;
            }
            if bytes_read >= READ_BUDGET {
                budget_exhausted = true;
                break 'walk;
            }
            // The open itself refuses links and non-regular files. A metadata
            // check before an ordinary open would leave a symlink/FIFO race.
            let file = match crate::workspace::open_file_no_links(
                &dir,
                &name,
                cap_std::fs::OpenOptions::new().read(true),
            ) {
                Ok(file) => file,
                Err(_) => continue,
            };
            // Metadata size is an early optimization only; the bounded read
            // below is enforced even if the file grows before or during it.
            match file.metadata() {
                Ok(meta) if meta.len() <= MAX_FILE_BYTES => {}
                _ => continue,
            }
            let mut bytes = Vec::new();
            if (&file)
                .take((MAX_FILE_BYTES + 1).min((READ_BUDGET - bytes_read) as u64))
                .read_to_end(&mut bytes)
                .is_err()
            {
                continue;
            }
            bytes_read += bytes.len();
            if bytes_read >= READ_BUDGET {
                budget_exhausted = true;
            }
            if bytes.len() as u64 > MAX_FILE_BYTES {
                continue;
            }
            if bytes.iter().take(1024).any(|byte| *byte == 0) {
                continue;
            }
            let text = String::from_utf8_lossy(&bytes);
            let display = relative
                .split('/')
                .fold(root.to_path_buf(), |path, part| path.join(part))
                .to_string_lossy()
                .into_owned();
            for (number, line) in text.lines().enumerate() {
                if line.contains(needle) {
                    hits.push(format!(
                        "{}:{}: {}",
                        display,
                        number + 1,
                        line.chars().take(200).collect::<String>()
                    ));
                    if hits.len() >= MAX_HITS {
                        break 'walk;
                    }
                    break;
                }
            }
        }
    }
    if budget_exhausted {
        hits.push(
            "… (file_search stopped at its aggregate read budget; results may be incomplete)"
                .to_string(),
        );
    }
    if restricted {
        hits.push(
            "… (some files were excluded by permission rules; search results are incomplete)"
                .into(),
        );
    }
    Ok(hits)
}

// ---- Guards ----

/// Loop hygiene: three identical consecutive tool calls in a row end the
/// streak with an errored result instead of burning more rounds.
pub fn check_repetition(
    history: &[(String, String)],
    alias: &str,
    arguments: &str,
) -> Option<String> {
    // Repeated polls are how a model follows a quiet long-running process.
    // The owned process lifetime, output and turn budgets remain bounded.
    if matches!(
        alias,
        "process_poll" | "check_report" | "verification_report"
    ) {
        return None;
    }
    if history.len() >= 2
        && history
            .iter()
            .rev()
            .take(2)
            .all(|(name, args)| name == alias && args == arguments)
    {
        return Some(format!(
            "The same {alias} call already ran twice with identical arguments and changed nothing. \
             Try different arguments, inspect the previous results, or explain what is blocking before retrying."
        ));
    }
    None
}

pub fn effective_timeout_secs(store: &crate::store::Store, default_secs: u64) -> u64 {
    let configured: Option<u64> = store.setting(TOOL_TIMEOUT_KEY).unwrap_or_default();
    match configured {
        Some(0) | None => default_secs,
        Some(secs) => default_secs.min(secs.clamp(5, 600)),
    }
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    #[tokio::test]
    async fn persistent_bash_preserves_state_binds_owner_and_closes_failed_sessions() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::create_dir(temp.path().join("sub")).unwrap();
        let mut config = crate::execution::ExecutionConfig::default();
        config.bash.timeout_seconds = 1;
        let mut registry = super::TerminalRegistry::new();
        let id = registry
            .create(&config, temp.path().to_str().unwrap(), "owner")
            .unwrap();
        assert!(registry.send(&id, "echo denied", "other").await.is_err());
        assert!(registry.close(&id, "other").await.is_err());
        let result = registry
            .send(
                &id,
                "cd sub; value='héllo世界'; printf '%s' \"$value\"",
                "owner",
            )
            .await
            .unwrap();
        assert_eq!(result["stdout"], "héllo世界");
        let result = registry
            .send(
                &id,
                "printf '%s:%s' \"$value\" \"${PWD##*/}\"; printf 'problem' >&2; false",
                "owner",
            )
            .await
            .unwrap();
        assert_eq!(result["stdout"], "héllo世界:sub");
        assert_eq!(result["stderr"], "problem");
        assert_eq!(result["exitCode"], 1);
        assert_eq!(result["isError"], true);
        assert!(registry
            .send(&id, "sleep 10; touch orphan-marker", "owner")
            .await
            .unwrap_err()
            .contains("timed out"));
        assert!(!registry.ids().contains(&id));
        let id = registry
            .create(&config, temp.path().to_str().unwrap(), "owner")
            .unwrap();
        registry.close(&id, "owner").await.unwrap();
        assert!(!registry.ids().contains(&id));
    }
    use super::*;
    #[tokio::test]
    async fn mapped_private_addresses_are_rejected() {
        for target in [
            "http://[::ffff:10.0.0.1]/",
            "http://198.51.100.1/",
            "http://240.0.0.1/",
            "http://[2001:db8::1]/",
            "http://name:secret@1.1.1.1/",
        ] {
            assert!(
                vet_fetch_target(&reqwest::Url::parse(target).unwrap(), false)
                    .await
                    .is_err(),
                "{target}"
            );
        }
    }
    #[test]
    fn fs_policy_denies_credentials_and_ssh() {
        assert!(check_fs_path("C:\\work", ".ssh/id_rsa", false).is_err());
        assert!(check_fs_path("C:\\work", "app/.env", false).is_err());
        assert!(check_fs_path("C:\\work", "certs/key.pem", false).is_err());
        assert!(check_fs_path("C:\\work", "src/main.rs", false).is_ok());
        assert!(check_bytes(b"hello", 1024).is_ok());
        assert!(check_bytes(b"a\0b", 1024).is_err());
        assert!(check_bytes(&vec![b'x'; 2048], 1024).is_err());
    }
    #[test]
    fn repetition_trips_on_third_identical_call() {
        let history = vec![
            ("t".to_string(), "{}".to_string()),
            ("t".to_string(), "{}".to_string()),
        ];
        assert!(check_repetition(&history, "t", "{}").is_some());
        assert!(check_repetition(&history, "t", "{\"x\":1}").is_none());
        assert!(check_repetition(&history[..1], "t", "{}").is_none());
    }
    #[test]
    fn file_search_finds_text_and_skips_deps() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "hello needle world").unwrap();
        std::fs::create_dir(dir.path().join("node_modules")).unwrap();
        std::fs::write(
            dir.path().join("node_modules").join("b.txt"),
            "needle hidden",
        )
        .unwrap();
        let hits = file_search(dir.path(), "needle").unwrap();
        assert_eq!(hits.len(), 1);
        assert!(hits[0].contains("a.txt"));
    }
    #[cfg(unix)]
    #[test]
    fn file_search_never_reads_through_links() {
        use std::os::unix::fs::symlink;
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("linked.txt"), "needle outside file").unwrap();
        std::fs::create_dir(outside.path().join("private")).unwrap();
        std::fs::write(
            outside.path().join("private").join("inner.txt"),
            "needle outside dir",
        )
        .unwrap();
        symlink(
            outside.path().join("linked.txt"),
            root.path().join("linked-file.txt"),
        )
        .unwrap();
        symlink(
            outside.path().join("private"),
            root.path().join("linked-dir"),
        )
        .unwrap();
        let hits = file_search(root.path(), "needle").unwrap();
        assert!(hits.is_empty(), "search escaped through links: {hits:?}");
    }
    #[test]
    fn file_search_applies_credential_policy_and_size_cap() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("secret.pem"), "needle fake key").unwrap();
        std::fs::write(dir.path().join("app.env"), "needle visible").unwrap();
        std::fs::write(dir.path().join("big.log"), "x".repeat(600_000)).unwrap();
        std::fs::write(dir.path().join("ok.txt"), "needle here").unwrap();
        let hits = file_search(dir.path(), "needle").unwrap();
        assert_eq!(
            hits.len(),
            2,
            "credential and oversized files must be skipped: {hits:?}"
        );
        assert!(hits
            .iter()
            .all(|hit| hit.contains("ok.txt") || hit.contains("app.env")));
    }
    #[tokio::test]
    async fn vet_fetch_target_validates_literals_and_private_opt_in() {
        // Literal IPs need no DNS and would be dialed directly.
        let url = reqwest::Url::parse("http://8.8.8.8:8080/x").unwrap();
        let vetted = vet_fetch_target(&url, false).await.unwrap();
        assert!(vetted.domain.is_none() && vetted.addrs.is_empty());
        // Bracketed IPv6 literals parse as literals: public passes, private blocked.
        let url = reqwest::Url::parse("http://[2606:4700:4700::1111]/x").unwrap();
        assert!(vet_fetch_target(&url, false).await.is_ok());
        for url in [
            "http://[::1]/",
            "http://[fc00::1]/",
            "http://[fe80::1]/",
            "http://[::ffff:10.0.0.1]/",
        ] {
            let url = reqwest::Url::parse(url).unwrap();
            assert!(
                vet_fetch_target(&url, false).await.is_err(),
                "{url} should be blocked"
            );
        }
        // The explicit private-network opt-in still permits them.
        let url = reqwest::Url::parse("http://127.0.0.1:4317/x").unwrap();
        assert!(vet_fetch_target(&url, true).await.is_ok());
    }
    #[test]
    fn ssrf_guard_blocks_loopback_linklocal_and_private() {
        for ip in [
            "127.0.0.1",
            "127.1.2.3",
            "10.4.5.6",
            "172.16.9.9",
            "172.31.255.1",
            "192.168.0.5",
            "169.254.169.254",
            "0.0.0.0",
            "::1",
            "fc00::1",
            "fe80::1",
        ] {
            assert!(
                is_blocked_ip(&ip.parse().unwrap()),
                "{ip} should be blocked"
            );
        }
        for ip in [
            "8.8.8.8",
            "1.1.1.1",
            "93.184.216.34",
            "2606:4700:4700::1111",
        ] {
            assert!(
                !is_blocked_ip(&ip.parse().unwrap()),
                "{ip} should be allowed"
            );
        }
    }
}
