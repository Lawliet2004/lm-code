//! Upkeep nobody should have to think about: the computer stays awake while
//! agents work, and once a day old files go that a rule allows to go.
use crate::{store::now, AppState};
use serde::{Deserialize, Serialize};
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager};

type R<T> = Result<T, String>;
const SETTINGS: &str = "maintenance_v1";
const LAST: &str = "maintenance_last_v1";
const DAY: i64 = 86_400_000;
/// Starting the app comes first.
const FIRST: Duration = Duration::from_secs(150);
const CHECK: Duration = Duration::from_secs(5);
/// Reusable space in the database that is worth a pause.
const WORTH: i64 = 64 * 1024 * 1024;

#[derive(Clone, Copy, Default, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Awake {
    Never,
    /// While a response or a background task runs.
    #[default]
    Working,
    Always,
}
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub awake: Awake,
    /// Also keep the screen on, for watching from a distance.
    pub screen: bool,
    /// Days a thread stays in Trash.
    pub empty_trash: Option<u32>,
    /// Days an archived thread stays before it goes to Trash.
    pub trash_archived: Option<u32>,
    /// Give unused space in the database back to the disk.
    pub compact: bool,
    /// Continue threads that were working when LM Code closed.
    pub continue_threads: bool,
    /// Closing the window leaves LM Code in the system tray.
    pub close_to_tray: bool,
}
impl Default for Settings {
    fn default() -> Self {
        Self { awake: Awake::default(), screen: false, empty_trash: None, trash_archived: None, compact: true, continue_threads: false, close_to_tray: false }
    }
}
pub fn settings(store: &crate::store::Store) -> R<Settings> {
    store.setting(SETTINGS)
}

#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Report {
    pub at: i64,
    pub worktrees: usize,
    pub deleted_threads: usize,
    pub trashed_threads: usize,
    pub bytes: u64,
    pub problems: Vec<String>,
}

/* Staying awake ---------------------------------------------------------- */

/// Holds the system awake until it is dropped.
struct Hold {
    screen: bool,
    #[cfg(target_os = "linux")]
    _lock: zbus::zvariant::OwnedFd,
    #[cfg(target_os = "macos")]
    helper: std::process::Child,
    #[cfg(windows)]
    release: std::sync::mpsc::Sender<()>,
}

