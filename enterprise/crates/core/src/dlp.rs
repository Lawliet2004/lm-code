//! Local data loss prevention.
//!
//! Scanning runs in this process. Content is never sent anywhere to be
//! classified, and findings carry positions and detector names, never text.

use crate::policy::{Effect, PolicyLayer, Problem};
use base64::Engine;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

/// Content above this size counts as uninspectable unless a policy sets a
/// lower limit. Requests are buffered whole before scanning, so a secret
/// cannot hide across a chunk boundary.
pub const DEFAULT_MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_DECODE_BYTES: usize = 1024 * 1024;
const MAX_FINDINGS: usize = 1000;

/// What happens to matching content. The order is the restrictiveness order.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    #[default]
    Allow,
    /// Send, tell the user, and record it.
    Warn,
    /// Send only after the user confirms.
    Confirm,
    /// Replace the match before sending.
    Redact,
    /// Send only after an administrator approves.
    RequireApproval,
    Block,
}

impl Action {
    pub fn effect(self) -> Effect {
        match self {
            Self::Allow | Self::Warn | Self::Redact => Effect::Allow,
            Self::Confirm => Effect::Ask,
            Self::RequireApproval | Self::Block => Effect::Deny,
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Warn => "warn",
            Self::Confirm => "confirm",
            Self::Redact => "redact",
            Self::RequireApproval => "requireApproval",
            Self::Block => "block",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Detector {
    ApiKey,
    AccessToken,
    PrivateKey,
    Password,
    ConnectionString,
    CloudCredential,
    AuthHeader,
    EnvSecret,
    Email,
    Phone,
    NationalId,
    BankAccount,
    PaymentCard,
}

impl Detector {
    pub const ALL: [Detector; 13] = [
        Self::PrivateKey, Self::CloudCredential, Self::ApiKey, Self::AccessToken,
        Self::ConnectionString, Self::AuthHeader, Self::Password, Self::EnvSecret,
        Self::PaymentCard, Self::BankAccount, Self::NationalId, Self::Email, Self::Phone,
    ];
    pub fn id(self) -> &'static str {
        match self {
            Self::ApiKey => "apiKey",
            Self::AccessToken => "accessToken",
            Self::PrivateKey => "privateKey",
            Self::Password => "password",
            Self::ConnectionString => "connectionString",
            Self::CloudCredential => "cloudCredential",
            Self::AuthHeader => "authHeader",
            Self::EnvSecret => "envSecret",
            Self::Email => "email",
            Self::Phone => "phone",
            Self::NationalId => "nationalId",
            Self::BankAccount => "bankAccount",
            Self::PaymentCard => "paymentCard",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::ApiKey => "API key",
            Self::AccessToken => "access token",
            Self::PrivateKey => "private key",
            Self::Password => "password",
            Self::ConnectionString => "database connection string",
            Self::CloudCredential => "cloud credential",
            Self::AuthHeader => "authentication header",
            Self::EnvSecret => "secret environment variable",
            Self::Email => "email address",
            Self::Phone => "phone number",
            Self::NationalId => "national ID number",
            Self::BankAccount => "bank account number",
            Self::PaymentCard => "payment card number",
        }
    }
}

/// A named value or expression defined by the organization.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CustomPattern {
    pub id: String,
    /// A regular expression.
    pub pattern: String,
    pub action: Action,
}

/// Literal text, matched without regard to case.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Marker {
    pub id: String,
    pub text: String,
    pub action: Action,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct DlpRules {
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub detectors: BTreeMap<Detector, Action>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub patterns: Vec<CustomPattern>,
    /// Confidential project names and codes.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub project_identifiers: Vec<Marker>,
    /// Notices that mark restricted source code.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub source_markers: Vec<Marker>,
    /// Images, audio, archives and other content that cannot be read as text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uninspectable: Option<Action>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_inspect_bytes: Option<u64>,
}

impl DlpRules {
    /// A rule stronger than a warning is only met if content was inspected.
    pub fn requires_inspection(&self) -> bool {
        let strong = |action: Action| action > Action::Warn;
        self.detectors.values().any(|a| strong(*a))
            || self.patterns.iter().any(|p| strong(p.action))
            || self.project_identifiers.iter().any(|m| strong(m.action))
            || self.source_markers.iter().any(|m| strong(m.action))
            || self.uninspectable.is_some_and(strong)
    }

    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    pub fn validate(&self) -> Vec<Problem> {
        let mut out = Vec::new();
        let mut ids = std::collections::HashSet::new();
        let named = self
            .patterns
            .iter()
            .map(|p| ("dlp.patterns", &p.id, &p.pattern))
            .chain(self.project_identifiers.iter().map(|m| ("dlp.projectIdentifiers", &m.id, &m.text)))
            .chain(self.source_markers.iter().map(|m| ("dlp.sourceMarkers", &m.id, &m.text)));
        for (setting, id, text) in named {
            let mut fail = |message: String| out.push(Problem { setting: setting.into(), message });
            if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
                fail("An ID needs 1-64 letters, digits, hyphens or underscores.".into());
            } else if !ids.insert(id.clone()) {
                fail(format!("The ID \"{id}\" is used twice."));
            }
            if text.trim().len() < 3 || text.len() > 1024 {
                fail(format!("\"{id}\" needs between 3 and 1024 characters."));
            }
        }
        for custom in &self.patterns {
            match compile(&custom.pattern) {
                Ok(regex) if regex.is_match("") => out.push(Problem {
                    setting: "dlp.patterns".into(),
                    message: format!("\"{}\" matches empty text, so it would match everything.", custom.id),
                }),
                Ok(_) => {}
                Err(error) => out.push(Problem {
                    setting: "dlp.patterns".into(),
                    message: format!("\"{}\" is not a valid expression: {error}", custom.id),
                }),
            }
        }
        if self.patterns.len() + self.project_identifiers.len() + self.source_markers.len() > 256 {
            out.push(Problem { setting: "dlp".into(), message: "At most 256 custom entries are allowed.".into() });
        }
        if self.max_inspect_bytes.is_some_and(|n| n < 1024) {
            out.push(Problem { setting: "dlp.maxInspectBytes".into(), message: "Use at least 1024 bytes.".into() });
        }
        out
    }
}

