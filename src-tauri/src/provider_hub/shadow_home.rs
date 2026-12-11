//! Codex Shadow Home overlay layout materializer, modeled on T3 Code's
//! `CodexHomeLayout.ts`.
//!
//! When a Codex instance specifies a `shadow_home_path` (for example
//! `~/.codex-t3/personal`), LocalLM materializes an isolated directory whose
//! `auth.json`, `auth.lock`, and `models_cache*.json` remain strictly private
//! per instance while symlinking shared Codex state (`sessions`, `skills`,
//! `plugins`, `sqlite`, `config.toml`, etc.) from the shared `CODEX_HOME`.

use crate::provider_hub::process::{expand_tilde, user_home_dir};
use std::path::{Path, PathBuf};

/// Entries that MUST remain private per Codex account instance.
const PRIVATE_ENTRIES: &[&str] = &["auth.json", "auth.lock", "auth.json.lock", "models_cache.json"];

/// Entries kept local to the shadow home rather than symlinked.
const SHADOW_LOCAL_ENTRIES: &[&str] = &["log", "memories", "tmp", ".DS_Store"];

/// Shared Codex directories to symlink when present (or pre-created) in shared home.
const KNOWN_SHARED_DIRECTORIES: &[&str] = &[
    "sessions",
    "archived_sessions",
    "sqlite",
    "shell_snapshots",
    "worktrees",
    "skills",
    "plugins",
    "cache",
    "logs",
    "mcp-oauth-locks",
    "thread-writer-locks",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CodexHomeLayout {
    pub is_shadow_overlay: bool,
    pub shared_home: PathBuf,
    pub effective_home: Option<PathBuf>,
}

fn is_private_entry(name: &str) -> bool {
    if PRIVATE_ENTRIES.contains(&name) {
        return true;
    }
    name.starts_with("models_cache.") && name.ends_with(".json")
}

fn is_shadow_local_entry(name: &str) -> bool {
    SHADOW_LOCAL_ENTRIES.contains(&name)
}

/// Resolve the effective `CODEX_HOME` and shadow overlay layout for a Codex instance.
pub fn resolve_codex_home_layout(
    home_path: &str,
    shadow_home_path: &str,
    inherited_codex_home: Option<&str>,
) -> CodexHomeLayout {
    let default_shared = user_home_dir()
        .map(|h| h.join(".codex"))
        .unwrap_or_else(|| PathBuf::from(".codex"));

    let explicit_home = home_path.trim();
    let shared_home = if !explicit_home.is_empty() {
        expand_tilde(explicit_home)
    } else if let Some(inherited) = inherited_codex_home
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        expand_tilde(inherited)
    } else {
        default_shared
    };

    let explicit_shadow = shadow_home_path.trim();
    if explicit_shadow.is_empty() {
        return CodexHomeLayout {
            is_shadow_overlay: false,
            effective_home: (!explicit_home.is_empty()).then(|| shared_home.clone()),
            shared_home,
        };
    }

    let shadow = expand_tilde(explicit_shadow);
    CodexHomeLayout {
        is_shadow_overlay: true,
        shared_home,
        effective_home: Some(shadow),
    }
}

/// Materialize the shadow home symlink overlay on disk if `is_shadow_overlay` is true.
///
/// Guarantees:
/// - Rejects identical shared & shadow paths.
/// - Never symlinks private credential/cache files (`auth.json`, `auth.lock`, `models_cache*.json`).
/// - Removes any accidental symlink at a private entry path so credentials cannot leak into `shared_home`.
/// - Never clobbers non-symlink user files in `shadow_home`.
pub fn materialize_codex_shadow_home(layout: &CodexHomeLayout) -> Result<(), String> {
    if !layout.is_shadow_overlay {
        return Ok(());
    }
    let Some(shadow_dir) = layout.effective_home.as_deref() else {
        return Ok(());
    };
    if paths_match(&layout.shared_home, shadow_dir) {
        return Err(format!(
            "Codex shadow home '{}' must be different from CODEX_HOME '{}'.",
            shadow_dir.display(),
            layout.shared_home.display()
        ));
    }

    std::fs::create_dir_all(shadow_dir).map_err(|e| {
        format!(
            "Could not create Codex shadow home '{}': {e}",
            shadow_dir.display()
        )
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(shadow_dir, std::fs::Permissions::from_mode(0o700));
    }

    // Strip any accidental symlink for private entries so auth.json is strictly local.
    if let Ok(entries) = std::fs::read_dir(shadow_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if is_private_entry(&name_str) {
                if let Ok(meta) = std::fs::symlink_metadata(entry.path()) {
                    if meta.file_type().is_symlink() {
                        let _ = std::fs::remove_file(entry.path());
                    }
                }
            }
        }
    }

    if !layout.shared_home.exists() {
        return Ok(());
    }

    // Link existing shared entries (excluding private/local entries).
    if let Ok(entries) = std::fs::read_dir(&layout.shared_home) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if is_private_entry(&name_str) || is_shadow_local_entry(&name_str) {
                continue;
            }
            let target = entry.path();
            let link = shadow_dir.join(&name);
            ensure_symlink(&target, &link)?;
        }
    }

    // Ensure known shared subdirectories exist in shared_home if already created,
    // and link them when present.
    for dir_name in KNOWN_SHARED_DIRECTORIES {
        let target = layout.shared_home.join(dir_name);
        if target.exists() {
            let link = shadow_dir.join(dir_name);
            ensure_symlink(&target, &link)?;
        }
    }

    Ok(())
}

