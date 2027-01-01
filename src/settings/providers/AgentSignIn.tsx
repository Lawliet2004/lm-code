import { useEffect, useRef, useState } from 'react';
import { LogIn, Terminal, X } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import type { SignInMethod } from '../../lib/types';

/** The ways to sign in that an ACP agent itself offers. */
export function AgentSignIn({ instanceId, methods, disabled, onSignedIn }: {
  instanceId: string;
  methods: SignInMethod[];
  disabled: boolean;
  onSignedIn: () => void;
}) {
  const [waiting, setWaiting] = useState<{ task: string; method: string }>();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const task = useRef('');
  // Nobody can finish a sign-in for an account that is no longer on screen.
  useEffect(() => () => { if (task.current) void api.acpRegistryCancel(task.current).catch(() => {}); }, [instanceId]);

  async function start(method: SignInMethod) {
    const id = crypto.randomUUID();
    task.current = id;
    setWaiting({ task: id, method: method.id });
    setNote('');
    setError('');
    try {
      const next = await api.acpSignIn(id, instanceId, method.id);
      if (task.current !== id) return;
      if (next) setNote(next); else onSignedIn();
    } catch (e) {
      if (task.current === id) setError(errorMessage(e));
    } finally {
      if (task.current === id) { task.current = ''; setWaiting(undefined); }
    }
  }
  function cancel() {
    if (waiting) void api.acpRegistryCancel(waiting.task).catch(() => {});
    task.current = '';
    setWaiting(undefined);
  }

  const active = methods.filter(method => method.kind !== 'key');
  const keys = methods.filter(method => method.kind === 'key' && method.vars.length);
  return <div className="ph-agent-sign-in">
    {active.map(method => <div key={method.id} className="ph-agent-sign-in-row">
      <span><strong>{method.name}</strong>{method.description && <small>{method.description}</small>}</span>
      {waiting?.method === method.id
        ? <><span role="status">Finish the sign-in in your browser…</span>
          <button type="button" className="secondary t3-compact-btn" onClick={cancel}><X size={13} /> Cancel</button></>
        : <button type="button" className="secondary t3-compact-btn" aria-label={`${method.name}: ${method.kind === 'terminal' ? 'open terminal' : 'sign in'}`} disabled={disabled || !!waiting} onClick={() => void start(method)}>
          {method.kind === 'terminal' ? <Terminal size={13} /> : <LogIn size={13} />} {method.kind === 'terminal' ? 'Open terminal' : 'Sign in'}
        </button>}
    </div>)}
    {keys.map(method => <p key={method.id} className="ph-field-desc">{method.name}: add {method.vars.join(' and ')} under Environment below.</p>)}
    {!methods.length && <p className="ph-field-desc">This agent offers no sign-in here. Sign in with its own command, then check again.</p>}
    {note && <div className="ph-auth-flow-box" role="status">
      <span className="ph-field-label">{note}</span>
      <button type="button" className="secondary t3-compact-btn" onClick={onSignedIn}>Check sign-in</button>
    </div>}
    {error && <p className="error-banner" role="alert">{error}</p>}
  </div>;
}
