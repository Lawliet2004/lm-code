use super::*;

/// The links and problems are shared by the whole process, so these tests take turns.
static TURN: Mutex<()> = Mutex::new(());

fn fixture() -> (tempfile::TempDir, AppState) {
    let temp = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(temp.path());
    lock(&INVITES).clear();
    act(&state, "set", &json!({"on": true, "network": false})).unwrap();
    (temp, state)
}
fn get(path: &str, cookie: &str) -> Raw {
    let (path, query) = path.split_once('?').unwrap_or((path, ""));
    Raw { method: "GET".into(), path: path.into(), query: url::form_urlencoded::parse(query.as_bytes()).into_owned().collect(), headers: [("cookie".to_string(), format!("other=1; {COOKIE}={cookie}"))].into(), body: Vec::new() }
}
fn post(path: &str, cookie: &str, body: Value) -> Raw {
    let mut raw = get(path, cookie);
    raw.method = "POST".into();
    raw.headers.insert("x-lmcode".into(), "1".into());
    raw.headers.insert("user-agent".into(), "Mozilla/5.0 (iPhone; CPU iPhone OS 20_0 like Mac OS X) AppleWebKit/605.1.15 Version/20.0 Mobile Safari/604.1".into());
    raw.body = body.to_string().into_bytes();
    raw
}
async fn call(state: &AppState, raw: Raw) -> (u16, Value, String) {
    let reply = route(state, &raw).await.unwrap_or_else(|reply| reply);
    let value = serde_json::from_slice(&reply.body).unwrap_or(Value::Null);
    (reply.code, value, reply.extra)
}
/// Pairs a device and returns its cookie.
async fn device_with(state: &AppState, scope: &str) -> String {
    let code = act(state, "invite", &json!({"scope": scope})).unwrap()["code"].as_str().unwrap().to_string();
    let (status, body, extra) = call(state, post("/api/pair", "", json!({"code": code}))).await;
    assert_eq!((status, body["scope"].as_str()), (200, Some(scope)));
    assert!(extra.contains("HttpOnly; SameSite=Strict\r\n") && !extra.contains("Secure"));
    extra.split_once(&format!("{COOKIE}=")).unwrap().1.split(';').next().unwrap().to_string()
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn a_link_lets_one_device_in_once() {
    let _turn = lock(&TURN);
    let (_temp, state) = fixture();
    // The page itself is open to everyone. It holds nothing, and nothing else of the app is there.
    assert_eq!(file(&get("/", "")).as_deref(), Some("device/index.html"));
    assert_eq!(file(&get("/assets/index-Bc_1.js", "")).as_deref(), Some("device/assets/index-Bc_1.js"));
    for path in ["/index.js", "/assets/../index.html", "/assets/..", "/assets/a/b.js", "/assets/%2e%2e", "/api/state"] {
        assert_eq!(file(&get(path, "")), None, "{path}");
    }
    assert!(PAGE.starts_with("Content-Security-Policy: default-src 'none'; script-src 'self';") && !PAGE.contains("unsafe"));
    assert_eq!(call(&state, get("/api/state", "")).await.0, 401);
    assert_eq!(call(&state, get("/etc/passwd", "")).await.0, 404);
    let code = act(&state, "invite", &json!({"scope": "read"})).unwrap()["code"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 64);
    // A page of another site cannot send the header.
    let mut foreign = post("/api/pair", "", json!({"code": code}));
    foreign.headers.remove("x-lmcode");
    assert_eq!(call(&state, foreign).await.0, 403);
    assert_eq!(call(&state, post("/api/pair", "", json!({"code": "guess"}))).await.0, 401);
    let (status, _, extra) = call(&state, post("/api/pair", "", json!({"code": code}))).await;
    assert_eq!(status, 200);
    let cookie = extra.split_once(&format!("{COOKIE}=")).unwrap().1.split(';').next().unwrap().to_string();
    assert_eq!(call(&state, post("/api/pair", "", json!({"code": code}))).await.0, 401);
    assert_eq!(call(&state, get("/api/state", &cookie)).await.0, 200);
    assert_eq!(call(&state, get("/api/state", &"0".repeat(64))).await.0, 401);
    // Neither the code nor the cookie is written down anywhere.
    let status = act(&state, "status", &Value::Null).unwrap();
    assert_eq!(status["sessions"][0]["name"], "Safari on iPhone");
    let saved = state.database().unwrap().setting::<Value>(KEY).unwrap().to_string();
    assert!(!saved.contains(&cookie) && !saved.contains(&code) && !status.to_string().contains(&hash(&cookie)));
    // A link that is too old.
    let late = act(&state, "invite", &json!({"scope": "read"})).unwrap()["code"].as_str().unwrap().to_string();
    lock(&INVITES)[0].until = now() - 1;
    assert_eq!(call(&state, post("/api/pair", "", json!({"code": late}))).await.0, 401);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn a_device_does_only_what_it_may() {
    let _turn = lock(&TURN);
    let (_temp, state) = fixture();
    let id = {
        let db = state.database().unwrap();
        let id = db.create_conversation().unwrap().id;
        db.append_message(&id, "user", "Hello", "complete").unwrap();
        id
    };
    let (reads, writes) = (device_with(&state, "read").await, device_with(&state, "write").await);
    let message = json!({"id": id, "text": "Go on"});
    assert_eq!(call(&state, post("/api/send", &reads, message.clone())).await.0, 403);
    assert_eq!(call(&state, post("/api/stop", &reads, json!({"id": id}))).await.0, 403);
    let (status, body, _) = call(&state, post("/api/send", &writes, message.clone())).await;
    assert_eq!((status, body["id"].as_str()), (202, Some(id.as_str())));
    assert_eq!(call(&state, post("/api/answer", &writes, json!({"id": "x", "allow": true}))).await.0, 403);
    let approves = device_with(&state, "approve").await;
    // Only what an agent is asking right now can be answered.
    let (secret, _wait) = state.approvals.request().unwrap();
    assert_eq!(call(&state, post("/api/answer", &approves, json!({"id": secret, "allow": true}))).await.0, 409);
    let mut foreign = post("/api/send", &writes, message);
    foreign.headers.remove("x-lmcode");
    assert_eq!(call(&state, foreign).await.0, 403);
    // So does giving more of it, or less.
    let list = act(&state, "status", &Value::Null).unwrap();
    let reader = list["sessions"][0]["id"].as_str().unwrap();
    act(&state, "scope", &json!({"id": reader, "scope": "write"})).unwrap();
    assert_eq!(call(&state, post("/api/stop", &reads, json!({"id": id}))).await.0, 200);
    act(&state, "scope", &json!({"id": reader, "scope": "read"})).unwrap();
    assert_eq!(call(&state, post("/api/stop", &reads, json!({"id": id}))).await.0, 403);
    act(&state, "set", &json!({"on": false})).unwrap();
    assert_eq!(call(&state, get("/api/state", &reads)).await.0, 403);
    act(&state, "set", &json!({"on": true})).unwrap();
    // Taking access away counts at once.
    let phone = list["sessions"][1]["id"].as_str().unwrap();
    act(&state, "revoke", &json!({"id": phone})).unwrap();
    assert_eq!(call(&state, get("/api/state", &writes)).await.0, 401);
    assert_eq!(call(&state, get("/api/state", &reads)).await.0, 200);
    assert_eq!(call(&state, post("/api/leave", &reads, json!({}))).await.0, 200);
    assert_eq!(call(&state, get("/api/state", &reads)).await.0, 401);
    act(&state, "revokeAll", &Value::Null).unwrap();
    assert_eq!(call(&state, get("/api/state", &approves)).await.0, 401);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn a_guest_sees_one_thread_and_only_suggests() {
    let _turn = lock(&TURN);
    let (_temp, state) = fixture();
    let (shared, other) = {
        let db = state.database().unwrap();
        let ids = [db.create_conversation().unwrap().id, db.create_conversation().unwrap().id];
        for id in &ids {
            db.append_message(id, "user", "Hello", "complete").unwrap();
        }
        let mut index: ws::WorkspaceIndex = db.setting("workspace_index_v1").unwrap();
        index.projects.push(ws::Project { id: "p".into(), name: "Private".into(), path: "/p".into() });
        db.save_setting("workspace_index_v1", &index).unwrap();
        (ids[0].clone(), ids[1].clone())
    };
    let ask = |input: Value| act(&state, "invite", &input);
    assert!(ask(json!({"scope": "write", "thread": shared, "hours": 24})).is_err());
    assert!(ask(json!({"scope": "read", "thread": shared, "hours": 0})).is_err());
    assert!(ask(json!({"scope": "read", "thread": "gone", "hours": 24})).is_err());
    assert!(ask(json!({"scope": "suggest"})).is_err());
    let code = ask(json!({"scope": "suggest", "thread": shared, "hours": 24, "name": "Sam"})).unwrap()["code"].as_str().unwrap().to_string();
    let (_, _, extra) = call(&state, post("/api/pair", "", json!({"code": code}))).await;
    let guest = extra.split_once(&format!("{COOKIE}=")).unwrap().1.split(';').next().unwrap().to_string();

    let (_, list, _) = call(&state, get("/api/state", &guest)).await;
    assert_eq!(list["threads"].as_array().unwrap().len(), 1);
    assert_eq!((list["guest"]["thread"].as_str(), list["projects"].as_array().unwrap().len()), (Some(shared.as_str()), 0));
    assert_eq!(call(&state, get(&format!("/api/thread?id={shared}"), &guest)).await.0, 200);
    assert_eq!(call(&state, get(&format!("/api/thread?id={other}"), &guest)).await.0, 404);
    // What it writes waits for the person here. It starts nothing.
    let (status, body, _) = call(&state, post("/api/send", &guest, json!({"id": shared, "text": " Try it with dark mode "}))).await;
    assert_eq!((status, &body["suggested"], &body["id"]), (202, &json!(true), &Value::Null));
    assert_eq!(call(&state, post("/api/send", &guest, json!({"id": other, "text": "x"}))).await.0, 404);
    assert_eq!(call(&state, post("/api/send", &guest, json!({"text": "x"}))).await.0, 404);
    assert_eq!(call(&state, post("/api/stop", &guest, json!({"id": shared}))).await.0, 403);
    let view = act(&state, "status", &Value::Null).unwrap();
    let waiting = &view["suggestions"][0];
    assert_eq!((waiting["from"].as_str(), waiting["text"].as_str(), waiting["thread"].as_str()), (Some("Sam"), Some("Try it with dark mode"), Some(shared.as_str())));
    act(&state, "dropSuggestion", &json!({"id": waiting["id"]})).unwrap();
    assert!(act(&state, "status", &Value::Null).unwrap()["suggestions"].as_array().unwrap().is_empty());
    // More access is for devices of one's own.
    let id = view["sessions"][0]["id"].clone();
    assert!(act(&state, "scope", &json!({"id": id, "scope": "write"})).is_err());
    act(&state, "scope", &json!({"id": id, "scope": "read"})).unwrap();
    assert_eq!(call(&state, post("/api/send", &guest, json!({"id": shared, "text": "x"}))).await.0, 403);
    // The visit ends by itself.
    change(&state, |book| { book.sessions[0].until = Some(now() - 1); Ok(()) }).unwrap();
    assert_eq!(call(&state, get("/api/state", &guest)).await.0, 401);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn only_threads_of_the_sidebar_are_there() {
    let _turn = lock(&TURN);
    let (_temp, state) = fixture();
    let cookie = device_with(&state, "write").await;
    let (open, side) = {
        let db = state.database().unwrap();
        let ids = [db.create_conversation().unwrap().id, db.create_conversation().unwrap().id];
        db.append_message(&ids[0], "user", r#"{"kind":"lmcode-attachments-v1","text":"Look","attachments":[{"name":"plan.png","content":"SECRETDATA"}]}"#, "complete").unwrap();
        db.append_message(&ids[0], "tool", "tool output", "complete").unwrap();
        db.append_message(&ids[1], "user", "private", "complete").unwrap();
        let mut index: ws::WorkspaceIndex = db.setting("workspace_index_v1").unwrap();
        index.tasks.entry(ids[1].clone()).or_default().side_chat = true;
        db.save_setting("workspace_index_v1", &index).unwrap();
        (ids[0].clone(), ids[1].clone())
    };
    let (_, list, _) = call(&state, get("/api/state", &cookie)).await;
    let ids: Vec<_> = list["threads"].as_array().unwrap().iter().map(|thread| thread["id"].as_str().unwrap()).collect();
    assert_eq!(ids, [open.as_str()]);
    assert_eq!(list["threads"][0]["title"], "New thread");
    let (_, body, _) = call(&state, get(&format!("/api/thread?id={open}"), &cookie)).await;
    assert_eq!(body["messages"].as_array().unwrap().len(), 1);
    assert_eq!(body["messages"][0]["text"], "Look\n\n[plan.png]");
    assert!(body["run"].is_null());
    assert_eq!(call(&state, get(&format!("/api/thread?id={side}"), &cookie)).await.0, 404);
    assert_eq!(call(&state, post("/api/send", &cookie, json!({"id": side, "text": "x"}))).await.0, 404);
    assert_eq!(call(&state, post("/api/send", &cookie, json!({"project": "none", "text": "x"}))).await.0, 409);
    let (status, body, _) = call(&state, post("/api/send", &cookie, json!({"text": "Tidy the readme\nand more"}))).await;
    assert_eq!(status, 202);
    let made = body["id"].as_str().unwrap();
    assert_eq!(state.database().unwrap().list_conversations().unwrap().iter().find(|thread| thread.id == made).unwrap().title, "Tidy the readme");
}

#[test]
fn computers_reached_through_ssh_do_not_share_a_sign_in() {
    let named = |host: &str| { let mut raw = get("/", ""); raw.headers.insert("host".into(), host.into()); cookie(&raw) };
    assert_eq!(named("192.168.1.20:47832"), "lmcode_session");
    assert_eq!(named("box.tail1.ts.net"), "lmcode_session");
    assert_eq!(named("localhost:47832"), "lmcode_session_47832");
    assert_eq!(named("localhost:50123"), "lmcode_session_50123");
    assert_eq!(named("localhost:1; x"), "lmcode_session");
}

#[test]
fn strangers_cannot_even_connect() {
    let ip = |text: &str| text.parse::<IpAddr>().unwrap();
    for near in ["127.0.0.1", "192.168.1.7", "10.0.0.3", "172.20.1.1", "100.101.102.103", "169.254.3.3", "::1", "fd00::1", "fe80::1", "::ffff:192.168.1.7"] {
        assert!(private(ip(near)), "{near}");
    }
    for far in ["8.8.8.8", "100.63.0.1", "172.32.0.1", "2001:4860:4860::8888", "::ffff:8.8.8.8"] {
        assert!(!private(ip(far)), "{far}");
    }
}

#[test]
fn sharing_is_off_until_it_is_turned_on() {
    let book = Book::default();
    assert!(!book.on && addresses(&book, None).is_empty());
    let mut book = Book { sessions: vec![Session { id: "a".into(), hash: String::new(), name: "x".into(), scope: Scope::Read, created_at: 0, last_seen: 5, only: None, until: None, waiting: false, app: false }], ..Book::default() };
    book.expire(IDLE);
    assert_eq!(book.sessions.len(), 1);
    book.expire(IDLE + 6);
    assert!(book.sessions.is_empty());
    assert!(Scope::Approve > Scope::Write && Scope::Write > Scope::Read);
}

#[test]
fn a_browser_gets_a_readable_name() {
    for (agent, name) in [
        ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/149.0 Safari/537.36 Edg/149.0", "Edge on Windows"),
        ("Mozilla/5.0 (Linux; Android 17; Pixel 9) AppleWebKit/537.36 Chrome/149.0 Mobile Safari/537.36", "Chrome on Android"),
        ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:150.0) Gecko/20100101 Firefox/150.0", "Firefox on Mac"),
        ("curl/8.18", "Unknown device"),
    ] {
        assert_eq!(device(agent), name);
    }
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn a_new_device_can_wait_for_a_yes() {
    let _turn = lock(&TURN);
    let (_temp, state) = fixture();
    let before = device_with(&state, "read").await;
    act(&state, "confirm", &json!({"on": true})).unwrap();
    let cookie = device_with(&state, "approve").await;
    for raw in [get("/api/state", &cookie), get("/api/events", &cookie), post("/api/leave", &cookie, json!({}))] {
        assert_eq!(call(&state, raw).await.0, 403);
    }
    assert_eq!(call(&state, get("/api/state", &before)).await.0, 200, "paired before");
    let status = act(&state, "status", &Value::Null).unwrap();
    let waiting = status["sessions"].as_array().unwrap().iter().find(|session| session["waiting"] == true).unwrap()["id"].clone();
    act(&state, "allow", &json!({"id": waiting})).unwrap();
    assert_eq!(call(&state, get("/api/state", &cookie)).await.0, 200);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn an_app_reaches_threads_with_its_key_and_nothing_else() {
    let _turn = lock(&TURN);
    let (_temp, state) = fixture();
    let id = {
        let db = state.database().unwrap();
        let id = db.create_conversation().unwrap().id;
        db.append_message(&id, "user", "Hello", "complete").unwrap();
        db.append_message(&id, "assistant", "Hi there", "complete").unwrap();
        id
    };
    for scope in ["approve", "suggest"] {
        assert!(act(&state, "connectApp", &json!({"name": "X", "scope": scope})).is_err(), "{scope}");
    }
    let key = |scope: &str| act(&state, "connectApp", &json!({"name": "Codex", "scope": scope})).unwrap()["key"].as_str().unwrap().to_string();
    let (reads, writes) = (key("read"), key("write"));
    let ask = |key: &str, body: Value| {
        let mut raw = post("/mcp", "", body);
        raw.headers.remove("x-lmcode");
        raw.headers.insert("authorization".into(), format!("Bearer {key}"));
        raw
    };
    let tool = |name: &str, args: Value| json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}});
    let (code, hello, _) = call(&state, ask(&reads, json!({"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}))).await;
    assert_eq!((code, hello["result"]["protocolVersion"].as_str()), (200, Some("2025-06-18")));
    assert_eq!(call(&state, ask(&reads, json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))).await.0, 202);
    let names = |list: &Value| list["result"]["tools"].as_array().unwrap().len();
    assert_eq!(names(&call(&state, ask(&reads, json!({"id": 2, "method": "tools/list"}))).await.1), 3);
    assert_eq!(names(&call(&state, ask(&writes, json!({"id": 2, "method": "tools/list"}))).await.1), 6);
    // Waiting ends at once when nothing runs.
    let (_, read, _) = call(&state, ask(&reads, tool("lmcode_thread_wait", json!({"thread": id})))).await;
    let text = read["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("Hi there") && text.contains(r#""state":"idle""#), "{text}");
    let (_, refused, _) = call(&state, ask(&reads, tool("lmcode_thread_send", json!({"thread": id, "message": "Go"})))).await;
    assert_eq!(refused["result"]["isError"], true);
    let sent = route(&state, &ask(&writes, tool("lmcode_thread_send", json!({"thread": id, "message": "Go"})))).await.ok().unwrap();
    assert_eq!(sent.message.map(|message| (message.thread, message.text)), Some((id.clone(), "Go".into())));
    // A page in a browser, a wrong key, a device's cookie and a key used as a cookie.
    let mut page = ask(&writes, tool("lmcode_threads", json!({})));
    page.headers.insert("origin".into(), "https://evil.example".into());
    assert_eq!(call(&state, page).await.0, 403);
    assert_eq!(call(&state, ask(&"0".repeat(64), json!({"id": 1, "method": "ping"}))).await.0, 401);
    let device = device_with(&state, "approve").await;
    assert_eq!(call(&state, ask(&device, json!({"id": 1, "method": "ping"}))).await.0, 401);
    assert_eq!(call(&state, get("/api/state", &writes)).await.0, 401);
    let status = act(&state, "status", &Value::Null).unwrap();
    assert!(!status.to_string().contains(&writes));
    let app = status["sessions"].as_array().unwrap().iter().find(|one| one["scope"] == "write").unwrap()["id"].clone();
    assert!(act(&state, "scope", &json!({"id": app, "scope": "approve"})).is_err());
    act(&state, "revoke", &json!({"id": app})).unwrap();
    assert_eq!(call(&state, ask(&writes, json!({"id": 1, "method": "ping"}))).await.0, 401);
}
