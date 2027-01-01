//! Tasks that start by themselves: at a time, again and again, or when another
//! service calls. The list is kept here, and only tasks the user turned on run.
mod cron;
mod webhook;

use crate::{
    store::{now, Store},
    voice_agent::notify::{send_notification, summarize_reply_for_notification, NotifyUrgency},
    workspace_ui as ws, AppState,
};
use chrono::{Datelike, Local, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{timeout, Duration};
use uuid::Uuid;
use webhook::{Delivery, Request, Rules};

type R<T> = Result<T, String>;
static LISTENING: AtomicBool = AtomicBool::new(false);
static WAKE: tokio::sync::Notify = tokio::sync::Notify::const_new();
const KEY: &str = "task_scheduler_v1";
const LOG: &str = "task_deliveries_v1";
/// Leaves response slots free for conversations the user starts.
const MAX_PARALLEL: usize = 2;
const ADDR: &str = "127.0.0.1:47831";
const MINUTE: i64 = 60_000;
/// Later than this counts as missed.
const LATE: i64 = 10 * MINUTE;
/// How long a check may take before a run.
const CHECK: Duration = Duration::from_secs(120);
/// Calls that can wait for one task.
const WAITING: usize = 20;
/// Calls one task takes in a minute.
const RATE: usize = 60;
/// A service may send the same event again for days.
const REMEMBER: i64 = 7 * 24 * 60 * MINUTE;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    instance_id: String,
    #[serde(default)]
    model_id: Option<String>,
    #[serde(default)]
    provider_id: Option<String>,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    driver: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", rename_all_fields = "camelCase")]
enum Schedule {
    Interval { every: i64, unit: String },
    Fixed { time: String, days: Vec<u32> },
    Once { run_at: String },
    Cron { line: String },
    Webhook,
}
impl Default for Schedule {
    fn default() -> Self {
        Self::Fixed { time: "09:00".into(), days: vec![1, 2, 3, 4, 5] }
    }
}
impl Schedule {
    fn next(&self, after: i64, first: bool) -> R<Option<i64>> {
        let invalid = "Invalid schedule or time in the past.";
        Ok(match self {
            Self::Webhook => None,
            Self::Cron { line } => Some(cron::Cron::parse(line)?.next(after).ok_or("This time never comes.")?),
            Self::Interval { every, unit } => {
                let factor = match unit.as_str() {
                    "minutes" => MINUTE,
                    "hours" => 60 * MINUTE,
                    "days" => 24 * 60 * MINUTE,
                    _ => return Err(invalid.into()),
                };
                if !(1..=10080).contains(every) {
                    return Err(invalid.into());
                }
                Some(after + every * factor)
            }
            Self::Once { run_at } if first => {
                let naive = chrono::NaiveDateTime::parse_from_str(run_at, "%Y-%m-%dT%H:%M").map_err(|_| "Choose a date and time.")?;
                let at = Local.from_local_datetime(&naive).earliest().ok_or("The clocks skip this time. Choose another one.")?;
                Some(Some(at.timestamp_millis()).filter(|at| *at > after).ok_or("This time has passed. Choose a later one.")?)
            }
            Self::Once { .. } => None,
            Self::Fixed { time, days } => {
                let t = chrono::NaiveTime::parse_from_str(time, "%H:%M").map_err(|_| "Choose a time of day.")?;
                let today = Local.timestamp_millis_opt(after).single().ok_or(invalid)?.date_naive();
                Some(
                    (0..=14)
                        .find_map(|i| {
                            let d = today + chrono::Duration::days(i);
                            if !days.is_empty() && !days.contains(&d.weekday().num_days_from_sunday()) {
                                return None;
                            }
                            Local.from_local_datetime(&d.and_time(t)).earliest().map(|d| d.timestamp_millis()).filter(|v| *v > after)
                        })
                        .ok_or(invalid)?,
                )
            }
        })
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Tell {
    #[default]
    Always,
    Problems,
    Never,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Missed {
    /// Several missed times become one run.
    #[default]
    Once,
    Skip,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Busy {
    #[default]
    Wait,
    Skip,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Task {
    id: String,
    name: String,
    prompt: String,
    /// Later messages in the same thread. Each one waits for the user.
    steps: Vec<String>,
    project_id: Option<String>,
    /// `current` or `worktree`.
    workspace: String,
    base_branch: String,
    model: Option<Model>,
    schedule: Schedule,
    /// `new-thread` or `reuse-thread`.
    destination: String,
    /// The permission mode, in the words of the agent that runs it.
    access: Option<String>,
    effort: Option<String>,
    /// API models may also run commands.
    commands: bool,
    notify: Tell,
    missed: Missed,
    busy: Busy,
    /// Stops a run that takes longer.
    minutes: Option<u32>,
    /// Marks the thread as done after a good run.
    settle: bool,
    /// Prepares a new worktree with the project's own command.
    setup: String,
    /// A command that decides whether there is anything to do.
    check: String,
    webhook: Rules,
    created_at: i64,
    updated_at: i64,
}
impl Task {
    /// Short enough to keep, whether it is complete or not.
    fn fits(&self) -> R<()> {
        let texts = [&self.setup, &self.check, &self.base_branch];
        if self.id.is_empty() || self.id.len() > 80 || !self.id.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)) {
            return Err("Invalid task.".into());
        }
        if self.name.chars().count() > 140 || self.prompt.len() > 32_000 || self.steps.len() > 8 || self.steps.iter().any(|step| step.len() > 32_000) {
            return Err("Use up to 140 characters for the name, 32,000 for a message and 8 further steps.".into());
        }
        if texts.iter().any(|text| text.len() > 4000 || text.contains('\0')) {
            return Err("A command is too long.".into());
        }
        Ok(())
    }
    /// Everything a run needs.
    fn ready(&self) -> R<()> {
        self.fits()?;
        if self.name.trim().is_empty() {
            return Err("Give the task a name.".into());
        }
        if self.prompt.trim().is_empty() || self.steps.iter().any(|step| step.trim().is_empty()) {
            return Err("Write what the agent should do.".into());
        }
        if self.model.as_ref().is_none_or(|model| model.instance_id.is_empty()) {
            return Err("Choose a model.".into());
        }
        if !matches!(self.workspace.as_str(), "current" | "worktree") || !matches!(self.destination.as_str(), "new-thread" | "reuse-thread") {
            return Err("Choose where the task works.".into());
        }
        let word = |text: &Option<String>| text.as_ref().is_none_or(|text| text.len() <= 60 && text.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)));
        if !word(&self.access) || !word(&self.effort) || self.minutes.is_some_and(|minutes| !(1..=1440).contains(&minutes)) {
            return Err("Invalid task.".into());
        }
        self.webhook.check()
    }
    fn shares_folder(&self) -> bool {
        self.workspace != "worktree"
    }
}

fn yes() -> bool {
    true
}
#[derive(Clone, Serialize, Deserialize)]
struct Job {
    task: Task,
    #[serde(default)]
    root: String,
    next: Option<i64>,
    /// The part of the webhook address nobody can guess.
    secret: Option<String>,
    thread: Option<String>,
    path: Option<String>,
    /// Earlier versions kept only tasks that were on.
    #[serde(default = "yes")]
    enabled: bool,
    /// A secret for signatures is in the vault.
    #[serde(default)]
    signed: bool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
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
    #[serde(default)]
    finished_at: Option<i64>,
    /// schedule, late, manual, webhook
    #[serde(default)]
    trigger: String,
    /// The first message with the request in it, until the run ends.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prompt: Option<String>,
    /// Waits for more calls that belong to it: what they share, and until when.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    gather: Option<(String, i64)>,
}
impl Run {
    fn active(&self) -> bool {
        matches!(self.status.as_str(), "queued" | "running" | "stopping" | "waiting")
    }
    fn end(&mut self, status: &str, error: Option<String>) {
        self.status = status.into();
        self.error = error;
        self.finished_at = Some(now());
        self.prompt = None;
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

    /// After a start: nothing can still be running, and clocks may have changed.
    fn recover(&mut self) {
        for r in &mut self.runs {
            if matches!(r.status.as_str(), "running" | "stopping") {
                r.end("interrupted", Some("LM Code closed while it was working. Look at the thread before you run it again.".into()));
            }
        }
        let time = now();
        for job in self.jobs.values_mut().filter(|job| job.next.is_some_and(|next| next > time)) {
            if matches!(job.task.schedule, Schedule::Fixed { .. } | Schedule::Cron { .. }) {
                job.next = job.task.schedule.next(time, false).ok().flatten();
            }
        }
    }

    fn put(&mut self, run: Run) -> String {
        let (id, task) = (run.id.clone(), run.task_id.clone());
        self.runs.insert(0, run);
        let drop_oldest = |runs: &mut Vec<Run>, of: Option<&str>| {
            if let Some(at) = runs.iter().rposition(|r| !r.active() && of.is_none_or(|task| r.task_id == task)) {
                runs.remove(at);
            }
        };
        if self.runs.iter().filter(|r| r.task_id == task).count() > 50 {
            drop_oldest(&mut self.runs, Some(&task));
        }
        if self.runs.len() > 500 {
            drop_oldest(&mut self.runs, None);
        }
        id
    }
    fn enqueue(&mut self, id: &str, trigger: &str) -> R<String> {
        if !self.jobs.contains_key(id) {
            return Err("This task no longer exists.".into());
        }
        if self.runs.iter().any(|r| r.task_id == id && r.active()) {
            return Err("Task is already pending.".into());
        }
        Ok(self.put(Run { id: Uuid::new_v4().to_string(), task_id: id.into(), at: now(), status: "queued".into(), trigger: trigger.into(), ..Default::default() }))
    }
    /// Says in the history why nothing happened. The same reason again only gets a new time.
    fn skipped(&mut self, id: &str, reason: &str) {
        let last = self.runs.iter_mut().find(|r| r.task_id == id && !r.active());
        if let Some(run) = last.filter(|r| r.status == "skipped" && r.error.as_deref() == Some(reason)) {
            run.finished_at = Some(now());
            return;
        }
        self.put(Run { id: Uuid::new_v4().to_string(), task_id: id.into(), at: now(), status: "skipped".into(), error: Some(reason.into()), finished_at: Some(now()), trigger: "schedule".into(), ..Default::default() });
    }

    fn due(&mut self, t: i64) -> R<bool> {
        let due: Vec<_> = self.jobs.iter().filter(|(_, j)| j.enabled && j.next.is_some_and(|n| n <= t)).map(|(k, _)| k.clone()).collect();
        let mut changed = false;
        for id in due {
            let job = &self.jobs[&id];
            let (missed, busy) = (job.task.missed, job.task.busy);
            let late = t - job.next.unwrap_or(t) > LATE;
            let working = self.runs.iter().any(|r| r.task_id == id && r.active());
            if working && busy == Busy::Wait {
                continue;
            }
            // A schedule that stopped making sense must not stop the others.
            let next = job.task.schedule.next(t, false).unwrap_or_default();
            if working {
                self.skipped(&id, "The run before it was still working.");
            } else if late && missed == Missed::Skip {
                self.skipped(&id, "LM Code was not running at that time.");
            } else {
                self.enqueue(&id, if late { "late" } else { "schedule" })?;
            }
            let job = self.jobs.get_mut(&id).ok_or("Task missing.")?;
            job.next = next;
            if next.is_none() {
                job.enabled = false;
            }
            changed = true;
        }
        Ok(changed)
    }
    /// Mark the oldest runs that may start now. Runs that edit a project's own
    /// checkout take turns, and so do the runs of one task. A run in its own
    /// worktree can work beside others.
    fn start_ready(&mut self) -> R<Vec<(Run, Job)>> {
        let checkout = |job: &Job| job.task.shares_folder().then(|| job.root.clone());
        let nested = |a: &str, b: &str| {
            let (a, b) = (std::path::Path::new(a), std::path::Path::new(b));
            a.starts_with(b) || b.starts_with(a)
        };
        let mut occupied = Vec::new();
        let mut working = Vec::new();
        let mut count = 0;
        for run in self.runs.iter().filter(|run| run.active() && run.status != "queued") {
            working.push(run.task_id.clone());
            // A step that waits for the user leaves the folder to others.
            if run.status != "waiting" {
                count += 1;
                occupied.extend(self.jobs.get(&run.task_id).and_then(checkout));
            }
        }
        let mut ready = Vec::new();
        let time = now();
        for run in self.runs.iter_mut().rev().filter(|r| r.status == "queued" && r.gather.as_ref().is_none_or(|(_, until)| *until <= time)) {
            if count >= MAX_PARALLEL {
                break;
            }
            let Some(job) = self.jobs.get(&run.task_id) else {
                run.end("cancelled", Some("The task was deleted.".into()));
                continue;
            };
            let mut job = job.clone();
            let root = checkout(&job);
            if working.contains(&run.task_id) || root.as_ref().is_some_and(|root| occupied.iter().any(|other| nested(root, other))) {
                continue;
            }
            if run.step > 0 {
                job.task.prompt = job.task.steps.get(run.step - 1).ok_or("Step missing.")?.clone();
                job.thread = Some(run.conversation_id.clone().ok_or("Thread missing.")?);
                job.path = Some(run.workspace_path.clone().ok_or("Workspace missing.")?);
            } else if let Some(prompt) = &run.prompt {
                job.task.prompt = prompt.clone();
            } else {
                // Started by hand: there is no request to read from.
                job.task.prompt = Request::default().render(&job.task.prompt);
            }
            run.status = "running".into();
            count += 1;
            working.push(run.task_id.clone());
            occupied.extend(root);
            ready.push((run.clone(), job));
        }
        Ok(ready)
    }

    /// Writes a task down. One that is on keeps its address and its thread.
    fn save(&mut self, mut task: Task, root: Option<String>, on: Option<bool>) -> R<()> {
        let before = self.jobs.get(&task.id);
        if self.runs.iter().any(|r| r.task_id == task.id && matches!(r.status.as_str(), "running" | "stopping")) {
            return Err("Wait for the current run, or cancel it first.".into());
        }
        let enabled = on.unwrap_or_else(|| before.is_some_and(|job| job.enabled));
        let root = root.unwrap_or_default();
        if enabled {
            task.ready()?;
            if root.is_empty() {
                return Err("Choose a project.".into());
            }
        } else {
            task.fits()?;
        }
        let webhook = matches!(task.schedule, Schedule::Webhook);
        let unchanged = before.is_some_and(|job| job.enabled && json!(job.task.schedule) == json!(task.schedule));
        let next = match before {
            _ if !enabled => None,
            // Saving a new name does not start an interval over.
            Some(job) if unchanged && job.next.is_some() => job.next,
            _ => task.schedule.next(now(), true)?,
        };
        let stays = before.is_some_and(|job| job.root == root && job.task.workspace == task.workspace && job.task.destination == task.destination);
        task.created_at = before.map_or_else(|| if task.created_at > 0 { task.created_at } else { now() }, |job| job.task.created_at);
        task.updated_at = now();
        let job = Job {
            root, next, enabled,
            secret: before.and_then(|job| job.secret.clone()).or_else(|| webhook.then(new_secret)),
            thread: before.filter(|_| stays).and_then(|job| job.thread.clone()),
            path: before.filter(|_| stays).and_then(|job| job.path.clone()),
            signed: before.is_some_and(|job| job.signed),
            task,
        };
        self.jobs.insert(job.task.id.clone(), job);
        Ok(())
    }
    /// What is waiting goes. What is running is the user's to stop.
    fn drop_waiting(&mut self, id: &str) -> R<()> {
        if self.runs.iter().any(|r| r.task_id == id && matches!(r.status.as_str(), "running" | "stopping")) {
            return Err("Cancel the current run first.".into());
        }
        for run in self.runs.iter_mut().filter(|r| r.task_id == id && r.active()) {
            run.end("cancelled", None);
        }
        Ok(())
    }
    fn listens(&self) -> bool {
        self.jobs.values().any(|job| job.enabled && matches!(job.task.schedule, Schedule::Webhook))
    }

    fn view(&self) -> Value {
        let listening = LISTENING.load(Ordering::Acquire);
        let mut tasks: Vec<_> = self.jobs.values().collect();
        tasks.sort_by_key(|job| std::cmp::Reverse(job.task.created_at));
        let tasks: Vec<_> = tasks
            .into_iter()
            .map(|job| {
                let webhook = matches!(job.task.schedule, Schedule::Webhook);
                let endpoint = job.secret.as_ref().filter(|_| webhook && job.enabled && listening).map(|s| format!("http://{ADDR}/hooks/tasks/{s}"));
                let mut view = json!(job.task);
                for (name, value) in [("enabled", json!(job.enabled)), ("next", json!(job.next)), ("endpoint", json!(endpoint)), ("signed", json!(job.signed)), ("thread", json!(job.thread))] {
                    view[name] = value;
                }
                view
            })
            .collect();
        let runs: Vec<_> = self.runs.iter().map(|run| {
            let mut view = json!(run);
            if let Some(view) = view.as_object_mut() {
                view.remove("prompt");
            }
            view
        }).collect();
        json!({"tasks": tasks, "runs": runs})
    }
}
fn new_secret() -> String {
    Uuid::new_v4().simple().to_string()
}
/// The vault takes only small letters, digits and hyphens.
fn vault_id(task: &str) -> String {
    use sha2::Digest;
    let hash = sha2::Sha256::digest(task.as_bytes());
    format!("task-webhook-{}", hash.iter().take(16).map(|byte| format!("{byte:02x}")).collect::<String>())
}

/// The last calls, and what they were known by.
#[derive(Default, Serialize, Deserialize)]
struct Log {
    entries: VecDeque<Delivery>,
    seen: BTreeMap<String, Vec<(String, i64)>>,
}
impl Log {
    fn add(&mut self, delivery: Delivery) {
        let task = delivery.task_id.clone();
        self.entries.push_front(delivery);
        if self.entries.iter().filter(|entry| entry.task_id == task).count() > 50 {
            if let Some(at) = self.entries.iter().rposition(|entry| entry.task_id == task) {
                self.entries.remove(at);
            }
        }
        self.entries.truncate(200);
    }
    /// Whether this event came before. If not, it is remembered.
    fn repeats(&mut self, task: &str, key: &str) -> bool {
        use sha2::Digest;
        let time = now();
        let key: String = sha2::Sha256::digest(key.as_bytes()).iter().take(12).map(|byte| format!("{byte:02x}")).collect();
        let seen = self.seen.entry(task.into()).or_default();
        seen.retain(|(_, at)| time - *at < REMEMBER);
        if seen.iter().any(|(known, _)| *known == key) {
            return true;
        }
        seen.push((key, time));
        if seen.len() > 500 {
            seen.remove(0);
        }
        false
    }
    fn forget(&mut self, task: &str) {
        self.entries.retain(|entry| entry.task_id != task);
        self.seen.remove(task);
    }
}

fn change<T>(state: &AppState, f: impl FnOnce(&mut Book, &Store) -> R<T>) -> R<T> {
    let db = state.database()?;
    let tx = db.connection.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut book = db.setting::<Book>(KEY)?;
    let out = f(&mut book, &db)?;
    db.save_setting(KEY, &book)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(out)
}
fn note(db: &Store, f: impl FnOnce(&mut Log)) -> R<()> {
    let mut log = db.setting::<Log>(LOG)?;
    f(&mut log);
    db.save_setting(LOG, &log)
}
fn signal() {
    WAKE.notify_one();
    if let Some(app) = crate::sessions::ACTIVITY_TARGET.get() {
        let _ = app.emit("scheduler-changed", ());
    }
}

#[tauri::command(async)]
pub fn scheduled_tasks(state: tauri::State<'_, AppState>, action: String, id: Option<String>, task: Option<Value>) -> R<Value> {
    act(&state, &action, id.unwrap_or_default(), task.unwrap_or_default())
}

fn act(state: &AppState, action: &str, id: String, input: Value) -> R<Value> {
    match action {
        "list" => return Ok(state.database()?.setting::<Book>(KEY)?.view()),
        // The next times, so a schedule can be checked before it is saved.
        "preview" => {
            let schedule: Schedule = serde_json::from_value(input).map_err(|_| "Choose a time.")?;
            let mut times = Vec::new();
            let mut after = now();
            while times.len() < 3 {
                let Some(next) = schedule.next(after, times.is_empty())? else { break };
                times.push(next);
                after = next;
            }
            return Ok(json!(times));
        }
        "deliveries" => {
            let log = state.database()?.setting::<Log>(LOG)?;
            return Ok(json!(log.entries.iter().filter(|entry| entry.task_id == id).collect::<Vec<_>>()));
        }
        // The secret goes to the vault first. The task only remembers that there is one.
        "sign" => {
            let secret = input.as_str().unwrap_or_default();
            if secret.len() > 1000 {
                return Err("This secret is too long.".into());
            }
            if !state.database()?.setting::<Book>(KEY)?.jobs.contains_key(&id) {
                return Err("This task no longer exists.".into());
            }
            if secret.is_empty() { state.vault.clear(&vault_id(&id))? } else { state.vault.save(&vault_id(&id), secret.as_bytes())? }
        }
        _ => {}
    }
    let result = change(state, |b, db| {
        match action {
            "save" | "import" => {
                let list = if action == "import" { input.as_array().cloned().unwrap_or_default() } else { vec![input] };
                for entry in list.into_iter().take(200) {
                    let on = entry["enabled"].as_bool();
                    let task: Task = match serde_json::from_value(entry) {
                        Ok(task) => task,
                        Err(_) if action == "import" => continue,
                        Err(_) => return Err("Choose a project, a model and a time.".into()),
                    };
                    if action == "import" {
                        // From an earlier version, which kept its list in the window. It never replaces anything.
                        if let Some(job) = b.jobs.get_mut(&task.id) {
                            if let (Some(kept), Some(old)) = (&mut job.task.model, task.model) {
                                kept.label = kept.label.take().or(old.label);
                                kept.driver = kept.driver.take().or(old.driver);
                            }
                            continue;
                        }
                    } else if task.id != id {
                        return Err("Invalid task.".into());
                    }
                    let root = ws::project_workspace(db, task.project_id.as_deref())?;
                    if action == "import" {
                        // One broken entry must not keep the others out.
                        let _ = b.save(task, root, Some(false));
                    } else {
                        b.save(task, root, on)?;
                    }
                }
            }
            "enable" | "disable" => {
                let job = b.jobs.get(&id).ok_or("This task no longer exists.")?;
                let task = job.task.clone();
                if action == "disable" {
                    b.drop_waiting(&id)?;
                }
                let root = ws::project_workspace(db, task.project_id.as_deref())?;
                b.save(task, root, Some(action == "enable"))?;
            }
            "delete" => {
                b.drop_waiting(&id)?;
                b.jobs.remove(&id);
                b.runs.retain(|run| run.task_id != id);
                note(db, |log| log.forget(&id))?;
            }
            "run" => {
                let job = b.jobs.get_mut(&id).ok_or("This task no longer exists.")?;
                job.task.ready()?;
                job.root = ws::project_workspace(db, job.task.project_id.as_deref())?.ok_or("Choose a project.")?;
                b.enqueue(&id, "manual")?;
            }
            "clear" => b.runs.retain(|run| run.task_id != id || run.active()),
            "rotate" => b.jobs.get_mut(&id).ok_or("This task no longer exists.")?.secret = Some(new_secret()),
            "sign" => b.jobs.get_mut(&id).ok_or("This task no longer exists.")?.signed = !input.as_str().unwrap_or_default().is_empty(),
            // Sends a kept request again, for example after the prompt changed.
            "replay" => {
                let mut again = db.setting::<Log>(LOG)?.entries.into_iter().find(|entry| entry.id == id).ok_or("This request is no longer kept.")?;
                let request = again.request()?;
                let job = b.jobs.get(&again.task_id).ok_or("This task no longer exists.")?;
                job.task.ready()?;
                let run = call(b, &again.task_id.clone(), &request)?;
                // Whoever sends it by hand does not want to wait for more.
                if let Some(run) = b.runs.iter_mut().find(|known| known.id == run.id()) {
                    run.gather = None;
                }
                again = Delivery { outcome: "started".into(), reason: Some("Sent again by you.".into()), run_id: Some(run.id().into()), ..Delivery::new(&again.task_id, &request) };
                note(db, |log| log.add(again))?;
            }
            "approveStep" => {
                let expected = input["step"].as_u64().ok_or("Missing step.")?;
                b.approve_step(&id, usize::try_from(expected).map_err(|_| "Invalid step.")?)?;
            }
            "cancel" => {
                let run = b.runs.iter_mut().find(|r| r.id == id && r.active()).ok_or("Run already finished.")?;
                if matches!(run.status.as_str(), "queued" | "waiting") {
                    run.end("cancelled", None);
                } else {
                    run.status = "stopping".into();
                }
            }
            _ => return Err("Unknown scheduler action.".into()),
        }
        Ok(b.view())
    })?;
    if action == "delete" {
        let _ = state.vault.clear(&vault_id(&id));
    }
    signal();
    Ok(result)
}

/* Running ---------------------------------------------------------------- */

/// How a run ended when nothing went wrong.
#[derive(Debug, PartialEq)]
enum End {
    Done,
    /// The check said no.
    Nothing,
}

/// Threads a task is working in right now. The task tells the user itself.
static OWN: std::sync::Mutex<std::collections::BTreeSet<String>> = std::sync::Mutex::new(std::collections::BTreeSet::new());
struct Own(String);
impl Own {
    fn new(thread: &str) -> Self {
        OWN.lock().unwrap_or_else(|e| e.into_inner()).insert(thread.into());
        Self(thread.into())
    }
}
impl Drop for Own {
    fn drop(&mut self) {
        OWN.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
    }
}
pub(crate) fn owns(thread: &str) -> bool {
    OWN.lock().unwrap_or_else(|e| e.into_inner()).contains(thread)
}

fn cancelled(state: &AppState, key: &str) -> bool {
    state.database().and_then(|db| db.setting::<Book>(KEY)).is_ok_and(|book| !book.runs.iter().any(|run| run.id == key && run.status == "running"))
}

async fn execute(state: &AppState, run: &Run, mut job: Job) -> R<End> {
    crate::enterprise::guard::feature(lmcode_enterprise_core::policy::ToolCategory::ScheduledTask)?;
    let model = job.task.model.clone().ok_or("Choose a model.")?;
    let minutes = job.task.minutes;
    let limit = tokio::time::sleep(Duration::from_secs(60 * u64::from(minutes.unwrap_or(24 * 60))));
    tokio::pin!(limit);
    job.root = ws::project_workspace(&*state.database()?, job.task.project_id.as_deref())?.ok_or("The project of this task was removed.")?;
    let mut prompt = job.task.prompt.clone();
    if run.step == 0 && !job.task.check.trim().is_empty() {
        match check(&job.root, &job.task.check).await? {
            Some(said) => prompt = prompt.replace("{{check}}", &said),
            None => return Ok(End::Nothing),
        }
    }
    let id = thread(state, &run.id, &job, &model).await?;
    let _own = Own::new(&id);
    signal();
    let turn = crate::chat::send_registered_turn(
        state, Some(model.instance_id.clone()), id.clone(), prompt, None, None, Some(false), None,
        tauri::ipc::Channel::new(|_| Ok(())), None, None, None,
    );
    tokio::pin!(turn);
    let mut over = false;
    loop {
        tokio::select! {
            result = &mut turn => {
                if over {
                    return Err(format!("Stopped after {} minutes.", minutes.unwrap_or_default()));
                }
                result?;
                return if last_status(state, &id)?.as_deref() == Some("interrupted") { Err("The answer was interrupted.".into()) } else { Ok(End::Done) };
            }
            () = &mut limit, if !over => {
                over = true;
                stop(state, &id);
            }
            () = tokio::time::sleep(Duration::from_secs(1)) => {
                if over || cancelled(state, &run.id) {
                    stop(state, &id);
                }
            }
        }
    }
}
fn stop(state: &AppState, thread: &str) {
    if let Ok(Some(session)) = state.session_runs.target(Some(thread)) {
        let _ = session.request_cancel();
    }
}
fn last_status(state: &AppState, thread: &str) -> R<Option<String>> {
    Ok(state.database()?.connection.query_row(
        "SELECT status FROM messages WHERE conversation_id=?1 AND role='assistant' ORDER BY created_at DESC, rowid DESC LIMIT 1", [thread], |row| row.get(0),
    ).ok())
}

/// Runs the user's own question first. What it prints can go into the prompt.
async fn check(root: &str, command: &str) -> R<Option<String>> {
    crate::enterprise::guard::feature(lmcode_enterprise_core::policy::ToolCategory::Terminal)?;
    let done = crate::worktrees::own_command(std::path::Path::new(root), command, CHECK).await.map_err(|error| format!("The check failed: {error}"))?;
    if !done.status.success() {
        return Ok(None);
    }
    let said = String::from_utf8_lossy(&done.stdout);
    Ok(Some(said.trim().chars().take(16_000).collect()))
}

/// The thread this run writes to, with the model and the access of the task.
async fn thread(state: &AppState, key: &str, job: &Job, model: &Model) -> R<String> {
    let t = &job.task;
    let known = match &job.thread {
        Some(id) if usable(state, id)? => {
            // The user may be talking to it. Their turn comes first.
            let mut waited = 0;
            while state.database()?.pending_turn(id)?.is_some() || state.session_runs.is_active(id)? {
                if waited > 3600 || cancelled(state, key) {
                    return Err("The thread of this task was busy for an hour.".into());
                }
                waited += 3;
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
            Some(id.clone())
        }
        _ => None,
    };
    let id = match known {
        Some(id) => id,
        None => {
            let id = {
                let db = state.database()?;
                let id = db.create_conversation()?.id;
                ws::bind_background_task_workspace(&db, &id, t.project_id.as_deref(), None)?;
                db.rename_conversation_if_title(&id, "New conversation", &t.name)?;
                id
            };
            if !t.shares_folder() {
                let start = crate::worktrees::Start::named(&t.name, &t.base_branch, &t.setup);
                crate::worktrees::create(state, &id, start).await?;
            }
            id
        }
    };
    let db = state.database()?;
    let path = ws::task_workspace(&db, &id)?.filter(|path| !path.is_empty()).ok_or("The project of this task was removed.")?;
    let _lock = state.turns.acquire(&id)?;
    crate::provider_hub::config::set_conversation_override(&db, &id, Some(crate::provider_hub::types::ConversationProviderOverride {
        instance_id: model.instance_id.clone(),
        model: model.model_id.clone(),
        reasoning_effort: t.effort.clone(),
        approval_mode: Some(t.access.clone().filter(|_| model.instance_id != "lmcode").unwrap_or_else(|| "default".into())),
    }))?;
    if model.instance_id == "lmcode" {
        db.save_conversation_model(&id, &crate::providers::ModelSelection { provider_id: model.provider_id.clone(), model_id: model.model_id.clone().unwrap_or_default() })?;
        let mut sources = vec!["__workspace".to_string()];
        if t.commands {
            sources.push("__execution".into());
        }
        let access_mode = t.access.as_ref().and_then(|mode| serde_json::from_value(json!(mode)).ok()).unwrap_or_default();
        db.save_conversation_tools(&id, &crate::store::ConversationTools { sources, access_mode, ..Default::default() })?;
    }
    drop(db);
    change(state, |book, _| {
        let run = book.runs.iter_mut().find(|r| r.id == key && r.status == "running").ok_or("Cancelled.")?;
        run.workspace_path = Some(path.clone());
        run.conversation_id = Some(id.clone());
        if t.destination == "reuse-thread" {
            let kept = book.jobs.get_mut(&t.id).ok_or("The task was deleted.")?;
            kept.thread = Some(id.clone());
            kept.path = Some(path.clone());
        }
        Ok(())
    })?;
    Ok(id)
}
/// A thread the user archived or deleted is over. The task goes on in a new one.
fn usable(state: &AppState, id: &str) -> R<bool> {
    let db = state.database()?;
    Ok(db.conversation_exists(id)? && !ws::index(&db)?.tasks.get(id).is_some_and(|meta| meta.trashed_at.is_some() || meta.archived))
}

/// A notification: its title and text, the thread it opens, and whether it is urgent.
type Told = (String, String, Option<String>, bool);
/// Writes down how it ended and tells the user, if they asked for it.
fn finish(state: &AppState, key: &str, result: R<End>) -> R<Option<Told>> {
    let mut told = None;
    change(state, |book, db| {
        let Some(run) = book.runs.iter_mut().find(|r| r.id == key) else { return Ok(()) };
        let Some(job) = book.jobs.get(&run.task_id) else { return Ok(()) };
        let task = &job.task;
        let thread = run.conversation_id.clone();
        if run.status == "stopping" {
            run.end("cancelled", None);
            return Ok(());
        }
        match result {
            Ok(End::Nothing) => run.end("skipped", Some("The check found nothing to do.".into())),
            Ok(End::Done) if run.step < task.steps.len() => {
                run.status = "waiting".into();
                run.error = None;
                if task.notify != Tell::Never {
                    told = Some((format!("{} needs you", task.name), format!("The next step is ready: {}", summarize_reply_for_notification(&task.steps[run.step], 160)), thread, true));
                }
            }
            Ok(End::Done) => {
                run.end("completed", None);
                let answer: Option<String> = thread.as_deref().and_then(|id| db.connection.query_row(
                    "SELECT content FROM messages WHERE conversation_id=?1 AND role='assistant' ORDER BY created_at DESC, rowid DESC LIMIT 1", [id], |row| row.get(0)).ok());
                if task.settle {
                    if let Some(id) = &thread {
                        ws::settle_thread(db, id)?;
                    }
                }
                if task.notify == Tell::Always {
                    told = Some((format!("{} is done", task.name), summarize_reply_for_notification(&answer.unwrap_or_default(), 200), thread, false));
                }
            }
            Err(error) => {
                let error: String = error.chars().take(300).collect();
                run.end("failed", Some(error.clone()));
                if task.notify != Tell::Never {
                    told = Some((format!("{} failed", task.name), error, thread, true));
                }
            }
        }
        Ok(())
    })?;
    Ok(told)
}

fn tick(app: &AppHandle) -> R<(bool, u64)> {
    let state = app.state::<AppState>();
    let db = state.database()?;
    let mut b = db.setting::<Book>(KEY)?;
    let changed = b.due(now())?;
    let listens = b.listens();
    let work = b.start_ready()?;
    if changed || !work.is_empty() {
        db.save_setting(KEY, &b)?;
    }
    drop(db);
    if changed || !work.is_empty() {
        signal();
    }
    for (run, job) in work {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let state = app.state::<AppState>();
            let result = execute(&state, &run, job).await;
            match finish(&state, &run.id, result) {
                Ok(Some((title, body, thread, urgent))) => send_notification(&app, title, body, thread, if urgent { NotifyUrgency::Urgent } else { NotifyUrgency::Normal }),
                Ok(None) => {}
                Err(e) => eprintln!("Scheduler completion: {e}"),
            }
            signal();
        });
    }
    let gathered = b.runs.iter().filter(|run| run.status == "queued").filter_map(|run| run.gather.as_ref().map(|(_, until)| *until));
    let delay = b.jobs.values().filter(|j| j.enabled).filter_map(|j| j.next).chain(gathered).filter(|n| *n > now()).min()
        .map(|n| (n - now()).clamp(100, 30000) as u64)
        .unwrap_or(30000);
    Ok((listens, delay))
}

/* Calls from outside ----------------------------------------------------- */

/// Puts one call in line. Several can wait, unless the task skips what it cannot do now.
fn call(book: &mut Book, id: &str, request: &Request) -> R<Called> {
    let job = book.jobs.get(id).ok_or("This task no longer exists.")?;
    let prompt = request.render(&job.task.prompt);
    let time = now();
    let gather = request.gathered(&job.task.webhook).map(|(key, seconds)| (key, time + i64::from(seconds) * 1000));
    if let Some((key, _)) = &gather {
        let waits = |run: &&mut Run| run.task_id == id && run.status == "queued" && run.gather.as_ref().is_some_and(|(shared, until)| shared == key && *until > time);
        if let Some(run) = book.runs.iter_mut().find(waits) {
            run.prompt = Some(prompt);
            return Ok(Called::Joined(run.id.clone()));
        }
    }
    let pending = book.runs.iter().filter(|run| run.task_id == id && run.active()).count();
    if pending > 0 && job.task.busy == Busy::Skip {
        return Err("The run before it was still working.".into());
    }
    if pending >= WAITING {
        return Err("Too many calls are waiting.".into());
    }
    Ok(Called::Started(book.put(Run { id: Uuid::new_v4().to_string(), task_id: id.into(), at: time, status: "queued".into(), trigger: "webhook".into(), prompt: Some(prompt), gather, ..Default::default() })))
}
/// The run a call leads to.
#[derive(Debug, PartialEq)]
enum Called {
    Started(String),
    /// One was already waiting for calls like this. It works with the newest.
    Joined(String),
}
impl Called {
    fn id(&self) -> &str {
        match self {
            Self::Started(id) | Self::Joined(id) => id,
        }
    }
}

/// Whether this task was called too often in the last minute.
fn too_fast(task: &str) -> bool {
    static CALLS: std::sync::Mutex<BTreeMap<String, VecDeque<std::time::Instant>>> = std::sync::Mutex::new(BTreeMap::new());
    let mut calls = CALLS.lock().unwrap_or_else(|e| e.into_inner());
    let calls = calls.entry(task.into()).or_default();
    while calls.front().is_some_and(|at| at.elapsed() > Duration::from_secs(60)) {
        calls.pop_front();
    }
    if calls.len() >= RATE {
        return true;
    }
    calls.push_back(std::time::Instant::now());
    false
}

async fn accept(state: &AppState, request: Request) -> (u16, String) {
    match judge(state, request).await {
        Ok(answer) => answer,
        Err(error) => {
            eprintln!("Webhook: {error}");
            (500, "LM Code could not take this request".into())
        }
    }
}
async fn judge(state: &AppState, request: Request) -> R<(u16, String)> {
    let found = state.database()?.setting::<Book>(KEY)?.jobs.into_iter()
        .find(|(_, job)| job.enabled && matches!(job.task.schedule, Schedule::Webhook) && job.secret.as_deref() == Some(request.secret.as_str()));
    let Some((id, job)) = found else { return Ok((404, "Not found".into())) };
    if too_fast(&id) {
        return Ok((429, "Too many requests".into()));
    }
    let mut delivery = Delivery::new(&id, &request);
    let (code, outcome, reason) = 'judged: {
        if let Err(error) = crate::enterprise::guard::feature(lmcode_enterprise_core::policy::ToolCategory::ScheduledTask) {
            break 'judged (403, "refused", Some(error));
        }
        let rules = &job.task.webhook;
        if let Some(signature) = &rules.signature {
            let secret = if job.signed { state.vault.load_blocking(&vault_id(&id)).await? } else { None };
            // A task that asks for signatures and has no secret takes nothing.
            let Some(secret) = secret else { break 'judged (401, "refused", Some("Save the signing secret for this task first.".into())) };
            if let Err(error) = request.signed_by(signature, &secret) {
                break 'judged (401, "refused", Some(error));
            }
        }
        if let Some(reason) = request.refused_by(&rules.filters) {
            break 'judged (200, "filtered", Some(reason));
        }
        let key = request.key(&rules.dedupe);
        let answer = change(state, |book, db| {
            let mut log = db.setting::<Log>(LOG)?;
            if key.as_ref().is_some_and(|key| log.repeats(&id, key)) {
                return Ok((200, "duplicate", Some("This event came before.".into())));
            }
            Ok(match call(book, &id, &request) {
                Ok(called) => {
                    let (run, outcome, reason) = match called {
                        Called::Started(run) => (run, "started", None),
                        Called::Joined(run) => (run, "gathered", Some("Joined the run that waits for more.".to_string())),
                    };
                    delivery.run_id = Some(run);
                    db.save_setting(LOG, &log)?;
                    (202, outcome, reason)
                }
                // It may come again, so it is not remembered.
                Err(reason) => (if reason.starts_with("Too many") { 429 } else { 200 }, "busy", Some(reason)),
            })
        })?;
        break 'judged answer;
    };
    delivery.outcome = outcome.into();
    delivery.reason = reason.clone();
    note(&*state.database()?, |log| log.add(delivery))?;
    signal();
    Ok((code, reason.unwrap_or_else(|| "Started".into())))
}

async fn receive(state: &AppState, mut socket: TcpStream) {
    let (code, text) = match timeout(Duration::from_secs(10), webhook::read(&mut socket)).await {
        Ok(Ok(request)) => accept(state, request).await,
        Ok(Err(bad)) => (bad.0, bad.1.to_string()),
        Err(_) => return,
    };
    let _ = timeout(Duration::from_secs(5), webhook::answer(&mut socket, code, &text)).await;
}

pub fn start(app: AppHandle) -> R<()> {
    change(&app.state::<AppState>(), |b, _| {
        b.recover();
        Ok(())
    })?;
    tauri::async_runtime::spawn(async move {
        let mut listener: Option<TcpListener> = None;
        let open = std::sync::Arc::new(tokio::sync::Semaphore::new(16));
        loop {
            let (listens, delay) = tick(&app).unwrap_or_else(|error| {
                let _ = app.emit("scheduler-error", error);
                (listener.is_some(), 30000)
            });
            if listens && listener.is_none() {
                match TcpListener::bind(ADDR).await {
                    Ok(l) => listener = Some(l),
                    Err(e) => {
                        let _ = app.emit("scheduler-error", format!("Cannot listen on {ADDR}: {e}"));
                    }
                }
            } else if !listens {
                listener = None;
            }
            if LISTENING.swap(listener.is_some(), Ordering::AcqRel) != listener.is_some() {
                signal();
            }
            tokio::select! {
                () = WAKE.notified() => {},
                () = tokio::time::sleep(Duration::from_millis(delay)) => {},
                Ok((socket, _)) = async { listener.as_ref().unwrap().accept().await }, if listener.is_some() => {
                    // One slow caller must not hold up the clock.
                    if let Ok(place) = open.clone().try_acquire_owned() {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            receive(&app.state::<AppState>(), socket).await;
                            drop(place);
                        });
                    }
                }
            }
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests;
