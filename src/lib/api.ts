import type { PromptDraft, PromptSummary } from '../hooks/usePromptStash';
import { clearConversationCache } from './conversationHistory';
import { terminalInput } from './terminalInput';
import { notifyThreadAgentChanged } from './threadAgentEvents';
import { listen } from '@tauri-apps/api/event';
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import type {
  AgentCommand, Project, TaskMeta, WorkspaceIndex, ProviderHubSnapshot, ProviderInstanceStatus,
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
  ProviderConnection,
  ProviderDraft,
  RemoteModel,
  ProviderTestResult,
  PermissionRuleView,
  AccessMode,
  SnapshotView,
  StagedRevertView,
  RevertReportView,
  PluginView,
  DetectedEditor,
} from './types';

export interface RetrievalOptions {
  folder: string;
  exclude: string[];
  markdown: boolean;
}
export interface RetrievalStatus {
  installed: boolean;
  supported: boolean;
  offline: boolean;
  installing: boolean;
  downloaded: number;
  options: RetrievalOptions | null;
  bytes: number;
  progress: {
    stage: string;
    notice: string;
    watching: boolean;
    stats: { files: number; total: number; skipped: number; chunks: number; partial: boolean };
  };
}
export interface RetrievalResults {
  lexical: boolean;
  partial: boolean;
  hits: { path: string; line: number; last: number; symbol: string; source: string; excerpt: string }[];
}

