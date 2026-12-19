import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronRight,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  RefreshCw,
} from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { isPlainPrimaryClick } from '../lib/sidebarLinks';
import { useSidebarRouter } from '../lib/sidebarContext';
import type { GitAction, GitPullRequest as GitPrItem, GitReview } from '../lib/types';

export interface GitUiPreferences {
  diffLayout: 'unified' | 'split';
  stashIncludeUntracked: boolean;
}

const GIT_PREFS_KEY = 'lmcode-git-prefs';

export function readGitPreferences(): GitUiPreferences {
  try {
    const raw = localStorage.getItem(GIT_PREFS_KEY);
    if (!raw) return { diffLayout: 'unified', stashIncludeUntracked: true };
    const parsed = JSON.parse(raw) as Partial<GitUiPreferences>;
    return {
      diffLayout: parsed.diffLayout === 'split' ? 'split' : 'unified',
      stashIncludeUntracked: parsed.stashIncludeUntracked !== false,
    };
  } catch {
    return { diffLayout: 'unified', stashIncludeUntracked: true };
  }
}

export function saveGitPreferences(prefs: GitUiPreferences) {
  try {
    localStorage.setItem(GIT_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors in restricted webviews.
  }
}

export function GitSettings({
  root,
  onOpenReview,
  onOpenWorktrees,
}: {
  root?: string;
  onOpenReview: () => void;
  onOpenWorktrees?: () => void;
}) {
  const [git, setGit] = useState<GitReview | null>(null);
  const [error, setError] = useState('');
  const sidebar = useSidebarRouter();
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [identityName, setIdentityName] = useState('');
  const [identityEmail, setIdentityEmail] = useState('');
  const [prefs, setPrefs] = useState<GitUiPreferences>(() => readGitPreferences());
  const [prs, setPrs] = useState<GitPrItem[] | null>(null);

  const loadRepo = useCallback(async () => {
    if (!nativeAvailable || !root) return;
    setLoading(true);
    setError('');
    try {
      const value = await api.workspaceGit(undefined, root);
      setGit(value);
      setIdentityName(value.identity?.name ?? '');
      setIdentityEmail(value.identity?.email ?? '');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [root]);

  useEffect(() => {
    setGit(null);
    setPrs(null);
    setNotice('');
    void loadRepo();
  }, [loadRepo]);

  async function runAction(request: GitAction, successText: string) {
    if (!root) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      if (request.action === 'ghPullRequests') {
        const result = await api.workspaceGitAction<{ pullRequests: GitPrItem[] }>(root, request);
        setPrs(result.pullRequests ?? []);
      } else {
        const updated = await api.workspaceGitAction(root, request);
        setGit(updated);
        if (updated.identity) {
          setIdentityName(updated.identity.name ?? '');
          setIdentityEmail(updated.identity.email ?? '');
        }
        setNotice(successText);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  function updatePrefs(patch: Partial<GitUiPreferences>) {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    saveGitPreferences(next);
  }

  const isRepo = git && git.repository !== false;
  const syncLabel = isRepo && git.upstream
    ? `${git.upstream} · ↑${git.ahead ?? 0} ↓${git.behind ?? 0}`
    : isRepo
      ? 'No upstream tracking branch'
      : '';

  const status = !root
    ? 'Choose a workspace to inspect a repository.'
    : loading && !git
      ? 'Inspecting repository…'
      : git
        ? git.repository === false
          ? 'This workspace is not a Git repository.'
          : `${git.branch || 'Detached HEAD'} · ${git.files?.length || 0} changed files`
        : '';

  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1>Source control &amp; Git</h1>
        <p>Manage local repositories, remote sync, commit identity, and pull requests.</p>
      </div>

      {!nativeAvailable ? (
        <p className="catalog-notice">Git operations are available in the desktop application.</p>
      ) : (
        <>
          <section className="preference-section" aria-labelledby="git-repo-heading">
            <div className="preference-section-heading">
              <h2 id="git-repo-heading">Repository</h2>
            </div>
            <div className="preference-group">
              <div className="preference-row">
                <div className="preference-copy">
                  <span className="preference-title">Current repository</span>
                  <span className="preference-desc">
                    {root || 'No workspace selected.'}
                    {status && ` — ${status}`}
                  </span>
                  {syncLabel && <span className="preference-desc">{syncLabel}</span>}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {root && git?.repository === false && (
                    <button
                      type="button"
                      className="primary"
                      disabled={loading}
                      onClick={() => void runAction({ action: 'init' }, 'Git repository initialized.')}
                    >
                      <GitBranch size={14} /> Initialize Git
                    </button>
                  )}
                  {root && (
                    <button
                      type="button"
                      className="secondary"
                      aria-label="Refresh repository"
                      disabled={loading}
                      onClick={() => void loadRepo()}
                    >
                      <RefreshCw size={14} /> Refresh
                    </button>
                  )}
                </div>
              </div>

              {isRepo && (
                <div className="preference-row">
                  <div className="preference-copy">
                    <span className="preference-title">Remote sync</span>
                    <span className="preference-desc">
                      {git.remotes?.length
                        ? git.remotes.map(r => `${r.name} (${r.url})`).join(', ')
                        : 'No remotes configured.'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="secondary"
                      disabled={loading || !git.remotes?.length}
                      onClick={() => void runAction({ action: 'fetch' }, 'Fetched remotes.')}
                    >
                      <RefreshCw size={14} /> Fetch
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={loading || !git.remotes?.length}
                      onClick={() => void runAction({ action: 'pull' }, 'Pulled fast-forward changes.')}
                    >
                      <ArrowDownToLine size={14} /> Pull
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={loading || !git.remotes?.length}
                      onClick={() =>
                        void runAction(
                          {
                            action: 'push',
                            remote: !git.upstream ? git.remotes?.[0]?.name : undefined,
                            branch: !git.upstream && git.branch ? git.branch : undefined,
                            setUpstream: !git.upstream,
                          },
                          'Pushed commits to remote.',
                        )
                      }
                    >
                      <ArrowUpFromLine size={14} /> Push
                    </button>
                  </div>
                </div>
              )}

              <button
                type="button"
                className="preference-row preference-nav"
                aria-labelledby="git-review-title"
                aria-describedby="git-review-desc"
                onClick={onOpenReview}
              >
                <span className="preference-copy">
                  <span className="preference-title" id="git-review-title">
                    Open repository review
                  </span>
                  <span className="preference-desc" id="git-review-desc">
                    Stage, unstage, discard, stash, commit, amend, and inspect branch history.
                  </span>
                </span>
                <ChevronRight size={17} className="preference-nav-chevron" />
              </button>

              {onOpenWorktrees && (
                <button
                  type="button"
                  className="preference-row preference-nav"
                  onClick={onOpenWorktrees}
                >
                  <span className="preference-copy">
                    <span className="preference-title">Manage worktrees</span>
                    <span className="preference-desc">
                      {isRepo
                        ? `${git.worktrees?.length ?? 1} worktree(s) registered in this repository.`
                        : 'Work on multiple branches in parallel isolated folders.'}
                    </span>
                  </span>
                  <ChevronRight size={17} className="preference-nav-chevron" />
                </button>
              )}
            </div>
          </section>

          {isRepo && (
            <section className="preference-section" aria-labelledby="git-identity-heading">
              <div className="preference-section-heading">
                <h2 id="git-identity-heading">Repository identity</h2>
              </div>
              <div className="preference-group">
                <form
                  className="preference-row preference-row-block"
                  onSubmit={event => {
                    event.preventDefault();
                    void runAction(
                      { action: 'setIdentity', name: identityName, email: identityEmail },
                      'Updated local repository Git identity.',
                    );
                  }}
                >
                  <div className="field-pair" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <label>
                      <span className="preference-title">Author name</span>
                      <input
                        type="text"
                        aria-label="Git user name"
                        value={identityName}
                        maxLength={200}
                        placeholder="Your Name"
                        onChange={e => setIdentityName(e.target.value)}
                      />
                    </label>
                    <label>
                      <span className="preference-title">Author email</span>
                      <input
                        type="email"
                        aria-label="Git user email"
                        value={identityEmail}
                        maxLength={200}
                        placeholder="you@example.com"
                        onChange={e => setIdentityEmail(e.target.value)}
                      />
                    </label>
                  </div>
                  <div>
                    <button
                      type="submit"
                      className="secondary"
                      disabled={loading || !identityName.trim() || !identityEmail.trim()}
                    >
                      Save local identity
                    </button>
                  </div>
                </form>
              </div>
            </section>
          )}

          {isRepo && (
            <section className="preference-section" aria-labelledby="git-pr-heading">
              <div className="preference-section-heading">
                <h2 id="git-pr-heading">Pull requests (GitHub CLI)</h2>
              </div>
              <div className="preference-group">
                <div className="preference-row">
                  <div className="preference-copy">
                    <span className="preference-title">GitHub CLI status</span>
                    <span className="preference-desc">
                      {git.ghAvailable
                        ? 'gh CLI detected on PATH. Inspect open pull requests for this repository.'
                        : 'Install GitHub CLI (gh) to inspect pull requests directly from LM Code.'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="secondary"
                    disabled={loading || !git.ghAvailable}
                    onClick={() => void runAction({ action: 'ghPullRequests' }, '')}
                  >
                    <GitPullRequest size={14} /> Load open PRs
                  </button>
                </div>
                {prs && (
                  <div className="preference-row preference-row-block">
                    {prs.length === 0 ? (
                      <span className="preference-desc">No open pull requests found.</span>
                    ) : (
                      <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>
                        {prs.map(pr => (
                          <li key={pr.number}>
                            <strong>#{pr.number}</strong> {pr.title}{' '}
                            <span className="preference-desc">
                              ({pr.headRefName}{pr.author?.login ? ` · @${pr.author.login}` : ''})
                            </span>{' '}
                            {pr.url && (
                              <a
                                href={pr.url}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={`Open PR #${pr.number}`}
                                onClick={sidebar && /^https?:\/\//i.test(pr.url) ? event => {
                                  if (!isPlainPrimaryClick(event)) return;
                                  event.preventDefault();
                                  sidebar.openLink(pr.url, { title: `PR #${pr.number}`, linkKind: 'pr' });
                                } : undefined}
                              >
                                <ExternalLink size={12} />
                              </a>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}

          <section className="preference-section" aria-labelledby="git-prefs-heading">
            <div className="preference-section-heading">
              <h2 id="git-prefs-heading">Diff &amp; stash defaults</h2>
            </div>
            <div className="preference-group">
              <div className="preference-row">
                <div className="preference-copy">
                  <span className="preference-title">Default diff layout</span>
                  <span className="preference-desc">Choose how file diffs render in repository review.</span>
                </div>
                <select
                  aria-label="Default diff layout"
                  value={prefs.diffLayout}
                  onChange={e => updatePrefs({ diffLayout: e.target.value === 'split' ? 'split' : 'unified' })}
                >
                  <option value="unified">Unified</option>
                  <option value="split">Split</option>
                </select>
              </div>
              <label className="preference-row">
                <span className="preference-copy">
                  <span className="preference-title">Include untracked files when stashing</span>
                  <span className="preference-desc">Pass -u when creating a new Git stash entry.</span>
                </span>
                <input
                  type="checkbox"
                  checked={prefs.stashIncludeUntracked}
                  onChange={e => updatePrefs({ stashIncludeUntracked: e.target.checked })}
                />
              </label>
            </div>
          </section>
        </>
      )}

      {notice && (
        <p role="status" className="catalog-notice">
          {notice}
        </p>
      )}
      {error && (
        <p className="error-banner" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
