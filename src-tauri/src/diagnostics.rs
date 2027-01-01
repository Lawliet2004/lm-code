//! What LM Code uses on this computer, what went wrong lately, and a report to send.
use crate::{store::now, AppState};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::Mutex,
    time::Duration,
};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

type R<T> = Result<T, String>;
const EVERY: Duration = Duration::from_secs(10);
/// An hour of samples.
const KEPT: usize = 360;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Process {
    pid: u32,
    parent: u32,
    /// How deep it sits below LM Code itself.
    level: usize,
    name: String,
    command: String,
    /// Percent of one processor core.
    cpu: f32,
    memory: u64,
    /// Seconds since 1970. Together with the ID it names one process for good.
    started: u64,
    /// `app` and `view` belong to LM Code itself and cannot be stopped.
    kind: &'static str,
}
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    at: i64,
    cpu: f32,
    memory: u64,
    processes: usize,
}

struct Watch {
    system: System,
    samples: VecDeque<Sample>,
}
static WATCH: Mutex<Option<Watch>> = Mutex::new(None);

/// The parts of the web view. They are drawn as one group.
fn is_view(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    ["webkit", "webview", "bwrap", "xdg-dbus-proxy", "wpebackend", "glycin"].iter().any(|part| name.contains(part))
}

/// LM Code and everything it started, parents before children.
fn tree(system: &System) -> Vec<Process> {
    let own = std::process::id();
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, process) in system.processes() {
        // Threads look like processes on Linux.
        if process.thread_kind().is_some() {
            continue;
        }
        if let Some(parent) = process.parent() {
            children.entry(parent.as_u32()).or_default().push(pid.as_u32());
        }
    }
    let mut found = Vec::new();
    let mut open = vec![(own, 0, 0)];
    let mut seen = HashSet::new();
    while let Some((pid, parent, level)) = open.pop() {
        let Some(process) = system.process(Pid::from_u32(pid)).filter(|_| seen.insert(pid)) else { continue };
        let name = process.name().to_string_lossy().into_owned();
        let command = process.cmd().iter().map(|part| part.to_string_lossy()).collect::<Vec<_>>().join(" ");
        found.push(Process {
            pid,
            parent,
            level,
            kind: if pid == own { "app" } else if is_view(&name) { "view" } else { "child" },
            command: crate::log::clean(&command).chars().take(400).collect(),
            name,
            cpu: process.cpu_usage(),
            memory: process.memory(),
            started: process.start_time(),
        });
        let mut next = children.remove(&pid).unwrap_or_default();
        // The oldest one is taken from the end first.
        next.sort_by_key(|pid| std::cmp::Reverse(system.process(Pid::from_u32(*pid)).map_or(0, |p| p.start_time())));
        open.extend(next.into_iter().map(|child| (child, pid, level + 1)));
    }
    found
}
fn look(watch: &mut Watch) -> Vec<Process> {
    let what = ProcessRefreshKind::nothing().with_cpu().with_memory().with_cmd(UpdateKind::OnlyIfNotSet);
    watch.system.refresh_processes_specifics(ProcessesToUpdate::All, true, what);
    tree(&watch.system)
}
fn sampled(found: &[Process]) -> Sample {
    Sample {
        at: now(),
        cpu: found.iter().map(|process| process.cpu).sum(),
        memory: found.iter().map(|process| process.memory).sum(),
        processes: found.len(),
    }
}
fn with_watch<T>(task: impl FnOnce(&mut Watch) -> T) -> R<T> {
    let unavailable = "Process information is unavailable on this system.";
    let mut guard = WATCH.lock().map_err(|_| unavailable)?;
    if guard.is_none() {
        *guard = Some(Watch { system: System::new().map_err(|_| unavailable)?, samples: VecDeque::new() });
    }
    guard.as_mut().map(task).ok_or_else(|| unavailable.into())
}

