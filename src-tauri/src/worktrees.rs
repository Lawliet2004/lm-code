//! Worktrees that threads work in, so their edits do not mix.
//!
//! A worktree made here is remembered with the thread it belongs to. Cleanup
//! only looks at those, never at worktrees someone made by hand, and it keeps
//! every one that holds work Git could not bring back. Branches always stay, so
//! a thread whose worktree was removed gets it again when it continues.
use crate::{
    store::{now, Store},
    workspace_ui::{self as ws, git},
    AppState,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const SETTINGS: &str = "worktree_settings_v1";
const MADE: &str = "worktrees_made_v1";
const REPORT: &str = "worktree_cleanup_report_v1";
const DAY: i64 = 86_400_000;
/// A slow remote must not hold up a new thread for long.
const FETCH: Duration = Duration::from_secs(12);
const FORGET_AFTER: i64 = 360 * DAY;
const SETUP: Duration = Duration::from_secs(600);
type R<T> = Result<T, String>;

/// Git locks shared repository files while it adds or removes a worktree.
static CHANGING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Copy, Default, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Submodules {
    #[default]
    Recursive,
    TopLevel,
    None,
}

/// Which local changes keep a worktree from being cleaned up.
#[derive(Clone, Copy, Default, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Keep {
    /// Edits and new files. Ignored files may go.
    #[default]
    Uncommitted,
    /// Edits to files Git knows. New files may go.
    Tracked,
    /// Ignored files such as `.env` as well, except installed packages and build output.
    Any,
}

#[derive(Clone, Default, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Cleanup {
    pub deleted_threads: bool,
    pub merged: bool,
    pub unchanged: bool,
    pub inactive_days: Option<u32>,
    pub settled_days: Option<u32>,
    pub keep: Keep,
}
impl Cleanup {
    pub fn any(&self) -> bool {
        self.deleted_threads
            || self.merged
            || self.unchanged
            || self.inactive_days.is_some()
            || self.settled_days.is_some()
    }
}

#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Where new worktrees go. Empty means the app's own data folder.
    pub location: String,
    pub branch_prefix: String,
    /// Begin at the newest commit of the branch's remote.
    pub start_from_remote: bool,
    pub submodules: Submodules,
    /// Ignored files to copy along, such as `.env*`.
    pub copy_files: Vec<String>,
    pub cleanup: Cleanup,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            location: String::new(),
            branch_prefix: "lmcode".into(),
            start_from_remote: false,
            submodules: Submodules::default(),
            copy_files: Vec::new(),
            cleanup: Cleanup::default(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Made {
    pub repository: String,
    pub path: String,
    /// The project's own folder inside the worktree.
    pub folder: String,
    pub branch: String,
    /// What the branch started from, by name and by commit.
    pub base: String,
    pub start: String,
    pub conversation: String,
    pub created_at: i64,
    /// Cleaned up. The branch is still there.
    #[serde(default)]
    pub removed_at: Option<i64>,
}

pub fn settings(store: &Store) -> R<Settings> {
    store.setting(SETTINGS)
}
fn made(store: &Store) -> R<BTreeMap<String, Made>> {
    store.setting(MADE)
}
/// The newest worktree of a thread, also when it has been cleaned up.
fn of_thread(store: &Store, conversation: &str) -> R<Option<Made>> {
    Ok(made(store)?
        .into_values()
        .filter(|item| item.conversation == conversation)
        .max_by_key(|item| item.created_at))
}
/// The worktree a thread works in. It may belong to another thread that shares it.
fn where_it_works(store: &Store, conversation: &str) -> R<Option<Made>> {
    let Some(folder) = ws::task_workspace(store, conversation)? else { return Ok(None) };
    Ok(made(store)?.into_values().filter(|item| item.folder == folder).max_by_key(|item| item.created_at))
}
/// Threads besides its own that still work in a worktree.
fn guests<'a>(index: &'a ws::WorkspaceIndex, item: &'a Made) -> impl Iterator<Item = &'a String> {
    index.tasks.iter().filter(|(id, task)| {
        *id != &item.conversation && !task.archived && task.workspace_path.as_deref().is_some_and(|folder| Path::new(folder).starts_with(&item.path))
    }).map(|(id, _)| id)
}
fn remember(store: &Store, change: impl FnOnce(&mut BTreeMap<String, Made>)) -> R<()> {
    let mut all = made(store)?;
    change(&mut all);
    store.save_setting(MADE, &all)
}

fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}
/// `~` stands for the home folder. Anything else has to be a full path.
pub(crate) fn full_path(text: &str) -> R<PathBuf> {
    let text = text.trim();
    let path = match text.strip_prefix('~') {
        Some("") => home().ok_or("Cannot find your home folder.")?,
        Some(rest) if rest.starts_with(['/', '\\']) => home()
            .ok_or("Cannot find your home folder.")?
            .join(rest.trim_start_matches(['/', '\\'])),
        _ => PathBuf::from(text),
    };
    if !path.is_absolute() || text.contains('\0') || text.len() > 1024 {
        return Err("Enter a full folder path, such as ~/worktrees.".into());
    }
    Ok(path)
}
fn root(state: &AppState, settings: &Settings) -> R<PathBuf> {
    if settings.location.trim().is_empty() {
        Ok(state.data_dir.join("worktrees"))
    } else {
        full_path(&settings.location)
    }
}

