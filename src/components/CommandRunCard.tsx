import { friendlyToolError } from '../lib/friendlyError';
import { collectSources, SourceList } from './AnswerSources';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { memo, useState, useEffect, useMemo, useRef } from 'react';
import { ArrowDown, Check, Copy, ChevronRight, AlertCircle, PanelRight, XCircle } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { AccumulatedAnsiParser, type AnsiLine } from '../lib/ansi';
import { useSidebarRouter } from '../lib/sidebarContext';
import { TraceIcon, toolKindOf } from './TraceIcon';
import { pauseHiddenMotion, TerminalCursor } from './ActivityIndicator';
import { CodeBlock } from './CodeBlock';
import type { ChangedFile } from '../lib/toolActivity';
import { changeKind, changeWords, editKind, type ChangeKind } from '../lib/fileChange';
import { formatWorkDuration } from '../lib/workSummary';
import { Disclosure } from './Disclosure';
import { DiffCounts, DiffLines, diffCounts } from './DiffView';

export interface CommandRunCardProps {
  toolName: string;
  command?: string;
  language?: string;
  code?: string;
  cwd?: string;
  environment?: string;
  localServerId?: string;
  status: 'running' | 'completed' | 'failed' | 'interrupted' | 'awaiting_approval';
  lifecycleState?: string;
  decision?: 'allowed' | 'denied' | string;
  isError?: boolean;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  diff?: string | null;
  edits?: ChangedFile[];
  /** What the edit did, when its result recorded it. */
  change?: ChangeKind;
  durationMs?: number;
  error?: string | null;
  errorCode?: string;
  resultStatus?: string;
  envelopeStatus?: string;
  resultPath?: string;
  structuredResult?: string | null;
  diagnosticResult?: Record<string, unknown> | null;
  arguments?: Record<string, unknown>;
  artifactId?: string | null;
  originalBytes?: number | null;
  authorization?: string;
  reveal?: boolean;
  onInspect?: (open: boolean) => void;
  onStopProcess?: () => void;
}

type ResultView = 'terminal' | 'diff' | 'code' | 'raw' | 'result' | 'command';

const localToolLabels = new Map([
  ['artifact_read', 'Saved output'],
  ['outline', 'File outline'],
  ['process_poll', 'Process output'],
  ['process_write', 'Process input'],
  ['project_inspect', 'Project overview'],
  ['development_guide', 'Development guide'],
  ['check_run', 'Run checks'],
  ['check_report', 'Check report'],
  ['verification_run', 'Run verification'],
  ['verification_report', 'Verification report'],
]);

/** Built-in tools read as actions, not as function names: git_diff → Git diff. */
function localToolLabel(name: string) {
  const known = localToolLabels.get(name);
  if (known || !/^[a-z]+(?:_[a-z]+)+$/.test(name)) return known;
  const words = name.replace(/^workspace_/, '').replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function parseJson(value?: string | null): unknown {
  if (!value) return null;
  try { return JSON.parse(value); } catch { return null; }
}

function objectRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Normalize CLI argument aliases without stringifying unknown values. */
function textArg(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
    if (Array.isArray(value) && value.length && value.every(entry => typeof entry === 'string')) return value.join(' · ');
  }
}

/** A closed inspector retains its last snapshot without parsing incoming chunks. */
function useTerminalLines(output: string, visible: boolean) {
  const [parser] = useState(() => new AccumulatedAnsiParser());
  const snapshot = useRef<AnsiLine[]>([]);
  if (visible) snapshot.current = parser.update(output);
  return snapshot.current;
}

