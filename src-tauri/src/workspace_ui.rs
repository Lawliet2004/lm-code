//! Desktop workspace operations. Metadata lives in the existing SQLite settings store.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub path: String,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskMeta {
    /// Explicit No Project is different from an older unfiled conversation.
    #[serde(default)]
    pub detached: bool,
    pub project_id: Option<String>,
    pub archived: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trashed_at: Option<i64>,
    pub pinned: bool,
    #[serde(default)]
    pub side_chat: bool,
    /// The thread that gave this one its task. It is opened from there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_thread: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_path: Option<String>,
    /// When the user marked this thread as finished. Later activity reopens it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settled_at: Option<i64>,
    /// New activity after this timestamp wakes the thread, even across restarts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snoozed_at: Option<i64>,
    /// An absent deadline with a snoozed_at means "until I wake it".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snoozed_until: Option<i64>,
    /// When the user reopened a settled thread; restarts its inactivity clock.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_at: Option<i64>,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceIndex {
    pub projects: Vec<Project>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub removed_projects: Vec<RemovedProject>,
    pub tasks: BTreeMap<String, TaskMeta>,
    #[serde(default)]
    pub last_project_id: Option<String>,
    #[serde(default)]
    pub project_used_at: BTreeMap<String, i64>,
}

#[derive(Serialize, Deserialize)]
pub struct RemovedProject {
    pub project: Project,
    pub chats: Vec<String>,
}

fn touch_project(data: &mut WorkspaceIndex, project_id: &str) {
    let next =
        crate::store::now().max(data.project_used_at.values().copied().max().unwrap_or(0) + 1);
    data.project_used_at.insert(project_id.to_string(), next);
}

pub(crate) fn touch_conversation_project(
    store: &crate::store::Store,
    conversation_id: &str,
) -> Result<(), String> {
    let mut data = index(store)?;
    let project_id = data
        .tasks
        .get(conversation_id)
        .and_then(|t| t.project_id.as_deref())
        .filter(|pid| data.projects.iter().any(|p| p.id == *pid))
        .map(str::to_string);
    if let Some(pid) = project_id {
        touch_project(&mut data, &pid);
        data.last_project_id = Some(pid);
        store.save_setting("workspace_index_v1", &data)?;
    }
    Ok(())
}

const WORKTREE_REMOVALS: &str = "workspace_worktree_removals_v1";
static WORKSPACE_INDEX_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn removal_reservations(store: &crate::store::Store) -> Result<BTreeMap<String, String>, String> {
    store.setting(WORKTREE_REMOVALS)
}

fn resolve_workspace_path(path: &std::path::Path) -> std::path::PathBuf {
    dunce::canonicalize(path).unwrap_or_else(|_| {
        path.parent()
            .and_then(|parent| dunce::canonicalize(parent).ok())
            .zip(path.file_name())
            .map(|(parent, name)| parent.join(name))
            .unwrap_or_else(|| path.to_path_buf())
    })
}

fn path_is_reserved(path: &std::path::Path, reservations: &BTreeMap<String, String>) -> bool {
    if reservations.is_empty() {
        return false;
    }
    let resolved = resolve_workspace_path(path);
    reservations.keys().any(|root| resolved.starts_with(root))
}

pub(crate) fn ensure_workspace_available(
    store: &crate::store::Store,
    path: &str,
) -> Result<(), String> {
    if path_is_reserved(std::path::Path::new(path), &removal_reservations(store)?) {
        return Err(
            "This worktree is being removed or needs recovery; choose another folder.".into(),
        );
    }
    Ok(())
}

pub(crate) fn ensure_project_available(
    store: &crate::store::Store,
    project_id: Option<&str>,
) -> Result<(), String> {
    if let Some(id) = project_id {
        let data = index(store)?;
        if let Some(project) = data.projects.iter().find(|project| project.id == id) {
            ensure_workspace_available(store, &project.path)?;
        }
    }
    Ok(())
}

pub(crate) fn index(store: &crate::store::Store) -> Result<WorkspaceIndex, String> {
    store.setting("workspace_index_v1")
}

pub(crate) fn repair_index(store: &crate::store::Store) -> Result<WorkspaceIndex, String> {
    let _guard = WORKSPACE_INDEX_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut data: WorkspaceIndex = store.setting("workspace_index_v1")?;
    // Earlier versions for Windows saved folders as \\?\C:\…, which Git refuses.
    let plain = |path: &str| dunce::simplified(std::path::Path::new(path)).to_string_lossy().into_owned();
    let mut renamed = false;
    for path in data.projects.iter_mut().map(|project| &mut project.path).chain(data.tasks.values_mut().filter_map(|task| task.workspace_path.as_mut())) {
        let next = plain(path);
        renamed |= next != *path;
        *path = next;
    }
    if renamed {
        store.save_setting("workspace_index_v1", &data)?;
        store.save_workspace_path(&plain(&store.workspace_path()?))?;
    }
    // Repair legacy associations only at startup and project changes.
    let reservations = removal_reservations(store)?;
    if let Some(project) = data
        .projects
        .iter()
        .find(|project| !path_is_reserved(std::path::Path::new(&project.path), &reservations))
    {
        let mut healed = false;
        let projects: std::collections::HashSet<_> = data.projects.iter().map(|p| &p.id).collect();
        for conversation in store.list_conversations()? {
            if data.tasks.get(&conversation.id).is_some_and(|t| t.detached || t.workspace_path.is_some()) {
                continue;
            }
            let filed = data
                .tasks
                .get(&conversation.id)
                .and_then(|task| task.project_id.as_ref())
                .is_some_and(|id| projects.contains(id));
            if !filed {
                data.tasks.entry(conversation.id).or_default().project_id =
                    Some(project.id.clone());
                healed = true;
            }
        }
        if healed {
            store.save_setting("workspace_index_v1", &data)?;
        }
    }
    Ok(data)
}

/// Remove unpromoted ephemeral side-chat conversations left behind when the
/// application closed or crashed before the side-chat panel could clean them up.
pub fn sweep_ephemeral_side_chats(store: &crate::store::Store) -> Result<usize, String> {
    let _guard = WORKSPACE_INDEX_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let data: WorkspaceIndex = store.setting("workspace_index_v1")?;
    let stale_ids: Vec<String> = data
        .tasks
        .iter()
        .filter(|(_, meta)| meta.side_chat)
        .map(|(id, _)| id.clone())
        .collect();
    if stale_ids.is_empty() {
        return Ok(0);
    }
    // Normally write the index just once. If one row fails, retry each
    // separately so the others can still be removed.
    if store.delete_conversations(&stale_ids).is_ok() {
        return Ok(stale_ids.len());
    }
    let mut failure = None;
    for id in &stale_ids {
        if let Err(error) = store.delete_conversation(id) {
            failure = Some(error);
        }
    }
    failure.map_or(Ok(stale_ids.len()), Err)
}

/// File a conversation under `preferred` when it is still a project, otherwise
/// the first project. No-op when no project exists or the conversation is gone.
pub fn file_task(
    store: &crate::store::Store,
    id: &str,
    preferred: Option<&str>,
) -> Result<(), String> {
    if !store.conversation_exists(id)? {
        return Ok(());
    }
    let mut data = index(store)?;
    let reservations = removal_reservations(store)?;
    let project = preferred
        .filter(|pid| data.projects.iter().any(|p| &p.id == pid))
        .or_else(|| {
            if preferred.is_some() {
                return None;
            }
            data.last_project_id.as_deref().filter(|pid| {
                data.projects.iter().any(|p| {
                    p.id == *pid && !path_is_reserved(std::path::Path::new(&p.path), &reservations)
                })
            })
        })
        .or_else(|| {
            data.projects
                .iter()
                .find(|p| !path_is_reserved(std::path::Path::new(&p.path), &reservations))
                .map(|p| p.id.as_str())
        });
    if let Some(project) = project {
        if let Some(folder) = data.projects.iter().find(|p| p.id == project) {
            ensure_workspace_available(store, &folder.path)?;
        }
        let project = project.to_string();
        let task = data.tasks.entry(id.to_string()).or_default();
        task.detached = false;
        task.project_id = Some(project.clone());
        touch_project(&mut data, &project);
        data.last_project_id = Some(project);
        store.save_setting("workspace_index_v1", &data)?;
    }
    Ok(())
}

/// A delegated task works in the folder of the thread that gave it away.
pub(crate) fn bind_delegated_thread(
    store: &crate::store::Store,
    parent: &str,
    child: &str,
    folder: &std::path::Path,
) -> Result<(), String> {
    let _guard = WORKSPACE_INDEX_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut data = index(store)?;
    let source = data.tasks.get(parent).cloned().unwrap_or_default();
    data.tasks.insert(
        child.to_owned(),
        TaskMeta {
            project_id: source.project_id,
            detached: source.detached,
            workspace_path: Some(folder.to_string_lossy().into_owned()),
            parent_thread: Some(parent.to_owned()),
            ..Default::default()
        },
    );
    store.save_setting("workspace_index_v1", &data)
}

/// Lets a thread work in another folder while it stays in its project.
/// `None` takes it back to the project's own folder.
pub(crate) fn work_in_folder(
    store: &crate::store::Store,
    conversation: &str,
    folder: Option<&str>,
) -> Result<WorkspaceIndex, String> {
    let _guard = WORKSPACE_INDEX_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(folder) = folder {
        ensure_workspace_available(store, folder)?;
        crate::workspace::Workspace::open(folder)?;
    }
    let mut data = index(store)?;
    let task = data.tasks.get_mut(conversation).ok_or("This thread has no project.")?;
    task.workspace_path = folder.map(str::to_owned);
    store.save_setting("workspace_index_v1", &data)?;
    Ok(data)
}

/// The thread the user started, above any chain of delegated tasks.
pub(crate) fn root_thread(store: &crate::store::Store, id: &str) -> Result<String, String> {
    let data = index(store)?;
    let mut current = id.to_owned();
    // A damaged index could name a thread as its own ancestor.
    for _ in 0..16 {
        let parent = data.tasks.get(&current).and_then(|t| t.parent_thread.clone());
        let Some(parent) = parent else { break };
        current = parent;
    }
    Ok(current)
}

/// Archived threads whose time is over. They can still be restored from Trash.
pub(crate) fn move_to_trash(store: &crate::store::Store, ids: &[String], time: i64) -> Result<usize, String> {
    if ids.is_empty() {
        return Ok(0);
    }
    let mut data = index(store)?;
    let mut moved = 0;
    for id in ids {
        if let Some(task) = data.tasks.get_mut(id).filter(|task| task.archived && task.trashed_at.is_none()) {
            task.trashed_at = Some(time);
            moved += 1;
        }
    }
    store.save_setting("workspace_index_v1", &data)?;
    Ok(moved)
}

/// A fork files next to its source: same folder, flags preserved.
pub fn inherit_task_meta(
    store: &crate::store::Store,
    source_id: &str,
    new_id: &str,
) -> Result<(), String> {
    let mut data = index(store)?;
    let mut meta = data.tasks.get(source_id).cloned().unwrap_or_default();
    meta.archived = false;
    meta.trashed_at = None;
    meta.side_chat = false;
    meta.parent_thread = None;
    let valid = meta
        .project_id
        .as_ref()
        .is_some_and(|id| data.projects.iter().any(|p| &p.id == id));
    if !valid && !meta.detached && meta.workspace_path.is_none() {
        let reservations = removal_reservations(store)?;
        meta.project_id = data
            .projects
            .iter()
            .find(|p| !path_is_reserved(std::path::Path::new(&p.path), &reservations))
            .map(|p| p.id.clone());
    }
    if let Some(project) = data
        .projects
        .iter()
        .find(|p| Some(&p.id) == meta.project_id.as_ref())
    {
        ensure_workspace_available(store, &project.path)?;
    }
    if let Some(project_id) = meta.project_id.clone() {
        touch_project(&mut data, &project_id);
        data.last_project_id = Some(project_id);
    }
    data.tasks.insert(new_id.to_string(), meta);
    store.save_setting("workspace_index_v1", &data)
}

pub fn task_workspace(store: &crate::store::Store, id: &str) -> Result<Option<String>, String> {
    let data = index(store)?;
    if let Some(explicit) = data
        .tasks
        .get(id)
        .and_then(|t| t.workspace_path.as_deref())
        .map(str::trim)
        .filter(|path| !path.is_empty())
    {
        return Ok(Some(explicit.to_string()));
    }
    // None allows legacy callers to use the global workspace. An explicit
    // empty root disables that fallback, just like a folderless draft.
    if data.tasks.get(id).is_some_and(|t| t.detached && t.project_id.is_none()) {
        return Ok(Some(String::new()));
    }
    let project = data.tasks.get(id).and_then(|t| t.project_id.as_ref());
    if project.is_none() && !data.projects.is_empty() && store.conversation_exists(id)? {
        let reserved = removal_reservations(store)?;
        return Ok(data.projects.iter().find(|p| {
            !path_is_reserved(std::path::Path::new(&p.path), &reserved)
        }).map(|p| p.path.clone()));
    }
    Ok(data
        .projects
        .iter()
        .find(|p| Some(&p.id) == project)
        .map(|p| p.path.clone()))
}

/// Bind a background/voice conversation to either a registered project or an
/// explicit workspace path without modifying `last_project_id` or the global
/// active workspace of the main window.
///
/// When an explicit directory path is supplied that is not yet registered in
/// `projects`, it is automatically registered as a project so the conversation
/// files under that folder instead of being healed into the first project.
pub(crate) fn bind_background_task_workspace(
    store: &crate::store::Store,
    conversation_id: &str,
    project_id: Option<&str>,
    workspace_path: Option<&str>,
) -> Result<(), String> {
    if !store.conversation_exists(conversation_id)? {
        return Ok(());
    }
    let _guard = WORKSPACE_INDEX_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut data: WorkspaceIndex = store.setting("workspace_index_v1")?;
    if let Some(pid) = project_id.filter(|pid| data.projects.iter().any(|p| p.id == *pid)) {
        let entry = data.tasks.entry(conversation_id.to_string()).or_default();
        entry.detached = false;
        entry.project_id = Some(pid.to_string());
        entry.workspace_path = None;
    } else if let Some(path) = workspace_path.map(str::trim).filter(|p| !p.is_empty()) {
        if let Ok(canonical) = dunce::canonicalize(path) {
            let canonical_str = canonical.to_string_lossy().into_owned();
            if ensure_workspace_available(store, &canonical_str).is_ok()
                && crate::workspace::Workspace::open(&canonical_str).is_ok()
            {
                let pid = if let Some(existing) = data.projects.iter().find(|p| {
                    p.path == canonical_str
                        || resolve_workspace_path(std::path::Path::new(&p.path)) == canonical
                }) {
                    existing.id.clone()
                } else {
                    let project = Project {
                        id: uuid::Uuid::new_v4().to_string(),
                        name: canonical
                            .file_name()
                            .map(|n| n.to_string_lossy().into_owned())
                            .filter(|n| !n.is_empty())
                            .unwrap_or_else(|| "Workspace".into()),
                        path: canonical_str,
                    };
                    let id = project.id.clone();
                    data.projects.push(project);
                    id
                };
                let entry = data.tasks.entry(conversation_id.to_string()).or_default();
                entry.detached = false;
                entry.project_id = Some(pid);
                entry.workspace_path = None;
            } else {
                let entry = data.tasks.entry(conversation_id.to_string()).or_default();
                entry.detached = false;
                entry.workspace_path = Some(path.to_string());
            }
        } else {
            let entry = data.tasks.entry(conversation_id.to_string()).or_default();
            entry.detached = false;
            entry.workspace_path = Some(path.to_string());
        }
    }
    store.save_setting("workspace_index_v1", &data)
}

/// Snapshot registered projects without mutating the workspace index.
pub(crate) fn registered_projects(store: &crate::store::Store) -> Result<Vec<Project>, String> {
    Ok(index(store)?.projects)
}

pub(crate) fn project_workspace(
    store: &crate::store::Store,
    id: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(id) = id else {
        return Ok(None);
    };
    Ok(index(store)?
        .projects
        .into_iter()
        .find(|project| project.id == id)
        .map(|project| project.path))
}

/// Do not remove a worktree while another conversation is filed in it, even
/// when that conversation selected a subdirectory as its workspace.
pub(crate) fn reserve_worktree_removal(
    store: &crate::store::Store,
    path: &std::path::Path,
    owner: &str,
) -> Result<(), String> {
    let data = index(store)?;
    let worktree =
        dunce::canonicalize(path).map_err(|e| format!("Cannot verify worktree location: {e}"))?;
    for (id, task) in &data.tasks {
        if id == owner {
            continue;
        }
        let project = data
            .projects
            .iter()
            .find(|project| Some(&project.id) == task.project_id.as_ref());
        if let Some(project) = project {
            let selected = match dunce::canonicalize(&project.path) {
                Ok(path) => path,
                Err(_) if std::path::Path::new(&project.path).starts_with(&worktree) => {
                    return Err("Another conversation's workspace is inside this worktree but cannot be verified; no worktree was removed.".into());
                }
                Err(_) => continue,
            };
            if selected.starts_with(&worktree) {
                return Err("Another conversation uses this worktree. Move it to another folder before removing the worktree.".into());
            }
        }
    }
    let path = worktree.to_string_lossy().into_owned();
    let mut reservations = removal_reservations(store)?;
    if reservations.iter().any(|(root, existing_owner)| {
        (worktree.starts_with(root) || std::path::Path::new(root).starts_with(&worktree))
            && existing_owner != owner
    }) {
        return Err("Another worktree removal overlaps this folder.".into());
    }
    reservations.insert(path, owner.to_string());
    store.save_setting(WORKTREE_REMOVALS, &reservations)?;
    Ok(())
}

pub(crate) fn release_worktree_removal(
    store: &crate::store::Store,
    path: &str,
    owner: &str,
) -> Result<(), String> {
    let mut reservations = removal_reservations(store)?;
    let resolved = resolve_workspace_path(std::path::Path::new(path));
    let key = resolved.to_string_lossy();
    if reservations
        .get(key.as_ref())
        .is_some_and(|existing| existing == owner)
    {
        reservations.remove(key.as_ref());
        store.save_setting(WORKTREE_REMOVALS, &reservations)?;
    }
    Ok(())
}

pub(crate) fn project_at_path(
    store: &crate::store::Store,
    path: &str,
) -> Result<Option<Project>, String> {
    Ok(index(store)?
        .projects
        .into_iter()
        .find(|project| project.path == path))
}

/// The project a thread belongs to, also while it works in a worktree or another folder.
pub(crate) fn thread_project(
    store: &crate::store::Store,
    conversation: &str,
    folder: &str,
) -> Result<Option<Project>, String> {
    let data = index(store)?;
    let assigned = data.tasks.get(conversation).and_then(|task| task.project_id.clone());
    Ok(data
        .projects
        .into_iter()
        .find(|project| assigned.as_ref().map_or(project.path == folder, |id| &project.id == id)))
}

