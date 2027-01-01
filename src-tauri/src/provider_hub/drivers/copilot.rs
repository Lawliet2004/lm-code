//! GitHub Copilot CLI over its Agent Client Protocol server (`copilot --acp`).
//!
//! Models and reasoning levels come from the session the CLI opens. The turn
//! itself is the shared ACP turn in `antigravity.rs`.
use crate::provider_hub::commands::AgentCommand;
use super::{acp::probe_acp, antigravity::{acp_commands, run_acp_turn}};
use crate::provider_hub::{process::resolve_binary, registry::*, types::*};
use std::path::Path;

pub struct CopilotDriver;

/// Values from the desktop environment that would replace the account signed
/// in for this instance, or grant every tool while the app shows "Default".
/// A value the user saves for the account is applied after these are removed.
const INHERITED: [&str; 4] = [
    "COPILOT_GITHUB_TOKEN",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "COPILOT_ALLOW_ALL",
];
const NOT_FOUND: &str =
    "GitHub Copilot CLI (`copilot`) was not found. Install it or set its path.";

/// Options that would move the connection or widen access behind the UI.
fn reserved(arg: &str) -> bool {
    let name = arg.split('=').next().unwrap_or(arg);
    matches!(
        name,
        "--acp" | "--stdio" | "--port" | "--config-dir" | "--yolo" | "-p" | "--prompt"
    ) || name.starts_with("--allow-all")
}

fn environment(
    instance: &ProviderInstanceConfig,
    env: &[(String, String)],
) -> Vec<(String, String)> {
    let mut env = env.to_vec();
    let home = instance.home_path.trim();
    if !home.is_empty() {
        let home = home
            .strip_prefix("~/")
            .and_then(|rest| Some(crate::provider_hub::process::user_home_dir()?.join(rest)))
            .unwrap_or_else(|| home.into());
        env.push(("COPILOT_HOME".into(), home.to_string_lossy().into_owned()));
    }
    env
}

impl ProviderDriver for CopilotDriver {
    fn kind(&self) -> ProviderDriverKind {
        ProviderDriverKind::Copilot
    }