/** One terminal channel (stdout or stderr) with its own gutter and fold. */
const OutputChannel = memo(function OutputChannel({ name, lines, live, following, pageEnd, setPageEnd }: {
  name?: 'stdout' | 'stderr'; lines: AnsiLine[]; live: boolean; following: boolean;
  pageEnd?: number; setPageEnd: (end?: number) => void;
}) {
  const [folded, setFolded] = useState(true);
  const foldable = lines.length > 30;
  const expandedCap = 2000;
  const tail = useRef(0);
  const hasStreamed = useRef(live);
  if (live) hasStreamed.current = true;
  if (following || !tail.current) tail.current = lines.length;
  // Retain a fixed source window while browsing older logs. A new chunk
  // cannot shift the text under the cursor, even beyond the expansion cap.
  const end = Math.min(lines.length, pageEnd ?? tail.current);
  const offset = folded ? hasStreamed.current ? Math.max(0, end - 30) : 0 : Math.max(0, end - expandedCap);
  const visible = lines.slice(offset, folded ? offset + 30 : end);
  return (
    <div className={name ? `output-channel channel-${name}` : 'output-channel'}>
      {name && <p className="channel-label">{name}</p>}
      <div className="terminal-lines" role="region" aria-label={name ? `${name} output` : 'Command output'} tabIndex={0}>
        {visible.map((line, idx) => (
          <div key={offset + idx} className="terminal-line">
            <span className="terminal-gutter">{offset + idx + 1}</span>
            <span className="terminal-content">
              {line.spans.map((span, spanIdx) => (
                <span
                  key={spanIdx}
                  style={{
                    color: span.dim ? 'var(--secondary)' : span.color,
                    fontWeight: span.bold ? 600 : 'normal',
                    fontStyle: span.italic ? 'italic' : 'normal',
                    textDecoration: span.underline ? 'underline' : 'none',
                    opacity: 1,
                  }}
                >
                  {span.text}
                </span>
              ))}
              {live && following && name !== 'stdout' && idx === visible.length - 1 && <TerminalCursor />}
            </span>
          </div>
        ))}
      </div>
      {foldable && (
        <div className="terminal-folding-bar">
          <button type="button" className="fold-toggle-btn" onClick={() => { setFolded(previous => !previous); setPageEnd(undefined); }}>
            {folded ? `Show all ${lines.length} lines` : 'Show fewer lines'}
          </button>
          {!folded && lines.length > expandedCap && <div className="terminal-pages">
            <button type="button" className="icon-action-btn" disabled={!offset} onClick={() => setPageEnd(offset)}>Earlier lines</button>
            <span>{end === lines.length ? `Showing the last ${expandedCap} of ${lines.length} lines` : `Lines ${offset + 1}–${end} of ${lines.length}`}</span>
            <button type="button" className="icon-action-btn" disabled={end === lines.length} onClick={() => setPageEnd(end + expandedCap >= lines.length ? undefined : end + expandedCap)}>Later lines</button>
          </div>}
        </div>
      )}
    </div>
  );
});

