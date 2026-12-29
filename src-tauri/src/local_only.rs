//! Policy for operations that require local inference or execution, including
//! account subscriptions and Daytona. Explicitly selected custom API providers
//! use their validated endpoint instead. OpenAI-compatible loopback is local.

pub fn inference_allowed(base_url: &str) -> Result<(), String> {
    if crate::providers::is_loopback_base_url(base_url) {
        Ok(())
    } else {
        Err("Connect subscriptions through Connected agents. The legacy subscription endpoint was not called.".into())
    }
}

pub fn cloud_execution_allowed() -> Result<(), String> {
    Err("Cloud execution is unavailable. Historical cloud records stay readable; this call was not sent.".into())
}

/// Offline mode blocks external retrieval. It does not claim that shell or
/// unknown-network MCP is network-isolated unless a sandbox actually exists.
pub fn retrieval_allowed(offline: bool) -> bool {
    !offline
}

#[tauri::command(async)]
pub fn get_offline_mode(state: tauri::State<'_, crate::AppState>) -> Result<bool, String> {
    state.database()?.setting("offline_mode")
}
#[tauri::command]
pub async fn set_offline_mode(
    state: tauri::State<'_, crate::AppState>,
    enabled: bool,
) -> Result<(), String> {
    let _guard = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the active operation before changing retrieval permissions.")?;
    state.database()?.save_setting("offline_mode", &enabled)
}

pub fn execution_isolation_label(sandbox_enforced: bool) -> &'static str {
    if sandbox_enforced {
        "sandboxed"
    } else {
        "unsandboxed"
    }
}

pub fn offline_capability_claim(offline: bool, sandbox_enforced: bool) -> &'static str {
    if offline && sandbox_enforced {
        "Offline. External retrieval is disabled. Local execution is sandboxed."
    } else if offline {
        "Offline. External retrieval is disabled. Local shell and MCP are not network-isolated."
    } else if sandbox_enforced {
        "Local execution is sandboxed."
    } else {
        "Local execution is unsandboxed."
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loopback_openai_wire_is_local_and_remote_hosts_are_rejected() {
        assert!(inference_allowed("http://127.0.0.1:8080").is_ok());
        assert!(inference_allowed("http://localhost:1919/v1").is_ok());
        let remote = inference_allowed("https://api.openai.com/v1").unwrap_err();
        assert!(remote.contains("Connected agents"));
        assert!(remote.contains("was not called"));
        assert!(cloud_execution_allowed().is_err());
    }

    #[test]
    fn offline_disables_retrieval_without_claiming_a_sandbox() {
        assert!(!retrieval_allowed(true));
        assert!(retrieval_allowed(false));
        assert_eq!(execution_isolation_label(false), "unsandboxed");
        let claim = offline_capability_claim(true, false);
        assert!(claim.contains("not network-isolated"));
        assert!(!claim.contains("sandboxed local shell"));
    }
}
