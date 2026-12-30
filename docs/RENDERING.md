# Conversation rendering

How LM Code renders model output, tool activity, terminal output, code and
file changes. Rendering stays in the frontend, with optional Rust journal
notifications supplying lightweight invalidation. Provider and harness boundaries
stay unchanged, and live events and persisted history share the same components.

## Layers

| Layer | Files | Job |
|---|---|---|
| Semantic tokens | `src/tokens.css` | Activity, syntax, code-surface, diff and terminal colors for both themes. |
| Parsers | `src/lib/highlight.ts`, `src/lib/ansi.ts`, `src/lib/markdownBlocks.ts` | highlight.js wrapper with aliases + LRU cache; stateful ANSI-to-spans parser; conservative Markdown block boundaries. |
| Shared primitives | `src/components/CodeBlock.tsx`, `DiffView.tsx`, `MarkdownView.tsx` | One code frame, one diff renderer, one Markdown renderer. |
| Surfaces | `Chat.tsx`, `ActivityTimeline.tsx`, `CommandRunCard.tsx`, `FileResult.tsx`, `ArtifactViewer.tsx`, `WorkSummary.tsx` | Map structured records to the primitives. |

## Two color axes

Activity **category** and execution **status** are separate axes. In the work log
the icon's shape says the category and its color stays neutral. Only a step that
needs attention changes hue: `--error` when it failed, `--warn` while it waits
for approval. The category colors below remain for syntax labels, badges,
avatars and generated charts.

Category (`--cat-*` foreground, `--cat-*-soft` tint, `--cat-*-border`):

| Category | Token | Hue |
|---|---|---|
| Exposed reasoning | `--cat-reasoning` | violet |
| Commands / code execution | `--cat-command` | blue |
| Web search and browsing | `--cat-web` | cyan |
| File reads / exploration | `--cat-read` | muted teal |
| File edits | `--cat-edit` | amber |
| Generic / MCP tools | `--cat-tool` | slate |

Status reuses the existing `--accent` (success/finished), `--warn`
(awaiting approval) and `--error` (failed/denied) tokens; interrupted runs
use a neutral badge labelled "Stopped · outcome unknown". Categories pick up
icons via `TraceIcon`/`toolKindOf` and words via `describeTool` in
`lib/toolWords.ts`.

All `--cat-*` foregrounds measure ≥ 4.5:1 against their `--*-soft`
backgrounds and the message surface in both themes (light: violet 6.22, blue
6.21, cyan 5.21, teal 4.82, amber 5.64, slate 5.25; dark values are the
pastel variants in `tokens.css`). Color is always paired with an icon and a
text label.

## Code rendering

`src/lib/highlight.ts` registers a fixed highlight.js grammar subset
(typescript, javascript, rust, python, bash, json, xml, css, yaml, sql,
markdown, diff, ini, plaintext, c, cpp, csharp, java, go, kotlin, swift,
ruby, php, dockerfile, makefile, powershell) and resolves common aliases
(`ts`, `tsx`, `py`, `sh`, `yml`, `md`, `patch`, `html` → xml, `toml` → ini,
`c++` → cpp, `cs` → csharp). Auto-detection is never used, which keeps streaming highlighting
bounded. `languageFromPath` infers a grammar for file reads and artifacts.

`highlightCode` returns escaped markup: grammar output is escaped by
highlight.js, the fallback path is escaped in `escapeHtml`, and both feed
`dangerouslySetInnerHTML` only after escaping. Results are memoized in a
160-entry LRU so completed blocks are not re-highlighted on each streamed
token. Blocks over 100 000 chars skip highlighting (`truncated` flag shows a
"plain" note); blocks over 2 000 chars that are still `streaming` defer
highlighting to the completed render.

`CodeBlock` is the single frame: language label, wrap toggle (only when a
line exceeds ~120 chars), copy button (always copies the exact source, never
the markup) and optional actions such as Canvas. Syntax colors come from
`--syn-*` tokens; the frame from `--code-bg/-fg/-border/-header-bg`.

## Markdown

`MarkdownView` is the one renderer for assistant prose, user messages and
exposed reasoning. It keeps `react-markdown` + `remark-gfm` + the citation
plugin; code fences map to `CodeBlock` and `openui` fences keep the lazy
`GenUiBlock`. Unclosed fences from a still-streaming block already parse as
code to end of input, so incomplete Markdown needs no rewriting. Tables are
wrapped in a horizontal scroller so narrow windows do not overflow.

