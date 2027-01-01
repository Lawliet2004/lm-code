//! What Settings → Security tells about this computer, read from the system itself.
use crate::AppState;
use serde::Serialize;
use std::path::Path;

type R<T> = Result<T, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    /// The system's own store that protects keys and tokens.
    vault: &'static str,
    saved_secrets: usize,
    /// Whether other accounts on this computer can open the data folder. Not known on Windows.
    private: Option<bool>,
}

fn vault_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "macOS Keychain"
    } else if cfg!(windows) {
        "Windows Credential Manager"
    } else {
        "system keyring"
    }
}

/// Only this account may read threads and settings. Home folders are often open to others.
pub fn make_private(folder: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let Ok(meta) = std::fs::metadata(folder) else { return };
        if meta.permissions().mode() & 0o077 != 0 {
            if let Err(error) = std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700)) {
                eprintln!("Could not close the data folder for other accounts: {error}");
            }
        }
    }
    #[cfg(not(unix))]
    let _ = folder;
}
fn is_private(folder: &Path) -> Option<bool> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(folder).ok().map(|meta| meta.permissions().mode() & 0o077 == 0)
    }
    #[cfg(not(unix))]
    {
        let _ = folder;
        None
    }
}

#[tauri::command(async)]
pub fn security_overview(state: tauri::State<'_, AppState>) -> Overview {
    let secrets = std::fs::read_dir(state.data_dir.join("credentials"))
        .map(|entries| entries.flatten().filter(|entry| entry.path().extension().is_some_and(|end| end == "sealed")).count())
        .unwrap_or(0);
    Overview { vault: vault_name(), saved_secrets: secrets, private: is_private(&state.data_dir) }
}

/// Stores and reads a value that means nothing. It can make the system ask for the keyring's password.
#[tauri::command(async)]
pub fn check_vault(state: tauri::State<'_, AppState>) -> R<()> {
    const ID: &str = "security-check";
    state.vault.save(ID, b"works")?;
    let found = state.vault.load(ID)?;
    state.vault.clear(ID)?;
    if found.as_deref() == Some(b"works".as_slice()) { Ok(()) } else { Err("The saved value came back changed.".into()) }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn the_data_folder_is_closed_for_other_accounts() {
        let folder = tempfile::tempdir().unwrap();
        std::fs::set_permissions(folder.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(is_private(folder.path()), Some(false));
        make_private(folder.path());
        assert_eq!(is_private(folder.path()), Some(true));
        assert_eq!(std::fs::metadata(folder.path()).unwrap().permissions().mode() & 0o777, 0o700);
        make_private(&folder.path().join("missing"));
    }
}
