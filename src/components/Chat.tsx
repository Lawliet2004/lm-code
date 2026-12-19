import { useDraftHistory } from '../hooks/useDraftHistory';
import { ChatMark } from './ChatMark';
import {
  COMPACT_EFFORT_LABELS,
  computeAccountBadges,
  formatCompactModelName,
  resolveApiProviderBrand,
  resolveModelInfo,
  transientAgentError,
} from '../lib/providerHub';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { useOwnedProcess } from '../lib/ownedProcess';
import { useToolOutput } from '../lib/toolOutput';
import { changedFiles, imageArtifactIds, toolKindOf, toolRecord } from '../lib/toolActivity';
import { reduceTurnItems, type TurnItem } from '../lib/turnItems';
import { FileResult } from './FileResult';
import { partitionActivity } from '../lib/activity';
import { WorkSummary } from './WorkSummary';
import { AnswerSources, useAnswerEvidence, answerSourceLinks } from './AnswerSources';
import { MessageCopyIcon, UserMessageCopyIcon, UserMessageEditIcon } from './MessageCopyIcon';
import { TraceIcon } from './TraceIcon';
import { ScreenshotPreview } from './ScreenshotPreview';
import { ImageLightbox, ImageLightboxAttachContext, ImagePreviewDialog, type EditedImageAttachInput } from './ImageLightbox';
import { applyImageEditSave, restoreImageEditVersion } from '../lib/imageEditor';
import { Suspense, lazy, type Dispatch, type SetStateAction, type ReactNode, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Clock, FileText, GitBranch, GitFork, Mic, Play, Square, Upload, X } from 'lucide-react';
import { formatClockTime, formatTurnTimestamp, normalizeEpochMs, shouldShowTurnTimestamp } from '../lib/messageTime';
import { collectKnownFiles, sameFileMap } from '../lib/fileLinks';
import { languageFromPath } from '../lib/highlight';
import { isPdfPath } from '../lib/sidebarLinks';
import { useSidebarRouter } from '../lib/sidebarContext';
import { CodeBlock } from './CodeBlock';
import { FileTypeIcon } from './FileTypeIcon';
import { computeWorkMeta } from '../lib/workSummary';
import {
  attachmentAccept,
  clipboardImageToFile,
  composeMessage,
  extractClipboardFiles,
  extractDroppedFiles,
  hasClipboardImageUri,
  isFileDrag,
  readAttachment,
  userMessageParts,
  type Attachment,
} from '../lib/attachments';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { GIT_BRANCH_CHANGED_EVENT } from '../lib/gitEvents';
import { prefersReducedMotion } from '../lib/appearance';
import type {
  Message,
  Project,
  ContextUsage,
  ModelSelection,
  ProviderConnection,
  PreflightBreakdown,
  ToolSelection,
  ExternalHarnessConfig,
  FavoriteModel,
  HarnessDetectionStatus,
  HarnessKind,
  HarnessSelectionChange,
  SkillView,
  VoiceStateSnapshot,
} from '../lib/types';
import { HarnessModelPicker } from './HarnessModelPicker';
import { ProjectPicker } from './ProjectPicker';
import { ComposerTools } from './ComposerTools';
import { ResponseMetrics } from './ResponseMetrics';
import { ToolResultExtras } from './ToolResultExtras';
import type { InstalledModel } from '../lib/types';
import { ActivityTimeline, activityTools, useSessionActivity } from './ActivityTimeline';
import { ActivityLabel, isModelActivity, pauseHiddenMotion, ThinkingIndicator } from './ActivityIndicator';
import { ReasoningDisclosure } from './ReasoningDisclosure';
import { ContextControl } from './ContextControl';
import { CommandRunCard } from './CommandRunCard';
import { isPlanStateTool, PlanChecklist, todosFromPlanEvents, useConversationTodos } from './PlanChecklist';
import { AnswerNavigation } from './AnswerNavigation';
import { TurnNavigator } from './TurnNavigator';
import { CanvasPanel } from './CanvasPanel';
import { artifactVersions, extractArtifacts, findArtifact } from '../lib/canvas';
import type { PendingTurn, RunRecord, SessionEvent, TaskOutcome } from '../lib/types';
import { MessageRenderer } from '../genui/MessageRenderer';
import { ResearchContext, type HostClaim } from '../genui/grounding';
import { usePresentationMode } from '../hooks/usePresentationMode';
import { usePopoverFit } from '../hooks/usePopoverFit';
import { matchSlashCommands, parseLeadingSlashCommand, stripLeadingSketchCommand, type KnowledgeSlashCommand } from '../knowledge/artifacts/slashCommands';
import {
  extractFileMentions,
  findActiveMention,
  formatMentionPath,
  normalizeMentionPath,
  rankWorkspaceSuggestions,
  removeFileMention,
} from '../lib/mentions';
import { useChatSettings } from '../lib/chatSettings';
import { nextSketchFilename, type SketchElement, type SketchRenderResult } from '../lib/sketch';
const SketchPad = lazy(() => import('./SketchPad').then(module => ({ default: module.SketchPad })));
import { SelectionQuoteToolbar } from './SelectionQuoteToolbar';
import { appendQuote, prependQuotesToDraft, quotePreviewText, type QuotedSelection } from '../lib/quotes';

const ACTIVITY_STATE_LABELS: Record<string, string> = {
  Preparing: 'Preparing',
  ExecutingTools: 'Using tools',
  queued: 'Queued',
  generating: 'Writing',
  awaiting_approval: 'Needs approval',
  Streaming: 'Writing',
};

function activityStateLabel(state: string) {
  return ACTIVITY_STATE_LABELS[state] ?? state.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
}

const EMPTY_ATTACHMENTS: Attachment[] = [];
const EMPTY_QUOTES: QuotedSelection[] = [];
const EMPTY_SOURCES: string[] = [];
const EMPTY_TOOLS: ToolSelection[] = [];

interface Props {
  composerPermissions?: ReactNode;
  reasoningMode?: 'auto' | 'quick' | 'think';
  conversationKey?: string;
  draftOwner?: string;
  draftProjectId?: string | null;
  pendingTurn?: PendingTurn | null;
  recoveryBusy?: boolean;
  onRecoverPending?: () => void;
  onDiscardPending?: () => void;
  attachmentDrafts?: Record<string, Attachment[]>;
  onAttachmentDraftsChange?: Dispatch<SetStateAction<Record<string, Attachment[]>>>;
  externalDragActive?: boolean;
  contextUsage?: ContextUsage;
  modelLabel?: string;
  modelIdentity?: string;
  selectionIssue?: boolean;
  draft?: string;
  onDraftChange?: (value: string | ((previous: string) => string)) => void;
  onRestoreDraft?: (conversationId: string, value: string) => void;
  messages: Message[];
  generating: boolean;
  ready: boolean;
  loading: boolean;
  disabled?: boolean;
  preset?: string;
  connectorIds?: string[];
  connectorTools?: ToolSelection[];
  onSend: (content: string, options?: { planMode?: boolean }) => Promise<void>;
  onCancel: () => void;
  onResume?: (taskId?: string) => void;
  onContinueFailed?: (messageId: string) => void;
  paused?: boolean;
  onConfigure: () => void;
  planMode?: boolean;
  onTogglePlanMode?: (enabled: boolean) => void;
  onConfigureLocalModel?: (filename: string) => void;
  liveActivity?: { state?: string; activity?: string } | null;
  providers?: ProviderConnection[];
  onSelectModel?: (selection: ModelSelection) => Promise<void>;
  chatError?: string;
  chatNotice?: string;
  onDismissError?: () => void;
  projects?: Project[];
  activeProjectId?: string | null;
  projectName?: string;
  projectPath?: string;
  externalHarnesses?: HarnessDetectionStatus[];
  externalHarnessConfig?: ExternalHarnessConfig | null;
  activeHarness?: HarnessKind;
  activeHarnessModel?: string | null;
  activeHarnessEffort?: string | null;
  preferredModel?: ModelSelection;
  onSelectHarnessSelection?: (selection: HarnessSelectionChange) => Promise<void>;
  onSetDefaultProvider?: (
    instanceId: string,
    options?: { modelId?: string; preferredModel?: ModelSelection },
  ) => Promise<void>;
  onToggleFavoriteModel?: (fav: FavoriteModel) => Promise<void>;
  onRefreshHarnesses?: () => Promise<void>;
  refreshingHarnesses?: boolean;
  modelSelection?: ModelSelection;
  onConfigureApi?: () => void;
  onSelectProject?: (id: string | null) => Promise<void> | void;
  onChooseProject?: () => Promise<boolean | void>;
  onConfigureHarnesses?: (account?: string) => void;
  voiceState?: VoiceStateSnapshot | null;
  voicePanel?: ReactNode;
  voiceActive?: boolean;
  onLiveVoice?: () => void;
  onToggleVoice?: () => void;
  onSideQuestion?: (text: string) => void;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenReview?: () => void;
  onForkMessage?: (messageId: string) => void;
  forkBusy?: boolean;
}

