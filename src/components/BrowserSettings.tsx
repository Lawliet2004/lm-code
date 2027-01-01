import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { DEVICES, isSearchUrl, PRIVATE, SEARCH_ENGINES, SHARED, updateBrowserSettings, useBrowserSettings, type SearchEngine } from '../lib/browserSettings';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { forgetAll } from '../lib/browserHistory';
import type { AutomationConfig, BrowserProfile } from '../lib/types';
import { SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { SCHEMES } from './BrowserMenu';
import { ConfirmButton } from './ui/ConfirmButton';
import { Choice, NumberField, Switch, TextField } from './ui/Fields';
import { FolderField } from './ui/FolderField';
import { Select } from './ui/Select';

type Check = { available: boolean; message: string };
const BROWSERS = [{ value: 'chrome', label: 'Google Chrome' }, { value: 'msedge', label: 'Microsoft Edge' }] as const;

export function BrowserSettings({ onNavigate }: { onNavigate?: (page: 'execution' | 'tools') => void }) {
  const settings = useBrowserSettings();
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    void api.browserProfiles('list').then(list => { if (current) setProfiles(list); }, e => { if (current) setError(errorMessage(e)); });
    return () => { current = false; };
  }, []);
  const change = async (action: 'add' | 'rename' | 'clear' | 'delete', id?: string, name?: string) => {
    const next = await api.browserProfiles(action, id, name);
    setProfiles(next); setError('');
    if (action === 'delete' && settings.profile === id) updateBrowserSettings({ profile: SHARED });
  };
  const quietly = (task: Promise<unknown>, said: string) => { setDone(''); void task.then(() => { setError(''); setDone(said); }, e => setError(errorMessage(e))); };
  const engine = SEARCH_ENGINES.find(item => item.value === settings.search);

  return <SettingsPage title="Browser" description="The browser beside your threads, and the separate one that API models can use.">
    {error && <p className="error-banner" role="alert">{error}</p>}
    <SettingsSection title="Links and search">
      <SettingsRow title="Open links in" description={settings.links === 'app' ? 'Ctrl or ⌘ and a click opens the system browser instead.' : 'Links in answers and in pull requests leave LM Code.'}
        control={<Choice label="Open links in" value={settings.links} options={[{ value: 'app', label: 'LM Code' }, { value: 'system', label: 'System browser' }]} onChange={links => updateBrowserSettings({ links })} />} />
      <SettingsRow title="Search engine" description="For words typed in the address field." onReset={settings.search === 'duckduckgo' ? undefined : () => updateBrowserSettings({ search: 'duckduckgo' })}
        control={id => <Select id={id} label="Search engine" value={settings.search} options={[...SEARCH_ENGINES.map(({ value, label }) => ({ value, label })), { value: 'custom' as SearchEngine, label: 'Another one' }]}
          onChange={search => updateBrowserSettings({ search, ...(search === 'custom' && !settings.searchUrl && engine && { searchUrl: engine.url }) })} />} />
      {settings.search === 'custom' && <SettingsRow title="Search address" description={<>Put <code>%s</code> where the words go.</>}
        control={id => <TextField id={id} label="Search address" mono wide value={settings.searchUrl} placeholder="https://example.com/search?q=%s" maxLength={500}
          onCommit={searchUrl => { if (!isSearchUrl(searchUrl)) throw new Error('Write a web address with %s in it.'); updateBrowserSettings({ searchUrl }); }} />} />}
      <SettingsRow title="Suggest pages you had open" description="In the address field. Private pages never come up."
        control={id => <span className="settings-pair"><ConfirmButton label="Forget them" confirm="Forget all?" onConfirm={() => { forgetAll(); setDone('The list of pages is empty.'); }} />
          <Switch id={id} label="Suggest pages you had open" checked={settings.suggest} onChange={suggest => updateBrowserSettings({ suggest })} /></span>} />
    </SettingsSection>

    <SettingsSection title="New pages" description="Each page can still be changed from its own menu.">
      <SettingsRow title="Zoom" onReset={settings.zoom === 1 ? undefined : () => updateBrowserSettings({ zoom: 1 })}
        control={<NumberField label="Zoom" value={Math.round(settings.zoom * 100)} min={25} max={300} step={5} unit="%" onCommit={zoom => updateBrowserSettings({ zoom: zoom / 100 })} />} />
      <SettingsRow title="Size" description="A larger device is drawn smaller, and the page still sees its real size."
        control={id => <Select id={id} label="Size" value={settings.device} options={DEVICES.map(device => ({ value: device.id, label: device.label, hint: device.width ? `${device.width} × ${device.height}` : undefined }))} onChange={device => updateBrowserSettings({ device })} />} />
      <SettingsRow title="Appearance" description="What a page is told about light and dark." control={<Choice label="Appearance" value={settings.scheme} options={SCHEMES} onChange={scheme => updateBrowserSettings({ scheme })} />} />
      <SettingsRow title="Profile" description="Each profile has its own sign-ins. A private page forgets everything when it closes."
        control={id => <Select id={id} label="Profile" value={settings.profile === PRIVATE || profiles.some(profile => profile.id === settings.profile) ? settings.profile : SHARED}
          options={[{ value: SHARED, label: 'Default' }, ...profiles.map(profile => ({ value: profile.id, label: profile.name })), { value: PRIVATE, label: 'Private' }]} onChange={profile => updateBrowserSettings({ profile })} />} />
    </SettingsSection>

    <SettingsSection title="Recordings" description="Record this page is in the menu of a page. Videos go to LM Code in your video folder. This needs FFmpeg.">
      <SettingsRow title="Show clicks and keys" description="Marks the pointer, clicks and shortcut keys. What is typed never shows up as keys." control={id => <Switch id={id} label="Show clicks and keys" checked={settings.recordMarks} onChange={recordMarks => updateBrowserSettings({ recordMarks })} />} />
      <SettingsRow title="Pictures per second" description="More look smoother and take more of the processor." control={<Choice label="Pictures per second" value={String(settings.recordRate)} options={['10', '15', '30'].map(value => ({ value, label: value }))} onChange={rate => updateBrowserSettings({ recordRate: Number(rate) as 10 | 15 | 30 })} />} />
    </SettingsSection>

    <SettingsSection title="Profiles" description="Keep two accounts of the same site apart, or test as somebody new."
      action={<button type="button" className="secondary" disabled={!nativeAvailable} onClick={() => { let number = profiles.length + 1; while (profiles.some(profile => profile.name === `Profile ${number}`)) number++; quietly(change('add', undefined, `Profile ${number}`), ''); }}><Plus size={14} aria-hidden="true" /> Add profile</button>}>
      <SettingsRow title="Default" description="Used by every page unless you choose another one." control={<span className="settings-pair">
        <ConfirmButton label="Clear cookies" confirm="Sign out everywhere?" disabled={!nativeAvailable} onConfirm={() => quietly(api.browserClearShared(true, false), 'Cookies cleared.')} />
        <ConfirmButton label="Clear cache" confirm="Clear it?" disabled={!nativeAvailable} onConfirm={() => quietly(api.browserClearShared(false, true), 'Cache cleared.')} /></span>} />
      {profiles.map(profile => <SettingsRow key={profile.id} title={profile.name} control={<span className="settings-pair">
        <TextField label={`Name of ${profile.name}`} value={profile.name} maxLength={40} onCommit={name => change('rename', profile.id, name)} />
        <ConfirmButton label="Clear" confirm="Clear all its data?" title="Clear everything it remembers" onConfirm={() => quietly(change('clear', profile.id), `${profile.name} is empty again.`)} />
        <ConfirmButton label={`Delete ${profile.name}`} confirm="Delete it?" className="secondary" icon={<Trash2 size={14} />} onConfirm={() => quietly(change('delete', profile.id), `${profile.name} was deleted.`)} /></span>} />)}
      {done && <p className="settings-foot" role="status">{done}</p>}
    </SettingsSection>

    <AgentBrowser onNavigate={onNavigate} />
  </SettingsPage>;
}

