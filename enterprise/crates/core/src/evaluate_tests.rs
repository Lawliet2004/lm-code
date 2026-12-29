use super::*;
use crate::dlp::{Action, Detector, DlpRules};
use serde_json::json;

fn layer(scope: Scope, name: &str, document: serde_json::Value) -> PolicyLayer {
    let mut document = document;
    document["schema"] = json!(POLICY_SCHEMA);
    PolicyLayer {
        policy_id: name.into(),
        name: name.into(),
        version: 1,
        scope,
        scope_id: None,
        document: PolicyDocument::parse(&document).unwrap(),
    }
}

fn request<'a>(provider: &'a str, endpoint: Option<&'a str>, model: &'a str) -> InferenceRequest<'a> {
    InferenceRequest {
        provider,
        endpoint,
        account: AccountType::ApiKey,
        model,
        images: false,
        files: false,
        context_tokens: Some(1000),
        output_tokens: Some(100),
        level: Level::Internal,
        route: Route::Direct,
    }
}

fn tool(name: &str, category: ToolCategory) -> ToolRequest<'_> {
    ToolRequest {
        name,
        category,
        command: None,
        hosts: &[],
        connector: None,
        plugin: None,
        skill: None,
        paths: &[],
        access: PathAccess::Read,
        trusted_read: false,
        level: Level::Internal,
    }
}

#[test]
fn no_policy_allows_everything() {
    let policy = EffectivePolicy::default();
    assert!(policy.inference(request("api:openai", Some("https://api.openai.com/v1"), "gpt-5")).allowed());
    assert!(policy.agent("codex", ApprovalCeiling::FullAuto, request("agent:codex", None, "")).allowed());
    assert!(policy.tool(tool("local_execute_command", ToolCategory::Shell)).allowed());
}

#[test]
fn a_lower_layer_cannot_loosen_a_higher_one() {
    let policy = EffectivePolicy::new(vec![
        layer(Scope::Team, "team", json!({"providers": {"allowed": ["*"]}, "tools": {"categories": {"shell": "allow"}}})),
        layer(Scope::Organization, "org", json!({"providers": {"allowed": ["api:openai"]}, "tools": {"categories": {"shell": "deny"}}})),
    ]);
    let decision = policy.inference(request("api:anthropic", Some("https://api.anthropic.com"), "claude"));
    assert!(decision.denied());
    assert_eq!(decision.reasons[0].policy_name, "org");
    assert!(policy.tool(tool("local_execute_command", ToolCategory::Shell)).denied());
}

#[test]
fn a_lower_layer_can_add_restrictions() {
    let policy = EffectivePolicy::new(vec![
        layer(Scope::Organization, "org", json!({"models": {"allowed": ["gpt-*", "claude-*"], "maxOutputTokens": 8000}})),
        layer(Scope::Department, "finance", json!({"models": {"allowed": ["gpt-5-mini"], "maxOutputTokens": 2000}})),
    ]);
    assert!(policy.inference(request("api:openai", None, "gpt-5-mini")).allowed());
    let decision = policy.inference(request("api:openai", None, "gpt-5"));
    assert_eq!((decision.effect, decision.reasons[0].scope), (Effect::Deny, Scope::Department));
    assert_eq!(policy.max_output_tokens(), Some(2000));
    assert!(policy.inference(InferenceRequest { output_tokens: Some(3000), ..request("api:openai", None, "gpt-5-mini") }).denied());
}

#[test]
fn provider_identity_comes_from_the_endpoint_not_the_name() {
    assert_eq!(api_provider_id("https://api.openai.com/v1"), "api:openai");
    assert_eq!(api_provider_id("https://api.openai.com.evil.test/v1"), "api:custom");
    assert_eq!(api_provider_id("https://acme.openai.azure.com"), "api:azure-openai");
    assert_eq!(api_provider_id("http://127.0.0.1:11434/v1"), "local");
    assert_eq!(api_provider_id("not a url"), "api:custom");
}

