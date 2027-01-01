//! Shared types, schema descriptors, and validation for LM Code's modular Provider Hub.
//!
//! Designed after T3 Code's multi-instance provider architecture:
//! - Drivers are self-describing (`DriverDescriptor`) so the UI renders runtime
//!   fields, environment hints, and model capabilities dynamically.
//! - Users can create multiple instances of any multi-instance driver (e.g.,
//!   separate Codex accounts via shadow homes or multiple Antigravity profiles).
//! - Zero hardcoded model catalogs live in types or drivers.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

pub const CONFIG_KEY_V2: &str = "provider_hub.config.v2";
pub const LEGACY_HARNESS_CONFIG_KEY: &str = "external_harnesses.config";

pub const MAX_INSTANCES: usize = 32;
pub const MAX_LAUNCH_ARGS: usize = 32;
pub const MAX_ENV_VARS: usize = 64;
pub const MAX_ARG_LEN: usize = 512;
pub const MAX_CUSTOM_MODELS: usize = 64;
pub const MAX_HIDDEN_MODELS: usize = 128;
pub const MAX_FAVORITES: usize = 64;

/// Built-in provider driver identifiers.
///
/// `Native` represents LM Code's built-in llama.cpp + direct HTTP provider runtime.
/// All other variants correspond to pluggable CLI/protocol driver modules under
/// `provider_hub::drivers`.
#[derive(
    Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Hash, PartialOrd, Ord, Default,
)]
pub enum ProviderDriverKind {
    #[default]
    #[serde(rename = "lmcode")]
    Native,
    #[serde(rename = "codex")]
    Codex,
    #[serde(rename = "claude-code", alias = "claude", alias = "claudeAgent")]
    Claude,
    #[serde(rename = "grok", alias = "grok-build")]
    Grok,
    #[serde(rename = "antigravity", alias = "gemini-cli", alias = "agy")]
    Antigravity,
    #[serde(rename = "opencode")]
    OpenCode,
    #[serde(rename = "copilot")]
    Copilot,
    #[serde(rename = "cursor")]
    Cursor,
    #[serde(rename = "kiro")]
    Kiro,
    #[serde(rename = "fx")]
    Fx,
    #[serde(rename = "muse")]
    Muse,
    #[serde(rename = "pi")]
    Pi,
    #[serde(rename = "acp")]
    Acp,
}

impl ProviderDriverKind {
    pub const ALL_EXTERNAL: [ProviderDriverKind; 12] = [
        ProviderDriverKind::Codex,
        ProviderDriverKind::Claude,
        ProviderDriverKind::Grok,
        ProviderDriverKind::Antigravity,
        ProviderDriverKind::OpenCode,
        ProviderDriverKind::Copilot,
        ProviderDriverKind::Cursor,
        ProviderDriverKind::Kiro,
        ProviderDriverKind::Fx,
        ProviderDriverKind::Muse,
        ProviderDriverKind::Pi,
        ProviderDriverKind::Acp,
    ];

    pub const DEFAULT_SEED_DRIVERS: [Self; 2] = [Self::Codex, Self::Antigravity];

