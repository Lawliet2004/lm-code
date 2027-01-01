use super::*;

#[test]
fn a_new_model_round_starts_its_own_paragraph() {
    assert_eq!(round_break("Checked the files.", "", "Now"), "\n\n");
    assert_eq!(round_break("Checked the files.\n", "", "Now"), "\n");
    assert_eq!(round_break("Checked the files.\n\n", "", "Now"), "");
    assert_eq!(round_break("", "", "Now"), "");
    assert_eq!(round_break("Checked. Now", "Now", " the"), "");
    assert_eq!(round_break("Checked the files.", "", "\n"), "");
}

#[tokio::test]
async fn explicit_images_reach_the_api_even_without_advertised_vision_metadata() {
    let root = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(root.path());
    crate::test_support::select_fixture_model(&state, root.path());
    let image = "data:image/png;base64,aGVsbG8=";
    let prompt = json!({"kind":"lmcode-attachments-v1","text":"Review both","attachments":[
        {"name":"first.png","imageUrl":image}, {"name":"second.png","imageUrl":image}
    ]})
    .to_string();
    let plan = assemble_turn(&state, "", &prompt, vec![], None, None, None)
        .await
        .unwrap();
    assert!(!plan.supports_images);
    let messages = build_turn_messages(&plan);
    let parts = messages.last().unwrap()["content"].as_array().unwrap();
    assert_eq!(
        parts
            .iter()
            .filter(|part| part["image_url"]["url"] == image)
            .count(),
        2
    );
}

#[tokio::test]
async fn non_api_providers_are_rejected_by_harness_assembly() {
    use super::*;
    let root = tempfile::tempdir().unwrap();
    let workspace = root.path().join("ws");
    std::fs::create_dir(&workspace).unwrap();
    let state = crate::test_support::app_state(root.path());
    {
        let store = state.database().unwrap();
        store
            .save_workspace_path(workspace.to_str().unwrap())
            .unwrap();
        // No provider selected (legacy local GGUF slot).
        store
            .save_preferred_model(&crate::providers::ModelSelection {
                provider_id: None,
                model_id: "local.gguf".into(),
            })
            .unwrap();
    }
    let local_err = assemble_turn(&state, "", "hi", vec![], None, None, None)
        .await
        .err()
        .expect("local GGUF must be rejected");
    assert!(
        local_err.contains("direct API models only"),
        "got: {local_err}"
    );

    {
        let store = state.database().unwrap();
        store
            .save_provider(&crate::providers::ProviderConnection {
                id: "chatgpt-subscription".into(),
                name: "ChatGPT Sub".into(),
                api_format: crate::providers::CHATGPT_SUBSCRIPTION.into(),
                base_url: "https://chatgpt.com/backend-api/codex".into(),
                verified: true,
                last_tested_at: None,
                has_api_key: true,
                models: vec![crate::providers::RemoteModel {
                    controls: None,
                    id: "gpt-5".into(),
                    context_length: Some(128_000),
                    max_output_tokens: Some(16_384),
                    tool_support: crate::providers::ToolSupport::Supported,
                    supports_images: false,
                }],
            })
            .unwrap();
        store
            .save_preferred_model(&crate::providers::ModelSelection {
                provider_id: Some("chatgpt-subscription".into()),
                model_id: "gpt-5".into(),
            })
            .unwrap();
    }
    let sub_err = assemble_turn(&state, "", "hi", vec![], None, None, None)
        .await
        .err()
        .expect("subscription provider must be rejected");
    assert!(sub_err.contains("direct API models only"), "got: {sub_err}");
}

fn sse_event(value: serde_json::Value) -> String {
    format!("data: {value}\r\n\r\n")
}
fn sse_completed(output: Vec<serde_json::Value>) -> String {
    sse_event(
        serde_json::json!({"type":"response.completed","response":{"status":"completed","output":output,"usage":{"input_tokens":10,"output_tokens":4}}}),
    )
}
async fn scripted_conversation(state: &crate::AppState, base: String) -> String {
    let store = state.database().unwrap();
    let mut provider = store.provider("fixture-loopback").unwrap().unwrap();
    provider.api_format = crate::providers::OPENAI_RESPONSES.into();
    provider.base_url = base;
    store.save_provider(&provider).unwrap();
    let conversation = store.create_conversation().unwrap();
    store
        .save_conversation_tools(
            &conversation.id,
            &crate::store::ConversationTools {
                access_mode: crate::permissions::AccessMode::FullAccess,
                sources: vec![],
                tools: vec![],
            },
        )
        .unwrap();
    conversation.id
}
fn fixture_call(id: &str, name: &str, args: &str) -> serde_json::Value {
    serde_json::json!({"type":"function_call","id":format!("fc-{id}"),"call_id":format!("call-{id}"),"name":name,"arguments":args})
}
fn fixture_answer(text: &str) -> serde_json::Value {
    serde_json::json!({"type":"message","id":format!("m-{}",text),"role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":text,"annotations":[]}]})
}

