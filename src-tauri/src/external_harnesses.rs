//! Compatibility facade delegating to the modular `provider_hub` engine.
//!
//! Preserves backwards compatibility for `chat.rs`, `voice_agent.rs`, `tray.rs`,
//! `desktop_actions.rs`, and legacy Tauri commands while all real driver logic,
//! live model discovery (zero hardcoded catalogs), multi-instance config, Vault
//! secret env vars, and in-app CLI auth live in `crate::provider_hub`.

use crate::{
    chat::ChatEvent,
    provider_hub::{
        self,
        auth::launch_in_terminal,
        config::{
            conversation_override as hub_conv_override,
            effective_instance_id as hub_effective_instance_id, load_config as hub_load_config,
            load_external_session as hub_load_session, resolve_instance_env,
            save_config as hub_save_config, save_external_session as hub_save_session,
            set_conversation_override as hub_set_conv_override,
        },
        drivers::registry as driver_registry,
        runner::run_provider_turn,
        types::{
            ConversationProviderOverride, CustomModelEntry, FavoriteProviderModel,
            ProviderHubConfig, ProviderInstanceConfig, ProviderModelInfo,
        },
    },
    store::{PendingTurn, Store},
    AppState,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tauri::{ipc::Channel, AppHandle, State};

pub use crate::provider_hub::runner::ExternalTurnOutcome;
pub use crate::provider_hub::types::{
    CliInvocation, ExternalEvent, ProviderDriverKind as HarnessKind,
    ProviderModelInfo as HarnessModelInfo,
};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HarnessCustomModel {
    pub id: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteModel {
    pub harness: String,
    pub model_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HarnessConnectorSettings {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub executable: String,
    #[serde(default)]
    pub home_dir: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub reasoning_effort: String,
    #[serde(default = "default_approval_mode")]
    pub approval_mode: String,
    #[serde(default)]
    pub extra_args: Vec<String>,
    #[serde(default)]
    pub custom_models: Vec<HarnessCustomModel>,
    #[serde(default)]
    pub hidden_models: Vec<String>,
}

fn default_true() -> bool {
    true
}

fn default_approval_mode() -> String {
    "default".into()
}

impl Default for HarnessConnectorSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            executable: String::new(),
            home_dir: String::new(),
            model: String::new(),
            reasoning_effort: String::new(),
            approval_mode: default_approval_mode(),
            extra_args: Vec::new(),
            custom_models: Vec::new(),
            hidden_models: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalHarnessConfig {
    /// Active default provider instance ID (`"locallm"`, `"antigravity"`, `"antigravity-2"`, etc.).
    #[serde(default = "default_harness_id")]
    pub default_harness: String,
    #[serde(default = "default_connectors")]
    pub connectors: BTreeMap<String, HarnessConnectorSettings>,
    #[serde(default)]
    pub favorites: Vec<FavoriteModel>,
}

fn default_harness_id() -> String {
    HarnessKind::Native.id().to_string()
}

fn default_connectors() -> BTreeMap<String, HarnessConnectorSettings> {
    let mut map = BTreeMap::new();
    for kind in HarnessKind::ALL_EXTERNAL {
        map.insert(kind.id().to_string(), HarnessConnectorSettings::default());
    }
    map
}

impl Default for ExternalHarnessConfig {
    fn default() -> Self {
        Self {
            default_harness: default_harness_id(),
            connectors: default_connectors(),
            favorites: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HarnessDetectionStatus {
    pub id: String,
    pub driver: HarnessKind,
    pub name: String,
    pub installed: bool,
    pub resolved_path: Option<String>,
    pub version: Option<String>,
    pub auth_detected: bool,
    pub auth_label: Option<String>,
    pub auth_hint: String,
    pub protocol: String,
    pub safety_note: String,
    pub enabled: bool,
    pub is_default: bool,
    pub models: Vec<HarnessModelInfo>,
    pub supported_modes: Vec<String>,
    pub error: Option<String>,
    #[serde(default)]
    pub connected: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HarnessTestResult {
    pub id: String,
    pub ok: bool,
    pub resolved_path: Option<String>,
    pub version: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HarnessLoginLaunchResult {
    pub ok: bool,
    pub command: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConversationHarnessState {
    pub default_harness: String,
    pub override_harness: Option<String>,
    pub effective_harness: String,
    pub effective_model: Option<String>,
    pub effective_reasoning_effort: Option<String>,
    pub effective_approval_mode: String,
    pub override_model: Option<String>,
    pub override_reasoning_effort: Option<String>,
    pub external_session_id: Option<String>,
}

fn hub_to_legacy_config(hub: &ProviderHubConfig) -> ExternalHarnessConfig {
    let default_harness = if hub.default_instance_id.trim().is_empty() {
        HarnessKind::Native.id().to_string()
    } else {
        hub.default_instance_id.trim().to_string()
    };
    let mut connectors = BTreeMap::new();
    for inst in &hub.instances {
        connectors.insert(
            inst.id.clone(),
            HarnessConnectorSettings {
                enabled: inst.enabled,
                executable: inst.binary_path.clone(),
                home_dir: inst.home_path.clone(),
                model: inst.model.clone(),
                reasoning_effort: inst.reasoning_effort.clone(),
                approval_mode: inst.approval_mode.clone(),
                extra_args: inst.launch_args.clone(),
                custom_models: inst
                    .custom_models
                    .iter()
                    .map(|c| HarnessCustomModel {
                        id: c.id.clone(),
                        name: c.name.clone(),
                    })
                    .collect(),
                hidden_models: inst.hidden_models.clone(),
            },
        );
    }
    let favorites = hub
        .favorites
        .iter()
        .map(|f| FavoriteModel {
            harness: f.instance_id.clone(),
            model_id: f.model_id.clone(),
        })
        .collect();
    ExternalHarnessConfig {
        default_harness,
        connectors,
        favorites,
    }
}

fn apply_legacy_into_hub(mut hub: ProviderHubConfig, legacy: &ExternalHarnessConfig) -> ProviderHubConfig {
    let desired = legacy.default_harness.trim();
    hub.default_instance_id = if desired.is_empty() {
        HarnessKind::Native.id().to_string()
    } else if desired == HarnessKind::Native.id() || hub.instance(desired).is_some() {
        desired.to_string()
    } else if let Some(resolved) = hub.resolve_instance(desired) {
        resolved.id.clone()
    } else if let Some(kind) = HarnessKind::from_id(desired) {
        kind.id().to_string()
    } else {
        desired.to_string()
    };
    for (id, conn) in &legacy.connectors {
        if let Some(inst) = hub.instance_mut(id) {
            inst.enabled = conn.enabled;
            inst.binary_path = conn.executable.clone();
            inst.home_path = conn.home_dir.clone();
            inst.model = conn.model.clone();
            inst.reasoning_effort = conn.reasoning_effort.clone();
            inst.approval_mode = conn.approval_mode.clone();
            inst.launch_args = conn.extra_args.clone();
            inst.custom_models = conn
                .custom_models
                .iter()
                .map(|c| CustomModelEntry {
                    id: c.id.clone(),
                    name: c.name.clone(),
                })
                .collect();
            inst.hidden_models = conn.hidden_models.clone();
        } else if let Some(driver) = HarnessKind::from_id(id).filter(|d| d.is_external()) {
            let mut inst = ProviderInstanceConfig::default_for(driver, conn.enabled);
            inst.id = id.clone();
            inst.binary_path = conn.executable.clone();
            inst.home_path = conn.home_dir.clone();
            inst.model = conn.model.clone();
            inst.reasoning_effort = conn.reasoning_effort.clone();
            inst.approval_mode = conn.approval_mode.clone();
            inst.launch_args = conn.extra_args.clone();
            inst.custom_models = conn
                .custom_models
                .iter()
                .map(|c| CustomModelEntry {
                    id: c.id.clone(),
                    name: c.name.clone(),
                })
                .collect();
            inst.hidden_models = conn.hidden_models.clone();
            hub.instances.push(inst);
        }
    }
    hub.favorites = legacy
        .favorites
        .iter()
        .map(|f| FavoriteProviderModel {
            instance_id: f.harness.clone(),
            model_id: f.model_id.clone(),
        })
        .collect();
    hub.normalized()
}

pub fn load_config(store: &Store) -> Result<ExternalHarnessConfig, String> {
    let hub = hub_load_config(store, None)?;
    Ok(hub_to_legacy_config(&hub))
}

pub fn save_config(store: &Store, config: &ExternalHarnessConfig) -> Result<(), String> {
    let current = hub_load_config(store, None)?;
    let updated = apply_legacy_into_hub(current, config);
    hub_save_config(store, None, &updated)?;
    Ok(())
}

pub fn default_harness_kind(store: &Store) -> Result<HarnessKind, String> {
    let hub = hub_load_config(store, None)?;
    Ok(resolve_driver_kind(&hub, &hub.default_instance_id))
}

fn resolve_driver_kind(hub: &ProviderHubConfig, instance_id: &str) -> HarnessKind {
    if instance_id == HarnessKind::Native.id() {
        return HarnessKind::Native;
    }
    hub.resolve_instance(instance_id)
        .map(|i| i.driver)
        .or_else(|| HarnessKind::from_id(instance_id))
        .unwrap_or(HarnessKind::Native)
}

pub fn effective_instance(store: &Store, conversation_id: &str) -> Result<String, String> {
    hub_effective_instance_id(store, None, conversation_id)
}

pub fn effective_harness(store: &Store, conversation_id: &str) -> Result<HarnessKind, String> {
    let iid = hub_effective_instance_id(store, None, conversation_id)?;
    if iid == HarnessKind::Native.id() {
        return Ok(HarnessKind::Native);
    }
    let hub = hub_load_config(store, None)?;
    Ok(hub
        .resolve_instance(&iid)
        .map(|i| i.driver)
        .or_else(|| HarnessKind::from_id(&iid))
        .unwrap_or(HarnessKind::Native))
}

pub async fn run_external_harness_turn(
    state: &AppState,
    instance_id: &str,
    conversation_id: &str,
    content: &str,
    pending: Option<&PendingTurn>,
    channel: &Channel<ChatEvent>,
    cancellation: &mut tokio::sync::watch::Receiver<bool>,
) -> Result<ExternalTurnOutcome, String> {
    run_provider_turn(
        state,
        instance_id,
        conversation_id,
        content,
        pending,
        channel,
        cancellation,
    )
    .await
}

#[tauri::command]
pub fn get_external_harness_config(
    state: State<'_, AppState>,
) -> Result<ExternalHarnessConfig, String> {
    load_config(&*state.database()?)
}

#[tauri::command]
pub fn save_external_harness_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: ExternalHarnessConfig,
) -> Result<ExternalHarnessConfig, String> {
    let store = state.database()?;
    let current = hub_load_config(&store, Some(&state.vault))?;
    let updated = apply_legacy_into_hub(current, &config);
    let saved = hub_save_config(&store, Some(&state.vault), &updated)?;
    let active_kind = resolve_driver_kind(&saved, &saved.default_instance_id);
    let legacy = hub_to_legacy_config(&saved);
    state.voice_agent.update_state(Some(&app), |s| {
        s.active_harness = active_kind;
    });
    Ok(legacy)
}

#[tauri::command]
pub async fn detect_external_harnesses(
    state: State<'_, AppState>,
) -> Result<Vec<HarnessDetectionStatus>, String> {
    let cfg = {
        let store = state.database()?;
        hub_load_config(&store, Some(&state.vault))?
    };
    let statuses = provider_hub::probe_all_instances(&state, &cfg).await;
    Ok(statuses
        .into_iter()
        .map(|st| HarnessDetectionStatus {
            id: st.instance_id,
            driver: st.driver,
            name: st.display_name,
            installed: st.installed,
            resolved_path: st.resolved_path,
            version: st.version,
            auth_detected: st.auth.is_authenticated(),
            auth_label: st.auth.summary_label(),
            auth_hint: st.auth.hint,
            protocol: st.protocol,
            safety_note: st.safety_note,
            enabled: st.enabled,
            is_default: st.is_default,
            models: st.models,
            supported_modes: st.supported_modes,
            error: st.error,
            connected: st.connected,
        })
        .collect())
}

#[tauri::command]
pub async fn list_harness_models(
    state: State<'_, AppState>,
    harness: String,
) -> Result<Vec<ProviderModelInfo>, String> {
    provider_hub::list_provider_instance_models(state, harness).await
}

#[tauri::command]
pub async fn test_external_harness(
    state: State<'_, AppState>,
    harness: String,
) -> Result<HarnessTestResult, String> {
    if harness == HarnessKind::Native.id() {
        return Ok(HarnessTestResult {
            id: harness,
            ok: true,
            resolved_path: None,
            version: None,
            message: "LocalLM Native harness is built in.".into(),
        });
    }
    let res = provider_hub::test_provider_instance(state, harness).await?;
    Ok(HarnessTestResult {
        id: res.instance_id,
        ok: res.ok,
        resolved_path: res.resolved_path,
        version: res.version,
        message: res.message,
    })
}

#[tauri::command]
pub fn launch_harness_login(
    state: State<'_, AppState>,
    harness: String,
) -> Result<HarnessLoginLaunchResult, String> {
    if harness == HarnessKind::Native.id() {
        return Ok(HarnessLoginLaunchResult {
            ok: true,
            command: String::new(),
            message: "LocalLM Native does not require CLI sign-in.".into(),
        });
    }
    let instance = {
        let store = state.database()?;
        let cfg = hub_load_config(&store, Some(&state.vault))?;
        cfg.resolve_instance(&harness)
            .cloned()
            .ok_or_else(|| format!("Provider instance '{harness}' not found."))?
    };
    let driver = driver_registry()
        .get(instance.driver)
        .ok_or_else(|| format!("Driver '{}' is not registered.", instance.driver.id()))?;
    let resolved_env = resolve_instance_env(&instance, Some(&state.vault));
    let cmd = driver.build_login_command(&instance, &resolved_env)?;
    let message = launch_in_terminal(&cmd)?;
    Ok(HarnessLoginLaunchResult {
        ok: true,
        command: cmd.display_command,
        message,
    })
}

#[tauri::command]
pub fn get_conversation_harness(
    state: State<'_, AppState>,
    conversation_id: Option<String>,
) -> Result<ConversationHarnessState, String> {
    let store = state.database()?;
    let config = hub_load_config(&store, Some(&state.vault))?;
    let conv_id = conversation_id.unwrap_or_default();
    let ov = if conv_id.trim().is_empty() {
        None
    } else {
        hub_conv_override(&store, &conv_id)?
    };
    let override_harness = ov.as_ref().map(|o| o.instance_id.clone());
    let effective = override_harness
        .clone()
        .unwrap_or_else(|| config.default_instance_id.clone());

    let inst = config.resolve_instance(&effective);
    let effective_model = ov
        .as_ref()
        .and_then(|o| o.model.clone())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| inst.map(|i| i.model.clone()).filter(|s| !s.trim().is_empty()));
    let effective_reasoning_effort = ov
        .as_ref()
        .and_then(|o| o.reasoning_effort.clone())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            inst.map(|i| i.reasoning_effort.clone())
                .filter(|s| !s.trim().is_empty())
        });
    let effective_approval_mode = ov
        .as_ref()
        .and_then(|o| o.approval_mode.clone())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| inst.map(|i| i.approval_mode.clone()))
        .unwrap_or_else(|| "default".into());
    let external_session_id = if conv_id.trim().is_empty() || effective == HarnessKind::Native.id() {
        None
    } else {
        hub_load_session(&store, &conv_id, &effective)?
    };

    Ok(ConversationHarnessState {
        default_harness: config.default_instance_id,
        override_harness,
        effective_harness: effective,
        effective_model,
        effective_reasoning_effort,
        effective_approval_mode,
        override_model: ov.as_ref().and_then(|o| o.model.clone()),
        override_reasoning_effort: ov.as_ref().and_then(|o| o.reasoning_effort.clone()),
        external_session_id,
    })
}

#[tauri::command]
pub fn set_conversation_harness(
    state: State<'_, AppState>,
    conversation_id: String,
    harness: Option<String>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    approval_mode: Option<String>,
) -> Result<ConversationHarnessState, String> {
    {
        let store = state.database()?;
        let ov = harness.map(|id| ConversationProviderOverride {
            instance_id: id,
            model,
            reasoning_effort,
            approval_mode,
        });
        hub_set_conv_override(&store, &conversation_id, ov)?;
    }
    get_conversation_harness(state, Some(conversation_id))
}

#[tauri::command]
pub fn clear_harness_session(
    state: State<'_, AppState>,
    conversation_id: String,
    harness: Option<String>,
) -> Result<(), String> {
    let store = state.database()?;
    if let Some(id) = harness {
        hub_save_session(&store, &conversation_id, &id, None)?;
    } else {
        let cfg = hub_load_config(&store, Some(&state.vault))?;
        for inst in cfg.instances {
            hub_save_session(&store, &conversation_id, &inst.id, None)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider_hub::config::{load_config as load_hub, save_config as save_hub};
    use crate::provider_hub::types::ProviderDriverKind;
    use std::sync::{Arc, Mutex};

    #[cfg(unix)]
    fn write_mock_script(dir: &std::path::Path, name: &str, body: &str) -> std::path::PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join(name);
        std::fs::write(&path, body).unwrap();
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&path, perms).unwrap();
        path
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn end_to_end_turn_routes_to_multi_instance_provider_and_resumes_session() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path().join("workspace");
        std::fs::create_dir_all(&ws).unwrap();

        let args_log = dir.path().join("args.log");
        let script = write_mock_script(
            dir.path(),
            "mock-grok.sh",
            &format!(
                r#"#!/bin/sh
echo "$@" >> "{}"
echo '{{"type":"stream_event","session_id":"grok-sess-42","event":{{"type":"content_block_delta","delta":{{"type":"text_delta","text":"Hello from Grok instance!"}}}}}}'
echo '{{"type":"result","session_id":"grok-sess-42","is_error":false,"result":"Hello from Grok instance!"}}'
"#,
                args_log.display()
            ),
        );

        let state = crate::test_support::app_state(dir.path());
        let conv_id = {
            let store = state.database().unwrap();
            store.save_workspace_path(&ws.to_string_lossy()).unwrap();
            let mut hub = ProviderHubConfig::default();
            let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Grok, true);
            inst.id = "grok-work".into();
            inst.display_name = "Grok Work".into();
            inst.binary_path = script.to_string_lossy().into_owned();
            inst.model = "grok-4.7".into();
            hub.default_instance_id = "grok-work".into();
            hub.instances.push(inst);
            save_hub(&store, Some(&state.vault), &hub).unwrap();
            store.create_conversation().unwrap().id
        };

        let events = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
        let captured = events.clone();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
                if let Ok(ev) = serde_json::from_str::<serde_json::Value>(&raw) {
                    captured.lock().unwrap().push(ev);
                }
            }
            Ok(())
        });

        // Turn 1 via chat::send_message_inner
        crate::chat::send_message_inner(
            &state,
            conv_id.clone(),
            "first prompt".into(),
            None,
            None,
            None,
            None,
            channel.clone(),
        )
        .await
        .unwrap();

        // Turn 2 should resume grok-sess-42
        crate::chat::send_message_inner(
            &state,
            conv_id.clone(),
            "second prompt".into(),
            None,
            None,
            None,
            None,
            channel,
        )
        .await
        .unwrap();

        let logged = std::fs::read_to_string(&args_log).unwrap();
        assert!(logged.contains("-m grok-4.7"));
        assert!(logged.contains("-r grok-sess-42"));

        let store = state.database().unwrap();
        let messages = store.messages(&conv_id).unwrap();
        assert_eq!(messages.len(), 4);
        assert_eq!(messages[1].content, "Hello from Grok instance!");
        assert_eq!(
            hub_load_session(&store, &conv_id, "grok-work").unwrap(),
            Some("grok-sess-42".into())
        );
        let loaded = load_hub(&store, Some(&state.vault)).unwrap();
        assert_eq!(loaded.default_instance_id, "grok-work");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancelling_provider_turn_kills_subprocess_and_marks_interrupted() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path().join("workspace");
        std::fs::create_dir_all(&ws).unwrap();

        let script = write_mock_script(
            dir.path(),
            "slow-claude.sh",
            "#!/bin/sh\necho '{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"partial\"}}}'\nsleep 30\n",
        );

        let state = crate::test_support::app_state(dir.path());
        let conv_id = {
            let store = state.database().unwrap();
            store.save_workspace_path(&ws.to_string_lossy()).unwrap();
            let mut hub = ProviderHubConfig::default();
            let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Claude, true);
            inst.binary_path = script.to_string_lossy().into_owned();
            hub.default_instance_id = "claude-code".into();
            hub.instances.push(inst);
            save_hub(&store, Some(&state.vault), &hub).unwrap();
            store.create_conversation().unwrap().id
        };

        let (cancel_tx, mut cancel_rx) = tokio::sync::watch::channel(false);
        let channel = Channel::new(|_| Ok(()));

        let killer = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            let _ = cancel_tx.send(true);
        });

        let result = run_external_harness_turn(
            &state,
            "claude-code",
            &conv_id,
            "run slow",
            None,
            &channel,
            &mut cancel_rx,
        )
        .await;
        killer.await.unwrap();

        assert!(result.is_err());
        let store = state.database().unwrap();
        let msgs = store.messages(&conv_id).unwrap();
        assert_eq!(msgs.last().unwrap().status, "interrupted");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn auto_recovers_when_saved_session_is_expired() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path().join("workspace");
        std::fs::create_dir_all(&ws).unwrap();

        let script = write_mock_script(
            dir.path(),
            "recover-claude.sh",
            r#"#!/bin/sh
case "$*" in
  *"expired-sess"*)
    echo '{"type":"result","is_error":true,"result":"Session expired or not found"}'
    exit 1
    ;;
  *)
    echo '{"type":"result","session_id":"fresh-sess-2","is_error":false,"result":"Recovered cleanly"}'
    exit 0
    ;;
