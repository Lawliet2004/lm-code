//! Checks every request LM Code sends to a model, and measures the answer.
//!
//! The check runs directly before the request leaves, so it covers chats,
//! subagents, titles, visual answers and connection tests alike.

use super::client::Failure;
use super::{guard, prompt, Compiled, Snapshot};
use futures_util::Stream;
use lmcode_enterprise_core::audit::{AuditEvent, Category, Outcome};
use lmcode_enterprise_core::classify::{Level, Subject};
use lmcode_enterprise_core::dlp::{Action, Report};
use lmcode_enterprise_core::evaluate::{api_provider_id, InferenceRequest, Route};
use lmcode_enterprise_core::policy::AccountType;
use lmcode_enterprise_core::{canonical::sha256_hex, Effect};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashSet};
use std::pin::Pin;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::task::{Context, Poll};
use std::time::Instant;

/// Where a request goes.
pub struct Destination<'a> {
    pub endpoint: &'a str,
    pub model: &'a str,
    /// Signed in with a subscription instead of an API key.
    pub subscription: bool,
}

/// What the user or an administrator already accepted, per conversation. A
/// conversation repeats its history in every request, so the same question
/// must not come back in every round.
static ACCEPTED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

fn accepted(conversation: Option<&str>, item: &str) -> bool {
    let key = format!("{}|{item}", conversation.unwrap_or_default());
    let known = ACCEPTED.lock().unwrap_or_else(PoisonError::into_inner);
    known.contains(&key)
}
fn accept<'a>(conversation: Option<&str>, items: impl IntoIterator<Item = &'a String>) {
    // Without a conversation every request is a new question.
    let Some(id) = conversation else { return };
    let mut known = ACCEPTED.lock().unwrap_or_else(PoisonError::into_inner);
    known.extend(items.into_iter().map(|item| format!("{id}|{item}")));
}

/// An approved request. It carries the content to send, which can differ from
/// the original where the policy redacts.
pub struct Approved {
    pub payload: Value,
    record: Record,
}

pub(super) struct Record {
    snapshot: Arc<Snapshot>,
    pub(super) id: String,
    provider: String,
    model: String,
    context: guard::Context,
    pub(super) project: Option<String>,
    level: Level,
    input_estimate: u64,
    started: Instant,
    /// The gateway measures its own requests.
    relayed: bool,
}

pub(super) fn has_part(value: &Value, kinds: &[&str]) -> bool {
    match value {
        Value::Array(items) => items.iter().any(|item| has_part(item, kinds)),
        Value::Object(map) => {
            map.get("type")
                .and_then(Value::as_str)
                .is_some_and(|kind| kinds.contains(&kind))
                || map.values().any(|item| has_part(item, kinds))
        }
        _ => false,
    }
}

/// The field that limits the answer in this request format.
fn output_field(payload: &Value) -> &'static str {
    ["max_completion_tokens", "max_output_tokens", "max_tokens"]
        .into_iter()
        .find(|field| payload.get(field).is_some())
        .unwrap_or(if payload.get("input").is_some() {
            "max_output_tokens"
        } else {
            "max_tokens"
        })
}

