import { draftTool } from './activityTools';
import { isPlanStateTool } from './planSteps';
import type { Look } from './shellCommand';
import { textBefore } from './messageStream';
import { changedFiles, toolFailed, toolOwner, toolRecord, toolRowKey } from './toolActivity';
import { describeTool, resolvedCall, type ToolWords } from './toolWords';
import type { TurnItem } from './turnItems';
import type { Message, SessionEvent } from './types';

export interface Thought { seq: number; index: number; text: string; durationMs?: number; thinking: boolean }

/** One tool call and what the feed needs to know to place it. */
export interface Step {
  message: Message;
  key: string;
  words: ToolWords;
  run?: string;
  /** Still being written or still running. */
  live: boolean;
  /** Went well, or still may. Anything a person should see is not quiet. */
  quiet: boolean;
}

const SETTLED = ['success', 'completed', 'exited', 'committed', 'ok'];
const cache = new WeakMap<Message, { root?: string; step: Step }>();

export function stepOf(message: Message, root?: string): Step {
  const cached = cache.get(message);
  if (cached && cached.root === root) return cached.step;
  const record = toolRecord(message);
  const request = record.request ?? record;
  const result = record.result ?? {};
  const data = result.data ?? result;
  const process = data.process ?? data;
  const words = describeTool(typeof request.name === 'string' ? request.name : '', request.arguments,
    { root, changes: changedFiles(message), connector: toolOwner(request) });
  const live = message.status === 'streaming';
  const state = process.state ?? data.processState ?? data.processStatus ?? data.status;
  const exit = process.exitCode ?? data.exitCode ?? result.exitCode;
  const processId = process.id ?? data.processId ?? result.processId;
  // A search that found nothing exits with 1. That is an answer, not a failure.
  const empty = exit === 1 && searchedNothing(words, process.stdout ?? data.stdout ?? result.stdout, process.stderr ?? data.stderr ?? result.stderr);
  const undecided = request.decision === 'pending' || request.decision === 'denied';
  const delivers = Boolean(result.artifacts?.length || result.artifactErrors?.length || result._screenshotArtifactIds?.length && words.kind !== 'image'
    || !words.looks && (result._truncated || result._artifactId));
  const quiet = ['streaming', 'complete'].includes(message.status) && Boolean(request.name) && !undecided && !delivers
    && !(toolFailed(record) && !empty) && !process.error && result.status !== 'partial'
    && (exit == null || exit === 0 || empty)
    && (live || !(processId && !state && exit == null) && (!state || SETTLED.includes(state)))
    && !['get_weather', 'weather'].includes(request.name);
  const step = { message, key: toolRowKey(message), words, run: request.runId, live, quiet };
  cache.set(message, { root, step });
  return step;
}

export function searchedNothing(words: ToolWords, stdout: unknown, stderr: unknown): boolean {
  return Boolean(words.looks?.length) && words.looks!.every(look => look.kind === 'search')
    && ![stdout, stderr].some(text => typeof text === 'string' && text.trim());
}

export type FeedEntry =
  | { type: 'note'; key: string; text: string }
  | { type: 'thought'; key: string; thought: Thought }
  | { type: 'compaction'; key: string; events: SessionEvent[] }
  | { type: 'step'; key: string; step: Step };

export type FeedBlock =
  | Exclude<FeedEntry, { type: 'step' }>
  | { type: 'group'; key: string; kind: GroupKind; run?: string; items: (Step | Thought)[]; steps: Step[] }
  | { type: 'history'; key: string; blocks: FeedBlock[]; steps: Step[] };

/** What lets neighbouring steps share one row. */
export type GroupKind = 'look' | 'image' | 'edit' | undefined;

function groupKind(step: Step): GroupKind {
  if (!step.quiet) return undefined;
  if (step.words.kind === 'image') return 'image';
  // Each question to the web is worth reading, and there are never many.
  if (step.words.kind === 'web') return undefined;
  if (step.words.looks) return 'look';
  return step.words.kind === 'edit' && !/^\d+ files$| → /.test(step.words.target) ? 'edit' : undefined;
}

/** Puts notes, thoughts and calls in the order they happened.
 *
 * Text is journaled when its round ends. Until then it is cut at the point where
 * each live call began, so a sentence never jumps over the call it introduced. */