    pub fn id(self) -> &'static str {
        match self {
            ProviderDriverKind::Native => "lmcode",
            ProviderDriverKind::Codex => "codex",
            ProviderDriverKind::Claude => "claude-code",
            ProviderDriverKind::Grok => "grok",
            ProviderDriverKind::Antigravity => "antigravity",
            ProviderDriverKind::OpenCode => "opencode",
            ProviderDriverKind::Copilot => "copilot",
            ProviderDriverKind::Cursor => "cursor",
            ProviderDriverKind::Kiro => "kiro",
            ProviderDriverKind::Fx => "fx",
            ProviderDriverKind::Muse => "muse",
            ProviderDriverKind::Pi => "pi",
            ProviderDriverKind::Acp => "acp",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            ProviderDriverKind::Native => "LM Code",
            ProviderDriverKind::Codex => "ChatGPT",
            ProviderDriverKind::Claude => "Claude",
            ProviderDriverKind::Grok => "Grok",
            ProviderDriverKind::Antigravity => "Antigravity",
            ProviderDriverKind::OpenCode => "OpenCode",
            ProviderDriverKind::Copilot => "GitHub Copilot",
            ProviderDriverKind::Cursor => "Cursor",
            ProviderDriverKind::Kiro => "Kiro",
            ProviderDriverKind::Fx => "fx",
            ProviderDriverKind::Muse => "Muse Code",
            ProviderDriverKind::Pi => "Pi",
            ProviderDriverKind::Acp => "Custom ACP",
        }
    }

    pub fn protocol_label(self) -> &'static str {
        match self {
            ProviderDriverKind::Native => "Built-in",
            ProviderDriverKind::Codex => "App Server",
            ProviderDriverKind::Claude => "Stream JSON",
            ProviderDriverKind::Grok => "Stream JSON",
            ProviderDriverKind::Antigravity => "ACP",
            ProviderDriverKind::OpenCode => "CLI JSON",
            ProviderDriverKind::Copilot => "ACP",
            ProviderDriverKind::Cursor => "ACP",
            ProviderDriverKind::Kiro => "ACP",
            ProviderDriverKind::Fx => "ACP",
            ProviderDriverKind::Muse => "ACP",
            ProviderDriverKind::Pi => "ACP",
            ProviderDriverKind::Acp => "ACP",
        }
    }

    pub fn default_binary(self) -> Option<&'static str> {
        match self {
            ProviderDriverKind::Native => None,
            ProviderDriverKind::Codex => Some("codex"),
            ProviderDriverKind::Claude => Some("claude"),
            ProviderDriverKind::Grok => Some("grok"),
            ProviderDriverKind::Antigravity => Some("agy"),
            ProviderDriverKind::OpenCode => Some("opencode"),
            ProviderDriverKind::Copilot => Some("copilot"),
            ProviderDriverKind::Cursor => Some("cursor-agent"),
            ProviderDriverKind::Kiro => Some("kiro-cli"),
            ProviderDriverKind::Fx => Some("fx"),
            ProviderDriverKind::Muse => Some("muse"),
            ProviderDriverKind::Pi => Some("pi"),
            ProviderDriverKind::Acp => None,
        }
    }

    pub fn from_id(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "lmcode" | "native" | "local" => Some(ProviderDriverKind::Native),
            "codex" | "chatgpt" | "openai-codex" => Some(ProviderDriverKind::Codex),
            "claude-code" | "claude" | "claudecode" | "claudeagent" => {
                Some(ProviderDriverKind::Claude)
            }
            "grok" | "grok-build" | "xai" => Some(ProviderDriverKind::Grok),
            "antigravity" | "anti-gravity" | "agy" | "gemini" | "gemini-cli" | "google-gemini" => {
                Some(ProviderDriverKind::Antigravity)
            }
            "acp" => Some(ProviderDriverKind::Acp),
            "cursor" | "cursor-agent" => Some(ProviderDriverKind::Cursor),
            "kiro" | "kiro-cli" => Some(ProviderDriverKind::Kiro),
            "fx" => Some(ProviderDriverKind::Fx),
            "muse" | "muse-code" => Some(ProviderDriverKind::Muse),
            "pi" => Some(ProviderDriverKind::Pi),
            "copilot" | "github-copilot" => Some(ProviderDriverKind::Copilot),
            "opencode" | "open-code" => Some(ProviderDriverKind::OpenCode),
            _ => None,
        }
    }

    /// Whether a second account can have a sign-in of its own. The others keep
    /// one per computer, so only an API key tells two accounts apart.
    pub fn separate_sign_ins(self) -> bool {
        use ProviderDriverKind::*;
        !matches!(self, Cursor | Kiro | Muse | Acp)
    }

    /// Agents that talk the Agent Client Protocol through the shared turn.
    pub fn speaks_acp(self) -> bool {
        use ProviderDriverKind::*;
        matches!(self, Antigravity | Copilot | Cursor | Kiro | Fx | Muse | Pi | Acp)
    }

    pub fn is_external(self) -> bool {
        !matches!(self, ProviderDriverKind::Native)
    }

    /// Canonical full-access approval mode for each provider driver.
    pub fn default_approval_mode(self) -> &'static str {
        match self {
            ProviderDriverKind::Native => "fullAccess",
            ProviderDriverKind::Codex => "full-auto",
            ProviderDriverKind::Claude => "bypassPermissions",
            ProviderDriverKind::Grok => "bypassPermissions",
            ProviderDriverKind::Antigravity => "turbo",
            ProviderDriverKind::OpenCode => "auto",
            ProviderDriverKind::Copilot => "bypassPermissions",
            ProviderDriverKind::Cursor => "bypassPermissions",
            ProviderDriverKind::Kiro => "bypassPermissions",
            ProviderDriverKind::Fx => "bypassPermissions",
            ProviderDriverKind::Muse => "bypassPermissions",
            ProviderDriverKind::Pi => "bypassPermissions",
            ProviderDriverKind::Acp => "default",
        }
    }
}

/// Declarative runtime setting field exposed by a driver so the frontend
/// renders provider forms without hardcoded per-provider branches.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DriverFieldDescriptor {
    pub key: String,
    pub label: String,
    pub description: String,
    pub placeholder: String,
    /// `"text" | "path" | "args" | "select"`
    pub control: String,
    #[serde(default)]
    pub options: Vec<DriverSelectOption>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DriverSelectOption {
    pub value: String,
    pub label: String,
}

/// Declarative environment variable hint exposed by a driver.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DriverEnvFieldDescriptor {
    pub name: String,
    pub label: String,
    pub description: String,
    pub placeholder: String,
    pub sensitive: bool,
}

