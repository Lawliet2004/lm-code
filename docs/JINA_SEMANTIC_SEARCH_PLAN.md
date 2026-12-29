# CPU-only semantic search and project memory for LM Code

**Implemented on Linux, with open release gates · 27 December 2026**

The [desktop search guide](LOCAL_CODE_SEARCH.md) and [Linux CPU benchmark](benchmarks/JINA_CPU_2026-12-27.md) describe what was built and measured. All five milestones are in the tree. The text below is the original design.

Differences from the design:

- The code tool is registered with the harness tools, because their output contracts are enforced there.
- Milestone D asked for the existing `memory_recall` preset gate. Standard, the default for new chats, is not in that gate, so there the per-provider choice allows ranked facts and summaries.
- When a query vector is late, facts are ranked by words instead of by date.
- Summaries are written by the user. There is no generated draft.

Open gates: paired runs with a real model, coding model throughput, Windows, macOS and packaged builds have not been tested. A scripted agent used 31% fewer input tokens at the median on code questions. Sharing stays off by default until they are.

Ship local code search first. Measure whether it helps people and agents find the right implementation with fewer reads. Then use the same indexer for saved facts, approved session summaries and optional Markdown folders. Obsidian users can point it at a project folder in a vault.

The first usable release is a search box in the desktop app. The first agent release adds an on-demand search tool for LM Code's API harness. Automatic retrieval of code on every turn is outside this plan. A user can use local search without sharing any result with a model.

### Delivery order

| Milestone | Depends on | Demonstration before moving on |
| --- | --- | --- |
| A · CPU prototype | None | Run the pinned graph offline, compare reference outputs and measure CPU, RAM and VRAM. |
| B · Local search | A | Find the right Rust or TypeScript function from a description, edit it and see fresh results. |
| C · API tool | B | Complete a coding task with fewer input tokens while preserving successful edits and tests. |
| D · Memory | B and the shared context fitting work in C | Recall an old decision, retire it and verify that it disappears from new recall. |
| E · Markdown folders | B and the shared context fitting work in C | Find a note without Obsidian installed, then disconnect the folder and verify that access ends. |

D and E can proceed independently once context fitting is available. The code tool's performance gate applies only to agent code search.

## 1. Product boundaries

| Surface | What changes | What stays intact |
| --- | --- | --- |
| Workspace | Add “Search by meaning” with file and line navigation. | Filename filtering, mentions, literal search, regex, globs, outlines and precise reads. |
| API harness | Offer a read-only code tool when the project, provider and conversation allow it. Optionally rank saved memories on each turn. | Tool approvals, context checks, artifacts, native history and recovery. |
| Connected CLI agents | Users can search in LM Code and manually choose what to share. | Send the user's message verbatim. No injected notes, tool schemas, retrieval hints or modified instructions. |
| Project memory | Rank existing facts, let users pin or retire them, and save reviewed summaries with provenance. | Existing facts and the current recall path when semantic features are off. Project instructions always retain their own path. |
| Markdown and Obsidian | Search explicitly selected folders by heading and open the source. Add reviewed exports later. | No dependency on Obsidian, plugins, cloud sync or an open vault. No automatic writes. |

**Defaults.** All new features start off. Installing weights authorizes no scan. Indexing authorizes no provider access. An enabled index stays on this device. Model-visible snippets can leave the device through a configured API endpoint and can persist in chat history, audit events and artifacts. Explain this before enabling sharing. A local embedding model alone does not make a chat private.

### Current implementation to build on

- [Workspace search](../src-tauri/src/workspace_search.rs) walks capability handles, applies path restrictions, and bounds traversal and results. [Workspace tools](../src-tauri/src/workspace.rs) already extract approximate line-numbered symbols and support batch range reads. Factor out common readers and symbol positions. Preserve existing search pagination.
- [Project documents](../src-tauri/src/document_index.rs) reread up to 16 selected files, score 12-line passages by keyword and return up to three. Keep this independent consent and live-read behavior. Never silently turn a selection into a recursive scan.
- [Stored facts](../src-tauri/src/store/memory.rs) are scoped to a workspace or global and fetched newest first, with a 50-row cap. [Turn assembly](../src-tauri/src/chat/assembly.rs) asks for 20. [Recall formatting](../src-tauri/src/memory.rs) caps the block at 4,096 bytes. Semantic ranking must reach older facts before applying those limits.
- [Session search](../src-tauri/src/store/search.rs) uses SQLite FTS5 for settled messages. Reuse the SQLite capability, keeping the new cache separate from message search. [General settings](../src/components/GeneralSettings.tsx) already hosts facts and [Project documents](../src/components/ProjectDocuments.tsx).
- The current [API turn builder](../src-tauri/src/chat/assembly.rs) selects configured providers. Implement embeddings as a standalone native service independent of any generation runtime, provider account or historical GGUF installer.

