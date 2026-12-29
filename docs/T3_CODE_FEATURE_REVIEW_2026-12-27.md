# What LM Code should borrow from T3 Code

**27 December 2026 · Desktop product review**

The review below describes the starting point. See [implementation status](#implementation-status) for the first changes across all five phases and the [user guide](../README.md#reviewing-and-continuing-work) for controls.

Start with **Review this turn**. A user should be able to click “View changes” on yesterday’s answer and see what that answer changed, even if the checkout has moved on. Then make long runs easier to correct and recover. The biggest strategic opportunity is to let someone switch agents without having to explain the job again.

I compared the LM Code working tree, including uncommitted changes, with T3 Code’s [stable v0.1.18](https://github.com/pingdotgg/t3code/releases/tag/v0.1.18) (26 December). I checked release notes back to 20 November, the tagged guides and selected implementations and tests. The [27 December nightly](https://github.com/pingdotgg/t3code/releases/tag/v0.1.19-nightly.20261227.6859) is listed separately. This is a source review. I did not run either app or benchmark performance.

## What changed recently

| Release | Additions that matter here | Recommendation |
| --- | --- | --- |
| [0.1.18 · Dec 26](https://github.com/pingdotgg/t3code/releases/tag/v0.1.18) | Native GitHub Copilot, masked secret entry, file links that open over the current panel, file copying, lazy startup of command-based MCP servers and beta tray operation | Take secret entry and file previews first. LM Code already runs in the tray and explicitly connects local MCP processes. |
| [0.1.17 · Dec 19](https://github.com/pingdotgg/t3code/releases/tag/v0.1.17) | Pasted-key review, repository-specific GitHub accounts, terminal links into the browser, raw voice notes, beta screen masking and a fork command | Paste review and account routing have the clearest day-to-day benefit. Forking already exists here. |
| [0.1.16 · Dec 12](https://github.com/pingdotgg/t3code/releases/tag/v0.1.16) | Terminal search, subagent relationships, file quotes, beta thread groups and separate thread windows | Ship search first, then improve the existing subagent list. Try groups before taking on multiple windows. |
| [0.1.15 · Dec 8](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15) and [0.1.14 · Dec 5](https://github.com/pingdotgg/t3code/releases/tag/v0.1.14) | Agent setup from the welcome page, read-aloud, earlier history prefetch, per-thread MCP and skill selection, Jira support | Give missing CLIs a clear install path. Check existing tool selection and history paging before adding more UI. |
| [0.1.13 · Nov 26](https://github.com/pingdotgg/t3code/releases/tag/v0.1.13) and [0.1.12 · Nov 25](https://github.com/pingdotgg/t3code/releases/tag/v0.1.12) | Multi-repository projects, beta workflows, limits on parallel runs and runs linked to issues or PRs | Adopt the scheduling ideas incrementally. Multiple writable repositories require a separate access design. |
| [0.1.11 · Nov 20](https://github.com/pingdotgg/t3code/releases/tag/v0.1.11) | Issue triage across trackers, remote previews, port forwarding and side-chat references | Connect GitHub issues to threads first. Most of the local pieces already exist. |

**Nightly watchlist.** The [Dec 27 build](https://github.com/pingdotgg/t3code/releases/tag/v0.1.19-nightly.20261227.6859) preserves completed delegated results across a server restart, folds superseded progress updates in beta, improves background Claude compaction and adds private-network linking and shared-thread management. The strongest idea is a recovery test. Kill the parent after a child finishes but before it reads the result. On restart, the result should be available exactly once without rerunning the child.

## Eight changes worth prioritizing

The ranking weighs how often a problem occurs, the cost of getting it wrong, and how much of the implementation LM Code already has. Effort is relative. Small means one existing surface, medium crosses a UI and backend boundary, and large changes execution or persistence across several components. Features below are present in the tagged guides unless marked beta. Some predate the release window.

### 1. Review exactly what one answer changed · Medium for recorded edits

[T3’s diff picker](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/diffs.md) separates a turn, the working tree, the branch against its base and individual commits. The [checkpoint query](https://github.com/pingdotgg/t3code/blob/v0.1.18/apps/server/src/checkpointing/CheckpointDiffQuery.ts) is the useful reference for larger changes.

LM Code already shows per-file edits inline. [WorkSummary](../src/components/WorkSummary.tsx#L109) calls a zero-argument handler. [App](../src/App.tsx#L1614) opens Review without identifying the turn. [ReviewPanel](../src/components/ReviewPanel.tsx#L351) then displays the workspace or a selected commit. That loses the reason the user opened it.

**First release.** Pass the conversation and turn identity through the existing action. Open a read-only list of recorded edits with links to the source calls. Keep staging and discarding in the live workspace view. Show separate patches in order when the same file changed repeatedly. Label incomplete coverage because [some provider edits](../src-tauri/src/provider_hub/edits.rs#L58) have relative line numbers or no patch. Later, add verified before-and-after snapshots and branch comparison.

**Acceptance test.** Start with an unrelated uncommitted edit, change a second file in two successive turns, then commit it. Opening the first turn must still show only its recorded edits. A missing patch must never silently open today’s entire diff.

### 2. Correct a running agent without cancelling it · Medium for Codex

[T3 steering](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/composer.md#send-while-the-agent-is-working) can deliver a correction during a run. Its [adapter tests](https://github.com/pingdotgg/t3code/blob/v0.1.18/apps/server/src/orchestration-v2/Adapters/AdapterContract.test.ts) check which thread and turn receive it.

In LM Code, [Steer now](../src/App.tsx#L2290) puts a message at the front of the queue and stops the active response. The [Codex driver](../src-tauri/src/provider_hub/drivers/codex.rs#L409) already tracks the turn ID. Add a supported-provider path for a live correction such as “Keep the current schema.” Leave **Queue** available everywhere and label the interrupting fallback **Stop and send**. Preserve the user’s exact message.

**Acceptance test.** If completion races the correction, it must be acknowledged once or remain visibly pending. Never resend a correction with an unknown delivery outcome. Test two open conversations, cancellation and a pending approval.

### 3. Finish usage-limit recovery and handle restarts · Medium, then large

[T3 offers resume and snooze at reset](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/thread-sidebar.md#usage-limits-subagents-and-thread-details). Its [restart policy](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/updating.md#continue-threads-after-restarts) skips threads awaiting input and caps repeated recovery attempts.

LM Code exposes [both preferences](../src/components/ThreadsSettings.tsx#L1038) and [reads reset times](../src-tauri/src/provider_hub/drivers/codex.rs#L245). I found the preference names in settings, storage and a settings test, with no runtime consumer. [Reconnecting a reloaded window](../src/hooks/useRunRecovery.ts#L38) also differs from [recovering a stopped backend](../src-tauri/src/store.rs#L803).

**First release.** Show which account is limited, the reset time, **Resume at reset**, **Snooze** and **Cancel**. Save the pending action with the account, conversation, original turn and deadline. Recheck eligibility on wake. Start with reliable provider-reported resets. For unknown reset times, offer manual resume. Handle crash recovery separately and preserve the scheduled-task rule against blindly repeating interrupted work.

**Acceptance test.** A restart must preserve the deadline. Stop, switching accounts, a newer message or an unresolved approval must prevent unattended continuation. If a write may already have happened, ask for review.

### 4. Link work to an issue or PR and watch it · Medium for GitHub

[T3 links multiple PRs and watches their state](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/source-control.md#linked-pull-requests-and-watching). Its [watch logic](https://github.com/pingdotgg/t3code/blob/v0.1.18/apps/server/src/orchestration-v2/pullRequestWatch.ts) distinguishes meaningful check and review changes from repetitive updates.

LM Code can already [read checks and reviews](../src/components/GitHubDetail.tsx#L169) and create worktrees. Add **Work on issue**, **Link to thread** and **Watch**. Put the PR number and checks beside the thread. Start with notifications for failures, requested changes, conflicts and completion. Open the failing check with a draft request to investigate. Let the user decide whether to run it.

Use [shared Git sync](../src/lib/gitSync.ts) for UI refresh and one shared watcher per host, repository and PR. The [merge-related preferences](../src/components/ThreadsSettings.tsx#L1096) appear to be stored only. [Current settlement rules](../src/lib/settledThreads.ts#L5) handle manual and inactivity cases. Wire those preferences to verified links.

**Acceptance test.** A repeated failure produces one notification per check attempt. A new head invalidates stale review state. One merged PR must not hide a thread with another open PR, an active run or unanswered input.

### 5. Catch pasted credentials before they reach a draft · Medium

[T3 combines paste detection with private entry](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/secrets.md). Its [review UI](https://github.com/pingdotgg/t3code/blob/v0.1.18/apps/web/src/components/chat/PastedSecretChips.tsx) is useful. Its shell handoff can leave a readable temporary file for about a day, so the destination matters.

LM Code’s [paste handler](../src/components/Chat.tsx#L492) focuses on attachments. [Drafts](../src/lib/drafts.ts#L5) and [queued follow-ups](../src/hooks/useSessionRuns.ts#L45) can persist text locally. A warning at send time comes too late.

**First release.** Intercept recognizable standalone keys and environment assignments in main and side chat before inserting text. Offer **Remove**, **Configure provider** or an explicit literal paste. Preserve surrounding text. A later private entry flow could pass a short-lived reference to a named tool with the user’s approval. Explain who can read it. Pattern matching will miss some values.

**Acceptance test.** Use synthetic keys. Before an explicit literal paste, none of the detected values should enter draft storage, stashes, queue entries, exports, logs or model input. Check mixed text, multiple keys and false positives.

### 6. Carry context between agents and side chats · Medium for manual transfer, large for automation

[T3 portable handoffs](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/portable-handoffs.md) preserve the task, recent exchanges and selected command results under a [history budget](https://github.com/pingdotgg/t3code/blob/v0.1.18/packages/provider-core/src/server/handoffBudget.ts). [Thread and PR mentions](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/composer.md#context-in-your-message) make earlier work reusable.

LM Code keys [external sessions](../src-tauri/src/provider_hub/config.rs#L27) by conversation and account. A shared visible transcript does not guarantee that a different account has read it. [Side chat](../src/components/SideChatPanel.tsx#L699) creates a separate conversation. The [existing mention parser](../src/lib/mentions.ts) handles files and skills.

**First release.** Offer **Continue with another agent** and **Bring back to main chat**. Preview the destination account, original request, constraints, selected results and outstanding work. Let the user edit the handoff and explicitly send it. For connected CLIs, use supported native history transfer or a user-approved draft. Never silently prepend instructions. Add searchable thread references and PR selection once access checks exist.

**Acceptance test.** Switch from one account to another and back. A fresh destination sees only approved material. Exclude private reasoning, credentials, raw tool state and unrelated attachments. Preserve the original session and the current unsent draft.

### 7. Make parallel agents inspectable · Medium for visibility, large for delegation

[T3 distinguishes provider-created agents from delegated threads](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/subagents.md). That distinction determines where a user can reply and who owns an approval.

LM Code already records [parent and child runs](../src-tauri/src/subagents.rs#L1). [Thread details](../src/components/ThreadDetails.tsx#L892) lists up to six with status and stop controls. Expand it into a tree with task, model, checkout, last activity, pending decision, result and error. Allow inspection while the parent continues. Show a clear read-only state where the provider owns the child.

**Acceptance test.** With seven children and one waiting on input, the user can locate the blocked child and open the correct request. An inspector must never acquire approval rights. Later, offer cross-provider work in isolated worktrees with permissions capped by the parent.

### 8. Guide large PR reviews and remember reviewed files · Medium, then large

[T3’s beta review guides](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/source-control.md#review-guides-beta) order a review around the behavior that changed. The [guide service](https://github.com/pingdotgg/t3code/blob/v0.1.18/apps/server/src/pullRequest/PullRequestReviewGuideService.ts) is a useful reference.

Start with **Mark viewed**, **Hide viewed** and **Find across diff**. Then offer an optional read-only guide linked to exact files and hunks. For a database change, lead with the migration, follow the write path, show rollback tests and collapse generated files last. Keep the complete diff one click away.

**Acceptance test.** After another push, reopen changed files, preserve unchanged review progress, flag an outdated guide and reject references to nonexistent hunks. A guide can never approve a PR.

## Smaller improvements with a clear payoff

| Improvement | First useful version for LM Code | Effort |
| --- | --- | --- |
| [Terminal search](https://github.com/pingdotgg/t3code/releases/tag/v0.1.16) | Search the active [terminal’s scrollback](../src/components/TerminalPanel.tsx#L97) with next, previous and match count. Keep keyboard input scoped to that terminal. | Small |
| [File previews over chat](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/diffs.md#workspace-files) | Open a file link at the cited line without replacing a terminal, browser or diff. Escape returns focus. Reuse [the editor](../src/components/FileEditor.tsx) for full editing. | Small for read-only |
| [Send a queued message now](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/composer.md#queued-messages) | Extend the [existing queue](../src/components/FollowUpQueue.tsx) with one-click delivery once steering is supported. Preserve the user’s current draft and attachments. | Small after steering |
| [Running servers](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/thread-sidebar.md#usage-limits-subagents-and-thread-details) | List dev URLs produced by the thread’s terminal or project actions. Open in Browser on click. Only offer Stop for a process LM Code owns. | Medium |
| [Thread groups, beta](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/thread-sidebar.md#thread-groups-beta) | Pin a named group such as “Billing migration” across projects. Surface blocked children even when collapsed. Reuse [existing status and snooze logic](../src/components/Sidebar.tsx#L660). | Medium |
| [GitHub account selection](https://github.com/pingdotgg/t3code/releases/tag/v0.1.17) | Show the acting GitHub account before a push, review or merge. Allow an owner or repository override without changing the machine’s global login. | Medium |
| [Shared project actions](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/t3-json.md) | Import repository-defined dev, setup and test actions into [project scripts](../src/lib/projectSettings.ts). Preview commands, ask before execution and invalidate trust on changes. | Medium |

## Larger bets and what to defer

| Direction | Recommendation |
| --- | --- |
| [Generic ACP agents](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/providers-acp.md) and [native Copilot](https://github.com/pingdotgg/t3code/releases/tag/v0.1.18) | **Best expansion bet.** Extend the [fixed driver list](../src-tauri/src/provider_hub/types.rs#L33) with a manually configured Agent Client Protocol command. Negotiate capabilities and test authentication, permissions, cancel and resume. Add a dedicated Copilot integration if native features justify it. |
| [Durable workflows, beta](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/workflows.md) | Extend [single-prompt schedules](SCHEDULED_TASKS.md) with saved steps, approval checkpoints and per-project concurrency. Pilot “investigate failing check → propose fix → wait for review.” Defer a general scripting runtime. |
| [Multi-repository work](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/multi-repo-projects.md) | Start with a read-only overview for explicitly selected repositories. [LM Code resolves one Git root per registered project](../src-tauri/src/workspace_ui.rs#L535). Require per-repository review, rollback and clear partial-failure reporting before enabling coordinated writes. |
| [Edit from here](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/composer.md#edit-an-earlier-prompt) | First fork and prefill the old prompt. Defer file rewind until ownership, later user edits and checkpoint coverage can be verified. Keep the existing staged revert preview. |
| [Phone and remote access](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/remote-access.md) | Valuable for long jobs, but a separate product commitment. Start with local attention-only notifications. Remote approvals require device identity, revocation, scoped access and reliable state synchronization. |
| [Raw voice notes](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/voice-input.md), [device simulators](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/devices.md) and [annual usage cards](https://github.com/pingdotgg/t3code/releases/tag/v0.1.18) | Lower priority for a general desktop coding workspace. Raw recordings are valuable when a model must hear the audio itself. Simulators deserve priority only for a mobile-development audience. |

## What to keep and how to sequence the work

Keep LM Code’s [account isolation](../src-tauri/src/provider_hub/shadow_home.rs), [tray operation](../src-tauri/src/tray.rs), [browser annotations](../src/components/BrowserPanel.tsx), [forking](../src/App.tsx#L1584), [queue restoration](../src/hooks/useSessionRuns.ts#L29), [explicit MCP connection](../src-tauri/src/local_mcp_process.rs) and [Git worktrees](../src/components/WorktreesSettings.tsx). The queue already restores paused items despite the shorter description in the README.

1. **Ship one review improvement.** Pass the turn through to Review and check attribution against a dirty checkout. Terminal search and file previews can ship independently.
2. **Make long runs dependable.** Add live Codex steering, quota recovery and paste protection. Test races, restarts and data retention before enabling more automation.
3. **Connect work across threads.** Add PR links and notifications, explicit handoffs, then the agent tree. Use those foundations for guided reviews and durable workflows.

The order is a product judgment for LM Code’s current desktop workflow. The ranking uses code evidence and relative effort, without usage analytics or delivery estimates. If the team measures one outcome first, check whether a user can identify the files changed by a specific answer without opening unrelated edits.

## Implementation status

| Phase | First implementation | Limits and follow-up |
| --- | --- | --- |
| 1. Review | [Turn history](../src/components/TurnReview.tsx), [terminal search](../src/components/TerminalPanel.tsx) and [source previews](../src/components/FilePeek.tsx) | Recorded patches can be partial. A source preview reads the current file. Each edit links back to the tool call. [Whole-checkout comparisons](../src-tauri/src/turn_trees.rs) cover shell edits in Git projects but cannot say who made a change. [Branch comparison](../src/components/BranchCompare.tsx) covers committed work. |
| 2. Reliability | [Live Codex corrections from chat or the queue](../src-tauri/src/provider_hub/steering.rs), [quota reminders and continuation](../src/components/QuotaRecovery.tsx) and [paste redaction](../src/lib/contextTransfer.ts) | An open thread owns continuation. Review any tool activity manually. Paste checks recognize common formats. [Private values](../src-tauri/src/private_values.rs) reach LM Code shell commands only. Interrupted turns can be compared with the checkout. [File rewind](SNAPSHOTS.md#rewinding-to-an-earlier-message) also covers shell writes in Git projects. |
| 3. Collaboration | Editable handoff excerpts, side-chat answers, [subagent inspection](../src/components/ThreadDetails.tsx) and [pinned local groups](../src/components/Sidebar.tsx) | Choose the destination and send manually. Subagents can be inspected, stopped and messaged, and background ones can ask for approval. Subagents owned by a connected agent remain read-only. |
| 4. GitHub | [Issue and PR links and watches](../src/lib/linkedWork.ts), [check investigation drafts](../src/components/GitHubDetail.tsx) and [guided hunk review](../src/components/PullReviewGuide.tsx) | Watches run while the app is open, including in the tray, through the local GitHub CLI. [Each project can use its own CLI account](../src-tauri/src/workspace_ui/accounts.rs). Drafts require user review and submission. The guide orders files by type and uses actual hunks. AI explanations require a separate chat request. |
| 5. Platform | [Custom ACP commands](../src-tauri/src/provider_hub/drivers/acp.rs), [scheduled approval steps](SCHEDULED_TASKS.md) and [multi-project comparisons](../src/components/WorktreesSettings.tsx) | ACP requires a trusted CLI with model discovery and prior sign-in. Managed discovery checks launch permissions before starting the executable. Two scheduled runs can work at once. Steps within a workflow run in order. Comparing projects grants no additional write access. [GitHub Copilot](../src-tauri/src/provider_hub/drivers/copilot.rs) has its own integration. [Edits across repositories](HARNESS_TOOLS.md#other-repositories) are for API models only. |

Smaller additions: [actions imported from a repository](../src/components/ImportActions.tsx), [local addresses from terminals](../src/lib/devServers.ts), editing an earlier message in a new thread, quoting another thread and [separate thread windows](../src-tauri/src/thread_windows.rs). Still open: phone or remote access.

The acceptance tests in the review describe the broader product goals. Desktop verification should include a live agent, a repository with unrelated changes and a GitHub PR whose checks change while the app is open.
