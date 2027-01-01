import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import type { GitAction, HostInfo, HostKind, RepositoryHost } from './types';

/** Until the host is known, and for addresses only the GitHub CLI recognizes. */
export const GITHUB: RepositoryHost = {
  kind: 'github', label: 'GitHub',
  can: {
    issues: true, issueWrite: true, issueReactions: true, commentReactions: true, notPlanned: true,
    statuses: false, labels: true, assignees: true, singleAssignee: false,
    pulls: true, requestChanges: true, draft: true, reopen: true,
    mergeMethods: ['squash', 'merge', 'rebase'], publish: true, lineComments: true, checkRuns: true, changeBase: true,
  },
};

const known = new Map<string, HostInfo>();
const pending = new Map<string, Promise<HostInfo>>();
const listeners = new Set<() => void>();

/** The same answer for code outside a component. */
export const hostInfo = async (root: string) => known.get(root) ?? ask(root);

async function ask(root: string): Promise<HostInfo> {
  const running = pending.get(root);
  if (running) return running;
  const request = (async () => {
    const reply = await api.workspaceGitAction<Partial<HostInfo> | undefined>(root, { action: 'hostInfo' });
    const info: HostInfo = {
      host: reply?.host?.can ? reply.host : reply?.host === null ? null : GITHUB,
      trackers: Array.isArray(reply?.trackers) ? reply.trackers : [],
    };
    known.set(root, info);
    return info;
  })().finally(() => pending.delete(root));
  pending.set(root, request);
  return request;
}

/** Accounts, trackers or remotes changed, so every open view asks again. */
export function hostsChanged() {
  known.clear();
  listeners.forEach((listener) => listener());
}

/** The service that holds a repository, and the issue trackers connected to it. */
export function useHostInfo(root?: string) {
  const [info, setInfo] = useState(() => (root ? known.get(root) : undefined));
  const load = useCallback(async () => {
    if (!root) return;
    setInfo(await ask(root));
  }, [root]);
  useEffect(() => {
    let active = true;
    setInfo(root ? known.get(root) : undefined);
    const update = () => {
      if (!root) return;
      ask(root).then((value) => { if (active) setInfo(value); }).catch(() => { /* The list itself reports what is wrong. */ });
    };
    update();
    listeners.add(update);
    return () => { active = false; listeners.delete(update); };
  }, [root]);
  return { info, load };
}

/** Run an action on the repository's host, or on a connected tracker. */
export function hostAction<T>(root: string, request: GitAction, tracker?: string) {
  return tracker ? api.workspaceGitAction<T>(root, request, tracker) : api.workspaceGitAction<T>(root, request);
}

/** GitLab says merge request. Everybody else says pull request. */
export function pullWord(kind?: HostKind) {
  return kind === 'gitlab'
    ? { one: 'merge request', many: 'merge requests', short: 'MR' }
    : { one: 'pull request', many: 'pull requests', short: 'PR' };
}
export const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/** "#12", or the name a tracker gives the issue. */
export const itemName = (item: { number: number; key?: string | null }) => item.key || `#${item.number}`;

/** The number in the address of a new item: `/pull/12`, `/issues/12`, `/browse/ENG-12` or `/issue/ENG-12/title`. */
export function numberFromUrl(url?: string | null) {
  const parts = url?.trim().split(/[?#]/)[0].split('/').filter(Boolean) ?? [];
  for (const part of parts.slice(-2).reverse()) {
    const found = /^(?:[A-Z][A-Z0-9_]*-)?(\d+)$/i.exec(part);
    if (found) return Number(found[1]) || undefined;
  }
  return undefined;
}
