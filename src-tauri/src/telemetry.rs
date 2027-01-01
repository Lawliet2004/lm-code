//! Numbers about answers for a receiver the person runs, in the format of OpenTelemetry
//! (OTLP over HTTP, JSON). Off until they enter an address. What is sent: agent, model, how
//! long it took, token counts and whether it worked. Never text, file names, paths, threads
//! or error messages.
use crate::{http_client, inference::ResponseMetrics, AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::OnceLock, time::Duration};
use tauri::{AppHandle, Manager};
use tokio::sync::mpsc;

type R<T> = Result<T, String>;
const SETTINGS: &str = "telemetry.v1";
const KEY: &str = "telemetry-header";
/// Answers that end close together travel together.
const GATHER: Duration = Duration::from_secs(5);
const MOST: usize = 200;

#[derive(Clone, Default, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    on: bool,
    /// Without `/v1/traces`, such as `http://localhost:4318`.
    address: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(flatten)]
    settings: Settings,
    has_key: bool,
}

#[derive(Clone, Debug)]
struct Answer {
    agent: String,
    model: String,
    ok: bool,
    ended: u64,
    took_ms: f64,
    first_token_ms: Option<f64>,
    tools_ms: Option<f64>,
    /// Missing when the model did not say. Zero would look like an answer.
    input: Option<u64>,
    output: Option<u64>,
    cached: Option<u64>,
}
static QUEUE: OnceLock<mpsc::Sender<Answer>> = OnceLock::new();

/// Never waits and never fails: an answer must not depend on a receiver.
pub fn answered(agent: &str, ok: bool, metrics: &ResponseMetrics) {
    let Some(queue) = QUEUE.get() else { return };
    let rounds = || metrics.rounds.iter().chain(metrics.children.iter().flat_map(|child| &child.rounds)).map(|round| &round.usage);
    let total = |pick: fn(&crate::inference::InferenceUsage) -> Option<u64>| rounds().filter_map(pick).reduce(|sum, next| sum + next);
    let _ = queue.try_send(Answer {
        agent: agent.into(),
        // A model from a file is called by its name, not by where it is.
        model: if metrics.model.ends_with(".gguf") || metrics.model.starts_with('/') || metrics.model.contains('\\') { metrics.model.rsplit(['/', '\\']).next().unwrap_or_default().into() } else { metrics.model.clone() },
        ok,
        ended: now(),
        took_ms: metrics.total_ms,
        first_token_ms: metrics.rounds.first().and_then(|round| round.first_token_ms),
        tools_ms: metrics.tools_ms,
        input: total(|usage| usage.input_tokens),
        output: total(|usage| usage.output_tokens),
        cached: total(|usage| usage.cached_tokens),
    });
}

pub fn start(app: &AppHandle) {
    let (sender, mut answers) = mpsc::channel(MOST);
    if QUEUE.set(sender).is_err() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(first) = answers.recv().await {
            let state = app.state::<AppState>();
            let on = state.database().and_then(|store| store.setting::<Settings>(SETTINGS)).is_ok_and(|settings| settings.on);
            if !on {
                continue;
            }
            tokio::time::sleep(GATHER).await;
            let mut batch = vec![first];
            while let Ok(next) = answers.try_recv() {
                batch.push(next);
            }
            if let Err(error) = send(&state, &batch).await {
                eprintln!("Could not send telemetry: {error}");
            }
        }
    });
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos() as u64
}

/// The address without a signal at its end. Anything a receiver could mistake is refused.
fn checked(address: &str, has_key: bool) -> R<String> {
    let text = address.trim().trim_end_matches('/');
    let text = ["/v1/traces", "/v1/metrics", "/v1/logs"].iter().find_map(|end| text.strip_suffix(end)).unwrap_or(text);
    let url = reqwest::Url::parse(text).map_err(|_| "Enter the address of your receiver, such as http://localhost:4318.")?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("Enter a plain address without a name, a password or a question mark, such as http://localhost:4318.".into());
    }
    if has_key && url.scheme() == "http" && !crate::providers::is_loopback_base_url(text) {
        return Err("A receiver on another computer that needs a key has to use https.".into());
    }
    Ok(text.to_string())
}