fn compile(pattern: &str) -> Result<Regex, String> {
    regex::RegexBuilder::new(pattern)
        .size_limit(1 << 20)
        .build()
        .map_err(|error| error.to_string().lines().last().unwrap_or("invalid").trim().to_string())
}

/// One match. The matched text is deliberately absent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    /// A detector ID, `custom:<id>`, `project:<id>` or `source:<id>`.
    pub detector: String,
    pub label: String,
    pub action: Action,
    /// Index of the policy layer that set the action.
    pub layer: usize,
    pub start: usize,
    pub end: usize,
    /// Found after decoding Base64 or percent encoding.
    pub encoded: bool,
}

/// Content that could not be read as text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Opaque {
    /// `image`, `audio`, `video`, `archive`, `document`, `binary` or `oversized`.
    pub kind: String,
    pub bytes: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub action: Action,
    pub findings: Vec<Finding>,
    pub opaque: Vec<Opaque>,
    /// Layer responsible for the action on uninspectable content.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opaque_layer: Option<usize>,
    /// One hash for each different match, with the action it needs. It lets a
    /// caller recognise content that was already accepted. It stays on the
    /// device, because the hash of a short secret can be guessed.
    #[serde(skip)]
    pub evidence: BTreeSet<(Action, String)>,
}

impl Report {
    /// Detector IDs with counts, safe to record in an audit event.
    pub fn summary(&self) -> BTreeMap<String, usize> {
        let mut out = BTreeMap::new();
        for finding in &self.findings {
            *out.entry(finding.detector.clone()).or_insert(0) += 1;
        }
        for item in &self.opaque {
            *out.entry(format!("uninspectable:{}", item.kind)).or_insert(0) += 1;
        }
        out
    }

    pub fn detectors(&self) -> Vec<String> {
        self.summary().into_keys().collect()
    }

    /// A stable ID of what was found where, used to bind an approval to one
    /// piece of content without storing that content.
    pub fn fingerprint(&self, content: &str) -> String {
        crate::canonical::sha256_hex(format!("{:?}\0{content}", self.detectors()))
    }

