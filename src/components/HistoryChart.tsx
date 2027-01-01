import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { formatTime } from '../lib/clock';
import './HistoryChart.css';

const WIDTH = 600, HEIGHT = 100;

/** 1, 2 or 5 times a power of ten, so the scale reads well and does not jump. */
export function niceCeiling(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map(step => step * power).find(step => step >= value) ?? value;
}

/** One measure over time, with the value under the pointer. Two measures get two charts. */
export function HistoryChart({ label, points, format, ceiling }: {
  label: string; points: { at: number; value: number }[]; format: (value: number) => string;
  /** The top of the scale for the highest value. */
  ceiling: (highest: number) => number;
}) {
  const [active, setActive] = useState<number | null>(null);
  const gradient = useId();
  const { line, area, top, x, y } = useMemo(() => {
    const first = points[0]?.at ?? 0, span = Math.max(1, (points[points.length - 1]?.at ?? 0) - first);
    const top = ceiling(points.reduce((highest, point) => Math.max(highest, point.value), 0));
    const x = (index: number) => points.length < 2 ? 1 : (points[index].at - first) / span;
    const y = (index: number) => 1 - Math.min(1, points[index].value / top);
    const line = points.map((_, index) => `${index ? 'L' : 'M'}${(x(index) * WIDTH).toFixed(1)} ${(y(index) * HEIGHT).toFixed(1)}`).join('');
    return { line, area: `${line}V${HEIGHT}H0Z`, top, x, y };
  }, [points, ceiling]);
  if (!points.length) return null;
  const last = points.length - 1;
  const highest = points.reduce((best, point) => Math.max(best, point.value), 0);
  const shown = active === null ? null : Math.min(active, last);

  function point(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const at = (event.clientX - box.left) / Math.max(1, box.width);
    let best = 0;
    for (let index = 1; index <= last; index++) if (Math.abs(x(index) - at) < Math.abs(x(best) - at)) best = index;
    setActive(best);
  }
  function keys(event: KeyboardEvent) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    setActive(event.key === 'Home' ? 0 : event.key === 'End' ? last : Math.min(last, Math.max(0, (shown ?? last) + step)));
  }
  return <figure className="history-chart">
    <figcaption><span>{label}</span><strong>{format(points[last].value)}</strong></figcaption>
    <div className="history-plot" role="img" tabIndex={0} aria-label={`${label} over time. Now ${format(points[last].value)}, highest ${format(highest)}.`}
      onPointerMove={point} onPointerLeave={() => setActive(null)} onKeyDown={keys} onBlur={() => setActive(null)}>
      <span className="history-top" aria-hidden="true">{format(top)}</span>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1"><stop offset="0" className="history-shade" /><stop offset="1" className="history-shade is-end" /></linearGradient></defs>
        <path d={area} fill={`url(#${gradient})`} />
        <path d={line} className="history-line" />
      </svg>
      {shown !== null && <>
        <span className="history-cross" style={{ left: `${x(shown) * 100}%` }} />
        <span className="history-dot" style={{ left: `${x(shown) * 100}%`, top: `${y(shown) * 100}%` }} />
        <span className="history-tip" data-side={x(shown) > .6 ? 'left' : undefined} style={{ left: `${x(shown) * 100}%` }} role="status">
          <strong>{format(points[shown].value)}</strong> {formatTime(points[shown].at, true)}</span>
      </>}
    </div>
  </figure>;
}
