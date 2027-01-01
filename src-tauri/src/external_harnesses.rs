//! Compatibility facade delegating to the modular `provider_hub` engine.
//!
//! Preserves backwards compatibility for `chat.rs`, `voice_agent.rs`, `tray.rs`,
//! `desktop_actions.rs`, and legacy Tauri commands while all real driver logic,
//! live model discovery (zero hardcoded catalogs), multi-instance config, Vault
//! secret env vars, and in-app CLI auth live in `crate::provider_hub`.

use crate::{
    provider_hub::{
        self,
        auth::launch_in_terminal,
        config::{
            conversation_agents, conversation_override as hub_conv_override,
            effective_instance_id as hub_effective_instance_id, load_config as hub_load_config,
            load_external_session as hub_load_session, save_config as hub_save_config,
            save_external_session as hub_save_session,
            set_conversation_override as hub_set_conv_override,
        },
        types::{
            ConversationProviderOverride, CustomModelEntry, FavoriteProviderModel,
            ProviderHubConfig, ProviderInstanceConfig, ProviderModelInfo,
        },
    },
    store::Store,
    AppState,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tauri::{AppHandle, State};

pub use crate::provider_hub::runner::run_provider_turn as run_external_harness_turn;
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
    "full-auto".into()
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
    /// Active default provider instance ID (`"lmcode"`, `"antigravity"`, `"antigravity-2"`, etc.).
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
    #[serde(default)]
    pub verification_required: bool,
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

fn apply_legacy_into_hub(
    mut hub: ProviderHubConfig,
    legacy: &ExternalHarnessConfig,
) -> ProviderHubConfig {
    let desired = legacy.default_harness.trim();
    hub.default_instance_id = if desired.is_empty() {
        HarnessKind::Native.id().to_string()
    } else if desired == HarnessKind::Native.id() || hub.instance(desired).is_some() {
        desired.to_string()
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
    hub.instance(instance_id)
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
    hub.instance(&iid)
        .map(|i| i.driver)
        .ok_or_else(|| "This agent account is unavailable. Select another account.".into())
}

#[tauri::command(async)]
pub fn get_external_harness_config(
    state: State<'_, AppState>,
) -> Result<ExternalHarnessConfig, String> {
    load_config(&*state.database()?)
}

#[tauri::command]
pub async fn save_external_harness_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: ExternalHarnessConfig,
) -> Result<ExternalHarnessConfig, String> {
    let current = {
        let store = state.database()?;
        hub_load_config(&store, None)?
    };
    let updated = apply_legacy_into_hub(current, &config);
    let saved = crate::provider_hub::config::save_config_async(&state, &updated).await?;
    let _ = app;
    Ok(hub_to_legacy_config(&saved))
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
            verification_required: st.verification.is_some(),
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
            message: "LM Code uses its built-in agent for API providers.".into(),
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
pub async fn launch_harness_login(
    state: State<'_, AppState>,
    harness: String,
) -> Result<HarnessLoginLaunchResult, String> {
    if harness == HarnessKind::Native.id() {
        return Ok(HarnessLoginLaunchResult {
            ok: true,
            command: String::new(),
            message: "LM Code does not require CLI sign-in.".into(),
        });
    }
    let cmd = provider_hub::login_command(&state, &harness, true).await?;
    let message = launch_in_terminal(&cmd)?;
    Ok(HarnessLoginLaunchResult {
        ok: true,
        command: cmd.display_command,
        message,
    })
}

#[tauri::command(async)]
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

    let inst = config.instance(&effective);
    let effective_model = ov
        .as_ref()
        .and_then(|o| o.model.clone())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            inst.map(|i| i.model.clone())
                .filter(|s| !s.trim().is_empty())
        });
    let effective_reasoning_effort = ov
        .as_ref()
        .and_then(|o| o.reasoning_effort.clone())
        .or_else(|| {
            inst.map(|i| i.reasoning_effort.clone())
                .filter(|s| !s.trim().is_empty())
        });
    let effective_approval_mode = ov
        .as_ref()
        .and_then(|o| o.approval_mode.clone())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| inst.map(|i| i.approval_mode.clone()))
        .unwrap_or_else(|| {
            inst.map(|i| i.driver.default_approval_mode().into())
                .unwrap_or_else(|| "full-auto".into())
        });
    let external_session_id = if conv_id.trim().is_empty() || effective == HarnessKind::Native.id()
    {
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadAgents {
    host: Option<String>,
    agents: BTreeMap<String, String>,
}

/// Labels for the thread list: this computer, and the agent each chat uses.
#[tauri::command(async)]
pub fn thread_agents(state: State<'_, AppState>) -> Result<ThreadAgents, String> {
    Ok(ThreadAgents {
        host: crate::terminal_ui::machine_name(),
        agents: conversation_agents(&*state.database()?)?,
    })
}

#[tauri::command(async)]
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
        let _turn = state.turns.acquire(&conversation_id)?;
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

#[tauri::command(async)]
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
    use tauri::ipc::Channel;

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

    // Two Antigravity accounts side by side need the keyring of Linux.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn native_agents_round_trip_approval_and_resume_per_account() {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(crate::test_support::app_state(dir.path()));
        // Both agents deliberately use a request ID colliding with the pending
        // client RPC. No provider credentials or network access are involved.
        let script = write_mock_script(
            dir.path(),
            "agent",
            r#"#!/bin/sh
set -eu
recv() { IFS= read -r line; printf '%s\n' "$line" >> calls; }
recv
if [ "$1" = app-server ]; then
    echo '{"id":1,"result":{}}'
    recv
    recv
    echo '{"id":2,"result":{"thread":{"id":"thread-1"}}}'
    recv
    echo '{"id":3,"result":{"turn":{"id":"turn"}}}'
    echo '{"method":"item/agentMessage/delta","params":{"itemId":"a","delta":"Checking."}}'
    echo '{"method":"item/started","params":{"item":{"id":"cmd","type":"commandExecution","command":"ls"}}}'
    echo '{"id":3,"method":"item/commandExecution/requestApproval","params":{"itemId":"cmd","command":"ls"}}'
    recv
    case "$line" in *decline*) ;; *) exit 3 ;; esac
    echo '{"method":"item/completed","params":{"item":{"id":"cmd","type":"commandExecution","status":"declined"}}}'
    echo '{"method":"item/completed","params":{"item":{"id":"web","type":"webSearch","query":"docs","results":[{"url":"https://example.org"}]}}}'
    echo '{"method":"item/completed","params":{"item":{"id":"b","type":"agentMessage","text":"Done."}}}'
    echo '{"method":"turn/completed","params":{"turn":{"status":"completed"}}}'
