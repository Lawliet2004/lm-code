//! Coding agents whose own command speaks the Agent Client Protocol: Cursor,
//! Kiro, fx and Muse Code, and Pi through its `pi-acp` adapter.
//!
//! They differ only in how they are started, signed in and told to ask for
//! permission, so that is data here. The turn is the shared one in `antigravity.rs`.
use super::{
    acp::probe_acp,
    antigravity::{acp_commands, run_acp_turn},
};
use crate::provider_hub::{
    commands::AgentCommand,
    process::{expand_tilde, resolve_binary},
    registry::*,
    types::*,
};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};

pub struct CliAgentDriver(pub ProviderDriverKind);

/// The version LM Code was checked with, as the ACP registry pins it.
const PI_ADAPTER: &str = "pi-acp@0.0.36";

struct Spec {
    about: &'static str,
    binary: &'static str,
    /// Where its sign-in is, and the variable that moves it for another account.
    home: Option<(&'static str, &'static str)>,
    args: &'static [&'static str],
    env: &'static [(&'static str, &'static str)],
    /// Values from the desktop environment that would replace the account signed
    /// in for this instance. One saved for the account is applied after these go.
    inherited: &'static [&'static str],
    /// Options that would move the connection or widen access behind the UI.
    reserved: &'static [&'static str],
    login: &'static [&'static str],
    /// `None` when the agent has no command for it that LM Code can run.
    logout: Option<&'static [&'static str]>,
    /// A command that tells whether somebody is signed in, and what it prints when
    /// nobody is. Opening a session instead could start a sign-in in the browser.
    signed_out: Option<(&'static [&'static str], &'static str)>,
    key: Option<(&'static str, &'static str)>,
    note: &'static str,
}

fn spec(kind: ProviderDriverKind) -> Spec {
    match kind {
        ProviderDriverKind::Cursor => Spec {
            about: "Cursor's coding agent with the models of your Cursor plan.",
            binary: "cursor-agent",
            home: None,
            args: &["acp"],
            env: &[],
            inherited: &["CURSOR_API_KEY", "CURSOR_AUTH_TOKEN"],
            reserved: &["acp", "-f", "--force", "--yolo", "-p", "--print", "--api-key", "--auth-token", "--approve-mcps", "--trust"],
            login: &["login"],
            logout: Some(&["logout"]),
            signed_out: Some((&["status"], "notloggedin")),
            key: Some(("CURSOR_API_KEY", "Optional. Used instead of the Cursor sign-in.")),
            note: "Runs the official `cursor-agent` CLI with your own sign-in. Commands on Cursor's own allowlist run without asking here too.",
        },
        ProviderDriverKind::Kiro => Spec {
            about: "AWS's Kiro CLI, with Supervised and Autopilot access.",
            binary: "kiro-cli",
            home: None,
            // Its default engine speaks another protocol. The sign-in stays inside Kiro.
            args: &["acp", "--agent-engine=v3", "--auth-method=cli"],
            env: &[],
            inherited: &["KIRO_API_KEY"],
            reserved: &["acp", "--agent-engine", "--auth-method", "-a", "--trust-all-tools", "--trust-tools"],
            login: &["login"],
            logout: Some(&["logout"]),
            signed_out: Some((&["whoami", "--format", "json"], "\"account\":null")),
            key: Some(("KIRO_API_KEY", "Optional. Needs Kiro Pro or higher.")),
            note: "Runs the official `kiro-cli` with your own sign-in. Ask for approval uses Kiro's Supervised mode.",
        },
        ProviderDriverKind::Fx => Spec {
            about: "Vercel's fx, on AI Gateway or a subscription you already have.",
            binary: "fx",
            home: Some(("FX_HOME", "~/.fx")),
            args: &["acp"],
            env: &[],
            inherited: &[],
            reserved: &["acp"],
            login: &["login"],
            logout: None,
            signed_out: Some((&["status", "--json"], "\"auth\":\"missing\"")),
            key: None,
            note: "Runs the official `fx` CLI with your own sign-in. Models come from the backend chosen in fx.",
        },
        ProviderDriverKind::Muse => Spec {
            about: "Meta's Muse Code CLI.",
            binary: "muse",
            home: None,
            args: &["acp"],
            env: &[("MUSE_EXPERIMENTAL_ACP", "on"), ("MUSE_NO_AUTO_UPDATE", "1")],
            inherited: &["META_API_KEY"],
            reserved: &["acp", "--yolo"],
            login: &["login"],
            logout: None,
            signed_out: None,
            key: Some(("META_API_KEY", "Optional. Used instead of the Muse sign-in.")),
            note: "Runs the official `muse` CLI with your own sign-in. Meta marks this connection as experimental.",
        },
        ProviderDriverKind::Pi => Spec {
            about: "The Pi coding agent, with the providers set up in Pi.",
            binary: "pi",
            home: Some(("PI_CODING_AGENT_DIR", "~/.pi/agent")),
            args: &[],
            env: &[],
            inherited: &[],
            reserved: &[],
            login: &[],
            logout: None,
            signed_out: None,
            key: None,
            note: "Pi runs its tools without asking for permission. LM Code connects through the pi-acp adapter, which npx downloads from npm the first time.",
        },
        _ => unreachable!("not a command line agent"),
    }
}

