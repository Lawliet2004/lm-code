//! Database access. All tenant data goes through a tenant transaction.

use crate::error::{Error, Result};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

pub type Tx = Transaction<'static, Postgres>;
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

pub async fn connect(url: &str, connections: u32) -> Result<PgPool> {
    let options: PgConnectOptions = url.parse().map_err(|_| Error::internal("DATABASE_URL is not a valid PostgreSQL URL"))?;
    Ok(PgPoolOptions::new()
        .max_connections(connections)
        .acquire_timeout(std::time::Duration::from_secs(10))
        .connect_with(options.application_name("lmcode-enterprise"))
        .await?)
}

pub async fn migrate(pool: &PgPool) -> Result<()> {
    MIGRATOR.run(pool).await.map_err(Error::internal)
}

/// Whether every migration in this binary has been applied.
pub async fn is_current(pool: &PgPool) -> bool {
    let applied: std::result::Result<i64, _> =
        sqlx::query_scalar("SELECT count(*) FROM _sqlx_migrations WHERE success").fetch_one(pool).await;
    applied.is_ok_and(|count| count >= MIGRATOR.iter().count() as i64)
}

/// PostgreSQL superusers skip row-level security, which would remove the
/// second tenant barrier without any visible sign.
pub async fn check_role(pool: &PgPool, allow: bool) -> Result<()> {
    let privileged: bool = sqlx::query_scalar("SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user")
        .fetch_one(pool)
        .await?;
    match (privileged, allow) {
        (false, _) => Ok(()),
        (true, true) => {
            tracing::warn!("the database role bypasses row-level security; use this setting for local development only");
            Ok(())
        }
        (true, false) => Err(Error::internal(
            "the database role is a superuser or has BYPASSRLS, so row-level security would not apply. Connect with an ordinary role.",
        )),
    }
}

/// A transaction that can only see one organization.
pub async fn tenant(pool: &PgPool, org: Uuid) -> Result<Tx> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT set_config('app.org_id', $1, true)").bind(org.to_string()).execute(&mut *tx).await?;
    Ok(tx)
}

/// A transaction that sees every organization. Only for finding the tenant
/// of a credential, for background jobs, and for platform administration.
pub async fn system(pool: &PgPool) -> Result<Tx> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT set_config('app.system', 'on', true)").execute(&mut *tx).await?;
    Ok(tx)
}
