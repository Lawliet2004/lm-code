import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronRight,
  GitBranch,
  RefreshCw,
} from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { readGitPreferences, saveGitPreferences, type GitUiPreferences } from '../lib/gitPreferences';
import { useGitSync } from '../lib/gitSync';
import type { GitAction, GitReview } from '../lib/types';
import { requestClone } from '../lib/cloneRepository';
import { capital, pullWord, useHostInfo } from '../lib/repositoryHost';
import { SyncStatus } from './GitHubParts';
import { HostAccounts } from './HostAccounts';
import { PublishRepository } from './PublishRepository';
import './GitHub.css';
import './SourceControl.css';

export function GitSettings({
  root,
  onOpenReview,
  onOpenWorktrees,
  onOpenPulls,
  onOpenIssues,
}: {
  root?: string;
  /** Absent for a repository the current chat is not working in. */
  onOpenReview?: () => void;
  onOpenWorktrees?: () => void;
  onOpenPulls?: () => void;
  onOpenIssues?: () => void;
}) {
  const [git, setGit] = useState<GitReview | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [identityName, setIdentityName] = useState('');
  const [identityEmail, setIdentityEmail] = useState('');
  const [prefs, setPrefs] = useState<GitUiPreferences>(() => readGitPreferences());
  const [syncedAt, setSyncedAt] = useState<number>();
  const latest = useRef(0);

  const loadRepo = useCallback(async (quiet = false) => {
    if (!nativeAvailable || !root) return;
    const id = ++latest.current;
    if (!quiet) { setLoading(true); setError(''); }
    try {
      const value = await api.workspaceGit(undefined, root);
      if (id !== latest.current) return;
      setGit(value);
      setSyncedAt(Date.now());
      // A background update must not replace a name that is being typed.
      if (!quiet) {
        setIdentityName(value.identity?.name ?? '');
        setIdentityEmail(value.identity?.email ?? '');
      }
    } catch (e) {
      if (id === latest.current) setError(errorMessage(e));
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, [root]);

  useEffect(() => {
    setGit(null);
    setNotice('');
    void loadRepo();
    return () => { latest.current++; };
  }, [loadRepo]);
  useGitSync(root, () => { if (!loading) void loadRepo(true); });

  async function runAction(request: GitAction, successText: string) {
    if (!root) return;
    const id = ++latest.current;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const updated = await api.workspaceGitAction(root, request);
      if (id !== latest.current) return;
      setGit(updated);
      setSyncedAt(Date.now());
      if (updated.identity) {
        setIdentityName(updated.identity.name ?? '');
        setIdentityEmail(updated.identity.email ?? '');
      }
      setNotice(successText);
    } catch (e) {
      if (id === latest.current) setError(errorMessage(e));
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }

  function updatePrefs(patch: Partial<GitUiPreferences>) {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    saveGitPreferences(next);
  }

  const isRepo = git && git.repository !== false;
  const { info } = useHostInfo(nativeAvailable && isRepo && git.remotes?.length ? root : undefined);
  const host = info?.host;
  const pulls = pullWord(host?.kind).many;
  const files = git?.files ?? [];
  const staged = files.filter(file => file.status !== '??' && file.status[0] !== ' ').length;

  return (
    <div className="settings-page">
      <div className="page-heading gh-heading">
        <div>
          <h1>Source control &amp; Git</h1>
          <p>See where your repository stands, sync it, and choose how Git behaves here.</p>
        </div>
        {nativeAvailable && root && <SyncStatus at={syncedAt} busy={loading} failed={!!error} label="Refresh repository" onSync={() => void loadRepo()} />}
      </div>

      {error && <p className="error-banner" role="alert">{error}</p>}
      {notice && <p role="status" className="catalog-notice">{notice}</p>}
      {!nativeAvailable ? (
        <p className="catalog-notice">Git operations are available in the desktop application.</p>
      ) : (
        <>
          <section className="preference-section" aria-labelledby="git-repo-heading">
            <div className="preference-section-heading">
              <h2 id="git-repo-heading">Repository</h2>
            </div>
            {git?.incomplete && <p role="status">Large repository. File list or automatic change detection may be incomplete.</p>}
            <div className="preference-group">
              <div className="git-summary">
                <div className="git-summary-head">
                  <GitBranch size={18} aria-hidden="true" />
                  <div>
                    <strong>{!root ? 'No workspace selected' : !git ? error ? 'Repository unavailable' : 'Reading repository…' : isRepo ? git.branch || 'Detached HEAD' : 'Not a Git repository'}</strong>
                    <small title={root}>{root ? git?.upstream ? `${git.upstream} · ↑${git.ahead ?? 0} ↓${git.behind ?? 0}` : isRepo ? 'Not published to a remote yet' : root : 'Choose a workspace to see its repository.'}</small>
                  </div>
                  {root && git?.repository === false && <button type="button" className="primary" disabled={loading}
                    onClick={() => void runAction({ action: 'init' }, 'Git repository initialized.')}>Initialize Git</button>}
                  {isRepo && !!git.remotes?.length && <div className="sc-remote">
                    <button type="button" className="sc-sync" disabled={loading} onClick={() => void runAction({ action: 'fetch' }, 'Fetched remotes.')}><RefreshCw size={13} /> Fetch</button>
                    <button type="button" className="sc-sync" data-pending={!!git.behind} disabled={loading || !git.upstream} onClick={() => void runAction({ action: 'pull' }, 'Pulled fast-forward changes.')}><ArrowDownToLine size={13} /> Pull{!!git.behind && <b>{git.behind}</b>}</button>
                    <button type="button" className="sc-sync" data-pending={!!git.ahead || !git.upstream} disabled={loading || !git.branch}
                      onClick={() => void runAction({
                        action: 'push',
                        remote: !git.upstream ? git.remotes?.[0]?.name : undefined,
                        branch: !git.upstream && git.branch ? git.branch : undefined,
                        setUpstream: !git.upstream,
                      }, 'Pushed commits to remote.')}><ArrowUpFromLine size={13} /> {git.upstream ? 'Push' : 'Publish'}{!!git.ahead && <b>{git.ahead}</b>}</button>
                  </div>}
                </div>
                {isRepo && <dl className="git-stats">
                  <div><dt>Staged</dt><dd>{staged}</dd></div>
                  <div><dt>Changed files</dt><dd>{files.length}</dd></div>
                  <div><dt>Branches</dt><dd>{git.branches.length}</dd></div>
                  <div><dt>Stashes</dt><dd>{git.stashes?.length ?? 0}</dd></div>
                </dl>}
                {isRepo && <p className="git-remotes"><span><b>Folder</b> <code>{root}</code></span>{git.remotes?.map(remote => <span key={remote.name}><b>{remote.name}</b> <code>{remote.url}</code></span>)}</p>}
              </div>

              {onOpenReview && (
              <button
                type="button"
                className="preference-row preference-nav"
                aria-labelledby="git-review-title"
                aria-describedby="git-review-desc"
                onClick={onOpenReview}
              >
                <span className="preference-copy">
                  <span className="preference-title" id="git-review-title">
                    Review changes
                  </span>
                  <span className="preference-desc" id="git-review-desc">
                    Stage files, commit, push, and browse history, branches and stashes.
                  </span>
                </span>
                <ChevronRight size={17} className="preference-nav-chevron" />
              </button>
              )}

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
              {onOpenPulls && isRepo && (
                <button type="button" className="preference-row preference-nav" onClick={onOpenPulls}>
                  <span className="preference-copy">
                    <span className="preference-title">{capital(pulls)}</span>
                    <span className="preference-desc">
                      {host && host.kind !== 'github' ? `Review, comment on, and merge ${pulls} on ${host.label}.`
                        : git.ghAvailable ? 'Review, comment on, and merge pull requests.' : 'Install GitHub CLI (gh) and sign in to see pull requests and issues.'}
                    </span>
                  </span>
                  <ChevronRight size={17} className="preference-nav-chevron" />
                </button>
              )}
              {root && isRepo && !git.remotes?.length && <PublishRepository key={root} root={root} ghAvailable={git.ghAvailable}
                onPublished={url => { setNotice(url ? `Published to ${url}` : 'Published.'); void loadRepo(true); }} />}
              <button type="button" className="preference-row preference-nav" onClick={() => requestClone()}>
                <span className="preference-copy">
                  <span className="preference-title">Clone repository</span>
                  <span className="preference-desc">Copy a repository from any Git server and open it as a project.</span>
                </span>
              </button>
            </div>
          </section>

          <HostAccounts onOpenIssues={onOpenIssues} />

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
                  <div className="field-pair">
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

          <section className="preference-section" aria-labelledby="git-prefs-heading">
            <div className="preference-section-heading">
              <h2 id="git-prefs-heading">Behavior</h2>
            </div>
            <div className="preference-group">
              <label className="preference-row">
                <span className="preference-copy">
                  <span className="preference-title">Check remotes automatically</span>
                  <span className="preference-desc">Fetches every few minutes while a Git view is open, so incoming commits show up. It never changes your files, and stops in Offline mode.</span>
                </span>
                <input
                  type="checkbox"
                  className="switch"
                  checked={prefs.autoFetch}
                  onChange={e => updatePrefs({ autoFetch: e.target.checked })}
                />
              </label>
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
                  className="switch"
                  checked={prefs.stashIncludeUntracked}
                  onChange={e => updatePrefs({ stashIncludeUntracked: e.target.checked })}
                />
              </label>
            </div>
          </section>
        </>
      )}

    </div>
  );
}
