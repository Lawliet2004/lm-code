//! Commands for the organization pages in Settings.

use super::client::{send, server_url, Failure};
use super::{guard, library, prompt, sign_in, sync, Condition, Marker, Snapshot, MARKER};
use crate::AppState;
use lmcode_enterprise_core::audit::{AuditEvent, Category, Outcome};
use lmcode_enterprise_core::dlp::Action;
use lmcode_enterprise_core::policy::ToolCategory;
use reqwest::Method;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::{Arc, LazyLock};
use tauri::State;

type R<T> = Result<T, String>;

const PERSONAL: &str = "This device does not belong to an organization.";

/// One sign-in at a time. Sending a value cancels the one that is running.
static SIGN_IN: LazyLock<tokio::sync::watch::Sender<bool>> =
    LazyLock::new(|| tokio::sync::watch::channel(false).0);

fn managed() -> R<Arc<Snapshot>> {
    super::current().ok_or_else(|| PERSONAL.into())
}

/// Everything the pages show about this device. Personal use answers without
/// reading anything but the managed file's location.
#[tauri::command]
pub async fn enterprise_status() -> R<Value> {
    let Some(snapshot) = super::current() else {
        return Ok(json!({"managed": false}));
    };
    let file = sync::managed_file();
    let signed_in = match &snapshot.client {
        Some(client) => client.signed_in().await,
        None => false,
    };
    let rules = snapshot.rules(None);
    let stored = snapshot.with_state(|state| {
        let active = state.active()?;
        let id = &snapshot.organization_id;
        let list = state.enrollments()?;
        Ok((
            active,
            list,
            state.backlog(id)?,
            state.conversations(id)?.len(),
            state.meta("blockedRequest")?,
        ))
    });
    let (active, list, (waiting, dropped), conversations, request) =
        stored.unwrap_or((None, Vec::new(), (0, 0), 0, None));
    Ok(json!({
        "managed": true,
        "organization": {"id": snapshot.organization_id, "name": snapshot.organization_name},
        "condition": snapshot.condition,
        "revision": snapshot.revision,
        "validUntil": (snapshot.valid_until != i64::MAX).then_some(snapshot.valid_until),
        "expired": rules.expired,
        "warning": snapshot.warning,
        "deviceManaged": !matches!(file, Ok(None)),
        "server": active.as_ref().map(|item| item.server_url.clone())
            .or(file.ok().flatten().and_then(|file| file.server_url)),
        "signedIn": signed_in,
        "user": active.as_ref().map(|item| json!({"id": item.user_id, "name": item.user_name, "email": item.user_email})),
        "deviceId": active.as_ref().map(|item| item.device_id.clone()),
        "lastSyncAt": active.as_ref().map(|item| item.last_sync_at).filter(|at| *at > 0),
        "lastError": active.and_then(|item| item.last_error),
        "waitingEvents": waiting,
        "droppedEvents": dropped,
        "conversations": conversations,
        "canLeave": can_leave(&snapshot).is_ok(),
        "organizations": list.iter().map(|item| json!({"id": item.organization_id, "name": item.organization_name})).collect::<Vec<_>>(),
        "blockedRequest": request.and_then(|text| serde_json::from_str::<Value>(&text).ok()),
        "limits": limits(&snapshot, None),
    }))
}

/// What the policy restricts, in words, for lock labels across the app.
fn limits(snapshot: &Snapshot, workspace: Option<&str>) -> Value {
    let rules = snapshot.rules(workspace);
    let policy = &rules.policy;
    let mut tools = serde_json::Map::new();
    for category in ToolCategory::ALL {
        let decision = policy.category(category);
        if !decision.allowed() {
            let name = serde_json::to_value(category).unwrap_or_default();
            tools.insert(
                name.as_str().unwrap_or_default().to_string(),
                json!({"effect": decision.effect, "message": decision.explain()}),
            );
        }
    }
    let agents = |list: fn(&lmcode_enterprise_core::PolicyDocument) -> bool| {
        policy.layers.iter().any(|layer| list(&layer.document))
    };
    json!({
        "tools": tools,
        "access": policy.access_ceiling(),
        "agentMode": policy.approval_ceiling(),
        "agents": agents(|doc| doc.agents.allowed.is_some() || !doc.agents.blocked.is_empty()),
        "providers": agents(|doc| doc.providers != Default::default() || doc.models != Default::default()),
        "contentInspection": !rules.scanner.is_idle(),
        "audit": policy.audit_required(),
    })
}