fn check(settings: &mut Settings) -> R<()> {
    settings.location = settings.location.trim().to_string();
    if !settings.location.is_empty() {
        full_path(&settings.location)?;
    }
    settings.branch_prefix = settings.branch_prefix.trim().trim_matches('/').to_string();
    let prefix = &settings.branch_prefix;
    if prefix.len() > 40
        || prefix.starts_with('-')
        || prefix.contains("..")
        || prefix.contains("//")
        || prefix.ends_with(".lock")
        || !prefix.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'))
    {
        return Err("Use letters, digits, - _ . and / in the branch prefix.".into());
    }
    settings.copy_files.retain_mut(|name| {
        *name = name.trim().to_string();
        !name.is_empty()
    });
    if settings.copy_files.len() > 20
        || settings.copy_files.iter().any(|name| {
            name.len() > 120 || Path::new(name).is_absolute() || name.contains("..") || glob::Pattern::new(name).is_err()
        })
    {
        return Err("List up to 20 files inside the project, such as .env or config/*.local.".into());
    }
    for days in [&mut settings.cleanup.inactive_days, &mut settings.cleanup.settled_days].into_iter().flatten() {
        *days = (*days).min(3650);
    }
    Ok(())
}

/* Making one ----------------------------------------------------------- */

const FILLER: &[&str] = &[
    "a", "an", "and", "are", "as", "at", "be", "can", "could", "do", "does", "for", "from", "have", "hey", "hi", "i", "in", "is", "it",
    "its", "just", "let", "lets", "like", "me", "my", "need", "now", "of", "on", "or", "our", "please", "so", "some", "that", "the",
    "them", "then", "there", "this", "to", "us", "want", "we", "with", "would", "you", "your",
];
/// A few telling words of the first message: "fix-cart-total-rounding".
pub(crate) fn slug(text: &str) -> String {
    let text = crate::conversation_title::normalize_title_prompt(text).unwrap_or_default();
    let words: Vec<String> = text
        .split_whitespace()
        .filter(|word| !word.contains("://"))
        .flat_map(|word| word.split(|c: char| !c.is_ascii_alphanumeric() && c != '\''))
        .map(|word| word.replace('\'', "").to_ascii_lowercase())
        .filter(|word| !word.is_empty())
        .take(60)
        .collect();
    let telling = words.iter().filter(|word| !FILLER.contains(&word.as_str()));
    let mut name = String::new();
    for word in telling.take(5) {
        if !name.is_empty() && name.len() + word.len() + 1 > 40 {
            break;
        }
        if !name.is_empty() {
            name.push('-');
        }
        name.extend(word.chars().take(40));
    }
    if name.is_empty() {
        "thread".into()
    } else {
        name
    }
}

