use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    path::{Component, Path},
    sync::Arc,
};

#[path = "workspace_documents.rs"]
pub(crate) mod documents;
#[path = "workspace_notebook.rs"]
mod notebook;
#[path = "workspace_patch.rs"]
pub(crate) mod patch;
#[path = "workspace_search.rs"]
mod search;

pub const TOOL_COUNT: usize = 31;

pub struct Workspace {
    directory: Dir,
    root: std::path::PathBuf,
    selected_root: std::path::PathBuf,
    transaction_lock: Arc<std::sync::RwLock<()>>,
    permission_db: Option<std::path::PathBuf>,
}

/// Mutations and recovery take the exclusive root guard; pure reads share it.
pub(crate) fn is_write_call(name: &str) -> bool {
    matches!(
        name,
        "apply_patch"
            | "copy_file"
            | "move_file"
            | "delete_file"
            | "recover_patch"
            | "create_file"
            | "create_directory"
            | "edit_file"
            | "write_file"
            | "write_file_base64"
            | "append_file"
            | "multi_edit"
            | "edit_lines"
            | "delete_directory"
            | "move_directory"
            | "copy_directory"
            | "notebook_edit"
            | crate::repositories::EDIT
    )
}

/// Compare an already authorized absolute spelling with a canonical path.
pub(crate) fn same_canonical_path(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        fn comparable(path: &Path) -> String {
            let text = path.to_string_lossy().to_lowercase();
            if let Some(unc) = text.strip_prefix(r"\\?\unc\") {
                return format!(r"\\{unc}");
            }
            text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned()
        }
        comparable(left) == comparable(right)
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

/// Open each parent separately without following links. Holding the parent
/// handles and refusing leaf links also protects sensitive paths from aliases
/// and directory/symlink swaps between metadata checks and the actual open.
pub(crate) fn parent_no_links(directory: &Dir, path: &str) -> std::io::Result<(Dir, String)> {
    let mut parent = directory.try_clone()?;
    let parts: Vec<_> = path.split('/').collect();
    if parts.is_empty()
        || parts.iter().any(|part| {
            part.is_empty() || matches!(*part, "." | "..") || part.contains(['\\', ':'])
        })
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Use a relative path without links or traversal.",
        ));
    }
    for part in &parts[..parts.len() - 1] {
        parent = parent.open_dir_nofollow(part)?;
    }
    Ok((parent, parts[parts.len() - 1].to_string()))
}

/// Ensure every intermediate parent directory exists inside `directory` without
/// ever following symlinks. Returns `(parent_dir, leaf_name, newly_created_dirs)`
/// where `newly_created_dirs` lists relative paths created by this call so a
/// caller can roll them back if creating the leaf file fails.
pub(crate) fn ensure_parent_dirs_no_links(
    directory: &Dir,
    path: &str,
) -> std::io::Result<(Dir, String, Vec<String>)> {
    let mut parent = directory.try_clone()?;
    let parts: Vec<_> = path.split('/').collect();
    if parts.is_empty()
        || parts.iter().any(|part| {
            part.is_empty() || matches!(*part, "." | "..") || part.contains(['\\', ':'])
        })
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Use a relative path without links or traversal.",
        ));
    }
    let mut created = Vec::new();
    let mut prefix = String::new();
    for part in &parts[..parts.len() - 1] {
        if !prefix.is_empty() {
            prefix.push('/');
        }
        prefix.push_str(part);
        match parent.open_dir_nofollow(part) {
            Ok(dir) => parent = dir,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let mut made = false;
                match parent.create_dir(part) {
                    Ok(()) => {
                        made = true;
                        let _ = patch::sync_dir(&parent);
                    }
                    Err(create_err) if create_err.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(create_err) => {
                        remove_created_dirs_no_links(directory, &created);
                        return Err(create_err);
                    }
                }
                match parent.open_dir_nofollow(part) {
                    Ok(dir) => {
                        if made {
                            created.push(prefix.clone());
                        }
                        parent = dir;
                    }
                    Err(open_err) => {
                        if made {
                            created.push(prefix.clone());
                        }
                        remove_created_dirs_no_links(directory, &created);
                        return Err(open_err);
                    }
                }
            }
            Err(error) => {
                remove_created_dirs_no_links(directory, &created);
                return Err(error);
            }
        }
    }
    Ok((parent, parts[parts.len() - 1].to_string(), created))
}

pub(crate) fn remove_created_dirs_no_links(directory: &Dir, created: &[String]) {
    for path in created.iter().rev() {
        if let Ok((parent, leaf)) = parent_no_links(directory, path) {
            if parent.remove_dir(&leaf).is_ok() {
                let _ = patch::sync_dir(&parent);
            }
        }
    }
}

/// Session-scoped tracker of the latest SHA-256 hash observed for each
/// workspace file via read/write/edit tool results. Auto-fills omitted
/// `expected_sha256` on edits and overwrites of files already read or written
/// in this session while strictly preserving read-before-edit and external
/// conflict detection.
#[derive(Default, Clone, Debug)]
pub(crate) struct FileReadTracker {
    hashes: std::collections::HashMap<String, String>,
}

impl FileReadTracker {
    const MAX_ENTRIES: usize = 4096;

    pub fn new() -> Self {
        Self::default()
    }

    pub fn seed_from_messages(&mut self, messages: &[Value]) {
        for message in messages {
            if message["role"] != "tool" {
                continue;
            }
            let Some(text) = message["content"].as_str() else {
                continue;
            };
            if let Ok(parsed) = serde_json::from_str::<Value>(text) {
                self.observe_result(&parsed);
            }
        }
    }