const ToolMessage = memo(function ToolMessage({ message }: { message: Message }) {
  const output = useToolOutput(message.conversationId, message.id);
  const inspectingRead = useRef(false);
  const record: Record<string, unknown> = toolRecord(message);
  const request = record.request && typeof record.request === 'object' ? (record.request as Record<string, unknown>) : record;
  const name = typeof request.name === 'string' ? request.name : 'Tool';
  const connector = typeof request.connector === 'string' ? request.connector : 'Connector';
  const displayConnector = connector === 'Harness' ? 'Local' : connector;
  const localName = typeof request.localServerName === 'string' && request.localServerName ? request.localServerName : undefined;
  const result = record.result;
  const resultRecord = result !== null && typeof result === 'object' && !Array.isArray(result) ? (result as Record<string, unknown>) : null;
  const dataRecord = resultRecord && resultRecord.data && typeof resultRecord.data === 'object' && !Array.isArray(resultRecord.data) ? (resultRecord.data as Record<string, unknown>) : null;
  const payload = dataRecord ?? resultRecord;
  const processData = payload?.process && typeof payload.process === 'object' ? payload.process as Record<string, unknown> : payload;
  const processId = ['process_start', 'shell_run', 'process_poll', 'process_write', 'process_stop', 'check_run', 'check_report', 'verification_run', 'verification_report'].includes(name)
    ? typeof processData?.id === 'string' ? processData.id : typeof payload?.processId === 'string' ? payload.processId : typeof resultRecord?.processId === 'string' ? resultRecord.processId : undefined : undefined;
  const nativeProcess = resultRecord?.metadata && typeof resultRecord.metadata === 'object'
    ? (resultRecord.metadata as Record<string, unknown>).family === 'harness' : request.connector === 'Harness';
  const savedProcessState = processData?.state ?? payload?.processState ?? payload?.processStatus ?? payload?.status;
  const ownedProcess = useOwnedProcess(message.conversationId, nativeProcess && (savedProcessState === 'running' || !savedProcessState) ? processId : undefined);
  const process = ownedProcess.snapshot ?? processData;
  const processState = processId ? String(process?.state ?? payload?.processState ?? payload?.processStatus ?? payload?.status
    ?? (resultRecord?.isError ? 'failed' : 'exited')) : undefined;
  const frames = Array.isArray(process?.output) ? process.output as { stream?: string; text?: string }[] : [];
  const processStdout = frames.filter(frame => frame.stream !== 'stderr').map(frame => frame.text ?? '').join('');
  const processStderr = frames.filter(frame => frame.stream === 'stderr').map(frame => frame.text ?? '').join('');
  const logsRecord = dataRecord && dataRecord.logs && typeof dataRecord.logs === 'object' && !Array.isArray(dataRecord.logs) ? (dataRecord.logs as Record<string, unknown>) : null;
  // A tool result is either the `lmcode.tool-envelope/1` envelope (whose
  // payload lives under `data`) or a legacy bare object. Both shapes are
  // read here so a result is never silently dropped from the transcript.
  const isStructured = (value: Record<string, unknown> | null) =>
    !!value && (typeof value.answer === 'string' || value.sources !== undefined || value.documents !== undefined);
  const checkReport = payload?.report && typeof payload.report === 'object'
    && ['check_run', 'check_report'].includes(name) ? payload.report : undefined;
  const structuredResult = checkReport ?? (dataRecord && 'result' in dataRecord
    ? dataRecord.result
    : isStructured(dataRecord)
    ? dataRecord
    : isStructured(resultRecord)
    ? resultRecord
    : undefined);
  const resultStatus = dataRecord && typeof dataRecord.resultStatus === 'string' ? dataRecord.resultStatus : undefined;
  const singleChange = Array.isArray(payload?.changes) && payload.changes.length === 1 ? payload.changes[0] : null;
  const diff = typeof payload?.diff === 'string' ? payload.diff
    : typeof resultRecord?.diff === 'string' ? resultRecord.diff
    : typeof singleChange?.diff === 'string' ? singleChange.diff : null;
  const stdout = processStdout || (message.status === 'streaming' && output.stdout ? output.stdout : typeof logsRecord?.stdout === 'string' ? logsRecord.stdout : resultRecord && typeof resultRecord.stdout === 'string' ? resultRecord.stdout : typeof dataRecord?.stdout === 'string' ? dataRecord.stdout : '');
  const stderr = processStderr || (message.status === 'streaming' && output.stderr ? output.stderr : typeof logsRecord?.stderr === 'string' ? logsRecord.stderr : resultRecord && typeof resultRecord.stderr === 'string' ? resultRecord.stderr : typeof dataRecord?.stderr === 'string' ? dataRecord.stderr : '');
  const exitCode = typeof process?.exitCode === 'number' ? process.exitCode : dataRecord && typeof dataRecord.exitCode === 'number' ? dataRecord.exitCode : resultRecord && typeof resultRecord.exitCode === 'number' ? resultRecord.exitCode : null;
  const durationMs = typeof process?.durationMs === 'number' ? process.durationMs : typeof dataRecord?.durationMs === 'number' ? dataRecord.durationMs : resultRecord && typeof resultRecord.durationMs === 'number' ? resultRecord.durationMs : undefined;
  const errorRecord = resultRecord && resultRecord.error && typeof resultRecord.error === 'object' && !Array.isArray(resultRecord.error) ? (resultRecord.error as Record<string, unknown>) : null;
  const error = typeof ownedProcess.snapshot?.error === 'string' ? ownedProcess.snapshot.error : typeof errorRecord?.message === 'string' ? errorRecord.message : resultRecord && typeof resultRecord.error === 'string' ? resultRecord.error : null;
  const errorCode = typeof errorRecord?.code === 'string' ? errorRecord.code : undefined;
  const envelopeStatus = resultRecord && typeof resultRecord.status === 'string' ? resultRecord.status : undefined;
  const isError = resultRecord !== null && resultRecord.isError === true;
  const failed = message.status === 'error' || isError || Boolean(error) || (exitCode !== null && exitCode !== 0) || ['error', 'failed', 'failure', 'denied', 'cancelled', 'unknown'].includes(envelopeStatus ?? '');
  const decision = typeof request.decision === 'string' ? request.decision : undefined;
  const status = ownedProcess.notice && processState === 'running' ? 'interrupted' : processState === 'running' ? 'running' : ['stopped', 'unknown'].includes(processState ?? '') ? 'interrupted' : ['failed', 'timed_out'].includes(processState ?? '') ? 'failed' : message.status === 'interrupted'
    ? 'interrupted'
    : decision === 'denied'
    ? 'failed'
    : decision === 'pending'
    ? 'awaiting_approval'
    : message.status === 'streaming'
    ? 'running'
    : failed
    ? 'failed'
    : 'completed';
  const args = request.arguments as Record<string, unknown> | undefined;
  const command = typeof args?.command === 'string' ? args.command : undefined;
  const code = typeof args?.code === 'string' ? args.code : undefined;
  const language = typeof args?.language === 'string' ? args.language : undefined;
  const cwd = typeof args?.cwd === 'string' ? args.cwd : undefined;
  const artifactId = resultRecord && typeof resultRecord._artifactId === 'string' ? resultRecord._artifactId : null;
  const originalBytes = resultRecord && typeof resultRecord._originalBytes === 'number' ? resultRecord._originalBytes : null;
  const authorization = typeof request.authorization === 'string' ? request.authorization : undefined;

  const diagnosticResult = status === 'failed' && command && !stdout && !stderr && structuredResult == null ? resultRecord : null;
  const hasRecord = Object.keys(record).length > 0;
  const legacyOutput = message.status === 'streaming' ? '' : typeof result === 'string' ? result : hasRecord ? '' : message.content;
  const displayOutput = stdout || legacyOutput;
  // Keep structured records out of the terminal channel so log excerpts show
  // actual output, including for shell tools that return without a log.
  const rawResult = message.status !== 'streaming' && !displayOutput && !stderr && !diff && !diagnosticResult && !processId
    ? resultRecord?.data ?? result ?? (hasRecord ? record : undefined) : undefined;
  const resultValue = structuredResult ?? rawResult;
  const structuredJson = resultValue == null ? null : JSON.stringify(resultValue, null, 2);

  if (/^(workspace_read_file|read_file|view_file|file_read)$/.test(name) && status === 'completed' && typeof resultRecord?._artifactId !== 'string' && typeof payload?.content === 'string') {
    const args = request.arguments as Record<string, unknown> | undefined;
    const totalLines = typeof payload.totalLines === 'number' ? payload.totalLines : undefined;
    const start = args?.start_line ?? (args?.line_count !== undefined ? 1 : undefined);
    const first = payload.content.match(/^(\d+): /)?.[1];
    const last = payload.content.match(/(?:^|\n)(\d+): [^\n]*$/)?.[1];
    const lineRange = typeof start === 'number' && Number(first) === start && last
      ? first === last ? `line ${first}` : `lines ${first}–${last}` : undefined;
    return <article className="message message-tool" aria-label="tool message"><FileResult initiallyOpen={inspectingRead.current} path={String(payload.path ?? args?.path ?? 'File')} content={payload.content} totalLines={totalLines} lineRange={lineRange} sha256={typeof payload.sha256 === 'string' ? payload.sha256 : undefined} raw={record} /></article>;
  }

  return (
    <article className="message message-tool" aria-label="tool message">
      <ToolResultExtras name={name} result={resultRecord} conversationId={message.conversationId} />
      {ownedProcess.notice && <p className="process-notice" role="status">{ownedProcess.notice}</p>}
      {ownedProcess.snapshot?.truncated && <p className="process-notice">Earlier output was truncated. Showing retained process output.</p>}
      <CommandRunCard
        onInspect={open => { inspectingRead.current = open; }}
        onStopProcess={processId && nativeProcess && nativeAvailable && !ownedProcess.notice ? () => void ownedProcess.stop() : undefined}
        toolName={name}
        command={command}
        code={code}
        language={language}
        cwd={cwd}
        environment={localName ?? displayConnector}
        localServerId={localName ? connector : undefined}
        status={status}
        lifecycleState={processState}
        decision={decision}
        isError={isError}
        exitCode={exitCode}
        stdout={displayOutput}
        stderr={stderr}
        diff={diff}
        durationMs={durationMs}
        error={error}
        errorCode={errorCode}
        resultStatus={resultStatus}
        envelopeStatus={envelopeStatus}
        resultPath={typeof singleChange?.path === 'string' ? singleChange.path : typeof payload?.path === 'string' ? payload.path : undefined}
        structuredResult={structuredJson}
        edits={Array.isArray(payload?.changes) && payload.changes.length > 1 ? changedFiles(message) : undefined}
        diagnosticResult={diagnosticResult}
        arguments={request.arguments as Record<string, unknown> | undefined}
        artifactId={artifactId}
        originalBytes={originalBytes}
        authorization={authorization}
      />
      {imageArtifactIds(message).map(id => <ScreenshotPreview key={id} id={id} conversationId={message.conversationId} />)}
    </article>
  );
});

