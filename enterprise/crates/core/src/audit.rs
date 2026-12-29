//! Audit events and the hash chain that makes changes evident.

use crate::canonical;
use crate::policy::Effect;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Category {
    Authentication,
    Membership,
    Device,
    ModelUsage,
    ToolExecution,
    Permission,
    PolicyChange,
    PolicyViolation,
    Dlp,
    FileAccess,
    Connector,
    Administration,
    DataExport,
    ScheduledTask,
    Budget,
    Knowledge,
    Resource,
    Collaboration,
    Gateway,
}

impl Category {
    pub const ALL: [Category; 19] = [
        Self::Authentication, Self::Membership, Self::Device, Self::ModelUsage, Self::ToolExecution,
        Self::Permission, Self::PolicyChange, Self::PolicyViolation, Self::Dlp, Self::FileAccess,
        Self::Connector, Self::Administration, Self::DataExport, Self::ScheduledTask, Self::Budget,
        Self::Knowledge, Self::Resource, Self::Collaboration, Self::Gateway,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Authentication => "authentication",
            Self::Membership => "membership",
            Self::Device => "device",
            Self::ModelUsage => "modelUsage",
            Self::ToolExecution => "toolExecution",
            Self::Permission => "permission",
            Self::PolicyChange => "policyChange",
            Self::PolicyViolation => "policyViolation",
            Self::Dlp => "dlp",
            Self::FileAccess => "fileAccess",
            Self::Connector => "connector",
            Self::Administration => "administration",
            Self::DataExport => "dataExport",
            Self::ScheduledTask => "scheduledTask",
            Self::Budget => "budget",
            Self::Knowledge => "knowledge",
            Self::Resource => "resource",
            Self::Collaboration => "collaboration",
            Self::Gateway => "gateway",
        }
    }

    /// What a device may report. A device must not be able to write entries
    /// that look like server-side administration.
    pub fn from_device(self) -> bool {
        matches!(
            self,
            Self::ModelUsage | Self::ToolExecution | Self::Permission | Self::PolicyViolation | Self::Dlp
                | Self::FileAccess | Self::Connector | Self::DataExport | Self::ScheduledTask | Self::Budget
                | Self::Device | Self::Resource
        )
    }
}

/// What was decided. `none` marks events that record a fact.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    #[default]
    None,
    Allowed,
    Asked,
    Denied,
    Redacted,
}

impl Outcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Allowed => "allowed",
            Self::Asked => "asked",
            Self::Denied => "denied",
            Self::Redacted => "redacted",
        }
    }
}

impl From<Effect> for Outcome {
    fn from(effect: Effect) -> Self {
        match effect {
            Effect::Allow => Self::Allowed,
            Effect::Ask => Self::Asked,
            Effect::Deny => Self::Denied,
        }
    }
}

/// One event. Free text and content are not part of the shape, and `sanitize`
/// removes them from `metadata`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditEvent {
    pub id: uuid::Uuid,
    /// Milliseconds since the Unix epoch, from the clock of the source.
    pub occurred_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub category: Category,
    /// For example `policy.publish` or `model.request`.
    pub action: String,
    #[serde(default)]
    pub outcome: Outcome,
    /// `ok`, `failed` or `cancelled`, when something was executed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution: Option<String>,
    /// The kind and ID of the thing acted on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub policy_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub policy_version: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub metadata: Map<String, Value>,
}

/// Keys that may hold content or credentials. They are dropped even if a
/// caller adds them by mistake.
const FORBIDDEN_KEYS: [&str; 22] = [
    "content", "text", "prompt", "message", "messages", "body", "payload", "arguments", "args",
    "command", "output", "result", "response", "source", "code", "diff", "secret", "password",
    "token", "key", "credential", "authorization",
];
const MAX_STRING: usize = 256;

impl AuditEvent {
    pub fn new(category: Category, action: &str) -> Self {
        Self {
            id: uuid::Uuid::new_v4(),
            occurred_at: chrono::Utc::now().timestamp_millis(),
            project_id: None,
            category,
            action: action.into(),
            outcome: Outcome::None,
            execution: None,
            target: None,
            policy_id: None,
            policy_version: None,
            correlation_id: None,
            metadata: Map::new(),
        }
    }
    pub fn outcome(mut self, outcome: Outcome) -> Self {
        self.outcome = outcome;
        self
    }
    pub fn target(mut self, target: impl Into<String>) -> Self {
        self.target = Some(target.into());
        self
    }
    pub fn project(mut self, id: Option<String>) -> Self {
        self.project_id = id;
        self
    }
    pub fn execution(mut self, state: &str) -> Self {
        self.execution = Some(state.into());
        self
    }
    pub fn correlation(mut self, id: Option<String>) -> Self {
        self.correlation_id = id;
        self
    }
    pub fn with(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.metadata.insert(key.into(), value.into());
        self
    }
    /// Record the policy that decided.
    pub fn decided_by(mut self, decision: &crate::Decision) -> Self {
        self.outcome = decision.effect.into();
        if let Some(reason) = decision.reasons.first() {
            self.policy_id = Some(reason.policy_id.clone());
            self.policy_version = Some(reason.version);
            self.metadata.insert("rule".into(), reason.rule.clone().into());
            self.metadata.insert("policyName".into(), reason.policy_name.clone().into());
        }
        self
    }

