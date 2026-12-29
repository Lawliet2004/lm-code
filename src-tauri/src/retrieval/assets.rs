//! Pinned data files only. The app never downloads model code or runtime libraries.
use super::{err, Result};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    path::Path,
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
};

pub const REV: &str = "516f4baf13dec4ddddda8631e019b5737c8bc250";
const FILES: [(&str, usize, &str); 5] = [
    (
        "onnx/model_quantized.onnx",
        161895621,
        "ed45870251c9f0cf656e78aab0d37a23489066df8a222bb1c8caf8a45f2cb16d",
    ),
    (
        "tokenizer.json",
        2561316,
        "b01c78a902aa4facb2f47f95449f48e2f7bbfea5d2472ee2f6ce92323c6f86e5",
    ),
    (
        "tokenizer_config.json",
        493,
        "f477aeb15ff9f78d3c1ddf2361d2b0b8b20cf55220f839f29a37f3a18efddd89",
    ),
    (
        "special_tokens_map.json",
        280,
        "06e405a36dfe4b9604f484f6a1e619af1a7f7d09e34a8555eb0b77b66318067f",
    ),
    (
        "config.json",
        1216,
        "e426aa684c7f9a95c5f020aa855faf93a24f065f5fad0c9e17b124670cabdea6",
    ),
];

pub fn present(dir: &Path) -> bool {
    FILES.iter().all(|(path, size, _)| {
        dir.join(path)
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() == *size as u64)
    })
}

pub fn verified(dir: &Path) -> Result<Vec<Vec<u8>>> {
    let d = cap_std::fs::Dir::open_ambient_dir(dir, cap_std::ambient_authority()).map_err(err)?;
    FILES
        .iter()
        .map(|&(path, size, hash)| {
            let file = crate::workspace::open_file_no_links(
                &d,
                path,
                cap_std::fs::OpenOptions::new().read(true),
            )
            .map_err(err)?;
            let mut bytes = Vec::with_capacity(size);
            file.take(size as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(err)?;
            if bytes.len() != size || format!("{:x}", Sha256::digest(&bytes)) != hash {
                return Err(format!(
                    "Invalid Jina asset {path}. Reinstall the pinned model."
                ));
            }
            Ok(bytes)
        })
        .collect()
}

fn allowed(url: &reqwest::Url) -> bool {
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if !(host == "huggingface.co" || host.ends_with(".hf.co") || host.ends_with(".huggingface.co"))
    {
        return false;
    }
    if let Some(snapshot) = crate::enterprise::current() {
        use lmcode_enterprise_core::{
            classify::Level,
            evaluate::{PathAccess, ToolRequest},
            policy::ToolCategory,
        };
        return snapshot
            .rules(None)
            .policy
            .tool(ToolRequest {
                name: "retrieval_install",
                category: ToolCategory::Network,
                command: None,
                hosts: &[host.to_string()],
                connector: None,
                plugin: None,
                skill: None,
                paths: &[],
                access: PathAccess::Read,
                trusted_read: false,
                level: Level::Public,
            })
            .allowed();
    }
    true
}

pub async fn download(
    stage: &Path,
    state: &crate::AppState,
    cancel: &AtomicBool,
    progress: &AtomicU64,
) -> Result<()> {
    let check = || {
        if cancel.load(Ordering::Relaxed) {
            return Err("Download cancelled.".to_string());
        }
        if state.database()?.setting::<bool>("offline_mode")? {
            return Err("Offline mode is enabled. Import a local model folder.".to_string());
        }
        Ok(())
    };
    check()?;
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::custom(|a| {
            if a.previous().len() < 5 && allowed(a.url()) {
                a.follow()
            } else {
                a.stop()
            }
        }))
        .connect_timeout(std::time::Duration::from_secs(20))
        .read_timeout(std::time::Duration::from_secs(45))
        .build()
        .map_err(err)?;
    std::fs::create_dir(stage.join("onnx")).map_err(err)?;
    for (path, size, _) in FILES {
        check()?;
        let url = reqwest::Url::parse(&format!(
            "https://huggingface.co/jinaai/jina-embeddings-v2-base-code/resolve/{REV}/{path}"
        ))
        .map_err(err)?;
        if !allowed(&url) {
            return Err("Model downloads blocked by policy.".into());
        }
        let mut response = client
            .get(url)
            .send()
            .await
            .map_err(|e| err(e.without_url()))?;
        if !response.status().is_success() {
            return Err(format!("Model download failed ({})", response.status()));
        }
        let mut out = std::fs::File::create_new(stage.join(path)).map_err(err)?;
        let mut remaining = size;
        let mut last = std::time::Instant::now();
        while let Some(chunk) = response.chunk().await.map_err(|e| err(e.without_url()))? {
            if cancel.load(Ordering::Relaxed) || last.elapsed().as_millis() > 250 {
                check()?;
                if !allowed(response.url()) {
                    return Err("Model download no longer authorized.".into());
                }
                last = std::time::Instant::now();
            }
            remaining = remaining
                .checked_sub(chunk.len())
                .ok_or("Oversized model file.")?;
            out.write_all(&chunk).map_err(err)?;
            progress.fetch_add(chunk.len() as u64, Ordering::Relaxed);
        }
        if remaining != 0 {
            return Err(format!("Incomplete download of {path}."));
        }
    }
    check()
}

pub fn import(dir: &Path, stage: &Path) -> Result<()> {
    use lmcode_enterprise_core::paths::Access;
    for (path, _, _) in FILES {
        crate::enterprise::guard::file(Some(dir), path, Access::Read)?;
    }
    let files = verified(dir)?;
    for ((path, _, _), bytes) in FILES.into_iter().zip(files) {
        std::fs::write(stage.join(path), bytes).map_err(err)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restricts_download_origins_and_redirects() {
        for url in [
            "http://huggingface.co/file",
            "https://huggingface.co.example.com",
            "https://user@huggingface.co",
            "https://huggingface.co:8080",
            "https://localhost",
            "https://examplehf.co",
        ] {
            assert!(!allowed(&reqwest::Url::parse(url).unwrap()));
        }
    }
}
