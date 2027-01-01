import { useEffect, useState } from 'react';
import { api, type MediaItem } from '../../lib/api';
import { MediaThumb } from './MediaThumb';
import './media.css';

/** A project file an answer shows with Markdown picture syntax. */
export function WorkspaceMedia({ root, path, alt, onOpenFile }: { root: string; path: string; alt?: string; onOpenFile?: (path: string) => void }) {
  const [item, setItem] = useState<MediaItem | null>();
  useEffect(() => {
    let live = true;
    api.mediaLookup(root, [path], 0).then(found => { if (live) setItem(found[0] ?? null); }).catch(() => { if (live) setItem(null); });
    return () => { live = false; };
  }, [root, path]);
  const name = alt || path.split('/').pop() || path;
  if (!item) return <span className="muted">{item === null ? `${name} (not found in this project)` : name}</span>;
  return <button type="button" className="media-card workspace-media" title={`Open ${item.path}`} aria-label={`Open ${name}`} onClick={() => onOpenFile?.(item.path)}>
    <MediaThumb root={root} item={item} size={840} />
    <span className="media-card-name">{name}</span>
  </button>;
}
