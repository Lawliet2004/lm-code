use crate::store::{Conversation, ConversationTools, Message, Store};
use serde::Serialize;
use std::{io::Write, path::Path};

const MAX_EXPORT_BYTES: usize = 64 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    schema_version: u32,
    exported_at: i64,
    conversation: Conversation,
    tool_selection: ConversationTools,
    messages: Vec<Message>,
    presentations: Vec<crate::presentation::Record>,
}

fn snapshot(store: &Store, id: &str, only: Option<Vec<String>>) -> Result<Snapshot, String> {
    let conversation = store.conversation(id)?.ok_or("Thread no longer exists.")?;
    match only {
        Some(ids) => selected_snapshot(store, conversation, ids),
        None => snapshot_for(store, conversation),
    }
}

fn snapshot_for(store: &Store, conversation: Conversation) -> Result<Snapshot, String> {
    let messages = store.messages(&conversation.id)?;
    let presentations = store.presentations(&conversation.id)?;
    assemble(store, conversation, messages, presentations)
}

/// Bookmarked messages only. The rest of the thread is never read.
fn selected_snapshot(
    store: &Store,
    conversation: Conversation,
    mut ids: Vec<String>,
) -> Result<Snapshot, String> {
    ids.sort_unstable();
    ids.dedup();
    let messages = store.selected_messages(&conversation.id, &ids)?;
    if ids.is_empty() || messages.len() != ids.len() {
        return Err("Some bookmarked messages are no longer available.".into());
    }
    let presentations = store.selected_presentations(&conversation.id, &ids)?;
    assemble(store, conversation, messages, presentations)
}

fn assemble(
    store: &Store,
    conversation: Conversation,
    messages: Vec<Message>,
    presentations: Vec<crate::presentation::Record>,
) -> Result<Snapshot, String> {
    Ok(Snapshot {
        schema_version: 2,
        exported_at: crate::store::now(),
        tool_selection: store.conversation_tools(&conversation.id)?,
        conversation,
        messages,
        presentations,
    })
}

struct BoundedOutput(Vec<u8>);
impl Write for BoundedOutput {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if self.0.len().saturating_add(bytes.len()) > MAX_EXPORT_BYTES {
            return Err(std::io::Error::other("Conversation export exceeds 64 MiB."));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn render(snapshot: &Snapshot, extension: &str) -> Result<Vec<u8>, String> {
    let mut output = BoundedOutput(Vec::new());
    if extension == "json" {
        serde_json::to_writer_pretty(&mut output, snapshot).map_err(|error| error.to_string())?;
    } else if extension == "md" || extension == "markdown" {
        let title = snapshot.conversation.title.replace(['\r', '\n'], " ");
        writeln!(
            output,
            "# {title}\n\nConversation: {}\n\nExported at: {} (Unix milliseconds)\n",
            snapshot.conversation.id, snapshot.exported_at
        )
        .map_err(|error| error.to_string())?;
        for message in &snapshot.messages {
            writeln!(
                output,
                "## {}\n\nStatus: {} · Created at: {} (Unix milliseconds)\n",
                message.role, message.status, message.created_at
            )
            .map_err(|error| error.to_string())?;
            if let Some(error) = &message.error {
                writeln!(output, "Response error: {error}\n").map_err(|error| error.to_string())?;
            }
            if !message.reasoning.is_empty() {
                writeln!(
                    output,
                    "### Reasoning\n\n{}\n\n### Response\n",
                    message.reasoning
                )
                .map_err(|error| error.to_string())?;
            }
            if message.role == "tool" {
                // A tool result may itself contain Markdown fences. Keep its full audit literal.
                let longest = message
                    .content
                    .split(|character| character != '`')
                    .map(str::len)
                    .max()
                    .unwrap_or(0);
                let fence = "`".repeat(longest.saturating_add(1).max(3));
                writeln!(output, "{fence}json\n{}\n{fence}\n", message.content)
                    .map_err(|error| error.to_string())?;
            } else {
                writeln!(output, "{}\n", message.content).map_err(|error| error.to_string())?;
            }
        }
    } else {
        return Err("Choose a .md, .markdown or .json file for the export.".into());
    }
    Ok(output.0)
}

fn write_snapshot(snapshot: &Snapshot, path: &Path) -> Result<(), String> {
    if !path.is_absolute() || path.file_name().is_none() {
        return Err("Choose an absolute export file path.".into());
    }
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let bytes = render(snapshot, &extension)?;
    save_bytes(path, &bytes)
}

pub(crate) fn save_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("Choose an export folder.")?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| format!("Could not create export: {error}"))?;
    temporary
        .write_all(bytes)
        .and_then(|()| temporary.as_file().sync_all())
        .map_err(|error| format!("Could not write export: {error}"))?;
    temporary
        .persist(path)
        .map_err(|error| format!("Could not save export: {}", error.error))?;
    Ok(())
}

