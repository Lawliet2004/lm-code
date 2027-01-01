import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { matchCommands, PALETTE_LIMIT, paletteCommands, type PaletteActions, type PaletteCommand, type PaletteState } from '../lib/paletteCommands';

/** The palette with every command of the app. The list is made here, so it loads with the palette. */
export function AppPalette({ open, onClose, state, actions }: { open: boolean; onClose: () => void; state: PaletteState; actions: PaletteActions }) {
  return <CommandPalette open={open} onClose={onClose} commands={paletteCommands(state, actions)} />;
}

export function CommandPalette({ open, onClose, commands }: { open: boolean; onClose: () => void; commands: PaletteCommand[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const matches = useMemo(() => matchCommands(commands, query), [commands, query]);
  const rows = matches.slice(0, PALETTE_LIMIT);
  // Only commands that can run take the keyboard. Unavailable ones stay
  // listed with the reason, so a person can see what would enable them.
  const runnable = rows.filter(command => !command.disabled);
  const selected = runnable.find(command => command.id === selectedId) ?? runnable[0];
  useEffect(() => { if (open) { setQuery(''); setSelectedId(undefined); dialog.current?.showModal?.(); } else dialog.current?.close?.(); }, [open]);
  useEffect(() => {
    if (open && selected) document.getElementById(`command-${selected.id}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, query, selected?.id]);
  function choose(command?: PaletteCommand) { if (command && !command.disabled) { onClose(); command.run(); } }
  function move(step: number) {
    if (!selected) return;
    setSelectedId(runnable[(runnable.indexOf(selected) + step + runnable.length) % runnable.length].id);
  }
  const status = !matches.length ? 'No matching commands.'
    : matches.length > rows.length ? `Showing ${rows.length} of ${matches.length}. Keep typing to narrow the list.`
    : !runnable.length ? 'None of these commands can run right now.' : '';
  return <dialog ref={dialog} className="command-palette" aria-label="Command palette" onCancel={onClose} onClose={onClose} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    {open && <div className="command-palette-content" onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); move(event.key === 'ArrowDown' ? 1 : -1); }
      if (event.key === 'Enter') { event.preventDefault(); choose(selected); }
    }}><label><Search size={18} /><input autoFocus role="combobox" aria-label="Search commands" aria-expanded={true} aria-controls="palette-results" aria-activedescendant={selected ? `command-${selected.id}` : undefined} value={query} placeholder="Search commands, threads, or projects…" onChange={event => { setQuery(event.target.value); setSelectedId(undefined); }} /></label>
      <div id="palette-results" role="listbox" aria-label="Commands">{rows.map(command => <div id={`command-${command.id}`} key={command.id} role="option" aria-selected={command === selected} aria-disabled={command.disabled ? true : undefined} onMouseMove={() => { if (!command.disabled && command !== selected) setSelectedId(command.id); }}>
        <button tabIndex={-1} disabled={Boolean(command.disabled)} onClick={() => choose(command)}>
          <span className="palette-item-label">{command.category && <span className="palette-item-category">{command.category}</span>}<span className="palette-item-name">{command.label}</span></span>
          {command.disabled ? <span className="palette-item-reason">{command.disabled}</span>
            : command.shortcut ? <kbd className="palette-item-shortcut">{command.shortcut}</kbd>
            : command.detail && <span className="palette-item-detail">{command.detail}</span>}
        </button></div>)}</div>
      {status && <p role="status">{status}</p>}
      <small>↑ ↓ Navigate · Enter Select · Esc Close</small>
    </div>}
  </dialog>;
}