#[test]
fn internal_ai_only_allows_the_gateway_and_nothing_external() {
    let policy = EffectivePolicy::new(vec![layer(
        Scope::Organization,
        "internal",
        json!({"providers": {"requireGateway": true, "externalProcessing": "deny", "internalGateways": ["https://ai.corp.example/gateway"], "localInference": "deny"}}),
    )]);
    assert!(policy.inference(request("api:custom", Some("https://ai.corp.example/gateway/v1"), "m")).allowed());
    assert!(policy.inference(request("api:custom", Some("https://ai.corp.example/other"), "m")).denied());
    assert!(policy.inference(request("api:openai", Some("https://api.openai.com/v1"), "m")).denied());
    assert!(policy.inference(request("local", Some("http://127.0.0.1:8080"), "m")).denied());
    assert!(policy.inference(request("agent:codex", None, "m")).denied());
}

#[test]
fn a_team_cannot_declare_its_own_host_internal_for_the_organization() {
    let policy = EffectivePolicy::new(vec![
        layer(Scope::Organization, "org", json!({"providers": {"externalProcessing": "deny"}})),
        layer(Scope::Team, "team", json!({"providers": {"internalGateways": ["evil.example"]}})),
    ]);
    assert!(policy.inference(request("api:custom", Some("https://evil.example/v1"), "m")).denied());
    assert!(!policy.is_internal("https://evil.example/v1"));
}

#[test]
fn unknown_accounts_are_treated_as_personal() {
    let policy = EffectivePolicy::new(vec![layer(Scope::Organization, "org", json!({"providers": {"personalAccounts": "deny"}}))]);
    for (account, denied) in [
        (AccountType::Personal, true),
        (AccountType::Unknown, true),
        (AccountType::Organization, false),
        (AccountType::ApiKey, false),
    ] {
        let decision = policy.inference(InferenceRequest { account, ..request("agent:claude", None, "sonnet") });
        assert_eq!(decision.denied(), denied, "{account:?}");
    }
}

#[test]
fn agents_are_refused_when_a_rule_cannot_be_enforced_on_them() {
    let inspect = json!({"dlp": {"detectors": {"apiKey": "block"}}});
    let policy = EffectivePolicy::new(vec![layer(Scope::Organization, "dlp", inspect.clone())]);
    let decision = policy.agent("codex", ApprovalCeiling::FullAuto, request("agent:codex", None, ""));
    assert!(decision.denied() && decision.explain().contains("content inspection"));

    let mut accepted = inspect;
    accepted["agents"] = json!({"acceptUnenforced": ["codex"]});
    let policy = EffectivePolicy::new(vec![layer(Scope::Organization, "dlp", accepted)]);
    assert!(policy.agent("codex", ApprovalCeiling::FullAuto, request("agent:codex", None, "")).allowed());
    assert!(policy.agent("gemini", ApprovalCeiling::FullAuto, request("agent:gemini", None, "")).denied());

    // Accepting a gap in one layer does not accept it for another layer.
    let policy = EffectivePolicy::new(vec![
        layer(Scope::Organization, "org", json!({"files": {"groups": {"envFiles": "deny"}}})),
        layer(Scope::Team, "team", json!({"agents": {"acceptUnenforced": ["*"]}})),
    ]);
    assert!(policy.agent("codex", ApprovalCeiling::FullAuto, request("agent:codex", None, "")).denied());
}

#[test]
fn native_agent_controls_count_only_where_they_are_passed() {
    let policy = EffectivePolicy::new(vec![layer(Scope::Organization, "org", json!({"tools": {"categories": {"shell": "deny", "network": "deny"}}}))]);
    assert!(policy.agent("claude", ApprovalCeiling::FullAuto, request("agent:claude", None, "")).allowed());
    assert!(policy.agent("codex", ApprovalCeiling::FullAuto, request("agent:codex", None, "")).denied());
    let read_only = EffectivePolicy::new(vec![layer(Scope::Organization, "ro", json!({"agents": {"maxApprovalMode": "readOnly"}, "tools": {"categories": {"fileWrite": "deny"}}}))]);
    assert_eq!(read_only.approval_ceiling(), ApprovalCeiling::ReadOnly);
    assert!(read_only.agent("codex", ApprovalCeiling::ReadOnly, request("agent:codex", None, "")).allowed());
    assert!(read_only.agent("codex", ApprovalCeiling::FullAuto, request("agent:codex", None, "")).denied());
}