/// Only remove the specific entry that this isolation operation created, and
/// only if no conversation still references it. The files are handled by Git.
pub(crate) fn prune_isolation_project(
    store: &crate::store::Store,
    id: &str,
    path: &str,
) -> Result<(), String> {
    let mut data = index(store)?;
    if !data
        .projects
        .iter()
        .any(|project| project.id == id && project.path == path)
        || data
            .tasks
            .values()
            .any(|task| task.project_id.as_deref() == Some(id))
    {
        return Ok(());
    }
    crate::document_index::forget_project(store, path)?;
    crate::retrieval::service::forget_project(store, path)?;
    data.projects.retain(|project| project.id != id);
    store.save_setting("workspace_index_v1", &data)
}

#[tauri::command(async)]
pub fn workspace_index(state: tauri::State<'_, crate::AppState>) -> Result<WorkspaceIndex, String> {
    index(&*state.database()?)
}

/// Read each requested registered checkout once, without loading status or diffs.
#[tauri::command]
pub async fn project_branches(
    state: tauri::State<'_, crate::AppState>,
    project_ids: std::collections::HashSet<String>,
) -> Result<std::collections::HashMap<String, String>, String> {
    use futures_util::stream::{self, StreamExt};
    let projects: Vec<Project> = index(&*state.database()?)?
        .projects
        .into_iter()
        .filter(|project| !project.path.is_empty() && project_ids.contains(&project.id))
        .collect();
    let results = stream::iter(projects.into_iter().map(|project| async move {
        let branch = current_branch(&project.path).await.ok()?;
        let label = if branch.is_empty() {
            "Detached HEAD".to_owned()
        } else {
            branch
        };
        Some((project.id, label))
    }))
    .buffer_unordered(4)
    .collect::<Vec<_>>()
    .await;
    Ok(results.into_iter().flatten().collect())
}

/// Resolve only registered folders, without loading diffs or changing branches.
#[tauri::command]
pub async fn project_repositories(
    state: tauri::State<'_, crate::AppState>,
) -> Result<std::collections::HashMap<String, String>, String> {
    use futures_util::stream::{self, StreamExt};
    let projects: Vec<Project> = index(&*state.database()?)?
        .projects
        .into_iter()
        .filter(|project| !project.path.is_empty())
        .collect();
    let results = stream::iter(projects.into_iter().map(|project| async move {
        let root = git(&project.path, &["rev-parse", "--show-toplevel"]).await.ok()?;
        Some((project.id, root.trim_end().to_owned()))
    }))
    .buffer_unordered(4)
    .collect::<Vec<_>>()
    .await;
    Ok(results.into_iter().flatten().collect())
}

#[tauri::command]
pub async fn save_project(
    state: tauri::State<'_, crate::AppState>,
    mut project: Project,
) -> Result<WorkspaceIndex, String> {
    let _guard = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the active operation.")?;
    save_project_record(&*state.database()?, &mut project)
}

