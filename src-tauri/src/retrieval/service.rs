use super::{
    assets,
    embed::{Cpu, Encoder},
    err, index, notes,
    scope::{identity, Options, Scope},
    Result,
};
use crate::{permission_rules::RuleSet, store::Store, AppState};
use notify::{RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::Manager as _;

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(super) struct Grant {
    options: Options,
    identity: String,
    project: String,
    id: String,
    paused: bool,
}
/// What one index covers. Code and each notes folder are separate grants.
#[derive(Clone, PartialEq, Eq)]
pub(super) enum Source {
    Code(Grant),
    Notes(notes::Folder),
}
impl Source {
    fn id(&self) -> &str {
        match self {
            Self::Code(g) => &g.id,
            Self::Notes(f) => &f.id,
        }
    }
    fn identity(&self) -> &str {
        match self {
            Self::Code(g) => &g.identity,
            Self::Notes(f) => &f.identity,
        }
    }
    fn paused(&self) -> bool {
        match self {
            Self::Code(g) => g.paused,
            Self::Notes(f) => f.paused,
        }
    }
    fn key(&self, root: &str) -> String {
        match self {
            Self::Code(_) => root.into(),
            Self::Notes(f) => format!("notes:{}", f.id),
        }
    }
    fn folder<'a>(&'a self, root: &'a str) -> &'a str {
        match self {
            Self::Code(_) => root,
            Self::Notes(f) => &f.path,
        }
    }
    fn scope(&self, root: &str, rules: RuleSet) -> Result<Scope> {
        match self {
            Self::Code(g) => Scope::open(root, g.options.clone(), rules),
            Self::Notes(f) => Scope::notes(&f.path, &f.exclude, rules),
        }
    }
    fn live(&self, store: &Store, root: &str) -> Result<bool> {
        Ok(match self {
            Self::Code(g) => store.setting::<Grants>(KEY)?.get(root) == Some(g),
            Self::Notes(f) => notes::folders(store, root)?.contains(f),
        })
    }
}
const KEY: &str = "local_code_search_v1";
type Grants = std::collections::BTreeMap<String, Grant>;
fn cache(data: &Path, id: &str) -> PathBuf {
    data.join("retrieval").join(format!(
        "{}.sqlite",
        index::digest(format!("{}-mean768-v1-{id}", assets::REV))
    ))
}
pub fn forget_project(store: &Store, root: &str) -> Result<()> {
    super::sharing::forget(store, root)?;
    for folder in notes::folders(store, root)? {
        forget_folder(store, root, &folder.id)?;
    }
    forget_index(store, root)
}
pub(super) fn forget_folder(store: &Store, root: &str, id: &str) -> Result<()> {
    notes::disconnect(store, root, id)?;
    delete_cache(&cache(store.data_dir(), id))
}
pub(super) fn forget_cache(data: &Path, id: &str) -> Result<()> {
    delete_cache(&cache(data, id))
}
/// Whether this project has a code index grant, whatever its current state.
pub fn indexed(store: &Store, root: &str) -> Result<bool> {
    Ok(store.setting::<Grants>(KEY)?.contains_key(root))
}
fn forget_index(store: &Store, root: &str) -> Result<()> {
    let mut grants: Grants = store.setting(KEY)?;
    if let Some(g) = grants.remove(root) {
        store.save_setting(KEY, &grants)?;
        delete_cache(&cache(store.data_dir(), &g.id))?;
    }
    Ok(())
}
pub(super) fn delete_cache(path: &Path) -> Result<()> {
    for suffix in ["", "-journal", "-wal", "-shm"] {
        let mut name = path.as_os_str().to_os_string();
        name.push(suffix);
        match std::fs::remove_file(name) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(err(e)),
            _ => {}
        }
    }
    Ok(())
}
pub(super) fn private_dir(data: &Path) -> Result<PathBuf> {
    let path = data.join("retrieval");
    if !path.exists() {
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        if let Err(e) = builder.create(&path) {
            if e.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(err(e));
            }
        }
    }
    if !path.symlink_metadata().map_err(err)?.is_dir() {
        return Err("Invalid local index directory.".into());
    }
    Ok(path)
}
fn model(state: &AppState) -> PathBuf {
    state.data_dir.join("retrieval").join(assets::REV)
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    stats: index::Stats,
    stage: String,
    notice: String,
    watching: bool,
}