/// The complete rules in force for a folder, with the policy each comes from.
#[tauri::command]
pub async fn enterprise_policy(workspace: Option<String>) -> R<Value> {
    let snapshot = managed()?;
    let rules = snapshot.rules(workspace.as_deref());
    Ok(json!({
        "layers": rules.policy.layers,
        "projects": rules.projects,
        "expired": rules.expired,
        "limits": limits(&snapshot, workspace.as_deref()),
    }))
}

/// Which sign-in methods an organization offers.
#[tauri::command]
pub async fn enterprise_sign_in_options(server: String, organization: String) -> R<Value> {
    let url = server_url(&server)?;
    let query =
        reqwest::Url::parse_with_params("http://x/", [("organization", organization.trim())])
            .map_err(|error| error.to_string())?;
    let path = format!("v1/auth/options?{}", query.query().unwrap_or_default());
    send(&url, Method::GET, &path, None, None)
        .await
        .map_err(|error| error.to_string())
}

/// Join with a setup code, or through the company's sign-in page.
#[tauri::command]
pub async fn enterprise_sign_in(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    server: String,
    organization: String,
    connection: Option<String>,
    code: Option<String>,
) -> R<()> {
    let file = sync::managed_file()?;
    let organization = organization.trim();
    let grant = match (connection, code) {
        (Some(connection), None) => {
            SIGN_IN.send_replace(false);
            let cancel = SIGN_IN.subscribe();
            sign_in::browser(&app, &server, organization, &connection, cancel).await?
        }
        (None, Some(code)) => {
            json!({"grantType": "setup_code", "organization": organization, "code": code.trim()})
        }
        _ => return Err("Choose how to sign in.".into()),
    };
    let marker = sync::join(
        &server,
        grant,
        state.vault.clone(),
        &state.data_dir,
        file.as_deref(),
    )
    .await?;
    // The marker is what keeps the device managed if the other data is lost.
    state.database()?.save_setting(MARKER, &Some(marker))?;
    if let Some(client) = super::current().and_then(|now| now.client.clone()) {
        client.reset().await;
    }
    sync::reload(&state)?;
    prompt::changed();
    if let Some(snapshot) = super::current() {
        // Shared resources are a convenience, so a failure is not an error.
        let _ = library::refresh(&snapshot).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn enterprise_cancel_sign_in() {
    SIGN_IN.send_replace(true);
}

#[tauri::command]
pub async fn enterprise_sync(state: State<'_, AppState>) -> R<()> {
    let result = sync::run(&state).await;
    if result.is_ok() {
        if let Some(snapshot) = super::current() {
            let _ = library::refresh(&snapshot).await;
        }
    }
    prompt::changed();
    result
}

/// End the session. The policy stays in force on this device.
#[tauri::command]
pub async fn enterprise_sign_out() -> R<()> {
    let snapshot = managed()?;
    let client = snapshot.client.clone().ok_or("You are not signed in.")?;
    // The server ends the session itself when it cannot be reached now.
    let _ = client.post("v1/auth/sign-out", &json!({})).await;
    client.forget().await?;
    prompt::changed();
    Ok(())
}

/// Leaving is the only way back to personal use, and it is never automatic.
fn can_leave(snapshot: &Snapshot) -> R<()> {
    if !matches!(sync::managed_file(), Ok(None)) {
        return Err(
            "An administrator manages this device, so you cannot leave the organization here."
                .into(),
        );
    }
    match &snapshot.condition {
        Condition::Revoked => Ok(()),
        Condition::Blocked(_) => {
            Err("Sign in again first. LM Code cannot read the organization's policy, so it does not know whether you may leave.".into())
        }
        Condition::Current if snapshot.rules(None).policy.allow_leave() => Ok(()),
        Condition::Current => {
            Err("Your organization does not allow leaving on this device. Contact your administrator.".into())
        }
    }
}

/// Leave the organization. Its conversations are deleted, because personal
/// use would no longer protect what they contain.
#[tauri::command]
pub async fn enterprise_leave(state: State<'_, AppState>) -> R<()> {
    let snapshot = managed()?;
    can_leave(&snapshot)?;
    let id = snapshot.organization_id.clone();
    if let (Some(client), Some(stored)) = (&snapshot.client, &snapshot.state) {
        let delivered = sync::deliver(client, stored, &id).await;
        let required = snapshot.rules(None).policy.audit_required();
        if required && snapshot.condition != Condition::Revoked {
            delivered.map_err(|error| {
                format!("Your organization requires activity records, and some were not delivered yet. {error}")
            })?;
        }
        let _ = client.post("v1/auth/sign-out", &json!({})).await;
        client.forget().await?;
    }
    {
        let store = state.database()?;
        let conversations = snapshot.with_state(|state| state.conversations(&id))?;
        store.delete_conversations(&conversations)?;
        let next = snapshot.with_state(|state| {
            state.remove(&id)?;
            let next = state.enrollments()?.into_iter().next();
            if let Some(next) = &next {
                state.set_meta("active", Some(&next.organization_id))?;
            }
            Ok(next)
        })?;
        let marker = next.map(|item| Marker {
            organization_id: item.organization_id,
            organization_name: item.organization_name,
        });
        store.save_setting(MARKER, &marker)?;
    }
    sync::reload(&state)?;
    prompt::changed();
    Ok(())
}

/// Use another organization this device already belongs to.
#[tauri::command]
pub async fn enterprise_switch(state: State<'_, AppState>, id: String) -> R<()> {
    let snapshot = managed()?;
    if !matches!(sync::managed_file(), Ok(None)) {
        return Err(
            "An administrator manages this device, so its organization cannot change.".into(),
        );
    }
    let item = snapshot.with_state(|state| {
        let found = state
            .enrollments()?
            .into_iter()
            .find(|item| item.organization_id == id);
        let found = found.ok_or("This device does not belong to that organization.")?;
        state.set_meta("active", Some(&found.organization_id))?;
        Ok(found)
    })?;
    let marker = Marker {
        organization_id: item.organization_id,
        organization_name: item.organization_name,
    };
    state.database()?.save_setting(MARKER, &Some(marker))?;
    sync::reload(&state)?;
    prompt::changed();
    Ok(())
}

/// Answer a question from `prompt::confirm`.
#[tauri::command]
pub async fn enterprise_answer(id: String, allow: bool) -> R<()> {
    prompt::resolve(&id, allow)
}

/// Ask an administrator to approve content that was held back.
#[tauri::command]
pub async fn enterprise_request_approval(reason: String) -> R<()> {
    let snapshot = managed()?;
    let client = snapshot
        .client
        .clone()
        .ok_or("Sign in to your organization first.")?;
    let request = snapshot
        .with_state(|state| state.meta("blockedRequest"))?
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .ok_or("There is nothing to approve.")?;
    let body = json!({"kind": "dlp", "fingerprint": request["fingerprint"], "summary": request["summary"], "reason": reason});
    client
        .post("v1/approvals", &body)
        .await
        .map_err(|error| error.to_string())?;
    snapshot.with_state(|state| state.set_meta("blockedRequest", None))?;
    prompt::changed();
    Ok(())
}

/// Only the organization's own API, and never the sign-in calls, whose
/// answers contain tokens.
fn api_path(path: &str) -> R<&str> {
    let plain = path.split('?').next().unwrap_or_default();
    let inside = plain
        .strip_prefix("/v1/")
        .is_some_and(|rest| !rest.starts_with("auth/"));
    let clean = !plain.contains("..") && !plain.contains("//") && !plain.contains(['\\', '%']);
    if inside && clean && !path.contains('#') {
        Ok(path.trim_start_matches('/'))
    } else {
        Err("This request is not allowed.".into())
    }
}

/// A request from the organization pages. The server checks what this user
/// may see and change.
#[tauri::command]
pub async fn enterprise_request(method: String, path: String, body: Option<Value>) -> R<Value> {
    let snapshot = managed()?;
    let path = api_path(&path)?;
    let method = match method.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PUT" => Method::PUT,
        "PATCH" => Method::PATCH,
        "DELETE" => Method::DELETE,
        _ => return Err("This request is not allowed.".into()),
    };
    let client = snapshot
        .client
        .clone()
        .ok_or("Sign in to your organization first.")?;
    match client.call(method, path, body.as_ref()).await {
        Ok(answer) => Ok(json!({"ok": answer})),
        Err(error) => {
            let code = match &error {
                Failure::Refused { code, .. } => code.as_str(),
                Failure::Offline(_) => "offline",
                Failure::SignedOut => "signed_out",
                Failure::Revoked => "access_revoked",
            };
            Ok(json!({"error": {"code": code, "message": error.to_string()}}))
        }
    }
}

#[tauri::command]
pub async fn enterprise_resources() -> R<Vec<library::Resource>> {
    Ok(library::resources())
}

/// Install with the permissions the user saw, or remove with `None`.
#[tauri::command]
pub async fn enterprise_install_resource(id: String, accepted: Option<Vec<String>>) -> R<()> {
    let snapshot = managed()?;
    guard::feature(ToolCategory::Skill)?;
    uuid::Uuid::parse_str(&id).map_err(|_| "Unknown resource.")?;
    library::install(&snapshot, &id, accepted.as_deref()).await?;
    prompt::changed();
    Ok(())
}

/// Create the files of a project template in a folder. Existing files stay.
#[tauri::command]
pub async fn enterprise_apply_template(id: String, root: String) -> R<Vec<String>> {
    let item = library::resources()
        .into_iter()
        .find(|item| item.id == id && item.kind == "projectTemplate")
        .ok_or("Install this template first.")?;
    let files: Vec<(String, String)> = item.content["files"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|file| {
            Some((
                file["path"].as_str()?.to_string(),
                file["text"].as_str()?.to_string(),
            ))
        })
        .collect();
    for (path, _) in &files {
        let args = json!({"root": root, "path": path});
        guard::command("editor_save", &args)?;
    }
    tokio::task::spawn_blocking(move || write_new(Path::new(&root), files))
        .await
        .map_err(|error| error.to_string())?
}

/// The folder handle keeps every path inside the folder, links included.
fn write_new(root: &Path, files: Vec<(String, String)>) -> R<Vec<String>> {
    use std::io::Write;
    let folder = cap_std::fs::Dir::open_ambient_dir(root, cap_std::ambient_authority())
        .map_err(|_| "Choose a project folder first.")?;
    let taken: Vec<&str> = files
        .iter()
        .map(|(path, _)| path.as_str())
        .filter(|path| folder.symlink_metadata(path).is_ok())
        .collect();
    if !taken.is_empty() {
        return Err(format!(
            "Nothing was created, because these files already exist: {}.",
            taken.join(", ")
        ));
    }
    let mut created = Vec::new();
    for (path, text) in files {
        if let Some(parent) = Path::new(&path)
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            folder
                .create_dir_all(parent)
                .map_err(|error| error.to_string())?;
        }
        let mut options = cap_std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        let mut file = folder
            .open_with(&path, &options)
            .map_err(|error| format!("{path}: {error}"))?;
        file.write_all(text.as_bytes())
            .map_err(|error| format!("{path}: {error}"))?;
        created.push(path);
    }
    Ok(created)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareInput {
    conversation_id: String,
    /// The messages the user picked, in order. Tool results are included
    /// only if their own message was picked.
    message_ids: Vec<String>,
    title: String,
    audience: Vec<String>,
    project_id: Option<String>,
    expires_in_days: Option<u32>,
    #[serde(default)]
    confirmed: bool,
}

/// Share a copy of chosen messages. Later messages are not shared.
#[tauri::command]
pub async fn enterprise_share(state: State<'_, AppState>, input: ShareInput) -> R<Value> {
    let snapshot = managed()?;
    let client = snapshot
        .client
        .clone()
        .ok_or("Sign in to your organization first.")?;
    let (messages, workspace) = {
        let store = state.database()?;
        let workspace = crate::workspace_ui::task_workspace(&store, &input.conversation_id)?;
        (store.messages(&input.conversation_id)?, workspace)
    };
    let messages: Vec<Value> = messages
        .into_iter()
        .filter(|message| input.message_ids.contains(&message.id))
        .filter_map(|message| {
            let role = match message.role.as_str() {
                "user" => "user",
                "assistant" => "assistant",
                "tool" => "tool",
                _ => return None,
            };
            Some(json!({"role": role, "text": message.content}))
        })
        .collect();
    if messages.is_empty() {
        return Err("Choose at least one message to share.".into());
    }
    let rules = snapshot.rules(workspace.as_deref());
    let mut decision = rules.policy.category(ToolCategory::WorkspaceExport);
    let report = rules.scanner.scan_json(&mut json!([input.title, messages]));
    let stopped = matches!(report.action, Action::Block | Action::RequireApproval);
    if decision.denied() || stopped {
        let event = AuditEvent::new(Category::Dlp, "share.blocked")
            .correlation(Some(input.conversation_id.clone()))
            .outcome(Outcome::Denied);
        snapshot.record_once(if stopped {
            event
        } else {
            event.decided_by(&decision)
        });
        if decision.denied() {
            decision.reasons.truncate(1);
            return Err(decision.explain());
        }
        return Err(format!(
            "This contains {}. Your organization does not allow sharing it.",
            report.describe()
        ));
    }
    let level = snapshot.with_state(|state| state.conversation(&input.conversation_id))?;
    let body = json!({
        "title": input.title,
        "payload": {"kind": "conversation", "messages": messages},
        "audience": input.audience,
        "projectId": input.project_id,
        "expiresInDays": input.expires_in_days,
        "classification": level.map(|(_, level)| level),
        "confirmed": input.confirmed,
    });
    match client.post("v1/shares", &body).await {
        Ok(answer) => Ok(json!({"ok": answer})),
        Err(Failure::Refused { message, rule, .. }) => {
            // A warning can be confirmed. Other refusals cannot.
            Ok(json!({"error": {"message": message, "confirm": rule == "dlp.confirm"}}))
        }
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::enterprise::testing::Managed;

    #[test]
    fn pages_reach_only_the_organizations_own_api() {
        assert_eq!(api_path("/v1/members?limit=5"), Ok("v1/members?limit=5"));
        for path in [
            "/v1/auth/token",
            "/scim/v2/Users",
            "/v1/../metrics",
            "//evil.test/v1/",
            "https://evil.test/v1/",
            "/v1/%2e%2e/x",
            "/v1/me#x",
            "",
        ] {
            assert!(api_path(path).is_err(), "{path}");
        }
    }

    #[test]
    fn lock_labels_name_the_policy() {
        let _policy = Managed::with(
            json!({"schema":"lmcode.policy/1","tools":{"categories":{"terminal":"deny"},"maxAccessMode":"ask"}}),
        );
        let limits = limits(&super::super::current().unwrap(), None);
        assert_eq!(limits["tools"]["terminal"]["effect"], "deny");
        assert!(limits["tools"]["terminal"]["message"]
            .as_str()
            .unwrap()
            .contains("Managed by your organization"));
        assert!(limits["tools"].get("shell").is_none());
        assert_eq!(limits["access"], "ask");
        assert_eq!(limits["providers"], false);
    }

    #[test]
    fn a_template_never_replaces_or_escapes() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("project");
        std::fs::create_dir(&root).unwrap();
        let files = |path: &str| {
            vec![
                ("docs/a.md".to_string(), "a".to_string()),
                (path.to_string(), "b".to_string()),
            ]
        };
        assert!(write_new(&root, files("../outside.txt")).is_err());
        assert!(!folder.path().join("outside.txt").exists());
        std::fs::remove_dir_all(root.join("docs")).ok();
        std::fs::write(root.join("README.md"), "mine").unwrap();
        assert!(write_new(&root, files("README.md")).is_err());
        assert_eq!(
            std::fs::read_to_string(root.join("README.md")).unwrap(),
            "mine"
        );
        assert!(!root.join("docs").exists());
        assert_eq!(write_new(&root, files("src/b.txt")).unwrap().len(), 2);
    }

    #[tokio::test]
    async fn personal_use_has_no_organization_data() {
        assert_eq!(
            enterprise_status().await.unwrap(),
            json!({"managed": false})
        );
        assert!(enterprise_request("GET".into(), "/v1/me".into(), None)
            .await
            .is_err());
        assert!(enterprise_policy(None).await.is_err());
    }
}