#[tokio::test]
async fn native_output_limit_retries_without_dispatching_a_complete_sibling_write() {
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    crate::test_support::select_fixture_model(&state, dir.path());
    std::fs::write(dir.path().join("evidence.txt"), "read after the retry").unwrap();
    let complete = fixture_call(
        "sibling",
        "workspace_create_file",
        r#"{"path":"unexpected.txt","content":"never dispatch"}"#,
    );
    let mut draft = fixture_call("unfinished", "workspace_create_file", "{");
    draft["status"] = json!("incomplete");
    let mut start = draft.clone();
    start["status"] = json!("in_progress");
    start["arguments"] = json!("");
    let cutoff = [
            json!({"type":"response.output_item.done","output_index":0,"item":complete}),
            json!({"type":"response.output_item.added","output_index":1,"item":start}),
            json!({"type":"response.function_call_arguments.delta","output_index":1,"item_id":"fc-unfinished","delta":"{"}),
            json!({"type":"response.output_item.done","output_index":1,"item":draft}),
            json!({"type":"response.incomplete","response":{"status":"incomplete",
                "incomplete_details":{"reason":"max_output_tokens"},"output":[complete,draft]}}),
        ].into_iter().map(sse_event).collect();
    let (base, requests, server) = crate::test_support::scripted_sse(vec![
        cutoff,
        sse_completed(vec![fixture_call(
            "read",
            "workspace_read_file",
            r#"{"path":"evidence.txt"}"#,
        )]),
        sse_completed(vec![fixture_answer("Done")]),
    ])
    .await;
    let owner = scripted_conversation(&state, base).await;
    super::send_registered_message(
        &state,
        owner.clone(),
        "Inspect evidence.txt.".into(),
        Some(vec!["__workspace".into()]),
        Some(vec![]),
        None,
        None,
        tauri::ipc::Channel::new(|_| Ok(())),
        None,
    )
    .await
    .unwrap();
    server.await.unwrap();
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    let retry = requests[1].body["input"].to_string();
    assert!(!retry.contains("call-sibling") && !retry.contains("call-unfinished"));
    let result = requests[2].body["input"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["type"] == "function_call_output")
        .unwrap();
    assert_eq!(result["call_id"], "call-read");
    assert!(result["output"]
        .as_str()
        .unwrap()
        .contains("read after the retry"));
    assert!(!dir.path().join("unexpected.txt").exists());
    let store = state.database().unwrap();
    assert_eq!(
        store
            .messages(&owner)
            .unwrap()
            .iter()
            .filter(|message| message.role == "tool")
            .count(),
        1
    );
    let events = store.session_events(&owner, None, None).unwrap();
    assert_eq!(
        events
            .iter()
            .find(|event| event.event_type == "turn_end")
            .unwrap()
            .payload["partial"],
        false
    );
}

#[tokio::test]
async fn plan_mode_refuses_writes_until_plan_submit_approval() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    crate::test_support::select_fixture_model(&state, dir.path());
    let (base, _requests, server) = crate::test_support::scripted_sse(vec![
        sse_completed(vec![fixture_call(
            "1",
            "workspace_create_file",
            "{\"path\":\"made.txt\",\"content\":\"hi\"}",
        )]),
        sse_completed(vec![fixture_call(
            "2",
            "plan_submit",
            "{\"plan\":\"1. Write made.txt\"}",
        )]),
        sse_completed(vec![fixture_call(
            "3",
            "workspace_create_file",
            "{\"path\":\"made.txt\",\"content\":\"hi\"}",
        )]),
        sse_completed(vec![fixture_answer("The file was created.")]),
        sse_completed(vec![fixture_call(
            "4",
            "todo_write",
            "{\"todos\":[{\"text\":\"Write made.txt\",\"status\":\"completed\"}]}",
        )]),
        sse_completed(vec![fixture_answer("Done implementing.")]),
    ])
    .await;
    let conversation = scripted_conversation(&state, base).await;
    let channel = tauri::ipc::Channel::<super::ChatEvent>::new(|_| Ok(()));
    let driver = super::send_message_inner(
        &state,
        conversation.clone(),
        "Plan then write".into(),
        Some(vec!["__workspace".into()]),
        Some(vec![]),
        Some(true),
        None,
        channel,
    );
    let resolver = async {
        for _ in 0..600 {
            if let Some(id) = state.ask_user.pending_ids().into_iter().next() {
                let _ = state.ask_user.resolve_choice(&id, Some("approved".into()));
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("plan_approval was never requested");
    };
    let (result, _) = tokio::join!(driver, resolver);
    result.unwrap();
    server.await.unwrap();
    // The first write was refused; the approved write then committed.
    assert!(dir.path().join("made.txt").exists());
    let rows = state.database().unwrap().messages(&conversation).unwrap();
    let denied = rows
        .iter()
        .filter(|row| row.role == "tool" && row.content.contains("plan-approval-required"))
        .count();
    assert_eq!(denied, 1);
}

#[tokio::test]
async fn approved_plan_and_tools_finish_before_isolated_visual_formatting() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    crate::test_support::select_fixture_model(&state, dir.path());
    let (base, requests, server) = crate::test_support::scripted_sse(vec![
        sse_completed(vec![fixture_call(
            "1",
            "workspace_create_file",
            "{\"path\":\"made.txt\",\"content\":\"hi\"}",
        )]),
        sse_completed(vec![fixture_call(
            "2",
            "plan_submit",
            "{\"plan\":\"1. Write made.txt\"}",
        )]),
        sse_completed(vec![fixture_call(
            "3",
            "workspace_create_file",
            "{\"path\":\"made.txt\",\"content\":\"hi\"}",
        )]),
        sse_completed(vec![fixture_answer("The file was created.")]),
        sse_completed(vec![fixture_call(
            "4",
            "todo_write",
            "{\"todos\":[{\"text\":\"Write made.txt\",\"status\":\"completed\"}]}",
        )]),
        sse_completed(vec![fixture_answer("Done implementing.")]),
        sse_completed(vec![fixture_answer(
            "root = Response([Text(\"Done implementing.\")])",
        )]),
    ])
    .await;
    let conversation = scripted_conversation(&state, base).await;
    state
        .database()
        .unwrap()
        .set_presentation_mode(Some(&conversation), Some(crate::presentation::Mode::Visual))
        .unwrap();
    let channel = tauri::ipc::Channel::<super::ChatEvent>::new(|_| Ok(()));
    let driver = super::send_message_inner(
        &state,
        conversation.clone(),
        "Plan then write".into(),
        Some(vec!["__workspace".into()]),
        Some(vec![]),
        Some(true),
        None,
        channel,
    );
    let resolver = async {
        for _ in 0..600 {
            if let Some(id) = state.ask_user.pending_ids().into_iter().next() {
                let _ = state.ask_user.resolve_choice(&id, Some("approved".into()));
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("plan_approval was never requested");
    };
    let (result, _) = tokio::join!(driver, resolver);
    result.unwrap();
    server.await.unwrap();
    // The first write was refused; the approved write then committed.
    assert!(dir.path().join("made.txt").exists());
    let rows = state.database().unwrap().messages(&conversation).unwrap();
    let denied = rows
        .iter()
        .filter(|row| row.role == "tool" && row.content.contains("plan-approval-required"))
        .count();
    assert_eq!(denied, 1);
    let store = state.database().unwrap();
    let records = store.presentations(&conversation).unwrap();
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].generation_status, "complete");
    assert_eq!(records[0].source_text, "Done implementing.");
    assert_eq!(
        records[0].ui_program,
        "root = Response([Text(\"Done implementing.\")])"
    );
    let request_list = requests.lock().unwrap();
    assert_eq!(request_list.len(), 7);
    assert!(request_list[4]
        .body
        .to_string()
        .contains("active checklist has unfinished work"));
    assert!(request_list[6].body.get("tools").is_none());
    let history: String = store
        .connection
        .query_row(
            "SELECT messages_json FROM conversation_model_history WHERE conversation_id=?1",
            [&conversation],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!history.contains("root = Response"));
    assert!(history.contains("Done implementing."));
    let message = store
        .messages(&conversation)
        .unwrap()
        .into_iter()
        .find(|m| m.id == records[0].message_id)
        .unwrap();
    assert!(message
        .metrics
        .unwrap()
        .rounds
        .iter()
        .any(|round| round.phase.as_deref() == Some("presentation")));
}

