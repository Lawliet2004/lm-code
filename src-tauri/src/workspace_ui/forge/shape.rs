//! The one shape in which issues and pull requests of any service reach the interface.
use super::*;

pub(crate) fn text<'a>(value: &'a Value, pointer: &str) -> &'a str {
    value.pointer(pointer).and_then(Value::as_str).unwrap_or("")
}

pub(crate) fn list(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

/// `null` when there is no name, as GitHub answers for a deleted account.
pub(crate) fn person(login: &str, avatar: &str) -> Value {
    if login.is_empty() {
        return Value::Null;
    }
    // A relative or data address is not something the interface should load.
    let avatar = avatar.starts_with("https://").then_some(avatar);
    json!({ "login": login, "avatarUrl": avatar })
}

pub(crate) fn label(name: &str, color: &str, description: &str) -> Value {
    let color = color.trim_start_matches('#');
    let color = if color.len() == 6 && color.bytes().all(|b| b.is_ascii_hexdigit()) { color } else { "8b949e" };
    json!({ "name": name, "color": color, "description": description })
}

pub(crate) fn event(kind: &str, actor: Value, at: Value) -> Value {
    json!({ "kind": kind, "actor": actor, "createdAt": at })
}

pub(crate) fn since_epoch(millis: &Value) -> Value {
    millis
        .as_i64()
        .or_else(|| millis.as_str()?.parse().ok())
        .and_then(chrono::DateTime::from_timestamp_millis)
        .map_or(Value::Null, |at| json!(at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)))
}

pub(crate) fn subject(message: &str) -> &str {
    message.lines().next().unwrap_or("")
}

/// A check in the form the pull request view reads. `result` is one of the words
/// `SUCCESS`, `FAILURE`, `PENDING`, `SKIPPED` or `NEUTRAL`.
pub(crate) fn check(name: &str, result: &str, url: &str) -> Value {
    let running = result == "PENDING";
    json!({
        "name": name,
        "status": if running { "IN_PROGRESS" } else { "COMPLETED" },
        "conclusion": if running { Value::Null } else { json!(result) },
        "state": result,
        "detailsUrl": url.starts_with("http").then_some(url),
    })
}

/// Lines added and removed by the hunks of a patch.
pub(crate) fn changed_lines(patch: &str) -> (u64, u64) {
    let mut totals = (0, 0);
    let mut inside = false;
    for line in patch.lines() {
        if line.starts_with("@@") {
            inside = true;
        } else if line.starts_with("diff --git ") {
            inside = false;
        } else if inside && line.starts_with('+') {
            totals.0 += 1;
        } else if inside && line.starts_with('-') {
            totals.1 += 1;
        }
    }
    totals
}

/// Give bare hunks the header Git writes, which the diff view reads names from.
pub(crate) fn file_patch(old: &str, new: &str, status: &str, hunks: &str) -> String {
    let mut out = format!("diff --git a/{old} b/{new}\n");
    match status {
        "added" => out.push_str("new file mode 100644\n"),
        "deleted" => out.push_str("deleted file mode 100644\n"),
        _ if old != new => out.push_str(&format!("rename from {old}\nrename to {new}\n")),
        _ => {}
    }
    if hunks.trim_start().starts_with("@@") {
        let from = if status == "added" { "/dev/null".into() } else { format!("a/{old}") };
        let to = if status == "deleted" { "/dev/null".into() } else { format!("b/{new}") };
        out.push_str(&format!("--- {from}\n+++ {to}\n{}", hunks.trim_start_matches('\n')));
        if !out.ends_with('\n') {
            out.push('\n');
        }
    }
    out
}

/// Join file patches up to the size the view accepts.
pub(crate) fn join_patches(patches: impl Iterator<Item = String>) -> (String, bool) {
    let mut out = String::new();
    for patch in patches {
        if out.len() + patch.len() > DIFF_LIMIT {
            return (out, true);
        }
        out.push_str(&patch);
    }
    (out, false)
}

/// Remove or detect the title prefix that marks a draft on older services.
pub(crate) fn without_draft(title: &str) -> &str {
    let mut rest = title.trim_start();
    loop {
        let cut = ["draft:", "wip:", "[draft]", "[wip]", "(draft)"]
            .iter()
            .find(|word| rest.get(..word.len()).is_some_and(|start| start.eq_ignore_ascii_case(word)));
        match cut {
            Some(word) => rest = rest[word.len()..].trim_start(),
            None => return rest,
        }
    }
}

/// The names of the reactions, in GitHub's words and in the words of Gitea and GitLab.
pub(crate) const REACTIONS: [(&str, &str, &str); 8] = [
    ("THUMBS_UP", "+1", "thumbsup"),
    ("THUMBS_DOWN", "-1", "thumbsdown"),
    ("LAUGH", "laugh", "laughing"),
    ("HOORAY", "hooray", "tada"),
    ("CONFUSED", "confused", "confused"),
    ("HEART", "heart", "heart"),
    ("ROCKET", "rocket", "rocket"),
    ("EYES", "eyes", "eyes"),
];

/// Count `(content, by me)` pairs in the order the interface shows them.
pub(crate) fn reactions(found: impl Iterator<Item = (&'static str, bool)>) -> Vec<Value> {
    let found: Vec<_> = found.collect();
    REACTIONS
        .iter()
        .filter_map(|(content, ..)| {
            let count = found.iter().filter(|(c, _)| c == content).count();
            (count > 0).then(|| {
                json!({ "content": content, "count": count,
                    "viewerHasReacted": found.iter().any(|(c, me)| c == content && *me) })
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hunks_get_a_header_and_are_counted() {
        let patch = file_patch("a.rs", "b.rs", "renamed", "@@ -1,2 +1,2 @@\n-old\n+new\n ---kept\n");
        assert!(patch.starts_with("diff --git a/a.rs b/b.rs\nrename from a.rs\nrename to b.rs\n--- a/a.rs\n+++ b/b.rs\n@@"));
        assert_eq!(changed_lines(&patch), (1, 1));
        assert_eq!(file_patch("x", "x", "added", ""), "diff --git a/x b/x\nnew file mode 100644\n");
        let removed = file_patch("x", "x", "deleted", "@@ -1 +0,0 @@\n-- item");
        assert!(removed.contains("+++ /dev/null\n") && removed.ends_with("-- item\n"));
        assert_eq!(changed_lines(&removed), (0, 1));
    }

    #[test]
    fn draft_marks_are_removed_from_titles() {
        assert_eq!(without_draft("Draft: WIP: Fix it"), "Fix it");
        assert_eq!(without_draft("[WIP] Fix"), "Fix");
        assert_eq!(without_draft("Drafting rules"), "Drafting rules");
        assert_eq!(without_draft("é"), "é");
    }

    #[test]
    fn a_running_check_has_no_conclusion_yet() {
        let running = check("a", "PENDING", "");
        assert!(running["conclusion"].is_null() && running["detailsUrl"].is_null());
        assert_eq!(check("b", "FAILURE", "https://x")["conclusion"], "FAILURE");
    }
}