esac
"#,
        );

        let state = crate::test_support::app_state(dir.path());
        let conv_id = {
            let store = state.database().unwrap();
            store.save_workspace_path(&ws.to_string_lossy()).unwrap();
            let mut hub = ProviderHubConfig::default();
            let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Claude, true);
            inst.binary_path = script.to_string_lossy().into_owned();
            hub.default_instance_id = "claude-code".into();
            hub.instances.push(inst);
            save_hub(&store, Some(&state.vault), &hub).unwrap();
            let conv = store.create_conversation().unwrap();
            hub_save_session(&store, &conv.id, "claude-code", Some("expired-sess")).unwrap();
            conv.id
        };

        let (_tx, mut rx) = tokio::sync::watch::channel(false);
        let channel = Channel::new(|_| Ok(()));
        let out = run_external_harness_turn(
            &state,
            "claude-code",
            &conv_id,
            "hello",
            None,
            &channel,
            &mut rx,
        )
        .await
        .unwrap();
        assert_eq!(out.answer, "Recovered cleanly");
        assert_eq!(out.session_id.as_deref(), Some("fresh-sess-2"));
    }

    #[test]
    fn legacy_config_preserves_multi_account_default_instance_id() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(dir.path());
        let store = state.database().unwrap();

        let mut hub = ProviderHubConfig::default();
        hub.instances.push(ProviderInstanceConfig::default_for(
            ProviderDriverKind::Antigravity,
            true,
        ));
        let mut second =
            ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        second.id = "antigravity-2".into();
        second.display_name = "Antigravity 2".into();
        second.home_path = dir.path().join("agy-2").to_string_lossy().into_owned();
        hub.instances.push(second);
        hub.default_instance_id = "antigravity-2".into();
        save_hub(&store, Some(&state.vault), &hub).unwrap();

        let mut legacy = load_config(&store).unwrap();
        let json = serde_json::to_value(&legacy).unwrap();
        assert_eq!(
            json.get("defaultHarness").and_then(|v| v.as_str()),
            Some("antigravity-2"),
            "defaultHarness must preserve multi-account instance IDs instead of collapsing to driver kind"
        );

        // Saving a model selection on antigravity-2 must also preserve antigravity-2.
        legacy.connectors.get_mut("antigravity-2").unwrap().model = "gemini-4-neon".into();
        save_config(&store, &legacy).unwrap();
        let reloaded_hub = load_hub(&store, Some(&state.vault)).unwrap();
        assert_eq!(reloaded_hub.default_instance_id, "antigravity-2");
        assert_eq!(
            reloaded_hub.instance("antigravity-2").unwrap().model,
            "gemini-4-neon"
        );
    }
}
