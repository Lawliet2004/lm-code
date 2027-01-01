import { useState } from 'react';
import { ArrowLeft, CalendarDays, Clock3, Moon, Sunrise } from 'lucide-react';
import { snoozeLabel, snoozeUntil, useSnoozes, type Snooze } from '../lib/snooze';

const ICONS = { after: Clock3, time: Clock3, days: Sunrise, weekday: CalendarDays } satisfies Record<Snooze['kind'], typeof Clock3>;

export function SnoozeOptions({ onPick, onBack }: {
  onPick: (until: number | null) => void;
  onBack: () => void;
}) {
  const choices = useSnoozes();
  const [custom, setCustom] = useState('');
  const [error, setError] = useState('');
  return <div className="thread-snooze-options">
    <button type="button" role="menuitem" autoFocus={!choices.length} onClick={onBack}><ArrowLeft size={14} />Back</button>
    {choices.map((choice, index) => {
      const Icon = choice.kind === 'days' && choice.days > 1 ? CalendarDays : ICONS[choice.kind];
      return <button key={index} type="button" role="menuitem" autoFocus={index === 0} onClick={() => onPick(snoozeUntil(choice, Date.now()))}>
        <Icon size={14} />{snoozeLabel(choice)}
      </button>;
    })}
    <button type="button" role="menuitem" onClick={() => onPick(null)}>
      <Moon size={14} />Indefinitely
    </button>
    <form onSubmit={event => {
      event.preventDefault();
      const time = new Date(custom).getTime();
      if (!Number.isFinite(time) || time <= Date.now()) return setError('Choose a future time.');
      onPick(time);
    }}>
      <label>Custom time
        <input type="datetime-local" value={custom} onChange={event => {
          setError('');
          setCustom(event.target.value);
        }} />
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={!custom}>Snooze until then</button>
    </form>
  </div>;
}