    /// Bound every field and remove anything that could carry content.
    pub fn sanitize(mut self) -> Self {
        fn clip(text: &mut String) {
            text.retain(|c| !c.is_control());
            if text.len() > MAX_STRING {
                let mut end = MAX_STRING;
                while !text.is_char_boundary(end) {
                    end -= 1;
                }
                text.truncate(end);
                text.push('…');
            }
        }
        fn clean(value: &mut Value, depth: usize) {
            match value {
                Value::String(text) => clip(text),
                Value::Array(items) => {
                    items.truncate(50);
                    items.iter_mut().for_each(|item| clean(item, depth + 1));
                }
                Value::Object(map) if depth < 3 => {
                    map.retain(|key, _| allowed(key));
                    map.values_mut().for_each(|item| clean(item, depth + 1));
                }
                Value::Object(_) => *value = Value::Null,
                _ => {}
            }
        }
        fn allowed(key: &str) -> bool {
            let lower = key.to_ascii_lowercase();
            !FORBIDDEN_KEYS.contains(&lower.as_str())
        }
        for text in [&mut self.project_id, &mut self.execution, &mut self.target, &mut self.policy_id, &mut self.correlation_id]
            .into_iter()
            .flatten()
        {
            clip(text);
        }
        clip(&mut self.action);
        self.metadata.retain(|key, _| allowed(key));
        while self.metadata.len() > 32 {
            let last = self.metadata.keys().next_back().cloned();
            if let Some(last) = last {
                self.metadata.remove(&last);
            }
        }
        self.metadata.values_mut().for_each(|value| clean(value, 0));
        self
    }
}

/// The hash of the empty chain.
pub const GENESIS: &str = "0000000000000000000000000000000000000000000000000000000000000000";

/// Link a record to the previous one. `record` must contain every field the
/// chain protects, including the sequence number and the actor.
pub fn link(previous: &str, record: &Value) -> String {
    link_text(previous, &canonical::to_string(record))
}

/// Link a record that is stored as canonical text. Hashing the stored text
/// avoids differences from parsing and printing numbers again.
pub fn link_text(previous: &str, record: &str) -> String {
    canonical::sha256_hex(format!("{previous}\n{record}"))
}

/// The first position at which the stored hashes stop matching.
pub fn verify<'a>(start: &str, records: impl IntoIterator<Item = (&'a Value, &'a str)>) -> Result<String, usize> {
    let mut previous = start.to_string();
    for (index, (record, hash)) in records.into_iter().enumerate() {
        let expected = link(&previous, record);
        if expected != hash {
            return Err(index);
        }
        previous = expected;
    }
    Ok(previous)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn content_and_credentials_never_survive_sanitizing() {
        let event = AuditEvent::new(Category::ToolExecution, "tool.run")
            .target("x".repeat(5000))
            .with("prompt", "secret plan")
            .with("Arguments", json!({"a": 1}))
            .with("tool", "shell")
            .with("nested", json!({"password": "hunter2", "count": 2, "deep": {"deeper": {"deepest": {"x": "leaf-value"}}}}))
            .sanitize();
        let text = serde_json::to_string(&event).unwrap();
        for leaked in ["secret plan", "hunter2", "Arguments", "leaf-value"] {
            assert!(!text.contains(leaked), "{leaked} in {text}");
        }
        assert!(event.metadata.contains_key("tool") && event.metadata["nested"]["count"] == 2);
        assert!(event.target.unwrap().len() < 300);
    }

    #[test]
    fn any_edit_removal_or_reorder_breaks_the_chain() {
        let records: Vec<Value> = (0..5).map(|seq| json!({"seq": seq, "action": format!("a{seq}")})).collect();
        let mut hashes = Vec::new();
        let mut previous = GENESIS.to_string();
        for record in &records {
            previous = link(&previous, record);
            hashes.push(previous.clone());
        }
        let check = |records: &[Value], hashes: &[String]| verify(GENESIS, records.iter().zip(hashes.iter().map(String::as_str)));
        assert_eq!(check(&records, &hashes), Ok(hashes[4].clone()));
        let mut edited = records.clone();
        edited[2]["action"] = json!("other");
        assert_eq!(check(&edited, &hashes), Err(2));
        let (mut fewer, mut fewer_hashes) = (records.clone(), hashes.clone());
        fewer.remove(1);
        fewer_hashes.remove(1);
        assert_eq!(check(&fewer, &fewer_hashes), Err(1));
        // Pruning a prefix is fine when the last removed hash is kept.
        let rest = verify(&hashes[1], records[2..].iter().zip(hashes[2..].iter().map(String::as_str)));
        assert_eq!(rest, Ok(hashes[4].clone()));
    }
}
