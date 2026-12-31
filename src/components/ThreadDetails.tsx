import { ThreadRepositories } from './ThreadRepositories';
import { confirm } from '@tauri-apps/plugin-dialog';
import { useDevServers, type DevServer } from '../lib/devServers';
import { LinkedWork } from './LinkedWork';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  CloudUpload,
  Copy,
  FileCode2,
  FileDiff,
  Folder,
  FolderOpen,
  GitBranch,
  GitBranchPlus,
  History,
  Laptop,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { notifyGitBranchChanged } from '../lib/gitEvents';
import { useGitSync } from '../lib/gitSync';
import {
  PROJECT_SCRIPTS_CHANGED_EVENT,
  loadProjectActions,
  saveProjectActions,
} from '../lib/projectSettings';
import { editorShortcutLabel, useDetectedEditors } from '../lib/editors';
import type { DetectedEditor, GitReview, SnapshotView, StagedRevertView, SubagentRun } from '../lib/types';
import { diffCounts } from '../lib/diffCounts';
import { EditorIcon } from './EditorIcon';

export interface ProjectScript {
  id: string;
  name: string;
  command: string;
  shortcut?: string;
}

function loadScripts(workspacePath: string): ProjectScript[] {
  return loadProjectActions(workspacePath);
}

function saveScripts(workspacePath: string, scripts: ProjectScript[]) {
  saveProjectActions(workspacePath, scripts);
}

function workspaceDisplayName(workspacePath: string, projectName?: string): string {
  const trimmed = projectName?.trim();
  if (trimmed) return trimmed;
  const segment = workspacePath.split(/[\\/]/).filter(Boolean).pop();
  return segment || 'No workspace';
}

export interface ThreadDetailsProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  toggleHost?: HTMLElement | null;
  workspacePath: string;
  projectName?: string;
  conversationId?: string | null;
  revision: string;
  busy: boolean;
  onChooseWorkspace: () => void;
  onOpenReview: () => void;
  onOpenEditor: () => void;
  onRunScript?: (command: string) => void;
  onOpenUrl?: (url: string) => void;
  /** Open the thread a delegated task works in. */
  onOpenThread?: (id: string) => void;
}

