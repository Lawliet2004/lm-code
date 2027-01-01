import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Check, FileImage, Film, FolderOpen, Images, MessageSquarePlus, RotateCw, Search } from 'lucide-react';
import { api, errorMessage, nativeAvailable, type MediaItem, type MediaKind } from '../../lib/api';
import type { AttachContext } from '../../lib/quotes';
import { formatBytes } from '../../lib/formatBytes';
import { useGitSync } from '../../lib/gitSync';
import { mediaChanged } from '../../lib/media';
import { formatTurnTimestamp } from '../../lib/messageTime';
import { MediaCompare } from './MediaCompare';
import { MediaThumb } from './MediaThumb';
import './media.css';

const KINDS: [MediaKind, string, typeof Film][] = [['image', 'Pictures', FileImage], ['video', 'Videos', Film], ['audio', 'Sound', AudioLines]];
const PAGE = 120;

/** Every picture, video and sound in the project, newest first. */
export function MediaLibrary({ root, revision, onOpen, onAttachImage, onAttachContext, onChooseWorkspace }: {
  root: string; revision: string; onOpen: (path: string) => void;
  onAttachImage?: (attachment: { name: string; dataUrl: string }) => void; onAttachContext?: AttachContext; onChooseWorkspace: () => void;
}) {
  const [items, setItems] = useState<MediaItem[]>();
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [kind, setKind] = useState<MediaKind | ''>('');
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [picked, setPicked] = useState<string[]>([]);
  const [comparing, setComparing] = useState<[string, string]>();
  const running = useRef(false);

  const load = useCallback(async () => {
    if (!nativeAvailable || !root || running.current) return;
    running.current = true;
    try {
      const found = await api.mediaLibrary(root);
      setItems(found.items); setTruncated(found.truncated); setError('');
    } catch (cause) { setError(errorMessage(cause)); } finally { running.current = false; }
  }, [root]);
  // An agent or another program may add files at any time. Reloading is silent.
  useEffect(() => { void load(); }, [load, revision]);
  useGitSync(root || undefined, () => void load());
  useEffect(() => {
    const returned = () => { if (!document.hidden) void load(); };
    window.addEventListener('focus', returned);
    mediaChanged.addEventListener('change', returned);
    return () => { window.removeEventListener('focus', returned); mediaChanged.removeEventListener('change', returned); };
  }, [load]);
  useEffect(() => { setShown(PAGE); }, [kind, query]);

  const words = query.trim().toLowerCase();
  const counts = useMemo(() => Object.fromEntries(KINDS.map(([id]) => [id, items?.filter(item => item.kind === id).length ?? 0])), [items]);
  const visible = useMemo(() => (items ?? []).filter(item => (!kind || item.kind === kind) && item.path.toLowerCase().includes(words)), [items, kind, words]);

  async function add(item: MediaItem) {
    setNotice('');
    const problem = onAttachContext?.(item.sequence ? `${item.path} and the other ${item.sequence - 1} numbered frames beside it` : item.path);
    try {
      // A model reads the picture; the path tells an agent where the file is.
      if (item.kind === 'image' && onAttachImage) {
        const dataUrl = await api.mediaThumbnail(root, item.path, 1920);
        if (/^data:image\/(png|jpeg|webp);/.test(dataUrl)) onAttachImage({ name: item.path.split('/').pop()!, dataUrl });
      }
      setNotice(problem ?? 'Added to your draft.');
    } catch (cause) { setError(errorMessage(cause)); }
  }
  const pick = (path: string) => setPicked(current => current.includes(path) ? current.filter(item => item !== path) : [...current, path].slice(-2));

  if (!root) return <div className="file-open-empty"><Images size={32} /><h2>Media</h2><p>Choose a project folder to see its pictures, videos and sound.</p>
    <button type="button" className="file-open" disabled={!nativeAvailable} onClick={onChooseWorkspace}>Choose workspace</button></div>;
  if (comparing) return <MediaCompare root={root} paths={comparing} onBack={() => setComparing(undefined)} />;
  return <div className="media-library">
    <div className="media-library-bar">
      <div className="media-kinds" role="group" aria-label="Kind of media">
        <button type="button" aria-pressed={!kind} onClick={() => setKind('')}>All</button>
        {KINDS.filter(([id]) => counts[id]).map(([id, label]) => <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}>{label} <small>{counts[id]}</small></button>)}
      </div>
      <label className="media-search"><Search size={13} aria-hidden="true" /><input type="search" aria-label="Search media" placeholder="Search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <button type="button" className="icon-button" aria-label="Reload media" title="Reload" onClick={() => void load()}><RotateCw size={14} /></button>
    </div>
    {picked.length > 0 && <div className="media-picked" role="status">
      <span>{picked.length === 1 ? 'Pick one more picture to compare.' : 'Two pictures picked.'}</span>
      <button type="button" className="secondary" disabled={picked.length < 2} onClick={() => setComparing(picked as [string, string])}>Compare</button>
      <button type="button" className="secondary" onClick={() => setPicked([])}>Clear</button>
    </div>}
    {error && <p className="editor-error" role="alert"><span>{error}</span></p>}
    {notice && <p className="sidebar-doc-notice" role="status">{notice}</p>}
    {!nativeAvailable ? <p className="media-none">Open the desktop application to see the media in this project.</p>
      : !items && !error ? <p className="media-none" role="status">Looking for media…</p>
      : visible.length ? <ul className="media-grid">{visible.slice(0, shown).map(item => {
        const name = item.path.split('/').pop()!;
        return <li key={item.path} data-picked={picked.includes(item.path)}>
          <button type="button" className="media-card" title={item.path} onClick={() => onOpen(item.path)}>
            <MediaThumb root={root} item={item} />
            <span className="media-card-name">{name}</span>
            <small>{formatTurnTimestamp(item.modified)} · {formatBytes(item.size)}</small>
          </button>
          <span className="media-card-actions">
            {(onAttachContext || onAttachImage) && <button type="button" aria-label={`Add ${name} to chat`} title="Add to chat" onClick={() => void add(item)}><MessageSquarePlus size={14} /></button>}
            {item.kind === 'image' && <button type="button" aria-label={`Pick ${name} to compare`} title="Pick to compare" aria-pressed={picked.includes(item.path)} onClick={() => pick(item.path)}><Check size={14} /></button>}
          </span>
        </li>;
      })}</ul>
      : items && <div className="media-none"><FolderOpen size={26} strokeWidth={1.5} /><p>{words || kind ? 'Nothing here matches.' : 'No pictures, videos or sound yet. Files your agent makes show up here.'}</p></div>}
    {visible.length > shown && <button type="button" className="secondary media-more" onClick={() => setShown(value => value + PAGE)}>Show {Math.min(PAGE, visible.length - shown)} more</button>}
    {truncated && <p className="media-none">This is a large folder, so only the newest files are listed.</p>}
  </div>;
}
