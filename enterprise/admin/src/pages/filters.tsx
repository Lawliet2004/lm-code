import { useState } from 'react';
import { OptionSelect } from '../../../../src/components/ui/OptionSelect';

export interface Range { from: string; to: string }
const day = (offset: number) => { const date = new Date(); date.setDate(date.getDate() + offset); return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };

/** Whole days in the viewer's time zone. The end day is included. */
export function useRange(days: number) {
  const [range, setRange] = useState<Range>(() => ({ from: day(1 - days), to: day(0) }));
  const at = (text: string, plus: number) => { if (!text) return ''; const date = new Date(`${text}T00:00:00`); date.setDate(date.getDate() + plus); return date.toISOString(); };
  return { range, setRange, params: { from: at(range.from, 0), to: at(range.to, 1) } };
}

export function RangeFields({ range, onChange }: { range: Range; onChange: (range: Range) => void }) {
  return (
    <>
      <label>From<input type="date" value={range.from} max={range.to} onChange={event => onChange({ ...range, from: event.target.value })} /></label>
      <label>To<input type="date" value={range.to} min={range.from} onChange={event => onChange({ ...range, to: event.target.value })} /></label>
    </>
  );
}

export function Pick({ label, value, options, all, onChange }: { label: string; value: string; options: { value: string; label: string }[]; all?: string; onChange: (value: string) => void }) {
  return <label>{label}<OptionSelect label={label} value={value} onChange={onChange}>{all && <option value="">{all}</option>}{options.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</OptionSelect></label>;
}