export interface MemoryFact {
  id: string;
  scope: string;
  fact: string;
  origin: string;
  createdAt: number;
  updatedAt: number;
}
export interface FactRecord extends MemoryFact {
  pinned: boolean;
  state: 'active' | 'retired' | 'superseded';
  version: number;
  source: string | null;
  supersededBy: string | null;
}
export interface MemorySummary {
  id: string;
  conversationId: string;
  conversationTitle: string;
  title: string;
  body: string;
  symbols: string[];
  stale: boolean;
  updatedAt: number;
}
export type FactAction = 'pin' | 'unpin' | 'retire' | 'restore' | 'edit' | 'supersede';
export interface RetrievalShares { code: boolean; facts: boolean; summaries: boolean; notes: boolean }
export interface SharingProvider { id: string; name: string; baseUrl: string; local: boolean; shares: RetrievalShares }
export interface NoteFolder {
  id: string;
  path: string;
  label: string;
  exclude: string[];
  paused: boolean;
  exports: boolean;
  progress: RetrievalStatus['progress'] & { bytes: number };
}
export interface NoteLink { label: string; path: string }
export interface NoteHit {
  folder: string; label: string; path: string; heading: string; line: number; last: number;
  excerpt: string; source: string; links: NoteLink[]; partial: boolean; lexical: boolean;
}
export interface RecallPreview {
  tokens: number;
  considered: number;
  omittedPins: number;
  items: { kind: 'fact' | 'note' | 'summary'; id: string; source: string; text: string; reason: string; tokens: number }[];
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
  | { kind: 'reference'; path: string; name: string; size: number; mediaKind: MediaKind }
  | { kind: 'error'; path: string; name: string; message: string };
export interface EditorDocument { content: string; sha256: string }
export interface MediaDocument { mimeType: string; base64: string; sizeBytes: number; sha256: string; totalPages?: number; encrypted?: boolean }
export type MediaKind = 'image' | 'video' | 'audio';
export interface MediaDetails {
  duration?: number | null; width?: number | null; height?: number | null; fps?: number | null;
  videoCodec?: string | null; audioCodec?: string | null; channels?: number | null; sampleRate?: number | null; bitRate?: number | null;
}
export interface OpenedMedia { url: string; kind: MediaKind; mimeType: string; format: string; sizeBytes: number; details: MediaDetails; /** FFmpeg is available for frames, exports and preview copies. */ tools: boolean }
export interface MediaItem { path: string; kind: MediaKind; size: number; modified: number; sequence?: number }
export interface MediaSpan { start: number; end: number }
export type MediaFill = 'crop' | 'blur' | 'fit';
export type MediaExport =
  | { action: 'clip'; span: MediaSpan; exact: boolean }
  | { action: 'frame'; time: number }
  | { action: 'audio'; format: 'wav' | 'mp3' | 'm4a'; span?: MediaSpan }
  | { action: 'gif'; span: MediaSpan; width: number }
  | { action: 'compress'; height: number; span?: MediaSpan }
  | { action: 'reframe'; width: number; height: number; fill: MediaFill; span?: MediaSpan }
  | { action: 'loudness' }
  | { action: 'image'; width?: number; height?: number; fill: MediaFill; format: 'png' | 'jpg' | 'webp' };
export interface MediaLoudness { integrated: number; peak: number; range: number }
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
export interface RemoteServerConfig { id: string; name: string; url: string; auth: import('./mcpImport').McpAuth }
/** What a paired device may do. Each one includes the ones before it. */
export type SharingScope = 'read' | 'suggest' | 'write' | 'approve';
/** What a guest would like to see sent into a thread. */
export interface GuestSuggestion { id: string; thread: string; from: string; text: string; at: number }
export interface TailscaleState { installed: boolean; running?: boolean; address?: string | null }
export interface SharingState {
  on: boolean; network: boolean; port: number; listening: boolean; error: string | null;
  /** New devices wait for a yes on this computer. */
  confirm?: boolean;
  addresses: { url: string; kind: 'https' | 'here' | 'network' | 'tailscale' }[];
  /** A guest sees `only` one thread, `until` a time. */
  sessions: { id: string; name: string; scope: SharingScope; createdAt: number; lastSeen: number; only?: string | null; until?: number | null; title?: string | null; waiting?: boolean; app?: boolean }[];
  push?: { address: string; always: boolean; devices: string[]; problem: string | null };
}

/** A page being recorded has `seconds`. When it is over there is a video, or a reason. */
export interface BrowserRecording { label: string; seconds?: number; saved?: { path: string; seconds: number; bytes: number }; error?: string }
export const api = {
  stashPrompt: (prompt: PromptDraft) => invoke<void>('stash_prompt', { prompt }),
  listStashedPrompts: () => invoke<PromptSummary[]>('list_stashed_prompts'),
  readStashedPrompt: (id: string) => invoke<PromptDraft>('read_stashed_prompt', { id }),
  deleteStashedPrompt: (id: string) => invoke<void>('delete_stashed_prompt', { id }),
  connectorTask: (action:string,server?:string,id?:string) =>
    invoke<unknown>('connector_task',{action,server,id}),
  scheduledTasks: (action: string, id?: string, task?: unknown) =>
    invoke<import('../hooks/useScheduler').SchedulerState>('scheduled_tasks', { action, id, task }),
  /** The next times of a schedule, or why it cannot be used. */
  previewSchedule: (schedule: import('./scheduledTasks').TaskSchedule) => invoke<number[]>('scheduled_tasks', { action: 'preview', task: schedule }),
  taskDeliveries: (id: string) => invoke<import('./scheduledTasks').TaskDelivery[]>('scheduled_tasks', { action: 'deliveries', id }),
  onScheduler: async (refresh:()=>void, fail:(error:string)=>void) => {
    const off=await listen('scheduler-changed',refresh);
    const error=await listen<string>('scheduler-error',e=>fail(e.payload));
    return ()=>{off();error();};
  },
  onQuitRequested: (handler: (restart: boolean) => void) => listen<boolean | null>('lmcode://quit-requested', event => handler(event?.payload === true)),
  finishQuit: (restart?: boolean) => invoke<void>('finish_quit', restart ? { restart } : undefined),
  quitApp: () => invoke<void>('quit_app'),
  takePromptLink: () => invoke<string | null>('take_prompt_link'),
  onPromptLink: (handler: () => void) => listen('lmcode://prompt-link', () => handler()),
  restartApp: () => invoke<void>('restart_app'),
  sharing: (action: string, input?: Record<string, unknown>) => invoke<SharingState>('sharing', { action, input }),
  /** The code of a pairing link. It is shown once and works once. */
  /** With a thread the link is for a guest, who sees only that. */
  sharingInvite: (scope: SharingScope, guest?: { thread: string; hours: number; name: string }) => invoke<{ code: string; until: number }>('sharing', { action: 'invite', input: { scope, ...guest } }),
  guestSuggestions: () => invoke<GuestSuggestion[]>('sharing', { action: 'suggestions' }),
  tailscale: (action: 'tailscale' | 'tailscaleOn' | 'tailscaleOff') => invoke<TailscaleState>('sharing_outside', { action }),
  /** Ends when everything was read. Without a text it stops. */
  readAloud: (text?: string) => invoke<void>('read_aloud', { text }),
  tunnels: (action: string, id?: string, wish?: import('./tunnels').TunnelWish) => invoke<import('./tunnels').Tunnel[]>('tunnels', { action, id, wish }),
  onTunnelsChanged: (handler: () => void) => listen('tunnels-changed', handler),
  testMessage: () => invoke<void>('sharing_outside', { action: 'testMessage' }),
  onSharingChanged: (handler: () => void) => listen('sharing-changed', handler),
  onThreadsChanged: (handler: () => void) => listen('threads-changed', handler),
  openExternal: async (url: string) => (await import('@tauri-apps/plugin-opener')).openUrl(url),
  environmentInfo: () => invoke<import('./types').EnvironmentInfo>('environment_info'),
  environmentTools: () => invoke<import('./types').EnvironmentTool[]>('environment_tools'),
  saveEnvironment: (shellPath: boolean, extra: string[]) => invoke<import('./types').EnvironmentInfo>('save_environment', { shellPath, extra }),
  /** Without `asked` this follows the settings. Returns whether the window went to the tray. */
  hideToTray: (asked = false) => invoke<boolean>('hide_to_tray', { asked }),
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
  recoverProject: (id: string, forget: boolean) => invoke<WorkspaceIndex>('recover_project', { id, forget }),
  removeProject: async (id: string, deleteIds?: string[]) => {
    const index = await invoke<WorkspaceIndex>('remove_project', { id, deleteIds });
    if (deleteIds?.length) clearConversationCache(deleteIds);
    return index;
  },
  /** Archive, settle, snooze, pin or trash any number of threads at once. */
  moveThreads: (ids: readonly string[], step: import('./types').ThreadStep) => invoke<import('./types').ThreadsMoved>('move_threads', { ids, step }),
  saveTaskMeta: (id: string, meta: TaskMeta) => invoke<WorkspaceIndex>('save_task_meta', { id, meta }),
  workspaceInspect: (path: string, directory: boolean, root?: string) => invoke<{ entries?: {name: string; kind: string}[]; content?: string; truncated?: boolean; totalLines?: number; workspaceId?: string; root?: string }>('workspace_inspect', { path, directory, root }),
  workspaceSearch: (query: string, root?: string) => invoke<{ results: { path: string; kind: string }[]; truncated: boolean; truncation?: 'result' | 'scan' | 'depth' | null; workspaceId?: string; root?: string }>('workspace_search', { query, root }),
  workspaceGit: (branch?: string, root?: string) => invoke<import('./types').GitReview>('workspace_git', { branch, root }),
  /** `tracker` sends an issue action to a connected Linear team or Jira project instead of the repository's host. */
  workspaceGitAction: <T = import('./types').GitReview>(root: string, request: import('./types').GitAction, tracker?: string) => invoke<T>('workspace_git_action', { root, request, tracker }),
  sourceConnections: <T = import('./types').HostConnections>(request:
    | { action: 'list' }
    | { action: 'connect'; kind: string; url: string; login: string; token: string }
    | { action: 'disconnect' | 'check' | 'scopes'; id: string }
    | { action: 'bind'; root: string; id: string; scope: string }
    | { action: 'unbind'; root: string; id: string }
    | { action: 'owners'; kind: string; id?: string }) => invoke<T>('source_connections', { request }),
  repositoryPublish: (root: string, request: { kind: string; connection?: string; owner: string; name: string; private: boolean; ssh?: boolean }) =>
    invoke<{ url: string; remote: string }>('repository_publish', { root, request }),
  repositoryClone: (id: string, url: string, parent: string, name?: string, hostFolders?: boolean) => invoke<{ path: string }>('repository_clone', { id, url, parent, name, hostFolders }),
  onCloneProgress: (handler: (event: { id: string; phase: string; percent?: number | null }) => void) =>
    listen<{ id: string; phase: string; percent?: number | null }>('repository-clone', event => handler(event.payload)),
  repositoryCloneCancel: (id: string) => invoke<void>('repository_clone_cancel', { id }),
  editorRead: (root: string, path: string) => invoke<EditorDocument>('editor_read', { root, path }),
  editorReadMedia: (root: string, path: string) => invoke<MediaDocument>('editor_read_media', { root, path }),
  editorReadPdfText: (root: string, path: string, page?: number, count?: number) => invoke<PdfTextResult>('editor_read_pdf_text', { root, path, page, count }),
  editorPreviewFile: (root: string, path: string, allowConverter?: boolean) => invoke<FilePreviewPayload>('editor_preview_file', { root, path, allowConverter }),
  mediaOpen: (root: string, path: string) => invoke<OpenedMedia>('media_open', { root, path }),
  mediaPreview: (root: string, path: string, jobId: string) => invoke<string>('media_preview', { root, path, jobId }),
  mediaCancel: (jobId: string) => invoke<void>('media_cancel', { jobId }),
  mediaThumbnail: (root: string, path: string, size: number) => invoke<string>('media_thumbnail', { root, path, size }),
  mediaStrip: (root: string, path: string) => invoke<{ image: string; frames: number }>('media_strip', { root, path }),
  mediaFrame: (root: string, path: string, time: number) => invoke<string>('media_frame', { root, path, time }),
  mediaLoudness: (root: string, path: string, jobId: string) => invoke<MediaLoudness>('media_loudness', { root, path, jobId }),
  mediaExport: (root: string, path: string, jobId: string, request: MediaExport) => invoke<string>('media_export', { root, path, jobId, request }),
  mediaSaveEdit: (root: string, path: string, dataUrl: string) => invoke<string>('media_save_edit', { root, path, dataUrl }),
  mediaLibrary: (root: string) => invoke<{ items: MediaItem[]; truncated: boolean }>('media_library', { root }),
  mediaLookup: (root: string, paths: string[], since: number) => invoke<MediaItem[]>('media_lookup', { root, paths, since }),
  /** Progress of a preview, measurement or export, from 0 to 1. */
  onMediaProgress: (jobId: string, handler: (done: number) => void) =>
    listen<{ job: string; done: number }>('media-progress', event => { if (event.payload.job === jobId) handler(event.payload.done); }),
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
  browserShow: (label: string, x: number, y: number, width: number, height: number, opening?: { profile: string; scheme: string }) =>
    invoke<void>('browser_show', { label, x, y, width, height, opening }),
  browserSetScheme: (label: string, scheme: string) => invoke<void>('browser_set_scheme', { label, scheme }),
  browserProfiles: (action: 'list' | 'add' | 'rename' | 'clear' | 'delete', id?: string, name?: string) =>
    invoke<import('./types').BrowserProfile[]>('browser_profiles', { action, id, name }),
  browserClearShared: (cookies: boolean, cache: boolean) => invoke<void>('browser_clear_shared', { cookies, cache }),
  devServers: (root?: string) => invoke<import('./types').DevServer[]>('dev_servers', { root }),
  browserHide: (label: string) => invoke<void>('browser_hide', { label }),
  browserClose: (label: string) => invoke<void>('browser_close', { label }),
  browserNavigate: (label: string, url: string) => invoke<void>('browser_navigate', { label, url }),
  browserReload: (label: string) => invoke<void>('browser_reload', { label }),
  browserGoBack: (label: string) => invoke<void>('browser_go_back', { label }),
  browserGoForward: (label: string) => invoke<void>('browser_go_forward', { label }),
  browserUrl: (label: string) => invoke<{
    profile?: string;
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
  /** Waits until elements of the page are chosen. Nothing chosen is an empty list. */
  browserPick: (label: string, cancel = false) => invoke<import('./pickedElement').PickedElement[]>('browser_pick', { label, cancel }),
  browserRecord: (action: 'state' | 'start' | 'stop' | 'show' | 'play' | 'pictures', label?: string, wish?: { rate?: number; marks?: boolean; path?: string }) => invoke<BrowserRecording | string | null>('browser_record', { action, label, wish }),
  onBrowserRecording: (handler: (state: BrowserRecording) => void) => listen<BrowserRecording>('browser-recording', event => handler(event.payload)),
  browserScreenshot: (label: string) => invoke<{ dataUrl: string }>('browser_screenshot', { label }),
  saveProvider: (draft: ProviderDraft) => invoke<ProviderConnection>('save_provider', { draft }),
  deleteProvider: (id: string) => invoke<void>('delete_provider', { id }),
  deleteProviderApiKey: (id: string) => invoke<void>('delete_provider_api_key', { id }),
  testProvider: (id: string) => invoke<ProviderTestResult>('test_provider', { id }),
  /** Test/list against an unsaved draft — nothing is written to the store or vault. */
  testProviderDraft: (draft: ProviderDraft) => invoke<ProviderTestResult>('test_provider_draft', { draft }),
  getHooks: () => invoke<import('./types').Hook[]>('get_hooks'),
  saveHooks: (hooks: import('./types').Hook[]) => invoke<void>('save_hooks', { hooks }),
  tryHook: (hook: import('./types').Hook) => invoke<{ code: number; stdout: string; stderr: string; millis: number; input: unknown }>('try_hook', { hook }),
  probeModelTools: (providerId: string, modelId: string) => invoke<{ verified: boolean; supported: boolean; detail: string; probedAt: string }>('probe_model_tools_command', { providerId, modelId }),
  /** The same check against an unsaved draft. Nothing is recorded. */
  probeModelToolsDraft: (draft: ProviderDraft, modelId: string) => invoke<{ verified: boolean; supported: boolean; detail: string; probedAt: string }>('probe_model_tools_draft', { draft, modelId }),
  listProviderModelsDraft: (draft: ProviderDraft) => invoke<RemoteModel[]>('list_provider_models_draft', { draft }),
  listProviderModels: (id: string) => invoke<ProviderConnection>('list_provider_models', { id }),
  testProviderInference: (id: string, modelId: string) => invoke<ProviderTestResult>('test_provider_inference', { id, modelId }),
  readLocalConnector: (id: string) => invoke<LocalServerConfig>('read_local_connector', { id }),
  saveLocalConnector: (server: LocalServerConfig) => invoke<void>('save_local_connector', { server }),
  saveRemoteConnector: (server: RemoteServerConfig) => invoke<void>('save_remote_connector', { server }),
  removeRemoteConnector: (id: string) => invoke<void>('remove_remote_connector', { id }),
  resolveConnectorCommand: (command: string) => invoke<{ executable?: string | null; home: string }>('resolve_connector_command', { command }),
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
    invoke<Conversation>('create_conversation', { projectId, agent, detached: projectId === null }),
  prepareAgent: (conversationId: string | null, projectId: string | null, agent: { harness: string; model?: string | null; reasoningEffort?: string | null; approvalMode?: string | null }) =>
    invoke<void>('prepare_agent', { conversationId, projectId, agent }),
  listAgentCommands: (conversationId: string | null, projectId: string | null, agent: { harness: string; model?: string | null; reasoningEffort?: string | null; approvalMode?: string | null }) =>
    invoke<AgentCommand[]>('list_agent_commands', { conversationId, projectId, agent }),
  forkConversation: (conversationId: string, throughMessageId: string) =>
    invoke<{ conversation: Conversation; workspace: WorkspaceIndex }>('fork_conversation', { conversationId, throughMessageId }),
  renameConversation: (id: string, title: string) => invoke<void>('rename_conversation', { id, title }),
  generateConversationTitle: (id: string, expectedTitle: string, options?: import('./types').TitleOptions) =>
    invoke<string | null>('generate_conversation_title', { id, expectedTitle, options }),
  deleteConversations: async (ids: string[]) => {
    const result = await invoke<{ deleted: string[]; error: string | null }>('delete_conversations', { ids });
    if (result.deleted.length) clearConversationCache(result.deleted);
    return result;
  },
  deleteConversation: async (id: string) => {
    await invoke<void>('delete_conversation', { id });
    clearConversationCache(id);
  },
  conversationTools: (id: string) => invoke<ConversationTools>('get_conversation_tools', { id }),
  saveConversationTools: (id: string, tools: ConversationTools) => invoke<void>('save_conversation_tools', { id, tools }),
  rememberedTools: () => invoke<RememberedTools>('get_remembered_tools'),
  saveRememberedTools: (tools: RememberedTools) => invoke<void>('save_remembered_tools', { tools }),
  preferredModel: () => invoke<ModelSelection>('preferred_model'),
  savePreferredModel: (selection: ModelSelection) => invoke<void>('save_preferred_model', { selection }),
  saveConversationModel: (id: string, selection: ModelSelection) => invoke<void>('save_conversation_model', { id, selection }),
  /** What may come next after the last answer, or null when nothing is obvious. */
  suggestNextPrompt: (id: string, model?: ModelSelection) => invoke<string | null>('suggest_next_prompt', { id, model }),
  /** What was sent before, the newest first: in one thread, or in all of them. */
  recentPrompts: (id: string | null) => invoke<string[]>('recent_prompts', { id }),
  /** A thread as text, to attach to a message in another one. */
  threadReference: (id: string) => invoke<string>('thread_reference', { id }),
  exportConversation: (id: string, path: string, messageIds?: string[]) => invoke<void>('export_conversation', { id, path, messageIds }),
  readThreadFile: (path: string) => invoke<import('./types').ThreadFile>('read_thread_file', { path }),
  /** `code` adds commits that are not pushed and edits that are not committed. */
  saveThreadFile: (id: string, path: string, code: boolean) => invoke<void>('save_thread_file', { id, path, code }),
  openThreadFile: (path: string, projectId: string | null, code: boolean) => invoke<{ id: string; warning: string | null }>('open_thread_file', { path, projectId, code }),
  exportProject: (id: string, path: string) => invoke<void>('export_project', { id, path }),
  usageHistory: (since: number) => invoke<import('./usage').UsageRow[]>('usage_history', { since }),
  antigravityUsageLimits: (instanceId: string) =>
    invoke<import('./usage').QuotaWindow[]>('antigravity_usage_limits', { instanceId }),
  recoverTranscript: (id: string, since: number | undefined, finished: boolean) =>
    invoke<import('../hooks/useRunRecovery').TranscriptDelta>('recover_transcript', { id, since, finished }),
  transcriptPage: async (id: string, before?: string, anchor?:string,after?:string) => {
    const page = await invoke<{ messages: Message[]; presentations: import('./types').PresentationRecord[]; hasMore: boolean; hasNewer?: boolean; firstPrompt: string | null }>('transcript_page', { id, before,anchor,after });
    const visuals = new Map(page.presentations.map(p => [p.messageId, p]));
    return { ...page, messages: page.messages.map(m => ({ ...m, presentation: visuals.get(m.id) })) };
  },
  messages: async (id: string) => {
    const [messages, presentations] = await Promise.all([
      invoke<Message[]>('get_messages', { id }),
      invoke<import('./types').PresentationRecord[]>('get_presentations', { conversationId: id }).catch(() => []),
    ]);
    const presentationMap = presentations?.length
      ? new Map(presentations.map(p => [p.messageId, p]))
      : null;
    return messages.map(message => ({ ...message, presentation: presentationMap?.get(message.id) }));
  },
  getConversationRun: (conversationId: string) => invoke<RunRecord | null>('get_conversation_run', { conversationId }),
  listActiveRuns: () => invoke<import('./types').ActiveRunSnapshot[]>('list_active_runs'),
  getPendingTurn: (conversationId: string) => invoke<import('./types').PendingTurn | null>('get_pending_turn', { conversationId }),
  discardPendingTurn: (conversationId: string, id: string) => invoke<void>('discard_pending_turn', { conversationId, id }),
  /** Text for a commit or a pull request, written from the changes. Nothing is committed. */
  draftChangeText: (root: string, kind: 'commit' | 'pull', options: { instructions?: string; hint?: string; base?: string; template?: string; model?: ModelSelection }) =>
    invoke<{ title: string; body: string }>('draft_change_text', { root, kind, options }),
  worktreeSettings: (settings?: import('./types').WorktreeSettings) => invoke<import('./types').WorktreeSettingsView>('worktree_settings', { settings }),
  startThreadWorktree: (conversationId: string, start: { message: string; base?: string; branch?: string; setup?: string }) =>
    invoke<import('./types').StartedWorktree>('start_thread_worktree', { conversationId, start }),
  /** Works in the worktree of another thread: same files, same branch. */
  joinThreadWorktree: (conversationId: string, other: string) => invoke<WorkspaceIndex>('join_thread_worktree', { conversationId, with: other }),
  leaveThreadWorktree: (conversationId: string, removeFiles: boolean, force = false) =>
    invoke<WorkspaceIndex>('leave_thread_worktree', { conversationId, removeFiles, force }),
  threadWorktree: (conversationId: string) => invoke<import('./types').ThreadWorktree | null>('thread_worktree', { conversationId }),
  worktreeOverview: () => invoke<import('./types').WorktreeRepository[]>('worktree_overview'),
  worktreeDetails: (path: string) => invoke<import('./types').WorktreeDetails>('worktree_details', { path }),
  showWorktree: (path: string) => invoke<void>('show_worktree', { path }),
  removeWorktree: (path: string, force: boolean, deleteBranch: boolean) =>
    invoke<import('./types').WorktreeRepository[]>('remove_worktree', { path, force, deleteBranch }),
  /** Without `apply` this only reports what would go. */
  cleanWorktrees: (apply: boolean) => invoke<import('./types').WorktreeReport>('clean_worktrees', { apply }),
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
  savePreferences: (preferences: Preferences) => invoke<void>('save_preferences', { preferences }),
  retrievalStatus: (root: string) => invoke<RetrievalStatus>('retrieval_status', { root }),
  retrievalModel: (action: 'download' | 'cancel' | 'import' | 'remove' | 'verify') =>
    invoke<void>('retrieval_model', { action }),
  retrievalIndexAction: (root: string, action: 'enable' | 'rebuild' | 'pause' | 'resume' | 'refresh' | 'clear', options?: RetrievalOptions) =>
    invoke<void>('retrieval_index_action', { root, action, options }),
  retrievalSearch: (root: string, query: string) => invoke<RetrievalResults>('retrieval_search', { root, query }),
  retrievalSharing: (root: string) => invoke<SharingProvider[]>('retrieval_sharing', { root }),
  retrievalConfigure: (root: string, provider: string, shares: RetrievalShares) =>
    invoke<void>('retrieval_configure', { root, provider, shares }),
  retrievalRecallPreview: (root: string, provider: string, draft: string) =>
    invoke<RecallPreview>('retrieval_recall_preview', { root, provider, draft }),
  retrievalFolders: (root: string) => invoke<NoteFolder[]>('retrieval_folders', { root }),
  retrievalPickFolder: (root: string) => invoke<boolean>('retrieval_pick_folder', { root }),
  retrievalFolderAction: (root: string, id: string, action: 'refresh' | 'pause' | 'resume' | 'allowExports' | 'blockExports' | 'exclude', exclude?: string[]) =>
    invoke<void>('retrieval_folder_action', { root, id, action, exclude }),
  retrievalDisconnectFolder: (root: string, id: string) => invoke<void>('retrieval_disconnect_folder', { root, id }),
  retrievalSearchNotes: (root: string, query: string) => invoke<NoteHit[]>('retrieval_search_notes', { root, query }),
  retrievalReadNote: (root: string, id: string, path: string) =>
    invoke<{ path: string; label: string; text: string; links: NoteLink[] }>('retrieval_read_note', { root, id, path }),
  retrievalOpenNote: (root: string, id: string, path: string, obsidian: boolean) =>
    invoke<void>('retrieval_open_note', { root, id, path, obsidian }),
  /** Without `confirmed` this only returns the note that would be written. */
  retrievalExportNote: (root: string, folder: string, source: string, title: string, confirmed?: string) =>
    invoke<{ file: string; content: string }>('retrieval_export_note', { root, folder, source, title, confirmed }),
  memoryFactsPage: (scope: string, query: string, inactive: boolean, offset: number) =>
    invoke<{ facts: FactRecord[]; total: number }>('memory_facts_page', { scope, query, inactive, offset }),
  memoryUpdateFact: (id: string, action: FactAction, text?: string) =>
    invoke<FactRecord>('memory_update_fact', { id, action, text }),
  memorySaveSummary: (conversationId: string, title: string, body: string, messages: string[], symbols: string[]) =>
    invoke<string>('memory_save_summary', { conversationId, title, body, messages, symbols }),
  memorySummaries: (root: string, query: string) => invoke<MemorySummary[]>('memory_summaries', { root, query }),
  memoryUpdateSummary: (root: string, id: string, action: 'forget' | 'detach') =>
    invoke<void>('memory_update_summary', { root, id, action }),
  documentIndexStatus: (root: string) => invoke<{ enabled: boolean; paths: string[]; updatedAt: number }>('document_index_status', { root }),
  saveDocumentIndex: (root: string, enabled: boolean, paths: string[]) => invoke<{ enabled: boolean; paths: string[]; updatedAt: number }>('save_document_index', { root, enabled, paths }),
  searchDocumentIndex: (root: string, query: string) => invoke<{ path: string; line: number; excerpt: string }[]>('search_document_index', { root, query }),
  sendMessage: (conversationId: string, content: string, onEvent: (event: ChatEvent) => void, connectorIds: string[] = [], connectorTools: ToolSelection[] = [], planMode = false, reasoningMode?: Preferences['reasoningMode'], recoveryId?: string, resumeFailedMessageId?: string, resumeTaskId?: string, expectedHarness?: string) => {
    const channel = new Channel<ChatEvent>();
    channel.onmessage = onEvent;
    return invoke<void>('send_message', { conversationId, content, channel, connectorIds, connectorTools, planMode, reasoningMode, recoveryId, resumeFailedMessageId, resumeTaskId, expectedHarness });
  },
  steerGeneration: (conversationId: string, runId: string, content: string) =>
    invoke<void>('steer_generation', { conversationId, runId, content }),
  cancelGeneration: (conversationId?: string) => invoke<void>('cancel_generation', { conversationId }),
  resumeGeneration: (conversationId: string, taskId?: string) => invoke<{ taskId: string; question: string; pending: string[]; completed: string[]; checkpoint: string }>('resume_generation', { conversationId, taskId }),
  resolveToolApproval: (id: string, allow: boolean) => invoke<void>('resolve_tool_approval', { id, allow }),
  resolveAskUser: (id: string, choice: string | null) => invoke<void>('resolve_ask_user', { id, choice }),
  resolveMcpInput: (id: string, action: 'accept' | 'decline' | 'cancel', content?: Record<string, unknown>) => invoke<void>('resolve_mcp_input', { requestId: id, action, content }),
  getTodos: (conversationId: string) => invoke<TodoItem[]>('get_todos', { conversationId }),
  clearTodos: (conversationId: string) => invoke<void>('clear_todos', { conversationId }),
  inspectSubagent: (conversationId: string, childRunId: string) =>
    invoke<{ model?: string; answer?: string; truncated: boolean }>('inspect_subagent', { conversationId, childRunId }),
  listSubagentRuns: (conversationId: string) => invoke<import('./types').SubagentRun[]>('list_subagent_runs', { conversationId }),
  messageSubagent: (conversationId: string, childRunId: string, message: string) =>
    invoke<void>('message_subagent', { conversationId, childRunId, message }),
  pendingSubagentApprovals: () => invoke<{ conversationId: string; request: import('./types').ToolApproval }[]>('pending_subagent_approvals'),
  /** Names only. A value adds or replaces one; a name alone removes it. */
  privateValues: (conversationId: string, name?: string, value?: string) =>
    invoke<{ name: string; minutesLeft: number }[]>('private_values', { conversationId, name, value }),
  turnTreeChanges: (conversationId: string, messageId: string) =>
    invoke<import('./types').TurnTree>('turn_tree_changes', { conversationId, messageId }),
  rewindPreview: (conversationId: string, messageId: string) =>
    invoke<import('./types').RewindPlan>('turn_rewind_preview', { conversationId, messageId }),
  rewindApply: (conversationId: string, messageId: string, token: string) =>
    invoke<{ changed: number; failed: { path: string; reason: string }[] }>('turn_rewind_apply', { conversationId, messageId, token }),
  /** Lists the thread's other repositories. `paths` replaces the list. */
  threadRepositories: (conversationId: string, paths?: string[]) =>
    invoke<import('./types').LinkedRepository[]>('thread_repositories', { conversationId, paths }),
  threadWindows: () => invoke<string[]>('thread_windows'),
  onThreadWindows: (onChange: (ids: string[]) => void) =>
    listen<string[]>('lmcode://thread-windows', event => onChange(event.payload)),
  /** `messageId` is shown when the thread already has a window. */
  openThreadWindow: (conversationId: string, messageId?: string) => invoke<void>('open_thread_window', { conversationId, messageId }),
  onRevealMessage: (onReveal: (messageId: string) => void) => listen<string>('lmcode://reveal-message', event => onReveal(event.payload)),
  closeThreadWindow: (conversationId: string) => invoke<void>('close_thread_window', { conversationId }),
  /** `edited` names the message whose text is the opened thread's draft. */
  showInMainWindow: (target: { conversationId?: string; messageId?: string; page?: string; edited?: { conversationId: string; messageId: string } }) => invoke<void>('show_in_main_window', target),
  onMainNavigate: (onOpen: (target: { conversationId?: string | null; messageId?: string | null; page?: string | null; edited?: { conversationId: string; messageId: string } | null }) => void) =>
    listen<Parameters<typeof onOpen>[0]>('lmcode://main-navigate', event => onOpen(event.payload)),
  interruptSubagent: (childRunId: string) => invoke<boolean>('interrupt_subagent', { childRunId }),
  listFacts: (scope: string, limit?: number) => invoke<MemoryFact[]>('list_facts', { scope, limit }),
  teachFact: (scope: string, fact: string) => invoke<MemoryFact>('teach_fact_cmd', { scope, fact }),
  forgetFact: (id: string) => invoke<boolean>('forget_fact', { id }),
  onRunsChanged: (refresh:()=>void) => listen('lmcode://runs-changed',refresh),
  onSessionActivity: (conversationId: string, onActivity: (seq: number) => void) =>
    listen<{ conversationId: string; seq: number }>('lmcode://session-activity', event => {
      if (event.payload.conversationId === conversationId && Number.isSafeInteger(event.payload.seq)) onActivity(event.payload.seq);
    }),
  getSessionEvents: (conversationId: string, fromSeq?: number | null, limit?: number | null, page?: { beforeSeq?: number; latest?: boolean }) =>
    invoke<SessionEvent[]>('get_session_events', { conversationId, fromSeq, limit, ...page }),
  searchSessions: (query: string, limit?: number | null, conversationIds?: string[], offset?: number, role?: string) =>
    invoke<Hit[]>('search_sessions', { query, limit, conversationIds, offset, role }),
  /** Messages of one thread that contain the text, oldest first, with how often. */
  findInConversation: (conversationId: string, query: string) =>
    invoke<{ messageId: string; count: number }[]>('find_in_conversation', { conversationId, query }),
  /** Bookmarked messages from any thread. Deleted ones are left out. */
  bookmarkedMessages: (messageIds: string[], query: string) =>
    invoke<import('./types').BookmarkedMessage[]>('bookmarked_messages', { messageIds, query }),
  /** The opening message and the last few, without loading the thread. */
  conversationExcerpts: (conversationId: string) =>
    invoke<Pick<Message, 'role' | 'content'>[]>('conversation_excerpts', { conversationId }),
  getOfflineMode: () => invoke<boolean>('get_offline_mode'),
  setOfflineMode: (enabled: boolean) => invoke<void>('set_offline_mode', { enabled }),
  // The backend resolves the path inside the selected workspace before it
  // hands it to the operating system; the renderer cannot open an arbitrary
  // absolute path.
  openWorkspacePath: (path: string, root?: string | null) => invoke<void>('open_workspace_path', { path, root: root ?? null }),
  detectEditors: () => invoke<DetectedEditor[]>('detect_editors'),
  openInEditor: (editorId: string, path: string, root?: string | null) =>
    invoke<void>('open_in_editor', { editorId, path, root: root ?? null }),
  listPermissionRules: () => invoke<PermissionRuleView[]>('list_permission_rules'),
  savePermissionRules: (rules: PermissionRuleView[]) => invoke<void>('save_permission_rules', { rules }),
  /** What the saved rules decide about something. Nothing runs. */
  tryPermissionRules: (action: PermissionRuleView['action'], resource: string, mode: AccessMode) =>
    invoke<{ effect: PermissionRuleView['effect']; rule?: number | null; reason?: string | null }>('try_permission_rules', { action, resource, mode }),
  runtimeDiagnostics: () => invoke<import('./types').RuntimeDiagnostics>('runtime_diagnostics'),
  clearSearchCache: () => invoke<void>('clear_search_cache'),
  /** Whether the computer runs on its battery. Null without one. */
  powerSource: () => invoke<boolean | null>('power_source'),
  maintenance: (settings?: import('./types').MaintenanceSettings) => invoke<import('./types').MaintenanceView>('maintenance', { settings }),
  runMaintenance: () => invoke<import('./types').MaintenanceReport>('run_maintenance'),
  /** Returns the bytes this gave back. */
  compactDatabase: () => invoke<number>('compact_database'),
  onMaintenanceDone: (handler: (report: import('./types').MaintenanceReport) => void) =>
    listen<import('./types').MaintenanceReport>('maintenance-done', event => handler(event.payload)),
  appResources: () => invoke<import('./types').AppResources>('diagnostics_resources'),
  stopAppProcess: (pid: number, started: number, force: boolean) => invoke<void>('diagnostics_stop', { pid, started, force }),
  failedResponses: () => invoke<import('./types').FailedResponse[]>('diagnostics_failures'),
  appLog: () => invoke<{ text: string; folder: string }>('diagnostics_log'),
  reportProblem: (message: string) => invoke<void>('diagnostics_report', { message }),
  saveDiagnosticReport: (path: string, parts: { log: boolean; failures: boolean; notes: string[] }) => invoke<void>('save_diagnostic_report', { path, parts }),
  openAppFolder: (kind: 'data' | 'logs') => invoke<void>('open_app_folder', { kind }),
  securityOverview: () => invoke<{ vault: string; savedSecrets: number; private?: boolean | null }>('security_overview'),
  /** Stores and reads a value that means nothing. The system may ask for the keyring's password. */
  checkVault: () => invoke<void>('check_vault'),
  aboutApp: () => invoke<import('./types').AboutApp>('about_app'),
  updates: (change?: { automatic?: boolean; skip?: string }) => invoke<import('./types').UpdatesView>('updates', { change }),
  checkForUpdates: () => invoke<import('./types').UpdatesView>('check_for_updates'),
  onUpdateAvailable: (handler: (view: import('./types').UpdatesView) => void) =>
    listen<import('./types').UpdatesView>('update-available', event => handler(event.payload)),
  /** A notification of the operating system. Clicking it opens the thread. */
  showNotification: (title: string, body: string, conversationId?: string, urgent = false) =>
    invoke<void>('show_notification', { title, body, conversationId, urgent }),
  storageUsage: (preview?: number) => invoke<import('./types').StorageReport>('storage_usage', { preview }),
  saveSnapshotRetention: (keep: number) => invoke<void>('save_snapshot_retention', { keep }),
  saveArtifactRetention: (mib: number) => invoke<void>('save_artifact_retention', { mib }),
  cleanSnapshots: (id: string, keep: number, expected: string[]) =>
    invoke<number>('clean_snapshots', { id, keep, expected }),
  retrySnapshotCleanup: () => invoke<number>('retry_snapshot_cleanup'),
  listSnapshots: (conversationId: string) => invoke<SnapshotView[]>('list_snapshots', { conversationId }),
  getStagedRevert: (conversationId: string) => invoke<StagedRevertView | null>('get_staged_revert', { conversationId }),
  stageRevert: (conversationId: string, snapshotId: string) => invoke<StagedRevertView>('stage_revert', { conversationId, snapshotId }),
  discardRevert: (stagedId: string) => invoke<void>('discard_revert', { stagedId }),
  commitRevert: (stagedId: string) => invoke<RevertReportView>('commit_revert', { stagedId }),
  listPluginBundles: () => invoke<import('./types').PluginBundle[]>('list_plugin_bundles'),
  installPluginBundle: (id: string) => invoke<void>('install_plugin_bundle', { id }),
  removePluginBundle: (id: string) => invoke<void>('remove_plugin_bundle', { id }),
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
  getLearningProgress: (conversationId: string | null = null, target?: { artifactKey: string; kind: string; messageId: string | null }) =>
    invoke<import('./types').LearningProgressRecord[]>('get_learning_progress', {
      conversationId, ...target,
    }),
  saveLearningProgress: (progress: import('./types').LearningProgressInput) =>
    invoke<import('./types').LearningProgressRecord>('save_learning_progress', { progress }),
  saveExternalHarnessConfig: (config: import('./types').ExternalHarnessConfig) =>
    invoke<import('./types').ExternalHarnessConfig>('save_external_harness_config', { config }),
  getConversationHarness: (conversationId: string | null = null) =>
    invoke<import('./types').ConversationHarnessState>('get_conversation_harness', { conversationId }),
  setConversationHarness: async (
    conversationId: string,
    harness: string | null,
    options?: { model?: string | null; reasoningEffort?: string | null; approvalMode?: string | null },
  ) => {
    const state = await invoke<import('./types').ConversationHarnessState>('set_conversation_harness', {
      conversationId,
      harness,
      model: options?.model ?? null,
      reasoningEffort: options?.reasoningEffort ?? null,
      approvalMode: options?.approvalMode ?? null,
    });
    notifyThreadAgentChanged();
    return state;
  },
  threadAgents: () => invoke<import('./types').ThreadAgents>('thread_agents'),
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
  acpRegistryAgents: () => invoke<import('./types').RegistryAgent[]>('acp_registry_agents'),
  acpRegistryInstall: (task: string, agentId: string, instanceId?: string) =>
    invoke<import('./types').ProviderHubSnapshot>('acp_registry_install', { task, agentId, instanceId }),
  acpRegistryCancel: (id: string) => invoke<void>('acp_registry_cancel', { id }),
  onAcpRegistryProgress: (handler: (event: { id: string; phase: string; percent?: number | null }) => void) =>
    listen<{ id: string; phase: string; percent?: number | null }>('acp-registry', event => handler(event.payload)),
  acpSignIn: (task: string, instanceId: string, method: string) => invoke<string>('acp_sign_in', { task, instanceId, method }),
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
  /** The person chooses what is in the picture. Nothing comes back when they stop. */
  captureScreen: () => invoke<ClipboardImage | null>('capture_screen'),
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
  // Organization management. The backend answers `managed: false` in personal use.
  // The other commands are in `src/enterprise/native.ts`, which loads on demand.
  enterpriseStatus: () => invoke<import('../enterprise/status').EnterpriseStatus>('enterprise_status'),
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

