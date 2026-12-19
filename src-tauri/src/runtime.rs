use crate::{runtime_config::RuntimeConfig, store::Preferences};
use serde::Serialize;
use std::path::PathBuf;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub phase: String,
    pub message: String,
    pub model_path: Option<String>,
    pub loaded_config: Option<RuntimeConfig>,
    pub effective_context_length: Option<u32>,
    pub gpu_offload: Option<GpuOffload>,
    pub projector: Option<ProjectorStatus>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectorStatus {
    pub path: String,
    pub offload: bool,
    pub file_bytes: u64,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GpuOffload {
    pub layers: u32,
    pub total_layers: u32,
}

impl Default for RuntimeStatus {
    fn default() -> Self {
        Self {
            phase: "stopped".into(),
            message: "Local GGUF runtime is disabled; use API providers or connected accounts."
                .into(),
            model_path: None,
            loaded_config: None,
            effective_context_length: None,
            gpu_offload: None,
            projector: None,
        }
    }
}

pub struct Runtime {
    pub status: RuntimeStatus,
    pub endpoint: String,
    pub api_key: String,
    pub context_length: u32,
    pub supports_images: bool,
}

impl Runtime {
    pub fn new(_log_path: PathBuf) -> Self {
        Self {
            status: RuntimeStatus::default(),
            endpoint: String::new(),
            api_key: String::new(),
            context_length: 0,
            supports_images: false,
        }
    }
    pub fn inspect(&mut self) -> RuntimeStatus {
        self.status.clone()
    }
    pub async fn load(
        &mut self,
        _preferences: &Preferences,
        _config: &RuntimeConfig,
    ) -> Result<RuntimeStatus, String> {
        Err("Local GGUF models are disabled in this build. Use an API provider or connected account.".into())
    }
    pub async fn stop(&mut self) -> Result<RuntimeStatus, String> {
        self.status = RuntimeStatus::default();
        Ok(self.status.clone())
    }
}
