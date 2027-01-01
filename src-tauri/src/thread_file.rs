//! A thread as a file, to go on with it on another computer: what was said, and
//! if wanted the work in its folder that exists only here.
use crate::{store::now, workspace_ui as ws, AppState};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::Emitter;

type R<T> = Result<T, String>;
const KIND: &str = "lmcode.thread/1";
const LIMIT: u64 = 96 * 1024 * 1024;
/// Commits and edits that are not on a server yet.
const CODE: u64 = 40 * 1024 * 1024;
const MESSAGES: usize = 20_000;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    kind: String,
    exported_at: i64,
    title: String,
    #[serde(default)]
    project: Option<String>,
    messages: Vec<Said>,
    #[serde(default)]
    code: Option<Code>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Said {
    role: String,
    content: String,
    #[serde(default)]
    reasoning: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    created_at: i64,
    #[serde(default)]
    error: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Code {
    #[serde(default)]
    remote: Option<String>,
    #[serde(default)]
    branch: String,
    /// The last real commit.
    commit: String,
    /// The same, or a commit on top of it that holds the edits.
    tip: String,
    /// A Git bundle. Missing when everything is on a server already.
    #[serde(default)]
    bundle: Option<String>,
}
impl Code {
    fn edits(&self) -> bool {
        self.tip != self.commit
    }
}

/// Runs Git in a folder with some extra environment.
async fn git(folder: &Path, env: &[(&str, &str)], arguments: &[&str]) -> R<String> {
    let mut command = tokio::process::Command::new("git");
    command.args(["-c", "core.hooksPath=/dev/null", "-c", "gc.auto=0", "-c", "transfer.fsckObjects=true"]).args(arguments).current_dir(folder);
    command.env("GIT_TERMINAL_PROMPT", "0").env("LC_ALL", "C").envs(env.iter().copied()).stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let done = tokio::time::timeout(std::time::Duration::from_secs(120), command.output())
        .await
        .map_err(|_| "Git took too long.")?
        .map_err(|error| format!("Git could not start: {error}"))?;
    if done.status.success() {
        return Ok(String::from_utf8_lossy(&done.stdout).trim_end().to_string());
    }
    let said = String::from_utf8_lossy(&done.stderr);
    Err(said.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("Git failed.").trim().chars().take(300).collect())
}
fn hash(text: &str) -> bool {
    (40..=64).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_hexdigit())
}
/// Without a name or a password someone put into the address.
fn plain_address(address: &str) -> String {
    match address.split_once("://") {
        Some((scheme, rest)) => {
            let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
            format!("{scheme}://{}/{path}", host.rsplit('@').next().unwrap_or(host))
        }
        None => address.into(),
    }
}

/// Packs the commits and edits of a folder. Nothing in the repository changes.
async fn pack(folder: &Path) -> R<Option<Code>> {
    let Ok(root) = git(folder, &[], &["rev-parse", "--show-toplevel"]).await else { return Ok(None) };
    let root = PathBuf::from(root);
    let commit = git(&root, &[], &["rev-parse", "HEAD"]).await.map_err(|_| "This repository has no commit yet.")?;
    let branch = git(&root, &[], &["branch", "--show-current"]).await?;
    let remote = git(&root, &[], &["remote", "get-url", "origin"]).await.ok().map(|address| plain_address(&address));
    let objects = git(&root, &[], &["rev-parse", "--path-format=absolute", "--git-path", "objects"]).await?;
    let scratch = tempfile::tempdir().map_err(|e| e.to_string())?;
    let own = scratch.path().join("objects");
    std::fs::create_dir(&own).map_err(|e| e.to_string())?;
    let (own, index) = (own.to_string_lossy().into_owned(), scratch.path().join("index").to_string_lossy().into_owned());
    let env = [
        ("GIT_OBJECT_DIRECTORY", own.as_str()), ("GIT_ALTERNATE_OBJECT_DIRECTORIES", objects.as_str()), ("GIT_INDEX_FILE", index.as_str()),
        ("GIT_AUTHOR_NAME", "LM Code"), ("GIT_AUTHOR_EMAIL", "lmcode@localhost"), ("GIT_COMMITTER_NAME", "LM Code"), ("GIT_COMMITTER_EMAIL", "lmcode@localhost"),
    ];
    git(&root, &env, &["read-tree", "HEAD"]).await?;
    git(&root, &env, &["add", "--all"]).await?;
    let tree = git(&root, &env, &["write-tree"]).await?;
    let tip = if tree == git(&root, &env, &["rev-parse", "HEAD^{tree}"]).await? { commit.clone() } else { git(&root, &env, &["commit-tree", &tree, "-p", &commit, "-m", "Edits that were not committed yet"]).await? };
    let new = git(&root, &env, &["rev-list", "--count", &tip, "--not", "--remotes"]).await?;
    let bundle = if new == "0" {
        None
    } else {
        // A bundle needs a name for what it holds. It is gone again right after.
        let name = format!("refs/lmcode/moving-{}", uuid::Uuid::new_v4().simple());
        let file = scratch.path().join("bundle");
        git(&root, &env, &["update-ref", &name, &tip]).await?;
        let made = git(&root, &env, &["bundle", "create", "--quiet", &file.to_string_lossy(), &name, "--not", "--remotes"]).await;
        let gone = git(&root, &env, &["update-ref", "-d", &name]).await;
        made.and(gone)?;
        if std::fs::metadata(&file).map_err(|e| e.to_string())?.len() > CODE {
            return Err("The commits that are only on this computer are larger than 40 MB. Push the branch first, then only your latest edits have to travel.".into());
        }
        Some(base64::engine::general_purpose::STANDARD.encode(std::fs::read(&file).map_err(|e| e.to_string())?))
    };
    Ok(Some(Code { remote, branch, commit, tip, bundle }))
}

