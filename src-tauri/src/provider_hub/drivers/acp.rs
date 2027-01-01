//! Explicitly configured, already authenticated ACP v1 stdio agents.
use crate::provider_hub::commands::AgentCommand;
use super::{
    antigravity::{parse_acp_session_setup, acp_commands, run_acp_turn},
    cli_agents::{session_meta, wants_sign_in},
    native::Rpc,
};
use crate::provider_hub::{process::{non_empty_str, resolve_binary}, registry::*, types::*};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};

pub struct AcpDriver;

impl ProviderDriver for AcpDriver {
    fn kind(&self) -> ProviderDriverKind {
        ProviderDriverKind::Acp
    }

    fn descriptor(&self) -> DriverDescriptor {
        let field =
            |key: &str, label: &str, control: &str, description: &str| DriverFieldDescriptor {
                key: key.into(),
                label: label.into(),
                control: control.into(),
                description: description.into(),
                placeholder: String::new(),
                options: vec![],
            };
        DriverDescriptor {
            kind: self.kind(), display_name: "Custom ACP".into(),
            short_description: "Local ACP agent over standard input and output".into(),
            protocol_label: "ACP".into(), default_binary: String::new(), default_home_dir: String::new(),
            supports_multiple_instances: true, supports_shadow_home: false, supports_in_app_auth: false, featured: false,
            safety_note: "Only use trusted executables. Discovery starts the agent under your OS account. Sign in with its CLI first. The agent controls its own sandbox.".into(),
            runtime_fields: vec![field("binaryPath","Executable","path","Absolute path of the ACP executable."),
              field("launchArgs","Arguments","args","Arguments to start the agent in ACP stdio mode.")],
            env_fields: vec![],
        }
    }

    fn build_cli_invocation(
        &self,
        instance: &ProviderInstanceConfig,
        env: &[(String, String)],
        _: &str,
        cwd: &Path,
        _: Option<&str>,
    ) -> Result<CliInvocation, String> {
        if !matches!(instance.approval_mode.as_str(), "default" | "bypassPermissions" | "") {
            return Err("Custom ACP agents cannot enforce this access mode. Choose Ask for approval or Full access, or use a different agent.".into());
        }
        // Packages start through their runner, wherever it is installed now.
        let runner = matches!(instance.binary_path.as_str(), "npx" | "uvx").then_some(instance.binary_path.as_str());
        if runner.is_none() && !Path::new(&instance.binary_path).is_absolute() {
            return Err("Set an absolute path to a trusted ACP executable.".into());
        }
        let executable = match runner {
            Some(name) => resolve_binary(Some(name), "").ok_or_else(|| missing_runner(name))?,
            None => resolve_binary(None, &instance.binary_path).ok_or("ACP executable not found.")?,
        };
        Ok(CliInvocation {
            executable,
            interactive: false,
            temp_files: vec![],
            args: instance.launch_args.clone(),
            env_vars: env.to_vec(),
            env_removals: vec![],
            stdin_prompt: None,
            cwd: cwd.to_owned(),
        })
    }

    fn probe<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        env: &'a [(String, String)],
        cwd: &'a Path,
    ) -> BoxFuture<'a, DriverProbeOutput> {
        Box::pin(probe_acp(self, instance, env, cwd))
    }

    fn run_native_turn<'a>(
        &'a self,
        ctx: NativeTurnContext<'a>,
    ) -> Option<BoxFuture<'a, Result<ProtocolTurnResult, String>>> {
        Some(Box::pin(run_acp_turn(ctx)))
    }
    fn list_commands<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        invocation: &'a CliInvocation,
        resume: Option<&'a str>,
        tools: bool,
    ) -> Option<BoxFuture<'a, Result<Vec<AgentCommand>, String>>> {
        Some(Box::pin(acp_commands(instance, invocation, resume, tools)))
    }

    fn build_login_command(
        &self,
        _: &ProviderInstanceConfig,
        _: &[(String, String)],
    ) -> Result<DriverAuthCommand, String> {
        Err("Sign in using the agent’s CLI, then refresh the account.".into())
    }
}

pub(in crate::provider_hub) fn missing_runner(name: &str) -> String {
    match name {
        "uvx" => "This agent runs through uvx. Install uv from docs.astral.sh/uv first.".into(),
        _ => "This agent runs through npx, which comes with Node.js. Install Node.js 20 or newer first.".into(),
    }
}

/// Some agents choose their model themselves and offer no list.
pub(super) const OWN_MODEL: &str = "agent-default";
fn own_model() -> ProviderModelInfo {
    ProviderModelInfo {
        id: OWN_MODEL.into(),
        name: "Agent default".into(),
        description: "The model chosen in the agent's own settings.".into(),
        is_default: true,
        is_custom: false,
        hidden: false,
        supported_efforts: vec![],
        default_effort: None,
    }
}

