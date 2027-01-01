import { Minus, Plus } from 'lucide-react';
import { formatTime } from '../../lib/clock';
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import './ui.css';

export function Switch({ id, label, checked, onChange, disabled, describedBy }: {
  id?: string; label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; describedBy?: string;
}) {
  return <input id={id} type="checkbox" role="switch" className="switch" aria-label={label} aria-describedby={describedBy}
    checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />;
}

/** A number with a unit. Typing is saved on Enter or when leaving the field. */
export function NumberField({ id, label, value, onCommit, min = 0, max = 9999, step = 1, decimals = 0, unit, disabled }: {
  id?: string; label: string; value: number; onCommit: (value: number) => void;
  min?: number; max?: number; step?: number; decimals?: number; unit?: string | ((value: number) => string); disabled?: boolean;
}) {
  const [text, setText] = useState(String(value));
  const editing = useRef(false);
  const sent = useRef(value);
  useEffect(() => { sent.current = value; if (!editing.current) setText(String(value)); }, [value]);
  const scale = 10 ** decimals;
  const within = (next: number) => Math.min(max, Math.max(min, Math.round(next * scale) / scale));
  function commit(raw: string) {
    const next = Number.parseFloat(raw.replace(',', '.'));
    const saved = Number.isFinite(next) ? within(next) : value;
    setText(String(saved));
    if (saved !== value && saved !== sent.current) { sent.current = saved; onCommit(saved); }
  }
  const shownUnit = typeof unit === 'function' ? unit(value) : unit;
  return <span className="ui-number" data-disabled={disabled || undefined}>
    <button type="button" tabIndex={-1} aria-label={`Decrease ${label.toLowerCase()}`} disabled={disabled || value <= min} onClick={() => onCommit(within(value - step))}><Minus size={13} /></button>
    <input id={id} type="text" inputMode={decimals ? 'decimal' : 'numeric'} role="spinbutton" aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
      aria-valuetext={shownUnit ? `${value} ${shownUnit}` : undefined} value={text} disabled={disabled} size={Math.max(2, text.length)}
      onFocus={event => { editing.current = true; event.target.select(); }}
      onBlur={() => { editing.current = false; commit(text); }}
      onChange={event => setText(event.target.value.replace(decimals ? /[^\d.,]/g : /\D/g, ''))}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); commit(text); }
        else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); commit(String(within((Number(text) || value) + (event.key === 'ArrowUp' ? step : -step)))); }
        else if (event.key === 'Escape' && text !== String(value)) { event.preventDefault(); event.stopPropagation(); setText(String(value)); }
      }} />
    {shownUnit && <span className="ui-number-unit" aria-hidden="true">{shownUnit}</span>}
    <button type="button" tabIndex={-1} aria-label={`Increase ${label.toLowerCase()}`} disabled={disabled || value >= max} onClick={() => onCommit(within(value + step))}><Plus size={13} /></button>
  </span>;
}

/** Two to four short answers, side by side. */
export function Choice<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: readonly { value: T; label: string; title?: string }[]; onChange: (value: T) => void; disabled?: boolean;
}) {
  return <span className="ui-choice" role="radiogroup" aria-label={label}
    onKeyDown={event => {
      const step = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const next = (options.findIndex(option => option.value === value) + step + options.length) % options.length;
      onChange(options[next].value);
      event.currentTarget.querySelectorAll('button')[next]?.focus();
    }}>
    {options.map(option => <button key={option.value} type="button" role="radio" aria-checked={option.value === value} title={option.title}
      tabIndex={option.value === value ? 0 : -1} disabled={disabled} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </span>;
}

/** One line of text, saved on Enter or when leaving the field. What `onCommit` rejects with is shown below it. */
export function TextField({ id, label, value, onCommit, onDone, placeholder, disabled, mono, maxLength, prefix, suffix, wide, narrow, autoFocus }: {
  id?: string; label: string; value: string; onCommit: (value: string) => void | Promise<unknown>; placeholder?: string; disabled?: boolean;
  mono?: boolean; maxLength?: number; prefix?: string; suffix?: ReactNode; wide?: boolean; narrow?: boolean; autoFocus?: boolean;
  /** For a field that is only there while something is renamed. */
  onDone?: () => void;
}) {
  const [text, setText] = useState(value);
  const [error, setError] = useState('');
  const editing = useRef(false);
  /** Enter saves, and so does leaving the field right after it. */
  const sent = useRef<string | undefined>(undefined);
  const errorId = useId();
  // What was just saved may come back written another way, such as 18:00 for 6 pm.
  useEffect(() => { const saved = sent.current !== undefined; sent.current = undefined; if (saved || !editing.current) { setText(value); setError(''); } }, [value]);
  async function commit(raw: string) {
    const next = raw.trim();
    if (next === value) { setText(value); setError(''); return; }
    if (next === sent.current) return;
    sent.current = next;
    try { await onCommit(next); setError(''); }
    catch (reason) { sent.current = undefined; setError(reason instanceof Error ? reason.message : String(reason)); }
  }
  return <span className="ui-text" data-wide={wide || undefined} data-narrow={narrow || undefined}>
    <span className="ui-text-box" data-error={error ? true : undefined} data-disabled={disabled || undefined}>
      {prefix && <span className="ui-text-prefix" aria-hidden="true">{prefix}</span>}
      <input id={id} type="text" aria-label={id ? undefined : label} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
        className={mono ? 'is-mono' : undefined} value={text} placeholder={placeholder} disabled={disabled} maxLength={maxLength} autoComplete="off" spellCheck={false} autoFocus={autoFocus}
        onFocus={() => { editing.current = true; }} onChange={event => { setText(event.target.value); if (error) setError(''); }}
        onBlur={() => { editing.current = false; void commit(text); onDone?.(); }}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); void commit(text); onDone?.(); }
          else if (event.key === 'Escape' && (onDone || text !== value)) { event.preventDefault(); event.stopPropagation(); setText(value); setError(''); onDone?.(); }
        }} />
      {suffix}
    </span>
    {error && <span id={errorId} role="alert" className="ui-text-error">{error}</span>}
  </span>;
}