#[tauri::command]
pub async fn export_conversation(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    path: String,
    message_ids: Option<Vec<String>>,
) -> Result<(), String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the active operation before exporting.")?;
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || {
        let snapshot = snapshot(&Store::open_secondary(&db_path)?, &id, message_ids)?;
        write_snapshot(&snapshot, Path::new(&path))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// About 25,000 tokens, which leaves room for other files in the message.
const REFERENCE: usize = 100_000;

/// A thread as text, for a message in another thread. Only the user asks for it.
#[tauri::command]
pub async fn thread_reference(state: tauri::State<'_, crate::AppState>, id: String) -> Result<String, String> {
    let path = state.db_path.clone();
    tokio::task::spawn_blocking(move || crate::provider_hub::handoff::reference(&Store::open_secondary(&path)?, &id, REFERENCE))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn export_project(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    path: String,
) -> Result<(), String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the active operation before exporting.")?;
    let path_buf = std::path::PathBuf::from(&path);
    if !path_buf.is_absolute() || path_buf.file_name().is_none() {
        return Err("Choose an absolute export file path.".into());
    }
    let extension = path_buf
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || {
        let store = Store::open_secondary(&db_path)?;
        save_bytes(&path_buf, &project_bytes(&store, &id, &extension)?)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn project_bytes(store: &Store, id: &str, extension: &str) -> Result<Vec<u8>, String> {
    let tx = store
        .connection
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    let index = crate::workspace_ui::index(store)?;
    if !index.projects.iter().any(|project| project.id == id) {
        return Err("Project no longer exists.".into());
    }
    let mut output = BoundedOutput(Vec::new());
    let json = extension == "json";
    if json {
        output.write_all(b"[").map_err(|e| e.to_string())?;
    }
    let mut empty = true;
    for chat in store.list_conversations()? {
        if !index.tasks.get(&chat.id).is_some_and(|task| {
            task.project_id.as_deref() == Some(id) && !task.side_chat && task.trashed_at.is_none()
        }) {
            continue;
        }
        if !empty {
            output
                .write_all(if json { b",\n" } else { b"\n---\n" })
                .map_err(|e| e.to_string())?;
        }
        let bytes = render(&snapshot_for(store, chat)?, extension)?;
        output.write_all(&bytes).map_err(|e| e.to_string())?;
        empty = false;
    }
    if empty {
        return Err("This project has no conversations to export.".into());
    }
    if json {
        output.write_all(b"]").map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(output.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Snapshot {
        Snapshot {
            schema_version: 2,
            presentations: vec![],
            exported_at: 123,
            conversation: Conversation {
                id: "chat".into(),
                title: "Unicode 日本語".into(),
                updated_at: 100,
                provider_id: None,
                model_id: None,
                provider_selection_required: false,
            },
            tool_selection: ConversationTools::default(),
            messages: vec![
                Message {
                    metrics: None,
                    error: None,
                    id: "assistant".into(),
                    conversation_id: "chat".into(),
                    role: "assistant".into(),
                    content: "Partial answer λ".into(),
                    reasoning: "Thinking evidence".into(),
                    status: "interrupted".into(),
                    created_at: 110,
                },
                Message {
                    metrics: None,
                    error: None,
                    id: "tool".into(),
                    conversation_id: "chat".into(),
                    role: "tool".into(),
                    content: "{\"result\":\"``` hostile fence\"}".into(),
                    reasoning: String::new(),
                    status: "complete".into(),
                    created_at: 120,
                },
            ],
        }
    }
    #[test]
    fn project_export_excludes_other_projects_and_trash() {
        let store = Store::open_memory().unwrap();
        let mut index = crate::workspace_ui::WorkspaceIndex::default();
        index.projects.push(crate::workspace_ui::Project {
            id: "a".into(),
            ..Default::default()
        });
        for (i, project) in ["a", "a", "b", "a"].iter().enumerate() {
            let chat = store.create_conversation().unwrap();
            index.tasks.insert(
                chat.id,
                crate::workspace_ui::TaskMeta {
                    project_id: Some(project.to_string()),
                    trashed_at: (i == 3).then_some(10),
                    ..Default::default()
                },
            );
        }
        store.save_setting("workspace_index_v1", &index).unwrap();
        let chats: Vec<serde_json::Value> =
            serde_json::from_slice(&project_bytes(&store, "a", "json").unwrap()).unwrap();
        assert_eq!(chats.len(), 2);
    }

    #[test]
    fn bookmark_export_reads_only_the_named_messages_of_the_thread() {
        let store = Store::open_memory().unwrap();
        let chat = store.create_conversation().unwrap().id;
        let other = store.create_conversation().unwrap().id;
        let add = |chat: &str, text: &str| {
            store
                .append_message(chat, "assistant", text, "complete")
                .unwrap()
                .id
        };
        let first = add(&chat, "first");
        // A row the reader cannot decode fails any read that touches it.
        let unread = add(&chat, "not bookmarked");
        store
            .connection
            .execute("UPDATE messages SET content=x'ff' WHERE id=?1", [&unread])
            .unwrap();
        let last = add(&chat, "last");
        let foreign = add(&other, "elsewhere");
        assert!(snapshot(&store, &chat, None).is_err());

        let named = |ids: &[&String]| {
            snapshot(
                &store,
                &chat,
                Some(ids.iter().map(|id| id.to_string()).collect()),
            )
        };
        // Reading order, whatever order the bookmarks were made in.
        let chosen = named(&[&last, &first, &last]).unwrap();
        let text: Vec<_> = chosen.messages.iter().map(|m| m.content.as_str()).collect();
        assert_eq!(text, ["first", "last"]);
        assert_eq!(chosen.conversation.id, chat);
        assert!(named(&[&first, &foreign]).is_err());
        assert!(named(&[]).is_err());
        assert!(snapshot(&store, "gone", Some(vec![first])).is_err());
    }

    #[test]
    fn exports_full_json_and_readable_markdown_without_losing_audits() {
        let snapshot = fixture();
        let json: serde_json::Value =
            serde_json::from_slice(&render(&snapshot, "json").unwrap()).unwrap();
        assert_eq!(json["schemaVersion"], 2);
        assert!(json["presentations"].is_array());
        assert_eq!(json["messages"][0]["reasoning"], "Thinking evidence");
        assert_eq!(json["messages"][0]["status"], "interrupted");
        assert_eq!(json["messages"][1]["content"], snapshot.messages[1].content);
        let markdown = String::from_utf8(render(&snapshot, "md").unwrap()).unwrap();
        assert!(markdown.contains("Unicode 日本語"));
        assert!(markdown.contains("Partial answer λ"));
        assert!(markdown.contains("Status: interrupted"));
        assert!(markdown.contains("````json\n{\"result\":\"``` hostile fence\"}\n````"));
    }
    #[test]
    fn saves_and_replaces_atomically_and_preserves_destination_on_failure() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat.json");
        std::fs::write(&path, "previous export").unwrap();
        write_snapshot(&fixture(), &path).unwrap();
        let saved = std::fs::read(&path).unwrap();
        assert!(serde_json::from_slice::<serde_json::Value>(&saved).is_ok());
        let protected = dir.path().join("chat.sqlite");
        std::fs::write(&protected, "original").unwrap();
        assert!(write_snapshot(&fixture(), &protected).is_err());
        assert_eq!(std::fs::read_to_string(&protected).unwrap(), "original");
        assert!(write_snapshot(&fixture(), &dir.path().join("missing/chat.json")).is_err());
        assert!(write_snapshot(&fixture(), Path::new("relative.json")).is_err());
        let directory_target = dir.path().join("directory.json");
        std::fs::create_dir(&directory_target).unwrap();
        std::fs::write(directory_target.join("sentinel"), "preserve me").unwrap();
        assert!(write_snapshot(&fixture(), &directory_target).is_err());
        assert_eq!(
            std::fs::read_to_string(directory_target.join("sentinel")).unwrap(),
            "preserve me"
        );
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 3);
    }
}