export function CommandRunCard({
  toolName,
  command: recordedCommand,
  language,
  code,
  cwd,
  environment = 'Local',
  localServerId,
  status,
  decision,
  lifecycleState,
  isError,
  exitCode,
  stdout = '',
  stderr = '',
  diff,
  durationMs,
  error: recordedError,
  errorCode,
  resultStatus,
  envelopeStatus,
  resultPath,
  structuredResult,
  edits,
  change: recordedChange,
  diagnosticResult,
  arguments: args,
  artifactId,
  originalBytes,
  authorization,
  onInspect, reveal,
  onStopProcess,
}: CommandRunCardProps) {
  const error = recordedError && friendlyToolError(recordedError);
  const [selectedView, setSelectedView] = useState<ResultView>();
  const { copied, copyError, copyText } = useCopyFeedback();
  const sidebar = useSidebarRouter();
  const [expanded, setExpanded] = useState(status === 'awaiting_approval');
  const [inspected, setInspected] = useState(status === 'awaiting_approval');
  useEffect(() => {
    if (reveal) { setExpanded(true); setInspected(true); }
  }, [reveal]);
  const [inspectedMetadata, setInspectedMetadata] = useState(false);
  const [artifactContent, setArtifactContent] = useState<string | null>(null);
  const [loadingArtifact, setLoadingArtifact] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [scrolledUp, setScrolledUp] = useState(false);
  const streamed = useRef(false);
  const [stdoutEnd, setStdoutEnd] = useState<number>();
  const [stderrEnd, setStderrEnd] = useState<number>();
  const following = !scrolledUp && stdoutEnd === undefined && stderrEnd === undefined;
  // A card opened while running stays open after it completes, so the output
  // the user watched is still there. Only a pending decision opens on its own;
  // a failure states its reason on the row instead of expanding the log.
  useEffect(() => {
    if (status === 'awaiting_approval') { setExpanded(true); setInspected(true); }
  }, [status]);

  const command = recordedCommand || (typeof args?.CommandLine === 'string' ? args.CommandLine : undefined);
  const paths = edits?.length ? edits.map(edit => edit.path) : Array.isArray(args?.changes) ? args.changes.flatMap(change => typeof change?.path === 'string' ? [change.path] : []) : [];
  const path = textArg(args?.path, args?.file_path, args?.AbsolutePath, args?.TargetFile, args?.DirectoryPath, resultPath, paths[0]);
  const startLine = args?.StartLine ?? args?.startLine ?? args?.start;
  const endLine = args?.EndLine ?? args?.endLine ?? args?.end;
  const lineRange = typeof startLine === 'number' && typeof endLine === 'number' ? `${startLine}–${endLine}` : undefined;
  const category = toolKindOf(toolName, { ...args, ...(command ? { command } : {}), ...(code ? { code } : {}) }, diff ? { diff } : { changes: edits });
  const change = category === 'edit' ? recordedChange ?? editKind(toolName, args, edits) : undefined;
  const destination = change === 'move' || change === 'copy' ? textArg(args?.destination) : undefined;
  const counts = useMemo(() => {
    // Moving a file is recorded as every line removed and added again.
    if (change === 'move' || change === 'copy') return null;
    if (diff) return diffCounts(diff);
    const totals = { added: 0, removed: 0 };
    for (const edit of edits ?? []) {
      if (!edit.diff) continue;
      const file = diffCounts(edit.diff);
      totals.added += file.added;
      totals.removed += file.removed;
    }
    return totals.added || totals.removed ? totals : null;
  }, [change, diff, edits]);
  const summaryTitle = textArg(args?.toolSummary, args?.taskName, args?.prompt, args?.Prompt, args?.Description, args?.description, args?.toolAction);

  const isWeb = category === 'web';
  const isEdit = category === 'edit';
  const isSearch = isWeb || category === 'search' || category === 'folder';
  const isRead = category === 'read';
  const isTask = category === 'task';
  const isCommand = category === 'command';
  const isDirectory = category === 'folder' && toolName !== 'project_inspect';

  const action = objectRecord(args?.action);
  const webOpen = ['WebFetch', 'web_open', 'visit', 'web_fetch_url', 'web_fetch', 'read_url_content', 'view_content_chunk'].includes(toolName)
    || action?.type === 'openPage' || args?.acpKind === 'fetch';

  const running = status === 'running';
  let displayVerb = running ? 'Running tool' : 'Tool';
  const unsettled = status === 'awaiting_approval' || status === 'failed' || status === 'interrupted';
  if (isWeb) {
    displayVerb = unsettled ? 'Browse' : status === 'running' ? 'Browsing' : webOpen ? 'Opened' : toolName === 'web_find' ? 'Found' : 'Searched the web';
  } else if (change) displayVerb = changeWords(change)[unsettled ? 'ask' : running ? 'live' : 'done'];
  else if (category === 'image') displayVerb = unsettled ? 'View image' : running ? 'Viewing image' : 'Viewed image';
  else if (isRead) displayVerb = status === 'running' ? 'Reading file' : 'Read file';
  else if (toolName === 'project_inspect') displayVerb = unsettled ? 'Inspect project' : running ? 'Inspecting project' : 'Inspected project';
  else if (isDirectory) displayVerb = unsettled ? 'List directory' : status === 'running' ? 'Listing directory' : 'Listed directory';
  else if (isSearch) displayVerb = unsettled ? 'Search files' : status === 'running' ? 'Searching files' : 'Searched files';
  else if (isTask) {
    const action = typeof args?.Action === 'string' ? args.Action : '';
    displayVerb = running ? 'Checking task' : action === 'status' || action === 'check' || !action ? 'Checked task' : 'Task';
  } else if (isCommand) {
    displayVerb = status === 'running' ? 'Running' : unsettled ? 'Run' : 'Ran';
  }

  const searchResult = useMemo(() => isSearch ? parseJson(structuredResult) ?? (isWeb ? parseJson(stdout) : null) : null,
    [isSearch, isWeb, stdout, structuredResult]);
  const resultObject = objectRecord(searchResult);
  const searchQuery = textArg(args?.Query, args?.query, args?.question, args?.Pattern, args?.pattern, args?.url, args?.Url, args?.term, action?.query, action?.queries, action?.url, resultObject?.query);
  const taskTitle = summaryTitle ?? textArg(args?.command, args?.CommandLine, args?.TaskId);
  const mcpTitle = toolName === 'mcpToolCall' && typeof args?.tool === 'string'
    ? [textArg(args.server), args.tool].filter(Boolean).join(' · ') : undefined;
  const localLabel = environment === 'Local' && !localServerId && ['tool', 'command', 'folder'].includes(category) ? localToolLabel(toolName) : undefined;
  const toolTitle = localLabel ?? `${environment} · ${toolName}`;
  const commandTitle = summaryTitle || toolTitle;

  const displayTitle = isTask
    ? (taskTitle || 'Task')
    : isSearch
    ? (isDirectory ? path || searchQuery || '.' : searchQuery || path || toolTitle)
    : isCommand
    ? commandTitle
    : path && destination ? `${path} → ${destination}`
    : isEdit && paths.length > 1 ? `${paths.length} files`
    : (path || mcpTitle || toolTitle);

  const webSources = useMemo(() => isWeb && resultObject ? collectSources([resultObject]) : [], [isWeb, resultObject]);
  const webAnswer = isWeb && resultObject && typeof resultObject.answer === 'string' ? resultObject.answer.trim() : '';
  const searchEntries: unknown[] | undefined = [resultObject?.matches, resultObject?.results, resultObject?.entries, searchResult].find(Array.isArray);
  const partialSearch = Boolean(resultObject?.hasMore || resultObject?.incomplete || resultObject?.truncated);
  const searchResultCount = isWeb && (resultObject?.sources || webSources.length) ? webSources.length
    : (partialSearch ? searchEntries?.length : undefined) ??
      [args?.resultCount, args?.totalResults, resultObject?.totalResults, searchEntries?.length].find(
        (value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0,
      );
  const searchTargets = isWeb ? webSources.slice(0, 2).map(source => source.title || new URL(source.url).hostname)
    : searchEntries?.slice(0, 3).flatMap(entry => {
      if (typeof entry === 'string') return [entry];
      const match = objectRecord(entry);
      if (typeof match?.path === 'string') return [typeof match.line === 'number' ? `${match.path}:${match.line}` : match.path];
      return typeof match?.name === 'string' ? [match.name] : [];
    }) ?? [];

  const operation = isCommand && command ? (language === 'powershell' || toolName === 'PowerShell' ? 'PowerShell' : 'Bash')
    : mcpTitle ? 'MCP'
    : localLabel ?? (isWeb ? webOpen ? 'WebOpen' : 'WebSearch'
      : isRead ? 'Read' : isEdit ? 'Update' : isDirectory ? 'List' : isSearch ? 'Search' : isCommand ? 'Terminal' : toolName);
  const target = isCommand && command ? command
    : displayTitle === operation ? ''
    : displayTitle === toolTitle && operation === toolName ? environment : displayTitle;
  const actionLabel = isCommand && command ? null
    : isEdit || isRead || isSearch || category === 'image' ? displayVerb
    : operation;
  const accessibleTarget = category === 'tool' && operation === toolName ? `${operation}${target ? ` ${target}` : ''}` : target || operation;

  const targetName = isEdit && status === 'completed' && path === target ? fileName(target) : target;
  const preview = targetName.length > 512 ? targetName.slice(0, 512) + '…' : targetName;
  const hasOutput = Boolean(stdout || stderr);
  const hasShell = isCommand && command && status === 'completed' && exitCode === 0 && !isError;
  const hasEdits = Boolean(edits?.length);
  const views: { id: ResultView; label: string }[] = [];
  if (hasOutput || hasShell) views.push({ id: 'terminal', label: isCommand && command ? 'Shell' : 'Output' });
  if (structuredResult) views.push({ id: 'result', label: 'Result' });
  if (diff || hasEdits) views.push({ id: 'diff', label: 'Diff' });
  if (code) views.push({ id: 'code', label: 'Code' });
  if (command) views.push({ id: 'command', label: 'Command' });
  if (args && Object.keys(args).length > 0) views.push({ id: 'raw', label: 'Parameters' });
  const preferredView = diff || hasEdits ? 'diff' : hasShell && !hasOutput ? 'terminal' : structuredResult ? 'result' : views[0]?.id;
  const activeTab = views.some(view => view.id === selectedView) ? selectedView : preferredView;
  const duration = formatDuration(durationMs);
  const hasMetadata = Boolean(environment !== 'Local' || localServerId || authorization || cwd || resultStatus || envelopeStatus || errorCode || localLabel || diagnosticResult);
  const hasResultDetails = views.length > 0 || Boolean(artifactId);
  const hasDetails = Boolean(onStopProcess) || hasResultDetails || hasMetadata || Boolean(error || (path && path !== displayTitle) || webAnswer || webSources.length);
  const detailsOpen = expanded && hasDetails;
  // Channels parse independently so ANSI state never bleeds across streams.
  const terminalVisible = detailsOpen && activeTab === 'terminal';
  const stdoutLines = useTerminalLines(stdout, terminalVisible);
  const stderrLines = useTerminalLines(stderr, terminalVisible);

  useEffect(() => {
    if (running && terminalVisible) streamed.current = true;
    if (viewportRef.current && following && terminalVisible && streamed.current) {
      viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
    }
  }, [stdout, stderr, running, following, terminalVisible]);

  const handleScroll = () => {
    if (!viewportRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = viewportRef.current;
    setScrolledUp(scrollHeight - scrollTop - clientHeight > 40);
  };

  const jumpToLatest = () => {
    if (!viewportRef.current) return;
    streamed.current = true;
    viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
    setScrolledUp(false);
    setStdoutEnd(undefined);
    setStderrEnd(undefined);
  };

  const inspectArtifact = async () => {
    if (!artifactId || artifactContent !== null || loadingArtifact) return;
    setLoadingArtifact(true);
    try {
      const art = await api.getArtifact(artifactId);
      setArtifactContent(art ? art.content : 'Artifact not found.');
    } catch (e) {
      setArtifactContent(`Could not load artifact: ${errorMessage(e)}`);
    } finally {
      setLoadingArtifact(false);
    }
  };

  function formatDuration(ms?: number) {
    if (ms === undefined || ms === null || !Number.isFinite(ms) || ms < 0) return null;
    if (ms < 1000) return `${Math.round(ms)}ms`;
    return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : formatWorkDuration(ms);
  }

  const renderStatusBadge = () => {
    if (running) return null;
    if (status === 'awaiting_approval') return <span className="status-badge awaiting" data-testid="status-awaiting">Awaiting approval</span>;
    if (decision === 'denied') return <span className="status-badge failure" data-testid="status-denied"><XCircle size={12} />Denied</span>;
    if (status === 'interrupted' || lifecycleState === 'stopped' || lifecycleState === 'unknown') {
      const label = lifecycleState === 'stopped' ? 'Stopped' : lifecycleState === 'unknown' ? 'Process outcome unknown' : 'Stopped · outcome unknown';
      return <span className="status-badge interrupted" data-testid="status-interrupted"><AlertCircle size={12} />{label}</span>;
    }
    if (status === 'failed' || isError || (exitCode != null && exitCode !== 0)) {
      return <span className="status-badge failure" data-testid="status-failed">
        <AlertCircle size={12} />
        {lifecycleState === 'timed_out' || errorCode === 'timeout' ? 'Timed out' : 'Failed'}
        {exitCode != null && <span data-testid={`status-exit-${exitCode}`}><span aria-hidden="true"> · </span>Exit {exitCode}</span>}
      </span>;
    }
    return <span className="status-badge success" data-testid={exitCode === 0 ? 'status-exit-0' : 'status-finished'}>
      <Check size={14} className="activity-check" aria-hidden="true" />
      {exitCode === 0 ? <span className="exit-text">Exit 0</span> : <span className="finished-text">Finished</span>}
    </span>;
  };

  const hasWebSummary = isWeb && Boolean(webAnswer || webSources.length);
  const ResultDetails = hasWebSummary ? 'details' : 'div';
  const searchSummary = isSearch && status === 'completed' && searchResultCount !== undefined
    ? `${searchResultCount} ${searchResultCount === 1 ? 'result' : 'results'}${partialSearch ? ' shown' : ''}` : null;
  return <>
    <Disclosure
      className={`command-run-card ${status} tool-record`}
      data-testid="command-run-card"
      data-kind={category}
      open={detailsOpen}
      onOpenChange={open => {
        if (!hasDetails) return;
        setInspected(true);
        setExpanded(open);
        onInspect?.(open);
      }}
    >
      {/* Title Bar */}
      <summary className="card-header" aria-label={`${displayVerb} ${accessibleTarget}`}>
        <div className="header-left">
          <TraceIcon kind={category} size={17} live={running && isCommand} />
          <span ref={running ? pauseHiddenMotion : undefined}
            className={running ? 'activity-entry-label activity-sweep' : 'activity-entry-label'}
            role={running ? 'status' : undefined} data-testid={running ? 'status-running' : undefined}>
            {actionLabel && <strong className="activity-kind">{actionLabel}</strong>}
            {target && <>{actionLabel && ' '}<span className="tool-target"><code className={command ? 'command-preview' : 'cmd-title'} title={target}>{preview}</code></span></>}
          </span>
        </div>

        <div className="header-right">
          {lineRange && <span className="trace-line-range">#L{lineRange}</span>}
          {counts && <DiffCounts {...counts} />}
          {renderStatusBadge()}
          {duration && (
            <span className="duration-pill" title="Execution duration">
              {duration}
            </span>
          )}
          {command && <button type="button" className="icon-action-btn command-copy"
            aria-label={copied === 'command' ? 'Command copied' : 'Copy command'}
            title="Copy command" onClick={event => { event.preventDefault(); event.stopPropagation(); void copyText('command', command); }}>
            {copied === 'command' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          </button>}
        </div>

        {hasDetails && <ChevronRight size={14} className="trace-chevron" aria-hidden="true" />}
        {status === 'failed' && error && !detailsOpen && error !== `Exited with code ${exitCode}.` && <span className="activity-reason">{error.split('\n', 1)[0]}</span>}
      </summary>

      {hasDetails && (detailsOpen || inspected) && <div className="card-body">
        {running && onStopProcess && <button type="button" className="icon-action-btn stop-tool" onClick={onStopProcess}>Stop process</button>}
        {searchSummary && <div className="activity-excerpt">
          <p className="transcript-branch">{searchSummary}</p>
          {searchTargets.length > 0 && <ul className="search-excerpt" aria-label="Result excerpt">
            {searchTargets.map((target, index) => {
              const label = target.length > 240 ? `${target.slice(0, 240)}…` : target;
              return <li key={index}>{isWeb ? label : <code>{label}</code>}</li>;
            })}
          </ul>}
        </div>}
        {error && <p className="tool-error" role="alert"><AlertCircle size={15} aria-hidden="true" /><span>{error}</span></p>}
        {path && path !== displayTitle && <p className="muted">{path}</p>}
        {hasWebSummary && (
          <div className="web-result-summary">
            {webAnswer && <p className="web-answer-excerpt">{webAnswer.length > 280 ? `${webAnswer.slice(0, 280).trim()}…` : webAnswer}</p>}
            {webSources.length > 0 && <SourceList sources={webSources} />}
          </div>
        )}

        {hasResultDetails && <ResultDetails className={hasWebSummary ? 'web-technical-details' : 'tool-output-details'}>
          {hasWebSummary && <summary>Technical result</summary>}
          {views.length > 0 && <div className="terminal-actions-bar">
            <div className="tab-group" role="group" aria-label="Result view">
              {views.map(({ id, label }) => (
                <button key={id} type="button" aria-pressed={activeTab === id}
                  className={`tab-btn ${activeTab === id ? 'active' : ''}`}
                  onClick={() => setSelectedView(id)}>
                  {label}
                </button>
              ))}
            </div>

            <div className="action-buttons">
              {activeTab === 'terminal' && hasOutput && (
                <button
                  type="button"
                  className="icon-action-btn"
                  onClick={() => void copyText('output', [stdout, stderr].filter(Boolean).join('\n'))}
                  title="Copy terminal output"
                >
                  {copied === 'output' ? <Check size={13} className="text-success" /> : <Copy size={13} />}
                  <span>{copied === 'output' ? 'Copied' : 'Copy'}</span>
                </button>
              )}
            </div>
          </div>}

          {activeTab === 'terminal' && (
            <div
              className="terminal-viewport"
              ref={viewportRef}
              onScroll={handleScroll}
              data-testid="terminal-viewport"
            >
              {isCommand && command && <div className="shell-prompt"><span aria-hidden="true">$</span><code>{command}</code></div>}
              {!hasOutput && hasShell && <div className="shell-empty">No output</div>}
              {stdoutLines.length > 0 && <OutputChannel name={stderrLines.length ? 'stdout' : undefined} lines={stdoutLines} live={running} following={following} pageEnd={stdoutEnd} setPageEnd={setStdoutEnd} />}
              {stderrLines.length > 0 && <OutputChannel name="stderr" lines={stderrLines} live={running} following={following} pageEnd={stderrEnd} setPageEnd={setStderrEnd} />}
              {!following && hasOutput && (
                <button type="button" className="terminal-latest" onClick={jumpToLatest} aria-label="Jump to latest output">
                  <ArrowDown size={12} /> Latest
                </button>
              )}
            </div>
          )}

          {activeTab === 'terminal' && isCommand && exitCode != null && !running &&
            <div className="shell-exit">{hasShell ? <span title="Exit code 0"><Check size={14} aria-hidden="true" /> Success</span> : <>Exit code {exitCode}</>}</div>}

          {activeTab === 'result' && structuredResult && (
            <div className="code-view" data-testid="result-viewport">
              <CodeBlock
                code={structuredResult}
                language="json"
                ariaLabel="Structured result"
                actions={sidebar ? (
                  <button
                    type="button"
                    className="code-block-copy-btn"
                    aria-label="Open result in sidebar"
                    title="Open in right sidebar"
                    onClick={() => sidebar.openDocument({
                      kind: 'document',
                      title: `${displayTitle || toolName} result.json`,
                      content: structuredResult,
                      language: 'json',
                    })}
                  >
                    <PanelRight size={12} />
                    <span>Sidebar</span>
                  </button>
                ) : undefined}
              />
            </div>
          )}

          {activeTab === 'diff' && hasEdits && <div className="patch-edits">
            {edits?.map((edit, index) => <PatchEdit key={index} edit={edit} initiallyOpen={edits.length === 1} />)}
          </div>}
          {activeTab === 'diff' && !hasEdits && diff && (
            <div className="diff-viewport" data-testid="diff-viewport">
              {sidebar && (
                <div className="diff-sidebar-action">
                  <button
                    type="button"
                    className="code-block-copy-btn"
                    aria-label="Open diff in sidebar"
                    title="Open in right sidebar"
                    onClick={() => sidebar.openDocument({
                      kind: 'document',
                      title: path ? `${path.split(/[\\/]/).pop()}.diff` : `${toolName}.diff`,
                      content: diff,
                      path: path ? `${path}.diff` : undefined,
                      language: 'diff',
                    })}
                  >
                    <PanelRight size={12} />
                    <span>Open in sidebar</span>
                  </button>
                </div>
              )}
              <DiffLines diff={diff} path={path} />
            </div>
          )}

          {activeTab === 'command' && command && (
            <div className="code-view">
              <CodeBlock
                code={command}
                language={language || 'bash'}
                defaultWrap
                ariaLabel="Shell command"
                actions={sidebar ? (
                  <button
                    type="button"
                    className="code-block-copy-btn"
                    aria-label="Open command in sidebar"
                    title="Open in right sidebar"
                    onClick={() => sidebar.openDocument({
                      kind: 'document',
                      title: 'command.sh',
                      content: command,
                      language: language || 'bash',
                    })}
                  >
                    <PanelRight size={12} />
                    <span>Sidebar</span>
                  </button>
                ) : undefined}
              />
            </div>
          )}

          {activeTab === 'code' && code && (
            <div className="code-view" data-testid="code-viewport">
              <CodeBlock
                code={code}
                language={language}
                ariaLabel={`${language ?? 'code'} input`}
                actions={sidebar ? (
                  <button
                    type="button"
                    className="code-block-copy-btn"
                    aria-label="Open code in sidebar"
                    title="Open in right sidebar"
                    onClick={() => sidebar.openDocument({
                      kind: 'document',
                      title: language ? `${toolName}.${language}` : `${toolName} code`,
                      content: code,
                      language: language ?? null,
                    })}
                  >
                    <PanelRight size={12} />
                    <span>Sidebar</span>
                  </button>
                ) : undefined}
              />
            </div>
          )}

          {activeTab === 'raw' && args && (
            <div className="raw-viewport">
              <dl className="param-list">
                {Object.entries(args).map(([key, value]) => (
                  <div key={key} className="param-row">
                    <dt className="param-key">{key}</dt>
                    <dd className="param-value">
                      {value !== null && typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value)}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          )}

          {artifactId && (
            <div className="tool-artifact-box artifact-bar">
              <div className="tool-artifact-header artifact-info">
                <span>Full result captured in artifact: <code>{artifactId}</code></span>
                {typeof originalBytes === 'number' && (
                  <small>({(originalBytes / 1024).toFixed(1)} KB)</small>
                )}
                <button
                  type="button"
                  className="secondary text-btn artifact-inspect-btn"
                  onClick={() => void inspectArtifact()}
                  disabled={loadingArtifact}
                >
                  {loadingArtifact ? 'Loading…' : artifactContent !== null ? 'Loaded' : 'Inspect artifact'}
                </button>
              </div>
              {artifactContent !== null && (
                <pre className="tool-artifact-preview artifact-preview">{artifactContent}</pre>
              )}
            </div>
          )}
        </ResultDetails>}
        {hasMetadata && <details className="tool-metadata" onToggle={event => {
          if (event.currentTarget.open) setInspectedMetadata(true);
        }}>
          <summary><ChevronRight size={13} aria-hidden="true" />Execution details</summary>
          <div className="tool-meta">
            {!localServerId && environment !== 'Local' && <span>Source <code className="tool-meta-value">{environment}</code></span>}
            {localLabel && <span>Tool <code className="tool-meta-value">{toolName}</code></span>}
            {localServerId && <span>Local server <code className="tool-meta-value">{localServerId}</code></span>}
            {cwd && <span>Working directory <code className="tool-meta-value">{cwd}</code></span>}
            {authorization && <span>Authorization: {authorization}</span>}
            {(resultStatus || envelopeStatus) && <span data-testid="result-status">
              {resultStatus ? `Result: ${resultStatus}${envelopeStatus ? ` · ${envelopeStatus}` : ''}` : `Status: ${envelopeStatus}`}
            </span>}
            {errorCode && <span>Error code <code className="tool-meta-value">{errorCode}</code></span>}
          </div>
          {inspectedMetadata && diagnosticResult && <div className="code-view">
            <CodeBlock code={JSON.stringify(diagnosticResult, null, 2)} language="json" ariaLabel="Raw tool result" />
          </div>}
        </details>}
      </div>}
    </Disclosure>
    {copyError && <p role="alert" className="code-block-copy-error">Could not copy. Select the text and copy it manually.</p>}
  </>;
}

const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

function PatchEdit({ edit, initiallyOpen }: { edit: ChangedFile; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const counts = useMemo(() => edit.diff && diffCounts(edit.diff), [edit.diff]);
  const path = edit.destination || edit.path;
  const [inspected, setInspected] = useState(initiallyOpen);
  return <Disclosure open={open} onOpenChange={next => { setOpen(next); setInspected(true); }}>
    <summary>
      <TraceIcon kind="edit" size={16} />
      <span>{changeWords(changeKind(edit)).done} <span className="patch-name" title={path}>{fileName(path)}</span></span>
      {counts && <DiffCounts {...counts} />}
      <ChevronRight size={14} className="trace-chevron" aria-hidden="true" />
    </summary>
    {(open || inspected) && <div className="diff-viewport">{edit.diff ? <DiffLines diff={edit.diff} path={path} /> : <p>{path} · No line changes were recorded.</p>}</div>}
  </Disclosure>;
}
