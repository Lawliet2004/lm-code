import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { errorMessage } from '../lib/api';
import { SettingsRow, SettingsSection } from '../settings/ui';
import { Switch, TextField } from './ui/Fields';

export interface Telemetry { on: boolean; address: string; hasKey: boolean }
type Change = { settings?: Omit<Telemetry, 'hasKey'>; key?: string };
const save = (change: Change = {}) => invoke<Telemetry>('telemetry', { ...change });

/** Numbers for a receiver the person runs. Nothing goes to LM Code. */
export function TelemetrySettings() {
  const [view, setView] = useState<Telemetry>();
  const [key, setKey] = useState('');
  const [said, setSaid] = useState<{ text: string; bad?: boolean }>();
  useEffect(() => { let active = true; save().then(next => { if (active) setView(next); }, () => {}); return () => { active = false; }; }, []);
  if (!view) return null;
  const change = async (part: Partial<Telemetry>) => { setSaid(undefined); setView(await save({ settings: { on: view.on, address: view.address, ...part } })); };
  const fail = (e: unknown) => setSaid({ text: errorMessage(e), bad: true });
  async function saveKey(value: string) {
    setSaid(undefined);
    try { setView(await save({ key: value })); setKey(''); } catch (e) { fail(e); }
  }
  async function test() {
    setSaid({ text: 'Sending…' });
    try { await invoke('telemetry_test'); setSaid({ text: 'It arrived. Look for the service lm-code.' }); } catch (e) { fail(e); }
  }
  return <SettingsSection title="Your own monitoring" description="Sends numbers about each answer to an OpenTelemetry receiver you run, such as Grafana. Off unless you turn it on, and never to LM Code."
    action={view.address && <button type="button" className="secondary" onClick={() => void test()}>Send a test</button>}>
    {said && <p className="settings-foot" role={said.bad ? 'alert' : 'status'}>{said.text}</p>}
    <SettingsRow title="Send numbers about answers" description="Agent, model, time, tokens and whether it worked. Never text, file names or threads."
      control={id => <Switch id={id} label="Send numbers about answers" checked={view.on} disabled={!view.address} onChange={on => void change({ on }).catch(fail)} />} />
    <SettingsRow title="Receiver address" description="For OTLP over HTTP. Traces and metrics are added to it."
      control={id => <TextField id={id} label="Receiver address" mono wide maxLength={500} placeholder="http://localhost:4318" value={view.address} onCommit={address => change({ address, on: view.on && !!address })} />} />
    <SettingsRow title="Receiver key" description={view.hasKey ? 'A key is saved in this computer’s secure storage.' : 'Only if it asks for one. Such as Authorization: Bearer abc.'}
      control={view.hasKey ? <button type="button" className="secondary" onClick={() => void saveKey('')}>Remove key</button>
        : <form className="preference-row-actions" onSubmit={event => { event.preventDefault(); if (key.trim()) void saveKey(key.trim()); }}>
          <span className="ui-text-box"><input type="password" aria-label="Receiver key" autoComplete="off" spellCheck={false} maxLength={4000} value={key} onChange={event => setKey(event.target.value)} /></span>
          <button className="secondary" disabled={!key.trim()}>Save</button></form>} />
  </SettingsSection>;
}
