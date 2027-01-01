//! LM Code's own tools for connected agents: work with other agents, and read
//! the parts of a thread a handoff left out.
//!
//! Agents speak MCP over the standard input and output of a program they start.
//! That program is this executable with `--agent-tools`. It only forwards lines
//! to the running app over a loopback socket. A random token names the agent
//! process, and only while a turn runs does it stand for a thread.

use super::types::ProviderDriverKind;
use crate::delegation::{self, Host, Order, Parent};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, Read, Write},
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex, PoisonError},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    sync::{mpsc, OnceCell},
};

pub const SERVER: &str = "lmcode";
pub const FLAG: &str = "--agent-tools";
const PORT: &str = "LMCODE_TOOLS_PORT";
const TOKEN: &str = "LMCODE_TOOLS_TOKEN";
const MAX_LINE: usize = 1024 * 1024;
/// Below the shortest time an agent waits for a tool.
const PATIENCE: Duration = Duration::from_secs(50);
const GONE: &str = "No turn is running in this thread, so LM Code's tools are not available.";

/// The turn an agent process works on.
#[derive(Clone)]
pub struct Caller {
    pub host: Host,
    pub parent: Parent,
}

type Seats = HashMap<String, Option<Arc<Caller>>>;
static SEATS: LazyLock<Mutex<Seats>> = LazyLock::new(Default::default);

fn seats() -> std::sync::MutexGuard<'static, Seats> {
    SEATS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One agent process. Its token dies with it.
pub struct Ticket {
    port: u16,
    token: String,
    program: PathBuf,
}

impl Drop for Ticket {
    fn drop(&mut self) {
        seats().remove(&self.token);
    }
}

/// The time an agent process works for a turn.
pub struct Seated(String);

impl Drop for Seated {
    fn drop(&mut self) {
        if let Some(seat) = seats().get_mut(&self.0) {
            *seat = None;
        }
    }
}

/// Whether agents get these tools. An organization's rules do not cover them,
/// and the Subagents switch in the tool settings turns them off.
pub fn offered(store: &crate::store::Store, driver: ProviderDriverKind) -> bool {
    use ProviderDriverKind::*;
    // Grok and OpenCode take servers only from the user's own configuration, Pi
    // knows none, and Muse does not say whether its preview takes them.
    matches!(driver, Claude | Codex | Antigravity | Copilot | Cursor | Kiro | Fx | Acp)
        && Host::current().is_some()
        && crate::enterprise::current().is_none()
        && crate::capabilities::ToolPolicy::resolve(store)
            .denial_for_alias("subagent")
            .is_none()
}

/// This program, also after an update has replaced it on disk.
fn program() -> Option<PathBuf> {
    #[cfg(test)]
    if let Some(built) = std::env::var_os("LMCODE_TEST_PROGRAM") {
        return Some(built.into());
    }
    let path = std::env::current_exe().ok()?;
    if path.is_file() {
        return Some(path);
    }
    let text = path.to_string_lossy();
    let path = PathBuf::from(text.strip_suffix(" (deleted)")?);
    path.is_file().then_some(path)
}

/// `None` when the tools cannot be offered. The agent then works without them.
pub async fn issue() -> Option<Ticket> {
    static LISTENING: OnceCell<Option<u16>> = OnceCell::const_new();
    let program = program()?;
    let port = (*LISTENING
        .get_or_init(|| async {
            // The app's runtime outlives every turn.
            tauri::async_runtime::spawn(async {
                let listener = TcpListener::bind(("127.0.0.1", 0)).await.ok()?;
                let port = listener.local_addr().ok()?.port();
                tauri::async_runtime::spawn(listen(listener));
                Some(port)
            })
            .await
            .ok()
            .flatten()
        })
        .await)?;
    let token = uuid::Uuid::new_v4().simple().to_string();
    seats().insert(token.clone(), None);
    Some(Ticket {
        port,
        token,
        program,
    })
}

impl Ticket {
    pub fn seat(&self, caller: Caller) -> Seated {
        seats().insert(self.token.clone(), Some(Arc::new(caller)));
        Seated(self.token.clone())
    }

    /// For the environment of an agent that hands it on to its servers.
    pub fn environment(&self) -> [(String, String); 2] {
        [
            (PORT.into(), self.port.to_string()),
            (TOKEN.into(), self.token.clone()),
        ]
    }

