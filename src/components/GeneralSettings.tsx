import { ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { DEFAULT_APP_SETTINGS, updateAppSettings, useAppSettings, type AppSettings, type When } from '../lib/appSettings';
import { labelFor } from '../lib/keybindings';
import { formatTime } from '../lib/clock';
import type { MaintenanceSettings } from '../lib/types';
import { SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import type { Page } from './Sidebar';
import { Choice, Switch } from './ui/Fields';

const WHEN = [{ value: 'never', label: 'Never' }, { value: 'away', label: 'When I’m away' }, { value: 'always', label: 'Always' }] as const;
const CLOCK = [{ value: 'system', label: 'System' }, { value: '12', label: '12-hour' }, { value: '24', label: '24-hour' }] as const;
const QUIT = [{ value: 'hold', label: 'Hold' }, { value: 'twice', label: 'Press twice' }, { value: 'once', label: 'Press once' }] as const;
const MORE: [Page, string, string][] = [
  ['threads', 'Threads', 'The agent, model and place new threads start with.'],
  ['context', 'Context and memory', 'What agents know about a project: search, documents, notes and memory.'],
  ['maintenance', 'Maintenance', 'Staying awake, daily upkeep and what happens after a restart.'],
];

export function GeneralSettings({ onPage }: { onPage: (page: Page) => void }) {
  const settings = useAppSettings();
  const [native, setNative] = useState<MaintenanceSettings>();
  const [error, setError] = useState('');
  const [tested, setTested] = useState('');
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    void api.maintenance?.().then(view => { if (current) setNative(view.settings); }, () => {});
    return () => { current = false; };
  }, []);
  const reset = <K extends keyof AppSettings>(key: K) => (settings[key] !== DEFAULT_APP_SETTINGS[key] ? () => updateAppSettings({ [key]: DEFAULT_APP_SETTINGS[key] }) : undefined);
  const when = (key: 'notifyDone' | 'notifyNeeded' | 'notifyFailed', label: string) => <Choice label={label} value={settings[key]} options={WHEN} onChange={(value: When) => updateAppSettings({ [key]: value })} />;
  async function test() {
    setTested('');
    try { await api.showNotification('LM Code', 'Notifications work.', undefined, false); setTested('Sent. If nothing appeared, look at the notification settings of your system.'); }
    catch (e) { setTested(errorMessage(e)); }
  }
  function stay(closeToTray: boolean) {
    if (!native) return;
    const before = native;
    setNative({ ...native, closeToTray }); setError('');
    void api.maintenance({ ...native, closeToTray }).catch(e => { setNative(before); setError(errorMessage(e)); });
  }
  return <SettingsPage title="General" description="How LM Code gets your attention, and when it asks first.">
    {error && <p className="error-banner" role="alert">{error}</p>}
    <SettingsSection title="Notifications" description="From your system. You are away when another window or another thread is open. A click opens the thread."
      action={nativeAvailable && <button type="button" className="secondary" onClick={() => void test()}>Send a test</button>}>
      {tested && <p className="settings-foot" role="status">{tested}</p>}
      <SettingsRow title="A thread needs you" description="It asks a question or waits for your approval." onReset={reset('notifyNeeded')} control={when('notifyNeeded', 'A thread needs you')} />
      <SettingsRow title="A response is ready" onReset={reset('notifyDone')} control={when('notifyDone', 'A response is ready')} />
      <SettingsRow title="A response failed" onReset={reset('notifyFailed')} control={when('notifyFailed', 'A response failed')} />
      <SettingsRow title="Play a sound" control={id => <Switch id={id} label="Play a sound" checked={settings.notifySound} onChange={notifySound => updateAppSettings({ notifySound })} />} />
      <SettingsRow title="Show the start of the answer" description="It can then be read on a locked screen. Off shows only the name of the thread."
        control={id => <Switch id={id} label="Show the start of the answer" checked={settings.notifyText} onChange={notifyText => updateAppSettings({ notifyText })} />} />
    </SettingsSection>

    <SettingsSection title="Closing and leaving">
      {native && <SettingsRow title="Keep running without a window" description="Closing the window leaves LM Code in the system tray, so threads and scheduled tasks go on. Quit from the tray."
        control={id => <Switch id={id} label="Keep running without a window" checked={native.closeToTray} onChange={stay} />} />}
      <SettingsRow title="Quit shortcut" description={`${labelFor('app.quit') || 'It has no keys.'}${labelFor('app.quit') ? '. Holding it, or pressing it twice, keeps a slip from closing the app.' : ''}`} onReset={reset('quitKey')}
        control={<Choice label="Quit shortcut" value={settings.quitKey} options={QUIT} onChange={quitKey => updateAppSettings({ quitKey })} />} />
      <SettingsRow title="Ask before quitting while agents work" onReset={reset('askQuit')}
        control={id => <Switch id={id} label="Ask before quitting while agents work" checked={settings.askQuit} onChange={askQuit => updateAppSettings({ askQuit })} />} />
      <SettingsRow title="Ask before closing a busy terminal" description="When a command still runs in it." onReset={reset('askTerminal')}
        control={id => <Switch id={id} label="Ask before closing a busy terminal" checked={settings.askTerminal} onChange={askTerminal => updateAppSettings({ askTerminal })} />} />
      <SettingsRow title="Ask before moving a thread to Trash" description="Threads can be restored from Trash either way." onReset={reset('askTrash')}
        control={id => <Switch id={id} label="Ask before moving a thread to Trash" checked={settings.askTrash} onChange={askTrash => updateAppSettings({ askTrash })} />} />
      <SettingsRow title="Ask before archiving a thread" onReset={reset('askArchive')}
        control={id => <Switch id={id} label="Ask before archiving a thread" checked={settings.askArchive} onChange={askArchive => updateAppSettings({ askArchive })} />} />
      <SettingsRow title="Ask before unpinning a thread" onReset={reset('askUnpin')}
        control={id => <Switch id={id} label="Ask before unpinning a thread" checked={settings.askUnpin} onChange={askUnpin => updateAppSettings({ askUnpin })} />} />
    </SettingsSection>

    <SettingsSection title="Display">
      <SettingsRow title="Time" description={`Now it is ${formatTime(Date.now())}.`} onReset={reset('clock')}
        control={<Choice label="Time" value={settings.clock} options={CLOCK} onChange={clock => updateAppSettings({ clock })} />} />
      <SettingsRow title="Pull requests button" description="Under the thread list. The page stays in Settings either way." onReset={reset('dockPulls')} control={id => <Switch id={id} label="Pull requests button" checked={settings.dockPulls} onChange={dockPulls => updateAppSettings({ dockPulls })} />} />
      <SettingsRow title="Issues button" onReset={reset('dockIssues')} control={id => <Switch id={id} label="Issues button" checked={settings.dockIssues} onChange={dockIssues => updateAppSettings({ dockIssues })} />} />
      <SettingsRow title="Usage button" onReset={reset('dockUsage')} control={id => <Switch id={id} label="Usage button" checked={settings.dockUsage} onChange={dockUsage => updateAppSettings({ dockUsage })} />} />
    </SettingsSection>

    <SettingsSection title="Often looked for">
      {MORE.map(([page, title, text]) => <button key={page} type="button" className="preference-row preference-nav" onClick={() => onPage(page)}>
        <span className="preference-copy"><span className="preference-title">{title}</span><span className="preference-desc">{text}</span></span>
        <ChevronRight size={16} className="preference-nav-chevron" aria-hidden="true" /></button>)}
    </SettingsSection>
  </SettingsPage>;
}
