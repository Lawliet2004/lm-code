import { useEffect, useMemo, useState } from 'react';
import { api, nativeAvailable, type MediaItem } from '../../lib/api';
import { formatBytes } from '../../lib/formatBytes';
import { markdownMediaIn, mediaChanged, mediaPathsIn } from '../../lib/media';
import { normalizeEpochMs } from '../../lib/messageTime';
import { imageArtifactIds, toolRecord } from '../../lib/toolActivity';
import type { Message } from '../../lib/types';
import { ScreenshotPreview } from '../ScreenshotPreview';
import { MediaThumb } from './MediaThumb';
import './media.css';

const SHOWN = 6;
const BUILT_IN = new Set(['Workspace', 'Browser', 'Computer', 'Harness', 'System', 'Skills', 'Local execution']);

/** Pictures a connected service returned. They live in the thread, not in a file. */
function servicePictures(tools: Message[]) {
  return tools.flatMap(tool => {
    const { request } = toolRecord(tool) as { request?: { connector?: unknown; localServerName?: unknown } };
    const source = typeof request?.connector === 'string' ? request.connector : '';
    if (!source || BUILT_IN.has(source)) return [];
    const name = typeof request?.localServerName === 'string' && request.localServerName ? request.localServerName : source;
    return imageArtifactIds(tool).map(id => ({ id, name: `Picture from ${name}`, conversationId: tool.conversationId }));
  });
}

/**
 * Pictures, videos and sound this turn made. The names come from the answer and
 * the commands; only files that really changed since the turn began are shown.
 * Pictures from a connected service come first.
 */
export function TurnMedia({ root, messages, tools, onOpenFile }: {
  root: string; messages: Message[]; tools: Message[]; onOpenFile: (path: string) => void;
}) {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [all, setAll] = useState(false);
  const pictures = useMemo(() => servicePictures(tools), [tools]);
  const since = (normalizeEpochMs(messages.find(message => message.role === 'user')?.createdAt) ?? 0) - 1000;
  const names = useMemo(() => {
    const answers = messages.filter(message => message.role === 'assistant').map(message => message.content).join('\n');
    const shown = new Set(markdownMediaIn(answers));
    // Stored calls are JSON, so quotes inside a command are escaped there.
    const work = tools.map(tool => tool.content.replace(/\\+"/g, '"').replace(/\\n/g, '\n')).join('\n');
    return JSON.stringify(mediaPathsIn(`${answers}\n${work.slice(0, 400_000)}`).filter(path => !shown.has(path)));
  }, [messages, tools]);
  useEffect(() => {
    const paths: string[] = JSON.parse(names);
    if (!nativeAvailable || since <= 0 || !paths.length) { setItems([]); return; }
    let live = true;
    api.mediaLookup(root, paths, since).then(found => {
      if (!live) return;
      setItems(found.sort((a, b) => b.modified - a.modified));
      if (found.length) mediaChanged.dispatchEvent(new Event('change'));
    }).catch(() => {});
    return () => { live = false; };
  }, [root, names, since]);
  const count = pictures.length + items.length;
  if (!count) return null;
  const visible = all ? items : items.slice(0, Math.max(0, SHOWN - pictures.length));
  return <section className="turn-media" aria-label="Media made in this reply">
    <ul data-one={count === 1 || undefined}>
      {pictures.map(picture => <li key={picture.id} className="turn-media-picture"><ScreenshotPreview {...picture} thumbnail /></li>)}
      {visible.map(item => <li key={item.path}>
      <button type="button" className="media-card" title={item.path} onClick={() => onOpenFile(item.path)}>
        <MediaThumb root={root} item={item} size={count === 1 ? 720 : 360} />
        <span className="media-card-name">{item.path.split('/').pop()}</span>
        <small>{formatBytes(item.size)}</small>
      </button>
    </li>)}</ul>
    {visible.length + pictures.length < count || all ? <button type="button" className="secondary" onClick={() => setAll(value => !value)}>{all ? 'Show fewer' : `Show all ${count}`}</button> : null}
  </section>;
}
