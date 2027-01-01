# LM Code agent notes

Tauri app: Rust backend in `src-tauri/`, React/TypeScript frontend in `src/`.

## Verification commands

- Rust library suite: `cd src-tauri && cargo test --lib` (current checkpoint:
  1496 passed, 0 failed, 41 ignored)
- Rust check: `cd src-tauri && cargo check --lib`. The pipeline also runs
  `cargo clippy --lib --all-targets -- -D warnings`, which builds the examples.
- Frontend tests: `npx vitest run` (1706 passed, 30 skipped); focused:
  `npx vitest run src/components/ToolControls.test.tsx`
- Typecheck: `npm run typecheck` (`tsc --noEmit`)
- Size of the main window: `npx vite build --manifest && node scripts/check-bundle.mjs`
  (at most 900 KB; code that is not needed to start goes through `lib/onDemand.ts`)
- Windows and macOS: `.github/workflows/cross-platform.yml`. New code has to compile
  there; gate what is only Unix or only Linux, in tests too. On macOS run the Rust
  suite with a resolved temporary folder: `TMPDIR="$(cd "$TMPDIR" && pwd -P)"`.
  Both systems pass (macOS 1481, Windows 1403) and have to stay so.

## Enterprise edition

- `enterprise/` holds the server, the shared policy core, the console and the
  deployment files. `src-tauri/src/enterprise/` enforces policies in the app.
  Architecture: `docs/ENTERPRISE_ARCHITECTURE.md`.
- Server suite: `cd enterprise && cargo test --workspace` and `cargo clippy
  --workspace --all-targets -- -D warnings`. It needs a disposable PostgreSQL:
  set `LMCODE_TEST_DATABASE_URL` to a role with CREATEDB that is not a superuser.
- App and console against a real server: `enterprise/scripts/live-check.sh`.
  Compose installation: `enterprise/scripts/deployment-check.sh`.
- A new way to call a model, run a tool, start an agent, send text to a running
  agent, read a file or export content has to pass the checks in `enterprise/guard.rs`, `model.rs` or
  `agent.rs`. A test fails when a built-in tool has no category.
- Policies are layers. Never merge them, and never let a missing or unreadable
  policy count as "no policy".
- Personal use must stay free of enterprise work: `enterprise::current()`
  returns `None` and nothing else runs.
- Components in `src/enterprise/` are shared by the app and the console. Files
  the console imports must not import `src/lib/api.ts`.

## Environment limitations observed in sandboxed sessions

- TCP socket creation fails with `Operation not permitted`; real HTTP/socket
  fixtures (MCP HTTP transport, provider loopback, A11/A12 fixtures) must run
  on a permitted host. Do not report them as passing here.
- Browser localhost preview was declined by the user; do not bypass it with
  alternate browser/proxy/Playwright routes.

## Conventions

- Tool results use the versioned `lmcode.tool-envelope/1` contract; normalize
  once at model-visible boundaries (`tool_envelope.rs`).
- Tool contracts live in `tool_spec.rs`: a `ToolSpec` carries the name, the
  description, the input schema and an optional output schema. Output
  contracts are enforced at the dispatch boundary; a contract that names an
  unknown tool fails the test suite (`tool_contract_regressions.rs`).
- The frontend's `invoke()` names are checked against the registered Tauri
  commands by a test. A mismatch is a runtime failure no Rust test could
  otherwise see.
- Large results are artifact-captured via `artifacts::bound_tool_result`;
  lifecycle handles (processId, proposalId, stagedTree) must survive bounding.
- MCP interactive input goes through `mcp_input.rs` (typed forms, per-call
  ownership, `resolve_mcp_input` command); detached calls carry no UI
  authority.
- Native provider context (Responses/Claude) persists via `history.rs`
  (`native_tool_rounds`, `model_message_contents`) anchored on tool audit rows;
  text-parsed calls and mixed program+model groups replay canonically.