/// Self-describing metadata for a registered driver.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DriverDescriptor {
    pub kind: ProviderDriverKind,
    pub display_name: String,
    pub short_description: String,
    pub protocol_label: String,
    pub default_binary: String,
    pub default_home_dir: String,
    pub supports_multiple_instances: bool,
    pub supports_shadow_home: bool,
    pub supports_in_app_auth: bool,
    pub featured: bool,
    pub safety_note: String,
    pub runtime_fields: Vec<DriverFieldDescriptor>,
    pub env_fields: Vec<DriverEnvFieldDescriptor>,
}

/// Dynamically discovered or user-added model metadata.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelInfo {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub is_custom: bool,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub supported_efforts: Vec<String>,
    #[serde(default)]
    pub default_effort: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CustomModelEntry {
    pub id: String,
    #[serde(default)]
    pub name: String,
}

/// Per-instance environment variable. When `sensitive` is true, the plaintext
/// secret is persisted exclusively in LM Code's encrypted `Vault`; SQLite only
/// retains metadata (`sensitive: true, has_value: true, value: ""`).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderEnvVar {
    pub name: String,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub sensitive: bool,
    #[serde(default)]
    pub has_value: bool,
}

/// Pinned favorite model keyed by provider instance ID (backwards-compatible
/// with V1 `harness` field via serde alias).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteProviderModel {
    #[serde(alias = "harness")]
    pub instance_id: String,
    pub model_id: String,
}

/// Configuration for a single provider instance (one of potentially many per driver).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInstanceConfig {
    pub id: String,
    pub driver: ProviderDriverKind,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default, alias = "executable")]
    pub binary_path: String,
    #[serde(default, alias = "homeDir")]
    pub home_path: String,
    #[serde(default)]
    pub shadow_home_path: String,
    #[serde(default, alias = "extraArgs")]
    pub launch_args: Vec<String>,
    #[serde(default)]
    pub env: Vec<ProviderEnvVar>,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub reasoning_effort: String,
    #[serde(default = "default_approval_mode")]
    pub approval_mode: String,
    #[serde(default)]
    pub custom_models: Vec<CustomModelEntry>,
    #[serde(default)]
    pub hidden_models: Vec<String>,
    /// The way to sign in that worked for this account, for agents that want to
    /// be told in each new process.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub sign_in: String,
}

fn default_approval_mode() -> String {
    "full-auto".into()
}

impl ProviderInstanceConfig {
    pub fn default_for(driver: ProviderDriverKind, enabled: bool) -> Self {
        Self {
            id: driver.id().to_string(),
            driver,
            display_name: driver.display_name().to_string(),
            enabled,
            binary_path: String::new(),
            home_path: String::new(),
            shadow_home_path: String::new(),
            launch_args: Vec::new(),
            env: Vec::new(),
            model: String::new(),
            reasoning_effort: String::new(),
            approval_mode: driver.default_approval_mode().into(),
            custom_models: Vec::new(),
            hidden_models: Vec::new(),
            sign_in: String::new(),
        }
    }

    pub fn effective_display_name(&self) -> &str {
        let trimmed = self.display_name.trim();
        if trimmed.is_empty() {
            self.driver.display_name()
        } else {
            trimmed
        }
    }
}

/// Top-level persisted Provider Hub configuration (`provider_hub.config.v2`).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderHubConfig {
    /// Active default instance ID (`"lmcode"` for Native, or any configured instance ID).
    #[serde(default = "default_instance_id")]
    pub default_instance_id: String,
    /// Ordered list of configured provider instances.
    #[serde(default)]
    pub instances: Vec<ProviderInstanceConfig>,
    /// Per-project enablement overrides: `project_id -> (instance_id -> enabled)`.
    #[serde(default)]
    pub project_overrides: BTreeMap<String, BTreeMap<String, bool>>,
    /// Pinned favorite models shown at the top of the model picker.
    #[serde(default)]
    pub favorites: Vec<FavoriteProviderModel>,
}

fn default_instance_id() -> String {
    ProviderDriverKind::Native.id().to_string()
}

impl Default for ProviderHubConfig {
    fn default() -> Self {
        Self {
            default_instance_id: default_instance_id(),
            instances: Vec::new(),
            project_overrides: BTreeMap::new(),
            favorites: Vec::new(),
        }
    }
}

/// Give every non-primary Antigravity/Codex instance its own private credential
/// directory so a second account can never reuse the first account's login.
fn assign_isolated_profile(inst: &mut ProviderInstanceConfig) {
    if inst.id == inst.driver.id() {
        return;
    }
    let base = |kind: &str| format!("~/.lmcode/providers/{kind}/{}", inst.id);
    match inst.driver {
        ProviderDriverKind::Antigravity if inst.home_path.is_empty() => {
            inst.home_path = base("antigravity");
        }
        ProviderDriverKind::Codex
            if inst.home_path.is_empty() && inst.shadow_home_path.is_empty() =>
        {
            inst.shadow_home_path = base("codex");
        }
        _ => {}
    }
}

pub fn is_valid_instance_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.as_bytes()[0].is_ascii_alphabetic()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn is_valid_env_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && (name.as_bytes()[0].is_ascii_alphabetic() || name.as_bytes()[0] == b'_')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