#[cfg(target_os = "linux")]
async fn hold(screen: bool) -> R<Hold> {
    let bus = zbus::Connection::system().await.map_err(|e| e.to_string())?;
    let what = if screen { "sleep:idle" } else { "sleep" };
    let reply = bus
        .call_method(
            Some("org.freedesktop.login1"),
            "/org/freedesktop/login1",
            Some("org.freedesktop.login1.Manager"),
            "Inhibit",
            &(what, "LM Code", "Agents are working", "block"),
        )
        .await
        .map_err(|e| e.to_string())?;
    let lock = reply.body().deserialize::<zbus::zvariant::OwnedFd>().map_err(|e| e.to_string())?;
    Ok(Hold { screen, _lock: lock })
}
#[cfg(target_os = "macos")]
async fn hold(screen: bool) -> R<Hold> {
    // It ends with LM Code, also after a crash.
    let helper = std::process::Command::new("/usr/bin/caffeinate")
        .arg(if screen { "-di" } else { "-i" })
        .args(["-w", &std::process::id().to_string()])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(Hold { screen, helper })
}
#[cfg(target_os = "macos")]
impl Drop for Hold {
    fn drop(&mut self) {
        let _ = self.helper.kill();
        let _ = self.helper.wait();
    }
}
#[cfg(windows)]
async fn hold(screen: bool) -> R<Hold> {
    use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};
    // Windows ties the request to one thread, so it needs one of its own.
    let (release, released) = std::sync::mpsc::channel::<()>();
    let (tell, told) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("keep-awake".into())
        .spawn(move || {
            let flags = if screen { ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED } else { ES_CONTINUOUS | ES_SYSTEM_REQUIRED };
            // SAFETY: plain flags, no pointers. Zero means that it was refused.
            let accepted = unsafe { SetThreadExecutionState(flags) }.0 != 0;
            let _ = tell.send(accepted);
            let _ = released.recv();
            // SAFETY: as above.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        })
        .map_err(|e| e.to_string())?;
    match told.recv_timeout(Duration::from_secs(2)) {
        Ok(true) => Ok(Hold { screen, release }),
        _ => Err("Windows refused to stay awake.".into()),
    }
}
#[cfg(windows)]
impl Drop for Hold {
    fn drop(&mut self) {
        let _ = self.release.send(());
    }
}
#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
async fn hold(_: bool) -> R<Hold> {
    Err("Not available on this system.".into())
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AwakeState {
    holding: bool,
    /// Why it could not be done, if that is so.
    problem: Option<String>,
}
static STATE: Mutex<AwakeState> = Mutex::new(AwakeState { holding: false, problem: None });

fn wanted(settings: &Settings, working: bool) -> bool {
    match settings.awake {
        Awake::Never => false,
        Awake::Working => working,
        Awake::Always => true,
    }
}
fn working(state: &AppState) -> bool {
    state.session_runs.active_count() > 0
}

/* After a restart -------------------------------------------------------- */

const CONTINUED: &str = "continued_after_restart_v1";
/// A thread that brings LM Code down must not do so again and again.
const AGAIN: i64 = 600_000;
const GO_ON: &str = "LM Code was closed while you were working. Check what is already done, then continue.";

/// Threads that were working when LM Code closed. Read before their state is repaired.
pub fn interrupted(store: &crate::store::Store) -> R<Vec<String>> {
    let index = crate::workspace_ui::index(store)?;
    let mut query = store
        .connection
        .prepare(
            "SELECT conversation_id, MAX(at) AS last FROM (
               SELECT conversation_id, updated_at AS at FROM runs WHERE (checkpoint IS NULL OR checkpoint<>'subagent')
                 AND status IN ('preparing','generating','awaiting_approval','executing_tools','preparing_next_round')
               UNION ALL SELECT conversation_id, created_at FROM messages WHERE role='assistant' AND status='streaming')
             GROUP BY conversation_id ORDER BY last DESC LIMIT 20",
        )
        .map_err(|e| e.to_string())?;
    let found = query.query_map([], |row| row.get::<_, String>(0)).map_err(|e| e.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    // Side chats and delegated tasks belong to another thread, which decides about them.
    let main = |id: &String| index.tasks.get(id).is_none_or(|task| !task.side_chat && !task.archived && task.trashed_at.is_none() && task.parent_thread.is_none());
    Ok(found.into_iter().filter(main).take(6).collect())
}
fn may_continue(store: &crate::store::Store, ids: Vec<String>, time: i64) -> R<Vec<String>> {
    if !settings(store)?.continue_threads {
        return Ok(Vec::new());
    }
    let mut before: std::collections::BTreeMap<String, i64> = store.setting(CONTINUED)?;
    before.retain(|_, at| time - *at < AGAIN);
    let ids: Vec<_> = ids.into_iter().filter(|id| !before.contains_key(id)).collect();
    before.extend(ids.iter().map(|id| (id.clone(), time)));
    store.save_setting(CONTINUED, &before)?;
    Ok(ids)
}
async fn continue_threads(app: &AppHandle, interrupted: Vec<String>) {
    let Ok(ids) = app.state::<AppState>().database().and_then(|store| may_continue(&store, interrupted, now())) else { return };
    for id in ids {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let state = app.state::<AppState>();
            let sent = crate::chat::send_registered_turn(
                &state, None, id.clone(), GO_ON.into(), None, None, Some(false), None, tauri::ipc::Channel::new(|_| Ok(())), None, None, None,
            );
            if let Err(error) = sent.await {
                crate::log::error(&format!("Could not continue a thread after the restart: {error}"));
            }
        });
    }
}

/* Tidying ---------------------------------------------------------------- */

/// Threads whose time in Trash, or in the archive, is over.
fn due(index: &crate::workspace_ui::WorkspaceIndex, threads: &[crate::store::Conversation], settings: &Settings, time: i64) -> (Vec<String>, Vec<String>) {
    let past = |since: i64, days: u32| time - since >= i64::from(days) * DAY;
    let (mut delete, mut trash) = (Vec::new(), Vec::new());
    for thread in threads {
        let Some(meta) = index.tasks.get(&thread.id) else { continue };
        match meta.trashed_at {
            Some(at) if settings.empty_trash.is_some_and(|days| past(at, days)) => delete.push(thread.id.clone()),
            None if meta.archived && !meta.pinned && settings.trash_archived.is_some_and(|days| past(thread.updated_at, days)) => trash.push(thread.id.clone()),
            _ => {}
        }
    }
    (delete, trash)
}

fn sizes(store: &crate::store::Store) -> R<(i64, i64)> {
    store
        .connection
        .query_row(
            "SELECT (SELECT page_count FROM pragma_page_count)*(SELECT page_size FROM pragma_page_size),
                    (SELECT freelist_count FROM pragma_freelist_count)*(SELECT page_size FROM pragma_page_size)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| e.to_string())
}
/// Rewrites the database without the space deleted rows left behind. Returns the bytes this freed.
fn compact(state: &AppState) -> R<u64> {
    // A turn that starts now would have to wait for the whole rewrite.
    let _alone = state.operation.try_lock().map_err(|_| "Wait for running responses to finish.")?;
    let store = state.database()?;
    let (before, _) = sizes(&store)?;
    store.connection.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);").map_err(|e| {
        let text = e.to_string();
        if text.contains("full") { "There is not enough free disk space to compact the database.".into() } else { text }
    })?;
    let (after, _) = sizes(&store)?;
    Ok(before.saturating_sub(after).max(0) as u64)
}

