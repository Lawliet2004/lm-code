import { terminalInput } from './terminalInput';
import { listen } from '@tauri-apps/api/event';
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import type {
  Project, TaskMeta, WorkspaceIndex, ProviderHubSnapshot, ProviderInstanceStatus,
  ArtifactRecord,
  Bootstrap,
  ChatEvent,
  TodoItem,
  ConnectorView,
  Conversation,
  ConversationTools,
  ExecutionConfig,
  Message,
  ModelSelection,
  Preferences,
  RememberedTools,
  RunRecord,
  RuntimeConfig,
  RuntimeStatus,
  SessionEvent,
  Hit,
  SkillDependencyStatus,
  SkillUpdateStatus,
  SkillView,
  ToolSelection,
  PreflightBreakdown,
  Preset,
  CompactionOutcome,
  CompactionStatus,
  WebSearchConfig,
  ProviderConnection,
  ProviderDraft,
  RemoteModel,
  ProviderTestResult,
  PermissionRuleView,
  SnapshotView,
  StagedRevertView,
  RevertReportView,
  PluginView,
  DetectedEditor,
} from './types';

export interface MemoryFact {
  id: string;
  scope: string;
  fact: string;
  source: string;
  createdAt: number;
  updatedAt: number;
}

export const nativeAvailable = isTauri();
export interface TerminalEvent {
  type: 'output' | 'exit' | 'meta';
  data?: string;
  code?: number;
  seq?: number;
  cwd?: string | null;
  home?: string | null;
  title?: string | null;
  processName?: string | null;
}
export interface ClipboardImage { name: string; mimeType: string; base64: string; size: number }
export type DroppedPathItem =
  | { kind: 'directory'; path: string; name: string }
  | { kind: 'image'; path: string; name: string; size: number; mimeType: string; imageUrl: string }
  | { kind: 'media'; path: string; name: string; size: number; mimeType: string; mediaUrl: string }
  | { kind: 'text'; path: string; name: string; size: number; content: string }
  | { kind: 'error'; path: string; name: string; message: string };
export interface EditorDocument { content: string; sha256: string }
export interface MediaDocument { mimeType: string; base64: string; sizeBytes: number; sha256: string; totalPages?: number; encrypted?: boolean }
export interface PreviewTextRun { text: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; code?: boolean }
export type PreviewDocBlock =
  | { kind: 'heading'; level: number; text: string; runs?: PreviewTextRun[] }
  | { kind: 'paragraph'; text: string; runs?: PreviewTextRun[]; listLevel?: number; listOrdered?: boolean }
  | { kind: 'table'; rows: string[][] };
export interface PreviewSpreadsheetSheet { name: string; rows: string[][]; totalRows: number; totalCols: number; truncated: boolean }
export type PreviewSlideBlock =
  | { kind: 'paragraph'; text: string; level: number; bullet: boolean }
  | { kind: 'table'; rows: string[][] };
export interface PreviewPresentationSlide { number: number; title: string; blocks: PreviewSlideBlock[]; notes?: string }
export interface PreviewArchiveEntry { name: string; size: number; compressedSize: number; isDir: boolean }
export interface PreviewHexRow { offset: string; hex: string; ascii: string }
export type FilePreviewPayload =
  | { kind: 'text'; content: string; sha256?: string; sizeBytes: number; encoding: string; lineEnding: string; editable: boolean; truncated: boolean; mimeType: string; detectedFormat: string }
  | { kind: 'image'; mimeType: string; base64: string; sizeBytes: number; sha256?: string; width?: number; height?: number; detectedFormat: string }
  | { kind: 'pdf'; mimeType: string; base64: string; sizeBytes: number; sha256?: string; totalPages?: number; encrypted?: boolean; detectedFormat: string }
  | { kind: 'spreadsheet'; detectedFormat: string; mimeType: string; sizeBytes: number; sha256?: string; sheets: PreviewSpreadsheetSheet[]; truncated: boolean; note?: string; convertedFrom?: string }
  | { kind: 'word'; detectedFormat: string; mimeType: string; sizeBytes: number; sha256?: string; title?: string; author?: string; modified?: string; blocks: PreviewDocBlock[]; plainText: string; truncated: boolean; note?: string; convertedFrom?: string }
  | { kind: 'presentation'; detectedFormat: string; mimeType: string; sizeBytes: number; sha256?: string; width?: number; height?: number; slides: PreviewPresentationSlide[]; truncated: boolean; note?: string; convertedFrom?: string }
  | { kind: 'media'; mediaKind: 'audio' | 'video'; mimeType: string; base64: string; sizeBytes: number; sha256?: string; detectedFormat: string }
  | { kind: 'archive'; detectedFormat: string; mimeType: string; sizeBytes: number; sha256?: string; entryCount: number; truncated: boolean; entries: PreviewArchiveEntry[] }
  | { kind: 'binary'; detectedFormat: string; mimeType: string; sizeBytes: number; sha256?: string; hexPreview: PreviewHexRow[]; previewBytes: number; note: string };