async fn branch_exists(repository: &str, branch: &str) -> bool {
    git(repository, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{branch}")])
        .await
        .is_ok()
}
async fn free_branch(repository: &str, wanted: &str) -> R<String> {
    git(repository, &["check-ref-format", "--branch", wanted])
        .await
        .map_err(|_| format!("“{wanted}” is not a valid branch name."))?;
    for number in 1..200 {
        let name = if number == 1 { wanted.to_string() } else { format!("{wanted}-{number}") };
        if !branch_exists(repository, &name).await {
            return Ok(name);
        }
    }
    Err("Too many branches with this name. Choose another one.".into())
}

async fn commit_of(repository: &str, name: &str) -> Option<String> {
    git(repository, &["rev-parse", "--verify", "--quiet", "--end-of-options", &format!("{name}^{{commit}}")])
        .await
        .ok()
        .map(|commit| commit.trim().to_string())
        .filter(|commit| !commit.is_empty())
}

/// The name and commit a new branch starts at.
async fn starting_point(repository: &str, wanted: Option<&str>, remote: bool, offline: bool) -> R<(String, String)> {
    let base = match wanted.map(str::trim).filter(|name| !name.is_empty()) {
        Some(name) if name.starts_with('-') || name.len() > 240 || name.chars().any(char::is_control) => {
            return Err("Choose a branch to start from.".into())
        }
        Some(name) => name.to_string(),
        None => match git(repository, &["branch", "--show-current"]).await?.trim() {
            "" => "HEAD".into(),
            name => name.to_string(),
        },
    };
    if remote {
        let upstream = git(repository, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", &format!("{base}@{{upstream}}")])
            .await
            .map(|name| name.trim().to_string());
        let tracked = match upstream {
            Ok(name) if name.contains('/') => Some(name),
            _ => {
                let name = format!("origin/{base}");
                commit_of(repository, &name).await.map(|_| name)
            }
        };
        if let Some(name) = tracked {
            if !offline {
                if let Some((remote, branch)) = name.split_once('/') {
                    // The last known commit is good enough without a connection.
                    let _ = tokio::time::timeout(FETCH, ws::fetch_quietly(repository, remote, branch)).await;
                }
            }
            if let Some(commit) = commit_of(repository, &name).await {
                return Ok((name, commit));
            }
        }
    }
    let commit = commit_of(repository, &base).await.ok_or_else(|| {
        if wanted.is_some() {
            format!("Cannot find the branch “{base}”.")
        } else {
            "This repository has no commits yet. Commit once before using worktrees.".into()
        }
    })?;
    Ok((base, commit))
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Start {
    /// A branch to start from. The current one when left out.
    base: Option<String>,
    /// A name for the new branch. It is made from the message when left out.
    branch: Option<String>,
    message: String,
    /// A command to finish before the agent starts, such as `npm install`.
    setup: Option<String>,
}
impl Start {
    /// For a thread that comes from another computer. Its commits are here already.
    pub(crate) fn moved(commit: &str, branch: &str, name: &str) -> Self {
        Self { base: Some(commit.into()), branch: Some(branch.trim().to_string()).filter(|name| !name.is_empty()), message: name.into(), setup: None }
    }
    /// For a task that starts by itself and has a name instead of a message.
    pub(crate) fn named(name: &str, base: &str, setup: &str) -> Self {
        let given = |text: &str| Some(text.trim().to_string()).filter(|text| !text.is_empty() && text != "HEAD");
        Self { base: given(base), branch: None, message: name.into(), setup: given(setup) }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Created {
    path: String,
    folder: String,
    branch: String,
    base: String,
    /// The worktree is there, but something about it is not.
    warning: Option<String>,
    workspace: ws::WorkspaceIndex,
}

impl Created {
    pub(crate) fn path(&self) -> &str {
        &self.path
    }
}

fn valid_thread(id: &str) -> R<()> {
    if id.is_empty() || id.len() > 128 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') {
        return Err("Invalid thread.".into());
    }
    Ok(())
}

/// Gives a thread a worktree of its own and moves it there. It stays in its project.
pub async fn create(state: &AppState, conversation: &str, start: Start) -> R<Created> {
    valid_thread(conversation)?;
    if !crate::git_tools::available() {
        return Err("Install Git to use worktrees.".into());
    }
    let (settings, folder, offline, beside) = {
        let store = state.database()?;
        if !store.conversation_exists(conversation)? {
            return Err("This thread no longer exists.".into());
        }
        if of_thread(&store, conversation)?.is_some_and(|item| item.removed_at.is_none()) {
            return Err("This thread already has its own worktree.".into());
        }
        crate::git_tools::ensure_no_conversation_worktree(&store, conversation)
            .map_err(|_| "This thread already has its own worktree.".to_string())?;
        let folder = ws::task_workspace(&store, conversation)?
            .filter(|path| !path.is_empty())
            .ok_or("Choose a project for this thread first.")?;
        (settings(&store)?, folder, store.setting::<bool>("offline_mode")?, where_it_works(&store, conversation)?)
    };
    let checkout = git(&folder, &["rev-parse", "--show-toplevel"])
        .await
        .map_err(|_| "This project is not a Git repository, so it cannot have worktrees.")?;
    let checkout = std::fs::canonicalize(checkout.trim()).map_err(|e| e.to_string())?;
    let inside = std::fs::canonicalize(&folder)
        .map_err(|e| e.to_string())?
        .strip_prefix(&checkout)
        .map_err(|_| "This project's folder is outside its repository.")?
        .to_path_buf();
    // A thread that leaves a shared worktree goes on from its branch, but the
    // new worktree belongs to the project, not to the one it leaves.
    let from = start.base.clone().or_else(|| beside.as_ref().map(|item| item.branch.clone()));
    let repository = match &beside {
        Some(item) => std::fs::canonicalize(&item.repository).map_err(|e| e.to_string())?,
        None => checkout,
    };
    let repository_text = repository.to_string_lossy().into_owned();
    let (base, commit) = starting_point(&repository_text, from.as_deref(), settings.start_from_remote && beside.is_none(), offline).await?;

    let short = slug(&start.message);
    let wanted = match start.branch.as_deref().map(str::trim).filter(|name| !name.is_empty()) {
        Some(name) => name.to_string(),
        None if settings.branch_prefix.is_empty() => short,
        None => format!("{}/{short}", settings.branch_prefix),
    };
    let root = root(state, &settings)?;
    if root.starts_with(&repository) {
        return Err("Worktrees cannot be inside the repository. Change their location in Settings → Worktrees.".into());
    }
    let changing = CHANGING.lock().await;
    let branch = free_branch(&repository_text, &wanted).await?;
    let name = repository.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| "repository".into());
    let leaf = branch.rsplit('/').next().unwrap_or("thread").to_string();
    let parent = root.join(name);
    std::fs::create_dir_all(&parent).map_err(|e| format!("Cannot create {}: {e}", parent.display()))?;
    let path = (1..200)
        .map(|number| parent.join(if number == 1 { leaf.clone() } else { format!("{leaf}-{number}") }))
        .find(|path| !path.exists())
        .ok_or("Too many worktrees with this name. Choose another branch name.")?;
    let path_text = path.to_string_lossy().into_owned();
    let folder = if inside.as_os_str().is_empty() { path.clone() } else { path.join(&inside) };

    // Known before Git writes anything, so an interruption leaves a trace.
    remember(&*state.database()?, |all| {
        all.insert(
            path_text.clone(),
            Made {
                repository: repository_text.clone(),
                path: path_text.clone(),
                folder: folder.to_string_lossy().into_owned(),
                branch: branch.clone(),
                base: base.clone(),
                start: commit.clone(),
                conversation: conversation.to_string(),
                created_at: now(),
                removed_at: None,
            },
        );
    })?;
    if let Err(error) = check_out(&repository_text, &["worktree", "add", "--no-track", "-b", &branch, &path_text, &commit]).await {
        remember(&*state.database()?, |all| { all.remove(&path_text); })?;
        return Err(format!("Git could not create the worktree: {}", error.trim()));
    }
    let mut problems = Vec::new();
    if let Err(error) = fill_submodules(&path, settings.submodules).await {
        problems.push(format!("Submodules are missing: {}", error.trim()));
    }
    if let Err(error) = copy_ignored(&repository, &path, &settings.copy_files).await {
        problems.push(error);
    }
    if !folder.is_dir() {
        // A project folder that is not committed does not exist in the worktree.
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    }
    let workspace = ws::work_in_folder(&*state.database()?, conversation, Some(&folder.to_string_lossy()))?;
    // Setup can take minutes. Other threads need not wait for it.
    drop(changing);
    if let Some(command) = start.setup.as_deref().map(str::trim).filter(|command| !command.is_empty()) {
        if let Err(error) = set_up(&folder, command).await {
            problems.push(error);
        }
    }
    Ok(Created {
        path: path_text,
        folder: folder.to_string_lossy().into_owned(),
        branch,
        base,
        warning: (!problems.is_empty()).then(|| problems.join(" ")),
        workspace,
    })
}

/// Runs the project's own setup command. The person wrote or imported it.
async fn set_up(folder: &Path, command: &str) -> R<()> {
    crate::enterprise::guard::feature(lmcode_enterprise_core::policy::ToolCategory::Terminal)?;
    let done = own_command(folder, command, SETUP).await.map_err(|error| format!("Setup failed: {error}"))?;
    if done.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(if done.stderr.is_empty() { &done.stdout } else { &done.stderr }).into_owned();
    let last = said.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("no message").trim();
    Err(format!("Setup failed: {}", last.chars().take(300).collect::<String>()))
}

/// Runs a command the user wrote in settings, in the shell of the system.
pub(crate) async fn own_command(folder: &Path, command: &str, limit: Duration) -> R<std::process::Output> {
    if command.len() > 4000 || command.contains('\0') {
        return Err("The command is too long.".into());
    }
    let mut shell = if cfg!(windows) {
        let mut shell = tokio::process::Command::new("cmd");
        shell.args(["/D", "/S", "/C", command]);
        shell
    } else {
        let mut shell = tokio::process::Command::new("/bin/sh");
        shell.args(["-c", command]);
        shell
    };
    shell
        .current_dir(folder)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    shell.creation_flags(0x08000000);
    tokio::time::timeout(limit, shell.output())
        .await
        .map_err(|_| format!("it took longer than {} minutes and was stopped.", limit.as_secs() / 60))?
        .map_err(|error| format!("it could not start: {error}"))
}

async fn fill_submodules(path: &Path, depth: Submodules) -> R<()> {
    if depth == Submodules::None || !path.join(".gitmodules").is_file() {
        return Ok(());
    }
    let mut args = vec!["submodule", "update", "--init"];
    if depth == Submodules::Recursive {
        args.push("--recursive");
    }
    git(&path.to_string_lossy(), &args).await.map(|_| ())
}

/// Runs a Git command that writes a whole working tree, with one worker for each processor.
/// A number the person set in Git stays.
async fn check_out(repository: &str, args: &[&str]) -> R<String> {
    if git(repository, &["config", "--get", "checkout.workers"]).await.is_ok_and(|set| !set.trim().is_empty()) {
        return git(repository, args).await;
    }
    git(repository, &[&["-c", "checkout.workers=0"], args].concat()).await
}

/// Copies files Git ignores, such as `.env`, so the project runs right away.
async fn copy_ignored(repository: &Path, path: &Path, names: &[String]) -> R<()> {
    if names.is_empty() {
        return Ok(());
    }
    let patterns: Vec<_> = names.iter().filter_map(|name| glob::Pattern::new(name).ok()).collect();
    let listed = git(&repository.to_string_lossy(), &["ls-files", "--others", "--ignored", "--exclude-standard", "-z"]).await?;
    let mut failed = Vec::new();
    for name in listed
        .split('\0')
        .filter(|name| {
            let file = name.rsplit('/').next().unwrap_or(name);
            !name.is_empty() && patterns.iter().any(|p| p.matches(name) || !p.as_str().contains('/') && p.matches(file))
        })
        .take(100)
    {
        let (from, to) = (repository.join(name), path.join(name));
        let plain = from.symlink_metadata().is_ok_and(|meta| meta.is_file() && meta.len() < 20_000_000);
        if !plain || to.exists() {
            continue;
        }
        let copied = to.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| std::fs::copy(&from, &to).map(|_| ()));
        if copied.is_err() {
            failed.push(name.to_string());
        }
    }
    if failed.is_empty() {
        Ok(())
    } else {
        Err(format!("Could not copy {}.", failed.join(", ")))
    }
}

/// Brings a worktree back before its thread continues.
pub async fn ensure(state: &AppState, conversation: &str) -> R<()> {
    let found = {
        let store = state.database()?;
        let Some(found) = where_it_works(&store, conversation)? else { return Ok(()) };
        found
    };
    if Path::new(&found.folder).is_dir() {
        return Ok(());
    }
    if !Path::new(&found.repository).is_dir() {
        return Err(format!("The project of this thread is no longer at {}.", found.repository));
    }
    let _changing = CHANGING.lock().await;
    git(&found.repository, &["worktree", "prune"]).await?;
    if let Some(parent) = Path::new(&found.path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let result = if branch_exists(&found.repository, &found.branch).await {
        check_out(&found.repository, &["worktree", "add", &found.path, &found.branch]).await
    } else {
        check_out(&found.repository, &["worktree", "add", "--no-track", "-b", &found.branch, &found.path, &found.start]).await
    };
    result.map_err(|error| format!("The worktree of this thread was removed and could not be made again: {}", error.trim()))?;
    let settings = settings(&*state.database()?)?;
    let _ = fill_submodules(Path::new(&found.path), settings.submodules).await;
    let _ = copy_ignored(Path::new(&found.repository), Path::new(&found.path), &settings.copy_files).await;
    std::fs::create_dir_all(&found.folder).map_err(|e| e.to_string())?;
    remember(&*state.database()?, |all| {
        if let Some(item) = all.get_mut(&found.path) {
            item.removed_at = None;
        }
    })
}

/* Looking at them ------------------------------------------------------ */

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadRef {
    id: String,
    title: String,
    archived: bool,
    running: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    path: String,
    branch: String,
    head: String,
    main: bool,
    detached: bool,
    locked: bool,
    missing: bool,
    threads: Vec<ThreadRef>,
    /// Set for worktrees LM Code made.
    made: Option<Made>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    name: String,
    root: String,
    project_id: String,
    worktrees: Vec<Entry>,
    /// Threads whose worktree was cleaned up. Continuing one brings it back.
    resting: usize,
}

fn same_place(a: &str, b: &str) -> bool {
    a == b || std::fs::canonicalize(a).ok().zip(std::fs::canonicalize(b).ok()).is_some_and(|(a, b)| a == b)
}

async fn overview(state: &AppState) -> R<Vec<Repository>> {
    let (projects, tasks, titles, made) = {
        let store = state.database()?;
        let index = ws::index(&store)?;
        let titles: HashMap<String, String> = store.list_conversations()?.into_iter().map(|c| (c.id, c.title)).collect();
        (index.projects, index.tasks, titles, made(&store)?)
    };
    let looked = futures_util::future::join_all(projects.iter().map(|project| async {
        if !Path::new(&project.path).is_dir() {
            return None;
        }
        let common = git(&project.path, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).await.ok()?;
        let list = git(&project.path, &["worktree", "list", "--porcelain"]).await.ok()?;
        Some((common.trim().to_string(), ws::parse_worktrees(&list)))
    }))
    .await;
    let mut seen = HashSet::new();
    let mut result: Vec<Repository> = Vec::new();
    let resolved = |path: &str| std::fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path));
    let folders: Vec<(String, PathBuf)> = tasks
        .iter()
        .filter(|(_, task)| !task.side_chat && task.parent_thread.is_none() && task.trashed_at.is_none())
        .filter_map(|(id, task)| {
            let folder = task.workspace_path.clone().filter(|path| !path.is_empty()).or_else(|| {
                projects.iter().find(|p| Some(&p.id) == task.project_id.as_ref()).map(|p| p.path.clone())
            })?;
            Some((id.clone(), resolved(&folder)))
        })
        .collect();
    for (project, found) in projects.iter().zip(looked) {
        let Some((common, list)) = found else { continue };
        if !seen.insert(common) {
            continue;
        }
        let roots: Vec<PathBuf> = list.iter().map(|item| resolved(item["path"].as_str().unwrap_or(""))).collect();
        let mut threads: Vec<Vec<ThreadRef>> = vec![Vec::new(); roots.len()];
        for (id, folder) in &folders {
            // The deepest match counts, because worktrees can sit inside one another.
            let best = roots.iter().enumerate().filter(|(_, root)| folder.starts_with(root)).max_by_key(|(_, root)| root.components().count());
            if let (Some((index, _)), Some(title)) = (best, titles.get(id)) {
                threads[index].push(ThreadRef {
                    id: id.clone(),
                    title: title.clone(),
                    archived: tasks[id].archived,
                    running: state.session_runs.is_active(id).unwrap_or(false),
                });
            }
        }
        let main = list.first().and_then(|item| item["path"].as_str()).unwrap_or(&project.path).to_string();
        // The project of the main checkout names the repository, not the worktree that was listed first.
        let owner = projects.iter().find(|p| same_place(&p.path, &main)).unwrap_or(project);
        result.push(Repository {
            name: owner.name.clone(),
            project_id: owner.id.clone(),
            resting: made.values().filter(|item| item.removed_at.is_some() && same_place(&item.repository, &main) && titles.contains_key(&item.conversation)).count(),
            worktrees: list
                .iter()
                .zip(threads)
                .map(|(item, threads)| {
                    let path = item["path"].as_str().unwrap_or("").to_string();
                    let flag = |name: &str| item[name].as_bool().unwrap_or(false);
                    Entry {
                        made: made.iter().find(|(known, _)| same_place(known, &path)).map(|(_, made)| made.clone()),
                        branch: item["branch"].as_str().unwrap_or("").to_string(),
                        head: item["head"].as_str().unwrap_or("").to_string(),
                        main: flag("main"),
                        detached: flag("detached"),
                        locked: flag("locked"),
                        missing: flag("prunable") || !Path::new(&path).is_dir(),
                        threads,
                        path,
                    }
                })
                .collect(),
            root: main,
        });
    }
    Ok(result)
}

/// Installed packages and build output. They can always be made again.
const REBUILT: &[&str] = &[
    "node_modules", "target", "dist", "build", "out", ".next", ".nuxt", ".turbo", ".cache", ".venv", "venv", "__pycache__",
    ".pytest_cache", ".mypy_cache", ".ruff_cache", ".gradle", ".parcel-cache", ".vite", "coverage", ".DS_Store",
];
fn is_rebuilt(path: &str) -> bool {
    path.split('/').any(|part| REBUILT.contains(&part))
}

#[derive(Default, Debug, PartialEq)]
struct Changes {
    edited: usize,
    new: usize,
    ignored: usize,
    /// The first changed files with Git's two letters, such as ` M src/app.ts`.
    files: Vec<String>,
}
const FILES_SHOWN: usize = 40;
impl Changes {
    fn read(status: &str) -> Self {
        let mut found = Self::default();
        let mut records = status.split('\0').filter(|record| record.len() > 3);
        while let Some(record) = records.next() {
            if !record.starts_with("!!") && found.files.len() < FILES_SHOWN {
                found.files.push(record.to_string());
            }
            match &record[..2] {
                "??" => found.new += 1,
                "!!" => found.ignored += usize::from(!is_rebuilt(record[3..].trim_end_matches('/'))),
                code => {
                    found.edited += 1;
                    // A rename is followed by the old name.
                    if code.contains(['R', 'C']) {
                        records.next();
                    }
                }
            }
        }
        found
    }
    fn protect(&self, keep: Keep) -> Option<String> {
        let count = |amount: usize, one: &str, many: &str| format!("{amount} {}", if amount == 1 { one } else { many });
        if self.edited > 0 {
            Some(format!("has {}", count(self.edited, "uncommitted change", "uncommitted changes")))
        } else if self.new > 0 && keep != Keep::Tracked {
            Some(format!("has {}", count(self.new, "new file", "new files")))
        } else if self.ignored > 0 && keep == Keep::Any {
            Some(format!("has {}", count(self.ignored, "ignored file", "ignored files")))
        } else {
            None
        }
    }
}
async fn changes(path: &str) -> R<Changes> {
    Ok(Changes::read(&git(path, &["--no-optional-locks", "status", "--porcelain", "-z", "--untracked-files=normal", "--ignored=matching"]).await?))
}

/// Bytes in a folder, or as far as a short look reaches.
fn size(path: &Path) -> (u64, bool) {
    let begun = Instant::now();
    let mut bytes = 0;
    let mut entries = 0usize;
    let mut open = vec![path.to_path_buf()];
    while let Some(folder) = open.pop() {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            entries += 1;
            if entries.is_multiple_of(512) && begun.elapsed() > Duration::from_secs(4) {
                return (bytes, true);
            }
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() {
                open.push(entry.path());
            } else {
                bytes += meta.len();
            }
        }
    }
    (bytes, false)
}