#[tokio::test]
async fn verify_before_finish_nudges_once_after_an_unchecked_write() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    crate::test_support::select_fixture_model(&state, dir.path());
    let (base, requests, server) = crate::test_support::scripted_sse(vec![
        sse_completed(vec![fixture_call(
            "1",
            "workspace_create_file",
            "{\"path\":\"made.txt\",\"content\":\"hi\"}",
        )]),
        sse_completed(vec![fixture_answer("All done.")]),
        sse_completed(vec![fixture_answer("Final answer.")]),
    ])
    .await;
    let conversation = scripted_conversation(&state, base).await;
    let channel = tauri::ipc::Channel::<super::ChatEvent>::new(|_| Ok(()));
    super::send_message_inner(
        &state,
        conversation.clone(),
        "Write the file".into(),
        Some(vec!["__workspace".into(), "__execution".into()]),
        Some(vec![]),
        None,
        None,
        channel,
    )
    .await
    .unwrap();
    server.await.unwrap();
    assert!(dir.path().join("made.txt").exists());
    // Exactly one corrective round: request 3 replays the second answer
    // plus the nudge asking the model to run checks before finishing.
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    let third = requests[2].body.to_string();
    assert!(third.contains("have not run checks"), "{third}");
    assert!(third.contains("All done."), "{third}");
}

#[tokio::test]
async fn no_write_or_a_later_check_run_skips_the_verify_nudge() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    crate::test_support::select_fixture_model(&state, dir.path());
    let (base, _requests, server) =
        crate::test_support::scripted_sse(vec![sse_completed(vec![fixture_answer(
            "Just a chat answer.",
        )])])
        .await;
    let conversation = scripted_conversation(&state, base).await;
    let channel = tauri::ipc::Channel::<super::ChatEvent>::new(|_| Ok(()));
    super::send_message_inner(
        &state,
        conversation.clone(),
        "Say hi".into(),
        Some(vec![]),
        Some(vec![]),
        None,
        None,
        channel,
    )
    .await
    .unwrap();
    server.await.unwrap();
    let rows = state.database().unwrap().messages(&conversation).unwrap();
    assert!(!rows
        .iter()
        .any(|row| row.content.contains("have not run checks")));
}

#[test]
fn budget_final_round_suppresses_actions_and_falls_back_without_an_extra_round() {
    let mut budgets = crate::continuation::Budgets {
        max_rounds: 2,
        ..Default::default()
    };
    budgets.note_round();
    budgets.note_round();
    let finalizing = budgets.exhausted();
    let payload = super::request_payload(
        &[],
        &[serde_json::json!({"type":"function"})],
        &crate::store::Preferences::default(),
        false,
        finalizing,
    );
    assert_eq!(payload["tool_choice"], "none");
    assert!(matches!(
        super::finalization_action(
            "",
            Some("Partial result. Unresolved: remaining steps."),
            budgets.exhausted(),
            false
        ),
        super::FinalizationAction::Fallback(_)
    ));
    let plain = super::request_payload(
        &[],
        &[],
        &crate::store::Preferences::default(),
        false,
        false,
    );
    assert!(plain.get("tools").is_none() && plain.get("tool_choice").is_none());
}
#[test]
fn contract_changes_refresh_frozen_tools_while_unchanged_contracts_are_stable() {
    let store = crate::store::Store::open_memory().unwrap();
    let conversation = store.create_conversation().unwrap();
    let mut tools = vec![crate::connectors::AgentTool::system_time()];
    let first = super::freeze_tool_catalog(
        &store,
        &conversation.id,
        true,
        "same-selection".into(),
        &mut tools,
    )
    .unwrap();
    let stable = super::freeze_tool_catalog(
        &store,
        &conversation.id,
        true,
        "same-selection".into(),
        &mut tools,
    )
    .unwrap();
    assert_eq!(first, stable);
    tools[0].tool.description = "Discovery text changed".into();
    let new_description = super::freeze_tool_catalog(
        &store,
        &conversation.id,
        true,
        "same-selection".into(),
        &mut tools,
    )
    .unwrap();
    assert_ne!(stable, new_description);
    tools[0].tool.input_schema = serde_json::json!({"type":"object","required":["timezone"],"properties":{"timezone":{"type":"string"}}});
    let changed = super::freeze_tool_catalog(
        &store,
        &conversation.id,
        true,
        "same-selection".into(),
        &mut tools,
    )
    .unwrap();
    assert_ne!(first, changed);
    assert_eq!(
        changed[0]["function"]["parameters"]["required"][0],
        "timezone"
    );
}

#[test]
fn unknown_and_missing_finish_reasons_cannot_authorize_tool_execution() {
    // A missing or unrecognised reason must never authorize a tool
    // execution.
    for reason in ["", "unexpected"] {
        assert!(super::check_finish_reason(reason).is_err());
    }
    // A refusal is a completed answer: the model declined, and its text
    // is the answer the user should see. Treating it as an unsupported
    // finish reason discarded the refusal entirely.
    assert!(super::check_finish_reason("refusal").is_ok());
    // A server-tool pause is a resumable stop, not a completed answer.
    assert!(super::check_finish_reason("pause_turn").is_err());
}
#[test]
fn connector_round_without_an_answer_requests_finalization() {
    // Earlier progress text is deliberately not an input: only this round counts.
    assert!(super::needs_final_answer(false, false, ""));
    assert!(super::needs_final_answer(false, false, " \n"));
    assert!(!super::needs_final_answer(false, true, ""));
    assert!(!super::needs_final_answer(
        false,
        false,
        "The result is 42."
    ));
    assert!(super::needs_final_answer(true, true, ""));
}

