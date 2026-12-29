//! What a turn changed in the whole checkout, including edits from a shell.
//!
//! Git tree objects are written before and after each turn. They go to a
//! private object directory and a private index inside the app's data folder,
//! so the repository's own index, refs and objects are never written. Objects
//! already in the repository are borrowed, not copied.
//!
//! A checkout has more than one author. The result says what changed during
//! the turn, never who changed it, and `overlap` marks turns that shared the
//! checkout with another conversation.

use crate::store::{now, Store};
use crate::workspace_ui as ws;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::Duration;

const FOLDER: &str = "turn-trees";
const CAPTURE_LIMIT: Duration = Duration::from_secs(5);
const MAX_UNTRACKED_BYTES: u64 = 64 * 1024 * 1024;
const MAX_TURNS: usize = 100;
const MAX_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);

type Active = Vec<(String, Arc<AtomicBool>)>;
static ACTIVE: LazyLock<Mutex<Active>> = LazyLock::new(Default::default);
/// Repositories too slow to capture. Never delay every message for them.
static SLOW: LazyLock<Mutex<std::collections::HashSet<String>>> = LazyLock::new(Default::default);

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Turn {
    started: i64,
    /// Continues the previous entry's request instead of starting a new one.
    resume: bool,
    /// Not a turn: the user put files back to an earlier point.
    rewind: bool,
    root: String,
    before: Option<String>,
    after: Option<String>,
    finished: bool,
    overlap: bool,
    problem: Option<String>,
}

fn folder(data: &Path, conversation: &str) -> Result<PathBuf, String> {
    // The ID becomes a directory name.
    let id = uuid::Uuid::parse_str(conversation).map_err(|_| "Unknown conversation.")?;
    Ok(data.join(FOLDER).join(id.to_string()))
}

