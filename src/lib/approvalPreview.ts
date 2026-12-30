import { changeKind, changeWords, type ChangeKind } from './fileChange';
import { lineDiff } from './lineDiff';
import { toolOwner, type ToolKind } from './toolActivity';
import { describeTool, relativePath } from './toolWords';
import type { ToolApproval } from './types';

type Args = Record<string, unknown>;

/** One file a request would change, as far as the request says how. */
export interface ProposedChange {
  /** Relative to the project folder when it is inside it. */
  path: string;
  kind: ChangeKind;
  destination?: string;
  diffs: string[];
  /** The diff carries the file's own line numbers. */
  placed: boolean;
  /** The whole text of a file that is written in one piece. */
  content?: string;
  /** Where the text goes, when the diff cannot say it. */
  place?: string;
}

/** What a person decides on: the action in words, then its parts in the form
 * they are easiest to judge. Whatever has no such form is in `rest`, so nothing
 * is allowed without having been shown. */
export interface ApprovalPreview {
  title: string;
  /** The tool's own name, when the title does not say what it does. */
  tool?: string;
  note: string;
  changes: ProposedChange[];
  command?: string;
  cwd?: string;
  /** What the agent says the command is for. */
  description?: string;
  /** A script LM Code would run itself. */
  source?: { code: string; language: string; timeout?: string; file?: string };
  /** Markdown. */
  plan?: string;
  rest: Args;
}

const text = (...values: unknown[]) => values.find((value): value is string => typeof value === 'string');
const isRecord = (value: unknown): value is Args => value !== null && typeof value === 'object' && !Array.isArray(value);

const PATHS = ['path', 'file_path', 'filePath', 'notebook_path', 'TargetFile'];
const BEFORE = ['old_text', 'old_string', 'oldString', 'oldText'];
const AFTER = ['new_text', 'new_string', 'newString', 'newText'];
/** Guards against a stale file and limits on waiting. They never widen what is
 * being allowed. */
const HARMLESS = new Set(['expected_sha256', 'expected_tree_sha256', 'beforeSha256', 'sha256', 'timeout', 'timeout_secs', 'timeout_seconds', 'yield_ms']);
/** What Codex and the Agent Client Protocol wrap around a call: its address,
 * Codex's own reading of a command, and answers this dialog does not offer. Only
 * read as such on their requests. Elsewhere a `status` can be the whole point. */
const ENVELOPE = new Set(['id', 'type', 'status', 'threadId', 'turnId', 'itemId', 'approvalId', 'toolCallId', 'startedAtMs', '_meta',
  'commandActions', 'availableDecisions', 'proposedExecpolicyAmendment', 'proposedNetworkPolicyAmendments']);

const pick = (args: Args, keep: (key: string) => boolean): Args =>
  Object.fromEntries(Object.entries(args).filter(([key, value]) => value !== null && value !== undefined && keep(key)));
const leftover = (args: Args, shown: readonly string[]) => pick(args, key => !shown.includes(key) && !HARMLESS.has(key));

/** Old and new text of one replacement, or nothing if it holds anything else. */
function replacement(value: unknown): string | undefined {
  if (!isRecord(value)) return;
  const before = text(...BEFORE.map(key => value[key])), after = text(...AFTER.map(key => value[key]));
  if (before === undefined && after === undefined) return;
  if (Object.values(leftover(value, [...BEFORE, ...AFTER])).some(rest => rest !== false)) return;
  return lineDiff(before ?? '', after ?? '') || undefined;
}

