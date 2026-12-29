//! Decisions over every applicable policy layer.

use crate::classify::{self, Level, Subject};
use crate::paths::{self, Access};
use crate::pattern;
use crate::policy::*;
use serde::{Deserialize, Serialize};

/// The policies that apply to one user on one device in one project.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectivePolicy {
    pub layers: Vec<PolicyLayer>,
}

/// Why a decision is not a plain allow.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reason {
    pub policy_id: String,
    pub policy_name: String,
    pub version: i32,
    pub scope: Scope,
    /// The setting that decided, for example `tools.categories`.
    pub rule: String,
    pub message: String,
    pub effect: Effect,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub effect: Effect,
    /// Most restrictive first.
    pub reasons: Vec<Reason>,
}

impl Decision {
    pub fn allowed(&self) -> bool {
        self.effect == Effect::Allow
    }
    pub fn denied(&self) -> bool {
        self.effect == Effect::Deny
    }

    /// One plain sentence for the user, naming the policy responsible.
    pub fn explain(&self) -> String {
        match self.reasons.first() {
            Some(reason) => format!(
                "{} Managed by your organization ({}, version {}).",
                reason.message, reason.policy_name, reason.version
            ),
            None => "Allowed by your organization's policies.".into(),
        }
    }

    pub fn and(mut self, other: Decision) -> Decision {
        self.effect = self.effect.max(other.effect);
        self.reasons.extend(other.reasons);
        self.sort()
    }

    fn sort(mut self) -> Self {
        self.reasons.sort_by_key(|reason| std::cmp::Reverse(reason.effect));
        self.reasons.dedup();
        self
    }
}

/// Collects findings from every layer.
struct Collector<'a> {
    policy: &'a EffectivePolicy,
    decision: Decision,
}

impl Collector<'_> {
    fn add(&mut self, layer: usize, effect: Effect, rule: &str, message: impl Into<String>) {
        if effect == Effect::Allow {
            return;
        }
        let source = &self.policy.layers[layer];
        self.decision.effect = self.decision.effect.max(effect);
        self.decision.reasons.push(Reason {
            policy_id: source.policy_id.clone(),
            policy_name: source.name.clone(),
            version: source.version,
            scope: source.scope,
            rule: rule.into(),
            message: message.into(),
            effect,
        });
    }
}

/// How a request reaches the provider.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Route {
    /// The device contacts `endpoint` itself.
    #[default]
    Direct,
    /// The organization's gateway forwards it to an approved outside provider.
    RelayedOutside,
    /// The gateway forwards it to a model on the organization's own network.
    RelayedInside,
}

/// One model request, described without its content.
#[derive(Clone, Copy, Debug)]
pub struct InferenceRequest<'a> {
    /// `local`, `api:<name>`, `agent:<driver>` or `voice:<service>`.
    pub provider: &'a str,
    /// The endpoint LM Code itself contacts. Agents contact their own.
    pub endpoint: Option<&'a str>,
    pub account: AccountType,
    /// Empty when the provider picks the model.
    pub model: &'a str,
    pub images: bool,
    pub files: bool,
    pub context_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub level: Level,
    pub route: Route,
}

/// One tool call, described by what it touches.
#[derive(Clone, Copy, Debug)]
pub struct ToolRequest<'a> {
    pub name: &'a str,
    pub category: ToolCategory,
    pub command: Option<&'a str>,
    pub hosts: &'a [String],
    /// Connector display name and endpoint, when the tool belongs to one.
    pub connector: Option<(&'a str, &'a str)>,
    pub plugin: Option<&'a str>,
    pub skill: Option<&'a str>,
    /// Workspace-relative and absolute forms of every path argument.
    pub paths: &'a [String],
    pub access: PathAccess,
    /// A built-in read that "auto-approve reads" covers.
    pub trusted_read: bool,
    pub level: Level,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PathAccess {
    #[default]
    Read,
    Write,
}

/// Public providers known by their API host.
const KNOWN_PROVIDERS: [(&str, &str); 12] = [
    ("api.openai.com", "api:openai"),
    ("api.anthropic.com", "api:anthropic"),
    ("generativelanguage.googleapis.com", "api:google"),
    ("*.openai.azure.com", "api:azure-openai"),
    ("openrouter.ai", "api:openrouter"),
    ("api.groq.com", "api:groq"),
    ("api.mistral.ai", "api:mistral"),
    ("api.deepseek.com", "api:deepseek"),
    ("api.x.ai", "api:xai"),
    ("api.together.xyz", "api:together"),
    ("api.fireworks.ai", "api:fireworks"),
    ("api.cohere.com", "api:cohere"),
];