pub(crate) async fn default_branch(repository: &str) -> Option<String> {
    if let Ok(name) = git(repository, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).await {
        return Some(name.trim().to_string());
    }
    for name in ["origin/main", "origin/master", "main", "master"] {
        if commit_of(repository, name).await.is_some() {
            return Some(name.into());
        }
    }
    None
}
async fn is_ancestor(repository: &str, older: &str, newer: &str) -> bool {
    git(repository, &["merge-base", "--is-ancestor", older, newer]).await.is_ok()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    edited: usize,
    new: usize,
    ignored: usize,
    bytes: u64,
    /// The folder is larger than the short look could count.
    more: bool,
    subject: String,
    date: String,
    /// Commits the default branch does not have.
    ahead: Option<usize>,
    merged: bool,
    files: Vec<String>,
}

async fn details(path: &str) -> R<Details> {
    let found = changes(path).await?;
    let last = git(path, &["log", "-1", "--format=%s%x00%cI"]).await.unwrap_or_default();
    let (subject, date) = last.trim().split_once('\0').unwrap_or(("", ""));
    let base = default_branch(path).await;
    let ahead = match &base {
        Some(base) => git(path, &["rev-list", "--count", &format!("{base}..HEAD")]).await.ok().and_then(|n| n.trim().parse().ok()),
        None => None,
    };
    let folder = PathBuf::from(path);
    let (bytes, more) = tokio::task::spawn_blocking(move || size(&folder)).await.map_err(|e| e.to_string())?;
    Ok(Details {
        edited: found.edited,
        new: found.new,
        ignored: found.ignored,
        bytes,
        more,
        subject: subject.into(),
        date: date.into(),
        merged: ahead == Some(0),
        ahead,
        files: found.files,
    })
}

