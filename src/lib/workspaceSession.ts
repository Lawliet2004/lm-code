// Only reopen text editors for the same root. Commands, links, credentials,
// document contents and unsaved edits never enter this layout preference.
const key = 'lmcode:last-editors:v1';
const enabled = 'lmcode:restore-editors';
type Layout = { root: string; paths: string[]; active?: string; open: boolean };
function valid(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length < 4096
    && !/^[a-z]:|[\\\0]/i.test(path) && path.split('/').every(p => p && p !== '..' && p !== '.');
}
export function restoreEnabled() {
  try { return localStorage.getItem(enabled) === 'true'; } catch { return false; }
}
export function enableRestore(value: boolean) {
  localStorage.setItem(enabled, String(value));
  if (!value) localStorage.removeItem(key);
  window.dispatchEvent(new Event(enabled));
}
export function listenRestore(callback: () => void) {
  window.addEventListener(enabled, callback);
  return () => window.removeEventListener(enabled, callback);
}
export function saveEditors(layout: Layout) {
  if (!restoreEnabled() || !layout.root) return;
  const paths = [...new Set(layout.paths.filter(valid))].slice(-20);
  localStorage.setItem(key, JSON.stringify({ root: layout.root, paths,
    active: layout.active && paths.includes(layout.active) ? layout.active : undefined, open: layout.open }));
}
export function readEditors(root: string): Layout | undefined {
  try {
    if (!root || !restoreEnabled()) return;
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (saved?.root !== root || !Array.isArray(saved.paths)) return;
    const paths = saved.paths.filter(valid).slice(-20);
    if (paths.length) return { root, paths, active: paths.includes(saved.active) ? saved.active : paths[0], open: saved.open === true };
  } catch { /* Ignore unavailable or invalid layout data. */ }
}