/// The policy identifier of an API connection.
pub fn api_provider_id(endpoint: &str) -> &'static str {
    if pattern::is_loopback(endpoint) {
        return "local";
    }
    pattern::endpoint(endpoint)
        .and_then(|target| {
            KNOWN_PROVIDERS
                .iter()
                .find(|(host, _)| pattern::host(host, &target.host))
        })
        .map(|(_, id)| *id)
        .unwrap_or("api:custom")
}

/// What an agent can enforce by itself when LM Code starts it.
///
/// Only controls LM Code actually passes to the agent are listed. Everything
/// else counts as unenforced.
pub fn agent_enforces(driver: &str, category: ToolCategory, mode: ApprovalCeiling) -> bool {
    use ToolCategory::*;
    match driver {
        // `--disallowedTools` removes the tool from the session.
        "claude" => matches!(category, Shell | Code | FileWrite | FileDelete | GitWrite | Network | Subagent | Mcp | PackageInstall),
        // The read-only sandbox is enforced by the operating system.
        "codex" => mode == ApprovalCeiling::ReadOnly && matches!(category, FileWrite | FileDelete | GitWrite | PackageInstall),
        _ => false,
    }
}

impl EffectivePolicy {
    pub fn new(mut layers: Vec<PolicyLayer>) -> Self {
        layers.sort_by_key(|layer| layer.scope);
        Self { layers }
    }

    pub fn is_empty(&self) -> bool {
        self.layers.is_empty()
    }

