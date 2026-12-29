import { useState, type ReactNode } from 'react';
import { confirm } from '@tauri-apps/plugin-dialog';
import { ArchiveRestore, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { historyTitle } from '../lib/threadTitle';
import type { Conversation, WorkspaceIndex } from '../lib/types';

const PAGE_SIZE = 30;

/** One list with its own filter and paging. */
function ThreadList({ id, heading, note, threads, empty, noun, when, actions }: {
  id: string;
  heading: string;
  note: string;
  threads: Conversation[];
  empty: string;
  noun: string;
  when: (thread: Conversation) => string;
  actions: (thread: Conversation, title: string) => ReactNode;
}) {
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const words = filter.trim().toLowerCase();
  const visible = words ? threads.filter(thread => historyTitle(thread.title).toLowerCase().includes(words)) : threads;
  return (
    <section className="preference-section" aria-labelledby={id}>
      <div className="preference-section-heading">
        <h2 id={id}>{heading} ({threads.length})</h2>
        <p>{note}</p>
      </div>
      <div className="preference-group">
        {threads.length > PAGE_SIZE && <div className="preference-row preference-row-block">
          <input type="search" value={filter} placeholder={`Find ${noun}`} aria-label={`Find ${noun}`}
            onChange={event => { setFilter(event.target.value); setLimit(PAGE_SIZE); }} />
        </div>}
        {!threads.length && <div className="preference-row">
          <div className="preference-copy"><span className="preference-desc">{empty}</span></div>
        </div>}
        {visible.slice(0, limit).map(thread => {
          const title = historyTitle(thread.title) || 'Untitled thread';
          return <div className="preference-row" key={thread.id}>
            <div className="preference-copy">
              <span className="preference-title">{title}</span>
              <span className="preference-desc">{when(thread)}</span>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>{actions(thread, title)}</div>
          </div>;
        })}
        {threads.length > 0 && !visible.length && <div className="preference-row" role="status">Nothing here matches “{filter.trim()}”.</div>}
        {visible.length > limit && <div className="preference-row"><button type="button" className="secondary" onClick={() => setLimit(n => n + PAGE_SIZE)}>Show more</button></div>}
      </div>
    </section>
  );
}

export function ArchiveSettings({
  conversations,
  workspaceIndex,
  onUnarchive,
  onWorkspaceChange,
  onTrash,
  onDelete,
}: {
  conversations?: Conversation[];
  workspaceIndex?: WorkspaceIndex;
  onWorkspaceChange?: (index: WorkspaceIndex) => void;
  onUnarchive?: (conversationId: string) => Promise<void>;
  onTrash?: (conversationId: string) => Promise<void>;
  onDelete?: (ids: string[]) => void | Promise<void>;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const tasks = workspaceIndex?.tasks ?? {};
  const trashedAt = (thread: Conversation) => tasks[thread.id]?.trashedAt ?? 0;
  const trash = (conversations ?? []).filter(thread => trashedAt(thread)).sort((a, b) => trashedAt(b) - trashedAt(a));
  const archived = (conversations ?? []).filter(thread => tasks[thread.id]?.archived && !trashedAt(thread));

  async function run(id: string, action: () => Promise<unknown> | void) {
    setError('');
    setBusyId(id);
    try { await action(); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusyId(null); }
  }

  const recoverProject = (id: string, forget: boolean) => run(id, async () => {
    if (forget && !await confirm('Forget this project recovery entry? Threads and files will stay intact.', { kind: 'warning' })) return;
    onWorkspaceChange?.(await api.recoverProject(id, forget));
  });

  const erase = (id: string, title: string) => run(id, async () => {
    if (!await confirm(`Permanently delete "${title}"? This cannot be undone.`, { kind: 'warning', okLabel: 'Delete permanently' })) return;
    await onDelete?.([id]);
  });

  const restore = (thread: Conversation, title: string) => onUnarchive && (
    <button type="button" className="secondary" aria-label={`Restore ${title}`} disabled={!!busyId}
      onClick={() => void run(thread.id, () => onUnarchive(thread.id))}>
      <ArchiveRestore size={14} /> Restore
    </button>
  );

  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1>Archive and Trash</h1>
        <p>Archived threads are kept until you move them to Trash. Only threads in Trash can be deleted permanently.</p>
      </div>
      {Boolean(workspaceIndex?.removedProjects?.length) && <section className="preference-section" aria-label="Removed projects">
        <div className="preference-section-heading"><h2>Removed projects</h2>
          <p>Restore a folder and its unfiled threads. The last 20 removed folders are kept here. Deleted history and custom settings are excluded.</p>
        </div>
        <div className="preference-group">{workspaceIndex?.removedProjects?.map(({ project }) =>
          <div className="preference-row" key={project.id}>
            <div className="preference-copy"><span className="preference-title">{project.name}</span><span className="preference-desc">{project.path}</span></div>
            <button className="secondary" disabled={!!busyId} onClick={() => void recoverProject(project.id, false)}>Restore project</button>
            <button className="secondary" disabled={!!busyId} onClick={() => void recoverProject(project.id, true)}>Forget</button>
          </div>)}</div>
      </section>}
      <ThreadList id="archive-list-heading" heading="Archived threads" noun="an archived thread" threads={archived}
        note="Out of the sidebar, still searchable." empty="Threads you archive in the sidebar appear here."
        when={thread => `Updated ${new Date(thread.updatedAt).toLocaleString()}`}
        actions={(thread, title) => <>
          {restore(thread, title)}
          {onTrash && <button type="button" className="secondary" aria-label={`Move ${title} to Trash`} disabled={!!busyId}
            onClick={() => void run(thread.id, () => onTrash(thread.id))}>
            <Trash2 size={14} /> Move to Trash
          </button>}
        </>} />
      <ThreadList id="trash-list-heading" heading="Trash" noun="a thread in Trash" threads={trash}
        note="Stays here until you restore it or delete it permanently." empty="Trash is empty."
        when={thread => `Moved to Trash ${new Date(trashedAt(thread)).toLocaleString()}`}
        actions={(thread, title) => <>
          {restore(thread, title)}
          {onDelete && <button type="button" className="secondary" aria-label={`Delete ${title} permanently`} disabled={!!busyId}
            onClick={() => void erase(thread.id, title)}>
            <Trash2 size={14} /> Delete permanently
          </button>}
        </>} />
      {error && <p className="error-banner" role="alert">{error}</p>}
    </div>
  );
}
