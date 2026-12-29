use crate::support::*;
use axum::body::Body;
use axum::response::Response;
use futures_util::StreamExt;
use reqwest::Method;
use serde_json::{json, Value};

const STREAM: &str = "data: {\"id\":\"1\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Hel\"}}]}\n\ndata: {\"id\":\"1\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"function\":{\"name\":\"f\",\"arguments\":\"{}\"}}]}}]}\n\ndata: {\"id\":\"1\",\"choices\":[],\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":20,\"prompt_tokens_details\":{\"cached_tokens\":40}}}\n\ndata: [DONE]\n\n";

async fn upstream() -> Fake {
    Fake::start(|request| async move {
        let body = request.json();
        let usage = json!({"prompt_tokens": 1000, "completion_tokens": 100});
        match (request.path.as_str(), body["model"].as_str().unwrap_or_default()) {
            (_, "broken") => reply(500, json!({"error": {"message": "down"}})),
            (_, "refuses") => reply(400, json!({"error": {"message": "bad tool schema", "type": "invalid_request_error"}})),
            ("/v1/chat/completions", "endless") => {
                let stream = futures_util::stream::unfold(0, |n| async move {
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                    Some((Ok::<_, std::io::Error>("data: {\"choices\":[{\"delta\":{\"content\":\"abcdefgh\"}}]}\n\n"), n + 1))
                });
                Response::builder().header("content-type", "text/event-stream").body(Body::from_stream(stream)).unwrap()
            }
            ("/v1/chat/completions", _) if body["stream"] == true => {
                // Cut in awkward places, also inside a line.
                let parts: Vec<_> = STREAM.as_bytes().chunks(37).map(|part| Ok::<_, std::io::Error>(part.to_vec())).collect();
                Response::builder().header("content-type", "text/event-stream").body(Body::from_stream(futures_util::stream::iter(parts))).unwrap()
            }
            ("/v1/chat/completions", _) => reply(200, json!({"id": "1", "choices": [{"message": {"role": "assistant", "content": "ok"}}], "usage": usage})),
            ("/v1/messages", _) => reply(200, json!({"type": "message", "content": [{"type": "text", "text": "ok"}], "usage": {"input_tokens": 10, "cache_read_input_tokens": 90, "output_tokens": 5}})),
            ("/v1/embeddings", _) => reply(200, json!({"data": [], "usage": {"prompt_tokens": 7}})),
            _ => reply(404, json!({"path": request.path})),
        }
    })
    .await
}

struct Setup<'a> {
    acme: Org<'a>,
    person: Person,
    key: Who,
    provider: uuid::Uuid,
}

async fn setup<'a>(server: &'a Server, fake: &Fake) -> Setup<'a> {
    let acme = server.organization("acme").await;
    let provider = acme.create("/v1/providers", json!({"name": "Internal", "api": "openai", "baseUrl": format!("{}/v1", fake.url), "credential": "upstream-synthetic", "maxRetries": 1})).await;
    acme.create("/v1/models", json!({"providerId": provider, "name": "main", "upstreamName": "real-name", "maxOutputTokens": 1000})).await;
    let person = acme.person("dev", "developer").await;
    let key = Who::Bearer(server.ok(&person.who, Method::POST, "/v1/api-tokens", json!({"name": "k", "purpose": "gateway"})).await["value"].as_str().unwrap().into());
    Setup { acme, person, key, provider }
}

fn ask(model: &str, text: &str) -> Value {
    json!({"model": model, "messages": [{"role": "user", "content": text}]})
}
const CHAT: &str = "/gateway/v1/chat/completions";

#[tokio::test]
async fn requests_pass_through_with_central_credentials() {
    let server = Server::start().await;
    let fake = upstream().await;
    let s = setup(&server, &fake).await;
    let mut body = ask("main", "hello");
    body["tools"] = json!([{"type": "function", "function": {"name": "f", "parameters": {"type": "object"}}}]);
    body["response_format"] = json!({"type": "json_schema", "json_schema": {"name": "x", "schema": {}}});
    let (status, answer) = server.post(&s.key, CHAT, body.clone()).await;
    assert_eq!(status, 200, "{answer}");
    let sent = fake.seen().pop().unwrap();
    assert_eq!(sent.header("authorization"), "Bearer upstream-synthetic");
    let sent = sent.json();
    assert_eq!((&sent["model"], &sent["tools"], &sent["response_format"]), (&json!("real-name"), &body["tools"], &body["response_format"]));
    // The model's own limit applies when the client names none.
    assert_eq!(sent["max_completion_tokens"], 1000);
    assert_eq!(server.post(&s.key, CHAT, json!({"model": "main", "messages": [], "max_tokens": 5000})).await.0, 400);
    assert_eq!(server.post(&s.key, CHAT, ask("other", "x")).await.0, 403);
    assert_eq!(server.post(&Who::Nobody, CHAT, ask("main", "x")).await.0, 401);
    // An upstream error keeps its status and text.
    s.acme.create("/v1/models", json!({"providerId": s.provider, "name": "refuses"})).await;
    let (status, answer) = server.post(&s.key, CHAT, ask("refuses", "x")).await;
    assert_eq!((status, answer["error"]["message"].as_str()), (400, Some("bad tool schema")));
    assert_eq!(server.post(&s.key, "/gateway/v1/responses", json!({"model": "main", "input": "x", "previous_response_id": "r1"})).await.0, 400);
    let usage = server.get(&s.acme.owner.who, "/v1/usage?group=model").await.1;
    assert_eq!((usage[0]["inputTokens"].as_i64(), usage[0]["outputTokens"].as_i64(), usage[0]["unpriced"].as_i64()), (Some(1000), Some(100), Some(1)), "{usage}");
    assert_eq!((&usage[1]["failed"], &usage[1]["inputTokens"]), (&json!(1), &Value::Null));
    let trail = server.get(&s.acme.owner.who, "/v1/audit?category=modelUsage").await.1.to_string();
    assert!(!trail.contains("hello") && !trail.contains("upstream-synthetic"));
}

