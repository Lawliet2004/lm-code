//! Durable choices about saved facts, and reviewed conversation summaries.
//! `memory_facts` stays authoritative. A fact without a row here is active,
//! unpinned and at its first version, which is what every older fact is.
use super::*;
use serde_json::{json, Value};

pub(super) fn initialize(connection: &Connection) -> Result<()> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS memory_fact_meta(
                fact_id TEXT PRIMARY KEY REFERENCES memory_facts(id) ON DELETE CASCADE,
                pinned INTEGER NOT NULL DEFAULT 0,
                state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','retired','superseded')),
                version INTEGER NOT NULL DEFAULT 1,
                source TEXT,
                superseded_by TEXT REFERENCES memory_facts(id) ON DELETE SET NULL);
            CREATE TABLE IF NOT EXISTS memory_summaries(
                id TEXT PRIMARY KEY, scope TEXT NOT NULL,
                conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                title TEXT NOT NULL, body TEXT NOT NULL,
                messages TEXT NOT NULL, symbols TEXT NOT NULL,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS memory_summaries_scope ON memory_summaries(scope, updated_at);",
        )
        .map_err(db_error)
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FactRecord {
    #[serde(flatten)]
    pub fact: crate::memory::Fact,
    pub pinned: bool,
    pub state: String,
    pub version: i64,
    pub source: Option<String>,
    pub superseded_by: Option<String>,
}
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub scope: String,
    pub conversation_id: String,
    pub conversation_title: String,
    pub title: String,
    pub body: String,
    pub messages: Vec<String>,
    pub symbols: Vec<String>,
    /// A message this was written from has been removed since.
    pub stale: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

const FACTS: &str = "SELECT f.id,f.scope,f.fact,f.origin,f.created_at,f.updated_at,
    COALESCE(m.pinned,0),COALESCE(m.state,'active'),COALESCE(m.version,1),m.source,m.superseded_by
    FROM memory_facts f LEFT JOIN memory_fact_meta m ON m.fact_id=f.id";
fn fact_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<FactRecord> {
    Ok(FactRecord {
        fact: crate::memory::Fact {
            id: row.get(0)?,
            scope: row.get(1)?,
            fact: row.get(2)?,
            origin: row.get(3)?,
            created_at: row.get(4)?,
            updated_at: row.get(5)?,
        },
        pinned: row.get(6)?,
        state: row.get(7)?,
        version: row.get(8)?,
        source: row.get(9)?,
        superseded_by: row.get(10)?,
    })
}

