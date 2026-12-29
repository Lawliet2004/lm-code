//! Joining an organization and keeping its policy, events and usage current.

use super::client::{send, server_url, Client, Failure, Session};
use super::managed::{Loaded, ManagedFile};
use super::state::{Enrollment, State};
use super::Marker;
use lmcode_enterprise_core::bundle::{
    follow_rotation, Endorsement, Expectation, SignedBundle, TrustedKey,
};
use reqwest::Method;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

const DELIVERY_INTERVAL: Duration = Duration::from_secs(30);
/// Policy is checked on every tenth delivery, so every five minutes.
const POLICY_EVERY: u32 = 10;
const BATCH: u32 = 200;

fn with<T>(
    state: &Mutex<State>,
    run: impl FnOnce(&State) -> Result<T, String>,
) -> Result<T, String> {
    run(&state.lock().unwrap_or_else(PoisonError::into_inner))
}

/// What the organization sees in its device list.
fn device(known: Option<String>, managed: bool) -> Value {
    let name = ["COMPUTERNAME", "HOSTNAME"]
        .iter()
        .find_map(|name| std::env::var(name).ok())
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "Computer".into());
    let mut device = json!({
        "name": name,
        "platform": std::env::consts::OS,
        "appVersion": env!("CARGO_PKG_VERSION"),
        "osManaged": managed,
    });
    if let Some(id) = known {
        device["id"] = id.into();
    }
    device
}

/// Exchange a sign-in for a session, check the first policy and store both.
/// Nothing is stored unless every step worked.
pub async fn join(
    server: &str,
    mut grant: Value,
    vault: Arc<crate::vault::Vault>,
    data_dir: &Path,
    managed: Option<&ManagedFile>,
) -> Result<Marker, String> {
    let path = data_dir.join("enterprise.sqlite");
    let url = server_url(server)?;
    let known = State::open_existing(&path)?
        .map(|state| state.enrollments())
        .transpose()?
        .unwrap_or_default()
        .into_iter()
        .find(|item| server_url(&item.server_url).ok().as_ref() == Some(&url) && !item.revoked);
    grant["device"] = device(known.map(|item| item.device_id), managed.is_some());
    let answer = send(&url, Method::POST, "v1/auth/token", None, Some(&grant))
        .await
        .map_err(|error| error.to_string())?;
    let unknown = "The server sent an answer LM Code cannot read.";
    let field = |pointer: &str| {
        let value = answer.pointer(pointer).and_then(Value::as_str);
        value.map(str::to_string).ok_or(unknown)
    };
    let session: Session = serde_json::from_value(answer["tokens"].clone()).map_err(|_| unknown)?;
    let mut trusted_keys: Vec<TrustedKey> =
        serde_json::from_value(answer["policyKeys"].clone()).map_err(|_| unknown)?;
    let mut item = Enrollment {
        organization_id: field("/organization/id")?,
        organization_name: field("/organization/name")?,
        server_url: url.to_string(),
        user_id: field("/user/id")?,
        user_name: field("/user/name")?,
        user_email: field("/user/email")?,
        device_id: field("/deviceId")?,
        trusted_keys: Vec::new(),
        bundle: None,
        revision: 0,
        last_sync_at: 0,
        last_error: None,
        revoked: false,
    };
    if let Some(file) = managed {
        if file.organization_id != item.organization_id {
            return Err("This device is managed by another organization.".into());
        }
        // The administrator's file decides which keys are genuine.
        trusted_keys = file.trusted_keys.clone();
    }
    item.trusted_keys = trusted_keys;
    let client = Client::new(server, &item.organization_id, vault)?;
    client.keep(session).await?;
    let answer = client.get("v1/policy/bundle").await;
    let accepted = answer
        .map_err(|error| error.to_string())
        .and_then(|answer| accept(&mut item, &answer, super::now()));
    if let Err(error) = accepted {
        let _ = client.forget().await;
        return Err(error);
    }
    let state = State::open(&path)?;
    state.save(&item)?;
    state.set_meta("active", Some(&item.organization_id))?;
    Ok(Marker {
        organization_id: item.organization_id,
        organization_name: item.organization_name,
    })
}

/// Take over a policy after checking who signed it, for whom, and that it is
/// not older than the one in use.
fn accept(item: &mut Enrollment, answer: &Value, now: i64) -> Result<(), String> {
    let unknown = |_| "The server sent a policy LM Code cannot read.".to_string();
    let bundle: SignedBundle = serde_json::from_value(answer["bundle"].clone()).map_err(unknown)?;
    let endorsements: Vec<Endorsement> =
        serde_json::from_value(answer["endorsements"].clone()).unwrap_or_default();
    let mut keys = item.trusted_keys.clone();
    follow_rotation(&mut keys, &endorsements);
    let expect = Expectation {
        organization_id: &item.organization_id,
        user_id: Some(&item.user_id),
        device_id: Some(&item.device_id),
        min_revision: item.revision,
        now,
    };
    let payload = bundle
        .open(&keys, expect)
        .map_err(|error| error.message().to_string())?;
    if payload.expires_at <= now {
        return Err("The server sent an expired policy. Check this computer's clock.".into());
    }
    item.trusted_keys = keys;
    item.organization_name = payload.organization_name;
    item.revision = payload.revision;
    item.bundle = Some(bundle);
    item.last_sync_at = now;
    item.last_error = None;
    Ok(())
}

