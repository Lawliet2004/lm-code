import { useEffect, useState } from 'react';
import {
  Activity,
  ArchiveRestore,
  Check,
  ChevronRight,
  Copy,
  FolderOpen,
  History,
  Info,
  Keyboard,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { Bootstrap, Conversation, Project, SnapshotView, StagedRevertView, WorkspaceIndex } from '../lib/types';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { Page } from './Sidebar';

export function SnapshotsSettings({
  conversationId,
  conversationTitle,
}: {
  conversationId: string | null;
  conversationTitle?: string;
}) {
  const [snapshots, setSnapshots] = useState<SnapshotView[]>([]);
  const [stagedRevert, setStagedRevert] = useState<StagedRevertView | null>(null);
  const [loading, setLoading] = useState(false);
  const [revertBusy, setRevertBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!nativeAvailable || !conversationId) {
      setSnapshots([]);
      setStagedRevert(null);
      return;
    }
    let disposed = false;
    setLoading(true);
    setError('');
    setNotice('');
    Promise.all([
      api.listSnapshots(conversationId),
      typeof api.getStagedRevert === 'function'
        ? api.getStagedRevert(conversationId).catch(() => null)
        : Promise.resolve(null),
    ])
      .then(([items, pending]) => {
        if (!disposed) {
          setSnapshots(items);
          setStagedRevert(pending);
        }
      })
      .catch(e => {
        if (!disposed) setError(errorMessage(e));
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [conversationId]);

  async function stageRevert(snapshotId: string) {
    if (!conversationId || revertBusy) return;
    setRevertBusy(true);
    setError('');
    setNotice('');
    try {
      const staged = await api.stageRevert(conversationId, snapshotId);
      setStagedRevert(staged);
      setNotice('Revert staged. Review the files below and apply or discard.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRevertBusy(false);
    }
  }

  async function commitStagedRevert() {
    if (!stagedRevert || revertBusy) return;
    setRevertBusy(true);
    setError('');
    setNotice('');
    try {
      const report = await api.commitRevert(stagedRevert.id);
      setStagedRevert(null);
      setNotice(
        `Restored ${report.restored.length} file(s)${report.deleted.length ? `, removed ${report.deleted.length} created file(s)` : ''}${report.failed.length ? `, ${report.failed.length} failed` : ''}.`,
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRevertBusy(false);
    }
  }

  async function discardStagedRevert() {
    if (!stagedRevert || revertBusy) return;
    setRevertBusy(true);
    setError('');
    setNotice('');
    try {
      await api.discardRevert(stagedRevert.id);
      setStagedRevert(null);
      setNotice('Staged revert discarded.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRevertBusy(false);
    }
  }

  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1>SnapShots</h1>
        <p>Inspect automatic file checkpoints captured before agent edits and stage safe reverts.</p>
      </div>

      {!nativeAvailable ? (
        <p className="catalog-notice">File snapshots are available in the desktop application.</p>
      ) : !conversationId ? (
        <p className="catalog-notice">Open a conversation to inspect its workspace snapshots.</p>
      ) : (
        <section className="preference-section" aria-labelledby="snapshots-heading">
          <div className="preference-section-heading">
            <h2 id="snapshots-heading">
              Thread checkpoints{conversationTitle ? ` · ${conversationTitle}` : ''}
            </h2>
          </div>
          <div className="preference-group">
            {loading && <div className="preference-row"><span className="preference-desc">Loading snapshots…</span></div>}
            {!loading && snapshots.length === 0 && (
              <div className="preference-row">
                <div className="preference-copy">
                  <span className="preference-title">No snapshots yet</span>
                  <span className="preference-desc">
                    Checkpoints are recorded automatically before file-modifying tool runs.
                  </span>
                </div>
              </div>
            )}
            {snapshots.map(snap => (
              <div className="preference-row" key={snap.id}>
                <div className="preference-copy">
                  <span className="preference-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <History size={14} /> Step {snap.step} · {snap.files.length} file(s)
                  </span>
                  <span className="preference-desc">
                    {new Date(snap.createdAt * 1000).toLocaleString()}
                    {snap.skipped.length > 0 ? ` · ${snap.skipped.length} skipped` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  className="secondary"
                  disabled={loading || revertBusy}
                  onClick={() => void stageRevert(snap.id)}
                >
                  <RotateCcw size={14} /> Stage revert
                </button>
              </div>
            ))}
          </div>
          {stagedRevert && (
            <div className="preference-group" style={{ marginTop: 12 }}>
              <div className="preference-row preference-row-block">
                <div className="preference-copy">
                  <span className="preference-title">
                    Pending revert · {stagedRevert.paths.length} file(s)
                  </span>
                  <span className="preference-desc">
                    {stagedRevert.paths.join(', ') || 'No file changes recorded.'}
                  </span>
                </div>
                <div className="field-row">
                  <button
                    type="button"
                    className="primary"
                    disabled={revertBusy}
                    onClick={() => void commitStagedRevert()}
                  >
                    {revertBusy ? 'Applying…' : 'Apply revert'}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={revertBusy}
                    onClick={() => void discardStagedRevert()}
                  >
                    Discard
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      )}
      {notice && <p role="status" className="catalog-notice">{notice}</p>}
      {error && <p className="error-banner" role="alert">{error}</p>}
    </div>
  );
}

const SHORTCUTS = [
  { keys: 'Ctrl / ⌘ + Shift + P', action: 'Open Command Palette', scope: 'Global' },
  { keys: 'Ctrl / ⌘ + K', action: 'Search conversations', scope: 'Global' },
  { keys: 'Ctrl / ⌘ + N', action: 'Start a new conversation', scope: 'Global' },
  { keys: 'Ctrl / ⌘ + ,', action: 'Open Settings', scope: 'Global' },
  { keys: 'Alt + Shift + V', action: 'Toggle Live Voice', scope: 'Chat' },
  { keys: 'Ctrl / ⌘ + B', action: 'Toggle sidebar', scope: 'Global' },
  { keys: 'Ctrl / ⌘ + Shift + B', action: 'Toggle thread details', scope: 'Global' },
  { keys: 'Ctrl / ⌘ + O', action: 'Open workspace in preferred editor', scope: 'Workspace' },
  { keys: 'Ctrl / ⌘ + Shift + S', action: 'Open side chat panel', scope: 'Workspace' },
  { keys: 'Ctrl / ⌘ + Shift + G', action: 'Open Git review panel', scope: 'Workspace' },
  { keys: 'Ctrl / ⌘ + `', action: 'Open integrated terminal', scope: 'Workspace' },
  { keys: 'Ctrl / ⌘ + T', action: 'Open embedded browser', scope: 'Workspace' },
  { keys: 'Ctrl / ⌘ + P', action: 'Open file editor', scope: 'Workspace' },
  { keys: 'Ctrl / ⌘ + + / - / 0', action: 'Zoom in, zoom out, or reset zoom', scope: 'Global' },
  { keys: '/', action: 'Focus Settings search bar', scope: 'Settings' },
  { keys: 'Esc', action: 'Close Settings modal or active overlay', scope: 'Global' },
  { keys: 'Enter', action: 'Send message (or queue follow-up while generating)', scope: 'Composer' },
  { keys: 'Shift + Enter', action: 'Insert newline in message', scope: 'Composer' },
];

export function KeybindingsSettings() {
  const [filter, setFilter] = useState('');
  const q = filter.trim().toLowerCase();
  const rows = SHORTCUTS.filter(
    item =>
      !q ||
      item.action.toLowerCase().includes(q) ||
      item.keys.toLowerCase().includes(q) ||
      item.scope.toLowerCase().includes(q),
  );

  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1>Keybindings</h1>
        <p>Keyboard shortcuts available across the workspace and Settings.</p>
      </div>
      <section className="preference-section" aria-labelledby="keybindings-heading">
        <div className="preference-section-heading">
          <h2 id="keybindings-heading">Shortcuts</h2>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <input
              type="search"
              aria-label="Filter shortcuts"
              placeholder="Filter shortcuts…"
              value={filter}
              onChange={e => setFilter(e.target.value)}
              style={{ width: '100%' }}
            />
          </div>
          {rows.map(item => (
            <div className="preference-row" key={item.keys}>
              <div className="preference-copy">
                <span className="preference-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Keyboard size={14} /> {item.action}
                </span>
                <span className="preference-desc">{item.scope}</span>
              </div>
              <kbd className="settings-search-kbd">{item.keys}</kbd>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export function ProjectsSettings({
  projects,
  activeProjectId,
  activeProjectPath,
  onChooseWorkspace,
  onOpenGit,
}: {
  projects: Project[];
  activeProjectId: string | null;
  activeProjectPath?: string;
  onChooseWorkspace: (path: string) => Promise<string>;
  onOpenGit: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function selectProject(path: string) {
    setBusy(true);
    setError('');
    try {
      await onChooseWorkspace(path);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1>Projects</h1>
        <p>Manage local workspaces, active folder bindings, and repository shortcuts.</p>
      </div>
      <section className="preference-section" aria-labelledby="projects-list-heading">
        <div className="preference-section-heading">
          <h2 id="projects-list-heading">Configured workspaces ({projects.length})</h2>
        </div>
        <div className="preference-group">
          {projects.length === 0 ? (
            <div className="preference-row">
              <div className="preference-copy">
                <span className="preference-title">No projects added yet</span>
                <span className="preference-desc">Add a project folder from the sidebar to scope files and Git tools.</span>
              </div>
            </div>
          ) : (
            projects.map(project => {
              const isActive = project.id === activeProjectId || project.path === activeProjectPath;
              return (
                <div className="preference-row" key={project.id}>
                  <div className="preference-copy">
                    <span className="preference-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <FolderOpen size={14} /> {project.name} {isActive && <small>(active)</small>}
                    </span>
                    <span className="preference-desc">{project.path}</span>
                  </div>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || isActive}
                    onClick={() => void selectProject(project.path)}
                  >
                    {isActive ? 'Active' : 'Use workspace'}
                  </button>
                </div>
              );
            })
          )}
          <button type="button" className="preference-row preference-nav" onClick={onOpenGit}>
            <span className="preference-copy">
              <span className="preference-title">Source control &amp; Git</span>
              <span className="preference-desc">Inspect branches, remotes, and commits for the active project.</span>
            </span>
            <ChevronRight size={17} className="preference-nav-chevron" />
          </button>
        </div>
      </section>
      {error && <p className="error-banner" role="alert">{error}</p>}
    </div>
  );
}

export function MaintenanceSettings({
  onResetAppearance,
  onNavigate,
  onRefreshBootstrap,
}: {
  onResetAppearance: () => void;
  onNavigate: (page: Page) => void;
  onRefreshBootstrap: () => Promise<void>;
}) {
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  async function reloadState() {
    setBusy(true);
    setNotice('');
    try {
      await onRefreshBootstrap();
      setNotice('Workspace and provider state reloaded.');
    } finally {
      setBusy(false);
    }
  }

  function clearLocalUiCache() {
    try {
      localStorage.removeItem('locallm-git-settings');
      localStorage.removeItem('locallm-git-prefs');
      localStorage.removeItem('locallm-collapsed-folders');
      localStorage.removeItem('locallm-project-view-v1');
      localStorage.removeItem('locallm-project-view-v2');
      localStorage.removeItem('locallm-project-mru-v1');
      setNotice('Cleared local UI layout and Git preference cache.');
    } catch {
      setNotice('Local storage is unavailable in this environment.');
    }
  }

  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1>Maintenance</h1>
        <p>Reset UI preferences, refresh runtime state, and jump to diagnostics.</p>
      </div>
      <section className="preference-section" aria-labelledby="maintenance-actions-heading">
        <div className="preference-section-heading">
          <h2 id="maintenance-actions-heading">Cleanup &amp; recovery</h2>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Reload application bootstrap</span>
              <span className="preference-desc">Re-read providers, workspace metadata, and runtime configuration.</span>
            </div>
            <button type="button" className="secondary" disabled={busy} onClick={() => void reloadState()}>
              <RefreshCw size={14} /> Reload
            </button>
          </div>
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Clear cached UI layout preferences</span>
              <span className="preference-desc">Resets collapsed folders and local Git view preferences.</span>
            </div>
            <button type="button" className="secondary" onClick={clearLocalUiCache}>
              Clear cache
            </button>
          </div>
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Restore default appearance</span>
              <span className="preference-desc">Reset theme, typography, and density back to defaults.</span>
            </div>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                onResetAppearance();
                setNotice('Appearance restored to defaults.');
              }}
            >
              Reset appearance
            </button>
          </div>
          <button type="button" className="preference-row preference-nav" onClick={() => onNavigate('diagnostics')}>
            <span className="preference-copy">
              <span className="preference-title">Open Diagnostics</span>
              <span className="preference-desc">Inspect connected accounts, API providers, workspace and backend health.</span>
            </span>
            <ChevronRight size={17} className="preference-nav-chevron" />
          </button>
        </div>
      </section>
      {notice && <p role="status" className="catalog-notice">{notice}</p>}
    </div>
  );
}

export function DiagnosticsSettings({
  data,
  providerHub,
  activeProjectPath,
  runningCount,
  onRefresh,
  onNavigate,
}: {
  data: Bootstrap;
  providerHub: ProviderHub;
  activeProjectPath?: string;
  runningCount: number;
  onRefresh: () => Promise<void>;
  onNavigate: (page: Page) => void;
}) {
  const [offlineMode, setOfflineMode] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!nativeAvailable || typeof api.getOfflineMode !== 'function') return;
    let disposed = false;
    void api.getOfflineMode().then(value => {
      if (!disposed) setOfflineMode(value);
    }).catch(() => {});
    return () => { disposed = true; };
  }, []);

  const statuses = providerHub.snapshot?.statuses ?? [];
  const connectedAgents = statuses.filter(s => s.connected);
  const installedAgents = statuses.filter(s => s.installed);
  const agentErrors = statuses.filter(s => s.error);
  const apiProviders = data.providers.filter(
    p => p.apiFormat !== 'chatgpt-subscription' && p.apiFormat !== 'grok-subscription',
  );
  const verifiedProviders = apiProviders.filter(p => p.verified);

  async function refreshAll() {
    setBusy(true);
    setNotice('');
    try {
      await Promise.all([
        onRefresh(),
        providerHub.refresh(),
        nativeAvailable && typeof api.getOfflineMode === 'function'
          ? api.getOfflineMode().then(setOfflineMode).catch(() => {})
          : Promise.resolve(),
      ]);
      setNotice('Diagnostics refreshed.');
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function copySummary() {
    const lines = [
      'LM Code Diagnostics',
      `Runtime: ${nativeAvailable ? 'Desktop (Tauri native)' : 'Browser preview'}`,
      `Offline mode: ${offlineMode === null ? 'unknown' : offlineMode ? 'enabled' : 'disabled'}`,
      `Active workspace: ${activeProjectPath || 'None'}`,
      `Connected agents: ${connectedAgents.length} connected / ${installedAgents.length} installed / ${statuses.length} configured`,
      `API providers: ${verifiedProviders.length} verified / ${apiProviders.length} configured`,
      `Conversations: ${data.conversations.length} total, ${runningCount} active run(s)`,
      ...agentErrors.map(s => `Agent issue (${s.instanceId}): ${s.error}`),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setNotice('Diagnostic summary copied (contains no API keys or secrets).');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setNotice('Could not copy to clipboard.');
    }
  }

  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1>Diagnostics</h1>
        <p>Live health summary for desktop backend, connected agents, API providers, and workspace state.</p>
      </div>

      <section className="preference-section" aria-labelledby="diag-health-heading">
        <div className="preference-section-heading">
          <h2 id="diag-health-heading">
            <Activity size={17} aria-hidden="true" />
            Application status
          </h2>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Desktop backend</span>
              <span className="preference-desc">
                {nativeAvailable ? 'Connected (Tauri native IPC active)' : 'Browser preview only (native backend unavailable)'}
              </span>
            </div>
            <span className="settings-state" data-active={nativeAvailable}>
              {nativeAvailable ? 'Ready' : 'Preview'}
            </span>
          </div>
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Offline mode</span>
              <span className="preference-desc">
                {offlineMode ? 'Outbound network requests are blocked.' : 'Network access allowed for enabled providers and tools.'}
              </span>
            </div>
            <span className="settings-state" data-active={Boolean(offlineMode)}>
              {offlineMode === null ? 'Unknown' : offlineMode ? 'Offline' : 'Online'}
            </span>
          </div>
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Active workspace</span>
              <span className="preference-desc">{activeProjectPath || 'No project folder selected'}</span>
            </div>
          </div>
          <button type="button" className="preference-row preference-nav" onClick={() => onNavigate('harnesses')}>
            <span className="preference-copy">
              <span className="preference-title">Connected agents</span>
              <span className="preference-desc">
                {connectedAgents.length} signed in · {installedAgents.length} CLI installed · {statuses.length} profile(s)
              </span>
            </span>
            <ChevronRight size={17} className="preference-nav-chevron" />
          </button>
          <button type="button" className="preference-row preference-nav" onClick={() => onNavigate('api-providers')}>
            <span className="preference-copy">
              <span className="preference-title">API providers</span>
              <span className="preference-desc">
                {verifiedProviders.length} verified · {apiProviders.length} configured
              </span>
            </span>
            <ChevronRight size={17} className="preference-nav-chevron" />
          </button>
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Conversations &amp; active runs</span>
              <span className="preference-desc">
                {data.conversations.length} stored conversation(s) · {runningCount} active run(s)
              </span>
            </div>
          </div>
          <div className="preference-row">
            <div className="field-row">
              <button type="button" className="primary" disabled={busy || !nativeAvailable} onClick={() => void refreshAll()}>
                <RefreshCw size={14} /> {busy ? 'Refreshing…' : 'Refresh diagnostics'}
              </button>
              <button type="button" className="secondary" onClick={() => void copySummary()}>
                {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy summary'}
              </button>
            </div>
          </div>
        </div>
      </section>

      {agentErrors.length > 0 && (
        <section className="preference-section" aria-labelledby="diag-issues-heading">
          <div className="preference-section-heading">
            <h2 id="diag-issues-heading">Detected account issues</h2>
          </div>
          <div className="preference-group">
            {agentErrors.map(item => (
              <div className="preference-row" key={item.instanceId}>
                <div className="preference-copy">
                  <span className="preference-title">{item.instanceId}</span>
                  <span className="preference-desc">{item.error}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {notice && <p role="status" className="catalog-notice">{notice}</p>}
    </div>
  );
}

export function AboutSettings() {
  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1>About</h1>
        <p>Local-first coding workspace powered by Tauri, Rust, and React.</p>
      </div>
      <section className="preference-section" aria-labelledby="about-info-heading">
        <div className="preference-section-heading">
          <h2 id="about-info-heading">Application</h2>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Info size={14} /> LM Code
              </span>
              <span className="preference-desc">
                Runtime mode: {nativeAvailable ? 'Desktop (Tauri native backend)' : 'Browser preview'}
              </span>
            </div>
          </div>
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Privacy &amp; storage</span>
              <span className="preference-desc">
                Conversations, snapshots, workspace indexes, and Git operations stay local on your machine.
              </span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

export function ArchiveSettings({
  conversations,
  workspaceIndex,
  onUnarchive,
  onDelete,
}: {
  conversations?: Conversation[];
  workspaceIndex?: WorkspaceIndex;
  onUnarchive?: (conversationId: string) => Promise<void>;
  onDelete?: (ids: string[]) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const archived = (conversations ?? []).filter(
    conv => workspaceIndex?.tasks?.[conv.id]?.archived,
  );

  async function restore(id: string) {
    if (!onUnarchive) return;
    setBusyId(id);
    setError('');
    try {
      await onUnarchive(id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1>Archive</h1>
        <p>Restore archived conversations back to your sidebar or remove them permanently.</p>
      </div>
      <section className="preference-section" aria-labelledby="archive-list-heading">
        <div className="preference-section-heading">
          <h2 id="archive-list-heading">Archived threads ({archived.length})</h2>
        </div>
        <div className="preference-group">
          {archived.length === 0 ? (
            <div className="preference-row">
              <div className="preference-copy">
                <span className="preference-title">No archived conversations</span>
                <span className="preference-desc">
                  Archived threads from the main sidebar will appear here for restoration.
                </span>
              </div>
            </div>
          ) : (
            archived.map(conv => (
              <div className="preference-row" key={conv.id}>
                <div className="preference-copy">
                  <span className="preference-title">{conv.title || 'Untitled conversation'}</span>
                  <span className="preference-desc">Updated {new Date(conv.updatedAt).toLocaleString()}</span>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {onUnarchive && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busyId === conv.id}
                      onClick={() => void restore(conv.id)}
                    >
                      <ArchiveRestore size={14} /> Restore
                    </button>
                  )}
                  {onDelete && (
                    <button
                      type="button"
                      className="secondary"
                      aria-label={`Delete ${conv.title || 'conversation'}`}
                      onClick={() => onDelete([conv.id])}
                    >
                      <Trash2 size={14} /> Delete
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </section>
      {error && <p className="error-banner" role="alert">{error}</p>}
    </div>
  );
}