/// `Name: value`, or only the value for `Authorization`.
fn header(text: &str) -> R<(reqwest::header::HeaderName, reqwest::header::HeaderValue)> {
    let (name, value) = match text.split_once(':') {
        Some((name, value)) if !name.contains(' ') => (name.trim(), value.trim()),
        _ => ("authorization", text.trim()),
    };
    let wrong = "Write the key as a header, such as Authorization: Bearer abc.";
    let mut value = reqwest::header::HeaderValue::from_str(value).map_err(|_| wrong)?;
    value.set_sensitive(true);
    Ok((reqwest::header::HeaderName::from_bytes(name.as_bytes()).map_err(|_| wrong)?, value))
}

async fn send(state: &AppState, answers: &[Answer]) -> R<()> {
    let (settings, offline): (Settings, bool) = {
        let store = state.database()?;
        (store.setting(SETTINGS)?, store.setting("offline_mode")?)
    };
    let key = state.vault.open_blocking(KEY).await?.map(|bytes| String::from_utf8(bytes).map_err(|_| "The saved key is damaged. Enter it again.")).transpose()?;
    let address = checked(&settings.address, key.is_some())?;
    let local = crate::providers::is_loopback_base_url(&address);
    if offline && !local {
        return Err("Offline mode is on.".into());
    }
    crate::enterprise::guard::feature(lmcode_enterprise_core::policy::ToolCategory::Network)?;
    deliver(&address, key.as_deref(), answers).await
}

async fn deliver(address: &str, key: Option<&str>, answers: &[Answer]) -> R<()> {
    // A redirect could take the key to another host.
    let policy = http_client::Policy::no_redirects(Duration::from_secs(10));
    let policy = if crate::providers::is_loopback_base_url(address) { policy.no_proxy() } else { policy };
    let client = http_client::client(policy, "Could not reach the receiver.")?;
    for (signal, body) in [("traces", traces(answers)), ("metrics", metrics(answers))] {
        let mut request = client.post(format!("{address}/v1/{signal}")).json(&body);
        if let Some(key) = key {
            let (name, value) = header(key)?;
            request = request.header(name, value);
        }
        let reply = request.send().await.map_err(|error| if error.is_timeout() { "The receiver did not answer in time.".to_string() } else { "Nothing answers at this address.".to_string() })?;
        if !reply.status().is_success() {
            return Err(match reply.status().as_u16() {
                401 | 403 => "The receiver refused the key.".into(),
                404 => format!("There is no receiver at {address}/v1/{signal}."),
                code => format!("The receiver answered {code} for {signal}."),
            });
        }
    }
    Ok(())
}

fn text(key: &str, value: &str) -> Value {
    json!({ "key": key, "value": { "stringValue": value } })
}
/// 64-bit numbers are strings in this format.
fn whole(key: &str, value: u64) -> Value {
    json!({ "key": key, "value": { "intValue": value.to_string() } })
}
fn resource() -> Value {
    json!({ "attributes": [text("service.name", "lm-code"), text("service.version", env!("CARGO_PKG_VERSION")), text("os.type", std::env::consts::OS)] })
}
fn started(answer: &Answer) -> u64 {
    answer.ended.saturating_sub((answer.took_ms.max(0.0) * 1e6) as u64)
}

fn traces(answers: &[Answer]) -> Value {
    let spans: Vec<Value> = answers
        .iter()
        .map(|answer| {
            let mut facts = vec![
                text("gen_ai.operation.name", "chat"),
                text("gen_ai.request.model", &answer.model),
                text("lmcode.agent", &answer.agent),
            ];
            let tokens = [("gen_ai.usage.input_tokens", answer.input), ("gen_ai.usage.output_tokens", answer.output), ("gen_ai.usage.cache_read.input_tokens", answer.cached)];
            facts.extend(tokens.into_iter().filter_map(|(key, value)| Some(whole(key, value?))));
            for (key, value) in [("lmcode.first_token_ms", answer.first_token_ms), ("lmcode.tools_ms", answer.tools_ms)] {
                if let Some(value) = value {
                    facts.push(json!({ "key": key, "value": { "doubleValue": value } }));
                }
            }
            json!({
                "traceId": uuid::Uuid::new_v4().simple().to_string(),
                "spanId": &uuid::Uuid::new_v4().simple().to_string()[..16],
                "name": "answer", "kind": 3,
                "startTimeUnixNano": started(answer).to_string(), "endTimeUnixNano": answer.ended.to_string(),
                "attributes": facts, "status": { "code": if answer.ok { 1 } else { 2 } },
            })
        })
        .collect();
    json!({ "resourceSpans": [{ "resource": resource(), "scopeSpans": [{ "scope": { "name": "lm-code" }, "spans": spans }] }] })
}

