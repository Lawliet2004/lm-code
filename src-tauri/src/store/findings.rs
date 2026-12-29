use super::*;

impl Store {
    /// Store one code-review finding for later turns.
    pub fn insert_finding(&self, finding: &crate::findings::Finding) -> Result<()> {
        self.connection
            .execute(
                "INSERT INTO findings(id,conversation_id,file,line,summary,failure_scenario,category,state,note,created_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                params![
                    finding.id,
                    finding.conversation_id,
                    finding.file,
                    finding.line,
                    finding.summary,
                    finding.failure_scenario,
                    finding.category,
                    finding.state,
                    finding.note,
                    finding.created_at
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }
    /// The findings of one conversation, oldest first. A `None` state lists
    /// every finding; otherwise only the findings in that state.
    pub fn list_findings(
        &self,
        conversation_id: &str,
        state: Option<&str>,
    ) -> Result<Vec<crate::findings::Finding>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, conversation_id, file, line, summary, failure_scenario, category, state, note, created_at
                 FROM findings WHERE conversation_id=?1 AND (?2 IS NULL OR state=?2) ORDER BY created_at, rowid",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![conversation_id, state], |row| {
                Ok(crate::findings::Finding {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    file: row.get(2)?,
                    line: row.get(3)?,
                    summary: row.get(4)?,
                    failure_scenario: row.get(5)?,
                    category: row.get(6)?,
                    state: row.get(7)?,
                    note: row.get(8)?,
                    created_at: row.get(9)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
    /// One finding of one conversation.
    pub fn finding(
        &self,
        conversation_id: &str,
        id: &str,
    ) -> Result<Option<crate::findings::Finding>> {
        self.connection
            .query_row(
                "SELECT id, conversation_id, file, line, summary, failure_scenario, category, state, note, created_at
                 FROM findings WHERE id=?1 AND conversation_id=?2",
                params![id, conversation_id],
                |row| {
                    Ok(crate::findings::Finding {
                        id: row.get(0)?,
                        conversation_id: row.get(1)?,
                        file: row.get(2)?,
                        line: row.get(3)?,
                        summary: row.get(4)?,
                        failure_scenario: row.get(5)?,
                        category: row.get(6)?,
                        state: row.get(7)?,
                        note: row.get(8)?,
                        created_at: row.get(9)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }
    /// Mark one finding resolved and record what was done about it.
    pub fn resolve_finding(
        &self,
        conversation_id: &str,
        id: &str,
        note: Option<&str>,
    ) -> Result<crate::findings::Finding> {
        // The row has to belong to this conversation: a finding of another
        // conversation is not addressable from here.
        let mut stmt = self
            .connection
            .prepare_cached(
                "UPDATE findings SET state='resolved', note=?2 WHERE id=?1 AND conversation_id=?3
                 RETURNING id, conversation_id, file, line, summary, failure_scenario, category, state, note, created_at",
            )
            .map_err(db_error)?;
        stmt.query_row(params![id, note, conversation_id], |row| {
            Ok(crate::findings::Finding {
                id: row.get(0)?,
                conversation_id: row.get(1)?,
                file: row.get(2)?,
                line: row.get(3)?,
                summary: row.get(4)?,
                failure_scenario: row.get(5)?,
                category: row.get(6)?,
                state: row.get(7)?,
                note: row.get(8)?,
                created_at: row.get(9)?,
            })
        })
        .optional()
        .map_err(db_error)?
        .ok_or_else(|| "Unknown finding for this conversation.".into())
    }
}
