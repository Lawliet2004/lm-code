import { ChevronRight, Loader } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { formatBytes } from '../lib/formatBytes';
import { setPace, useOnBattery, usePace } from '../lib/pace';
import { formatRelativeTime } from '../lib/relativeTime';
import { lightweightStartup, saveLightweightStartup } from '../lib/startup';
import type { MaintenanceReport, MaintenanceSettings as Settings, MaintenanceView, WorktreeSettings } from '../lib/types';
import { enableRestore, restoreEnabled } from '../lib/workspaceSession';
import { SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import type { Page } from './Sidebar';
import { ConfirmButton } from './ui/ConfirmButton';
import { Choice, OptionalNumber, Switch } from './ui/Fields';

const AWAKE = [{ value: 'never', label: 'Never' }, { value: 'working', label: 'While agents work' }, { value: 'always', label: 'Always' }] as const;
const PACES = [{ value: 'auto', label: 'Automatic' }, { value: 'full', label: 'Full speed' }, { value: 'save', label: 'Save power' }] as const;
const DAYS = (value: number) => (value === 1 ? 'day' : 'days');
/** Views that remember their layout. Threads and settings are not among them. */
const LAYOUT_KEYS = ['lmcode-git-settings', 'lmcode-git-prefs', 'lmcode-collapsed-folders', 'lmcode-project-view-v1', 'lmcode-project-view-v2', 'lmcode-project-mru-v1'];
const count = (amount: number, one: string) => `${amount} ${one}${amount === 1 ? '' : 's'}`;

function outcome(report: MaintenanceReport): string {
  const parts = [report.worktrees && `${count(report.worktrees, 'worktree')} removed`, report.deletedThreads && `${count(report.deletedThreads, 'thread')} deleted`,
    report.trashedThreads && `${count(report.trashedThreads, 'thread')} moved to Trash`, report.bytes && `${formatBytes(report.bytes)} freed`].filter(Boolean);
  return parts.length ? parts.join(', ') : 'nothing had to go';
}

export function MaintenanceSettings({ onResetAppearance, onNavigate, onRefreshBootstrap }: {
  onResetAppearance: () => void; onNavigate: (page: Page) => void; onRefreshBootstrap: () => Promise<void>;
}) {
  const [view, setView] = useState<MaintenanceView>();
  const [cleanup, setCleanup] = useState<WorktreeSettings['cleanup']>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [lightweight, setLightweight] = useState(lightweightStartup);
  const [restore, setRestore] = useState(restoreEnabled);
  const pace = usePace(), battery = useOnBattery();
  const load = useCallback(async () => { try { setView(await api.maintenance()); } catch (e) { setError(errorMessage(e)); } }, []);
  useEffect(() => {
    if (!nativeAvailable) return;
    void load();
    void api.worktreeSettings?.().then(found => setCleanup(found.settings.cleanup), () => {});
    // It starts and stops holding the computer awake a few seconds after a change.
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 6000);
    return () => clearInterval(timer);
  }, [load]);

  const settings = view?.settings;
  function change(patch: Partial<Settings>) {
    if (!view) return;
    setError('');
    setView({ ...view, settings: { ...view.settings, ...patch } });
    void api.maintenance({ ...view.settings, ...patch }).then(setView, e => { setError(errorMessage(e)); void load(); });
  }
  async function run(name: string, task: () => Promise<string>) {
    setBusy(name); setError(''); setNotice('');
    try { setNotice(await task()); await load(); } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(''); }
  }
  /** Settings that are only kept in this app's window. */
  const keep = (task: () => void) => { try { task(); setError(''); } catch (e) { setError(errorMessage(e)); } };
  const rules = cleanup ? [cleanup.deletedThreads, cleanup.merged, cleanup.unchanged, cleanup.inactiveDays != null, cleanup.settledDays != null].filter(Boolean).length : 0;
  return <SettingsPage title="Maintenance" description="Keeps long work going, and keeps LM Code small and tidy.">
    {error && <p className="error-banner" role="alert">{error}</p>}
    {notice && <p className="catalog-notice" role="status">{notice}</p>}
    {settings && <SettingsSection title="Power">
      <SettingsRow title="Keep the computer awake" note={view.awake.holding ? 'Awake now' : undefined}
        description={view.awake.problem ? <span role="alert">This system did not allow it: {view.awake.problem}</span> : 'A computer that goes to sleep stops every agent. Closing a laptop still puts most of them to sleep.'}
        onReset={settings.awake !== 'working' ? () => change({ awake: 'working' }) : undefined}
        control={<Choice label="Keep the computer awake" value={settings.awake} options={AWAKE} onChange={awake => change({ awake })} />} />
      <SettingsRow title="Keep the screen on too" control={id => <Switch id={id} label="Keep the screen on too" checked={settings.screen} disabled={settings.awake === 'never'} onChange={screen => change({ screen })} />} />
      <SettingsRow title="Background checks" note={battery ? 'On battery now' : undefined} onReset={pace !== 'auto' ? () => setPace('auto') : undefined}
        description={pace === 'save' ? 'Looks at Git, pull requests and issues four times less often. Agents work as fast as always.' : pace === 'full' ? 'Looks at Git, pull requests and issues as often as when plugged in.' : 'Git, pull requests and issues are looked at less often while the computer runs on its battery.'}
        control={<Choice label="Background checks" value={pace} options={PACES} onChange={setPace} />} />
    </SettingsSection>}

    <SettingsSection title="Starting">
      {settings && <SettingsRow title="Continue threads after a restart" description="Threads that were working when LM Code closed go on by themselves. They are asked to check what is already done first."
        control={id => <Switch id={id} label="Continue threads after a restart" checked={settings.continueThreads} onChange={continueThreads => change({ continueThreads })} />} />}
      <SettingsRow title="Reopen files" description="Opens the files again that were open in the last project. Terminals and browser tabs stay closed."
        control={id => <Switch id={id} label="Reopen files" checked={restore} onChange={on => keep(() => { enableRestore(on); setRestore(on); })} />} />
      <SettingsRow title="Light start" description="Checks agent accounts two seconds later, for slower computers. Threads are there right away."
        control={id => <Switch id={id} label="Light start" checked={lightweight} onChange={on => keep(() => { saveLightweightStartup(on); setLightweight(on); })} />} />
    </SettingsSection>

    {settings && <SettingsSection title="Daily upkeep" description="Runs once a day while no thread is working."
      action={<button type="button" className="secondary" disabled={!!busy} onClick={() => void run('upkeep', async () => { const report = await api.runMaintenance(); await onRefreshBootstrap(); return `Done: ${outcome(report)}.${report.problems.length ? ` ${report.problems.join(' ')}` : ''}`; })}>
        {busy === 'upkeep' && <Loader size={14} className="spinning" aria-hidden="true" />}{busy === 'upkeep' ? 'Working…' : 'Run now'}</button>}>
      <SettingsRow title="Move archived threads to Trash" description="Counted from the last message. Pinned threads stay."
        control={id => <OptionalNumber id={id} label="Move archived threads to Trash" numberLabel="Days before an archived thread goes to Trash" value={settings.trashArchived} first={90} unit={DAYS} onChange={trashArchived => change({ trashArchived })} />} />
      <SettingsRow title="Empty Trash" description="Deletes threads for good once they were in Trash this long."
        control={id => <OptionalNumber id={id} label="Empty Trash" numberLabel="Days in Trash" value={settings.emptyTrash} first={30} unit={DAYS} onChange={emptyTrash => change({ emptyTrash })} />} />
      <button type="button" className="preference-row preference-nav" onClick={() => onNavigate('worktrees')}>
        <span className="preference-copy"><span className="preference-title">Clean up worktrees</span><span className="preference-desc">{rules ? `${count(rules, 'rule')} on` : 'No rules yet. Worktrees stay until you remove them.'}</span></span>
        <ChevronRight size={16} className="preference-nav-chevron" aria-hidden="true" /></button>
      <SettingsRow title="Compact the database" description="Gives the space of deleted threads back to your disk when it is worth it."
        control={id => <Switch id={id} label="Compact the database" checked={settings.compact} onChange={compact => change({ compact })} />} />
      {view.last && <p className="settings-foot">Last run {formatRelativeTime(view.last.at)}: {outcome(view.last)}.{view.last.problems.length > 0 && ` ${view.last.problems.join(' ')}`}</p>}
    </SettingsSection>}

    <SettingsSection title="Repair">
      {view && <SettingsRow title="Database" description={`${formatBytes(view.databaseBytes)}${view.reusableBytes > 1_048_576 ? `, ${formatBytes(view.reusableBytes)} of it unused` : ''}`}
        control={<button type="button" className="secondary" disabled={!!busy} onClick={() => void run('compact', async () => `Freed ${formatBytes(await api.compactDatabase())}.`)}>{busy === 'compact' ? 'Compacting…' : 'Compact now'}</button>} />}
      <SettingsRow title="Read everything again" description="Reloads threads, projects and providers from disk."
        control={<button type="button" className="secondary" disabled={!!busy} onClick={() => void run('reload', async () => { await onRefreshBootstrap(); return 'Reloaded.'; })}>{busy === 'reload' ? 'Reloading…' : 'Reload'}</button>} />
      <SettingsRow title="Layout" description="Forgets folded folders, the project order and how Git views were arranged."
        control={<ConfirmButton label="Reset layout" confirm="Reset it" onConfirm={() => keep(() => { for (const key of LAYOUT_KEYS) localStorage.removeItem(key); setNotice('The layout is back to how it came. It shows after a restart.'); })} />} />
      <SettingsRow title="Appearance" description="Theme, fonts and spacing as they came."
        control={<ConfirmButton label="Reset appearance" confirm="Reset it" onConfirm={() => { onResetAppearance(); setNotice('The appearance is back to how it came.'); }} />} />
    </SettingsSection>

    <SettingsSection title="More">
      <button type="button" className="preference-row preference-nav" onClick={() => onNavigate('storage')}>
        <span className="preference-copy"><span className="preference-title">Storage</span><span className="preference-desc">What each thread keeps on disk.</span></span><ChevronRight size={16} className="preference-nav-chevron" aria-hidden="true" /></button>
      <button type="button" className="preference-row preference-nav" onClick={() => onNavigate('diagnostics')}>
        <span className="preference-copy"><span className="preference-title">Diagnostics</span><span className="preference-desc">Processes, memory, failed responses and the log.</span></span><ChevronRight size={16} className="preference-nav-chevron" aria-hidden="true" /></button>
    </SettingsSection>
  </SettingsPage>;
}