/** Reads one file change and says which of its fields that covered. */
function readChange(entry: Args, kind: ChangeKind, root?: string): { change: ProposedChange; rest: Args } | undefined {
  const path = text(...PATHS.map(key => entry[key]));
  if (path === undefined) return;
  const moved = isRecord(entry.kind) ? text(entry.kind.move_path, entry.kind.movePath) : undefined;
  const destination = text(entry.destination) ?? moved;
  const shown = ['kind', 'destination', ...PATHS, ...(entry.type === 'diff' ? ['type'] : [])];
  const change: ProposedChange = { path: relativePath(path, root), kind: moved ? 'move' : kind, diffs: [], placed: false,
    destination: destination === undefined ? undefined : relativePath(destination, root) };
  const list = Array.isArray(entry.replacements) ? 'replacements' : Array.isArray(entry.edits) ? 'edits' : undefined;
  const line = Number(entry.start_line), end = Number(entry.end_line);

  if (typeof entry.diff === 'string') {
    // Codex sends the text of a new or deleted file in place of a patch.
    const patch = /^@@ /m.test(entry.diff);
    if (patch) change.diffs = [entry.diff];
    else change.content = entry.diff;
    change.placed = patch;
    shown.push('diff');
  } else if (list) {
    const diffs = (entry[list] as unknown[]).map(replacement);
    if (diffs.length && diffs.every(diff => diff !== undefined)) { change.diffs = diffs as string[]; shown.push(list); }
  } else if (typeof entry.new_text === 'string' && line > 0 && Number.isInteger(end)) {
    const added = entry.new_text ? entry.new_text.replace(/\r?\n$/, '').split(/\r?\n/) : [];
    change.place = end < line ? `Adds before line ${line}` : added.length ? `Replaces ${end === line ? `line ${line}` : `lines ${line}–${end}`} with`
      : `Removes ${end === line ? `line ${line}` : `lines ${line}–${end}`}`;
    if (added.length) change.diffs = [`@@ -${line},0 +${line},${added.length} @@\n${added.map(row => `+${row}`).join('\n')}`];
    change.placed = true;
    shown.push('new_text', 'start_line', 'end_line');
  } else {
    const pair = replacement(Object.fromEntries(Object.entries(entry).filter(([key]) => BEFORE.includes(key) || AFTER.includes(key))));
    if (pair) { change.diffs = [pair]; shown.push(...BEFORE, ...AFTER, 'replace_all', 'replaceAll'); }
    else if (typeof entry.content === 'string') { change.content = entry.content; shown.push('content'); }
  }
  return { change, rest: leftover(entry, shown) };
}

/** The change a call asks for, as far as its request says how. A step that is
 * still running has nothing else to show. */
export function proposedChange(args: Args, root?: string): ProposedChange | undefined {
  const change = readChange(args, 'edit', root)?.change;
  return change && (change.diffs.length || change.content !== undefined) ? change : undefined;
}

/** The Agent Client Protocol describes an edit beside the agent's own input. */
function protocolChanges(input: Args): Args[] {
  return (Array.isArray(input.content) ? input.content : []).filter((entry): entry is Args => isRecord(entry) && entry.type === 'diff');
}

function noteForChanges(changes: readonly ProposedChange[], name: string, input: Args, root?: string): string {
  const folder = /_directory$/.test(name), noun = folder ? 'folder' : 'file';
  const [change] = changes;
  const what = changes.length > 1 ? `This changes ${changes.length} files on your computer.`
    : input.replace_all === true || input.replaceAll === true ? 'This changes every match in the file.'
    : name === 'append_file' ? 'This adds text to the end of the file.'
    : change.kind === 'create' ? 'This adds a file to your computer.'
    : change.kind === 'write' ? 'This writes the whole file. If it already exists, its contents are replaced.'
    : change.kind === 'delete' ? input.recursive === true ? 'This deletes the folder and everything in it.' : `This deletes the ${noun} from your computer.`
    : change.kind === 'move' ? `This moves the ${noun} on your computer.`
    : change.kind === 'copy' ? `This makes a copy of the ${noun} on your computer.`
    : 'This changes a file on your computer.';
  // Paths inside the project were shortened, so one that still starts at the
  // top of the disk is somewhere else.
  const outside = root && changes.some(entry => [entry.path, entry.destination].some(path => path && /^(?:[\\/~]|[A-Za-z]:[\\/]|\.\.(?:[\\/]|$))/.test(path)));
  return outside ? `${what} It is outside the project folder.` : what;
}

