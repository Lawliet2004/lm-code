//! The policy document an administrator writes, and the layer that carries it.
//!
//! Every setting is optional. An unset setting adds no restriction.

use crate::classify::Level;
use crate::dlp;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const POLICY_SCHEMA: &str = "lmcode.policy/1";
const MAX_ENTRIES: usize = 512;

/// What a control does. The order is the restrictiveness order.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Effect {
    #[default]
    Allow,
    Ask,
    Deny,
}

/// Where a policy applies. The order is the order in which layers are shown.
/// It has no effect on the result: the most restrictive layer always wins.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    /// Built into the application, for example safe mode.
    System,
    /// A file placed on the device by an administrator or an MDM agent.
    ManagedFile,
    Organization,
    Department,
    Team,
    Project,
    User,
    Device,
}

impl Scope {
    pub fn label(self) -> &'static str {
        match self {
            Self::System => "Built-in safeguard",
            Self::ManagedFile => "Device configuration",
            Self::Organization => "Organization",
            Self::Department => "Department",
            Self::Team => "Team",
            Self::Project => "Project",
            Self::User => "User",
            Self::Device => "Device",
        }
    }
}

/// One applicable policy with its provenance.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyLayer {
    pub policy_id: String,
    pub name: String,
    pub version: i32,
    pub scope: Scope,
    /// The team, project, user or device the policy is assigned to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope_id: Option<String>,
    pub document: PolicyDocument,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct PolicyDocument {
    pub schema: String,
    pub providers: ProviderRules,
    pub models: ModelRules,
    pub agents: AgentRules,
    pub tools: ToolRules,
    pub attachments: AttachmentRules,
    pub dlp: dlp::DlpRules,
    pub files: FileRules,
    pub classification: ClassificationRules,
    pub offline: OfflineRules,
    pub spending: SpendingRules,
    pub audit: AuditRules,
    pub device: DeviceRules,
}

impl Default for PolicyDocument {
    fn default() -> Self {
        Self {
            schema: POLICY_SCHEMA.into(),
            providers: Default::default(),
            models: Default::default(),
            agents: Default::default(),
            tools: Default::default(),
            attachments: Default::default(),
            dlp: Default::default(),
            files: Default::default(),
            classification: Default::default(),
            offline: Default::default(),
            spending: Default::default(),
            audit: Default::default(),
            device: Default::default(),
        }
    }
}

/// How the user is authenticated with a provider.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AccountType {
    /// An API key stored in the app.
    ApiKey,
    /// A consumer or individually purchased subscription.
    Personal,
    /// An account the provider reports as a business or enterprise workspace.
    Organization,
    /// A model on this computer.
    Local,
    /// The organization's gateway. No provider credential reaches the device.
    Gateway,
    /// Signed in, but the provider does not say what kind of account it is.
    Unknown,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct ProviderRules {
    /// Provider identifiers, such as `api:openai`, `agent:claude` or `local`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub blocked: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed_endpoints: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed_account_types: Option<Vec<AccountType>>,
    /// Personal accounts and individually purchased subscriptions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub personal_accounts: Option<Effect>,
    /// Endpoints that are not a known public provider or an internal gateway.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_providers: Option<Effect>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_inference: Option<Effect>,
    /// Any processing outside this device and the internal gateways.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub external_processing: Option<Effect>,
    /// Hosts that belong to the organization.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub internal_gateways: Vec<String>,
    /// Refuse every API request that does not go to an internal gateway.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub require_gateway: bool,
    /// Moving a request to another model or provider after a failure.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback: Option<Effect>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub data_handling: Vec<ProviderDataRule>,
}

/// Limits on what one provider may receive.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct ProviderDataRule {
    pub provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_classification: Option<Level>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub images: Option<Effect>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<Effect>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct ModelRules {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub blocked: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_context_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u32>,
}

/// The widest approval mode a connected agent may start with.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalCeiling {
    ReadOnly,
    Ask,
    AcceptEdits,
    FullAuto,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct AgentRules {
    /// Driver identifiers such as `codex` or `claude`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub blocked: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_approval_mode: Option<ApprovalCeiling>,
    /// Allow an agent although this policy has rules it cannot enforce. The
    /// default is to refuse, because the agent makes its own network calls.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub accept_unenforced: Vec<String>,
}