    fn collect(&self, f: impl FnOnce(&mut Collector<'_>)) -> Decision {
        let mut collector = Collector {
            policy: self,
            decision: Decision::default(),
        };
        f(&mut collector);
        collector.decision.sort()
    }

    /// Whether `layer` treats the endpoint as the organization's own.
    ///
    /// A team policy may name another internal host, but that only counts for
    /// the team policy itself. It cannot loosen the organization's rules.
    fn internal(&self, layer: usize, endpoint: &str) -> bool {
        self.layers.iter().enumerate().any(|(index, source)| {
            (index == layer || source.scope <= Scope::Organization)
                && source
                    .document
                    .providers
                    .internal_gateways
                    .iter()
                    .any(|gateway| pattern::endpoint_matches(gateway, endpoint))
        })
    }

    /// Whether the endpoint is an internal gateway for the whole organization.
    pub fn is_internal(&self, endpoint: &str) -> bool {
        self.layers.iter().any(|source| {
            source.scope <= Scope::Organization
                && source
                    .document
                    .providers
                    .internal_gateways
                    .iter()
                    .any(|gateway| pattern::endpoint_matches(gateway, endpoint))
        })
    }

    pub fn inference(&self, request: InferenceRequest<'_>) -> Decision {
        self.collect(|out| {
            for (index, layer) in self.layers.iter().enumerate() {
                self.inference_layer(out, index, &layer.document, request);
            }
        })
    }

    fn inference_layer(&self, out: &mut Collector<'_>, index: usize, doc: &PolicyDocument, request: InferenceRequest<'_>) {
        use Effect::Deny;
        let rules = &doc.providers;
        let agent = request.provider.starts_with("agent:");
        let local = request.provider == "local";
        let relayed = request.route != Route::Direct;
        let internal = request.route == Route::RelayedInside
            || !relayed && !agent && request.endpoint.is_some_and(|url| self.internal(index, url));
        // An administrator registered the providers behind the gateway, so
        // approving the gateway approves them. Blocking one still works.
        let ids: &[&str] = if internal || relayed { &["gateway", request.provider] } else { &[request.provider] };
        let named = |patterns: &[String]| ids.iter().any(|id| pattern::any(patterns, id));

        if named(&rules.blocked) {
            out.add(index, Deny, "providers.blocked", "This AI provider is blocked.");
        }
        if rules.allowed.as_ref().is_some_and(|allowed| !named(allowed)) {
            out.add(index, Deny, "providers.allowed", "This AI provider is not on the approved list.");
        }
        if let (Some(allowed), Some(url)) = (&rules.allowed_endpoints, request.endpoint) {
            if !local && !agent && !relayed && !allowed.iter().any(|entry| pattern::endpoint_matches(entry, url)) {
                out.add(index, Deny, "providers.allowedEndpoints", "This API endpoint is not on the approved list.");
            }
        }
        let account = if internal || relayed { AccountType::Gateway } else { request.account };
        if rules.allowed_account_types.as_ref().is_some_and(|allowed| !allowed.contains(&account)) {
            out.add(
                index,
                Deny,
                "providers.allowedAccountTypes",
                if account == AccountType::Unknown {
                    "The provider does not report which kind of account this is, so it cannot be approved."
                } else {
                    "This kind of account is not approved."
                },
            );
        }
        if let Some(effect) = rules.personal_accounts {
            match account {
                AccountType::Personal => out.add(index, effect, "providers.personalAccounts", "Personal accounts are restricted."),
                AccountType::Unknown => out.add(
                    index,
                    effect,
                    "providers.personalAccounts",
                    "This account cannot be confirmed as an organization account.",
                ),
                _ => {}
            }
        }
        if let (true, Some(effect)) = (request.provider == "api:custom" && !internal && !relayed, rules.custom_providers) {
            out.add(index, effect, "providers.customProviders", "Custom API providers are restricted.");
        }
        if let (true, Some(effect)) = (local, rules.local_inference) {
            out.add(index, effect, "providers.localInference", "Local models are restricted.");
        }
        let external = !local && !internal;
        if let (true, Some(effect)) = (external, rules.external_processing) {
            out.add(index, effect, "providers.externalProcessing", "Sending content to external AI services is restricted.");
        }
        if rules.require_gateway && external && !relayed {
            out.add(index, Deny, "providers.requireGateway", "AI requests must go through your organization's gateway.");
        }

        if pattern::any(&doc.models.blocked, request.model) {
            out.add(index, Deny, "models.blocked", "This model is blocked.");
        }
        if let Some(allowed) = &doc.models.allowed {
            if request.model.trim().is_empty() {
                out.add(index, Deny, "models.allowed", "Choose a model. The provider's default model cannot be checked against the approved list.");
            } else if !pattern::any(allowed, request.model) {
                out.add(index, Deny, "models.allowed", "This model is not on the approved list.");
            }
        }
        if let (Some(limit), Some(tokens)) = (doc.models.max_context_tokens, request.context_tokens) {
            if tokens > u64::from(limit) {
                out.add(index, Deny, "models.maxContextTokens", format!("This request is larger than the {limit}-token limit."));
            }
        }
        if let (Some(limit), Some(tokens)) = (doc.models.max_output_tokens, request.output_tokens) {
            if tokens > u64::from(limit) {
                out.add(index, Deny, "models.maxOutputTokens", format!("The requested response is longer than the {limit}-token limit."));
            }
        }

        if external {
            if let (true, Some(effect)) = (request.images, doc.attachments.images) {
                out.add(index, effect, "attachments.images", "Sending images to AI providers is restricted.");
            }
            if let (true, Some(effect)) = (request.files, doc.attachments.files) {
                out.add(index, effect, "attachments.files", "Sending attached files to AI providers is restricted.");
            }
        }
        for rule in &rules.data_handling {
            if !ids.iter().any(|id| pattern::matches(&rule.provider, id)) {
                continue;
            }
            if rule.max_classification.is_some_and(|max| request.level > max) {
                out.add(index, Deny, "providers.dataHandling", format!("This provider may not receive {} content.", request.level.label()));
            }
            if let (true, Some(effect)) = (request.images, rule.images) {
                out.add(index, effect, "providers.dataHandling", "This provider may not receive images.");
            }
            if let (true, Some(effect)) = (request.files, rule.files) {
                out.add(index, effect, "providers.dataHandling", "This provider may not receive files.");
            }
        }
        if external && doc.classification.external_max.is_some_and(|max| request.level > max) {
            out.add(
                index,
                Deny,
                "classification.externalMax",
                format!("{} content may not leave the organization.", request.level.label()),
            );
        }
        for ceiling in &doc.classification.ceilings {
            let named = ids.iter().any(|id| pattern::matches(&ceiling.destination, id))
                || (!request.model.is_empty() && pattern::matches(&ceiling.destination, request.model));
            if named && request.level > ceiling.max {
                out.add(index, Deny, "classification.ceilings", format!("This destination may not receive {} content.", request.level.label()));
            }
        }
    }

    /// A connected CLI agent. `request.provider` must be `agent:<driver>`.
    pub fn agent(&self, driver: &str, mode: ApprovalCeiling, request: InferenceRequest<'_>) -> Decision {
        let rules = self.collect(|out| {
            for (index, layer) in self.layers.iter().enumerate() {
                let agents = &layer.document.agents;
                if pattern::any(&agents.blocked, driver) {
                    out.add(index, Effect::Deny, "agents.blocked", "This connected agent is blocked.");
                }
                if agents.allowed.as_ref().is_some_and(|allowed| !pattern::any(allowed, driver)) {
                    out.add(index, Effect::Deny, "agents.allowed", "This connected agent is not on the approved list.");
                }
                if pattern::any(&agents.accept_unenforced, driver) {
                    continue;
                }
                let gaps = agent_gaps(&layer.document, driver, mode);
                if !gaps.is_empty() {
                    out.add(
                        index,
                        Effect::Deny,
                        "agents.acceptUnenforced",
                        format!(
                            "This agent makes its own requests, and LM Code cannot enforce these rules on it: {}.",
                            gaps.join(", ")
                        ),
                    );
                }
            }
        });
        rules.and(self.inference(request))
    }

    /// Tool rules a connected agent has to enforce itself. The caller passes
    /// them to agents that support it.
    pub fn denied_categories(&self) -> Vec<ToolCategory> {
        let mut found: Vec<ToolCategory> = self
            .layers
            .iter()
            .flat_map(|layer| &layer.document.tools.categories)
            .filter(|(_, effect)| **effect != Effect::Allow)
            .map(|(category, _)| *category)
            .collect();
        found.sort_unstable();
        found.dedup();
        found
    }

    pub fn tool(&self, request: ToolRequest<'_>) -> Decision {
        let subject = format!("tool:{}", request.name);
        self.collect(|out| {
            for (index, layer) in self.layers.iter().enumerate() {
                let rules = &layer.document.tools;
                if let Some(effect) = rules.categories.get(&request.category) {
                    out.add(index, *effect, "tools.categories", restricted(request.category.label(), *effect));
                }
                match rules.max_access_mode {
                    Some(AccessCeiling::Ask) => {
                        out.add(index, Effect::Ask, "tools.maxAccessMode", "Every tool call needs your approval.");
                    }
                    Some(AccessCeiling::AutoApproveReads) if !request.trusted_read => {
                        out.add(index, Effect::Ask, "tools.maxAccessMode", "This tool call needs your approval.");
                    }
                    _ => {}
                }
                for rule in &rules.tools {
                    if pattern::matches(&rule.pattern, request.name) {
                        out.add(index, rule.effect, "tools.tools", restricted("this tool", rule.effect));
                    }
                }
                if let Some(command) = request.command {
                    for rule in &rules.commands {
                        if command_matches(&rule.pattern, command) {
                            out.add(index, rule.effect, "tools.commands", restricted("this command", rule.effect));
                        }
                    }
                }
                for host in request.hosts {
                    if rules.blocked_hosts.iter().any(|entry| pattern::host(entry, host)) {
                        out.add(index, Effect::Deny, "tools.blockedHosts", format!("Access to {host} is blocked."));
                    }
                    if rules.allowed_hosts.as_ref().is_some_and(|allowed| !allowed.iter().any(|entry| pattern::host(entry, host))) {
                        out.add(index, Effect::Deny, "tools.allowedHosts", format!("{host} is not on the approved list of sites."));
                    }
                }
                if let (Some(allowed), Some((name, url))) = (&rules.allowed_connectors, request.connector) {
                    let ok = allowed.iter().any(|entry| {
                        pattern::matches(entry, name) || (!url.is_empty() && pattern::endpoint_matches(entry, url))
                    });
                    if !ok {
                        out.add(index, Effect::Deny, "tools.allowedConnectors", "This connector is not on the approved list.");
                    }
                }
                if let (Some(allowed), Some(name)) = (&rules.allowed_plugins, request.plugin) {
                    if !pattern::any(allowed, name) {
                        out.add(index, Effect::Deny, "tools.allowedPlugins", "This plugin is not on the approved list.");
                    }
                }
                if let (Some(allowed), Some(name)) = (&rules.allowed_skills, request.skill) {
                    if !pattern::any(allowed, name) {
                        out.add(index, Effect::Deny, "tools.allowedSkills", "This skill is not on the approved list.");
                    }
                }
                for ceiling in &layer.document.classification.ceilings {
                    let connector = request.connector.is_some_and(|(name, _)| {
                        pattern::matches(&ceiling.destination, &format!("connector:{name}"))
                    });
                    if (connector || pattern::matches(&ceiling.destination, &subject)) && request.level > ceiling.max {
                        out.add(index, Effect::Deny, "classification.ceilings", format!("This tool may not receive {} content.", request.level.label()));
                    }
                }
                // Connectors and web tools carry content out of the organization.
                let leaves = match request.connector {
                    Some((_, url)) => !pattern::is_loopback(url) && !self.internal(index, url),
                    None => request.category == ToolCategory::Network,
                };
                if leaves && layer.document.classification.external_max.is_some_and(|max| request.level > max) {
                    out.add(index, Effect::Deny, "classification.externalMax", format!("{} content may not leave the organization.", request.level.label()));
                }
            }
            let access = match request.access {
                PathAccess::Read => Access::Read,
                PathAccess::Write => Access::Write,
            };
            let command_paths = request.command.map(paths::command_paths).unwrap_or_default();
            for path in request.paths.iter().chain(&command_paths) {
                for found in paths::protections(&self.layers, path, access) {
                    out.add(found.layer, found.effect, &found.rule, format!("Access to {} is restricted.", found.what));
                }
            }
        })
    }

    pub fn path(&self, path: &str, access: Access) -> Decision {
        self.collect(|out| {
            for found in paths::protections(&self.layers, path, access) {
                out.add(found.layer, found.effect, &found.rule, format!("Access to {} is restricted.", found.what));
            }
        })
    }

    /// A feature the user starts directly, such as the terminal or an export.
    pub fn category(&self, category: ToolCategory) -> Decision {
        self.collect(|out| {
            for (index, layer) in self.layers.iter().enumerate() {
                if let Some(effect) = layer.document.tools.categories.get(&category) {
                    out.add(index, *effect, "tools.categories", restricted(category.label(), *effect));
                }
            }
        })
    }

    pub fn classify(&self, subject: Subject<'_>) -> Level {
        classify::classify(&self.layers, subject)
    }

    fn min<T: Ord>(&self, f: impl Fn(&PolicyDocument) -> Option<T>) -> Option<T> {
        self.layers.iter().filter_map(|layer| f(&layer.document)).min()
    }
    fn max<T: Ord>(&self, f: impl Fn(&PolicyDocument) -> Option<T>) -> Option<T> {
        self.layers.iter().filter_map(|layer| f(&layer.document)).max()
    }

    pub fn access_ceiling(&self) -> Option<AccessCeiling> {
        self.min(|doc| doc.tools.max_access_mode)
    }
    pub fn max_context_tokens(&self) -> Option<u32> {
        self.min(|doc| doc.models.max_context_tokens)
    }
    pub fn max_output_tokens(&self) -> Option<u32> {
        self.min(|doc| doc.models.max_output_tokens)
    }
    pub fn max_offline_hours(&self) -> Option<u32> {
        self.min(|doc| doc.offline.max_age_hours)
    }
    pub fn when_expired(&self) -> ExpiredBehavior {
        self.max(|doc| doc.offline.when_expired).unwrap_or(ExpiredBehavior::BlockExternal)
    }
    pub fn fallback(&self) -> Effect {
        // Rerouting a request changes who processes it, so it is opt-in.
        self.max(|doc| doc.providers.fallback).unwrap_or(Effect::Deny)
    }
    pub fn unmeasured_providers(&self) -> Effect {
        self.max(|doc| doc.spending.unmeasured_providers).unwrap_or_default()
    }
    pub fn without_budget_check(&self) -> Effect {
        self.max(|doc| doc.spending.without_budget_check).unwrap_or_default()
    }
    pub fn allow_leave(&self) -> bool {
        self.max(|doc| doc.device.allow_leave).unwrap_or_default() == Effect::Allow
    }
    pub fn audit_required(&self) -> bool {
        self.layers.iter().any(|layer| layer.document.audit.required)
    }
    pub fn min_app_version(&self) -> Option<String> {
        self.layers
            .iter()
            .filter_map(|layer| layer.document.device.min_app_version.clone())
            .max_by_key(|version| parse_version(version).unwrap_or_default())
    }

    /// The widest agent approval mode every layer accepts.
    pub fn approval_ceiling(&self) -> ApprovalCeiling {
        let agents = self.min(|doc| doc.agents.max_approval_mode);
        // The conversation ceiling applies to agents too.
        let access = self.access_ceiling().map(|ceiling| match ceiling {
            AccessCeiling::FullAccess => ApprovalCeiling::FullAuto,
            _ => ApprovalCeiling::Ask,
        });
        agents.into_iter().chain(access).min().unwrap_or(ApprovalCeiling::FullAuto)
    }
}

fn restricted(what: &str, effect: Effect) -> String {
    let mut what = what.to_string();
    if let Some(first) = what.get_mut(0..1) {
        first.make_ascii_uppercase();
    }
    match effect {
        Effect::Ask => format!("{what}: your approval is required."),
        _ => format!("{what}: not allowed."),
    }
}

/// Rules an agent process would have to enforce by itself and does not.
fn agent_gaps(doc: &PolicyDocument, driver: &str, mode: ApprovalCeiling) -> Vec<String> {
    let mut gaps = Vec::new();
    if doc.dlp.requires_inspection() {
        gaps.push("content inspection".to_string());
    }
    let protects = doc.files.groups.values().any(|effect| *effect != Effect::Allow) || !doc.files.protected.is_empty();
    if protects {
        gaps.push("protected files".into());
    }
    for (category, effect) in &doc.tools.categories {
        if *effect == Effect::Allow
            // These never run inside an agent process LM Code starts.
            || matches!(category, ToolCategory::Terminal | ToolCategory::WorkspaceExport | ToolCategory::ScheduledTask
                | ToolCategory::LiveVoice | ToolCategory::Hook | ToolCategory::Plugin | ToolCategory::CustomCommand)
        {
            continue;
        }
        // An approval prompt is enforced by starting the agent in ask mode.
        let asked = *effect == Effect::Ask && mode <= ApprovalCeiling::Ask;
        if !asked && !agent_enforces(driver, *category, mode) {
            gaps.push(category.label().to_string());
        }
    }
    if doc.tools.commands.iter().any(|rule| rule.effect != Effect::Allow) {
        gaps.push("command rules".into());
    }
    if doc.tools.allowed_hosts.is_some() || !doc.tools.blocked_hosts.is_empty() {
        gaps.push("site rules".into());
    }
    if doc.tools.allowed_connectors.is_some() {
        gaps.push("the approved connector list".into());
    }
    if doc.models.max_context_tokens.is_some() || doc.models.max_output_tokens.is_some() {
        gaps.push("token limits".into());
    }
    let content_labels = doc.classification.rules.iter().any(|rule| {
        matches!(rule.by, ClassifyBy::Path | ClassifyBy::FileType | ClassifyBy::Detector)
            && doc.classification.external_max.is_some_and(|max| rule.level > max)
    });
    if content_labels {
        gaps.push("classified files".into());
    }
    gaps
}

/// A command rule covers the whole line and each command inside it, so
/// `cd x && curl …` is still caught by a `curl *` rule.
pub fn command_matches(rule: &str, command: &str) -> bool {
    let bare = rule.strip_suffix(" *");
    let hit = |text: &str| {
        let text = text.trim();
        !text.is_empty() && (pattern::matches(rule, text) || bare.is_some_and(|bare| pattern::matches(bare, text)))
    };
    hit(command)
        || command
            .split(['\n', ';', '|', '&', '(', ')', '`'])
            .map(|part| part.trim().trim_start_matches("$").trim())
            .any(|part| {
                hit(part)
                    || part
                        .split_once(' ')
                        .filter(|(first, _)| matches!(*first, "sudo" | "env" | "exec" | "nohup" | "time" | "xargs"))
                        .is_some_and(|(_, rest)| hit(rest))
            })
}

/// Compare dotted versions numerically. Pre-release suffixes are ignored.
pub fn parse_version(version: &str) -> Option<(u32, u32, u32)> {
    let core = version.trim().trim_start_matches('v').split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next().unwrap_or("0").parse().ok()?;
    let patch = parts.next().unwrap_or("0").parse().ok()?;
    parts.next().is_none().then_some((major, minor, patch))
}

#[cfg(test)]
#[path = "evaluate_tests.rs"]
mod tests;
