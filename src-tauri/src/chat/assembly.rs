//! Shared turn construction for preflight, resumed turns and new sends.
use super::*;

/// One assembled chat turn: everything the model will see, rendered exactly
/// once so send and preflight counting cannot drift apart.
pub struct TurnPlan {
    pub supports_images: bool,
    pub preset: crate::presets::Preset,
    pub tools: Vec<crate::connectors::AgentTool>,
    /// Frozen model-visible tool schemas (stable bytes for prompt cache).
    pub tool_definitions: Vec<Value>,
    pub tool_notice: Option<String>,
    pub(super) workspace_path: String,
    pub(super) goal: Option<crate::task_goal::Goal>,
    /// Injections logged as context_injection events; only kinds listed in
    /// `prompt::VOLATILE_KINDS` actually reach the model on the user draft.
    pub injections: Vec<(String, String)>,
    pub(super) ranked_facts: bool,
    pub(super) recalled: Vec<crate::retrieval::recall::Item>,
    pub skill_instructions: String,
    /// The workspace's published instruction files (AGENTS.md chain).
    pub project_instructions: String,
    pub ptc_sdk: Option<String>,
    pub preferences: crate::store::Preferences,
    /// Replayed conversation history without the current draft message.
    pub history: Vec<Value>,
    pub draft_message: Value,
    pub backend: Backend,
    pub selection: crate::providers::ModelSelection,
    pub access_mode: crate::permissions::AccessMode,
    pub context_length: u32,
    /// Turns that were left out for a smaller model are replayed again.
    pub reopened: bool,
}

fn add_tool_notice(notice: &mut Option<String>, next: String) {
    if let Some(existing) = notice {
        existing.push(' ');
        existing.push_str(&next);
    } else {
        *notice = Some(next);
    }
}

pub(super) fn append_workspace_tools(
    tools: &mut Vec<crate::connectors::AgentTool>,
    path: &str,
    minimal: bool,
    database: &std::path::Path,
) -> Option<String> {
    let workspace = match crate::workspace::Workspace::open(path) {
        Ok(workspace) => workspace,
        Err(_) if path.trim().is_empty() => return Some(
            "Workspace Files was skipped because this conversation has no workspace. Select a project or choose a folder in Tools to use workspace files.".into(),
        ),
        Err(error) => return Some(format!(
            "Workspace Files was skipped because its folder is unavailable: {error}. Choose another project or folder in Tools to use workspace files."
        )),
    };
    let mut workspace_tools =
        std::sync::Arc::new(workspace.with_permission_store(database)).tools();
    if minimal {
        workspace_tools.retain(|tool| {
            crate::presets::minimal_workspace_tools().contains(&tool.tool.name.as_str())
        });
    }
    tools.extend(workspace_tools);
    None
}

pub(crate) async fn direct_api_backend(
    state: &AppState,
    selection: &crate::providers::ModelSelection,
) -> Result<(Backend, bool), String> {
    let Some(provider_id) = selection.provider_id.as_deref() else {
        return Err(crate::inference::API_ONLY_HARNESS_ERROR.into());
    };
    let provider = state.database()?.provider(provider_id)?.ok_or(
        "The selected provider was deleted. Choose another provider before sending a message.",
    )?;
    if crate::providers::is_subscription_format(&provider.api_format) {
        return Err(crate::inference::API_ONLY_HARNESS_ERROR.into());
    }
    if !provider.verified {
        return Err(
            "Test the selected provider connection successfully before sending a message.".into(),
        );
    }
    let model = provider
        .models
        .iter()
        .find(|model| model.id == selection.model_id)
        .ok_or(
            "Configure the selected remote model's context capacity before sending a message.",
        )?;
    let supports_images = model.supports_images;
    if provider.api_format != crate::providers::OPENAI_CHAT_COMPLETIONS
        && provider.api_format != crate::providers::OPENAI_RESPONSES
        && provider.api_format != crate::providers::FREETOKEN_OPENAI_COMPAT
        && provider.api_format != crate::providers::CLAUDE_MESSAGES
    {
        return Err("This provider format is not supported by the current chat adapter.".into());
    }
    let key = crate::providers::resolve_api_key(
        &provider,
        state
            .vault
            .open_blocking(&crate::providers::credential_id(provider_id))
            .await?,
    )?;
    Ok((Backend::openai(&provider, key, model)?, supports_images))
}

/// Assemble the exact payload components for one turn of `conversation_id`.
#[cfg(test)]
pub(crate) async fn assemble_turn(
    state: &AppState,
    conversation_id: &str,
    content: &str,
    connector_ids: Vec<String>,
    connector_tools: Option<Vec<crate::connectors::ToolSelection>>,
    new_chat_preset: Option<&str>,
    reasoning_override: Option<crate::store::ReasoningMode>,
) -> Result<TurnPlan, String> {
    assemble_turn_for_task(
        state,
        conversation_id,
        content,
        connector_ids,
        connector_tools,
        TurnOptions {
            new_chat_preset,
            reasoning_override,
            ..Default::default()
        },
    )
    .await
}

