import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, ExternalLink, FolderGit2, MessageSquare, Plus, Search } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { formatRelativeTime } from '../lib/relativeTime';
import { isPlainPrimaryClick } from '../lib/sidebarLinks';
import { useSidebarRouter } from '../lib/sidebarContext';
import type { GitHubListItem, GitHubListPage, GitReview, Project } from '../lib/types';
import { useAutoSync } from '../lib/gitSync';
import { GitHubAccount } from './GitHubAccount';
import { Avatar, CheckMark, Label, SyncStatus } from './GitHubParts';
import { IssueDetail, itemState, PullRequestDetail, StateIcon } from './GitHubDetail';
import './GitHub.css';

const REVIEW: Record<string, { text: string; tone: string }> = {
  APPROVED: { text: 'Approved', tone: 'good' },
  CHANGES_REQUESTED: { text: 'Changes requested', tone: 'error' },
  REVIEW_REQUIRED: { text: 'Review required', tone: 'warn' },
};
type Filter = 'open' | 'closed' | 'merged';
type Sort = 'updated' | 'newest' | 'oldest';
type List = { items: GitHubListItem[]; next?: string | null; counts?: GitHubListPage['counts']; repo?: GitHubListPage['repo']; at: number };

// Coming back to a list shows it at once, then updates it in the background.
const seen = new Map<string, List>();

/** Put a fresh first page in front of the older pages that were already loaded. */
function mergeFirstPage(old: List | undefined, fresh: List, sort: Sort): List {
  if (!old || !fresh.next || old.items.length <= fresh.items.length) return fresh;
  const key = (item: GitHubListItem) => (sort === 'updated' ? item.updatedAt : item.createdAt);
  const edge = key(fresh.items[fresh.items.length - 1]);
  const numbers = new Set(fresh.items.map((item) => item.number));
  // A row that sorts inside the fresh page but is missing from it has left this list.
  const older = old.items.filter((item) => !numbers.has(item.number) && (sort === 'oldest' ? key(item) > edge : key(item) < edge));
  return { ...fresh, items: [...fresh.items, ...older], next: older.length ? old.next : fresh.next };
}

function CreateForm({ pulls, root, onClose, onCreated }: { pulls: boolean; root: string; onClose: () => void; onCreated: (number?: number) => void }) {
  const [git, setGit] = useState<GitReview>();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [base, setBase] = useState('');
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!pulls) return;
    let active = true;
    api.workspaceGit(undefined, root).then((value) => { if (active) setGit(value); }).catch((e) => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, [pulls, root]);
  const uncommitted = git?.files?.length ?? 0;
  async function submit() {
    setBusy(true);
    setError('');
    try {
      const { url } = await api.workspaceGitAction<{ url?: string }>(
        root,
        pulls
          ? { action: 'ghPullRequestCreate', title: title.trim(), body, base: base || undefined, draft }
          : { action: 'ghIssueCreate', title: title.trim(), body },
      );
      onCreated(Number(url?.match(/\/(\d+)\s*$/)?.[1]) || undefined);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <form className="gh-create" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      {pulls && (
        <div className="gh-create-branches">
          <span>From <code>{git?.branch || '…'}</code> into</span>
          <select aria-label="Base branch" value={base} onChange={(e) => setBase(e.target.value)}>
            <option value="">Default branch</option>
            {git?.branches.filter((name) => name !== git.branch).map((name) => <option key={name}>{name}</option>)}
          </select>
          <label><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Draft</label>
        </div>
      )}
      <input aria-label="Title" placeholder="Title" maxLength={256} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
      <textarea aria-label="Description" placeholder="Description (Markdown)" rows={5} value={body} onChange={(e) => setBody(e.target.value)} />
      {uncommitted > 0 && <p className="gh-muted">{uncommitted} uncommitted {uncommitted === 1 ? 'file is' : 'files are'} not part of this pull request.</p>}
      {error && <p role="alert" className="error-banner">{error}</p>}
      <div className="gh-create-actions">
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy || !title.trim() || (pulls && !git?.branch)}>
          {busy ? 'Creating…' : pulls ? 'Push branch and create' : 'Create issue'}
        </button>
      </div>
    </form>
  );
}

