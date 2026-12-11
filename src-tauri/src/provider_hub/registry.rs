//! Modular `ProviderDriver` trait and `DriverRegistry`.
//!
//! Each supported CLI/protocol provider (Codex, Claude, Grok, Antigravity,
//! OpenCode) implements `ProviderDriver` in its own dedicated module under
//! `provider_hub::drivers`. Adding a new provider requires only implementing
//! this trait and registering it in `drivers::registry()` — zero hardcoded
//! match trees across settings, auth, probing, or turn execution.

use crate::{
    agent_run::RunRecord,
    chat::ChatEvent,
    provider_hub::types::{
        CliInvocation, DriverDescriptor, ExternalEvent, ProviderAuthStatus, ProviderDriverKind,
        ProviderInstanceConfig, ProviderModelInfo,
    },
    AppState,
};
use std::{
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    time::Instant,
};
use tauri::ipc::Channel;

/// Result of probing a single provider instance's binary, auth, and live models.
#[derive(Clone, Debug, Default)]
pub struct DriverProbeOutput {
    pub installed: bool,
    pub resolved_path: Option<PathBuf>,
    pub version: Option<String>,
    pub auth: ProviderAuthStatus,
    pub models: Vec<ProviderModelInfo>,
    pub supported_modes: Vec<String>,
    pub error: Option<String>,
}

/// Command specification for launching an official CLI login or logout flow.
#[derive(Clone, Debug)]
pub struct DriverAuthCommand {
    pub executable: PathBuf,
    pub args: Vec<String>,
    pub env_vars: Vec<(String, String)>,
    pub env_removals: Vec<String>,
    pub display_command: String,
    pub requires_tty: bool,
    /// True when the CLI reads a pasted authorization code or callback URL from stdin.
    pub accepts_stdin: bool,
    /// Optional UI prompt label shown above the authorization code input box.
    pub input_prompt: Option<String>,
    /// True to prevent the CLI from silently auto-opening the default browser while
    /// LocalLM displays explicit "Copy sign-in link" and "Open browser" controls.
    pub suppress_auto_browser: bool,
}

/// Result of running a turn through a driver's native persistent protocol (e.g.
/// Codex App Server JSON-RPC or Antigravity ACP JSON-RPC).
#[derive(Clone, Debug)]
pub struct ProtocolTurnResult {
    pub answer: String,
    pub reasoning: String,
    pub session_id: Option<String>,
    pub cancelled: bool,
    pub error: Option<String>,
}

/// Context passed into `ProviderDriver::run_native_turn`.
pub struct NativeTurnContext<'a> {
    pub state: &'a AppState,
    pub instance: &'a ProviderInstanceConfig,
    pub resolved_env: &'a [(String, String)],
    pub executable: &'a Path,
    pub cwd: &'a Path,
    pub conversation_id: &'a str,
    pub prompt: &'a str,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    pub approval_mode: &'a str,
    pub resume_session_id: Option<&'a str>,
    pub run: &'a RunRecord,
    pub assistant_id: &'a str,
    pub channel: &'a Channel<ChatEvent>,
    pub cancellation: &'a mut tokio::sync::watch::Receiver<bool>,
    pub seq: &'a mut u32,
    pub started: Instant,
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Pluggable contract for every external CLI/protocol provider driver.
pub trait ProviderDriver: Send + Sync {
    /// Stable driver identifier.
    fn kind(&self) -> ProviderDriverKind;

    /// Declarative metadata and schema-driven UI fields for this driver.
    fn descriptor(&self) -> DriverDescriptor;

    /// Prepare any filesystem state required before spawning (e.g., Codex shadow home overlay).
    fn prepare_runtime(
        &self,
        _instance: &ProviderInstanceConfig,
        _resolved_env: &[(String, String)],
    ) -> Result<(), String> {
        Ok(())
    }

    /// Probe installed binary, live version, live authentication status, and live models.
    /// Must NEVER fabricate hardcoded model lists when unavailable or unauthenticated.
    fn probe<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        resolved_env: &'a [(String, String)],
        probe_cwd: &'a Path,
    ) -> BoxFuture<'a, DriverProbeOutput>;

    /// Build the official CLI invocation for a streaming headless turn (used as primary
    /// runner for stream-json drivers or fallback for native JSON-RPC drivers).
    fn build_cli_invocation(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
        prompt: &str,
        cwd: &Path,
        resume_session_id: Option<&str>,
    ) -> Result<CliInvocation, String>;

    /// Optional native protocol turn driver (e.g. Codex App Server, Antigravity ACP).
    /// Returning `None` skips straight to `build_cli_invocation`. Returning
    /// `Some(Err("UNSUPPORTED_PROTOCOL"))` falls back cleanly to `build_cli_invocation`.
    fn run_native_turn<'a>(
        &'a self,
        _ctx: NativeTurnContext<'a>,
    ) -> Option<BoxFuture<'a, Result<ProtocolTurnResult, String>>> {
        None
    }

    /// Parse one stdout JSONL line emitted by this driver's CLI fallback invocation.
    fn parse_stream_line(&self, line: &str) -> Vec<ExternalEvent>;

    /// Build the official CLI command for interactive / in-app login.
    fn build_login_command(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Result<DriverAuthCommand, String>;

    /// Build an optional official CLI command for logging out of this instance.
    fn build_logout_command(
        &self,
        _instance: &ProviderInstanceConfig,
        _resolved_env: &[(String, String)],
    ) -> Option<Result<DriverAuthCommand, String>> {
        None
    }

    /// Optional protocol-native logout handler (e.g. ACP `logout` RPC for Antigravity).
    fn run_logout<'a>(
        &'a self,
        _instance: &'a ProviderInstanceConfig,
        _resolved_env: &'a [(String, String)],
    ) -> Option<BoxFuture<'a, Result<String, String>>> {
        None
    }
}

/// Immutable registry of all built-in provider drivers.
pub struct DriverRegistry {
    drivers: Vec<Box<dyn ProviderDriver>>,
}

impl DriverRegistry {
    pub fn new(drivers: Vec<Box<dyn ProviderDriver>>) -> Self {
        Self { drivers }
    }

    pub fn get(&self, kind: ProviderDriverKind) -> Option<&dyn ProviderDriver> {
        self.drivers
            .iter()
            .find(|d| d.kind() == kind)
            .map(Box::as_ref)
    }

    pub fn descriptors(&self) -> Vec<DriverDescriptor> {
        self.drivers.iter().map(|d| d.descriptor()).collect()
    }

    pub fn all(&self) -> impl Iterator<Item = &dyn ProviderDriver> {
        self.drivers.iter().map(Box::as_ref)
    }
}