- Workspace document tools (`workspace_documents.rs`) sniff format from bytes,
  use no-follow scoped opens, and return image data only as artifact-captured
  model image parts.
- Conversation rendering uses shared primitives — `MarkdownView`, `CodeBlock`,
  `DiffView`, `lib/highlight.ts` (highlight.js subset + aliases + LRU cache),
  `lib/ansi.ts` (stateful ANSI parser). Semantic colors live only in
  `tokens.css` (`--cat-*` activity categories, `--syn-*` syntax, `--code-*`,
  `--diff-*`, `--terminal-*`); do not scatter color literals in components.
  Contract and palette notes: `docs/RENDERING.md`.
- Activity row geometry (icon | label | result | arrow) lives only in
  `src/activity.css`, imported last. Do not add row layout to other sheets.
- What a step says comes from `src/lib/toolWords.ts`, for drafts, rows, groups,
  the status line and approvals. A test fails when a built-in tool has no words.
- What a connected agent sends is translated in `src/lib/agentCalls.ts`, and nowhere
  else. Its tests use the exact fields and phrases the agents send. Check a change
  to rows with an agent's format too, not only with LM Code's own tools.
- An agent may be started before its message (`drivers/prepared.rs`). It must never
  receive anything the user typed, and must not start under an organization policy.
- An approval shows a request through `src/lib/approvalPreview.ts`. Put whatever it
  has no readable form for into `rest`, so nothing is approved unseen.
- Git views refresh through `src/lib/gitSync.ts` (`useGitSync`, `useAutoSync`).
  Do not add separate polling to a panel. Background reloads stay silent.
- Interface text calls the saved item a **thread**. "Chat" names only the surface
  ("Add to chat", "Side chat"), and "task" only scheduled, voice and delegated
  work. Code, tables and stored data keep `conversation`. The stored title
  `New conversation` is data (`UNTITLED`); show titles through `historyTitle`.
- A page of a transcript is not always the latest one. While
  `transcript.loadNewer` is set, nothing may act on "the latest turn".
- Bookmarks go through `lib/bookmarks.ts`. Another window may write at any time,
  so never keep a copy of them; read again or subscribe.
- A settings control the search should open is listed in `settings/controls.ts`
  by its label. A test fails when the page renames it.
- Settings pages are built from `settings/ui.tsx` (`SettingsPage`, `SettingsSection`,
  `SettingsRow`) and `components/ui/` (`Switch`, `Select`, `Choice`, `NumberField`,
  `TextField`, `ConfirmButton`, …). A list written with `<option>` uses `OptionSelect`.
  Do not add a native `<select>` or a page layout of its own. Tests pick from these
  lists with `src/test/choose.ts`. A value saves when it changes; there is no Save button.
- `SettingsRouter` keeps the last page until the next one is ready. Read `shows` in
  `components/Section.tsx` before changing that.
- A setting that is saved has to do something. Before adding one, find the place that
  reads it.
- Every time and date in the app is written by `lib/clock.ts`, so one setting changes all.
- Commands and their keys are listed in `lib/keybindings.ts`. A component offers one with
  `useCommands`. Do not add `keydown` listeners for shortcuts.
- A provider test in the editor uses the draft (`draft_connection`). A saved key
  is only used for the URL and API format it was saved for.
- Native smoke scripts choose tools through `scripts/smoke-tools.mjs`. A test
  fails when a script looks for a class the app no longer renders.
- A palette command that cannot run gives its reason in `disabled`
  (`lib/paletteCommands.ts`). Trashed threads and side chats never appear there.
- Search text comes from `message_text()` (`store/search.rs`). Attachment data
  must never reach the index.
- A connected agent first gets the turns its session has not seen
  (`provider_hub/handoff.rs`), then the message. Nothing else is added, the stored
  message stays as typed, and the turn records `context_handoff`. Mark turns as
  seen only when the message arrived. Guide: `docs/AGENTS_AND_CONTEXT.md`.
