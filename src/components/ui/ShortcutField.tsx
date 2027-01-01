import { useEffect, useRef } from 'react';
import { recordShortcut, shortcutLabel, shortcutParts } from '../../lib/keybindings';
import './ui.css';

/** Press the keys instead of typing their names. Tab still leaves the field. */
export function ShortcutField({ id, value, onChange, onEnter, label = 'Press the new shortcut', hint = 'Press the keys you want', autoFocus, small }: {
  id?: string; value: string; onChange: (key: string) => void;
  /** Enter on its own confirms once there is something to confirm. */
  onEnter?: () => void; label?: string; hint?: string; autoFocus?: boolean; small?: boolean;
}) {
  const field = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (autoFocus) field.current?.focus(); }, [autoFocus]);
  return <button ref={field} id={id} type="button" className="ui-record" data-small={small || undefined} data-recording-shortcut="" data-autofocus={autoFocus ? '' : undefined}
    aria-label={value ? `${label}. Now ${shortcutLabel(value)}` : label}
    onKeyDown={event => {
      const plain = !event.ctrlKey && !event.altKey && !event.metaKey;
      if (event.key === 'Tab' && plain) return;
      if (event.key === 'Enter' && plain && !event.shiftKey && onEnter) { event.preventDefault(); onEnter(); return; }
      if (small && (event.key === 'Backspace' || event.key === 'Delete' || event.key === 'Escape') && plain) {
        // Escape belongs to the form around a small field.
        if (event.key === 'Escape') return;
        event.preventDefault(); onChange(''); return;
      }
      event.preventDefault();
      event.stopPropagation();
      const pressed = recordShortcut(event.nativeEvent);
      if (pressed) onChange(pressed);
    }}>
    {value ? <span className="ui-keys">{shortcutParts(value).map((part, index) => <kbd key={index}>{part}</kbd>)}</span> : <span className="ui-record-hint">{hint}</span>}
  </button>;
}
