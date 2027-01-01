//! The commands and skills a connected agent has of its own.
//!
//! The agent is asked, so the list holds its built-in commands, its plugins and
//! what the project adds. Nothing the user typed is involved. Only what works
//! when it is sent as a message belongs here.

use super::{
    drivers::codex,
    drivers::native::Rpc,
    types::{CliInvocation, ProviderInstanceConfig},
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::HashSet, time::Duration};
use tokio::process::Command;
#[cfg(test)]
use super::types::ProviderDriverKind;

const PATIENCE: Duration = Duration::from_secs(20);
const MAX_COMMANDS: usize = 1000;
const MAX_DESCRIPTION: usize = 300;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentCommandKind {
    Command,
    Skill,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCommand {
    pub name: String,
    /// What the message starts with to use it, such as `/review` or `$pdf`.
    pub invocation: String,
    pub description: String,
    pub kind: AgentCommandKind,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
}

fn command(trigger: char, name: &str, description: &str, kind: AgentCommandKind) -> Option<AgentCommand> {
    let name = name.trim().trim_start_matches('/');
    if name.is_empty()
        || name.len() > 128
        || name.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    let description = description.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(AgentCommand {
        name: name.to_owned(),
        invocation: format!("{trigger}{name}"),
        description: description.chars().take(MAX_DESCRIPTION).collect(),
        kind,
        aliases: Vec::new(),
    })
}

fn collect(found: impl Iterator<Item = AgentCommand>) -> Vec<AgentCommand> {
    let mut seen = HashSet::new();
    found
        .filter(|entry| seen.insert(entry.invocation.clone()))
        .take(MAX_COMMANDS)
        .collect()
}

fn text<'a>(value: &'a Value, pointer: &str) -> Option<&'a str> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
}

/// The commands of an ACP `available_commands_update`.
pub(super) fn from_acp(update: &Value) -> Vec<AgentCommand> {
    collect(
        update["availableCommands"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|entry| {
                command(
                    '/',
                    entry["name"].as_str()?,
                    text(entry, "/description").unwrap_or_default(),
                    AgentCommandKind::Command,
                )
            }),
    )
}

/// Each message starts Claude anew. These only change the process they run in,
/// need it to stay open, or are not meant for people.
const CLAUDE_WITHOUT_EFFECT: &[&str] = &[
    "agents",
    "clear",
    "color",
    "effort",
    "extra-usage",
    "fast",
    "focus",
    "heapdump",
    "loop",
    "model",
    "reload-plugins",
    "reload-skills",
    "workflow-launch-exec",
];

fn from_claude(reply: &Value) -> Vec<AgentCommand> {
    collect(
        reply
            .pointer("/response/response/commands")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|entry| {
                let name = entry["name"].as_str()?;
                let builtin = entry["builtin"] == true;
                if name.starts_with("__") || (builtin && CLAUDE_WITHOUT_EFFECT.contains(&name)) {
                    return None;
                }
                let kind = if builtin {
                    AgentCommandKind::Command
                } else {
                    AgentCommandKind::Skill
                };
                let description = text(entry, "/menuDescription")
                    .or_else(|| text(entry, "/description"))
                    .unwrap_or_default();
                let mut found = command('/', name, description, kind)?;
                found.aliases = entry["aliases"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|alias| alias.as_str().map(str::to_owned))
                    .collect();
                Some(found)
            }),
    )
}

pub(super) async fn claude(
    invocation: &CliInvocation,
    label: &str,
) -> Result<Vec<AgentCommand>, String> {
    let mut invocation = invocation.clone();
    invocation.args.push("--no-session-persistence".into());
    let mut rpc = Rpc::from_invocation(&invocation, label)?;
    let reply = tokio::time::timeout(PATIENCE, async {
        rpc.send(json!({
            "type": "control_request",
            "request_id": "lmcode-commands",
            "request": {"subtype": "initialize"}
        }))
        .await?;
        loop {
            let message = rpc.next().await?;
            if message["type"] == "control_response" {
                return Ok::<_, String>(from_claude(&message));
            }
        }
    })
    .await;
    rpc.stop().await;
    reply.map_err(|_| format!("{label} did not list its commands in time."))?
}

fn enabled_skills(reply: &Value) -> impl Iterator<Item = &Value> {
    reply["data"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|folder| folder["skills"].as_array().into_iter().flatten())
        .filter(|skill| skill["enabled"] != false)
}

/// Codex has commands only in its terminal. `drivers/codex.rs` runs these two.
fn from_codex(reply: &Value) -> Vec<AgentCommand> {
    let own = [
        ("compact", "Summarize the conversation to free up context"),
        ("review", "Review uncommitted changes, or what you describe"),
    ];
    collect(
        own.into_iter()
            .filter_map(|(name, about)| command('/', name, about, AgentCommandKind::Command))
            .chain(enabled_skills(reply).filter_map(|skill| {
                let description = text(skill, "/interface/shortDescription")
                    .or_else(|| text(skill, "/shortDescription"))
                    .or_else(|| text(skill, "/description"))
                    .unwrap_or_default();
                command('$', skill["name"].as_str()?, description, AgentCommandKind::Skill)
            })),
    )
}

