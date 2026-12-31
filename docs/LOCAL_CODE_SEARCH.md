# Search code by meaning

LM Code can search the files in an open desktop project using Jina Embeddings v2 Base Code. The CPU worker needs no API key or running language model. It combines text matches with similar code, so a request such as “where do we leave room for the reply?” can find `fit_response_budget` even without the function name.

## Start a search

1. Select a project in the desktop app.
2. Open **Settings → General → Search code by meaning**.
3. Choose **Download** if the model is missing. For offline setup, choose **Import folder** instead.
4. Optionally narrow indexing to a folder such as `src`. Enter excluded files or directories as project-relative paths, one per line, using forward slashes. Markdown is optional.
5. Choose **Enable local index**.
6. Open **Search by meaning** in the workspace file explorer.
7. Type a description or an identifier and press Enter.
8. Select a result to open the file at its starting line.

The existing filename filter is independent. For a complete list of occurrences, use exact search. Meaning search returns up to eight ranked sections, at most two per file. “Text and meaning” indicates both ranking methods found the section. The text fallback is available on an existing readable index if the CPU runtime cannot encode the query or the query exceeds the embedding limit.

## Installation and storage

**Download** retrieves about 165 MB from Hugging Face. The optional [Jina model](https://huggingface.co/jinaai/jina-embeddings-v2-base-code) uses the Apache 2.0 license. For offline import, copy these five files from [the pinned revision](https://huggingface.co/jinaai/jina-embeddings-v2-base-code/tree/516f4baf13dec4ddddda8631e019b5737c8bc250) into one directory. Preserve the `onnx` subdirectory.

```text
model/
  config.json
  special_tokens_map.json
  tokenizer_config.json
  tokenizer.json
  onnx/model_quantized.onnx
```

Select the parent `model` folder. LM Code checks file sizes, SHA-256 and a CPU inference probe before activating an installation. **Verify** repeats the checks. Weights and per-project SQLite caches live in the app data directory under `retrieval/`. Do not include that directory in a repository or shared backup. Paths, symbols, indexed terms and vectors can reveal private information. The index does not store complete file bodies and is not independently encrypted.

Installing the model leaves indexing off. Enabling an index applies only to the selected project and working directory. Searches, including queries and preview text, run locally. Nothing reaches a model until you turn on sharing, described below. Opening a file does not share it. Manually attaching a result to chat is a separate action under the selected provider's rules.

## Share with a model

**Settings → General → Share with a model** has four choices for each API provider. All are off at first. Each applies to one project and one provider, and changing that provider's address turns them off.

| Choice | What a message can include |
| --- | --- |
| Code search | The model gets `workspace_semantic_search`. It returns up to eight locations with short previews, about 800 tokens at most. It needs a local index. |
| Ranked facts | Saved facts that fit the message, pinned facts first. Standard chats use saved facts only when this is on. Other modes with memory otherwise consider up to 20 recent facts, with pins first. |
| Conversation summaries | Up to three matching summaries that you saved. |
| Notes | Up to four matching sections from connected folders. |

Automatic excerpts from selected project documents, saved facts, reviewed summaries and notes share one allowance. LM Code takes the smallest of 768 tokens, 10% of the context window and the space left after reserving the reply and 256 extra tokens. Explicit attachments are separate. Pinned facts have priority. Each source keeps its own access rules.

A short follow-up such as “continue” can use the previous request or the thread goal to find relevant records. This only affects local ranking. Your message stays as typed. If Jina takes more than 150 ms, LM Code ranks facts by words and skips notes and summaries for that request. Connected agents and Minimal threads get no automatic excerpts.

LM Code checks the selected records before each model round. The next turn starts with a fresh selection. Earlier lookups expire in model history. When older saved requests mix private excerpts with your message, LM Code rebuilds them from your original input. Older retries and archives that cannot be separated safely are unavailable to the model. Revoking access cannot undo an earlier disclosure or remove text already quoted in a visible reply.

## Finding the right context

- When ranked facts are shared, a model with `memory_recall` can supply a `query` to look up an older decision. It can only search active facts in this project and global memory.
- `workspace_semantic_search` labels matches from text, meaning or both. While indexing catches up, it can also check up to eight recently changed files by text. Verify a missing feature with exact search.
- Exact search returns each matching line once and puts file hashes in `data.fileHashes`. A fresh `workspace_read_file` can refer to identical lines already in view. Set `force_full` to get those lines again.
- `artifact_read` accepts a literal `query` for long logs and thread checkpoints. It returns a short window with character offsets. Continue with `nextOffset` to search beyond that window.
- `tool_search` ranks only authorized tools. When code search is enabled and the local catalog is ready, Jina can rank descriptive queries for catalogs of up to 256 tools. Otherwise keyword search works immediately. Exact aliases still work. The `trustedRead` flag helps distinguish read-only tools. Approval rules stay the same.

## Project memory

**Settings → General → Memory** lists every saved fact. Pin a fact to send it first. **Edit** corrects it. **Replace** records a new decision and keeps the old one for reference. Retired and replaced facts are never sent. If you forget the newer decision, the older one stays out of use.

Choose **Save to project memory** under an answer to save a summary. Edit the text down before saving. Nothing is written for you, and reasoning and tool output are not included. A summary belongs to one project and is deleted with its thread. **Keep as fact** makes a copy that stays.

## Markdown notes and Obsidian

**Settings → General → Markdown notes** connects up to eight folders to a project. Obsidian does not need to be installed.

- Only `.md` files are read. Hidden folders, `.obsidian`, `.trash` and your exclusions are skipped. Notes are split at headings.
- `[[wiki links]]` and Markdown links open other notes in the same folder. Links that are ambiguous or point elsewhere are ignored.
- A connected folder is not part of the agent's workspace, so its file tools cannot open it. A shell command you approve can still read any file your account can.
- **Disconnect** ends access and deletes the index. The notes stay.

LM Code only writes to a folder after you turn on **Allow exports from memory** for it. Then **Export** on a fact or summary shows the finished note, and **Create note** writes it. An existing note is never replaced. There is no sync: later edits to the note do not change the saved fact.

## Maintenance

- **Pause** stops updates and keeps existing results available. Live checks still skip changed or deleted files. **Resume** reconciles the project.
- **Refresh** checks the current tree and reuses unchanged vectors. Use it after a branch switch or if filesystem notifications are unavailable.
- **Rebuild index** applies new folder options and recreates the local cache. It can take minutes on a large project.
- **Disable and clear** revokes this project's grant and deletes its derived data. **Remove model** removes installed weights and all search indexes, including those for notes. Neither removes source files, notes, facts or summaries.
- A partial result can mean indexing is still running, a file changed or access was restricted. Narrow the folder if traversal limits are reached. Indexing is limited to supported UTF-8 files up to 1 MiB, 20,000 entries, 5,000 eligible files, 32 levels of nesting, 50,000 sections and about 512 MiB per index. Local ignore rules, credential restrictions, exclusions and workspace permissions still apply.

The worker uses the CPU execution provider, two intra-op threads and sequential graph execution. It yields between batches for active LM Code turns and local searches. It releases idle weights after approximately five minutes. The rest of the desktop, including rendering and any separate coding model, has its own device settings.

## Developer verification

See the [Linux CPU benchmark](benchmarks/JINA_CPU_2026-12-27.md) for measurements, the [implementation plan](JINA_SEMANTIC_SEARCH_PLAN.md) for the design and [third-party notices](THIRD-PARTY-NOTICES.retrieval.txt) for licenses.

The default Cargo feature is `cpu-embeddings`. Desktop builds request it explicitly. The Rust binding links a pinned CPU ONNX Runtime archive at build time. Provision the Cargo and runtime build caches for offline builds. No weights are downloaded by compilation or ordinary tests. A minimal library build can use `cargo check --lib --no-default-features`.

Run from the project root with the model root in `LMCODE_JINA_MODEL`. Use an absolute path and a temporary directory with enough free disk space for the index.

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib retrieval::
cargo test --manifest-path src-tauri/Cargo.toml --lib retrieval:: -- --ignored --skip local_benchmark --test-threads=1
npx vitest run src/components/SemanticSearch.test.tsx src/components/ProjectMemory.test.tsx
benchmarks/retrieval/run-linux.sh
```

The token comparison needs a folder with a `corpus` directory of source files that match [exploration.tsv](../benchmarks/retrieval/exploration.tsv). Indexing it takes minutes and happens once.

```bash
export LMCODE_EVAL=/path/to/evaluation
cargo test --manifest-path src-tauri/Cargo.toml --lib evaluation_index -- --ignored --nocapture
LMCODE_EVAL_CASE=expert-pick cargo test --manifest-path src-tauri/Cargo.toml --lib token_comparison -- --ignored --nocapture
cargo test --manifest-path src-tauri/Cargo.toml --lib memory_comparison -- --ignored --nocapture
```

The [benchmark](../benchmarks/retrieval/run-linux.sh) uses an isolated source fixture, GNU time and NVIDIA monitoring. The [reference check](../benchmarks/retrieval/reference.py) is optional and requires Python 3.11+, NumPy, CPU ONNX Runtime and Hugging Face tokenizers. It also compares the optional pinned full-precision ONNX graph when present. No Python runtime is required by the app.

The embedding runtime uses [ONNX Runtime](https://github.com/microsoft/onnxruntime/blob/main/LICENSE) (MIT), [ort](https://github.com/pykeio/ort) (MIT or Apache 2.0), [Hugging Face tokenizers](https://github.com/huggingface/tokenizers) (Apache 2.0) and [ignore](https://github.com/BurntSushi/ripgrep/tree/master/crates/ignore) (MIT or Unlicense).
