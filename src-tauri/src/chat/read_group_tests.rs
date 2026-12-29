use super::*;
use serde_json::json;
use std::time::{Duration, Instant};

fn call(id: &str, name: &str, arguments: Value) -> crate::tool_calls::ToolCall {
    crate::tool_calls::ToolCall {
        id: id.into(),
        name: name.into(),
        arguments,
        extra_content: None,
    }
}

/// Real catalog plan for an AutoApprove conversation — trusted reads are
/// auto-allowed, mutations and shell work still need the user.
async fn read_group_plan(state: &AppState, workspace: &std::path::Path) -> (String, TurnPlan) {
    crate::test_support::select_fixture_model(state, workspace);
    let conversation_id = {
        let store = state.database().unwrap();
        let conversation = store.create_conversation().unwrap();
        store
            .save_conversation_tools(
                &conversation.id,
                &crate::store::ConversationTools {
                    access_mode: crate::permissions::AccessMode::AutoApprove,
                    sources: vec!["__workspace".into(), "__execution".into()],
                    tools: vec![],
                },
            )
            .unwrap();
        conversation.id
    };
    let plan = assemble_turn(
        state,
        &conversation_id,
        "Read the fixture files",
        vec!["__workspace".into(), "__execution".into()],
        Some(vec![]),
        Some(crate::presets::STANDARD),
        None,
    )
    .await
    .unwrap();
    (conversation_id, plan)
}

fn group_fixture_run(
    store: &crate::store::Store,
    conversation_id: &str,
) -> crate::agent_run::RunRecord {
    let now = crate::store::now();
    let run = crate::agent_run::RunRecord {
        id: "read-group-run".into(),
        conversation_id: conversation_id.into(),
        status: crate::agent_run::RunState::ExecutingTools,
        model_provider: None,
        model_id: Some("fixture".into()),
        checkpoint: None,
        error: None,
        created_at: now,
        updated_at: now,
    };
    store.save_run(&run).unwrap();
    run
}

