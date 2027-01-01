//! `lmcode://new?prompt=…` opens LM Code with a text in the composer. Any page or
//! program can open such an address, so it is only kept here until the window asks
//! for it. Nothing is sent, and no setting changes. The window checks and shows it.
use std::sync::{Mutex, PoisonError};
use tauri::{AppHandle, Emitter, Manager};

const SCHEME: &str = "lmcode://";
/// 8,000 characters, each written as up to twelve.
const LONGEST: usize = 100_000;

#[derive(Default)]
pub struct Waiting(Mutex<Option<String>>);

/// The address among the arguments of a start. Windows and Linux pass it that way.
pub fn among(args: impl IntoIterator<Item = String>) -> Option<String> {
    args.into_iter().skip(1).find(|arg| accepted(arg))
}

fn accepted(link: &str) -> bool {
    link.len() <= LONGEST && link.get(..SCHEME.len()).is_some_and(|start| start.eq_ignore_ascii_case(SCHEME))
}

/// Keeps the address and tells the window. A newer one replaces it.
pub fn arrived(app: &AppHandle, link: String) {
    if !accepted(&link) {
        return;
    }
    *app.state::<Waiting>().0.lock().unwrap_or_else(PoisonError::into_inner) = Some(link);
    let _ = app.emit_to("main", "lmcode://prompt-link", ());
}

#[tauri::command]
pub fn take_prompt_link(waiting: tauri::State<'_, Waiting>) -> Option<String> {
    waiting.0.lock().unwrap_or_else(PoisonError::into_inner).take()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_address_of_this_app_is_taken_from_the_arguments() {
        let found = |args: &[&str]| among(args.iter().map(|arg| arg.to_string()));
        assert_eq!(found(&["lm-code", "--flag", "lmcode://new?prompt=Hi"]).as_deref(), Some("lmcode://new?prompt=Hi"));
        assert_eq!(found(&["lm-code", "LMCODE://new"]).as_deref(), Some("LMCODE://new"));
        assert_eq!(found(&["lmcode://new"]), None);
        assert_eq!(found(&["lm-code", "https://example.com", "lmcöde://x"]), None);
        assert_eq!(found(&["lm-code", &format!("lmcode://new?prompt={}", "a".repeat(LONGEST))]), None);
    }
}
