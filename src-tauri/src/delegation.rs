//! Tasks a thread gives to another connected agent or API model.
//!
//! Each task is a thread of its own, run like any other: the same drivers,
//! approvals, transcript and Stop. It starts without the parent's context, works
//! in the parent's folder and never gets more access than the parent has. What
//! it answers goes back to the parent, once.
//!
//! Children that run on the parent's own API model stay in `subagents.rs`.

use crate::{
    enterprise::agent::{driver_name, mode_within, width},
    permissions::AccessMode,
    provider_hub::{
        config::{load_config, set_conversation_override},
        types::{ConversationProviderOverride, ProviderDriverKind},
    },
    providers::ModelSelection,
    subagents::{ChildPolicy, ChildRequest, INTERRUPTED},
    AppState,
};
use lmcode_enterprise_core::policy::ApprovalCeiling;
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock, Mutex, PoisonError,
    },
    time::Duration,
};
use tauri::Manager;
use tokio::sync::watch;

const NATIVE: &str = "lmcode";
const MAX_TASK: usize = 64 * 1024;
const MAX_ANSWER: usize = 40_000;
/// Finished tasks that can still be asked about without the database.
const REMEMBERED: usize = 200;

/// The running app, for work that outlives the call that started it.
#[derive(Clone)]
pub enum Host {
    App(tauri::AppHandle),
    #[cfg(test)]
    Fixed(&'static AppState),
}

#[cfg(test)]
tokio::task_local! { pub(crate) static TEST_HOST: &'static AppState; }

impl Host {
    pub fn current() -> Option<Self> {
        #[cfg(test)]
        if let Ok(state) = TEST_HOST.try_with(|state| *state) {
            return Some(Self::Fixed(state));
        }
        let app = crate::sessions::ACTIVITY_TARGET.get()?;
        app.try_state::<AppState>()?;
        Some(Self::App(app.clone()))
    }
    pub fn state(&self) -> &AppState {
        match self {
            Self::App(app) => app.state::<AppState>().inner(),
            #[cfg(test)]
            Self::Fixed(state) => state,
        }
    }
}

/// The turn that gives a task away.
#[derive(Clone, Debug)]
pub struct Parent {
    pub conversation: String,
    pub run: String,
    pub cwd: PathBuf,
    /// What the turn may do without asking. A task never gets more.
    pub access: ApprovalCeiling,
    /// The account it runs on, for a task that names no other.
    pub agent: String,
}

pub struct Order {
    pub task: String,
    pub title: Option<String>,
    pub agent: Option<String>,
    pub model: Option<String>,
    pub read_only: bool,
    /// Report through the parent's transcript instead of to a waiting caller.
    pub background: bool,
}

pub fn access(mode: AccessMode) -> ApprovalCeiling {
    match mode {
        AccessMode::FullAccess => ApprovalCeiling::FullAuto,
        _ => ApprovalCeiling::Ask,
    }
}

/// How many tasks deep a thread is. An ordinary thread is at zero.
pub fn depth(store: &crate::store::Store, conversation: &str) -> Result<i64, String> {
    store
        .connection
        .query_row(
            "SELECT coalesce(max(depth),0) FROM subagent_runs WHERE child_conversation_id=?1",
            [conversation],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())
}

type Outcome = Result<String, String>;

pub struct Task {
    pub id: String,
    /// The thread it works in, and the one it reports to.
    pub thread: String,
    owner: String,
    parent_run: String,
    title: String,
    worker: Worker,
    outcome: watch::Receiver<Option<Outcome>>,
    /// The parent has the answer, by asking for it or in its transcript.
    delivered: AtomicBool,
    /// Nobody is left to ask for the answer.
    unattended: AtomicBool,
}

static TASKS: LazyLock<Mutex<HashMap<String, Arc<Task>>>> = LazyLock::new(Default::default);

fn tasks() -> std::sync::MutexGuard<'static, HashMap<String, Arc<Task>>> {
    TASKS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A task this thread gave away.
pub fn task(id: &str, owner: &str) -> Result<Arc<Task>, String> {
    tasks()
        .get(id)
        .filter(|task| task.owner == owner)
        .cloned()
        .ok_or_else(|| "There is no such task in this thread.".into())
}

impl Task {
    fn finished(&self) -> Option<Outcome> {
        self.outcome.borrow().clone()
    }

    pub fn cancel(&self) {
        crate::subagents::global_registry().interrupt(&self.id);
    }

    /// Wait until it is done.
    pub async fn outcome(&self) -> Outcome {
        let mut outcome = self.outcome.clone();
        let result = match outcome.wait_for(Option::is_some).await {
            Ok(result) => result.clone().unwrap_or_else(|| Err(INTERRUPTED.into())),
            Err(_) => Err("The task ended without a result.".into()),
        };
        self.delivered.store(true, Ordering::Release);
        result
    }

    /// What the parent is told, after waiting for a while.
    pub async fn report(&self, patience: Duration) -> Value {
        let mut report = json!({
            "task_id":self.id,"title":self.title,"agent":self.worker.instance,
            "model":self.worker.model_label(),
        });
        let Ok(outcome) = tokio::time::timeout(patience, self.outcome()).await else {
            report["status"] = json!("running");
            report["next"] = json!("Call wait_for_task with this task_id to get the answer.");
            return report;
        };
        match outcome {
            Ok(answer) => {
                report["status"] = json!("completed");
                report["answer"] = json!(answer);
            }
            Err(error) => {
                report["status"] = json!(if error == INTERRUPTED {
                    "cancelled"
                } else {
                    "failed"
                });
                report["error"] = json!(error);
            }
        }
        report
    }

    /// Put the answer into the parent's transcript, unless somebody has it.
    fn notify(&self, store: &crate::store::Store) {
        let Some(outcome) = self.finished() else {
            return;
        };
        if self.delivered.swap(true, Ordering::AcqRel) {
            return;
        }
        if let Err(error) = crate::subagents::settle_notice(store, &self.owner, &self.id, &outcome)
        {
            eprintln!("Could not report a delegated task: {error}");
        }
    }
}

/// The turn that started tasks is over. What still runs reports to the thread.
pub fn parent_ended(state: &AppState, run: &str, cancelled: bool) {
    let mine: Vec<_> = tasks()
        .values()
        .filter(|task| task.parent_run == run)
        .cloned()
        .collect();
    for task in mine {
        if cancelled {
            // Stop means the whole team. Its result is not news.
            task.delivered.store(true, Ordering::Release);
            task.cancel();
            continue;
        }
        task.unattended.store(true, Ordering::Release);
        if let Ok(store) = state.database() {
            task.notify(&store);
        }
    }
}

/// Who works on a task, and with which access.
#[derive(Clone, Debug, PartialEq)]
struct Worker {
    /// A connected account, or `lmcode` for an API model.
    instance: String,
    name: String,
    provider: Option<String>,
    model: Option<String>,
    mode: Option<String>,
    access: ApprovalCeiling,
}

impl Worker {
    fn model_label(&self) -> String {
        self.model.clone().unwrap_or_else(|| self.name.clone())
    }
}

/// Everything a task can be given to.
pub fn targets(state: &AppState) -> Result<Value, String> {
    let store = state.database()?;
    let config = load_config(&store, Some(&state.vault))?;
    let agents: Vec<Value> = config
        .instances
        .iter()
        .filter(|instance| instance.enabled)
        .map(|instance| {
            let mut models: Vec<&str> = config
                .favorites
                .iter()
                .filter(|favorite| favorite.instance_id == instance.id)
                .map(|favorite| favorite.model_id.as_str())
                .chain(instance.custom_models.iter().map(|model| model.id.as_str()))
                .chain([instance.model.as_str()])
                .filter(|model| {
                    !model.trim().is_empty()
                        && !instance.hidden_models.iter().any(|hidden| hidden == model)
                })
                .collect();
            models.sort_unstable();
            models.dedup();
            json!({
                "agent":instance.id,"name":instance.effective_display_name(),
                "usual_model":Some(instance.model.trim()).filter(|m| !m.is_empty()),
                "known_models":models
            })
        })
        .collect();
    let models: Vec<Value> = store
        .providers()?
        .iter()
        .filter(|provider| !crate::providers::is_subscription_format(&provider.api_format))
        .flat_map(|provider| {
            provider.models.iter().map(move |model| {
                json!({
                    "agent":format!("{}/{}", provider.id, model.id),
                    "name":format!("{} ({})", model.id, provider.name),
                    "context_length":model.context_length
                })
            })
        })
        .collect();
    Ok(json!({"agents":agents,"api_models":models}))
}

fn resolve(
    state: &AppState,
    store: &crate::store::Store,
    parent: &Parent,
    order: &Order,
) -> Result<Worker, String> {
    let wanted = order.agent.as_deref().unwrap_or(&parent.agent).trim();
    let limit = if order.read_only {
        ApprovalCeiling::ReadOnly
    } else {
        parent.access
    };
    let config = load_config(store, Some(&state.vault))?;
    let project = crate::workspace_ui::thread_project(store, &parent.conversation, &parent.cwd.to_string_lossy())?;
    let instance = config.instance(wanted).or_else(|| {
        let mut named = config
            .instances
            .iter()
            .filter(|i| i.enabled && i.effective_display_name().eq_ignore_ascii_case(wanted));
        named.next().filter(|_| named.next().is_none())
    });
    if let Some(instance) = instance {
        let name = instance.effective_display_name().to_owned();
        if !config.is_instance_enabled_for_project(&instance.id, project.as_ref().map(|p| p.id.as_str())) {
            return Err(format!("{name} is not available for this project."));
        }
        let driver = driver_name(instance.driver);
        let mode = if width(driver, &instance.approval_mode) <= limit {
            None
        } else {
            Some(mode_within(driver, limit).ok_or_else(|| {
                format!("{name} cannot be held to the access this thread has. Choose another agent, or ask the user to do this part.")
            })?.to_owned())
        };
        return Ok(Worker {
            instance: instance.id.clone(),
            name,
            provider: None,
            model: order.model.clone(),
            mode,
            access: limit,
        });
    }
    let selection = if wanted == NATIVE {
        // Another run of the parent's own model, or a different one of its provider.
        let (mut selection, _) = store.conversation_model(&parent.conversation)?;
        if let Some(model) = &order.model {
            selection.model_id = model.clone();
        }
        selection
    } else {
        let (provider, model) = match wanted.split_once('/') {
            Some((provider, model)) => (Some(provider), model),
            None => (None, wanted),
        };
        let found: Vec<_> = store
            .providers()?
            .into_iter()
            .filter(|p| provider.is_none_or(|id| p.id == id))
            .filter(|p| p.models.iter().any(|m| m.id == model))
            .collect();
        let [only] = found.as_slice() else {
            return Err(if found.is_empty() {
                format!("There is no agent or model \"{wanted}\". Call list_agents to see them.")
            } else {
                format!("Several providers offer \"{wanted}\". Use the full name from list_agents.")
            });
        };
        ModelSelection {
            provider_id: Some(only.id.clone()),
            model_id: model.to_owned(),
        }
    };
    let provider_id = selection.provider_id.ok_or("Choose an API model for this task.")?;
    let provider = store
        .provider(&provider_id)?
        .filter(|p| !crate::providers::is_subscription_format(&p.api_format))
        .ok_or("This provider cannot be used for tasks.")?;
    if !provider.models.iter().any(|m| m.id == selection.model_id) {
        return Err(format!("{} has no model \"{}\".", provider.name, selection.model_id));
    }
    Ok(Worker {
        instance: NATIVE.into(),
        name: provider.name,
        provider: Some(provider_id),
        model: Some(selection.model_id),
        mode: None,
        access: limit,
    })
}

/// The thread a task works in: beside its parent, in the same folder.
fn open_thread(
    store: &crate::store::Store,
    parent: &Parent,
    worker: &Worker,
    title: &str,
) -> Result<String, String> {
    let id = store.create_conversation()?.id;
    let made = (|| {
        store.rename_conversation(&id, title)?;
        crate::workspace_ui::bind_delegated_thread(store, &parent.conversation, &id, &parent.cwd)?;
        set_conversation_override(
            store,
            &id,
            Some(ConversationProviderOverride {
                instance_id: worker.instance.clone(),
                model: worker.model.clone().filter(|_| worker.provider.is_none()),
                reasoning_effort: None,
                approval_mode: worker.mode.clone(),
            }),
        )?;
        if let Some(provider) = &worker.provider {
            store.save_conversation_model(
                &id,
                &ModelSelection {
                    provider_id: Some(provider.clone()),
                    model_id: worker.model.clone().unwrap_or_default(),
                },
            )?;
            // An API parent's connectors serve its task too. Files always do.
            let mut tools = store.conversation_tools(&parent.conversation)?;
            if tools.sources.is_empty() {
                tools.sources = vec!["__workspace".into()];
            }
            tools.access_mode = match worker.access {
                ApprovalCeiling::FullAuto => AccessMode::FullAccess,
                _ => AccessMode::Ask,
            };
            store.save_conversation_tools(&id, &tools)?;
        }
        Ok(())
    })();
    if let Err(error) = made {
        let _ = store.delete_conversation(&id);
        return Err(error);
    }
    Ok(id)
}

fn title_of(order: &Order) -> String {
    let text = order.title.as_deref().unwrap_or(&order.task);
    let line = text.lines().find(|line| !line.trim().is_empty()).unwrap_or("Task");
    line.trim().chars().take(70).collect()
}

/// Give a task away. It runs on its own from here.
pub fn start(host: &Host, parent: &Parent, order: Order) -> Result<Arc<Task>, String> {
    if order.task.trim().is_empty() || order.task.len() > MAX_TASK {
        return Err("Describe the task in 1 to 64,000 bytes.".into());
    }
    let state = host.state();
    let title = title_of(&order);
    let (worker, thread) = {
        let store = state.database()?;
        check(&store, parent)?;
        let worker = resolve(state, &store, parent, &order)?;
        let thread = open_thread(&store, parent, &worker, &title)?;
        (worker, thread)
    };
    let message = format!(
        "{}\n\n(Another agent gave you this task. Do it yourself. Your last message goes back to that agent, so it should contain the result.)",
        order.task.trim()
    );
    launch(host, parent, worker, thread.clone(), title, message, order.background).inspect_err(|_| {
        if let Ok(store) = state.database() {
            let _ = store.delete_conversation(&thread);
        }
    })
}

/// Ask a finished task for more. It still knows what it did.
pub fn follow_up(
    host: &Host,
    parent: &Parent,
    earlier: &Task,
    message: String,
) -> Result<Arc<Task>, String> {
    if message.len() > MAX_TASK {
        return Err("Write a message of up to 64,000 bytes.".into());
    }
    let state = host.state();
    if earlier.finished().is_none() || state.session_runs.is_active(&earlier.thread)? {
        return Err("This task is still working. Wait for it, or cancel it first.".into());
    }
    {
        let store = state.database()?;
        check(&store, parent)?;
        // The thread may have less access now than when it gave the task away.
        if parent.access < earlier.worker.access {
            return Err("This task has more access than the thread has now. Start a new one.".into());
        }
    }
    launch(
        host,
        parent,
        earlier.worker.clone(),
        earlier.thread.clone(),
        earlier.title.clone(),
        message,
        false,
    )
}

fn check(store: &crate::store::Store, parent: &Parent) -> Result<(), String> {
    // The classification of this thread would not follow the task to another provider.
    if crate::enterprise::current().is_some() {
        return Err("Your organization's policy does not allow tasks for other agents.".into());
    }
    if let Some(reason) = crate::capabilities::ToolPolicy::resolve(store).denial_for_alias("subagent") {
        return Err(reason);
    }
    let limit = crate::subagents::max_depth(store);
    if depth(store, &parent.conversation)? >= limit {
        return Err(format!(
            "Tasks can be passed on at most {limit} times. Do this one yourself."
        ));
    }
    Ok(())
}

fn launch(
    host: &Host,
    parent: &Parent,
    worker: Worker,
    thread: String,
    title: String,
    message: String,
    background: bool,
) -> Result<Arc<Task>, String> {
    let state = host.state();
    let request = ChildRequest {
        label: title.clone(),
        prompt: message.clone(),
        depth: depth(&*state.database()?, &parent.conversation)?,
        max_rounds: 1,
        tool_filter: None,
        persona: None,
        output_schema: None,
        policy: ChildPolicy::ReadsOnly,
        parent_run_id: parent.run.clone(),
        conversation_id: parent.conversation.clone(),
    };
    let mut lease = crate::subagents::delegated_lease(
        &state.db_path,
        &format!("{} · {}", worker.name, worker.model_label()),
        &request,
        &thread,
    )?;
    let (settle, outcome) = watch::channel(None);
    let task = Arc::new(Task {
        id: lease.id.clone(),
        thread,
        owner: parent.conversation.clone(),
        parent_run: parent.run.clone(),
        title,
        worker,
        outcome,
        delivered: AtomicBool::new(false),
        unattended: AtomicBool::new(background),
    });
    {
        let mut tasks = tasks();
        if tasks.len() >= REMEMBERED {
            tasks.retain(|_, task| task.finished().is_none());
        }
        tasks.insert(task.id.clone(), task.clone());
    }
    let (host, running) = (host.clone(), task.clone());
    tauri::async_runtime::spawn(async move {
        let task = running;
        let mut cancel = lease.cancellation(None);
        let work = work(&host, &task, message);
        tokio::pin!(work);
        let mut outcome = tokio::select! {
            outcome = &mut work => outcome,
            _ = cancel.cancelled() => {
                let state = host.state();
                if let Ok(Some(signals)) = state.session_runs.target(Some(&task.thread)) {
                    let _ = signals.request_cancel();
                }
                // The turn saves what it has. One that does not end is dropped.
                let _ = tokio::time::timeout(Duration::from_secs(20), &mut work).await;
                Err(INTERRUPTED.to_owned())
            }
        };
        if let Err(error) = lease.finish(&outcome) {
            eprintln!("Could not record a delegated task: {error}");
            if outcome.is_ok() {
                outcome = Err(format!("The task ended, but its result could not be saved: {error}"));
            }
        }
        settle.send_replace(Some(outcome));
        if task.unattended.load(Ordering::Acquire) {
            if let Ok(store) = host.state().database() {
                task.notify(&store);
            }
        }
        crate::sessions::notify_activity(&task.owner, 0);
    });
    Ok(task)
}

/// Questions of a task are shown where the user is: in the thread at the top.
struct Asking {
    root: String,
    label: String,
    open: Mutex<Vec<String>>,
}

impl Asking {
    fn observe(&self, event: &str) {
        if !event.contains("\"approval\"") {
            return;
        }
        let Ok(event) = serde_json::from_str::<Value>(event) else {
            return;
        };
        let mut request = event["approval"].clone();
        let Some(id) = request["id"].as_str().map(str::to_owned) else {
            return;
        };
        let registry = crate::subagents::global_registry();
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        if request["closed"] == true {
            registry.withdraw_ask(&id);
            open.retain(|entry| *entry != id);
        } else {
            request["subagentLabel"] = json!(self.label);
            registry.show_ask(&id, &self.root, request);
            open.push(id);
        }
    }
}

impl Drop for Asking {
    fn drop(&mut self) {
        let open = self.open.get_mut().unwrap_or_else(PoisonError::into_inner);
        for id in open.drain(..) {
            crate::subagents::global_registry().withdraw_ask(&id);
        }
    }
}

async fn work(host: &Host, task: &Task, message: String) -> Outcome {
    let state = host.state();
    let root = crate::workspace_ui::root_thread(&*state.database()?, &task.owner)?;
    let asking = Arc::new(Asking {
        root,
        label: task.title.clone(),
        open: Mutex::default(),
    });
    let plan = task.worker.provider.is_none() && task.worker.access == ApprovalCeiling::ReadOnly;
    let mut attempts = 0;
    loop {
        let asking = asking.clone();
        let channel = tauri::ipc::Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(event) = body {
                asking.observe(&event);
            }
            Ok(())
        });
        // The parent holds a response slot while it waits, so tasks have their own.
        let turn = crate::session_runs::beside_parent(Box::pin(crate::chat::send_registered_turn(
            state,
            Some(task.worker.instance.clone()),
            task.thread.clone(),
            message.clone(),
            None,
            None,
            Some(plan),
            None,
            channel,
            None,
            None,
            None,
        )));
        match turn.await {
            // Saving a setting holds the app for a moment.
            Err(error) if attempts < 6 && error.contains("Another operation is in progress") => {
                attempts += 1;
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
            Err(error) => return Err(error),
            Ok(()) => return last_answer(state, &task.thread),
        }
    }
}

fn last_answer(state: &AppState, thread: &str) -> Outcome {
    let answer: Option<String> = state
        .database()?
        .connection
        .query_row(
            "SELECT content FROM messages WHERE conversation_id=?1 AND role='assistant'
             ORDER BY created_at DESC, rowid DESC LIMIT 1",
            [thread],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let answer = answer.unwrap_or_default();
    if answer.len() <= MAX_ANSWER {
        return Ok(answer);
    }
    // A result ends with its conclusion.
    let mut start = answer.len() - MAX_ANSWER;
    while !answer.is_char_boundary(start) {
        start += 1;
    }
    Ok(format!(
        "[The beginning was left out. The task's own thread has all of it.]\n{}",
        &answer[start..]
    ))
}

/// The access of an agent turn, for the tasks it gives away.
pub fn agent_access(driver: ProviderDriverKind, mode: &str) -> ApprovalCeiling {
    width(driver_name(driver), mode)
}

pub fn parent_for_agent(
    conversation: &str,
    run: &str,
    cwd: &Path,
    instance: &crate::provider_hub::types::ProviderInstanceConfig,
) -> Parent {
    Parent {
        conversation: conversation.into(),
        run: run.into(),
        cwd: cwd.into(),
        access: agent_access(instance.driver, &instance.approval_mode),
        agent: instance.id.clone(),
    }
}

#[cfg(all(test, unix))]
mod tests;
