import { Hourglass } from 'lucide-react';
import { formatSoon } from '../lib/clock';
import './UsedUpNote.css';

export interface AccountRest {
  /** The account without usage left, and when it comes back. */
  name: string;
  until: number;
  /** Already chosen for this thread because of that. */
  instead?: string;
  action?: { label: string; run: () => void };
}

/** Says before sending that an account cannot answer now, and what to do about it. */
export function UsedUpNote({ rest }: { rest: AccountRest }) {
  return <div className="used-up-note" role="status">
    <Hourglass size={13} aria-hidden="true" />
    <span>{rest.name} has no usage left until {formatSoon(rest.until)}.{rest.instead && ` This thread starts with ${rest.instead}.`}</span>
    {rest.action && <button type="button" onClick={rest.action.run}>{rest.action.label}</button>}
  </div>;
}
