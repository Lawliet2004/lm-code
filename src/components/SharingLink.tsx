import { Copy } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { SharingState } from '../lib/api';
import { qrCode, qrPath } from '../lib/qr';
import { Select } from './ui/Select';
import './SharingSettings.css';

export const KINDS = { https: 'Tailscale with HTTPS, encrypted', tailscale: 'Tailscale, encrypted', network: 'Your network, not encrypted', here: 'Only on this computer' } as const;

/** Dark on light in every theme, because cameras need it. */
export function Code({ text, label }: { text: string; label: string }) {
  const code = useMemo(() => qrCode(text), [text]);
  const size = code.length + 8;
  return <svg viewBox={`-4 -4 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges"><rect x="-4" y="-4" width={size} height={size} className="qr-light" /><path d={qrPath(code)} className="qr-dark" /></svg>;
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="icon-button" aria-label={label} title={done ? 'Copied' : 'Copy'} onClick={() => void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1600); }, () => {})}><Copy size={14} color={done ? 'var(--accent)' : undefined} /></button>;
}

/** A pairing link with its code, for as long as it can be used. */
export function SharingLink({ invite, state, onOver, onCancel }: { invite: { code: string; until: number }; state: SharingState; onOver: () => void; onCancel: () => void }) {
  const others = state.addresses.filter(address => address.kind !== 'here');
  const [picked, setPicked] = useState<string>();
  const address = state.addresses.find(item => item.url === picked) ?? others.find(item => item.kind === 'https') ?? others.find(item => item.kind === 'network') ?? others[0] ?? state.addresses[0];
  const link = `${address.url}/#${invite.code}`;
  const [left, setLeft] = useState(() => invite.until - Date.now());
  useEffect(() => {
    const timer = setInterval(() => { const next = invite.until - Date.now(); setLeft(next); if (next <= 0) onOver(); }, 1000);
    return () => clearInterval(timer);
  }, [invite.until, onOver]);
  return <div className="sharing-link">
    <Code text={link} label="QR code of the pairing link" />
    <div><strong>Scan this, or open the link</strong>
      <p>It works once, for {Math.max(1, Math.ceil(left / 60_000))} more {left > 60_000 ? 'minutes' : 'minute'}. Whoever opens it first gets in, so do not send it to a group.</p>
      <div className="sharing-copy"><input type="text" readOnly aria-label="Pairing link" value={link} onFocus={event => event.target.select()} /><CopyButton text={link} label="Copy the link" /></div>
      {state.addresses.length > 1 && <label>Through <Select label="Address of the link" align="start" value={address.url} options={state.addresses.map(item => ({ value: item.url, label: item.url.replace(/^https?:\/\//, ''), hint: KINDS[item.kind] }))} onChange={setPicked} /></label>}
      <button type="button" className="text-button" onClick={onCancel}>Cancel the link</button></div>
  </div>;
}