/// Fetch the current policy. On any failure the stored policy stays in force
/// until it is too old. Only a revocation takes effect at once.
pub async fn refresh(client: &Client, state: &Mutex<State>) -> Result<(), Failure> {
    let stored = with(state, State::active).map_err(Failure::Offline)?;
    let Some(mut item) = stored else {
        return Ok(());
    };
    let result = match client.get("v1/policy/bundle").await {
        Ok(answer) => accept(&mut item, &answer, super::now()).map_err(Failure::Offline),
        Err(error) => Err(error),
    };
    if let Err(error) = &result {
        item.last_error = Some(error.to_string());
        item.revoked = *error == Failure::Revoked;
    }
    with(state, |state| {
        // The user may have left while the request was running.
        let current = state.active()?.map(|now| now.organization_id);
        if current.as_ref() != Some(&item.organization_id) {
            return Ok(());
        }
        state.set_meta("clock", Some(&super::now().to_string()))?;
        state.save(&item)
    })
    .map_err(Failure::Offline)?;
    if result.is_ok() || matches!(result, Err(Failure::Offline(_))) {
        // Best effort: the administrator sees which devices are behind.
        let status = json!({
            "revision": item.revision,
            "status": if result.is_ok() { "applied" } else { "failed" },
            "error": item.last_error,
            "appVersion": env!("CARGO_PKG_VERSION"),
        });
        let _ = client.post("v1/policy/status", &status).await;
    }
    if matches!(result, Err(Failure::Revoked)) {
        let _ = client.forget().await;
    }
    result
}

/// Upload waiting events and usage, oldest first. An item leaves the queue
/// only after the server answered. The server ignores repeated ones.
pub async fn deliver(client: &Client, state: &Mutex<State>, id: &str) -> Result<(), Failure> {
    loop {
        let (events, backlog) = with(state, |state| {
            Ok((state.waiting(id, BATCH)?, state.backlog(id)?.0))
        })
        .map_err(Failure::Offline)?;
        let Some(last) = events.last().map(|(sequence, _)| *sequence) else {
            break;
        };
        let remaining = backlog - events.len() as i64;
        let events: Vec<Value> = events.into_iter().map(|(_, event)| event).collect();
        let body = json!({"events": events, "backlog": remaining});
        client.post("v1/audit/ingest", &body).await?;
        with(state, |state| state.delivered(id, last)).map_err(Failure::Offline)?;
    }
    loop {
        let waiting =
            with(state, |state| state.waiting_usage(id, BATCH)).map_err(Failure::Offline)?;
        if waiting.is_empty() {
            return Ok(());
        }
        let (ids, records): (Vec<String>, Vec<Value>) = waiting.into_iter().unzip();
        match client
            .post("v1/usage/report", &records.clone().into())
            .await
        {
            Ok(_) => {}
            // One unusable record must not hold back the others.
            Err(Failure::Refused { status: 400, .. }) => {
                for record in records {
                    match client.post("v1/usage/report", &json!([record])).await {
                        Ok(_) => {}
                        Err(Failure::Refused {
                            status: 400,
                            message,
                            ..
                        }) => {
                            eprintln!(
                                "The organization's server refused a usage record: {message}"
                            );
                        }
                        Err(error) => return Err(error),
                    }
                }
            }
            Err(error) => return Err(error),
        }
        with(state, |state| state.usage_delivered(&ids)).map_err(Failure::Offline)?;
    }
}

/// Run one full synchronization and apply its result.
pub async fn run(app: &crate::AppState) -> Result<(), String> {
    let Some((client, state, id)) = super::current().and_then(|snapshot| {
        Some((
            snapshot.client.clone()?,
            snapshot.state.clone()?,
            snapshot.organization_id.clone(),
        ))
    }) else {
        return Err("Sign in to your organization first.".into());
    };
    let policy = refresh(&client, &state).await;
    reload(app)?;
    policy.map_err(|error| error.to_string())?;
    deliver(&client, &state, &id)
        .await
        .map_err(|error| error.to_string())
}

/// Read the stored organization again and apply it.
pub fn reload(app: &crate::AppState) -> Result<(), String> {
    let store = app.database()?;
    super::initialize(&app.data_dir, &store, &app.vault);
    Ok(())
}