`MarkdownBlockBuffer` uses the existing `mdast-util-from-markdown` dependency
only to find conservative blank-line block boundaries. Rendering still uses
memoized blocks through the canonical ReactMarkdown pipeline. A safe prefix can
be reused while the two trailing AST nodes remain mutable for continuations,
lists and setext headings. Source-offset keys preserve component identity.
No block ends inside a formula: `mathMarkdown` reports where each one sits, and an
unfinished formula holds back only the text after it. Link and footnote
definitions, including multiline or escaped labels, fall back to whole-document
rendering because they change earlier text. Source replacement resets the buffer.
Generic first/last block margins and streaming-caret placement preserve the
existing prose and user-message bubble rhythm across block wrappers.

Visual-answer prose uses this same renderer, with its existing evidence-only
link policy and image restrictions. Malformed citation metadata falls back to
plain answer text. Table scrollers and code viewports are keyboard focusable.

Math uses `remark-math` and `rehype-katex`, with bundled KaTeX styles/fonts,
untrusted commands disabled, and expansion/size limits. Inline math supports
`$…$`, `$$…$$`, and `\(…\)`; display math supports standalone `$$…$$`, `\[…\]`,
and bare KaTeX `\begin{…}…\end{…}` environments. Currency such as `$5 and $10`
or `$5-$10` stays literal via currency-safe single-dollar rules.
`mathMarkdown.ts` normalizes LaTeX delimiters only outside Markdown code,
HTML tags, links and images; unclosed fences and copied source remain unchanged.

`responses.css` carries answer typography, responsive tables, larger image
previews and streaming-marker placement. Default answer text is 16px; saved
appearance preferences still govern font, size, width and density. Code frames
use `--code-*` in desktop overrides as well as shared primitives.

## Appearance and thinking

Settings → Appearance previews the same `ThinkingIndicator` and `CodeBlock`
used in chat. The default flowing ribbon uses the active accent and animation speed.
Reduced motion keeps it still. Hidden and offscreen indicators pause
together through `pauseHiddenMotion`. The sidebar keeps its own running
indicator unless the user chooses Match Chat.

Paper is the default finish. Glossy adds reflections to controls and panels
while keeping code surfaces solid. Syntax palettes use the resolved light or
dark theme. Per-theme color edits take precedence over presets and workspace
tint. CodeMirror and highlight.js share the syntax colors, keyword weight and
comment style. The editor, chat code blocks and terminal share the code font
and size.

## Terminal output

`src/lib/ansi.ts` parses output into per-line styled spans. It:

- applies SGR colors and bold/dim/italic/underline, with all resets;
- carries SGR state across line boundaries (a color set mid-line persists
  until reset);
- collapses `\r` progress rewrites to the final segment and applies `\x08`;
- strips non-SGR sequences — CSI cursor/erase/private modes (incl. `?25l`),
  OSC hyperlinks/titles, charset and two-byte escapes;
- buffers incomplete escape sequences across live chunks and omits unfinished
  sequences from displayed output;
- preserves tabs, removes other control bytes.

ANSI colors resolve through `--terminal-*` tokens tuned per theme, so output
stays readable on both surfaces.

`AnsiStreamParser` is the shared incremental parser for live and accumulated
output. Each channel owns its parser state. `AccumulatedAnsiParser` feeds only
new bytes when source grows and resets when source is replaced or replayed;
completed line objects retain their identities. `parseAnsi` uses the same core
for one-shot history parsing.

`CommandRunCard` renders stdout and stderr as separate labelled channels
(stderr is a channel, not a failure — status comes from the envelope:
`status`, `isError`, `exitCode`, `decision`). The viewport is bounded and
scrollable: while running it follows output only when the user is at the
bottom, and a "Jump to latest" pill appears after scrolling up. Shell
commands and `run_code` inputs are syntax highlighted; structured results
open in a highlighted JSON result tab; diffs use the shared `DiffView`.
`_artifactId`/`_originalBytes`/`_truncated` markers keep the artifact
inspect affordance.

Folded output shows at most 30 lines; streamed output follows the latest tail
while following is active. Expanded channels expose up to 500 lines per page
with Previous/Next controls and source line numbers. Browsing pauses following;
Copy retains the full source rather than just the visible page. stdout and
stderr remain independent channels.