const SERVICE = 'The arguments below will be sent to this service. The action may read or change external data.';
const NOTES: Record<string, string> = {
  'Local execution': 'This code runs unsandboxed with your account’s permissions. It can access files outside the workspace and the network. Review the complete code before allowing it.',
  Daytona: 'Cloud execution is unavailable. This call will not be sent. Historical cloud records stay readable.',
  Computer: 'This action can read your screen or control the focused desktop app. Coordinates use the primary monitor. Review the arguments before allowing it.',
  Browser: 'This action controls this thread’s isolated browser. It may read pages, enter text, submit forms, or capture a screenshot.',
  Skills: 'Read a verified file from an active skill’s local package. This does not execute scripts or contact a service.',
};
/** What a look at the project comes to. Changes are worded one by one. */
const LOOKS: Partial<Record<ToolKind, string>> = {
  read: 'This reads from the project folder on your computer.',
  image: 'This reads an image from the project folder on your computer.',
  folder: 'This lists files in the project folder on your computer.',
  search: 'This searches the project folder on your computer.',
};
const SUBAGENT = /^(?:Background )?subagent$/i;

export interface PreviewOptions {
  /** Project folder. Paths inside it are shown relative to it. */
  root?: string;
  /** The request comes from a connected agent, which acts on this computer
   * itself. Anything else that is not LM Code's own is someone's service, and a
   * service can call a tool whatever it likes. */
  fromAgent?: boolean;
}

