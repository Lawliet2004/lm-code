//! Whole turns against stand-in agents: a thread that changes hands, and tasks
//! that go from one agent to another through the tools LM Code gives them.
use super::*;
use crate::provider_hub::{
    config::{load_external_session, save_config},
    runner::run_provider_turn,
    types::{ProviderHubConfig, ProviderInstanceConfig},
};
use std::{fs, os::unix::fs::PermissionsExt};

/// Answers with `reply` and writes every prompt it gets into a file.
const ACP: &str = r#"#!/bin/sh
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*) echo '{"id":'$id',"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}';;
    *'"method":"session/new"'*) printf '%s\n' "$line" >> "DIR/NAME.new"; echo '{"id":'$id',"result":{"sessionId":"s-NAME","models":{"currentModelId":"m","availableModels":[{"modelId":"m"}]}}}';;
    *'"method":"session/load"'*)
      if [ -f "DIR/NAME.expired" ]; then rm "DIR/NAME.expired"; echo '{"id":'$id',"error":{"code":1,"message":"Session not found."}}'
      else echo '{"id":'$id',"result":{"models":{"currentModelId":"m","availableModels":[{"modelId":"m"}]}}}'; fi;;
    *'"method":"session/prompt"'*) printf '%s\n' "$line" >> "DIR/NAME.prompts"
      if [ -f "DIR/NAME.full" ]; then rm "DIR/NAME.full"; echo '{"id":'$id',"error":{"code":1,"message":"Prompt is too long"}}'
      else
        if [ -f "DIR/NAME.slow" ]; then sleep 30; fi
        echo '{"method":"session/update","params":{"sessionId":"s-NAME","update":{"sessionUpdate":"tool_call","toolCallId":"t1","title":"npm test","status":"completed","rawInput":{"command":"npm test"}}}}'
        echo '{"method":"session/update","params":{"sessionId":"s-NAME","update":{"sessionUpdate":"agent_message_chunk","content":{"text":"reply from NAME"}}}}'
        echo '{"id":'$id',"result":{"stopReason":"end_turn"}}'
      fi;;
    *) [ -n "$id" ] && echo '{"id":'$id',"result":{}}';;
  esac
done
"#;

struct Fixture {
    dir: tempfile::TempDir,
    state: &'static AppState,
}

impl Fixture {
    fn new(modes: &[(&str, &str)]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state: &'static AppState = Box::leak(Box::new(crate::test_support::app_state(dir.path())));
        let instances: Vec<_> = modes
            .iter()
            .map(|(name, mode)| {
                let cli = dir.path().join(name);
                let script = ACP
                    .replace("DIR", dir.path().to_str().unwrap())
                    .replace("NAME", name);
                fs::write(&cli, script).unwrap();
                fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
                let mut instance =
                    ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
                instance.id = (*name).into();
                instance.display_name = format!("Agent {name}");
                instance.binary_path = cli.to_string_lossy().into_owned();
                // Accounts of their own need the keyring of Linux.
                if cfg!(target_os = "linux") {
                    instance.home_path = dir.path().join(format!("home-{name}")).to_string_lossy().into_owned();
                }
                instance.approval_mode = (*mode).into();
                instance
            })
            .collect();
        let store = state.database().unwrap();
        store.save_workspace_path(dir.path().to_str().unwrap()).unwrap();
        save_config(
            &store,
            Some(&state.vault),
            &ProviderHubConfig {
                default_instance_id: instances[0].id.clone(),
                instances,
                ..Default::default()
            },
        )
        .unwrap();
        drop(store);
        Self { dir, state }
    }
    fn host(&self) -> Host {
        Host::Fixed(self.state)
    }
    fn thread(&self) -> String {
        self.state.database().unwrap().create_conversation().unwrap().id
    }
    fn select(&self, thread: &str, agent: &str) {
        let store = self.state.database().unwrap();
        set_conversation_override(
            &store,
            thread,
            Some(ConversationProviderOverride {
                instance_id: agent.into(),
                ..Default::default()
            }),
        )
        .unwrap();
    }
    async fn send(&self, thread: &str, agent: &str, text: &str) -> Result<String, String> {
        self.select(thread, agent);
        let (_keep, mut cancel) = watch::channel(false);
        let channel = tauri::ipc::Channel::new(|_| Ok(()));
        let turn = run_provider_turn(
            self.state,
            agent,
            thread,
            text,
            None,
            false,
            &channel,
            &mut cancel,
        );
        TEST_HOST.scope(self.state, turn).await.map(|turn| turn.answer)
    }
    fn prompts(&self, agent: &str) -> Vec<String> {
        fs::read_to_string(self.dir.path().join(format!("{agent}.prompts")))
            .unwrap_or_default()
            .lines()
            .map(|line| {
                let line: Value = serde_json::from_str(line).unwrap();
                line["params"]["prompt"][0]["text"].as_str().unwrap().to_owned()
            })
            .collect()
    }
    fn flag(&self, name: &str) {
        fs::write(self.dir.path().join(name), "").unwrap();
    }
    fn parent(&self, thread: &str, run: &str, access: ApprovalCeiling) -> Parent {
        Parent {
            conversation: thread.into(),
            run: run.into(),
            cwd: self.dir.path().into(),
            access,
            agent: "one".into(),
        }
    }
}

