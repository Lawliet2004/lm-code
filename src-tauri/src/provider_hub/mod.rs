//! Modular Provider Hub — T3 Code-inspired multi-instance CLI/protocol provider
//! orchestration, live model discovery, Vault-backed environment secrets, and
//! in-app CLI authorization for LM Code.

pub mod acp_registry;
pub mod agent_tools;
pub mod auth;
pub mod commands;
pub mod config;
pub mod drivers;
mod edits;
pub(crate) mod handoff;
pub mod process;
pub mod registry;
pub mod runner;
pub mod shadow_home;
pub mod types;
pub mod steering;

use crate::{
    provider_hub::{
        auth::{launch_in_terminal, run_logout_command},
        config::{
            create_instance_async, load_config, remove_instance_async, resolve_instance_env_async,
            save_config, save_config_async, upsert_instance_async,
        },
        drivers::registry as driver_registry,
        process::user_home_dir,
        types::{
            is_provider_connected, visible_models_for, CreateProviderInstanceInput,
            DriverDescriptor, ProviderAuthFlowState, ProviderAuthStatus, ProviderHubConfig,
            ProviderHubSnapshot, ProviderInstanceConfig, ProviderInstanceStatus,
            ProviderInstanceTestResult, ProviderModelInfo,
        },
    },
    AppState,
};
use futures_util::future::join_all;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};

pub fn resolve_probe_cwd(state: &AppState) -> PathBuf {
    if let Ok(store) = state.database() {
        if let Ok(ws) = store.workspace_path() {
            let p = PathBuf::from(ws.trim());
            if p.is_dir() {
                return p;
            }
        }
    }
    user_home_dir()
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

/// Probe a single provider instance through its registered `ProviderDriver`,
/// merging user hidden/custom model preferences without ever injecting hardcoded
/// fallback models.
pub async fn probe_instance(
    state: &AppState,
    instance: &ProviderInstanceConfig,
    config: &ProviderHubConfig,
    probe_cwd: &Path,
) -> ProviderInstanceStatus {
    let checked_at = crate::store::now();
    let Some(driver) = driver_registry().get(instance.driver) else {
        return ProviderInstanceStatus {
            verification: None,
            instance_id: instance.id.clone(),
            driver: instance.driver,
            display_name: instance.effective_display_name().to_string(),
            enabled: instance.enabled,
            is_default: config.default_instance_id == instance.id,
            installed: false,
            resolved_path: None,
            version: None,
            protocol: instance.driver.protocol_label().to_string(),
            safety_note: String::new(),
            auth: ProviderAuthStatus {
                status: "unknown".into(),
                hint: format!("Driver '{}' is not available.", instance.driver.id()),
                ..Default::default()
            },
            models: Vec::new(),
            supported_modes: Vec::new(),
            checked_at,
            error: Some(format!("Unknown driver '{}'", instance.driver.id())),
            connected: false,
        };
    };

    let descriptor = driver.descriptor();
    let resolved_env = resolve_instance_env_async(instance, Some(state.vault.clone())).await;
    let mut probe = instance.clone();
    probe.enabled = config.should_probe(instance);
    if probe.enabled {
        drivers::codex::select_cli(&mut probe).await;
    }
    if probe.enabled && state.provider_auth.is_active(&instance.id) {
        let resolved =
            process::resolve_binary(instance.driver.default_binary(), &probe.binary_path);
        return ProviderInstanceStatus {
            verification: None,
            instance_id: instance.id.clone(),
            driver: instance.driver,
            display_name: instance.effective_display_name().to_string(),
            enabled: instance.enabled,
            is_default: config.default_instance_id == instance.id,
            installed: resolved.is_some(),
            resolved_path: resolved.map(|p| p.to_string_lossy().into_owned()),
            version: None,
            protocol: descriptor.protocol_label,
            safety_note: descriptor.safety_note,
            auth: ProviderAuthStatus {
                status: "unknown".into(),
                hint: "Sign-in in progress…".into(),
                ..Default::default()
            },
            models: Vec::new(),
            supported_modes: Vec::new(),
            checked_at,
            error: None,
            connected: false,
        };
    }
    let mut probed = driver.probe(&probe, &resolved_env, probe_cwd).await;
    if probe.enabled && !probed.installed {
        probed.auth = ProviderAuthStatus {
            status: "not_installed".into(),
            hint: if probed.auth.hint.trim().is_empty() {
                format!(
                    "Install the official `{}` CLI to connect.",
                    instance.driver.id()
                )
            } else {
                probed.auth.hint.clone()
            },
            ..Default::default()
        };
    } else if probe.enabled
        && probed.error.is_some()
        && !probed.auth.is_authenticated()
        && probed.auth.status != "unauthenticated"
    {
        probed.auth.status = "error".into();
    }
    let connected = probed.verification.is_none()
        && is_provider_connected(probe.enabled, probed.installed, &probed.auth);
    let models = visible_models_for(
        connected,
        probed.models,
        &instance.hidden_models,
        &instance.custom_models,
    );

    ProviderInstanceStatus {
        verification: probed.verification,
        instance_id: instance.id.clone(),
        driver: instance.driver,
        display_name: instance.effective_display_name().to_string(),
        enabled: instance.enabled,
        is_default: config.default_instance_id == instance.id,
        installed: probed.installed,
        resolved_path: probed
            .resolved_path
            .map(|p| p.to_string_lossy().into_owned()),
        version: probed.version,
        protocol: descriptor.protocol_label,
        safety_note: descriptor.safety_note,
        auth: probed.auth,
        models,
        supported_modes: probed.supported_modes,
        checked_at,
        error: probed.error,
        connected,
    }
}

#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum ProviderUpdate {
    Directory(ProviderHubSnapshot),
    Account(Box<ProviderInstanceStatus>),
}

