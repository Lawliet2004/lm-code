//! Ready-made plugins: named bundles of MCP connectors, skills and rules.
//!
//! A bundle adds no new kind of authority. Its connectors and skills are the
//! reviewed entries of the existing catalogs, with their own sign-in, integrity
//! checks and permissions. Its rules are guidance text for the model. Adding a
//! bundle never connects an account; that stays a separate, visible step.
//!
//! User-authored command tools are a different thing: see [`crate::plugins`].

use crate::store::Store;
use serde::{Deserialize, Serialize};

const SETTING: &str = "plugin_bundles_v1";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rule {
    pub name: String,
    pub content: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bundle {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub overview: String,
    pub connectors: Vec<String>,
    pub skills: Vec<String>,
    pub rules: Vec<Rule>,
    /// Example requests the user can start from.
    pub prompts: Vec<String>,
    /// Servers of programs on this computer. The user reviews and adds them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub servers: Vec<Suggested>,
}

/// How to reach a program's own server: by a command or by an address.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Suggested {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub note: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleView {
    #[serde(flatten)]
    bundle: Bundle,
    installed: bool,
}

/// One added bundle.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Installed {
    id: String,
    /// The skills this bundle turned on. A skill the user had already turned
    /// on is not listed, so removing the bundle leaves it alone.
    #[serde(default)]
    skills: Vec<String>,
}

#[derive(Deserialize)]
struct Catalog {
    plugins: Vec<Bundle>,
}

fn catalog() -> Vec<Bundle> {
    serde_json::from_str::<Catalog>(include_str!("../../src/lib/pluginCatalog.json"))
        .expect("Bundled plugin catalog is valid")
        .plugins
}

fn bundle(id: &str) -> Result<Bundle, String> {
    catalog()
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| "Unknown plugin.".into())
}

/// The rules of every added bundle, ready to append to the skill guidance.
pub fn rules(store: &Store) -> Result<String, String> {
    let installed: Vec<Installed> = store.setting(SETTING)?;
    let mut out = String::new();
    for item in catalog()
        .iter()
        .filter(|item| installed.iter().any(|entry| entry.id == item.id))
    {
        for rule in &item.rules {
            out.push_str(&format!(
                "\n\nPlugin rule: {} / {}\n{}\n",
                item.name, rule.name, rule.content
            ));
        }
    }
    Ok(out)
}

/// Record an added bundle. Returns the active skills that result.
fn add(installed: &mut Vec<Installed>, active: &[String], item: &Bundle) -> Vec<String> {
    let mut next = active.to_vec();
    let mut turned_on = Vec::new();
    for skill in &item.skills {
        if !next.contains(skill) {
            next.push(skill.clone());
            turned_on.push(skill.clone());
        }
    }
    match installed.iter_mut().find(|entry| entry.id == item.id) {
        // Adding twice repairs a skill that was turned off, and keeps the
        // record of what the first add turned on.
        Some(entry) => entry.skills.extend(turned_on),
        None => installed.push(Installed {
            id: item.id.clone(),
            skills: turned_on,
        }),
    }
    next
}

/// Drop a bundle. Returns the active skills that remain.
fn drop_bundle(installed: &mut Vec<Installed>, active: &[String], id: &str) -> Vec<String> {
    let Some(index) = installed.iter().position(|entry| entry.id == id) else {
        return active.to_vec();
    };
    let removed = installed.remove(index);
    let mut next = active.to_vec();
    for skill in removed.skills {
        // Another added bundle may need the same skill. It takes the skill
        // over, so removing that one later still turns it off.
        let heir = installed
            .iter_mut()
            .find(|entry| bundle(&entry.id).is_ok_and(|item| item.skills.contains(&skill)));
        match heir {
            Some(entry) => {
                if !entry.skills.contains(&skill) {
                    entry.skills.push(skill);
                }
            }
            None => next.retain(|value| value != &skill),
        }
    }
    next
}

