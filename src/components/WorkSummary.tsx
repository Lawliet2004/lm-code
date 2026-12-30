import { changedFiles } from '../lib/toolActivity';
import { changeKind, changeSummary, type ChangeKind } from '../lib/fileChange';
import { computeWorkMeta } from '../lib/workSummary';
import { memo, useContext, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { ActivityRoot } from '../lib/activityRoot';
import { relativePath } from '../lib/toolWords';
import { Check, ChevronRight, CirclePause, FileDiff, Play } from 'lucide-react';
import { friendlyToolError, isModelInstruction } from '../lib/friendlyError';
import { DiffLines, diffCounts } from './DiffView';
import { UndoEdits } from './UndoEdits';
import { Disclosure } from './Disclosure';
import type { Message, RunRecord, SessionEvent } from '../lib/types';
import { activityTools } from './ActivityTimeline';

export const WorkSummary = memo(function WorkSummary({
  messages,
  turnTools,
  events = [],
  run,
  children,
  showActivity = true,
  hideWorkLine = false,
  onResume,
  onOpenFile,
  onOpenReview,
  undoRoot,
}: {
  messages: Message[];
  turnTools?: Message[];
  events?: SessionEvent[];
  run?: RunRecord | null;
  children: ReactNode | ((details: ReactNode) => ReactNode);
  showActivity?: boolean;
  hideWorkLine?: boolean;
  onResume?: (taskId?: string) => void;
  onOpenFile?: (path: string) => void;
  onOpenReview?: (turn: import('./TurnReview').TurnReviewData) => void;
  undoRoot?: string;
}) {
  const root = useContext(ActivityRoot);
  const [filesOpen, setFilesOpen] = useState(true);
  const [pendingOpen, setPendingOpen] = useState(false);
  const pendingId = useId();
  const [allFiles, setAllFiles] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const { tools, changes, files } = useMemo(() => {
    const tools = showActivity ? turnTools ?? activityTools(events, messages) : [];
    const edits = new Map<string, import('./TurnReview').TurnEdit>();
    const changes: ReturnType<typeof changedFiles> = [];
    for (const tool of tools) for (const change of changedFiles(tool)) {
      changes.push(change);
      const path = change.destination ? `${change.path} → ${change.destination}` : change.path;
      const openPath = change.destination || change.path;
      const kind = changeKind(change);
      const edit: import('./TurnReview').TurnEdit = edits.get(path) ?? { path, openPath, kind, diffs: [], missing: 0, added: 0, removed: 0 };
      // A file created and then edited in one turn is still a new file.
      if (edit.kind !== 'create' || kind === 'delete') edit.kind = kind;
      if (change.diff) {
        const counts = diffCounts(change.diff);
        edit.diffs.push({ id: String(edit.diffs.length), toolId: tool.id, diff: change.diff });
        edit.added += counts.added; edit.removed += counts.removed;
      }
      if (!change.diff) {
        edit.missing++;
        (edit.missingToolIds ??= []).push(tool.id);
      }
      edits.set(path, edit);
    }
    return { tools, changes, files: [...edits.values()] };
  }, [messages, events, showActivity, turnTools]);
  const extraFiles = files.length - 3;
  const visibleFiles = allFiles ? files : files.slice(0, 3);
  const hasDiffs = files.some(file => file.diffs.length > 0);
  const totals = useMemo(
    () => files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 }),
    [files],
  );
  const { duration, outcome, label } = useMemo(
    () => computeWorkMeta(tools.length, events, run),
    [tools.length, events, run],
  );
  const verification = outcome?.verification?.status;
  const unresolved = outcome?.unresolvedOperations ?? [];
  const pending = (outcome?.pendingWork ?? []).filter(item => !isModelInstruction(item));
  const resumable = Boolean(outcome?.resumeTaskId || (outcome?.partial && outcome.taskStatus == null && outcome.delivered));
  const delivered = outcome?.delivered === true;
  const unfinished = resumable || unresolved.length > 0 || Boolean(delivered && outcome?.partial);
  const title = outcome?.stopReason === 'budget_exhausted' ? 'Paused at the work limit'
    : outcome?.stopReason === 'restart' ? 'Interrupted, then recovered'
    : outcome?.stopReason === 'failed' ? 'Stopped by an error'
    : pending.length > 0 || unresolved.length > 0 ? 'Paused with work remaining'
    : verification === 'unverified' ? 'Finished without final checks' : 'Paused before finishing';
  const facts = [
    pending.length > 0 && `${pending.length} ${pending.length === 1 ? 'item' : 'items'} left`,
    unresolved.length > 0 && `${unresolved.length} ${unresolved.length === 1 ? 'step needs' : 'steps need'} review`,
    verification === 'unverified' && title !== 'Finished without final checks' && 'changes not checked',
  ].filter(Boolean).join(' · ');
  const details = pending.length + unresolved.length > 0;
  const fileDetails = files.length > 0 && <div className="file-change-stage"><section className="file-change-list" aria-label="File changes">
      <div className="file-changes-header">
        <button
          type="button"
          className="file-changes-summary-btn"
          aria-expanded={filesOpen}
          onClick={() => setFilesOpen(open => !open)}
        >
          <span className="file-changes-icon"><FileDiff size={20} strokeWidth={1.65} aria-hidden="true" /></span>
          <span className="file-changes-title">
            <span>{changeSummary(files.map(file => file.kind))}</span>
            {hasDiffs && <span className="file-change-counts" title="Recorded additions and deletions across these edits">
              <Counts {...totals} />
            </span>}
          </span>
          <ChevronRight size={14} className={`file-changes-chevron${filesOpen ? ' is-open' : ''}`} aria-hidden="true" />
        </button>
        {undoRoot && <UndoEdits root={undoRoot} conversationId={tools[0].conversationId} changes={changes} />}
        {(onOpenReview || hasDiffs) && <button
          type="button"
          className="secondary file-changes-view"
          aria-expanded={onOpenReview ? undefined : reviewOpen && filesOpen}
          onClick={() => {
            if (onOpenReview) {
              onOpenReview({ conversationId: tools[0].conversationId, turnId: messages[0]?.id ?? tools[0].id, files });
            } else {
              setReviewOpen(!reviewOpen || !filesOpen);
              setFilesOpen(true);
              setAllFiles(true);
            }
          }}
        >
          {reviewOpen && filesOpen ? 'Hide changes' : 'View changes'}
        </button>}
      </div>
      <div className="activity-fold file-changes-fold" data-open={filesOpen} inert={!filesOpen}><div className="file-changes-body">{visibleFiles.map(edit => {
        const shown = edit.path.split(' → ').map(path => relativePath(path, root)).join(' → ');
        const split = Math.max(shown.lastIndexOf('/'), shown.lastIndexOf('\\')) + 1;
        return <div className="file-change-card" key={edit.path}>
          <FileReview open={reviewOpen} path={edit.path} diffs={edit.diffs}>
            <summary className="file-change-heading">
              <span className="file-change-path-group">
                {onOpenFile ? (
                  <button
                    type="button"
                    className="file-change-open-btn"
                    title={`Open ${edit.openPath}`}
                    onClick={event => {
                      event.preventDefault();
                      event.stopPropagation();
                      onOpenFile(edit.openPath);
                    }}
                  >
                    <span>{shown.slice(0, split)}</span><strong>{shown.slice(split)}</strong>
                  </button>
                ) : (
                  <span className="file-change-path" title={edit.path}><span>{shown.slice(0, split)}</span><strong>{shown.slice(split)}</strong></span>
                )}
              </span>
              <span className="file-change-counts">
                {BADGES[edit.kind] && <span className="file-change-kind" data-change={edit.kind}>{BADGES[edit.kind]}</span>}
                {edit.diffs.length > 0 && <Counts added={edit.added} removed={edit.removed} />}
                <ChevronRight size={14} className="trace-chevron" aria-hidden="true" />
              </span>
            </summary>
          </FileReview>
        </div>;
      })}
        {extraFiles > 0 && <button type="button" className="file-changes-more" aria-expanded={allFiles} onClick={() => setAllFiles(value => !value)}>
          {allFiles ? 'Show fewer files' : `Show ${extraFiles} more ${extraFiles === 1 ? 'file' : 'files'}`}
          <ChevronRight size={15} aria-hidden="true" />
        </button>}
      </div></div>
    </section></div>;
  return <div className="assistant-work">
    {typeof children === 'function' ? children(fileDetails) : children}
    {showActivity && !hideWorkLine && (tools.length > 0 || duration || label !== 'Work details') && <div className="work-summary" aria-label="Recorded work summary">
      <span>{label}</span>
      {tools.length > 0 && <span> · {tools.length} {tools.length === 1 ? 'action' : 'actions'}</span>}
      {files.length > 0 && <span> · {files.length} {files.length === 1 ? 'file' : 'files'} changed{hasDiffs && <> <Counts {...totals} /></>}</span>}
    </div>}
    {unfinished && <section className="task-outcome" aria-label="Task outcome">
      <div className="task-outcome-row">
        <CirclePause size={16} strokeWidth={1.75} aria-hidden="true" />
        <p role="status"><strong>{title}</strong>{facts && <span>{facts}</span>}</p>
        {details && <button type="button" className="task-outcome-toggle" aria-expanded={pendingOpen} aria-controls={pendingId}
          onClick={() => setPendingOpen(open => !open)}>
          {pendingOpen ? 'Hide' : 'Details'}<ChevronRight size={13} aria-hidden="true" />
        </button>}
        {resumable && onResume && <button type="button" className="secondary task-outcome-resume"
          onClick={() => onResume(outcome?.resumeTaskId ?? undefined)}><Play size={12} fill="currentColor" aria-hidden="true" />Resume</button>}
      </div>
      {details && <ul id={pendingId} hidden={!pendingOpen}>
        {pending.map((item, index) => <li key={index}>{item}</li>)}
        {unresolved.map(item => <li key={item.id}>{operationLabel(item.kind)} · {item.error ? friendlyToolError(item.error) : 'Check whether it finished'}</li>)}
      </ul>}
    </section>}
    {!unfinished && delivered && verification === 'verified' && <p className="checks-passed" role="status">
      <Check size={14} aria-hidden="true" />Checks passed
    </p>}
    {typeof children !== 'function' && fileDetails}
  </div>;
});

