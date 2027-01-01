import { useEffect, useState } from 'react';
import { isMac } from '../lib/keybindings';

const HOLD_MS = 450;

/** True while Ctrl, or ⌘ on a Mac, is held down on its own for a moment. */
export function useHeldModifier(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const name = isMac ? 'Meta' : 'Control';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => { clearTimeout(timer); timer = undefined; setHeld(false); };
    const down = (event: KeyboardEvent) => {
      if (event.key !== name) { stop(); return; }
      if (!event.repeat && !timer) timer = setTimeout(() => setHeld(true), HOLD_MS);
    };
    const up = (event: KeyboardEvent) => { if (event.key === name) stop(); };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', stop);
    return () => {
      stop();
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', stop);
    };
  }, []);
  return held;
}
