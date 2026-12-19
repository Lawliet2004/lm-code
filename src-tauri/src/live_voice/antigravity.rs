//! ACP does not advertise a duplex voice stream. Run the interactive client
//! against the ACP conversation and let it own the microphone and playback.
use super::*;
use crate::{provider_hub::drivers::antigravity::acp_mode, terminal_ui};
use portable_pty::CommandBuilder;

type History = Vec<(String, String)>;

async fn load(agent: &Agent, saved: Option<&str>) -> Result<(String, History), String> {
    let mut rpc = Rpc::from_invocation(&agent.invocation, "Antigravity")?;
    let result=async{
        rpc.call("initialize",json!({"protocolVersion":1,"clientInfo":{"name":"lm-code","version":env!("CARGO_PKG_VERSION")},"clientCapabilities":{}})).await?;
        let mut history=History::new();
        let sid=if let Some(sid)=saved{
            let id=rpc.request("session/load",json!({"sessionId":sid,"cwd":agent.invocation.cwd,"mcpServers":[]})).await?;
            loop{
                let msg=rpc.next().await?;
                if msg.get("method").is_none() && msg["id"]==id{
                    if let Some(error)=msg.get("error"){return Err(error["message"].as_str().unwrap_or("Antigravity could not load the saved conversation.").to_string())}
                    break;
                }
                if let Some(key)=msg.get("id"){rpc.unsupported(key).await?;continue}
                if msg["method"]=="session/update" && msg["params"]["sessionId"]==sid{
                    collect(&mut history,&msg["params"]["update"]);
                }
            }
            sid.to_string()
        }else{
            let session=rpc.call("session/new",json!({"cwd":agent.invocation.cwd,"mcpServers":[]})).await?;
            session["sessionId"].as_str().ok_or("Missing Antigravity session ID.")?.to_string()
        };
        let _=timeout(Duration::from_secs(1),rpc.call("session/close",json!({"sessionId":sid}))).await;
        Ok((sid,history))
    }.await;
    rpc.stop().await;
    result
}

fn collect(history: &mut History, update: &Value) {
    let role = match update["sessionUpdate"].as_str() {
        Some("user_message_chunk") => "user",
        Some("agent_message_chunk") => "assistant",
        _ => return,
    };
    let Some(text) = update["content"]["text"].as_str() else {
        return;
    };
    if let Some((_, content)) = history.last_mut().filter(|(r, _)| r == role) {
        content.push_str(text);
    } else {
        history.push((role.into(), text.into()))
    }
}

// ACP replays chunks. Compare the coalesced prefix, including a possible
// continuation of the last speaker, before importing only this call's tail.
fn tail(before: &History, mut after: History) -> Result<History, String> {
    if before.is_empty() {
        return Ok(after);
    }
    let n = before.len() - 1;
    if after.len() <= n
        || before[..n] != after[..n]
        || before[n].0 != after[n].0
        || !after[n].1.starts_with(&before[n].1)
    {
        return Err("Antigravity history changed. The original session is still linked.".into());
    }
    after[n].1.drain(..before[n].1.len());
    Ok(after
        .into_iter()
        .skip(n)
        .filter(|(_, t)| !t.trim().is_empty())
        .collect())
}

fn command(agent: &Agent, sid: &str) -> CommandBuilder {
    let inv = &agent.invocation;
    let mut cmd = CommandBuilder::new(&inv.executable);
    cmd.cwd(&inv.cwd);
    cmd.env("TERM", "xterm-256color");
    for key in &inv.env_removals {
        cmd.env_remove(key)
    }
    for (k, v) in &inv.env_vars {
        cmd.env(k, v)
    }
    cmd.arg("--conversation");
    cmd.arg(sid);
    let mode = acp_mode(&agent.instance.approval_mode);
    if matches!(mode, "auto" | "accept-edits" | "plan") {
        cmd.arg("--mode");
        cmd.arg(mode)
    } else {
        // Interactive agy defaults to auto on newer installs. Its documented
        // spelling for the ACP default review mode is the empty string.
        cmd.arg("--settings");
        cmd.arg(r#"{"agentMode":""}"#);
    }
    if inv.args.iter().any(|a| a == "--sandbox") {
        cmd.arg("--sandbox")
    }
    if mode == "auto"
        && inv
            .args
            .iter()
            .any(|a| a == "--dangerously-skip-permissions")
    {
        cmd.arg("--dangerously-skip-permissions")
    }
    if !agent.instance.model.is_empty() {
        cmd.arg("--model");
        cmd.arg(&agent.instance.model)
    }
    if !agent.instance.reasoning_effort.is_empty() {
        cmd.arg("--effort");
        cmd.arg(&agent.instance.reasoning_effort)
    }
    cmd
}

pub(super) async fn run(call: &mut Call, agent: Agent) -> Result<(), String> {
    let app = call.app.clone();
    let state = app.state::<AppState>();
    let profile_dir =
        crate::provider_hub::drivers::antigravity::profile_dir_from_args(&agent.invocation.args);
    let _session_guard =
        crate::provider_hub::drivers::antigravity::enter_session(profile_dir.as_deref());
    let (sid, before) = tokio::select! {
        _=&mut call.cancel=>return Ok(()),
        loaded=timeout(Duration::from_secs(30),load(&agent,agent.saved.as_deref()))=>loaded.map_err(|_|"Antigravity session timed out.")??,
    };
    agent.bind(&state, &call.conversation, &sid)?;
    let cmd = command(&agent, &sid);
    let id = terminal_ui::open_agent(&state, cmd)?;
    let result = call.emit("voice/terminal", &json!({"id":id}));
    if result.is_ok() {
        loop {
            tokio::select! {
                _=&mut call.cancel=>break,
                _=tokio::time::sleep(Duration::from_millis(300))=>{
                    if terminal_ui::agent_exited(&state,&id){break}
                }
            }
        }
    }
    terminal_ui::close_agent(&state, &id)?;
    result?;
    let (_, after) = timeout(Duration::from_secs(12), load(&agent, Some(&sid)))
        .await
        .map_err(|_| "Antigravity transcript sync timed out.")??;
    for (role, text) in tail(&before, after)? {
        call.emit(
            "thread/realtime/transcript/done",
            &json!({"role":role,"text":text}),
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn imports_only_new_turns_and_no_private_thoughts() {
        let before = vec![
            ("user".into(), "a".into()),
            ("assistant".into(), "b".into()),
        ];
        let mut after = before.clone();
        for (kind, text) in [
            ("agent_thought_chunk", "hidden"),
            ("agent_message_chunk", "c"),
            ("user_message_chunk", "stop"),
        ] {
            collect(
                &mut after,
                &json!({"sessionUpdate":kind,"content":{"text":text}}),
            )
        }
        assert_eq!(
            tail(&before, after).unwrap(),
            vec![
                ("assistant".into(), "c".into()),
                ("user".into(), "stop".into())
            ]
        );
        assert!(tail(&before, vec![]).is_err());
    }
}
