import type { Ref } from 'react';
import { createPortal } from 'react-dom';
import { useOverrides, withShortcut } from '../lib/keybindings';

/** Opens the thread details. It is there from the start, the panel only once it was opened. */
export function ThreadDetailsToggle({ open, onToggle, host, ref }: {
  open: boolean; onToggle: () => void;
  /** Where the button goes. Without one it stays here, and `null` waits for it. */
  host?: HTMLElement | null; ref?: Ref<HTMLButtonElement>;
}) {
  const overrides = useOverrides();
  const button = <button ref={ref} type="button" className={host !== undefined ? 'icon-button menubar-panel-toggle' : 'icon-button'}
    title={withShortcut('Toggle thread details', 'details.toggle', overrides)} aria-label="Toggle thread details" aria-expanded={open} aria-controls="thread-details-panel" onClick={onToggle}>
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <rect x="2" y="2" width="12" height="12" rx="2" />
      <line x1="5" y1="5.5" x2="11" y2="5.5" />
      <line x1="5" y1="8" x2="11" y2="8" />
      <line x1="5" y1="10.5" x2="9" y2="10.5" />
    </svg>
  </button>;
  return host === undefined ? button : host && createPortal(button, host);
}