    /// A sentence such as "an API key and 2 email addresses".
    pub fn describe(&self) -> String {
        let mut counts: Vec<(String, usize)> = Vec::new();
        let labels = self
            .findings
            .iter()
            .map(|finding| finding.label.clone())
            .chain(self.opaque.iter().map(|item| match item.kind.as_str() {
                "oversized" => "item too large to inspect".to_string(),
                kind => format!("{kind} file that cannot be inspected"),
            }));
        for label in labels {
            match counts.iter_mut().find(|(known, _)| *known == label) {
                Some((_, count)) => *count += 1,
                None => counts.push((label, 1)),
            }
        }
        let parts: Vec<String> = counts
            .into_iter()
            .map(|(label, count)| {
                if count > 1 {
                    format!("{count} × {label}")
                } else {
                    let vowel = label.starts_with(['a', 'e', 'i', 'o', 'A', 'E', 'I', 'O']);
                    format!("{} {label}", if vowel { "an" } else { "a" })
                }
            })
            .collect();
        match parts.split_last() {
            None => "nothing sensitive".into(),
            Some((last, [])) => last.clone(),
            Some((last, rest)) => format!("{} and {last}", rest.join(", ")),
        }
    }

    fn absorb(&mut self, other: Report) {
        self.action = self.action.max(other.action);
        let room = MAX_FINDINGS.saturating_sub(self.findings.len());
        self.findings.extend(other.findings.into_iter().take(room));
        self.opaque.extend(other.opaque);
        self.evidence.extend(other.evidence);
        self.opaque_layer = self.opaque_layer.or(other.opaque_layer);
    }
}

struct Rule {
    id: String,
    label: String,
    action: Action,
    layer: usize,
    builtin: Option<Detector>,
    custom: Option<Regex>,
}

/// Compiled rules from every layer, with the strictest action for each.
pub struct Scanner {
    rules: Vec<Rule>,
    uninspectable: (Action, usize),
    max_bytes: usize,
}

impl Scanner {
    pub fn new(layers: &[PolicyLayer]) -> Result<Self, String> {
        let mut rules: Vec<Rule> = Vec::new();
        let mut uninspectable = (Action::Allow, 0);
        let mut max_bytes = DEFAULT_MAX_BYTES;
        for (layer, source) in layers.iter().enumerate() {
            let dlp = &source.document.dlp;
            for detector in Detector::ALL {
                let Some(action) = dlp.detectors.get(&detector).copied().filter(|a| *a > Action::Allow) else {
                    continue;
                };
                match rules.iter_mut().find(|rule| rule.builtin == Some(detector)) {
                    Some(rule) if rule.action >= action => {}
                    Some(rule) => (rule.action, rule.layer) = (action, layer),
                    None => rules.push(Rule {
                        id: detector.id().into(),
                        label: detector.label().into(),
                        action,
                        layer,
                        builtin: Some(detector),
                        custom: None,
                    }),
                }
            }
            let markers = |kind: &'static str, label: &'static str, list: &[Marker]| {
                list.iter()
                    .map(|marker| (format!("{kind}:{}", marker.id), label, format!("(?i){}", regex::escape(&marker.text)), marker.action))
                    .collect::<Vec<_>>()
            };
            let custom = dlp
                .patterns
                .iter()
                .map(|p| (format!("custom:{}", p.id), "organization-defined pattern", p.pattern.clone(), p.action))
                .chain(markers("project", "confidential project name", &dlp.project_identifiers))
                .chain(markers("source", "restricted source-code notice", &dlp.source_markers));
            for (id, label, pattern, action) in custom.filter(|(_, _, _, action)| *action > Action::Allow) {
                rules.push(Rule {
                    custom: Some(compile(&pattern).map_err(|error| format!("{id}: {error}"))?),
                    id,
                    label: label.into(),
                    action,
                    layer,
                    builtin: None,
                });
            }
            if let Some(action) = dlp.uninspectable.filter(|action| *action > uninspectable.0) {
                uninspectable = (action, layer);
            }
            if let Some(limit) = dlp.max_inspect_bytes {
                max_bytes = max_bytes.min(usize::try_from(limit).unwrap_or(usize::MAX));
            }
        }
        Ok(Self { rules, uninspectable, max_bytes })
    }