/** `9`, `9:30`, `21.15`, `930` and `9 pm` as `HH:MM`. Nothing when it is not a time. */
export function readTime(text: string): string | null {
  const found = /^(\d{1,2})(?:[:.h ]?(\d{2}))?\s*(?:([ap])\.?\s?m?\.?)?$/i.exec(text.trim());
  if (!found) return null;
  const half = found[3]?.toLowerCase();
  let hour = Number(found[1]);
  const minute = Number(found[2] ?? 0);
  if (minute > 59 || (half ? hour < 1 || hour > 12 : hour > 23)) return null;
  if (half) hour = (hour % 12) + (half === 'p' ? 12 : 0);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}
/** A time of day, written the way people write it and shown on the clock the user chose. */
export function TimeField({ id, label, value, onCommit, disabled }: { id?: string; label: string; value: string; onCommit: (value: string) => void; disabled?: boolean }) {
  const [hour, minute] = value.split(':').map(Number);
  return <TextField id={id} label={label} narrow disabled={disabled} maxLength={12} value={formatTime(new Date(2026, 0, 5, hour || 0, minute || 0))}
    onCommit={text => { const time = readTime(text); if (!time) throw new Error('Write a time such as 9:30.'); onCommit(time); }} />;
}

/** Several lines, saved when leaving the field. What `onCommit` rejects with is shown below it, and the text stays. */
export function TextArea({ id, label, value, onCommit, placeholder, disabled, maxLength, rows = 3, mono }: {
  id?: string; label: string; value: string; onCommit: (value: string) => void | Promise<unknown>; placeholder?: string; disabled?: boolean; maxLength?: number; rows?: number; mono?: boolean;
}) {
  const [text, setText] = useState(value);
  const [error, setError] = useState('');
  const editing = useRef(false);
  const errorId = useId();
  useEffect(() => { if (!editing.current) { setText(value); setError(''); } }, [value]);
  async function commit() {
    const next = text.trim();
    setText(next);
    if (next === value) { setError(''); return; }
    try { await onCommit(next); setError(''); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }
  // Always inside the same element: a frame that came and went would take the focus away while typing.
  return <span className="ui-area"><textarea id={id} className={`ui-textarea${mono ? ' is-mono' : ''}`} aria-label={id ? undefined : label} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
    value={text} placeholder={placeholder} disabled={disabled} maxLength={maxLength} rows={rows} style={{ '--rows': rows } as CSSProperties}
    spellCheck={!mono} onFocus={() => { editing.current = true; }} onChange={event => { setText(event.target.value); if (error) setError(''); }}
    onBlur={() => { editing.current = false; void commit(); }} />
    {error && <span id={errorId} role="alert" className="ui-text-error">{error}</span>}</span>;
}

/** A number that can be off, such as "after 30 days". `null` is off. */
export function OptionalNumber({ id, label, numberLabel, value, first, onChange, min = 1, max = 3650, unit, disabled }: {
  id?: string; label: string; numberLabel: string; value: number | null; first: number; onChange: (value: number | null) => void;
  min?: number; max?: number; unit?: string | ((value: number) => string); disabled?: boolean;
}) {
  return <span className="settings-pair">
    {value != null && <NumberField label={numberLabel} value={value} min={min} max={max} unit={unit} disabled={disabled} onCommit={onChange} />}
    <Switch id={id} label={label} checked={value != null} disabled={disabled} onChange={on => onChange(on ? first : null)} />
  </span>;
}
