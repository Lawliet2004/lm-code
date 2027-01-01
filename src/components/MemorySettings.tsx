import { useCallback, useEffect, useState } from 'react';
import { Pin, Plus, Trash2 } from 'lucide-react';
import { api, errorMessage, type FactAction, type FactRecord, type MemorySummary, type NoteFolder } from '../lib/api';
import { Switch } from './ui/Fields';
import { Select } from './ui/Select';
import './semantic-search.css';

type Draft = { id: string; action: 'edit' | 'supersede'; text: string };
type Export = { source: string; title: string; folder: string; preview?: { file: string; content: string } };
const PAGE = 20;

export function MemorySettings({ root, disabled, nativeAvailable }: { root?: string; disabled: boolean; nativeAvailable: boolean }) {
  const scope = root || 'global';
  const ready = nativeAvailable && typeof api.memoryFactsPage === 'function';
  const [facts, setFacts] = useState<FactRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const [inactive, setInactive] = useState(false);
  const [summaries, setSummaries] = useState<MemorySummary[]>([]);
  const [folders, setFolders] = useState<NoteFolder[]>([]);
  const [newFact, setNewFact] = useState('');
  const [draft, setDraft] = useState<Draft>();
  const [exporting, setExporting] = useState<Export>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const locked = disabled || busy;

  const load = useCallback(async () => {
    if (!ready) return;
    const [page, saved, connected] = await Promise.all([
      api.memoryFactsPage(scope, query, inactive, offset),
      root ? api.memorySummaries(root, query) : [],
      // Exports are extra. A missing notes folder must not hide the facts.
      root ? api.retrievalFolders(root).catch(() => []) : [],
    ]);
    return { page, saved, connected };
  }, [ready, scope, root, query, inactive, offset]);
  const show = useCallback((next: Awaited<ReturnType<typeof load>>) => {
    if (!next) return;
    setFacts(next.page.facts);
    setTotal(next.page.total);
    setSummaries(next.saved);
    setFolders(next.connected.filter(folder => folder.exports));
  }, []);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      load().then(next => { if (active) show(next); }).catch(e => { if (active) setError(errorMessage(e)); });
    }, query ? 200 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [load, show, query]);

  async function run(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
      show(await load());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const update = (id: string, action: FactAction, text?: string) => run(() => api.memoryUpdateFact(id, action, text));
  const preview = (next: Export) => run(async () => {
    if (!root) return;
    setExporting({ ...next, preview: await api.retrievalExportNote(root, next.folder, next.source, next.title) });
  });
  const exportButton = (source: string, title: string) => folders.length > 0 &&
    <button type="button" disabled={locked} onClick={() => setExporting({ source, title, folder: folders[0].id })}>Export</button>;
  const exportForm = (source: string) => exporting?.source === source && root && <form className="semantic-options" aria-label="Export note" onSubmit={event => {
    event.preventDefault();
    void preview(exporting);
  }}>
    <label>Note title<input value={exporting.title} maxLength={80} onChange={e => setExporting({ ...exporting, title: e.target.value, preview: undefined })} /></label>
    <span className="memory-folder">Folder <Select label="Folder" value={exporting.folder} align="start" options={folders.map(folder => ({ value: folder.id, label: folder.label }))} onChange={folder => setExporting({ ...exporting, folder, preview: undefined })} /></span>
    {exporting.preview && <><p>{exporting.preview.file}</p><pre className="note-text">{exporting.preview.content}</pre></>}
    <div className="semantic-actions">
      {exporting.preview
        ? <button type="button" disabled={locked} onClick={() => void run(async () => {
          await api.retrievalExportNote(root, exporting.folder, exporting.source, exporting.title, exporting.preview?.file);
          setExporting(undefined);
        })}>Create note</button>
        : <button disabled={locked || !exporting.title.trim()}>Preview note</button>}
      <button type="button" onClick={() => setExporting(undefined)}>Cancel</button>
    </div>
  </form>;

  return <section className="preference-section" aria-labelledby="memory-heading">
    <div className="preference-section-heading">
      <h2 id="memory-heading">Memory</h2>
      <p>Facts the assistant should always know{root ? ' in this workspace' : ''}.</p>
    </div>
    <div className="preference-group">
      <form className="preference-row memory-add-row" onSubmit={event => {
        event.preventDefault();
        const text = newFact.trim();
        if (text) void run(async () => { await api.teachFact(scope, text); setNewFact(''); });
      }}>
        <input type="text" aria-label="Remember a fact" placeholder={root ? 'Add a fact for this workspace…' : 'Add a global fact…'}
          value={newFact} disabled={locked} maxLength={500} onChange={e => setNewFact(e.target.value)} />
        <button type="submit" className="secondary" disabled={locked || !newFact.trim()}><Plus size={14} aria-hidden="true" /><span>Save</span></button>
      </form>
      <div className="preference-row memory-add-row">
        <input type="search" aria-label="Search memory" placeholder="Search memory…" value={query} disabled={!ready}
          onChange={e => { setQuery(e.target.value); setOffset(0); }} />
        <label className="memory-retired">Show retired <Switch label="Show retired" checked={inactive} disabled={!ready} onChange={on => { setInactive(on); setOffset(0); }} /></label>
      </div>
      {facts.length === 0 && <div className="preference-row"><span className="preference-desc">
        {query ? 'No matching facts.' : `No saved facts for ${root ? 'this workspace' : 'global scope'} yet.`}
      </span></div>}
      {facts.map(item => <div key={item.id}>
        <div className="preference-row memory-fact-row">
          <span className="preference-copy">
            <span className="preference-title">{item.fact}</span>
            <span className="preference-desc">
              {[item.scope === 'global' && root ? 'All projects' : '', item.source ?? item.origin,
                item.version > 1 ? `Version ${item.version}` : '',
                item.state === 'active' ? '' : item.state === 'retired' ? 'Retired' : 'Replaced'].filter(Boolean).join(' · ')}
            </span>
          </span>
          <span className="semantic-actions">
            {item.state === 'active' && <>
              <button type="button" aria-pressed={item.pinned} aria-label={`${item.pinned ? 'Unpin' : 'Pin'} fact: ${item.fact}`} title={item.pinned ? 'Unpin' : 'Pin'}
                disabled={locked} onClick={() => void update(item.id, item.pinned ? 'unpin' : 'pin')}><Pin size={13} fill={item.pinned ? 'currentColor' : 'none'} /></button>
              <button type="button" disabled={locked} onClick={() => setDraft({ id: item.id, action: 'edit', text: item.fact })}>Edit</button>
              <button type="button" disabled={locked} onClick={() => setDraft({ id: item.id, action: 'supersede', text: item.fact })}>Replace</button>
              {exportButton(item.id, item.fact.slice(0, 60))}
            </>}
            {item.state !== 'superseded' && <button type="button" disabled={locked}
              onClick={() => void update(item.id, item.state === 'retired' ? 'restore' : 'retire')}>{item.state === 'retired' ? 'Restore' : 'Retire'}</button>}
            <button type="button" aria-label={`Forget fact: ${item.fact}`} title="Forget fact" disabled={locked}
              onClick={() => void run(() => api.forgetFact(item.id))}><Trash2 size={13} /></button>
          </span>
        </div>
        {draft?.id === item.id && <form className="semantic-options" onSubmit={event => {
          event.preventDefault();
          void run(async () => { await api.memoryUpdateFact(draft.id, draft.action, draft.text.trim()); setDraft(undefined); });
        }}>
          <label>{draft.action === 'edit' ? 'Correct this fact' : 'New decision. The old one stays under retired facts and is no longer used.'}
            <textarea rows={2} maxLength={2000} value={draft.text} onChange={e => setDraft({ ...draft, text: e.target.value })} /></label>
          <div className="semantic-actions">
            <button disabled={locked || !draft.text.trim()}>{draft.action === 'edit' ? 'Save changes' : 'Replace fact'}</button>
            <button type="button" onClick={() => setDraft(undefined)}>Cancel</button>
          </div>
        </form>}
        {exportForm(item.id)}
      </div>)}
      {total > PAGE && <div className="preference-row">
        <span className="preference-desc">{offset + 1}–{offset + facts.length} of {total}</span>
        <span className="semantic-actions">
          <button type="button" disabled={locked || !offset} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Newer</button>
          <button type="button" disabled={locked || offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Older</button>
        </span>
      </div>}
      {summaries.map(item => <div key={item.id}>
        <div className="preference-row memory-fact-row">
          <span className="preference-copy">
            <span className="preference-title">{item.title}</span>
            <span className="preference-desc">Summary of “{item.conversationTitle}”{item.stale ? ' · Its source message was removed' : ''}</span>
            <span className="preference-desc memory-summary">{item.body}</span>
          </span>
          <span className="semantic-actions">
            {exportButton(item.id, item.title)}
            <button type="button" disabled={locked} title="Keep a copy that outlives the thread"
              onClick={() => void run(() => api.memoryUpdateSummary(root!, item.id, 'detach'))}>Keep as fact</button>
            <button type="button" aria-label={`Forget summary: ${item.title}`} title="Forget summary" disabled={locked}
              onClick={() => void run(() => api.memoryUpdateSummary(root!, item.id, 'forget'))}><Trash2 size={13} /></button>
          </span>
        </div>
        {exportForm(item.id)}
      </div>)}
    </div>
    {error && <p className="settings-error" role="alert">{error}</p>}
  </section>;
}