#[derive(Default)]
pub(super) struct TurnOptions<'a> {
    pub(super) restore_connectors: bool,
    pub(super) new_chat_preset: Option<&'a str>,
    pub(super) draft_workspace: Option<String>,
    pub(super) reasoning_override: Option<crate::store::ReasoningMode>,
    pub(super) plan_mode: bool,
    pub(super) resumed_task: Option<&'a crate::research_tasks::ResearchTask>,
    pub(super) retry_failed_round: bool,
}

/// A draft without a conversation ID uses its own project and starts with no history.
pub(super) async fn assemble_turn_for_task(
    state: &AppState,
    conversation_id: &str,
    content: &str,
    connector_ids: Vec<String>,
    connector_tools: Option<Vec<crate::connectors::ToolSelection>>,
    options: TurnOptions<'_>,
) -> Result<TurnPlan, String> {
    let (exists, preset_id, inline_hint, workflow_hint) = {
        let store = state.database()?;
        let exists = !conversation_id.is_empty() && store.conversation_exists(conversation_id)?;
        // Preflight and internal callers also enter here without going through send_message.
        if exists
            && crate::external_harnesses::effective_instance(&store, conversation_id)?
                != crate::external_harnesses::HarnessKind::Native.id()
        {
            return Err("Connected agents manage their own tools and context.".into());
        }
        let preset_id = match options.new_chat_preset.filter(|_| !exists) {
            Some(id) => id.to_string(),
            None => store
                .conversation_preset(conversation_id)
                .unwrap_or_else(|_| crate::presets::STANDARD.to_string()),
        };
        (
            exists,
            preset_id,
            crate::knowledge::inline_guidance(&store, conversation_id, content),
            crate::knowledge::workflow_guidance(content),
        )
    };
    let workspace_path = if let Some(path) = options.draft_workspace {
        path
    } else {
        let store = state.database()?;
        crate::workspace_ui::task_workspace(&store, conversation_id)?
            .unwrap_or(store.workspace_path()?)
    };
    let resumed_task = options.resumed_task;
    if let Some(workspace) = resumed_task.and_then(|task| task.context.workspace.as_ref()) {
        workspace.verify(std::path::Path::new(&workspace_path))?;
    }
    let mut connector_ids = connector_ids;
    // Runtime preset intersects the requested sources (config patch, no fork).
    let preset = crate::presets::get(&preset_id)?;
    // Global capability kills gate tool families below. A corrupt
    // capabilities.disabled setting resolves closed: gated families are
    // dropped with a visible notice rather than silently enabled.
    let capability_policy = {
        let store = state.database()?;
        crate::capabilities::ToolPolicy::resolve(&store)
    };
    let use_daytona = connector_ids.iter().any(|id| id == "__daytona")
        && preset.sources.iter().any(|source| source == "__daytona");
    connector_ids.retain(|id| id != "__daytona");
    let use_workspace = connector_ids.iter().any(|id| id == "__workspace")
        && preset.sources.iter().any(|source| source == "__workspace");
    let saved_goal = resumed_task.and_then(|task| task.context.goal.as_ref());
    let requested_goal = crate::task_goal::requested_path(content);
    let (goal, goal_text) = if let Some(path) =
        saved_goal.map(|goal| goal.path.as_str()).or(requested_goal)
    {
        if !use_workspace || capability_policy.denial("workspace_files").is_some() {
            return Err(
                "Enable Workspace files for this thread before opening a goal file.".into(),
            );
        }
        let relative = crate::task_goal::relative_path(&workspace_path, path)?;
        crate::permission_rules::check_selected_file_read(
            &*state.database()?,
            std::path::Path::new(&workspace_path),
            relative,
        )?;
        let (loaded, text) = crate::task_goal::read(&workspace_path, relative)?;
        if let Some(saved) = saved_goal {
            if saved.sha256 != loaded.sha256 {
                return Err("The goal file changed. Start a new /goal request to review the updated requirements.".into());
            }
            (Some(saved.clone()), None)
        } else {
            (Some(loaded), Some(text))
        }
    } else {
        (None, None)
    };
    let coding_surface = use_workspace && (goal.is_some() || preset.id == crate::presets::CODING);
    let mentioned_files_hint =
        if use_workspace && capability_policy.denial("workspace_files").is_none() {
            let store = state.database()?;
            crate::knowledge::mentioned_files_guidance(&store, &workspace_path, content)
        } else {
            None
        };
    let use_execution = connector_ids.iter().any(|id| id == "__execution")
        && preset.sources.iter().any(|source| source == "__execution");
    connector_ids.retain(|id| id != "__execution");
    connector_ids.retain(|id| id != "__workspace");
    let use_browser = connector_ids.iter().any(|id| id == "__browser")
        && preset.sources.iter().any(|id| id == "__browser");
    let use_computer = connector_ids.iter().any(|id| id == "__computer")
        && preset.sources.iter().any(|id| id == "__computer");
    // Chosen for a thread by the person, so no second switch is needed.
    let use_device = connector_ids.iter().any(|id| id == "__device")
        && preset.sources.iter().any(|id| id == "__device");
    connector_ids.retain(|id| id != "__browser" && id != "__computer" && id != "__device");
    if !preset.mcp {
        connector_ids.clear();
    }
    let connector_tools = if preset.mcp {
        connector_tools.unwrap_or_default()
    } else {
        Vec::new()
    };
    let (mut tools, unavailable_connectors) = if preset.mcp {
        if options.restore_connectors {
            crate::connectors::restore_connections(state, Some((&connector_ids, &connector_tools)))
                .await?;
        }
        let hub = state.connectors.lock().await;
        hub.tools_for_turn(&connector_ids, &connector_tools)?
    } else {
        (Vec::new(), Vec::new())
    };
    let mut tool_notice = if unavailable_connectors.is_empty() {
        None
    } else {
        Some(format!("Unavailable for this reply: {}. Chat can continue. Connect these services in Connectors if your request needs them, or deselect them in Tools.", unavailable_connectors.join(", ")))
    };
    if let Some(reason) = capability_policy.denial("mcp_resources_prompts") {
        let before = tools.len();
        tools.retain(|tool| !tool.is_mcp_protocol());
        if tools.len() != before {
            add_tool_notice(&mut tool_notice, reason);
        }
    }
    if use_workspace {
        if let Some(reason) = capability_policy.denial("workspace_files") {
            add_tool_notice(&mut tool_notice, reason);
        } else if let Some(notice) = append_workspace_tools(
            &mut tools,
            &workspace_path,
            preset.id == crate::presets::MINIMAL,
            &state.db_path,
        ) {
            add_tool_notice(&mut tool_notice, notice);
        } else if preset.id != crate::presets::MINIMAL {
            let (set, missing) = crate::repositories::Repositories::open(
                &*state.database()?,
                &state.db_path,
                conversation_id,
                &workspace_path,
            )?;
            if let Some(set) = set {
                tools.extend(set.tools());
            }
            if !missing.is_empty() {
                add_tool_notice(&mut tool_notice, format!(
                    "These repositories were skipped because their folders are unavailable: {}.", missing.join(", ")
                ));
            }
        }
    }
    if use_daytona {
        if let Some(reason) = capability_policy.denial("cloud_execution") {
            add_tool_notice(&mut tool_notice, reason);
        }
        // Historical cloud records stay in the journal. This turn does not start one.
        let _ = crate::local_only::cloud_execution_allowed();
        add_tool_notice(
            &mut tool_notice,
            "Cloud execution is unavailable. Historical cloud records stay readable; this turn will not start a cloud sandbox.".into(),
        );
    }
    let mut local_execution = None;
    if use_execution {
        if let Some(reason) = capability_policy.denial("local_execution") {
            add_tool_notice(&mut tool_notice, reason);
        } else {
            let (config, path) = {
                let store = state.database()?;
                (store.execution_config()?, workspace_path.clone())
            };
            match crate::execution::LocalExecution::new(config, &path) {
                Ok(execution) => {
                    let exec = std::sync::Arc::new(execution);
                    if preset.id != crate::presets::MINIMAL && exec.code_available() && !preset.harness.iter().any(|name| name == "run_code") { tools.push(exec.clone().tool()); }
                    if preset.id != crate::presets::MINIMAL && exec.command_available() {
                        tools.push(exec.clone().command_tool());
                        if crate::package_install::available(&*state.database()?) {
                            tools.push(crate::package_install::tool(exec.clone()));
                        }
                    }
                    local_execution = Some(exec);
                }
                Err(_) if path.trim().is_empty() => add_tool_notice(
                    &mut tool_notice,
                    "Local code was skipped because this conversation has no workspace. Select a project or choose a folder in Tools to enable it.".into(),
                ),
                Err(error) => add_tool_notice(
                    &mut tool_notice,
                    format!("Local code was skipped because it is unavailable: {error}. Choose another project or folder in Tools to enable it."),
                ),
            }
        }
    }
    let selected_skills = if preset.skills {
        state.database()?.active_skills()?
    } else {
        Vec::new()
    };
    let active_skills = if let Some(reason) = capability_policy.denial("skills_reader") {
        if !selected_skills.is_empty() {
            add_tool_notice(&mut tool_notice, reason);
        }
        Vec::new()
    } else {
        selected_skills
    };
    let plugin_rules = if preset.skills {
        crate::plugin_bundles::rules(&*state.database()?)?
    } else {
        String::new()
    };
    let skill_instructions = {
        let skills = state.skills.lock().await;
        let (instructions, reader) =
            skills.instructions_and_reader(&active_skills, preset.skills)?;
        if let Some(reader) = reader {
            tools.push(reader);
        }
        instructions + &plugin_rules + &crate::enterprise::library::instructions()
    };
    // The workspace's own instruction files are project rules the agent must
    // follow. They are read from the workspace, not from the user, so they
    // never grant access — they only say how work is done here.
    let project_instructions = if workspace_path.is_empty() {
        String::new()
    } else {
        let chain = crate::instructions::chain(std::path::Path::new(&workspace_path));
        let record = chain.record();
        // Live reload: when the published rules changed since the last turn,
        // the new chain is in the frozen prefix and the delta rides on the
        // draft so the model knows the rules moved under it.
        let key = format!("instructions.chain.{conversation_id}");
        let previous = state
            .database()?
            .setting::<crate::instructions::ChainRecord>(&key)
            .unwrap_or_default();
        let delta = crate::instructions::diff_record(&previous, &chain);
        if !delta.is_empty() && !previous.files.is_empty() {
            add_tool_notice(&mut tool_notice, delta.describe());
        }
        let _ = state.database()?.save_setting(&key, &record);
        chain.render()
    };
    let execution_config = state.database()?.execution_config()?;
    // Saved choices for this project and this provider. Nothing is shared by
    // default, and a connected agent never reaches this function.
    let (shares, offer_code_search) = {
        let store = state.database()?;
        let selection = if exists {
            store.conversation_model(conversation_id)?.0
        } else {
            store.preferred_model()?
        };
        let provider = selection.provider_id.as_deref();
        (
            crate::retrieval::sharing::shares(&store, &workspace_path, provider),
            crate::retrieval::tool::offered(&store, &workspace_path, provider),
        )
    };
    // Standard sends no saved facts by itself. There, turning on ranked recall
    // for this provider is the choice that allows them.
    let recalls = preset.id == crate::presets::STANDARD
        || preset.harness.iter().any(|alias| alias == "memory_recall");
    let shares = crate::retrieval::sharing::Shares {
        facts: shares.facts && recalls,
        summaries: shares.summaries && recalls,
        notes: shares.notes && preset.id != crate::presets::MINIMAL,
        ..shares
    };
    let mut optional = Vec::new();
    let mut selected_documents = std::collections::HashSet::new();
    let mut git_available: Option<bool> = None;
    for alias in &preset.harness {
        if crate::git_tools::owns(alias)
            && !*git_available.get_or_insert_with(crate::git_tools::available)
        {
            let notice="Git tools were skipped because Git is unavailable. Install Git or configure PATH to enable repository operations.";
            if !tool_notice.as_deref().unwrap_or("").contains(notice) {
                add_tool_notice(&mut tool_notice, notice.into());
            }
            continue;
        }
        if alias == "workspace_open_preview"
            && (!execution_config.bash.enabled
                || capability_policy.denial("workspace_files").is_some())
        {
            continue;
        }
        if matches!(
            alias.as_str(),
            "process_start"
                | "process_poll"
                | "process_write"
                | "process_stop"
                | "check_run"
                | "check_report"
        ) {
            let shell_ready = local_execution
                .as_ref()
                .is_some_and(|execution| execution.command_available());
            if !shell_ready
                && (matches!(
                    alias.as_str(),
                    "process_start" | "process_write" | "check_run"
                ) || !state
                    .processes
                    .has_owned(conversation_id, &workspace_path)?)
            {
                continue;
            }
        }
        if matches!(alias.as_str(), "terminal_create" | "terminal_send")
            && (!execution_config.bash.enabled || execution_config.bash_path.is_empty())
        {
            continue;
        }
        if !crate::presets::harness_source_allowed(alias, use_workspace, use_execution) {
            continue;
        }
        if alias == crate::retrieval::tool::ALIAS && !offer_code_search {
            continue;
        }
        if let Some(reason) = capability_policy.denial_for_alias(alias) {
            add_tool_notice(&mut tool_notice, reason);
            continue;
        }
        if !tools.iter().any(|tool| &tool.alias == alias) {
            let mut tool = if alias == "run_code" {
                let Some(execution) = local_execution
                    .as_ref()
                    .filter(|execution| execution.code_available())
                else {
                    continue;
                };
                let mut tool = execution.clone().tool();
                tool.alias = alias.clone();
                tool
            } else {
                crate::connectors::AgentTool::harness(alias)?
            };
            crate::development_tools::configure_tool(&mut tool, &*state.database()?)?;
            if matches!(
                alias.as_str(),
                "terminal_create"
                    | "terminal_send"
                    | "process_start"
                    | "process_write"
                    | "process_stop"
                    | "check_run"
                    | "shell_run"
                    | "workspace_open_preview"
            ) && execution_config.bash.always_ask
            {
                tool.tool.input_schema["x-lmcode-always-ask"] = json!(true);
            }
            if crate::development_tools::execution_tool(alias) {
                if !execution_config.bash.enabled {
                    continue;
                }
                if execution_config.bash.always_ask {
                    tool.tool.input_schema["x-lmcode-always-ask"] = json!(true);
                }
            }
            tools.push(tool);
        }
    }
    tools.extend(crate::enterprise::library::tool());
    // User-authored plugin tools. A plugin runs with the user's privileges,
    // so it is gated behind the same capability as shell execution and it
    // always asks for approval.
    if capability_policy.denial("local_execution").is_none() {
        for spec in crate::plugins::registry(&crate::plugins::plugin_root(&state.data_dir)) {
            if tools.iter().any(|tool| tool.alias == spec.name) {
                continue;
            }
            let mut tool = crate::connectors::AgentTool::plugin(spec);
            tool.tool.input_schema["x-lmcode-always-ask"] = json!(true);
            tools.push(tool);
        }
    }
    if use_browser || use_computer || use_device {
        let config = crate::automation::load(&*state.database()?)?;
        let executor = std::sync::Arc::new(crate::automation::Executor {
            manager: state.automation.clone(),
            config: config.clone(),
            node_path: state.database()?.execution_config()?.node_path,
            conversation_id: conversation_id.into(),
            data_dir: state.data_dir.clone(),
        });
        for (selected, enabled, computer) in [
            (use_browser, config.browser_enabled, false),
            (use_computer, config.computer_enabled, true),
        ] {
            if !selected {
                continue;
            }
            if !enabled {
                add_tool_notice(
                    &mut tool_notice,
                    format!(
                        "{} use is disabled. Enable it in {} use settings.",
                        if computer { "Computer" } else { "Browser" },
                        if computer { "Computer" } else { "Browser" }
                    ),
                );
                continue;
            }
            let definitions = if computer {
                Vec::new()
            } else {
                crate::automation::browser_tools()
            };
            tools.extend(definitions.into_iter().map(|tool| {
                crate::connectors::AgentTool::automation(executor.clone(), tool, if computer { "Computer" } else { "Browser" })
            }));
        }
        if use_device {
            tools.extend(crate::devices::agent::tools().into_iter().map(|tool| {
                crate::connectors::AgentTool::automation(executor.clone(), tool, "Device")
            }));
        }
    }
    if tools.len() > crate::tool_discovery::MAX_CATALOG {
        return Err("Authorized catalog exceeds4096 tools; narrow the selected sources.".into());
    }
    let (selection, selection_required) = if exists {
        state.database()?.conversation_model(conversation_id)?
    } else {
        (state.database()?.preferred_model()?, false)
    };
    if selection_required {
        return Err("This conversation needs another provider selection before it can continue. Its history is preserved.".into());
    }
    let draft_content = crate::attachments::model_content(content.trim())?;
    let mut query = draft_content
        .as_str()
        .or_else(|| draft_content[0]["text"].as_str())
        .unwrap_or("")
        .to_owned();
    if exists && crate::retrieval::recall::follow_up(&query) {
        let store = state.database()?;
        if let Some(topic) = store
            .previous_topic(conversation_id)?
            .or(store.goal(conversation_id)?)
        {
            query = format!("{query} {topic}");
        }
    }
    let (backend, supports_images) = direct_api_backend(state, &selection).await?;
    if use_computer && !supports_images && tools.iter().any(|tool| tool.connector == "Computer") {
        return Err("Computer use requires a model with image input. Select an API model with image support, or deselect Computer use in Tools.".into());
    }
    let context_length = backend.context_capacity();
    let access_mode = if exists {
        state
            .database()?
            .conversation_tools(conversation_id)?
            .access_mode
    } else {
        crate::permissions::AccessMode::default()
    };
    // Volatile injections ride on the current user draft so strict templates see
    // one leading system message and the prompt cache keeps the frozen prefix.
    let mut injections: Vec<(String, String)> = Vec::new();
    if !workspace_path.is_empty() && preset.id != crate::presets::MINIMAL {
        let mut indexes =
            crate::document_index::load_all_indexes(&*state.database()?).unwrap_or_default();
        let index = std::fs::canonicalize(&workspace_path)
            .ok()
            .and_then(|root| indexes.remove(root.to_str()?))
            .filter(|index| index.enabled)
            .and_then(|index| {
                crate::document_index::authorized(state, &workspace_path, index).ok()
            });
        if let Some(index) = index {
            let root = workspace_path.clone();
            selected_documents = index
                .paths
                .iter()
                .map(|path| std::path::Path::new(&root).join(path))
                .collect();
            let query = query.clone();
            if let Ok(Ok(hits)) = tokio::task::spawn_blocking(move || {
                crate::document_index::retrieve_from_index(index, &root, &query)
            })
            .await
            {
                optional.extend(hits.into_iter().map(crate::retrieval::recall::document));
            }
        }
    }

    if let Some(notice) = &tool_notice {
        injections.push(("unavailable_tools".into(), format!("{notice} Do not claim to have used these unavailable services. If you cannot fulfill the request with the available tools, explain what is missing.")));
    }
    // Groups the preset can offer but this conversation left unselected stay
    // reachable through the Tools panel — name them so the model tells the
    // user to turn them on rather than claiming the capability is absent.
    let mut disabled_sources: Vec<&str> = Vec::new();
    let offered = |id: &str| preset.sources.iter().any(|source| source == id);
    if offered("__workspace")
        && !use_workspace
        && capability_policy.denial("workspace_files").is_none()
    {
        disabled_sources.push("Workspace files (read/write/edit files)");
    }
    if offered("__execution")
        && !use_execution
        && capability_policy.denial("local_execution").is_none()
    {
        disabled_sources.push("Execution (shell)");
    }
    if offered("__browser") && !use_browser {
        disabled_sources.push("Browser automation (website navigation and interaction)");
    }
    if offered("__computer") && !use_computer {
        disabled_sources.push("Computer");
    }
    if !disabled_sources.is_empty() {
        injections.push(("disabled_sources".into(), format!("Available but turned off for this conversation: {}. If the task needs them, tell the user to enable them in the Tools panel instead of claiming you lack the capability.", disabled_sources.join(", "))));
    }
    if preset.harness.iter().any(|alias| alias == "memory_recall") {
        if let Ok(store) = state.database() {
            if !shares.facts {
                optional.extend(
                    crate::retrieval::recall::recent(&store, &workspace_path).unwrap_or_default(),
                );
            }
            if let Ok(todos) = store.todos(conversation_id) {
                if let Ok(goal) = store.goal(conversation_id) {
                    let todo_tools: Vec<&str> = ["todo_write", "todo_add", "todo_update"]
                        .into_iter()
                        .filter(|alias| tools.iter().any(|tool| tool.alias.as_str() == *alias))
                        .collect();
                    if let Some(line) =
                        crate::plans::summary_line(&todos, goal.as_deref(), &todo_tools)
                    {
                        injections.push(("plan".into(), line));
                    }
                }
            }
        }
    }
    let mut reopened = false;
    let (preferences, mut history) = {
        let (mut preferences, checkpoint, cached_history, raw_messages, raw_contents, notes) = {
            let store = state.database()?;
            let preferences = store.preferences()?;
            if exists {
                reopened = store
                    .compaction_window(conversation_id)?
                    .is_some_and(|window| context_length > window);
                let (checkpoint, cached) = if reopened {
                    (None, None)
                } else {
                    (
                        store.compaction(conversation_id)?,
                        store
                            .cached_model_history(conversation_id)?
                            .filter(|history| !crate::retrieval::recall::legacy_history(history)),
                    )
                };
                let (msgs, contents, notes) = if cached.is_none() {
                    (
                        store.messages(conversation_id)?,
                        store.model_contents(conversation_id)?,
                        crate::provider_hub::handoff::work_notes(&store, conversation_id)?,
                    )
                } else {
                    Default::default()
                };
                (preferences, checkpoint, cached, msgs, contents, notes)
            } else {
                (preferences, None, None, Vec::new(), Default::default(), Default::default())
            }
        };
        if let Some(mode) = options.reasoning_override {
            preferences.reasoning_mode = mode;
        }
        backend.prepare_preferences(&mut preferences)?;
        let mut history = Vec::new();
        if exists {
            history = match cached_history {
                Some(history) => history,
                None => crate::history::model_history_with_notes(
                    &raw_messages,
                    checkpoint
                        .as_ref()
                        .map(|checkpoint| (checkpoint.cutoff, checkpoint.artifact_id.as_str())),
                    &raw_contents,
                    &notes,
                )?,
            };
            if let Some(checkpoint) = checkpoint {
                crate::compaction::restore_handoff(
                    &*state.database()?,
                    conversation_id,
                    &checkpoint.artifact_id,
                    &mut history,
                )?;
            }
        }
        crate::automation::remove_model_images(&mut history);
        // Image metadata is optional on API model listings. Forward validated
        // user attachments and let the endpoint report unsupported modalities.
        // Only automatic screenshots require explicit image support.
        (preferences, history)
    };
    if selection.provider_id.is_some() {
        injections.push(("model_capabilities".into(),format!("Model capability metadata (reported/configured support is not independent verification): {}",backend.capability_report())));
    }
    if supports_images {
        crate::automation::add_model_images(&mut history, &*state.database()?, conversation_id)?;
    }
    let tool_schemas_suppressed = false;
    // Same resolved policy as tool assembly: unreadable settings mean no clock.
    let system_time_enabled =
        preset.system_time && capability_policy.denial("system_time").is_none();
    let system_time_on = if backend.supports_tools() {
        system_time_enabled
    } else {
        false
    };
    if system_time_enabled {
        // Small models cannot infer "today" and rarely call the clock tool
        // unprompted; ground date-sensitive questions directly. Rides on the
        // user draft, so the frozen cache prefix is untouched.
        injections.push((
            "system_time".into(),
            format!(
                "Current local date and time: {}.",
                chrono::Local::now().format("%A, %d %B %Y, %H:%M (%:z)")
            ),
        ));
    }
    if backend.supports_tools() {
        if system_time_on
            && !tool_schemas_suppressed
            && !tools.iter().any(|tool| tool.alias == "system_time")
        {
            tools.push(crate::connectors::AgentTool::system_time());
        }
    } else {
        if !tools.is_empty() {
            add_tool_notice(&mut tool_notice, "This model supports text replies only. Tools are unavailable for this reply; choose a tool-capable model to use them.".into());
        }
        crate::presets::apply_tool_support(&mut tools, false);
    }
    if preferences.reasoning_mode == crate::store::ReasoningMode::Quick {
        tools.retain(|tool| {
            tool.connector != "Harness" || !quick_omits_harness(&tool.alias, content)
        });
    }
    if let Some(hint) = inline_hint {
        injections.push(("knowledge_intent".into(), hint));
    }
    if let Some(hint) = workflow_hint {
        injections.push(("workflow_command".into(), hint));
    }
    if let Some(hint) = mentioned_files_hint {
        injections.push(("mentioned_files".into(), hint));
    }
    if goal.is_some() {
        tools.retain(|tool| {
            !matches!(
                tool.alias.as_str(),
                "worktree_enter" | "worktree_exit" | "session_move"
            )
        });
        if backend.supports_tools() {
            for alias in ["goal_status", "goal_update"] {
                tools.push(crate::connectors::AgentTool::harness(alias)?);
            }
        }
    }
    // Only a readable rule set can prove that an alias is unusable. If
    // settings are corrupt, dispatch retains its existing audited refusal.
    let rules = crate::permission_rules::load_checked(&*state.database()?).ok();
    let compact_workspace =
        use_workspace && (coding_surface || preset.id == crate::presets::STANDARD);
    let discovery =
        crate::tool_discovery::attach_for_turn(&mut tools, compact_workspace, rules.as_ref())?;
    let compact_coding_catalog = compact_workspace && discovery;
    if discovery && offer_code_search && options.restore_connectors && !options.retry_failed_round {
        crate::tool_discovery::warm(state, &tools);
    }
    let offers = |alias: &str| tools.iter().any(|tool| tool.alias == alias);
    if tools.iter().any(|tool| tool.is_package_install()) {
        injections.push(("system_install".into(), "For system package installs use local_install_package (via tool_search if deferred). Never request passwords, invoke sudo or pkexec, or bypass a denied or failed installation.".into()));
    }
    if coding_surface {
        let scope = if use_execution {
            let mut scope = format!("Shell timeout: {}s.", execution_config.bash.timeout_seconds);
            if offers("process_start") {
                scope.push_str(" Use process_start for longer jobs.");
            }
            if offers("shell_run") {
                scope.push_str(" shell_run.timeout_secs is wait-only.");
            }
            if offers("verification_run") && offers("verification_report") {
                scope.push_str(" Run goal gates via verification_run (cwd '.') and poll verification_report with wait_ms.");
            }
            scope
        } else {
            "Local execution is off.".into()
        };
        injections.push((
            "workspace_context".into(),
            format!("Workspace: {workspace_path} (use relative paths). {scope}"),
        ));
    }
    if let Some(goal) = &goal {
        let details = if let Some(text) = goal_text.as_deref() {
            format!("\n\n{text}")
        } else {
            String::new()
        };
        let inspect = if offers("goal_status") {
            " Use goal_status to inspect saved criteria."
        } else {
            ""
        };
        let update = if offers("goal_update") {
            " Use goal_update to record evidence or blockers."
        } else {
            ""
        };
        injections.push(("goal_file".into(), format!(
            "The user selected the goal file {} (SHA-256 {}).{inspect}{update} Continue independent work through the pending criteria. The goal applies to the selected workspace under its current permissions.{details}", goal.path, goal.sha256
        )));
    }
    if let Some(guidance) = crate::authoring::task_hint(
        goal_text.as_deref().unwrap_or(content),
        &tools.iter().map(|t| t.alias.as_str()).collect::<Vec<_>>(),
    ) {
        injections.push(("development_task".into(), guidance));
    }
    if discovery {
        injections.push((
            "tool_discovery".into(),
            crate::tool_discovery::GUIDANCE.into(),
        ));
    } else if tools.len() > crate::tool_discovery::MAX_ADVERTISED {
        let notice = format!("A saved permission rule disables tool discovery. {} of {} tools can be advertised directly. Narrow the selected tools to expose a missing tool.", crate::tool_discovery::MAX_ADVERTISED, tools.len());
        add_tool_notice(&mut tool_notice, notice.clone());
        injections.push(("unavailable_tools".into(), notice));
    }
    let use_ptc = preset.id == crate::presets::CODE && offers("ptc_run");
    crate::prompt::sort_tools_by_alias(&mut tools);
    let advertised =
        crate::tool_discovery::advertised_for_turn(tools.iter(), compact_coding_catalog);
    let ptc_sdk = use_ptc.then(|| {
        let aliases = advertised
            .iter()
            .map(|tool| tool.alias.clone())
            .collect::<Vec<_>>();
        crate::presets::ts_sdk(&aliases)
    });
    let selection_hash = {
        let tools_value = if exists {
            serde_json::to_value(state.database()?.conversation_tools(conversation_id)?)
                .unwrap_or(Value::Null)
        } else {
            json!({"sources": connector_ids, "tools": connector_tools})
        };
        let skills = if exists {
            state.database()?.active_skills().unwrap_or_default()
        } else {
            Vec::new()
        };
        crate::prompt::selection_hash(
            &preset.id,
            &tools_value,
            &skills,
            system_time_on,
            tool_schemas_suppressed,
        )
    };
    let tool_definitions = advertised
        .into_iter()
        .map(crate::connectors::AgentTool::definition)
        .collect();
    let mut plan = TurnPlan {
        supports_images,
        preset,
        tools,
        tool_definitions,
        tool_notice,
        workspace_path,
        goal,
        injections,
        recalled: Vec::new(),
        ranked_facts: shares.facts,
        skill_instructions,
        project_instructions,
        ptc_sdk,
        preferences,
        history,
        draft_message: json!({"role": "user", "content": draft_content}),
        backend,
        selection,
        access_mode,
        context_length,
        reopened,
    };
    inject_plan_mode(&mut plan, options.plan_mode, rules.as_ref());
    if !options.retry_failed_round {
        recall_into(
            state,
            &mut plan,
            shares,
            &query,
            &selected_documents,
            optional,
        )
        .await?;
    }
    if !options.retry_failed_round && exists {
        let aliases = plan
            .tools
            .iter()
            .map(|tool| tool.alias.as_str())
            .collect::<Vec<_>>()
            .join(",");
        freeze_tool_catalog_for_turn(
            &*state.database()?,
            conversation_id,
            format!("{selection_hash}:{aliases}"),
            &plan.tool_definitions,
        )?;
    }
    Ok(plan)
}