/// Probe all configured provider instances concurrently.
pub async fn probe_all_instances(
    state: &AppState,
    config: &ProviderHubConfig,
) -> Vec<ProviderInstanceStatus> {
    probe_with_updates(state, config, None).await
}

async fn probe_with_updates(
    state: &AppState,
    config: &ProviderHubConfig,
    updates: Option<&tauri::ipc::Channel<ProviderUpdate>>,
) -> Vec<ProviderInstanceStatus> {
    let cwd = resolve_probe_cwd(state);
    join_all(config.instances.iter().map(|inst| async {
        let status = probe_instance(state, inst, config, &cwd).await;
        if let Some(channel) = updates {
            let _ = channel.send(ProviderUpdate::Account(Box::new(status.clone())));
        }
        status
    }))
    .await
}

fn sync_voice_harness_from_default(
    _app: &AppHandle,
    _state: &AppState,
    _config: &ProviderHubConfig,
) {
}

#[tauri::command]
pub fn list_provider_drivers() -> Vec<DriverDescriptor> {
    driver_registry().descriptors()
}

#[tauri::command]
pub async fn get_provider_hub_snapshot(
    state: State<'_, AppState>,
    updates: tauri::ipc::Channel<ProviderUpdate>,
) -> Result<ProviderHubSnapshot, String> {
    let mut config = load_config(&*state.database()?, Some(&state.vault))?;
    let drivers = driver_registry().descriptors();
    // Render the directory before launching any subprocess. Each account then
    // becomes usable as it finishes, independent of the slowest CLI.
    let _ = updates.send(ProviderUpdate::Directory(ProviderHubSnapshot {
        config: config.clone(),
        drivers: drivers.clone(),
        statuses: vec![],
        checked_at: 0,
    }));
    let mut statuses = probe_with_updates(&state, &config, Some(&updates)).await;
    config::select_initial_agent(&*state.database()?, &mut config, &mut statuses)?;
    Ok(ProviderHubSnapshot {
        config,
        drivers,
        statuses,
        checked_at: crate::store::now(),
    })
}

// Mutations return the new directory plus only the affected account. An
// unrelated installation must never delay adding, editing or removing a profile.
async fn changed_account(
    state: &AppState,
    app: &AppHandle,
    config: ProviderHubConfig,
    id: &str,
) -> Result<ProviderHubSnapshot, String> {
    sync_voice_harness_from_default(app, state, &config);
    let statuses = match config.instance(id) {
        Some(inst) => vec![probe_instance(state, inst, &config, &resolve_probe_cwd(state)).await],
        None => vec![],
    };
    Ok(ProviderHubSnapshot {
        config,
        drivers: driver_registry().descriptors(),
        statuses,
        checked_at: crate::store::now(),
    })
}

#[tauri::command]
pub async fn save_provider_hub_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: ProviderHubConfig,
) -> Result<ProviderHubConfig, String> {
    let saved = save_config_async(&state, &config).await?;
    sync_voice_harness_from_default(&app, &state, &saved);
    Ok(saved)
}

#[tauri::command]
pub async fn create_provider_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateProviderInstanceInput,
) -> Result<ProviderHubSnapshot, String> {
    let (config, created) = create_instance_async(&state, input).await?;
    changed_account(&state, &app, config, &created.id).await
}

#[tauri::command]
pub async fn upsert_provider_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    instance: ProviderInstanceConfig,
) -> Result<ProviderHubSnapshot, String> {
    let id = instance.id.clone();
    let config = upsert_instance_async(&state, instance).await?;
    changed_account(&state, &app, config, &id).await
}

