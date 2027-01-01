use super::{db_error, Result, Store};
use crate::sessions::Hit;
use rusqlite::{params, Connection};

/// How the composer starts a message that carries files.
const ATTACHMENTS: &str = r#"{"kind":"lmcode-attachments-v1""#;

/// SQL for the readable text of a message. Messages with files keep Base64
/// media in the same column. Nobody searches for that, and a trigram index
/// stores it about four times over. Only built-in functions are used, because
/// the triggers below also run on connections that never search.
pub(super) fn message_text(column: &str, with_files: bool) -> String {
    let files = if with_files {
        format!(
            "||coalesce((SELECT group_concat(char(10)||coalesce(json_extract({column},file.fullkey||'.name'),'')
               ||char(10)||coalesce(json_extract({column},file.fullkey||'.content'),''),'')
             FROM json_each({column},'$.attachments') AS file),'')"
        )
    } else {
        String::new()
    };
    format!(
        "CASE WHEN substr({column},1,{})='{ATTACHMENTS}' AND json_valid({column})
           THEN coalesce(json_extract({column},'$.text'),''){files} ELSE {column} END",
        ATTACHMENTS.len()
    )
}

/// A message as another model should read it, without attachment data.
pub(crate) struct ThreadText {
    pub id: String,
    pub role: String,
    pub text: String,
    pub status: String,
    pub has_files: bool,
}

impl Store {
    /// Bound follow-up hints to visible user text in this thread. No files or tool output.
    pub(crate) fn previous_topic(&self, conversation: &str) -> Result<Option<String>> {
        let sql = format!("SELECT substr({}, 1, 480) FROM messages WHERE conversation_id=?1 AND role='user' ORDER BY created_at DESC,rowid DESC LIMIT 4", message_text("content", false));
        let mut statement = self.connection.prepare(&sql).map_err(db_error)?;
        let rows = statement
            .query_map([conversation], |row| row.get::<_, String>(0))
            .map_err(db_error)?;
        for row in rows {
            let text = row.map_err(db_error)?;
            if !text.trim().is_empty() && !crate::retrieval::recall::follow_up(&text) {
                return Ok(Some(text));
            }
        }
        Ok(None)
    }

    /// What the person sent last, the newest first and each text once. Without a
    /// thread, from every thread that is not in the Trash.
    pub(crate) fn recent_prompts(&self, conversation: Option<&str>, limit: usize) -> Result<Vec<String>> {
        let sql = format!("SELECT conversation_id, substr({},1,20000) FROM messages WHERE role='user' AND (?1 IS NULL OR conversation_id=?1) ORDER BY created_at DESC,rowid DESC LIMIT 400", message_text("content", false));
        let index: crate::workspace_ui::WorkspaceIndex = self.setting("workspace_index_v1")?;
        let mut statement = self.connection.prepare(&sql).map_err(db_error)?;
        let rows = statement.query_map([conversation], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).map_err(db_error)?;
        let mut found: Vec<String> = Vec::new();
        for row in rows {
            let (thread, text) = row.map_err(db_error)?;
            // A thread that another agent gave a task was not written by the person.
            let hidden = conversation.is_none() && index.tasks.get(&thread).is_some_and(|task| task.trashed_at.is_some() || task.parent_thread.is_some());
            let text = text.split("\n\nAttached files (reference data;").next().unwrap_or("").trim();
            let only_files = matches!(text, "Review the attached files." | "Please review the attached files.");
            if !hidden && !only_files && !text.is_empty() && !found.iter().any(|known| known == text) {
                found.push(text.to_string());
                if found.len() == limit {
                    break;
                }
            }
        }
        Ok(found)
    }