pub fn start(app: tauri::AppHandle) {
    use tauri::Manager;
    super::prompt::attach(app.clone());
    tauri::async_runtime::spawn(async move {
        let mut round = 0u32;
        loop {
            let links = super::current().and_then(|now| {
                Some((
                    now.client.clone()?,
                    now.state.clone()?,
                    now.organization_id.clone(),
                ))
            });
            let Some((client, state, id)) = links else {
                // Personal use has no timer at all.
                round = 0;
                super::CHANGED.notified().await;
                continue;
            };
            let app = app.state::<crate::AppState>();
            if round.is_multiple_of(POLICY_EVERY) {
                let _ = refresh(&client, &state).await;
                if let Err(error) = reload(&app) {
                    eprintln!("Could not apply the organization's policy: {error}");
                }
                if let Some(snapshot) = super::current() {
                    let _ = super::library::refresh(&snapshot).await;
                }
                super::prompt::changed();
            }
            let _ = deliver(&client, &state, &id).await;
            round = round.wrapping_add(1);
            tokio::time::sleep(DELIVERY_INTERVAL).await;
        }
    });
}

/// The administrator's file, when this device has one.
pub fn managed_file() -> Result<Option<Box<ManagedFile>>, String> {
    match super::managed::load() {
        Loaded::Absent => Ok(None),
        Loaded::Present { file, .. } => Ok(Some(file)),
        Loaded::Broken(message) => Err(message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::enterprise::{assemble, Condition};
    use lmcode_enterprise_core::audit::{AuditEvent, Category};

    /// Runs against a real server. `LMCODE_E2E` holds its address, the
    /// organization and three setup codes, separated by spaces.
    #[tokio::test]
    #[ignore = "needs a running enterprise server; see docs/ENTERPRISE_TEST_REPORT.md"]
    async fn a_device_joins_synchronizes_and_survives_an_outage() {
        let setup = std::env::var("LMCODE_E2E").expect("LMCODE_E2E");
        let [server, organization, code] = setup.split(' ').collect::<Vec<_>>()[..] else {
            panic!("LMCODE_E2E needs a server, an organization and a code");
        };
        let folder = tempfile::tempdir().unwrap();
        let vault = Arc::new(crate::vault::Vault::new(folder.path().join("vault")));
        let grant =
            |code: &str| json!({"grantType":"setup_code","organization":organization,"code":code});
        let wrong = join(
            server,
            grant("WRONG-CODE"),
            vault.clone(),
            folder.path(),
            None,
        )
        .await;
        assert!(wrong.is_err());
        assert!(!folder.path().join("enterprise.sqlite").exists());

        let marker = join(server, grant(code), vault.clone(), folder.path(), None)
            .await
            .unwrap();
        let id = marker.organization_id.clone();
        let state = Mutex::new(State::open(&folder.path().join("enterprise.sqlite")).unwrap());
        let stored = || with(&state, State::active);
        let now = crate::enterprise::now();
        let snapshot = assemble(Loaded::Absent, Some(marker), stored(), now).unwrap();
        assert_eq!(snapshot.condition, Condition::Current);

        // A second start has only what was stored.
        let client = Client::new(server, &id, vault.clone()).unwrap();
        refresh(&client, &state).await.unwrap();
        for _ in 0..3 {
            let event =
                AuditEvent::new(Category::ToolExecution, "tool.run").target("tool:shell_run");
            with(&state, |state| state.record(&id, event)).unwrap();
        }
        let usage = json!({"requestId":"e2e-1","occurredAt":chrono::Utc::now(),"path":"chat","provider":"local",
            "model":"test","tokens":{"input":10,"output":5},"tokenBasis":"reported","toolCalls":0,"latencyMs":5,"failed":false});
        with(&state, |state| {
            state.queue_usage(&id, "bad", &json!({"requestId":""}))?;
            state.queue_usage(&id, "e2e-1", &usage)
        })
        .unwrap();
        deliver(&client, &state, &id).await.unwrap();
        assert_eq!(with(&state, |state| state.backlog(&id)).unwrap(), (0, 0));
        assert!(with(&state, |state| state.waiting_usage(&id, 5))
            .unwrap()
            .is_empty());

        // The access token is refreshed once it is refused.
        let before = client.access(None).await.unwrap();
        assert_ne!(client.access(Some(&before)).await.unwrap(), before);
        assert!(client.get("v1/me").await.is_ok());

        // An unreachable server changes nothing about the rules.
        let away = Client::new("http://127.0.0.1:9", &id, vault).unwrap();
        assert!(matches!(
            refresh(&away, &state).await,
            Err(Failure::Offline(_))
        ));
        let item = stored().unwrap().unwrap();
        assert!(item.last_error.is_some() && !item.revoked && item.bundle.is_some());
    }
}