fn paths_match(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => a == b,
    }
}

fn ensure_symlink(target: &Path, link: &Path) -> Result<(), String> {
    match std::fs::symlink_metadata(link) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                if let Ok(existing_target) = std::fs::read_link(link) {
                    if existing_target == target {
                        return Ok(());
                    }
                }
                let _ = std::fs::remove_file(link);
            } else {
                // Keep pre-existing local file/dir untouched to avoid destructive overwrites.
                return Ok(());
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => {
            return Err(format!(
                "Could not inspect shadow home entry '{}': {e}",
                link.display()
            ));
        }
    }

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link).map_err(|e| {
            format!(
                "Could not link '{}' -> '{}': {e}",
                link.display(),
                target.display()
            )
        })
    }
    #[cfg(windows)]
    {
        let res = if target.is_dir() {
            std::os::windows::fs::symlink_dir(target, link)
        } else {
            std::os::windows::fs::symlink_file(target, link)
        };
        res.map_err(|e| {
            format!(
                "Could not link '{}' -> '{}': {e}",
                link.display(),
                target.display()
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shadow_home_links_shared_state_and_keeps_auth_private() {
        let temp = tempfile::tempdir().unwrap();
        let shared = temp.path().join("codex-shared");
        let shadow = temp.path().join("codex-personal");
        std::fs::create_dir_all(shared.join("skills")).unwrap();
        std::fs::create_dir_all(shared.join("sessions")).unwrap();
        std::fs::write(shared.join("config.toml"), "model = \"gpt-5\"\n").unwrap();
        std::fs::write(shared.join("auth.json"), "{\"access_token\":\"shared\"}").unwrap();
        std::fs::write(shared.join("models_cache.json"), "{}").unwrap();
        std::fs::write(shared.join("models_cache.t3.json"), "{}").unwrap();

        let layout = resolve_codex_home_layout(
            shared.to_str().unwrap(),
            shadow.to_str().unwrap(),
            None,
        );
        assert!(layout.is_shadow_overlay);
        materialize_codex_shadow_home(&layout).unwrap();

        assert!(shadow.join("skills").exists());
        assert!(shadow.join("sessions").exists());
        assert!(shadow.join("config.toml").exists());
        assert!(
            !shadow.join("auth.json").exists(),
            "auth.json must NEVER be symlinked into shadow home"
        );
        assert!(!shadow.join("models_cache.json").exists());
        assert!(!shadow.join("models_cache.t3.json").exists());

        #[cfg(unix)]
        {
            assert!(
                std::fs::symlink_metadata(shadow.join("skills"))
                    .unwrap()
                    .file_type()
                    .is_symlink()
            );
            assert!(
                std::fs::symlink_metadata(shadow.join("config.toml"))
                    .unwrap()
                    .file_type()
                    .is_symlink()
            );
        }
    }

    #[test]
    fn shadow_home_rejects_same_path_as_shared_home() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("codex");
        std::fs::create_dir_all(&dir).unwrap();
        let layout = resolve_codex_home_layout(dir.to_str().unwrap(), dir.to_str().unwrap(), None);
        let err = materialize_codex_shadow_home(&layout).unwrap_err();
        assert!(err.contains("must be different"));
    }
}