/// Remembers the last hour, so a spike can still be seen after it happened.
pub fn start() {
    let _ = std::thread::Builder::new().name("resource-history".into()).spawn(|| loop {
        let _ = with_watch(|watch| {
            let sample = sampled(&look(watch));
            if watch.samples.len() == KEPT {
                watch.samples.pop_front();
            }
            watch.samples.push_back(sample);
        });
        std::thread::sleep(EVERY);
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resources {
    processes: Vec<Process>,
    history: Vec<Sample>,
    /// Processor cores, because 100 % stands for one of them.
    cores: usize,
    total_memory: u64,
}
#[tauri::command(async)]
pub fn diagnostics_resources() -> R<Resources> {
    with_watch(|watch| {
        let processes = look(watch);
        watch.system.refresh_memory();
        let mut history: Vec<_> = watch.samples.iter().copied().collect();
        history.push(sampled(&processes));
        Resources {
            processes,
            history,
            cores: std::thread::available_parallelism().map_or(1, usize::from),
            total_memory: watch.system.total_memory(),
        }
    })
}

/// Ends a process LM Code started, with everything it started itself.
#[tauri::command(async)]
pub fn diagnostics_stop(pid: u32, started: u64, force: bool) -> R<()> {
    let targets = with_watch(|watch| {
        let found = look(watch);
        let index = found
            .iter()
            .position(|process| process.pid == pid && process.started == started)
            .ok_or("This process has already ended.")?;
        if found[index].kind != "child" {
            return Err("This is a part of LM Code itself.");
        }
        let level = found[index].level;
        // The entries below it follow until the same level comes back.
        let below = found[index + 1..].iter().take_while(|process| process.level > level).map(|process| process.pid);
        Ok(std::iter::once(pid).chain(below).collect::<Vec<_>>())
    })??;
    with_watch(|watch| {
        // Children first, so nothing starts them again.
        for pid in targets.iter().rev() {
            if let Some(process) = watch.system.process(Pid::from_u32(*pid)) {
                let asked = !force && process.kill_with(sysinfo::Signal::Term) == Some(true);
                if !asked {
                    process.kill();
                }
            }
        }
    })
}

/* What went wrong --------------------------------------------------------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    conversation: String,
    title: String,
    model: Option<String>,
    error: String,
    at: i64,
}
fn failures(store: &crate::store::Store, limit: u32) -> R<Vec<Failure>> {
    let mut query = store
        .connection
        .prepare(
            "SELECT r.conversation_id, c.title, r.model_id, r.error, r.updated_at FROM runs r JOIN conversations c ON c.id=r.conversation_id
             WHERE r.status='failed' AND r.error IS NOT NULL AND r.error<>'' ORDER BY r.updated_at DESC LIMIT ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = query
        .query_map([limit], |row| {
            Ok(Failure {
                conversation: row.get(0)?,
                title: row.get(1)?,
                model: row.get(2)?,
                error: crate::log::clean(&row.get::<_, String>(3)?),
                at: row.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}
#[tauri::command(async)]
pub fn diagnostics_failures(state: tauri::State<'_, AppState>) -> R<Vec<Failure>> {
    failures(&*state.database()?, 20)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogView {
    text: String,
    folder: String,
}
fn logs(state: &AppState) -> std::path::PathBuf {
    state.data_dir.join("logs")
}
#[tauri::command(async)]
pub fn diagnostics_log(state: tauri::State<'_, AppState>) -> LogView {
    LogView { text: crate::log::tail(&logs(&state), 200_000), folder: logs(&state).to_string_lossy().into_owned() }
}
/// A problem the interface noticed.
#[tauri::command(async)]
pub fn diagnostics_report(message: String) {
    crate::log::error(&format!("Interface: {}", message.chars().take(4000).collect::<String>()));
}
/// Shows LM Code's own folders in the file manager.
#[tauri::command(async)]
pub fn open_app_folder(app: tauri::AppHandle, state: tauri::State<'_, AppState>, kind: String) -> R<()> {
    let folder = match kind.as_str() {
        "data" => state.data_dir.clone(),
        "logs" => logs(&state),
        _ => return Err("Unknown folder.".into()),
    };
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_path(folder.to_string_lossy(), None::<&str>).map_err(|e| format!("Could not open the folder: {e}"))
}

/* About, and the report --------------------------------------------------- */

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct About {
    version: String,
    /// The commit this build was made from, when it was made in a checkout.
    commit: &'static str,
    built: &'static str,
    debug: bool,
    system: String,
    web_view: String,
    data_folder: String,
}
pub fn about(app: &tauri::AppHandle, state: &AppState) -> About {
    About {
        version: app.package_info().version.to_string(),
        commit: env!("LMCODE_COMMIT"),
        built: env!("LMCODE_BUILT"),
        debug: cfg!(debug_assertions),
        system: [System::long_os_version().or_else(|_| System::name()).unwrap_or_else(|_| std::env::consts::OS.into()), System::cpu_arch()].join(" · "),
        web_view: tauri::webview_version().unwrap_or_else(|_| "unknown".into()),
        data_folder: state.data_dir.to_string_lossy().into_owned(),
    }
}
#[tauri::command(async)]
pub fn about_app(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> About {
    about(&app, &state)
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReportParts {
    log: bool,
    failures: bool,
    /// Lines the interface knows, such as which agents are connected.
    notes: Vec<String>,
}
/// Home folders carry the user's name.
fn without_home(text: &str) -> String {
    let home = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_default();
    if home.len() > 3 { text.replace(&home, "~") } else { text.to_owned() }
}
fn report(about: &About, processes: &[Process], failures: Option<Vec<Failure>>, log: Option<String>, notes: &[String]) -> String {
    let mib = |bytes: u64| bytes / 1_048_576;
    let mut text = format!(
        "# LM Code report\n\nMade {}\n\n- Version {} ({}, {})\n- {}\n- Web view {}\n- {} processes, {} MiB\n",
        chrono::Local::now().format("%Y-%m-%d %H:%M"),
        about.version,
        about.commit,
        if about.debug { "development build" } else { about.built },
        about.system,
        about.web_view,
        processes.len(),
        processes.iter().map(|process| mib(process.memory)).sum::<u64>(),
    );
    for note in notes.iter().take(40) {
        text += &format!("- {}\n", crate::log::clean(note).replace('\n', " ").chars().take(300).collect::<String>());
    }
    if let Some(failures) = failures {
        text += "\n## Failed responses\n\n";
        // Titles say what someone works on. The error is enough here.
        for failure in &failures {
            let when = chrono::DateTime::from_timestamp_millis(failure.at).map(|at| at.format("%Y-%m-%d %H:%M UTC").to_string()).unwrap_or_default();
            text += &format!("- {when} · {} · {}\n", failure.model.as_deref().unwrap_or("agent"), failure.error.replace('\n', " ").chars().take(500).collect::<String>());
        }
        if failures.is_empty() {
            text += "None.\n";
        }
    }
    if let Some(log) = log {
        text += &format!("\n## Log\n\n```\n{}\n```\n", crate::log::clean(&log).replace("```", "'''").trim_end());
    }
    without_home(&text)
}
/// Writes the report where the person chose to. Nothing is sent anywhere.
#[tauri::command(async)]
pub fn save_diagnostic_report(app: tauri::AppHandle, state: tauri::State<'_, AppState>, path: String, parts: ReportParts) -> R<()> {
    let processes = with_watch(look)?;
    let failed = parts.failures.then(|| failures(&*state.database()?, 20)).transpose()?;
    let log = parts.log.then(|| crate::log::tail(&logs(&state), 120_000));
    let text = report(&about(&app, &state), &processes, failed, log, &parts.notes);
    std::fs::write(&path, text).map_err(|e| format!("Could not save the report: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tree_starts_at_this_process_and_holds_its_children() {
        let mut child = std::process::Command::new(if cfg!(windows) { "ping" } else { "sleep" })
            .args(if cfg!(windows) { vec!["-n", "30", "127.0.0.1"] } else { vec!["30"] })
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let mut watch = Watch { system: System::new().unwrap(), samples: VecDeque::new() };
        let found = look(&mut watch);
        assert_eq!((found[0].pid, found[0].level, found[0].kind), (std::process::id(), 0, "app"));
        let entry = found.iter().find(|process| process.pid == child.id()).unwrap();
        assert_eq!((entry.level, entry.kind), (1, "child"));
        assert!(entry.command.contains("30") && entry.started > 0);
        // Another process may get the same number later.
        assert!(diagnostics_stop(child.id(), entry.started + 5, true).is_err());
        assert!(diagnostics_stop(std::process::id(), found[0].started, true).is_err());
        diagnostics_stop(child.id(), entry.started, false).unwrap();
        assert!(!child.wait().unwrap().success());
    }

    #[test]
    fn a_report_names_errors_but_no_titles_or_secrets() {
        let about = About { version: "1.2.3".into(), commit: "abc", built: "today", debug: false, system: "Test OS".into(), web_view: "1".into(), data_folder: "/data".into() };
        let failure = Failure { conversation: "c".into(), title: "Secret plans".into(), model: Some("m".into()), error: "No connection".into(), at: 0 };
        let home = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_default();
        let text = report(&about, &[], Some(vec![failure]), Some(format!("read {home}/x with token=abcdefghijk\n")), &["1 agent".into()]);
        assert!(text.contains("Version 1.2.3") && text.contains("No connection") && text.contains("- 1 agent"));
        assert!(!text.contains("Secret plans") && !text.contains("abcdefghijk"));
        assert!(home.len() < 4 || !text.contains(&home));
    }

    #[test]
    fn failures_come_newest_first() {
        let store = crate::store::Store::open_memory().unwrap();
        let id = store.create_conversation().unwrap().id;
        for (run, status, error, at) in [("a", "failed", "old", 1), ("b", "completed", "", 2), ("c", "failed", "new", 3)] {
            store.connection.execute("INSERT INTO runs(id,conversation_id,status,error,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?5)", rusqlite::params![run, id, status, error, at]).unwrap();
        }
        let found = failures(&store, 5).unwrap();
        assert_eq!(found.iter().map(|failure| failure.error.as_str()).collect::<Vec<_>>(), ["new", "old"]);
    }
}
