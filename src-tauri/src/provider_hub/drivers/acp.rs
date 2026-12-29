//! Explicitly configured, already authenticated ACP v1 stdio agents.
use super::{
    antigravity::{parse_acp_session_setup, run_acp_turn},
    native::Rpc,
};
use crate::provider_hub::{process::resolve_binary, registry::*, types::*};
use serde_json::json;
use std::path::Path;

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
        if !matches!(instance.approval_mode.as_str(), "default" | "") {
            return Err("Custom ACP agents cannot enforce this access mode. Choose Default or use a different agent.".into());
        }
        if !Path::new(&instance.binary_path).is_absolute() {
            return Err("Set an absolute path to a trusted ACP executable.".into());
        }
        Ok(CliInvocation {
            executable: resolve_binary(None, &instance.binary_path)
                .ok_or("ACP executable not found.")?,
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
    fn build_login_command(
        &self,
        _: &ProviderInstanceConfig,
        _: &[(String, String)],
    ) -> Result<DriverAuthCommand, String> {
        Err("Sign in using the agent’s CLI, then refresh the account.".into())
    }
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
                        .call(
                            "initialize",
                            json!({"protocolVersion":1,"clientCapabilities":{}}),
                        )
                        .await?;
                    if hello["protocolVersion"] != 1 {
                        return Err("This agent does not support ACP version 1.".into());
                    }
                    rpc.call("session/new", json!({"cwd":cwd,"mcpServers":[]}))
                        .await
                }
                .await;
                rpc.stop().await;
                let setup = setup?;
                if setup["sessionId"].as_str().is_none_or(|id| id.trim().is_empty()) {
                    return Err("Missing ACP session ID.".into());
                }
                output.models = parse_acp_session_setup(&setup).0;
                output.supported_modes = vec!["default".into()];
                if output.models.is_empty() {
                    return Err("This ACP agent did not report selectable models.".into());
                }
                output.auth.status = "authenticated".into();
                output.auth.hint = "Connected through the configured local command.".into();
                Ok(())
            }
            .await;
            output.error = result.err();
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
