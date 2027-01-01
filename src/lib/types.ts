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
export interface Preferences {
  runtimePath: string; modelPath: string; projectorPath?: string; temperature: number; topP: number; maxTokens: number;
  reasoningMode?: 'auto' | 'quick' | 'think';
  generativeUi?: boolean;
  systemPrompt: string;
}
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
  conversations: Conversation[]; preferences: Preferences;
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
export interface ToolApproval { installCommand?: string | null; purpose?: string | null; id: string; kind?: 'tool' | 'ask_user' | 'mcp_input' | 'plan_approval'; connector: string; localServerName?: string | null; subagentLabel?: string | null; name: string; arguments: Record<string, unknown>; form?: McpInputForm | null; closed?: boolean }
export interface ActiveRunSnapshot {
  conversationId: string;
  instanceId: string;
  phase: 'preparing' | 'queued' | 'running';
  cancellationRequested: boolean;
  state: string | null;
  activity: string | null;
  approvals: ToolApproval[];
  /** Started by a scheduled task, which has its own notifications. */
  scheduled?: boolean;
}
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
export interface TaskMeta { trashedAt?: number | null; detached?: boolean; workspacePath?: string; projectId: string | null; archived: boolean; pinned: boolean; sideChat?: boolean; /** The thread that gave this one its task. */ parentThread?: string; settledAt?: number | null; snoozedAt?: number | null; snoozedUntil?: number | null; activeAt?: number | null }
/** Where a thread is listed. An undo puts exactly this back. */
export type ThreadPlace = Required<Pick<TaskMeta, 'archived' | 'pinned' | 'trashedAt' | 'settledAt' | 'activeAt' | 'snoozedAt' | 'snoozedUntil'>>;
export type ThreadStep =
  | { kind: 'archive' | 'restore' | 'trash' | 'settle' | 'reopen' | 'wake' | 'pin' | 'unpin' }
  | { kind: 'snooze'; until: number | null }
  | { kind: 'back'; places: Record<string, ThreadPlace> };
/** `busy` threads stayed where they were, because they are working. */
export interface ThreadsMoved { index: WorkspaceIndex; before: Record<string, ThreadPlace>; busy: string[] }
export interface WorkspaceIndex { removedProjects?: { project: Project; chats: string[] }[]; projects: Project[]; tasks: Record<string, TaskMeta>; lastProjectId?: string | null; projectUsedAt?: Record<string, number> }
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
  | { type: 'written'; toolCallId: string; itemId: string; chunk: string }
  | { type: 'started'; toolCallId: string; toolName: string; arguments?: Record<string, unknown>; command?: string; language?: string; cwd?: string }
  | { type: 'outputChunk'; toolCallId: string; stream: 'stdout' | 'stderr' | string; chunk: string }
  | { type: 'finished'; toolCallId: string; exitCode?: number | null; durationMs: number; error?: string | null };
/** What a bookmark points at. `matched` means the text contains the query. */
export interface BookmarkedMessage {
  messageId: string; conversationId: string; role: string; createdAt: number; excerpt: string; matched: boolean;
}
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
  pendingTurnId?: string;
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
  id: string; /** The user's own name for a server they added. */ name?: string; description: string; url: string; authType: 'none' | 'apiKey' | 'oauth' | 'local';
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