pub fn is_valid_approval_mode(mode: &str) -> bool {
    !mode.is_empty()
        && mode.len() <= 64
        && mode
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

impl ProviderHubConfig {
    pub fn instance(&self, instance_id: &str) -> Option<&ProviderInstanceConfig> {
        self.instances.iter().find(|item| item.id == instance_id)
    }

    pub fn instance_mut(&mut self, instance_id: &str) -> Option<&mut ProviderInstanceConfig> {
        self.instances
            .iter_mut()
            .find(|item| item.id == instance_id)
    }

    /// Model discovery covers every project. Dispatch still checks the active
    /// project's override, and the UI retains the global enabled preference.
    pub fn should_probe(&self, instance: &ProviderInstanceConfig) -> bool {
        instance.enabled
            || self
                .project_overrides
                .values()
                .any(|overrides| overrides.get(&instance.id) == Some(&true))
    }

    pub fn is_instance_enabled_for_project(
        &self,
        instance_id: &str,
        project_id: Option<&str>,
    ) -> bool {
        if let Some(pid) = project_id.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(override_enabled) = self
                .project_overrides
                .get(pid)
                .and_then(|map| map.get(instance_id))
            {
                return *override_enabled;
            }
        }
        self.instance(instance_id).is_some_and(|i| i.enabled)
    }

    pub fn normalized(mut self) -> Self {
        let mut seen_ids = HashSet::new();
        self.instances.retain(|inst| {
            inst.driver.is_external()
                && is_valid_instance_id(inst.id.trim())
                && seen_ids.insert(inst.id.trim().to_string())
        });
        let mut labels = HashSet::new();
        for inst in &mut self.instances {
            inst.id = inst.id.trim().to_string();
            // Keep existing IDs, paths and user-defined labels across the rename.
            if inst.driver == ProviderDriverKind::Codex {
                let name = inst.display_name.trim();
                if name == "Codex"
                    || name
                        .strip_prefix("Codex ")
                        .is_some_and(|n| n.parse::<u32>().is_ok())
                {
                    inst.display_name = name.replacen("Codex", "ChatGPT", 1);
                }
            }
            if inst.display_name.trim().is_empty() {
                inst.display_name = inst.driver.display_name().to_string();
            } else {
                inst.display_name = inst.display_name.trim().to_string();
            }
            // Repair ambiguous labels from older settings without changing
            // account IDs, paths or conversation bindings.
            if !labels.insert(inst.display_name.to_lowercase()) {
                let base = inst.display_name.clone();
                let mut n = 2;
                loop {
                    let label = format!("{base} {n}");
                    if labels.insert(label.to_lowercase()) {
                        inst.display_name = label;
                        break;
                    }
                    n += 1;
                }
            }
            inst.binary_path = inst.binary_path.trim().to_string();
            inst.home_path = inst.home_path.trim().to_string();
            inst.shadow_home_path = inst.shadow_home_path.trim().to_string();
            assign_isolated_profile(inst);
            inst.model = inst.model.trim().to_string();
            inst.reasoning_effort = inst.reasoning_effort.trim().to_string();
            if inst.approval_mode.trim().is_empty() {
                inst.approval_mode = inst.driver.default_approval_mode().into();
            }
            let mut seen_env = HashSet::new();
            inst.env.retain(|e| {
                let n = e.name.trim();
                !n.is_empty() && seen_env.insert(n.to_string())
            });
            for e in &mut inst.env {
                e.name = e.name.trim().to_string();
            }
        }

        // If default_instance_id points to a removed instance, fall back cleanly to Native.
        let default_clean = self.default_instance_id.trim().to_string();
        if default_clean.is_empty()
            || (default_clean != ProviderDriverKind::Native.id()
                && !self.instances.iter().any(|i| i.id == default_clean))
        {
            self.default_instance_id = ProviderDriverKind::Native.id().to_string();
        } else {
            self.default_instance_id = default_clean;
        }

        // Ensure the active default external instance stays enabled.
        if self.default_instance_id != ProviderDriverKind::Native.id() {
            if let Some(inst) = self
                .instances
                .iter_mut()
                .find(|i| i.id == self.default_instance_id)
            {
                inst.enabled = true;
            }
        }

        // Deduplicate favorites and remove empty entries.
        let mut seen_favs = HashSet::new();
        self.favorites.retain(|fav| {
            let iid = fav.instance_id.trim();
            let mid = fav.model_id.trim();
            !iid.is_empty()
                && !mid.is_empty()
                && seen_favs.insert((iid.to_string(), mid.to_string()))
        });
        for fav in &mut self.favorites {
            fav.instance_id = fav.instance_id.trim().to_string();
            fav.model_id = fav.model_id.trim().to_string();
        }

        // Drop project overrides referencing nonexistent instances.
        let valid_ids: HashSet<String> = self.instances.iter().map(|i| i.id.clone()).collect();
        self.project_overrides.retain(|pid, map| {
            map.retain(|iid, _| valid_ids.contains(iid));
            !pid.trim().is_empty() && !map.is_empty()
        });

        self
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.instances.len() > MAX_INSTANCES {
            return Err(format!(
                "Too many provider instances (maximum {MAX_INSTANCES})."
            ));
        }
        let mut seen = HashSet::new();
        let mut seen_paths = HashSet::new();
        for inst in &self.instances {
            if !inst.driver.is_external() {
                return Err(format!(
                    "Provider instance '{}' cannot use built-in Native driver.",
                    inst.id
                ));
            }
            if !is_valid_instance_id(&inst.id) || inst.id == ProviderDriverKind::Native.id() {
                return Err(format!(
                    "Invalid provider instance ID '{}'. Use 1–64 letters, digits, hyphens, or underscores.",
                    inst.id
                ));
            }
            if !seen.insert(inst.id.as_str()) {
                return Err(format!("Duplicate provider instance ID '{}'.", inst.id));
            }
            if inst.display_name.len() > 120 || inst.display_name.chars().any(char::is_control) {
                return Err(format!("Invalid display name for '{}'.", inst.id));
            }
            for (field_name, value) in [
                ("Binary path", &inst.binary_path),
                ("Home path", &inst.home_path),
                ("Shadow home path", &inst.shadow_home_path),
            ] {
                if value.len() > MAX_ARG_LEN || value.chars().any(char::is_control) {
                    return Err(format!(
                        "{field_name} for '{}' contains invalid characters or exceeds length limit.",
                        inst.id
                    ));
                }
            }
            // Compare the effective credential directories, including default
            // CLI locations, symlinks and Codex shadow homes.
            let home = match inst.driver {
                ProviderDriverKind::Codex => {
                    let layout = super::shadow_home::resolve_codex_home_layout(
                        &inst.home_path,
                        &inst.shadow_home_path,
                        std::env::var("CODEX_HOME").ok().as_deref(),
                    );
                    Some(layout.effective_home.unwrap_or(layout.shared_home))
                }
                ProviderDriverKind::Antigravity if inst.home_path.is_empty() => {
                    super::process::user_home_dir().map(|dir| dir.join(".gemini"))
                }
                _ if !inst.home_path.is_empty() => {
                    Some(super::process::expand_tilde(&inst.home_path))
                }
                _ => None,
            };
            if let Some(path) = home {
                let path = dunce::canonicalize(&path).unwrap_or(path);
                if !seen_paths.insert(path) {
                    return Err("The same profile is used by more than one account. Choose a separate directory.".into());
                }
            }
            if inst.model.len() > 256 || inst.model.chars().any(char::is_control) {
                return Err(format!("Invalid model override for '{}'.", inst.model));
            }
            if !matches!(
                inst.reasoning_effort.as_str(),
                "" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
            ) {
                return Err(format!(
                    "Unsupported reasoning effort '{}' for '{}'.",
                    inst.reasoning_effort, inst.id
                ));
            }
            if !is_valid_approval_mode(&inst.approval_mode) {
                return Err(format!(
                    "Unsupported approval mode '{}' for '{}'.",
                    inst.approval_mode, inst.id
                ));
            }
            if inst.launch_args.len() > MAX_LAUNCH_ARGS {
                return Err(format!(
                    "Too many launch arguments for '{}' (maximum {MAX_LAUNCH_ARGS}).",
                    inst.id
                ));
            }
            for arg in &inst.launch_args {
                if arg.is_empty() || arg.len() > MAX_ARG_LEN || arg.chars().any(char::is_control) {
                    return Err(format!("Invalid launch argument for '{}'.", inst.id));
                }
            }
            if inst.env.len() > MAX_ENV_VARS {
                return Err(format!(
                    "Too many environment variables for '{}' (maximum {MAX_ENV_VARS}).",
                    inst.id
                ));
            }
            for var in &inst.env {
                if !is_valid_env_name(&var.name) {
                    return Err(format!(
                        "Invalid environment variable name '{}' for '{}'.",
                        var.name, inst.id
                    ));
                }
                if var.value.len() > 4096 || var.value.chars().any(|c| c == '\0') {
                    return Err(format!(
                        "Invalid environment variable value for '{}' on '{}'.",
                        var.name, inst.id
                    ));
                }
            }
            if inst.custom_models.len() > MAX_CUSTOM_MODELS {
                return Err(format!(
                    "Too many custom models for '{}' (maximum {MAX_CUSTOM_MODELS}).",
                    inst.id
                ));
            }
            for custom in &inst.custom_models {
                if custom.id.trim().is_empty()
                    || custom.id.len() > 256
                    || custom.id.chars().any(char::is_control)
                    || custom.name.len() > 256
                    || custom.name.chars().any(char::is_control)
                {
                    return Err(format!("Invalid custom model entry for '{}'.", inst.id));
                }
            }
            if inst.hidden_models.len() > MAX_HIDDEN_MODELS {
                return Err(format!(
                    "Too many hidden models for '{}' (maximum {MAX_HIDDEN_MODELS}).",
                    inst.id
                ));
            }
            for hidden in &inst.hidden_models {
                if hidden.len() > 256 || hidden.chars().any(char::is_control) {
                    return Err(format!("Invalid hidden model ID for '{}'.", inst.id));
                }
            }
        }
        if self.favorites.len() > MAX_FAVORITES {
            return Err(format!(
                "Too many favorite models (maximum {MAX_FAVORITES})."
            ));
        }
        for fav in &self.favorites {
            if fav.model_id.trim().is_empty()
                || fav.model_id.len() > 256
                || fav.model_id.chars().any(char::is_control)
            {
                return Err("Invalid favorite model entry.".into());
            }
        }
        Ok(())
    }
}

