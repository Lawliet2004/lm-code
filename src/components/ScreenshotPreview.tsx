import { ArtifactViewer } from './ArtifactViewer';
import { useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';

interface ImageProps { id: string; conversationId: string; name?: string }

function CapturedImage({ id, conversationId, name = 'Automation screenshot', thumbnail }: ImageProps & { thumbnail: boolean }) {
  const [image, setImage] = useState<{ url: string; mime: string }>();
  const [error, setError] = useState('');
  const [view, setView] = useState(!thumbnail);
  useEffect(() => {
    let disposed = false;
    api.getArtifact(id).then(artifact => {
      if (disposed) return;
      if (!artifact || artifact.conversationId !== conversationId || !/^image\/(png|jpeg|webp)$/.test(artifact.mimeType)
        || !artifact.content.startsWith(`data:${artifact.mimeType};base64,`)) {
        throw new Error('Screenshot is unavailable in this conversation.');
      }
      setImage({ url: artifact.content, mime: artifact.mimeType });
    }).catch(e => { if (!disposed) setError(errorMessage(e)); });
    return () => { disposed = true; };
  }, [id, conversationId]);
  if (error) return <p role="alert">{error}</p>;
  if (!image) return <span className="muted">Loading image…</span>;
  if (view) return <ArtifactViewer name={name} content={image.url} mimeType={image.mime} onClose={thumbnail ? () => setView(false) : undefined} />;
  return <button type="button" className="activity-image-thumb" title={name} onClick={() => setView(true)}>
    <img alt={name} src={image.url} decoding="async" />
  </button>;
}

export function ScreenshotPreview(props: ImageProps & { thumbnail?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const image = <CapturedImage {...props} key={JSON.stringify([props.conversationId, props.id])} thumbnail={Boolean(props.thumbnail)} />;
  if (props.thumbnail) return image;
  return <details className="automation-screenshot" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>View screenshot</summary>{expanded && image}
  </details>;
}
