use super::*;

pub(super) async fn dispatch(root: &str, request: GitAction) -> Result<Value, String> {
    match request {
        GitAction::GhIssues {
            state,
            search,
            sort,
            after,
        } => {
            let filter = validate_issue_state_filter(state.as_deref())?;
            return gh_list(root, false, filter, search, sort, after).await;
        }
        GitAction::GhIssueDetail { number } => {
            let _ = validate_issue_number(number)?;
            let (owner, name, nwo, repo_url) = gh_repo_info(root).await?;
            let query = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      id
      number
      title
      state
      stateReason
      url
      body
      createdAt
      updatedAt
      closedAt
      author { login avatarUrl }
      assignees(first: 10) { nodes { login avatarUrl } }
      labels(first: 30) { nodes { name color description } }
      reactionGroups { content viewerHasReacted reactors { totalCount } }
      comments(first: 100) {
        totalCount
        nodes {
          id
          author { login avatarUrl }
          body
          createdAt
          updatedAt
          url
          reactionGroups { content viewerHasReacted reactors { totalCount } }
        }
      }
      timelineItems(
        first: 100,
        itemTypes: [
          LABELED_EVENT,
          UNLABELED_EVENT,
          ASSIGNED_EVENT,
          UNASSIGNED_EVENT,
          CLOSED_EVENT,
          REOPENED_EVENT,
          RENAMED_TITLE_EVENT,
          MILESTONED_EVENT,
          DEMILESTONED_EVENT,
          CROSS_REFERENCED_EVENT,
          REFERENCED_EVENT
        ]
      ) {
        nodes {
          __typename
          ... on LabeledEvent { createdAt actor { login avatarUrl } label { name color } }
          ... on UnlabeledEvent { createdAt actor { login avatarUrl } label { name color } }
          ... on AssignedEvent {
            createdAt
            actor { login avatarUrl }
            assignee { ... on User { login avatarUrl } }
          }
          ... on UnassignedEvent {
            createdAt
            actor { login avatarUrl }
            assignee { ... on User { login avatarUrl } }
          }
          ... on ClosedEvent { createdAt actor { login avatarUrl } stateReason }
          ... on ReopenedEvent { createdAt actor { login avatarUrl } }
          ... on RenamedTitleEvent { createdAt actor { login avatarUrl } previousTitle currentTitle }
          ... on MilestonedEvent { createdAt actor { login avatarUrl } milestoneTitle }
          ... on DemilestonedEvent { createdAt actor { login avatarUrl } milestoneTitle }
          ... on CrossReferencedEvent {
            createdAt
            actor { login avatarUrl }
            source {
              __typename
              ... on Issue { number title url repository { nameWithOwner } }
              ... on PullRequest { number title url repository { nameWithOwner } }
            }
          }
          ... on ReferencedEvent {
            createdAt
            actor { login avatarUrl }
            commit { messageHeadline abbreviatedOid url }
          }
        }
      }
    }
  }
}"#;
            let parsed = run_gh_graphql(
                root,
                query,
                json!({ "owner": owner, "name": name, "number": number }),
            )
            .await?;
            let node = parsed
                .pointer("/data/repository/issue")
                .filter(|v| !v.is_null())
                .ok_or("Issue not found.")?;
            let labels = node
                .pointer("/labels/nodes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let assignees = node
                .pointer("/assignees/nodes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let comments_total = node
                .pointer("/comments/totalCount")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let comments: Vec<Value> = node
                .pointer("/comments/nodes")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter(|c| !c.is_null())
                        .map(|c| {
                            json!({
                                "id": c.get("id").cloned().unwrap_or(Value::Null),
                                "author": c.get("author").cloned().unwrap_or(Value::Null),
                                "body": c.get("body").cloned().unwrap_or(Value::String(String::new())),
                                "createdAt": c.get("createdAt").cloned().unwrap_or(Value::Null),
                                "updatedAt": c.get("updatedAt").cloned().unwrap_or(Value::Null),
                                "url": c.get("url").cloned().unwrap_or(Value::Null),
                                "reactions": normalize_graphql_reactions(c.get("reactionGroups")),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let events: Vec<Value> = node
                .pointer("/timelineItems/nodes")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(normalize_graphql_timeline_item)
                        .collect()
                })
                .unwrap_or_default();
            return Ok(json!({
                "issue": {
                    "id": node.get("id").cloned().unwrap_or(Value::Null),
                    "number": node.get("number").cloned().unwrap_or(Value::Null),
                    "title": node.get("title").cloned().unwrap_or(Value::Null),
                    "state": node.get("state").cloned().unwrap_or(Value::Null),
                    "stateReason": node.get("stateReason").cloned().unwrap_or(Value::Null),
                    "url": node.get("url").cloned().unwrap_or(Value::Null),
                    "body": node.get("body").cloned().unwrap_or(Value::String(String::new())),
                    "createdAt": node.get("createdAt").cloned().unwrap_or(Value::Null),
                    "updatedAt": node.get("updatedAt").cloned().unwrap_or(Value::Null),
                    "closedAt": node.get("closedAt").cloned().unwrap_or(Value::Null),
                    "author": node.get("author").cloned().unwrap_or(Value::Null),
                    "assignees": assignees,
                    "labels": labels,
                    "commentsCount": comments_total,
                    "reactions": normalize_graphql_reactions(node.get("reactionGroups")),
                    "comments": comments,
                    "events": events,
                    "repo": nwo,
                    "repoUrl": repo_url,
                }
            }));
        }
        GitAction::GhIssueMeta => {
            let (owner, name, nwo, repo_url) = gh_repo_info(root).await?;
            let query = r#"
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    labels(first: 100, orderBy: { field: NAME, direction: ASC }) {
      nodes { name color description }
    }
    assignableUsers(first: 50) {
      nodes { login avatarUrl }
    }
  }
}"#;
            let parsed =
                run_gh_graphql(root, query, json!({ "owner": owner, "name": name })).await?;
            let labels = parsed
                .pointer("/data/repository/labels/nodes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let assignees = parsed
                .pointer("/data/repository/assignableUsers/nodes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            return Ok(json!({
                "labels": labels,
                "assignableUsers": assignees,
                "repo": { "nameWithOwner": nwo, "url": repo_url, "host": parse_repo_host(&repo_url) },
            }));
        }
        GitAction::GhIssueComment { number, body } => {
            let num = validate_issue_number(number)?;
            if body.trim().is_empty() {
                return Err("Comment body cannot be empty.".into());
            }
            if body.len() > 65_536 {
                return Err("Comment body is too long.".into());
            }
            run_gh_with_options(
                root,
                &["issue", "comment", &num, "--body-file", "-"],
                Some(body.as_bytes()),
                20_000,
            )
            .await?;
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhIssueCreate {
            title,
            body,
            labels,
        } => {
            let trimmed_title = title.trim();
            if trimmed_title.is_empty() || trimmed_title.len() > 256 || trimmed_title.contains('\0')
            {
                return Err("Issue title is required.".into());
            }
            if body.len() > 65_536 {
                return Err("Issue body is too long.".into());
            }
            let valid_labels: Vec<String> = labels
                .iter()
                .map(|l| validate_label_name(l))
                .collect::<Result<_, _>>()?;
            let mut args: Vec<String> = vec![
                "issue".into(),
                "create".into(),
                "--title".into(),
                trimmed_title.into(),
                "--body-file".into(),
                "-".into(),
            ];
            for label in valid_labels {
                args.push("--label".into());
                args.push(label);
            }
            let refs: Vec<&str> = args.iter().map(String::as_str).collect();
            let output = run_gh_with_options(root, &refs, Some(body.as_bytes()), 20_000).await?;
            return Ok(json!({ "ok": true, "url": output.trim() }));
        }
        GitAction::GhIssueEdit {
            number,
            title,
            body,
        } => {
            let num = validate_issue_number(number)?;
            let title = title.trim();
            if title.is_empty() || title.len() > 256 || title.contains('\0') {
                return Err("Issue title is required.".into());
            }
            validate_gh_body(&body, false)?;
            let title = format!("--title={title}");
            run_gh_with_options(
                root,
                &["issue", "edit", &num, &title, "--body-file", "-"],
                Some(body.as_bytes()),
                20_000,
            )
            .await?;
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhIssueState { number, state } => {
            let num = validate_issue_number(number)?;
            match state.trim().to_ascii_lowercase().as_str() {
                "open" => {
                    run_gh(root, &["issue", "reopen", &num]).await?;
                }
                "closed" | "completed" => {
                    run_gh(root, &["issue", "close", &num, "--reason", "completed"]).await?;
                }
                "not_planned" | "not-planned" => {
                    run_gh(root, &["issue", "close", &num, "--reason", "not planned"]).await?;
                }
                _ => return Err("Invalid target issue state.".into()),
            }
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhIssueLabels {
            number,
            add,
            remove,
        } => {
            let num = validate_issue_number(number)?;
            let valid_add: Vec<String> = add
                .iter()
                .map(|l| validate_label_name(l))
                .collect::<Result<_, _>>()?;
            let valid_remove: Vec<String> = remove
                .iter()
                .map(|l| validate_label_name(l))
                .collect::<Result<_, _>>()?;
            if valid_add.is_empty() && valid_remove.is_empty() {
                return Ok(json!({ "ok": true }));
            }
            let mut args: Vec<String> = vec!["issue".into(), "edit".into(), num];
            for label in valid_add {
                args.push("--add-label".into());
                args.push(label);
            }
            for label in valid_remove {
                args.push("--remove-label".into());
                args.push(label);
            }
            let refs: Vec<&str> = args.iter().map(String::as_str).collect();
            run_gh(root, &refs).await?;
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhIssueAssignees {
            number,
            add,
            remove,
        } => {
            let num = validate_issue_number(number)?;
            let valid_add: Vec<String> = add
                .iter()
                .map(|l| validate_github_login(l))
                .collect::<Result<_, _>>()?;
            let valid_remove: Vec<String> = remove
                .iter()
                .map(|l| validate_github_login(l))
                .collect::<Result<_, _>>()?;
            if valid_add.is_empty() && valid_remove.is_empty() {
                return Ok(json!({ "ok": true }));
            }
            let mut args: Vec<String> = vec!["issue".into(), "edit".into(), num];
            for login in valid_add {
                args.push("--add-assignee".into());
                args.push(login);
            }
            for login in valid_remove {
                args.push("--remove-assignee".into());
                args.push(login);
            }
            let refs: Vec<&str> = args.iter().map(String::as_str).collect();
            run_gh(root, &refs).await?;
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhIssueReaction {
            subject_id,
            content,
            remove,
        } => {
            let valid_id = validate_graphql_id(&subject_id)?;
            let valid_content = validate_reaction_content(&content)?;
            let query = if remove {
                r#"mutation($subjectId: ID!, $content: ReactionContent!) {
  removeReaction(input: { subjectId: $subjectId, content: $content }) {
    subject { id }
  }
}"#
            } else {
                r#"mutation($subjectId: ID!, $content: ReactionContent!) {
  addReaction(input: { subjectId: $subjectId, content: $content }) {
    subject { id }
  }
}"#
            };
            run_gh_graphql(
                root,
                query,
                json!({ "subjectId": valid_id, "content": valid_content }),
            )
            .await?;
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhPullRequests {
            state,
            search,
            sort,
            after,
        } => {
            let filter = match state.as_deref().unwrap_or("open") {
                "open" => "open",
                "closed" => "closed",
                "merged" => "merged",
                "all" => "all",
                _ => return Err("Invalid pull request state filter.".into()),
            };
            return gh_list(root, true, filter, search, sort, after).await;
        }
        GitAction::GhPullRequestDetail { number } => {
            let num = validate_pull_number(number)?;
            let pr = gh_json(
                root,
                &[
                    "pr",
                    "view",
                    &num,
                    "--json",
                    "number,title,body,state,url,isDraft,author,headRefName,headRefOid,baseRefName,labels,createdAt,updatedAt,mergedAt,additions,deletions,changedFiles,files,commits,comments,reviews,reviewDecision,mergeable,mergeStateStatus,statusCheckRollup",
                ],
            )
            .await?;
            return Ok(json!({ "pullRequest": pr }));
        }
        GitAction::GhPullRequestDiff { number } => {
            let num = validate_pull_number(number)?;
            const LIMIT: usize = 600_000;
            let mut diff =
                run_gh_with_options(root, &["pr", "diff", &num], None, LIMIT + 1).await?;
            let truncated = diff.chars().count() > LIMIT;
            if truncated {
                diff.truncate(diff.rfind('\n').map_or(0, |end| end + 1));
            }
            // The PR can move between loading its metadata and fetching its
            // diff. Let the review screen reject patches for a different head.
            let identity = gh_json(root, &["pr", "view", &num, "--json", "url,headRefOid"]).await?;
            return Ok(json!({
                "diff": diff, "truncated": truncated,
                "url": identity["url"], "headRefOid": identity["headRefOid"]
            }));
        }
        GitAction::GhPullRequestCheckout { number } => {
            let num = validate_pull_number(number)?;
            run_gh(root, &["pr", "checkout", &num]).await?;
        }
        GitAction::GhPullRequestCreate {
            title,
            body,
            base,
            draft,
        } => {
            let title = title.trim();
            if title.is_empty() || title.len() > 256 || title.contains('\0') {
                return Err("Enter a pull request title.".into());
            }
            validate_gh_body(&body, false)?;
            let branch = git(root, &["branch", "--show-current"]).await?;
            let branch = branch.trim();
            if branch.is_empty() {
                return Err("Switch to a branch before creating a pull request.".into());
            }
            let base = base.as_deref().map(str::trim).filter(|b| !b.is_empty());
            if let Some(base) = base {
                validate_branch_name(base)?;
                if base == branch {
                    return Err("The base must differ from the current branch.".into());
                }
            }
            // gh cannot ask where to push without a terminal, so publish first.
            let key = format!("branch.{branch}.remote");
            let remote = git(root, &["config", "--get", &key])
                .await
                .map(|r| r.trim().to_string())
                .ok()
                .filter(|r| validate_remote_name(r).is_ok() && r != ".")
                .unwrap_or_else(|| "origin".into());
            git(root, &["push", "-u", &remote, "HEAD"]).await?;
            let mut args = vec!["pr", "create", "--title", title, "--body-file", "-"];
            if let Some(base) = base {
                args.extend(["--base", base]);
            }
            if draft {
                args.push("--draft");
            }
            let output = run_gh_with_options(root, &args, Some(body.as_bytes()), 20_000).await?;
            return Ok(json!({ "ok": true, "url": output.trim() }));
        }
        GitAction::GhPullRequestComment { number, body } => {
            let num = validate_pull_number(number)?;
            validate_gh_body(&body, true)?;
            run_gh_with_options(
                root,
                &["pr", "comment", &num, "--body-file", "-"],
                Some(body.as_bytes()),
                20_000,
            )
            .await?;
            return Ok(json!({ "ok": true }));
        }
        request @ (GitAction::GhPullRequestThreads { .. }
        | GitAction::GhPullRequestThreadReply { .. }
        | GitAction::GhPullRequestThreadResolve { .. }
        | GitAction::GhCheckLog { .. }
        | GitAction::GhCheckRerun { .. }) => return reviews::dispatch(root, request).await,
        GitAction::GhPullRequestReview { number, event, body, comments, head_oid } if !comments.is_empty() || event == "comment" => {
            return reviews::submit(root, number, &event, &body, &comments, head_oid.as_deref()).await;
        }
        GitAction::GhPullRequestReview {
            number,
            event,
            body,
            ..
        } => {
            let num = validate_pull_number(number)?;
            let flag = match event.as_str() {
                "approve" => "--approve",
                "requestChanges" => "--request-changes",
                _ => return Err("Invalid review decision.".into()),
            };
            validate_gh_body(&body, flag == "--request-changes")?;
            let mut args = vec!["pr", "review", &num, flag];
            if !body.trim().is_empty() {
                args.extend(["--body-file", "-"]);
            }
            run_gh_with_options(root, &args, Some(body.as_bytes()), 20_000).await?;
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhPullRequestState { number, state } => {
            let num = validate_pull_number(number)?;
            let command = match state.as_str() {
                "open" => "reopen",
                "closed" => "close",
                "ready" => "ready",
                _ => return Err("Invalid target pull request state.".into()),
            };
            run_gh(root, &["pr", command, &num]).await?;
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhPullRequestBase { number, base } => {
            let num = validate_pull_number(number)?;
            let base = base.trim();
            validate_branch_name(base)?;
            run_gh(root, &["pr", "edit", &num, "--base", base]).await?;
            return Ok(json!({ "ok": true }));
        }
        GitAction::GhPullRequestMerge {
            number,
            method,
            head_oid,
            confirmed,
            without_agents,
        } => {
            if !confirmed {
                return Err("Confirm the merge first.".into());
            }
            let num = validate_pull_number(number)?;
            validate_commit_id(&head_oid)?;
            let method = match method.as_str() {
                "merge" => "--merge",
                "squash" => "--squash",
                "rebase" => "--rebase",
                _ => return Err("Invalid merge method.".into()),
            };
            let mut arguments = vec!["pr", "merge", &num, method, "--match-head-commit", &head_oid];
            let message = if without_agents && method == "--squash" {
                squash_without_agents(root, number).await?
            } else {
                None
            };
            if let Some(message) = &message {
                arguments.extend(["--body", message.as_str()]);
            }
            run_gh(root, &arguments).await?;
            return Ok(json!({ "ok": true }));
        }
        _ => return Err("Expected a GitHub action.".into()),
    }
    inspect_git(root, None).await
}

/// The text GitHub would give a squashed commit, unless it names nobody but people.
async fn squash_without_agents(root: &str, number: u64) -> Result<Option<String>, String> {
    let (owner, name, ..) = gh_repo_info(root).await?;
    let query = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { viewerMergeBodyText(mergeType: SQUASH) } } }";
    let reply = run_gh_graphql(root, query, json!({ "owner": owner, "name": name, "number": number })).await?;
    let text = reply
        .pointer("/data/repository/pullRequest/viewerMergeBodyText")
        .and_then(Value::as_str)
        .ok_or("GitHub did not say how the commit would be written. Turn off “Leave agents out of the credits” to merge anyway.")?;
    let clean = crate::change_text::without_agents(text);
    Ok((clean != text).then_some(clean))
}