export function orderFeed({ notes, thoughts, tools, items, compactions, content, liveFrom, conversationId, generating, root }: {
  notes: { seq: number; content: string }[];
  thoughts: Thought[];
  /** Calls by journal position. Unjournaled live calls sit at fractions. */
  tools: Map<number, Message>;
  items: TurnItem[];
  compactions: SessionEvent[];
  /** The whole answer so far, and where the part no note covers yet begins. */
  content: string;
  liveFrom: number;
  conversationId: string;
  generating: boolean;
  root?: string;
}): { entries: FeedEntry[]; answerFrom: number; planning: boolean } {
  const placed: { at: number; entry: FeedEntry }[] = [];
  const known = new Set<string>();
  /** Calls on screen that the journal has not placed among the notes yet. */
  const unplaced: { at: number; cut: number }[] = [];
  const add = (at: number, step: Step) => placed.push({ at, entry: { type: 'step', key: step.key, step } });
  for (const [at, message] of tools) {
    const step = stepOf(message, root);
    known.add(step.key);
    if (step.live && isPoll(message)) continue;
    add(at, step);
    const cut = textBefore.get(message.id);
    if (generating && !Number.isInteger(at) && (cut !== undefined || step.live)) unplaced.push({ at, cut: cut ?? content.length });
  }
  // A plan has a card of its own, so writing it gets no row here.
  let planning = false;
  for (const item of items) {
    if (item.kind !== 'tool') continue;
    if (isPlanStateTool(String(item.payload.name ?? ''))) {
      planning ||= generating && item.status === 'running';
      continue;
    }
    // A finished draft stays until its call takes over, so the row never blinks.
    const waiting = generating && (item.status === 'running' || item.status === 'completed' && isLatest(item, items, tools));
    if (!waiting && item.status === 'completed') continue;
    const message = draftTool(item, conversationId, !waiting);
    const step = stepOf(message, root);
    if (known.has(step.key) || hasStarted(item, tools) || waiting && isPoll(message)) continue;
    add(item.seq, step);
    if (waiting) unplaced.push({ at: item.seq, cut: textBefore.get(item.id) ?? content.length });
  }
  notes.forEach((note, index) => placed.push({ at: note.seq, entry: { type: 'note', key: `note-${index}`, text: note.content } }));
  for (const thought of thoughts) placed.push({ at: thought.seq, entry: { type: 'thought', key: `thought-${thought.index}`, thought } });
  if (compactions.length) placed.push({ at: compactions[0].seq, entry: { type: 'compaction', key: 'compactions', events: compactions } });
  let answerFrom = liveFrom;
  let index = notes.length;
  for (const { at, cut } of unplaced.sort((a, b) => a.at - b.at)) {
    const text = content.slice(answerFrom, cut);
    if (!text.trim()) continue;
    placed.push({ at: at - .0001, entry: { type: 'note', key: `note-${index++}`, text: text.trim() } });
    answerFrom = cut;
  }
  return { entries: placed.sort((a, b) => a.at - b.at).map(({ entry }) => entry), answerFrom, planning };
}

/** Models without call IDs are matched by the name they asked for. */
function hasStarted(item: TurnItem, tools: Map<number, Message>) {
  if (typeof item.payload.callId === 'string' && item.payload.callId) return false;
  const plain = (name: unknown) => String(name ?? '').replace(/^workspace_/, '');
  return item.stepId !== undefined && [...tools.values()].some(message => {
    const request = toolRecord(message).request;
    return request?.runId === item.runId && request.stepId === item.stepId && plain(request.name) === plain(item.payload.name);
  });
}

/** Reading a process again updates the row that started it. */
function isPoll(message: Message) {
  const request = toolRecord(message).request ?? {};
  return ['process_poll', 'BashOutput', 'TaskOutput', 'command_status'].includes(resolvedCall(request.name, request.arguments).name);
}

/** Whether nothing has happened since this draft's own round. */
function isLatest(item: TurnItem, items: TurnItem[], tools: Map<number, Message>) {
  return items.every(other => other.runId !== item.runId || other.round <= item.round)
    && [...tools.keys()].every(at => at < item.seq || toolRecord(tools.get(at)!).request?.stepId === item.stepId);
}

/** Folds neighbours that did the same kind of thing into one row. A group only
 * ever gains steps, so rows do not regroup while a run continues. */