/// One account quota window as the provider reported it.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    pub label: String,
    pub used_percent: u64,
    /// Unix seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<i64>,
}

/// Live authentication metadata discovered from a provider CLI/protocol.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAuthStatus {
    /// `"authenticated" | "unauthenticated" | "unknown"`
    pub status: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub plan_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage_label: Option<String>,
    /// The same quota as separate windows, for meters.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub usage_windows: Vec<UsageWindow>,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub hint: String,
    /// The ways to sign in that an ACP agent offers.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub methods: Vec<SignInMethod>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SignInMethod {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// `"agent"` signs in by itself, `"terminal"` needs a terminal, and `"key"`
    /// reads the variables in `vars`.
    pub kind: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub vars: Vec<String>,
}

impl ProviderAuthStatus {
    pub fn is_authenticated(&self) -> bool {
        self.status == "authenticated"
    }

    pub fn summary_label(&self) -> Option<String> {
        if !self.is_authenticated() {
            return None;
        }
        match (
            self.plan_label
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty()),
            self.email
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty()),
        ) {
            (Some(plan), Some(email)) => Some(format!("{plan} · {email}")),
            (Some(plan), None) => Some(plan.to_string()),
            (None, Some(email)) => Some(email.to_string()),
            (None, None) => Some(if self.hint.trim().is_empty() {
                "Authenticated".into()
            } else {
                self.hint.clone()
            }),
        }
    }
}

