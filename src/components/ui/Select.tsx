import { Check, ChevronDown, Search } from 'lucide-react';
import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Popover } from './Popover';
import './ui.css';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  /** A second line in the open list. */
  hint?: string;
  icon?: ReactNode;
  group?: string;
  disabled?: boolean;
}

interface Props<T extends string> {
  label: string;
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  id?: string;
  disabled?: boolean;
  /** Shown when no option has the current value. */
  placeholder?: string;
  className?: string;
  align?: 'start' | 'end';
  /** The ID of the text that explains this list. */
  describedBy?: string;
  /** Adds a filter field, for long lists. */
  searchable?: boolean;
  empty?: string;
}

const TYPE_AHEAD_MS = 700;

/** A list of answers that follows the app's theme. The system's own menus do not. */
export function Select<T extends string>({ label, value, options, onChange, id, disabled, placeholder = 'Choose', className = '', align = 'end', searchable, describedBy, empty = 'Nothing to choose from' }: Props<T>) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [query, setQuery] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const listId = useId();
  const selected = options.find(option => option.value === value);

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return options;
    return options.filter(option => words.every(word => `${option.label} ${option.hint ?? ''} ${option.group ?? ''}`.toLowerCase().includes(word)));
  }, [options, query]);

  useEffect(() => {
    if (open) list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]);

  function show() {
    if (disabled) return;
    setQuery('');
    setActive(Math.max(0, options.findIndex(option => option.value === value)));
    setOpen(true);
  }
  function close(focus = true) {
    setOpen(false);
    if (focus) trigger.current?.focus({ preventScroll: true });
  }
  function pick(option: SelectOption<T> | undefined) {
    if (!option || option.disabled) return;
    close();
    if (option.value !== value) onChange(option.value);
  }
  function move(step: number, from = active) {
    for (let index = from + step; index >= 0 && index < shown.length; index += step) {
      if (!shown[index].disabled) { setActive(index); return; }
    }
  }
  function typeAhead(key: string) {
    const now = Date.now();
    typed.current = { text: (now - typed.current.at < TYPE_AHEAD_MS ? typed.current.text : '') + key.toLowerCase(), at: now };
    const start = typed.current.text.length > 1 ? Math.max(active, 0) : active + 1;
    for (let step = 0; step < shown.length; step++) {
      const index = (start + step) % shown.length;
      if (!shown[index].disabled && shown[index].label.toLowerCase().startsWith(typed.current.text)) { setActive(index); return; }
    }
  }
  function keys(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey) return;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) { event.preventDefault(); show(); }
      return;
    }
    if (event.key === 'ArrowDown') move(1);
    else if (event.key === 'ArrowUp') move(-1, active < 0 ? shown.length : active);
    else if (event.key === 'Home' && !searchable) move(1, -1);
    else if (event.key === 'End' && !searchable) move(-1, shown.length);
    else if (event.key === 'Enter' || (event.key === ' ' && !searchable)) pick(shown[active]);
    else if (event.key === 'Tab') { close(false); return; }
    else if (!searchable && event.key.length === 1) typeAhead(event.key);
    else return;
    event.preventDefault();
  }

  let group: string | undefined;
  return <>
    <button ref={trigger} id={id} type="button" role="combobox" className={`ui-select ${className}`} disabled={disabled}
      aria-label={label} aria-describedby={describedBy} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
      aria-activedescendant={open && !searchable && active >= 0 ? `${listId}-${active}` : undefined}
      onClick={() => (open ? close() : show())} onKeyDown={keys}>
      {selected?.icon && <span className="ui-select-icon" aria-hidden="true">{selected.icon}</span>}
      <span className="ui-select-value" data-empty={!selected || undefined}>{selected?.label ?? placeholder}</span>
      <ChevronDown size={14} aria-hidden="true" />
    </button>
    <Popover open={open} onClose={() => close()} anchor={trigger} align={align} matchWidth keepFocus={!searchable} className="ui-select-list">
      {searchable && <div className="ui-select-search"><Search size={13} aria-hidden="true" />
        <input data-autofocus type="text" role="combobox" aria-label={`Filter ${label.toLowerCase()}`} aria-expanded="true" aria-controls={listId}
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined} placeholder="Filter" value={query}
          onChange={event => { setQuery(event.target.value); setActive(0); }} onKeyDown={keys} /></div>}
      <div ref={list} id={listId} role="listbox" aria-label={label}>
        {shown.map((option, index) => {
          const heading = option.group !== group ? option.group : undefined;
          group = option.group;
          return <Fragment key={option.value}>
            {heading && <div className="ui-select-group" role="presentation">{heading}</div>}
            <div id={`${listId}-${index}`} data-index={index} role="option" aria-selected={option.value === value} aria-disabled={option.disabled || undefined}
              className="ui-option" data-active={index === active || undefined}
              // The trigger keeps the focus, so a click must not take it.
              onMouseDown={event => event.preventDefault()} onMouseMove={() => { if (active !== index) setActive(index); }} onClick={() => pick(option)}>
              {option.icon && <span className="ui-select-icon" aria-hidden="true">{option.icon}</span>}
              <span className="ui-option-text"><span>{option.label}</span>{option.hint && <small>{option.hint}</small>}</span>
              {option.value === value && <Check size={14} aria-hidden="true" />}
            </div>
          </Fragment>;
        })}
        {!shown.length && <p className="ui-select-none" role="status">{query ? `Nothing matches “${query.trim()}”` : empty}</p>}
      </div>
    </Popover>
  </>;
}