#[tokio::test]
async fn read_groups_only_form_for_consecutive_auto_reads_and_stay_bounded() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    let workspace = dir.path().join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::write(workspace.join("a.txt"), "alpha").unwrap();
    let (_conversation, plan) = read_group_plan(&state, &workspace).await;
    assert_eq!(
        plan.access_mode,
        crate::permissions::AccessMode::AutoApprove
    );
    let blocked = std::collections::HashSet::new();
    let list = |id: &str| call(id, "workspace_list_files", json!({"path": "."}));
    let read = |id: &str| call(id, "workspace_read_file", json!({"path": "a.txt"}));
    // Every member and only members classify as trusted concurrent reads.
    for alias in [
        "workspace_list_files",
        "workspace_read_file",
        "process_poll",
        "file_read",
    ] {
        let tool = plan
            .tools
            .iter()
            .find(|tool| tool.alias == alias)
            .unwrap_or_else(|| panic!("{alias} must be offered"));
        assert!(tool.concurrent_read(), "{alias}");
    }
    for alias in [
        "workspace_create_file",
        "workspace_apply_patch",
        "local_execute_command",
        "process_start",
        "ptc_run",
    ] {
        if let Some(tool) = plan.tools.iter().find(|tool| tool.alias == alias) {
            assert!(!tool.concurrent_read(), "{alias}");
        }
    }
    // Two consecutive reads group; a mutation is a barrier; reads after it
    // form the next group. Groups never span a barrier.
    let calls = vec![
        list("a"),
        read("b"),
        call(
            "w",
            "workspace_create_file",
            json!({"path": "n.txt", "content": "x"}),
        ),
        list("c"),
        read("d"),
        list("e"),
        list("f"),
        list("g"),
        list("h"),
    ];
    assert_eq!(
        super::read_group_end(&calls, 0, &plan, &state, &blocked, false, &[]),
        2
    );
    // The mutation at index 2 is never eligible — the barrier check below
    // proves it — and the six reads after it cap at MAX_READ_GROUP=4.
    assert_eq!(
        super::read_group_end(&calls, 3, &plan, &state, &blocked, false, &[]),
        7,
        "MAX_READ_GROUP caps at 4"
    );
    // The leftover two reads form the next group after the cap.
    assert_eq!(
        super::read_group_end(&calls, 7, &plan, &state, &blocked, false, &[]),
        9
    );
    // A third identical call is a repetition barrier: it must reach the
    // sequential path (which suppresses it) instead of dispatching early.
    let triple = vec![list("r0"), list("r1"), list("r2"), read("r3")];
    assert_eq!(
        super::read_group_end(&triple, 0, &plan, &state, &blocked, false, &[]),
        2,
        "repetition guard bounds the group"
    );
    // A prior identical history also suppresses the second member.
    let history = vec![(
        "workspace_list_files".to_string(),
        json!({"path": "."}).to_string(),
    )];
    assert_eq!(
        super::read_group_end(&triple, 0, &plan, &state, &blocked, false, &history),
        1,
        "repetition guard sees prior history"
    );
    // Denial/pause/blocklist are all barriers before any dispatch.
    assert!(!super::concurrent_read_ok(
        &calls[0], &plan, &state, &blocked, true
    ));
    assert!(!super::concurrent_read_ok(
        &calls[2], &plan, &state, &blocked, false
    ));
    let blocked_one: std::collections::HashSet<String> = [crate::continuation::tool_signature(
        plan.tools
            .iter()
            .find(|tool| tool.alias == calls[0].name)
            .unwrap(),
        &calls[0].arguments,
    )]
    .into_iter()
    .collect();
    assert!(!super::concurrent_read_ok(
        &calls[0],
        &plan,
        &state,
        &blocked_one,
        false
    ));
    {
        let mut control = state.run_control.lock().unwrap();
        crate::agent_run::apply_pause(&mut control);
    }
    assert!(!super::concurrent_read_ok(
        &calls[0], &plan, &state, &blocked, false
    ));
    state.run_control.lock().unwrap().pause = false;
    // Dynamic capability kill: workspace_files off excludes the reads.
    state
        .database()
        .unwrap()
        .save_setting(
            crate::capabilities::DISABLED_KEY,
            &vec!["workspace_files".to_string()],
        )
        .unwrap();
    assert!(!super::concurrent_read_ok(
        &calls[0], &plan, &state, &blocked, false
    ));
    // process_poll's capability (local_execution) is unaffected.
    assert!(super::concurrent_read_ok(
        &call("p", "process_poll", json!({"id": "x", "wait_ms": 0})),
        &plan,
        &state,
        &blocked,
        false
    ));
}

#[tokio::test]
async fn read_group_respects_explicit_ask_and_deny_rules() {
    use crate::permission_rules::{Action, Effect, Rule, RuleSet};
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    let workspace = dir.path().join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::write(workspace.join("a.txt"), "sensitive fixture").unwrap();
    let (_, plan) = read_group_plan(&state, &workspace).await;
    let first = call("a", "workspace_list_files", json!({"path":"."}));
    let second = call("b", "workspace_read_file", json!({"path":"a.txt"}));
    let calls = vec![first.clone(), second.clone()];
    let blocked = std::collections::HashSet::new();
    assert_eq!(
        super::read_group_end(&calls, 0, &plan, &state, &blocked, false, &[]),
        2
    );
    for (action, resource) in [
        (Action::Tool, "workspace_read_file"),
        (Action::Path, "a.txt"),
    ] {
        for effect in [Effect::Ask, Effect::Deny] {
            let rules = RuleSet {
                rules: vec![Rule {
                    action,
                    resource: resource.into(),
                    effect,
                }],
            };
            crate::permission_rules::save(&state.database().unwrap(), &rules).unwrap();
            assert!(super::concurrent_read_ok(
                &first, &plan, &state, &blocked, false
            ));
            assert!(!super::concurrent_read_ok(
                &second, &plan, &state, &blocked, false
            ));
            assert_eq!(
                super::read_group_end(&calls, 0, &plan, &state, &blocked, false, &[]),
                1
            );
        }
    }
}