fn save_project_record(
    store: &crate::store::Store,
    project: &mut Project,
) -> Result<WorkspaceIndex, String> {
    if project.name.trim().is_empty() || project.name.len() > 120 {
        return Err("Project name must be 1–120 characters.".into());
    }
    let path =
        dunce::canonicalize(&project.path).map_err(|e| format!("Cannot open project: {e}"))?;
    crate::workspace::Workspace::open(&path.to_string_lossy())?;
    project.path = path.to_string_lossy().into_owned();
    let mut data = index(store)?;
    if data
        .projects
        .iter()
        .any(|p| p.id == project.id && p.path != project.path)
    {
        return Err(
            "This project ID belongs to another folder. Add the folder as a new project.".into(),
        );
    }
    if data
        .projects
        .iter()
        .any(|p| p.path == project.path && p.id != project.id)
    {
        return Err("This folder is already a project.".into());
    }
    if project.id.is_empty() {
        project.id = uuid::Uuid::new_v4().to_string();
    }
    data.projects.retain(|p| p.id != project.id);
    data.projects.push(project.clone());
    touch_project(&mut data, &project.id);
    data.last_project_id = Some(project.id.clone());
    store.save_setting("workspace_index_v1", &data)?;
    repair_index(store)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSelection {
    pub workspace: WorkspaceIndex,
    pub project: Project,
}

/// Folder pickers change the task association and the global editor root
/// together, so the next send and its preflight use the folder shown in UI.
#[tauri::command]
pub async fn set_task_workspace(
    state: tauri::State<'_, crate::AppState>,
    path: String,
    conversation_id: Option<String>,
) -> Result<WorkspaceSelection, String> {
    let _guard = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the active operation.")?;
    let _turn = conversation_id
        .as_deref()
        .map(|id| state.turns.acquire(id))
        .transpose()?;
    select_task_workspace(&*state.database()?, &path, conversation_id.as_deref())
}

pub(crate) fn select_task_workspace(
    store: &crate::store::Store,
    path: &str,
    conversation_id: Option<&str>,
) -> Result<WorkspaceSelection, String> {
    let path = dunce::canonicalize(path).map_err(|e| format!("Cannot open workspace: {e}"))?;
    ensure_workspace_available(store, &path.to_string_lossy())?;
    crate::workspace::Workspace::open(&path.to_string_lossy())?;
    let mut data = index(store)?;
    if let Some(id) = &conversation_id {
        if !store.conversation_exists(id)? {
            return Err("Task no longer exists.".into());
        }
    }
    let path = path.to_string_lossy().into_owned();
    let project = data
        .projects
        .iter()
        .find(|p| p.path == path)
        .cloned()
        .unwrap_or_else(|| Project {
            id: uuid::Uuid::new_v4().to_string(),
            name: std::path::Path::new(&path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "Workspace".into()),
            path: path.clone(),
        });
    let added = !data.projects.iter().any(|p| p.id == project.id);
    if added {
        data.projects.push(project.clone());
    }
    if let Some(id) = conversation_id {
        let task = data.tasks.entry(id.to_string()).or_default();
        task.detached = false;
        task.workspace_path = None;
        task.project_id = Some(project.id.clone());
    }
    touch_project(&mut data, &project.id);
    data.last_project_id = Some(project.id.clone());
    store.save_setting("workspace_index_v1", &data)?;
    store.save_workspace_path(&path)?;
    Ok(WorkspaceSelection {
        workspace: if added { repair_index(store)? } else { data },
        project,
    })
}

#[tauri::command]
pub async fn remove_project(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    id: String,
    delete_ids: Option<Vec<String>>,
) -> Result<WorkspaceIndex, String> {
    let _guard = state.operation.try_lock().map_err(|_| "Wait for the active operation.")?;
    let ids = delete_ids.unwrap_or_default();
    validate_removal(&*state.database()?, &id, &ids)?;
    let _turns = ids.iter().map(|chat| state.turns.acquire(chat)
        .map_err(|_| "Stop active responses before removing the project."))
        .collect::<Result<Vec<_>, _>>()?;
    for chat in &ids {
        crate::commands::stop_conversation_resources(&app, &state, chat).await;
    }
    let store = state.database()?;
    commit_project_removal(&store, &id, &ids)
}

fn validate_removal(store: &crate::store::Store, id: &str, ids: &[String]) -> Result<WorkspaceIndex, String> {
    let data = index(store)?;
    if !data.projects.iter().any(|p| p.id == id) {
        return Err("Project no longer exists.".into());
    }
    let mut members = std::collections::HashSet::new();
    for (chat, task) in &data.tasks {
        if task.project_id.as_deref() == Some(id) {
            crate::git_tools::ensure_no_conversation_worktree(store, chat)?;
            members.insert(chat.as_str());
        }
    }
    if !ids.is_empty() && (members.len() != ids.len() || !ids.iter().all(|chat| members.remove(chat.as_str()))) {
        return Err("Project chats changed. Refresh and confirm removal again.".into());
    }
    Ok(data)
}

fn commit_project_removal(store: &crate::store::Store, id: &str, ids: &[String]) -> Result<WorkspaceIndex, String> {
    let tx = store.connection.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut data = validate_removal(store, id, ids)?;
    if let Some(project) = data.projects.iter().find(|project| project.id == id) {
        crate::document_index::forget_project(store, &project.path)?;
        crate::retrieval::service::forget_project(store, &project.path)?;
        if ids.is_empty() {
            data.removed_projects.retain(|item| item.project.id != id && item.project.path != project.path);
            let chats = data.tasks.iter().filter(|(_, task)| task.project_id.as_deref() == Some(id))
                .map(|(chat, _)| chat.clone()).collect();
            data.removed_projects.insert(0, RemovedProject { project: project.clone(), chats });
            data.removed_projects.truncate(20);
        }
    }
    data.projects.retain(|p| p.id != id);
    data.project_used_at.remove(id);
    if data.last_project_id.as_deref() == Some(id) {
        data.last_project_id = None;
    }
    for task in data.tasks.values_mut() {
        if task.project_id.as_deref() == Some(id) {
            task.project_id = None;
            task.detached = true;
        }
    }
    store.save_setting("workspace_index_v1", &data)?;
    store.delete_chat_rows(ids)?;
    let result = index(store)?;
    tx.commit().map_err(|e| e.to_string())?;
    if !ids.is_empty() { store.cleanup_deleted_chats(); }
    Ok(result)
}

#[tauri::command(async)]
pub fn recover_project(state: tauri::State<'_, crate::AppState>, id: String, forget: bool) -> Result<WorkspaceIndex, String> {
    let _guard = state.operation.try_lock().map_err(|_| "Wait for active operations to finish.")?;
    recover_project_record(&*state.database()?, &id, forget)
}

fn recover_project_record(store: &crate::store::Store, id: &str, forget: bool) -> Result<WorkspaceIndex, String> {
    let mut data = index(store)?;
    let pos = data.removed_projects.iter().position(|item| item.project.id == id).ok_or("Project is no longer in recovery.")?;
    let removed = data.removed_projects.remove(pos);
    if !forget {
        let project = removed.project;
        let path = dunce::canonicalize(&project.path).map_err(|e| format!("Cannot reopen project: {e}"))?;
        if path != std::path::Path::new(&project.path) || data.projects.iter().any(|p| p.id == project.id || p.path == project.path) {
            return Err("The folder has changed or is already registered.".into());
        }
        ensure_workspace_available(store, &project.path)?;
        crate::workspace::Workspace::open(&project.path)?;
        for chat in removed.chats {
            if let Some(task) = data.tasks.get_mut(&chat) {
                if task.detached && task.project_id.is_none() && task.workspace_path.is_none() {
                    task.project_id = Some(project.id.clone());
                    task.detached = false;
                }
            }
        }
        data.projects.push(project);
    }
    store.save_setting("workspace_index_v1", &data)?;
    Ok(data)
}

pub(crate) fn remove_task_meta(store: &crate::store::Store, ids: &[String]) -> Result<(), String> {
    let mut data = index(store)?;
    let previous = data.tasks.len();
    for item in &mut data.removed_projects {
        item.chats.retain(|chat| !ids.contains(chat));
    }
    for id in ids {
        data.tasks.remove(id);
    }
    if data.tasks.len() != previous {
        store.save_setting("workspace_index_v1", &data)?;
    }
    Ok(())
}

/// Marks a thread as done, the way the user would.
pub(crate) fn settle_thread(store: &crate::store::Store, id: &str) -> Result<(), String> {
    let _guard = WORKSPACE_INDEX_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut data = index(store)?;
    let meta = data.tasks.entry(id.to_owned()).or_default();
    if meta.pinned {
        return Ok(());
    }
    meta.settled_at = Some(crate::store::now());
    meta.active_at = None;
    store.save_setting("workspace_index_v1", &data)
}

#[tauri::command]
pub async fn save_task_meta(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    mut meta: TaskMeta,
) -> Result<WorkspaceIndex, String> {
    let _guard = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the active operation.")?;
    let _turn = state.turns.acquire(&id)?;
    let store = state.database()?;
    if !store.conversation_exists(&id)? {
        return Err("Task no longer exists.".into());
    }
    let mut data = index(&store)?;
    if let Some(project) = &meta.project_id {
        let folder = data
            .projects
            .iter()
            .find(|p| &p.id == project)
            .ok_or("Project no longer exists.")?;
        ensure_workspace_available(&store, &folder.path)?;
    }
    let previous_project = data.tasks.get(&id).and_then(|t| t.project_id.clone());
    if previous_project != meta.project_id {
        meta.workspace_path = None;
    }
    meta.detached = meta.project_id.is_none() && meta.workspace_path.is_none();
    let next_project = meta.project_id.clone();
    data.tasks.insert(id, meta);
    if let Some(project) =
        next_project.filter(|pid| previous_project.as_deref() != Some(pid.as_str()))
    {
        touch_project(&mut data, &project);
        data.last_project_id = Some(project);
    }
    store.save_setting("workspace_index_v1", &data)?;
    Ok(data)
}

fn normalize_root(path: &str) -> String {
    path.trim().trim_end_matches(['/', '\\']).replace('\\', "/")
}

pub(crate) fn record_last_project_for_path(
    store: &crate::store::Store,
    path: &str,
) -> Result<(), String> {
    if path.trim().is_empty() {
        return Ok(());
    }
    let mut data = index(store)?;
    let resolved = resolve_workspace_path(std::path::Path::new(path));
    let normalized = normalize_root(path);
    let matched_id = data
        .projects
        .iter()
        .find(|p| {
            p.path == path
                || normalize_root(&p.path) == normalized
                || resolve_workspace_path(std::path::Path::new(&p.path)) == resolved
        })
        .map(|p| p.id.clone());
    if let Some(project_id) = matched_id {
        let changed = data.last_project_id.as_deref() != Some(&project_id)
            || !data.project_used_at.contains_key(&project_id);
        if changed {
            touch_project(&mut data, &project_id);
            data.last_project_id = Some(project_id);
            store.save_setting("workspace_index_v1", &data)?;
        }
    }
    Ok(())
}

pub fn bound_root(state: &crate::AppState, requested: &str) -> Result<String, String> {
    if requested.trim().is_empty() {
        return Err("Choose a workspace folder first.".into());
    }
    let store = state.database()?;
    let (_, root, _) = resolve_search_root(
        &index(&store)?,
        &store.workspace_path()?,
        None,
        Some(requested),
    )?;
    Ok(root)
}

/// Bind a search or directory load to the workspace that issued it.
/// A request names its project or root. The live global workspace is not used
/// when the request still names another open project.
pub fn resolve_search_root(
    index: &WorkspaceIndex,
    saved_root: &str,
    requested_id: Option<&str>,
    requested_root: Option<&str>,
) -> Result<(String, String, u64), String> {
    let saved = normalize_root(saved_root);
    if let Some(id) = requested_id.filter(|id| !id.is_empty()) {
        let project = index
            .projects
            .iter()
            .find(|project| project.id == id)
            .ok_or("That workspace is no longer open.")?;
        if let Some(root) = requested_root.filter(|root| !root.is_empty()) {
            if normalize_root(root) != normalize_root(&project.path) {
                return Err("Workspace id does not match the requested folder.".into());
            }
        }
        return Ok((project.id.clone(), project.path.clone(), 1));
    }
    if let Some(root) = requested_root.filter(|root| !root.is_empty()) {
        let wanted = normalize_root(root);
        if let Some(project) = index
            .projects
            .iter()
            .find(|project| normalize_root(&project.path) == wanted)
        {
            return Ok((project.id.clone(), project.path.clone(), 1));
        }
        if !saved.is_empty() && wanted == saved {
            return Ok(("workspace".into(), saved_root.to_string(), 1));
        }
        return Err("Workspace is not open.".into());
    }
    if saved_root.trim().is_empty() {
        return Err("Select a workspace folder first.".into());
    }
    Ok(("workspace".into(), saved_root.to_string(), 1))
}

fn stamp(mut value: Value, id: &str, root: &str, revision: u64) -> Value {
    value["workspaceId"] = json!(id);
    value["root"] = json!(root);
    value["workspaceRevision"] = json!(revision);
    value
}

#[tauri::command]
pub async fn workspace_inspect(
    state: tauri::State<'_, crate::AppState>,
    path: String,
    directory: bool,
    workspace_id: Option<String>,
    root: Option<String>,
) -> Result<Value, String> {
    let (saved, index) = {
        let store = state.database()?;
        (store.workspace_path()?, index(&store)?)
    };
    let (id, bound, revision) =
        resolve_search_root(&index, &saved, workspace_id.as_deref(), root.as_deref())?;
    let bound_for_fs = bound.clone();
    let value = tokio::task::spawn_blocking(move || {
        crate::workspace::Workspace::open(&bound_for_fs)?.call(
            if directory { "list_files" } else { "read_file" },
            if directory {
                json!({"path": path})
            } else {
                json!({"path": path, "line_count": 500})
            },
        )
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(stamp(value, &id, &bound, revision))
}

#[tauri::command]
pub async fn workspace_search(
    state: tauri::State<'_, crate::AppState>,
    query: String,
    workspace_id: Option<String>,
    root: Option<String>,
) -> Result<Value, String> {
    let (saved, index) = {
        let store = state.database()?;
        (store.workspace_path()?, index(&store)?)
    };
    let (id, bound, revision) =
        resolve_search_root(&index, &saved, workspace_id.as_deref(), root.as_deref())?;
    let bound_for_fs = bound.clone();
    let value = tokio::task::spawn_blocking(move || {
        crate::workspace::Workspace::open(&bound_for_fs)?
            .call("search_files", json!({"query": query}))
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(stamp(value, &id, &bound, revision))
}

pub(crate) async fn git(root: &str, args: &[&str]) -> Result<String, String> {
    git_with_env(root, args, &[]).await
}

/// Keeps a background Git command from ever asking the user for a password.
const UNATTENDED: &[(&str, &str)] = &[
    ("GIT_ASKPASS", ""),
    ("SSH_ASKPASS_REQUIRE", "never"),
    ("GCM_INTERACTIVE", "never"),
];

async fn git_with_env(
    root: &str,
    args: &[&str],
    environment: &[(&str, &str)],
) -> Result<String, String> {
    Ok(git_capture(root,args,environment,false).await?.0)
}

/// Updates one branch of a remote. It never asks for a password.
pub(crate) async fn fetch_quietly(root: &str, remote: &str, branch: &str) -> Result<(), String> {
    validate_remote_name(remote)?;
    validate_branch_name(branch)?;
    git_with_env(root, &["fetch", "--quiet", "--no-tags", remote, branch], UNATTENDED).await.map(|_| ())
}

// Keep a bounded display prefix while hashing every byte of status output.
pub(crate) async fn git_capture(root:&str,args:&[&str],environment:&[(&str,&str)],digest:bool)
    -> Result<(String,bool,Vec<u8>),String> {
    use sha2::{Digest,Sha256};
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    const LIMIT: u64 = 800_000;
    let mut cmd = tokio::process::Command::new("git");
    for name in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_CONFIG",
        "GIT_CONFIG_COUNT",
    ] {
        cmd.env_remove(name);
    }
    cmd.arg("-c")
        .arg("core.fsmonitor=false")
        .arg("--literal-pathspecs")
        .arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .envs(environment.iter().copied())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    // Network transfers and full checkouts legitimately outlast a status query;
    // killing them midway leaves a half-populated worktree or a failed push.
    let limit = match args.first() {
        Some(&"fetch" | &"pull" | &"push") => 180,
        Some(&"worktree") if args.get(1) != Some(&"list") => 180,
        Some(&"switch" | &"commit" | &"stash" | &"add" | &"restore" | &"merge") => 60,
        _ => 15,
    };
    let operation = async {
        let mut child =
            crate::execution::managed_spawn(cmd).map_err(|e| format!("Cannot run Git: {e}"))?;
        let stdout = child.stdout().take().ok_or("Cannot read Git output.")?;
        let stderr = child.stderr().take().ok_or("Cannot read Git errors.")?;
        // Drain both pipes to EOF while retaining bounded prefixes. Stopping
        // either reader at its cap can deadlock a verbose hook or hide the
        // command's eventual nonzero exit behind a successful output excerpt.
        async fn capture<R: tokio::io::AsyncRead + Unpin>(
            mut reader: R,
            limit: usize,
            digest: bool,
        ) -> Result<(Vec<u8>,bool,Vec<u8>), String> {
            let mut hash=digest.then(Sha256::new);
            let mut cut=false;
            let mut retained = Vec::new();
            let mut chunk = vec![0u8; 8192];
            loop {
                let n = reader.read(&mut chunk).await.map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                if let Some(hash)=&mut hash {hash.update(&chunk[..n]);}
                cut |= retained.len()+n>limit;
                retained.extend_from_slice(&chunk[..n.min(limit.saturating_sub(retained.len()))]);
            }
            Ok((retained,cut,hash.map(|h|h.finalize().to_vec()).unwrap_or_default()))
        }
        let (output, errors) = tokio::join!(capture(stdout, LIMIT as usize,digest), capture(stderr, 8192,false));
        let (output,cut,hash) = output?;
        let errors = errors?.0;
        let status = child.wait().await.map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(String::from_utf8_lossy(&errors)
                .chars()
                .take(2000)
                .collect());
        }
        let decoded=String::from_utf8_lossy(&output);
        let mut chars=decoded.chars();
        let text=chars.by_ref().take(200_000).collect();
        Ok((text,cut||chars.next().is_some(),hash))
    };
    tokio::time::timeout(std::time::Duration::from_secs(limit), operation)
        .await
        .map_err(|_| format!("Git did not finish within {limit} seconds."))?
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum GitAction {
    Stage {
        paths: Vec<String>,
    },
    Unstage {
        paths: Vec<String>,
    },
    StageAll,
    UnstageAll,
    Discard {
        paths: Vec<String>,
        confirmed: bool,
    },
    Commit {
        message: String,
        #[serde(rename = "expectedTree")]
        expected_tree: String,
        confirmed: bool,
    },
    CommitAmend {
        message: String,
        #[serde(rename = "expectedTree")]
        expected_tree: String,
        confirmed: bool,
    },
    CreateBranch {
        name: String,
    },
    CreateAndSwitchBranch {
        name: String,
    },
    DeleteBranch {
        name: String,
        confirmed: bool,
    },
    History,
    CommitDiff {
        id: String,
    },
    /// Commits on the current branch since it left `base`.
    BranchCompare {
        #[serde(default)]
        base: Option<String>,
    },
    StashPush {
        #[serde(default)]
        message: Option<String>,
        #[serde(default, rename = "includeUntracked")]
        include_untracked: bool,
    },
    StashApply {
        index: usize,
    },
    StashPop {
        index: usize,
    },
    StashDrop {
        index: usize,
        confirmed: bool,
    },
    Fetch {
        #[serde(default)]
        remote: Option<String>,
    },
    Pull {
        #[serde(default)]
        remote: Option<String>,
        #[serde(default)]
        branch: Option<String>,
    },
    Push {
        #[serde(default)]
        remote: Option<String>,
        #[serde(default)]
        branch: Option<String>,
        #[serde(default, rename = "setUpstream")]
        set_upstream: bool,
    },
    SetIdentity {
        name: String,
        email: String,
    },
    WorktreeAdd {
        path: String,
        branch: String,
        #[serde(default, rename = "createBranch")]
        create_branch: bool,
        /// Start a new branch here instead of at the current HEAD.
        #[serde(default)]
        base: Option<String>,
    },
    WorktreeRemove {
        path: String,
        confirmed: bool,
        /// Also discard uncommitted files. Asked for separately in the UI.
        #[serde(default)]
        force: bool,
    },
    WorktreePrune,
    WorktreeStatus,
    /// Read only the current checkout, without walking files or listing refs.
    CurrentBranch,
    BranchInfo,
    /// A short value that changes whenever the repository's state does.
    SyncToken,
    /// Update remote-tracking branches in the background, without prompts.
    AutoFetch,
    /// Move a clean default branch to what was fetched. It never merges or overwrites.
    AutoPull,
    /// Texts the repository offers for a new pull request or issue.
    Templates {
        pulls: bool,
    },
    /// Which of these branches the current one was started from. Reads local Git only.
    StackBase {
        branches: Vec<String>,
    },
    /// Which service hosts this repository, and what it can do. Sends no request.
    HostInfo,
    GhPullRequests {
        #[serde(default)]
        state: Option<String>,
        #[serde(default)]
        search: Option<String>,
        #[serde(default)]
        sort: Option<String>,
        #[serde(default)]
        after: Option<String>,
    },
    GhPullRequestDetail {
        number: u64,
    },
    GhPullRequestDiff {
        number: u64,
    },
    GhPullRequestCheckout {
        number: u64,
    },
    GhPullRequestCreate {
        title: String,
        #[serde(default)]
        body: String,
        #[serde(default)]
        base: Option<String>,
        #[serde(default)]
        draft: bool,
    },
    GhPullRequestComment {
        number: u64,
        body: String,
    },
    GhPullRequestReview {
        number: u64,
        event: String,
        #[serde(default)]
        body: String,
        /// Comments on lines, sent together with the review.
        #[serde(default)]
        comments: Vec<reviews::LineComment>,
        /// The commit these lines were read at.
        #[serde(default, rename = "headOid")]
        head_oid: Option<String>,
    },
    /// Conversations about lines of a pull request.
    GhPullRequestThreads {
        number: u64,
    },
    GhPullRequestThreadReply {
        #[serde(rename = "threadId")]
        thread_id: String,
        body: String,
    },
    GhPullRequestThreadResolve {
        #[serde(rename = "threadId")]
        thread_id: String,
        resolved: bool,
    },
    /// The end of the log of a failed job.
    GhCheckLog {
        job: u64,
    },
    /// Runs the failed jobs of a workflow run again.
    GhCheckRerun {
        run: u64,
    },
    GhPullRequestState {
        number: u64,
        state: String,
    },
    /// Points a pull request at another branch, for example once the one below it was merged.
    GhPullRequestBase {
        number: u64,
        base: String,
    },
    GhPullRequestMerge {
        number: u64,
        method: String,
        /// The commit the user reviewed. GitHub refuses if the head moved.
        #[serde(rename = "headOid")]
        head_oid: String,
        confirmed: bool,
        /// Leaves coding agents out of the credits of a squashed commit.
        #[serde(default, rename = "withoutAgents")]
        without_agents: bool,
    },
    GhIssues {
        #[serde(default)]
        state: Option<String>,
        #[serde(default)]
        search: Option<String>,
        #[serde(default)]
        sort: Option<String>,
        #[serde(default)]
        after: Option<String>,
    },
    GhIssueDetail {
        number: u64,
    },
    GhIssueMeta,
    GhAccounts,
    /// No account means the GitHub CLI's active one.
    GhChooseAccount {
        #[serde(default)]
        account: Option<accounts::Account>,
    },
    GhIssueComment {
        number: u64,
        body: String,
    },
    GhIssueCreate {
        title: String,
        #[serde(default)]
        body: String,
        #[serde(default)]
        labels: Vec<String>,
    },
    GhIssueEdit {
        number: u64,
        title: String,
        #[serde(default)]
        body: String,
    },
    GhIssueState {
        number: u64,
        state: String,
    },
    GhIssueLabels {
        number: u64,
        #[serde(default)]
        add: Vec<String>,
        #[serde(default)]
        remove: Vec<String>,
    },
    GhIssueAssignees {
        number: u64,
        #[serde(default)]
        add: Vec<String>,
        #[serde(default)]
        remove: Vec<String>,
    },
    GhIssueReaction {
        #[serde(rename = "subjectId")]
        subject_id: String,
        content: String,
        #[serde(default)]
        remove: bool,
    },
    Init,
}

impl GitAction {
    /// Whether the request can change the index, the working tree or branches.
    /// Everything else may run while an agent is working.
    fn changes_workspace(&self) -> bool {
        !matches!(
            self,
            Self::History
                | Self::CommitDiff { .. }
                | Self::BranchCompare { .. }
                | Self::GhAccounts
                | Self::GhChooseAccount { .. }
                | Self::WorktreeStatus
                | Self::CurrentBranch
                | Self::BranchInfo
                | Self::SyncToken
                // Writes only remote-tracking refs, never the user's branches.
                | Self::AutoFetch
                | Self::HostInfo
                | Self::Templates { .. }
                | Self::StackBase { .. }
        ) && !self.github_only()
    }

    // These actions never change the local checkout, including remote writes.
    fn github_only(&self) -> bool {
        matches!(
            self,
            Self::GhPullRequests { .. }
                | Self::GhPullRequestDetail { .. }
                | Self::GhPullRequestDiff { .. }
                | Self::GhPullRequestComment { .. }
                | Self::GhPullRequestReview { .. }
                | Self::GhPullRequestThreads { .. }
                | Self::GhPullRequestThreadReply { .. }
                | Self::GhPullRequestThreadResolve { .. }
                | Self::GhCheckLog { .. }
                | Self::GhCheckRerun { .. }
                | Self::GhPullRequestState { .. }
                | Self::GhPullRequestBase { .. }
                | Self::GhPullRequestMerge { .. }
                | Self::GhIssues { .. }
                | Self::GhIssueDetail { .. }
                | Self::GhIssueMeta
                | Self::GhIssueComment { .. }
                | Self::GhIssueCreate { .. }
                | Self::GhIssueEdit { .. }
                | Self::GhIssueState { .. }
                | Self::GhIssueLabels { .. }
                | Self::GhIssueAssignees { .. }
                | Self::GhIssueReaction { .. }
        )
    }

    fn uses_github(&self) -> bool {
        self.github_only()
            || matches!(self, Self::GhAccounts)
            || matches!(self, Self::GhPullRequestCheckout { .. } | Self::GhPullRequestCreate { .. })
    }

    fn enforce_github_mode(&self, offline: bool) -> Result<(), String> {
        if offline && self.uses_github() {
            return Err("Offline mode is on. Turn it off to reach the repository host.".into());
        }
        Ok(())
    }
}

fn validate_branch_name(name: &str) -> Result<(), String> {
    if name.len() > 240 || name.starts_with('-') || name.trim().is_empty() || name.contains('\0') {
        return Err("Invalid branch name.".into());
    }
    Ok(())
}

fn validate_remote_name(remote: &str) -> Result<(), String> {
    if remote.is_empty()
        || remote.len() > 120
        || remote.starts_with('-')
        || !remote
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/'))
    {
        return Err("Invalid remote name.".into());
    }
    Ok(())
}

fn validate_commit_id(id: &str) -> Result<(), String> {
    if id.len() < 4 || id.len() > 64 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid commit identifier.".into());
    }
    Ok(())
}

mod accounts;
mod auto_pull;
pub(crate) mod forge;
mod github;
mod reviews;
mod templates;
pub mod thread_moves;

/// The GitHub CLI. An app started from the desktop often has a shorter search path
/// than a terminal, so the usual install folders are searched too.
fn gh_program() -> Option<std::path::PathBuf> {
    use std::time::{Duration, Instant};
    static CACHE: std::sync::Mutex<Option<(Instant, Option<std::path::PathBuf>)>> = std::sync::Mutex::new(None);
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, found)) = &*cache {
        if at.elapsed() < Duration::from_secs(60) {
            return found.clone();
        }
    }
    let found = crate::provider_hub::process::resolve_binary(Some("gh"), "");
    *cache = Some((Instant::now(), found.clone()));
    found
}

fn gh_available() -> bool {
    gh_program().is_some()
}

async fn run_gh(root: &str, args: &[&str]) -> Result<String, String> {
    run_gh_with_options(root, args, None, 200_000).await
}

async fn run_gh_with_options(
    root: &str,
    args: &[&str],
    stdin_bytes: Option<&[u8]>,
    max_chars: usize,
) -> Result<String, String> {
    use std::process::Stdio;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let Some(program) = gh_program() else {
        return Err("GitHub CLI (gh) is not installed or not on PATH.".into());
    };
    let mut cmd = tokio::process::Command::new(&program);
    if let Some(path) = crate::provider_hub::process::path_with(&program) {
        cmd.env("PATH", path);
    }
    cmd.current_dir(root)
        .args(args)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(if stdin_bytes.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    if let Some((name, token)) = accounts::environment().await? {
        cmd.env_remove("GITHUB_TOKEN")
            .env_remove("GITHUB_ENTERPRISE_TOKEN")
            .env(name, token);
    }
    let operation = async {
        let mut child =
            crate::execution::managed_spawn(cmd).map_err(|e| format!("Cannot run gh: {e}"))?;
        if let Some(bytes) = stdin_bytes {
            let mut stdin = child.stdin().take().ok_or("Cannot write to gh stdin.")?;
            stdin
                .write_all(bytes)
                .await
                .map_err(|e| format!("Cannot write to gh stdin: {e}"))?;
            let _ = stdin.shutdown().await;
            drop(stdin);
        }
        let mut stdout = child.stdout().take().ok_or("Cannot read gh output.")?;
        let mut stderr = child.stderr().take().ok_or("Cannot read gh errors.")?;
        let mut out = Vec::new();
        let mut err = Vec::new();
        let (r1, r2) = tokio::join!(stdout.read_to_end(&mut out), stderr.read_to_end(&mut err));
        r1.map_err(|e| e.to_string())?;
        r2.map_err(|e| e.to_string())?;
        let status = child.wait().await.map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(String::from_utf8_lossy(&err).chars().take(2000).collect());
        }
        Ok(String::from_utf8_lossy(&out)
            .chars()
            .take(max_chars)
            .collect())
    };
    // A checkout fetches the branch; everything else is one API call.
    let limit = if args.starts_with(&["pr", "checkout"]) {
        180
    } else {
        30
    };
    tokio::time::timeout(std::time::Duration::from_secs(limit), operation)
        .await
        .map_err(|_| "GitHub CLI timed out.")?
}

async fn gh_json(root: &str, args: &[&str]) -> Result<Value, String> {
    let output = run_gh_with_options(root, args, None, 8_000_000).await?;
    serde_json::from_str(&output).map_err(|e| format!("Could not parse GitHub CLI output: {e}"))
}

fn validate_pull_number(number: u64) -> Result<String, String> {
    if number == 0 {
        return Err("Invalid pull request number.".into());
    }
    Ok(number.to_string())
}

fn validate_gh_body(body: &str, required: bool) -> Result<(), String> {
    if required && body.trim().is_empty() {
        return Err("Write a message first.".into());
    }
    if body.len() > 65_536 {
        return Err("The message is too long.".into());
    }
    Ok(())
}

fn validate_issue_state_filter(state: Option<&str>) -> Result<&'static str, String> {
    match state.unwrap_or("open").trim().to_ascii_lowercase().as_str() {
        "" | "open" => Ok("open"),
        "closed" => Ok("closed"),
        "all" => Ok("all"),
        _ => Err("Invalid issue state filter.".into()),
    }
}

fn validate_issue_number(number: u64) -> Result<String, String> {
    if number == 0 {
        return Err("Invalid issue number.".into());
    }
    Ok(number.to_string())
}

fn validate_label_name(label: &str) -> Result<String, String> {
    let trimmed = label.trim();
    if trimmed.is_empty()
        || trimmed.len() > 100
        || trimmed.starts_with('-')
        || trimmed.contains('\0')
        || trimmed.contains('\n')
        || trimmed.contains('\r')
    {
        return Err("Invalid label name.".into());
    }
    Ok(trimmed.to_string())
}

fn validate_github_login(login: &str) -> Result<String, String> {
    let trimmed = login.trim();
    if trimmed.is_empty()
        || trimmed.len() > 40
        || trimmed.starts_with('-')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("Invalid GitHub username.".into());
    }
    Ok(trimmed.to_string())
}

fn validate_reaction_content(content: &str) -> Result<&'static str, String> {
    match content.trim().to_ascii_uppercase().as_str() {
        "THUMBS_UP" => Ok("THUMBS_UP"),
        "THUMBS_DOWN" => Ok("THUMBS_DOWN"),
        "LAUGH" => Ok("LAUGH"),
        "HOORAY" => Ok("HOORAY"),
        "CONFUSED" => Ok("CONFUSED"),
        "HEART" => Ok("HEART"),
        "ROCKET" => Ok("ROCKET"),
        "EYES" => Ok("EYES"),
        _ => Err("Unsupported reaction.".into()),
    }
}

fn validate_graphql_id(id: &str) -> Result<String, String> {
    let trimmed = id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '='))
    {
        return Err("Invalid GitHub object id.".into());
    }
    Ok(trimmed.to_string())
}

fn parse_repo_host(url: &str) -> String {
    let trimmed = url.trim();
    let without_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    let host = without_scheme
        .split('/')
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("")
        .trim();
    if host.is_empty() {
        "github.com".to_string()
    } else {
        host.to_string()
    }
}

