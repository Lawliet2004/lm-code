use super::*;

#[allow(clippy::too_many_arguments)]
pub(crate) async fn send_registered_turn(
    state: &AppState,
    expected_harness: Option<String>,
    conversation_id: String,
    content: String,
    connector_ids: Option<Vec<String>>,
    connector_tools: Option<Vec<crate::connectors::ToolSelection>>,
    plan_mode: Option<bool>,
    reasoning_mode: Option<crate::store::ReasoningMode>,
    channel: Channel<tauri::ipc::InvokeResponseBody>,
    recovery_id: Option<String>,
    resume_failed_message_id: Option<String>,
    resume_task_id: Option<String>,
) -> Result<(), String> {
    let registration = state.session_runs.register(&conversation_id)?;
    let channel = recoverable_chat_channel(registration.signals.clone(), channel);
    // Queueing owns the conversation too: deleting or moving it before the
    // slot is granted must not orphan or retarget its saved request.
    let _turn = state.turns.acquire(&conversation_id)?;
    let pinned =
        crate::external_harnesses::effective_instance(&*state.database()?, &conversation_id)?;
    if expected_harness.as_deref().is_some_and(|id| id != pinned) {
        return Err(
            "The agent for this chat changed. Select the model again before sending.".into(),
        );
    }
    let (pending, resume) = {
        let store = state.database()?;
        if let Some(message_id) = resume_failed_message_id.as_deref() {
            if resume_task_id.is_some()
                || recovery_id.is_some()
                || store.pending_turn(&conversation_id)?.is_some()
            {
                return Err(
                    "Resolve the saved unsent request before continuing this response.".into(),
                );
            }
            let saved = store
                .setting::<Option<FailedModelRound>>(&failed_round_key(&conversation_id))?
                .filter(|saved| saved.assistant_id == message_id)
                .ok_or("This response has no remaining model-round retry.")?;
            let history = store.messages(&conversation_id)?;
            let latest = history.iter().rev().find(|m| m.role == "assistant");
            let request = history.iter().rev().find(|m| m.role == "user");
            if !latest.is_some_and(|m| m.id == message_id && m.status == "error")
                || !request.is_some_and(|m| m.content == saved.request.trim())
            {
                return Err("The failed response is no longer the latest turn.".into());
            }
            (None, Some(saved))
        } else {
            if let Some(task_id) = resume_task_id.as_deref() {
                prepare_task_resume(&store, &conversation_id, Some(task_id))?;
            }
            let pending = store.stage_pending_turn_with_resume(
                &conversation_id,
                &content,
                recovery_id.as_deref(),
                resume_task_id.as_deref(),
            )?;
            let _ = crate::workspace_ui::touch_conversation_project(&store, &conversation_id);
            (Some(pending), None)
        }
    };
    let _slot = registration
        .wait_for_slot(|| {
            let mut event = ChatEvent::progress("", "", "", "Waiting for a response slot…", None);
            event.pending_turn_id = pending.as_ref().map(|turn| turn.id.clone());
            event.state = Some("queued".into());
            let _ = channel.send(event);
        })
        .await?;
    let mut event = ChatEvent::progress("", "", "", "Preparing request…", None);
    event.pending_turn_id = pending.as_ref().map(|turn| turn.id.clone());
    let _ = channel.send(event);
    // A cleaned-up worktree comes back before anything looks at the folder.
    crate::worktrees::ensure(state, &conversation_id).await?;
    let workspace = match crate::enterprise::current() {
        Some(_) => {
            let store = state.database()?;
            Some(
                crate::workspace_ui::task_workspace(&store, &conversation_id)?
                    .unwrap_or(store.workspace_path()?),
            )
        }
        None => None,
    };
    let context = crate::enterprise::guard::Context {
        conversation: Some(conversation_id.clone()),
        workspace,
        path: Some("chat"),
    };
    let folder = {
        let store = state.database()?;
        crate::workspace_ui::task_workspace(&store, &conversation_id)?
            .unwrap_or(store.workspace_path()?)
    };
    let trees = crate::turn_trees::Running::start(
        &state.data_dir,
        &conversation_id,
        &folder,
        resume.is_some(),
    )
    .await;
    let result = crate::session_runs::scope(
        registration.signals.clone(),
        crate::enterprise::guard::scope(
            context,
            // Large enough to matter for the caller's stack.
            Box::pin(send_message_with_pending(
                state,
                Some(pinned),
                conversation_id,
                content,
                connector_ids,
                connector_tools,
                plan_mode,
                reasoning_mode,
                channel,
                pending,
                resume,
            )),
        ),
    )
    .await;
    if let Some(trees) = trees {
        trees.finish().await;
    }
    result
}