Completed command details mount on first inspection and retain local state
afterward. ANSI parsing runs only when the terminal tab is expanded, so collapsed
or nonterminal channels do not process output merely because a row rerenders.

## Diffs and file results

`DiffView` (`DiffLines` + `diffCounts`) is shared by `CommandRunCard`'s diff
tab and `WorkSummary`'s file-change review. Added/deleted/hunk lines use the
`--diff-*` tokens. Hunk rows carry old/new source coordinates; additions and
deletions keep their literal markers and use path-inferred syntax highlighting
within the existing size limit. `FileResult` shows path, total lines, SHA-256, a copy
action, highlighted content from `languageFromPath`, and raw request/result
under nested details. File reads arrive with `N: ` prefixes; `lib/numberedText.ts`
moves those numbers into the gutter, so highlighting and Copy see only the file.

Unchanged-context runs longer than eight lines keep three lines at each edge
and fold the middle behind a labelled Show/Collapse toggle. Expanding retains
old/new source coordinates, and the toggle keeps its DOM identity so keyboard
focus survives the change. File contents and raw request/result details defer
mounting until first inspection, then retain state across closing and reopening.

## Streaming behaviour

- `MessageBody`/`MarkdownView` are memoized; `highlightCode` caches, so
  historical blocks do not re-highlight per token.
- Markdown element component identities are stable across updates and the
  live-to-complete transition, preserving code wrap and disclosure state.
  `ArtifactViewer` uses `MarkdownView` for Markdown previews as well.
- `src/lib/toolOutput.ts` holds transient stdout/stderr buffers with subscriptions
  scoped to one conversation/tool. Output notifications batch at 32ms; chunk
  delivery avoids rewriting the message array and parsing/serializing tool JSON.
  Lifecycle metadata still updates immediately. Completed messages and persisted
  journals remain authoritative; transient buffers are cleared at turn cleanup.
- `ActivityTimeline` gives each round's reasoning its own row; expansion
  state survives streaming and live→persisted replays. The recorded duration
  wins. Until the journal has one, the time measured on screen stands in.
- WeakMap caches reuse parsed immutable tool records and normalized replay rows.
  Matching uses run identity or call timestamp intervals to keep reused provider
  call IDs from crossing runs; duplicate journal delivery keeps row order.
- Models send text in bursts, some of them half a paragraph at a time.
  `useFlow` (`lib/flow.ts`) spreads each burst over the time until the next one
  is due and stops only between words. It decides what is painted, never what is
  stored: ordering, notes and the journal always work with the whole text. What
  is left when a run ends is shown within a quarter of a second.
- `settleMarkdown` (`lib/liveMarkdown.ts`) gives text whose end is missing the
  form it is about to have. Open emphasis is closed, a link shows its words until
  its address is complete, and a marker without content waits. Finished text is
  always rendered as it was written.
- While a run is live the thread glides to its end (`lib/glide.ts`). Every
  position the glide writes is reported to the code that decides whether the
  reader scrolled. A position it did not write ends the glide.
- Terminal follow/auto-scroll honors scroll-up intent; disclosures are
  native `<details>` elements preserving their open state.
- While a turn streams, the message array changes on every token but finished
  tool rows do not. `useStableList` returns the previous array while its items
  are the same objects, so work derived from tools does not run per token. Pass
  callbacks that identify a row by argument rather than one closure per row.
- Chat observes content resizing while following. Scrolling up or opening a
  disclosure pauses following for reading; Latest resumes it and stays available
  after generation completes. A conversation change resets following.
- Only the reader ends following. WebKit can lay the page out halfway through
  replacing a row, clamp the scroll position to the shorter page and report that
  as a scroll. `.transcript-floor` holds the last measured height so this cannot
  happen. Anything that changes how rows are mounted should be tried in the
  native app with a second message in the same thread.

## Journal delivery

Rust may emit `lmcode://session-activity` after a journal append succeeds.
Its payload contains only `conversationId` and the committed `seq` cursor,
without duplicating model/tool payloads. `api.onSessionActivity` filters by
conversation and triggers the existing cursor loader; the journal remains the
authority. Subscription precedes recovery loading, and cursor reads merge and
deduplicate events in sequence. Polling remains for missed notifications and
older binaries. Teardown handles a listener registration resolving after the
conversation has changed; the teardown race has a regression test.