struct Job {
    root: String,
    source: Source,
    progress: Mutex<Progress>,
    stop: AtomicBool,
    dirty: AtomicBool,
    changed: Mutex<Vec<String>>,
}
#[derive(Default)]
pub struct Service {
    jobs: Mutex<std::collections::HashMap<String, Arc<Job>>>,
    runtime: Arc<Mutex<Option<(Cpu, Instant)>>>,
    search_lock: Mutex<()>,
    installing: AtomicBool,
    cancelled: AtomicBool,
    bytes: AtomicU64,
    query_id: AtomicU64,
    running_query: AtomicBool,
    indexing: Mutex<()>,
    pub(super) recall: super::recall::Cache,
    pub(super) catalog: Arc<super::recall::Catalog>,
    /// Lets background memory work see whether a turn is running.
    app: std::sync::OnceLock<tauri::AppHandle>,
}
impl Service {
    pub fn attach(&self, app: tauri::AppHandle) {
        let _ = self.app.set(app);
    }
    pub(super) fn app(&self) -> Option<tauri::AppHandle> {
        self.app.get().cloned()
    }
    pub(super) fn stop(&self, key: &str) {
        if let Some(job) = self.jobs.lock().unwrap().remove(key) {
            job.stop.store(true, Ordering::Release);
        }
    }
}

/// The one CPU session, without a borrow of the app state, so a bounded wait
/// can give up on a slow load and leave it warm for the next request.
#[derive(Clone)]
pub(super) struct Worker {
    runtime: Arc<Mutex<Option<(Cpu, Instant)>>>,
    model: PathBuf,
}
pub(super) fn worker(state: &AppState) -> Option<Worker> {
    let model = model(state);
    (cfg!(feature = "cpu-embeddings") && assets::present(&model)).then(|| Worker {
        runtime: state.retrieval.runtime.clone(),
        model,
    })
}
struct SharedCpu<'a>(&'a AppState);
impl SharedCpu<'_> {
    fn run<T>(&self, f: impl FnOnce(&mut Cpu) -> Result<T>) -> Result<T> {
        Worker {
            runtime: self.0.retrieval.runtime.clone(),
            model: model(self.0),
        }
        .run(f)
    }
}
impl Worker {
    pub(super) fn installed(&self) -> bool {
        assets::present(&self.model)
    }
    pub(super) fn run<T>(&self, f: impl FnOnce(&mut Cpu) -> Result<T>) -> Result<T> {
        let mut runtime = self.runtime.lock().map_err(|_| "CPU worker unavailable.")?;
        if runtime.is_none() {
            let cpu = Cpu::open(&self.model, 2)?;
            // A paused or removed project has no watcher to evict the idle session.
            let weak = Arc::downgrade(&self.runtime);
            std::thread::Builder::new()
                .name("embedding-idle".into())
                .spawn(move || loop {
                    std::thread::sleep(Duration::from_secs(30));
                    let Some(slot) = weak.upgrade() else { break };
                    let Ok(mut r) = slot.lock() else { break };
                    match r.as_ref() {
                        None => break,
                        Some((_, last)) if last.elapsed() >= Duration::from_secs(300) => {
                            *r = None;
                            break;
                        }
                        _ => {}
                    };
                })
                .map_err(err)?;
            *runtime = Some((cpu, Instant::now()));
        }
        let (cpu, t) = runtime.as_mut().unwrap();
        *t = Instant::now();
        f(cpu)
    }
}
impl Encoder for SharedCpu<'_> {
    fn offsets(&self, s: &str) -> Result<Vec<(usize, usize)>> {
        self.run(|c| c.offsets(s))
    }
    fn encode(&mut self, texts: &[&str]) -> Result<Vec<Vec<f32>>> {
        self.run(|c| c.encode(texts))
    }
}

