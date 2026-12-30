import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { GIT_BRANCH_CHANGED_EVENT } from '../lib/gitEvents';
import type { Conversation, Project, WorkspaceIndex } from '../lib/types';

/** The checked-out branch of every project that has threads, while shown. */
export function useProjectBranches(shown: boolean, conversations: Conversation[], workspace: WorkspaceIndex) {
  const [branches, setBranches] = useState<Record<string, string>>({});
  const checkoutIds = useMemo(() => {
    if (!shown) return '[]';
    const assigned = new Set(conversations.map(c => workspace.tasks[c.id]?.projectId));
    return JSON.stringify(workspace.projects.filter(p => assigned.has(p.id)).map(p => p.id).sort());
  }, [shown, conversations, workspace.tasks, workspace.projects]);
  useEffect(() => {
    if (!shown || !nativeAvailable || !api.projectBranches || checkoutIds === '[]') return;
    const ids: string[] = JSON.parse(checkoutIds);
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      const next = await api.projectBranches(ids).catch(() => ({}));
      if (request === revision) setBranches(next);
    };
    void refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener(GIT_BRANCH_CHANGED_EVENT, refresh);
    return () => {
      revision++;
      window.removeEventListener('focus', refresh);
      window.removeEventListener(GIT_BRANCH_CHANGED_EVENT, refresh);
    };
  }, [shown, checkoutIds]);
  return branches;
}

/** The repository each project folder belongs to, while threads are grouped by it. */
export function useProjectRepositories(shown: boolean, projects: Project[], onError: (message: string) => void) {
  const [repos, setRepos] = useState<Record<string, string>>({});
  const [repoLoading, setRepoLoading] = useState(false);
  const projectPaths = useMemo(() => shown
    ? JSON.stringify(projects.map(p => [p.id, p.path])) : '', [shown, projects]);
  useEffect(() => {
    if (!shown || !nativeAvailable) return;
    let stale = false;
    setRepoLoading(true);
    api.projectRepositories().then(result => {
      if (!stale) setRepos(result);
    }).catch(reason => {
      if (!stale) { setRepos({}); onError(errorMessage(reason)); }
    }).finally(() => { if (!stale) setRepoLoading(false); });
    return () => { stale = true; };
  }, [shown, projectPaths]);
  return { repos, repoLoading };
}