async fn run_gh_graphql(root: &str, query: &str, variables: Value) -> Result<Value, String> {
    let payload = serde_json::to_vec(&json!({
        "query": query,
        "variables": variables,
    }))
    .map_err(|e| format!("Could not encode GraphQL query: {e}"))?;
    let output = run_gh_with_options(
        root,
        &["api", "graphql", "--input", "-"],
        Some(&payload),
        1_000_000,
    )
    .await?;
    let parsed: Value = serde_json::from_str(&output)
        .map_err(|e| format!("Could not parse GitHub GraphQL output: {e}"))?;
    if let Some(errors) = parsed.get("errors").and_then(|e| e.as_array()) {
        if parsed.get("data").is_none_or(Value::is_null) {
            let msg = errors
                .iter()
                .filter_map(|e| e.get("message").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("; ");
            if !msg.is_empty() {
                return Err(msg);
            }
        }
    }
    Ok(parsed)
}

type RepoInfo = (String, String, String, String);

/// The GitHub repository of a folder. Every list and detail request needs it,
/// and it costs a round trip, so it is remembered for a few minutes.
async fn gh_repo_info(root: &str) -> Result<RepoInfo, String> {
    use std::sync::{LazyLock, Mutex};
    use std::time::{Duration, Instant};
    static KNOWN: LazyLock<Mutex<std::collections::HashMap<String, (Instant, RepoInfo)>>> =
        LazyLock::new(Default::default);
    // A changed remote must not keep answering for the old repository.
    let remotes = git(root, &["remote", "-v"]).await.unwrap_or_default();
    let key = format!("{root}\0{remotes}");
    if let Some((at, info)) = KNOWN.lock().map_err(|e| e.to_string())?.get(&key) {
        if at.elapsed() < Duration::from_secs(300) {
            return Ok(info.clone());
        }
    }
    let info = load_repo_info(root).await?;
    let mut known = KNOWN.lock().map_err(|e| e.to_string())?;
    known.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(300));
    known.insert(key, (Instant::now(), info.clone()));
    Ok(info)
}

async fn load_repo_info(root: &str) -> Result<RepoInfo, String> {
    let output = run_gh(root, &["repo", "view", "--json", "nameWithOwner,url"]).await?;
    let parsed: Value = serde_json::from_str(&output)
        .map_err(|e| format!("Could not parse GitHub repository info: {e}"))?;
    let nwo = parsed
        .get("nameWithOwner")
        .and_then(Value::as_str)
        .ok_or("Missing repository name.")?
        .to_string();
    let url = parsed
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let (owner, name) = nwo
        .split_once('/')
        .ok_or("Invalid repository identifier.")?;
    Ok((owner.to_string(), name.to_string(), nwo, url))
}

/// The user's search words, without qualifiers that would leave this
/// repository: item numbers are only meaningful inside it.
fn github_search_text(search: Option<&str>) -> Result<Option<String>, String> {
    let text = search
        .unwrap_or_default()
        .split_whitespace()
        .filter(|word| {
            let word = word.trim_start_matches(['-', '(', '"']).to_ascii_lowercase();
            !["repo:", "org:", "user:", "is:", "state:", "type:", "sort:"]
                .iter()
                .any(|qualifier| word.starts_with(qualifier))
        })
        .collect::<Vec<_>>()
        .join(" ");
    if text.len() > 200 || text.chars().any(char::is_control) {
        return Err("Use a shorter search.".into());
    }
    Ok((!text.is_empty()).then_some(text))
}

fn validate_cursor(after: Option<&str>) -> Result<Option<&str>, String> {
    match after {
        Some(cursor)
            if cursor.is_empty()
                || cursor.len() > 512
                || !cursor
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=' | '-' | '_')) =>
        {
            Err("Invalid page cursor.".into())
        }
        other => Ok(other),
    }
}

const ISSUE_FIELDS: &str = r#"id number title state stateReason url createdAt updatedAt closedAt
  author { login avatarUrl }
  assignees(first: 5) { nodes { login avatarUrl } }
  labels(first: 20) { nodes { name color description } }
  comments { totalCount }"#;
const PULL_FIELDS: &str = r#"id number title state isDraft url createdAt updatedAt additions deletions
  headRefName baseRefName isCrossRepository reviewDecision
  author { login avatarUrl }
  labels(first: 20) { nodes { name color description } }
  comments { totalCount }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }"#;

/// One page of issues or pull requests, with the totals for each state.
async fn gh_list_page(
    root: &str,
    pulls: bool,
    state: &str,
    search: Option<&str>,
    (order, direction, search_order): (&str, &str, &str),
    after: Option<&str>,
) -> Result<Value, String> {
    let (owner, name, nwo, repo_url) = gh_repo_info(root).await?;
    let (field, kind, fields) = if pulls {
        ("pullRequests", "PullRequest", PULL_FIELDS)
    } else {
        ("issues", "Issue", ISSUE_FIELDS)
    };
    let counts = if pulls {
        "open: pullRequests(states: OPEN) { totalCount } closed: pullRequests(states: CLOSED) { totalCount } merged: pullRequests(states: MERGED) { totalCount }"
    } else {
        "open: issues(states: OPEN) { totalCount } closed: issues(states: CLOSED) { totalCount }"
    };
    let mut variables = json!({ "owner": owner, "name": name, "after": after });
    let (query, page) = if let Some(text) = search {
        let filter = match (pulls, state) {
            (_, "open") => " is:open",
            (true, "closed") => " is:closed is:unmerged",
            (true, "merged") => " is:merged",
            (false, "closed") => " is:closed",
            _ => "",
        };
        let item = if pulls { "pr" } else { "issue" };
        variables["query"] = json!(format!("repo:{nwo} is:{item}{filter} sort:{search_order} {text}"));
        (
            format!(
                "query($owner: String!, $name: String!, $after: String, $query: String!) {{
  repository(owner: $owner, name: $name) {{ {counts} }}
  search(type: ISSUE, query: $query, first: 50, after: $after) {{
    pageInfo {{ hasNextPage endCursor }}
    nodes {{ ... on {kind} {{ {fields} }} }}
  }}
}}"
            ),
            "/data/search",
        )
    } else {
        variables["states"] = if state == "all" {
            Value::Null
        } else {
            json!([state.to_ascii_uppercase()])
        };
        (
            format!(
                "query($owner: String!, $name: String!, $after: String, $states: [{kind}State!]) {{
  repository(owner: $owner, name: $name) {{
    {counts}
    page: {field}(first: 50, after: $after, states: $states, orderBy: {{ field: {order}, direction: {direction} }}) {{
      pageInfo {{ hasNextPage endCursor }}
      nodes {{ {fields} }}
    }}
  }}
}}"
            ),
            "/data/repository/page",
        )
    };
    let reply = run_gh_graphql(root, &query, variables).await?;
    let page = reply
        .pointer(page)
        .filter(|value| !value.is_null())
        .ok_or("GitHub returned no list for this repository.")?;
    let items: Vec<Value> = page["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|node| node["number"].is_u64())
        .map(|node| {
            let mut item = normalize_graphql_issue_node(node, &nwo);
            if pulls {
                for key in [
                    "isDraft",
                    "additions",
                    "deletions",
                    "headRefName",
                    "isCrossRepository",
                    "baseRefName",
                    "reviewDecision",
                ] {
                    item[key] = node[key].clone();
                }
                item["checks"] = node
                    .pointer("/commits/nodes/0/commit/statusCheckRollup/state")
                    .cloned()
                    .unwrap_or(Value::Null);
            }
            item
        })
        .collect();
    let total = |state: &str| reply.pointer(&format!("/data/repository/{state}/totalCount")).cloned();
    let next = (page["pageInfo"]["hasNextPage"] == true).then(|| page["pageInfo"]["endCursor"].clone());
    Ok(json!({
        field: items,
        "next": next,
        "counts": { "open": total("open"), "closed": total("closed"), "merged": total("merged") },
        "repo": { "nameWithOwner": nwo, "url": repo_url, "host": parse_repo_host(&repo_url) },
    }))
}

/// A list from GraphQL, or from the plain `gh` listing when that is refused
/// (an older GitHub Enterprise server, or a token with fewer scopes).
async fn gh_list(
    root: &str,
    pulls: bool,
    state: &str,
    search: Option<String>,
    sort: Option<String>,
    after: Option<String>,
) -> Result<Value, String> {
    let sort = match sort.as_deref().unwrap_or("updated") {
        "updated" => ("UPDATED_AT", "DESC", "updated-desc"),
        "newest" => ("CREATED_AT", "DESC", "created-desc"),
        "oldest" => ("CREATED_AT", "ASC", "created-asc"),
        _ => return Err("Invalid sort order.".into()),
    };
    let search = github_search_text(search.as_deref())?;
    let after = validate_cursor(after.as_deref())?;
    let error = match gh_list_page(root, pulls, state, search.as_deref(), sort, after).await {
        Ok(page) => return Ok(page),
        Err(error) => error,
    };
    if after.is_some() {
        return Err(error);
    }
    let (command, key, fields) = if pulls {
        ("pr", "pullRequests", "number,title,state,url,headRefName,baseRefName,isCrossRepository,author,labels,updatedAt,createdAt,additions,deletions,isDraft,reviewDecision")
    } else {
        ("issue", "issues", "number,title,state,url,author,labels,assignees,updatedAt,createdAt")
    };
    let mut args = vec![command, "list", "--state", state, "--limit", "100", "--json", fields];
    if let Some(text) = &search {
        args.extend(["--search", text]);
    }
    Ok(json!({ key: gh_json(root, &args).await? }))
}

