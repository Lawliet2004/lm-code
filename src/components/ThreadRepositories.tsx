import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { allProjects } from '../lib/projects';
import { splitDiffByFile } from '../lib/splitDiff';
import { shortPath } from '../lib/shortPath';
import type { GitReview, LinkedRepository } from '../lib/types';
import { Select } from './ui/Select';

// The diff viewer brings the code highlighter, so it loads when a diff opens.
const PatchFiles = lazy(() => import('./BranchCompare').then(m => ({ default: m.PatchFiles })));

const MAX = 4;

/** Other repositories this thread may read and edit. Only the user adds them. */
export function ThreadRepositories({ conversationId, workspacePath, projectPath, busy, revision }: {
  conversationId: string; workspacePath: string; projectPath?: string; busy: boolean; revision: string;
}) {
  const [items, setItems] = useState<LinkedRepository[]>([]);
  const [projects, setProjects] = useState<{ name: string; path: string }[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [shown, setShown] = useState<{ path: string; review: GitReview | null } | null>(null);
  const request = useRef(0);

  async function load(paths?: string[]) {
    if (!api.threadRepositories) return;
    const id = ++request.current;
    if (paths) setSaving(true);
    try {
      const next = await api.threadRepositories(conversationId, paths);
      if (id === request.current && Array.isArray(next)) { setItems(next); setError(''); }
    } catch (e) { if (id === request.current) setError(errorMessage(e)); }
    finally { if (paths) setSaving(false); }
  }
  useEffect(() => {
    setItems([]); setShown(null); setError('');
    void api.workspaceIndex?.().then(index => setProjects(allProjects(index))).catch(() => {});
    return () => { request.current++; };
  }, [conversationId]);
  useEffect(() => { if (!busy) void load(); }, [conversationId, revision, busy]);

  async function show(path: string) {
    if (shown?.path === path) { setShown(null); return; }
    setShown({ path, review: null });
    try {
      const review = await api.workspaceGit(undefined, path);
      setShown(current => current?.path === path ? { path, review } : current);
    } catch (e) { setShown(null); setError(errorMessage(e)); }
  }

  const files = useMemo(() => shown?.review ? splitDiffByFile(shown.review.diff) : [], [shown?.review]);
  const paths = items.map(item => item.path);
  const available = projects.filter(project => project.path !== workspacePath && project.path !== projectPath && !paths.includes(project.path));
  if (!items.length && !available.length && !error) return null;
  return <section className="thread-details-section thread-repository" aria-label="Other repositories">
    <div className="thread-details-section-head"><span>Other repositories</span></div>
    {items.map(item => <div key={item.path} className="thread-repository">
      <div className="thread-repository-row">
        <span title={item.path}>{item.name}{' '}
          <small>{item.problem ? 'Unavailable' : [item.branch, item.changed ? `${item.changed} changed` : 'no changes'].filter(Boolean).join(' · ')}</small></span>
        {item.changed > 0 && <button type="button" className="secondary" aria-expanded={shown?.path === item.path}
          aria-label={`Review changes in ${item.name}`} onClick={() => void show(item.path)}>Review</button>}
        <button type="button" className="secondary" disabled={busy || saving} aria-label={`Remove ${item.name} from this thread`}
          onClick={() => void load(paths.filter(path => path !== item.path))}>Remove</button>
      </div>
      {shown?.path === item.path && (shown.review
        ? files.length ? <Suspense fallback={<p role="status">Reading changes…</p>}><PatchFiles files={files} /></Suspense> : <p className="thread-details-muted">There is no text difference to show. New files may be untracked.</p>
        : <p role="status">Reading changes…</p>)}
    </div>)}
    {available.length > 0 && items.length < MAX && <Select label="Add a repository to this thread" value="" placeholder="Add a repository…" align="start"
      className="thread-repository-add" disabled={busy || saving} searchable={available.length > 8} onChange={path => void load([...paths, path])}
      options={available.map(project => ({ value: project.path, label: project.name, hint: shortPath(project.path) }))} />}
    {items.length > 0 && <p className="thread-details-muted">API models can read and edit these with this thread&apos;s permissions. Connected agents such as Claude Code cannot see them.</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