#[test]
fn text_tool_markup_is_not_a_final_answer() {
    assert_eq!(
        super::finalization_action("<tool_call>{}</tool_call>", None, false, false),
        super::FinalizationAction::Retry
    );
    // A call appended after commentary is still not an answer: retry once,
    // then fall back to the grounded research result.
    assert_eq!(
        super::finalization_action(
            "Let me search.\n<tool_call>{}</tool_call>",
            None,
            false,
            false
        ),
        super::FinalizationAction::Retry
    );
    assert_eq!(
        super::finalization_action(
            "Let me search.\n<tool_call>{}</tool_call>",
            Some("verified answer"),
            true,
            false
        ),
        super::FinalizationAction::Fallback("Research result:\n\nverified answer".into()),
    );
}

#[test]
fn thinking_only_exhaustion_gets_one_tool_free_answer_attempt() {
    let mut filter = super::ThinkFilter::new();
    let (answer, reasoning) =
        filter.feed("<think>The tool found the result, but the response budget ran out.");
    assert!(answer.is_empty());
    assert!(!reasoning.is_empty());
    assert!(super::needs_final_answer(false, false, &answer));
    assert_eq!(
        super::finalization_action(&answer, None, false, false),
        super::FinalizationAction::Retry
    );
    let prefs = crate::store::Preferences::default();
    let payload = super::request_payload(
        &[],
        &[serde_json::json!({"type":"function"})],
        &prefs,
        false,
        true,
    );
    // Tools stay rendered on finalizing rounds so the prompt prefix (and
    // llama.cpp cache) is identical to tool-call rounds.
    assert!(payload.get("tools").is_some());
    assert_eq!(payload["tool_choice"], "none");
    assert_eq!(
        super::finalization_action("", None, true, false),
        super::FinalizationAction::Error
    );
    assert_eq!(
        super::finalization_action("The result is 42.", None, true, false),
        super::FinalizationAction::Complete
    );
    assert!(
        super::check_finish_reason("length").is_err(),
        "incomplete tool calls must still fail"
    );
}
#[test]
fn research_progress_ignores_mcp_metadata_and_stays_stopped() {
    let mut progress = super::ResearchProgress::default();
    for i in 0..5 {
        let wrapped = serde_json::json!({"content":[{"type":"text","text":serde_json::json!({"request_id":i,"results":[{"url":"https://example.org","excerpts":["same passage"]}]}).to_string()}]});
        progress.observe("web_fetch", &wrapped);
    }
    assert!(progress.stopped());
    progress.observe("web_open", &serde_json::json!({"text":"late new evidence"}));
    assert!(progress.stopped());
    let payload = super::request_payload(
        &[],
        &[serde_json::json!({"type":"function"})],
        &crate::store::Preferences::default(),
        false,
        true,
    );
    assert!(payload.get("tools").is_some());
    assert_eq!(payload["tool_choice"], "none");
}

#[test]
fn new_research_evidence_is_progress_across_segments() {
    let mut progress = super::ResearchProgress::default();
    for i in 0..32 {
        let result = serde_json::json!({"results":[{"url":format!("https://site{i}.example.com/page"),"text":format!("result {i}")}]});
        progress.observe("web_search", &result);
        assert!(!progress.stopped());
    }
}

#[test]
fn research_progress_stops_reworded_searches_with_repeated_evidence() {
    let mut progress = super::ResearchProgress::default();
    for i in 0..5 {
        let result = serde_json::json!({"requestId":i,"query":format!("query {i}"),"results":[{"url":"https://example.org","text":"same evidence"}]});
        progress.observe("web_search", &result);
        assert_eq!(progress.stopped(), i >= 3);
    }
}

#[test]
fn research_progress_counts_new_passages_without_a_new_domain() {
    let mut progress = super::ResearchProgress::default();
    for i in 0..4 {
        let result = serde_json::json!({"results":[{"url":format!("https://arxiv.org/abs/{i}"),"text":format!("novel snippet {i}")}]});
        progress.observe("search", &result);
        assert!(
            !progress.stopped(),
            "a new passage is progress without a new domain"
        );
    }
    for _ in 0..3 {
        progress.observe("search", &serde_json::json!({"results":[{"url":"https://arxiv.org/abs/1","text":"novel snippet 1"}]}));
    }
    assert!(progress.stopped());
}

#[test]
fn research_progress_allows_new_reading_and_ignores_other_tools() {
    let mut progress = super::ResearchProgress::default();
    for _ in 0..10 {
        progress.observe("read_file", &serde_json::json!({}));
    }
    assert!(!progress.stopped());
    for i in 0..10 {
        progress.observe(
            "web_open",
            &serde_json::json!({"text":format!("new passage {i}")}),
        );
        assert!(!progress.stopped());
    }
    for _ in 0..4 {
        progress.observe(
            "web_fetch",
            &serde_json::json!({"isError":true,"message":"failed"}),
        );
    }
    assert!(progress.stopped());
}

#[test]
fn request_payload_keeps_cache_prompt_and_omits_local_slot() {
    let messages = vec![serde_json::json!({"role":"user","content":"Hello"})];
    let regular = crate::store::Preferences::default();
    let payload = super::request_payload(&messages, &[], &regular, false, false);
    assert!(payload.get("id_slot").is_none());
    assert_eq!(payload["cache_prompt"], true);
}
#[test]
fn token_exhaustion_is_not_treated_as_success_or_executable_tool_output() {
    assert!(super::check_finish_reason("length")
        .unwrap_err()
        .contains("unfinished tool calls were not executed"));
    assert!(super::check_finish_reason("stop").is_ok());
    assert!(super::check_finish_reason("tool_calls").is_ok());
    assert!(super::check_finish_reason("content_filter").is_err());
}