/* Removing ------------------------------------------------------------- */

/// Whether something still runs in this folder.
fn in_use(state: &AppState, path: &Path, conversation: Option<&str>) -> Option<&'static str> {
    if conversation.is_some_and(|id| state.session_runs.is_active(id).unwrap_or(true)) {
        return Some("its thread is working");
    }
    let open = crate::terminal_ui::folders(state);
    if open.iter().any(|folder| folder.starts_with(path)) {
        return Some("a terminal is open in it");
    }
    None
}

async fn remove(state: &AppState, item: &Made, force: bool) -> R<u64> {
    let _changing = CHANGING.lock().await;
    let path = PathBuf::from(&item.path);
    let bytes = {
        let path = path.clone();
        tokio::task::spawn_blocking(move || size(&path).0).await.unwrap_or(0)
    };
    if path.is_dir() {
        let mut args = vec!["worktree", "remove"];
        if force {
            args.push("--force");
        }
        args.push(&item.path);
        git(&item.repository, &args).await?;
    } else {
        git(&item.repository, &["worktree", "prune"]).await?;
    }
    remember(&*state.database()?, |all| {
        if let Some(known) = all.get_mut(&item.path) {
            known.removed_at = Some(now());
        }
    })?;
    Ok(bytes)
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    path: String,
    branch: String,
    /// Which rule applied, or what protected it.
    reason: String,
    #[serde(default)]
    bytes: u64,
}
#[derive(Clone, Default, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Report {
    pub at: i64,
    pub removed: Vec<Outcome>,
    pub kept: Vec<Outcome>,
    pub failed: Vec<Outcome>,
}

