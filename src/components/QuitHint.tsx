import { useEffect, useRef, useState } from 'react';
import { labelFor } from '../lib/keybindings';
import './QuitHint.css';

export const HOLD_MS = 900;
const AGAIN_MS = 2500;

/** Keeps a slip of the finger from closing the app. `presses` counts the key presses so far. */
export function QuitHint({ mode, presses, onQuit, onClose }: { mode: 'hold' | 'twice'; presses: number; onQuit: () => void; onClose: () => void }) {
  const [held, setHeld] = useState(true);
  const act = useRef({ onQuit, onClose });
  act.current = { onQuit, onClose };
  useEffect(() => {
    if (mode === 'twice') {
      if (presses > 1) { act.current.onQuit(); return; }
      const timer = setTimeout(() => act.current.onClose(), AGAIN_MS);
      return () => clearTimeout(timer);
    }
    setHeld(true);
    let leave: ReturnType<typeof setTimeout> | undefined;
    const quit = setTimeout(() => { stop(); act.current.onQuit(); }, HOLD_MS);
    const release = () => { stop(); setHeld(false); leave = setTimeout(() => act.current.onClose(), 1400); };
    const stop = () => { clearTimeout(quit); window.removeEventListener('keyup', release, true); window.removeEventListener('blur', release); };
    window.addEventListener('keyup', release, true);
    window.addEventListener('blur', release);
    return () => { stop(); clearTimeout(leave); };
  }, [mode, presses]);
  const keys = labelFor('app.quit');
  return <div className="quit-hint" role="status" data-held={mode === 'hold' && held || undefined}>
    {mode === 'twice' ? <>Press <kbd>{keys}</kbd> again to quit</> : <>Hold <kbd>{keys}</kbd> to quit</>}
  </div>;
}
