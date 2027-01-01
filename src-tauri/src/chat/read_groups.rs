//! Bounded concurrent dispatch of independent, automatically allowed reads.
use super::*;

/// At most four consecutive auto-allowed trusted reads may overlap. Any other
/// call — mutation, approval-required, stateful, dependent — is an ordered
/// barrier and stays on the sequential path.
pub(super) const MAX_READ_GROUP: usize = 4;

/// A read group's dispatched outcome, shaped exactly like the sequential
/// `outcome` so the shared tail (normalize, evidence, continuation, bounding,
/// persistence) processes prefetched results identically.
pub(super) struct Prefetched {
    pub(super) outcome: Option<Result<Result<Value, String>, tokio::time::error::Elapsed>>,
    pub(super) dispatched: bool,
    pub(super) prepared_arguments: Option<Value>,
    pub(super) events: Vec<crate::harness::PendingEvent>,
    pub(super) catalog: bool,
    // Native protocol context is durably anchored before group dispatch. The
    // sequential tail (or interrupt settlement) consumes this same audit row.
    pub(super) audit_row: Option<crate::store::Message>,
}

/// Eligibility for a concurrent read group, without side effects. Mirrors the
/// sequential gates exactly: the same frozen alias lookup, capability kill
/// recheck, uncertain-outcome blocklist, argument validation, approval check
/// and access-mode auto-approval. `concurrent_read` (AgentTool) centralizes
/// the "known independent read" classification; a user pause or an earlier
/// denial in this turn is a barrier.
pub(super) fn concurrent_read_ok(
    call: &crate::tool_calls::ToolCall,
    plan: &TurnPlan,
    state: &AppState,
    blocked: &std::collections::HashSet<String>,
    tool_use_denied: bool,
) -> bool {
    if tool_use_denied || !crate::tool_discovery::visible(&plan.tool_definitions, &call.name) {
        return false;
    }
    if state
        .with_run_control(|control| crate::agent_run::pause_blocks_new_tool(control.pause))
        .unwrap_or(true)
    {
        return false;
    }
    let Some(tool) = plan.tools.iter().find(|tool| tool.alias == call.name) else {
        return false;
    };
    if !tool.concurrent_read() {
        return false;
    }
    if crate::capabilities::tool_capability(tool)
        .and_then(|capability| {
            crate::capabilities::ToolPolicy::guard(state.database()).denial(capability)
        })
        .is_some()
    {
        return false;
    }
    let Ok(arguments) = tool.prepare_arguments(call.arguments.clone()) else {
        return false;
    };
    if blocked.contains(&crate::continuation::tool_signature(tool, &arguments)) {
        return false;
    }
    if tool.requires_approval(&arguments) {
        return false;
    }
    if plan
        .access_mode
        .automatic_reason(tool.trusted_read())
        .is_none()
    {
        return false;
    }
    let Ok(store) = state.database() else {
        return false;
    };
    let Ok(rules) = crate::permission_rules::load_checked(&store) else {
        return false;
    };
    matches!(
        crate::permission_rules::decide_for_agent_tool(&rules, plan.access_mode, tool, &arguments),
        crate::permission_rules::Decision::Allow(_)
    )
}

/// End index of the read group starting at `start`: consecutive members that
/// all pass [`concurrent_read_ok`], capped at [`MAX_READ_GROUP`] total. The
/// first ineligible call is a barrier — groups never span it. `recent` is the
/// turn's call history: eligibility simulates the sequential `check_repetition`
/// gate so a call that would be suppressed never physically dispatches.
pub(super) fn read_group_end(
    calls: &[crate::tool_calls::ToolCall],
    start: usize,
    plan: &TurnPlan,
    state: &AppState,
    blocked: &std::collections::HashSet<String>,
    tool_use_denied: bool,
    recent: &[(String, String)],
) -> usize {
    // The start call was already repetition-checked by the caller; it counts
    // toward the history every later member is checked against.
    let mut simulated: Vec<(String, String)> = recent.to_vec();
    simulated.push((
        calls[start].name.clone(),
        calls[start].arguments.to_string(),
    ));
    let mut end = start + 1;
    let window = &calls[start + 1..calls.len().min(start + MAX_READ_GROUP)];
    for (offset, call) in window.iter().enumerate() {
        if crate::sandbox::check_repetition(&simulated, &call.name, &call.arguments.to_string())
            .is_some()
            || !concurrent_read_ok(call, plan, state, blocked, tool_use_denied)
        {
            break;
        }
        simulated.push((call.name.clone(), call.arguments.to_string()));
        end = start + 1 + offset + 1;
    }
    end
}