impl Report {
    pub fn bytes(&self) -> u64 {
        self.removed.iter().map(|outcome| outcome.bytes).sum()
    }
    pub fn failures(&self) -> Vec<String> {
        self.failed.iter().map(|outcome| format!("{}: {}", outcome.branch, outcome.reason)).collect()
    }
}

/// Why the rules want this worktree gone.
async fn rule(item: &Made, rules: &Cleanup, thread: Option<(&crate::store::Conversation, Option<&ws::TaskMeta>)>, time: i64) -> Option<String> {
    let Some((conversation, meta)) = thread else {
        return rules.deleted_threads.then(|| "its thread was deleted".into());
    };
    let past = |since: i64, days: u32| time - since >= i64::from(days) * DAY;
    if let Some(days) = rules.settled_days {
        if let Some(settled) = meta.and_then(|meta| meta.settled_at).filter(|at| conversation.updated_at <= *at) {
            if past(settled, days) {
                return Some("its thread is settled".into());
            }
        }
    }
    if let Some(days) = rules.inactive_days {
        let active = conversation.updated_at.max(meta.and_then(|meta| meta.active_at).unwrap_or(0)).max(item.created_at);
        if past(active, days) {
            return Some(format!("nothing happened for {days} {}", if days == 1 { "day" } else { "days" }));
        }
    }
    if rules.merged || rules.unchanged {
        let head = commit_of(&item.repository, &item.branch).await?;
        if head == item.start {
            // A thread that has only just begun has no commits either.
            return (rules.unchanged && past(conversation.updated_at.max(item.created_at), 1)).then(|| "it has no commits of its own".into());
        }
        if rules.merged {
            let main = default_branch(&item.repository).await?;
            if is_ancestor(&item.repository, &head, &main).await {
                return Some(format!("its branch is merged into {main}"));
            }
        }
    }
    None
}

