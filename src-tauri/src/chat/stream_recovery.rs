//! Retrying provider failures and staying inside the context window.
use super::*;

/// True when a provider error indicates the request exceeded the model's
/// context window so emergency compaction can recover instead of aborting.
pub(super) fn is_context_overflow_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    [
        "context_length_exceeded",
        "maximum context length",
        "context length exceeded",
        "context window exceeded",
        "context limit exceeded",
        "prompt is too long",
        "input is too long",
        "too many tokens",
        "exceeds the context",
        "exceeds context limit",
        "exceeds the maximum number of tokens",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

pub(super) fn has_tool_progress(delta: &serde_json::Value) -> bool {
    delta["tool_calls"].as_array().is_some_and(|calls| {
        calls.iter().any(|call| {
            ["arguments", "name"].iter().any(|key| {
                call["function"][*key].as_str().is_some_and(|s| !s.is_empty())
            })
        })
    })
}

#[test]
fn streamed_arguments_count_as_progress_but_empty_deltas_do_not() {
    use serde_json::json;
    for fragment in ["", "abc"] {
        let delta = json!({"tool_calls":[{"index":0,"function":{"arguments":fragment}}]});
        assert_eq!(has_tool_progress(&delta), !fragment.is_empty());
    }
    assert!(!has_tool_progress(&json!({"role":"assistant"})));
}

/// True when a pre-stream provider or transport failure is likely transient
/// (rate limits, 5xx overload, brief network drops) and safe to retry before
/// any tool executes. Permanent auth/quota/validation errors always return false.
pub(super) fn is_transient_stream_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    if [
        "insufficient_quota",
        "invalid_api_key",
        "authentication_error",
        "permission_error",
        "invalid_request_error",
        "model_not_found",
        "unsupported_parameter",
        "unauthorized",
        "re-authenticate",
        "http 400",
        "http 401",
        "http 403",
        "http 404",
        "http 422",
        "status 400",
        "status 401",
        "status 403",
        "status 404",
        "status 422",
        "chat template",
        "roles must alternate",
        "system message must be at the beginning",
        "offline mode",
        "remote inference was not called",
        "account switch",
    ]
    .iter()
    .any(|permanent| lower.contains(permanent))
    {
        return false;
    }
    [
        "429",
        "500",
        "502",
        "503",
        "504",
        "529",
        "rate limit",
        "rate_limit",
        "overloaded",
        "temporarily unavailable",
        "service unavailable",
        "bad gateway",
        "gateway timeout",
        "connection reset",
        "connection closed",
        "broken pipe",
        "timed out",
        "timeout",
        "error sending request",
        "could not connect",
        "could not reach provider",
        "dns error",
    ]
    .iter()
    .any(|transient| lower.contains(transient))
}

pub(super) fn retry_backoff_ms(attempt: usize) -> u64 {
    match attempt {
        0 | 1 => 500,
        2 => 1_500,
        3 => 4_000,
        4 => 10_000,
        _ => 20_000,
    }
}

/// Emergency compaction invoked only after a provider rejects a request with
/// a context-length-exceeded error. Archives bulky stale tool outputs first,
/// then compacts older turns down to the smallest useful window.
pub(super) fn force_compact_messages(
    state: &AppState,
    conversation_id: &str,
    messages: &mut Vec<Value>,
    draft_saved: bool,
) -> Result<Option<String>, String> {
    let store = state.database()?;
    if !crate::compaction::capability_enabled(&store) {
        return Ok(None);
    }
    let before_bytes = serde_json::to_vec(messages).map(|v| v.len()).unwrap_or(0);
    let mut last_artifact = None;
    if let Some(prune) = crate::compaction::plan_stale_tool_prune(messages, 2, 1024) {
        let pruned_bytes = serde_json::to_vec(&prune.messages)
            .map(|v| v.len())
            .unwrap_or(before_bytes);
        if pruned_bytes < before_bytes {
            last_artifact = Some(crate::compaction::commit_stale_tool_prune(
                &store,
                conversation_id,
                messages,
                prune,
            )?);
        }
    }
    let current_bytes = serde_json::to_vec(messages)
        .map(|v| v.len())
        .unwrap_or(before_bytes);
    for window in [2usize, 1, 0] {
        let Some(plan) = crate::compaction::plan_compaction(messages, window) else {
            continue;
        };
        let candidate_bytes = serde_json::to_vec(&plan.kept)
            .map(|v| v.len())
            .unwrap_or(current_bytes);
        if candidate_bytes < current_bytes {
            last_artifact = Some(crate::compaction::commit_plan(
                &store,
                conversation_id,
                messages,
                plan,
                window,
                draft_saved,
            )?);
            break;
        }
    }
    Ok(last_artifact)
}

/// Count tokens before every generation round and check against the context window.
pub(super) async fn prepare_context(
    plan: &TurnPlan,
    preferences: &crate::store::Preferences,
    messages: &[Value],
    denied: bool,
    finalizing: bool,
) -> Result<u64, String> {
    let payload = plan.backend.payload(&request_payload(
        messages,
        &plan.tool_definitions,
        preferences,
        denied,
        finalizing,
    ))?;
    let tokens = plan.backend.count_tokens(&payload).await?;
    crate::context::validate_budget(tokens, preferences.max_tokens, plan.context_length)?;
    Ok(tokens)
}

/// Keep long API runs moving across context boundaries by compacting older
/// history and bulky tool outputs whenever a round exceeds the window budget.
#[allow(clippy::too_many_arguments)]
pub(super) async fn prepare_context_or_compact(
    state: &AppState,
    conversation_id: &str,
    plan: &TurnPlan,
    preferences: &crate::store::Preferences,
    messages: &mut Vec<Value>,
    denied: bool,
    finalizing: bool,
    draft_saved: bool,
    run_id: Option<&str>,
    step_id: Option<&str>,
) -> Result<u64, String> {
    let mut attempts = 0u32;
    loop {
        match prepare_context(plan, preferences, messages, denied, finalizing).await {
            Ok(tokens) => return Ok(tokens),
            Err(error)
                if is_context_overflow_error(&error)
                    && attempts < crate::continuation::LoopState::MAX_CONSECUTIVE_COMPACTIONS =>
            {
                let Some(artifact) =
                    force_compact_messages(state, conversation_id, messages, draft_saved)?
                else {
                    return Err(error);
                };
                attempts += 1;
                if let Ok(store) = state.database() {
                    emit_session_event(
                        &store,
                        conversation_id,
                        run_id,
                        step_id,
                        None,
                        "compaction",
                        json!({"artifact": artifact, "auto": true, "reason": "preflight_budget", "attempt": attempts}),
                        true,
                    );
                }
            }
            Err(error) => return Err(error),
        }
    }
}
