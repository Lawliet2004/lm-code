//! What this device remembers about its organizations. The database is created
//! when the first organization is joined, so personal use never touches it.

use lmcode_enterprise_core::audit::{link_text, AuditEvent, GENESIS};
use lmcode_enterprise_core::bundle::{SignedBundle, TrustedKey};
use lmcode_enterprise_core::classify::Level;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

/// Events kept while the server cannot be reached.
const MAX_WAITING_EVENTS: i64 = 100_000;

#[derive(Clone, Debug, PartialEq)]
pub struct Enrollment {
    pub organization_id: String,
    pub organization_name: String,
    pub server_url: String,
    pub user_id: String,
    pub user_name: String,
    pub user_email: String,
    pub device_id: String,
    pub trusted_keys: Vec<TrustedKey>,
    pub bundle: Option<SignedBundle>,
    /// The highest revision accepted so far. An older policy is refused.
    pub revision: i64,
    /// Unix seconds of the last successful contact with the server.
    pub last_sync_at: i64,
    pub last_error: Option<String>,
    pub revoked: bool,
}

pub struct State {
    connection: Connection,
}

fn text(error: impl std::fmt::Display) -> String {
    format!("The organization data on this device is unavailable: {error}")
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS enrollment (
  organization_id TEXT PRIMARY KEY, organization_name TEXT NOT NULL, server_url TEXT NOT NULL,
  user_id TEXT NOT NULL, user_name TEXT NOT NULL, user_email TEXT NOT NULL, device_id TEXT NOT NULL,
  trusted_keys TEXT NOT NULL, bundle TEXT, revision INTEGER NOT NULL DEFAULT 0,
  last_sync_at INTEGER NOT NULL DEFAULT 0, last_error TEXT, revoked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_outbox (
  organization_id TEXT NOT NULL, device_seq INTEGER NOT NULL, record TEXT NOT NULL,
  hash TEXT NOT NULL, PRIMARY KEY (organization_id, device_seq));
CREATE TABLE IF NOT EXISTS audit_head (
  organization_id TEXT PRIMARY KEY, device_seq INTEGER NOT NULL, hash TEXT NOT NULL,
  dropped INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS usage_outbox (
  request_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, record TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS conversation (
  conversation_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, level TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS resource (
  organization_id TEXT NOT NULL, resource_id TEXT NOT NULL, record TEXT NOT NULL,
  PRIMARY KEY (organization_id, resource_id));
PRAGMA user_version = 1;";

impl State {
    pub fn open(path: &Path) -> Result<Self, String> {
        let connection = Connection::open(path).map_err(text)?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(text)?;
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(text)?;
        if version > 1 {
            return Err(text("it was written by a newer version of LM Code."));
        }
        connection
            .execute_batch(&format!("PRAGMA journal_mode=WAL;{SCHEMA}"))
            .map_err(text)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
        Ok(Self { connection })
    }

    /// Open the database only if this device has one.
    pub fn open_existing(path: &Path) -> Result<Option<Self>, String> {
        match path.try_exists() {
            Ok(false) => Ok(None),
            Ok(true) => Self::open(path).map(Some),
            Err(error) => Err(text(error)),
        }
    }

    pub fn meta(&self, key: &str) -> Result<Option<String>, String> {
        self.connection
            .query_row("SELECT value FROM meta WHERE key=?1", [key], |row| {
                row.get(0)
            })
            .optional()
            .map_err(text)
    }

    pub fn set_meta(&self, key: &str, value: Option<&str>) -> Result<(), String> {
        match value {
            Some(value) => self.connection.execute(
                "INSERT INTO meta VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                [key, value],
            ),
            None => self
                .connection
                .execute("DELETE FROM meta WHERE key=?1", [key]),
        }
        .map(|_| ())
        .map_err(text)
    }

    pub fn enrollments(&self) -> Result<Vec<Enrollment>, String> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT organization_id,organization_name,server_url,user_id,user_name,user_email,
                 device_id,trusted_keys,bundle,revision,last_sync_at,last_error,revoked
                 FROM enrollment ORDER BY organization_name,organization_id",
            )
            .map_err(text)?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    Enrollment {
                        organization_id: row.get(0)?,
                        organization_name: row.get(1)?,
                        server_url: row.get(2)?,
                        user_id: row.get(3)?,
                        user_name: row.get(4)?,
                        user_email: row.get(5)?,
                        device_id: row.get(6)?,
                        trusted_keys: Vec::new(),
                        bundle: None,
                        revision: row.get(9)?,
                        last_sync_at: row.get(10)?,
                        last_error: row.get(11)?,
                        revoked: row.get(12)?,
                    },
                    row.get::<_, String>(7)?,
                    row.get::<_, Option<String>>(8)?,
                ))
            })
            .map_err(text)?;
        rows.map(|row| {
            let (mut item, keys, bundle) = row.map_err(text)?;
            item.trusted_keys = serde_json::from_str(&keys).map_err(text)?;
            item.bundle = bundle
                .map(|bundle| serde_json::from_str(&bundle))
                .transpose()
                .map_err(text)?;
            Ok(item)
        })
        .collect()
    }

    /// The organization in use, if any.
    pub fn active(&self) -> Result<Option<Enrollment>, String> {
        let Some(id) = self.meta("active")? else {
            return Ok(None);
        };
        let found = self
            .enrollments()?
            .into_iter()
            .find(|item| item.organization_id == id);
        // A named organization without a record means the data was changed.
        found
            .map(Some)
            .ok_or_else(|| text("the active organization has no record."))
    }

    pub fn save(&self, item: &Enrollment) -> Result<(), String> {
        let bundle = item
            .bundle
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(text)?;
        self.connection
            .execute(
                "INSERT OR REPLACE INTO enrollment VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
                params![
                    item.organization_id,
                    item.organization_name,
                    item.server_url,
                    item.user_id,
                    item.user_name,
                    item.user_email,
                    item.device_id,
                    serde_json::to_string(&item.trusted_keys).map_err(text)?,
                    bundle,
                    item.revision,
                    item.last_sync_at,
                    item.last_error,
                    item.revoked,
                ],
            )
            .map(|_| ())
            .map_err(text)
    }

    /// Forget an organization, including everything waiting for its server.
    pub fn remove(&self, organization_id: &str) -> Result<(), String> {
        let transaction = self.connection.unchecked_transaction().map_err(text)?;
        for table in [
            "enrollment",
            "audit_outbox",
            "audit_head",
            "usage_outbox",
            "conversation",
            "resource",
        ] {
            transaction
                .execute(
                    &format!("DELETE FROM {table} WHERE organization_id=?1"),
                    [organization_id],
                )
                .map_err(text)?;
        }
        transaction
            .execute(
                "DELETE FROM meta WHERE key='active' AND value=?1",
                [organization_id],
            )
            .map_err(text)?;
        transaction.commit().map_err(text)
    }

    /// Append an event to the local chain. When the queue is full the oldest
    /// events go first and the number lost is reported, never hidden.
    pub fn record(&self, organization_id: &str, event: AuditEvent) -> Result<i64, String> {
        let transaction = rusqlite::Transaction::new_unchecked(
            &self.connection,
            rusqlite::TransactionBehavior::Immediate,
        )
        .map_err(text)?;
        let (last, previous): (i64, String) = transaction
            .query_row(
                "SELECT device_seq,hash FROM audit_head WHERE organization_id=?1",
                [organization_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(text)?
            .unwrap_or((0, GENESIS.into()));
        let sequence = last + 1;
        let mut record = serde_json::to_value(event.sanitize()).map_err(text)?;
        record["deviceSeq"] = sequence.into();
        let record = record.to_string();
        let hash = link_text(&previous, &record);
        transaction
            .execute(
                "INSERT INTO audit_outbox VALUES (?1,?2,?3,?4)",
                params![organization_id, sequence, record, hash],
            )
            .map_err(text)?;
        let dropped = transaction
            .execute(
                "DELETE FROM audit_outbox WHERE organization_id=?1 AND device_seq<=?2",
                params![organization_id, sequence - MAX_WAITING_EVENTS],
            )
            .map_err(text)?;
        transaction
            .execute(
                "INSERT INTO audit_head VALUES (?1,?2,?3,?4) ON CONFLICT(organization_id) DO UPDATE
                 SET device_seq=excluded.device_seq,hash=excluded.hash,dropped=dropped+excluded.dropped",
                params![organization_id, sequence, hash, dropped as i64],
            )
            .map_err(text)?;
        transaction.commit().map_err(text)?;
        Ok(sequence)
    }

    /// The oldest waiting events with their sequence numbers.
    pub fn waiting(
        &self,
        organization_id: &str,
        limit: u32,
    ) -> Result<Vec<(i64, serde_json::Value)>, String> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT device_seq,record FROM audit_outbox WHERE organization_id=?1
                 ORDER BY device_seq LIMIT ?2",
            )
            .map_err(text)?;
        let rows = statement
            .query_map(params![organization_id, limit], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(text)?;
        rows.map(|row| {
            let (sequence, record) = row.map_err(text)?;
            Ok((sequence, serde_json::from_str(&record).map_err(text)?))
        })
        .collect()
    }

    /// Events waiting, and events lost because the queue was full.
    pub fn backlog(&self, organization_id: &str) -> Result<(i64, i64), String> {
        self.connection
            .query_row(
                "SELECT (SELECT count(*) FROM audit_outbox WHERE organization_id=?1),
                 coalesce((SELECT dropped FROM audit_head WHERE organization_id=?1),0)",
                [organization_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(text)
    }

    pub fn delivered(&self, organization_id: &str, through: i64) -> Result<(), String> {
        self.connection
            .execute(
                "DELETE FROM audit_outbox WHERE organization_id=?1 AND device_seq<=?2",
                params![organization_id, through],
            )
            .map(|_| ())
            .map_err(text)
    }

    pub fn queue_usage(
        &self,
        organization_id: &str,
        request_id: &str,
        record: &serde_json::Value,
    ) -> Result<(), String> {
        self.connection
            .execute(
                "INSERT OR IGNORE INTO usage_outbox VALUES (?1,?2,?3)",
                params![request_id, organization_id, record.to_string()],
            )
            .map(|_| ())
            .map_err(text)
    }

    pub fn waiting_usage(
        &self,
        organization_id: &str,
        limit: u32,
    ) -> Result<Vec<(String, serde_json::Value)>, String> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT request_id,record FROM usage_outbox WHERE organization_id=?1
                 ORDER BY rowid LIMIT ?2",
            )
            .map_err(text)?;
        let rows = statement
            .query_map(params![organization_id, limit], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(text)?;
        rows.map(|row| {
            let (id, record) = row.map_err(text)?;
            Ok((id, serde_json::from_str(&record).map_err(text)?))
        })
        .collect()
    }

    pub fn usage_delivered(&self, request_ids: &[String]) -> Result<(), String> {
        let transaction = self.connection.unchecked_transaction().map_err(text)?;
        for id in request_ids {
            transaction
                .execute("DELETE FROM usage_outbox WHERE request_id=?1", [id])
                .map_err(text)?;
        }
        transaction.commit().map_err(text)
    }

    /// Conversations that belong to an organization.
    pub fn conversations(&self, organization_id: &str) -> Result<Vec<String>, String> {
        let mut statement = self
            .connection
            .prepare("SELECT conversation_id FROM conversation WHERE organization_id=?1")
            .map_err(text)?;
        let rows = statement
            .query_map([organization_id], |row| row.get(0))
            .map_err(text)?;
        rows.collect::<Result<_, _>>().map_err(text)
    }

    pub fn resources(
        &self,
        organization_id: &str,
    ) -> Result<Vec<super::library::Resource>, String> {
        let mut statement = self
            .connection
            .prepare("SELECT record FROM resource WHERE organization_id=?1 ORDER BY resource_id")
            .map_err(text)?;
        let rows = statement
            .query_map([organization_id], |row| row.get::<_, String>(0))
            .map_err(text)?;
        rows.map(|row| serde_json::from_str(&row.map_err(text)?).map_err(text))
            .collect()
    }

    pub fn set_resources(
        &self,
        organization_id: &str,
        items: &[super::library::Resource],
    ) -> Result<(), String> {
        let transaction = self.connection.unchecked_transaction().map_err(text)?;
        transaction
            .execute(
                "DELETE FROM resource WHERE organization_id=?1",
                [organization_id],
            )
            .map_err(text)?;
        for item in items {
            let record = serde_json::to_string(item).map_err(text)?;
            transaction
                .execute(
                    "INSERT INTO resource VALUES (?1,?2,?3)",
                    params![organization_id, item.id, record],
                )
                .map_err(text)?;
        }
        transaction.commit().map_err(text)
    }

    /// The organization a conversation belongs to and its sensitivity.
    pub fn conversation(&self, id: &str) -> Result<Option<(String, Level)>, String> {
        let row: Option<(String, String)> = self
            .connection
            .query_row(
                "SELECT organization_id,level FROM conversation WHERE conversation_id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(text)?;
        row.map(|(organization, level)| {
            let level = serde_json::from_value(level.into()).map_err(text)?;
            Ok((organization, level))
        })
        .transpose()
    }

    /// Raise the level of a conversation. It never goes down, because later
    /// messages can quote anything that came before.
    pub fn raise_conversation(
        &self,
        id: &str,
        organization_id: &str,
        level: Level,
    ) -> Result<Level, String> {
        let current = self.conversation(id)?;
        if let Some((owner, _)) = current
            .as_ref()
            .filter(|(owner, _)| owner != organization_id)
        {
            return Err(format!(
                "This conversation belongs to another organization ({owner}). Start a new chat."
            ));
        }
        let level = current.map_or(level, |(_, known)| known.max(level));
        let name = serde_json::to_value(level).map_err(text)?;
        self.connection
            .execute(
                "INSERT INTO conversation VALUES (?1,?2,?3)
                 ON CONFLICT(conversation_id) DO UPDATE SET level=excluded.level",
                params![id, organization_id, name.as_str()],
            )
            .map_err(text)?;
        Ok(level)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lmcode_enterprise_core::audit::Category;

    fn state() -> (tempfile::TempDir, State) {
        let folder = tempfile::tempdir().unwrap();
        let state = State::open(&folder.path().join("enterprise.sqlite")).unwrap();
        (folder, state)
    }
    pub(crate) fn enrollment(id: &str) -> Enrollment {
        Enrollment {
            organization_id: id.into(),
            organization_name: format!("Org {id}"),
            server_url: "https://lmcode.test".into(),
            user_id: "user".into(),
            user_name: "Test User".into(),
            user_email: "user@lmcode.test".into(),
            device_id: "device".into(),
            trusted_keys: vec![],
            bundle: None,
            revision: 3,
            last_sync_at: 100,
            last_error: None,
            revoked: false,
        }
    }

    #[test]
    fn enrollments_round_trip_and_a_missing_record_is_an_error() {
        let (folder, state) = state();
        assert!(state.active().unwrap().is_none());
        state.save(&enrollment("a")).unwrap();
        state.set_meta("active", Some("a")).unwrap();
        drop(state);
        let path = folder.path().join("enterprise.sqlite");
        let state = State::open_existing(&path).unwrap().unwrap();
        assert_eq!(state.active().unwrap(), Some(enrollment("a")));
        state.set_meta("active", Some("gone")).unwrap();
        assert!(state.active().is_err());
        assert!(State::open_existing(&folder.path().join("none.sqlite"))
            .unwrap()
            .is_none());
    }

    #[test]
    fn events_form_one_chain_per_organization_and_leave_after_delivery() {
        let (_folder, state) = state();
        let event = || {
            AuditEvent::new(Category::ToolExecution, "tool.run")
                .with("command", "secret")
                .with("tool", "shell_run")
        };
        assert_eq!(state.record("a", event()).unwrap(), 1);
        assert_eq!(state.record("a", event()).unwrap(), 2);
        assert_eq!(state.record("b", event()).unwrap(), 1);
        let waiting = state.waiting("a", 10).unwrap();
        assert_eq!(waiting.len(), 2);
        assert_eq!(waiting[1].1["deviceSeq"], 2);
        assert!(!waiting[0].1.to_string().contains("secret"));
        let (first, second): (String, String) = state
            .connection
            .query_row(
                "SELECT (SELECT hash FROM audit_outbox WHERE organization_id='a' AND device_seq=1),
                 (SELECT hash FROM audit_outbox WHERE organization_id='a' AND device_seq=2)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(link_text(&first, &waiting[1].1.to_string()), second);
        state.delivered("a", 2).unwrap();
        assert_eq!(state.backlog("a").unwrap(), (0, 0));
        assert_eq!(state.backlog("b").unwrap(), (1, 0));
        // Numbers are never used twice, so the server can drop duplicates.
        assert_eq!(state.record("a", event()).unwrap(), 3);
    }

    #[test]
    fn a_conversation_keeps_its_highest_level_and_its_organization() {
        let (_folder, state) = state();
        let raise = |org: &str, level| state.raise_conversation("chat", org, level);
        assert_eq!(raise("a", Level::Restricted), Ok(Level::Restricted));
        assert_eq!(raise("a", Level::Public), Ok(Level::Restricted));
        assert!(raise("b", Level::Public).is_err());
    }
}
