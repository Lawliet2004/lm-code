//! Tools for policy authors: conflicts, comparison and simulation.

use crate::evaluate::{Decision, EffectivePolicy, InferenceRequest, PathAccess, ToolRequest};
use crate::classify::Level;
use crate::policy::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Severity {
    /// Nothing can satisfy the combination.
    Error,
    /// A setting that has no effect, or probably not the intended one.
    Warning,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub severity: Severity,
    pub setting: String,
    pub message: String,
    /// Names of the policies involved.
    pub policies: Vec<String>,
}

/// Combinations that surprise people. The result of evaluation is defined in
/// every case: the most restrictive policy wins.
pub fn conflicts(policy: &EffectivePolicy) -> Vec<Conflict> {
    let layers = &policy.layers;
    let mut out = Vec::new();
    let mut push = |severity, setting: &str, message: String, policies: Vec<&PolicyLayer>| {
        out.push(Conflict {
            severity,
            setting: setting.into(),
            message,
            policies: policies.into_iter().map(|layer| layer.name.clone()).collect(),
        })
    };

    // An allow that another policy overrides has no effect.
    for (index, layer) in layers.iter().enumerate() {
        for (category, effect) in &layer.document.tools.categories {
            let stricter = layers.iter().enumerate().find(|(other, candidate)| {
                *other != index && candidate.document.tools.categories.get(category).is_some_and(|value| value > effect)
            });
            if let (Effect::Allow, Some((_, other))) = (effect, stricter) {
                push(
                    Severity::Warning,
                    "tools.categories",
                    format!("\"{}\" allows {}, but \"{}\" is stricter. The stricter setting applies.", layer.name, category.label(), other.name),
                    vec![layer, other],
                );
            }
        }
    }

    // Allow lists with nothing in common block everything.
    type Pick = fn(&PolicyDocument) -> Option<&Vec<String>>;
    let lists: [(&str, &str, Pick); 8] = [
        ("providers.allowed", "AI provider", |d| d.providers.allowed.as_ref()),
        ("providers.allowedEndpoints", "API endpoint", |d| d.providers.allowed_endpoints.as_ref()),
        ("models.allowed", "model", |d| d.models.allowed.as_ref()),
        ("agents.allowed", "connected agent", |d| d.agents.allowed.as_ref()),
        ("tools.allowedHosts", "site", |d| d.tools.allowed_hosts.as_ref()),
        ("tools.allowedConnectors", "connector", |d| d.tools.allowed_connectors.as_ref()),
        ("tools.allowedPlugins", "plugin", |d| d.tools.allowed_plugins.as_ref()),
        ("tools.allowedSkills", "skill", |d| d.tools.allowed_skills.as_ref()),
    ];
    for (setting, noun, pick) in lists {
        let present: Vec<&PolicyLayer> = layers.iter().filter(|layer| pick(&layer.document).is_some()).collect();
        for (index, left) in present.iter().enumerate() {
            for right in &present[index + 1..] {
                let (Some(a), Some(b)) = (pick(&left.document), pick(&right.document)) else { continue };
                if a.is_empty() || b.is_empty() {
                    continue;
                }
                let overlap = a.iter().any(|x| b.iter().any(|y| crate::pattern::matches(x, y) || crate::pattern::matches(y, x)));
                if !overlap {
                    push(
                        Severity::Error,
                        setting,
                        format!("No {noun} is approved by both \"{}\" and \"{}\", so every {noun} is refused.", left.name, right.name),
                        vec![left, right],
                    );
                }
            }
        }
        for layer in &present {
            if pick(&layer.document).is_some_and(Vec::is_empty) {
                push(Severity::Warning, setting, format!("\"{}\" has an empty approved list, so every {noun} is refused.", layer.name), vec![layer]);
            }
        }
    }

    for layer in layers {
        let doc = &layer.document;
        for (setting, allowed, blocked) in [
            ("providers", doc.providers.allowed.as_ref(), &doc.providers.blocked),
            ("models", doc.models.allowed.as_ref(), &doc.models.blocked),
            ("agents", doc.agents.allowed.as_ref(), &doc.agents.blocked),
        ] {
            for entry in allowed.into_iter().flatten() {
                if crate::pattern::any(blocked, entry) {
                    push(Severity::Warning, setting, format!("\"{entry}\" is both approved and blocked in \"{}\". It stays blocked.", layer.name), vec![layer]);
                }
            }
        }
        let gateways = layers
            .iter()
            .any(|other| (other.scope <= Scope::Organization || std::ptr::eq(other, layer)) && !other.document.providers.internal_gateways.is_empty());
        if doc.providers.require_gateway && !gateways {
            push(Severity::Error, "providers.requireGateway", format!("\"{}\" requires a gateway, but no gateway is defined. Every request is refused.", layer.name), vec![layer]);
        }
        if layer.scope > Scope::Organization && !doc.providers.internal_gateways.is_empty() {
            push(
                Severity::Warning,
                "providers.internalGateways",
                format!("Gateways in \"{}\" only count for that policy. Define them at organization level.", layer.name),
                vec![layer],
            );
        }
        let shell_open = !doc.tools.categories.contains_key(&ToolCategory::Shell);
        let protects = doc.files.groups.values().any(|effect| *effect == Effect::Deny);
        let shell_closed = layers.iter().any(|other| other.document.tools.categories.get(&ToolCategory::Shell).is_some_and(|e| *e != Effect::Allow));
        if protects && shell_open && !shell_closed {
            push(
                Severity::Warning,
                "files.groups",
                format!("\"{}\" protects files but leaves shell commands open. A command can still reach a protected file indirectly.", layer.name),
                vec![layer],
            );
        }
    }
    out
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    /// Dotted path, for example `tools.categories.shell`.
    pub setting: String,
    pub before: Option<Value>,
    pub after: Option<Value>,
}

