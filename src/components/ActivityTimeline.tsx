import { toolRecord, toolRowKey } from '../lib/toolActivity';
import { Fragment, memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Message, SessionEvent } from '../lib/types';
import { ReasoningDisclosure } from './ReasoningDisclosure';
import { LiveToolRow } from './LiveToolRow';
import { ActivityHistory, historyRanges } from './ActivityHistory';
import { ActivityBatch, batchAction } from './ActivityBatch';
import { toolKindOf } from './TraceIcon';
import { changeWords, editKind } from '../lib/fileChange';
import { reduceTurnItems, type TurnItem } from '../lib/turnItems';

import { activitySegments, activityTools, sequencedTools } from '../lib/activityTools';
export { activityTools } from '../lib/activityTools';
export { useSessionActivity } from '../hooks/useSessionActivity';

function ToolDraftRow({ item, generating }: { item: TurnItem; generating: boolean }) {
  const args = item.payload.arguments && typeof item.payload.arguments === 'object' && !Array.isArray(item.payload.arguments)
    ? item.payload.arguments as Record<string, unknown> : {};
  const name = typeof item.payload.name === 'string' ? item.payload.name : '';
  const kind = toolKindOf(name, args);
  const target = [args.path, args.file_path, args.TargetFile, args.AbsolutePath, args.command, args.CommandLine]
    .find((value): value is string => typeof value === 'string' && !!value) ?? (kind === 'tool' ? name : '');
  const label = item.status === 'interrupted' ? 'Tool request incomplete · not run'
    : !generating ? 'Tool request interrupted · check activity'
    : kind === 'edit' ? changeWords(editKind(name, args)).draft : kind === 'command' ? 'Preparing command' : kind === 'read' ? 'Preparing read' : kind === 'search' ? 'Preparing search' : 'Preparing tool request';
  const active = generating && item.status === 'running';
  const lines = active && typeof item.payload.lines === 'number' ? item.payload.lines : 0;
  return <LiveToolRow kind={kind} label={label} target={target} active={active} announce={false}
    detail={lines > 0 && `${lines.toLocaleString()} ${lines === 1 ? 'line' : 'lines'}`} />;
}

