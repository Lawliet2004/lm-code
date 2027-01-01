import { useState, type ReactNode } from 'react';
import { AudioLines, Film, ImageDown, Minimize2, RectangleHorizontal, RectangleVertical, Scissors, Square, Volume2 } from 'lucide-react';
import type { MediaDetails, MediaExport, MediaFill, MediaSpan } from '../../lib/api';
import { timecode, VIDEO_SHAPES } from '../../lib/media';

function Option({ icon, label, hint, disabled, onClick }: { icon: ReactNode; label: string; hint: string; disabled?: boolean; onClick: () => void }) {
  return <button type="button" className="media-export-option" disabled={disabled} onClick={onClick}>
    {icon}<span><strong>{label}</strong><small>{hint}</small></span>
  </button>;
}

const GIF_LIMIT = 60;

/** Finished files for the usual places, one click each. */
export function MediaExports({ video, details, time, selection, busy, onExport }: {
  video: boolean; details: MediaDetails; time: number; selection?: MediaSpan; busy: boolean;
  onExport: (label: string, request: MediaExport) => void;
}) {
  const [fill, setFill] = useState<MediaFill>('blur');
  const span = selection ? { span: selection } : {};
  const length = selection ? selection.end - selection.start : 0;
  const short = Math.min(details.width ?? 0, details.height ?? 0);
  const shape = details.width && details.height ? details.width / details.height : 0;
  const shapes = VIDEO_SHAPES.filter(item => Math.abs(item.width / item.height - shape) > 0.02);
  const sizes = [1080, 720].filter(size => !short || size < short || (size === 1080 && short === 1080));
  return <div className="media-exports" role="group" aria-label="Export">
    <p className="media-exports-scope">{selection
      ? <>Exports use the selected part, <strong>{timecode(length)}</strong> long.</>
      : <>Exports use the whole file. Mark a start and an end to use only a part.</>} The original never changes.</p>
    <div className="media-export-grid">
      <Option icon={<Scissors size={16} />} label="Save clip" hint={selection ? `${timecode(selection.start)} to ${timecode(selection.end)}` : 'Mark a start and an end first'}
        disabled={busy || !selection} onClick={() => selection && onExport('Saving the clip', { action: 'clip', span: selection, exact: true })} />
      {video && <Option icon={<ImageDown size={16} />} label="Save this frame" hint={`Full-size PNG at ${timecode(time)}`}
        disabled={busy} onClick={() => onExport('Saving the frame', { action: 'frame', time })} />}
      {video && sizes.map(height => <Option key={height} icon={<Minimize2 size={16} />} label={`Smaller file, ${height}p`} hint="MP4 that plays everywhere"
        disabled={busy} onClick={() => onExport(`Making a ${height}p copy`, { action: 'compress', height, ...span })} />)}
      {video && <Option icon={<Film size={16} />} label="GIF" hint={!selection ? 'Mark a short part first' : length > GIF_LIMIT ? 'Choose a minute or less' : '640 px wide, loops'}
        disabled={busy || !selection || length > GIF_LIMIT} onClick={() => selection && onExport('Making the GIF', { action: 'gif', span: selection, width: 640 })} />}
      {details.audioCodec && <>
        <Option icon={<AudioLines size={16} />} label={video ? 'Sound only' : 'Save as MP3'} hint={video ? 'WAV for editing' : 'Best quality'}
          disabled={busy} onClick={() => onExport('Saving the sound', { action: 'audio', format: video ? 'wav' : 'mp3', ...span })} />
        <Option icon={<Volume2 size={16} />} label="Level for streaming" hint="-14 LUFS, whole file"
          disabled={busy} onClick={() => onExport('Levelling the sound', { action: 'loudness' })} />
      </>}
    </div>
    {video && shapes.length > 0 && <>
      <div className="media-exports-head">
        <strong>Another shape</strong>
        <div className="sidebar-mode-toggle" role="group" aria-label="How to fill the new shape">
          {([['blur', 'Blurred sides'], ['crop', 'Crop to fill']] as const).map(([value, label]) =>
            <button key={value} type="button" className={fill === value ? 'active' : ''} aria-pressed={fill === value} onClick={() => setFill(value)}>{label}</button>)}
        </div>
      </div>
      <div className="media-export-grid">
        {shapes.map(item => <Option key={item.id} icon={item.width === item.height ? <Square size={16} /> : item.width > item.height ? <RectangleHorizontal size={16} /> : <RectangleVertical size={16} />}
          label={item.label} hint={item.hint} disabled={busy}
          onClick={() => onExport(`Making a ${item.label.toLowerCase()} copy`, { action: 'reframe', width: item.width, height: item.height, fill, ...span })} />)}
      </div>
    </>}
  </div>;
}