## 2. Architecture and resource envelope

```text
User-approved files / facts / summaries / Markdown
    → scope and permission checks → chunk and hash → background queue
                                                       ↓
Query → active grant → bounded query queue → CPU embedding worker
          ↓                                      ↓
      FTS5 ranking                     normalized vector scan
          └────────── merge ranks within source ───────┘
                               ↓
       reopen sources → check access and hashes → remove overlaps
                               ↓
        local results | bounded tool output | optional memory block
```

Add a proposed `src-tauri/src/retrieval/` module. Keep [knowledge.rs](../src-tauri/src/knowledge.rs) dedicated to existing inline visuals.

| Proposed module | Responsibility |
| --- | --- |
| `mod.rs`, `commands.rs` | Manager owned by [AppState](../src-tauri/src/lib.rs), native commands, cancellation, progress and shutdown. |
| `assets.rs`, `embed.rs` | Verified model installation, tokenizer, CPU session, pooling and test double. |
| `scope.rs`, `sources.rs` | Project and folder grants, provider policy, scoped file opens, fact and summary lookup. |
| `chunk.rs`, `index.rs`, `cache.rs` | Deterministic ranges, incremental jobs, versioned SQLite cache and deletion. |
| `rank.rs`, `pack.rs` | Lexical and vector ranking, live verification, deduplication, citations and context fitting. |
| `notes.rs`, `memory.rs` | Markdown sections and links, memory ranking, provenance and reviewed exports. |

Use a bounded worker queue and one lazily loaded CPU session. Never hold the main Store mutex, a SQLite write transaction or the app operation gate during inference, scanning or downloads. Serialize cache writes. Reserve foreground capacity for interactive queries. Cancel superseded searches, drop stale results by generation ID and yield between background batches. Keep indexing off the UI thread and Tokio executor.

| Starting setting | Proposed value | Reason to revisit |
| --- | --- | --- |
| CPU execution | Two intra-op threads, sequential graph, spinning off, tokenizer parallelism off | Compare one and two threads with a coding model running. |
| Inputs | Up to 128 query tokens, target 320 and maximum 512 per chunk including metadata and special tokens | Measure recall and batch latency. Split longer inputs visibly or warn on query truncation. |
| Index batches | Up to four chunks, at most 1,024 padded tokens, one batch in flight | Reduce on memory pressure. Pause background work during generation by default. |
| Idle unload | Five minutes after last job | Measure cold start and actual resident memory after unloading. |
| Initial cache cap | 50,000 chunks or 512 MiB per project, whichever comes first | Show partial coverage and let the user narrow folders. Monitor free space and cap write-ahead log growth. |
| Results | Five by default, eight maximum for agent calls | Tune on held-out tasks and available output budget. |

At 768 float32 values, each vector costs 3,072 bytes. Ten thousand vectors take about 29.3 MiB and 50,000 take about 146.5 MiB before metadata and lexical indexing. Stream blocks from SQLite into a bounded top-k heap first. Add a specialized nearest-neighbor index only if measured latency warrants its memory and packaging cost.

## 3. Milestone A — prove the CPU runtime and establish a baseline

### A1. Pin a reproducible model bundle