impl Store {
    pub fn fact(&self, id: &str) -> Result<FactRecord> {
        self.connection
            .query_row(&format!("{FACTS} WHERE f.id=?1"), [id], fact_row)
            .optional()
            .map_err(db_error)?
            .ok_or_else(|| "This fact no longer exists.".into())
    }
    /// One page of the facts a project can use: its own and the global ones.
    /// Taste notes live under their own scopes and never appear here.
    pub fn fact_page(
        &self,
        scope: &str,
        query: &str,
        inactive: bool,
        offset: usize,
        limit: usize,
    ) -> Result<(Vec<FactRecord>, usize)> {
        let scope = crate::memory::normalize_scope(scope)?;
        let query = query.trim();
        let filter = "(f.scope=?1 OR f.scope='global')
            AND (?2 OR COALESCE(m.state,'active')='active')
            AND (?3='' OR instr(lower(f.fact),lower(?3))>0)";
        let total: i64 = self
            .connection
            .query_row(
                &format!("SELECT count(*) FROM memory_facts f LEFT JOIN memory_fact_meta m ON m.fact_id=f.id WHERE {filter}"),
                params![scope, inactive, query],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        let mut statement = self
            .connection
            .prepare(&format!(
                "{FACTS} WHERE {filter}
                 ORDER BY COALESCE(m.pinned,0) DESC,f.updated_at DESC,f.id LIMIT ?4 OFFSET ?5"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                params![
                    scope,
                    inactive,
                    query,
                    limit.min(2000) as i64,
                    offset as i64
                ],
                fact_row,
            )
            .map_err(db_error)?;
        Ok((
            rows.collect::<std::result::Result<Vec<_>, _>>()
                .map_err(db_error)?,
            total as usize,
        ))
    }
    fn fact_meta(&self, id: &str, set: &str, value: impl rusqlite::ToSql) -> Result<()> {
        self.connection
            .execute(
                "INSERT INTO memory_fact_meta(fact_id) VALUES(?1) ON CONFLICT(fact_id) DO NOTHING",
                [id],
            )
            .map_err(db_error)?;
        self.connection
            .execute(
                &format!("UPDATE memory_fact_meta SET {set} WHERE fact_id=?1"),
                params![id, value],
            )
            .map_err(db_error)?;
        Ok(())
    }
    pub fn pin_fact(&self, id: &str, pinned: bool) -> Result<()> {
        if pinned && self.fact(id)?.state != "active" {
            return Err("Restore this fact before pinning it.".into());
        }
        self.fact_meta(id, "pinned=?2", pinned)
    }
    pub fn source_fact(&self, id: &str, source: &str) -> Result<()> {
        self.fact_meta(id, "source=?2", source)
    }
    pub fn retire_fact(&self, id: &str, retired: bool) -> Result<()> {
        let fact = self.fact(id)?;
        if fact.state == "superseded" {
            return Err("A newer version replaced this fact.".into());
        }
        let tx = self.connection.unchecked_transaction().map_err(db_error)?;
        self.fact_meta(id, "state=?2", if retired { "retired" } else { "active" })?;
        if retired {
            self.fact_meta(id, "pinned=?2", false)?;
        }
        tx.commit().map_err(db_error)
    }
    /// Correct a fact in place.
    pub fn edit_fact(&self, id: &str, text: &str) -> Result<()> {
        let text = crate::memory::validate_fact(text)?;
        let fact = self.fact(id)?;
        if fact.state != "active" {
            return Err("Restore this fact before editing it.".into());
        }
        let tx = self.connection.unchecked_transaction().map_err(db_error)?;
        self.connection
            .execute(
                "UPDATE memory_facts SET fact=?2,updated_at=?3 WHERE id=?1",
                params![id, text, now()],
            )
            .map_err(db_error)?;
        self.fact_meta(id, "version=?2", fact.version + 1)?;
        tx.commit().map_err(db_error)
    }
    /// Record a decision that replaces an earlier one. The old text stays
    /// readable in settings and leaves every recall path.
    pub fn supersede_fact(&self, id: &str, text: &str, origin: &str) -> Result<FactRecord> {
        let old = self.fact(id)?;
        if old.state == "superseded" {
            return Err("A newer version already replaced this fact.".into());
        }
        let tx = self.connection.unchecked_transaction().map_err(db_error)?;
        let next = self.teach_fact(&old.fact.scope, text, origin)?;
        self.fact_meta(&next.id, "version=?2", old.version + 1)?;
        self.fact_meta(&next.id, "pinned=?2", old.pinned)?;
        self.fact_meta(id, "pinned=?2", false)?;
        self.fact_meta(id, "state=?2", "superseded")?;
        self.fact_meta(id, "superseded_by=?2", &next.id)?;
        tx.commit().map_err(db_error)?;
        self.fact(&next.id)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn save_summary(
        &self,
        scope: &str,
        conversation_id: &str,
        title: &str,
        body: &str,
        messages: &[String],
        symbols: &[String],
    ) -> Result<String> {
        let (title, body) = (title.trim(), body.trim());
        if title.is_empty() || title.len() > 200 {
            return Err("Enter a title of up to 200 bytes.".into());
        }
        if body.is_empty() || body.len() > 8000 {
            return Err("Enter a summary of up to 8,000 bytes.".into());
        }
        if messages.is_empty()
            || messages.len() > 64
            || symbols.len() > 32
            || symbols.iter().any(|s| s.trim().is_empty() || s.len() > 160)
        {
            return Err("Choose the messages this summary comes from and up to 32 symbols.".into());
        }
        for id in messages {
            let known: bool = self
                .connection
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM messages WHERE id=?1 AND conversation_id=?2)",
                    params![id, conversation_id],
                    |row| row.get(0),
                )
                .map_err(db_error)?;
            if !known {
                return Err("A source message is not in this conversation.".into());
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        self.connection
            .execute(
                "INSERT INTO memory_summaries VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8)",
                params![
                    id,
                    crate::memory::normalize_scope(scope)?,
                    conversation_id,
                    title,
                    body,
                    json!(messages).to_string(),
                    json!(symbols).to_string(),
                    now()
                ],
            )
            .map_err(db_error)?;
        Ok(id)
    }
    /// Summaries of exactly this project. There is no global summary.
    pub fn summaries(&self, scope: &str, query: &str, limit: usize) -> Result<Vec<Summary>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT s.id,s.scope,s.conversation_id,c.title,s.title,s.body,s.messages,s.symbols,
                    s.created_at,s.updated_at,
                    EXISTS(SELECT 1 FROM json_each(s.messages) j WHERE j.value NOT IN
                        (SELECT id FROM messages WHERE conversation_id=s.conversation_id))
                 FROM memory_summaries s JOIN conversations c ON c.id=s.conversation_id
                 WHERE s.scope=?1 AND (?2='' OR instr(lower(s.title||' '||s.body||' '||s.symbols),lower(?2))>0)
                 ORDER BY s.updated_at DESC,s.id LIMIT ?3",
            )
            .map_err(db_error)?;
        let list =
            |text: String| -> Vec<String> { serde_json::from_str(&text).unwrap_or_default() };
        let rows = statement
            .query_map(
                params![scope, query.trim(), limit.min(1000) as i64],
                |row| {
                    Ok(Summary {
                        id: row.get(0)?,
                        scope: row.get(1)?,
                        conversation_id: row.get(2)?,
                        conversation_title: row.get(3)?,
                        title: row.get(4)?,
                        body: row.get(5)?,
                        messages: list(row.get(6)?),
                        symbols: list(row.get(7)?),
                        created_at: row.get(8)?,
                        updated_at: row.get(9)?,
                        stale: row.get(10)?,
                    })
                },
            )
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
    pub fn summary(&self, scope: &str, id: &str) -> Result<Summary> {
        self.summaries(scope, "", 1000)?
            .into_iter()
            .find(|s| s.id == id)
            .ok_or_else(|| "This summary no longer exists.".into())
    }
    pub fn forget_summary(&self, scope: &str, id: &str) -> Result<bool> {
        Ok(self
            .connection
            .execute(
                "DELETE FROM memory_summaries WHERE id=?1 AND scope=?2",
                params![id, scope],
            )
            .map_err(db_error)?
            > 0)
    }
    /// Every text a derived memory vector may exist for.
    pub fn memory_texts(&self) -> Result<Vec<String>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT f.fact FROM memory_facts f LEFT JOIN memory_fact_meta m ON m.fact_id=f.id
                 WHERE COALESCE(m.state,'active')='active'
                 UNION SELECT title||char(10)||body FROM memory_summaries",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([], |row| row.get(0))
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
}

fn purge(state: &crate::AppState) {
    // Vectors are derived and rebuildable. A failed purge is retried by the
    // next recall and never keeps a forgotten record reachable.
    if let Ok(store) = state.database() {
        let _ = crate::retrieval::recall::purge(&store);
    }
}
fn project(state: &crate::AppState, root: &str) -> Result<String> {
    crate::workspace_ui::bound_root(state, root)
}

#[tauri::command(async)]
pub fn memory_facts_page(
    state: tauri::State<'_, crate::AppState>,
    scope: String,
    query: String,
    inactive: bool,
    offset: usize,
) -> Result<Value> {
    let (facts, total) = state
        .database()?
        .fact_page(&scope, &query, inactive, offset, 20)?;
    Ok(json!({"facts": facts, "total": total}))
}
#[tauri::command(async)]
pub fn memory_update_fact(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    action: String,
    text: Option<String>,
) -> Result<FactRecord> {
    let result = {
        let store = state.database()?;
        let text = text.unwrap_or_default();
        match action.as_str() {
            "pin" | "unpin" => store.pin_fact(&id, action == "pin")?,
            "retire" | "restore" => store.retire_fact(&id, action == "retire")?,
            "edit" => store.edit_fact(&id, &text)?,
            "supersede" => return store.supersede_fact(&id, &text, "ui"),
            _ => return Err("Unknown memory action.".into()),
        }
        store.fact(&id)
    };
    purge(&state);
    result
}
#[tauri::command(async)]
pub fn memory_save_summary(
    state: tauri::State<'_, crate::AppState>,
    conversation_id: String,
    title: String,
    body: String,
    messages: Vec<String>,
    symbols: Vec<String>,
) -> Result<String> {
    let store = state.database()?;
    // The conversation decides the project. A summary never becomes global
    // because a project is missing.
    let root = crate::workspace_ui::task_workspace(&store, &conversation_id)?
        .unwrap_or(store.workspace_path()?);
    if root.is_empty() {
        return Err("Open this conversation in a project before saving to its memory.".into());
    }
    store.save_summary(&root, &conversation_id, &title, &body, &messages, &symbols)
}
#[tauri::command(async)]
pub fn memory_summaries(
    state: tauri::State<'_, crate::AppState>,
    root: String,
    query: String,
) -> Result<Vec<Summary>> {
    let root = project(&state, &root)?;
    state.database()?.summaries(&root, &query, 100)
}
#[tauri::command(async)]
pub fn memory_update_summary(
    state: tauri::State<'_, crate::AppState>,
    root: String,
    id: String,
    action: String,
) -> Result<()> {
    let root = project(&state, &root)?;
    {
        let store = state.database()?;
        match action.as_str() {
            "forget" => {
                store.forget_summary(&root, &id)?;
            }
            // An independent copy that outlives the conversation.
            "detach" => {
                let summary = store.summary(&root, &id)?;
                let text = format!("{}: {}", summary.title, summary.body);
                if text.len() > 2000 {
                    return Err(
                        "Shorten this summary to 2,000 bytes before keeping it as a fact.".into(),
                    );
                }
                let fact = store.teach_fact(&root, &text, "summary")?;
                store.source_fact(
                    &fact.id,
                    &format!("Conversation: {}", summary.conversation_title),
                )?;
            }
            _ => return Err("Unknown memory action.".into()),
        }
    }
    purge(&state);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn active(store: &Store, scope: &str) -> Vec<String> {
        store
            .recall_facts(scope, 50)
            .unwrap()
            .into_iter()
            .map(|f| f.fact)
            .collect()
    }
    #[test]
    fn retired_and_replaced_facts_leave_recall_and_never_return() {
        let store = Store::open_memory().unwrap();
        let a = store.teach_fact("/a", "Use yarn", "ui").unwrap();
        store.teach_fact("/b", "Other project", "ui").unwrap();
        store.teach_fact("global", "Write tests", "ui").unwrap();
        // A fact saved before this table existed is active and unpinned.
        let old = store.fact(&a.id).unwrap();
        assert_eq!(
            (old.pinned, old.state.as_str(), old.version),
            (false, "active", 1)
        );
        store.pin_fact(&a.id, true).unwrap();
        assert_eq!(active(&store, "/a")[0], "Use yarn");
        let b = store.supersede_fact(&a.id, "Use pnpm", "ui").unwrap();
        assert_eq!((b.pinned, b.version), (true, 2));
        assert_eq!(active(&store, "/a"), ["Use pnpm", "Write tests"]);
        assert_eq!(
            store.fact(&a.id).unwrap().superseded_by.as_deref(),
            Some(b.fact.id.as_str())
        );
        assert!(store.retire_fact(&a.id, false).is_err());
        assert!(store.edit_fact(&a.id, "x").is_err());
        // Forgetting the newer decision must not bring back the older one.
        store.forget_fact(&b.fact.id).unwrap();
        assert_eq!(active(&store, "/a"), ["Write tests"]);
        assert_eq!(store.fact(&a.id).unwrap().state, "superseded");
        let c = store.teach_fact("/a", "Temporary", "ui").unwrap();
        store.retire_fact(&c.id, true).unwrap();
        assert_eq!(active(&store, "/a"), ["Write tests"]);
        assert!(!store
            .memory_texts()
            .unwrap()
            .contains(&"Temporary".to_string()));
        store.retire_fact(&c.id, false).unwrap();
        store.edit_fact(&c.id, "Permanent").unwrap();
        assert!(active(&store, "/a").contains(&"Permanent".to_string()));
        assert_eq!(store.fact(&c.id).unwrap().version, 2);
    }
    #[test]
    fn facts_page_beyond_the_recall_cap_and_stay_in_scope() {
        let store = Store::open_memory().unwrap();
        for n in 0..75 {
            store.teach_fact("/a", &format!("Fact {n}"), "ui").unwrap();
        }
        store.teach_fact("/b", "Secret of B", "ui").unwrap();
        let (page, total) = store.fact_page("/a", "", false, 60, 20).unwrap();
        assert_eq!((page.len(), total), (15, 75));
        assert_eq!(store.fact_page("/a", "secret", true, 0, 20).unwrap().1, 0);
        assert_eq!(store.fact_page("/a", "fact 74", false, 0, 20).unwrap().1, 1);
    }
    #[test]
    fn summaries_belong_to_one_project_and_go_with_their_conversation() {
        let store = Store::open_memory().unwrap();
        let chat = store.create_conversation().unwrap();
        let reply = store
            .append_message(&chat.id, "assistant", "Done", "complete")
            .unwrap();
        let save = |messages: &[String]| {
            store.save_summary("/a", &chat.id, "Storage", "We chose SQLite", messages, &[])
        };
        assert!(save(&["missing".into()]).is_err());
        let id = save(std::slice::from_ref(&reply.id)).unwrap();
        assert!(store.summaries("/b", "", 10).unwrap().is_empty());
        assert!(store.forget_summary("/b", &id).is_ok_and(|gone| !gone));
        assert!(!store.summary("/a", &id).unwrap().stale);
        store
            .connection
            .execute("DELETE FROM messages WHERE id=?1", [&reply.id])
            .unwrap();
        assert!(store.summary("/a", &id).unwrap().stale);
        store.delete_conversation(&chat.id).unwrap();
        assert!(store.summaries("/a", "", 10).unwrap().is_empty());
        assert!(store.memory_texts().unwrap().is_empty());
    }
}
