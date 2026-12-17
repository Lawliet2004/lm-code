import { useCallback, useEffect, useState } from 'react';
import { api, nativeAvailable } from './api';
import type { DetectedEditor } from './types';

export const PREFERRED_EDITOR_STORAGE_KEY = 'locallm.preferredEditor.v1';
const PREFERRED_EDITOR_EVENT = 'locallm-preferred-editor-change';

export function editorShortcutLabel(): string {
  if (typeof navigator !== 'undefined') {
    const platform = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`;
    if (/mac|darwin/i.test(platform)) return '⌘O';
  }
  return 'Ctrl+O';
}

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

export function useDetectedEditors(active: boolean) {
  const [editors, setEditors] = useState<DetectedEditor[]>([]);
  const [preferredId, setPreferredId] = useState<string | null>(() => loadPreferredEditorId());

  const refresh = useCallback(async (): Promise<DetectedEditor[]> => {
    if (!nativeAvailable || typeof api.detectEditors !== 'function') {
      setEditors([]);
      return [];
    }
    try {
      const list = await api.detectEditors();
      const normalized = Array.isArray(list) ? list : [];
      setEditors(normalized);
      return normalized;
    } catch {
      return [];
    }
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
    void api
      .detectEditors()
      .then(list => {
        if (!disposed) setEditors(Array.isArray(list) ? list : []);
      })
      .catch(() => {});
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
