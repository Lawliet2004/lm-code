//! Explicit, device-local prompt copies. No startup scan, automatic eviction or sending.
use super::{db_error, now, Result, Store};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const MAX_STASHES: i64 = 100;
const MAX_BYTES: usize = 16 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Attachment {
    id: String,
    name: String,
    size: u64,
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    image_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    media_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image_edit: Option<serde_json::Value>,
}

#[derive(Deserialize, Serialize)]
struct Quote {
    id: String,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    comment: Option<String>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Prompt {
    draft: String,
    attachments: Vec<Attachment>,
    quotes: Vec<Quote>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Summary {
    id: String,
    preview: String,
    files: i64,
    quotes: i64,
    created_at: i64,
}

impl Prompt {
    fn encode(&self) -> Result<(String, String)> {
        let title = self.draft.trim();
        if title.is_empty() && self.attachments.is_empty() && self.quotes.is_empty() {
            return Err("Write a prompt or add a file first.".into());
        }
        if self.draft.encode_utf16().count() > 100_000
            || self.attachments.len() > 8
            || self.quotes.len() > 6
            || self.quotes.iter().any(|q| {
                q.text.encode_utf16().count() > 8000
                    || q.comment
                        .as_ref()
                        .is_some_and(|value| value.encode_utf16().count() > 4000)
            })
        {
            return Err("This prompt exceeds the composer limits.".into());
        }
        for file in &self.attachments {
            if file.image_url.as_ref().is_some_and(|url| {
                ![
                    "data:image/png;base64,",
                    "data:image/jpeg;base64,",
                    "data:image/webp;base64,",
                ]
                .iter()
                .any(|prefix| url.starts_with(prefix))
            }) || file.media_url.as_ref().is_some_and(|url| {
                !url.starts_with("data:application/pdf;base64,")
                    && !url.starts_with("data:video/mp4;base64,")
            }) {
                return Err("Reattach this file before stashing the prompt.".into());
            }
        }
        let preview = if !title.is_empty() {
            title
        } else if let Some(file) = self.attachments.first() {
            &file.name
        } else {
            &self.quotes[0].text
        };
        let payload = serde_json::to_string(self).map_err(|e| e.to_string())?;
        if payload.len() > MAX_BYTES {
            return Err("Stashed prompts must fit within 16 MiB including attachments.".into());
        }
        Ok((preview.chars().take(180).collect(), payload))
    }
}

impl Store {
    fn save_stash(&self, prompt: &Prompt, preview: &str, payload: &str) -> Result<()> {
        // This optional table is independent of the conversation schema. Only
        // create it on first use, including for databases upgraded in place.
        self.connection
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS prompt_stash(
                id TEXT PRIMARY KEY, preview TEXT NOT NULL, files INTEGER NOT NULL,
                quotes INTEGER NOT NULL, created_at INTEGER NOT NULL, payload TEXT NOT NULL
            );",
            )
            .map_err(db_error)?;
        let saved = self
            .connection
            .execute(
                "INSERT INTO prompt_stash(id,preview,files,quotes,created_at,payload)
             SELECT ?1,?2,?3,?4,?5,?6 WHERE (SELECT count(*) FROM prompt_stash) < ?7",
                params![
                    Uuid::new_v4().to_string(),
                    preview,
                    prompt.attachments.len() as i64,
                    prompt.quotes.len() as i64,
                    now(),
                    payload,
                    MAX_STASHES
                ],
            )
            .map_err(db_error)?;
        if saved == 0 {
            return Err("Prompt stash is full. Delete a saved prompt to make room.".into());
        }
        Ok(())
    }

    fn stash_summaries(&self) -> Result<Vec<Summary>> {
        if !self
            .connection
            .table_exists(None, "prompt_stash")
            .map_err(db_error)?
        {
            return Ok(Vec::new());
        }
        let mut stmt = self.connection.prepare_cached(
            "SELECT id,preview,files,quotes,created_at FROM prompt_stash ORDER BY created_at DESC,rowid DESC"
        ).map_err(db_error)?;
        let rows = stmt
            .query_map([], |row| {
                Ok(Summary {
                    id: row.get(0)?,
                    preview: row.get(1)?,
                    files: row.get(2)?,
                    quotes: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(db_error)
    }

    fn stash_payload(&self, id: &str) -> Result<String> {
        self.connection
            .query_row(
                "SELECT payload FROM prompt_stash WHERE id=?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .ok_or_else(|| "This prompt is no longer in the stash.".into())
    }

    fn delete_stash(&self, id: &str) -> Result<()> {
        self.connection
            .execute("DELETE FROM prompt_stash WHERE id=?1", [id])
            .map_err(db_error)?;
        Ok(())
    }
}

#[tauri::command(async)]
pub(crate) fn stash_prompt(state: tauri::State<'_, crate::AppState>, prompt: Prompt) -> Result<()> {
    // Encode large files before taking the shared database lock.
    let (preview, payload) = prompt.encode()?;
    state.database()?.save_stash(&prompt, &preview, &payload)
}

#[tauri::command(async)]
pub(crate) fn list_stashed_prompts(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<Summary>> {
    state.database()?.stash_summaries()
}

#[tauri::command(async)]
pub(crate) fn read_stashed_prompt(
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> Result<Prompt> {
    let payload = state.database()?.stash_payload(&id)?;
    serde_json::from_str(&payload).map_err(|_| "This saved prompt could not be read.".into())
}

#[tauri::command(async)]
pub(crate) fn delete_stashed_prompt(
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> Result<()> {
    state.database()?.delete_stash(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stash_survives_reopen_and_lists_metadata_without_file_content() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("db.sqlite");
        let store = Store::open(&path).unwrap();
        assert!(store.stash_summaries().unwrap().is_empty());
        let value = json!({"draft":"  École\nReview  ","quotes":[{"id":"q","text":"line 2","comment":"Keep this fast"}],
            "attachments":[{"id":"a","name":"x.ts","size":8,"content":"file body"}]});
        let prompt: Prompt = serde_json::from_value(value.clone()).unwrap();
        let (title, payload) = prompt.encode().unwrap();
        store.save_stash(&prompt, &title, &payload).unwrap();
        drop(store);
        let store = Store::open(&path).unwrap();
        let rows = store.stash_summaries().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].preview, "École\nReview");
        assert!(!serde_json::to_string(&rows).unwrap().contains("file body"));
        let id = &rows[0].id;
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&store.stash_payload(id).unwrap()).unwrap(),
            value
        );
        store.delete_stash(id).unwrap();
        assert!(store.stash_summaries().unwrap().is_empty());
        assert!(store.stash_payload(id).is_err());
    }

    #[test]
    fn full_stash_does_not_evict_old_prompts_or_accept_invalid_data() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("db.sqlite")).unwrap();
        let mut prompt = Prompt {
            draft: String::new(),
            quotes: vec![],
            attachments: vec![],
        };
        assert!(prompt.encode().is_err());
        prompt.draft = "a".repeat(100_001);
        assert!(prompt.encode().is_err());
        for i in 0..MAX_STASHES {
            prompt.draft = i.to_string();
            let (title, payload) = prompt.encode().unwrap();
            store.save_stash(&prompt, &title, &payload).unwrap();
        }
        let (title, payload) = prompt.encode().unwrap();
        assert!(store.save_stash(&prompt, &title, &payload).is_err());
        let rows = store.stash_summaries().unwrap();
        assert_eq!(rows.len(), MAX_STASHES as usize);
        assert_eq!(rows.last().unwrap().preview, "0");
    }
}
