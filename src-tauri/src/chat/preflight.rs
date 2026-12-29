//! Counts a draft against the payload a send would build.
use super::*;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightBreakdown {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presentation: Option<Value>,
    /// Exact or estimated tokens of the whole rendered payload (including the draft).
    pub total: u64,
    /// Frozen system prompt, skill guidance, and static style (not volatile injections).
    pub instructions: u64,
    /// Selected tool schemas.
    pub tools: u64,
    pub offered_tool_count: usize,
    /// Replayed conversation history (including past tool exchanges).
    pub history: u64,
    /// Volatile scratchpad (memory, plan, unavailable tools) on the current user turn.
    pub scratchpad: u64,
    /// The current composer draft as a user message.
    pub draft: u64,
    pub response_reserve: u32,
    pub context_length: u32,
    /// True when every count comes from the runtime tokenizer; false for
    /// provider byte estimates.
    pub exact: bool,
    /// False when total plus the response reserve exceeds the context.
    pub fits: bool,
    /// Connector notice also shown at send time (e.g. unavailable selections).
    pub notice: Option<String>,
    /// Guidance shown only when the draft does not fit.
    pub overflow: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextPreflight {
    pub available: bool,
    pub reason: Option<String>,
    pub breakdown: Option<PreflightBreakdown>,
}

pub(super) fn unavailable_preflight(reason: String) -> ContextPreflight {
    ContextPreflight {
        available: false,
        reason: Some(reason),
        breakdown: None,
    }
}

/// Count the current draft against the same rendered payload a send would
/// build, split into instructions, tool schemas, history, and the draft.
/// Advisory only: failures return `available: false` instead of blocking.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Mirrors send/preflight IPC fields.
pub async fn context_preflight(
    state: State<'_, AppState>,
    conversation_id: Option<String>,
    draft: String,
    preset: Option<String>,
    connector_ids: Option<Vec<String>>,
    connector_tools: Option<Vec<crate::connectors::ToolSelection>>,
    plan_mode: Option<bool>,
    reasoning_mode: Option<crate::store::ReasoningMode>,
    presentation_mode: Option<crate::presentation::Mode>,
    project_id: Option<String>,
) -> Result<ContextPreflight, String> {
    let conversation_id = conversation_id.unwrap_or_default();
    if crate::attachments::exceeds_message_limit(&draft) {
        return Ok(unavailable_preflight(
            "Drafts must fit within 1 MiB of text or 16 MiB with encoded attachments.".into(),
        ));
    }
    let draft_workspace = if conversation_id.is_empty() {
        let store = state.database()?;
        Some(
            crate::workspace_ui::project_workspace(&store, project_id.as_deref())?
                .unwrap_or_default(),
        )
    } else {
        None
    };
    let plan = match assemble_turn_for_task(
        &state,
        &conversation_id,
        &draft,
        connector_ids.unwrap_or_default(),
        connector_tools,
        TurnOptions {
            new_chat_preset: preset.as_deref(),
            draft_workspace,
            reasoning_override: reasoning_mode,
            plan_mode: plan_mode.unwrap_or(false),
            ..Default::default()
        },
    )
    .await
    {
        Ok(plan) => plan,
        Err(error) => return Ok(unavailable_preflight(error)),
    };
    let frozen = frozen_system_for(&plan);
    let volatile = crate::prompt::volatile_scratchpad(&plan.injections);
    let messages = crate::prompt::build_turn_messages(
        &frozen,
        &plan.history,
        volatile.as_deref(),
        &plan.draft_message,
    );
    let without_scratchpad =
        crate::prompt::build_turn_messages(&frozen, &plan.history, None, &plan.draft_message);
    let prefix = crate::prompt::cache_prefix(&without_scratchpad);
    let core = without_scratchpad
        .first()
        .cloned()
        .into_iter()
        .collect::<Vec<_>>();

    async fn count(plan: &TurnPlan, messages: &[Value], tools: &[Value]) -> Result<u64, String> {
        let messages = crate::prompt::with_user_turn(messages);
        plan.backend
            .count_tokens(&plan.backend.payload(&request_payload(
                &messages,
                tools,
                &plan.preferences,
                false,
                false,
            ))?)
            .await
    }

    let (total, without_scratchpad_count, prefix_count, core_with_tools, instructions) = match tokio::try_join!(
        count(&plan, &messages, &plan.tool_definitions),
        count(&plan, &without_scratchpad, &plan.tool_definitions),
        count(&plan, &prefix, &plan.tool_definitions),
        count(&plan, &core, &plan.tool_definitions),
        count(&plan, &core, &[]),
    ) {
        Ok(values) => values,
        Err(error) => return Ok(unavailable_preflight(error)),
    };
    let presentation_mode = match presentation_mode {
        Some(mode) => mode,
        None => {
            state
                .database()?
                .presentation_mode(
                    (!conversation_id.is_empty()).then_some(conversation_id.as_str()),
                )?
                .effective_mode
        }
    };
    let presentation =
        crate::presentation::preflight(&state, &plan, presentation_mode, &draft).await;
    let fits =
        crate::context::validate_budget(total, plan.preferences.max_tokens, plan.context_length)
            .is_ok();
    Ok(ContextPreflight {
        available: true,
        reason: None,
        breakdown: Some(PreflightBreakdown {
            presentation,
            total,
            instructions,
            tools: core_with_tools.saturating_sub(instructions),
            offered_tool_count: plan.tool_definitions.len(),
            history: prefix_count.saturating_sub(core_with_tools),
            scratchpad: total.saturating_sub(without_scratchpad_count),
            draft: without_scratchpad_count.saturating_sub(prefix_count),
            response_reserve: plan.preferences.max_tokens,
            context_length: plan.context_length,
            exact: !plan.backend.context_is_estimate(),
            fits,
            notice: plan.tool_notice.clone(),
            overflow: (!fits).then(|| {
                let guidance = if plan.history.is_empty() {
                    "Shorten the draft, deselect tools or skills, or increase the context window."
                } else {
                    "Compact the conversation, shorten the draft, deselect tools or skills, or increase the context window."
                };
                format!("This request needs {total} input tokens and reserves {} for the reply. The model has {} context tokens. {guidance}", plan.preferences.max_tokens, plan.context_length)
            }),
        }),
    })
}
