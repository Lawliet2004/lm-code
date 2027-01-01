use crate::{
    providers::{self, ModelSelection, ProviderConnection, ProviderDraft, ProviderTestResult},
    store::{Conversation, Message, Preferences},
    AppState,
};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    conversations: Vec<Conversation>,
    preferences: Preferences,
    remembered_tools: crate::store::RememberedTools,
    providers: Vec<ProviderConnection>,
    preferred_model: ModelSelection,
    pending_conversation_ids: Vec<String>,
}

/// Reports live registry ownership only. Persisted run details and approvals
/// have separate APIs; this snapshot does not reconnect a stream.
#[tauri::command(async)]
pub fn list_active_runs(
    state: State<'_, AppState>,
) -> Result<Vec<crate::session_runs::ActiveRun>, String> {
    state.session_runs.snapshots()
}

#[tauri::command]
pub async fn bootstrap(state: State<'_, AppState>) -> Result<Bootstrap, String> {
    let (raw_providers, preferences, pending_ids, conversations, remembered_tools, preferred_model) = {
        let store = state.database()?;
        (
            store.providers()?,
            store.preferences()?,
            store.pending_turn_conversations()?,
            store.list_conversations()?,
            store.remembered_tools()?.unwrap_or_default(),
            store.preferred_model()?,
        )
    };
    let mut pending_conversation_ids = Vec::new();
    for id in pending_ids {
        if !state.session_runs.is_active(&id)? {
            pending_conversation_ids.push(id);
        }
    }
    let vault = state.vault.clone();
    let providers = tokio::task::spawn_blocking(move || attach_provider_keys(raw_providers, &vault))
        .await
        .map_err(|e| e.to_string())??;
    Ok(Bootstrap {
        conversations,
        preferences,
        remembered_tools,
        providers,
        preferred_model,
        pending_conversation_ids,
    })
}

fn subscription_provider_kind(
    provider: &ProviderConnection,
) -> Option<(&'static str, &'static str)> {
    if provider.id == "chatgpt-subscription"
        || provider.api_format == providers::CHATGPT_SUBSCRIPTION
    {
        Some(("chatgpt", crate::subscription_auth::VAULT_CHATGPT_SUB))
    } else if provider.id == "grok-subscription"
        || provider.api_format == providers::GROK_SUBSCRIPTION
    {
        Some(("grok", crate::subscription_auth::VAULT_GROK_SUB))
    } else {
        None
    }
}

fn provider_has_key(
    vault: &crate::vault::Vault,
    provider: &ProviderConnection,
) -> Result<bool, String> {
    match subscription_provider_kind(provider) {
        Some((_, key)) => vault.contains(key),
        None => vault.contains(&providers::credential_id(&provider.id)),
    }
}

fn attach_provider_keys(
    providers: Vec<ProviderConnection>,
    vault: &crate::vault::Vault,
) -> Result<Vec<ProviderConnection>, String> {
    providers
        .into_iter()
        .map(|mut p| {
            p.has_api_key = provider_has_key(vault, &p)?;
            Ok(p)
        })
        .collect()
}