    /// Nothing to look for and no rule on unreadable content.
    pub fn is_idle(&self) -> bool {
        self.rules.is_empty() && self.uninspectable.0 == Action::Allow
    }

    fn opaque(&self, kind: &str, bytes: usize) -> Report {
        Report {
            evidence: BTreeSet::new(),
            action: self.uninspectable.0,
            findings: Vec::new(),
            opaque: vec![Opaque { kind: kind.into(), bytes }],
            opaque_layer: (self.uninspectable.0 > Action::Allow).then_some(self.uninspectable.1),
        }
    }

    pub fn scan(&self, text: &str) -> Report {
        if self.is_idle() || text.is_empty() {
            return Report::default();
        }
        if text.len() > self.max_bytes {
            return self.opaque("oversized", text.len());
        }
        let mut findings = self.find(text, false);
        self.scan_encoded(text, &mut findings);
        findings.sort_by_key(|f| (f.start, std::cmp::Reverse(f.end)));
        findings.truncate(MAX_FINDINGS);
        Report {
            evidence: BTreeSet::new(),
            action: findings.iter().map(|f| f.action).max().unwrap_or_default(),
            findings,
            ..Default::default()
        }
    }

    fn find(&self, text: &str, encoded: bool) -> Vec<Finding> {
        let mut found: Vec<Finding> = Vec::new();
        for rule in &self.rules {
            let spans: Vec<(usize, usize)> = match (&rule.custom, rule.builtin) {
                (Some(regex), _) => regex
                    .find_iter(text)
                    .filter(|m| !m.is_empty())
                    .take(MAX_FINDINGS)
                    .map(|m| (m.start(), m.end()))
                    .collect(),
                (None, Some(detector)) => builtin(detector, text),
                (None, None) => Vec::new(),
            };
            for (start, end) in spans {
                // One secret should not be reported once per generic detector.
                let covered = found.iter().any(|f| f.start <= start && f.end >= end && f.action >= rule.action);
                if !covered {
                    found.push(Finding {
                        detector: rule.id.clone(),
                        label: rule.label.clone(),
                        action: rule.action,
                        layer: rule.layer,
                        start,
                        end,
                        encoded,
                    });
                }
            }
        }
        found
    }

    /// Look inside Base64 runs and percent-encoded words, one level deep.
    fn scan_encoded(&self, text: &str, findings: &mut Vec<Finding>) {
        static RUNS: OnceLock<Vec<Regex>> = OnceLock::new();
        let runs = RUNS.get_or_init(|| regexes(&[
            r"[A-Za-z0-9+/_\-]{24,}={0,2}",
            r"[^\s]*(?:%[0-9A-Fa-f]{2}[^\s]*){3,}",
        ]));
        for (index, regex) in runs.iter().enumerate() {
            for run in regex.find_iter(text).take(MAX_FINDINGS) {
                if run.len() > MAX_DECODE_BYTES * 2
                    || findings.iter().any(|f| f.start <= run.start() && f.end >= run.end())
                {
                    continue;
                }
                let decoded = if index == 0 { decode_base64(run.as_str()) } else { decode_percent(run.as_str()) };
                let Some(decoded) = decoded.and_then(|bytes| String::from_utf8(bytes).ok()) else {
                    continue;
                };
                if decoded.chars().filter(|c| c.is_control() && !c.is_whitespace()).count() > 0 {
                    continue;
                }
                let strongest = self.find(&decoded, true).into_iter().max_by_key(|f| f.action);
                if let Some(mut finding) = strongest {
                    // The whole run is the unit that can be removed.
                    (finding.start, finding.end) = (run.start(), run.end());
                    findings.push(finding);
                }
            }
        }
    }

    /// Replace matches whose rule asks for redaction.
    pub fn redact(&self, text: &str, report: &Report) -> String {
        let mut spans: Vec<&Finding> = report.findings.iter().filter(|f| f.action == Action::Redact).collect();
        spans.sort_by_key(|f| (f.start, std::cmp::Reverse(f.end)));
        let mut out = String::with_capacity(text.len());
        let mut cursor = 0;
        for finding in spans {
            if finding.end <= cursor {
                continue;
            }
            if finding.start >= cursor {
                out.push_str(&text[cursor..finding.start]);
                out.push_str(&format!("[REDACTED:{}]", finding.detector));
            }
            cursor = finding.end;
        }
        out.push_str(&text[cursor..]);
        out
    }