export function GitHubSettings({
  pulls,
  root,
  chatRoot,
  conversation,
  projects,
  onStartInChat,
}: {
  pulls: boolean;
  root?: string;
  projects: Project[];
  /** The current chat's folder. Only its items can be sent to that chat. */
  chatRoot?: string;
  conversation?: string | null;
  onStartInChat?: (prompt: string) => void;
}) {
  const title = pulls ? 'Pull requests' : 'Issues';
  const sidebar = useSidebarRouter();
  const [path, setPath] = useState(root || projects[0]?.path);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>('updated');
  const [label, setLabel] = useState('');
  const [filter, setFilter] = useState<Filter>('open');
  const [selected, setSelected] = useState<number>();
  const [creating, setCreating] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [more, setMore] = useState(false);
  const key = JSON.stringify([path, pulls, filter, sort, label, search]);
  const [shown, setShown] = useState<{ key: string; list?: List }>({ key, list: seen.get(key) });
  const list = shown.key === key ? shown.list : seen.get(key);
  const scope = JSON.stringify([path, pulls]).slice(0, -1);
  const sameState = (other: string) => other.startsWith(JSON.stringify([path, pulls, filter]).slice(0, -1));
  const latest = useRef(0);

  // GitHub searches the whole repository, so wait for a pause in typing.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 350);
    return () => clearTimeout(timer);
  }, [query]);

  const request = useCallback(async (after?: string): Promise<List> => {
    const words = [label && `label:"${label.replace(/"/g, '')}"`, search].filter(Boolean).join(' ');
    const options = { ...(words && { search: words }), ...(sort !== 'updated' && { sort }), ...(after && { after }) };
    const page = await api.workspaceGitAction<GitHubListPage>(
      path!,
      pulls
        ? { action: 'ghPullRequests', ...(filter !== 'open' && { state: filter }), ...options }
        : { action: 'ghIssues', ...(filter !== 'open' && { state: 'closed' as const }), ...options },
    );
    return { items: (pulls ? page.pullRequests : page.issues) ?? [], next: page.next, counts: page.counts, repo: page.repo, at: Date.now() };
  }, [path, pulls, filter, sort, label, search]);

  const load = useCallback(async () => {
    if (!nativeAvailable || !path) return;
    const id = ++latest.current;
    setSyncing(true);
    try {
      const fresh = await request();
      if (id !== latest.current) return;
      const next = mergeFirstPage(seen.get(key), fresh, sort);
      seen.set(key, next);
      if (seen.size > 40) seen.delete(seen.keys().next().value!);
      setShown({ key, list: next });
      setError('');
    } catch (e) {
      if (id === latest.current) setError(errorMessage(e));
    } finally {
      if (id === latest.current) setSyncing(false);
    }
  }, [path, key, request, sort]);

  useEffect(() => {
    setError('');
    void load();
    return () => { latest.current++; };
  }, [load]);
  useAutoSync(load, 45_000, !!path && !more);

  async function loadMore() {
    if (!list?.next || more) return;
    const id = ++latest.current;
    setSyncing(false);
    setMore(true);
    try {
      const page = await request(list.next);
      if (id !== latest.current) return;
      const numbers = new Set(list.items.map((item) => item.number));
      const next = { ...list, items: [...list.items, ...page.items.filter((item) => !numbers.has(item.number))], next: page.next };
      seen.set(key, next);
      setShown({ key, list: next });
    } catch (e) {
      if (id === latest.current) setError(errorMessage(e));
    } finally {
      setMore(false);
    }
  }

  // Names from every list loaded for this project, so filtering does not empty the menu.
  const loaded = [...seen].filter(([other]) => other.startsWith(scope)).flatMap(([, value]) => value.items);
  const labels = Array.from(new Set([label, ...loaded.flatMap((item) => item.labels.map((l) => l.name))].filter(Boolean))).sort();
  const words = query.trim().toLowerCase();
  // Until GitHub answers, narrow the rows already on screen.
  const settled = !!list && words === search.toLowerCase();
  const preview = settled ? undefined : (list ?? (sameState(shown.key) ? shown.list : undefined))?.items.filter((item) =>
    (!label || item.labels.some((l) => l.name === label))
    && [item.title, '#' + item.number, item.author?.login, item.headRefName].join(' ').toLowerCase().includes(words));
  // An empty preview proves nothing: the match may be on a page not loaded yet.
  const visible = settled ? list.items : preview?.length ? preview : undefined;

  if (selected && path) {
    const Detail = pulls ? PullRequestDetail : IssueDetail;
    return (
      <div className="settings-page github-page">
        <Detail conversation={path === chatRoot ? conversation : null} key={path + selected} root={path} number={selected} onBack={() => setSelected(undefined)} onChanged={() => void load()}
          onStartInChat={path === chatRoot ? onStartInChat : undefined} />
      </div>
    );
  }

  return (
    <div className="settings-page github-page">
      <div className="page-heading gh-heading">
        <div>
          <h1>{title}</h1>
          {list?.repo && <p className="gh-repo"><FolderGit2 size={13} aria-hidden="true" /> {list.repo.nameWithOwner}</p>}
        </div>
        {nativeAvailable && path && (
          <div className="gh-heading-actions">
            <GitHubAccount key={path} root={path} onChanged={() => {
              // Another account may not see the same repository.
              for (const other of [...seen.keys()]) if (other.startsWith(JSON.stringify([path]).slice(0, -1))) seen.delete(other);
              void load();
            }} />
            <SyncStatus at={list?.at} busy={syncing} failed={!!error} onSync={() => void load()} />
            {!creating && (
              <button type="button" className="primary" onClick={() => setCreating(true)}>
                <Plus size={15} aria-hidden="true" /> {pulls ? 'New pull request' : 'New issue'}
              </button>
            )}
          </div>
        )}
      </div>
      {!nativeAvailable || !path ? (
        <p className="gh-muted">Open a GitHub project in the desktop app to see {title.toLowerCase()}.</p>
      ) : (
        <>
          {creating && (
            <CreateForm key={path} pulls={pulls} root={path} onClose={() => setCreating(false)}
              onCreated={(number) => { setCreating(false); void load(); setSelected(number); }} />
          )}
          <div className="gh-toolbar">
            <label className="gh-search">
              <Search size={15} aria-hidden="true" />
              <input type="search" aria-label={'Search ' + title.toLowerCase()} placeholder={`Search all ${title.toLowerCase()}`}
                maxLength={150} value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            <select aria-label="Project" value={path} onChange={(e) => { setPath(e.target.value); setLabel(''); }}>
              {root && !projects.some((p) => p.path === root) && <option value={root}>{root.split(/[\\/]/).filter(Boolean).pop()}</option>}
              {projects.map((p) => <option key={p.id} value={p.path}>{p.name}</option>)}
            </select>
          </div>
          <div className="gh-board">
            <div className="gh-board-bar">
              <div className="gh-states" role="group" aria-label="State">
                {(pulls ? (['open', 'merged', 'closed'] as const) : (['open', 'closed'] as const)).map((state) => (
                  <button key={state} type="button" aria-pressed={filter === state} aria-label={state[0].toUpperCase() + state.slice(1)} onClick={() => setFilter(state)}>
                    <StateIcon pull={pulls} state={state} size={14} />
                    {state[0].toUpperCase() + state.slice(1)}
                    {list?.counts?.[state] != null && <small>{list.counts[state]!.toLocaleString()}</small>}
                  </button>
                ))}
              </div>
              <div className="gh-filters">
                <select aria-label="Filter by label" value={label} onChange={(e) => setLabel(e.target.value)}>
                  <option value="">All labels</option>
                  {labels.map((name) => <option key={name}>{name}</option>)}
                </select>
                <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                  <option value="updated">Recently updated</option>
                  <option value="newest">Newest</option>
                  <option value="oldest">Oldest</option>
                </select>
              </div>
            </div>
            {error && <p role="alert" className="error-banner">{error}</p>}
            {!visible ? (
              !error && <div role="status" className="gh-skeleton"><span className="sr-only">Loading from GitHub…</span><i /><i /><i /><i /></div>
            ) : !visible.length ? (
              <div className="gh-empty">
                <StateIcon pull={pulls} state={filter} size={26} />
                <strong>{words || label ? 'Nothing matches' : `No ${filter} ${title.toLowerCase()}`}</strong>
                <span>{words || label ? 'Try a different search or label.' : 'New ones appear here by themselves.'}</span>
              </div>
            ) : (
              <ul className="gh-list">
                {visible.map((item) => {
                  const url = /^https:\/\//i.test(item.url) ? item.url : undefined;
                  const review = item.reviewDecision ? REVIEW[item.reviewDecision] : undefined;
                  return (
                    <li key={item.number}>
                      <button type="button" className="gh-row" onClick={() => setSelected(item.number)}>
                        <StateIcon pull={pulls} state={itemState(item)} />
                        <span className="gh-row-main">
                          <span className="gh-row-title">
                            {item.title}
                            {item.labels.map((l) => <Label key={l.name} label={l} />)}
                          </span>
                          <span className="gh-row-meta">
                            <span>#{item.number}</span>
                            {item.author?.login && <span className="gh-person"><Avatar login={item.author.login} size={16} /> {item.author.login}</span>}
                            <span>{formatRelativeTime(Date.parse(item.updatedAt))}</span>
                            {item.headRefName && <code className="gh-branch">{item.headRefName}{item.baseRefName && <><ArrowRight size={11} aria-label="into" />{item.baseRefName}</>}</code>}
                          </span>
                        </span>
                        <span className="gh-row-side">
                          {review && <span className="gh-label" data-tone={review.tone}>{review.text}</span>}
                          {pulls && item.additions != null && (
                            <span className="trace-diff-counts">
                              <span className="diff-added">+{item.additions.toLocaleString()}</span>
                              <span className="diff-removed">−{item.deletions?.toLocaleString()}</span>
                            </span>
                          )}
                          <CheckMark state={item.checks} />
                          {!!item.assignees?.length && <span className="gh-stack" title={`Assigned to ${item.assignees.map((a) => a.login).join(', ')}`}>{item.assignees.slice(0, 3).map((a) => <Avatar key={a.login} login={a.login} />)}</span>}
                          {!!item.commentsCount && <span className="gh-comments" title={`${item.commentsCount} comments`}><MessageSquare size={13} aria-hidden="true" /> {item.commentsCount}</span>}
                        </span>
                      </button>
                      <a className="gh-row-link" href={url} target="_blank" rel="noreferrer" aria-label={`Open ${item.title} on GitHub`} title="Open on GitHub"
                        onClick={sidebar && url ? event => {
                          if (!isPlainPrimaryClick(event)) return;
                          event.preventDefault();
                          sidebar.openLink(url, { title: `${pulls ? 'PR' : 'Issue'} #${item.number}`, linkKind: pulls ? 'pr' : 'issue' });
                        } : undefined}>
                        <ExternalLink size={14} />
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
            {list?.next && <button type="button" className="gh-more" disabled={more} onClick={() => void loadMore()}>{more ? 'Loading…' : 'Load more'}</button>}
          </div>
        </>
      )}
    </div>
  );
}