#[tauri::command]
pub async fn save_provider(
    state: State<'_, AppState>,
    mut draft: ProviderDraft,
) -> Result<ProviderConnection, String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the active operation before changing providers.")?;
    if let Some(id) = draft.id.as_deref() {
        providers::validate_provider_id(id)?;
    }
    let existing = {
        let store = state.database()?;
        draft
            .id
            .as_deref()
            .map(|id| store.provider(id))
            .transpose()?
            .flatten()
    };
    if draft.id.is_some() && existing.is_none() {
        return Err("Provider no longer exists. Add a new provider instead.".into());
    }
    providers::validate_provider_draft(&draft, existing.is_some())?;
    if providers::is_subscription_format(&draft.api_format)
        || existing
            .as_ref()
            .is_some_and(|provider| providers::is_subscription_format(&provider.api_format))
    {
        return Err("Account subscriptions are managed separately from API providers.".into());
    }
    let id = draft
        .id
        .take()
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let base_url = providers::validate_base_url(&draft.base_url)?;
    let credential = providers::credential_id(&id);
    // Run blocking keyring D-Bus I/O off Tokio workers and outside AppState.store.
    let saved_key = {
        let vault = state.vault.clone();
        let cred = credential.clone();
        tokio::task::spawn_blocking(move || vault.contains(&cred))
            .await
            .map_err(|e| e.to_string())??
    };
    let same_endpoint = match &existing {
        Some(provider) => providers::same_endpoint(provider, &base_url, &draft.api_format)?,
        None => false,
    };
    if saved_key && !same_endpoint && draft.api_key.is_none() {
        return Err(providers::NEW_ENDPOINT_KEY.into());
    }
    if let Some(key) = &draft.api_key {
        crate::secret_refs::check(key)?;
    }
    let has_api_key = draft.api_key.is_some() || saved_key;
    if providers::requires_api_key(&draft.api_format, &base_url) && !has_api_key {
        return Err(
            "An API key is required for this provider. Claude endpoints always need one.".into(),
        );
    }
    let keep_verification = same_endpoint && draft.api_key.is_none();
    let provider = ProviderConnection {
        id: id.clone(),
        name: draft.name,
        api_format: draft.api_format,
        base_url,
        verified: keep_verification && existing.as_ref().is_some_and(|provider| provider.verified),
        last_tested_at: if keep_verification {
            existing
                .as_ref()
                .and_then(|provider| provider.last_tested_at)
        } else {
            None
        },
        models: draft.models,
        has_api_key,
    };
    state.database()?.save_provider(&provider)?;
    if let Some(key) = draft.api_key {
        let vault = state.vault.clone();
        let cred = credential.clone();
        let save_res = tokio::task::spawn_blocking(move || vault.save(&cred, key.as_bytes()))
            .await
            .map_err(|e| e.to_string())?;
        if let Err(error) = save_res {
            let restored = state.database().and_then(|store| {
                if let Some(previous) = existing {
                    store.save_provider(&previous)
                } else {
                    store.delete_provider(&id).map(|_| ())
                }
            });
            return Err(match restored {
                Ok(()) => error,
                Err(_) => format!("{error} Provider settings could not be restored; review this connection before using it."),
            });
        }
    }
    Ok(provider)
}

#[tauri::command]
pub async fn list_providers(state: State<'_, AppState>) -> Result<Vec<ProviderConnection>, String> {
    let raw = state.database()?.providers()?;
    let vault = state.vault.clone();
    tokio::task::spawn_blocking(move || attach_provider_keys(raw, &vault))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_provider(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Stop the active operation before deleting a provider.")?;
    providers::validate_provider_id(&id)?;
    let provider = {
        state
            .database()?
            .provider(&id)?
            .ok_or("Provider no longer exists.")?
    };
    if providers::is_subscription_format(&provider.api_format) {
        return Err("Account subscriptions are managed separately from API providers.".into());
    }
    let vault = state.vault.clone();
    let cred = providers::credential_id(&id);
    tokio::task::spawn_blocking(move || vault.clear(&cred))
        .await
        .map_err(|e| e.to_string())??;
    state.database()?.delete_provider(&id)?;
    Ok(())
}

#[tauri::command]
pub async fn delete_provider_api_key(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Stop the active operation before deleting an API key.")?;
    providers::validate_provider_id(&id)?;
    {
        let store = state.database()?;
        let provider = store.provider(&id)?.ok_or("Provider no longer exists.")?;
        if providers::is_subscription_format(&provider.api_format) {
            return Err("Account subscriptions are managed separately from API providers.".into());
        }
        // Invalidate first: a failed deletion still leaves the connection blocked.
        store.update_provider_test(&id, false, None, &provider.models)?;
    }
    let vault = state.vault.clone();
    let cred = providers::credential_id(&id);
    tokio::task::spawn_blocking(move || vault.clear(&cred))
        .await
        .map_err(|e| e.to_string())?
}

async fn resolve_provider_key(
    state: &State<'_, AppState>,
    provider: &ProviderConnection,
) -> Result<String, String> {
    if let Some((kind, _)) = subscription_provider_kind(provider) {
        crate::subscription_auth::get_valid_access_token(&state.vault, kind).await
    } else {
        providers::resolve_api_key(
            provider,
            state
                .vault
                .open_blocking(&providers::credential_id(&provider.id))
                .await?,
        )
    }
}

#[tauri::command]
pub async fn test_provider(
    state: State<'_, AppState>,
    id: String,
) -> Result<ProviderTestResult, String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the active operation before testing a provider.")?;
    let provider = state
        .database()?
        .provider(&id)?
        .ok_or("Provider no longer exists.")?;
    let key = resolve_provider_key(&state, &provider).await?;
    let result = match providers::test_connection(&provider, &key).await {
        Ok(result) => result,
        Err(error) => {
            state.database()?.update_provider_test(
                &id,
                false,
                Some(crate::store::now()),
                &provider.models,
            )?;
            return Err(error);
        }
    };
    let models = if result.model_list_supported {
        providers::merge_listed_models(&provider.models, &result.discovered_models)
    } else {
        provider.models.clone()
    };
    state.database()?.update_provider_test(
        &id,
        result.verified,
        Some(crate::store::now()),
        &models,
    )?;
    Ok(result)
}

