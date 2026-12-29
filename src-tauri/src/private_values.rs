//! Values the user types for shell commands but keeps out of the conversation.
//!
//! They live in memory only, for one conversation and one hour. Commands get
//! them as environment variables. Tool results have them replaced before the
//! model or the database sees the text. A command can still transform a value
//! or send it elsewhere, which the entry form says.

use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

const LIFETIME: Duration = Duration::from_secs(60 * 60);
const MAX_VALUES: usize = 16;
/// Shorter values would match ordinary text in tool results.
const MIN_BYTES: usize = 8;
const MAX_BYTES: usize = 16 * 1024;

struct Entry {
    value: String,
    added: Instant,
}
type Values = HashMap<String, BTreeMap<String, Entry>>;
static VALUES: LazyLock<Mutex<Values>> = LazyLock::new(Default::default);

fn values() -> MutexGuard<'static, Values> {
    let mut values = VALUES.lock().unwrap_or_else(PoisonError::into_inner);
    values.retain(|_, entries| {
        entries.retain(|_, entry| entry.added.elapsed() < LIFETIME);
        !entries.is_empty()
    });
    values
}

fn check_name(name: &str) -> Result<(), String> {
    let mut chars = name.chars();
    let shaped = name.len() <= 64
        && chars.next().is_some_and(|c| c.is_ascii_uppercase())
        && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
    if !shaped {
        return Err("Use capital letters, digits and underscores, such as API_TOKEN.".into());
    }
    // These change which program runs, not what it receives.
    let reserved = ["PATH", "HOME", "ENV", "SHELLOPTS", "IFS", "PATHEXT", "COMSPEC"];
    let prefixes = ["LD_", "DYLD_", "BASH_", "GIT_", "PYTHON", "NODE_"];
    if reserved.contains(&name) || prefixes.iter().any(|prefix| name.starts_with(prefix)) {
        return Err("That name controls how commands run. Choose another one.".into());
    }
    Ok(())
}

fn set(conversation: &str, name: &str, value: String) -> Result<(), String> {
    check_name(name)?;
    if !(MIN_BYTES..=MAX_BYTES).contains(&value.len()) || value.contains('\0') {
        return Err("Enter a value of 8 bytes to 16 KB.".into());
    }
    let mut values = values();
    let entries = values.entry(conversation.into()).or_default();
    if entries.len() >= MAX_VALUES && !entries.contains_key(name) {
        return Err("Remove a private value before adding another.".into());
    }
    let added = Instant::now();
    entries.insert(name.into(), Entry { value, added });
    Ok(())
}

/// Add the conversation's values to the environment of its shell commands.
pub(crate) fn apply(conversation: &str, config: &mut crate::execution::ExecutionConfig) {
    if let Some(entries) = values().get(conversation) {
        for (name, entry) in entries {
            // A variable saved in Settings keeps its meaning.
            config
                .bash
                .environment
                .entry(name.clone())
                .or_insert_with(|| entry.value.clone());
        }
    }
}

pub(crate) fn redact(conversation: &str, result: &mut Value) {
    let mut replacements: Vec<(String, String)> = match values().get(conversation) {
        None => return,
        Some(entries) => entries
            .iter()
            .flat_map(|(name, entry)| {
                let label = format!("[private value {name}]");
                // Output that is itself JSON holds the escaped form.
                let escaped = json!(entry.value).to_string();
                let escaped = escaped[1..escaped.len() - 1].to_owned();
                let trimmed = entry.value.trim().to_owned();
                [entry.value.clone(), escaped, trimmed].map(|text| (text, label.clone()))
            })
            .filter(|(text, _)| text.len() >= MIN_BYTES)
            .collect(),
    };
    // One value may contain another.
    replacements.sort_by_key(|(text, _)| std::cmp::Reverse(text.len()));
    replace(result, &replacements);
}

fn replace(value: &mut Value, replacements: &[(String, String)]) {
    match value {
        Value::String(text) => {
            for (from, to) in replacements {
                if text.contains(from) {
                    *text = text.replace(from, to);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|item| replace(item, replacements)),
        Value::Object(fields) => fields
            .values_mut()
            .for_each(|item| replace(item, replacements)),
        _ => {}
    }
}

fn listed(conversation: &str) -> Value {
    let values = values();
    let entries = values.get(conversation).into_iter().flatten();
    entries
        .map(|(name, entry)| {
            let left = LIFETIME.saturating_sub(entry.added.elapsed());
            json!({"name": name, "minutesLeft": left.as_secs().div_ceil(60)})
        })
        .collect()
}

/// Lists names, never values. `value` adds or replaces one, `null` removes it.
#[tauri::command(async)]
pub fn private_values(
    state: tauri::State<'_, crate::AppState>,
    conversation_id: String,
    name: Option<String>,
    value: Option<String>,
) -> Result<Value, String> {
    if !state.database()?.conversation_exists(&conversation_id)? {
        return Err("Conversation not found.".into());
    }
    match (name, value) {
        (Some(name), Some(value)) => set(&conversation_id, &name, value)?,
        (Some(name), None) => {
            if let Some(entries) = values().get_mut(&conversation_id) {
                entries.remove(&name);
            }
        }
        _ => {}
    }
    Ok(listed(&conversation_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_reach_only_their_conversation_and_leave_results() {
        let (mine, other) = ("private-a", "private-b");
        let secret = "s3cret \"quoted\" value";
        set(mine, "API_TOKEN", secret.into()).unwrap();
        set(mine, "LONGER_TOKEN", format!("{secret} and more")).unwrap();
        assert!(!listed(mine).to_string().contains("s3cret"));

        let mut config: crate::execution::ExecutionConfig = Default::default();
        apply(other, &mut config);
        assert!(!config.bash.environment.contains_key("API_TOKEN"));
        apply(mine, &mut config);
        assert_eq!(config.bash.environment["API_TOKEN"], secret);

        let nested = json!({ "token": secret }).to_string();
        let mut result = json!({"data":{"stdout": format!("x {secret} and more {secret}")},"log":[nested]});
        redact(other, &mut result);
        assert!(result.to_string().contains("s3cret"));
        redact(mine, &mut result);
        assert!(!result.to_string().contains("s3cret"));
        assert_eq!(
            result["data"]["stdout"],
            "x [private value LONGER_TOKEN] [private value API_TOKEN]"
        );
    }

    #[test]
    fn names_that_steer_commands_and_short_values_are_refused() {
        for name in ["PATH", "LD_PRELOAD", "BASH_ENV", "lower", "A-B", ""] {
            assert!(set("private-c", name, "long enough".into()).is_err());
        }
        assert!(set("private-c", "API_KEY", "short".into()).is_err());
        assert_eq!(listed("private-c"), json!([]));
    }
}