/// Puts the commits into a repository and returns nothing but a problem.
async fn unpack(root: &Path, code: &Code, offline: bool) -> R<()> {
    if !hash(&code.commit) || !hash(&code.tip) {
        return Err("The code in this file is damaged.".into());
    }
    let known = |id: String| async move { git(root, &[], &["cat-file", "-e", &format!("{id}^{{commit}}")]).await.is_ok() };
    let Some(bundle) = &code.bundle else {
        if !known(code.tip.clone()).await && !offline {
            let _ = git(root, &[], &["fetch", "--quiet", "--all"]).await;
        }
        return if known(code.tip.clone()).await { Ok(()) } else { Err("This project does not have the commit the thread worked on. Fetch from the server, or check that it is the same repository.".into()) };
    };
    let bytes = base64::engine::general_purpose::STANDARD.decode(bundle).map_err(|_| "The code in this file is damaged.")?;
    let scratch = tempfile::tempdir().map_err(|e| e.to_string())?;
    let file = scratch.path().join("bundle");
    std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
    let file = file.to_string_lossy().into_owned();
    if git(root, &[], &["bundle", "verify", "--quiet", &file]).await.is_err() && !offline {
        let _ = git(root, &[], &["fetch", "--quiet", "--all"]).await;
    }
    git(root, &[], &["bundle", "verify", "--quiet", &file]).await.map_err(|_| "This project is missing the commits the thread builds on. Fetch from the server, or check that it is the same repository.")?;
    // Objects only. The worktree gives them a branch.
    git(root, &[], &["bundle", "unbundle", &file]).await?;
    if known(code.tip.clone()).await { Ok(()) } else { Err("The code in this file is damaged.".into()) }
}

fn read(path: &Path) -> R<File> {
    let size = std::fs::metadata(path).map_err(|e| format!("Could not open the file: {e}"))?.len();
    if size > LIMIT {
        return Err("This file is too large for a thread.".into());
    }
    let value: Value = serde_json::from_slice(&std::fs::read(path).map_err(|e| format!("Could not read the file: {e}"))?).map_err(|_| "This is not a thread of LM Code.")?;
    let file = if value["kind"] == KIND {
        serde_json::from_value(value)
    } else if value["schemaVersion"].is_u64() && value["conversation"].is_object() {
        // What “Export thread” writes as JSON.
        serde_json::from_value::<Vec<Said>>(value["messages"].clone())
            .map(|messages| File { kind: KIND.into(), exported_at: value["exportedAt"].as_i64().unwrap_or_default(), title: value["conversation"]["title"].as_str().unwrap_or_default().into(), project: None, messages, code: None })
    } else {
        return Err("This is not a thread of LM Code.".into());
    };
    let mut file: File = file.map_err(|_| "This thread is damaged or was made by a newer version.")?;
    file.messages.retain(|said| matches!(said.role.as_str(), "user" | "assistant" | "tool"));
    if file.messages.is_empty() || file.messages.len() > MESSAGES {
        return Err("There are no messages in this file.".into());
    }
    file.title = file.title.chars().filter(|c| !c.is_control()).take(160).collect::<String>().trim().to_string();
    Ok(file)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    title: String,
    project: Option<String>,
    messages: usize,
    exported_at: i64,
    branch: Option<String>,
    remote: Option<String>,
    /// There are changes that were not committed.
    edits: bool,
}
#[tauri::command]
pub async fn read_thread_file(path: String) -> R<Preview> {
    let file = tokio::task::spawn_blocking(move || read(Path::new(&path))).await.map_err(|e| e.to_string())??;
    Ok(Preview {
        messages: file.messages.iter().filter(|said| said.role != "tool").count(),
        branch: file.code.as_ref().map(|code| if code.branch.is_empty() { code.commit.chars().take(7).collect() } else { code.branch.clone() }),
        remote: file.code.as_ref().and_then(|code| code.remote.clone()),
        edits: file.code.as_ref().is_some_and(Code::edits),
        title: file.title, project: file.project, exported_at: file.exported_at,
    })
}