## Accessibility and safety

- AA contrast verified for category/syntax/diff foreground pairs (4.5:1);
  meaningful graphics pair color with icons and labels.
- Keyboard-focusable disclosures, named buttons (`Copy code block`, `Jump to
  latest output`, `Wrap long lines`), thin `--focus-border` indicator,
  reduced-motion respected via existing `prefers-reduced-motion` rules.
- Model/tool output is untrusted: Markdown renders via react-markdown (no
  raw HTML), code markup is escaped, source URLs pass `safeSourceUrl`,
  generated HTML/SVG is shown literally and never executed for display.
- Terminal DOM is bounded by the 30-line fold or 500-line channel page; code
  viewports remain scrollable. Exploration groups preserve their individual
  rows without a second nested scroll cap. Large backend results retain the
  existing artifact capture and inspection contract.

## Dependencies

highlight.js was already installed; the implementation uses
`highlight.js/lib/core` with the 26 grammars above
(no runtime theme CSS — colors come from `--syn-*` tokens). Shiki was
not adopted: it would add a dual-theme engine and WASM/grammar payload to
duplicate what the token system already provides. Math adds `remark-math`,
`rehype-katex`, `katex` and a direct `mdast-util-from-markdown` dependency.
Scoped package overrides keep both math plugins on the direct patched KaTeX
version instead of their older transitive version.
The 22 October incremental-rendering follow-up reuses these dependencies and
adds none.

## Tests

- `src/components/MarkdownView.test.tsx` — mixed rich answers, equations,
  incomplete streaming content, corrupt citations, literal HTML and visual
  grounding restrictions.
- `src/lib/mathMarkdown.test.ts` — model delimiters and protected source ranges.

- `src/lib/ansi.test.ts` — SGR/attributes, resets, cross-line state, `\r`,
  `\x08`, split-truncated and unsupported sequences.
- `src/lib/highlight.test.ts` — aliases, path inference, fallback escaping,
  size cap, memoization.
- `src/components/CodeBlock.test.tsx` — frame, highlighted spans, exact
  copy, wrap toggle, streaming deferral.
- `src/components/CommandRunCard.test.tsx` — status badges, exit codes,
  stderr channel, ANSI stripping/following, diff/code/result tabs, artifacts.
- `src/components/MixedConversation.test.tsx` — deterministic mixed
  conversation fixture (prose, reasoning, ok/failed commands, code, search,
  file read, diff, artifact, unknown tool) plus malformed/legacy payloads,
  interrupted runs and unfinished fences.

## Inline work log — 21 October 2026

The Codex screenshot references supersede the earlier answer-first card layout.
Completed activity uses neutral, borderless disclosure rows with action labels.
The 22 October refinement groups only adjacent successful reads, searches and
exploration, collapsed by default and inspectable afterward. Commands and edits
to different files retain separate chronological rows, as do pending approvals,
failures, cancellations and unknown outcomes. Since 30 December a step joins its
group when it starts, not when it ends. Detailed code, terminal output,
artifacts and raw results retain their shared renderers and semantic colors.

When non-final `model_response` events exactly match the saved answer prefix,
`ActivityTimeline` interleaves commentary and tool groups in journal sequence.
Unmatched or older journals preserve the whole answer without replaying extra
text. Opening a conversation reads history back to the start of its
oldest loaded turn (at most 16 pages); a turn with a missing start would
otherwise show its progress notes glued to the answer. Backward pages fold a
finished item's deltas into its `item.completed` payload as `text`. Visual answers retain their complete presentation record. Commentary
fragments do not duplicate the final answer's presentation or metrics.

The work line shows recorded duration and step count: above the answer when the
work folds behind it, below the steps when a stopped turn has no answer.
`WorkSummary` adds one edited-files panel after the answer, then at most one
notice for unfinished work. `lib/friendlyError.ts` owns the wording of stored
errors and keeps instructions written for the model out of that notice.
The edited-files panel stays visible while the work is folded, grouping repeated edits by path. Counts sum recorded diffs (rather than
claiming a Git net change). View changes exposes each recorded diff; file rows
can also expand individually, and the list can collapse. No undo action is shown
without a corresponding supported operation. The compact summary uses shared
diff foreground tokens in both themes.