#[tokio::test]
async fn prefetched_reads_actually_overlap_and_keep_call_order() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    let workspace = dir.path().join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    let (conversation_id, plan) = read_group_plan(&state, &workspace).await;
    let aliases: Vec<&str> = plan.tools.iter().map(|tool| tool.alias.as_str()).collect();
    let snapshot = crate::test_support::snapshot(&state, &workspace, &aliases);
    let run = {
        let store = state.database().unwrap();
        group_fixture_run(&store, &conversation_id)
    };
    // Two silent processes; each poll waits its full wait_ms for output.
    let config = state.database().unwrap().execution_config().unwrap();
    let command = if cfg!(windows) {
        "Start-Sleep -Seconds 30"
    } else {
        "sleep 30"
    };
    let mut ids = Vec::new();
    for _ in 0..2 {
        let started = state
            .processes
            .execute(
                &conversation_id,
                &snapshot.workspace_path,
                config.clone(),
                "process_start",
                json!({"command": command, "yield_ms": 0}),
            )
            .await
            .unwrap();
        ids.push(started["id"].as_str().unwrap().to_string());
    }
    let calls = vec![
        call(
            "p0",
            "process_poll",
            json!({"id": ids[0], "wait_ms": 900, "max_bytes": 8192}),
        ),
        call(
            "p1",
            "process_poll",
            json!({"id": ids[1], "wait_ms": 900, "max_bytes": 8192}),
        ),
    ];
    let channel: Channel<ChatEvent> = Channel::new(|_| Ok(()));
    let (_tx, cancellation) = tokio::sync::watch::channel(false);
    let mut ledger = None;
    let mut prefetched = std::collections::HashMap::new();
    // Sequential floor: two 900ms polls cost >=1.8s run one-by-one.
    let sequential_start = Instant::now();
    for member in &calls {
        let tool = plan
            .tools
            .iter()
            .find(|tool| tool.alias == member.name)
            .unwrap();
        let ctx = crate::harness::HarnessCtx {
            state: &state,
            snapshot: snapshot.clone(),
            conversation_id: conversation_id.clone(),
            run_id: run.id.clone(),
            step_id: "seq-step".into(),
            access_mode: plan.access_mode,
            depth: 0,
            preset_id: plan.preset.id.clone(),
            inherit_tools: &plan.tools,
            emit: std::sync::Arc::new(|_, _| {}),
        };
        let _ = crate::harness::execute(&ctx, &member.name, member.arguments.clone())
            .await
            .unwrap();
        let _ = tool;
    }
    let sequential = sequential_start.elapsed();
    assert!(
        sequential >= Duration::from_millis(1700),
        "sequential polls took {sequential:?}"
    );
    // The same two calls inside a group overlap: well under the floor.
    let started = Instant::now();
    super::prefetch_read_group(
        &state,
        &plan,
        &snapshot,
        &conversation_id,
        &run,
        "step-0",
        "assistant-0",
        0,
        &channel,
        &cancellation,
        &mut ledger,
        &calls,
        &mut prefetched,
    )
    .await;
    let grouped = started.elapsed();
    assert!(
        grouped < sequential,
        "grouped {grouped:?} did not beat sequential {sequential:?}"
    );
    assert!(
        grouped < Duration::from_millis(1500),
        "grouped {grouped:?} exceeded the overlap bound"
    );
    // Ordered results: outcomes are keyed by the ORIGINAL call ids.
    assert_eq!(prefetched.len(), 2);
    for member in &calls {
        let entry = prefetched.remove(&member.id).expect("member outcome");
        let value = entry
            .outcome
            .expect("not cancelled")
            .expect("not timed out")
            .expect("poll ok");
        assert_eq!(value["state"], "running", "{value}");
    }
    for id in &ids {
        let _ = state
            .processes
            .execute(
                &conversation_id,
                &snapshot.workspace_path,
                config.clone(),
                "process_stop",
                json!({"id": id}),
            )
            .await;
    }
}

