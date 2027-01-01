import { useEffect, useMemo, useRef, useState } from 'react';
import { parseShortcut, shortcutText } from '../lib/keybindings';
import { loadProjectActions, PROJECT_SCRIPTS_CHANGED_EVENT } from '../lib/projectSettings';
import type { ShortcutAction } from './useKeybindings';

/** The open project's own commands that have a shortcut. */
export function useProjectShortcuts(path: string | undefined, run: (command: string) => void): readonly ShortcutAction[] {
  const [revision, setRevision] = useState(0);
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const changed = () => setRevision(value => value + 1);
    window.addEventListener(PROJECT_SCRIPTS_CHANGED_EVENT, changed);
    window.addEventListener('storage', changed);
    return () => { window.removeEventListener(PROJECT_SCRIPTS_CHANGED_EVENT, changed); window.removeEventListener('storage', changed); };
  }, []);
  return useMemo(() => (path ? loadProjectActions(path) : []).flatMap(action => {
    const shortcut = action.shortcut ? parseShortcut(action.shortcut) : undefined;
    return shortcut ? [{ id: `action.${action.id}`, title: `Run ${action.name}`, key: shortcutText(shortcut), when: '!dialogOpen', run: () => latest.current(action.command) }] : [];
  // The revision stands for the stored actions.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [path, revision]);
}