- Tasks for another agent or model run in a thread of their own (`delegation.rs`),
  through the ordinary turn. They never get more access than the parent, do not use
  its response slots, and stay out of the sidebar (`TaskMeta.parentThread`).
  `subagents.rs` is for children on the parent's own API model.
- Private model context (`lmcode_origin`) is replayed only to the model that wrote it.
- Connected agents receive the user's message verbatim. LM Code's own commands,
  skills, connectors and prompts belong to the API harness only.
- What a connected agent offers after `/` and `$` comes from the agent itself
  (`provider_hub/commands.rs`, `list_commands` in its driver), never from a fixed
  list or a folder scan. List only what works when sent as a message. ACP agents
  are asked through the prepared session, so a menu never starts a second one.
- Agents that differ only in how they start are rows in `drivers/cli_agents.rs`. A
  probe never opens a browser and never downloads a program the user did not add.
  Registry entries (`provider_hub/acp_registry.rs`) are untrusted input. Guide:
  `docs/CONNECTED_AGENTS.md`.
- Repository hosts other than GitHub, and Linear and Jira, live in
  `workspace_ui/forge/` and answer in the same shape as `github.rs`. The interface
  asks `can` (`useHostInfo`) what a host supports, never its name. A saved token
  goes only to its own server. Guide: `docs/SOURCE_CONTROL_HOSTS.md`.
- Local search (`src-tauri/src/retrieval/`) never shares by default. Code
  search, ranked facts, summaries and notes reach a model only through
  `retrieval/sharing.rs`, per project and provider endpoint. Connected notes
  folders are not workspace roots. Guide: `docs/LOCAL_CODE_SEARCH.md`.
- A turn nobody composed in the window (a scheduled task, a delegated task, a paired
  device, the voice agent) passes no tools, and `send_message` then takes those saved
  with its thread. A thread made outside the window gets `Store::new_thread_tools`.
- `scheduler.rs` keeps the tasks, their runs and webhook deliveries in the database. Text
  from a request reaches a prompt only through `webhook.rs`, which marks it as data.
  Guide: `docs/SCHEDULED_TASKS.md`.
- `sharing.rs` answers paired devices. Every call goes through `entry()` and `may()`, and a
  new one needs a scope. The page is `src/device/`: it is built on its own, imports only
  code that runs in a plain browser, and shows text as text. Guide: `docs/SHARING.md`.
- An app's key (`sharing/apps.rs`) opens only `/mcp`. It may read or write, never approve. Keep it so.
- A guest link (`sharing.rs`) is for one thread. What a guest suggests waits for the user and
  is never sent by itself.
- `tunnels.rs` uses the user's own `ssh`. The host is checked and follows `--`, and it runs
  through `execution::managed_spawn`, so nothing outlives the app.
- `telemetry.rs` sends numbers about answers to a receiver the person entered. Never add text,
  names, paths, IDs of threads or error messages to it, and keep it off by default.
- `devices.rs` uses the person's own `adb` and `simctl`, and only while the Device panel is open.
  Everything typed is quoted for the shell of the phone. The tools of API models (`device_tools.rs`)
  are the source `__device`, off by default, and go through `Executor::call`.
- `lmcode://` addresses (`prompt_links.rs`, `lib/promptLink.ts`) are untrusted. They may only
  fill the composer after the person saw the text. Never let one send, or change a setting.
- Stacks are read from the branch names of open pull requests (`lib/pullStack.ts`), so they work
  on every host. Skip branches of forks. Changing a base branch needs the ability `changeBase`.
- Programs start with an empty environment plus `execution::SYSTEM_ENV`. Add what a system
  needs there, and nothing that can hold a key.
- `command_line.rs` splits shell lines for permission rules. An allow rule needs every
  command of a line to match; an ask or deny rule needs one. Do not match whole lines again.
