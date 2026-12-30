import { friendlyToolError, shortToolError } from '../lib/friendlyError';
import { collectSources, SourceList } from './AnswerSources';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { memo, useContext, useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { ArrowDown, Check, Columns2, Copy, ChevronRight, AlertCircle, PanelRight, Square } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { AccumulatedAnsiParser, type AnsiLine } from '../lib/ansi';
import { useSidebarRouter } from '../lib/sidebarContext';
import { TraceIcon } from './TraceIcon';
import { ActivityRow } from './ActivityRow';
import { TerminalCursor } from './ActivityIndicator';
import { CodeBlock } from './CodeBlock';
import type { ChangedFile } from '../lib/toolActivity';
import { changeKind, changeWords, type ChangeKind } from '../lib/fileChange';
import { formatWorkDuration } from '../lib/workSummary';
import { ActivityRoot } from '../lib/activityRoot';
import { describeTool, relativePath } from '../lib/toolWords';
import { resultAmount, resultEntries } from '../lib/toolResult';
import { displayCommand } from '../lib/shellCommand';
import { proposedChange } from '../lib/approvalPreview';
import { registryLanguageFromPath as languageFromPath } from '../lib/fileRegistry';
import { EntryList, readEntry } from './ToolResultViews';
import { Parameters } from './Parameters';
import { useElapsed } from '../hooks/useElapsed';
import { Disclosure } from './Disclosure';
import { DiffCounts, DiffLines, diffCounts } from './DiffView';

export interface CommandRunCardProps {
  toolName: string;
  command?: string;
  language?: string;
  code?: string;
  cwd?: string;
  environment?: string;
  /** The connector that owns the tool, when it is not one of LM Code's own. */
  connector?: string;
  localServerId?: string;
  /** The model is still writing this call, or stopped before it was complete. */
  draft?: boolean;
  /** Lines of a file written so far. */
  lines?: number;
  /** The command, code or file text the model has written so far. */
  written?: string;
  startedAt?: number;
  /** What the result says in plain form. The recorded data moves below it. */
  summary?: ReactNode;
  /** What the reader should know about the result, such as that it was cut. */
  note?: string;
  /** What the agent itself called this step. */
  reportedAs?: string;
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

type ResultView = 'change' | 'terminal' | 'diff' | 'code' | 'raw' | 'result' | 'command';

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
  connector,
  localServerId,
  draft = false,
  lines = 0,
  written,
  startedAt,
  summary,
  note,
  reportedAs,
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
  const [split, setSplit] = useState(false);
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
  const openedForDecision = useRef(status === 'awaiting_approval');
  useEffect(() => {
    if (status === 'awaiting_approval') { openedForDecision.current = true; setExpanded(true); setInspected(true); }
    // What the app opened to be decided on, it closes once that is done.
    else if (openedForDecision.current) { openedForDecision.current = false; setExpanded(false); }
  }, [status]);

  const root = useContext(ActivityRoot);
  const command = recordedCommand || (typeof args?.CommandLine === 'string' ? args.CommandLine : undefined);
  const path = textArg(args?.path, args?.file_path, args?.AbsolutePath, args?.TargetFile, args?.DirectoryPath, resultPath, edits?.[0]?.path);
  const startLine = args?.StartLine ?? args?.startLine ?? args?.start;
  const endLine = args?.EndLine ?? args?.endLine ?? args?.end;
  const lineRange = typeof startLine === 'number' && typeof endLine === 'number' ? `${startLine}–${endLine}` : undefined;
  const words = useMemo(() => {
    const changes = edits ?? (diff && path ? [{ path, kind: recordedChange ?? 'edit', diff }] : []);
    const described = describeTool(toolName, { ...(path && { path }), ...args, ...(command && { command }), ...(code && { code }) }, { root, changes, connector });
    // A recorded diff makes any tool an edit, whatever it is called.
    return recordedChange && described.kind === 'edit' ? { ...described, ...changeWords(recordedChange) } : described;
  }, [toolName, args, command, code, path, diff, edits, recordedChange, root, connector]);
  const category = words.kind;
  const counts = useMemo(() => {
    // Moving a file is recorded as every line removed and added again.
    if (['Moved', 'Copied'].includes(words.done)) return null;
    if (diff) return diffCounts(diff);
    const totals = { added: 0, removed: 0 };
    for (const edit of edits ?? []) {
      if (!edit.diff) continue;
      const file = diffCounts(edit.diff);
      totals.added += file.added;
      totals.removed += file.removed;
    }
    return totals.added || totals.removed ? totals : null;
  }, [words.done, diff, edits]);

  const isWeb = category === 'web';
  const isSearch = isWeb || category === 'search' || category === 'folder';
  const running = status === 'running';
  const unfinished = running || draft;
  // Until a step has succeeded, its row says what was asked, not what was done.
  const phase = running ? 'live' : status === 'completed' ? 'done' : 'ask';
  const verb = words[phase];
  const spoken = verb || (words.mono ? { live: 'Running', ask: 'Run', done: 'Ran' }[phase] : '');
  const elapsed = useElapsed(running && !draft, startedAt);

  const searchResult = useMemo(() => isSearch ? parseJson(structuredResult) ?? (isWeb ? parseJson(stdout) : null) : null,
    [isSearch, isWeb, stdout, structuredResult]);
  const resultObject = objectRecord(searchResult);
  const webSources = useMemo(() => isWeb && resultObject ? collectSources([resultObject]) : [], [isWeb, resultObject]);
  const webAnswer = isWeb && resultObject && typeof resultObject.answer === 'string' ? resultObject.answer.trim() : '';
  const searchEntries = Array.isArray(searchResult) ? searchResult : resultObject ? resultEntries(resultObject) : undefined;
  const amount = useMemo(() => status !== 'completed' ? undefined
    : resultAmount(toolName, words, Array.isArray(searchResult) ? { results: searchResult } : resultObject ?? objectRecord(parseJson(structuredResult)), args, webSources.length),
  [status, toolName, words, searchResult, resultObject, structuredResult, args, webSources]);
  const entries = isWeb || status !== 'completed' ? [] : searchEntries?.flatMap(entry => readEntry(entry) ?? []) ?? [];

  // The text itself is ahead of the count that is reported now and then.
  const soFar = category === 'edit' && lines > 0 && written ? Math.max(lines, written.split('\n').length - 1) : lines;
  const hasOutput = Boolean(stdout || stderr);
  const typed = command ?? (draft && category === 'command' ? written : undefined);
  const hasShell = Boolean(typed) && (unfinished || status === 'completed' && exitCode === 0 && !isError);
  const hasEdits = Boolean(edits?.length);
  // Before there is a result, the request is what there is to see.
  const proposal = useMemo(() => unfinished && expanded && category === 'edit' && !diff && !hasEdits
    ? proposedChange({ ...(path && { path }), ...args }, root) : undefined, [unfinished, expanded, category, diff, hasEdits, path, args, root]);
  const writing = unfinished && !diff && !hasEdits && category !== 'command' && !proposal?.diffs.length ? proposal?.content ?? written : undefined;
  const views: { id: ResultView; label: string }[] = [];
  if (proposal || writing) views.push({ id: 'change', label: category === 'edit' ? 'Change' : 'Request' });
  if (hasOutput || hasShell) views.push({ id: 'terminal', label: command ? 'Shell' : 'Output' });
  if (structuredResult) views.push({ id: 'result', label: 'Result' });
  if (diff || hasEdits) views.push({ id: 'diff', label: 'Diff' });
  if (code) views.push({ id: 'code', label: 'Code' });
  if (command && !draft) views.push({ id: 'command', label: 'Command' });
  // The request of an edit is the text its diff already shows.
  const requestInDetails = Boolean(args) && category === 'edit' && Boolean(diff || hasEdits);
  if (args && !draft && !requestInDetails && Object.keys(args).length > 0) views.push({ id: 'raw', label: 'Parameters' });
  const preferredView = diff || hasEdits ? 'diff' : hasShell && !hasOutput ? 'terminal' : structuredResult ? 'result' : views[0]?.id;
  const activeTab = views.some(view => view.id === selectedView) ? selectedView : preferredView;
  const duration = formatDuration(durationMs);
  const builtIn = !connector && !localServerId;
  const hasMetadata = !draft && Boolean(environment !== 'Local' || localServerId || authorization || cwd || resultStatus || envelopeStatus || errorCode || diagnosticResult);
  const hasResultDetails = views.length > 0 || Boolean(artifactId);
  // A step can be opened from the moment it is announced.
  const hasDetails = unfinished || Boolean(onStopProcess) || hasResultDetails || hasMetadata || Boolean(summary || note || error || webAnswer || webSources.length);
  const detailsOpen = expanded && hasDetails;
  // Channels parse independently so ANSI state never bleeds across streams.
  const terminalVisible = detailsOpen && activeTab === 'terminal';
  const changeVisible = detailsOpen && activeTab === 'change';
  const changeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // What is being written grows at its end.
    if (changeVisible && draft && changeRef.current) changeRef.current.scrollTop = changeRef.current.scrollHeight;
  }, [changeVisible, draft, writing]);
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
    if (draft && !running) return <span className="status-badge interrupted" data-testid="status-interrupted">Not run</span>;
    if (running) return null;
    if (status === 'awaiting_approval') return <span className="status-badge awaiting" data-testid="status-awaiting">Awaiting approval</span>;
    if (decision === 'denied') return <span className="status-badge failure" data-testid="status-denied">Denied</span>;
    if (status === 'interrupted' || lifecycleState === 'stopped' || lifecycleState === 'unknown') {
      const label = lifecycleState === 'stopped' ? 'Stopped' : lifecycleState === 'unknown' ? 'Process outcome unknown' : 'Stopped · outcome unknown';
      return <span className="status-badge interrupted" data-testid="status-interrupted">{label}</span>;
    }
    if (status === 'failed' || isError || (exitCode != null && exitCode !== 0)) {
      return <span className="status-badge failure" data-testid="status-failed">
        {lifecycleState === 'timed_out' || errorCode === 'timeout' ? 'Timed out' : 'Failed'}
        {exitCode != null && <span data-testid={`status-exit-${exitCode}`}><span aria-hidden="true"> · </span>Exit {exitCode}</span>}
      </span>;
    }
    return <span className="status-badge success" data-testid={exitCode === 0 ? 'status-exit-0' : 'status-finished'}>
      {exitCode === 0 ? <span className="exit-text">Exit 0</span> : <span className="finished-text">Finished</span>}
    </span>;
  };
  const slow = durationMs !== undefined && durationMs >= 1000;
  const reason = status === 'failed' && recordedError ? shortToolError(recordedError) : '';

  const hasWebSummary = isWeb && Boolean(webAnswer || webSources.length);
  // Once the result reads well by itself, the record behind it steps back.
  const plain = hasWebSummary || Boolean(summary) || entries.length > 0;
  const ResultDetails = plain ? 'details' : 'div';
  const stopButton = running && onStopProcess && <button type="button" className="icon-action-btn stop-tool" aria-label="Stop process" title="Stop process"
    onClick={onStopProcess}><Square size={10} fill="currentColor" aria-hidden="true" /><span>Stop</span></button>;
  const exitOnly = Boolean(error) && /^Exited with code \d+\.$/.test(error!);
  return <>
    <Disclosure
      className={`command-run-card ${status} tool-record`}
      data-testid="command-run-card"
      data-kind={category}
      open={detailsOpen}
      onOpenChange={open => {
        if (!hasDetails) return;
        setInspected(true);
        openedForDecision.current = false;
        setExpanded(open);
        onInspect?.(open);
      }}
    >
      <summary className="activity-row" data-opens={hasDetails || undefined} aria-label={`${spoken} ${words.target}`.trim()}>
        <ActivityRow kind={category} verb={verb} target={words.target} mono={words.mono} live={running} opens={hasDetails} meta={<span className="activity-meta">
          {lineRange && <span className="trace-line-range">lines {lineRange}</span>}
          {counts && (counts.added > 0 || counts.removed > 0) && <DiffCounts {...counts} />}
          {running && draft && soFar > 0 && <span className="activity-lines">{soFar.toLocaleString()} {soFar === 1 ? 'line' : 'lines'}</span>}
          {amount && <span className="activity-amount">{amount}</span>}
          {renderStatusBadge()}
          {elapsed && <span className="activity-elapsed" aria-hidden="true">{elapsed}</span>}
          {duration && !running && slow && <span className="duration-pill" data-slow title="Execution duration">{duration}</span>}
        </span>} more={(duration && !running && !slow || command && !draft) && <span className="activity-more">
          {duration && !running && !slow && <span className="duration-pill" title="Execution duration">{duration}</span>}
          {command && !draft && <button type="button" className="icon-action-btn command-copy"
            aria-label={copied === 'command' ? 'Command copied' : 'Copy command'}
            title="Copy command" onClick={event => { event.preventDefault(); event.stopPropagation(); void copyText('command', command); }}>
            {copied === 'command' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          </button>}
        </span>} />
        {reason && !detailsOpen && reason !== `Exited with code ${exitCode}.` && <span className="activity-reason">{reason}</span>}
      </summary>

      {hasDetails && (detailsOpen || inspected) && <div className="card-body">
        {!(hasResultDetails && views.length) && stopButton}
        {summary}
        {entries.length > 0 && <EntryList entries={entries} />}
        {error && !(exitOnly && command) && <p className="tool-error" role="alert"><AlertCircle size={15} aria-hidden="true" /><span>{error}</span></p>}
        {hasWebSummary && (
          <div className="web-result-summary">
            {webAnswer && <p className="web-answer-excerpt">{webAnswer.length > 280 ? `${webAnswer.slice(0, 280).trim()}…` : webAnswer}</p>}
            {webSources.length > 0 && <SourceList sources={webSources} />}
          </div>
        )}

        {hasResultDetails && <ResultDetails className={plain ? 'web-technical-details' : 'tool-output-details'}>
          {plain && <summary><ChevronRight size={13} aria-hidden="true" />Technical result</summary>}
          {(views.length > 1 || stopButton || activeTab === 'diff' && diff || activeTab === 'terminal' && hasOutput) && <div className="terminal-actions-bar">
            <div className="tab-group" role="group" aria-label="Result view">
              {views.length > 1 && views.map(({ id, label }) => (
                <button key={id} type="button" aria-pressed={activeTab === id}
                  className={`tab-btn ${activeTab === id ? 'active' : ''}`}
                  onClick={() => setSelectedView(id)}>
                  {label}
                </button>
              ))}
            </div>

            <div className="action-buttons">
              {stopButton}
              {activeTab === 'diff' && diff && <>
                <button type="button" className="icon-action-btn" aria-pressed={split} title="Side by side" aria-label="Side by side"
                  onClick={() => setSplit(value => !value)}><Columns2 size={14} aria-hidden="true" /></button>
                {sidebar && <button type="button" className="icon-action-btn" title="Open in right sidebar" aria-label="Open diff in sidebar"
                  onClick={() => sidebar.openDocument({
                    kind: 'document',
                    title: path ? `${path.split(/[\\/]/).pop()}.diff` : `${toolName}.diff`,
                    content: diff,
                    path: path ? `${path}.diff` : undefined,
                    language: 'diff',
                  })}><PanelRight size={14} aria-hidden="true" /></button>}
              </>}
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

          {activeTab === 'change' && <div className="change-viewport" ref={changeRef} data-testid="change-viewport">
            {proposal?.place && <p className="change-place">{proposal.place}</p>}
            {proposal?.diffs.map((part, index) => <DiffLines key={index} compact diff={part} path={path} />)}
            {writing !== undefined && <CodeBlock code={writing} language={path ? languageFromPath(path) : undefined} title={path && relativePath(path, root)}
              streaming={unfinished} lineNumbers={category === 'edit'} defaultWrap={category !== 'edit'} ariaLabel={category === 'edit' ? 'Text being written' : 'Request being written'} />}
          </div>}

          {activeTab === 'terminal' && (
            <div
              className="terminal-viewport"
              ref={viewportRef}
              onScroll={handleScroll}
              data-testid="terminal-viewport"
            >
              {typed && <div className="shell-prompt"><span aria-hidden="true">$</span><code>{displayCommand(typed, root)}{draft && running && <TerminalCursor />}</code></div>}
              {!hasOutput && hasShell && !draft && <div className="shell-empty">{running ? <>Waiting for output<TerminalCursor /></> : 'No output'}</div>}
              {stdoutLines.length > 0 && <OutputChannel name={stderrLines.length ? 'stdout' : undefined} lines={stdoutLines} live={running} following={following} pageEnd={stdoutEnd} setPageEnd={setStdoutEnd} />}
              {stderrLines.length > 0 && <OutputChannel name="stderr" lines={stderrLines} live={running} following={following} pageEnd={stderrEnd} setPageEnd={setStderrEnd} />}
              {!following && hasOutput && (
                <button type="button" className="terminal-latest" onClick={jumpToLatest} aria-label="Jump to latest output">
                  <ArrowDown size={12} /> Latest
                </button>
              )}
            </div>
          )}

          {activeTab === 'terminal' && command && exitCode != null && !running &&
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
                      title: `${words.target || toolName} result.json`,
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
              <DiffLines compact defaultSplit={split} diff={diff} path={path} />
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

          {activeTab === 'raw' && args && <div className="raw-viewport"><Parameters args={args} /></div>}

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
        {draft && !views.length && <p className="tool-note">{running ? 'The model is writing this step.' : 'The model stopped before this step was complete.'}</p>}
        {note && <p className="tool-note">{note}</p>}
        {hasMetadata && <details className="tool-metadata" onToggle={event => {
          if (event.currentTarget.open) setInspectedMetadata(true);
        }}>
          <summary><ChevronRight size={13} aria-hidden="true" />Execution details</summary>
          <div className="tool-meta">
            {!localServerId && environment !== 'Local' && <span>Source <code className="tool-meta-value">{environment}</code></span>}
            {builtIn && !words.mono && !reportedAs && <span>Tool <code className="tool-meta-value">{toolName}</code></span>}
            {reportedAs && <span>Reported as <code className="tool-meta-value">{reportedAs}</code></span>}
            {localServerId && <span>Local server <code className="tool-meta-value">{localServerId}</code></span>}
            {cwd && <span>Working directory <code className="tool-meta-value">{cwd}</code></span>}
            {authorization && <span>Authorization: {authorization}</span>}
            {(resultStatus || envelopeStatus) && <span data-testid="result-status">
              {resultStatus ? `Result: ${resultStatus}${envelopeStatus ? ` · ${envelopeStatus}` : ''}` : `Status: ${envelopeStatus}`}
            </span>}
            {errorCode && <span>Error code <code className="tool-meta-value">{errorCode}</code></span>}
          </div>
          {inspectedMetadata && requestInDetails && <Parameters args={args!} />}
          {inspectedMetadata && diagnosticResult && <div className="code-view">
            <CodeBlock code={JSON.stringify(diagnosticResult, null, 2)} language="json" ariaLabel="Raw tool result" />
          </div>}
        </details>}
      </div>}
    </Disclosure>
    {copyError && <p role="alert" className="code-block-copy-error">Could not copy. Select the text and copy it manually.</p>}
  </>;
}

function PatchEdit({ edit, initiallyOpen }: { edit: ChangedFile; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const counts = useMemo(() => edit.diff && diffCounts(edit.diff), [edit.diff]);
  const root = useContext(ActivityRoot);
  const path = relativePath(edit.destination || edit.path, root);
  const [inspected, setInspected] = useState(initiallyOpen);
  return <Disclosure open={open} onOpenChange={next => { setOpen(next); setInspected(true); }}>
    <summary>
      <TraceIcon kind="edit" size={16} />
      <span>{changeWords(changeKind(edit)).done} <span className="patch-name" title={path}>{path}</span></span>
      {counts && <DiffCounts {...counts} />}
      <ChevronRight size={14} className="trace-chevron" aria-hidden="true" />
    </summary>
    {(open || inspected) && <div className="diff-viewport">{edit.diff ? <DiffLines compact diff={edit.diff} path={path} /> : <p>{path} · No line changes were recorded.</p>}</div>}
  </Disclosure>;
}
