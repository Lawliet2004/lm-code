//! Antigravity (`agy`) provider driver.
//!
//! Matches T3 Code's `AntigravityDriver` architecture:
//! - Native Agent Client Protocol (ACP) JSON-RPC 2.0 over stdio (`agy acp --stdio`)
//! - Live discovery of `configOptions` (`model`, `thought_level`, `mode`) and
//!   `models.availableModels`
//! - Full multi-instance support: each Antigravity instance can point to its own
//!   `--gemini-dir` profile directory to keep separate Google accounts isolated
//! - Zero hardcoded model catalogs.

use crate::provider_hub::{agent_tools::Ticket, commands::AgentCommand};
use super::acp::{first_answer, open};
use super::native::{flush_due, input, require_model, Rpc, Turn};
use crate::provider_hub::{
    process::{expand_tilde, non_empty_str, probe_cli_version, resolve_binary, user_home_dir},
    registry::{
        BoxFuture, DriverAuthCommand, DriverProbeOutput, NativeTurnContext, ProtocolTurnResult,
        ProviderDriver,
    },
    types::{
        AccountVerification, CliInvocation, DriverDescriptor, DriverEnvFieldDescriptor,
        DriverFieldDescriptor, ProviderAuthStatus, ProviderDriverKind, ProviderInstanceConfig,
        ProviderModelInfo,
    },
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use tokio::{process::Command, sync::watch};

pub struct AntigravityDriver;

const AUTH_ENV: &[&str] = &["GEMINI_API_KEY", "AGY_ADC_AUTH"];
const AGY_ACP_FORCE_FILE_STORAGE: &str = "AGY_ACP_FORCE_FILE_STORAGE";
const AGY_CLI_FORCE_FILE_TOKEN_STORAGE: &str = "AGY_CLI_FORCE_FILE_TOKEN_STORAGE";
/// Antigravity ACP cold start can include a Google OAuth token refresh over slow links;
/// killing the process too early cancels the refresh mid-flight and can look like a sign-out.
/// Keep this above `Rpc::call`'s 45s timeout so session close does not race the outer deadline.
const ANTIGRAVITY_PROBE_TIMEOUT: Duration = Duration::from_secs(60);
const ANTIGRAVITY_SESSION_CLOSE_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_PROBE_LOG_BYTES: u64 = 512 * 1024;

#[derive(Default)]
struct ProfileInner {
    active_turns: usize,
    generation: u64,
    next_probe_id: u64,
    cached_probe: Option<(u64, String, DriverProbeOutput)>,
    in_flight: Option<(u64, u64, String, watch::Receiver<Option<DriverProbeOutput>>)>,
}

#[derive(Default)]
struct ProfileState {
    request_lock: Arc<tokio::sync::Mutex<()>>,
    inner: Mutex<ProfileInner>,
}

static PROFILE_COORDINATOR: LazyLock<Mutex<HashMap<PathBuf, Arc<ProfileState>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn profile_key(profile_dir: Option<&Path>) -> PathBuf {
    let raw = profile_dir
        .map(Path::to_path_buf)
        .or_else(|| user_home_dir().map(|home| home.join(".gemini")))
        .unwrap_or_else(|| PathBuf::from(".gemini"));
    dunce::canonicalize(&raw).unwrap_or(raw)
}

fn profile_state(profile_dir: Option<&Path>) -> Arc<ProfileState> {
    let key = profile_key(profile_dir);
    let mut map = PROFILE_COORDINATOR
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    Arc::clone(map.entry(key).or_default())
}

fn probe_fingerprint(
    executable: &Path,
    profile_dir: Option<&Path>,
    env: &[(String, String)],
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(executable.to_string_lossy().as_bytes());
    hasher.update(b"\0");
    if let Some(dir) = profile_dir {
        hasher.update(dir.to_string_lossy().as_bytes());
    }
    hasher.update(b"\0");
    let mut sorted: Vec<(&str, &str)> = env.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    sorted.sort_unstable();
    for (k, v) in sorted {
        hasher.update(k.as_bytes());
        hasher.update(b"=");
        hasher.update(v.as_bytes());
        hasher.update(b"\0");
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

pub(crate) fn profile_dir_from_args(args: &[String]) -> Option<PathBuf> {
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if arg == "--gemini-dir" || arg == "--gemini_dir" {
            return iter
                .next()
                .map(|value| value.trim())
                .filter(|value| !value.is_empty())
                .map(expand_tilde);
        }
        if let Some(value) = arg
            .strip_prefix("--gemini-dir=")
            .or_else(|| arg.strip_prefix("--gemini_dir="))
        {
            let trimmed = value.trim();
            return (!trimmed.is_empty()).then(|| expand_tilde(trimmed));
        }
    }
    None
}

/// Marks an Antigravity profile as actively running a live session so background
/// probes do not launch competing `agy acp --stdio` processes against it.
pub(crate) struct SessionGuard {
    state: Arc<ProfileState>,
}

impl Drop for SessionGuard {
    fn drop(&mut self) {
        let mut inner = self.state.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.active_turns = inner.active_turns.saturating_sub(1);
    }
}

pub(crate) fn enter_session(profile_dir: Option<&Path>) -> SessionGuard {
    let state = profile_state(profile_dir);
    {
        let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.active_turns += 1;
    }
    SessionGuard { state }
}

/// Invalidates cached probe results for `profile_dir` and bumps its generation
/// so an older in-flight probe cannot repopulate cache after login/logout.
pub(crate) fn invalidate_profile(profile_dir: Option<&Path>) {
    let state = profile_state(profile_dir);
    let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    inner.generation += 1;
    inner.cached_probe = None;
    super::prepared::discard();
}

struct InFlightProbeGuard {
    state: Arc<ProfileState>,
    probe_id: u64,
    tx: Option<watch::Sender<Option<DriverProbeOutput>>>,
}

impl InFlightProbeGuard {
    fn finish(mut self, output: DriverProbeOutput) {
        {
            let mut inner = self.state.inner.lock().unwrap_or_else(|e| e.into_inner());
            if inner
                .in_flight
                .as_ref()
                .is_some_and(|(_, id, _, _)| *id == self.probe_id)
            {
                inner.in_flight = None;
            }
        }
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(Some(output));
        }
    }
}

impl Drop for InFlightProbeGuard {
    fn drop(&mut self) {
        if self.tx.is_some() {
            let mut inner = self.state.inner.lock().unwrap_or_else(|e| e.into_inner());
            if inner
                .in_flight
                .as_ref()
                .is_some_and(|(_, id, _, _)| *id == self.probe_id)
            {
                inner.in_flight = None;
            }
        }
    }
}

fn busy_probe_output(base: DriverProbeOutput) -> DriverProbeOutput {
    let mut out = base;
    out.auth = ProviderAuthStatus {
        status: "unknown".into(),
        hint: "Antigravity is busy with an active session.".into(),
        ..Default::default()
    };
    out.error = Some(
        "Antigravity is busy with an active session and temporarily unavailable for checks. Models will refresh when it finishes."
            .into(),
    );
    out
}

fn resolved_profile_dir(instance: &ProviderInstanceConfig) -> Option<PathBuf> {
    let trimmed = instance.home_path.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(expand_tilde(trimmed))
    }
}

fn paths_match(a: &Path, b: &Path) -> bool {
    match (dunce::canonicalize(a), dunce::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => a == b,
    }
}

/// True when `profile_dir` points to an account-specific directory distinct from the
/// user's default `~/.gemini` folder. Isolated profiles must not share the host OS
/// keyring or `~/.config/antigravity` with the primary Google account.
fn is_isolated_profile(profile_dir: Option<&Path>) -> bool {
    let Some(dir) = profile_dir else {
        return false;
    };
    if let Some(home) = user_home_dir() {
        let default_gemini = home.join(".gemini");
        if paths_match(dir, &default_gemini) {
            return false;
        }
    }
    true
}

fn default_keyring_unavailable() -> bool {
    #[cfg(target_os = "linux")]
    {
        if let Some(home) = user_home_dir() {
            let gemini = home.join(".gemini");
            return gemini
                .join("antigravity-cli/cache/antigravity-keyring-unavailable")
                .is_file()
                || gemini
                    .join("cache/antigravity-keyring-unavailable")
                    .is_file();
        }
    }
    false
}

