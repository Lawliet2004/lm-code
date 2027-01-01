import { formatDateTime } from '../lib/clock';
import { labelFor } from '../lib/keybindings';
import { useEffect, useRef, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import type { usePromptStash } from '../hooks/usePromptStash';

export function PromptStashMenu({ stash }: { stash: ReturnType<typeof usePromptStash> }) {
  const [deleting, setDeleting] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  const { entries, busy, hasPrompt, run, error, close, dismiss } = stash;
  useEffect(() => {
    root.current?.focus();
  }, []);
  useEffect(() => {
    function outside(e: Event) {
      if (!root.current?.contains(e.target as Node)) dismiss();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [dismiss]);

  return <div className="composer-tools-menu prompt-stash-menu" ref={root} role="dialog"
    aria-label="Prompt stash" tabIndex={-1} onKeyDown={e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (deleting) setDeleting(undefined);
        else close();
      }
    }}>
    <div className="stash-heading">
      <strong>Prompt stash</strong>
      <button type="button" aria-label="Close prompt stash" onClick={close}><X size={15} /></button>
    </div>
    <p>{entries?.length
      ? 'Saved on this device. Restoring a copy keeps the original here.'
      : `${labelFor('composer.stash') ? `Press ${labelFor('composer.stash')} in the message box` : 'Use the stash shortcut in the message box'} to save a draft with its files and quotes.`}</p>
    {error && <p role="alert">{error}</p>}
    {entries?.map(item => <div className="stash-entry" key={item.id}>
      <button type="button" disabled={busy} onClick={() => void run('restore', item.id)}
        aria-label={`${hasPrompt ? 'Append' : 'Restore'} ${item.preview}`} title={item.preview}>
        <span>{item.preview}</span>
        <small>{formatDateTime(item.createdAt)}
          {item.files > 0 && ` · ${item.files} file${item.files === 1 ? '' : 's'}`}
          {item.quotes > 0 && ` · ${item.quotes} quote${item.quotes === 1 ? '' : 's'}`}
        </small>
      </button>
      {deleting === item.id ? <>
        <button type="button" className="stash-confirm" disabled={busy}
          onClick={() => void run('delete', item.id)}>Delete</button>
        <button type="button" aria-label="Cancel deletion" onClick={() => setDeleting(undefined)}><X size={14} /></button>
      </> : <button type="button" disabled={busy} aria-label={`Delete ${item.preview}`}
        onClick={() => setDeleting(item.id)}><Trash2 size={14} /></button>}
    </div>)}
  </div>;
}
