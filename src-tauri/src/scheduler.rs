//! Durable desktop schedules. Only explicitly activated snapshots can run.
use crate::{
    store::{now, Store},
    workspace_ui as ws, AppState,
};
use chrono::{Datelike, Local, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use tauri::{AppHandle, Emitter, Manager};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::{timeout, Duration},
};
use uuid::Uuid;
type R<T> = Result<T, String>;
static LISTENING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static WAKE: tokio::sync::Notify = tokio::sync::Notify::const_new();
const KEY: &str = "task_scheduler_v1";
/// Leaves response slots free for conversations the user starts.
const MAX_PARALLEL: usize = 2;
/// Git locks shared repository files while it adds a worktree.
static ADDING_WORKTREE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
const ADDR: &str = "127.0.0.1:47831";
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    instance_id: String,
    model_id: Option<String>,
    provider_id: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Schedule {
    Interval {
        every: i64,
        unit: String,
    },
    Fixed {
        time: String,
        days: Vec<u32>,
    },
    Once {
        #[serde(rename = "runAt")]
        run_at: String,
    },
    Webhook,
}
impl Schedule {
    fn next(&self, after: i64, first: bool) -> R<Option<i64>> {
        let invalid = "Invalid schedule or time in the past.";
        Ok(match self {
            Self::Webhook => None,
            Self::Interval { every, unit } => {
                let factor = match unit.as_str() {
                    "minutes" => 60000,
                    "hours" => 3600000,
                    "days" => 86400000,
                    _ => return Err(invalid.into()),
                };
                if !(1..=10080).contains(every) {
                    return Err(invalid.into());
                }
                Some(after + every * factor)
            }
            Self::Once { run_at } if first => {
                let naive = chrono::NaiveDateTime::parse_from_str(run_at, "%Y-%m-%dT%H:%M")
                    .map_err(|_| invalid)?;
                Some(
                    Local
                        .from_local_datetime(&naive)
                        .single()
                        .map(|d| d.timestamp_millis())
                        .filter(|v| *v > after)
                        .ok_or(invalid)?,
                )
            }
            Self::Once { .. } => None,
            Self::Fixed { time, days } => {
                let t = chrono::NaiveTime::parse_from_str(time, "%H:%M").map_err(|_| invalid)?;
                let today = Local
                    .timestamp_millis_opt(after)
                    .single()
                    .ok_or(invalid)?
                    .date_naive();
                Some(
                    (0..=14)
                        .find_map(|i| {
                            let d = today + chrono::Duration::days(i);
                            if !days.is_empty()
                                && !days.contains(&d.weekday().num_days_from_sunday())
                            {
                                return None;
                            }
                            Local
                                .from_local_datetime(&d.and_time(t))
                                .earliest()
                                .map(|d| d.timestamp_millis())
                                .filter(|v| *v > after)
                        })
                        .ok_or(invalid)?,
                )
            }
        })
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    id: String,
    name: String,
    prompt: String,
    #[serde(default)]
    steps: Vec<String>,
    project_id: Option<String>,
    workspace: String,
    base_branch: String,
    model: Model,
    schedule: Schedule,
    destination: String,
    environment_id: String,
}
#[derive(Clone, Serialize, Deserialize)]
struct Job {
    task: Task,
    root: String,
    next: Option<i64>,
    secret: Option<String>,
    thread: Option<String>,
    path: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    id: String,
    task_id: String,
    #[serde(default)]
    step: usize,
    #[serde(default)]
    workspace_path: Option<String>,
    at: i64,
    status: String,
    conversation_id: Option<String>,
    error: Option<String>,
    delivery: Option<String>,
}
impl Run {
    fn active(&self) -> bool {
        matches!(self.status.as_str(), "queued" | "running" | "stopping" | "waiting")
    }
}
#[derive(Default, Serialize, Deserialize)]
struct Book {
    jobs: BTreeMap<String, Job>,
    runs: Vec<Run>,
}
impl Book {
    fn approve_step(&mut self, id: &str, expected: usize) -> R<()> {
        let run = self.runs.iter_mut().find(|r| r.id == id && r.status == "waiting" && r.step == expected)
            .ok_or("This step is no longer waiting for approval.")?;
        let job = self.jobs.get(&run.task_id).ok_or("Task missing.")?;
        if expected >= job.task.steps.len() || run.conversation_id.is_none() || run.workspace_path.is_none() {
            return Err("Missing workflow checkpoint.".into());
        }
        run.step += 1;
        run.status = "queued".into();
        Ok(())
    }