export interface GitRemote { name: string; url: string }
export interface GitStashEntry { index: number; refName: string; message: string }
export interface GitWorktreeEntry { path: string; head: string; branch: string; bare: boolean; detached: boolean; main: boolean; locked?: boolean; prunable?: boolean }
export interface GitIdentity { name: string; email: string }
export interface GitCommitDiff { id: string; shortId: string; author: string; date: string; subject: string; truncated?: boolean; diff: string }
export interface GitPullRequest { number: number; title: string; state: string; url: string; headRefName: string; author?: { login?: string } }
export interface GitReview {
  incomplete?: boolean;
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
  /** What a service wrote itself, for events of kind `note` and `status`. */
  text?: string | null;
}
/** A named step of a tracker, such as "In review". */
export interface GitIssueStatus { id: string; name: string; category: 'open' | 'closed' }
export interface GitIssueRepoInfo { nameWithOwner: string; url: string; host: string }
export interface GitIssueSummary {
  id?: string | null;
  number: number;
  /** The full name where a number is not one, such as ENG-5. */
  key?: string | null;
  /** Named step of the issue, where the service has more than open and closed. */
  status?: string | null;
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
/** One row of an issue or pull request list. The plain `gh` fallback omits the optional fields. */
export interface GitHubListItem extends GitIssueSummary {
  isDraft?: boolean;
  additions?: number;
  deletions?: number;
  headRefName?: string;
  baseRefName?: string;
  /** It comes from a fork. */
  isCrossRepository?: boolean;
  reviewDecision?: string | null;
  checks?: 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | null;
}
export interface GitHubListPage {
  issues?: GitHubListItem[];
  pullRequests?: GitHubListItem[];
  next?: string | null;
  counts?: Partial<Record<'open' | 'closed' | 'merged', number | null>>;
  repo?: GitIssueRepoInfo;
}
export interface GitIssueDetail extends GitIssueSummary {
  body: string;
  reactions?: GitIssueReaction[];
  comments: GitIssueComment[];
  events: GitIssueTimelineEvent[];
  repoUrl?: string;
  /** Steps this issue can move to. One without an ID is where it is now. */
  statuses?: GitIssueStatus[];
  /** The description has formatting that would be lost by saving it here. */
  bodyLocked?: boolean;
}
export interface GitIssueMeta {
  labels: GitIssueLabel[];
  assignableUsers: GitIssueActor[];
  repo?: GitIssueRepoInfo;
}
export interface GitWorktreeStatus { path: string; changed?: number | null; subject?: string; date?: string }
/** Fields of `gh pr view --json`; gh omits none, but may return empty strings. */
export interface GitPullRequestDetail {
  number: number; title: string; body: string; state: 'OPEN' | 'CLOSED' | 'MERGED'; url: string; isDraft: boolean;
  author?: { login: string } | null; headRefName: string; headRefOid: string; baseRefName: string;
  labels: GitIssueLabel[]; createdAt: string; updatedAt: string; mergedAt?: string | null;
  additions: number; deletions: number; changedFiles: number;
  files: { path: string; additions: number; deletions: number }[];
  commits: { oid: string; messageHeadline: string; committedDate: string }[];
  comments: { id: string; author?: { login: string } | null; body: string; createdAt: string }[];
  reviews: { id: string; author?: { login: string } | null; body: string; submittedAt: string; state: string }[];
  reviewDecision: string; mergeable: string; mergeStateStatus: string;
  statusCheckRollup: { name?: string; context?: string; status?: string; conclusion?: string; state?: string; detailsUrl?: string; targetUrl?: string }[];
}
export type HostKind = 'github' | 'gitlab' | 'forgejo' | 'bitbucket' | 'bitbucketserver' | 'azure' | 'gitcafe' | 'origin' | 'tanstack' | 'linear' | 'jira';
/** What a repository host or issue tracker supports. */
export interface HostAbilities {
  issues: boolean; issueWrite: boolean; issueReactions: boolean; commentReactions: boolean; notPlanned: boolean;
  statuses: boolean; labels: boolean; assignees: boolean; singleAssignee: boolean;
  pulls: boolean; requestChanges: boolean; draft: boolean; reopen: boolean;
  mergeMethods: ('squash' | 'merge' | 'rebase')[]; publish: boolean;
  /** Comments on single lines of a pull request. */
  lineComments?: boolean;
  /** Logs of failed jobs, and running them again. */
  checkRuns?: boolean;
  /** Pointing a pull request at another branch. */
  changeBase?: boolean;
}
/** A conversation about a line of a pull request. */
export interface ReviewThread {
  id: string; path: string; line: number | null; startLine?: number | null; side: 'before' | 'after';
  resolved: boolean; outdated: boolean; canResolve: boolean; canReply: boolean;
  /** The piece of the diff it was written on. Empty when the host does not say. */
  hunk: string;
  comments: { id: string; author?: string | null; body: string; createdAt: string; url?: string | null }[];
}
export interface ChangeTemplate { name: string; about?: string | null; title?: string | null; labels: string[]; body: string }
export interface RepositoryHost {
  kind: HostKind; label: string; host?: string | null; repo?: string | null; url?: string | null;
  login?: string | null; signIn?: 'saved' | 'environment' | 'cli' | null; can: HostAbilities;
}
/** A Linear team or Jira project connected to this repository. */
export interface IssueTracker { id: string; kind: HostKind; label: string; key: string; name: string; url?: string | null; can: HostAbilities }
export interface HostInfo { host: RepositoryHost | null; trackers: IssueTracker[] }
export interface HostService {
  kind: HostKind; label: string; tracker: boolean; can: HostAbilities; environment: boolean;
  form: { address: string; email: boolean; tokenPage: string; permissions: string } | null;
  tool: { name: string; login: string; installed: boolean } | null;
}
export interface HostConnection { id: string; kind: HostKind; url: string; login: string; name: string }
export interface HostConnections { services: HostService[]; connections: HostConnection[] }
/** What changed in a checkout while one turn ran, whoever changed it. */
export interface TurnTree {
  status: 'complete' | 'open' | 'unavailable';
  diff: string;
  truncated: boolean;
  overlap: boolean;
  problem?: string | null;
}
/** How worktrees for threads are made and cleaned up. */
export interface WorktreeSettings {
  /** Empty for the app's own folder. */
  location: string;
  branchPrefix: string;
  startFromRemote: boolean;
  submodules: 'recursive' | 'topLevel' | 'none';
  copyFiles: string[];
  cleanup: {
    deletedThreads: boolean; merged: boolean; unchanged: boolean;
    inactiveDays: number | null; settledDays: number | null;
    keep: 'uncommitted' | 'tracked' | 'any';
  };
}
export interface WorktreeOutcome { path: string; branch: string; reason: string; bytes: number }
export interface WorktreeReport { at: number; removed: WorktreeOutcome[]; kept: WorktreeOutcome[]; failed: WorktreeOutcome[] }
export interface WorktreeSettingsView { settings: WorktreeSettings; defaultLocation: string; report?: WorktreeReport | null }
/** A worktree LM Code made for a thread. */
export interface MadeWorktree {
  repository: string; path: string; folder: string; branch: string; base: string; start: string;
  conversation: string; createdAt: number; removedAt?: number | null;
}
export interface ThreadWorktree extends MadeWorktree {
  /** Cleaned up. It comes back with the next message. */
  resting: boolean;
  /** Title of the thread it was made for, when that is another one. */
  owner?: string | null;
  /** Other threads that work in it. */
  guests?: number;
}
/** What a thread file holds, before it is opened. */
export interface ThreadFile { title: string; project?: string | null; messages: number; exportedAt: number; branch?: string | null; remote?: string | null; edits: boolean }
export interface StartedWorktree { path: string; folder: string; branch: string; base: string; warning?: string | null; workspace: WorkspaceIndex }
export interface WorktreeEntry {
  path: string; branch: string; head: string; main: boolean; detached: boolean; locked: boolean; missing: boolean;
  threads: { id: string; title: string; archived: boolean; running: boolean }[];
  made?: MadeWorktree | null;
}
export interface WorktreeRepository { name: string; root: string; projectId: string; worktrees: WorktreeEntry[]; resting: number }
export interface WorktreeDetails {
  edited: number; new: number; ignored: number; bytes: number; more: boolean;
  subject: string; date: string; ahead?: number | null; merged: boolean;
  /** The first changed files, each after Git's two letters. */
  files: string[];
}
/** How titles for threads are written. */
export interface TitleOptions { maxLength?: number; instructions?: string; model?: ModelSelection }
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
  | { action: 'branchCompare'; base?: string }
  | { action: 'stashPush'; message?: string; includeUntracked?: boolean }
  | { action: 'stashApply' | 'stashPop'; index: number }
  | { action: 'stashDrop'; index: number; confirmed: boolean }
  | { action: 'fetch'; remote?: string }
  | { action: 'pull'; remote?: string; branch?: string }
  | { action: 'push'; remote?: string; branch?: string; setUpstream?: boolean }
  | { action: 'setIdentity'; name: string; email: string }
  | { action: 'worktreeAdd'; path: string; branch: string; createBranch?: boolean; base?: string }
  | { action: 'worktreeRemove'; path: string; confirmed: boolean; force?: boolean }
  | { action: 'worktreePrune' }
  | { action: 'worktreeStatus' }
  | { action: 'syncToken' | 'autoFetch' | 'branchInfo' | 'currentBranch' }
  | { action: 'ghPullRequests'; state?: 'open' | 'closed' | 'merged' | 'all'; search?: string; sort?: 'updated' | 'newest' | 'oldest'; after?: string }
  | { action: 'ghPullRequestDetail' | 'ghPullRequestDiff' | 'ghPullRequestCheckout'; number: number }
  | { action: 'ghPullRequestCreate'; title: string; body?: string; base?: string; draft?: boolean }
  | { action: 'ghPullRequestComment'; number: number; body: string }
  | { action: 'ghPullRequestReview'; number: number; event: 'approve' | 'requestChanges' | 'comment'; body?: string; headOid?: string;
      comments?: { path: string; oldPath?: string; line: number; startLine?: number; otherLine?: number; side: 'before' | 'after'; body: string }[] }
  | { action: 'ghPullRequestThreads'; number: number }
  | { action: 'ghPullRequestThreadReply'; threadId: string; body: string }
  | { action: 'ghPullRequestThreadResolve'; threadId: string; resolved: boolean }
  | { action: 'ghCheckLog'; job: number }
  | { action: 'ghCheckRerun'; run: number }
  | { action: 'templates'; pulls: boolean }
  | { action: 'stackBase'; branches: string[] }
  | { action: 'ghPullRequestBase'; number: number; base: string }
  | { action: 'autoPull' }
  | { action: 'ghPullRequestState'; number: number; state: 'open' | 'closed' | 'ready' }
  | { action: 'ghPullRequestMerge'; number: number; method: 'merge' | 'squash' | 'rebase'; headOid: string; confirmed: boolean; withoutAgents?: boolean }
  | { action: 'ghIssues'; state?: 'open' | 'closed' | 'all'; search?: string; sort?: 'updated' | 'newest' | 'oldest'; after?: string }
  | { action: 'ghIssueDetail'; number: number }
  | { action: 'ghIssueMeta' }
  | { action: 'ghAccounts' | 'hostInfo' }
  | { action: 'ghChooseAccount'; account?: { host: string; login: string } | null }
  | { action: 'ghIssueComment'; number: number; body: string }
  | { action: 'ghIssueCreate'; title: string; body?: string; labels?: string[] }
  | { action: 'ghIssueEdit'; number: number; title: string; body: string }
  | { action: 'ghIssueState'; number: number; state: 'open' | 'closed' | 'not_planned' | `status:${string}` }
  | { action: 'ghIssueLabels'; number: number; add?: string[]; remove?: string[] }
  | { action: 'ghIssueAssignees'; number: number; add?: string[]; remove?: string[] }
  | { action: 'ghIssueReaction'; subjectId: string; content: string; remove?: boolean }
  | { action: 'init' };
export interface GitHistoryEntry { id: string; shortId: string; author: string; date: string; subject: string }
export interface ExecutionConfig {
  pythonPath: string; nodePath: string; powershellPath: string;
  bashPath?: string; bash?: ExecutionPolicy; python?: ExecutionPolicy; pythonVenv?: string;
}
export type AccessMode = 'ask' | 'autoApprove' | 'fullAccess';
export interface ConversationTools { sources: string[]; tools: ToolSelection[]; accessMode: AccessMode }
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
  /** The thread a task given to another agent works in. */
  childConversationId?: string | null;
}

