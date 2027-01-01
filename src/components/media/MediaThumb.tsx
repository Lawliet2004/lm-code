import { useEffect, useRef, useState } from 'react';
import { AudioLines, FileImage, Film, Play } from 'lucide-react';
import { api, nativeAvailable, type MediaItem } from '../../lib/api';
import { rememberThumbnail } from '../../lib/media';

const ICONS = { image: FileImage, video: Film, audio: AudioLines };

/** A picture of the file, loaded when it comes into view. */
export function MediaThumb({ root, item, size = 360 }: { root: string; item: MediaItem; size?: number }) {
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  const [image, setImage] = useState('');
  const Icon = ICONS[item.kind];
  useEffect(() => {
    if (near || !box.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setNear(true); }, { rootMargin: '200px' });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [near]);
  useEffect(() => {
    if (!near || !nativeAvailable || item.kind === 'audio') return;
    let live = true;
    setImage('');
    rememberThumbnail(`${root}\n${item.path}\n${item.modified}\n${size}`, () => api.mediaThumbnail(root, item.path, size))
      .then(value => { if (live) setImage(value); }).catch(() => {});
    return () => { live = false; };
  }, [near, root, item.path, item.modified, item.kind, size]);
  return <span ref={box} className="media-thumb" data-kind={item.kind} aria-hidden="true">
    {image ? <img src={image} alt="" draggable={false} decoding="async" /> : <Icon size={22} strokeWidth={1.5} />}
    {item.kind === 'video' && image && <span className="media-thumb-badge"><Play size={11} fill="currentColor" /></span>}
    {item.sequence && <span className="media-thumb-count">{item.sequence} frames</span>}
  </span>;
}
