import { Image as Picture, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { describeElements, pictureOf, type PickedElement } from '../lib/pickedElement';
import type { AttachContext } from '../lib/quotes';

/** Points at elements of the page, then asks what should happen to them. */
export function BrowserPick({ tabId, url, onAttachContext, onAttachImage, onDone, onError }: {
  tabId: string; url: string; onAttachContext: AttachContext; onAttachImage?: (picture: { name: string; dataUrl: string }) => void; onDone: (note?: string) => void; onError: (message: string) => void;
}) {
  const [picked, setPicked] = useState<PickedElement[]>();
  const [comment, setComment] = useState('');
  const [picture, setPicture] = useState(true);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef({ onDone, onError });
  latest.current = { onDone, onError };
  useEffect(() => {
    let current = true;
    void api.browserPick(tabId).then(list => { if (!current) return; if (list.length) setPicked(list); else latest.current.onDone(); }, e => { if (current) { latest.current.onError(errorMessage(e)); latest.current.onDone(); } });
    return () => { current = false; void api.browserPick(tabId, true).catch(() => {}); };
  }, [tabId]);
  useEffect(() => { if (picked) input.current?.focus(); }, [picked]);
  async function add() {
    if (!picked || busy) return;
    setBusy(true);
    try {
      const problem = onAttachContext(describeElements(picked, url), comment.trim() || undefined);
      if (problem) { onError(problem); return; }
      if (picture && onAttachImage) onAttachImage({ name: `${picked[0].tag}.png`, dataUrl: await pictureOf((await api.browserScreenshot(tabId)).dataUrl, picked) });
      onDone('Added to your message.');
    } catch (e) { onError(errorMessage(e)); } finally { setBusy(false); }
  }
  if (!picked) return <div className="browser-bar" role="status"><span>Click an element. <kbd>Shift</kbd> several, <kbd>↑</kbd> its parent, <kbd>Esc</kbd> stop.</span>
    <button type="button" className="icon-button" aria-label="Stop picking" title="Stop (Esc)" onClick={() => onDone()}><X size={14} /></button></div>;
  const [first] = picked, component = first.components[0];
  return <form className="browser-bar browser-pick" onSubmit={event => { event.preventDefault(); void add(); }} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onDone(); } }}>
    <span className="browser-pick-name" title={[first.selector, first.source].filter(Boolean).join('\n')}><code>{first.name || first.tag}</code>{picked.length > 1 ? ` and ${picked.length - 1} more` : component && ` ${component}`}</span>
    <input ref={input} aria-label="What should change?" placeholder="What should change?" value={comment} maxLength={2000} onChange={event => setComment(event.target.value)} />
    {onAttachImage && <button type="button" className={`icon-button ${picture ? 'is-active' : ''}`} aria-label="With a picture" title="With a picture" aria-pressed={picture} onClick={() => setPicture(!picture)}><Picture size={14} /></button>}
    <button type="submit" className="secondary" disabled={busy}>{busy ? 'Adding…' : 'Add'}</button>
    <button type="button" className="icon-button" aria-label="Cancel" title="Cancel (Esc)" onClick={() => onDone()}><X size={14} /></button>
  </form>;
}
