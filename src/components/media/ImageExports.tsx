import { useState } from 'react';
import { ImageDown, Proportions } from 'lucide-react';
import type { MediaExport, MediaFill } from '../../lib/api';
import { IMAGE_SHAPES } from '../../lib/media';

const FORMATS = ['png', 'jpg', 'webp'] as const;

/** The picture in another size or format, saved beside the original. */
export function ImageExports({ busy, onExport }: { busy: boolean; onExport: (label: string, request: MediaExport) => void }) {
  const [format, setFormat] = useState<typeof FORMATS[number]>('png');
  const [fill, setFill] = useState<MediaFill>('crop');
  return <div className="media-exports" role="group" aria-label="Export">
    <div className="media-exports-head">
      <div className="sidebar-mode-toggle" role="group" aria-label="File format">
        {FORMATS.map(value => <button key={value} type="button" className={format === value ? 'active' : ''} aria-pressed={format === value} onClick={() => setFormat(value)}>{value.toUpperCase()}</button>)}
      </div>
      <div className="sidebar-mode-toggle" role="group" aria-label="How to fill the new shape">
        {([['crop', 'Crop to fill'], ['blur', 'Blurred sides'], ['fit', 'Black bars']] as const).map(([value, label]) =>
          <button key={value} type="button" className={fill === value ? 'active' : ''} aria-pressed={fill === value} onClick={() => setFill(value)}>{label}</button>)}
      </div>
    </div>
    <div className="media-export-grid">
      <button type="button" className="media-export-option" disabled={busy} onClick={() => onExport('Saving a copy', { action: 'image', fill, format })}>
        <ImageDown size={16} /><span><strong>Same size</strong><small>Only the format changes</small></span>
      </button>
      {IMAGE_SHAPES.map(shape => <button key={shape.id} type="button" className="media-export-option" disabled={busy}
        onClick={() => onExport(`Making the ${shape.label.toLowerCase()}`, { action: 'image', width: shape.width, height: shape.height, fill, format })}>
        <Proportions size={16} /><span><strong>{shape.label}</strong><small>{shape.hint}</small></span>
      </button>)}
    </div>
  </div>;
}