/// Add the saved context this project shares with this provider, in whatever
/// room the finished turn leaves. Required content is never displaced, and
/// optional content alone never makes a turn too large.
///
/// Boxed in its own frame, so the turn's future does not grow with it.
fn recall_into<'a>(
    state: &'a AppState,
    plan: &'a mut TurnPlan,
    shares: crate::retrieval::sharing::Shares,
    content: &'a str,
    selected: &'a std::collections::HashSet<std::path::PathBuf>,
    optional: Vec<crate::retrieval::recall::Item>,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
    Box::pin(recall_turn(
        state, plan, shares, content, selected, optional,
    ))
}
async fn recall_turn(
    state: &AppState,
    plan: &mut TurnPlan,
    shares: crate::retrieval::sharing::Shares,
    content: &str,
    selected: &std::collections::HashSet<std::path::PathBuf>,
    mut optional: Vec<crate::retrieval::recall::Item>,
) -> Result<(), String> {
    use crate::retrieval::recall;
    if !shares.recall() && optional.is_empty() {
        return Ok(());
    }
    async fn count(plan: &TurnPlan) -> Result<u64, String> {
        let payload = plan.backend.payload(&request_payload(
            &build_turn_messages(plan),
            &plan.tool_definitions,
            &plan.preferences,
            false,
            false,
        ))?;
        plan.backend.count_tokens(&payload).await
    }
    let Ok(baseline) = count(plan).await else {
        return Ok(());
    };
    let reserve = plan.preferences.max_tokens;
    let allowance = recall::allowance(plan.context_length, reserve, baseline);
    match recall::candidates(state, &plan.workspace_path, shares, content, selected).await {
        Ok(found) => optional.extend(found),
        Err(error) => {
            add_tool_notice(
                &mut plan.tool_notice,
                format!("Saved memory was skipped: {error}"),
            );
        }
    }
    let (mut items, mut missed) = recall::pack(recall::unseen(optional, &plan.history), allowance);
    let base = plan.injections.len();
    while !items.is_empty() {
        plan.injections.extend(recall::blocks(&items));
        let total = count(plan).await?;
        if total.saturating_sub(baseline) <= allowance
            && crate::context::validate_budget(total, reserve, plan.context_length).is_ok()
        {
            plan.recalled = items;
            break;
        }
        plan.injections.truncate(base);
        missed += usize::from(items.pop().is_some_and(|item| item.reason == "pinned"));
    }
    if missed > 0 {
        add_tool_notice(
            &mut plan.tool_notice,
            format!(
                "{missed} pinned {} not fit this message.",
                if missed == 1 { "fact did" } else { "facts did" }
            ),
        );
    }
    Ok(())
}

