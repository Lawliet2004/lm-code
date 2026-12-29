//! Starting points for common situations. They do not establish compliance
//! with any regulation.

use crate::policy::{PolicyDocument, POLICY_SCHEMA};
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    /// What to change before publishing.
    pub review: &'static str,
    pub document: PolicyDocument,
}

const CREDENTIALS_BLOCKED: &str = r#"{"apiKey":"block","accessToken":"block","privateKey":"block","password":"block","connectionString":"block","cloudCredential":"block","authHeader":"block","envSecret":"block"}"#;

fn detectors(extra: Value) -> Value {
    let mut base: Value = serde_json::from_str(CREDENTIALS_BLOCKED).unwrap_or_default();
    if let (Some(base), Some(extra)) = (base.as_object_mut(), extra.as_object()) {
        base.extend(extra.clone());
    }
    base
}

fn every_path_group() -> Value {
    json!({"envFiles":"deny","sshKeys":"deny","certificates":"deny","credentialFiles":"deny","cloudConfig":"deny","terraformState":"deny","databaseBackups":"deny","secretDirectories":"deny"})
}

/// `(id, name, description, what to review, document)`
fn definitions() -> Vec<(&'static str, &'static str, &'static str, &'static str, Value)> {
    vec![
        (
            "standard-enterprise",
            "Standard enterprise",
            "Redacts credentials, protects secret files and asks before risky tools run.",
            "Connected agents are refused, because LM Code cannot inspect their traffic. Add an agent to agents.acceptUnenforced to accept that.",
            json!({
                "providers": {"personalAccounts": "deny", "customProviders": "ask"},
                "tools": {"maxAccessMode": "autoApproveReads", "categories": {"fileDelete": "ask", "gitWrite": "ask", "computer": "deny", "packageInstall": "ask"}},
                "dlp": {"detectors": {"apiKey":"redact","accessToken":"redact","privateKey":"block","password":"redact","connectionString":"redact","cloudCredential":"redact","authHeader":"redact","envSecret":"redact","paymentCard":"block"}, "uninspectable": "warn"},
                "files": {"groups": {"envFiles":"deny","sshKeys":"deny","credentialFiles":"deny","cloudConfig":"deny","terraformState":"deny"}},
                "offline": {"maxAgeHours": 168, "whenExpired": "blockExternal"}
            }),
        ),
        (
            "restricted-development",
            "Restricted development",
            "Every tool call needs approval. Connectors, plugins, browser and desktop control are off.",
            "Add the approved providers and models for your teams.",
            json!({
                "providers": {"personalAccounts": "deny", "customProviders": "deny", "fallback": "deny"},
                "tools": {"maxAccessMode": "ask", "categories": {"browser":"deny","computer":"deny","mcp":"deny","plugin":"deny","customCommand":"deny","fileDelete":"deny","packageInstall":"deny","scheduledTask":"deny","workspaceExport":"ask","liveVoice":"deny","hook":"deny"}},
                "dlp": {"detectors": detectors(json!({})), "uninspectable": "confirm"},
                "files": {"groups": every_path_group()},
                "offline": {"maxAgeHours": 72, "whenExpired": "blockExternal"}
            }),
        ),
        (
            "financial-services",
            "Financial services",
            "Blocks card, bank and identity numbers, keeps confidential content internal and requires audit.",
            "Add your account and customer number formats under dlp.patterns, and your gateway under providers.internalGateways.",
            json!({
                "providers": {"personalAccounts": "deny", "customProviders": "deny", "fallback": "deny"},
                "tools": {"maxAccessMode": "autoApproveReads", "categories": {"computer":"deny","browser":"ask","mcp":"ask","workspaceExport":"ask","liveVoice":"deny","packageInstall":"ask","fileDelete":"ask","gitWrite":"ask"}},
                "dlp": {"detectors": detectors(json!({"paymentCard":"block","bankAccount":"block","nationalId":"block","email":"redact","phone":"redact"})), "uninspectable": "requireApproval"},
                "files": {"groups": every_path_group()},
                "classification": {"default": "internal", "externalMax": "internal", "rules": [{"by":"detector","value":"paymentCard","level":"restricted"},{"by":"detector","value":"bankAccount","level":"restricted"}]},
                "audit": {"required": true},
                "offline": {"maxAgeHours": 24, "whenExpired": "blockExternal"},
                "spending": {"unmeasuredProviders": "deny"}
            }),
        ),
        (
            "healthcare",
            "Healthcare organizations",
            "Blocks personal identifiers, images and unreadable files from external AI services.",
            "Add patient and record number formats under dlp.patterns. Name-like text is not detected.",
            json!({
                "providers": {"personalAccounts": "deny", "customProviders": "deny", "fallback": "deny"},
                "attachments": {"images": "deny", "files": "ask"},
                "tools": {"maxAccessMode": "autoApproveReads", "categories": {"computer":"deny","browser":"ask","mcp":"ask","workspaceExport":"ask","liveVoice":"deny","fileDelete":"ask"}},
                "dlp": {"detectors": detectors(json!({"nationalId":"block","email":"block","phone":"block","paymentCard":"block","bankAccount":"block"})), "uninspectable": "block"},
                "files": {"groups": every_path_group()},
                "classification": {"default": "internal", "externalMax": "internal", "rules": [{"by":"detector","value":"nationalId","level":"restricted"}]},
                "audit": {"required": true},
                "offline": {"maxAgeHours": 24, "whenExpired": "blockExternal"}
            }),
        ),
        (
            "internal-ai-only",
            "Internal AI only",
            "AI requests go to your gateway or to a model on the device. External services and agents are refused.",
            "Replace the example host in providers.internalGateways with your gateway.",
            json!({
                "providers": {"requireGateway": true, "externalProcessing": "deny", "personalAccounts": "deny", "internalGateways": ["https://ai-gateway.example.internal"], "fallback": "deny"},
                "agents": {"allowed": []},
                "tools": {"categories": {"liveVoice": "deny"}},
                "dlp": {"detectors": detectors(json!({}))},
                "files": {"groups": every_path_group()}
            }),
        ),
        (
            "offline-development",
            "Offline development",
            "Local models only. Web access, connectors and connected agents are off.",
            "LM Code does not isolate shell commands from the network. Deny shell and code if that matters.",
            json!({
                "providers": {"allowed": ["local"], "externalProcessing": "deny"},
                "agents": {"allowed": []},
                "tools": {"categories": {"network":"deny","browser":"deny","mcp":"deny","integration":"deny","liveVoice":"deny","packageInstall":"deny","plugin":"deny"}},
                "offline": {"maxAgeHours": 2160, "whenExpired": "blockExternal"}
            }),
        ),
        (
            "read-only-contractor",
            "Read-only contractors",
            "Can read and ask questions. Cannot change files, run commands or export work.",
            "Assign this policy to a contractor team, not to the whole organization.",
            json!({
                "providers": {"personalAccounts": "deny", "customProviders": "deny"},
                "agents": {"maxApprovalMode": "readOnly"},
                "tools": {"maxAccessMode": "autoApproveReads", "categories": {"terminal":"deny","shell":"deny","code":"deny","customCommand":"deny","fileWrite":"deny","fileDelete":"deny","gitWrite":"deny","browser":"deny","computer":"deny","mcp":"deny","plugin":"deny","scheduledTask":"deny","workspaceExport":"deny","integration":"deny","packageInstall":"deny","hook":"deny"}},
                "dlp": {"detectors": detectors(json!({})), "uninspectable": "block"},
                "files": {"groups": every_path_group()},
                "device": {"allowLeave": "deny"},
                "offline": {"maxAgeHours": 24, "whenExpired": "blockAll"}
            }),
        ),
    ]
}

pub fn all() -> Vec<Template> {
    definitions()
        .into_iter()
        .filter_map(|(id, name, description, review, mut document)| {
            document["schema"] = json!(POLICY_SCHEMA);
            Some(Template { id, name, description, review, document: PolicyDocument::parse(&document).ok()? })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_template_is_valid_and_consistent() {
        // A template that fails to parse would silently disappear.
        assert_eq!(all().len(), definitions().len());
        for template in all() {
            assert_eq!(template.document.validate(), vec![], "{}", template.id);
            let text = format!("{} {}", template.description, template.review).to_lowercase();
            for claim in ["compliant", "certified", "hipaa", "pci"] {
                assert!(!text.contains(claim), "{} claims {claim}", template.id);
            }
        }
    }
}
