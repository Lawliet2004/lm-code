import { Globe } from 'lucide-react';
import { useId, useRef, useState, type RefObject } from 'react';
import { forget, suggestions, type Visited } from '../lib/browserHistory';
import { useBrowserSettings } from '../lib/browserSettings';
import { Popover } from './ui/Popover';

/** Where a page is, and where to go next. Pages that were open come up while typing. */
export function BrowserAddress({ inputRef, value, disabled, onChange, onGo }: { inputRef: RefObject<HTMLInputElement | null>; value: string; disabled: boolean; onChange: (value: string) => void; onGo: (value?: string) => void }) {
  const { suggest } = useBrowserSettings();
  const [list, setList] = useState<Visited[]>([]);
  const [chosen, setChosen] = useState(-1);
  const box = useRef<HTMLFormElement>(null), id = useId();
  const close = () => { setList([]); setChosen(-1); };
  const look = (text: string) => { setChosen(-1); setList(suggest && text.trim() ? suggestions(text) : []); };
  const go = (url?: string) => { close(); if (url) onChange(url); onGo(url); };
  return <form ref={box} className="browser-address-form" onSubmit={event => { event.preventDefault(); go(list[chosen]?.url); }}>
    <input ref={inputRef} aria-label="Address" placeholder="Search or enter URL" value={value} disabled={disabled} required spellCheck={false} autoComplete="off"
      role="combobox" aria-expanded={list.length > 0} aria-controls={list.length ? id : undefined} aria-autocomplete="list" aria-activedescendant={chosen >= 0 ? `${id}-${chosen}` : undefined}
      onFocus={event => event.target.select()} onBlur={close}
      onChange={event => { onChange(event.target.value); look(event.target.value); }}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!list.length) { setList(suggest ? suggestions(event.key === 'ArrowDown' ? '' : value) : []); return; }
          const step = event.key === 'ArrowDown' ? 1 : -1;
          setChosen((chosen + 1 + step + list.length + 1) % (list.length + 1) - 1);
        } else if (event.key === 'Delete' && event.shiftKey && list[chosen]) {
          event.preventDefault();
          forget(list[chosen].url); setList(list.filter((_, index) => index !== chosen)); setChosen(-1);
        } else if (event.key === 'Escape' && list.length) { event.preventDefault(); event.stopPropagation(); close(); }
      }} />
    <Popover open={list.length > 0} onClose={close} anchor={box} id={id} role="listbox" label="Pages you had open" className="browser-suggestions" matchWidth keepFocus>
      {list.map((entry, index) => <div key={entry.url} id={`${id}-${index}`} role="option" aria-selected={index === chosen} title={entry.url} onPointerEnter={() => setChosen(index)}
        onPointerDown={event => { event.preventDefault(); go(entry.url); }}><Globe size={13} aria-hidden="true" /><span>{entry.title || entry.url.replace(/^https?:\/\//, '')}</span><small>{entry.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</small></div>)}
    </Popover>
  </form>;
}