/// Whether LM Code answers this agent's permission requests in Full access.
/// Pi never asks for permission: its requests are questions for the user.
pub(super) fn answers_for_user(kind: ProviderDriverKind) -> bool {
    use ProviderDriverKind::*;
    matches!(kind, Copilot | Cursor | Kiro | Fx | Muse | Acp)
}

/// Session options that make the agent ask, or stop asking, for permission.
/// `true` when the agent must take it: without it, "Ask" would not be true.
pub(super) fn access_option(kind: ProviderDriverKind, mode: &str) -> Option<(&'static str, &'static str, bool)> {
    let full = mode == "bypassPermissions";
    match kind {
        ProviderDriverKind::Kiro => Some(("autopilot", if full { "on" } else { "off" }, !full)),
        // fx reports "ask" but keeps its saved default until somebody writes the
        // mode. Full access is answered here, so fx's own refusals keep working.
        ProviderDriverKind::Fx => Some(("mode", "ask", true)),
        _ => None,
    }
}

/// What an agent wants to hear when a session opens.
pub(super) fn session_meta(kind: ProviderDriverKind) -> Option<Value> {
    // Without this, fx leaves out the MCP servers of the user's own profile.
    (kind == ProviderDriverKind::Fx).then(|| json!({ "fx": { "profileMcpServers": true } }))
}

pub(super) fn wants_sign_in(error: &str) -> bool {
    let error = error.to_ascii_lowercase();
    ["authentication required", "not authenticated", "unauthenticated", "not logged in", "log in", "login", "sign in", "signed out"]
        .iter()
        .any(|words| error.contains(words))
}

