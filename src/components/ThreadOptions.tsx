import { AppWindow, Archive, CheckCheck, MonitorUp, UserPlus, Clock3, Layers, Pencil, Pin, SquareCheck, Trash2, Undo2 } from 'lucide-react';
import { nativeAvailable } from '../lib/api';
import type { TaskMeta } from '../lib/types';
import { SnoozeOptions } from './SnoozeOptions';

/** What the options menu of a sidebar thread holds: the actions, or one of the
 * two forms that replace them. The sidebar owns the menu itself. */
export function ThreadOptions({ title, meta, settled, snoozed, canDefer, saving, busy, navigationBusy, group, groups, groupDraft, onGroupDraft, onGroup,
  snoozing, onSnoozing, onSnooze, onSettle, onClose, onRename, onStep, onSelect, onOpenWindow, onMoveAway, onGuest, trash, onDelete }: {
  title: string;
  meta: TaskMeta;
  settled: boolean;
  snoozed: boolean;
  /** Nothing in the thread is waiting for the user. */
  canDefer: boolean;
  saving: boolean;
  /** The thread cannot be changed. */
  busy: boolean;
  navigationBusy: boolean;
  group: string;
  groups: Record<string, string>;
  /** The name being typed, or null while the actions are shown. */
  groupDraft: string | null;
  onGroupDraft: (name: string) => void;
  onGroup: (name: string) => void;
  snoozing: boolean;
  onSnoozing: (open: boolean) => void;
  onSnooze: (until: number | null, wake?: boolean) => void;
  onSettle: () => void;
  onClose: () => void;
  onRename: () => void;
  onStep: (kind: 'pin' | 'unpin' | 'archive' | 'restore') => void;
  /** Starts picking several threads with this one. */
  onSelect: () => void;
  onOpenWindow?: () => void;
  /** Makes a link to this thread for somebody else. */
  onGuest?: () => void;
  /** Saves the thread to a file for another computer. */
  onMoveAway?: () => void;
  /** Deleting moves the thread to the Trash. */
  trash: boolean;
  onDelete?: () => void;
}) {
  return <>
    {groupDraft !== null ? (
      <form className="thread-group-form" onSubmit={event => { event.preventDefault(); onGroup(groupDraft); }}>
        <input autoFocus aria-label="Thread group name" maxLength={64} value={groupDraft}
          placeholder="New or existing group" list="thread-group-names"
          onChange={e => onGroupDraft(e.target.value)} />
        <datalist id="thread-group-names">
          {[...new Set(Object.values(groups))].sort().map(name => <option key={name} value={name} />)}
        </datalist>
        <button type="submit" disabled={!groupDraft.trim()}>Save group</button>
        {group && <button type="button" onClick={() => onGroup('')}>Remove from group</button>}
        <button type="button" onClick={onClose}>Cancel</button>
      </form>
    ) : snoozing ? <SnoozeOptions onPick={onSnooze} onBack={() => onSnoozing(false)} /> : <>
    {!meta.archived && (
      <button
        role="menuitem"
        aria-label={`${snoozed ? 'Wake' : 'Snooze'} ${title}`}
        disabled={saving || navigationBusy || !nativeAvailable || (!snoozed && !canDefer)}
        title={!snoozed && !canDefer ? 'Review this thread before snoozing it.' : undefined}
        onClick={() => snoozed ? onSnooze(null, true) : onSnoozing(true)}
      >
        <Clock3 size={14} />
        <span>{snoozed ? 'Wake now' : 'Snooze…'}</span>
      </button>
    )}
    {!meta.archived && (
      <button
        role="menuitem"
        aria-label={`${settled ? 'Reopen' : 'Settle'} ${title}`}
        disabled={saving || busy || !nativeAvailable}
        onClick={onSettle}
      >
        {settled ? <Undo2 size={14} /> : <CheckCheck size={14} />}
        <span>{settled ? 'Reopen' : 'Settle'}</span>
      </button>
    )}
    {onOpenWindow && !meta.archived && (
      <button
        role="menuitem"
        aria-label={`Open ${title} in a new window`}
        disabled={!nativeAvailable}
        onClick={onOpenWindow}
      >
        <AppWindow size={14} />
        <span>Open in new window</span>
      </button>
    )}
    <button
      role="menuitem"
      onClick={() => onGroupDraft(group)}
    >
      <Layers size={14} />
      <span>Thread group…</span>
    </button>
    <button
      role="menuitem"
      aria-label={`Rename ${title}`}
      disabled={saving || busy || !nativeAvailable}
      onClick={onRename}
    >
      <Pencil size={13} />
      <span>Rename</span>
    </button>
    <button
      role="menuitem"
      aria-label={`${meta.pinned ? 'Unpin' : 'Pin'} ${title}`}
      disabled={saving || busy || !nativeAvailable}
      onClick={() => onStep(meta.pinned ? 'unpin' : 'pin')}
    >
      <Pin size={13} />
      <span>{meta.pinned ? 'Unpin' : 'Pin'}</span>
    </button>
    <button
      role="menuitem"
      aria-label={`${meta.archived ? 'Restore' : 'Archive'} ${title}`}
      disabled={saving || busy || !nativeAvailable}
      onClick={() => onStep(meta.archived ? 'restore' : 'archive')}
    >
      <Archive size={13} />
      <span>{meta.archived ? 'Restore' : 'Archive'}</span>
    </button>
    {onGuest && !meta.archived && <button role="menuitem" aria-label={`Share ${title} with a guest`} disabled={!nativeAvailable} onClick={onGuest}>
      <UserPlus size={14} />
      <span>Share with a guest…</span>
    </button>}
    {onMoveAway && <button role="menuitem" aria-label={`Continue ${title} on another computer`} disabled={busy || !nativeAvailable} onClick={onMoveAway}>
      <MonitorUp size={14} />
      <span>Continue elsewhere…</span>
    </button>}
    <button role="menuitem" aria-label={`Select ${title} and others`} onClick={onSelect}>
      <SquareCheck size={13} />
      <span>Select…</span>
    </button>
    {onDelete && (
      <button
        role="menuitem"
        className="menu-item-danger"
        aria-label={`${trash ? 'Move to trash' : 'Delete'} ${title}`}
        disabled={saving || busy}
        onClick={onDelete}
      >
        <Trash2 size={13} />
        <span>{trash ? 'Move to trash' : 'Delete'}</span>
      </button>
    )}
    </>}
  </>;
}
