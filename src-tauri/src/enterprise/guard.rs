//! Applies the organization's rules to tools and files.
//!
//! These are checks inside the app. They decide what LM Code starts and reads.
//! They do not isolate a process that was allowed to run.

use super::{Compiled, Snapshot};
use lmcode_enterprise_core::audit::{AuditEvent, Category, Outcome};
use lmcode_enterprise_core::classify::{Level, Subject};
use lmcode_enterprise_core::evaluate::{PathAccess, ToolRequest};
use lmcode_enterprise_core::paths::Access;
use lmcode_enterprise_core::policy::ToolCategory;
use lmcode_enterprise_core::{Decision, Effect};
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;

/// Where the current work belongs. Code that runs outside a scope is treated
/// as unknown, and then the rules of every project apply.
#[derive(Clone, Debug, Default)]
pub struct Context {
    pub conversation: Option<String>,
    pub workspace: Option<String>,
    /// The feature that started the work, for usage reports.
    pub path: Option<&'static str>,
}

tokio::task_local! {
    static CONTEXT: Context;
}

pub async fn scope<F: std::future::Future>(context: Context, future: F) -> F::Output {
    CONTEXT.scope(context, future).await
}

pub fn context() -> Context {
    CONTEXT.try_with(Clone::clone).unwrap_or_default()
}

/// One call, described the same way at both checks.
#[derive(Clone, Copy)]
pub struct ToolCall<'a> {
    pub name: &'a str,
    /// The connector's display name, when the tool belongs to one.
    pub connector: Option<&'a str>,
    pub automation: Option<ToolCategory>,
    pub trusted_read: bool,
    pub args: &'a Value,
    pub root: Option<&'a Path>,
}

#[derive(Debug, PartialEq)]
enum Class {
    /// Bookkeeping inside the conversation, such as the todo list.
    Internal,
    Does(Vec<ToolCategory>),
    /// Not a built-in tool, so a plugin.
    Unknown,
}

fn class(call: &ToolCall<'_>) -> Class {
    use ToolCategory::*;
    if call.connector.is_some() {
        return Class::Does(vec![Mcp]);
    }
    if let Some(category) = call.automation {
        return Class::Does(vec![category]);
    }
    let name = call.name;
    let list = match name.strip_prefix("workspace_").unwrap_or(name) {
        "list_files" | "read_file" | "read_files" | "outline" | "glob_files" | "search_content"
        | "search_files" | "semantic_search" | "file_info" | "list_tree" | "document_inspect" | "document_read"
        | "media_inspect"
        | "view_image" | "notebook_read" | "project_inspect" | "file_read" | "file_search"
        | "open_preview" => {
            vec![FileRead]
        }
        "delete_file" | "delete_directory" => vec![FileDelete],
        "apply_patch" if deletes(call.args) => vec![FileWrite, FileDelete],
        "apply_patch" | "recover_patch" | "create_file" | "create_directory" | "edit_file"
        | "write_file" | "write_file_base64" | "append_file" | "multi_edit" | "edit_lines"
        | "copy_file" | "move_file" | "copy_directory" | "move_directory" | "notebook_edit"
        | "file_write" | "format_paths" | "lsp_rename" | "lsp_apply_edit" => vec![FileWrite],
        // A language server runs whatever command it advertises.
        "lsp_execute_command" => vec![Shell],
        _ if name.starts_with("lsp_") => vec![FileRead],
        "git_status" | "git_diff" | "git_history" | "worktree_list" => vec![GitRead],
        _ if name.starts_with("git_") || name.starts_with("worktree_") => vec![GitWrite],
        "shell_run"
        | "process_start"
        | "process_write"
        | "terminal_create"
        | "terminal_send"
        | "check_run"
        | "verification_run"
        | "local_execute_command" => vec![Shell],
        "run_code" | "ptc_run" => vec![Code],
        "local_install_package" => vec![PackageInstall],
        _ if name.starts_with("local_") => vec![Code],
        "subagent" | "send_message" | "workflow_run" | "ralph_run" => vec![Subagent],
        "skill_list" | "skill_load" | "skills_read_file" => vec![Skill],
        _ if name.starts_with("web_") => vec![Network],
        "tool"
        | "todo_write"
        | "todo_add"
        | "todo_update"
        | "goal_set"
        | "goal_clear"
        | "goal_status"
        | "goal_update"
        | "interrupt_agent"
        | "list_agents"
        | "list_subagent_models"
        | "terminal_close"
        | "process_poll"
        | "process_stop"
        | "check_report"
        | "verification_report"
        | "verification_compare"
        | "memory_teach"
        | "memory_recall"
        | "plan_submit"
        | "ask_user"
        | "artifact_read"
        | "preset_guide"
        | "compact_conversation"
        | "research_pause"
        | "research_resume"
        | "research_cancel"
        | "research_progress"
        | "tool_search"
        | "tool_invoke"
        | "system_time"
        | "session_rename"
        | "development_guide"
        | "organization_search"
        | "models"
        | "report_findings"
        | "list_findings"
        | "resolve_finding"
        | "task_create"
        | "task_update"
        | "task_get"
        | "task_list"
        | "task_delete"
        | "taste_recall"
        | "taste_teach"
        | "session_move" => return Class::Internal,
        _ => return Class::Unknown,
    };
    Class::Does(list)
}