#[tokio::test]
async fn cancelled_group_members_settle_as_cancelled_without_replay() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    let workspace = dir.path().join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::write(workspace.join("a.txt"), "alpha").unwrap();
    let (conversation_id, plan) = read_group_plan(&state, &workspace).await;
    let aliases: Vec<&str> = plan.tools.iter().map(|tool| tool.alias.as_str()).collect();
    let snapshot = crate::test_support::snapshot(&state, &workspace, &aliases);
    let run = {
        let store = state.database().unwrap();
        group_fixture_run(&store, &conversation_id)
    };
    let calls = vec![
        call("r0", "workspace_list_files", json!({"path": "."})),
        call("r1", "workspace_read_file", json!({"path": "a.txt"})),
    ];
    let channel: Channel<ChatEvent> = Channel::new(|_| Ok(()));
    let (tx, cancellation) = tokio::sync::watch::channel(false);
    let mut ledger = None;
    let mut prefetched = std::collections::HashMap::new();
    let canonical_calls:Vec<Value>=calls.iter().map(|call|json!({"id":call.id,"type":"function","function":{"name":call.name,"arguments":call.arguments.to_string()}})).collect();
    let mut output = vec![
        json!({"type":"reasoning","id":"reasoning-native-group","summary":[],"encrypted_content":"group-context"}),
    ];
    output.extend(calls.iter().enumerate().map(|(index,call)|json!({"type":"function_call","id":format!("fc-{index}"),"call_id":call.id,"name":call.name,"arguments":call.arguments.to_string()})));
    let native = json!({"role":"assistant","content":"","tool_calls":canonical_calls,"lmcode_responses_output":output});
    let mut saved = false;
    let reserved=crate::history::reserve_native_read_round(&state.database().unwrap(),&conversation_id,
            &json!({"connector":"Workspace","name":calls[0].name,"arguments":calls[0].arguments,"decision":"allowed","callId":calls[0].id,"stepId":"step-0"}),&native,&mut saved).unwrap();
    assert!(saved);
    assert_eq!(
        state
            .database()
            .unwrap()
            .messages(&conversation_id)
            .unwrap()
            .iter()
            .filter(|row| row.role == "tool")
            .count(),
        1,
        "native context must be durable before any read can dispatch"
    );
    tx.send(true).unwrap();
    super::prefetch_read_group(
        &state,
        &plan,
        &snapshot,
        &conversation_id,
        &run,
        "step-0",
        "assistant-0",
        0,
        &channel,
        &cancellation,
        &mut ledger,
        &calls,
        &mut prefetched,
    )
    .await;
    // Every member settles explicitly — no replay, no missing response.
    assert_eq!(prefetched.len(), 2);
    assert!(prefetched.values().all(|entry| entry.outcome.is_none()));
    prefetched.get_mut(&calls[0].id).unwrap().audit_row = reserved;
    let mut messages = vec![native.clone()];
    let mut seq = 0;
    super::settle_unconsumed_reads(
        &state,
        &plan,
        &conversation_id,
        &run,
        "step-0",
        &mut ledger,
        &calls,
        &mut prefetched,
        &mut messages,
        &mut seq,
    );
    let store = state.database().unwrap();
    let rows = store.messages(&conversation_id).unwrap();
    assert_eq!(
        rows.iter().filter(|row| row.role == "tool").count(),
        2,
        "reserved audit must be consumed, never duplicated"
    );
    assert!(rows
        .iter()
        .filter(|row| row.role == "tool")
        .all(|row| row.status == "complete"));
    let replay = crate::history::model_history_with_contents(
        &rows,
        None,
        &store.model_contents(&conversation_id).unwrap(),
    )
    .unwrap();
    assert!(replay.iter().any(|message| message == &native));
    for call in &calls {
        assert_eq!(
            replay
                .iter()
                .filter(|message| message["role"] == "tool" && message["tool_call_id"] == call.id)
                .count(),
            1
        );
    }
}

