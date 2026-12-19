export type CacheType = 'f16' | 'q8_0' | 'q4_0';

export interface RuntimeConfig {
  contextLength: number;
  gpuLayers: number;
  cpuThreads: number;
  batchSize: number;
  microBatchSize: number;
  flashAttention: boolean;
  cacheTypeK: CacheType;
  cacheTypeV: CacheType;
  offloadKvCache: boolean;
  mmap: boolean;
  visionEnabled: boolean;
  offloadProjector: boolean;
  inferenceSlots: number;
}

export const defaultRuntimeConfig: RuntimeConfig = {
  contextLength: 131072, gpuLayers: -1, cpuThreads: 6, batchSize: 512,
  microBatchSize: 128, flashAttention: true, cacheTypeK: 'q8_0', cacheTypeV: 'q8_0',
  offloadKvCache: true, mmap: true, inferenceSlots: 1, visionEnabled: true, offloadProjector: true,
};

export interface Conversation {
  id: string; title: string; updatedAt: number;
  providerId: string | null; modelId: string | null; providerSelectionRequired: boolean;
}
export type PresentationMode = 'auto' | 'text' | 'visual';
export interface PresentationRecord {
  messageId: string; format: 'markdown' | 'openui'; formatVersion: number;
  libraryVersion: string; sourceText: string; uiProgram: string;
  interactiveState: Record<string, unknown>;
  generationStatus: 'streaming' | 'complete' | 'interrupted' | 'error';
  diagnostic?: string | null;
}
export interface PresentationModes { defaultMode: PresentationMode; overrideMode: PresentationMode | null; effectiveMode: PresentationMode }
export interface Message {
  presentation?: PresentationRecord;
  metrics?: ResponseMetrics | null;
  error?: string | null;
  id: string; conversationId: string; role: 'user' | 'assistant' | 'tool';
  content: string; reasoning: string; status: 'complete' | 'streaming' | 'interrupted' | 'error' | 'paused'; createdAt: number;
}
export interface PendingTurn { id: string; conversationId: string; content: string; createdAt: number; resumeTaskId?: string }
export interface TaskOutcome {
  status?: string;
  stopReason?: string;
  taskId?: string | null;
  taskStatus?: string | null;
  delivered?: boolean;
  partial?: boolean;
  resumeTaskId?: string | null;
  pendingWork?: string[];
  unfinishedTodos?: unknown[];
  unfinishedTasks?: unknown[];
  unresolvedOperations?: { id: string; kind: string; error?: string | null }[];
  verification?: { status?: string };
}
export interface InferenceRound {
  phase?: string;
  usage: {
    inputTokens?: number | null; outputTokens?: number | null; cachedTokens?: number | null;
    cacheWriteTokens?: number | null; processedPromptTokens?: number | null;
    promptMs?: number | null; generationMs?: number | null;
    generationTokensPerSecond?: number | null; promptTokensPerSecond?: number | null;
  };
  firstVisibleAnswerMs?: number | null; reasoningMs?: number | null;
  firstTokenMs: number | null; durationMs: number; complete: boolean;
}
export interface ChildMetrics { runId: string; status: string; rounds: InferenceRound[] }
export interface ResponseMetrics { preparationMs?: number | null; toolsMs?: number | null; approvalMs?: number | null; reasoningEffort?: string; model: string; rounds: InferenceRound[]; totalMs: number; children?: ChildMetrics[] }
export interface InstalledModel {
  id: string; filename: string; path: string; bytes: number; repo: string | null;
  revision: string | null; files: string[]; complete: boolean; received?: number;
  projectorFilename?: string | null; projectorPath?: string | null;
}
export interface HubFile { filename: string; bytes: number; sha256: string }
export interface HubRepo { repo: string; revision: string; files: HubFile[] }
export interface HubSearchHit { id: string; downloads: number | null; likes: number | null }
export interface ModelMetadata {
  architecture: string | null; contextLength: number | null; blockCount: number | null;
  embeddingLength: number | null; headCount: number | null; headCountKv: number | null;
  keyLength: number | null; valueLength: number | null; fileBytes: number;
}
export interface Preferences {
  runtimePath: string; modelPath: string; projectorPath?: string; temperature: number; topP: number; maxTokens: number;
  reasoningMode?: 'auto' | 'quick' | 'think';
  generativeUi?: boolean;
  systemPrompt: string;
}
export interface RuntimeStatus { phase: 'stopped' | 'loading' | 'ready' | 'error'; message: string; modelPath: string | null; loadedConfig?: RuntimeConfig | null; effectiveContextLength?: number | null; gpuOffload?: { layers: number; totalLayers: number } | null; projector?: { path: string; offload: boolean; fileBytes: number } | null }
export type ToolSupport = 'unknown' | 'supported' | 'unsupported';
export interface ModelControls {
  source: 'configured' | 'provider-reported';
  endpointFingerprint?: string | null;
  temperature: ToolSupport; topP: ToolSupport; reasoningEffort: ToolSupport;
  toolChoice: ToolSupport; parallelToolCalls: ToolSupport; structuredOutput: ToolSupport;
  tokenLimitField: 'protocol-default' | 'max-tokens' | 'max-completion-tokens' | 'max-output-tokens';
}
export interface RemoteModel { supportsImages?: boolean; id: string; contextLength: number | null; maxOutputTokens: number | null; toolSupport: ToolSupport; controls?: ModelControls | null }
export type ApiFormat = 'openai-chat-completions' | 'openai-responses' | 'chatgpt-subscription' | 'grok-subscription' | 'freetoken-openai' | 'claude-messages';
export interface ProviderConnection {
  id: string; name: string; apiFormat: ApiFormat; baseUrl: string;
  verified: boolean; lastTestedAt: number | null; models: RemoteModel[]; hasApiKey: boolean;
}
export interface ProviderDraft {
  id?: string | null; name: string; apiFormat: ApiFormat; baseUrl: string;
  apiKey?: string | null; models: RemoteModel[];
}
export interface ProviderTestResult { verified: boolean; modelListSupported: boolean; models: string[]; message: string }
export interface ModelSelection { providerId: string | null; modelId: string }
export interface Bootstrap {
  pendingConversationIds?: string[];
  conversations: Conversation[]; config: RuntimeConfig; preferences: Preferences; runtime: RuntimeStatus;
  rememberedTools: RememberedTools; providers: ProviderConnection[]; preferredModel: ModelSelection;
}
export interface RememberedTools { sources: string[]; tools: ToolSelection[]; accessMode?: AccessMode }
export interface McpInputField {
  name: string; required?: boolean;
  kind: 'text' | 'number' | 'integer' | 'boolean' | 'select' | 'multi';
  title?: string; description?: string; default?: unknown;
  format?: string; minLength?: number; maxLength?: number;
  minimum?: number; maximum?: number;
  options?: { value: string; label?: string }[];
  minItems?: number; maxItems?: number;
}
export interface McpInputForm { message: string; fields: McpInputField[] }
export interface ToolApproval { installCommand?: string | null; purpose?: string | null; id: string; kind?: 'tool' | 'ask_user' | 'mcp_input' | 'plan_approval'; connector: string; localServerName?: string | null; name: string; arguments: Record<string, unknown>; form?: McpInputForm | null; closed?: boolean }
export interface ActiveRunSnapshot {
  conversationId: string;
  instanceId: string;
  phase: 'preparing' | 'queued' | 'running';
  cancellationRequested: boolean;
  state: string | null;
  activity: string | null;
  approvals: ToolApproval[];
}
export interface AskUserApproval extends ToolApproval { kind: 'ask_user'; }
export interface ContextUsage {
  inputTokens: number; responseReserve: number; contextLength: number; estimated?: boolean;
  cachedTokens?: number | null; cacheWriteTokens?: number | null; outputTokens?: number | null;
  cacheHitRate?: number | null; promptMs?: number | null; generationMs?: number | null;
}
export interface PreflightBreakdown { presentation?: {profile:string;minimumInputTokens:number;separateRequest:boolean;estimated:boolean;contextLength:number;responseReserve:number}; offeredToolCount?: number; total: number; instructions: number; tools: number; history: number; scratchpad?: number; draft: number; responseReserve: number; contextLength: number; exact: boolean; fits: boolean; notice?: string; overflow?: string }
export interface Preset {
  id: string;
  name: string;
  description: string;
  sources: string[];
  mcp: boolean;
  systemTime: boolean;
  skills: boolean;
  harness: string[];
}
export interface Checkpoint {
  conversationId: string;
  cutoff: number;
  artifactId: string;
  createdAt: number;
}
export interface CompactionOutcome {
  checkpoint: Checkpoint;
  droppedMessages: number;
  keptMessages: number;
  note: string;
}
export interface CompactionStatus {
  keepLast: number;
  checkpoint: Checkpoint | null;
}
export interface Project { id: string; name: string; path: string }
export interface TaskMeta { projectId: string | null; archived: boolean; pinned: boolean; sideChat?: boolean }
export interface WorkspaceIndex { projects: Project[]; tasks: Record<string, TaskMeta>; lastProjectId?: string | null; projectUsedAt?: Record<string, number> }
export type RunState =
  | 'preparing'
  | 'generating'
  | 'awaiting_approval'
  | 'executing_tools'
  | 'preparing_next_round'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'outcome_unknown';