/// How long an agent may take to say hello. `npx` and `uvx` may download it first.
pub(super) fn first_answer(invocation: &CliInvocation) -> Duration {
    let runner = invocation.executable.file_stem().is_some_and(|name| name == "npx" || name == "uvx");
    Duration::from_secs(if runner { 300 } else { 45 })
}

/// Open a session. An agent that wants to be told how its user signed in is told
/// once, with the way that worked for this account.
pub(super) async fn open(
    rpc: &mut Rpc,
    request: &str,
    mut params: Value,
    kind: ProviderDriverKind,
    saved: &str,
    hello: &Value,
) -> Result<Value, String> {
    if let Some(meta) = session_meta(kind) {
        params["_meta"] = meta;
    }
    match rpc.call(request, params.clone()).await {
        Err(error) if wants_sign_in(&error) => {
            let wanted = if kind == ProviderDriverKind::Cursor { "cursor_login" } else { saved };
            if !sign_in_methods(hello).iter().any(|m| m.id == wanted && m.kind == "agent") {
                return Err(error);
            }
            rpc.call("authenticate", json!({"methodId":wanted})).await?;
            rpc.call(request, params).await
        }
        result => result,
    }
}

/// The ways to sign in that an agent offers.
pub(super) fn sign_in_methods(hello: &Value) -> Vec<SignInMethod> {
    let text = |value: &Value, limit: usize| -> String {
        value.as_str().unwrap_or_default().chars().filter(|c| !c.is_control()).take(limit).collect()
    };
    let list = |value: &Value| value.as_array().cloned().unwrap_or_default();
    list(&hello["authMethods"])
        .iter()
        .filter_map(|method| {
            let id = method["id"].as_str().filter(|id| !id.is_empty() && id.len() <= 128)?;
            let kind = match method["type"].as_str() {
                None | Some("agent") => "agent",
                Some("terminal") => "terminal",
                Some("env_var") => "key",
                Some(_) => return None,
            };
            let name = text(&method["name"], 80);
            Some(SignInMethod {
                id: id.into(),
                name: if name.is_empty() { id.into() } else { name },
                description: text(&method["description"], 300),
                kind: kind.into(),
                args: list(&method["args"]).iter().filter_map(|a| a.as_str().map(String::from)).collect(),
                env: method["env"].as_object().into_iter().flatten()
                    .filter_map(|(name, value)| Some((name.clone(), value.as_str()?.to_string())))
                    .collect(),
                vars: list(&method["vars"]).iter().map(|v| text(&v["name"], 128)).filter(|n| !n.is_empty()).collect(),
            })
        })
        .take(16)
        .collect()
}

/// Sign in to an ACP agent the way the user picked. `Ok(Some(command))` is one to
/// run in a terminal, `Ok(None)` means the agent signed in by itself.
pub(in crate::provider_hub) async fn sign_in(
    instance: &ProviderInstanceConfig,
    env: &[(String, String)],
    cwd: &Path,
    method: &str,
    cancel: tokio::sync::watch::Receiver<bool>,
) -> Result<Option<DriverAuthCommand>, String> {
    crate::enterprise::agent::acp_discovery(instance, env, cwd)?;
    let invocation = AcpDriver.build_cli_invocation(instance, env, "", cwd, None)?;
    let mut rpc = Rpc::from_invocation(&invocation, instance.effective_display_name())?;
    rpc.cancelled_by(Some(cancel));
    let result = async {
        let hello = rpc.call("initialize", json!({"protocolVersion":1,"clientCapabilities":{"auth":{"terminal":true}}})).await?;
        let method = sign_in_methods(&hello).into_iter().find(|m| m.id == method)
            .ok_or("The agent no longer offers this way to sign in. Check the account again.")?;
        match method.kind.as_str() {
            "agent" => {
                // The user finishes this in a browser.
                rpc.call_within("authenticate", json!({"methodId":method.id}), Duration::from_secs(600)).await?;
                Ok(None)
            }
            "terminal" => Ok(Some(DriverAuthCommand {
                display_command: format!("{} sign-in", instance.effective_display_name()),
                executable: invocation.executable.clone(),
                args: invocation.args.iter().chain(&method.args).cloned().collect(),
                env_vars: method.env.into_iter().collect(),
                env_removals: vec![],
                requires_tty: true,
                accepts_stdin: false,
                input_prompt: None,
                suppress_auto_browser: false,
            })),
            _ => Err(format!("Add {} under Environment for this account.", method.vars.join(" and "))),
        }
    }
    .await;
    rpc.stop().await;
    result
}

