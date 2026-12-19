//! Startup-only cleanup of the installer's bounded, recognizable staging layout.
use cap_std::fs::Dir;
use std::path::Path;

fn owned(name: &str, prefix: &str, suffix: &str) -> bool {
    name.strip_prefix(prefix)
        .and_then(|name| name.strip_suffix(suffix))
        .is_some_and(|random| {
            random.len() == 32 && random.bytes().all(|byte| byte.is_ascii_alphanumeric())
        })
}
fn entries(directory: &Dir) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    for entry in directory.entries().map_err(|error| error.to_string())? {
        if names.len() >= 1000 {
            return Err("Too many staging entries; automatic cleanup stopped.".into());
        }
        names.push(
            entry
                .map_err(|error| error.to_string())?
                .file_name()
                .to_string_lossy()
                .into_owned(),
        );
    }
    Ok(names)
}
fn regular(directory: &Dir, name: &str) -> bool {
    directory
        .symlink_metadata(name)
        .is_ok_and(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
}

/// A partial download left behind by an interrupted install.
///
/// The downloader writes `<name>.part` next to its destination: either
/// directly inside `<models>/` or inside a model's `<64-hex-digest>/`
/// directory. The startup collector must recognise those names, or an
/// interrupted multi-gigabyte download is never reclaimed and the app-data
/// directory grows without bound.
fn partial(name: &str) -> bool {
    name.ends_with(".part") && name.len() > ".part".len()
}
pub fn clean(root: &Path, runtime: bool) -> Result<usize, String> {
    if !root.exists() {
        return Ok(0);
    }
    let directory = Dir::open_ambient_dir(root, cap_std::ambient_authority())
        .map_err(|error| error.to_string())?;
    let mut removed = 0;
    for name in entries(&directory)? {
        if !runtime {
            if name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit()) {
                let metadata = directory
                    .symlink_metadata(&name)
                    .map_err(|e| e.to_string())?;
                if metadata.is_dir() && !metadata.file_type().is_symlink() {
                    let model = directory.open_dir(&name).map_err(|e| e.to_string())?;
                    for file in entries(&model)? {
                        if (owned(&file, ".lmcode-download-", ".part") || partial(&file))
                            && regular(&model, &file)
                        {
                            model.remove_file(&file).map_err(|e| e.to_string())?;
                            removed += 1;
                        }
                    }
                }
            }
            if (owned(&name, ".lmcode-download-", ".part") || partial(&name))
                && regular(&directory, &name)
            {
                directory
                    .remove_file(&name)
                    .map_err(|error| error.to_string())?;
                removed += 1;
            }
            continue;
        }
        let _ = name;
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn does_not_follow_a_bundle_junction() {
        use std::os::windows::process::CommandExt;
        let temp = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("llama-server.exe"), b"preserved").unwrap();
        let staging = temp
            .path()
            .join(format!(".lmcode-runtime-{}", "c".repeat(32)));
        std::fs::create_dir(&staging).unwrap();
        let output = std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", "New-Item -ItemType Junction -Path $env:LMCODE_RECOVERY_LINK -Target $env:LMCODE_RECOVERY_TARGET -ErrorAction Stop | Out-Null"])
            .env("LMCODE_RECOVERY_LINK", staging.join("bundle")).env("LMCODE_RECOVERY_TARGET", outside.path()).creation_flags(0x08000000).output().unwrap();
        assert!(output.status.success());
        assert!(clean(temp.path(), true).is_err());
        assert_eq!(
            std::fs::read(outside.path().join("llama-server.exe")).unwrap(),
            b"preserved"
        );
    }
    /// The downloader writes `<name>.part`; the collector must reclaim those
    /// or an interrupted multi-gigabyte download is never reclaimed.
    #[test]
    fn reclaims_the_partial_names_the_downloader_actually_writes() {
        let temp = tempfile::tempdir().unwrap();
        let digest = "a".repeat(64);
        let model_dir = temp.path().join(&digest);
        std::fs::create_dir_all(&model_dir).unwrap();
        std::fs::write(model_dir.join("model.gguf.part"), b"partial").unwrap();
        std::fs::write(model_dir.join("model.gguf"), b"keep").unwrap();
        std::fs::write(temp.path().join("catalog-model.gguf.part"), b"partial").unwrap();
        std::fs::write(temp.path().join("notes.txt"), b"keep").unwrap();

        assert_eq!(clean(temp.path(), false).unwrap(), 2);
        assert!(!model_dir.join("model.gguf.part").exists());
        assert!(!temp.path().join("catalog-model.gguf.part").exists());
        assert_eq!(
            std::fs::read(model_dir.join("model.gguf")).unwrap(),
            b"keep"
        );
        assert_eq!(
            std::fs::read(temp.path().join("notes.txt")).unwrap(),
            b"keep"
        );
    }
    #[test]
    fn removes_only_recognized_partial_layouts() {
        let temp = tempfile::tempdir().unwrap();
        let partial = format!(".lmcode-download-{}.part", "a".repeat(32));
        std::fs::write(temp.path().join(&partial), b"partial").unwrap();
        std::fs::write(temp.path().join("model.gguf"), b"keep").unwrap();
        assert_eq!(clean(temp.path(), false).unwrap(), 1);
        assert_eq!(
            std::fs::read(temp.path().join("model.gguf")).unwrap(),
            b"keep"
        );
    }
}