#[test]
fn access_ceiling_forces_a_prompt_even_for_trusted_reads() {
    let policy = EffectivePolicy::new(vec![layer(Scope::Organization, "org", json!({"tools": {"maxAccessMode": "ask"}}))]);
    let read = ToolRequest { trusted_read: true, ..tool("workspace_read_file", ToolCategory::FileRead) };
    assert_eq!(policy.tool(read).effect, Effect::Ask);
    let policy = EffectivePolicy::new(vec![layer(Scope::Organization, "org", json!({"tools": {"maxAccessMode": "autoApproveReads"}}))]);
    assert_eq!(policy.tool(read).effect, Effect::Allow);
    assert_eq!(policy.tool(tool("local_execute_command", ToolCategory::Shell)).effect, Effect::Ask);
}

#[test]
fn command_rules_cover_chained_commands() {
    let policy = EffectivePolicy::new(vec![layer(Scope::Organization, "org", json!({"tools": {"commands": [{"pattern": "curl *", "effect": "deny"}, {"pattern": "git push*", "effect": "ask"}]}}))]);
    let run = |command| policy.tool(ToolRequest { command: Some(command), ..tool("local_execute_command", ToolCategory::Shell) }).effect;
    for command in ["curl https://x", "cd a && curl -s x", "echo $(curl x)", "sudo curl x", "ls\ncurl x", "curl"] {
        assert_eq!(run(command), Effect::Deny, "{command}");
    }
    assert_eq!(run("git push origin main"), Effect::Ask);
    assert_eq!(run("cargo test"), Effect::Allow);
}

#[test]
fn protected_files_apply_to_tools_and_shell_arguments() {
    let policy = EffectivePolicy::new(vec![layer(Scope::Organization, "org", json!({"files": {"groups": {"envFiles": "deny"}, "protected": [{"pattern": "payroll/**", "read": "ask", "write": "deny"}]}}))]);
    let paths = [".env.local".to_string()];
    assert!(policy.tool(ToolRequest { paths: &paths, ..tool("workspace_read_file", ToolCategory::FileRead) }).denied());
    assert!(policy.tool(ToolRequest { command: Some("cat .env"), ..tool("local_execute_command", ToolCategory::Shell) }).denied());
    assert_eq!(policy.path("payroll/june.csv", Access::Read).effect, Effect::Ask);
    assert_eq!(policy.path("payroll/june.csv", Access::Write).effect, Effect::Deny);
    assert!(policy.path("src/main.rs", Access::Write).allowed());
}

#[test]
fn hosts_and_connectors_follow_their_lists() {
    let policy = EffectivePolicy::new(vec![layer(Scope::Organization, "org", json!({"tools": {"allowedHosts": ["*.rust-lang.org"], "blockedHosts": ["play.rust-lang.org"], "allowedConnectors": ["github", "https://mcp.corp.example"]}}))]);
    let host = |name: &str| {
        let hosts = [name.to_string()];
        policy.tool(ToolRequest { hosts: &hosts, ..tool("web_fetch", ToolCategory::Network) }).effect
    };
    assert_eq!(host("doc.rust-lang.org"), Effect::Allow);
    assert_eq!(host("play.rust-lang.org"), Effect::Deny);
    assert_eq!(host("example.com"), Effect::Deny);
    let connector = |name, url| policy.tool(ToolRequest { connector: Some((name, url)), ..tool("x", ToolCategory::Mcp) }).effect;
    assert_eq!(connector("GitHub", "https://api.github.com/mcp"), Effect::Allow);
    assert_eq!(connector("internal", "https://mcp.corp.example/sse"), Effect::Allow);
    assert_eq!(connector("internal", "https://evil.example/mcp"), Effect::Deny);
}

#[test]
fn classification_limits_destinations_and_derived_content() {
    let policy = EffectivePolicy::new(vec![layer(
        Scope::Organization,
        "labels",
        json!({"classification": {
            "default": "internal", "externalMax": "internal",
            "rules": [
                {"by": "path", "value": "legal/**", "level": "restricted"},
                {"by": "fileType", "value": "xlsx", "level": "confidential"},
                {"by": "path", "value": "docs/public/**", "level": "public"},
                {"by": "detector", "value": "paymentCard", "level": "restricted"}
            ],
            "ceilings": [{"destination": "gpt-5-mini", "max": "public"}]
        }}),
    )]);
    let level = |path| policy.classify(Subject { path: Some(path), ..Default::default() });
    assert_eq!(level("legal/nda.md"), Level::Restricted);
    assert_eq!(level("a/b/report.XLSX"), Level::Confidential);
    assert_eq!(level("docs/public/readme.md"), Level::Public);
    assert_eq!(level("src/main.rs"), Level::Internal);
    assert_eq!(policy.classify(Subject { detectors: &["paymentCard".into()], ..Default::default() }), Level::Restricted);
    let send = |provider, endpoint, model, level| policy.inference(InferenceRequest { level, ..request(provider, endpoint, model) }).effect;
    assert_eq!(send("api:openai", None, "gpt-5", Level::Internal), Effect::Allow);
    assert_eq!(send("api:openai", None, "gpt-5", Level::Confidential), Effect::Deny);
    assert_eq!(send("local", Some("http://localhost:1"), "llama", Level::Restricted), Effect::Allow);
    assert_eq!(send("local", Some("http://localhost:1"), "gpt-5-mini", Level::Internal), Effect::Deny);
    let connector = ToolRequest { connector: Some(("crm", "https://crm.example")), level: Level::Restricted, ..tool("x", ToolCategory::Mcp) };
    assert!(policy.tool(connector).denied());
}