/// The rules that let the app read `folder` for this project without asking.
pub(crate) fn permit(state: &AppState, root: &str, folder: &str) -> Result<RuleSet> {
    if crate::workspace_ui::bound_root(state, root)? != root {
        return Err("Workspace changed.".into());
    }
    let store = state.database()?;
    if let Some(reason) = crate::capabilities::ToolPolicy::resolve(&store).denial("workspace_files")
    {
        return Err(reason);
    }
    if let Some(snapshot) = crate::enterprise::current() {
        if !snapshot
            .rules(Some(folder))
            .policy
            .category(lmcode_enterprise_core::policy::ToolCategory::FileRead)
            .allowed()
        {
            return Err("Search blocked by organization policy.".into());
        }
    }
    crate::permission_rules::load_checked(&store)
}
fn current(state: &AppState, root: &str) -> Result<(Option<Grant>, RuleSet)> {
    let rules = permit(state, root, root)?;
    let store = state.database()?;
    let grant = store.setting::<Grants>(KEY)?.remove(root);
    if let Some(ref g) = grant {
        let project = crate::workspace_ui::project_at_path(&store, root)?
            .map(|p| p.id)
            .unwrap_or_default();
        if g.project != project {
            return Err("Project changed. Rebuild the index.".into());
        }
    }
    Ok((grant, rules))
}
fn authorize(state: &AppState, root: &str, source: &Source, rules: &RuleSet) -> Result<()> {
    let folder = source.folder(root);
    let policy = match source {
        Source::Code(_) => current(state, root)?.1,
        Source::Notes(_) => permit(state, root, folder)?,
    };
    if !source.live(&*state.database()?, root)?
        || rules != &policy
        || identity(folder)? != source.identity()
    {
        return Err("Search settings or workspace changed. Refresh the index.".into());
    }
    Ok(())
}
fn scan(state: &AppState, job: &Job) -> Result<index::Stats> {
    let _lock = state.retrieval.indexing.lock().map_err(err)?;
    let rules = permit(state, &job.root, job.source.folder(&job.root))?;
    authorize(state, &job.root, &job.source, &rules)?;
    let managed = crate::enterprise::current();
    let mut scope = job.source.scope(&job.root, rules.clone())?;
    private_dir(&state.data_dir)?;
    let mut db = index::open(&cache(&state.data_dir, job.source.id()))?;
    let mut checked = Instant::now();
    let mut progress = Instant::now();
    let mut cpu = SharedCpu(state);
    let stats = index::build(&mut db, &mut scope, &mut cpu, |stats| {
        loop {
            if job.stop.load(Ordering::Acquire) {
                return Err("Indexing stopped.".into());
            }
            let busy = state.session_runs.active_count() > 0
                || state.retrieval.running_query.load(Ordering::Relaxed);
            if checked.elapsed() > Duration::from_millis(300) {
                authorize(state, &job.root, &job.source, &rules)?;
                if managed.as_ref().map(Arc::as_ptr)
                    != crate::enterprise::current().as_ref().map(Arc::as_ptr)
                {
                    return Err("Organization policy changed. Refresh the index.".into());
                }
                checked = Instant::now();
            }
            if progress.elapsed() > Duration::from_millis(150) {
                let mut p = job.progress.lock().unwrap();
                p.stage = if busy { "waiting" } else { "indexing" }.into();
                p.stats = stats.clone();
                progress = Instant::now();
            }
            if !busy {
                break;
            }
            std::thread::sleep(Duration::from_millis(75));
        }
        Ok(())
    })?;
    authorize(state, &job.root, &job.source, &rules)?;
    Ok(stats)
}
fn watch(app: tauri::AppHandle, job: Arc<Job>) {
    let state = app.state::<AppState>();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let root = PathBuf::from(job.source.folder(&job.root));
    let watched = job.clone();
    let watcher = notify::RecommendedWatcher::new(
        move |e: notify::Result<notify::Event>| {
            if let Ok(event) = e {
                if event.kind.is_access() {
                    return;
                }
                if !event.need_rescan()
                    && !event.paths.is_empty()
                    && event.paths.iter().all(|p| {
                        p.strip_prefix(&root).is_ok_and(|rel| {
                            rel.iter().any(|c| {
                                matches!(
                                    c.to_str(),
                                    Some(
                                        "target"
                                            | "dist"
                                            | "node_modules"
                                            | "vendor"
                                            | "build"
                                            | "coverage"
                                            | ".git"
                                            | ".obsidian"
                                            | ".trash"
                                            | "__pycache__"
                                    )
                                )
                            })
                        })
                    })
                {
                    return;
                }
                if matches!(watched.source, Source::Code(_)) {
                    if let Ok(mut recent) = watched.changed.lock() {
                        for path in event.paths {
                            if let Some(rel) = path.strip_prefix(&root).ok().and_then(Path::to_str)
                            {
                                let path = rel.replace(std::path::MAIN_SEPARATOR, "/");
                                recent.retain(|p| p != &path);
                                recent.insert(0, path);
                                recent.truncate(8);
                            }
                        }
                    }
                }
            }
            let _ = tx.try_send(());
        },
        notify::Config::default().with_follow_symlinks(false),
    )
    .and_then(|mut watcher| {
        watcher.watch(
            Path::new(job.source.folder(&job.root)),
            RecursiveMode::Recursive,
        )?;
        Ok(watcher)
    });
    job.progress.lock().unwrap().watching = watcher.is_ok();
    let mut refresh = true;
    while !job.stop.load(Ordering::Acquire) {
        if job.dirty.swap(false, Ordering::AcqRel) || refresh {
            {
                let mut p = job.progress.lock().unwrap();
                p.stage = "indexing".into();
                p.notice.clear();
            }
            let result = scan(&state, &job);
            let mut p = job.progress.lock().unwrap();
            match result {
                Ok(stats) => {
                    p.stage = if stats.partial { "partial" } else { "ready" }.into();
                    p.stats = stats;
                }
                Err(e) => {
                    p.stage = "error".into();
                    p.notice = e;
                }
            }
        }

        refresh = rx.recv_timeout(Duration::from_secs(1)).is_ok();
        if refresh {
            std::thread::sleep(Duration::from_millis(400));
            let _ = rx.try_recv();
        } else if watcher.is_err() {
            std::thread::sleep(Duration::from_secs(1))
        }
        let live = state
            .database()
            .and_then(|store| job.source.live(&store, &job.root));
        if !matches!(live, Ok(true)) {
            break;
        }
    }
    drop(watcher);
    let key = job.source.key(&job.root);
    if let Ok(mut jobs) = state.retrieval.jobs.lock() {
        if jobs
            .get(&key)
            .is_some_and(|existing| Arc::ptr_eq(existing, &job))
        {
            jobs.remove(&key);
        }
    }
    // A pause keeps the index. A withdrawn or replaced grant deletes it.
    let kept = state.database().and_then(|store| {
        Ok(match &job.source {
            Source::Code(g) => store
                .setting::<Grants>(KEY)?
                .get(&job.root)
                .is_some_and(|entry| entry.id == g.id),
            Source::Notes(f) => notes::folders(&store, &job.root)?
                .iter()
                .any(|entry| entry.id == f.id),
        })
    });
    if matches!(kept, Ok(false)) {
        let _ = delete_cache(&cache(&state.data_dir, job.source.id()));
    }
}