pub(super) fn progress_emit(
    channel: &Channel<ChatEvent>,
    run_id: &str,
    step_id: &str,
    message_id: &str,
) -> std::sync::Arc<dyn Fn(String, Option<Value>) + Send + Sync> {
    let channel = channel.clone();
    let run_id = run_id.to_string();
    let step_id = step_id.to_string();
    let message_id = message_id.to_string();
    std::sync::Arc::new(move |activity, approval| {
        // Channel-only progress (seq 0); durability comes from audit rows.
        let _ = channel.send(ChatEvent::progress(
            &run_id,
            &step_id,
            &message_id,
            &activity,
            approval,
        ));
    })
}

#[allow(clippy::too_many_arguments)]
pub(super) fn tool_chunk_callback(
    channel: &Channel<ChatEvent>,
    run_id: &str,
    step_id: &str,
    message_id: &str,
    call_id: &str,
    tool_name: &str,
    state_name: &str,
    round: usize,
    started: Instant,
) -> crate::execution::ChunkCallback {
    let channel = channel.clone();
    let run_id = run_id.to_string();
    let step_id = step_id.to_string();
    let message_id = message_id.to_string();
    let call_id = call_id.to_string();
    let state_name = state_name.to_string();
    let activity = format!("Executing {tool_name}");
    std::sync::Arc::new(move |stream_name, chunk_text| {
        let _ = channel.send(ChatEvent {
            run_id: Some(run_id.clone()),
            step_id: Some(step_id.clone()),
            seq: Some(0),
            state: Some(state_name.clone()),
            activity: Some(activity.clone()),
            context: None,
            pending_turn_id: None,
            notice: None,
            message_id: message_id.clone(),
            content: String::new(),
            reasoning: String::new(),
            replace_draft: None,
            approval: None,
            elapsed_secs: Some(started.elapsed().as_secs_f64()),
            round_index: Some(round),
            presentation: None,
            item: None,
            tool_stream: Some(ToolStreamEvent::OutputChunk {
                tool_call_id: call_id.clone(),
                stream: stream_name.to_string(),
                chunk: chunk_text.to_string(),
            }),
        });
    })
}

