# LM Code review • 26 December 2026

**27 December follow-up.** The findings below describe the 26 December snapshot. See [Scheduled tasks](SCHEDULED_TASKS.md) for activation, local webhooks and recovery. The follow-up also added anchored message windows, full-stream Git status hashing, branch-only queries, delegated MCP polling and recovery, Unicode search, event-driven run recovery and separate navigation, GitHub and turn-registration modules.

The largest measured performance opportunity is avoiding full transcript reads. The most consequential feature gap is scheduled execution. A saved schedule cannot run by itself.

This review covered frontend imports, bundle output, Git and GitHub, chat history, search, scheduled tasks, run recovery, backend storage, and regression suites. It sampled implementations across the working tree. It did not exercise every screen, live integration, or packaged platform.

## Changes made

| Area | User impact | Implementation |
| --- | --- | --- |
| Search | Enter opens the first result. Arrow keys move between results. Escape returns to the search field. Recent message hits keep older turns paged. | [Sidebar](../src/components/Sidebar.tsx), [transcript loading](../src/hooks/useTranscriptPages.ts), [navigation](../src/App.tsx) |
| Sidebar | Skips constructing branch and repository lookup inputs in views that do not display them. | [Sidebar](../src/components/Sidebar.tsx) |
| Background Git | A clean checkout runs one Git command per status poll instead of two. Dirty checkout metadata reads move off the async executor. A rename source or cut-off path can no longer be mistaken for a new file to inspect. | [Git commands](../src-tauri/src/workspace_ui.rs), functions `sync_token`, `sync_paths`, `status_files` |
| GitHub | Closing a panel during a pending status or offline check prevents a late refresh. Offline mode also blocks initial and manual GitHub requests at the Tauri boundary. Local history remains available. | [Refresh hooks](../src/lib/gitSync.ts), [GitHub dispatch](../src-tauri/src/workspace_ui.rs) |
| Scheduled tasks | Draft puts text in the current composer. Removed false execution timestamps and next-run predictions. Existing schedules and stored history fields remain intact. Local branch names such as `feature/alerts` stay whole. | [Settings](../src/components/ScheduledTasksSettings.tsx), [editor](../src/components/ScheduledTaskModal.tsx) |
| Task storage | Failed writes keep the editor open. Invalid JSON is protected against overwrite. Name and prompt limits are checked before saving. Storage writes no longer happen inside React state updaters. | [Task storage](../src/lib/scheduledTasks.ts) |

## Remaining work in priority order

1. **Make scheduled execution real.** [The app callback](../src/App.tsx) only changes a draft. The workspace, model, branch and thread destination are saved preferences. Webhook URLs are previews. Build a durable backend queue with per-occurrence IDs, explicit approval rules, cancellation, missed-run handling and a run log. Require explicit activation before any stored definition can execute. Test restart during a run and duplicate delivery before enabling webhooks.
2. **Page around older search hits.** [Initial transcript loading](../src/hooks/useTranscriptPages.ts) now checks the latest page first. An older hit still incurs a second request for all messages. Add a message ID anchor to [the page query](../src-tauri/src/store/transcript.rs), preserve complete turns and allow paging both directions. Test equal timestamps, edited history and switching conversations mid-request.
3. **Fix large-repository coverage.** [Git output capture](../src-tauri/src/workspace_ui.rs) retains 800,000 bytes and returns at most 200,000 characters. Metadata checks sample the first 2,000 records. Later changes can be missed, and the list can appear complete. Return an explicit incomplete flag and hash the whole status stream while retaining bounded display data. The scheduled-task branch picker currently asks for a full diff, stashes, worktrees and identity just to populate branches. Give it a branch-only request.
4. **Complete long-running MCP calls.** [Connector dispatch](../src-tauri/src/connectors.rs) explicitly reports unknown outcome for delegated tasks. Persist server and task IDs and support polling, reconnect and cancellation. Never retry the original operation just because polling failed.
5. **Improve multilingual search.** [Search SQL](../src-tauri/src/store/search.rs) uses SQLite lower() for a final literal check, while the sidebar uses JavaScript case conversion. Add parity tests for accented and non-Latin case pairs, punctuation and short queries before changing the index.
6. **Reduce idle traffic.** [Recovery](../src/hooks/useRunRecovery.ts) checks for runs every five seconds when idle and every 750 ms during recovery. Measure idle IPC, then use change events with a slower fallback and an immediate focus check. Keep approval and completion recovery working in background windows.
7. **Separate large modules by responsibility.** Start with GitHub dispatch in workspace_ui.rs, then chat navigation in App.tsx and turn recovery in chat.rs. Preserve Tauri command names, tool envelopes and replay tests. Moving code alone has no demonstrated runtime benefit.

## Measurements and removal decisions

The existing Linux [transcript benchmark](../src-tauri/src/store/transcript.rs) used separate debug test processes, 4,000 turns and 8 KiB assistant replies. Each mode ran once. The table shows data loading only, excluding IPC and rendering.

| Read | Rows | Elapsed | Process RSS increase |
| --- | ---: | ---: | ---: |
| Full history | 8,000 | 76.14 ms | 71.1 MiB |
| Latest page | 120 | 1.16 ms | 2.35 MiB |

