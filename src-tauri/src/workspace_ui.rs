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
    pub project_id: Option<String>,
    pub archived: bool,
    pub pinned: bool,
    #[serde(default)]
    pub side_chat: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_path: Option<String>,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceIndex {
    pub projects: Vec<Project>,
    pub tasks: BTreeMap<String, TaskMeta>,
    #[serde(default)]
    pub last_project_id: Option<String>,
    #[serde(default)]
    pub project_used_at: BTreeMap<String, i64>,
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
    std::fs::canonicalize(path).unwrap_or_else(|_| {
        path.parent()
            .and_then(|parent| std::fs::canonicalize(parent).ok())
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
    let _guard = WORKSPACE_INDEX_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut data: WorkspaceIndex = store.setting("workspace_index_v1")?;
    // Chats always file under a folder: a conversation whose task meta is
    // missing or points at a deleted project is healed into the first project
    // on the next index read (covers script-created and otherwise unfiled rows).
    let reservations = removal_reservations(store)?;
    if let Some(project) = data
        .projects
        .iter()
        .find(|project| !path_is_reserved(std::path::Path::new(&project.path), &reservations))
    {
        let mut healed = false;
        for conversation in store.list_conversations()? {
            let filed = data
                .tasks
                .get(&conversation.id)
                .and_then(|task| task.project_id.as_ref())
                .is_some_and(|id| data.projects.iter().any(|p| &p.id == id));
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
    let mut data: WorkspaceIndex = store.setting("workspace_index_v1")?;
    let stale_ids: Vec<String> = data
        .tasks
        .iter()
        .filter(|(_, meta)| meta.side_chat)
        .map(|(id, _)| id.clone())
        .collect();
    if stale_ids.is_empty() {
        return Ok(0);
    }
    let mut removed = 0usize;
    for id in &stale_ids {
        let _ = store.delete_conversation(id);
        data.tasks.remove(id);
        removed += 1;
    }
    store.save_setting("workspace_index_v1", &data)?;
    Ok(removed)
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
        data.tasks.entry(id.to_string()).or_default().project_id = Some(project.clone());
        touch_project(&mut data, &project);
        data.last_project_id = Some(project);
        store.save_setting("workspace_index_v1", &data)?;
    }
    Ok(())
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
    meta.side_chat = false;
    let valid = meta
        .project_id
        .as_ref()
        .is_some_and(|id| data.projects.iter().any(|p| &p.id == id));
    if !valid {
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
    let project = data.tasks.get(id).and_then(|t| t.project_id.as_ref());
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
        entry.project_id = Some(pid.to_string());
        entry.workspace_path = None;
    } else if let Some(path) = workspace_path.map(str::trim).filter(|p| !p.is_empty()) {
        if let Ok(canonical) = std::fs::canonicalize(path) {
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
                entry.project_id = Some(pid);
                entry.workspace_path = None;
            } else {
                let entry = data.tasks.entry(conversation_id.to_string()).or_default();
                entry.workspace_path = Some(path.to_string());
            }
        } else {
            let entry = data.tasks.entry(conversation_id.to_string()).or_default();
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
        std::fs::canonicalize(path).map_err(|e| format!("Cannot verify worktree location: {e}"))?;
    for (id, task) in &data.tasks {
        if id == owner {
            continue;
        }
        let project = data
            .projects
            .iter()
            .find(|project| Some(&project.id) == task.project_id.as_ref());
        if let Some(project) = project {
            let selected = match std::fs::canonicalize(&project.path) {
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
    let projects = index(&*state.database()?)?.projects;
    let mut branches = std::collections::HashMap::new();
    for project in projects {
        if project.path.is_empty() || !project_ids.contains(&project.id) {
            continue;
        }
        if let Ok(output) = git(&project.path, &["branch", "--show-current"]).await {
            let branch = output.trim();
            let label = if branch.is_empty() {
                "Detached HEAD"
            } else {
                branch
            };
            branches.insert(project.id, label.to_owned());
        }
    }
    Ok(branches)
}

/// Resolve only registered folders, without loading diffs or changing branches.
#[tauri::command]
pub async fn project_repositories(
    state: tauri::State<'_, crate::AppState>,
) -> Result<std::collections::HashMap<String, String>, String> {
    let projects = index(&*state.database()?)?.projects;
    let mut roots = std::collections::HashMap::new();
    for project in projects {
        if project.path.is_empty() {
            continue;
        }
        if let Ok(root) = git(&project.path, &["rev-parse", "--show-toplevel"]).await {
            roots.insert(project.id, root.trim_end().to_owned());
        }
    }
    Ok(roots)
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
        std::fs::canonicalize(&project.path).map_err(|e| format!("Cannot open project: {e}"))?;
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
    Ok(data)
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
    let path = std::fs::canonicalize(path).map_err(|e| format!("Cannot open workspace: {e}"))?;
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
    if !data.projects.iter().any(|p| p.id == project.id) {
        data.projects.push(project.clone());
    }
    if let Some(id) = conversation_id {
        data.tasks.entry(id.to_string()).or_default().project_id = Some(project.id.clone());
    }
    touch_project(&mut data, &project.id);
    data.last_project_id = Some(project.id.clone());
    store.save_setting("workspace_index_v1", &data)?;
    store.save_workspace_path(&path)?;
    Ok(WorkspaceSelection {
        workspace: data,
        project,
    })
}

#[tauri::command]
pub async fn remove_project(
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> Result<WorkspaceIndex, String> {
    let _guard = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the active operation.")?;
    let store = state.database()?;
    let mut data = index(&store)?;
    for (conversation_id, task) in &data.tasks {
        if task.project_id.as_deref() == Some(&id) {
            crate::git_tools::ensure_no_conversation_worktree(&store, conversation_id)?;
        }
    }
    if let Some(project) = data.projects.iter().find(|project| project.id == id) {
        crate::document_index::forget_project(&store, &project.path)?;
    }
    data.projects.retain(|p| p.id != id);
    data.project_used_at.remove(&id);
    if data.last_project_id.as_deref() == Some(&id) {
        data.last_project_id = None;
    }
    for task in data.tasks.values_mut() {
        if task.project_id.as_deref() == Some(&id) {
            task.project_id = None;
        }
    }
    store.save_setting("workspace_index_v1", &data)?;
    Ok(data)
}

pub fn remove_task_meta(store: &crate::store::Store, id: &str) -> Result<(), String> {
    let mut data = index(store)?;
    if data.tasks.remove(id).is_some() {
        store.save_setting("workspace_index_v1", &data)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn save_task_meta(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    meta: TaskMeta,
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

#[tauri::command(async)]
pub fn workspace_inspect(
    state: tauri::State<'_, crate::AppState>,
    path: String,
    directory: bool,
    workspace_id: Option<String>,
    root: Option<String>,
) -> Result<Value, String> {
    let store = state.database()?;
    let saved = store.workspace_path()?;
    let index = index(&store)?;
    drop(store);
    let (id, bound, revision) =
        resolve_search_root(&index, &saved, workspace_id.as_deref(), root.as_deref())?;
    let value = crate::workspace::Workspace::open(&bound)?.call(
        if directory { "list_files" } else { "read_file" },
        if directory {
            json!({"path": path})
        } else {
            json!({"path": path, "line_count": 500})
        },
    )?;
    Ok(stamp(value, &id, &bound, revision))
}

#[tauri::command(async)]
pub fn workspace_search(
    state: tauri::State<'_, crate::AppState>,
    query: String,
    workspace_id: Option<String>,
    root: Option<String>,
) -> Result<Value, String> {
    let store = state.database()?;
    let saved = store.workspace_path()?;
    let index = index(&store)?;
    drop(store);
    let (id, bound, revision) =
        resolve_search_root(&index, &saved, workspace_id.as_deref(), root.as_deref())?;
    let value =
        crate::workspace::Workspace::open(&bound)?.call("search_files", json!({"query": query}))?;
    Ok(stamp(value, &id, &bound, revision))
}

pub(crate) async fn git(root: &str, args: &[&str]) -> Result<String, String> {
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
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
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
        ) -> Result<Vec<u8>, String> {
            let mut retained = Vec::new();
            let mut chunk = vec![0u8; 8192];
            loop {
                let n = reader.read(&mut chunk).await.map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                retained.extend_from_slice(&chunk[..n.min(limit.saturating_sub(retained.len()))]);
            }
            Ok(retained)
        }
        let (output, errors) = tokio::join!(capture(stdout, LIMIT as usize), capture(stderr, 8192));
        let output = output?;
        let errors = errors?;
        let status = child.wait().await.map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(String::from_utf8_lossy(&errors)
                .chars()
                .take(2000)
                .collect());
        }
        Ok(String::from_utf8_lossy(&output)
            .chars()
            .take(200_000)
            .collect())
    };
    tokio::time::timeout(std::time::Duration::from_secs(15), operation)
        .await
        .map_err(|_| "Git timed out.")?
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
    },
    WorktreeRemove {
        path: String,
        confirmed: bool,
    },
    WorktreePrune,
    GhPullRequests,
    GhIssues {
        #[serde(default)]
        state: Option<String>,
    },
    GhIssueDetail {
        number: u64,
    },
    GhIssueMeta,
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

fn gh_available() -> bool {
    std::env::var_os("PATH")
        .into_iter()
        .flat_map(|p| std::env::split_paths(&p).collect::<Vec<_>>())
        .any(|p| {
            crate::execution::executable(
                &p.join(if cfg!(windows) { "gh.exe" } else { "gh" })
                    .to_string_lossy(),
            )
        })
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
    if !gh_available() {
        return Err("GitHub CLI (gh) is not installed or not on PATH.".into());
    }
    let mut cmd = tokio::process::Command::new("gh");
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
    tokio::time::timeout(std::time::Duration::from_secs(20), operation)
        .await
        .map_err(|_| "GitHub CLI timed out.")?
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

async fn gh_repo_info(root: &str) -> Result<(String, String, String, String), String> {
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

fn normalize_graphql_issue_node(node: &Value, repo_name: &str) -> Value {
    let labels = node
        .pointer("/labels/nodes")
        .and_then(Value::as_array)
        .map(|arr| arr.clone())
        .unwrap_or_default();
    let assignees = node
        .pointer("/assignees/nodes")
        .and_then(Value::as_array)
        .map(|arr| arr.clone())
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

fn parse_worktrees(output: &str) -> Vec<Value> {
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
            }
        }
        if !path.is_empty() {
            result.push(json!({
                "path": path,
                "head": head,
                "branch": branch,
                "bare": bare,
                "detached": detached,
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
) -> Result<Value, String> {
    let _guard = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the active operation.")?;
    let root = bound_root(&state, &root)?;
    perform_git_action(&root, request).await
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
            if std::fs::canonicalize(root).map_err(|e| e.to_string())?
                != std::fs::canonicalize(repository.trim()).map_err(|e| e.to_string())?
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
                git(root, &["worktree", "add", "-b", &branch, trimmed_path]).await?;
            } else {
                git(root, &["worktree", "add", trimmed_path, &branch]).await?;
            }
        }
        GitAction::WorktreeRemove { path, confirmed } => {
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
            let target_canon = std::fs::canonicalize(trimmed_path).ok();
            let matched = existing.iter().find(|entry| {
                let p = entry["path"].as_str().unwrap_or("");
                p == trimmed_path
                    || target_canon
                        .as_ref()
                        .zip(std::fs::canonicalize(p).ok().as_ref())
                        .is_some_and(|(a, b)| a == b)
            });
            let Some(entry) = matched else {
                return Err("Worktree path is not registered with this repository.".into());
            };
            if entry["main"].as_bool() == Some(true) {
                return Err("Cannot remove the main repository worktree.".into());
            }
            git(root, &["worktree", "remove", trimmed_path]).await?;
        }
        GitAction::WorktreePrune => {
            git(root, &["worktree", "prune"]).await?;
        }
        GitAction::GhIssues { state } => {
            let filter = validate_issue_state_filter(state.as_deref())?;
            if let Ok((owner, name, nwo, repo_url)) = gh_repo_info(root).await {
                let states = match filter {
                    "open" => json!(["OPEN"]),
                    "closed" => json!(["CLOSED"]),
                    _ => json!(["OPEN", "CLOSED"]),
                };
                let query = r#"
query($owner: String!, $name: String!, $states: [IssueState!], $limit: Int!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    url
    issues(first: $limit, states: $states, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        id
        number
        title
        state
        stateReason
        url
        createdAt
        updatedAt
        closedAt
        author { login avatarUrl }
        assignees(first: 5) { nodes { login avatarUrl } }
        labels(first: 20) { nodes { name color description } }
        comments { totalCount }
      }
    }
  }
}"#;
                if let Ok(parsed) = run_gh_graphql(
                    root,
                    query,
                    json!({ "owner": owner, "name": name, "states": states, "limit": 100 }),
                )
                .await
                {
                    let nodes = parsed
                        .pointer("/data/repository/issues/nodes")
                        .and_then(Value::as_array);
                    if let Some(arr) = nodes {
                        let issues: Vec<Value> = arr
                            .iter()
                            .filter(|n| !n.is_null())
                            .map(|n| normalize_graphql_issue_node(n, &nwo))
                            .collect();
                        let host = parse_repo_host(&repo_url);
                        return Ok(json!({
                            "issues": issues,
                            "repo": { "nameWithOwner": nwo, "url": repo_url, "host": host },
                        }));
                    }
                }
            }
            let output = run_gh(
                root,
                &[
                    "issue",
                    "list",
                    "--state",
                    filter,
                    "--limit",
                    "100",
                    "--json",
                    "number,title,state,url,author,labels,assignees,updatedAt,createdAt",
                ],
            )
            .await?;
            let issues: Value = serde_json::from_str(&output)
                .map_err(|e| format!("Could not parse GitHub CLI output: {e}"))?;
            return Ok(json!({ "issues": issues }));
        }
        GitAction::GhIssueDetail { number } => {
            let _ = validate_issue_number(number)?;
            let (owner, name, nwo, repo_url) = gh_repo_info(root).await?;
            let query = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      id
      number
      title
      state
      stateReason
      url
      body
      createdAt
      updatedAt
      closedAt
      author { login avatarUrl }
      assignees(first: 10) { nodes { login avatarUrl } }
      labels(first: 30) { nodes { name color description } }
      reactionGroups { content viewerHasReacted reactors { totalCount } }
      comments(first: 100) {
        totalCount
        nodes {
          id
          author { login avatarUrl }
          body
          createdAt
          updatedAt
          url
          reactionGroups { content viewerHasReacted reactors { totalCount } }
        }
      }
      timelineItems(
        first: 100,
        itemTypes: [
          LABELED_EVENT,
          UNLABELED_EVENT,
          ASSIGNED_EVENT,
          UNASSIGNED_EVENT,
          CLOSED_EVENT,
          REOPENED_EVENT,
          RENAMED_TITLE_EVENT,
          MILESTONED_EVENT,
          DEMILESTONED_EVENT,
          CROSS_REFERENCED_EVENT,
          REFERENCED_EVENT
        ]
      ) {
        nodes {
          __typename
          ... on LabeledEvent { createdAt actor { login avatarUrl } label { name color } }
          ... on UnlabeledEvent { createdAt actor { login avatarUrl } label { name color } }
          ... on AssignedEvent {
            createdAt
            actor { login avatarUrl }
            assignee { ... on User { login avatarUrl } }
          }
          ... on UnassignedEvent {
            createdAt
            actor { login avatarUrl }
            assignee { ... on User { login avatarUrl } }
          }
          ... on ClosedEvent { createdAt actor { login avatarUrl } stateReason }
          ... on ReopenedEvent { createdAt actor { login avatarUrl } }
          ... on RenamedTitleEvent { createdAt actor { login avatarUrl } previousTitle currentTitle }
          ... on MilestonedEvent { createdAt actor { login avatarUrl } milestoneTitle }
          ... on DemilestonedEvent { createdAt actor { login avatarUrl } milestoneTitle }
          ... on CrossReferencedEvent {
            createdAt
            actor { login avatarUrl }
            source {
              __typename
              ... on Issue { number title url repository { nameWithOwner } }
              ... on PullRequest { number title url repository { nameWithOwner } }
            }
          }
          ... on ReferencedEvent {
            createdAt
            actor { login avatarUrl }
            commit { messageHeadline abbreviatedOid url }
          }
        }
      }
    }
  }
}"#;
            let parsed = run_gh_graphql(
                root,
                query,
                json!({ "owner": owner, "name": name, "number": number }),
            )
            .await?;
            let node = parsed
                .pointer("/data/repository/issue")
                .filter(|v| !v.is_null())
                .ok_or("Issue not found.")?;
            let labels = node
                .pointer("/labels/nodes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let assignees = node
                .pointer("/assignees/nodes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let comments_total = node
                .pointer("/comments/totalCount")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let comments: Vec<Value> = node
                .pointer("/comments/nodes")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter(|c| !c.is_null())
                        .map(|c| {
                            json!({
                                "id": c.get("id").cloned().unwrap_or(Value::Null),
                                "author": c.get("author").cloned().unwrap_or(Value::Null),
                                "body": c.get("body").cloned().unwrap_or(Value::String(String::new())),
                                "createdAt": c.get("createdAt").cloned().unwrap_or(Value::Null),
                                "updatedAt": c.get("updatedAt").cloned().unwrap_or(Value::Null),
                                "url": c.get("url").cloned().unwrap_or(Value::Null),
                                "reactions": normalize_graphql_reactions(c.get("reactionGroups")),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let events: Vec<Value> = node
                .pointer("/timelineItems/nodes")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(normalize_graphql_timeline_item)
                        .collect()
                })
                .unwrap_or_default();
            return Ok(json!({
                "issue": {
                    "id": node.get("id").cloned().unwrap_or(Value::Null),
                    "number": node.get("number").cloned().unwrap_or(Value::Null),
                    "title": node.get("title").cloned().unwrap_or(Value::Null),
                    "state": node.get("state").cloned().unwrap_or(Value::Null),
                    "stateReason": node.get("stateReason").cloned().unwrap_or(Value::Null),
                    "url": node.get("url").cloned().unwrap_or(Value::Null),
                    "body": node.get("body").cloned().unwrap_or(Value::String(String::new())),
                    "createdAt": node.get("createdAt").cloned().unwrap_or(Value::Null),
                    "updatedAt": node.get("updatedAt").cloned().unwrap_or(Value::Null),
                    "closedAt": node.get("closedAt").cloned().unwrap_or(Value::Null),
                    "author": node.get("author").cloned().unwrap_or(Value::Null),
                    "assignees": assignees,
                    "labels": labels,
                    "commentsCount": comments_total,
                    "reactions": normalize_graphql_reactions(node.get("reactionGroups")),
                    "comments": comments,
                    "events": events,
                    "repo": nwo,
                    "repoUrl": repo_url,
                }
            }));
        }
        GitAction::GhIssueMeta => {
            let (owner, name, nwo, repo_url) = gh_repo_info(root).await?;
            let query = r#"
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    labels(first: 100, orderBy: { field: NAME, direction: ASC }) {
      nodes { name color description }
    }
    assignableUsers(first: 50) {
      nodes { login avatarUrl }
    }
  }
}"#;
            let parsed =
                run_gh_graphql(root, query, json!({ "owner": owner, "name": name })).await?;
            let labels = parsed
                .pointer("/data/repository/labels/nodes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let assignees = parsed
                .pointer("/data/repository/assignableUsers/nodes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            return Ok(json!({
                "labels": labels,
                "assignableUsers": assignees,
                "repo": { "nameWithOwner": nwo, "url": repo_url, "host": parse_repo_host(&repo_url) },
            }));
        }
        GitAction::GhIssueComment { number, body } => {
            let num = validate_issue_number(number)?;
            if body.trim().is_empty() {
                return Err("Comment body cannot be empty.".into());
            }
            if body.len() > 65_536 {
                return Err("Comment body is too long.".into());
            }
            run_gh_with_options(
                root,
                &["issue", "comment", &num, "--body-file", "-"],
                Some(body.as_bytes()),
                20_000,
            )
            .await?;
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhIssueCreate {
            title,
            body,
            labels,
        } => {
            let trimmed_title = title.trim();
            if trimmed_title.is_empty() || trimmed_title.len() > 256 || trimmed_title.contains('\0')
            {
                return Err("Issue title is required.".into());
            }
            if body.len() > 65_536 {
                return Err("Issue body is too long.".into());
            }
            let valid_labels: Vec<String> = labels
                .iter()
                .map(|l| validate_label_name(l))
                .collect::<Result<_, _>>()?;
            let mut args: Vec<String> = vec![
                "issue".into(),
                "create".into(),
                "--title".into(),
                trimmed_title.into(),
                "--body-file".into(),
                "-".into(),
            ];
            for label in valid_labels {
                args.push("--label".into());
                args.push(label);
            }
            let refs: Vec<&str> = args.iter().map(String::as_str).collect();
            let output = run_gh_with_options(root, &refs, Some(body.as_bytes()), 20_000).await?;
            return Ok(json!({ "ok": true, "url": output.trim() }));
        }
        GitAction::GhIssueState { number, state } => {
            let num = validate_issue_number(number)?;
            match state.trim().to_ascii_lowercase().as_str() {
                "open" => {
                    run_gh(root, &["issue", "reopen", &num]).await?;
                }
                "closed" | "completed" => {
                    run_gh(root, &["issue", "close", &num, "--reason", "completed"]).await?;
                }
                "not_planned" | "not-planned" => {
                    run_gh(root, &["issue", "close", &num, "--reason", "not planned"]).await?;
                }
                _ => return Err("Invalid target issue state.".into()),
            }
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhIssueLabels {
            number,
            add,
            remove,
        } => {
            let num = validate_issue_number(number)?;
            let valid_add: Vec<String> = add
                .iter()
                .map(|l| validate_label_name(l))
                .collect::<Result<_, _>>()?;
            let valid_remove: Vec<String> = remove
                .iter()
                .map(|l| validate_label_name(l))
                .collect::<Result<_, _>>()?;
            if valid_add.is_empty() && valid_remove.is_empty() {
                return Ok(json!({ "ok": true }));
            }
            let mut args: Vec<String> = vec!["issue".into(), "edit".into(), num];
            for label in valid_add {
                args.push("--add-label".into());
                args.push(label);
            }
            for label in valid_remove {
                args.push("--remove-label".into());
                args.push(label);
            }
            let refs: Vec<&str> = args.iter().map(String::as_str).collect();
            run_gh(root, &refs).await?;
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhIssueAssignees {
            number,
            add,
            remove,
        } => {
            let num = validate_issue_number(number)?;
            let valid_add: Vec<String> = add
                .iter()
                .map(|l| validate_github_login(l))
                .collect::<Result<_, _>>()?;
            let valid_remove: Vec<String> = remove
                .iter()
                .map(|l| validate_github_login(l))
                .collect::<Result<_, _>>()?;
            if valid_add.is_empty() && valid_remove.is_empty() {
                return Ok(json!({ "ok": true }));
            }
            let mut args: Vec<String> = vec!["issue".into(), "edit".into(), num];
            for login in valid_add {
                args.push("--add-assignee".into());
                args.push(login);
            }
            for login in valid_remove {
                args.push("--remove-assignee".into());
                args.push(login);
            }
            let refs: Vec<&str> = args.iter().map(String::as_str).collect();
            run_gh(root, &refs).await?;
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhIssueReaction {
            subject_id,
            content,
            remove,
        } => {
            let valid_id = validate_graphql_id(&subject_id)?;
            let valid_content = validate_reaction_content(&content)?;
            let query = if remove {
                r#"mutation($subjectId: ID!, $content: ReactionContent!) {
  removeReaction(input: { subjectId: $subjectId, content: $content }) {
    subject { id }
  }
}"#
            } else {
                r#"mutation($subjectId: ID!, $content: ReactionContent!) {
  addReaction(input: { subjectId: $subjectId, content: $content }) {
    subject { id }
  }
}"#
            };
            run_gh_graphql(
                root,
                query,
                json!({ "subjectId": valid_id, "content": valid_content }),
            )
            .await?;
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhPullRequests => {
            let output = run_gh(
                root,
                &[
                    "pr",
                    "list",
                    "--limit",
                    "100",
                    "--json",
                    "number,title,state,url,headRefName,author,labels,updatedAt,createdAt,additions,deletions,isDraft",
                ],
            )
            .await?;
            let prs: Value = serde_json::from_str(&output)
                .map_err(|e| format!("Could not parse GitHub CLI output: {e}"))?;
            return Ok(json!({ "pullRequests": prs }));
        }
        GitAction::Init => {
            if git(root, &["rev-parse", "--is-inside-work-tree"])
                .await
                .ok()
                .is_none_or(|value| value.trim() != "true")
            {
                git(root, &["init"]).await?;
            }
        }
    }
    inspect_git(root, None).await
}

fn status_files(status: &str) -> Vec<Value> {
    // Porcelain -z emits literal paths (including spaces, newlines and quotes).
    // Renames have a second NUL-delimited original path.
    let mut records = status.split('\0').filter(|part| !part.is_empty());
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

pub(crate) async fn inspect_git(root: &str, branch: Option<&str>) -> Result<Value, String> {
    // A missing executable/permission failure is an error; a normal folder is
    // an intentional empty state, not a raw Git stderr banner.
    match git(root, &["rev-parse", "--is-inside-work-tree"]).await {
        Ok(value) if value.trim() == "true" => (),
        Ok(_) => {
            return Ok(
                json!({"repository":false,"branch":"","branches":[],"upstream":null,"status":"","diff":"","files":[]}),
            )
        }
        Err(error) if error.contains("not a git repository") => {
            return Ok(
                json!({"repository":false,"branch":"","branches":[],"upstream":null,"status":"","diff":"","files":[]}),
            )
        }
        Err(error) => return Err(error),
    }
    if let Some(branch) = branch {
        if branch.starts_with('-') || branch.len() > 240 || branch.trim().is_empty() {
            return Err("Invalid branch.".into());
        }
        git(root, &["check-ref-format", "--branch", branch]).await?;
        // Never force checkout, reset, or discard changes.
        git(root, &["switch", branch]).await?;
    }
    // Working tree versus HEAD covers staged and unstaged edits; a repository
    // without commits has no HEAD, so combine staged and unstaged diffs.
    let diff = match git(
        root,
        &[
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
        Ok(diff) => diff,
        // An unborn repository still has staged changes. Diff against Git's
        // empty tree as well as the working tree rather than losing the index.
        Err(_) => {
            let staged = git(
                root,
                &[
                    "diff",
                    "--relative",
                    "--cached",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-color",
                    "--",
                    ".",
                ],
            )
            .await?;
            let unstaged = git(
                root,
                &[
                    "diff",
                    "--relative",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-color",
                    "--",
                    ".",
                ],
            )
            .await?;
            format!("{staged}{unstaged}")
        }
    };
    let prefix = git(root, &["rev-parse", "--show-prefix"])
        .await?
        .trim_end_matches('\n')
        .to_string();
    let files = status_files(
        &git(
            root,
            &[
                "status",
                "--porcelain=v1",
                "-z",
                "--untracked-files=all",
                "--",
                ".",
            ],
        )
        .await?,
    )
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
    let branch = git(root, &["branch", "--show-current"])
        .await?
        .trim()
        .to_string();
    let mut branches = git(
        root,
        &["for-each-ref", "--format=%(refname:short)", "refs/heads/"],
    )
    .await?
    .lines()
    .map(str::to_string)
    .collect::<Vec<_>>();
    if !branch.is_empty() && !branches.contains(&branch) {
        branches.push(branch.clone());
    }
    let upstream = git(
        root,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .await
    .ok()
    .map(|value| value.trim().to_string())
    .filter(|value| !value.is_empty());
    let (ahead, behind) = if upstream.is_some() {
        git(
            root,
            &["rev-list", "--left-right", "--count", "HEAD...@{u}"],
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
    let remotes = git(root, &["remote", "-v"])
        .await
        .ok()
        .map(|out| parse_remotes(&out))
        .unwrap_or_default();
    let stashes = git(root, &["stash", "list", "--format=%gd%x00%gs"])
        .await
        .ok()
        .map(|out| parse_stashes(&out))
        .unwrap_or_default();
    let worktrees = git(root, &["worktree", "list", "--porcelain"])
        .await
        .ok()
        .map(|out| parse_worktrees(&out))
        .unwrap_or_default();
    let user_name = git(root, &["config", "--get", "user.name"])
        .await
        .ok()
        .map(|v| v.trim().to_string())
        .unwrap_or_default();
    let user_email = git(root, &["config", "--get", "user.email"])
        .await
        .ok()
        .map(|v| v.trim().to_string())
        .unwrap_or_default();
    let repo_root = git(root, &["rev-parse", "--show-toplevel"])
        .await
        .ok()
        .map(|v| v.trim().to_string())
        .unwrap_or_else(|| root.to_string());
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
        "stagedTree": git(root, &["write-tree"]).await.ok().map(|v| v.trim().to_string()),
        "branches": branches,
        "status": git(root, &["status", "--short", "--untracked-files=all", "--", "."]).await?,
        "files": files,
        "truncated": diff.chars().count() >= 200_000,
        "diff": diff.chars().take(200_000).collect::<String>(),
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
    let canonical_root = std::fs::canonicalize(&bound)
        .map_err(|e| format!("Could not resolve the workspace folder: {e}"))?;
    let canonical = std::fs::canonicalize(&absolute)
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
            },
        );
        store.save_setting("workspace_index_v1", &data).unwrap();
        let healed = index(&store).unwrap();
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
            },
        )
        .await
        .unwrap();
        assert_eq!(added_wt["worktrees"].as_array().unwrap().len(), 2);
        assert!(perform_git_action(
            work_str,
            GitAction::WorktreeRemove {
                path: work_str.into(),
                confirmed: true,
            }
        )
        .await
        .is_err());
        let removed_wt = perform_git_action(
            work_str,
            GitAction::WorktreeRemove {
                path: wt_str.into(),
                confirmed: true,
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

        let canonical_default = std::fs::canonicalize(&default_dir)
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