#[test]
fn the_gateway_satisfies_gateway_rules_but_not_content_rules() {
    let policy = EffectivePolicy::new(vec![layer(
        Scope::Organization,
        "gateway only",
        json!({"providers": {"allowed": ["gateway"], "requireGateway": true, "internalGateways": ["ai.acme.test"], "customProviders": "deny", "allowedEndpoints": ["ai.acme.test"], "allowedAccountTypes": ["gateway"]},
               "classification": {"externalMax": "internal"}}),
    )]);
    let send = |route, provider, level| policy.inference(InferenceRequest { route, level, ..request(provider, Some("https://api.openai.com/v1"), "m") }).effect;
    assert_eq!(send(Route::Direct, "api:openai", Level::Internal), Effect::Deny);
    assert_eq!(send(Route::RelayedOutside, "api:openai", Level::Internal), Effect::Allow);
    assert_eq!(send(Route::RelayedOutside, "api:custom", Level::Internal), Effect::Allow);
    assert_eq!(send(Route::RelayedOutside, "api:openai", Level::Confidential), Effect::Deny);
    assert_eq!(send(Route::RelayedInside, "api:custom", Level::Confidential), Effect::Allow);
    let blocked = EffectivePolicy::new(vec![layer(Scope::Organization, "b", json!({"providers": {"allowed": ["gateway"], "blocked": ["api:openai"]}}))]);
    assert!(blocked.inference(InferenceRequest { route: Route::RelayedOutside, ..request("api:openai", None, "m") }).denied());
}

#[test]
fn strictest_values_win_for_scalar_settings() {
    let policy = EffectivePolicy::new(vec![
        layer(Scope::Organization, "a", json!({"offline": {"maxAgeHours": 72, "whenExpired": "blockExternal"}, "device": {"minAppVersion": "0.9.10"}})),
        layer(Scope::Team, "b", json!({"offline": {"maxAgeHours": 24, "whenExpired": "blockAll"}, "device": {"minAppVersion": "0.10.0", "allowLeave": "deny"}, "audit": {"required": true}})),
    ]);
    assert_eq!(policy.max_offline_hours(), Some(24));
    assert_eq!(policy.when_expired(), ExpiredBehavior::BlockAll);
    assert_eq!(policy.min_app_version().as_deref(), Some("0.10.0"));
    assert!(policy.audit_required() && !policy.allow_leave());
    assert_eq!(policy.fallback(), Effect::Deny);
}

#[test]
fn unknown_settings_and_bad_values_are_rejected() {
    for bad in [
        json!({"schema": POLICY_SCHEMA, "tools": {"categoriez": {}}}),
        json!({"schema": "lmcode.policy/2"}),
        json!({"schema": POLICY_SCHEMA, "providers": {"allowed": [""]}}),
        json!({"schema": POLICY_SCHEMA, "offline": {"maxAgeHours": 0}}),
        json!({"schema": POLICY_SCHEMA, "device": {"minAppVersion": "latest"}}),
    ] {
        assert!(PolicyDocument::parse(&bad).is_err(), "{bad}");
    }
}

#[test]
fn inspection_is_only_mandatory_above_a_warning() {
    let warn = DlpRules { detectors: [(Detector::Email, Action::Warn)].into(), ..Default::default() };
    assert!(!warn.requires_inspection());
    let redact = DlpRules { detectors: [(Detector::Email, Action::Redact)].into(), ..Default::default() };
    assert!(redact.requires_inspection());
}
