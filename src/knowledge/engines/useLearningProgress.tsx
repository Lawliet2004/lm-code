import { useCallback, useEffect, useRef, useState } from 'react';
import type { LearningProgressInput } from '../../lib/types';
import { api, nativeAvailable } from '../../lib/api';

type Progress = Pick<LearningProgressInput, 'state' | 'score' | 'mastered' | 'total'>;
const writes = new Map<string, Promise<unknown>>();

/** Serialize writes across remounts. A late restore must never undo a newer answer. */
export function useLearningProgress(
  kind: 'quiz' | 'flashcards', artifact: { id: string; title: string },
  conversationId: string | undefined, messageId: string | undefined,
  restore: (state: Record<string, unknown>) => void,
) {
  const { id: artifactKey, title } = artifact;
  const legacy = `lmcode:kw:${kind}:${conversationId ?? 'global'}:${artifactKey}`;
  const key = messageId ? `${legacy}:${encodeURIComponent(messageId)}` : legacy;
  const revision = useRef(0);
  const [failed, setFailed] = useState<Progress | null>(null);
  const apply = useRef(restore);
  apply.current = restore;
  useEffect(() => {
    const start = ++revision.current;
    setFailed(null);
    let localTime = 0;
    let local: Record<string, unknown> = {};
    try {
      const raw = localStorage.getItem(key) ?? localStorage.getItem(legacy);
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved && typeof saved === 'object') {
          local = saved;
          localTime = Number(saved.updatedAt) || 0;
        }
      }
    } catch { /* SQLite may still be available. */ }
    apply.current(local);
    if (nativeAvailable && api.getLearningProgress) {
      void api.getLearningProgress(conversationId ?? null, { artifactKey, kind, messageId: messageId ?? null })
        .then(rows => {
          if (revision.current !== start) return;
          const match = rows.find(row => row.artifactKey === artifactKey && row.kind === kind
            && (row.messageId ?? null) === (messageId ?? null));
          if (match?.state && (match.updatedAt ?? 0) >= localTime) apply.current(match.state);
        }).catch(() => { /* Keep the local copy. */ });
    }
    return () => { revision.current++; };
  }, [artifactKey, conversationId, key, kind, legacy, messageId]);

  const persist = useCallback((progress: Progress) => {
    const current = ++revision.current;
    setFailed(null);
    const { state, ...summary } = progress;
    let cached = false;
    try {
      localStorage.setItem(key, JSON.stringify({ ...state, ...summary, title, artifactKey, messageId, updatedAt: Date.now() }));
      cached = true;
    } catch { /* Report failure only when no durable copy exists. */ }
    if (!nativeAvailable || !api.saveLearningProgress) {
      if (!cached) setFailed(progress);
      return;
    }
    const write = (writes.get(key) ?? Promise.resolve()).catch(() => {}).then(() =>
      api.saveLearningProgress({ conversationId: conversationId ?? null, messageId: messageId ?? null,
        artifactKey, kind, title, ...progress }));
    writes.set(key, write);
    void write.catch(() => {
      if (revision.current === current) setFailed(progress);
    }).finally(() => { if (writes.get(key) === write) writes.delete(key); });
  }, [artifactKey, conversationId, key, kind, messageId, title]);
  const warning = failed && <div role="alert" className="kw-status-note">
    Progress could not be saved to {nativeAvailable ? 'the app database' : 'this device'}.{' '}
    <button type="button" className="kw-mini-btn" onClick={() => persist(failed)}>Retry</button>
  </div>;
  return { persist, warning };
}
