import { Trash2 } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { errorMessage } from '../lib/api';
import { addComputer, changeComputer, readLink, removeComputer, useComputers } from '../lib/computers';
import { when } from '../lib/scheduledTasks';
import { readPorts, useTunnels, type Tunnel } from '../lib/tunnels';
import { SettingsRow, SettingsSection } from '../settings/ui';
import { NumberField, TextField } from './ui/Fields';
import { MoreMenu } from './ui/Menu';

const STATE = { off: 'not connected', connecting: 'connecting…', on: 'connected', waiting: 'connection lost, trying again' } as const;

/** Other computers with LM Code: through a pairing link, or through SSH. */
export function OtherComputers({ onOpenLink }: { onOpenLink?: (url: string, title: string) => void }) {
  const list = useComputers();
  const { tunnels, act } = useTunnels();
  const [adding, setAdding] = useState('');
  const [error, setError] = useState('');
  const [renaming, setRenaming] = useState<string>();
  /** Opens its page as soon as SSH is there. */
  const [opening, setOpening] = useState<string>();
  const [ports, setPorts] = useState<string>();
  const run = async (task: () => Promise<unknown>) => { setError(''); try { await task(); } catch (e) { setError(errorMessage(e)); } };
  function add() {
    if (!/^https?:/i.test(adding.trim())) {
      void run(async () => { const next = await act('save', undefined, { host: adding.trim() }); setAdding(''); const made = next[next.length - 1]; await act('open', made.id); setOpening(made.id); });
      return;
    }
    try {
      // A link made for `this computer only` works through SSH.
      const { link: pasted } = readLink(adding), at = new URL(pasted);
      if (['localhost', '127.0.0.1', '[::1]'].includes(at.hostname)) {
        const way = tunnels.find(tunnel => tunnel.state === 'on' && String(tunnel.page) === at.port);
        if (!way) throw new Error('This link works on that computer only. Add the computer through SSH first, then paste the link again.');
        setAdding(''); setError(''); onOpenLink?.(way.url + at.hash, way.name);
        return;
      }
      const { computer, link } = addComputer(adding); setAdding(''); setError(''); setRenaming(computer.id); onOpenLink?.(link, computer.name);
    } catch (e) { setError(errorMessage(e)); }
  }
  useEffect(() => {
    const one = tunnels.find(tunnel => tunnel.id === opening);
    if (!one || one.state === 'connecting') return;
    if (one.state === 'on') onOpenLink?.(one.url, one.name);
    setOpening(undefined);
  }, [tunnels, opening, onOpenLink]);
  const open = (tunnel: Tunnel) => { if (tunnel.state === 'on') onOpenLink?.(tunnel.url, tunnel.name); else void run(async () => { await act('open', tunnel.id); setOpening(tunnel.id); }); };

  return <SettingsSection title="Other computers" description="Follow and steer the threads of LM Code on another computer. It opens in the browser beside your threads.">
    {list.map(computer => <SettingsRow key={computer.id} title={computer.name} description={<>{computer.url}{computer.opened && <> · opened {when(computer.opened)}</>}</>}
      control={<span className="settings-pair">{renaming === computer.id && <TextField label={`Name of ${computer.name}`} value={computer.name} maxLength={60} autoFocus onCommit={name => { if (name) changeComputer(computer.id, { name }); }} onDone={() => setRenaming(undefined)} />}
        <button type="button" className="secondary" onClick={() => { changeComputer(computer.id, { opened: Date.now() }); onOpenLink?.(computer.url, computer.name); }}>Open</button>
        <MoreMenu label={`Actions for ${computer.name}`} items={[{ label: 'Rename', onPick: () => setRenaming(computer.id) }, { label: 'Remove', danger: true, icon: <Trash2 size={14} />, onPick: () => removeComputer(computer.id) }]} /></span>} />)}
    {tunnels.map(tunnel => <Fragment key={tunnel.id}><SettingsRow title={tunnel.name} note={<span className="environment-link" data-state={tunnel.state}>{STATE[tunnel.state]}</span>}
      description={tunnel.problem ? <span role="alert" className="environment-problem">{tunnel.problem}</span> : <>{tunnel.host} through SSH{tunnel.state === 'on' && tunnel.ports.length > 0 && <> · {tunnel.ports.map(port => <button key={port} type="button" className="text-button" onClick={() => onOpenLink?.(`http://localhost:${port}/`, `${tunnel.name}:${port}`)}>localhost:{port}</button>)}</>}</>}
      control={<span className="settings-pair">{renaming === tunnel.id && <TextField label={`Name of ${tunnel.name}`} value={tunnel.name} maxLength={60} autoFocus onCommit={name => { if (name) return run(() => act('save', tunnel.id, { name })); }} onDone={() => setRenaming(undefined)} />}
        {tunnel.state !== 'off' && <button type="button" className="secondary" onClick={() => void run(() => act('close', tunnel.id))}>Disconnect</button>}
        <button type="button" className="secondary" disabled={tunnel.state === 'connecting'} onClick={() => open(tunnel)}>{tunnel.state === 'connecting' ? 'Connecting…' : 'Open'}</button>
        <MoreMenu label={`Actions for ${tunnel.name}`} items={[{ label: 'Rename', onPick: () => setRenaming(tunnel.id) }, { label: 'Ports…', onPick: () => setPorts(ports === tunnel.id ? undefined : tunnel.id) },
          { label: tunnel.always ? 'Do not connect at start' : 'Connect at start', onPick: () => void run(() => act('save', tunnel.id, { always: !tunnel.always })) },
          { label: 'Remove', danger: true, icon: <Trash2 size={14} />, onPick: () => void run(() => act('remove', tunnel.id)) }]} /></span>} />
      {ports === tunnel.id && <div className="preference-row environment-ports">
        <label><span>Programs there</span><TextField label={`Ports of ${tunnel.name}`} mono value={tunnel.ports.join(', ')} placeholder="3000, 5173" maxLength={160} autoFocus onCommit={text => act('save', tunnel.id, { ports: readPorts(text) }).then(() => {})} /><small>A server on port 3000 there opens here as localhost:3000.</small></label>
        <label><span>LM Code there</span><NumberField label={`Port of LM Code on ${tunnel.name}`} value={tunnel.page} min={1024} max={65535} onCommit={page => void run(() => act('save', tunnel.id, { page }))} /><small>The port under Sharing &amp; access.</small></label>
        <button type="button" className="secondary" onClick={() => setPorts(undefined)}>Done</button></div>}</Fragment>)}
    <div className="preference-row environment-add"><form onSubmit={event => { event.preventDefault(); add(); }}>
      <span className="ui-text"><span className="ui-text-box" data-error={error ? true : undefined}><input type="text" aria-label="Pairing link or SSH name" value={adding} placeholder="A pairing link, or me@studio for SSH" spellCheck={false} autoComplete="off" onChange={event => { setAdding(event.target.value); setError(''); }} /></span>{error && <span className="ui-text-error" role="alert">{error}</span>}</span>
      <button className="secondary" disabled={!adding.trim()}>Add</button></form>
      <p>On the other computer, open Settings, Sharing &amp; access, turn it on and make a link. Through SSH it may stay on “This computer only”, and nothing travels unencrypted.</p></div>
  </SettingsSection>;
}