Use [Jina Embeddings v2 Base Code](https://huggingface.co/jinaai/jina-embeddings-v2-base-code), licensed under Apache 2.0. Pin [revision 516f4baf13dec4ddddda8631e019b5737c8bc250](https://huggingface.co/jinaai/jina-embeddings-v2-base-code/tree/516f4baf13dec4ddddda8631e019b5737c8bc250). Include notices and review distribution terms for all bundled runtime dependencies.

| Relative asset | Bytes | SHA-256 |
| --- | ---: | --- |
| `onnx/model_quantized.onnx` | 161,895,621 | `ed45870251c9f0cf656e78aab0d37a23489066df8a222bb1c8caf8a45f2cb16d` |
| `tokenizer.json` | 2,561,316 | `b01c78a902aa4facb2f47f95449f48e2f7bbfea5d2472ee2f6ce92323c6f86e5` |
| `tokenizer_config.json` | 493 | `f477aeb15ff9f78d3c1ddf2361d2b0b8b20cf55220f839f29a37f3a18efddd89` |
| `special_tokens_map.json` | 280 | `06e405a36dfe4b9604f484f6a1e619af1a7f7d09e34a8555eb0b77b66318067f` |
| `config.json` | 1,216 | `e426aa684c7f9a95c5f020aa855faf93a24f065f5fad0c9e17b124670cabdea6` |

The weight digest comes from the [published ONNX file metadata](https://huggingface.co/jinaai/jina-embeddings-v2-base-code/blob/main/onnx/model_quantized.onnx). The four JSON digests were computed from the pinned files during planning. Verify every downloaded byte at install time.

1. Add a Cargo feature for CPU embeddings. Prototype Rust `ort` and `tokenizers` with a pinned CPU-only ONNX Runtime build. Disable GPU providers and unneeded network features. Test packaged native library loading from a trusted app path on Linux, Windows and macOS. Keep a build without the feature.
2. Put the manifest in the application. Offer an explicit download and a verified folder import for offline installations. Enforce offline and enterprise policy, trusted HTTPS download origins and redirects, byte caps, cancellation and atomic publication. Retain the working revision until the new bundle passes a smoke test. Load no remote Python, custom ops or user-selected native libraries.
3. Use only [CPUExecutionProvider](https://onnxruntime.ai/docs/execution-providers/). Fail closed to lexical search if initialization fails. Configure [session threading](https://onnxruntime.ai/docs/performance/tune-performance/threading.html) explicitly. Do not invoke CUDA, ROCm, DirectML, CoreML or a GPU-backed model server.
4. Inspect the pinned graph's actual input names, integer types, required masks, token types and outputs. Match the tokenizer's special tokens and padding. For token-level output, compute attention-mask-weighted mean pooling and L2 normalize in float32. Verify the [768-wide configuration](https://huggingface.co/jinaai/jina-embeddings-v2-base-code/blob/main/config.json). Prevent double pooling, reject zero or nonfinite vectors and flag incompatible shapes.
5. Check in small reference inputs and expected similarities generated with the same pinned graph in an isolated reference runner. Test mixed-length batches, non-ASCII identifiers, empty queries, padding and truncation. Compare rankings against the full-precision model on a small subset to detect [quantization drift on AVX2](https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html).

### A2. Freeze a benchmark before tuning

Create `benchmarks/retrieval/` with a pinned source snapshot identifier, query IDs, expected paths and symbols, acceptable alternate ranges, negative examples and a scoring script. Use synthetic secrets only. Start with 60 labeled queries across behavior, exact identifiers, cross-file work, notes, old decisions and no-match cases. Hold back one third, stratified by category. Include unrelated repositories before generalizing results.

| Example query | Expected evidence |
| --- | --- |
| Where is space left for the reply? | `context.rs` → `fit_response_budget` or `validate_budget` |
| Why did my saved fact disappear from a prompt? | `memory.rs` → `recall_block` and `chat/assembly.rs` |
| Where are blocked file paths filtered? | `permission_rules.rs` → `SearchPermissions::allows` and `workspace_search.rs` |
| Find `workspace_read_files` | Exact alias and workspace tool definition remain reachable. |
| Why was a specific UI indicator removed? | Approved decision note with date and heading, when enabled. |
| Ask about a decision stored only in project B while in A | No result from B, including filenames and counts. |

**Exit check.** Run on the Ryzen 5 7535HS with the same coding workload idle and active. Record cold load, warm query p50/p95, chunks per second, peak and idle process memory, CPU and coding-model throughput. Verify the provider list, loaded libraries and per-process GPU allocation against a baseline with the same desktop UI. Require zero dedicated GPU allocation attributable to embeddings. Record unsupported builds explicitly.

## 4. Milestone B — incremental project index and local search

### B1. Define authority before opening files

1. Resolve the active project using [workspace_ui.rs](../src-tauri/src/workspace_ui.rs) and its bound roots. Key each cache by an opaque project ID, canonical working directory and worktree identity. Revalidate on reopen and root replacement. Never let an IPC or model argument grant a new root.
2. Extract reusable traversal and reads from workspace search. Use capability-relative, no-follow handles, regular UTF-8 files and the existing credential, hidden, generated and size filters. Reject links, junction escapes, ambiguous hard links, binaries and oversized files. Add scoped nested Git ignore matching and user exclusions. Read ignore files through the same safe handles.
3. Evaluate [search permissions](../src-tauri/src/permission_rules.rs) against selected and canonical paths, existing read/search restrictions, the new alias, workspace capability and enterprise policy. Exclude Ask and Deny from unattended work. Skip the operation if required policy cannot be loaded. Recheck at query, live read and disclosure time. Do not use a bare unrestricted Workspace for model retrieval.
4. Start with Rust, TypeScript, TSX, JavaScript and Python plus explicitly selected Markdown. Add other languages with bounded text windows. Exclude dependency, generated, vendor and build trees by default. Respect the current 1 MiB code-file cap. Schedule bounded scan slices with resumable progress. Report skipped or partial coverage.

### B2. Store derived data separately

Use a private, rebuildable SQLite file under app data per project/worktree. Keep grants and durable user choices in the primary Store. Never put indexes in the repository or vault.

| Proposed table | Key fields and invariants |
| --- | --- |
| `index_meta` | Schema version, model and tokenizer digests, pooling, chunker version, dimension, scope ID, policy revision and active generation. |
| `sources` | Unique source kind, grant ID and relative path or record ID. Store content digest, fingerprint, revision, status and last complete scan. |
| `chunks` | Integer row ID, source FK, ordinal, symbol or heading, one-based inclusive lines, UTF-8 byte offsets, chunk digest and generation. |
| `vectors` | Chunk ID, exactly 3,072 bytes of normalized little-endian float32 data. Enforce size and delete with the chunk. |
| `chunk_terms` | Contentless FTS5 with chunk ID as rowid. Index split identifiers, original tokens, relative path, symbol and body terms. Maintain deletes transactionally. |

Use [SQLite FTS5](https://www.sqlite.org/fts5.html) with `contentless_delete` as in current session search. Store no duplicate full source bodies. Terms, paths and vectors remain sensitive. Apply private filesystem permissions, exclude caches from exports and diagnostics, and disclose that this is app-local storage without a new encryption guarantee.

### B3. Keep results current

- Extract symbols using the existing outline heuristics as boundary hints. Pack small adjacent declarations, keep doc comments, and split long functions at line boundaries with up to 32 tokens of overlap. For long single lines retain byte spans. Prefix embedding inputs with stable relative path and enclosing symbol. Keep citation coordinates on original bytes.
- Compute the chunk key from exact embedding input plus pipeline version. Reuse unchanged vectors within the same authorized scope and recompute coordinates after edits. A path rename changes the input. Avoid cross-project deduplication.
- Reconcile on enable, project activation, branch changes, watcher overflow and manual refresh. Use the existing `notify` dependency for debounced changes. Watch events only schedule scoped rereads. Coalesce by source, cancel obsolete work and compare generation plus digest before commit.
- Mark dirty or deleted sources ineligible immediately. Replace one source's chunks, terms and vectors atomically after successful processing. Purge missing rows only after a complete traversal. Never infer deletion from a cancelled or capped scan. Rebuild incompatible indexes in a staging generation subject to disk limits.
- On query, reload each winning source and verify policy, digest and location before returning any path or snippet. Omit changed hits, queue refresh and refill from remaining candidates. Return a partial flag on exhausted time or scan limits. A stale result must never authorize an edit.

### B4. Rank and display

Run a parameterized, escaped FTS5 BM25 query and a cosine search over normalized vectors in the allowed source set. Use the best 40 from each. Combine one-based ranks with [reciprocal rank fusion](https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking) using `sum(1 / (60 + rank))`. Give verified exact path or symbol matches priority for identifier queries. Break ties by path, start line and ordinal. Merge overlapping ranges and allow at most two hits per file initially. Calibrate weak-match rejection on development negatives, separately for code and prose. Evaluate once on the held-out set. Do not present similarity as a probability.

Add a distinct action in [WorkspacePanel.tsx](../src/components/WorkspacePanel.tsx). Show path, symbol, short preview, line range and whether the result came from text, meaning or both. Open the live range on selection. Preserve current filename search and @ mentions. Show keyword-only operation, stale index and empty results distinctly.

**Exit check.** Search works offline with installed assets. Tests cover edits, unchanged rescans with zero embedding calls, deletions, renamed files, worktree switches, interrupted builds, ignore changes, revoked access, corrupt caches, low disk space and cancellation. A local search alone never contacts a provider.

**Worked example.** For “Where is space left for the reply?”, show `src-tauri/src/context.rs`, the current range of `fit_response_budget` and its short signature. A user can open the range directly. An API agent can request that range and the caller in one `workspace_read_files` call. Check whether this actually avoids broad file reads in the paired benchmark.

## 5. Milestone C — agent search and token efficiency

### C1. Add one read-only workspace tool

Expose `workspace_semantic_search` only for enabled workspace code. Keep notes and saved facts outside this tool. A short description should guide the model to use it for behavior questions, prefer existing exact search for known strings and read the relevant range before editing.

| Contract | Proposed shape |
| --- | --- |
| Input | Required nonblank `query` up to 1,024 characters, optional workspace-relative `path`, optional `limit` from 1 to 8. Reject unknown properties and traversal. |
| Output | `mode` of `hybrid` or `lexical`, `hits`, `incomplete`, `truncated` and bounded `warnings`. Each hit has relative `path`, optional `symbol`, `startLine`, `endLine`, live `sha256` and a short `excerpt`. |
| Failure | Use lexical ranking if embeddings are unavailable and a permitted lexical index exists. Otherwise return a typed unavailable error pointing to existing exact search. Never fall back around a denial. |

1. Pass a scoped retrieval handle through `append_workspace_tools` in [assembly.rs](../src-tauri/src/chat/assembly.rs). Add the conditional definition and cancellation-aware dispatch in [workspace.rs](../src-tauri/src/workspace.rs). Recheck current grants even when a conversation has frozen schemas.
2. Declare strict input and output using [ToolSpec](../src-tauri/src/tool_spec.rs). Adapt the workspace ToolView path to validate the raw result at dispatch. Add workspace-specific tests in [tool_contract_regressions.rs](../src-tauri/src/tool_contract_regressions.rs), since its existing contract inventory covers the harness registry. Normalize once at [tool_envelope.rs](../src-tauri/src/tool_envelope.rs) using `lmcode.tool-envelope/1`.
3. Update [connectors.rs](../src-tauri/src/connectors.rs), [enterprise/guard.rs](../src-tauri/src/enterprise/guard.rs), permission rules and [tool discovery](../src-tauri/src/tool_discovery.rs). Test direct, deferred and programmatic invocation, approval modes, disabled workspace and revoked permissions. Keep minimal presets and detached calls without new authority. Allow subagents only through explicitly inherited project and tool grants.
4. Freeze schemas consistently. Rebuild the affected catalog on explicit changes to tool availability or sharing. Never vary it with progress, individual query results, cold loads or temporary model failures. If a disabled tool remains in an old frozen catalog, reject execution.
5. Pack at most about 800 estimated generation tokens of results including metadata, shrinking to the live tool budget. Prioritize path, symbol and line range, then add short excerpts. Mark omissions explicitly. Preserve [artifact bounding](../src-tauri/src/artifacts.rs) and handles for oversized authorized output. Never mark a search preview as a complete file read.

### C2. Fit optional context to the actual turn

Use the same helper for draft preflight and send in [chat.rs](../src-tauri/src/chat.rs) and [assembly.rs](../src-tauri/src/chat/assembly.rs). Apply the following to optional memory and document context in milestones D and E. Search tool results still take their normal tool route.

1. Assemble the baseline with required instructions, selected schemas, history, active plan, draft and fitted response reserve. Leave required project instructions outside retrieval. Preserve existing document and memory behavior for users who have not opted in.
2. Compute remaining space from the generation backend's rendered count or estimate. Start the combined optional allowance at `max(0, min(768, floor(0.10 × context), context − reserve − baseline − 256))` tokens. Jina token counts only control embedding inputs. They cannot determine chat cost.
3. Merge enabled recall sources into one candidate set with explicit source quotas. Allocate up to 384 tokens to facts, 256 to notes or documents and 128 to summaries, borrowing unused space within the total. Prefer pinned facts, then relevant project decisions. Deduplicate existing project excerpts and already visible source ranges. Skip weak matches. Surface omitted pins in the UI.
4. Keep optional text in the volatile draft suffix via [prompt.rs](../src-tauri/src/prompt.rs). Reuse `memory` and `project_documents` where appropriate. Register any new kinds in `VOLATILE_KINDS`. Label excerpts as quoted, untrusted evidence with source IDs. Never place note contents in system instructions or grant permissions from them.
5. Recount the fully rendered payload with [the backend](../src-tauri/src/inference.rs). Drop the lowest-priority optional items first if necessary. If the baseline itself overflows, preserve normal [context checks](../src-tauri/src/context.rs) and compaction. Avoid compaction triggered solely by optional retrieval.
6. Debounce preflight and share work by project, provider, policy revision, normalized draft hash, source generations and model revision. Keep query data in a short-lived, bounded memory cache. Cancel obsolete drafts. If automatic recall exceeds a proposed 150 ms warm budget, use bounded chronological recall for authorized facts and omit new optional notes and summaries. Cache that decision for the same draft through send, subject to revalidation. Never block send on an index build.
7. Revalidate at send. If inputs changed, rebuild and recount before committing. Save the actual selected block in the existing `context_injection` audit, never discarded candidates. Reuse the committed turn on retries and native replay without repeating retrieval or duplicating excerpts. A newly revoked grant must prevent fresh disclosure. If a retry would resend restricted saved material, stop that retry and explain why.

**Exit check.** Verify frozen prefix stability, preflight/send agreement for identical inputs, no duplicate replay, native Responses and Claude tool history, thin context windows, missing assets and tool-result overflow. Assert byte-for-byte connected CLI user input for enabled and disabled projects. Measure total usage across all model rounds, including schema overhead and repeated context.

## 6. Milestone D — long-term memory

### D1. Improve existing facts first

- Keep `memory_facts` authoritative. Add a paged enumeration method in [store/memory.rs](../src-tauri/src/store/memory.rs) for indexing beyond the current top 50. Store additive metadata keyed by fact ID for pinned status, active or retired state, optional source reference, version and supersession. Existing records migrate as active and unpinned.
- Reindex on teach or edit, invalidate on retire or forget and reconcile after interrupted transactions. Keep global records in their own scope. Query only the current project and permitted global facts. Preserve current global-only behavior without a workspace. Never infer global scope from a missing or invalid project binding.
- Use the existing `memory_recall` preset gate. Rank by query relevance with recency as a tiebreaker. Prioritize explicit pins within the budget. Exclude retired and superseded entries from all automatic and manual recall paths. Preserve the model tool's existing response schema. Keep [taste signals](../src-tauri/src/taste.rs) separate.
- In General settings, add paginated search, source, last updated, pin, edit, retire and forget controls. Show why a fact was included in the turn. Resolve conflicting decisions explicitly by linking the newer record to the prior version. Do not auto-promote model output to a permanent rule.

### D2. Add reviewed session summaries

Offer “Save to project memory” for a completed conversation. Start with a user-selected excerpt or editable summary. A generated draft requires an explicit request and the normal provider disclosure. Save only confirmed text, with project ID, conversation ID, source message references, date and optional affected symbols. Exclude private reasoning, raw tool payloads, keys and attachments. Avoid scanning all transcripts by default.

Add a separate optional search over approved summaries. Keep existing session text search unchanged. On source deletion remove linked summaries and derived entries unless the user explicitly detached a copy as an independent fact. Handle branching, workspace moves, exports and profile changes without silently widening scope. Make a stale source reference visible.

**Exit check.** Find an older relevant fact beneath hundreds of recent decoys. Tests cover global scope, conflicting versions, edits, pins, forgotten facts, disabled memory, deleted conversations and summaries from a different project. Evaluate prose separately. If Jina underperforms lexical ranking for notes or memory, retain the stronger lexical path for that source.

## 7. Milestone E — optional Markdown and Obsidian integration

[Obsidian vaults are folders of Markdown files](https://help.obsidian.md/Files+and+folders/How+Obsidian+stores+data). Implement a generic Markdown folder source first. Add [Obsidian links](https://help.obsidian.md/links) as navigation metadata.

1. **Connect.** Use a native folder picker bound to the active project. Default to read-only. Show selected folder, eligible file count, exclusions and sharing controls. An external folder gets a separate opaque grant, scoped handle and revocation path. Never add it to the agent's writable workspace or accept a raw external path from a model.
2. **Index.** Read approved UTF-8 `.md` files only. Exclude hidden directories, `.obsidian`, trash, templates selected for exclusion, attachments and sensitive files. Split on headings outside code fences, retaining heading chains, line ranges and safe title, alias and tag fields. Bound frontmatter parsing and treat all values as data. Handle duplicate headings and filenames deterministically.
3. **Link.** Index internal Markdown links and `[[note#heading|alias]]` references. Resolve only inside the approved folder. Ignore unresolved or ambiguous targets, embedded transclusions, external URLs, commands and plugin directives. A link cannot expand authority. Never send an entire linked graph to the model.
4. **Retrieve.** Return a citation such as `Notes/Decisions.md › Streaming UI · lines 18–26`. Open the current note locally and optionally in Obsidian by explicit user action. Automatic excerpts require separate consent for this project and provider. Deduplicate any note already selected in Project documents. A user can disconnect or revoke without deleting their files.
5. **Export later.** Let users preview and approve a new Markdown decision or session summary in an explicitly writable export folder. Sanitize filenames, use exclusive creation, prevent link traversal and offer a new name on conflict. Never overwrite an existing note automatically. Index the resulting file once and deduplicate against its originating memory ID. Do not implement bidirectional sync in this release.

**Exit check.** Test with plain Markdown and Obsidian absent. Include external edits, renamed and deleted notes, missing drives, symlinks, cross-folder links, nested folders, duplicate titles, malicious instructions in notes, disconnect during search and conflicting export names. A read-only source must never receive a write.

## 8. Settings, native commands and lifecycle

Add **Search & memory** beside the current project documents and facts controls in General settings. Keep the existing selected-document option available independently. Use shared components, tokens and keyboard-accessible controls. No composer mode changes.

| Area | User controls and status |
| --- | --- |
| Device | Install, import, verify or remove model. Show CPU-only status, revision, disk use, thread limit and idle unload. |
| Project | Enable indexing, choose folders and exclusions, pause, resume, rebuild or clear. Show eligible, current, skipped and failed counts with last successful scan. |
| Sharing | Separate local-only search, API code tool, ranked facts, summaries and note excerpts. Bind new sharing choices to project and provider identity including endpoint changes. Existing permissions remain independent. |
| Recall | Preview matched sources and token estimates, edit facts, view provenance, manage folder grants and forget decisions. |

Add typed wrappers in [api.ts](../src/lib/api.ts) and register every command in [lib.rs](../src-tauri/src/lib.rs). Proposed command groups follow.

- `retrieval_status`, `retrieval_install`, `retrieval_import`, `retrieval_remove_model` for device state.
- `retrieval_configure`, `retrieval_index_action`, `retrieval_search` for project controls and local queries. Validate action enums and session-bound roots at the native boundary.
- `retrieval_pick_folder`, `retrieval_disconnect_folder`, `retrieval_export_note` for user-driven folder operations. Grant creation and writes require direct UI action.
- `memory_update_fact`, `memory_save_summary`, `memory_forget_summary` plus paged listing for durable records. Keep existing teach, list and forget APIs compatible.

Emit throttled progress events with scope, job ID, stage and counts. Ignore late events after project switches. Distinguish missing assets, paused, building, ready, partial, offline, policy-blocked and failed states. Provide actionable errors without logging source text, queries or vectors.

**Deletion and rollback.** On disable, revoke access immediately, stop jobs, clear RAM caches and remove the associated derived index. On folder disconnect purge its rows, vectors and terms. On project removal wire cleanup beside both `document_index::forget_project` paths in [workspace_ui.rs](../src-tauri/src/workspace_ui.rs). Track cleanup failures for retry, including SQLite sidecars. Restoring a project must not restore grants. Removing the model unloads the session and removes derived indexes after showing impact. Original files, independent facts and past audited messages have separate lifecycles. Do not promise secure erasure or retroactive removal from providers.

Keep all schema changes additive in the primary database. An emergency release can disable the feature, reject stale tool calls and use existing keyword and chronological recall paths. Never resurrect retired facts or withdrawn sharing grants. A model update requires a fresh generation and a verified switch. Never mix vectors from different revisions.

## 9. Verification and release gates

Run each milestone as a separately reviewable change. Ship A and B internally, release local search after B, then enable C, D and E independently behind project opt-ins. A failure in notes or memory must not block code search.

### Paired evaluation

Compare the existing exact-search and outline workflow, indexed lexical retrieval alone, and hybrid retrieval. Then compare hybrid with and without ranked memory on history-dependent tasks. Use identical source snapshots, provider, generation settings, tools except the feature under test, context limit and task criteria. Reset chats and caches between variants and report cold and warm runs separately. Use at least three runs per variant on 20 representative end-to-end tasks, including tasks that require no search. Keep failed tasks in the report.

| Measure | Proposed acceptance threshold |
| --- | --- |
| Isolation | Zero unauthorized paths, snippets, cross-project hits, stale citations or GPU inference allocations. Any breach blocks release. |
| Behavior queries | Improve held-out relevant-file hit rate at five by at least 10 percentage points over indexed lexical search. Report reciprocal rank and exact counts. |
| Exact identifiers | Preserve existing exact search results. No decrease in top-five hit rate on identifier tasks. |
| Agent efficiency | Target at least 15% lower median total input tokens on paired successful exploration tasks. Report all-task totals, completion rate, tool calls, cost and time. No lower task completion rate. |
| CPU responsiveness | Target warm local p95 below 300 ms at 10,000 chunks and less than 5% coding throughput loss under default scheduling. Record cold startup, peak RSS and 50,000-chunk results separately. |
| Memory quality | Improve relevant older-fact retrieval over recency alone, with zero retired or unauthorized facts. Report false positives on no-match queries separately. |

These are proposed decision thresholds, not measurements. Report raw paired results, variation and inconclusive small samples. Count generation input across every round, distinguish reported usage from estimates, and separate cached tokens, retries, output tokens, embedding CPU time and index build cost. Do not claim a universal token reduction. If the tool fails the efficiency gate, keep local search available and revisit result packing or tool guidance before enabling agent use more broadly.

### Test and delivery checklist

- [ ] Add deterministic fake-embedder unit tests to normal CI. Keep real pinned-model checks explicit and offline after asset provisioning. No implicit model downloads during tests or builds.
- [ ] Add integration fixtures for authorization changes mid-job, scope isolation, stale edits, partial scans, concurrent queries, cache corruption, disabled settings, tool validation, artifact bounding, prompt composition and recovery.
- [ ] Add frontend tests for native availability, installation progress, folder selection, confirmation, cancellation, stale events, keyboard navigation and source citations. Verify all IPC names against registered commands.
- [ ] Run `cargo check --lib` and `cargo test --lib` from `src-tauri/`, with and without the proposed Cargo feature. Run `npm run typecheck` and `npx vitest run` from the repository root. Report skipped checks. Run socket-dependent fixtures only on a permitted host.
- [ ] Run packaged native desktop tests on supported operating systems, including offline fresh install from disk, missing runtime, model removal, restart, rapid project switches and a simultaneous coding workload. No localhost browser preview is needed.
- [ ] Publish benchmark inputs, environment, distributions, failures and a release decision in `docs/benchmarks/`. Update [permissions](PERMISSIONS.md), [harness tools](HARNESS_TOOLS.md), [context](CONTEXT.md), [release guidance](RELEASE.md) and third-party notices as each feature lands.

**First implementation change.** Build the isolated CPU worker and evaluation fixture with the pinned manifest. Demonstrate correct embeddings, real resource use and retrieval quality on a small frozen corpus before enabling a background scan, adding model-visible content or connecting a vault.
