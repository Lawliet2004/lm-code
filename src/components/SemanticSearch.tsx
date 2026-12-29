import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronDown, Search } from 'lucide-react';
import { api, errorMessage, type RetrievalResults, type RetrievalStatus } from '../lib/api';
import './semantic-search.css';

function useStatus(root: string) {
  const [status, setStatus] = useState<RetrievalStatus>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      try {
        const response = await api.retrievalStatus(root);
        if (!active) return;
        setStatus(response);
        setError('');
        if (response.installing || ['indexing', 'waiting'].includes(response.progress.stage)) {
          timer = setTimeout(update, 1000);
        }
      } catch (e) {
        if (active) setError(errorMessage(e));
      }
    };
    void update();
    window.addEventListener('lmcode-retrieval-change', refresh);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('lmcode-retrieval-change', refresh);
    };
  }, [root, revision, refresh]);
  return { status, error, refresh };
}

function summary(status: RetrievalStatus) {
  const { progress: { stage, stats, notice }, options, installed } = status;
  if (!status.supported) return 'CPU runtime unavailable in this build';
  if (!installed) return 'Model required';
  if (!options) return 'Indexing off';
  if (notice) return notice;
  if (stage === 'waiting') return 'Waiting for the active task';
  if (stage === 'indexing') return `Indexing · ${stats.files + stats.skipped} of ${stats.total} files`;
  if (stage === 'paused') return 'Updates paused';
  return `${stage === 'partial' ? 'Partial' : 'Ready'} · ${stats.files} files · ${stats.chunks} sections`;
}

export function SearchSettings({ root }: { root: string }) {
  const { status, error } = useStatus(root);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<'clear' | 'remove'>();
  const run = async (action: string, operation: () => Promise<void>) => {
    setBusy(action);
    setNotice('');
    setConfirm(undefined);
    const change = () => window.dispatchEvent(new Event('lmcode-retrieval-change'));
    const timer = setTimeout(change, 300);
    try {
      await operation();
      if (action === 'verify') setNotice('Checksums and CPU inference verified.');
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      clearTimeout(timer);
      setBusy('');
      change();
    }
  };
  const locked = !!busy || status?.installing;
  const enabled = !!status?.options;
  const paused = status?.progress.stage === 'paused';
  return <section className="preference-section semantic-settings" aria-label="Local code search">
    <div className="preference-group">
      <button className="preference-row preference-nav" aria-expanded={expanded}
        onClick={() => setExpanded(v => !v)}>
        <span className="preference-copy">
          <span className="preference-title">Search code by meaning</span>
          <span className="preference-desc">{status ? summary(status) : error || 'Checking local index…'}</span>
        </span>
        <ChevronDown size={16} />
      </button>
      {expanded && status && <div className="semantic-options">
        <p>Jina v2 Base Code · CPU only · 2 threads. Files and search results stay on this device. Installing the model does not start indexing.</p>
        {!status.supported ? <p>This build has no CPU embedding runtime.</p> : <>
          <div className="semantic-actions">
            <button disabled={locked || status.offline} onClick={() => void run('download', () => api.retrievalModel('download'))}>
              {status.installed ? 'Reinstall' : 'Download'} · 165 MB
            </button>
            <button disabled={locked} onClick={() => void run('import', () => api.retrievalModel('import'))}>Import folder</button>
            {status.installed && <>
              <button disabled={locked} onClick={() => void run('verify', () => api.retrievalModel('verify'))}>Verify</button>
              <button disabled={locked} onClick={() => setConfirm('remove')}>Remove model</button>
            </>}
          </div>
          {status.offline && <p>Offline mode is on. Import the pinned Jina model and tokenizer folder.</p>}
          {(busy === 'download' || status.installing) && <div className="semantic-actions" role="status">
            {status.downloaded ? `${(status.downloaded / 1e6).toFixed(1)} MB received` : 'Preparing model…'}
            <button onClick={() => void api.retrievalModel('cancel').catch(e => setNotice(errorMessage(e)))}>Cancel</button>
          </div>}
          {(status.installed || enabled) && <form key={JSON.stringify(status.options)} onSubmit={event => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            const action = enabled ? 'rebuild' : 'enable';
            void run(action, () => api.retrievalIndexAction(root, action, {
              folder: String(fields.get('folder')).trim(),
              exclude: String(fields.get('exclude')).split('\n').map(p => p.trim()).filter(Boolean),
              markdown: fields.has('markdown'),
            }));
          }}>
            <p>Index source files in {root}. Hidden, ignored and generated files are skipped. The index stores paths, terms and vectors locally.</p>
            <label>Folder relative to this project
              <input name="folder" placeholder="Entire project" defaultValue={status.options?.folder} />
            </label>
            <label>Exclude files or folders, one relative path per line
              <textarea rows={2} name="exclude" placeholder="src/generated" defaultValue={status.options?.exclude.join('\n')} />
            </label>
            <label><input type="checkbox" name="markdown" defaultChecked={status.options?.markdown} /> Include Markdown files</label>
            <div className="semantic-actions">
              <button type="submit" disabled={locked || !status.installed}>{enabled ? 'Rebuild index' : 'Enable local index'}</button>
              {enabled && <>
                <button type="button" disabled={locked} onClick={() => void run('pause', () => api.retrievalIndexAction(root, paused ? 'resume' : 'pause'))}>{paused ? 'Resume' : 'Pause'}</button>
                <button type="button" disabled={locked || paused || !status.installed} onClick={() => void run('refresh', () => api.retrievalIndexAction(root, 'refresh'))}>Refresh</button>
                <button type="button" disabled={locked} onClick={() => setConfirm('clear')}>Disable and clear</button>
              </>}
            </div>
            {enabled && <p>{(status.bytes / 1048576).toFixed(1)} MiB · {status.progress.stats.skipped} skipped. {status.progress.watching || paused ? '' : 'Automatic updates unavailable. Refresh manually.'}</p>}
          </form>}
          {confirm && <div className="semantic-actions" role="group" aria-label="Confirm removal">
            <p>{confirm === 'remove' ? 'Remove Jina and all local search indexes?' : 'Delete this project’s search index?'} Your files will stay intact.</p>
            <button disabled={locked} onClick={() => void run(confirm, () => confirm === 'remove' ? api.retrievalModel('remove') : api.retrievalIndexAction(root, 'clear'))}>Confirm removal</button>
            <button onClick={() => setConfirm(undefined)}>Cancel</button>
          </div>}
          {(notice || error) && <p role="status">{notice || error}</p>}
        </>}
      </div>}
    </div>
  </section>;
}

