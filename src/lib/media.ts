import type { MediaDetails, MediaKind, OpenedMedia } from './api';
import { lookupFileSpec } from './fileRegistry';

/** Pictures, video and sound share one viewer family. */
export function mediaKindOf(path?: string | null): MediaKind | null {
  const category = lookupFileSpec(path).category;
  return category === 'image' || category === 'video' || category === 'audio' ? category : null;
}

/** 75.5 becomes 1:15.50. Hours appear only when needed. */
export function timecode(seconds: number, precise = true): string {
  const total = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hundredths = Math.round(total * 100);
  const hours = Math.floor(hundredths / 360_000);
  const minutes = Math.floor(hundredths / 6000) % 60;
  const rest = Math.floor(hundredths / 100) % 60;
  const text = `${hours ? `${hours}:${String(minutes).padStart(2, '0')}` : minutes}:${String(rest).padStart(2, '0')}`;
  return precise ? `${text}.${String(hundredths % 100).padStart(2, '0')}` : text;
}

const CODEC_NAMES: Record<string, string> = {
  h264: 'H.264', hevc: 'HEVC', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', prores: 'ProRes', mpeg4: 'MPEG-4', dnxhd: 'DNxHD',
  aac: 'AAC', mp3: 'MP3', opus: 'Opus', vorbis: 'Vorbis', flac: 'FLAC', alac: 'ALAC', ac3: 'AC-3',
};
const codecName = (codec?: string | null) => !codec ? '' : CODEC_NAMES[codec] ?? (codec.startsWith('pcm') ? 'PCM' : codec.toUpperCase());

/** What a person checks first: size, rate and codec. */
export function mediaFacts(details: MediaDetails): string[] {
  const { width, height, fps, sampleRate, channels, videoCodec, audioCodec } = details;
  return [
    width && height ? `${width} × ${height}` : '',
    fps && videoCodec ? `${Number(fps.toFixed(2))} fps` : '',
    videoCodec ? codecName(videoCodec) : codecName(audioCodec),
    !videoCodec && sampleRate ? `${Number((sampleRate / 1000).toFixed(1))} kHz` : '',
    !videoCodec && channels ? channels === 1 ? 'Mono' : channels === 2 ? 'Stereo' : `${channels} channels` : '',
  ].filter(Boolean);
}

const CODEC_TYPES: Record<string, string> = {
  h264: 'avc1.640028', hevc: 'hvc1.1.6.L120.90', av1: 'av01.0.08M.08', vp9: 'vp9', vp8: 'vp8',
  aac: 'mp4a.40.2', opus: 'opus', vorbis: 'vorbis', flac: 'flac', mp3: 'mp3',
};

/**
 * Whether the web view says it can play this file itself. Containers and codecs
 * it does not know get a preview copy instead of a broken player.
 */
export function playsDirectly(media: Pick<OpenedMedia, 'kind' | 'mimeType' | 'details'>, element = document.createElement(media.kind === 'audio' ? 'audio' : 'video')): boolean {
  if (typeof element.canPlayType !== 'function') return false;
  const { videoCodec, audioCodec } = media.details;
  const codecs: string[] = [];
  for (const codec of [videoCodec, audioCodec]) {
    if (!codec || codec.startsWith('pcm')) continue;
    const type = CODEC_TYPES[codec];
    if (!type) return false;
    codecs.push(type);
  }
  // QuickTime files hold the same streams as MP4 ones.
  const container = media.mimeType === 'video/quicktime' ? 'video/mp4' : media.mimeType;
  if (media.kind === 'audio' && ['audio/mpeg', 'audio/wav', 'audio/flac'].includes(container)) return element.canPlayType(container) !== '';
  return element.canPlayType(codecs.length ? `${container}; codecs="${codecs.join(', ')}"` : container) !== '';
}

export interface MediaShape { id: string; label: string; hint: string; width: number; height: number }