/// Start the agent of a thread while its message is still being written.
#[tauri::command]
pub async fn prepare_agent(
    state: State<'_, AppState>,
    conversation_id: Option<String>,
    project_id: Option<String>,
    agent: types::ConversationProviderOverride,
) -> Result<(), String> {
    runner::prepare_provider_turn(
        &state,
        conversation_id.as_deref(),
        project_id.as_deref(),
        &agent,
    )
    .await
}

/// The commands and skills of the agent a thread uses, for the composer's menus.
#[tauri::command]
pub async fn list_agent_commands(
    state: State<'_, AppState>,
    conversation_id: Option<String>,
    project_id: Option<String>,
    agent: types::ConversationProviderOverride,
) -> Result<Vec<commands::AgentCommand>, String> {
    runner::list_agent_commands(
        &state,
        conversation_id.as_deref(),
        project_id.as_deref(),
        &agent,
    )
    .await
}

#[tauri::command]
pub async fn remove_provider_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ProviderHubSnapshot, String> {
    state.provider_auth.cancel(Some(&app), &instance_id);
    let config = remove_instance_async(&state, &instance_id).await?;
    acp_registry::sweep(&state.data_dir, &config);
    changed_account(&state, &app, config, &instance_id).await
}

#[tauri::command]
pub async fn set_project_provider_override(
    state: State<'_, AppState>,
    project_id: String,
    instance_id: String,
    enabled: Option<bool>,
) -> Result<ProviderHubConfig, String> {
    let db_path = state.db_path.clone();
    let vault = state.vault.clone();
    tokio::task::spawn_blocking(move || {
        let store = crate::store::Store::open_secondary(&db_path)?;
        let mut cfg = load_config(&store, Some(&vault))?;
        if cfg.instance(&instance_id).is_none() {
            return Err(format!("Provider instance '{instance_id}' not found."));
        }
        let pid = project_id.trim();
        if pid.is_empty() {
            return Err("Project ID is required.".into());
        }
        match enabled {
            Some(flag) => {
                cfg.project_overrides
                    .entry(pid.to_string())
                    .or_default()
                    .insert(instance_id, flag);
            }
            None => {
                if let Some(map) = cfg.project_overrides.get_mut(pid) {
                    map.remove(&instance_id);
                }
            }
        }
        save_config(&store, Some(&vault), &cfg)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn antigravity_usage_limits(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<Vec<drivers::antigravity::QuotaWindow>, String> {
    let config = load_config(&*state.database()?, Some(&state.vault))?;
    let instance = config
        .instance(&instance_id)
        .filter(|inst| {
            inst.driver == types::ProviderDriverKind::Antigravity && config.should_probe(inst)
        })
        .ok_or("Antigravity account unavailable.")?;
    if state.provider_auth.is_active(&instance_id) {
        return Err("Sign-in in progress.".into());
    }
    let env = resolve_instance_env_async(instance, Some(state.vault.clone())).await;
    drivers::antigravity::account_quota(instance, &env).await
}

#[tauri::command]
pub async fn probe_provider_instance(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ProviderInstanceStatus, String> {
    let (cfg, inst) = {
        let store = state.database()?;
        let cfg = load_config(&store, Some(&state.vault))?;
        let inst = cfg
            .instance(&instance_id)
            .cloned()
            .ok_or_else(|| format!("Provider instance '{instance_id}' not found."))?;
        (cfg, inst)
    };
    let cwd = resolve_probe_cwd(&state);
    Ok(probe_instance(&state, &inst, &cfg, &cwd).await)
}

#[tauri::command]
pub async fn list_provider_instance_models(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<Vec<ProviderModelInfo>, String> {
    let status = probe_provider_instance(state, instance_id).await?;
    Ok(status.models)
}

#[tauri::command]
pub async fn test_provider_instance(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ProviderInstanceTestResult, String> {
    let status = probe_provider_instance(state, instance_id).await?;
    let checked = Some(status.clone());
    if !status.installed {
        return Ok(ProviderInstanceTestResult {
            status: checked,
            instance_id: status.instance_id,
            driver: status.driver,
            ok: false,
            resolved_path: None,
            version: None,
            message: format!(
                "{} CLI was not found on PATH or standard install folders.",
                status.display_name
            ),
        });
    }
    if let Some(err) = status.error {
        return Ok(ProviderInstanceTestResult {
            status: checked,
            instance_id: status.instance_id,
            driver: status.driver,
            ok: false,
            resolved_path: status.resolved_path,
            version: status.version,
            message: err,
        });
    }
    let visible_models = status.models.iter().filter(|m| !m.hidden).count();
    let ver = status.version.clone().unwrap_or_else(|| "installed".into());
    let auth_summary = status
        .auth
        .summary_label()
        .unwrap_or_else(|| status.auth.hint.clone());
    Ok(ProviderInstanceTestResult {
        status: checked,
        instance_id: status.instance_id,
        driver: status.driver,
        ok: true,
        resolved_path: status.resolved_path,
        version: status.version,
        message: if status.auth.is_authenticated() {
            format!(
                "Ready ({ver}, {} · {visible_models} model{}). {auth_summary}",
                status.protocol,
                if visible_models == 1 { "" } else { "s" }
            )
        } else {
            format!(
                "CLI ready ({ver}, {}), not authorized yet. {auth_summary}",
                status.protocol
            )
        },
    })
}

pub(crate) async fn login_command(
    state: &AppState,
    instance_id: &str,
    terminal: bool,
) -> Result<registry::DriverAuthCommand, String> {
    let cfg = load_config(&*state.database()?, Some(&state.vault))?;
    let mut account = cfg
        .instance(instance_id)
        .cloned()
        .ok_or_else(|| format!("Agent account '{instance_id}' not found."))?;
    drivers::codex::select_cli(&mut account).await;
    let instance = &account;
    let driver = driver_registry()
        .get(instance.driver)
        .ok_or_else(|| format!("Driver '{}' is not registered.", instance.driver.id()))?;
    // Desktop terminal launchers pass env assignments in argv. Never put
    // values decrypted from the vault into those arguments.
    let env = resolve_instance_env_async(instance, (!terminal).then(|| state.vault.clone())).await;
    let cmd = driver.build_login_command(instance, &env)?;
    if (terminal || cmd.requires_tty) && instance.env.iter().any(|v| v.sensitive && v.has_value) {
        return Err("Use in-app sign-in to keep saved secrets private.".into());
    }
    Ok(cmd)
}

// Run on Tauri's async executor. ProviderAuthManager starts Tokio subprocesses.
#[tauri::command]
pub async fn start_provider_auth(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ProviderAuthFlowState, String> {
    let cmd = login_command(&state, &instance_id, false).await?;
    state.provider_auth.start_login(Some(app), instance_id, cmd)
}

#[tauri::command]
pub async fn open_provider_auth_terminal(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ProviderAuthFlowState, String> {
    let cmd = login_command(&state, &instance_id, true).await?;
    let message = launch_in_terminal(&cmd)?;
    Ok(ProviderAuthFlowState {
        instance_id,
        flow_id: Some(uuid::Uuid::new_v4().to_string()),
        phase: "waiting".into(),
        auth_url: None,
        device_code: None,
        awaiting_input: false,
        input_prompt: None,
        command: cmd.display_command,
        message,
        output_lines: Vec::new(),
        updated_at: crate::store::now(),
    })
}

#[tauri::command]
pub fn submit_provider_auth_input(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
    input: String,
) -> Result<ProviderAuthFlowState, String> {
    state
        .provider_auth
        .submit_input(Some(&app), &instance_id, &input)
}

#[tauri::command]
pub fn cancel_provider_auth(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> ProviderAuthFlowState {
    state.provider_auth.cancel(Some(&app), &instance_id)
}

#[tauri::command]
pub fn get_provider_auth_state(
    state: State<'_, AppState>,
    instance_id: String,
) -> ProviderAuthFlowState {
    state.provider_auth.state(&instance_id)
}

#[tauri::command]
pub async fn logout_provider_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ProviderInstanceStatus, String> {
    state.provider_auth.cancel(Some(&app), &instance_id);
    let (cfg, mut instance) = {
        let store = state.database()?;
        let cfg = load_config(&store, Some(&state.vault))?;
        let inst = cfg
            .instance(&instance_id)
            .cloned()
            .ok_or_else(|| format!("Provider instance '{instance_id}' not found."))?;
        (cfg, inst)
    };
    drivers::codex::select_cli(&mut instance).await;
    let driver = driver_registry()
        .get(instance.driver)
        .ok_or_else(|| format!("Driver '{}' is not registered.", instance.driver.id()))?;
    let resolved_env = resolve_instance_env_async(&instance, Some(state.vault.clone())).await;
    if let Some(logout_fut) = driver.run_logout(&instance, &resolved_env) {
        let _ = logout_fut.await?;
    } else if let Some(cmd_res) = driver.build_logout_command(&instance, &resolved_env) {
        let cmd = cmd_res?;
        let _ = run_logout_command(&cmd).await?;
    }
    let cwd = resolve_probe_cwd(&state);
    Ok(probe_instance(&state, &instance, &cfg, &cwd).await)
}