#[tauri::command]
pub async fn save_thread_file(state: tauri::State<'_, AppState>, id: String, path: String, code: bool) -> R<()> {
    save(&state, &id, Path::new(&path), code).await
}
async fn save(state: &AppState, id: &str, path: &Path, code: bool) -> R<()> {
    if state.session_runs.is_active(id)? {
        return Err("Wait for the answer, or stop it first.".into());
    }
    let (title, project, folder, messages) = {
        let store = state.database()?;
        let thread = store.conversation(id)?.ok_or("Thread no longer exists.")?;
        let index = ws::index(&store)?;
        let project = index.tasks.get(id).and_then(|meta| meta.project_id.as_ref()).and_then(|id| index.projects.iter().find(|project| &project.id == id)).map(|project| project.name.clone());
        let messages = store.messages(id)?.into_iter().map(|m| Said { role: m.role, content: m.content, reasoning: m.reasoning, status: m.status, created_at: m.created_at, error: m.error }).collect();
        (thread.title, project, ws::task_workspace(&store, id)?.filter(|folder| !folder.is_empty()), messages)
    };
    let code = match folder.filter(|_| code) {
        Some(folder) => pack(Path::new(&folder)).await?,
        None => None,
    };
    let file = File { kind: KIND.into(), exported_at: now(), title, project, messages, code };
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let bytes = serde_json::to_vec(&file).map_err(|e| e.to_string())?;
        if bytes.len() as u64 > LIMIT {
            return Err("This thread is too large for a file.".to_string());
        }
        crate::export::save_bytes(&path, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    id: String,
    /// The thread is there, but something about it is not.
    warning: Option<String>,
}
#[tauri::command]
pub async fn open_thread_file(app: tauri::AppHandle, state: tauri::State<'_, AppState>, path: String, project_id: Option<String>, code: bool) -> R<Opened> {
    let opened = bring(&state, Path::new(&path), project_id.as_deref(), code).await?;
    let _ = app.emit("threads-changed", ());
    Ok(opened)
}
async fn bring(state: &AppState, path: &Path, project: Option<&str>, code: bool) -> R<Opened> {
    let path = path.to_path_buf();
    let file = tokio::task::spawn_blocking(move || read(&path)).await.map_err(|e| e.to_string())??;
    let (id, root, offline) = {
        let store = state.database()?;
        let root = match project {
            Some(id) => Some(ws::project_workspace(&store, Some(id))?.ok_or("Choose the project again. This one is gone.")?),
            None => None,
        };
        let id = store.create_conversation()?.id;
        let added = (|| {
            ws::bind_background_task_workspace(&store, &id, project, None)?;
            store.bring_messages(&id, &file.messages.iter().map(|said| {
                // Whatever was going on there is not going on here.
                let status = match said.status.as_str() { "error" => "error", "interrupted" | "streaming" => "interrupted", _ => "complete" };
                (said.role.as_str(), said.content.as_str(), said.reasoning.as_str(), status, said.created_at, said.error.as_deref())
            }).collect::<Vec<_>>())?;
            store.save_conversation_tools(&id, &store.new_thread_tools(root.is_some())?)?;
            if file.title.is_empty() || file.title == "New conversation" { Ok(()) } else { store.rename_conversation(&id, &file.title) }
        })();
        if let Err(error) = added {
            let _ = store.delete_conversation(&id);
            return Err(error);
        }
        (id, root, store.setting::<bool>("offline_mode")?)
    };
    let mut warning = None;
    if let (true, Some(code), Some(root)) = (code, &file.code, root) {
        let done = async {
            unpack(Path::new(&root), code, offline).await?;
            let made = crate::worktrees::create(state, &id, crate::worktrees::Start::moved(&code.tip, &code.branch, &file.title)).await?;
            if code.edits() {
                // The edits go back to where they were: in the files, not in a commit.
                git(Path::new(made.path()), &[], &["reset", "--quiet", "--mixed", &code.commit]).await?;
            }
            Ok::<_, String>(())
        };
        if let Err(error) = done.await {
            warning = Some(format!("The messages are here, but not the code: {error}"));
        }
    }
    Ok(Opened { id, warning })
}

#[cfg(test)]
mod tests;