/// Changes when HEAD, the index, a changed file, the upstream position or the
/// stash does, with the current branch name. It must be cheap: open panels ask
/// every few seconds.
async fn sync_token(root: &str) -> Result<(String, String,bool), String> {
    use sha2::{Digest, Sha256};
    let (status,cut,digest) = match git_capture(
        root,
        &[
            // Never take index.lock: an agent may be running Git right now.
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "--branch",
            "--show-stash",
            "-z",
            "--untracked-files=all",
        ], &[],true
    )
    .await
    {
        Ok(status) => status,
        Err(error) if error.contains("not a git repository") => return Ok(("none".into(), String::new(),false)),
        Err(error) => return Err(error),
    };
    let branch = status
        .split('\0')
        .find_map(|record| record.strip_prefix("# branch.head "))
        .unwrap_or_default()
        .to_string();
    let mut hash = Sha256::new();
    hash.update(digest);
    let incomplete=cut||status.split_inclusive('\0').nth(2000).is_some();
    // Clean checkouts need neither a second Git process nor filesystem reads.
    let paths = sync_paths(&status);
    if !paths.is_empty() {
        let top = cached_git_toplevel(root).await?;
        hash = tokio::task::spawn_blocking(move || {
            let top = std::path::Path::new(top.trim_end_matches('\n'));
            for path in paths {
                if let Ok(meta) = std::fs::symlink_metadata(top.join(path)) {
                    hash.update(meta.len().to_le_bytes());
                    if let Some(age) = meta
                        .modified()
                        .ok()
                        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    {
                        hash.update(age.as_nanos().to_le_bytes());
                    }
                }
            }
            hash
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    Ok((format!("{:x}", hash.finalize()), branch,incomplete))
}

// Only complete NUL-terminated paths are safe to use from bounded output.
fn sync_paths(status: &str) -> Vec<String> {
    let mut paths = Vec::new();
    let mut records = status.split_inclusive('\0').take(2000);
    while let Some(raw) = records.next() {
        let Some(record) = raw.strip_suffix('\0') else { break };
        let fields = match record.as_bytes().first() {
            Some(b'1') => 9,
            Some(b'2') => {
                // The rename source is a literal name, possibly starting with "? ".
                records.next();
                10
            }
            Some(b'u') => 11,
            Some(b'?') => 2,
            _ => continue,
        };
        if let Some(path) = record.splitn(fields, ' ').nth(fields - 1) {
            paths.push(path.to_owned());
        }
    }
    paths
}

fn normalize_graphql_issue_node(node: &Value, repo_name: &str) -> Value {
    let labels = node
        .pointer("/labels/nodes")
        .and_then(Value::as_array).cloned()
        .unwrap_or_default();
    let assignees = node
        .pointer("/assignees/nodes")
        .and_then(Value::as_array).cloned()
        .unwrap_or_default();
    let comments_count = node
        .pointer("/comments/totalCount")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    json!({
        "id": node.get("id").cloned().unwrap_or(Value::Null),
        "number": node.get("number").cloned().unwrap_or(Value::Null),
        "title": node.get("title").cloned().unwrap_or(Value::Null),
        "state": node.get("state").cloned().unwrap_or(Value::Null),
        "stateReason": node.get("stateReason").cloned().unwrap_or(Value::Null),
        "url": node.get("url").cloned().unwrap_or(Value::Null),
        "createdAt": node.get("createdAt").cloned().unwrap_or(Value::Null),
        "updatedAt": node.get("updatedAt").cloned().unwrap_or(Value::Null),
        "closedAt": node.get("closedAt").cloned().unwrap_or(Value::Null),
        "author": node.get("author").cloned().unwrap_or(Value::Null),
        "assignees": assignees,
        "labels": labels,
        "commentsCount": comments_count,
        "repo": repo_name,
    })
}

fn normalize_graphql_reactions(groups: Option<&Value>) -> Vec<Value> {
    groups
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|g| {
                    let count = g
                        .pointer("/reactors/totalCount")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    let viewer_has = g
                        .get("viewerHasReacted")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    if count == 0 && !viewer_has {
                        return None;
                    }
                    Some(json!({
                        "content": g.get("content").cloned().unwrap_or(Value::Null),
                        "count": count,
                        "viewerHasReacted": viewer_has,
                    }))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn normalize_graphql_timeline_item(node: &Value) -> Option<Value> {
    let kind = node.get("__typename").and_then(Value::as_str)?;
    let actor = node.get("actor").cloned().unwrap_or(Value::Null);
    let created_at = node.get("createdAt").cloned().unwrap_or(Value::Null);
    match kind {
        "LabeledEvent" => Some(json!({
            "kind": "labeled",
            "actor": actor,
            "createdAt": created_at,
            "label": node.get("label").cloned().unwrap_or(Value::Null),
        })),
        "UnlabeledEvent" => Some(json!({
            "kind": "unlabeled",
            "actor": actor,
            "createdAt": created_at,
            "label": node.get("label").cloned().unwrap_or(Value::Null),
        })),
        "AssignedEvent" => Some(json!({
            "kind": "assigned",
            "actor": actor,
            "createdAt": created_at,
            "assignee": node.get("assignee").cloned().unwrap_or(Value::Null),
        })),
        "UnassignedEvent" => Some(json!({
            "kind": "unassigned",
            "actor": actor,
            "createdAt": created_at,
            "assignee": node.get("assignee").cloned().unwrap_or(Value::Null),
        })),
        "ClosedEvent" => Some(json!({
            "kind": "closed",
            "actor": actor,
            "createdAt": created_at,
            "stateReason": node.get("stateReason").cloned().unwrap_or(Value::Null),
        })),
        "ReopenedEvent" => Some(json!({
            "kind": "reopened",
            "actor": actor,
            "createdAt": created_at,
        })),
        "RenamedTitleEvent" => Some(json!({
            "kind": "renamed",
            "actor": actor,
            "createdAt": created_at,
            "previousTitle": node.get("previousTitle").cloned().unwrap_or(Value::Null),
            "currentTitle": node.get("currentTitle").cloned().unwrap_or(Value::Null),
        })),
        "MilestonedEvent" => Some(json!({
            "kind": "milestoned",
            "actor": actor,
            "createdAt": created_at,
            "milestone": node.get("milestoneTitle").cloned().unwrap_or(Value::Null),
        })),
        "DemilestonedEvent" => Some(json!({
            "kind": "demilestoned",
            "actor": actor,
            "createdAt": created_at,
            "milestone": node.get("milestoneTitle").cloned().unwrap_or(Value::Null),
        })),
        "CrossReferencedEvent" => {
            let source = node.get("source")?;
            let repo_name = source
                .pointer("/repository/nameWithOwner")
                .and_then(Value::as_str)
                .unwrap_or("");
            Some(json!({
                "kind": "crossReferenced",
                "actor": actor,
                "createdAt": created_at,
                "refRepo": repo_name,
                "refNumber": source.get("number").cloned().unwrap_or(Value::Null),
                "refTitle": source.get("title").cloned().unwrap_or(Value::Null),
                "refUrl": source.get("url").cloned().unwrap_or(Value::Null),
                "refType": source.get("__typename").cloned().unwrap_or(Value::Null),
            }))
        }
        "ReferencedEvent" => {
            let commit_msg = node
                .pointer("/commit/messageHeadline")
                .and_then(Value::as_str)
                .unwrap_or("");
            let commit_oid = node
                .pointer("/commit/abbreviatedOid")
                .and_then(Value::as_str)
                .unwrap_or("");
            let commit_url = node
                .pointer("/commit/url")
                .and_then(Value::as_str)
                .unwrap_or("");
            Some(json!({
                "kind": "referenced",
                "actor": actor,
                "createdAt": created_at,
                "refTitle": commit_msg,
                "refNumber": commit_oid,
                "refUrl": commit_url,
            }))
        }
        _ => None,
    }
}

/// The closest of these branches that the current one contains.
async fn stack_base(root: &str, branches: &[String]) -> Result<Value, String> {
    let current = git(root, &["branch", "--show-current"]).await?;
    let mut best: Option<(u64, &String)> = None;
    for name in branches.iter().filter(|name| name.as_str() != current.trim()).take(60) {
        if validate_branch_name(name).is_err() {
            continue;
        }
        for reference in [format!("refs/heads/{name}"), format!("refs/remotes/origin/{name}")] {
            if git(root, &["merge-base", "--is-ancestor", &reference, "HEAD"]).await.is_err() {
                continue;
            }
            let ahead = git(root, &["rev-list", "--count", &format!("{reference}..HEAD")]).await?;
            let ahead = ahead.trim().parse::<u64>().unwrap_or(u64::MAX);
            // A branch without commits of its own is not on top of anything.
            if ahead > 0 && best.is_none_or(|(least, _)| ahead < least) {
                best = Some((ahead, name));
            }
            break;
        }
    }
    Ok(json!({ "branch": best.map(|(_, name)| name) }))
}

/// Committed work only. Uncommitted edits belong to the Changes view.
async fn branch_compare(root: &str, base: Option<String>) -> Result<Value, String> {
    let refs = git(
        root,
        &[
            "for-each-ref",
            "--format=%(refname:short)%00%(symref)",
            "refs/heads",
            "refs/remotes",
        ],
    )
    .await?;
    let current = git(root, &["branch", "--show-current"]).await?;
    let current = current.trim();
    let bases: Vec<&str> = refs
        .lines()
        .filter_map(|line| line.split_once('\0'))
        // origin/HEAD only points at another entry.
        .filter(|(name, target)| target.is_empty() && *name != current)
        .map(|(name, _)| name)
        .collect();
    let default = git(root, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
        .await
        .unwrap_or_default();
    let base = match &base {
        Some(name) => bases
            .iter()
            .find(|known| *known == name)
            .copied()
            .ok_or("That branch no longer exists.")?,
        None => match [default.trim(), "main", "master"]
            .into_iter()
            .find(|name| bases.contains(name))
            .or(bases.first().copied())
        {
            Some(name) => name,
            None => return Ok(json!({"bases": [], "commits": 0, "diff": ""})),
        },
    };
    let start = git(root, &["merge-base", base, "HEAD"])
        .await
        .map_err(|_| format!("This branch shares no history with {base}."))?;
    let range = format!("{}..HEAD", start.trim());
    let commits = git(root, &["rev-list", "--count", &range]).await?;
    let (diff, truncated, _) = git_capture(
        root,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--find-renames",
            &range,
            "--",
        ],
        &[],
        false,
    )
    .await?;
    Ok(json!({
        "base": base,
        "bases": bases,
        "mergeBase": start.trim(),
        "commits": commits.trim().parse::<u64>().unwrap_or(0),
        "diff": diff,
        "truncated": truncated,
    }))
}

pub(crate) fn parse_worktrees(output: &str) -> Vec<Value> {
    let mut result = Vec::new();
    for (idx, block) in output.split("\n\n").enumerate() {
        let block = block.trim();
        if block.is_empty() {
            continue;
        }
        let mut path = String::new();
        let mut head = String::new();
        let mut branch = String::new();
        let mut bare = false;
        let mut detached = false;
        let mut locked = false;
        let mut prunable = false;
        for line in block.lines() {
            if let Some(p) = line.strip_prefix("worktree ") {
                path = p.trim().to_string();
            } else if let Some(h) = line.strip_prefix("HEAD ") {
                head = h.trim().to_string();
            } else if let Some(b) = line.strip_prefix("branch ") {
                let raw = b.trim();
                branch = raw.strip_prefix("refs/heads/").unwrap_or(raw).to_string();
            } else if line == "bare" {
                bare = true;
            } else if line == "detached" {
                detached = true;
            } else if line == "locked" || line.starts_with("locked ") {
                locked = true;
            } else if line == "prunable" || line.starts_with("prunable ") {
                prunable = true;
            }
        }
        if !path.is_empty() {
            result.push(json!({
                "path": path,
                "head": head,
                "branch": branch,
                "bare": bare,
                "detached": detached,
                "locked": locked,
                "prunable": prunable,
                "main": idx == 0,
            }));
        }
    }
    result
}

fn parse_remotes(output: &str) -> Vec<Value> {
    let mut seen = std::collections::BTreeMap::<String, String>::new();
    for line in output.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 2 {
            seen.entry(parts[0].to_string())
                .or_insert_with(|| parts[1].to_string());
        }
    }
    seen.into_iter()
        .map(|(name, url)| json!({ "name": name, "url": url }))
        .collect()
}

fn parse_stashes(output: &str) -> Vec<Value> {
    output
        .lines()
        .enumerate()
        .filter_map(|(index, line)| {
            let mut parts = line.splitn(2, '\0');
            let ref_name = parts.next()?.trim();
            let message = parts.next()?.trim();
            if ref_name.is_empty() {
                return None;
            }
            Some(json!({
                "index": index,
                "refName": ref_name,
                "message": message,
            }))
        })
        .collect()
}

pub(crate) fn git_paths(paths: &[String]) -> Result<(), String> {
    if paths.is_empty() || paths.len() > 200 {
        return Err("Select between 1 and 200 files.".into());
    }
    for path in paths {
        if path.is_empty()
            || path.len() > 4096
            || path.contains('\0')
            || path.contains('\\')
            || std::path::Path::new(path)
                .components()
                .any(|part| !matches!(part, std::path::Component::Normal(_)))
            || path
                .split('/')
                .any(|part| part.eq_ignore_ascii_case(".git"))
        {
            return Err("Git paths must name files inside the workspace.".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn workspace_git_action(
    state: tauri::State<'_, crate::AppState>,
    root: String,
    request: GitAction,
    tracker: Option<String>,
) -> Result<Value, String> {
    let _guard = if request.changes_workspace() {
        Some(
            state
                .operation
                .try_lock()
                .map_err(|_| "An agent is working. Try again when it finishes.")?,
        )
    } else {
        None
    };
    let root = bound_root(&state, &root)?;
    // Initial loads and manual refreshes bypass the frontend sync timer.
    if request.uses_github() || matches!(request, GitAction::AutoFetch) {
        let offline = state.database()?.setting::<bool>("offline_mode")?;
        if offline && matches!(request, GitAction::AutoFetch) {
            return Ok(json!({ "fetched": false }));
        }
        request.enforce_github_mode(offline)?;
    }
    if request.uses_github() && !matches!(request, GitAction::GhAccounts) || matches!(request, GitAction::HostInfo) {
        let access = forge::connections::Access::new(&*state.database()?, state.vault.clone())?;
        if matches!(request, GitAction::HostInfo) {
            return forge::info(&access, &root).await;
        }
        if let Some(cx) = forge::open(&access, &root, tracker.as_deref()).await? {
            return forge::run(&cx, request).await;
        }
    }
    // A conversation may be filed in the worktree being removed.
    const OWNER: &str = "settings";
    let reserved = match &request {
        GitAction::WorktreeRemove {
            path,
            confirmed: true,
            ..
        } => {
            let target = std::path::Path::new(&root).join(path.trim());
            if target.is_dir() {
                reserve_worktree_removal(&*state.database()?, &target, OWNER)?;
                Some(
                    resolve_workspace_path(&target)
                        .to_string_lossy()
                        .into_owned(),
                )
            } else {
                None
            }
        }
        _ => None,
    };
    let account = match &request {
        GitAction::GhChooseAccount { account } => {
            accounts::choose(&*state.database()?, &root, account.clone())?;
            return Ok(json!({"chosen": account}));
        }
        GitAction::GhAccounts => {
            let chosen = accounts::chosen(&*state.database()?, &root)?;
            // The CLI fails when any saved account expired, but still lists all.
            let status = match run_gh(&root, &["auth", "status"]).await {
                Ok(text) | Err(text) => text,
            };
            return Ok(json!({"accounts": accounts::parse(&status), "chosen": chosen}));
        }
        request if request.uses_github() => accounts::chosen(&*state.database()?, &root)?,
        _ => None,
    };
    let result = accounts::scope(account, perform_git_action(&root, request)).await;
    if let Some(path) = reserved {
        release_worktree_removal(&*state.database()?, &path, OWNER)?;
    }
    result
}

pub(crate) async fn perform_git_action(root: &str, request: GitAction) -> Result<Value, String> {
    let stage = matches!(&request, GitAction::Stage { .. });
    let amend = matches!(&request, GitAction::CommitAmend { .. });
    match request {
        GitAction::Stage { paths } | GitAction::Unstage { paths } => {
            git_paths(&paths)?;
            // No shell interpolation, glob expansion, force flags or resets
            // of the working tree. Deletions are staged through git add too.
            let has_head = git(root, &["rev-parse", "--verify", "HEAD"]).await.is_ok();
            let mut args = if stage {
                vec!["add", "--"]
            } else if has_head {
                vec!["restore", "--staged", "--"]
            } else {
                vec!["rm", "--cached", "--ignore-unmatch", "--"]
            };
            args.extend(paths.iter().map(String::as_str));
            git(root, &args).await?;
        }
        GitAction::StageAll => {
            git(root, &["add", "-A", "--", "."]).await?;
        }
        GitAction::UnstageAll => {
            let has_head = git(root, &["rev-parse", "--verify", "HEAD"]).await.is_ok();
            if has_head {
                git(root, &["restore", "--staged", "--", "."]).await?;
            } else {
                git(
                    root,
                    &["rm", "-r", "--cached", "--ignore-unmatch", "--", "."],
                )
                .await?;
            }
        }
        GitAction::Discard { paths, confirmed } => {
            if !confirmed {
                return Err("Confirm discarding working-tree changes first.".into());
            }
            git_paths(&paths)?;
            let mut args = vec!["restore", "--worktree", "--"];
            args.extend(paths.iter().map(String::as_str));
            git(root, &args).await?;
        }
        GitAction::Commit {
            message,
            expected_tree,
            confirmed,
        }
        | GitAction::CommitAmend {
            message,
            expected_tree,
            confirmed,
        } => {
            if !confirmed {
                return Err("Review the staged changes and confirm the commit first.".into());
            }
            if message.trim().is_empty() || message.len() > 10000 || message.contains('\0') {
                return Err("Commit message must contain 1–10000 bytes.".into());
            }
            let repository = git(root, &["rev-parse", "--show-toplevel"]).await?;
            if dunce::canonicalize(root).map_err(|e| e.to_string())?
                != dunce::canonicalize(repository.trim()).map_err(|e| e.to_string())?
            {
                return Err(
                    "Open the repository root to review all staged changes before committing."
                        .into(),
                );
            }
            let current_tree = git(root, &["write-tree"]).await?;
            if expected_tree.is_empty() || current_tree.trim() != expected_tree {
                return Err(
                    "Staged changes changed since review. Refresh and confirm again.".into(),
                );
            }
            if amend {
                if git(root, &["rev-parse", "--verify", "HEAD"]).await.is_err() {
                    return Err("Cannot amend before creating an initial commit.".into());
                }
                git(root, &["commit", "--amend", "-m", message.trim()]).await?;
            } else {
                git(root, &["commit", "-m", message.trim()]).await?;
            }
        }
        GitAction::CreateBranch { name } => {
            validate_branch_name(&name)?;
            git(root, &["check-ref-format", "--branch", &name]).await?;
            git(root, &["branch", &name]).await?;
        }
        GitAction::CreateAndSwitchBranch { name } => {
            validate_branch_name(&name)?;
            git(root, &["check-ref-format", "--branch", &name]).await?;
            git(root, &["switch", "-c", &name]).await?;
        }
        GitAction::DeleteBranch { name, confirmed } => {
            if !confirmed {
                return Err("Confirm branch deletion first.".into());
            }
            validate_branch_name(&name)?;
            git(root, &["check-ref-format", "--branch", &name]).await?;
            git(root, &["branch", "-d", &name]).await?;
        }
        GitAction::History => {
            if git(root, &["rev-parse", "--verify", "HEAD"]).await.is_err() {
                return Ok(json!({"entries":[]}));
            }
            let log = git(
                root,
                &["log", "-50", "--format=%H%x00%h%x00%an%x00%aI%x00%s"],
            )
            .await?;
            let entries = log.lines().filter_map(|line| {
                let fields: Vec<_> = line.splitn(5, '\0').collect();
                (fields.len() == 5).then(|| json!({"id":fields[0], "shortId":fields[1], "author":fields[2], "date":fields[3], "subject":fields[4]}))
            }).collect::<Vec<_>>();
            return Ok(json!({"entries":entries}));
        }
        GitAction::CommitDiff { id } => {
            validate_commit_id(&id)?;
            let meta = git(
                root,
                &["show", "-s", "--format=%H%x00%h%x00%an%x00%aI%x00%s", &id],
            )
            .await?;
            let fields: Vec<_> = meta.trim_end_matches('\n').splitn(5, '\0').collect();
            let diff = git(
                root,
                &[
                    "show",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-color",
                    "--format=",
                    "--stat",
                    "-p",
                    &id,
                ],
            )
            .await?;
            return Ok(json!({
                "id": fields.first().copied().unwrap_or(&id),
                "shortId": fields.get(1).copied().unwrap_or(&id),
                "author": fields.get(2).copied().unwrap_or(""),
                "date": fields.get(3).copied().unwrap_or(""),
                "subject": fields.get(4).copied().unwrap_or(""),
                "truncated": diff.chars().count() >= 200_000,
                "diff": diff.chars().take(200_000).collect::<String>(),
            }));
        }
        GitAction::BranchCompare { base } => return branch_compare(root, base).await,
        GitAction::StashPush {
            message,
            include_untracked,
        } => {
            let mut args = vec!["stash", "push"];
            if include_untracked {
                args.push("-u");
            }
            let trimmed = message.as_deref().map(str::trim).filter(|s| !s.is_empty());
            if let Some(msg) = trimmed {
                if msg.len() > 240 || msg.contains('\0') {
                    return Err("Stash message must be 1–240 characters.".into());
                }
                args.push("-m");
                args.push(msg);
            }
            git(root, &args).await?;
        }
        GitAction::StashApply { index } => {
            let ref_name = format!("stash@{{{index}}}");
            git(root, &["stash", "apply", &ref_name]).await?;
        }
        GitAction::StashPop { index } => {
            let ref_name = format!("stash@{{{index}}}");
            git(root, &["stash", "pop", &ref_name]).await?;
        }
        GitAction::StashDrop { index, confirmed } => {
            if !confirmed {
                return Err("Confirm dropping the stash entry first.".into());
            }
            let ref_name = format!("stash@{{{index}}}");
            git(root, &["stash", "drop", &ref_name]).await?;
        }
        GitAction::Fetch { remote } => {
            if let Some(ref r) = remote {
                validate_remote_name(r)?;
                git(root, &["fetch", "--prune", r]).await?;
            } else {
                git(root, &["fetch", "--prune", "--all"]).await?;
            }
        }
        GitAction::Pull { remote, branch } => {
            let mut args = vec!["pull", "--ff-only"];
            if let Some(ref r) = remote {
                validate_remote_name(r)?;
                args.push(r);
                if let Some(ref b) = branch {
                    validate_branch_name(b)?;
                    args.push(b);
                }
            }
            git(root, &args).await?;
        }
        GitAction::Push {
            remote,
            branch,
            set_upstream,
        } => {
            let mut args = vec!["push"];
            if set_upstream {
                args.push("-u");
            }
            if let Some(ref r) = remote {
                validate_remote_name(r)?;
                args.push(r);
                if let Some(ref b) = branch {
                    validate_branch_name(b)?;
                    args.push(b);
                }
            }
            git(root, &args).await?;
        }
        GitAction::SetIdentity { name, email } => {
            let name = name.trim();
            let email = email.trim();
            if name.is_empty()
                || name.len() > 200
                || name.contains('\0')
                || name.contains('\n')
                || email.is_empty()
                || email.len() > 200
                || email.contains('\0')
                || email.contains('\n')
            {
                return Err("Provide a valid Git user name and email.".into());
            }
            git(root, &["config", "--local", "user.name", name]).await?;
            git(root, &["config", "--local", "user.email", email]).await?;
        }
        GitAction::WorktreeAdd {
            path,
            branch,
            create_branch,
            base,
        } => {
            let trimmed_path = path.trim();
            if trimmed_path.is_empty()
                || trimmed_path.len() > 1024
                || trimmed_path.starts_with('-')
                || trimmed_path.contains('\0')
            {
                return Err("Invalid worktree path.".into());
            }
            validate_branch_name(&branch)?;
            git(root, &["check-ref-format", "--branch", &branch]).await?;
            if create_branch {
                let mut args = vec!["worktree", "add", "-b", &branch, trimmed_path];
                if let Some(base) = base.as_deref().map(str::trim).filter(|b| !b.is_empty()) {
                    validate_branch_name(base)?;
                    args.push(base);
                }
                git(root, &args).await?;
            } else {
                git(root, &["worktree", "add", trimmed_path, &branch]).await?;
            }
        }
        GitAction::WorktreeRemove {
            path,
            confirmed,
            force,
        } => {
            if !confirmed {
                return Err("Confirm worktree removal first.".into());
            }
            let trimmed_path = path.trim();
            if trimmed_path.is_empty()
                || trimmed_path.starts_with('-')
                || trimmed_path.contains('\0')
            {
                return Err("Invalid worktree path.".into());
            }
            let existing = parse_worktrees(&git(root, &["worktree", "list", "--porcelain"]).await?);
            let target_canon = dunce::canonicalize(trimmed_path).ok();
            let matched = existing.iter().find(|entry| {
                let p = entry["path"].as_str().unwrap_or("");
                p == trimmed_path
                    || target_canon
                        .as_ref()
                        .zip(dunce::canonicalize(p).ok().as_ref())
                        .is_some_and(|(a, b)| a == b)
            });
            let Some(entry) = matched else {
                return Err("Worktree path is not registered with this repository.".into());
            };
            if entry["main"].as_bool() == Some(true) {
                return Err("Cannot remove the main repository worktree.".into());
            }
            if entry["locked"].as_bool() == Some(true) {
                return Err("This worktree is locked. Unlock it before removing it.".into());
            }
            if force {
                git(root, &["worktree", "remove", "--force", trimmed_path]).await?;
            } else {
                git(root, &["worktree", "remove", trimmed_path]).await?;
            }
        }
        GitAction::WorktreeStatus => {
            let entries = parse_worktrees(&git(root, &["worktree", "list", "--porcelain"]).await?);
            let mut result = Vec::new();
            for entry in entries.iter().take(40) {
                let path = entry["path"].as_str().unwrap_or("");
                if entry["bare"] == true || entry["prunable"] == true {
                    continue;
                }
                // A failure is unknown, never "clean".
                let changed = git(path, &["status", "--porcelain", "--untracked-files=normal"])
                    .await
                    .ok()
                    .map(|out| out.lines().count());
                let commit = git(path, &["log", "-1", "--format=%s%x00%cI"])
                    .await
                    .unwrap_or_default();
                let (subject, date) = commit.trim().split_once('\0').unwrap_or(("", ""));
                result.push(json!({
                    "path": path, "changed": changed, "subject": subject, "date": date,
                }));
            }
            return Ok(json!({ "worktrees": result }));
        }
        GitAction::WorktreePrune => {
            git(root, &["worktree", "prune"]).await?;
        }
        GitAction::CurrentBranch => {
            let branch = current_branch(root).await?;
            return Ok(json!({ "branch": branch }));
        }
        GitAction::BranchInfo => {
            let (branch,branches,upstream)=branch_info(root).await?;
            return Ok(json!({"repository":true,"branch":branch,"branches":branches,"upstream":upstream}));
        }
        GitAction::SyncToken => {
            let (token, branch,incomplete) = sync_token(root).await?;
            return Ok(json!({ "token": token, "branch": branch,"incomplete":incomplete }));
        }
        GitAction::AutoFetch => {
            if git(root, &["remote"]).await?.trim().is_empty() {
                return Ok(json!({ "fetched": false }));
            }
            git_with_env(root, &["fetch", "--quiet"], UNATTENDED).await?;
            return Ok(json!({ "fetched": true }));
        }
        GitAction::AutoPull => return auto_pull::run(root).await,
        GitAction::StackBase { branches } => return stack_base(root, &branches).await,
        GitAction::Templates { pulls } => return templates::find(root, pulls),
        request if request.uses_github() => return github::dispatch(root,request).await,
        GitAction::Init => {
            if git(root, &["rev-parse", "--is-inside-work-tree"])
                .await
                .ok()
                .is_none_or(|value| value.trim() != "true")
            {
                git(root, &["init"]).await?;
            }
        }
        _ => return Err("Unsupported Git action.".into()),
    }
    inspect_git(root, None).await
}

fn status_files(status: &str) -> Vec<Value> {
    // Porcelain -z emits literal paths (including spaces, newlines and quotes).
    // Renames have a second NUL-delimited original path.
    let mut records = status.split_inclusive('\0').filter_map(|part| part.strip_suffix('\0'));
    let mut files = Vec::new();
    while let Some(record) = records.next() {
        if record.len() < 4 || !record.is_char_boundary(3) {
            continue;
        }
        let code = &record[..2];
        let path = &record[3..];
        let previous = if code.contains(['R', 'C']) {
            records.next()
        } else {
            None
        };
        files.push(json!({ "path": path, "status": code, "previousPath": previous }));
    }
    files
}

#[tauri::command]
pub async fn workspace_git(
    state: tauri::State<'_, crate::AppState>,
    branch: Option<String>,
    root: Option<String>,
) -> Result<Value, String> {
    let _guard = if branch.is_some() {
        Some(
            state
                .operation
                .try_lock()
                .map_err(|_| "Wait for the active operation.")?,
        )
    } else {
        None
    };
    let root = match root {
        Some(root) => bound_root(&state, &root)?,
        None => state.database()?.workspace_path()?,
    };
    if root.is_empty() {
        return Err("Select a workspace folder first.".into());
    }
    inspect_git(&root, branch.as_deref()).await
}

async fn cached_git_toplevel(root: &str) -> Result<String, String> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, String)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some((at, top)) = guard.get(root) {
            if at.elapsed() < Duration::from_secs(30) {
                return Ok(top.clone());
            }
        }
    }
    let top = git(root, &["--no-optional-locks", "rev-parse", "--show-toplevel"]).await?;
    if let Ok(mut guard) = cache.lock() {
        if guard.len() >= 64 {
            guard.clear();
        }
        guard.insert(root.to_string(), (Instant::now(), top.clone()));
    }
    Ok(top)
}

fn format_short_status(files: &[Value]) -> String {
    let mut out = String::new();
    for file in files {
        let Some(code) = file["status"].as_str() else {
            continue;
        };
        let Some(path) = file["path"].as_str() else {
            continue;
        };
        out.push_str(code);
        out.push(' ');
        if let Some(prev) = file["previousPath"].as_str() {
            out.push_str(prev);
            out.push_str(" -> ");
        }
        out.push_str(path);
        out.push('\n');
    }
    out
}

async fn current_branch(root: &str) -> Result<String, String> {
    let branch = git(root, &["--no-optional-locks", "branch", "--show-current"]).await?;
    Ok(branch.trim().to_owned())
}

async fn branch_info(root: &str) -> Result<(String, Vec<String>, Option<String>), String> {
    let (branch_res, refs_res, upstream_res) = tokio::join!(
        current_branch(root),
        git(
            root,
            &[
                "--no-optional-locks",
                "for-each-ref",
                "--format=%(refname:short)",
                "refs/heads/"
            ],
        ),
        git(
            root,
            &[
                "--no-optional-locks",
                "rev-parse",
                "--abbrev-ref",
                "--symbolic-full-name",
                "@{u}"
            ],
        )
    );
    let branch = branch_res?;
    let mut branches = refs_res?
        .lines()
        .map(str::to_string)
        .collect::<Vec<_>>();
    if !branch.is_empty() && !branches.contains(&branch) {
        branches.push(branch.clone());
    }
    let upstream = upstream_res
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    Ok((branch, branches, upstream))
}

pub(crate) async fn inspect_git(root: &str, branch: Option<&str>) -> Result<Value, String> {
    // Combine inside-work-tree, prefix, and toplevel into one rev-parse call.
    let rev = match git(
        root,
        &[
            "--no-optional-locks",
            "rev-parse",
            "--is-inside-work-tree",
            "--show-prefix",
            "--show-toplevel",
        ],
    )
    .await
    {
        Ok(value) => value,
        Err(error) if error.contains("not a git repository") => {
            return Ok(
                json!({"repository":false,"branch":"","branches":[],"upstream":null,"status":"","diff":"","files":[]}),
            )
        }
        Err(error) => return Err(error),
    };
    let mut rev_lines = rev.split('\n');
    let inside = rev_lines.next().unwrap_or("").trim();
    if inside != "true" {
        return Ok(
            json!({"repository":false,"branch":"","branches":[],"upstream":null,"status":"","diff":"","files":[]}),
        );
    }
    let prefix = rev_lines.next().unwrap_or("").trim_end_matches('\r').to_string();
    let repo_root = rev_lines
        .next()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| root.to_string());

    if let Some(branch) = branch {
        if branch.starts_with('-') || branch.len() > 240 || branch.trim().is_empty() {
            return Err("Invalid branch.".into());
        }
        git(root, &["check-ref-format", "--branch", branch]).await?;
        // Never force checkout, reset, or discard changes.
        git(root, &["switch", branch]).await?;
    }

    // Run all independent read-only git inspections concurrently with --no-optional-locks.
    let diff_fut = async {
        match git(
            root,
            &[
                "--no-optional-locks",
                "diff",
                "--relative",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "HEAD",
                "--",
                ".",
            ],
        )
        .await
        {
            Ok(diff) => Ok(diff),
            Err(_) => {
                let (staged, unstaged) = tokio::join!(
                    git(
                        root,
                        &[
                            "--no-optional-locks",
                            "diff",
                            "--relative",
                            "--cached",
                            "--no-ext-diff",
                            "--no-textconv",
                            "--no-color",
                            "--",
                            ".",
                        ],
                    ),
                    git(
                        root,
                        &[
                            "--no-optional-locks",
                            "diff",
                            "--relative",
                            "--no-ext-diff",
                            "--no-textconv",
                            "--no-color",
                            "--",
                            ".",
                        ],
                    )
                );
                Ok::<String, String>(format!("{}{}", staged?, unstaged?))
            }
        }
    };
    let status_fut = git_capture(
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--",
            ".",
        ],
        &[],
        false,
    );
    let branch_fut = branch_info(root);
    let remotes_fut = git(root, &["--no-optional-locks", "remote", "-v"]);
    let stashes_fut = git(
        root,
        &[
            "--no-optional-locks",
            "stash",
            "list",
            "--format=%gd%x00%gs",
        ],
    );
    let worktrees_fut = git(
        root,
        &["--no-optional-locks", "worktree", "list", "--porcelain"],
    );
    let identity_fut = git(
        root,
        &[
            "--no-optional-locks",
            "config",
            "--get-regexp",
            "^user\\.(name|email)$",
        ],
    );
    let staged_tree_fut = git(root, &["write-tree"]);

    let (
        diff_res,
        status_res,
        branch_res,
        remotes_res,
        stashes_res,
        worktrees_res,
        identity_res,
        staged_tree_res,
    ) = tokio::join!(
        diff_fut,
        status_fut,
        branch_fut,
        remotes_fut,
        stashes_fut,
        worktrees_fut,
        identity_fut,
        staged_tree_fut
    );

    let diff = diff_res?;
    let (raw_status, status_cut, _) = status_res?;
    let files = status_files(&raw_status)
        .into_iter()
        .filter_map(|mut file| {
            let path = file["path"].as_str()?.strip_prefix(&prefix)?.to_string();
            file["path"] = json!(path);
            if let Some(previous) = file["previousPath"].as_str() {
                file["previousPath"] = json!(previous.strip_prefix(&prefix).unwrap_or(previous));
            }
            Some(file)
        })
        .collect::<Vec<_>>();
    let short_status = format_short_status(&files);
    let (branch, branches, upstream) = branch_res?;
    let (ahead, behind) = if upstream.is_some() {
        git(
            root,
            &[
                "--no-optional-locks",
                "rev-list",
                "--left-right",
                "--count",
                "HEAD...@{u}",
            ],
        )
        .await
        .ok()
        .and_then(|out| {
            let mut parts = out.split_whitespace();
            let a = parts.next()?.parse::<u32>().ok()?;
            let b = parts.next()?.parse::<u32>().ok()?;
            Some((a, b))
        })
        .unwrap_or((0, 0))
    } else {
        (0, 0)
    };
    let remotes = remotes_res
        .ok()
        .map(|out| parse_remotes(&out))
        .unwrap_or_default();
    let stashes = stashes_res
        .ok()
        .map(|out| parse_stashes(&out))
        .unwrap_or_default();
    let worktrees = worktrees_res
        .ok()
        .map(|out| parse_worktrees(&out))
        .unwrap_or_default();
    let mut user_name = String::new();
    let mut user_email = String::new();
    if let Ok(out) = identity_res {
        for line in out.lines() {
            if let Some((k, v)) = line.split_once(' ') {
                if k == "user.name" {
                    user_name = v.trim().to_string();
                } else if k == "user.email" {
                    user_email = v.trim().to_string();
                }
            }
        }
    }
    let staged_tree = staged_tree_res.ok().map(|v| v.trim().to_string());
    let (diff_out, truncated) = match diff.char_indices().nth(200_000) {
        Some((byte_idx, _)) => (diff[..byte_idx].to_string(), true),
        None => {
            let at_cap = diff.len() >= 200_000 && diff.chars().nth(199_999).is_some();
            (diff, at_cap)
        }
    };
    Ok(json!({
        "repository": true,
        "repoRoot": repo_root,
        "branch": branch,
        "upstream": upstream,
        "ahead": ahead,
        "behind": behind,
        "remotes": remotes,
        "stashes": stashes,
        "worktrees": worktrees,
        "identity": { "name": user_name, "email": user_email },
        "ghAvailable": gh_available(),
        "stagedTree": staged_tree,
        "branches": branches,
        "status": short_status,
        "files": files,
        "incomplete": status_cut || raw_status.split_inclusive('\0').nth(2000).is_some(),
        "truncated": truncated,
        "diff": diff_out,
    }))
}

pub fn resolve_bound_workspace_target(
    state: &crate::AppState,
    path: &str,
    root: Option<&str>,
) -> Result<std::path::PathBuf, String> {
    let bound = match root.filter(|r| !r.is_empty()) {
        Some(r) => bound_root(state, r)?,
        None => state.database()?.workspace_path()?,
    };
    let requested = std::path::Path::new(path);
    let absolute = if requested.is_absolute() {
        requested.to_path_buf()
    } else {
        crate::editor::validate_path(path)?;
        std::path::Path::new(&bound).join(requested)
    };
    let canonical_root = dunce::canonicalize(&bound)
        .map_err(|e| format!("Could not resolve the workspace folder: {e}"))?;
    let canonical = dunce::canonicalize(&absolute)
        .map_err(|_| "That file is no longer available.".to_string())?;
    if !canonical.starts_with(&canonical_root) {
        return Err("Only files inside the selected workspace can be opened.".into());
    }
    Ok(canonical)
}

#[tauri::command(async)]
pub fn open_workspace_path(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    path: String,
    root: Option<String>,
) -> Result<(), String> {
    let canonical = resolve_bound_workspace_target(&state, &path, root.as_deref())?;
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_path(canonical.to_string_lossy().into_owned(), None::<String>)
        .map_err(|e| format!("Could not open that file: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn composer_branch_is_read_only_and_preserves_slashes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().to_str().unwrap();
        let request: GitAction = serde_json::from_value(json!({"action":"currentBranch"})).unwrap();
        assert!(!request.changes_workspace());
        git(root, &["init", "-b", "feature/small"]).await.unwrap();
        let response = perform_git_action(root, request).await.unwrap();
        assert_eq!(response, json!({"branch":"feature/small"}));
        assert!(!temp.path().join(".git/index").exists());
    }

    #[tokio::test]
    async fn a_stacked_branch_finds_the_closest_one_below_it() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_str().unwrap();
        let run = |args: &'static [&'static str]| async move { git(root, args).await.unwrap() };
        run(&["init", "-b", "main"]).await;
        run(&["config", "user.name", "T"]).await;
        run(&["config", "user.email", "t@example.com"]).await;
        for branch in ["one", "two", "three"] {
            run(&["commit", "--allow-empty", "-m", "work"]).await;
            git(root, &["switch", "-c", branch]).await.unwrap();
        }
        run(&["commit", "--allow-empty", "-m", "top"]).await;
        let found = |branches: &'static [&'static str]| async move {
            stack_base(root, &branches.iter().map(|b| b.to_string()).collect::<Vec<_>>()).await.unwrap()["branch"].clone()
        };
        assert_eq!(found(&["one", "two", "three", "gone", "--all"]).await, "two");
        assert_eq!(found(&["one"]).await, "one");
        assert_eq!(found(&["gone"]).await, Value::Null);
        run(&["switch", "one"]).await;
        assert_eq!(found(&["two", "three"]).await, Value::Null);
    }

    #[tokio::test]
    async fn branch_compare_ignores_base_commits_and_uncommitted_edits() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().to_str().unwrap();
        let commit = |name: &'static str| async move {
            std::fs::write(std::path::Path::new(root).join(name), format!("{name}\n")).unwrap();
            git(root, &["add", "-A"]).await.unwrap();
            git(root, &["commit", "-m", name]).await.unwrap();
        };
        git(root, &["init", "-b", "main"]).await.unwrap();
        git(root, &["config", "user.name", "LM Code fixture"]).await.unwrap();
        git(root, &["config", "user.email", "fixture@example.invalid"]).await.unwrap();
        commit("first").await;
        git(root, &["switch", "-c", "feature"]).await.unwrap();
        commit("mine").await;
        git(root, &["switch", "main"]).await.unwrap();
        commit("theirs").await;
        git(root, &["switch", "feature"]).await.unwrap();
        std::fs::write(temp.path().join("first"), "uncommitted\n").unwrap();
        let compare = |base: Option<&str>| {
            perform_git_action(root, GitAction::BranchCompare { base: base.map(Into::into) })
        };
        let result = compare(None).await.unwrap();
        assert_eq!((&result["base"], &result["commits"]), (&json!("main"), &json!(1)));
        let diff = result["diff"].as_str().unwrap();
        assert!(diff.contains("+mine") && !diff.contains("theirs") && !diff.contains("uncommitted"));
        assert!(compare(Some("--output=x")).await.is_err());
    }

    #[tokio::test]
    async fn git_actions_stage_unstage_confirm_commit_and_keep_disk_changes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().to_str().unwrap();
        git(root, &["init", "-b", "main"]).await.unwrap();
        git(root, &["config", "user.name", "LM Code fixture"])
            .await
            .unwrap();
        git(root, &["config", "user.email", "fixture@example.invalid"])
            .await
            .unwrap();
        let filename = if cfg!(windows) {
            "literal name.txt"
        } else {
            ":(glob)literal.txt"
        };
        std::fs::write(temp.path().join(filename), "one\n").unwrap();
        std::fs::write(temp.path().join("untouched.txt"), "preserve\n").unwrap();
        let result = perform_git_action(
            root,
            GitAction::Stage {
                paths: vec![filename.into()],
            },
        )
        .await
        .unwrap();
        assert_eq!(
            result["files"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|v| v["status"] == "A ")
                .count(),
            1
        );
        perform_git_action(
            root,
            GitAction::Unstage {
                paths: vec![filename.into()],
            },
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(temp.path().join(filename)).unwrap(),
            "one\n"
        );
        let result = perform_git_action(
            root,
            GitAction::Stage {
                paths: vec![filename.into()],
            },
        )
        .await
        .unwrap();
        let tree = result["stagedTree"].as_str().unwrap().to_string();
        assert!(perform_git_action(
            root,
            GitAction::Commit {
                message: "first".into(),
                expected_tree: tree.clone(),
                confirmed: false
            }
        )
        .await
        .is_err());
        assert!(perform_git_action(
            root,
            GitAction::Commit {
                message: "first".into(),
                expected_tree: "stale".into(),
                confirmed: true
            }
        )
        .await
        .is_err());
        perform_git_action(
            root,
            GitAction::Commit {
                message: "first $(literal)".into(),
                expected_tree: tree,
                confirmed: true,
            },
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(temp.path().join("untouched.txt")).unwrap(),
            "preserve\n"
        );
        let history = perform_git_action(root, GitAction::History).await.unwrap();
        assert_eq!(history["entries"][0]["subject"], "first $(literal)");
        perform_git_action(
            root,
            GitAction::CreateBranch {
                name: "feature/test".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(
            inspect_git(root, Some("feature/test")).await.unwrap()["branch"],
            "feature/test"
        );
        std::fs::write(temp.path().join(filename), "two\n").unwrap();
        perform_git_action(
            root,
            GitAction::Stage {
                paths: vec![filename.into()],
            },
        )
        .await
        .unwrap();
        perform_git_action(
            root,
            GitAction::Unstage {
                paths: vec![filename.into()],
            },
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(temp.path().join(filename)).unwrap(),
            "two\n"
        );
        for path in [
            "..",
            "../outside",
            "/absolute",
            ".git/config",
            "nested/.git/config",
        ] {
            assert!(git_paths(&[path.into()]).is_err());
        }
        assert!(perform_git_action(
            root,
            GitAction::CreateBranch {
                name: "--force".into()
            }
        )
        .await
        .is_err());
    }
    #[test]
    fn kept_project_can_be_restored_without_moving_refiled_chats() {
        let store = crate::store::Store::open_memory().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let mut project = Project { name: "Example".into(), path: folder.path().to_string_lossy().into_owned(), ..Default::default() };
        save_project_record(&store, &mut project).unwrap();
        let chat = store.create_conversation().unwrap().id;
        let other = store.create_conversation().unwrap().id;
        for id in [&chat, &other] { file_task(&store, id, Some(&project.id)).unwrap(); }
        let mut data = commit_project_removal(&store, &project.id, &[]).unwrap();
        data.tasks.get_mut(&other).unwrap().project_id = Some("elsewhere".into());
        store.save_setting("workspace_index_v1", &data).unwrap();
        let restored = recover_project_record(&store, &project.id, false).unwrap();
        assert_eq!(restored.tasks[&chat].project_id.as_ref(), Some(&project.id));
        assert_eq!(restored.tasks[&other].project_id.as_deref(), Some("elsewhere"));
        assert!(restored.removed_projects.is_empty());
    }

    #[test]
    fn project_removal_is_atomic_and_preserves_detached_chats() {
        let store = crate::store::Store::open_memory().unwrap();
        let chat = store.create_conversation().unwrap().id;
        let mut data = WorkspaceIndex::default();
        for id in ["a", "b"] {
            data.projects.push(Project { id: id.into(), ..Default::default() });
        }
        data.tasks.insert(chat.clone(), TaskMeta { project_id: Some("a".into()), ..Default::default() });
        store.save_setting("workspace_index_v1", &data).unwrap();
        assert!(commit_project_removal(&store, "a", &["other".into()]).is_err());
        store.connection.execute_batch("CREATE TRIGGER block_delete BEFORE DELETE ON conversations BEGIN SELECT RAISE(ABORT, 'blocked'); END;").unwrap();
        assert!(commit_project_removal(&store, "a", std::slice::from_ref(&chat)).is_err());
        assert_eq!(index(&store).unwrap().tasks[&chat].project_id.as_deref(), Some("a"));
        assert_eq!(index(&store).unwrap().projects.len(), 2);
        commit_project_removal(&store, "a", &[]).unwrap();
        assert!(repair_index(&store).unwrap().tasks[&chat].detached);
        assert_eq!(store.list_conversations().unwrap().len(), 1);
        store.connection.execute_batch("DROP TRIGGER block_delete").unwrap();
        store.save_setting("workspace_index_v1", &data).unwrap();
        let after = commit_project_removal(&store, "a", &[chat]).unwrap();
        assert!(after.tasks.is_empty());
        assert!(store.list_conversations().unwrap().is_empty());
    }

    #[test]
    fn same_name_projects_keep_ids_paths_and_task_associations() {
        let temp = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(&temp.path().join("w.sqlite")).unwrap();
        let first = temp.path().join("one/project");
        let second = temp.path().join("two/project");
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        let mut a = Project {
            id: String::new(),
            name: "project".into(),
            path: first.to_string_lossy().into_owned(),
        };
        save_project_record(&store, &mut a).unwrap();
        let chat = store.create_conversation().unwrap().id;
        file_task(&store, &chat, Some(&a.id)).unwrap();
        let mut collision = Project {
            id: a.id.clone(),
            name: "project".into(),
            path: second.to_string_lossy().into_owned(),
        };
        assert!(save_project_record(&store, &mut collision).is_err());
        collision.id.clear();
        let data = save_project_record(&store, &mut collision).unwrap();
        assert_eq!(data.projects.len(), 2);
        assert_ne!(a.id, collision.id);
        assert_eq!(task_workspace(&store, &chat).unwrap(), Some(a.path));
    }
    #[test]
    fn folder_selection_updates_task_and_editor_together_and_reuses_projects() {
        let temp = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(&temp.path().join("w.sqlite")).unwrap();
        let a = store.create_conversation().unwrap().id;
        let b = store.create_conversation().unwrap().id;
        let original = temp.path().join("original");
        let picked = temp.path().join("picked");
        std::fs::create_dir(&original).unwrap();
        std::fs::create_dir(&picked).unwrap();
        select_task_workspace(&store, original.to_str().unwrap(), Some(&a)).unwrap();
        let previous = task_workspace(&store, &a).unwrap();
        let selected = select_task_workspace(&store, picked.to_str().unwrap(), Some(&b)).unwrap();
        assert_eq!(
            task_workspace(&store, &b).unwrap(),
            Some(selected.project.path.clone())
        );
        assert_eq!(store.workspace_path().unwrap(), selected.project.path);
        assert_eq!(task_workspace(&store, &a).unwrap(), previous);
        let again = select_task_workspace(&store, picked.to_str().unwrap(), Some(&b)).unwrap();
        assert_eq!(again.workspace.projects.len(), 2);
        assert_eq!(again.project.id, selected.project.id);
    }
    #[tokio::test]
    async fn review_handles_plain_folders_unborn_index_and_tracked_changes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().to_str().unwrap();
        assert_eq!(inspect_git(root, None).await.unwrap()["repository"], false);
        git(root, &["init", "-b", "main"]).await.unwrap();
        std::fs::write(temp.path().join("space name.txt"), "initial\n").unwrap();
        git(root, &["add", "--", "space name.txt"]).await.unwrap();
        let unborn = inspect_git(root, None).await.unwrap();
        assert!(unborn["diff"].as_str().unwrap().contains("+initial"));
        assert_eq!(unborn["files"][0]["path"], "space name.txt");
        git(
            root,
            &[
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.test",
                "commit",
                "-m",
                "fixture",
            ],
        )
        .await
        .unwrap();
        std::fs::write(temp.path().join("space name.txt"), "updated\n").unwrap();
        let changed = inspect_git(root, None).await.unwrap();
        assert_eq!(changed["branch"], "main");
        assert!(changed["diff"].as_str().unwrap().contains("+updated"));
        assert!(inspect_git(root, Some("--force")).await.is_err());
        assert_eq!(
            std::fs::read_to_string(temp.path().join("space name.txt")).unwrap(),
            "updated\n"
        );
        std::fs::create_dir(temp.path().join("nested")).unwrap();
        std::fs::write(temp.path().join("nested/code.txt"), "nested\n").unwrap();
        let nested = inspect_git(temp.path().join("nested").to_str().unwrap(), None)
            .await
            .unwrap();
        assert_eq!(nested["files"].as_array().unwrap().len(), 1);
        assert_eq!(nested["files"][0]["path"], "code.txt");
    }
    #[test]
    fn porcelain_paths_preserve_spaces_newlines_and_renames() {
        let files =
            status_files(" M src/space name.ts\0R  new\nname.txt\0old.txt\0?? untracked.txt\0");
        assert_eq!(files.len(), 3);
        assert_eq!(files[0]["path"], "src/space name.ts");
        assert_eq!(files[1]["path"], "new\nname.txt");
        assert_eq!(files[1]["previousPath"], "old.txt");
        assert_eq!(files[2]["status"], "??");
    }
    #[test]
    fn project_association_survives_reopen_and_isolated_tasks_do_not_inherit_it() {
        let temp = tempfile::tempdir().unwrap();
        let db = temp.path().join("workspace.sqlite");
        let id;
        {
            let store = crate::store::Store::open(&db).unwrap();
            id = store.create_conversation().unwrap().id;
            let mut data = WorkspaceIndex::default();
            data.projects.push(Project {
                id: "p".into(),
                name: "Project".into(),
                path: "C:/project".into(),
            });
            data.tasks.insert(
                id.clone(),
                TaskMeta {
                    project_id: Some("p".into()),
                    archived: true,
                    pinned: true,
                    side_chat: false,
                    workspace_path: None,
                    ..Default::default()
                },
            );
            store.save_setting("workspace_index_v1", &data).unwrap();
        }
        let store = crate::store::Store::open(&db).unwrap();
        assert_eq!(
            task_workspace(&store, &id).unwrap().as_deref(),
            Some("C:/project")
        );
        assert!(task_workspace(&store, "other").unwrap().is_none());
        assert!(index(&store).unwrap().tasks[&id].archived);
    }
    #[test]
    fn detached_chat_survives_index_repair_and_fork() {
        let temp = tempfile::tempdir().unwrap();
        let db = temp.path().join("w.sqlite");
        let store = crate::store::Store::open(&db).unwrap();
        let id = store.create_conversation().unwrap().id;
        let fork = store.create_conversation().unwrap().id;
        let mut data = WorkspaceIndex::default();
        data.projects.push(Project { id: "p".into(), name: "first".into(), path: "/first".into() });
        data.tasks.insert(id.clone(), TaskMeta { detached: true, ..Default::default() });
        store.save_setting("workspace_index_v1", &data).unwrap();
        drop(store);
        let store = crate::store::Store::open(&db).unwrap();
        assert!(repair_index(&store).unwrap().tasks[&id].project_id.is_none());
        inherit_task_meta(&store, &id, &fork).unwrap();
        for chat in [id, fork] {
            assert_eq!(task_workspace(&store, &chat).unwrap().as_deref(), Some(""));
        }
    }

    #[test]
    fn index_files_unfiled_conversations_under_first_project() {
        let temp = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(&temp.path().join("w.sqlite")).unwrap();
        let filed = store.create_conversation().unwrap().id;
        let ghost = store.create_conversation().unwrap().id;
        let metaless = store.create_conversation().unwrap().id;
        let mut data = WorkspaceIndex::default();
        data.projects.push(Project {
            id: "p".into(),
            name: "P".into(),
            path: "C:/p".into(),
        });
        data.projects.push(Project {
            id: "q".into(),
            name: "Q".into(),
            path: "C:/q".into(),
        });
        data.tasks.insert(
            filed.clone(),
            TaskMeta {
                project_id: Some("q".into()),
                archived: true,
                pinned: true,
                side_chat: false,
                workspace_path: None,
                ..Default::default()
            },
        );
        data.tasks.insert(
            ghost.clone(),
            TaskMeta {
                project_id: Some("gone".into()),
                archived: true,
                pinned: false,
                side_chat: false,
                workspace_path: None,
                ..Default::default()
            },
        );
        store.save_setting("workspace_index_v1", &data).unwrap();
        let healed = repair_index(&store).unwrap();
        // A stale folder is refiled to the first project; flags are preserved.
        assert_eq!(healed.tasks[&ghost].project_id.as_deref(), Some("p"));
        assert!(healed.tasks[&ghost].archived);
        assert_eq!(healed.tasks[&filed].project_id.as_deref(), Some("q"));
        assert_eq!(healed.tasks[&metaless].project_id.as_deref(), Some("p"));
        // file_task prefers the given project, then falls back to the first.
        let extra = store.create_conversation().unwrap().id;
        file_task(&store, &extra, Some("q")).unwrap();
        assert_eq!(
            index(&store).unwrap().tasks[&extra].project_id.as_deref(),
            Some("q")
        );
        let fallback = store.create_conversation().unwrap().id;
        file_task(&store, &fallback, Some("missing")).unwrap();
        assert_eq!(
            index(&store).unwrap().tasks[&fallback]
                .project_id
                .as_deref(),
            Some("p")
        );
    }

    #[test]
    fn a_delayed_search_stays_bound_to_the_workspace_that_issued_it() {
        let mut index = WorkspaceIndex::default();
        index.projects.push(Project {
            id: "a".into(),
            name: "A".into(),
            path: "C:/proj-a".into(),
        });
        index.projects.push(Project {
            id: "b".into(),
            name: "B".into(),
            path: "C:/proj-b".into(),
        });
        // The global workspace has already moved to B. The in-flight request still names A.
        let (id, root, _) =
            resolve_search_root(&index, "C:/proj-b", Some("a"), Some("C:/proj-a")).unwrap();
        assert_eq!(id, "a");
        assert_eq!(root, "C:/proj-a");
        let (id, root, _) =
            resolve_search_root(&index, "C:/proj-b", None, Some(r"C:\proj-a")).unwrap();
        assert_eq!(id, "a");
        assert_eq!(root, "C:/proj-a");
        assert!(resolve_search_root(&index, "C:/proj-b", None, Some("C:/somewhere-else")).is_err());
        let (id, root, _) = resolve_search_root(&index, "C:/proj-b", None, None).unwrap();
        assert_eq!(id, "workspace");
        assert_eq!(root, "C:/proj-b");
    }

    #[test]
    fn operation_gate_allows_adding_a_project_while_a_turn_holds_a_shared_lease() {
        let gate = crate::OperationGate::default();
        let _active_turn = gate.try_shared().expect("active turn holds shared lease");
        assert!(
            gate.try_shared().is_ok(),
            "save_project uses shared lease so it succeeds alongside an active turn"
        );
        assert!(
            gate.try_lock().is_err(),
            "destructive operations still wait for active turns"
        );
    }

    #[tokio::test]
    async fn git_init_action_initializes_repository() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().to_str().unwrap();
        let before = inspect_git(root, None).await.unwrap();
        assert_eq!(before["repository"], json!(false));

        let after = perform_git_action(root, GitAction::Init).await.unwrap();
        assert_eq!(after["repository"], json!(true));
    }

    #[tokio::test]
    async fn git_stage_all_unstage_all_discard_and_amend_workflow() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().to_str().unwrap();
        git(root, &["init", "-b", "main"]).await.unwrap();
        perform_git_action(
            root,
            GitAction::SetIdentity {
                name: "Test User".into(),
                email: "test@example.invalid".into(),
            },
        )
        .await
        .unwrap();
        std::fs::write(temp.path().join("a.txt"), "hello\n").unwrap();
        std::fs::write(temp.path().join("b.txt"), "world\n").unwrap();

        let staged = perform_git_action(root, GitAction::StageAll).await.unwrap();
        assert_eq!(staged["identity"]["name"], json!("Test User"));
        assert_eq!(staged["identity"]["email"], json!("test@example.invalid"));
        assert_eq!(staged["files"].as_array().unwrap().len(), 2);
        assert!(staged["files"]
            .as_array()
            .unwrap()
            .iter()
            .all(|f| f["status"] == "A "));

        let unstaged = perform_git_action(root, GitAction::UnstageAll)
            .await
            .unwrap();
        assert!(unstaged["files"]
            .as_array()
            .unwrap()
            .iter()
            .all(|f| f["status"] == "??"));

        let staged = perform_git_action(root, GitAction::StageAll).await.unwrap();
        let tree = staged["stagedTree"].as_str().unwrap().to_string();
        perform_git_action(
            root,
            GitAction::Commit {
                message: "initial commit".into(),
                expected_tree: tree,
                confirmed: true,
            },
        )
        .await
        .unwrap();

        // Modify a.txt, reject unconfirmed discard, then confirm discard.
        std::fs::write(temp.path().join("a.txt"), "dirty\n").unwrap();
        assert!(perform_git_action(
            root,
            GitAction::Discard {
                paths: vec!["a.txt".into()],
                confirmed: false,
            }
        )
        .await
        .is_err());
        perform_git_action(
            root,
            GitAction::Discard {
                paths: vec!["a.txt".into()],
                confirmed: true,
            },
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(temp.path().join("a.txt")).unwrap(),
            "hello\n"
        );

        // Amend last commit and inspect commit diff.
        std::fs::write(temp.path().join("a.txt"), "amended\n").unwrap();
        let staged = perform_git_action(root, GitAction::StageAll).await.unwrap();
        let tree = staged["stagedTree"].as_str().unwrap().to_string();
        perform_git_action(
            root,
            GitAction::CommitAmend {
                message: "amended initial".into(),
                expected_tree: tree,
                confirmed: true,
            },
        )
        .await
        .unwrap();
        let history = perform_git_action(root, GitAction::History).await.unwrap();
        let entries = history["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["subject"], json!("amended initial"));

        let commit_id = entries[0]["id"].as_str().unwrap().to_string();
        let detail = perform_git_action(root, GitAction::CommitDiff { id: commit_id })
            .await
            .unwrap();
        assert!(detail["diff"].as_str().unwrap().contains("amended"));
        assert!(perform_git_action(
            root,
            GitAction::CommitDiff {
                id: "--flag".into()
            }
        )
        .await
        .is_err());
    }

    #[tokio::test]
    async fn git_branches_stash_worktrees_and_remote_sync() {
        let base = tempfile::tempdir().unwrap();
        let bare = base.path().join("remote.git");
        let work = base.path().join("repo");
        let wt_dir = base.path().join("repo-wt");
        std::fs::create_dir_all(&bare).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let bare_str = bare.to_str().unwrap();
        let work_str = work.to_str().unwrap();
        let wt_str = wt_dir.to_str().unwrap();

        git(bare_str, &["init", "--bare", "-b", "main"])
            .await
            .unwrap();
        git(work_str, &["init", "-b", "main"]).await.unwrap();
        git(work_str, &["config", "user.name", "Tester"])
            .await
            .unwrap();
        git(
            work_str,
            &["config", "user.email", "tester@example.invalid"],
        )
        .await
        .unwrap();
        git(work_str, &["remote", "add", "origin", bare_str])
            .await
            .unwrap();
        std::fs::write(work.join("README.md"), "init\n").unwrap();
        let staged = perform_git_action(work_str, GitAction::StageAll)
            .await
            .unwrap();
        let tree = staged["stagedTree"].as_str().unwrap().to_string();
        perform_git_action(
            work_str,
            GitAction::Commit {
                message: "init".into(),
                expected_tree: tree,
                confirmed: true,
            },
        )
        .await
        .unwrap();

        // Push with upstream, then check ahead/behind and fetch/pull.
        let pushed = perform_git_action(
            work_str,
            GitAction::Push {
                remote: Some("origin".into()),
                branch: Some("main".into()),
                set_upstream: true,
            },
        )
        .await
        .unwrap();
        assert_eq!(pushed["upstream"], json!("origin/main"));
        assert_eq!(pushed["ahead"], json!(0));
        assert_eq!(pushed["behind"], json!(0));
        assert_eq!(pushed["remotes"].as_array().unwrap().len(), 1);

        perform_git_action(work_str, GitAction::Fetch { remote: None })
            .await
            .unwrap();
        perform_git_action(
            work_str,
            GitAction::Pull {
                remote: None,
                branch: None,
            },
        )
        .await
        .unwrap();

        // Create and switch branch, then switch back and delete safely.
        let switched = perform_git_action(
            work_str,
            GitAction::CreateAndSwitchBranch {
                name: "feature/demo".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(switched["branch"], json!("feature/demo"));
        inspect_git(work_str, Some("main")).await.unwrap();
        assert!(perform_git_action(
            work_str,
            GitAction::DeleteBranch {
                name: "feature/demo".into(),
                confirmed: false,
            }
        )
        .await
        .is_err());
        let deleted = perform_git_action(
            work_str,
            GitAction::DeleteBranch {
                name: "feature/demo".into(),
                confirmed: true,
            },
        )
        .await
        .unwrap();
        assert!(!deleted["branches"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b == "feature/demo"));

        // Stash push, list, apply, drop.
        std::fs::write(work.join("README.md"), "stashed edit\n").unwrap();
        let stashed = perform_git_action(
            work_str,
            GitAction::StashPush {
                message: Some("wip".into()),
                include_untracked: true,
            },
        )
        .await
        .unwrap();
        assert_eq!(stashed["stashes"].as_array().unwrap().len(), 1);
        assert_eq!(
            std::fs::read_to_string(work.join("README.md")).unwrap(),
            "init\n"
        );
        perform_git_action(work_str, GitAction::StashApply { index: 0 })
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(work.join("README.md")).unwrap(),
            "stashed edit\n"
        );
        let dropped = perform_git_action(
            work_str,
            GitAction::StashDrop {
                index: 0,
                confirmed: true,
            },
        )
        .await
        .unwrap();
        assert_eq!(dropped["stashes"].as_array().unwrap().len(), 0);
        perform_git_action(
            work_str,
            GitAction::Discard {
                paths: vec!["README.md".into()],
                confirmed: true,
            },
        )
        .await
        .unwrap();

        // Worktree add, refuse removing main worktree, remove linked worktree, prune.
        let added_wt = perform_git_action(
            work_str,
            GitAction::WorktreeAdd {
                path: wt_str.into(),
                branch: "wt-branch".into(),
                create_branch: true,
                base: Some("HEAD".into()),
            },
        )
        .await
        .unwrap();
        assert_eq!(added_wt["worktrees"].as_array().unwrap().len(), 2);
        // Uncommitted files are reported, block removal, and need `force`.
        std::fs::write(wt_dir.join("draft.txt"), "wip").unwrap();
        let status = perform_git_action(work_str, GitAction::WorktreeStatus)
            .await
            .unwrap();
        assert_eq!(status["worktrees"][1]["changed"], 1);
        assert!(perform_git_action(
            work_str,
            GitAction::WorktreeRemove {
                path: wt_str.into(),
                confirmed: true,
                force: false,
            }
        )
        .await
        .is_err());
        assert!(wt_dir.join("draft.txt").exists());
        assert!(perform_git_action(
            work_str,
            GitAction::WorktreeRemove {
                path: work_str.into(),
                confirmed: true,
                force: true,
            }
        )
        .await
        .is_err());
        let removed_wt = perform_git_action(
            work_str,
            GitAction::WorktreeRemove {
                path: wt_str.into(),
                confirmed: true,
                force: true,
            },
        )
        .await
        .unwrap();
        assert_eq!(removed_wt["worktrees"].as_array().unwrap().len(), 1);
        perform_git_action(work_str, GitAction::WorktreePrune)
            .await
            .unwrap();
    }

    #[test]
    fn github_search_stays_inside_the_repository() {
        let clean = |text| github_search_text(Some(text)).unwrap();
        assert_eq!(clean("  crash  on start "), Some("crash on start".into()));
        assert_eq!(
            clean("repo:other/repo -org:evil crash label:bug is:closed"),
            Some("crash label:bug".into())
        );
        assert_eq!(clean(" repo:a/b "), None);
        assert_eq!(github_search_text(None).unwrap(), None);
    }

    #[tokio::test]
    async fn status_digest_includes_bytes_after_display_cutoff(){
        let dir=tempfile::tempdir().unwrap();
        let root=dir.path().to_str().unwrap();
        git(root,&["init"]).await.unwrap();
        let mut outputs=Vec::new();
        for suffix in ["one","two"]{
            std::fs::write(dir.path().join("blob"),format!("{}{suffix}","a".repeat(800_001))).unwrap();
            let oid=git(root,&["hash-object","-w","blob"]).await.unwrap();
            let (prefix,cut,digest)=git_capture(root,&["cat-file","blob",oid.trim()],&[],true).await.unwrap();
            assert!(cut);
            assert_eq!(prefix.len(),200_000);
            outputs.push(digest);
        }
        assert_ne!(outputs[0],outputs[1]);
    }

    #[test]
    fn polling_ignores_headers_rename_sources_and_cut_off_paths() {
        assert!(sync_paths("# branch.head main\0").is_empty());
        let status = "2 R. N... 100644 100644 100644 a b R100 new name\0? old\0? real\0? partial";
        assert_eq!(sync_paths(status), ["new name", "real"]);
        assert_eq!(status_files("?? real\0?? partial").len(), 1);
    }

    #[tokio::test]
    async fn sync_token_moves_with_edits_commits_and_fetched_work() {
        let temp = tempfile::tempdir().unwrap();
        assert_eq!(
            sync_token(temp.path().to_str().unwrap()).await.unwrap().0,
            "none"
        );
        let work = temp.path().join("work");
        let remote = temp.path().join("remote.git");
        let other = temp.path().join("other");
        let base = temp.path().to_str().unwrap();
        git(base, &["init", "--bare", "-b", "main", remote.to_str().unwrap()])
            .await
            .unwrap();
        for clone in [&work, &other] {
            git(
                base,
                &["clone", remote.to_str().unwrap(), clone.to_str().unwrap()],
            )
            .await
            .unwrap();
            let clone = clone.to_str().unwrap();
            git(clone, &["config", "user.name", "Fixture"]).await.unwrap();
            git(clone, &["config", "user.email", "fixture@example.invalid"])
                .await
                .unwrap();
            git(clone, &["config", "commit.gpgsign", "false"]).await.unwrap();
        }
        let root = work.to_str().unwrap();
        let file = work.join("a name.txt");
        std::fs::write(&file, "one\n").unwrap();
        let mut seen = vec![sync_token(root).await.unwrap().0];
        // Nothing changed, so an open panel must not reload.
        assert_eq!(sync_token(root).await.unwrap().0, seen[0]);
        // The status text is the same after this edit; only the file differs.
        std::fs::write(&file, "one two\n").unwrap();
        seen.push(sync_token(root).await.unwrap().0);
        git(root, &["add", "-A"]).await.unwrap();
        seen.push(sync_token(root).await.unwrap().0);
        git(root, &["commit", "-m", "First"]).await.unwrap();
        git(root, &["push", "-u", "origin", "HEAD:main"]).await.unwrap();
        seen.push(sync_token(root).await.unwrap().0);

        let elsewhere = other.to_str().unwrap();
        git(elsewhere, &["pull", "origin", "main"]).await.unwrap();
        std::fs::write(other.join("b.txt"), "b\n").unwrap();
        git(elsewhere, &["add", "-A"]).await.unwrap();
        git(elsewhere, &["commit", "-m", "Second"]).await.unwrap();
        git(elsewhere, &["push", "origin", "HEAD:main"]).await.unwrap();
        // The remote moved, but this checkout does not know until it fetches.
        assert_eq!(sync_token(root).await.unwrap().0, seen[3]);
        let fetched = perform_git_action(root, GitAction::AutoFetch).await.unwrap();
        assert_eq!(fetched["fetched"], true);
        seen.push(sync_token(root).await.unwrap().0);
        assert_eq!(inspect_git(root, None).await.unwrap()["behind"], 1);
        let unique: std::collections::HashSet<_> = seen.iter().collect();
        assert_eq!(unique.len(), seen.len(), "{seen:?}");
        // Fetching leaves the user's files and branch alone.
        assert!(!work.join("b.txt").exists());
    }

    /// Reads a public repository through the signed-in GitHub CLI.
    #[tokio::test]
    #[ignore = "needs network access and a signed-in gh"]
    async fn live_github_lists_page_and_search() {
        const SORT: (&str, &str, &str) = ("CREATED_AT", "ASC", "created-asc");
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().to_str().unwrap();
        git(root, &["init"]).await.unwrap();
        git(
            root,
            &["remote", "add", "origin", "https://github.com/cli/cli.git"],
        )
        .await
        .unwrap();
        for (pulls, key, states) in [
            (true, "pullRequests", ["open", "merged"]),
            (false, "issues", ["open", "closed"]),
        ] {
            for state in states {
                let first = gh_list_page(root, pulls, state, None, SORT, None).await.unwrap();
                let items = first[key].as_array().unwrap();
                assert!(!items.is_empty(), "{key} {state}");
                assert!(first["counts"]["open"].is_u64());
                for item in items {
                    assert_eq!(item["state"], state.to_uppercase());
                }
                if let Some(cursor) = first["next"].as_str() {
                    let cursor = validate_cursor(Some(cursor)).unwrap();
                    let second = gh_list_page(root, pulls, state, None, SORT, cursor).await.unwrap();
                    assert_ne!(second[key][0]["number"], items[0]["number"]);
                }
                let found = gh_list_page(root, pulls, state, Some("error"), SORT, None)
                    .await
                    .unwrap();
                assert!(!found[key].as_array().unwrap().is_empty(), "{key} {state} search");
                assert_eq!(found[key][0]["state"], state.to_uppercase());
            }
        }
    }

    #[test]
    fn offline_mode_blocks_github_including_checkout_but_keeps_local_history() {
        for request in [
            json!({"action":"ghIssues"}),
            json!({"action":"ghPullRequestDetail","number":4}),
            json!({"action":"ghPullRequestCheckout","number":4}),
            json!({"action":"ghPullRequestCreate","title":"Fix"}),
        ] {
            let action = serde_json::from_value::<GitAction>(request).unwrap();
            assert!(action.enforce_github_mode(true).is_err());
            assert!(action.enforce_github_mode(false).is_ok());
        }
        assert!(GitAction::History.enforce_github_mode(true).is_ok());
    }

    #[test]
    fn github_reads_do_not_wait_for_a_running_agent() {
        let action = |value| serde_json::from_value::<GitAction>(value).unwrap();
        for read in [
            json!({"action":"ghPullRequests"}),
            json!({"action":"ghPullRequestDetail","number":4}),
            json!({"action":"ghIssues","state":"closed"}),
            json!({"action":"history"}),
            json!({"action":"worktreeStatus"}),
            json!({"action":"syncToken"}),
            json!({"action":"autoFetch"}),
            json!({"action":"stackBase","branches":["a"]}),
            json!({"action":"ghPullRequestBase","number":4,"base":"main"}),
        ] {
            assert!(!action(read).changes_workspace());
        }
        for write in [
            json!({"action":"ghPullRequestCheckout","number":4}),
            json!({"action":"ghPullRequestCreate","title":"Fix"}),
            json!({"action":"worktreeRemove","path":"x","confirmed":true}),
            json!({"action":"stageAll"}),
        ] {
            assert!(action(write).changes_workspace());
        }
    }

    #[tokio::test]
    async fn pull_request_actions_reject_bad_input_before_running_anything() {
        for (request, expected) in [
            (json!({"action":"ghPullRequestDetail","number":0}), "number"),
            (json!({"action":"ghPullRequestMerge","number":1,"method":"squash","headOid":"abcdef12","confirmed":false}), "Confirm"),
            (json!({"action":"ghPullRequestMerge","number":1,"method":"--admin","headOid":"abcdef12","confirmed":true}), "method"),
            (json!({"action":"ghPullRequestMerge","number":1,"method":"merge","headOid":"--admin","confirmed":true}), "commit"),
            (json!({"action":"ghPullRequestReview","number":1,"event":"requestChanges"}), "message"),
            (json!({"action":"ghPullRequestCreate","title":" "}), "title"),
            (json!({"action":"ghPullRequestBase","number":1,"base":"--admin"}), "branch"),
            (json!({"action":"ghIssueEdit","number":1,"title":" "}), "title"),
            (json!({"action":"ghIssues","after":"x\" }"}), "cursor"),
            (json!({"action":"ghPullRequests","search":"a".repeat(300)}), "shorter"),
        ] {
            let error = perform_git_action("/nonexistent", serde_json::from_value(request).unwrap())
                .await
                .unwrap_err();
            assert!(error.contains(expected), "{error}");
        }
    }

    #[test]
    fn tracks_last_used_project_across_workspace_selection_and_task_filing() {
        let temp = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(&temp.path().join("last-project.sqlite")).unwrap();
        let first_dir = temp.path().join("agent-test");
        let second_dir = temp.path().join("lm-code");
        std::fs::create_dir(&first_dir).unwrap();
        std::fs::create_dir(&second_dir).unwrap();

        let first = select_task_workspace(&store, first_dir.to_str().unwrap(), None).unwrap();
        assert_eq!(
            first.workspace.last_project_id.as_deref(),
            Some(first.project.id.as_str())
        );

        let second = select_task_workspace(&store, second_dir.to_str().unwrap(), None).unwrap();
        assert_eq!(
            second.workspace.last_project_id.as_deref(),
            Some(second.project.id.as_str())
        );

        // Selecting an unfiled/empty path does not erase the last used project,
        // while selecting a registered project path updates it.
        record_last_project_for_path(&store, "").unwrap();
        assert_eq!(
            index(&store).unwrap().last_project_id.as_deref(),
            Some(second.project.id.as_str())
        );

        record_last_project_for_path(&store, &first.project.path).unwrap();
        assert_eq!(
            index(&store).unwrap().last_project_id.as_deref(),
            Some(first.project.id.as_str())
        );

        record_last_project_for_path(&store, &second.project.path).unwrap();
        let unpreferred_chat = store.create_conversation().unwrap().id;
        file_task(&store, &unpreferred_chat, None).unwrap();
        assert_eq!(
            task_workspace(&store, &unpreferred_chat).unwrap(),
            Some(second.project.path.clone())
        );
    }

    #[test]
    fn sweeps_ephemeral_side_chats_without_touching_regular_conversations() {
        let temp = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(&temp.path().join("sidechat-sweep.sqlite")).unwrap();
        let regular = store.create_conversation().unwrap().id;
        let side = store.create_conversation().unwrap().id;
        let mut idx = index(&store).unwrap();
        idx.tasks.insert(
            regular.clone(),
            TaskMeta {
                project_id: None,
                archived: false,
                pinned: false,
                side_chat: false,
                workspace_path: None,
                ..Default::default()
            },
        );
        idx.tasks.insert(
            side.clone(),
            TaskMeta {
                project_id: None,
                archived: false,
                pinned: false,
                side_chat: true,
                workspace_path: None,
                ..Default::default()
            },
        );
        store.save_setting("workspace_index_v1", &idx).unwrap();

        let removed = sweep_ephemeral_side_chats(&store).unwrap();
        assert_eq!(removed, 1);
        assert!(store.conversation_exists(&regular).unwrap());
        assert!(!store.conversation_exists(&side).unwrap());
        let after = index(&store).unwrap();
        assert!(after.tasks.contains_key(&regular));
        assert!(!after.tasks.contains_key(&side));
    }

    #[test]
    fn failed_side_chat_deletion_keeps_retry_marker_for_next_sweep() {
        let temp = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(&temp.path().join("sidechat-retry.sqlite")).unwrap();
        let blocked = store.create_conversation().unwrap().id;
        let removable = store.create_conversation().unwrap().id;
        let mut idx = index(&store).unwrap();
        for id in [&blocked, &removable] {
            idx.tasks.insert(
                id.clone(),
                TaskMeta {
                    side_chat: true,
                    ..Default::default()
                },
            );
        }
        store.save_setting("workspace_index_v1", &idx).unwrap();
        store
            .connection
            .execute_batch(&format!(
                "CREATE TRIGGER fail_side_delete BEFORE DELETE ON conversations
                 WHEN OLD.id='{blocked}' BEGIN SELECT RAISE(ABORT, 'locked'); END;"
            ))
            .unwrap();

        assert!(sweep_ephemeral_side_chats(&store).is_err());
        assert!(store.conversation_exists(&blocked).unwrap());
        assert!(!store.conversation_exists(&removable).unwrap());
        let after_fail = index(&store).unwrap();
        assert!(after_fail.tasks.get(&blocked).is_some_and(|t| t.side_chat));
        assert!(!after_fail.tasks.contains_key(&removable));

        store
            .connection
            .execute_batch("DROP TRIGGER fail_side_delete")
            .unwrap();
        assert_eq!(sweep_ephemeral_side_chats(&store).unwrap(), 1);
        assert!(!store.conversation_exists(&blocked).unwrap());
        assert!(!index(&store).unwrap().tasks.contains_key(&blocked));
    }

    #[test]
    fn isolated_worktree_binding_survives_repair_and_detached_flag() {
        let temp = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(&temp.path().join("wt.sqlite")).unwrap();
        let id = store.create_conversation().unwrap().id;
        let mut data = WorkspaceIndex::default();
        data.projects.push(Project {
            id: "p".into(),
            name: "first".into(),
            path: "/first".into(),
        });
        data.tasks.insert(
            id.clone(),
            TaskMeta {
                detached: true,
                workspace_path: Some("/isolated/worktree".into()),
                ..Default::default()
            },
        );
        store.save_setting("workspace_index_v1", &data).unwrap();
        assert!(repair_index(&store).unwrap().tasks[&id].project_id.is_none());
        assert_eq!(
            task_workspace(&store, &id).unwrap().as_deref(),
            Some("/isolated/worktree")
        );
    }

    #[test]
    fn tracks_project_used_at_on_save_and_conversation_activity() {
        let temp = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(&temp.path().join("mru-project.sqlite")).unwrap();
        let dir_a = temp.path().join("proj-a");
        let dir_b = temp.path().join("proj-b");
        std::fs::create_dir(&dir_a).unwrap();
        std::fs::create_dir(&dir_b).unwrap();

        let mut a = Project {
            id: String::new(),
            name: "A".into(),
            path: dir_a.to_string_lossy().into_owned(),
        };
        let mut b = Project {
            id: String::new(),
            name: "B".into(),
            path: dir_b.to_string_lossy().into_owned(),
        };
        save_project_record(&store, &mut a).unwrap();
        let idx_after_b = save_project_record(&store, &mut b).unwrap();
        assert!(
            idx_after_b.project_used_at.get(&b.id).unwrap()
                > idx_after_b.project_used_at.get(&a.id).unwrap()
        );

        let chat_a = store.create_conversation().unwrap().id;
        file_task(&store, &chat_a, Some(&a.id)).unwrap();
        // Re-touching B puts B back on top, then activity in A puts A on top.
        record_last_project_for_path(&store, &b.path).unwrap();
        touch_conversation_project(&store, &chat_a).unwrap();
        let idx = index(&store).unwrap();
        assert!(idx.project_used_at.get(&a.id).unwrap() > idx.project_used_at.get(&b.id).unwrap());
        assert_eq!(idx.last_project_id.as_deref(), Some(a.id.as_str()));
    }

    #[test]
    fn bind_background_task_auto_registers_unlisted_workspace_folder() {
        let temp = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(&temp.path().join("voice-bg-ws.sqlite")).unwrap();
        let existing_dir = temp.path().join("agent test");
        let default_dir = temp.path().join("Documents");
        std::fs::create_dir(&existing_dir).unwrap();
        std::fs::create_dir(&default_dir).unwrap();

        let existing = select_task_workspace(&store, existing_dir.to_str().unwrap(), None).unwrap();
        let conv1 = store.create_conversation().unwrap().id;
        bind_background_task_workspace(&store, &conv1, None, Some(default_dir.to_str().unwrap()))
            .unwrap();

        let canonical_default = dunce::canonicalize(&default_dir)
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let idx = index(&store).unwrap();
        let docs_proj = idx
            .projects
            .iter()
            .find(|p| p.path == canonical_default)
            .expect("Documents folder should be auto-registered as a project");
        assert_eq!(docs_proj.name, "Documents");
        // Filed under Documents, NOT healed into `agent test`.
        assert_eq!(
            idx.tasks.get(&conv1).and_then(|t| t.project_id.as_deref()),
            Some(docs_proj.id.as_str())
        );
        assert_eq!(
            task_workspace(&store, &conv1).unwrap().as_deref(),
            Some(canonical_default.as_str())
        );
        // Main window's active project stays untouched.
        assert_eq!(
            idx.last_project_id.as_deref(),
            Some(existing.project.id.as_str())
        );

        // A second background task in the same folder reuses the registered project.
        let conv2 = store.create_conversation().unwrap().id;
        bind_background_task_workspace(&store, &conv2, None, Some(default_dir.to_str().unwrap()))
            .unwrap();
        let idx2 = index(&store).unwrap();
        assert_eq!(idx2.projects.len(), 2);
        assert_eq!(
            idx2.tasks.get(&conv2).and_then(|t| t.project_id.as_deref()),
            Some(docs_proj.id.as_str())
        );
    }
}
