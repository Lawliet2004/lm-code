//! A live correction belongs to exactly one invocation. Never retry on disconnect.
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex, PoisonError},
};
use tokio::sync::{mpsc, oneshot};

type Key = (String, String);
type Routes = HashMap<Key, Accepts>;

/// How a run takes corrections.
#[derive(Clone)]
enum Accepts {
    /// The agent confirms each one.
    Live(mpsc::Sender<Correction>),
    /// The run reads them before its next model request, and never ends without.
    Boundary(Arc<Mutex<Option<Vec<String>>>>),
}
static ROUTES: LazyLock<Mutex<Routes>> = LazyLock::new(Default::default);

pub struct Correction {
    pub text: String,
    pub receipt: oneshot::Sender<Result<(), String>>,
}

pub struct Route {
    key: Key,
    pub inbox: mpsc::Receiver<Correction>,
}

impl Route {
    pub fn new(conversation: &str, run: &str) -> Self {
        let key = (conversation.to_owned(), run.to_owned());
        let (sender, inbox) = mpsc::channel(1);
        ROUTES
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key.clone(), Accepts::Live(sender));
        Self { key, inbox }
    }
}
impl Drop for Route {
    fn drop(&mut self) {
        ROUTES
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.key);
    }
}

/// Corrections for a run that LM Code drives itself.
pub struct Mailbox {
    key: Key,
    letters: Arc<Mutex<Option<Vec<String>>>>,
}

impl Mailbox {
    pub fn new(conversation: &str, run: &str) -> Self {
        let key = (conversation.to_owned(), run.to_owned());
        let letters = Arc::new(Mutex::new(Some(Vec::new())));
        ROUTES
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(key.clone(), Accepts::Boundary(letters.clone()));
        Self { key, letters }
    }
    fn open(&self) -> std::sync::MutexGuard<'_, Option<Vec<String>>> {
        self.letters.lock().unwrap_or_else(PoisonError::into_inner)
    }
    pub fn take(&self) -> Vec<String> {
        self.open().as_mut().map(std::mem::take).unwrap_or_default()
    }
    /// The run wants to end. False when something arrived that it has not read.
    pub fn close_if_empty(&self) -> bool {
        let mut letters = self.open();
        let empty = letters.as_ref().is_none_or(Vec::is_empty);
        if empty {
            *letters = None;
        }
        empty
    }
    /// Accept nothing more, and return what the run never read.
    pub fn close(&self) -> Vec<String> {
        self.open().take().unwrap_or_default()
    }
}

impl Drop for Mailbox {
    fn drop(&mut self) {
        ROUTES
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.key);
    }
}

#[tauri::command]
pub async fn steer_generation(
    conversation_id: String,
    run_id: String,
    content: String,
) -> Result<(), String> {
    if content.trim().is_empty() || content.len() > 512_000 {
        return Err("Send a text correction of up to 500 KB.".into());
    }
    let route = ROUTES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&(conversation_id, run_id.clone()))
        .cloned()
        .ok_or("The agent is no longer accepting live corrections.")?;
    const FULL: &str = "The live correction could not be queued.";
    let sender = match route {
        Accepts::Live(sender) => {
            // A request to a model is checked when it is made. An agent's is not.
            crate::enterprise::agent::correction(&run_id, &content).await?;
            sender
        }
        Accepts::Boundary(letters) => {
            let mut letters = letters.lock().unwrap_or_else(PoisonError::into_inner);
            let letters = letters
                .as_mut()
                .ok_or("The model is no longer accepting live corrections.")?;
            if letters.len() >= 8 {
                return Err(FULL.into());
            }
            letters.push(content);
            return Ok(());
        }
    };
    let (receipt, response) = oneshot::channel();
    sender
        .try_send(Correction {
            text: content,
            receipt,
        })
        .map_err(|_| FULL)?;
    tokio::time::timeout(std::time::Duration::from_secs(30), response)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_else(|| {
            Err("Delivery was not confirmed. Check the response before resending.".into())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_unchecked_correction_never_reaches_the_agent() {
        let mut route = Route::new("managed-chat", "unchecked");
        let _policy = crate::enterprise::testing::Managed::with(
            serde_json::json!({"schema":"lmcode.policy/1"}),
        );
        let sent = steer_generation("managed-chat".into(), "unchecked".into(), "hello".into());
        assert!(sent.await.unwrap_err().contains("organization"));
        assert!(route.inbox.try_recv().is_err());
    }
    #[tokio::test]
    async fn routes_only_to_exact_live_turn_and_waits_for_receipt() {
        let mut route = Route::new("chat", "live");
        let send =
            |chat: &str, run: &str| steer_generation(chat.into(), run.into(), "Keep schema".into());
        assert!(send("other", "live").await.is_err());
        assert!(send("chat", "old").await.is_err());
        let pending = tokio::spawn(send("chat", "live"));
        let request = route.inbox.recv().await.unwrap();
        assert_eq!(request.text, "Keep schema");
        assert!(!pending.is_finished());
        request.receipt.send(Ok(())).unwrap();
        pending.await.unwrap().unwrap();
        drop(route);
        assert!(send("chat", "live").await.is_err());
    }
}