    fn descriptor(&self) -> DriverDescriptor {
        let field =
            |key: &str, label: &str, control: &str, placeholder: &str, description: &str| {
                DriverFieldDescriptor {
                    key: key.into(),
                    label: label.into(),
                    control: control.into(),
                    description: description.into(),
                    placeholder: placeholder.into(),
                    options: vec![],
                }
            };
        DriverDescriptor {
            kind: self.kind(),
            display_name: self.kind().display_name().into(),
            short_description: "GitHub Copilot CLI with live models and separate accounts.".into(),
            protocol_label: self.kind().protocol_label().into(),
            default_binary: "copilot".into(),
            default_home_dir: "~/.copilot".into(),
            supports_multiple_instances: true,
            supports_shadow_home: false,
            supports_in_app_auth: true,
            featured: false,
            safety_note: "Runs the official `copilot` CLI with your own sign-in. GitHub marks its ACP support as a preview. Tools you already allowed in Copilot run without asking here too.".into(),
            runtime_fields: vec![
                field("binaryPath", "Binary path", "path", "copilot", "Path to the Copilot CLI."),
                field("homePath", "Configuration folder", "path", "~/.copilot", "Set a different folder (COPILOT_HOME) for each account. The system credential store may still be shared between folders."),
                field("launchArgs", "Launch arguments", "args", "Optional", "Extra options for `copilot --acp`. Choose access in the chat instead of using --allow-all."),
            ],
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
        if !matches!(
            instance.approval_mode.as_str(),
            "" | "default" | "bypassPermissions"
        ) {
            return Err("GitHub Copilot does not support this access mode. Choose Default or Full access.".into());
        }
        if let Some(arg) = instance.launch_args.iter().find(|arg| reserved(arg)) {
            return Err(format!("Remove {arg} from this account's launch arguments. LM Code sets the connection, folder and access itself."));
        }
        let mut args = vec!["--acp".into(), "--stdio".into()];
        args.extend(instance.launch_args.iter().cloned());
        Ok(CliInvocation {
            executable: resolve_binary(Some("copilot"), &instance.binary_path).ok_or(NOT_FOUND)?,
            interactive: false,
            temp_files: vec![],
            args,
            env_vars: environment(instance, env),
            env_removals: INHERITED.map(String::from).to_vec(),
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
        Box::pin(async move {
            let mut output = probe_acp(self, instance, env, cwd).await;
            output.supported_modes = vec!["default".into(), "bypassPermissions".into()];
            let Some(error) = &output.error else {
                output.auth.hint = "Signed in through the Copilot CLI.".into();
                return output;
            };
            if !output.installed {
                output.auth.status = "not_installed".into();
                output.auth.hint = NOT_FOUND.into();
            } else if ["auth", "log in", "login", "sign in"]
                .iter()
                .any(|word| error.to_ascii_lowercase().contains(word))
            {
                output.auth.status = "unauthenticated".into();
                output.auth.hint = "Sign in to GitHub Copilot.".into();
            }
            output
        })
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
        instance: &ProviderInstanceConfig,
        env: &[(String, String)],
    ) -> Result<DriverAuthCommand, String> {
        let executable = resolve_binary(Some("copilot"), &instance.binary_path).ok_or(NOT_FOUND)?;
        Ok(DriverAuthCommand {
            display_command: format!("{} login --device-code", executable.display()),
            executable,
            // The code appears in the app, so sign-in never depends on which
            // browser profile the CLI would open.
            args: vec!["login".into(), "--device-code".into()],
            env_vars: environment(instance, env),
            env_removals: INHERITED.map(String::from).to_vec(),
            requires_tty: false,
            accepts_stdin: false,
            input_prompt: None,
            suppress_auto_browser: true,
        })
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn account(dir: &Path, script: &str) -> ProviderInstanceConfig {
        let path = dir.join("copilot");
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        let mut instance = ProviderInstanceConfig::default_for(ProviderDriverKind::Copilot, true);
        instance.binary_path = path.to_string_lossy().into_owned();
        instance
    }

    #[tokio::test]
    async fn reads_models_from_its_own_session_and_folder() {
        let dir = tempfile::tempdir().unwrap();
        let mut instance = account(
            dir.path(),
            r#"#!/bin/sh
[ "$*" = '--acp --stdio' ] && [ "$COPILOT_HOME" = /accounts/work ] || exit 1
while IFS= read -r line; do
  case "$line" in
    *initialize*) echo '{"id":1,"result":{"protocolVersion":1}}' ;;
    *session/new*) echo '{"id":2,"result":{"sessionId":"s","models":{"currentModelId":"m","availableModels":[{"modelId":"m","name":"Model"}]}}}' ;;
  esac
done
"#,
        );
        instance.home_path = "/accounts/work".into();
        let status = CopilotDriver.probe(&instance, &[], dir.path()).await;
        assert!(status.error.is_none(), "{:?}", status.error);
        assert_eq!(status.models[0].id, "m");
        assert_eq!(status.supported_modes, ["default", "bypassPermissions"]);
    }

    #[tokio::test]
    async fn a_signed_out_cli_asks_for_sign_in() {
        let dir = tempfile::tempdir().unwrap();
        let instance = account(
            dir.path(),
            r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *initialize*) echo '{"id":1,"result":{"protocolVersion":1}}' ;;
    *session/new*) echo '{"id":2,"error":{"code":-32000,"message":"Authentication required"}}' ;;
  esac
done
"#,
        );
        let status = CopilotDriver.probe(&instance, &[], dir.path()).await;
        assert_eq!(status.auth.status, "unauthenticated");
    }

