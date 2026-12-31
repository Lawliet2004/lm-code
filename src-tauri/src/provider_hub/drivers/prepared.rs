//! An agent that is already started when its message is sent.
//!
//! Starting an ACP agent takes seconds: it signs in, loads its tools and reads
//! the saved session. That can happen while the user is still typing. Nothing
//! the user wrote is involved. This only opens the session the next turn would
//! open, and closes it again when no message follows.

use super::antigravity::{open_session, OpenSession, SessionKey};
use crate::provider_hub::commands::{from_acp, AgentCommand};
use std::{
    sync::{Arc, LazyLock, Mutex, PoisonError},
    time::Duration,
};
use tokio::{
    sync::{oneshot, watch},
    task::JoinHandle,
    time::Instant,
};

/// How long an agent waits for a message after the last sign that one is coming.
const PATIENCE: Duration = Duration::from_millis(if cfg!(test) { 700 } else { 120_000 });

/// How long an open session may take to announce its commands.
const ANNOUNCEMENT: Duration = Duration::from_secs(3);
/// How long a menu waits for them, which includes the start of the agent.
const LISTING: Duration = Duration::from_secs(60);

type Commands = Option<Result<Vec<AgentCommand>, String>>;

struct Waiting {
    key: SessionKey,
    /// Hands the session over. Dropping it closes the session instead.
    hand_over: oneshot::Sender<()>,
    task: JoinHandle<Option<OpenSession>>,
    wanted: Arc<Mutex<Instant>>,
    commands: watch::Receiver<Commands>,
}

/// One agent at a time: the one for the thread the user is writing in.
static WAITING: LazyLock<Mutex<Option<Waiting>>> = LazyLock::new(|| Mutex::new(None));

fn waiting() -> std::sync::MutexGuard<'static, Option<Waiting>> {
    WAITING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Start the agent, or keep the one that waits for the same session a little longer.
pub(super) fn prepare(key: SessionKey, name: String) {
    let mut slot = waiting();
    if let Some(current) = slot.as_ref() {
        if current.key == key && !current.task.is_finished() {
            *current.wanted.lock().unwrap_or_else(PoisonError::into_inner) = Instant::now();
            return;
        }
    }
    let (hand_over, order) = oneshot::channel();
    let (tell, commands) = watch::channel(None);
    let wanted = Arc::new(Mutex::new(Instant::now()));
    let task = tokio::spawn(wait(key.clone(), name, order, wanted.clone(), tell));
    // An agent that waited for another thread closes itself.
    *slot = Some(Waiting {
        key,
        hand_over,
        task,
        wanted,
        commands,
    });
}

/// What the agent of this session offers. Starts it like typing does, so the
/// message that follows finds it ready.
pub(super) async fn commands(key: SessionKey, name: String) -> Result<Vec<AgentCommand>, String> {
    prepare(key.clone(), name.clone());
    let list = waiting()
        .as_ref()
        .filter(|current| current.key == key)
        .map(|current| current.commands.clone());
    let gone = || format!("{name} closed before it listed its commands.");
    let mut list = list.ok_or_else(gone)?;
    let found = tokio::time::timeout(LISTING, list.wait_for(Option::is_some))
        .await
        .map_err(|_| format!("{name} did not list its commands in time."))?
        .map_err(|_| gone())?
        .clone();
    found.unwrap_or_else(|| Err(gone()))
}

async fn wait(
    key: SessionKey,
    name: String,
    mut order: oneshot::Receiver<()>,
    wanted: Arc<Mutex<Instant>>,
    tell: watch::Sender<Commands>,
) -> Option<OpenSession> {
    // A start that fails is reported by the turn, which tries again.
    let mut session = match open_session(&key, &name, None).await {
        Ok(session) => session,
        Err(error) => {
            let _ = tell.send(Some(Err(error)));
            return None;
        }
    };
    let quiet = Instant::now() + ANNOUNCEMENT;
    loop {
        if let Some(update) = session.rpc.announced.take() {
            tell.send_replace(Some(Ok(from_acp(&update))));
        }
        let silent = tell.borrow().is_none();
        let until = *wanted.lock().unwrap_or_else(PoisonError::into_inner) + PATIENCE;
        tokio::select! {
            biased;
            order = &mut order => {
                if order.is_ok() {
                    return Some(session);
                }
                break;
            }
            // Nobody has seen its commands yet, and a menu may be waiting for them.
            _ = tokio::time::sleep_until(until), if !silent => {
                if Instant::now() >= *wanted.lock().unwrap_or_else(PoisonError::into_inner) + PATIENCE {
                    break;
                }
            }
            _ = tokio::time::sleep_until(quiet), if silent => {
                tell.send_replace(Some(Ok(Vec::new())));
            }
            // Read what it announces, or it would stop to wait for a reader.
            message = session.rpc.next() => match message {
                Ok(message) => {
                    if let (Some(_), Some(id)) = (message.get("method"), message.get("id")) {
                        let _ = session.rpc.unsupported(id).await;
                    }
                }
                Err(_) => break,
            }
        }
    }
    session.discard().await;
    None
}

