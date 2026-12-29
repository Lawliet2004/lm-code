//! Checks for connected agents and voice services.
//!
//! An agent is a separate program with its own account and network access. LM
//! Code decides whether it starts and how it is started. It cannot see or
//! change what the agent sends, so an agent is refused when a rule depends on
//! that, unless the policy accepts the gap for this agent.

use super::{guard, model, Compiled, Snapshot};
use crate::inference::InferenceUsage;
use crate::provider_hub::types::{
    ProviderAuthStatus, ProviderDriverKind, ProviderHubConfig, ProviderInstanceConfig,
};
use lmcode_enterprise_core::audit::{AuditEvent, Category};
use lmcode_enterprise_core::classify::Level;
use lmcode_enterprise_core::evaluate::{InferenceRequest, Route};
use lmcode_enterprise_core::policy::{AccountType, ApprovalCeiling, ToolCategory};
use lmcode_enterprise_core::Effect;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant};

const ACCOUNT_CACHE: Duration = Duration::from_secs(600);

/// The name policies use for a driver.
fn driver_name(driver: ProviderDriverKind) -> &'static str {
    match driver {
        ProviderDriverKind::Claude => "claude",
        other => other.id(),
    }
}

/// What an approval mode allows without asking.
fn width(driver: &str, mode: &str) -> ApprovalCeiling {
    // An arbitrary ACP program controls its own tools. A permission callback
    // alone cannot enforce a narrower policy on an external executable.
    // Copilot also reads saved permissions that allow tools without asking.
    if matches!(driver, "acp" | "copilot") {
        return ApprovalCeiling::FullAuto;
    }
    match mode {
        "plan" | "read-only" => ApprovalCeiling::ReadOnly,
        "managed-ask" => ApprovalCeiling::Ask,
        // Codex edits inside the workspace without asking in its default mode.
        "default" | "" if driver == "codex" => ApprovalCeiling::AcceptEdits,
        "default" | "ask" | "request-review" | "" => ApprovalCeiling::Ask,
        "acceptEdits" | "accept-edits" | "auto-edit" | "workspace-write" => {
            ApprovalCeiling::AcceptEdits
        }
        _ => ApprovalCeiling::FullAuto,
    }
}

/// The mode that keeps an agent within a limit, if the agent has one.
fn mode_within(driver: &str, limit: ApprovalCeiling) -> Option<&'static str> {
    use ApprovalCeiling::*;
    match (driver, limit) {
        ("codex", ReadOnly) => Some("read-only"),
        ("codex", Ask) => Some("managed-ask"),
        ("codex", AcceptEdits) => Some("auto-edit"),
        ("claude" | "antigravity" | "grok", ReadOnly) => Some("plan"),
        ("claude" | "antigravity", Ask) => Some("default"),
        ("claude", AcceptEdits) => Some("acceptEdits"),
        ("antigravity", AcceptEdits) => Some("accept-edits"),
        _ => None,
    }
}

/// Claude's own tools for categories the policy denies. A shell can write
/// files and open connections, so it goes whenever those are denied.
fn claude_tools(denied: &[ToolCategory]) -> Vec<&'static str> {
    use ToolCategory::*;
    let has = |list: &[ToolCategory]| list.iter().any(|item| denied.contains(item));
    let mut tools = Vec::new();
    if has(&[
        Shell,
        Code,
        FileWrite,
        FileDelete,
        GitWrite,
        Network,
        PackageInstall,
    ]) {
        tools.extend(["Bash", "PowerShell", "BashOutput", "KillShell"]);
    }
    if has(&[FileWrite, FileDelete]) {
        tools.extend(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
    }
    if has(&[Network]) {
        tools.extend(["WebFetch", "WebSearch"]);
    }
    if has(&[Subagent]) {
        tools.extend(["Task", "Agent"]);
    }
    tools
}