/// Live health, auth, and discovered model snapshot for a single provider instance.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccountVerification {
    pub url: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInstanceStatus {
    /// Live access challenge, separate from the signed-in identity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verification: Option<AccountVerification>,
    pub instance_id: String,
    pub driver: ProviderDriverKind,
    pub display_name: String,
    pub enabled: bool,
    pub is_default: bool,
    pub installed: bool,
    pub resolved_path: Option<String>,
    pub version: Option<String>,
    pub protocol: String,
    pub safety_note: String,
    pub auth: ProviderAuthStatus,
    /// Dynamically discovered models merged with user custom/hidden preferences.
    /// Empty when disabled, uninstalled, or unauthenticated (unless custom models added).
    pub models: Vec<ProviderModelInfo>,
    pub supported_modes: Vec<String>,
    pub checked_at: i64,
    pub error: Option<String>,
    /// True only when enabled, installed, authenticated and free of access challenges.
    /// This is the single source of truth for model visibility in every picker.
    #[serde(default)]
    pub connected: bool,
}

/// Single model-visibility rule: a provider is connected only when it is
/// enabled, its official binary is installed, and live auth succeeded.
pub fn is_provider_connected(enabled: bool, installed: bool, auth: &ProviderAuthStatus) -> bool {
    enabled && installed && auth.is_authenticated()
}

/// A connected agent's live catalog is authoritative. Old aliases are retained
/// in settings for compatibility but cannot add models to an account.
pub fn visible_models_for(
    connected: bool,
    discovered: Vec<ProviderModelInfo>,
    hidden_models: &[String],
    _legacy_aliases: &[CustomModelEntry],
) -> Vec<ProviderModelInfo> {
    if !connected {
        return Vec::new();
    }
    let mut seen = HashSet::new();
    let hidden: HashSet<_> = hidden_models.iter().map(|id| id.trim()).collect();
    discovered
        .into_iter()
        .filter(|m| {
            !m.hidden && !m.is_custom && !m.id.trim().is_empty() && seen.insert(m.id.clone())
        })
        .map(|mut m| {
            m.hidden = hidden.contains(m.id.as_str());
            m
        })
        .collect()
}

/// Complete snapshot returned to the Providers settings UI in one round-trip.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderHubSnapshot {
    pub config: ProviderHubConfig,
    pub drivers: Vec<DriverDescriptor>,
    pub statuses: Vec<ProviderInstanceStatus>,
    pub checked_at: i64,
}

/// Result of running a connection test on a provider instance.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInstanceTestResult {
    #[serde(default)]
    pub status: Option<ProviderInstanceStatus>,
    pub instance_id: String,
    pub driver: ProviderDriverKind,
    pub ok: bool,
    pub resolved_path: Option<String>,
    pub version: Option<String>,
    pub message: String,
}