/// The ACP data path alone does not isolate the Linux Secret Service. Each
/// profile also needs its own credential scope and no shared session bus.
fn antigravity_profile_env(
    instance: &ProviderInstanceConfig,
    resolved_env: &[(String, String)],
) -> (Option<PathBuf>, Vec<(String, String)>, bool) {
    let profile = resolved_profile_dir(instance);
    let isolated = is_isolated_profile(profile.as_deref());
    let mut env = resolved_env.to_vec();
    if let Some(dir) = profile.as_ref().filter(|_| isolated) {
        for (key, value) in [
            ("HOME", dir.join("cli-home").to_string_lossy().into_owned()),
            (
                "XDG_CONFIG_HOME",
                dir.join("xdg-config").to_string_lossy().into_owned(),
            ),
            (
                "XDG_DATA_HOME",
                dir.join("xdg-data").to_string_lossy().into_owned(),
            ),
            (AGY_ACP_FORCE_FILE_STORAGE, "1".into()),
            (AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1".into()),
            ("DBUS_SESSION_BUS_ADDRESS", "disabled:".into()),
        ] {
            env.retain(|(name, _)| name != key);
            env.push((key.into(), value));
        }
    } else if default_keyring_unavailable() {
        // Avoid hourly keyring-vs-file flip-flops on Linux hosts where the OS keyring
        // has already timed out, without disabling standard D-Bus access for `~/.gemini`.
        // Set both legacy and v1.5.16+ env var names so every `agy` version agrees.
        for key in [AGY_ACP_FORCE_FILE_STORAGE, AGY_CLI_FORCE_FILE_TOKEN_STORAGE] {
            if !env.iter().any(|(name, _)| name == key) {
                env.push((key.into(), "1".into()));
            }
        }
    }
    (profile, env, isolated)
}

// Interactive agy has no --gemini-dir, and recent ACP versions also look
// under HOME during silent sign-in. Both clients must resolve the same CLI
// directory, without copying credentials or exposing the default profile.
#[cfg(target_os = "linux")]
fn prepare_cli_home(profile: &Path) -> Result<(), String> {
    let home = profile.join("cli-home");
    let root = home.join(".gemini");
    let target = profile.join("antigravity-cli");
    for path in [&home, &root, &target] {
        if path.is_symlink() {
            return Err("Antigravity profile directories cannot be symlinks.".into());
        }
        crate::provider_hub::process::prepare_account_dir(path)?;
    }
    let link = root.join("antigravity-cli");
    if let Err(error) = std::os::unix::fs::symlink(&target, &link) {
        if error.kind() != std::io::ErrorKind::AlreadyExists
            || !link.is_symlink()
            || !paths_match(&link, &target)
        {
            return Err(format!(
                "Cannot isolate the Antigravity CLI profile: {error}"
            ));
        }
    }
    Ok(())
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindow {
    group: String,
    window: String,
    remaining_fraction: f64,
    reset_time: Option<String>,
}

fn quota_windows(result: &Value) -> Vec<QuotaWindow> {
    let mut windows = Vec::new();
    if result["status"] != "SUCCESS" || result["command"]["name"] != "usage" {
        return windows;
    }
    for group in result["command"]["data"]["groups"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let Some(name) = non_empty_str(group.get("name")) else {
            continue;
        };
        for bucket in group["buckets"].as_array().into_iter().flatten() {
            let Some(window) = non_empty_str(bucket.get("window")) else {
                continue;
            };
            let Some(remaining) = bucket["remaining_fraction"].as_f64() else {
                continue;
            };
            if (0.0..=1.0).contains(&remaining) {
                windows.push(QuotaWindow {
                    group: name.clone(),
                    window,
                    remaining_fraction: remaining,
                    reset_time: non_empty_str(bucket.get("reset_time")),
                });
            }
        }
    }
    windows
}

// Run only while viewing limits. The usage subcommand has no --gemini-dir
// flag, so it must use the same isolated CLI home as interactive sign-in.
pub(crate) async fn account_quota(
    instance: &ProviderInstanceConfig,
    resolved_env: &[(String, String)],
) -> Result<Vec<QuotaWindow>, String> {
    AntigravityDriver.prepare_runtime(instance, resolved_env)?;
    let executable =
        resolve_binary(Some("agy"), &instance.binary_path).ok_or("Antigravity CLI not found.")?;
    let (profile, env, _) = antigravity_profile_env(instance, resolved_env);
    let state = profile_state(profile.as_deref());
    let _guard = state
        .request_lock
        .try_lock()
        .map_err(|_| "Account check in progress.")?;
    if state
        .inner
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .active_turns
        > 0
    {
        return Err("Refresh after the current turn finishes.".into());
    }
    let mut cmd = Command::new(executable);
    for key in AUTH_ENV {
        cmd.env_remove(key);
    }
    cmd.args(["usage", "--json"])
        .envs(env)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    let unavailable = "Antigravity did not report a quota.";
    let data = tokio::time::timeout(Duration::from_secs(10), cmd.output())
        .await
        .map_err(|_| "Quota check timed out.")?
        .map_err(|_| unavailable)?;
    if !data.status.success() {
        return Err(unavailable.into());
    }
    let result = serde_json::from_slice(&data.stdout).map_err(|_| unavailable)?;
    Ok(quota_windows(&result))
}

/// Parse ACP `session/new` response into live models (with thinking levels) and modes.
/// Whether a session option takes this value. Values can be listed in groups, and an
/// option without a list takes any.
fn offers_value(option: &Value, value: &str) -> bool {
    let Some(entries) = option["options"].as_array().filter(|entries| !entries.is_empty()) else {
        return true;
    };
    entries.iter().any(|entry| {
        entry["value"] == value
            || entry["options"].as_array().into_iter().flatten().any(|inner| inner["value"] == value)
    })
}

/// What agents call the option that sets how hard the model thinks.
const EFFORT_OPTIONS: [&str; 3] = ["thought_level", "effortLevel", "effort"];

pub fn parse_acp_session_setup(result: &Value) -> (Vec<ProviderModelInfo>, Vec<String>) {
    let mut supported_efforts = Vec::new();
    let mut default_effort = None;
    let mut modes = Vec::new();

    if let Some(options) = result.get("configOptions").and_then(Value::as_array) {
        for opt in options {
            let id = opt.get("id").and_then(Value::as_str).unwrap_or("");
            let cat = opt.get("category").and_then(Value::as_str).unwrap_or("");
            if cat == "thought_level" || EFFORT_OPTIONS.contains(&id) {
                default_effort = non_empty_str(opt.get("currentValue"));
                if let Some(entries) = opt.get("options").and_then(Value::as_array) {
                    for entry in entries {
                        if let Some(val) = non_empty_str(entry.get("value")) {
                            supported_efforts.push(val);
                        }
                    }
                }
            } else if id == "mode" || cat == "mode" {
                if let Some(entries) = opt.get("options").and_then(Value::as_array) {
                    for entry in entries {
                        if let Some(val) = non_empty_str(entry.get("value")) {
                            modes.push(val);
                        }
                    }
                }
            }
        }
    }

    if modes.is_empty() {
        if let Some(avail) = result
            .pointer("/modes/availableModes")
            .and_then(Value::as_array)
        {
            for m in avail {
                if let Some(id) = non_empty_str(m.get("id")) {
                    modes.push(id);
                }
            }
        }
    }

    // An explicit config list is authoritative, including an empty list.
    // Older agents only provide models.availableModels. Both forms are scoped
    // to this exact session, unlike a separate `agy models` invocation.
    let option = result["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|opt| opt["id"] == "model" || opt["category"] == "model");
    let (entries, current) = if let Some(opt) = option {
        (&opt["options"], non_empty_str(opt.get("currentValue")))
    } else {
        (
            &result["models"]["availableModels"],
            non_empty_str(result.pointer("/models/currentModelId")),
        )
    };
    let mut models = Vec::new();
    let mut seen = HashSet::new();
    let visible = |entry: &Value| {
        entry["hidden"] != true && entry["disabled"] != true && entry["_meta"]["hidden"] != true
    };
    for group in entries
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| visible(entry))
    {
        // ACP select options may be grouped by provider.
        let choices = group["options"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_else(|| std::slice::from_ref(group));
        for entry in choices.iter().filter(|entry| visible(entry)) {
            let id = if option.is_some() {
                non_empty_str(entry.get("value"))
            } else {
                non_empty_str(entry.get("modelId")).or_else(|| non_empty_str(entry.get("id")))
            };
            let Some(id) = id.filter(|id| seen.insert(id.clone())) else {
                continue;
            };
            models.push(ProviderModelInfo {
                name: non_empty_str(entry.get("name")).unwrap_or_else(|| id.clone()),
                description: non_empty_str(entry.get("description")).unwrap_or_default(),
                is_default: current.as_deref() == Some(&id),
                id,
                is_custom: false,
                hidden: false,
                supported_efforts: supported_efforts.clone(),
                default_effort: default_effort.clone(),
            });
        }
    }
    (models, modes)
}

fn account_error(message: String) -> String {
    let lower = message.to_ascii_lowercase();
    if lower.contains("validation_required") || lower.contains("verify your account to continue") {
        return format!(
            "Google requires an extra verification step for this Antigravity account. Complete the Google verification prompt for this account, then retry.\n{message}"
        );
    }
    message
}

// The CLI can return a normal session and catalog while the Google service
// rejects access. Inspect only the current probe's private, short-lived log.
fn verification_challenge(log: &str) -> Option<AccountVerification> {
    if !log.contains("VALIDATION_REQUIRED") && !log.contains("Verify your account to continue") {
        return None;
    }
    let url = log.lines().find_map(|line| {
        let value = line
            .trim()
            .strip_prefix("\"validation_url\"")?
            .trim_start()
            .strip_prefix(':')?
            .trim()
            .trim_end_matches(',');
        let raw: String = serde_json::from_str(value).ok()?;
        let url = reqwest::Url::parse(&raw).ok()?;
        (url.origin().ascii_serialization() == "https://accounts.google.com"
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/v3/signin/continue")
            .then(|| url.to_string())
    });
    Some(AccountVerification { url })
}

fn read_probe_log(path: &Path) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len > MAX_PROBE_LOG_BYTES {
        file.seek(SeekFrom::End(-(MAX_PROBE_LOG_BYTES as i64)))
            .ok()?;
    }
    let mut bytes = Vec::new();
    file.take(MAX_PROBE_LOG_BYTES)
        .read_to_end(&mut bytes)
        .ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

#[derive(Debug, PartialEq, Eq)]
enum AuthFailureKind {
    Permanent,
    Transient(&'static str),
}

fn has_permanent_auth_marker(lower: &str) -> bool {
    [
        "invalid_grant",
        "token has been expired or revoked",
        "token has been revoked",
        "token revoked",
        "unauthorized_client",
        "invalid_client",
        "account has been deleted",
        "access_denied",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
}

fn has_network_transport_marker(lower: &str) -> bool {
    [
        "context canceled",
        "context deadline exceeded",
        "dial tcp",
        "server misbehaving",
        "no such host",
        "temporary failure in name resolution",
        "i/o timeout",
        "tls handshake",
        "connection reset",
        "connection refused",
        "broken pipe",
        "unexpected eof",
        "eof",
        "network is unreachable",
        "network unreachable",
        "proxyconnect",
        "bad gateway",
        "service unavailable",
        "gateway timeout",
        "too many requests",
        "status 429",
        "status 500",
        "status 502",
        "status 503",
        "status 504",
        "http 429",
        "http 500",
        "http 502",
        "http 503",
        "http 504",
        "http2",
        "goaway",
        "stream error",
        "resource_exhausted",
        "deadline_exceeded",
        "unavailable",
        "timed out",
        "timeout",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
}

fn has_storage_contention_marker(lower: &str) -> bool {
    let direct = [
        "keyring timeout",
        "keyring unavailable",
        "keyring error",
        "failed to access keyring",
        "keyring is locked",
        "collection is locked",
        "secret service error",
        "secret service unavailable",
        "secret service timeout",
        "resource temporarily unavailable",
        "lock timeout",
        "timed out waiting for lock",
        "database is locked",
        "could not acquire lock",
        "failed to acquire lock",
    ]
    .iter()
    .any(|marker| lower.contains(marker));
    if direct {
        return true;
    }
    let failed = lower.contains("error")
        || lower.contains("timeout")
        || lower.contains("timed out")
        || lower.contains("failed")
        || lower.contains("locked")
        || lower.contains("closed")
        || lower.contains("disconnected")
        || lower.contains("unavailable");
    failed
        && (lower.contains("org.freedesktop.secrets")
            || lower.contains("dbus")
            || lower.contains("secret service")
            || lower.contains("keyring"))
}

/// Distinguish transient OAuth refresh, network, HTTP, keyring, or file-lock failures
/// from genuine revoked credentials so LM Code does not mark a signed-in account signed out.
fn classify_auth_failure(err: &str, probe_log: &str, stderr: &str) -> AuthFailureKind {
    let err_lower = err.to_ascii_lowercase();
    let log_lower = probe_log.to_ascii_lowercase();
    let stderr_lower = stderr.to_ascii_lowercase();
    if has_permanent_auth_marker(&err_lower)
        || has_permanent_auth_marker(&log_lower)
        || has_permanent_auth_marker(&stderr_lower)
    {
        return AuthFailureKind::Permanent;
    }
    for text in [&log_lower, &stderr_lower, &err_lower] {
        if text.contains("token refresh failed due to network error")
            || text.contains("token validation failed due to network error")
            || ((text.contains("token refresh failed")
                || text.contains("token validation failed")
                || text.contains("failed to refresh")
                || text.contains("could not refresh")
                || text.contains("failed to validate"))
                && has_network_transport_marker(text))
        {
            return AuthFailureKind::Transient(
                "Antigravity could not refresh your Google session over the network. Retry when your connection stabilizes.",
            );
        }
        if has_storage_contention_marker(text) {
            return AuthFailureKind::Transient(
                "Antigravity credential storage is temporarily unavailable or busy. Retry in a moment.",
            );
        }
    }
    if has_network_transport_marker(&err_lower) {
        return AuthFailureKind::Transient(
            "Antigravity could not refresh your Google session over the network. Retry when your connection stabilizes.",
        );
    }
    AuthFailureKind::Permanent
}

/// Detect when `agy` failed an OAuth token refresh due to a transient network/cancellation
/// error rather than a revoked or missing login, so LM Code does not mark the account signed out.
#[cfg(test)]
fn is_transient_refresh_log(log: &str) -> bool {
    matches!(
        classify_auth_failure("Authentication required", log, ""),
        AuthFailureKind::Transient(_)
    )
}

/// Probe and sign-out share exactly the same profile and ACP initialization.
async fn account_request(
    executable: &Path,
    profile_dir: Option<&Path>,
    env: &[(String, String)],
    cwd: Option<&Path>,
) -> Result<(Option<String>, Value, Option<AccountVerification>), String> {
    let mut cmd = Command::new(executable);
    cmd.args(["acp", "--stdio"]);
    if let Some(dir) = profile_dir {
        cmd.arg("--gemini-dir").arg(dir);
    }
    for key in AUTH_ENV {
        cmd.env_remove(key);
    }
    cmd.envs(env.iter().map(|(k, v)| (k, v)));
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    let log_dir = cwd
        .map(|_| tempfile::tempdir())
        .transpose()
        .map_err(|_| "Could not create a private Antigravity check directory.".to_string())?;
    let log = log_dir.as_ref().map(|dir| dir.path().join("probe.log"));
    if let Some(path) = &log {
        cmd.arg("--log-file").arg(path);
    }
    let mut rpc = Rpc::spawn_with_stderr(cmd, "Antigravity")?;
    let run = async {
        let init = rpc.call("initialize", json!({
            "protocolVersion": 1,
            "clientInfo": {"name":"lm-code", "title":"LM Code", "version":env!("CARGO_PKG_VERSION")},
            "clientCapabilities": {}
        })).await?;
        let version = non_empty_str(init.pointer("/agentInfo/version"));
        let result = if let Some(dir) = cwd {
            let session = rpc
                .call("session/new", json!({"cwd":dir, "mcpServers":[]}))
                .await?;
            let id = session["sessionId"]
                .as_str()
                .ok_or("No Antigravity session returned.")?;
            if init
                .pointer("/agentCapabilities/sessionCapabilities/close")
                .is_some()
            {
                let _ = tokio::time::timeout(
                    ANTIGRAVITY_SESSION_CLOSE_TIMEOUT,
                    rpc.call("session/close", json!({"sessionId":id})),
                )
                .await;
            }
            session
        } else {
            rpc.call("logout", json!({})).await?
        };
        Ok::<_, String>((version, result))
    };
    let result = tokio::time::timeout(ANTIGRAVITY_PROBE_TIMEOUT, run).await;
    rpc.stop().await;
    let stderr = rpc.take_stderr().await;
    let probe_log = log.as_deref().and_then(read_probe_log);
    let (version, session) = match result {
        Err(_) => return Err("Antigravity account request timed out.".to_string()),
        Ok(Err(err)) => {
            if err.to_ascii_lowercase().contains("authentication required") {
                if let AuthFailureKind::Transient(message) =
                    classify_auth_failure(&err, probe_log.as_deref().unwrap_or(""), &stderr)
                {
                    return Err(message.to_string());
                }
            }
            return Err(account_error(err));
        }
        Ok(Ok(pair)) => pair,
    };
    let verification = probe_log
        .as_deref()
        .and_then(verification_challenge)
        .or_else(|| verification_challenge(&stderr));
    Ok((version, session, verification))
}

pub(crate) fn acp_mode(mode: &str) -> &str {
    match mode {
        "plan" | "read-only" => "plan",
        "auto-edit" | "accept-edits" | "acceptEdits" => "accept-edits",
        "default" | "request-review" | "ask" | "" => "default",
        "auto" | "turbo" | "full-auto" | "bypassPermissions" | "bypass-permissions" | "dontAsk" => {
            "auto"
        }
        other => other,
    }
}

// session/update.used is context occupancy. Only the prompt response
// contains the counters for the whole turn, including its tool calls.
fn prompt_usage(result: &Value) -> Option<crate::inference::InferenceUsage> {
    let usage = result.get("usage")?;
    crate::inference::InferenceUsage::from_token_parts(
        usage["inputTokens"].as_u64(),
        usage["outputTokens"].as_u64(),
        usage["cachedReadTokens"].as_u64(),
        usage["cachedWriteTokens"].as_u64(),
        usage["thoughtTokens"].as_u64(),
        usage["totalTokens"].as_u64(),
    )
}

/// What an open session depends on. An agent started ahead of its message only
/// serves the turn that would have started exactly the same one.
#[derive(Clone, PartialEq, Eq)]
pub(super) struct SessionKey {
    driver: ProviderDriverKind,
    sign_in: String,
    invocation: CliInvocation,
    resume: Option<String>,
    /// Changes with every sign-in and sign-out of the profile.
    generation: u64,
    /// Whether the agent gets LM Code's tools.
    tools: bool,
}

impl SessionKey {
    pub fn new(
        instance: &ProviderInstanceConfig,
        invocation: &CliInvocation,
        resume: Option<&str>,
        tools: bool,
    ) -> Self {
        let mut key = Self {
            driver: instance.driver,
            sign_in: instance.sign_in.clone(),
            invocation: invocation.clone(),
            resume: resume.map(str::to_owned),
            generation: 0,
            tools,
        };
        let state = profile_state(key.profile_dir().as_deref());
        key.generation = state
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .generation;
        key
    }

    /// Only Antigravity has profiles. Other agents share one state per program.
    fn profile_dir(&self) -> Option<PathBuf> {
        if self.driver == ProviderDriverKind::Antigravity {
            profile_dir_from_args(&self.invocation.args)
        } else {
            Some(self.invocation.executable.clone())
        }
    }
}

/// A started agent with an open session, ready for a prompt.
pub(super) struct OpenSession {
    pub rpc: Rpc,
    /// Its answers to `initialize` and to opening the session.
    info: Value,
    setup: Value,
    /// Made for this turn, so nobody misses it when no turn follows.
    created: bool,
    profile: Arc<ProfileState>,
    /// Keeps background checks away from this profile.
    guard: SessionGuard,
    /// LM Code's tools. They answer only while a turn uses this session.
    ticket: Option<Ticket>,
}

impl OpenSession {
    /// Close a session no message was sent to.
    pub async fn discard(mut self) {
        let id = self.setup["sessionId"].as_str().filter(|_| {
            self.created
                && self
                    .info
                    .pointer("/agentCapabilities/sessionCapabilities/close")
                    .is_some()
        });
        if let Some(id) = id {
            let _ = tokio::time::timeout(
                ANTIGRAVITY_SESSION_CLOSE_TIMEOUT,
                self.rpc.call("session/close", json!({"sessionId":id})),
            )
            .await;
        }
        self.rpc.stop().await;
    }

    /// The turn is over. The agent saves its session on the way out, which the
    /// next start of this profile waits for, but the reader does not.
    async fn finish(mut self) {
        let exit = Arc::clone(&self.profile.request_lock).try_lock_owned();
        match exit {
            Ok(exit) if crate::enterprise::current().is_none() => {
                tokio::spawn(async move {
                    self.rpc.stop().await;
                    drop(self.guard);
                    drop(exit);
                });
            }
            _ => self.rpc.stop().await,
        }
    }
}

/// Start the agent and open the session. This never involves a message.
pub(super) async fn open_session(
    key: &SessionKey,
    name: &str,
    mut cancel: Option<watch::Receiver<bool>>,
) -> Result<OpenSession, String> {
    let generic = key.driver != ProviderDriverKind::Antigravity;
    let cancelled = || Err("Generation cancelled.".to_string());
    let profile_dir = key.profile_dir();
    let guard = enter_session(profile_dir.as_deref());
    let profile = profile_state(profile_dir.as_deref());
    let startup = match cancel.as_mut() {
        Some(cancel) => tokio::select! {
            biased;
            _ = cancel.changed() => return cancelled(),
            guard = profile.request_lock.lock() => guard,
        },
        None => profile.request_lock.lock().await,
    };
    if cancel.as_ref().is_some_and(|cancel| *cancel.borrow()) {
        return cancelled();
    }
    let ticket = if key.tools {
        crate::provider_hub::agent_tools::issue().await
    } else {
        None
    };
    let mut rpc = Rpc::from_invocation(&key.invocation, name)?;
    rpc.cancelled_by(cancel);
    let servers: Vec<Value> = ticket.iter().map(Ticket::acp).collect();
    let opened: Result<(Value, Value), String> = async {
        let info = rpc.call_within("initialize", json!({
            "protocolVersion": 1,
            "clientInfo": {"name":"lm-code", "title":"LM Code", "version":env!("CARGO_PKG_VERSION")},
            "clientCapabilities": {"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}
        }), first_answer(&key.invocation)).await?;
        if generic && info["protocolVersion"] != 1 {
            return Err("Unsupported ACP protocol version.".into());
        }
        let mut params = json!({"cwd":key.invocation.cwd,"mcpServers":servers});
        let setup = if let Some(saved) = &key.resume {
            params["sessionId"] = json!(saved);
            let resume = if info
                .pointer("/agentCapabilities/sessionCapabilities/resume")
                .is_some()
            {
                "session/resume"
            } else if generic && info.pointer("/agentCapabilities/loadSession") != Some(&json!(true)) {
                return Err("This ACP agent cannot reopen saved sessions. Start a new chat.".into());
            } else {
                "session/load"
            };
            open(&mut rpc, resume, params, key.driver, &key.sign_in, &info).await.map_err(|err| {
                format!("{err} Start a new chat or clear this account’s saved session to start fresh.")
            })?
        } else {
            open(&mut rpc, "session/new", params, key.driver, &key.sign_in, &info).await?
        };
        Ok((info, setup))
    }
    .await;
    drop(startup);
    match opened {
        Ok((info, setup)) => Ok(OpenSession {
            rpc,
            info,
            setup,
            created: key.resume.is_none(),
            profile,
            guard,
            ticket,
        }),
        Err(error) => {
            rpc.stop().await;
            Err(error)
        }
    }
}

/// Start an ACP agent ahead of its message.
pub(in crate::provider_hub) fn prepare_acp_session(
    instance: &ProviderInstanceConfig,
    invocation: &CliInvocation,
    resume: Option<&str>,
    tools: bool,
) {
    super::prepared::prepare(
        SessionKey::new(instance, invocation, resume, tools),
        instance.effective_display_name().to_string(),
    );
}

/// The commands an ACP agent announces for this session.
pub(super) async fn acp_commands(
    instance: &ProviderInstanceConfig,
    invocation: &CliInvocation,
    resume: Option<&str>,
    tools: bool,
) -> Result<Vec<AgentCommand>, String> {
    super::prepared::commands(
        SessionKey::new(instance, invocation, resume, tools),
        instance.effective_display_name().to_string(),
    )
    .await
}

pub(super) async fn run_acp_turn(
    mut ctx: NativeTurnContext<'_>,
) -> Result<ProtocolTurnResult, String> {
    let prompt = input(&ctx)?;
    // Only Antigravity has its own modes and account errors.
    let generic = ctx.instance.driver != ProviderDriverKind::Antigravity;
    let kind = ctx.instance.driver;
    let label = match ctx.instance.driver {
        ProviderDriverKind::Acp => "The ACP agent",
        driver => driver.display_name(),
    };
    let caller = ctx.caller.take();
    let key = SessionKey::new(ctx.instance, ctx.invocation, ctx.resume_session_id, caller.is_some());
    let mut cancel = ctx.cancellation.clone();
    let ready = super::prepared::take(&key, &mut cancel).await;
    if *ctx.cancellation.borrow() {
        if let Some(session) = ready {
            tokio::spawn(session.discard());
        }
        return Err("Generation cancelled.".into());
    }
    let mut session = match ready {
        Some(session) => session,
        None => {
            open_session(&key, ctx.instance.effective_display_name(), Some(cancel)).await?
        }
    };
    session.rpc.cancelled_by(Some(ctx.cancellation.clone()));
    let _seat = session.ticket.as_ref().zip(caller).map(|(ticket, caller)| ticket.seat(caller));
    let OpenSession { rpc, setup, .. } = &mut session;
    let result = async {
        let id = non_empty_str(setup.get("sessionId"))
            .or_else(|| ctx.resume_session_id.map(str::to_owned))
            .ok_or_else(|| format!("{label} did not return a session ID."))?;
        let config = |setup: &Value, name: &str| {
            let effort = name == "thought_level";
            setup["configOptions"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|entry| {
                    entry["category"] == name
                        || entry["id"] == name
                        || effort && EFFORT_OPTIONS.iter().any(|id| entry["id"] == *id)
                })
                .cloned()
        };
        let (models, _) = parse_acp_session_setup(setup);
        // An agent without a list keeps the model of its own settings.
        let wanted = ctx.model.filter(|model| !(models.is_empty() && *model == super::acp::OWN_MODEL));
        if let Some(model) = wanted {
            require_model(model, &models, &ctx.instance.hidden_models)?;
        }
        if let Some((name, value, required)) = super::cli_agents::access_option(kind, ctx.approval_mode) {
            let offers = |value: &str| {
                let modes = setup.pointer("/modes/availableModes").and_then(Value::as_array);
                name == "mode" && modes.into_iter().flatten().any(|mode| mode["id"] == value)
            };
            if let Some(option) = config(setup, name) {
                if option["currentValue"] != value || kind == ProviderDriverKind::Fx {
                    rpc.call("session/set_config_option", json!({"sessionId":id,"configId":option["id"],"value":value})).await?;
                }
            } else if offers(value) {
                rpc.call("session/set_mode", json!({"sessionId":id,"modeId":value})).await?;
            } else if required {
                return Err(format!("This version of {label} cannot ask for approval. Update it, or choose Full access."));
            }
        }
        let mode = acp_mode(ctx.approval_mode);
        for (name, value) in [
            ("mode", (!generic).then_some(mode)),
            ("model", wanted),
            ("thought_level", ctx.effort),
        ] {
            let Some(value) = value else {
                continue;
            };
            if let Some(option) = config(setup, name) {
                // The level was picked for another model than this session's.
                if generic && name == "thought_level" && !offers_value(&option, value) {
                    continue;
                }
                if option["currentValue"] != value {
                    let changed = rpc.call(
                        "session/set_config_option",
                        json!({"sessionId":id,"configId":option["id"],"value":value}),
                    )
                    .await?;
                    // Another model may offer other levels.
                    if changed["configOptions"].is_array() {
                        setup["configOptions"] = changed["configOptions"].clone();
                    }
                }
            } else if name == "model" {
                if generic && setup.pointer("/models/currentModelId").and_then(Value::as_str) == Some(value) { continue; }
                rpc.call("session/set_model", json!({"sessionId":id,"modelId":value}))
                    .await?;
            } else if name == "mode" {
                if setup
                    .pointer("/modes/currentModeId")
                    .and_then(Value::as_str)
                    != Some(value)
                {
                    rpc.call("session/set_mode", json!({"sessionId":id,"modeId":value}))
                        .await?;
                }
            } else if !generic {
                rpc.call(
                    "session/set_config_option",
                    json!({"sessionId":id,"configId":name,"value":value}),
                )
                .await?;
            }
        }
        let mut turn = Turn::new(ctx, id.clone())?;
        let prompt_id = rpc
            .request("session/prompt", json!({"sessionId":id,"prompt":prompt}))
            .await?;
        turn.working();
        const RPC_IDLE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(600);
        loop {
            if turn.result.cancelled || *turn.ctx.cancellation.borrow() {
                turn.result.cancelled = true;
                let _ = rpc
                    .send(json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":id}}))
                    .await;
                break;
            }
            let idle_deadline = tokio::time::Instant::now() + RPC_IDLE_TIMEOUT;
            let flush = turn.flush_deadline();
            let msg = tokio::select! {
                biased;
                _=turn.ctx.cancellation.changed()=>{turn.result.cancelled=true;continue;},
                _=flush_due(flush)=>{turn.flush_deltas();continue;},
                _=tokio::time::sleep_until(idle_deadline)=>{
                    turn.result.error = Some(format!("{label} stopped responding for 10 minutes."));
                    break;
                },
                result=rpc.next()=>match result{
                    Ok(msg)=>msg,
                    Err(e)=>{turn.result.error=Some(e);break;}
                }
            };
            if msg.get("method").is_none() && msg["id"] == prompt_id {
                if let Some(usage) = prompt_usage(&msg["result"]) {
                    turn.result.usage.push(usage);
                }
                if msg.get("error").is_some() {
                    let message = non_empty_str(msg.pointer("/error/message"))
                        .unwrap_or_else(|| format!("{label} prompt failed."));
                    turn.result.error = Some(if generic { message } else { account_error(message) });
                } else {
                    match msg.pointer("/result/stopReason").and_then(Value::as_str) {
                        Some("end_turn") => {}
                        Some("cancelled") => turn.result.cancelled = true,
                        reason => {
                            turn.result.error = Some(format!(
                                "{label} stopped: {}",
                                reason.unwrap_or("missing stop reason")
                            ))
                        }
                    }
                }
                break;
            }
            let params = &msg["params"];
            if params["sessionId"].as_str().map_or(generic, |session| session != id)
            {
                if let Some(key) = msg.get("id") {
                    if let Err(e) = rpc.unsupported(key).await {
                        turn.result.error = Some(e);
                        break;
                    }
                }
                continue;
            }
            if let Some(key) = msg.get("id") {
                if msg["method"] != "session/request_permission" {
                    if let Err(e) = rpc.unsupported(key).await {
                        turn.result.error = Some(e);
                        break;
                    }
                    continue;
                }
                let tool = &params["toolCall"];
                let name = tool["title"].as_str().unwrap_or("ACP tool");
                let call = tool["toolCallId"].as_str().unwrap_or("approval");
                let option = |kind: &str| {
                    params["options"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .find(|o| o["kind"] == kind)
                        .and_then(|o| o["optionId"].as_str())
                };
                let allow_once = option("allow_once");
                // Full access is decided here. The agent still asks, so its own
                // deny rules and organization restrictions keep working.
                let approved = if super::cli_agents::answers_for_user(kind)
                    && allow_once.is_some()
                    && turn.ctx.approval_mode == "bypassPermissions"
                    && !*turn.ctx.cancellation.borrow()
                    // A rule of the person also counts in full access.
                    && !matches!(turn.ruled(call, name, tool), Some(crate::permission_rules::Decision::Ask | crate::permission_rules::Decision::Deny(_)))
                {
                    true
                } else if allow_once.is_some() {
                    match turn.approve(call, name, tool).await {
                        Ok(v) => v,
                        Err(e) => {
                            turn.result.error = Some(e);
                            break;
                        }
                    }
                } else {
                    false
                };
                let choice = if approved {
                    allow_once
                } else {
                    option("reject_once")
                };
                if allow_once.is_none() {
                    turn.deny(call, name, tool);
                }
                let outcome = match choice {
                    Some(option_id) => json!({"outcome":"selected","optionId":option_id}),
                    None => json!({"outcome":"cancelled"}),
                };
                if let Err(e) = rpc
                    .send(json!({"jsonrpc":"2.0","id":key,"result":{"outcome":outcome}}))
                    .await
                {
                    turn.result.error = Some(e);
                    break;
                }
            } else if msg["method"] == "session/update" {
                let update = &params["update"];
                match update["sessionUpdate"].as_str() {
                    Some("agent_message_chunk" | "agent_thought_chunk") => turn.delta(
                        update["content"]["text"].as_str().unwrap_or_default(),
                        update["sessionUpdate"] == "agent_thought_chunk",
                    ),
                    Some("tool_call" | "tool_call_update") => acp_tool(&mut turn, update),
                    _ => {}
                }
            }
        }
        Ok(turn.complete())
    }
    .await;
    session.finish().await;
    result
}

fn acp_tool(turn: &mut Turn<'_>, update: &Value) {
    let Some(id) = update["toolCallId"].as_str() else {
        return;
    };
    let name = update["title"]
        .as_str()
        .or_else(|| update["kind"].as_str())
        .unwrap_or("tool");
    let mut args = update["rawInput"]
        .as_object()
        .cloned()
        .map(Value::Object)
        .unwrap_or_else(|| json!({}));
    args["acpKind"] = update["kind"].clone();
    let command =
        non_empty_str(args.get("command")).or_else(|| non_empty_str(args.get("CommandLine")));
    if let Some(cmd) = &command {
        args["command"] = json!(cmd);
    }
    if args["query"].is_null() {
        args["query"] = args["Query"].clone();
    }
    if args["path"].is_null() {
        args["path"] = update["locations"][0]["path"].clone();
    }
    turn.start(id, name, command, args);
    let raw = &update["rawOutput"];
    let mut changes = Vec::new();
    let mut output = Vec::new();
    for part in update["content"].as_array().into_iter().flatten() {
        if let Some(text) = part["content"]["text"].as_str() {
            output.push(text);
        }
        if let (Some(path), Some(new)) = (part["path"].as_str(), part["newText"].as_str()) {
            let old = part["oldText"].as_str();
            changes.push(json!({"path":path,"kind":if old.is_some(){"update"}else{"add"},"diff":crate::workspace::unified_diff(path,old.unwrap_or_default(),new)}));
        }
    }
    if !changes.is_empty() {
        turn.changes(id, Value::Array(changes));
    }
    let result = output.join("\n");
    let text = raw["combinedOutput"]
        .as_str()
        .or_else(|| raw["stdout"].as_str())
        .or_else(|| raw.as_str())
        .unwrap_or(&result);
    turn.output(id, text, true);
    if let Some(status @ ("completed" | "failed" | "cancelled")) = update["status"].as_str() {
        let error = (status != "completed").then(|| {
            non_empty_str(raw.get("error"))
                .unwrap_or_else(|| super::native::failure_reason(text, status))
        });
        let exit = raw["exitCode"]
            .as_i64()
            .map(|n| n as i32)
            .or_else(|| (status == "failed").then_some(1));
        let mut result = json!({});
        for key in ["stderr", "sources"] {
            if !raw[key].is_null() {
                result[key] = raw[key].clone();
            }
        }
        turn.finish(id, exit, error, result);
    }
}

impl ProviderDriver for AntigravityDriver {
    fn kind(&self) -> ProviderDriverKind {
        ProviderDriverKind::Antigravity
    }

    fn descriptor(&self) -> DriverDescriptor {
        DriverDescriptor {
            kind: ProviderDriverKind::Antigravity,
            display_name: "Antigravity".into(),
            short_description: "Google Antigravity CLI over native ACP with multi-account profile support.".into(),
            protocol_label: "ACP".into(),
            default_binary: "agy".into(),
            default_home_dir: "~/.gemini".into(),
            supports_multiple_instances: true,
            supports_shadow_home: false,
            supports_in_app_auth: true,
            featured: true,
            safety_note: "Connects to the official `agy` CLI over ACP (`agy acp --stdio`) using your own Google/Antigravity sign-in. Never extracts or reuses private OAuth tokens. Never spoofs client IDs, user-agents or OAuth apps, and never reads tokens from other apps.".into(),
            runtime_fields: vec![
                DriverFieldDescriptor {
                    key: "binaryPath".into(),
                    label: "Binary path".into(),
                    description: "Path to the Antigravity (`agy`) binary used by this instance.".into(),
                    placeholder: "agy".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "homePath".into(),
                    label: "Profile directory (--gemini-dir)".into(),
                    description: "Account-specific Antigravity directory so multiple Google accounts stay separate.".into(),
                    placeholder: "~/.gemini".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "launchArgs".into(),
                    label: "Launch arguments".into(),
                    description: "Additional CLI arguments passed to `agy acp` on session start.".into(),
                    placeholder: "Optional".into(),
                    control: "args".into(),
                    options: Vec::new(),
                },
            ],
            env_fields: vec![DriverEnvFieldDescriptor {
                name: "GEMINI_API_KEY".into(),
                label: "Gemini API key".into(),
                description: "Optional. Overrides Google account sign-in when using API key billing.".into(),
                placeholder: "AIza...".into(),
                sensitive: true,
            }],
        }
    }

    fn prepare_runtime(
        &self,
        instance: &ProviderInstanceConfig,
        _resolved_env: &[(String, String)],
    ) -> Result<(), String> {
        let profile = resolved_profile_dir(instance);
        if let Some(dir) = profile
            .as_ref()
            .filter(|_| is_isolated_profile(profile.as_deref()))
        {
            // The stand-in agents of the tests keep nothing in a keyring.
            if !cfg!(any(target_os = "linux", test)) {
                return Err("Separate Antigravity sign-ins require Linux keyring isolation on this version.".into());
            }
            for path in [dir.clone(), dir.join("xdg-config"), dir.join("xdg-data")] {
                crate::provider_hub::process::prepare_account_dir(&path)?;
            }
            #[cfg(target_os = "linux")]
            prepare_cli_home(dir)?;
        } else if instance.id != self.kind().id() {
            return Err("Choose a private Antigravity directory for this account.".into());
        }
        if instance.launch_args.iter().any(|arg| {
            matches!(
                arg.split('=')
                    .next()
                    .unwrap_or_default()
                    .trim_start_matches('-'),
                "gemini-dir" | "gemini_dir" | "app-data-dir" | "app_data_dir" | "cli_dir_name"
            )
        }) {
            return Err(
                "Set the profile directory in account settings, not launch arguments.".into(),
            );
        }
        Ok(())
    }

    fn probe<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        resolved_env: &'a [(String, String)],
        probe_cwd: &'a Path,
    ) -> BoxFuture<'a, DriverProbeOutput> {
        Box::pin(async move {
            let mut out = DriverProbeOutput {
                supported_modes: vec!["default".into(), "auto".into(), "turbo".into()],
                ..Default::default()
            };
            if !instance.enabled {
                out.auth = ProviderAuthStatus {
                    status: "unknown".into(),
                    hint: "Disabled in Providers settings.".into(),
                    ..Default::default()
                };
                return out;
            }
            let (profile_dir, effective_env, _) = antigravity_profile_env(instance, resolved_env);
            let resolved = resolve_binary(Some("agy"), &instance.binary_path);
            out.installed = resolved.is_some();
            out.resolved_path = resolved.clone();

            let Some(bin) = resolved else {
                out.auth = ProviderAuthStatus {
                    status: "not_installed".into(),
                    hint: "Install Antigravity CLI (`agy`) or set Binary path.".into(),
                    ..Default::default()
                };
                return out;
            };

            if let Err(error) = self.prepare_runtime(instance, resolved_env) {
                out.auth.hint = error.clone();
                out.error = Some(error);
                return out;
            }
            let state = profile_state(profile_dir.as_deref());
            let fingerprint = probe_fingerprint(&bin, profile_dir.as_deref(), &effective_env);
            let mut generation = 0u64;
            let mut leader_guard = None;
            for _ in 0..3 {
                let maybe_wait = {
                    let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                    generation = inner.generation;
                    if inner.active_turns > 0 {
                        if let Some((cached_gen, cached_fp, cached)) = &inner.cached_probe {
                            if *cached_gen == generation
                                && *cached_fp == fingerprint
                                && cached.auth.is_authenticated()
                                && cached.verification.is_none()
                            {
                                return cached.clone();
                            }
                        }
                        return busy_probe_output(out);
                    }
                    if let Some((flight_gen, _, flight_fp, rx)) = &inner.in_flight {
                        if *flight_gen == generation && *flight_fp == fingerprint {
                            Some(rx.clone())
                        } else {
                            None
                        }
                    } else {
                        inner.next_probe_id += 1;
                        let probe_id = inner.next_probe_id;
                        let (tx, rx) = watch::channel(None);
                        inner.in_flight = Some((generation, probe_id, fingerprint.clone(), rx));
                        leader_guard = Some(InFlightProbeGuard {
                            state: Arc::clone(&state),
                            probe_id,
                            tx: Some(tx),
                        });
                        None
                    }
                };
                if let Some(mut rx) = maybe_wait {
                    if let Ok(guard) = rx.wait_for(|value| value.is_some()).await {
                        if let Some(shared) = guard.as_ref() {
                            return shared.clone();
                        }
                    }
                    continue;
                }
                break;
            }
            let Some(leader) = leader_guard else {
                return busy_probe_output(out);
            };
            let _request_guard = state.request_lock.lock().await;
            {
                let inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                if inner.active_turns > 0 {
                    let result = inner
                        .cached_probe
                        .as_ref()
                        .filter(|(cached_gen, cached_fp, cached)| {
                            *cached_gen == inner.generation
                                && *cached_fp == fingerprint
                                && cached.auth.is_authenticated()
                                && cached.verification.is_none()
                        })
                        .map(|(_, _, cached)| cached.clone())
                        .unwrap_or_else(|| busy_probe_output(out));
                    drop(inner);
                    leader.finish(result.clone());
                    return result;
                }
            }
            match account_request(
                &bin,
                profile_dir.as_deref(),
                &effective_env,
                Some(probe_cwd),
            )
            .await
            {
                Ok((version, session, verification)) => {
                    out.version = version;
                    let plan = non_empty_str(session.pointer("/_meta/antigravity/tier/name"))
                        .unwrap_or_else(|| "Google account".into());
                    out.auth = ProviderAuthStatus {
                        status: "authenticated".into(),
                        email: non_empty_str(session.pointer("/account/email"))
                            .or_else(|| non_empty_str(session.pointer("/_meta/antigravity/email"))),
                        plan_label: Some(plan.clone()),
                        method: Some("google".into()),
                        hint: plan,
                        ..Default::default()
                    };
                    if verification.is_some() {
                        out.verification = verification;
                        out.auth.hint = "Google verification required".into();
                        out.error = Some("This account is signed in. Complete Google verification before using models, then retry.".into());
                        let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                        if inner.generation == generation {
                            inner.cached_probe = None;
                        }
                        drop(inner);
                        leader.finish(out.clone());
                        return out;
                    }
                    let (models, _modes) = parse_acp_session_setup(&session);
                    out.models = models;
                }
                Err(error) if error.to_lowercase().contains("authentication required") => {
                    out.auth.status = "unauthenticated".into();
                    out.auth.hint = "Sign in with Google to connect Antigravity.".into();
                    let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                    if inner.generation == generation {
                        inner.cached_probe = None;
                    }
                }
                Err(error) => {
                    out.auth.hint = error.clone();
                    out.error = Some(error);
                    leader.finish(out.clone());
                    return out;
                }
            }

            if out.version.is_none() {
                match probe_cli_version(&bin, &effective_env, &[]).await {
                    Ok(v) => out.version = Some(v),
                    Err(err) => out.error = Some(err),
                }
            }

            if out.auth.is_authenticated() && out.verification.is_none() {
                let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                if inner.generation == generation {
                    inner.cached_probe = Some((generation, fingerprint, out.clone()));
                }
            }
            leader.finish(out.clone());
            out
        })
    }

    fn build_cli_invocation(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
        _prompt: &str,
        cwd: &Path,
        _resume_session_id: Option<&str>,
    ) -> Result<CliInvocation, String> {
        if !instance.enabled {
            return Err(format!(
                "{} provider is disabled in Providers settings.",
                instance.effective_display_name()
            ));
        }
        self.prepare_runtime(instance, resolved_env)?;
        let executable = resolve_binary(Some("agy"), &instance.binary_path).ok_or_else(|| {
            "Antigravity CLI (`agy`) was not found. Install it or set Binary path in Settings → Providers."
                .to_string()
        })?;
        let (profile, effective_env, _) = antigravity_profile_env(instance, resolved_env);

        let mut args = vec!["acp".into(), "--stdio".into()];
        if let Some(dir) = profile {
            args.push("--gemini-dir".into());
            args.push(dir.to_string_lossy().into_owned());
        }
        if matches!(
            instance.approval_mode.as_str(),
            "turbo" | "full-auto" | "bypassPermissions" | "bypass-permissions"
        ) {
            args.push("--dangerously-skip-permissions".into());
        }
        args.extend(instance.launch_args.iter().cloned());
        Ok(CliInvocation {
            interactive: false,
            temp_files: Vec::new(),
            executable,
            args,
            env_vars: effective_env,
            env_removals: AUTH_ENV.iter().map(|key| key.to_string()).collect(),
            stdin_prompt: None,
            cwd: cwd.to_path_buf(),
        })
    }

    fn run_native_turn<'a>(
        &'a self,
        ctx: NativeTurnContext<'a>,
    ) -> Option<BoxFuture<'a, Result<ProtocolTurnResult, String>>> {
        Some(Box::pin(run_acp_turn(ctx)))
    }

    fn list_commands<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        invocation: &'a CliInvocation,
        resume: Option<&'a str>,
        tools: bool,
    ) -> Option<BoxFuture<'a, Result<Vec<AgentCommand>, String>>> {
        Some(Box::pin(acp_commands(instance, invocation, resume, tools)))
    }

    fn build_login_command(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Result<DriverAuthCommand, String> {
        self.prepare_runtime(instance, resolved_env)?;
        let executable = resolve_binary(Some("agy"), &instance.binary_path)
            .ok_or_else(|| "Antigravity CLI (`agy`) was not found on PATH.".to_string())?;
        let (profile_dir, effective_env, _) = antigravity_profile_env(instance, resolved_env);
        invalidate_profile(profile_dir.as_deref());
        let mut args = vec!["acp".to_string()];
        if let Some(dir) = profile_dir.as_deref() {
            args.push("--gemini-dir".into());
            args.push(dir.to_string_lossy().into_owned());
        }
        args.push("--login".into());
        let display_command = format!("{} {}", executable.display(), args.join(" "));
        Ok(DriverAuthCommand {
            executable,
            args,
            env_vars: effective_env,
            env_removals: AUTH_ENV.iter().map(|k| k.to_string()).collect(),
            display_command,
            requires_tty: false,
            accepts_stdin: true,
            input_prompt: Some(
                "Paste the authorization code or callback URL from your browser".into(),
            ),
            suppress_auto_browser: true,
        })
    }

    fn run_logout<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        resolved_env: &'a [(String, String)],
    ) -> Option<BoxFuture<'a, Result<String, String>>> {
        Some(Box::pin(async move {
            self.prepare_runtime(instance, resolved_env)?;
            let executable = resolve_binary(Some("agy"), &instance.binary_path)
                .ok_or_else(|| "Antigravity CLI (`agy`) was not found on PATH.".to_string())?;
            let (profile_dir, effective_env, _) = antigravity_profile_env(instance, resolved_env);
            invalidate_profile(profile_dir.as_deref());
            let state = profile_state(profile_dir.as_deref());
            let _request_guard = state.request_lock.lock().await;
            account_request(&executable, profile_dir.as_deref(), &effective_env, None).await?;
            Ok("Signed out of Antigravity.".into())
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_usage_counts_cache_once_and_ignores_context_updates() {
        assert!(prompt_usage(&json!({"sessionUpdate":"usage_update","used":512})).is_none());
        assert!(prompt_usage(&json!({"stopReason":"end_turn"})).is_none());
        let mut response = json!({"usage":{
            "inputTokens":320,"cachedReadTokens":80,"cachedWriteTokens":10,
            "outputTokens":40,"thoughtTokens":15,"totalTokens":450
        }});
        let usage = prompt_usage(&response).unwrap();
        assert_eq!(usage.input_tokens, Some(410));
        assert_eq!(usage.cached_tokens, Some(80));
        assert_eq!(usage.cache_write_tokens, Some(10));
        assert_eq!(usage.output_tokens, Some(40));
        response["usage"]["inputTokens"] = json!(410);
        assert_eq!(prompt_usage(&response).unwrap(), usage);
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn account_quota_uses_the_selected_profile_and_only_valid_limits() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let bin = temp.path().join("agy");
        std::fs::write(&bin, r#"#!/bin/sh
[ "$*" = "usage --json" ] && [ "$HOME" = "$EXPECTED/cli-home" ] && [ "$DBUS_SESSION_BUS_ADDRESS" = "disabled:" ] || exit 1
echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"window":"weekly","remaining_fraction":0.78,"reset_time":"2026-12-22T00:00:00Z"},{"window":"5h","remaining_fraction":0},{"window":"other","remaining_fraction":1.1},{"window":"unknown"}]}]}}}'
"#).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.id = "antigravity-3".into();
        inst.home_path = temp.path().join("account").to_string_lossy().into_owned();
        inst.binary_path = bin.to_string_lossy().into_owned();
        let result = account_quota(&inst, &[("EXPECTED".into(), inst.home_path.clone())])
            .await
            .unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].group, "Gemini Models");
        assert_eq!(result[0].remaining_fraction, 0.78);
        assert_eq!(result[1].remaining_fraction, 0.0);
        assert_eq!(result[1].window, "5h");
        assert!(quota_windows(&json!({"status":"ERROR"})).is_empty());
    }

    #[test]
    fn verification_challenge_only_offers_google_continuation() {
        assert!(verification_challenge("ordinary session").is_none());
        let challenge = |host| {
            verification_challenge(&format!(
            "VALIDATION_REQUIRED\n  \"validation_url\": \"https://{host}/v3/signin/continue?x=1\","
        ))
            .unwrap()
            .url
        };
        assert!(challenge("accounts.google.com").is_some());
        assert!(challenge("accounts.google.com.example.org").is_none());
        assert!(challenge("accounts.google.com@other.example").is_none());
    }

    #[test]
    fn transient_network_refresh_log_is_not_treated_as_sign_out() {
        assert!(is_transient_refresh_log(
            r#"W1215 11:14:58 browser.go:403] token refresh failed due to network error: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: server misbehaving"#
        ));
        assert!(is_transient_refresh_log(
            r#"W1204 21:36:03 browser.go:258] token refresh failed: context canceled"#
        ));
        assert!(is_transient_refresh_log(
            r#"W1215 11:14:58 browser.go:403] token refresh failed: read tcp: connection reset by peer"#
        ));
        assert!(is_transient_refresh_log(
            r#"W1215 11:14:58 browser.go:403] token refresh failed: http 503 service unavailable"#
        ));
        assert!(is_transient_refresh_log(
            r#"W1215 11:14:58 keyring.go:88] org.freedesktop.secrets: keyring is locked"#
        ));
        assert!(!is_transient_refresh_log(
            r#"W1215 11:14:58 browser.go:403] token refresh failed: oauth2: "invalid_grant""#
        ));
        assert!(!is_transient_refresh_log(
            r#"W1215 11:14:58 browser.go:400] token refresh failed: i/o timeout
W1215 11:14:59 browser.go:403] token refresh failed: oauth2: "invalid_grant""#
        ));
        assert!(!is_transient_refresh_log("using system keyring"));
    }

    #[test]
    fn profile_dir_from_args_handles_split_and_equals_forms() {
        let split = vec![
            "acp".into(),
            "--stdio".into(),
            "--gemini-dir".into(),
            "/tmp/p1".into(),
        ];
        assert_eq!(
            profile_dir_from_args(&split),
            Some(PathBuf::from("/tmp/p1"))
        );
        let equals = vec!["acp".into(), "--gemini_dir=/tmp/p2".into()];
        assert_eq!(
            profile_dir_from_args(&equals),
            Some(PathBuf::from("/tmp/p2"))
        );
        assert_eq!(
            profile_dir_from_args(&["acp".into(), "--stdio".into()]),
            None
        );
    }

    #[test]
    fn verification_is_distinct_from_sign_in_failure() {
        for message in [
            "VALIDATION_REQUIRED",
            "403: Verify your account to continue.",
        ] {
            let error = account_error(message.into());
            assert!(error.contains("Google verification"));
            assert!(error.ends_with(message));
        }
        assert_eq!(
            account_error("Authentication required".into()),
            "Authentication required"
        );
    }

    #[test]
    fn session_catalog_excludes_hidden_and_unlisted_models() {
        let mut session = json!({
            "configOptions":[{"id":"model","currentValue":"private","options":[
                {"value":"private","hidden":true},
                {"group":"active","options":[{"value":"available"},{"value":"disabled","disabled":true}]}
            ]}],
            "models":{"availableModels":[{"modelId":"unlisted"},{"modelId":"hidden","hidden":true}]}
        });
        let (models, _) = parse_acp_session_setup(&session);
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "available");
        assert!(!models[0].is_default);
        assert!(require_model("unlisted", &models, &[]).is_err());
        session["configOptions"][0]["options"] = json!([]);
        assert!(parse_acp_session_setup(&session).0.is_empty());
        session["configOptions"] = json!([]);
        let (legacy, _) = parse_acp_session_setup(&session);
        assert_eq!(legacy.len(), 1);
        assert_eq!(legacy[0].id, "unlisted");
    }

    #[tokio::test]
    async fn missing_antigravity_binary_returns_zero_models() {
        let driver = AntigravityDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.binary_path = "/nonexistent/agy".into();
        let out = driver.probe(&inst, &[], Path::new(".")).await;
        assert!(!out.installed);
        assert!(out.models.is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn isolated_antigravity_login_uses_acp_login_and_isolates_keyring_env() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake_bin = temp.path().join("agy");
        std::fs::write(&fake_bin, "#!/bin/sh\nexit 0\n").unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let profile_dir = temp.path().join("account-2");
        let driver = AntigravityDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.id = "antigravity-2".into();
        inst.binary_path = fake_bin.to_string_lossy().into_owned();
        inst.home_path = profile_dir.to_string_lossy().into_owned();

        let cmd = driver.build_login_command(&inst, &[]).unwrap();
        assert!(paths_match(
            &profile_dir.join("cli-home/.gemini/antigravity-cli"),
            &profile_dir.join("antigravity-cli")
        ));
        assert!(cmd
            .env_vars
            .iter()
            .any(|(key, value)| key == "HOME" && Path::new(value) == profile_dir.join("cli-home")));
        assert_eq!(
            cmd.args,
            vec![
                "acp".to_string(),
                "--gemini-dir".to_string(),
                profile_dir.to_string_lossy().into_owned(),
                "--login".to_string(),
            ]
        );
        assert!(
            !cmd.requires_tty,
            "Antigravity login must run in-app so users can copy the link and paste the auth code"
        );
        assert!(cmd.accepts_stdin);
        assert!(cmd.suppress_auto_browser);
        assert!(cmd.input_prompt.is_some());
        assert!(
            cmd.env_vars
                .iter()
                .any(|(k, v)| k == "DBUS_SESSION_BUS_ADDRESS" && v == "disabled:"),
            "isolated Antigravity profile must disable shared D-Bus keyring access"
        );
        assert!(
            cmd.env_vars
                .iter()
                .any(|(k, v)| k == AGY_ACP_FORCE_FILE_STORAGE && v == "1"),
            "isolated Antigravity profile must set AGY_ACP_FORCE_FILE_STORAGE=1"
        );
        assert!(
            cmd.env_vars
                .iter()
                .any(|(k, v)| k == AGY_CLI_FORCE_FILE_TOKEN_STORAGE && v == "1"),
            "isolated Antigravity profile must set AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 for agy 1.5.16+"
        );
        assert!(
            cmd.env_vars.iter().any(|(k, v)| k == "XDG_CONFIG_HOME"
                && v.starts_with(&profile_dir.to_string_lossy().into_owned())),
            "isolated Antigravity profile must isolate XDG_CONFIG_HOME"
        );
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn antigravity_probe_extracts_tier_and_logout_invokes_acp_logout_rpc() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake_bin = temp.path().join("agy-mock");
        let logout_marker = temp.path().join("logged-out");
        std::fs::write(
            &fake_bin,
            format!(
                r#"#!/bin/sh
if [ "$1" = "acp" ] && [ "$2" = "--stdio" ]; then
  if [ "$DBUS_SESSION_BUS_ADDRESS" != "disabled:" ]; then
    echo '{{"jsonrpc":"2.0","id":1,"error":{{"code":-1,"message":"leaked dbus"}}}}'
    exit 1
  fi
  if [ "$5" = "--log-file" ] && [ "$CHECK_BLOCKED" = "1" ]; then
    echo 'VALIDATION_REQUIRED' > "$6"
  fi
  while IFS= read -r line; do
    case "$line" in
      *'"method":"initialize"'*)
        echo '{{"jsonrpc":"2.0","id":1,"result":{{"agentInfo":{{"version":"1.5.24"}}}}}}'
        ;;
      *'"method":"session/new"'*)
        echo '{{"jsonrpc":"2.0","id":2,"result":{{"sessionId":"s1","_meta":{{"antigravity":{{"tier":{{"name":"Google AI Pro · Trial"}}}}}},"configOptions":[{{"id":"model","currentValue":"gemini-4-neon","options":[{{"value":"gemini-4-neon","name":"Gemini 4 Neon"}}]}}],"models":{{"availableModels":[]}}}}}}'
        ;;
      *'"method":"logout"'*)
        touch "{}"
        echo '{{"jsonrpc":"2.0","id":2,"result":{{}}}}'
        exit 0
        ;;
    esac
  done
fi
"#,
                logout_marker.display()
            ),
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let profile_dir = temp.path().join("isolated-account");
        let driver = AntigravityDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.id = "antigravity-2".into();
        inst.binary_path = fake_bin.to_string_lossy().into_owned();
        inst.home_path = profile_dir.to_string_lossy().into_owned();

        let probed = driver.probe(&inst, &[], temp.path()).await;
        assert!(probed.installed);
        assert!(probed.auth.is_authenticated());
        assert_eq!(
            probed.auth.plan_label.as_deref(),
            Some("Google AI Pro · Trial")
        );
        assert_eq!(probed.models.len(), 1);
        assert_eq!(probed.models[0].id, "gemini-4-neon");
        assert_eq!(
            probed.supported_modes,
            vec![
                "default".to_string(),
                "auto".to_string(),
                "turbo".to_string()
            ]
        );

        let blocked = driver
            .probe(&inst, &[("CHECK_BLOCKED".into(), "1".into())], temp.path())
            .await;
        assert!(blocked.auth.is_authenticated());
        assert!(blocked.verification.is_some());
        assert!(blocked.models.is_empty());
        assert!(blocked.error.is_some());
        let restored = driver.probe(&inst, &[], temp.path()).await;
        assert!(restored.verification.is_none());
        assert_eq!(restored.models.len(), 1);

        let logout_msg = driver.run_logout(&inst, &[]).unwrap().await.unwrap();
        assert!(logout_msg.contains("Signed out"));
        assert!(
            logout_marker.exists(),
            "ACP logout RPC must have been called"
        );
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn antigravity_probe_does_not_mark_network_refresh_failure_as_unauthenticated() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake_bin = temp.path().join("agy-net-err");
        std::fs::write(
            &fake_bin,
            r#"#!/bin/sh
if [ "$1" = "acp" ] && [ "$2" = "--stdio" ]; then
  if [ "$5" = "--log-file" ]; then
    echo 'W1215 11:14:58 browser.go:403] token refresh failed due to network error: dial tcp: server misbehaving' > "$6"
  fi
  while IFS= read -r line; do
    case "$line" in
      *'"method":"initialize"'*)
        echo '{"jsonrpc":"2.0","id":1,"result":{"agentInfo":{"version":"1.5.31"}}}'
        ;;
      *'"method":"session/new"'*)
        echo '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Authentication required"}}'
        ;;
    esac
  done
