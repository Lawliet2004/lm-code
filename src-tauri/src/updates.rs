//! Tells whether a newer LM Code was released. It never downloads or installs one.
use crate::{store::now, AppState};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

type R<T> = Result<T, String>;
const SETTINGS: &str = "updates_v1";
const HOST: &str = "api.github.com";
const LATEST: &str = "https://api.github.com/repos/Lawliet2004/lm-code/releases/latest";
const PAGES: &str = "https://github.com/Lawliet2004/lm-code/releases/";
const DAY: i64 = 86_400_000;

#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Release {
    version: String,
    name: String,
    notes: String,
    page: String,
    published: String,
    /// A file for this system is part of the release.
    fits: bool,
}
#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Saved {
    /// Look once a day. Off until someone turns it on.
    automatic: bool,
    checked_at: i64,
    latest: Option<Release>,
    /// Hide the hint for this version.
    skipped: String,
}

#[derive(Deserialize)]
struct Answer {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    html_url: String,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<Asset>,
}
#[derive(Deserialize)]
struct Asset {
    name: String,
}

fn numbers(version: &str) -> Vec<u64> {
    version.trim().trim_start_matches(['v', 'V']).split(['-', '+']).next().unwrap_or("").split('.').map(|part| part.parse().unwrap_or(0)).collect()
}
/// `0.10.0` is newer than `0.9.3`. A test version is older than its release.
fn newer(found: &str, current: &str) -> bool {
    let (mut a, mut b) = (numbers(found), numbers(current));
    let length = a.len().max(b.len());
    a.resize(length, 0);
    b.resize(length, 0);
    a > b || a == b && current.contains('-') && !found.contains('-')
}
fn fits(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    let own_chip = match std::env::consts::ARCH {
        "aarch64" => !["x64", "x86_64", "amd64"].iter().any(|chip| name.contains(chip)),
        _ => !["aarch64", "arm64"].iter().any(|chip| name.contains(chip)),
    };
    own_chip && match std::env::consts::OS {
        "windows" => name.ends_with(".exe") || name.ends_with(".msi"),
        "macos" => name.ends_with(".dmg"),
        _ => name.ends_with(".appimage") || name.ends_with(".deb") || name.ends_with(".rpm"),
    }
}
fn read(text: &str) -> R<Release> {
    let answer: Answer = serde_json::from_str(text).map_err(|_| "GitHub sent an answer LM Code cannot read.")?;
    if !answer.html_url.starts_with(PAGES) {
        return Err("GitHub named an unexpected page.".into());
    }
    Ok(Release {
        fits: answer.assets.iter().any(|asset| fits(&asset.name)),
        version: answer.tag_name.trim_start_matches('v').chars().take(40).collect(),
        name: answer.name.unwrap_or_default().chars().take(200).collect(),
        notes: answer.body.unwrap_or_default().chars().take(20_000).collect(),
        page: answer.html_url,
        published: answer.published_at.unwrap_or_default(),
    })
}

