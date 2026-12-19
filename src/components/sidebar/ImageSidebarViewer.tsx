import { useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { Grid3x3, Maximize2, Minus, Plus } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../../lib/api';
import { useCopyFeedback } from '../../hooks/useCopyFeedback';
import { formatBytes, SidebarNotice, SidebarViewerHeader } from './SidebarChrome';

export function ImageSidebarViewer({
  title,
  src,
  mimeType,
  sizeBytes,
  width,
  height,
  root,
  path,
  active,
  onReload,
  reloading,
}: {
  title: string;
  src: string;
  mimeType: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  root?: string;
  path?: string;
  active: boolean;
  onReload?: () => void;
  reloading?: boolean;
}) {
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [checker, setChecker] = useState(true);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const { copied, copyText } = useCopyFeedback();

  const dimW = width ?? natural?.w;
  const dimH = height ?? natural?.h;
  const metaParts = [
    mimeType.replace(/^image\//, '').toUpperCase(),
    dimW && dimH ? `${dimW} × ${dimH}` : '',
    formatBytes(sizeBytes),
  ].filter(Boolean);
  const fileName = (path ?? title).split(/[\\/]/).pop() || title;
  const fullPath = root && path ? `${root}/${path}` : path;

  const zoomStep = (delta: number) => {
    setZoom(current => {
      const base = current === 'fit' ? 1 : current;
      return Math.round(Math.min(8, Math.max(0.1, base + delta)) * 100) / 100;
    });
  };

  async function saveCopy() {
    setError('');
    setNotice('');
    try {
      const ext = fileName.includes('.') ? fileName.split('.').pop() : undefined;
      const dest = await save({
        title: 'Save image copy',
        defaultPath: fileName,
        ...(ext ? { filters: [{ name: 'Image', extensions: [ext] }] } : {}),
      });
      if (!dest) return;
      await api.saveArtifactCopy(dest, src, mimeType);
      setNotice(`Saved ${dest}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <section className="sidebar-doc-view sidebar-image-view" hidden={!active} aria-label={`Image ${title}`}>
      <SidebarViewerHeader
        title={title}
        iconPath={path ?? title}
        fullPath={fullPath}
        meta={metaParts.join(' · ')}
        copyLabel="Copy path"
        copied={copied === 'path'}
        onCopy={fullPath ? () => void copyText('path', fullPath) : undefined}
        onSave={nativeAvailable && src.startsWith('data:') ? () => void saveCopy() : undefined}
        saveLabel={`Save ${title}`}
        downloadHref={!nativeAvailable ? src : undefined}
        downloadName={fileName}
        onOpenExternal={root && path && nativeAvailable ? () => void api.openWorkspacePath(`${root}/${path}`, root).catch(e => setError(errorMessage(e))) : undefined}
        onReload={onReload}
        reloading={reloading}
      >
        <div className="sidebar-image-zoom" role="group" aria-label="Image zoom">
          <button type="button" className="icon-button" aria-label="Zoom out" title="Zoom out" onClick={() => zoomStep(-0.25)}>
            <Minus size={13} />
          </button>
          <button
            type="button"
            className="sidebar-zoom-label"
            aria-label={zoom === 'fit' ? 'Reset to 100%' : 'Fit to sidebar'}
            title={zoom === 'fit' ? 'Show actual size (100%)' : 'Fit to panel'}
            onClick={() => setZoom(z => (z === 'fit' ? 1 : 'fit'))}
          >
            {zoom === 'fit' ? 'Fit' : `${Math.round(zoom * 100)}%`}
          </button>
          <button type="button" className="icon-button" aria-label="Zoom in" title="Zoom in" onClick={() => zoomStep(0.25)}>
            <Plus size={13} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Fit image"
            title="Fit to panel"
            aria-pressed={zoom === 'fit'}
            onClick={() => setZoom('fit')}
          >
            <Maximize2 size={13} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={checker ? 'Hide transparency grid' : 'Show transparency grid'}
            title="Toggle transparency grid"
            aria-pressed={checker}
            onClick={() => setChecker(v => !v)}
          >
            <Grid3x3 size={13} />
          </button>
        </div>
      </SidebarViewerHeader>

      <SidebarNotice error={error} notice={notice} />

      <div className={`sidebar-image-stage${checker ? ' is-checker' : ''}${zoom === 'fit' ? ' is-fit' : ''}`}>
        <img
          src={src}
          alt={title}
          className="sidebar-image-el"
          style={zoom === 'fit' ? undefined : { width: dimW ? `${Math.round(dimW * zoom)}px` : `${Math.round(zoom * 100)}%`, maxWidth: 'none', maxHeight: 'none' }}
          onLoad={e => {
            const img = e.currentTarget;
            if (img.naturalWidth && img.naturalHeight) {
              setNatural({ w: img.naturalWidth, h: img.naturalHeight });
            }
          }}
          draggable={false}
        />
      </div>

      <footer className="editor-status">
        <span>{zoom === 'fit' ? 'Fit to panel' : `${Math.round(zoom * 100)}% zoom`}</span>
        <span>{dimW && dimH ? `${dimW} × ${dimH} px` : mimeType}</span>
        <span>{formatBytes(sizeBytes)}</span>
      </footer>
    </section>
  );
}
