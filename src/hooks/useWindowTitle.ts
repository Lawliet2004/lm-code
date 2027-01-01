import { useEffect, useRef } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';

const APP = 'LM Code';

/** Puts the thread and its state first in the window title, for people who hear it when they switch windows. */
export function useWindowTitle(enabled: boolean, native: boolean, thread: string | undefined, state: string | undefined) {
  const title = enabled ? [state, thread, APP].filter(Boolean).join(' · ') : APP;
  // Without the setting the window keeps the title it was opened with.
  const changed = useRef(false);
  useEffect(() => {
    if (!enabled && !changed.current) return;
    changed.current = enabled;
    document.title = title;
    if (native) void getCurrentWindow().setTitle(title).catch(() => { /* The title in the page still changed. */ });
  }, [title, native, enabled]);
}
