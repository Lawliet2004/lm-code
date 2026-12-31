//! Copying a repository to this computer, and publishing a local one to a host.
use super::*;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tauri::Emitter;

/// The accounts and organizations the GitHub CLI can create repositories in.
pub(super) async fn github_owners() -> R<Vec<String>> {
    let me = run_gh(".", &["api", "user", "--jq", ".login"]).await?;
    let groups = run_gh(".", &["api", "user/orgs", "--paginate", "--jq", ".[].login"]).await.unwrap_or_default();
    Ok(me.lines().chain(groups.lines()).map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
}

fn repository_name(name: &str) -> R<&str> {
    let name = name.trim();
    let fits = !name.is_empty()
        && name.len() <= 100
        && !name.starts_with(['-', '.'])
        && !name.to_ascii_lowercase().ends_with(".git")
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    fits.then_some(name).ok_or_else(|| "Use letters, numbers, dots, dashes and underscores for the name.".into())
}

fn owner_name(owner: &str) -> R<&str> {
    let owner = owner.trim();
    let fits = !owner.is_empty() && owner.len() <= 200 && !owner.starts_with('-') && !owner.chars().any(char::is_control);
    fits.then_some(owner).ok_or_else(|| "Choose where the repository should belong.".into())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Publish {
    kind: String,
    #[serde(default)]
    connection: Option<String>,
    owner: String,
    name: String,
    private: bool,
    /// Reach the new repository over SSH instead of HTTPS.
    #[serde(default)]
    ssh: bool,
}

#[tauri::command]
pub async fn repository_publish(state: tauri::State<'_, crate::AppState>, root: String, request: Publish) -> Result<Value, String> {
    let _guard = state.operation.try_lock().map_err(|_| "An agent is working. Try again when it finishes.")?;
    let root = bound_root(&state, &root)?;
    let access = {
        let store = state.database()?;
        if store.setting::<bool>("offline_mode")? {
            return Err("Offline mode is on. Turn it off to publish this project.".into());
        }
        connections::Access::new(&store, state.vault.clone())?
    };
    publish(&access, &root, request).await
}

pub(super) async fn publish(access: &connections::Access, root: &str, request: Publish) -> R {
    let (owner, name) = (owner_name(&request.owner)?, repository_name(&request.name)?);
    if git(root, &["rev-parse", "--verify", "HEAD"]).await.is_err() {
        return Err("Make a first commit, then publish this project.".into());
    }
    if git(root, &["branch", "--show-current"]).await?.trim().is_empty() {
        return Err("Switch to a branch before publishing this project.".into());
    }
    let remotes = git(root, &["remote"]).await?;
    // An existing address is never replaced.
    let taken = |name: &str| remotes.lines().any(|r| r.trim() == name);
    let remote = ["origin", request.kind.as_str()]
        .into_iter()
        .find(|r| !taken(r))
        .ok_or("This project is already connected to a repository there.")?;
    validate_remote_name(remote)?;
    if request.kind == "github" {
        let full = format!("{owner}/{name}");
        let visibility = if request.private { "--private" } else { "--public" };
        let made = run_gh(root, &["repo", "create", &full, visibility, "--source", ".", "--remote", remote]).await?;
        let url = made.lines().map(str::trim).find(|l| l.starts_with("https://")).unwrap_or("").to_string();
        return push(root, remote, url).await;
    }
    let id = request.connection.as_deref().ok_or("Connect this service first.")?;
    let cx = connections::connected(access, id).await?;
    if cx.place.kind.id() != request.kind {
        return Err("Connect this service first.".into());
    }
    let made = forge(cx.place.kind).create_repository(&cx, owner, name, request.private).await?;
    let address = match &made.ssh {
        Some(ssh) if request.ssh => ssh.clone(),
        _ => made.https.clone(),
    };
    clone_address(&address).map_err(|_| format!("The repository was created at {}, but its Git address is not usable.", made.url))?;
    git(root, &["remote", "add", remote, &address]).await?;
    push(root, remote, made.url).await
}

async fn push(root: &str, remote: &str, url: String) -> R {
    git(root, &["push", "-u", remote, "HEAD"]).await.map_err(|error| {
        format!("The repository was created{}, but Git could not push to it. Sign in to Git for this server, then push again. {}",
            if url.is_empty() { String::new() } else { format!(" at {url}") }, error.trim())
    })?;
    Ok(json!({ "url": url, "remote": remote }))
}

/// Only addresses that reach a server. Git also accepts forms that run programs.
fn clone_address(typed: &str) -> R<String> {
    let typed = typed.trim();
    let wrong = "Enter a repository address, such as https://github.com/owner/name.";
    if typed.is_empty() || typed.len() > 2048 || typed.starts_with('-') || typed.chars().any(|c| c.is_control() || c == ' ') || typed.contains("::") {
        return Err(wrong.into());
    }
    if let Some((scheme, _)) = typed.split_once("://") {
        let parsed = reqwest::Url::parse(typed).map_err(|_| wrong)?;
        if !matches!(scheme.to_ascii_lowercase().as_str(), "https" | "http" | "ssh") || parsed.path().trim_matches('/').is_empty() {
            return Err(wrong.into());
        }
        if parsed.host_str().is_none_or(|h| h.starts_with('-')) || parsed.username().starts_with('-') {
            return Err(wrong.into());
        }
        if parsed.password().is_some() {
            return Err("Remove the password from the address. Git asks your credential helper for it.".into());
        }
        return Ok(typed.into());
    }
    if parse_address(typed).is_some_and(|a| !a.host.starts_with('-') && a.path.contains('/')) {
        return Ok(typed.into());
    }
    // `owner/name` is how GitHub repositories are usually written.
    match typed.split('/').collect::<Vec<_>>().as_slice() {
        [owner, name] if repository_name(owner).is_ok() && repository_name(name.trim_end_matches(".git")).is_ok() => {
            Ok(format!("https://github.com/{owner}/{}.git", name.trim_end_matches(".git")))
        }
        _ => Err(wrong.into()),
    }
}

fn folder_name(address: &str) -> Option<String> {
    let name = address.trim_end_matches('/').rsplit(['/', ':']).next()?;
    let name = decode(name.strip_suffix(".git").unwrap_or(name));
    folder(&name).ok().map(String::from)
}

fn folder(name: &str) -> R<&str> {
    let name = name.trim();
    let fits = !name.is_empty()
        && name.len() <= 200
        && !matches!(name, "." | "..")
        && !name.starts_with('-')
        && !name.ends_with('.')
        && !name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'));
    fits.then_some(name).ok_or_else(|| "Enter a name for the new folder.".into())
}

static RUNNING: LazyLock<Mutex<HashMap<String, tokio::sync::watch::Sender<bool>>>> = LazyLock::new(Default::default);

#[tauri::command]
pub fn repository_clone_cancel(id: String) -> Result<(), String> {
    if let Some(stop) = RUNNING.lock().map_err(|e| e.to_string())?.get(&id) {
        let _ = stop.send(true);
    }
    Ok(())
}

/// Copy a repository into a new folder. `repository-clone` events tell how far it is.
#[tauri::command]
pub async fn repository_clone(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    id: String,
    url: String,
    parent: String,
    name: Option<String>,
    host_folders: Option<bool>,
) -> Result<Value, String> {
    if state.database()?.setting::<bool>("offline_mode")? {
        return Err("Offline mode is on. Turn it off to clone a repository.".into());
    }
    if id.is_empty() || id.len() > 80 {
        return Err("Start the clone again.".into());
    }
    let (stop, stopped) = tokio::sync::watch::channel(false);
    RUNNING.lock().map_err(|e| e.to_string())?.insert(id.clone(), stop);
    let report = |phase: &str, percent: Option<u64>| {
        let _ = app.emit("repository-clone", json!({ "id": id, "phase": phase, "percent": percent }));
    };
    let result = match destination(&url, &parent, host_folders.unwrap_or(false)) {
        Ok(parent) => clone(&url, &parent, name.as_deref(), stopped, &report).await,
        Err(error) => Err(error),
    };
    if let Ok(mut running) = RUNNING.lock() {
        running.remove(&id);
    }
    Ok(json!({ "path": result?.to_string_lossy() }))
}

/// The folder a clone goes into. `~` is the home folder, and `host_folders` sorts
/// clones by server and owner, as `ghq` does.
fn destination(url: &str, parent: &str, host_folders: bool) -> R<PathBuf> {
    let parent = parent.trim();
    let home = || crate::provider_hub::process::user_home_dir().ok_or("Choose a folder to clone into.");
    let mut path = match parent.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => home()?.join(rest.trim_start_matches(['/', '\\'])),
        _ if parent.is_empty() => home()?,
        _ => PathBuf::from(parent),
    };
    if !path.is_absolute() || !path.is_dir() {
        return Err("Choose an existing folder to clone into.".into());
    }
    if host_folders {
        let address = parse_address(&clone_address(url)?).ok_or("Enter a repository address.")?;
        let owner = address.path.trim_matches('/').rsplit_once('/').map_or("", |(owner, _)| owner);
        path.push(folder(&address.host)?);
        for part in owner.split('/').filter(|p| !p.is_empty()) {
            path.push(folder(&decode(part))?);
        }
        std::fs::create_dir_all(&path).map_err(|error| format!("Cannot create a folder here: {error}"))?;
    }
    Ok(path)
}

async fn clone(
    url: &str,
    parent: &Path,
    name: Option<&str>,
    mut stopped: tokio::sync::watch::Receiver<bool>,
    report: &(dyn Fn(&str, Option<u64>) + Send + Sync),
) -> R<PathBuf> {
    let address = clone_address(url)?;
    let name = match name.map(str::trim).filter(|n| !n.is_empty()) {
        Some(name) => folder(name)?.to_string(),
        None => folder_name(&address).ok_or("Enter a name for the new folder.")?,
    };
    let target = parent.join(&name);
    // Creating it here proves that the folder is new, so a failed clone may remove it.
    std::fs::create_dir(&target).map_err(|error| match error.kind() {
        std::io::ErrorKind::AlreadyExists => format!("There is already a folder named {name} here."),
        _ => format!("Cannot create a folder here: {error}"),
    })?;
    let result = run_clone(&address, &target, &mut stopped, report).await;
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&target);
    }
    result.map(|()| target)
}