export const ActivityTimeline = memo(function ActivityTimeline({ searchHit, findText, events, messages, renderMessage, renderTool, generating = false, waiting = false, workLabel, turnItems, turnTools, fileDetails, completed, collapseWork = false }: {
  events: SessionEvent[]; messages: Message[];
  renderMessage: (message: Message, variant?: 'commentary') => ReactNode; renderTool: (message: Message) => ReactNode;
  generating?: boolean;
  waiting?: boolean;
  workLabel?: string;
  turnItems?: TurnItem[];
  turnTools?: Message[];
  completed?: boolean;
  fileDetails?: ReactNode;
  searchHit?: string;
  findText?: string;
  collapseWork?: boolean;
}) {
  const workId = useId();
  const inspectedRows = useRef(new Set<string>());
  // Rows are memoized, so everything passed to them keeps its identity.
  const inspectTools = useCallback((rows: Message[]) => rows.forEach(row => inspectedRows.current.add(toolRowKey(row))), []);
  const inspectThought = useCallback((seq: number) => { inspectedRows.current.add(String(seq)); }, []);
  const notes = useRef(new Map<number, Message>());
  const [turnWorkOpen, setTurnWorkOpen] = useState(false);
  const [turnWorkInspected, setTurnWorkInspected] = useState(false);
  const assistants = messages.filter(m => m.role === 'assistant');
  const assistant = assistants[assistants.length - 1];
  const typedItems = useMemo(() => turnItems ?? reduceTurnItems(events), [events, turnItems]);
  const tools = useMemo(() => turnTools ?? activityTools(events, messages, typedItems, generating), [events, messages, typedItems, generating, turnTools]);
  // A turn can contain more than one assistant message (for example after a
  // retry). Prefer the saved/live message text to the journal, which records
  // the same reasoning by model round, and retain all messages in that turn.
  const messageReasoning = assistants.map(message => message.reasoning).filter(Boolean).join('\n\n');
  const reasoning = messageReasoning || events.filter(e => e.eventType === 'reasoning').map(e => (e.payload as { text?: string }).text ?? '').filter(Boolean).join('\n\n');
  const durations = events.filter(e => e.eventType === 'reasoning').map(e => (e.payload as { durationMs?: unknown }).durationMs);
  const measured = durations.length > 0 && durations.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0);
  const reasoningMs = measured ? (durations as number[]).reduce((sum, value) => sum + value, 0) : undefined;
  const compactions = events.filter(e => e.eventType === 'compaction');
  const finished = completed ?? events.some(e => e.eventType === 'turn_end');
  const hasAnswer = Boolean(assistant?.content?.trim());
  const reasoningActive = generating && !waiting;
  const executing = tools.some(tool => tool.status === 'streaming') || typedItems.some(item => item.kind === 'tool' && item.status === 'running');
  const thinking = reasoningActive && !hasAnswer && !executing;
  const segments = assistant && assistants.length === 1 && assistant.presentation?.format !== 'openui' ? activitySegments(events, assistant.content) : [];
  let remaining = assistant?.content ?? '';

  // Only use per-round ordering when the journal is an exact prefix of the
  // persisted/live text. Older or partial journals otherwise risk omitting or
  // duplicating thought. Any unfinished current round remains a trailing card.
  const typedThoughts = useMemo(() => typedItems.filter(item => item.kind === 'reasoning' && typeof item.payload.text === 'string' && item.payload.text.length > 0)
    .map(item => ({ seq: item.seq, text: item.payload.text as string, durationMs: item.durationMs, status: item.status, thinking: item.status === 'running' && reasoningActive })), [typedItems, reasoningActive]);
  const drafts = typedItems.filter(item => item.kind === 'tool' && (item.status === 'running' || item.status === 'interrupted'));
  const legacyThoughts = [...new Map(events.filter(e => e.eventType === 'reasoning').map(e => [e.seq, e])).values()]
    .sort((a, b) => a.seq - b.seq)
    .flatMap(event => {
      if (!event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) return [];
      const payload = event.payload as { text?: unknown; durationMs?: unknown };
      if (typeof payload.text !== 'string' || !payload.text) return [];
      const durationMs = typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) && payload.durationMs >= 0 ? payload.durationMs : undefined;
      return [{ seq: event.seq, text: payload.text, durationMs, thinking: false }];
    });
  // A journal write can fail after a typed item started. Once the turn ends,
  // prefer a complete legacy round over an unterminated partial item.
  const typedIncomplete = !generating && typedThoughts.some(item => item.status === 'running');
  const usingTyped = typedThoughts.length > 0 && !(typedIncomplete && legacyThoughts.length);
  const recordedThoughts = usingTyped ? typedThoughts : legacyThoughts;
  const recordedText = recordedThoughts.map(thought => thought.text).join('');
  const orderedThoughts = assistants.length === 1 && recordedText && (reasoning.startsWith(recordedText) || (usingTyped && recordedText.startsWith(reasoning))) ? recordedThoughts : [];
  const hasActiveRequirement = tools.some(tool => {
    if (tool.status === 'streaming') return true;
    const record = toolRecord(tool);
    if (record.request?.decision === 'pending') return true;
    const data = record.result?.data ?? record.result ?? {};
    const proc = data.process ?? data;
    return !finished && (proc.state ?? data.processState) === 'running';
  }) || (!finished && drafts.some(item => item.status === 'running'));

  const feed: ReactNode[] = [];
  if (!orderedThoughts.length && reasoning) {
    feed.push(<ReasoningDisclosure key="thought-0" text={reasoning} durationMs={reasoningMs} active={thinking} />);
  }
  const commentary = new Map(segments.map(segment => [segment.seq, segment]));
  let pendingThought = orderedThoughts.length && reasoning.startsWith(recordedText) ? reasoning.slice(recordedText.length) : '';
  const thoughtBySeq = new Map(orderedThoughts.map((thought, index) => {
    const appendLive = index === orderedThoughts.length - 1 && thought.thinking ? pendingThought : '';
    if (appendLive) pendingThought = '';
    return [thought.seq, { ...thought, text: thought.text + appendLive, index }];
  }));
  const toolBySeq = useMemo(() => sequencedTools(events, tools), [events, tools]);
  const draftBySeq = new Map(drafts.map(item => [item.seq, item]));
  const orderedSeqs = [...new Set([...commentary.keys(), ...thoughtBySeq.keys(), ...toolBySeq.keys(), ...draftBySeq.keys()])].sort((a, b) => a - b);
  const target = searchHit ? tools.find(tool => tool.id === searchHit) : undefined;
  const inspecting = target ? new Set([...inspectedRows.current, toolRowKey(target)]) : inspectedRows.current;
  const history = collapseWork
    ? historyRanges(orderedSeqs, toolBySeq, thoughtBySeq, generating, inspecting)
    : undefined;
  for (let index = 0; index < orderedSeqs.length; index++) {
    const range = history?.get(index);
    if (range) {
      const start = index;
      feed.push(<ActivityHistory key={`history-${range.key}`} range={range} renderRows={limit => {
        const rows: ReactNode[] = [];
        let shown = 0;
        for (let i = start; i <= range.end && shown < limit; i++) {
          const seq = orderedSeqs[i];
          const action = toolBySeq.get(seq);
          const thought = thoughtBySeq.get(seq);
          if (action) {
            rows.push(<Fragment key={toolRowKey(action)}>{renderTool(action)}</Fragment>);
            shown++;
          } else if (thought) {
            rows.push(<ReasoningDisclosure key={`thought-${seq}`} text={thought.text} durationMs={thought.durationMs} active={false} />);
          }
        }
        return rows;
      }} />);
      index = range.end;
      continue;
    }
    const seq = orderedSeqs[index];
    const tool = toolBySeq.get(seq);
    if (tool) {
      const batch = [tool];
      const first = batchAction(tool);
      const run = toolRecord(tool).request?.runId;
      // Keep each group within a single action type and a single run.
      while (first && index + 1 < orderedSeqs.length) {
        const next = toolBySeq.get(orderedSeqs[index + 1]);
        if (!next || history?.has(index + 1) || toolRecord(next).request?.runId !== run) break;
        const action = batchAction(next);
        if (!action || action !== first) break;
        batch.push(next);
        index++;
      }
      // The next draft disappears when its call starts. Wait for a stable
      // boundary so the previous steps don't fold and immediately reopen.
      const nextSeq = orderedSeqs[index + 1];
      const followedByContent = (nextSeq !== undefined && draftBySeq.get(nextSeq)?.status !== 'running') || pendingThought || remaining.trim();
      const settled = !!first && (!generating || !!followedByContent || first === 'image') && batch.every(row => row.status === 'complete');
      feed.push(<ActivityBatch searchHit={searchHit} key={`tool-${toolRowKey(tool)}`} tools={batch} onInspect={inspectTools} kind={first} settled={settled} renderTool={renderTool} />);
      continue;
    }
    const thought = thoughtBySeq.get(seq);
    if (thought) feed.push(<ReasoningDisclosure onInspect={inspectThought} seq={seq} key={`thought-${thought.index}`} text={thought.text} durationMs={thought.durationMs} active={thought.thinking} />);
    const draft = draftBySeq.get(seq);
    if (draft) feed.push(<ToolDraftRow key={draft.id} item={draft} generating={generating} />);
    const segment = commentary.get(seq);
    if (segment) {
      const id = `${assistant!.id}-round-${seq}`;
      let note = notes.current.get(seq);
      if (note?.id !== id || note.content !== segment.content) {
        note = { ...assistant!, id, content: segment.content, reasoning: '', status: 'complete', presentation: undefined, metrics: null, error: null };
        notes.current.set(seq, note);
      }
      feed.push(<Fragment key={`commentary-${seq}`}>{renderMessage(note, 'commentary')}</Fragment>);
      remaining = remaining.trimStart().slice(segment.content.length);
    }
  }
  if (pendingThought) feed.push(<ReasoningDisclosure key={`thought-${orderedThoughts.length}`} text={pendingThought} active={reasoningActive} />);
  if (compactions.length) {
    feed.push(<details className="activity-compaction" key="compactions">
      <summary>Context compacted{compactions.length > 1 ? ` ×${compactions.length}` : ''}</summary>
      {compactions.map(event => {
        const artifact = (event.payload as { artifact?: unknown } | null)?.artifact;
        return <p key={event.id}>{typeof artifact === 'string' ? artifact : 'Older activity was summarized.'}</p>;
      })}
    </details>);
  }
  // Never fold the only copy of a response, even with a partial journal.
  const canCollapseTurnWork = Boolean(collapseWork && !generating && remaining.trim() && feed.length && !hasActiveRequirement);
  const steps = `${tools.length} ${tools.length === 1 ? 'step' : 'steps'}`;
  const resolvedWorkLabel = !workLabel ? `Worked · ${steps}`
    : tools.length && !workLabel.includes('·') ? `${workLabel} · ${steps}` : workLabel;
  const revealTool = !!target;
  useEffect(() => {
    if (target) {
      inspectedRows.current.add(toolRowKey(target));
      setTurnWorkOpen(true);
      setTurnWorkInspected(true);
    }
  }, [target]);
  const foundInWork = !!findText && segments.some(segment => segment.content.toLowerCase().includes(findText.toLowerCase()));
  useEffect(() => {
    if (foundInWork) { setTurnWorkOpen(true); setTurnWorkInspected(true); }
  }, [foundInWork]);
  const showWork = !canCollapseTurnWork || turnWorkOpen || revealTool || foundInWork;
  // Keep the same element hierarchy when a live turn finishes so an inspector
  // opened by the user retains its tab, focus and scroll position.
  return <div className="activity-feed">
    <div className={canCollapseTurnWork ? 'turn-work' : 'activity-live-steps'} data-open={showWork}
      onClickCapture={event => {
        const toggle = (event.target as Element).closest('summary, .activity-batch-toggle');
        if (generating && toggle) {
          // A closed inspector should not pin the whole log at completion.
          const closing = toggle.getAttribute('aria-expanded') === 'true'
            || (toggle.tagName === 'SUMMARY' && toggle.parentElement?.matches('[open]:not([data-closing])'));
          setTurnWorkOpen(!closing);
          setTurnWorkInspected(true);
        }
      }}>
      {canCollapseTurnWork && <button
        type="button"
        className="turn-work-toggle"
        aria-controls={workId}
        aria-expanded={turnWorkOpen}
        onClick={() => {
          setTurnWorkInspected(true);
          setTurnWorkOpen(open => !open);
        }}
      >
        <span>{resolvedWorkLabel}</span>
        <ChevronRight size={14} className="activity-chevron" aria-hidden="true" />
      </button>}
      <div className={canCollapseTurnWork ? 'activity-fold turn-work-fold' : 'activity-live-steps'}
        data-open={showWork} inert={!showWork} id={workId}>
        <div className={canCollapseTurnWork ? 'turn-work-steps' : 'activity-live-steps'}>
          {(showWork || turnWorkInspected) && feed}
        </div>
      </div>
    </div>
    {!canCollapseTurnWork && !generating && collapseWork && workLabel && tools.length > 0
      && <p className="turn-work-line">{resolvedWorkLabel}</p>}
    {assistants.map(message => <Fragment key={message.id}>{renderMessage(message === assistant && segments.length ? { ...message, content: remaining.trimStart() } : message)}</Fragment>)}
    {fileDetails}
  </div>;
});