export const ThreadDetails = memo(function ThreadDetails({
  open,
  onToggle,
  onClose,
  toggleHost,
  workspacePath,
  projectName,
  conversationId,
  revision,
  busy,
  onChooseWorkspace,
  onOpenReview,
  onOpenEditor,
  onRunScript,
  onOpenUrl,
  onOpenThread,
}: ThreadDetailsProps) {
  const servers = useDevServers().filter(server => server.root === workspacePath);
  const [git, setGit] = useState<GitReview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);
  const [openMenu, setOpenMenu] = useState<'files' | 'branches' | 'commit' | null>(null);
  const [addingScript, setAddingScript] = useState(false);
  const [scriptName, setScriptName] = useState('');
  const [scriptCommand, setScriptCommand] = useState('');
  const [scripts, setScripts] = useState<ProjectScript[]>(() => loadScripts(workspacePath));
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [worktree, setWorktree] = useState<{ original: string; path: string; branch: string; state?: string } | null>(null);
  const [worktreeBusy, setWorktreeBusy] = useState(false);
  const [snapshots, setSnapshots] = useState<SnapshotView[]>([]);
  const [stagedRevert, setStagedRevert] = useState<StagedRevertView | null>(null);
  const [revertBusy, setRevertBusy] = useState(false);
  const [subagents, setSubagents] = useState<SubagentRun[]>([]);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const rootRef = useRef(workspacePath);
  rootRef.current = workspacePath;

  const displayName = workspaceDisplayName(workspacePath, projectName);
  const totals = useMemo(() => diffCounts(git?.diff ?? ''), [git?.diff]);
  const hasWorkspace = Boolean(workspacePath);
  const canSwitchBranch = !conversationId;
  const {
    editors: detectedEditors,
    primaryEditor,
    selectPreferredEditor,
    refresh: refreshEditors,
  } = useDetectedEditors(open);
  const openShortcut = useMemo(() => editorShortcutLabel(), []);

  useEffect(() => {
    setScripts(loadScripts(workspacePath));
    setAddingScript(false);
    setOpenMenu(null);
    setError('');
  }, [workspacePath]);

  useEffect(() => {
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<{ workspacePath?: string }>).detail;
      if (!detail?.workspacePath || detail.workspacePath === workspacePath) {
        setScripts(loadScripts(workspacePath));
      }
    };
    window.addEventListener(PROJECT_SCRIPTS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(PROJECT_SCRIPTS_CHANGED_EVENT, sync);
  }, [workspacePath]);

  useEffect(() => {
    if (conversationId) {
      setOpenMenu(current => (current === 'branches' ? null : current));
    }
  }, [conversationId]);

  useEffect(() => {
    if (!open) {
      setOpenMenu(null);
      setAddingScript(false);
      return;
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target) || toggleRef.current?.contains(target)) return;
      // A docked card stays available while working in the conversation.
      if (target instanceof Element) {
        const shell = target.closest('.chat-shell');
        if (shell && panelRef.current) {
          const conversation = panelRef.current.closest('.workspace-conversation');
          if (conversation ? conversation.clientWidth >= 820 : window.innerWidth >= 820) return;
        }
      }
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // An Escape that already stopped a run or closed a menu is spent.
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.stopPropagation();
        toggleRef.current?.focus();
        onClose();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  // Quietly follow edits, commits and incoming work while the details are open.
  useGitSync(workspacePath, () => {
    const issuedRoot = workspacePath;
    void api.workspaceGit(undefined, issuedRoot)
      .then(result => { if (rootRef.current === issuedRoot) setGit(result); })
      .catch(() => {});
  }, open && hasWorkspace);
  useEffect(() => {
    if (!open || !hasWorkspace || !nativeAvailable) {
      if (!hasWorkspace) setGit(null);
      return;
    }
    let disposed = false;
    setLoading(true);
    setError('');
    api
      .workspaceGit(undefined, workspacePath)
      .then(result => {
        if (!disposed) setGit(result);
      })
      .catch(err => {
        if (!disposed) setError(errorMessage(err));
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [open, workspacePath, hasWorkspace, revision, refreshTick]);

  useEffect(() => {
    if (!open || !conversationId || !nativeAvailable) {
      setWorktree(null);
      setSnapshots([]);
      setStagedRevert(null);
      setSubagents([]);
      return;
    }
    let disposed = false;
    if (typeof api.conversationWorktree === 'function') {
      void api.conversationWorktree(conversationId).then(wt => { if (!disposed) setWorktree(wt); }).catch(() => {});
    }
    if (typeof api.listSnapshots === 'function') {
      void api.listSnapshots(conversationId).then(list => { if (!disposed) setSnapshots(Array.isArray(list) ? list : []); }).catch(() => {});
    }
    if (typeof api.getStagedRevert === 'function') {
      void api.getStagedRevert(conversationId).then(pending => { if (!disposed) setStagedRevert(pending ?? null); }).catch(() => {});
    }
    let revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (!api.listSubagentRuns || disposed) return;
      const request = ++revision;
      void api.listSubagentRuns(conversationId).then(list => {
        if (!disposed && revision === request) setSubagents(Array.isArray(list) ? list : []);
      }).catch(() => {});
    };
    setSubagents([]);
    refresh();
    const stop = api.onSessionActivity?.(conversationId, () => {
      if (!timer && !disposed) timer = setTimeout(() => { timer = undefined; refresh(); }, 800);
    });
    return () => { disposed = true; clearTimeout(timer); void stop?.then(unlisten => unlisten()).catch(() => {}); };
  }, [open, conversationId, revision, refreshTick]);

  async function handleEnterWorktree() {
    if (!conversationId || worktreeBusy || busy || typeof api.enterConversationWorktree !== 'function') return;
    setWorktreeBusy(true);
    setError('');
    try {
      await api.enterConversationWorktree(conversationId, `task-${conversationId.slice(0, 8)}`);
      const next = await api.conversationWorktree(conversationId);
      setWorktree(next);
      setRefreshTick(n => n + 1);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setWorktreeBusy(false);
    }
  }

  async function handleExitWorktree(action: 'keep' | 'remove') {
    if (!conversationId || worktreeBusy || busy || typeof api.exitConversationWorktree !== 'function') return;
    setWorktreeBusy(true);
    setError('');
    try {
      await api.exitConversationWorktree(conversationId, action);
      setWorktree(null);
      setRefreshTick(n => n + 1);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setWorktreeBusy(false);
    }
  }

  async function handleStageRevert(snapshotId: string) {
    if (!conversationId || revertBusy || busy || typeof api.stageRevert !== 'function') return;
    setRevertBusy(true);
    setError('');
    try {
      const staged = await api.stageRevert(conversationId, snapshotId);
      setStagedRevert(staged);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRevertBusy(false);
    }
  }

  async function handleCommitRevert() {
    if (!stagedRevert || revertBusy || typeof api.commitRevert !== 'function') return;
    setRevertBusy(true);
    setError('');
    try {
      await api.commitRevert(stagedRevert.id);
      setStagedRevert(null);
      setRefreshTick(n => n + 1);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRevertBusy(false);
    }
  }

  async function handleDiscardRevert() {
    if (!stagedRevert || revertBusy || typeof api.discardRevert !== 'function') return;
    setRevertBusy(true);
    try {
      await api.discardRevert(stagedRevert.id);
      setStagedRevert(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRevertBusy(false);
    }
  }

  async function stopServer(server: DevServer) {
    try {
      if (await confirm('Stop this terminal and everything running in it?', { title: server.url, kind: 'warning' })) server.stop();
    } catch (e) { setError(errorMessage(e)); }
  }

  async function handleInterruptSubagent(childRunId: string) {
    if (typeof api.interruptSubagent !== 'function') return;
    try {
      await api.interruptSubagent(childRunId);
      setRefreshTick(n => n + 1);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function openInFiles() {
    if (!hasWorkspace || !nativeAvailable) return;
    setError('');
    try {
      await api.openWorkspacePath(workspacePath, workspacePath);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function openInExternalEditor(editor: DetectedEditor) {
    if (!hasWorkspace || !nativeAvailable || typeof api.openInEditor !== 'function') return;
    setError('');
    try {
      await api.openInEditor(editor.id, workspacePath, workspacePath);
      selectPreferredEditor(editor.id);
    } catch (err) {
      setError(errorMessage(err));
      void refreshEditors();
    }
  }

  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  async function copyText(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedId(current => (current === id ? null : current));
      }, 1500);
    } catch {
      setError('Could not copy to clipboard.');
    }
  }

  async function switchBranch(branch: string) {
    if (conversationId || !hasWorkspace || !nativeAvailable || loading || busy) return;
    const issuedRoot = workspacePath;
    setLoading(true);
    setError('');
    try {
      const result = await api.workspaceGit(branch, issuedRoot);
      if (rootRef.current === issuedRoot) {
        setGit(result);
        setOpenMenu(null);
        notifyGitBranchChanged();
      }
    } catch (err) {
      if (rootRef.current === issuedRoot) setError(errorMessage(err));
    } finally {
      if (rootRef.current === issuedRoot) setLoading(false);
    }
  }

  async function initializeGit() {
    if (!hasWorkspace || !nativeAvailable || loading || busy) return;
    const issuedRoot = workspacePath;
    setLoading(true);
    setError('');
    try {
      const result = await api.workspaceGitAction(issuedRoot, { action: 'init' });
      if (rootRef.current === issuedRoot) {
        setGit(result);
        notifyGitBranchChanged();
      }
    } catch (err) {
      if (rootRef.current === issuedRoot) setError(errorMessage(err));
    } finally {
      if (rootRef.current === issuedRoot) setLoading(false);
    }
  }

  function addScript(event: React.FormEvent) {
    event.preventDefault();
    const name = scriptName.trim();
    const command = scriptCommand.trim();
    if (!name || !command || !hasWorkspace) return;
    const next = [...scripts, { id: `script-${Date.now()}`, name, command }];
    setScripts(next);
    saveScripts(workspacePath, next);
    setScriptName('');
    setScriptCommand('');
    setAddingScript(false);
  }

  function removeScript(id: string) {
    const next = scripts.filter(item => item.id !== id);
    setScripts(next);
    saveScripts(workspacePath, next);
  }

  const toggleButton = (
    <button
      ref={toggleRef}
      type="button"
      className={toggleHost !== undefined ? 'icon-button menubar-panel-toggle' : 'icon-button'}
      title="Toggle thread details (Ctrl+Shift+B)"
      aria-label="Toggle thread details"
      aria-expanded={open}
      aria-controls="thread-details-panel"
      onClick={onToggle}
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <rect x="2" y="2" width="12" height="12" rx="2" />
        <line x1="5" y1="5.5" x2="11" y2="5.5" />
        <line x1="5" y1="8" x2="11" y2="8" />
        <line x1="5" y1="10.5" x2="9" y2="10.5" />
      </svg>
    </button>
  );

  const panel = (
    <div
      ref={panelRef}
      id="thread-details-panel"
      className="thread-details-popover"
      inert={!open}
      aria-hidden={!open}
      role="region"
      aria-label="Thread details"
    >
      <div className="thread-details-section">
        <div className="thread-details-row thread-details-workspace-row">
          <div className="thread-details-row-main" title={workspacePath || 'No workspace selected'}>
            <Laptop size={15} className="thread-details-icon" aria-hidden="true" />
            <span className="thread-details-label">{displayName}</span>
          </div>
          <button
            type="button"
            className="thread-details-icon-btn"
            aria-label="Choose workspace folder"
            title="Choose workspace folder"
            disabled={!nativeAvailable || busy}
            onClick={() => {
              onChooseWorkspace();
            }}
          >
            <Folder size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="thread-details-split-row">
          {primaryEditor ? (
            <button
              type="button"
              className="thread-details-row-btn"
              disabled={!hasWorkspace || !nativeAvailable}
              title={`Open in ${primaryEditor.name} (${openShortcut})`}
              onClick={() => void openInExternalEditor(primaryEditor)}
            >
              <EditorIcon editorId={primaryEditor.iconId} size={15} className="thread-details-editor-icon" />
              <span className="thread-details-label">Open in {primaryEditor.name}</span>
            </button>
          ) : (
            <button
              type="button"
              className="thread-details-row-btn"
              disabled={!hasWorkspace || !nativeAvailable}
              onClick={() => void openInFiles()}
            >
              <FolderOpen size={15} className="thread-details-icon" aria-hidden="true" />
              <span className="thread-details-label">Open in Files</span>
            </button>
          )}
          <button
            type="button"
            className="thread-details-chevron-btn"
            aria-label="More workspace open options"
            aria-expanded={openMenu === 'files'}
            disabled={!hasWorkspace}
            onClick={() => setOpenMenu(current => (current === 'files' ? null : 'files'))}
          >
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </div>

        {openMenu === 'files' && hasWorkspace && (
          <div className="thread-details-submenu" role="menu">
            {detectedEditors.length > 0 && (
              <>
                {detectedEditors.map(editor => (
                  <button
                    key={editor.id}
                    type="button"
                    role="menuitem"
                    disabled={!nativeAvailable}
                    onClick={() => {
                      setOpenMenu(null);
                      void openInExternalEditor(editor);
                    }}
                  >
                    <EditorIcon editorId={editor.iconId} size={14} className="thread-details-editor-icon" />
                    <span className="thread-details-submenu-label">{editor.name}</span>
                    {primaryEditor?.id === editor.id && (
                      <kbd className="thread-details-kbd">{openShortcut}</kbd>
                    )}
                  </button>
                ))}
                <div className="thread-details-submenu-divider" role="separator" />
              </>
            )}
            <button
              type="button"
              role="menuitem"
              disabled={!nativeAvailable}
              onClick={() => {
                setOpenMenu(null);
                void openInFiles();
              }}
            >
              <FolderOpen size={14} aria-hidden="true" />
              <span className="thread-details-submenu-label">Open in Files</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpenMenu(null);
                onClose();
                onOpenEditor();
              }}
            >
              <FileCode2 size={14} aria-hidden="true" />
              <span className="thread-details-submenu-label">Built-in Editor</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => void copyText('path', workspacePath)}
            >
              {copiedId === 'path' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              <span className="thread-details-submenu-label">{copiedId === 'path' ? 'Copied path' : 'Copy path'}</span>
            </button>
          </div>
        )}

        {scripts.map(script => (
          <div key={script.id} className="thread-details-script-row">
            <button
              type="button"
              className="thread-details-row-btn"
              title={onRunScript ? `Run in terminal: ${script.command}` : `Copy command: ${script.command}`}
              onClick={() => {
                if (onRunScript) {
                  onClose();
                  onRunScript(script.command);
                } else {
                  void copyText(script.id, script.command);
                }
              }}
            >
              {onRunScript ? <Play size={14} className="thread-details-icon" aria-hidden="true" /> : <Terminal size={14} className="thread-details-icon" aria-hidden="true" />}
              <span className="thread-details-label">{script.name}</span>
              <span className="thread-details-muted">
                {copiedId === script.id ? 'Copied' : script.command}
              </span>
            </button>
            <button
              type="button"
              className="thread-details-icon-btn"
              aria-label={`Copy script ${script.name}`}
              title={`Copy ${script.command}`}
              onClick={() => void copyText(script.id, script.command)}
            >
              {copiedId === script.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="thread-details-icon-btn"
              aria-label={`Remove script ${script.name}`}
              title={`Remove ${script.name}`}
              onClick={() => removeScript(script.id)}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          </div>
        ))}

        {!addingScript ? (
          <button
            type="button"
            className="thread-details-row-btn"
            disabled={!hasWorkspace}
            onClick={() => setAddingScript(true)}
          >
            <Plus size={15} className="thread-details-icon" aria-hidden="true" />
            <span className="thread-details-label">Add project script</span>
          </button>
        ) : (
          <form className="thread-details-script-form" onSubmit={addScript}>
            <input
              type="text"
              aria-label="Script name"
              placeholder="Script name (e.g. dev)"
              value={scriptName}
              onChange={event => setScriptName(event.target.value)}
              maxLength={60}
              autoFocus
            />
            <input
              type="text"
              aria-label="Script command"
              placeholder="Command (e.g. npm run dev)"
              value={scriptCommand}
              onChange={event => setScriptCommand(event.target.value)}
              maxLength={240}
            />
            <div className="thread-details-script-actions">
              <button
                type="submit"
                className="thread-details-primary-btn"
                disabled={!scriptName.trim() || !scriptCommand.trim()}
              >
                Save
              </button>
              <button
                type="button"
                className="thread-details-secondary-btn"
                onClick={() => {
                  setAddingScript(false);
                  setScriptName('');
                  setScriptCommand('');
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>

      <div className="thread-details-divider" role="separator" />

      <div className="thread-details-section">
        {!hasWorkspace ? (
          <p className="thread-details-empty">Choose a workspace folder to inspect Git details.</p>
        ) : !nativeAvailable ? (
          <p className="thread-details-empty">Open the desktop app to inspect local Git status.</p>
        ) : loading && !git ? (
          <p className="thread-details-empty" role="status">Loading Git status…</p>
        ) : git?.repository === false ? (
          <button
            type="button"
            className="thread-details-row-btn"
            disabled={loading || busy}
            onClick={() => void initializeGit()}
          >
            <GitBranchPlus size={15} className="thread-details-icon" aria-hidden="true" />
            <span className="thread-details-label">Initialize Git</span>
          </button>
        ) : git ? (
          <>
            {canSwitchBranch ? (
              <>
                <div className="thread-details-split-row">
                  <button
                    type="button"
                    className="thread-details-row-btn"
                    aria-expanded={openMenu === 'branches'}
                    disabled={loading || busy}
                    onClick={() => setOpenMenu(current => (current === 'branches' ? null : 'branches'))}
                  >
                    <GitBranch size={15} className="thread-details-icon" aria-hidden="true" />
                    <span className="thread-details-label">{git.branch || 'Detached HEAD'}</span>
                  </button>
                  <button
                    type="button"
                    className="thread-details-chevron-btn"
                    aria-label="Switch branch"
                    aria-expanded={openMenu === 'branches'}
                    disabled={loading || busy}
                    onClick={() => setOpenMenu(current => (current === 'branches' ? null : 'branches'))}
                  >
                    <ChevronDown size={14} aria-hidden="true" />
                  </button>
                </div>

                {openMenu === 'branches' && (
                  <div className="thread-details-submenu" role="menu" aria-label="Git branches">
                    {git.branches.length === 0 ? (
                      <p className="thread-details-empty">No local branches yet.</p>
                    ) : (
                      git.branches.map(branch => (
                        <button
                          key={branch}
                          type="button"
                          role="menuitemradio"
                          aria-checked={branch === git.branch}
                          disabled={loading || busy || branch === git.branch}
                          onClick={() => void switchBranch(branch)}
                        >
                          <GitBranch size={13} aria-hidden="true" />
                          <span>{branch}</span>
                          {branch === git.branch && <Check size={13} className="thread-details-check" aria-hidden="true" />}
                        </button>
                      ))
                    )}
                  </div>
                )}
              </>
            ) : (
              <div
                className="thread-details-row thread-details-branch-row"
                title={`Branch: ${git.branch || 'Detached HEAD'} (locked after the thread starts)`}
              >
                <div className="thread-details-row-main">
                  <GitBranch size={15} className="thread-details-icon" aria-hidden="true" />
                  <span className="thread-details-label">{git.branch || 'Detached HEAD'}</span>
                </div>
              </div>
            )}

            <div className="thread-details-split-row">
              <button
                type="button"
                className="thread-details-row-btn"
                onClick={() => {
                  onClose();
                  onOpenReview();
                }}
              >
                <CloudUpload size={15} className="thread-details-icon" aria-hidden="true" />
                <span className="thread-details-label">Commit &amp; push</span>
              </button>
              <button
                type="button"
                className="thread-details-chevron-btn"
                aria-label="More Git actions"
                aria-expanded={openMenu === 'commit'}
                onClick={() => setOpenMenu(current => (current === 'commit' ? null : 'commit'))}
              >
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            </div>

            {openMenu === 'commit' && (
              <div className="thread-details-submenu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    onClose();
                    onOpenReview();
                  }}
                >
                  <FileDiff size={14} aria-hidden="true" />
                  <span>Review &amp; commit changes</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={loading}
                  onClick={() => {
                    setOpenMenu(null);
                    setRefreshTick(n => n + 1);
                  }}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  <span>Refresh Git status</span>
                </button>
              </div>
            )}

            <button
              type="button"
              className="thread-details-row-btn thread-details-changes-row"
              onClick={() => {
                onClose();
                onOpenReview();
              }}
            >
              <FileDiff size={15} className="thread-details-icon" aria-hidden="true" />
              <span className="thread-details-label">Changes</span>
              <span className="thread-details-muted">
                {git.upstream ? `vs ${git.upstream}` : 'vs HEAD'}
              </span>
              <span className="thread-details-diff-stats">
                {totals.added > 0 || totals.removed > 0 ? (
                  <>
                    <span className="thread-details-diff-add">+{totals.added}</span>
                    <span className="thread-details-diff-del">-{totals.removed}</span>
                  </>
                ) : (git.files?.length ?? 0) > 0 ? (
                  <span className="thread-details-muted">{git.files!.length} files</span>
                ) : (
                  <span className="thread-details-muted">Clean</span>
                )}
              </span>
            </button>
          </>
        ) : null}

        {conversationId && hasWorkspace && nativeAvailable && (
          <div className="thread-details-section">
            <div className="thread-details-section-head">
              <span><GitBranchPlus size={13} aria-hidden="true" /> Isolated worktree</span>
            </div>
            {worktree ? (
              <div className="thread-details-worktree-row">
                <span className="thread-details-muted" title={worktree.path}>Branch: {worktree.branch}</span>
                <div className="thread-details-inline-actions">
                  <button type="button" className="secondary" disabled={worktreeBusy || busy} onClick={() => void handleExitWorktree('keep')}>Keep</button>
                  <button type="button" className="secondary" disabled={worktreeBusy || busy} onClick={() => void handleExitWorktree('remove')}>Remove</button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="thread-details-row-btn"
                disabled={worktreeBusy || busy}
                onClick={() => void handleEnterWorktree()}
              >
                <GitBranchPlus size={14} className="thread-details-icon" aria-hidden="true" />
                <span className="thread-details-label">{worktreeBusy ? 'Creating worktree…' : 'Isolate in git worktree'}</span>
              </button>
            )}
          </div>
        )}

        {conversationId && snapshots.length > 0 && (
          <div className="thread-details-section">
            <div className="thread-details-section-head">
              <span><History size={13} aria-hidden="true" /> Snapshots ({snapshots.length})</span>
            </div>
            {stagedRevert ? (
              <div className="thread-details-revert-confirm" role="status">
                <span>Revert {stagedRevert.paths.length} file{stagedRevert.paths.length === 1 ? '' : 's'} to this snapshot?</span>
                <div className="thread-details-inline-actions">
                  <button type="button" className="primary" disabled={revertBusy} onClick={() => void handleCommitRevert()}>Confirm revert</button>
                  <button type="button" className="secondary" disabled={revertBusy} onClick={() => void handleDiscardRevert()}>Cancel</button>
                </div>
              </div>
            ) : (
              snapshots.slice(0, 5).map(snap => (
                <div key={snap.id} className="thread-details-snapshot-row">
                  <span className="thread-details-label" title={snap.repository ?? undefined}>{snap.repository ? snap.repository.split(/[\\/]/).pop() : snap.step ? `Step ${snap.step}` : 'Saved version'} · {snap.files.length} file{snap.files.length === 1 ? '' : 's'}</span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={snap.repository ? `Revert files in ${snap.repository}` : snap.step ? `Revert to step ${snap.step}` : 'Revert to the saved version'}
                    title="Stage revert to this snapshot"
                    disabled={revertBusy || busy}
                    onClick={() => void handleStageRevert(snap.id)}
                  >
                    <RotateCcw size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {conversationId && workspacePath && <ThreadRepositories conversationId={conversationId} workspacePath={workspacePath}
          busy={busy} revision={`${revision}:${refreshTick}`} />}

        {servers.length > 0 && (
          <div className="thread-details-section">
            <div className="thread-details-section-head"><span>Local addresses from terminals</span></div>
            {servers.map(server => (
              <div key={server.tab + server.url} className="linked-work-row">
                <button type="button" title={`Open ${server.url}`} onClick={() => onOpenUrl?.(server.url)}>{server.url.replace(/^https?:\/\//, '')}</button>
                <button type="button" aria-label={`Stop the terminal running ${server.url}`} onClick={() => void stopServer(server)}>Stop terminal</button>
              </div>
            ))}
          </div>
        )}
        {conversationId && <LinkedWork conversation={conversationId} root={workspacePath} />}
        {conversationId && subagents.length > 0 && (
          <div className="thread-details-section">
            <div className="thread-details-section-head">
              <span><Bot size={13} aria-hidden="true" /> Subagents ({subagents.length})</span>
            </div>
            {agentTree(subagents).map(({ sub, level }) => (
              <div key={sub.id} className="thread-details-snapshot-row">
                <details className="agent-tree-entry" style={{ marginInlineStart: Math.min(level, 4) * 10 }}>
                  <summary>{sub.label || 'Subagent'} · {sub.status}</summary>
                  <AgentDetails sub={sub} />
                  <small>Updated {new Date(sub.updatedAt).toLocaleString()}</small>
                  {sub.error && <p role="alert">{sub.error}</p>}
                </details>
                {sub.childConversationId && onOpenThread && (
                  <button type="button" className="icon-button" aria-label={`Open the thread of ${sub.label || 'this task'}`}
                    title="Open its thread" onClick={() => onOpenThread(sub.childConversationId!)}>
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </button>
                )}
                {sub.status === 'running' && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Stop subagent ${sub.label || sub.id}`}
                    title="Stop subagent"
                    onClick={() => void handleInterruptSubagent(sub.childRunId)}
                  >
                    <Square size={12} fill="currentColor" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {error && (
          <div className="thread-details-error" role="alert">
            <span>{error}</span>
            <button
              type="button"
              className="thread-details-icon-btn"
              aria-label="Dismiss error"
              onClick={() => setError('')}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {toggleHost !== undefined
        ? (toggleHost ? createPortal(toggleButton, toggleHost) : null)
        : toggleButton}
      {panel}
    </>
  );
});

export function agentTree(agents: SubagentRun[]) {
  const byParent = new Map<string, SubagentRun[]>();
  const seen = new Set<string>();
  const rows: { sub: SubagentRun; level: number }[] = [];
  for (const sub of agents) {
    const children = byParent.get(sub.parentRunId) ?? [];
    children.push(sub);
    byParent.set(sub.parentRunId, children);
  }
  function visit(sub: SubagentRun, level: number) {
    if (seen.has(sub.id)) return;
    seen.add(sub.id);
    rows.push({ sub, level });
    for (const child of byParent.get(sub.childRunId) ?? []) visit(child, level + 1);
  }
  const ids = new Set(agents.map(sub => sub.childRunId));
  for (const sub of agents) if (!ids.has(sub.parentRunId)) visit(sub, 0);
  for (const sub of agents) visit(sub, 0);
  return rows;
}

function AgentDetails({ sub }: { sub: SubagentRun }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.inspectSubagent>>>();
  const [error, setError] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const details = ref.current?.closest('details');
    if (!details) return;
    let active = true;
    function load() {
      if (!details?.open || !api.inspectSubagent) return;
      void api.inspectSubagent(sub.conversationId, sub.childRunId).then(result => {
        if (active) { setData(result); setError(''); }
      }).catch(e => { if (active) setError(errorMessage(e)); });
    }
    details.addEventListener('toggle', load);
    load();
    return () => { active = false; details.removeEventListener('toggle', load); };
  }, [sub.conversationId, sub.childRunId, sub.status]);
  return <div ref={ref}>
    {data?.model && <small>{data.model}</small>}
    <p>{sub.prompt}</p>
    {data?.answer && <><strong>Result</strong><p>{data.answer}{data.truncated && '…'}</p></>}
    {error && <p role="alert">{error}</p>}
    {sub.status === 'running' && !sub.childConversationId && <AgentReply sub={sub} />}
  </div>;
}

/** A task on another agent has a thread with its own composer. The others read
 * messages between their steps. */
function AgentReply({ sub }: { sub: SubagentRun }) {
  const [text, setText] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState('');
  async function send() {
    setState('sending');
    setError('');
    try {
      await api.messageSubagent(sub.conversationId, sub.childRunId, text);
      setText('');
      setState('sent');
    } catch (e) { setError(errorMessage(e)); setState('idle'); }
  }
  return <form className="agent-reply" onSubmit={event => { event.preventDefault(); void send(); }}>
    <textarea rows={2} maxLength={1000} aria-label={`Message ${sub.label || 'subagent'}`} placeholder="Message this subagent"
      value={text} onChange={event => { setText(event.target.value); setState('idle'); }} />
    <button className="secondary" disabled={state === 'sending' || !text.trim()}>Send</button>
    {state === 'sent' && <small role="status">Sent. It reads messages between steps.</small>}
    {error && <p role="alert">{error}</p>}
  </form>;
}