export function groupFeed(entries: FeedEntry[]): FeedBlock[] {
  const blocks: FeedBlock[] = [];
  let held: Extract<FeedEntry, { type: 'thought' }>[] = [];
  const release = () => { blocks.push(...held); held = []; };
  for (const entry of entries) {
    if (entry.type === 'thought') { held.push(entry); continue; }
    if (entry.type !== 'step') { release(); blocks.push(entry); continue; }
    const { step } = entry;
    const kind = groupKind(step);
    const last = blocks[blocks.length - 1];
    const joins = kind && last?.type === 'group' && last.kind === kind && last.run === step.run
      && (kind !== 'edit' || last.steps[0].words.target === step.words.target);
    if (joins) {
      // Thinking between two looks is part of looking around.
      last.items.push(...held.map(({ thought }) => thought), step);
      last.steps.push(step);
      held = [];
    } else {
      release();
      blocks.push({ type: 'group', key: step.key, kind, run: step.run, items: [step], steps: [step] });
    }
  }
  release();
  return blocks;
}

/** While a run is live, a stretch without notes shows this many rows. */
const RECENT = 6;
/** A finished turn is read from its start, so only very long stretches fold. */
const LONG = 24;

/** Folds the older rows of a long stretch. Every row counts toward the limit,
 * so a call that fails or a row someone opens never moves the others, but
 * neither of those is ever folded itself. */
export function foldHistory(blocks: FeedBlock[], live: boolean, inspecting: ReadonlySet<string>): FeedBlock[] {
  const result: FeedBlock[] = [];
  let stretch: FeedBlock[] = [];
  const stays = (block: FeedBlock) => block.type === 'group'
    ? block.steps.some(step => !step.quiet || step.live || inspecting.has(step.key))
    : block.type === 'thought' && (block.thought.thinking || inspecting.has(String(block.thought.seq)));
  const settle = () => {
    const excess = stretch.filter(block => block.type === 'group').length - (live ? RECENT : LONG);
    let taken = 0;
    const end = excess < (live ? 1 : 3) ? 0 : stretch.findIndex(block => block.type === 'group' && ++taken === excess) + 1;
    let older: FeedBlock[] = [];
    const fold = () => {
      const steps = older.flatMap(block => block.type === 'group' ? block.steps : []);
      if (steps.length) result.push({ type: 'history', key: `history-${steps[0].key}`, blocks: older, steps });
      else result.push(...older);
      older = [];
    };
    for (const block of stretch.slice(0, end)) {
      if (stays(block)) { fold(); result.push(block); } else older.push(block);
    }
    fold();
    result.push(...stretch.slice(end));
    stretch = [];
  };
  let run: string | undefined;
  for (const block of blocks) {
    if (block.type !== 'group' && block.type !== 'thought') { settle(); result.push(block); continue; }
    if (block.type === 'group') {
      if (stretch.some(other => other.type === 'group') && block.run !== run) settle();
      run = block.run;
    }
    stretch.push(block);
  }
  settle();
  return result;
}

/** "Read 12 files, edited 3 files, ran 4 commands" for a stretch of work. */
export function stepsSummary(steps: readonly Step[]): string {
  const looks: Look[] = [];
  const edited = new Set<string>();
  let commands = 0, saved = 0, other = 0;
  for (const { words } of steps) {
    if (words.looks) looks.push(...words.looks);
    else if (words.kind === 'edit') edited.add(words.target);
    else if (words.kind === 'command') commands++;
    else if (words.kind === 'memory') saved++;
    else other++;
  }
  const count = (kind: Look['kind'], unique: boolean) => {
    const found = looks.filter(look => look.kind === kind);
    return unique ? new Set(found.map(look => look.target)).size : found.length;
  };
  const parts = ([
    ['read', count('read', true), 'file', 'files'],
    ['ran', count('search', false), 'search', 'searches'],
    ['listed', count('folder', true), 'folder', 'folders'],
    ['ran', count('web', false), 'web search', 'web searches'],
    ['opened', count('page', false), 'web page', 'web pages'],
    ['viewed', count('image', true), 'image', 'images'],
    ['edited', edited.size, 'file', 'files'],
    ['ran', commands, 'command', 'commands'],
    ['used memory', saved, 'time', 'times'],
    ['took', other + count('git', false), 'other step', 'other steps'],
  ] as const).filter(([, amount]) => amount > 0).map(([verb, amount, one, many]) => `${verb} ${amount} ${amount === 1 ? one : many}`);
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
