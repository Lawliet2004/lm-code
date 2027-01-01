import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { Bootstrap, Message, PresentationRecord } from '../lib/types';
import type { useSessionRuns } from './useSessionRuns';

export interface TranscriptDelta {
  revision: number;
  reset: boolean;
  messages: Message[];
  presentations: PresentationRecord[];
}

export function mergeTranscript(previous: Message[], delta: TranscriptDelta): Message[] {
  if (!delta.reset && !delta.messages.length) return previous;
  const presentations = new Map(delta.presentations.map(p => [p.messageId, p]));
  const changed = delta.messages.map(m => ({ ...m, presentation: presentations.get(m.id) }));
  if (delta.reset) return changed;
  const rows = new Map(previous.map(m => [m.id, m]));
  for (const message of changed) rows.set(message.id, message);
  return [...rows.values()].sort((a, b) => a.createdAt - b.createdAt);
}

export function useRunRecovery(
  sessions: ReturnType<typeof useSessionRuns>,
  pendingSends: RefObject<ReadonlyMap<string, unknown>>,
  activeIdRef: RefObject<string | null>,
  setMessages: Dispatch<SetStateAction<Message[]>>,
  setData: Dispatch<SetStateAction<Bootstrap>>,
) {
  const [attempt, retry] = useState(0);
  const [recoveryError, setRecoveryError] = useState('');
  const cursors = useRef(new Map<string, number>());
  const recoveredRuns = useRef(new Map<string, string>());
  const [checkingSessions, setCheckingSessions] = useState(nativeAvailable && typeof api.listActiveRuns === 'function');

  // A reloaded webview no longer owns the original IPC channel. Discover
  // backend-owned turns and refresh their persisted text and pending prompts;
  // a local sender remains the sole owner of its own stream callbacks.
  useEffect(() => {
    if (!nativeAvailable || !api.listActiveRuns) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const recoveryNotice = 'Reconnected to a running response. Saved output updates shortly.';
    const scheduledNotice = 'A scheduled task is working here. New output appears as it is saved.';
    const bounded = async <T,>(request: Promise<T>): Promise<T> => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([request, new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('The request timed out.')), 5000);
        })]);
      } finally { if (timeout) clearTimeout(timeout); }
    };
    let running = false;
    let again = false;
    // Keep the shorter fallback for runtimes without event delivery.
    let idleDelay = typeof api.onRunsChanged === 'function' ? 30_000 : 5_000;
    const poll = async () => {
      if (disposed) return;
      if (running) { again = true; return; }
      running = true;
      if (timer) clearTimeout(timer);
      try {
        const snapshots = await bounded(api.listActiveRuns());
        if (disposed) return;
        setRecoveryError('');
        const active = new Map(snapshots.map(snapshot => [snapshot.conversationId, snapshot]));
        await Promise.all(snapshots.map(async snapshot => {
          const id = snapshot.conversationId;
          if (pendingSends.current.has(id)) return;
          if (recoveredRuns.current.get(id) !== snapshot.instanceId) cursors.current.delete(id);
          recoveredRuns.current.set(id, snapshot.instanceId);
          sessions.update(id, { generating: true, scheduled: snapshot.scheduled, approvals: snapshot.approvals,
            activity: { state: snapshot.phase === 'queued' ? 'queued' : snapshot.state ?? undefined,
              activity: snapshot.cancellationRequested ? 'Stopping response…' : snapshot.activity ?? (snapshot.phase === 'queued' ? 'Waiting for a response slot…' : 'Response running…') },
            notice: snapshot.scheduled ? scheduledNotice : recoveryNotice });
          try {
            const delta = api.recoverTranscript
              ? await bounded(api.recoverTranscript(id, cursors.current.get(id), false)) : null;
            const fallback = delta ? null : await bounded(api.messages(id));
            if (disposed || pendingSends.current.has(id) || recoveredRuns.current.get(id) !== snapshot.instanceId) return;
            const previous = sessions.get(id).messages;
            const saved = delta ? mergeTranscript(previous, delta) : fallback!;
            if (delta) cursors.current.set(id, delta.revision);
            if (saved !== previous) {
              sessions.update(id, { messages: saved, error: '' });
              if (activeIdRef.current === id) setMessages(saved);
            } else {
              sessions.update(id, { error: '' });
            }
          } catch (e) {
            if (!disposed && recoveredRuns.current.get(id) === snapshot.instanceId) sessions.update(id, { error: `Could not refresh this response: ${errorMessage(e)}` });
          }
        }));
        if (!disposed) setCheckingSessions(false);
        await Promise.all([...recoveredRuns.current].map(async ([id, instance]) => {
          if (active.has(id) || pendingSends.current.has(id)) return;
          try {
            const saved = api.recoverTranscript
              ? mergeTranscript([], await bounded(api.recoverTranscript(id, undefined, true)))
              : await bounded(api.messages(id));
            if (disposed || pendingSends.current.has(id) || recoveredRuns.current.get(id) !== instance) return;
            recoveredRuns.current.delete(id);
            cursors.current.delete(id);
            sessions.update(id, run => ({ ...run, messages: [], generating: false, scheduled: false, approvals: [], activity: null,
              notice: [recoveryNotice, scheduledNotice].includes(run.notice) ? '' : run.notice, error: '', unread: activeIdRef.current !== id }));
            if (activeIdRef.current === id) setMessages(saved);
            if (api.getPendingTurn) {
              const pending = await bounded(api.getPendingTurn(id));
              if (!disposed && !pendingSends.current.has(id)) setData(current => ({ ...current, pendingConversationIds: pending
                ? [...new Set([...(current.pendingConversationIds ?? []), id])]
                : (current.pendingConversationIds ?? []).filter(value => value !== id) }));
            }
          } catch (e) {
            if (!disposed) sessions.update(id, { error: `Could not refresh this response: ${errorMessage(e)}` });
          }
        }));
      } catch (e) {
        if (!disposed) {
          setRecoveryError(`Could not check running responses: ${errorMessage(e)}`);
          for (const id of recoveredRuns.current.keys()) sessions.update(id, { error: `Could not reconnect to this response: ${errorMessage(e)}` });
        }
      } finally {
        running = false;
        if (!disposed) timer = setTimeout(() => void poll(), again ? 0 : recoveredRuns.current.size ? 750 : idleDelay);
        again = false;
      }
    };
    const wake = () => void poll();
    const off = api.onRunsChanged?.(wake);
    void off?.catch(() => {
      idleDelay = 5_000;
      wake();
    });
    window.addEventListener('focus', wake);
    void poll();
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener('focus', wake);
      void off?.then(stop => stop()).catch(() => {});
    };
  }, [attempt]);

  return { recoveredRuns, checkingSessions, recoveryError, retryRecovery: () => retry(n => n + 1) };
}
