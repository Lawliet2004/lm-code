import { useEffect, useRef } from 'react';
import { api, nativeAvailable } from './api';
import { notifyGitBranchChanged } from './gitEvents';
import { readGitPreferences } from './gitPreferences';
import { paceFactor, usePaceFactor } from './pace';

const POLL_MS = 3000;
const FETCH_MS = 3 * 60_000;
const RETRY_MS = 30_000;

interface Watcher {
  listeners: Set<() => void>;
  token?: string;
  branch?: string;
  timer?: ReturnType<typeof setTimeout>;
  running: boolean;
  /** A change was signalled while a check was running. */
  again: boolean;
  startedAt: number;
  fetchedAt: number;
}

// One poll per repository, however many panels show it.
const watchers = new Map<string, Watcher>();

function schedule(root: string, watcher: Watcher, delay: number) {
  clearTimeout(watcher.timer);
  if (watchers.get(root) === watcher) watcher.timer = setTimeout(() => void check(root, watcher), delay);
}

async function check(root: string, watcher: Watcher) {
  if (watcher.running) {
    watcher.again = true;
    return;
  }
  // The visibility listener checks at once when the window comes back.
  if (document.hidden) return;
  watcher.running = true;
  watcher.again = false;
  const started = Date.now();
  watcher.startedAt = started;
  let delay = RETRY_MS;
  try {
    const { token, branch } = await api.workspaceGitAction<{ token?: string; branch?: string }>(root, { action: 'syncToken' });
    if (watchers.get(root) !== watcher || document.hidden) return;
    if (token) {
      const changed = watcher.token !== undefined && watcher.token !== token;
      const switched = changed && watcher.branch !== branch;
      watcher.token = token;
      watcher.branch = branch;
      if (changed) for (const listener of [...watcher.listeners]) listener();
      if (switched) notifyGitBranchChanged();
      // A very large repository is checked less often, never back to back.
      delay = Math.max(POLL_MS * paceFactor(), (Date.now() - started) * 10);
      if (token !== 'none' && readGitPreferences().autoFetch && started - watcher.fetchedAt >= FETCH_MS * paceFactor()) {
        watcher.fetchedAt = started;
        void Promise.resolve(api.workspaceGitAction<{ fetched?: boolean }>(root, { action: 'autoFetch' }))
          // Refused while an agent works or a file is in the way. It is tried again after the next fetch.
          .then(async result => {
            if (result?.fetched && readGitPreferences().autoPull) await api.workspaceGitAction(root, { action: 'autoPull' }).catch(() => {});
            if (result?.fetched) schedule(root, watcher, 0);
          })
          // Offline, or no saved credentials. The Fetch button reports errors.
          .catch(() => {});
      }
    }
  } catch {
    // The folder is gone or busy. Panels report their own load errors.
  } finally {
    watcher.running = false;
  }
  schedule(root, watcher, watcher.again ? 0 : delay);
}

function checkVisible() {
  if (document.hidden) return;
  const now = Date.now();
  for (const [root, watcher] of watchers) {
    // Returning to a window fires both `focus` and `visibilitychange` back-to-back.
    if (watcher.running || now - watcher.startedAt < 500) continue;
    schedule(root, watcher, 0);
  }
}

function watch(root: string, listener: () => void): () => void {
  let watcher = watchers.get(root);
  if (!watcher) {
    watcher = { listeners: new Set(), running: false, again: false, startedAt: 0, fetchedAt: 0 };
    if (!watchers.size) {
      window.addEventListener('focus', checkVisible);
      document.addEventListener('visibilitychange', checkVisible);
    }
    watchers.set(root, watcher);
    void check(root, watcher);
  }
  const current = watcher;
  current.listeners.add(listener);
  return () => {
    current.listeners.delete(listener);
    if (current.listeners.size) return;
    clearTimeout(current.timer);
    if (watchers.get(root) === current) watchers.delete(root);
    if (!watchers.size) {
      window.removeEventListener('focus', checkVisible);
      document.removeEventListener('visibilitychange', checkVisible);
    }
  };
}

/** Call `onChange` when the repository changes on disk or its remote moves. */
export function useGitSync(root: string | undefined, onChange: () => void, enabled = true) {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (!nativeAvailable || !root || !enabled) return;
    return watch(root, () => latest.current());
  }, [root, enabled]);
}

/**
 * Repeat a GitHub request while the window is visible, and again when the user
 * returns to it. Offline mode stops it. Runs never overlap. `background` keeps
 * going while the window is hidden in the tray, for work that only notifies.
 */
export function useAutoSync(run: () => Promise<unknown>, interval: number, enabled = true, background = false) {
  const latest = useRef(run);
  latest.current = run;
  const wait = interval * usePaceFactor();
  useEffect(() => {
    if (!nativeAvailable || !enabled) return;
    let disposed = false;
    let running = false;
    let last = Date.now();
    const sync = async () => {
      const paused = () => document.hidden && !background;
      if (running || paused()) return;
      running = true;
      try {
        if (!await api.getOfflineMode() && !disposed && !paused()) await latest.current();
      } catch {
        // The view keeps its last good data and reports its own errors.
      } finally {
        running = false;
        last = Date.now();
      }
    };
    const returned = () => { if (Date.now() - last >= 10_000) void sync(); };
    const timer = setInterval(() => void sync(), wait);
    window.addEventListener('focus', returned);
    document.addEventListener('visibilitychange', returned);
    return () => {
      disposed = true;
      clearInterval(timer);
      window.removeEventListener('focus', returned);
      document.removeEventListener('visibilitychange', returned);
    };
  }, [wait, enabled, background]);
}
