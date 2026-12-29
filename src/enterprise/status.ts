import { useSyncExternalStore } from 'react';
import { api, nativeAvailable } from '../lib/api';

export interface ManagedStatus {
  managed: true;
  organization: { id: string; name: string };
  condition: { state: 'current' | 'blocked' | 'revoked'; message?: string };
  revision: number;
  validUntil: number | null;
  expired: boolean;
  warning: string | null;
  deviceManaged: boolean;
  server: string | null;
  signedIn: boolean;
  user: { id: string; name: string; email: string } | null;
  deviceId: string | null;
  lastSyncAt: number | null;
  lastError: string | null;
  waitingEvents: number;
  droppedEvents: number;
  conversations: number;
  canLeave: boolean;
  organizations: { id: string; name: string }[];
  blockedRequest: { fingerprint: string; summary: string } | null;
  limits: Limits;
}
export interface Limits {
  tools: Record<string, { effect: 'ask' | 'deny'; message: string }>;
  access: 'ask' | 'autoApproveReads' | 'fullAccess' | null;
  agentMode: 'readOnly' | 'ask' | 'acceptEdits' | 'fullAuto' | null;
  agents: boolean;
  providers: boolean;
  contentInspection: boolean;
  audit: boolean;
}
export type EnterpriseStatus = { managed: false } | ManagedStatus;

const PERSONAL: EnterpriseStatus = { managed: false };
let status: EnterpriseStatus = PERSONAL;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Reads the state again. Restrictions are enforced in the backend, so a
 * failure here only leaves the labels as they were. */
export async function refreshEnterprise(): Promise<EnterpriseStatus> {
  if (nativeAvailable) {
    try {
      const next = await api.enterpriseStatus?.();
      if (next && JSON.stringify(next) !== JSON.stringify(status)) {
        status = next;
        listeners.forEach(listener => listener());
      }
    } catch { /* see above */ }
  }
  return status;
}

export const useEnterprise = () => useSyncExternalStore(subscribe, () => status);
export function useManaged(): ManagedStatus | null {
  const current = useEnterprise();
  return current.managed ? current : null;
}

const RANK = { ask: 0, autoApprove: 1, autoApproveReads: 1, fullAccess: 2 } as const;
/** Why an access mode cannot be chosen, or null. */
export function accessLock(managed: ManagedStatus | null, mode: string): string | null {
  const limit = managed?.limits.access;
  if (!managed || !limit || !(mode in RANK) || RANK[mode as keyof typeof RANK] <= RANK[limit]) return null;
  return `Managed by ${managed.organization.name}. This mode is not allowed.`;
}
