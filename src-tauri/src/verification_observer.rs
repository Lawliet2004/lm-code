//! Native event observations; gaps are explicit and never become a clean result.
use notify::{EventKind, RecursiveMode, Watcher};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, Mutex},
};
struct ObserverState {
    changed: BTreeSet<String>,
    complete: bool,
    barrier_observed: bool,
    warnings: Vec<&'static str>,
    started_at: i64,
}
impl ObserverState {
    fn new() -> Self {
        Self {
            changed: BTreeSet::new(),
            complete: true,
            barrier_observed: false,
            warnings: Vec::new(),
            started_at: crate::store::now(),
        }
    }
    fn to_json(&self) -> Value {
        json!({
            "changed": self.changed,
            "complete": self.complete,
            "barrierObserved": self.barrier_observed,
            "warnings": self.warnings,
            "startedAt": self.started_at,
        })
    }
}
struct Watch {
    _watcher: notify::RecommendedWatcher,
    state: Arc<Mutex<ObserverState>>,
    owner: String,
    root: String,
}
#[derive(Default)]
pub struct Registry {
    watches: Mutex<BTreeMap<String, Watch>>,
}
pub struct Pending {
    watcher: notify::RecommendedWatcher,
    barrier: String,
    state: Arc<Mutex<ObserverState>>,
    barrier_notify: Arc<tokio::sync::Notify>,
}
// Owned by the process supervisor before launch, so even a child that exits
// immediately cannot finish before its observation completion hook is installed.
pub(crate) struct Completion {
    pub pending: Pending,
    pub root: String,
    pub sources: Value,
    pub membership: Option<Value>,
    pub db: std::path::PathBuf,
    pub owner: String,
    pub run: String,
    pub id: String,
}
impl Completion {
    pub async fn finish(self, phase: &str) {
        let ended = crate::store::now();
        // The freshness scan and the source inventory walk the whole
        // workspace synchronously. They run on a blocking thread so the tokio
        // worker stays free: the process supervisor awaits this completion
        // right after it acknowledges a stop.
        let root = self.root.clone();
        let sources = self.sources.clone();
        let before = self.membership.clone();
        let (freshness, membership) = tokio::task::spawn_blocking(move || {
            let freshness = crate::development_tools::freshness(&root, &sources);
            let membership = before.as_ref().map(|before| {
                crate::source_inventory::inventory(&root)
                    .map(|after| {
                        before["paths"] == after["paths"]
                            && before["complete"] == true
                            && after["complete"] == true
                    })
                    .unwrap_or(false)
            });
            (freshness, membership)
        })
        .await
        .unwrap_or_else(|_| {
            (
                json!({"matches":false,"reason":"source freshness could not be computed"}),
                None,
            )
        });
        // Linux inotify uses one ordered queue for the recursive watcher.
        // Seeing our owned marker proves earlier queued events were delivered.
        // Other backends lack this portable guarantee and remain incomplete.
        let marker_path = std::path::Path::new(&self.root).join(&self.pending.barrier);
        let marker = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&marker_path)
            .await;
        let mut drained = false;
        if marker.is_ok() {
            let notified = self.pending.barrier_notify.notified();
            let observed = || {
                self.pending
                    .state
                    .lock()
                    .map(|v| v.barrier_observed)
                    .unwrap_or(false)
            };
            if observed()
                || (tokio::time::timeout(std::time::Duration::from_secs(1), notified)
                    .await
                    .is_ok()
                    && observed())
            {
                drained = cfg!(target_os = "linux");
            }
        }
        drop(self.pending.watcher);
        if marker.is_ok() {
            let _ = tokio::fs::remove_file(marker_path).await;
        }
        let mut value = match self.pending.state.lock() {
            Ok(v) => v.to_json(),
            Err(_) => {
                json!({"complete":false,"warnings":["observer_state_unavailable"],"changed":[]})
            }
        };
        if !drained {
            value["complete"] = json!(false);
            value["warnings"] = json!(["watcher_completion_barrier_unavailable"]);
        }
        value["endedAt"] = json!(ended);
        value["sealedAt"] = json!(crate::store::now());
        value["processState"] = json!(phase);
        value["endpointFreshness"] = freshness.clone();
        value["membershipMatches"] = json!(membership);
        value["root"] = json!(self.root);
        value["boundaryPolicy"] = json!("Includes events through an owned queue marker; post-exit events before sealing are conservatively attributed to execution. Non-Linux backends without a certified queue barrier remain incomplete.");
        if freshness["matches"] != true || membership == Some(false) || phase != "exited" {
            value["complete"] = json!(false);
        }
        let content = value.to_string();
        let artifact = crate::artifacts::ArtifactRecord {
            id: self.id,
            conversation_id: self.owner,
            run_id: Some(self.run),
            tool_name: "verification_observation".into(),
            mime_type: "application/json".into(),
            size_bytes: content.len(),
            sha256: crate::development_tools::hash(content.as_bytes()),
            content,
            created_at: crate::store::now(),
        };
        // Failure leaves no completion evidence: readers fail closed, including
        // after restart. Never substitute a fresh observation at report time.
        // The write is blocking, so it never runs on the tokio worker.
        let db = self.db.clone();
        let _ = tokio::task::spawn_blocking(move || {
            if let Ok(store) = crate::store::Store::open_secondary(&db) {
                let _ = store.save_artifact(&artifact);
            }
        })
        .await;
    }
}
const IGNORED_WATCH_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    ".git",
    ".lmcode-transactions",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    ".turbo",
    "coverage",
];

fn is_generated_subpath(rel: &str) -> bool {
    rel.split('/')
        .any(|part| IGNORED_WATCH_DIRS.contains(&part))
}

