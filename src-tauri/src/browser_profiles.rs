//! Profiles of the built-in browser: cookies and site data in folders of their own.
use crate::inspector_browser::{close_tabs_of, BrowserNavState, Jar, Jars};
use serde::{Deserialize, Serialize};
use sha2::Digest;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const KEY: &str = "browser_profiles_v1";
/// The profile of a tab that keeps nothing.
pub const PRIVATE: &str = "private";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    /// Clearing a profile gives it a new, empty folder. Open pages cannot bring the old data back.
    #[serde(default)]
    generation: u32,
}
pub fn list(store: &crate::store::Store) -> Result<Vec<Profile>, String> {
    store.setting(KEY)
}
fn name_of(profile: &Profile) -> String {
    format!("{}-{}", profile.id, profile.generation)
}
pub fn root(data_dir: &Path) -> PathBuf {
    data_dir.join("browser-profiles")
}
/// A profile that is gone counts as the shared one.
pub fn jar(profiles: &[Profile], data_dir: &Path, id: &str) -> Jar {
    if id == PRIVATE {
        return Jar::Private;
    }
    match profiles.iter().find(|profile| profile.id == id) {
        Some(profile) => {
            let name = name_of(profile);
            let hash = sha2::Sha256::digest(name.as_bytes());
            Jar::Own { folder: root(data_dir).join(name), id: hash[..16].try_into().unwrap_or_default() }
        }
        None => Jar::Shared,
    }
}
fn named(profiles: &[Profile], name: &str, except: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 40 {
        return Err("Give the profile a name of up to 40 characters.".into());
    }
    let taken = |other: &str| other.eq_ignore_ascii_case(name);
    if taken("default") || taken(PRIVATE) || profiles.iter().any(|profile| profile.id != except && taken(&profile.name)) {
        return Err("There is already a profile with this name.".into());
    }
    Ok(name.into())
}
/// Returns the list and whether open tabs of this profile have to start over.
pub fn change(store: &crate::store::Store, action: &str, id: &str, name: &str) -> Result<(Vec<Profile>, bool), String> {
    let mut profiles = list(store)?;
    let mut reset = false;
    match action {
        "add" => {
            if profiles.len() >= 20 {
                return Err("Keep at most 20 profiles.".into());
            }
            let name = named(&profiles, name, "")?;
            profiles.push(Profile { id: uuid::Uuid::new_v4().simple().to_string()[..12].into(), name, generation: 0 });
        }
        "rename" => {
            let name = named(&profiles, name, id)?;
            profiles.iter_mut().find(|profile| profile.id == id).ok_or("This profile no longer exists.")?.name = name;
        }
        "clear" => {
            profiles.iter_mut().find(|profile| profile.id == id).ok_or("This profile no longer exists.")?.generation += 1;
            reset = true;
        }
        "delete" => {
            profiles.retain(|profile| profile.id != id);
            reset = true;
        }
        _ => return Err("Unknown action.".into()),
    }
    store.save_setting(KEY, &profiles)?;
    Ok((profiles, reset))
}
/// Removes folders no profile uses. One that a page still holds goes at the next start.
pub fn sweep(profiles: &[Profile], data_dir: &Path) {
    let used: Vec<_> = profiles.iter().map(name_of).collect();
    for entry in std::fs::read_dir(root(data_dir)).into_iter().flatten().flatten() {
        if !used.iter().any(|name| entry.file_name() == name.as_str()) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// What the browser asks before it opens a tab.
pub fn jars(app: AppHandle) -> Jars {
    Jars(Box::new(move |id| {
        let state = app.state::<crate::AppState>();
        let list = list(&*state.database()?)?;
        Ok(jar(&list, &state.data_dir, id))
    }))
}

/// Lists and changes the profiles. Tabs of a cleared or deleted one start over.
#[tauri::command(async)]
pub fn browser_profiles(app: AppHandle, state: tauri::State<'_, crate::AppState>, nav: tauri::State<'_, BrowserNavState>, action: String, id: Option<String>, name: Option<String>) -> Result<Vec<Profile>, String> {
    if action == "list" {
        return list(&*state.database()?);
    }
    let id = id.unwrap_or_default();
    let (list, reset) = change(&*state.database()?, &action, &id, &name.unwrap_or_default())?;
    if reset {
        close_tabs_of(&app, &nav, &id);
        sweep(&list, &state.data_dir);
    }
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_cleared_profile_starts_in_an_empty_folder() {
        let dir = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open_memory().unwrap();
        let (list, _) = change(&store, "add", "", "  Work ").unwrap();
        let id = list[0].id.clone();
        assert_eq!(list[0].name, "Work");
        for taken in ["work", "Default", "private", " "] {
            assert!(change(&store, "add", "", taken).is_err(), "{taken}");
        }
        let folder = |list: &[Profile]| match jar(list, dir.path(), &id) { Jar::Own { folder, .. } => folder, other => panic!("{other:?}") };
        let first = folder(&list);
        std::fs::create_dir_all(first.join("cookies")).unwrap();
        assert!(!change(&store, "rename", &id, "Client").unwrap().1);
        let (list, reset) = change(&store, "clear", &id, "").unwrap();
        assert!(reset && folder(&list) != first);
        sweep(&list, dir.path());
        assert!(!first.exists());
        let (list, _) = change(&store, "delete", &id, "").unwrap();
        assert_eq!(jar(&list, dir.path(), &id), Jar::Shared);
        assert_eq!(jar(&list, dir.path(), PRIVATE), Jar::Private);
    }
}