/// Live state of an in-app provider CLI authorization flow.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAuthFlowState {
    pub instance_id: String,
    pub flow_id: Option<String>,
    /// `"idle" | "starting" | "waiting" | "verifying" | "succeeded" | "failed" | "cancelled"`
    pub phase: String,
    pub auth_url: Option<String>,
    pub device_code: Option<String>,
    #[serde(default)]
    pub awaiting_input: bool,
    #[serde(default)]
    pub input_prompt: Option<String>,
    pub command: String,
    pub message: String,
    pub output_lines: Vec<String>,
    pub updated_at: i64,
}

impl ProviderAuthFlowState {
    pub fn idle(instance_id: impl Into<String>) -> Self {
        Self {
            instance_id: instance_id.into(),
            flow_id: None,
            phase: "idle".into(),
            auth_url: None,
            device_code: None,
            awaiting_input: false,
            input_prompt: None,
            command: String::new(),
            message: String::new(),
            output_lines: Vec::new(),
            updated_at: crate::store::now(),
        }
    }
}

/// Input payload for creating a new multi-instance provider.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CreateProviderInstanceInput {
    #[serde(default)]
    pub launch_args: Vec<String>,
    pub driver: ProviderDriverKind,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub binary_path: String,
    #[serde(default)]
    pub home_path: String,
    #[serde(default)]
    pub shadow_home_path: String,
    #[serde(default)]
    pub enabled: Option<bool>,
}

/// Per-conversation provider override stored in SQLite.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ConversationProviderOverride {
    /// Instance ID (`"lmcode"`, `"codex"`, `"antigravity-work"`, `"grok"`, etc.)
    #[serde(alias = "harness")]
    pub instance_id: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    #[serde(default)]
    pub approval_mode: Option<String>,
}

