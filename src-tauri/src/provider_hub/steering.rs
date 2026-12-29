//! A live correction belongs to exactly one invocation. Never retry on disconnect.
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};
use tokio::sync::{mpsc, oneshot};

type Key = (String, String);
type Routes = HashMap<Key, mpsc::Sender<Correction>>;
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
            .insert(key.clone(), sender);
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

#[tauri::command]
pub async fn steer_generation(
    conversation_id: String,
    run_id: String,
    content: String,
) -> Result<(), String> {
    if content.trim().is_empty() || content.len() > 512_000 {
        return Err("Send a text correction of up to 500 KB.".into());
    }
    crate::enterprise::agent::correction(&run_id, &content).await?;
    let sender = ROUTES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&(conversation_id, run_id))
        .cloned()
        .ok_or("The agent is no longer accepting live corrections.")?;
    let (receipt, response) = oneshot::channel();
    sender
        .try_send(Correction {
            text: content,
            receipt,
        })
        .map_err(|_| "The live correction could not be queued.")?;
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
