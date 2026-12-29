import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { api, errorMessage } from '../lib/api';

export function PrivateValues({ conversationId, onUse, onClose }: {
  conversationId: string; onUse: (name: string) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saved, setSaved] = useState<{ name: string; minutesLeft: number }[]>([]);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  // Read from the field once, on submit. The value never enters React state.
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal?.();
    let active = true;
    api.privateValues(conversationId).then(list => { if (active) setSaved(list); })
      .catch(e => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, [conversationId]);
  async function save() {
    const input = field.current;
    if (!input?.value) return;
    const value = input.value;
    input.value = '';
    try {
      setSaved(await api.privateValues(conversationId, name, value));
      setError('');
      onUse(name);
      onClose();
    } catch (e) { setError(errorMessage(e)); }
  }
  async function remove(item: string) {
    try { setSaved(await api.privateValues(conversationId, item)); setError(''); }
    catch (e) { setError(errorMessage(e)); }
  }
  return <dialog ref={dialog} className="private-values" aria-labelledby="private-values-title"
    onCancel={onClose} onKeyDown={event => event.stopPropagation()}>
    <form onSubmit={event => { event.preventDefault(); void save(); }}>
      <header><h2 id="private-values-title">Private value for commands</h2>
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={16} /></button></header>
      <p>Shell commands in this thread can read the value for one hour, including commands that run without asking.
        It stays in memory and is replaced in tool results. A command can still encode it or send it elsewhere.</p>
      <label>Variable name
        <input required value={name} placeholder="API_TOKEN" maxLength={64} spellCheck={false} autoComplete="off"
          onChange={event => setName(event.target.value.toUpperCase())} /></label>
      <label>Value<input ref={field} required type="password" autoComplete="off" /></label>
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" className="secondary" onClick={onClose}>Cancel</button>
        <button className="primary">Make available</button></footer>
      {saved.length > 0 && <ul aria-label="Available private values">{saved.map(item => <li key={item.name}>
        <code>{item.name}</code><small>{item.minutesLeft} min left</small>
        <button type="button" className="secondary" aria-label={`Remove ${item.name}`} onClick={() => void remove(item.name)}>Remove</button>
      </li>)}</ul>}
    </form>
  </dialog>;
}