- A key may be an `op://` reference (`secret_refs.rs`). Read it through `Vault::open`.
- Page answers (`browser_pick.rs`) are untrusted: pass on known fields only, and cut them.
- `environment::adopt()` sets `PATH` before any thread exists. Nothing may run before it.
  Guide: `docs/ENVIRONMENTS.md`.
- `inspector_browser.rs` knows nothing of the rest of the crate, because an example
  includes it as a file. Profiles are in `browser_profiles.rs`. Guide: `docs/BROWSER.md`.
- A guard must never be skipped quietly. Hooks that cannot be read, or cannot run in a
  moved folder, refuse the call. Rules hold for a folder under every name it has.
- A project folder is stored resolved. Use `dunce::canonicalize`, never the one of `std`: on
  Windows that answers `\\?\C:\…`, which Git refuses. Data folders may be behind a link.
- A thread window (`thread_windows.rs`, `src/lib/threadWindow.ts`) shows one
  conversation. App-wide work (saved workspace, settings, quitting, voice, pull
  request watches) stays in the main window. A thread is open for editing in one
  window at a time, because drafts and queues share `localStorage`.
- Project media goes through `src-tauri/src/media.rs`. FFmpeg gets fixed arguments, only
  files that `locate` accepted, and `-protocol_whitelist file,pipe`. An export writes
  a new file through `write_new` and never replaces one. Do not send whole recordings
  through the bridge; players stream from `media_open`. Guide: `docs/MEDIA.md`.
- A result field the interface reads must be camelCase. An enum with named fields needs
  `rename_all_fields` as well as `rename_all`; without it every picture failed to open.
- A thread uses a connected MCP server as a source by its ID. Servers added by address
  have IDs starting with `custom-` (`remote_mcp_config.rs`), local ones with `local-`.
  Pictures from a server become artifacts in `capture_connector_images`.
- Pasted server settings are read only in `src/lib/mcpImport.ts`. The person sees the
  command before it starts, and a failed first connection leaves nothing saved.
- Only the user adds repositories to a thread (`repositories.rs`). Its tools
  expand into ordinary workspace calls, which rules and policies check per
  repository. Do not add a path around that expansion.
- The working tree intentionally contains uncommitted work; do not reset,
  stash, or clean it.

## Removed homepage control — do not restore

- The user explicitly removed the response-presentation selector on 21 October
  2026 (the `Default (auto)` / Auto / Text / Visual dropdown). Do not implement
  this selector, an equivalent response-mode control, or per-conversation mode
  editing in the homepage or chat composer unless the user explicitly requests
  it again. This is a product decision, not missing functionality.
- Response presentation is configured in Settings only. The chat's presentation
  hook is read-only for context preflight; do not add mode overrides to submission.
- Older audits, plans, benchmark logs and screenshots describing the removed
  selector are historical evidence, not instructions to restore it. This rule
  supersedes their composer-mode requirements.

## Removed streaming "Writing" indicator — do not restore

- The user explicitly removed the inline `• Writing` streaming indicator below
  generating assistant text (`response-streaming-indicator` /
  `showStreamingIndicator` in `MarkdownView`) on 17 December 2026. Once answer
  text is visibly streaming on screen, do not render a `Writing` status row or
  dot indicator beneath it.
- Keep live status indicators for non-text phases only (such as tool execution
  and pre-text waiting). Do not re-add a text-streaming `Writing` indicator
  during future migrations or UI refactors unless the user explicitly asks for
  it again.

## Removed "Response details" panel — do not restore

- The user explicitly removed the expandable `Response details` panel below
  assistant replies (`ResponseMetrics` / `.response-metrics`: rates, token
  counts and timings) on 30 December 2026 because it cluttered the chat. Do not
  add it, or an equivalent per-message metrics display, to the chat or the side
  chat unless the user explicitly asks for it again.
- Response metrics are still recorded and stored with each message
  (`message.metrics`). Only the display was removed; keep the recording.
- Older plans and reports that describe the panel are historical evidence, not
  instructions to restore it.