/// Loopback model provider pointing at the scripted SSE listener — same
/// keyless shape as `select_fixture_model`, different address. Existing
/// conversations carry their own selection, so bind it there too.
fn loopback_model(
    state: &AppState,
    workspace: &std::path::Path,
    base_url: &str,
    conversation_id: &str,
) {
    let store = state.database().unwrap();
    store
        .save_workspace_path(workspace.to_str().unwrap())
        .unwrap();
    store
        .save_provider(&crate::providers::ProviderConnection {
            id: "scripted-loopback".into(),
            name: "Scripted".into(),
            api_format: crate::providers::FREETOKEN_OPENAI_COMPAT.into(),
            base_url: base_url.into(),
            verified: true,
            last_tested_at: None,
            has_api_key: false,
            models: vec![crate::providers::RemoteModel {
                controls: None,
                id: "scripted-model".into(),
                context_length: Some(65536),
                max_output_tokens: Some(8192),
                tool_support: crate::providers::ToolSupport::Supported,
                supports_images: false,
            }],
        })
        .unwrap();
    let selection = crate::providers::ModelSelection {
        provider_id: Some("scripted-loopback".into()),
        model_id: "scripted-model".into(),
    };
    store.save_preferred_model(&selection).unwrap();
    store
        .save_conversation_model(conversation_id, &selection)
        .unwrap();
}

/// One queued SSE body per HTTP request; `served` counts responses so the
/// test can interleave cancellation/pause with real streaming rounds.
async fn scripted_model_server(
    responses: Vec<String>,
) -> (String, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let queue = std::sync::Arc::new(std::sync::Mutex::new(std::collections::VecDeque::from(
        responses,
    )));
    let served = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let (queue_task, served_task) = (queue.clone(), served.clone());
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut request = Vec::new();
            loop {
                let mut buffer = [0u8; 8192];
                let count = match stream.read(&mut buffer).await {
                    Ok(0) | Err(_) => break,
                    Ok(count) => count,
                };
                request.extend_from_slice(&buffer[..count]);
                let Some(end) = request.windows(4).position(|bytes| bytes == b"\r\n\r\n") else {
                    continue;
                };
                let headers = String::from_utf8_lossy(&request[..end]).to_lowercase();
                let length: usize = headers
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length: "))
                    .and_then(|value| value.trim().parse().ok())
                    .unwrap_or(0);
                if request.len() >= end + 4 + length {
                    let body = queue_task.lock().unwrap().pop_front().unwrap_or_else(|| {
                            "data: {\"choices\":[{\"delta\":{\"content\":\"Done.\"}}]}\r\n\r\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\r\n\r\ndata: [DONE]\r\n\r\n".to_string()
                        });
                    let response = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    let _ = stream.write_all(response.as_bytes()).await;
                    served_task.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    break;
                }
            }
        }
    });
    (base_url, served)
}

/// OpenAI-compat tool-call deltas, one complete call per index.
fn tool_calls_wire(calls: &[(&str, &str, Value)]) -> String {
    let mut wire = String::from("\u{feff}");
    for (index, (id, name, arguments)) in calls.iter().enumerate() {
        let arguments = json!(arguments.to_string());
        wire.push_str(&format!(
                "data: {{\"choices\":[{{\"delta\":{{\"tool_calls\":[{{\"index\":{index},\"type\":\"function\",\"id\":\"{id}\",\"function\":{{\"name\":\"{name}\",\"arguments\":{arguments}}}}}]}}}}]}}\r\n\r\n"
            ));
    }
    wire.push_str("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\r\n\r\n");
    wire.push_str(
        "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":10}}\r\n\r\n",
    );
    wire.push_str("data: [DONE]\r\n\r\n");
    wire
}

fn text_wire(text: &str) -> String {
    format!(
            "\u{feff}data: {{\"choices\":[{{\"delta\":{{\"content\":{text}}}}}]}}\r\n\r\ndata: {{\"choices\":[{{\"delta\":{{}},\"finish_reason\":\"stop\"}}]}}\r\n\r\ndata: {{\"choices\":[],\"usage\":{{\"prompt_tokens\":10,\"completion_tokens\":10}}}}\r\n\r\ndata: [DONE]\r\n\r\n",
            text = json!(text)
        )
}

