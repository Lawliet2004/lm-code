# Generative Knowledge Workspace

LocalLM provides two switchable work modes configured in Settings (`General` and the dedicated `Knowledge Work` section), without adding response-mode controls back to the homepage composer:

- **Software Engineering**: Preserves all existing coding, workspace editing, Git, LSP, terminal, debugger, profiler, and verification capabilities unchanged.
- **Knowledge Work**: Tailors system instructions, filters out engineering-only harness tools while keeping research, document reading, Python data work, memory, and artifacts, and enables inline generative visual artifacts directly inside chat messages.

## Domain Profiles

Knowledge Work includes six domain profiles selectable in Settings → Knowledge Work:

1. **General Knowledge**: Balanced explanations with diagrams, charts, and study tools as needed.
2. **Research & Learning**: Concept maps, literature matrices, simulations, flashcards, and quizzes.
3. **Human Resources (HR)**: Built-in templates for job descriptions, interview question banks, candidate assessment scorecards, 30-60-90 onboarding plans, training matrices, and performance reviews.
4. **Business & Management**: SWOT matrices, business plans, proposals, KPI charts, and executive briefs.
5. **Data Analysis**: Interactive Apache ECharts visualizations, data tables, CSV exports, and strict separation between grounded and synthetic demonstration data.
6. **Productivity & Planning**: Daily/weekly planners, task checklists, Kanban boards, project roadmaps, and decision/risk matrices.

## Inline Artifact Architecture

Assistant responses in Knowledge Work mode compose declarative, schema-validated artifact blocks inline alongside normal Markdown prose. Models never execute arbitrary JavaScript or raw HTML inside chat:

```text
Local / OpenAI-compatible Model (LM Studio, llama.cpp, API)
  -> Markdown + Fenced Artifact Blocks (single pass)
  -> Bounded Local Syntax Repair (src/knowledge/artifacts/repair.ts)
  -> Zod v4 Discriminated Schema Validation (src/knowledge/artifacts/schema.ts)
  -> Lazy-Loaded Native React Renderer wrapped in ArtifactCard & ErrorBoundary
```

Supported fenced block languages:

- `mermaid` — Flowcharts, sequence, UML/class, ER/database, state machines, mind maps, timelines, Gantt, git graphs, and Sankey diagrams (`mermaid`, `securityLevel: 'strict'`, `htmlLabels: false` for WebKit-safe PNG export).
- `locallm-chart` — Modular `echarts/core` interactive charts (`bar`, `line`, `area`, `pie`, `doughnut`, `scatter`, `bubble`, `histogram`, `heatmap`, `radar`, `treemap`, `boxplot`) with data inspector table, CSV/PNG export, and explicit `grounded` vs `synthetic_demo` badges.
- `locallm-flow` — Interactive zoomable, draggable, editable node-edge graphs (`@xyflow/react` + `@dagrejs/dagre`).
- `locallm-flashcards` — Interactive flip-card decks with shuffle, known / needs-revision tracking, mastery bar, and SQLite persistence.
- `locallm-quiz` — Interactive scored quizzes supporting `mcq`, `true_false`, `fill_blank`, `multi_select`, and `matching` with explanations, retake, and SQLite persistence.
- `locallm-template` — Editable structured documents, weighted HR scorecards, checklists, Kanban boards, comparison matrices, roadmaps, Cornell notes, and SWOT grids with Markdown/JSON export.
- `locallm-simulation` — Deterministic educational simulations (`tcp-congestion`, `sorting`, `binary-search`, `bfs`, `dfs`, `lru`, `cpu-scheduling`, `memory-allocation`, `normal-distribution`, `math-function`, `step-solution`).
- `locallm-sketch` — Lazy-loaded offline `@excalidraw/excalidraw` freeform whiteboard using self-hosted fonts in `public/excalidraw-assets/fonts/`.
- `openui` / `openui-lang` — Fully preserved legacy & post-agent OpenUI catalog (`locallm.openui/2`).

Optional chat slash shortcuts (`/diagram`, `/chart`, `/flow`, `/mindmap`, `/quiz`, `/flashcards`, `/template`, `/simulate`, `/summary`) provide quick intent hints without requiring rigid syntax.

## Selected Open-Source Dependencies

| Package | Version | License | Role & Bundle Strategy |
| --- | --- | --- | --- |
| `mermaid` | 12.4.0 | MIT | Text-generated diagrams; lazy dynamic import + SVG LRU cache |
| `echarts` | 6.1.0 | Apache-2.0 | Data visualizations via modular `echarts/core` lazy chunk |
| `@xyflow/react` | 13.0.3 | MIT | Interactive architecture/concept graphs; lazy chunk |
| `@dagrejs/dagre` | 3.1.4 | MIT | Lightweight hierarchical auto-layout for React Flow graphs |
| `@excalidraw/excalidraw` | 0.18.1 | MIT | Freeform sketch whiteboard; lazy chunk + offline fonts in `public/excalidraw-assets/` |

## LM Studio & Local-First Compatibility

- `src-tauri/src/providers.rs` probes LM Studio's native `GET /api/v0/models` endpoint on loopback connections (falling back cleanly to `/v1/models`) to auto-discover `loaded_context_length` / `max_context_length`, vision support, and `structured_output: supported`.
- `src-tauri/src/presentation.rs` computes a safe fallback response reserve when `max_tokens` is unset on OpenAI-compatible providers so LM Studio models never silently lose visual formatting, and skips redundant second-pass OpenUI formatting when an assistant message already includes inline Knowledge Work artifacts.
- All mode settings, saved artifacts with revision numbers, custom templates, and learning progress persist locally in additive SQLite tables (`conversation_work_modes`, `knowledge_artifacts`, `knowledge_learning_progress`, `knowledge_templates`) in `src-tauri/src/knowledge_store.rs`.
