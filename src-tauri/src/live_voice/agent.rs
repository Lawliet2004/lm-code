//! Voice and text share the same provider identity, workspace and resumable session.
use super::*;
use crate::provider_hub::types::{CliInvocation, ProviderInstanceConfig};
use std::{collections::HashMap, path::PathBuf};

pub(super) struct Agent {
    pub instance: ProviderInstanceConfig,
    pub invocation: CliInvocation,
    pub saved: Option<String>,
}

impl Agent {
    pub async fn resolve(
        state: &AppState,
        conversation: &str,
        id: &str,
        plan: bool,
    ) -> Result<Self, String> {
        let (mut instance, saved, cwd, cfg) = {
            let store = state.database()?;
            if store.pending_turn(conversation)?.is_some() {
                return Err("Resolve the unsent message before starting voice.".into());
            }
            let cfg = config::load_config(&store, Some(&state.vault))?;
            let ws = crate::workspace_ui::task_workspace(&store, conversation)?
                .unwrap_or(store.workspace_path()?);
            let project = crate::workspace_ui::project_at_path(&store, &ws)?;
            if !cfg.is_instance_enabled_for_project(id, project.as_ref().map(|p| p.id.as_str())) {
                return Err("This account is disabled for this project.".into());
            }
            if ws.trim().is_empty() || !PathBuf::from(&ws).is_dir() {
                return Err("Select a project folder for voice coding.".into());
            }
            let mut instance = cfg
                .instance(id)
                .cloned()
                .ok_or("Select a connected account.")?;
            instance.enabled = true;
            if config::effective_instance_id(&store, Some(&state.vault), conversation)? != id {
                return Err("The conversation account changed. Reopen voice in this chat.".into());
            }
            if let Some(ov) = config::conversation_override(&store, conversation)? {
                if let Some(model) = ov.model.filter(|m| !m.trim().is_empty()) {
                    instance.model = model
                }
                if let Some(effort) = ov.reasoning_effort {
                    instance.reasoning_effort = effort
                }
                if let Some(mode) = ov.approval_mode.filter(|m| !m.is_empty()) {
                    instance.approval_mode = mode
                }
            }
            if plan {
                instance.approval_mode = "plan".into()
            }
            (
                instance,
                config::load_external_session(&store, conversation, id)?,
                PathBuf::from(ws),
                cfg,
            )
        };
        // Speech is not measured, so the check itself is the whole record.
        drop(crate::enterprise::agent::begin(state, &cfg, &mut instance, "", &cwd).await?);
        codex::select_cli(&mut instance).await;
        let env = config::resolve_instance_env(&instance, Some(&state.vault));
        let driver = provider_hub::drivers::registry()
            .get(instance.driver)
            .ok_or("Missing voice driver.")?;
        let invocation =
            driver.build_cli_invocation(&instance, &env, "", &cwd, saved.as_deref())?;
        Ok(Self {
            instance,
            invocation,
            saved,
        })
    }
    pub fn bind(&self, state: &AppState, conversation: &str, tid: &str) -> Result<(), String> {
        if tid.is_empty()
            || tid.len() > 256
            || tid.chars().any(char::is_control)
            || self.saved.as_deref().is_some_and(|saved| saved != tid)
        {
            return Err("The provider did not resume the requested conversation.".into());
        }
        let store = state.database()?;
        let id = &self.instance.id;
        if config::effective_instance_id(&store, Some(&state.vault), conversation)? != *id {
            return Err("The conversation account changed.".into());
        }
        config::save_external_session(&store, conversation, id, Some(tid))
    }
    pub fn thread(&self) -> (&'static str, Value) {
        let (approval, sandbox) = codex::thread_policy(&self.instance.approval_mode);
        let mut params = json!({"cwd":self.invocation.cwd,"approvalPolicy":approval,"approvalsReviewer":"user","sandbox":sandbox});
        if !self.instance.model.trim().is_empty() {
            params["model"] = json!(self.instance.model)
        }
        if !self.instance.reasoning_effort.is_empty() {
            params["config"] = json!({"model_reasoning_effort":self.instance.reasoning_effort})
        }
        if let Some(tid) = &self.saved {
            params["threadId"] = json!(tid);
            params["excludeTurns"] = json!(true);
            ("thread/resume", params)
        } else {
            ("thread/start", params)
        }
    }
}

#[derive(Default)]
pub(super) struct Work {
    turn: Option<String>,
    requests: HashMap<String, (Value, String, Value)>,
    pub read_only: bool,
}

pub(super) enum Control {
    Mute(bool),
    Interrupt,
    Decide(String, bool),
}

