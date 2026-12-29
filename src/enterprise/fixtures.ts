import type { ManagedStatus } from './status';

/** Invented data for the tests of this folder. */
export const managedStatus = (change: Partial<ManagedStatus> = {}): ManagedStatus => ({
  managed: true, organization: { id: 'org', name: 'Acme' }, condition: { state: 'current' }, revision: 4, validUntil: null, expired: false, warning: null,
  deviceManaged: false, server: 'https://lmcode.acme.test', signedIn: true, user: { id: 'u1', name: 'Ada', email: 'ada@acme.test' }, deviceId: 'd1',
  lastSyncAt: 1_760_000_000, lastError: null, waitingEvents: 0, droppedEvents: 0, conversations: 2, canLeave: true, organizations: [{ id: 'org', name: 'Acme' }],
  blockedRequest: null, ...change,
  limits: { tools: {}, access: null, agentMode: null, agents: false, providers: false, contentInspection: false, audit: false, ...change.limits },
});