fi
"#,
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let profile_dir = temp.path().join("isolated-net-err");
        let driver = AntigravityDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.id = "antigravity-3".into();
        inst.binary_path = fake_bin.to_string_lossy().into_owned();
        inst.home_path = profile_dir.to_string_lossy().into_owned();

        let probed = driver.probe(&inst, &[], temp.path()).await;
        assert_ne!(probed.auth.status, "unauthenticated");
        assert!(probed
            .error
            .as_deref()
            .is_some_and(|msg| msg.contains("over the network")));
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn antigravity_probe_classifies_stderr_and_tail_log_transient_failures() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake_bin = temp.path().join("agy-stderr-err");
        std::fs::write(
            &fake_bin,
            r#"#!/bin/sh
if [ "$1" = "acp" ] && [ "$2" = "--stdio" ]; then
  if [ "$STDERR_CASE" = "1" ]; then
    echo 'org.freedesktop.secrets: keyring is locked' >&2
  elif [ "$5" = "--log-file" ]; then
    dd if=/dev/zero bs=1024 count=540 2>/dev/null | tr '\0' 'a' > "$6"
    printf '\nW1215 11:14:58 browser.go:403] token refresh failed: connection reset by peer\n' >> "$6"
  fi
  while IFS= read -r line; do
    case "$line" in
      *'"method":"initialize"'*)
        echo '{"jsonrpc":"2.0","id":1,"result":{"agentInfo":{"version":"1.5.31"}}}'
        ;;
      *'"method":"session/new"'*)
        echo '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Authentication required"}}'
        ;;
    esac
  done