/// The connection an unsaved draft describes, with the key it would use after
/// Save. Nothing is written to the store or vault.
async fn draft_connection(
    state: &AppState,
    draft: ProviderDraft,
) -> Result<(ProviderConnection, String), String> {
    let key = match draft.id.as_deref() {
        Some(id) => {
            providers::validate_provider_id(id)?;
            let saved = state
                .database()?
                .provider(id)?
                .ok_or("Provider no longer exists. Add a new provider instead.")?;
            if providers::is_subscription_format(&saved.api_format) {
                return Err(
                    "Account subscriptions are managed separately from API providers.".into(),
                );
            }
            // A new key replaces the saved one, so the vault stays closed.
            let saved_key = if draft.api_key.is_none() {
                state
                    .vault
                    .open_blocking(&providers::credential_id(id))
                    .await?
            } else {
                None
            };
            providers::draft_api_key(&draft, &saved, saved_key)?
        }
        None => draft.api_key.clone().unwrap_or_default(),
    };
    let key = crate::secret_refs::open_typed(&key).await?;
    let mut provider = providers::connection_from_draft(draft)?;
    provider.has_api_key = !key.is_empty();
    Ok((provider, key))
}

/// Test an unsaved provider draft — same code path as `test_provider`, but
/// nothing is written to the store or vault.
#[tauri::command]
pub async fn test_provider_draft(
    state: State<'_, AppState>,
    draft: ProviderDraft,
) -> Result<ProviderTestResult, String> {
    let _operation = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the active operation before testing a provider.")?;
    let (provider, key) = draft_connection(&state, draft).await?;
    providers::test_connection(&provider, &key).await
}

/// List models for an unsaved provider draft without persisting anything.
#[tauri::command]
pub async fn list_provider_models_draft(
    state: State<'_, AppState>,
    draft: ProviderDraft,
) -> Result<Vec<providers::RemoteModel>, String> {
    let _operation = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the active operation before listing provider models.")?;
    let (provider, key) = draft_connection(&state, draft).await?;
    let result = providers::list_models(&provider, &key).await?;
    if !result.supported {
        return Err(
            "This provider does not expose model listing. Enter a model ID manually.".into(),
        );
    }
    Ok(providers::merge_listed_models(
        &provider.models,
        &result.details,
    ))
}

/// Ask a model for one tool call through the draft's own endpoint and key, so
/// the answer describes what the editor shows and not what was saved before.
#[tauri::command]
pub async fn probe_model_tools_draft(
    state: State<'_, AppState>,
    draft: ProviderDraft,
    model_id: String,
) -> Result<crate::provider_capabilities::ToolProbe, String> {
    let _operation = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the active operation before testing a provider.")?;
    let (provider, key) = draft_connection(&state, draft).await?;
    let model = provider
        .models
        .iter()
        .find(|model| model.id == model_id)
        .ok_or("Add this model ID to the provider before testing it.")?;
    let backend = crate::inference::Backend::openai(&provider, key, model)?;
    Ok(crate::provider_capabilities::probe_backend(&backend, &provider, model).await)
}

#[tauri::command]
pub async fn list_provider_models(
    state: State<'_, AppState>,
    id: String,
) -> Result<ProviderConnection, String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the active operation before listing provider models.")?;
    let provider = state
        .database()?
        .provider(&id)?
        .ok_or("Provider no longer exists.")?;
    let key = resolve_provider_key(&state, &provider).await?;
    let result = providers::list_models(&provider, &key).await?;
    if !result.supported {
        return Err(
            "This provider does not expose model listing. Enter a model ID manually.".into(),
        );
    }
    let models = providers::merge_listed_models(&provider.models, &result.details);
    state.database()?.update_provider_models(&id, &models)?;
    let mut updated = provider;
    updated.models = models;
    updated.has_api_key = provider_has_key(&state.vault, &updated)?;
    Ok(updated)
}

