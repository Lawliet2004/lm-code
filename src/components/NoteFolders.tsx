import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage, type NoteFolder, type NoteHit, type NoteLink } from '../lib/api';
import { Switch } from './ui/Fields';
import './semantic-search.css';

function state({ progress: { stage, notice, stats } }: NoteFolder) {
  if (notice) return notice;
  if (stage === 'paused') return 'Updates paused';
  if (stage === 'indexing') return `Indexing · ${stats.files + stats.skipped} of ${stats.total} notes`;
  if (stage === 'waiting') return 'Waiting for the active task';
  if (stage === 'ready' || stage === 'partial') return `${stage === 'ready' ? 'Ready' : 'Partial'} · ${stats.files} notes`;
  return 'Install the local model to index this folder';
}

export function NoteFolders({ root }: { root: string }) {
  const [folders, setFolders] = useState<NoteFolder[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<NoteHit[]>();
  const [note, setNote] = useState<{ folder: string; path: string; label: string; text: string; links: NoteLink[] }>();
  const [removing, setRemoving] = useState('');
  const load = useCallback(async () => {
    const list = await api.retrievalFolders(root);
    setFolders(list);
    return list;
  }, [root]);
  const working = folders.some(f => ['indexing', 'waiting'].includes(f.progress.stage));
  useEffect(() => {
    let active = true;
    const update = () => void load().catch(e => { if (active) setError(errorMessage(e)); });
    update();
    const timer = working ? setInterval(update, 1500) : undefined;
    window.addEventListener('lmcode-retrieval-change', update);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('lmcode-retrieval-change', update);
    };
  }, [load, working]);
  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await work();
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const act = (folder: NoteFolder, action: Parameters<typeof api.retrievalFolderAction>[2], exclude?: string[]) =>
    run(() => api.retrievalFolderAction(root, folder.id, action, exclude));
  const read = (folder: string, path: string) =>
    run(async () => setNote({ folder, ...await api.retrievalReadNote(root, folder, path) }));
  const links = (folder: string, list: NoteLink[]) => list.length > 0 && <div className="semantic-actions">
    {list.map(link => <button key={link.path} onClick={() => void read(folder, link.path)}>{link.label || link.path}</button>)}
  </div>;
  return <section className="preference-section" aria-labelledby="notes-heading">
    <div className="preference-section-heading">
      <h2 id="notes-heading">Markdown notes</h2>
      <p>Search folders of Markdown files, including Obsidian vaults. LM Code only reads them unless you allow exports.</p>
    </div>
    <div className="preference-group">
      <div className="preference-row">
        <span className="preference-desc">{folders.length ? 'Connected folders belong to this project only.' : 'No folders connected.'}</span>
        <button className="secondary" disabled={busy || folders.length >= 8} onClick={() => void run(() => api.retrievalPickFolder(root))}>Connect folder</button>
      </div>
      {folders.map(folder => <div className="semantic-options note-folder" key={folder.id}>
        <div className="preference-copy">
          <span className="preference-title">{folder.label}</span>
          <span className="preference-desc settings-path">{folder.path}</span>
          <span className="preference-desc" role="status">{state(folder)}</span>
        </div>
        <div className="semantic-actions">
          <button disabled={busy} onClick={() => void act(folder, 'refresh')}>Refresh</button>
          <button disabled={busy} onClick={() => void act(folder, folder.paused ? 'resume' : 'pause')}>{folder.paused ? 'Resume' : 'Pause'}</button>
          <button disabled={busy} onClick={() => setRemoving(folder.id)}>Disconnect</button>
          <label className="memory-retired"><Switch label={`Allow exports to ${folder.label}`} checked={folder.exports} disabled={busy} onChange={on => void act(folder, on ? 'allowExports' : 'blockExports')} /> Allow exports from memory</label>
        </div>
        <form className="semantic-actions" onSubmit={event => {
          event.preventDefault();
          const value = String(new FormData(event.currentTarget).get('exclude'));
          void act(folder, 'exclude', value.split(',').map(p => p.trim()).filter(Boolean));
        }}>
          <input name="exclude" aria-label={`Exclude from ${folder.label}`} placeholder="Exclude, for example Private, Journal/2024" defaultValue={folder.exclude.join(', ')} />
          <button disabled={busy}>Save exclusions</button>
        </form>
        {removing === folder.id && <div className="semantic-actions" role="group" aria-label="Confirm disconnect">
          <p>Disconnect {folder.label} and delete its index? Your notes stay where they are.</p>
          <button disabled={busy} onClick={() => { setRemoving(''); setHits(undefined); setNote(undefined); void run(() => api.retrievalDisconnectFolder(root, folder.id)); }}>Confirm</button>
          <button onClick={() => setRemoving('')}>Cancel</button>
        </div>}
      </div>)}
      {folders.length > 0 && <form className="preference-row memory-add-row" onSubmit={event => {
        event.preventDefault();
        setNote(undefined);
        if (query.trim()) void run(async () => setHits(await api.retrievalSearchNotes(root, query.trim())));
      }}>
        <input aria-label="Search notes" placeholder="Search your notes…" value={query} onChange={e => { setQuery(e.target.value); setHits(undefined); }} />
        <button className="secondary" disabled={busy || !query.trim()}>Search</button>
      </form>}
      {note ? <div className="semantic-options">
        <strong>{note.label}/{note.path}</strong>
        <pre className="note-text">{note.text}</pre>
        {links(note.folder, note.links)}
        <div className="semantic-actions">
          <button onClick={() => setNote(undefined)}>Back to results</button>
          <button onClick={() => void run(() => api.retrievalOpenNote(root, note.folder, note.path, false))}>Open file</button>
          <button onClick={() => void run(() => api.retrievalOpenNote(root, note.folder, note.path, true))}>Open in Obsidian</button>
        </div>
      </div> : hits && <div className="semantic-options">
        {!hits.length && <p>No matching notes.</p>}
        {hits.some(hit => hit.partial) && <p>Partial results. Some notes changed or are still being indexed.</p>}
        {hits.map(hit => <div key={`${hit.folder}:${hit.path}:${hit.line}`}>
          <button className="semantic-hit" onClick={() => void read(hit.folder, hit.path)}>
            <strong>{hit.label}/{hit.path} · {hit.line}–{hit.last}</strong>
            {hit.heading && <code>{hit.heading}</code>}
            <span>{hit.excerpt}</span>
          </button>
          {links(hit.folder, hit.links)}
        </div>)}
      </div>}
    </div>
    {error && <p className="settings-error" role="alert">{error}</p>}
  </section>;
}
