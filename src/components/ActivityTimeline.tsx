import { Fragment, memo, useCallback, useContext, useEffect, useId, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Message, SessionEvent } from '../lib/types';
import { ActivityBatch } from './ActivityBatch';
import { ActivityHistory } from './ActivityHistory';
import { LivePane } from './LivePane';
import { LiveStatus } from './LiveStatus';
import { Presence } from './Presence';
import { ReasoningDisclosure } from './ReasoningDisclosure';
import { foldHistory, groupFeed, orderFeed, type FeedBlock, type Step, type Thought } from '../lib/activityFeed';
import { ActivityRoot } from '../lib/activityRoot';
import { activitySegments, activityTools, sequencedTools } from '../lib/activityTools';
import { useChatSettings } from '../lib/chatSettings';
import { Streaming, visibleAnswer } from '../lib/responseStreaming';
import { useStepAnnouncements } from '../hooks/useStepAnnouncements';
import { toolRecord, toolRowKey } from '../lib/toolActivity';
import { reduceTurnItems, type TurnItem } from '../lib/turnItems';
export { activityTools } from '../lib/activityTools';
export { useSessionActivity } from '../hooks/useSessionActivity';

/** The status line's words. Keep the object while they are unchanged. */
export interface LiveWords { label?: string; phase?: string; waiting?: boolean; /** Who the run is waiting for when nothing arrives. */ from?: string }

const sameThought = (a: Thought | undefined, b: Thought) =>
  a && a.seq === b.seq && a.text === b.text && a.durationMs === b.durationMs && a.thinking === b.thinking;

/** How long an answer the run took back takes to fold away. */
const WITHDRAWAL = 240;

/** The harness can take back a drafted answer, because work it promised is still
 * open. The text stays until it has folded away, or until new text arrives, so
 * the thread closes over it instead of jumping. */
function useWithdrawn(content: string, shown: string, live: boolean): string | undefined {
  const last = useRef({ content, shown });
  const [held, setHeld] = useState<{ content: string; text: string }>();
  const before = last.current;
  if (before.content !== content || before.shown !== shown) {
    last.current = { content, shown };
    if (live && content.length < before.content.length && before.content.startsWith(content) && before.shown.trim()) setHeld({ content, text: before.shown });
  }
  useEffect(() => {
    if (!held) return;
    const timer = setTimeout(() => setHeld(undefined), WITHDRAWAL);
    return () => clearTimeout(timer);
  }, [held]);
  return live && held?.content === content ? held.text : undefined;
}

