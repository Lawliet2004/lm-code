const drafts = new Map<string, string>();
const pendingWrites = new Map<string, ReturnType<typeof setTimeout>>();
const keyFor = (id: string | null) => `lmcode-draft:${id ?? 'new'}`;

function persistKey(key: string, content: string): void {
  try {
    if (content) localStorage.setItem(key, content);
    else localStorage.removeItem(key);
    // Only pending or failed writes need a session copy.
    drafts.delete(key);
  } catch { throw new Error('Your draft is kept for this session, but could not be saved on this device. Copy it before closing the app.'); }
}

export function loadDraft(id: string | null): string {
  const key = keyFor(id);
  if (drafts.has(key)) return drafts.get(key)!;
  try { return localStorage.getItem(key) ?? ''; }
  catch { return ''; }
}

export function saveDraft(id: string | null, content: string): void {
  const key = keyFor(id);
  const existingTimer = pendingWrites.get(key);
  if (existingTimer !== undefined) {
    clearTimeout(existingTimer);
    pendingWrites.delete(key);
  }
  drafts.set(key, content);
  persistKey(key, content);
}

/** Updates the in-memory draft synchronously and debounces localStorage writes
 * so rapid typing of large drafts never blocks the main thread per keystroke. */
export function saveDraftDebounced(
  id: string | null,
  content: string,
  onError?: (error: unknown) => void,
  delayMs = 250,
): void {
  const key = keyFor(id);
  drafts.set(key, content);
  const existingTimer = pendingWrites.get(key);
  if (existingTimer !== undefined) clearTimeout(existingTimer);
  if (!content) {
    pendingWrites.delete(key);
    try { persistKey(key, content); } catch (e) { onError?.(e); }
    return;
  }
  pendingWrites.set(key, setTimeout(() => {
    pendingWrites.delete(key);
    try { persistKey(key, drafts.get(key) ?? ''); } catch (e) { onError?.(e); }
  }, delayMs));
}

export function flushDraft(id: string | null, onError?: (error: unknown) => void): void {
  const key = keyFor(id);
  const existingTimer = pendingWrites.get(key);
  if (existingTimer === undefined) return;
  clearTimeout(existingTimer);
  pendingWrites.delete(key);
  try { persistKey(key, drafts.get(key) ?? ''); } catch (e) { onError?.(e); }
}

export function flushAllDrafts(): void {
  for (const [key, timer] of pendingWrites) {
    clearTimeout(timer);
    try { persistKey(key, drafts.get(key) ?? ''); } catch { /* ignore on unload */ }
  }
  pendingWrites.clear();
}

export function forgetDraft(id: string): void {
  const key = keyFor(id);
  const timer = pendingWrites.get(key);
  if (timer !== undefined) clearTimeout(timer);
  pendingWrites.delete(key);
  drafts.delete(key);
}

export function moveNewDraft(id: string): void {
  const content = loadDraft(null);
  saveDraft(id, content);
  saveDraft(null, '');
}
