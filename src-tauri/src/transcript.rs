//! Incremental reads for reconnected windows. Normal senders already have an IPC
//! stream. Only track rows while a window is recovering a backend-owned turn.
use crate::{
    presentation::Record,
    store::{Message, Store},
    AppState,
};
use rusqlite::{params, Connection};
use serde::Serialize;

pub(crate) fn initialize(db: &Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS transcript_watch(
            conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE
         );
         CREATE TABLE IF NOT EXISTS transcript_changes(
            revision INTEGER PRIMARY KEY AUTOINCREMENT,
            conversation_id TEXT NOT NULL REFERENCES transcript_watch(conversation_id) ON DELETE CASCADE,
            message_id TEXT NOT NULL,
            UNIQUE(conversation_id, message_id)
         );
         CREATE INDEX IF NOT EXISTS transcript_changes_by_chat ON transcript_changes(conversation_id, revision);"
    ).map_err(|e| e.to_string())?;
    for table in ["messages", "message_presentations", "message_inference"] {
        for event in ["INSERT", "UPDATE", "DELETE"] {
            let row = if event == "DELETE" { "OLD" } else { "NEW" };
            let (chat, message) = if table == "messages" {
                (format!("{row}.conversation_id"), format!("{row}.id"))
            } else {
                (
                    format!("(SELECT conversation_id FROM messages WHERE id={row}.message_id)"),
                    format!("{row}.message_id"),
                )
            };
            // A deletion invalidates the order. An empty marker forces a complete read.
            let marker = if table == "messages" && event == "DELETE" {
                "''"
            } else {
                &message
            };
            db.execute_batch(&format!(
                "CREATE TRIGGER IF NOT EXISTS transcript_{table}_{event} AFTER {event} ON {table}
                 WHEN EXISTS(SELECT 1 FROM transcript_watch WHERE conversation_id={chat})
                 BEGIN
                   INSERT INTO transcript_changes(conversation_id,message_id) VALUES({chat},{marker})
                   ON CONFLICT(conversation_id,message_id) DO UPDATE SET revision=excluded.revision;
                 END;"
            )).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Transcript {
    revision: i64,
    reset: bool,
    messages: Vec<Message>,
    presentations: Vec<Record>,
}

impl Store {
    fn read_transcript(
        &self,
        id: &str,
        since: Option<i64>,
        finished: bool,
    ) -> Result<Transcript, String> {
        let tx = self
            .connection
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        let started = if finished {
            tx.execute(
                "DELETE FROM transcript_watch WHERE conversation_id=?1",
                [id],
            )
            .map_err(|e| e.to_string())?;
            false
        } else if since.is_none() {
            tx.execute("INSERT OR IGNORE INTO transcript_watch VALUES(?1)", [id])
                .map_err(|e| e.to_string())?
                > 0
        } else {
            !tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM transcript_watch WHERE conversation_id=?1)",
                [id],
                |r| r.get::<_, bool>(0),
            )
            .map_err(|e| e.to_string())?
        };
        if started && since.is_some() {
            tx.execute("INSERT INTO transcript_watch VALUES(?1)", [id])
                .map_err(|e| e.to_string())?;
        }
        let (revision, deleted): (i64, bool) = tx
            .query_row(
                "SELECT COALESCE(MAX(revision),0), EXISTS(SELECT 1 FROM transcript_changes
              WHERE conversation_id=?1 AND message_id='' AND revision>?2)
             FROM transcript_changes WHERE conversation_id=?1",
                params![id, since],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        let reset = started || finished || deleted || since.is_none_or(|cursor| cursor > revision);
        let (messages, presentations) = if reset {
            (self.messages(id)?, self.presentations(id)?)
        } else if since == Some(revision) {
            (vec![], vec![])
        } else {
            (
                self.changed_messages(id, since)?,
                self.changed_presentations(id, since)?,
            )
        };
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Transcript {
            revision,
            reset,
            messages,
            presentations,
        })
    }
}

#[tauri::command(async)]
pub fn recover_transcript(
    state: tauri::State<'_, AppState>,
    id: String,
    since: Option<i64>,
    finished: bool,
) -> Result<Transcript, String> {
    if finished {
        crate::commands::reconcile_orphaned_turn(&state, &id)?;
    }
    state.database()?.read_transcript(&id, since, finished)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deltas_include_edits_metrics_visual_state_and_deletes() {
        let store = Store::open_memory().unwrap();
        let id = store.create_conversation().unwrap().id;
        let first = store
            .append_message(&id, "user", "first", "complete")
            .unwrap();
        let second = store
            .append_message(&id, "assistant", "answer", "complete")
            .unwrap();
        let full = store.read_transcript(&id, None, false).unwrap();
        assert_eq!(full.messages.len(), 2);
        assert!(store
            .read_transcript(&id, Some(full.revision), false)
            .unwrap()
            .messages
            .is_empty());
        store
            .connection
            .execute(
                "UPDATE messages SET content='updated' WHERE id=?1",
                [&first.id],
            )
            .unwrap();
        let delta = store
            .read_transcript(&id, Some(full.revision), false)
            .unwrap();
        assert_eq!(delta.messages.len(), 1);
        assert_eq!(delta.messages[0].content, "updated");
        store
            .connection
            .execute(
                "INSERT INTO message_inference VALUES(?1,'{}')",
                [&second.id],
            )
            .unwrap();
        let metrics = store
            .read_transcript(&id, Some(delta.revision), false)
            .unwrap();
        assert_eq!(metrics.messages[0].id, second.id);
        store
            .connection
            .execute(
                "INSERT INTO message_presentations VALUES(?1,'{}')",
                [&second.id],
            )
            .unwrap();
        let visual = store
            .read_transcript(&id, Some(metrics.revision), false)
            .unwrap();
        assert_eq!(visual.presentations.len(), 1);
        assert_eq!(visual.messages.len(), 1);
        store
            .connection
            .execute("DELETE FROM messages WHERE id=?1", [&first.id])
            .unwrap();
        assert!(
            store
                .read_transcript(&id, Some(visual.revision), false)
                .unwrap()
                .reset
        );
        assert_eq!(
            store
                .read_transcript(&id, None, true)
                .unwrap()
                .messages
                .len(),
            1
        );
        assert_eq!(
            store
                .connection
                .query_row("SELECT COUNT(*) FROM transcript_changes", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
}