#[cfg(test)]
pub(super) fn freeze_tool_catalog(
    store: &crate::store::Store,
    conversation_id: &str,
    exists: bool,
    hash: String,
    tools: &mut [crate::connectors::AgentTool],
) -> Result<Vec<Value>, String> {
    let defs = crate::tool_discovery::advertised(tools.iter())
        .into_iter()
        .map(crate::connectors::AgentTool::definition)
        .collect::<Vec<_>>();
    if exists {
        freeze_tool_catalog_for_turn(store, conversation_id, hash, &defs)?;
    }
    Ok(defs)
}

fn freeze_tool_catalog_for_turn(
    store: &crate::store::Store,
    conversation_id: &str,
    hash: String,
    defs: &[Value],
) -> Result<(), String> {
    let aliases = defs
        .iter()
        .filter_map(|definition| definition["function"]["name"].as_str())
        .collect::<Vec<_>>();
    let tools_json = serde_json::to_string(defs).map_err(|error| error.to_string())?;
    let aliases_json = serde_json::to_string(&aliases).map_err(|error| error.to_string())?;
    if store.prompt_freeze(conversation_id)?.is_some_and(|freeze| {
        freeze.selection_hash == hash
            && freeze.tools_json == tools_json
            && freeze.aliases_json == aliases_json
    }) {
        return Ok(());
    }
    store.save_prompt_freeze(&crate::store::PromptFreeze {
        conversation_id: conversation_id.into(),
        selection_hash: hash,
        tools_json,
        aliases_json,
        created_at: crate::store::now(),
    })?;
    Ok(())
}

