//! Other repositories the user adds to one thread, and an edit that covers
//! several of them.
//!
//! Each request is expanded into the ordinary `workspace_*` call for every
//! repository it touches. Permission rules and organization policies see
//! those calls with their own roots, so adding a repository never widens what
//! a rule allows in it.
use crate::connectors::{AgentTool, ToolView};
use crate::store::Store;
use crate::workspace::Workspace;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const READ: &str = "repositories_read";
pub const EDIT: &str = "repositories_edit";
const MAX: usize = 4;
const READS: [&str; 8] = [
    "list_files",
    "list_tree",
    "glob_files",
    "search_content",
    "read_file",
    "read_files",
    "outline",
    "file_info",
];

fn key(conversation: &str) -> String {
    format!("repositories:{conversation}")
}

pub(crate) fn saved(store: &Store, conversation: &str) -> Result<Vec<String>, String> {
    store.setting(&key(conversation))
}

pub struct Repositories {
    conversation: String,
    database: PathBuf,
    items: Vec<(String, Vec<AgentTool>, Arc<Workspace>)>,
}

impl Repositories {
    /// The repositories of a thread, without its own checkout. The second
    /// value names the ones that could not be opened.
    pub fn open(
        store: &Store,
        database: &Path,
        conversation: &str,
        current: &str,
    ) -> Result<(Option<Arc<Self>>, Vec<String>), String> {
        let current = dunce::canonicalize(current).ok();
        let (mut items, mut missing) = (Vec::<(String, Vec<AgentTool>, Arc<Workspace>)>::new(), vec![]);
        for path in saved(store, conversation)? {
            let Ok(root) = dunce::canonicalize(&path) else {
                missing.push(path);
                continue;
            };
            if Some(&root) == current.as_ref() {
                continue;
            }
            let Ok(workspace) = Workspace::open(&path) else {
                missing.push(path);
                continue;
            };
            let base = root
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| "repository".into());
            let mut name = base.clone();
            let mut copy = 2;
            while items.iter().any(|(used, _, _)| *used == name) {
                name = format!("{base}-{copy}");
                copy += 1;
            }
            let workspace = Arc::new(workspace.with_permission_store(database));
            items.push((name, workspace.clone().tools(), workspace));
        }
        let set = (!items.is_empty()).then(|| {
            Arc::new(Self {
                conversation: conversation.into(),
                database: database.into(),
                items,
            })
        });
        Ok((set, missing))
    }

    pub fn tools(self: Arc<Self>) -> Vec<AgentTool> {
        let names: Vec<&str> = self.items.iter().map(|(name, _, _)| name.as_str()).collect();
        let list = self
            .items
            .iter()
            .map(|(name, _, workspace)| format!("{name} ({})", workspace.permission_roots().0.display()))
            .collect::<Vec<_>>()
            .join(", ");
        let changes = self.items[0]
            .1
            .iter()
            .find(|tool| tool.tool.name == "apply_patch")
            .map(|tool| tool.tool.input_schema["properties"]["changes"].clone())
            .unwrap_or_else(|| json!({"type":"array"}));
        let read = ToolView {
            name: READ.into(),
            description: format!("Read one of the other repositories the user added to this thread: {list}. `tool` and `arguments` are those of the matching workspace tool, with paths relative to that repository."),
            input_schema: json!({"type":"object","properties":{
                "repository":{"type":"string","enum":names},
                "tool":{"type":"string","enum":READS},
                "arguments":{"type":"object"}
            },"required":["repository","tool","arguments"],"additionalProperties":false}),
        };
        let edit = ToolView {
            name: EDIT.into(),
            description: "Edit files in one or more of the other repositories as one operation. Each entry takes the changes of workspace_apply_patch. Edits need expected_sha256 from a fresh read. If one repository fails, the others are put back, and the result lists the state of each. Edit this thread's own checkout with the workspace tools.".into(),
            input_schema: json!({"type":"object","properties":{"edits":{"type":"array","minItems":1,"maxItems":MAX,"items":{
                "type":"object","properties":{"repository":{"type":"string","enum":names},"changes":changes},
                "required":["repository","changes"],"additionalProperties":false
            }}},"required":["edits"],"additionalProperties":false}),
        };
        [read, edit]
            .into_iter()
            .map(|tool| AgentTool::repositories(self.clone(), tool))
            .collect()
    }

    fn find(&self, name: &Value, tool: &str) -> Result<(&AgentTool, &Arc<Workspace>), String> {
        let name = name.as_str().unwrap_or_default();
        let (_, tools, workspace) = self
            .items
            .iter()
            .find(|(item, _, _)| item == name)
            .ok_or_else(|| format!("The user has not added a repository named '{name}'."))?;
        let tool = tools
            .iter()
            .find(|item| item.tool.name == tool)
            .ok_or("That tool is not available for other repositories.")?;
        Ok((tool, workspace))
    }

    /// The workspace calls a request stands for.
    pub fn calls(&self, tool: &str, args: &Value) -> Result<Vec<(&AgentTool, Value)>, String> {
        if tool == READ {
            let name = args["tool"].as_str().unwrap_or_default();
            if !READS.contains(&name) {
                return Err("That tool is not available for other repositories.".into());
            }
            let nested = self.find(&args["repository"], name)?.0;
            return Ok(vec![(nested, nested.prepare_arguments(args["arguments"].clone())?)]);
        }
        let edits = args["edits"].as_array().filter(|edits| !edits.is_empty());
        let mut seen = std::collections::HashSet::new();
        edits
            .ok_or("Name at least one repository to edit.")?
            .iter()
            .map(|edit| {
                if !seen.insert(edit["repository"].as_str()) {
                    return Err("Put all changes to one repository in a single entry.".into());
                }
                let nested = self.find(&edit["repository"], "apply_patch")?.0;
                Ok((nested, nested.prepare_arguments(json!({"changes": edit["changes"]}))?))
            })
            .collect()
    }

    /// Runs on a blocking thread.
    pub fn call(&self, tool: &str, args: Value) -> Result<Value, String> {
        let calls = self.calls(tool, &args)?;
        if tool == READ {
            let (nested, arguments) = calls.into_iter().next().ok_or("Nothing to read.")?;
            let workspace = self.find(&args["repository"], &nested.tool.name)?.1;
            return workspace.call(&nested.tool.name, arguments);
        }
        let mut targets = Vec::new();
        for (edit, (_, arguments)) in args["edits"].as_array().into_iter().flatten().zip(calls) {
            let name = edit["repository"].as_str().unwrap_or_default().to_owned();
            targets.push((name, self.find(&edit["repository"], "apply_patch")?.1.clone(), arguments));
        }
        // Saved first, so the user can undo each repository later.
        let store = Store::open_secondary(&self.database)?;
        for (name, workspace, arguments) in &targets {
            let paths: Vec<String> = arguments["changes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|change| change["path"].as_str().map(str::to_owned))
                .collect();
            let root = workspace.permission_roots().1;
            crate::snapshots::capture(&store, &self.conversation, 0, root, &paths)
                .map_err(|error| format!("Nothing was changed. The files in {name} could not be saved for undo: {error}"))?;
        }
        drop(store);
        crate::workspace::patch::transact_across(targets)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Linked {
    path: String,
    name: String,
    branch: Option<String>,
    changed: usize,
    problem: Option<String>,
}

/// Lists the other repositories of a thread. `paths` replaces the list. Only
/// this command changes it, so an agent can never add a repository.
#[tauri::command]
pub async fn thread_repositories(
    state: tauri::State<'_, crate::AppState>,
    conversation_id: String,
    paths: Option<Vec<String>>,
) -> Result<Vec<Linked>, String> {
    if let Some(paths) = paths {
        let mut unique = Vec::new();
        for path in paths {
            let root = crate::workspace_ui::bound_root(&state, &path)?;
            if !unique.contains(&root) {
                unique.push(root);
            }
        }
        if unique.len() > MAX {
            return Err(format!("Add at most {MAX} repositories to a thread."));
        }
        let before = saved(&*state.database()?, &conversation_id)?;
        for root in unique.iter().filter(|root| !before.contains(root)) {
            crate::workspace_ui::git(root, &["rev-parse", "--git-dir"])
                .await
                .map_err(|_| "Choose a project that is a Git repository, so its changes can be reviewed.")?;
        }
        if state.session_runs.is_active(&conversation_id)? {
            return Err("Wait for the response to finish.".into());
        }
        let store = state.database()?;
        if !store.conversation_exists(&conversation_id)? {
            return Err("That thread no longer exists.".into());
        }
        store.save_setting(&key(&conversation_id), &unique)?;
    }
    let list = saved(&*state.database()?, &conversation_id)?;
    let mut linked = Vec::new();
    for path in list {
        let status = crate::workspace_ui::git(&path, &["status", "--porcelain=v1", "--branch"]).await;
        let name = Path::new(&path)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.clone());
        linked.push(match status {
            Ok(text) => {
                let branch = text.lines().next().and_then(|line| line.strip_prefix("## "));
                Linked {
                    branch: branch.map(|line| line.split("...").next().unwrap_or(line).to_owned()),
                    changed: text.lines().skip(1).count(),
                    problem: None,
                    path,
                    name,
                }
            }
            Err(problem) => Linked { path, name, branch: None, changed: 0, problem: Some(problem) },
        });
    }
    Ok(linked)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::permission_rules::{decide_for_agent_tool, Action, Decision, Effect, Rule, RuleSet};
    use sha2::{Digest, Sha256};

    struct Fixture {
        _data: tempfile::TempDir,
        api: tempfile::TempDir,
        web: tempfile::TempDir,
        tools: Vec<AgentTool>,
        store: Store,
        conversation: String,
        names: [String; 2],
    }

    fn fixture() -> Fixture {
        let (data, api, web) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let database = data.path().join("test.sqlite");
        let store = Store::open(&database).unwrap();
        let conversation = store.create_conversation().unwrap().id;
        for dir in [&api, &web] {
            std::fs::write(dir.path().join("a.txt"), "old\n").unwrap();
        }
        let paths = [api.path().to_str().unwrap(), web.path().to_str().unwrap()];
        store.save_setting(&key(&conversation), &paths).unwrap();
        let (set, missing) = Repositories::open(&store, &database, &conversation, "/").unwrap();
        assert!(missing.is_empty());
        let set = set.unwrap();
        let names = [set.items[0].0.clone(), set.items[1].0.clone()];
        Fixture { _data: data, api, web, tools: set.tools(), store, conversation, names }
    }

    fn change(kind: &str, path: &str) -> Value {
        match kind {
            "create" => json!({"kind":"create","path":path,"content":"new\n"}),
            _ => json!({"kind":"edit","path":path,"expected_sha256":format!("{:x}", Sha256::digest(b"old\n")),
                "replacements":[{"old_text":"old","new_text":"new"}]}),
        }
    }

    fn read(dir: &tempfile::TempDir, path: &str) -> Option<String> {
        std::fs::read_to_string(dir.path().join(path)).ok()
    }

    #[tokio::test]
    async fn edits_every_repository_and_can_undo_each() {
        let f = fixture();
        let args = json!({"edits":[
            {"repository":f.names[0],"changes":[change("edit","a.txt")]},
            {"repository":f.names[1],"changes":[change("create","b.txt")]},
        ]});
        let result = f.tools[1].call(args).await.unwrap();
        assert_eq!(result["status"], "committed", "{result}");
        assert_eq!(read(&f.api, "a.txt").unwrap(), "new\n");
        assert_eq!(read(&f.web, "b.txt").unwrap(), "new\n");
        let saved = crate::snapshots::list(&f.store, &f.conversation).unwrap();
        assert_eq!(saved.len(), 2);
        for snapshot in saved {
            let root = crate::snapshots::snapshot_root(&f.store, &f.conversation, &snapshot).unwrap();
            let staged = crate::snapshots::stage(&f.store, &f.conversation, &snapshot.id).unwrap();
            crate::snapshots::commit(&f.store, &root, &staged.id).unwrap();
        }
        assert_eq!(read(&f.api, "a.txt").unwrap(), "old\n");
        assert_eq!(read(&f.web, "b.txt"), None);
    }

    #[tokio::test]
    async fn a_failure_in_one_repository_leaves_the_other_unchanged() {
        let f = fixture();
        // The second change passes its checks and fails when it is written.
        std::fs::write(f.web.path().join("folder"), "a file").unwrap();
        let args = json!({"edits":[
            {"repository":f.names[0],"changes":[change("edit","a.txt"), change("create","c.txt")]},
            {"repository":f.names[1],"changes":[change("create","folder/b.txt")]},
        ]});
        let result = f.tools[1].call(args).await;
        assert!(result.is_err() || result.unwrap()["isError"] == true);
        assert_eq!(read(&f.api, "a.txt").unwrap(), "old\n");
        assert_eq!(read(&f.api, "c.txt"), None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_write_that_fails_midway_puts_the_first_repository_back() {
        use std::os::unix::fs::PermissionsExt;
        let f = fixture();
        let locked = f.web.path().join("locked");
        std::fs::create_dir(&locked).unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();
        if std::fs::write(locked.join("probe"), "").is_ok() {
            return; // Root ignores permissions.
        }
        let args = json!({"edits":[
            {"repository":f.names[0],"changes":[change("edit","a.txt"), change("create","c.txt")]},
            {"repository":f.names[1],"changes":[change("create","locked/b.txt")]},
        ]});
        let result = f.tools[1].call(args).await.unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(result["isError"], true, "{result}");
        assert_eq!(result["status"], "rolled_back", "{result}");
        assert_eq!(result["repositories"][0]["status"], "rolled_back");
        assert_eq!(read(&f.api, "a.txt").unwrap(), "old\n");
        assert_eq!(read(&f.api, "c.txt"), None);
        assert_eq!(read(&f.web, "locked/b.txt"), None);
    }

    #[test]
    fn rules_apply_inside_each_repository() {
        let f = fixture();
        let mode = crate::permissions::AccessMode::FullAccess;
        let rule = |resource: String| RuleSet {
            rules: vec![Rule { action: Action::Path, resource, effect: Effect::Deny }],
        };
        let args = json!({"edits":[
            {"repository":f.names[0],"changes":[change("edit","a.txt")]},
            {"repository":f.names[1],"changes":[change("edit","a.txt")]},
        ]});
        let decide = |rules: &RuleSet, args: &Value| decide_for_agent_tool(rules, mode, &f.tools[1], args);
        assert!(matches!(decide(&RuleSet::default(), &args), Decision::Allow(_)));
        // Only one repository is restricted, and that stops the whole edit.
        let web = format!("{}/a.txt", dunce::canonicalize(f.web.path()).unwrap().display());
        assert!(matches!(decide(&rule(web.clone()), &args), Decision::Deny(_)));
        let alone = json!({"edits":[args["edits"][0]]});
        assert!(matches!(decide(&rule(web), &alone), Decision::Allow(_)));
        let unknown = json!({"edits":[{"repository":"elsewhere","changes":[change("edit","a.txt")]}]});
        assert!(matches!(decide(&RuleSet::default(), &unknown), Decision::Deny(_)));
        assert!(!f.tools[1].trusted_read() && f.tools[0].trusted_read());
        let write = json!({"repository":f.names[0],"tool":"write_file","arguments":{"path":"x","content":"y"}});
        assert!(matches!(decide_for_agent_tool(&RuleSet::default(), mode, &f.tools[0], &write), Decision::Deny(_)));
    }
}
