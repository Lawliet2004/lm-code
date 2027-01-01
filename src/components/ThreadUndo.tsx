import { useEffect, useState } from 'react';
import { Undo2, X } from 'lucide-react';
import { useCommands } from '../hooks/useKeybindings';
import { errorMessage } from '../lib/api';
import { labelFor, useOverrides } from '../lib/keybindings';
import { dismissNotice, keepNotices, latestNotice, undoMove, undoWaits, useNotices } from '../lib/threadMoves';
import type { WorkspaceIndex } from '../lib/types';
import './ThreadUndo.css';

/** Says what happened to a thread and takes it back, for a few seconds. */
export function ThreadUndo({ floating = false, onIndex, onOpen, onError }: {
  /** The sidebar is closed, so the notice stands on its own. */
  floating?: boolean;
  onIndex: (index: WorkspaceIndex) => void;
  onOpen: (id: string) => void;
  onError: (message: string) => void;
}) {
  const notices = useNotices();
  const [, setTick] = useState(0);
  const [held, setHeld] = useState(false);
  const [busy, setBusy] = useState(false);
  const notice = latestNotice();
  const overrides = useOverrides();

  useEffect(() => {
    if (!notice || held) return;
    const timer = window.setTimeout(() => setTick(value => value + 1), Math.max(1, notice.until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [notice, notices, held]);
  // While the pointer rests on it, it does not run out.
  useEffect(() => {
    if (!held) return;
    const timer = window.setInterval(() => keepNotices(), 2_000);
    return () => { window.clearInterval(timer); keepNotices(); };
  }, [held]);
  useEffect(() => { if (!notice) setHeld(false); }, [notice]);

  async function undo() {
    if (!notice || busy) return;
    setBusy(true);
    try {
      onIndex(await undoMove(notice));
      if (notice.open) onOpen(notice.open);
    } catch (e) { onError(errorMessage(e)); } finally { setBusy(false); }
  }
  useCommands({
    'thread.undo': () => {
      const inText = document.activeElement?.matches('input, textarea, [contenteditable=true]');
      if (!notice || inText && !undoWaits()) return false;
      void undo();
    },
  });
  if (!notice) return null;
  const keys = labelFor('thread.undo', overrides);
  return <div className={`thread-undo${floating ? ' is-floating' : ''}`} role="status" onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}>
    <span title={notice.text}>{notice.text}</span>
    <button type="button" className="thread-undo-action" disabled={busy} title={keys ? `Undo (${keys})` : 'Undo'} onClick={() => void undo()}><Undo2 size={13} aria-hidden="true" /> Undo</button>
    <button type="button" aria-label="Hide this notice" title="Hide" onClick={() => dismissNotice(notice.id)}><X size={13} /></button>
  </div>;
}