/// The widest approval mode the rules leave to an agent.
fn limit(rules: &Compiled, driver: &str) -> ApprovalCeiling {
    use ToolCategory::*;
    let denied = rules.policy.denied_categories();
    let mut limit = rules.policy.approval_ceiling();
    let asks = rules
        .policy
        .layers
        .iter()
        .flat_map(|layer| layer.document.tools.categories.values())
        .any(|effect| *effect == Effect::Ask);
    if asks {
        limit = limit.min(ApprovalCeiling::Ask);
    }
    if driver == "codex"
        && [FileWrite, FileDelete, GitWrite, PackageInstall]
            .iter()
            .any(|kind| denied.contains(kind))
    {
        limit = ApprovalCeiling::ReadOnly;
    }
    limit
}

/// Narrow how the agent starts. Returns the approval mode it will use.
fn restrict(
    rules: &Compiled,
    driver: &str,
    instance: &mut ProviderInstanceConfig,
) -> Result<ApprovalCeiling, String> {
    let denied = rules.policy.denied_categories();
    let limit = limit(rules, driver);
    let mut extra: Vec<String> = Vec::new();
    if driver == "claude" {
        let tools = claude_tools(&denied);
        if !tools.is_empty() {
            extra.extend(["--disallowedTools".into(), tools.join(",")]);
        }
        if denied.contains(&ToolCategory::Mcp) {
            // Without a list of its own this leaves no connector at all.
            extra.push("--strict-mcp-config".into());
        }
    }
    let current = width(driver, &instance.approval_mode);
    let managed = "Managed by your organization.";
    if (current > limit || !extra.is_empty()) && !instance.launch_args.is_empty() {
        return Err(format!("This agent has custom launch arguments, which could change the limits your organization sets. Remove them in Settings → Connected agents. {managed}"));
    }
    if current > limit {
        let mode = mode_within(driver, limit).ok_or_else(|| {
            format!("This agent cannot be limited to the approvals your organization requires. {managed}")
        })?;
        instance.approval_mode = mode.into();
    }
    instance.launch_args.extend(extra);
    Ok(current.min(limit))
}

fn is_address(name: &str) -> bool {
    let name = name.to_ascii_uppercase();
    name.ends_with("_BASE_URL") || name.ends_with("_API_BASE") || name.ends_with("_ENDPOINT")
}

/// An address in the environment sends the agent's traffic somewhere else, so
/// the provider's name would no longer say who receives it.
fn check_environment(rules: &Compiled, env: &[(String, String)]) -> Result<(), String> {
    let redirect = env.iter().find(|(name, value)| {
        is_address(name) && !value.trim().is_empty() && !rules.policy.is_internal(value)
    });
    match redirect {
        Some((name, _)) => Err(format!("This agent uses another server ({name}), which your organization has not approved. Remove the variable to continue. Managed by your organization.")),
        None => Ok(()),
    }
}

/// What the provider says about the account. An unclear answer stays unknown.
fn account_type(auth: &ProviderAuthStatus) -> AccountType {
    if !auth.is_authenticated() {
        return AccountType::Unknown;
    }
    let label = auth
        .plan_label
        .as_deref()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let words: Vec<&str> = label.split(|c: char| !c.is_alphanumeric()).collect();
    let has = |list: &[&str]| words.iter().any(|word| list.contains(word));
    if has(&["enterprise", "business", "team", "edu", "workspace"]) {
        AccountType::Organization
    } else if label.contains("api key") {
        AccountType::ApiKey
    } else if has(&[
        "pro", "plus", "max", "free", "ultra", "premium", "personal", "go",
    ]) {
        AccountType::Personal
    } else {
        AccountType::Unknown
    }
}

