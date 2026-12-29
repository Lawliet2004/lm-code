//! Organization management on this device.
//!
//! Personal use costs one atomic load: `current` returns `None` and no other
//! enterprise code runs. A device that joined an organization always gets a
//! policy. If the real one is missing, invalid, expired or revoked, a
//! built-in restrictive layer takes its place.

pub mod agent;
pub mod client;
pub mod commands;
pub mod guard;
pub mod library;
pub mod managed;
pub mod model;
pub mod prompt;
pub mod sign_in;
pub mod state;
pub mod sync;

use lmcode_enterprise_core::audit::AuditEvent;
use lmcode_enterprise_core::bundle::{
    BundlePayload, BundleProject, Expectation, SignedBundle, TrustedKey,
};
use lmcode_enterprise_core::classify::Level;
use lmcode_enterprise_core::dlp::Scanner;
use lmcode_enterprise_core::policy::{ExpiredBehavior, ToolCategory};
use lmcode_enterprise_core::{Effect, EffectivePolicy, PolicyDocument, PolicyLayer, Scope};
use managed::Loaded;
use state::Enrollment;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, PoisonError, RwLock};

/// Why the organization's own policy is or is not in force.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase", tag = "state", content = "message")]
pub enum Condition {
    Current,
    /// No usable policy. Everything is blocked until this is resolved.
    Blocked(String),
    Revoked,
}

/// The rules for one workspace.
pub struct Compiled {
    pub policy: EffectivePolicy,
    pub scanner: Scanner,
    /// Registered projects the workspace belongs to.
    pub projects: Vec<String>,
    /// The cached policy is too old and the offline restrictions apply.
    pub expired: bool,
}

/// What decides which layers apply: expired or not, and the projects of the
/// workspace. `None` is an unknown workspace.
type Place = (bool, Option<Vec<String>>);

pub struct Snapshot {
    pub organization_id: String,
    pub organization_name: String,
    pub condition: Condition,
    pub revision: i64,
    /// Unix seconds after which the offline restrictions apply.
    pub valid_until: i64,
    pub warning: Option<String>,
    projects: Vec<BundleProject>,
    layers: Vec<PolicyLayer>,
    compiled: Mutex<HashMap<Place, Arc<Compiled>>>,
    pub state: Option<Arc<Mutex<state::State>>>,
    pub client: Option<Arc<client::Client>>,
    /// The last recorded refusal, because one call is checked several times.
    last_refusal: Mutex<Option<(String, i64)>>,
}

/// Wakes the synchronization when an organization is joined or left.
pub static CHANGED: tokio::sync::Notify = tokio::sync::Notify::const_new();
static ACTIVE: AtomicBool = AtomicBool::new(false);
static CURRENT: RwLock<Option<Arc<Snapshot>>> = RwLock::new(None);
/// The latest time seen, so setting the clock back does not extend a policy.
static CLOCK: AtomicI64 = AtomicI64::new(0);