#[test]
fn web_research_answer_is_available_when_final_synthesis_is_empty() {
    let result = serde_json::json!({
        "answer": "The verified answer is 42. [S1](https://example.com)",
        "sources": {"S1": {"url": "https://example.com"}},
    });
    let fallback = super::research_answer_fallback("web_search", &result);
    assert_eq!(
        fallback.as_deref(),
        Some("The verified answer is 42. [S1](https://example.com)")
    );
    assert_eq!(
        super::finalization_action("", fallback.as_deref(), false, false),
        super::FinalizationAction::Retry,
    );
    assert_eq!(
        super::finalization_action("", fallback.as_deref(), true, false),
        super::FinalizationAction::Fallback(
            "Research result:\n\nThe verified answer is 42. [S1](https://example.com)".into()
        ),
    );
}

#[test]
fn empty_final_synthesis_without_research_fails_loudly() {
    assert_eq!(
        super::finalization_action("\n  ", None, true, false),
        super::FinalizationAction::Error,
    );
    assert_eq!(
        super::finalization_action("A visible answer", Some("research"), false, false),
        super::FinalizationAction::Complete,
    );
}

#[test]
fn stalled_turn_rejects_uncited_narration_as_an_answer() {
    // The failure mode: a stalled research loop emits "Let me synthesize…"
    // process talk that reads like an answer but cites nothing collected.
    let narration = "Let me synthesize what I've gathered so far. Based on my research, I need to identify a candidate.";
    assert_eq!(
        super::finalization_action(narration, Some("best collected answer"), false, true),
        super::FinalizationAction::Retry,
    );
    // The retry attempt is accepted even without citations — rejecting it
    // again would only regenerate the same text or force the fallback.
    assert_eq!(
        super::finalization_action(narration, Some("best collected answer"), true, true),
        super::FinalizationAction::Complete,
    );
    // A stalled answer that does cite a source still completes.
    assert_eq!(
        super::finalization_action(
            "Per https://a.example/report, X is Y.",
            Some("fallback"),
            true,
            true
        ),
        super::FinalizationAction::Complete,
    );
    // Non-stalled turns keep accepting citation-free answers.
    assert_eq!(
        super::finalization_action(narration, Some("fallback"), true, false),
        super::FinalizationAction::Complete,
    );
}

#[test]
fn repetition_cut_finds_only_verbatim_reemission() {
    let mut block = String::from("## Findings\n\n");
    for i in 0..8 {
        block.push_str(&format!(
            "A substantive sentence of results with distinct wording number {i} for this case. "
        ));
    }
    block.push('\n');
    let mut text = String::from("Intro. ");
    text.push_str(&block);
    text.push_str(&block);
    text.push_str(&block);
    // The cut drops the second emission and keeps the first copy intact.
    let cut = super::repetition_cut(&text).expect("verbatim re-emission");
    let kept = &text[..cut];
    assert_eq!(kept.matches("## Findings").count(), 1, "{kept}");
    assert!(kept.starts_with("Intro."), "{kept}");
    // Whitespace differences still count as the same emission.
    let mut noisy = String::from(&block[..]);
    noisy.push_str(&block.replace("\n\n", "\n"));
    noisy.push_str(&block);
    assert!(super::repetition_cut(&noisy).is_some());
    // Short text, small echoes, and non-repeating answers are left alone.
    assert!(super::repetition_cut("short").is_none());
    assert!(super::repetition_cut("echo echo echo echo echo echo").is_none());
    // A homogeneous tail is not a repetition of a different earlier block.
    let unique = format!("{}{}", "a".repeat(600), "b".repeat(600));
    assert!(super::repetition_cut(&unique).is_none());
    // A single copy of the block on its own does not self-trigger.
    assert!(super::repetition_cut(&block).is_none());
}

#[tokio::test]
async fn disabled_sources_notice_only_lists_offered_unselected_allowed_groups() {
    let directory = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(directory.path());
    crate::test_support::select_fixture_model(&state, directory.path());
    // STANDARD offers workspace+execution; selecting neither emits the notice.
    let off = crate::chat::assemble_turn(
        &state,
        "",
        "Task",
        vec![],
        Some(vec![]),
        Some(crate::presets::STANDARD),
        None,
    )
    .await
    .unwrap();
    let notice = off
        .injections
        .iter()
        .find(|(name, _)| name == "disabled_sources")
        .map(|(_, text)| text.clone());
    let notice = notice.expect("unselected offered sources must be named");
    assert!(
        notice.contains("Workspace files") && notice.contains("Execution"),
        "{notice}"
    );
    assert!(notice.contains("Tools panel"), "{notice}");
    // Selecting the offered sources removes the notice entirely.
    let on = crate::chat::assemble_turn(
        &state,
        "",
        "Task",
        vec![
            "__workspace".into(),
            "__execution".into(),
            "__browser".into(),
            "__computer".into(),
        ],
        Some(vec![]),
        Some(crate::presets::STANDARD),
        None,
    )
    .await
    .unwrap();
    assert!(!on
        .injections
        .iter()
        .any(|(name, _)| name == "disabled_sources"));
    // Chat offers workspace but not execution: only workspace is named.
    let chat = crate::chat::assemble_turn(
        &state,
        "",
        "Task",
        vec![],
        Some(vec![]),
        Some(crate::presets::CHAT),
        None,
    )
    .await
    .unwrap();
    let notice = chat
        .injections
        .iter()
        .find(|(name, _)| name == "disabled_sources")
        .map(|(_, text)| text.clone())
        .unwrap_or_default();
    assert!(
        notice.contains("Workspace files") && !notice.contains("Execution"),
        "{notice}"
    );
    // Capability-denied groups are not presented as a user toggle.
    state
        .database()
        .unwrap()
        .save_setting(
            crate::capabilities::DISABLED_KEY,
            &vec!["workspace_files", "local_execution"],
        )
        .unwrap();
    let denied = crate::chat::assemble_turn(
        &state,
        "",
        "Task",
        vec![],
        Some(vec![]),
        Some(crate::presets::STANDARD),
        None,
    )
    .await
    .unwrap();
    let notice = denied
        .injections
        .iter()
        .find(|(name, _)| name == "disabled_sources")
        .map(|(_, text)| text.clone())
        .unwrap_or_default();
    assert!(
        !notice.contains("Workspace files") && !notice.contains("Execution"),
        "{notice}"
    );
    state
        .database()
        .unwrap()
        .save_setting(crate::capabilities::DISABLED_KEY, &Vec::<String>::new())
        .unwrap();
}

