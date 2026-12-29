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
// Each check starts every agent's CLI, and some save a session per start.
const FOCUS_INTERVAL = 30 * 60_000;

function canRetry(status: ProviderInstanceStatus, snapshot: ProviderHubSnapshot) {
  const instance = snapshot.config.instances.find(item => item.id === status.instanceId);
  return instance && instance.driver === status.driver && status.installed &&
    (instance.enabled || Object.values(snapshot.config.projectOverrides ?? {}).some(o => o[instance.id])) &&
    status.auth.status !== 'unauthenticated' && transientAgentError(status.error);
}

/** A timed-out check says nothing about the account. Keep a working one usable
 * while it is checked again; only a confirmed sign-out disconnects it. */
export function keepConnected(previous: ProviderHubSnapshot | null, next: ProviderHubSnapshot) {
  const before = new Map(previous?.statuses.map(s => [s.instanceId, s]));
  return {
    ...next,
    statuses: next.statuses.map(status => {
      const last = before.get(status.instanceId);
      return last?.connected && last.driver === status.driver && !status.connected &&
        status.enabled && status.installed && !status.verification && canRetry(status, next)
        ? { ...last, displayName: status.displayName, isDefault: status.isDefault, error: status.error }
        : status;
    }),
  };
}

// Owned by the app so opening and closing Settings never launches more CLIs.
// Only this process's current, authenticated discovery results are reused.
export function useProviderHub(active = true, deferDiscovery = false) {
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
            if (version === revision.current) set(current => current && keepConnected(current, mergeAccounts(current, [result])));
            return result;
          } catch {
            return status;
          }
        }));
        if (version === revision.current) set(current => keepConnected(current, mergeAccounts(next, recovered)));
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
    const initialFlight = inFlightId.current;
    const discover = () => {
      // An explicit refresh can supersede delayed discovery.
      if (!disposed && initialFlight === inFlightId.current) void refresh();
    };
    const timer = deferDiscovery ? window.setTimeout(discover, 2000) : undefined;
    if (!deferDiscovery) queueMicrotask(discover);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      mounted.current = false;
      revision.current++;
      inFlightId.current++;
      pending.current = false;
      queuedRefresh.current = false;
    };
  }, [active, refresh, deferDiscovery]);

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const errorRef = useRef(error);
  errorRef.current = error;
  const retryRoundRef = useRef(retryRound);
  retryRoundRef.current = retryRound;

  const hasFailures = Boolean(snapshot?.statuses.some(status => canRetry(status, snapshot)));
  const isTransientError = transientAgentError(error);

  useEffect(() => {
    if (!active || !nativeAvailable || loading) return;
    const version = revision.current;
    let stopped = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const retry = async () => {
      if (stopped || running || pending.current || version !== revision.current) return;
      const currentSnapshot = snapshotRef.current;
      const failures = currentSnapshot?.statuses.filter(status => canRetry(status, currentSnapshot)) ?? [];
      if (transientAgentError(errorRef.current)) {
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
          set(current => current && keepConnected(current, mergeAccounts(current, changes)));
        }
      } finally {
        running = false;
      }
    };
    if ((hasFailures || isTransientError) && retryRound < RETRY_DELAYS.length) {
      timer = setTimeout(retry, RETRY_DELAYS[retryRound]);
    }
    const resume = () => {
      if (running || pending.current || document.hidden) return;
      const currentSnapshot = snapshotRef.current;
      if (currentSnapshot?.statuses.some(status => canRetry(status, currentSnapshot))) void retry();
      else if (errorRef.current || Date.now() - lastCheck.current >= FOCUS_INTERVAL) void refresh();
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
  }, [active, loading, hasFailures, isTransientError, refresh, runCheck, retryRound]);

  return { snapshot, setSnapshot, loading, refresh, error };
}
export type ProviderHub = ReturnType<typeof useProviderHub>;