export function SemanticSearch({ root, onOpen }: { root: string; onOpen: (path: string, line: number) => void }) {
  const { status, refresh, error } = useStatus(root);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [results, setResults] = useState<RetrievalResults>();
  const request = useRef(0);
  useEffect(() => {
    const clear = () => {
      ++request.current;
      setPending(false);
      setResults(undefined);
      setNotice('');
    };
    window.addEventListener('lmcode-retrieval-change', clear);
    return () => window.removeEventListener('lmcode-retrieval-change', clear);
  }, []);
  const search = async () => {
    const id = ++request.current;
    setPending(true);
    setResults(undefined);
    setNotice('');
    try {
      const next = await api.retrievalSearch(root, query.trim());
      if (id === request.current) setResults(next);
    } catch (e) {
      if (id === request.current) setNotice(errorMessage(e));
    } finally {
      if (id === request.current) setPending(false);
    }
  };
  if (status && !status.supported) return null;
  return <div className="semantic-explorer">
    <button className="semantic-toggle" aria-expanded={expanded} onClick={() => { setExpanded(!expanded); setResults(undefined); ++request.current; setPending(false); refresh(); }}>
      <Search size={13} /> Search by meaning <ChevronDown size={13} />
    </button>
    {expanded && <>
      <p role="status">{error || (status?.options ? summary(status) : 'Enable local code search in General settings.')}</p>
      {status?.options && !error && <>
        <form onSubmit={e => { e.preventDefault(); void search(); }}>
          <input autoFocus aria-label="Describe code to find" placeholder="Describe the code…" value={query}
            onChange={e => { ++request.current; setPending(false); setResults(undefined); setNotice(''); setQuery(e.target.value); }} />
          <button aria-label="Find code" disabled={!query.trim() || pending || status.progress.stage === 'error' && !status.bytes}><ArrowRight size={14} /></button>
        </form>
        {pending && <p role="status">Searching…</p>}
        {notice && <p role="alert">{notice}</p>}
        {results?.lexical && <p>Keyword results only. Check the model or shorten your query.</p>}
        {results?.partial && <p>Partial results. Some sources may have changed.</p>}
        {results && !results.hits.length && <p>No matches found.</p>}
        {results?.hits.map((hit,i) => <button className="semantic-hit" key={i} onClick={() => onOpen(hit.path, hit.line)}>
          <strong>{hit.path} · {hit.line}–{hit.last}</strong>
          {hit.symbol && <code>{hit.symbol}</code>}
          <span>{hit.excerpt}</span>
          <small>{hit.source === 'both' ? 'Text and meaning' : hit.source === 'text' ? 'Text' : 'Meaning'}</small>
        </button>)}
      </>}
    </>}
  </div>;
}
