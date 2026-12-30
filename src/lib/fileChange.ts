import type { ChangedFile } from './toolActivity';

/** How a row words one kind of file change: requested, running, finished. */
const WORDS = {
  create: { ask: 'Create', live: 'Creating', done: 'Created', draft: 'Preparing new file' },
  write: { ask: 'Write', live: 'Writing', done: 'Wrote', draft: 'Preparing file' },
  edit: { ask: 'Edit', live: 'Editing', done: 'Edited', draft: 'Preparing edit' },
  delete: { ask: 'Delete', live: 'Deleting', done: 'Deleted', draft: 'Preparing to delete' },
  move: { ask: 'Move', live: 'Moving', done: 'Moved', draft: 'Preparing to move' },
  copy: { ask: 'Copy', live: 'Copying', done: 'Copied', draft: 'Preparing to copy' },
};
export type ChangeKind = keyof typeof WORDS;
export const changeWords = (kind: ChangeKind) => WORDS[kind];

/** One vocabulary for the names LM Code and connected agents record. Codex
 * wraps the name in an object while a change is still being made. */
export function changeKind(change: Pick<ChangedFile, 'destination'> & { kind: ChangedFile['kind'] | { type?: string } }): ChangeKind {
  if (change.destination) return 'move';
  switch (typeof change.kind === 'object' ? change.kind?.type : change.kind) {
    case 'create': case 'add': case 'added': return 'create';
    case 'delete': case 'deleted': case 'remove': case 'removed': return 'delete';
    case 'move': case 'rename': case 'renamed': return 'move';
    case 'copy': case 'copied': return 'copy';
    // A whole-file write that did not say whether the file already existed.
    case 'write': return 'write';
    default: return 'edit';
  }
}

const REQUESTS: [RegExp, ChangeKind][] = [
  [/^delete_/, 'delete'],
  [/^move_/, 'move'],
  [/^copy_/, 'copy'],
  [/^create_/, 'create'],
  [/^(?:Write|write_to_file|write_file|write_file_base64|file_write)$/, 'write'],
];

function sharedKind(changes: readonly Pick<ChangedFile, 'kind' | 'destination'>[]): ChangeKind | undefined {
  if (!changes.length) return undefined;
  const kind = changeKind(changes[0]);
  return changes.every(change => changeKind(change) === kind) ? kind : 'edit';
}

/** What an edit tool did, or will do. Recorded changes win over the request,
 * except for moves and copies: those are recorded as the creates and deletes
 * they consist of. Mixed changes are plain edits. */
export function editKind(name: string, args: Record<string, unknown> = {}, changes: readonly ChangedFile[] = []): ChangeKind {
  const tool = name.replace(/^workspace_/, '');
  const requested = args.acpKind === 'delete' || args.acpKind === 'move' ? args.acpKind
    : REQUESTS.find(([pattern]) => pattern.test(tool))?.[1];
  if (requested === 'move' || requested === 'copy') return requested;
  const planned = Array.isArray(args.changes)
    ? args.changes.filter((change): change is ChangedFile => typeof change?.path === 'string') : [];
  return sharedKind(changes) ?? sharedKind(planned) ?? requested ?? 'edit';
}

/** "Created 3 files" when every file shares one outcome, otherwise "Edited". */
export function changeSummary(kinds: readonly ChangeKind[], count = kinds.length): string {
  const shared = kinds.length && kinds.every(kind => kind === kinds[0]) ? kinds[0] : 'edit';
  // Whether a bare write made a new file is unknown, so it is not called one.
  const verb = WORDS[shared === 'write' ? 'edit' : shared].done;
  return `${verb} ${count} ${count === 1 ? 'file' : 'files'}`;
}