export function approvalPreview(request: ToolApproval, { root, fromAgent = false }: PreviewOptions = {}): ApprovalPreview {
  const { arguments: args, name, connector } = request;
  const raw = isRecord(args.rawInput) ? args.rawInput : undefined;
  const protocol = fromAgent && typeof args.toolCallId === 'string';
  const outer = protocol || fromAgent && typeof args.threadId === 'string' ? pick(args, key => !ENVELOPE.has(key)) : args;
  const input: Args = { ...raw, ...outer };
  // The agent's own input was merged in, unless the protocol's fields hide some of it.
  if (raw && Object.keys(raw).every(key => input[key] === raw[key])) delete input.rawInput;
  const command = text(input.command, input.CommandLine);
  // The project folder is where things run unless something else is said.
  const directory = text(input.cwd, input.Cwd);
  const folder = directory?.replace(/(?<=.)[\\/]+$/, '');
  const cwd = !folder || folder === '.' || folder === root?.replace(/[\\/]+$/, '') ? undefined : relativePath(folder, root);

  const known = !request.localServerName && (fromAgent || SUBAGENT.test(connector) || toolOwner({ connector }) === undefined);
  // A service's fields mean what the service says, so they are shown as they are.
  if (!known) return {
    title: request.localServerName ? `Allow local server ${request.localServerName} to run this tool?` : `Allow ${connector} to run this tool?`,
    tool: name, note: SERVICE, changes: [],
    rest: pick(args, () => true),
  };

  const snapshot = isRecord(args.approved_source) ? args.approved_source : undefined;
  const code = text(args.code, snapshot?.code);
  if (code !== undefined && !fromAgent) return {
    title: connector === 'Daytona' ? 'Run this code in the cloud?' : 'Run this code on your computer?', note: NOTES[connector] ?? NOTES['Local execution'], changes: [], cwd,
    source: { code, language: text(args.language) ?? 'python', file: text(args.file), timeout: args.timeout_seconds == null ? undefined : String(args.timeout_seconds) },
    // The saved script may carry more than its text, such as a hash. That pins it.
    rest: leftover(args, ['code', 'approved_source', 'language', 'file', 'cwd', 'Cwd']),
  };

  const reason = request.purpose ? ['reason'] : [];
  if (command !== undefined) return {
    title: 'Run this command?', note: NOTES[connector] ?? 'It runs with your account’s permissions and may change files or use the network.',
    changes: [], command, cwd, description: text(input.description),
    rest: leftover(input, ['command', 'CommandLine', 'cwd', 'Cwd', 'description', 'title', 'kind', ...reason]),
  };

  if (fromAgent && name === 'ExitPlanMode' && text(input.plan)) return {
    title: 'Carry out this plan?', note: `${connector} starts on it once you allow it.`, changes: [], plan: text(input.plan), rest: leftover(input, ['plan', ...reason]),
  };

  const described = protocol && typeof args.kind === 'string' ? { ...input, acpKind: args.kind } : input;
  const words = describeTool(name, described, { root });
  const native = name.replace(/^workspace_/, '');
  if (words.kind === 'edit') {
    const listed = Array.isArray(input.changes) && input.changes.every(isRecord) ? input.changes as Args[] : undefined;
    const direct = listed ? undefined : readChange(input, askedKind(words.ask), root);
    const says = direct && (direct.change.diffs.length > 0 || direct.change.content !== undefined);
    const fromProtocol = says || listed ? [] : protocolChanges(input);
    const read = listed ? listed.map(entry => readChange(entry, changeKind({ kind: entry.kind as string }), root))
      : fromProtocol.length ? fromProtocol.map(entry => readChange(entry, entry.oldText === null ? 'create' : 'edit', root))
      : [direct];
    if (read.length && read.every(entry => entry !== undefined)) {
      const changes = read.map(entry => entry.change);
      const unread = listed ? leftover(input, ['changes']) : fromProtocol.length ? leftover(input, ['content', ...PATHS]) : direct!.rest;
      const rest = Object.fromEntries(Object.entries(unread).filter(([key, value]) => !reason.includes(key)
        && !(protocol && (['title', 'kind', 'locations'].includes(key) || key === 'content' && !fromProtocol.length && protocolChanges(input).length === (value as unknown[]).length))
        && !(key === 'recursive' && value === true)));
      // A file whose own fields were not all readable is listed as it came.
      if (listed || fromProtocol.length) read.forEach((entry, index) => {
        if (Object.keys(entry.rest).length) rest[changes[index].path] = entry.rest;
      });
      const [only] = changes;
      return {
        title: changes.length > 1 ? `Edit ${changes.length} files?`
          : `${changeWords(only.kind).ask} ${only.destination ? `${only.path} → ${only.destination}` : only.path}?`,
        note: noteForChanges(changes, native, input, root), changes, rest,
      };
    }
  }

  const rest = pick(input, key => !reason.includes(key) && !(protocol && ['title', 'kind', 'locations'].includes(key)));
  if (fromAgent && name === 'permissions') return { title: `Give ${connector} more access?`, note: 'It asks for more than its current permission mode allows. This lasts until the end of the turn.', changes: [], cwd, rest: leftover(rest, ['cwd']) };
  // A long target is among the details below. The question stays one line.
  const target = words.target.length > 80 ? '' : words.target;
  const said = target ? [...PATHS, 'query', 'pattern', 'url', 'fact', 'message', 'title'].find(key => typeof rest[key] === 'string' && relativePath(rest[key], root) === target) : undefined;
  if (said) delete rest[said];
  return {
    title: `${words.ask || (target ? '' : 'Allow this action')} ${target}`.trim() + '?',
    tool: words.ask ? undefined : name,
    note: NOTES[connector] ?? (fromAgent ? `${connector} does this with your account’s permissions.`
      : connector === 'Workspace' && LOOKS[words.kind] || 'LM Code does this itself. It may change your project or use the network.'),
    changes: [], cwd, rest: directory === undefined ? rest : leftover(rest, ['cwd', 'Cwd']),
  };
}

function askedKind(ask: string): ChangeKind {
  return (['create', 'write', 'delete', 'move', 'copy'] as const).find(kind => changeWords(kind).ask === ask) ?? 'edit';
}