    /// Classify raw bytes. Text is scanned. Anything else is uninspectable.
    pub fn scan_bytes(&self, bytes: &[u8]) -> Report {
        if bytes.len() > self.max_bytes {
            return self.opaque("oversized", bytes.len());
        }
        match sniff(bytes) {
            Some(kind) => self.opaque(kind, bytes.len()),
            None => match std::str::from_utf8(bytes) {
                Ok(text) => self.scan(text),
                Err(_) => self.opaque("binary", bytes.len()),
            },
        }
    }

    /// Inspect a request body in place and redact where the policy says so.
    /// The caller must not send the body when the action is above `Redact`,
    /// or when it is `Confirm` and nobody confirmed.
    pub fn scan_json(&self, value: &mut Value) -> Report {
        let mut report = Report::default();
        if !self.is_idle() {
            self.walk(value, None, &mut report);
        }
        report
    }

    /// Hashes of what a report found in `text`.
    fn evidence(text: &str, found: &Report) -> BTreeSet<(Action, String)> {
        let whole = !found.opaque.is_empty() && found.action > Action::Allow;
        let hash = |text: &str| crate::canonical::sha256_hex(text);
        found
            .findings
            .iter()
            .map(|finding| (finding.action, hash(&text[finding.start..finding.end])))
            .chain(whole.then(|| (found.action, hash(text))))
            .collect()
    }

    fn walk(&self, value: &mut Value, key: Option<&str>, report: &mut Report) {
        match value {
            Value::String(text) => {
                // Opaque values a provider issued and expects back unchanged.
                let provider_state = matches!(key, Some("encrypted_content" | "signature" | "thought_signature" | "thoughtSignature"));
                if !provider_state {
                    if let Some(mut found) = self.embedded(text) {
                        // Offsets refer to the decoded content.
                        if found.action > Action::Allow {
                            found.evidence = [(found.action, crate::canonical::sha256_hex(&*text))].into();
                        }
                        report.absorb(found);
                        return;
                    }
                }
                let mut found = self.scan(text);
                found.evidence = Self::evidence(text, &found);
                if !provider_state && found.findings.iter().any(|f| f.action == Action::Redact) {
                    *text = self.redact(text, &found);
                }
                report.absorb(found);
            }
            Value::Array(items) => items.iter_mut().for_each(|item| self.walk(item, None, report)),
            Value::Object(map) => map.iter_mut().for_each(|(name, item)| self.walk(item, Some(name), report)),
            // A long number can be a payment card.
            Value::Number(number) => {
                let text = number.to_string();
                if text.len() >= 13 {
                    let mut found = self.scan(&text);
                    found.evidence = Self::evidence(&text, &found);
                    if found.action == Action::Redact {
                        *value = Value::String(self.redact(&text, &found));
                    }
                    report.absorb(found);
                }
            }
            _ => {}
        }
    }

    /// A string that is really a file: a `data:` URL or a Base64 field.
    fn embedded(&self, text: &str) -> Option<Report> {
        let encoded = match text.strip_prefix("data:") {
            Some(rest) => {
                let (kind, data) = rest.split_once(',')?;
                if !kind.contains("base64") {
                    return None;
                }
                let kind = kind.split([';', '/']).next().unwrap_or("");
                if matches!(kind, "image" | "audio" | "video") {
                    return Some(self.opaque(kind, data.len() / 4 * 3));
                }
                data
            }
            None if text.len() >= 256 && is_base64(text) => text,
            None => return None,
        };
        let bytes = decode_base64(encoded)?;
        // A long hash or identifier is not a file, so leave it to the text scan.
        let known = sniff(&bytes).is_some() || std::str::from_utf8(&bytes).is_ok();
        (known || text.starts_with("data:") || text.len() >= 1024).then(|| self.scan_bytes(&bytes))
    }
}

fn is_base64(text: &str) -> bool {
    text.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'-' | b'_' | b'=' | b'\n' | b'\r'))
}

