//! Conversations about single lines of a GitHub pull request, and its checks.
use super::{gh_repo_info, run_gh, run_gh_graphql, run_gh_with_options, validate_commit_id, validate_gh_body, GitAction};
use serde::Deserialize;
use serde_json::{json, Value};

const MOST: usize = 100;
/// About the last 250 lines, which is where a job says why it failed.
const LOG: usize = 24_000;

/// A comment that is still on this computer. `side` is `before` or `after` the change.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineComment {
    pub(super) path: String,
    /// The name before the change, when it was another one.
    #[serde(default)]
    pub(super) old_path: Option<String>,
    pub(super) line: u64,
    #[serde(default)]
    pub(super) start_line: Option<u64>,
    /// The same line on the other side, when it did not change.
    #[serde(default)]
    pub(super) other_line: Option<u64>,
    pub(super) side: String,
    pub(super) body: String,
}
impl LineComment {
    pub(super) fn check(&self) -> Result<&'static str, String> {
        if self.path.is_empty() || self.path.len() > 4096 || self.path.contains('\0') || self.line == 0 || self.start_line.is_some_and(|start| start == 0 || start > self.line) {
            return Err("This comment is not on a line of the pull request.".into());
        }
        validate_gh_body(&self.body, true)?;
        match self.side.as_str() {
            "before" => Ok("LEFT"),
            "after" => Ok("RIGHT"),
            _ => Err("This comment is not on a line of the pull request.".into()),
        }
    }
}

/// IDs come back to us from GitHub and are only ever sent there again.
fn check_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 200 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'=' | b'/' | b'+')) {
        return Err("Load the pull request again.".into());
    }
    Ok(())
}
/// GraphQL answers with 200 and a list of errors, also for a change it refused.
fn refused(reply: &Value) -> Result<(), String> {
    match reply["errors"].as_array().filter(|errors| !errors.is_empty()) {
        Some(errors) => Err(errors.iter().filter_map(|e| e["message"].as_str()).collect::<Vec<_>>().join(" ")),
        None => Ok(()),
    }
}

const THREADS: &str = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100) { totalCount nodes {
  id isResolved isOutdated path line originalLine startLine diffSide viewerCanResolve viewerCanUnresolve viewerCanReply
  comments(first: 60) { nodes { id author { login } body createdAt url diffHunk } } } } } } }";

fn threads(reply: &Value) -> Result<Value, String> {
    let found = reply.pointer("/data/repository/pullRequest/reviewThreads").filter(|value| value.is_object()).ok_or("GitHub did not return the review comments.")?;
    let list: Vec<_> = found["nodes"].as_array().into_iter().flatten().filter_map(|node| {
        let comments: Vec<_> = node.pointer("/comments/nodes")?.as_array()?.iter().map(|said| json!({
            "id": said["id"], "author": said.pointer("/author/login"), "body": said["body"], "createdAt": said["createdAt"], "url": said["url"],
        })).collect();
        // GitHub repeats the piece of the diff with every comment.
        let hunk = node.pointer("/comments/nodes/0/diffHunk").and_then(Value::as_str).unwrap_or_default();
        (!comments.is_empty()).then(|| json!({
            "id": node["id"], "path": node["path"], "line": node["line"].as_u64().or(node["originalLine"].as_u64()), "startLine": node["startLine"],
            "side": if node["diffSide"] == "LEFT" { "before" } else { "after" },
            "resolved": node["isResolved"], "outdated": node["isOutdated"].as_bool().unwrap_or(false) || node["line"].is_null(),
            "canResolve": node["viewerCanResolve"].as_bool().unwrap_or(false) || node["viewerCanUnresolve"].as_bool().unwrap_or(false),
            "canReply": node["viewerCanReply"], "hunk": hunk, "comments": comments,
        }))
    }).collect();
    let more = found["totalCount"].as_u64().unwrap_or(0).saturating_sub(found["nodes"].as_array().map_or(0, Vec::len) as u64);
    Ok(json!({ "threads": list, "more": more }))
}

pub(super) async fn dispatch(root: &str, request: GitAction) -> Result<Value, String> {
    match request {
        GitAction::GhPullRequestThreads { number } => {
            let (owner, name, ..) = gh_repo_info(root).await?;
            let reply = run_gh_graphql(root, THREADS, json!({ "owner": owner, "name": name, "number": number })).await?;
            threads(&reply)
        }
        GitAction::GhPullRequestThreadReply { thread_id, body } => {
            check_id(&thread_id)?;
            validate_gh_body(&body, true)?;
            let change = "mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { id } } }";
            refused(&run_gh_graphql(root, change, json!({ "id": thread_id, "body": body })).await?)?;
            Ok(json!({ "ok": true }))
        }
        GitAction::GhPullRequestThreadResolve { thread_id, resolved } => {
            check_id(&thread_id)?;
            let name = if resolved { "resolveReviewThread" } else { "unresolveReviewThread" };
            let change = format!("mutation($id: ID!) {{ {name}(input: {{ threadId: $id }}) {{ thread {{ id isResolved }} }} }}");
            refused(&run_gh_graphql(root, &change, json!({ "id": thread_id })).await?)?;
            Ok(json!({ "ok": true }))
        }
        GitAction::GhCheckLog { job } => {
            let log = run_gh_with_options(root, &["run", "view", "--job", &job.to_string(), "--log-failed"], None, 4_000_000).await?;
            Ok(json!({ "log": log_end(&log) }))
        }
        GitAction::GhCheckRerun { run } => {
            run_gh(root, &["run", "rerun", &run.to_string(), "--failed"]).await?;
            Ok(json!({ "ok": true }))
        }
        _ => Err("Expected a review action.".into()),
    }
}