/// The agent that was started for exactly this session, if there is one. Waits
/// for a start that is still under way, which is always further than a new one.
pub(super) async fn take(
    key: &SessionKey,
    cancelled: &mut watch::Receiver<bool>,
) -> Option<OpenSession> {
    let found = {
        let mut slot = waiting();
        if slot.as_ref().is_some_and(|current| current.key == *key) {
            slot.take()
        } else {
            None
        }
    }?;
    found.hand_over.send(()).ok()?;
    let mut task = found.task;
    tokio::select! {
        biased;
        _ = cancelled.changed() => {
            // Killing an agent while it signs in can look like a sign-out.
            tokio::spawn(async move {
                if let Ok(Some(session)) = task.await {
                    session.discard().await;
                }
            });
            None
        }
        session = &mut task => session.ok().flatten(),
    }
}

/// The account changed. Whoever waits was signed in before that.
pub(super) fn discard() {
    waiting().take();
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::provider_hub::{
        config::save_config,
        runner::{list_agent_commands, prepare_provider_turn, run_provider_turn},
        types::{
            ConversationProviderOverride, ProviderDriverKind, ProviderHubConfig,
            ProviderInstanceConfig,
        },
    };
    use std::{fs, os::unix::fs::PermissionsExt, path::Path};

    /// Writes one line per start, session, prompt and exit.
    const AGENT: &str = r#"#!/bin/sh
echo "start $*" >> "$LOG"
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*) echo '{"id":'$id',"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"sessionCapabilities":{"close":{}}}}}';;
    *'"method":"session/new"'*) echo new >> "$LOG"; sleep 0.2
      echo '{"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"available_commands_update","availableCommands":[{"name":"goal","description":"Keep going"}]}}}'
      echo '{"id":'$id',"result":{"sessionId":"s1","models":{"currentModelId":"m","availableModels":[{"modelId":"m"}]}}}';;
    *'"method":"session/load"'*) echo load >> "$LOG"; echo '{"id":'$id',"result":{"models":{"currentModelId":"m","availableModels":[{"modelId":"m"}]}}}';;
    *'"method":"session/prompt"'*) echo prompt >> "$LOG"
      echo '{"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"text":"First part. "}}}}'
      echo '{"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"text":"Held part."}}}}'
      sleep 0.4
      echo '{"id":'$id',"result":{"stopReason":"end_turn"}}';;
    *'"method":"session/close"'*) echo close >> "$LOG"; echo '{"id":'$id',"result":{}}';;
    *) [ -n "$id" ] && echo '{"id":'$id',"result":{}}';;
  esac