fn metrics(answers: &[Answer]) -> Value {
    let who = |answer: &Answer| vec![text("gen_ai.request.model", &answer.model), text("lmcode.agent", &answer.agent)];
    let point = |answer: &Answer, value: u64, more: Value| {
        let mut facts = who(answer);
        facts.push(more);
        json!({ "attributes": facts, "asInt": value.to_string(), "startTimeUnixNano": started(answer).to_string(), "timeUnixNano": answer.ended.to_string() })
    };
    let counts: Vec<Value> = answers.iter().map(|answer| point(answer, 1, text("lmcode.result", if answer.ok { "ok" } else { "error" }))).collect();
    let tokens: Vec<Value> = answers
        .iter()
        .flat_map(|answer| [("input", answer.input), ("output", answer.output)].into_iter().filter_map(move |(kind, amount)| Some(point(answer, amount?, text("gen_ai.token.type", kind)))))
        .collect();
    let times: Vec<Value> = answers
        .iter()
        .map(|answer| {
            let seconds = answer.took_ms.max(0.0) / 1000.0;
            json!({ "attributes": who(answer), "count": "1", "sum": seconds, "min": seconds, "max": seconds, "bucketCounts": ["1"], "explicitBounds": [],
                "startTimeUnixNano": started(answer).to_string(), "timeUnixNano": answer.ended.to_string() })
        })
        .collect();
    // Each value stands for itself (delta), so a restart loses and repeats nothing.
    let sum = |name: &str, unit: &str, points: Vec<Value>| json!({ "name": name, "unit": unit, "sum": { "aggregationTemporality": 1, "isMonotonic": true, "dataPoints": points } });
    json!({ "resourceMetrics": [{ "resource": resource(), "scopeMetrics": [{ "scope": { "name": "lm-code" }, "metrics": [
        sum("lmcode.answers", "{answer}", counts), sum("lmcode.tokens", "{token}", tokens),
        { "name": "lmcode.answer.duration", "unit": "s", "histogram": { "aggregationTemporality": 1, "dataPoints": times } },
    ] }] }] })
}

/// Reads the settings, or saves new ones. `key` is left alone when missing and removed when empty.
#[tauri::command]
pub async fn telemetry(state: tauri::State<'_, AppState>, settings: Option<Settings>, key: Option<String>) -> R<View> {
    if let Some(key) = key.as_deref().map(str::trim) {
        if key.is_empty() {
            state.vault.clear_blocking(KEY).await?;
        } else {
            if key.len() > 4000 {
                return Err("This key is too long.".into());
            }
            crate::secret_refs::check(key)?;
            if !crate::secret_refs::is_reference(key.as_bytes()) {
                header(key)?;
            }
            let address = state.database()?.setting::<Settings>(SETTINGS)?.address;
            if !address.is_empty() {
                checked(&address, true)?;
            }
            state.vault.save_blocking(KEY, key.as_bytes().to_vec()).await?;
        }
    }
    let has_key = state.vault.contains(KEY)?;
    if let Some(mut next) = settings {
        next.address = if next.address.trim().is_empty() { String::new() } else { checked(&next.address, has_key)? };
        next.on &= !next.address.is_empty();
        state.database()?.save_setting(SETTINGS, &next)?;
    }
    Ok(View { settings: state.database()?.setting(SETTINGS)?, has_key })
}

