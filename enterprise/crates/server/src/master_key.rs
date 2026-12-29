//! Data that is encrypted with the server's master key: a check at start, and
//! the last step of a key change.

use crate::app::App;
use crate::db;
use crate::error::{Error, Result};
use uuid::Uuid;

/// Table, column and purpose of every stored value. PKCE verifiers are left
/// out, because they expire after minutes.
pub const SEALED: [(&str, &str, &str); 6] = [
    ("signing_keys", "private_key", "signing"),
    ("auth_connections", "client_secret", "oidc"),
    ("webhooks", "secret", "webhook"),
    ("providers", "credential", "provider"),
    ("knowledge_sources", "credential", "knowledge"),
    ("shares", "payload", "share"),
];

/// Every organization has a signing key. A server with the wrong master key
/// must not start: it would fail later, one feature at a time.
pub async fn check(app: &App) -> Result<()> {
    let mut tx = db::system(&app.pool).await?;
    let keys: Vec<(Uuid, String, Vec<u8>)> = sqlx::query_as("SELECT k.org_id, o.slug, k.private_key FROM signing_keys k JOIN organizations o ON o.id = k.org_id WHERE k.retired_at IS NULL").fetch_all(&mut *tx).await?;
    for (org, slug, sealed) in keys {
        app.sealer.open(org, "signing", &sealed).map_err(|_| {
            Error::internal(format!("LMCODE_MASTER_KEY does not open the stored data of {slug}. Restore the key that belongs to this database. After a key change, set the old key as LMCODE_MASTER_KEY_PREVIOUS."))
        })?;
    }
    Ok(())
}

/// Encrypts everything with the current key, all or nothing. Afterwards the
/// previous key is no longer needed.
pub async fn reencrypt(app: &App) -> Result<u64> {
    let mut tx = db::system(&app.pool).await?;
    let mut changed = 0;
    for (table, column, purpose) in SEALED {
        // The row lock keeps each row at its place until the update.
        let ids: Vec<(String, Uuid)> = sqlx::query_as(sqlx::AssertSqlSafe(format!("SELECT ctid::text, org_id FROM {table} WHERE {column} IS NOT NULL FOR UPDATE"))).fetch_all(&mut *tx).await?;
        for (place, org) in ids {
            let sealed: Vec<u8> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT {column} FROM {table} WHERE ctid = $1::tid"))).bind(&place).fetch_one(&mut *tx).await?;
            if app.sealer.is_current(org, purpose, &sealed) {
                continue;
            }
            let fresh = app.sealer.seal(org, purpose, &app.sealer.open(org, purpose, &sealed)?)?;
            sqlx::query(sqlx::AssertSqlSafe(format!("UPDATE {table} SET {column} = $2 WHERE ctid = $1::tid"))).bind(&place).bind(fresh).execute(&mut *tx).await?;
            changed += 1;
        }
    }
    tx.commit().await?;
    Ok(changed)
}