/// Start the agent, open a session and read what it advertises. The turn
/// itself uses the same handshake, so a working probe means a working account.
pub(super) async fn probe_acp(
    driver: &dyn ProviderDriver,
    instance: &ProviderInstanceConfig,
    env: &[(String, String)],
    cwd: &Path,
) -> DriverProbeOutput {
            let mut output = DriverProbeOutput::default();
            if !instance.enabled {
                return output;
            }
            let result: Result<(), String> = async {
                let inv = driver.build_cli_invocation(instance, env, "", cwd, None)?;
                output.installed = true;
                output.resolved_path = Some(inv.executable.clone());
                crate::enterprise::agent::acp_discovery(instance, env, cwd)?;
                let mut rpc = Rpc::from_invocation(&inv, driver.kind().display_name())?;
                let setup = async {
                    let hello = rpc
                        .call_within(
                            "initialize",
                            json!({"protocolVersion":1,"clientCapabilities":{"auth":{"terminal":true}}}),
                            first_answer(&inv),
                        )
                        .await?;
                    output.auth.methods = sign_in_methods(&hello);
                    if hello["protocolVersion"] != 1 {
                        return Err("This agent does not support ACP version 1.".into());
                    }
                    output.version = non_empty_str(hello.pointer("/agentInfo/version"));
                    open(&mut rpc, "session/new", json!({"cwd":cwd,"mcpServers":[]}), driver.kind(), &instance.sign_in, &hello).await
                }
                .await;
                rpc.stop().await;
                let setup = setup?;
                if setup["sessionId"].as_str().is_none_or(|id| id.trim().is_empty()) {
                    return Err("Missing ACP session ID.".into());
                }
                output.models = parse_acp_session_setup(&setup).0;
                output.supported_modes = vec!["default".into(), "bypassPermissions".into()];
                if output.models.is_empty() {
                    output.models.push(own_model());
                }
                output.auth.status = "authenticated".into();
                output.auth.hint = "Connected through the configured local command.".into();
                Ok(())
            }
            .await;
            output.error = result.err();
            if output.error.as_deref().is_some_and(wants_sign_in) {
                output.auth.status = "unauthenticated".into();
                output.auth.hint = "Sign in to use this agent.".into();
            }
            output
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[tokio::test]
    async fn disabled_and_policy_blocked_agents_never_launch_for_discovery() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("agent");
        std::fs::write(&path, "#!/bin/sh\ntouch launched\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        let mut instance = ProviderInstanceConfig::default_for(ProviderDriverKind::Acp, false);
        instance.binary_path = path.to_string_lossy().into_owned();
        let disabled = AcpDriver.probe(&instance, &[], dir.path()).await;
        assert!(!disabled.installed);
        instance.enabled = true;
        let _policy = crate::enterprise::testing::Managed::with(json!({
            "schema":"lmcode.policy/1","agents":{"blocked":["acp"]}
        }));
        let blocked = AcpDriver.probe(&instance, &[], dir.path()).await;
        assert!(blocked.error.unwrap().contains("organization"));
        assert!(!dir.path().join("launched").exists());
    }

    #[tokio::test]
    async fn discovers_only_models_advertised_by_the_configured_command() {
        let dir = tempfile::tempdir().unwrap();
        let mut instance = ProviderInstanceConfig::default_for(ProviderDriverKind::Acp, true);
        let driver = AcpDriver;
        assert!(driver
            .build_cli_invocation(&instance, &[], "", dir.path(), None)
            .is_err());
        let path = dir.path().join("agent");
        std::fs::write(&path, r#"#!/bin/sh
[ "$1" = 'literal argument' ] || exit 1
while IFS= read -r line; do
  case "$line" in
    *initialize*) echo '{"id":1,"result":{"protocolVersion":1}}' ;;
    *session/new*) echo '{"id":2,"result":{"sessionId":"test","models":{"currentModelId":"live","availableModels":[{"modelId":"live","name":"Agent model"}]}}}' ;;
  esac
done
"#).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        instance.binary_path = path.to_string_lossy().into_owned();
        instance.launch_args = vec!["literal argument".into()];
        instance.approval_mode = "plan".into();
        assert!(driver.build_cli_invocation(&instance, &[], "", dir.path(), None).is_err());
        instance.approval_mode = "default".into();
        let status = driver.probe(&instance, &[], dir.path()).await;
        assert!(status.error.is_none(), "{:?}", status.error);
        assert_eq!(status.models.len(), 1);
        assert_eq!(status.models[0].id, "live");
        assert!(status.auth.is_authenticated());
    }
}
