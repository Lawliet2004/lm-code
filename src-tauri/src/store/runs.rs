use super::*;

impl Store {
    pub fn save_run(&self, run: &crate::agent_run::RunRecord) -> Result<()> {
        self.connection
            .execute(
                "INSERT INTO runs(id, conversation_id, status, model_provider, model_id, checkpoint, error, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(id) DO UPDATE SET
                    status=excluded.status,
                    checkpoint=excluded.checkpoint,
                    error=excluded.error,
                    updated_at=excluded.updated_at",
                params![
                    run.id,
                    run.conversation_id,
                    run.status.as_str(),
                    run.model_provider,
                    run.model_id,
                    run.checkpoint,
                    run.error,
                    run.created_at,
                    run.updated_at
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }
    pub fn update_run_status(
        &self,
        id: &str,
        status: crate::agent_run::RunState,
        error: Option<&str>,
        checkpoint: Option<&str>,
    ) -> Result<()> {
        self.connection
            .execute(
                "UPDATE runs SET status=?1, error=?2, checkpoint=COALESCE(?3, checkpoint), updated_at=?4 WHERE id=?5",
                params![status.as_str(), error, checkpoint, now(), id],
            )
            .map_err(db_error)?;
        Ok(())
    }
    pub fn run(&self, id: &str) -> Result<Option<crate::agent_run::RunRecord>> {
        self.connection
            .query_row(
                "SELECT id, conversation_id, status, model_provider, model_id, checkpoint, error, created_at, updated_at
                 FROM runs WHERE id=?1",
                [id],
                |row| {
                    let status_str: String = row.get(2)?;
                    let status = crate::agent_run::RunState::from_str(&status_str)
                        .unwrap_or(crate::agent_run::RunState::OutcomeUnknown);
                    Ok(crate::agent_run::RunRecord {
                        id: row.get(0)?,
                        conversation_id: row.get(1)?,
                        status,
                        model_provider: row.get(3)?,
                        model_id: row.get(4)?,
                        checkpoint: row.get(5)?,
                        error: row.get(6)?,
                        created_at: row.get(7)?,
                        updated_at: row.get(8)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }
    pub fn latest_run(&self, conversation_id: &str) -> Result<Option<crate::agent_run::RunRecord>> {
        // Subagent child runs (checkpoint='subagent') never hijack the
        // user-visible active run, even while still executing.
        let mut latest = self.connection
            .query_row(
                "SELECT id, conversation_id, status, model_provider, model_id, checkpoint, error, created_at, updated_at
                 FROM runs WHERE conversation_id=?1
                 AND (checkpoint IS NULL OR checkpoint != 'subagent')
                 ORDER BY created_at DESC, rowid DESC LIMIT 1",
                [conversation_id],
                |row| {
                    let status_str: String = row.get(2)?;
                    let status = crate::agent_run::RunState::from_str(&status_str)
                        .unwrap_or(crate::agent_run::RunState::OutcomeUnknown);
                    Ok(crate::agent_run::RunRecord {
                        id: row.get(0)?,
                        conversation_id: row.get(1)?,
                        status,
                        model_provider: row.get(3)?,
                        model_id: row.get(4)?,
                        checkpoint: row.get(5)?,
                        error: row.get(6)?,
                        created_at: row.get(7)?,
                        updated_at: row.get(8)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)?;
        // Older builds represented a settled pause as preparing_next_round.
        // Only expose Resume when its durable task checkpoint still exists.
        if let Some(run) = latest.as_mut() {
            if run.status == crate::agent_run::RunState::PreparingNextRound
                && run.error.as_deref() == Some(crate::agent_run::pause_notice(false))
                && self
                    .recoverable_research_tasks(conversation_id)?
                    .iter()
                    .any(|task| task.status == crate::research_tasks::TaskStatus::Paused)
            {
                run.status = crate::agent_run::RunState::Paused;
            }
        }
        Ok(latest)
    }
    pub fn append_run_event(&self, event: &crate::agent_run::RunEvent) -> Result<()> {
        let payload = serde_json::to_string(&event.payload).map_err(|e| e.to_string())?;
        // Allocate and insert under the same SQLite write lock. Independent
        // child connections must not observe and claim the same next number.
        self.connection
            .execute(
                "INSERT INTO run_events(run_id, seq, step_id, tool_call_id, event_type, payload, created_at)
                 VALUES (?1, CASE WHEN ?2>0 THEN ?2 ELSE
                   (SELECT COALESCE(MAX(seq), -1) + 1 FROM run_events WHERE run_id=?1)
                 END, ?3, ?4, ?5, ?6, ?7)",
                params![
                    event.run_id,
                    event.seq as i64,
                    event.step_id,
                    event.tool_call_id,
                    event.event_type,
                    payload,
                    event.created_at
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }
    pub fn run_events(&self, run_id: &str) -> Result<Vec<crate::agent_run::RunEvent>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT run_id, seq, step_id, tool_call_id, event_type, payload, created_at
                 FROM run_events WHERE run_id=?1 ORDER BY seq",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([run_id], |row| {
                let payload_text: String = row.get(5)?;
                let payload: serde_json::Value =
                    serde_json::from_str(&payload_text).unwrap_or(serde_json::Value::Null);
                let seq_i64: i64 = row.get(1)?;
                Ok(crate::agent_run::RunEvent {
                    run_id: row.get(0)?,
                    seq: seq_i64 as u64,
                    step_id: row.get(2)?,
                    tool_call_id: row.get(3)?,
                    event_type: row.get(4)?,
                    payload,
                    created_at: row.get(6)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
    pub fn runs_for_conversation(
        &self,
        conversation_id: &str,
    ) -> Result<Vec<crate::agent_run::RunRecord>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, conversation_id, status, model_provider, model_id, checkpoint, error, created_at, updated_at
                 FROM runs WHERE conversation_id=?1 ORDER BY created_at",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([conversation_id], |row| {
                let status_str: String = row.get(2)?;
                let status = crate::agent_run::RunState::from_str(&status_str)
                    .unwrap_or(crate::agent_run::RunState::OutcomeUnknown);
                Ok(crate::agent_run::RunRecord {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    status,
                    model_provider: row.get(3)?,
                    model_id: row.get(4)?,
                    checkpoint: row.get(5)?,
                    error: row.get(6)?,
                    created_at: row.get(7)?,
                    updated_at: row.get(8)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
    pub fn insert_subagent_run(&self, run: &crate::subagents::SubagentRun) -> Result<()> {
        self.connection
            .execute(
                "INSERT INTO subagent_runs(id, conversation_id, parent_run_id, child_run_id, depth, status, label, prompt, error, created_at, updated_at, child_conversation_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![run.id, run.conversation_id, run.parent_run_id, run.child_run_id, run.depth, run.status, run.label, run.prompt, run.error, run.created_at, run.updated_at, run.child_conversation_id],
            )
            .map_err(db_error)?;
        Ok(())
    }
    pub fn update_subagent_run(&self, id: &str, status: &str, error: Option<&str>) -> Result<()> {
        let changed = self
            .connection
            .execute(
                "UPDATE subagent_runs SET status=?1, error=?2, updated_at=?3 WHERE id=?4",
                params![status, error, now(), id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("Subagent run no longer exists.".into());
        }
        Ok(())
    }
    /// A child has one terminal fact shared by lineage and run history.
    pub(crate) fn settle_subagent(
        &self,
        child: &str,
        status: &str,
        run_status: crate::agent_run::RunState,
        error: Option<&str>,
    ) -> Result<()> {
        // Reserve the writer before reading unmatched calls. A deferred WAL
        // read transaction cannot upgrade after another child has committed.
        let tx = rusqlite::Transaction::new_unchecked(
            &self.connection,
            rusqlite::TransactionBehavior::Immediate,
        )
        .map_err(db_error)?;
        if matches!(
            run_status,
            crate::agent_run::RunState::OutcomeUnknown | crate::agent_run::RunState::Cancelled
        ) {
            let events = self.run_events(child)?;
            let settled_ids: std::collections::HashSet<&str> = events
                .iter()
                .filter(|event| event.event_type == "tool_result")
                .filter_map(|event| event.tool_call_id.as_deref())
                .collect();
            for call in events
                .iter()
                .filter(|event| event.event_type == "tool_call" && event.tool_call_id.is_some())
            {
                if call
                    .tool_call_id
                    .as_deref()
                    .is_some_and(|id| settled_ids.contains(id))
                {
                    continue;
                }
                self.append_run_event(&crate::agent_run::RunEvent {
                    run_id: child.into(), seq: 0, step_id: call.step_id.clone(), tool_call_id: call.tool_call_id.clone(),
                    event_type: "tool_result".into(),
                    payload: serde_json::json!({"result":crate::tool_envelope::failure_notice(
                        "child-interrupted", "The worker ended before this dispatched call settled. Its outcome is unknown; do not automatically retry.",
                        false, crate::tool_envelope::SIDE_UNKNOWN, &serde_json::json!({}))}),
                    created_at: now(),
                })?;
            }
        }
        tx.execute("UPDATE subagent_runs SET status=?2,error=?3,updated_at=?4 WHERE child_run_id=?1 AND status='running'",
            params![child, status, error, now()]).map_err(db_error)?;
        tx.execute("UPDATE runs SET status=?2,error=?3,updated_at=?4 WHERE id=?1 AND status IN ('preparing','generating','awaiting_approval','executing_tools','preparing_next_round')",
            params![child, run_status.as_str(), error, now()]).map_err(db_error)?;
        tx.commit().map_err(db_error)
    }
    /// The threads of tasks a thread gave away, and of the tasks those gave away.
    pub(crate) fn delegated_threads(&self, conversation_id: &str) -> Result<Vec<String>> {
        let mut statement = self
            .connection
            .prepare(
                "WITH RECURSIVE child(id) AS (
                   SELECT child_conversation_id FROM subagent_runs
                    WHERE conversation_id=?1 AND child_conversation_id IS NOT NULL
                   UNION
                   SELECT run.child_conversation_id FROM subagent_runs run JOIN child ON run.conversation_id=child.id
                    WHERE run.child_conversation_id IS NOT NULL)
                 SELECT id FROM child WHERE id != ?1",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([conversation_id], |row| row.get(0))
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
    pub fn subagent_runs_for_conversation(
        &self,
        conversation_id: &str,
    ) -> Result<Vec<crate::subagents::SubagentRun>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, conversation_id, parent_run_id, child_run_id, depth, status, label, prompt, error, created_at, updated_at, child_conversation_id
                 FROM subagent_runs WHERE conversation_id=?1 ORDER BY created_at",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([conversation_id], |row| {
                Ok(crate::subagents::SubagentRun {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    parent_run_id: row.get(2)?,
                    child_run_id: row.get(3)?,
                    depth: row.get(4)?,
                    status: row.get(5)?,
                    label: row.get(6)?,
                    prompt: row.get(7)?,
                    error: row.get(8)?,
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                    child_conversation_id: row.get(11)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
}