/** Where a video is going, not only its numbers. */
export const VIDEO_SHAPES: MediaShape[] = [
  { id: 'vertical', label: 'Vertical 9:16', hint: 'Shorts, Reels, TikTok', width: 1080, height: 1920 },
  { id: 'portrait', label: 'Portrait 4:5', hint: 'Instagram feed', width: 1080, height: 1350 },
  { id: 'square', label: 'Square 1:1', hint: 'Feeds and ads', width: 1080, height: 1080 },
  { id: 'wide', label: 'Wide 16:9', hint: 'YouTube, presentations', width: 1920, height: 1080 },
];
export const IMAGE_SHAPES: MediaShape[] = [
  { id: 'thumbnail', label: 'Video thumbnail', hint: '1280 × 720', width: 1280, height: 720 },
  { id: 'square', label: 'Square post', hint: '1080 × 1080', width: 1080, height: 1080 },
  { id: 'portrait', label: 'Portrait post', hint: '1080 × 1350', width: 1080, height: 1350 },
  { id: 'story', label: 'Story', hint: '1080 × 1920', width: 1080, height: 1920 },
  { id: 'share', label: 'Link preview', hint: '1200 × 630', width: 1200, height: 630 },
];

/** A name for a still that says where it came from. */
export function frameName(path: string, time: number): string {
  const stem = (path.split(/[\\/]/).pop() ?? 'video').replace(/\.[^.]+$/, '');
  return `${stem} ${timecode(time).replace(/:/g, '.')}.jpg`;
}

/** The line a note about one moment adds to the draft. */
export function momentReference(path: string, start: number, end?: number): string {
  return end === undefined ? `${path} at ${timecode(start)}` : `${path} from ${timecode(start)} to ${timecode(end)}`;
}

const MEDIA_PATH = /(?:[\w@~+.-]+|\/|\.{1,2}\/)(?:[^\s"'`<>|()[\]{},;:*?]|\\ )*\.(?:png|jpe?g|webp|gif|avif|heic|tiff?|bmp|mp4|m4v|mov|webm|mkv|avi|mp3|wav|m4a|aac|flac|ogg|opus)\b/gi;
const QUOTED_PATH = /["'`]([^"'`\n]{1,400}\.(?:png|jpe?g|webp|gif|avif|heic|tiff?|bmp|mp4|m4v|mov|webm|mkv|avi|mp3|wav|m4a|aac|flac|ogg|opus))["'`]/gi;

/** File names in an answer or a command that could be media it made. */
export function mediaPathsIn(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(QUOTED_PATH)) found.add(match[1]);
  for (const match of text.matchAll(MEDIA_PATH)) {
    const path = match[0].replace(/\\ /g, ' ');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(path) && !path.startsWith('//')) found.add(path);
  }
  return [...found].slice(0, 200);
}

/** A few at a time, and each file once, so a full grid stays smooth. */
const thumbnails = new Map<string, Promise<string>>();
const MAX_KEPT = 400;
export function rememberThumbnail(key: string, load: () => Promise<string>): Promise<string> {
  const known = thumbnails.get(key);
  if (known) return known;
  const next = load();
  thumbnails.set(key, next);
  next.catch(() => thumbnails.delete(key));
  if (thumbnails.size > MAX_KEPT) thumbnails.delete(thumbnails.keys().next().value!);
  return next;
}

const MARKDOWN_MEDIA = /!\[[^\]]*\]\(\s*<?([^)>\s]+)>?[^)]*\)/g;
/** Pictures an answer already shows in its own text. */
export function markdownMediaIn(text: string): string[] {
  return [...text.matchAll(MARKDOWN_MEDIA)].map(match => decodePath(match[1]));
}

function decodePath(path: string): string {
  try { return decodeURIComponent(path); } catch { return path; }
}

/** The project file a Markdown picture points to, if it points to one. */
export function localMediaPath(src?: string): string | null {
  if (!src || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(src.replace(/^file:\/\//i, ''))) return null;
  const path = decodePath(src.replace(/^file:\/\//i, '').split(/[?#]/)[0]);
  return mediaKindOf(path) ? path : null;
}

/** Fires when a reply made new files, so an open library can show them. */
export const mediaChanged = new EventTarget();