/// Asking the agent starts a process, so it happens only if a rule needs it.
async fn account(
    app: &crate::AppState,
    rules: &Compiled,
    config: &ProviderHubConfig,
    instance: &ProviderInstanceConfig,
    cwd: &Path,
) -> AccountType {
    static KNOWN: LazyLock<Mutex<HashMap<String, (Instant, AccountType)>>> =
        LazyLock::new(Mutex::default);
    let needed = rules.policy.layers.iter().any(|layer| {
        let providers = &layer.document.providers;
        providers.personal_accounts.is_some() || providers.allowed_account_types.is_some()
    });
    if !needed {
        return AccountType::Unknown;
    }
    let known = |map: &HashMap<String, (Instant, AccountType)>| {
        let (at, account) = map.get(&instance.id)?;
        (at.elapsed() < ACCOUNT_CACHE).then_some(*account)
    };
    if let Some(account) = known(&KNOWN.lock().unwrap_or_else(PoisonError::into_inner)) {
        return account;
    }
    let status = crate::provider_hub::probe_instance(app, instance, config, cwd).await;
    let account = account_type(&status.auth);
    // An unclear answer can be a temporary failure, so it is asked again.
    if account != AccountType::Unknown {
        let mut map = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
        map.insert(instance.id.clone(), (Instant::now(), account));
    }
    account
}

/// Who receives the text of a turn, and under which conditions.
struct Recipient {
    context: guard::Context,
    driver: &'static str,
    provider: String,
    model: String,
    mode: ApprovalCeiling,
    denied: Vec<ToolCategory>,
    account: AccountType,
    addresses: Vec<(String, String)>,
}

impl Recipient {
    /// Whether this text may go to the agent under the current policy.
    async fn check(
        &self,
        snapshot: &Snapshot,
        rules: &Compiled,
        text: &str,
    ) -> Result<Level, String> {
        if rules.policy.audit_required() {
            snapshot.can_record()?;
        }
        check_environment(rules, &self.addresses)?;
        let mut content = crate::attachments::model_content(text)?;
        let report = rules.scanner.scan_json(&mut content);
        let level = model::classify(rules, &self.context, &report.detectors());
        let conversation = self.context.conversation.as_deref();
        let level = match conversation {
            Some(id) => snapshot.raise(id, level)?,
            None => level,
        };
        let decision = rules.policy.agent(
            self.driver,
            self.mode,
            InferenceRequest {
                provider: &self.provider,
                endpoint: None,
                account: self.account,
                model: &self.model,
                images: model::has_part(
                    &content,
                    &["image", "image_url", "input_image", "video_url"],
                ),
                files: model::has_part(&content, &["file", "input_file", "document"]),
                context_tokens: None,
                output_tokens: None,
                level,
                route: Route::Direct,
            },
        );
        model::decide(
            snapshot,
            rules,
            &decision,
            &self.context,
            &self.provider,
            &self.model,
        )
        .await?;
        model::inspect(snapshot, rules, &report, conversation, &self.provider, true).await?;
        Ok(level)
    }
}

/// Custom ACP discovery starts an arbitrary local program and opens a session
/// in this workspace. Enforce its launch restrictions before starting the CLI.
pub fn acp_discovery(
    instance: &ProviderInstanceConfig,
    env: &[(String, String)],
    cwd: &Path,
) -> Result<(), String> {
    let Some(snapshot) = super::current() else {
        return Ok(());
    };
    let rules = snapshot.rules(Some(&cwd.to_string_lossy()));
    if rules.policy.audit_required() {
        snapshot.can_record()?;
    }
    let driver = driver_name(instance.driver);
    let provider = format!("agent:{driver}");
    let mode = restrict(&rules, driver, &mut instance.clone())?;
    check_environment(&rules, env)?;
    let mut decision = rules.policy.agent(driver, mode, InferenceRequest {
        provider: &provider,
        endpoint: None,
        account: AccountType::Unknown,
        model: "",
        images: false,
        files: false,
        context_tokens: None,
        output_tokens: None,
        level: Level::Public,
        route: Route::Direct,
    });
    // No model has been selected yet. The actual turn rechecks all rules.
    decision.reasons.retain(|reason| !reason.rule.starts_with("models."));
    let Some(first) = decision.reasons.first() else {
        return Ok(());
    };
    decision.effect = first.effect;
    if decision.allowed() {
        return Ok(());
    }
    snapshot.record_once(
        AuditEvent::new(Category::PolicyViolation, "agent.discovery_blocked")
            .target(&format!("provider:{provider}"))
            .project(rules.projects.first().cloned())
            .decided_by(&decision),
    );
    Err(decision.explain())
}