async fn tidy(app: &AppHandle) -> R<Report> {
    let state = app.state::<AppState>();
    let mut report = Report { at: now(), ..Default::default() };
    let (settings, rules, delete, trash) = {
        let store = state.database()?;
        let settings = settings(&store)?;
        let (delete, trash) = due(&crate::workspace_ui::index(&store)?, &store.list_conversations()?, &settings, report.at);
        (settings, crate::worktrees::settings(&store)?.cleanup.any(), delete, trash)
    };
    match crate::workspace_ui::move_to_trash(&*state.database()?, &trash, report.at) {
        Ok(amount) => report.trashed_threads = amount,
        Err(error) => report.problems.push(error),
    }
    if !delete.is_empty() {
        // The same way as by hand, so nothing of a thread stays behind.
        match crate::commands::delete_quietly(app, delete).await {
            Ok(amount) => report.deleted_threads = amount,
            Err(error) => report.problems.push(error),
        }
    }
    if rules {
        match crate::worktrees::sweep(&state, true).await {
            Ok(swept) => {
                report.worktrees = swept.removed.len();
                report.bytes += swept.bytes();
                report.problems.extend(swept.failures());
            }
            Err(error) => report.problems.push(error),
        }
    }
    if settings.compact {
        let reusable = sizes(&*state.database()?)?.1;
        if reusable > WORTH && !working(&state) {
            match compact(&state) {
                Ok(bytes) => report.bytes += bytes,
                Err(error) => report.problems.push(error),
            }
        }
    }
    state.database()?.save_setting(LAST, &report)?;
    if report.worktrees + report.deleted_threads + report.trashed_threads > 0 {
        let _ = app.emit("maintenance-done", &report);
    }
    crate::log::info(&format!(
        "Daily upkeep: {} worktrees, {} deleted and {} trashed threads, {} MiB freed{}",
        report.worktrees,
        report.deleted_threads,
        report.trashed_threads,
        report.bytes / 1_048_576,
        if report.problems.is_empty() { String::new() } else { format!("; {}", report.problems.join("; ")) }
    ));
    Ok(report)
}

pub fn start(app: AppHandle, interrupted: Vec<String>) {
    if !interrupted.is_empty() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            // Agents and servers connect first.
            tokio::time::sleep(Duration::from_secs(12)).await;
            continue_threads(&app, interrupted).await;
        });
    }
    tauri::async_runtime::spawn(async move {
        let begun = tokio::time::Instant::now();
        let mut holding: Option<Hold> = None;
        let mut refused = false;
        let mut next_look = begun + FIRST;
        loop {
            tokio::time::sleep(CHECK).await;
            let state = app.state::<AppState>();
            // Reading a setting is cheap, and a change counts at once.
            let Ok(settings) = state.database().and_then(|store| settings(&store)) else { continue };
            let want = wanted(&settings, working(&state));
            if !want || holding.as_ref().is_some_and(|hold| hold.screen != settings.screen) {
                holding = None;
            }
            if want && holding.is_none() && !refused {
                match hold(settings.screen).await {
                    Ok(hold) => holding = Some(hold),
                    Err(error) => {
                        // Not every system can do this. Asking again and again would not help.
                        refused = true;
                        crate::log::error(&format!("Could not keep the computer awake: {error}"));
                        if let Ok(mut shown) = STATE.lock() {
                            shown.problem = Some(error);
                        }
                    }
                }
            }
            if let Ok(mut shown) = STATE.lock() {
                shown.holding = holding.is_some();
            }
            if tokio::time::Instant::now() >= next_look {
                next_look = tokio::time::Instant::now() + Duration::from_secs(1800);
                let last = state.database().and_then(|store| store.setting::<Report>(LAST)).map(|report| report.at).unwrap_or(0);
                if now() - last >= DAY && !working(&state) {
                    if let Err(error) = tidy(&app).await {
                        crate::log::error(&format!("Daily upkeep failed: {error}"));
                    }
                }
            }
        }
    });
}