export interface RunRecord {
  id: string;
  conversationId: string;
  status: RunState;
  modelProvider?: string | null;
  modelId?: string | null;
  checkpoint?: string | null;
  error?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface RunEvent {
  runId: string;
  seq: number;
  stepId: string;
  toolCallId?: string | null;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: number;
}

export interface ArtifactRecord {
  id: string;
  conversationId: string;
  runId?: string | null;
  toolName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  content: string;
  createdAt: number;
}

export type ToolStreamEvent =
  | { type: 'started'; toolCallId: string; toolName: string; arguments?: Record<string, unknown>; command?: string; language?: string; cwd?: string }
  | { type: 'outputChunk'; toolCallId: string; stream: 'stdout' | 'stderr' | string; chunk: string }
  | { type: 'finished'; toolCallId: string; exitCode?: number | null; durationMs: number; error?: string | null };
export interface Hit {
  conversationId: string;
  conversationTitle: string;
  messageId: string;
  role: string;
  excerpt: string;
  createdAt: number;
}

export interface TodoItem {
  text: string;
  status: 'pending' | 'in_progress' | 'completed' | string;
  updatedAt: number;
}

export interface ChatEvent {
  item?: SessionEvent;
  presentation?: PresentationRecord;
  notice?: string;
  messageId: string;
  content: string;
  reasoning: string;
  replaceDraft?: boolean;
  approval?: ToolApproval | null;
  context?: ContextUsage;
  runId?: string;
  stepId?: string;
  seq?: number;
  state?: RunState | 'queued';
  activity?: string;
  elapsedSecs?: number;
  roundIndex?: number;
  toolStream?: ToolStreamEvent;
}
export interface ToolView { name: string; description: string; inputSchema: Record<string, unknown> }
export interface ToolSelection { connectorId: string; toolName: string }
export interface ConnectorView {
  id: string; description: string; url: string; authType: 'none' | 'apiKey' | 'oauth' | 'local';
  connected: boolean; hasCredential: boolean; tools: ToolView[]; connectionError?: string;
}
export interface SkillView {
  id: string; description: string; repo: string; revision: string; sourcePath: string;
  files: { path: string; size: number; sha256: string }[]; installed: boolean; active: boolean;
}
export interface SkillDependencyStatus {
  dependency: { kind: string; name: string; detail: string };
  satisfied: boolean; remedy: string;
}
export interface SkillUpdateStatus {
  id: string; installedRevision: string | null; catalogRevision: string;
  updateAvailable: boolean; intact: boolean; problem: string | null;
}
export interface ExecutionPolicy {
  enabled: boolean; timeoutSeconds: number; workingDirectory: string;
  environment: Record<string, string>; alwaysAsk: boolean;
  memoryLimitMib?: number | null;
}
export interface WeatherConfig { enabled: boolean; location: string; temperatureUnit: 'celsius' | 'fahrenheit' }
export interface GitRemote { name: string; url: string }
export interface GitStashEntry { index: number; refName: string; message: string }
export interface GitWorktreeEntry { path: string; head: string; branch: string; bare: boolean; detached: boolean; main: boolean }
export interface GitIdentity { name: string; email: string }
export interface GitCommitDiff { id: string; shortId: string; author: string; date: string; subject: string; truncated?: boolean; diff: string }
export interface GitPullRequest { number: number; title: string; state: string; url: string; headRefName: string; author?: { login?: string } }
export interface GitReview {
  branch: string; branches: string[]; upstream?: string | null; status: string; diff: string; repository?: boolean;
  repoRoot?: string;
  ahead?: number; behind?: number;
  remotes?: GitRemote[];
  stashes?: GitStashEntry[];
  worktrees?: GitWorktreeEntry[];
  identity?: GitIdentity;
  ghAvailable?: boolean;
  files?: { path: string; status: string; previousPath?: string }[]; truncated?: boolean; stagedTree?: string | null;
}
export interface GitIssueActor { login: string; avatarUrl?: string | null }
export interface GitIssueLabel { name: string; color?: string | null; description?: string | null }
export interface GitIssueReaction { content: string; count: number; viewerHasReacted: boolean }
export interface GitIssueComment {
  id: string;
  author?: GitIssueActor | null;
  body: string;
  createdAt: string;
  updatedAt?: string;
  url?: string;
  reactions?: GitIssueReaction[];
}
export interface GitIssueTimelineEvent {
  kind: string;
  actor?: GitIssueActor | null;
  createdAt: string;
  label?: GitIssueLabel | null;
  assignee?: GitIssueActor | null;
  refRepo?: string;
  refNumber?: number | string | null;
  refTitle?: string | null;
  refUrl?: string | null;
  refType?: string | null;
  previousTitle?: string | null;
  currentTitle?: string | null;
  milestone?: string | null;
  stateReason?: string | null;
}
export interface GitIssueRepoInfo { nameWithOwner: string; url: string; host: string }
export interface GitIssueSummary {
  id?: string | null;
  number: number;
  title: string;
  state?: string | null;
  stateReason?: string | null;
  url: string;
  author?: GitIssueActor | null;
  assignees?: GitIssueActor[];
  labels: GitIssueLabel[];
  commentsCount?: number;
  createdAt: string;
  updatedAt: string;
  closedAt?: string | null;
  repo?: string;
  projectPath?: string;
  projectName?: string;
}
export interface GitIssueDetail extends GitIssueSummary {
  body: string;
  reactions?: GitIssueReaction[];
  comments: GitIssueComment[];
  events: GitIssueTimelineEvent[];
  repoUrl?: string;
}
export interface GitIssueMeta {
  labels: GitIssueLabel[];
  assignableUsers: GitIssueActor[];
  repo?: GitIssueRepoInfo;
}
export type GitAction =
  | { action: 'stage' | 'unstage'; paths: string[] }
  | { action: 'stageAll' }
  | { action: 'unstageAll' }
  | { action: 'discard'; paths: string[]; confirmed: boolean }
  | { action: 'commit' | 'commitAmend'; message: string; expectedTree: string; confirmed: boolean }
  | { action: 'createBranch' | 'createAndSwitchBranch'; name: string }
  | { action: 'deleteBranch'; name: string; confirmed: boolean }
  | { action: 'history' }
  | { action: 'commitDiff'; id: string }
  | { action: 'stashPush'; message?: string; includeUntracked?: boolean }
  | { action: 'stashApply' | 'stashPop'; index: number }
  | { action: 'stashDrop'; index: number; confirmed: boolean }
  | { action: 'fetch'; remote?: string }
  | { action: 'pull'; remote?: string; branch?: string }
  | { action: 'push'; remote?: string; branch?: string; setUpstream?: boolean }
  | { action: 'setIdentity'; name: string; email: string }
  | { action: 'worktreeAdd'; path: string; branch: string; createBranch?: boolean }
  | { action: 'worktreeRemove'; path: string; confirmed: boolean }
  | { action: 'worktreePrune' }
  | { action: 'ghPullRequests' }
  | { action: 'ghIssues'; state?: 'open' | 'closed' | 'all' }
  | { action: 'ghIssueDetail'; number: number }
  | { action: 'ghIssueMeta' }
  | { action: 'ghIssueComment'; number: number; body: string }
  | { action: 'ghIssueCreate'; title: string; body?: string; labels?: string[] }
  | { action: 'ghIssueState'; number: number; state: 'open' | 'closed' | 'not_planned' }
  | { action: 'ghIssueLabels'; number: number; add?: string[]; remove?: string[] }
  | { action: 'ghIssueAssignees'; number: number; add?: string[]; remove?: string[] }
  | { action: 'ghIssueReaction'; subjectId: string; content: string; remove?: boolean }
  | { action: 'init' };
export interface GitHistoryEntry { id: string; shortId: string; author: string; date: string; subject: string }
export interface ExecutionConfig {
  pythonPath: string; nodePath: string; powershellPath: string;
  bashPath?: string; bash?: ExecutionPolicy; python?: ExecutionPolicy; pythonVenv?: string;
}
export interface WebSearchConfig { provider: 'searxng' | 'google'; searxngBaseUrl: string; hasGoogleApiKey?: boolean; googleApiKey?: string; clearGoogleApiKey?: boolean; googleCxId: string; searchFallbackEnabled: boolean; enabled?: boolean; mode?: 'fast' | 'normal' | 'deep' }
export interface HardwareStatus {
  logicalCpus: number; memoryTotalBytes: number | null; memoryAvailableBytes: number | null;
  gpuStatus: string; sampledAt: number;
  gpus: { name: string; uuid: string; memoryUsedMib: number | null; memoryTotalMib: number | null; utilizationPercent: number | null; driverVersion: string }[];
}
export type AccessMode = 'ask' | 'autoApprove' | 'fullAccess';
export interface ConversationTools { sources: string[]; tools: ToolSelection[]; accessMode: AccessMode }
export type CapabilityKind = 'Model' | 'Tool' | 'Skill' | 'Session' | 'Sandbox' | 'Storage' | 'Loop' | 'Ui';
export interface Capability { id: string; kind: CapabilityKind | string; version: number; enabled: boolean; description: string; config?: Record<string, unknown> }
export interface SessionEvent {
  id: string;
  conversationId: string;
  runId?: string | null;
  seq: number;
  stepId?: string | null;
  toolCallId?: string | null;
  eventType: string;
  payload: Record<string, unknown> | unknown;
  ignorable: boolean;
  createdAt: number;
}
export interface SubagentRun {
  id: string;
  conversationId: string;
  parentRunId: string;
  childRunId: string;
  depth: number;
  status: string;
  label: string;
  prompt: string;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}
export interface Hit {
  conversationId: string;
  conversationTitle: string;
  messageId: string;
  role: string;
  excerpt: string;
  createdAt: number;
}

export interface AutomationConfig {
  browserEnabled: boolean; computerEnabled: boolean; browserPackagePath: string;
  browserExecutablePath: string; browserChannel: 'chrome' | 'msedge'; headless: boolean;
}
export interface LspServerConfig {
  id: string;
  languageId: string;
  command: string;
  enabled: boolean;
  arguments: string[];
  environment: Record<string, string>;
  initializationOptions: unknown;
  settings: unknown;
  timeoutSeconds: number;
  allowedCommands?: string[];
}
export interface LspConfig {
  enabled: boolean;
  alwaysAsk: boolean;
  servers: LspServerConfig[];
}

export interface Hook {
  id: string;
  event: 'pre_tool_use' | 'post_tool_use' | 'run_finished';
  matcher: string;
  command: string;
  timeoutSecs: number;
  enabled: boolean;
}

export interface DebuggerPolicy { requestTimeoutSeconds: number; idleTimeoutSeconds: number; lifetimeSeconds: number }
export interface ProfilerConfig { nativeExecutable: string; exportExecutable: string; exportProfile: string }
export interface HttpCredentialView { id: string; name: string; header: string; origin: string }
export interface DatabaseProfile {
  id: string; name: string; engine: 'postgres' | 'mysql'; host: string; port: number;
  database: string; username: string; tls: 'verify-full' | 'require' | 'disable';
  scratchProfileId: string | null; dumpExecutable: string; restoreExecutable: string;
}

export interface PermissionRuleView {
  action: 'tool' | 'command' | 'path' | 'host';
  resource: string;
  effect: 'allow' | 'deny' | 'ask';
}

export interface SnapshotFileView {
  path: string;
  sha256: string;
  size: number;
  deleted: boolean;
}

export interface SnapshotView {
  id: string;
  conversationId: string;
  step: number;
  createdAt: number;
  files: SnapshotFileView[];
  skipped: string[];
}

export interface StagedRevertView {
  id: string;
  conversationId: string;
  snapshotId: string;
  paths: string[];
  createdAt: number;
}

export interface RevertReportView {
  restored: string[];
  deleted: string[];
  overwritten: string[];
  failed: { path: string; reason: string }[];
}

export interface PluginView {
  name: string;
  description: string;
  command: string[];
  arguments: Record<string, unknown>;
  required: string[];
  timeoutSeconds: number;
  path: string;
  status: 'ok' | 'error';
  error?: string | null;
}

export type KnowledgeDomainProfile =
  | 'general'
  | 'research_learning'
  | 'hr'
  | 'business_management'
  | 'data_analysis'
  | 'productivity_planning';

export type KnowledgeArtifactKind =
  | 'visual'
  | 'mermaid'
  | 'chart'
  | 'flow'
  | 'flashcards'
  | 'quiz'
  | 'template'
  | 'simulation'
  | 'sketch'
  | 'openui';

export interface KnowledgeArtifactRecord {
  id: string;
  conversationId: string | null;
  messageId: string | null;
  groupKey: string;
  kind: KnowledgeArtifactKind;
  title: string;
  version: number;
  specJson: string;
  sourceText: string;
  metadata: Record<string, unknown>;
  saved: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface KnowledgeArtifactInput {
  id?: string | null;
  conversationId?: string | null;
  messageId?: string | null;
  groupKey?: string;
  kind: KnowledgeArtifactKind;
  title: string;
  version?: number | null;
  specJson: string;
  sourceText?: string;
  metadata?: Record<string, unknown> | null;
  saved?: boolean;
}

export interface LearningProgressRecord {
  id: string;
  conversationId: string | null;
  messageId: string | null;
  artifactKey: string;
  kind: 'flashcards' | 'quiz' | 'checklist' | 'roadmap';
  title: string;
  state: Record<string, unknown>;
  score: number | null;
  total: number | null;
  mastered: number;
  updatedAt: number;
}

export interface LearningProgressInput {
  conversationId?: string | null;
  messageId?: string | null;
  artifactKey: string;
  kind: 'flashcards' | 'quiz' | 'checklist' | 'roadmap';
  title?: string;
  state: Record<string, unknown>;
  score?: number | null;
  total?: number | null;
  mastered?: number;
}

export interface CustomTemplateRecord {
  id: string;
  category: string;
  domainProfile: KnowledgeDomainProfile;
  title: string;
  description: string;
  content: Record<string, unknown>;
  updatedAt: number;
}

export interface CustomTemplateInput {
  id?: string | null;
  category: string;
  domainProfile?: KnowledgeDomainProfile;
  title: string;
  description?: string;
  content: Record<string, unknown>;
}

export type ProviderDriverKind =
  | 'lmcode'
  | 'codex'
  | 'claude-code'
  | 'grok'
  | 'antigravity'
  | 'opencode';

export type HarnessKind = ProviderDriverKind | (string & {});

export type HarnessApprovalMode =
  | 'default'
  | 'plan'
  | 'auto-edit'
  | 'full-auto'
  | 'accept-edits'
  | 'turbo'
  | 'auto'
  | 'acceptEdits'
  | 'dontAsk'
  | 'bypassPermissions'
  | 'read-only'
  | 'on-request'
  | 'workspace-write'
  | 'danger-full-access'
  | (string & {});
export type HarnessReasoningEffort = '' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface DriverSelectOption {
  value: string;
  label: string;
}

export interface DriverFieldDescriptor {
  key: string;
  label: string;
  description: string;
  placeholder: string;
  control: 'text' | 'path' | 'args' | 'select' | string;
  options: DriverSelectOption[];
}

export interface DriverEnvFieldDescriptor {
  name: string;
  label: string;
  description: string;
  placeholder: string;
  sensitive: boolean;
}

export interface DriverDescriptor {
  kind: ProviderDriverKind;
  displayName: string;
  shortDescription: string;
  protocolLabel: string;
  defaultBinary: string;
  defaultHomeDir: string;
  supportsMultipleInstances: boolean;
  supportsShadowHome: boolean;
  supportsInAppAuth: boolean;
  featured: boolean;
  safetyNote: string;
  runtimeFields: DriverFieldDescriptor[];
  envFields: DriverEnvFieldDescriptor[];
}

export interface ProviderEnvVar {
  name: string;
  value: string;
  sensitive: boolean;
  hasValue: boolean;
}

export interface HarnessModelInfo {
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
  isCustom: boolean;
  hidden: boolean;
  supportedEfforts: string[];
  defaultEffort: string | null;
}

export type ProviderModelInfo = HarnessModelInfo;

export interface HarnessCustomModel {
  id: string;
  name: string;
}

export type CustomModelEntry = HarnessCustomModel;

export interface FavoriteProviderModel {
  instanceId: string;
  modelId: string;
}

export interface FavoriteModel {
  harness: string;
  modelId: string;
}

export interface ProviderAuthStatus {
  usageLabel?: string | null;
  status: 'authenticated' | 'unauthenticated' | 'unknown' | string;
  email: string | null;
  planLabel: string | null;
  method: string | null;
  hint: string;
}

export interface ProviderInstanceConfig {
  id: string;
  driver: ProviderDriverKind;
  displayName: string;
  enabled: boolean;
  binaryPath: string;
  homePath: string;
  shadowHomePath: string;
  launchArgs: string[];
  env: ProviderEnvVar[];
  model: string;
  reasoningEffort: HarnessReasoningEffort;
  approvalMode: HarnessApprovalMode;
  customModels: CustomModelEntry[];
  hiddenModels: string[];
}

export interface ProviderHubConfig {
  defaultInstanceId: string;
  instances: ProviderInstanceConfig[];
  projectOverrides: Record<string, Record<string, boolean>>;
  favorites: FavoriteProviderModel[];
}

export interface ProviderInstanceStatus {
  verification?: { url: string | null };
  instanceId: string;
  driver: ProviderDriverKind;
  displayName: string;
  enabled: boolean;
  isDefault: boolean;
  installed: boolean;
  resolvedPath: string | null;
  version: string | null;
  protocol: string;
  safetyNote: string;
  auth: ProviderAuthStatus;
  models: ProviderModelInfo[];
  supportedModes: string[];
  checkedAt: number;
  error: string | null;
  /** Ready for prompts, including any provider verification checks. */
  connected?: boolean;
}

export interface ProviderHubSnapshot {
  config: ProviderHubConfig;
  drivers: DriverDescriptor[];
  statuses: ProviderInstanceStatus[];
  checkedAt: number;
}

export interface ProviderInstanceTestResult {
  status?: ProviderInstanceStatus;
  instanceId: string;
  driver: ProviderDriverKind;
  ok: boolean;
  resolvedPath: string | null;
  version: string | null;
  message: string;
}

export interface ProviderAuthFlowState {
  instanceId: string;
  flowId: string | null;
  phase: 'idle' | 'starting' | 'waiting' | 'verifying' | 'succeeded' | 'failed' | 'cancelled' | string;
  authUrl: string | null;
  deviceCode: string | null;
  awaitingInput?: boolean;
  inputPrompt?: string | null;
  command: string;
  message: string;
  outputLines: string[];
  updatedAt: number;
}

export interface CreateProviderInstanceInput {
  driver: ProviderDriverKind;
  id?: string | null;
  displayName: string;
  binaryPath?: string;
  homePath?: string;
  shadowHomePath?: string;
  enabled?: boolean;
}

export interface HarnessConnectorSettings {
  enabled: boolean;
  executable: string;
  homeDir: string;
  model: string;
  reasoningEffort: HarnessReasoningEffort;
  approvalMode: HarnessApprovalMode;
  extraArgs: string[];
  customModels: HarnessCustomModel[];
  hiddenModels: string[];
}

export interface ExternalHarnessConfig {
  projectOverrides?: ProviderHubConfig['projectOverrides'];
  defaultHarness: string;
  connectors: Record<string, HarnessConnectorSettings>;
  favorites: FavoriteModel[];
}

export interface HarnessDetectionStatus {
  verificationRequired?: boolean;
  id: string;
  driver?: ProviderDriverKind;
  name: string;
  installed: boolean;
  resolvedPath: string | null;
  version: string | null;
  authDetected: boolean;
  authLabel: string | null;
  authHint: string;
  protocol: string;
  safetyNote: string;
  enabled: boolean;
  isDefault: boolean;
  models: HarnessModelInfo[];
  supportedModes: string[];
  error: string | null;
  connected?: boolean;
}

export interface HarnessTestResult {
  id: string;
  ok: boolean;
  resolvedPath: string | null;
  version: string | null;
  message: string;
}

export interface HarnessLoginLaunchResult {
  ok: boolean;
  command: string;
  message: string;
}

export interface ConversationHarnessState {
  defaultHarness: string;
  overrideHarness: string | null;
  effectiveHarness: string;
  effectiveModel: string | null;
  effectiveReasoningEffort: string | null;
  effectiveApprovalMode: string;
  overrideModel: string | null;
  overrideReasoningEffort: string | null;
  externalSessionId: string | null;
}

export interface HarnessSelectionChange {
  harness: string;
  model?: string | null;
  reasoningEffort?: HarnessReasoningEffort | null;
  approvalMode?: HarnessApprovalMode | null;
}

export type SttBackend = 'auto' | 'local-whisper' | 'openai-whisper' | 'gemini-audio' | 'custom-command' | 'browser';
export type TtsBackend = 'auto' | 'system' | 'openai-tts' | 'browser' | 'off';
export type VoicePhase = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'error';

export interface AppAlias {
  name: string;
  target: string;
}

export type VoiceAction = 'newTask' | 'followUp';
export type VoiceAgentPhase = 'idle' | 'listening' | 'transcribing' | 'sent' | 'error';
export type VoicePillPosition = 'bottom' | 'top';
export type VoicePillStyle = 'minimal' | 'standard' | 'transcript';
export type VoicePillSize = 'compact' | 'regular' | 'large';
export type VoicePillSurface =
  | 'charcoal'
  | 'obsidian'
  | 'slate'
  | 'cobalt'
  | 'paper'
  | 'frosted'
  | 'theme';
export type VoicePillWaveform = 'bars' | 'ribbon' | 'ink' | 'dots';
export type BusyFollowUpBehavior = 'queue' | 'interrupt';

export interface VoicePillConfig {
  position: VoicePillPosition;
  style: VoicePillStyle;
  size: VoicePillSize;
  surface: VoicePillSurface;
  waveform: VoicePillWaveform;
  liveTranscript: boolean;
}

export interface VoiceCodexInstanceOption {
  id: string;
  name: string;
  authPath: string;
  connected: boolean;
}

export interface VoiceAgentAuthStatus {
  connected: boolean;
  sourceLabel: string;
  authPath: string | null;
  accountEmail: string | null;
  planType: string | null;
  expiresAt: number | null;
  codexInstalled: boolean;
  codexPath: string | null;
  codexInstances: VoiceCodexInstanceOption[];
  loginInProgress: boolean;
  detail: string;
}

export interface AudioInputDevice {
  id: string;
  label: string;
  isDefault: boolean;
}

export interface MicrophoneTestResult {
  ok: boolean;
  peakLevel: number;
  avgLevel: number;
  heardAudio: boolean;
  recorder: string | null;
  message: string;
}

export interface VoiceAgentConfig {
  enabled: boolean;
  keepRunningInBackground: boolean;
  authSource: string;
  codexAuthPath: string;
  microphone: string;
  language: string;
  removeFillerWords: boolean;
  shortcutNew: string;
  shortcutFollowup: string;
  holdToTalk: boolean;
  targetInstanceId: string;
  targetModel: string;
  targetReasoningEffort: string;
  targetApprovalMode: string;
  defaultWorkspace: string;
  smartProjectRouting: boolean;
  busyFollowupBehavior: BusyFollowUpBehavior;
  desktopNotifications: boolean;
  pillPosition: VoicePillPosition;
  pillStyle: VoicePillStyle;
  pillSize: VoicePillSize;
  pillSurface: VoicePillSurface;
  pillWaveform: VoicePillWaveform;
  pillLiveTranscript: boolean;
  lastVoiceConversationId: string | null;
}

export interface VoiceStateSnapshot {
  phase: VoiceAgentPhase;
  action: VoiceAction | null;
  handsFree: boolean;
  provisional: boolean;
  audioLevel: number;
  liveTranscript: string;
  statusLabel: string;
  detail: string;
  error: string | null;
  lastConversationId: string | null;
  lastConversationTitle: string | null;
  queuedFollowups: number;
  shortcutBackend: string;
  shortcutCanHold: boolean;
  shortcutNewError: string | null;
  shortcutFollowupError: string | null;
  pill: VoicePillConfig;
  updatedAt: number;
}

export interface VoiceAgentUpdateEvent {
  conversationId: string;
  title?: string;
  status: 'started' | 'completed' | 'cancelled' | 'error';
  summary?: string;
  error?: string;
}

export interface DetectedEditor {
  id: string;
  name: string;
  iconId: string;
}
