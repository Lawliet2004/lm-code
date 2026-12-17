import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { prefersReducedMotion } from '../../lib/appearance';
import type { VisualArtifact } from '../artifacts/schema';
import { useKnowledgeTheme } from '../theme';
import { paint, type FrameInput, type FrameResult, type VisualFrame } from '../visual/protocol';

// Reuse adjustments when expanding or revising a drawing in this chat.
const adjustments = new Map<string, FrameInput['values']>();

export default function InteractiveVisual({ artifact, conversationId, onRepair }: {
  artifact: VisualArtifact;
  conversationId?: string;
  onRepair?: (error: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const palette = useKnowledgeTheme();
  const key = conversationId && JSON.stringify([conversationId, artifact.title]);
  const [values, setValues] = useState<FrameInput['values']>(() => (key && adjustments.get(key)) || []);
  const [frame, setFrame] = useState<VisualFrame>();
  const [error, setError] = useState('');
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(() => !prefersReducedMotion());
  const [visible, setVisible] = useState(false);
  const submit = useRef<((input: FrameInput) => void) | null>(null);

  useEffect(() => {
    let inView = typeof IntersectionObserver === 'undefined';
    const sync = () => setVisible(inView && !document.hidden);
    const observer = inView ? null : new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      sync();
    });
    if (canvas.current) observer?.observe(canvas.current);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  useEffect(() => {
    if (!visible || error) return;
    let worker: Worker;
    try {
      worker = new Worker(new URL('../visual/visual.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      setError('The drawing engine is unavailable here.');
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: FrameInput | undefined;
    function stop() {
      clearTimeout(timer);
      submit.current = null;
      worker.terminate();
    }
    function fail(message: string) {
      stop();
      setError(message);
    }
    function send(input: FrameInput) {
      // At most one frame in flight. Discard intermediate slider events.
      if (timer !== undefined) { pending = input; return; }
      timer = setTimeout(() => fail('This frame took too long to draw.'), 4000);
      worker.postMessage(input);
    }
    submit.current = send;
    worker.onerror = () => fail('The drawing engine could not load.');
    worker.onmessage = ({ data }: MessageEvent<FrameResult>) => {
      clearTimeout(timer);
      timer = undefined;
      if ('error' in data) return fail(data.error || 'Invalid drawing code.');
      try {
        const ctx = canvas.current?.getContext('2d');
        if (!ctx) throw Error('Canvas is unavailable.');
        paint(ctx, data.frame.commands);
        setFrame(data.frame);
      } catch (err) {
        return fail(err instanceof Error ? err.message : 'The frame could not be drawn.');
      }
      if (pending) { send(pending); pending = undefined; }
    };
    return stop;
  }, [visible, error]);

  useEffect(() => {
    submit.current?.({
      source: artifact.source, t: time, values,
      ink: palette.text, muted: palette.secondary, accent: palette.accent,
    });
  }, [visible, artifact.source, palette, time, values]);

  const duration = frame?.duration ?? 0;
  useEffect(() => {
    if (!visible || !duration || !playing || error) return;
    let last = performance.now();
    let id: number;
    const tick = (now: number) => {
      const elapsed = (now - last) / 1000;
      if (elapsed >= 1 / 30) {
        last = now;
        setTime(t => Math.min(t + elapsed, duration));
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [duration, playing, visible, error]);

  useEffect(() => {
    if (duration && time >= duration) setPlaying(false);
  }, [time, duration]);

  function changeSlider(label: string, value: number) {
    const next = values.filter(([name]) => name !== label);
    next.push([label, value]);
    adjust(next.slice(-16));
  }

  function adjust(next: FrameInput['values']) {
    if (key) {
      adjustments.set(key, next);
      if (adjustments.size > 64) adjustments.delete(adjustments.keys().next().value!);
    }
    setValues(next);
  }

  if (error) return <div className="kw-engine-error" role="alert">
    <p>Couldn’t draw this visual. Edit the source to try again.</p>
    <p className="kw-engine-error-detail">{error}</p>
    {onRepair && <button type="button" className="kw-action-btn" onClick={() => onRepair(error)}>Repair with AI</button>}
  </div>;

  return <div className="kw-sim kw-visual">
    <canvas ref={canvas} aria-label={artifact.title} role="img" width="1280" height="720" />
    {!frame && <span role="status" className="kw-status-note">Preparing visual…</span>}
    {!!frame?.metrics.length && <div className="kw-visual-metrics">
      {frame.metrics.map(({ label, value }, i) => <span key={i}>{label} <strong>{value}</strong></span>)}
    </div>}
    {!!frame?.sliders.length && <div className="kw-sim-controls-grid">
      {frame.sliders.map(({ label, min, max, step, value }, i) =>
        <label key={i} className="kw-sim-control">
          <span>{label} <strong>{value}</strong></span>
          <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
            onChange={e => changeSlider(label, e.target.valueAsNumber)} />
        </label>)}
    </div>}
    {(duration > 0 || !!frame?.sliders.length) && <div className="kw-visual-playback">
      {duration > 0 && <>
        <button type="button" className="kw-mini-btn" aria-label={playing ? 'Pause' : 'Play'}
          onClick={() => { if (time >= duration) setTime(0); setPlaying(!playing); }}>
          {playing ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <input type="range" aria-label="Animation time" min={0} max={duration} step="any" value={time}
          onChange={e => { setPlaying(false); setTime(e.target.valueAsNumber); }} />
        <span>{time.toFixed(1)} / {duration.toFixed(1)} s</span>
      </>}
      <button type="button" className="kw-mini-btn" title="Reset" aria-label="Reset visual"
        onClick={() => { setTime(0); setPlaying(false); adjust([]); }}>
        <RotateCcw size={14} />
      </button>
    </div>}
  </div>;
}