fn order(task: &str, agent: &str) -> Order {
    Order {
        task: task.into(),
        title: None,
        agent: Some(agent.into()),
        model: None,
        read_only: false,
        background: false,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_thread_that_changes_hands_keeps_its_context() {
    let f = Fixture::new(&[("one", "full-auto"), ("two", "full-auto")]);
    let thread = f.thread();
    f.send(&thread, "one", "Add a parser").await.unwrap();
    // The first message of a thread goes out exactly as it was typed.
    assert_eq!(f.prompts("one"), ["Add a parser"]);

    f.send(&thread, "two", "Now document it").await.unwrap();
    let joined = &f.prompts("two")[0];
    for part in ["Add a parser", "reply from one", "npm test", "Agent one"] {
        assert!(joined.contains(part), "{part} in {joined}");
    }
    assert!(joined.ends_with("User request:\nNow document it"), "{joined}");

    // Back again: only what it missed. And nothing once it is up to date.
    f.send(&thread, "one", "Rename it").await.unwrap();
    let back = &f.prompts("one")[1];
    assert!(back.contains("Now document it") && back.contains("reply from two"), "{back}");
    assert!(!back.contains("Add a parser"), "{back}");
    f.send(&thread, "one", "Thanks").await.unwrap();
    assert_eq!(f.prompts("one")[2], "Thanks");

    // A command stays first. What was missed waits for the next message.
    f.send(&thread, "two", "/compact").await.unwrap();
    assert_eq!(f.prompts("two")[1], "/compact");
    f.send(&thread, "two", "Go on").await.unwrap();
    assert!(f.prompts("two")[2].contains("Rename it"));

    // The transcript keeps the user's own words, and says what was carried over.
    let store = f.state.database().unwrap();
    let asked: Vec<_> = store
        .messages(&thread)
        .unwrap()
        .into_iter()
        .filter(|m| m.role == "user")
        .map(|m| m.content)
        .collect();
    assert_eq!(asked, ["Add a parser", "Now document it", "Rename it", "Thanks", "/compact", "Go on"]);
    let carried: i64 = store
        .connection
        .query_row("SELECT count(*) FROM session_events WHERE event_type='context_handoff'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(carried, 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_lost_or_full_session_starts_over_with_the_thread() {
    let f = Fixture::new(&[("one", "full-auto")]);
    let thread = f.thread();
    f.send(&thread, "one", "Add a parser").await.unwrap();
    for (flag, message) in [("one.expired", "Is it done?"), ("one.full", "And now?")] {
        f.flag(flag);
        assert_eq!(f.send(&thread, "one", message).await.unwrap(), "reply from one");
        let last = f.prompts("one").pop().unwrap();
        assert!(last.contains("Add a parser"), "{last}");
        // The message itself is not repeated as history.
        assert_eq!(last.matches(message).count(), 1, "{last}");
    }
    let store = f.state.database().unwrap();
    assert_eq!(
        load_external_session(&store, &thread, "one").unwrap().as_deref(),
        Some("s-one")
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_task_runs_in_its_own_thread_and_reports_once() {
    let f = Fixture::new(&[("one", "full-auto"), ("two", "full-auto")]);
    let thread = f.thread();
    f.send(&thread, "one", "Hello").await.unwrap();
    let parent = f.parent(&thread, "run-a", ApprovalCeiling::FullAuto);

    let task = start(&f.host(), &parent, order("Check the docs", "Agent two")).unwrap();
    let report = task.report(Duration::from_secs(20)).await;
    assert_eq!(report["status"], "completed", "{report}");
    assert_eq!(report["answer"], "reply from two");
    let prompt = &f.prompts("two")[0];
    // It starts without the parent's context.
    assert!(prompt.starts_with("Check the docs") && !prompt.contains("Hello"), "{prompt}");
    parent_ended(f.state, "run-a", false);

    // A follow-up reaches the same thread and session.
    let more = follow_up(&f.host(), &parent, &task, "Shorter".into()).unwrap();
    assert_eq!(more.report(Duration::from_secs(20)).await["status"], "completed");
    assert_eq!(more.thread, task.thread);
    assert_eq!(f.prompts("two")[1], "Shorter");

    // Nobody waits for this one, so the thread is told, and the agent with its next message.
    let late = start(&f.host(), &parent, order("Look around", "two")).unwrap();
    parent_ended(f.state, "run-a", false);
    let mut done = late.outcome.clone();
    done.wait_for(Option::is_some).await.unwrap();
    let notices = || {
        let store = f.state.database().unwrap();
        store.messages(&thread).unwrap().iter().filter(|m| m.role == "tool").count()
    };
    for _ in 0..100 {
        if notices() > 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(notices(), 1);
    f.send(&thread, "one", "What came out?").await.unwrap();
    let told = f.prompts("one").pop().unwrap();
    assert!(told.contains("reply from two"), "{told}");

    let store = f.state.database().unwrap();
    let rows = store.subagent_runs_for_conversation(&thread).unwrap();
    assert!(rows.iter().all(|row| row.status == "completed" && row.depth == 1));
    assert_eq!(rows[0].child_conversation_id.as_deref(), Some(task.thread.as_str()));
    let mut below = store.delegated_threads(&thread).unwrap();
    below.sort();
    let mut expected = vec![task.thread.clone(), late.thread.clone()];
    expected.sort();
    assert_eq!(below, expected);
    assert_eq!(crate::workspace_ui::root_thread(&store, &task.thread).unwrap(), thread);
    assert_eq!(depth(&store, &task.thread).unwrap(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_task_never_gets_more_access_and_stops_with_its_parent() {
    let f = Fixture::new(&[("one", "default"), ("two", "full-auto")]);
    let thread = f.thread();
    let ask = f.parent(&thread, "run-b", ApprovalCeiling::Ask);
    let full = f.parent(&thread, "run-b", ApprovalCeiling::FullAuto);
    {
        let store = f.state.database().unwrap();
        let mode = |parent: &Parent, order: &Order| resolve(f.state, &store, parent, order).unwrap().mode;
        assert_eq!(mode(&ask, &order("x", "two")).as_deref(), Some("default"));
        assert_eq!(mode(&full, &order("x", "two")), None);
        let look = Order { read_only: true, ..order("x", "two") };
        assert_eq!(mode(&full, &look).as_deref(), Some("plan"));
        assert!(resolve(f.state, &store, &full, &order("x", "nobody")).unwrap_err().contains("list_agents"));
    }

    f.flag("two.slow");
    let task = start(&f.host(), &full, order("Take your time", "two")).unwrap();
    for _ in 0..200 {
        if !f.prompts("two").is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(task.report(Duration::ZERO).await["status"], "running");
    assert!(follow_up(&f.host(), &full, &task, "More".into()).err().unwrap().contains("still working"));
    parent_ended(f.state, "run-b", true);
    let report = task.report(Duration::from_secs(25)).await;
    assert_eq!(report["status"], "cancelled", "{report}");
    let store = f.state.database().unwrap();
    assert_eq!(store.subagent_runs_for_conversation(&thread).unwrap()[0].status, "interrupted");
    // Stopping is not reported back as news.
    assert!(store.messages(&thread).unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn tasks_can_only_be_passed_on_so_far() {
    let f = Fixture::new(&[("one", "full-auto")]);
    let thread = f.thread();
    f.state.database().unwrap().save_setting(crate::subagents::MAX_DEPTH_KEY, &1i64).unwrap();
    let parent = f.parent(&thread, "run-c", ApprovalCeiling::FullAuto);
    let task = start(&f.host(), &parent, order("Do it", "one")).unwrap();
    task.report(Duration::from_secs(20)).await;
    let below = Parent { conversation: task.thread.clone(), ..parent };
    assert!(start(&f.host(), &below, order("Again", "one")).err().unwrap().contains("Do this one yourself"));
}

/// What an agent sees: a server it starts, which answers for its turn only.
#[tokio::test(flavor = "multi_thread")]
async fn agents_reach_the_tools_only_during_their_turn() {
    use crate::provider_hub::agent_tools::{self, Caller};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let f = Fixture::new(&[("one", "full-auto"), ("two", "full-auto")]);
    let thread = f.thread();
    f.send(&thread, "one", "Remember the word heron").await.unwrap();
    // The session of an agent names the server and its private token.
    let opened: Value = serde_json::from_str(
        fs::read_to_string(f.dir.path().join("one.new")).unwrap().lines().next().unwrap(),
    )
    .unwrap();
    let server = &opened["params"]["mcpServers"][0];
    assert_eq!(server["name"], "lmcode");
    assert_eq!(server["args"], json!(["--agent-tools"]));

    let ticket = agent_tools::issue().await.unwrap();
    let env: HashMap<_, _> = ticket.environment().into_iter().collect();
    let connect = |token: String| {
        let port: u16 = env["LMCODE_TOOLS_PORT"].parse().unwrap();
        async move {
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            stream.write_all(format!("{token}\n").as_bytes()).await.unwrap();
            BufReader::new(stream)
        }
    };
    let mut line = String::new();
    // A stranger is turned away without a word.
    let mut stranger = connect("0".repeat(32)).await;
    let _ = stranger.write_all(b"{\"id\":1,\"method\":\"tools/list\"}\n").await;
    assert_eq!(stranger.read_line(&mut line).await.unwrap_or(0), 0);

    let mut agent = connect(env["LMCODE_TOOLS_TOKEN"].clone()).await;
    let mut id = 0;
    let mut ask = async |method: &str, params: Value| -> Value {
        id += 1;
        let request = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        agent.write_all(format!("{request}\n").as_bytes()).await.unwrap();
        let mut line = String::new();
        agent.read_line(&mut line).await.unwrap();
        let reply: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(reply["id"], id);
        reply["result"].clone()
    };
    let hello = ask("initialize", json!({"protocolVersion":"2025-06-18"})).await;
    assert_eq!(hello["protocolVersion"], "2025-06-18");
    let listed = ask("tools/list", json!({})).await;
    assert_eq!(listed["tools"].as_array().unwrap().len(), 6);
    let early = ask("tools/call", json!({"name":"list_agents","arguments":{}})).await;
    assert_eq!(early["isError"], true);

    let seat = ticket.seat(Caller {
        host: f.host(),
        parent: f.parent(&thread, "run-d", ApprovalCeiling::FullAuto),
    });
    let text = |reply: &Value| reply["content"][0]["text"].as_str().unwrap().to_owned();
    let agents = ask("tools/call", json!({"name":"list_agents","arguments":{}})).await;
    assert!(text(&agents).contains("Agent two"), "{agents}");
    let done = ask("tools/call", json!({"name":"delegate_task","arguments":{"task":"Say hi","agent":"two"}})).await;
    assert!(text(&done).contains("reply from two"), "{done}");
    let read = ask("tools/call", json!({"name":"read_thread","arguments":{}})).await;
    assert!(text(&read).contains("heron"), "{read}");
    drop(seat);
    let after = ask("tools/call", json!({"name":"read_thread","arguments":{}})).await;
    assert_eq!(after["isError"], true);
}