fn deletes(args: &Value) -> bool {
    args["changes"].as_array().is_some_and(|changes| {
        changes.iter().filter_map(Value::as_object).any(|change| {
            ["type", "operation", "action", "kind"]
                .iter()
                .any(|key| change.get(*key).and_then(Value::as_str) == Some("delete"))
        })
    })
}

/// Every path argument as written, as an absolute path, and with links
/// resolved, so an innocent name cannot hide a protected file.
fn paths(args: &Value, root: Option<&Path>) -> Vec<String> {
    let mut found: Vec<&str> = Vec::new();
    for key in ["path", "destination", "source", "cwd"] {
        found.extend(args[key].as_str());
    }
    for key in ["paths", "files", "changes"] {
        for item in args[key].as_array().into_iter().flatten() {
            found.extend(item.as_str().or_else(|| item["path"].as_str()));
        }
    }
    let mut out = Vec::new();
    for path in found.into_iter().filter(|path| !path.is_empty()) {
        out.extend(path_forms(path, root));
    }
    out
}

fn path_forms(path: &str, root: Option<&Path>) -> Vec<String> {
    let mut forms = vec![path.to_string()];
    if let Some(root) = root {
        let absolute = root.join(path);
        if let Ok(real) = dunce::canonicalize(&absolute) {
            forms.push(real.to_string_lossy().into_owned());
        }
        forms.push(absolute.to_string_lossy().into_owned());
    }
    forms.dedup();
    forms
}

/// Hosts named by a `url` argument or written into a command.
fn hosts(args: &Value, command: Option<&str>) -> Vec<String> {
    let from_command = command
        .into_iter()
        .flat_map(|text| text.split(|c: char| c.is_whitespace() || "\"'`();|&<>".contains(c)))
        .filter_map(|word| word.find("http").map(|start| &word[start..]));
    let urls = args["urls"].as_array().into_iter().flatten();
    urls.chain([&args["url"]])
        .filter_map(Value::as_str)
        .chain(from_command)
        .filter_map(|url| {
            reqwest::Url::parse(url)
                .ok()?
                .host_str()
                .map(str::to_string)
        })
        .collect()
}

fn level(
    snapshot: &Snapshot,
    rules: &Compiled,
    workspace: Option<&str>,
    paths: &[String],
    conversation: Option<&str>,
) -> Level {
    let mut level = conversation
        .and_then(|id| snapshot.conversation_level(id))
        .unwrap_or(Level::Public);
    let projects = rules
        .projects
        .iter()
        .map(|id| Some(id.as_str()))
        .chain([None]);
    for project_id in projects {
        for path in paths.iter().map(|path| Some(path.as_str())).chain([None]) {
            level = level.max(rules.policy.classify(Subject {
                project_id,
                workspace,
                path,
                detectors: &[],
            }));
        }
    }
    level
}