async fn run_clone(
    address: &str,
    target: &Path,
    stopped: &mut tokio::sync::watch::Receiver<bool>,
    report: &(dyn Fn(&str, Option<u64>) + Send + Sync),
) -> R<()> {
    use tokio::io::AsyncReadExt;
    let mut command = tokio::process::Command::new("git");
    for name in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_CONFIG", "GIT_CONFIG_COUNT"] {
        command.env_remove(name);
    }
    command
        .args(["clone", "--progress", "--"])
        .arg(address)
        .arg(target)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = crate::execution::managed_spawn(command).map_err(|e| format!("Cannot run Git: {e}"))?;
    let mut output = child.stderr().take().ok_or("Cannot read Git's progress.")?;
    let work = async {
        let mut line = Vec::new();
        let mut last = Vec::new();
        let mut chunk = [0u8; 4096];
        let mut shown = (String::new(), None);
        loop {
            let read = output.read(&mut chunk).await.map_err(|e| e.to_string())?;
            for byte in &chunk[..read] {
                if !matches!(byte, b'\r' | b'\n') {
                    if line.len() < 2000 {
                        line.push(*byte);
                    }
                    continue;
                }
                let text = String::from_utf8_lossy(&line).trim().to_string();
                line.clear();
                match progress(&text) {
                    Some(now) if now != shown => {
                        report(&now.0, now.1);
                        shown = now;
                    }
                    Some(_) => {}
                    None if !text.is_empty() && !text.starts_with("Cloning into") => {
                        last.push(text);
                        if last.len() > 8 {
                            last.remove(0);
                        }
                    }
                    None => {}
                }
            }
            if read == 0 {
                break;
            }
        }
        let status = child.wait().await.map_err(|e| e.to_string())?;
        if status.success() { Ok(()) } else { Err(explain(&last.join("\n"))) }
    };
    tokio::select! {
        result = work => result,
        _ = stopped.wait_for(|stop| *stop) => Err("The clone was cancelled.".into()),
        _ = tokio::time::sleep(std::time::Duration::from_secs(3600)) => Err("The clone did not finish within an hour.".into()),
    }
}

