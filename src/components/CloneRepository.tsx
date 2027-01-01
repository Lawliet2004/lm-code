import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FolderOpen } from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import { api, errorMessage } from '../lib/api';
import { loadThreadSettings, updateGlobalThreadSettings } from '../lib/threadSettings';
import './GitHub.css';

/** Copy a repository to this computer and open it as a project. */
export function CloneRepository({ url: initial = '', onClose, onCloned }: {
  url?: string; onClose: () => void; onCloned: (path: string) => Promise<void> | void;
}) {
  const [url, setUrl] = useState(initial);
  const [parent, setParent] = useState(() => loadThreadSettings().addProjectStartsIn);
  const [name, setName] = useState('');
  const [sorted, setSorted] = useState(() => loadThreadSettings().defaults.cloneIntoHostFolders);
  const [running, setRunning] = useState<string>();
  const [progress, setProgress] = useState<{ phase: string; percent?: number | null }>();
  const [error, setError] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector('input')?.focus();
    return () => previous?.focus();
  }, []);
  useEffect(() => {
    if (!running) return;
    const stop = api.onCloneProgress(event => { if (event.id === running) setProgress(event); });
    return () => { void stop.then(off => off()).catch(() => {}); };
  }, [running]);

  async function start() {
    const id = crypto.randomUUID();
    setRunning(id);
    setProgress(undefined);
    setError('');
    try {
      const { path } = await api.repositoryClone(id, url.trim(), parent.trim(), name.trim() || undefined, sorted);
      // The next clone most likely goes to the same place.
      if (parent.trim()) updateGlobalThreadSettings({ addProjectStartsIn: parent.trim() });
      await onCloned(path);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setRunning(undefined);
    }
  }
  const leave = () => { if (running) void api.repositoryCloneCancel(running); else onClose(); };
  return createPortal(<div className="workspace-dialog-backdrop" onKeyDown={event => {
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); leave(); }
    if (event.key === 'Tab') {
      const items = [...(ref.current?.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)') ?? [])];
      const edge = event.shiftKey ? items[0] : items[items.length - 1];
      if (document.activeElement === edge) { event.preventDefault(); (event.shiftKey ? items[items.length - 1] : items[0])?.focus(); }
    }
  }}>
    <div ref={ref} className="workspace-dialog clone-dialog" role="dialog" aria-modal="true" aria-labelledby="clone-title">
      <form onSubmit={event => { event.preventDefault(); void start(); }}>
        <h2 id="clone-title">Clone a repository</h2>
        <p>From GitHub, GitLab, Bitbucket, Azure DevOps or any other Git server. Private repositories use your Git sign-in.</p>
        <label>Repository address
          <input value={url} disabled={!!running} placeholder="https://github.com/owner/name or owner/name" autoComplete="off" spellCheck={false} maxLength={2048}
            onChange={event => setUrl(event.target.value)} /></label>
        <label>Clone into
          <span className="clone-folder">
            <input value={parent} disabled={!!running} placeholder="~/" autoComplete="off" spellCheck={false} maxLength={2048} onChange={event => setParent(event.target.value)} />
            <button type="button" className="secondary" disabled={!!running} onClick={() => {
              void open({ directory: true, multiple: false, title: 'Clone into' }).then(folder => { if (typeof folder === 'string') setParent(folder); }).catch(e => setError(errorMessage(e)));
            }}><FolderOpen size={14} aria-hidden="true" /> Browse</button>
          </span></label>
        <label>Folder name
          <input value={name} disabled={!!running} placeholder="Same as the repository" autoComplete="off" spellCheck={false} maxLength={200} onChange={event => setName(event.target.value)} /></label>
        <label className="clone-check"><input type="checkbox" checked={sorted} disabled={!!running} onChange={event => setSorted(event.target.checked)} /> Sort into server and owner folders, such as github.com/owner</label>
        {running && <div role="status" className="clone-progress"><span>{progress?.phase ?? 'Connecting'}{progress?.percent != null && ` · ${progress.percent}%`}</span>
          <progress max={100} value={progress?.percent ?? undefined} aria-label="Clone progress" /></div>}
        {error && <p role="alert" className="error-banner">{error}</p>}
        <div className="workspace-dialog-actions">
          <button type="button" onClick={leave}>{running ? 'Stop' : 'Cancel'}</button>
          <button className="primary" disabled={!!running || !url.trim()}>{running ? 'Cloning…' : 'Clone and open'}</button>
        </div>
      </form>
    </div>
  </div>, document.body);
}