pub(super) fn activate(
    app: &tauri::AppHandle,
    state: &AppState,
    root: &str,
    source: &Source,
) -> Result<()> {
    if !cfg!(feature = "cpu-embeddings") || source.paused() || !assets::present(&model(state)) {
        return Ok(());
    }
    if identity(source.folder(root))? != source.identity() {
        return Err("Folder replaced. Rebuild the index.".into());
    }
    let key = source.key(root);
    let mut jobs = state.retrieval.jobs.lock().map_err(err)?;
    if let Some(previous) = jobs.get(&key) {
        if previous.source == *source {
            return Ok(());
        }
        previous.stop.store(true, Ordering::Release);
    }
    let job = Arc::new(Job {
        root: root.into(),
        source: source.clone(),
        progress: Mutex::new(Progress {
            stage: "indexing".into(),
            ..Default::default()
        }),
        stop: AtomicBool::new(false),
        dirty: AtomicBool::new(false),
        changed: Default::default(),
    });
    let handle = app.clone();
    let run = job.clone();
    std::thread::Builder::new()
        .name("local-code-index".into())
        .spawn(move || watch(handle, run))
        .map_err(err)?;
    jobs.insert(key, job);
    Ok(())
}

/// The state of one source, starting its index if it should be running.
pub(super) fn progress(
    app: &tauri::AppHandle,
    state: &AppState,
    root: &str,
    source: &Source,
) -> Result<serde_json::Value> {
    let mut p = Progress::default();
    if source.paused() {
        p.stage = "paused".into();
    } else if let Err(error) =
        permit(state, root, source.folder(root)).and_then(|_| activate(app, state, root, source))
    {
        p.stage = "error".into();
        p.notice = error;
    } else if let Some(job) = state
        .retrieval
        .jobs
        .lock()
        .map_err(err)?
        .get(&source.key(root))
    {
        p = job.progress.lock().map_err(err)?.clone();
    }
    let bytes = cache(&state.data_dir, source.id())
        .metadata()
        .map_or(0, |m| m.len());
    let mut value = serde_json::to_value(p).map_err(err)?;
    value["bytes"] = bytes.into();
    Ok(value)
}
pub(super) fn refresh(state: &AppState, root: &str, source: &Source) -> Result<bool> {
    let jobs = state.retrieval.jobs.lock().map_err(err)?;
    let Some(job) = jobs.get(&source.key(root)) else {
        return Ok(false);
    };
    job.progress.lock().map_err(err)?.stage = "indexing".into();
    job.dirty.store(true, Ordering::Release);
    Ok(true)
}

