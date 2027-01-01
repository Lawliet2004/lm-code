use super::{db_error, Message, Result, Store};
use rusqlite::{params, OptionalExtension};

fn read_message(row: &rusqlite::Row<'_>) -> rusqlite::Result<Message> {
    Ok(Message {
        metrics: row
            .get::<_, Option<String>>(8)?
            .and_then(|value| serde_json::from_str(&value).ok()),
        error: row.get(7)?,
        id: row.get(0)?,
        conversation_id: row.get(1)?,
        role: row.get(2)?,
        content: row.get(3)?,
        reasoning: row.get(4)?,
        status: row.get(5)?,
        created_at: row.get(6)?,
    })
}

/// Which messages of a thread a read returns. `?2` carries the value.
pub(crate) enum Rows {
    All,
    ChangedSince,
    Named,
}

impl Rows {
    pub(crate) fn changed(since: Option<i64>) -> Self {
        if since.is_some() {
            Self::ChangedSince
        } else {
            Self::All
        }
    }

    pub(crate) fn filter(&self) -> &'static str {
        match self {
            Self::All => "?2 IS NULL",
            Self::ChangedSince => "m.id IN (SELECT message_id FROM transcript_changes WHERE conversation_id=?1 AND revision>?2)",
            Self::Named => "m.id IN (SELECT value FROM json_each(?2))",
        }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    messages: Vec<Message>,
    presentations: Vec<crate::presentation::Record>,
    has_more: bool,
    has_newer: bool,
    first_prompt: Option<String>,
}

impl Store {
    pub fn messages(&self, id: &str) -> Result<Vec<Message>> {
        self.changed_messages(id, None)
    }

    pub(crate) fn changed_messages(&self, id: &str, since: Option<i64>) -> Result<Vec<Message>> {
        self.messages_where(id, Rows::changed(since), since)
    }

    /// Only the named messages of a thread, in reading order.
    pub(crate) fn selected_messages(&self, id: &str, ids: &[String]) -> Result<Vec<Message>> {
        self.messages_where(id, Rows::Named, serde_json::json!(ids).to_string())
    }

    /// What was said last, without the work in between, and whether there is more.
    pub(crate) fn last_words(&self, id: &str, count: usize) -> Result<(Vec<Message>, bool)> {
        let sql = "SELECT id,conversation_id,role,content,'',status,created_at,error,NULL FROM messages WHERE conversation_id=?1 AND role IN ('user','assistant') ORDER BY created_at DESC,rowid DESC LIMIT ?2";
        let mut statement = self.connection.prepare_cached(sql).map_err(db_error)?;
        let rows = statement
            .query_map(params![id, count as i64 + 1], read_message)
            .map_err(db_error)?;
        let mut found = rows
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)?;
        let more = found.len() > count;
        found.truncate(count);
        found.reverse();
        Ok((found, more))
    }

    fn messages_where(
        &self,
        id: &str,
        rows: Rows,
        value: impl rusqlite::ToSql,
    ) -> Result<Vec<Message>> {
        let sql = format!("SELECT m.id,m.conversation_id,m.role,m.content,m.reasoning,m.status,m.created_at,m.error,i.metrics_json FROM messages m LEFT JOIN message_inference i ON i.message_id=m.id WHERE m.conversation_id=?1 AND {} ORDER BY m.created_at,m.rowid", rows.filter());
        let mut statement = self.connection.prepare_cached(&sql).map_err(db_error)?;
        let rows = statement
            .query_map(params![id, value], read_message)
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
    // A page always starts at a user prompt, even with tied timestamps.
    #[cfg(test)]
    pub(crate) fn transcript_page(&self, id: &str, before: Option<&str>) -> Result<Page> {
        self.transcript_window(id, before, None, None)
    }

    pub(crate) fn transcript_window(
        &self,
        id: &str,
        before: Option<&str>,
        anchor: Option<&str>,
        after: Option<&str>,
    ) -> Result<Page> {
        if [before, anchor, after].iter().flatten().count() > 1 {
            return Err("Choose one message cursor.".into());
        }
        let tx = self.connection.unchecked_transaction().map_err(db_error)?;
        let cursor = before
            .or(anchor)
            .or(after)
            .map(|key| {
                tx.query_row(
                    "SELECT created_at,rowid FROM messages WHERE id=?1 AND conversation_id=?2",
                    params![key, id],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
                )
            })
            .transpose()
            .map_err(db_error)?;
        let max = (i64::MAX, i64::MAX);
        let mut start = (i64::MIN, i64::MIN);
        let mut end = cursor.unwrap_or(max);
        if let Some((time, row)) = cursor.filter(|_| after.is_some() || anchor.is_some()) {
            let ahead = |offset: i64| {
                tx.query_row(
              "SELECT created_at,rowid FROM messages WHERE conversation_id=?1 AND role='user' AND (created_at,rowid)>(?2,?3) ORDER BY created_at,rowid LIMIT 1 OFFSET ?4",
              params![id,time,row,offset],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(db_error)
            };
            if after.is_some() {
                start = ahead(0)?.unwrap_or(max);
            }
            end = ahead(if after.is_some() { 60 } else { 29 })?.unwrap_or(max);
        }
        if after.is_none() {
            start=tx.query_row(
            "SELECT created_at,rowid FROM messages WHERE conversation_id=?1 AND role='user' AND (created_at,rowid)<(?2,?3)
             ORDER BY created_at DESC,rowid DESC LIMIT 1 OFFSET 59",
            params![id,end.0,end.1], |r| Ok((r.get(0)?,r.get(1)?))).optional().map_err(db_error)?.unwrap_or(start);
        }
        let has_newer = end != max;
        let has_more = tx.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE conversation_id=?1 AND (created_at,rowid)<(?2,?3))",
            params![id,start.0,start.1], |r| r.get(0)).map_err(db_error)?;
        let mut messages = Vec::new();
        let mut presentations = Vec::new();
        {
            let mut stmt = tx.prepare(
                "SELECT m.id,m.conversation_id,m.role,m.content,m.reasoning,m.status,m.created_at,m.error,i.metrics_json,p.record_json
                 FROM messages m LEFT JOIN message_inference i ON i.message_id=m.id
                 LEFT JOIN message_presentations p ON p.message_id=m.id
                 WHERE m.conversation_id=?1 AND (m.created_at,m.rowid)>=(?2,?3) AND (m.created_at,m.rowid)<(?4,?5)
                 ORDER BY m.created_at,m.rowid").map_err(db_error)?;
            let mut rows = stmt
                .query(params![id, start.0, start.1, end.0, end.1])
                .map_err(db_error)?;
            while let Some(row) = rows.next().map_err(db_error)? {
                messages.push(read_message(row).map_err(db_error)?);
                if let Some(raw) = row.get::<_, Option<String>>(9).map_err(db_error)? {
                    if let Ok(record) = serde_json::from_str::<crate::presentation::Record>(&raw) {
                        presentations.push(record);
                    }
                }
            }
        }
        let first_prompt = if has_more && before.is_none() {
            tx.query_row("SELECT content FROM messages WHERE conversation_id=?1 AND role='user' ORDER BY created_at,rowid LIMIT 1", [id], |r| r.get(0)).optional().map_err(db_error)?
        } else {
            None
        };
        tx.commit().map_err(db_error)?;
        Ok(Page {
            messages,
            presentations,
            has_more,
            has_newer,
            first_prompt,
        })
    }
}

