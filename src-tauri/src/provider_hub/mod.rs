//! Modular Provider Hub — T3 Code-inspired multi-instance CLI/protocol provider
//! orchestration, live model discovery, Vault-backed environment secrets, and
//! in-app CLI authorization for LocalLM.

pub mod auth;
pub mod config;
pub mod drivers;
pub mod process;
pub mod registry;
pub mod runner;
pub mod shadow_home;
pub mod types;

use crate::{
    provider_hub::{
        auth::{launch_in_terminal, run_logout_command},
        config::{
            create_instance, load_config, remove_instance, resolve_instance_env, save_config,
            upsert_instance,
        },
        drivers::registry as driver_registry,
        process::user_home_dir,
        types::{
            is_provider_connected, visible_models_for, CreateProviderInstanceInput, DriverDescriptor,
            ProviderAuthFlowState, ProviderAuthStatus, ProviderDriverKind, ProviderHubConfig,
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
    default_instance_id: &str,
    probe_cwd: &Path,
) -> ProviderInstanceStatus {
    let checked_at = crate::store::now();
    let Some(driver) = driver_registry().get(instance.driver) else {
        return ProviderInstanceStatus {
            instance_id: instance.id.clone(),
            driver: instance.driver,
            display_name: instance.effective_display_name().to_string(),
            enabled: instance.enabled,
            is_default: default_instance_id == instance.id,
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
    let resolved_env = resolve_instance_env(instance, Some(&state.vault));
    let mut probed = driver.probe(instance, &resolved_env, probe_cwd).await;
    if instance.enabled && !probed.installed {
        probed.auth = ProviderAuthStatus {
            status: "not_installed".into(),
            hint: if probed.auth.hint.trim().is_empty() {
                format!("Install the official `{}` CLI to connect.", instance.driver.id())
            } else {
                probed.auth.hint.clone()
            },
            ..Default::default()
        };
    } else if instance.enabled && probed.error.is_some() && !probed.auth.is_authenticated()
        && probed.auth.status != "unauthenticated"
    {
        probed.auth.status = "error".into();
    }
    let connected = is_provider_connected(instance.enabled, probed.installed, &probed.auth);
    let models = visible_models_for(
        connected,
        probed.models,
        &instance.hidden_models,
        &instance.custom_models,
    );

    ProviderInstanceStatus {
        instance_id: instance.id.clone(),
        driver: instance.driver,
        display_name: instance.effective_display_name().to_string(),
        enabled: instance.enabled,
        is_default: default_instance_id == instance.id,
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

/// Probe all configured provider instances concurrently.
pub async fn probe_all_instances(
    state: &AppState,
    config: &ProviderHubConfig,
) -> Vec<ProviderInstanceStatus> {
    let probe_cwd = resolve_probe_cwd(state);
    let futures = config
        .instances
        .iter()
        .map(|inst| probe_instance(state, inst, &config.default_instance_id, &probe_cwd));
    join_all(futures).await
}

fn sync_voice_harness_from_default(app: &AppHandle, state: &AppState, default_instance_id: &str) {
    let kind = state
        .database()
        .ok()
        .and_then(|store| load_config(&store, Some(&state.vault)).ok())
        .and_then(|cfg| cfg.instance(default_instance_id).map(|i| i.driver))
        .unwrap_or(ProviderDriverKind::Native);
    state.voice_agent.update_state(Some(app), |s| {
        s.active_harness = kind;
    });
}

#[tauri::command]
pub fn list_provider_drivers() -> Vec<DriverDescriptor> {
    driver_registry().descriptors()
}

#[tauri::command]
pub async fn get_provider_hub_snapshot(
    state: State<'_, AppState>,
) -> Result<ProviderHubSnapshot, String> {
    let config = {
        let store = state.database()?;
        load_config(&store, Some(&state.vault))?
    };
    let statuses = probe_all_instances(&state, &config).await;
    Ok(ProviderHubSnapshot {
        config,
        drivers: driver_registry().descriptors(),
        statuses,
        checked_at: crate::store::now(),
    })
}

#[tauri::command]
pub fn save_provider_hub_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: ProviderHubConfig,
) -> Result<ProviderHubConfig, String> {
    let saved = {
        let store = state.database()?;
        save_config(&store, Some(&state.vault), &config)?
    };
    sync_voice_harness_from_default(&app, &state, &saved.default_instance_id);
    Ok(saved)
}

#[tauri::command]
pub async fn create_provider_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateProviderInstanceInput,
) -> Result<ProviderHubSnapshot, String> {
    let config = {
        let store = state.database()?;
        let (cfg, _) = create_instance(&store, Some(&state.vault), input)?;
        cfg
    };
    sync_voice_harness_from_default(&app, &state, &config.default_instance_id);
    let statuses = probe_all_instances(&state, &config).await;
    Ok(ProviderHubSnapshot {
        config,
        drivers: driver_registry().descriptors(),
        statuses,
        checked_at: crate::store::now(),
    })
}

#[tauri::command]
pub async fn upsert_provider_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    instance: ProviderInstanceConfig,
) -> Result<ProviderHubSnapshot, String> {
    let config = {
        let store = state.database()?;
        upsert_instance(&store, Some(&state.vault), instance)?
    };
    sync_voice_harness_from_default(&app, &state, &config.default_instance_id);
    let statuses = probe_all_instances(&state, &config).await;
    Ok(ProviderHubSnapshot {
        config,
        drivers: driver_registry().descriptors(),
        statuses,
        checked_at: crate::store::now(),
    })
}

#[tauri::command]
pub async fn remove_provider_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ProviderHubSnapshot, String> {
    state.provider_auth.cancel(Some(&app), &instance_id);
    let config = {
        let store = state.database()?;
        remove_instance(&store, Some(&state.vault), &instance_id)?
    };
    sync_voice_harness_from_default(&app, &state, &config.default_instance_id);
    let statuses = probe_all_instances(&state, &config).await;
    Ok(ProviderHubSnapshot {
        config,
        drivers: driver_registry().descriptors(),
        statuses,
        checked_at: crate::store::now(),
    })
}

#[tauri::command]
pub fn set_project_provider_override(
    state: State<'_, AppState>,
    project_id: String,
    instance_id: String,
    enabled: Option<bool>,
) -> Result<ProviderHubConfig, String> {
    let store = state.database()?;
    let mut cfg = load_config(&store, Some(&state.vault))?;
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
    save_config(&store, Some(&state.vault), &cfg)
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
            .resolve_instance(&instance_id)
            .cloned()
            .ok_or_else(|| format!("Provider instance '{instance_id}' not found."))?;
        (cfg, inst)
    };
    let cwd = resolve_probe_cwd(&state);
    Ok(probe_instance(&state, &inst, &cfg.default_instance_id, &cwd).await)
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
    if !status.installed {
        return Ok(ProviderInstanceTestResult {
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

#[tauri::command]
pub fn start_provider_auth(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ProviderAuthFlowState, String> {
    let instance = {
        let store = state.database()?;
        let cfg = load_config(&store, Some(&state.vault))?;
        cfg.resolve_instance(&instance_id)
            .cloned()
            .ok_or_else(|| format!("Provider instance '{instance_id}' not found."))?
    };
    let driver = driver_registry()
        .get(instance.driver)
        .ok_or_else(|| format!("Driver '{}' is not registered.", instance.driver.id()))?;
    let resolved_env = resolve_instance_env(&instance, Some(&state.vault));
    let cmd = driver.build_login_command(&instance, &resolved_env)?;
    state
        .provider_auth
        .start_login(Some(app), instance.id, cmd)
}

#[tauri::command]
pub fn open_provider_auth_terminal(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ProviderAuthFlowState, String> {
    let instance = {
        let store = state.database()?;
        let cfg = load_config(&store, Some(&state.vault))?;
        cfg.resolve_instance(&instance_id)
            .cloned()
            .ok_or_else(|| format!("Provider instance '{instance_id}' not found."))?
    };
    let driver = driver_registry()
        .get(instance.driver)
        .ok_or_else(|| format!("Driver '{}' is not registered.", instance.driver.id()))?;
    let resolved_env = resolve_instance_env(&instance, Some(&state.vault));
    let cmd = driver.build_login_command(&instance, &resolved_env)?;
    let message = launch_in_terminal(&cmd)?;
    Ok(ProviderAuthFlowState {
        instance_id: instance.id,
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
    let (cfg, instance) = {
        let store = state.database()?;
        let cfg = load_config(&store, Some(&state.vault))?;
        let inst = cfg
            .resolve_instance(&instance_id)
            .cloned()
            .ok_or_else(|| format!("Provider instance '{instance_id}' not found."))?;
        (cfg, inst)
    };
    let driver = driver_registry()
        .get(instance.driver)
        .ok_or_else(|| format!("Driver '{}' is not registered.", instance.driver.id()))?;
    let resolved_env = resolve_instance_env(&instance, Some(&state.vault));
    if let Some(logout_fut) = driver.run_logout(&instance, &resolved_env) {
        let _ = logout_fut.await?;
    } else if let Some(cmd_res) = driver.build_logout_command(&instance, &resolved_env) {
        let cmd = cmd_res?;
        let _ = run_logout_command(&cmd).await?;
    }
    let cwd = resolve_probe_cwd(&state);
    Ok(probe_instance(&state, &instance, &cfg.default_instance_id, &cwd).await)
}
