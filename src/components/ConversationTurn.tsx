import { reportProblem } from '../lib/problems';
import { useAppSettings } from '../lib/appSettings';
import { MessageBookmark } from './MessageBookmark';
import { ReadAloud } from './ReadAloud';
import { SaveToMemory } from './SaveToMemory';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { useFlow } from '../hooks/useFlow';
import { Streaming, visibleAnswer } from '../lib/responseStreaming';
import { useStableList } from '../hooks/useStableList';
import { processOfStep, useOwnedProcess } from '../lib/ownedProcess';
import { useToolOutput } from '../lib/toolOutput';
import { isBlankResult } from '../lib/agentCalls';
import { changedFiles, imageArtifactIds, toolOwner, toolRecord } from '../lib/toolActivity';
import { editKind } from '../lib/fileChange';
import { searchedNothing, stepOf } from '../lib/activityFeed';
import { ActivityRoot } from '../lib/activityRoot';
import { resolvedCall } from '../lib/toolWords';
import { plainResult } from './ToolResultViews';
import { reduceTurnItems, type TurnItem } from '../lib/turnItems';
import { FileResult } from './FileResult';
import { WorkSummary } from './WorkSummary';
import { TurnMedia } from './media/TurnMedia';
import { AnswerSources, useAnswerEvidence, answerSourceLinks } from './AnswerSources';
import { MessageCopyIcon, UserMessageCopyIcon, UserMessageEditIcon } from './MessageCopyIcon';
import { ScreenshotPreview } from './ScreenshotPreview';
import { ImageLightbox } from './ImageLightbox';
import { Component, type ErrorInfo, type ReactNode, memo, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { ChevronRight, GitFork, History } from 'lucide-react';
import { RewindFiles } from './RewindFiles';
import { formatClockTime, formatTurnTimestamp, normalizeEpochMs, shouldShowTurnTimestamp } from '../lib/messageTime';
import { registryLanguageFromPath as languageFromPath } from '../lib/fileRegistry';
import { isPdfPath } from '../lib/sidebarLinks';
import { useSidebarRouter } from '../lib/sidebarContext';
import { CodeBlock } from './CodeBlock';
import { FileTypeIcon } from './FileTypeIcon';
import { computeWorkMeta } from '../lib/workSummary';
import { friendlyResponseError } from '../lib/friendlyError';
import { userMessageParts } from '../lib/attachments';
import { MessageEditForm } from './MessageEditForm';
import { nativeAvailable } from '../lib/api';
import type { Message } from '../lib/types';
import { ToolResultExtras } from './ToolResultExtras';
import { ActivityTimeline, activityTools, type LiveWords } from './ActivityTimeline';
import { ReasoningDisclosure } from './ReasoningDisclosure';
import { CommandRunCard } from './CommandRunCard';
import { AnswerNavigation } from './AnswerNavigation';
import type { RunRecord, SessionEvent } from '../lib/types';
import { MessageRenderer } from '../genui/MessageRenderer';
import { ResearchContext, type HostClaim } from '../genui/grounding';

export const ToolMessage = memo(function ToolMessage({ message, reveal }: { message: Message; reveal?: boolean }) {
  const output = useToolOutput(message.conversationId, message.id);
  const inspectingRead = useRef(false);
  const record: Record<string, unknown> = toolRecord(message);
  const request = record.request && typeof record.request === 'object' ? (record.request as Record<string, unknown>) : record;
  const name = typeof request.name === 'string' ? request.name : 'Tool';
  const connector = typeof request.connector === 'string' ? request.connector : undefined;
  const localName = typeof request.localServerName === 'string' && request.localServerName ? request.localServerName : undefined;
  const result = record.result;
  const resultRecord = result !== null && typeof result === 'object' && !Array.isArray(result) ? (result as Record<string, unknown>) : null;
  const dataRecord = resultRecord && resultRecord.data && typeof resultRecord.data === 'object' && !Array.isArray(resultRecord.data) ? (resultRecord.data as Record<string, unknown>) : null;
  const payload = dataRecord ?? resultRecord;
  const { id: processId, data: processData, own: nativeProcess, running: processRuns } = processOfStep(message);
  const ownedProcess = useOwnedProcess(message.conversationId, nativeProcess && processRuns ? processId : undefined);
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
  const changes = changedFiles(message);
  const resultStatus = dataRecord && typeof dataRecord.resultStatus === 'string' ? dataRecord.resultStatus : undefined;
  const singleChange = Array.isArray(payload?.changes) && payload.changes.length === 1 ? payload.changes[0] : null;
  const diff = typeof payload?.diff === 'string' ? payload.diff
    : typeof resultRecord?.diff === 'string' ? resultRecord.diff
    : typeof singleChange?.diff === 'string' || changes.length === 1 ? changes[0]?.diff ?? null : null;
  const stdout = processStdout || (message.status === 'streaming' && output.stdout ? output.stdout : typeof logsRecord?.stdout === 'string' ? logsRecord.stdout : resultRecord && typeof resultRecord.stdout === 'string' ? resultRecord.stdout : typeof dataRecord?.stdout === 'string' ? dataRecord.stdout : '');
  const stderr = processStderr || (message.status === 'streaming' && output.stderr ? output.stderr : typeof logsRecord?.stderr === 'string' ? logsRecord.stderr : resultRecord && typeof resultRecord.stderr === 'string' ? resultRecord.stderr : typeof dataRecord?.stderr === 'string' ? dataRecord.stderr : '');
  const exitCode = typeof process?.exitCode === 'number' ? process.exitCode : dataRecord && typeof dataRecord.exitCode === 'number' ? dataRecord.exitCode : resultRecord && typeof resultRecord.exitCode === 'number' ? resultRecord.exitCode : null;
  const durationMs = typeof process?.durationMs === 'number' ? process.durationMs : typeof dataRecord?.durationMs === 'number' ? dataRecord.durationMs : resultRecord && typeof resultRecord.durationMs === 'number' ? resultRecord.durationMs : undefined;
  const errorRecord = resultRecord && resultRecord.error && typeof resultRecord.error === 'object' && !Array.isArray(resultRecord.error) ? (resultRecord.error as Record<string, unknown>) : null;
  const error = typeof ownedProcess.snapshot?.error === 'string' ? ownedProcess.snapshot.error : typeof errorRecord?.message === 'string' ? errorRecord.message : resultRecord && typeof resultRecord.error === 'string' ? resultRecord.error : null;
  const errorCode = typeof errorRecord?.code === 'string' ? errorRecord.code : undefined;
  const envelopeStatus = resultRecord && typeof resultRecord.status === 'string' ? resultRecord.status : undefined;
  const isError = resultRecord !== null && resultRecord.isError === true;
  const words = stepOf(message, useContext(ActivityRoot)).words;
  // A search that found nothing exits with 1. That is an answer, not a failure.
  const foundNothing = exitCode === 1 && !error && searchedNothing(words, stdout, stderr);
  const failed = !foundNothing && (message.status === 'error' || isError || Boolean(error) || (exitCode !== null && exitCode !== 0) || ['error', 'failed', 'failure', 'denied', 'cancelled', 'unknown'].includes(envelopeStatus ?? ''));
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
  const call = resolvedCall(name, args);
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
  const blank = resultRecord !== null && isBlankResult(resultRecord);
  const rawResult = message.status !== 'streaming' && !blank && !displayOutput && !stderr && !diff && !diagnosticResult && !processId
    ? resultRecord?.data ?? result ?? (hasRecord ? record : undefined) : undefined;
  const resultValue = structuredResult ?? rawResult;
  const structuredJson = resultValue == null ? null : JSON.stringify(resultValue, null, 2);

  if (/^(workspace_read_file|read_file|view_file|file_read)$/.test(call.name) && status === 'completed' && typeof resultRecord?._artifactId !== 'string' && typeof payload?.content === 'string') {
    const totalLines = typeof payload.totalLines === 'number' ? payload.totalLines : undefined;
    const start = args?.start_line ?? (args?.line_count !== undefined ? 1 : undefined);
    const first = payload.content.match(/^(\d+): /)?.[1];
    const last = payload.content.match(/(?:^|\n)(\d+): [^\n]*$/)?.[1];
    const wholeFile = first === '1' && Number(last) === totalLines;
    const lineRange = typeof start === 'number' && Number(first) === start && last && !wholeFile
      ? first === last ? `line ${first}` : `lines ${first}–${last}` : undefined;
    return <article data-message-id={message.id} className="message message-tool" aria-label="tool message"><FileResult initiallyOpen={reveal || inspectingRead.current} path={String(payload.path ?? args?.path ?? 'File')} content={payload.content} totalLines={totalLines} lineRange={lineRange} sha256={typeof payload.sha256 === 'string' ? payload.sha256 : undefined} raw={record} /></article>;
  }

  return (
    <article data-message-id={message.id} className="message message-tool" aria-label="tool message">
      <ToolResultExtras name={name} result={resultRecord} conversationId={message.conversationId} />
      {ownedProcess.notice && !/^This process is no longer available/.test(ownedProcess.notice) && <p className="process-notice" role="status">{ownedProcess.notice}</p>}
      {ownedProcess.snapshot?.truncated && <p className="process-notice">Earlier output was truncated. Showing retained process output.</p>}
      <CommandRunCard
        reveal={reveal}
        onInspect={open => { inspectingRead.current = open; }}
        onStopProcess={processId && nativeProcess && nativeAvailable && !ownedProcess.notice ? () => void ownedProcess.stop() : undefined}
        toolName={name}
        command={command}
        code={code}
        language={language}
        cwd={cwd}
        environment={localName ?? (connector === 'Harness' ? undefined : connector)}
        connector={toolOwner(request)}
        localServerId={localName ? connector : undefined}
        draft={request.draft === true}
        lines={typeof request.lines === 'number' ? request.lines : undefined}
        written={message.status === 'streaming' && request.draft === true ? output.written : undefined}
        startedAt={message.createdAt}
        summary={status === 'completed' ? plainResult(call.name, call.args ?? {}, payload) : undefined}
        note={status === 'running' || !connector ? undefined : resultRecord?.shortened ? `${connector} left out part of this output.`
          : blank && status === 'completed' && !diff ? `${connector} did not share what this returned.` : undefined}
        reportedAs={typeof request.title === 'string' && request.title !== name ? request.title : undefined}
        status={status}
        lifecycleState={processState}
        decision={decision}
        isError={isError && !foundNothing}
        exitCode={foundNothing ? 0 : exitCode}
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
        edits={Array.isArray(payload?.changes) && payload.changes.length > 1 ? changes : undefined}
        change={changes.length ? editKind(name, args, changes) : undefined}
        diagnosticResult={diagnosticResult}
        arguments={request.arguments as Record<string, unknown> | undefined}
        artifactId={artifactId}
        originalBytes={originalBytes}
        authorization={authorization}
      />
      {imageArtifactIds(message).map(id => <ScreenshotPreview key={id} id={id} conversationId={message.conversationId}
        {...(connector && !['Browser', 'Computer', 'Workspace'].includes(connector) ? { thumbnail: true, name: `Picture from ${localName ?? connector}` } : {})} />)}
    </article>
  );
});

class MessageErrorBoundary extends Component<
  { resetKey: string; fallbackText: string; children: ReactNode },
  { failedKey: string | null }
> {
  state: { failedKey: string | null } = { failedKey: null };

  static getDerivedStateFromError(_error: Error) {
    return { failedKey: '__pending__' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Message render error:', error, info.componentStack);
    reportProblem('A message', error, info.componentStack ?? '');
    this.setState({ failedKey: this.props.resetKey });
  }

  render() {
    if (this.state.failedKey !== null && (this.state.failedKey === '__pending__' || this.state.failedKey === this.props.resetKey)) {
      return (
        <div className="message-render-fallback">
          <p className="setup-hint">Could not render rich formatting for this message; showing plain text.</p>
          <pre className="message-plain-fallback">{this.props.fallbackText}</pre>
        </div>
      );
    }
    return this.props.children;
  }
}

export const MessageBody = memo(function MessageBody({ message, endSaid = false, suppressReasoning = false, commentary = false, sourceLinks = '{}', onSendPrompt, onOpenCanvas, onOpenFile, workspacePath, knownFiles, onForkMessage, forkBusy = false, canAct = false, canFork = false }: {
  message: Message; suppressReasoning?: boolean; commentary?: boolean; sourceLinks?: string;
  /** The turn already says that it was stopped, so the message need not repeat it. */
  endSaid?: boolean;
  onSendPrompt?: (text: string) => void; onOpenCanvas?: (code: string, language: string) => void;
  onOpenFile?: (path: string, line?: number) => void; workspacePath?: string; knownFiles?: ReadonlyMap<string, string>;
  onForkMessage?: (messageId: string) => void; forkBusy?: boolean; canAct?: boolean; canFork?: boolean;
}) {
  const { text: displayContent, attachments: attached } = useMemo(() => message.role === 'user'
    ? userMessageParts(message.content)
    : { text: message.content, attachments: [] }, [message.role, message.content]);
  const streaming = message.status === 'streaming';
  const fresh = useRef(Date.now() - message.createdAt < 1500);
  const mode = useContext(Streaming);
  const shownContent = visibleAnswer(displayContent, mode, streaming && message.role === 'assistant');
  // Whole paragraphs appear at once. Only text shown as it arrives flows.
  const flowed = useFlow(shownContent, streaming && message.role === 'assistant' && mode === 'token', fresh.current);
  const displayMessage = useMemo(
    () => (flowed === message.content ? message : { ...message, content: flowed }),
    [message, flowed],
  );
  const article = useRef<HTMLElement>(null);
  const { copied, copyError, copyText } = useCopyFeedback();
  const sidebar = useSidebarRouter();
  const [editing, setEditing] = useState(false);
  const [rewinding, setRewinding] = useState(false);

  // An answer that breaks off still says so where it ends.
  const settledElsewhere = endSaid && message.status === 'interrupted' && !message.error && !displayContent.trim();
  if ((streaming && !message.metrics || settledElsewhere) && !displayContent.trim() && !message.presentation && !attached.length && (suppressReasoning || !message.reasoning)) return null;

  const isUser = message.role === 'user';
  const attachedImages = isUser ? attached.filter(file => Boolean(file.imageUrl)) : [];
  const attachedFiles = isUser ? attached.filter(file => !file.imageUrl) : attached;
  const userEpochMs = isUser ? normalizeEpochMs(message.createdAt) : null;
  const userClockTime = userEpochMs !== null ? formatClockTime(userEpochMs) : '';

  const editForm = editing && onSendPrompt
    ? <MessageEditForm content={message.content} onSend={onSendPrompt} onClose={() => setEditing(false)} /> : null;

  const renderedContent = (
    <MessageErrorBoundary resetKey={`${message.id}:${displayContent.length}:${streaming ? 1 : 0}`} fallbackText={displayContent}>
      <MessageRenderer
        message={displayMessage}
        assistant={message.role === 'assistant'}
        streaming={streaming || flowed !== shownContent}
        sourceLinks={sourceLinks}
        onSendPrompt={onSendPrompt}
        onOpenCanvas={onOpenCanvas}
        onOpenFile={onOpenFile}
        workspacePath={workspacePath}
        knownFiles={knownFiles}
      />
    </MessageErrorBoundary>
  );

  if (isUser) {
    const hasBubble = editing || Boolean(displayContent) || attachedFiles.length > 0;
    return (
      <article ref={article} data-message-id={message.id} className="message message-user" aria-label="user message">
        <span className="transcript-prompt" aria-hidden="true">&gt;</span>
        {!editing && attachedImages.length > 0 && (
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
            {editForm ?? renderedContent}
            {!editing && attachedFiles.length > 0 && (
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
          <MessageState message={message} />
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
            {message.status === 'complete' && <MessageBookmark message={message} />}
            {canAct && onSendPrompt && (
              <button
                type="button"
                className="icon-button message-user-action edit-message"
                aria-label="Edit and resend"
                title="Edit and resend"
                onClick={() => setEditing(true)}
              >
                <UserMessageEditIcon size={14} />
              </button>
            )}
            {onForkMessage && <button
              type="button"
              className="icon-button message-user-action"
              aria-label="Edit in a new thread"
              title="Edit in a new thread"
              disabled={!canFork || forkBusy}
              onClick={() => onForkMessage(message.id)}
            >
              <GitFork size={14} aria-hidden="true" />
            </button>}
            {onForkMessage && workspacePath && <button
              type="button"
              className="icon-button message-user-action"
              aria-label="Rewind files to before this message"
              title="Rewind files to before this message"
              disabled={!canFork || forkBusy}
              onClick={() => setRewinding(true)}
            >
              <History size={14} aria-hidden="true" />
            </button>}
          </div>
        )}
        {rewinding && <RewindFiles conversationId={message.conversationId} messageId={message.id}
          onEdit={onForkMessage && (() => onForkMessage(message.id))} onClose={() => setRewinding(false)} />}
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
      {renderedContent}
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
      {(message.status === 'interrupted' || message.status === 'error') && !settledElsewhere && (
        <MessageState message={message} />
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
          {message.role === 'assistant' && <ReadAloud id={message.id} text={displayContent} />}
          {message.role === 'assistant' && <MessageBookmark message={message} />}
          {message.role === 'assistant' && message.status === 'complete' && <SaveToMemory message={message} />}
          {message.role === 'assistant' && onForkMessage && (
            <button
              type="button"
              className="icon-button message-action-icon fork-message"
              aria-label="Fork thread from here"
              title="Fork thread from here"
              disabled={!canFork || forkBusy}
              onClick={() => onForkMessage(message.id)}
            >
              <GitFork size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {copyError && <small role="alert">Could not access the clipboard. Select the text to copy it.</small>}
    </article>
  );
});

export function MessageState({ message }: { message: Message }) {
  const className = `message-state message-state-${message.status}`;
  const { summary, detail } = friendlyResponseError(message.error
    || (message.status === 'interrupted' ? 'Response stopped before it finished.' : 'The response stopped because of an error.'));
  return <div className={className} role="status">
    <p>{summary}</p>
    {detail && <details><summary>Error details<ChevronRight size={12} aria-hidden="true" /></summary><p>{detail}</p></details>}
  </div>;
}

/** Shown only when neither the message nor its task outcome says how it ended. */
const RUN_OUTCOMES: Record<string, string> = {
  failed: 'This run failed. Check the steps above before trying again.',
  cancelled: 'You stopped this run.',
  paused: 'This run is paused.',
  outcome_unknown: 'This run ended without a recorded result. Check the steps above before trying again.',
};

interface Handoff { agent?: string; messages?: number; included?: number }

/** Earlier messages an agent had not seen went along with this one. */
export function handoffText({ agent = 'The agent', messages = 0, included = messages }: Handoff) {
  const all = `${messages} earlier message${messages === 1 ? '' : 's'}`;
  return included < messages
    ? `${agent} had not seen ${all}. The ${included} that fit went along.`
    : `${agent} had not seen ${all}. ${messages === 1 ? 'It' : 'They'} went along.`;
}

/** Turns are drawn once, so the time follows its setting by itself. */
function TurnTime({ at }: { at: number }) {
  useAppSettings();
  return <time dateTime={new Date(at).toISOString()}>{formatTurnTimestamp(at)}</time>;
}

export const ConversationTurn = memo(function ConversationTurn({ searchHit, findText, messages, events, liveItems, liveTools, run, latest, generating, waiting, status, isFollowing, canAct, canFork, forkBusy, workspacePath, knownFiles, previousUserCreatedAt, onSendPrompt, onOpenCanvas, onOpenFile, onOpenReview, onForkMessage, onResume }: {
  searchHit?: string;
  /** Text being looked for in this turn. Folded work that holds it opens. */
  findText?: string;
  liveItems?: TurnItem[]; liveTools?: Message[];
  /** What the run reports while no row on screen says it. */
  status?: LiveWords;
  isFollowing?: () => boolean;
  messages: Message[]; events: SessionEvent[]; run?: RunRecord | null; latest: boolean; generating: boolean; waiting: boolean; canAct: boolean; canFork: boolean; forkBusy: boolean;
  workspacePath?: string; knownFiles?: ReadonlyMap<string, string>; previousUserCreatedAt?: number;
  onSendPrompt: (text: string) => void; onOpenCanvas: (code: string, language: string) => void;
  onOpenFile?: (path: string, line?: number) => void; onOpenReview?: (turn: import('./TurnReview').TurnReviewData) => void; onForkMessage?: (messageId: string) => void;
  onResume?: (taskId?: string) => void;
}) {
  const evidence = useAnswerEvidence(messages, events);
  const sourceLinks = useMemo(() => answerSourceLinks(evidence.sources), [evidence.sources]);
  const verifications = useStableList(events.filter(event => event.eventType === 'verification'));
  const research = useMemo(() => {
    const claims: HostClaim[] = verifications.flatMap(event => {
      const claims = (event.payload as { claims?: unknown[] })?.claims;
      return Array.isArray(claims) ? claims.slice(0, 100).flatMap(raw => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
        const claim = raw as { claim?: unknown; status?: unknown; sources?: unknown };
        return typeof claim.claim === 'string' && typeof claim.status === 'string' ? [{ claim: claim.claim.slice(0, 4000), verdict: claim.status,
          citations: Array.isArray(claim.sources) ? claim.sources.filter((id): id is string => typeof id === 'string').flatMap(reference => evidence.sources.find(source => source.url === reference)?.ids ?? [reference]).slice(0, 32) : [] }] : [];
      }) : [];
    });
    return { sources: evidence.sources, claims };
  }, [verifications, evidence.sources]);
  const user = messages.find(message => message.role === 'user');
  const turnItems = useMemo(() => liveItems ?? reduceTurnItems(events), [liveItems, events]);
  const turnTools = useMemo(() => liveTools ?? activityTools(events, messages, turnItems, generating), [liveTools, events, messages, turnItems, generating]);
  const workMeta = useMemo(() => computeWorkMeta(turnTools.length, events, run), [turnTools.length, events, run]);
  const settledByMessage = messages.some(message => message.role === 'assistant' && (message.status === 'interrupted' || message.status === 'error'));
  // Work without an answer ends in a line of its own, such as "Stopped after 3s".
  const endSaid = turnTools.length > 0 && workMeta.verb === 'Stopped';
  const renderMessage = useCallback((message: Message, variant?: 'commentary') => (
    <MessageBody
      message={message}
      endSaid={endSaid}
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
  ), [endSaid, sourceLinks, onSendPrompt, onOpenCanvas, onOpenFile, workspacePath, knownFiles, onForkMessage, forkBusy, canAct, canFork]);
  const renderTool = useCallback((message: Message) => <ToolMessage message={message} reveal={message.id === searchHit} />, [searchHit]);
  const userEpochMs = user ? normalizeEpochMs(user.createdAt) : null;
  const showTurnTimestamp = user ? shouldShowTurnTimestamp(user.createdAt, previousUserCreatedAt) : false;
  return <div className="conversation-turn" data-search-turn={searchHit} data-latest={latest}>
    {showTurnTimestamp && user && userEpochMs !== null && (
      <div className="turn-timestamp">
        <TurnTime at={userEpochMs} />
      </div>
    )}
    {user && <MessageBody message={user} onSendPrompt={onSendPrompt} onOpenFile={onOpenFile} workspacePath={workspacePath} knownFiles={knownFiles} canAct={canAct} onForkMessage={onForkMessage} canFork={canFork} forkBusy={forkBusy} />}
    {events.filter(event => event.eventType === 'context_handoff').map(event =>
      <p className="turn-correction" key={event.id}>{handoffText(event.payload as Handoff)}</p>)}
    {events.filter(event => event.eventType === 'turn_steered').map(event => {
      const { content = '', unread } = event.payload as { content?: string; unread?: boolean };
      return <p className="turn-correction" key={event.id}><strong>Correction</strong> {content}{unread && ' (arrived after the answer; the next message includes it)'}</p>;
    })}
    <ResearchContext.Provider value={research}>
      <ActivityRoot.Provider value={workspacePath}>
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
        {fileDetails => <ActivityTimeline searchHit={searchHit} findText={findText}
          turnItems={turnItems}
          turnTools={turnTools}
          fileDetails={fileDetails}
          completed={run?.status === 'completed' || workMeta.outcome?.status === 'complete'}
          events={events}
          messages={messages}
          generating={generating}
          waiting={waiting}
          status={status}
          isFollowing={isFollowing}
          renderMessage={renderMessage}
          renderTool={renderTool}
          workLabel={workMeta.toggleLabel}
          collapseWork
        />}
      </WorkSummary>
      </ActivityRoot.Provider>
    </ResearchContext.Provider>
    {!generating && workspacePath && onOpenFile && <TurnMedia root={workspacePath} messages={messages} tools={turnTools ?? activityTools(events, messages)} onOpenFile={onOpenFile} />}
    {!generating && <AnswerSources messages={messages} events={events} evidence={evidence} />}
    {run && !workMeta.outcome && !settledByMessage && RUN_OUTCOMES[run.status] && <p role="status" className="run-outcome">{RUN_OUTCOMES[run.status]}</p>}
    {!generating && onOpenReview && nativeAvailable && (settledByMessage || run?.status === 'outcome_unknown') &&
      <button type="button" className="secondary turn-review" onClick={() => onOpenReview({ conversationId: messages[0].conversationId, turnId: messages[0].id, files: [] })}>
        Check what changed
      </button>}
  </div>;
});
