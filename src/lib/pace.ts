import { useSyncExternalStore } from 'react';
import { api, nativeAvailable } from './api';

/** How often the app looks at Git, pull requests and issues by itself. */
export type Pace = 'auto' | 'full' | 'save';
const KEY = 'lmcode.pace.v1';
/** Four times as rarely is still often enough to notice a finished check. */
const SLOWER = 4;
const ASK_MS = 60_000;

const stored = (): Pace => { try { const saved = localStorage.getItem(KEY); return saved === 'full' || saved === 'save' ? saved : 'auto'; } catch { return 'auto'; } };
let pace = stored();
let battery: boolean | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();
const say = () => { for (const listener of listeners) listener(); };

async function ask() {
  if (document.hidden || pace !== 'auto' || !nativeAvailable || !api.powerSource) return;
  const now = await api.powerSource().catch(() => null);
  if (now !== battery) { battery = now; say(); }
}
if (typeof window !== 'undefined') window.addEventListener('storage', event => { if (event.key === KEY || event.key === null) { pace = stored(); say(); } });

export function setPace(next: Pace) {
  pace = next;
  try { if (next === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, next); } catch { /* This session only. */ }
  say();
  void ask();
}
/** What a waiting time is multiplied by. */
export const paceFactor = () => (pace === 'save' || pace === 'auto' && battery ? SLOWER : 1);

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Asked only while something on screen depends on it.
  if (listeners.size === 1) { void ask(); timer = setInterval(() => void ask(), ASK_MS); }
  return () => { listeners.delete(listener); if (!listeners.size) clearInterval(timer); };
}
export const usePaceFactor = () => useSyncExternalStore(subscribe, paceFactor);
export const usePace = () => useSyncExternalStore(subscribe, () => pace);
export const useOnBattery = () => useSyncExternalStore(subscribe, () => battery);