elif [ "$1" = acp ]; then
    echo '{"id":1,"result":{"agentCapabilities":{"sessionCapabilities":{"resume":{}}}}}'
    recv
    echo '{"id":2,"result":{"sessionId":"session-2","modes":{"currentModeId":"default"},"configOptions":[{"id":"model","currentValue":"gemini-helium","options":[{"value":"gemini-helium","name":"Gemini Helium"}]}]}}'
    recv
    echo '{"method":"session/update","params":{"update":{"sessionUpdate":"tool_call","kind":"execute","toolCallId":"cmd","title":"Run ls","rawInput":{"CommandLine":"ls"}}}}'
    echo '{"id":3,"method":"session/request_permission","params":{"toolCall":{"title":"Run ls","toolCallId":"cmd"},"options":[{"kind":"allow_always","optionId":"forever"},{"kind":"allow_once","optionId":"once"}]}}'
    recv
    case "$line" in *once*) ;; *) exit 4 ;; esac
    echo '{"method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"cmd","content":[{"type":"content","content":{"type":"text","text":"out"}}]}}}'
    echo '{"method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"cmd","status":"completed","rawOutput":{"stdout":"out","exitCode":0}}}}'
    echo '{"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"text":"Ready."}}}}'
    echo '{"id":3,"result":{"stopReason":"end_turn","usage":{"inputTokens":140,"cachedReadTokens":60,"outputTokens":20,"totalTokens":220}}}'
else
    exit 5
