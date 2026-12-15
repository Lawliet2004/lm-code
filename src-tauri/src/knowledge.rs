//! Dual Work Mode (Software Engineering vs Knowledge Work), Knowledge Work
//! domain profiles, inline generative artifact prompt instructions, tool
//! filtering, slash-command intent hints, and Tauri IPC commands.

use crate::AppState;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

pub(crate) use crate::knowledge_store::initialize;

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WorkMode {
    #[default]
    SoftwareEngineering,
    KnowledgeWork,
}

impl WorkMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SoftwareEngineering => "software_engineering",
            Self::KnowledgeWork => "knowledge_work",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "software_engineering" | "software-engineering" | "engineering" | "swe" => {
                Ok(Self::SoftwareEngineering)
            }
            "knowledge_work" | "knowledge-work" | "knowledge" => Ok(Self::KnowledgeWork),
            other => Err(format!("Unknown work mode '{other}'.")),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DomainProfile {
    #[default]
    General,
    ResearchLearning,
    Hr,
    BusinessManagement,
    DataAnalysis,
    ProductivityPlanning,
}

impl DomainProfile {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::General => "general",
            Self::ResearchLearning => "research_learning",
            Self::Hr => "hr",
            Self::BusinessManagement => "business_management",
            Self::DataAnalysis => "data_analysis",
            Self::ProductivityPlanning => "productivity_planning",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "general" | "general_knowledge" => Ok(Self::General),
            "research_learning" | "research" | "learning" | "education" => {
                Ok(Self::ResearchLearning)
            }
            "hr" | "human_resources" => Ok(Self::Hr),
            "business_management" | "business" | "management" => Ok(Self::BusinessManagement),
            "data_analysis" | "data" | "analytics" => Ok(Self::DataAnalysis),
            "productivity_planning" | "productivity" | "planning" => Ok(Self::ProductivityPlanning),
            other => Err(format!("Unknown Knowledge Work domain profile '{other}'.")),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkModeConfig {
    pub mode: WorkMode,
    pub domain_profile: DomainProfile,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkModeSettings {
    pub default_mode: WorkMode,
    pub default_profile: DomainProfile,
    pub override_mode: Option<WorkMode>,
    pub override_profile: Option<DomainProfile>,
    pub effective_mode: WorkMode,
    pub effective_profile: DomainProfile,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeArtifact {
    pub id: String,
    pub conversation_id: Option<String>,
    pub message_id: Option<String>,
    pub group_key: String,
    pub kind: String,
    pub title: String,
    pub version: i64,
    pub spec_json: String,
    pub source_text: String,
    pub metadata: Value,
    pub saved: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeArtifactInput {
    pub id: Option<String>,
    pub conversation_id: Option<String>,
    pub message_id: Option<String>,
    #[serde(default)]
    pub group_key: String,
    pub kind: String,
    pub title: String,
    pub version: Option<i64>,
    pub spec_json: String,
    #[serde(default)]
    pub source_text: String,
    pub metadata: Option<Value>,
    #[serde(default)]
    pub saved: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LearningProgress {
    pub id: String,
    pub conversation_id: Option<String>,
    pub message_id: Option<String>,
    pub artifact_key: String,
    pub kind: String,
    pub title: String,
    pub state: Value,
    pub score: Option<f64>,
    pub total: Option<i64>,
    pub mastered: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LearningProgressInput {
    pub conversation_id: Option<String>,
    pub message_id: Option<String>,
    pub artifact_key: String,
    pub kind: String,
    #[serde(default)]
    pub title: String,
    pub state: Value,
    pub score: Option<f64>,
    pub total: Option<i64>,
    #[serde(default)]
    pub mastered: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomTemplate {
    pub id: String,
    pub category: String,
    pub domain_profile: String,
    pub title: String,
    pub description: String,
    pub content: Value,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomTemplateInput {
    pub id: Option<String>,
    pub category: String,
    #[serde(default)]
    pub domain_profile: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub content: Value,
}

/// Engineering-only harness tools omitted in Knowledge Work mode so local
/// models keep compact tool lists focused on knowledge, research, and data.
pub fn is_engineering_only_tool(alias: &str) -> bool {
    matches!(
        alias,
        "git_status"
            | "git_diff"
            | "git_stage"
            | "git_unstage"
            | "git_commit"
            | "git_branch"
            | "git_history"
            | "worktree_enter"
            | "worktree_exit"
            | "worktree_list"
            | "session_move"
            | "project_inspect"
            | "development_guide"
            | "verification_run"
            | "verification_report"
            | "verification_compare"
            | "change_impact"
            | "check_run"
            | "check_report"
            | "format_paths"
            | "workspace_open_preview"
            | "ptc_run"
            | "docker_exec"
            | "benchmark_run"
            | "benchmark_compare"
            | "profile_inspect"
            | "profile_capture"
            | "profile_compare"
            | "debugger_start"
            | "debugger_inspect"
            | "debugger_control"
            | "debugger_events"
            | "debugger_stop"
            | "terminal_create"
            | "terminal_send"
            | "terminal_close"
            | "process_start"
            | "process_poll"
            | "process_write"
            | "process_stop"
            | "shell_run"
            | "http_session_create"
            | "http_session_close"
            | "http_request"
            | "http_compare"
            | "openapi_inspect"
            | "openapi_request"
            | "database_schema"
            | "database_query"
            | "database_explain"
            | "database_rehearse"
            | "database_cleanup"
            | "report_findings"
            | "list_findings"
            | "resolve_finding"
    ) || alias.starts_with("lsp_")
}

/// Compact, cache-stable system guidance injected only in Knowledge Work mode.
/// Designed to stay concise (~450 tokens) so small local models (4B–8B) and
/// large models alike compose reliable inline visual experiences directly in chat.
pub fn system_guidance(profile: DomainProfile) -> String {
    let profile_note = match profile {
        DomainProfile::General => "Domain profile: General Knowledge. Combine clear explanations with helpful diagrams, charts, comparison tables, or interactive study tools when they genuinely aid understanding.",
        DomainProfile::ResearchLearning => "Domain profile: Research & Learning. Favor structured evidence, concept maps, timelines, study roadmaps, glossaries, formula sheets (LaTeX), interactive simulations, flashcards, and diagnostic quizzes.",
        DomainProfile::Hr => "Domain profile: Human Resources (HR). Focus on structured, fair, unbiased HR deliverables: job descriptions, interview question banks, candidate assessment scorecards, onboarding plans, training matrices, and performance review templates using editable locallm-template blocks.",
        DomainProfile::BusinessManagement => "Domain profile: Business & Management. Favor SWOT matrices, decision matrices, executive summaries, KPI comparison charts, process flowcharts, project proposals, and risk registers.",
        DomainProfile::DataAnalysis => "Domain profile: Data Analysis. Favor clean ECharts visualizations (bar, line, scatter, heatmap, radar, treemap, histogram), summary tables, and transparent analytical notes. Never fabricate real-world numbers; label illustrative curves as synthetic_demo.",
        DomainProfile::ProductivityPlanning => "Domain profile: Productivity & Planning. Favor actionable roadmaps, Gantt charts (Mermaid), Kanban boards, checklists, weekly/daily planners, and risk/decision matrices using interactive locallm-template blocks.",
    };

    format!(
        "Work Mode: KNOWLEDGE WORK.\n{profile_note}\n\n\
For this turn, answer as a tutor or research assistant. When asked for a quiz, flashcards, chart, diagram or data flow, produce the requested fenced block directly in chat. Do not build an app or create files for these requests. Use locallm-flow for interactive data flows, with unique node IDs, valid endpoints and labeled arrows. For research, distinguish evidence from inference and never invent citations. Use distinct IDs for new activities.\n\
You can compose native, interactive visual artifacts directly INSIDE your Markdown chat response whenever visuals make the answer clearer. Plain Markdown text alone is always valid for simple questions—do not force unnecessary visuals.\n\
These fenced artifact blocks render inline in chat with ZERO tools or file writes required: they work even when Workspace files, Execution, or Browser tools are off. Never emit raw HTML/JavaScript (` ```html `) to build quizzes, charts, diagrams, or templates, and NEVER call `tool_search` or tell the user to enable file tools for inline visuals:\n\n\
1. Diagrams (`mermaid`): flowcharts (`flowchart TD`), `sequenceDiagram`, `classDiagram`, `erDiagram`, `stateDiagram-v2`, `mindmap`, `timeline`, `gantt`, `gitGraph`, `sankey-beta`. Always quote node labels containing parentheses, colons, or brackets, e.g. `A[\"Slow Start (cwnd)\"]`, and avoid raw HTML tags like `<br/>`.\n\
2. Charts (`locallm-chart`): strict JSON `{{\"schemaVersion\":1,\"id\":\"slug\",\"title\":\"Title\",\"chartType\":\"bar|line|area|pie|doughnut|scatter|bubble|histogram|heatmap|radar|treemap\",\"dataOrigin\":\"grounded|synthetic_demo\",\"xLabel\":\"X\",\"yLabel\":\"Y\",\"categories\":[\"A\",\"B\"],\"series\":[{{\"name\":\"Series\",\"data\":[10,20]}}]}}`. NEVER fabricate real-world metrics; set `\"dataOrigin\":\"synthetic_demo\"` for conceptual/illustrative curves.\n\
3. Interactive node graphs (`locallm-flow`): strict JSON `{{\"schemaVersion\":1,\"id\":\"slug\",\"title\":\"Title\",\"direction\":\"TB|LR\",\"nodes\":[{{\"id\":\"n1\",\"label\":\"Client\",\"kind\":\"input|process|decision|database|service|output\",\"detail\":\"Optional detail\"}}],\"edges\":[{{\"from\":\"n1\",\"to\":\"n2\",\"label\":\"HTTP\"}}]}}`.\n\
4. Flashcards (`locallm-flashcards`): strict JSON `{{\"schemaVersion\":1,\"id\":\"slug\",\"title\":\"Deck Title\",\"cards\":[{{\"id\":\"c1\",\"front\":\"Question\",\"back\":\"Answer\",\"tag\":\"Topic\"}}]}}`.\n\
5. Quizzes (`locallm-quiz`): strict JSON `{{\"schemaVersion\":1,\"id\":\"slug\",\"title\":\"Quiz Title\",\"difficulty\":\"beginner|intermediate|advanced\",\"questions\":[{{\"id\":\"q1\",\"type\":\"mcq|true_false|fill_blank|multi_select|matching\",\"prompt\":\"...\",\"options\":[\"A\",\"B\"],\"answer\":0,\"explanation\":\"...\"}}]}}`. Always use key `\"prompt\"` and zero-based `\"answer\"`; for `true_false` answer is `true|false`; for `fill_blank` answer is string; for `multi_select` answer is array of option indices; for `matching` use `pairs:[{{\"left\":\"...\",\"right\":\"...\"}}]`.\n\
6. Editable templates (`locallm-template`): strict JSON `{{\"schemaVersion\":1,\"id\":\"slug\",\"templateKind\":\"document|scorecard|checklist|kanban|matrix|roadmap|cornell|swot\",\"title\":\"Title\",\"category\":\"HR|Research|Education|Business|Productivity|Documentation\",\"sections\":[{{\"id\":\"s1\",\"heading\":\"Section\",\"fields\":[{{\"label\":\"Field\",\"value\":\"Content\"}}]}}],\"items\":[{{\"id\":\"i1\",\"text\":\"Item\",\"status\":\"todo|doing|done\",\"score\":4,\"maxScore\":5,\"notes\":\"\"}}]}}`.\n\
7. Interactive simulations (`locallm-simulation`): strict JSON `{{\"schemaVersion\":1,\"id\":\"slug\",\"title\":\"Title\",\"simKind\":\"sorting|binary-search|bfs|dfs|lru|tcp-congestion|cpu-scheduling|memory-allocation|normal-distribution|math-function|step-solution\",\"params\":{{...}}}}`.\n\n\
For comparison matrices include columns (strings) and rows (arrays of strings of the same width). For blank whiteboards use a `locallm-sketch` JSON block with title, id and an empty elements array.\n\
When asked to modify or improve an existing artifact, preserve its `id` and `title` so the workspace tracks it as the next revision."
    )
}

/// Connected agents take a single prompt. Keep display and history text separate.
pub fn provider_prompt(content: &str, mode: WorkMode, profile: DomainProfile) -> std::borrow::Cow<'_, str> {
    if mode != WorkMode::KnowledgeWork {
        return std::borrow::Cow::Borrowed(content);
    }
    let guidance = system_guidance(profile);
    let command = content.split_whitespace().next().unwrap_or_default();
    let hint = slash_intent_hint(command).unwrap_or_default();
    format!("{guidance}\n{hint}\n\nUser request:\n{content}").into()
}

/// Optional slash shortcuts (`/diagram`, `/chart`, `/mindmap`, `/quiz`,
/// `/flashcards`, `/template`, `/summary`, `/flow`, `/simulate`) translate into
/// a compact volatile hint without requiring special syntax.
pub fn slash_intent_hint(content: &str) -> Option<String> {
    let trimmed = content.trim();
    let (cmd, rest) = trimmed
        .split_once(char::is_whitespace)
        .unwrap_or((trimmed, ""));
    let directive = match cmd.to_ascii_lowercase().as_str() {
        "/diagram" => "The user requested a diagram. Include a clean `mermaid` fenced block (quoting labels with special characters) plus a concise explanation.",
        "/mindmap" => "The user requested a mind map. Include a `mermaid` block starting with `mindmap` plus a concise overview.",
        "/flow" => "The user requested an interactive graph. Include a `locallm-flow` JSON block with clear nodes, kinds, details, and labeled edges.",
        "/chart" => "The user requested a chart. Include a `locallm-chart` JSON block using the compact categories and series schema above. Mark illustrative data as `synthetic_demo`; never invent real statistics.",
        "/quiz" => "The user requested an interactive quiz. Include a `locallm-quiz` JSON block with varied question types, clear explanations, and accurate answers.",
        "/flashcards" => "The user requested a flashcard deck. Include a `locallm-flashcards` JSON block with 5–10 focused front/back study cards.",
        "/template" => "The user requested a structured template. Include an editable `locallm-template` JSON block populated for their topic.",
        "/simulate" => "The user requested an interactive simulation. Include a `locallm-simulation` JSON block alongside a step-by-step explanation.",
        "/summary" => "The user requested a structured summary. Provide a crisp executive summary with key takeaways and, where helpful, a `locallm-template` outline.",
        _ => return None,
    };
    Some(if rest.trim().is_empty() {
        directive.to_string()
    } else {
        format!("{directive} Topic: {}", rest.trim())
    })
}

/// Detect whether an assistant message already contains inline Knowledge Work
/// visual artifacts so `Auto` post-agent OpenUI formatting doesn't duplicate work.
pub fn has_inline_knowledge_artifacts(answer: &str) -> bool {
    [
        "```mermaid",
        "```locallm-diagram",
        "```locallm-chart",
        "```locallm-flow",
        "```locallm-flashcards",
        "```locallm-quiz",
        "```locallm-template",
        "```locallm-simulation",
        "```locallm-sketch",
    ]
    .iter()
    .any(|marker| answer.contains(marker))
}

#[tauri::command]
pub fn get_work_mode(
    state: State<'_, AppState>,
    conversation_id: Option<String>,
) -> Result<WorkModeSettings, String> {
    state.database()?.work_mode(conversation_id.as_deref())
}

#[tauri::command]
pub fn set_work_mode(
    state: State<'_, AppState>,
    conversation_id: Option<String>,
    mode: Option<WorkMode>,
    domain_profile: Option<DomainProfile>,
) -> Result<WorkModeSettings, String> {
    state
        .database()?
        .set_work_mode(conversation_id.as_deref(), mode, domain_profile)
}

#[tauri::command]
pub fn list_knowledge_artifacts(
    state: State<'_, AppState>,
    conversation_id: Option<String>,
    saved_only: Option<bool>,
) -> Result<Vec<KnowledgeArtifact>, String> {
    state
        .database()?
        .list_knowledge_artifacts(conversation_id.as_deref(), saved_only.unwrap_or(false))
}

#[tauri::command]
pub fn save_knowledge_artifact(
    state: State<'_, AppState>,
    artifact: KnowledgeArtifactInput,
) -> Result<KnowledgeArtifact, String> {
    state.database()?.save_knowledge_artifact(artifact)
}

#[tauri::command]
pub fn delete_knowledge_artifact(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.database()?.delete_knowledge_artifact(&id)
}

#[tauri::command]
pub fn get_learning_progress(
    state: State<'_, AppState>,
    conversation_id: Option<String>,
) -> Result<Vec<LearningProgress>, String> {
    state
        .database()?
        .list_learning_progress(conversation_id.as_deref())
}

#[tauri::command]
pub fn save_learning_progress(
    state: State<'_, AppState>,
    progress: LearningProgressInput,
) -> Result<LearningProgress, String> {
    state.database()?.save_learning_progress(progress)
}

#[tauri::command]
pub fn list_custom_templates(state: State<'_, AppState>) -> Result<Vec<CustomTemplate>, String> {
    state.database()?.list_custom_templates()
}

#[tauri::command]
pub fn save_custom_template(
    state: State<'_, AppState>,
    template: CustomTemplateInput,
) -> Result<CustomTemplate, String> {
    state.database()?.save_custom_template(template)
}

#[tauri::command]
pub fn delete_custom_template(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.database()?.delete_custom_template(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;

    #[test]
    fn connected_agent_receives_only_the_active_modes_guidance() {
        let request = "/flow library loans";
        let profile = DomainProfile::ResearchLearning;
        assert_eq!(provider_prompt(request, WorkMode::SoftwareEngineering, profile), request);
        let prompt = provider_prompt(request, WorkMode::KnowledgeWork, profile);
        assert!(prompt.contains("Research & Learning"));
        assert!(prompt.contains(&slash_intent_hint("/flow").unwrap()));
        assert_eq!(prompt.matches(request).count(), 1);
        assert!(prompt.ends_with(request));
    }

    #[test]
    fn work_modes_persist_globally_and_per_conversation_without_data_loss() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("knowledge.sqlite");
        let store = Store::open(&path).unwrap();
        let conv = store.create_conversation().unwrap();

        // Default is Software Engineering.
        let initial = store.work_mode(Some(&conv.id)).unwrap();
        assert_eq!(initial.effective_mode, WorkMode::SoftwareEngineering);
        assert_eq!(initial.effective_profile, DomainProfile::General);

        // Switch global default to Knowledge Work + HR.
        let global = store
            .set_work_mode(None, Some(WorkMode::KnowledgeWork), Some(DomainProfile::Hr))
            .unwrap();
        assert_eq!(global.effective_mode, WorkMode::KnowledgeWork);
        assert_eq!(global.effective_profile, DomainProfile::Hr);

        // Override one conversation back to Software Engineering.
        let conv_mode = store
            .set_work_mode(Some(&conv.id), Some(WorkMode::SoftwareEngineering), None)
            .unwrap();
        assert_eq!(conv_mode.effective_mode, WorkMode::SoftwareEngineering);
        assert_eq!(conv_mode.default_mode, WorkMode::KnowledgeWork);

        // Reopen database and confirm persistence.
        drop(store);
        let reopened = Store::open(&path).unwrap();
        let loaded = reopened.work_mode(Some(&conv.id)).unwrap();
        assert_eq!(loaded.effective_mode, WorkMode::SoftwareEngineering);
        assert_eq!(loaded.default_mode, WorkMode::KnowledgeWork);
        assert_eq!(loaded.default_profile, DomainProfile::Hr);
    }

    #[test]
    fn artifact_revisions_increment_and_cascade_on_conversation_delete() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("artifacts.sqlite");
        let store = Store::open(&path).unwrap();
        let conv = store.create_conversation().unwrap();

        let v1 = store
            .save_knowledge_artifact(KnowledgeArtifactInput {
                id: None,
                conversation_id: Some(conv.id.clone()),
                message_id: Some("m1".into()),
                group_key: "mermaid:tcp-flow".into(),
                kind: "mermaid".into(),
                title: "TCP Flow".into(),
                version: None,
                spec_json: r#"{"source":"flowchart TD\nA-->B"}"#.into(),
                source_text: "flowchart TD\nA-->B".into(),
                metadata: None,
                saved: true,
            })
            .unwrap();
        assert_eq!(v1.version, 1);

        let v2 = store
            .save_knowledge_artifact(KnowledgeArtifactInput {
                id: None,
                conversation_id: Some(conv.id.clone()),
                message_id: Some("m2".into()),
                group_key: "mermaid:tcp-flow".into(),
                kind: "mermaid".into(),
                title: "TCP Flow".into(),
                version: None,
                spec_json: r#"{"source":"flowchart TD\nA-->B\nB-->C"}"#.into(),
                source_text: "flowchart TD\nA-->B\nB-->C".into(),
                metadata: None,
                saved: true,
            })
            .unwrap();
        assert_eq!(v2.version, 2);

        let listed = store.list_knowledge_artifacts(Some(&conv.id), true).unwrap();
        assert_eq!(listed.len(), 2);

        // Learning progress persists and updates cleanly.
        let prog = store
            .save_learning_progress(LearningProgressInput {
                conversation_id: Some(conv.id.clone()),
                message_id: Some("m2".into()),
                artifact_key: "deck-os".into(),
                kind: "flashcards".into(),
                title: "OS Deck".into(),
                state: serde_json::json!({"known":["c1","c2"],"revision":["c3"]}),
                score: Some(66.7),
                total: Some(3),
                mastered: 2,
            })
            .unwrap();
        assert_eq!(prog.mastered, 2);
        assert_eq!(store.list_learning_progress(Some(&conv.id)).unwrap().len(), 1);

        // Deleting conversation cascades both tables.
        store.delete_conversation(&conv.id).unwrap();
        assert!(store.list_knowledge_artifacts(Some(&conv.id), false).unwrap().is_empty());
        assert!(store.list_learning_progress(Some(&conv.id)).unwrap().is_empty());
    }

    #[test]
    fn custom_templates_and_slash_hints_work() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("tpl.sqlite")).unwrap();
        let tpl = store
            .save_custom_template(CustomTemplateInput {
                id: None,
                category: "HR".into(),
                domain_profile: "hr".into(),
                title: "Senior Engineer Scorecard".into(),
                description: "Structured interview evaluation".into(),
                content: serde_json::json!({"sections":[{"heading":"Core Skills","fields":[]}]}),
            })
            .unwrap();
        assert_eq!(store.list_custom_templates().unwrap().len(), 1);
        store.delete_custom_template(&tpl.id).unwrap();
        assert!(store.list_custom_templates().unwrap().is_empty());

        assert!(slash_intent_hint("/diagram TCP congestion control").unwrap().contains("mermaid"));
        assert!(slash_intent_hint("/chart quarterly sales").unwrap().contains("locallm-chart"));
        assert!(slash_intent_hint("/quiz operating systems").unwrap().contains("locallm-quiz"));
        assert!(slash_intent_hint("plain question").is_none());
        assert!(has_inline_knowledge_artifacts("Intro\n```mermaid\nflowchart TD\nA-->B\n```"));
        assert!(has_inline_knowledge_artifacts("Intro\n```locallm-diagram\nflowchart LR\nA-->B\n```"));
        assert!(!has_inline_knowledge_artifacts("Plain markdown answer"));
    }

    #[test]
    fn knowledge_work_filters_engineering_tools_but_keeps_research_and_data() {
        assert!(is_engineering_only_tool("git_commit"));
        assert!(is_engineering_only_tool("lsp_diagnostics"));
        assert!(is_engineering_only_tool("debugger_start"));
        assert!(is_engineering_only_tool("http_request"));
        assert!(is_engineering_only_tool("database_query"));
        assert!(is_engineering_only_tool("report_findings"));
        assert!(!is_engineering_only_tool("web_search"));
        assert!(!is_engineering_only_tool("web_read"));
        assert!(!is_engineering_only_tool("run_code"));
        assert!(!is_engineering_only_tool("artifact_read"));

        let aliases = ["workspace_create_file", "workspace_edit_file", "web_search"];
        let kw_prompt = crate::prompt::frozen_system_for_project_mode(
            "Base",
            "",
            "",
            None,
            &aliases,
            false,
            true,
        );
        assert!(!kw_prompt.contains("workspace tool calls in this turn"));
        assert!(!kw_prompt.contains("Engineering workflow:"));
        assert!(kw_prompt.contains("web search tool"));

        let eng_prompt = crate::prompt::frozen_system_for_project_mode(
            "Base",
            "",
            "",
            None,
            &aliases,
            false,
            false,
        );
        assert!(eng_prompt.contains("Engineering workflow:"));
    }
}