#[tauri::command(async)]
pub fn preferred_model(state: State<'_, AppState>) -> Result<ModelSelection, String> {
    state.database()?.preferred_model()
}

#[tauri::command]
pub async fn save_preferred_model(
    state: State<'_, AppState>,
    selection: ModelSelection,
) -> Result<(), String> {
    let _operation = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the active operation before changing models.")?;
    state.database()?.save_preferred_model(&selection)
}

#[tauri::command]
pub async fn save_conversation_model(
    state: State<'_, AppState>,
    id: String,
    selection: ModelSelection,
) -> Result<(), String> {
    let _operation = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the active operation before changing models.")?;
    let _turn = state.turns.acquire(&id)?;
    state.database()?.save_conversation_model(&id, &selection)
}
#[tauri::command(async)]
pub fn create_conversation(
    detached: Option<bool>,
    state: State<'_, AppState>,
    project_id: Option<String>,
    agent: Option<crate::provider_hub::types::ConversationProviderOverride>,
) -> Result<Conversation, String> {
    let store = state.database()?;
    crate::workspace_ui::ensure_project_available(&store, project_id.as_deref())?;
    let tx = store.connection.unchecked_transaction().map_err(|e| e.to_string())?;
    let conversation = store.create_conversation()?;
    if detached == Some(true) && project_id.is_none() {
        let mut data = crate::workspace_ui::index(&store)?;
        data.tasks.insert(conversation.id.clone(), crate::workspace_ui::TaskMeta {
            detached: true, ..Default::default()
        });
        store.save_setting("workspace_index_v1", &data)?;
    } else {
        crate::workspace_ui::file_task(&store, &conversation.id, project_id.as_deref())?;
    }
    if let Some(agent) = agent {
        crate::provider_hub::config::set_conversation_override(
            &store,
            &conversation.id,
            Some(agent),
        )?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(conversation)
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForkedConversation {
    pub conversation: Conversation,
    pub workspace: crate::workspace_ui::WorkspaceIndex,
}

fn fork_conversation_impl(
    state: &AppState,
    conversation_id: &str,
    through_message_id: &str,
) -> Result<ForkedConversation, String> {
    let _operation = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the active operation before forking a conversation.")?;
    let _turn = state
        .turns
        .acquire(conversation_id)
        .map_err(|_| "Wait for the active response to finish before forking.")?;
    let store = state.database()?;
    let conversation = store.fork_conversation(conversation_id, through_message_id)?;
    if let Err(err) =
        crate::workspace_ui::inherit_task_meta(&store, conversation_id, &conversation.id)
    {
        let _ = store.delete_conversation(&conversation.id);
        return Err(err);
    }
    if let Ok(Some(override_cfg)) =
        crate::provider_hub::config::conversation_override(&store, conversation_id)
    {
        let _ = crate::provider_hub::config::set_conversation_override(
            &store,
            &conversation.id,
            Some(override_cfg),
        );
    }
    let workspace = crate::workspace_ui::index(&store)?;
    Ok(ForkedConversation {
        conversation,
        workspace,
    })
}

#[tauri::command(async)]
pub fn fork_conversation(
    state: State<'_, AppState>,
    conversation_id: String,
    through_message_id: String,
) -> Result<ForkedConversation, String> {
    fork_conversation_impl(&state, &conversation_id, &through_message_id)
}

#[tauri::command(async)]
pub fn rename_conversation(
    state: State<'_, AppState>,
    id: String,
    title: String,
) -> Result<(), String> {
    state.database()?.rename_conversation_manually(&id, &title)
}
#[tauri::command]
pub async fn delete_conversation(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let result = delete_selected(&app, &state, vec![id]).await?;
    result.error.map_or(Ok(()), Err)
}

#[derive(Serialize)]
pub struct DeleteResult {
    deleted: Vec<String>,
    error: Option<String>,
}

#[tauri::command]
pub async fn delete_conversations(
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<String>,
) -> Result<DeleteResult, String> {
    delete_selected(&app, &state, ids).await
}

/// Upkeep deletes threads the same way a person does. Returns how many are gone.
pub(crate) async fn delete_quietly(app: &AppHandle, ids: Vec<String>) -> Result<usize, String> {
    let result = delete_selected(app, &app.state::<AppState>(), ids).await?;
    match result.error {
        Some(error) if result.deleted.is_empty() => Err(error),
        _ => Ok(result.deleted.len()),
    }
}

// Keep the existing stop-at-first-blocked-chat behavior. Hold every guard
// through the shared commit, without holding SQLite across an await.
async fn delete_selected(
    app: &AppHandle,
    state: &AppState,
    ids: Vec<String>,
) -> Result<DeleteResult, String> {
    let mut seen = std::collections::HashSet::new();
    let mut guards = Vec::new();
    let mut deleted = Vec::new();
    let mut error = None;
    // Threads of delegated tasks belong to the thread that gave them away.
    let mut all = Vec::new();
    {
        let store = state.database()?;
        for id in ids {
            all.extend(store.delegated_threads(&id)?);
            all.push(id);
        }
    }
    for id in all {
        if !seen.insert(id.clone()) {
            continue;
        }
        let guard = acquire_conversation_delete(state, &id).and_then(|guard| {
            crate::git_tools::ensure_no_conversation_worktree(&*state.database()?, &id)?;
            Ok(guard)
        });
        match guard {
            Ok(guard) => guards.push(guard),
            Err(reason) => {
                error = Some(reason);
                break;
            }
        }
        deleted.push(id);
    }
    for id in &deleted {
        stop_conversation_resources(app, state, id).await;
    }
    {
        let store = state.database()?;
        if !deleted.is_empty() {
            let tx = store.connection.unchecked_transaction().map_err(|e| e.to_string())?;
            store.delete_chat_rows(&deleted)?;
            tx.commit().map_err(|e| e.to_string())?;
        }
    }
    if !deleted.is_empty() {
        let db_path = state.db_path.clone();
        tokio::task::spawn_blocking(move || {
            if let Ok(store) = crate::store::Store::open_secondary(&db_path) {
                store.cleanup_deleted_chats();
            }
        });
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let state = app.state::<AppState>();
            let wanted = state.database().and_then(|store| crate::worktrees::settings(&store)).is_ok_and(|s| s.cleanup.deleted_threads);
            if wanted {
                if let Err(error) = crate::worktrees::sweep(&state, true).await {
                    eprintln!("Could not clean up worktrees: {error}");
                }
            }
        });
    }
    Ok(DeleteResult { deleted, error })
}