/// Sends one made-up answer, so the person sees whether it arrives.
#[tauri::command]
pub async fn telemetry_test(state: tauri::State<'_, AppState>) -> R<()> {
    send(&state, &[Answer { agent: "test".into(), model: "test".into(), ok: true, ended: now(), took_ms: 1000.0, first_token_ms: None, tools_ms: None, input: None, output: None, cached: None }]).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn answer() -> Answer {
        Answer { agent: "api".into(), model: "m".into(), ok: false, ended: 5_000_000_000, took_ms: 2000.0, first_token_ms: Some(300.0), tools_ms: None, input: Some(10), output: Some(4), cached: None }
    }

    #[test]
    fn an_address_is_cleaned_and_a_key_never_travels_in_the_open() {
        assert_eq!(checked(" http://localhost:4318/v1/traces/ ", true).unwrap(), "http://localhost:4318");
        assert_eq!(checked("https://otel.example.com/team", true).unwrap(), "https://otel.example.com/team");
        assert!(checked("http://10.0.0.5:4318", false).is_ok());
        for (address, has_key) in [("http://10.0.0.5:4318", true), ("ftp://x", false), ("localhost:4318", false), ("https://me:pw@x.example", false), ("https://x.example?key=1", false), ("", false)] {
            assert!(checked(address, has_key).is_err(), "{address}");
        }
    }

    #[test]
    fn a_key_is_a_whole_header_or_the_value_of_authorization() {
        assert_eq!(header("X-Team: abc").unwrap().0.as_str(), "x-team");
        let (name, value) = header("Bearer a:b").unwrap();
        assert_eq!((name.as_str(), value.to_str().unwrap()), ("authorization", "Bearer a:b"));
        assert!(header("X: a\nEvil: b").is_err());
    }

    #[test]
    fn spans_and_numbers_follow_the_format() {
        let span = traces(&[answer()])["resourceSpans"][0]["scopeSpans"][0]["spans"][0].clone();
        assert_eq!((&span["startTimeUnixNano"], &span["endTimeUnixNano"], &span["status"]["code"]), (&json!("3000000000"), &json!("5000000000"), &json!(2)));
        assert_eq!((span["traceId"].as_str().unwrap().len(), span["spanId"].as_str().unwrap().len()), (32, 16));
        assert!(span.to_string().contains("input_tokens") && !span.to_string().contains("cache_read"));
        let all = metrics(&[answer(), answer()]);
        let list = all["resourceMetrics"][0]["scopeMetrics"][0]["metrics"].as_array().unwrap();
        assert_eq!(list.iter().map(|m| m["name"].as_str().unwrap()).collect::<Vec<_>>(), ["lmcode.answers", "lmcode.tokens", "lmcode.answer.duration"]);
        assert_eq!(list[1]["sum"]["dataPoints"].as_array().unwrap().len(), 4);
        assert_eq!(list[2]["histogram"]["dataPoints"][0]["sum"], 2.0);
    }

    #[tokio::test]
    async fn both_signals_arrive_with_the_key_and_a_refusal_is_explained() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let mut seen = Vec::new();
            for status in ["200 OK", "401 Unauthorized"] {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut text = Vec::new();
                let mut buffer = [0; 4096];
                loop {
                    let read = stream.read(&mut buffer).await.unwrap();
                    text.extend_from_slice(&buffer[..read]);
                    let all = String::from_utf8_lossy(&text);
                    if let Some((head, body)) = all.split_once("\r\n\r\n") {
                        let length: usize = head.lines().find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length: ").and_then(|n| n.parse().ok())).unwrap();
                        if body.len() >= length { break; }
                    }
                }
                stream.write_all(format!("HTTP/1.1 {status}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").as_bytes()).await.unwrap();
                seen.push(String::from_utf8_lossy(&text).into_owned());
            }
            seen
        });
        let result = deliver(&address, Some("Bearer secret"), &[answer()]).await;
        assert_eq!(result.unwrap_err(), "The receiver refused the key.");
        let seen = server.await.unwrap();
        assert!(seen[0].starts_with("POST /v1/traces ") && seen[1].starts_with("POST /v1/metrics "));
        assert!(seen.iter().all(|text| text.contains("authorization: Bearer secret")));
    }
}
