use super::*;

impl Store {
    pub fn teach_fact(&self, scope: &str, fact: &str, origin: &str) -> Result<crate::memory::Fact> {
        let record = crate::memory::Fact {
            id: uuid::Uuid::new_v4().to_string(),
            scope: crate::memory::normalize_scope(scope)?,
            fact: crate::memory::validate_fact(fact)?.to_string(),
            origin: origin.to_string(),
            created_at: now(),
            updated_at: now(),
        };
        self.connection
            .execute(
                "INSERT INTO memory_facts(id, scope, fact, origin, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![record.id, record.scope, record.fact, record.origin, record.created_at, record.updated_at],
            )
            .map_err(db_error)?;
        Ok(record)
    }
    pub fn recall_facts(&self, scope: &str, limit: usize) -> Result<Vec<crate::memory::Fact>> {
        let scope = crate::memory::normalize_scope(scope)?;
        let limit = limit.min(50) as i64;
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, scope, fact, origin, created_at, updated_at FROM memory_facts f
                 LEFT JOIN memory_fact_meta m ON m.fact_id=f.id
                 WHERE (scope=?1 OR scope='global') AND COALESCE(m.state,'active')='active'
                 ORDER BY COALESCE(m.pinned,0) DESC, updated_at DESC LIMIT ?2",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![scope, limit], |row| {
                Ok(crate::memory::Fact {
                    id: row.get(0)?,
                    scope: row.get(1)?,
                    fact: row.get(2)?,
                    origin: row.get(3)?,
                    created_at: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
    pub fn forget_fact(&self, id: &str) -> Result<bool> {
        let changed = self
            .connection
            .execute("DELETE FROM memory_facts WHERE id=?1", [id])
            .map_err(db_error)?;
        Ok(changed > 0)
    }
    /// Store one observed approval decision in the taste signal log.
    ///
    /// The log is bounded per conversation: once a conversation holds more
    /// than [`crate::taste::MAX_SIGNALS`] entries the oldest rows are
    /// dropped, so the derived profile can never grow without limit.
    pub fn insert_taste_signal(&self, signal: &crate::taste::TasteSignal) -> Result<()> {
        let arguments = serde_json::to_string(&signal.arguments).map_err(|e| e.to_string())?;
        let result = serde_json::to_string(&signal.result).map_err(|e| e.to_string())?;
        self.connection
            .execute(
                "INSERT INTO taste_signals(id, conversation_id, tool, decision, arguments, result, created_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7)",
                params![
                    signal.id,
                    signal.conversation_id,
                    signal.tool,
                    signal.decision.as_str(),
                    arguments,
                    result,
                    signal.created_at
                ],
            )
            .map_err(db_error)?;
        // Keep the newest signals; the oldest fall out of the log.
        self.connection
            .execute(
                "DELETE FROM taste_signals WHERE conversation_id=?1 AND id NOT IN (
                    SELECT id FROM taste_signals WHERE conversation_id=?1
                    ORDER BY created_at DESC, rowid DESC LIMIT ?2)",
                params![signal.conversation_id, crate::taste::MAX_SIGNALS as i64],
            )
            .map_err(db_error)?;
        Ok(())
    }
    /// The taste signals of one conversation, oldest first.
    pub fn taste_signals(&self, conversation_id: &str) -> Result<Vec<crate::taste::TasteSignal>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, conversation_id, tool, decision, arguments, result, created_at
                 FROM taste_signals WHERE conversation_id=?1 ORDER BY created_at, rowid",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([conversation_id], |row| {
                let decision: String = row.get(3)?;
                let arguments: String = row.get(4)?;
                let result: String = row.get(5)?;
                Ok(crate::taste::TasteSignal {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    tool: row.get(2)?,
                    decision: crate::taste::Decision::from_str(&decision)
                        .unwrap_or(crate::taste::Decision::Accepted),
                    arguments: serde_json::from_str(&arguments).unwrap_or(serde_json::Value::Null),
                    result: serde_json::from_str(&result).unwrap_or(serde_json::Value::Null),
                    created_at: row.get(6)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
}