#[tauri::command(async)]
pub fn retrieval_status(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    root: String,
) -> Result<serde_json::Value> {
    let root = crate::workspace_ui::bound_root(&state, &root)?;
    let grant = state.database()?.setting::<Grants>(KEY)?.remove(&root);
    let service = &state.retrieval;
    let mut p = Progress::default();
    if let Some(g) = &grant {
        if g.paused {
            p.stage = "paused".into()
        } else if let Err(error) = current(&state, &root)
            .and_then(|_| activate(&app, &state, &root, &Source::Code(g.clone())))
        {
            p.stage = "error".into();
            p.notice = error;
        } else if let Some(job) = service.jobs.lock().map_err(err)?.get(&root) {
            p = job.progress.lock().map_err(err)?.clone()
        }
    }
    let bytes = grant
        .as_ref()
        .and_then(|g| cache(&state.data_dir, &g.id).metadata().ok())
        .map(|m| m.len())
        .unwrap_or(0);
    Ok(serde_json::json!({
        "supported": cfg!(feature="cpu-embeddings"),
        "installed": assets::present(&model(&state)),
        "installing": service.installing.load(Ordering::Relaxed),
        "downloaded": service.bytes.load(Ordering::Relaxed),
        "options": grant.map(|g|g.options),
        "progress": p,
        "bytes": bytes,
        "offline": state.database()?.setting::<bool>("offline_mode")?
    }))
}

#[tauri::command(async)]
pub fn retrieval_index_action(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    root: String,
    action: String,
    options: Option<Options>,
) -> Result<()> {
    let root = crate::workspace_ui::bound_root(&state, &root)?;
    let service = &state.retrieval;
    if action == "clear" {
        service.stop(&root);
        return forget_index(&*state.database()?, &root);
    }
    if !cfg!(feature = "cpu-embeddings") {
        return Err("CPU embeddings unavailable in this build.".into());
    }
    let (existing, rules) = current(&state, &root)?;
    if service.installing.load(Ordering::Acquire) {
        return Err("Finish updating the CPU model first.".into());
    }
    if action == "refresh" {
        if let Some(job) = service.jobs.lock().map_err(err)?.get(&root) {
            job.progress.lock().map_err(err)?.stage = "indexing".into();
            job.dirty.store(true, Ordering::Release);
            return Ok(());
        }
    }
    let grant = match action.as_str() {
        "enable" | "rebuild" => {
            if !assets::present(&model(&state)) {
                return Err("Install Jina first.".into());
            }
            let options = options.unwrap_or_default();
            Scope::open(&root, options.clone(), rules)?;
            private_dir(&state.data_dir)?;
            Grant {
                options,
                identity: identity(&root)?,
                project: crate::workspace_ui::project_at_path(&*state.database()?, &root)?
                    .map(|p| p.id)
                    .unwrap_or_default(),
                id: uuid::Uuid::new_v4().to_string(),
                paused: false,
            }
        }
        "pause" | "resume" | "refresh" => {
            let mut g = existing.clone().ok_or("Enable indexing first.")?;
            g.paused = action == "pause";
            g
        }
        _ => return Err("Unsupported index action.".into()),
    };
    service.stop(&root);
    {
        let store = state.database()?;
        let mut grants: Grants = store.setting(KEY)?;
        if grants.get(&root) != existing.as_ref() {
            return Err("Index settings changed.".into());
        }
        grants.insert(root.clone(), grant.clone());
        store.save_setting(KEY, &grants)?;
    }
    if let Some(old) = existing.filter(|g| g.id != grant.id) {
        delete_cache(&cache(&state.data_dir, &old.id))?;
    }
    activate(&app, &state, &root, &Source::Code(grant))
}

struct Reset<'a>(&'a AtomicBool);
impl Drop for Reset<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release)
    }
}

#[tauri::command]
pub async fn retrieval_search(
    app: tauri::AppHandle,
    root: String,
    query: String,
) -> Result<index::Results> {
    tokio::task::spawn_blocking(move || search(&app.state::<AppState>(), root, query))
        .await
        .map_err(err)?
}

/// A search typed in the app. A newer one replaces it.
fn search(state: &AppState, root: String, query: String) -> Result<index::Results> {
    let service = &state.retrieval;
    let id = service.query_id.fetch_add(1, Ordering::AcqRel) + 1;
    code(state, &root, &query, &|| {
        if service.query_id.load(Ordering::Acquire) != id {
            return Err("Superseded query.".into());
        }
        Ok(())
    })
}