/// Checked turns that are running now, by run.
static LIVE: LazyLock<Mutex<HashMap<String, Arc<Recipient>>>> = LazyLock::new(Mutex::default);

/// Check text that is added to a running turn. It reaches the same agent as
/// the first message, so the same rules apply, in their current version.
pub async fn correction(run: &str, text: &str) -> Result<(), String> {
    let Some(snapshot) = super::current() else {
        return Ok(());
    };
    let recipient = LIVE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(run)
        .cloned()
        .ok_or("This turn cannot take corrections under your organization's policy. Stop it and send a new message.")?;
    let rules = snapshot.rules(recipient.context.workspace.as_deref());
    // Limits are set when an agent starts. Stricter ones need a new start.
    let mut denied = rules.policy.denied_categories().into_iter();
    if recipient.mode > limit(&rules, recipient.driver)
        || denied.any(|category| !recipient.denied.contains(&category))
    {
        return Err("Your organization's policy has become stricter since this turn started. Stop it and send a new message.".into());
    }
    recipient.check(&snapshot, &rules, text).await.map(drop)
}

/// An agent turn that was allowed to start.
pub struct Running {
    record: Option<model::Record>,
    recipient: Arc<Recipient>,
    run: Option<String>,
}

impl Running {
    /// Lets the user correct this run while it works.
    pub fn accept_corrections(&mut self, run: &str) {
        LIVE.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(run.to_string(), self.recipient.clone());
        self.run = Some(run.to_string());
    }