pub async fn begin(to: Destination<'_>, payload: &Value) -> Result<Option<Approved>, String> {
    let Some(snapshot) = super::current() else {
        return Ok(None);
    };
    let context = guard::context();
    let conversation = context.conversation.clone();
    let rules = snapshot.rules(context.workspace.as_deref());
    if rules.policy.audit_required() {
        snapshot.can_record()?;
    }
    let relayed = snapshot.client.as_ref().is_some_and(|client| {
        reqwest::Url::parse(to.endpoint).is_ok_and(|url| url.origin() == client.server.origin())
    });
    let local = !relayed && crate::providers::is_loopback_base_url(to.endpoint);
    let provider = if local {
        "local"
    } else {
        api_provider_id(to.endpoint)
    };

    // Large requests take a moment to scan.
    let (mut payload, report) = {
        let (rules, mut payload) = (rules.clone(), payload.clone());
        tokio::task::spawn_blocking(move || {
            let report = rules.scanner.scan_json(&mut payload);
            (payload, report)
        })
        .await
        .map_err(|_| "The request could not be inspected, so it was not sent.")?
    };
    let detectors = report.detectors();
    let level = classify(&rules, &context, &detectors);
    let level = match &conversation {
        Some(id) => snapshot.raise(id, level)?,
        None => level,
    };

    let field = output_field(&payload);
    if let Some(limit) = rules.policy.max_output_tokens() {
        let asked = payload[field].as_u64();
        payload[field] = json!(asked.map_or(u64::from(limit), |asked| asked.min(limit.into())));
    }
    let input_estimate = crate::context::estimate_remote_tokens(&payload);
    let decision = rules.policy.inference(InferenceRequest {
        provider,
        endpoint: Some(to.endpoint),
        account: match (local, to.subscription) {
            (true, _) => AccountType::Local,
            (_, true) => AccountType::Personal,
            _ => AccountType::ApiKey,
        },
        model: to.model,
        images: has_part(
            &payload,
            &["image", "image_url", "input_image", "video_url"],
        ),
        files: has_part(&payload, &["file", "input_file", "document"]),
        context_tokens: Some(input_estimate),
        output_tokens: payload[field].as_u64(),
        level,
        route: if relayed {
            Route::RelayedOutside
        } else {
            Route::Direct
        },
    });
    decide(&snapshot, &rules, &decision, &context, provider, to.model).await?;
    inspect(
        &snapshot,
        &rules,
        &report,
        conversation.as_deref(),
        provider,
        false,
    )
    .await?;

    let id = uuid::Uuid::new_v4().to_string();
    let project = rules.projects.first().cloned();
    if !local && !relayed {
        let request = json!({
            "requestId": id,
            "provider": provider,
            "model": to.model,
            "projectId": project,
            "inputTokens": input_estimate,
            "maxOutputTokens": payload[field],
        });
        reserve(&snapshot, &rules, request, conversation.as_deref()).await?;
    }
    Ok(Some(Approved {
        payload,
        record: Record {
            snapshot,
            id,
            provider: provider.into(),
            model: to.model.into(),
            context,
            project,
            level,
            input_estimate,
            started: Instant::now(),
            relayed,
        },
    }))
}

/// Refuse, ask or continue, and record a refusal.
pub(super) async fn decide(
    snapshot: &Snapshot,
    rules: &Compiled,
    decision: &lmcode_enterprise_core::Decision,
    context: &guard::Context,
    provider: &str,
    model: &str,
) -> Result<(), String> {
    let conversation = context.conversation.as_deref();
    match decision.effect {
        Effect::Deny => {
            snapshot.record_once(
                AuditEvent::new(Category::PolicyViolation, "model.blocked")
                    .target(format!("provider:{provider}"))
                    .project(rules.projects.first().cloned())
                    .correlation(context.conversation.clone())
                    .with("model", model)
                    .decided_by(decision),
            );
            Err(decision.explain())
        }
        Effect::Ask => {
            let item = format!("{provider}|{model}");
            let ok = accepted(conversation, &item)
                || prompt::confirm("Send this request?", &decision.explain(), conversation).await;
            if !ok {
                return Err("The request was not sent because it was not confirmed.".into());
            }
            accept(conversation, [&item]);
            Ok(())
        }
        Effect::Allow => Ok(()),
    }
}

pub(super) fn classify(rules: &Compiled, context: &guard::Context, detectors: &[String]) -> Level {
    let projects = rules
        .projects
        .iter()
        .map(|id| Some(id.as_str()))
        .chain([None]);
    projects
        .map(|project_id| {
            rules.policy.classify(Subject {
                project_id,
                workspace: context.workspace.as_deref(),
                path: None,
                detectors,
            })
        })
        .max()
        .unwrap_or_default()
}