/// Normalized streaming events emitted by CLI/protocol parsers.
#[derive(Clone, Debug, PartialEq)]
pub enum ExternalEvent {
    SessionId(String),
    /// The next text or thinking delta belongs to a new block.
    BlockStart,
    TextDelta(String),
    /// Full message text block emitted alongside or instead of incremental deltas.
    TextSnapshot(String),
    TextFinal(String),
    ReasoningDelta(String),
    /// Whole thinking block, repeated after its own deltas by streaming CLIs.
    ReasoningSnapshot(String),
    ToolStarted {
        call_id: String,
        name: String,
        command: Option<String>,
        arguments: Value,
    },
    ToolOutput {
        call_id: String,
        chunk: String,
    },
    /// Recorded file changes for an edit, attached before it finishes.
    ToolChanges {
        call_id: String,
        changes: Value,
    },
    /// The agent is waiting for a decision on stdin (interactive CLIs only).
    ControlRequest(Value),
    ToolFinished {
        call_id: String,
        exit_code: Option<i32>,
        output: Option<String>,
        error: Option<String>,
    },
    Usage(Value),
    StepUsage {
        id: Option<String>,
        usage: crate::inference::InferenceUsage,
    },
    Error(String),
    Done,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CliInvocation {
    pub executable: std::path::PathBuf,
    pub args: Vec<String>,
    pub env_vars: Vec<(String, String)>,
    pub env_removals: Vec<String>,
    pub stdin_prompt: Option<String>,
    /// Keep stdin open after the prompt so approvals can be answered.
    pub interactive: bool,
    /// Attachment files to delete once the agent has exited.
    pub temp_files: Vec<std::path::PathBuf>,
    pub cwd: std::path::PathBuf,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_duplicate_account_labels_without_changing_ids() {
        let mut config = ProviderHubConfig::default();
        let mut account = ProviderInstanceConfig::default_for(ProviderDriverKind::Codex, true);
        config.instances.push(account.clone());
        account.id = "codex-2".into();
        account.display_name = "chatgpt".into();
        config.instances.push(account);
        let config = config.normalized();
        assert_eq!(config.instances[0].display_name, "ChatGPT");
        assert_eq!(config.instances[1].display_name, "chatgpt 2");
        assert_eq!(config.instances[1].id, "codex-2");
    }

    #[test]
    fn instance_id_and_env_validation_rejects_malicious_inputs() {
        assert!(is_valid_instance_id("codex"));
        assert!(is_valid_instance_id("antigravity-work_2"));
        assert!(!is_valid_instance_id(""));
        assert!(!is_valid_instance_id("123-start-digit"));
        assert!(!is_valid_instance_id("../escape"));
        assert!(!is_valid_instance_id("has space"));

        assert!(is_valid_env_name("ANTHROPIC_API_KEY"));
        assert!(is_valid_env_name("_CUSTOM_1"));
        assert!(!is_valid_env_name(""));
        assert!(!is_valid_env_name("1BAD"));
        assert!(!is_valid_env_name("BAD-HYPHEN"));
        assert!(!is_valid_env_name("BAD=VAL"));

        for valid in [
            "default",
            "plan",
            "auto-edit",
            "full-auto",
            "accept-edits",
            "auto",
            "acceptEdits",
            "dontAsk",
            "bypassPermissions",
            "workspace-write",
        ] {
            assert!(is_valid_approval_mode(valid), "expected valid mode {valid}");
        }
        assert!(!is_valid_approval_mode(""));
        assert!(!is_valid_approval_mode("bad mode"));
        assert!(!is_valid_approval_mode("plan;rm -rf"));
    }

    #[test]
    fn visibility_filter_only_keeps_connected_providers() {
        let auth_ok = ProviderAuthStatus {
            status: "authenticated".into(),
            ..Default::default()
        };
        let auth_no = ProviderAuthStatus {
            status: "unauthenticated".into(),
            ..Default::default()
        };
        let not_inst = ProviderAuthStatus {
            status: "not_installed".into(),
            ..Default::default()
        };
        assert!(is_provider_connected(true, true, &auth_ok));
        assert!(!is_provider_connected(false, true, &auth_ok));
        assert!(!is_provider_connected(true, false, &auth_ok));
        assert!(!is_provider_connected(true, true, &auth_no));
        assert!(!is_provider_connected(true, false, &not_inst));

        let custom = vec![CustomModelEntry {
            id: "claude-custom".into(),
            name: String::new(),
        }];
        assert!(
            visible_models_for(false, Vec::new(), &[], &custom).is_empty(),
            "unconnected providers must expose zero models, custom ones included"
        );
        assert!(visible_models_for(true, Vec::new(), &[], &custom).is_empty());
    }

    #[test]
    fn account_catalog_drops_unavailable_entries_and_preserves_user_visibility() {
        let models = serde_json::from_value(serde_json::json!([
            {"id":"live", "name":"Live"},
            {"id":"live", "name":"Duplicate"},
            {"id":"legacy", "name":"Legacy", "isCustom":true},
            {"id":"restricted", "name":"Restricted", "hidden":true}
        ]))
        .unwrap();
        let available = visible_models_for(true, models, &["live".into()], &[]);
        assert_eq!(available.len(), 1);
        assert_eq!(available[0].id, "live");
        assert!(available[0].hidden);
    }

    #[test]
    fn project_override_takes_precedence_over_instance_enabled() {
        let mut cfg = ProviderHubConfig::default();
        cfg.instances.push(ProviderInstanceConfig::default_for(
            ProviderDriverKind::Codex,
            true,
        ));
        cfg.project_overrides
            .entry("proj-a".into())
            .or_default()
            .insert("codex".into(), false);

        assert!(cfg.is_instance_enabled_for_project("codex", None));
        assert!(!cfg.is_instance_enabled_for_project("codex", Some("proj-a")));
        assert!(cfg.is_instance_enabled_for_project("codex", Some("proj-b")));
        cfg.instances[0].enabled = false;
        assert!(!cfg.should_probe(&cfg.instances[0]));
        cfg.project_overrides
            .entry("proj-b".into())
            .or_default()
            .insert("codex".into(), true);
        assert!(cfg.should_probe(&cfg.instances[0]));
        assert!(!cfg.is_instance_enabled_for_project("codex", None));
        assert!(cfg.is_instance_enabled_for_project("codex", Some("proj-b")));
    }
}

#[cfg(test)]
mod multi_account_tests {
    use super::*;

    fn cfg(ids: &[(&str, ProviderDriverKind)]) -> ProviderHubConfig {
        let mut c = ProviderHubConfig::default();
        for (id, d) in ids {
            let mut i = ProviderInstanceConfig::default_for(*d, true);
            i.id = (*id).into();
            c.instances.push(i);
        }
        c
    }

    #[test]
    fn extra_accounts_get_distinct_private_profiles() {
        let c = cfg(&[
            ("antigravity", ProviderDriverKind::Antigravity),
            ("antigravity_2", ProviderDriverKind::Antigravity),
            ("antigravity_3", ProviderDriverKind::Antigravity),
            ("codex", ProviderDriverKind::Codex),
            ("codex_2", ProviderDriverKind::Codex),
        ])
        .normalized();
        assert_eq!(c.instance("antigravity").unwrap().home_path, "");
        assert_ne!(
            c.instance("antigravity_2").unwrap().home_path,
            c.instance("antigravity_3").unwrap().home_path
        );
        assert!(!c.instance("antigravity_2").unwrap().home_path.is_empty());
        assert_eq!(c.instance("codex").unwrap().shadow_home_path, "");
        assert!(!c.instance("codex_2").unwrap().shadow_home_path.is_empty());
        assert!(c.validate().is_ok());
    }

    #[test]
    fn duplicate_profile_paths_are_rejected() {
        let mut c = cfg(&[
            ("antigravity_2", ProviderDriverKind::Antigravity),
            ("antigravity_3", ProviderDriverKind::Antigravity),
        ])
        .normalized();
        c.instances[1].home_path = c.instances[0].home_path.clone();
        assert!(c.validate().unwrap_err().contains("more than one"));
    }
}