/// Applies the cleanup rules, or only reports what they would do.
pub async fn sweep(state: &AppState, apply: bool) -> R<Report> {
    let (settings, all, threads, index) = {
        let store = state.database()?;
        let threads: HashMap<String, crate::store::Conversation> = store.list_conversations()?.into_iter().map(|c| (c.id.clone(), c)).collect();
        (settings(&store)?, made(&store)?, threads, ws::index(&store)?)
    };
    let rules = &settings.cleanup;
    let time = now();
    let mut report = Report { at: time, ..Default::default() };
    for item in all.values().filter(|item| item.removed_at.is_none()) {
        let thread = threads.get(&item.conversation).map(|c| (c, index.tasks.get(&c.id)));
        let Some(reason) = rule(item, rules, thread, time).await else { continue };
        let outcome = |reason: String, bytes: u64| Outcome { path: item.path.clone(), branch: item.branch.clone(), reason, bytes };
        let path = Path::new(&item.path);
        if !path.is_dir() {
            if apply {
                let _ = remove(state, item, false).await;
            }
            continue;
        }
        // Every other thread that works in this folder keeps it.
        let shared = guests(&index, item).any(|id| threads.contains_key(id));
        let protected = if let Some(use_) = in_use(state, path, thread.map(|_| item.conversation.as_str())) {
            Some(use_.to_string())
        } else if shared {
            Some("another thread works in it".into())
        } else {
            match changes(&item.path).await {
                Ok(found) => found.protect(rules.keep),
                // Unknown is not the same as clean.
                Err(error) => Some(format!("its state could not be read: {}", error.trim())),
            }
        };
        if let Some(why) = protected {
            report.kept.push(outcome(why, 0));
        } else if !apply {
            let folder = path.to_path_buf();
            let bytes = tokio::task::spawn_blocking(move || size(&folder).0).await.unwrap_or(0);
            report.removed.push(outcome(reason, bytes));
        } else {
            match remove(state, item, true).await {
                Ok(bytes) => report.removed.push(outcome(reason, bytes)),
                Err(error) => report.failed.push(outcome(error.trim().chars().take(300).collect(), 0)),
            }
        }
    }
    if apply {
        let store = state.database()?;
        store.save_setting(REPORT, &report)?;
        // Nothing can bring these back, so there is nothing left to remember.
        remember(&store, |all| {
            all.retain(|_, item| item.removed_at.is_none_or(|at| threads.contains_key(&item.conversation) && time - at < FORGET_AFTER || time - at < DAY));
        })?;
    }
    Ok(report)
}

