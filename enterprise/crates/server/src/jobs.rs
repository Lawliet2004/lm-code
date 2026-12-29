//! Background work. Every job claims its rows with a lock, so several server
//! processes can run at the same time.

use crate::app::App;
use crate::error::Result;
use crate::{audit, budgets, collaboration, db, integrations, knowledge, organization, privacy, providers};
use std::future::Future;
use std::time::Duration;
use tokio::sync::watch;
use uuid::Uuid;

/// Repeat a job until shutdown. A failure is logged and tried again later.
fn every<F, Fut>(app: &App, name: &'static str, pause: Duration, mut stop: watch::Receiver<bool>, job: F) -> tokio::task::JoinHandle<()>
where
    F: Fn(App) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<()>> + Send,
{
    let app = app.clone();
    tokio::spawn(async move {
        while !*stop.borrow() {
            if let Err(error) = job(app.clone()).await {
                tracing::error!(job = name, ?error, "background job failed");
                app.metrics.add(&format!("job_failures{{job=\"{name}\"}}"), 1);
            }
            tokio::select! {
                _ = tokio::time::sleep(pause) => {}
                _ = stop.changed() => {}
            }
        }
    })
}

async fn organizations(app: &App) -> Result<Vec<Uuid>> {
    let mut tx = db::system(&app.pool).await?;
    Ok(sqlx::query_scalar("SELECT id FROM organizations ORDER BY id").fetch_all(&mut *tx).await?)
}

/// Retention, checkpoints and cleanup.
pub async fn maintain(app: &App) -> Result<()> {
    for org in organizations(app).await? {
        audit::checkpoint(app, org).await?;
        let mut tx = db::tenant(&app.pool, org).await?;
        let settings = organization::settings(&mut tx, org).await?;
        sqlx::query("DELETE FROM usage_records WHERE org_id = $1 AND occurred_at < now() - make_interval(days => $2)").bind(org).bind(settings.usage_retention_days as i32).execute(&mut *tx).await?;
        tx.commit().await?;
        audit::prune(app, org, i64::from(settings.audit_retention_days)).await?;
    }
    let mut tx = db::system(&app.pool).await?;
    collaboration::expire(&mut tx).await?;
    for sql in [
        "DELETE FROM login_transactions WHERE expires_at < now()",
        "DELETE FROM auth_codes WHERE expires_at < now()",
        "DELETE FROM setup_codes WHERE expires_at < now() - interval '30 days'",
        "DELETE FROM sessions WHERE ends_at < now() - interval '30 days'",
        "DELETE FROM notifications WHERE created_at < now() - interval '180 days'",
        "DELETE FROM webhook_deliveries WHERE attempted_at < now() - interval '30 days'",
        "DELETE FROM budget_reservations WHERE status <> 'held' AND created_at < now() - interval '30 days'",
        "UPDATE approvals SET status = 'expired' WHERE status = 'pending' AND expires_at < now()",
    ] {
        sqlx::query(sql).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    privacy::run_due(app).await?;
    Ok(())
}

async fn check_providers(app: &App) -> Result<()> {
    let mut tx = db::system(&app.pool).await?;
    let due: Vec<(Uuid, Uuid)> = sqlx::query_as("SELECT org_id, id FROM providers WHERE enabled AND (health_checked_at IS NULL OR health_checked_at < now() - interval '4 minutes') LIMIT 200").fetch_all(&mut *tx).await?;
    tx.commit().await?;
    for (org, id) in due {
        providers::check(app, org, id).await?;
    }
    Ok(())
}

pub fn start(app: &App, stop: watch::Receiver<bool>) -> Vec<tokio::task::JoinHandle<()>> {
    // A crash during an update leaves the source marked as syncing.
    let recover = every(app, "recover", Duration::from_secs(600), stop.clone(), |app| async move {
        let mut tx = db::system(&app.pool).await?;
        sqlx::query("UPDATE knowledge_sources SET status = 'queued' WHERE status = 'syncing' AND COALESCE(last_synced_at, created_at) < now() - interval '2 hours'").execute(&mut *tx).await?;
        Ok(tx.commit().await?)
    });
    vec![
        recover,
        every(app, "webhooks", Duration::from_secs(5), stop.clone(), |app| async move { while integrations::deliver_next(&app).await? {} Ok(()) }),
        every(app, "reservations", Duration::from_secs(60), stop.clone(), |app| async move { budgets::expire(&app).await.map(drop) }),
        every(app, "knowledge", Duration::from_secs(20), stop.clone(), |app| async move { while knowledge::sync_next(&app).await? {} Ok(()) }),
        every(app, "embeddings", Duration::from_secs(20), stop.clone(), |app| async move { while knowledge::embed_next(&app).await? {} Ok(()) }),
        every(app, "providers", Duration::from_secs(60), stop.clone(), |app| async move { check_providers(&app).await }),
        every(app, "maintenance", Duration::from_secs(3600), stop, |app| async move { maintain(&app).await }),
    ]
}
