//! The configuration file an administrator or a device-management tool places
//! on a computer. It lives in a folder that needs administrator rights, so a
//! user cannot leave the organization by deleting application data.

use lmcode_enterprise_core::bundle::{SignedBundle, TrustedKey};
use serde::Deserialize;
use std::io::Read;
use std::path::{Path, PathBuf};

pub const SCHEMA: &str = "lmcode.managed/1";
const MAX_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedFile {
    pub schema: String,
    pub organization_id: String,
    #[serde(default)]
    pub organization_name: Option<String>,
    /// Where users of this device sign in. Absent on air-gapped devices.
    #[serde(default)]
    pub server_url: Option<String>,
    pub trusted_keys: Vec<TrustedKey>,
    /// Policies that apply without a server connection.
    #[serde(default)]
    pub bundle: Option<SignedBundle>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Loaded {
    Absent,
    Present {
        file: Box<ManagedFile>,
        warning: Option<String>,
    },
    /// The file exists but cannot be used. The device stays managed.
    Broken(String),
}

/// The fixed location. It never comes from an environment variable, because
/// the user controls those.
pub fn path() -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    return Some(PathBuf::from("/etc/lmcode/managed.json"));
    #[cfg(target_os = "macos")]
    return Some(PathBuf::from(
        "/Library/Application Support/LM Code/managed.json",
    ));
    #[cfg(windows)]
    {
        let mut buffer = [0u16; 260];
        // SAFETY: the call writes at most the length of the given buffer.
        let length = unsafe {
            windows::Win32::System::SystemInformation::GetSystemWindowsDirectoryW(Some(&mut buffer))
        } as usize;
        let folder = String::from_utf16_lossy(buffer.get(..length)?);
        let drive = folder.get(..3)?;
        return Some(PathBuf::from(format!(
            r"{drive}ProgramData\LM Code\managed.json"
        )));
    }
    #[allow(unreachable_code)]
    None
}

pub fn load() -> Loaded {
    path().map_or(Loaded::Absent, |path| load_from(&path))
}

pub fn load_from(path: &Path) -> Loaded {
    let broken = |message: &str| Loaded::Broken(format!("{message} ({})", path.display()));
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            return Loaded::Absent
        }
        Err(_) => return broken("The organization configuration file cannot be opened."),
    };
    let warning = writable_by_users(&file).then(|| {
        "The organization configuration file can be changed without administrator rights.".into()
    });
    let mut text = String::new();
    match file.take(MAX_BYTES + 1).read_to_string(&mut text) {
        Ok(length) if length as u64 <= MAX_BYTES => {}
        _ => return broken("The organization configuration file cannot be read."),
    }
    match serde_json::from_str::<ManagedFile>(&text) {
        Ok(file) if file.schema != SCHEMA => {
            broken("The organization configuration file needs another version of LM Code.")
        }
        Ok(file) if file.bundle.is_none() && file.server_url.is_none() => {
            broken("The organization configuration file has neither a policy nor a server address.")
        }
        Ok(file) => Loaded::Present {
            file: Box::new(file),
            warning,
        },
        Err(_) => broken("The organization configuration file is not valid."),
    }
}

#[cfg(unix)]
fn writable_by_users(file: &std::fs::File) -> bool {
    use std::os::unix::fs::MetadataExt;
    file.metadata()
        .is_ok_and(|meta| meta.uid() != 0 || meta.mode() & 0o022 != 0)
}
#[cfg(not(unix))]
fn writable_by_users(_file: &std::fs::File) -> bool {
    // Windows access lists are not inspected; the guide asks administrators
    // to deploy the file with the default ProgramData permissions.
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_file_is_personal_and_a_damaged_one_is_not() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("managed.json");
        assert_eq!(load_from(&path), Loaded::Absent);
        assert_eq!(load_from(&path.join("below-a-file")), Loaded::Absent);
        for text in [
            "",
            "{}",
            r#"{"schema":"lmcode.managed/2","organizationId":"o","trustedKeys":[],"serverUrl":"https://x.test"}"#,
            r#"{"schema":"lmcode.managed/1","organizationId":"o","trustedKeys":[]}"#,
        ] {
            std::fs::write(&path, text).unwrap();
            assert!(matches!(load_from(&path), Loaded::Broken(_)), "{text}");
        }
        std::fs::write(
            &path,
            r#"{"schema":"lmcode.managed/1","organizationId":"o","trustedKeys":[],"serverUrl":"https://x.test"}"#,
        )
        .unwrap();
        assert!(matches!(load_from(&path), Loaded::Present { .. }));
    }
}
