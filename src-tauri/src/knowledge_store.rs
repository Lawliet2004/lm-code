//! Additive SQLite persistence for inline visual
//! artifacts with revision history, learning progress, and custom templates.
//! All data stays local; deletion of a conversation cascades cleanly.

use crate::knowledge::{
    CustomTemplate, CustomTemplateInput, DomainProfile, KnowledgeArtifact, KnowledgeArtifactInput,
    LearningProgress, LearningProgressInput,
};
use crate::store::Store;
use rusqlite::{params, OptionalExtension};
use serde_json::Value;

const MAX_ARTIFACT_BYTES: usize = 512 * 1024;
const MAX_STATE_BYTES: usize = 64 * 1024;
const MAX_TEMPLATE_BYTES: usize = 256 * 1024;

pub fn initialize(connection: &rusqlite::Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS knowledge_artifacts (
                id TEXT PRIMARY KEY,
                conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
                message_id TEXT,
                group_key TEXT NOT NULL,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                version INTEGER NOT NULL DEFAULT 1,
                spec_json TEXT NOT NULL,
                source_text TEXT NOT NULL DEFAULT '',
                metadata_json TEXT NOT NULL DEFAULT '{}',
                saved INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS knowledge_artifacts_conv ON knowledge_artifacts(conversation_id, group_key, version);
            CREATE INDEX IF NOT EXISTS knowledge_artifacts_saved ON knowledge_artifacts(saved, updated_at DESC);
            CREATE TABLE IF NOT EXISTS knowledge_learning_progress (
                id TEXT PRIMARY KEY,
                conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
                message_id TEXT,
                artifact_key TEXT NOT NULL,
                kind TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                state_json TEXT NOT NULL,
                score REAL,
                total INTEGER,
                mastered INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS knowledge_learning_conv ON knowledge_learning_progress(conversation_id, artifact_key);
            CREATE TABLE IF NOT EXISTS knowledge_templates (
                id TEXT PRIMARY KEY,
                category TEXT NOT NULL,
                domain_profile TEXT NOT NULL DEFAULT 'general',
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                content_json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );",
        )
        .map_err(|e| format!("Knowledge storage init failed: {e}"))?;
    let needs_migration: bool = connection
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM knowledge_learning_progress
                WHERE id != json_array(conversation_id, message_id, kind, trim(artifact_key))
             )",
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("Knowledge progress migration check failed: {e}"))?;
    if needs_migration {
        connection
            .execute_batch(
                "DELETE FROM knowledge_learning_progress
                 WHERE EXISTS (
                   SELECT 1 FROM knowledge_learning_progress other
                   WHERE json_array(other.conversation_id, other.message_id, other.kind, trim(other.artifact_key))
                         = json_array(knowledge_learning_progress.conversation_id, knowledge_learning_progress.message_id, knowledge_learning_progress.kind, trim(knowledge_learning_progress.artifact_key))
                     AND (
                       other.updated_at > knowledge_learning_progress.updated_at
                       OR (
                         other.updated_at = knowledge_learning_progress.updated_at
                         AND (
                           (other.id = json_array(other.conversation_id, other.message_id, other.kind, trim(other.artifact_key))
                            AND knowledge_learning_progress.id != json_array(knowledge_learning_progress.conversation_id, knowledge_learning_progress.message_id, knowledge_learning_progress.kind, trim(knowledge_learning_progress.artifact_key)))
                           OR (
                             (other.id = json_array(other.conversation_id, other.message_id, other.kind, trim(other.artifact_key)))
                             = (knowledge_learning_progress.id = json_array(knowledge_learning_progress.conversation_id, knowledge_learning_progress.message_id, knowledge_learning_progress.kind, trim(knowledge_learning_progress.artifact_key)))
                             AND other.rowid > knowledge_learning_progress.rowid
                           )
                         )
                       )
                     )
                 );
                 UPDATE knowledge_learning_progress
                 SET id = json_array(conversation_id, message_id, kind, trim(artifact_key)),
                     artifact_key = trim(artifact_key)
                 WHERE id != json_array(conversation_id, message_id, kind, trim(artifact_key));",
            )
            .map_err(|e| format!("Knowledge progress migration failed: {e}"))?;
    }
    Ok(())
}

fn bounded_json(value: &Value, depth: usize, count: &mut usize) -> bool {
    *count += 1;
    if depth > 16 || *count > 4096 {
        return false;
    }
    match value {
        Value::Object(map) => map.iter().all(|(k, v)| {
            !matches!(k.as_str(), "__proto__" | "constructor" | "prototype")
                && bounded_json(v, depth + 1, count)
        }),
        Value::Array(items) => {
            items.len() <= 512 && items.iter().all(|v| bounded_json(v, depth + 1, count))
        }
        _ => true,
    }
}