#[tauri::command(async)]
pub fn list_plugin_bundles(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<BundleView>, String> {
    let installed: Vec<Installed> = state.database()?.setting(SETTING)?;
    Ok(catalog()
        .into_iter()
        .map(|bundle| BundleView {
            installed: installed.iter().any(|entry| entry.id == bundle.id),
            bundle,
        })
        .collect())
}

/// Add a bundle: download and turn on its skills, then apply its rules.
#[tauri::command]
pub async fn install_plugin_bundle(
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> Result<(), String> {
    let item = bundle(&id)?;
    let skills = state.skills.lock().await.clone();
    for skill in &item.skills {
        if skills.update_status(skill)?.intact {
            continue;
        }
        if state.database()?.setting::<bool>("offline_mode")? {
            return Err("Offline mode is on, and this plugin has skills to download. Turn it off in Security settings first.".into());
        }
        skills.install(skill).await?;
    }
    // Taken after the download, so a slow network never blocks a chat.
    let _operation = state.operation.try_lock().map_err(|_| {
        "Wait for the current model operation to finish, then add the plugin again."
    })?;
    let store = state.database()?;
    let mut installed: Vec<Installed> = store.setting(SETTING)?;
    let active = add(&mut installed, &store.active_skills()?, &item);
    // Too much guidance would make every later chat fail, so refuse it here.
    skills
        .instructions(&active)
        .map_err(|error| format!("Could not turn on this plugin's skills: {error}"))?;
    store.save_active_skills(&active)?;
    store.save_setting(SETTING, &installed)
}

/// Remove a bundle: stop its rules and turn off the skills it turned on.
/// Connected accounts and downloaded skill files stay where they are.
#[tauri::command(async)]
pub fn remove_plugin_bundle(
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> Result<(), String> {
    bundle(&id)?;
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the current model operation to finish.")?;
    let store = state.database()?;
    let mut installed: Vec<Installed> = store.setting(SETTING)?;
    let active = drop_bundle(&mut installed, &store.active_skills()?, &id);
    store.save_active_skills(&active)?;
    store.save_setting(SETTING, &installed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn every_bundle_names_real_connectors_and_skills() {
        let value: serde_json::Value =
            serde_json::from_str(include_str!("../../src/lib/catalog.json")).unwrap();
        let names = |key: &str| -> HashSet<String> {
            value[key]
                .as_array()
                .unwrap()
                .iter()
                .map(|item| item["name"].as_str().unwrap().to_string())
                .collect()
        };
        let (connectors, skills) = (names("connectors"), names("skills"));
        let mut ids = HashSet::new();
        for item in catalog() {
            assert!(ids.insert(item.id.clone()), "duplicate {}", item.id);
            assert!(!item.rules.is_empty(), "{} has no rules", item.id);
            for server in &item.servers {
                assert!(
                    server.command.is_some() != server.url.is_some(),
                    "{}",
                    item.id
                );
                assert!(!server.note.is_empty(), "{} needs setup steps", item.id);
                if let Some(url) = &server.url {
                    assert!(
                        url.starts_with("http://127.0.0.1:"),
                        "a web service belongs in the catalog"
                    );
                }
            }
            for connector in &item.connectors {
                assert!(connectors.contains(connector), "{}: {connector}", item.id);
            }
            for skill in &item.skills {
                assert!(skills.contains(skill), "{}: {skill}", item.id);
                assert!(crate::skills::Skills::dependencies(skill).is_ok());
            }
        }
    }

    #[test]
    fn removing_a_bundle_keeps_skills_the_user_or_another_bundle_needs() {
        let mut first = bundle("deepwiki").unwrap();
        first.skills = vec!["wiki-architect".into(), "wiki-qa".into()];
        let mut installed = Vec::new();
        // The user had wiki-qa on before adding the plugin.
        let active = add(&mut installed, &["wiki-qa".into()], &first);
        assert_eq!(active, ["wiki-qa", "wiki-architect"]);
        assert_eq!(installed[0].skills, ["wiki-architect"]);
        // Adding again must not duplicate anything.
        assert_eq!(add(&mut installed, &active, &first), active);
        assert_eq!(installed.len(), 1);
        assert_eq!(installed[0].skills, ["wiki-architect"]);
        assert_eq!(
            drop_bundle(&mut installed, &active, "deepwiki"),
            ["wiki-qa"]
        );
        assert!(installed.is_empty());

        // GitHub holds a skill that DeepWiki also ships: DeepWiki inherits it.
        let mut installed = vec![
            Installed {
                id: "github".into(),
                skills: vec!["wiki-qa".into()],
            },
            Installed {
                id: "deepwiki".into(),
                skills: Vec::new(),
            },
        ];
        let active = vec!["wiki-qa".to_string()];
        assert_eq!(drop_bundle(&mut installed, &active, "github"), ["wiki-qa"]);
        assert!(drop_bundle(&mut installed, &active, "deepwiki").is_empty());
    }

    #[test]
    fn only_added_bundles_contribute_rules() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(&temp.path().join("bundles.sqlite")).unwrap();
        assert_eq!(rules(&store).unwrap(), "");
        let mut installed: Vec<Installed> = Vec::new();
        add(&mut installed, &[], &bundle("git-workflow").unwrap());
        store.save_setting(SETTING, &installed).unwrap();
        let text = rules(&store).unwrap();
        assert!(text.contains("Plugin rule: Git workflow / Commits"));
        assert!(!text.contains("GitHub"));
    }
}
