import { useSyncExternalStore } from 'react';
import { api } from './api';
import { useAutoSync } from './gitSync';
import type { GitPullRequestDetail } from './types';

export interface WorkLink {
  conversation: string;
  root: string;
  url: string;
  number: number;
  /** What the service calls it, when that is not "PR #5" or "Issue #5". */
  name?: string;
  pull: boolean;
  watching: boolean;
  state: string;
  summary: string;
  fingerprint: string;
  mergedAt?: number;
}
const key = 'lmcode.linkedWork.v1';
function load(): WorkLink[] {
  try {
    const items = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(items) ? items.filter(link => link && typeof link.conversation === 'string'
      && typeof link.root === 'string' && Number.isSafeInteger(link.number) && typeof link.url === 'string') : [];
  } catch { return []; }
}
let links = load();
const listeners = new Set<() => void>();
const read = () => links;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
// Another window may have changed the list.
if (typeof window !== 'undefined') window.addEventListener('storage', event => {
  if (event.key !== key) return;
  links = load();
  listeners.forEach(listener => listener());
});
export function useWorkLinks() { return useSyncExternalStore(subscribe, read); }
function save(next: WorkLink[]) {
  localStorage.setItem(key, JSON.stringify(next));
  links = next;
  listeners.forEach(listener => listener());
}
export function setLink(link: WorkLink, remove = false) {
  const rest = links.filter(item => item.conversation !== link.conversation || item.url !== link.url);
  save(remove ? rest : [...rest, link]);
}

export const linkName = (link: Pick<WorkLink, 'name' | 'pull' | 'number'>) => link.name || `${link.pull ? 'PR' : 'Issue'} #${link.number}`;

type StatusCheck = GitPullRequestDetail['statusCheckRollup'][number];
export function checkState(check: StatusCheck): 'passed' | 'failed' | 'pending' | 'skipped' {
  const result = (check.conclusion || check.state || '').toUpperCase();
  if (['SUCCESS'].includes(result)) return 'passed';
  if (['NEUTRAL', 'SKIPPED'].includes(result)) return 'skipped';
  if (!result || ['PENDING', 'EXPECTED'].includes(result)) return 'pending';
  return 'failed';
}

export function pullSnapshot(pr: GitPullRequestDetail) {
  const checks = pr.statusCheckRollup ?? [];
  const failed = checks.filter(check => checkState(check) === 'failed');
  const pending = checks.some(check => checkState(check) === 'pending');
  const state = pr.state.toUpperCase();
  const summary = state !== 'OPEN' ? state.toLowerCase() : pr.mergeable === 'CONFLICTING' ? 'Conflicts'
    : pr.reviewDecision === 'CHANGES_REQUESTED' ? 'Changes requested'
    : failed.length ? failed.length + (failed.length === 1 ? ' failed check' : ' failed checks') : pending ? 'Checks running' : checks.length ? 'Checks finished' : 'Open';
  return { state, summary, mergedAt: pr.mergedAt ? Date.parse(pr.mergedAt) : undefined,
    fingerprint: JSON.stringify([state, pr.headRefOid, pr.reviewDecision, pr.mergeable, summary,
      pr.comments?.map(c => c.id), pr.reviews?.map(r => r.id),
      failed.map(c => [c.name ?? c.context, c.detailsUrl ?? c.targetUrl]).sort()]) };
}

export async function refreshWatchedPulls(notify: (conversation: string, message: string) => void) {
  const pending = new Map<string, Promise<{ pullRequest: GitPullRequestDetail }>>();
  for (const item of links.filter(l => l.pull && l.watching)) {
    if (!links.includes(item)) continue;
    try {
      const key = JSON.stringify([item.root, item.url]);
      const request = pending.get(key) ?? api.workspaceGitAction<{ pullRequest: GitPullRequestDetail }>(
        item.root, { action: 'ghPullRequestDetail', number: item.number });
      pending.set(key, request);
      const { pullRequest: pr } = await request;
      if (!links.includes(item) || pr.url !== item.url || pr.number !== item.number) continue;
      const next = pullSnapshot(pr);
      if (next.fingerprint === item.fingerprint) continue;
      setLink({ ...item, ...next, watching: next.state === 'OPEN' });
      notify(item.conversation, linkName(item) + ' updated · ' + next.summary);
    } catch { /* Keep the last verified state during transient errors. */ }
  }
}

export function usePullWatches(notify: (conversation: string, message: string) => void, enabled = true) {
  const all = useWorkLinks();
  useAutoSync(() => refreshWatchedPulls(notify), 120_000, enabled && all.some(link => link.pull && link.watching), true);
}
