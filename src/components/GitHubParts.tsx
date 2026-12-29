import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CheckCircle2, CircleDashed, RefreshCw, XCircle } from 'lucide-react';
import { formatRelativeTime } from '../lib/relativeTime';
import type { GitHubListItem, GitIssueLabel } from '../lib/types';

const TONES = ['command', 'web', 'read', 'edit', 'reasoning', 'tool'];

/** Initials on a steady colour. The app never loads images from the network. */
export function Avatar({ login, size = 20 }: { login?: string | null; size?: number }) {
  const name = login || 'ghost';
  let sum = 0;
  for (const char of name) sum = (sum * 31 + char.charCodeAt(0)) >>> 0;
  return <span className="gh-avatar" data-tone={TONES[sum % TONES.length]} style={{ width: size, height: size, fontSize: Math.round(size * .42) }} aria-hidden="true">
    {name.replace(/^app\//, '').slice(0, 2).toUpperCase()}
  </span>;
}

export function Label({ label, children }: { label: GitIssueLabel; children?: ReactNode }) {
  const color = /^[0-9a-f]{6}$/i.test(label.color ?? '') ? `#${label.color}` : undefined;
  return <span className="gh-label" data-colored={!!color} title={label.description || undefined}
    style={color ? { '--label': color } as CSSProperties : undefined}>{label.name}{children}</span>;
}

const CHECKS = {
  SUCCESS: { icon: CheckCircle2, tone: 'passed', text: 'Checks passed' },
  FAILURE: { icon: XCircle, tone: 'failed', text: 'Checks failed' },
  ERROR: { icon: XCircle, tone: 'failed', text: 'Checks failed' },
  PENDING: { icon: CircleDashed, tone: 'pending', text: 'Checks running' },
  EXPECTED: { icon: CircleDashed, tone: 'pending', text: 'Checks waiting' },
} as const;
export function CheckMark({ state }: { state: GitHubListItem['checks'] }) {
  const check = state && CHECKS[state];
  if (!check) return null;
  return <span className="gh-check" data-check={check.tone} role="img" aria-label={check.text} title={check.text}><check.icon size={14} /></span>;
}

/** "Synced just now", with a button that syncs again. */
export function SyncStatus({ at, busy, failed, onSync, label = 'Refresh' }: { at?: number; busy: boolean; failed?: boolean; onSync: () => void; label?: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick(n => n + 1), 20_000);
    return () => clearInterval(timer);
  }, []);
  const age = at ? Date.now() - at : 0;
  const text = busy ? 'Syncing…' : failed ? 'Sync failed' : !at ? '' : age < 45_000 ? 'Synced just now' : `Synced ${formatRelativeTime(at)}`;
  return <button type="button" className="gh-sync" data-busy={busy} data-failed={!!failed} aria-label={label} title="Updates by itself. Select to sync now." disabled={busy} onClick={onSync}>
    <RefreshCw size={13} aria-hidden="true" /><span>{text}</span>
  </button>;
}

/** A button that opens a small list of toggles. */
export function PickMenu({ label, icon, options, selected, disabled, empty, onOpen, onToggle }: {
  label: string; icon: ReactNode; options?: { value: string; node: ReactNode }[]; selected: string[]; disabled?: boolean;
  empty: string; onOpen: () => void; onToggle: (value: string, on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  const shown = options?.filter(option => option.value.toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="gh-pick" ref={root} onKeyDown={event => {
    // Escape closes this menu, not the Settings window behind it.
    if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
  }}>
    <button ref={trigger} type="button" className="gh-ghost" aria-label={label} title={label} aria-expanded={open} disabled={disabled}
      onClick={() => { if (!open) { onOpen(); setQuery(''); } setOpen(!open); }}>{icon}</button>
    {open && <div className="gh-menu" role="group" aria-label={label}>
      {(options?.length ?? 0) > 8 && <input type="search" autoFocus aria-label={`Search: ${label}`} placeholder="Search" value={query} onChange={event => setQuery(event.target.value)} />}
      {!options ? <p>Loading…</p> : !shown?.length ? <p>{options.length ? 'No matches.' : empty}</p>
        : shown.map(option => <label key={option.value}>
          <input type="checkbox" checked={selected.includes(option.value)} disabled={disabled} onChange={event => onToggle(option.value, event.target.checked)} />
          {option.node}
        </label>)}
    </div>}
  </div>;
}
