import { Archive, ArchiveRestore, CheckCheck, Clock3, Layers, MailOpen, MoreHorizontal, Pin, PinOff, Trash2, Undo2, X } from 'lucide-react';
import type { MouseEvent } from 'react';
import type { ThreadStep } from '../lib/types';
import { SnoozeOptions } from './SnoozeOptions';

/** What the picked threads have in common, so one button says what it does. */
export interface Picked { count: number; settled: boolean; snoozed: boolean; archived: boolean; pinned: boolean; unread: boolean }
type Kind = Exclude<ThreadStep['kind'], 'snooze' | 'back'>;

/** The bar under the list. Rare actions are behind the dots. */
export function ThreadSelectionBar({ picked, saving, onStep, onMenu, onSnooze, onClose }: {
  picked: Picked;
  saving: boolean;
  onStep: (kind: Kind) => void;
  onSnooze: (event: MouseEvent<HTMLButtonElement>) => void;
  onMenu: (event: MouseEvent<HTMLButtonElement>) => void;
  onClose: () => void;
}) {
  const settle = picked.settled ? 'Reopen' : 'Settle';
  return <div className="thread-selection" role="toolbar" aria-label="Selected threads">
    <strong role="status">{picked.count} selected</strong>
    {!picked.archived && <button type="button" className="icon-button" aria-label={`${settle} the selected threads`} title={settle} disabled={saving} onClick={() => onStep(picked.settled ? 'reopen' : 'settle')}>
      {picked.settled ? <Undo2 size={15} /> : <CheckCheck size={15} />}</button>}
    {!picked.archived && <button type="button" className="icon-button" aria-label={picked.snoozed ? 'Wake the selected threads' : 'Snooze the selected threads'} title={picked.snoozed ? 'Wake' : 'Snooze'}
      aria-haspopup={picked.snoozed ? undefined : 'menu'} disabled={saving} onClick={event => (picked.snoozed ? onStep('wake') : onSnooze(event))}><Clock3 size={15} /></button>}
    <button type="button" className="icon-button" aria-label={picked.archived ? 'Restore the selected threads' : 'Archive the selected threads'} title={picked.archived ? 'Restore' : 'Archive'} disabled={saving}
      onClick={() => onStep(picked.archived ? 'restore' : 'archive')}>{picked.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}</button>
    <button type="button" className="icon-button" aria-label="More for the selected threads" title="More" aria-haspopup="menu" onClick={onMenu}><MoreHorizontal size={15} /></button>
    <button type="button" className="icon-button" aria-label="Stop selecting" title="Stop selecting (Esc)" onClick={onClose}><X size={15} /></button>
  </div>;
}

/** Everything that can be done to the picked threads, in words. */
export function ThreadBulkOptions({ picked, saving, snoozing, groups, groupDraft, onGroupDraft, onGroup, onSnoozing, onSnooze, onStep, onRead, onAll, onClose }: {
  picked: Picked;
  saving: boolean;
  snoozing: boolean;
  groups: readonly string[];
  /** The name being typed, or null while the actions are shown. */
  groupDraft: string | null;
  onGroupDraft: (name: string) => void;
  onGroup: (name: string) => void;
  onSnoozing: (open: boolean) => void;
  onSnooze: (until: number | null) => void;
  onStep: (kind: Kind) => void;
  onRead?: () => void;
  onAll: () => void;
  onClose: () => void;
}) {
  if (snoozing) return <SnoozeOptions onPick={onSnooze} onBack={() => onSnoozing(false)} />;
  if (groupDraft !== null) return <form className="thread-group-form" onSubmit={event => { event.preventDefault(); onGroup(groupDraft); }}>
    <input autoFocus aria-label="Thread group name" maxLength={64} value={groupDraft} placeholder="New or existing group" list="thread-group-names" onChange={event => onGroupDraft(event.target.value)} />
    <datalist id="thread-group-names">{groups.map(name => <option key={name} value={name} />)}</datalist>
    <button type="submit" disabled={!groupDraft.trim()}>Move to this group</button>
    <button type="button" onClick={() => onGroup('')}>Take out of their groups</button>
    <button type="button" onClick={onClose}>Cancel</button>
  </form>;
  return <>
    {!picked.archived && <>
      <button role="menuitem" disabled={saving} onClick={() => (picked.snoozed ? onStep('wake') : onSnoozing(true))}><Clock3 size={14} /><span>{picked.snoozed ? 'Wake now' : 'Snooze…'}</span></button>
      <button role="menuitem" disabled={saving} onClick={() => onStep(picked.settled ? 'reopen' : 'settle')}>{picked.settled ? <Undo2 size={14} /> : <CheckCheck size={14} />}<span>{picked.settled ? 'Reopen' : 'Settle'}</span></button>
    </>}
    {onRead && picked.unread && <button role="menuitem" onClick={onRead}><MailOpen size={14} /><span>Mark as read</span></button>}
    <button role="menuitem" onClick={() => onGroupDraft('')}><Layers size={14} /><span>Thread group…</span></button>
    <button role="menuitem" disabled={saving} onClick={() => onStep(picked.pinned ? 'unpin' : 'pin')}>{picked.pinned ? <PinOff size={13} /> : <Pin size={13} />}<span>{picked.pinned ? 'Unpin' : 'Pin'}</span></button>
    <button role="menuitem" disabled={saving} onClick={() => onStep(picked.archived ? 'restore' : 'archive')}>{picked.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}<span>{picked.archived ? 'Restore' : 'Archive'}</span></button>
    <button role="menuitem" className="menu-item-danger" disabled={saving} onClick={() => onStep('trash')}><Trash2 size={13} /><span>Move to trash</span></button>
    <button role="menuitem" onClick={onAll}><CheckCheck size={14} /><span>Select all shown</span></button>
  </>;
}
