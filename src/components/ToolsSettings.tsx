import { open } from '@tauri-apps/plugin-dialog';
import { ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { shortPath } from '../lib/shortPath';
import type { AccessMode, ConnectorView, ToolSelection } from '../lib/types';
import { SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { ApprovalSegmented, approvalNotes } from './ApprovalSegmented';
import { Switch } from './ui/Fields';
import { Select } from './ui/Select';

const connectorName = (item: ConnectorView) => item.name ?? (item.authType === 'local' ? item.description : item.id);
const WORKSPACE_TOOLS = 28, BROWSER_TOOLS = 11, DEVICE_TOOLS = 8, LIMIT = 64;
const TOOLSETS = [
  { value: 'standard', label: 'Standard', hint: 'A lean set for everyday help' },
  { value: 'coding', label: 'Coding', hint: 'Editing, commands and checking the result' },
  { value: 'research', label: 'Research', hint: 'Searches and reads the web' },
  { value: 'creator', label: 'Creator', hint: 'Workflows, subagents and writing plugins' },
  { value: 'minimal', label: 'Minimal', hint: 'A command line and file edits, for small models' },
  { value: 'chat', label: 'Chat', hint: 'Mostly talking, very few tools' },
] as const;
type Destination = 'connectors' | 'execution' | 'skills' | 'browser-use' | 'permission-rules' | 'hooks';

export interface ToolsSettingsProps {
  selected: string[]; onChange: (ids: string[]) => void;
  selectedTools?: ToolSelection[]; onToolsChange?: (tools: ToolSelection[]) => void;
  accessMode?: AccessMode; onAccessModeChange?: (mode: AccessMode) => void;
  preset?: string; onPresetChange?: (preset: string) => void;
  busy: boolean; loading?: boolean; saving?: boolean;
  scopeLabel?: string; onBack?: () => void;
  onNavigate?: (page: Destination) => void;
  onChooseWorkspace?: (path: string) => Promise<string>;
}

export function ToolsSettings({ scopeLabel, onBack, selected, onChange, selectedTools = [], onToolsChange, accessMode = 'ask', onAccessModeChange, preset = 'standard', onPresetChange, busy, loading = false, saving = false, onNavigate, onChooseWorkspace }: ToolsSettingsProps) {
  const [items, setItems] = useState<ConnectorView[]>([]);
  const [skills, setSkills] = useState<string[]>([]);
  const [folder, setFolder] = useState('');
  const [browser, setBrowser] = useState(false);
  const [rules, setRules] = useState<number>();
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(nativeAvailable);
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    const keep = <T,>(task: Promise<T> | undefined, use: (value: T) => void) => task?.then(value => { if (current) use(value); }, e => { if (current) setError(before => before || errorMessage(e)); });
    void keep(api.getAutomationConfig?.(), value => setBrowser(value.browserEnabled));
    void api.listPermissionRules?.().then(list => { if (current) setRules(list.length); }, () => {});
    void Promise.all([
      keep(api.listConnectors(), setItems),
      keep(api.listSkills(), list => setSkills(list.filter(item => item.active).map(item => item.id))),
      keep(api.getWorkspace(), value => setFolder(value.path)),
    ]).then(() => { if (current) setPending(false); });
    return () => { current = false; };
  }, []);

  const has = (id: string) => selected.includes(id);
  const set = (id: string, on: boolean) => onChange(on ? [...selected, id] : selected.filter(item => item !== id));
  const connected = items.filter(item => item.connected);
  /** Plugins and added servers are used as a whole. */
  const servers = selected.filter(id => !id.startsWith('__'));
  const count = (has('__browser') ? BROWSER_TOOLS : 0) + (has('__device') ? DEVICE_TOOLS : 0) + selectedTools.length + (has('__workspace') ? WORKSPACE_TOOLS : 0) + (has('__execution') ? 1 : 0) + (has('__daytona') ? 1 : 0) + (skills.length ? 1 : 0);
  const room = (more: number) => count + more <= LIMIT;
  const noFolder = !pending && !folder;
  const gone = (tool: ToolSelection) => !pending && !connected.some(item => item.id === tool.connectorId && item.tools.some(other => other.name === tool.toolName));
  const lostServers = pending ? [] : servers.filter(id => !connected.some(item => item.id === id));
  const unusable = (has('__workspace') && noFolder ? 1 : 0) + (has('__execution') && noFolder ? 1 : 0) + (has('__daytona') ? 1 : 0) + (has('__computer') ? 1 : 0)
    + (has('__browser') && !browser ? 1 : 0) + lostServers.length + selectedTools.filter(gone).length;
  const what = [selected.length && `${selected.length} ${selected.length === 1 ? 'source' : 'sources'}`, selectedTools.length && `${selectedTools.length} connector ${selectedTools.length === 1 ? 'tool' : 'tools'}`].filter(Boolean).join(' · ');
  const summary = `Tools · ${loading ? 'Loading…' : what || 'No sources selected'}`;
  const small = ['chat', 'minimal'].includes(preset);
  const locked = busy || pending;

  async function chooseFolder() {
    setChoosing(true); setError('');
    try {
      const path = await open({ directory: true, multiple: false, title: 'Choose a project folder' });
      if (typeof path === 'string') setFolder(onChooseWorkspace ? await onChooseWorkspace(path) : (await api.setWorkspace(path), path));
    } catch (e) { setError(errorMessage(e)); }
    finally { setChoosing(false); }
  }
  const nav = (page: Destination, title: string, text: string) => onNavigate && <button type="button" className="preference-row preference-nav" disabled={busy} onClick={() => onNavigate(page)}>
    <span className="preference-copy"><span className="preference-title">{title}</span><span className="preference-desc">{text}</span></span><ChevronRight size={16} className="preference-nav-chevron" aria-hidden="true" /></button>;

  return <SettingsPage title="Tools and permissions" description={scopeLabel ? `For “${scopeLabel}” and for new threads. Other threads keep their own choices.` : 'For your next thread and the ones after it. Existing threads keep their own choices.'}
    actions={onBack && <button type="button" className="secondary" onClick={onBack}>Back to thread</button>}>
    {error && <p role="alert" className="error-banner">{error}</p>}
    <SettingsSection title="When to ask you">
      <SettingsRow title="Permission mode" description={`${approvalNotes[accessMode]} A model can never give itself more access.`}
        control={<ApprovalSegmented value={accessMode} onChange={mode => onAccessModeChange?.(mode)} disabled={busy || !nativeAvailable || !onAccessModeChange} name="tools-access" label="Permission mode" />} />
      {nav('permission-rules', 'Permission rules', rules ? `${rules} ${rules === 1 ? 'rule decides' : 'rules decide'} before the mode does.` : 'Always allow, ask or refuse certain commands, files and sites.')}
      {nav('hooks', 'Hooks', 'Your own scripts before and after tools run.')}
    </SettingsSection>

    <SettingsSection title="Tools for API models" description="Connected agents bring their own tools."
      action={<span className="tools-summary" aria-live="polite">{summary}{unusable ? ` · ${unusable} unavailable` : ''}{saving ? ' · Saving…' : ''}</span>}>
      {unusable > 0 && <p className="settings-foot" role="status">Something here cannot be used right now. Turn it off or finish its setup before you send a message.</p>}
      <SettingsRow title="Toolset" description="Smaller sets leave more room for the conversation."
        control={id => <Select id={id} label="Toolset" value={preset as (typeof TOOLSETS)[number]['value']} options={TOOLSETS} disabled={busy || !onPresetChange} onChange={value => onPresetChange?.(value)} />} />
      <SettingsRow title="Files in the project" note={has('__workspace') && noFolder ? 'Choose a folder first' : undefined}
        description={folder ? <>Reads, searches and edits <span className="settings-path" title={folder}>{shortPath(folder)}</span></> : pending ? 'Checking the project folder…' : 'Reads, searches and edits files once a folder is chosen.'}
        control={id => <span className="settings-pair">
          <button type="button" className="secondary" disabled={!nativeAvailable || busy || choosing} onClick={() => void chooseFolder()}>{choosing ? 'Choosing…' : folder ? 'Change folder' : 'Choose folder'}</button>
          <Switch id={id} label="Files in the project" checked={has('__workspace')} disabled={locked || (!has('__workspace') && (!folder || !room(WORKSPACE_TOOLS)))} onChange={on => set('__workspace', on)} /></span>} />
      <SettingsRow title="Commands and code" note={has('__execution') && noFolder ? 'Choose a folder first' : undefined}
        description={`Runs with your account’s own files and network. There is no sandbox. ${accessMode === 'fullAccess' ? 'It follows the permission mode.' : 'It asks each time.'}`}
        control={id => <Switch id={id} label="Commands and code" checked={has('__execution')} disabled={locked || (!has('__execution') && (!folder || !room(1)))} onChange={on => set('__execution', on)} />} />
      <SettingsRow title="Browser" note={has('__browser') && !browser ? 'Not set up' : undefined}
        description={small ? 'Not part of this toolset.' : browser ? 'Opens pages, clicks and takes pictures in a browser of its own.' : 'Set it up on the Browser page first.'}
        control={id => <span className="settings-pair">{!browser && onNavigate && <button type="button" className="secondary" disabled={busy} onClick={() => onNavigate('browser-use')}>Set up</button>}
          <Switch id={id} label="Browser" checked={has('__browser')} disabled={locked || (!has('__browser') && (!browser || small || !room(BROWSER_TOOLS)))} onChange={on => set('__browser', on)} /></span>} />
      <SettingsRow title="Phones and emulators" description={small ? 'Not part of this toolset.' : 'Looks at, taps and types on Android devices connected to this computer. Each step follows the permission mode.'}
        control={id => <Switch id={id} label="Phones and emulators" checked={has('__device')} disabled={locked || (!has('__device') && (small || !room(DEVICE_TOOLS)))} onChange={on => set('__device', on)} />} />
      {has('__daytona') && <SettingsRow title="Cloud code" note="Not available any more" description="Turn it off for this thread. What it did before can still be read." control={id => <Switch id={id} label="Cloud code" checked disabled={locked} onChange={() => set('__daytona', false)} />} />}
      {has('__computer') && <SettingsRow title="Computer" note="Not available in this version" description="Turn it off for this thread." control={id => <Switch id={id} label="Computer" checked disabled={locked} onChange={() => set('__computer', false)} />} />}
      {skills.length > 0 && nav('skills', 'Skills', `${skills.length} active: ${skills.slice(0, 4).join(', ')}${skills.length > 4 ? ` and ${skills.length - 4} more` : ''}. They use one tool together.`)}
      {count > 0 && <p className="settings-foot">{count} of {LIMIT} tools in use, besides the built-in ones.</p>}
    </SettingsSection>

    <SettingsSection title="Connected services" description="Servers and plugins an API model can use as a whole."
      action={onNavigate && <button type="button" className="secondary" disabled={busy} onClick={() => onNavigate('connectors')}>Manage</button>}>
      {connected.map(item => <SettingsRow key={item.id} title={connectorName(item)} description={`${item.tools.length} ${item.tools.length === 1 ? 'tool' : 'tools'}`}
        control={id => <Switch id={id} label={connectorName(item)} checked={has(item.id)} disabled={locked} onChange={on => set(item.id, on)} />} />)}
      {lostServers.map(id => <SettingsRow key={id} title={items.find(item => item.id === id) ? connectorName(items.find(item => item.id === id)!) : id} note="Not connected"
        control={<button type="button" className="secondary" aria-label={`Remove ${id}`} disabled={busy} onClick={() => set(id, false)}>Remove</button>} />)}
      {selectedTools.map(tool => <SettingsRow key={`${tool.connectorId}:${tool.toolName}`} title={`${tool.connectorId} · ${tool.toolName}`} note={gone(tool) ? 'Not connected' : 'Single tool'}
        control={<button type="button" className="secondary" aria-label={`Remove ${tool.connectorId} · ${tool.toolName}`} disabled={busy || !onToolsChange}
          onClick={() => onToolsChange?.(selectedTools.filter(item => item.connectorId !== tool.connectorId || item.toolName !== tool.toolName))}>Remove</button>} />)}
      {!connected.length && !selectedTools.length && !lostServers.length && <p className="settings-foot">{pending ? 'Looking for services…' : 'No service is connected yet.'}</p>}
    </SettingsSection>
  </SettingsPage>;
}