async fn auto_conversation(state: &AppState) -> String {
    let store = state.database().unwrap();
    let conversation = store.create_conversation().unwrap();
    store
        .save_conversation_tools(
            &conversation.id,
            &crate::store::ConversationTools {
                access_mode: crate::permissions::AccessMode::AutoApprove,
                sources: vec!["__workspace".into(), "__execution".into()],
                tools: vec![],
            },
        )
        .unwrap();
    conversation.id
}

/// The real model-batch → parent-loop → history path: a scripted model
/// emits three trusted reads that overlap inside one bounded group, and
/// every result lands on the durable audit/message trail in call order.
#[tokio::test]
async fn real_turn_overlaps_grouped_reads_and_records_them_in_order() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    let workspace = dir.path().join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::write(workspace.join("note.txt"), "memo").unwrap();
    // Two silent processes keep their polls blocked for the full wait.
    let config = state.database().unwrap().execution_config().unwrap();
    let workspace_path = workspace.to_string_lossy().into_owned();
    let command = if cfg!(windows) {
        "Start-Sleep -Seconds 30"
    } else {
        "sleep 30"
    };
    let mut ids = Vec::new();
    let conversation_id = auto_conversation(&state).await;
    for _ in 0..2 {
        let started = state
            .processes
            .execute(
                &conversation_id,
                &workspace_path,
                config.clone(),
                "process_start",
                json!({"command": command, "yield_ms": 0}),
            )
            .await
            .unwrap();
        ids.push(started["id"].as_str().unwrap().to_string());
    }
    let calls = [
        (
            "tc-poll-0",
            "process_poll",
            json!({"id": ids[0], "wait_ms": 1000, "max_bytes": 8192}),
        ),
        (
            "tc-poll-1",
            "process_poll",
            json!({"id": ids[1], "wait_ms": 1000, "max_bytes": 8192}),
        ),
        ("tc-list", "workspace_list_files", json!({"path": "."})),
    ];
    let (base_url, served) = scripted_model_server(vec![
        tool_calls_wire(
            &calls
                .iter()
                .map(|(id, name, args)| (*id, *name, args.clone()))
                .collect::<Vec<_>>(),
        ),
        text_wire("Both polls overlapped and the listing is included."),
    ])
    .await;
    loopback_model(&state, &workspace, &base_url, &conversation_id);
    let channel: Channel<ChatEvent> = Channel::new(|_| Ok(()));
    let started = Instant::now();
    // Sequential execution would cost 2x1000ms + the listing; the group
    // must finish well under that floor through the real send path.
    super::send_message_inner(
        &state,
        conversation_id.clone(),
        "Poll both processes and list the workspace.".into(),
        Some(vec!["__workspace".into(), "__execution".into()]),
        Some(vec![]),
        None,
        None,
        channel,
    )
    .await
    .unwrap();
    let elapsed = started.elapsed();
    assert_eq!(
        served.load(std::sync::atomic::Ordering::SeqCst),
        2,
        "both scripted model rounds must be served"
    );
    assert!(
        elapsed < Duration::from_millis(1900),
        "grouped reads did not overlap: {elapsed:?}"
    );
    assert!(
        elapsed >= Duration::from_millis(950),
        "impossibly fast: {elapsed:?}"
    );
    let rows = {
        let store = state.database().unwrap();
        store.messages(&conversation_id).unwrap()
    };
    let tool_rows: Vec<_> = rows.iter().filter(|row| row.role == "tool").collect();
    assert_eq!(
        tool_rows.len(),
        3,
        "every model call needs a durable audit row"
    );
    // Original call order is preserved even though polls completed together.
    let order: Vec<String> = tool_rows
        .iter()
        .map(|row| {
            let parsed: Value = serde_json::from_str(&row.content).unwrap_or_else(|_| json!({}));
            parsed["request"]["callId"]
                .as_str()
                .unwrap_or_default()
                .to_string()
        })
        .collect();
    assert_eq!(
        order,
        vec!["tc-poll-0", "tc-poll-1", "tc-list"],
        "{order:?}"
    );
    for id in &ids {
        let _ = state
            .processes
            .execute(
                &conversation_id,
                &workspace_path,
                config.clone(),
                "process_stop",
                json!({"id": id}),
            )
            .await;
    }
}