pub(super) fn frozen_system_for(plan: &TurnPlan) -> String {
    let aliases: Vec<&str> = plan.tools.iter().map(|tool| tool.alias.as_str()).collect();
    crate::prompt::frozen_system_for_project(
        &plan.preferences.system_prompt,
        &plan.skill_instructions,
        &plan.project_instructions,
        plan.ptc_sdk.as_deref(),
        &aliases,
        false, // Specifications belong to the isolated final-answer pass.
    )
}

/// Render the model-visible message list. One leading frozen system, then
/// history, then the draft with any volatile prefix. Tool schemas live on the plan.
pub(super) fn build_turn_messages(plan: &TurnPlan) -> Vec<Value> {
    let frozen = frozen_system_for(plan);
    // Only the wire payload includes retrieved text. Cache, retries and archives
    // retain the original draft plus ordinary non-retrieval instructions.
    let (optional, durable): (Vec<_>, Vec<_>) = plan
        .injections
        .iter()
        .cloned()
        .partition(|(kind, _)| crate::retrieval::recall::OPTIONAL.contains(&kind.as_str()));
    let mut messages = crate::prompt::build_turn_messages(
        &frozen,
        &plan.history,
        crate::prompt::volatile_scratchpad(&durable).as_deref(),
        &plan.draft_message,
    );
    if let Some(prefix) = crate::prompt::volatile_scratchpad(&optional) {
        messages.last_mut().unwrap()[crate::retrieval::recall::TURN_ONLY] = json!(prefix);
    }
    messages
}
