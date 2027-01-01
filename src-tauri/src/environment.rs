//! This computer as programs see it: which ones there are, and where they are
//! looked for. An app started from the desktop gets a shorter PATH than a
//! terminal, so tools from Homebrew or nvm would be missing.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

type R<T> = Result<T, String>;
const FILE: &str = "environment.json";
const IDENTIFIER: &str = "app.lmcode.desktop";
/// How long a shell may take to start before it is left alone.
const SHELL: Duration = Duration::from_secs(6);

/// Kept as a file, because it is needed before anything else starts.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Saved {
    /// Also look where the user's own shell looks.
    pub shell_path: bool,
    /// Folders the user added.
    pub extra: Vec<String>,
    /// What the shell said last time.
    pub found: String,
}
impl Default for Saved {
    fn default() -> Self {
        Self { shell_path: true, extra: Vec::new(), found: String::new() }
    }
}

fn read(folder: &Path) -> Option<Saved> {
    serde_json::from_slice(&std::fs::read(folder.join(FILE)).ok()?).ok()
}
fn write(folder: &Path, saved: &Saved) -> R<()> {
    std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let text = serde_json::to_vec_pretty(saved).map_err(|e| e.to_string())?;
    let part = folder.join(format!("{FILE}.part"));
    std::fs::write(&part, text).and_then(|()| std::fs::rename(&part, folder.join(FILE))).map_err(|e| format!("Could not save the settings: {e}"))
}

/// The user's folders, then the shell's, then the ones the app was started with.
/// Someone who starts it from a terminal has prepared that one, so it comes first.
fn combine(saved: &Saved, now: &str, terminal: bool) -> String {
    let mut dirs: Vec<PathBuf> = saved.extra.iter().map(|dir| crate::provider_hub::process::expand_tilde(dir)).collect();
    let shell = if saved.shell_path { saved.found.as_str() } else { "" };
    let (first, second) = if terminal { (now, shell) } else { (shell, now) };
    dirs.extend(std::env::split_paths(first).chain(std::env::split_paths(second)));
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|dir| dir.is_absolute() && seen.insert(dir.clone()));
    std::env::join_paths(dirs).ok().and_then(|path| path.into_string().ok()).unwrap_or_else(|| now.to_string())
}

/// Where Tauri keeps the app's data. It has to be known before Tauri starts.
fn data_folder() -> Option<PathBuf> {
    let home = crate::provider_hub::process::user_home_dir()?;
    Some(if cfg!(target_os = "macos") {
        home.join("Library/Application Support").join(IDENTIFIER)
    } else if cfg!(windows) {
        PathBuf::from(std::env::var_os("APPDATA")?).join(IDENTIFIER)
    } else {
        std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).filter(|dir| dir.is_absolute()).unwrap_or_else(|| home.join(".local/share")).join(IDENTIFIER)
    })
}

static STARTED_WITH: std::sync::OnceLock<String> = std::sync::OnceLock::new();
fn started_with() -> &'static str {
    STARTED_WITH.get_or_init(|| std::env::var("PATH").unwrap_or_default())
}

/// Gives this process the PATH it should have. Runs first of all, while there is
/// only one thread that could read it.
pub fn adopt() {
    let now = started_with();
    let Some(folder) = data_folder() else { return };
    let mut saved = read(&folder).unwrap_or_default();
    // The very first start from the desktop. Later ones use what was found then.
    let terminal = std::env::var_os("TERM").is_some();
    if saved.shell_path && saved.found.is_empty() && !terminal {
        if let Ok(found) = ask_shell(Duration::from_millis(2500)) {
            saved.found = found;
            let _ = write(&folder, &saved);
        }
    }
    let next = combine(&saved, now, terminal);
    if next != now {
        std::env::set_var("PATH", next);
    }
}

/// Starts the user's shell the way a terminal does and reads its PATH.
fn ask_shell(limit: Duration) -> R<String> {
    if cfg!(windows) {
        return Err("Windows gives every program the same PATH.".into());
    }
    let shell = std::env::var("SHELL").ok().filter(|shell| Path::new(shell).is_file()).ok_or("Your shell is unknown.")?;
    let mut child = std::process::Command::new(&shell)
        .args(["-ilc", "command env"])
        // Start files can look for these and leave out what needs a person.
        .env("TERM", "dumb")
        .env("LMCODE_READING_ENVIRONMENT", "1")
        .env("PATH", started_with())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("Your shell could not start: {e}"))?;
    let mut out = child.stdout.take().ok_or("Your shell said nothing.")?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        use std::io::Read;
        let mut text = Vec::new();
        let _ = (&mut out).take(1024 * 1024).read_to_end(&mut text);
        let _ = tx.send(String::from_utf8_lossy(&text).into_owned());
    });
    let said = rx.recv_timeout(limit);
    let _ = child.kill();
    let _ = child.wait();
    let said = said.map_err(|_| format!("{shell} took longer than {} seconds to start.", limit.as_secs()))?;
    path_of(&said).ok_or_else(|| format!("{shell} did not say where it looks for programs."))
}
/// The last `PATH=` line. Start files may print anything before it.
fn path_of(said: &str) -> Option<String> {
    said.lines().rev().find_map(|line| line.strip_prefix("PATH=")).map(str::trim).filter(|path| path.contains('/')).map(String::from)
}

