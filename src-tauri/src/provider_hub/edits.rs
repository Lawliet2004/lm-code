//! Recorded file changes for agents that report edits as tool arguments.
//!
//! Codex and Antigravity send finished diffs over their protocols. The JSONL
//! agents describe the same edit in their own shapes, so normalize those into
//! the `changes` rows that every transcript diff already reads.

use crate::provider_hub::process::non_empty_str;
use serde_json::{json, Value};

/// Skip pathological inputs. The row still records the edit without a diff.
const MAX_DIFF_SOURCE: usize = 512 * 1024;

fn change(path: &str, kind: &str, diff: String) -> Value {
    json!([{ "path": path, "kind": kind, "diff": diff }])
}

fn edit_path(value: &Value) -> Option<String> {
    ["file_path", "filePath", "path", "notebook_path"]
        .iter()
        .find_map(|key| non_empty_str(value.get(*key)))
}

/// Claude's structured patch has the real line numbers of the saved file.
pub fn from_claude_result(result: &Value) -> Option<Value> {
    let path = edit_path(result)?;
    let hunks = result["structuredPatch"].as_array()?;
    if hunks.is_empty() {
        let content = result["content"].as_str()?;
        if result["type"] != "create" || content.len() > MAX_DIFF_SOURCE {
            return None;
        }
        return Some(change(
            &path,
            "add",
            crate::workspace::unified_diff(&path, "", content),
        ));
    }
    let mut diff = format!("--- a/{path}\n+++ b/{path}\n");
    for hunk in hunks {
        diff.push_str(&format!(
            "@@ -{},{} +{},{} @@\n",
            hunk["oldStart"].as_u64()?,
            hunk["oldLines"].as_u64()?,
            hunk["newStart"].as_u64()?,
            hunk["newLines"].as_u64()?,
        ));
        for line in hunk["lines"].as_array()? {
            diff.push_str(line.as_str()?);
            diff.push('\n');
        }
        if diff.len() > MAX_DIFF_SOURCE {
            return None;
        }
    }
    Some(change(&path, "update", diff))
}

/// Best effort when an agent only reports the replacement it asked for. Line
/// numbers are relative to the replaced text because the file is not re-read.
pub fn from_arguments(tool: &str, args: &Value) -> Option<Value> {
    let tool = tool.to_ascii_lowercase();
    if !["edit", "write", "replace", "create"]
        .iter()
        .any(|word| tool.contains(word))
    {
        return None;
    }
    let path = edit_path(args)?;
    let pair = |value: &Value| {
        let old = ["old_string", "oldString"]
            .iter()
            .find_map(|key| value[*key].as_str())?
            .to_owned();
        let new = ["new_string", "newString"]
            .iter()
            .find_map(|key| value[*key].as_str())?
            .to_owned();
        Some((old, new))
    };
    let pairs: Vec<_> = match args["edits"].as_array() {
        Some(edits) => edits.iter().filter_map(pair).collect(),
        None => pair(args).into_iter().collect(),
    };
    if !pairs.is_empty() {
        if pairs.iter().map(|(a, b)| a.len() + b.len()).sum::<usize>() > MAX_DIFF_SOURCE {
            return None;
        }
        let diff = pairs
            .iter()
            .map(|(old, new)| crate::workspace::unified_diff(&path, old, new))
            .collect::<Vec<_>>()
            .join("\n");
        return Some(change(&path, "update", diff));
    }
    // A whole-file write may have replaced existing content. Label it as a
    // write, without claiming that every line is new.
    args["content"]
        .as_str()
        .map(|_| json!([{ "path": path, "kind": "write" }]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_patch_keeps_the_saved_line_numbers() {
        let changes = from_claude_result(&json!({
            "filePath": "/repo/a.rs",
            "structuredPatch": [{
                "oldStart": 40, "oldLines": 2, "newStart": 40, "newLines": 2,
                "lines": [" keep", "-old", "+new"]
            }]
        }))
        .unwrap();
        let diff = changes[0]["diff"].as_str().unwrap();
        assert!(diff.contains("@@ -40,2 +40,2 @@\n keep\n-old\n+new\n"));
        assert_eq!(changes[0]["kind"], "update");
    }

    #[test]
    fn argument_diffs_cover_each_agent_spelling_and_ignore_other_tools() {
        for args in [
            json!({"file_path":"a.ts","old_string":"one","new_string":"two"}),
            json!({"filePath":"a.ts","oldString":"one","newString":"two"}),
            json!({"path":"a.ts","edits":[{"old_string":"one","new_string":"two"}]}),
        ] {
            let changes = from_arguments("Edit", &args).unwrap();
            let diff = changes[0]["diff"].as_str().unwrap();
            assert!(diff.contains("-one") && diff.contains("+two"), "{diff}");
        }
        let write = from_arguments("write", &json!({"filePath":"a.ts","content":"x"})).unwrap();
        assert_eq!(write[0]["kind"], "write");
        assert!(write[0]["diff"].is_null());
        assert!(from_arguments("Read", &json!({"file_path":"a.ts"})).is_none());
    }
}
