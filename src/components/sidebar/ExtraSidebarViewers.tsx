import { useMemo, useState } from 'react';
import { Archive, Binary, ExternalLink, File, Folder, Search } from 'lucide-react';
import type { PreviewArchiveEntry, PreviewHexRow } from '../../lib/api';
import { formatBytes, useBase64BlobUrl } from './SidebarChrome';

export function MediaSidebarViewer({
  title,
  mediaKind,
  mimeType,
  base64,
  sizeBytes,
  onOpenExternal,
}: {
  title: string;
  mediaKind: 'audio' | 'video';
  mimeType: string;
  base64: string;
  sizeBytes: number;
  onOpenExternal?: () => void;
}) {
  const { url, error } = useBase64BlobUrl(base64, mimeType);
  const src = url ?? `data:${mimeType};base64,${base64}`;

  if (error) {
    return (
      <div className="sidebar-doc-empty">
        <p>{error}</p>
        {onOpenExternal && (
          <button type="button" className="secondary" onClick={onOpenExternal}>
            <ExternalLink size={14} /> Open externally
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="sidebar-media-stage" aria-label={`${mediaKind === 'audio' ? 'Audio' : 'Video'} ${title}`}>
      {mediaKind === 'video' ? (
        <video className="sidebar-video-el" src={src} controls preload="metadata" />
      ) : (
        <div className="sidebar-audio-card">
          <strong>{title}</strong>
          <small>{mimeType} · {formatBytes(sizeBytes)}</small>
          <audio className="sidebar-audio-el" src={src} controls preload="metadata" />
        </div>
      )}
    </div>
  );
}

export function ArchiveSidebarViewer({
  title,
  entries,
  entryCount,
  truncated,
}: {
  title: string;
  entries: PreviewArchiveEntry[];
  entryCount: number;
  truncated: boolean;
}) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return entries;
    return entries.filter(e => e.name.toLowerCase().includes(needle));
  }, [entries, query]);

  return (
    <div className="sidebar-spreadsheet" aria-label={`Archive ${title}`}>
      <div className="sidebar-sheet-controls">
        <span className="sidebar-archive-summary">
          <Archive size={13} aria-hidden="true" />
          <span>{entryCount.toLocaleString()} {entryCount === 1 ? 'entry' : 'entries'}</span>
        </span>
        <label className="sidebar-sheet-search">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder="Filter archive entries…"
            aria-label={`Filter ${title} entries`}
            onChange={e => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className="artifact-table sidebar-doc-table" tabIndex={0} role="region" aria-label={`${title} contents`}>
        <table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Size</th>
              <th scope="col">Compressed</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((entry, idx) => (
              <tr key={`${entry.name}-${idx}`}>
                <td className="sidebar-archive-name">
                  {entry.isDir ? <Folder size={13} aria-hidden="true" /> : <File size={13} aria-hidden="true" />}
                  <span>{entry.name}</span>
                </td>
                <td>{entry.isDir ? '—' : formatBytes(entry.size)}</td>
                <td>{entry.isDir ? '—' : formatBytes(entry.compressedSize)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {truncated && (
        <p className="sidebar-doc-meta sidebar-sheet-note">Showing the first {entries.length.toLocaleString()} of {entryCount.toLocaleString()} entries.</p>
      )}
    </div>
  );
}

export function BinaryInfoViewer({
  title,
  detectedFormat,
  mimeType,
  sizeBytes,
  sha256,
  hexPreview,
  previewBytes,
  note,
  onOpenExternal,
}: {
  title: string;
  detectedFormat: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string;
  hexPreview: PreviewHexRow[];
  previewBytes: number;
  note: string;
  onOpenExternal?: () => void;
}) {
  return (
    <div className="sidebar-binary-view" aria-label={`Binary info for ${title}`}>
      <div className="sidebar-binary-head">
        <Binary size={20} aria-hidden="true" />
        <div>
          <strong>{title}</strong>
          <p>{note}</p>
        </div>
        {onOpenExternal && (
          <button type="button" className="file-open" onClick={onOpenExternal}>
            <ExternalLink size={13} /> Open externally
          </button>
        )}
      </div>
      <dl className="sidebar-binary-meta">
        <dt>Format</dt><dd>{detectedFormat.toUpperCase()}</dd>
        <dt>MIME</dt><dd>{mimeType}</dd>
        <dt>Size</dt><dd>{formatBytes(sizeBytes)} ({sizeBytes.toLocaleString()} bytes)</dd>
        {sha256 && <><dt>SHA-256</dt><dd className="sidebar-mono">{sha256}</dd></>}
      </dl>
      {hexPreview.length > 0 && (
        <div className="sidebar-hex-wrap">
          <p className="sidebar-doc-meta">First {previewBytes.toLocaleString()} bytes (read-only hex preview)</p>
          <pre className="sidebar-hex-dump" tabIndex={0} aria-label={`${title} hex preview`}>
            {hexPreview.map(row => `${row.offset}  ${row.hex.padEnd(48, ' ')}  ${row.ascii}`).join('\n')}
          </pre>
        </div>
      )}
    </div>
  );
}