/// Asks the shell again after the start, for the next start.
pub fn refresh(folder: PathBuf) {
    std::thread::spawn(move || {
        let saved = read(&folder).unwrap_or_default();
        if !saved.shell_path {
            return;
        }
        std::thread::sleep(Duration::from_secs(20));
        if let Ok(found) = ask_shell(SHELL) {
            // Read again: the settings may have changed meanwhile.
            let saved = read(&folder).unwrap_or_default();
            if saved.found != found {
                let _ = write(&folder, &Saved { found, ..saved });
            }
        }
    });
}

/* The settings page ------------------------------------------------------ */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    path: String,
    /// yours, shell or system
    from: &'static str,
    exists: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    id: &'static str,
    path: Option<String>,
    version: Option<String>,
    problem: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    name: String,
    system: String,
    shell: Option<String>,
    processors: usize,
    memory: u64,
    data: String,
    shell_path: bool,
    extra: Vec<String>,
    folders: Vec<Folder>,
    /// The saved choice differs from what this process uses.
    restart: bool,
    /// Only where a shell has a PATH of its own.
    has_shell: bool,
}

fn info(folder: &Path) -> Info {
    use sysinfo::System;
    let saved = read(folder).unwrap_or_default();
    let now = std::env::var("PATH").unwrap_or_default();
    let split = |text: &str| std::env::split_paths(text).collect::<Vec<_>>();
    let mine: Vec<_> = saved.extra.iter().map(|dir| crate::provider_hub::process::expand_tilde(dir)).collect();
    let (system, shell) = (split(started_with()), split(&saved.found));
    let folders = split(&now)
        .into_iter()
        .map(|dir| Folder {
            from: if mine.contains(&dir) { "yours" } else if !system.contains(&dir) && shell.contains(&dir) { "shell" } else { "system" },
            exists: dir.is_dir(),
            path: dir.to_string_lossy().into_owned(),
        })
        .collect();
    let memory = System::new().map(|mut system| {
        system.refresh_memory();
        system.total_memory()
    });
    let words = [System::long_os_version().or_else(|_| System::name()).ok(), System::kernel_version().ok().filter(|_| cfg!(target_os = "linux")).map(|v| format!("Linux {v}")), Some(std::env::consts::ARCH.replace("aarch64", "arm64"))];
    Info {
        name: System::host_name().unwrap_or_else(|_| "This computer".into()),
        system: words.into_iter().flatten().collect::<Vec<_>>().join(" · "),
        shell: std::env::var("SHELL").ok().or_else(|| std::env::var("COMSPEC").ok()),
        processors: std::thread::available_parallelism().map_or(1, usize::from),
        memory: memory.unwrap_or_default(),
        data: folder.to_string_lossy().into_owned(),
        restart: combine(&saved, started_with(), std::env::var_os("TERM").is_some()) != now,
        shell_path: saved.shell_path,
        extra: saved.extra,
        folders,
        has_shell: !cfg!(windows),
    }
}

/// What LM Code can use, and how each program says its version.
const TOOLS: [(&str, &[&str], &str); 11] = [
    ("git", &["git"], "--version"),
    ("gh", &["gh"], "--version"),
    ("node", &["node"], "--version"),
    ("npx", &["npx"], "--version"),
    ("python", &["python3", "python"], "--version"),
    ("uv", &["uv"], "--version"),
    ("bun", &["bun"], "--version"),
    ("docker", &["docker"], "--version"),
    ("ffmpeg", &["ffmpeg"], "-version"),
    ("cargo", &["cargo"], "--version"),
    ("go", &["go"], "version"),
];
/// The first number with a dot in it.
fn version(said: &str) -> Option<String> {
    said.split(|c: char| !c.is_ascii_digit() && c != '.').map(|part| part.trim_matches('.')).find(|part| part.contains('.')).map(String::from)
}