#[test]
fn sources_footer_dedupes_and_caps_evidence_urls() {
    let evidence = vec![
        ("https://a.example/1".to_string(), "text a".to_string()),
        ("".to_string(), "no url".to_string()),
        ("https://a.example/1".to_string(), "dup".to_string()),
        ("https://b.example/2".to_string(), "text b".to_string()),
    ];
    let footer = super::sources_footer(&evidence).unwrap();
    assert!(footer.contains("https://a.example/1") && footer.contains("https://b.example/2"));
    assert_eq!(footer.matches("https://a.example/1").count(), 1);
    assert!(super::sources_footer(&[]).is_none());
    assert!(super::sources_footer(&[("".into(), "x".repeat(60))]).is_none());
}

#[test]
fn api_request_payload_omits_repeat_penalty_on_all_rounds() {
    let messages = vec![serde_json::json!({"role":"user","content":"Hello"})];
    let preferences = crate::store::Preferences::default();
    let tools = vec![serde_json::json!({"type":"function","function":{"name":"file_search"}})];
    let finalizing = super::request_payload(&messages, &tools, &preferences, false, true);
    assert!(finalizing.get("repeat_penalty").is_none());
    assert_eq!(finalizing["tool_choice"], "none");
    let normal = super::request_payload(&messages, &tools, &preferences, false, false);
    assert!(normal.get("repeat_penalty").is_none());
    assert!(normal.get("tool_choice").is_none());
}

#[test]
fn finalization_keeps_tools_and_sets_tool_choice_none() {
    let messages = vec![serde_json::json!({"role":"user","content":"Hello"})];
    let preferences = crate::store::Preferences::default();
    let tools = vec![serde_json::json!({"type":"function","function":{"name":"web_search"}})];
    let payload = super::request_payload(&messages, &tools, &preferences, false, true);
    assert!(payload.get("tools").is_some());
    assert_eq!(payload["tool_choice"], "none");
    assert!(payload.get("id_slot").is_none());
    assert!(payload.get("repeat_penalty").is_none());
    let normal = super::request_payload(&messages, &tools, &preferences, false, false);
    assert!(normal.get("tool_choice").is_none());
    assert!(normal.get("chat_template_kwargs").is_none());
    let denied = super::request_payload(&messages, &tools, &preferences, true, true);
    assert_eq!(denied["tool_choice"], "none");
}

#[test]
fn openui_samples_are_not_agent_control_flow() {
    for fence in ["```openui", "```openui-lang", "~~~openui"] {
        let source = format!("{fence}\nroot = Response([CodeBlock(\"<tool_call>{{}}</tool_call> <function=shell>{{}}</function>\")])\n");
        assert!(!super::is_text_tool_call(&source));
        assert!(matches!(
            super::decide_text_tool_call(&source, 0),
            super::TextCallDecision::NotACall
        ));
        assert_eq!(super::strip_call_markup(&source), source.trim());
    }
}

#[test]
fn suppressed_call_markup_never_reaches_the_answer() {
    assert_eq!(
            super::strip_call_markup("Notes.\n<tool_call><function=search><parameter=query>[\"x\"]</parameter></function></tool_call>"),
            "Notes."
        );
    // Unterminated markup (finish_reason=length mid-call) truncates too.
    assert_eq!(
        super::strip_call_markup("prose\n<tool_call>{\"name\":"),
        "prose"
    );
    assert_eq!(
        super::strip_call_markup("prose\n<function=search>{\"q\":"),
        "prose"
    );
    assert_eq!(super::strip_call_markup("clean answer"), "clean answer");
}

#[test]
fn text_form_tool_markup_is_not_treated_as_an_answer() {
    assert!(super::is_text_tool_call("<function=web_search>"));
    assert!(super::is_text_tool_call("  <tool_call>{}"));
    // Standalone template controls may follow commentary on a prior line.
    assert!(super::is_text_tool_call(
        "Let me search first.\n<tool_call>{}</tool_call>"
    ));
    assert!(super::is_text_tool_call("Checking:\n<tool_call>{\"name\":"));
    assert!(super::is_text_tool_call(
        "prose\n<function=search>{}</function>"
    ));
    // A stray `<function=` mention without a closing tag stays prose.
    assert!(!super::is_text_tool_call(
        "Here is an example: <function=search>."
    ));
}

#[test]
fn missing_workspace_skips_workspace_tools_without_failing_the_turn() {
    let mut tools = Vec::new();
    let notice =
        super::append_workspace_tools(&mut tools, "", false, std::path::Path::new("unused"));

    assert!(tools.is_empty());
    assert_eq!(
            notice.as_deref(),
            Some("Workspace Files was skipped because this conversation has no workspace. Select a project or choose a folder in Tools to use workspace files."),
        );
}

#[test]
fn think_filter_parses_normal_text() {
    let mut filter = super::ThinkFilter::new();
    let (ans, th) = filter.feed("Hello world");
    assert_eq!(ans, "Hello world");
    assert_eq!(th, "");
    let (ans, th) = filter.flush();
    assert_eq!(ans, "");
    assert_eq!(th, "");
}

#[test]
fn think_filter_parses_single_chunk_think() {
    let mut filter = super::ThinkFilter::new();
    let (ans, th) = filter.feed("<think>Let me think</think>Here is the answer");
    assert_eq!(th, "Let me think");
    assert_eq!(ans, "Here is the answer");
}

#[test]
fn think_filter_parses_split_chunks() {
    let mut filter = super::ThinkFilter::new();
    let (a1, t1) = filter.feed("<th");
    assert_eq!(a1, "");
    assert_eq!(t1, "");

    let (a2, t2) = filter.feed("ink>Reasoning");
    assert_eq!(a2, "");
    assert_eq!(t2, "Reasoning");

    let (a3, t3) = filter.feed(" more</th");
    assert_eq!(a3, "");
    assert_eq!(t3, " more");

    let (a4, t4) = filter.feed("ink>Answer");
    assert_eq!(a4, "Answer");
    assert_eq!(t4, "");
}

