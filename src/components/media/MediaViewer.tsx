import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ChevronDown, ExternalLink, MessageSquarePlus, Pause, Play, Repeat, SkipBack, SkipForward, Volume2, VolumeX, X } from 'lucide-react';
import { api, errorMessage, nativeAvailable, type MediaExport, type MediaLoudness, type MediaSpan, type OpenedMedia } from '../../lib/api';
import { frameName, mediaFacts, momentReference, playsDirectly, timecode } from '../../lib/media';
import type { AttachContext } from '../../lib/quotes';
import { useCopyFeedback } from '../../hooks/useCopyFeedback';
import { formatBytes, SidebarNotice, SidebarViewerHeader } from '../sidebar/SidebarChrome';
import { MediaExports } from './MediaExports';
import { useMediaJob } from './useMediaJob';
import './media.css';
import { OptionSelect } from '../ui/OptionSelect';

/** Where each file was left, so switching tabs does not lose the place. */
const places = new Map<string, { time: number; selection?: MediaSpan }>();
const SPEEDS = [0.25, 0.5, 1, 1.25, 1.5, 2];

export interface MediaViewerProps {
  root: string;
  path: string;
  active: boolean;
  onOpenFile?: (path: string) => void;
  onAttachImage?: (attachment: { name: string; dataUrl: string }) => void;
  onAttachContext?: AttachContext;
  /** An export added a file to the project. */
  onCreated?: () => void;
}

