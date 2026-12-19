import { useEffect, useState } from 'react';
import { CircleDot, ExternalLink, GitPullRequest, RefreshCw, Search } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { isPlainPrimaryClick } from '../lib/sidebarLinks';
import { useSidebarRouter } from '../lib/sidebarContext';
import type { Project } from '../lib/types';
import './ActivitySettings.css';

interface Item {
  number: number;
  title: string;
  url: string;
  author?: { login: string };
  labels: { name: string }[];
  updatedAt: string;
  createdAt: string;
  additions?: number;
  deletions?: number;
  isDraft?: boolean;
}

export function GitHubSettings({
  pulls,
  root,
  projects,
}: {
  pulls: boolean;
  root?: string;
  projects: Project[];
}) {
  const title = pulls ? 'Pull requests' : 'Issues';
  const Icon = pulls ? GitPullRequest : CircleDot;
  const sidebar = useSidebarRouter();
  const [path, setPath] = useState(root || projects[0]?.path);
  const [items, setItems] = useState<Item[]>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('updatedAt');
  const [label, setLabel] = useState('');
  const [revision, refresh] = useState(0);

  useEffect(() => {
    if (!nativeAvailable || !path) return;
    let active = true;
    setError('');
    setItems(undefined);
    api
      .workspaceGitAction<{ issues: Item[]; pullRequests: Item[] }>(path, {
        action: pulls ? 'ghPullRequests' : 'ghIssues',
      })
      .then((data) => {
        if (!active) return;
        const rows = pulls ? data.pullRequests : data.issues;
        setItems(rows);
        setLabel((old) => (rows.some((item) => item.labels.some((l) => l.name === old)) ? old : ''));
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [path, pulls, revision]);

  const labels = Array.from(new Set(items?.flatMap((item) => item.labels.map((l) => l.name)))).sort();
  const visible = items
    ?.filter(
      (item) =>
        (!label || item.labels.some((l) => l.name === label)) &&
        [item.title, '#' + item.number, item.author?.login, ...item.labels.map((l) => l.name)]
          .join(' ')
          .toLowerCase()
          .includes(query.toLowerCase().trim()),
    )
    .sort((a, b) =>
      sort === 'updatedAt'
        ? b.updatedAt.localeCompare(a.updatedAt)
        : sort === 'new'
          ? b.number - a.number
          : a.number - b.number,
    );

  return (
    <div className="settings-page activity-page">
      <div className="page-heading">
        <h1>{title}</h1>
      </div>
      {!nativeAvailable || !path ? (
        <p>Open a GitHub project in the desktop app to see {title.toLowerCase()}.</p>
      ) : (
        <>
          <div className="activity-toolbar">
            <label className="activity-search">
              <Search size={16} />
              <input
                type="search"
                aria-label={'Search ' + title.toLowerCase()}
                placeholder={'Search ' + title.toLowerCase()}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="updatedAt">Recently updated</option>
              <option value="new">Newest</option>
              <option value="old">Oldest</option>
            </select>
            <select aria-label="Filter by label" value={label} onChange={(e) => setLabel(e.target.value)}>
              <option value="">All labels</option>
              {labels.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
            <select
              aria-label="Project"
              value={path}
              onChange={(e) => {
                setPath(e.target.value);
                setLabel('');
              }}
            >
              {root && !projects.some((p) => p.path === root) && <option value={root}>{root}</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.path}>
                  {p.name}
                </option>
              ))}
            </select>
            <button aria-label="Refresh" disabled={!items && !error} onClick={() => refresh((n) => n + 1)}>
              <RefreshCw size={15} />
            </button>
          </div>
          {error ? (
            <p role="alert">{error}</p>
          ) : !visible ? (
            <p role="status">Loading from GitHub…</p>
          ) : (
            <>
              <p>
                GitHub · {visible.length} open {title.toLowerCase()}
                {items?.length === 100 && ' · Showing the latest 100'}
              </p>
              {!visible.length && (
                <p>
                  {items?.length
                    ? 'No matches. Try a different search or label.'
                    : 'No open ' + title.toLowerCase() + '.'}
                </p>
              )}
              {visible.map((item) => (
                <a
                  className="activity-item"
                  key={item.number}
                  href={/^https:\/\//i.test(item.url) ? item.url : undefined}
                  target="_blank"
                  rel="noreferrer"
                  onClick={sidebar && /^https:\/\//i.test(item.url) ? event => {
                    if (!isPlainPrimaryClick(event)) return;
                    event.preventDefault();
                    sidebar.openLink(item.url, {
                      title: `${pulls ? 'PR' : 'Issue'} #${item.number}`,
                      linkKind: pulls ? 'pr' : 'issue',
                    });
                  } : undefined}
                >
                  <Icon size={17} />
                  <div>
                    <small>#{item.number} </small>
                    {item.title}
                    <div className="activity-meta">
                      {item.isDraft && 'Draft · '}
                      {item.author?.login}
                      {item.labels.map((l) => (
                        <span key={l.name}>{l.name}</span>
                      ))}
                    </div>
                  </div>
                  <small>
                    {pulls && (
                      <>
                        +{item.additions} −{item.deletions}
                        <br />
                      </>
                    )}
                    {new Date(item.updatedAt).toLocaleDateString()}
                  </small>
                  <ExternalLink size={13} />
                </a>
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}