/// Without the job, the step and the time that start every line, and without secrets.
fn log_end(log: &str) -> String {
    let lines: Vec<&str> = log.lines().map(|line| {
        let text = line.splitn(3, '\t').nth(2).unwrap_or(line);
        text.split_once("Z ").filter(|(time, _)| time.len() < 32 && time.starts_with(|c: char| c.is_ascii_digit() || c == '\u{feff}')).map_or(text, |(_, rest)| rest)
    }).collect();
    let mut start = lines.len();
    let mut room = LOG;
    while start > 0 && lines[start - 1].len() < room {
        start -= 1;
        room -= lines[start].len() + 1;
    }
    crate::log::clean(&lines[start..].join("\n"))
}

/// Sends the comments and the verdict as one review, so people get one notification.
pub(super) async fn submit(root: &str, number: u64, event: &str, body: &str, comments: &[LineComment], head: Option<&str>) -> Result<Value, String> {
    let verdict = match event {
        "approve" => "APPROVE",
        "requestChanges" => "REQUEST_CHANGES",
        "comment" => "COMMENT",
        _ => return Err("Invalid review decision.".into()),
    };
    if comments.len() > MOST {
        return Err("A review holds up to 100 comments.".into());
    }
    validate_gh_body(body, comments.is_empty())?;
    if let Some(head) = head {
        validate_commit_id(head)?;
    }
    let mut lines = Vec::new();
    for comment in comments {
        let side = comment.check()?;
        let mut line = json!({ "path": comment.path, "line": comment.line, "side": side, "body": comment.body });
        if let Some(start) = comment.start_line.filter(|start| *start < comment.line) {
            line["startLine"] = json!(start);
            line["startSide"] = json!(side);
        }
        lines.push(line);
    }
    let (owner, name, ..) = gh_repo_info(root).await?;
    let find = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { id } } }";
    let found = run_gh_graphql(root, find, json!({ "owner": owner, "name": name, "number": number })).await?;
    let id = found.pointer("/data/repository/pullRequest/id").and_then(Value::as_str).ok_or("This pull request is no longer there.")?;
    let change = "mutation($input: AddPullRequestReviewInput!) { addPullRequestReview(input: $input) { pullRequestReview { id url } } }";
    let mut input = json!({ "pullRequestId": id, "event": verdict, "threads": lines });
    if !body.trim().is_empty() {
        input["body"] = json!(body);
    }
    if let Some(head) = head {
        input["commitOID"] = json!(head);
    }
    refused(&run_gh_graphql(root, change, json!({ "input": input })).await?)?;
    Ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn threads_keep_their_place_and_say_when_it_is_gone() {
        let node = |line: Value, resolved: bool| json!({ "id": "T1", "isResolved": resolved, "isOutdated": false, "path": "src/a.ts", "line": line, "originalLine": 7, "startLine": null, "diffSide": "LEFT",
            "viewerCanResolve": true, "viewerCanUnresolve": false, "viewerCanReply": true, "comments": { "nodes": [{ "id": "C1", "author": null, "body": "Why?", "createdAt": "2026-01-01T00:00:00Z", "url": "https://x", "diffHunk": "@@ -1 +1 @@" }] } });
        let reply = json!({ "data": { "repository": { "pullRequest": { "reviewThreads": { "totalCount": 3, "nodes": [node(json!(4), false), node(Value::Null, true)] } } } } });
        let found = threads(&reply).unwrap();
        assert_eq!((found["more"].as_u64(), found["threads"][0]["line"].as_u64(), found["threads"][0]["side"].as_str()), (Some(1), Some(4), Some("before")));
        assert_eq!((found["threads"][1]["line"].as_u64(), found["threads"][1]["outdated"].as_bool()), (Some(7), Some(true)));
        assert!(threads(&json!({ "data": { "repository": { "pullRequest": null } } })).is_err());
        assert_eq!(refused(&json!({ "data": null, "errors": [{ "message": "Line is not part of the diff" }] })).unwrap_err(), "Line is not part of the diff");
        assert!(check_id("PRRT_kwDO123-_=").is_ok() && check_id("a b").is_err() && check_id("").is_err());
    }

    #[test]
    fn a_line_comment_names_a_real_line_and_says_something() {
        let comment = |value: Value| serde_json::from_value::<LineComment>(value).unwrap().check();
        assert_eq!(comment(json!({ "path": "a", "line": 3, "side": "before", "body": "x" })), Ok("LEFT"));
        assert_eq!(comment(json!({ "path": "a", "line": 3, "startLine": 2, "side": "after", "body": "x" })), Ok("RIGHT"));
        for bad in [json!({ "path": "a", "line": 0, "side": "after", "body": "x" }), json!({ "path": "a", "line": 3, "startLine": 4, "side": "after", "body": "x" }), json!({ "path": "a", "line": 3, "side": "after", "body": " " }), json!({ "path": "", "line": 3, "side": "after", "body": "x" }), json!({ "path": "a", "line": 3, "side": "up", "body": "x" })] {
            assert!(comment(bad).is_err());
        }
    }

    #[test]
    fn a_log_ends_where_the_job_failed_and_hides_secrets() {
        let line = "build\tRun tests\t2026-01-01T10:00:00.1234567Z error: sk-abcdefghijklmnopqrstu is wrong";
        let text = log_end(&format!("{}\n{line}", "build\tSet up\t2026-01-01T10:00:00.1Z noise\n".repeat(9_000)));
        assert!(text.len() <= LOG && text.contains("error: ") && !text.contains("sk-abcdef") && !text.contains("Run tests"), "{}", &text[text.len() - 80..]);
        assert_eq!(log_end("plain output"), "plain output");
    }
}