fi
"#,
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let profile_dir = temp.path().join("isolated-stderr");
        let driver = AntigravityDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.id = "antigravity-3".into();
        inst.binary_path = fake_bin.to_string_lossy().into_owned();
        inst.home_path = profile_dir.to_string_lossy().into_owned();

        let stderr_probed = driver
            .probe(&inst, &[("STDERR_CASE".into(), "1".into())], temp.path())
            .await;
        assert_ne!(stderr_probed.auth.status, "unauthenticated");
        assert!(stderr_probed
            .error
            .as_deref()
            .is_some_and(|msg| msg.contains("temporarily unavailable")));

        let tail_probed = driver.probe(&inst, &[], temp.path()).await;
        assert_ne!(tail_probed.auth.status, "unauthenticated");
        assert!(tail_probed
            .error
            .as_deref()
            .is_some_and(|msg| msg.contains("over the network")));
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn concurrent_probes_coalesce_and_active_session_skips_competing_probe() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake_bin = temp.path().join("agy-counted");
        let count_file = temp.path().join("spawn-count");
        std::fs::write(
            &fake_bin,
            format!(
                r#"#!/bin/sh
echo x >> "{}"
sleep 0.15
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      echo '{{"jsonrpc":"2.0","id":1,"result":{{"agentInfo":{{"version":"1.5.31"}}}}}}'
      ;;
    *'"method":"session/new"'*)
      echo '{{"jsonrpc":"2.0","id":2,"result":{{"sessionId":"s1","configOptions":[{{"id":"model","currentValue":"gemini-4-neon","options":[{{"value":"gemini-4-neon","name":"Gemini 4 Neon"}}]}}],"models":{{"availableModels":[]}}}}}}'
      ;;
  esac
done
"#,
                count_file.display()
            ),
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let profile_dir = temp.path().join("isolated-coalesce");
        let driver = AntigravityDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.id = "antigravity-3".into();
        inst.binary_path = fake_bin.to_string_lossy().into_owned();
        inst.home_path = profile_dir.to_string_lossy().into_owned();

        let spawns = || {
            std::fs::read_to_string(&count_file)
                .map(|s| s.lines().count())
                .unwrap_or(0)
        };

        let (a, b) = tokio::join!(
            driver.probe(&inst, &[], temp.path()),
            driver.probe(&inst, &[], temp.path())
        );
        assert!(a.auth.is_authenticated());
        assert!(b.auth.is_authenticated());
        assert_eq!(
            spawns(),
            1,
            "concurrent probes must coalesce onto one process"
        );

        let guard = enter_session(Some(&profile_dir));
        let cached = driver.probe(&inst, &[], temp.path()).await;
        assert!(cached.auth.is_authenticated());
        assert_eq!(cached.models.len(), 1);
        assert_eq!(spawns(), 1, "active session must skip competing probe");

        invalidate_profile(Some(&profile_dir));
        let busy = driver.probe(&inst, &[], temp.path()).await;
        assert_eq!(busy.auth.status, "unknown");
        assert!(busy
            .error
            .as_deref()
            .is_some_and(|msg| msg.contains("temporarily unavailable")));
        assert_eq!(
            spawns(),
            1,
            "invalidated active session must stay busy, not spawn"
        );

        drop(guard);
        let fresh = driver.probe(&inst, &[], temp.path()).await;
        assert!(fresh.auth.is_authenticated());
        assert_eq!(
            spawns(),
            2,
            "idle profile after session end probes normally"
        );
    }

    #[cfg(unix)]
    #[test]
    fn default_antigravity_login_uses_acp_login_without_disabling_keyring() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake_bin = temp.path().join("agy");
        std::fs::write(&fake_bin, "#!/bin/sh\nexit 0\n").unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let driver = AntigravityDriver;
        let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        inst.binary_path = fake_bin.to_string_lossy().into_owned();
        inst.home_path.clear();

        let cmd = driver.build_login_command(&inst, &[]).unwrap();
        assert_eq!(cmd.args, vec!["acp".to_string(), "--login".to_string()]);
        assert!(!cmd.requires_tty);
        assert!(
            !cmd.env_vars
                .iter()
                .any(|(k, _)| k == "DBUS_SESSION_BUS_ADDRESS"),
            "default ~/.gemini instance must keep standard keyring access"
        );
    }

    #[test]
    fn maps_antigravity_modes() {
        let setup = json!({
            "configOptions": [{
                "id": "mode",
                "currentValue": "default",
                "options": [
                    { "value": "default", "name": "Default" },
                    { "value": "accept-edits", "name": "Accept Edits" },
                    { "value": "auto", "name": "Auto" },
                    { "value": "plan", "name": "Plan" }
                ]
            }]
        });
        let (_models, modes) = parse_acp_session_setup(&setup);
        assert_eq!(modes, vec!["default", "accept-edits", "auto", "plan"]);
    }

    #[cfg(unix)]
    #[test]
    fn starts_antigravity_with_the_flags_of_its_mode() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake_bin = temp.path().join("agy");
        std::fs::write(&fake_bin, "#!/bin/sh\nexit 0\n").unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let driver = AntigravityDriver;
        for mode in ["default", "auto", "turbo", "full-auto"] {
            let mut inst =
                ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
            inst.binary_path = fake_bin.to_string_lossy().into_owned();
            inst.approval_mode = mode.into();
            let inv = driver
                .build_cli_invocation(&inst, &[], "secret prompt", temp.path(), None)
                .unwrap();
            assert_eq!(&inv.args[..2], ["acp", "--stdio"]);
            assert!(!inv.args.iter().any(|arg| arg.contains("secret prompt")));
            assert_eq!(
                inv.args
                    .iter()
                    .any(|arg| arg == "--dangerously-skip-permissions"),
                matches!(mode, "turbo" | "full-auto")
            );
            assert_eq!(
                acp_mode(mode),
                match mode {
                    "turbo" | "full-auto" => "auto",
                    _ => mode,
                }
            );
        }
    }
}
