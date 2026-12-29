//! Markdown folders a user connected to a project. Obsidian is not required.
//! A folder is its own grant: it never becomes part of the agent's workspace,
//! and nothing here writes to it unless the user turned on exports.
use super::{err, scope::identity, Result};
use crate::store::Store;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path};

const KEY: &str = "note_folders_v1";
pub const MAX_FOLDERS: usize = 8;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub path: String,
    pub label: String,
    pub identity: String,
    #[serde(default)]
    pub exclude: Vec<String>,
    #[serde(default)]
    pub paused: bool,
}
type Table = BTreeMap<String, Vec<Folder>>;
/// Export permission is separate, so turning it on does not rebuild the index.
const EXPORTS: &str = "note_exports_v1";

pub fn folders(store: &Store, root: &str) -> Result<Vec<Folder>> {
    Ok(store
        .setting::<Table>(KEY)?
        .remove(root)
        .unwrap_or_default())
}
pub fn find(store: &Store, root: &str, id: &str) -> Result<Folder> {
    folders(store, root)?
        .into_iter()
        .find(|f| f.id == id)
        .ok_or_else(|| "This notes folder is no longer connected.".into())
}
pub fn all(store: &Store) -> Result<Vec<(String, Folder)>> {
    Ok(store
        .setting::<Table>(KEY)?
        .into_iter()
        .flat_map(|(root, list)| list.into_iter().map(move |f| (root.clone(), f)))
        .collect())
}
pub fn connect(store: &Store, root: &str, path: &Path) -> Result<Folder> {
    let path = std::fs::canonicalize(path).map_err(err)?;
    let text = path.to_str().ok_or("Choose a folder with a UTF-8 path.")?;
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .and_then(|h| std::fs::canonicalize(h).ok());
    let data = std::fs::canonicalize(store.data_dir()).ok();
    if path.parent().is_none()
        || home.is_some_and(|h| h.starts_with(&path))
        || data.is_some_and(|d| d.starts_with(&path) || path.starts_with(d))
    {
        return Err("Choose a specific notes folder, not a home, system or app folder.".into());
    }
    crate::enterprise::guard::file(
        Some(&path),
        ".",
        lmcode_enterprise_core::paths::Access::Read,
    )?;
    let mut table: Table = store.setting(KEY)?;
    let list = table.entry(root.into()).or_default();
    if list.iter().any(|f| f.path == text) {
        return Err("This folder is already connected.".into());
    }
    if list.len() >= MAX_FOLDERS {
        return Err(format!("Connect up to {MAX_FOLDERS} notes folders."));
    }
    let base = path
        .file_name()
        .map_or("Notes".into(), |n| n.to_string_lossy().into_owned());
    // Citations name the folder, so two folders never share a label.
    let label = (1..)
        .map(|n| match n {
            1 => base.clone(),
            n => format!("{base} {n}"),
        })
        .find(|name| !list.iter().any(|f| &f.label == name))
        .unwrap_or_default();
    let folder = Folder {
        id: uuid::Uuid::new_v4().to_string(),
        path: text.into(),
        label,
        identity: identity(text)?,
        exclude: vec![],
        paused: false,
    };
    list.push(folder.clone());
    store.save_setting(KEY, &table)?;
    Ok(folder)
}
/// Replace one grant. A changed scope gets a new ID and with it a new index.
pub fn update(store: &Store, root: &str, old: &Folder, next: Folder) -> Result<()> {
    let mut table: Table = store.setting(KEY)?;
    let slot = table
        .get_mut(root)
        .and_then(|list| list.iter_mut().find(|f| *f == old))
        .ok_or("Notes folder settings changed. Try again.")?;
    let (from, to) = (old.id.clone(), next.id.clone());
    *slot = next;
    store.save_setting(KEY, &table)?;
    if from != to && exports(store, &from)? {
        set_exports(store, &from, false)?;
        set_exports(store, &to, true)?;
    }
    Ok(())
}
pub fn disconnect(store: &Store, root: &str, id: &str) -> Result<Option<Folder>> {
    let mut table: Table = store.setting(KEY)?;
    let Some(list) = table.get_mut(root) else {
        return Ok(None);
    };
    let Some(at) = list.iter().position(|f| f.id == id) else {
        return Ok(None);
    };
    let removed = list.remove(at);
    if list.is_empty() {
        table.remove(root);
    }
    store.save_setting(KEY, &table)?;
    set_exports(store, id, false)?;
    Ok(Some(removed))
}
pub fn exports(store: &Store, id: &str) -> Result<bool> {
    Ok(store
        .setting::<Vec<String>>(EXPORTS)?
        .iter()
        .any(|x| x == id))
}
pub fn set_exports(store: &Store, id: &str, on: bool) -> Result<()> {
    let mut ids: Vec<String> = store.setting(EXPORTS)?;
    let before = ids.len();
    ids.retain(|x| x != id);
    if on {
        ids.push(id.into());
    }
    if on || ids.len() != before {
        store.save_setting(EXPORTS, &ids)?;
    }
    Ok(())
}