async fn ask(state: &AppState) -> R<Release> {
    if state.database()?.setting::<bool>("offline_mode")? {
        return Err("Offline mode is on. Turn it off to look for updates.".into());
    }
    crate::enterprise::guard::download("update_check", HOST)?;
    let client = crate::http_client::client(crate::http_client::Policy::no_redirects(Duration::from_secs(15)), "Could not look for updates")?;
    let answer = client
        .get(LATEST)
        // GitHub requires a name. Nothing else about this computer is sent.
        .header("user-agent", "LM-Code")
        .header("accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| "GitHub cannot be reached. Check your connection.")?;
    match answer.status().as_u16() {
        200 => {}
        403 | 429 => return Err("GitHub gets too many requests from this network. Try again in an hour.".into()),
        404 => return Err("No release was found.".into()),
        code => return Err(format!("GitHub answered with an error ({code}).")),
    }
    let text = answer.text().await.map_err(|_| "GitHub's answer was cut off.")?;
    if text.len() > 2_000_000 {
        return Err("GitHub's answer is too large.".into());
    }
    read(&text)
}
async fn look(state: &AppState) -> R<Saved> {
    let release = ask(state).await?;
    let store = state.database()?;
    let mut saved: Saved = store.setting(SETTINGS)?;
    saved.checked_at = now();
    saved.latest = Some(release);
    store.save_setting(SETTINGS, &saved)?;
    Ok(saved)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    current: String,
    automatic: bool,
    checked_at: i64,
    /// Only set when it is newer than this app.
    update: Option<Release>,
    skipped: bool,
}
fn view(app: &AppHandle, saved: Saved) -> View {
    let current = app.package_info().version.to_string();
    let update = saved.latest.filter(|release| newer(&release.version, &current));
    View { skipped: update.as_ref().is_some_and(|release| release.version == saved.skipped), current, automatic: saved.automatic, checked_at: saved.checked_at, update }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Change {
    automatic: Option<bool>,
    skip: Option<String>,
}
#[tauri::command(async)]
pub fn updates(app: AppHandle, state: tauri::State<'_, AppState>, change: Option<Change>) -> R<View> {
    let store = state.database()?;
    let mut saved: Saved = store.setting(SETTINGS)?;
    if let Some(change) = change {
        saved.automatic = change.automatic.unwrap_or(saved.automatic);
        saved.skipped = change.skip.unwrap_or(saved.skipped);
        store.save_setting(SETTINGS, &saved)?;
    }
    Ok(view(&app, saved))
}
#[tauri::command]
pub async fn check_for_updates(app: AppHandle, state: tauri::State<'_, AppState>) -> R<View> {
    Ok(view(&app, look(&state).await?))
}

/// Looks once a day when someone asked for that.
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(40)).await;
        loop {
            let state = app.state::<AppState>();
            let due = state.database().and_then(|store| store.setting::<Saved>(SETTINGS)).is_ok_and(|saved| saved.automatic && now() - saved.checked_at >= DAY);
            if due {
                match look(&state).await {
                    Ok(saved) => {
                        let view = view(&app, saved);
                        if view.update.is_some() && !view.skipped {
                            let _ = app.emit("update-available", &view);
                        }
                    }
                    Err(error) => crate::log::info(&format!("No update check: {error}")),
                }
            }
            tokio::time::sleep(Duration::from_secs(3600)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_as_numbers() {
        for (found, current) in [("v0.2.0", "0.1.9"), ("0.10.0", "0.9.3"), ("1.0", "0.9.9"), ("0.2.0", "0.2.0-beta.1")] {
            assert!(newer(found, current), "{found} {current}");
            assert!(!newer(current, found), "{current} {found}");
        }
        assert!(!newer("0.1.2", "v0.1.2") && !newer("nonsense", "0.1.2"));
    }

    #[test]
    fn a_release_is_read_and_matched_to_this_system() {
        let release = read(r###"{"tag_name":"v0.3.0","name":"LM Code 0.3","body":"## New","html_url":"https://github.com/Lawliet2004/lm-code/releases/tag/v0.3.0",
            "published_at":"2027-01-01T00:00:00Z","assets":[{"name":"LM.Code_0.3.0_amd64.deb"},{"name":"LM.Code_0.3.0_arm64.deb"},{"name":"LM.Code_0.3.0_x64-setup.exe"},{"name":"LM.Code_0.3.0_aarch64.dmg"},{"name":"LM.Code_0.3.0_x64.dmg"}]}"###).unwrap();
        assert_eq!((release.version.as_str(), release.fits), ("0.3.0", true));
        assert!(!fits("SHA256SUMS") && !fits("source.zip"));
        assert!(read(r#"{"tag_name":"v9","html_url":"https://evil.example/x"}"#).is_err());
    }
}