/// Cancellation mid-group: every dispatched member settles explicitly —
/// interrupted rows for consumed calls and durable cancelled results for
/// the rest, never a missing tool response or a replay.
#[tokio::test]
async fn real_turn_cancel_settles_every_dispatched_member() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    let workspace = dir.path().join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    let config = state.database().unwrap().execution_config().unwrap();
    let workspace_path = workspace.to_string_lossy().into_owned();
    let command = if cfg!(windows) {
        "Start-Sleep -Seconds 30"
    } else {
        "sleep 30"
    };
    let conversation_id = auto_conversation(&state).await;
    let mut ids = Vec::new();
    for _ in 0..2 {
        let started = state
            .processes
            .execute(
                &conversation_id,
                &workspace_path,
                config.clone(),
                "process_start",
                json!({"command": command, "yield_ms": 0}),
            )
            .await
            .unwrap();
        ids.push(started["id"].as_str().unwrap().to_string());
    }
    let calls = [
        (
            "tc-x0",
            "process_poll",
            json!({"id": ids[0], "wait_ms": 1000, "max_bytes": 8192}),
        ),
        (
            "tc-x1",
            "process_poll",
            json!({"id": ids[1], "wait_ms": 1000, "max_bytes": 8192}),
        ),
        ("tc-x2", "workspace_list_files", json!({"path": "."})),
    ];
    let (base_url, _served) = scripted_model_server(vec![
        tool_calls_wire(
            &calls
                .iter()
                .map(|(id, name, args)| (*id, *name, args.clone()))
                .collect::<Vec<_>>(),
        ),
        text_wire("unreachable"),
    ])
    .await;
    loopback_model(&state, &workspace, &base_url, &conversation_id);
    let channel: Channel<ChatEvent> = Channel::new(|_| Ok(()));
    let send = super::send_message_inner(
        &state,
        conversation_id.clone(),
        "Poll and list.".into(),
        Some(vec!["__workspace".into(), "__execution".into()]),
        Some(vec![]),
        None,
        None,
        channel,
    );
    let cancel_at = std::cell::Cell::new(None);
    let cancel = async {
        tokio::time::timeout(Duration::from_secs(10), async {
            while state
                .processes
                .polls_started
                .load(std::sync::atomic::Ordering::SeqCst)
                < 2
            {
                state.processes.poll_started.notified().await;
            }
        })
        .await
        .expect("both grouped polls must enter dispatch");
        cancel_at.set(Some(Instant::now()));
        {
            let mut control = state.run_control.lock().unwrap();
            crate::agent_run::request_cancel(&mut control);
        }
        state.cancel.send_replace(true);
    };
    let (result, ()) = tokio::join!(send, cancel);
    result.unwrap();
    // Real mid-flight interruption: waiting out both 1s polls would blow
    // this bound; cancelled members must resolve early.
    assert!(
        cancel_at.get().expect("cancellation observed").elapsed() < Duration::from_millis(900),
        "cancel did not interrupt in-flight reads"
    );
    let rows = {
        let store = state.database().unwrap();
        store.messages(&conversation_id).unwrap()
    };
    let tool_rows: Vec<_> = rows.iter().filter(|row| row.role == "tool").collect();
    assert_eq!(
        tool_rows.len(),
        3,
        "every dispatched member must settle durably"
    );
    for id in &ids {
        let _ = state
            .processes
            .execute(
                &conversation_id,
                &workspace_path,
                config.clone(),
                "process_stop",
                json!({"id": id}),
            )
            .await;
    }
}
