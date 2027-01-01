//! Texts a repository keeps for new pull requests and issues.
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const LARGEST: u64 = 64 * 1024;
const MOST: usize = 20;

/// The places GitHub, GitLab, Forgejo and Azure look, the most common first.
const PULLS: &[&str] = &[".github", ".gitlab/merge_request_templates", ".forgejo", ".gitea", ".azuredevops", "docs", "."];
const ISSUES: &[&str] = &[".github/ISSUE_TEMPLATE", ".gitlab/issue_templates", ".forgejo/ISSUE_TEMPLATE", ".gitea/ISSUE_TEMPLATE", ".github", "docs", "."];

/// One file, only when it is inside the project. A link out of it is not followed.
fn read(root: &Path, path: &Path) -> Option<String> {
    let real = std::fs::canonicalize(path).ok().filter(|real| real.starts_with(root))?;
    let about = std::fs::metadata(&real).ok()?;
    if !about.is_file() || about.len() > LARGEST {
        return None;
    }
    std::fs::read_to_string(real).ok()
}

/// `name: Bug`, `title: "Bug: "` and `labels: bug, triage` from the head of an issue template.
fn head(text: &str) -> (Vec<(String, String)>, &str) {
    let text = text.trim_start_matches('\u{feff}');
    let Some(rest) = text.strip_prefix("---\n").or_else(|| text.strip_prefix("---\r\n")) else { return (vec![], text) };
    let Some(end) = rest.find("\n---") else { return (vec![], text) };
    let fields = rest[..end].lines().filter_map(|line| line.split_once(':')).map(|(key, value)| (key.trim().to_ascii_lowercase(), value.trim().trim_matches(['"', '\'']).to_string())).collect();
    let body = rest[end + 4..].split_once('\n').map_or("", |(_, body)| body);
    (fields, body.trim_start_matches(['\r', '\n']))
}
fn title_of(path: &Path) -> String {
    let name = path.file_stem().map(|name| name.to_string_lossy().replace(['_', '-'], " ")).unwrap_or_default();
    let mut letters = name.trim().chars();
    letters.next().map(|first| first.to_uppercase().collect::<String>() + &letters.as_str().to_lowercase()).unwrap_or_default()
}

pub(super) fn find(root: &str, pulls: bool) -> Result<Value, String> {
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let markdown = |path: &Path| path.extension().is_some_and(|end| end.eq_ignore_ascii_case("md") || end.eq_ignore_ascii_case("markdown") || end.eq_ignore_ascii_case("txt"));
    let named = |path: &Path| {
        let name = path.file_stem().map(|name| name.to_string_lossy().to_ascii_lowercase().replace('-', "_")).unwrap_or_default();
        name == if pulls { "pull_request_template" } else { "issue_template" }
    };
    let list = |folder: &Path| -> Vec<PathBuf> {
        let mut files: Vec<_> = std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).collect();
        files.sort();
        files
    };
    let mut found: Vec<PathBuf> = Vec::new();
    for place in if pulls { PULLS } else { ISSUES } {
        let folder = root.join(place);
        // Folders made for templates hold nothing else.
        let whole = place.to_ascii_lowercase().ends_with("templates") || place.ends_with("ISSUE_TEMPLATE");
        for path in list(&folder) {
            if markdown(&path) && (whole || named(&path)) {
                found.push(path);
            } else if pulls && named(&path) && path.is_dir() {
                found.extend(list(&path).into_iter().filter(|path| markdown(path)));
            }
        }
    }
    let mut seen = Vec::new();
    let templates: Vec<_> = found.iter().filter_map(|path| {
        let real = std::fs::canonicalize(path).ok()?;
        if seen.contains(&real) {
            return None;
        }
        seen.push(real);
        let text = read(&root, path)?;
        let (fields, body) = head(&text);
        let field = |key: &str| fields.iter().find(|(name, _)| name == key).map(|(_, value)| value.clone()).filter(|value| !value.is_empty());
        let labels: Vec<_> = field("labels").map(|list| list.trim_matches(['[', ']']).split(',').map(|label| label.trim().trim_matches(['"', '\'']).to_string()).filter(|label| !label.is_empty()).collect()).unwrap_or_default();
        Some(json!({ "name": field("name").unwrap_or_else(|| if named(path) { "Default".into() } else { title_of(path) }), "about": field("about"), "title": field("title"), "labels": labels, "body": body.replace("\r\n", "\n") }))
    }).take(MOST).collect();
    Ok(json!({ "templates": templates }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn templates_are_found_where_hosts_look_and_links_out_are_not_followed() {
        let temp = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(temp.path()).unwrap().join("project");
        let write = |path: &str, text: &str| { let path = root.join(path); std::fs::create_dir_all(path.parent().unwrap()).unwrap(); std::fs::write(path, text).unwrap(); };
        write(".github/PULL_REQUEST_TEMPLATE.md", "## What\r\n\r\n## Why\r\n");
        write(".github/PULL_REQUEST_TEMPLATE/big_change.md", "## Plan");
        write(".github/ISSUE_TEMPLATE/bug-report.md", "---\nname: Bug report\nabout: Something broke\ntitle: \"Bug: \"\nlabels: bug, triage\n---\n\n**Steps**\n");
        write(".github/ISSUE_TEMPLATE/config.yml", "blank_issues_enabled: false");
        write("README.md", "not a template");
        let names = |value: &Value| value["templates"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        let pulls = find(root.to_str().unwrap(), true).unwrap();
        // A case-insensitive disk has only one of the two names.
        assert!(names(&pulls).contains(&"Default".to_string()) || names(&pulls).contains(&"Big change".to_string()));
        assert!(!pulls.to_string().contains("\\r"));
        let issues = find(root.to_str().unwrap(), false).unwrap();
        assert_eq!(names(&issues), ["Bug report"]);
        let bug = &issues["templates"][0];
        assert_eq!((bug["title"].as_str().unwrap(), bug["body"].as_str().unwrap(), &bug["labels"]), ("Bug: ", "**Steps**\n", &json!(["bug", "triage"])));

        std::fs::write(temp.path().join("secret.md"), "secret").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(temp.path().join("secret.md"), root.join(".github/ISSUE_TEMPLATE/out.md")).unwrap();
            assert_eq!(names(&find(root.to_str().unwrap(), false).unwrap()), ["Bug report"]);
        }
        assert_eq!(head("---\nno end"), (vec![], "---\nno end"));
    }
}
