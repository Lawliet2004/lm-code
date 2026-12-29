import { useState } from 'react';
import { ArrowLeft, CalendarDays, Clock3, Moon, Sunrise } from 'lucide-react';
import { morningAfter } from '../lib/settledThreads';

export function SnoozeOptions({ onPick, onBack }: {
  onPick: (until: number | null) => void;
  onBack: () => void;
}) {
  const [custom, setCustom] = useState('');
  const [error, setError] = useState('');
  return <div className="thread-snooze-options">
    <button type="button" role="menuitem" onClick={onBack}><ArrowLeft size={14} />Back</button>
    <button type="button" role="menuitem" autoFocus onClick={() => onPick(Date.now() + 3_600_000)}>
      <Clock3 size={14} />In one hour
    </button>
    <button type="button" role="menuitem" onClick={() => onPick(morningAfter(Date.now(), 1))}>
      <Sunrise size={14} />Tomorrow at 9 AM
    </button>
    <button type="button" role="menuitem" onClick={() => onPick(morningAfter(Date.now(), 7))}>
      <CalendarDays size={14} />In a week at 9 AM
    </button>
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