/// Arguments are not rewritten, so content that would have to be redacted
/// stops the call. The model can then try again without it.
fn inspect_arguments(rules: &Compiled, args: &Value, decision: &mut Decision) {
    use lmcode_enterprise_core::dlp::Action;
    let report = rules.scanner.scan_json(&mut args.clone());
    let effect = match report.action {
        Action::Allow | Action::Warn => return,
        Action::Confirm => Effect::Ask,
        Action::Redact | Action::RequireApproval | Action::Block => Effect::Deny,
    };
    let index = report
        .findings
        .iter()
        .find(|finding| finding.action == report.action)
        .map(|finding| finding.layer)
        .or(report.opaque_layer);
    let Some(layer) = index.and_then(|index| rules.policy.layers.get(index)) else {
        return;
    };
    *decision = std::mem::take(decision).and(Decision {
        effect,
        reasons: vec![lmcode_enterprise_core::Reason {
            policy_id: layer.policy_id.clone(),
            policy_name: layer.name.clone(),
            version: layer.version,
            scope: layer.scope,
            rule: "dlp".into(),
            message: format!("The call contains {}.", report.describe()),
            effect,
        }],
    });
}

struct Checked {
    snapshot: Arc<Snapshot>,
    rules: Arc<Compiled>,
    decision: Decision,
    level: Level,
}

fn check(call: &ToolCall<'_>) -> Option<Checked> {
    let snapshot = super::current()?;
    let context = context();
    let workspace = call
        .root
        .map(|root| root.to_string_lossy().into_owned())
        .or(context.workspace);
    let rules = snapshot.rules(workspace.as_deref());
    let paths = paths(call.args, workspace.as_deref().map(Path::new));
    let command = ["command", "code", "input", "source"]
        .iter()
        .find_map(|key| call.args[*key].as_str());
    let class = class(call);
    let (categories, command) = match &class {
        Class::Internal => (vec![ToolCategory::FileRead], None),
        Class::Unknown => (vec![ToolCategory::Plugin], None),
        Class::Does(list) => {
            let runs = list
                .iter()
                .any(|kind| matches!(kind, ToolCategory::Shell | ToolCategory::Code));
            (list.clone(), command.filter(|_| runs))
        }
    };
    let hosts = hosts(call.args, command);
    let level = level(
        &snapshot,
        &rules,
        workspace.as_deref(),
        &paths,
        context.conversation.as_deref(),
    );
    let connector = call
        .connector
        .map(|name| (name, crate::connectors::preset_url(name)));
    // These tools carry their arguments to another service.
    let leaves = categories.iter().any(|kind| {
        use ToolCategory::*;
        matches!(kind, Mcp | Network | Browser | Integration)
    });
    let mut decision = Decision::default();
    if leaves && !rules.scanner.is_idle() {
        inspect_arguments(&rules, call.args, &mut decision);
    }
    for category in categories {
        let access = match category {
            ToolCategory::FileWrite | ToolCategory::FileDelete => PathAccess::Write,
            _ => PathAccess::Read,
        };
        decision = decision.and(
            rules.policy.tool(ToolRequest {
                name: call.name,
                category,
                command,
                hosts: &hosts,
                connector: connector.as_ref().map(|(name, url)| (*name, url.as_str())),
                plugin: (class == Class::Unknown).then_some(call.name),
                skill: (category == ToolCategory::Skill)
                    .then(|| {
                        ["id", "skill", "name"]
                            .iter()
                            .find_map(|key| call.args[*key].as_str())
                    })
                    .flatten(),
                paths: &paths,
                access,
                trusted_read: call.trusted_read,
                level,
            }),
        );
    }
    if class == Class::Internal {
        // The borrowed category must not decide for a tool that has none.
        decision
            .reasons
            .retain(|reason| reason.rule != "tools.categories");
        decision.effect = decision
            .reasons
            .iter()
            .map(|reason| reason.effect)
            .max()
            .unwrap_or_default();
    }
    Some(Checked {
        snapshot,
        rules,
        decision,
        level,
    })
}

/// Combine the user's own rules with the organization's. The stricter wins.
pub fn restrict(
    local: crate::permission_rules::Decision,
    call: &ToolCall<'_>,
) -> crate::permission_rules::Decision {
    use crate::permission_rules::Decision as Local;
    let Some(checked) = check(call) else {
        return local;
    };
    match (checked.decision.effect, local) {
        (_, Local::Deny(reason)) => Local::Deny(reason),
        (Effect::Deny, _) => {
            checked.refused(call);
            Local::Deny(checked.decision.explain())
        }
        (Effect::Ask, _) => Local::Ask,
        (Effect::Allow, local) => local,
    }
}