    pub fn acp(&self) -> Value {
        let env: Vec<Value> = self
            .environment()
            .iter()
            .map(|(name, value)| json!({"name":name,"value":value}))
            .collect();
        json!({"name":SERVER,"command":self.program,"args":[FLAG],"env":env})
    }

    /// The token stays out of the arguments, which other users can list.
    pub fn claude(&self) -> Vec<String> {
        let env: serde_json::Map<String, Value> = [PORT, TOKEN]
            .into_iter()
            .map(|name| (name.to_owned(), json!(format!("${{{name}}}"))))
            .collect();
        let config = json!({"mcpServers":{SERVER:{
            "command":self.program,"args":[FLAG],"env":env
        }}});
        vec!["--mcp-config".into(), config.to_string()]
    }

    pub fn codex(&self) -> Vec<String> {
        // JSON strings and arrays are also TOML.
        let set = |key: &str, value: Value| format!("mcp_servers.{SERVER}.{key}={value}");
        [
            set("command", json!(self.program)),
            set("args", json!([FLAG])),
            set("env_vars", json!([PORT, TOKEN])),
            set("tool_timeout_sec", json!(120)),
        ]
        .into_iter()
        .flat_map(|value| ["-c".to_owned(), value])
        .collect()
    }
}

/// Claude names tools exactly, so the ones that change nothing need no question.
pub fn is_harmless(tool: &str) -> bool {
    tool.strip_prefix("mcp__lmcode__")
        .is_some_and(|name| matches!(name, "list_agents" | "wait_for_task" | "read_thread"))
}

async fn listen(listener: TcpListener) {
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                tauri::async_runtime::spawn(serve(stream));
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
        }
    }
}

async fn line(reader: &mut BufReader<tokio::net::tcp::OwnedReadHalf>) -> Option<String> {
    let mut text = Vec::new();
    let read = reader
        .take(MAX_LINE as u64)
        .read_until(b'\n', &mut text)
        .await
        .ok()?;
    if read == 0 || text.last() != Some(&b'\n') {
        return None;
    }
    String::from_utf8(text).ok()
}

async fn serve(stream: TcpStream) {
    let (reader, mut writer) = stream.into_split();
    let mut reader = BufReader::new(reader);
    let token = tokio::time::timeout(Duration::from_secs(5), line(&mut reader)).await;
    let Ok(Some(token)) = token else { return };
    let token = token.trim().to_owned();
    if !seats().contains_key(&token) {
        return;
    }
    let (send, mut replies) = mpsc::channel::<Value>(32);
    tauri::async_runtime::spawn(async move {
        while let Some(reply) = replies.recv().await {
            let written = writer.write_all(format!("{reply}\n").as_bytes()).await;
            if written.is_err() {
                break;
            }
        }
    });
    while let Some(text) = line(&mut reader).await {
        let Ok(message) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let Some(id) = message.get("id").filter(|id| !id.is_null()).cloned() else {
            continue;
        };
        if message.get("method").is_none() {
            continue;
        }
        // A call may wait for a task. The next one must not wait for it.
        let (send, token) = (send.clone(), token.clone());
        tauri::async_runtime::spawn(async move {
            let reply = match answer(&token, &message).await {
                Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
                Err((code, text)) => {
                    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":text}})
                }
            };
            let _ = send.send(reply).await;
        });
    }
}

