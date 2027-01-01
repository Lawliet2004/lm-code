//! What the sidebar does to threads: archive, settle, snooze, pin, trash, and all of it back.
//! One call moves any number of threads at once and says where they were before.
use super::{index, TaskMeta, WorkspaceIndex};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const LATEST: i64 = 8_640_000_000_000_000;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Step {
    Archive,
    Restore,
    Trash,
    Settle,
    Reopen,
    Snooze { until: Option<i64> },
    Wake,
    Pin,
    Unpin,
    /// Undo: each thread goes back to the place an earlier step reported.
    Back { places: BTreeMap<String, Place> },
}

/// Only what a step changes. A folder or project chosen in between stays.
#[derive(Clone, Default, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Place {
    archived: bool,
    pinned: bool,
    trashed_at: Option<i64>,
    settled_at: Option<i64>,
    active_at: Option<i64>,
    snoozed_at: Option<i64>,
    snoozed_until: Option<i64>,
}
impl Place {
    fn of(meta: &TaskMeta) -> Self {
        Self {
            archived: meta.archived,
            pinned: meta.pinned,
            trashed_at: meta.trashed_at,
            settled_at: meta.settled_at,
            active_at: meta.active_at,
            snoozed_at: meta.snoozed_at,
            snoozed_until: meta.snoozed_until,
        }
    }
    fn put(&self, meta: &mut TaskMeta) {
        meta.archived = self.archived;
        meta.pinned = self.pinned;
        meta.trashed_at = self.trashed_at;
        meta.settled_at = self.settled_at;
        meta.active_at = self.active_at;
        meta.snoozed_at = self.snoozed_at;
        meta.snoozed_until = self.snoozed_until;
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Moved {
    index: WorkspaceIndex,
    /// Where each moved thread was, for undoing it.
    before: BTreeMap<String, Place>,
    /// Threads that stayed, because they are working.
    busy: Vec<String>,
}

impl Step {
    /// Putting work away must not hide an agent that is still at it.
    fn needs_rest(&self) -> bool {
        matches!(self, Self::Archive | Self::Trash | Self::Settle)
    }
    fn apply(&self, id: &str, meta: &mut TaskMeta, now: i64) -> Result<(), String> {
        let mut place = Place::of(meta);
        let awake = |place: &mut Place| (place.snoozed_at, place.snoozed_until) = (None, None);
        match self {
            Self::Archive => {
                place.archived = true;
                awake(&mut place);
            }
            Self::Restore => (place.archived, place.trashed_at) = (false, None),
            Self::Trash => (place.archived, place.trashed_at) = (true, Some(now)),
            Self::Settle => {
                (place.pinned, place.settled_at, place.active_at) = (false, Some(now), None);
                awake(&mut place);
            }
            Self::Reopen => {
                (place.settled_at, place.active_at) = (None, Some(now));
                awake(&mut place);
            }
            Self::Snooze { until } => {
                if until.is_some_and(|time| time <= now || time > LATEST) {
                    return Err("Choose a future time.".into());
                }
                if meta.archived || meta.trashed_at.is_some() || meta.side_chat {
                    return Err("Restore the thread before snoozing it.".into());
                }
                (place.snoozed_at, place.snoozed_until) = (Some(now), *until);
                (place.active_at, place.settled_at) = (Some(now), None);
            }
            Self::Wake => {
                (place.active_at, place.settled_at) = (Some(now), None);
                awake(&mut place);
            }
            Self::Pin => place.pinned = true,
            Self::Unpin => place.pinned = false,
            Self::Back { places } => place = places.get(id).ok_or("Nothing to undo for this thread.")?.clone(),
        }
        place.put(meta);
        Ok(())
    }
}

fn take(store: &crate::store::Store, ids: &[String], step: &Step, resting: impl Fn(&str) -> bool, now: i64) -> Result<Moved, String> {
    let mut data = index(store)?;
    let (mut before, mut busy) = (BTreeMap::new(), vec![]);
    for id in ids.iter().collect::<BTreeSet<_>>() {
        if !store.conversation_exists(id)? {
            if ids.len() == 1 {
                return Err("Thread no longer exists.".into());
            }
            continue;
        }
        if step.needs_rest() && !resting(id) {
            busy.push(id.clone());
            continue;
        }
        let meta = data.tasks.entry(id.clone()).or_default();
        let place = Place::of(meta);
        step.apply(id, meta, now)?;
        before.insert(id.clone(), place);
    }
    if before.is_empty() && !busy.is_empty() {
        return Err(if busy.len() == 1 { "Stop the response in this thread first." } else { "These threads are still working. Stop them first." }.into());
    }
    store.save_setting("workspace_index_v1", &data)?;
    Ok(Moved { index: data, before, busy })
}

/// Moves only how threads are listed. Folders, permissions and messages stay as they are.
#[tauri::command(async)]
pub fn move_threads(state: tauri::State<'_, crate::AppState>, ids: Vec<String>, step: Step) -> Result<Moved, String> {
    let _guard = state.operation.try_shared().map_err(|_| "Wait for the active operation.")?;
    take(&*state.database()?, &ids, &step, |id| state.turns.acquire(id).is_ok(), crate::store::now())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, crate::store::Store, Vec<String>) {
        let temp = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(&temp.path().join("moves.sqlite")).unwrap();
        let ids: Vec<_> = (0..3).map(|_| store.create_conversation().unwrap().id).collect();
        let mut data = index(&store).unwrap();
        data.tasks.insert(ids[0].clone(), TaskMeta { pinned: true, workspace_path: Some("/w".into()), snoozed_at: Some(5), snoozed_until: Some(900), ..Default::default() });
        data.tasks.insert(ids[1].clone(), TaskMeta { active_at: Some(7), ..Default::default() });
        store.save_setting("workspace_index_v1", &data).unwrap();
        (temp, store, ids)
    }
    fn step(value: serde_json::Value) -> Step {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn several_threads_move_at_once_and_every_step_can_be_undone() {
        let (_temp, store, ids) = store();
        let start: Vec<_> = { let data = index(&store).unwrap(); ids.iter().map(|id| data.tasks.get(id).map(Place::of).unwrap_or_default()).collect() };
        for kind in ["archive", "trash", "settle", "reopen", "snooze", "wake", "pin", "unpin", "restore"] {
            let moved = take(&store, &ids, &step(serde_json::json!({ "kind": kind, "until": 500 })), |_| true, 100).unwrap();
            assert_eq!(moved.before.len(), 3, "{kind}");
            // A folder chosen in between is not part of the move.
            let mut data = index(&store).unwrap();
            data.tasks.get_mut(&ids[1]).unwrap().workspace_path = Some("/later".into());
            store.save_setting("workspace_index_v1", &data).unwrap();
            let places = serde_json::to_value(&moved.before).unwrap();
            take(&store, &ids, &step(serde_json::json!({ "kind": "back", "places": places })), |_| false, 200).unwrap();
            let data = index(&store).unwrap();
            for (id, place) in ids.iter().zip(&start) {
                assert_eq!(&Place::of(&data.tasks[id]), place, "{kind}");
            }
            assert_eq!(data.tasks[&ids[0]].workspace_path.as_deref(), Some("/w"));
            assert_eq!(data.tasks[&ids[1]].workspace_path.as_deref(), Some("/later"));
        }
    }

    #[test]
    fn a_working_thread_is_not_put_away_and_the_others_are() {
        let (_temp, store, ids) = store();
        let moved = take(&store, &ids, &Step::Archive, |id| id != ids[1], 100).unwrap();
        assert_eq!(moved.busy, [ids[1].clone()]);
        assert!(moved.index.tasks[&ids[0]].archived && !moved.index.tasks[&ids[1]].archived);
        assert_eq!(moved.index.tasks[&ids[0]].snoozed_at, None);
        assert!(take(&store, &ids[1..2], &Step::Trash, |_| false, 100).is_err());
        // Snoozing hides a row, not the work, and pinning does not hide anything.
        assert!(take(&store, &ids[1..2], &Step::Snooze { until: None }, |_| false, 100).unwrap().busy.is_empty());
        assert!(take(&store, &ids[1..2], &Step::Pin, |_| false, 100).unwrap().index.tasks[&ids[1]].pinned);
    }

    #[test]
    fn a_time_in_the_past_or_a_thread_that_is_gone_is_refused() {
        let (_temp, store, ids) = store();
        assert!(take(&store, &ids[..1], &Step::Snooze { until: Some(99) }, |_| true, 100).is_err());
        assert!(take(&store, &["gone".into()], &Step::Archive, |_| true, 100).is_err());
        let mixed = [ids[2].clone(), "gone".into()];
        assert_eq!(take(&store, &mixed, &Step::Archive, |_| true, 100).unwrap().before.len(), 1);
        assert!(take(&store, &ids[2..], &Step::Snooze { until: None }, |_| true, 100).is_err(), "restore it first");
        // Nothing of a refused step is kept.
        let both = [ids[1].clone(), ids[2].clone()];
        assert!(take(&store, &both, &Step::Snooze { until: None }, |_| true, 100).is_err());
        assert_eq!(index(&store).unwrap().tasks[&ids[1]].snoozed_at, None);
    }
}