/// Groups of tools an administrator controls together.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolCategory {
    /// The integrated terminal the user types into.
    Terminal,
    /// Shell commands run by the assistant.
    Shell,
    /// Python and other code execution.
    Code,
    /// Administrator- or user-defined command tools.
    CustomCommand,
    FileRead,
    FileWrite,
    FileDelete,
    GitRead,
    GitWrite,
    Browser,
    Computer,
    /// Web search, page fetches and other built-in network access.
    Network,
    Mcp,
    Plugin,
    Skill,
    ScheduledTask,
    Subagent,
    WorkspaceExport,
    /// GitHub and other built-in service integrations.
    Integration,
    LiveVoice,
    PackageInstall,
    /// Commands from the user's own hooks configuration.
    Hook,
}

impl ToolCategory {
    pub const ALL: [ToolCategory; 22] = [
        Self::Terminal, Self::Shell, Self::Code, Self::CustomCommand, Self::FileRead,
        Self::FileWrite, Self::FileDelete, Self::GitRead, Self::GitWrite, Self::Browser,
        Self::Computer, Self::Network, Self::Mcp, Self::Plugin, Self::Skill,
        Self::ScheduledTask, Self::Subagent, Self::WorkspaceExport, Self::Integration,
        Self::LiveVoice, Self::PackageInstall, Self::Hook,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::Terminal => "the terminal",
            Self::Shell => "shell commands",
            Self::Code => "code execution",
            Self::CustomCommand => "custom command tools",
            Self::FileRead => "reading files",
            Self::FileWrite => "changing files",
            Self::FileDelete => "deleting files",
            Self::GitRead => "reading Git data",
            Self::GitWrite => "changing Git data",
            Self::Browser => "browser automation",
            Self::Computer => "computer control",
            Self::Network => "web access",
            Self::Mcp => "connectors",
            Self::Plugin => "plugins",
            Self::Skill => "skills",
            Self::ScheduledTask => "scheduled tasks",
            Self::Subagent => "subagents",
            Self::WorkspaceExport => "exports",
            Self::Integration => "service integrations",
            Self::LiveVoice => "live voice",
            Self::PackageInstall => "package installation",
            Self::Hook => "hooks",
        }
    }
}