#[tokio::test]
async fn claude_requests_use_the_claude_format() {
    let server = Server::start().await;
    let fake = upstream().await;
    let s = setup(&server, &fake).await;
    let provider = s.acme.create("/v1/providers", json!({"name": "Claude", "api": "anthropic", "baseUrl": format!("{}/v1", fake.url), "credential": "claude-synthetic"})).await;
    s.acme.create("/v1/models", json!({"providerId": provider, "name": "claude"})).await;
    let Who::Bearer(key) = &s.key else { unreachable!() };
    let send = |model: &str| server.http.post(format!("{}/gateway/v1/messages", server.base)).header("x-api-key", key).header("anthropic-version", "2023-06-01").header("anthropic-beta", "tools-1").json(&json!({"model": model, "max_tokens": 50, "messages": []})).send();
    let response = send("claude").await.unwrap();
    assert_eq!(response.status(), 200);
    let sent = fake.seen().pop().unwrap();
    assert_eq!((sent.header("x-api-key"), sent.header("anthropic-version"), sent.header("anthropic-beta")), ("claude-synthetic", "2023-06-01", "tools-1"));
    let usage = server.get(&s.acme.owner.who, "/v1/usage").await.1;
    assert_eq!((usage[0]["inputTokens"].as_i64(), usage[0]["cachedTokens"].as_i64()), (Some(100), Some(90)));
    let refused: Value = send("main").await.unwrap().json().await.unwrap();
    assert_eq!((refused["type"].as_str(), refused["error"]["type"].as_str()), (Some("error"), Some("permission_error")));
}

