//! The only execution provider linked into this feature is ONNX Runtime CPU.
#[cfg(feature = "cpu-embeddings")]
use super::assets;
use super::Result;
use std::path::Path;

pub const DIM: usize = 768;
pub trait Encoder {
    fn encode(&mut self, texts: &[&str]) -> Result<Vec<Vec<f32>>>;
    fn offsets(&self, text: &str) -> Result<Vec<(usize, usize)>>;
}

#[cfg(feature = "cpu-embeddings")]
pub struct Cpu {
    tokenizer: tokenizers::Tokenizer,
    session: ort::session::Session,
}

#[cfg(feature = "cpu-embeddings")]
impl Cpu {
    pub fn open(dir: &Path, threads: usize) -> Result<Self> {
        use ort::{ep::CPU, session::Session};
        let files = assets::verified(dir)?;
        tokenizers::utils::parallelism::set_parallelism(false);
        let tokenizer = tokenizers::Tokenizer::from_bytes(&files[1]).map_err(super::err)?;
        // ort permits one environment for the lifetime of the process, even after
        // a session has been unloaded. The environment holds no model weights.
        static ENV: std::sync::OnceLock<Result<ort::environment::Environment>> =
            std::sync::OnceLock::new();
        let env = ENV
            .get_or_init(|| {
                ort::init()
                    .with_telemetry(false)
                    .build()
                    .map_err(super::err)
            })
            .as_ref()
            .map_err(Clone::clone)?;
        let session = Session::builder(env)
            .map_err(super::err)?
            .with_no_environment_execution_providers()
            .map_err(super::err)?
            .with_execution_providers([CPU::default().build().error_on_failure()])
            .map_err(super::err)?
            .with_intra_threads(threads.clamp(1, if cfg!(test) { 8 } else { 2 }))
            .map_err(super::err)?
            .with_parallel_execution(false)
            .map_err(super::err)?
            .with_intra_op_spinning(false)
            .map_err(super::err)?
            .with_inter_op_spinning(false)
            .map_err(super::err)?
            .commit_from_memory(&files[0])
            .map_err(super::err)?;
        Ok(Self { tokenizer, session })
    }
}

#[cfg(feature = "cpu-embeddings")]
impl Encoder for Cpu {
    fn offsets(&self, text: &str) -> Result<Vec<(usize, usize)>> {
        Ok(self
            .tokenizer
            .encode(text, false)
            .map_err(super::err)?
            .get_offsets()
            .to_vec())
    }
    fn encode(&mut self, texts: &[&str]) -> Result<Vec<Vec<f32>>> {
        use ort::value::Tensor;
        let batch = texts.len();
        if !(1..=4).contains(&batch) || texts.iter().any(|t| t.trim().is_empty()) {
            return Err("Expected one to four nonempty inputs.".into());
        }
        let encoded = texts
            .iter()
            .map(|&t| self.tokenizer.encode(t, true).map_err(super::err))
            .collect::<Result<Vec<_>>>()?;
        let width = encoded.iter().map(|e| e.len()).max().unwrap_or_default();
        if width > 512 || width * batch > 1024 {
            return Err("Embedding input exceeds the CPU batch limit.".into());
        }
        let mut ids = vec![1i64; batch * width]; // RoBERTa <pad>
        let mut mask = vec![0i64; batch * width];
        for (i, item) in encoded.iter().enumerate() {
            for (j, &id) in item.get_ids().iter().enumerate() {
                ids[i * width + j] = id.into();
                mask[i * width + j] = 1;
            }
        }
        let tensor =
            |data: Vec<i64>| Tensor::from_array(([batch, width], data)).map_err(super::err);
        let mut inputs = vec![
            ("input_ids", tensor(ids)?),
            ("attention_mask", tensor(mask)?),
        ];
        if self
            .session
            .inputs()
            .iter()
            .any(|v| v.name() == "token_type_ids")
        {
            inputs.push(("token_type_ids", tensor(vec![0; batch * width])?));
        }
        let output = self.session.run(inputs).map_err(super::err)?;
        let (shape, values) = output[0].try_extract_tensor::<f32>().map_err(super::err)?;
        if **shape != [batch as i64, width as i64, DIM as i64] {
            return Err(format!("Unexpected Jina output {shape:?}"));
        }
        encoded
            .iter()
            .enumerate()
            .map(|(i, e)| {
                let offset = i * width * DIM;
                let mut v = vec![0f32; DIM];
                // Right padding is masked out. L2 normalization cancels the mean divisor.
                for token in values[offset..offset + e.len() * DIM].as_chunks::<DIM>().0 {
                    for (a, b) in v.iter_mut().zip(token) {
                        *a += b;
                    }
                }
                let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
                if !norm.is_finite() || norm <= f32::EPSILON {
                    return Err("Invalid Jina embedding.".into());
                }
                for x in &mut v {
                    *x /= norm;
                }
                Ok(v)
            })
            .collect()
    }
}

#[cfg(not(feature = "cpu-embeddings"))]
pub struct Cpu;
#[cfg(not(feature = "cpu-embeddings"))]
impl Cpu {
    pub fn open(_: &Path, _: usize) -> Result<Self> {
        Err("CPU embeddings are unavailable in this build.".into())
    }
}
#[cfg(not(feature = "cpu-embeddings"))]
impl Encoder for Cpu {
    fn encode(&mut self, _: &[&str]) -> Result<Vec<Vec<f32>>> {
        Err("CPU embeddings unavailable".into())
    }
    fn offsets(&self, _: &str) -> Result<Vec<(usize, usize)>> {
        Err("CPU embeddings unavailable".into())
    }
}