export const ActivityTimeline = memo(function ActivityTimeline({ searchHit, findText, events, messages, renderMessage, renderTool, generating = false, waiting = false, status, isFollowing, workLabel, turnItems, turnTools, fileDetails, completed, collapseWork = false }: {
  events: SessionEvent[]; messages: Message[];
  renderMessage: (message: Message, variant?: 'commentary') => ReactNode; renderTool: (message: Message) => ReactNode;
  generating?: boolean;
  waiting?: boolean;
  /** What the run reports while no row on screen says it. */
  status?: LiveWords;
  /** Whether the reader is at the end of the thread. Someone reading the steps keeps them open. */
  isFollowing?: () => boolean;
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
  const root = useContext(ActivityRoot);
  const inspectedRows = useRef(new Set<string>());
  // Rows are memoized, so everything passed to them keeps its identity.
  const [, inspected] = useReducer((count: number) => count + 1, 0);
  const inspect = useCallback((keys: string[]) => {
    const known = inspectedRows.current.size;
    keys.forEach(key => inspectedRows.current.add(key));
    // What the row shows from now on does not have to be shown below it.
    if (inspectedRows.current.size !== known) inspected();
  }, []);
  const inspectSteps = useCallback((steps: Step[]) => inspect(steps.map(step => step.key)), [inspect]);
  const inspectThought = useCallback((seq: number) => inspect([String(seq)]), [inspect]);
  const notes = useRef(new Map<string, Message>());
  const thoughtCache = useRef<Thought[]>([]);
  const [turnWorkOpen, setTurnWorkOpen] = useState(false);
  const [turnWorkInspected, setTurnWorkInspected] = useState(false);
  const wasGenerating = useRef(generating);
  if (wasGenerating.current !== generating) {
    wasGenerating.current = generating;
    if (!generating && !turnWorkOpen && isFollowing?.() === false) setTurnWorkOpen(true);
  }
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
  const finished = completed ?? events.some(e => e.eventType === 'turn_end');
  const content = assistant?.content ?? '';
  const reasoningActive = generating && !waiting;
  const segments = assistant && assistants.length === 1 && assistant.presentation?.format !== 'openui' ? activitySegments(events, content) : [];
  let liveFrom = 0;
  for (const segment of segments) liveFrom = content.indexOf(segment.content, liveFrom) + segment.content.length;

  // Only use per-round ordering when the journal is an exact prefix of the
  // persisted/live text. Older or partial journals otherwise risk omitting or
  // duplicating thought. Any unfinished current round remains a trailing card.
  const typedThoughts = useMemo(() => typedItems.filter(item => item.kind === 'reasoning' && typeof item.payload.text === 'string' && item.payload.text.length > 0)
    .map(item => ({ seq: item.seq, text: item.payload.text as string, durationMs: item.durationMs, running: item.status === 'running' })), [typedItems]);
  const legacyThoughts = [...new Map(events.filter(e => e.eventType === 'reasoning').map(e => [e.seq, e])).values()]
    .sort((a, b) => a.seq - b.seq)
    .flatMap(event => {
      if (!event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) return [];
      const payload = event.payload as { text?: unknown; durationMs?: unknown };
      if (typeof payload.text !== 'string' || !payload.text) return [];
      const durationMs = typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) && payload.durationMs >= 0 ? payload.durationMs : undefined;
      return [{ seq: event.seq, text: payload.text, durationMs, running: false }];
    });
  // A journal write can fail after a typed item started. Once the turn ends,
  // prefer a complete legacy round over an unterminated partial item.
  const typedIncomplete = !generating && typedThoughts.some(item => item.running);
  const usingTyped = typedThoughts.length > 0 && !(typedIncomplete && legacyThoughts.length);
  const recordedThoughts = usingTyped ? typedThoughts : legacyThoughts;
  const recordedText = recordedThoughts.map(thought => thought.text).join('');
  const recorded = assistants.length === 1 && recordedText && (reasoning.startsWith(recordedText) || (usingTyped && recordedText.startsWith(reasoning)))
    ? recordedThoughts : [];
  const unrecorded = !recorded.length ? reasoning : reasoning.startsWith(recordedText) ? reasoning.slice(recordedText.length) : '';

  const toolBySeq = useMemo(() => sequencedTools(events, tools), [events, tools]);
  const compactions = events.filter(e => e.eventType === 'compaction');
  const thoughts: Thought[] = recorded.map((thought, index) => ({ seq: thought.seq, index, text: thought.text, durationMs: thought.durationMs, thinking: false }));
  const lastThought = thoughts[thoughts.length - 1];
  const continues = Boolean(unrecorded && lastThought && recorded[recorded.length - 1].running && reasoningActive);
  if (continues) lastThought.text += unrecorded;
  // Reasoning the journal has not placed yet: before any answer text, which is
  // rendered after the feed, and before the calls this round has started.
  else if (unrecorded.trim()) {
    const live = generating ? [...toolBySeq.keys()].find(at => !Number.isInteger(at)) : undefined;
    const at = recorded.length || generating ? live === undefined ? Infinity : live - .001 : -Infinity;
    thoughts.push({ seq: at, index: recorded.length, text: unrecorded, durationMs: recorded.length ? undefined : reasoningMs, thinking: false });
  }
  const { entries, answerFrom, planning } = orderFeed({ notes: segments, thoughts, tools: toolBySeq, items: typedItems, compactions, content, liveFrom,
    conversationId: events[0]?.conversationId ?? messages[0]?.conversationId ?? '', generating, root });
  const remaining = content.slice(answerFrom);
  const visible = visibleAnswer(remaining, useContext(Streaming), generating);
  const withdrawn = useWithdrawn(content, remaining, generating);
  // Only the newest thing on screen can still be in progress.
  const tail = entries[entries.length - 1];
  const thinking = reasoningActive && !remaining.trim() && tail?.type === 'thought';
  thoughts.forEach((thought, index) => {
    const next = thinking && tail.type === 'thought' && tail.thought === thought ? { ...thought, thinking: true } : thought;
    const prior = thoughtCache.current[index];
    thoughtCache.current[index] = sameThought(prior, next) ? prior : next;
  });
  for (const entry of entries) if (entry.type === 'thought') entry.thought = thoughtCache.current[entry.thought.index];

  const target = searchHit ? tools.find(tool => tool.id === searchHit) : undefined;
  const inspecting = target ? new Set([...inspectedRows.current, toolRowKey(target)]) : inspectedRows.current;
  const grouped = groupFeed(entries);
  const blocks = collapseWork ? foldHistory(grouped, generating, inspecting) : grouped;
  const { toolCallsInChat, screenReaderAnnouncements } = useChatSettings();
  useStepAnnouncements(screenReaderAnnouncements, generating, entries, segments.length);

  // A row arrives once. Moving into a group or a fold later is not an arrival.
  const arrivals = useRef<Map<string, boolean> | null>(null);
  const firstRender = !arrivals.current;
  arrivals.current ??= new Map();
  const arrives = (key: string) => {
    if (!arrivals.current!.has(key)) arrivals.current!.set(key, generating && !firstRender);
    return arrivals.current!.get(key)!;
  };
  for (const entry of entries) arrives(entry.key);

  const renderBlock = useCallback((block: FeedBlock, arriving = false): ReactNode => {
    if (block.type === 'group') return <ActivityBatch key={`tool-${block.key}`} arriving={arriving} items={block.items} steps={block.steps} kind={block.kind}
      searchHit={searchHit} onInspect={inspectSteps} onInspectThought={inspectThought} renderTool={renderTool} />;
    if (block.type === 'thought') return <ReasoningDisclosure key={block.key} arriving={arriving} seq={block.thought.seq} onInspect={inspectThought}
      text={block.thought.text} durationMs={block.thought.durationMs} active={block.thought.thinking} />;
    if (block.type === 'compaction') return <details className="activity-compaction" key={block.key}>
      <summary>Context compacted{block.events.length > 1 ? ` ×${block.events.length}` : ''}</summary>
      {block.events.map(event => {
        const artifact = (event.payload as { artifact?: unknown } | null)?.artifact;
        return <p key={event.id}>{typeof artifact === 'string' ? artifact : 'Older activity was summarized.'}</p>;
      })}
    </details>;
    return null;
  }, [searchHit, inspectSteps, inspectThought, renderTool]);

  const feed = blocks.map(block => {
    if (block.type === 'history') return <ActivityHistory key={block.key} steps={block.steps} blocks={block.blocks} renderBlock={renderBlock} />;
    if (block.type !== 'note') return renderBlock(block, arrives(block.key));
    let note = notes.current.get(block.key);
    // `findRanges` reads this suffix to find the message a note belongs to.
    const id = `${assistant!.id}-round-${block.key.replace('note-', '')}`;
    if (note?.id !== id || note.content !== block.text) {
      note = { ...assistant!, id, content: block.text, reasoning: '', status: 'complete', presentation: undefined, metrics: null, error: null };
      notes.current.set(block.key, note);
    }
    return <Fragment key={block.key}>{renderMessage(note, 'commentary')}</Fragment>;
  });

  /** What the reader asked not to see. Failures and questions always stay, and so does everything in the folded work. */
  const omitted = (block: FeedBlock | undefined) => {
    if (!block || !collapseWork || toolCallsInChat === 'all' || searchHit) return false;
    return block.type === 'group' || block.type === 'history' ? block.steps.every(step => step.quiet) : toolCallsInChat === 'zen';
  };
  const steps = entries.flatMap(entry => entry.type === 'step' ? [entry.step] : []);
  const busy = steps.some(step => step.live);
  // What the newest row is producing, unless that row is open and shows all of it.
  const working = generating && collapseWork && !waiting && !remaining.trim();
  const newest = working && busy ? [...steps].reverse().find(step => step.live) : undefined;
  const newestBlock = newest && blocks.find(block => block.type === 'group' && block.steps.includes(newest));
  const quietly = newest ? omitted(newestBlock) : thinking && toolCallsInChat === 'zen' && collapseWork;
  const producing = quietly ? undefined : working && thinking && tail.type === 'thought' ? { id: tail.key, block: tail.key, open: inspecting.has(String(tail.thought.seq)) }
    : newest && { id: newest.key, block: newestBlock?.key, open: inspecting.has(newest.key) };
  // A pane folds where it stood, while the next one grows under its own row.
  const panes = useRef<{ id: string; block?: string }[]>([]);
  const lastPane = panes.current[panes.current.length - 1];
  if (producing && lastPane?.id !== producing.id) panes.current = [...panes.current.slice(-1), producing];
  else if (producing) lastPane.block = producing.block;
  const paneOf = (pane: { id: string }) => <LivePane key={`pane-${pane.id}`}
    thought={producing && !producing.open && pane.id === producing.id && tail.type === 'thought' && tail.key === pane.id ? tail.thought : undefined}
    step={producing && !producing.open && newest?.key === pane.id && pane.id === producing.id ? newest : undefined} />;
  const hasActiveRequirement = tools.some(tool => {
    if (tool.status === 'streaming') return true;
    const record = toolRecord(tool);
    if (record.request?.decision === 'pending') return true;
    const data = record.result?.data ?? record.result ?? {};
    const proc = data.process ?? data;
    return !finished && (proc.state ?? data.processState) === 'running';
  }) || !finished && busy;
  // Never fold the only copy of a response, even with a partial journal.
  const canCollapseTurnWork = Boolean(collapseWork && !generating && remaining.trim() && feed.length && !hasActiveRequirement);
  // Opening the finished work shows all of it.
  const listed = canCollapseTurnWork ? feed : feed.map((row, index) => omitted(blocks[index]) ? null : row);
  const log = panes.current.length ? blocks.flatMap((block, index) => [listed[index], ...panes.current.filter(pane => pane.block === block.key).map(paneOf)])
    .concat(panes.current.filter(pane => !blocks.some(block => block.key === pane.block)).map(paneOf)) : listed;
  const stepCount = `${tools.length} ${tools.length === 1 ? 'step' : 'steps'}`;
  const resolvedWorkLabel = !workLabel ? `Worked · ${stepCount}`
    : tools.length && !workLabel.includes('·') ? `${workLabel} · ${stepCount}` : workLabel;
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
  // Steps stay mounted while they fold, so the height has something to close over.
  const [folded, setFolded] = useState(!showWork);
  useEffect(() => {
    const settle = setTimeout(() => setFolded(!showWork), showWork ? 0 : 800);
    return () => clearTimeout(settle);
  }, [showWork]);
  // Keep the same element hierarchy when a live turn finishes so an inspector
  // opened by the user retains its tab, focus and scroll position.
  return <div className="activity-feed">
    <div className="turn-work" data-folds={canCollapseTurnWork} data-open={showWork}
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
      <div className="activity-fold turn-work-fold" data-open={showWork} inert={!showWork} id={workId}>
        <div className="turn-work-steps">
          {(showWork || turnWorkInspected || !folded) && log}
        </div>
      </div>
    </div>
    {!canCollapseTurnWork && !generating && collapseWork && workLabel && tools.length > 0
      && <p className="turn-work-line">{resolvedWorkLabel}</p>}
    <div className="turn-answer" data-withdrawn={withdrawn !== undefined || undefined}><div>
      {assistants.map(message => <Fragment key={message.id}>{renderMessage(message === assistant && (answerFrom || withdrawn !== undefined)
        ? { ...message, content: (withdrawn ?? remaining).trimStart() } : message)}</Fragment>)}
    </div></div>
    {generating && collapseWork && <LiveStatus {...status}
      label={status?.label ?? (planning ? 'Updating the plan' : quietly && newest ? [newest.words.live, newest.words.target].filter(Boolean).join(' ') : undefined)}
      covered={quietly ? undefined : thinking ? 'row' : busy ? 'steps' : undefined} answer={planning || quietly ? 0 : visible.trim().length} started={steps.length > 0} />}
    <Presence show={Boolean(fileDetails)}>{fileDetails}</Presence>
  </div>;
});
