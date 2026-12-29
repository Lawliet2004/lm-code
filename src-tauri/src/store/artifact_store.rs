use super::*;

impl Store {
    pub fn save_artifact(&self, artifact: &crate::artifacts::ArtifactRecord) -> Result<()> {
        self.save_artifact_inner(artifact, true)
    }

    pub(crate) fn save_artifact_deferred(
        &self,
        artifact: &crate::artifacts::ArtifactRecord,
    ) -> Result<()> {
        self.save_artifact_inner(artifact, false)
    }

    fn save_artifact_inner(
        &self,
        artifact: &crate::artifacts::ArtifactRecord,
        evict: bool,
    ) -> Result<()> {
        // Fork and compaction can already own a transaction.
        let tx = self
            .connection
            .is_autocommit()
            .then(|| {
                rusqlite::Transaction::new_unchecked(
                    &self.connection,
                    rusqlite::TransactionBehavior::Immediate,
                )
            })
            .transpose()
            .map_err(db_error)?;
        let budget = if evict {
            self.artifact_limit_mib()? * 1024 * 1024
        } else {
            0
        };
        if artifact.tool_name == "compact_conversation" {
            let mut stmt = self
                .connection
                .prepare_cached(
                    "SELECT COALESCE(SUM(size_bytes),0) FROM artifacts
                 WHERE conversation_id=?1 AND tool_name='compact_conversation' AND id<>?2",
                )
                .map_err(db_error)?;
            let archived: i64 = stmt
                .query_row(params![artifact.conversation_id, artifact.id], |row| {
                    row.get(0)
                })
                .map_err(db_error)?;
            if archived.saturating_add(artifact.size_bytes as i64) > Self::ARTIFACT_BUDGET_BYTES {
                return Err(
                    "This conversation reached its durable compaction archive limit.".into(),
                );
            }
        }
        let mut insert_stmt = self
            .connection
            .prepare_cached(
                "INSERT INTO artifacts(id, conversation_id, run_id, tool_name, mime_type, size_bytes, sha256, content, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(id) DO NOTHING",
            )
            .map_err(db_error)?;
        let inserted = insert_stmt
            .execute(params![
                artifact.id,
                artifact.conversation_id,
                artifact.run_id,
                artifact.tool_name,
                artifact.mime_type,
                artifact.size_bytes as i64,
                artifact.sha256,
                artifact.content,
                artifact.created_at
            ])
            .map_err(db_error)?;
        // Artifacts hold the **full** tool output, so an unbounded table grows
        // the database for the lifetime of the conversation. Evict the oldest
        // rows of this conversation once its share passes the budget.
        if evict && inserted != 0 {
            self.evict_artifacts_over_budget(&artifact.conversation_id, &artifact.id, budget)?;
        }
        if let Some(tx) = tx {
            tx.commit().map_err(db_error)?;
        }
        Ok(())
    }
    /// Durable archives retain their own fixed safety ceiling.
    const ARTIFACT_BUDGET_BYTES: i64 = 256 * 1024 * 1024;

