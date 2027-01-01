import { Check, ChevronRight, CircleAlert, Globe, Info } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ProviderHub } from '../hooks/useProviderHub';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { AccessMode, ConnectorView, ProviderConnection } from '../lib/types';
import { SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { ApprovalSegmented, approvalNotes } from './ApprovalSegmented';
import type { Page } from './Sidebar';
import { Switch } from './ui/Fields';
import './SecuritySettings.css';

type Overview = Awaited<ReturnType<typeof api.securityOverview>>;
const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };
const count = (amount: number, one: string) => `${amount} ${one}${amount === 1 ? '' : 's'}`;

export function SecuritySettings({ accessMode, onAccessMode, busy, scope, providers = [], hub, onNavigate }: {
  accessMode: AccessMode; onAccessMode: (mode: AccessMode) => void; busy: boolean; scope?: string;
  providers?: ProviderConnection[]; hub?: ProviderHub; onNavigate: (page: Page) => void;
}) {
  const [offline, setOffline] = useState<boolean>();
  const [found, setFound] = useState<Overview>();
  const [rules, setRules] = useState<number>();
  const [services, setServices] = useState<ConnectorView[]>([]);
  const [vault, setVault] = useState<'checking' | 'works' | string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    const keep = <T,>(task: Promise<T> | undefined, use: (value: T) => void) => { void task?.then(value => { if (current) use(value); }, e => { if (current) setError(errorMessage(e)); }); };
    keep(api.getOfflineMode(), setOffline);
    keep(api.securityOverview?.(), setFound);
    keep(api.listPermissionRules?.(), list => setRules(list.length));
    keep(api.listConnectors?.(), setServices);
    return () => { current = false; };
  }, []);
  async function saveOffline(next: boolean) {
    setSaving(true); setError('');
    try { await api.setOfflineMode(next); setOffline(next); } catch (e) { setError(errorMessage(e)); }
    finally { setSaving(false); }
  }
  async function checkVault() {
    setVault('checking');
    try { await api.checkVault(); setVault('works'); } catch (e) { setVault(errorMessage(e)); }
  }

  /** Every place a message or a file can be sent to. */
  const places = useMemo(() => [
    ...(hub?.snapshot?.statuses ?? []).filter(status => status.enabled && status.connected).map(status => ({ key: status.instanceId, name: status.displayName, kind: 'Agent', where: 'Its own service', page: 'harnesses' as Page })),
    ...providers.filter(provider => !provider.apiFormat.endsWith('-subscription')).map(provider => ({ key: provider.id, name: provider.name, kind: 'API provider', where: hostOf(provider.baseUrl), page: 'api-providers' as Page })),
    ...services.filter(item => item.connected).map(item => ({ key: item.id, name: item.name ?? item.id, kind: 'Service', where: item.url ? hostOf(item.url) : 'Runs on this computer', page: 'connectors' as Page })),
  ], [hub?.snapshot?.statuses, providers, services]);

  const free = accessMode === 'fullAccess';
  return <SettingsPage title="Security" description="What agents may do, what leaves this computer, and how your data is kept.">
    {error && <p className="error-banner" role="alert">{error}</p>}
    <SettingsSection title="At a glance">
      <Fact tone={free ? 'warn' : 'ok'} title={free ? 'Tools run without asking' : accessMode === 'ask' ? 'Every tool asks first' : 'Reading is automatic, everything else asks'}
        text={free ? `${rules ? `${count(rules, 'rule')} can still stop them. ` : ''}Choose “Ask” below if you want to see each step.` : 'Connected agents follow the permissions of their own account.'} />
      <Fact tone="info" title="Commands have no sandbox" text="A command runs as you, with your files and your network. Permission rules and approvals decide what starts." />
      {found && <Fact tone={vault && vault !== 'checking' && vault !== 'works' ? 'warn' : 'ok'} title={`${!found.savedSecrets ? 'Keys and tokens are' : found.savedSecrets === 1 ? 'One saved key is' : `${found.savedSecrets} saved keys are`} protected by the ${found.vault}`}
        text={vault === 'works' ? 'Checked just now. It works.' : vault && vault !== 'checking' ? vault : 'Encrypted on disk, and never written to a project or the log.'}
        action={<button type="button" className="secondary" disabled={vault === 'checking'} onClick={() => void checkVault()}>{vault === 'checking' ? 'Checking…' : 'Check'}</button>} />}
      {found && <Fact tone={found.private === false ? 'warn' : 'info'} title={found.private === false ? 'Other accounts can open your threads' : 'Threads are kept on this computer'}
        text={found.private === false ? 'The data folder is open to other accounts. Restart LM Code to close it.' : `${found.private ? 'Only your account can open them. ' : ''}They are not encrypted, so use disk encryption if others can reach this computer.`} />}
    </SettingsSection>

    <SettingsSection title="Permissions" description={scope ? `For “${scope}” and for new threads.` : 'For new threads.'}>
      <SettingsRow title="When to ask you" description={approvalNotes[accessMode]}
        control={<ApprovalSegmented value={accessMode} onChange={onAccessMode} disabled={busy || !nativeAvailable} name="security-access" label="When to ask you" />} />
      <button type="button" className="preference-row preference-nav" onClick={() => onNavigate('permission-rules')}>
        <span className="preference-copy"><span className="preference-title">Permission rules</span><span className="preference-desc">{rules ? `${count(rules, 'rule')} for commands, files, sites or tools` : 'Always allow, ask or refuse something specific'}</span></span>
        <ChevronRight size={16} className="preference-nav-chevron" aria-hidden="true" /></button>
    </SettingsSection>

    <SettingsSection title="Network">
      <SettingsRow title="Offline mode" description="Blocks remote services, skill downloads, browser automation, update checks and Gemini voice. Commands and the model you picked for a thread still use the network."
        control={id => <Switch id={id} label="Offline mode" checked={offline ?? false} disabled={!nativeAvailable || offline === undefined || busy || saving} onChange={next => void saveOffline(next)} />} />
    </SettingsSection>

    <SettingsSection title="Where your messages can go" description="A thread uses only what you chose for it. LM Code sends no usage data to its makers.">
      {places.map(place => <button key={`${place.kind}-${place.key}`} type="button" className="preference-row preference-nav security-place" onClick={() => onNavigate(place.page)}>
        <Globe size={15} aria-hidden="true" /><span className="preference-copy"><span className="preference-title">{place.name}</span><span className="preference-desc">{place.kind} · {place.where}</span></span>
        <ChevronRight size={16} className="preference-nav-chevron" aria-hidden="true" /></button>)}
      {!places.length && <p className="settings-foot">Nothing is connected yet.</p>}
    </SettingsSection>
  </SettingsPage>;
}

function Fact({ tone, title, text, action }: { tone: 'ok' | 'warn' | 'info'; title: string; text: string; action?: ReactNode }) {
  const Icon = tone === 'ok' ? Check : tone === 'warn' ? CircleAlert : Info;
  return <div className="preference-row security-fact" data-tone={tone}><Icon size={15} aria-hidden="true" />
    <div className="preference-copy"><span className="preference-title">{tone === 'warn' && <span className="sr-only">Attention: </span>}{title}</span><span className="preference-desc">{text}</span></div>{action}</div>;
}