export interface PdfTextPage { page: number; chars?: number; text?: string; error?: string }
export interface PdfTextResult { pages: PdfTextPage[]; totalPages: number; returnedPages: [number, number]; truncated: boolean; extraction: string }
export type EditorMutation =
  | { kind: 'createFile' | 'createDirectory'; path: string }
  | { kind: 'rename'; path: string; name: string }
  | { kind: 'delete'; path: string; directory: boolean; recursive: boolean };
export interface LocalServerConfig {
  id: string;
  name: string;
  executable: string;
  arguments: string[];
  workingDirectory: string;
  environment: Record<string, string>;
}
export interface ModelInstallStatus {
  busy: boolean;
  phase: string;
  received: number;
  total: number;
  path: string | null;
  error: string | null;
}
export interface ModelDownloadInfo {
  filename: string;
  bytes: number;
  sha256: string;
  destination: string;
  availableBytes: number;
  requiredBytes: number;
  destinationExists: boolean;
}

export const api = {
  getOwnedProcess: (conversationId: string, id: string, cursor: number) => invoke<import('./ownedProcess').ProcessSnapshot>('get_owned_process', { conversationId, id, cursor }),
  stopOwnedProcess: (conversationId: string, id: string) => invoke<import('./ownedProcess').ProcessSnapshot>('stop_owned_process', { conversationId, id }),
  rejectPresentation: (conversationId:string,messageId:string,program:string) => invoke<void>('reject_presentation',{conversationId,messageId,program}),
  getPresentationMode: (conversationId: string | null) => invoke<import('./types').PresentationModes>('get_presentation_mode', { conversationId }),
  setPresentationMode: (conversationId: string | null, mode: import('./types').PresentationMode | null) => invoke<void>('set_presentation_mode', { conversationId, mode }),
  saveVisualState: (conversationId: string, messageId: string, visualState: Record<string, unknown>) => invoke<void>('save_visual_state', { conversationId, messageId, visualState }),
  getAutomationConfig: () => invoke<import('./types').AutomationConfig>('get_automation_config'),
  saveAutomationConfig: (config: import('./types').AutomationConfig) => invoke<void>('save_automation_config', { config }),
  installBrowserEngine: () => invoke<import('./types').AutomationConfig>('install_browser_engine'),
  automationDiagnostics: (config: import('./types').AutomationConfig) => invoke<{ browser: { available: boolean; message: string }; computer: Record<string, unknown> }>('automation_diagnostics', { config }),
  resetAutomation: () => invoke<void>('reset_automation'),
  workspaceIndex: () => invoke<WorkspaceIndex>('workspace_index'),
  projectBranches: (projectIds: string[]) => invoke<Record<string, string>>('project_branches', { projectIds }),
  projectRepositories: () => invoke<Record<string, string>>('project_repositories'),
  saveProject: (project: Project) => invoke<WorkspaceIndex>('save_project', { project }),
  removeProject: (id: string) => invoke<WorkspaceIndex>('remove_project', { id }),
  saveTaskMeta: (id: string, meta: TaskMeta) => invoke<WorkspaceIndex>('save_task_meta', { id, meta }),
  workspaceInspect: (path: string, directory: boolean, root?: string) => invoke<{ entries?: {name: string; kind: string}[]; content?: string; truncated?: boolean; totalLines?: number; workspaceId?: string; root?: string }>('workspace_inspect', { path, directory, root }),
  workspaceSearch: (query: string, root?: string) => invoke<{ results: { path: string; kind: string }[]; truncated: boolean; truncation?: 'result' | 'scan' | 'depth' | null; workspaceId?: string; root?: string }>('workspace_search', { query, root }),
  workspaceGit: (branch?: string, root?: string) => invoke<import('./types').GitReview>('workspace_git', { branch, root }),
  workspaceGitAction: <T = import('./types').GitReview>(root: string, request: import('./types').GitAction) => invoke<T>('workspace_git_action', { root, request }),
  editorRead: (root: string, path: string) => invoke<EditorDocument>('editor_read', { root, path }),
  editorReadMedia: (root: string, path: string) => invoke<MediaDocument>('editor_read_media', { root, path }),
  editorReadPdfText: (root: string, path: string, page?: number, count?: number) => invoke<PdfTextResult>('editor_read_pdf_text', { root, path, page, count }),
  editorPreviewFile: (root: string, path: string, allowConverter?: boolean) => invoke<FilePreviewPayload>('editor_preview_file', { root, path, allowConverter }),
  editorSave: (root: string, path: string, content: string, expectedSha256: string) => invoke<EditorDocument>('editor_save', { root, path, content, expectedSha256 }),
  editorMutate: (root: string, mutation: EditorMutation) => invoke<string>('editor_mutate', { root, mutation }),
  registerHtmlPreview: (html: string) => invoke<{ id: string; url: string }>('register_html_preview', { html }),
  releaseHtmlPreview: (id: string) => invoke<void>('release_html_preview', { id }),
  terminalOpen: (cols: number, rows: number, root?: string) => invoke<{ id: string; cwd?: string | null; home?: string | null }>('terminal_open', { cols, rows, root }),
  terminalAttach: (id: string, onEvent: (event: TerminalEvent) => void) => {
    const channel = new Channel<TerminalEvent>(); channel.onmessage = onEvent;
    return invoke<{
      id: string;
      exited: boolean;
      cwd?: string | null;
      home?: string | null;
      title?: string | null;
      processName?: string | null;
    }>('terminal_attach', { id, channel });
  },
  terminalAck: (id: string, seq: number) => invoke<void>('terminal_ack', { id, seq }),
  terminalInput,
  terminalResize: (id: string, cols: number, rows: number) => invoke<void>('terminal_resize', { id, cols, rows }),
  terminalClose: (id: string) => invoke<void>('terminal_close', { id }),
  browserShow: (label: string, x: number, y: number, width: number, height: number) => invoke<void>('browser_show', { label, x, y, width, height }),
  browserHide: (label: string) => invoke<void>('browser_hide', { label }),
  browserClose: (label: string) => invoke<void>('browser_close', { label }),
  browserNavigate: (label: string, url: string) => invoke<void>('browser_navigate', { label, url }),
  browserReload: (label: string) => invoke<void>('browser_reload', { label }),
  browserGoBack: (label: string) => invoke<void>('browser_go_back', { label }),
  browserGoForward: (label: string) => invoke<void>('browser_go_forward', { label }),
  browserUrl: (label: string) => invoke<{
    url: string | null;
    title?: string | null;
    favicon?: string | null;
    loading?: boolean;
  }>('browser_url', { label }),
  browserHardReload: (label: string) => invoke<void>('browser_hard_reload', { label }),
  browserOpenDevtools: (label: string) => invoke<void>('browser_open_devtools', { label }),
  browserFind: (label: string, query: string, direction: 'next' | 'prev' | 'clear') => invoke<void>('browser_find', { label, query, direction }),
  browserSetZoom: (label: string, zoom: number) => invoke<number>('browser_set_zoom', { label, zoom }),
  browserClearCookies: (label: string) => invoke<void>('browser_clear_cookies', { label }),
  browserClearCache: (label: string) => invoke<void>('browser_clear_cache', { label }),
  browserOpenWindow: (label: string, url: string) => invoke<void>('browser_open_window', { label, url }),
  browserScreenshot: (label: string) => invoke<{ dataUrl: string }>('browser_screenshot', { label }),
  saveProvider: (draft: ProviderDraft) => invoke<ProviderConnection>('save_provider', { draft }),
  deleteProvider: (id: string) => invoke<void>('delete_provider', { id }),
  deleteProviderApiKey: (id: string) => invoke<void>('delete_provider_api_key', { id }),
  testProvider: (id: string) => invoke<ProviderTestResult>('test_provider', { id }),
  /** Test/list against an unsaved draft — nothing is written to the store or vault. */
  testProviderDraft: (draft: ProviderDraft) => invoke<ProviderTestResult>('test_provider_draft', { draft }),
  getHooks: () => invoke<import('./types').Hook[]>('get_hooks'),
  saveHooks: (hooks: import('./types').Hook[]) => invoke<void>('save_hooks', { hooks }),
  probeModelTools: (providerId: string, modelId: string) => invoke<{ verified: boolean; supported: boolean; detail: string; probedAt: string }>('probe_model_tools_command', { providerId, modelId }),
  listProviderModelsDraft: (draft: ProviderDraft) => invoke<RemoteModel[]>('list_provider_models_draft', { draft }),
  listProviderModels: (id: string) => invoke<ProviderConnection>('list_provider_models', { id }),
  testProviderInference: (id: string, modelId: string) => invoke<ProviderTestResult>('test_provider_inference', { id, modelId }),
  readLocalConnector: (id: string) => invoke<LocalServerConfig>('read_local_connector', { id }),
  saveLocalConnector: (server: LocalServerConfig) => invoke<void>('save_local_connector', { server }),
  removeLocalConnector: (id: string) => invoke<void>('remove_local_connector', { id }),
  getExecutionConfig: () => invoke<ExecutionConfig>('get_execution_config'),
  saveExecutionConfig: (config: ExecutionConfig) => invoke<void>('save_execution_config', { config }),
  detectInterpreters: () => invoke<ExecutionConfig>('detect_interpreters'),
  testInterpreter: (path: string) => invoke<string>('test_interpreter', { path }),
  getWorkspace: () => invoke<{ path: string }>('get_workspace'),
  setWorkspace: (path: string) => invoke<void>('set_workspace', { path }),
  setTaskWorkspace: (path: string, conversationId: string | null) => invoke<{ workspace: WorkspaceIndex; project: Project }>('set_task_workspace', { path, conversationId }),
  listSkills: () => invoke<SkillView[]>('list_skills'),
  installSkill: (id: string) => invoke<void>('install_skill', { id }),
  removeSkill: (id: string) => invoke<void>('remove_skill', { id }),
  setSkillActive: (id: string, active: boolean) => invoke<void>('set_skill_active', { id, active }),
  readSkillFile: (id: string, path: string) => invoke<string>('read_skill_file', { id, path }),
  skillDependencies: (id: string) => invoke<SkillDependencyStatus[]>('skill_dependencies', { id }),
  skillUpdateStatus: (id: string) => invoke<SkillUpdateStatus>('skill_update_status', { id }),
  listConnectors: () => invoke<ConnectorView[]>('list_connectors'),
  connectConnector: (id: string, apiToken?: string) => invoke<ConnectorView>('connect_connector', { id, apiToken }),
  disconnectConnector: (id: string, forget = false) => invoke<void>('disconnect_connector', { id, forget }),
  signInConnector: (id: string) => invoke<ConnectorView>('sign_in_connector', { id }),
  cancelConnectorSignIn: () => invoke<void>('cancel_connector_sign_in'),
  bootstrap: () => invoke<Bootstrap>('bootstrap'),
  createConversation: (projectId?: string | null, agent?: { harness: string; model?: string | null; reasoningEffort?: string | null; approvalMode?: string | null }) =>
    invoke<Conversation>('create_conversation', { projectId, agent }),
  forkConversation: (conversationId: string, throughMessageId: string) =>
    invoke<{ conversation: Conversation; workspace: WorkspaceIndex }>('fork_conversation', { conversationId, throughMessageId }),
  renameConversation: (id: string, title: string) => invoke<void>('rename_conversation', { id, title }),
  generateConversationTitle: (id: string, expectedTitle: string) => invoke<string | null>('generate_conversation_title', { id, expectedTitle }),
  deleteConversation: (id: string) => invoke<void>('delete_conversation', { id }),
  conversationTools: (id: string) => invoke<ConversationTools>('get_conversation_tools', { id }),
  saveConversationTools: (id: string, tools: ConversationTools) => invoke<void>('save_conversation_tools', { id, tools }),
  rememberedTools: () => invoke<RememberedTools>('get_remembered_tools'),
  saveRememberedTools: (tools: RememberedTools) => invoke<void>('save_remembered_tools', { tools }),
  preferredModel: () => invoke<ModelSelection>('preferred_model'),
  savePreferredModel: (selection: ModelSelection) => invoke<void>('save_preferred_model', { selection }),
  saveConversationModel: (id: string, selection: ModelSelection) => invoke<void>('save_conversation_model', { id, selection }),
  exportConversation: (id: string, path: string) => invoke<void>('export_conversation', { id, path }),
  usageHistory: (since: number) => invoke<import('./usage').UsageRow[]>('usage_history', { since }),
  antigravityUsageLimits: (instanceId: string) =>
    invoke<import('./usage').QuotaWindow[]>('antigravity_usage_limits', { instanceId }),
  messages: async (id: string) => {
    const [messages, presentations] = await Promise.all([
      invoke<Message[]>('get_messages', { id }),
      invoke<import('./types').PresentationRecord[]>('get_presentations', { conversationId: id }).catch(() => []),
    ]);
    return messages.map(message => ({ ...message, presentation: presentations?.find(p => p.messageId === message.id) }));
  },
  getConversationRun: (conversationId: string) => invoke<RunRecord | null>('get_conversation_run', { conversationId }),
  listActiveRuns: () => invoke<import('./types').ActiveRunSnapshot[]>('list_active_runs'),
  getPendingTurn: (conversationId: string) => invoke<import('./types').PendingTurn | null>('get_pending_turn', { conversationId }),
  discardPendingTurn: (conversationId: string, id: string) => invoke<void>('discard_pending_turn', { conversationId, id }),
  conversationWorktree: (conversationId: string) => invoke<{ original: string; path: string; branch: string; state?: 'creating' | 'active' | 'detached' } | null>('conversation_worktree', { conversationId }),
  enterConversationWorktree: (conversationId: string, name: string) => invoke<unknown>('enter_conversation_worktree', { conversationId, name }),
  exitConversationWorktree: (conversationId: string, action: 'keep' | 'remove') => invoke<unknown>('exit_conversation_worktree', { conversationId, action }),
  contextPreflight: (conversationId: string | null, draft: string, preset: string | null, connectorIds: string[], connectorTools: ToolSelection[], planMode = false, reasoningMode?: Preferences['reasoningMode'], presentationMode?: import('./types').PresentationMode, projectId?: string | null) =>
    invoke<{ available: boolean; reason?: string; breakdown?: PreflightBreakdown }>('context_preflight', { conversationId, draft, preset, connectorIds, connectorTools, planMode, reasoningMode, presentationMode, projectId }),
  getPreset: (conversationId: string) => invoke<Preset>('get_preset', { conversationId }),
  setPreset: (conversationId: string, preset: string) => invoke<Preset>('set_preset', { conversationId, preset }),
  compactConversation: (conversationId: string) => invoke<CompactionOutcome>('compact_conversation_cmd', { conversationId }),
  compactionStatus: (conversationId: string) => invoke<CompactionStatus>('compaction_status', { conversationId }),
  saveArtifactCopy: (path: string, content: string, mimeType: string) => invoke<void>('save_artifact_copy', { path, content, mimeType }),
  getArtifact: (id: string) => invoke<ArtifactRecord | null>('get_artifact', { id }),
  previewExecutionArtifact: (root: string, path: string, sha256: string) => invoke<{ content: string; mimeType: string }>('preview_execution_artifact', { root, path, sha256 }),
  saveConfig: (config: RuntimeConfig) => invoke<void>('save_runtime_config', { config }),
  savePreferences: (preferences: Preferences) => invoke<void>('save_preferences', { preferences }),
  loadModel: () => invoke<RuntimeStatus>('load_model'),
  unloadModel: () => invoke<RuntimeStatus>('unload_model'),
  documentIndexStatus: (root: string) => invoke<{ enabled: boolean; paths: string[]; updatedAt: number }>('document_index_status', { root }),
  saveDocumentIndex: (root: string, enabled: boolean, paths: string[]) => invoke<{ enabled: boolean; paths: string[]; updatedAt: number }>('save_document_index', { root, enabled, paths }),
  searchDocumentIndex: (root: string, query: string) => invoke<{ path: string; line: number; excerpt: string }[]>('search_document_index', { root, query }),
  sendMessage: (conversationId: string, content: string, onEvent: (event: ChatEvent) => void, connectorIds: string[] = [], connectorTools: ToolSelection[] = [], planMode = false, reasoningMode?: Preferences['reasoningMode'], recoveryId?: string, resumeFailedMessageId?: string, resumeTaskId?: string) => {
    const channel = new Channel<ChatEvent>();
    channel.onmessage = onEvent;
    return invoke<void>('send_message', { conversationId, content, channel, connectorIds, connectorTools, planMode, reasoningMode, recoveryId, resumeFailedMessageId, resumeTaskId });
  },
  cancelGeneration: (conversationId?: string) => invoke<void>('cancel_generation', { conversationId }),
  resumeGeneration: (conversationId: string, taskId?: string) => invoke<{ taskId: string; question: string; pending: string[]; completed: string[]; checkpoint: string }>('resume_generation', { conversationId, taskId }),
  resolveToolApproval: (id: string, allow: boolean) => invoke<void>('resolve_tool_approval', { id, allow }),
  resolveAskUser: (id: string, choice: string | null) => invoke<void>('resolve_ask_user', { id, choice }),
  resolveMcpInput: (id: string, action: 'accept' | 'decline' | 'cancel', content?: Record<string, unknown>) => invoke<void>('resolve_mcp_input', { requestId: id, action, content }),
  getTodos: (conversationId: string) => invoke<TodoItem[]>('get_todos', { conversationId }),
  clearTodos: (conversationId: string) => invoke<void>('clear_todos', { conversationId }),
  listSubagentRuns: (conversationId: string) => invoke<import('./types').SubagentRun[]>('list_subagent_runs', { conversationId }),
  interruptSubagent: (childRunId: string) => invoke<boolean>('interrupt_subagent', { childRunId }),
  listFacts: (scope: string, limit?: number) => invoke<MemoryFact[]>('list_facts', { scope, limit }),
  teachFact: (scope: string, fact: string) => invoke<MemoryFact>('teach_fact_cmd', { scope, fact }),
  forgetFact: (id: string) => invoke<boolean>('forget_fact', { id }),
  onSessionActivity: (conversationId: string, onActivity: (seq: number) => void) =>
    listen<{ conversationId: string; seq: number }>('lmcode://session-activity', event => {
      if (event.payload.conversationId === conversationId && Number.isSafeInteger(event.payload.seq)) onActivity(event.payload.seq);
    }),
  getSessionEvents: (conversationId: string, fromSeq?: number | null, limit?: number | null, page?: { beforeSeq?: number; latest?: boolean }) =>
    invoke<SessionEvent[]>('get_session_events', { conversationId, fromSeq, limit, ...page }),
  searchSessions: (query: string, limit?: number | null) =>
    invoke<Hit[]>('search_sessions', { query, limit }),
  getWebSearchConfig: () => invoke<WebSearchConfig>('get_web_search_config'),
  clearWebCache: () => invoke<{ cleared: boolean }>('clear_web_cache'),
  getOfflineMode: () => invoke<boolean>('get_offline_mode'),
  setOfflineMode: (enabled: boolean) => invoke<void>('set_offline_mode', { enabled }),
  saveWebSearchConfig: (config: WebSearchConfig) => invoke<void>('save_web_search_config', {
    enabled: config.enabled,
    mode: config.mode,
    provider: config.provider,
    searxngBaseUrl: config.searxngBaseUrl,
    googleApiKey: config.googleApiKey ?? '',
    googleCxId: config.googleCxId,
    searchFallbackEnabled: config.searchFallbackEnabled,
    clearGoogleApiKey: config.clearGoogleApiKey ?? false,
  }),
  webSearchHealth: (config?: WebSearchConfig) => invoke<Record<string, unknown>>('web_search_health', { config }),
  // The backend resolves the path inside the selected workspace before it
  // hands it to the operating system; the renderer cannot open an arbitrary
  // absolute path.
  openWorkspacePath: (path: string, root?: string | null) => invoke<void>('open_workspace_path', { path, root: root ?? null }),
  detectEditors: () => invoke<DetectedEditor[]>('detect_editors'),
  openInEditor: (editorId: string, path: string, root?: string | null) =>
    invoke<void>('open_in_editor', { editorId, path, root: root ?? null }),
  listPermissionRules: () => invoke<PermissionRuleView[]>('list_permission_rules'),
  savePermissionRules: (rules: PermissionRuleView[]) => invoke<void>('save_permission_rules', { rules }),
  listSnapshots: (conversationId: string) => invoke<SnapshotView[]>('list_snapshots', { conversationId }),
  getStagedRevert: (conversationId: string) => invoke<StagedRevertView | null>('get_staged_revert', { conversationId }),
  stageRevert: (conversationId: string, snapshotId: string) => invoke<StagedRevertView>('stage_revert', { conversationId, snapshotId }),
  discardRevert: (stagedId: string) => invoke<void>('discard_revert', { stagedId }),
  commitRevert: (stagedId: string) => invoke<RevertReportView>('commit_revert', { stagedId }),
  listPlugins: () => invoke<PluginView[]>('list_plugins'),
  savePlugin: (plugin: PluginView) => invoke<PluginView>('save_plugin', { plugin }),
  removePlugin: (name: string) => invoke<void>('remove_plugin', { name }),
  listKnowledgeArtifacts: (conversationId: string | null = null, savedOnly = false) =>
    invoke<import('./types').KnowledgeArtifactRecord[]>('list_knowledge_artifacts', {
      conversationId,
      savedOnly,
    }),
  saveKnowledgeArtifact: (artifact: import('./types').KnowledgeArtifactInput) =>
    invoke<import('./types').KnowledgeArtifactRecord>('save_knowledge_artifact', { artifact }),
  deleteKnowledgeArtifact: (id: string) =>
    invoke<void>('delete_knowledge_artifact', { id }),
  getLearningProgress: (conversationId: string | null = null) =>
    invoke<import('./types').LearningProgressRecord[]>('get_learning_progress', {
      conversationId,
    }),
  saveLearningProgress: (progress: import('./types').LearningProgressInput) =>
    invoke<import('./types').LearningProgressRecord>('save_learning_progress', { progress }),
  saveExternalHarnessConfig: (config: import('./types').ExternalHarnessConfig) =>
    invoke<import('./types').ExternalHarnessConfig>('save_external_harness_config', { config }),
  getConversationHarness: (conversationId: string | null = null) =>
    invoke<import('./types').ConversationHarnessState>('get_conversation_harness', { conversationId }),
  setConversationHarness: (
    conversationId: string,
    harness: string | null,
    options?: { model?: string | null; reasoningEffort?: string | null; approvalMode?: string | null },
  ) =>
    invoke<import('./types').ConversationHarnessState>('set_conversation_harness', {
      conversationId,
      harness,
      model: options?.model ?? null,
      reasoningEffort: options?.reasoningEffort ?? null,
      approvalMode: options?.approvalMode ?? null,
    }),
  getProviderHubSnapshot: (onUpdate?: (value: ProviderHubSnapshot | ProviderInstanceStatus) => void) => {
    const updates = new Channel<ProviderHubSnapshot | ProviderInstanceStatus>();
    if (onUpdate) updates.onmessage = onUpdate;
    return invoke<ProviderHubSnapshot>('get_provider_hub_snapshot', { updates });
  },
  saveProviderHubConfig: (config: import('./types').ProviderHubConfig) =>
    invoke<import('./types').ProviderHubConfig>('save_provider_hub_config', { config }),
  createProviderInstance: (input: import('./types').CreateProviderInstanceInput) =>
    invoke<import('./types').ProviderHubSnapshot>('create_provider_instance', { input }),
  upsertProviderInstance: (instance: import('./types').ProviderInstanceConfig) =>
    invoke<import('./types').ProviderHubSnapshot>('upsert_provider_instance', { instance }),
  removeProviderInstance: (instanceId: string) =>
    invoke<import('./types').ProviderHubSnapshot>('remove_provider_instance', { instanceId }),
  setProjectProviderOverride: (projectId: string, instanceId: string, enabled: boolean | null) =>
    invoke<import('./types').ProviderHubConfig>('set_project_provider_override', {
      projectId,
      instanceId,
      enabled,
    }),
  probeProviderInstance: (instanceId: string) =>
    invoke<import('./types').ProviderInstanceStatus>('probe_provider_instance', { instanceId }),
  testProviderInstance: (instanceId: string) =>
    invoke<import('./types').ProviderInstanceTestResult>('test_provider_instance', { instanceId }),
  startProviderAuth: (instanceId: string) =>
    invoke<import('./types').ProviderAuthFlowState>('start_provider_auth', { instanceId }),
  openProviderAuthTerminal: (instanceId: string) =>
    invoke<import('./types').ProviderAuthFlowState>('open_provider_auth_terminal', { instanceId }),
  submitProviderAuthInput: (instanceId: string, input: string) =>
    invoke<import('./types').ProviderAuthFlowState>('submit_provider_auth_input', {
      instanceId,
      input,
    }),
  cancelProviderAuth: (instanceId: string) =>
    invoke<import('./types').ProviderAuthFlowState>('cancel_provider_auth', { instanceId }),
  getProviderAuthState: (instanceId: string) =>
    invoke<import('./types').ProviderAuthFlowState>('get_provider_auth_state', { instanceId }),
  logoutProviderInstance: (instanceId: string) =>
    invoke<import('./types').ProviderInstanceStatus>('logout_provider_instance', { instanceId }),
  onProviderAuth: (onState: (state: import('./types').ProviderAuthFlowState) => void) =>
    listen<import('./types').ProviderAuthFlowState>('lmcode://provider-auth', event => {
      onState(event.payload);
    }),
  readClipboardImage: () => invoke<ClipboardImage | null>('read_clipboard_image'),
  readDroppedPaths: (paths: string[]) => invoke<DroppedPathItem[]>('read_dropped_paths', { paths }),
  voiceAgentGetConfig: () => invoke<import('./types').VoiceAgentConfig>('voice_agent_get_config'),
  voiceAgentSaveConfig: (config: import('./types').VoiceAgentConfig) =>
    invoke<import('./types').VoiceAgentConfig>('voice_agent_save_config', { config }),
  voiceAgentGetState: () => invoke<import('./types').VoiceStateSnapshot>('voice_agent_get_state'),
  voiceAgentAuthStatus: () => invoke<import('./types').VoiceAgentAuthStatus>('voice_agent_auth_status'),
  voiceAgentStartAuth: () => invoke<string>('voice_agent_start_auth'),
  voiceAgentDisconnectAuth: () => invoke<import('./types').VoiceAgentAuthStatus>('voice_agent_disconnect_auth'),
  voiceAgentListMicrophones: () => invoke<import('./types').AudioInputDevice[]>('voice_agent_list_microphones'),
  voiceAgentTestMicrophone: (device: string) =>
    invoke<import('./types').MicrophoneTestResult>('voice_agent_test_microphone', { device }),
  voiceAgentSetShortcutCapture: (capturing: boolean) =>
    invoke<void>('voice_agent_set_shortcut_capture', { capturing }),
  voiceAgentTrigger: (mode: 'new' | 'followup') => invoke<void>('voice_agent_trigger', { mode }),
  voiceAgentCancel: () => invoke<void>('voice_agent_cancel'),
  voiceAgentClearLastSession: () => invoke<import('./types').VoiceAgentConfig>('voice_agent_clear_last_session'),
  voiceAgentPillReady: () => invoke<import('./types').VoiceStateSnapshot>('voice_agent_pill_ready'),
  voiceAgentPillAction: (action: 'cancel' | 'stop') =>
    invoke<void>('voice_agent_pill_action', { action }),
  onVoiceState: (onState: (state: import('./types').VoiceStateSnapshot) => void) =>
    listen<import('./types').VoiceStateSnapshot>('lmcode://voice-agent-state', event => {
      onState(event.payload);
    }),
  onVoiceAuth: (onAuth: (status: import('./types').VoiceAgentAuthStatus) => void) =>
    listen<import('./types').VoiceAgentAuthStatus>('lmcode://voice-agent-auth', event => {
      onAuth(event.payload);
    }),
  onVoiceAgentUpdated: (onUpdate: (update: import('./types').VoiceAgentUpdateEvent) => void) =>
    listen<import('./types').VoiceAgentUpdateEvent>('lmcode://voice-agent-updated', event => {
      onUpdate(event.payload);
    }),
  onOpenConversation: (onOpen: (conversationId: string) => void) =>
    listen<{ conversationId: string }>('lmcode://open-conversation', event => {
      if (event.payload?.conversationId) onOpen(event.payload.conversationId);
    }),
  onOpenSettings: (onOpen: (page: string) => void) =>
    listen<{ page: string }>('lmcode://open-settings', event => {
      if (event.payload?.page) onOpen(event.payload.page);
    }),
};

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object') {
    const obj = error as Record<string, unknown>;
    if (typeof obj.message === 'string') return obj.message;
    if (typeof obj.error === 'string') return obj.error;
  }
  const text = String(error);
  return text === '[object Object]' ? 'An unexpected error occurred.' : text;
}