impl Store {
    pub fn list_knowledge_artifacts(
        &self,
        conversation_id: Option<&str>,
        saved_only: bool,
    ) -> Result<Vec<KnowledgeArtifact>, String> {
        let mut out = Vec::new();
        let (sql, param): (&str, Option<&str>) = match (conversation_id.filter(|id| !id.is_empty()), saved_only) {
            (Some(cid), true) => (
                "SELECT id, conversation_id, message_id, group_key, kind, title, version, spec_json, source_text, metadata_json, saved, created_at, updated_at
                 FROM knowledge_artifacts WHERE conversation_id = ?1 AND saved = 1 ORDER BY updated_at DESC LIMIT 250",
                Some(cid),
            ),
            (Some(cid), false) => (
                "SELECT id, conversation_id, message_id, group_key, kind, title, version, spec_json, source_text, metadata_json, saved, created_at, updated_at
                 FROM knowledge_artifacts WHERE conversation_id = ?1 ORDER BY updated_at DESC LIMIT 250",
                Some(cid),
            ),
            (None, true) => (
                "SELECT id, conversation_id, message_id, group_key, kind, title, version, spec_json, source_text, metadata_json, saved, created_at, updated_at
                 FROM knowledge_artifacts WHERE saved = 1 ORDER BY updated_at DESC LIMIT 250",
                None,
            ),
            (None, false) => (
                "SELECT id, conversation_id, message_id, group_key, kind, title, version, spec_json, source_text, metadata_json, saved, created_at, updated_at
                 FROM knowledge_artifacts ORDER BY updated_at DESC LIMIT 250",
                None,
            ),
        };
        let mut stmt = self.connection.prepare(sql).map_err(|e| e.to_string())?;
        let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<KnowledgeArtifact> {
            let metadata_raw: String = r.get(9)?;
            let metadata: Value =
                serde_json::from_str(&metadata_raw).unwrap_or(Value::Object(Default::default()));
            Ok(KnowledgeArtifact {
                id: r.get(0)?,
                conversation_id: r.get(1)?,
                message_id: r.get(2)?,
                group_key: r.get(3)?,
                kind: r.get(4)?,
                title: r.get(5)?,
                version: r.get(6)?,
                spec_json: r.get(7)?,
                source_text: r.get(8)?,
                metadata,
                saved: r.get::<_, i64>(10)? != 0,
                created_at: r.get(11)?,
                updated_at: r.get(12)?,
            })
        };
        if let Some(cid) = param {
            let rows = stmt.query_map([cid], map_row).map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        } else {
            let rows = stmt.query_map([], map_row).map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
        Ok(out)
    }

    pub fn save_knowledge_artifact(
        &self,
        input: KnowledgeArtifactInput,
    ) -> Result<KnowledgeArtifact, String> {
        let title = input.title.trim();
        if title.is_empty() || title.chars().count() > 240 {
            return Err("Artifact title must be 1–240 characters.".into());
        }
        if !matches!(
            input.kind.as_str(),
            "mermaid"
                | "chart"
                | "flow"
                | "flashcards"
                | "quiz"
                | "template"
                | "simulation"
                | "sketch"
                | "visual"
                | "openui"
        ) {
            return Err(format!("Unsupported artifact kind '{}'.", input.kind));
        }
        if input.spec_json.len() > MAX_ARTIFACT_BYTES
            || input.source_text.len() > MAX_ARTIFACT_BYTES
        {
            return Err("Artifact content exceeds the 512 KiB safety limit.".into());
        }
        let metadata = input.metadata.unwrap_or_else(|| serde_json::json!({}));
        if !metadata.is_object() || !bounded_json(&metadata, 0, &mut 0) {
            return Err("Artifact metadata is invalid or exceeds safety bounds.".into());
        }
        let metadata_str = serde_json::to_string(&metadata).map_err(|e| e.to_string())?;
        if metadata_str.len() > MAX_STATE_BYTES {
            return Err("Artifact metadata exceeds 64 KiB.".into());
        }
        let now = crate::store::now();
        let group_key = if input.group_key.trim().is_empty() {
            format!("{}:{}", input.kind, title.to_lowercase())
        } else {
            input.group_key.trim().chars().take(240).collect()
        };

        let conv_id = input.conversation_id.filter(|c| !c.trim().is_empty());
        let id = input
            .id
            .filter(|v| !v.trim().is_empty() && v.len() <= 128)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

        let existing_created: Option<(i64, i64)> = self
            .connection
            .query_row(
                "SELECT version, created_at FROM knowledge_artifacts WHERE id = ?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let (version, created_at) = if let Some((existing_ver, created)) = existing_created {
            (input.version.unwrap_or(existing_ver).max(1), created)
        } else {
            let max_ver: i64 = match conv_id.as_deref() {
                Some(cid) => self
                    .connection
                    .query_row(
                        "SELECT COALESCE(MAX(version), 0) FROM knowledge_artifacts WHERE conversation_id = ?1 AND group_key = ?2",
                        params![cid, &group_key],
                        |r| r.get(0),
                    )
                    .unwrap_or(0),
                None => self
                    .connection
                    .query_row(
                        "SELECT COALESCE(MAX(version), 0) FROM knowledge_artifacts WHERE conversation_id IS NULL AND group_key = ?1",
                        params![&group_key],
                        |r| r.get(0),
                    )
                    .unwrap_or(0),
            };
            (input.version.unwrap_or(max_ver + 1).max(1), now)
        };

        let saved_flag = if input.saved { 1i64 } else { 0i64 };
        self.connection
            .execute(
                "INSERT INTO knowledge_artifacts
                 (id, conversation_id, message_id, group_key, kind, title, version, spec_json, source_text, metadata_json, saved, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                 ON CONFLICT(id) DO UPDATE SET
                   title = excluded.title,
                   version = excluded.version,
                   spec_json = excluded.spec_json,
                   source_text = excluded.source_text,
                   metadata_json = excluded.metadata_json,
                   saved = excluded.saved,
                   updated_at = excluded.updated_at",
                params![
                    &id,
                    conv_id.as_deref(),
                    input.message_id.as_deref(),
                    &group_key,
                    &input.kind,
                    title,
                    version,
                    &input.spec_json,
                    &input.source_text,
                    &metadata_str,
                    saved_flag,
                    created_at,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;

        Ok(KnowledgeArtifact {
            id,
            conversation_id: conv_id,
            message_id: input.message_id,
            group_key,
            kind: input.kind,
            title: title.to_string(),
            version,
            spec_json: input.spec_json,
            source_text: input.source_text,
            metadata,
            saved: input.saved,
            created_at,
            updated_at: now,
        })
    }

    pub fn delete_knowledge_artifact(&self, id: &str) -> Result<(), String> {
        self.connection
            .execute("DELETE FROM knowledge_artifacts WHERE id = ?1", [id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_learning_progress(
        &self,
        conversation_id: Option<&str>,
    ) -> Result<Vec<LearningProgress>, String> {
        self.learning_progress(conversation_id, None)
    }

    pub fn learning_progress(
        &self, conversation_id: Option<&str>, target: Option<(&str, &str, Option<&str>)>,
    ) -> Result<Vec<LearningProgress>, String> {
        let mut out = Vec::new();
        let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<LearningProgress> {
            let state_raw: String = r.get(6)?;
            let state: Value =
                serde_json::from_str(&state_raw).unwrap_or_else(|_| serde_json::json!({}));
            Ok(LearningProgress {
                id: r.get(0)?,
                conversation_id: r.get(1)?,
                message_id: r.get(2)?,
                artifact_key: r.get(3)?,
                kind: r.get(4)?,
                title: r.get(5)?,
                state,
                score: r.get(7)?,
                total: r.get(8)?,
                mastered: r.get(9)?,
                updated_at: r.get(10)?,
            })
        };
        if let Some((key, kind, message)) = target {
            let conv_id = conversation_id.filter(|v| !v.trim().is_empty());
            let message = message.filter(|v| !v.trim().is_empty());
            let mut stmt = self.connection.prepare(
                "SELECT id, conversation_id, message_id, artifact_key, kind, title, state_json, score, total, mastered, updated_at
                 FROM knowledge_learning_progress WHERE id=json_array(?1,?2,?3,?4)"
            ).map_err(|e| e.to_string())?;
            for row in stmt.query_map(params![conv_id, message, kind, key.trim()], map_row).map_err(|e| e.to_string())? {
                out.push(row.map_err(|e| e.to_string())?);
            }
        } else if let Some(cid) = conversation_id.filter(|v| !v.is_empty()) {
            let mut stmt = self
                .connection
                .prepare(
                    "SELECT id, conversation_id, message_id, artifact_key, kind, title, state_json, score, total, mastered, updated_at
                     FROM knowledge_learning_progress WHERE conversation_id = ?1 ORDER BY updated_at DESC LIMIT 200",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map([cid], map_row).map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        } else {
            let mut stmt = self
                .connection
                .prepare(
                    "SELECT id, conversation_id, message_id, artifact_key, kind, title, state_json, score, total, mastered, updated_at
                     FROM knowledge_learning_progress ORDER BY updated_at DESC LIMIT 200",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map([], map_row).map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
        Ok(out)
    }

    pub fn save_learning_progress(
        &self,
        input: LearningProgressInput,
    ) -> Result<LearningProgress, String> {
        if !matches!(
            input.kind.as_str(),
            "flashcards" | "quiz" | "checklist" | "roadmap"
        ) {
            return Err(format!(
                "Unsupported learning progress kind '{}'.",
                input.kind
            ));
        }
        if input.artifact_key.trim().is_empty() || input.artifact_key.len() > 240 {
            return Err("Learning artifact key must be 1–240 characters.".into());
        }
        if !input.state.is_object() || !bounded_json(&input.state, 0, &mut 0) {
            return Err("Learning state is invalid or exceeds safety bounds.".into());
        }
        let state_str = serde_json::to_string(&input.state).map_err(|e| e.to_string())?;
        if state_str.len() > MAX_STATE_BYTES {
            return Err("Learning state exceeds 64 KiB.".into());
        }
        let now = crate::store::now();
        let conv_id = input.conversation_id.filter(|v| !v.trim().is_empty());
        let message_id = input.message_id.filter(|v| !v.trim().is_empty());
        let id: String = self.connection.query_row(
            "SELECT json_array(?1,?2,?3,?4)",
            params![conv_id, message_id, input.kind, input.artifact_key.trim()],
            |row| row.get(0),
        ).map_err(|error| error.to_string())?;
        let title: String = input.title.trim().chars().take(240).collect();
        self.connection
            .execute(
                "INSERT INTO knowledge_learning_progress
                 (id, conversation_id, message_id, artifact_key, kind, title, state_json, score, total, mastered, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(id) DO UPDATE SET
                   title = excluded.title,
                   state_json = excluded.state_json,
                   score = excluded.score,
                   total = excluded.total,
                   mastered = excluded.mastered,
                   updated_at = excluded.updated_at",
                params![
                    &id,
                    conv_id.as_deref(),
                    message_id.as_deref(),
                    input.artifact_key.trim(),
                    &input.kind,
                    &title,
                    &state_str,
                    input.score,
                    input.total,
                    input.mastered,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;

        Ok(LearningProgress {
            id,
            conversation_id: conv_id,
            message_id,
            artifact_key: input.artifact_key.trim().to_string(),
            kind: input.kind,
            title,
            state: input.state,
            score: input.score,
            total: input.total,
            mastered: input.mastered,
            updated_at: now,
        })
    }

    pub fn list_custom_templates(&self) -> Result<Vec<CustomTemplate>, String> {
        let mut stmt = self
            .connection
            .prepare(
                "SELECT id, category, domain_profile, title, description, content_json, updated_at
                 FROM knowledge_templates ORDER BY updated_at DESC LIMIT 200",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let raw: String = r.get(5)?;
                let content: Value =
                    serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({}));
                Ok(CustomTemplate {
                    id: r.get(0)?,
                    category: r.get(1)?,
                    domain_profile: r.get(2)?,
                    title: r.get(3)?,
                    description: r.get(4)?,
                    content,
                    updated_at: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn save_custom_template(
        &self,
        input: CustomTemplateInput,
    ) -> Result<CustomTemplate, String> {
        let title = input.title.trim();
        if title.is_empty() || title.chars().count() > 200 {
            return Err("Template title must be 1–200 characters.".into());
        }
        let category = input.category.trim();
        if category.is_empty() || category.chars().count() > 80 {
            return Err("Template category is required.".into());
        }
        if !input.content.is_object() || !bounded_json(&input.content, 0, &mut 0) {
            return Err("Template content must be a bounded JSON object.".into());
        }
        let content_str = serde_json::to_string(&input.content).map_err(|e| e.to_string())?;
        if content_str.len() > MAX_TEMPLATE_BYTES {
            return Err("Template exceeds 256 KiB limit.".into());
        }
        let id = input
            .id
            .filter(|v| !v.trim().is_empty() && v.len() <= 128)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let domain_profile = DomainProfile::parse(&input.domain_profile)
            .unwrap_or_default()
            .as_str()
            .to_string();
        let description: String = input.description.trim().chars().take(600).collect();
        let now = crate::store::now();
        self.connection
            .execute(
                "INSERT INTO knowledge_templates (id, category, domain_profile, title, description, content_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(id) DO UPDATE SET
                   category = excluded.category,
                   domain_profile = excluded.domain_profile,
                   title = excluded.title,
                   description = excluded.description,
                   content_json = excluded.content_json,
                   updated_at = excluded.updated_at",
                params![&id, category, &domain_profile, title, &description, &content_str, now],
            )
            .map_err(|e| e.to_string())?;
        Ok(CustomTemplate {
            id,
            category: category.to_string(),
            domain_profile,
            title: title.to_string(),
            description,
            content: input.content,
            updated_at: now,
        })
    }

    pub fn delete_custom_template(&self, id: &str) -> Result<(), String> {
        self.connection
            .execute("DELETE FROM knowledge_templates WHERE id = ?1", [id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn migrates_legacy_progress_rows_and_isolates_duplicate_slugs_across_messages_and_kinds() {
        let store = Store::open_memory().unwrap();
        let conv = store.create_conversation().unwrap().id;
        // Seed a legacy row using the old "{conv}:{artifact_key}" id format.
        store
            .connection
            .execute(
                "INSERT INTO knowledge_learning_progress
                 (id, conversation_id, message_id, artifact_key, kind, title, state_json, score, total, mastered, updated_at)
                 VALUES (?1, ?2, 'm0', 'topic', 'flashcards', 'Legacy Deck', '{\"status\":{\"c1\":\"known\"}}', 50.0, 2, 1, 100)",
                params![format!("{conv}:topic"), &conv],
            )
            .unwrap();
        // Re-running initialize migrates legacy ids to canonical json_array keys.
        initialize(&store.connection).unwrap();
        let migrated = store
            .learning_progress(Some(&conv), Some(("topic", "flashcards", Some("m0"))))
            .unwrap();
        assert_eq!(migrated.len(), 1);
        assert_eq!(migrated[0].title, "Legacy Deck");
        assert_eq!(migrated[0].state["status"]["c1"], "known");

        // Save flashcards in m1 and a quiz in m2 (plus quiz in m1) with the same artifact key.
        store
            .save_learning_progress(LearningProgressInput {
                conversation_id: Some(conv.clone()),
                message_id: Some("m1".into()),
                artifact_key: "topic".into(),
                kind: "flashcards".into(),
                title: "Deck M1".into(),
                state: json!({"status": {"a": "known"}}),
                score: Some(100.0),
                total: Some(1),
                mastered: 1,
            })
            .unwrap();
        store
            .save_learning_progress(LearningProgressInput {
                conversation_id: Some(conv.clone()),
                message_id: Some("m2".into()),
                artifact_key: "topic".into(),
                kind: "quiz".into(),
                title: "Quiz M2".into(),
                state: json!({"answers": {"q1": true}, "submitted": true}),
                score: Some(100.0),
                total: Some(1),
                mastered: 1,
            })
            .unwrap();
        store
            .save_learning_progress(LearningProgressInput {
                conversation_id: Some(conv.clone()),
                message_id: Some("m1".into()),
                artifact_key: "topic".into(),
                kind: "quiz".into(),
                title: "Quiz M1".into(),
                state: json!({"answers": {"q1": false}, "submitted": false}),
                score: None,
                total: Some(1),
                mastered: 0,
            })
            .unwrap();

        let all = store.list_learning_progress(Some(&conv)).unwrap();
        assert_eq!(all.len(), 4);
        let deck_m1 = store
            .learning_progress(Some(&conv), Some(("topic", "flashcards", Some("m1"))))
            .unwrap();
        assert_eq!(deck_m1.len(), 1);
        assert_eq!(deck_m1[0].title, "Deck M1");
        assert_eq!(deck_m1[0].kind, "flashcards");
        let quiz_m2 = store
            .learning_progress(Some(&conv), Some(("topic", "quiz", Some("m2"))))
            .unwrap();
        assert_eq!(quiz_m2.len(), 1);
        assert_eq!(quiz_m2[0].title, "Quiz M2");
        assert_eq!(quiz_m2[0].kind, "quiz");
        let quiz_m1 = store
            .learning_progress(Some(&conv), Some(("topic", "quiz", Some("m1"))))
            .unwrap();
        assert_eq!(quiz_m1.len(), 1);
        assert_eq!(quiz_m1[0].title, "Quiz M1");
    }
}