async fn answer(token: &str, message: &Value) -> Result<Value, (i64, String)> {
    let params = &message["params"];
    #[cfg(test)]
    tests::ASKED.lock().unwrap().push((token.into(), message["method"].to_string()));
    match message["method"].as_str().unwrap_or_default() {
        "initialize" => Ok(json!({
            "protocolVersion": params["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": {"tools":{}},
            "serverInfo": {"name":SERVER,"title":"LM Code","version":env!("CARGO_PKG_VERSION")},
            "instructions": "Use these to give a separate task to another agent or model that the user has connected, when the user asks for that or a self-contained part would clearly benefit. Do ordinary work yourself. A task starts without your context, so describe it completely."
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({"tools": tools()})),
        "tools/call" => {
            let caller = seats().get(token).cloned().flatten();
            let result = match caller {
                Some(caller) => {
                    call(
                        &caller,
                        params["name"].as_str().unwrap_or_default(),
                        &params["arguments"],
                    )
                    .await
                }
                None => Err(GONE.into()),
            };
            Ok(match result {
                Ok(value) => json!({"content":[{"type":"text","text":value.to_string()}]}),
                Err(text) => json!({"content":[{"type":"text","text":text}],"isError":true}),
            })
        }
        other => Err((-32601, format!("Unknown method {other}."))),
    }
}

fn tools() -> Value {
    let text = |description: &str| json!({"type":"string","description":description});
    let tool = |name: &str, description: &str, properties: Value, required: &[&str], reads: bool| {
        json!({
            "name":name,"description":description,
            "inputSchema":{"type":"object","properties":properties,"required":required},
            "annotations":{"readOnlyHint":reads,"destructiveHint":false}
        })
    };
    json!([
        tool("list_agents", "List the connected agents and API models a task can be given to.", json!({}), &[], true),
        tool("delegate_task", "Give a self-contained task to another agent or model. It works in its own thread, in the same project folder, with at most the access of this thread. Returns its answer, or status \"running\" when it needs longer. Then call wait_for_task.",
            json!({
                "task": text("The complete task. The other agent sees nothing else from this thread."),
                "title": text("A few words that name the task"),
                "agent": text("An agent from list_agents. Leave it out for another instance of yourself."),
                "model": text("A model of that agent. Leave it out for its usual one."),
                "read_only": {"type":"boolean","description":"Only look at files and answer. Default false."},
                "wait": {"type":"boolean","description":"Set false to start several tasks at once and collect them with wait_for_task. Default true."}
            }), &["task"], false),
        tool("wait_for_task", "Wait for a task and get its answer.", json!({"task_id": text("From delegate_task")}), &["task_id"], true),
        tool("message_task", "Send a follow-up to a task that has finished. It keeps its context and works again.",
            json!({"task_id": text("From delegate_task"), "message": text("What to do next")}), &["task_id","message"], false),
        tool("cancel_task", "Stop a running task.", json!({"task_id": text("From delegate_task")}), &["task_id"], false),
        tool("read_thread", "Read earlier messages of this thread, newest first. Use it for messages that were left out of the history you were given.",
            json!({
                "before_id": text("Read messages up to and including this one"),
                "limit": {"type":"integer","minimum":1,"maximum":50,"description":"Default 10"}
            }), &[], true),
    ])
}

async fn call(caller: &Caller, name: &str, arguments: &Value) -> Result<Value, String> {
    let text = |key: &str| {
        arguments[key]
            .as_str()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    let need = |key: &str| text(key).ok_or_else(|| format!("{name} needs {key}."));
    let own = |id: String| delegation::task(&id, &caller.parent.conversation);
    match name {
        "list_agents" => delegation::targets(caller.host.state()),
        "delegate_task" => {
            let task = delegation::start(
                &caller.host,
                &caller.parent,
                Order {
                    task: need("task")?,
                    title: text("title"),
                    agent: text("agent"),
                    model: text("model"),
                    read_only: arguments["read_only"] == true,
                    background: false,
                },
            )?;
            let patience = if arguments["wait"] == false {
                Duration::ZERO
            } else {
                PATIENCE
            };
            Ok(task.report(patience).await)
        }
        "wait_for_task" => Ok(own(need("task_id")?)?.report(PATIENCE).await),
        "message_task" => {
            let earlier = own(need("task_id")?)?;
            let task = delegation::follow_up(
                &caller.host,
                &caller.parent,
                &earlier,
                need("message")?,
            )?;
            Ok(task.report(PATIENCE).await)
        }
        "cancel_task" => {
            let task = own(need("task_id")?)?;
            task.cancel();
            Ok(task.report(Duration::from_secs(10)).await)
        }
        "read_thread" => read_thread(
            caller,
            text("before_id").as_deref(),
            arguments["limit"].as_u64().unwrap_or(10).clamp(1, 50) as usize,
        ),
        _ => Err(format!("Unknown tool {name}.")),
    }
}

fn read_thread(caller: &Caller, before: Option<&str>, limit: usize) -> Result<Value, String> {
    const ROOM: usize = 48_000;
    let store = caller.host.state().database()?;
    let mut rows = store.thread_text_after(&caller.parent.conversation, None)?;
    drop(store);
    if let Some(id) = before {
        let end = rows
            .iter()
            .position(|row| row.id == id)
            .ok_or("There is no such message in this thread.")?;
        rows.truncate(end + 1);
    }
    let mut room = ROOM;
    let mut messages = Vec::new();
    let mut older = None;
    for row in rows.into_iter().rev() {
        if messages.len() == limit || room == 0 {
            older = Some(row.id);
            break;
        }
        let mut end = row.text.len().min(room);
        while !row.text.is_char_boundary(end) {
            end -= 1;
        }
        room -= end;
        messages.push(json!({
            "id":row.id,"role":row.role,"status":row.status,
            "text":&row.text[..end],"truncated":end < row.text.len()
        }));
    }
    Ok(json!({"messages":messages,"next_before_id":older}))
}

/// The program agents start: standard input to the app, and back.
pub fn bridge() -> i32 {
    let connect = || {
        let port: u16 = std::env::var(PORT).ok()?.parse().ok()?;
        let token = std::env::var(TOKEN).ok()?;
        let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).ok()?;
        stream.write_all(format!("{token}\n").as_bytes()).ok()?;
        Some(stream)
    };
    let Some(stream) = connect() else {
        eprintln!("LM Code is not running.");
        return 1;
    };
    let Ok(mut to_app) = stream.try_clone() else {
        return 1;
    };
    std::thread::spawn(move || {
        let mut input = std::io::stdin().lock();
        let mut text = Vec::new();
        // The agent closing its end is how it says goodbye.
        while matches!(input.read_until(b'\n', &mut text), Ok(read) if read > 0) {
            if to_app.write_all(&text).is_err() {
                break;
            }
            text.clear();
        }
        std::process::exit(0);
    });
    let mut from_app = stream;
    let mut out = std::io::stdout().lock();
    let mut chunk = [0u8; 16 * 1024];
    while let Ok(read) = from_app.read(&mut chunk) {
        if read == 0 || out.write_all(&chunk[..read]).is_err() || out.flush().is_err() {
            break;
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider_hub::{drivers::native::Rpc, types::CliInvocation};

    pub static ASKED: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

    async fn listed(ticket: &Ticket) -> bool {
        for _ in 0..150 {
            let seen = ASKED
                .lock()
                .unwrap()
                .iter()
                .any(|(token, method)| *token == ticket.token && method.contains("tools/list"));
            if seen {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        false
    }

    /// The installed agents start the real bridge and read the tools. No prompt
    /// is sent. Build the app first, then:
    /// `LMCODE_TEST_PROGRAM=target/debug/lm-code cargo test --lib installed_agents -- --ignored`
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs signed-in agent programs"]
    async fn installed_agents_load_the_tools() {
        let dir = tempfile::tempdir().unwrap();
        let hello = json!({"protocolVersion":1,"clientInfo":{"name":"lm-code","version":"0"},
            "clientCapabilities":{},"capabilities":{"experimentalApi":true}});
        let mut results = Vec::new();
        for name in ["agy", "codex", "claude"] {
            let Some(executable) = crate::provider_hub::process::resolve_binary(Some(name), "") else {
                continue;
            };
            let ticket = issue().await.unwrap();
            let strings = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
            let args = match name {
                "agy" => strings(&["acp", "--stdio"]),
                "codex" => [strings(&["app-server"]), ticket.codex()].concat(),
                _ => [strings(&["-p", "--output-format", "stream-json", "--verbose", "--input-format", "stream-json", "--no-session-persistence"]), ticket.claude()].concat(),
            };
            let mut rpc = Rpc::from_invocation(&CliInvocation {
                executable, args, env_vars: ticket.environment().to_vec(), env_removals: vec![],
                stdin_prompt: None, interactive: false, temp_files: vec![], cwd: dir.path().into(),
            }, name).unwrap();
            match name {
                "agy" => {
                    rpc.call("initialize", hello.clone()).await.unwrap();
                    let opened = rpc.call("session/new", json!({"cwd":dir.path(),"mcpServers":[ticket.acp()]})).await;
                    if opened.is_err_and(|error| error.contains("Authentication required")) {
                        println!("agy is not signed in outside the app, so it was not checked");
                        rpc.stop().await;
                        continue;
                    }
                }
                "codex" => {
                    rpc.call("initialize", hello.clone()).await.unwrap();
                    rpc.send(json!({"jsonrpc":"2.0","method":"initialized","params":{}})).await.unwrap();
                    rpc.call("thread/start", json!({"cwd":dir.path(),"ephemeral":true})).await.unwrap();
                }
                _ => rpc.send(json!({"type":"control_request","request_id":"r","request":{"subtype":"initialize"}})).await.unwrap(),
            }
            results.push((name, listed(&ticket).await));
            rpc.stop().await;
        }
        println!("{results:?}");
        assert!(results.iter().all(|(_, loaded)| *loaded), "{results:?}");
    }
}