/// `Receiving objects:  45% (450/1000), 1.2 MiB` as its name and percentage.
fn progress(line: &str) -> Option<(String, Option<u64>)> {
    let line = line.strip_prefix("remote: ").unwrap_or(line);
    let (name, rest) = line.split_once(':')?;
    let known = ["Enumerating objects", "Counting objects", "Compressing objects", "Receiving objects", "Resolving deltas", "Updating files", "Filtering content"];
    known.contains(&name).then(|| (name.to_string(), rest.trim().split('%').next().and_then(|n| n.trim().parse().ok())))
}

fn explain(error: &str) -> String {
    let lower = error.to_lowercase();
    let hint = if lower.contains("could not read username") || lower.contains("authentication failed") || lower.contains("permission denied") {
        "Git is not signed in to this server, or the account may not read this repository. "
    } else if lower.contains("host key verification failed") {
        "This server is not in your known SSH hosts yet. Connect to it once in a terminal. "
    } else if lower.contains("not found") {
        "This repository does not exist, or your account cannot see it. "
    } else if lower.contains("could not resolve host") {
        "The server was not found. Check the address and your connection. "
    } else {
        ""
    };
    format!("{hint}{}", if error.is_empty() { "Git could not clone this repository." } else { error })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_addresses_of_servers_are_cloned() {
        for (typed, expected) in [
            ("https://gitlab.com/a/b/c.git", "https://gitlab.com/a/b/c.git"),
            ("git@github.com:owner/name.git", "git@github.com:owner/name.git"),
            ("ssh://git@host:7999/P/r.git", "ssh://git@host:7999/P/r.git"),
            (" owner/name ", "https://github.com/owner/name.git"),
        ] {
            assert_eq!(clone_address(typed).as_deref(), Ok(expected));
        }
        for typed in [
            "", "--upload-pack=x", "ext::sh -c x", "file:///etc", "/home/me/x", "C:\\x\\y", "https://host",
            "https://me:secret@host/a/b", "ssh://-oProxyCommand=x/a/b", "-x@host:a/b", "a/b/c", "git@-host:a/b",
        ] {
            assert!(clone_address(typed).is_err(), "{typed}");
        }
        assert_eq!(folder_name("https://x.co/a/My%20App.git").as_deref(), Some("My App"));
        assert_eq!(folder_name("git@x.co:app.git").as_deref(), Some("app"));
        assert!(folder("a/b").is_err() && folder("..").is_err() && folder("ok").is_ok());
    }

    #[test]
    fn progress_lines_are_read() {
        assert_eq!(progress("Receiving objects:  45% (450/1000), 1.2 MiB"), Some(("Receiving objects".into(), Some(45))));
        assert_eq!(progress("remote: Counting objects: 100% (3/3), done."), Some(("Counting objects".into(), Some(100))));
        assert_eq!(progress("fatal: repository 'x' not found"), None);
    }

    #[tokio::test]
    async fn a_failed_clone_leaves_other_folders_alone() {
        let parent = tempfile::tempdir().unwrap();
        std::fs::create_dir(parent.path().join("kept")).unwrap();
        std::fs::write(parent.path().join("kept/file"), "x").unwrap();
        let (_stop, stopped) = tokio::sync::watch::channel(false);
        let path = parent.path();
        let quiet = |_: &str, _: Option<u64>| {};
        let error = clone("https://127.0.0.1:1/a/kept.git", path, None, stopped.clone(), &quiet).await.unwrap_err();
        assert!(error.contains("already a folder"), "{error}");
        assert!(parent.path().join("kept/file").exists());
        assert!(clone("https://127.0.0.1:1/a/new.git", path, None, stopped, &quiet).await.is_err());
        assert!(!parent.path().join("new").exists());
    }

    #[test]
    fn clones_can_be_sorted_by_server_and_owner() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().to_string_lossy().into_owned();
        assert_eq!(destination("a/b", &root, false).unwrap(), parent.path());
        let sorted = destination("git@gitlab.com:group/team/app.git", &root, true).unwrap();
        assert_eq!(sorted, parent.path().join("gitlab.com").join("group").join("team"));
        assert!(sorted.is_dir());
        assert!(destination("a/b", "relative/folder", false).is_err());
        assert!(destination("https://host/../../x/y", &root, true).is_ok_and(|p| p.starts_with(parent.path())));
        assert!(destination("a/b", "~", false).is_ok_and(|p| p.is_absolute()));
    }

    #[test]
    fn repository_names_are_checked() {
        assert!(repository_name("my-app_1.0").is_ok());
        for name in ["", "-x", ".git", "a/b", "a b", "x.git"] {
            assert!(repository_name(name).is_err(), "{name}");
        }
    }
}