/// Whether LM Code may contact a provider at all, for a model list or a
/// connection test. No content is sent, so only the provider is checked.
pub fn endpoint(url: &str, model: Option<&str>) -> Result<(), String> {
    let Some(snapshot) = super::current() else {
        return Ok(());
    };
    let rules = snapshot.rules(guard::context().workspace.as_deref());
    let relayed = snapshot.client.as_ref().is_some_and(|client| {
        reqwest::Url::parse(url).is_ok_and(|url| url.origin() == client.server.origin())
    });
    let local = !relayed && crate::providers::is_loopback_base_url(url);
    let provider = if local { "local" } else { api_provider_id(url) };
    let mut decision = rules.policy.inference(InferenceRequest {
        provider,
        endpoint: Some(url),
        account: if local {
            AccountType::Local
        } else {
            AccountType::ApiKey
        },
        model: model.unwrap_or_default(),
        images: false,
        files: false,
        context_tokens: None,
        output_tokens: None,
        level: Level::Public,
        route: if relayed {
            Route::RelayedOutside
        } else {
            Route::Direct
        },
    });
    if model.is_none() {
        decision
            .reasons
            .retain(|reason| !reason.rule.starts_with("models."));
    }
    if !decision
        .reasons
        .iter()
        .any(|reason| reason.effect == Effect::Deny)
    {
        return Ok(());
    }
    snapshot.record_once(
        AuditEvent::new(Category::PolicyViolation, "provider.blocked")
            .target(format!("provider:{provider}"))
            .decided_by(&decision),
    );
    Err(decision.explain())
}

/// Act on what the content inspection found.
pub(super) async fn inspect(
    snapshot: &Snapshot,
    rules: &Compiled,
    report: &Report,
    conversation: Option<&str>,
    provider: &str,
    // The message must arrive exactly as written, so it cannot be redacted.
    verbatim: bool,
) -> Result<(), String> {
    if report.action == Action::Allow {
        return Ok(());
    }
    // Several findings can need different answers, so each action is looked
    // at on its own. The highest one alone would hide the others.
    let open = |action: Action| -> BTreeSet<&String> {
        report
            .evidence
            .iter()
            .filter(|(needs, item)| *needs == action && !accepted(conversation, item))
            .map(|(_, item)| item)
            .collect()
    };
    let layer = report
        .findings
        .iter()
        .filter(|finding| finding.action == report.action)
        .map(|finding| finding.layer)
        .next()
        .or(report.opaque_layer)
        .and_then(|index| rules.policy.layers.get(index));
    let policy = layer.map_or(String::new(), |layer| {
        format!(
            " Managed by your organization ({}, version {}).",
            layer.name, layer.version
        )
    });
    let event = |outcome: Outcome| {
        let mut event = AuditEvent::new(Category::Dlp, "content.inspected")
            .target(format!("provider:{provider}"))
            .project(rules.projects.first().cloned())
            .correlation(conversation.map(str::to_string))
            .outcome(outcome)
            .with("action", report.action.as_str())
            .with("findings", json!(report.summary()));
        if let Some(layer) = layer {
            event.policy_id = Some(layer.policy_id.clone());
            event.policy_version = Some(layer.version);
        }
        event
    };
    let found = report.describe();
    if report.action == Action::Block {
        snapshot.record_once(event(Outcome::Denied));
        return Err(format!("The request was not sent because it contains {found}. Remove it and try again.{policy}"));
    }
    let redacts = report
        .evidence
        .iter()
        .any(|(action, _)| *action == Action::Redact);
    if verbatim && redacts {
        snapshot.record_once(event(Outcome::Denied));
        return Err(format!("The message was not sent because it contains {found}. LM Code passes messages to connected agents unchanged, so remove it yourself and try again.{policy}"));
    }
    let waiting = open(Action::RequireApproval);
    if !waiting.is_empty() {
        let fingerprint = snapshot.fingerprint(&waiting)?;
        let approved = match &snapshot.client {
            Some(client) => client
                .post(&format!("v1/approvals/redeem/{fingerprint}"), &json!({}))
                .await
                .is_ok_and(|answer| answer["approved"] == true),
            None => false,
        };
        if !approved {
            snapshot.record_once(event(Outcome::Denied));
            snapshot.remember_request(&fingerprint, &found);
            return Err(format!("The request was not sent because it contains {found}. An administrator must approve it first. You can ask for approval in Settings → Organization.{policy}"));
        }
        accept(conversation, waiting);
    }
    let waiting = open(Action::Confirm);
    if !waiting.is_empty() {
        let message =
            format!("This request contains {found}. It will be sent to {provider}.{policy}");
        if !prompt::confirm("Send sensitive content?", &message, conversation).await {
            snapshot.record_once(event(Outcome::Denied));
            return Err(format!(
                "The request was not sent. It contains {found}.{policy}"
            ));
        }
        accept(conversation, waiting);
    }
    let outcome = if redacts {
        Outcome::Redacted
    } else {
        Outcome::Allowed
    };
    // The history repeats old findings, so only new ones are worth a record.
    let news: Vec<&String> = report
        .evidence
        .iter()
        .map(|(_, item)| item)
        .filter(|item| !accepted(conversation, &format!("seen:{item}")))
        .collect();
    if conversation.is_none() || !news.is_empty() {
        snapshot.record_once(event(outcome));
        if !open(Action::Warn).is_empty() {
            prompt::notice(&format!(
                "This conversation contains {found}, which was sent to {provider}.{policy}"
            ));
        }
        let seen: Vec<String> = news.iter().map(|item| format!("seen:{item}")).collect();
        accept(conversation, &seen);
    }
    Ok(())
}