/// Dispatch a bounded group of auto-allowed trusted reads concurrently.
/// Every member runs the same backend path as sequential dispatch (catalog /
/// nested harness / direct connector call) under its own timeout and the same
/// generation-scoped cancellation. Audit rows, events and ledger ops are
/// written by the sequential tail in call order — no approval dialog can ever
/// appear here because eligibility already required auto-approval.
#[allow(clippy::too_many_arguments)]
pub(super) async fn prefetch_read_group(
    state: &AppState,
    plan: &TurnPlan,
    snapshot: &crate::subagents::BackendSnapshot,
    conversation_id: &str,
    run: &crate::agent_run::RunRecord,
    step_id: &str,
    assistant_id: &str,
    round: usize,
    channel: &Channel<ChatEvent>,
    cancellation: &tokio::sync::watch::Receiver<bool>,
    ledger: &mut Option<crate::research_tasks::ResearchTask>,
    group: &[crate::tool_calls::ToolCall],
    prefetched: &mut std::collections::HashMap<String, Prefetched>,
) {
    let catalog_db = state.db_path.clone();
    let workspace_path = snapshot.workspace_path.clone();
    let config = state
        .database()
        .and_then(|store| store.execution_config())
        .ok();
    let timeout_secs = |tool: &crate::connectors::AgentTool| {
        state
            .database()
            .map(|store| crate::sandbox::effective_timeout_secs(&store, tool.timeout().as_secs()))
            .unwrap_or(tool.timeout().as_secs())
    };
    let futures: Vec<_> = group
        .iter()
        .map(|call| {
            let tool = plan.tools.iter().find(|tool| tool.alias == call.name);
            let catalog = tool.is_some_and(|tool| tool.is_harness())
                && matches!(call.name.as_str(), "run_code" | "file_write" | "file_read");
            // Mirror the sequential path: catalog ops open as Running rows on
            // the shared ledger before dispatch and settle in result order.
            if catalog {
                if let Some(task) = ledger.as_mut() {
                    if let Ok(store) = state.database() {
                        begin_catalog_op(&store, task, &call.id, &call.name);
                    }
                }
            }
            let tool = tool.expect("grouped calls passed concurrent_read_ok");
            let arguments = tool.prepare_arguments(call.arguments.clone());
            let prepared_arguments = arguments.as_ref().ok().cloned();
            let timeout = timeout_secs(tool);
            let mut cancellation = cancellation.clone();
            let catalog_db = catalog_db.clone();
            let workspace_path = workspace_path.clone();
            let config = config.clone();
            let call = call.clone();
            async move {
                let mut events: Vec<crate::harness::PendingEvent> = Vec::new();
                // `changed()` only fires on a NEW send — a cancel the loop
                // already observed still blocks this member's dispatch.
                if *cancellation.borrow() {
                    return Prefetched { outcome: None, dispatched: false, prepared_arguments, events, catalog, audit_row: None };
                }
                let mut dispatched = false;
                let outcome = tokio::select! {
                    _ = cancellation.changed() => None,
                    result = tokio::time::timeout(std::time::Duration::from_secs(timeout), async {
                        let arguments = arguments?;
                        if let Err(error)=crate::continuation::admit_tool(state,&run.id,&call.name,&call.arguments){return Ok(crate::tool_envelope::failure_notice("tool-budget-blocked",&error,false,crate::tool_envelope::SIDE_NONE,&json!({"budget":true})));}
                        let verdict = crate::hooks::pre_use(state,conversation_id,&workspace_path,&call.name,&call.arguments).await;
                        for notice in verdict.notices { let _ = channel.send(ChatEvent::progress(&run.id, step_id, assistant_id, &notice, None)); }
                        if let Some(blocked)=verdict.blocked{return Ok(crate::tool_envelope::failure_notice("hook-blocked",&blocked,false,crate::tool_envelope::SIDE_NONE,&json!({"hookBlocked":true})));}
                        // Rules, pause or capability settings can change while
                        // a pre-hook runs. Recheck immediately before dispatch;
                        // an Ask now requires a fresh user-authorized attempt.
                        if !concurrent_read_ok(&call, plan, state, &std::collections::HashSet::new(), false) {
                            return Ok(crate::tool_envelope::failure_notice("authorization-changed", "The grouped read was not dispatched because its permissions or availability changed. Retry to apply the current settings.", true, crate::tool_envelope::SIDE_NONE, &json!({})));
                        }
                        dispatched = true;
                        if tool.is_harness() {
                            if catalog {
                                let Some(config) = config.clone() else {
                                    return Err("Execution configuration is unavailable.".into());
                                };
                                catalog_dispatch(&catalog_db, &workspace_path, config, &call.name, arguments.clone())
                                    .await
                                    .map_err(|error| error.to_string())
                            } else {
                                let emit = progress_emit(channel, &run.id, step_id, assistant_id);
                                let ctx = crate::harness::HarnessCtx {
                                    state,
                                    snapshot: snapshot.clone(),
                                    conversation_id: conversation_id.to_string(),
                                    run_id: run.id.clone(),
                                    step_id: step_id.to_string(),
                                    access_mode: plan.access_mode,
                                    depth: state.database().and_then(|store| crate::delegation::depth(&store, conversation_id)).unwrap_or(0),
                                    preset_id: plan.preset.id.clone(),
                                    inherit_tools: &plan.tools,
                                    emit,
                                };
                                match crate::harness::execute(&ctx, &call.name, arguments.clone()).await {
                                    Ok(outcome) => {
                                        events.extend(outcome.events);
                                        Ok(outcome.value)
                                    }
                                    Err(error) => Err(error),
                                }
                            }
                        } else {
                            let started = Instant::now();
                            let chunk = tool_chunk_callback(
                                channel, &run.id, step_id, assistant_id, &call.id, &tool.tool.name,
                                run.status.as_str(), round, started,
                            );
                            let mcp_ui = tool.is_mcp().then(|| {
                                crate::mcp_input::CallUi::new(
                                    state.mcp_inputs.clone(),
                                    progress_emit(channel, &run.id, step_id, assistant_id),
                                )
                            });
                            tool.call_with_input(arguments.clone(), Some(chunk), mcp_ui).await
                        }
                    }) => Some(result),
                };
                Prefetched { outcome, dispatched, prepared_arguments, events, catalog, audit_row: None }
            }
        })
        .collect();
    let outcomes = futures_util::future::join_all(futures).await;
    for (call, outcome) in group.iter().zip(outcomes) {
        prefetched.insert(call.id.clone(), outcome);
    }
}

