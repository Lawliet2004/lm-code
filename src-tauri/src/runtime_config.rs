use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeConfig {
    pub context_length: u32,
    pub gpu_layers: i32,
    pub cpu_threads: u32,
    pub batch_size: u32,
    pub micro_batch_size: u32,
    pub flash_attention: bool,
    pub cache_type_k: CacheType,
    pub cache_type_v: CacheType,
    pub offload_kv_cache: bool,
    pub mmap: bool,
    #[serde(default = "default_enabled")]
    pub vision_enabled: bool,
    #[serde(default = "default_enabled")]
    pub offload_projector: bool,
    #[serde(default = "default_inference_slots")]
    pub inference_slots: u32,
}

fn default_inference_slots() -> u32 {
    1
}
fn default_enabled() -> bool {
    true
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum CacheType {
    F16,
    Q8_0,
    Q4_0,
}

impl Default for RuntimeConfig {
    fn default() -> Self {
        Self {
            context_length: 32768,
            gpu_layers: -1,
            cpu_threads: 6,
            batch_size: 512,
            micro_batch_size: 128,
            flash_attention: true,
            cache_type_k: CacheType::Q8_0,
            cache_type_v: CacheType::Q8_0,
            offload_kv_cache: true,
            mmap: true,
            vision_enabled: true,
            offload_projector: true,
            inference_slots: 1,
        }
    }
}

impl RuntimeConfig {
    pub fn validate(&self) -> Result<(), String> {
        if !(128..=2_097_152).contains(&self.context_length) {
            return Err("Context must be between 128 and 2097152 tokens.".into());
        }
        if !(-1..=999).contains(&self.gpu_layers) {
            return Err("GPU layers must be -1 (automatic), 0 (CPU), or 1–999.".into());
        }
        if !(1..=256).contains(&self.cpu_threads) {
            return Err("CPU threads must be between 1 and 256.".into());
        }
        if !(1..=8192).contains(&self.batch_size) {
            return Err("Batch size must be between 1 and 8192.".into());
        }
        if self.micro_batch_size == 0 || self.micro_batch_size > self.batch_size {
            return Err("Micro batch size must be positive and no larger than batch size.".into());
        }
        if !self.flash_attention && self.cache_type_v != CacheType::F16 {
            return Err("Quantized value cache requires Flash Attention.".into());
        }
        if !(1..=2).contains(&self.inference_slots) {
            return Err("Inference slots must be 1 or 2.".into());
        }
        Ok(())
    }
}
