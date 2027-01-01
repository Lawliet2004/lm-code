import { Plus, Trash2 } from 'lucide-react';
import { DEFAULT_SNOOZES, MAX_SNOOZES, saveSnoozes, snoozeLabel, useSnoozes, WEEKDAYS, type Snooze } from '../lib/snooze';
import { SettingsRow, SettingsSection } from '../settings/ui';
import { NumberField, TimeField } from './ui/Fields';
import { Select } from './ui/Select';

const KINDS = [
  { value: 'after', label: 'After some time' }, { value: 'time', label: 'At a time of day', hint: 'Today, or tomorrow once it has passed' },
  { value: 'days', label: 'Some days later' }, { value: 'weekday', label: 'On a weekday' },
] as const satisfies readonly { value: Snooze['kind']; label: string; hint?: string }[];
const DAYS = WEEKDAYS.map((label, index) => ({ value: String(index), label }));
const UNITS = [{ value: '1', label: 'minutes' }, { value: '60', label: 'hours' }, { value: '1440', label: 'days' }] as const;
type Unit = (typeof UNITS)[number]['value'];

function made(kind: Snooze['kind'], time: string): Snooze {
  return kind === 'after' ? { kind, minutes: 120 } : kind === 'time' ? { kind, time } : kind === 'days' ? { kind, days: 2, time } : { kind, weekday: 1, time };
}

/** What the snooze menu of a thread offers. */
export function SnoozeSettings() {
  const choices = useSnoozes();
  const save = (at: number, next: Snooze) => saveSnoozes(choices.map((choice, index) => (index === at ? next : choice)));
  const usual = JSON.stringify(choices) === JSON.stringify(DEFAULT_SNOOZES);
  return <SettingsSection title="Snoozing" description="What the snooze menu of a thread offers. Indefinitely and a time of your own are always there."
    action={<span className="settings-pair">{!usual && <button type="button" className="text-button" onClick={() => saveSnoozes(null)}>Use the defaults</button>}
      <button type="button" className="secondary" disabled={choices.length >= MAX_SNOOZES} onClick={() => saveSnoozes([...choices, made('after', '09:00')])}><Plus size={14} aria-hidden="true" /> Add choice</button></span>}>
    {!choices.length && <p className="settings-foot">The menu only offers Indefinitely and a time of your own.</p>}
    {choices.map((choice, index) => {
      const name = snoozeLabel(choice), time = choice.kind === 'after' ? '09:00' : choice.time;
      const unit: Unit = choice.kind !== 'after' || choice.minutes % 60 ? '1' : choice.minutes % 1440 ? '60' : '1440';
      return <SettingsRow key={index} title={name} control={<span className="settings-pair">
        <Select label={`Kind of ${name}`} value={choice.kind} options={KINDS} onChange={kind => save(index, made(kind, time))} />
        {choice.kind === 'after' && <><NumberField label={`Length of ${name}`} value={choice.minutes / Number(unit)} min={1} max={unit === '1440' ? 90 : 999} onCommit={value => save(index, { kind: 'after', minutes: value * Number(unit) })} />
          <Select label={`Unit of ${name}`} value={unit} options={UNITS} onChange={next => save(index, { kind: 'after', minutes: Math.min(90, choice.minutes / Number(unit)) * Number(next) })} /></>}
        {choice.kind === 'days' && <NumberField label={`Days of ${name}`} value={choice.days} min={1} max={365} unit={value => (value === 1 ? 'day' : 'days')} onCommit={days => save(index, { ...choice, days })} />}
        {choice.kind === 'weekday' && <Select label={`Weekday of ${name}`} value={String(choice.weekday)} options={DAYS} onChange={weekday => save(index, { ...choice, weekday: Number(weekday) })} />}
        {choice.kind !== 'after' && <TimeField label={`Time of ${name}`} value={choice.time} onCommit={next => save(index, { ...choice, time: next })} />}
        <button type="button" className="icon-button" aria-label={`Remove ${name}`} title="Remove" onClick={() => saveSnoozes(choices.filter((_, other) => other !== index))}><Trash2 size={14} /></button></span>} />;
    })}
  </SettingsSection>;
}
