import { useCallback, useEffect, useState } from 'react';
import { api, nativeAvailable } from './api';
import type { DetectedEditor } from './types';

export const PREFERRED_EDITOR_STORAGE_KEY = 'lmcode.preferredEditor.v1';
const PREFERRED_EDITOR_EVENT = 'lmcode-preferred-editor-change';

export function loadPreferredEditorId(): string | null {
  try {
    const raw = window.localStorage.getItem(PREFERRED_EDITOR_STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function savePreferredEditorId(editorId: string | null) {
  try {
    if (editorId) {
      window.localStorage.setItem(PREFERRED_EDITOR_STORAGE_KEY, editorId);
    } else {
      window.localStorage.removeItem(PREFERRED_EDITOR_STORAGE_KEY);
    }
    window.dispatchEvent(new Event(PREFERRED_EDITOR_EVENT));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function resolvePrimaryEditor(
  editors: DetectedEditor[],
  preferredId: string | null,
): DetectedEditor | null {
  if (editors.length === 0) return null;
  if (preferredId) {
    const matched = editors.find(item => item.id === preferredId);
    if (matched) return matched;
  }
  return editors[0];
}

let cachedSource: unknown = undefined;
let cachedEditors: DetectedEditor[] | null = null;
let inflightEditors: Promise<DetectedEditor[]> | null = null;

export function resetDetectedEditorsCache() {
  cachedSource = undefined;
  cachedEditors = null;
  inflightEditors = null;
}

async function fetchDetectedEditors(force: boolean): Promise<DetectedEditor[]> {
  if (!nativeAvailable || typeof api.detectEditors !== 'function') {
    cachedSource = undefined;
    cachedEditors = [];
    return [];
  }
  const source = api.detectEditors;
  if (cachedSource !== source) {
    cachedSource = source;
    cachedEditors = null;
    inflightEditors = null;
  }
  if (!force && cachedEditors !== null) return cachedEditors;
  if (!force && inflightEditors) return inflightEditors;
  const request = source()
    .then(list => {
      const normalized = Array.isArray(list) ? list : [];
      if (cachedSource === source) cachedEditors = normalized;
      return normalized;
    })
    .catch(() => (cachedSource === source ? cachedEditors ?? [] : []))
    .finally(() => {
      if (inflightEditors === request) inflightEditors = null;
    });
  inflightEditors = request;
  return request;
}

export function useDetectedEditors(active: boolean) {
  const [editors, setEditors] = useState<DetectedEditor[]>(() =>
    nativeAvailable && cachedSource === api.detectEditors && cachedEditors ? cachedEditors : [],
  );
  const [preferredId, setPreferredId] = useState<string | null>(() => loadPreferredEditorId());

  const refresh = useCallback(async (): Promise<DetectedEditor[]> => {
    const normalized = await fetchDetectedEditors(true);
    setEditors(normalized);
    return normalized;
  }, []);

  useEffect(() => {
    const syncPreferred = () => setPreferredId(loadPreferredEditorId());
    window.addEventListener(PREFERRED_EDITOR_EVENT, syncPreferred);
    window.addEventListener('storage', syncPreferred);
    return () => {
      window.removeEventListener(PREFERRED_EDITOR_EVENT, syncPreferred);
      window.removeEventListener('storage', syncPreferred);
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    if (!nativeAvailable || typeof api.detectEditors !== 'function') {
      setEditors([]);
      return;
    }
    if (cachedEditors !== null) {
      setEditors(cachedEditors);
      return;
    }
    void fetchDetectedEditors(false).then(list => {
      if (!disposed) setEditors(list);
    });
    return () => {
      disposed = true;
    };
  }, [active]);

  const primaryEditor = resolvePrimaryEditor(editors, preferredId);

  const selectPreferredEditor = useCallback((editorId: string) => {
    setPreferredId(editorId);
    savePreferredEditorId(editorId);
  }, []);

  return { editors, primaryEditor, selectPreferredEditor, refresh };
}

/** Opens a file in the editor the person uses. `false` when there is none, or it does not start. */
export async function openedInEditor(path: string, root?: string): Promise<boolean> {
  const editor = resolvePrimaryEditor(await fetchDetectedEditors(false), loadPreferredEditorId());
  if (!editor) return false;
  try { await api.openInEditor(editor.id, path, root); return true; } catch { return false; }
}