/// The organization's rules, or `None` in personal use.
pub fn current() -> Option<Arc<Snapshot>> {
    #[cfg(test)]
    if let Some(snapshot) = testing::installed() {
        return Some(snapshot);
    }
    if !ACTIVE.load(Ordering::Acquire) {
        return None;
    }
    CURRENT
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

pub fn install(snapshot: Option<Snapshot>) {
    let mut slot = CURRENT.write().unwrap_or_else(PoisonError::into_inner);
    let active = snapshot.is_some();
    *slot = snapshot.map(Arc::new);
    ACTIVE.store(active, Ordering::Release);
    CHANGED.notify_one();
}

/// Unix seconds that never run backwards.
pub fn now() -> i64 {
    let now = chrono::Utc::now().timestamp();
    CLOCK.fetch_max(now, Ordering::AcqRel).max(now)
}

/// The setting in the main database that remembers a joined organization. If
/// the organization data disappears, this keeps the device restricted.
pub const MARKER: &str = "enterprise_organization";

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Marker {
    pub organization_id: String,
    pub organization_name: String,
}

/// Work out which rules apply when the app starts.
pub fn initialize(data_dir: &Path, store: &crate::store::Store, vault: &Arc<crate::vault::Vault>) {
    let marker = store
        .setting::<Option<Marker>>(MARKER)
        .unwrap_or_else(|_| Some(Marker::default()));
    let managed = managed::load();
    let path = data_dir.join("enterprise.sqlite");
    // A device managed only by a file still needs a place for its events.
    let opened = if managed == Loaded::Absent {
        state::State::open_existing(&path)
    } else {
        state::State::open(&path).map(Some)
    };
    let (enrollment, state) = match opened {
        Ok(Some(state)) => {
            if let Ok(Some(seen)) = state.meta("clock") {
                CLOCK.fetch_max(seen.parse().unwrap_or(0), Ordering::AcqRel);
            }
            (state.active(), Some(Arc::new(Mutex::new(state))))
        }
        Ok(None) => (Ok(None), None),
        Err(error) => (Err(error), None),
    };
    let client = match &enrollment {
        Ok(Some(item)) => {
            client::Client::new(&item.server_url, &item.organization_id, vault.clone())
                .ok()
                .map(Arc::new)
        }
        _ => None,
    };
    let snapshot = assemble(managed, marker, enrollment, now());
    install(snapshot.map(|snapshot| Snapshot {
        state,
        // Keep the running session instead of reading it from the vault again.
        client: match (current().and_then(|old| old.client.clone()), client) {
            (Some(old), Some(new)) if old.same_as(&new) => Some(old),
            (_, new) => new,
        },
        ..snapshot
    }));
}

fn open(
    bundle: &SignedBundle,
    keys: &[TrustedKey],
    expect: Expectation<'_>,
) -> Result<BundlePayload, Condition> {
    bundle
        .open(keys, expect)
        .map_err(|error| Condition::Blocked(error.message().into()))
}

/// A required version that cannot be read counts as not met.
fn is_older(version: &str, needed: &str) -> bool {
    use lmcode_enterprise_core::evaluate::parse_version;
    parse_version(needed).is_none_or(|needed| parse_version(version) < Some(needed))
}

/// Combine every source of policy. Only the complete absence of an
/// organization means personal use.
pub fn assemble(
    managed: Loaded,
    marker: Option<Marker>,
    enrollment: Result<Option<Enrollment>, String>,
    now: i64,
) -> Option<Snapshot> {
    if managed == Loaded::Absent && marker.is_none() && matches!(enrollment, Ok(None)) {
        return None;
    }
    let mut snapshot = Snapshot {
        organization_id: String::new(),
        organization_name: "your organization".into(),
        condition: Condition::Current,
        revision: 0,
        valid_until: i64::MAX,
        warning: None,
        projects: Vec::new(),
        layers: Vec::new(),
        compiled: Mutex::default(),
        state: None,
        client: None,
        last_refusal: Mutex::default(),
    };
    if let Some(marker) = marker.filter(|marker| !marker.organization_id.is_empty()) {
        snapshot.organization_id = marker.organization_id;
        snapshot.organization_name = marker.organization_name;
    }
    if let Err(condition) = fill(&mut snapshot, managed, enrollment, now) {
        // The cached layers stay in the list: they can only restrict further.
        snapshot.condition = condition;
        snapshot.layers.push(offline_layer(true));
    }
    let needed = EffectivePolicy::new(snapshot.layers.clone()).min_app_version();
    if let Some(needed) = needed.filter(|needed| is_older(env!("CARGO_PKG_VERSION"), needed)) {
        if snapshot.condition == Condition::Current {
            snapshot.condition = Condition::Blocked(format!(
                "Your organization requires LM Code {needed} or later. Update LM Code to continue."
            ));
            snapshot.layers.push(offline_layer(true));
        }
    }
    Some(snapshot)
}

fn fill(
    snapshot: &mut Snapshot,
    managed: Loaded,
    enrollment: Result<Option<Enrollment>, String>,
    now: i64,
) -> Result<(), Condition> {
    let blocked = |message: &str| Err(Condition::Blocked(message.into()));
    let mut pinned = None;
    match managed {
        Loaded::Absent => {}
        Loaded::Broken(message) => return Err(Condition::Blocked(message)),
        Loaded::Present { file, warning } => {
            snapshot.organization_id = file.organization_id.clone();
            if let Some(name) = &file.organization_name {
                snapshot.organization_name = name.clone();
            }
            snapshot.warning = warning;
            if let Some(bundle) = &file.bundle {
                let expect = Expectation {
                    organization_id: &file.organization_id,
                    user_id: None,
                    device_id: None,
                    min_revision: 0,
                    now,
                };
                let payload = open(bundle, &file.trusted_keys, expect)?;
                snapshot.adopt(payload, true);
            }
            pinned = Some(file);
        }
    }
    let Some(item) = enrollment.map_err(Condition::Blocked)? else {
        return match pinned {
            Some(file) if file.bundle.is_some() => Ok(()),
            Some(_) => blocked("Sign in to your organization to use LM Code on this device."),
            None => blocked("The organization settings on this device are missing. Sign in again."),
        };
    };
    if pinned.is_some_and(|file| file.organization_id != item.organization_id) {
        return blocked("This device is managed by another organization. Sign in to that one.");
    }
    snapshot.organization_id = item.organization_id.clone();
    snapshot.organization_name = item.organization_name.clone();
    if item.revoked {
        return Err(Condition::Revoked);
    }
    let Some(bundle) = &item.bundle else {
        return blocked("The organization's policy has not been downloaded yet.");
    };
    let expect = Expectation {
        organization_id: &item.organization_id,
        user_id: Some(&item.user_id),
        device_id: Some(&item.device_id),
        min_revision: item.revision,
        now,
    };
    let payload = open(bundle, &item.trusted_keys, expect)?;
    snapshot.adopt(payload, false);
    if let Some(hours) = EffectivePolicy::new(snapshot.layers.clone()).max_offline_hours() {
        let limit = item.last_sync_at.saturating_add(i64::from(hours) * 3600);
        snapshot.valid_until = snapshot.valid_until.min(limit);
    }
    Ok(())
}

impl Snapshot {
    fn with_state<T>(
        &self,
        run: impl FnOnce(&state::State) -> Result<T, String>,
    ) -> Result<T, String> {
        let state = self
            .state
            .as_ref()
            .ok_or("The organization data on this device is unavailable.")?;
        let state = state.lock().unwrap_or_else(PoisonError::into_inner);
        run(&state)
    }

    pub fn record(&self, event: AuditEvent) -> Result<(), String> {
        self.with_state(|state| state.record(&self.organization_id, event).map(|_| ()))
    }

    /// Record a refusal unless the same one was recorded a moment ago.
    pub fn record_once(&self, event: AuditEvent) {
        let key = format!(
            "{}{:?}{:?}{:?}",
            event.action, event.target, event.correlation_id, event.metadata
        );
        let time = now();
        {
            let mut last = self
                .last_refusal
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if last
                .as_ref()
                .is_some_and(|(known, at)| *known == key && time - at < 5)
            {
                return;
            }
            *last = Some((key, time));
        }
        if let Err(error) = self.record(event) {
            eprintln!("{error}");
        }
    }

    /// Whether events can be stored, for policies that require it.
    pub fn can_record(&self) -> Result<(), String> {
        self.with_state(|state| state.set_meta("clock", Some(&now().to_string())))
            .map_err(|_| {
                "Your organization requires activity records, and this device cannot store them. The action was not started.".into()
            })
    }

    fn queue_usage(&self, id: &str, usage: &serde_json::Value) {
        // A device managed only by a file has nobody to report to.
        if self.client.is_some() || cfg!(test) {
            let queued =
                self.with_state(|state| state.queue_usage(&self.organization_id, id, usage));
            if let Err(error) = queued {
                eprintln!("{error}");
            }
        }
    }

    /// Raise the level of a conversation and return the one that now applies.
    fn raise(&self, id: &str, level: Level) -> Result<Level, String> {
        if self.state.is_none() {
            return Ok(level);
        }
        self.with_state(|state| state.raise_conversation(id, &self.organization_id, level))
    }

    /// Keep what an administrator would have to approve, so the user can ask.
    fn remember_request(&self, fingerprint: &str, summary: &str) {
        let request = serde_json::json!({"fingerprint": fingerprint, "summary": summary});
        let _ =
            self.with_state(|state| state.set_meta("blockedRequest", Some(&request.to_string())));
        prompt::changed();
    }

    fn conversation_level(&self, id: &str) -> Option<Level> {
        match self.with_state(|state| state.conversation(id)) {
            Ok(found) => found.map(|(_, level)| level),
            // Without the record the conversation could hold anything.
            Err(_) if self.state.is_some() => Some(Level::Restricted),
            Err(_) => None,
        }
    }

    fn adopt(&mut self, payload: BundlePayload, from_file: bool) {
        self.organization_name = payload.organization_name;
        self.revision = self.revision.max(payload.revision);
        self.valid_until = self.valid_until.min(payload.expires_at);
        self.projects.extend(payload.projects);
        self.layers
            .extend(payload.layers.into_iter().map(|mut layer| {
                if from_file && layer.scope != Scope::Project {
                    layer.scope = Scope::ManagedFile;
                }
                layer
            }));
    }

    /// The rules for a folder. With no folder the project is unknown, so the
    /// rules of every project apply.
    pub fn rules(&self, workspace: Option<&str>) -> Arc<Compiled> {
        let expired = now() > self.valid_until;
        let projects = workspace.filter(|path| !path.is_empty()).map(|folder| {
            let remotes = if self.projects.is_empty() {
                Vec::new()
            } else {
                git_remotes(Path::new(folder))
            };
            self.projects
                .iter()
                .filter(|project| project.matches(folder, &remotes))
                .map(|project| project.id.clone())
                .collect::<Vec<_>>()
        });
        let key = (expired, projects);
        let mut cache = self.compiled.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(found) = cache.get(&key) {
            return found.clone();
        }
        let mut layers: Vec<PolicyLayer> =
            self.layers
                .iter()
                .filter(|layer| {
                    layer.scope != Scope::Project
                        || key.1.as_ref().is_none_or(|ids| {
                            layer.scope_id.as_ref().is_none_or(|id| ids.contains(id))
                        })
                })
                .cloned()
                .collect();
        if expired {
            let all =
                EffectivePolicy::new(layers.clone()).when_expired() == ExpiredBehavior::BlockAll;
            layers.push(offline_layer(all));
        }
        let mut policy = EffectivePolicy::new(layers);
        let scanner = Scanner::new(&policy.layers).unwrap_or_else(|_| {
            // Rules that cannot be compiled cannot be enforced.
            policy = EffectivePolicy::new(vec![offline_layer(true)]);
            Scanner::new(&[]).expect("an empty rule set compiles")
        });
        let compiled = Arc::new(Compiled {
            policy,
            scanner,
            projects: key.1.clone().unwrap_or_default(),
            expired,
        });
        cache.insert(key, compiled.clone());
        compiled
    }
}

/// The built-in restrictions for a device without a usable policy.
fn offline_layer(everything: bool) -> PolicyLayer {
    let mut document = PolicyDocument::default();
    document.providers.external_processing = Some(Effect::Deny);
    // Agents contact their provider themselves, so none may start.
    document.agents.allowed = Some(Vec::new());
    let categories: Vec<ToolCategory> = if everything {
        document.providers.local_inference = Some(Effect::Deny);
        ToolCategory::ALL.to_vec()
    } else {
        use ToolCategory::*;
        vec![
            Browser,
            Network,
            Mcp,
            Integration,
            LiveVoice,
            WorkspaceExport,
            PackageInstall,
        ]
    };
    document.tools.categories = categories
        .into_iter()
        .map(|category| (category, Effect::Deny))
        .collect();
    PolicyLayer {
        policy_id: "built-in".into(),
        name: if everything {
            "Policy unavailable"
        } else {
            "Offline restrictions"
        }
        .into(),
        version: 1,
        scope: Scope::System,
        scope_id: None,
        document,
    }
}

/// Remote addresses from the repository's configuration file. Git itself is
/// not started, because this runs before every model request.
fn git_remotes(folder: &Path) -> Vec<String> {
    let Some(git) = folder
        .ancestors()
        .map(|parent| parent.join(".git"))
        .find(|git| git.exists())
    else {
        return Vec::new();
    };
    let mut directory = git.clone();
    if git.is_file() {
        // A linked worktree points to its own folder below the main one.
        let Some(target) = std::fs::read_to_string(&git).ok().and_then(|text| {
            text.strip_prefix("gitdir:")
                .map(|path| path.trim().to_string())
        }) else {
            return Vec::new();
        };
        directory = git.parent().unwrap_or(folder).join(target);
        if let Ok(common) = std::fs::read_to_string(directory.join("commondir")) {
            directory = directory.join(common.trim());
        }
    }
    std::fs::read_to_string(directory.join("config"))
        .unwrap_or_default()
        .lines()
        .filter_map(|line| line.trim().split_once('='))
        .filter(|(name, _)| name.trim().eq_ignore_ascii_case("url"))
        .map(|(_, url)| url.trim().trim_matches('"').to_string())
        .collect()
}

#[cfg(test)]
pub(crate) mod testing {
    use super::*;
    use std::cell::RefCell;

    thread_local! {
        static INSTALLED: RefCell<Option<Arc<Snapshot>>> = const { RefCell::new(None) };
    }

    pub fn installed() -> Option<Arc<Snapshot>> {
        INSTALLED.with(|slot| slot.borrow().clone())
    }

    /// Applies a policy to the current thread only, so tests that run at the
    /// same time keep their personal mode.
    pub struct Managed;
    impl Managed {
        pub fn with(document: serde_json::Value) -> Self {
            Self::install(document, None)
        }
        /// With storage for events and usage, as on an enrolled device.
        pub fn recording(document: serde_json::Value) -> (Self, Arc<Mutex<state::State>>) {
            let state = state::State::open(Path::new(":memory:")).unwrap();
            let state = Arc::new(Mutex::new(state));
            (Self::install(document, Some(state.clone())), state)
        }
        fn install(document: serde_json::Value, state: Option<Arc<Mutex<state::State>>>) -> Self {
            let document = PolicyDocument::parse(&document).expect("a valid policy");
            let snapshot = Snapshot {
                organization_id: "org".into(),
                organization_name: "Acme".into(),
                condition: Condition::Current,
                revision: 1,
                valid_until: i64::MAX,
                warning: None,
                projects: Vec::new(),
                layers: vec![PolicyLayer {
                    policy_id: "test".into(),
                    name: "Test policy".into(),
                    version: 1,
                    scope: Scope::Organization,
                    scope_id: None,
                    document,
                }],
                compiled: Mutex::default(),
                state,
                client: None,
                last_refusal: Mutex::default(),
            };
            INSTALLED.with(|slot| *slot.borrow_mut() = Some(Arc::new(snapshot)));
            Self
        }
    }
    impl Drop for Managed {
        fn drop(&mut self) {
            INSTALLED.with(|slot| *slot.borrow_mut() = None);
        }
    }
}

#[cfg(test)]
mod tests;
