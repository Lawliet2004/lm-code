import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, CircleDot, GitBranch, GitPullRequest } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { useAutoSync, useGitSync } from '../lib/gitSync';
import type { GitHubListPage, GitReview } from '../lib/types';

export type RepositoryPage = 'git' | 'issues' | 'pull-requests';

/** Where a project's repository stands, with a way into each Git page. */
export function ProjectRepository({ root, onOpen }: { root: string; onOpen: (page: RepositoryPage, root: string) => void }) {
  const [git, setGit] = useState<GitReview>();
  const [error, setError] = useState('');
  const [counts, setCounts] = useState<{ issues?: number | null; pulls?: number | null }>({});
  const latest = useRef(0);
  const load = useCallback(async () => {
    const id = ++latest.current;
    try {
      const value = await api.workspaceGit(undefined, root);
      if (id !== latest.current) return;
      setGit(value);
      setError('');
    } catch (e) {
      if (id === latest.current) setError(errorMessage(e));
    }
  }, [root]);
  useEffect(() => {
    if (!nativeAvailable) return;
    void load();
    return () => { latest.current++; };
  }, [load]);
  useGitSync(root, () => void load());

  const online = !!git?.ghAvailable && !!git.remotes?.length;
  const active = useRef(true);
  const countRequest = useRef(0);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const loadCounts = useCallback(async () => {
    const request = ++countRequest.current;
    // Not every remote is on GitHub, so a failure only leaves the counts out.
    const [issues, pulls] = await Promise.allSettled([
      api.workspaceGitAction<GitHubListPage>(root, { action: 'ghIssues' }),
      api.workspaceGitAction<GitHubListPage>(root, { action: 'ghPullRequests' }),
    ]);
    if (!active.current || request !== countRequest.current) return;
    setCounts({
      issues: issues.status === 'fulfilled' ? issues.value.counts?.open : undefined,
      pulls: pulls.status === 'fulfilled' ? pulls.value.counts?.open : undefined,
    });
  }, [root]);
  useEffect(() => {
    let current = true;
    if (!online) setCounts({});
    else void api.getOfflineMode().then(offline => {
      if (current && !offline) return loadCounts();
    }).catch(() => { if (current) setCounts({}); });
    return () => { current = false; countRequest.current++; };
  }, [online, loadCounts]);
  useAutoSync(loadCounts, 120_000, online);

  const changed = git?.files?.length ?? 0;
  const state = error ? error
    : !git ? 'Reading repository…'
    : git.repository === false ? 'This folder is not a Git repository yet.'
    : [
        changed ? `${changed} changed ${changed === 1 ? 'file' : 'files'}` : 'No local changes',
        git.ahead ? `${git.ahead} to push` : '',
        git.behind ? `${git.behind} to pull` : '',
        git.upstream ? '' : 'not published',
      ].filter(Boolean).join(' · ');
  const count = (value: number | null | undefined, one: string, many: string) =>
    value == null ? `Browse ${many}` : value === 0 ? `No open ${many}` : `${value.toLocaleString()} open ${value === 1 ? one : many}`;
  const rows = [
    { page: 'git' as const, icon: GitBranch, title: git?.branch || 'Source control', text: state, shown: true },
    { page: 'pull-requests' as const, icon: GitPullRequest, title: 'Pull requests', text: count(counts.pulls, 'pull request', 'pull requests'), shown: online },
    { page: 'issues' as const, icon: CircleDot, title: 'Issues', text: count(counts.issues, 'issue', 'issues'), shown: online },
  ];
  return (
    <section className="projects-section" aria-labelledby="projects-repository-heading">
      <h2 id="projects-repository-heading" className="projects-section-heading">Repository</h2>
      <div className="projects-card">
        {rows.filter(row => row.shown).map(row => (
          <button key={row.page} type="button" className="projects-row projects-repo-row" onClick={() => onOpen(row.page, root)}>
            <row.icon size={17} aria-hidden="true" />
            <span className="projects-row-copy">
              <span className="projects-row-title">{row.title}</span>
              <span className="projects-row-desc">{row.text}</span>
            </span>
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        ))}
      </div>
    </section>
  );
}
