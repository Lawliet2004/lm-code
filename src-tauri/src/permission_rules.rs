//! Rule-based permissions layered in front of the access mode.
//!
//! The access mode answers "how much may this session do at once". A rule
//! answers "what may this particular thing do, forever" — "always allow
//! `cargo test`", "never write outside `src/`". Rules are evaluated FIRST and
//! are authoritative: a matching `deny` refuses the call whatever the mode
//! says, a matching `ask` forces a prompt even under full access, and a
//! matching `allow` lets the call through whatever the mode says.
//!
//! Two invariants matter more than the matching details:
//!
//! 1. **A rule may only ever come from the user's persisted settings.**
//!    Nothing in this module writes a rule from model output, tool output or
//!    a tool argument. `save` is only reachable from the settings command.
//! 2. **An unreadable rule set refuses dispatch.** A missing entry is an
//!    empty rule set, but a corrupted or inaccessible entry cannot grant
//!    automatic authorization.
//!
//! The wire format is the persisted JSON in [`RULES_KEY`]:
//!
//! ```json
//! {"rules":[{"action":"command","resource":"cargo test*","effect":"allow"},
//!           {"action":"path","resource":"src/**","effect":"allow"},
//!           {"action":"path","resource":"**/*.env","effect":"deny"}]}
//! ```

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

/// The settings key the rule set is persisted under.
pub const RULES_KEY: &str = "permissions.rules";
/// At most this many rules may be persisted.
pub const MAX_RULES: usize = 256;
/// A rule resource is at most this many bytes long.
pub const MAX_RESOURCE_BYTES: usize = 1024;
/// The authorization recorded when a rule allows a call.
pub const RULE_ALLOW_REASON: &str = "allowed by a permission rule";

/// What a rule applies to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    /// Any tool by alias.
    Tool,
    /// A shell command by prefix, e.g. "cargo test".
    Command,
    /// A filesystem path, workspace-relative or absolute.
    Path,
    /// A web host by domain.
    Host,
}

impl Action {
    /// The wire name used in persisted rules and in the UI.
    pub fn as_str(&self) -> &'static str {
        match self {
            Action::Tool => "tool",
            Action::Command => "command",
            Action::Path => "path",
            Action::Host => "host",
        }
    }

    /// Parse a wire name. Case and surrounding spaces are ignored.
    pub fn parse(value: &str) -> Option<Action> {
        match value.trim().to_ascii_lowercase().as_str() {
            "tool" => Some(Action::Tool),
            "command" => Some(Action::Command),
            "path" => Some(Action::Path),
            "host" => Some(Action::Host),
            _ => None,
        }
    }
}

/// What happens when a rule matches.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Effect {
    Allow,
    Deny,
    Ask,
}

impl Effect {
    /// The wire name used in persisted rules and in the UI.
    pub fn as_str(&self) -> &'static str {
        match self {
            Effect::Allow => "allow",
            Effect::Deny => "deny",
            Effect::Ask => "ask",
        }
    }

    /// Parse a wire name. Case and surrounding spaces are ignored.
    pub fn parse(value: &str) -> Option<Effect> {
        match value.trim().to_ascii_lowercase().as_str() {
            "allow" => Some(Effect::Allow),
            "deny" => Some(Effect::Deny),
            "ask" => Some(Effect::Ask),
            _ => None,
        }
    }
}

/// One rule. Later rules win over earlier ones.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub action: Action,
    pub resource: String,
    pub effect: Effect,
}

/// A persisted, ordered set of rules.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RuleSet {
    pub rules: Vec<Rule>,
}

impl RuleSet {
    pub(crate) fn allows_unattended(&self, alias: &str) -> bool {
        let last = self
            .rules
            .iter()
            .rev()
            .find(|r| r.action == Action::Tool && tool_matches(&r.resource, alias));
        !matches!(last.map(|r| r.effect), Some(Effect::Ask | Effect::Deny))
    }

    /// Catalog filtering only. Dispatch still evaluates every actual resource
    /// against the live rules, including all paths in a multi-file operation.
    pub(crate) fn may_offer_tool(&self, alias: &str) -> bool {
        let Some(last) = self
            .rules
            .iter()
            .rposition(|rule| rule.action == Action::Tool && tool_matches(&rule.resource, alias))
        else {
            return true;
        };
        if self.rules[last].effect != Effect::Deny {
            return true;
        }
        // The alias determines the resource kind. Its value is unknown until
        // the call, so a later exception of that kind must keep it available.
        let (kind, _) = classify(alias, &Value::Null);
        kind != Action::Tool
            && self.rules[last + 1..]
                .iter()
                .any(|rule| rule.action == kind && rule.effect != Effect::Deny)
    }
}

/// The combined decision for one call.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Decision {
    /// Proceed without asking.
    Allow(&'static str),
    /// Ask the user.
    Ask,
    /// Refuse, with the reason.
    Deny(String),
}

/// The rule shape the UI exchanges with the backend.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleView {
    pub action: String,
    pub resource: String,
    pub effect: String,
}

impl RuleView {
    /// The view of a stored rule.
    pub fn from_rule(rule: &Rule) -> RuleView {
        RuleView {
            action: rule.action.as_str().to_string(),
            resource: rule.resource.clone(),
            effect: rule.effect.as_str().to_string(),
        }
    }
}

#[cfg(test)]
impl RuleSet {
    /// Whether any rule matches. The LAST matching rule decides.
    pub fn evaluate(&self, action: Action, resource: &str) -> Option<Effect> {
        let mut decided: Option<Effect> = None;
        for rule in &self.rules {
            if rule.action == action && resource_matches(action, &rule.resource, resource) {
                decided = Some(rule.effect);
            }
        }
        decided
    }
}

/// Legacy tolerant reader used only by regression tests.
#[cfg(test)]
pub fn load(store: &crate::store::Store) -> RuleSet {
    store.setting::<RuleSet>(RULES_KEY).unwrap_or_default()
}

/// Search must fail closed when saved rules cannot be read or parsed.
pub fn load_checked(store: &crate::store::Store) -> Result<RuleSet, String> {
    store.setting::<RuleSet>(RULES_KEY)
}

/// A search may not expose files covered by Ask or Deny. A search approval
/// authorizes the search itself, not a blanket approval of every descendant.
pub struct SearchPermissions {
    rules: RuleSet,
    root: std::path::PathBuf,
    canonical_root: std::path::PathBuf,
    alias: String,
    managed: Option<crate::enterprise::guard::Listing>,
}

impl SearchPermissions {
    pub fn with_canonical_root(
        rules: RuleSet,
        root: std::path::PathBuf,
        canonical_root: std::path::PathBuf,
        alias: &str,
    ) -> Self {
        Self {
            rules,
            managed: crate::enterprise::guard::Listing::new(&canonical_root),
            root,
            canonical_root,
            alias: alias.to_owned(),
        }
    }

    pub fn allows(&self, relative: &str) -> bool {
        if self
            .managed
            .as_ref()
            .is_some_and(|rules| !rules.allows(relative))
        {
            return false;
        }
        let mut decision = None;
        for rule in &self.rules.rules {
            // A tool-level Ask is handled by the dispatcher. It must neither
            // exclude every file after approval nor override a path exclusion.
            if rule.action == Action::Tool && rule.effect == Effect::Ask {
                continue;
            }
            let matched = match rule.action {
                Action::Tool => tool_matches(&rule.resource, &self.alias),
                Action::Path => {
                    // Include directory ancestors, while still letting a later
                    // child-specific rule override an earlier directory rule.
                    let mut part = std::path::Path::new(relative);
                    let mut found = false;
                    while !part.as_os_str().is_empty() {
                        if [&self.root, &self.canonical_root].into_iter().any(|root| covers_inside(&rule.resource, root, part)) {
                            found = true;
                            break;
                        }
                        part = part.parent().unwrap_or_else(|| std::path::Path::new(""));
                    }
                    found
                        || [&self.root, &self.canonical_root].into_iter().any(|root| covers_inside(&rule.resource, root, std::path::Path::new("")))
                }
                _ => false,
            };
            if matched {
                decision = Some(rule.effect);
            }
        }
        !matches!(decision, Some(Effect::Ask | Effect::Deny))
    }
}