/** A side without changes is left out, unless there were none at all. */
function Counts({ added, removed }: { added: number; removed: number }) {
  return <>
    {(added > 0 || !removed) && <span className="diff-added">+{added}</span>}{added > 0 && removed > 0 && ' '}
    {removed > 0 && <span className="diff-removed">−{removed}</span>}
  </>;
}

/** Plain edits need no badge: the panel title already says so. */
const BADGES: Partial<Record<ChangeKind, string>> = { create: 'New', write: 'Written', delete: 'Deleted', move: 'Moved', copy: 'Copied' };

const OPERATION_LABELS: Record<string, string> = { command: 'Command', edit: 'File edit', write: 'File write', tool: 'Tool call' };
function operationLabel(kind: string): string {
  return OPERATION_LABELS[kind] ?? (kind.replace(/[_-]+/g, ' ').trim() || 'Operation');
}

function FileReview({ open, children, path, diffs }: { open: boolean; children: ReactNode; path: string; diffs: { id: string; diff: string }[] }) {
  const [expanded, setExpanded] = useState(open);
  const [inspected, setInspected] = useState(open);
  useEffect(() => { setExpanded(open); if (open) setInspected(true); }, [open]);
  return <Disclosure className="file-change-review" open={expanded} onOpenChange={next => { setExpanded(next); setInspected(true); }}>
    {children}
    {(expanded || inspected) && <div className="diff-viewport file-change-diff">
      {diffs.length ? diffs.map(diff => <DiffLines key={diff.id} diff={diff.diff} path={path} />)
        : <p className="muted">The tool recorded this change without a line diff.</p>}
    </div>}
  </Disclosure>;
}