pub(crate) async fn stop_conversation_resources(app: &AppHandle, state: &AppState, id: &str) {
    state.automation.stop_conversation(id).await;
    state.previews.stop_conversation(id);
    if let Some(voice) = app.try_state::<crate::voice_agent::VoiceAgentManager>() {
        voice.clear_conversation(id);
    }
    // Stop every child this conversation owns before its rows disappear.
    // `process_stop` and `terminal_close` need the id, and the conversation
    // that produced it no longer exists, so a running child would otherwise
    // be left with no reachable handle.
    state.processes.stop_owned(id);
    state.terminals.lock().await.close_owned(id).await;
}

fn acquire_conversation_delete<'a>(
    state: &'a AppState,
    id: &str,
) -> Result<(tokio::sync::RwLockReadGuard<'a, ()>, crate::TurnGuard<'a>), String> {
    let operation = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the active operation before deleting a conversation.")?;
    let turn = state
        .turns
        .acquire(id)
        .map_err(|_| "Stop the active response in this thread before deleting it.")?;
    Ok((operation, turn))
}

#[cfg(test)]
mod conversation_delete_tests {
    use super::*;

    #[test]
    fn deletion_only_blocks_on_the_same_conversation_or_an_exclusive_operation() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(dir.path());
        let active = state.operation.try_shared().unwrap();
        let turn = state.turns.acquire("active").unwrap();
        assert!(acquire_conversation_delete(&state, "active").is_err());
        assert!(acquire_conversation_delete(&state, "other").is_ok());
        drop(turn);
        drop(active);
        let exclusive = state.operation.try_lock().unwrap();
        assert!(acquire_conversation_delete(&state, "other").is_err());
        drop(exclusive);
        assert!(acquire_conversation_delete(&state, "other").is_ok());
    }

    #[test]
    fn fork_conversation_copies_prefix_task_meta_override_and_respects_turn_lock() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(dir.path());
        let project_dir = dir.path().join("repo");
        std::fs::create_dir_all(&project_dir).unwrap();
        let store = state.database().unwrap();
        let source = store.create_conversation().unwrap();
        store
            .rename_conversation(&source.id, "Original chat")
            .unwrap();
        let selection = crate::workspace_ui::select_task_workspace(
            &store,
            &project_dir.to_string_lossy(),
            Some(&source.id),
        )
        .unwrap();
        let project_id = selection.project.id.clone();
        crate::provider_hub::config::set_conversation_override(
            &store,
            &source.id,
            Some(crate::provider_hub::types::ConversationProviderOverride {
                instance_id: "lmcode".into(),
                model: None,
                reasoning_effort: Some("high".into()),
                approval_mode: None,
            }),
        )
        .unwrap();
        let u1 = store
            .append_message(&source.id, "user", "First", "complete")
            .unwrap();
        let a1 = store
            .append_message(&source.id, "assistant", "Reply 1", "complete")
            .unwrap();
        let _u2 = store
            .append_message(&source.id, "user", "Second", "complete")
            .unwrap();
        let _a2 = store
            .append_message(&source.id, "assistant", "Reply 2", "complete")
            .unwrap();
        drop(store);

        // Active turn blocks forking until the turn completes.
        let turn = state.turns.acquire(&source.id).unwrap();
        assert!(fork_conversation_impl(&state, &source.id, &a1.id).is_err());
        drop(turn);

        let forked = fork_conversation_impl(&state, &source.id, &a1.id).unwrap();
        assert_ne!(forked.conversation.id, source.id);
        assert_eq!(forked.conversation.title, "Fork of Original chat");
        assert_eq!(
            forked
                .workspace
                .tasks
                .get(&forked.conversation.id)
                .and_then(|m| m.project_id.as_deref()),
            Some(project_id.as_str())
        );

        let store = state.database().unwrap();
        let copied = store.messages(&forked.conversation.id).unwrap();
        assert_eq!(copied.len(), 2);
        assert_eq!(copied[0].content, u1.content);
        assert_eq!(copied[1].content, a1.content);
        let inherited_override =
            crate::provider_hub::config::conversation_override(&store, &forked.conversation.id)
                .unwrap();
        assert_eq!(
            inherited_override.as_ref().map(|o| o.instance_id.as_str()),
            Some("lmcode")
        );
        assert_eq!(
            inherited_override
                .as_ref()
                .and_then(|o| o.reasoning_effort.as_deref()),
            Some("high")
        );
    }

    #[test]
    fn orphan_recovery_is_scoped_and_never_changes_live_audit_rows() {
        use crate::agent_run::{RunRecord, RunState};
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(dir.path());
        let store = state.database().unwrap();
        let orphan = store.create_conversation().unwrap().id;
        let live = store.create_conversation().unwrap().id;
        for (id, status) in [
            (&orphan, RunState::ExecutingTools),
            (&live, RunState::Generating),
        ] {
            store
                .save_run(&RunRecord {
                    id: format!("run-{id}"),
                    conversation_id: id.clone(),
                    status,
                    model_provider: None,
                    model_id: None,
                    checkpoint: None,
                    error: None,
                    created_at: 1,
                    updated_at: 1,
                })
                .unwrap();
        }
        store
            .save_run(&RunRecord {
                id: "child".into(),
                conversation_id: orphan.clone(),
                status: RunState::Generating,
                model_provider: None,
                model_id: None,
                checkpoint: Some("subagent".into()),
                error: None,
                created_at: 2,
                updated_at: 2,
            })
            .unwrap();
        let assistant = store
            .append_message(&orphan, "assistant", "partial", "streaming")
            .unwrap();
        let tool = store
            .append_message(&orphan, "tool", "{}", "streaming")
            .unwrap();
        let live_message = store
            .append_message(&live, "assistant", "live", "streaming")
            .unwrap();
        drop(store);
        let registration = state.session_runs.register(&live).unwrap();
        reconcile_orphaned_turn(&state, &live).unwrap();
        reconcile_orphaned_turn(&state, &orphan).unwrap();
        let store = state.database().unwrap();
        assert_eq!(
            store.latest_run(&orphan).unwrap().unwrap().status,
            RunState::OutcomeUnknown
        );
        assert_eq!(
            store.run("child").unwrap().unwrap().status,
            RunState::Generating
        );
        assert_eq!(
            store.message_status(&assistant.id).unwrap().as_deref(),
            Some("interrupted")
        );
        assert_eq!(
            store.message_status(&tool.id).unwrap().as_deref(),
            Some("streaming")
        );
        assert_eq!(
            store.latest_run(&live).unwrap().unwrap().status,
            RunState::Generating
        );
        assert_eq!(
            store.message_status(&live_message.id).unwrap().as_deref(),
            Some("streaming")
        );
        drop(store);
        drop(registration);
        let turn = state.turns.acquire(&live).unwrap();
        reconcile_orphaned_turn(&state, &live).unwrap();
        assert_eq!(
            state
                .database()
                .unwrap()
                .message_status(&live_message.id)
                .unwrap()
                .as_deref(),
            Some("streaming")
        );
        drop(turn);
        reconcile_orphaned_turn(&state, &live).unwrap();
        assert_eq!(
            state
                .database()
                .unwrap()
                .latest_run(&live)
                .unwrap()
                .unwrap()
                .status,
            RunState::Cancelled
        );
    }
}
#[tauri::command(async)]
pub fn usage_history(
    state: State<'_, AppState>,
    since: i64,
) -> Result<Vec<serde_json::Value>, String> {
    state.database()?.usage_history(since)
}