/** A browser of its own that API models control through tools. */
function AgentBrowser({ onNavigate }: { onNavigate?: (page: 'execution' | 'tools') => void }) {
  const [config, setConfig] = useState<AutomationConfig>();
  const [check, setCheck] = useState<Check>();
  const [busy, setBusy] = useState<'install' | 'save' | 'reset'>();
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const look = (next: AutomationConfig) => api.automationDiagnostics(next).then(found => setCheck(found.browser), () => setCheck(undefined));
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    void api.getAutomationConfig().then(found => { if (current) { setConfig(found); void look(found); } }, e => { if (current) setError(errorMessage(e)); });
    return () => { current = false; };
  }, []);
  async function run(kind: 'install' | 'save' | 'reset', task: () => Promise<void>) {
    setBusy(kind); setError(''); setNote('');
    try { await task(); } catch (e) { setError(errorMessage(e)); throw e; } finally { setBusy(undefined); }
  }
  const save = (values: Partial<AutomationConfig>) => run('save', async () => { const next = { ...config!, ...values }; await api.saveAutomationConfig(next); setConfig(next); await look(next); });
  const quietly = (task: Promise<void>) => void task.catch(() => {});
  const locked = !config || !!busy;
  const ready = check?.available;
  return <SettingsSection title="Browser for API models" description="A separate window with a profile of its own for each thread. Connected agents bring their own browser tools.">
    {error && <p className="settings-foot" role="alert" data-bad>{error}</p>}
    <SettingsRow title="Let models use a browser" description={config?.browserEnabled ? <>Turn it on for a thread under {onNavigate ? <button type="button" className="text-button" onClick={() => onNavigate('tools')}>Tools and permissions</button> : 'Tools and permissions'}.</> : 'They can open pages, click, type and take pictures. Each step follows your permissions.'}
      control={id => <Switch id={id} label="Let models use a browser" checked={config?.browserEnabled ?? false} disabled={locked || (!ready && !config?.browserEnabled)} onChange={browserEnabled => quietly(save({ browserEnabled }))} />} />
    <SettingsRow title="Engine" note={ready ? 'Installed' : undefined} description={ready ? 'Playwright MCP controls the browser.' : check?.message ?? 'Installs Playwright MCP with your Node.js. The browser itself has to be there already.'}
      control={<span className="settings-pair">{!ready && onNavigate && check?.message.includes('Node') && <button type="button" className="secondary" onClick={() => onNavigate('execution')}>Set up Node.js</button>}
        <button type="button" className="secondary" disabled={locked} onClick={() => quietly(run('install', async () => { const next = await api.installBrowserEngine(); setConfig(next); await look(next); setNote('The engine is ready.'); }))}>{busy === 'install' ? 'Installing…' : ready ? 'Install again' : 'Install'}</button></span>} />
    <SettingsRow title="Browser" control={id => <Select id={id} label="Browser" value={config?.browserChannel ?? 'chrome'} options={BROWSERS} disabled={locked} onChange={browserChannel => quietly(save({ browserChannel }))} />} />
    <SettingsRow title="Work in the background" description="Without a window you can watch." control={id => <Switch id={id} label="Work in the background" checked={config?.headless ?? false} disabled={locked} onChange={headless => quietly(save({ headless }))} />} />
    <SettingsRow title="Another browser program" description="Any browser built on Chromium." control={id => <FolderField id={id} file title="Choose the browser program" label="Another browser program" value={config?.browserExecutablePath ?? ''} placeholder="Uses the one above" disabled={locked} onCommit={browserExecutablePath => save({ browserExecutablePath })} />} />
    <SettingsRow title="Engine folder" control={id => <FolderField id={id} title="Choose the @playwright/mcp folder" label="Engine folder" value={config?.browserPackagePath ?? ''} placeholder="Set by the installation" disabled={locked} onCommit={browserPackagePath => save({ browserPackagePath })} />} />
    <SettingsRow title="Open sessions" description={note || 'Closes every browser a model has open. The next step starts a new one.'}
      control={<button type="button" className="secondary" disabled={locked} onClick={() => quietly(run('reset', async () => { await api.resetAutomation(); setNote('All sessions are closed.'); }))}>{busy === 'reset' ? 'Closing…' : 'Close them'}</button>} />
  </SettingsSection>;
}