Verification: focused conversation tests, the frontend suite, TypeScript and a
production build. Computer-use inventory exposed no native LM Code window;
localhost browser preview remains excluded by repository instructions. Exact
pixel matching and native runtime appearance are therefore unverified.

## Refinement evidence — 22 October 2026

The existing visual system and 744px reading width are retained; this extension
adds no packages or palette/theme changes. The work summary uses a smaller icon,
tighter file rows and compact totals, keeping full paths and recorded-diff counts.
The mechanical detector returned `[]`. Review disposition: **ship at CODE-ONLY
scope** after fixing the Latest-after-completion regression, without visual
approval. No new screenshots, native/browser inspection or zoom/accessibility
visual acceptance are available; localhost preview remains prohibited. Synthetic
parser checks do not establish overall UI performance or model latency. Final
test outcomes and implementation measurements belong to the implementation
report rather than an inferred visual acceptance here.

The follow-up adds incremental Markdown boundaries, deferred inspected details,
unchanged diff context folding, replay caches and optional committed-journal
notifications. The reviewer accepted the final fixes at CODE-ONLY scope and the
detector again returned `[]`. Screenshots and native interaction approval remain
unavailable. Exact measurements, test failures and build outcomes are recorded
separately in the implementation report; earlier pinned source references remain
evidence for their initial-pass scope.


## November 8 response follow-up

`lib/toolActivity.ts` owns immutable tool record parsing, operation IDs, native
alias categories and changed-file normalization. A live operation is identified
by conversation, run, step and call, rather than call ID alone. Timeline replay
merges journal operations with unmatched durable messages. Process polling pages
join the launch's row and use owned native process commands; returning a process
handle is not completion of that process.

`useAnswerEvidence` supplies the same hydrated sources to inline Markdown
citations, research context and the source list. Ambiguous citation IDs are
excluded from the inline map. Full source links remain available.

Failed rows also stay collapsed and state the reason under the label; only a
pending approval opens on its own. A single edit opens straight to its diff.
Row geometry has one owner, `src/activity.css`.
Completed successful command rows default to collapsed unless opened deliberately.
Reasoning Markdown and file diffs mount on
inspection; inspected disclosure state survives later updates. Response colors
continue to use `tokens.css`; activity color and outcome remain separate axes.

See [implementation and acceptance evidence](INFERENCE_AND_RESPONSE_FIX_RESULTS_2026-11-08.md).

## Rows, wording and motion

- `lib/fileChange.ts` owns every verb for a file change. A row, a group and the
  summary must agree on created, edited, written, deleted, moved or copied. Use
  "written" when the agent does not report whether the file already existed.
- `lib/toolWords.ts` owns the words of every other step: asked, running and
  finished, with its target. Drafts, live rows, saved rows, groups, the status
  line and approvals all read them, so a step keeps its wording from start to
  finish. A test fails when a built-in tool has no words. `lib/shellCommand.ts`
  unwraps shells and recognizes commands that only look at files, and
  `lib/toolResult.ts` says what a result amounts to.
- `ActivityRow` draws the one line all steps share. A step without a result yet
  is the same row with a light passing over it. A file being written also
  shows how many lines have arrived. The backend counts them as fragments
  stream in (`tool_calls.rs`) and records a count alone at most once a second
  (`turn_items.rs`). History pages keep only the last update of a finished draft.
- Every step has an arrow and opens from the moment it is announced. Before there
  is a result it shows the request: a prompt that waits for output, the change an
  edit asks for, or the text written so far. The arrow stands directly after the
  visible words. Whatever appears on hover comes after it.
- `LivePane` stands under the newest row and shows what that step is producing: a
  thought, the text of a file, the last lines of a command. It appears only once a
  step has lasted a moment, and folds away when its row can say what came of it.
  Opening the row replaces it. It is hidden from screen readers, because the row
  and the status line already speak.
- The text of a call that is still being written is collected in
  `written_text.rs` and sent to the open window only. It is never journaled and
  never read as an argument.
- Connected agents that speak ACP describe a call with a sentence and report its
  result as text. `lib/agentCalls.ts` turns both into the form LM Code's own tools
  have, in `toolRecord`, before anything else reads them. Add an agent's wording
  there and not in a row, or groups, counts and failures will disagree with it.