#[tauri::command(async)]
pub fn get_messages(state: State<'_, AppState>, id: String) -> Result<Vec<Message>, String> {
    reconcile_orphaned_turn(&state, &id)?;
    state.database()?.messages(&id)
}

#[tauri::command(async)]
pub fn transcript_page(
    state: State<'_, AppState>,
    id: String,
    before: Option<String>,
    anchor: Option<String>,
    after: Option<String>,
) -> Result<crate::store::transcript::Page, String> {
    if before.is_none() {
        reconcile_orphaned_turn(&state, &id)?;
    }
    crate::store::Store::open_secondary(&state.db_path)?.transcript_window(&id, before.as_deref(),anchor.as_deref(),after.as_deref())
}

/// A registration precedes acquisition of the turn lock. Checking again while
/// holding that lock protects both that handoff and unrelated operations that
/// own the same conversation without a registry entry.
pub(crate) fn reconcile_orphaned_turn(
    state: &AppState,
    conversation_id: &str,
) -> Result<(), String> {
    if state.session_runs.is_active(conversation_id)? {
        return Ok(());
    }
    let _turn = match state.turns.acquire(conversation_id) {
        Ok(turn) => turn,
        Err(error) if error == "Another model operation is in progress in this conversation." => {
            return Ok(())
        }
        Err(error) => return Err(error),
    };
    if state.session_runs.is_active(conversation_id)? {
        return Ok(());
    }
    state.database()?.recover_orphaned_turn(conversation_id)
}
#[tauri::command(async)]
pub fn get_conversation_tools(
    state: State<'_, AppState>,
    id: String,
) -> Result<crate::store::ConversationTools, String> {
    state.database()?.conversation_tools(&id)
}
#[tauri::command]
pub async fn save_conversation_tools(
    state: State<'_, AppState>,
    id: String,
    tools: crate::store::ConversationTools,
) -> Result<(), String> {
    let _operation = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the active operation before changing conversation tools.")?;
    let _turn = state.turns.acquire(&id)?;
    state.database()?.save_conversation_tools(&id, &tools)
}
#[tauri::command(async)]
pub fn get_remembered_tools(
    state: State<'_, AppState>,
) -> Result<crate::store::RememberedTools, String> {
    Ok(state.database()?.remembered_tools()?.unwrap_or_default())
}
#[tauri::command(async)]
pub fn save_remembered_tools(
    state: State<'_, AppState>,
    tools: crate::store::RememberedTools,
) -> Result<(), String> {
    state.database()?.save_remembered_tools(&tools)
}
#[tauri::command(async)]
pub fn save_preferences(
    state: State<'_, AppState>,
    preferences: Preferences,
) -> Result<(), String> {
    state.database()?.save_preferences(&preferences)
}
#[tauri::command]
pub async fn test_provider_inference(
    state: State<'_, AppState>,
    id: String,
    model_id: String,
) -> Result<ProviderTestResult, String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the active operation before testing a provider.")?;
    let provider = state
        .database()?
        .provider(&id)?
        .ok_or("Provider no longer exists.")?;
    // This is the explicit manual-verification path for providers without
    // model listing — user-configured endpoints may answer over HTTPS, the
    // same rules chat inference follows.
    if providers::is_subscription_format(&provider.api_format) {
        crate::local_only::inference_allowed(&provider.base_url)?;
    }
    let key = resolve_provider_key(&state, &provider).await?;
    let result = match providers::test_inference(&provider, &key, &model_id).await {
        Ok(result) => result,
        Err(error) => {
            // A failed inference check must not leave a stale verified flag.
            state.database()?.update_provider_test(
                &id,
                false,
                Some(crate::store::now()),
                &provider.models,
            )?;
            return Err(error);
        }
    };
    state.database()?.update_provider_test(
        &id,
        true,
        Some(crate::store::now()),
        &provider.models,
    )?;
    Ok(result)
}