#[test]
fn pages_keep_complete_turns_and_tied_timestamps() {
    let store = Store::open_memory().unwrap();
    let id = store.create_conversation().unwrap().id;
    for n in 0..121 {
        store
            .insert_message_at(&id, "user", &n.to_string(), "complete", 10)
            .unwrap();
        store
            .insert_message_at(&id, "assistant", "ok", "complete", 10)
            .unwrap();
    }
    let rows = store.messages(&id).unwrap();
    let middle = store
        .transcript_window(&id, None, Some(&rows[101].id), None)
        .unwrap();
    assert!(middle.has_newer && middle.has_more);
    assert_eq!(middle.messages[0].content, "20");
    assert_eq!(middle.messages.len(), 120);
    let next = store
        .transcript_window(&id, None, None, Some(&middle.messages.last().unwrap().id))
        .unwrap();
    assert_eq!(next.messages[0].content, "80");
    assert!(!next.has_newer);
    assert!(store
        .transcript_window(&id, None, Some("deleted"), None)
        .is_err());
    let latest = store.transcript_page(&id, None).unwrap();
    assert_eq!(latest.messages.len(), 120);
    assert_eq!(latest.first_prompt.as_deref(), Some("0"));
    assert!(latest.has_more);
    let older = store
        .transcript_page(&id, Some(&latest.messages[0].id))
        .unwrap();
    assert_eq!(older.messages[0].content, "1");
    assert!(older.has_more);
    let first = store
        .transcript_page(&id, Some(&older.messages[0].id))
        .unwrap();
    assert_eq!(first.messages.len(), 2);
    assert!(!first.has_more);
    assert!(store
        .transcript_page("different", Some(&first.messages[0].id))
        .is_err());
}

/// Run each case in a separate process using scripts/profile-transcript.sh.
#[cfg(all(test, target_os = "linux"))]
#[test]
#[ignore = "opt-in native memory benchmark"]
fn profile_transcript() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("profile.sqlite");
    let store = Store::open(&path).unwrap();
    let id = store.create_conversation().unwrap().id;
    let payload = "x".repeat(8192);
    let tx = store.connection.unchecked_transaction().unwrap();
    for n in 0..4000 {
        store
            .insert_message_at(&id, "user", "prompt", "complete", n * 2)
            .unwrap();
        store
            .insert_message_at(&id, "assistant", &payload, "complete", n * 2 + 1)
            .unwrap();
    }
    tx.commit().unwrap();
    drop(store);
    let store = Store::open(&path).unwrap();
    let rss = || {
        std::fs::read_to_string("/proc/self/status")
            .unwrap()
            .lines()
            .find(|line| line.starts_with("VmRSS:"))
            .unwrap()
            .split_whitespace()
            .nth(1)
            .unwrap()
            .parse::<u64>()
            .unwrap()
    };
    let before = rss();
    let start = std::time::Instant::now();
    let paged = std::env::var("LM_PROFILE").as_deref() == Ok("paged");
    let rows = if paged {
        store.transcript_page(&id, None).unwrap().messages
    } else {
        store.messages(&id).unwrap()
    };
    let elapsed = start.elapsed();
    assert_eq!(rows.len(), if paged { 120 } else { 8000 });
    let loaded = rss();
    std::hint::black_box(&rows);
    drop(rows);
    println!(
        "paged={paged} elapsed={elapsed:?} RSS KiB before={before} loaded={loaded} released={}",
        rss()
    );
}