fn code(
    state: &AppState,
    root: &str,
    query: &str,
    alive: &dyn Fn() -> Result<()>,
) -> Result<index::Results> {
    let vector = |text: &str| {
        SharedCpu(state)
            .run(|cpu| {
                alive()?;
                if cpu.offsets(text)?.len() > 126 {
                    return Ok(None);
                }
                Ok(cpu.encode(&[text])?.pop())
            })
            .unwrap_or(None)
    };
    code_with(state, root, query, "", 8, alive, &vector)
}
pub(super) fn code_with(
    state: &AppState,
    root: &str,
    query: &str,
    within: &str,
    limit: usize,
    alive: &dyn Fn() -> Result<()>,
    vector: &dyn Fn(&str) -> Option<Vec<f32>>,
) -> Result<index::Results> {
    let root = crate::workspace_ui::bound_root(state, root)?;
    let grant = current(state, &root)?
        .0
        .ok_or("Enable local search first.")?;
    look(
        state,
        &root,
        &Source::Code(grant),
        query,
        within,
        limit,
        alive,
        vector,
    )
}

/// Search one source against its live files. The grant, the rules and the
/// organization's policy are read before and after, so a change in between
/// returns nothing.
#[allow(clippy::too_many_arguments)]
pub(super) fn look(
    state: &AppState,
    root: &str,
    source: &Source,
    query: &str,
    within: &str,
    limit: usize,
    alive: &dyn Fn() -> Result<()>,
    vector: &dyn Fn(&str) -> Option<Vec<f32>>,
) -> Result<index::Results> {
    let text = query.trim();
    if text.is_empty() || text.len() > 2048 {
        return Err("Enter a query up to 2,048 bytes.".into());
    }
    if !within.is_empty() {
        crate::workspace::valid_path(within, false)?;
    }
    let service = &state.retrieval;
    let _lock = service.search_lock.lock().map_err(err)?;
    alive()?;
    let managed = crate::enterprise::current();
    let rules = permit(state, root, source.folder(root))?;
    authorize(state, root, source, &rules)?;
    // After a restart nothing watches this folder until something asks for it.
    if let Some(app) = service.app() {
        let _ = activate(&app, state, root, source);
    }
    let mut scope = source.scope(root, rules.clone())?;
    private_dir(&state.data_dir)?;
    let path = cache(&state.data_dir, source.id());
    if !path.is_file() {
        return Err("Waiting for the first index batch.".into());
    }
    let db = rusqlite::Connection::open_with_flags(
        &path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(err)?;
    db.busy_timeout(Duration::from_secs(2)).map_err(err)?;
    service.running_query.store(true, Ordering::Release);
    let _reset = Reset(&service.running_query);
    let v = vector(text);
    let tx = db.unchecked_transaction().map_err(err)?;
    let mut result = index::query_in(&tx, &mut scope, text, v.as_deref(), within, limit)?;
    if matches!(source, Source::Code(_)) {
        let paths = service
            .jobs
            .lock()
            .map_err(err)?
            .get(&source.key(root))
            .and_then(|job| job.changed.lock().ok().map(|v| v.clone()))
            .unwrap_or_default();
        index::include_changes(&tx, &mut scope, &mut result, &paths, text, within, limit)?;
    }
    tx.commit().map_err(err)?;
    if managed.as_ref().map(Arc::as_ptr) != crate::enterprise::current().as_ref().map(Arc::as_ptr) {
        return Err("Organization policy changed. Retry search.".into());
    }
    alive()?;
    authorize(state, root, source, &rules)?;
    if let Some(job) = service.jobs.lock().map_err(err)?.get(&source.key(root)) {
        if result.partial {
            job.dirty.store(true, Ordering::Release)
        }
        result.partial |= job.progress.lock().map_err(err)?.stage != "ready";
    } else {
        result.partial = true
    }
    Ok(result)
}

/// Every note path in one folder's index, for resolving links between notes.
pub(super) fn note_paths(state: &AppState, folder: &notes::Folder) -> Result<Vec<String>> {
    let db = rusqlite::Connection::open_with_flags(
        cache(&state.data_dir, &folder.id),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(err)?;
    let mut stmt = db
        .prepare("SELECT path FROM sources ORDER BY path LIMIT 5000")
        .map_err(err)?;
    let rows = stmt.query_map([], |r| r.get(0)).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
/// The current text of one permitted note.
pub(super) fn note_text(
    state: &AppState,
    root: &str,
    folder: &notes::Folder,
    path: &str,
) -> Result<String> {
    let source = Source::Notes(folder.clone());
    let rules = permit(state, root, &folder.path)?;
    authorize(state, root, &source, &rules)?;
    source
        .scope(root, rules)?
        .read(path)?
        .ok_or_else(|| "This note is unavailable.".into())
}

#[tauri::command]
pub async fn retrieval_model(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    action: String,
) -> Result<()> {
    let service = &state.retrieval;
    if action == "cancel" {
        service.cancelled.store(true, Ordering::Release);
        return Ok(());
    }
    if service.installing.swap(true, Ordering::AcqRel) {
        return Err("Model installation already in progress.".into());
    }
    let _reset = Reset(&service.installing);
    service.cancelled.store(false, Ordering::Release);
    service.bytes.store(0, Ordering::Relaxed);
    let target = model(&state);
    if action == "remove" {
        let grants: Grants = state.database()?.setting(KEY)?;
        for root in grants.keys() {
            service.stop(root);
            forget_index(&*state.database()?, root)?;
        }
        // Connected folders stay listed. Their derived indexes go with the model.
        for (_, folder) in notes::all(&*state.database()?)? {
            service.stop(&format!("notes:{}", folder.id));
            delete_cache(&cache(&state.data_dir, &folder.id))?;
        }
        state.retrieval.recall.clear();
        *state.retrieval.catalog.ready.lock().map_err(err)? = None;
        super::recall::forget_vectors(&state.data_dir)?;
        *service.runtime.lock().map_err(err)? = None;
        if target.exists() {
            std::fs::remove_dir_all(target).map_err(err)?;
        }
        return Ok(());
    }
    if !cfg!(feature = "cpu-embeddings") {
        return Err("CPU embeddings unavailable in this build.".into());
    }
    let base = private_dir(&state.data_dir)?;
    let tmp = tempfile::tempdir_in(&base).map_err(err)?;
    match action.as_str() {
        "download" => {
            assets::download(tmp.path(), &state, &service.cancelled, &service.bytes).await?
        }
        "import" => {
            use tauri_plugin_dialog::DialogExt;
            let stage = tmp.path().to_path_buf();
            let imported = tokio::task::spawn_blocking(move || -> Result<bool> {
                let Some(folder) = app.dialog().file().blocking_pick_folder() else {
                    return Ok(false);
                };
                let dir = folder.into_path().map_err(err)?;
                std::fs::create_dir(stage.join("onnx")).map_err(err)?;
                assets::import(&dir, &stage)?;
                Ok(true)
            })
            .await
            .map_err(err)??;
            if !imported {
                return Ok(());
            }
        }
        "verify" => {
            return tokio::task::spawn_blocking(move || {
                Cpu::open(&target, 2)?
                    .encode(&["verify embedding"])
                    .map(|_| ())
            })
            .await
            .map_err(err)?;
        }
        _ => return Err("Unknown model action.".into()),
    }
    let stage = tmp.path().to_owned();
    tokio::task::spawn_blocking(move || {
        Cpu::open(&stage, 2)?
            .encode(&["verify embedding"])
            .map(|_| ())
    })
    .await
    .map_err(err)??;
    if service.cancelled.load(Ordering::Relaxed) {
        return Err("Installation cancelled.".into());
    }
    let old = base.join("previous");
    if old.exists() {
        std::fs::remove_dir_all(&old).map_err(err)?;
    }
    if target.exists() {
        std::fs::rename(&target, &old).map_err(err)?;
    }
    if let Err(e) = std::fs::rename(tmp.path(), &target) {
        if old.exists() {
            let _ = std::fs::rename(old, target);
        }
        return Err(err(e));
    }
    if old.exists() {
        std::fs::remove_dir_all(old).map_err(err)?;
    }
    Ok(())
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    #[cfg(feature = "cpu-embeddings")]
    pub fn install(state: &AppState) {
        let from = PathBuf::from(std::env::var_os("LMCODE_JINA_MODEL").unwrap());
        let dest = model(state);
        std::fs::create_dir_all(dest.join("onnx")).unwrap();
        assets::import(&from, &dest).unwrap();
        assert!(assets::present(&dest));
    }
    /// Index one source with the installed model, as its watcher would.
    #[cfg(feature = "cpu-embeddings")]
    pub fn build(state: &AppState, root: &str, source: Source) -> index::Stats {
        let job = Job {
            root: root.into(),
            source,
            progress: Default::default(),
            stop: false.into(),
            dirty: false.into(),
            changed: Default::default(),
        };
        scan(state, &job).unwrap()
    }
    pub fn cache_of_id(state: &AppState, id: &str) -> PathBuf {
        cache(&state.data_dir, id)
    }
    pub fn cache_of(state: &AppState, grant: &Grant) -> PathBuf {
        cache_of_id(state, &grant.id)
    }
    pub fn grant(state: &AppState, root: &str) -> Grant {
        let grant = Grant {
            options: Options::default(),
            identity: identity(root).unwrap(),
            project: String::new(),
            id: uuid::Uuid::new_v4().to_string(),
            paused: false,
        };
        let store = state.database().unwrap();
        store.save_workspace_path(root).unwrap();
        store
            .save_setting(KEY, &Grants::from([(root.into(), grant.clone())]))
            .unwrap();
        grant
    }
    #[test]
    fn project_authority_is_revocable_and_clear_preserves_originals() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_str().unwrap();
        let state = crate::test_support::app_state(tmp.path());
        assert!(search(&state, root.into(), "query".into()).is_err());
        let g = grant(&state, root);
        let (_, rules) = current(&state, root).unwrap();
        authorize(&state, root, &Source::Code(g.clone()), &rules).unwrap();
        let mut other = g.clone();
        other.id.push('a');
        assert!(authorize(&state, root, &Source::Code(other), &rules).is_err());
        private_dir(&state.data_dir).unwrap();
        let path = cache(&state.data_dir, &g.id);
        drop(index::open(&path).unwrap());
        let original = tmp.path().join("keep.rs");
        std::fs::write(&original, "fn keep() {}").unwrap();
        forget_project(&state.database().unwrap(), root).unwrap();
        assert!(!path.exists() && original.exists());
        assert!(authorize(&state, root, &Source::Code(g), &rules).is_err());
    }

    #[test]
    fn active_turn_pauses_indexing_before_loading_weights() {
        let tmp = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(tmp.path());
        private_dir(&state.data_dir).unwrap();
        let root = tmp.path().to_str().unwrap();
        let job = Job {
            root: root.into(),
            source: Source::Code(grant(&state, root)),
            progress: Default::default(),
            stop: false.into(),
            dirty: false.into(),
            changed: Default::default(),
        };
        std::fs::write(tmp.path().join("sample.rs"), "fn sample() {}").unwrap();
        let _active = state.session_runs.register("active").unwrap();
        std::thread::scope(|threads| {
            let run = threads.spawn(|| scan(&state, &job));
            let start = Instant::now();
            while start.elapsed() < Duration::from_secs(3)
                && job.progress.lock().unwrap().stage != "waiting"
            {
                std::thread::sleep(Duration::from_millis(25));
            }
            job.stop.store(true, Ordering::Release);
            assert!(run.join().unwrap().is_err());
            assert_eq!(job.progress.lock().unwrap().stage, "waiting");
            assert!(state.retrieval.runtime.lock().unwrap().is_none());
        });
    }

    #[cfg(feature = "cpu-embeddings")]
    #[test]
    #[ignore = "Requires the pinned model in LMCODE_JINA_MODEL"]
    fn installed_model_end_to_end() {
        let tmp = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(tmp.path());
        install(&state);
        let folder = tmp.path().join("repo");
        std::fs::create_dir(&folder).unwrap();
        let root = folder.to_str().unwrap();
        let grant = grant(&state, root);
        let job = Job {
            root: root.into(),
            source: Source::Code(grant),
            progress: Default::default(),
            stop: false.into(),
            dirty: false.into(),
            changed: Default::default(),
        };
        std::fs::write(
            folder.join("lib.rs"),
            "pub fn sorted(mut items: Vec<i32>) { items.sort(); }",
        )
        .unwrap();
        assert_eq!(scan(&state, &job).unwrap().embedded, 1);
        let hits = search(&state, root.into(), "sort a list".into()).unwrap();
        assert!(!hits.lexical);
        assert_eq!(hits.hits[0].path, "lib.rs");
        std::fs::write(folder.join("lib.rs"), "pub fn other() {}").unwrap();
        assert!(search(&state, root.into(), "sorted".into())
            .unwrap()
            .hits
            .is_empty());
        assert_eq!(scan(&state, &job).unwrap().embedded, 1);
        std::fs::remove_file(folder.join("lib.rs")).unwrap();
        assert_eq!(scan(&state, &job).unwrap().chunks, 0);
    }
}
