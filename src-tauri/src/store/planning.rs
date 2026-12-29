use super::*;

impl Store {
    pub fn todos(&self, conversation_id: &str) -> Result<Vec<crate::plans::Todo>> {
        let mut statement = self
            .connection
            .prepare("SELECT idx, text, status, updated_at FROM todos WHERE conversation_id=?1 ORDER BY idx")
            .map_err(db_error)?;
        let rows = statement
            .query_map([conversation_id], |row| {
                Ok(crate::plans::Todo {
                    text: row.get(1)?,
                    status: row.get(2)?,
                    updated_at: row.get(3)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
    pub fn save_todos(&self, conversation_id: &str, todos: &[crate::plans::Todo]) -> Result<()> {
        crate::plans::validate_todos(todos)?;
        // The replace is atomic: a failure part-way through the insert would
        // otherwise leave the conversation with a half-written checklist.
        let transaction = rusqlite::Transaction::new_unchecked(
            &self.connection,
            rusqlite::TransactionBehavior::Immediate,
        )
        .map_err(db_error)?;
        self.replace_todos(conversation_id, todos)?;
        self.record_plan_state(conversation_id, json!({"todos":todos}))?;
        transaction.commit().map_err(db_error)?;
        Ok(())
    }

    fn replace_todos(&self, conversation_id: &str, todos: &[crate::plans::Todo]) -> Result<()> {
        self.connection
            .execute(
                "DELETE FROM todos WHERE conversation_id=?1",
                [conversation_id],
            )
            .map_err(db_error)?;
        for (index, todo) in todos.iter().enumerate() {
            self.connection
                .execute(
                    "INSERT INTO todos(conversation_id, idx, text, status, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![conversation_id, index as i64, todo.text, todo.status, todo.updated_at],
                )
                .map_err(db_error)?;
        }
        Ok(())
    }
    /// Append one todo item without re-emitting the full list (~30 tokens).
    pub fn add_todo(&self, conversation_id: &str, text: &str) -> Result<crate::plans::Todo> {
        let mut todos = self.todos(conversation_id)?;
        if todos.len() >= 50 {
            return Err("At most 50 todo items are kept per conversation.".into());
        }
        if text.trim().is_empty() || text.len() > 500 {
            return Err("Each todo needs 1-500 characters of text.".into());
        }
        let todo = crate::plans::Todo {
            text: text.to_string(),
            status: crate::plans::PENDING.to_string(),
            updated_at: now(),
        };
        todos.push(todo.clone());
        self.save_todos(conversation_id, &todos)?;
        Ok(todo)
    }
    /// Update one todo by 0-based index without re-emitting the full list.
    pub fn update_todo(
        &self,
        conversation_id: &str,
        index: usize,
        status: Option<&str>,
        text: Option<&str>,
    ) -> Result<Vec<crate::plans::Todo>> {
        let mut todos = self.todos(conversation_id)?;
        let todo = todos.get_mut(index).ok_or("Unknown todo index.")?;
        if let Some(status) = status {
            if ![
                crate::plans::PENDING,
                crate::plans::IN_PROGRESS,
                crate::plans::COMPLETED,
            ]
            .contains(&status)
            {
                return Err(format!(
                    "Unknown todo status '{status}'. Use pending, in_progress, or completed."
                ));
            }
            todo.status = status.to_string();
        }
        if let Some(text) = text {
            if text.trim().is_empty() || text.len() > 500 {
                return Err("Each todo needs 1-500 characters of text.".into());
            }
            todo.text = text.to_string();
        }
        todo.updated_at = now();
        self.save_todos(conversation_id, &todos)?;
        Ok(todos)
    }
    pub fn goal(&self, conversation_id: &str) -> Result<Option<String>> {
        self.connection
            .query_row(
                "SELECT objective FROM goals WHERE conversation_id=?1",
                [conversation_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }
    pub fn save_goal(&self, conversation_id: &str, objective: &str) -> Result<()> {
        crate::plans::validate_objective(objective)?;
        let tx = self.connection.unchecked_transaction().map_err(db_error)?;
        self.set_goal_row(conversation_id, objective)?;
        self.record_plan_state(conversation_id, json!({"goal":objective}))?;
        tx.commit().map_err(db_error)
    }

    fn set_goal_row(&self, conversation_id: &str, objective: &str) -> Result<()> {
        self.connection.execute(
            "INSERT INTO goals(conversation_id, objective, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(conversation_id) DO UPDATE SET objective=excluded.objective, updated_at=excluded.updated_at",
            params![conversation_id, objective, now()],
        ).map_err(db_error)?;
        Ok(())
    }

    pub fn clear_goal(&self, conversation_id: &str) -> Result<()> {
        let tx = self.connection.unchecked_transaction().map_err(db_error)?;
        self.connection
            .execute(
                "DELETE FROM goals WHERE conversation_id=?1",
                [conversation_id],
            )
            .map_err(db_error)?;
        self.record_plan_state(conversation_id, json!({"goal":null}))?;
        tx.commit().map_err(db_error)
    }

    fn record_plan_state(&self, conversation_id: &str, payload: serde_json::Value) -> Result<()> {
        let event = crate::sessions::SessionEvent {
            id: uuid::Uuid::new_v4().to_string(),
            conversation_id: conversation_id.into(),
            run_id: None,
            seq: self.next_session_event_seq(conversation_id)?,
            step_id: None,
            tool_call_id: None,
            event_type: "plan_state".into(),
            payload,
            ignorable: true,
            created_at: now(),
        };
        let payload_str = serde_json::to_string(&event.payload).map_err(|e| e.to_string())?;
        self.insert_session_event(&event, event.seq, &payload_str)?;
        Ok(())
    }
    /// Store one task of a conversation's task graph.
    pub fn insert_task(&self, task: &crate::tasks::Task) -> Result<()> {
        self.connection
            .execute(
                "INSERT INTO tasks(id,conversation_id,title,detail,owner,state,note,created_at,updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                params![
                    task.id,
                    task.conversation_id,
                    task.title,
                    task.detail,
                    task.owner,
                    task.state,
                    task.note,
                    task.created_at,
                    task.updated_at
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }
    /// Update the mutable fields of one task. Dependencies live in their own
    /// table and are replaced through `set_task_dependencies`.
    pub fn save_task(&self, task: &crate::tasks::Task) -> Result<()> {
        let changed = self
            .connection
            .execute(
                "UPDATE tasks SET title=?1, detail=?2, owner=?3, state=?4, note=?5, updated_at=?6
                 WHERE id=?7 AND conversation_id=?8",
                params![
                    task.title,
                    task.detail,
                    task.owner,
                    task.state,
                    task.note,
                    task.updated_at,
                    task.id,
                    task.conversation_id
                ],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("Unknown task for this conversation.".into());
        }
        Ok(())
    }
    /// One task of one conversation.
    pub fn task(&self, conversation_id: &str, id: &str) -> Result<Option<crate::tasks::Task>> {
        self.connection
            .query_row(
                "SELECT id, conversation_id, title, detail, owner, state, note, created_at, updated_at
                 FROM tasks WHERE id=?1 AND conversation_id=?2",
                params![id, conversation_id],
                |row| {
                    Ok(crate::tasks::Task {
                        id: row.get(0)?,
                        conversation_id: row.get(1)?,
                        title: row.get(2)?,
                        detail: row.get(3)?,
                        owner: row.get(4)?,
                        state: row.get(5)?,
                        note: row.get(6)?,
                        created_at: row.get(7)?,
                        updated_at: row.get(8)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }
    /// The tasks of one conversation, oldest first.
    pub fn tasks(&self, conversation_id: &str) -> Result<Vec<crate::tasks::Task>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, conversation_id, title, detail, owner, state, note, created_at, updated_at
                 FROM tasks WHERE conversation_id=?1 ORDER BY created_at, rowid",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([conversation_id], |row| {
                Ok(crate::tasks::Task {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    title: row.get(2)?,
                    detail: row.get(3)?,
                    owner: row.get(4)?,
                    state: row.get(5)?,
                    note: row.get(6)?,
                    created_at: row.get(7)?,
                    updated_at: row.get(8)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
    /// Delete one task. Dependencies that point at it are removed with it.
    pub fn delete_task(&self, conversation_id: &str, id: &str) -> Result<bool> {
        let changed = self
            .connection
            .execute(
                "DELETE FROM tasks WHERE id=?1 AND conversation_id=?2",
                params![id, conversation_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Ok(false);
        }
        self.connection
            .execute(
                "DELETE FROM task_dependencies WHERE task_id=?1 OR depends_on=?2",
                params![id, id],
            )
            .map_err(db_error)?;
        Ok(true)
    }
    /// The ids one task depends on.
    pub fn task_dependencies(&self, task_id: &str) -> Result<Vec<String>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT depends_on FROM task_dependencies WHERE task_id=?1 ORDER BY depends_on",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([task_id], |row| row.get::<_, String>(0))
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
    /// The ids that depend on one task.
    pub fn task_dependents(&self, task_id: &str) -> Result<Vec<String>> {
        let mut statement = self
            .connection
            .prepare("SELECT task_id FROM task_dependencies WHERE depends_on=?1 ORDER BY task_id")
            .map_err(db_error)?;
        let rows = statement
            .query_map([task_id], |row| row.get::<_, String>(0))
            .map_err(db_error)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db_error)
    }
    /// Replace the dependency set of one task.
    pub fn set_task_dependencies(&self, task_id: &str, depends_on: &[String]) -> Result<()> {
        let tx = if self.connection.is_autocommit() {
            Some(
                rusqlite::Transaction::new_unchecked(
                    &self.connection,
                    rusqlite::TransactionBehavior::Immediate,
                )
                .map_err(db_error)?,
            )
        } else {
            None
        };
        self.connection
            .execute("DELETE FROM task_dependencies WHERE task_id=?1", [task_id])
            .map_err(db_error)?;
        if !depends_on.is_empty() {
            let mut insert = self
                .connection
                .prepare_cached(
                    "INSERT OR IGNORE INTO task_dependencies(task_id, depends_on) VALUES (?1,?2)",
                )
                .map_err(db_error)?;
            for dependency in depends_on {
                insert
                    .execute(params![task_id, dependency])
                    .map_err(db_error)?;
            }
        }
        if let Some(tx) = tx {
            tx.commit().map_err(db_error)?;
        }
        Ok(())
    }
}