impl CliAgentDriver {
    fn name(&self) -> &'static str {
        self.0.display_name()
    }

    fn not_found(&self) -> String {
        format!("{} (`{}`) was not found. Install it or set its path.", self.name(), spec(self.0).binary)
    }

    fn binary(&self, instance: &ProviderInstanceConfig) -> Result<std::path::PathBuf, String> {
        resolve_binary(Some(spec(self.0).binary), &instance.binary_path).ok_or_else(|| self.not_found())
    }

    fn modes(&self) -> &'static [&'static str] {
        if self.0 == ProviderDriverKind::Pi { &["bypassPermissions"] } else { &["default", "bypassPermissions"] }
    }

    /// What the account adds to the environment of every command of this agent.
    fn environment(&self, instance: &ProviderInstanceConfig, env: &[(String, String)]) -> Vec<(String, String)> {
        let home = spec(self.0).home.filter(|_| !instance.home_path.trim().is_empty());
        home.map(|(name, _)| (name.to_string(), expand_tilde(&instance.home_path).to_string_lossy().into_owned()))
            .into_iter()
            .chain(env.iter().cloned())
            .collect()
    }

    fn command(&self, instance: &ProviderInstanceConfig, env: &[(String, String)], args: &[&str]) -> Result<DriverAuthCommand, String> {
        let executable = self.binary(instance)?;
        let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
        Ok(DriverAuthCommand {
            display_command: [vec![executable.display().to_string()], args.clone()].concat().join(" "),
            executable,
            args,
            env_vars: self.environment(instance, env),
            env_removals: vec![],
            // These open menus or a browser of their own, so they get a real terminal.
            requires_tty: true,
            accepts_stdin: false,
            input_prompt: None,
            suppress_auto_browser: false,
        })
    }

    async fn signed_out(&self, invocation: &CliInvocation, instance: &ProviderInstanceConfig) -> bool {
        let spec = spec(self.0);
        let Some((args, says)) = spec.signed_out else { return false };
        if spec.key.is_some_and(|(name, _)| invocation.env_vars.iter().any(|(n, v)| n == name && !v.trim().is_empty())) {
            return false;
        }
        let Ok(binary) = self.binary(instance) else { return false };
        let mut command = tokio::process::Command::new(binary);
        command.args(args).env("NO_COLOR", "1").envs(invocation.env_vars.iter().cloned()).kill_on_drop(true);
        command.stdin(std::process::Stdio::null());
        for name in &invocation.env_removals {
            if !invocation.env_vars.iter().any(|(n, _)| n == name) {
                command.env_remove(name);
            }
        }
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        // Without an answer the session itself tells whether somebody is signed in.
        let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(12), command.output()).await else { return false };
        let text: String = [output.stdout, output.stderr]
            .iter()
            .flat_map(|bytes| String::from_utf8_lossy(bytes).to_lowercase().chars().filter(|c| !c.is_whitespace()).collect::<Vec<_>>())
            .collect();
        text.contains(says)
    }
}

impl ProviderDriver for CliAgentDriver {
    fn kind(&self) -> ProviderDriverKind {
        self.0
    }