impl Checked {
    fn event(&self, call: &ToolCall<'_>, category: Category, action: &str) -> AuditEvent {
        AuditEvent::new(category, action)
            .target(format!("tool:{}", call.name))
            .project(self.rules.projects.first().cloned())
            .correlation(context().conversation)
            .with("connector", call.connector)
    }

    fn refused(&self, call: &ToolCall<'_>) {
        let event = self
            .event(call, Category::PolicyViolation, "tool.blocked")
            .decided_by(&self.decision);
        self.snapshot.record_once(event);
    }
}

/// A tool that is running. Dropping it without a result means the call was
/// cancelled.
pub struct Running {
    snapshot: Arc<Snapshot>,
    event: Option<AuditEvent>,
}

impl Running {
    pub fn finish(mut self, ok: bool) {
        self.close(if ok { "ok" } else { "failed" });
    }
    fn close(&mut self, state: &str) {
        if let Some(event) = self.event.take() {
            let _ = self.snapshot.record(event.execution(state));
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.close("cancelled");
    }
}

/// The second check, directly before a tool runs. It holds even if a caller
/// forgot the first one or the policy changed while the user was asked.
pub fn begin(call: &ToolCall<'_>) -> Result<Option<Running>, String> {
    let Some(checked) = check(call) else {
        return Ok(None);
    };
    if checked.decision.denied() {
        checked.refused(call);
        return Err(checked.decision.explain());
    }
    if checked.rules.policy.audit_required() {
        checked.snapshot.can_record()?;
    }
    // The result joins the conversation, so its level does too.
    if let Some(id) = context().conversation {
        checked.snapshot.raise(&id, checked.level)?;
    }
    let event = checked
        .event(call, Category::ToolExecution, "tool.run")
        .outcome(Outcome::Allowed);
    Ok(Some(Running {
        snapshot: checked.snapshot,
        event: Some(event),
    }))
}

/// Whether search results and listings may show the content of a file. A file
/// that needs approval is left out, because a search cannot ask for each hit.
pub struct Listing {
    rules: Arc<Compiled>,
    root: std::path::PathBuf,
}

impl Listing {
    pub fn new(root: &Path) -> Option<Self> {
        let rules = super::current()?.rules(Some(&root.to_string_lossy()));
        Some(Self {
            rules,
            root: root.into(),
        })
    }
    pub fn allows(&self, relative: &str) -> bool {
        let absolute = self.root.join(relative);
        [relative, &absolute.to_string_lossy()]
            .iter()
            .all(|path| self.rules.policy.path(path, Access::Read).allowed())
    }
}

/// A file the user picked for a prompt, or one the app opens for them.
pub fn file(root: Option<&Path>, path: &str, access: Access) -> Result<(), String> {
    let Some(snapshot) = super::current() else {
        return Ok(());
    };
    let workspace = root.map(|root| root.to_string_lossy().into_owned());
    let rules = snapshot.rules(workspace.as_deref());
    let category = match access {
        Access::Read => ToolCategory::FileRead,
        Access::Write => ToolCategory::FileWrite,
    };
    let mut decision = rules.policy.category(category);
    for form in path_forms(path, root) {
        decision = decision.and(rules.policy.path(&form, access));
    }
    if !decision.denied() {
        return Ok(());
    }
    snapshot.record_once(
        AuditEvent::new(Category::FileAccess, "file.blocked")
            .project(rules.projects.first().cloned())
            .decided_by(&decision),
    );
    Err(decision.explain())
}

/// A feature that starts without a tool call, such as a scheduled task.
pub fn feature(category: ToolCategory) -> Result<(), String> {
    let Some(snapshot) = super::current() else {
        return Ok(());
    };
    let rules = snapshot.rules(context().workspace.as_deref());
    refuse(
        &snapshot,
        &rules,
        rules.policy.category(category),
        "feature.blocked",
        category.label(),
    )
}

/// Opening a connection to a connector.
pub fn connector(name: &str, url: &str) -> Result<(), String> {
    let Some(snapshot) = super::current() else {
        return Ok(());
    };
    let rules = snapshot.rules(context().workspace.as_deref());
    let decision = rules.policy.tool(ToolRequest {
        name: "connect",
        category: ToolCategory::Mcp,
        command: None,
        hosts: &[],
        connector: Some((name, url)),
        plugin: None,
        skill: None,
        paths: &[],
        access: PathAccess::Read,
        trusted_read: false,
        level: Level::Public,
    });
    refuse(&snapshot, &rules, decision, "connector.blocked", name)
}

/// Fetching a program or a list the user asked for.
pub fn download(name: &str, host: &str) -> Result<(), String> {
    let Some(snapshot) = super::current() else {
        return Ok(());
    };
    let rules = snapshot.rules(context().workspace.as_deref());
    let hosts = [host.to_string()];
    let decision = rules.policy.tool(ToolRequest {
        name,
        category: ToolCategory::Network,
        command: None,
        hosts: &hosts,
        connector: None,
        plugin: None,
        skill: None,
        paths: &[],
        access: PathAccess::Read,
        trusted_read: false,
        level: Level::Public,
    });
    refuse(&snapshot, &rules, decision, "download.blocked", host)
}

/// The user started this, which is the approval an "ask" rule wants.
fn refuse(
    snapshot: &Snapshot,
    rules: &Compiled,
    decision: Decision,
    action: &str,
    target: &str,
) -> Result<(), String> {
    if !decision.denied() {
        return Ok(());
    }
    snapshot.record_once(
        AuditEvent::new(Category::PolicyViolation, action)
            .target(target)
            .project(rules.projects.first().cloned())
            .decided_by(&decision),
    );
    Err(decision.explain())
}

/// Commands from the app's own window. The window cannot be trusted to hide a
/// button, so the rules are applied where the command arrives.
pub fn command(name: &str, args: &Value) -> Result<(), String> {
    use ToolCategory::*;
    let Some(snapshot) = super::current() else {
        return Ok(());
    };
    let root = args["root"].as_str().filter(|root| !root.is_empty());
    let read = |path: &str| file(root.map(Path::new), path, Access::Read);
    let category = match name {
        "terminal_open" | "terminal_input" => Terminal,
        "export_conversation" | "export_project" | "save_thread_file" | "save_artifact_copy" | "save_diagnostic_report" => WorkspaceExport,
        "install_skill" => Skill,
        "set_skill_active" if args["active"] != false => Skill,
        "save_plugin" | "install_plugin_bundle" => Plugin,
        "save_local_connector" | "save_remote_connector" => Mcp,
        "save_hooks"
            if args["hooks"]
                .as_array()
                .is_some_and(|hooks| !hooks.is_empty()) =>
        {
            Hook
        }
        "try_hook" => Hook,
        "scheduled_tasks"
            if !matches!(
                args["action"].as_str(),
                Some("list" | "delete" | "disable" | "cancel" | "clear" | "deliveries" | "preview" | "import")
            ) =>
        {
            ScheduledTask
        }
        "install_browser_engine" => Browser,
        // It leaves a file outside the project.
        "browser_record" if args["action"] == "start" => WorkspaceExport,
        "workspace_git" | "draft_change_text" => GitRead,
        "workspace_git_action" => {
            let action = args["request"]["action"].as_str().unwrap_or_default();
            if action.starts_with("gh") {
                Integration
            } else if matches!(
                action,
                "history" | "commitDiff" | "hostInfo" | "branchInfo" | "currentBranch" | "branchCompare" | "syncToken" | "worktreeStatus"
            ) {
                GitRead
            } else {
                GitWrite
            }
        }
        "enter_conversation_worktree"
        | "start_thread_worktree"
        | "join_thread_worktree"
        | "leave_thread_worktree"
        | "remove_worktree"
        | "clean_worktrees"
        | "repository_clone" => GitWrite,
        // Its commits go into the project's repository.
        "open_thread_file" if args["code"] == true && !args["projectId"].is_null() => GitWrite,
        // It creates a repository on a server and pushes to it.
        "repository_publish" => {
            feature(GitWrite)?;
            Integration
        }
        "source_connections"
            if !matches!(args["request"]["action"].as_str(), Some("list" | "disconnect" | "unbind")) =>
        {
            Integration
        }
        "editor_read"
        | "editor_read_media"
        | "editor_read_pdf_text"
        | "editor_preview_file"
        | "media_open"
        | "media_preview"
        | "media_thumbnail"
        | "media_strip"
        | "media_frame"
        | "media_loudness"
        | "media_export"
        | "media_save_edit"
        | "open_in_editor"
        | "open_workspace_path"
        | "workspace_inspect" => {
            return args["path"].as_str().map_or(Ok(()), read);
        }
        "read_dropped_paths" => {
            let paths = args["paths"].as_array().into_iter().flatten();
            return paths.filter_map(Value::as_str).try_for_each(read);
        }
        "editor_save" | "editor_mutate" => {
            let change = if name == "editor_save" {
                args
            } else {
                &args["mutation"]
            };
            if change.to_string().contains("\"delete\"") {
                feature(FileDelete)?;
            }
            for path in paths(change, None) {
                file(root.map(Path::new), &path, Access::Write)?;
            }
            // A new name can turn an ordinary file into a protected one.
            return change["name"].as_str().map_or(Ok(()), |name| {
                file(root.map(Path::new), name, Access::Write)
            });
        }
        "browser_navigate" | "browser_open_window" => {
            let hosts = hosts(args, None);
            let rules = snapshot.rules(context().workspace.as_deref());
            let decision = rules.policy.tool(ToolRequest {
                name,
                category: Network,
                command: None,
                hosts: &hosts,
                connector: None,
                plugin: None,
                skill: None,
                paths: &[],
                access: PathAccess::Read,
                trusted_read: false,
                level: Level::Public,
            });
            return refuse(&snapshot, &rules, decision, "site.blocked", "browser");
        }
        _ => return Ok(()),
    };
    let rules = snapshot.rules(root);
    refuse(
        &snapshot,
        &rules,
        rules.policy.category(category),
        "command.blocked",
        name,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::enterprise::testing::Managed;
    use crate::permission_rules::Decision as Local;
    use serde_json::json;

    fn call<'a>(name: &'a str, args: &'a Value) -> ToolCall<'a> {
        ToolCall {
            name,
            connector: None,
            automation: None,
            trusted_read: false,
            args,
            root: None,
        }
    }
    fn policy(rest: Value) -> Managed {
        let mut document = json!({"schema":"lmcode.policy/1"});
        document
            .as_object_mut()
            .unwrap()
            .extend(rest.as_object().unwrap().clone());
        Managed::with(document)
    }
    /// The answer when the user's own rules and Full access allow the call.
    fn under_full_access(call: &ToolCall<'_>) -> Local {
        restrict(Local::Allow("full access"), call)
    }

    #[test]
    fn personal_use_keeps_every_local_decision() {
        let args = json!({"command":"rm -rf /"});
        for local in [Local::Allow("x"), Local::Ask, Local::Deny("no".into())] {
            assert_eq!(restrict(local.clone(), &call("shell_run", &args)), local);
        }
        assert!(begin(&call("shell_run", &args)).unwrap().is_none());
        assert!(Listing::new(Path::new("/x")).is_none());
        assert!(file(None, ".env", Access::Read).is_ok());
    }

    #[test]
    fn every_built_in_tool_has_a_known_class() {
        let args = json!({});
        let folder = tempfile::tempdir().unwrap();
        let workspace =
            Arc::new(crate::workspace::Workspace::open(folder.path().to_str().unwrap()).unwrap());
        let names = crate::harness::registry()
            .into_iter()
            .map(|spec| spec.name)
            .chain(workspace.tools().into_iter().map(|tool| tool.alias));
        let unknown: Vec<String> = names
            .filter(|name| class(&call(name, &args)) == Class::Unknown)
            .collect();
        assert_eq!(unknown, Vec::<String>::new());
    }

    #[test]
    fn organization_rules_win_over_full_access_and_never_widen_local_ones() {
        let _policy = policy(json!({"tools":{
            "categories":{"shell":"deny","fileWrite":"ask"},
            "commands":[{"pattern":"curl *","effect":"deny"}]}}));
        let none = json!({});
        let command = json!({"command":"ls"});
        assert!(matches!(
            under_full_access(&call("shell_run", &command)),
            Local::Deny(reason) if reason.contains("Managed by your organization")
        ));
        assert_eq!(
            under_full_access(&call("workspace_write_file", &none)),
            Local::Ask
        );
        assert_eq!(
            under_full_access(&call("workspace_read_file", &none)),
            Local::Allow("full access")
        );
        assert_eq!(
            restrict(Local::Ask, &call("workspace_read_file", &none)),
            Local::Ask
        );
        let refused = restrict(
            Local::Deny("mine".into()),
            &call("workspace_read_file", &none),
        );
        assert_eq!(refused, Local::Deny("mine".into()));
        // The second check stands on its own.
        assert!(begin(&call("shell_run", &command)).is_err());
        assert!(begin(&call("workspace_read_file", &none))
            .unwrap()
            .is_some());
        // A blocked category does not take the todo list with it.
        drop(_policy);
        let _policy = policy(json!({"tools":{"categories":{"fileRead":"deny"}}}));
        assert_eq!(
            under_full_access(&call("todo_add", &none)),
            Local::Allow("full access")
        );
        assert!(matches!(
            under_full_access(&call("some_plugin", &none)),
            Local::Allow(_)
        ));
    }

    #[test]
    fn a_patch_that_deletes_needs_permission_to_delete() {
        let _policy = policy(json!({"tools":{"categories":{"fileDelete":"deny"}}}));
        let kind = |kind: &str| json!({"changes":[{"type":kind,"operation":kind,"path":"a.txt"}]});
        let (edit, delete) = (kind("edit"), kind("delete"));
        assert!(matches!(
            under_full_access(&call("workspace_apply_patch", &edit)),
            Local::Allow(_)
        ));
        assert!(matches!(
            under_full_access(&call("workspace_apply_patch", &delete)),
            Local::Deny(_)
        ));
    }

    #[test]
    fn protected_files_stay_closed_through_links_commands_and_search() {
        let _policy = policy(json!({"files":{"groups":{"envFiles":"deny"}}}));
        let folder = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(folder.path()).unwrap();
        std::fs::write(root.join(".env"), "SYNTHETIC=1").unwrap();
        std::fs::write(root.join("readme.md"), "x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join(".env"), root.join("notes.txt")).unwrap();
        let blocked = |name: &str, args: Value| {
            let call = ToolCall {
                root: Some(&root),
                trusted_read: true,
                ..call(name, &args)
            };
            matches!(under_full_access(&call), Local::Deny(_)) && begin(&call).is_err()
        };
        assert!(blocked("workspace_read_file", json!({"path":".env"})));
        assert!(blocked(
            "workspace_read_files",
            json!({"files":[{"path":"readme.md"},{"path":".env"}]})
        ));
        assert!(blocked("shell_run", json!({"command":"cat .env"})));
        assert!(!blocked("workspace_read_file", json!({"path":"readme.md"})));
        #[cfg(unix)]
        assert!(blocked("workspace_read_file", json!({"path":"notes.txt"})));
        let listing = Listing::new(&root).unwrap();
        assert!(listing.allows("readme.md") && !listing.allows("deep/.env"));
        assert!(file(Some(&root), ".env", Access::Read).is_err());
        assert!(file(Some(&root), "readme.md", Access::Read).is_ok());
    }

    #[test]
    fn sites_connectors_and_plugins_follow_their_lists() {
        let _policy = policy(json!({"tools":{"blockedHosts":["evil.test"],
            "allowedConnectors":["Linear"],"allowedPlugins":["good_*"]}}));
        let denied = |call: ToolCall<'_>| matches!(under_full_access(&call), Local::Deny(_));
        assert!(denied(call(
            "web_fetch",
            &json!({"url":"https://evil.test/x"})
        )));
        assert!(denied(call(
            "shell_run",
            &json!({"command":"curl 'https://evil.test/x'"})
        )));
        assert!(!denied(call(
            "web_fetch",
            &json!({"url":"https://good.test"})
        )));
        assert!(denied(call("bad_plugin", &json!({}))) && !denied(call("good_plugin", &json!({}))));
        let empty = json!({});
        let connector = |name| ToolCall {
            connector: Some(name),
            ..call("search", &empty)
        };
        assert!(denied(connector("Notion")) && !denied(connector("Linear")));
    }

    #[test]
    fn accounts_can_be_removed_but_not_added_without_integrations() {
        let _policy = policy(json!({"tools":{"categories":{"integration":"deny"}}}));
        for (action, refused) in [("connect", true), ("owners", true), ("list", false), ("disconnect", false)] {
            let args = json!({"request":{"action":action}});
            assert_eq!(command("source_connections", &args).is_err(), refused, "{action}");
        }
        assert!(command("repository_publish", &json!({"root":"/work","request":{}})).is_err());
    }

    #[test]
    fn commands_from_the_window_follow_the_same_rules() {
        let open = json!({"root":"/work","path":"a.txt"});
        assert!(command("terminal_open", &open).is_ok());
        let _policy = policy(
            json!({"tools":{"categories":{"terminal":"deny","workspaceExport":"deny",
            "gitWrite":"deny","fileDelete":"deny","scheduledTask":"ask"},"blockedHosts":["evil.test"]},
            "files":{"groups":{"envFiles":"deny"}}}),
        );
        let blocked = |name: &str, args: Value| command(name, &args).is_err();
        assert!(blocked("terminal_open", json!({"root":"/work"})));
        assert!(blocked("terminal_input", json!({"data":"ls"})));
        assert!(blocked(
            "export_conversation",
            json!({"id":"x","path":"/tmp/x"})
        ));
        assert!(blocked(
            "workspace_git_action",
            json!({"root":"/work","request":{"action":"commit"}})
        ));
        assert!(!blocked(
            "workspace_git_action",
            json!({"root":"/work","request":{"action":"history"}})
        ));
        assert!(blocked("repository_publish", json!({"root":"/work","request":{}})));
        assert!(blocked("browser_record", json!({"action":"start"})) && !blocked("browser_record", json!({"action":"stop"})));
        assert!(blocked("open_thread_file", json!({"path":"/tmp/a.lmthread","projectId":"p","code":true})));
        assert!(!blocked("open_thread_file", json!({"path":"/tmp/a.lmthread","projectId":"p","code":false})));
        assert!(blocked("repository_clone", json!({"url":"https://github.com/a/b"})));
        assert!(!blocked("source_connections", json!({"request":{"action":"connect"}})));
        assert!(blocked(
            "editor_read",
            json!({"root":"/work","path":"deep/.env"})
        ));
        assert!(blocked(
            "read_dropped_paths",
            json!({"paths":["/home/x/a.txt","/home/x/.env"]})
        ));
        assert!(blocked(
            "editor_mutate",
            json!({"root":"/work","mutation":{"action":"delete","path":"a.txt"}})
        ));
        assert!(blocked(
            "editor_mutate",
            json!({"root":"/work","mutation":{"action":"rename","path":"a.txt","name":".env"}})
        ));
        assert!(!blocked(
            "editor_save",
            json!({"root":"/work","path":"a.txt","content":"x"})
        ));
        assert!(blocked(
            "browser_navigate",
            json!({"label":"b","url":"https://evil.test"})
        ));
        // Starting it is the user's own approval.
        assert!(!blocked("scheduled_tasks", json!({"action":"run"})));
        assert!(!blocked("get_messages", json!({})));
    }

    #[test]
    fn secrets_do_not_leave_through_connector_arguments() {
        let _policy =
            policy(json!({"dlp":{"detectors":{"cloudCredential":"redact","email":"confirm"}}}));
        let args = |text: &str| json!({"query": text});
        let connector = |args: &Value| {
            under_full_access(&ToolCall {
                connector: Some("linear"),
                ..call("search", args)
            })
        };
        assert!(matches!(
            connector(&args("AKIAQ3EGRZ7XWNPLT5KD")),
            Local::Deny(_)
        ));
        assert_eq!(connector(&args("someone@real-company.com")), Local::Ask);
        assert!(matches!(connector(&args("hello")), Local::Allow(_)));
        // Writing the same text into a local file sends it nowhere.
        assert!(matches!(
            under_full_access(&call("workspace_write_file", &args("AKIAQ3EGRZ7XWNPLT5KD"))),
            Local::Allow(_)
        ));
    }
}
