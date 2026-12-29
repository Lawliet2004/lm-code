/** Recovery copies are scoped by both the registered root and the relative file.
 * They are never written back to the workspace without an explicit editor save. */
export interface EditorCopy { content: string; sha256: string; updated: number }
const prefix = 'lmcode:editor-copy:';
const keyFor = (root: string, path: string) => prefix + JSON.stringify([root, path]);
const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; copy: EditorCopy; fail: () => void }>();

export function editorCopy(root: string, path: string): EditorCopy | null {
  const key = keyFor(root, path);
  const queued = pending.get(key);
  if (queued) return queued.copy;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const record = JSON.parse(raw);
    if (typeof record?.content === 'string' && typeof record.sha256 === 'string' && Number.isFinite(record.updated)) return record;
  } catch { /* Storage may be disabled or an older copy malformed. */ }
  return null;
}

function flush(key: string) {
  const entry = pending.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  pending.delete(key);
  try { localStorage.setItem(key, JSON.stringify(entry.copy)); }
  catch { entry.fail(); }
}

export function saveEditorCopy(root: string, path: string, content: string, sha256: string, fail: () => void) {
  const key = keyFor(root, path);
  clearTimeout(pending.get(key)?.timer);
  pending.set(key, { timer: setTimeout(() => flush(key), 250), copy: { content, sha256, updated: Date.now() }, fail });
}

export function discardEditorCopy(root: string, path: string) {
  const key = keyFor(root, path);
  clearTimeout(pending.get(key)?.timer);
  pending.delete(key);
  try { localStorage.removeItem(key); } catch { /* Unavailable storage. */ }
}

export function recoveryFiles(root: string) {
  const paths = new Set<string>();
  const collect = (key: string | null) => {
    if (!key?.startsWith(prefix)) return;
    try {
      const [folder, path] = JSON.parse(key.slice(prefix.length));
      if (folder === root && typeof path === 'string') paths.add(path);
    } catch { /* Skip invalid entries. */ }
  };
  pending.forEach((_, key) => collect(key));
  try {
    for (let i = 0; i < localStorage.length; i++) collect(localStorage.key(i));
  } catch { /* The in-memory queue still works. */ }
  return [...paths];
}

// Move only after a successful rename. Keep an old copy when the new
// path already has edits or the storage quota prevents the transfer.
export function moveEditorCopies(root: string, from: string, to: string, directory: boolean) {
  let complete = true;
  for (const name of recoveryFiles(root)) {
    if (name !== from && !(directory && name.startsWith(from + '/'))) continue;
    const next = to + name.slice(from.length);
    const copy = editorCopy(root, name);
    if (!copy || next === name) continue;
    if (editorCopy(root, next)) { complete = false; continue; }
    try {
      localStorage.setItem(keyFor(root, next), JSON.stringify(copy));
      discardEditorCopy(root, name);
    } catch { complete = false; }
  }
  return complete;
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => {
  for (const key of pending.keys()) flush(key);
});
