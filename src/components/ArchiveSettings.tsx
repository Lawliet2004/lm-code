import { confirm } from '@tauri-apps/plugin-dialog';
import { Archive, ArchiveRestore, FolderX, Search, Trash2 } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { formatDateTime } from '../lib/clock';
import { useProjectSettings } from '../lib/projectSettings';
import { formatRelativeTime } from '../lib/relativeTime';
import { shortPath } from '../lib/shortPath';
import { historyTitle } from '../lib/threadTitle';
import type { Conversation, MaintenanceSettings, WorkspaceIndex } from '../lib/types';
import { ProjectScope, SettingsEmpty, SettingsPage } from '../settings/ui';
import { ProjectIconBadge } from './ProjectIconBadge';
import type { Page } from './Sidebar';
import { Choice } from './ui/Fields';
import './ArchiveSettings.css';

const STEP = 40;
type View = 'archived' | 'trash' | 'projects';
const count = (amount: number) => `${amount} ${amount === 1 ? 'thread' : 'threads'}`;

export function ArchiveSettings({ conversations = [], workspaceIndex, onUnarchive, onWorkspaceChange, onTrash, onDelete, onOpen, onNavigate }: {
  conversations?: Conversation[]; workspaceIndex?: WorkspaceIndex; onWorkspaceChange?: (index: WorkspaceIndex) => void;
  onUnarchive?: (id: string) => Promise<void>; onTrash?: (id: string) => Promise<void>; onDelete?: (ids: string[]) => void | Promise<void>;
  onOpen?: (id: string) => void; onNavigate?: (page: Page) => void;
}) {
  const [view, setView] = useState<View>('archived');
  const [project, setProject] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [limit, setLimit] = useState(STEP);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [rules, setRules] = useState<MaintenanceSettings>();
  const looks = useProjectSettings();
  const words = useDeferredValue(query.trim().toLowerCase());
  const tasks = workspaceIndex?.tasks ?? {};
  const projects = workspaceIndex?.projects ?? [];
  const removed = workspaceIndex?.removedProjects ?? [];

  useEffect(() => { if (nativeAvailable) void api.maintenance?.().then(found => setRules(found.settings), () => {}); }, []);
  useEffect(() => { setPicked(new Set()); setLimit(STEP); }, [view, project, words]);

  const { archived, trash } = useMemo(() => {
    const at = (thread: Conversation) => tasks[thread.id]?.trashedAt ?? 0;
    const known = conversations.filter(thread => !tasks[thread.id]?.parentThread);
    return { trash: known.filter(at).sort((a, b) => at(b) - at(a)), archived: known.filter(thread => tasks[thread.id]?.archived && !at(thread)).sort((a, b) => b.updatedAt - a.updatedAt) };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversations, workspaceIndex]);
  const all = view === 'trash' ? trash : archived;
  const shown = all.filter(thread => (!project || tasks[thread.id]?.projectId === project) && (!words || historyTitle(thread.title).toLowerCase().includes(words)));
  // A thread that left the list must not stay picked.
  const chosen = shown.filter(thread => picked.has(thread.id)).map(thread => thread.id);

  async function run(name: string, task: () => Promise<unknown>) {
    setBusy(name); setError('');
    try { await task(); } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(''); }
  }
  /** One after the other, because each one rewrites the same index. */
  const each = async (ids: string[], task?: (id: string) => Promise<void>) => { for (const id of ids) await task?.(id); setPicked(new Set()); };
  const restore = (ids: string[]) => run('restore', () => each(ids, onUnarchive));
  const discard = (ids: string[]) => run('trash', () => each(ids, onTrash));
  const erase = (ids: string[], what: string) => run('erase', async () => {
    if (!await confirm(`Delete ${what} for good? Messages, files the agent kept and checkpoints go with ${ids.length === 1 ? 'it' : 'them'}. This cannot be undone.`, { title: 'Delete for good?', kind: 'warning', okLabel: 'Delete for good' })) return;
    await onDelete?.(ids);
    setPicked(new Set());
  });
  const recover = (id: string, forget: boolean) => run('project', async () => {
    if (forget && !await confirm('Forget this project? Its threads and files stay, but it can no longer be restored from here.', { title: 'Forget project?', kind: 'warning', okLabel: 'Forget' })) return;
    onWorkspaceChange?.(await api.recoverProject(id, forget));
  });
  const toggle = (id: string) => setPicked(current => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });
  const days = view === 'trash' ? rules?.emptyTrash : rules?.trashArchived;

  return <SettingsPage title="Archive and Trash" description="Threads you put away. They stay on this computer until you delete them for good."
    scope={view !== 'projects' && projects.length > 0 && <ProjectScope projects={projects} value={project} onChange={setProject} label="Threads of" />}>
    {error && <p className="error-banner" role="alert">{error}</p>}
    <div className="archive-bar">
      <Choice label="What to show" value={view} onChange={setView} options={[
        { value: 'archived', label: `Archived ${archived.length || ''}`.trim() }, { value: 'trash', label: `Trash ${trash.length || ''}`.trim() },
        ...(removed.length ? [{ value: 'projects' as const, label: `Removed projects ${removed.length}` }] : [])]} />
      {view !== 'projects' && all.length > 0 && <label className="archive-find"><Search size={14} aria-hidden="true" />
        <input type="search" aria-label="Find a thread" placeholder="Find a thread" value={query} onChange={event => setQuery(event.target.value)} /></label>}
      {view === 'trash' && trash.length > 0 && !chosen.length && onDelete && <button type="button" className="secondary" disabled={!!busy} onClick={() => void erase(shown.map(thread => thread.id), shown.length === trash.length ? `everything in Trash (${count(trash.length)})` : count(shown.length))}>
        {shown.length === trash.length ? 'Empty Trash' : `Delete these ${shown.length}`}</button>}
    </div>

    {view === 'projects' ? <div className="preference-group">{removed.map(({ project: item, chats }) => <div key={item.id} className="preference-row">
      <div className="preference-copy"><span className="preference-title">{item.name}</span><span className="preference-desc settings-path" title={item.path}>{shortPath(item.path)}{chats?.length ? ` · ${count(chats.length)}` : ''}</span></div>
      <span className="settings-pair"><button type="button" className="secondary" disabled={!!busy} onClick={() => void recover(item.id, false)}>Restore project</button>
        <button type="button" className="secondary" disabled={!!busy} onClick={() => void recover(item.id, true)}>Forget</button></span></div>)}</div>
    : !all.length ? <SettingsEmpty icon={view === 'trash' ? <Trash2 size={20} /> : <Archive size={20} />} title={view === 'trash' ? 'Trash is empty' : 'Nothing is archived'}>
      {view === 'trash' ? 'Threads you delete come here first.' : 'Archive a thread in the sidebar to take it out of the way. It can still be found by searching.'}</SettingsEmpty>
    : <>
      <div className="archive-select" data-active={chosen.length > 0 || undefined}>
        <label><input type="checkbox" checked={chosen.length > 0 && chosen.length === shown.length} ref={box => { if (box) box.indeterminate = chosen.length > 0 && chosen.length < shown.length; }} disabled={!shown.length}
          onChange={event => setPicked(new Set(event.target.checked ? shown.map(thread => thread.id) : []))} /> {chosen.length ? `${count(chosen.length)} selected` : `Select all ${shown.length}`}</label>
        {chosen.length > 0 && <span className="settings-pair">
          {onUnarchive && <button type="button" className="secondary" disabled={!!busy} onClick={() => void restore(chosen)}>{busy === 'restore' ? 'Restoring…' : 'Restore'}</button>}
          {view === 'archived' && onTrash && <button type="button" className="secondary" disabled={!!busy} onClick={() => void discard(chosen)}>{busy === 'trash' ? 'Moving…' : 'Move to Trash'}</button>}
          {view === 'trash' && onDelete && <button type="button" className="secondary danger" disabled={!!busy} onClick={() => void erase(chosen, count(chosen.length))}>Delete for good…</button>}
        </span>}
      </div>
      <ul className="archive-list" aria-label={view === 'trash' ? 'Threads in Trash' : 'Archived threads'}>
        {shown.slice(0, limit).map(thread => {
          const title = historyTitle(thread.title) || 'Untitled thread';
          const time = view === 'trash' ? tasks[thread.id]?.trashedAt ?? 0 : thread.updatedAt;
          const home = projects.find(item => item.id === tasks[thread.id]?.projectId);
          return <li key={thread.id}>
            <input type="checkbox" aria-label={`Select ${title}`} checked={picked.has(thread.id)} onChange={() => toggle(thread.id)} />
            <button type="button" className="archive-title" onClick={() => onOpen?.(thread.id)} disabled={!onOpen || view === 'trash'} title={view === 'trash' ? 'Restore it to open it' : 'Open'}>
              <span>{title}</span>
              <small>{home && <><ProjectIconBadge projectId={home.id} name={home.name} config={looks[home.id]?.icon} size="xs" /> {home.name} · </>}<time title={formatDateTime(time)}>{view === 'trash' ? 'In Trash since ' : ''}{formatRelativeTime(time)}</time></small>
            </button>
            {onUnarchive && <button type="button" className="icon-button" aria-label={`Restore ${title}`} title="Restore" disabled={!!busy} onClick={() => void restore([thread.id])}><ArchiveRestore size={15} /></button>}
            {view === 'archived' ? onTrash && <button type="button" className="icon-button" aria-label={`Move ${title} to Trash`} title="Move to Trash" disabled={!!busy} onClick={() => void discard([thread.id])}><Trash2 size={15} /></button>
              : onDelete && <button type="button" className="icon-button" aria-label={`Delete ${title} for good`} title="Delete for good" disabled={!!busy} onClick={() => void erase([thread.id], `“${title}”`)}><FolderX size={15} /></button>}
          </li>;
        })}
        {!shown.length && <li className="is-empty" role="status">{words ? `Nothing here matches “${query.trim()}”.` : 'Nothing here from this project.'}</li>}
        {shown.length > limit && <li className="is-more"><button type="button" onClick={() => setLimit(limit + STEP)}>Show more</button></li>}
      </ul>
    </>}
    {rules && view !== 'projects' && <p className="archive-rule">{days != null
      ? view === 'trash' ? `Threads are deleted for good after ${days} ${days === 1 ? 'day' : 'days'} in Trash.` : `Threads move to Trash ${days} ${days === 1 ? 'day' : 'days'} after their last message.`
      : view === 'trash' ? 'Trash is not emptied by itself.' : 'Archived threads stay until you move them.'} {onNavigate && <button type="button" onClick={() => onNavigate('maintenance')}>Change</button>}</p>}
  </SettingsPage>;
}