/// Hold the highest possible cost on the server before anything is sent.
pub(super) async fn reserve(
    snapshot: &Snapshot,
    rules: &Compiled,
    request: Value,
    conversation: Option<&str>,
) -> Result<(), String> {
    let Some(client) = &snapshot.client else {
        return Ok(());
    };
    match client.post("v1/spending/reserve", &request).await {
        Ok(answer) => {
            for warning in answer["warnings"].as_array().into_iter().flatten() {
                let text = warning.as_str().unwrap_or_default().to_string();
                if !accepted(conversation, &text) {
                    prompt::notice(&text);
                    accept(conversation, [&text]);
                }
            }
            Ok(())
        }
        Err(Failure::Refused {
            status: 402,
            message,
            ..
        }) => Err(message),
        Err(error) => {
            let question = "Your organization's budget service cannot be reached, so this spending cannot be checked.";
            match rules.policy.without_budget_check() {
                Effect::Allow => Ok(()),
                Effect::Ask
                    if prompt::confirm(
                        "Continue without a budget check?",
                        question,
                        conversation,
                    )
                    .await =>
                {
                    Ok(())
                }
                _ => Err(format!("The request was not sent. {question} {error}")),
            }
        }
    }
}

impl Approved {
    /// Follow the answer to its end. The bytes pass through unchanged.
    pub fn measure(
        self,
        answer: Result<reqwest::Response, String>,
        protocol: crate::sse::ModelStream,
    ) -> Result<reqwest::Response, String> {
        let response = match answer {
            Ok(response) => response,
            Err(error) => {
                self.record.finish(None, 0, false);
                return Err(error);
            }
        };
        let mut copy = tauri::http::Response::builder().status(response.status());
        if let Some(headers) = copy.headers_mut() {
            headers.clone_from(response.headers());
        }
        let tap = Tap {
            inner: Box::pin(response.bytes_stream()),
            decoder: crate::sse::SseDecoder::inference(),
            protocol,
            usage: Default::default(),
            text: 0,
            record: Some(self.record),
        };
        copy.body(reqwest::Body::wrap_stream(tap))
            .map(reqwest::Response::from)
            .map_err(|_| "The model's answer could not be read.".into())
    }
}

struct Tap {
    inner: Pin<Box<dyn Stream<Item = reqwest::Result<bytes::Bytes>> + Send>>,
    decoder: crate::sse::SseDecoder,
    protocol: crate::sse::ModelStream,
    usage: crate::inference::InferenceUsage,
    /// Bytes of generated text, for an estimate when nothing is reported.
    text: u64,
    record: Option<Record>,
}

