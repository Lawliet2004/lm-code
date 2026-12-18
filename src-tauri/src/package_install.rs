//! The chat dispatcher owns the only privileged path. Never interpret shell
//! text, terminal output, or an argument claiming approval as authorization.
use crate::connectors::{AgentTool, ToolView};
use serde_json::{json, Value};
use std::{path::Path, process::Stdio, sync::Arc};
use tokio::process::Command;

const PKEXEC: &str = "/usr/bin/pkexec";
const APT: &str = "/usr/bin/apt-get";
const OPTIONS: &[&str] = &[
    "--no-remove",
    "--no-upgrade",
    "--assume-yes",
    "--no-allow-unauthenticated",
    "install",
    "--",
];

pub(crate) fn available(store: &crate::store::Store) -> bool {
    cfg!(target_os = "linux")
        && Path::new(PKEXEC).is_file()
        && Path::new(APT).is_file()
        && matches!(store.setting::<bool>("offline_mode"), Ok(false))
        && matches!(
            store
                .setting::<String>(crate::sandbox::PROVIDER_KEY)
                .as_deref(),
            Ok("" | "local")
        )
        && store
            .execution_config()
            .is_ok_and(|config| config.bash.enabled)
}

pub(crate) fn tool(exec: Arc<crate::execution::LocalExecution>) -> AgentTool {
    AgentTool::execution(exec, ToolView {
        name: "install_package".into(),
        description: "Install one system package from configured APT repositories with one-time user approval and Linux Polkit authentication. Never request passwords or use sudo, pkexec or shell commands for installation.".into(),
        input_schema: json!({
            "type":"object","additionalProperties":false,"required":["package"],
            "properties":{"package":{"type":"string","minLength":2,"maxLength":128,
              "pattern":"^[a-z0-9][a-z0-9+-]*[a-z0-9]$","description":"Exact package name, e.g. git or build-essential. No paths, versions, flags or patterns."}}
        }),
    })
}

pub(crate) struct Install(String);

impl Install {
    pub(crate) fn parse(args: &Value) -> Result<Self, String> {
        // APT accepts regex fallback, paths, release/version selectors and
        // trailing +/- directives even after --. Restrict its own grammar too.
        let name = args["package"].as_str().unwrap_or_default();
        let plain = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
        if !args.as_object().is_some_and(|a| a.len() == 1)
            || !(2..=128).contains(&name.len())
            || !plain(name.as_bytes()[0])
            || !plain(name.as_bytes()[name.len() - 1])
            || !name.bytes().all(|b| plain(b) || b == b'-' || b == b'+')
        {
            return Err(
                "Expected one simple APT package name such as git or build-essential.".into(),
            );
        }
        Ok(Self(name.into()))
    }

    pub(crate) fn preview(&self) -> String {
        format!(
            "{PKEXEC} --disable-internal-agent {APT} {} {}",
            OPTIONS.join(" "),
            self.0
        )
    }

    fn command(&self) -> Command {
        let mut cmd = Command::new(PKEXEC);
        cmd.args(["--disable-internal-agent", APT])
            .args(OPTIONS)
            .arg(&self.0)
            .env_clear()
            .current_dir("/")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(target_os = "linux")]
        // SAFETY: setsid is async-signal-safe. Detach from any controlling
        // terminal so package scripts cannot prompt there via /dev/tty.
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        cmd
    }

    pub(crate) async fn run(self, state: &crate::AppState) -> Result<Value, String> {
        if !available(&*state.database()?) {
            return Err(
                "System installation requires local execution, online mode, APT and Polkit.".into(),
            );
        }
        let status = self
            .command()
            .status()
            .await
            .map_err(|_| "Could not launch Linux Polkit.")?;
        self.outcome(status.code())
    }

    fn outcome(self, code: Option<i32>) -> Result<Value, String> {
        match code {
            Some(0) => Ok(json!({"package":self.0,"isError":false,"exitCode":0,"stdout":"APT completed successfully. The package may already have been installed."})),
            Some(126) => Err("Linux authentication cancelled. Do not retry or request credentials.".into()),
            Some(127) => Err("Linux authorization unavailable or denied. A desktop Polkit agent is required. Never ask for credentials.".into()),
            _ => Err("APT failed or was interrupted. Check the system package status before retrying.".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn handles_polkit_and_apt_outcomes_without_process_output() {
        let install = || Install("git".into());
        let result = install().outcome(Some(0)).unwrap();
        assert_eq!(
            crate::tool_envelope::legacy_execution_to_envelope(&result, 1)["status"],
            "success"
        );
        assert!(install()
            .outcome(Some(126))
            .unwrap_err()
            .contains("cancelled"));
        assert!(install().outcome(Some(127)).unwrap_err().contains("denied"));
        assert!(install().outcome(Some(100)).is_err());
        assert!(install().outcome(None).is_err());
    }

    #[tokio::test]
    async fn full_access_and_saved_allow_still_require_parent_chat_approval() {
        use crate::permission_rules::{
            decide_for_agent_tool, Action, Decision, Effect, Rule, RuleSet,
        };
        use crate::permissions::AccessMode;
        let dir = tempfile::tempdir().unwrap();
        let exec =
            crate::execution::LocalExecution::new(Default::default(), dir.path().to_str().unwrap())
                .unwrap();
        let tool = tool(Arc::new(exec));
        assert_eq!(tool.alias, "local_install_package");
        assert!(!tool.concurrent_read());
        let args = tool.prepare_arguments(json!({"package":"git"})).unwrap();
        assert!(tool
            .prepare_arguments(json!({"package":"git", "approved":true}))
            .is_err());
        let mut rules = RuleSet {
            rules: vec![Rule {
                action: Action::Tool,
                resource: tool.alias.clone(),
                effect: Effect::Allow,
            }],
        };
        let check =
            |rules: &RuleSet| decide_for_agent_tool(rules, AccessMode::FullAccess, &tool, &args);
        assert!(matches!(check(&rules), Decision::Ask));
        rules.rules[0].effect = Effect::Deny;
        assert!(matches!(check(&rules), Decision::Deny(_)));
        assert!(tool
            .call(args.clone())
            .await
            .unwrap_err()
            .contains("parent chat"));
    }

    #[test]
    fn rejects_shell_and_apt_directives() {
        for package in [
            "",
            "-y",
            "--help",
            "git-",
            "git+",
            "git;id",
            "git\nid",
            "$(id)",
            "git curl",
            "../a.deb",
            "git=1",
            "git:amd64",
            "git/stable",
            "a.*",
            "a.b",
            "gít",
            "git\0",
        ] {
            assert!(
                Install::parse(&json!({"package":package})).is_err(),
                "{package:?}"
            );
        }
        assert!(Install::parse(&json!({"package":"git","stdin":"secret"})).is_err());
    }
    #[test]
    fn preview_matches_isolated_argv() {
        let install = Install::parse(&json!({"package":"build-essential"})).unwrap();
        let command = install.command();
        let cmd = command.as_std();
        assert_eq!(cmd.get_program(), PKEXEC);
        assert_eq!(cmd.get_current_dir(), Some(Path::new("/")));
        let args: Vec<_> = cmd.get_args().map(|s| s.to_str().unwrap()).collect();
        assert_eq!(&args[..2], &["--disable-internal-agent", APT]);
        assert_eq!(&args[args.len() - 2..], &["--", "build-essential"]);
        assert_eq!(install.preview(), format!("{PKEXEC} {}", args.join(" ")));
    }
}