#[tauri::command]
pub async fn environment_tools() -> Vec<Tool> {
    let dirs = crate::provider_hub::process::candidate_search_dirs();
    let checks = TOOLS.map(|(id, names, flag)| {
        let path = names.iter().find_map(|name| crate::provider_hub::process::find_in_dirs(name, &dirs));
        async move {
            let Some(path) = path else { return Tool { id, path: None, version: None, problem: None } };
            let mut command = tokio::process::Command::new(&path);
            command.arg(flag).stdin(std::process::Stdio::null()).stderr(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).kill_on_drop(true);
            if let Some(search) = crate::provider_hub::process::path_with(&path) {
                command.env("PATH", search);
            }
            #[cfg(windows)]
            command.creation_flags(0x08000000);
            let (version, problem) = match tokio::time::timeout(Duration::from_secs(5), command.output()).await {
                Ok(Ok(done)) if done.status.success() => (version(&String::from_utf8_lossy(&done.stdout)), None),
                Ok(Ok(done)) => (None, Some(String::from_utf8_lossy(&done.stderr).lines().find(|line| !line.trim().is_empty()).unwrap_or("It ended with an error.").trim().chars().take(200).collect())),
                Ok(Err(error)) => (None, Some(error.to_string())),
                Err(_) => (None, Some("It did not answer.".into())),
            };
            Tool { id, path: Some(path.to_string_lossy().into_owned()), version, problem }
        }
    });
    futures_util::future::join_all(checks).await
}

#[tauri::command(async)]
pub fn environment_info(state: tauri::State<'_, crate::AppState>) -> Info {
    info(&state.data_dir)
}

/// Saves where programs are looked for. It counts from the next start on.
#[tauri::command(async)]
pub fn save_environment(state: tauri::State<'_, crate::AppState>, shell_path: bool, extra: Vec<String>) -> R<Info> {
    if extra.len() > 30 {
        return Err("Add at most 30 folders.".into());
    }
    for dir in &extra {
        let path = crate::provider_hub::process::expand_tilde(dir);
        if !path.is_absolute() || !path.is_dir() || dir.contains(if cfg!(windows) { ';' } else { ':' }) {
            return Err(format!("{dir} is not a folder on this computer."));
        }
    }
    let mut saved = read(&state.data_dir).unwrap_or_default();
    if shell_path && !cfg!(windows) {
        match ask_shell(SHELL) {
            Ok(found) => saved.found = found,
            // Turning it on has to work. Otherwise what was found before stays.
            Err(error) if !saved.shell_path || saved.found.is_empty() => return Err(error),
            Err(_) => {}
        }
    }
    write(&state.data_dir, &Saved { shell_path, extra, ..saved })?;
    Ok(info(&state.data_dir))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Written with the folders and the separator of Unix.
    #[cfg(unix)]
    #[test]
    fn folders_are_searched_in_the_order_the_user_expects() {
        let saved = Saved { shell_path: true, extra: vec!["/mine".into()], found: "/opt/homebrew/bin:/usr/bin".into() };
        assert_eq!(combine(&saved, "/usr/bin:/bin:relative", false), "/mine:/opt/homebrew/bin:/usr/bin:/bin");
        assert_eq!(combine(&Saved { shell_path: false, ..saved.clone() }, "/usr/bin:/bin", false), "/mine:/usr/bin:/bin");
        assert_eq!(combine(&Saved::default(), "/usr/bin", false), "/usr/bin");
        // A virtual environment of the terminal it was started from wins.
        assert_eq!(combine(&saved, "/venv/bin:/usr/bin", true), "/mine:/venv/bin:/usr/bin:/opt/homebrew/bin");
    }

    #[test]
    fn finds_the_path_among_what_a_shell_prints() {
        assert_eq!(path_of("Welcome!\nPATH=/old\nHOME=/h\nPATH=/a/bin:/b/bin\n_=/usr/bin/env\n").as_deref(), Some("/a/bin:/b/bin"));
        assert_eq!(path_of("MANPATH=/x\nPATH=\n"), None);
        assert_eq!(version("git version 2.51.0.windows.1").as_deref(), Some("2.51.0"));
        assert_eq!(version("ffmpeg version n8.0 Copyright").as_deref(), Some("8.0"));
        assert_eq!(version("go version go1.26.1 linux/amd64").as_deref(), Some("1.26.1"));
        assert_eq!(version("nothing"), None);
    }

    #[test]
    fn a_damaged_file_counts_as_none() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FILE), "{").unwrap();
        assert!(read(dir.path()).is_none());
        let saved = Saved { extra: vec!["/x".into()], ..Saved::default() };
        write(dir.path(), &saved).unwrap();
        assert_eq!(read(dir.path()), Some(saved));
    }

    #[cfg(unix)]
    #[test]
    fn a_shell_that_hangs_is_left_alone() {
        // Reads the real shell of this account, which has to answer.
        if std::env::var("SHELL").is_ok_and(|shell| Path::new(&shell).is_file()) {
            assert!(ask_shell(Duration::from_secs(10)).unwrap().contains("/bin"));
        }
        let began = std::time::Instant::now();
        assert!(ask_shell(Duration::ZERO).is_err());
        assert!(began.elapsed() < Duration::from_secs(5));
    }
}
