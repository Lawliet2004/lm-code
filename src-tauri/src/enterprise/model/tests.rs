use super::*;
use crate::enterprise::testing::Managed;
use crate::inference::{Backend, InferenceProvider};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const SECRET: &str = "AKIAQ3EGRZ7XWNPLT5KD";
const ANSWER: &str = concat!(
    "data: {\"choices\":[{\"delta\":{\"content\":\"hello there\"}}]}\n\n",
    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":3}}\n\n",
    "data: [DONE]\n\n"
);

/// A model on this computer that keeps every request it receives.
async fn model(answer: &'static str) -> (Backend, Arc<Mutex<Vec<Value>>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let mut bytes = Vec::new();
            let mut chunk = [0u8; 4096];
            let body = loop {
                let count = socket.read(&mut chunk).await.unwrap();
                bytes.extend_from_slice(&chunk[..count]);
                let Some(end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") else {
                    continue;
                };
                if let Ok(value) = serde_json::from_slice(&bytes[end + 4..]) {
                    break value;
                }
            };
            log.lock().unwrap().push(body);
            let head = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", answer.len());
            socket.write_all(head.as_bytes()).await.unwrap();
            socket.write_all(answer.as_bytes()).await.unwrap();
        }
    });
    let backend = Backend::Local {
        client: reqwest::Client::new(),
        endpoint,
        key: "test-key".into(),
        context_length: 4096,
    };
    (backend, seen)
}

fn payload(text: &str) -> Value {
    json!({"messages":[{"role":"user","content":text}],"max_tokens":500,"stream":true})
}
fn policy(rest: Value) -> Value {
    let mut document = json!({"schema":"lmcode.policy/1"});
    document
        .as_object_mut()
        .unwrap()
        .extend(rest.as_object().unwrap().clone());
    document
}
async fn send(backend: &Backend, chat: &str, text: &str) -> Result<String, String> {
    let context = guard::Context {
        conversation: Some(chat.into()),
        workspace: Some("/work/app".into()),
        path: Some("chat"),
    };
    guard::scope(context, async {
        let response = backend.stream(&payload(text)).await?;
        response.text().await.map_err(|error| error.to_string())
    })
    .await
}

#[tokio::test]
async fn personal_requests_are_sent_unchanged() {
    let (backend, seen) = model(ANSWER).await;
    assert_eq!(send(&backend, "chat", SECRET).await.unwrap(), ANSWER);
    assert_eq!(seen.lock().unwrap()[0], payload(SECRET));
}

#[tokio::test]
async fn a_blocked_provider_model_or_secret_never_reaches_the_network() {
    let (backend, seen) = model(ANSWER).await;
    for document in [
        json!({"providers":{"localInference":"deny"}}),
        json!({"providers":{"allowed":["api:openai"]}}),
        json!({"models":{"maxContextTokens":1}}),
        json!({"dlp":{"detectors":{"cloudCredential":"block"}}}),
        // No server is connected, so nobody can approve it.
        json!({"dlp":{"detectors":{"cloudCredential":"requireApproval"}}}),
    ] {
        let (_policy, _) = Managed::recording(policy(document));
        let error = send(&backend, "chat", SECRET).await.unwrap_err();
        assert!(error.contains("Managed by your organization"), "{error}");
        assert!(!error.contains(SECRET));
    }
    assert!(seen.lock().unwrap().is_empty());
}

#[tokio::test]
async fn redaction_changes_what_is_sent_and_limits_cap_the_answer() {
    let (backend, seen) = model(ANSWER).await;
    let (_policy, state) = Managed::recording(policy(json!({
        "models":{"maxOutputTokens":100},
        "dlp":{"detectors":{"cloudCredential":"redact"}}})));
    // The answer reaches the caller byte for byte.
    assert_eq!(
        send(&backend, "chat", &format!("key {SECRET} end"))
            .await
            .unwrap(),
        ANSWER
    );
    let sent = seen.lock().unwrap()[0].clone();
    assert!(!sent.to_string().contains(SECRET));
    assert_eq!(sent["max_tokens"], 100);

    let state = state.lock().unwrap();
    let events = state.waiting("org", 10).unwrap();
    let actions: Vec<_> = events
        .iter()
        .map(|(_, event)| event["action"].as_str().unwrap())
        .collect();
    assert_eq!(actions, ["content.inspected", "model.request"]);
    assert_eq!(events[0].1["outcome"], "redacted");
    assert!(!format!("{events:?}").contains(SECRET));
    let usage = &state.waiting_usage("org", 10).unwrap()[0].1;
    assert_eq!(
        (&usage["tokenBasis"], &usage["path"]),
        (&json!("reported"), &json!("chat"))
    );
    assert_eq!(
        (&usage["tokens"]["input"], &usage["tokens"]["output"]),
        (&json!(12), &json!(3))
    );
    assert_eq!(usage["failed"], false);
}

#[tokio::test]
async fn a_confirmation_covers_one_secret_in_one_conversation() {
    use crate::enterprise::prompt::tests::{answer, unanswered};
    let (backend, seen) = model(ANSWER).await;
    let (_policy, _) = Managed::recording(policy(
        json!({"dlp":{"detectors":{"cloudCredential":"confirm"}}}),
    ));
    answer(&[false]);
    assert!(send(&backend, "confirm-a", SECRET).await.is_err());
    assert!(seen.lock().unwrap().is_empty());
    answer(&[true]);
    assert!(send(&backend, "confirm-a", SECRET).await.is_ok());
    // The history repeats the same secret without another question.
    assert!(send(&backend, "confirm-a", &format!("again {SECRET}"))
        .await
        .is_ok());
    // Another secret and another conversation are new questions.
    answer(&[false, false]);
    assert!(send(&backend, "confirm-a", "AKIAQ3EGRZ7XWNPLT5KE")
        .await
        .is_err());
    assert!(send(&backend, "confirm-b", SECRET).await.is_err());
    assert_eq!(unanswered(), 0);
}

#[tokio::test]
async fn sensitive_content_keeps_restricting_its_conversation() {
    let (backend, _seen) = model(ANSWER).await;
    let (_policy, state) = Managed::recording(policy(json!({
        "classification":{"rules":[{"by":"detector","value":"cloudCredential","level":"restricted"}],
            "ceilings":[{"destination":"local","max":"confidential"}]},
        "dlp":{"detectors":{"cloudCredential":"warn"}}})));
    assert!(send(&backend, "level", "hello").await.is_ok());
    assert!(send(&backend, "level", SECRET).await.is_err());
    // A summary of the conversation no longer shows the secret itself.
    assert!(send(&backend, "level", "hello").await.is_err());
    assert!(send(&backend, "other", "hello").await.is_ok());
    let stored = state.lock().unwrap().conversation("level").unwrap();
    assert_eq!(stored, Some(("org".into(), Level::Restricted)));
}

#[tokio::test]
async fn an_answer_without_usage_is_estimated_and_marked() {
    let cut = "data: {\"choices\":[{\"delta\":{\"content\":\"hello there\"}}]}\n\n";
    let (backend, _seen) = model(cut).await;
    let (_policy, state) = Managed::recording(policy(json!({})));
    assert_eq!(send(&backend, "chat", "hi").await.unwrap(), cut);
    let state = state.lock().unwrap();
    let usage = &state.waiting_usage("org", 10).unwrap()[0].1;
    assert_eq!(
        (&usage["tokenBasis"], &usage["failed"]),
        (&json!("estimated"), &json!(true))
    );
    assert_eq!(usage["tokens"]["output"], 3);
}