/// Setting-level differences between two documents.
pub fn diff(before: &PolicyDocument, after: &PolicyDocument) -> Vec<Change> {
    fn walk(path: &str, before: Option<&Value>, after: Option<&Value>, out: &mut Vec<Change>) {
        if before == after {
            return;
        }
        let object = |value: Option<&Value>| value.is_none_or(Value::is_object);
        if object(before) && object(after) {
            let keys: std::collections::BTreeSet<&String> = [before, after].into_iter().flatten().filter_map(Value::as_object).flat_map(|map| map.keys()).collect();
            for key in keys {
                let path = if path.is_empty() { key.clone() } else { format!("{path}.{key}") };
                walk(&path, before.and_then(|v| v.get(key)), after.and_then(|v| v.get(key)), out);
            }
        } else {
            out.push(Change { setting: path.into(), before: before.cloned(), after: after.cloned() });
        }
    }
    let mut out = Vec::new();
    let (before, after) = (serde_json::to_value(before).ok(), serde_json::to_value(after).ok());
    walk("", before.as_ref(), after.as_ref(), &mut out);
    out
}

/// A question an administrator asks before publishing.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "kind")]
pub enum Scenario {
    Inference {
        /// `api`, `local` or `agent`, or a full identifier such as `api:openai`.
        provider: String,
        #[serde(default)]
        endpoint: Option<String>,
        #[serde(default)]
        model: String,
        #[serde(default)]
        account: Option<AccountType>,
        #[serde(default)]
        level: Option<Level>,
        #[serde(default)]
        images: bool,
        #[serde(default)]
        files: bool,
        #[serde(default)]
        context_tokens: Option<u64>,
        #[serde(default)]
        output_tokens: Option<u64>,
    },
    Tool {
        name: String,
        category: ToolCategory,
        #[serde(default)]
        command: Option<String>,
        #[serde(default)]
        host: Option<String>,
        #[serde(default)]
        connector: Option<String>,
        #[serde(default)]
        path: Option<String>,
        #[serde(default)]
        write: bool,
        #[serde(default)]
        level: Option<Level>,
    },
    /// Scan sample text. Use synthetic text: the sample is not stored.
    Content { text: String },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioResult {
    pub decision: Decision,
    pub explanation: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inspection: Option<crate::dlp::Report>,
}

pub fn simulate(policy: &EffectivePolicy, scenario: &Scenario) -> Result<ScenarioResult, String> {
    let mut inspection = None;
    let decision = match scenario {
        Scenario::Inference { provider, endpoint, model, account, level, images, files, context_tokens, output_tokens } => {
            let id = match (provider.as_str(), endpoint) {
                ("api", Some(url)) => crate::evaluate::api_provider_id(url).to_string(),
                _ => provider.clone(),
            };
            let request = InferenceRequest {
                provider: &id,
                endpoint: endpoint.as_deref(),
                account: account.unwrap_or(if id == "local" { AccountType::Local } else if id.starts_with("agent:") { AccountType::Unknown } else { AccountType::ApiKey }),
                model,
                images: *images,
                files: *files,
                context_tokens: *context_tokens,
                output_tokens: *output_tokens,
                level: level.unwrap_or_default(),
                route: crate::evaluate::Route::Direct,
            };
            match id.strip_prefix("agent:") {
                Some(driver) => policy.agent(driver, policy.approval_ceiling(), request),
                None => policy.inference(request),
            }
        }
        Scenario::Tool { name, category, command, host, connector, path, write, level } => {
            let hosts: Vec<String> = host.iter().cloned().collect();
            let paths: Vec<String> = path.iter().cloned().collect();
            policy.tool(ToolRequest {
                name,
                category: *category,
                command: command.as_deref(),
                hosts: &hosts,
                connector: connector.as_deref().map(|name| (name, "")),
                plugin: None,
                skill: None,
                paths: &paths,
                access: if *write { PathAccess::Write } else { PathAccess::Read },
                trusted_read: false,
                level: level.unwrap_or_default(),
            })
        }
        Scenario::Content { text } => {
            let report = crate::dlp::Scanner::new(&policy.layers)?.scan(text);
            let effect = report.action.effect();
            inspection = Some(report);
            Decision { effect, reasons: Vec::new() }
        }
    };
    Ok(ScenarioResult {
        explanation: match &inspection {
            Some(report) if !report.findings.is_empty() || !report.opaque.is_empty() => {
                format!("Found {}. Action: {}.", report.describe(), report.action.as_str())
            }
            Some(_) => "Nothing sensitive was found.".into(),
            None => decision.explain(),
        },
        decision,
        inspection,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn layer(scope: Scope, name: &str, document: Value) -> PolicyLayer {
        let mut document = document;
        document["schema"] = json!(POLICY_SCHEMA);
        PolicyLayer { policy_id: name.into(), name: name.into(), version: 1, scope, scope_id: None, document: PolicyDocument::parse(&document).unwrap() }
    }

    #[test]
    fn contradictions_and_ineffective_settings_are_reported() {
        let policy = EffectivePolicy::new(vec![
            layer(Scope::Organization, "Org", json!({"models": {"allowed": ["gpt-*"]}, "tools": {"categories": {"browser": "deny"}}})),
            layer(Scope::Team, "Team", json!({"models": {"allowed": ["claude-*"], "blocked": ["claude-*"]}, "tools": {"categories": {"browser": "allow"}}, "providers": {"requireGateway": true}})),
        ]);
        let found = conflicts(&policy);
        let has = |severity, setting: &str| found.iter().any(|c| c.severity == severity && c.setting == setting);
        assert!(has(Severity::Error, "models.allowed"), "{found:?}");
        assert!(has(Severity::Warning, "tools.categories"));
        assert!(has(Severity::Warning, "models"));
        assert!(has(Severity::Error, "providers.requireGateway"));
        let fine = EffectivePolicy::new(vec![
            layer(Scope::Organization, "Org", json!({"models": {"allowed": ["gpt-*"]}})),
            layer(Scope::Team, "Team", json!({"models": {"allowed": ["gpt-5-mini"]}})),
        ]);
        assert_eq!(conflicts(&fine), vec![]);
    }

    #[test]
    fn diff_names_single_settings() {
        let a = layer(Scope::Organization, "a", json!({"tools": {"categories": {"shell": "ask"}}, "models": {"maxOutputTokens": 10}})).document;
        let b = layer(Scope::Organization, "b", json!({"tools": {"categories": {"shell": "deny", "code": "deny"}}, "models": {"maxOutputTokens": 10}})).document;
        let changes = diff(&a, &b);
        let settings: Vec<&str> = changes.iter().map(|c| c.setting.as_str()).collect();
        assert_eq!(settings, ["tools.categories.code", "tools.categories.shell"]);
        assert_eq!(changes[1].before, Some(json!("ask")));
        assert!(diff(&a, &a).is_empty());
    }

    #[test]
    fn simulation_matches_enforcement_and_never_echoes_the_sample() {
        let policy = EffectivePolicy::new(vec![layer(Scope::Organization, "Org", json!({"providers": {"allowed": ["api:openai"]}, "dlp": {"detectors": {"password": "block"}}}))]);
        let run = |value: Value| simulate(&policy, &serde_json::from_value(value).unwrap()).unwrap();
        assert!(run(json!({"kind": "inference", "provider": "api", "endpoint": "https://api.anthropic.com", "model": "x"})).decision.denied());
        assert!(run(json!({"kind": "inference", "provider": "api", "endpoint": "https://api.openai.com/v1", "model": "x"})).decision.allowed());
        let content = run(json!({"kind": "content", "text": "password: hunter2hunter2"}));
        assert!(content.decision.denied());
        assert!(!serde_json::to_string(&content).unwrap().contains("hunter2"));
    }
}
