import { X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage, nativeAvailable, type BrowserRecording as State } from '../lib/api';
import { browserSettings } from '../lib/browserSettings';
import { formatBytes } from '../lib/formatBytes';

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds) % 60).padStart(2, '0')}`;

/** Which page is being recorded, and the video that was just made of this one. */
export function useBrowserRecording(tabId: string, onError: (message: string) => void) {
  const [now, setNow] = useState<{ label: string; since: number }>();
  const [saved, setSaved] = useState<NonNullable<State['saved']>>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!nativeAvailable || !api.browserRecord) return;
    let current = true;
    const take = (state: State | null) => {
      if (!current) return;
      setNow(state && state.seconds !== undefined ? { label: state.label, since: Date.now() - state.seconds * 1000 } : undefined);
      if (state?.label !== tabId) return;
      if (state.saved) setSaved(state.saved);
      if (state.error) onError(state.error);
    };
    void api.browserRecord('state').then(state => take(state as State | null), () => {});
    const stop = api.onBrowserRecording(take);
    return () => { current = false; void stop.then(off => off(), () => {}); };
  }, [tabId, onError]);
  const start = useCallback(async () => {
    const { recordRate, recordMarks } = browserSettings();
    setSaved(undefined);
    try { await api.browserRecord('start', tabId, { rate: recordRate, marks: recordMarks }); } catch (e) { onError(errorMessage(e)); }
  }, [tabId, onError]);
  const stop = useCallback(async () => {
    setBusy(true);
    try { await api.browserRecord('stop'); } catch { /* The event says why. */ } finally { setBusy(false); }
  }, []);
  return { here: now?.label === tabId ? now : undefined, elsewhere: Boolean(now && now.label !== tabId), saved, busy, start, stop, dismiss: () => setSaved(undefined) };
}

export function RecordingPill({ since, busy, onStop }: { since: number; busy: boolean; onStop: () => void }) {
  const [seconds, setSeconds] = useState(() => (Date.now() - since) / 1000);
  useEffect(() => {
    const timer = setInterval(() => setSeconds((Date.now() - since) / 1000), 500);
    return () => clearInterval(timer);
  }, [since]);
  return <button type="button" className="browser-recording" aria-label="Stop recording" title="Stop recording" disabled={busy} onClick={onStop}><i aria-hidden="true" /><span>{busy ? 'Saving…' : clock(seconds)}</span></button>;
}

export function RecordingSaved({ saved, onClose, onError, onAttachImage }: { saved: NonNullable<State['saved']>; onClose: () => void; onError: (message: string) => void; onAttachImage?: (picture: { name: string; dataUrl: string }) => void }) {
  const run = (action: 'show' | 'play') => void api.browserRecord(action, undefined, { path: saved.path }).catch(e => onError(errorMessage(e)));
  const name = saved.path.split(/[\\/]/).pop()!;
  async function pictures() {
    try { onAttachImage?.({ name: name.replace(/\.mp4$/, '.jpg'), dataUrl: await api.browserRecord('pictures', undefined, { path: saved.path }) as unknown as string }); onClose(); } catch (e) { onError(errorMessage(e)); }
  }
  return <div className="browser-bar" role="status"><span title={saved.path}>Recorded {clock(saved.seconds)}, {formatBytes(saved.bytes)}</span>
    <span className="browser-bar-actions"><button type="button" className="text-button" onClick={() => run('play')}>Play</button><button type="button" className="text-button" onClick={() => run('show')}>Show file</button>
      {onAttachImage && <button type="button" className="text-button" title="Six moments of the video in one picture, for the model" onClick={() => void pictures()}>Add to message</button>}</span>
    <button type="button" className="icon-button" aria-label="Hide" title="Hide" onClick={onClose}><X size={14} /></button></div>;
}