pub(super) async fn codex(
    invocation: &CliInvocation,
    label: &str,
) -> Result<Vec<AgentCommand>, String> {
    let mut rpc = Rpc::from_invocation(invocation, label)?;
    let reply = tokio::time::timeout(PATIENCE, async {
        codex::initialize(&mut rpc).await?;
        rpc.call(
            "skills/list",
            json!({"cwds":[invocation.cwd],"forceReload":true}),
        )
        .await
    })
    .await;
    rpc.stop().await;
    let reply = reply.map_err(|_| format!("{label} did not list its skills in time."))??;
    Ok(from_codex(&reply))
}

/// The skills a message to Codex names, as input items. A name alone is
/// ambiguous when two folders hold a skill with the same name.
pub(super) fn codex_skill_items(message: &str, reply: &Value) -> Vec<Value> {
    let named: HashSet<&str> = message
        .split(|c: char| c.is_whitespace() || matches!(c, '(' | ')' | '"' | '\'' | '`' | ','))
        .filter_map(|word| word.strip_prefix('$'))
        .map(|name| name.trim_end_matches(['.', '!', '?', ':', ';']))
        .collect();
    let mut seen = HashSet::new();
    enabled_skills(reply)
        .filter_map(|skill| Some((skill["name"].as_str()?, skill["path"].as_str()?)))
        .filter(|(name, _)| named.contains(name) && seen.insert(name.to_string()))
        .map(|(name, path)| json!({"type":"skill","name":name,"path":path}))
        .collect()
}

fn from_opencode(reply: &Value) -> Vec<AgentCommand> {
    collect(
        reply["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|skill| {
                command(
                    '/',
                    skill["id"].as_str()?,
                    text(skill, "/description").unwrap_or_default(),
                    AgentCommandKind::Skill,
                )
            }),
    )
}

/// `opencode run` sends a command such as `/init` to the model as plain text,
/// so only skills are listed, which the model loads by name.
pub(super) async fn opencode(
    instance: &ProviderInstanceConfig,
    invocation: &CliInvocation,
) -> Result<Vec<AgentCommand>, String> {
    let label = instance.effective_display_name();
    let mut path = reqwest::Url::parse("http://opencode/api/skill").map_err(|e| e.to_string())?;
    path.query_pairs_mut()
        .append_pair("location[directory]", &invocation.cwd.to_string_lossy());
    let path = format!("{}?{}", path.path(), path.query().unwrap_or_default());
    let standalone = invocation.args.iter().any(|arg| arg == "--standalone");
    let mut server = Vec::new();
    let mut args = instance.launch_args.iter();
    while let Some(arg) = args.next() {
        if arg.starts_with("--server=") {
            server.push(arg.clone());
        } else if arg == "--server" {
            server.push(arg.clone());
            server.extend(args.next().cloned());
        }
    }
    // A server that has just started has not read its skills yet, and answers
    // with none or a few. The list is complete once it stops growing.
    let mut last = Vec::new();
    for _ in 0..8 {
        let mut cmd = Command::new(&invocation.executable);
        cmd.current_dir(&invocation.cwd).arg("api").args(&server).args([
            "GET",
            path.as_str(),
        ]);
        cmd.envs(invocation.env_vars.iter().filter(|(key, _)| {
            // Another data folder means a private server for every request, which
            // would never get to read them. Skills do not depend on that folder.
            !(standalone && key == "XDG_DATA_HOME")
        }).map(|(key, value)| (key, value)))
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true);
        let output = tokio::time::timeout(PATIENCE, cmd.output())
            .await
            .map_err(|_| format!("{label} did not list its skills in time."))?
            .map_err(|error| format!("Could not start {label}: {error}"))?;
        let reply: Value = serde_json::from_slice(&output.stdout)
            .map_err(|_| format!("This version of {label} cannot list its skills."))?;
        let found = from_opencode(&reply);
        if !found.is_empty() && found.len() == last.len() {
            return Ok(found);
        }
        last = found;
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    Ok(last)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn invocations(list: &[AgentCommand]) -> Vec<&str> {
        list.iter().map(|entry| entry.invocation.as_str()).collect()
    }

    #[test]
    fn acp_commands_keep_their_names_and_drop_what_cannot_be_typed() {
        let list = from_acp(&json!({"availableCommands":[
            {"name":"goal","description":"Run until\n the goal is done."},
            {"name":"/compact"}, {"name":"goal"}, {"name":"two words"}, {"name":""}, {}
        ]}));
        assert_eq!(invocations(&list), ["/goal", "/compact"]);
        assert_eq!(list[0].description, "Run until the goal is done.");
        assert!(from_acp(&json!({})).is_empty());
    }

    #[test]
    fn claude_lists_what_has_an_effect_in_a_single_message() {
        let list = from_claude(&json!({"response":{"response":{"commands":[
            {"name":"compact","description":"Free up context","builtin":true},
            {"name":"code-review","description":"Long","menuDescription":"Short","aliases":["review"],"builtin":true},
            {"name":"model","description":"Set the model","builtin":true},
            {"name":"__remote-workflow","builtin":true},
            {"name":"model-notes:model","description":"Mine"},
            {"name":"loop","description":"A project skill with a built-in's name"}
        ]}}}));
        assert_eq!(invocations(&list), ["/compact", "/code-review", "/model-notes:model", "/loop"]);
        assert_eq!(list[1].description, "Short");
        assert_eq!(list[1].aliases, ["review"]);
        assert_eq!(list[0].kind, AgentCommandKind::Command);
        assert_eq!(list[2].kind, AgentCommandKind::Skill);
    }

    #[test]
    fn codex_skills_use_a_dollar_and_name_one_file() {
        let reply = json!({"data":[{"skills":[
            {"name":"pdf:pdf","description":"Long","interface":{"shortDescription":"Short"},"path":"/a","enabled":true},
            {"name":"polish","description":"First","path":"/b","enabled":true},
            {"name":"polish","description":"Second","path":"/c","enabled":true},
            {"name":"off","description":"Off","path":"/d","enabled":false}
        ]}]});
        let list = from_codex(&reply);
        assert_eq!(invocations(&list), ["/compact", "/review", "$pdf:pdf", "$polish"]);
        assert_eq!(list[2].description, "Short");

        assert_eq!(
            codex_skill_items("Use $polish, then ($pdf:pdf). Not $off or $HOME", &reply),
            [json!({"type":"skill","name":"pdf:pdf","path":"/a"}), json!({"type":"skill","name":"polish","path":"/b"})]
        );
        assert!(codex_skill_items("costs $5, polish", &reply).is_empty());
    }

    #[test]
    fn opencode_lists_skills_by_id() {
        let list = from_opencode(&json!({"data":[{"id":"goal","name":"Goal","description":"Track","content":"…"}]}));
        assert_eq!(invocations(&list), ["/goal"]);
        assert_eq!(list[0].kind, AgentCommandKind::Skill);
    }
}

