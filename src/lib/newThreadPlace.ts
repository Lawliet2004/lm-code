import { useSyncExternalStore } from 'react';
import { loadProjectActions, type ProjectWorkspaceMode } from './projectSettings';
import { loadThreadSettings, resolveThreadSettings } from './threadSettings';

/** Where a thread will work once its first message is sent. */
export interface NewThreadPlace {
  /** Set when the person chose for this thread, not by their settings. */
  mode?: 'current' | 'worktree';
  /** The branch a new worktree starts from. The current one when left out. */
  base?: string;
  /** Work in the worktree of this thread instead. */
  join?: { thread: string; branch: string };
}

/* Kept by project before a thread exists, and by thread from then on. */
let places: Record<string, NewThreadPlace> = {};
const listeners = new Set<() => void>();
function change(next: Record<string, NewThreadPlace>) {
  places = next;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const draftPlace = (projectId: string) => `project:${projectId}`;
export const getPlace = (key: string): NewThreadPlace | undefined => places[key];
export const setPlace = (key: string, place: NewThreadPlace) => change({ ...places, [key]: place });
export function forgetPlace(...keys: string[]) {
  if (!keys.some(key => key in places)) return;
  change(Object.fromEntries(Object.entries(places).filter(([key]) => !keys.includes(key))));
}
/** Sharing a worktree was meant for one thread. The next new one starts as usual. */
export const forgetJoin = () => forgetPlace(...Object.keys(places).filter(key => key.startsWith('project:') && places[key].join));
export function useNewThreadPlace(key: string): NewThreadPlace | undefined {
  return useSyncExternalStore(subscribe, () => places[key]);
}

/** The choice for one thread, or what the settings say. */
export function plannedPlace(key: string, projectId: string): { mode: ProjectWorkspaceMode; base?: string; join?: NewThreadPlace['join'] } {
  const chosen = places[key];
  return { ...chosen, mode: chosen?.mode ?? resolveThreadSettings(loadThreadSettings(), projectId).newThreadWorkspace };
}

/* Asking Git takes a moment, and a new message should appear at once. */
const repositories = new Map<string, boolean>();
export const rememberRepository = (root: string, found: boolean) => { repositories.set(root, found); };
/** Undefined until someone looked. */
export const knownRepository = (root: string) => repositories.get(root);

/** What a project runs in a new worktree before the agent starts. */
export function setupCommand(path: string): string | undefined {
  return loadProjectActions(path).filter(action => action.setup).map(action => action.command.trim()).join(' && ') || undefined;
}