impl Work {
    pub fn request(&mut self, msg: &Value) -> Option<Value> {
        let method = msg["method"].as_str()?;
        if !matches!(
            method,
            "item/commandExecution/requestApproval"
                | "item/fileChange/requestApproval"
                | "item/permissions/requestApproval"
        ) {
            return None;
        }
        let key = uuid::Uuid::new_v4().to_string();
        let p = &msg["params"];
        self.requests.insert(
            key.clone(),
            (msg["id"].clone(), method.into(), p["permissions"].clone()),
        );
        Some(json!({"key":key,"kind":method.split('/').nth(1),"details":p}))
    }
    pub fn decide(&mut self, key: &str, allow: bool) -> Option<Value> {
        let (id, method, permissions) = self.requests.remove(key)?;
        let allow = allow && !self.read_only;
        let result = if method == "item/permissions/requestApproval" {
            json!({"permissions":if allow {permissions}else{json!({})},"scope":"turn"})
        } else {
            json!({"decision":if allow{"accept"}else{"decline"}})
        };
        Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
    }
    pub async fn control(
        &mut self,
        rpc: &mut Rpc,
        tid: &str,
        control: Control,
    ) -> Result<(), String> {
        match control {
            Control::Mute(_) => return Err("Invalid microphone control.".into()),
            Control::Interrupt => {
                if let Some(turn) = &self.turn {
                    rpc.request("turn/interrupt", json!({"threadId":tid,"turnId":turn}))
                        .await?;
                }
            }
            Control::Decide(key, allow) => {
                if let Some(reply) = self.decide(&key, allow) {
                    rpc.send(reply).await?
                }
            }
        }
        Ok(())
    }
}

impl Call {
    pub(super) fn activity(&mut self, method: &str, p: &Value) -> Result<(), String> {
        let item = &p["item"];
        match method {
            "turn/started" => {
                self.work.turn = p["turn"]["id"].as_str().map(str::to_owned);
                self.emit(
                    "voice/work",
                    &json!({"active":true,"label":"Working on your request"}),
                )
            }
            "turn/completed" => {
                if self.work.turn.as_deref() != p["turn"]["id"].as_str() {
                    return Ok(());
                }
                self.work.turn = None;
                self.work.requests.clear();
                self.emit("voice/work",&json!({"active":false,"label":p["turn"]["error"]["message"].as_str().unwrap_or(match p["turn"]["status"].as_str(){Some("interrupted")=>"Interrupted",Some("failed")=>"Task failed",_=>"Task complete"})}))
            }
            "item/started" => {
                let label = match item["type"].as_str() {
                    Some("reasoning") => "Thinking",
                    Some("commandExecution") => {
                        item["command"].as_str().unwrap_or("Running command")
                    }
                    Some("fileChange") => "Editing files",
                    Some("mcpToolCall") => item["tool"].as_str().unwrap_or("Using a tool"),
                    Some("webSearch") => "Searching the web",
                    Some("agentMessage") => "Responding",
                    _ => return Ok(()),
                };
                self.emit("voice/work", &json!({"active":true,"label":label}))
            }
            "item/agentMessage/delta" => self.emit("voice/reply", &json!({"delta":p["delta"]})),
            "item/completed" if item["type"] == "agentMessage" => {
                if let Some(text) = item["text"].as_str().filter(|s| !s.trim().is_empty()) {
                    self.app.state::<AppState>().database()?.append_message(
                        &self.conversation,
                        "assistant",
                        text,
                        "complete",
                    )?;
                    self.emit("voice/reply", &json!({"text":text,"done":true}))?;
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_approval_is_single_use_and_plan_cannot_grant() {
        let mut work = Work::default();
        let msg = json!({"id":42,"method":"item/permissions/requestApproval","params":{"permissions":{"network":{"enabled":true}}}});
        let key = work.request(&msg).unwrap()["key"]
            .as_str()
            .unwrap()
            .to_owned();
        let reply = work.decide(&key, true).unwrap();
        assert_eq!(reply["id"], 42);
        assert_eq!(reply["result"]["scope"], "turn");
        assert!(work.decide(&key, true).is_none());
        work.read_only = true;
        let key = work.request(&msg).unwrap();
        assert_eq!(
            work.decide(key["key"].as_str().unwrap(), true).unwrap()["result"]["permissions"],
            json!({})
        );
    }
    #[test]
    fn resumes_the_selected_text_thread_with_its_project_and_permissions() {
        let mut agent = Agent {
            instance: ProviderInstanceConfig::default_for(ProviderDriverKind::Codex, true),
            saved: Some("existing".into()),
            invocation: CliInvocation {
                interactive: false,
                temp_files: Vec::new(),
                executable: "codex".into(),
                args: vec![],
                cwd: "project".into(),
                env_vars: vec![],
                env_removals: vec![],
                stdin_prompt: None,
            },
        };
        agent.instance.approval_mode = "ask".into();
        let (method, p) = agent.thread();
        assert_eq!(method, "thread/resume");
        assert_eq!(p["threadId"], "existing");
        assert_eq!(p["cwd"], "project");
        assert_eq!(p["sandbox"], "workspace-write");
        assert_eq!(p["approvalPolicy"], "on-request");
        agent.saved = None;
        agent.instance.approval_mode = "plan".into();
        assert_eq!(agent.thread().0, "thread/start");
        assert_eq!(agent.thread().1["sandbox"], "read-only");
    }
}