const MessageBody = memo(function MessageBody({ message, suppressReasoning = false, commentary = false, sourceLinks = '{}', onSendPrompt, onOpenCanvas, onOpenFile, workspacePath, knownFiles, onForkMessage, forkBusy = false, canAct = false, canFork = false }: {
  message: Message; suppressReasoning?: boolean; commentary?: boolean; sourceLinks?: string;
  onSendPrompt?: (text: string) => void; onOpenCanvas?: (code: string, language: string) => void;
  onOpenFile?: (path: string, line?: number) => void; workspacePath?: string; knownFiles?: ReadonlyMap<string, string>;
  onForkMessage?: (messageId: string) => void; forkBusy?: boolean; canAct?: boolean; canFork?: boolean;
}) {
  const { text: displayContent, attachments: attached } = useMemo(() => message.role === 'user'
    ? userMessageParts(message.content)
    : { text: message.content, attachments: [] }, [message.role, message.content]);
  const article = useRef<HTMLElement>(null);
  const { copied, copyError, copyText } = useCopyFeedback();
  const sidebar = useSidebarRouter();
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState(displayContent);

  const streaming = message.status === 'streaming';
  if (streaming && !displayContent.trim() && !message.presentation && !message.metrics && !attached.length && (suppressReasoning || !message.reasoning)) return null;

  const isUser = message.role === 'user';
  const attachedImages = isUser ? attached.filter(file => Boolean(file.imageUrl)) : [];
  const attachedFiles = isUser ? attached.filter(file => !file.imageUrl) : attached;
  const userEpochMs = isUser ? normalizeEpochMs(message.createdAt) : null;
  const userClockTime = userEpochMs !== null ? formatClockTime(userEpochMs) : '';

  const submitEdit = () => {
    const trimmed = editText.trim();
    if (!trimmed || !onSendPrompt) return;
    setEditing(false);
    if (attached.length > 0) {
      try {
        onSendPrompt(composeMessage(trimmed, attached.map((file, idx) => ({ id: `edit-${idx}`, name: file.name, size: (file.content ?? '').length, content: file.content ?? '', imageUrl: file.imageUrl }))));
        return;
      } catch { /* Fall back to plain edited text if attachments exceed limit. */ }
    }
    onSendPrompt(trimmed);
  };

  const editForm = (
    <form
      className="message-edit-form"
      onSubmit={event => {
        event.preventDefault();
        submitEdit();
      }}
    >
      <textarea
        autoFocus
        aria-label="Edit message"
        rows={3}
        value={editText}
        onChange={e => setEditText(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.preventDefault();
            setEditing(false);
          } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submitEdit();
          }
        }}
      />
      <div className="message-edit-actions">
        <button type="submit" className="primary" disabled={!editText.trim()}>Send edited</button>
        <button type="button" className="secondary" onClick={() => setEditing(false)}>Cancel</button>
      </div>
    </form>
  );

  const renderedContent = (
    <MessageRenderer
      message={{ ...message, content: displayContent }}
      assistant={message.role === 'assistant'}
      streaming={streaming}
      sourceLinks={sourceLinks}
      onSendPrompt={onSendPrompt}
      onOpenCanvas={onOpenCanvas}
      onOpenFile={onOpenFile}
      workspacePath={workspacePath}
      knownFiles={knownFiles}
    />
  );

  if (isUser) {
    const hasBubble = editing || Boolean(displayContent) || attachedFiles.length > 0;
    return (
      <article ref={article} data-message-id={message.id} className="message message-user" aria-label="user message">
        <span className="transcript-prompt" aria-hidden="true">&gt;</span>
        {attachedImages.length > 0 && (
          <div className="message-user-images" role="group" aria-label="Attached images">
            {attachedImages.map((file, index) => (
              <div key={index} className="message-user-image-item">
                <ImageLightbox src={file.imageUrl} alt={file.name} />
              </div>
            ))}
          </div>
        )}
        {hasBubble && (
          <div className={`message-user-bubble${editing ? ' message-user-bubble-editing' : ''}`}>
            {editing ? editForm : renderedContent}
            {attachedFiles.length > 0 && (
              <div className="message-attachment-list">
                {attachedFiles.map((file, index) => {
                  const isPdf = Boolean(file.mediaUrl?.startsWith('data:application/pdf') || isPdfPath(file.name));
                  const canOpenSidebar = Boolean(sidebar && (isPdf ? file.mediaUrl : file.content !== undefined));
                  if (canOpenSidebar) {
                    return (
                      <button
                        key={index}
                        type="button"
                        className="message-attachment-btn"
                        aria-label={`Open ${file.name} in right sidebar`}
                        title={`Open ${file.name} in right sidebar`}
                        onClick={() => {
                          if (isPdf && file.mediaUrl) {
                            sidebar!.openDocument({ kind: 'pdf', title: file.name, mediaUrl: file.mediaUrl, path: file.name });
                          } else {
                            sidebar!.openDocument({
                              kind: 'document',
                              title: file.name,
                              content: file.content ?? '',
                              path: file.name,
                              language: languageFromPath(file.name),
                            });
                          }
                        }}
                      >
                        <FileTypeIcon path={file.name} size={14} />
                        <span>{file.name}</span>
                      </button>
                    );
                  }
                  return (
                    <details key={index} className="message-attachment">
                      <summary><FileTypeIcon path={file.name} size={14} /> <span>{file.name}</span></summary>
                      {isPdf ? <p className="muted">PDF attachment</p> : <CodeBlock code={file.content ?? ''} language={languageFromPath(file.name)} defaultWrap lineNumbers ariaLabel={file.name} />}
                    </details>
                  );
                })}
              </div>
            )}
          </div>
        )}
        {(message.status === 'interrupted' || message.status === 'error') && (
          <p className={`message-state message-state-${message.status}`} role="status">{message.error || (message.status === 'interrupted' ? 'Response stopped before it finished.' : 'The response stopped because of an error.')}</p>
        )}
        {message.content && !commentary && message.status !== 'streaming' && !editing && (
          <div className="message-user-meta">
            {userClockTime && userEpochMs !== null && (
              <time className="message-user-time" dateTime={new Date(userEpochMs).toISOString()}>
                {userClockTime}
              </time>
            )}
            <button
              type="button"
              className="icon-button message-user-action copy-message"
              aria-label="Copy message"
              title={copied ? 'Copied' : 'Copy message'}
              onClick={() => void copyText('message', displayContent)}
            >
              <UserMessageCopyIcon copied={Boolean(copied)} size={14} />
            </button>
            {canAct && onSendPrompt && (
              <button
                type="button"
                className="icon-button message-user-action edit-message"
                aria-label="Edit and resend"
                title="Edit and resend"
                onClick={() => {
                  setEditText(displayContent);
                  setEditing(true);
                }}
              >
                <UserMessageEditIcon size={14} />
              </button>
            )}
          </div>
        )}
        {copyError && <small role="alert">Could not access the clipboard. Select the text to copy it.</small>}
      </article>
    );
  }

  return (
    <article ref={article} data-message-id={message.id} className={`message message-${message.role}${commentary ? ' message-commentary' : ''}`} aria-label={commentary ? 'Assistant update' : `${message.role} message`}>
      {message.role === 'assistant' && !commentary && <AnswerNavigation article={article} content={streaming ? '' : displayContent} />}
      {message.reasoning && !suppressReasoning && (
        <ReasoningDisclosure text={message.reasoning} active={streaming && !displayContent.trim()} />
      )}
      {editing ? editForm : renderedContent}
      {attached.length > 0 && <div className="markdown">{attached.map((file, index) => {
        if (file.imageUrl) {
          return <details key={index} className="message-attachment"><summary>{file.name}</summary><ImageLightbox src={file.imageUrl} alt={file.name} /></details>;
        }
        const isPdf = Boolean(file.mediaUrl?.startsWith('data:application/pdf') || isPdfPath(file.name));
        if (sidebar && (isPdf ? file.mediaUrl : file.content !== undefined)) {
          return (
            <button
              key={index}
              type="button"
              className="message-attachment-btn"
              aria-label={`Open ${file.name} in right sidebar`}
              title={`Open ${file.name} in right sidebar`}
              onClick={() => {
                if (isPdf && file.mediaUrl) {
                  sidebar.openDocument({ kind: 'pdf', title: file.name, mediaUrl: file.mediaUrl, path: file.name });
                } else {
                  sidebar.openDocument({
                    kind: 'document',
                    title: file.name,
                    content: file.content ?? '',
                    path: file.name,
                    language: languageFromPath(file.name),
                  });
                }
              }}
            >
              <FileTypeIcon path={file.name} size={14} />
              <span>{file.name}</span>
            </button>
          );
        }
        return <details key={index} className="message-attachment"><summary><FileTypeIcon path={file.name} size={14} /> <span>{file.name}</span></summary>{isPdf ? <p className="muted">PDF attachment</p> : <CodeBlock code={file.content ?? ''} language={languageFromPath(file.name)} defaultWrap lineNumbers ariaLabel={file.name} />}</details>;
      })}</div>}
      {message.metrics && <ResponseMetrics message={message} />}
      {(message.status === 'interrupted' || message.status === 'error') && (
        <p className={`message-state message-state-${message.status}`} role="status">{message.error || (message.status === 'interrupted' ? 'Response stopped before it finished.' : 'The response stopped because of an error.')}</p>
      )}
      {message.content && !commentary && message.status !== 'streaming' && !editing && (
        <div className="message-actions">
          <button
            type="button"
            className="icon-button message-action-icon copy-message"
            aria-label="Copy message"
            title={copied ? 'Copied' : 'Copy message'}
            onClick={() => void copyText('message', displayContent)}
          >
            <MessageCopyIcon copied={Boolean(copied)} />
          </button>
          {message.role === 'assistant' && onForkMessage && (
            <button
              type="button"
              className="icon-button message-action-icon fork-message"
              aria-label="Fork conversation from here"
              title="Fork conversation from here"
              disabled={!canFork || forkBusy}
              onClick={() => onForkMessage(message.id)}
            >
              <GitFork size={18} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {copyError && <small role="alert">Could not access the clipboard. Select the text to copy it.</small>}
    </article>
  );
});

const ConversationTurn = memo(function ConversationTurn({ messages, events, liveItems, liveTools, run, latest, generating, waiting, canAct, canFork, forkBusy, workspacePath, knownFiles, previousUserCreatedAt, onSendPrompt, onOpenCanvas, onOpenFile, onOpenReview, onForkMessage, onResume }: {
  liveItems?: TurnItem[]; liveTools?: Message[];
  messages: Message[]; events: SessionEvent[]; run?: RunRecord | null; latest: boolean; generating: boolean; waiting: boolean; canAct: boolean; canFork: boolean; forkBusy: boolean;
  workspacePath?: string; knownFiles?: ReadonlyMap<string, string>; previousUserCreatedAt?: number;
  onSendPrompt: (text: string) => void; onOpenCanvas: (code: string, language: string) => void;
  onOpenFile?: (path: string, line?: number) => void; onOpenReview?: () => void; onForkMessage?: (messageId: string) => void;
  onResume?: (taskId?: string) => void;
}) {
  const evidence = useAnswerEvidence(messages, events);
  const sourceLinks = useMemo(() => answerSourceLinks(evidence.sources), [evidence.sources]);
  const research = useMemo(() => {
    const claims: HostClaim[] = events.filter(event => event.eventType === 'verification').flatMap(event => {
      const claims = (event.payload as { claims?: unknown[] })?.claims;
      return Array.isArray(claims) ? claims.slice(0, 100).flatMap(raw => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
        const claim = raw as { claim?: unknown; status?: unknown; sources?: unknown };
        return typeof claim.claim === 'string' && typeof claim.status === 'string' ? [{ claim: claim.claim.slice(0, 4000), verdict: claim.status,
          citations: Array.isArray(claim.sources) ? claim.sources.filter((id): id is string => typeof id === 'string').flatMap(reference => evidence.sources.find(source => source.url === reference)?.ids ?? [reference]).slice(0, 32) : [] }] : [];
      }) : [];
    });
    return { sources: evidence.sources, claims };
  }, [events, evidence.sources]);
  const user = messages.find(message => message.role === 'user');
  const turnItems = useMemo(() => liveItems ?? reduceTurnItems(events), [liveItems, events]);
  const turnTools = useMemo(() => liveTools ?? activityTools(events, messages, turnItems, generating), [liveTools, events, messages, turnItems, generating]);
  const workMeta = useMemo(() => computeWorkMeta(turnTools.length, events, run), [turnTools.length, events, run]);
  const renderMessage = useCallback((message: Message, variant?: 'commentary') => (
    <MessageBody
      message={message}
      suppressReasoning
      commentary={variant === 'commentary'}
      sourceLinks={sourceLinks}
      onSendPrompt={onSendPrompt}
      onOpenCanvas={onOpenCanvas}
      onOpenFile={onOpenFile}
      workspacePath={workspacePath}
      knownFiles={knownFiles}
      onForkMessage={variant === 'commentary' ? undefined : onForkMessage}
      forkBusy={forkBusy}
      canAct={canAct}
      canFork={canFork}
    />
  ), [sourceLinks, onSendPrompt, onOpenCanvas, onOpenFile, workspacePath, knownFiles, onForkMessage, forkBusy, canAct, canFork]);
  const renderTool = useCallback((message: Message) => <ToolMessage message={message} />, []);
  const userEpochMs = user ? normalizeEpochMs(user.createdAt) : null;
  const showTurnTimestamp = user ? shouldShowTurnTimestamp(user.createdAt, previousUserCreatedAt) : false;
  return <div className="conversation-turn" data-latest={latest}>
    {showTurnTimestamp && user && userEpochMs !== null && (
      <div className="turn-timestamp">
        <time dateTime={new Date(userEpochMs).toISOString()}>{formatTurnTimestamp(userEpochMs)}</time>
      </div>
    )}
    {user && <MessageBody message={user} onSendPrompt={onSendPrompt} onOpenFile={onOpenFile} workspacePath={workspacePath} knownFiles={knownFiles} canAct={canAct} />}
    <ResearchContext.Provider value={research}>
      <WorkSummary
        turnTools={turnTools}
        messages={messages}
        events={events}
        run={run}
        onResume={onResume}
        onOpenFile={onOpenFile}
        onOpenReview={onOpenReview}
        undoRoot={latest && canFork && nativeAvailable ? workspacePath : undefined}
        showActivity={!generating}
        hideWorkLine
      >
        {fileDetails => <ActivityTimeline
          turnItems={turnItems}
          turnTools={turnTools}
          fileDetails={fileDetails}
          completed={run?.status === 'completed' || workMeta.outcome?.status === 'complete'}
          events={events}
          messages={messages}
          generating={generating}
          waiting={waiting}
          renderMessage={renderMessage}
          renderTool={renderTool}
          workLabel={workMeta.toggleLabel}
          collapseWork
        />}
      </WorkSummary>
    </ResearchContext.Provider>
    <AnswerSources messages={messages} events={events} evidence={evidence} />
    {run && ['failed', 'outcome_unknown', 'paused', 'cancelled'].includes(run.status) && <p role="status" className="run-outcome">Run {run.status.replace(/_/g, ' ')}. Review the activity above before retrying.</p>}
  </div>;
});

export function Chat({
  attachmentDrafts: controlledAttachments,
  onAttachmentDraftsChange,
  externalDragActive = false,
  composerPermissions,
  reasoningMode,
  conversationKey = 'new',
  draftOwner = conversationKey,
  draftProjectId,
  contextUsage,
  modelLabel = 'Local model',
  modelIdentity = modelLabel,
  selectionIssue = false,
  messages,
  generating,
  ready,
  loading,
  disabled = false,
  preset = 'standard',
  connectorIds = EMPTY_SOURCES,
  connectorTools = EMPTY_TOOLS,
  onSend,
  onCancel,
  pendingTurn,
  recoveryBusy = false,
  onRecoverPending,
  onDiscardPending,
  onResume,
  onContinueFailed,
  paused = false,
  onConfigure,
  planMode = false,
  onTogglePlanMode,
  onConfigureLocalModel,
  draft: controlledDraft,
  onDraftChange,
  onRestoreDraft,
  liveActivity,
  providers,
  onSelectModel,
  chatError,
  chatNotice,
  onDismissError,
  projects,
  activeProjectId,
  projectName,
  projectPath,
  externalHarnesses,
  externalHarnessConfig,
  activeHarness = 'lmcode',
  activeHarnessModel,
  activeHarnessEffort,
  preferredModel,
  onSelectHarnessSelection,
  onSetDefaultProvider,
  onToggleFavoriteModel,
  onRefreshHarnesses,
  refreshingHarnesses = false,
  onConfigureHarnesses,
  modelSelection,
  onConfigureApi,
  onSelectProject,
  onChooseProject,
  voiceState,
  voiceActive = false,
  voicePanel,
  onLiveVoice,
  onToggleVoice,
  onSideQuestion,
  onOpenFile,
  onOpenReview,
  onForkMessage,
  forkBusy = false,
}: Props) {
  const presentation = usePresentationMode(conversationKey);
  const sidebar = useSidebarRouter();
  const sidebarRef = useRef(sidebar);
  sidebarRef.current = sidebar;
  const { events: sessionActivity, hasEarlier, loadingEarlier, historyError, loadEarlier } = useSessionActivity(conversationKey, generating);
  const knownFilesRef = useRef<Map<string, string>>(new Map());
  const knownFiles = useMemo(() => {
    const next = collectKnownFiles(messages, sessionActivity, projectPath);
    if (sameFileMap(knownFilesRef.current, next)) return knownFilesRef.current;
    knownFilesRef.current = next;
    return next;
  }, [messages, sessionActivity, projectPath]);
  const planFallback = todosFromPlanEvents(sessionActivity);
  const todos = useConversationTodos(conversationKey, generating, planFallback);
  const [localAttachments, setLocalAttachments] = useState<Record<string, Attachment[]>>({});
  const [latestRun, setLatestRun] = useState<RunRecord | null>(null);
  useEffect(() => {
    setLatestRun(null);
    if (generating || conversationKey === 'new' || !api.getConversationRun) return;
    let disposed = false;
    api.getConversationRun(conversationKey).then(run => { if (!disposed) setLatestRun(run); }).catch(() => { /* Older backends may not have run records. */ });
    return () => { disposed = true; };
  }, [conversationKey, generating, messages.length]);
  const attachmentDrafts = controlledAttachments ?? localAttachments;
  const setAttachmentDrafts = onAttachmentDraftsChange ?? setLocalAttachments;
  const latestDraftOwner = useRef(draftOwner);
  latestDraftOwner.current = draftOwner;
  const attachments = attachmentDrafts[draftOwner] ?? EMPTY_ATTACHMENTS;
  const [previewImage, setPreviewImage] = useState<{ attachmentId?: string; src: string; alt: string } | null>(null);
  const activePreviewAttachment = previewImage?.attachmentId
    ? attachments.find(item => item.id === previewImage.attachmentId)
    : undefined;
  const attachEditedImage = useCallback((item: EditedImageAttachInput) => {
    const owner = latestDraftOwner.current;
    const existing = attachmentDrafts[owner] ?? EMPTY_ATTACHMENTS;
    if (existing.length >= 8) {
      setAttachmentError('Attach up to 8 files per message.');
      return false;
    }
    const created: Attachment = {
      id: crypto.randomUUID(),
      name: item.name,
      size: item.size,
      content: '',
      imageUrl: item.imageUrl,
      imageEdit: {
        originalImageUrl: item.baseImageUrl,
        originalSize: item.baseSize || item.size,
        savedState: item.editState,
        savedHistory: [{ imageUrl: item.baseImageUrl, size: item.baseSize || item.size }],
      },
    };
    setAttachmentError('');
    setAttachmentDrafts(current => ({
      ...current,
      [owner]: [...(current[owner] ?? EMPTY_ATTACHMENTS), created],
    }));
    return true;
  }, [attachmentDrafts, setAttachmentDrafts]);
  const [quoteDrafts, setQuoteDrafts] = useState<Record<string, QuotedSelection[]>>({});
  const quotes = quoteDrafts[draftOwner] ?? EMPTY_QUOTES;
  const addQuote = useCallback((text: string) => {
    const owner = latestDraftOwner.current;
    setQuoteDrafts(current => {
      const existing = current[owner] ?? EMPTY_QUOTES;
      const next = appendQuote(existing, text);
      if (next === existing) return current;
      return { ...current, [owner]: next };
    });
    input.current?.focus();
  }, []);
  const removeQuote = useCallback((id: string) => {
    const owner = latestDraftOwner.current;
    setQuoteDrafts(current => {
      const existing = current[owner] ?? EMPTY_QUOTES;
      const next = existing.filter(item => item.id !== id);
      if (next.length === existing.length) return current;
      if (next.length === 0) {
        const rest = { ...current };
        delete rest[owner];
        return rest;
      }
      return { ...current, [owner]: next };
    });
  }, []);
  const [attachmentError, setAttachmentError] = useState('');
  useEffect(() => {
    setAttachmentError('');
    setDragging(false);
  }, [conversationKey]);
  const [readingFiles, setReadingFiles] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [pickerAccount, setPickerAccount] = useState<string>();
  function openPicker(account?: string) {
    setPickerAccount(account);
    setShowModelPicker(true);
  }
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const modelPopover = useRef<HTMLDivElement>(null);
  const modelPopoverStyle = usePopoverFit({
    open: showModelPicker,
    triggerRef: modelTrigger,
    popoverRef: modelPopover,
    boundsSelector: '.workspace',
    preferredHeight: 392,
    minHeight: 240,
    edgePadding: 12,
    triggerGap: 8,
  });
  function closeModelPicker() { setShowModelPicker(false); modelTrigger.current?.focus(); }
  useEffect(() => {
    if (!showModelPicker) return;
    modelPopover.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus();
    function dismiss(event: PointerEvent) {
      if (!modelPopover.current?.contains(event.target as Node) && !modelTrigger.current?.contains(event.target as Node)) setShowModelPicker(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeModelPicker(); }
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [showModelPicker]);
  const downloadedModels: InstalledModel[] = [];
  const libraryError = '';
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const isHome = !loading && !messages.length && !generating && !pendingTurn;
  const showComposerMeta = isHome && conversationKey === 'new';
  const [gitBranch, setGitBranch] = useState<string | null>(null);
  useEffect(() => {
    if (!showComposerMeta || !nativeAvailable || !projectPath || typeof api.workspaceGit !== 'function') {
      setGitBranch(null);
      return;
    }
    let disposed = false;
    const refreshBranch = () => {
      void api
        .workspaceGit(undefined, projectPath)
        .then(info => {
          if (!disposed) setGitBranch(info?.branch?.trim() || null);
        })
        .catch(() => {
          if (!disposed) setGitBranch(null);
        });
    };
    refreshBranch();
    window.addEventListener('focus', refreshBranch);
    window.addEventListener(GIT_BRANCH_CHANGED_EVENT, refreshBranch);
    return () => {
      disposed = true;
      window.removeEventListener('focus', refreshBranch);
      window.removeEventListener(GIT_BRANCH_CHANGED_EVENT, refreshBranch);
    };
  }, [showComposerMeta, projectPath]);
  const fileInput = useRef<HTMLInputElement>(null);
  const reading = useRef(false);
  const dragDepth = useRef(0);
  const pasteHandled = useRef(false);
  const pasteFallbackTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (pasteFallbackTimer.current !== null) {
      window.clearTimeout(pasteFallbackTimer.current);
      pasteFallbackTimer.current = null;
    }
  }, [draftOwner]);

  async function attach(files: File[]) {
    if (reading.current || generating || loading || disabled || submitting.current.has(draftOwner)) return;
    if (attachments.length + files.length > 8) {
      setAttachmentError('Attach up to 8 files per message.');
      return;
    }
    reading.current = true;
    setReadingFiles(true);
    setAttachmentError('');
    try {
      const added = await Promise.all(files.map(readAttachment));
      composeMessage(draft, [...attachments, ...added]);
      setAttachmentDrafts(current => ({ ...current, [draftOwner]: [...attachments, ...added] }));
    } catch (error) {
      if (latestDraftOwner.current === draftOwner) {
        setAttachmentError(error instanceof Error ? error.message : 'Could not attach these files.');
      }
    } finally {
      reading.current = false;
      setReadingFiles(false);
    }
  }

  async function attachFromNativeClipboard() {
    if (!nativeAvailable || reading.current || generating || loading || disabled || submitting.current.has(draftOwner)) return;
    try {
      const image = await api.readClipboardImage();
      if (!image || latestDraftOwner.current !== draftOwner) return;
      await attach([clipboardImageToFile(image)]);
    } catch (error) {
      if (latestDraftOwner.current === draftOwner) {
        setAttachmentError(errorMessage(error));
      }
    }
  }

  function isOtherEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target === input.current) return false;
    return Boolean(target.closest('input, textarea, [contenteditable="true"], [contenteditable=""]'));
  }

  function handlePaste(event: React.ClipboardEvent) {
    if (isOtherEditableTarget(event.target)) return;
    pasteHandled.current = true;
    if (pasteFallbackTimer.current !== null) {
      window.clearTimeout(pasteFallbackTimer.current);
      pasteFallbackTimer.current = null;
    }
    const files = extractClipboardFiles(event.clipboardData);
    if (files.length) {
      event.preventDefault();
      void attach(files);
      return;
    }
    const plainText = typeof event.clipboardData?.getData === 'function' ? event.clipboardData.getData('text/plain') : '';
    const uriListHasImage = hasClipboardImageUri(event.clipboardData);
    if (nativeAvailable && (!plainText.trim() || uriListHasImage)) {
      if (uriListHasImage) event.preventDefault();
      void attachFromNativeClipboard();
    }
  }

  function handlePasteShortcut(event: React.KeyboardEvent) {
    if (!nativeAvailable || event.defaultPrevented || event.nativeEvent.isComposing || isOtherEditableTarget(event.target)) return;
    const key = event.key.toLowerCase();
    const isPaste =
      ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'v') ||
      (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'Insert');
    if (!isPaste) return;
    pasteHandled.current = false;
    if (pasteFallbackTimer.current !== null) window.clearTimeout(pasteFallbackTimer.current);
    pasteFallbackTimer.current = window.setTimeout(() => {
      pasteFallbackTimer.current = null;
      if (!pasteHandled.current) {
        pasteHandled.current = true;
        void attachFromNativeClipboard();
      }
    }, 50);
  }

  const [localDraft, setLocalDraft] = useState('');
  const draft = controlledDraft ?? localDraft;
  const setDraft = onDraftChange ?? setLocalDraft;
  const history = useDraftHistory(draftOwner, draft, setDraft);
  const [queuedDrafts, setQueuedDrafts] = useState<string[]>([]);
  const prevGenerating = useRef(generating);
  useEffect(() => {
    setQueuedDrafts([]);
  }, [conversationKey]);
  const chatSettings = useChatSettings();
  const [sketchOpen, setSketchOpen] = useState(false);
  const [sketchError, setSketchError] = useState('');
  const [sketchDrafts, setSketchDrafts] = useState<Record<string, SketchElement[]>>({});
  const handleSketchDraftChange = useCallback((elements: SketchElement[]) => {
    const owner = latestDraftOwner.current;
    setSketchDrafts(current => {
      if (elements.length === 0 && !(current[owner]?.length)) return current;
      return { ...current, [owner]: elements };
    });
  }, []);
  const closeSketchPad = useCallback(() => {
    setSketchOpen(false);
    setSketchError('');
    input.current?.focus();
  }, []);
  const attachSketchResult = useCallback((result: SketchRenderResult) => {
    const owner = latestDraftOwner.current;
    const existing = attachmentDrafts[owner] ?? EMPTY_ATTACHMENTS;
    if (existing.length >= 8) {
      setSketchError('Attach up to 8 files per message.');
      return false;
    }
    const created: Attachment = {
      id: crypto.randomUUID(),
      name: nextSketchFilename(existing.map(item => item.name)),
      size: result.size,
      content: '',
      imageUrl: result.dataUrl,
    };
    const cleanedDraft = stripLeadingSketchCommand(draft);
    try {
      composeMessage(prependQuotesToDraft(cleanedDraft, quotes), [...existing, created]);
    } catch (error) {
      setSketchError(error instanceof Error ? error.message : 'Could not attach this sketch.');
      return false;
    }
    setSketchError('');
    setAttachmentError('');
    setAttachmentDrafts(current => ({
      ...current,
      [owner]: [...(current[owner] ?? EMPTY_ATTACHMENTS), created],
    }));
    setSketchDrafts(current => {
      if (!current[owner]) return current;
      const next = { ...current };
      delete next[owner];
      return next;
    });
    if (cleanedDraft !== draft) {
      setDraft(cleanedDraft);
    }
    setSketchOpen(false);
    input.current?.focus();
    return true;
  }, [attachmentDrafts, draft, quotes, setAttachmentDrafts, setDraft]);
  useEffect(() => {
    setSketchOpen(false);
    setSketchError('');
  }, [conversationKey]);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
  const slashMatches = useMemo(() => matchSlashCommands(draft), [draft]);
  const slashSkillQuery = useMemo(() => {
    const trimmed = draft.trimStart();
    if (!chatSettings.showSkillsInSlashMenu || !trimmed.startsWith('/') || /\s/.test(trimmed)) return null;
    return trimmed.slice(1).toLowerCase();
  }, [chatSettings.showSkillsInSlashMenu, draft]);

  // @ file mention and $ skill mention autocomplete (cursor-aware)
  const [caret, setCaret] = useState<number>(draft.length);
  const pendingCaretRef = useRef<number | null>(null);
  const effectiveCaret = Math.min(draft.length, Math.max(0, caret));
  const mentionMatch = useMemo(
    () => findActiveMention(draft, effectiveCaret),
    [draft, effectiveCaret],
  );
  const mentionedFiles = useMemo(
    () => extractFileMentions(draft, knownFiles, 8),
    [draft, knownFiles],
  );
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissedFor, setMentionDismissedFor] = useState<string | null>(null);
  const [rawFilePaths, setRawFilePaths] = useState<string[]>([]);
  const [skillCatalog, setSkillCatalog] = useState<SkillView[] | null>(null);

  useEffect(() => {
    const pos = pendingCaretRef.current;
    if (pos === null || !input.current) return;
    pendingCaretRef.current = null;
    input.current.focus();
    try {
      input.current.setSelectionRange(pos, pos);
    } catch { /* Ignore in non-supporting environments. */ }
    setCaret(pos);
  }, [draft]);

  useEffect(() => {
    if (!mentionMatch || mentionMatch.trigger !== '@' || !nativeAvailable || !projectPath || typeof api.workspaceSearch !== 'function') {
      setRawFilePaths([]);
      return;
    }
    const query = normalizeMentionPath(mentionMatch.query);
    let cancelled = false;
    const timer = setTimeout(() => {
      void api.workspaceSearch(query || '.', projectPath).then(res => {
        if (cancelled) return;
        const files = (res?.results ?? [])
          .filter(item => item.kind !== 'directory')
          .map(item => item.path);
        setRawFilePaths(files);
      }).catch(() => { if (!cancelled) setRawFilePaths([]); });
    }, 100);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [mentionMatch?.trigger, mentionMatch?.query, projectPath]);

  useEffect(() => {
    const wantsSkills = (mentionMatch?.trigger === '$' || slashSkillQuery !== null) && skillCatalog === null;
    if (!wantsSkills || !nativeAvailable || typeof api.listSkills !== 'function') return;
    let cancelled = false;
    void api.listSkills().then(list => {
      if (!cancelled) setSkillCatalog(Array.isArray(list) ? list : []);
    }).catch(() => { if (!cancelled) setSkillCatalog([]); });
    return () => { cancelled = true; };
  }, [mentionMatch?.trigger, slashSkillQuery, skillCatalog]);

  const slashItems = useMemo(() => {
    const commands = slashMatches.map(command => ({
      kind: 'command' as const,
      key: command.command,
      command,
      label: command.command,
      tag: command.category === 'workflow' || command.category === 'design' || command.action === 'sketch'
        ? command.label
        : undefined,
      description: command.description,
    }));
    if (slashSkillQuery === null) return commands;
    const skills = (skillCatalog ?? [])
      .filter(s => `${s.id} ${s.description}`.toLowerCase().includes(slashSkillQuery))
      .slice(0, 6)
      .map(skill => ({
        kind: 'skill' as const,
        key: `skill:${skill.id}`,
        skillId: skill.id,
        label: `/${skill.id}`,
        tag: 'Skill',
        description: skill.description,
      }));
    return [...commands, ...skills];
  }, [slashMatches, slashSkillQuery, skillCatalog]);
  const showSlashPopover = !generating && !loading && slashItems.length > 0 && slashDismissedFor !== draft;
  const activeSlashIndex = slashItems.length ? Math.min(slashIndex, slashItems.length - 1) : 0;

  const mentionSuggestions = useMemo<{ label: string; detail?: string; inChat?: boolean }[]>(() => {
    if (!mentionMatch) return [];
    if (mentionMatch.trigger === '@') {
      if (!projectPath) return [];
      return rankWorkspaceSuggestions(rawFilePaths, mentionMatch.query, knownFiles, 8).map(item => {
        const { dir } = formatMentionPath(item.path);
        return { label: item.path, detail: dir, inChat: item.inChat };
      });
    }
    const q = mentionMatch.query.toLowerCase();
    return (skillCatalog ?? [])
      .filter(s => `${s.id} ${s.description}`.toLowerCase().includes(q))
      .slice(0, 8)
      .map(s => ({ label: s.id, detail: s.description }));
  }, [mentionMatch, projectPath, rawFilePaths, knownFiles, skillCatalog]);

  const showNoProjectMentionHint = !showSlashPopover && !loading && mentionMatch?.trigger === '@' && !projectPath && mentionDismissedFor !== draft;
  const showMentionPopover = !showSlashPopover && !loading && Boolean(mentionMatch) && mentionSuggestions.length > 0 && mentionDismissedFor !== draft;
  const activeMentionIndex = mentionSuggestions.length ? Math.min(mentionIndex, mentionSuggestions.length - 1) : 0;

  function openSketchPadFromDraft() {
    setSketchError('');
    setAttachmentError('');
    const cleaned = stripLeadingSketchCommand(draft);
    if (cleaned !== draft) setDraft(cleaned);
    setSketchOpen(true);
  }

  function applySlashItem(item: (typeof slashItems)[number]) {
    if (item.kind === 'skill') {
      setDraft(`$${item.skillId} `);
      input.current?.focus();
      return;
    }
    const cmd: KnowledgeSlashCommand = item.command;
    if (cmd.action === 'sketch') {
      openSketchPadFromDraft();
      return;
    }
    if (cmd.action === 'plan') {
      onTogglePlanMode?.(!planMode);
      setDraft('');
      input.current?.focus();
      return;
    }
    if (cmd.action === 'compact') {
      setDraft('');
      void handleCompact();
      input.current?.focus();
      return;
    }
    setDraft(`${cmd.command} `);
    input.current?.focus();
  }

  function insertShortcut(key: '@' | '$' | '/') {
    const el = input.current;
    const pos = el?.selectionStart ?? draft.length;
    const before = draft.slice(0, pos);
    const after = draft.slice(el?.selectionEnd ?? pos);
    const leadSpace = before && !/\s$/.test(before) ? ' ' : '';
    const next = `${before}${leadSpace}${key}${after}`;
    pendingCaretRef.current = before.length + leadSpace.length + key.length;
    setDraft(next);
    el?.focus();
  }

  function applyMention(item: { label: string }) {
    if (!mentionMatch) return;
    const before = draft.slice(0, mentionMatch.start);
    const after = draft.slice(mentionMatch.end);
    const inserted = `${mentionMatch.trigger}${item.label}`;
    const trailing = after && /^\s/.test(after) ? '' : ' ';
    const next = `${before}${inserted}${trailing}${after}`;
    pendingCaretRef.current = before.length + inserted.length + trailing.length;
    setDraft(next);
    input.current?.focus();
  }

  useEffect(() => {
    setSlashIndex(0);
    setMentionIndex(0);
    if (slashDismissedFor && slashDismissedFor !== draft) {
      setSlashDismissedFor(null);
    }
    if (mentionDismissedFor && mentionDismissedFor !== draft) {
      setMentionDismissedFor(null);
    }
  }, [draft, slashDismissedFor, mentionDismissedFor]);
  const [preflightIssue, setPreflightIssue] = useState('');
  const [contextPreview, setContextPreview] = useState<{ owner: string; breakdown: PreflightBreakdown } | null>(null);
  const preflight = contextPreview?.owner === draftOwner ? contextPreview.breakdown : undefined;
  const [compacting, setCompacting] = useState(false);
  const [compactionNotice, setCompactionNotice] = useState<string | null>(null);
  const [preflightRevision, setPreflightRevision] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const browsingTurns = useRef(false);
  const navigateTurn = useCallback((target: HTMLElement) => {
    const viewport = scroll.current;
    if (!viewport) return;
    const top = Math.max(0, viewport.scrollTop + target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 20);
    // A short thread may already be at the destination and emit no scroll event.
    browsingTurns.current = top < viewport.scrollHeight - viewport.clientHeight - 1;
    follow.current = !browsingTurns.current;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    viewport.scrollTo({ top, behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
  }, []);
  const input = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(new Set<string>());

  async function handleCompact() {
    if (conversationKey === 'new' || compacting || loading || generating) return;
    setCompacting(true);
    setCompactionNotice(null);
    try {
      const outcome = await api.compactConversation(conversationKey);
      setCompactionNotice(outcome.note);
      setPreflightRevision(value => value + 1);
    } catch (e) {
      setCompactionNotice(errorMessage(e));
    } finally {
      setCompacting(false);
    }
  }

  const lastPrompt = [...messages].reverse().find(message => message.role === 'user');
  const lastResponse = [...messages].reverse().find(message => message.role === 'assistant');
  const lastTool = [...messages].reverse().find(message => message.role === 'tool');
  const canRetry = lastPrompt && lastResponse && (
    ['error', 'interrupted'].includes(lastResponse.status) ||
    (lastTool && ['error', 'streaming'].includes(lastTool.status))
  );
  const previousTurns = useRef<Message[][]>([]);
  const previousActivity = useRef<SessionEvent[][]>([]);
  const turns = useMemo(() => {
    const grouped: Message[][] = [];
    for (const message of messages) {
      if (message.role === 'user' || !grouped.length) grouped.push([]);
      grouped[grouped.length - 1].push(message);
    }
    const previous = new Map(previousTurns.current.map(turn => [turn[0]?.id, turn]));
    const stable = grouped.map(turn => { const old = previous.get(turn[0]?.id); return old && old.length === turn.length && old.every((message, i) => message === turn[i]) ? old : turn; });
    previousTurns.current = stable;
    return stable;
  }, [messages]);
  const turnActivity = useMemo(() => {
    const next = partitionActivity(turns, sessionActivity).map((events, index) => {
      const old = previousActivity.current[index];
      return old && old.length === events.length && old.every((event, i) => event === events[i]) ? old : events;
    });
    previousActivity.current = next;
    return next;
  }, [turns, sessionActivity]);
  const resumableRuns = useMemo(() => {
    const lastSegments = new Map<string, SessionEvent>();
    for (const event of sessionActivity) {
      if (event.eventType !== 'turn_end') continue;
      const outcome = event.payload as TaskOutcome | null;
      const id = outcome?.taskId ?? outcome?.resumeTaskId;
      if (id) lastSegments.set(id, event);
    }
    return new Set([...lastSegments.values()].filter(event => (event.payload as TaskOutcome).resumeTaskId).map(event => event.runId));
  }, [sessionActivity]);
  const recoverable = lastResponse?.status === 'error' && sessionActivity.some(event => {
    if (event.eventType !== 'turn_end') return false;
    const payload = event.payload as { messageId?: string; recoveryAvailable?: boolean };
    return payload.messageId === lastResponse.id && payload.recoveryAvailable === true;
  });



  // Buttons rendered by generated UI submit a follow-up like a typed message.
  const sendFromUi = useCallback((text: string) => {
    if (!text.trim() || !ready || generating || loading || disabled || submitting.current.has(draftOwner)) return;
    void onSend(text);
  }, [ready, generating, loading, disabled, onSend, draftOwner]);

  // Canvas: extract fenced artifacts lazily on demand (or while the fallback
  // CanvasPanel is open) instead of rescanning and JSON-parsing the full
  // conversation on every streamed token.
  const canvasMessagesRef = useRef(messages);
  canvasMessagesRef.current = messages;
  const [canvasSel, setCanvasSel] = useState<{ group: string; version: number } | null>(null);
  const canvasArtifacts = useMemo(() => (canvasSel ? extractArtifacts(messages) : []), [canvasSel, messages]);
  const canvasVersions = canvasSel ? artifactVersions(canvasArtifacts, canvasSel.group) : [];
  const canvasArtifact = canvasSel && canvasVersions.length
    ? canvasVersions[Math.min(canvasSel.version, canvasVersions.length) - 1]
    : null;
  // Switching conversations closes the canvas — its artifacts belong to this thread.
  useEffect(() => { setCanvasSel(null); }, [conversationKey]);
  // Stable identity so memoized message bodies are not re-parsed per turn.
  const openCanvas = useCallback((code: string, language: string) => {
    const allArtifacts = extractArtifacts(canvasMessagesRef.current);
    const artifact = findArtifact(allArtifacts, code, language);
    if (!artifact) return;
    if (sidebarRef.current) {
      const versions = artifactVersions(allArtifacts, artifact.groupKey);
      sidebarRef.current.openDocument({
        kind: 'document',
        title: artifact.title,
        content: artifact.code,
        language: artifact.language || null,
        canvas: {
          artifactId: artifact.id,
          groupKey: artifact.groupKey,
          canvasKind: artifact.kind,
          version: artifact.version,
          versionCount: versions.length,
          conversationId: conversationKey === 'new' ? undefined : conversationKey,
          messageId: artifact.messageId,
          versions: versions.map(item => ({
            id: item.id,
            title: item.title,
            kind: item.kind,
            language: item.language,
            code: item.code,
            version: item.version,
            messageId: item.messageId,
          })),
        },
      });
      return;
    }
    setCanvasSel({ group: artifact.groupKey, version: artifact.version });
  }, [conversationKey]);
  const transcriptActions = useRef({ sendFromUi });
  transcriptActions.current = { sendFromUi };
  const sendTranscriptPrompt = useCallback((text: string) => transcriptActions.current.sendFromUi(text), []);

  async function retry() {
    if (!lastPrompt || !ready || generating || loading || disabled || submitting.current.has(draftOwner)) return;
    submitting.current.add(draftOwner);
    try {
      await onSend(lastPrompt.content);
    } catch {
      /* App retains and displays the send error. */
    } finally {
      submitting.current.delete(draftOwner);
    }
  }

  const handleTranscriptScroll = useCallback(() => {
    const element = scroll.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    if (distance <= 1) browsingTurns.current = false;
    const isNearBottom = distance <= 1 || (!browsingTurns.current && distance < 120);
    follow.current = isNearBottom;
    setShowJumpToLatest(prev => (prev === !isNearBottom ? prev : !isNearBottom));
  }, []);

  useLayoutEffect(() => {
    follow.current = true;
    browsingTurns.current = false;
    setShowJumpToLatest(false);
  }, [conversationKey]);

  // One writer, before paint. Token changes that don't resize the transcript
  // should never force a synchronous layout or interrupt a user's scroll.
  useLayoutEffect(() => {
    const viewport = scroll.current;
    const content = messagesRef.current;
    if (!viewport || !content) return;
    const align = () => {
      if (!follow.current || browsingTurns.current) return;
      const bottom = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      if (Math.abs(viewport.scrollTop - bottom) > 1) viewport.scrollTop = bottom;
    };
    align();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(align);
    observer.observe(content);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [conversationKey, loading, Boolean(messages.length || generating || pendingTurn)]);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    // Empty draft resets to CSS min-height without forcing a scrollHeight read.
    if (!draft) {
      el.style.height = '';
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draft, conversationKey]);

  useEffect(() => {
    let disposed = false;
    setContextPreview(null); setPreflightIssue('');
    if (activeHarness !== 'lmcode') return;
    const draftWithQuotes = prependQuotesToDraft(draft, quotes);
    if ((!draftWithQuotes.trim() && !attachments.length) || !ready || loading || generating) return;
    const timer = setTimeout(() => {
      let payload: string;
      try { payload = composeMessage(draftWithQuotes, attachments); } catch { return; }
      void api.contextPreflight(conversationKey === 'new' ? null : conversationKey, payload, preset, connectorIds, connectorTools, planMode, reasoningMode, presentation.effectiveMode, draftProjectId).then(result => {
        if (disposed) return;
        if (result.available && result.breakdown) setContextPreview({ owner: draftOwner, breakdown: result.breakdown });
        setPreflightIssue(!result.available && result.reason?.includes('at most 64 tools') ? result.reason : '');
      }).catch(() => { if (!disposed) setContextPreview(null); });
    }, 400);
    return () => { disposed = true; clearTimeout(timer); };
  }, [activeHarness, draft, quotes, attachments, ready, loading, generating, conversationKey, draftOwner, draftProjectId, connectorIds, connectorTools, preset, planMode, reasoningMode, modelIdentity, preflightRevision, presentation.effectiveMode]);

  // Auto-send queued follow-ups in FIFO order once generation finishes cleanly
  useEffect(() => {
    const wasGenerating = prevGenerating.current;
    prevGenerating.current = generating;
    if (wasGenerating && !generating && queuedDrafts.length > 0 && ready && !loading && !disabled && !chatError) {
      const [next, ...rest] = queuedDrafts;
      setQueuedDrafts(rest);
      void onSend(next);
    }
  }, [generating, queuedDrafts, ready, loading, disabled, chatError, onSend]);

  async function submit() {
    const parsedSlash = parseLeadingSlashCommand(draft);
    if (parsedSlash?.command.action === 'sketch') {
      openSketchPadFromDraft();
      return;
    }
    if (!generating && parsedSlash?.command.action === 'compact') {
      setDraft('');
      void handleCompact();
      return;
    }
    let effectiveDraft = draft;
    let planModeOverride: boolean | undefined;
    if (!generating && parsedSlash?.command.action === 'plan') {
      if (!parsedSlash.rest) {
        onTogglePlanMode?.(!planMode);
        setDraft('');
        input.current?.focus();
        return;
      }
      onTogglePlanMode?.(true);
      planModeOverride = true;
      effectiveDraft = parsedSlash.rest;
    }
    const draftWithQuotes = prependQuotesToDraft(effectiveDraft, quotes);
    if (generating) {
      if (attachments.length > 0) {
        setAttachmentError('Wait for the current response to finish before sending attachments.');
        return;
      }
      if (draftWithQuotes.trim()) {
        setQueuedDrafts(current => [...current, draftWithQuotes.trim()]);
        setDraft('');
        if (quotes.length > 0) {
          setQuoteDrafts(current => {
            const next = { ...current };
            delete next[draftOwner];
            return next;
          });
        }
      }
      return;
    }
    if ((!draftWithQuotes.trim() && !attachments.length) || !ready || loading || disabled || preflightIssue || reading.current || submitting.current.has(draftOwner)) return;
    let content: string;
    try {
      content = composeMessage(draftWithQuotes, attachments);
    } catch (error) {
      setAttachmentError((error as Error).message);
      return;
    }
    submitting.current.add(draftOwner);
    const originalDraft = draft;
    const originalQuotes = quotes;
    setAttachmentError('');
    setAttachmentDrafts(current => ({ ...current, [draftOwner]: [] }));
    if (originalQuotes.length > 0) {
      setQuoteDrafts(current => {
        const next = { ...current };
        delete next[draftOwner];
        return next;
      });
    }
    setDraft('');
    try {
      if (planModeOverride !== undefined) {
        await onSend(content, { planMode: planModeOverride });
      } else {
        await onSend(content);
      }
    } catch (error) {
      const owner = error && typeof error === 'object' && 'conversationId' in error && typeof error.conversationId === 'string' ? error.conversationId : draftOwner;
      if (onRestoreDraft) onRestoreDraft(owner, originalDraft);
      else if (latestDraftOwner.current === draftOwner) setDraft(current => current || originalDraft);
      setAttachmentDrafts(current => ({ ...current, [owner]: attachments }));
      if (originalQuotes.length > 0) {
        setQuoteDrafts(current => ({ ...current, [owner]: current[owner]?.length ? current[owner] : originalQuotes }));
      }
    } finally {
      submitting.current.delete(draftOwner);
    }
    if (latestDraftOwner.current === draftOwner) input.current?.focus();
  }

  const account = externalHarnesses?.find(status => status.id === activeHarness);
  const external = activeHarness !== 'lmcode';
  const accountName = account?.name || activeHarness;
  const connected = externalHarnesses?.filter(status => status.connected && status.enabled) ?? [];
  const railHarnesses = useMemo(
    () =>
      (externalHarnesses ?? []).filter(
        item =>
          item.enabled &&
          (item.connected || item.verificationRequired || (item.installed && transientAgentError(item.error))),
      ),
    [externalHarnesses],
  );
  const accountBadges = useMemo(() => computeAccountBadges(railHarnesses), [railHarnesses]);
  const selectedApiProvider = !external && modelSelection?.providerId
    ? providers?.find(p => p.id === modelSelection.providerId)
    : undefined;
  const activeModelDriver = external
    ? account?.driver ?? activeHarness
    : modelSelection?.providerId
      ? resolveApiProviderBrand(selectedApiProvider)
      : 'lmcode';
  const activeModelBadge = external ? accountBadges.get(activeHarness) ?? null : null;
  const resolvedActiveModel = external
    ? resolveModelInfo(externalHarnesses, activeHarness, activeHarnessModel)
    : undefined;
  const activeEffortCode = resolvedActiveModel?.supportedEfforts.length
    ? activeHarnessEffort || resolvedActiveModel.defaultEffort || ''
    : '';
  const activeEffortDisplay = activeEffortCode
    ? COMPACT_EFFORT_LABELS[activeEffortCode] ?? activeEffortCode
    : '';
  const shortModelDisplay = formatCompactModelName(modelLabel.replace(/^.*? · /, ''));
  const chooseAgent = () => connected.length ? openPicker(connected[0].id) : onConfigureHarnesses?.();
  // Provider heartbeats accompany every text and reasoning delta.
  const heartbeat = external && liveActivity?.activity === `Running ${accountName}…`;
  const waiting = liveActivity?.state === 'awaiting_approval' || liveActivity?.state === 'queued';
  const genericActivity = !waiting && isModelActivity(liveActivity?.activity, external ? accountName : undefined);
  const currentTurn = turns[turns.length - 1] ?? [];
  const streamingAnswer = [...currentTurn].reverse().find(message => message.role === 'assistant' && message.status === 'streaming');
  const answerHasText = Boolean(streamingAnswer?.content.trim());
  const reasoningIsVisible = genericActivity && Boolean(streamingAnswer?.reasoning.trim()) && !answerHasText;
  const currentEvents = turnActivity[turns.length - 1];
  const currentItems = useMemo(() => reduceTurnItems(currentEvents ?? []), [currentEvents]);
  const currentTools = useMemo(() => activityTools(currentEvents ?? [], currentTurn, currentItems, generating), [currentEvents, currentTurn, currentItems, generating]);
  const awaitingApproval = currentTools.some(tool => tool.status === 'streaming' && toolRecord(tool).request?.decision === 'pending');
  const working = generating && (currentTools.some(tool => tool.status === 'streaming') ||
    currentItems.some(item => item.kind === 'tool' && item.status === 'running'));
  // Native chat can report the same action through its status and tool stream.
  // Keep the status available until the corresponding transcript row arrives.
  const toolStatus = /^(Executing|Running|Finished) (\S+)$/.exec(liveActivity?.activity ?? '');
  const toolIsActive = toolStatus?.[1] !== 'Finished';
  const toolPhase = /^executing[ _]?tools$/i.test(liveActivity?.state ?? '');
  const runningCommand = !waiting && toolIsActive && (toolStatus
    ? toolKindOf(toolStatus[2].replace(/[… .]+$/, '')) === 'command'
    : toolPhase || /^Running /i.test(liveActivity?.activity ?? ''));
  const toolInProgress = generating && !isHome && !waiting && (working || toolPhase || runningCommand);
  const toolStatusCovered = toolStatus && !isPlanStateTool(toolStatus[2]) && currentTools.some(message => {
    if ((message.status === 'streaming') !== toolIsActive) return false;
    const record = toolRecord(message);
    return (record.request ?? record).name === toolStatus[2];
  });
  const showLiveStatus = generating && !toolStatusCovered && !awaitingApproval &&
    !(working && (genericActivity || toolPhase || runningCommand || liveActivity?.activity?.startsWith('Running '))) &&
    !(genericActivity && (answerHasText || reasoningIsVisible));
  const betweenTools = genericActivity && currentTools.length > 0;
  const phase = !genericActivity && liveActivity?.state ? activityStateLabel(liveActivity.state) : '';
  const liveLabel = waiting ? liveActivity?.activity || phase
    : betweenTools ? 'Working'
    : heartbeat || liveActivity?.activity?.startsWith('Thinking') ? 'Thinking'
    : genericActivity ? 'Writing the answer' : liveActivity?.activity?.replace(/^(Running|Executing)\s+/i, '') || 'Working';

  const isDropActive = dragging || externalDragActive;

  return (
    <ImageLightboxAttachContext.Provider value={attachEditedImage}>
    <div
      className="chat-shell"
      id="active-session-content"
      role="tabpanel"
      aria-label="Active conversation"
      data-drop-zone="chat"
      data-drop-active={isDropActive ? 'true' : undefined}
      onPaste={handlePaste}
      onKeyDown={handlePasteShortcut}
      onDragEnter={event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        setDragging(true);
      }}
      onDragLeave={event => {
        if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget as Node)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        dragDepth.current = 0;
        setDragging(false);
        const droppedFiles = extractDroppedFiles(event.dataTransfer);
        if (droppedFiles.length) void attach(droppedFiles);
      }}
    >
    {isDropActive && (
      <div className="drop-overlay" aria-live="polite">
        <div className="drop-overlay-card">
          <Upload size={22} aria-hidden="true" />
          <strong>Drop files, images, PDFs, or folders</strong>
          <span>Files attach to your message · Folders open as workspace</span>
        </div>
      </div>
    )}
    <div className={`chat-layout ${isHome ? 'chat-home' : ''}`} style={{ position: 'relative' }}>
      <div className={`chat-content${isHome ? '' : ' chat-transcript'}`}
        onKeyDown={event => {
          if (event.key !== 'Escape' || event.defaultPrevented || !generating || (event.target as Element).closest('dialog, [role="dialog"]')) return;
          event.preventDefault();
          onCancel();
        }}
      >
      {!loading && turns.length > 1 && <TurnNavigator
        key={conversationKey}
        turns={turns}
        activity={turnActivity}
        scrollRef={scroll}
        messagesRef={messagesRef}
        onNavigate={navigateTurn}
      />}
      <div
        className="chat-scroll"
        ref={scroll}
        role={isHome ? undefined : 'region'}
        aria-label={isHome ? undefined : 'Conversation transcript'}
        tabIndex={isHome ? undefined : 0}
        onClickCapture={event => {
          const target = event.target as HTMLElement;
          const summary = target.closest('summary');
          if (target.closest('.activity-batch-toggle[aria-expanded=false], .turn-work-toggle[aria-expanded=false], .file-changes-more, .file-changes-summary-btn') ||
            (summary && !target.closest('button, a') && !summary.closest('details')?.open)) {
            follow.current = false;
            setShowJumpToLatest(true);
          }
        }}
        onWheel={event => {
          if (event.deltaY < 0 && event.currentTarget.scrollTop > 0 &&
              !(event.target as Element).closest('.activity-history-list, .terminal-viewport, .code-block-pre')) {
            browsingTurns.current = true;
            follow.current = false;
          }
        }}
        onScroll={handleTranscriptScroll}
      >
        {loading ? (
          <p className="loading-state" role="status">Opening conversation…</p>
        ) : messages.length || generating || pendingTurn ? (
          <div className="messages" ref={messagesRef}>
            {hasEarlier && <div className="earlier-activity">
              <button type="button" className="secondary" disabled={loadingEarlier} onClick={loadEarlier}>{loadingEarlier ? 'Loading earlier activity…' : 'Load earlier activity'}</button>
              {historyError && <p role="status">{historyError}</p>}
            </div>}
            {turns.map((turn, turnIndex) => {
              const latest = turnIndex === turns.length - 1;
              const events = turnActivity[turnIndex];
              const previousUserCreatedAt = turnIndex > 0 ? turns[turnIndex - 1].find(message => message.role === 'user')?.createdAt : undefined;
              const canResume = !generating && !pendingTurn && (latest || events.some(event => event.eventType === 'turn_end' && resumableRuns.has(event.runId)));
              return <ConversationTurn key={turn[0].id} liveItems={latest ? currentItems : undefined} liveTools={latest ? currentTools : undefined} messages={turn} events={events} run={latest ? latestRun : undefined} latest={latest} generating={generating && latest} waiting={latest && (waiting || awaitingApproval)} canAct={ready && !generating && !loading && !disabled} canFork={!generating && !loading && !disabled} forkBusy={forkBusy} workspacePath={projectPath} knownFiles={knownFiles} previousUserCreatedAt={previousUserCreatedAt} onSendPrompt={sendTranscriptPrompt} onOpenCanvas={openCanvas} onOpenFile={onOpenFile} onOpenReview={onOpenReview} onForkMessage={onForkMessage} onResume={canResume ? onResume : undefined} />;
            })}
            {pendingTurn && !generating && <section className="saved-request" aria-label="Saved unsent request">
              <h2>Unsent request saved</h2>
              <p>This request was saved before sending. Review it, then send it with the current model and tool settings or discard it.</p>
              <details><summary>Review request</summary><MessageBody message={{ id: pendingTurn.id, conversationId: pendingTurn.conversationId, role: 'user', content: pendingTurn.content, reasoning: '', status: 'complete', createdAt: pendingTurn.createdAt }} /></details>
              <div className="saved-request-actions">
                <button type="button" className="secondary" disabled={!ready || loading || recoveryBusy} onClick={onRecoverPending}>Send saved request</button>
                <button type="button" className="secondary" disabled={loading || recoveryBusy} onClick={onDiscardPending}>Discard saved request</button>
              </div>
            </section>}
            {showLiveStatus && (
              <div className="activity-live" data-between-tools={betweenTools} role="status">
                {genericActivity || waiting || !(toolPhase || toolStatus || runningCommand) ? <>
                  {genericActivity && <ThinkingIndicator />}
                  <span className="activity-live-text">{liveLabel}</span>
                  {waiting && phase && !liveLabel.toLowerCase().startsWith(phase.toLowerCase()) && <span className="activity-badge">{phase}</span>}
                </> : <details className="live-tool-details" key={liveLabel}>
                  <summary>
                    <TraceIcon kind={runningCommand ? 'command' : 'tool'} size={17} />
                    <ActivityLabel>{liveLabel}</ActivityLabel>
                    <ChevronRight size={14} aria-hidden="true" />
                  </summary>
                </details>}
              </div>
            )}
          </div>
        ) : (
          <div className="welcome">
            <ChatMark />
            <h1 aria-label="New conversation">What are we working on?</h1>
          </div>
        )}
      </div>
      <SelectionQuoteToolbar
        containerRef={messagesRef}
        scrollRef={scroll}
        conversationKey={conversationKey}
        onQuote={addQuote}
        onSideQuestion={onSideQuestion}
      />
      {!isHome && planMode && <footer className="transcript-status" aria-label="Transcript status">
        <span className="composer-plan-label">Plan before acting</span>
      </footer>}
      {!isHome && showJumpToLatest && (
        <button
          type="button"
          className={`transcript-jump${generating ? ' is-running' : ''}`}
          aria-label="Jump to latest message"
          title="Jump to latest message"
          data-running={generating ? 'true' : undefined}
          onClick={() => {
            if (!scroll.current) return;
            scroll.current.scrollTo({ top: scroll.current.scrollHeight, behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
            browsingTurns.current = false;
            follow.current = true;
            setShowJumpToLatest(false);
          }}
        >
          {generating && (
            <span className="transcript-jump-dots" aria-hidden="true" ref={pauseHiddenMotion}>
              <span />
              <span />
              <span />
            </span>
          )}
          <span className="transcript-jump-arrow" aria-hidden="true">
            <ArrowDown size={17} strokeWidth={1.9} />
          </span>
        </button>
      )}
      </div>

      <div className="composer-region">
        {chatNotice && <div className="setup-hint" role="status">{chatNotice}</div>}
        {chatError && (
          <div className="error-banner" role="alert" style={{ margin: '8px 0' }}>
            <span>{chatError}</span>
            {onDismissError && (
              <button type="button" className="icon-button" onClick={onDismissError} aria-label="Dismiss error">
                <X size={16} />
              </button>
            )}
          </div>
        )}
        {canRetry && !generating && (
          <div className="setup-hint">
            {recoverable && onContinueFailed && <button disabled={!ready || loading || disabled} onClick={() => onContinueFailed(lastResponse.id)}>Continue from saved results</button>}
            <span>Retry sends the last prompt as a new message. Enabled tool actions may run again.</span>
            <button disabled={!ready || loading || disabled} onClick={() => void retry()}>Retry last prompt</button>
          </div>
        )}
        {!ready && !loading && !generating && (
          <div className="setup-hint" aria-live="polite">
            {refreshingHarnesses ? <span>Checking accounts…</span> : external && account?.connected ? (
              <>
                <span>{account.models.some(m => !m.hidden && !m.isCustom) ? 'Choose an available model for this account.' : 'No available models for this account.'}</span>
                <button onClick={() => openPicker(activeHarness)}>Choose model</button>
                <button onClick={() => void onRefreshHarnesses?.()}>Refresh</button>
              </>
            ) : external ? (
              <>
                <span>{!account ? 'This account is unavailable.' : !account.enabled ? `${accountName} is disabled.` :
                  !account.installed ? `Install the CLI for ${accountName} to connect.` :
                  account.verificationRequired ? `Complete Google verification for ${accountName} in Manage accounts.` :
                  transientAgentError(account.error) ? `${accountName} is temporarily unavailable.` :
                  `Sign in to ${accountName} to continue.`}</span>
                {account?.enabled && transientAgentError(account.error) && onRefreshHarnesses &&
                  <button onClick={() => void onRefreshHarnesses()}>Reconnect</button>}
                <button onClick={() => onConfigureHarnesses?.(activeHarness)}>Manage accounts</button>
              </>
            ) : selectionIssue ? (
              <><span>Choose a verified provider with model limits.</span><button onClick={onConfigureApi ?? onConfigure}>API providers</button></>
            ) : (
              <>
                <span>Connect an account or add an API provider to start chatting.</span>
                {onConfigureHarnesses && <button onClick={chooseAgent}>{connected.length ? 'Choose an agent' : 'Connect an agent'}</button>}
                <button onClick={onConfigureApi ?? onConfigure}>Add an API provider</button>
              </>
            )}
          </div>
        )}
        <div className="codex-composer-wrapper">
          {voicePanel}
          <PlanChecklist
            todos={todos}
            generating={generating}
            drafting={planMode && generating && todos.length === 0}
            conversationId={conversationKey}
          />
          <form
            className={`composer codex-composer-body ${isDropActive ? 'composer-dragging' : ''}`}
            style={{ position: 'relative' }}
            onSubmit={event => {
              event.preventDefault();
              void submit();
            }}
          >
            <input
              ref={fileInput}
              className="attachment-input"
              type="file"
              aria-label="Attach files"
              accept={attachmentAccept}
              multiple
              disabled={readingFiles || generating || loading || disabled}
              onChange={event => {
                void attach(Array.from(event.target.files ?? []));
                event.target.value = '';
              }}
            />
            {quotes.length > 0 && (
              <div className="composer-quotes" aria-label="Quoted excerpts">
                {quotes.map(quote => (
                  <div className="composer-quote-chip" key={quote.id} title={quote.text}>
                    <span className="composer-quote-mark" aria-hidden="true">“</span>
                    <span className="composer-quote-text">{quotePreviewText(quote.text)}</span>
                    <button
                      type="button"
                      className="icon-button composer-quote-remove"
                      aria-label="Remove quote"
                      title="Remove quote"
                      onClick={() => removeQuote(quote.id)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {attachments.length > 0 && (
              <div className="attachment-list" aria-label="Attached files">
                {attachments.map(file => (
                  <div className="attachment-chip" key={file.id}>
                    {file.imageUrl ? (
                      <button
                        type="button"
                        className="attachment-preview-trigger"
                        aria-label={`Preview ${file.name}`}
                        title={`Preview ${file.name}`}
                        onClick={() => setPreviewImage({ attachmentId: file.id, src: file.imageUrl!, alt: file.name })}
                      >
                        <img src={file.imageUrl} alt="" width={40} height={40} className="attachment-thumb" />
                        <span>
                          <strong>{file.name}</strong>
                          <small>
                            {Math.max(1, Math.ceil(file.size / 1024))} KB · Image
                            {file.imageEdit && file.imageUrl !== file.imageEdit.originalImageUrl && (
                              <span className="attachment-edited-note"> · Edited</span>
                            )}
                          </small>
                        </span>
                      </button>
                    ) : sidebar && !file.mediaUrl?.startsWith('data:video/') ? (
                      <button
                        type="button"
                        className="attachment-preview-trigger"
                        aria-label={`Open ${file.name} in right sidebar`}
                        title={`Open ${file.name} in right sidebar`}
                        onClick={() => {
                          if (file.mediaUrl?.startsWith('data:application/pdf') || isPdfPath(file.name)) {
                            sidebar.openDocument({
                              kind: 'pdf',
                              title: file.name,
                              mediaUrl: file.mediaUrl,
                              path: file.name,
                              bytes: file.size,
                            });
                          } else {
                            sidebar.openDocument({
                              kind: 'document',
                              title: file.name,
                              content: file.content,
                              path: file.name,
                              language: languageFromPath(file.name),
                              bytes: file.size,
                            });
                          }
                        }}
                      >
                        <FileTypeIcon path={file.name} size={20} />
                        <span>
                          <strong>{file.name}</strong>
                          <small>{Math.max(1, Math.ceil(file.size / 1024))} KB · {file.mediaUrl ? 'PDF' : languageFromPath(file.name) || 'Text'}</small>
                        </span>
                      </button>
                    ) : (
                      <>
                        {file.mediaUrl?.startsWith('data:video/') ? <FileText size={18} /> : <FileTypeIcon path={file.name} size={20} />}
                        <span>
                          <strong>{file.name}</strong>
                          <small>{Math.max(1, Math.ceil(file.size / 1024))} KB · {file.mediaUrl?.startsWith('data:video/') ? 'Video' : file.mediaUrl ? 'PDF' : 'Text'}</small>
                        </span>
                      </>
                    )}
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Remove ${file.name}`}
                      disabled={readingFiles}
                      onClick={() =>
                        setAttachmentDrafts(current => ({
                          ...current,
                          [draftOwner]: attachments.filter(item => item.id !== file.id),
                        }))
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {attachmentError && <p className="attachment-error" role="alert">{attachmentError}</p>}
            {queuedDrafts.length > 0 && (
              <div className="queued-message-banner" role="status">
                <Clock size={13} aria-hidden="true" />
                <span className="queued-message-text">
                  Queued next{queuedDrafts.length > 1 ? ` (${queuedDrafts.length})` : ''}: {queuedDrafts[0]}
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Cancel queued message"
                  title="Cancel next queued message"
                  onClick={() => {
                    const [first, ...rest] = queuedDrafts;
                    setDraft(current => current || first);
                    setQueuedDrafts(rest);
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            )}
            {mentionedFiles.length > 0 && (
              <div className="composer-quotes composer-mentions" aria-label="Prioritized files">
                {mentionedFiles.map(file => {
                  const { name } = formatMentionPath(file.path);
                  const display = file.lineSpec ? `${name}:${file.lineSpec}` : name;
                  const parsedLine = file.lineSpec ? Number.parseInt(file.lineSpec, 10) : undefined;
                  return (
                    <div className="composer-quote-chip composer-mention-chip" key={file.raw} title={`Prioritized file: ${file.path}${file.lineSpec ? `:${file.lineSpec}` : ''}`}>
                      <FileTypeIcon path={file.path} size={13} />
                      {onOpenFile ? (
                        <button
                          type="button"
                          className="composer-mention-link"
                          onClick={() => onOpenFile(file.path, Number.isFinite(parsedLine) ? parsedLine : undefined)}
                        >
                          {display}
                        </button>
                      ) : (
                        <span className="composer-quote-text">{display}</span>
                      )}
                      <button
                        type="button"
                        className="icon-button composer-quote-remove"
                        aria-label={`Remove ${file.path}`}
                        title={`Remove @${file.raw}`}
                        onClick={() => {
                          setDraft(current => removeFileMention(current, file.raw));
                          input.current?.focus();
                        }}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            {showNoProjectMentionHint && (
              <div className="kw-slash-popover" role="note" aria-label="Workspace files">
                <div className="kw-slash-empty">Open a project folder to mention workspace files with @.</div>
              </div>
            )}
            {showMentionPopover && (
              <div className="kw-slash-popover" role="listbox" aria-label={mentionMatch?.trigger === '@' ? 'Workspace files' : 'Skills'}>
                {mentionSuggestions.map((item, idx) => {
                  const isFile = mentionMatch?.trigger === '@';
                  const { name } = isFile ? formatMentionPath(item.label) : { name: `${mentionMatch?.trigger}${item.label}` };
                  return (
                    <button
                      key={item.label}
                      id={`mention-opt-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={idx === activeMentionIndex}
                      className={`kw-slash-option${idx === activeMentionIndex ? ' is-active' : ''}`}
                      onMouseEnter={() => setMentionIndex(idx)}
                      onClick={() => applyMention(item)}
                      title={item.label}
                    >
                      {isFile && <FileTypeIcon path={item.label} size={14} />}
                      <span className="kw-slash-cmd">{isFile ? name : `${mentionMatch?.trigger}${item.label}`}</span>
                      {isFile && item.inChat && <span className="kw-slash-tag">In chat</span>}
                      {item.detail && <span className="kw-slash-desc">{item.detail}</span>}
                    </button>
                  );
                })}
              </div>
            )}
            {showSlashPopover && (
              <div className="kw-slash-popover" role="listbox" aria-label="Chat shortcuts">
                {slashItems.map((item, idx) => (
                  <button
                    key={item.key}
                    id={`kw-slash-opt-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={idx === activeSlashIndex}
                    className={`kw-slash-option${idx === activeSlashIndex ? ' is-active' : ''}`}
                    onMouseEnter={() => setSlashIndex(idx)}
                    onClick={() => applySlashItem(item)}
                  >
                    <span className="kw-slash-cmd">{item.label}</span>
                    {item.tag && item.tag.toLowerCase() !== item.label.slice(1).toLowerCase() && (
                      <span className="kw-slash-tag">{item.tag}</span>
                    )}
                    <span className="kw-slash-desc">{item.description}</span>
                  </button>
                ))}
              </div>
            )}
          <textarea
            ref={input}
            aria-label="Message"
            aria-activedescendant={showSlashPopover ? `kw-slash-opt-${activeSlashIndex}` : showMentionPopover ? `mention-opt-${activeMentionIndex}` : undefined}
            placeholder={planMode ? 'Describe the task to plan…' : generating ? 'Type a follow-up to queue…' : isHome ? 'Ask anything…' : 'Ask a follow-up…'}
            value={draft}
            rows={1}
            maxLength={100000}
            onBeforeInput={e => history.remember(e.currentTarget)}
            onPaste={e => history.remember(e.currentTarget)}
            onCut={e => history.remember(e.currentTarget)}
            onChange={e => {
              history.record(e.currentTarget, (e.nativeEvent as InputEvent).inputType);
              setCaret(e.target.selectionStart ?? e.target.value.length);
            }}
            onClick={e => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onKeyUp={e => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onSelect={e => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onKeyDown={e => {
              if (history.keyDown(e)) return;
              if (showMentionPopover && !e.nativeEvent.isComposing) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setMentionIndex(i => (i + 1) % mentionSuggestions.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setMentionIndex(i => (i - 1 + mentionSuggestions.length) % mentionSuggestions.length);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setMentionDismissedFor(draft);
                  return;
                }
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                  e.preventDefault();
                  applyMention(mentionSuggestions[activeMentionIndex]);
                  return;
                }
              }
              if (showSlashPopover && !e.nativeEvent.isComposing) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashIndex(i => (i + 1) % slashItems.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashIndex(i => (i - 1 + slashItems.length) % slashItems.length);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSlashDismissedFor(draft);
                  return;
                }
                if (e.key === 'Tab') {
                  e.preventDefault();
                  applySlashItem(slashItems[activeSlashIndex]);
                  return;
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  const chosen = slashItems[activeSlashIndex];
                  if (chosen.kind === 'skill') {
                    e.preventDefault();
                    applySlashItem(chosen);
                    return;
                  }
                  const normalized = draft.trim().toLowerCase();
                  const isImmediateAction = chosen.command.action === 'sketch' || chosen.command.action === 'plan' || chosen.command.action === 'compact';
                  const exactMatch = normalized === chosen.command.command || (chosen.command.aliases ?? []).some(alias => normalized === `/${alias.toLowerCase()}`);
                  if (isImmediateAction || !exactMatch) {
                    e.preventDefault();
                    applySlashItem(chosen);
                    return;
                  }
                }
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          {showModelPicker && (
            <div
              ref={modelPopover}
              className="composer-model-popover t3-model-picker-popover"
              style={modelPopoverStyle}
              role="dialog"
              aria-label="Select model"
            >
              <HarnessModelPicker
                externalHarnesses={externalHarnesses}
                externalHarnessConfig={externalHarnessConfig}
                initialAccount={pickerAccount}
                activeHarness={activeHarness}
                activeHarnessModel={activeHarnessModel}
                activeHarnessEffort={activeHarnessEffort}
                effortDisabled={generating || loading || disabled}
                preferredModel={preferredModel}
                onSelectHarnessSelection={onSelectHarnessSelection}
                onSetDefaultProvider={onSetDefaultProvider}
                onToggleFavorite={onToggleFavoriteModel}
                onRefreshHarnesses={onRefreshHarnesses}
                refreshingHarnesses={refreshingHarnesses}
                providers={providers}
                downloadedModels={downloadedModels}
                libraryError={libraryError}
                onSelectModel={onSelectModel}
                onConfigureLocalModel={onConfigureLocalModel}
                onConfigureHarnesses={onConfigureHarnesses}
                onConfigureApi={onConfigureApi}
                modelSelection={modelSelection}
                onConfigure={onConfigure}
                onClose={closeModelPicker}
              />
            </div>
          )}
          <div className="composer-bottom">
            <div className="composer-bottom-left">
              <ComposerTools
                disabled={disabled || loading}
                canAttach={!readingFiles && !generating}
                onAttach={() => fileInput.current?.click()}
                onLiveVoice={!generating && !voicePanel ? onLiveVoice : undefined}
                onMention={nativeAvailable && projectPath ? () => insertShortcut('@') : undefined}
                onSkill={nativeAvailable ? () => insertShortcut('$') : undefined}
                onCommand={!draft && !generating ? () => insertShortcut('/') : undefined}
              />
              {!external && (!isHome || ready || contextUsage) && <ContextControl
                conversationId={conversationKey}
                busy={generating || loading}
                usage={contextUsage}
                preview={preflight}
                compacting={compacting}
                onCompact={messages.length > 2 ? () => void handleCompact() : undefined}
              />}
            </div>
            <div className="composer-actions composer-send">
              {!toolInProgress && composerPermissions}
              <div className="composer-model-group">
                <button
                  type="button"
                  ref={modelTrigger}
                  className={`composer-model ${showModelPicker ? 'is-open' : ''}`}
                  aria-label={modelLabel}
                  aria-expanded={showModelPicker}
                  aria-haspopup="dialog"
                  onClick={() => {
                    if ((providers && onSelectModel) || onSelectHarnessSelection) {
                      if (showModelPicker) closeModelPicker(); else openPicker();
                    } else {
                      onConfigure();
                    }
                  }}
                  title={`Choose model · ${modelLabel}${activeEffortDisplay ? ` · ${activeEffortDisplay}` : ''}`}
                  disabled={generating || loading || disabled}
                >
                  <span className="composer-model-driver" aria-hidden="true">
                    <ProviderIcon driver={activeModelDriver} size={17} badge={activeModelBadge} />
                  </span>
                  <span className="composer-model-label">{shortModelDisplay}</span>
                  {activeEffortDisplay && <span className="composer-model-effort">{activeEffortDisplay}</span>}
                </button>
              </div>
              {onToggleVoice && (
                <button
                  type="button"
                  className={`icon-button composer-voice-btn ${voiceActive || (voiceState && voiceState.phase !== 'idle' && voiceState.phase !== 'error') ? 'active' : ''}`}
                  aria-label="Live voice"
                  aria-pressed={voiceActive || Boolean(voiceState && voiceState.phase !== 'idle' && voiceState.phase !== 'error')}
                  title="Live voice (Alt+Shift+V)"
                  onClick={onToggleVoice}
                >
                  <Mic size={18} />
                </button>
              )}
              {paused && !generating && onResume && !pendingTurn && !turnActivity[turnActivity.length - 1]?.some(event => event.eventType === 'turn_end') && <button type="button" className="send-button" aria-label="Resume response" onClick={() => onResume()}><Play size={15} fill="currentColor" /></button>}
              {generating ? (
                <>
                  {(draft.trim() || quotes.length > 0) && !attachments.length && (
                    <button type="submit" className="icon-button composer-queue-btn" aria-label="Queue follow-up" title="Queue follow-up (Enter)">
                      <Clock size={15} />
                    </button>
                  )}
                  {!toolInProgress && <button type="button" className="send-button send-stop" aria-label="Stop response" onClick={onCancel}><Square size={15} fill="currentColor" /></button>}
                </>
              ) : (
                <button
                  className="send-button"
                  type="submit"
                  aria-label="Send message"
                  disabled={(!draft.trim() && !attachments.length && !quotes.length) || !ready || loading || disabled || readingFiles || Boolean(preflightIssue)}
                >
                  <ArrowUp size={18} />
                </button>
              )}
            </div>
          </div>
        </form>
          {showComposerMeta && (
            <div
              className="composer-meta-bar composer-footer-bar"
              data-has-workspace={projectName ? 'true' : 'false'}
            >
              <div className="composer-meta-group">
                <ProjectPicker
                  projects={projects}
                  activeProjectId={activeProjectId}
                  projectName={projectName}
                  projectPath={projectPath}
                  disabled={disabled}
                  nativeAvailable={nativeAvailable}
                  onSelectProject={onSelectProject}
                  onChooseProject={onChooseProject}
                  onError={setAttachmentError}
                />
                {planMode && (
                  <span className="composer-plan-label">
                    <span className="composer-plan-dot" aria-hidden="true" />
                    Plan before acting
                  </span>
                )}
              </div>
              {gitBranch && (
                <div className="composer-footer-right">
                  <span className="composer-branch-meta" title={`Git branch: ${gitBranch}`}>
                    <GitBranch size={13} strokeWidth={1.8} aria-hidden="true" />
                    <span>{gitBranch}</span>
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
        {compactionNotice && (
          <p className="composer-note compaction-notice" role="status">
            {compactionNotice}
          </p>
        )}
        {preflightIssue && <p className="composer-note" role="alert">{preflightIssue}</p>}
        {preflight?.presentation && <details className="composer-note"><summary>Visual response budget</summary><p>Separate formatting request: at least {preflight.presentation.minimumInputTokens.toLocaleString()} input tokens plus the original answer, with {preflight.presentation.responseReserve.toLocaleString()} output tokens reserved. The full request is checked before generation; text remains available if it does not fit.</p></details>}
        {preflight?.overflow && (
          <p className="composer-note" role="alert">
            <span className="context-overflow">{preflight.overflow}</span>
          </p>
        )}
      </div>
      {sketchOpen && (
        <Suspense fallback={null}>
          <SketchPad
            placement={isHome ? 'home' : 'transcript'}
            initialElements={sketchDrafts[draftOwner]}
            onDraftChange={handleSketchDraftChange}
            onConfirm={attachSketchResult}
            onClose={closeSketchPad}
            inlineError={sketchError}
          />
        </Suspense>
      )}
    </div>
    {canvasArtifact && (
      <CanvasPanel
        artifact={canvasArtifact}
        versionCount={canvasVersions.length}
        conversationId={conversationKey === 'new' ? undefined : conversationKey}
        onVersion={version => setCanvasSel({ group: canvasArtifact.groupKey, version })}
        onClose={() => setCanvasSel(null)}
        onFollowUp={sendFromUi}
      />
    )}
    <ImagePreviewDialog
      open={Boolean(previewImage)}
      src={activePreviewAttachment?.imageUrl ?? previewImage?.src}
      alt={activePreviewAttachment?.name ?? previewImage?.alt}
      editHistory={activePreviewAttachment?.imageEdit}
      onSaveEdit={
        activePreviewAttachment
          ? payload => {
              const targetId = activePreviewAttachment.id;
              const owner = latestDraftOwner.current;
              setAttachmentDrafts(current => ({
                ...current,
                [owner]: (current[owner] ?? EMPTY_ATTACHMENTS).map(item => {
                  if (item.id !== targetId || !item.imageUrl) return item;
                  const updated = applyImageEditSave(item.imageUrl, item.size, item.imageEdit, payload);
                  return { ...item, ...updated };
                }),
              }));
              setPreviewImage(prev => (prev?.attachmentId === targetId ? { ...prev, src: payload.imageUrl } : prev));
            }
          : undefined
      }
      onRestoreVersion={
        activePreviewAttachment
          ? target => {
              const targetId = activePreviewAttachment.id;
              const owner = latestDraftOwner.current;
              setAttachmentDrafts(current => ({
                ...current,
                [owner]: (current[owner] ?? EMPTY_ATTACHMENTS).map(item => {
                  if (item.id !== targetId) return item;
                  const restored = restoreImageEditVersion(item.imageEdit, target);
                  if (!restored) return item;
                  return { ...item, ...restored };
                }),
              }));
            }
          : undefined
      }
      onClose={() => setPreviewImage(null)}
    />
    </div>
    </ImageLightboxAttachContext.Provider>
  );
}