#[tokio::test]
async fn streams_arrive_unchanged_and_are_metered() {
    let server = Server::start().await;
    let fake = upstream().await;
    let s = setup(&server, &fake).await;
    let mut body = ask("main", "x");
    body["stream"] = json!(true);
    let text = server.request(&s.key, Method::POST, CHAT).json(&body).send().await.unwrap().text().await.unwrap();
    // The usage event was added by the gateway, so it is not passed on.
    let expected: String = STREAM.split_inclusive("\n\n").filter(|event| !event.contains("\"usage\"")).collect();
    assert_eq!(text, expected);
    body["stream_options"] = json!({"include_usage": true});
    let text = server.request(&s.key, Method::POST, CHAT).json(&body).send().await.unwrap().text().await.unwrap();
    assert_eq!(text, STREAM);
    let usage = server.get(&s.acme.owner.who, "/v1/usage").await.1[0].clone();
    assert_eq!((usage["requests"].as_i64(), usage["inputTokens"].as_i64(), usage["cachedTokens"].as_i64(), usage["toolCalls"].as_i64()), (Some(2), Some(200), Some(80), Some(2)));

    // A client that disconnects is still recorded, as an estimate.
    s.acme.create("/v1/models", json!({"providerId": s.provider, "name": "endless"})).await;
    let mut body = ask("endless", "x");
    body["stream"] = json!(true);
    let mut stream = server.request(&s.key, Method::POST, CHAT).json(&body).send().await.unwrap().bytes_stream();
    for _ in 0..3 {
        stream.next().await.unwrap().unwrap();
    }
    drop(stream);
    let mut found = json!(null);
    for _ in 0..100 {
        found = server.get(&s.acme.owner.who, "/v1/usage?model=endless").await.1;
        if found[0]["requests"] == 1 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(found[0]["requests"] == 1 && found[0]["outputTokens"].as_i64().unwrap() > 0, "{found}");
}

#[tokio::test]
async fn policy_and_dlp_stop_a_request_before_it_leaves() {
    let server = Server::start().await;
    let fake = upstream().await;
    let s = setup(&server, &fake).await;
    let rule = |action: &str, detector: &str| json!({"dlp": {"detectors": {detector: action}}});
    let block = s.acme.policy("Block", rule("block", "cloudCredential"), everywhere()).await;
    s.acme.policy("Redact", rule("redact", "email"), everywhere()).await;
    let before = fake.seen().len();
    let secret = "key AKIAIOSFODNN7ABCDEFG";
    for text in [secret.to_string(), json!({"nested": secret}).to_string()] {
        let (status, answer) = server.post(&s.key, CHAT, ask("main", &text)).await;
        assert_eq!(status, 403, "{answer}");
        assert!(!answer.to_string().contains("AKIAIOSFODNN7ABCDEFG"));
    }
    // Also inside tool results and tool definitions.
    let hidden = json!({"model": "main", "messages": [{"role": "tool", "tool_call_id": "c", "content": [{"type": "text", "text": secret}]}]});
    assert_eq!(server.post(&s.key, CHAT, hidden).await.0, 403);
    assert_eq!(fake.seen().len(), before);
    assert_eq!(server.post(&s.key, CHAT, ask("main", "write to ann@acme-synthetic.com please")).await.0, 200);
    let sent = String::from_utf8(fake.seen().pop().unwrap().body.to_vec()).unwrap();
    assert!(!sent.contains("ann@acme-synthetic.com") && sent.contains("please"), "{sent}");
    assert!(!server.get(&s.acme.owner.who, "/v1/audit").await.1.to_string().contains("ann@acme-synthetic.com\",\"write"));

    server.ok(&s.acme.owner.who, Method::PUT, &format!("/v1/policies/{block}/assignments"), json!([])).await;
    s.acme.policy("Models", json!({"models": {"blocked": ["main"]}}), json!([{"scope": "user", "scopeId": s.person.id}])).await;
    let count = fake.seen().len();
    assert_eq!(server.post(&s.key, CHAT, ask("main", "x")).await.0, 403);
    assert_eq!(server.get(&s.key, "/gateway/v1/models").await.1["data"], json!([]));
    assert_eq!(fake.seen().len(), count);
    let kinds = server.get(&s.acme.owner.who, "/v1/incidents").await.1.to_string();
    assert!(kinds.contains("dlpBlocked") && kinds.contains("unapprovedModel"));
}

#[tokio::test]
async fn another_model_answers_only_when_policy_allows_it() {
    let server = Server::start().await;
    let fake = upstream().await;
    let s = setup(&server, &fake).await;
    let o = &s.acme.owner.who;
    let main = server.get(o, "/v1/models").await.1[0]["id"].clone();
    s.acme.create("/v1/models", json!({"providerId": s.provider, "name": "broken", "fallbackId": main})).await;
    assert_eq!(server.post(&s.key, CHAT, ask("broken", "x")).await.0, 500);
    s.acme.policy("Fallback", json!({"providers": {"fallback": "allow"}}), everywhere()).await;
    let response = server.request(&s.key, Method::POST, CHAT).json(&ask("broken", "x")).send().await.unwrap();
    assert_eq!((response.status().as_u16(), response.headers()["x-lmcode-model"].to_str().unwrap(), response.headers()["x-lmcode-fallback"].to_str().unwrap()), (200, "main", "true"));
    // The other model has to be permitted by itself.
    s.acme.policy("Models", json!({"models": {"blocked": ["main"]}}), everywhere()).await;
    assert_eq!(server.post(&s.key, CHAT, ask("broken", "x")).await.0, 500);
}

#[tokio::test]
async fn a_hard_budget_stops_spending() {
    let server = Server::start().await;
    let fake = upstream().await;
    let s = setup(&server, &fake).await;
    let o = &s.acme.owner.who;
    s.acme.create("/v1/budgets", json!({"name": "Team", "scope": "organization", "period": "monthly", "limitMicros": 5_000, "hard": true})).await;
    let (status, answer) = server.post(&s.key, CHAT, ask("main", "x")).await;
    assert_eq!((status, answer["error"]["code"].as_str()), (402, Some("budget_exceeded")), "{answer}");
    // One dollar for a million input tokens, two for output.
    server.ok(o, Method::POST, "/v1/prices", json!({"provider": "*", "model": "main", "inputMicros": 1_000_000, "outputMicros": 2_000_000})).await;
    let before = fake.seen().len();
    let mut answers = Vec::new();
    for _ in 0..6 {
        answers.push(server.post(&s.key, CHAT, ask("main", "x")).await.0);
    }
    // Each request costs 1200 and holds a little over 2000 first.
    assert_eq!(answers, [200, 200, 200, 402, 402, 402]);
    assert_eq!(fake.seen().len(), before + 3);
    let budget = server.get(o, "/v1/budgets").await.1[0]["current"].clone();
    assert_eq!((budget["spentMicros"].as_i64(), budget["reservedMicros"].as_i64()), (Some(3600), Some(0)));
}