fn decode_base64(text: &str) -> Option<Vec<u8>> {
    use base64::engine::general_purpose::{STANDARD_NO_PAD, URL_SAFE_NO_PAD};
    let clean: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    let clean = clean.trim_end_matches('=');
    STANDARD_NO_PAD.decode(clean).or_else(|_| URL_SAFE_NO_PAD.decode(clean)).ok()
}

fn decode_percent(text: &str) -> Option<Vec<u8>> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let hex = (bytes[index] == b'%')
            .then(|| bytes.get(index + 1..index + 3))
            .flatten()
            .and_then(|pair| std::str::from_utf8(pair).ok())
            .and_then(|pair| u8::from_str_radix(pair, 16).ok());
        match hex {
            Some(byte) => {
                out.push(byte);
                index += 3;
            }
            None => {
                out.push(bytes[index]);
                index += 1;
            }
        }
    }
    Some(out)
}

/// Recognize file formats that hide text from a plain scan.
pub fn sniff(bytes: &[u8]) -> Option<&'static str> {
    let starts = |magic: &[u8]| bytes.starts_with(magic);
    let at = |offset: usize, magic: &[u8]| bytes.get(offset..offset + magic.len()) == Some(magic);
    if starts(b"\x89PNG\r\n\x1a\n") || starts(b"\xff\xd8\xff") || starts(b"GIF8") || (starts(b"RIFF") && at(8, b"WEBP")) || starts(b"BM") && bytes.len() > 64 && bytes.contains(&0) {
        Some("image")
    } else if (starts(b"RIFF") && at(8, b"WAVE")) || starts(b"ID3") || starts(b"OggS") || starts(b"fLaC") || starts(b"\xff\xfb") {
        Some("audio")
    } else if at(4, b"ftyp") || starts(b"\x1a\x45\xdf\xa3") {
        Some("video")
    } else if starts(b"PK\x03\x04") || starts(b"\x1f\x8b") || starts(b"7z\xbc\xaf\x27\x1c") || starts(b"Rar!") || starts(b"BZh") || starts(b"\xfd7zXZ") || starts(b"\x28\xb5\x2f\xfd") || at(257, b"ustar") {
        Some("archive")
    } else if starts(b"%PDF-") || starts(b"\xd0\xcf\x11\xe0") {
        Some("document")
    } else if bytes.iter().take(8192).any(|b| *b == 0) {
        Some("binary")
    } else {
        None
    }
}

fn regexes(patterns: &[&str]) -> Vec<Regex> {
    patterns
        .iter()
        .map(|pattern| Regex::new(pattern).expect("built-in expression"))
        .collect()
}