/* Commands ------------------------------------------------------------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    settings: Settings,
    default_location: String,
    report: Option<Report>,
}

#[tauri::command(async)]
pub fn worktree_settings(state: tauri::State<'_, AppState>, settings: Option<Settings>) -> R<SettingsView> {
    let store = state.database()?;
    if let Some(mut next) = settings {
        check(&mut next)?;
        store.save_setting(SETTINGS, &next)?;
    }
    Ok(SettingsView {
        settings: self::settings(&store)?,
        default_location: state.data_dir.join("worktrees").to_string_lossy().into_owned(),
        report: store.setting(REPORT)?,
    })
}

#[tauri::command]
pub async fn start_thread_worktree(state: tauri::State<'_, AppState>, conversation_id: String, start: Start) -> R<Created> {
    let _operation = state.operation.try_shared().map_err(|_| "Wait for the active operation.")?;
    let _turn = state.turns.acquire(&conversation_id)?;
    create(&state, &conversation_id, start).await
}

#[tauri::command]
pub async fn worktree_overview(state: tauri::State<'_, AppState>) -> R<Vec<Repository>> {
    overview(&state).await
}

/// Only folders Git lists as a worktree of a project are looked at.
#[tauri::command]
pub async fn worktree_details(state: tauri::State<'_, AppState>, path: String) -> R<Details> {
    let known = overview(&state).await?.into_iter().flat_map(|repository| repository.worktrees).any(|item| same_place(&item.path, &path));
    if !known {
        return Err("This worktree is no longer registered.".into());
    }
    details(&path).await
}

/// Shows a worktree in the system's file manager.
#[tauri::command]
pub async fn show_worktree(app: tauri::AppHandle, state: tauri::State<'_, AppState>, path: String) -> R<()> {
    let known = overview(&state).await?.into_iter().flat_map(|repository| repository.worktrees).any(|item| same_place(&item.path, &path));
    if !known || !Path::new(&path).is_dir() {
        return Err("This folder is no longer there.".into());
    }
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_path(path, None::<String>).map_err(|e| format!("Could not open the folder: {e}"))
}

#[tauri::command]
pub async fn remove_worktree(state: tauri::State<'_, AppState>, path: String, force: bool, delete_branch: bool) -> R<Vec<Repository>> {
    let found = overview(&state).await?;
    let (repository, item) = found
        .iter()
        .find_map(|repository| repository.worktrees.iter().find(|item| same_place(&item.path, &path)).map(|item| (repository, item)))
        .ok_or("This worktree is no longer registered.")?;
    if item.main {
        return Err("This is the project's own folder, not a worktree.".into());
    }
    if item.locked {
        return Err("This worktree is locked. Unlock it with Git first.".into());
    }
    if let Some(thread) = item.threads.iter().find(|thread| thread.running) {
        return Err(format!("“{}” is working in it. Stop the response first.", thread.title));
    }
    if !item.missing {
        if let Some(use_) = in_use(&state, Path::new(&item.path), None) {
            return Err(format!("It cannot be removed while {use_}."));
        }
    }
    let known = item.made.clone().unwrap_or_else(|| Made {
        repository: repository.root.clone(),
        path: item.path.clone(),
        folder: item.path.clone(),
        branch: item.branch.clone(),
        base: String::new(),
        start: item.head.clone(),
        conversation: String::new(),
        created_at: 0,
        removed_at: None,
    });
    remove(&state, &Made { repository: repository.root.clone(), path: item.path.clone(), ..known }, force).await?;
    if delete_branch && !item.branch.is_empty() {
        git(&repository.root, &["branch", if force { "-D" } else { "-d" }, "--", &item.branch])
            .await
            .map_err(|error| format!("The worktree is gone, but its branch stays: {}", error.trim()))?;
    }
    overview(&state).await
}

/// Takes a thread back to its project. Its worktree stays, or goes when nothing is lost.
#[tauri::command]
pub async fn leave_thread_worktree(state: tauri::State<'_, AppState>, conversation_id: String, remove_files: bool, force: bool) -> R<ws::WorkspaceIndex> {
    let _operation = state.operation.try_shared().map_err(|_| "Wait for the active operation.")?;
    let _turn = state.turns.acquire(&conversation_id)?;
    leave(&state, &conversation_id, remove_files, force).await
}
async fn leave(state: &AppState, conversation_id: &str, remove_files: bool, force: bool) -> R<ws::WorkspaceIndex> {
    let item = {
        let store = state.database()?;
        let item = where_it_works(&store, conversation_id)?.ok_or("This thread has no worktree of its own.")?;
        if item.conversation != conversation_id {
            if remove_files {
                return Err("This worktree belongs to another thread.".into());
            }
            return ws::work_in_folder(&store, conversation_id, None);
        }
        if remove_files && guests(&ws::index(&store)?, &item).next().is_some() {
            return Err("Another thread works in this worktree too.".into());
        }
        item
    };
    if remove_files && Path::new(&item.path).is_dir() {
        if let Some(use_) = in_use(state, Path::new(&item.path), None) {
            return Err(format!("The worktree cannot be removed while {use_}."));
        }
        if !force {
            if let Some(why) = changes(&item.path).await?.protect(Keep::Uncommitted) {
                return Err(format!("The worktree {why}. Commit or discard them first."));
            }
        }
        remove(state, &item, true).await?;
    }
    let store = state.database()?;
    remember(&store, |all| {
        // A worktree that stays no longer belongs to the thread, so no rule may take it.
        all.remove(&item.path);
    })?;
    ws::work_in_folder(&store, conversation_id, None)
}

/// Lets a new thread work in the worktree of another one: same files, same branch.
#[tauri::command]
pub async fn join_thread_worktree(state: tauri::State<'_, AppState>, conversation_id: String, with: String) -> R<ws::WorkspaceIndex> {
    let _operation = state.operation.try_shared().map_err(|_| "Wait for the active operation.")?;
    let _turn = state.turns.acquire(&conversation_id)?;
    join(&state, &conversation_id, &with).await
}
async fn join(state: &AppState, conversation: &str, with: &str) -> R<ws::WorkspaceIndex> {
    // It may have been cleaned up since.
    ensure(state, with).await?;
    let store = state.database()?;
    let item = where_it_works(&store, with)?.ok_or("That thread is no longer in a worktree.")?;
    let index = ws::index(&store)?;
    let project = |id: &str| index.tasks.get(id).and_then(|task| task.project_id.clone());
    if project(conversation).is_none() || project(conversation) != project(with) {
        return Err("Both threads have to belong to the same project.".into());
    }
    ws::work_in_folder(&store, conversation, Some(&item.folder))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadWorktree {
    #[serde(flatten)]
    made: Made,
    /// The folder is not there now. It comes back with the next message.
    resting: bool,
    /// Title of the thread it was made for, when that is another one.
    owner: Option<String>,
    /// How many other threads work in it.
    guests: usize,
}
#[tauri::command(async)]
pub fn thread_worktree(state: tauri::State<'_, AppState>, conversation_id: String) -> R<Option<ThreadWorktree>> {
    let store = state.database()?;
    let Some(made) = where_it_works(&store, &conversation_id)? else { return Ok(None) };
    let owner = match made.conversation == conversation_id {
        true => None,
        false => Some(store.conversation(&made.conversation)?.map_or_else(|| "a deleted thread".into(), |thread| thread.title)),
    };
    let guests = guests(&ws::index(&store)?, &made).filter(|id| **id != conversation_id).count();
    Ok(Some(ThreadWorktree { resting: !Path::new(&made.folder).is_dir(), owner, guests, made }))
}

#[tauri::command]
pub async fn clean_worktrees(state: tauri::State<'_, AppState>, apply: bool) -> R<Report> {
    sweep(&state, apply).await
}

#[cfg(test)]
#[path = "worktrees_tests.rs"]
mod tests;
