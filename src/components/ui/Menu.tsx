import { Ellipsis } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { menuKeys, Popover } from './Popover';

export interface MenuItem { label: string; icon?: ReactNode; onPick: () => void; danger?: boolean; disabled?: boolean; /** Why it cannot be used, or what it does. */ title?: string }

/** The three dots at the end of a row. `null` draws a line. */
export function MoreMenu({ label, items, disabled }: { label: string; items: (MenuItem | null | false | undefined)[]; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const shown = items.filter(item => item !== false && item !== undefined) as (MenuItem | null)[];
  return <>
    <button ref={trigger} type="button" className="icon-button" aria-label={label} title="More" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}><Ellipsis size={16} /></button>
    <Popover open={open} onClose={() => setOpen(false)} anchor={trigger} align="end" role="menu" label={label} className="ui-menu" onKeyDown={menuKeys}>
      {shown.map((item, index) => (item ? <button key={item.label} type="button" role="menuitem" className={item.danger ? 'is-danger' : undefined} disabled={item.disabled} title={item.title}
        onClick={() => { setOpen(false); item.onPick(); }}>{item.icon}{item.label}</button> : <hr key={`line-${index}`} />))}
    </Popover>
  </>;
}