    fn descriptor(&self) -> DriverDescriptor {
        let spec = spec(self.0);
        let field = |key: &str, label: &str, control: &str, placeholder: &str, description: String| DriverFieldDescriptor {
            key: key.into(),
            label: label.into(),
            control: control.into(),
            description,
            placeholder: placeholder.into(),
            options: vec![],
        };
        let mut runtime_fields = vec![field("binaryPath", "Binary path", "path", spec.binary, format!("Path to the {} command.", self.name()))];
        if self.0 != ProviderDriverKind::Pi {
            runtime_fields.push(field("launchArgs", "Launch arguments", "args", "Optional",
                format!("Extra options for `{} {}`. Choose access in the chat instead.", spec.binary, spec.args.join(" "))));
        }
        if let Some((_, dir)) = spec.home {
            runtime_fields.push(field("homePath", "Account folder", "path", dir, "Where this account keeps its sign-in and settings.".into()));
        }
        DriverDescriptor {
            kind: self.0,
            display_name: self.name().into(),
            short_description: spec.about.into(),
            protocol_label: self.0.protocol_label().into(),
            default_binary: spec.binary.into(),
            default_home_dir: spec.home.map(|(_, dir)| dir).unwrap_or_default().into(),
            supports_multiple_instances: true,
            supports_shadow_home: false,
            supports_in_app_auth: true,
            featured: false,
            safety_note: spec.note.into(),
            runtime_fields,
            env_fields: spec
                .key
                .map(|(name, description)| DriverEnvFieldDescriptor {
                    name: name.into(),
                    label: "API key".into(),
                    description: description.into(),
                    placeholder: "Paste API key".into(),
                    sensitive: true,
                })
                .into_iter()
                .collect(),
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
        let spec = spec(self.0);
        let mode = if instance.approval_mode.is_empty() { self.modes()[0] } else { instance.approval_mode.as_str() };
        if !self.modes().contains(&mode) {
            return Err(if self.0 == ProviderDriverKind::Pi {
                "Pi runs its tools without asking, so it only works with Full access. Choose Full access or another agent.".into()
            } else {
                format!("{} does not support this access mode. Choose Ask for approval or Full access.", self.name())
            });
        }
        let taken = |arg: &&String| spec.reserved.contains(&arg.split('=').next().unwrap_or(arg));
        if let Some(arg) = instance.launch_args.iter().find(taken) {
            return Err(format!("Remove {arg} from this account's launch arguments. LM Code sets the connection, sign-in and access itself."));
        }
        let binary = self.binary(instance)?;
        let mut env_vars: Vec<(String, String)> = spec.env.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect();
        env_vars.extend(self.environment(instance, env));
        let (executable, args) = if self.0 == ProviderDriverKind::Pi {
            env_vars.push(("PI_ACP_PI_COMMAND".into(), binary.to_string_lossy().into_owned()));
            let npx = resolve_binary(Some("npx"), "").ok_or("Pi is connected through npx, which comes with Node.js. Install Node.js 20 or newer.")?;
            (npx, vec!["--yes".to_string(), PI_ADAPTER.into()])
        } else {
            (binary, spec.args.iter().map(|a| a.to_string()).chain(instance.launch_args.iter().cloned()).collect())
        };
        Ok(CliInvocation {
            executable,
            interactive: false,
            temp_files: vec![],
            args,
            env_vars,
            env_removals: spec.inherited.iter().map(|n| n.to_string()).collect(),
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
            let modes: Vec<String> = self.modes().iter().map(|m| m.to_string()).collect();
            let sign_in = || match self.0 {
                ProviderDriverKind::Pi => "Run `pi` in a terminal and use /login, or set up a provider in Pi.".to_string(),
                _ => format!("Sign in to {}.", self.name()),
            };
            if instance.enabled && crate::enterprise::agent::acp_discovery(instance, env, cwd).is_ok() {
                if let Ok(invocation) = self.build_cli_invocation(instance, env, "", cwd, None) {
                    if self.signed_out(&invocation, instance).await {
                        let mut output = DriverProbeOutput { installed: true, supported_modes: modes, ..Default::default() };
                        output.resolved_path = self.binary(instance).ok();
                        output.auth.status = "unauthenticated".into();
                        output.auth.hint = sign_in();
                        output.error = Some(sign_in());
                        return output;
                    }
                }
            }
            let mut output = probe_acp(self, instance, env, cwd).await;
            output.supported_modes = modes;
            // Pi is started by npx, but its own command is what people look for.
            output.resolved_path = self.binary(instance).ok().or(output.resolved_path);
            let Some(error) = &output.error else {
                output.auth.hint = format!("Signed in through {}.", self.name());
                return output;
            };
            if !output.installed {
                output.auth.status = "not_installed".into();
                output.auth.hint = error.clone();
            } else if wants_sign_in(error) {
                output.auth.status = "unauthenticated".into();
                output.auth.hint = sign_in();
            }
            output
        })
    }

    fn run_native_turn<'a>(&'a self, ctx: NativeTurnContext<'a>) -> Option<BoxFuture<'a, Result<ProtocolTurnResult, String>>> {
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

    fn build_login_command(&self, instance: &ProviderInstanceConfig, env: &[(String, String)]) -> Result<DriverAuthCommand, String> {
        self.command(instance, env, spec(self.0).login)
    }

    fn build_logout_command(&self, instance: &ProviderInstanceConfig, env: &[(String, String)]) -> Option<Result<DriverAuthCommand, String>> {
        Some(match spec(self.0).logout {
            Some(args) => self.command(instance, env, args),
            None if self.0 == ProviderDriverKind::Pi => Err("Run `pi` in a terminal and use /logout there.".into()),
            None => Err(format!("Sign out with the `{}` command in a terminal. LM Code has no way to do it.", spec(self.0).binary)),
        })
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use ProviderDriverKind::*;

    const ALL: [ProviderDriverKind; 5] = [Cursor, Kiro, Fx, Muse, Pi];

    fn account(kind: ProviderDriverKind, dir: &Path, script: &str) -> ProviderInstanceConfig {
        let path = dir.join(spec(kind).binary);
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        let mut instance = ProviderInstanceConfig::default_for(kind, true);
        instance.binary_path = path.to_string_lossy().into_owned();
        instance
    }

    /// Answers as an agent. `$SESSION` is the reply to `session/new`.
    fn agent(session: &str) -> String {
        format!(
            r#"#!/bin/sh
here=$(dirname "$0")
case "$*" in *status*|*whoami*) cat "$here/account" 2>/dev/null; exit 0;; esac
echo "$*" >> "$here/started"
while IFS= read -r line; do
  echo "$line" >> "$here/heard"
  id=$(echo "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
  case "$line" in
    *'"initialize"'*) echo '{{"id":'$id',"result":{{"protocolVersion":1,"agentInfo":{{"name":"a","version":"3.1.4"}},"authMethods":[{{"id":"cursor_login"}}]}}}}' ;;
    *'"authenticate"'*) touch "$here/signed"; echo '{{"id":'$id',"result":{{}}}}' ;;
    *session/new*) {session} ;;
    *session/set_*) echo '{{"id":'$id',"result":{{}}}}' ;;
    *session/prompt*) echo '{{"method":"session/update","params":{{"sessionId":"s","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"done"}}}}}}}}'
      echo '{{"id":'$id',"result":{{"stopReason":"end_turn"}}}}' ;;
  esac
done
"#
        )
    }

    const MODELS: &str = r#"echo '{"id":'$id',"result":{"sessionId":"s","models":{"currentModelId":"m","availableModels":[{"modelId":"m","name":"Model"}]}}}'"#;

    #[test]
    fn every_agent_is_registered_with_its_own_words() {
        for kind in ALL {
            let driver = super::super::registry().get(kind).unwrap();
            let about = driver.descriptor();
            assert_eq!(about.kind, kind);
            assert_eq!(ProviderDriverKind::from_id(kind.id()), Some(kind));
            assert!(ProviderDriverKind::ALL_EXTERNAL.contains(&kind));
            assert!(!about.safety_note.is_empty() && about.supports_in_app_auth);
        }
    }

    #[test]
    fn each_agent_starts_its_own_way() {
        let dir = tempfile::tempdir().unwrap();
        for (kind, args) in [
            (Cursor, "acp"),
            (Kiro, "acp --agent-engine=v3 --auth-method=cli"),
            (Fx, "acp"),
            (Muse, "acp"),
        ] {
            let mut instance = account(kind, dir.path(), "#!/bin/sh\n");
            let build = |instance: &ProviderInstanceConfig| CliAgentDriver(kind).build_cli_invocation(instance, &[], "", dir.path(), None);
            assert_eq!(build(&instance).unwrap().args.join(" "), args);
            for arg in spec(kind).reserved {
                instance.launch_args = vec![format!("{arg}=1")];
                assert!(build(&instance).is_err(), "{arg}");
            }
            instance.launch_args = vec!["--model-hint=x".into()];
            assert!(build(&instance).is_ok());
            instance.approval_mode = "plan".into();
            assert!(build(&instance).is_err());
        }
        let muse = account(Muse, dir.path(), "#!/bin/sh\n");
        let key = [("META_API_KEY".to_string(), "saved".to_string())];
        let invocation = CliAgentDriver(Muse).build_cli_invocation(&muse, &key, "", dir.path(), None).unwrap();
        assert!(invocation.env_vars.contains(&("MUSE_EXPERIMENTAL_ACP".into(), "on".into())));
        // The key of the desktop goes, the one saved for the account stays.
        assert!(invocation.env_vars.contains(&key[0]) && invocation.env_removals.contains(&"META_API_KEY".to_string()));
    }

    #[test]
    fn pi_never_claims_to_ask() {
        let dir = tempfile::tempdir().unwrap();
        let mut pi = account(Pi, dir.path(), "#!/bin/sh\n");
        pi.approval_mode = "default".into();
        let refused = CliAgentDriver(Pi).build_cli_invocation(&pi, &[], "", dir.path(), None);
        assert!(refused.unwrap_err().contains("without asking"));
        assert_eq!(CliAgentDriver(Pi).modes(), ["bypassPermissions"]);
        assert!(!answers_for_user(Pi));
        if resolve_binary(Some("npx"), "").is_some() {
            pi.approval_mode = "bypassPermissions".into();
            let started = CliAgentDriver(Pi).build_cli_invocation(&pi, &[], "", dir.path(), None).unwrap();
            assert_eq!(started.args, ["--yes", PI_ADAPTER]);
            assert!(started.env_vars.contains(&("PI_ACP_PI_COMMAND".into(), pi.binary_path.clone())));
        }
    }

    #[tokio::test]
    async fn a_signed_out_agent_is_never_opened() {
        for (kind, says) in [(Cursor, "Not logged in\n"), (Kiro, "{\"account\": null}\n"), (Fx, "{ \"auth\": \"missing\" }\n")] {
            let dir = tempfile::tempdir().unwrap();
            let instance = account(kind, dir.path(), &agent(MODELS));
            std::fs::write(dir.path().join("account"), says).unwrap();
            let status = CliAgentDriver(kind).probe(&instance, &[], dir.path()).await;
            assert_eq!(status.auth.status, "unauthenticated", "{kind:?}");
            assert!(!dir.path().join("started").exists(), "{kind:?}");
            std::fs::write(dir.path().join("account"), "{\"account\":\"me\",\"auth\":\"oauth\"}").unwrap();
            let status = CliAgentDriver(kind).probe(&instance, &[], dir.path()).await;
            assert!(status.error.is_none(), "{kind:?} {:?}", status.error);
            assert_eq!((status.models[0].id.as_str(), status.version.as_deref()), ("m", Some("3.1.4")));
        }
    }

    #[tokio::test]
    async fn cursor_uses_its_saved_sign_in_when_the_session_wants_one() {
        let dir = tempfile::tempdir().unwrap();
        let session = r#"if [ -f "$here/signed" ]; then echo '{"id":'$id',"result":{"sessionId":"s","models":{"currentModelId":"m","availableModels":[{"modelId":"m","name":"Model"}]}}}'; else echo '{"id":'$id',"error":{"code":-32000,"message":"Authentication required"}}'; fi"#;
        let instance = account(Cursor, dir.path(), &agent(session));
        let status = CliAgentDriver(Cursor).probe(&instance, &[], dir.path()).await;
        assert!(status.error.is_none(), "{:?}", status.error);
        // Another agent that advertises a sign-in is not signed in behind the user's back.
        let dir = tempfile::tempdir().unwrap();
        let instance = account(Muse, dir.path(), &agent(session));
        let status = CliAgentDriver(Muse).probe(&instance, &[], dir.path()).await;
        assert_eq!(status.auth.status, "unauthenticated");
        assert!(!dir.path().join("signed").exists());
    }

    async fn turn(kind: ProviderDriverKind, mode: &str, session: &str) -> (Result<String, String>, String) {
        turn_with(kind, mode, session, "").await
    }

    async fn turn_with(kind: ProviderDriverKind, mode: &str, session: &str, effort: &str) -> (Result<String, String>, String) {
        use crate::provider_hub::{config::save_config, runner::run_provider_turn};
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(dir.path());
        let mut instance = account(kind, dir.path(), &agent(session));
        instance.approval_mode = mode.into();
        instance.model = "m".into();
        instance.reasoning_effort = effort.into();
        let chat = {
            let store = state.database().unwrap();
            store.save_workspace_path(dir.path().to_str().unwrap()).unwrap();
            let config = ProviderHubConfig { default_instance_id: instance.id.clone(), instances: vec![instance.clone()], ..Default::default() };
            save_config(&store, Some(&state.vault), &config).unwrap();
            store.create_conversation().unwrap().id
        };
        let (_sender, mut cancel) = tokio::sync::watch::channel(false);
        let channel = tauri::ipc::Channel::new(|_| Ok(()));
        let result = run_provider_turn(&state, &instance.id, &chat, "go", None, false, &channel, &mut cancel).await;
        let messages = state.database().unwrap().messages(&chat).unwrap();
        let reply = messages.iter().rfind(|m| m.role == "assistant").map(|m| m.content.clone()).unwrap_or_default();
        let heard = std::fs::read_to_string(dir.path().join("heard")).unwrap_or_default();
        (result.map(|_| reply), heard)
    }

    #[tokio::test]
    async fn access_reaches_the_agent_before_the_message() {
        let kiro = r#"echo '{"id":'$id',"result":{"sessionId":"s","configOptions":[{"id":"autopilot","currentValue":"on"},{"id":"model","currentValue":"m","options":[{"value":"m","name":"M"}]}]}}'"#;
        let (reply, heard) = turn(Kiro, "default", kiro).await;
        assert!(reply.unwrap().contains("done"));
        let set = heard.find("\"autopilot\"").unwrap();
        assert!(heard[set..].contains("\"off\"") && set < heard.find("session/prompt").unwrap(), "{heard}");
        // Already on, so there is nothing to change.
        assert!(!turn(Kiro, "bypassPermissions", kiro).await.1.contains("\"autopilot\""));

        let fx = r#"echo '{"id":'$id',"result":{"sessionId":"s","modes":{"currentModeId":"ask","availableModes":[{"id":"ask"},{"id":"auto"}]},"models":{"currentModelId":"m","availableModels":[{"modelId":"m","name":"M"}]}}}'"#;
        let (reply, heard) = turn(Fx, "default", fx).await;
        assert!(reply.unwrap().contains("done"));
        assert!(heard.contains("session/set_mode") && heard.contains("profileMcpServers"), "{heard}");
    }

    #[tokio::test]
    async fn an_effort_the_model_does_not_have_is_left_out() {
        let session = r#"echo '{"id":'$id',"result":{"sessionId":"s","configOptions":[{"id":"model","currentValue":"m","options":[{"value":"m","name":"M"}]},{"id":"effortLevel","currentValue":"low","options":[{"value":"low"},{"value":"high"}]}]}}'"#;
        for (effort, sent) in [("high", true), ("xhigh", false)] {
            let (reply, heard) = turn_with(Kiro, "bypassPermissions", session, effort).await;
            assert!(reply.unwrap().contains("done"), "{effort}");
            assert_eq!(heard.contains(&format!("\"value\":\"{effort}\"")), sent, "{effort} {heard}");
        }
    }

    #[tokio::test]
    async fn an_agent_that_cannot_ask_gets_no_message() {
        let (reply, heard) = turn(Kiro, "default", MODELS).await;
        assert!(reply.is_err() || !reply.unwrap().contains("done"));
        assert!(!heard.contains("session/prompt"), "{heard}");
        assert!(turn(Kiro, "bypassPermissions", MODELS).await.1.contains("session/prompt"));
    }

    /// Starts the Pi of this computer through its adapter, with empty folders.
    #[tokio::test]
    #[ignore = "needs pi, npx and the internet"]
    async fn the_installed_pi_answers() {
        let dir = tempfile::tempdir().unwrap();
        let path = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        let mut pi = ProviderInstanceConfig::default_for(Pi, true);
        pi.home_path = path("agent");
        let env = [("HOME".to_string(), path("home")), ("npm_config_cache".to_string(), path("npm"))];
        for name in ["agent", "home", "npm"] {
            std::fs::create_dir(dir.path().join(name)).unwrap();
        }
        let status = CliAgentDriver(Pi).probe(&pi, &env, dir.path()).await;
        println!("{:?} {:?} {:?} {} models", status.version, status.auth.status, status.error, status.models.len());
        assert!(status.installed && status.version.is_some());
        assert!(status.error.is_none() || status.auth.status == "unauthenticated");
    }
}