/// Settle every dispatched-but-unconsumed group member when the loop exits
/// early (cancellation, pause, mid-flight interrupt). Each member physically
/// dispatched — its outcome is real and must reach the durable audit row, the
/// tool message history, the catalog ledger and the run events in the original
/// call order, exactly like the sequential consumption tail. Members the
/// member-future cancelled before producing a result are recorded as typed
/// cancellations; nothing is replayed.
#[allow(clippy::too_many_arguments)]
pub(super) fn settle_unconsumed_reads(
    state: &AppState,
    plan: &TurnPlan,
    conversation_id: &str,
    run: &crate::agent_run::RunRecord,
    step_id: &str,
    ledger: &mut Option<crate::research_tasks::ResearchTask>,
    calls: &[crate::tool_calls::ToolCall],
    prefetched: &mut std::collections::HashMap<String, Prefetched>,
    messages: &mut Vec<Value>,
    seq: &mut u32,
) {
    for call in calls {
        let Some(pre) = prefetched.remove(&call.id) else {
            continue;
        };
        let Some(tool) = plan.tools.iter().find(|tool| tool.alias == call.name) else {
            continue;
        };
        // Grouped catalog operations are read-only and have no uncertain write effects.
        if pre.catalog {
            if let Some(task) = ledger.as_mut() {
                if let Ok(store) = state.database() {
                    if let Ok(Some(fresh)) = store.research_task(&task.id) {
                        *task = fresh;
                    }
                    match &pre.outcome {
                        Some(Ok(Ok(value))) => settle_catalog_op(&store, task, &call.id, value),
                        outcome => settle_interrupted_catalog_read(&store, task, &call.id, outcome),
                    }
                }
            }
        }
        for event in pre.events {
            *seq += 1;
            if let Ok(store) = state.database() {
                let _ = store.append_run_event(&crate::agent_run::RunEvent {
                    run_id: run.id.clone(),
                    seq: *seq as u64,
                    step_id: step_id.to_string(),
                    tool_call_id: Some(call.id.clone()),
                    event_type: event.event_type,
                    payload: event.payload,
                    created_at: crate::store::now(),
                });
            }
        }
        let result = match pre.outcome {
            Some(Ok(Ok(value))) => crate::tool_envelope::normalize(value, tool.envelope_family()),
            Some(Ok(Err(call_error))) => crate::tool_envelope::normalize_error(&call_error, crate::tool_envelope::Cause::default(), tool.envelope_family()),
            Some(Err(_)) => crate::tool_envelope::normalize_error("Tool request timed out. Its remote outcome may be unknown; do not automatically retry.", crate::tool_envelope::Cause { timeout: true, ..Default::default() }, tool.envelope_family()),
            None => crate::tool_envelope::normalize_error("The read group was interrupted before this call produced a result.", crate::tool_envelope::Cause { cancelled: true, ..Default::default() }, tool.envelope_family()),
        };
        let (bounded, _) = crate::artifacts::capture_tool_result(
            result,
            &tool.tool.name,
            conversation_id,
            Some(&run.id),
            crate::artifacts::DEFAULT_MAX_RESULT_CHARS,
            |artifact| state.database()?.save_artifact(artifact),
        );
        let audit = json!({"connector":tool.connector,"localServerName":tool.local_server_name(),"name":tool.tool.name,"arguments":call.arguments,"decision":"allowed","accessMode":plan.access_mode,"authorization":"auto-approved read group (settled at turn interrupt)","callId":call.id,"runId":run.id,"stepId":step_id});
        if let Ok(store) = state.database() {
            let content = json!({"request":audit,"result":bounded}).to_string();
            let message_id = if let Some(row) = &pre.audit_row {
                store
                    .update_message(&row.id, &content, "", "complete")
                    .ok()
                    .map(|_| row.id.clone())
            } else {
                store
                    .append_message(conversation_id, "tool", &content, "complete")
                    .ok()
                    .map(|row| row.id)
            };
            emit_session_event(
                &store,
                conversation_id,
                Some(&run.id),
                Some(step_id),
                Some(&call.id),
                "tool_result",
                json!({"messageId":message_id,"result":bounded}),
                false,
            );
        }
        messages.push(json!({"role":"tool","tool_call_id":call.id,"content":bounded.to_string()}));
    }
}