export function MediaViewer({ root, path, active, onOpenFile, onAttachImage, onAttachContext, onCreated }: MediaViewerProps) {
  const title = path.split('/').pop() || path;
  const place = `${root}\n${path}`;
  const [media, setMedia] = useState<OpenedMedia>();
  const [source, setSource] = useState('');
  /** The web view cannot play the original, so this shows a lighter copy. */
  const [copy, setCopy] = useState(false);
  const [poster, setPoster] = useState('');
  const [strip, setStrip] = useState<{ image: string; frames: number }>();
  const [openError, setOpenError] = useState('');
  const [reload, setReload] = useState(0);
  const [time, setTime] = useState(() => places.get(place)?.time ?? 0);
  const [length, setLength] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [loop, setLoop] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [selection, setSelection] = useState<MediaSpan | undefined>(() => places.get(place)?.selection);
  const [exporting, setExporting] = useState(false);
  const [loudness, setLoudness] = useState<MediaLoudness>();
  const [created, setCreated] = useState('');
  const [notice, setNotice] = useState('');
  const element = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const exportsId = useId();
  const { copied, copyText } = useCopyFeedback();
  const preview = useMediaJob();
  const work = useMediaJob();
  const runPreview = preview.run;

  const video = media?.kind === 'video';
  const duration = media?.details.duration || length || 0;
  const step = 1 / Math.min(media?.details.fps || 30, copy ? 30 : 240);

  const prepareCopy = useCallback(async () => {
    const url = await runPreview('Preparing a preview', id => api.mediaPreview(root, path, id));
    if (url) { setCopy(true); setSource(url); }
  }, [root, path, runPreview]);

  useEffect(() => {
    if (!nativeAvailable) { setOpenError('Open the desktop application to play local files.'); return; }
    let live = true;
    setOpenError(''); setMedia(undefined); setSource(''); setCopy(false); setPoster(''); setStrip(undefined); setLoudness(undefined);
    api.mediaOpen(root, path).then(opened => {
      if (!live) return;
      setMedia(opened);
      if (opened.tools) {
        api.mediaStrip(root, path).then(value => { if (live) setStrip(value); }).catch(() => {});
        if (opened.kind === 'video') api.mediaThumbnail(root, path, 1280).then(value => { if (live) setPoster(value); }).catch(() => {});
      }
      if (!opened.tools || playsDirectly(opened)) setSource(opened.url);
      else void prepareCopy();
    }).catch(cause => { if (live) setOpenError(errorMessage(cause)); });
    return () => { live = false; };
  }, [root, path, reload, prepareCopy]);

  useEffect(() => { places.set(place, { time, selection }); }, [place, time, selection]);
  useEffect(() => { if (!active) element.current?.pause?.(); }, [active]);
  useEffect(() => { if (element.current) element.current.playbackRate = speed; }, [speed, source]);

  const seek = useCallback((next: number) => {
    const bounded = Math.min(Math.max(0, next), Math.max(0, duration - 0.01));
    setTime(bounded);
    if (element.current && source) element.current.currentTime = bounded;
  }, [duration, source]);

  // The clock events of a player come four times a second. The playhead should glide.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const follow = () => {
      const player = element.current;
      if (player) {
        if (loop && selection && player.currentTime >= selection.end) player.currentTime = selection.start;
        setTime(player.currentTime);
      }
      frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [playing, loop, selection]);

  const toggle = useCallback(() => {
    const player = element.current;
    if (!player || !source) return;
    if (!player.paused) { player.pause(); return; }
    if (loop && selection && (player.currentTime < selection.start || player.currentTime >= selection.end)) player.currentTime = selection.start;
    void player.play()?.catch(cause => setNotice(errorMessage(cause)));
  }, [source, loop, selection]);

  const mark = (edge: 'start' | 'end') => setSelection(current => {
    const from = edge === 'start' ? time : current?.start ?? 0;
    const to = edge === 'end' ? time : current?.end ?? duration;
    // A mark on the wrong side of the other one starts a new part.
    if (from < to - step / 2) return { start: from, end: to };
    return edge === 'start' ? { start: from, end: duration } : { start: 0, end: to };
  });

  function keys(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (event.ctrlKey || event.metaKey || event.altKey || target.closest('input, textarea, .ui-select, .ui-popover, .media-exports')) return;
    const big = event.shiftKey ? 1 : step;
    const act: Record<string, () => void> = {
      ' ': toggle, k: toggle, i: () => mark('start'), o: () => mark('end'),
      ArrowLeft: () => seek(time - big), ArrowRight: () => seek(time + big), Home: () => seek(0), End: () => seek(duration),
    };
    // Space on a focused button presses that button.
    if (!act[event.key] || (event.key === ' ' && target.closest('button'))) return;
    event.preventDefault();
    act[event.key]();
  }

  function scrub(event: PointerEvent<HTMLDivElement>) {
    if (event.type === 'pointerdown') event.currentTarget.setPointerCapture?.(event.pointerId);
    else if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) return;
    const box = track.current!.getBoundingClientRect();
    seek((event.clientX - box.left) / Math.max(1, box.width) * duration);
  }

  async function addToChat() {
    setNotice('');
    const reference = onAttachContext?.(selection ? momentReference(path, selection.start, selection.end) : momentReference(path, time));
    if (!video || !media?.tools || !onAttachImage) { setNotice(reference ?? 'Added to your draft.'); return; }
    try {
      onAttachImage({ name: frameName(path, time), dataUrl: await api.mediaFrame(root, path, time) });
      setNotice('Added this moment to your draft.');
    } catch (cause) { work.setError(errorMessage(cause)); }
  }

  async function save(label: string, request: MediaExport) {
    setCreated(''); setNotice('');
    const saved = await work.run(label, id => api.mediaExport(root, path, id, request));
    if (saved) { setCreated(saved); onCreated?.(); }
  }
  async function listen() {
    const found = await work.run('Measuring the loudness', id => api.mediaLoudness(root, path, id));
    if (found) setLoudness(found);
  }

  const facts = media ? [...mediaFacts(media.details), formatBytes(media.sizeBytes)] : [];
  const at = (value: number) => `${duration ? Math.min(100, Math.max(0, value / duration * 100)) : 0}%`;
  const external = () => void api.openWorkspacePath(`${root}/${path}`, root).catch(cause => setOpenError(errorMessage(cause)));
  const events = {
    ref: element, src: source, preload: 'metadata' as const, muted, loop: loop && !selection,
    onPlay: () => setPlaying(true), onPause: () => setPlaying(false), onEnded: () => setPlaying(false),
    onLoadedMetadata: () => {
      const player = element.current!;
      if (Number.isFinite(player.duration)) setLength(player.duration);
      player.playbackRate = speed;
      if (time) player.currentTime = time;
    },
    onTimeUpdate: () => { if (!playing && element.current && !element.current.seeking) setTime(element.current.currentTime); },
    onError: () => {
      setPlaying(false);
      // The web view promised to play it and could not.
      if (media?.tools && !copy) { setSource(''); void prepareCopy(); }
      else setOpenError('This file cannot be played here. Open it in another application.');
    },
  };

  return <section className="sidebar-doc-view media-viewer" hidden={!active} aria-label={`${video ? 'Video' : 'Sound'} ${title}`} onKeyDown={keys}>
    <SidebarViewerHeader title={title} iconPath={path} fullPath={`${root}/${path}`} meta={facts.join(' · ')}
      copyLabel="Copy path" copied={copied === 'path'} onCopy={() => void copyText('path', `${root}/${path}`)}
      onOpenExternal={nativeAvailable ? external : undefined} onReload={() => setReload(value => value + 1)} />
    <SidebarNotice error={openError || preview.error || work.error} />
    {!media && !openError && <p className="tree-loading" role="status">Opening {title}…</p>}
    {media && <>
      <div className={`media-stage${video ? '' : ' is-sound'}`}>
        {video && (source
          ? <video {...events} poster={poster || undefined} playsInline aria-label={title} onClick={toggle} />
          : poster ? <img src={poster} alt="" /> : null)}
        {!video && <>
          <strong>{title}</strong>
          {source && <audio {...events} aria-label={title} />}
        </>}
        {preview.job && <div className="media-preparing" role="status">
          <span>Preparing a preview · {Math.round(preview.job.done * 100)}%</span>
          <progress max={1} value={preview.job.done} aria-label="Preparing a preview" />
          <small>This format needs a light copy to play here. The original is not changed, and next time it opens at once.</small>
        </div>}
        {!source && !preview.job && <div className="media-preparing">
          <span>No preview</span>
          {media.tools && <button type="button" className="secondary" onClick={() => void prepareCopy()}>Try again</button>}
          <button type="button" className="secondary" onClick={external}><ExternalLink size={14} />Open in another application</button>
        </div>}
      </div>

      <div className="media-controls">
        <div ref={track} className="media-track" data-kind={media.kind} role="slider" tabIndex={0} aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(duration * 100) / 100}
          aria-valuenow={Math.round(time * 100) / 100} aria-valuetext={`${timecode(time)} of ${timecode(duration)}`} onPointerDown={scrub} onPointerMove={scrub}>
          {strip && (video ? <img src={strip.image} alt="" draggable={false} />
            : <span className="media-wave" style={{ maskImage: `url("${strip.image}")`, WebkitMaskImage: `url("${strip.image}")` }}><i style={{ width: at(time) }} /></span>)}
          {selection && <><span className="media-outside" style={{ left: 0, width: at(selection.start) }} /><span className="media-outside" style={{ left: at(selection.end), right: 0 }} />
            <span className="media-selection" style={{ left: at(selection.start), width: `calc(${at(selection.end)} - ${at(selection.start)})` }} /></>}
          <span className="media-playhead" style={{ left: at(time) }} />
        </div>
        <div className="media-transport">
          <button type="button" className="icon-button" aria-label={video ? 'Previous frame' : 'Back a little'} title={video ? 'Previous frame (←)' : 'Back (←)'} disabled={!source} onClick={() => { element.current?.pause(); seek(time - step); }}><SkipBack size={15} /></button>
          <button type="button" className="media-play" aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause (Space)' : 'Play (Space)'} disabled={!source} onClick={toggle}>{playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}</button>
          <button type="button" className="icon-button" aria-label={video ? 'Next frame' : 'Forward a little'} title={video ? 'Next frame (→)' : 'Forward (→)'} disabled={!source} onClick={() => { element.current?.pause(); seek(time + step); }}><SkipForward size={15} /></button>
          <span className="media-time"><strong>{timecode(time)}</strong> / {timecode(duration)}</span>
          <span className="media-transport-end">
            <OptionSelect label="Playback speed" value={String(speed)} onChange={next => setSpeed(Number(next))}>{SPEEDS.map(value => <option key={value} value={String(value)}>{value}×</option>)}</OptionSelect>
            <button type="button" className="icon-button" aria-label="Loop" title={selection ? 'Loop the selected part' : 'Loop'} aria-pressed={loop} onClick={() => setLoop(value => !value)}><Repeat size={15} /></button>
            {media.details.audioCodec !== null && <button type="button" className="icon-button" aria-label={muted ? 'Unmute' : 'Mute'} title={muted ? 'Unmute' : 'Mute'} aria-pressed={muted} onClick={() => setMuted(value => !value)}>{muted ? <VolumeX size={15} /> : <Volume2 size={15} />}</button>}
          </span>
        </div>
        <div className="media-marks">
          <button type="button" className="secondary" title="Mark the start (I)" onClick={() => mark('start')}>Set start</button>
          <button type="button" className="secondary" title="Mark the end (O)" onClick={() => mark('end')}>Set end</button>
          {selection && <span className="media-part">{timecode(selection.start)} to {timecode(selection.end)}
            <button type="button" className="icon-button" aria-label="Clear the selected part" onClick={() => setSelection(undefined)}><X size={13} /></button></span>}
          <span className="media-transport-end">
            {(onAttachContext || onAttachImage) && <button type="button" className="secondary" onClick={() => void addToChat()}><MessageSquarePlus size={14} />Add to chat</button>}
            {media.tools && <button type="button" className="secondary" aria-expanded={exporting} aria-controls={exportsId} onClick={() => setExporting(value => !value)}>Export<ChevronDown size={14} /></button>}
          </span>
        </div>
        {work.job && <div className="media-job" role="status"><span>{work.job.label}…</span><progress max={1} value={work.job.done || undefined} aria-label={work.job.label} />
          <button type="button" className="secondary" onClick={work.stop}>Stop</button></div>}
        {created && <p className="media-created" role="status">Saved <strong>{created.split('/').pop()}</strong> beside the original.
          {onOpenFile && <button type="button" onClick={() => onOpenFile(created)}>Open</button>}</p>}
        {notice && <p className="media-created" role="status">{notice}</p>}
        <div id={exportsId} className="media-export-panel" hidden={!exporting}>{exporting && <>
          <MediaExports video={!!video} details={media.details} time={time} selection={selection} busy={!!work.job} onExport={(label, request) => void save(label, request)} />
          {media.details.audioCodec && <p className="media-loudness">{loudness
            ? <><strong>{loudness.integrated.toFixed(1)} LUFS</strong>, peak {loudness.peak.toFixed(1)} dBTP. {verdict(loudness)}</>
            : <>Loudness is not measured yet. <button type="button" disabled={!!work.job} onClick={() => void listen()}>Measure</button></>}</p>}
        </>}</div>
        {!media.tools && <p className="media-loudness">Install FFmpeg to get frames, exports and previews of every format.</p>}
        {copy && <p className="media-loudness">You are watching a light preview copy. Frames and exports use the original.</p>}
      </div>
    </>}
  </section>;
}

function verdict({ integrated, peak }: MediaLoudness) {
  const gap = integrated + 14;
  if (peak > -1) return 'The peaks are above -1 dB and may distort after upload.';
  if (Math.abs(gap) <= 1) return 'This matches the usual streaming level.';
  return gap < 0 ? `${Math.abs(gap).toFixed(0)} dB quieter than the usual streaming level.` : `${gap.toFixed(0)} dB louder than the usual level, so it will be turned down.`;
}