#[test]
fn think_filter_handles_false_alarm_tags() {
    let mut filter = super::ThinkFilter::new();
    let (ans, th) = filter.feed("<this is not a tag> and some text");
    assert_eq!(ans, "<this is not a tag> and some text");
    assert_eq!(th, "");
}

#[test]
fn think_filter_handles_false_alarm_prefix_and_flush() {
    let mut filter = super::ThinkFilter::new();
    let (a1, t1) = filter.feed("<thin");
    assert_eq!(a1, "");
    assert_eq!(t1, "");

    let (a2, t2) = filter.feed("g of beauty");
    assert_eq!(a2, "<thing of beauty");
    assert_eq!(t2, "");

    let (a3, t3) = filter.feed("<think>in progress");
    assert_eq!(a3, "<think>in progress");
    assert_eq!(t3, "");

    let (flush_a, flush_t) = filter.flush();
    assert_eq!(flush_a, "");
    assert_eq!(flush_t, "");
}

#[test]
fn think_filter_preserves_literal_tags_after_the_answer_begins() {
    let text = "Example:\n```xml\n<think>literal</think>\n```";
    let mut filter = super::ThinkFilter::new();
    let mut answer = String::new();
    for ch in text.chars() {
        let (visible, reasoning) = filter.feed(&ch.to_string());
        assert!(reasoning.is_empty());
        answer.push_str(&visible);
    }
    answer.push_str(&filter.flush().0);
    assert_eq!(answer, text);
}

#[test]
fn tool_stream_event_serialization_matches_frontend_contract() {
    let started = super::ToolStreamEvent::Started {
        tool_call_id: "call-1".into(),
        tool_name: "execute_command".into(),
        command: Some("npm test".into()),
        language: None,
        cwd: Some("c:/workspace".into()),
        arguments: serde_json::json!({}),
    };
    let started_val = serde_json::to_value(&started).unwrap();
    assert_eq!(started_val["type"], "started");
    assert_eq!(started_val["toolCallId"], "call-1");
    assert_eq!(started_val["toolName"], "execute_command");
    assert_eq!(started_val["command"], "npm test");
    assert_eq!(started_val["cwd"], "c:/workspace");

    let chunk = super::ToolStreamEvent::OutputChunk {
        tool_call_id: "call-1".into(),
        stream: "stdout".into(),
        chunk: "PASS 1 test\n".into(),
    };
    let chunk_val = serde_json::to_value(&chunk).unwrap();
    assert_eq!(chunk_val["type"], "outputChunk");
    assert_eq!(chunk_val["toolCallId"], "call-1");
    assert_eq!(chunk_val["stream"], "stdout");
    assert_eq!(chunk_val["chunk"], "PASS 1 test\n");

    let finished = super::ToolStreamEvent::Finished {
        tool_call_id: "call-1".into(),
        exit_code: Some(0),
        duration_ms: 1250,
        error: None,
    };
    let finished_val = serde_json::to_value(&finished).unwrap();
    assert_eq!(finished_val["type"], "finished");
    assert_eq!(finished_val["toolCallId"], "call-1");
    assert_eq!(finished_val["exitCode"], 0);
    assert_eq!(finished_val["durationMs"], 1250);
    assert!(finished_val["error"].is_null());
}

#[test]
fn finalizing_payload_preserves_the_tool_catalog_and_disables_calls() {
    let messages = vec![serde_json::json!({"role":"user","content":"Build a thing"})];
    let preferences = crate::store::Preferences::default();
    let tools = vec![serde_json::json!({"type":"function","function":{"name":"web_search"}})];
    let finalizing = super::request_payload(&messages, &tools, &preferences, false, true);
    assert_eq!(finalizing["tool_choice"], "none");
    let implementing = super::request_payload(&messages, &tools, &preferences, false, false);
    assert_eq!(finalizing["tools"], implementing["tools"]);
    assert!(implementing.get("tool_choice").is_none());
    let plain = super::request_payload(&messages, &[], &preferences, false, false);
    assert!(plain.get("id_slot").is_none());
    assert_eq!(plain["cache_prompt"], true);
}

#[test]
fn plan_mode_does_not_lock_tools_after_the_first_web_search() {
    let result = serde_json::json!({
        "answer": "Partial hit. [S1](https://example.com)",
        "sources": {"S1": {"url": "https://example.com"}},
    });
    assert!(super::arm_research_finalization(true, "web_search", &result).is_none());
    assert!(super::arm_research_finalization(false, "web_search", &result).is_none());
    assert!(!crate::continuation::search_disables_tools(true, false));
    assert!(!crate::continuation::search_disables_tools(true, true));
    assert!(matches!(
        crate::continuation::continuation_after_tool(false, "web_search", &result, 0, false),
        crate::continuation::Continuation::Proceed { .. }
    ));
}

#[test]
fn refresh_plan_focus_keeps_the_model_on_the_current_task() {
    let mut messages = vec![
        serde_json::json!({"role":"user","content":"Investigate"}),
        serde_json::json!({"role":"assistant","content":"1. Search\n2. Open"}),
        serde_json::json!({"role":"user","content":"Quote this text: The plan above is ready."}),
    ];
    let todos = vec![
        crate::plans::Todo {
            text: "Search".into(),
            status: crate::plans::COMPLETED.into(),
            updated_at: 0,
        },
        crate::plans::Todo {
            text: "Open the source".into(),
            status: crate::plans::IN_PROGRESS.into(),
            updated_at: 0,
        },
    ];
    super::refresh_plan_focus(&mut messages, &todos);
    assert_eq!(
        messages[2]["content"],
        "Quote this text: The plan above is ready."
    );
    let focus = messages[3]["content"].as_str().unwrap();
    assert!(focus.contains("The plan above is ready"));
    assert!(focus.contains("one task at a time"));
    assert!(focus.contains("1/2 complete"));
    assert!(focus.contains("Open the source"));
    assert!(focus.contains("index 1"));
    super::refresh_plan_focus(&mut messages, &todos);
    assert_eq!(messages.len(), 4);
}