/// The widest conversation access mode the user may use.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AccessCeiling {
    Ask,
    AutoApproveReads,
    FullAccess,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatternRule {
    pub pattern: String,
    pub effect: Effect,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct ToolRules {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_access_mode: Option<AccessCeiling>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub categories: BTreeMap<ToolCategory, Effect>,
    /// Rules for single tools by name.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<PatternRule>,
    /// Rules for shell command lines. A command filter is not a sandbox.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub commands: Vec<PatternRule>,
    /// Hosts the built-in web tools may reach.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed_hosts: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub blocked_hosts: Vec<String>,
    /// Connector names or endpoint hosts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed_connectors: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed_plugins: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowed_skills: Option<Vec<String>>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct AttachmentRules {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub images: Option<Effect>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<Effect>,
}

/// Ready-made groups of sensitive files.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PathGroup {
    EnvFiles,
    SshKeys,
    Certificates,
    CredentialFiles,
    CloudConfig,
    TerraformState,
    DatabaseBackups,
    SecretDirectories,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProtectedPath {
    /// A glob. `**` crosses folders. Matching ignores case.
    pub pattern: String,
    #[serde(default = "deny")]
    pub read: Effect,
    #[serde(default = "deny")]
    pub write: Effect,
}

fn deny() -> Effect {
    Effect::Deny
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct FileRules {
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub groups: BTreeMap<PathGroup, Effect>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub protected: Vec<ProtectedPath>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClassifyBy {
    /// A registered project identifier.
    Project,
    /// The workspace folder path or name.
    Workspace,
    Path,
    /// A file extension without the dot.
    FileType,
    /// A DLP detector identifier.
    Detector,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClassificationRule {
    pub by: ClassifyBy,
    pub value: String,
    pub level: Level,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DestinationCeiling {
    /// A provider identifier, model name, `connector:<name>`, or
    /// `tool:<name>`. Wildcards are allowed.
    pub destination: String,
    pub max: Level,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct ClassificationRules {
    /// The level of content no rule matches.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<Level>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub rules: Vec<ClassificationRule>,
    /// The highest level that may leave the organization.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub external_max: Option<Level>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub ceilings: Vec<DestinationCeiling>,
}

/// What still works once the cached policy is too old.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExpiredBehavior {
    /// Local models and local tools keep working under the cached policy.
    BlockExternal,
    /// No model, agent or tool runs until the policy is refreshed.
    BlockAll,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct OfflineRules {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_age_hours: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub when_expired: Option<ExpiredBehavior>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct SpendingRules {
    /// Providers that report neither tokens nor cost.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unmeasured_providers: Option<Effect>,
    /// Paid requests while the budget service cannot be reached.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub without_budget_check: Option<Effect>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct AuditRules {
    /// Stop model and tool use when events cannot be recorded on the device.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub required: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct DeviceRules {
    /// Whether the user may disconnect this device from the organization.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_leave: Option<Effect>,
    /// The oldest app version that may be used.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_app_version: Option<String>,
}

/// One problem in a document, with the setting it belongs to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub setting: String,
    pub message: String,
}

impl PolicyDocument {
    /// Parse untrusted JSON. Unknown settings are an error, because ignoring
    /// a restriction this version does not understand would weaken it.
    pub fn parse(value: &serde_json::Value) -> Result<Self, Vec<Problem>> {
        let document: Self = serde_json::from_value(value.clone()).map_err(|error| {
            vec![Problem {
                setting: "document".into(),
                message: error.to_string(),
            }]
        })?;
        let problems = document.validate();
        if problems.is_empty() {
            Ok(document)
        } else {
            Err(problems)
        }
    }

    pub fn validate(&self) -> Vec<Problem> {
        let mut out = Vec::new();
        let mut fail = |setting: &str, message: String| {
            out.push(Problem {
                setting: setting.into(),
                message,
            })
        };
        if self.schema != POLICY_SCHEMA {
            fail("schema", format!("Expected {POLICY_SCHEMA}."));
        }
        fn values(rules: &[PatternRule]) -> Vec<String> {
            rules.iter().map(|rule| rule.pattern.clone()).collect()
        }
        let lists: Vec<(&str, Vec<String>)> = vec![
            ("providers.allowed", self.providers.allowed.clone().unwrap_or_default()),
            ("providers.blocked", self.providers.blocked.clone()),
            ("providers.allowedEndpoints", self.providers.allowed_endpoints.clone().unwrap_or_default()),
            ("providers.internalGateways", self.providers.internal_gateways.clone()),
            ("providers.dataHandling", self.providers.data_handling.iter().map(|r| r.provider.clone()).collect()),
            ("models.allowed", self.models.allowed.clone().unwrap_or_default()),
            ("models.blocked", self.models.blocked.clone()),
            ("agents.allowed", self.agents.allowed.clone().unwrap_or_default()),
            ("agents.blocked", self.agents.blocked.clone()),
            ("agents.acceptUnenforced", self.agents.accept_unenforced.clone()),
            ("tools.tools", values(&self.tools.tools)),
            ("tools.commands", values(&self.tools.commands)),
            ("tools.allowedHosts", self.tools.allowed_hosts.clone().unwrap_or_default()),
            ("tools.blockedHosts", self.tools.blocked_hosts.clone()),
            ("tools.allowedConnectors", self.tools.allowed_connectors.clone().unwrap_or_default()),
            ("tools.allowedPlugins", self.tools.allowed_plugins.clone().unwrap_or_default()),
            ("tools.allowedSkills", self.tools.allowed_skills.clone().unwrap_or_default()),
            ("files.protected", self.files.protected.iter().map(|r| r.pattern.clone()).collect()),
            ("classification.rules", self.classification.rules.iter().map(|r| r.value.clone()).collect()),
            ("classification.ceilings", self.classification.ceilings.iter().map(|r| r.destination.clone()).collect()),
        ];
        for (setting, list) in lists {
            if list.len() > MAX_ENTRIES {
                fail(setting, format!("At most {MAX_ENTRIES} entries are allowed."));
            }
            for (index, value) in list.iter().enumerate() {
                if let Err(message) = crate::pattern::validate(value) {
                    fail(setting, format!("Entry {}: {message}", index + 1));
                }
            }
        }
        if self.models.max_context_tokens == Some(0) || self.models.max_output_tokens == Some(0) {
            fail("models", "A token limit must be at least 1.".into());
        }
        if self.offline.max_age_hours.is_some_and(|hours| hours == 0 || hours > 24 * 90) {
            fail("offline.maxAgeHours", "Choose between 1 hour and 90 days.".into());
        }
        if let Some(version) = &self.device.min_app_version {
            if crate::evaluate::parse_version(version).is_none() {
                fail("device.minAppVersion", "Use a version such as 1.2.3.".into());
            }
        }
        for problem in self.dlp.validate() {
            fail(&problem.setting, problem.message);
        }
        out
    }
}
