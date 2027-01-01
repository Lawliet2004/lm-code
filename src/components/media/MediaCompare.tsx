import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowLeftRight } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';

/** Two pictures on the same spot, with a divider to pull across. */
export function MediaCompare({ root, paths, onBack }: { root: string; paths: [string, string]; onBack: () => void }) {
  const [order, setOrder] = useState(paths);
  const [images, setImages] = useState<Record<string, string>>({});
  const [split, setSplit] = useState(50);
  const [error, setError] = useState('');
  const [first, second] = order;
  useEffect(() => {
    let live = true;
    Promise.all(paths.map(path => api.mediaThumbnail(root, path, 2400).then(image => [path, image] as const)))
      .then(entries => { if (live) setImages(Object.fromEntries(entries)); })
      .catch(cause => { if (live) setError(errorMessage(cause)); });
    return () => { live = false; };
  }, [root, paths]);
  const name = (path: string) => path.split('/').pop() ?? path;
  return <div className="media-compare">
    <div className="media-library-bar">
      <button type="button" className="secondary" onClick={onBack}><ArrowLeft size={14} />Back</button>
      <span className="media-compare-names"><strong>{name(first)}</strong><strong>{name(second)}</strong></span>
      <button type="button" className="icon-button" aria-label="Swap sides" title="Swap sides" onClick={() => setOrder([second, first])}><ArrowLeftRight size={15} /></button>
    </div>
    {error && <p className="editor-error" role="alert">{error}</p>}
    <div className="media-compare-stage">
      {images[first] && images[second] ? <div className="media-compare-pair">
        <img src={images[second]} alt={name(second)} draggable={false} />
        <img src={images[first]} alt={name(first)} draggable={false} style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
        <span className="media-compare-line" style={{ left: `${split}%` }} aria-hidden="true" />
        <input type="range" min="0" max="100" step="0.5" value={split} aria-label="Divider between the two pictures" onChange={event => setSplit(event.target.valueAsNumber)} />
      </div> : !error && <p role="status">Opening pictures…</p>}
    </div>
  </div>;
}