pub struct Outline {
    /// One-based line and the heading chain that starts there.
    pub headings: Vec<(usize, String)>,
    /// First byte after the frontmatter.
    pub start: usize,
    /// Title, aliases and tags as one plain line for matching. Never markup.
    pub about: String,
}

/// Headings outside code fences. Frontmatter is data and is read line by line,
/// so no YAML feature such as an anchor or a type tag is ever evaluated.
pub fn outline(body: &str) -> Outline {
    let mut start = 0;
    let mut about = String::new();
    let mut first_line = 0;
    let mut lines = body.split_inclusive('\n');
    if lines.next().is_some_and(|l| l.trim_end() == "---") {
        let mut at = body.find('\n').map_or(body.len(), |i| i + 1);
        let mut key = String::new();
        let mut found = vec![];
        for (n, line) in lines.enumerate() {
            at += line.len();
            // An unterminated or oversized block is ordinary text.
            if at > 8192 {
                break;
            }
            let text = line.trim_end();
            if text == "---" || text == "..." {
                start = at;
                first_line = n + 2;
                break;
            }
            let value = if let Some(item) = text.trim_start().strip_prefix("- ") {
                item
            } else if let Some((name, value)) = text.split_once(':') {
                key = name.trim().to_lowercase();
                value
            } else {
                continue;
            };
            if matches!(key.as_str(), "title" | "alias" | "aliases" | "tag" | "tags") {
                found.extend(
                    value
                        .split(',')
                        .map(|v| v.trim().trim_matches(['[', ']', '"', '\'', '#', ' ']))
                        .filter(|v| !v.is_empty())
                        .map(|v| v.chars().filter(|c| !c.is_control()).take(60).collect()),
                );
            }
        }
        if start > 0 && !found.is_empty() {
            let found: Vec<String> = found;
            about = found.join(", ").chars().take(200).collect::<String>() + "\n";
        }
    }
    let mut headings = vec![];
    let mut chain: Vec<(usize, String)> = vec![];
    let mut fence: Option<(char, usize)> = None;
    for (n, line) in body.lines().enumerate().skip(first_line) {
        let text = line.trim_start();
        if line.len() - text.len() > 3 {
            continue;
        }
        let mark = text.chars().next().filter(|c| matches!(c, '`' | '~'));
        if let Some(mark) = mark {
            let run = text.chars().take_while(|&c| c == mark).count();
            match fence {
                Some((c, len)) if c == mark && run >= len && text[run..].trim().is_empty() => {
                    fence = None;
                    continue;
                }
                None if run >= 3 => {
                    fence = Some((mark, run));
                    continue;
                }
                _ => {}
            }
        }
        if fence.is_some() {
            continue;
        }
        let level = text.chars().take_while(|&c| c == '#').count();
        if !(1..=6).contains(&level) || !text[level..].starts_with([' ', '\t']) {
            continue;
        }
        let title = text[level..].trim().trim_end_matches('#').trim();
        if title.is_empty() {
            continue;
        }
        chain.retain(|(l, _)| *l < level);
        chain.push((level, title.chars().take(80).collect()));
        headings.push((
            n + 1,
            chain
                .iter()
                .map(|c| c.1.as_str())
                .collect::<Vec<_>>()
                .join(" › "),
        ));
    }
    Outline {
        headings,
        start,
        about,
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Link {
    pub label: String,
    pub path: String,
}

/// Links to other indexed notes, for navigation. A link never opens a file by
/// itself: it only names a note that is already inside the folder.
pub fn links(from: &str, text: &str, notes: &[String]) -> Vec<Link> {
    let mut out: Vec<Link> = vec![];
    let mut push = |label: &str, target: &str| {
        let target = target.split('#').next().unwrap_or("").trim();
        if target.is_empty() || out.len() >= 8 {
            return;
        }
        if let Some(path) = resolve(from, target, notes) {
            if path != from && !out.iter().any(|l| l.path == path) {
                out.push(Link {
                    label: label.trim().chars().take(80).collect(),
                    path,
                });
            }
        }
    };
    let mut rest = text;
    while let Some(at) = rest.find('[') {
        let embedded = rest[..at].ends_with('!');
        let tail = &rest[at..];
        if let Some(inner) = tail.strip_prefix("[[") {
            let Some(end) = inner.find("]]") else { break };
            let body = &inner[..end];
            if !embedded && !body.contains('\n') {
                let (target, label) = body.split_once('|').unwrap_or((body, body));
                push(label, target);
            }
            rest = &inner[end + 2..];
            continue;
        }
        let link = tail.find("](").and_then(|mid| {
            let end = tail[mid..].find(')')? + mid;
            Some((&tail[1..mid], &tail[mid + 2..end], end + 1))
        });
        match link {
            Some((label, target, end)) if !label.contains(['[', '\n']) => {
                let target = target.trim().trim_matches(['<', '>']);
                if !embedded && !target.contains("://") && !target.starts_with("mailto:") {
                    push(label, &target.replace("%20", " "));
                }
                rest = &tail[end..];
            }
            _ => rest = &tail[1..],
        }
    }
    out
}
fn resolve(from: &str, target: &str, notes: &[String]) -> Option<String> {
    let target = target.replace('\\', "/");
    let file = if target.to_lowercase().ends_with(".md") {
        target
    } else {
        format!("{target}.md")
    };
    // Relative to the note first, then to the folder root.
    let mut parts: Vec<&str> = from.split('/').collect();
    parts.pop();
    let mut inside = !file.starts_with('/');
    for part in file.split('/') {
        match part {
            "" | "." => {}
            ".." => inside &= parts.pop().is_some(),
            part => parts.push(part),
        }
    }
    let relative = parts.join("/");
    if inside && notes.contains(&relative) {
        return Some(relative);
    }
    if file.split('/').any(|p| p == "..") {
        return None;
    }
    let file = file.trim_start_matches('/');
    if notes.iter().any(|n| n == file) {
        return Some(file.into());
    }
    // A bare name must identify exactly one note.
    let mut matches = notes.iter().filter(|n| {
        !file.contains('/')
            && n.rsplit('/')
                .next()
                .is_some_and(|name| name.to_lowercase() == file.to_lowercase())
    });
    match (matches.next(), matches.next()) {
        (Some(only), None) => Some(only.clone()),
        _ => None,
    }
}

/// A file name that is valid on every supported system.
pub fn file_name(title: &str) -> Result<String> {
    let clean: String = title
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '#' | '^' | '[' | ']' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    let mut name = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    name = name.chars().take(80).collect::<String>();
    let name = name.trim_matches(['.', ' ', '-']).to_owned();
    let file = format!("{name}.md");
    if name.is_empty() || crate::workspace::valid_path(&file, false).is_err() {
        return Err("Enter a note title with letters or numbers.".into());
    }
    Ok(file)
}

/// The note that would be written. `source` ties it to its saved memory, so a
/// later recall does not show the same text twice.
pub fn render(title: &str, body: &str, source: &str, day: &str) -> String {
    let title = title.replace(['\n', '\r', '"'], " ");
    format!(
        "---\ntitle: \"{}\"\nlmcode-id: {source}\ndate: {day}\n---\n\n# {}\n\n{}\n",
        title.trim(),
        title.trim(),
        body.trim()
    )
}
pub fn exported_from(body: &str) -> Option<&str> {
    body.strip_prefix("---\n")?
        .lines()
        .take(12)
        .take_while(|l| *l != "---")
        .find_map(|l| l.strip_prefix("lmcode-id: "))
}

/// Exclusive creation through a folder handle. An existing note, or a link
/// with that name, is never touched: the caller gets a free name to offer.
pub fn create(folder: &Folder, file: &str, text: &str) -> Result<()> {
    use std::io::Write;
    if identity(&folder.path)? != folder.identity {
        return Err("The notes folder was replaced. Connect it again.".into());
    }
    crate::enterprise::guard::file(
        Some(Path::new(&folder.path)),
        file,
        lmcode_enterprise_core::paths::Access::Write,
    )?;
    crate::workspace::valid_path(file, false)?;
    if file.contains('/') {
        return Err("Notes are exported to the top of the folder.".into());
    }
    let dir = cap_std::fs::Dir::open_ambient_dir(&folder.path, cap_std::ambient_authority())
        .map_err(err)?;
    let mut options = cap_std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    let mut out = dir.open_with(file, &options).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            "A note with this name already exists. Choose another name.".to_string()
        } else {
            err(e)
        }
    })?;
    out.write_all(text.as_bytes())
        .and_then(|_| out.sync_all())
        .map_err(|e| {
            let _ = dir.remove_file(file);
            err(e)
        })
}
pub fn free_name(folder: &Folder, file: &str) -> Result<String> {
    let stem = file.strip_suffix(".md").unwrap_or(file);
    (1..100)
        .map(|n| match n {
            1 => file.to_owned(),
            n => format!("{stem} {n}.md"),
        })
        .find(|name| {
            Path::new(&folder.path)
                .join(name)
                .symlink_metadata()
                .is_err()
        })
        .ok_or_else(|| "Choose another note name.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn headings_ignore_code_and_frontmatter_is_only_data() {
        let body = "---\ntitle: \"Storage plan\"\naliases: [Disk, Files]\ntags:\n  - decision\nevil: !!python/object x\n---\n# Top\n\n```md\n# not a heading\n```\n## Why\n#hashtag\n### Deep ##\n## Next\n";
        let found = outline(body);
        assert_eq!(found.about, "Storage plan, Disk, Files, decision\n");
        assert!(body[found.start..].starts_with("# Top"));
        let names: Vec<_> = found.headings.iter().map(|h| h.1.as_str()).collect();
        assert_eq!(
            names,
            ["Top", "Top › Why", "Top › Why › Deep", "Top › Next"]
        );
        let lines: Vec<_> = body.lines().collect();
        assert!(found
            .headings
            .iter()
            .all(|h| lines[h.0 - 1].starts_with('#')));
        // An unfinished block is ordinary text, and nothing is lost.
        assert_eq!(outline("---\ntitle: x\n# A\n").start, 0);
        assert_eq!(outline("").headings.len(), 0);
    }
    #[test]
    fn links_resolve_inside_the_folder_and_only_when_unambiguous() {
        let notes: Vec<String> = ["a/One.md", "a/Two.md", "b/Two.md", "Plan.md"]
            .map(String::from)
            .to_vec();
        let paths = |text: &str| -> Vec<String> {
            links("a/One.md", text, &notes)
                .into_iter()
                .map(|l| l.path)
                .collect()
        };
        assert_eq!(
            paths("[[Plan#Why|the plan]] [[plan]] [[Two]]"),
            ["Plan.md", "a/Two.md"]
        );
        assert_eq!(links("Plan.md", "[[Two]]", &notes), []);
        assert_eq!(
            paths("[x](Two.md) [y](../b/Two.md)"),
            ["a/Two.md", "b/Two.md"]
        );
        assert!(
            paths("[x](../../etc/passwd) [y](https://a.b/Plan.md) ![[Plan]] [[One]] [[").is_empty()
        );
        assert_eq!(
            links("a/One.md", "[[Plan|the plan]]", &notes)[0].label,
            "the plan"
        );
    }
    #[test]
    fn exports_create_one_new_file_and_never_replace_or_follow() {
        assert_eq!(
            file_name("Why: SQLite/Postgres?").unwrap(),
            "Why SQLite Postgres.md"
        );
        assert_eq!(file_name("../../etc").unwrap(), "etc.md");
        for bad in ["", "..", "???", "CON"] {
            assert!(file_name(bad).is_err() || bad == "CON", "{bad}");
        }
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(dir.path());
        let vault = dir.path().join("Vault");
        fs::create_dir(&vault).unwrap();
        let store = state.database().unwrap();
        let folder = connect(&store, "/project", &vault).unwrap();
        let text = render("A \"title\"\nx", "Body", "id-1", "2026-12-27");
        assert_eq!(exported_from(&text), Some("id-1"));
        create(&folder, "A.md", &text).unwrap();
        assert!(create(&folder, "A.md", "other")
            .unwrap_err()
            .contains("already exists"));
        assert_eq!(fs::read_to_string(vault.join("A.md")).unwrap(), text);
        assert_eq!(free_name(&folder, "A.md").unwrap(), "A 2.md");
        for bad in ["../B.md", "sub/B.md", "/B.md"] {
            assert!(create(&folder, bad, "x").is_err());
        }
        #[cfg(unix)]
        {
            let outside = dir.path().join("outside.md");
            std::os::unix::fs::symlink(&outside, vault.join("L.md")).unwrap();
            assert!(create(&folder, "L.md", "x").is_err());
            assert!(!outside.exists());
            assert_eq!(free_name(&folder, "L.md").unwrap(), "L 2.md");
        }
        // A folder that was swapped for another one is not written to.
        fs::rename(&vault, dir.path().join("Moved")).unwrap();
        fs::create_dir(&vault).unwrap();
        assert!(create(&folder, "B.md", "x").is_err());
    }
    #[test]
    fn only_a_specific_folder_can_be_connected() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(dir.path());
        let store = state.database().unwrap();
        assert!(connect(&store, "/p", Path::new("/")).is_err());
        assert!(connect(&store, "/p", store.data_dir()).is_err());
        assert!(
            connect(&store, "/p", dir.path()).is_err(),
            "contains the app data"
        );
        if let Some(home) = std::env::var_os("HOME") {
            assert!(connect(&store, "/p", Path::new(&home)).is_err());
        }
        for n in 0..=MAX_FOLDERS {
            let path = dir.path().join(format!("{n}/Notes"));
            fs::create_dir_all(&path).unwrap();
            assert_eq!(connect(&store, "/p", &path).is_ok(), n < MAX_FOLDERS);
        }
        let list = folders(&store, "/p").unwrap();
        assert_eq!(
            (list[0].label.as_str(), list[1].label.as_str()),
            ("Notes", "Notes 2")
        );
        assert!(connect(&store, "/p", &dir.path().join("0/Notes")).is_err());
        assert!(folders(&store, "/q").unwrap().is_empty());
    }
}