    #[tokio::test]
    async fn permission_requests_follow_the_access_mode() {
        use crate::provider_hub::{config::save_config, runner::run_provider_turn, types::ProviderHubConfig};
        let dir = tempfile::tempdir().unwrap();
        let state = std::sync::Arc::new(crate::test_support::app_state(dir.path()));
        // Reports the answer it received as its reply.
        let script = r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"initialize"'*) echo '{"id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}' ;;
    *session/new*) echo '{"id":2,"result":{"sessionId":"s","models":{"currentModelId":"m","availableModels":[{"modelId":"m","name":"Model"}]}}}' ;;
    *session/prompt*)
      prompt=$(echo "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
      echo '{"id":"ask","method":"session/request_permission","params":{"sessionId":"s","toolCall":{"toolCallId":"t","title":"Run it","kind":"execute","rawInput":{"command":"npm test \u0026\u0026 git push"}},"options":[{"optionId":"yes","kind":"allow_once"},{"optionId":"always","kind":"allow_always"},{"optionId":"no","kind":"reject_once"}]}}' ;;
    *'"id":"ask"'*)
      answer=other
      case "$line" in *'"yes"'*) answer=allowed ;; *'"no"'*) answer=refused ;; esac
      echo '{"method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"'$answer'"}}}}'
      echo '{"id":'$prompt',"result":{"stopReason":"end_turn"}}' ;;
  esac
done
"#;
        use crate::permission_rules::{save, Action, Effect, Rule, RuleSet};
        let rule = |resource: &str, effect| Rule { action: Action::Command, resource: resource.into(), effect };
        let both = vec![rule("npm test*", Effect::Allow), rule("git push*", Effect::Allow)];
        for (mode, rules, expected, asked) in [
            ("bypassPermissions", vec![], "allowed", 0),
            ("default", vec![], "refused", 1),
            // The person's own rules count for this agent too, in either mode.
            ("default", both, "allowed", 0),
            ("default", vec![rule("npm test*", Effect::Allow)], "refused", 1),
            ("bypassPermissions", vec![rule("git push*", Effect::Deny)], "refused", 0),
            ("bypassPermissions", vec![rule("git push*", Effect::Ask)], "refused", 1),
        ] {
            save(&state.database().unwrap(), &RuleSet { rules }).unwrap();
            let mut instance = account(dir.path(), script);
            instance.approval_mode = mode.into();
            instance.model = "m".into();
            let chat = {
                let store = state.database().unwrap();
                store.save_workspace_path(dir.path().to_str().unwrap()).unwrap();
                let config = ProviderHubConfig {
                    default_instance_id: instance.id.clone(),
                    instances: vec![instance.clone()],
                    ..Default::default()
                };
                save_config(&store, Some(&state.vault), &config).unwrap();
                store.create_conversation().unwrap().id
            };
            let requests = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let (seen, answers) = (requests.clone(), state.clone());
            let channel = tauri::ipc::Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
                if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                    let event: serde_json::Value = serde_json::from_str(&text).unwrap();
                    if let Some(id) = event["approval"]["id"].as_str() {
                        if event["approval"]["closed"] != true {
                            seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                            answers.approvals.resolve(id, false).unwrap();
                        }
                    }
                }
                Ok(())
            });
            let (_sender, mut cancel) = tokio::sync::watch::channel(false);
            run_provider_turn(&state, &instance.id, &chat, "write it", None, false, &channel, &mut cancel)
                .await
                .unwrap();
            let messages = state.database().unwrap().messages(&chat).unwrap();
            let reply = messages.iter().rfind(|message| message.role == "assistant").unwrap();
            assert!(reply.content.contains(expected), "{mode}: {}", reply.content);
            assert_eq!(requests.load(std::sync::atomic::Ordering::SeqCst), asked, "{mode}");
        }
    }

    #[test]
    fn launch_settings_cannot_widen_access_or_switch_the_account() {
        let dir = tempfile::tempdir().unwrap();
        let mut instance = account(dir.path(), "#!/bin/sh\n");
        let build = |instance: &ProviderInstanceConfig| {
            CopilotDriver.build_cli_invocation(instance, &[], "", dir.path(), None)
        };
        let invocation = build(&instance).unwrap();
        for name in ["GH_TOKEN", "COPILOT_ALLOW_ALL"] {
            assert!(invocation.env_removals.iter().any(|item| item == name));
        }
        for arg in ["--yolo", "--allow-all-tools", "--port=3000", "--config-dir=/x"] {
            instance.launch_args = vec![arg.into()];
            assert!(build(&instance).is_err(), "{arg}");
        }
        instance.launch_args = vec!["--excluded-tools=bash".into()];
        assert!(build(&instance).is_ok());
        instance.approval_mode = "plan".into();
        assert!(build(&instance).is_err());
    }
}