/// A thread in the project `LMCODE_LIVE_PROJECT` names, which has a skill
/// `pongtest` that answers with PONG-42.
#[cfg(test)]
fn live_thread(data: &std::path::Path, kinds: &[ProviderDriverKind]) -> (crate::AppState, String) {
    use super::{config::save_config, types::ProviderHubConfig};
    let folder = std::env::var("LMCODE_LIVE_PROJECT").expect("LMCODE_LIVE_PROJECT");
    let state = crate::test_support::app_state(data);
    let thread = {
        let store = state.database().unwrap();
        store.save_workspace_path(&folder).unwrap();
        let instances: Vec<_> = kinds
            .iter()
            .map(|kind| ProviderInstanceConfig::default_for(*kind, true))
            .collect();
        let config = ProviderHubConfig {
            default_instance_id: instances[0].id.clone(),
            instances,
            ..Default::default()
        };
        save_config(&store, Some(&state.vault), &config).unwrap();
        store.create_conversation().unwrap().id
    };
    (state, thread)
}

/// Asks the agents installed on this computer. No message is sent.
#[cfg(test)]
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs signed-in agents"]
async fn live_agents_list_their_commands() {
    use super::{runner::list_agent_commands, types::ConversationProviderOverride};
    let temp = tempfile::tempdir().unwrap();
    let kinds = [
        ProviderDriverKind::Claude,
        ProviderDriverKind::Codex,
        ProviderDriverKind::Antigravity,
        ProviderDriverKind::OpenCode,
    ];
    let (state, thread) = live_thread(temp.path(), &kinds);
    for kind in kinds {
        let chosen = ConversationProviderOverride {
            instance_id: kind.id().into(),
            ..Default::default()
        };
        let began = std::time::Instant::now();
        let list = list_agent_commands(&state, Some(&thread), None, &chosen).await;
        let list = list.unwrap_or_else(|error| panic!("{}: {error}", kind.id()));
        let names: Vec<_> = list.iter().map(|entry| entry.invocation.as_str()).collect();
        println!("{} {:?} {} {names:?}", kind.id(), began.elapsed(), names.len());
        assert!(names.iter().any(|name| name[1..] == *"pongtest"), "{}", kind.id());
    }
}

/// Runs a skill and Codex's own commands as messages. Uses the account.
#[cfg(test)]
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a signed-in Codex and sends messages"]
async fn live_codex_runs_its_skills_and_commands() {
    let temp = tempfile::tempdir().unwrap();
    let (state, thread) = live_thread(temp.path(), &[ProviderDriverKind::Codex]);
    for (message, expected) in [
        ("$pongtest hi", "PONG-42 hi"),
        ("/compact", "Compacted the conversation."),
        ("/review", ""),
    ] {
        let channel = tauri::ipc::Channel::new(|_| Ok(()));
        let (_stop, mut cancel) = tokio::sync::watch::channel(false);
        let answer = super::runner::run_provider_turn(
            &state, "codex", &thread, message, None, false, &channel, &mut cancel,
        )
        .await
        .unwrap_or_else(|error| panic!("{message}: {error}"))
        .answer;
        println!("{message} -> {answer}");
        assert!(!answer.trim().is_empty() && answer.contains(expected), "{message}");
    }
}
