import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { transientAgentError } from '../lib/providerHub';
import type { ProviderHubSnapshot, ProviderInstanceStatus } from '../lib/types';

export function mergeAccounts(snapshot: ProviderHubSnapshot, changes: ProviderInstanceStatus[]) {
  const statuses = new Map([...snapshot.statuses, ...changes].map(s => [s.instanceId, s]));
  return {
    ...snapshot,
    statuses: snapshot.config.instances.flatMap(instance => {
      const status = statuses.get(instance.id);
      if (!status) return [];
      return [{ ...status, displayName: instance.displayName, enabled: instance.enabled,
        isDefault: snapshot.config.defaultInstanceId === instance.id }];
    }),
  };
}

const RETRY_DELAYS = [5_000, 20_000, 60_000];
const FOCUS_INTERVAL = 5 * 60_000;

function canRetry(status: ProviderInstanceStatus, snapshot: ProviderHubSnapshot) {
  const instance = snapshot.config.instances.find(item => item.id === status.instanceId);
  return instance && instance.driver === status.driver && status.installed &&
    (instance.enabled || Object.values(snapshot.config.projectOverrides ?? {}).some(o => o[instance.id])) &&
    status.auth.status !== 'unauthenticated' && (!status.connected || !status.models.length) &&
    transientAgentError(status.error);
}

// Owned by the app so opening and closing Settings never launches more CLIs.
// Only this process's current, authenticated discovery results are reused.
export function useProviderHub(active = true) {
  const [snapshot, set] = useState<ProviderHubSnapshot | null>(null);
  const [loading, setLoading] = useState(nativeAvailable && active);
  const [error, setError] = useState('');
  const revision = useRef(0);
  const inFlightId = useRef(0);
  const pending = useRef(false);
  const queuedRefresh = useRef(false);
  const mounted = useRef(false);
  const lastCheck = useRef(0);
  const [retryRound, setRetryRound] = useState(0);
  const runCheck = useCallback(async (automatic: boolean) => {
    if (!nativeAvailable || !api.getProviderHubSnapshot || pending.current) return;
    const flight = ++inFlightId.current;
    const version = ++revision.current;
    pending.current = true;
    queuedRefresh.current = false;
    lastCheck.current = Date.now();
    if (!automatic) setRetryRound(0);
    setLoading(true);
    setError('');
    try {
      const next = await api.getProviderHubSnapshot(update => {
        if (version !== revision.current || !pending.current) return;
        if ('config' in update) set(current => current ?? update);
        else set(current => !current || canRetry(update, current) ? current : mergeAccounts(current, [update]));
      });
      if (version !== revision.current) return;
      setRetryRound(0);
      // The focus check is provisional until a slow account has had one
      // independent check. Never retry a prompt or a confirmed sign-out.
      const failures = next.statuses.filter(status => canRetry(status, next));
      if (failures.length && api.probeProviderInstance) {
        const recovered = await Promise.all(failures.map(async status => {
          try {
            const result = await api.probeProviderInstance(status.instanceId);
            if (result.instanceId !== status.instanceId || result.driver !== status.driver) return status;
            if (version === revision.current) set(current => current && mergeAccounts(current, [result]));
            return result;
          } catch {
            return status;
          }
        }));
        if (version === revision.current) set(mergeAccounts(next, recovered));
      } else {
        set(next);
      }
    } catch (e) {
      if (version === revision.current) {
        if (automatic) setRetryRound(round => round + 1);
        const message = errorMessage(e);
        setError(message);
        if (!transientAgentError(message)) {
          set(current => current && { ...current, statuses: [], checkedAt: 0 });
        }
      }
    } finally {
      if (inFlightId.current === flight) {
        pending.current = false;
        if (version === revision.current) {
          setLoading(false);
        }
        if (queuedRefresh.current && mounted.current) {
          queuedRefresh.current = false;
          void runCheck(false);
        }
      }
    }
  }, []);

  const refresh = useCallback(() => runCheck(false), [runCheck]);

  const setSnapshot = useCallback((change: SetStateAction<ProviderHubSnapshot | null>) => {
    revision.current++;
    setRetryRound(0);
    set(change);
    if (pending.current) {
      // Wait for the active backend check to finish before issuing a follow-up so
      // we never launch overlapping CLI probes against the same account profile.
      queuedRefresh.current = true;
    }
  }, []);

  useEffect(() => {
    if (!active || !nativeAvailable) return;
    mounted.current = true;
    let disposed = false;
    queueMicrotask(() => { if (!disposed) void refresh(); });
    return () => {
      disposed = true;
      mounted.current = false;
      revision.current++;
      inFlightId.current++;
      pending.current = false;
      queuedRefresh.current = false;
    };
  }, [active, refresh]);

  useEffect(() => {
    if (!active || !nativeAvailable || loading) return;
    const failures = snapshot?.statuses.filter(status => canRetry(status, snapshot)) ?? [];
    const version = revision.current;
    let stopped = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const retry = async () => {
      if (stopped || running || pending.current || version !== revision.current) return;
      if (transientAgentError(error)) {
        await runCheck(true);
        return;
      }
      if (!failures.length || !api.probeProviderInstance) return;
      running = true;
      clearTimeout(timer);
      try {
        const changes = await Promise.all(failures.map(async status => {
          try {
            const result = await api.probeProviderInstance(status.instanceId);
            if (result.instanceId === status.instanceId && result.driver === status.driver) return result;
          } catch {
            // Preserve the failed state until a live check succeeds.
          }
          return status;
        }));
        if (!stopped && version === revision.current) {
          setRetryRound(round => round + 1);
          set(current => current && mergeAccounts(current, changes));
        }
      } finally {
        running = false;
      }
    };
    if ((failures.length || transientAgentError(error)) && retryRound < RETRY_DELAYS.length) {
      timer = setTimeout(retry, RETRY_DELAYS[retryRound]);
    }
    const resume = () => {
      if (running || pending.current || document.hidden) return;
      if (failures.length) void retry();
      else if (error || Date.now() - lastCheck.current >= FOCUS_INTERVAL) void refresh();
    };
    window.addEventListener('online', resume);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('online', resume);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [active, snapshot, loading, error, refresh, runCheck, retryRound]);

  return { snapshot, setSnapshot, loading, refresh, error };
}
export type ProviderHub = ReturnType<typeof useProviderHub>;