    fn record(&mut self, path: &str, sha256: &str) {
        if path.is_empty()
            || sha256.len() != 64
            || !sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return;
        }
        if self.hashes.len() >= Self::MAX_ENTRIES && !self.hashes.contains_key(path) {
            return;
        }
        self.hashes
            .insert(path.to_string(), sha256.to_ascii_lowercase());
    }

    pub fn observe_result(&mut self, result: &Value) {
        if crate::tool_envelope::failed(result) {
            return;
        }
        let data = result.get("data").unwrap_or(result);
        if let (Some(path), Some(sha)) = (data["path"].as_str(), data["sha256"].as_str()) {
            self.record(path, sha);
        }
        if let Some(files) = data["files"].as_array() {
            for file in files {
                if let (Some(path), Some(sha)) = (file["path"].as_str(), file["sha256"].as_str()) {
                    self.record(path, sha);
                }
            }
        }
        if let Some(changes) = data["changes"].as_array() {
            for change in changes {
                let Some(path) = change["path"].as_str() else {
                    continue;
                };
                if change["kind"].as_str() == Some("delete") {
                    self.hashes.remove(path);
                } else if let Some(sha) = change["sha256"].as_str() {
                    if let Some(rename_to) = change["renameTo"].as_str() {
                        self.hashes.remove(path);
                        self.record(rename_to, sha);
                    } else {
                        self.record(path, sha);
                    }
                }
            }
        }
    }

    pub fn get(&self, path: &str) -> Option<&str> {
        self.hashes.get(path).map(String::as_str)
    }

    pub fn inject_expected_sha256(&self, alias: &str, args: &mut Value) {
        let Some(object) = args.as_object_mut() else {
            return;
        };
        let lookup_path = |map: &serde_json::Map<String, Value>| -> Option<String> {
            for key in ["path", "file_path", "filepath"] {
                if let Some(path) = map
                    .get(key)
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    return Some(path.to_string());
                }
            }
            None
        };
        match alias {
            "workspace_edit_file"
            | "workspace_multi_edit"
            | "workspace_edit_lines"
            | "workspace_append_file"
            | "workspace_write_file"
            | "workspace_write_file_base64" => {
                let missing = object
                    .get("expected_sha256")
                    .is_none_or(|value| value.is_null());
                if missing {
                    if let Some(sha) = lookup_path(object).and_then(|p| self.get(&p)) {
                        object.insert("expected_sha256".into(), json!(sha));
                    }
                }
            }
            "workspace_apply_patch" => {
                if let Some(changes) = object.get_mut("changes").and_then(Value::as_array_mut) {
                    for change in changes {
                        let Some(entry) = change.as_object_mut() else {
                            continue;
                        };
                        if entry.get("kind").and_then(Value::as_str) != Some("edit") {
                            continue;
                        }
                        let missing = entry
                            .get("expected_sha256")
                            .is_none_or(|value| value.is_null());
                        if missing {
                            if let Some(sha) = lookup_path(entry).and_then(|p| self.get(&p)) {
                                entry.insert("expected_sha256".into(), json!(sha));
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

pub(crate) fn open_file_no_links(
    directory: &Dir,
    path: &str,
    options: &mut OpenOptions,
) -> std::io::Result<cap_std::fs::File> {
    let (parent, name) = parent_no_links(directory, path)?;
    options.follow(FollowSymlinks::No);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(rustix::fs::OFlags::NONBLOCK.bits() as i32);
    }
    let file = parent.open_with(name, options)?;
    if !file.metadata()?.is_file() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Only regular workspace files are supported.",
        ));
    }
    Ok(file)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadRequest {
    path: String,
    #[serde(default, rename = "force_full")]
    _force_full: bool,
    #[serde(default = "first_line")]
    start_line: usize,
    #[serde(default = "default_lines")]
    line_count: usize,
}
fn first_line() -> usize {
    1
}
fn default_lines() -> usize {
    200
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PathRequest {
    path: String,
}
pub(crate) enum MentionTarget {
    Directory,
    File {
        bytes: Vec<u8>,
        total_len: u64,
        truncated: bool,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchRequest {
    query: String,
    #[serde(default)]
    include_generated: bool,
}
// ponytail: naive recursive DFS — no .gitignore, no glob engine, no
// parallelism — bounded by the caps below. Upgrade to the `ignore` crate
// if searches over huge trees get slow.
const SEARCH_MAX_SCANNED: usize = 50_000;
const SEARCH_MAX_RESULTS: usize = 200;
const SEARCH_MAX_DEPTH: usize = 32;
const GENERATED_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    ".git",
    "__pycache__",
    ".next",
    "build",
    "coverage",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Truncation {
    None,
    Result,
    Scan,
    Depth,
}

impl Truncation {
    fn as_str(self) -> Option<&'static str> {
        match self {
            Self::None => None,
            Self::Result => Some("result"),
            Self::Scan => Some("scan"),
            Self::Depth => Some("depth"),
        }
    }
}

fn is_generated_dir(name: &str) -> bool {
    GENERATED_DIRS
        .iter()
        .any(|dir| name.eq_ignore_ascii_case(dir))
}

struct SearchLimits {
    scan: usize,
    results: usize,
    depth: usize,
}

/// Depth-first walk collecting files whose name or `/`-joined relative path
/// contains `needle` (already lowercased). Links are never entered or
/// returned. A bound stops the walk and names which limit was hit.
#[allow(clippy::too_many_arguments)] // Recursive traversal shares one bounded search state.
fn search_in(
    directory: &Dir,
    prefix: &str,
    needle: &str,
    depth: usize,
    scanned: &mut usize,
    results: &mut Vec<String>,
    include_generated: bool,
    limits: &SearchLimits,
    permissions: Option<&crate::permission_rules::SearchPermissions>,
    restricted: &mut bool,
) -> Result<Truncation, String> {
    for entry in directory.entries().map_err(|error| error.to_string())? {
        if results.len() >= limits.results {
            return Ok(Truncation::Result);
        }
        if *scanned >= limits.scan {
            return Ok(Truncation::Scan);
        }
        let entry = entry.map_err(|error| error.to_string())?;
        *scanned += 1;
        let kind = entry.file_type().map_err(|error| error.to_string())?;
        if kind.is_symlink() {
            continue;
        }
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        let path = if prefix.is_empty() {
            name.to_string()
        } else {
            format!("{prefix}/{name}")
        };
        if kind.is_dir() {
            if !include_generated && is_generated_dir(&name) {
                continue;
            }
            if depth >= limits.depth {
                return Ok(Truncation::Depth);
            }
            let child = directory
                .open_dir_nofollow(&file_name)
                .map_err(|error| error.to_string())?;
            let child_limit = search_in(
                &child,
                &path,
                needle,
                depth + 1,
                scanned,
                results,
                include_generated,
                limits,
                permissions,
                restricted,
            )?;
            if child_limit != Truncation::None {
                return Ok(child_limit);
            }
        } else if permissions.is_some_and(|policy| !policy.allows(&path)) {
            *restricted = true;
        } else if path.to_lowercase().contains(needle) {
            results.push(path);
        }
    }
    Ok(Truncation::None)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditRequest {
    path: String,
    #[serde(default)]
    expected_sha256: Option<String>,
    old_text: String,
    new_text: String,
    /// Replace every occurrence instead of requiring a unique match.
    #[serde(default)]
    replace_all: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadFilesRequest {
    files: Vec<ReadRequest>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OutlineRequest {
    paths: Vec<String>,
    #[serde(default = "default_outline_symbols")]
    max_symbols_per_file: usize,
}

fn default_outline_symbols() -> usize {
    120
}

pub(crate) fn extract_outline_symbols(path: &str, text: &str, max_symbols: usize) -> (Vec<String>, bool) {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let mut symbols = Vec::new();
    let mut truncated = false;
    for (idx, raw_line) in text.lines().enumerate() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("//")
            || trimmed.starts_with("/*")
            || trimmed.starts_with('*')
        {
            continue;
        }
        let matched = match ext.as_str() {
            "rs" => is_rust_symbol(trimmed),
            "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" => is_ts_js_symbol(trimmed),
            "py" => is_python_symbol(raw_line, trimmed),
            "go" => {
                trimmed.starts_with("func ")
                    || trimmed.starts_with("type ")
                    || trimmed.starts_with("const ")
                    || trimmed.starts_with("var ")
            }
            "md" | "markdown" => trimmed.starts_with('#'),
            "css" | "scss" | "less" => {
                trimmed.ends_with('{')
                    && (trimmed.starts_with('.')
                        || trimmed.starts_with('#')
                        || trimmed.starts_with('@')
                        || trimmed.starts_with(":root")
                        || trimmed
                            .chars()
                            .next()
                            .is_some_and(|c| c.is_ascii_alphabetic()))
            }
            "html" | "htm" | "svg" => {
                let lower = trimmed.to_ascii_lowercase();
                lower.starts_with("<section")
                    || lower.starts_with("<header")
                    || lower.starts_with("<main")
                    || lower.starts_with("<nav")
                    || lower.starts_with("<footer")
                    || lower.starts_with("<canvas")
                    || lower.starts_with("<script")
                    || lower.starts_with("<style")
                    || lower.contains(" id=\"")
            }
            "glsl" | "vert" | "frag" | "comp" | "wgsl" => {
                trimmed.starts_with("struct ")
                    || trimmed.starts_with("uniform ")
                    || trimmed.starts_with("fn ")
                    || trimmed.starts_with("@vertex")
                    || trimmed.starts_with("@fragment")
                    || trimmed.starts_with("@compute")
                    || trimmed.starts_with("void ")
                    || trimmed.starts_with("vec")
                    || trimmed.starts_with("float ")
            }
            "toml" => trimmed.starts_with('[') && trimmed.ends_with(']'),
            "json" => {
                raw_line.starts_with("  \"")
                    && !raw_line.starts_with("    ")
                    && trimmed.contains("\":")
            }
            "yaml" | "yml" => {
                !raw_line.starts_with(' ') && !trimmed.starts_with('#') && trimmed.contains(':')
            }
            _ => is_generic_symbol(trimmed),
        };
        if matched {
            if symbols.len() >= max_symbols {
                truncated = true;
                break;
            }
            let snippet: String = trimmed.chars().take(120).collect();
            symbols.push(format!("{}: {snippet}", idx + 1));
        }
    }
    (symbols, truncated)
}

fn is_rust_symbol(trimmed: &str) -> bool {
    let rest = if let Some(after) = trimmed.strip_prefix("pub(") {
        after
            .split_once(')')
            .map(|(_, tail)| tail.trim_start())
            .unwrap_or(trimmed)
    } else {
        trimmed.strip_prefix("pub ").unwrap_or(trimmed).trim_start()
    };
    let rest = rest
        .strip_prefix("async ")
        .or_else(|| rest.strip_prefix("unsafe "))
        .or_else(|| rest.strip_prefix("const "))
        .unwrap_or(rest)
        .trim_start();
    let rest = rest.strip_prefix("fn ").map(|_| "fn ").unwrap_or(rest);
    rest.starts_with("fn ")
        || rest.starts_with("struct ")
        || rest.starts_with("enum ")
        || rest.starts_with("trait ")
        || rest.starts_with("impl ")
        || rest.starts_with("impl<")
        || rest.starts_with("mod ")
        || rest.starts_with("type ")
        || rest.starts_with("macro_rules!")
        || (trimmed.starts_with("pub const ") || trimmed.starts_with("const "))
}

fn is_ts_js_symbol(trimmed: &str) -> bool {
    let rest = trimmed
        .strip_prefix("export default ")
        .or_else(|| trimmed.strip_prefix("export "))
        .unwrap_or(trimmed)
        .trim_start();
    let rest = rest
        .strip_prefix("declare ")
        .or_else(|| rest.strip_prefix("abstract "))
        .or_else(|| rest.strip_prefix("async "))
        .unwrap_or(rest)
        .trim_start();
    rest.starts_with("function ")
        || rest.starts_with("class ")
        || rest.starts_with("interface ")
        || rest.starts_with("type ")
        || rest.starts_with("enum ")
        || rest.starts_with("namespace ")
        || ((rest.starts_with("const ") || rest.starts_with("let "))
            && (trimmed.contains("=>")
                || trimmed.contains("function(")
                || trimmed.contains(" = {")
                || trimmed.starts_with("export ")))
}

fn is_python_symbol(raw: &str, trimmed: &str) -> bool {
    let indent = raw.len() - raw.trim_start().len();
    indent <= 8
        && (trimmed.starts_with("def ")
            || trimmed.starts_with("async def ")
            || trimmed.starts_with("class "))
}

fn is_generic_symbol(trimmed: &str) -> bool {
    trimmed.starts_with("function ")
        || trimmed.starts_with("class ")
        || trimmed.starts_with("struct ")
        || trimmed.starts_with("enum ")
        || trimmed.starts_with("interface ")
        || trimmed.starts_with("def ")
        || trimmed.starts_with("fn ")
        || trimmed.starts_with("func ")
}
fn parse_hash(value: &str) -> Result<[u8; 32], String> {
    if value.len() != 64 || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Use the 64-character SHA-256 shown by read_file.".into());
    }
    let mut hash = [0u8; 32];
    for (index, chunk) in value.as_bytes().chunks(2).enumerate() {
        hash[index] =
            u8::from_str_radix(std::str::from_utf8(chunk).map_err(|_| "Invalid hash.")?, 16)
                .map_err(|_| "Invalid hash.")?;
    }
    Ok(hash)
}
pub(crate) fn valid_path(path: &str, root_allowed: bool) -> Result<(), String> {
    // ponytail: FS exfiltration deny-list lives in sandbox.rs; path-shape
    // rules stay here next to the cap-std enforcement.
    crate::sandbox::check_fs_path("", path, false)?;
    if root_allowed && path == "." {
        return Ok(());
    }
    if path.is_empty()
        || path.len() > 4096
        || path.contains(['\\', ':'])
        || path.split('/').any(|part| {
            part.is_empty()
                || part == "."
                || part == ".."
                || part.ends_with(['.', ' '])
                || part.chars().any(char::is_control)
                || is_device(part)
        })
        || Path::new(path)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("Use a relative workspace path with forward slashes, without parent traversal or Windows device names.".into());
    }
    Ok(())
}
fn is_device(part: &str) -> bool {
    let stem = part
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit())
}
/// Largest table for comparing two changed regions. Beyond it the whole region
/// counts as replaced, which is what a rewrite of that size mostly is.
const DIFF_CELLS: usize = 1_000_000;

/// Kept (` `), removed (`-`) and added (`+`) lines, with as few changes as possible.
fn line_changes<'a>(before: &[&'a str], after: &[&'a str]) -> Vec<(char, &'a str)> {
    let shared = |pairs: &mut dyn Iterator<Item = (&&'a str, &&'a str)>| {
        pairs.take_while(|(a, b)| a == b).count()
    };
    let start = shared(&mut before.iter().zip(after));
    let (old, new) = (&before[start..], &after[start..]);
    let end = shared(&mut old.iter().rev().zip(new.iter().rev()));
    let (old, new) = (&old[..old.len() - end], &new[..new.len() - end]);

    let mut lines: Vec<_> = before[..start].iter().map(|line| (' ', *line)).collect();
    let width = new.len() + 1;
    if (old.len() + 1).saturating_mul(width) > DIFF_CELLS {
        lines.extend(old.iter().map(|line| ('-', *line)));
        lines.extend(new.iter().map(|line| ('+', *line)));
    } else {
        // `common[i * width + j]` is how many lines `old[i..]` and `new[j..]` share.
        let mut common = vec![0u32; (old.len() + 1) * width];
        for i in (0..old.len()).rev() {
            for j in (0..new.len()).rev() {
                common[i * width + j] = if old[i] == new[j] {
                    common[(i + 1) * width + j + 1] + 1
                } else {
                    common[(i + 1) * width + j].max(common[i * width + j + 1])
                };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < old.len() || j < new.len() {
            if i < old.len() && j < new.len() && old[i] == new[j] {
                lines.push((' ', old[i]));
                i += 1;
                j += 1;
            } else if i < old.len()
                && (j == new.len()
                    || common[(i + 1) * width + j] >= common[i * width + j + 1])
            {
                lines.push(('-', old[i]));
                i += 1;
            } else {
                lines.push(('+', new[j]));
                j += 1;
            }
        }
    }
    lines.extend(before[before.len() - end..].iter().map(|line| (' ', *line)));
    lines
}

/// The changed places of a file with a few lines around each.
pub(crate) fn unified_diff(path: &str, before: &str, after: &str) -> String {
    const CONTEXT: usize = 3;
    let before: Vec<&str> = before.lines().collect();
    let after: Vec<&str> = after.lines().collect();
    let lines = line_changes(&before, &after);
    let mut hunks: Vec<std::ops::Range<usize>> = Vec::new();
    for (index, _) in lines.iter().enumerate().filter(|(_, (kind, _))| *kind != ' ') {
        let around = index.saturating_sub(CONTEXT)..(index + 1 + CONTEXT).min(lines.len());
        match hunks.last_mut() {
            Some(last) if around.start <= last.end => last.end = around.end,
            _ => hunks.push(around),
        }
    }
    if hunks.is_empty() {
        // Only the end of the last line changed, or nothing did.
        hunks.push(lines.len().saturating_sub(CONTEXT)..lines.len());
    }
    let mut diff = format!("--- a/{path}\n+++ b/{path}\n");
    let (mut at, mut old, mut new) = (0, 1, 1);
    for hunk in hunks {
        for (kind, _) in &lines[at..hunk.start] {
            old += usize::from(*kind != '+');
            new += usize::from(*kind != '-');
        }
        let count = |skip: char| lines[hunk.clone()].iter().filter(|(kind, _)| *kind != skip).count();
        let (removed, added) = (count('+'), count('-'));
        diff.push_str(&format!("@@ -{old},{removed} +{new},{added} @@\n"));
        for (kind, line) in &lines[hunk.clone()] {
            diff.push(*kind);
            diff.push_str(line);
            diff.push('\n');
        }
        (at, old, new) = (hunk.end, old + removed, new + added);
    }
    if diff.len() > 16_384 {
        let mut boundary = 16_384;
        while !diff.is_char_boundary(boundary) {
            boundary -= 1;
        }
        diff.truncate(boundary);
        diff.push_str("\n…diff truncated…\n");
    }
    diff
}
/// A bare operating system error names neither the path nor the fix.
fn explain_path_error(error: String, path: Option<&str>) -> String {
    let Some(path) = path else { return error };
    if error.starts_with("No such file or directory (os error") {
        format!("{path} does not exist in this workspace. Check the path with glob_files or list_files.")
    } else if error.starts_with("Not a directory (os error") {
        format!("{path} is a file or is inside a file. This tool needs a folder path.")
    } else if error.starts_with("Is a directory (os error") {
        format!("{path} is a folder. This tool needs a file path.")
    } else if error.starts_with("Permission denied (os error") {
        format!("The operating system denied access to {path}.")
    } else {
        error
    }
}

impl Workspace {
    pub(crate) fn permission_roots(&self) -> (&Path, &Path) {
        (&self.selected_root, &self.root)
    }
    /// Static preview reads share the transaction lock and the same scoped,
    /// no-follow opens as model file reads. Never publish arbitrary documents,
    /// dotfiles, directory listings, devices or unbounded file contents.
    pub(crate) fn preview_asset(&self, path: &str) -> Result<(Vec<u8>, &'static str), String> {
        valid_path(path, false)?;
        if path.split('/').any(|part| part.starts_with('.')) {
            return Err("Hidden preview resources are not served.".into());
        }
        let extension = Path::new(path)
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mime = match extension.as_str() {
            "html" | "htm" => "text/html; charset=utf-8",
            "css" => "text/css; charset=utf-8",
            "js" | "mjs" => "text/javascript; charset=utf-8",
            "json" => "application/json",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "svg" => "image/svg+xml",
            "ico" => "image/x-icon",
            "woff" => "font/woff",
            "woff2" => "font/woff2",
            "ttf" => "font/ttf",
            "wasm" => "application/wasm",
            "mp3" => "audio/mpeg",
            "ogg" => "audio/ogg",
            "wav" => "audio/wav",
            _ => return Err("Only static web assets can be previewed.".into()),
        };
        let _guard = self
            .transaction_lock
            .read()
            .map_err(|_| "Workspace transaction lock unavailable.")?;
        let file = open_file_no_links(&self.directory, path, OpenOptions::new().read(true))
            .map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        file.take(4 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > 4 * 1024 * 1024 {
            return Err("Preview resource exceeds 4 MiB.".into());
        }
        Ok((bytes, mime))
    }
    /// Raw UTF-8 source for the configured language server, using the same
    /// capability path, credential, recovery and opened-handle link policy.
    pub(crate) fn language_source(&self, path: &str) -> Result<String, String> {
        let _guard = self
            .transaction_lock
            .read()
            .map_err(|_| "Workspace transaction lock unavailable.")?;
        patch::ensure_clear(&self.directory)?;
        valid_path(path, false)?;
        let file = open_file_no_links(&self.directory, path, OpenOptions::new().read(true))
            .map_err(|e| e.to_string())?;
        patch::file_identity::single_link_identity(&file)?;
        let mut bytes = Vec::new();
        file.take(1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > 1024 * 1024 || bytes.contains(&0) {
            return Err(
                "Language server documents must be UTF-8 text without NUL and at most1MiB.".into(),
            );
        }
        String::from_utf8(bytes).map_err(|_| "Language server document must be UTF-8.".into())
    }
    pub(crate) fn language_optional_source(&self, path: &str) -> Result<Option<String>, String> {
        valid_path(path, false)?;
        match self.directory.symlink_metadata(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
            Ok(_) => self.language_source(path).map(Some),
        }
    }
    /// Bounded binary snapshot using the shared no-follow, identity and recovery policy.
    pub(crate) fn development_bytes(&self, path: &str, max: usize) -> Result<Vec<u8>, String> {
        self.development_optional_bytes(path, max)?
            .ok_or_else(|| "Development input does not exist.".into())
    }
    pub(crate) fn development_optional_bytes(
        &self,
        path: &str,
        max: usize,
    ) -> Result<Option<Vec<u8>>, String> {
        let _guard = self
            .transaction_lock
            .read()
            .map_err(|_| "Workspace transaction lock unavailable.")?;
        patch::ensure_clear(&self.directory)?;
        valid_path(path, false)?;
        let file = match open_file_no_links(&self.directory, path, OpenOptions::new().read(true)) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.to_string()),
        };
        patch::file_identity::single_link_identity(&file)?;
        let mut bytes = Vec::new();
        file.take(max as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > max {
            return Err("Development input exceeds the byte limit.".into());
        }
        Ok(Some(bytes))
    }

    /// Read a bounded, no-follow preview of an `@`-mentioned workspace file or
    /// confirm that the mention points to a directory inside the workspace.
    pub(crate) fn read_mention_target(
        &self,
        path: &str,
        max_bytes: usize,
    ) -> Result<Option<MentionTarget>, String> {
        let _guard = self
            .transaction_lock
            .read()
            .map_err(|_| "Workspace transaction lock unavailable.")?;
        patch::ensure_clear(&self.directory)?;
        valid_path(path, false)?;
        let (parent, leaf) =
            parent_no_links(&self.directory, path).map_err(|error| error.to_string())?;
        let meta = match parent.symlink_metadata(&leaf) {
            Ok(meta) => meta,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.to_string()),
        };
        if meta.file_type().is_symlink() {
            return Ok(None);
        }
        if meta.is_dir() {
            return Ok(Some(MentionTarget::Directory));
        }
        let file = match open_file_no_links(&self.directory, path, OpenOptions::new().read(true)) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.to_string()),
        };
        patch::file_identity::single_link_identity(&file)?;
        let total_len = meta.len();
        let mut bytes = Vec::new();
        file.take(max_bytes as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        let truncated = bytes.len() > max_bytes || total_len > max_bytes as u64;
        if bytes.len() > max_bytes {
            bytes.truncate(max_bytes);
        }
        Ok(Some(MentionTarget::File {
            bytes,
            total_len,
            truncated,
        }))
    }
    pub fn output_artifact(&self, path: &str) -> Result<(Vec<u8>, &'static str), String> {
        let _guard = self
            .transaction_lock
            .read()
            .map_err(|_| "Workspace transaction lock unavailable.")?;
        patch::ensure_clear(&self.directory)?;
        valid_path(path, false)?;
        let file = open_file_no_links(&self.directory, path, OpenOptions::new().read(true))
            .map_err(|e| e.to_string())?;
        if !file.metadata().map_err(|e| e.to_string())?.is_file() {
            return Err("Artifact must be a regular file.".into());
        }
        let mut bytes = Vec::new();
        file.take(2 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > 2 * 1024 * 1024 {
            return Err("Artifact preview exceeds 2 MiB. Open the file in your workspace.".into());
        }
        let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            "image/png"
        } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
            "image/jpeg"
        } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            "image/webp"
        } else if std::str::from_utf8(&bytes).is_ok() && !bytes.contains(&0) {
            "text/plain"
        } else {
            return Err("Preview supports PNG, JPEG, WebP or UTF-8 text. Open other artifacts in the workspace.".into());
        };
        Ok((bytes, mime))
    }
    /// Read executable source without line-number formatting or partial reads.
    pub fn read_script(&self, path: &str) -> Result<String, String> {
        let _guard = self
            .transaction_lock
            .read()
            .map_err(|_| "Workspace transaction lock unavailable.")?;
        patch::ensure_clear(&self.directory)?;
        valid_path(path, false)?;
        let file = open_file_no_links(&self.directory, path, OpenOptions::new().read(true))
            .map_err(|e| e.to_string())?;
        if !file.metadata().map_err(|e| e.to_string())?.is_file() {
            return Err("Script must be a regular file.".into());
        }
        let mut bytes = Vec::new();
        file.take(32769)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > 32768 {
            return Err("Python file exceeds 32768 bytes.".into());
        }
        String::from_utf8(bytes).map_err(|_| "Python source must be UTF-8.".into())
    }
    pub fn open(path: &str) -> Result<Self, String> {
        if path.is_empty() || !Path::new(path).is_absolute() {
            return Err("Choose an absolute workspace directory.".into());
        }
        let root = std::fs::canonicalize(path).map_err(|error| error.to_string())?;
        Ok(Self {
            directory: Dir::open_ambient_dir(&root, ambient_authority())
                .map_err(|error| format!("Could not open workspace: {error}"))?,
            transaction_lock: patch::root_lock(&root)?,
            root,
            selected_root: Path::new(path).to_path_buf(),
            permission_db: None,
        })
    }
    /// Bind model-facing searches to current saved permissions. Native editor
    /// operations use `open` without this model-tool policy.
    pub fn with_permission_store(mut self, database: &Path) -> Self {
        self.permission_db = Some(database.to_path_buf());
        self
    }
    fn search_permissions(
        &self,
        name: &str,
    ) -> Result<Option<crate::permission_rules::SearchPermissions>, String> {
        self.permission_db
            .as_ref()
            .map(|database| {
                crate::permission_rules::search_permissions_from_db(
                    database,
                    &self.selected_root,
                    &self.root,
                    &format!("workspace_{name}"),
                )
            })
            .transpose()
    }
    pub fn call(&self, name: &str, arguments: Value) -> Result<Value, String> {
        self.call_with_cancellation(name, arguments, None)
    }

    pub(crate) fn call_with_cancellation(
        &self,
        name: &str,
        arguments: Value,
        cancel: Option<&tokio::sync::watch::Receiver<()>>,
    ) -> Result<Value, String> {
        let path = arguments["path"]
            .as_str()
            .or_else(|| arguments["source"].as_str())
            .map(str::to_owned);
        self.dispatch_call(name, arguments, cancel)
            .map_err(|error| explain_path_error(error, path.as_deref()))
    }

    fn dispatch_call(
        &self,
        name: &str,
        arguments: Value,
        cancel: Option<&tokio::sync::watch::Receiver<()>>,
    ) -> Result<Value, String> {
        crate::tool_spec::check_argument_bytes(name, arguments.to_string().len())?;
        // Reads share the root guard; writes and recovery take it exclusively
        // so a transaction can never overlap a native reader.
        let _write_guard;
        let _read_guard;
        if is_write_call(name) {
            _write_guard = Some(
                self.transaction_lock
                    .write()
                    .map_err(|_| "Workspace transaction lock unavailable.")?,
            );
            _read_guard = None;
        } else {
            _read_guard = Some(
                self.transaction_lock
                    .read()
                    .map_err(|_| "Workspace transaction lock unavailable.")?,
            );
            _write_guard = None;
        }
        if cancel.is_some_and(|signal| signal.has_changed().is_err()) {
            return Err("Workspace operation cancelled before dispatch.".into());
        }
        if name != "recover_patch" {
            patch::ensure_clear(&self.directory)?;
        }
        let mut instruction_paths = ["path", "source", "destination"]
            .iter()
            .filter_map(|key| arguments[*key].as_str().map(str::to_owned))
            .collect::<Vec<_>>();
        if let Some(files) = arguments["files"].as_array() {
            for item in files {
                if let Some(path) = item["path"].as_str() {
                    instruction_paths.push(path.to_owned());
                }
            }
        }
        if let Some(paths) = arguments["paths"].as_array() {
            for path in paths {
                if let Some(path) = path.as_str() {
                    instruction_paths.push(path.to_owned());
                }
            }
        }
        let result = match name {
            "apply_patch" | "copy_file" | "move_file" | "delete_file" | "recover_patch"
            | "file_info" | "write_file" | "write_file_base64" | "append_file" | "multi_edit"
            | "edit_lines" | "list_tree" | "delete_directory" | "copy_directory"
            | "move_directory" => {
                let mut result = self.patch_call(name, arguments)?;
                // A written file is formatted in place before the result is
                // reported, so the model never has to guess whether the
                // project's own format check will pass.
                if matches!(
                    name,
                    "write_file"
                        | "write_file_base64"
                        | "append_file"
                        | "multi_edit"
                        | "edit_lines"
                ) {
                    self.format_changed_file(&mut result, cancel);
                }
                Ok(result)
            }
            "search_content" | "glob_files" => {
                let permissions = self.search_permissions(name)?;
                if name == "search_content" {
                    self.search_content(arguments, permissions.as_ref())
                } else {
                    self.glob_files(arguments, permissions.as_ref())
                }
            }
            "list_files" => {
                let request: PathRequest =
                    serde_json::from_value(arguments).map_err(|error| error.to_string())?;
                valid_path(&request.path, true)?;
                let directory = if request.path == "." {
                    self.directory.try_clone()
                } else {
                    parent_no_links(&self.directory, &request.path)
                        .and_then(|(parent, name)| parent.open_dir_nofollow(name))
                }
                .map_err(|error| error.to_string())?;
                let mut entries = Vec::new();
                let mut truncated = false;
                let permissions = self.search_permissions("list_files")?;
                let mut restricted = false;
                for (scanned, entry) in directory
                    .entries()
                    .map_err(|error| error.to_string())?
                    .enumerate()
                {
                    if scanned >= 500 {
                        truncated = true;
                        break;
                    }
                    let entry = entry.map_err(|error| error.to_string())?;
                    let name = entry.file_name().to_string_lossy().into_owned();
                    let path = if request.path == "." {
                        name.clone()
                    } else {
                        format!("{}/{}", request.path, name)
                    };
                    if permissions
                        .as_ref()
                        .is_some_and(|permissions| !permissions.allows(&path))
                    {
                        restricted = true;
                        continue;
                    }
                    let kind = entry.file_type().map_err(|error| error.to_string())?;
                    entries.push(json!({"name":name,"kind":if kind.is_symlink() { "link" } else if kind.is_dir() { "directory" } else { "file" }}));
                }
                entries.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
                Ok(
                    json!({"entries":entries,"truncated":truncated || restricted,"incomplete":truncated || restricted,
                    "warnings":if restricted { vec!["Some entries were excluded by permission rules; results are incomplete."] } else { vec![] }}),
                )
            }
            "read_file" => {
                let request: ReadRequest =
                    serde_json::from_value(arguments).map_err(|error| error.to_string())?;
                valid_path(&request.path, false)?;
                if request.start_line == 0 || request.line_count == 0 || request.line_count > 2000 {
                    return Err(
                        "Use a positive start_line and line_count between 1 and 2000.".into(),
                    );
                }
                let file = open_file_no_links(
                    &self.directory,
                    &request.path,
                    OpenOptions::new().read(true),
                )
                .map_err(|error| error.to_string())?;
                let metadata = file.metadata().map_err(|error| error.to_string())?;
                if !metadata.is_file() || metadata.len() > 1_048_576 {
                    return Err("Read supports regular UTF-8 files up to 1 MiB.".into());
                }
                let mut bytes = Vec::new();
                file.take(1_048_577)
                    .read_to_end(&mut bytes)
                    .map_err(|error| error.to_string())?;
                if bytes.len() > 1_048_576 {
                    return Err("File grew beyond the read limit.".into());
                }
                let sha256 = format!("{:x}", Sha256::digest(&bytes));
                let text = String::from_utf8(bytes).map_err(|_| "File is not UTF-8 text.")?;
                let content = text
                    .lines()
                    .enumerate()
                    .skip(request.start_line - 1)
                    .take(request.line_count)
                    .map(|(index, line)| format!("{}: {line}", index + 1))
                    .collect::<Vec<_>>()
                    .join("\n");
                if content.len() > 131_072 {
                    return Err("Selected lines exceed 128 KiB. Read a smaller range.".into());
                }
                Ok(
                    json!({"path":request.path,"sha256":sha256,"totalLines":text.lines().count(),"content":content}),
                )
            }
            "read_files" => {
                let request: ReadFilesRequest =
                    serde_json::from_value(arguments).map_err(|error| error.to_string())?;
                if request.files.is_empty() || request.files.len() > 16 {
                    return Err("Provide between 1 and 16 files to read.".into());
                }
                let permissions = self.search_permissions("read_files")?;
                let mut results = Vec::with_capacity(request.files.len());
                let mut total_bytes = 0usize;
                let mut truncated = false;
                for item in request.files {
                    if let Err(error) = valid_path(&item.path, false) {
                        results.push(json!({"path": item.path, "error": error}));
                        continue;
                    }
                    if permissions
                        .as_ref()
                        .is_some_and(|policy| !policy.allows(&item.path))
                    {
                        results.push(json!({"path": item.path, "error": "Access to this path is restricted by permission rules."}));
                        continue;
                    }
                    if item.start_line == 0 || item.line_count == 0 || item.line_count > 2000 {
                        results.push(json!({"path": item.path, "error": "Use a positive start_line and line_count between 1 and 2000."}));
                        continue;
                    }
                    let file = match open_file_no_links(
                        &self.directory,
                        &item.path,
                        OpenOptions::new().read(true),
                    ) {
                        Ok(file) => file,
                        Err(error) => {
                            results.push(json!({"path": item.path, "error": error.to_string()}));
                            continue;
                        }
                    };
                    let metadata = match file.metadata() {
                        Ok(meta) => meta,
                        Err(error) => {
                            results.push(json!({"path": item.path, "error": error.to_string()}));
                            continue;
                        }
                    };
                    if !metadata.is_file() || metadata.len() > 1_048_576 {
                        results.push(json!({"path": item.path, "error": "Read supports regular UTF-8 files up to 1 MiB."}));
                        continue;
                    }
                    let mut bytes = Vec::new();
                    if let Err(error) = file.take(1_048_577).read_to_end(&mut bytes) {
                        results.push(json!({"path": item.path, "error": error.to_string()}));
                        continue;
                    }
                    if bytes.len() > 1_048_576 {
                        results.push(
                            json!({"path": item.path, "error": "File grew beyond the read limit."}),
                        );
                        continue;
                    }
                    let sha256 = format!("{:x}", Sha256::digest(&bytes));
                    let text = match String::from_utf8(bytes) {
                        Ok(text) => text,
                        Err(_) => {
                            results.push(
                                json!({"path": item.path, "error": "File is not UTF-8 text."}),
                            );
                            continue;
                        }
                    };
                    let total_lines = text.lines().count();
                    let selected: Vec<String> = text
                        .lines()
                        .enumerate()
                        .skip(item.start_line - 1)
                        .take(item.line_count)
                        .map(|(index, line)| format!("{}: {line}", index + 1))
                        .collect();
                    let end_line = if selected.is_empty() {
                        item.start_line.saturating_sub(1)
                    } else {
                        item.start_line + selected.len() - 1
                    };
                    let content = selected.join("\n");
                    if total_bytes.saturating_add(content.len()) > 131_072 {
                        truncated = true;
                        results.push(json!({
                            "path": item.path,
                            "sha256": sha256,
                            "totalLines": total_lines,
                            "error": "Batch read output exceeded 128 KiB; read this file with a smaller line_count or separate call."
                        }));
                        continue;
                    }
                    total_bytes += content.len();
                    results.push(json!({
                        "path": item.path,
                        "sha256": sha256,
                        "totalLines": total_lines,
                        "startLine": item.start_line,
                        "endLine": end_line,
                        "content": content,
                    }));
                }
                Ok(json!({"files": results, "truncated": truncated}))
            }
            "outline" => {
                let request: OutlineRequest =
                    serde_json::from_value(arguments).map_err(|error| error.to_string())?;
                if request.paths.is_empty() || request.paths.len() > 16 {
                    return Err("Provide between 1 and 16 file paths to outline.".into());
                }
                if request.max_symbols_per_file == 0 || request.max_symbols_per_file > 500 {
                    return Err("max_symbols_per_file must be between 1 and 500.".into());
                }
                let permissions = self.search_permissions("outline")?;
                let mut files = Vec::with_capacity(request.paths.len());
                let mut total_bytes = 0usize;
                for path in request.paths {
                    if let Err(error) = valid_path(&path, false) {
                        files.push(json!({"path": path, "error": error}));
                        continue;
                    }
                    if permissions
                        .as_ref()
                        .is_some_and(|policy| !policy.allows(&path))
                    {
                        files.push(json!({"path": path, "error": "Access to this path is restricted by permission rules."}));
                        continue;
                    }
                    let file = match open_file_no_links(
                        &self.directory,
                        &path,
                        OpenOptions::new().read(true),
                    ) {
                        Ok(file) => file,
                        Err(error) => {
                            files.push(json!({"path": path, "error": error.to_string()}));
                            continue;
                        }
                    };
                    let metadata = match file.metadata() {
                        Ok(meta) => meta,
                        Err(error) => {
                            files.push(json!({"path": path, "error": error.to_string()}));
                            continue;
                        }
                    };
                    if !metadata.is_file() || metadata.len() > 1_048_576 {
                        files.push(json!({"path": path, "error": "Outline supports regular UTF-8 files up to 1 MiB."}));
                        continue;
                    }
                    let mut bytes = Vec::new();
                    if let Err(error) = file.take(1_048_577).read_to_end(&mut bytes) {
                        files.push(json!({"path": path, "error": error.to_string()}));
                        continue;
                    }
                    if bytes.len() > 1_048_576 {
                        files.push(
                            json!({"path": path, "error": "File grew beyond the outline limit."}),
                        );
                        continue;
                    }
                    let sha256 = format!("{:x}", Sha256::digest(&bytes));
                    let text = match String::from_utf8(bytes) {
                        Ok(text) => text,
                        Err(_) => {
                            files.push(json!({"path": path, "error": "File is not UTF-8 text."}));
                            continue;
                        }
                    };
                    let total_lines = text.lines().count();
                    let (symbols, sym_truncated) =
                        extract_outline_symbols(&path, &text, request.max_symbols_per_file);
                    let entry_bytes: usize = symbols.iter().map(String::len).sum();
                    if total_bytes.saturating_add(entry_bytes) > 65_536 {
                        files.push(json!({
                            "path": path,
                            "sha256": sha256,
                            "totalLines": total_lines,
                            "error": "Batch outline exceeded 64 KiB; outline fewer files at once."
                        }));
                        continue;
                    }
                    total_bytes += entry_bytes;
                    files.push(json!({
                        "path": path,
                        "sha256": sha256,
                        "totalLines": total_lines,
                        "symbols": symbols,
                        "truncated": sym_truncated,
                    }));
                }
                Ok(json!({"files": files}))
            }
            "create_file" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct WriteRequest {
                    path: String,
                    content: String,
                }
                let request: WriteRequest =
                    serde_json::from_value(arguments).map_err(|error| error.to_string())?;
                valid_path(&request.path, false)?;
                if request.content.len() > 1_048_576 {
                    return Err("New file content exceeds 1 MiB.".into());
                }
                let (parent, name, created_dirs) =
                    ensure_parent_dirs_no_links(&self.directory, &request.path)
                        .map_err(|error| format!("Could not prepare parent directory: {error}"))?;
                let mut options = OpenOptions::new();
                options
                    .write(true)
                    .create_new(true)
                    .follow(FollowSymlinks::No);
                #[cfg(unix)]
                {
                    use cap_std::fs::OpenOptionsExt;
                    options.custom_flags(rustix::fs::OFlags::NONBLOCK.bits() as i32);
                }
                let mut file = match parent.open_with(&name, &options) {
                    Ok(file) => file,
                    Err(error) => {
                        remove_created_dirs_no_links(&self.directory, &created_dirs);
                        return Err(format!(
                            "Could not create file (existing files are preserved): {error}"
                        ));
                    }
                };
                if !file.metadata().map_err(|e| e.to_string())?.is_file() {
                    drop(file);
                    remove_created_dirs_no_links(&self.directory, &created_dirs);
                    return Err("Only regular workspace files are supported.".into());
                }
                file.write_all(request.content.as_bytes())
                    .and_then(|_| file.sync_all())
                    .map_err(|error| {
                        format!("File write failed; a partial file may remain: {error}")
                    })?;
                // The formatter rewrites the file in place, so the handle is
                // released first.
                drop(file);
                let path = request.path.clone();
                let pre_format_sha256 = format!("{:x}", Sha256::digest(request.content.as_bytes()));
                let mut result = json!({"path":path,"bytesWritten":request.content.len(),"sha256":pre_format_sha256.clone()});
                self.apply_auto_format(&mut result, &path, &pre_format_sha256, cancel);
                Ok(result)
            }
            "create_directory" => {
                let request: PathRequest =
                    serde_json::from_value(arguments).map_err(|error| error.to_string())?;
                valid_path(&request.path, false)?;
                let (parent, name, created_dirs) =
                    ensure_parent_dirs_no_links(&self.directory, &request.path)
                        .map_err(|error| error.to_string())?;
                if let Err(error) = parent.create_dir(&name) {
                    remove_created_dirs_no_links(&self.directory, &created_dirs);
                    return Err(error.to_string());
                }
                Ok(json!({"path":request.path,"created":true}))
            }
            "edit_file" => {
                let request: EditRequest =
                    serde_json::from_value(arguments).map_err(|error| error.to_string())?;
                valid_path(&request.path, false)?;
                if request.old_text.len() > 65_536 {
                    return Err("The text to replace must contain at most 65536 bytes.".into());
                }
                if request.new_text.len() > 65_536 {
                    return Err("Replacement text exceeds 64 KiB.".into());
                }
                let expected_hash = request.expected_sha256.as_deref().ok_or_else(|| {
                    format!(
                        "Read '{}' first (or supply expected_sha256 from a fresh read) before editing.",
                        request.path
                    )
                })?;
                let expected = parse_hash(expected_hash)?;
                let file = open_file_no_links(
                    &self.directory,
                    &request.path,
                    OpenOptions::new().read(true).write(true),
                )
                .map_err(|error| error.to_string())?;
                let metadata = file.metadata().map_err(|error| error.to_string())?;
                if !metadata.is_file() || metadata.len() > 1_048_576 {
                    return Err("Edit supports regular UTF-8 files up to 1 MiB.".into());
                }
                let mut bytes = Vec::new();
                (&file)
                    .take(1_048_577)
                    .read_to_end(&mut bytes)
                    .map_err(|error| error.to_string())?;
                if bytes.len() > 1_048_576 {
                    return Err("File grew beyond the edit limit.".into());
                }
                if Sha256::digest(&bytes).as_slice() != expected {
                    return Err(
                        "This file changed after it was read. Read it again and retry the edit."
                            .into(),
                    );
                }
                let text = String::from_utf8(bytes).map_err(|_| "File is not UTF-8 text.")?;
                // The shared matcher tolerates smart quotes, dash variants,
                // exotic spaces, trailing whitespace and CRLF, and keeps the
                // line endings of the region it replaces.
                let (updated, replacements, kind) = crate::edit_match::replace(
                    &text,
                    &request.old_text,
                    &request.new_text,
                    request.replace_all,
                )?;
                {
                    use std::io::{Seek, SeekFrom};
                    let mut writer = file;
                    writer
                        .seek(SeekFrom::Start(0))
                        .map_err(|error| error.to_string())?;
                    writer.set_len(0).map_err(|error| error.to_string())?;
                    writer
                        .write_all(updated.as_bytes())
                        .and_then(|_| writer.sync_all())
                        .map_err(|error| {
                            format!("File write failed; the file may be incomplete: {error}")
                        })?;
                }
                let pre_format_sha256 = format!("{:x}", Sha256::digest(updated.as_bytes()));
                let path = request.path.clone();
                let mut result = json!({"path":path,"replacements":replacements,"bytesWritten":updated.len(),"sha256":pre_format_sha256.clone(),"diff":unified_diff(&path,&text,&updated),"match":kind.as_str()});
                self.apply_auto_format(&mut result, &path, &pre_format_sha256, cancel);
                Ok(result)
            }
            "search_files" => {
                let request: SearchRequest =
                    serde_json::from_value(arguments).map_err(|error| error.to_string())?;
                let needle = request.query.trim();
                if needle.is_empty() {
                    return Ok(json!({"results":[],"truncated":false,"truncation":null}));
                }
                if needle.chars().count() > 200 || needle.chars().any(char::is_control) {
                    return Err(
                        "Use a search query of 1–200 characters without control characters.".into(),
                    );
                }
                let needle = needle.to_lowercase();
                let mut results = Vec::new();
                let mut scanned = 0usize;
                let permissions = self.search_permissions(name)?;
                let mut restricted = false;
                let limits = SearchLimits {
                    scan: SEARCH_MAX_SCANNED,
                    results: SEARCH_MAX_RESULTS,
                    depth: SEARCH_MAX_DEPTH,
                };
                let truncation = search_in(
                    &self.directory,
                    "",
                    &needle,
                    0,
                    &mut scanned,
                    &mut results,
                    request.include_generated,
                    &limits,
                    permissions.as_ref(),
                    &mut restricted,
                )?;
                results.sort();
                let results = results
                    .into_iter()
                    .map(|path| json!({"path":path,"kind":"file"}))
                    .collect::<Vec<_>>();
                Ok(
                    json!({"results":results,"truncated":truncation != Truncation::None || restricted,"truncation":truncation.as_str(),"incomplete":restricted || truncation != Truncation::None,"warnings":if restricted {vec!["Some files were excluded by permission rules; results are incomplete."]} else {vec![]}}),
                )
            }
            "notebook_read" | "notebook_edit" => self.notebook_call(name, arguments),
            "document_inspect" | "document_read" | "view_image" => {
                documents::call(&self.directory, name, arguments)
            }
            "media_inspect" => crate::media::inspect(&self.root, arguments),
            _ => Err("Unknown workspace tool.".into()),
        };
        result.map(|mut value| {
            let mut paths = instruction_paths;
            if let Some(changes) = value["changes"].as_array() {
                for change in changes {
                    for key in ["path", "destination"] {
                        if let Some(path) = change[key].as_str() {
                            paths.push(path.to_owned());
                        }
                    }
                }
            }
            let mut files = std::collections::BTreeMap::new();
            for path in paths {
                // Use the validated workspace root; discover refuses external
                // paths and linked instruction files, and excludes root rules.
                for file in crate::instructions::discover(&self.root, &self.root.join(path)).files {
                    files.entry(file.path.clone()).or_insert(file);
                }
            }
            if !files.is_empty() {
                let chain = crate::instructions::InstructionChain {
                    files: files.into_values().collect(),
                };
                value["instructions"] = json!(chain.render());
            }
            value
        })
    }
    /// Run the project formatter for one written file.
    ///
    /// Formatting never fails the write: the bytes are already on disk. A
    /// formatter that fails is reported in the tool result, not raised, so a
    /// broken toolchain cannot lose a successful write.
    fn auto_format(
        &self,
        relative: &str,
        cancel: Option<&tokio::sync::watch::Receiver<()>>,
    ) -> Option<crate::formatter::FormatOutcome> {
        match crate::formatter::format_file_detailed(
            &self.root,
            relative,
            crate::formatter::AUTO_TIMEOUT_SECONDS,
            cancel,
        ) {
            Ok(None) => None,
            Ok(Some(detailed)) => Some(detailed.outcome),
            Err(failure) => {
                let (formatter, detail) = match &failure {
                    crate::formatter::FormatFailure::FormatterFailed { formatter, detail } => {
                        (Some(formatter.clone()), detail.clone())
                    }
                    _ => (None, failure.message()),
                };
                Some(crate::formatter::FormatOutcome {
                    path: relative.to_string(),
                    formatter,
                    changed: false,
                    detail: format!("Formatting could not run: {detail}"),
                })
            }
        }
    }
    /// The current SHA-256 of a workspace file, read through the same
    /// no-follow path the read tool uses.
    fn current_sha256(&self, relative: &str) -> Option<String> {
        let mut options = OpenOptions::new();
        options.read(true);
        let file = open_file_no_links(&self.directory, relative, &mut options).ok()?;
        let mut bytes = Vec::new();
        file.take(1_048_577).read_to_end(&mut bytes).ok()?;
        if bytes.len() > 1_048_576 {
            return None;
        }
        Some(format!("{:x}", Sha256::digest(&bytes)))
    }
    /// Attach the formatting outcome to a write result and refresh its hash.
    ///
    /// The reported `sha256` is the hash of the file AFTER formatting. A
    /// formatter rewrites the file in place, so the optimistic-concurrency pin
    /// a model takes from this result has to match the bytes on disk; a
    /// pre-format hash would make the next edit fail its pin check even
    /// though nothing else touched the file. The pre-format hash is kept as
    /// `preFormatSha256` so the write itself stays auditable, and
    /// `reformatted` says whether the formatter changed anything.
    fn apply_auto_format(
        &self,
        result: &mut Value,
        path: &str,
        pre_format_sha256: &str,
        cancel: Option<&tokio::sync::watch::Receiver<()>>,
    ) {
        let outcome = self.auto_format(path, cancel);
        let changed = outcome
            .as_ref()
            .map(|outcome| outcome.changed)
            .unwrap_or(false);
        let post_format_sha256 = self
            .current_sha256(path)
            .unwrap_or_else(|| pre_format_sha256.to_string());
        let Some(object) = result.as_object_mut() else {
            return;
        };
        object.insert("sha256".to_string(), json!(post_format_sha256.clone()));
        if changed {
            object.insert("preFormatSha256".to_string(), json!(pre_format_sha256));
        }
        object.insert("reformatted".to_string(), json!(changed));
        object.insert(
            "formatted".to_string(),
            match &outcome {
                Some(outcome) => json!({
                    "path": outcome.path,
                    "formatter": outcome.formatter.clone(),
                    "changed": outcome.changed,
                    "detail": outcome.detail,
                }),
                None => Value::Null,
            },
        );
        // Keep the per-change hash in step with the bytes on disk.
        if let Some(changes) = object
            .get_mut("changes")
            .and_then(|value| value.as_array_mut())
        {
            if let Some(change) = changes
                .first_mut()
                .and_then(|change| change.as_object_mut())
            {
                if change.get("path").and_then(|value| value.as_str()) == Some(path) {
                    change.insert("sha256".to_string(), json!(post_format_sha256));
                    if changed {
                        change.insert("preFormatSha256".to_string(), json!(pre_format_sha256));
                    }
                }
            }
        }
    }
    /// Format the single file a journalled write changed.
    fn format_changed_file(
        &self,
        result: &mut Value,
        cancel: Option<&tokio::sync::watch::Receiver<()>>,
    ) {
        let Some(change) = result
            .get("changes")
            .and_then(|changes| changes.as_array())
            .and_then(|changes| changes.first())
        else {
            return;
        };
        let Some(path) = change.get("path").and_then(|path| path.as_str()) else {
            return;
        };
        if change.get("kind").and_then(|kind| kind.as_str()) == Some("delete") {
            return;
        }
        let Some(pre_format_sha256) = change.get("sha256").and_then(|sha| sha.as_str()) else {
            return;
        };
        let (path, pre_format_sha256) = (path.to_string(), pre_format_sha256.to_string());
        self.apply_auto_format(result, &path, &pre_format_sha256, cancel);
    }
    pub fn tools(self: Arc<Self>) -> Vec<crate::connectors::AgentTool> {
        let mut definitions=vec![
            ("list_files","List up to 500 entries in a workspace directory. Use path . for the root.",json!({"path":{"type":"string"}}),vec!["path"]),
            ("read_file","Read UTF-8 workspace text with line numbers and SHA-256. Use a workspace-relative path and select up to 2000 lines (128 KiB slice, 1 MiB file max). Use force_full to repeat unchanged lines.",json!({"path":{"type":"string"},"force_full":{"type":"boolean"},"start_line":{"type":"integer","minimum":1},"line_count":{"type":"integer","minimum":1,"maximum":2000}}),vec!["path"]),
            ("read_files","Batch-read 1–16 UTF-8 workspace files or line ranges in one round (128 KiB aggregate output cap). Returns path, sha256, totalLines and line-numbered content per file.",json!({"files":{"type":"array","minItems":1,"maxItems":16,"items":{"type":"object","properties":{"path":{"type":"string","minLength":1,"maxLength":4096},"start_line":{"type":"integer","minimum":1},"line_count":{"type":"integer","minimum":1,"maximum":2000}},"required":["path"],"additionalProperties":false}}}),vec!["files"]),
            ("outline","Return compact line-numbered structural symbols (functions, types, classes, components, shaders, CSS rules, headings) plus SHA-256 and totalLines for 1–16 files so you can jump directly to relevant ranges without reading whole files.",json!({"paths":{"type":"array","minItems":1,"maxItems":16,"items":{"type":"string","minLength":1,"maxLength":4096}},"max_symbols_per_file":{"type":"integer","minimum":1,"maximum":500}}),vec!["paths"]),
            ("create_file","Create a new UTF-8 file inside the workspace (up to 1 MiB). Missing parent directories inside the workspace are created automatically. Existing files are never overwritten.",json!({"path":{"type":"string"},"content":{"type":"string"}}),vec!["path","content"]),
            ("create_directory","Create a directory inside the workspace. Missing parent directories inside the workspace are created automatically.",json!({"path":{"type":"string"}}),vec!["path"]),
            ("edit_file","Replace one unique text match in an existing UTF-8 file. Fails when the file changed or the match is missing, and fails on an ambiguous match unless replace_all is set. Smart quotes, dash variants, exotic spaces, trailing whitespace, base indentation shifts and CRLF are tolerated when matching, and the line endings of the replaced region are preserved. Returns a unified diff. Maximum file size 1 MiB.",json!({"path":{"type":"string"},"expected_sha256":{"type":"string","pattern":"^[0-9a-fA-F]{64}$","description":"SHA-256 from a fresh read of this file. Optional when this file was already read or written in this session."},"old_text":{"type":"string"},"new_text":{"type":"string"},"replace_all":{"type":"boolean","description":"Replace every occurrence of old_text instead of requiring a unique match. Default false."}}),vec!["path","old_text","new_text"]),
        ];
        definitions.extend(search::definitions());
        definitions.extend(patch::definitions());
        definitions.extend(documents::definitions());
        definitions.extend(crate::media::definitions());
        definitions.extend(notebook::definitions());
        definitions.into_iter().map(|(name,description,properties,required)| crate::connectors::AgentTool::workspace(self.clone(),crate::connectors::ToolView { name:name.into(),description:description.into(),input_schema:json!({"type":"object","properties":properties,"required":required,"additionalProperties":false}) })).collect()
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceView {
    path: String,
}
#[tauri::command(async)]
pub fn get_workspace(state: tauri::State<'_, crate::AppState>) -> Result<WorkspaceView, String> {
    Ok(WorkspaceView {
        path: state.database()?.workspace_path()?,
    })
}
#[tauri::command]
pub async fn set_workspace(
    state: tauri::State<'_, crate::AppState>,
    path: String,
) -> Result<(), String> {
    let _operation = state
        .operation
        .try_shared()
        .map_err(|_| "Wait for the current model operation to finish.")?;
    if !path.is_empty() {
        Workspace::open(&path)?;
    }
    let store = state.database()?;
    store.save_workspace_path(&path)?;
    if !path.is_empty() {
        crate::workspace_ui::record_last_project_for_path(&store, &path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_diff_marks_only_the_lines_that_changed() {
        let before = "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n";
        assert_eq!(
            unified_diff("x.ts", before, &before.replace("c\n", "C\n")),
            "--- a/x.ts\n+++ b/x.ts\n@@ -1,6 +1,6 @@\n a\n b\n-c\n+C\n d\n e\n f\n"
        );
        // An import at the top and one line further down are two places.
        assert_eq!(
            unified_diff("x.ts", before, &format!("new\n{}", before.replace("k\n", "K\n"))),
            "--- a/x.ts\n+++ b/x.ts\n@@ -1,3 +1,4 @@\n+new\n a\n b\n c\n@@ -8,5 +9,5 @@\n h\n i\n j\n-k\n+K\n l\n"
        );
        // Places close to each other share their surroundings.
        let near = unified_diff("x.ts", before, &before.replace("c\n", "").replace("g\n", "G\n"));
        assert_eq!(near.matches("@@ -").count(), 1);
        assert_eq!(unified_diff("n", "", "one\ntwo\n"), "--- a/n\n+++ b/n\n@@ -1,0 +1,2 @@\n+one\n+two\n");
        assert_eq!(unified_diff("n", "one\n", ""), "--- a/n\n+++ b/n\n@@ -1,1 +1,0 @@\n-one\n");
        // Two unlike files of this size are a rewrite, and take no time to say so.
        let (old, new): (String, String) = (0..3_000).map(|n| (format!("a{n}\n"), format!("b{n}\n"))).unzip();
        assert!(unified_diff("big", &old, &new).ends_with("…diff truncated…\n"));
    }

    #[test]
    #[cfg(unix)]
    fn path_errors_name_the_path_instead_of_an_os_code() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join("a.txt"), "text").unwrap();
        let workspace = Workspace::open(directory.path().to_str().unwrap()).unwrap();
        for (tool, path, expected) in [
            ("list_files", "a.txt", "needs a folder path"),
            ("read_file", "missing.txt", "missing.txt does not exist"),
        ] {
            let error = workspace.call(tool, json!({"path": path})).unwrap_err();
            assert!(error.contains(expected), "{tool}: {error}");
            assert!(!error.contains("os error"), "{tool}: {error}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn sensitive_files_cannot_be_accessed_through_internal_link_aliases() {
        use std::os::unix::fs::symlink;
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join(".ssh")).unwrap();
        std::fs::write(root.path().join(".ssh/key.txt"), "private fixture").unwrap();
        std::fs::write(root.path().join("secret.pem"), "private fixture").unwrap();
        symlink("secret.pem", root.path().join("innocent.txt")).unwrap();
        symlink(".ssh", root.path().join("innocent-dir")).unwrap();
        let workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        for path in ["innocent.txt", "innocent-dir/key.txt"] {
            assert!(workspace.call("read_file", json!({"path":path})).is_err());
            assert!(workspace.call("edit_file", json!({"path":path,"expected_sha256":"0".repeat(64),"old_text":"private","new_text":"changed"})).is_err());
        }
        assert!(workspace
            .call("list_files", json!({"path":"innocent-dir"}))
            .is_err());
        assert!(workspace
            .call(
                "create_file",
                json!({"path":"innocent-dir/new.txt","content":"x"})
            )
            .is_err());
        assert!(workspace
            .call("create_directory", json!({"path":"innocent-dir/new"}))
            .is_err());
        assert_eq!(
            std::fs::read_to_string(root.path().join("secret.pem")).unwrap(),
            "private fixture"
        );
    }
    #[cfg(windows)]
    #[test]
    fn junction_cannot_read_or_create_outside_workspace() {
        use std::os::windows::process::CommandExt;
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.txt"), "outside fixture").unwrap();
        let link = root.path().join("escape");
        let output=std::process::Command::new("powershell.exe").args(["-NoProfile","-NonInteractive","-Command","New-Item -ItemType Junction -Path $env:LMCODE_TEST_LINK -Target $env:LMCODE_TEST_TARGET -ErrorAction Stop | Out-Null"]).env("LMCODE_TEST_LINK",&link).env("LMCODE_TEST_TARGET",outside.path()).creation_flags(0x08000000).output().unwrap();
        assert!(
            output.status.success(),
            "Junction fixture failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        assert!(workspace
            .call("read_file", json!({"path":"escape/secret.txt"}))
            .is_err());
        assert!(workspace
            .call(
                "create_file",
                json!({"path":"escape/new.txt","content":"must not be written"})
            )
            .is_err());
        assert!(!outside.path().join("new.txt").exists());
        assert_eq!(
            std::fs::read_to_string(outside.path().join("secret.txt")).unwrap(),
            "outside fixture"
        );
    }
    #[test]
    fn reads_line_ranges_creates_files_and_preserves_existing_content() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        workspace
            .call(
                "create_file",
                json!({"path":"hello.txt","content":"one\ntwo\nthree"}),
            )
            .unwrap();
        assert!(workspace
            .call(
                "create_file",
                json!({"path":"hello.txt","content":"replacement"})
            )
            .is_err());
        let result = workspace
            .call(
                "read_file",
                json!({"path":"hello.txt","start_line":2,"line_count":1}),
            )
            .unwrap();
        assert_eq!(result["content"], "2: two");
        assert_eq!(result["totalLines"], 3);
        let listed = workspace.call("list_files", json!({"path":"."})).unwrap();
        assert_eq!(listed["entries"][0]["name"], "hello.txt");
    }
    #[test]
    fn edits_require_a_fresh_read_and_one_unique_match() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        workspace
            .call(
                "create_file",
                json!({"path":"note.txt","content":"alpha\nbeta\ngamma\nbeta again"}),
            )
            .unwrap();
        let read = workspace
            .call("read_file", json!({"path":"note.txt"}))
            .unwrap();
        let hash = read["sha256"].as_str().unwrap().to_string();
        assert!(workspace
            .call("edit_file", json!({"path":"note.txt","expected_sha256":hash,"old_text":"beta","new_text":"BETA"}))
            .is_err());
        let edited = workspace
            .call("edit_file", json!({"path":"note.txt","expected_sha256":hash,"old_text":"alpha\nbeta\ngamma","new_text":"alpha\nBETA\ngamma"}))
            .unwrap();
        assert_eq!(edited["replacements"], 1);
        let diff = edited["diff"].as_str().unwrap();
        assert!(diff.contains("--- a/note.txt") && diff.contains("+++ b/note.txt"));
        assert!(diff.contains("-beta") && diff.contains("+BETA"));
        let reread = workspace
            .call("read_file", json!({"path":"note.txt"}))
            .unwrap();
        assert!(reread["content"].as_str().unwrap().contains("BETA"));
        assert_eq!(reread["sha256"], edited["sha256"]);
        // The stale hash no longer matches the changed file.
        assert!(workspace
            .call("edit_file", json!({"path":"note.txt","expected_sha256":hash,"old_text":"gamma","new_text":"GAMMA"}))
            .is_err());
        assert!(workspace
            .call(
                "edit_file",
                json!({"path":"missing.txt","expected_sha256":hash,"old_text":"a","new_text":"b"})
            )
            .is_err());
        assert!(workspace
            .call("edit_file", json!({"path":"note.txt","expected_sha256":reread["sha256"],"old_text":"absent","new_text":"b"}))
            .is_err());
        assert!(workspace
            .call("edit_file", json!({"path":"note.txt","expected_sha256":"zz","old_text":"gamma","new_text":"GAMMA"}))
            .is_err());
        assert_eq!(
            std::fs::read_to_string(temp.path().join("note.txt")).unwrap(),
            "alpha\nBETA\ngamma\nbeta again"
        );
    }
    #[test]
    fn edits_tolerate_typographic_differences_and_can_replace_every_occurrence() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        workspace
            .call(
                "create_file",
                json!({"path":"quote.txt","content":"let s = \u{201C}hi\u{201D};\n"}),
            )
            .unwrap();
        let read = workspace
            .call("read_file", json!({"path":"quote.txt"}))
            .unwrap();
        let hash = read["sha256"].as_str().unwrap().to_string();
        let edited = workspace
            .call(
                "edit_file",
                json!({"path":"quote.txt","expected_sha256":hash,"old_text":"\"hi\"","new_text":"\"bye\""}),
            )
            .unwrap();
        assert_eq!(edited["match"], "normalized");
        assert_eq!(edited["replacements"], 1);
        assert_eq!(
            std::fs::read_to_string(temp.path().join("quote.txt")).unwrap(),
            "let s = \"bye\";\n"
        );
        // An ambiguous match still needs replace_all.
        workspace
            .call("create_file", json!({"path":"many.txt","content":"x x x"}))
            .unwrap();
        let read = workspace
            .call("read_file", json!({"path":"many.txt"}))
            .unwrap();
        let hash = read["sha256"].as_str().unwrap().to_string();
        assert!(workspace
            .call(
                "edit_file",
                json!({"path":"many.txt","expected_sha256":hash,"old_text":"x","new_text":"y"})
            )
            .is_err());
        let edited = workspace
            .call(
                "edit_file",
                json!({"path":"many.txt","expected_sha256":hash,"old_text":"x","new_text":"y","replace_all":true}),
            )
            .unwrap();
        assert_eq!(edited["match"], "exact");
        assert_eq!(edited["replacements"], 3);
        assert_eq!(
            std::fs::read_to_string(temp.path().join("many.txt")).unwrap(),
            "y y y"
        );
    }
    #[test]
    fn edits_preserve_crlf_line_endings() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        std::fs::write(temp.path().join("crlf.txt"), "one\r\ntwo\r\n").unwrap();
        let read = workspace
            .call("read_file", json!({"path":"crlf.txt"}))
            .unwrap();
        let hash = read["sha256"].as_str().unwrap().to_string();
        let edited = workspace
            .call(
                "edit_file",
                json!({"path":"crlf.txt","expected_sha256":hash,"old_text":"one\ntwo","new_text":"one\nthree"}),
            )
            .unwrap();
        assert_eq!(edited["match"], "normalized");
        assert_eq!(edited["replacements"], 1);
        assert_eq!(
            std::fs::read_to_string(temp.path().join("crlf.txt")).unwrap(),
            "one\r\nthree\r\n"
        );
    }
    #[test]
    fn rejects_escape_devices_binary_oversized_and_invalid_arguments() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        for path in [
            "../secret",
            "/absolute",
            "C:/secret",
            "a\\b",
            "file:stream",
            "CON",
            "nul.txt",
            "a/../secret",
        ] {
            assert!(workspace.call("read_file", json!({"path":path})).is_err());
        }
        std::fs::write(temp.path().join("binary"), [255, 254]).unwrap();
        assert!(workspace
            .call("read_file", json!({"path":"binary"}))
            .is_err());
        std::fs::write(temp.path().join("large"), vec![0; 1_048_577]).unwrap();
        assert!(workspace
            .call("read_file", json!({"path":"large"}))
            .is_err());
        assert!(workspace
            .call("read_file", json!({"path":"binary","line_count":0}))
            .is_err());
        assert!(workspace
            .call("list_files", json!({"path":".","extra":true}))
            .is_err());
    }
    #[test]
    fn search_finds_nested_files_by_name_or_path_and_validates_the_query() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(temp.path().join("deep/nested/dir")).unwrap();
        std::fs::write(temp.path().join("deep/nested/dir/code.rs"), "x").unwrap();
        std::fs::write(temp.path().join("top.txt"), "x").unwrap();
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        // Case-insensitive name match inside a directory that was never listed.
        let found = workspace
            .call("search_files", json!({"query":"CODE"}))
            .unwrap();
        assert_eq!(
            found["results"].as_array().unwrap(),
            &vec![json!({"path":"deep/nested/dir/code.rs","kind":"file"})]
        );
        assert_eq!(found["truncated"], false);
        // A path fragment surfaces the file even when its name does not match.
        let by_path = workspace
            .call("search_files", json!({"query":"nested/dir"}))
            .unwrap();
        assert_eq!(by_path["results"][0]["path"], "deep/nested/dir/code.rs");
        // Directories are never results themselves; their files surface via
        // the path match.
        let dir_only = workspace
            .call("search_files", json!({"query":"deep"}))
            .unwrap();
        assert_eq!(
            dir_only["results"].as_array().unwrap(),
            &vec![json!({"path":"deep/nested/dir/code.rs","kind":"file"})]
        );
        // Blank queries return an empty result rather than an error.
        let empty = workspace
            .call("search_files", json!({"query":"   "}))
            .unwrap();
        assert_eq!(empty["results"].as_array().unwrap().len(), 0);
        assert_eq!(empty["truncated"], false);
        // Oversized, control-character, and malformed queries are rejected.
        assert!(workspace
            .call("search_files", json!({"query":"x".repeat(201)}))
            .is_err());
        assert!(workspace
            .call("search_files", json!({"query":"a\u{0007}b"}))
            .is_err());
        assert!(workspace.call("search_files", json!({"wrong":1})).is_err());
    }
    #[test]
    fn search_marks_results_beyond_the_cap_as_truncated() {
        let temp = tempfile::tempdir().unwrap();
        for index in 0..SEARCH_MAX_RESULTS + 1 {
            std::fs::write(temp.path().join(format!("match{index:04}.txt")), "x").unwrap();
        }
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        let found = workspace
            .call("search_files", json!({"query":"match"}))
            .unwrap();
        assert_eq!(
            found["results"].as_array().unwrap().len(),
            SEARCH_MAX_RESULTS
        );
        assert_eq!(found["truncated"], true);
        assert_eq!(found["truncation"], "result");
        let paths: Vec<&str> = found["results"]
            .as_array()
            .unwrap()
            .iter()
            .map(|hit| hit["path"].as_str().unwrap())
            .collect();
        let mut sorted = paths.clone();
        sorted.sort();
        assert_eq!(paths, sorted);
    }
    #[cfg(windows)]
    #[test]
    fn search_never_descends_into_link_directories() {
        use std::os::windows::process::CommandExt;
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("hidden.txt"), "outside fixture").unwrap();
        let link = root.path().join("escape");
        let output=std::process::Command::new("powershell.exe").args(["-NoProfile","-NonInteractive","-Command","New-Item -ItemType Junction -Path $env:LMCODE_TEST_LINK -Target $env:LMCODE_TEST_TARGET -ErrorAction Stop | Out-Null"]).env("LMCODE_TEST_LINK",&link).env("LMCODE_TEST_TARGET",outside.path()).creation_flags(0x08000000).output().unwrap();
        assert!(
            output.status.success(),
            "Junction fixture failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        // The junction's target lives outside the workspace; its files must
        // never appear, and the link itself is not a file result.
        for query in ["hidden", "escape", "e"] {
            let found = workspace
                .call("search_files", json!({"query":query}))
                .unwrap();
            assert_eq!(
                found["results"].as_array().unwrap().len(),
                0,
                "query {query} leaked a linked path"
            );
        }
    }

    #[test]
    fn search_skips_generated_directories_unless_asked_and_names_scan_and_depth() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(temp.path().join("node_modules/pkg")).unwrap();
        std::fs::write(temp.path().join("node_modules/pkg/hidden.rs"), "x").unwrap();
        std::fs::create_dir_all(temp.path().join("src")).unwrap();
        std::fs::write(temp.path().join("src/kept.rs"), "x").unwrap();
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        let hidden = workspace
            .call("search_files", json!({"query": "hidden"}))
            .unwrap();
        assert_eq!(hidden["results"].as_array().unwrap().len(), 0);
        assert_eq!(hidden["truncated"], false);
        let kept = workspace
            .call("search_files", json!({"query": "kept"}))
            .unwrap();
        assert_eq!(kept["results"][0]["path"], "src/kept.rs");
        let included = workspace
            .call(
                "search_files",
                json!({"query": "hidden", "include_generated": true}),
            )
            .unwrap();
        assert_eq!(included["results"][0]["path"], "node_modules/pkg/hidden.rs");

        // A file past the depth cap is not reported as an authoritative miss.
        let mut deep = temp.path().to_path_buf();
        for index in 0..=SEARCH_MAX_DEPTH + 1 {
            deep.push(format!("d{index}"));
        }
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::write(deep.join("needle.txt"), "x").unwrap();
        let depth = workspace
            .call("search_files", json!({"query": "needle"}))
            .unwrap();
        assert_eq!(depth["truncated"], true);
        assert_eq!(depth["truncation"], "depth");
        assert!(depth["results"].as_array().unwrap().is_empty());

        let mut scanned = 0usize;
        let mut results = Vec::new();
        let dir =
            cap_std::fs::Dir::open_ambient_dir(temp.path(), cap_std::ambient_authority()).unwrap();
        let scan = search_in(
            &dir,
            "",
            "kept",
            0,
            &mut scanned,
            &mut results,
            false,
            &SearchLimits {
                scan: 1,
                results: 50,
                depth: 8,
            },
            None,
            &mut false,
        )
        .unwrap();
        assert_eq!(scan, Truncation::Scan);
        assert!(results.is_empty() || scan == Truncation::Scan);
    }
    #[test]
    fn writes_report_the_format_outcome_and_the_hash_of_the_file_on_disk() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        let result = workspace
            .call(
                "write_file",
                json!({"path":"main.rs","content":"fn  main( ) {let x=1;}\n"}),
            )
            .unwrap();
        // The write succeeded and the reported hash is the file's current
        // hash: a formatter rewrites the file in place, so the pin the model
        // takes from this result has to match the bytes on disk.
        let on_disk = std::fs::read(temp.path().join("main.rs")).unwrap();
        assert_eq!(result["sha256"], format!("{:x}", Sha256::digest(&on_disk)));
        assert_eq!(result["changes"][0]["sha256"], result["sha256"]);
        // rustfmt may not be installed: the outcome is then absent, and the
        // write still succeeds.
        let formatted = &result["formatted"];
        if crate::formatter::program_available("rustfmt") {
            assert_eq!(formatted["formatter"], "rustfmt");
            assert!(formatted["changed"].is_boolean());
        } else {
            assert!(formatted.is_null(), "{formatted}");
        }
        assert!(result["reformatted"].is_boolean());
    }
    #[test]
    fn a_file_without_a_formatter_reports_no_outcome() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        let result = workspace
            .call(
                "write_file",
                json!({"path":"notes.txt","content":"hello\n"}),
            )
            .unwrap();
        assert!(result["formatted"].is_null());
        assert_eq!(result["reformatted"], false);
        let on_disk = std::fs::read(temp.path().join("notes.txt")).unwrap();
        assert_eq!(result["sha256"], format!("{:x}", Sha256::digest(&on_disk)));
    }
    #[test]
    fn edits_report_the_format_outcome_and_the_hash_of_the_file_on_disk() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        workspace
            .call(
                "create_file",
                json!({"path":"lib.rs","content":"pub fn a() {}\n"}),
            )
            .unwrap();
        let read = workspace
            .call("read_file", json!({"path":"lib.rs"}))
            .unwrap();
        let hash = read["sha256"].as_str().unwrap().to_string();
        let edited = workspace
            .call(
                "edit_file",
                json!({"path":"lib.rs","expected_sha256":hash,"old_text":"a()","new_text":"b()"}),
            )
            .unwrap();
        let on_disk = std::fs::read(temp.path().join("lib.rs")).unwrap();
        assert_eq!(edited["sha256"], format!("{:x}", Sha256::digest(&on_disk)));
        assert!(edited["formatted"].is_null() || edited["formatted"]["formatter"].is_string());
        // The next edit can use the hash the previous edit reported.
        let second = workspace
            .call(
                "edit_file",
                json!({"path":"lib.rs","expected_sha256":edited["sha256"],"old_text":"b()","new_text":"c()"}),
            )
            .unwrap();
        assert_eq!(second["replacements"], 1);
    }

    #[test]
    fn auto_creates_nested_parents_without_following_symlinks_and_supports_1mib_create() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        // create_file creates nested parents automatically and accepts > 64 KiB up to 1 MiB.
        let large = "a".repeat(100_000);
        let created = workspace
            .call(
                "create_file",
                json!({"path":"src/scene/rig/Camera.tsx","content":large}),
            )
            .unwrap();
        assert_eq!(created["bytesWritten"], 100_000);
        assert!(temp.path().join("src/scene/rig/Camera.tsx").is_file());
        // create_directory creates nested parents automatically.
        workspace
            .call(
                "create_directory",
                json!({"path":"assets/models/exported/gltf"}),
            )
            .unwrap();
        assert!(temp.path().join("assets/models/exported/gltf").is_dir());
        // write_file and apply_patch create nested parents automatically.
        let written = workspace
            .call("write_file", json!({"path":"web/components/Hero.tsx","content":"export const Hero = () => null;\n"}))
            .unwrap();
        assert_eq!(written["status"], "committed");
        let patched = workspace
            .call("apply_patch", json!({"changes":[{"kind":"create","path":"shaders/pbr/tonemap.glsl","content":"void main() {}\n"}]}))
            .unwrap();
        assert_eq!(patched["status"], "committed");
        // Failed create (collision) cleans up nothing pre-existing, and symlink parent is refused.
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let outside = tempfile::tempdir().unwrap();
            symlink(outside.path(), temp.path().join("escape")).unwrap();
            assert!(workspace
                .call(
                    "create_file",
                    json!({"path":"escape/nested/pwn.txt","content":"no"})
                )
                .is_err());
            assert!(workspace
                .call(
                    "write_file",
                    json!({"path":"escape/nested/pwn2.txt","content":"no"})
                )
                .is_err());
            assert!(!outside.path().join("nested").exists());
        }
    }

    #[test]
    fn batch_read_files_outline_and_file_read_tracker_work_end_to_end() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = Arc::new(Workspace::open(temp.path().to_str().unwrap()).unwrap());
        workspace
            .call(
                "create_file",
                json!({
                    "path": "src/lib.rs",
                    "content": "pub struct Mesh {\n    pub count: usize,\n}\n\npub fn build_mesh() -> Mesh {\n    Mesh { count: 3 }\n}\n"
                }),
            )
            .unwrap();
        workspace
            .call(
                "create_file",
                json!({
                    "path": "src/App.tsx",
                    "content": "export interface Props { title: string }\nexport function App({ title }: Props) {\n  return <h1>{title}</h1>;\n}\n"
                }),
            )
            .unwrap();
        // Batch read_files returns both files and handles missing files per-entry.
        let batch = workspace
            .call(
                "read_files",
                json!({"files":[
                    {"path":"src/lib.rs"},
                    {"path":"src/App.tsx","start_line":1,"line_count":2},
                    {"path":"src/missing.rs"}
                ]}),
            )
            .unwrap();
        let files = batch["files"].as_array().unwrap();
        assert_eq!(files.len(), 3);
        assert!(files[0]["sha256"].as_str().unwrap().len() == 64);
        assert!(files[0]["content"]
            .as_str()
            .unwrap()
            .contains("pub fn build_mesh"));
        assert_eq!(files[1]["endLine"], 2);
        assert!(files[2]["error"].is_string());

        // Outline returns compact symbols + sha256.
        let outlined = workspace
            .call("outline", json!({"paths":["src/lib.rs","src/App.tsx"]}))
            .unwrap();
        let rust_syms = outlined["files"][0]["symbols"].as_array().unwrap();
        assert!(rust_syms
            .iter()
            .any(|s| s.as_str().unwrap().contains("pub struct Mesh")));
        assert!(rust_syms
            .iter()
            .any(|s| s.as_str().unwrap().contains("pub fn build_mesh")));
        let ts_syms = outlined["files"][1]["symbols"].as_array().unwrap();
        assert!(ts_syms
            .iter()
            .any(|s| s.as_str().unwrap().contains("export function App")));

        // FileReadTracker auto-fills omitted expected_sha256 after read, while unread files still fail.
        let mut tracker = FileReadTracker::new();
        assert!(workspace
            .call(
                "edit_file",
                json!({"path":"src/lib.rs","old_text":"count: 3","new_text":"count: 6"})
            )
            .is_err());
        tracker.observe_result(&crate::tool_envelope::success(batch));
        let mut args =
            json!({"file_path":"src/lib.rs","old_string":"count: 3","new_string":"count: 6"});
        tracker.inject_expected_sha256("workspace_edit_file", &mut args);
        let tools = workspace.clone().tools();
        let edit_tool = tools
            .iter()
            .find(|t| t.alias == "workspace_edit_file")
            .unwrap();
        let prepared = edit_tool.prepare_arguments(args).unwrap();
        assert_eq!(prepared["path"], "src/lib.rs");
        assert_eq!(prepared["old_text"], "count: 3");
        let edited = workspace.call("edit_file", prepared).unwrap();
        assert_eq!(edited["replacements"], 1);
        assert!(std::fs::read_to_string(temp.path().join("src/lib.rs"))
            .unwrap()
            .contains("count: 6"));
    }
}