fi
"#,
        );
        let chat = {
            let store = state.database().unwrap();
            store
                .save_workspace_path(dir.path().to_str().unwrap())
                .unwrap();
            let mut hub = ProviderHubConfig::default();
            for driver in [ProviderDriverKind::Codex, ProviderDriverKind::Antigravity] {
                let mut inst = ProviderInstanceConfig::default_for(driver, true);
                inst.approval_mode = "request-review".into();
                if driver == ProviderDriverKind::Antigravity {
                    inst.model = "gemini-helium".into();
                }
                inst.binary_path = script.to_string_lossy().into_owned();
                inst.home_path = dir.path().join(driver.id()).to_string_lossy().into_owned();
                hub.instances.push(inst);
            }
            hub.default_instance_id = "codex".into();
            save_hub(&store, Some(&state.vault), &hub).unwrap();
            store.create_conversation().unwrap().id
        };

        let responder = state.clone();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
                let ev: serde_json::Value = serde_json::from_str(&raw).unwrap();
                let prompt = &ev["approval"];
                if let Some(key) = prompt["id"].as_str().filter(|_| prompt["closed"] != true) {
                    responder
                        .approvals
                        .resolve(key, prompt["connector"] == "Antigravity")
                        .unwrap();
                }
            }
            Ok(())
        });
        for (i, id) in ["codex", "antigravity", "codex", "antigravity"]
            .into_iter()
            .enumerate()
        {
            if i != 0 {
                hub_set_conv_override(
                    &state.database().unwrap(),
                    &chat,
                    Some(ConversationProviderOverride {
                        instance_id: id.into(),
                        ..Default::default()
                    }),
                )
                .unwrap();
            }
            // Route screenshots through chat, then resume each account with text.
            let prompt = if i < 2 {
                serde_json::json!({
                    "kind":"lmcode-attachments-v1","text":"Compare these",
                    "attachments":[
                        {"name":"a.png","imageUrl":"data:image/png;base64,YQ=="},
                        {"name":"b.png","imageUrl":"data:image/png;base64,Yg=="}
                    ]
                }).to_string()
            } else {
                "hello".to_owned()
            };
            let turn = crate::chat::send_registered_message(
                &state, chat.clone(), prompt, None, None, None, None, channel.clone(), None,
            );
            tokio::time::timeout(std::time::Duration::from_secs(10), turn)
                .await
                .unwrap()
                .unwrap();
            let messages = state.database().unwrap().messages(&chat).unwrap();
            assert_eq!(
                messages.last().unwrap().content,
                if id == "codex" {
                    "Checking.\n\nDone."
                } else {
                    "Ready."
                }
            );
            assert_eq!(
                hub_conv_override(&state.database().unwrap(), &chat)
                    .unwrap()
                    .unwrap()
                    .instance_id,
                id
            );
        }
        let calls = std::fs::read_to_string(dir.path().join("calls")).unwrap();
        let requests: Vec<serde_json::Value> = calls.lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        for (method, field) in [("turn/start", "input"), ("session/prompt", "prompt")] {
            let request = requests.iter().find(|r| r["method"] == method).unwrap();
            let images: Vec<_> = request["params"][field].as_array().unwrap().iter()
                .filter(|part| part["type"] == "image").collect();
            assert_eq!(images.len(), 2);
            if method == "turn/start" {
                assert_eq!(images[0]["url"], "data:image/png;base64,YQ==");
            } else {
                assert_eq!(images[1]["mimeType"], "image/png");
                assert_eq!(images[1]["data"], "Yg==");
            }
        }
        assert_eq!(calls.matches("thread/resume").count(), 1);
        assert_eq!(calls.matches("session/resume").count(), 1);
        assert!(calls
            .lines()
            .any(|line| line.contains("thread/resume") && line.contains("thread-1")));
        assert!(calls
            .lines()
            .any(|line| line.contains("session/resume") && line.contains("session-2")));
        let store = state.database().unwrap();
        let usage = store.usage_history(0).unwrap();
        assert_eq!(usage.len(), 4);
        for turn in [&usage[1], &usage[3]] {
            assert_eq!(turn["provider"], "antigravity");
            assert_eq!(turn["model"], "gemini-helium");
            assert_eq!(turn["input"], 200);
            assert_eq!(turn["cached"], 60);
            assert_eq!(turn["output"], 20);
        }
        let events = store.session_events(&chat, None, None).unwrap();
        let results: Vec<_> = events
            .iter()
            .filter(|e| e.event_type == "tool_result")
            .collect();
        assert_eq!(results.len(), 6);
        assert_eq!(results[0].payload["decision"], "denied");
        assert_eq!(
            results[1].payload["result"]["sources"][0]["url"],
            "https://example.org"
        );
        assert_eq!(results[2].payload["result"]["stdout"], "out");
        assert!(events
            .iter()
            .any(|e| e.event_type == "model_response" && e.payload["content"] == "Checking."));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn lost_native_stream_preserves_partial_output_without_retry() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(dir.path());
        let script = write_mock_script(
            dir.path(),
            "agent",
            r#"#!/bin/sh
echo "$1" >> calls
read line
echo '{"id":1,"result":{}}'
read line
read line
echo '{"id":2,"result":{"thread":{"id":"thread"}}}'
read line
echo '{"id":3,"result":{"turn":{"id":"turn"}}}'
echo '{"method":"item/agentMessage/delta","params":{"itemId":"1","delta":"Partial"}}'
"#,
        );
        let chat = {
            let store = state.database().unwrap();
            store
                .save_workspace_path(dir.path().to_str().unwrap())
                .unwrap();
            let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Codex, true);
            inst.binary_path = script.to_string_lossy().into_owned();
            let cfg = ProviderHubConfig {
                default_instance_id: inst.id.clone(),
                instances: vec![inst],
                ..Default::default()
            };
            save_hub(&store, Some(&state.vault), &cfg).unwrap();
            store.create_conversation().unwrap().id
        };
        let (_tx, mut rx) = tokio::sync::watch::channel(false);
        let result = run_external_harness_turn(
            &state,
            "codex",
            &chat,
            "task",
            None,
            false,
            &Channel::new(|_| Ok(())),
            &mut rx,
        )
        .await;
        assert!(result.unwrap_err().contains("disconnected"));
        let messages = state.database().unwrap().messages(&chat).unwrap();
        assert_eq!(messages.last().unwrap().content, "Partial");
        assert_eq!(messages.last().unwrap().status, "error");
        assert_eq!(
            std::fs::read_to_string(dir.path().join("calls")).unwrap(),
            "app-server\n"
        );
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
# Split stdout across the end of a large stdin upload.
printf '%s' '{{"type":"stream_event","session_id":"grok-sess-42",'
sleep 0.05
cat >/dev/null
echo '"event":{{"type":"content_block_delta","delta":{{"type":"text_delta","text":"Hello from Grok instance!"}}}}}}'
echo '{{"type":"result","session_id":"grok-sess-42","is_error":false}}'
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

        // Exercise the same registration, routing and pending-turn lifecycle as IPC.
        for prompt in ["first prompt", &"x".repeat(96 * 1024)] {
            crate::chat::send_registered_message(
                &state, conv_id.clone(), prompt.into(), None, None, None, None,
                channel.clone(), None,
            )
            .await
            .unwrap();
            assert!(state.database().unwrap().pending_turn(&conv_id).unwrap().is_none());
        }

        let logged = std::fs::read_to_string(&args_log).unwrap();
        assert!(logged.contains("-m grok-4.7"));
        assert!(logged.contains("-r grok-sess-42"));

        let store = state.database().unwrap();
        let messages = store.messages(&conv_id).unwrap();
        assert_eq!(store.list_conversations().unwrap()[0].title, "first prompt");
        assert_eq!(messages.len(), 4);
        assert_eq!(messages[1].content, "Hello from Grok instance!");
        assert_eq!(messages[3].content, "Hello from Grok instance!");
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
            false,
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
    async fn claude_takes_a_correction_while_it_works() {
        let dir = tempfile::tempdir().unwrap();
        let script = write_mock_script(
            dir.path(),
            "claude",
            r#"#!/bin/sh
read -r prompt
echo '{"type":"stream_event","session_id":"s1","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Started."}}}'
read -r more
case "$more" in *'"content":"Use tabs"'*) echo '{"type":"result","is_error":false,"result":"Started."}';; esac
cat >/dev/null
"#,
        );
        let state = crate::test_support::app_state(dir.path());
        let chat = {
            let store = state.database().unwrap();
            store.save_workspace_path(&dir.path().to_string_lossy()).unwrap();
            let mut hub = ProviderHubConfig::default();
            let mut inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Claude, true);
            inst.binary_path = script.to_string_lossy().into_owned();
            hub.default_instance_id = "claude-code".into();
            hub.instances.push(inst);
            save_hub(&store, Some(&state.vault), &hub).unwrap();
            store.create_conversation().unwrap().id
        };
        let (thread, once) = (chat.clone(), std::sync::Once::new());
        let runtime = tokio::runtime::Handle::current();
        let channel = Channel::new(move |body| {
            let tauri::ipc::InvokeResponseBody::Json(raw) = body else { return Ok(()) };
            let event: serde_json::Value = serde_json::from_str(&raw)?;
            if event["content"] == "Started." {
                once.call_once(|| {
                    let run = event["runId"].as_str().unwrap().to_owned();
                    let send = crate::provider_hub::steering::steer_generation(thread.clone(), run, "Use tabs".into());
                    runtime.spawn(async move { send.await.unwrap() });
                });
            }
            Ok(())
        });
        let (_tx, mut rx) = tokio::sync::watch::channel(false);
        let turn = run_external_harness_turn(&state, "claude-code", &chat, "Format it", None, false, &channel, &mut rx);
        let done = tokio::time::timeout(std::time::Duration::from_secs(20), turn).await.unwrap().unwrap();
        assert_eq!(done.answer, "Started.");
        let events = state.database().unwrap().session_events(&chat, None, None).unwrap();
        assert!(events.iter().any(|e| e.event_type == "turn_steered" && e.payload["content"] == "Use tabs"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn claude_turn_is_verbatim_asks_for_approval_and_journals_tools_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path().join("workspace");
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(ws.join("a.rs"), "old\n").unwrap();
        let script = write_mock_script(
            dir.path(),
            "claude",
            &r#"#!/bin/sh
read -r prompt; printf '%s\n' "$prompt" >> LOG
echo '{"type":"stream_event","session_id":"s1","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"Look"}}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":" first."}}}'
echo '{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"Look first."}]}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Editing."}}}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Editing."}]}}'
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"a.rs","old_string":"old","new_string":"new"}}]}}'
echo '{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"Edit","tool_use_id":"t1","input":{"file_path":"a.rs","old_string":"old","new_string":"new"}}}'
read -r reply; printf '%s\n' "$reply" >> LOG
echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"Updated"}]},"tool_use_result":{"filePath":"a.rs","structuredPatch":[{"oldStart":7,"oldLines":1,"newStart":7,"newLines":1,"lines":["-old","+new"]}]}}'
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t2","name":"Bash","input":{"command":"rm x"}}]}}'
echo '{"type":"control_request","request_id":"r2","request":{"subtype":"can_use_tool","tool_name":"Bash","tool_use_id":"t2","input":{"command":"rm x"}}}'
read -r reply; printf '%s\n' "$reply" >> LOG
echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t2","is_error":true,"content":"denied"}]}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Done."}}}'
echo '{"type":"result","is_error":false,"result":"Done."}'
cat >/dev/null
"#
            .replace("LOG", &dir.path().join("stdin.log").to_string_lossy()),
        );

        let state = Arc::new(crate::test_support::app_state(dir.path()));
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
        let decider = state.clone();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
                let event: serde_json::Value = serde_json::from_str(&raw).unwrap();
                if let (Some(id), false) = (
                    event["approval"]["id"].as_str(),
                    event["approval"]["closed"] == true,
                ) {
                    let allow = event["approval"]["name"] == "Edit";
                    decider.approvals.resolve(id, allow).unwrap();
                }
            }
            Ok(())
        });
        let (_tx, mut rx) = tokio::sync::watch::channel(false);
        // The mention and slash command stay exactly as typed.
        let out = run_external_harness_turn(
            &state,
            "claude-code",
            &conv_id,
            "/review @a.rs",
            None,
            false,
            &channel,
            &mut rx,
        )
        .await
        .unwrap();
        assert_eq!(out.answer, "Editing.\n\nDone.");

        let log = std::fs::read_to_string(dir.path().join("stdin.log")).unwrap();
        let sent: Vec<serde_json::Value> = log
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(sent[0]["message"]["content"], "/review @a.rs");
        assert_eq!(sent[1]["response"]["response"]["behavior"], "allow");
        assert_eq!(sent[2]["response"]["request_id"], "r2");
        assert_eq!(sent[2]["response"]["response"]["behavior"], "deny");

        let store = state.database().unwrap();
        assert_eq!(
            store.messages(&conv_id).unwrap().last().unwrap().reasoning,
            "Look first."
        );
        let events = store.session_events(&conv_id, None, None).unwrap();
        let order: Vec<_> = events
            .iter()
            .map(|event| event.event_type.as_str())
            .filter(|kind| {
                matches!(
                    *kind,
                    "reasoning" | "model_response" | "tool_call" | "tool_result"
                )
            })
            .collect();
        assert_eq!(
            order,
            [
                "reasoning",
                "model_response",
                "tool_call",
                "tool_result",
                "tool_call",
                "tool_result"
            ]
        );
        let results: Vec<_> = events
            .iter()
            .filter(|event| event.event_type == "tool_result")
            .collect();
        assert!(results[0].payload["result"]["changes"][0]["diff"]
            .as_str()
            .unwrap()
            .contains("@@ -7,1 +7,1 @@"));
        assert_eq!(results[1].payload["decision"], "denied");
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
            false,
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
        let mut second = ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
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