done
sleep 0.3
echo exit >> "$LOG"
"#;

    struct Fixture {
        temp: tempfile::TempDir,
        state: crate::AppState,
        chosen: ConversationProviderOverride,
    }

    impl Fixture {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let state = crate::test_support::app_state(temp.path());
            let cli = temp.path().join("agent");
            let log = temp.path().join("log");
            fs::write(&log, "").unwrap();
            fs::write(&cli, AGENT.replace("$LOG", log.to_str().unwrap())).unwrap();
            fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
            let mut instance =
                ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
            instance.model = "m".into();
            instance.binary_path = cli.to_string_lossy().into_owned();
            {
                let store = state.database().unwrap();
                store
                    .save_workspace_path(temp.path().to_str().unwrap())
                    .unwrap();
                save_config(
                    &store,
                    Some(&state.vault),
                    &ProviderHubConfig {
                        default_instance_id: instance.id.clone(),
                        instances: vec![instance.clone()],
                        ..Default::default()
                    },
                )
                .unwrap();
            }
            let chosen = ConversationProviderOverride {
                instance_id: instance.id,
                ..Default::default()
            };
            Self {
                temp,
                state,
                chosen,
            }
        }
        fn thread(&self) -> String {
            self.state
                .database()
                .unwrap()
                .create_conversation()
                .unwrap()
                .id
        }
        fn log(&self) -> Vec<String> {
            fs::read_to_string(self.temp.path().join("log"))
                .unwrap()
                .lines()
                .map(|line| line.split(' ').next().unwrap().to_owned())
                .collect()
        }
        async fn prepare(&self, thread: &str) {
            prepare_provider_turn(&self.state, Some(thread), None, &self.chosen)
                .await
                .unwrap();
        }
        async fn commands(&self, thread: &str) -> Vec<String> {
            list_agent_commands(&self.state, Some(thread), None, &self.chosen)
                .await
                .unwrap()
                .into_iter()
                .map(|entry| entry.invocation)
                .collect()
        }
        async fn send(&self, thread: &str) -> (String, Vec<(Duration, String)>) {
            let began = std::time::Instant::now();
            let seen = Arc::new(Mutex::new(Vec::new()));
            let sink = seen.clone();
            let channel = tauri::ipc::Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                    let value: serde_json::Value = serde_json::from_str(&text)?;
                    let text = value["content"].as_str().unwrap_or_default();
                    let activity = value["activity"].as_str().unwrap_or_default();
                    sink.lock()
                        .unwrap()
                        .push((began.elapsed(), format!("{activity}|{text}")));
                }
                Ok(())
            });
            let (_sender, mut cancel) = watch::channel(false);
            let outcome = run_provider_turn(
                &self.state,
                &self.chosen.instance_id,
                thread,
                "private prompt",
                None,
                false,
                &channel,
                &mut cancel,
            )
            .await
            .unwrap();
            let events = seen.lock().unwrap().clone();
            (outcome.answer, events)
        }
        /// Waits for a line that was not there when the log had `from` lines.
        async fn until(&self, from: usize, line: &str) -> Vec<String> {
            for _ in 0..80 {
                let log = self.log();
                if log[from..].iter().any(|entry| entry == line) {
                    return log[from..].to_vec();
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            panic!("no {line:?} in {:?}", self.log());
        }
    }

    // The waiting agent is one per app, so its behaviors are checked in turn.
    #[tokio::test(flavor = "multi_thread")]
    async fn an_agent_started_while_typing_serves_only_the_message_it_was_started_for() {
        let f = Fixture::new();
        let first = f.thread();

        // Typing starts it once, however often it is asked for.
        f.prepare(&first).await;
        f.prepare(&first).await;
        let (answer, events) = f.send(&first).await;
        assert_eq!(answer, "First part. Held part.");
        assert_eq!(f.log(), ["start", "new", "prompt"]);
        // The reader does not wait for the agent to leave, and sees why nothing happens yet.
        let said: Vec<_> = events.iter().map(|(_, text)| text.as_str()).collect();
        assert_eq!(said[..2], ["Starting Antigravity…|", "Running Antigravity…|"]);
        // The end of a burst is not held back until something else happens.
        let held = events.iter().find(|(_, text)| text.ends_with("Held part.")).unwrap().0;
        let part = events.iter().find(|(_, text)| text.contains("First part.")).unwrap().0;
        assert!(held - part < Duration::from_millis(250), "{events:?}");

        // The next start waits until the agent has saved its session.
        let mark = f.log().len();
        let _ = f.send(&first).await;
        assert_eq!(f.log()[mark..], ["exit", "start", "load", "prompt"]);
        let mark = f.log().len();
        f.until(mark, "exit").await;

        // Another thread has another session, so the one that waited is closed.
        let mark = f.log().len();
        f.prepare(&f.thread()).await;
        f.prepare(&first).await;
        let closed = f.until(mark, "exit").await;
        assert!(closed.contains(&"close".to_string()), "{closed:?}");
        let _ = f.send(&first).await;
        let log = f.log()[mark..].to_vec();
        assert_eq!(log.iter().filter(|line| *line == "start").count(), 2, "{log:?}");
        assert_eq!(log.last().unwrap(), "prompt");
        f.until(mark + log.len(), "exit").await;

        // No message follows, so the agent leaves without a trace.
        let late = f.thread();
        let mark = f.log().len();
        f.prepare(&late).await;
        assert_eq!(f.until(mark, "exit").await, ["start", "new", "close", "exit"]);
        // Whoever comes too late starts anew.
        let mark = f.log().len();
        let (answer, _) = f.send(&late).await;
        assert_eq!(answer, "First part. Held part.");
        f.until(mark, "exit").await;

        // The agent that lists its commands is the one the message goes to.
        let asked = f.thread();
        let mark = f.log().len();
        assert_eq!(f.commands(&asked).await, ["/goal"]);
        assert_eq!(f.commands(&asked).await, ["/goal"]);
        let _ = f.send(&asked).await;
        assert_eq!(f.log()[mark..], ["start", "new", "prompt"]);
        f.until(mark, "exit").await;

        // A sign-in or sign-out ends the wait.
        let mark = f.log().len();
        f.prepare(&f.thread()).await;
        super::super::antigravity::invalidate_profile(Some(Path::new("elsewhere")));
        assert!(!f.until(mark, "exit").await.contains(&"prompt".to_string()));

        // Where an organization's rules apply, nothing starts before the message is checked.
        let mark = f.log().len();
        let _policy = crate::enterprise::testing::Managed::with(
            serde_json::json!({"schema":"lmcode.policy/1"}),
        );
        f.prepare(&f.thread()).await;
        assert!(f.commands(&f.thread()).await.is_empty());
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(f.log().len(), mark);
    }
}