/* Commands --------------------------------------------------------------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    settings: Settings,
    awake: AwakeState,
    last: Option<Report>,
    database_bytes: i64,
    reusable_bytes: i64,
}
#[tauri::command(async)]
pub fn maintenance(state: tauri::State<'_, AppState>, settings: Option<Settings>) -> R<View> {
    let store = state.database()?;
    if let Some(mut next) = settings {
        for days in [&mut next.empty_trash, &mut next.trash_archived].into_iter().flatten() {
            *days = (*days).clamp(1, 3650);
        }
        store.save_setting(SETTINGS, &next)?;
    }
    let (database_bytes, reusable_bytes) = sizes(&store)?;
    let last: Report = store.setting(LAST)?;
    Ok(View {
        settings: self::settings(&store)?,
        awake: STATE.lock().map(|state| state.clone()).unwrap_or_default(),
        last: (last.at > 0).then_some(last),
        database_bytes,
        reusable_bytes,
    })
}
#[tauri::command]
pub async fn run_maintenance(app: AppHandle) -> R<Report> {
    if working(&app.state::<AppState>()) {
        return Err("Wait for running responses to finish.".into());
    }
    tidy(&app).await
}
#[tauri::command(async)]
pub fn compact_database(state: tauri::State<'_, AppState>) -> R<u64> {
    compact(&state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace_ui::{TaskMeta, WorkspaceIndex};

    #[test]
    fn it_stays_awake_only_as_chosen() {
        let with = |awake| Settings { awake, ..Default::default() };
        assert!(!wanted(&with(Awake::Never), true));
        assert!(wanted(&with(Awake::Working), true) && !wanted(&with(Awake::Working), false));
        assert!(wanted(&with(Awake::Always), false));
    }

    #[test]
    fn threads_leave_after_their_time_and_pinned_ones_stay() {
        let time = 100 * DAY;
        let thread = |id: &str, updated: i64| crate::store::Conversation { id: id.into(), title: id.into(), updated_at: updated, provider_id: None, model_id: None, provider_selection_required: false };
        let threads = [thread("old-trash", 0), thread("new-trash", 0), thread("old-archive", 10 * DAY), thread("pinned", 0), thread("active", 0)];
        let mut index = WorkspaceIndex::default();
        let mut meta = |id: &str, change: fn(&mut TaskMeta)| {
            let mut meta = TaskMeta::default();
            change(&mut meta);
            index.tasks.insert(id.into(), meta);
        };
        meta("old-trash", |m| m.trashed_at = Some(60 * DAY));
        meta("new-trash", |m| m.trashed_at = Some(95 * DAY));
        meta("old-archive", |m| m.archived = true);
        meta("pinned", |m| { m.archived = true; m.pinned = true; });
        meta("active", |_| {});
        let off = due(&index, &threads, &Settings::default(), time);
        assert!(off.0.is_empty() && off.1.is_empty());
        let rules = Settings { empty_trash: Some(30), trash_archived: Some(60), ..Default::default() };
        assert_eq!(due(&index, &threads, &rules, time), (vec!["old-trash".to_string()], vec!["old-archive".to_string()]));
    }

    #[test]
    fn a_restart_continues_working_threads_once() {
        let store = crate::store::Store::open_memory().unwrap();
        let make = |run: &str, checkpoint: Option<&str>| {
            let id = store.create_conversation().unwrap().id;
            store.connection.execute("INSERT INTO runs(id,conversation_id,status,checkpoint,created_at,updated_at) VALUES (?1,?1,?2,?3,1,1)", rusqlite::params![id, run, checkpoint]).unwrap();
            id
        };
        let (busy, _done, _child, side) = (make("executing_tools", None), make("completed", None), make("generating", Some("subagent")), make("generating", None));
        let mut index = crate::workspace_ui::index(&store).unwrap();
        index.tasks.insert(side.clone(), TaskMeta { side_chat: true, ..Default::default() });
        store.save_setting("workspace_index_v1", &index).unwrap();
        let found = interrupted(&store).unwrap();
        assert_eq!(found, std::slice::from_ref(&busy));
        // Nobody asked for it yet.
        assert!(may_continue(&store, found.clone(), 1000).unwrap().is_empty());
        store.save_setting(SETTINGS, &Settings { continue_threads: true, ..Default::default() }).unwrap();
        assert_eq!(may_continue(&store, found.clone(), 1000).unwrap(), found);
        assert!(may_continue(&store, found.clone(), 2000).unwrap().is_empty());
        assert_eq!(may_continue(&store, found.clone(), 2000 + AGAIN).unwrap(), found);
    }

    #[test]
    fn compacting_gives_space_back_and_waits_for_a_turn() {
        let temp = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(temp.path());
        {
            let store = state.database().unwrap();
            store.connection.execute_batch("CREATE TABLE filler(x); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2000) INSERT INTO filler SELECT randomblob(2000) FROM n; DROP TABLE filler;").unwrap();
            assert!(sizes(&store).unwrap().1 > 1_000_000);
        }
        let turn = state.operation.try_shared().unwrap();
        assert!(compact(&state).is_err());
        drop(turn);
        assert!(compact(&state).unwrap() > 1_000_000);
        assert_eq!(sizes(&state.database().unwrap()).unwrap().1, 0);
    }
}
