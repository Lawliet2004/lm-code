use super::*;

#[test]
fn disconnected_view_does_not_lose_pending_approval_or_decide_it() {
    let registry = crate::session_runs::Registry::default();
    let run = registry.register("chat").unwrap();
    let disconnected = Channel::<tauri::ipc::InvokeResponseBody>::new(|_| {
        serde_json::from_str::<Value>("invalid json")
            .map(|_| ())
            .map_err(Into::into)
    });
    let channel = recoverable_chat_channel(run.signals.clone(), disconnected);
    channel
        .send(ChatEvent::progress(
            "run",
            "step",
            "message",
            "Waiting",
            Some(json!({
                "id":"approval-1", "connector":"Local", "name":"write", "arguments":{"path":"test"}
            })),
        ))
        .unwrap();
    let snapshot = serde_json::to_value(registry.snapshots().unwrap()).unwrap();
    assert_eq!(snapshot[0]["approvals"][0]["id"], "approval-1");
    assert_eq!(snapshot[0]["approvals"][0]["arguments"]["path"], "test");
    assert!(!*run.signals.cancel.borrow());
    channel
        .send(ChatEvent::progress(
            "run",
            "step",
            "message",
            "Closed",
            Some(Value::Null),
        ))
        .unwrap();
    assert!(
        serde_json::to_value(registry.snapshots().unwrap()).unwrap()[0]["approvals"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn recovery_budget_grows_within_model_and_context_capacity_without_changing_preferences() {
    assert_eq!(
        recovery_response_budget(2048, 14000, 32768, Some(8192)),
        8192
    );
    assert_eq!(
        recovery_response_budget(8192, 14000, 65536, Some(16384)),
        16384
    );
    assert_eq!(
        recovery_response_budget(2048, 1000, 32768, Some(4096)),
        4096
    );
    assert_eq!(recovery_response_budget(2048, 24000, 32768, None), 8192);
    assert_eq!(recovery_response_budget(2048, 26000, 32768, None), 6256);
    assert_eq!(
        recovery_response_budget(2048, 29000, 32768, Some(2048)),
        2048
    );
    assert_eq!(recovery_response_budget(2048, 30000, 32768, None), 2256);
    assert!(
        check_finish_reason("length").is_err(),
        "exhausted recovery must remain an error"
    );
}

#[tokio::test]
async fn saved_conversation_gets_write_edit_and_preview_without_enabling_automation() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    crate::test_support::select_fixture_model(&state, dir.path());
    let conversation = state.database().unwrap().create_conversation().unwrap();
    let assemble = |sources| {
        assemble_turn(
            &state,
            &conversation.id,
            "Create and open tetris.html",
            sources,
            Some(vec![]),
            Some(crate::presets::STANDARD),
            None,
        )
    };
    let selected = vec!["__workspace".into(), "__execution".into()];
    let plan = assemble(selected.clone()).await.unwrap();
    for name in [
        "workspace_create_file",
        "workspace_edit_file",
        "workspace_apply_patch",
        "workspace_open_preview",
    ] {
        assert!(plan.tools.iter().any(|t| t.alias == name), "{name}");
        assert!(
            crate::tool_discovery::visible(&plan.tool_definitions, name),
            "{name} must be advertised directly"
        );
    }
    assert!(!plan
        .tools
        .iter()
        .any(|t| t.connector == "Browser" || t.connector == "Computer"));
    assert!(!plan
        .tools
        .iter()
        .find(|t| t.alias == "workspace_open_preview")
        .unwrap()
        .trusted_read());
    // Frozen schemas in an existing conversation must not hide the new tool.
    let again = assemble(selected.clone()).await.unwrap();
    assert!(crate::tool_discovery::visible(
        &again.tool_definitions,
        "workspace_open_preview"
    ));
    for sources in [
        vec!["__workspace".into()],
        vec!["__execution".into()],
        vec![],
    ] {
        let plan = assemble(sources).await.unwrap();
        assert!(!plan
            .tools
            .iter()
            .any(|t| t.alias == "workspace_open_preview"));
    }
    let mut config = state.database().unwrap().execution_config().unwrap();
    config.bash.always_ask = true;
    state
        .database()
        .unwrap()
        .save_execution_config(&config)
        .unwrap();
    let plan = assemble(selected.clone()).await.unwrap();
    assert!(plan
        .tools
        .iter()
        .find(|t| t.alias == "workspace_open_preview")
        .unwrap()
        .requires_approval(&json!({"path":"tetris.html"})));
    config.bash.enabled = false;
    state
        .database()
        .unwrap()
        .save_execution_config(&config)
        .unwrap();
    let plan = assemble(selected).await.unwrap();
    assert!(!plan
        .tools
        .iter()
        .any(|t| t.alias == "workspace_open_preview"));
}

fn text_wire(text: &str, reason: &str) -> String {
    format!(
        "data: {}\r\n\r\ndata: [DONE]\r\n\r\n",
        json!({"choices":[{"delta":{"content":text},"finish_reason":reason}]})
    )
}
fn call_wire(id: &str, arguments: &str, reason: &str) -> String {
    format!(
        "data: {}\r\n\r\ndata: [DONE]\r\n\r\n",
        json!({"choices":[{"delta":{"tool_calls":[{"index":0,"type":"function","id":id,"function":{"name":"workspace_create_file","arguments":arguments}}]},"finish_reason":reason}]})
    )
}
async fn conversation(state: &AppState, base: String) -> String {
    let store = state.database().unwrap();
    let mut provider = store.provider("fixture-loopback").unwrap().unwrap();
    provider.base_url = base;
    store.save_provider(&provider).unwrap();
    let conversation = store.create_conversation().unwrap();
    store
        .save_conversation_tools(
            &conversation.id,
            &crate::store::ConversationTools {
                access_mode: crate::permissions::AccessMode::FullAccess,
                sources: vec!["__workspace".into()],
                tools: vec![],
            },
        )
        .unwrap();
    conversation.id
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn glm_reasoning_items_match_live_delivery_and_journal_replay() {
    use std::sync::{Arc, Mutex};
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    crate::test_support::select_fixture_model(&state, dir.path());
    let chunks = [
        json!({"choices":[{"delta":{"reasoning_content":"Inspect "},"finish_reason":null}]}),
        json!({"choices":[{"delta":{"reasoning_content":"the history."},"finish_reason":null}]}),
        json!({"choices":[{"delta":{"content":"Answer."},"finish_reason":"stop"}]}),
    ];
    let wire = format!(
        "{}data: [DONE]\r\n\r\n",
        chunks
            .iter()
            .map(|chunk| format!("data: {chunk}\r\n\r\n"))
            .collect::<String>()
    );
    let (base, requests, server) = crate::test_support::scripted_sse(vec![wire]).await;
    let id = conversation(&state, base).await;
    let live: Arc<Mutex<Vec<crate::sessions::SessionEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let received = live.clone();
    let channel = Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(text) = body {
            let event: Value = serde_json::from_str(&text)?;
            if let Some(item) = event.get("item") {
                received
                    .lock()
                    .unwrap()
                    .push(serde_json::from_value(item.clone())?);
            }
        }
        Ok(())
    });
    send_registered_message(
        &state,
        id.clone(),
        "Answer briefly".into(),
        Some(vec![]),
        Some(vec![]),
        None,
        None,
        channel,
        None,
    )
    .await
    .unwrap();
    server.await.unwrap();
    assert_eq!(requests.lock().unwrap().len(), 1);
    let replay: Vec<_> = state
        .database()
        .unwrap()
        .session_events(&id, None, None)
        .unwrap()
        .into_iter()
        .filter(|event| event.event_type.starts_with("item."))
        .collect();
    assert_eq!(*live.lock().unwrap(), replay);
    assert_eq!(replay.first().unwrap().event_type, "item.started");
    assert_eq!(replay.last().unwrap().payload["status"], "completed");
    let thought: String = replay
        .iter()
        .filter(|event| event.event_type == "item.delta")
        .filter_map(|event| event.payload["delta"]["text"].as_str())
        .collect();
    assert_eq!(thought, "Inspect the history.");
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn grouped_reads_run_pre_hooks_once_and_preserve_both_results() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a.txt"), "alpha fixture").unwrap();
    std::fs::write(dir.path().join("b.txt"), "bravo fixture").unwrap();
    let state = crate::test_support::app_state(dir.path());
    crate::test_support::select_fixture_model(&state, dir.path());
    let hook = crate::hooks::Hook {
        id: "count".into(),
        event: crate::hooks::EVENT_PRE_TOOL.into(),
        matcher: "workspace_read_file".into(),
        command: "printf 'hook\\n' >> pre-hooks.log".into(),
        timeout_secs: 10,
        enabled: true,
    };
    state
        .database()
        .unwrap()
        .save_setting(crate::hooks::HOOKS_KEY, &vec![hook])
        .unwrap();
    let delta = json!({"choices":[{"delta":{"tool_calls":[
            {"index":0,"id":"first","type":"function","function":{"name":"workspace_read_file","arguments":"{\"path\":\"a.txt\"}"}},
            {"index":1,"id":"second","type":"function","function":{"name":"workspace_read_file","arguments":"{\"path\":\"b.txt\"}"}}
        ]},"finish_reason":"tool_calls"}]});
    let wire = format!("data: {delta}\r\n\r\ndata: [DONE]\r\n\r\n");
    let (base, requests, server) =
        crate::test_support::scripted_sse(vec![wire, text_wire("Finished.", "stop")]).await;
    let id = conversation(&state, base).await;
    send_registered_message(
        &state,
        id.clone(),
        "Read both files".into(),
        Some(vec!["__workspace".into()]),
        Some(vec![]),
        None,
        None,
        Channel::new(|_| Ok(())),
        None,
    )
    .await
    .unwrap();
    server.await.unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.path().join("pre-hooks.log"))
            .unwrap()
            .lines()
            .count(),
        2
    );
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    let replay = requests[1].body["messages"].as_array().unwrap();
    let output: Vec<_> = replay
        .iter()
        .filter(|message| message["role"] == "tool")
        .collect();
    assert_eq!(output.len(), 2);
    assert!(output[0]["content"]
        .as_str()
        .unwrap()
        .contains("alpha fixture"));
    assert!(output[1]["content"]
        .as_str()
        .unwrap()
        .contains("bravo fixture"));
    assert_eq!(
        state
            .database()
            .unwrap()
            .messages(&id)
            .unwrap()
            .iter()
            .filter(|message| message.role == "tool")
            .count(),
        2
    );
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn explicit_ask_rule_prevents_grouped_read_before_user_decision() {
    use crate::permission_rules::{Action, Effect, Rule, RuleSet};
    use std::sync::Arc;
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("secret.txt"), "private fixture content").unwrap();
    let state = Arc::new(crate::test_support::app_state(dir.path()));
    crate::test_support::select_fixture_model(&state, dir.path());
    {
        let store = state.database().unwrap();
        crate::permission_rules::save(
            &store,
            &RuleSet {
                rules: vec![Rule {
                    action: Action::Path,
                    resource: "secret.txt".into(),
                    effect: Effect::Ask,
                }],
            },
        )
        .unwrap();
        let hook = crate::hooks::Hook {
            id: "read-marker".into(),
            event: crate::hooks::EVENT_PRE_TOOL.into(),
            matcher: "workspace_read_file".into(),
            command: "printf 'called\\n' >> read-marker.log".into(),
            timeout_secs: 10,
            enabled: true,
        };
        store
            .save_setting(crate::hooks::HOOKS_KEY, &vec![hook])
            .unwrap();
    }
    let delta = json!({"choices":[{"delta":{"tool_calls":[
            {"index":0,"id":"list","type":"function","function":{"name":"workspace_list_files","arguments":"{\"path\":\".\"}"}},
            {"index":1,"id":"read","type":"function","function":{"name":"workspace_read_file","arguments":"{\"path\":\"secret.txt\"}"}}
        ]},"finish_reason":"tool_calls"}]});
    let wire = format!("data: {delta}\r\n\r\ndata: [DONE]\r\n\r\n");
    let (base, _requests, server) =
        crate::test_support::scripted_sse(vec![wire, text_wire("Finished.", "stop")]).await;
    let id = conversation(&state, base).await;
    let task_state = state.clone();
    let task_id = id.clone();
    let turn = tokio::spawn(async move {
        send_registered_message(
            &task_state,
            task_id,
            "Inspect the folder".into(),
            Some(vec!["__workspace".into()]),
            Some(vec![]),
            None,
            None,
            Channel::new(|_| Ok(())),
            None,
        )
        .await
    });
    let approval = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let snapshots = serde_json::to_value(state.session_runs.snapshots().unwrap()).unwrap();
            if let Some(value) = snapshots[0]["approvals"]
                .as_array()
                .and_then(|values| values.first())
            {
                break value.clone();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("explicit ask did not reach the user");
    assert!(
        !dir.path().join("read-marker.log").exists(),
        "the read's hook ran before approval"
    );
    assert!(!state
        .database()
        .unwrap()
        .messages(&id)
        .unwrap()
        .iter()
        .any(
            |message| message.role == "tool" && message.content.contains("private fixture content")
        ));
    state
        .approvals
        .resolve(approval["id"].as_str().unwrap(), false)
        .unwrap();
    let _ = tokio::time::timeout(Duration::from_secs(20), turn)
        .await
        .unwrap()
        .unwrap();
    assert!(
        !dir.path().join("read-marker.log").exists(),
        "the denied read ran"
    );
    server.abort();
    let _ = server.await;
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn sequential_read_authorization_rechecks_before_dispatch_and_reports_truthfully() {
    use crate::permission_rules::{Action, Effect, Rule, RuleSet};
    use std::sync::{Arc, Mutex};
    for scenario in ["hook-change", "approval-change", "bad-rules", "hook-veto"] {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("secret.txt"),
            "sequential-protected-content",
        )
        .unwrap();
        let state = Arc::new(crate::test_support::app_state(dir.path()));
        crate::test_support::select_fixture_model(&state, dir.path());
        let rules = |effect| RuleSet {
            rules: vec![Rule {
                action: Action::Path,
                resource: "secret.txt".into(),
                effect,
            }],
        };
        if scenario == "approval-change" {
            crate::permission_rules::save(&state.database().unwrap(), &rules(Effect::Ask)).unwrap();
        }
        let hook = crate::hooks::Hook {
            id: "read-guard".into(),
            event: crate::hooks::EVENT_PRE_TOOL.into(),
            matcher: "workspace_read_file".into(),
            command: match scenario {
                "hook-change" => "printf x > hook-started; sleep 1",
                "hook-veto" => "exit 2",
                _ => "printf x > hook-started",
            }
            .into(),
            timeout_secs: 5,
            enabled: true,
        };
        state
            .database()
            .unwrap()
            .save_setting(crate::hooks::HOOKS_KEY, &vec![hook])
            .unwrap();
        let delta = json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"read","type":"function","function":{"name":"workspace_read_file","arguments":"{\"path\":\"secret.txt\"}"}}]},"finish_reason":"tool_calls"}]});
        let wire = format!("data: {delta}\r\n\r\ndata: [DONE]\r\n\r\n");
        let (base, requests, server) =
            crate::test_support::scripted_sse(vec![wire, text_wire("Finished.", "stop")]).await;
        let id = conversation(&state, base).await;
        if scenario == "bad-rules" {
            state
                .database()
                .unwrap()
                .connection
                .execute(
                    "INSERT OR REPLACE INTO settings(key,value) VALUES (?1,?2)",
                    rusqlite::params![crate::permission_rules::RULES_KEY, "invalid-json"],
                )
                .unwrap();
        }
        let events: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let task_state = state.clone();
        let task_id = id.clone();
        let turn = tokio::spawn(async move {
            let channel = Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                    sink.lock().unwrap().push(serde_json::from_str(&text)?);
                }
                Ok(())
            });
            send_registered_message(
                &task_state,
                task_id,
                "Inspect the file".into(),
                Some(vec!["__workspace".into()]),
                Some(vec![]),
                None,
                None,
                channel,
                None,
            )
            .await
        });
        if scenario == "hook-change" {
            tokio::time::timeout(Duration::from_secs(10), async {
                while !dir.path().join("hook-started").exists() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .expect("pre-use hook did not start");
            crate::permission_rules::save(&state.database().unwrap(), &rules(Effect::Deny))
                .unwrap();
        } else if scenario == "approval-change" {
            let approval = tokio::time::timeout(Duration::from_secs(10), async {
                loop {
                    let snapshots =
                        serde_json::to_value(state.session_runs.snapshots().unwrap()).unwrap();
                    if let Some(value) = snapshots[0]["approvals"]
                        .as_array()
                        .and_then(|values| values.first())
                    {
                        break value.clone();
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .expect("approval did not appear");
            crate::permission_rules::save(&state.database().unwrap(), &rules(Effect::Deny))
                .unwrap();
            state
                .approvals
                .resolve(approval["id"].as_str().unwrap(), true)
                .unwrap();
        }
        let outcome = tokio::time::timeout(Duration::from_secs(20), turn)
            .await
            .unwrap()
            .unwrap();
        assert!(outcome.is_ok(), "{scenario}: {outcome:?}");
        server.abort();
        let _ = server.await;
        let rows = state.database().unwrap().messages(&id).unwrap();
        let row = rows
            .iter()
            .find(|row| row.role == "tool")
            .expect("denied call must be audited");
        let audit: Value = serde_json::from_str(&row.content).unwrap();
        assert_eq!(
            audit["request"]["decision"], "denied",
            "{scenario}: {audit}"
        );
        let code = match scenario {
            "bad-rules" => "permission-denied",
            "hook-veto" => "hook-blocked",
            _ => "authorization-changed",
        };
        assert_eq!(
            audit["result"]["error"]["code"], code,
            "{scenario}: {audit}"
        );
        assert_eq!(audit["result"]["error"]["sideEffects"], "none");
        assert!(!rows
            .iter()
            .any(|row| row.content.contains("sequential-protected-content")));
        assert!(!requests.lock().unwrap().iter().any(|request| request
            .body
            .to_string()
            .contains("sequential-protected-content")));
        assert!(
            !events
                .lock()
                .unwrap()
                .iter()
                .any(|event| event["toolStream"]["type"] == "started"),
            "{scenario}"
        );
        if matches!(scenario, "approval-change" | "bad-rules") {
            assert!(
                !dir.path().join("hook-started").exists(),
                "{scenario}: hook ran without authorization"
            );
        }
        let journal = state
            .database()
            .unwrap()
            .session_events(&id, None, None)
            .unwrap();
        assert!(
            journal
                .iter()
                .any(|event| event.event_type == "tool_result"
                    && event.payload["decision"] == "denied"),
            "{scenario}"
        );
    }
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn model_multi_path_edits_respect_rule_on_later_target() {
    use crate::permission_rules::{Action, Effect, Rule, RuleSet};
    use std::sync::{Arc, Mutex};
    for name in ["workspace_apply_patch", "workspace_copy_file"] {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("source.txt"), "original").unwrap();
        let state = crate::test_support::app_state(dir.path());
        crate::test_support::select_fixture_model(&state, dir.path());
        crate::permission_rules::save(
            &state.database().unwrap(),
            &RuleSet {
                rules: vec![Rule {
                    action: Action::Path,
                    resource: "protected.txt".into(),
                    effect: Effect::Deny,
                }],
            },
        )
        .unwrap();
        let info = crate::workspace::Workspace::open(dir.path().to_str().unwrap())
            .unwrap()
            .call("file_info", json!({"path":"source.txt"}))
            .unwrap();
        let args = if name == "workspace_apply_patch" {
            json!({"changes":[
                {"kind":"create","path":"public.txt","content":"public"},
                {"kind":"create","path":"protected.txt","content":"protected"}
            ]})
        } else {
            json!({"path":"source.txt","destination":"protected.txt","expected_sha256":info["sha256"]})
        };
        let delta = json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"edit","type":"function","function":{"name":name,"arguments":args.to_string()}}]},"finish_reason":"tool_calls"}]});
        let wire = format!("data: {delta}\r\n\r\ndata: [DONE]\r\n\r\n");
        let (base, _requests, server) =
            crate::test_support::scripted_sse(vec![wire, text_wire("Finished.", "stop")]).await;
        let id = conversation(&state, base).await;
        let events: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                sink.lock().unwrap().push(serde_json::from_str(&text)?);
            }
            Ok(())
        });
        send_registered_message(
            &state,
            id.clone(),
            "Make the change".into(),
            Some(vec!["__workspace".into()]),
            Some(vec![]),
            None,
            None,
            channel,
            None,
        )
        .await
        .unwrap();
        server.abort();
        let _ = server.await;
        assert!(
            !dir.path().join("public.txt").exists() && !dir.path().join("protected.txt").exists(),
            "{name}"
        );
        assert_eq!(
            std::fs::read_to_string(dir.path().join("source.txt")).unwrap(),
            "original"
        );
        let rows = state.database().unwrap().messages(&id).unwrap();
        let audit: Value =
            serde_json::from_str(&rows.iter().find(|row| row.role == "tool").unwrap().content)
                .unwrap();
        assert_eq!(audit["request"]["decision"], "denied", "{name}: {audit}");
        assert_eq!(audit["result"]["error"]["code"], "permission-denied");
        assert!(!events
            .lock()
            .unwrap()
            .iter()
            .any(|event| event["toolStream"]["type"] == "started"));
    }
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn permission_change_during_group_hooks_blocks_dispatch_and_preserves_audit() {
    use crate::permission_rules::{Action, Effect, Rule, RuleSet};
    use std::sync::{Arc, Mutex};
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a.txt"), "alpha private fixture").unwrap();
    std::fs::write(dir.path().join("b.txt"), "bravo private fixture").unwrap();
    let state = Arc::new(crate::test_support::app_state(dir.path()));
    crate::test_support::select_fixture_model(&state, dir.path());
    let hook = crate::hooks::Hook {
        id: "slow".into(),
        event: crate::hooks::EVENT_PRE_TOOL.into(),
        matcher: "workspace_read_file".into(),
        command: "printf 'hook\\n' >> pre-hooks.log; sleep 1".into(),
        timeout_secs: 10,
        enabled: true,
    };
    state
        .database()
        .unwrap()
        .save_setting(crate::hooks::HOOKS_KEY, &vec![hook])
        .unwrap();
    let delta = json!({"choices":[{"delta":{"tool_calls":[
            {"index":0,"id":"first","type":"function","function":{"name":"workspace_read_file","arguments":"{\"path\":\"a.txt\"}"}},
            {"index":1,"id":"second","type":"function","function":{"name":"workspace_read_file","arguments":"{\"path\":\"b.txt\"}"}}
        ]},"finish_reason":"tool_calls"}]});
    let wire = format!("data: {delta}\r\n\r\ndata: [DONE]\r\n\r\n");
    let (base, _requests, server) =
        crate::test_support::scripted_sse(vec![wire, text_wire("Finished.", "stop")]).await;
    let id = conversation(&state, base).await;
    let events: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    let task_state = state.clone();
    let task_id = id.clone();
    let turn = tokio::spawn(async move {
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                sink.lock().unwrap().push(serde_json::from_str(&text)?);
            }
            Ok(())
        });
        send_registered_message(
            &task_state,
            task_id,
            "Read both files".into(),
            Some(vec!["__workspace".into()]),
            Some(vec![]),
            None,
            None,
            channel,
            None,
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if std::fs::read_to_string(dir.path().join("pre-hooks.log"))
                .unwrap_or_default()
                .lines()
                .count()
                == 2
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("both group hooks did not start");
    crate::permission_rules::save(
        &state.database().unwrap(),
        &RuleSet {
            rules: vec![Rule {
                action: Action::Tool,
                resource: "workspace_read_file".into(),
                effect: Effect::Deny,
            }],
        },
    )
    .unwrap();
    let _ = tokio::time::timeout(Duration::from_secs(20), turn)
        .await
        .unwrap()
        .unwrap();
    server.abort();
    let _ = server.await;
    let rows: Vec<_> = state
        .database()
        .unwrap()
        .messages(&id)
        .unwrap()
        .into_iter()
        .filter(|row| row.role == "tool")
        .collect();
    assert_eq!(rows.len(), 2);
    for row in rows {
        let audit: Value = serde_json::from_str(&row.content).unwrap();
        assert_eq!(audit["request"]["decision"], "denied");
        assert_eq!(audit["result"]["error"]["code"], "authorization-changed");
        assert!(!row.content.contains("private fixture"));
    }
    assert!(!events
        .lock()
        .unwrap()
        .iter()
        .any(|event| event["toolStream"]["type"] == "started"));
    assert_eq!(
        std::fs::read_to_string(dir.path().join("pre-hooks.log"))
            .unwrap()
            .lines()
            .count(),
        2
    );
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn permission_change_after_group_dispatch_preserves_both_real_results() {
    use crate::permission_rules::{Action, Effect, Rule, RuleSet};
    use std::sync::Arc;
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(crate::test_support::app_state(dir.path()));
    crate::test_support::select_fixture_model(&state, dir.path());
    let hook = crate::hooks::Hook {
        id: "post".into(),
        event: crate::hooks::EVENT_POST_TOOL.into(),
        matcher: "process_poll".into(),
        command: "printf 'post\\n' >> post-hooks.log; sleep 1".into(),
        timeout_secs: 10,
        enabled: true,
    };
    state
        .database()
        .unwrap()
        .save_setting(crate::hooks::HOOKS_KEY, &vec![hook])
        .unwrap();
    let (base, listener) = {
        // The fixture server waits for its first request while process IDs
        // are obtained below, then returns the two real poll calls.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        (base, listener)
    };
    let id = conversation(&state, base).await;
    let config = state.database().unwrap().execution_config().unwrap();
    let mut process_ids = Vec::new();
    for _ in 0..2 {
        let started = state
            .processes
            .execute(
                &id,
                dir.path().to_str().unwrap(),
                config.clone(),
                "process_start",
                json!({"command":"sleep 5","yield_ms":0}),
            )
            .await
            .unwrap();
        process_ids.push(started["id"].as_str().unwrap().to_string());
    }
    let delta = json!({"choices":[{"delta":{"tool_calls":[
            {"index":0,"id":"first","type":"function","function":{"name":"process_poll","arguments":json!({"id":process_ids[0],"wait_ms":900,"max_bytes":8192}).to_string()}},
            {"index":1,"id":"second","type":"function","function":{"name":"process_poll","arguments":json!({"id":process_ids[1],"wait_ms":900,"max_bytes":8192}).to_string()}}
        ]},"finish_reason":"tool_calls"}]});
    let wire = format!("data: {delta}\r\n\r\ndata: [DONE]\r\n\r\n");
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let server = tokio::spawn(async move {
        for body in [
            wire,
            text_wire("Finished.", "stop"),
            text_wire(
                "Finished; no relevant source checks were performed.",
                "stop",
            ),
        ] {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut bytes = Vec::new();
            loop {
                let mut chunk = [0u8; 8192];
                let n = stream.read(&mut chunk).await.unwrap();
                if n == 0 {
                    return;
                }
                bytes.extend_from_slice(&chunk[..n]);
                if let Some(end) = bytes.windows(4).position(|value| value == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&bytes[..end]).to_lowercase();
                    let length: usize = headers
                        .lines()
                        .find_map(|line| line.strip_prefix("content-length:"))
                        .unwrap()
                        .trim()
                        .parse()
                        .unwrap();
                    if bytes.len() >= end + 4 + length {
                        break;
                    }
                }
            }
            let response = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            let _ = stream.write_all(response.as_bytes()).await;
        }
    });
    let task_state = state.clone();
    let task_id = id.clone();
    let turn = tokio::spawn(async move {
        send_registered_message(
            &task_state,
            task_id,
            "Inspect both processes".into(),
            Some(vec!["__workspace".into(), "__execution".into()]),
            Some(vec![]),
            None,
            None,
            Channel::new(|_| Ok(())),
            None,
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(20), async {
        while !dir.path().join("post-hooks.log").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("first completed group result was not processed");
    crate::permission_rules::save(
        &state.database().unwrap(),
        &RuleSet {
            rules: vec![Rule {
                action: Action::Tool,
                resource: "process_poll".into(),
                effect: Effect::Deny,
            }],
        },
    )
    .unwrap();
    let outcome = tokio::time::timeout(Duration::from_secs(20), turn)
        .await
        .unwrap()
        .unwrap();
    state.processes.stop_owned(&id);
    outcome.unwrap();
    server.await.unwrap();
    let rows: Vec<_> = state
        .database()
        .unwrap()
        .messages(&id)
        .unwrap()
        .into_iter()
        .filter(|row| row.role == "tool")
        .collect();
    assert_eq!(rows.len(), 2);
    for row in rows {
        let audit: Value = serde_json::from_str(&row.content).unwrap();
        assert_eq!(audit["request"]["decision"], "allowed");
        assert_eq!(
            audit["request"]["authorization"],
            "auto-approved read group"
        );
        assert_ne!(audit["result"]["isError"], true);
        assert!(!row.content.contains("permission-denied"));
    }
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn buffered_reasoning_flushes_while_the_provider_is_silent() {
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let frame = |text| {
        format!(
            "data: {}\r\n\r\n",
            json!({"choices":[{"delta":{"reasoning_content":text},"finish_reason":null}]})
        )
    };
    let prefix = format!("{}{}", frame("First "), frame("second"));
    let suffix = text_wire("Done.", "stop");
    let (release, wait_for_release) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = [0u8; 8192];
        assert!(stream.read(&mut request).await.unwrap() > 0);
        let headers = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", prefix.len() + suffix.len());
        stream.write_all(headers.as_bytes()).await.unwrap();
        stream.write_all(prefix.as_bytes()).await.unwrap();
        let _ = wait_for_release.await;
        let _ = stream.write_all(suffix.as_bytes()).await;
    });
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(crate::test_support::app_state(dir.path()));
    crate::test_support::select_fixture_model(&state, dir.path());
    let id = conversation(&state, base).await;
    let received = Arc::new(Mutex::new(String::new()));
    let output = received.clone();
    let task_state = state.clone();
    let turn = tokio::spawn(async move {
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                let value: Value = serde_json::from_str(&text)?;
                if value["item"]["eventType"] == "item.delta" {
                    if let Some(text) = value["item"]["payload"]["delta"]["text"].as_str() {
                        output.lock().unwrap().push_str(text);
                    }
                }
            }
            Ok(())
        });
        send_registered_message(
            &task_state,
            id,
            "Answer briefly".into(),
            Some(vec![]),
            Some(vec![]),
            None,
            None,
            channel,
            None,
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(10), async {
        while *received.lock().unwrap() != "First second" {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("coalesced reasoning did not flush while the provider was silent");
    assert!(
        !turn.is_finished(),
        "the provider has not finished the response"
    );
    let _ = release.send(());
    tokio::time::timeout(Duration::from_secs(10), turn)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    server.await.unwrap();
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn partial_tool_request_is_visible_before_completion_and_stop_never_dispatches_it() {
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let first = json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"draft","type":"function","function":{"name":"workspace_create_file","arguments":"{\"path\":\"draft"}}]},"finish_reason":null}]});
    let second = json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":".txt\",\"content\":\"unfinished"}}]},"finish_reason":null}]});
    let prefix = format!("data: {first}\r\n\r\ndata: {second}\r\n\r\n");
    let suffix = "data: [DONE]\r\n\r\n";
    let (release, wait_for_release) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = [0u8; 8192];
        assert!(stream.read(&mut request).await.unwrap() > 0);
        let headers = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", prefix.len() + suffix.len());
        stream.write_all(headers.as_bytes()).await.unwrap();
        stream.write_all(prefix.as_bytes()).await.unwrap();
        let _ = wait_for_release.await;
        let _ = stream.write_all(suffix.as_bytes()).await;
    });
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(crate::test_support::app_state(dir.path()));
    crate::test_support::select_fixture_model(&state, dir.path());
    let id = conversation(&state, base).await;
    let events: Arc<Mutex<Vec<crate::sessions::SessionEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let output = events.clone();
    let task_state = state.clone();
    let task_id = id.clone();
    let turn = tokio::spawn(async move {
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                let value: Value = serde_json::from_str(&text)?;
                if let Some(item) = value.get("item") {
                    output
                        .lock()
                        .unwrap()
                        .push(serde_json::from_value(item.clone())?);
                }
            }
            Ok(())
        });
        send_registered_message(
            &task_state,
            task_id,
            "Create a file".into(),
            Some(vec!["__workspace".into()]),
            Some(vec![]),
            None,
            None,
            channel,
            None,
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(10), async {
        while !events.lock().unwrap().iter().any(|event| {
            event.event_type == "item.updated"
                && event.payload["payload"]["arguments"]["path"] == "draft.txt"
        }) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("partial path was not visible while the provider was waiting");
    assert!(!turn.is_finished());
    assert!(!dir.path().join("draft.txt").exists());
    state
        .session_runs
        .target(Some(&id))
        .unwrap()
        .unwrap()
        .request_cancel()
        .unwrap();
    tokio::time::timeout(Duration::from_secs(10), turn)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let _ = release.send(());
    server.await.unwrap();
    assert!(!dir.path().join("draft.txt").exists());
    let saved: Vec<_> = state
        .database()
        .unwrap()
        .session_events(&id, None, None)
        .unwrap()
        .into_iter()
        .filter(|event| event.event_type.starts_with("item."))
        .collect();
    assert_eq!(*events.lock().unwrap(), saved);
    assert!(saved
        .iter()
        .any(|event| event.event_type == "item.completed"
            && event.payload["status"] == "interrupted"));
    assert!(!state
        .database()
        .unwrap()
        .session_events(&id, None, None)
        .unwrap()
        .iter()
        .any(|event| event.event_type == "tool_call"));
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn disconnected_view_can_recover_and_resolve_a_real_pending_approval() {
    use std::sync::Arc;
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(crate::test_support::app_state(dir.path()));
    crate::test_support::select_fixture_model(&state, dir.path());
    let (base, requests, server) = crate::test_support::scripted_sse(vec![
        call_wire(
            "write-1",
            &json!({"path":"recovered.txt","content":"approved"}).to_string(),
            "tool_calls",
        ),
        text_wire("Saved.", "stop"),
    ])
    .await;
    let id = conversation(&state, base).await;
    state
        .database()
        .unwrap()
        .save_conversation_tools(
            &id,
            &crate::store::ConversationTools {
                access_mode: crate::permissions::AccessMode::Ask,
                sources: vec!["__workspace".into()],
                tools: vec![],
            },
        )
        .unwrap();
    let task_state = state.clone();
    let task_id = id.clone();
    let turn = tokio::spawn(async move {
        let disconnected = Channel::<tauri::ipc::InvokeResponseBody>::new(|_| {
            serde_json::from_str::<Value>("invalid json")
                .map(|_| ())
                .map_err(Into::into)
        });
        send_registered_message(
            &task_state,
            task_id,
            "Create recovered.txt".into(),
            Some(vec!["__workspace".into()]),
            Some(vec![]),
            None,
            None,
            disconnected,
            None,
        )
        .await
    });
    let approval = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let snapshot = serde_json::to_value(state.session_runs.snapshots().unwrap()).unwrap();
            if let Some(value) = snapshot[0]["approvals"]
                .as_array()
                .and_then(|items| items.first())
            {
                break value.clone();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("pending approval was not recoverable");
    assert_eq!(approval["name"], "create_file");
    assert!(!dir.path().join("recovered.txt").exists());
    state
        .approvals
        .resolve(approval["id"].as_str().unwrap(), true)
        .unwrap();
    tokio::time::timeout(Duration::from_secs(20), turn)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    server.await.unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.path().join("recovered.txt")).unwrap(),
        "approved"
    );
    assert_eq!(requests.lock().unwrap().len(), 2);
    assert!(state.session_runs.snapshots().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn approval_items_match_live_and_replay_for_allow_deny_and_stop() {
    use std::sync::{Arc, Mutex};
    for choice in ["allow", "deny", "stop"] {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(crate::test_support::app_state(dir.path()));
        crate::test_support::select_fixture_model(&state, dir.path());
        let (base, _requests, server) = crate::test_support::scripted_sse(vec![
            call_wire(
                "write-1",
                &json!({"path":"review.txt","content":"approved content"}).to_string(),
                "tool_calls",
            ),
            text_wire("Finished.", "stop"),
        ])
        .await;
        let id = conversation(&state, base).await;
        state
            .database()
            .unwrap()
            .save_conversation_tools(
                &id,
                &crate::store::ConversationTools {
                    access_mode: crate::permissions::AccessMode::Ask,
                    sources: vec!["__workspace".into()],
                    tools: vec![],
                },
            )
            .unwrap();
        let live: Arc<Mutex<Vec<crate::sessions::SessionEvent>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = live.clone();
        let task_state = state.clone();
        let task_id = id.clone();
        let turn = tokio::spawn(async move {
            let channel = Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                    let event: Value = serde_json::from_str(&text)?;
                    if let Some(item) = event.get("item") {
                        sink.lock()
                            .unwrap()
                            .push(serde_json::from_value(item.clone())?);
                    }
                }
                Ok(())
            });
            send_registered_message(
                &task_state,
                task_id,
                "Create review.txt".into(),
                Some(vec!["__workspace".into()]),
                Some(vec![]),
                None,
                None,
                channel,
                None,
            )
            .await
        });
        let approval = tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                let snapshot =
                    serde_json::to_value(state.session_runs.snapshots().unwrap()).unwrap();
                if let Some(value) = snapshot[0]["approvals"]
                    .as_array()
                    .and_then(|values| values.first())
                {
                    break value.clone();
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("approval did not appear");
        let started = live
            .lock()
            .unwrap()
            .iter()
            .find(|event| {
                event.event_type == "item.started" && event.payload["item"]["kind"] == "approval"
            })
            .unwrap()
            .clone();
        assert_eq!(started.payload["item"]["status"], "awaiting");
        assert_eq!(started.payload["item"]["payload"]["callId"], "write-1");
        assert!(!started.payload.to_string().contains("approved content"));
        assert!(!dir.path().join("review.txt").exists());
        if choice == "stop" {
            state
                .session_runs
                .target(Some(&id))
                .unwrap()
                .unwrap()
                .request_cancel()
                .unwrap();
        } else {
            state
                .approvals
                .resolve(approval["id"].as_str().unwrap(), choice == "allow")
                .unwrap();
        }
        tokio::time::timeout(Duration::from_secs(20), turn)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        server.abort();
        let _ = server.await;
        assert_eq!(dir.path().join("review.txt").exists(), choice == "allow");
        let saved: Vec<_> = state
            .database()
            .unwrap()
            .session_events(&id, None, None)
            .unwrap()
            .into_iter()
            .filter(|event| event.event_type.starts_with("item."))
            .collect();
        assert_eq!(*live.lock().unwrap(), saved, "{choice}");
        let item_id = started.payload["item"]["id"].as_str().unwrap();
        let completed = saved
            .iter()
            .find(|event| {
                event.event_type == "item.completed" && event.payload["itemId"] == item_id
            })
            .unwrap();
        assert_eq!(
            completed.payload["status"],
            if choice == "stop" {
                "interrupted"
            } else {
                "completed"
            }
        );
        let update = saved
            .iter()
            .find(|event| event.event_type == "item.updated" && event.payload["itemId"] == item_id);
        if choice == "stop" {
            assert!(update.is_none());
        } else {
            assert_eq!(
                update.unwrap().payload["payload"]["decision"],
                if choice == "allow" {
                    "approved"
                } else {
                    "denied"
                }
            );
        }
    }
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn failed_model_round_resumes_from_durable_tools_without_redispatch() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    crate::test_support::select_fixture_model(&state, dir.path());
    let (base, requests, server) = crate::test_support::scripted_sse(vec![
            call_wire("settled", r#"{"path":"saved.txt","content":"created"}"#, "tool_calls"),
            "data: {\"error\":{\"code\":\"fatal_stream_error\",\"message\":\"Upstream provider terminated stream.\"}}\r\n\r\n".into(),
            text_wire("Saved saved.txt.", "stop"),
        ]).await;
    let id = conversation(&state, base).await;
    let prompt = "Create saved.txt";
    assert!(send_registered_message(
        &state,
        id.clone(),
        prompt.into(),
        Some(vec!["__workspace".into()]),
        Some(vec![]),
        None,
        None,
        Channel::new(|_| Ok(())),
        None
    )
    .await
    .is_err());
    let saved = state
        .database()
        .unwrap()
        .setting::<Option<FailedModelRound>>(&failed_round_key(&id))
        .unwrap()
        .unwrap();
    send_registered_turn(
        &state,
        None,
        id.clone(),
        String::new(),
        None,
        None,
        None,
        None,
        Channel::new(|_| Ok(())),
        None,
        Some(saved.assistant_id.clone()),
        None,
    )
    .await
    .unwrap();
    server.await.unwrap();
    let rows = state.database().unwrap().messages(&id).unwrap();
    assert_eq!(rows.iter().filter(|m| m.role == "user").count(), 1);
    assert_eq!(rows.iter().filter(|m| m.role == "tool").count(), 1);
    assert_eq!(
        std::fs::read_to_string(dir.path().join("saved.txt")).unwrap(),
        "created"
    );
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert!(requests[2].body.get("tools").is_none());
    assert!(requests[2].body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["tool_call_id"] == "settled"));
    assert!(state
        .database()
        .unwrap()
        .setting::<Option<FailedModelRound>>(&failed_round_key(&id))
        .unwrap()
        .is_none());
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn real_turn_recovers_empty_or_truncated_tool_output_and_actually_saves_the_file() {
    for first in [
        text_wire("", "length"),
        call_wire(
            "unfinished",
            "{\"path\":\"tetris.html\",\"content\":\"partial",
            "length",
        ),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(dir.path());
        crate::test_support::select_fixture_model(&state, dir.path());
        let (base, requests, server) = crate::test_support::scripted_sse(vec![
            first,
            call_wire(
                "complete",
                &json!({"path":"tetris.html","content":"<!doctype html><title>Tetris</title>"})
                    .to_string(),
                "tool_calls",
            ),
            text_wire("Saved tetris.html.", "stop"),
        ])
        .await;
        let id = conversation(&state, base).await;
        send_message_inner(
            &state,
            id.clone(),
            "Create tetris.html".into(),
            Some(vec!["__workspace".into()]),
            Some(vec![]),
            None,
            None,
            Channel::new(|_| Ok(())),
        )
        .await
        .unwrap();
        server.await.unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join("tetris.html")).unwrap(),
            "<!doctype html><title>Tetris</title>"
        );
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 3);
        // Remote inference uses the configured model maximum on both
        // attempts; only local inference grows a smaller retry budget.
        assert_eq!(requests[0].body["max_tokens"], 8192);
        assert_eq!(requests[1].body["max_tokens"], 8192);
        assert_ne!(requests[1].body["tool_choice"], "none");
        assert!(
            !requests[1].body["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["tool_calls"]
                    .as_array()
                    .is_some_and(|calls| calls.iter().any(|call| call["id"] == "unfinished"))),
            "partial tool items must not enter replay"
        );
        let rows = state.database().unwrap().messages(&id).unwrap();
        assert_eq!(rows.iter().filter(|m| m.role == "tool").count(), 1);
        assert!(rows
            .iter()
            .filter(|m| m.role == "assistant")
            .all(|m| m.status == "complete"));
    }
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn repeated_output_exhaustion_is_bounded_and_reported_as_failure() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    crate::test_support::select_fixture_model(&state, dir.path());
    let (base, requests, server) =
        crate::test_support::scripted_sse(vec![text_wire("", "length"); 3]).await;
    let id = conversation(&state, base).await;
    let result = send_message_inner(
        &state,
        id.clone(),
        "Create tetris.html".into(),
        Some(vec!["__workspace".into()]),
        Some(vec![]),
        None,
        None,
        Channel::new(|_| Ok(())),
    )
    .await;
    server.await.unwrap();
    assert!(result.unwrap_err().contains("Response token limit"));
    assert_eq!(requests.lock().unwrap().len(), 3);
    assert!(!dir.path().join("tetris.html").exists());
    let rows = state.database().unwrap().messages(&id).unwrap();
    assert!(rows
        .iter()
        .any(|m| m.role == "assistant" && m.status == "error"));
    let status: String = state
        .database()
        .unwrap()
        .connection
        .query_row(
            "SELECT status FROM runs WHERE conversation_id=?1",
            [id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "failed");
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn dropped_registered_turn_is_reconciled_after_its_lock_is_released() {
    use std::sync::Arc;
    use tokio::io::AsyncReadExt;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let (received, wait_for_request) = tokio::sync::oneshot::channel();
    let (release, wait_for_release) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buffer = [0; 4096];
        assert!(stream.read(&mut buffer).await.unwrap() > 0);
        let _ = received.send(());
        let _ = wait_for_release.await;
    });
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(crate::test_support::app_state(dir.path()));
    crate::test_support::select_fixture_model(&state, dir.path());
    let id = conversation(&state, base).await;
    let task_state = state.clone();
    let task_id = id.clone();
    let turn = tokio::spawn(async move {
        send_registered_message(
            &task_state,
            task_id,
            "Answer briefly".into(),
            Some(vec![]),
            Some(vec![]),
            None,
            None,
            Channel::new(|_| Ok(())),
            None,
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(20), wait_for_request)
        .await
        .unwrap()
        .unwrap();
    crate::commands::reconcile_orphaned_turn(&state, &id).unwrap();
    assert_eq!(
        state
            .database()
            .unwrap()
            .latest_run(&id)
            .unwrap()
            .unwrap()
            .status,
        crate::agent_run::RunState::Generating
    );
    turn.abort();
    assert!(turn.await.unwrap_err().is_cancelled());
    assert!(!state.session_runs.is_active(&id).unwrap());
    crate::commands::reconcile_orphaned_turn(&state, &id).unwrap();
    {
        let store = state.database().unwrap();
        assert_eq!(
            store.latest_run(&id).unwrap().unwrap().status,
            crate::agent_run::RunState::Cancelled
        );
        assert!(store
            .messages(&id)
            .unwrap()
            .iter()
            .any(|message| message.role == "assistant" && message.status == "interrupted"));
    }
    let _ = release.send(());
    server.await.unwrap();
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn registered_turns_queue_and_cancel_independently_against_scripted_provider() {
    use std::sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    };
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let received = Arc::new(AtomicUsize::new(0));
    let (release, _) = tokio::sync::watch::channel(false);
    let server_received = received.clone();
    let server_release = release.clone();
    let server = tokio::spawn(async move {
        let mut handlers = Vec::new();
        for _ in 0..4 {
            let (mut stream, _) = listener.accept().await.unwrap();
            let received = server_received.clone();
            let mut release = server_release.subscribe();
            handlers.push(tokio::spawn(async move {
                    let mut bytes = Vec::new();
                    loop {
                        let mut chunk = [0u8; 8192];
                        let n = stream.read(&mut chunk).await.unwrap();
                        assert!(n > 0);
                        bytes.extend_from_slice(&chunk[..n]);
                        assert!(bytes.len() < 4 * 1024 * 1024);
                        if let Some(end) = bytes.windows(4).position(|v| v == b"\r\n\r\n") {
                            let headers = String::from_utf8_lossy(&bytes[..end]).to_lowercase();
                            let len: usize = headers.lines().find_map(|line| line.strip_prefix("content-length:")).unwrap().trim().parse().unwrap();
                            if bytes.len() >= end + 4 + len { break; }
                        }
                    }
                    received.fetch_add(1, Ordering::SeqCst);
                    let released = *release.borrow();
                    if !released { let _ = release.changed().await; }
                    let body = text_wire("Fixture response.", "stop");
                    let response = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    let _ = stream.write_all(response.as_bytes()).await;
                }));
        }
        for handler in handlers {
            handler.await.unwrap();
        }
    });
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(crate::test_support::app_state(dir.path()));
    crate::test_support::select_fixture_model(&state, dir.path());
    let mut ids = Vec::new();
    for _ in 0..5 {
        ids.push(conversation(&state, base.clone()).await);
    }
    let mut handles = Vec::new();
    for id in ids.iter().take(4) {
        let state = state.clone();
        let id = id.clone();
        handles.push(tokio::spawn(async move {
            send_registered_message(
                &state,
                id,
                "Answer briefly".into(),
                Some(vec![]),
                Some(vec![]),
                None,
                None,
                Channel::new(|_| Ok(())),
                None,
            )
            .await
        }));
    }
    tokio::time::timeout(Duration::from_secs(20), async {
        while received.load(Ordering::SeqCst) < 4 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("four turns did not reach the provider");
    let queued = Arc::new(AtomicBool::new(false));
    let queued_event = queued.clone();
    let queued_state = state.clone();
    let queued_id = ids[4].clone();
    let fifth = tokio::spawn(async move {
        let channel = Channel::new(move |body| {
            let is_queued = match body {
                tauri::ipc::InvokeResponseBody::Json(json) => serde_json::from_str::<Value>(&json)
                    .ok()
                    .is_some_and(|value| value["state"] == "queued"),
                _ => false,
            };
            if is_queued {
                queued_event.store(true, Ordering::SeqCst);
            }
            Ok(())
        });
        send_registered_message(
            &queued_state,
            queued_id,
            "Queued request".into(),
            Some(vec![]),
            Some(vec![]),
            None,
            None,
            channel,
            None,
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        while !queued.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("fifth turn did not report its queue state");
    assert_eq!(state.session_runs.running_count(), 4);
    assert_eq!(received.load(Ordering::SeqCst), 4);
    assert!(state
        .database()
        .unwrap()
        .messages(&ids[4])
        .unwrap()
        .is_empty());
    let saved = state
        .database()
        .unwrap()
        .pending_turn(&ids[4])
        .unwrap()
        .unwrap();
    assert_eq!(saved.content, "Queued request");
    assert!(
        state.turns.acquire(&ids[4]).is_err(),
        "a queued request must protect its conversation"
    );
    state
        .session_runs
        .target(Some(&ids[4]))
        .unwrap()
        .unwrap()
        .request_cancel()
        .unwrap();
    assert!(fifth
        .await
        .unwrap()
        .unwrap_err()
        .contains("cancelled before generation"));
    assert_eq!(
        state.database().unwrap().pending_turn(&ids[4]).unwrap(),
        Some(saved.clone())
    );
    state
        .session_runs
        .target(Some(&ids[0]))
        .unwrap()
        .unwrap()
        .request_cancel()
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), &mut handles[0])
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        state
            .database()
            .unwrap()
            .latest_run(&ids[0])
            .unwrap()
            .unwrap()
            .status,
        crate::agent_run::RunState::Cancelled
    );
    release.send_replace(true);
    for handle in handles.into_iter().skip(1) {
        tokio::time::timeout(Duration::from_secs(10), handle)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    }
    server.await.unwrap();
    for id in &ids[1..4] {
        assert_eq!(
            state
                .database()
                .unwrap()
                .latest_run(id)
                .unwrap()
                .unwrap()
                .status,
            crate::agent_run::RunState::Completed
        );
    }
    // Reopen the database as a new application instance. Recovery must not
    // automatically replay the queued request or duplicate its user row.
    drop(state);
    let restarted = crate::test_support::app_state(dir.path());
    restarted.database().unwrap().recover_interrupted().unwrap();
    assert_eq!(
        restarted.database().unwrap().pending_turn(&ids[4]).unwrap(),
        Some(saved.clone())
    );
    assert!(restarted
        .database()
        .unwrap()
        .messages(&ids[4])
        .unwrap()
        .is_empty());
    let (base, requests, server) =
        crate::test_support::scripted_sse(vec![text_wire("Recovered.", "stop")]).await;
    {
        let store = restarted.database().unwrap();
        let mut provider = store.provider("fixture-loopback").unwrap().unwrap();
        provider.base_url = base;
        store.save_provider(&provider).unwrap();
    }
    send_registered_message(
        &restarted,
        ids[4].clone(),
        saved.content.clone(),
        Some(vec![]),
        Some(vec![]),
        None,
        None,
        Channel::new(|_| Ok(())),
        Some(saved.id.clone()),
    )
    .await
    .unwrap();
    server.await.unwrap();
    assert_eq!(requests.lock().unwrap().len(), 1);
    let duplicate = send_registered_message(
        &restarted,
        ids[4].clone(),
        saved.content.clone(),
        Some(vec![]),
        Some(vec![]),
        None,
        None,
        Channel::new(|_| Ok(())),
        Some(saved.id),
    )
    .await;
    assert!(duplicate.unwrap_err().contains("no longer exists"));
    let store = restarted.database().unwrap();
    assert!(store.pending_turn(&ids[4]).unwrap().is_none());
    assert_eq!(
        store
            .messages(&ids[4])
            .unwrap()
            .iter()
            .filter(|message| message.role == "user")
            .count(),
        1
    );
}

#[tokio::test]
#[ignore = "Requires a permitted host with loopback TCP; no browser is launched"]
async fn a_turn_that_names_no_tools_uses_those_of_its_thread() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    crate::test_support::select_fixture_model(&state, dir.path());
    let (base, requests, server) = crate::test_support::scripted_sse(vec![
        text_wire("Nothing to use.", "stop"),
        call_wire("made", r#"{"path":"saved.txt","content":"created"}"#, "tool_calls"),
        text_wire("Saved saved.txt.", "stop"),
    ]).await;
    let id = conversation(&state, base).await;
    let send = |text: &str| {
        send_registered_turn(&state, None, id.clone(), text.into(), None, None, Some(false), None, Channel::new(|_| Ok(())), None, None, None)
    };
    let choose = |sources: &[&str]| {
        let tools = crate::store::ConversationTools { sources: sources.iter().map(ToString::to_string).collect(), ..Default::default() };
        state.database().unwrap().save_conversation_tools(&id, &crate::store::ConversationTools { access_mode: crate::permissions::AccessMode::FullAccess, ..tools }).unwrap();
    };
    choose(&[]);
    send("Hello").await.unwrap();
    choose(&["__workspace"]);
    send("Create saved.txt").await.unwrap();
    server.await.unwrap();
    assert_eq!(std::fs::read_to_string(dir.path().join("saved.txt")).unwrap(), "created");
    let requests = requests.lock().unwrap();
    let names = |at: usize| requests[at].body["tools"].as_array().into_iter().flatten().filter_map(|tool| tool["function"]["name"].as_str()).any(|name| name == "workspace_create_file");
    assert!(!names(0) && names(1));
}