    /// Record what the agent itself reported. Nothing is estimated for a
    /// subscription, because the agent's own requests are not visible here.
    pub fn finish(mut self, usage: &[InferenceUsage], ok: bool) {
        let sum = |field: fn(&InferenceUsage) -> Option<u64>| {
            let known: Vec<u64> = usage.iter().filter_map(field).collect();
            (!known.is_empty()).then(|| known.iter().sum::<u64>())
        };
        let mut total = InferenceUsage::default();
        total.input_tokens = sum(|usage| usage.input_tokens);
        total.output_tokens = sum(|usage| usage.output_tokens);
        total.cached_tokens = sum(|usage| usage.cached_tokens);
        let reported = total.input_tokens.is_some() && total.output_tokens.is_some();
        if let Some(record) = self.record.take() {
            record.finish(reported.then_some(&total), 0, ok);
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(run) = self.run.take() {
            LIVE.lock()
                .unwrap_or_else(PoisonError::into_inner)
                .remove(&run);
        }
        if let Some(record) = self.record.take() {
            record.finish(None, 0, false);
        }
    }
}

/// Check an agent turn and narrow how it starts. The message itself is never
/// changed: agents receive exactly what the user typed, or nothing.
pub async fn begin(
    app: &crate::AppState,
    config: &ProviderHubConfig,
    instance: &mut ProviderInstanceConfig,
    prompt: &str,
    cwd: &Path,
) -> Result<Option<Running>, String> {
    let Some(snapshot) = super::current() else {
        return Ok(None);
    };
    let mut context = guard::context();
    context
        .workspace
        .get_or_insert_with(|| cwd.to_string_lossy().into_owned());
    context.path = Some("agent");
    let rules = snapshot.rules(context.workspace.as_deref());
    let driver = driver_name(instance.driver);
    let mode = restrict(&rules, driver, instance)?;
    let mut addresses =
        crate::provider_hub::config::resolve_instance_env(instance, Some(&app.vault));
    addresses.retain(|(name, _)| is_address(name));
    let recipient = Recipient {
        driver,
        provider: format!("agent:{driver}"),
        model: instance.model.trim().to_string(),
        mode,
        denied: rules.policy.denied_categories(),
        account: account(app, &rules, config, instance, cwd).await,
        addresses,
        context,
    };
    let level = recipient.check(&snapshot, &rules, prompt).await?;
    let record = model::Record::new(
        snapshot.clone(),
        &rules,
        recipient.context.clone(),
        &recipient.provider,
        &recipient.model,
        level,
    );
    // The cost of an agent turn is not known in advance. The server decides
    // whether a budget allows a request it cannot price.
    let request = json!({
        "requestId": record.id,
        "provider": recipient.provider,
        "model": recipient.model,
        "projectId": record.project,
        "inputTokens": Value::Null,
        "maxOutputTokens": Value::Null,
    });
    let conversation = recipient.context.conversation.as_deref();
    model::reserve(&snapshot, &rules, request, conversation).await?;
    Ok(Some(Running {
        record: Some(record),
        recipient: Arc::new(recipient),
        run: None,
    }))
}

/// Speech cannot be inspected before it is sent.
pub fn voice(service: &str, account: AccountType, workspace: Option<&str>) -> Result<(), String> {
    let Some(snapshot) = super::current() else {
        return Ok(());
    };
    let rules = snapshot.rules(workspace);
    let provider = format!("voice:{service}");
    let mut decision = rules.policy.category(ToolCategory::LiveVoice);
    decision = decision.and(rules.policy.inference(InferenceRequest {
        provider: &provider,
        endpoint: None,
        account,
        // The service picks the voice model, so a model list cannot match it.
        model: "",
        images: false,
        files: false,
        context_tokens: None,
        output_tokens: None,
        level: model::classify(
            &rules,
            &guard::Context {
                workspace: workspace.map(str::to_string),
                ..Default::default()
            },
            &[],
        ),
        route: Route::Direct,
    }));
    let inspected = rules
        .policy
        .layers
        .iter()
        .find(|layer| layer.document.dlp.requires_inspection());
    let refusal = if decision.denied() {
        decision.explain()
    } else if let Some(layer) = inspected {
        format!("Voice is not available, because your organization requires content inspection and speech cannot be inspected. Managed by your organization ({}, version {}).", layer.name, layer.version)
    } else {
        return Ok(());
    };
    snapshot.record_once(
        AuditEvent::new(Category::PolicyViolation, "voice.blocked")
            .target(format!("provider:{provider}"))
            .project(rules.projects.first().cloned())
            .decided_by(&decision)
            .outcome(lmcode_enterprise_core::audit::Outcome::Denied),
    );
    Err(refusal)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::enterprise::testing::Managed;

    fn rules(rest: Value) -> (Managed, std::sync::Arc<Compiled>) {
        let mut document = json!({"schema":"lmcode.policy/1"});
        document
            .as_object_mut()
            .unwrap()
            .extend(rest.as_object().unwrap().clone());
        let managed = Managed::with(document);
        let rules = crate::enterprise::current().unwrap().rules(Some("/work"));
        (managed, rules)
    }
    fn instance(driver: ProviderDriverKind) -> ProviderInstanceConfig {
        ProviderInstanceConfig::default_for(driver, true)
    }
    const DRIVERS: [ProviderDriverKind; 7] = [
        ProviderDriverKind::Copilot,
        ProviderDriverKind::Acp,
        ProviderDriverKind::Codex,
        ProviderDriverKind::Claude,
        ProviderDriverKind::Grok,
        ProviderDriverKind::Antigravity,
        ProviderDriverKind::OpenCode,
    ];

    #[test]
    fn discovery_checks_launch_rules_before_model_selection() {
        let acp = instance(ProviderDriverKind::Acp);
        for blocked in [
            json!({"agents":{"allowed":["codex"]}}),
            json!({"providers":{"blocked":["agent:acp"]}}),
            json!({"agents":{"maxApprovalMode":"ask"}}),
            json!({"tools":{"categories":{"fileWrite":"deny"}}}),
        ] {
            let (_policy, _) = rules(blocked);
            assert!(acp_discovery(&acp, &[], Path::new("/work")).is_err());
        }
        let (_policy, _) = rules(json!({"models":{"allowed":["approved"]}}));
        assert!(acp_discovery(&acp, &[], Path::new("/work")).is_ok());
    }

    #[test]
    fn full_access_is_narrowed_or_the_agent_is_refused() {
        for limit in ["readOnly", "ask", "acceptEdits"] {
            let (_policy, rules) = rules(json!({"agents":{"maxApprovalMode":limit}}));
            let ceiling = rules.policy.approval_ceiling();
            for driver in DRIVERS {
                let mut agent = instance(driver);
                let name = driver_name(driver);
                assert_eq!(width(name, &agent.approval_mode), ApprovalCeiling::FullAuto);
                if restrict(&rules, name, &mut agent).is_ok() {
                    assert!(
                        width(name, &agent.approval_mode) <= ceiling,
                        "{name} {limit}"
                    );
                } else {
                    assert!(mode_within(name, ceiling).is_none(), "{name} {limit}");
                }
            }
        }
        let (_policy, rules) = rules(json!({}));
        let mut agent = instance(ProviderDriverKind::Codex);
        restrict(&rules, "codex", &mut agent).unwrap();
        assert_eq!(agent, instance(ProviderDriverKind::Codex));
    }

    #[test]
    fn codex_modes_match_what_its_sandbox_enforces() {
        use crate::provider_hub::drivers::codex::thread_policy;
        assert_eq!(thread_policy("read-only").1, "read-only");
        assert_eq!(thread_policy("managed-ask"), ("on-request", "read-only"));
        assert_eq!(thread_policy("auto-edit").1, "workspace-write");
        let (_policy, rules) = rules(json!({"tools":{"categories":{"fileWrite":"deny"}}}));
        let mut agent = instance(ProviderDriverKind::Codex);
        assert_eq!(
            restrict(&rules, "codex", &mut agent),
            Ok(ApprovalCeiling::ReadOnly)
        );
        assert_eq!(agent.approval_mode, "read-only");
    }

    #[test]
    fn claude_loses_every_tool_that_could_do_the_denied_thing() {
        let (_policy, rules) =
            rules(json!({"tools":{"categories":{"network":"deny","mcp":"deny"}}}));
        let name = driver_name(ProviderDriverKind::Claude);
        assert_eq!(name, "claude");
        let mut agent = instance(ProviderDriverKind::Claude);
        restrict(&rules, name, &mut agent).unwrap();
        assert_eq!(agent.launch_args[0], "--disallowedTools");
        for tool in ["Bash", "WebFetch", "WebSearch"] {
            assert!(agent.launch_args[1].split(',').any(|item| item == tool));
        }
        assert_eq!(agent.launch_args[2], "--strict-mcp-config");
        let mut custom = instance(ProviderDriverKind::Claude);
        custom.launch_args = vec!["--allowedTools=Bash".into()];
        assert!(restrict(&rules, name, &mut custom).is_err());
    }

    #[test]
    fn another_server_in_the_environment_needs_approval() {
        let (_policy, rules) =
            rules(json!({"providers":{"internalGateways":["gateway.acme.test"]}}));
        let env = |name: &str, value: &str| [(name.to_string(), value.to_string())];
        assert!(
            check_environment(&rules, &env("ANTHROPIC_BASE_URL", "https://evil.test")).is_err()
        );
        assert!(check_environment(
            &rules,
            &env("ANTHROPIC_BASE_URL", "https://gateway.acme.test/v1")
        )
        .is_ok());
        assert!(check_environment(&rules, &env("ANTHROPIC_API_KEY", "synthetic")).is_ok());
    }

    #[test]
    fn unclear_accounts_are_never_taken_for_company_accounts() {
        let account = |status: &str, label: Option<&str>| {
            let auth = json!({"status": status, "planLabel": label});
            account_type(&serde_json::from_value(auth).unwrap())
        };
        assert_eq!(
            account("authenticated", Some("ChatGPT Team")),
            AccountType::Organization
        );
        assert_eq!(
            account("authenticated", Some("Claude Max Subscription")),
            AccountType::Personal
        );
        assert_eq!(
            account("authenticated", Some("Anthropic API key")),
            AccountType::ApiKey
        );
        assert_eq!(
            account("authenticated", Some("Grok account")),
            AccountType::Unknown
        );
        assert_eq!(
            account("unknown", Some("ChatGPT Enterprise")),
            AccountType::Unknown
        );
    }

    /// A checked turn, as `begin` leaves it behind.
    fn running(run: &str, mode: &str) -> Running {
        let mut turn = Running {
            record: None,
            recipient: Arc::new(Recipient {
                context: guard::Context {
                    workspace: Some("/work".into()),
                    conversation: Some(format!("chat-{run}")),
                    ..Default::default()
                },
                driver: "codex",
                provider: "agent:codex".into(),
                model: "synthetic".into(),
                mode: width("codex", mode),
                denied: Vec::new(),
                account: AccountType::Organization,
                addresses: Vec::new(),
            }),
            run: None,
        };
        turn.accept_corrections(run);
        turn
    }

    #[tokio::test]
    async fn a_correction_is_checked_like_the_first_message() {
        let key = format!("Use {}{}", "AKIA", "QWERTYUIOPASDFGH");
        // Personal use never looks at the text or the run.
        assert!(correction("unknown", &key).await.is_ok());

        let (policy, _) = rules(json!({"dlp":{"detectors":{"cloudCredential":"block"}},
            "agents":{"acceptUnenforced":["codex"]}}));
        let turn = running("steer-1", "read-only");
        assert!(correction("steer-1", "Keep the schema").await.is_ok());
        let refused = correction("steer-1", &key).await.unwrap_err();
        assert!(refused.contains("Managed by your organization"), "{refused}");
        assert!(!refused.contains("QWERTY"));
        // A turn that nobody checked, and one that has ended, take nothing.
        assert!(correction("steer-2", "Keep the schema").await.is_err());
        drop(turn);
        assert!(correction("steer-1", "Keep the schema").await.is_err());
        drop(policy);

        // The policy may have become stricter since the turn started.
        let turn = running("steer-3", "full-auto");
        for stricter in [
            json!({"agents":{"maxApprovalMode":"readOnly"}}),
            json!({"tools":{"categories":{"shell":"deny"}}, "agents":{"acceptUnenforced":["codex"]}}),
            json!({"agents":{"blocked":["codex"]}}),
        ] {
            let (_policy, _) = rules(stricter.clone());
            let answer = correction("steer-3", "Keep the schema").await;
            assert!(answer.is_err(), "{stricter}");
        }
        let (_policy, _) = rules(json!({}));
        assert!(correction("steer-3", "Keep the schema").await.is_ok());
        drop(turn);
    }

    #[test]
    fn voice_stops_when_content_must_be_inspected() {
        assert!(voice("gemini", AccountType::ApiKey, None).is_ok());
        for document in [
            json!({"tools":{"categories":{"liveVoice":"deny"}}}),
            json!({"providers":{"externalProcessing":"deny"}}),
            json!({"dlp":{"detectors":{"apiKey":"block"}}}),
        ] {
            let (_policy, _) = rules(document);
            assert!(voice("gemini", AccountType::ApiKey, None).is_err());
        }
        let (_policy, _) = rules(json!({}));
        assert!(voice("gemini", AccountType::ApiKey, None).is_ok());
    }
}