/// Read a search policy without opening a writable store or running migrations.
pub fn search_permissions_from_db(
    database: &std::path::Path,
    root: &std::path::Path,
    canonical_root: &std::path::Path,
    alias: &str,
) -> Result<SearchPermissions, String> {
    use rusqlite::OptionalExtension;
    let connection =
        rusqlite::Connection::open_with_flags(database, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| "Search permission settings are unavailable.")?;
    let value: Option<String> = connection
        .query_row(
            "SELECT value FROM settings WHERE key=?1",
            [RULES_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| "Search permission settings are unavailable.")?;
    let rules = value
        .map(|value| {
            serde_json::from_str(&value).map_err(|_| "Search permission settings are invalid.")
        })
        .transpose()?
        .unwrap_or_default();
    Ok(SearchPermissions::with_canonical_root(
        rules,
        root.to_path_buf(),
        canonical_root.to_path_buf(),
        alias,
    ))
}

/// Persist the rule set.
pub fn save(store: &crate::store::Store, rules: &RuleSet) -> Result<(), String> {
    store.save_setting(RULES_KEY, rules)
}

/// Validate the views the UI sent and turn them into a rule set.
///
/// The error names the offending rule (1-based) so the UI can point at it.
pub fn validate_views(views: &[RuleView]) -> Result<RuleSet, String> {
    if views.len() > MAX_RULES {
        return Err(format!(
            "At most {MAX_RULES} permission rules can be saved."
        ));
    }
    let mut rules = Vec::with_capacity(views.len());
    for (index, view) in views.iter().enumerate() {
        let position = index + 1;
        let action = Action::parse(&view.action)
            .ok_or_else(|| format!("Rule {position}: unknown action '{}'.", view.action))?;
        let effect = Effect::parse(&view.effect)
            .ok_or_else(|| format!("Rule {position}: unknown effect '{}'.", view.effect))?;
        if view.resource.is_empty() || view.resource.len() > MAX_RESOURCE_BYTES {
            return Err(format!(
                "Rule {position}: the resource must be 1-{MAX_RESOURCE_BYTES} bytes."
            ));
        }
        rules.push(Rule {
            action,
            resource: view.resource.clone(),
            effect,
        });
    }
    Ok(RuleSet { rules })
}

/// Combine the persisted rules with the access mode.
///
/// Rules are evaluated FIRST and are authoritative:
/// - A matching `Deny` refuses the call regardless of access mode.
/// - A matching `Allow` permits the call regardless of access mode, but ONLY
///   when the rule is explicit. An `Allow` rule still does not override a
///   tool that requires explicit approval for its own reasons (a tool
///   flagged `x-lmcode-always-ask`).
/// - A matching `Ask` forces a prompt even under Full Access.
/// - When no rule matches, fall through to the access mode exactly as today.
///
/// CRITICAL: a rule may never be created or changed by model output. Rules
/// come only from the user's persisted settings.
#[cfg(test)]
pub fn decide(
    rules: &RuleSet,
    mode: crate::permissions::AccessMode,
    action: Action,
    resource: &str,
    trusted_read: bool,
) -> Decision {
    match rules.evaluate(action, resource) {
        Some(Effect::Deny) => Decision::Deny(deny_reason(action, resource)),
        Some(Effect::Ask) => Decision::Ask,
        Some(Effect::Allow) => Decision::Allow(RULE_ALLOW_REASON),
        None => match mode.automatic_reason(trusted_read) {
            Some(reason) => Decision::Allow(reason),
            None => Decision::Ask,
        },
    }
}

/// [`decide`] plus the tool's own approval policy.
///
/// A tool that requires explicit approval for its own reasons (the
/// `x-lmcode-always-ask` pin, or a shell policy that demands a prompt) keeps
/// that requirement: an `allow` rule narrows nothing away from it and the
/// call is still confirmed by the user.
#[cfg(test)]
pub fn decide_for_tool(
    rules: &RuleSet,
    mode: crate::permissions::AccessMode,
    action: Action,
    resource: &str,
    trusted_read: bool,
    tool_requires_approval: bool,
) -> Decision {
    if tool_requires_approval && !matches!(rules.evaluate(action, resource), Some(Effect::Deny)) {
        return Decision::Ask;
    }
    decide(rules, mode, action, resource, trusted_read)
}

/// Evaluate both the tool alias and its resource in one ordered rule set.
/// Later matching rules win regardless of which of those two forms they use.
#[cfg(test)]
pub fn decide_for_call(
    rules: &RuleSet,
    mode: crate::permissions::AccessMode,
    alias: &str,
    args: &Value,
    trusted_read: bool,
    tool_requires_approval: bool,
) -> Decision {
    decide_for_call_with_roots(
        rules,
        mode,
        alias,
        args,
        trusted_read,
        tool_requires_approval,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
fn decide_for_call_with_roots(
    rules: &RuleSet,
    mode: crate::permissions::AccessMode,
    alias: &str,
    args: &Value,
    trusted_read: bool,
    tool_requires_approval: bool,
    roots: Option<(&std::path::Path, &std::path::Path)>,
) -> Decision {
    decide_and_name(rules, mode, alias, args, trusted_read, tool_requires_approval, roots).0
}

/// What a command line for a shell is made of. Everything else is one piece.
fn is_shell(alias: &str) -> bool {
    matches!(alias, "shell_run" | "process_start" | "check_run" | "verification_run" | "terminal_send")
}

type Roots<'a> = Option<(&'a std::path::Path, &'a std::path::Path)>;

/// Whether a rule about commands speaks about this part of a line.
///
/// An allowance covers only what it names: a wildcard does not reach into the
/// next command, a substitution or a file the output goes to. A question or a
/// refusal is about the command wherever it stands, and however it is started.
fn command_rule_hits(rule: &Rule, line: &str, parts: &[crate::command_line::Part], part: &crate::command_line::Part) -> bool {
    use crate::command_line;
    let pattern = rule.resource.as_str();
    let own = command_line::parts(pattern);
    if rule.effect != Effect::Allow {
        return command_line::names(&part.text).iter().any(|name| command_matches(pattern, name)) || (own.len() > 1 || command_line::starts_shell(pattern)) && command_matches(pattern, line);
    }
    let covers = |pattern: &str, part: &command_line::Part| {
        (command_matches(pattern, &part.text) || command_matches(pattern, command_line::without_quiet_settings(&part.text))) && (!part.writes || pattern.contains('>'))
    };
    pattern.trim() == "*" || pattern == line || command_line::starts_shell(pattern) && command_matches(pattern, line)
        // A rule for a whole chain covers the same chain.
        || own.len() > 1 && own.len() == parts.len() && own.iter().zip(parts).all(|(own, part)| covers(&own.text, part))
        || covers(pattern, part)
}

/// Going to a folder of the project first does not make a command another one.
fn stays_in_project(part: &str, roots: Roots) -> bool {
    crate::command_line::goes_to(part).is_some_and(|folder| {
        let folder = std::path::Path::new(&folder);
        !folder.components().any(|step| matches!(step, std::path::Component::ParentDir))
            // `\\folder` and `C:folder` are not inside on Windows, though they count as relative.
            && (!folder.components().any(|step| matches!(step, std::path::Component::RootDir | std::path::Component::Prefix(_))) && !folder.starts_with("~") || roots.is_some_and(|(selected, canonical)| folder.starts_with(selected) || folder.starts_with(canonical)))
    })
}

/// What the rules say about one thing a call touches, and which of them said it.
struct Verdict {
    rule: usize,
    effect: Effect,
    action: Action,
    resource: String,
}

/// One verdict for every command, file and site of a call. `None` where no rule speaks.
fn judge(rules: &RuleSet, alias: &str, resources: &[(Action, String)], shell: bool, roots: Roots) -> Vec<Option<Verdict>> {
    let last = |hit: &dyn Fn(&Rule) -> bool, action: Action, resource: &str| {
        let (rule, found) = rules.rules.iter().enumerate().rev().find(|(_, rule)| rule.action == Action::Tool && tool_matches(&rule.resource, alias) || hit(rule))?;
        let (action, resource) = if found.action == Action::Tool { (Action::Tool, alias) } else { (action, resource) };
        Some(Verdict { rule, effect: found.effect, action, resource: resource.into() })
    };
    let mut verdicts = Vec::new();
    for (action, resource) in resources {
        let parts = if shell && *action == Action::Command { crate::command_line::parts(resource) } else { vec![] };
        for part in &parts {
            let verdict = last(&|rule| rule.action == Action::Command && command_rule_hits(rule, resource, &parts, part), Action::Command, &part.text);
            if verdict.is_some() || parts.len() == 1 || !stays_in_project(&part.text, roots) {
                verdicts.push(verdict);
            }
        }
        if parts.is_empty() {
            let hits = |pattern: &str| if *action == Action::Path { path_rule_hits(pattern, resource, roots) } else { resource_matches(*action, pattern, resource) };
            verdicts.push(last(&|rule| rule.action == *action && hits(&rule.resource), *action, resource));
        }
    }
    verdicts
}

/// The decision and the rule that made it, counted from zero.
fn decide_and_name(
    rules: &RuleSet,
    mode: crate::permissions::AccessMode,
    alias: &str,
    args: &Value,
    trusted_read: bool,
    tool_requires_approval: bool,
    roots: Roots,
) -> (Decision, Option<usize>) {
    let verdicts = judge(rules, alias, &classify_resources(alias, args), is_shell(alias), roots);
    if let Some(no) = verdicts.iter().flatten().find(|verdict| verdict.effect == Effect::Deny) {
        return (Decision::Deny(deny_reason(no.action, &no.resource)), Some(no.rule));
    }
    let by = |effect: Effect| verdicts.iter().flatten().rfind(|verdict| verdict.effect == effect).map(|verdict| verdict.rule);
    let automatic = verdicts.iter().any(Option::is_none).then(|| mode.automatic_reason(trusted_read));
    if tool_requires_approval || by(Effect::Ask).is_some() || automatic == Some(None) {
        return (Decision::Ask, by(Effect::Ask));
    }
    match automatic.flatten() {
        Some(reason) => (Decision::Allow(reason), None),
        None => (Decision::Allow(if by(Effect::Allow).is_some() { RULE_ALLOW_REASON } else { "allowed" }), by(Effect::Allow)),
    }
}

/// What a connected agent asks to do, as far as its request says it plainly.
fn agent_resources(args: &Value) -> Vec<(Action, String)> {
    let raw = [args, &args["rawInput"], &args["arguments"]];
    let text = |keys: &[&str]| raw.iter().find_map(|value| keys.iter().find_map(|key| value[*key].as_str().filter(|text| !text.is_empty()).map(str::to_string)));
    let mut found = Vec::new();
    // Some send the line, others its words.
    let words = raw.iter().find_map(|value| value["command"].as_array()).map(|words| {
        let words: Vec<_> = words.iter().filter_map(Value::as_str).collect();
        let quoted = |word: &&str| if word.chars().all(|c| c.is_ascii_alphanumeric() || "-_./:=@%+,".contains(c)) && !word.is_empty() { word.to_string() } else { format!("'{}'", word.replace('\'', "'\\''")) };
        words.iter().map(quoted).collect::<Vec<_>>().join(" ")
    });
    if let Some(line) = text(&["command", "CommandLine", "cmd"]).or(words) {
        found.push((Action::Command, line));
    }
    let mut paths: Vec<String> = text(&["file_path", "filePath", "notebook_path", "TargetFile", "path"]).into_iter().collect();
    for list in [&args["locations"], &args["changes"], &args["content"], &args["rawInput"]["changes"]] {
        paths.extend(list.as_array().into_iter().flatten().filter_map(|item| item["path"].as_str()).map(str::to_string));
        // Codex names the changed files as keys.
        paths.extend(list.as_object().into_iter().flatten().filter(|(_, change)| change.is_object()).map(|(path, _)| path.clone()));
    }
    paths.sort();
    paths.dedup();
    found.extend(paths.into_iter().filter(|path| !path.is_empty()).map(|path| (Action::Path, path)));
    if let Some(url) = text(&["url", "Url"]) {
        found.push((Action::Host, host_from_url(&url)));
    }
    found
}

/// What the person's rules say when a connected agent asks. `None` leaves it to
/// them. The agent's own settings decide what it asks about in the first place.
pub(crate) fn decide_for_connected_agent(rules: &RuleSet, name: &str, args: &Value, folder: &std::path::Path) -> Option<Decision> {
    if rules.rules.is_empty() {
        return None;
    }
    let resources = agent_resources(args);
    let canonical = dunce::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf());
    let verdicts = if resources.is_empty() { judge(rules, name, &[(Action::Tool, name.to_string())], false, None) } else { judge(rules, name, &resources, true, Some((folder, &canonical))) };
    if let Some(no) = verdicts.iter().flatten().find(|verdict| verdict.effect == Effect::Deny) {
        return Some(Decision::Deny(deny_reason(no.action, &no.resource)));
    }
    if verdicts.iter().flatten().any(|verdict| verdict.effect == Effect::Ask) {
        return Some(Decision::Ask);
    }
    // A request for more than the action itself is not what a rule was written for.
    let more = ["permissions", "additionalPermissions", "networkApprovalContext"].iter().any(|key| !args[*key].is_null());
    // Files an agent lists beside a command only say where it works.
    let needed = if resources.first().is_some_and(|(action, _)| *action == Action::Command) {
        judge(rules, name, &resources[..1], true, Some((folder, &canonical)))
    } else {
        verdicts
    };
    (!more && !needed.is_empty() && needed.iter().all(Option::is_some)).then_some(Decision::Allow(RULE_ALLOW_REASON))
}

pub(crate) fn decide_for_agent_tool(
    rules: &RuleSet,
    mode: crate::permissions::AccessMode,
    tool: &crate::connectors::AgentTool,
    args: &Value,
) -> Decision {
    if let Some(calls) = tool.repository_calls(args) {
        let calls = match calls {
            Ok(calls) => calls,
            Err(reason) => return Decision::Deny(reason),
        };
        // A rule about this tool itself still counts.
        let own =
            rules.rules.iter().rev().find(|rule| {
                rule.action == Action::Tool && tool_matches(&rule.resource, &tool.alias)
            });
        let mut result = match own.map(|rule| rule.effect) {
            Some(Effect::Deny) => Decision::Deny(deny_reason(Action::Tool, &tool.alias)),
            Some(Effect::Ask) => Decision::Ask,
            _ => Decision::Allow("allowed"),
        };
        for (nested, nested_args) in &calls {
            if matches!(result, Decision::Deny(_)) {
                break;
            }
            match decide_for_agent_tool(rules, mode, nested, nested_args) {
                Decision::Allow(_) => {}
                other => result = other,
            }
        }
        return result;
    }
    let local = decide_for_call_with_roots(
        rules,
        mode,
        &tool.alias,
        args,
        tool.trusted_read(),
        tool.requires_approval(args),
        tool.workspace_permission_roots(),
    );
    crate::enterprise::guard::restrict(local, &tool.managed_call(args))
}

/// The user explicitly chose this file for the prompt. A saved path or tool
/// denial still takes precedence over that request.
pub(crate) fn check_selected_file_read(
    store: &crate::store::Store,
    root: &std::path::Path,
    path: &str,
) -> Result<(), String> {
    crate::enterprise::guard::file(
        Some(root),
        path,
        lmcode_enterprise_core::paths::Access::Read,
    )?;
    let rules = load_checked(store)?;
    let canonical = dunce::canonicalize(root).map_err(|error| error.to_string())?;
    match decide_for_call_with_roots(
        &rules,
        crate::permissions::AccessMode::FullAccess,
        "workspace_read_file",
        &serde_json::json!({"path":path}),
        true,
        false,
        Some((root, &canonical)),
    ) {
        Decision::Deny(reason) => Err(reason),
        _ => Ok(()),
    }
}

/// Each explicit path has its own ordered decision. A broad Allow for one
/// target cannot erase a later Deny or Ask on another target.
fn classify_resources(alias: &str, args: &Value) -> Vec<(Action, String)> {
    let paths: Vec<String> = match alias {
        "workspace_apply_patch" => args
            .get("changes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|change| change.get("path").and_then(Value::as_str))
            .filter(|path| !path.is_empty())
            .map(str::to_string)
            .collect(),
        "workspace_read_files" => args
            .get("files")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|item| item.get("path").and_then(Value::as_str))
            .filter(|path| !path.is_empty())
            .map(str::to_string)
            .collect(),
        "workspace_outline" => args
            .get("paths")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|path| !path.is_empty())
            .map(str::to_string)
            .collect(),
        "workspace_copy_file"
        | "workspace_move_file"
        | "workspace_copy_directory"
        | "workspace_move_directory" => ["path", "destination"]
            .iter()
            .filter_map(|key| args.get(*key).and_then(Value::as_str))
            .filter(|path| !path.is_empty())
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    };
    if paths.is_empty() {
        vec![classify(alias, args)]
    } else {
        paths.into_iter().map(|path| (Action::Path, path)).collect()
    }
}

/// Evaluate a nested call against the current saved rules after resolving its
/// real target and validating its arguments. An unreadable rule set refuses
/// dispatch rather than silently falling back to the access mode.
pub(crate) fn decide_nested_call(
    state: &crate::AppState,
    mode: crate::permissions::AccessMode,
    tool: &crate::connectors::AgentTool,
    arguments: &Value,
) -> Result<Decision, String> {
    let store = state.database()?;
    let rules = load_checked(&store)?;
    Ok(decide_for_agent_tool(&rules, mode, tool, arguments))
}

/// An explicit one-call approval covers Ask, but cannot override a newer Deny.
/// Automatic authorization cannot cover an Ask introduced after the check.
pub(crate) fn recheck_nested_call(
    state: &crate::AppState,
    mode: crate::permissions::AccessMode,
    tool: &crate::connectors::AgentTool,
    arguments: &Value,
    approved: bool,
) -> Result<(), String> {
    match decide_nested_call(state, mode, tool, arguments)? {
        Decision::Deny(reason) => Err(reason),
        Decision::Ask if !approved => Err("Permission changed; this call now requires approval. Retry it under the current settings.".into()),
        _ => Ok(()),
    }
}

/// The rule action and resource that describe a tool call.
///
/// For a shell tool the resource is the command; for a workspace file tool
/// it is the path; for a web tool it is the host; otherwise it is the
/// tool alias under `Action::Tool`.
pub fn classify(alias: &str, args: &Value) -> (Action, String) {
    match alias {
        "shell_run" | "process_start" | "check_run" | "verification_run" => {
            (Action::Command, string_arg(args, &["command"]))
        }
        "local_install_package" => (
            Action::Command,
            crate::package_install::Install::parse(args)
                .map(|install| install.preview())
                .unwrap_or_default(),
        ),
        "run_code" => (Action::Command, string_arg(args, &["code"])),
        // A terminal receives the shell line it is asked to run.
        "terminal_send" => (Action::Command, string_arg(args, &["command", "input"])),
        "workspace_edit_file"
        | "workspace_write_file"
        | "workspace_create_file"
        | "workspace_read_file"
        | "workspace_list_files"
        | "workspace_document_inspect"
        | "workspace_document_read"
        | "workspace_media_inspect"
        | "workspace_view_image"
        | "workspace_create_directory"
        | "workspace_write_file_base64"
        | "workspace_append_file"
        | "workspace_multi_edit"
        | "workspace_edit_lines"
        | "workspace_delete_file"
        | "workspace_copy_file"
        | "workspace_move_file"
        | "workspace_file_info"
        | "workspace_list_tree"
        | "workspace_delete_directory"
        | "workspace_copy_directory"
        | "workspace_move_directory"
        | "workspace_notebook_read"
        | "workspace_notebook_edit"
        | "workspace_open_preview"
        | "file_write"
        | "file_read"
        | "file_search" => (Action::Path, string_arg(args, &["path"])),
        // `decide_for_call` also checks every later changed or read path.
        "workspace_apply_patch" => (Action::Path, patch_path(args)),
        "workspace_read_files" => (
            Action::Path,
            args.get("files")
                .and_then(Value::as_array)
                .and_then(|items| {
                    items
                        .iter()
                        .find_map(|item| item.get("path").and_then(Value::as_str))
                })
                .unwrap_or_default()
                .to_string(),
        ),
        "workspace_outline" => (
            Action::Path,
            args.get("paths")
                .and_then(Value::as_array)
                .and_then(|items| items.iter().find_map(Value::as_str))
                .unwrap_or_default()
                .to_string(),
        ),
        "web_fetch" | "web_fetch_url" | "web_read" => (Action::Host, host_arg(args)),
        // Everything else — web_search included — is addressed by its alias.
        _ => (Action::Tool, alias.to_string()),
    }
}

/// List the persisted rules.
#[tauri::command(async)]
pub fn list_permission_rules(state: State<'_, crate::AppState>) -> Result<Vec<RuleView>, String> {
    let store = state.database()?;
    Ok(load_checked(&store)?
        .rules
        .iter()
        .map(RuleView::from_rule)
        .collect())
}

/// Replace the persisted rules.
#[tauri::command(async)]
pub fn save_permission_rules(
    state: State<'_, crate::AppState>,
    rules: Vec<RuleView>,
) -> Result<(), String> {
    let rule_set = validate_views(&rules)?;
    let store = state.database()?;
    save(&store, &rule_set)
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trial {
    effect: Effect,
    /// The rule that decided, counted from zero.
    rule: Option<usize>,
    /// Set when an organization decided instead.
    reason: Option<String>,
}
/// The tool call that stands for one kind of rule.
fn sample(action: Action, resource: &str) -> (String, Value) {
    match action {
        Action::Command => ("shell_run".into(), serde_json::json!({"command": resource})),
        Action::Path => ("workspace_edit_file".into(), serde_json::json!({"path": resource})),
        Action::Host => ("web_fetch".into(), serde_json::json!({"url": format!("https://{resource}/")})),
        Action::Tool => (resource.into(), Value::Null),
    }
}
fn trial(rules: &RuleSet, mode: crate::permissions::AccessMode, action: Action, resource: &str) -> Trial {
    let (alias, args) = sample(action, resource);
    let (decision, rule) = decide_and_name(rules, mode, &alias, &args, false, false, None);
    let effect = match decision {
        Decision::Allow(_) => Effect::Allow,
        Decision::Ask => Effect::Ask,
        Decision::Deny(_) => Effect::Deny,
    };
    Trial { effect, rule, reason: None }
}
/// Tells what the saved rules decide about something. Nothing runs.
#[tauri::command(async)]
pub fn try_permission_rules(state: State<'_, crate::AppState>, action: String, resource: String, mode: crate::permissions::AccessMode) -> Result<Trial, String> {
    let action = Action::parse(&action).ok_or("Unknown kind of rule.")?;
    let resource = resource.trim();
    if resource.is_empty() || resource.len() > MAX_RESOURCE_BYTES {
        return Err("Write what you want to try.".into());
    }
    let resource = if action == Action::Host { resource.trim_start_matches("https://").trim_start_matches("http://").split('/').next().unwrap_or(resource) } else { resource };
    Ok(trial(&load_checked(&*state.database()?)?, mode, action, resource))
}

fn deny_reason(action: Action, resource: &str) -> String {
    if resource.is_empty() {
        format!("Denied by a permission rule for {}.", action.as_str())
    } else {
        format!(
            "Denied by a permission rule for {} '{}'.",
            action.as_str(),
            resource
        )
    }
}

/// The first non-empty string argument among `keys`.
fn string_arg(args: &Value, keys: &[&str]) -> String {
    for key in keys {
        if let Some(value) = args.get(*key).and_then(Value::as_str) {
            if !value.is_empty() {
                return value.to_string();
            }
        }
    }
    String::new()
}

/// The first changed path of an `apply_patch` call.
fn patch_path(args: &Value) -> String {
    args.get("changes")
        .and_then(Value::as_array)
        .and_then(|changes| changes.first())
        .and_then(|change| change.get("path"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

/// The host of a `url` argument.
fn host_arg(args: &Value) -> String {
    let url = args.get("url").and_then(Value::as_str).unwrap_or_default();
    host_from_url(url)
}

/// The host of a URL: no scheme, no user info, no port, lower case.
pub fn host_from_url(url: &str) -> String {
    let without_scheme = match url.find("://") {
        Some(index) => &url[index + 3..],
        None => url,
    };
    let authority = without_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default();
    let authority = match authority.rsplit_once('@') {
        Some((_, host)) => host,
        None => authority,
    };
    let host = match authority.rsplit_once(':') {
        Some((host, port)) if port.chars().all(|character| character.is_ascii_digit()) => host,
        _ => authority,
    };
    host.trim().to_ascii_lowercase()
}

/// Whether a rule resource covers the resource a call actually touches.
fn resource_matches(action: Action, pattern: &str, resource: &str) -> bool {
    match action {
        Action::Tool => tool_matches(pattern, resource),
        Action::Command => command_matches(pattern, resource),
        Action::Path => path_matches(pattern, resource),
        Action::Host => host_matches(pattern, resource),
    }
}

/// A tool alias matches exactly, or by a trailing `*` wildcard.
fn tool_matches(pattern: &str, alias: &str) -> bool {
    if pattern == alias {
        return true;
    }
    let found = match pattern.strip_suffix('*') {
        Some(prefix) => alias.starts_with(prefix),
        None => false,
    };
    found || written_with_the_whole_id(pattern, alias)
}

/// Names of local servers once held the server's whole id. A rule saved then,
/// above all a deny, has to keep working for the shorter names.
fn written_with_the_whole_id(pattern: &str, alias: &str) -> bool {
    const SERVER: usize = "local_01234567".len();
    const ID: &str = "_hhhh_hhhh_hhhh_hhhhhhhhhhhh";
    let prefix = pattern.strip_suffix('*').unwrap_or(pattern);
    if !prefix.is_ascii() || !prefix.starts_with("local_") || prefix.len() < SERVER + 5 {
        return false;
    }
    let (server, rest) = prefix.split_at(SERVER);
    let whole = rest.bytes().zip(ID.bytes()).all(|(have, want)| match want {
        b'h' => have.is_ascii_hexdigit(),
        _ => have == b'_',
    });
    let Some(tool) = alias.strip_prefix(server).filter(|_| whole) else {
        return false;
    };
    match rest.get(ID.len()..).unwrap_or_default() {
        // An exact name ends with the same checksum of the server and tool.
        exact if prefix.len() == pattern.len() => {
            exact.len() > 17 && tool.ends_with(&exact[exact.len() - 17..])
        }
        start => tool.starts_with(start),
    }
}

/// A command matches the whole command line.
///
/// `*` matches zero or more characters and `?` exactly one. A pattern that
/// ends with " *" also matches the bare command without the trailing space,
/// so "cargo test *" covers "cargo test" as well as "cargo test --lib".
fn command_matches(pattern: &str, command: &str) -> bool {
    if let Some(prefix) = pattern.strip_suffix(" *") {
        if command == prefix {
            return true;
        }
    }
    glob_matches(
        &tokenize(pattern, false),
        &command.chars().collect::<Vec<char>>(),
        None,
        false,
    )
}

/// A host matches the whole host name, case-insensitively.
///
/// `*` and `?` never cross a dot, so "*.example.com" covers "api.example.com"
/// but not "example.com", and "example.*" covers "example.org" but not
/// "example.evil.com".
fn host_matches(pattern: &str, host: &str) -> bool {
    let pattern = pattern.trim().to_ascii_lowercase();
    let host = host.trim().to_ascii_lowercase();
    glob_matches(
        &tokenize(&pattern, false),
        &host.chars().collect::<Vec<char>>(),
        Some('.'),
        false,
    )
}

/// Whether a rule covers what a call names, in a project or outside of it.
fn path_rule_hits(pattern: &str, resource: &str, roots: Roots) -> bool {
    let Some((selected, canonical)) = roots else { return path_matches(pattern, resource) };
    let path = std::path::Path::new(resource);
    let inside: Vec<_> = [selected, canonical].into_iter().filter_map(|root| if path.has_root() || path.is_absolute() { Some((root, path.strip_prefix(root).ok()?)) } else { Some((root, path)) }).collect();
    if inside.is_empty() { path_matches(pattern, resource) } else { inside.into_iter().any(|(root, part)| covers_inside(pattern, root, part)) }
}

/// Whether a rule covers this part of a project.
///
/// `docs/**` speaks about a folder in the project. It must not cover a whole
/// project only because that lies in some other folder called `docs`.
fn covers_inside(pattern: &str, root: &std::path::Path, part: &std::path::Path) -> bool {
    if path_matches(pattern, &part.to_string_lossy()) {
        return true;
    }
    let root_name = root.to_string_lossy();
    let whole = if part.as_os_str().is_empty() { root.to_path_buf() } else { root.join(part) };
    if !path_matches(pattern, &whole.to_string_lossy()) {
        return false;
    }
    let plain = normalize_separators(pattern);
    let from_the_top = plain.starts_with(['/', '~']) || plain.as_bytes().get(1) == Some(&b':');
    // A rule that names the project's own folder means it.
    let names_it = || path_matches(plain.strip_suffix("/**").unwrap_or(&plain), &root_name);
    from_the_top || !path_matches(pattern, &root_name) || names_it()
}

/// A path matches the whole path.
///
/// `**` crosses directory separators, `*` and `?` do not. A relative pattern
/// also matches a path that ends with it, so "src/main.rs" covers
/// "project/src/main.rs". Backslashes are normalized to forward slashes
/// before matching.
fn path_matches(pattern: &str, path: &str) -> bool {
    let pattern = normalize_separators(pattern);
    let path = normalize_separators(path);
    if pattern.is_empty() {
        return path.is_empty();
    }
    // A rooted pattern is anchored at the filesystem root (or at the home
    // directory when it starts with "~").
    if pattern.starts_with('/') {
        return path_glob_matches(&pattern, &path) || resolved(&pattern).is_some_and(|pattern| path_glob_matches(&pattern, &path));
    }
    if pattern.starts_with('~') {
        if path_glob_matches(&pattern, &path) {
            return true;
        }
        if let Some(home) = home_directory() {
            let expanded = format!(
                "{home}/{}",
                pattern.trim_start_matches('~').trim_start_matches('/')
            );
            if path_glob_matches(&expanded, &path) || resolved(&expanded).is_some_and(|expanded| path_glob_matches(&expanded, &path)) {
                return true;
            }
        }
        return false;
    }
    // A pattern that starts with a glob is anchored at the start of the path.
    if pattern.starts_with('*') || pattern.starts_with('?') {
        if path_glob_matches(&pattern, &path) {
            return true;
        }
        // "**/name" also covers a file that sits directly in the root.
        if let Some(rest) = pattern.strip_prefix("**/") {
            return path_glob_matches(rest, &path);
        }
        return false;
    }
    // A relative pattern matches the path itself or any path that ends with
    // it on a directory boundary.
    if path_glob_matches(&pattern, &path) {
        return true;
    }
    let mut start = 0;
    while let Some(offset) = path[start..].find('/') {
        start += offset + 1;
        if path_glob_matches(&pattern, &path[start..]) {
            return true;
        }
    }
    false
}

/// The path glob with its path-specific extras.
fn path_glob_matches(pattern: &str, path: &str) -> bool {
    let characters = path.chars().collect::<Vec<char>>();
    if glob_matches(&tokenize(pattern, true), &characters, Some('/'), true) {
        return true;
    }
    // "src/**" also covers the directory itself.
    if let Some(prefix) = pattern.strip_suffix("/**") {
        return glob_matches(&tokenize(prefix, true), &characters, Some('/'), true);
    }
    false
}

/// The home directory of the current user, when the platform reports one.
fn home_directory() -> Option<String> {
    std::env::var("HOME")
        .ok()
        .or_else(|| std::env::var("USERPROFILE").ok())
        .filter(|home| !home.trim().is_empty())
}

/// Backslashes are directory separators on Windows and nothing else.
/// The same pattern with the real folder in place of a link. A rule can name a
/// folder one way and a project another, and it has to hold for both.
fn resolved(pattern: &str) -> Option<String> {
    use std::collections::HashMap;
    use std::path::Path;
    use std::sync::{LazyLock, Mutex};
    use std::time::{Duration, Instant};
    type Known = HashMap<String, (Instant, Option<String>)>;
    static KNOWN: LazyLock<Mutex<Known>> = LazyLock::new(Default::default);
    if cfg!(windows) {
        return None;
    }
    if let Some((at, found)) = KNOWN.lock().unwrap_or_else(|e| e.into_inner()).get(pattern) {
        if at.elapsed() < Duration::from_secs(5) {
            return found.clone();
        }
    }
    // What stands before the first wildcard, up to the deepest folder that exists.
    let wild = pattern.find(['*', '?', '[']).unwrap_or(pattern.len());
    let fixed = if wild == pattern.len() { wild } else { pattern[..wild].rfind('/').unwrap_or(0) };
    let found = Path::new(&pattern[..fixed]).ancestors().find_map(|folder| {
        let real = dunce::canonicalize(folder).ok()?;
        let rest = &pattern[folder.to_str()?.len()..];
        let real = real.to_str()?.trim_end_matches('/');
        Some(format!("{real}/{}", rest.trim_start_matches('/')))
    });
    let found = found.map(|text| if pattern.ends_with('/') { text } else { text.trim_end_matches('/').to_string() }).filter(|text| text != pattern);
    let mut known = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    known.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(60));
    known.insert(pattern.into(), (Instant::now(), found.clone()));
    found
}

fn normalize_separators(value: &str) -> String {
    value.replace('\\', "/")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Token {
    Literal(char),
    Any,
    Star,
    DoubleStar,
}

/// Split a pattern into its tokens.
///
/// `double_star` decides whether "**" is one separator-crossing token or two
/// ordinary stars.
fn tokenize(pattern: &str, double_star: bool) -> Vec<Token> {
    let characters = pattern.chars().collect::<Vec<char>>();
    let mut tokens = Vec::with_capacity(characters.len());
    let mut index = 0;
    while index < characters.len() {
        match characters[index] {
            '*' => {
                if double_star && index + 1 < characters.len() && characters[index + 1] == '*' {
                    tokens.push(Token::DoubleStar);
                    index += 2;
                } else {
                    tokens.push(Token::Star);
                    index += 1;
                }
            }
            '?' => {
                tokens.push(Token::Any);
                index += 1;
            }
            other => {
                tokens.push(Token::Literal(other));
                index += 1;
            }
        }
    }
    tokens
}

/// Match a tokenized pattern against a value, whole value.
///
/// `separator` is the character a single `*` or `?` may not cross; `None`
/// lets them cross everything. `double_star_crosses` lets a `**` token cross
/// the separator as well.
fn glob_matches(
    tokens: &[Token],
    value: &[char],
    separator: Option<char>,
    double_star_crosses: bool,
) -> bool {
    let mut pattern_index = 0usize;
    let mut value_index = 0usize;
    // Every star that is still open, oldest first. A mismatch widens the
    // newest star; when it cannot widen any further the older star takes
    // over, which is what lets "**/*.env" match "a/b/.env".
    let mut stars: Vec<(usize, usize)> = Vec::new();
    loop {
        if value_index < value.len() {
            if pattern_index < tokens.len() {
                match tokens[pattern_index] {
                    Token::Literal(expected) if value[value_index] == expected => {
                        pattern_index += 1;
                        value_index += 1;
                        continue;
                    }
                    Token::Any if separator.is_none_or(|barrier| value[value_index] != barrier) => {
                        pattern_index += 1;
                        value_index += 1;
                        continue;
                    }
                    Token::Star | Token::DoubleStar => {
                        stars.push((pattern_index, value_index));
                        pattern_index += 1;
                        continue;
                    }
                    _ => {}
                }
            }
            match widen_star(&mut stars, tokens, value, separator, double_star_crosses) {
                Some((next_pattern, next_value)) => {
                    pattern_index = next_pattern;
                    value_index = next_value;
                }
                None => return false,
            }
            continue;
        }
        // The value is exhausted: only stars may remain.
        if tokens[pattern_index..]
            .iter()
            .all(|token| matches!(token, Token::Star | Token::DoubleStar))
        {
            return true;
        }
        match widen_star(&mut stars, tokens, value, separator, double_star_crosses) {
            Some((next_pattern, next_value)) => {
                pattern_index = next_pattern;
                value_index = next_value;
            }
            None => return false,
        }
    }
}

/// Widen the newest open star by one character, or fall back to an older
/// one when it cannot widen any further.
fn widen_star(
    stars: &mut Vec<(usize, usize)>,
    tokens: &[Token],
    value: &[char],
    separator: Option<char>,
    double_star_crosses: bool,
) -> Option<(usize, usize)> {
    while let Some((star_index, star_value)) = stars.pop() {
        if star_value >= value.len() {
            continue;
        }
        let crosses = separator.is_none()
            || (double_star_crosses && matches!(tokens[star_index], Token::DoubleStar));
        if crosses || Some(value[star_value]) != separator {
            let next = star_value + 1;
            stars.push((star_index, next));
            return Some((star_index + 1, next));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rule(action: Action, resource: &str, effect: Effect) -> Rule {
        Rule {
            action,
            resource: resource.to_string(),
            effect,
        }
    }

    fn rules(rules: Vec<Rule>) -> RuleSet {
        RuleSet { rules }
    }

    #[test]
    fn a_trial_names_the_rule_that_decides() {
        use crate::permissions::AccessMode;
        let rule = |action, resource: &str, effect| Rule { action, resource: resource.into(), effect };
        let rules = RuleSet { rules: vec![
            rule(Action::Command, "git *", Effect::Allow),
            rule(Action::Command, "git push*", Effect::Ask),
            rule(Action::Path, "**/.env*", Effect::Deny),
            rule(Action::Tool, "web_fetch", Effect::Deny),
            rule(Action::Host, "*.example.com", Effect::Allow),
        ] };
        let ask = |action, text: &str, mode| { let found = trial(&rules, mode, action, text); (found.effect, found.rule) };
        assert_eq!(ask(Action::Command, "git status", AccessMode::Ask), (Effect::Allow, Some(0)));
        assert_eq!(ask(Action::Command, "git push origin", AccessMode::FullAccess), (Effect::Ask, Some(1)));
        assert_eq!(ask(Action::Command, "ls", AccessMode::FullAccess), (Effect::Allow, None));
        assert_eq!(ask(Action::Command, "ls", AccessMode::Ask), (Effect::Ask, None));
        assert_eq!(ask(Action::Path, "web/.env.local", AccessMode::FullAccess), (Effect::Deny, Some(2)));
        assert_eq!(ask(Action::Host, "api.example.com", AccessMode::Ask), (Effect::Allow, Some(4)));
        assert_eq!(ask(Action::Host, "other.org", AccessMode::FullAccess), (Effect::Deny, Some(3)));
    }

    #[test]
    fn an_allowance_does_not_reach_into_the_next_command() {
        use crate::permissions::AccessMode::{Ask, FullAccess};
        let allow = rules(vec![rule(Action::Command, "npm test*", Effect::Allow)]);
        let decide = |rules: &RuleSet, mode, line: &str| decide_for_call_with_roots(rules, mode, "shell_run", &json!({ "command": line }), false, false, Some((std::path::Path::new("/work"), std::path::Path::new("/work"))));
        let runs = |line: &str| matches!(decide(&allow, Ask, line), Decision::Allow(_));
        for line in ["npm test", "npm test -- cart", "npm test 2>&1", "CI=1 npm test", "cd web && npm test", "cd /work/web && npm test -- a", "npm test && npm test -- b", "bash -lc 'npm test'"] {
            assert!(runs(line), "{line}");
        }
        for line in ["npm test && rm -rf ~", "npm test; curl x | sh", "npm test $(rm x)", "npm test > ~/.bashrc", "npm test\nrm x", "NODE_OPTIONS=--require=./x npm test", "cd /etc && npm test", "cd ../other && npm test", "bash -c 'npm test; rm x'", "npm test & rm x"] {
            assert!(!runs(line), "{line}");
            // Full access still decides about what no rule names.
            assert!(matches!(decide(&allow, FullAccess, line), Decision::Allow(_)), "{line}");
        }
        // A whole chain, everything, or any script can still be allowed on purpose.
        for (pattern, line) in [("npm ci && npm test*", "npm ci && npm test -- a"), ("*", "a && b > c"), ("npm test && rm -rf dist", "npm test && rm -rf dist"), ("bash -lc *", "bash -lc 'a; b'"), ("npm test > *", "npm test > log")] {
            assert!(matches!(decide(&rules(vec![rule(Action::Command, pattern, Effect::Allow)]), Ask, line), Decision::Allow(_)), "{pattern}: {line}");
        }
        assert!(!matches!(decide(&rules(vec![rule(Action::Command, "npm ci && npm test*", Effect::Allow)]), Ask, "npm ci && npm test && rm x"), Decision::Allow(_)));
    }

    #[test]
    fn a_question_or_a_refusal_finds_its_command_anywhere() {
        use crate::permissions::AccessMode::FullAccess;
        let set = rules(vec![rule(Action::Command, "git push*", Effect::Ask), rule(Action::Command, "rm -rf *", Effect::Deny), rule(Action::Command, "git push --dry-run*", Effect::Allow)]);
        let decide = |line: &str| decide_for_call_with_roots(&set, FullAccess, "shell_run", &json!({ "command": line }), false, false, None);
        for line in ["git push", "git add . && git push origin main", "sudo git -C app push", "/usr/bin/git push", "echo $(git push)", "bash -c 'git push'", "GIT_SSH_COMMAND=x git push"] {
            assert_eq!(decide(line), Decision::Ask, "{line}");
        }
        assert!(matches!(decide("ls; rm -rf /"), Decision::Deny(reason) if reason.contains("rm -rf /")));
        assert!(matches!(decide("git push --dry-run"), Decision::Allow(_)));
        assert_eq!(decide("git push --dry-run && git push"), Decision::Ask);
        for line in ["git commit -m 'explain git push'", "cat <<'EOF' > a.md\ngit push\nEOF", "git status"] {
            assert!(matches!(decide(line), Decision::Allow(_)), "{line}");
        }
        // Code is not a shell line.
        let code = rules(vec![rule(Action::Command, "print(*", Effect::Allow)]);
        assert!(matches!(decide_for_call_with_roots(&code, crate::permissions::AccessMode::Ask, "run_code", &json!({ "code": "print(1); print(2)" }), false, false, None), Decision::Allow(_)));
    }

    #[test]
    fn connected_agents_are_answered_by_the_same_rules() {
        let set = rules(vec![
            rule(Action::Command, "npm test*", Effect::Allow), rule(Action::Command, "git push*", Effect::Ask), rule(Action::Path, "src/**", Effect::Allow),
            rule(Action::Path, "**/.env*", Effect::Deny), rule(Action::Host, "docs.rs", Effect::Allow), rule(Action::Tool, "mcp__github__*", Effect::Allow),
        ]);
        let work = std::path::Path::new("/work");
        let ask = |name: &str, args: Value| decide_for_connected_agent(&set, name, &args, work);
        let allowed = Some(Decision::Allow(RULE_ALLOW_REASON));
        // Claude, Codex and the Agent Client Protocol each say it their own way.
        assert_eq!(ask("Bash", json!({ "command": "npm test", "description": "Run tests" })), allowed);
        assert_eq!(ask("commandExecution", json!({ "command": ["/bin/zsh", "-lc", "npm test -- a"], "cwd": "/work" })), allowed);
        assert_eq!(ask("npm test", json!({ "kind": "execute", "rawInput": { "CommandLine": "npm test" }, "locations": [{ "path": "/work" }] })), allowed);
        assert_eq!(ask("Bash", json!({ "command": "npm test && rm x" })), None);
        assert_eq!(ask("Bash", json!({ "command": "cd /work && git push" })), Some(Decision::Ask));
        assert_eq!(ask("Edit", json!({ "file_path": "/work/src/a.ts" })), allowed);
        assert_eq!(ask("fileChange", json!({ "changes": [{ "path": "/work/src/a.ts" }, { "path": "/work/b.ts" }] })), None);
        assert!(matches!(ask("fileChange", json!({ "changes": { "/work/src/a.ts": {}, "/work/web/.env": {} } })), Some(Decision::Deny(_))));
        assert_eq!(ask("WebFetch", json!({ "url": "https://docs.rs/x" })), allowed);
        assert_eq!(ask("mcp__github__list_issues", json!({ "state": "open" })), allowed);
        assert_eq!(ask("mcp__other__x", json!({})), None);
        // More than the command itself is a question of its own.
        assert_eq!(ask("commandExecution", json!({ "command": "npm test", "additionalPermissions": { "network": true } })), None);
        assert_eq!(ask("permissions", json!({ "permissions": { "fileSystem": {} } })), None);
        assert_eq!(decide_for_connected_agent(&RuleSet::default(), "Bash", &json!({ "command": "ls" }), work), None);
    }

    #[test]
    fn action_and_effect_use_stable_wire_names() {
        assert_eq!(Action::Tool.as_str(), "tool");
        assert_eq!(Action::Command.as_str(), "command");
        assert_eq!(Action::Path.as_str(), "path");
        assert_eq!(Action::Host.as_str(), "host");
        assert_eq!(Effect::Allow.as_str(), "allow");
        assert_eq!(Effect::Deny.as_str(), "deny");
        assert_eq!(Effect::Ask.as_str(), "ask");
        for action in [Action::Tool, Action::Command, Action::Path, Action::Host] {
            assert_eq!(Action::parse(action.as_str()), Some(action));
        }
        for effect in [Effect::Allow, Effect::Deny, Effect::Ask] {
            assert_eq!(Effect::parse(effect.as_str()), Some(effect));
        }
        assert_eq!(Action::parse("nonsense"), None);
        assert_eq!(Effect::parse("nonsense"), None);
    }

    #[test]
    fn wildcards_match_zero_or_more_and_exactly_one_character() {
        assert!(command_matches("*", ""));
        assert!(command_matches("*", "cargo test"));
        assert!(command_matches("cargo*", "cargo test"));
        assert!(command_matches("*test", "cargo test"));
        // "?" covers exactly one character, the space included.
        assert!(command_matches("cargo?test", "cargo test"));
        assert!(!command_matches("cargo?test", "cargo  test"));
        assert!(!command_matches("cargo?test", "cargo test "));
        assert!(!command_matches("cargo?test", "cargotest"));
    }

    #[test]
    fn matching_covers_the_whole_value() {
        assert!(!command_matches("car", "cargo test"));
        assert!(command_matches("car", "car"));
        assert!(!command_matches("cargo test", "cargo test --lib"));
    }

    #[test]
    fn a_trailing_star_also_matches_the_bare_value() {
        assert!(command_matches("cargo test *", "cargo test"));
        assert!(command_matches("cargo test *", "cargo test --lib"));
        assert!(!command_matches("cargo test *", "cargo build"));
    }

    #[test]
    fn the_last_matching_rule_wins() {
        let allow_then_deny = rules(vec![
            rule(Action::Command, "cargo test*", Effect::Allow),
            rule(Action::Command, "cargo test --lib*", Effect::Deny),
        ]);
        assert_eq!(
            allow_then_deny.evaluate(Action::Command, "cargo test --lib"),
            Some(Effect::Deny)
        );
        assert_eq!(
            allow_then_deny.evaluate(Action::Command, "cargo test"),
            Some(Effect::Allow)
        );
        let deny_then_allow = rules(vec![
            rule(Action::Command, "cargo test --lib*", Effect::Deny),
            rule(Action::Command, "cargo test*", Effect::Allow),
        ]);
        assert_eq!(
            deny_then_allow.evaluate(Action::Command, "cargo test --lib"),
            Some(Effect::Allow)
        );
    }

    #[test]
    fn a_rule_set_without_a_match_decides_nothing() {
        let empty = RuleSet::default();
        assert_eq!(empty.evaluate(Action::Command, "cargo test"), None);
        let other = rules(vec![rule(Action::Command, "cargo test*", Effect::Allow)]);
        assert_eq!(other.evaluate(Action::Path, "cargo test"), None);
        assert_eq!(other.evaluate(Action::Command, "npm run dev"), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_rule_holds_for_a_folder_under_every_name_it_has() {
        let dir = tempfile::tempdir().unwrap();
        let real = dunce::canonicalize(dir.path()).unwrap();
        std::fs::create_dir_all(real.join("work/src")).unwrap();
        std::os::unix::fs::symlink(real.join("work"), real.join("code")).unwrap();
        let named = |rest: &str| format!("{}/code/{rest}", real.display());
        let target = |rest: &str| format!("{}/work/{rest}", real.display());
        assert!(path_matches(&named("secret.txt"), &target("secret.txt")));
        assert!(path_matches(&named("src/**"), &target("src/a/b.rs")));
        assert!(path_matches(&named("not/there/yet.txt"), &target("not/there/yet.txt")));
        assert!(!path_matches(&named("src/**"), &target("other/b.rs")));
        assert!(!path_matches(&named("secret.txt"), &target("secret.txt.bak")));
        // The name in the rule still matches as it is written.
        assert!(path_matches(&named("src/*"), &named("src/a.rs")));
    }

    #[test]
    fn path_patterns_follow_directory_boundaries() {
        assert!(path_matches("src/**", "src/a/b.rs"));
        assert!(path_matches("src/**", "src"));
        assert!(!path_matches("src/**", "other/a.rs"));
        assert!(path_matches("**/*.env", "a/b/.env"));
        assert!(path_matches("**/*.env", ".env"));
        assert!(path_matches("src/main.rs", "src/main.rs"));
        assert!(path_matches("src/main.rs", "project/src/main.rs"));
        assert!(!path_matches("src/main.rs", "src/other.rs"));
        assert!(path_matches("src\\main.rs", "src/main.rs"));
    }

    #[test]
    fn host_patterns_match_whole_labels_only() {
        assert!(host_matches("*.example.com", "api.example.com"));
        assert!(!host_matches("*.example.com", "example.com"));
        assert!(host_matches("example.*", "example.org"));
        assert!(!host_matches("example.*", "example.evil.com"));
        assert!(host_matches("*.EXAMPLE.com", "API.example.COM"));
        assert!(host_matches("example.com", "example.com"));
        assert!(!host_matches("example.com", "api.example.com"));
    }

    #[test]
    fn rules_for_local_servers_survive_the_shorter_names() {
        let id = "local-816d9dfb-0ea5-412d-bd81-88fead52bc0d";
        let alias = crate::connectors::tool_alias(id, "generate_image");
        let digest = alias.rsplit('_').next().unwrap();
        for pattern in [
            format!("local_816d9dfb_0ea5_412d_bd81_88fead52bc0d_gene_{digest}"),
            "local_816d9dfb_0ea5_412d_bd81_88fead52bc0d_*".into(),
            "local_816d9dfb_0ea5_412d_bd81_88fead52bc0d*".into(),
            "local_816d9dfb_0ea5_412d_bd81_88fead52bc0d_gen*".into(),
            "local_816d9dfb_0ea5*".into(),
            "local_816d9dfb_*".into(),
            alias.clone(),
        ] {
            assert!(tool_matches(&pattern, &alias), "{pattern}");
        }
        for pattern in [
            "local_816d9dfb_0ea5_412d_bd81_88fead52bc0d_gene_0000000000000000",
            "local_816d9dfb_0ea5_412d_bd81_88fead52bc0d_delete*",
            "local_00000000_0ea5_412d_bd81_88fead52bc0d_*",
            "local_816d9dfb_make*",
            "local_execute_command",
        ] {
            assert!(!tool_matches(pattern, &alias), "{pattern}");
        }
        assert!(!tool_matches(
            "local_816d9dfb_0ea5*",
            "local_execute_command"
        ));
    }

    #[test]
    fn tool_patterns_match_the_alias_or_a_trailing_wildcard() {
        assert!(tool_matches("shell_run", "shell_run"));
        assert!(!tool_matches("shell_run", "shell_run_all"));
        assert!(tool_matches("shell*", "shell_run"));
        assert!(!tool_matches("shell*", "process_start"));
    }

    #[test]
    fn catalog_keeps_possible_calls_and_respects_ordered_tool_denials() {
        let deny = rule(Action::Tool, "*", Effect::Deny);
        assert!(rules(vec![]).may_offer_tool("workspace_read_file"));
        for (alias, action, pattern) in [
            ("workspace_read_file", Action::Path, "src/**"),
            ("workspace_apply_patch", Action::Path, "src/**"),
            ("workspace_copy_file", Action::Path, "src/**"),
            ("verification_run", Action::Command, "cargo test*"),
            ("web_fetch", Action::Host, "example.org"),
        ] {
            for exception in [Effect::Ask, Effect::Allow] {
                let scoped = rule(action, pattern, exception);
                assert!(rules(vec![deny.clone(), scoped.clone()]).may_offer_tool(alias));
                assert!(!rules(vec![scoped.clone(), deny.clone()]).may_offer_tool(alias));
                assert!(!rules(vec![deny.clone(), scoped]).may_offer_tool("todo_add"));
            }
            assert!(
                !rules(vec![deny.clone(), rule(action, pattern, Effect::Deny)])
                    .may_offer_tool(alias)
            );
        }
        let allow = rule(Action::Tool, "workspace_*", Effect::Allow);
        let block = rule(Action::Tool, "workspace_read_file", Effect::Deny);
        let path = rule(Action::Path, "src/**", Effect::Ask);
        let set = rules(vec![deny, allow, path, block]);
        assert!(set.may_offer_tool("workspace_list_files"));
        assert!(!set.may_offer_tool("workspace_read_file"));
        assert!(!set.may_offer_tool("web_read"));
    }

    #[test]
    fn a_deny_rule_beats_full_access() {
        let set = rules(vec![rule(Action::Command, "rm *", Effect::Deny)]);
        let decision = decide(
            &set,
            crate::permissions::AccessMode::FullAccess,
            Action::Command,
            "rm -rf build",
            false,
        );
        assert!(matches!(decision, Decision::Deny(reason) if reason.contains("rm -rf build")));
    }

    #[test]
    fn an_ask_rule_forces_a_prompt_under_full_access() {
        let set = rules(vec![rule(Action::Command, "cargo *", Effect::Ask)]);
        let decision = decide(
            &set,
            crate::permissions::AccessMode::FullAccess,
            Action::Command,
            "cargo test",
            false,
        );
        assert_eq!(decision, Decision::Ask);
    }

    #[test]
    fn an_allow_rule_permits_a_call_under_ask_mode() {
        let set = rules(vec![rule(Action::Command, "cargo test*", Effect::Allow)]);
        let decision = decide(
            &set,
            crate::permissions::AccessMode::Ask,
            Action::Command,
            "cargo test",
            false,
        );
        assert_eq!(decision, Decision::Allow(RULE_ALLOW_REASON));
    }

    #[test]
    fn without_a_rule_the_access_mode_decides_exactly_as_before() {
        let empty = RuleSet::default();
        for mode in [
            crate::permissions::AccessMode::Ask,
            crate::permissions::AccessMode::AutoApprove,
            crate::permissions::AccessMode::FullAccess,
        ] {
            for trusted_read in [true, false] {
                let decision = decide(&empty, mode, Action::Command, "cargo test", trusted_read);
                match mode.automatic_reason(trusted_read) {
                    Some(reason) => assert_eq!(decision, Decision::Allow(reason)),
                    None => assert_eq!(decision, Decision::Ask),
                }
            }
        }
        // A trusted read still auto-approves under auto-approve.
        let decision = decide(
            &empty,
            crate::permissions::AccessMode::AutoApprove,
            Action::Path,
            "src/main.rs",
            true,
        );
        assert!(matches!(decision, Decision::Allow(_)));
    }

    #[test]
    fn an_allow_rule_never_overrides_a_tool_that_always_asks() {
        let set = rules(vec![rule(Action::Tool, "git_commit*", Effect::Allow)]);
        let decision = decide_for_tool(
            &set,
            crate::permissions::AccessMode::FullAccess,
            Action::Tool,
            "git_commit",
            false,
            true,
        );
        assert_eq!(decision, Decision::Ask);
        let without_pin = decide_for_tool(
            &set,
            crate::permissions::AccessMode::FullAccess,
            Action::Tool,
            "git_commit",
            false,
            false,
        );
        assert_eq!(without_pin, Decision::Allow(RULE_ALLOW_REASON));
        assert_eq!(
            decide_for_tool(
                &RuleSet::default(),
                crate::permissions::AccessMode::FullAccess,
                Action::Tool,
                "git_commit",
                false,
                true
            ),
            Decision::Ask
        );
        let deny = rules(vec![rule(Action::Tool, "git_commit", Effect::Deny)]);
        assert!(matches!(
            decide_for_tool(
                &deny,
                crate::permissions::AccessMode::FullAccess,
                Action::Tool,
                "git_commit",
                false,
                true
            ),
            Decision::Deny(_)
        ));
    }

    #[test]
    fn call_rules_combine_alias_and_path_in_user_order_and_preserve_always_ask() {
        let mode = crate::permissions::AccessMode::FullAccess;
        let args = json!({"path":"private/secret.txt"});
        let alias = "workspace_read_file";
        let path_deny = rule(Action::Path, "private/**", Effect::Deny);
        let tool_allow = rule(Action::Tool, alias, Effect::Allow);
        assert!(matches!(
            decide_for_call(
                &rules(vec![tool_allow.clone(), path_deny.clone()]),
                mode,
                alias,
                &args,
                true,
                false
            ),
            Decision::Deny(_)
        ));
        assert_eq!(
            decide_for_call(
                &rules(vec![path_deny, tool_allow]),
                mode,
                alias,
                &args,
                true,
                false
            ),
            Decision::Allow(RULE_ALLOW_REASON)
        );
        assert_eq!(
            decide_for_call(&RuleSet::default(), mode, alias, &args, true, true),
            Decision::Ask
        );
        let deny = rules(vec![rule(Action::Tool, alias, Effect::Deny)]);
        assert!(matches!(
            decide_for_call(&deny, mode, alias, &args, true, true),
            Decision::Deny(_)
        ));
    }

    #[test]
    fn a_rule_set_that_fails_to_parse_loads_as_empty() {
        let store = crate::store::Store::open_memory().unwrap();
        store.save_setting(RULES_KEY, &"not a rule set").unwrap();
        assert!(load(&store).rules.is_empty());
        // A saved set round-trips.
        let set = rules(vec![rule(Action::Command, "cargo test*", Effect::Allow)]);
        save(&store, &set).unwrap();
        let loaded = load(&store);
        assert_eq!(loaded.rules.len(), 1);
        assert_eq!(
            loaded.evaluate(Action::Command, "cargo test"),
            Some(Effect::Allow)
        );
    }

    #[test]
    fn saved_rules_use_the_documented_wire_format() {
        let set = rules(vec![
            rule(Action::Command, "cargo test*", Effect::Allow),
            rule(Action::Path, "**/*.env", Effect::Deny),
        ]);
        let json = serde_json::to_string(&set).unwrap();
        assert_eq!(
            json,
            r#"{"rules":[{"action":"command","resource":"cargo test*","effect":"allow"},{"action":"path","resource":"**/*.env","effect":"deny"}]}"#
        );
        let parsed: RuleSet = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed, set);
    }

    #[test]
    fn invalid_rules_are_rejected_with_their_position() {
        let views = vec![RuleView {
            action: "command".into(),
            resource: "cargo test".into(),
            effect: "maybe".into(),
        }];
        let error = validate_views(&views).unwrap_err();
        assert!(error.contains("Rule 1"), "{error}");
        let empty_resource = vec![RuleView {
            action: "command".into(),
            resource: String::new(),
            effect: "allow".into(),
        }];
        assert!(validate_views(&empty_resource).is_err());
        let unknown_action = vec![RuleView {
            action: "shell".into(),
            resource: "cargo test".into(),
            effect: "allow".into(),
        }];
        assert!(validate_views(&unknown_action)
            .unwrap_err()
            .contains("Rule 1"));
        let too_many: Vec<RuleView> = (0..=MAX_RULES)
            .map(|_| RuleView {
                action: "command".into(),
                resource: "cargo test".into(),
                effect: "allow".into(),
            })
            .collect();
        assert!(validate_views(&too_many).is_err());
    }

    #[test]
    fn classify_maps_the_documented_aliases() {
        assert_eq!(
            classify("shell_run", &json!({"command": "cargo test"})),
            (Action::Command, "cargo test".to_string())
        );
        assert_eq!(
            classify("process_start", &json!({"command": "npm run dev"})),
            (Action::Command, "npm run dev".to_string())
        );
        assert_eq!(
            classify("check_run", &json!({"command": "cargo check"})),
            (Action::Command, "cargo check".to_string())
        );
        assert_eq!(
            classify("run_code", &json!({"code": "print(1)"})),
            (Action::Command, "print(1)".to_string())
        );
        assert_eq!(
            classify("terminal_send", &json!({"id": "t1", "input": "ls -la"})),
            (Action::Command, "ls -la".to_string())
        );
        for alias in [
            "workspace_edit_file",
            "workspace_write_file",
            "workspace_create_file",
            "workspace_read_file",
            "workspace_list_files",
            "workspace_document_inspect",
            "workspace_document_read",
            "workspace_media_inspect",
            "workspace_view_image",
            "file_write",
            "file_read",
            "file_search",
        ] {
            assert_eq!(
                classify(alias, &json!({"path": "src/main.rs"})),
                (Action::Path, "src/main.rs".to_string()),
                "{alias}"
            );
        }
        assert_eq!(
            classify(
                "workspace_apply_patch",
                &json!({"changes": [{"kind": "edit", "path": "a.txt"}, {"kind": "edit", "path": "b.txt"}]})
            ),
            (Action::Path, "a.txt".to_string())
        );
        assert_eq!(
            classify("web_fetch", &json!({"url": "https://Example.com/a/b"})),
            (Action::Host, "example.com".to_string())
        );
        assert_eq!(
            classify(
                "web_fetch_url",
                &json!({"url": "http://example.org:8080/x"})
            ),
            (Action::Host, "example.org".to_string())
        );
        assert_eq!(
            classify("web_read", &json!({"url": "https://example.com"})),
            (Action::Host, "example.com".to_string())
        );
        assert_eq!(
            classify("web_search", &json!({"question": "why"})),
            (Action::Tool, "web_search".to_string())
        );
        assert_eq!(
            classify("todo_write", &json!({})),
            (Action::Tool, "todo_write".to_string())
        );
    }

    #[test]
    fn a_folder_rule_does_not_reach_up_to_what_the_project_lies_in() {
        use std::path::Path;
        let root = Path::new("/home/me/docs/private/shop");
        let inside = |pattern: &str, part: &str| covers_inside(pattern, root, Path::new(part));
        for (pattern, part, covered) in [
            ("docs/**", "src/a.rs", false),
            ("docs/**", "docs/a.md", true),
            ("docs/**", "site/docs/a.md", true),
            ("private/**", "", false),
            ("**/private/**", "src/a.rs", false),
            ("**", "src/a.rs", true),
            // Rules that name the project, or start at the top, mean what they say.
            ("shop/**", "src/a.rs", true),
            ("private/shop/src/**", "src/a.rs", true),
            ("/home/me/docs/**", "src/a.rs", true),
            ("/home/me/other/**", "src/a.rs", false),
        ] {
            assert_eq!(inside(pattern, part), covered, "{pattern} {part}");
        }
        let roots = Some((root, root));
        assert!(!path_rule_hits("docs/**", "/home/me/docs/private/shop/src/a.rs", roots));
        assert!(!path_rule_hits("docs/**", "src/a.rs", roots));
        assert!(path_rule_hits("docs/**", "/home/me/docs/other/b.rs", roots));
        let rules = RuleSet { rules: vec![Rule { action: Action::Path, resource: "docs/**".into(), effect: Effect::Deny }] };
        let search = SearchPermissions::with_canonical_root(rules, root.into(), root.into(), "file_search");
        assert!(search.allows("src/a.rs") && !search.allows("docs/a.md"));
    }

    #[test]
    fn multi_path_decisions_check_every_target_and_preserve_rule_order() {
        let mode = crate::permissions::AccessMode::FullAccess;
        let patch = json!({"changes":[{"path":"public.txt"},{"path":"private.txt"}]});
        let transfer = json!({"path":"public.txt","destination":"private.txt"});
        let batch_read = json!({"files":[{"path":"public.txt"},{"path":"private.txt"}]});
        let outline = json!({"paths":["public.txt","private.txt"]});
        for (alias, args) in [
            ("workspace_apply_patch", &patch),
            ("workspace_copy_file", &transfer),
            ("workspace_move_file", &transfer),
            ("workspace_copy_directory", &transfer),
            ("workspace_move_directory", &transfer),
            ("workspace_read_files", &batch_read),
            ("workspace_outline", &outline),
        ] {
            for effect in [Effect::Deny, Effect::Ask] {
                let rules = RuleSet {
                    rules: vec![Rule {
                        action: Action::Path,
                        resource: "private.txt".into(),
                        effect,
                    }],
                };
                let result = decide_for_call(&rules, mode, alias, args, false, false);
                assert_eq!(
                    matches!(result, Decision::Deny(_)),
                    effect == Effect::Deny,
                    "{alias}: {result:?}"
                );
                assert_eq!(
                    result == Decision::Ask,
                    effect == Effect::Ask,
                    "{alias}: {result:?}"
                );
            }
            let allow_first = RuleSet {
                rules: vec![
                    Rule {
                        action: Action::Tool,
                        resource: alias.into(),
                        effect: Effect::Allow,
                    },
                    Rule {
                        action: Action::Path,
                        resource: "private.txt".into(),
                        effect: Effect::Deny,
                    },
                ],
            };
            assert!(
                matches!(
                    decide_for_call(&allow_first, mode, alias, args, false, false),
                    Decision::Deny(_)
                ),
                "{alias}"
            );
            let mut deny_first = allow_first.clone();
            deny_first.rules.reverse();
            assert!(
                matches!(
                    decide_for_call(&deny_first, mode, alias, args, false, false),
                    Decision::Allow(_)
                ),
                "{alias}"
            );
            let only_public = RuleSet {
                rules: vec![Rule {
                    action: Action::Path,
                    resource: "public.txt".into(),
                    effect: Effect::Allow,
                }],
            };
            assert_eq!(
                decide_for_call(
                    &only_public,
                    crate::permissions::AccessMode::Ask,
                    alias,
                    args,
                    false,
                    false
                ),
                Decision::Ask,
                "{alias}: an Allow for one path cannot grant the other"
            );
        }
    }
}