#[tokio::test]
async fn detached_turn_and_preflight_omit_global_and_project_instructions() {
    let root = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(root.path());
    crate::test_support::select_fixture_model(&state, root.path());
    let (id, folder) = {
        let store = state.database().unwrap();
        let id = store.create_conversation().unwrap().id;
        let mut second = String::new();
        for name in ["first", "second"] {
            let folder = root.path().join(name);
            std::fs::create_dir(&folder).unwrap();
            std::fs::write(folder.join("AGENTS.md"), format!("INSTRUCTIONS-{name}")).unwrap();
            second = folder.to_string_lossy().into_owned();
            crate::workspace_ui::select_task_workspace(&store, &second, Some(&id)).unwrap();
        }
        (id, second)
    };
    let attached = assemble_turn(&state, &id, "Inspect the folder", vec![], None, None, None)
        .await
        .unwrap();
    assert_eq!(attached.workspace_path, folder);
    assert!(attached
        .project_instructions
        .contains("INSTRUCTIONS-second"));
    {
        let store = state.database().unwrap();
        let mut index = crate::workspace_ui::index(&store).unwrap();
        index.tasks.insert(
            id.clone(),
            crate::workspace_ui::TaskMeta {
                detached: true,
                ..Default::default()
            },
        );
        store.save_setting("workspace_index_v1", &index).unwrap();
        assert_eq!(store.workspace_path().unwrap(), folder);
        crate::workspace_ui::repair_index(&store).unwrap();
    }
    for draft in [true, false] {
        let turn = assemble_turn_for_task(
            &state,
            if draft { "" } else { &id },
            "Inspect the folder",
            vec!["__workspace".into()],
            None,
            TurnOptions {
                draft_workspace: draft.then(String::new),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(turn.workspace_path.is_empty());
        assert!(turn.project_instructions.is_empty());
        assert!(!frozen_system_for(&turn).contains("INSTRUCTIONS-"));
        assert!(!turn.tools.iter().any(|tool| tool.tool.name == "read_file"));
    }
    // Switching back to the first project and binding an isolated worktree must
    // both resolve accurately across repair_index without falling back to global.
    let wt_dir = root.path().join("isolated-wt");
    std::fs::create_dir(&wt_dir).unwrap();
    std::fs::write(wt_dir.join("AGENTS.md"), "INSTRUCTIONS-worktree").unwrap();
    let wt_path = wt_dir.to_string_lossy().into_owned();
    {
        let store = state.database().unwrap();
        let mut index = crate::workspace_ui::index(&store).unwrap();
        index.tasks.insert(
            id.clone(),
            crate::workspace_ui::TaskMeta {
                workspace_path: Some(wt_path.clone()),
                ..Default::default()
            },
        );
        store.save_setting("workspace_index_v1", &index).unwrap();
        crate::workspace_ui::repair_index(&store).unwrap();
    }
    let wt_turn = assemble_turn(
        &state,
        &id,
        "Inspect worktree",
        vec!["__workspace".into()],
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(wt_turn.workspace_path, wt_path);
    assert!(wt_turn
        .project_instructions
        .contains("INSTRUCTIONS-worktree"));
    assert!(wt_turn
        .tools
        .iter()
        .any(|tool| tool.tool.name == "read_file"));
}

#[tokio::test]
async fn optional_context_is_counted_on_wire_only_and_rechecked() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_str().unwrap();
    let state = crate::test_support::app_state(dir.path());
    crate::test_support::select_fixture_model(&state, dir.path());
    let (id, fact) = {
        let store = state.database().unwrap();
        let id = store.create_conversation().unwrap().id;
        let fact = store
            .teach_fact(root, "Budget from FACT_CANARY", "ui")
            .unwrap();
        crate::retrieval::sharing::save(
            &store,
            root,
            "fixture-loopback",
            crate::retrieval::sharing::Shares {
                facts: true,
                ..Default::default()
            },
        )
        .unwrap();
        (id, fact)
    };
    let plan = assemble_turn(&state, &id, "Budget?", vec![], None, None, None)
        .await
        .unwrap();
    let mut messages = build_turn_messages(&plan);
    let wire = request_payload(
        &messages,
        &plan.tool_definitions,
        &plan.preferences,
        false,
        false,
    );
    assert!(wire.to_string().contains("FACT_CANARY"));
    assert!(!wire.to_string().contains("_lmcode_turn_recall"));
    assert!(!messages.last().unwrap()["content"]
        .to_string()
        .contains("FACT_CANARY"));
    assert!(crate::retrieval::recall::current(
        &state,
        root,
        Some("fixture-loopback"),
        true,
        &plan.recalled
    ));
    state
        .database()
        .unwrap()
        .retire_fact(&fact.id, true)
        .unwrap();
    assert!(!crate::retrieval::recall::current(
        &state,
        root,
        Some("fixture-loopback"),
        true,
        &plan.recalled
    ));
    crate::retrieval::recall::forget_turn(&mut messages);
    assert!(!messages
        .iter()
        .any(|m| m.to_string().contains("FACT_CANARY")));
}
#[test]
fn read_reuse_requires_visible_matching_lines_and_repository() {
    let body = format!("2: {}", "x".repeat(400));
    let read = |id: &str, root: &str, hash: &str, lines: &str| {
        let data = json!({"path":"a.rs","sha256":hash.repeat(64),"content":lines});
        let result = crate::tool_envelope::normalize(data, crate::tool_envelope::Family::Workspace);
        json!({"role":"tool","tool_call_id":id,"content":result.to_string(),"_lmcode_read_root":root})
    };
    let rows = vec![
        read("one", "a", "2", &format!("1: intro\n{body}\n3: end")),
        read("two", "a", "2", &body),
        read("three", "b", "2", &body),
        read("four", "a", "3", &body),
    ];
    let wire = |data: &[Value]| request_payload(data, &[], &Default::default(), false, false);
    let first = wire(&rows);
    assert!(first["messages"][1]["content"]
        .as_str()
        .unwrap()
        .contains("tool call one"));
    assert!(!first.to_string().contains("_lmcode_read_root"));
    for row in &first["messages"].as_array().unwrap()[2..] {
        assert!(row["content"].as_str().unwrap().contains(&body));
    }
    assert!(wire(&rows[1..])["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains(&body));
}