    fn recover(&mut self) {
        for r in &mut self.runs {
            if matches!(r.status.as_str(), "running" | "stopping") {
                r.status = "interrupted".into();
                r.error = Some(
                    "Desktop closed during execution. Check the thread before retrying.".into(),
                );
            }
        }
    }
    fn enqueue(&mut self, id: &str, delivery: Option<String>) -> R<String> {
        if let Some(d) = &delivery {
            if let Some(run) = self
                .runs
                .iter()
                .find(|r| r.task_id == id && r.delivery.as_ref() == Some(d))
            {
                return Ok(run.id.clone());
            }
        }
        if !self.jobs.contains_key(id) {
            return Err("Activate the task first.".into());
        }
        if self.runs.iter().any(|r| r.task_id == id && r.active()) {
            return Err("Task is already pending.".into());
        }
        let key = Uuid::new_v4().to_string();
        self.runs.insert(
            0,
            Run {
                id: key.clone(),
                task_id: id.into(),
                step: 0,
                workspace_path: None,
                at: now(),
                status: "queued".into(),
                conversation_id: None,
                error: None,
                delivery,
            },
        );
        if self.runs.len() > 500 {
            if let Some(i) = self.runs.iter().rposition(|r| !r.active()) {
                self.runs.remove(i);
            }
        }
        Ok(key)
    }
    fn due(&mut self, t: i64) -> R<bool> {
        let due: Vec<_> = self
            .jobs
            .iter()
            .filter(|(_, j)| j.next.is_some_and(|n| n <= t))
            .map(|(k, _)| k.clone())
            .collect();
        let mut changed = false;
        for id in due {
            if self.runs.iter().any(|r| r.task_id == id && r.active()) {
                continue;
            }
            let job = &self.jobs[&id];
            let next = job.task.schedule.next(t, false)?;
            self.enqueue(&id, None)?;
            self.jobs.get_mut(&id).unwrap().next = next;
            changed = true;
        }
        Ok(changed)
    }
    /// Mark the oldest runs that may start now. Runs that edit a project's own
    /// checkout take turns. A run in its own worktree can work beside them.
    fn start_ready(&mut self) -> R<Vec<(String, Job)>> {
        let checkout = |job: &Job| (job.task.workspace != "worktree").then(|| job.root.clone());
        let nested = |a: &str, b: &str| {
            let (a, b) = (std::path::Path::new(a), std::path::Path::new(b));
            a.starts_with(b) || b.starts_with(a)
        };
        let mut occupied = Vec::new();
        let mut count = 0;
        for run in &self.runs {
            if matches!(run.status.as_str(), "running" | "stopping") {
                count += 1;
                occupied.extend(self.jobs.get(&run.task_id).and_then(checkout));
            }
        }
        let mut ready = Vec::new();
        for run in self.runs.iter_mut().rev().filter(|r| r.status == "queued") {
            if count >= MAX_PARALLEL {
                break;
            }
            let mut job = self.jobs.get(&run.task_id).ok_or("Task missing.")?.clone();
            let root = checkout(&job);
            if root
                .as_ref()
                .is_some_and(|root| occupied.iter().any(|other| nested(root, other)))
            {
                continue;
            }
            if run.step > 0 {
                job.task.prompt = job
                    .task
                    .steps
                    .get(run.step - 1)
                    .ok_or("Step missing.")?
                    .clone();
                job.thread = Some(run.conversation_id.clone().ok_or("Thread missing.")?);
                job.path = Some(run.workspace_path.clone().ok_or("Workspace missing.")?);
            }
            run.status = "running".into();
            count += 1;
            occupied.extend(root);
            ready.push((run.id.clone(), job));
        }
        Ok(ready)
    }
    fn view(&self) -> Value {
        let jobs = self
            .jobs
            .iter()
            .map(|(id, j)| {
                let endpoint = j
                    .secret
                    .as_ref()
                    .filter(|_| LISTENING.load(std::sync::atomic::Ordering::Acquire))
                    .map(|s| format!("http://{ADDR}/hooks/tasks/{s}"));
                (
                    id,
                    json!({"name":j.task.name,"next":j.next,"endpoint":endpoint,"steps":j.task.steps}),
                )
            })
            .collect::<BTreeMap<_, _>>();
        json!({"jobs":jobs,"runs":self.runs})
    }
}
fn change<T>(state: &AppState, f: impl FnOnce(&mut Book, &Store) -> R<T>) -> R<T> {
    let db = state.database()?;
    let tx = db
        .connection
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    let mut book = db.setting::<Book>(KEY)?;
    let out = f(&mut book, &db)?;
    db.save_setting(KEY, &book)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(out)
}
fn signal() {
    WAKE.notify_one();
    if let Some(app) = crate::sessions::ACTIVITY_TARGET.get() {
        let _ = app.emit("scheduler-changed", ());
    }
}
#[tauri::command(async)]
pub fn scheduled_tasks(
    state: tauri::State<'_, AppState>,
    action: String,
    id: Option<String>,
    task: Option<Value>,
) -> R<Value> {
    let id = id.unwrap_or_default();
    if action == "list" {
        return Ok(state.database()?.setting::<Book>(KEY)?.view());
    }
    let result = change(&state, |b, db| {
        match action.as_str() {
            "activate" => {
                let task: Task = serde_json::from_value(task.unwrap_or_default())
                    .map_err(|_| "Choose a project, model and valid schedule.")?;
                if task.id != id
                    || id.is_empty()
                    || task.environment_id != "local"
                    || task.prompt.trim().is_empty()
                    || task.prompt.len() > 32000
                    || task.steps.len() > 8
                    || task.steps.iter().any(|text| text.trim().is_empty() || text.len() > 32000)
                    || !matches!(task.workspace.as_str(), "current" | "worktree")
                    || !matches!(task.destination.as_str(), "new-thread" | "reuse-thread")
                {
                    return Err("Invalid desktop task.".into());
                }
                if b.jobs.contains_key(&id) || b.runs.iter().any(|r| r.task_id == id && r.active())
                {
                    return Err("Pause the existing task first.".into());
                }
                let root = ws::project_workspace(db, task.project_id.as_deref())?
                    .ok_or("Select a registered project.")?;
                let next = task.schedule.next(now(), true)?;
                let secret = matches!(task.schedule, Schedule::Webhook)
                    .then(|| Uuid::new_v4().simple().to_string());
                b.jobs.insert(
                    id,
                    Job {
                        task,
                        root,
                        next,
                        secret,
                        thread: None,
                        path: None,
                    },
                );
            }
            "pause" => {
                if b.runs
                    .iter()
                    .any(|r| r.task_id == id && matches!(r.status.as_str(), "running" | "stopping"))
                {
                    return Err("Cancel the current run before pausing.".into());
                }
                b.jobs.remove(&id);
                for r in &mut b.runs {
                    if r.task_id == id && matches!(r.status.as_str(), "queued" | "waiting") {
                        r.status = "cancelled".into()
                    }
                }
            }
            "run" => {
                b.enqueue(&id, None)?;
            }
            "approveStep" => {
                let expected = task.and_then(|v| v["step"].as_u64()).ok_or("Missing step.")?;
                b.approve_step(&id, usize::try_from(expected).map_err(|_| "Invalid step.")?)?;
            }
            "cancel" => {
                let r = b
                    .runs
                    .iter_mut()
                    .find(|r| r.id == id && r.active())
                    .ok_or("Run already finished.")?;
                r.status = if matches!(r.status.as_str(), "queued" | "waiting") {
                    "cancelled"
                } else {
                    "stopping"
                }
                .into();
            }
            _ => return Err("Unknown scheduler action.".into()),
        }
        Ok(b.view())
    })?;
    signal();
    Ok(result)
}
async fn execute(state: &AppState, key: &str, job: Job) -> R<()> {
    crate::enterprise::guard::feature(
        lmcode_enterprise_core::policy::ToolCategory::ScheduledTask,
    )?;
    let t = &job.task;
    if ws::project_workspace(&*state.database()?, t.project_id.as_deref())?.as_ref()
        != Some(&job.root)
    {
        return Err("Project changed. Activate the task again.".into());
    }
    let mut path = job.path.clone().unwrap_or_else(|| job.root.clone());
    if t.workspace == "worktree" && job.path.is_none() {
        let dir = state.data_dir.join("scheduled-worktrees");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        path = dir.join(key).to_string_lossy().into_owned();
        let _adding = ADDING_WORKTREE.lock().await;
        ws::perform_git_action(
            &job.root,
            ws::GitAction::WorktreeAdd {
                path: path.clone(),
                branch: format!("codex/scheduled-{key}"),
                create_branch: true,
                base: Some(t.base_branch.clone()),
            },
        )
        .await?;
    }
    crate::workspace::Workspace::open(&path)?;
    let id = change(state, |book, db| {
        let run = book
            .runs
            .iter_mut()
            .find(|r| r.id == key && r.status == "running")
            .ok_or("Cancelled.")?;
        let current = book.jobs.get_mut(&t.id).ok_or("Paused.")?;
        let id = if let Some(id) = &job.thread {
            if !db.conversation_exists(id)?
                || ws::task_workspace(db, id)?.as_deref() != Some(&path)
                || db.pending_turn(id)?.is_some()
                || ws::index(db)?
                    .tasks
                    .get(id)
                    .is_some_and(|m| m.trashed_at.is_some())
            {
                return Err("The scheduled thread is unavailable or has an unsent request.".into());
            }
            id.clone()
        } else {
            let id = db.create_conversation()?.id;
            ws::bind_background_task_workspace(db, &id, None, Some(&path))?;
            db.rename_conversation_if_title(&id, "New conversation", &t.name)?;
            id
        };
        let _lock = state.turns.acquire(&id)?;
        let model = &t.model;
        crate::provider_hub::config::set_conversation_override(
            db,
            &id,
            Some(crate::provider_hub::types::ConversationProviderOverride {
                instance_id: model.instance_id.clone(),
                model: model.model_id.clone(),
                reasoning_effort: None,
                approval_mode: Some("default".into()),
            }),
        )?;
        if model.instance_id == "lmcode" {
            db.save_conversation_model(
                &id,
                &crate::providers::ModelSelection {
                    provider_id: model.provider_id.clone(),
                    model_id: model.model_id.clone().unwrap_or_default(),
                },
            )?;
        }
        db.save_conversation_tools(
            &id,
            &crate::store::ConversationTools {
                sources: vec!["__workspace".into()],
                ..Default::default()
            },
        )?;
        if t.destination == "reuse-thread" {
            current.thread = Some(id.clone());
            current.path = Some(path.clone());
        }
        run.workspace_path = Some(path.clone());
        run.conversation_id = Some(id.clone());
        Ok(id)
    })?;
    signal();
    let turn = crate::chat::send_registered_turn(
        state,
        Some(t.model.instance_id.clone()),
        id.clone(),
        t.prompt.clone(),
        None,
        None,
        Some(false),
        None,
        tauri::ipc::Channel::new(|_| Ok(())),
        None,
        None,
        None,
    );
    tokio::pin!(turn);
    loop {
        tokio::select! {
        result=&mut turn=>return result,
        _=tokio::time::sleep(Duration::from_secs(1))=>{
        if state.database().and_then(|db|db.setting::<Book>(KEY)).is_ok_and(|b|b.runs.iter().any(|r|r.id==key&&r.status=="stopping")){
        if let Ok(Some(s))=state.session_runs.target(Some(&id)){let _=s.request_cancel();}
        }
        }
        }
    }
}
fn tick(app: &AppHandle) -> R<(bool, u64)> {
    let state = app.state::<AppState>();
    let db = state.database()?;
    let mut b = db.setting::<Book>(KEY)?;
    let changed = b.due(now())?;
    let hook = b.jobs.values().any(|j| j.secret.is_some());
    let work = b.start_ready()?;
    if changed || !work.is_empty() {
        db.save_setting(KEY, &b)?;
    }
    drop(db);
    if changed || !work.is_empty() {
        signal();
    }
    for (key, job) in work {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let result = execute(&app.state::<AppState>(), &key, job.clone()).await;
            if let Err(e) = change(&app.state::<AppState>(), |b, _| {
                if let Some(r) = b.runs.iter_mut().find(|r| r.id == key) {
                    r.status = if r.status == "stopping" {
                        "cancelled"
                    } else if result.is_ok() && r.step < job.task.steps.len() {
                        "waiting"
                    } else if result.is_ok() {
                        "completed"
                    } else {
                        "failed"
                    }
                    .into();
                    r.error = result.err().map(|e| e.chars().take(300).collect());
                }
                Ok(())
            }) {
                eprintln!("Scheduler completion: {e}")
            }
            signal();
        });
    }
    let delay = b
        .jobs
        .values()
        .filter_map(|j| j.next)
        .filter(|n| *n > now())
        .min()
        .map(|n| (n - now()).clamp(100, 30000) as u64)
        .unwrap_or(30000);
    Ok((hook, delay))
}
fn delivery(data: &[u8]) -> Option<(&str, &str)> {
    let mut headers = [httparse::EMPTY_HEADER; 32];
    let mut req = httparse::Request::new(&mut headers);
    if !req.parse(data).ok()?.is_complete() || req.method != Some("POST") {
        return None;
    }
    let secret = req.path?.strip_prefix("/hooks/tasks/")?;
    let mut key = None;
    let mut host = false;
    for h in req.headers.iter() {
        if h.name.eq_ignore_ascii_case("origin") || h.name.eq_ignore_ascii_case("transfer-encoding")
        {
            return None;
        }
        if h.name.eq_ignore_ascii_case("host") {
            if host || h.value != ADDR.as_bytes() {
                return None;
            }
            host = true;
        }
        if h.name.eq_ignore_ascii_case("idempotency-key") {
            if key.is_some()
                || h.value.is_empty()
                || h.value.len() > 128
                || !h.value.iter().all(u8::is_ascii_graphic)
            {
                return None;
            }
            key = Some(std::str::from_utf8(h.value).ok()?);
        }
    }
    if !host {
        return None;
    }
    Some((secret, key?))
}
async fn receive(state: &AppState, mut socket: TcpStream) {
    let mut buf = [0; 8192];
    let mut n = 0;
    while n < buf.len() {
        let Ok(count) = socket.read(&mut buf[n..]).await else {
            return;
        };
        if count == 0 {
            return;
        }
        n += count;
        if buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let code = if let Some((secret, key)) = delivery(&buf[..n]) {
        let result = change(state, |b, _| {
            let id = b
                .jobs
                .iter()
                .find(|(_, j)| j.secret.as_deref() == Some(secret))
                .map(|(id, _)| id.clone())
                .ok_or("Unknown endpoint.")?;
            b.enqueue(&id, Some(key.to_owned()))
        });
        match result {
            Ok(_) => {
                signal();
                "202 Accepted"
            }
            Err(e) if e == "Unknown endpoint." => "404 Not Found",
            _ => "409 Conflict",
        }
    } else {
        "400 Bad Request"
    };
    let _ = socket
        .write_all(
            format!("HTTP/1.1 {code}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes(),
        )
        .await;
}
pub fn start(app: AppHandle) -> R<()> {
    change(&app.state::<AppState>(), |b, _| {
        b.recover();
        Ok(())
    })?;
    tauri::async_runtime::spawn(async move {
        let mut listener: Option<TcpListener> = None;
        loop {
            let (hooks, delay) = tick(&app).unwrap_or_else(|error| {
                let _ = app.emit("scheduler-error", error);
                (false, 30000)
            });
            if hooks && listener.is_none() {
                match TcpListener::bind(ADDR).await {
                    Ok(l) => listener = Some(l),
                    Err(e) => {
                        let _ =
                            app.emit("scheduler-error", format!("Cannot listen on {ADDR}: {e}"));
                    }
                }
            } else if !hooks {
                listener = None;
            }
            if LISTENING.swap(listener.is_some(), std::sync::atomic::Ordering::AcqRel)
                != listener.is_some()
            {
                signal();
            }
            tokio::select! {
                _=WAKE.notified()=>{},
                _=tokio::time::sleep(Duration::from_millis(delay))=>{},
                Ok((socket,_))=async{listener.as_ref().unwrap().accept().await},if listener.is_some()=>{
                    let _=timeout(Duration::from_secs(2),receive(&app.state::<AppState>(),socket)).await;
                }
            }
        }
    });
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "Requires permitted loopback sockets"]
    async fn webhook_delivers_once_to_registered_turn() {
        let temp = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(temp.path());
        crate::test_support::select_fixture_model(&state, temp.path());
        let root = temp.path().to_string_lossy().into_owned();
        let response="data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Test completed.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
        let (base, requests, server) =
            crate::test_support::scripted_sse(vec![response.into()]).await;
        {
            let db = state.database().unwrap();
            let mut provider = db.provider("fixture-loopback").unwrap().unwrap();
            provider.base_url = base;
            db.save_provider(&provider).unwrap();
            let project = ws::select_task_workspace(&db, &root, None).unwrap().project;
            let task=serde_json::from_value(json!({"id":"fixture","projectId":project.id,"name":"Fixture","prompt":"Reply Test completed.","workspace":"current","baseBranch":"HEAD","model":{"instanceId":"lmcode","providerId":"fixture-loopback","modelId":"fixture-model"},"schedule":{"kind":"webhook"},"destination":"reuse-thread","environmentId":"local"})).unwrap();
            let mut book = Book::default();
            book.jobs.insert(
                "fixture".into(),
                Job {
                    task,
                    root,
                    next: None,
                    secret: Some("secret".into()),
                    thread: None,
                    path: None,
                },
            );
            db.save_setting(KEY, &book).unwrap();
        }
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        for _ in 0..2 {
            let mut client = TcpStream::connect(listener.local_addr().unwrap())
                .await
                .unwrap();
            let (socket, _) = listener.accept().await.unwrap();
            client.write_all(format!("POST /hooks/tasks/secret HTTP/1.1\r\nHost: {ADDR}\r\nIdempotency-Key: delivery1\r\n\r\n").as_bytes()).await.unwrap();
            receive(&state, socket).await;
            let mut reply = String::new();
            client.read_to_string(&mut reply).await.unwrap();
            assert!(reply.contains("202 Accepted"));
        }
        let (key, job) = change(&state, |b, _| {
            assert_eq!(b.runs.len(), 1);
            b.runs[0].status = "running".into();
            Ok((b.runs[0].id.clone(), b.jobs["fixture"].clone()))
        })
        .unwrap();
        timeout(Duration::from_secs(15), execute(&state, &key, job))
            .await
            .unwrap()
            .unwrap();
        server.await.unwrap();
        let db = state.database().unwrap();
        let b = db.setting::<Book>(KEY).unwrap();
        let id = b.jobs["fixture"].thread.as_deref().unwrap();
        assert_eq!(requests.lock().unwrap().len(), 1);
        assert_eq!(
            db.messages(id).unwrap().last().unwrap().content,
            "Test completed."
        );
        assert_eq!(
            db.conversation_tools(id).unwrap().access_mode,
            crate::permissions::AccessMode::Ask
        );
    }

    #[test]
    fn calendar_is_local_and_once_is_not_repeated() {
        let t = now();
        let fixed = Schedule::Fixed {
            time: "14:00".into(),
            days: vec![1],
        };
        let next = fixed.next(t, true).unwrap().unwrap();
        assert!(next > t);
        assert_eq!(
            Local
                .timestamp_millis_opt(next)
                .unwrap()
                .weekday()
                .num_days_from_sunday(),
            1
        );
        let once = Schedule::Once {
            run_at: Local
                .timestamp_millis_opt(next)
                .unwrap()
                .format("%Y-%m-%dT%H:%M")
                .to_string(),
        };
        assert_eq!(once.next(t, true).unwrap(), Some(next));
        assert_eq!(once.next(next, false).unwrap(), None);
        assert!(once.next(next, true).is_err());
    }
    #[test]
    fn only_local_post_with_delivery_key() {
        let req = format!(
            "POST /hooks/tasks/secret HTTP/1.1\r\nHost: {ADDR}\r\nIdempotency-Key: one\r\n\r\n"
        );
        assert_eq!(delivery(req.as_bytes()), Some(("secret", "one")));
        for bad in [
            req.replace("POST", "GET"),
            req.replace(ADDR, "example.org"),
            req.replace("Host:", "Origin: null\r\nHost:"),
            req.replace("Idempotency-Key", "Missing"),
        ] {
            assert!(delivery(bad.as_bytes()).is_none())
        }
    }
    #[test]
    fn runs_share_a_checkout_in_turn_and_worktrees_run_beside_them() {
        let job = |id: &str, workspace: &str, root: &str| -> Job {
            serde_json::from_value(json!({"root":root,"task":{"id":id,"name":id,"prompt":"p",
                "projectId":"p","workspace":workspace,"baseBranch":"main","model":{"instanceId":"lmcode"},
                "schedule":{"kind":"webhook"},"destination":"new-thread","environmentId":"local"}})).unwrap()
        };
        let mut book = Book::default();
        for (id, workspace, root) in [
            ("a", "current", "/repo"),
            ("b", "current", "/repo/nested"),
            ("c", "worktree", "/repo"),
            ("d", "current", "/other"),
        ] {
            book.jobs.insert(id.into(), job(id, workspace, root));
            book.enqueue(id, None).unwrap();
        }
        let started = |book: &mut Book| -> Vec<String> {
            let ready = book.start_ready().unwrap();
            ready.into_iter().map(|(_, job)| job.task.id).collect()
        };
        assert_eq!(started(&mut book), ["a", "c"]);
        assert!(started(&mut book).is_empty());
        let finish = |book: &mut Book, id: &str| {
            book.runs.iter_mut().find(|r| r.task_id == id).unwrap().status = "completed".into();
        };
        finish(&mut book, "c");
        assert_eq!(started(&mut book), ["d"]);
        finish(&mut book, "a");
        assert_eq!(started(&mut book), ["b"]);
    }

    #[test]
    fn workflow_approval_survives_restart_and_cannot_advance_twice() {
        let mut book = Book::default();
        let task: Task = serde_json::from_value(json!({
            "id":"wf","name":"workflow","prompt":"review","steps":["fix","verify"],
            "workspace":"current","baseBranch":"HEAD","model":{"instanceId":"lmcode"},
            "schedule":{"kind":"webhook"},"destination":"new-thread","environmentId":"local"
        })).unwrap();
        book.jobs.insert("wf".into(), Job { task, root: "/repo".into(), next: None, secret: None, thread: None, path: None });
        let key = book.enqueue("wf", None).unwrap();
        assert!(book.approve_step(&key, 0).is_err());
        let run = &mut book.runs[0];
        run.conversation_id = Some("conversation".into());
        run.workspace_path = Some("/repo".into());
        run.status = "waiting".into();
        let db = Store::open_memory().unwrap();
        db.save_setting(KEY, &book).unwrap();
        let mut restored = db.setting::<Book>(KEY).unwrap();
        restored.recover();
        assert!(restored.enqueue("wf", None).is_err());
        restored.approve_step(&key, 0).unwrap();
        assert_eq!(restored.runs[0].step, 1);
        assert_eq!(restored.runs[0].status, "queued");
        assert!(restored.approve_step(&key, 0).is_err());
        restored.runs[0].status = "waiting".into();
        assert!(restored.approve_step(&key, 0).is_err());
        restored.approve_step(&key, 1).unwrap();
        assert_eq!(restored.runs[0].step, 2);
    }

    #[test]
    fn durable_queue_coalesces_missed_ticks_and_never_replays_interrupted_runs() {
        let mut b = Book::default();
        let task:Task=serde_json::from_value(json!({"id":"x","name":"n","prompt":"p","workspace":"current","baseBranch":"HEAD","model":{"instanceId":"lmcode"},"schedule":{"kind":"interval","every":1,"unit":"minutes"},"destination":"new-thread","environmentId":"local"})).unwrap();
        b.jobs.insert(
            "x".into(),
            Job {
                task,
                root: "/".into(),
                next: Some(1),
                secret: None,
                thread: None,
                path: None,
            },
        );
        assert!(b.due(600000).unwrap());
        assert_eq!(b.jobs["x"].next, Some(660000));
        assert!(!b.due(800000).unwrap());
        b.runs[0].status = "running".into();
        let store = Store::open_memory().unwrap();
        store.save_setting(KEY, &b).unwrap();
        let mut b = store.setting::<Book>(KEY).unwrap();
        b.recover();
        assert_eq!(b.runs[0].status, "interrupted");
        let id = b.enqueue("x", Some("delivery".into())).unwrap();
        assert_eq!(id, b.enqueue("x", Some("delivery".into())).unwrap());
        assert_eq!(b.runs.len(), 2);
    }
}