    /// Drop the oldest artifacts of a conversation until it fits its budget.
    ///
    /// The newest artifact is never evicted: it is the one the model was just
    /// told to read back.
    pub(crate) fn evict_artifacts_over_budget(
        &self,
        conversation_id: &str,
        incoming: &str,
        budget: i64,
    ) -> Result<()> {
        let total: i64 = self
            .connection
            .query_row(
                "SELECT COALESCE(SUM(size_bytes),0) FROM artifacts WHERE conversation_id=?1",
                [conversation_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if total <= budget {
            return Ok(());
        }
        // Evict the oldest artifacts until the conversation fits its budget.
        // The newest artifact is never evicted: it is the one the model was
        // just told to read back.
        let newest: Option<String> = self
            .connection
            .query_row(
                "SELECT id FROM artifacts WHERE conversation_id=?1
                 ORDER BY created_at DESC, rowid DESC LIMIT 1",
                [conversation_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        // Single ordered scan picks all doomed artifacts in memory instead of
        // re-summing and sorting the table once per deleted row.
        let mut remaining = total;
        let mut doomed = Vec::new();
        {
            let mut stmt = self
                .connection
                .prepare_cached(
                    "SELECT id, size_bytes FROM artifacts
                     WHERE conversation_id=?1 AND id IS NOT ?2 AND id<>?3 AND tool_name<>'compact_conversation'
                     ORDER BY created_at ASC, rowid ASC",
                )
                .map_err(db_error)?;
            let rows = stmt
                .query_map(params![conversation_id, newest, incoming], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })
                .map_err(db_error)?;
            for row in rows {
                let (id, size_bytes) = row.map_err(db_error)?;
                doomed.push(id);
                remaining = remaining.saturating_sub(size_bytes.max(0));
                if remaining <= budget {
                    break;
                }
            }
        }
        if !doomed.is_empty() {
            let mut del = self
                .connection
                .prepare_cached("DELETE FROM artifacts WHERE id=?1")
                .map_err(db_error)?;
            for id in doomed {
                del.execute([id]).map_err(db_error)?;
            }
        }
        Ok(())
    }
    pub fn artifact(&self, id: &str) -> Result<Option<crate::artifacts::ArtifactRecord>> {
        self.connection
            .query_row(
                "SELECT id, conversation_id, run_id, tool_name, mime_type, size_bytes, sha256, content, created_at
                 FROM artifacts WHERE id=?1",
                [id],
                |row| {
                    let size_bytes: i64 = row.get(5)?;
                    Ok(crate::artifacts::ArtifactRecord {
                        id: row.get(0)?,
                        conversation_id: row.get(1)?,
                        run_id: row.get(2)?,
                        tool_name: row.get(3)?,
                        mime_type: row.get(4)?,
                        size_bytes: size_bytes as usize,
                        sha256: row.get(6)?,
                        content: row.get(7)?,
                        created_at: row.get(8)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    pub(crate) fn artifact_limit_mib(&self) -> Result<i64> {
        let mib = self
            .setting::<Option<i64>>("artifact_limit_mib_v1")?
            .unwrap_or(256);
        Self::validate_limit(mib)
    }

    fn validate_limit(mib: i64) -> Result<i64> {
        if !matches!(mib, 64 | 128 | 256 | 512 | 1024) {
            return Err("Choose a supported artifact limit.".into());
        }
        Ok(mib)
    }

    pub(crate) fn save_artifact_limit(&self, mib: i64) -> Result<()> {
        self.save_setting("artifact_limit_mib_v1", &Self::validate_limit(mib)?)
    }
}

#[test]
fn limits_apply_on_next_write_and_protect_archives_and_other_chats() {
    let store = Store::open_memory().unwrap();
    let chat = store.create_conversation().unwrap().id;
    let other = store.create_conversation().unwrap().id;
    assert_eq!(store.artifact_limit_mib().unwrap(), 256);
    assert!(store.save_artifact_limit(0).is_err());
    let save = |id: &str, owner: &str, tool: &str, created_at| {
        store.save_artifact(&crate::artifacts::ArtifactRecord {
            id: id.into(),
            conversation_id: owner.into(),
            run_id: None,
            tool_name: tool.into(),
            mime_type: "text/plain".into(),
            size_bytes: 32 * 1024 * 1024,
            sha256: String::new(),
            content: "fixture".into(),
            created_at,
        })
    };
    save("other", &other, "read", 1).unwrap();
    save("archive", &chat, "compact_conversation", 1).unwrap();
    save("old", &chat, "read", 2).unwrap();
    save("latest", &chat, "read", 3).unwrap();
    store
        .save_setting("artifact_limit_mib_v1", &i64::MAX)
        .unwrap();
    assert!(save("invalid", &chat, "read", 4).is_err());
    store.save_artifact_limit(64).unwrap();
    save("latest", &chat, "read", 3).unwrap();
    assert!(store.artifact("old").unwrap().is_some());
    store.connection.execute_batch("CREATE TRIGGER fail BEFORE DELETE ON artifacts BEGIN SELECT RAISE(ABORT,'blocked'); END").unwrap();
    assert!(save("incoming", &chat, "read", 4).is_err());
    assert!(store.artifact("incoming").unwrap().is_none());
    store.connection.execute_batch("DROP TRIGGER fail").unwrap();
    save("incoming", &chat, "read", 4).unwrap();
    for id in ["old", "latest"] {
        assert!(store.artifact(id).unwrap().is_none());
    }
    for id in ["incoming", "archive", "other"] {
        assert!(store.artifact(id).unwrap().is_some());
    }
}
