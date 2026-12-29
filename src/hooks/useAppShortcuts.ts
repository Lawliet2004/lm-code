import { useEffect, useRef } from 'react';

interface AppShortcuts {
  openPalette: () => void;
  openSettings: () => void;
  toggleVoice: () => void;
  toggleDetails: () => void;
  search: () => void;
  newThread: () => void;
  toggleSidebar: () => void;
  openWorkspace: () => void;
}

/** Shortcuts of the whole window. The terminal keeps the keys that shells use. */
export function useAppShortcuts(actions: AppShortcuts) {
  const latest = useRef(actions);
  latest.current = actions;
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      const command = event.ctrlKey || event.metaKey;
      const run = (action: () => void) => { event.preventDefault(); action(); };
      if (command && event.shiftKey && key === 'p') return run(latest.current.openPalette);
      if (command && event.key === ',') return run(latest.current.openSettings);
      if (event.altKey && event.shiftKey && key === 'v') return run(latest.current.toggleVoice);
      if (command && event.shiftKey && key === 'b') return run(latest.current.toggleDetails);
      if (event.target instanceof Element && event.target.closest('.terminal-host')) return;
      if (command && key === 'k') run(latest.current.search);
      if (command && key === 'n') run(latest.current.newThread);
      if (command && !event.shiftKey && key === 'b') run(latest.current.toggleSidebar);
      if (command && !event.shiftKey && !event.altKey && key === 'o') run(latest.current.openWorkspace);
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);
}

/** A click outside, or Escape, closes an open menu. */
export function useAppMenus() {
  useEffect(() => {
    const closeMenus = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      document.querySelectorAll<HTMLDetailsElement>('.app-menu[open]').forEach(menu => {
        if (event instanceof KeyboardEvent || !menu.contains(event.target as Node)) {
          menu.open = false;
          if (event instanceof KeyboardEvent) menu.querySelector<HTMLElement>('summary')?.focus();
        }
      });
    };
    document.addEventListener('click', closeMenus);
    document.addEventListener('keydown', closeMenus);
    return () => { document.removeEventListener('click', closeMenus); document.removeEventListener('keydown', closeMenus); };
  }, []);
}