fn watch_pruned_dirs(
    watcher: &mut notify::RecommendedWatcher,
    dir: &std::path::Path,
    depth: usize,
) -> Result<(), String> {
    const MAX_WATCH_DEPTH: usize = 24;
    if depth > MAX_WATCH_DEPTH {
        return Ok(());
    }
    watcher
        .watch(dir, RecursiveMode::NonRecursive)
        .map_err(|e| format!("Cannot watch selected workspace: {e}"))?;
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Ok(());
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() || file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name();
        if name
            .to_str()
            .is_some_and(|n| IGNORED_WATCH_DIRS.contains(&n))
        {
            continue;
        }
        let _ = watch_pruned_dirs(watcher, &entry.path(), depth + 1);
    }
    Ok(())
}

impl Registry {
    pub fn begin(root: &str) -> Result<Pending, String> {
        let state = Arc::new(Mutex::new(ObserverState::new()));
        let barrier_notify = Arc::new(tokio::sync::Notify::new());
        let barrier = format!(".lmcode-observer-{}", uuid::Uuid::new_v4().simple());
        let marker = barrier.clone();
        let output = state.clone();
        let notify_tx = barrier_notify.clone();
        let prefix = std::path::PathBuf::from(root);
        #[cfg(target_os = "macos")]
        let begun = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
        let mut watcher =
            notify::recommended_watcher(move |event: Result<notify::Event, notify::Error>| {
                let mut observed_barrier = false;
                if let Ok(mut state) = output.lock() {
                    match event {
                        Ok(event) => {
                            if event.need_rescan() {
                                state.complete = false;
                                state.warnings = vec!["native_observer_rescan_required"];
                            }
                            if matches!(event.kind, EventKind::Access(_)) {
                                return;
                            }
                            for path in event.paths {
                                // macOS also tells about what happened shortly before. The time of the
                                // last change of any kind cannot be set back, so it shows that.
                                #[cfg(target_os = "macos")]
                                {
                                    use std::os::unix::fs::MetadataExt;
                                    let before = |meta: std::fs::Metadata| (meta.ctime(), meta.ctime_nsec()) < (begun.as_secs() as i64, i64::from(begun.subsec_nanos()));
                                    if std::fs::symlink_metadata(&path).is_ok_and(before) {
                                        continue;
                                    }
                                }
                                if let Ok(relative) = path.strip_prefix(&prefix) {
                                    let path = relative.to_string_lossy().replace('\\', "/");
                                    if path == marker {
                                        state.barrier_observed = true;
                                        observed_barrier = true;
                                    } else if is_generated_subpath(&path) {
                                        continue;
                                    } else if state.changed.len() < 4096 {
                                        state.changed.insert(path);
                                    } else if !state.changed.contains(&path) {
                                        state.complete = false;
                                        state.warnings = vec!["event_budget_exceeded"];
                                    }
                                }
                            }
                        }
                        Err(_) => {
                            state.complete = false;
                            state.warnings = vec!["native_observer_error"];
                        }
                    }
                }
                if observed_barrier {
                    notify_tx.notify_waiters();
                }
            })
            .map_err(|e| format!("Cannot initialize source observer: {e}"))?;
        watch_pruned_dirs(&mut watcher, std::path::Path::new(root), 0)?;
        Ok(Pending {
            watcher,
            barrier,
            state,
            barrier_notify,
        })
    }
    pub fn attach(
        &self,
        id: &str,
        owner: &str,
        root: &str,
        pending: Pending,
    ) -> Result<(), String> {
        let mut watches = self
            .watches
            .lock()
            .map_err(|_| "Source observer registry unavailable.")?;
        if watches.len() >= 64 {
            return Err("Source observation limit reached; finish existing checks.".into());
        }
        watches.insert(
            id.into(),
            Watch {
                _watcher: pending.watcher,
                state: pending.state,
                owner: owner.into(),
                root: root.into(),
            },
        );
        Ok(())
    }
    pub fn read(
        &self,
        id: &str,
        owner: &str,
        root: &str,
        finished: bool,
    ) -> Result<Option<Value>, String> {
        let mut watches = self
            .watches
            .lock()
            .map_err(|_| "Source observer registry unavailable.")?;
        let Some(w) = watches.get(id) else {
            return Ok(None);
        };
        if w.owner != owner || w.root != root {
            return Err("Source observation belongs to another conversation/workspace.".into());
        }
        let mut value = w
            .state
            .lock()
            .map_err(|_| "Source observer unavailable.")?
            .to_json();
        if finished {
            value["endedAt"] = json!(crate::store::now());
            watches.remove(id);
        }
        Ok(Some(value))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn native_events_detect_modified_then_restored_sources() {
        let t = tempfile::tempdir().unwrap();
        std::fs::write(t.path().join("main.rs"), "original").unwrap();
        let registry = Registry::default();
        let pending = Registry::begin(t.path().to_str().unwrap()).unwrap();
        registry
            .attach("evidence", "owner", t.path().to_str().unwrap(), pending)
            .unwrap();
        std::fs::write(t.path().join("main.rs"), "changed").unwrap();
        std::fs::write(t.path().join("main.rs"), "original").unwrap();
        let mut events = Value::Null;
        for _ in 0..20 {
            events = registry
                .read("evidence", "owner", t.path().to_str().unwrap(), false)
                .unwrap()
                .unwrap();
            if events["changed"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p == "main.rs")
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert_eq!(events["complete"], true);
        assert!(
            events["changed"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p == "main.rs"),
            "{events}"
        );
        assert!(registry
            .read("evidence", "foreign", t.path().to_str().unwrap(), false)
            .is_err());
    }
}