impl Tap {
    fn observe(&mut self, bytes: &[u8]) {
        for event in self.decoder.push(bytes).unwrap_or_default() {
            if self.protocol.done {
                break;
            }
            if let Ok(Some(value)) = self.protocol.push(&event) {
                self.usage.observe(&value);
                let delta = &value["choices"][0]["delta"];
                for field in ["content", "reasoning_content", "reasoning"] {
                    self.text += delta[field].as_str().map_or(0, |text| text.len() as u64);
                }
            }
        }
    }
}

impl Stream for Tap {
    type Item = reqwest::Result<bytes::Bytes>;
    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let next = std::task::ready!(self.inner.as_mut().poll_next(cx));
        if let Some(Ok(bytes)) = &next {
            self.observe(bytes);
        }
        Poll::Ready(next)
    }
}

impl Drop for Tap {
    fn drop(&mut self) {
        if let Some(record) = self.record.take() {
            record.finish(Some(&self.usage), self.text, self.protocol.done);
        }
    }
}

impl Record {
    pub(super) fn new(
        snapshot: Arc<Snapshot>,
        rules: &Compiled,
        context: guard::Context,
        provider: &str,
        model: &str,
        level: Level,
    ) -> Self {
        Self {
            snapshot,
            id: uuid::Uuid::new_v4().to_string(),
            provider: provider.into(),
            model: model.into(),
            context,
            project: rules.projects.first().cloned(),
            level,
            input_estimate: 0,
            started: Instant::now(),
            relayed: false,
        }
    }

    /// Queue the measurement. The server settles the reservation with it.
    pub(super) fn finish(
        self,
        usage: Option<&crate::inference::InferenceUsage>,
        text: u64,
        complete: bool,
    ) {
        let mut tokens = json!({});
        let basis = match usage {
            Some(usage) if usage.input_tokens.is_some() && usage.output_tokens.is_some() => {
                tokens = json!({"input": usage.input_tokens, "output": usage.output_tokens, "cached": usage.cached_tokens});
                "reported"
            }
            Some(_) => {
                tokens = json!({"input": self.input_estimate, "output": text.div_ceil(4)});
                "estimated"
            }
            None => "unavailable",
        };
        let latency = i64::try_from(self.started.elapsed().as_millis()).unwrap_or(i64::MAX);
        let event = AuditEvent::new(Category::ModelUsage, "model.request")
            .target(format!("provider:{}", self.provider))
            .outcome(Outcome::Allowed)
            .execution(if complete { "ok" } else { "failed" })
            .project(self.project.clone())
            .correlation(self.context.conversation.clone())
            .with("model", self.model.clone())
            .with("classification", self.level.label())
            .with("tokenBasis", basis);
        let _ = self.snapshot.record(event);
        if self.relayed {
            return;
        }
        let usage = json!({
            "requestId": self.id,
            "occurredAt": chrono::Utc::now(),
            "projectId": self.project,
            "path": self.context.path.unwrap_or("other"),
            "provider": self.provider,
            "model": self.model,
            "tokens": tokens,
            "tokenBasis": basis,
            "latencyMs": latency,
            "failed": !complete,
        });
        self.snapshot.queue_usage(&self.id, &usage);
    }
}

impl Snapshot {
    /// Identifies content for an approval without revealing it. The device's
    /// own random value keeps the server from guessing short secrets.
    fn fingerprint(&self, items: &BTreeSet<&String>) -> Result<String, String> {
        let salt = self.with_state(|state| match state.meta("salt")? {
            Some(salt) => Ok(salt),
            None => {
                let salt = format!("{}{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4());
                state.set_meta("salt", Some(&salt))?;
                Ok(salt)
            }
        })?;
        Ok(sha256_hex(format!("{salt}\n{items:?}")))
    }
}

#[cfg(test)]
mod tests;