- An agent's own checklist (`lib/planSteps.ts`) drives the plan card while the
  agent works. Its updates get no rows, like LM Code's own plan tools.
- `lib/activityFeed.ts` orders notes, thoughts and steps, then groups them. Looks
  at files, searches and folders share a row, and so do edits to one file. A
  group only gains steps, so rows never regroup while a run continues. A long
  stretch folds its older rows, but never a failed, running or opened one.
- Text and calls travel separately, and text is sent in batches. `messageStream.ts`
  records how much text stood before each call, so a sentence stays above the
  call it introduced and is never cut in two.
- `LiveStatus` speaks only when no row on screen says that the run is busy. Its
  height is always reserved. It never captions answer text that is arriving.
- An answer the run takes back (`replaceDraft`) folds away instead of vanishing.
- `lib/onDemand.ts` loads code when it is needed and draws it in the same frame
  once it is there. A plain `lazy` holds its fallback for 300 ms even then.
- `Disclosure` is a `<details>` that animates its height when the user clicks
  it. While closing it stays `open` with `data-closing`; code that asks whether
  a row is open must check both. Lists that stay mounted use `.activity-fold`.
- `Presence` lets a card grow into the page and fold out of it. What was there
  from the start does not move.
- Script-driven motion asks `canAnimate()` in `lib/motion.ts`. CSS motion is
  already switched off globally in `appearance.css` for the in-app setting.
- Turns are remounted while scrolling, so entrance animations are limited to
  `.conversation-turn[data-latest=true]`.
- The side chat gives each turn to the same `ActivityTimeline`, inside
  `.chat-transcript` for the row design and with a smaller `--chat-font-size`.

## The wait for a connected agent

An agent is a program that starts anew for every message, and an ACP agent takes
seconds to sign in, load its tools and reopen the session. `useAgentPreparation`
asks for that start while the message is being typed, and
`provider_hub/drivers/prepared.rs` keeps the one started agent until the turn
takes it over.

- Nothing that was typed is involved, not even its length.
- The waiting session serves only the turn that would have started exactly the
  same one: account, folder, access mode, saved session and sign-in.
- Without a message it is closed after two minutes. A new session is closed
  through the protocol first, so no empty thread stays with the agent.
- Where an organization's rules apply, nothing starts before the message is checked.

The status line says "Starting …" until the agent has the message, and only then
that it is thinking. After a few seconds of silence it adds who it is waiting for.
Text an agent sends is held back for at most 34 ms (`Turn::flush_deadline`). A new
read loop for an agent has to wait for that deadline as well.

## Permission requests

`lib/approvalPreview.ts` turns a request into the thing being decided: a diff, a
new file, a command, a plan. Edits quote whole passages to change one line, so
`lib/lineDiff.ts` finds the lines that differ. Whatever has no readable form goes
into `rest` and is listed, so nothing is allowed without having been shown. The
exact arguments stay under Full request, which the smoke scripts read.

Only LM Code's own tools and connected agents get this treatment. A tool on a
server may be called `write_file` and do anything, so it is shown as a call to
that server with the arguments it would be sent.

The dialog takes the focus itself. It can open while someone is typing a
follow-up, and a key meant for the composer must not press a button.

## Settings pages and panel tabs

- `Section` wraps each settings page and panel tab. A render error stays inside
  it, and a page that is still loading says so after a short delay.
- A page that edits a saved list must not show a failed read as an empty list,
  because saving would replace the entries it could not show. Keep the list
  `null` and render `SettingsLoadError`.
- App data reloads after every finished turn and passes new but equal objects.
  Forms with a draft must follow field values, not object identity.

## Menus, settled threads, settings tabs and charts

- Sidebar menus render in `document.body`. Rows use containment, which clips
  and re-anchors `position: fixed` children, so a menu inside a row is invisible.
- Settling is `TaskMeta.settledAt`; the rules live in `lib/settledThreads.ts`.
  Later activity reopens a thread. Running, unread, pending and open threads
  never settle automatically.
- Related settings pages share one navigation entry: give the page a `parent`
  in `settings/registry.ts` and it becomes a tab. Search still lists every page.
- Usage chart colors are `--chart-1` to `--chart-4` and `--chart-other`, assigned
  by all-time activity so a filter never repaints a model. Re-validate contrast
  and color-blind separation before changing them.