export interface AutomationConfig {
  browserEnabled: boolean; computerEnabled: boolean; browserPackagePath: string;
  browserExecutablePath: string; browserChannel: 'chrome' | 'msedge'; headless: boolean;
}
export interface Hook {
  id: string;
  event: 'pre_tool_use' | 'post_tool_use' | 'run_finished';
  matcher: string;
  command: string;
  timeoutSecs: number;
  enabled: boolean;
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

export interface RuntimeDiagnostics {
  databaseBytes: number;
  reusableBytes: number;
  residentBytes?: number | null;
  peakResidentBytes?: number | null;
  failedTools: number;
  firstTokenMs: number | null;
  indexed: boolean;
  running: number;
  queued: number;
  shells: number | null;
  processes: number | null;
}

/** Upkeep LM Code does by itself. */
export interface MaintenanceSettings {
  awake: 'never' | 'working' | 'always'; screen: boolean;
  emptyTrash: number | null; trashArchived: number | null; compact: boolean; continueThreads: boolean;
  /** Closing the window leaves LM Code in the system tray. */
  closeToTray: boolean;
}
export interface MaintenanceReport { at: number; worktrees: number; deletedThreads: number; trashedThreads: number; bytes: number; problems: string[] }
export interface MaintenanceView {
  settings: MaintenanceSettings; awake: { holding: boolean; problem?: string | null }; last?: MaintenanceReport | null;
  databaseBytes: number; reusableBytes: number;
}
export interface AppProcess {
  pid: number; parent: number; level: number; name: string; command: string; cpu: number; memory: number; started: number;
  /** Parts of LM Code itself cannot be stopped. */
  kind: 'app' | 'view' | 'child';
}
export interface ResourceSample { at: number; cpu: number; memory: number; processes: number }
export interface AppResources { processes: AppProcess[]; history: ResourceSample[]; cores: number; totalMemory: number }
export interface FailedResponse { conversation: string; title: string; model?: string | null; error: string; at: number }
export interface AboutApp { version: string; commit: string; built: string; debug: boolean; system: string; webView: string; dataFolder: string }
export interface UpdatesView {
  current: string; automatic: boolean; checkedAt: number; skipped: boolean;
  /** Only set when it is newer than this app. */
  update?: { version: string; name: string; notes: string; page: string; published: string; fits: boolean } | null;
}

export interface StorageReport {
  artifactLimitMib: number;
  keep: number;
  pending: number;
  conversations: {
    id: string;
    title: string;
    messages: number;
    artifacts: number;
    snapshots: number;
    count: number;
    removable: string[];
  }[];
}

export interface SnapshotView {
  id: string;
  conversationId: string;
  step: number;
  createdAt: number;
  files: SnapshotFileView[];
  skipped: string[];
  /** Set when the files are not in the thread's current checkout. */
  repository?: string | null;
}

export interface RewindPlan {
  restore: string[];
  remove: string[];
  kept: { path: string; reason: string }[];
  turns: number;
  token: string;
}

export interface LinkedRepository {
  path: string;
  name: string;
  branch: string | null;
  changed: number;
  problem: string | null;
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

/** A ready-made plugin: MCP connectors, skills and rules added together. */
export interface PluginBundle {
  id: string;
  name: string;
  category: string;
  description: string;
  overview: string;
  connectors: string[];
  skills: string[];
  rules: { name: string; content: string }[];
  /** Servers of programs on this computer, added after a review. */
  servers?: { name: string; command?: string; args?: string[]; url?: string; note: string }[];
  prompts: string[];
  installed: boolean;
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

export type ProviderDriverKind =
  | 'lmcode'
  | 'codex'
  | 'claude-code'
  | 'grok'
  | 'antigravity'
  | 'opencode'
  | 'copilot'
  | 'cursor'
  | 'kiro'
  | 'fx'
  | 'muse'
  | 'pi'
  | 'acp';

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
  usageWindows?: { label: string; usedPercent: number; resetsAt?: number | null }[];
  status: 'authenticated' | 'unauthenticated' | 'unknown' | string;
  email: string | null;
  planLabel: string | null;
  method: string | null;
  hint: string;
  /** The ways to sign in that an ACP agent offers. */
  methods?: SignInMethod[];
}

export interface SignInMethod {
  id: string;
  name: string;
  description: string;
  kind: 'agent' | 'terminal' | 'key';
  vars: string[];
}

/** An agent of the public ACP registry. */
export interface RegistryAgent {
  id: string;
  name: string;
  version: string;
  description: string;
  website: string | null;
  license: string | null;
  runner: 'npx' | 'uvx' | 'download' | '';
  from: string;
  checked: boolean;
  problem: string | null;
  builtIn: ProviderDriverKind | null;
  accounts: { id: string; name: string; version: string }[];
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
  launchArgs?: string[];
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

/** Thread list labels: this computer, and the saved agent of each conversation. */
export interface ThreadAgents {
  host: string | null;
  agents: Record<string, string>;
}

export interface HarnessSelectionChange {
  harness: string;
  model?: string | null;
  reasoningEffort?: HarnessReasoningEffort | null;
  approvalMode?: HarnessApprovalMode | null;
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
  /** One word a line, or `heard = written`. */
  dictionary?: string;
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

/** A command or skill a connected agent has of its own. */
export interface AgentCommand {
  name: string;
  /** What a message starts with to use it, such as `/review` or `$pdf`. */
  invocation: string;
  description: string;
  kind: 'command' | 'skill';
  aliases?: string[];
}

export interface BrowserProfile { id: string; name: string }
/** Something in the project that answers on this computer, such as `vite`. */
export interface DevServer { port: number; name: string; pid: number; url: string; folder: string }

export interface EnvironmentInfo {
  name: string; system: string; shell: string | null; processors: number; memory: number; data: string;
  shellPath: boolean; extra: string[]; folders: { path: string; from: 'yours' | 'shell' | 'system'; exists: boolean }[];
  /** What was saved counts from the next start on. */
  restart: boolean; hasShell: boolean;
}
export interface EnvironmentTool { id: string; path: string | null; version: string | null; problem: string | null }
