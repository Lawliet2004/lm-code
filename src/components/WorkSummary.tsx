import { changedFiles } from '../lib/toolActivity';
import { computeWorkMeta } from '../lib/workSummary';
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronRight, FileDiff } from 'lucide-react';
import { DiffLines, diffCounts } from './DiffView';
import { UndoEdits } from './UndoEdits';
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
  onOpenReview?: () => void;
  undoRoot?: string;
}) {
  const [filesOpen, setFilesOpen] = useState(true);
  const [allFiles, setAllFiles] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const { tools, changes, files } = useMemo(() => {
    const tools = showActivity ? turnTools ?? activityTools(events, messages) : [];
    const edits = new Map<string, { path: string; openPath: string; kinds: Set<string>; diffs: { id: string; diff: string }[]; added: number; removed: number }>();
    const changes = tools.flatMap(changedFiles);
    for (const change of changes) {
      const path = change.destination ? `${change.path} → ${change.destination}` : change.path;
      const openPath = change.destination || change.path;
      const edit = edits.get(path) ?? { path, openPath, kinds: new Set<string>(), diffs: [], added: 0, removed: 0 };
      edit.kinds.add(change.kind);
      if (change.diff) {
        const counts = diffCounts(change.diff);
        edit.diffs.push({ id: String(edit.diffs.length), diff: change.diff });
        edit.added += counts.added; edit.removed += counts.removed;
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
  const remaining = (outcome?.unfinishedTodos?.length ?? 0) + (outcome?.unfinishedTasks?.length ?? 0);
  const pending = outcome?.pendingWork ?? [];
  const unresolved = outcome?.unresolvedOperations ?? [];
  const resumable = Boolean(outcome?.resumeTaskId || (outcome?.partial && outcome.taskStatus == null && outcome.delivered));
  const stopReason = outcome?.stopReason === 'budget_exhausted' ? 'Work budget reached'
    : outcome?.stopReason === 'pending_work' ? 'Acceptance checks or tasks are pending'
    : outcome?.stopReason === 'restart' ? 'Recovered after an interruption'
    : outcome?.stopReason === 'failed' ? 'Response failed before the task finished' : null;
  const delivered = outcome?.delivered === true;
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
            <span>Edited {files.length} {files.length === 1 ? 'file' : 'files'}</span>
            {hasDiffs && <span className="file-change-counts" title="Recorded additions and deletions across these edits">
              <span className="diff-added">+{totals.added}</span> <span className="diff-removed">−{totals.removed}</span>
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
              onOpenReview();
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
      {filesOpen && <div className="file-changes-body">{visibleFiles.map(edit => {
        const split = Math.max(edit.path.lastIndexOf('/'), edit.path.lastIndexOf('\\')) + 1;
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
                    <span>{edit.path.slice(0, split)}</span><strong>{edit.path.slice(split)}</strong>
                  </button>
                ) : (
                  <span className="file-change-path" title={edit.path}><span>{edit.path.slice(0, split)}</span><strong>{edit.path.slice(split)}</strong></span>
                )}
              </span>
              <span className="file-change-counts">{edit.diffs.length ? <><span className="diff-added">+{edit.added}</span> <span className="diff-removed">−{edit.removed}</span></> : <span>{[...edit.kinds].join(', ')}</span>}</span>
            </summary>
          </FileReview>
        </div>;
      })}
        {extraFiles > 0 && <button type="button" className="file-changes-more" aria-expanded={allFiles} onClick={() => setAllFiles(value => !value)}>
          {allFiles ? 'Show fewer files' : `Show ${extraFiles} more ${extraFiles === 1 ? 'file' : 'files'}`}
          <ChevronRight size={15} aria-hidden="true" />
        </button>}
      </div>}
    </section></div>;
  return <div className="assistant-work">
    {typeof children === 'function' ? children(fileDetails) : children}
    {showActivity && !hideWorkLine && (tools.length > 0 || duration || label !== 'Work details') && <div className="work-summary" aria-label="Recorded work summary">
      <span>{label}</span>
      {tools.length > 0 && <span> · {tools.length} {tools.length === 1 ? 'action' : 'actions'}</span>}
      {files.length > 0 && <span> · {files.length} {files.length === 1 ? 'file' : 'files'} changed{hasDiffs && <> <span className="diff-added">+{totals.added}</span> <span className="diff-removed">−{totals.removed}</span></>}</span>}
    </div>}
    {(resumable || unresolved.length > 0 || delivered && (outcome?.partial || verification === 'verified' || verification === 'unverified')) && <div className="task-outcome" aria-label="Task outcome">
      <div className="work-summary" role="status">
        {outcome?.partial && <span>Partial work</span>}
        {stopReason && <span> · {stopReason}</span>}
        {remaining > 0 && <span> · {remaining} unfinished {remaining === 1 ? 'task' : 'tasks'}</span>}
        {verification === 'verified' && <span>{outcome?.partial ? ' · ' : ''}Checks passed for recorded changes</span>}
        {verification === 'unverified' && <span> · Changes unverified</span>}
      </div>
      {(pending.length > 0 || unresolved.length > 0) && <details>
        <summary>Review pending work</summary>
        <ul>
          {pending.map((item, index) => <li key={index}>{item}</li>)}
          {unresolved.map(item => <li key={item.id}>{operationLabel(item.kind)} · {item.error || 'Outcome requires review'}</li>)}
        </ul>
      </details>}
      {resumable && onResume && <button type="button" className="secondary" onClick={() => onResume(outcome?.resumeTaskId ?? undefined)}>Resume task</button>}
    </div>}
    {typeof children !== 'function' && fileDetails}
  </div>;
});

const OPERATION_LABELS: Record<string, string> = { command: 'Command', edit: 'File edit', write: 'File write', tool: 'Tool call' };
function operationLabel(kind: string): string {
  return OPERATION_LABELS[kind] ?? (kind.replace(/[_-]+/g, ' ').trim() || 'Operation');
}

function FileReview({ open, children, path, diffs }: { open: boolean; children: ReactNode; path: string; diffs: { id: string; diff: string }[] }) {
  const [expanded, setExpanded] = useState(open);
  const [inspected, setInspected] = useState(open);
  useEffect(() => { setExpanded(open); if (open) setInspected(true); }, [open]);
  return <details className="file-change-review" open={expanded} onToggle={event => {
    setExpanded(event.currentTarget.open);
    if (event.currentTarget.open) setInspected(true);
  }}>
    {children}
    {(expanded || inspected) && <div className="diff-viewport file-change-diff">
      {diffs.length ? diffs.map(diff => <DiffLines key={diff.id} diff={diff.diff} path={path} />)
        : <p className="muted">The tool recorded this change without a line diff.</p>}
    </div>}
  </details>;
}