/// Expressions whose first group, when present, is the sensitive part.
fn builtin_regexes(detector: Detector) -> &'static [Regex] {
    static TABLE: OnceLock<Vec<(Detector, Vec<Regex>)>> = OnceLock::new();
    let table = TABLE.get_or_init(|| {
        let of = |detector: Detector| -> Vec<Regex> {
            match detector {
                Detector::PrivateKey => regexes(&[
                    r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?s:.*?)(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|\z)",
                ]),
                Detector::CloudCredential => regexes(&[
                    r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b",
                    r#"(?i)aws[\w\-. ]{0,24}(?:secret|key)[\w\-. ]{0,24}\\*["']?\s*[:=]\s*\\*["']?([A-Za-z0-9/+]{40})\b"#,
                    r"\bAIza[0-9A-Za-z_\-]{35}",
                    r"\bya29\.[0-9A-Za-z_\-]{20,}",
                    r"(?i)AccountKey=([A-Za-z0-9+/]{40,}={0,2})",
                    r"(?i)\bsig=([A-Za-z0-9%+/]{40,}={0,2})",
                ]),
                Detector::ApiKey => regexes(&[
                    r"\bsk-(?:ant-|proj-|svcacct-|or-)?[A-Za-z0-9_\-]{20,}",
                    r"\b[srp]k_(?:live|test)_[0-9A-Za-z]{16,}",
                    r"\bSG\.[\w\-]{16,}\.[\w\-]{16,}",
                    r"\b(?:hf_[A-Za-z0-9]{30,}|gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9]{40,}|npm_[A-Za-z0-9]{36}|pypi-[A-Za-z0-9_\-]{40,}|dop_v1_[0-9a-f]{64})\b",
                    r#"(?i)(?:api[_\-]?key|apikey|client[_\-]?secret|secret[_\-]?key|signing[_\-]?key)\\*["']?\s*[:=]\s*\\*["']?([A-Za-z0-9_\-./+=]{16,})"#,
                ]),
                Detector::AccessToken => regexes(&[
                    r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,}|glpat-[A-Za-z0-9_\-]{20,}|xox[abeoprs]-[A-Za-z0-9\-]{10,})",
                    r"\beyJ[A-Za-z0-9_\-]{8,}\.eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}",
                    r#"(?i)(?:access|refresh|auth|session|bearer|id)[_\-]?token\\*["']?\s*[:=]\s*\\*["']?([A-Za-z0-9_\-./+=]{16,})"#,
                ]),
                Detector::ConnectionString => regexes(&[
                    r#"\b[a-z][a-z0-9+.\-]{2,20}://[^\s:/@"'<>]*:[^\s@/"'<>]+@[^\s"'<>\\]+"#,
                    r"(?i)\b(?:server|data source|host)=[^;\n]+;[^\n]*?\b(?:password|pwd)=[^;\n]+",
                ]),
                Detector::AuthHeader => regexes(&[
                    r#"(?i)\b(?:proxy-)?authorization\\*["']?\s*[:=]\s*\\*["']?(?:bearer|basic|token|digest|apikey)\s+([^\s"',;\\]{8,})"#,
                    r#"(?i)\b(?:x-api-key|x-auth-token|x-access-token|api-key)\\*["']?\s*:\s*\\*["']?([^\s"',;\\]{8,})"#,
                    r"(?i)\b(?:set-)?cookie:\s*([^\n]{8,})",
                ]),
                Detector::Password => regexes(&[
                    r#"(?i)(?:password|passwd|passphrase|\bpwd)\\*["']?\s*[:=]\s*\\*["']?([^\s"',;\\]{6,})"#,
                ]),
                Detector::EnvSecret => regexes(&[
                    r#"(?m)^\s*(?:export\s+|set\s+|\$env:)?[A-Z][A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|KEY|CREDENTIAL|PRIVATE)[A-Z0-9_]*\s*=\s*["']?([^\s"']{8,})"#,
                ]),
                Detector::Email => regexes(&[r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,24}\b"]),
                Detector::Phone => regexes(&[
                    r"\+\d{1,3}[\s.\-]?(?:\(\d{1,4}\)[\s.\-]?)?\d{2,5}(?:[\s.\-]?\d{2,5}){1,4}\b",
                    r"\(\d{3}\)\s?\d{3}[\s.\-]\d{4}\b",
                ]),
                Detector::NationalId => regexes(&[
                    r"\b\d{3}-\d{2}-\d{4}\b",
                    r"\b[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b",
                ]),
                Detector::BankAccount => regexes(&[r"\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b"]),
                Detector::PaymentCard => regexes(&[r"\b\d(?:[ \-]?\d){12,18}\b"]),
            }
        };
        Detector::ALL.iter().map(|detector| (*detector, of(*detector))).collect()
    });
    table
        .iter()
        .find(|(known, _)| *known == detector)
        .map(|(_, list)| list.as_slice())
        .unwrap_or_default()
}

fn builtin(detector: Detector, text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    for regex in builtin_regexes(detector) {
        for captures in regex.captures_iter(text).take(MAX_FINDINGS) {
            let Some(whole) = captures.get(0) else { continue };
            let group = captures.get(1);
            let span = group.unwrap_or(whole);
            let value = span.as_str();
            let valid = match detector {
                Detector::PaymentCard => is_card(value),
                Detector::BankAccount => is_iban(value),
                Detector::NationalId => is_national_id(value),
                Detector::Email => is_person_email(value),
                Detector::Phone => (8..=15).contains(&value.chars().filter(char::is_ascii_digit).count()),
                Detector::ConnectionString => !whole.as_str().rsplit_once('@').is_some_and(|(left, _)| {
                    left.rsplit_once(':').is_some_and(|(_, password)| is_placeholder(password))
                }),
                // A named assignment needs a value that is not code or a stub.
                _ if group.is_some() => !is_placeholder(value),
                _ => true,
            };
            if valid {
                spans.push((span.start(), span.end()));
            }
        }
    }
    spans
}

