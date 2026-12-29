//! Questions the organization's rules require the user to answer.

use crate::approval::Approvals;
use serde_json::json;
use std::sync::{LazyLock, OnceLock};
use std::time::Duration;
use tauri::Emitter;

const WAIT: Duration = Duration::from_secs(300);

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static PENDING: LazyLock<Approvals> = LazyLock::new(Approvals::default);

pub fn attach(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

/// Tell the user something without asking.
pub fn notice(message: &str) {
    if let Some(app) = APP.get() {
        let _ = app.emit_to("main", "enterprise-notice", json!({"message": message}));
    }
}

/// Tell open settings pages that the policy or its state changed.
pub fn changed() {
    if let Some(app) = APP.get() {
        let _ = app.emit_to("main", "enterprise-changed", ());
    }
}

/// Removes the dialog when the question ends for any reason, including a
/// cancelled request.
struct Open(String);
impl Drop for Open {
    fn drop(&mut self) {
        PENDING.remove(&self.0);
        if let Some(app) = APP.get() {
            let _ = app.emit_to("main", "enterprise-prompt-closed", json!({"id": self.0}));
        }
    }
}

/// Ask for a confirmation. Silence, a closed window and an error all mean no.
pub async fn confirm(title: &str, message: &str, conversation: Option<&str>) -> bool {
    #[cfg(test)]
    if let Some(answer) = tests::next_answer() {
        return answer;
    }
    let (Some(app), Ok((id, answer))) = (APP.get(), PENDING.request()) else {
        return false;
    };
    let open = Open(id);
    let question =
        json!({"id": open.0, "title": title, "message": message, "conversationId": conversation});
    if app.emit_to("main", "enterprise-prompt", question).is_err() {
        return false;
    }
    matches!(tokio::time::timeout(WAIT, answer).await, Ok(Ok(true)))
}

pub fn resolve(id: &str, allow: bool) -> Result<(), String> {
    PENDING.resolve(id, allow)
}

#[cfg(test)]
pub(crate) mod tests {
    use std::cell::RefCell;

    thread_local! {
        static ANSWERS: RefCell<Vec<bool>> = const { RefCell::new(Vec::new()) };
    }
    /// Answers for the questions of the current test, in order.
    pub fn answer(answers: &[bool]) {
        ANSWERS.with(|list| *list.borrow_mut() = answers.iter().rev().copied().collect());
    }
    pub fn next_answer() -> Option<bool> {
        ANSWERS.with(|list| list.borrow_mut().pop())
    }
    pub fn unanswered() -> usize {
        ANSWERS.with(|list| list.borrow().len())
    }
}