#[tauri::command(async)]
pub fn get_run(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<crate::agent_run::RunRecord>, String> {
    state.database()?.run(&id)
}

#[tauri::command(async)]
pub fn get_conversation_run(
    state: State<'_, AppState>,
    conversation_id: String,
) -> Result<Option<crate::agent_run::RunRecord>, String> {
    reconcile_orphaned_turn(&state, &conversation_id)?;
    state.database()?.latest_run(&conversation_id)
}

#[tauri::command(async)]
pub fn get_pending_turn(
    state: State<'_, AppState>,
    conversation_id: String,
) -> Result<Option<crate::store::PendingTurn>, String> {
    if state.session_runs.is_active(&conversation_id)? {
        return Ok(None);
    }
    state.database()?.pending_turn(&conversation_id)
}

#[tauri::command(async)]
pub fn discard_pending_turn(
    state: State<'_, AppState>,
    conversation_id: String,
    id: String,
) -> Result<(), String> {
    if state.session_runs.is_active(&conversation_id)? {
        return Err("Stop the active response before discarding its saved request.".into());
    }
    let _turn = state.turns.acquire(&conversation_id)?;
    state
        .database()?
        .discard_pending_turn(&conversation_id, &id)
}

#[tauri::command(async)]
pub fn get_run_events(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<Vec<crate::agent_run::RunEvent>, String> {
    state.database()?.run_events(&run_id)
}

#[tauri::command(async)]
pub fn get_artifact(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<crate::artifacts::ArtifactRecord>, String> {
    state.database()?.artifact(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_draft_is_tested_as_edited_with_the_key_already_saved_for_it() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(dir.path());
        let model = |id: &str| providers::RemoteModel {
            id: id.into(),
            context_length: Some(8192),
            max_output_tokens: None,
            tool_support: Default::default(),
            supports_images: true,
            controls: None,
        };
        let saved = ProviderConnection {
            id: "acme".into(),
            name: "Acme".into(),
            api_format: providers::OPENAI_CHAT_COMPLETIONS.into(),
            base_url: "https://api.example.com/v1".into(),
            verified: true,
            last_tested_at: Some(5),
            models: vec![model("old")],
            has_api_key: true,
        };
        state.database().unwrap().save_provider(&saved).unwrap();
        state
            .vault
            .save(&providers::credential_id("acme"), b"saved-key")
            .unwrap();
        let draft = |id: Option<&str>, url: &str, key: Option<&str>| ProviderDraft {
            id: id.map(str::to_owned),
            name: "Acme".into(),
            api_format: providers::OPENAI_CHAT_COMPLETIONS.into(),
            base_url: url.into(),
            api_key: key.map(str::to_owned),
            models: vec![model("new")],
        };
        let same = "https://api.example.com/v1";
        let moved = "https://other.example.com/v1";

        let (provider, key) = draft_connection(&state, draft(Some("acme"), same, None))
            .await
            .unwrap();
        assert_eq!((key.as_str(), provider.has_api_key), ("saved-key", true));
        assert_eq!(provider.models[0].id, "new");

        let (provider, key) = draft_connection(&state, draft(Some("acme"), moved, Some("typed")))
            .await
            .unwrap();
        assert_eq!((provider.base_url.as_str(), key.as_str()), (moved, "typed"));

        let refused = draft_connection(&state, draft(Some("acme"), moved, None)).await;
        assert_eq!(refused.unwrap_err(), providers::NEW_ENDPOINT_KEY);
        assert!(draft_connection(&state, draft(Some("gone"), same, None)).await.is_err());
        let (_, key) = draft_connection(&state, draft(None, same, None)).await.unwrap();
        assert_eq!(key, "");
        // Testing never changes what is saved.
        let kept = state.database().unwrap().provider("acme").unwrap().unwrap();
        assert_eq!((kept.models[0].id.as_str(), kept.verified), ("old", true));
    }
}