/// Values that name a secret without being one: `password: string`,
/// `API_KEY=${API_KEY}`, `token = os.environ["TOKEN"]`, `<your-key>`.
fn is_placeholder(value: &str) -> bool {
    let trimmed = value.trim_matches(|c: char| matches!(c, '"' | '\'' | '`' | ',' | ';' | ')' | '}' | ']'));
    let lower = trimmed.to_ascii_lowercase();
    if trimmed.is_empty() || trimmed.contains(['$', '<', '{', '(', '[']) || lower.starts_with('%') {
        return true;
    }
    const WORDS: [&str; 24] = [
        "string", "str", "none", "null", "undefined", "true", "false", "optional", "required", "number",
        "boolean", "option", "secretstr", "changeme", "password", "example", "placeholder", "redacted",
        "process.env", "os.environ", "env.", "config.", "your-", "your_",
    ];
    if WORDS.iter().any(|word| lower == *word || (word.ends_with(['.', '-', '_', 'v', 'n']) && lower.len() > word.len() && lower.starts_with(word) && word.contains(['.', '-', '_']))) {
        return true;
    }
    let first = lower.chars().next();
    lower.chars().all(|c| Some(c) == first || matches!(c, '-' | '.' | '*'))
}

fn digits(value: &str) -> Vec<u32> {
    value.chars().filter_map(|c| c.to_digit(10)).collect()
}

fn is_card(value: &str) -> bool {
    let digits = digits(value);
    if !(13..=19).contains(&digits.len()) || digits.iter().all(|d| *d == digits[0]) {
        return false;
    }
    let prefix = digits[0] * 1000 + digits[1] * 100 + digits[2] * 10 + digits[3];
    let network = matches!(prefix, 3400..=3499 | 3700..=3799 | 3528..=3589 | 3000..=3059 | 3600..=3699 | 3800..=3999 | 4000..=4999 | 5000..=5999 | 2221..=2720 | 6000..=6999);
    let sum: u32 = digits
        .iter()
        .rev()
        .enumerate()
        .map(|(index, digit)| if index % 2 == 1 { let d = digit * 2; if d > 9 { d - 9 } else { d } } else { *digit })
        .sum();
    network && sum.is_multiple_of(10)
}

fn is_iban(value: &str) -> bool {
    let clean: String = value.chars().filter(|c| !c.is_whitespace()).collect();
    if !(15..=34).contains(&clean.len()) {
        return false;
    }
    let (head, tail) = clean.split_at(4);
    let mut remainder: u64 = 0;
    for c in tail.chars().chain(head.chars()) {
        let Some(digit) = c.to_digit(36) else { return false };
        remainder = if digit >= 10 { remainder * 100 + u64::from(digit) } else { remainder * 10 + u64::from(digit) } % 97;
    }
    remainder == 1
}

fn is_national_id(value: &str) -> bool {
    if !value.starts_with(|c: char| c.is_ascii_digit()) {
        return !matches!(&value[..2], "BG" | "GB" | "NK" | "KN" | "TN" | "NT" | "ZZ");
    }
    let parts: Vec<u32> = value.split('-').filter_map(|part| part.parse().ok()).collect();
    matches!(parts[..], [area, group, serial] if area != 0 && area != 666 && area < 900 && group != 0 && serial != 0)
}

/// Addresses in documentation and automation are not personal data.
fn is_person_email(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    let Some((user, domain)) = lower.split_once('@') else { return false };
    let reserved = ["example.com", "example.org", "example.net", "localhost"]
        .iter()
        .any(|name| domain == *name || domain.ends_with(&format!(".{name}")))
        || [".example", ".test", ".invalid", ".local"].iter().any(|suffix| domain.ends_with(suffix));
    let file = [".png", ".jpg", ".svg", ".webp", ".js", ".ts", ".css"].iter().any(|suffix| domain.ends_with(suffix));
    !(reserved || file || matches!(user, "git" | "noreply" | "no-reply" | "postmaster") || user.ends_with("noreply"))
}

#[cfg(test)]
#[path = "dlp_tests.rs"]
mod tests;