The frontend build occupied about 19 MiB on disk. The App JavaScript chunk was about 553 kB minified. Large visualization chunks ship separately. Measure cold startup and first diagram open independently before dropping a renderer. Add a CI size report for the initial import graph and optional chunks.

- Removed misleading schedule predictions and obsolete relative-run formatting. Kept the underlying task records.
- No clearly unused direct runtime dependency emerged from import tracing. Math rendering is lazy, QuickJS runs in a worker, and [the build script](../scripts/build-genui-prompt.mjs) resolves seven OpenUI profiles by generated name. Removing these apparent orphans would break features or builds.
- The local Rust target directory occupied about 18 GiB and graphify-out about 142 MiB. Both are outside the shipped frontend. They were left untouched. Clearing build caches would cost rebuild time without making the installed app faster.

## Verification boundaries

See the test totals below. The loopback fixtures ran separately. Browser automation, signed-in GitHub and voice, a live comparison model, packaged installers and a long endurance run were outside this pass. Offline mode does not isolate arbitrary shell commands or local MCP processes. Manual Git remote operations retain their existing policy.

- Rust library suite passed 1,145 tests with 24 ignored. A separate run passed 18 loopback recovery and subagent tests. The transcript benchmark passed in both modes.
- Rust library check, TypeScript typecheck, Vite production build and whitespace checks passed. Vite flagged large chunks and a React compiler directive. Vendored GLib emitted warnings.
- One concurrent frontend run interrupted a projectile plot at the [visual runtime](../src/knowledge/visual/runtime.ts) deadline. Both the runtime and transcript test files passed on a single worker. Keep the 80 ms guard and profile slow frames under load before changing it.
- Final frontend rerun without concurrent builds passed 1,120 tests with 8 skipped and zero failures.

## Follow-up implementation, 27 December

- [Scheduler](../src-tauri/src/scheduler.rs) stores active snapshots and run records separately from local drafts. The loopback test posts the same delivery twice and checks the saved response, Ask access and one model request.
- [Message windows](../src-tauri/src/store/transcript.rs) anchor search results by conversation and message ID. Paging uses timestamp and row ID together. A deleted or unrelated anchor raises an error. [Search](../src-tauri/src/store/search.rs) uses Unicode case-insensitive literal matching and character offsets.
- [Workspace Git](../src-tauri/src/workspace_ui.rs) hashes the full status stream and flags incomplete coverage. Display and metadata sampling limits remain in place. Further edits to already modified files beyond the sample may require manual refresh. Branch selection now requests only branch data.
- [Delegated MCP tasks](../src-tauri/src/connectors/tasks.rs) poll the original task ID, respect the parent time budget and route live questions through the existing input scope. If contact is lost, open Settings → Connectors to check or cancel the task. The original tool is never automatically reissued. A recovered result appears in Connectors. It does not silently append to an earlier conversation. The server must retain the task and support retrieval across sessions.
- [Recovery](../src/hooks/useRunRecovery.ts) listens for run registration, completion and window focus. A simulated idle minute produces two scheduled checks after startup, down from twelve. Recovered active turns retain their 750 ms interval. When event delivery is unavailable the original five-second fallback remains.
- GitHub dispatch, conversation loading and registered turn orchestration now have [separate GitHub](../src-tauri/src/workspace_ui/github.rs), [navigation](../src/lib/chatNavigation.ts) and [turn](../src-tauri/src/chat/registered_turn.rs) modules. [The CI bundle check](../scripts/check-bundle.mjs) also reports the ten largest optional JavaScript files.

## Linux desktop verification, 27 December

Ran the Tauri debug executable with a production frontend embedded on a private X11 display. The test used a disposable SQLite profile, a temporary Git project, a loopback model and a local stdio MCP server. Controls were exercised through native accessibility and keyboard events. The model and project were seeded, and the echo tool was selected in the test database. No production accounts were required.

- Created and activated a one-minute task. Verified automatic execution, a manual run, restart persistence, separate Git worktrees, the saved answer opened from run history and pause. The activation prompt now identifies the provider and model ID even if the display label is stale.
- Posted repeated webhook deliveries, checked request counts and verified thread reuse. Invalid origin and empty key returned 400, a competing delivery returned 409 and a revoked URL returned 404 after reactivation. Cancellation stopped a slow run. Killing the app mid-request left an interrupted run with no automatic replay. A new delivery succeeded.
- Connected a local MCP server and approved echo in chat. Checked recovery after a failed status response and after killing the app during polling. Retrieving a completed result and cancelling a working task used the original task ID. Each approval produced exactly one tools/call. The UI now checks cancellation once and removes a confirmed terminal task. Acknowledgement alone leaves the entry available for follow-up.
- Searched a 360-message transcript with identical timestamps. The selected multilingual message was highlighted and both paging controls loaded additional history.
- Passed 1,155 frontend tests with 8 skipped, 1,154 Rust library tests with 25 ignored, and 19 of those ignored tests in a separate loopback run. TypeScript, Vite, the startup bundle budget and the native build passed.

This pass did not cover signed-in providers, browser automation, live GitHub or voice, packaged installations, other operating systems or an endurance run. The timer exercise used an interval. Fixed-time and one-time triggers were not exercised through the desktop UI.