fn load(folder: &Path) -> Vec<Turn> {
    std::fs::read(folder.join("turns.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save(folder: &Path, turns: &[Turn]) -> Result<(), String> {
    let bytes = serde_json::to_vec(turns).map_err(|e| e.to_string())?;
    let temporary = folder.join("turns.json.tmp");
    std::fs::write(&temporary, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(temporary, folder.join("turns.json")).map_err(|e| e.to_string())
}

struct Repository {
    root: String,
    objects: String,
    borrowed: String,
    index: String,
}

impl Repository {
    async fn open(root: &str, folder: &Path) -> Result<Self, String> {
        use sha2::{Digest, Sha256};
        let path = |value: String| -> Result<PathBuf, String> {
            std::fs::canonicalize(Path::new(root).join(value.trim_end_matches(['\r', '\n'])))
                .map_err(|e| e.to_string())
        };
        let borrowed = path(ws::git(root, &["rev-parse", "--git-path", "objects"]).await?)?;
        let index = folder.join(format!("index-{:x}", Sha256::digest(root.as_bytes())));
        let objects = folder.join("objects");
        std::fs::create_dir_all(&objects).map_err(|e| e.to_string())?;
        if !index.exists() {
            // Starting from the repository's index keeps its file timestamps,
            // so unchanged files are not read again.
            if let Ok(current) = path(ws::git(root, &["rev-parse", "--git-path", "index"]).await?) {
                std::fs::copy(current, &index).map_err(|e| e.to_string())?;
            }
        }
        let text = |path: &Path| path.to_string_lossy().into_owned();
        Ok(Self {
            root: root.into(),
            objects: text(&objects),
            borrowed: text(&borrowed),
            index: text(&index),
        })
    }

    async fn git(&self, args: &[&str]) -> Result<(String, bool), String> {
        let environment = [
            ("GIT_OBJECT_DIRECTORY", self.objects.as_str()),
            ("GIT_ALTERNATE_OBJECT_DIRECTORIES", self.borrowed.as_str()),
            ("GIT_INDEX_FILE", self.index.as_str()),
            ("GIT_OPTIONAL_LOCKS", "0"),
        ];
        let (text, cut, _) = ws::git_capture(&self.root, args, &environment, false).await?;
        Ok((text, cut))
    }

    async fn tree(&self) -> Result<String, String> {
        // Left behind only when an earlier capture was stopped midway. The
        // conversation's turn lock means no other capture is using it.
        let _ = std::fs::remove_file(format!("{}.lock", self.index));
        let (untracked, cut) = self
            .git(&["ls-files", "--others", "--exclude-standard", "-z"])
            .await?;
        let size: u64 = untracked
            .split('\0')
            .filter(|path| !path.is_empty())
            .filter_map(|path| std::fs::symlink_metadata(Path::new(&self.root).join(path)).ok())
            .map(|meta| meta.len())
            .sum();
        if cut || size > MAX_UNTRACKED_BYTES {
            return Err("The checkout has too many untracked files.".into());
        }
        self.git(&[
            "-c",
            "core.safecrlf=false",
            "-c",
            "core.splitIndex=false",
            "add",
            "-A",
            "--",
            ".",
        ])
        .await?;
        Ok(self.git(&["write-tree"]).await?.0.trim().to_owned())
    }
}

async fn capture(root: &str, folder: &Path) -> Result<String, String> {
    let slow = || SLOW.lock().unwrap_or_else(PoisonError::into_inner);
    let message = "The checkout is too large to capture quickly.";
    if slow().contains(root) {
        return Err(message.into());
    }
    let work = async { Repository::open(root, folder).await?.tree().await };
    match tokio::time::timeout(CAPTURE_LIMIT, work).await {
        Ok(result) => result,
        Err(_) => {
            slow().insert(root.to_owned());
            Err(message.into())
        }
    }
}

/// Open while a turn runs. Without `finish`, the turn stays recorded as
/// interrupted and can still be compared with the checkout.
pub(crate) struct Running {
    folder: PathBuf,
    root: String,
    started: i64,
    overlap: Arc<AtomicBool>,
}

impl Running {
    /// Never fails the turn. A capture that did not work is recorded, so a
    /// later turn's trees cannot be mistaken for this one's.
    pub(crate) async fn start(
        data: &Path,
        conversation: &str,
        root: &str,
        resume: bool,
    ) -> Option<Self> {
        if root.trim().is_empty() {
            return None;
        }
        let folder = folder(data, conversation).ok()?;
        // Plain folders have nothing to compare. Leave no trace of them.
        let git = tokio::time::timeout(CAPTURE_LIMIT, ws::git(root, &["rev-parse", "--git-dir"]));
        if !matches!(git.await, Ok(Ok(_))) {
            return None;
        }
        if let Err(error) = private_folder(&folder) {
            eprintln!("Could not record the checkout: {error}");
            return None;
        }
        let root = std::fs::canonicalize(root)
            .ok()?
            .to_string_lossy()
            .into_owned();
        let overlap = Arc::new(AtomicBool::new(false));
        {
            let mut active = ACTIVE.lock().unwrap_or_else(PoisonError::into_inner);
            for (_, other) in active.iter().filter(|(path, _)| {
                Path::new(path).starts_with(&root) || Path::new(&root).starts_with(path)
            }) {
                other.store(true, Ordering::Release);
                overlap.store(true, Ordering::Release);
            }
            active.push((root.clone(), overlap.clone()));
        }
        let running = Self {
            folder,
            root,
            started: now(),
            overlap,
        };
        let captured = capture(&running.root, &running.folder).await;
        let mut turns = load(&running.folder);
        turns.push(Turn {
            started: running.started,
            resume,
            root: running.root.clone(),
            problem: captured.as_ref().err().cloned(),
            before: captured.ok(),
            overlap: running.overlap.load(Ordering::Acquire),
            ..Default::default()
        });
        let excess = turns.len().saturating_sub(MAX_TURNS);
        turns.drain(..excess);
        if let Err(error) = save(&running.folder, &turns) {
            eprintln!("Could not record the checkout: {error}");
        }
        Some(running)
    }

    pub(crate) async fn finish(self) {
        let mut turns = load(&self.folder);
        let Some(turn) = turns.iter_mut().rfind(|turn| turn.started == self.started) else {
            return;
        };
        if turn.before.is_some() {
            match capture(&self.root, &self.folder).await {
                Ok(tree) => turn.after = Some(tree),
                Err(error) => turn.problem = Some(error),
            }
        }
        turn.finished = true;
        turn.overlap = self.overlap.load(Ordering::Acquire);
        if let Err(error) = save(&self.folder, &turns) {
            eprintln!("Could not record the checkout: {error}");
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        ACTIVE
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .retain(|(_, overlap)| !Arc::ptr_eq(overlap, &self.overlap));
    }
}

fn private_folder(folder: &Path) -> Result<(), String> {
    std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnTree {
    /// `complete`, `open` when the turn never recorded its end, or
    /// `unavailable`.
    status: &'static str,
    diff: String,
    truncated: bool,
    overlap: bool,
    problem: Option<String>,
}

/// The entry that was open when the message was saved, and its resumptions.
fn entries(turns: &[Turn], sent_at: i64) -> &[Turn] {
    let Some(first) = turns
        .iter()
        .rposition(|turn| !turn.resume && !turn.rewind && turn.started <= sent_at)
    else {
        return &[];
    };
    let rest = &turns[first + 1..];
    let resumed = rest.iter().take_while(|turn| turn.resume).count();
    &turns[first..=first + resumed]
}

async fn compare(folder: &Path, sent_at: i64) -> Result<TurnTree, String> {
    let unavailable = |problem: Option<String>| TurnTree {
        status: "unavailable",
        problem,
        ..Default::default()
    };
    let turns = load(folder);
    let found = entries(&turns, sent_at);
    let (Some(first), Some(last)) = (found.first(), found.last()) else {
        return Ok(unavailable(None));
    };
    let problem = found.iter().find_map(|turn| turn.problem.clone());
    let Some(before) = first.before.as_deref() else {
        return Ok(unavailable(problem));
    };
    if found.iter().any(|turn| turn.root != first.root) {
        return Ok(unavailable(Some("The turn moved to another folder.".into())));
    }
    if last.finished && last.after.is_none() {
        return Ok(unavailable(problem));
    }
    if !Path::new(&first.root).is_dir() {
        return Ok(unavailable(Some("The folder no longer exists.".into())));
    }
    let repository = Repository::open(&first.root, folder).await?;
    let (status, after) = match &last.after {
        Some(after) => ("complete", after.clone()),
        None => ("open", capture(&first.root, folder).await?),
    };
    let (diff, truncated) = repository
        .git(&[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--find-renames",
            "--relative",
            before,
            &after,
            "--",
        ])
        .await
        // Git removes old unreferenced objects from the repository.
        .map_err(|error| format!("This record can no longer be read. {error}"))?;
    Ok(TurnTree {
        status,
        diff,
        truncated,
        overlap: found.iter().any(|turn| turn.overlap),
        problem: None,
    })
}

fn sent_at(store: &Store, conversation: &str, message: &str) -> Result<i64, String> {
    use rusqlite::OptionalExtension;
    store
        .connection
        .query_row(
            "SELECT created_at FROM messages WHERE id=?1 AND conversation_id=?2",
            [message, conversation],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "This turn is no longer saved.".into())
}

/// `message_id` is the user message that started the turn.
#[tauri::command]
pub async fn turn_tree_changes(
    state: tauri::State<'_, crate::AppState>,
    conversation_id: String,
    message_id: String,
) -> Result<TurnTree, String> {
    let sent_at = sent_at(&*state.database()?, &conversation_id, &message_id)?;
    let folder = folder(&state.data_dir, &conversation_id)?;
    // An open turn is compared through the index its own capture uses.
    if state.session_runs.is_active(&conversation_id)? {
        return Err("Wait for the response to finish.".into());
    }
    let _turn = state.turns.acquire(&conversation_id)?;
    compare(&folder, sent_at).await
}

/// A file the rewind leaves alone, and why.
#[derive(Clone, Debug, Serialize)]
pub struct Kept {
    path: String,
    reason: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RewindPlan {
    /// Files that get their earlier content back.
    restore: Vec<String>,
    /// Files that did not exist at that point.
    remove: Vec<String>,
    kept: Vec<Kept>,
    turns: usize,
    /// Names the exact state that was reviewed.
    token: String,
}

struct Rewind {
    plan: RewindPlan,
    current: String,
    /// Holds the earlier version of the files to restore.
    files: tempfile::TempDir,
    content: PathBuf,
    executable: Vec<String>,
}

impl Repository {
    /// Changed files between two trees: old mode, new mode and path.
    async fn changed(&self, from: &str, to: &str) -> Result<Vec<(String, String, String)>, String> {
        if from == to {
            return Ok(vec![]);
        }
        let (text, cut) = self
            .git(&["diff", "--raw", "-z", "--no-renames", "--relative", "--no-ext-diff", from, to, "--"])
            .await
            // Git removes old unreferenced objects from the repository.
            .map_err(|error| format!("This record can no longer be read. {error}"))?;
        if cut {
            return Err("Too many files changed since that message.".into());
        }
        let mut parts = text.split('\0');
        let mut files = Vec::new();
        while let (Some(modes), Some(path)) = (parts.next().filter(|part| !part.is_empty()), parts.next()) {
            let mut modes = modes.trim_start_matches(':').split(' ');
            let mut mode = || modes.next().unwrap_or_default().to_owned();
            files.push((mode(), mode(), path.to_owned()));
        }
        Ok(files)
    }
}

/// Works out how to undo everything the turns from `sent_at` on changed.
/// Files that also changed outside those turns are left alone.
async fn plan_rewind(folder: &Path, root: &Path, sent_at: i64) -> Result<Rewind, String> {
    let turns = load(folder);
    let wanted = entries(&turns, sent_at)
        .first()
        .ok_or("LM Code has no record of the files at that message.")?;
    let first = turns
        .iter()
        .position(|turn| std::ptr::eq(turn, wanted))
        .unwrap_or_default();
    let turns = &turns[first..];
    let root_text = root.to_string_lossy();
    let mut trees = Vec::new();
    for turn in turns {
        if turn.root != root_text {
            return Err("The thread has worked in another folder since that message.".into());
        }
        if turn.overlap {
            return Err("Another thread was working in this folder at the same time, so its changes cannot be told apart.".into());
        }
        match (&turn.before, &turn.after) {
            (Some(before), Some(after)) => trees.push((before.as_str(), after.as_str())),
            _ => {
                return Err(turn.problem.clone().unwrap_or_else(|| {
                    "A turn since that message was cut off, so its changes cannot be told apart from later ones.".into()
                }))
            }
        }
    }
    let repository = Repository::open(&root_text, folder).await?;
    let current = capture(&root_text, folder).await?;
    let (mut ours, mut outside) = (
        std::collections::BTreeSet::new(),
        std::collections::BTreeSet::new(),
    );
    for (index, (before, after)) in trees.iter().enumerate() {
        ours.extend(repository.changed(before, after).await?.into_iter().map(|item| item.2));
        let next = trees.get(index + 1).map_or(current.as_str(), |next| next.0);
        outside.extend(repository.changed(after, next).await?.into_iter().map(|item| item.2));
    }
    let before = trees[0].0;
    let mut plan = RewindPlan {
        turns: turns.iter().filter(|turn| !turn.rewind && !turn.resume).count(),
        token: format!("{before}:{current}"),
        ..Default::default()
    };
    let mut executable = Vec::new();
    for (old, new, path) in repository.changed(before, &current).await? {
        if !ours.contains(&path) {
            continue;
        }
        let too_large = std::fs::symlink_metadata(root.join(&path))
            .is_ok_and(|meta| meta.len() > crate::snapshots::MAX_FILE_BYTES);
        let ordinary = |mode: &str| matches!(mode, "000000" | "100644" | "100755");
        let reason = if outside.contains(&path) {
            Some("It was also changed outside this thread's turns.".into())
        } else if !ordinary(&old) || !ordinary(&new) {
            Some("Links and submodules are not restored.".into())
        } else if too_large {
            Some("It is larger than 2 MB.".into())
        } else {
            crate::sandbox::check_fs_path("", &path, true)
                .and_then(|_| {
                    use lmcode_enterprise_core::policy::ToolCategory::FileDelete;
                    if old == "000000" {
                        crate::enterprise::guard::feature(FileDelete)?;
                    }
                    crate::enterprise::guard::file(Some(root), &path, lmcode_enterprise_core::paths::Access::Write)
                })
                .err()
        };
        if let Some(reason) = reason {
            plan.kept.push(Kept { path, reason });
        } else if old == "000000" {
            plan.remove.push(path);
        } else {
            if old == "100755" {
                executable.push(path.clone());
            }
            plan.restore.push(path);
        }
    }
    if plan.restore.len() + plan.remove.len() > crate::snapshots::MAX_FILES {
        return Err(format!("More than {} files would change. Use Git to go back instead.", crate::snapshots::MAX_FILES));
    }
    // Git writes the earlier files, so line endings and filters are applied.
    let files = tempfile::Builder::new()
        .prefix("rewind-")
        .tempdir_in(folder)
        .map_err(|e| e.to_string())?;
    let inside = ws::git(&root_text, &["rev-parse", "--show-prefix"]).await?;
    let output = files.path().join("files");
    let content = output.join(inside.trim_end_matches(['\r', '\n']));
    std::fs::create_dir_all(&content).map_err(|e| e.to_string())?;
    let earlier = Repository {
        index: files.path().join("index").to_string_lossy().into_owned(),
        ..repository
    };
    earlier.git(&["read-tree", before]).await?;
    let prefix = format!("--prefix={}/", output.display());
    for paths in plan.restore.chunks(64) {
        let mut args = vec!["checkout-index", "-f", &prefix, "--"];
        args.extend(paths.iter().map(String::as_str));
        earlier.git(&args).await?;
    }
    let (restore, large): (Vec<_>, Vec<_>) = std::mem::take(&mut plan.restore).into_iter().partition(|path| {
        std::fs::symlink_metadata(content.join(path))
            .is_ok_and(|meta| meta.len() <= crate::snapshots::MAX_FILE_BYTES)
    });
    plan.restore = restore;
    plan.kept.extend(large.into_iter().map(|path| Kept {
        path,
        reason: "Its earlier version is larger than 2 MB.".into(),
    }));
    Ok(Rewind { plan, current, files, content, executable })
}

#[derive(Debug, Default, Serialize)]
pub struct Rewound {
    changed: usize,
    failed: Vec<Kept>,
}

/// Puts the files back. The replaced versions are saved first as a snapshot.
async fn apply_rewind(
    folder: &Path,
    root: &Path,
    database: &Path,
    conversation: &str,
    rewind: Rewind,
) -> Result<Rewound, String> {
    let paths: Vec<String> = rewind.plan.restore.iter().chain(&rewind.plan.remove).cloned().collect();
    if paths.is_empty() {
        return Err("There is nothing to put back.".into());
    }
    let started = now();
    let current = rewind.current.clone();
    let (database, conversation, target) = (database.to_owned(), conversation.to_owned(), root.to_owned());
    let result = tokio::task::spawn_blocking(move || {
        use crate::snapshots as snap;
        let store = Store::open_secondary(&database)?;
        let absent = rewind.plan.remove.iter().cloned().collect();
        let earlier = snap::capture_from(&store, &conversation, 0, &target, &rewind.content, Some(&absent), &paths)?;
        let report = (|| {
            if !earlier.skipped.is_empty() {
                return Err("The earlier version of these files could not be read.".to_owned());
            }
            // Newest, so "undo" brings back what the rewind replaces.
            let undo = snap::capture(&store, &conversation, 0, &target, &paths)?;
            if !undo.skipped.is_empty() {
                return Err("The current files could not be saved first. Nothing was changed.".into());
            }
            let staged = snap::stage(&store, &conversation, &earlier.id)?;
            let report = snap::commit(&store, &target, &staged.id);
            if !matches!(&report, Ok(report) if report.failed.is_empty()) {
                let _ = snap::discard(&store, &staged.id);
            }
            report
        })();
        let _ = snap::remove(&store, &earlier.id);
        let report = report?;
        #[cfg(unix)]
        for path in &rewind.plan.restore {
            use std::os::unix::fs::PermissionsExt;
            if report.failed.iter().any(|(failed, _)| failed == path) {
                continue;
            }
            let file = target.join(path);
            if let Ok(meta) = std::fs::symlink_metadata(&file).map(|meta| meta.permissions()) {
                let mode = meta.mode();
                let wanted = if rewind.executable.contains(path) {
                    mode | ((mode & 0o444) >> 2)
                } else {
                    mode & !0o111
                };
                if wanted != mode {
                    let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(wanted));
                }
            }
        }
        drop(rewind.files);
        Ok::<_, String>(Rewound {
            changed: paths.len() - report.failed.len(),
            failed: report.failed.into_iter().map(|(path, reason)| Kept { path, reason }).collect(),
        })
    })
    .await
    .map_err(|e| e.to_string())??;
    // Recorded, so a later rewind does not take these for outside changes.
    let after = capture(&root.to_string_lossy(), folder).await;
    let mut turns = load(folder);
    turns.push(Turn {
        started,
        rewind: true,
        root: root.to_string_lossy().into_owned(),
        before: Some(current),
        problem: after.as_ref().err().cloned(),
        after: after.ok(),
        finished: true,
        ..Default::default()
    });
    if let Err(error) = save(folder, &turns) {
        eprintln!("Could not record the rewind: {error}");
    }
    Ok(result)
}

/// Keeps the checkout to this conversation while its files are put back.
fn claim(folder: &Path, root: &str) -> Result<Running, String> {
    let mut active = ACTIVE.lock().unwrap_or_else(PoisonError::into_inner);
    if active.iter().any(|(path, _)| Path::new(path).starts_with(root) || Path::new(root).starts_with(path)) {
        return Err("Another thread is working in this folder. Wait for it to finish.".into());
    }
    let overlap = Arc::new(AtomicBool::new(false));
    active.push((root.into(), overlap.clone()));
    Ok(Running { folder: folder.into(), root: root.into(), started: now(), overlap })
}

async fn rewind(
    state: &crate::AppState,
    conversation: &str,
    message: &str,
    token: Option<&str>,
) -> Result<(RewindPlan, Option<Rewound>), String> {
    let (sent, root) = {
        let store = state.database()?;
        (sent_at(&store, conversation, message)?, crate::snapshots::workspace_root(&store, conversation)?)
    };
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let folder = folder(&state.data_dir, conversation)?;
    if state.session_runs.is_active(conversation)? {
        return Err("Wait for the response to finish.".into());
    }
    let _turn = state.turns.acquire(conversation)?;
    let _claim = claim(&folder, &root.to_string_lossy())?;
    let work = plan_rewind(&folder, &root, sent).await?;
    let plan = work.plan.clone();
    let Some(token) = token else {
        return Ok((plan, None));
    };
    if token != plan.token {
        return Err("The files changed since you reviewed them. Review the rewind again.".into());
    }
    let result = apply_rewind(&folder, &root, &state.db_path, conversation, work).await?;
    Ok((plan, Some(result)))
}

/// What putting the files back to just before `message_id` would change.
#[tauri::command]
pub async fn turn_rewind_preview(
    state: tauri::State<'_, crate::AppState>,
    conversation_id: String,
    message_id: String,
) -> Result<RewindPlan, String> {
    Ok(rewind(&state, &conversation_id, &message_id, None).await?.0)
}

#[tauri::command]
pub async fn turn_rewind_apply(
    state: tauri::State<'_, crate::AppState>,
    conversation_id: String,
    message_id: String,
    token: String,
) -> Result<Rewound, String> {
    let done = rewind(&state, &conversation_id, &message_id, Some(&token)).await?;
    done.1.ok_or_else(|| "Nothing was changed.".into())
}

/// Remove records of deleted conversations and of ones idle for 30 days.
pub(crate) fn sweep(store: &Store, data: &Path) {
    let Ok(items) = std::fs::read_dir(data.join(FOLDER)) else {
        return;
    };
    for item in items.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if uuid::Uuid::parse_str(&name).is_err() {
            continue;
        }
        let idle = std::fs::metadata(item.path().join("turns.json"))
            .and_then(|meta| meta.modified())
            .is_ok_and(|time| time.elapsed().is_ok_and(|age| age > MAX_AGE));
        // An unreadable database is not proof that a conversation is gone.
        if idle || matches!(store.conversation_exists(&name), Ok(false)) {
            if let Err(error) = std::fs::remove_dir_all(item.path()) {
                eprintln!("Could not remove an old checkout record: {error}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn repository() -> (tempfile::TempDir, String) {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().to_str().unwrap().to_owned();
        for args in [
            vec!["init", "-b", "main"],
            vec!["config", "user.name", "LM Code fixture"],
            vec!["config", "user.email", "fixture@example.invalid"],
        ] {
            ws::git(&root, &args).await.unwrap();
        }
        write(&root, "a.txt", "a\n");
        write(&root, "b.txt", "b\n");
        write(&root, ".gitignore", "secret.env\n");
        ws::git(&root, &["add", "-A"]).await.unwrap();
        ws::git(&root, &["commit", "-m", "start"]).await.unwrap();
        (temp, root)
    }
    fn write(root: &str, name: &str, text: &str) {
        std::fs::write(Path::new(root).join(name), text).unwrap();
    }
    fn chat() -> String {
        uuid::Uuid::new_v4().to_string()
    }
    fn count(folder: &Path) -> usize {
        std::fs::read_dir(folder)
            .unwrap()
            .flatten()
            .map(|item| {
                if item.path().is_dir() {
                    count(&item.path())
                } else {
                    1
                }
            })
            .sum()
    }

    #[tokio::test]
    async fn a_turn_keeps_only_its_own_changes_after_later_edits_and_a_commit() {
        let (_repo, root) = repository().await;
        let data = tempfile::tempdir().unwrap();
        let id = chat();
        write(&root, "a.txt", "unrelated\n");
        write(&root, "secret.env", "TOKEN=1\n");
        let status = ws::git(&root, &["status", "--porcelain"]).await.unwrap();
        let objects = count(&Path::new(&root).join(".git/objects"));

        let first = Running::start(data.path(), &id, &root, false).await.unwrap();
        let sent_first = now();
        write(&root, "b.txt", "one\n");
        write(&root, "new.txt", "from a shell\n");
        write(&root, "secret.env", "TOKEN=2\n");
        first.finish().await;
        assert_eq!(count(&Path::new(&root).join(".git/objects")), objects);
        assert!(status.contains(" M a.txt"));

        tokio::time::sleep(Duration::from_millis(5)).await;
        let second = Running::start(data.path(), &id, &root, false).await.unwrap();
        let sent_second = now();
        write(&root, "b.txt", "two\n");
        second.finish().await;
        ws::git(&root, &["add", "-A"]).await.unwrap();
        ws::git(&root, &["commit", "-m", "later"]).await.unwrap();

        let folder = folder(data.path(), &id).unwrap();
        let one = compare(&folder, sent_first).await.unwrap();
        assert_eq!((one.status, one.overlap), ("complete", false));
        assert!(one.diff.contains("+one") && one.diff.contains("+from a shell"));
        assert!(!one.diff.contains("unrelated") && !one.diff.contains("TOKEN"));
        let two = compare(&folder, sent_second).await.unwrap();
        assert!(two.diff.contains("-one") && two.diff.contains("+two"));
        assert!(!two.diff.contains("new.txt"));
        assert_eq!(compare(&folder, 1).await.unwrap().status, "unavailable");
    }

    #[tokio::test]
    async fn a_rewind_undoes_turns_but_keeps_outside_edits_and_can_be_undone() {
        let (_repo, root) = repository().await;
        let data = tempfile::tempdir().unwrap();
        let database = data.path().join("test.sqlite");
        let store = Store::open(&database).unwrap();
        let id = store.create_conversation().unwrap().id;
        let path = std::fs::canonicalize(&root).unwrap();
        let text = |name: &str| std::fs::read_to_string(path.join(name)).ok();
        write(&root, "run.sh", "one\n");
        write(&root, "mine.txt", "mine\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path.join("run.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let turn = Running::start(data.path(), &id, &root, false).await.unwrap();
        let sent = now();
        write(&root, "a.txt", "agent\n");
        write(&root, "b.txt", "agent\n");
        write(&root, "new.txt", "agent\n");
        std::fs::remove_file(path.join("run.sh")).unwrap();
        turn.finish().await;
        ws::git(&root, &["add", "-A"]).await.unwrap();
        ws::git(&root, &["commit", "-m", "agent"]).await.unwrap();
        write(&root, "b.txt", "agent and me\n");
        write(&root, "mine.txt", "later\n");

        let folder = folder(data.path(), &id).unwrap();
        let plan = plan_rewind(&folder, &path, sent).await.unwrap();
        assert_eq!(plan.plan.restore, ["a.txt", "run.sh"]);
        assert_eq!(plan.plan.remove, ["new.txt"]);
        assert_eq!(plan.plan.kept.len(), 1);
        assert_eq!((plan.plan.kept[0].path.as_str(), plan.plan.turns), ("b.txt", 1));
        let head = ws::git(&root, &["rev-parse", "HEAD"]).await.unwrap();
        let done = apply_rewind(&folder, &path, &database, &id, plan).await.unwrap();
        assert_eq!((done.changed, done.failed.len()), (3, 0));
        assert_eq!(text("a.txt").unwrap(), "a\n");
        assert_eq!(text("run.sh").unwrap(), "one\n");
        assert_eq!(text("new.txt"), None);
        assert_eq!(text("b.txt").unwrap(), "agent and me\n");
        assert_eq!(text("mine.txt").unwrap(), "later\n");
        assert_eq!(ws::git(&root, &["rev-parse", "HEAD"]).await.unwrap(), head);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(path.join("run.sh")).unwrap().permissions().mode();
            assert_eq!(mode & 0o100, 0o100);
        }
        // Rewinding again finds nothing, and does not see its own work as
        // somebody else's.
        let again = plan_rewind(&folder, &path, sent).await.unwrap().plan;
        assert!(again.restore.is_empty() && again.remove.is_empty(), "{again:?}");

        let saved = crate::snapshots::list(&store, &id).unwrap();
        assert_eq!(saved.len(), 1);
        let staged = crate::snapshots::stage(&store, &id, &saved[0].id).unwrap();
        crate::snapshots::commit(&store, &path, &staged.id).unwrap();
        assert_eq!(text("a.txt").unwrap(), "agent\n");
        assert_eq!(text("new.txt").unwrap(), "agent\n");
        assert_eq!(text("run.sh"), None);
    }

    #[tokio::test]
    async fn a_rewind_works_in_a_subfolder_and_refuses_what_it_cannot_tell_apart() {
        let (_repo, top) = repository().await;
        let data = tempfile::tempdir().unwrap();
        let database = data.path().join("test.sqlite");
        let store = Store::open(&database).unwrap();
        let id = store.create_conversation().unwrap().id;
        std::fs::create_dir(Path::new(&top).join("app")).unwrap();
        write(&top, "app/x.txt", "x\n");
        let path = std::fs::canonicalize(&top).unwrap().join("app");
        let root = path.to_str().unwrap();
        let turn = Running::start(data.path(), &id, root, false).await.unwrap();
        let sent = now();
        write(root, "x.txt", "agent\n");
        turn.finish().await;
        let folder = folder(data.path(), &id).unwrap();
        let plan = plan_rewind(&folder, &path, sent).await.unwrap();
        assert_eq!(plan.plan.restore, ["x.txt"]);
        apply_rewind(&folder, &path, &database, &id, plan).await.unwrap();
        assert_eq!(std::fs::read_to_string(path.join("x.txt")).unwrap(), "x\n");

        tokio::time::sleep(Duration::from_millis(5)).await;
        let cut_off = Running::start(data.path(), &id, root, false).await.unwrap();
        assert!(claim(&folder, root).is_err());
        drop(cut_off);
        assert!(claim(&folder, root).is_ok());
        assert!(plan_rewind(&folder, &path, sent).await.is_err());
        assert!(plan_rewind(&folder, &path, 1).await.is_err());
    }

    #[tokio::test]
    async fn an_interrupted_turn_is_compared_with_the_checkout() {
        let (_repo, root) = repository().await;
        let data = tempfile::tempdir().unwrap();
        let id = chat();
        // Dropped without finishing, as when the app is killed.
        drop(Running::start(data.path(), &id, &root, false).await.unwrap());
        let sent = now();
        write(&root, "b.txt", "half done\n");
        let folder = folder(data.path(), &id).unwrap();
        let open = compare(&folder, sent).await.unwrap();
        assert_eq!(open.status, "open");
        assert!(open.diff.contains("+half done"));

        tokio::time::sleep(Duration::from_millis(5)).await;
        let resumed = Running::start(data.path(), &id, &root, true).await.unwrap();
        write(&root, "a.txt", "resumed\n");
        resumed.finish().await;
        write(&root, "b.txt", "much later\n");
        let whole = compare(&folder, sent).await.unwrap();
        assert_eq!(whole.status, "complete");
        assert!(whole.diff.contains("+half done") && whole.diff.contains("+resumed"));
        assert!(!whole.diff.contains("much later"));
    }

    #[tokio::test]
    async fn turns_sharing_a_checkout_are_marked() {
        let (_repo, root) = repository().await;
        let data = tempfile::tempdir().unwrap();
        let (a, b) = (chat(), chat());
        let first = Running::start(data.path(), &a, &root, false).await.unwrap();
        let second = Running::start(data.path(), &b, &root, false).await.unwrap();
        first.finish().await;
        second.finish().await;
        for id in [a, b] {
            assert!(load(&folder(data.path(), &id).unwrap())[0].overlap);
        }
    }

    #[tokio::test]
    async fn plain_folders_and_invalid_ids_record_nothing() {
        let plain = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let root = plain.path().to_str().unwrap();
        assert!(Running::start(data.path(), &chat(), root, false).await.is_none());
        assert!(!data.path().join(FOLDER).exists());
        assert!(folder(data.path(), "../escape").is_err());
    }

    #[test]
    fn a_failed_capture_never_borrows_another_turn() {
        let turn = |started, resume| Turn {
            started,
            resume,
            ..Default::default()
        };
        let turns = [turn(10, false), turn(20, true), turn(30, false)];
        assert_eq!(entries(&turns, 12).len(), 2);
        assert_eq!(entries(&turns, 31)[0].started, 30);
        assert!(entries(&turns, 9).is_empty());
    }
}
