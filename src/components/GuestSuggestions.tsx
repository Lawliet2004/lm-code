import { MessageCircleQuestion } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage, nativeAvailable, type GuestSuggestion } from '../lib/api';
import './GuestSuggestions.css';

/** What a guest wrote. It goes nowhere until the person takes it over and sends it. */
export function GuestSuggestions({ thread, onUse }: { thread: string; onUse: (text: string) => void }) {
  const [waiting, setWaiting] = useState<GuestSuggestion[]>([]);
  const [error, setError] = useState('');
  const read = useCallback(() => { void api.guestSuggestions().then(setWaiting, () => {}); }, []);
  useEffect(() => {
    if (!nativeAvailable || !api.guestSuggestions || !api.onSharingChanged) return;
    read();
    const stop = api.onSharingChanged(read);
    return () => { void stop.then(off => off(), () => {}); };
  }, [read]);
  const here = waiting.filter(one => one.thread === thread);
  if (!here.length) return null;
  const drop = (one: GuestSuggestion) => { setWaiting(list => list.filter(item => item.id !== one.id)); void api.sharing('dropSuggestion', { id: one.id }).catch(e => { setError(errorMessage(e)); read(); }); };
  return <section className="guest-suggestions" aria-label="Suggestions of guests">
    {here.map(one => <article key={one.id}><MessageCircleQuestion size={15} aria-hidden="true" /><div><strong>{one.from} suggests</strong><p>{one.text}</p></div>
      <span><button type="button" onClick={() => drop(one)}>Dismiss</button><button type="button" className="secondary" onClick={() => { onUse(one.text); drop(one); }}>Put in message box</button></span></article>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}