    /// The messages of a thread that follow one of them, or all of them when it
    /// is unknown.
    pub(crate) fn thread_text_after(
        &self,
        conversation: &str,
        after: Option<&str>,
    ) -> Result<Vec<ThreadText>> {
        let sql = format!(
            "SELECT id, role, {}, status, role='user' AND substr(content,1,{})='{ATTACHMENTS}' FROM messages
             WHERE conversation_id=?1 AND (created_at,rowid) > (
               coalesce((SELECT created_at FROM messages WHERE id=?2 AND conversation_id=?1),-1),
               coalesce((SELECT rowid FROM messages WHERE id=?2 AND conversation_id=?1),-1))
             ORDER BY created_at, rowid",
            message_text("content", false),
            ATTACHMENTS.len()
        );
        let mut statement = self.connection.prepare(&sql).map_err(db_error)?;
        let rows = statement
            .query_map(params![conversation, after], |row| {
                Ok(ThreadText {
                    id: row.get(0)?,
                    role: row.get(1)?,
                    text: row.get(2)?,
                    status: row.get(3)?,
                    has_files: row.get(4)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
}

/// Removes the index and its triggers. The next search builds them again.
pub(crate) const DROP_INDEX: &str = "DROP TRIGGER IF EXISTS message_search_add;
    DROP TRIGGER IF EXISTS message_search_remove;
    DROP TRIGGER IF EXISTS message_search_edit;
    DROP TABLE IF EXISTS message_search;";

// Index settled messages once, never on each token. Active rows are searched
// directly. Creating the table and all triggers together makes retries safe.
fn ensure_index(db: &Connection) -> rusqlite::Result<()> {
    if db.table_exists(None, "message_search")? {
        return Ok(());
    }
    let (saved, added) = (
        message_text("content", true),
        message_text("NEW.content", true),
    );
    let tx = db.unchecked_transaction()?;
    tx.execute_batch(&format!(
        "CREATE VIRTUAL TABLE message_search USING fts5(content, content='', contentless_delete=1, tokenize='trigram');
         INSERT INTO message_search(rowid,content) SELECT rowid,{saved} FROM messages WHERE status!='streaming';
         CREATE TRIGGER message_search_add AFTER INSERT ON messages WHEN NEW.status!='streaming' BEGIN
           INSERT INTO message_search(rowid,content) VALUES(NEW.rowid,{added});
         END;
         CREATE TRIGGER message_search_remove AFTER DELETE ON messages WHEN OLD.status!='streaming' BEGIN
           DELETE FROM message_search WHERE rowid=OLD.rowid;
         END;
         CREATE TRIGGER message_search_edit AFTER UPDATE OF content,status ON messages
         WHEN (OLD.status!='streaming' OR NEW.status!='streaming') AND (OLD.content!=NEW.content OR OLD.status!=NEW.status) BEGIN
           DELETE FROM message_search WHERE rowid=OLD.rowid AND OLD.status!='streaming';
           INSERT INTO message_search(rowid,content) SELECT NEW.rowid,{added} WHERE NEW.status!='streaming';
         END;",
    ))?;
    tx.commit()
}

fn literal(query: &str) -> Result<regex::Regex> {
    if query.is_empty() || query.chars().count() > 200 || query.contains('\0') {
        return Err("Search query must be 1-200 characters.".into());
    }
    // SQLite lower() only folds ASCII, so match in Rust.
    regex::RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
        .map_err(|e| e.to_string())
}

impl Store {
    #[cfg(test)]
    pub fn search_sessions(&self, query: &str, limit: usize) -> Result<Vec<Hit>> {
        self.search_filtered(query, limit, None, 0, None)
    }

    pub(crate) fn search_filtered(
        &self,
        query: &str,
        limit: usize,
        ids: Option<&[String]>,
        offset: usize,
        role: Option<&str>,
    ) -> Result<Vec<Hit>> {
        let query = query.trim();
        // One compiled matcher serves both the SQL filter and the excerpts, so
        // regex + UTF-8 char offset scanning never runs twice inside SQLite.
        let needle = literal(query)?;
        if ids.is_some_and(|ids| ids.is_empty()) {
            return Ok(Vec::new());
        }
        let filter_needle = needle.clone();
        self.connection
            .create_scalar_function(
                "match_position",
                2,
                rusqlite::functions::FunctionFlags::SQLITE_UTF8
                    | rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC,
                move |ctx| {
                    let text = ctx
                        .get_raw(0)
                        .as_str()
                        .map_err(|e| rusqlite::Error::UserFunctionError(Box::new(e)))?;
                    Ok(if filter_needle.is_match(text) {
                        1i64
                    } else {
                        0i64
                    })
                },
            )
            .map_err(db_error)?;
        let indexed = if query.chars().count() >= 3 {
            if self.fts_initialized.get() {
                true
            } else if ensure_index(&self.connection).is_ok() {
                self.fts_initialized.set(true);
                true
            } else {
                false
            }
        } else {
            false
        };
        // Parameterized quoted phrase for FTS, followed by a literal comparison
        // for identical results with short queries and punctuation.
        let candidates = if indexed {
            "m.rowid IN (SELECT rowid FROM message_search WHERE message_search MATCH ?1
              UNION ALL SELECT rowid FROM messages WHERE status='streaming')"
        } else {
            "?1 IS NOT NULL"
        };
        let text = message_text("m.content", true);
        let sql = format!(
            "SELECT c.id, c.title, m.id, m.role, {text}, m.created_at
             FROM messages m JOIN conversations c ON c.id=m.conversation_id
             WHERE {candidates} AND (?3 IS NULL OR m.conversation_id IN (SELECT value FROM json_each(?3)))
             AND (?4 IS NULL OR m.role=?4) AND match_position({text},?2)>0
             ORDER BY m.created_at DESC,m.rowid DESC LIMIT ?5 OFFSET ?6"
        );
        let phrase = format!("\"{}\"", query.replace('"', "\"\""));
        let filter = ids.map(|ids| serde_json::json!(ids).to_string());
        let mut stmt = self.connection.prepare_cached(&sql).map_err(db_error)?;
        let rows = stmt
            .query_map(
                params![
                    phrase,
                    query,
                    filter,
                    role,
                    limit.min(100) as i64,
                    offset as i64
                ],
                |row| {
                    let content: String = row.get(4)?;
                    let excerpt = build_excerpt(&content, &needle);
                    Ok(Hit {
                        conversation_id: row.get(0)?,
                        conversation_title: row.get(1)?,
                        message_id: row.get(2)?,
                        role: row.get(3)?,
                        excerpt,
                        created_at: row.get(5)?,
                    })
                },
            )
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Every prompt and reply in one conversation that contains `query`, oldest
    /// first, with the number of times it appears in the text a reader sees.
    pub(crate) fn find_in_conversation(&self, id: &str, query: &str) -> Result<Vec<Found>> {
        let needle = literal(query.trim())?;
        let sql = format!(
            "SELECT m.id,m.role,{} FROM messages m
             WHERE m.conversation_id=?1 AND m.role IN ('user','assistant') ORDER BY m.created_at,m.rowid",
            message_text("m.content", false)
        );
        let mut stmt = self.connection.prepare_cached(&sql).map_err(db_error)?;
        let mut rows = stmt.query([id]).map_err(db_error)?;
        let mut found = Vec::new();
        while let Some(row) = rows.next().map_err(db_error)? {
            let role: String = row.get(1).map_err(db_error)?;
            let text = row.get_ref(2).map_err(db_error)?;
            let text = text.as_str().map_err(|e| e.to_string())?;
            let count = if role == "assistant" {
                rendered_matches(text, &needle)
            } else {
                needle.find_iter(text).count()
            };
            if count > 0 {
                found.push(Found {
                    message_id: row.get(0).map_err(db_error)?,
                    count,
                });
            }
        }
        Ok(found)
    }

    /// What each bookmark points at. `matched` tells whether the text contains
    /// `query`, and the excerpt then starts near it. Deleted messages are left
    /// out, so the caller can tell which bookmarks lost theirs.
    pub(crate) fn bookmarked_messages(
        &self,
        ids: &[String],
        query: &str,
    ) -> Result<Vec<Bookmarked>> {
        let query = query.trim();
        let needle = (!query.is_empty()).then(|| literal(query)).transpose()?;
        let sql = format!(
            "SELECT m.id,m.conversation_id,m.role,m.created_at,{} FROM messages m
             WHERE m.id IN (SELECT value FROM json_each(?1)) ORDER BY m.created_at DESC,m.rowid DESC",
            message_text("m.content", true)
        );
        let mut stmt = self.connection.prepare_cached(&sql).map_err(db_error)?;
        let rows = stmt
            .query_map([serde_json::json!(ids).to_string()], |row| {
                let content: String = row.get(4)?;
                let matched = needle
                    .as_ref()
                    .is_some_and(|needle| needle.is_match(&content));
                Ok(Bookmarked {
                    message_id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    role: row.get(2)?,
                    created_at: row.get(3)?,
                    excerpt: match &needle {
                        Some(needle) => build_excerpt(&content, needle),
                        None => content.chars().take(280).collect(),
                    },
                    matched,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// The first readable message and the last four, without files or tools.
    /// Text stops at a size no caller shows in full.
    pub(crate) fn conversation_excerpts(&self, id: &str) -> Result<Vec<Excerpt>> {
        let sql = format!(
            "WITH visible AS MATERIALIZED (
               SELECT rowid AS row,created_at FROM messages
               WHERE conversation_id=?1 AND role!='tool' AND status!='streaming' AND trim(content)!='')
             SELECT m.role,substr({},1,16384) FROM messages m WHERE m.rowid IN (
               SELECT row FROM (SELECT row FROM visible ORDER BY created_at,row LIMIT 1)
               UNION SELECT row FROM (SELECT row FROM visible ORDER BY created_at DESC,row DESC LIMIT 4))
             ORDER BY m.created_at,m.rowid",
            message_text("m.content", false)
        );
        let mut stmt = self.connection.prepare_cached(&sql).map_err(db_error)?;
        let rows = stmt
            .query_map([id], |row| {
                Ok(Excerpt {
                    role: row.get(0)?,
                    content: row.get(1)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub message_id: String,
    pub count: usize,
}

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmarked {
    pub message_id: String,
    pub conversation_id: String,
    pub role: String,
    pub created_at: i64,
    pub excerpt: String,
    pub matched: bool,
}

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Excerpt {
    pub role: String,
    pub content: String,
}

/// Link targets are not on screen, so they never count. Emphasis marks are not
/// either, but the same characters are visible inside code (`__init__`).
fn rendered_matches(text: &str, needle: &regex::Regex) -> usize {
    static LINK: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"!?\[([^\]\n]*)\]\([^)\n]*\)").unwrap());
    static MARKS: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"\*\*|__|~~|`").unwrap());
    let text = LINK.replace_all(text, "$1");
    let plain = MARKS.replace_all(&text, "");
    needle
        .find_iter(&text)
        .count()
        .max(needle.find_iter(&plain).count())
}

fn build_excerpt(content: &str, needle: &regex::Regex) -> String {
    let Some(matched) = needle.find(content) else {
        return content.chars().take(280).collect();
    };
    // Walk backward up to 40 Unicode scalar values from the match start in O(40)
    // instead of counting characters from byte 0 of a potentially 1 MiB message.
    let start = content[..matched.start()]
        .char_indices()
        .rev()
        .nth(39)
        .map_or(0, |(idx, _)| idx);
    content[start..].chars().take(280).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multilingual_literal_search_preserves_excerpt_offsets() {
        let store = Store::open_memory().unwrap();
        let id = store.create_conversation().unwrap().id;
        store
            .append_message(
                &id,
                "user",
                &format!("{} ÉCOLE ΔΟΚΙΜΗ Привет. [Α]", "猫".repeat(500)),
                "complete",
            )
            .unwrap();
        for needle in ["école", "δοκιμη", "привет.", "[α]", "é", "Α"] {
            let result = store.search_sessions(needle, 1).unwrap();
            assert_eq!(result.len(), 1, "{needle}");
            assert!(result[0].excerpt.contains("ÉCOLE"));
        }
        assert!(store.search_sessions("привет?", 1).unwrap().is_empty());
    }

    #[test]
    fn bookmarks_are_found_by_text_in_every_thread_without_file_data() {
        let store = Store::open_memory().unwrap();
        let a = store.create_conversation().unwrap().id;
        let b = store.create_conversation().unwrap().id;
        let long = format!("{} École deploy steps", "x".repeat(600));
        let first = store
            .append_message(&a, "assistant", &long, "complete")
            .unwrap()
            .id;
        let file = r#"{"kind":"lmcode-attachments-v1","text":"See the photo","attachments":[{"name":"a.png","content":"","imageUrl":"data:image/png;base64,QUJD"}]}"#;
        let second = store
            .append_message(&b, "user", file, "complete")
            .unwrap()
            .id;
        store
            .append_message(&b, "assistant", "école, not bookmarked", "complete")
            .unwrap();
        let ids = [first.clone(), second.clone(), "deleted".to_string()];

        let all = store.bookmarked_messages(&ids, " ").unwrap();
        assert_eq!(all.len(), 2);
        assert!(all.iter().all(|row| !row.matched));
        let photo = all.iter().find(|row| row.message_id == second).unwrap();
        assert_eq!(
            (photo.conversation_id.as_str(), photo.role.as_str()),
            (b.as_str(), "user")
        );
        assert!(photo.excerpt.starts_with("See the photo") && !photo.excerpt.contains("QUJD"));

        let found = store.bookmarked_messages(&ids, "école").unwrap();
        let hit = found.iter().find(|row| row.message_id == first).unwrap();
        assert!(hit.matched && hit.excerpt.contains("École deploy"));
        assert_eq!(found.iter().filter(|row| row.matched).count(), 1);
    }

    #[test]
    fn search_scopes_before_paging_and_keeps_literal_unicode_context() {
        let store = Store::open_memory().unwrap();
        let a = store.create_conversation().unwrap().id;
        let b = store.create_conversation().unwrap().id;
        let needle = format!("{}%_\"hello", "猫".repeat(100));
        store
            .append_message(
                &a,
                "user",
                &format!("{}{}", "x".repeat(600), needle),
                "complete",
            )
            .unwrap();
        for _ in 0..21 {
            store
                .append_message(&b, "assistant", &needle, "complete")
                .unwrap();
        }
        let hits = store
            .search_filtered(&needle, 1, Some(std::slice::from_ref(&a)), 0, None)
            .unwrap();
        assert!(hits[0].excerpt.contains(&needle));
        assert!(store
            .connection
            .table_exists(None, "message_search")
            .unwrap());
        assert_eq!(
            store
                .search_filtered("HELLO", 20, None, 20, Some("assistant"))
                .unwrap()
                .len(),
            1
        );
        assert_eq!(store.search_sessions("%_", 50).unwrap().len(), 22);
        store
            .connection
            .execute(
                "UPDATE messages SET content='changed' WHERE conversation_id=?1",
                [&a],
            )
            .unwrap();
        store.delete_conversation(&b).unwrap();
        assert!(store.search_sessions("hello", 20).unwrap().is_empty());
        assert_eq!(store.search_sessions("changed", 20).unwrap().len(), 1);
        store
            .append_message(&a, "assistant", "stream text", "streaming")
            .unwrap();
        assert_eq!(store.search_sessions("stream", 10).unwrap().len(), 1);
        store
            .connection
            .execute_batch("UPDATE messages SET status='complete' WHERE status='streaming'")
            .unwrap();
        assert_eq!(store.search_sessions("stream", 10).unwrap().len(), 1);
    }

    fn image_message(text: &str, bytes: usize) -> String {
        // Varied data, as a real image has, so trigrams do not repeat.
        let mut state = 7u64;
        let data: String = (0..bytes)
            .map(|_| {
                state = state
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
                    [(state >> 58) as usize] as char
            })
            .collect();
        format!(
            r#"{{"kind":"lmcode-attachments-v1","text":{},"attachments":[{{"name":"diagram.png","content":"","imageUrl":"data:image/png;base64,{data}zebraneedle"}},{{"name":"notes.md","content":"quarterly budget"}}]}}"#,
            serde_json::json!(text)
        )
    }

    #[test]
    fn attachment_media_stays_out_of_the_index_and_the_results() {
        let store = Store::open_memory().unwrap();
        let id = store.create_conversation().unwrap().id;
        let message = image_message("What does \"this\" show?\nBe brief", 1024 * 1024);
        store
            .append_message(&id, "user", &message, "complete")
            .unwrap();
        // One row is indexed from the table and one through the trigger.
        assert!(store.search_sessions("zebraneedle", 5).unwrap().is_empty());
        store
            .append_message(&id, "user", &message, "complete")
            .unwrap();
        for query in ["zebraneedle", "base64", "imageUrl", "zz"] {
            assert!(
                store.search_sessions(query, 5).unwrap().is_empty(),
                "{query}"
            );
        }
        for query in [
            "\"this\" show?\nBe",
            "diagram.png",
            "quarterly budget",
            "hi",
        ] {
            assert_eq!(store.search_sessions(query, 5).unwrap().len(), 2, "{query}");
        }
        assert!(store.search_sessions("brief", 1).unwrap()[0]
            .excerpt
            .starts_with("What does"));
        let size: i64 = store
            .connection
            .query_row(
                "SELECT sum(length(block)) FROM message_search_data",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(size < 64 * 1024, "the index holds {size} bytes");
    }

    #[test]
    fn unreadable_attachment_messages_are_searched_as_plain_text() {
        let store = Store::open_memory().unwrap();
        let id = store.create_conversation().unwrap().id;
        for text in [
            r#"{"kind":"lmcode-attachments-v1","text":"broken needle"#,
            r#"{"kind":"lmcode-attachments-v1","text":"needle"}"#,
            r#"{"kind":"lmcode-attachments-v1","text":"needle","attachments":"none"}"#,
        ] {
            store.append_message(&id, "user", text, "complete").unwrap();
        }
        assert_eq!(store.search_sessions("needle", 9).unwrap().len(), 3);
    }

    #[test]
    fn find_counts_readable_matches_in_order() {
        let store = Store::open_memory().unwrap();
        let id = store.create_conversation().unwrap().id;
        let other = store.create_conversation().unwrap().id;
        let add = |id: &str, role: &str, text: &str| {
            store.append_message(id, role, text, "complete").unwrap().id
        };
        let first = add(&id, "user", &image_message("Alpha and ALPHA", 64));
        add(&id, "tool", "alpha");
        add(&other, "user", "alpha");
        let second = add(
            &id,
            "assistant",
            "See [the page](https://alpha.example). Use **al**pha, or `alpha`.",
        );
        assert_eq!(
            store.find_in_conversation(&id, " alpha ").unwrap(),
            vec![
                Found {
                    message_id: first,
                    count: 2
                },
                Found {
                    message_id: second.clone(),
                    count: 2
                },
            ]
        );
        assert!(store
            .find_in_conversation(&id, "zebraneedle")
            .unwrap()
            .is_empty());
        assert!(store.find_in_conversation(&id, "  ").is_err());
        add(&id, "assistant", "```python\ndef __init__(self):\n```");
        assert_eq!(
            store.find_in_conversation(&id, "__init__").unwrap()[0].count,
            1
        );
    }

    #[test]
    fn excerpts_read_five_messages_of_a_long_conversation() {
        let store = Store::open_memory().unwrap();
        let id = store.create_conversation().unwrap().id;
        assert!(store.conversation_excerpts(&id).unwrap().is_empty());
        store
            .insert_message_at(&id, "user", &image_message("First", 4096), "complete", 1)
            .unwrap();
        for n in 0..40 {
            store
                .insert_message_at(&id, "assistant", &format!("reply {n}"), "complete", 2)
                .unwrap();
            store
                .insert_message_at(&id, "tool", "hidden", "complete", 2)
                .unwrap();
        }
        store
            .insert_message_at(&id, "assistant", " ", "complete", 3)
            .unwrap();
        store
            .insert_message_at(&id, "assistant", "unfinished", "streaming", 4)
            .unwrap();
        let texts: Vec<_> = store
            .conversation_excerpts(&id)
            .unwrap()
            .into_iter()
            .map(|row| row.content)
            .collect();
        assert_eq!(
            texts,
            ["First", "reply 36", "reply 37", "reply 38", "reply 39"]
        );
    }
}
