import { GIT_BRANCH_CHANGED_EVENT } from '../lib/gitEvents';
import { ChatMark } from './ChatMark';
import { ProjectViewMenu, useProjectView } from './ProjectViewMenu';
import { useState, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SessionRunIndicator } from './SessionRunIndicator';
import './Sidebar.css';
import {
  Activity,
  Archive,
  Check,
  ChevronDown,
  Circle,
  CircleAlert,
  Clock3,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Layers,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  PenSquare,
  Pin,
  Plus,
  Search,
  SquareDashed,
  Trash2,
  X,
} from 'lucide-react';
import { confirm, open } from '@tauri-apps/plugin-dialog';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { extractDroppedFiles, isFileDrag } from '../lib/attachments';
import { allProjects, conversationProjectId, groupByProject } from '../lib/projects';
import { useProjectSettings } from '../lib/projectSettings';
import { formatDriverLabel } from '../lib/providerHub';
import type { Conversation, Hit, Project, ProviderHubSnapshot, WorkspaceIndex } from '../lib/types';
import { ProjectIconBadge } from './ProjectIconBadge';

export type Page = 'chat' | 'general' | 'knowledge' | 'appearance' | 'api-providers' | 'harnesses' | 'threads' | 'voice-agent' | 'scheduled-tasks' | 'connectors' | 'skills' | 'execution' | 'bash' | 'python' | 'web-search' | 'inference' | 'diagnostics' | 'security' | 'git' | 'issues' | 'pull-requests' | 'usage' | 'browser-use' | 'tools' | 'hooks' | 'permission-rules' | 'plugins' | 'snapshots' | 'keybindings' | 'projects' | 'worktrees' | 'maintenance' | 'about' | 'archive';

interface Props {
  page: Page;
  onPage: (page: Page) => void;
  conversations: Conversation[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNew: (projectId?: string | null) => void;
  busy: boolean;
  navigationBusy?: boolean;
  onMarkAllRead?: () => void;
  providers?: readonly { id: string; name: string }[];
  providerHub?: ProviderHubSnapshot | null;
  sessionRuns?: Record<string, import('../hooks/useSessionRuns').SessionRun>;
  pendingConversationIds?: readonly string[];
  search: string;
  onSearch: (search: string) => void;
  theme: string;
  onTheme: () => void;
  workspace?: WorkspaceIndex;
  onWorkspace?: (index: WorkspaceIndex) => void;
  onProject?: (id: string | null) => void;
  onDeleteConversations?: (ids: string[]) => Promise<void> | void;
  onRenameConversation?: (id: string, title: string) => Promise<void> | void;
  projectId?: string | null;
  lastProjectId?: string | null;
  onHit?: (id: string, messageId: string) => void;
  footer?: ReactNode;
  headerLeading?: ReactNode;
  headerTrailing?: ReactNode;
  onHeaderDoubleClick?: () => void;
  externalDragActive?: boolean;
  onDropFiles?: (files: File[]) => void;
}

function formatRelativeTime(timestamp: number, now: number): string {
  if (timestamp <= 0 || !Number.isFinite(new Date(timestamp).getTime())) return '';
  const diff = Math.max(0, now - timestamp);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  return `${months}mo`;
}

function formatPreviewTime(timestamp: number, now: number): string {
  if (timestamp <= 0 || !Number.isFinite(new Date(timestamp).getTime())) return '';
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60000);
  if (minutes < 1) return 'now';
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const [value, unit]: [number, Intl.RelativeTimeFormatUnit] = minutes < 60
    ? [minutes, 'minute']
    : hours < 24 ? [hours, 'hour']
    : days < 30 ? [days, 'day']
    : [Math.floor(days / 30), 'month'];
  return new Intl.RelativeTimeFormat(undefined, { numeric: 'always', style: 'long' }).format(-value, unit);
}

function readCollapsedFolders(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem('lmcode-collapsed-folders');
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === 'boolean'),
    ) as Record<string, boolean>;
  } catch {
    return {};
  }
}

const MRU_STORAGE_KEY = 'lmcode-project-mru-v1';

function readProjectMru(): Record<string, number> {
  try {
    const raw = localStorage.getItem(MRU_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)),
    ) as Record<string, number>;
  } catch {
    return {};
  }
}

const SIDEBAR_MIN_WIDTH = 220;
const SIDEBAR_MAX_WIDTH = 440;
const SIDEBAR_DEFAULT_WIDTH = 260;

function clampSidebarWidth(value: number): number {
  return Math.round(Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, value)));
}

function readSidebarWidth(): number {
  try {
    return clampSidebarWidth(Number(localStorage.getItem('lmcode-sidebar-width')) || SIDEBAR_DEFAULT_WIDTH);
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

function newProjectId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fall through to the entropy fallback below.
  }
  return `project-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

// Older conversations can have the first few bytes of an attachment message as their title.
export function historyTitle(title: string) {
  if (!title.startsWith('{"kind":"lmcode-attachments-v1"')) return title;
  const text = /^\{"kind":"lmcode-attachments-v1","text":"((?:[^"\\]|\\.)*)/.exec(title)?.[1];
  if (!text) return 'Attached files';
  try {
    return JSON.parse(`"${text}"`).trim() || 'Attached files';
  } catch {
    return 'Attached files';
  }
}

function FolderReveal({ expanded, children }: { expanded: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(expanded);
  const [shown, setShown] = useState(expanded);

  useEffect(() => {
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (expanded) {
      setMounted(true);
      // Mount at zero height, then reveal on the next frame so the grid track
      // transitions instead of jumping straight to its final height.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setShown(true));
      });
    } else {
      setShown(false);
      // Fallback ensures unmount even when transitions are disabled (reduced motion / jsdom).
      timer = setTimeout(() => setMounted(false), 450);
    }
    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
    };
  }, [expanded]);

  if (!mounted) return null;
  return (
    <div
      className={`codex-folder-reveal ${shown ? '' : 'is-collapsed'}`}
      aria-hidden={!expanded}
      inert={!expanded}
      onTransitionEnd={event => {
        if (!expanded && event.target === event.currentTarget && event.propertyName === 'grid-template-rows') {
          setMounted(false);
        }
      }}
    >
      <div className="codex-folder-reveal-inner">{children}</div>
    </div>
  );
}

export function Sidebar(props: Props) {
  const [width, setWidth] = useState(readSidebarWidth);
  const [sidebarDragging, setSidebarDragging] = useState(false);
  const sidebarDragDepth = useRef(0);
  const resizeHandleRef = useRef<HTMLDivElement>(null);
  const resizePointerId = useRef<number | null>(null);
  const resizeOriginLeft = useRef(0);
  const liveWidthRef = useRef(width);
  const pendingWidthRef = useRef<number | null>(null);
  const resizeRafRef = useRef<number | null>(null);

  const sidebarWidthTarget = () =>
    (resizeHandleRef.current?.closest('.app') as HTMLElement | null) ?? document.documentElement;

  useEffect(() => {
    liveWidthRef.current = width;
    sidebarWidthTarget().style.setProperty('--sidebar-width', `${width}px`);
    try {
      localStorage.setItem('lmcode-sidebar-width', String(width));
    } catch {
      // Storage may be full or denied; the in-memory width keeps the sidebar usable.
    }
  }, [width]);

  const finishResize = (commit: boolean) => {
    if (resizeRafRef.current !== null) {
      cancelAnimationFrame(resizeRafRef.current);
      resizeRafRef.current = null;
    }
    if (pendingWidthRef.current !== null) {
      const applied = pendingWidthRef.current;
      pendingWidthRef.current = null;
      if (commit) {
        liveWidthRef.current = applied;
        sidebarWidthTarget().style.setProperty('--sidebar-width', `${applied}px`);
        resizeHandleRef.current?.setAttribute('aria-valuenow', String(applied));
      }
    }
    const wasResizing = resizePointerId.current !== null;
    resizePointerId.current = null;
    document.documentElement.classList.remove('sidebar-resizing');
    if (commit && wasResizing) {
      setWidth(liveWidthRef.current);
    }
  };

  useEffect(() => () => finishResize(false), []);

  const [searchOpen, setSearchOpen] = useState(false);
  const showSearchField = searchOpen || !!props.search.trim();
  useEffect(() => {
    const showSearch = () => {
      setSearchOpen(true);
      setTimeout(() => document.querySelector<HTMLInputElement>('input[aria-label="Search conversations"]')?.focus(), 0);
    };
    window.addEventListener('lmcode-search', showSearch);
    return () => window.removeEventListener('lmcode-search', showSearch);
  }, []);

  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>(readCollapsedFolders);
  useEffect(() => {
    try {
      localStorage.setItem('lmcode-collapsed-folders', JSON.stringify(collapsedFolders));
    } catch {
      // Ignore storage quota or private-mode errors.
    }
  }, [collapsedFolders]);
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [pinnedCollapsed, setPinnedCollapsed] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [hoverPreview, setHoverPreview] = useState<{ id: string; left: number; top: number; folder?: boolean } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => () => {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
  }, []);

  function hideConversationPreview() {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverPreview(null);
  }

  const lastListScroll = useRef(-Infinity);
  function onListScroll() {
    lastListScroll.current = performance.now();
    hideConversationPreview();
  }

  function scheduleConversationPreview(id: string, row: HTMLButtonElement, folder = false) {
    if (window.matchMedia?.('(hover: none)').matches) return;
    // A stationary pointer crosses rows during wheel and touchpad scrolling.
    if (performance.now() - lastListScroll.current < 160 && !row.matches(':focus-visible')) return;
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    setHoverPreview(null);
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      if (!row.isConnected) return;
      const rect = (folder ? row.parentElement ?? row : row).getBoundingClientRect();
      const width = Math.min(300, window.innerWidth - 24);
      const right = rect.right + 12;
      const left = right + width <= window.innerWidth - 12
        ? right
        : Math.max(12, rect.left - width - 12);
      const top = Math.max(12, Math.min(rect.top, window.innerHeight - 112));
      setHoverPreview({ id, left, top, folder });
    }, 400);
  }
  const [projectMru, setProjectMru] = useState<Record<string, number>>(readProjectMru);
  useEffect(() => {
    try {
      localStorage.setItem(MRU_STORAGE_KEY, JSON.stringify(projectMru));
    } catch {
      // Ignore storage quota or private-mode errors.
    }
  }, [projectMru]);
  const [renamingRow, setRenamingRow] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [unfiledExpanded, setUnfiledExpanded] = useState(false);
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [projectMenuOpenId, setProjectMenuOpenId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);

  // Both lists scroll independently. Keep menus outside their clipping bounds.
  useLayoutEffect(() => {
    const menu = menuRef.current ?? projectMenuRef.current;
    if (!menu) return;
    const row = menu.closest('.codex-chat-item, .codex-folder-header');
    if (!row) return;
    const rect = row.getBoundingClientRect();
    const menuWidth = menu.offsetWidth;
    const menuHeight = menu.offsetHeight;
    const below = rect.bottom + 3;
    const above = rect.top - menuHeight - 3;
    menu.style.left = Math.max(8, rect.right - menuWidth) + 'px';
    menu.style.top = Math.max(8, below + menuHeight <= window.innerHeight - 8 ? below : above) + 'px';
    function dismiss(event: Event) {
      if (event.type === 'scroll' && !(event.target instanceof Element && event.target.matches('.sidebar-scroll'))) return;
      setMenuOpenId(null);
      setProjectMenuOpenId(null);
    }
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [menuOpenId, projectMenuOpenId]);

  useEffect(() => {
    function handlePointerDown(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpenId(null);
      }
      if (projectMenuRef.current && !projectMenuRef.current.contains(e.target as Node)) {
        setProjectMenuOpenId(null);
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setMenuOpenId(null);
        setProjectMenuOpenId(null);
        hideConversationPreview();
      }
    }
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const workspace = props.workspace ?? { projects: [], tasks: {} };
  const touchProjectMru = (id: string | null | undefined) => {
    if (!id) return;
    setProjectMru(prev => {
      const maxExisting = Math.max(
        0,
        ...Object.values(prev),
        ...Object.values(workspace.projectUsedAt ?? {}),
        ...props.conversations.map(c => c.updatedAt),
      );
      const nextTime = Math.max(Date.now(), maxExisting + 1);
      if ((prev[id] ?? 0) >= nextTime) return prev;
      return { ...prev, [id]: nextTime };
    });
  };
  const seenProjectsRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const currentIds = workspace.projects.map(p => p.id);
    if (seenProjectsRef.current === null) {
      seenProjectsRef.current = new Set(currentIds);
      return;
    }
    const added = currentIds.filter(id => !seenProjectsRef.current!.has(id));
    for (const id of currentIds) seenProjectsRef.current.add(id);
    for (const id of added) {
      if (!(workspace.projectUsedAt?.[id])) touchProjectMru(id);
    }
  }, [workspace.projects]);
  const prevProjectIdRef = useRef<string | null | undefined>(props.projectId);
  useEffect(() => {
    if (props.projectId && props.projectId !== prevProjectIdRef.current) {
      touchProjectMru(props.projectId);
    }
    prevProjectIdRef.current = props.projectId;
  }, [props.projectId]);

  async function change(action: () => Promise<WorkspaceIndex>): Promise<WorkspaceIndex | null> {
    setSaving(true);
    setError('');
    try {
      const next = await action();
      props.onWorkspace?.(next);
      return next;
    } catch (e) {
      setError(errorMessage(e));
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function addProject(): Promise<string | null> {
    if (!nativeAvailable) return null;
    try {
      const selected = await open({ directory: true, multiple: false, title: 'Select Project Folder' });
      if (!selected || typeof selected !== 'string') return null;
      const existing = workspace.projects.find(p => p.path === selected);
      if (existing) return existing.id;
      const parts = selected.replace(/\\/g, '/').split('/');
      const name = parts[parts.length - 1] || 'New Project';
      const id = newProjectId();
      const next = await change(() => api.saveProject({ id, name, path: selected }));
      if (!next) return null;
      const saved = next.projects.find(p => p.id === id) ?? next.projects.find(p => p.path === selected);
      if (saved?.id) touchProjectMru(saved.id);
      return saved?.id ?? null;
    } catch (e) {
      setError(errorMessage(e));
      return null;
    }
  }

  async function handleDeleteProject(project: Project) {
    if (saving || props.busy) return;
    const chatIds = props.conversations
      .filter(c => conversationProjectId(workspace, c.id) === project.id)
      .map(c => c.id);
    const confirmMessage = `Remove "${project.name}" from the project section?\n\nYour files on disk will not be deleted.${chatIds.length ? `\n\nThe ${chatIds.length} chat${chatIds.length === 1 ? '' : 's'} inside will be permanently deleted.` : ''}`;
    const confirmed = nativeAvailable
      ? await confirm(confirmMessage, { title: 'Remove project folder?', kind: 'warning' })
      : window.confirm(confirmMessage);
    if (!confirmed) return;

    if (workspace.projects.some(rp => rp.id === project.id)) {
      await change(async () => {
        const updated = await api.removeProject(project.id);
        await props.onDeleteConversations?.(chatIds);
        if (props.projectId === project.id) {
          props.onProject?.(null);
        }
        return updated;
      });
    } else if (props.projectId === project.id) {
      props.onProject?.(null);
    }
  }

  const [hits, setHits] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchAttempt, setSearchAttempt] = useState(0);

  useEffect(() => {
    const query = props.search.trim();
    setSearchError('');
    if (!query) {
      setHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        if (api.searchSessions) {
          const results = await api.searchSessions(query, 20);
          if (!cancelled) setHits(results || []);
        }
      } catch {
        if (!cancelled) { setHits([]); setSearchError('Conversation search failed. Try again.'); }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [props.search, searchAttempt]);

  const [view, changeView] = useProjectView();
  useEffect(() => {
    if (view.archived) setArchivedExpanded(true);
  }, [view.archived]);
  const projectSettings = useProjectSettings();
  const grouping = view['Group By'];
  const sort = view['Sort By'];
  const queryLower = props.search.trim().toLowerCase();
  const showBranchMetadata = grouping === 'None' || !!queryLower;
  const [branches, setBranches] = useState<Record<string, string>>({});
  const assigned = new Set(props.conversations.map(c => workspace.tasks[c.id]?.projectId));
  const checkoutIds = JSON.stringify(workspace.projects.filter(p => assigned.has(p.id)).map(p => p.id).sort());
  useEffect(() => {
    if (!showBranchMetadata || !nativeAvailable || !api.projectBranches || checkoutIds === '[]') return;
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
  }, [showBranchMetadata, checkoutIds]);
  const [repos, setRepos] = useState<Record<string, string>>({});
  const [repoLoading, setRepoLoading] = useState(false);
  const projectPaths = JSON.stringify(workspace.projects.map(p => [p.id, p.path]));
  useEffect(() => {
    if (grouping !== 'Repo' || !nativeAvailable) return;
    let stale = false;
    setRepoLoading(true);
    api.projectRepositories().then(result => {
      if (!stale) setRepos(result);
    }).catch(reason => {
      if (!stale) { setRepos({}); setError(errorMessage(reason)); }
    }).finally(() => { if (!stale) setRepoLoading(false); });
    return () => { stale = true; };
  }, [grouping, projectPaths]);

  function status(id: string) {
    const run = props.sessionRuns?.[id];
    if (run?.approvals.length) return 'Input needed';
    if (run?.generating) return run.activity?.state === 'queued' ? 'Waiting for a slot' : 'Working';
    if (props.pendingConversationIds?.includes(id)) return 'Unsent request';
    if (run?.unread) return 'New response';
    return 'Idle';
  }
  function autoPinned(id: string) {
    const run = props.sessionRuns?.[id];
    return view.autoPin && !!(run?.generating || run?.approvals.length);
  }
  function pinned(id: string) {
    return !!workspace.tasks[id]?.pinned || autoPinned(id);
  }
  function matches(id: string) {
    if (workspace.tasks[id]?.sideChat) return false;
    if (view.archived && !workspace.tasks[id]?.archived) return false;
    switch (view.Filters) {
      case 'Unread': return !!props.sessionRuns?.[id]?.unread;
      case 'Pinned': return pinned(id);
      case 'Working': return !!props.sessionRuns?.[id]?.generating;
      case 'Input needed': return !!props.sessionRuns?.[id]?.approvals.length;
      default: return true;
    }
  }
  const visibleHits = hits.filter(hit => matches(hit.conversationId));
  const matchingTitleConversations = props.conversations.map(item =>
    item.title.startsWith('{"kind":') ? { ...item, title: historyTitle(item.title) } : item
  ).filter(item =>
    matches(item.id) && item.title.toLowerCase().includes(queryLower)
  ).sort((a, b) => Number(pinned(b.id)) - Number(pinned(a.id)) ||
    (sort === 'Title' ? a.title.localeCompare(b.title) : b.updatedAt - a.updatedAt));

  const activeConversations = matchingTitleConversations.filter(
    item => Boolean(workspace.tasks[item.id]?.archived) === view.archived,
  );
  const archivedConversations = view.archived ? [] : matchingTitleConversations.filter(
    item => Boolean(workspace.tasks[item.id]?.archived),
  );
  const effectiveProjects = allProjects(workspace);
  const conversationsByProject = grouping === 'Project'
    ? groupByProject(workspace, activeConversations)
    : new Map<string | null, Conversation[]>();
  const projects = new Map(effectiveProjects.map(p => [p.id, p]));
  const ranks = new Map(view.order.map((id, i) => [id, i]));
  const projectOrderIndex = new Map(effectiveProjects.map((p, i) => [p.id, i]));
  function latest(id: string) {
    return (conversationsByProject.get(id) ?? []).reduce((time, c) => Math.max(time, c.updatedAt), 0);
  }
  function recentlyUsedScore(id: string) {
    return Math.max(
      projectMru[id] ?? 0,
      workspace.projectUsedAt?.[id] ?? 0,
      latest(id),
    );
  }
  const ordered = (grouping === 'Project' ? [...effectiveProjects] : []).sort((a, b) => {
    const pinDiff = Number(Boolean(projectSettings[b.id]?.pinned)) - Number(Boolean(projectSettings[a.id]?.pinned));
    if (pinDiff !== 0) return pinDiff;
    if (sort === 'Title') return a.name.localeCompare(b.name);
    if (sort === 'Manual Order') return (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity);
    if (sort === 'Last Updated') {
      return (latest(b.id) - latest(a.id)) || ((projectOrderIndex.get(b.id) ?? 0) - (projectOrderIndex.get(a.id) ?? 0));
    }
    return (recentlyUsedScore(b.id) - recentlyUsedScore(a.id))
      || ((projectOrderIndex.get(b.id) ?? 0) - (projectOrderIndex.get(a.id) ?? 0));
  });
  function moveProject(id: string, delta: number) {
    const order = ordered.map(p => p.id);
    const i = order.indexOf(id);
    if (i < 0) return;
    order.splice(i, 1);
    order.splice(Math.max(0, Math.min(order.length, i + delta)), 0, id);
    changeView({ order });
    setProjectMenuOpenId(null);
  }
  const hubInstances = new Map((props.providerHub?.config.instances ?? []).map(inst => [inst.id, inst]));
  const resolveConversationEnvironment = (c: Conversation): { key: string; label: string } => {
    if (c.providerId) {
      return {
        key: `api:${c.providerId}`,
        label: props.providers?.find(p => p.id === c.providerId)?.name ?? 'API provider',
      };
    }
    const instanceId = props.providerHub?.config.defaultInstanceId;
    if (instanceId && instanceId !== 'lmcode') {
      const inst = hubInstances.get(instanceId);
      const label = inst?.displayName.trim() || (inst ? formatDriverLabel(inst.driver) : formatDriverLabel(instanceId));
      return { key: `agent:${instanceId}`, label };
    }
    return { key: 'builtin', label: 'Built-in' };
  };
  const resolveConversationModel = (c: Conversation): string => {
    if (c.modelId) return c.modelId;
    const instanceId = props.providerHub?.config.defaultInstanceId;
    if (instanceId && instanceId !== 'lmcode') {
      const inst = hubInstances.get(instanceId);
      if (inst?.model) return inst.model;
      const statusItem = props.providerHub?.statuses.find(s => s.instanceId === instanceId);
      const def = statusItem?.models.find(m => m.isDefault) ?? statusItem?.models[0];
      if (def?.name) return def.name;
      return inst?.displayName.trim() || formatDriverLabel(inst?.driver ?? instanceId);
    }
    return 'No model selected';
  };
  const filtering = view.archived || view.Filters !== 'All';
  const groups = grouping === 'Project'
    ? ordered.filter(p => (view.archived || !projectSettings[p.id]?.archived || p.id === props.projectId)
      && (!filtering || conversationsByProject.get(p.id)?.length))
    : [];
  const unfiledConversations = grouping === 'None' ? activeConversations :
    grouping === 'Project' ? conversationsByProject.get(null) ?? [] : [];
  if (grouping !== 'Project' && grouping !== 'None') {
    for (const c of activeConversations) {
      const projectId = workspace.tasks[c.id]?.projectId;
      const path = grouping === 'Repo' && projectId && projects.has(projectId) ? repos[projectId] : undefined;
      const env = grouping === 'Environment' ? resolveConversationEnvironment(c) : null;
      const name = grouping === 'Status' ? status(c.id)
        : env ? env.label
        : path?.split(/[\\/]/).pop() || (repoLoading ? 'Checking repositories…' : 'No repository');
      const id = JSON.stringify([grouping, grouping === 'Repo' ? path : env ? env.key : name]);
      let list = conversationsByProject.get(id);
      if (!list) {
        groups.push({ id, name, path: grouping === 'Repo' ? path ?? '' : '' });
        list = [];
        conversationsByProject.set(id, list);
      }
      list.push(c);
    }
    if (sort === 'Title') groups.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === 'Last Updated' || sort === 'Recently Used') groups.sort((a, b) => latest(b.id) - latest(a.id));
    if (grouping === 'Status' && view.autoPin) {
      const rank = (name: string) => (name === 'Input needed' ? 0 : name === 'Working' ? 1 : 2);
      groups.sort((a, b) => rank(a.name) - rank(b.name));
    }
  }
  const pinnedConversations = view.archived ? [] : activeConversations.filter(c => pinned(c.id));
  const pinPriority = (id: string) => !autoPinned(id) ? 2 : props.sessionRuns?.[id]?.approvals.length ? 0 : 1;
  pinnedConversations.sort((a, b) => pinPriority(a.id) - pinPriority(b.id));

  // Reveal new work without overwriting the user's saved folder disclosures.
  const [foldedRuns, setFoldedRuns] = useState(new Set<string>());
  const previousPins = useRef(new Set<string>());
  useEffect(() => {
    const ids = Object.keys(props.sessionRuns ?? {}).filter(autoPinned);
    const started = ids.some(id => !previousPins.current.has(id));
    if (!started && ids.length === previousPins.current.size) return;
    if (started) setPinnedCollapsed(false);
    const current = new Set(ids);
    previousPins.current = current;
    setFoldedRuns(prev => new Set([...prev].filter(id => current.has(id))));
  }, [props.sessionRuns, view.autoPin]);

  function toggleFolder(id: string, running: Conversation[], collapsed: boolean) {
    if (running.length) {
      setFoldedRuns(prev => {
        const next = new Set(prev);
        for (const row of running) {
          if (collapsed) next.delete(row.id);
          else next.add(row.id);
        }
        return next;
      });
    }
    if (!running.length || !collapsedFolders[id]) {
      setCollapsedFolders(prev => ({ ...prev, [id]: !collapsed }));
    }
  }

  function previewRows(rows: Conversation[]) {
    return rows.filter((c, i) => i < 6 || autoPinned(c.id));
  }
  const unfiledPreview = previewRows(unfiledConversations);

  const newChatTarget = [props.projectId, props.lastProjectId, workspace.lastProjectId]
    .find(id => id && effectiveProjects.some(p => p.id === id))
    ?? ordered[0]?.id
    ?? effectiveProjects[0]?.id
    ?? null;
  const newChatTargetName = effectiveProjects.find(p => p.id === newChatTarget)?.name;

  const navBusy = props.navigationBusy ?? props.busy;

  function handleNewChat() {
    if (newChatTarget) touchProjectMru(newChatTarget);
    props.onNew(newChatTarget);
  }

  const isChatActive = (id: string) => {
    if (props.page !== 'chat') return false;
    return props.activeId === id;
  };

  async function commitRename(id: string) {
    const nextTitle = renameDraft.trim();
    setRenamingRow(null);
    if (!nextTitle) return;
    if (props.onRenameConversation) {
      await props.onRenameConversation(id, nextTitle);
    } else if (nativeAvailable) {
      try {
        await api.renameConversation(id, nextTitle);
      } catch (e) {
        setError(errorMessage(e));
      }
    }
  }

  async function handleDeleteChat(c: Conversation) {
    const message = `Delete "${c.title}"? This cannot be undone.`;
    const confirmed = nativeAvailable
      ? await confirm(message, { title: 'Delete task?', kind: 'warning' })
      : window.confirm(message);
    if (!confirmed) return;
    props.onDeleteConversations?.([c.id]);
  }

  function renderGroupIcon(group: Project, isCollapsed: boolean) {
    if (grouping === 'Project') {
      const iconConfig = projectSettings[group.id]?.icon;
      if (iconConfig && iconConfig.kind !== 'auto') {
        return <ProjectIconBadge projectId={group.id} name={group.name} config={iconConfig} size="xs" />;
      }
      const FolderIcon = isCollapsed ? Folder : FolderOpen;
      return <FolderIcon size={16} className="codex-folder-icon" aria-hidden="true" />;
    }
    if (grouping === 'Repo') {
      if (group.path) return <FolderGit2 size={15} className="codex-folder-icon" aria-hidden="true" />;
      const FolderIcon = isCollapsed ? Folder : FolderOpen;
      return <FolderIcon size={15} className="codex-folder-icon" aria-hidden="true" />;
    }
    if (grouping === 'Environment') {
      return <Layers size={15} className="codex-folder-icon" aria-hidden="true" />;
    }
    if (group.name === 'Input needed' || group.name === 'Unsent request') {
      return <CircleAlert size={14} className="codex-folder-icon" aria-hidden="true" />;
    }
    if (group.name === 'Waiting for a slot') {
      return <Clock3 size={14} className="codex-folder-icon" aria-hidden="true" />;
    }
    if (group.name === 'Working') {
      return <Activity size={14} className="codex-folder-icon" aria-hidden="true" />;
    }
    if (group.name === 'New response') {
      return <MessageCircle size={14} className="codex-folder-icon" aria-hidden="true" />;
    }
    return <Circle size={12} className="codex-folder-icon" aria-hidden="true" />;
  }

  function renderChatItem(
    c: Conversation,
    options: { inPinned?: boolean; inStatusGroup?: boolean; detailed?: boolean } = {},
  ) {
    const inPinned = !!options.inPinned;
    const isDetailed = options.detailed ?? grouping === 'None';
    const rowKey = `${inPinned ? 'pin' : 'chat'}:${c.id}`;
    const meta = workspace.tasks[c.id] ?? { projectId: null, archived: false, pinned: false };
    const active = isChatActive(c.id);
    const state = status(c.id);
    const isRunning = !!props.sessionRuns?.[c.id]?.generating;
    const needsAttention = state === 'Input needed';
    const project = projects.get(meta.projectId ?? '');
    const projectName = project?.name ?? 'No project';
    const branch = isDetailed && project ? branches[project.id] : undefined;
    const subtitle = view.Subtitle === 'Model' ? resolveConversationModel(c)
      : view.Subtitle === 'Status' ? state
      : inPinned && !isDetailed ? projectName : '';
    const showTime = view.Decorations === 'Time and pins' || view.Decorations === 'Time';
    const showPins = view.Decorations === 'Time and pins' || view.Decorations === 'Pins';
    const time = showTime ? formatRelativeTime(c.updatedAt, now) : '';
    const itemBusy = navBusy || isRunning;
    const rawDetail = view.Subtitle !== 'Status' && (needsAttention || state === 'Waiting for a slot' || state === 'Unsent request')
      ? state : subtitle;
    const detail = options.inStatusGroup && rawDetail === state ? '' : rawDetail;
    const indicator = needsAttention || state === 'Unsent request' ? <CircleAlert size={15} className="chat-attention" />
      : state === 'Waiting for a slot' ? <Clock3 size={14} />
      : isRunning && view['Running Indicator'] !== 'Off' ? <SessionRunIndicator style={view['Running Indicator']} />
      : state === 'New response' ? <span className="chat-unread" />
      : showPins && meta.pinned ? <Pin size={13} className="chat-pin-icon" /> : null;
    const previewTime = formatRelativeTime(c.updatedAt, now);
    const previewId = `conversation-hover-preview-${c.id}`;

    if (renamingRow === rowKey) {
      return (
        <form
          key={rowKey}
          className="sidebar-task codex-chat-item sidebar-inline-rename"
          onSubmit={e => {
            e.preventDefault();
            void commitRename(c.id);
          }}
        >
          <input
            autoFocus
            aria-label={`Rename ${c.title}`}
            maxLength={160}
            value={renameDraft}
            onChange={e => setRenameDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setRenamingRow(null);
              }
            }}
          />
          <button type="submit" className="icon-button" aria-label="Save title">
            <Check size={13} />
          </button>
          <button type="button" className="icon-button" aria-label="Cancel rename" onClick={() => setRenamingRow(null)}>
            <X size={13} />
          </button>
        </form>
      );
    }

    return (
      <div
        key={rowKey}
        className={`sidebar-task codex-chat-item ${isDetailed ? 'is-detailed' : 'is-compact'} ${active ? 'active-conversation' : ''} ${isRunning ? 'is-running' : ''} ${needsAttention ? 'is-attention' : ''} ${menuOpenId === rowKey ? 'menu-open' : ''}`}
      >
        <button
          className="codex-chat-btn"
          aria-label={c.title}
          aria-current={active ? 'page' : undefined}
          aria-describedby={hoverPreview?.id === c.id ? previewId : undefined}
          aria-description={[projectName, previewTime, state === 'Idle' ? '' : state].filter(Boolean).join(', ') || undefined}
          disabled={navBusy}
          onMouseEnter={e => scheduleConversationPreview(c.id, e.currentTarget)}
          onMouseLeave={hideConversationPreview}
          onFocus={e => scheduleConversationPreview(c.id, e.currentTarget)}
          onBlur={hideConversationPreview}
          onClick={() => {
            hideConversationPreview();
            const pid = conversationProjectId(workspace, c.id);
            if (pid) touchProjectMru(pid);
            props.onSelect(c.id);
          }}
        >
          {indicator && <span className="chat-marker" aria-hidden="true">{indicator}</span>}
          <span className="codex-chat-copy">
            {isDetailed && (
              <span className="thread-project">
                {project ? <ProjectIconBadge projectId={project.id} name={project.name} config={projectSettings[project.id]?.icon} size="xs" />
                  : <SquareDashed size={14} aria-hidden="true" />}
                <span title={project?.path}>{projectName}</span>
              </span>
            )}
            <span className="codex-chat-title">{c.title}</span>
            {branch && <span className="thread-branch" title={branch}>
              <GitBranch size={12} aria-hidden="true" /><span>{branch}</span>
            </span>}
            {detail && <small className={needsAttention ? 'chat-attention' : ''}>{detail}</small>}
          </span>
        </button>
        <div className="codex-chat-trailing">
          {time && <time className="codex-chat-time" title={new Date(c.updatedAt).toLocaleString()} dateTime={new Date(c.updatedAt).toISOString()}>{time}</time>}
          <button
            className="icon-button codex-chat-more-btn"
            aria-label={`Options for ${c.title}`}
            title="Options"
            aria-expanded={menuOpenId === rowKey}
            aria-haspopup="menu"
            disabled={itemBusy}
            onClick={e => {
              e.stopPropagation();
              setMenuOpenId(menuOpenId === rowKey ? null : rowKey);
            }}
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
        {menuOpenId === rowKey && (
          <div className="task-dropdown-menu" role="menu" ref={menuRef}>
            <button
              role="menuitem"
              aria-label={`Rename ${c.title}`}
              disabled={saving || itemBusy || !nativeAvailable}
              onClick={() => {
                setMenuOpenId(null);
                setRenameDraft(c.title);
                setRenamingRow(rowKey);
              }}
            >
              <Pencil size={13} />
              <span>Rename task</span>
            </button>
            <button
              role="menuitem"
              aria-label={`${meta.pinned ? 'Unpin' : 'Pin'} ${c.title}`}
              disabled={saving || itemBusy || !nativeAvailable}
              onClick={() => {
                void change(() => api.saveTaskMeta(c.id, { ...meta, pinned: !meta.pinned }));
                setMenuOpenId(null);
              }}
            >
              <Pin size={13} />
              <span>{meta.pinned ? 'Unpin task' : 'Pin task'}</span>
            </button>
            <button
              role="menuitem"
              aria-label={`${meta.archived ? 'Restore' : 'Archive'} ${c.title}`}
              disabled={saving || itemBusy || !nativeAvailable}
              onClick={() => {
                void change(() => api.saveTaskMeta(c.id, { ...meta, archived: !meta.archived }));
                setMenuOpenId(null);
              }}
            >
              <Archive size={13} />
              <span>{meta.archived ? 'Restore task' : 'Archive task'}</span>
            </button>
            {props.onDeleteConversations && (
              <button
                role="menuitem"
                className="menu-item-danger"
                aria-label={`Delete ${c.title}`}
                disabled={saving || itemBusy}
                onClick={() => {
                  setMenuOpenId(null);
                  void handleDeleteChat(c);
                }}
              >
                <Trash2 size={13} />
                <span>Delete task</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const sectionHeading = view.archived
    ? 'Archived'
    : grouping === 'Project' ? 'Projects'
    : grouping === 'Repo' ? 'Repositories'
    : grouping === 'Environment' ? 'Environments'
    : grouping === 'Status' ? 'Status'
    : 'Conversations';
  const flatRowLayout = grouping === 'None';

  return (
    <aside
      className="sidebar codex-sidebar"
      aria-label="Conversations"
      data-drop-zone="sidebar"
      data-drop-active={(sidebarDragging || props.externalDragActive) ? 'true' : undefined}
      onDragEnter={event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        sidebarDragDepth.current += 1;
        setSidebarDragging(true);
      }}
      onDragOver={event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        setSidebarDragging(true);
      }}
      onDragLeave={event => {
        if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget as Node)) return;
        sidebarDragDepth.current = Math.max(0, sidebarDragDepth.current - 1);
        if (sidebarDragDepth.current === 0) setSidebarDragging(false);
      }}
      onDrop={event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        sidebarDragDepth.current = 0;
        setSidebarDragging(false);
        const dropped = extractDroppedFiles(event.dataTransfer);
        if (dropped.length) props.onDropFiles?.(dropped);
      }}
    >
      {(sidebarDragging || props.externalDragActive) && (
        <div className="drop-overlay" aria-live="polite">
          <div className="drop-overlay-card">
            <FolderPlus size={20} aria-hidden="true" />
            <strong>Drop folder to add project</strong>
            <span>Files attach to the active chat</span>
          </div>
        </div>
      )}
      <div
        ref={resizeHandleRef}
        className="sidebar-resize"
        role="separator"
        aria-label="Resize sidebar"
        aria-orientation="vertical"
        aria-valuenow={width}
        aria-valuemin={SIDEBAR_MIN_WIDTH}
        aria-valuemax={SIDEBAR_MAX_WIDTH}
        tabIndex={0}
        onDoubleClick={() => setWidth(SIDEBAR_DEFAULT_WIDTH)}
        onPointerDown={e => {
          if (e.button !== 0) return;
          e.preventDefault();
          window.getSelection()?.removeAllRanges();
          resizePointerId.current = e.pointerId;
          resizeOriginLeft.current = e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
          document.documentElement.classList.add('sidebar-resizing');
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Ignore synthetic pointer events without an active pointer.
          }
        }}
        onPointerMove={e => {
          if (resizePointerId.current !== e.pointerId) return;
          const next = clampSidebarWidth(e.clientX - resizeOriginLeft.current);
          if (next === liveWidthRef.current && pendingWidthRef.current === null) return;
          pendingWidthRef.current = next;
          if (resizeRafRef.current === null) {
            resizeRafRef.current = requestAnimationFrame(() => {
              resizeRafRef.current = null;
              if (pendingWidthRef.current === null) return;
              const applied = pendingWidthRef.current;
              pendingWidthRef.current = null;
              liveWidthRef.current = applied;
              sidebarWidthTarget().style.setProperty('--sidebar-width', `${applied}px`);
              resizeHandleRef.current?.setAttribute('aria-valuenow', String(applied));
            });
          }
        }}
        onPointerUp={e => {
          if (resizePointerId.current !== e.pointerId) return;
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          finishResize(true);
        }}
        onPointerCancel={() => finishResize(true)}
        onLostPointerCapture={() => finishResize(true)}
        onKeyDown={e => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            setWidth(w => clampSidebarWidth(w + (e.key === 'ArrowLeft' ? -10 : 10)));
          }
        }}
      />

      {/* Integrated top bar aligned with center and right column headers */}
      <div className="sidebar-top-bar">
        {props.headerLeading}
        <button
          className="sidebar-brand-btn"
          aria-label="LM Code home"
          title="Home"
          disabled={navBusy}
          onClick={() => props.onPage('chat')}
        >
          <ChatMark />
        </button>
        {props.headerTrailing}
        <div
          className="titlebar-drag-region sidebar-header-drag"
          data-tauri-drag-region
          aria-hidden="true"
          onDoubleClick={props.onHeaderDoubleClick}
        />
      </div>

      <div className="sidebar-new-row">
        <div className="sidebar-top-actions">
          <button
            className="icon-button sidebar-search-toggle"
            aria-label={showSearchField ? 'Close search' : 'Search conversations'}
            title={showSearchField ? 'Close search' : 'Search (Ctrl+K)'}
            aria-expanded={showSearchField}
            onClick={() => {
              if (showSearchField) props.onSearch('');
              setSearchOpen(!showSearchField);
            }}
          >
            {showSearchField ? <X size={16} /> : <Search size={16} />}
            <span>{showSearchField ? 'Close search' : 'Search'}</span>
          </button>
          <ProjectViewMenu view={view} change={changeView}
            markRead={Object.values(props.sessionRuns ?? {}).some(run => run.unread) ? props.onMarkAllRead : undefined} />
          <button
            className="add-project-btn"
            aria-label="Add project"
            title="Add project folder"
            disabled={navBusy || saving || !nativeAvailable}
            onClick={() => void addProject()}
          >
            <FolderPlus size={16} />
          </button>
          <button
            className="icon-button new-chat"
            aria-label="New conversation"
            title={newChatTargetName ? `New chat in ${newChatTargetName}` : 'New chat — add a project folder first'}
            disabled={navBusy}
            onClick={handleNewChat}
          >
            <PenSquare size={16} />
          </button>
        </div>
      </div>

      {showSearchField && (
        <label className="search-field sidebar-search">
          <Search size={14} />
          <input
            type="search"
            autoFocus
            aria-label="Search conversations"
            placeholder="Search chats and messages"
            value={props.search}
            onChange={e => props.onSearch(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                e.preventDefault();
                props.onSearch('');
                setSearchOpen(false);
              }
            }}
          />
        </label>
      )}

      {!queryLower && pinnedConversations.length > 0 && (
        <section className="sidebar-pinned" aria-label="Pinned">
          <button
            type="button"
            className="sidebar-section-header sidebar-pinned-toggle"
            aria-expanded={!pinnedCollapsed}
            onClick={() => setPinnedCollapsed(v => !v)}
          >
            <Pin size={13} aria-hidden="true" />
            Pinned
            <span className="codex-folder-count" aria-hidden="true">{pinnedConversations.length}</span>
            <ChevronDown size={13} className={`codex-folder-chevron ${pinnedCollapsed ? 'collapsed' : ''}`} aria-hidden="true" />
          </button>
          {!pinnedCollapsed && (
            <div className="sidebar-scroll sidebar-pinned-list" onScroll={onListScroll}>
              {pinnedConversations.map(c => renderChatItem(c, { inPinned: true, detailed: flatRowLayout }))}
            </div>
          )}
        </section>
      )}

      {!queryLower && (
        <div className="sidebar-section-header">
          <span>{sectionHeading}</span>
          {view.Filters !== 'All' && (
            <button className="sidebar-filter" aria-label={`Clear filter ${view.Filters}`} title="Clear filter" onClick={() => changeView({ Filters: 'All' })}>
              {view.Filters}<X size={12} />
            </button>
          )}
        </div>
      )}

      {error && <p role="alert" className="sidebar-error">{error}</p>}

      {/* Project list & nested chats */}
      <div className="conversation-list sidebar-scroll codex-project-list" onScroll={onListScroll}>
        {!props.search.trim() && !filtering && !effectiveProjects.length && !activeConversations.length && <p className="sidebar-project-empty">Add a folder to start a project.</p>}
        {props.search.trim() ? (
          <>
            <div className="history-heading" role="status" aria-live="polite" aria-atomic="true">
              <span>{searching ? 'Searching conversations…' : 'Search results'}</span>
              <span>{matchingTitleConversations.length + visibleHits.length}</span>
            </div>
            {matchingTitleConversations.map(c => renderChatItem(c, { detailed: true }))}
            {visibleHits.length > 0 && (
              <div className="search-hits-group">
                <div className="search-hits-heading">
                  <small>Matching messages</small>
                </div>
                {visibleHits.map(hit => (
                  <button
                    key={`${hit.conversationId}-${hit.messageId}`}
                    className={`search-hit-item ${props.activeId === hit.conversationId && props.page === 'chat' ? 'active-conversation' : ''}`}
                    disabled={navBusy}
                    onClick={() => props.onHit ? props.onHit(hit.conversationId, hit.messageId) : props.onSelect(hit.conversationId)}
                    title={`${historyTitle(hit.conversationTitle)}: ${hit.excerpt}`}
                  >
                    <div className="hit-title">
                      <MessageCircle size={12} />
                      <strong>{historyTitle(hit.conversationTitle)}</strong>
                    </div>
                    <div className="hit-excerpt">{hit.excerpt}</div>
                  </button>
                ))}
              </div>
            )}
            {searchError && <p className="error" role="alert">{searchError}<button onClick={() => setSearchAttempt(attempt => attempt + 1)}>Retry search</button></p>}
            {!searchError && !matchingTitleConversations.length && !visibleHits.length && !searching && (
              <p className="history-empty">No matching conversations found.</p>
            )}
          </>
        ) : (
          <>
            {filtering && !matchingTitleConversations.length && <p className="sidebar-project-empty">No conversations match this view.</p>}
            {groups.map(project => {
              const projectConversations = conversationsByProject.get(project.id) ?? [];

              const running = projectConversations.filter(c => autoPinned(c.id));
              const isCollapsed = !!collapsedFolders[project.id] && running.every(c => foldedRuns.has(c.id));
              const isExpanded = !!expandedProjects[project.id];
              const preview = previewRows(projectConversations);
              const totalCount = projectConversations.length;
              const hasMore = preview.length < totalCount;

              return (
                <div className="codex-project-group" key={project.id}>
                  <div
                    className={`codex-folder-header ${grouping === 'Project' && props.projectId === project.id ? 'active-folder' : ''} ${projectMenuOpenId === project.id ? 'menu-open' : ''}`}
                    onContextMenu={e => {
                      e.preventDefault();
                      if (grouping === 'Project') setProjectMenuOpenId(project.id);
                    }}
                  >
                    <button
                      type="button"
                      className="codex-folder-label"
                      aria-expanded={!isCollapsed}
                      aria-describedby={hoverPreview?.folder && hoverPreview.id === project.id ? 'folder-preview' : undefined}
                      onMouseEnter={e => grouping === 'Project' && scheduleConversationPreview(project.id, e.currentTarget, true)}
                      onMouseLeave={hideConversationPreview}
                      onBlur={hideConversationPreview}
                      onMouseDown={hideConversationPreview}
                      onClick={() => toggleFolder(project.id, running, isCollapsed)}
                    >
                      <ChevronDown
                        size={13}
                        className={`codex-folder-chevron ${isCollapsed ? 'collapsed' : ''}`}
                      />
                      {renderGroupIcon(project, isCollapsed)}
                      <span className="codex-folder-name">{project.name}</span>
                    </button>

                    {totalCount > 0 && (
                      <span className="codex-folder-count" aria-hidden="true">{totalCount}</span>
                    )}

                    {grouping === 'Project' && <div className="codex-folder-actions" onClick={e => e.stopPropagation()}>
                      <button
                        className="codex-folder-action-btn"
                        aria-label={`New chat in ${project.name}`}
                        title={`New chat in ${project.name}`}
                        disabled={navBusy}
                        onClick={e => {
                          e.stopPropagation();
                          setCollapsedFolders(prev => ({ ...prev, [project.id]: false }));
                          touchProjectMru(project.id);
                          props.onNew(project.id);
                        }}
                      >
                        <Plus size={13} />
                      </button>

                      <button
                        className="codex-folder-action-btn action-danger"
                        aria-label={`Delete folder ${project.name}`}
                        title={`Delete folder ${project.name}`}
                        disabled={props.busy || saving}
                        onClick={e => {
                          e.stopPropagation();
                          void handleDeleteProject(project);
                        }}
                      >
                        <Trash2 size={13} />
                      </button>

                      <button
                        className="codex-folder-action-btn codex-folder-more-btn"
                        aria-label={`Options for ${project.name}`}
                        title="Options"
                        disabled={navBusy || saving}
                        onClick={e => {
                          e.stopPropagation();
                          setProjectMenuOpenId(projectMenuOpenId === project.id ? null : project.id);
                        }}
                      >
                        <MoreHorizontal size={13} />
                      </button>

                      {projectMenuOpenId === project.id && (
                        <div
                          className="task-dropdown-menu codex-folder-dropdown-menu"
                          role="menu"
                          ref={projectMenuRef}
                          onClick={e => e.stopPropagation()}
                        >
                          {sort === 'Manual Order' && ordered.length > 1 && <>
                            <button role="menuitem" disabled={ordered[0].id === project.id} onClick={() => moveProject(project.id, -1)}>Move up</button>
                            <button role="menuitem" disabled={ordered[ordered.length - 1].id === project.id} onClick={() => moveProject(project.id, 1)}>Move down</button>
                          </>}
                          <button
                            role="menuitem"
                            aria-label={`New chat in ${project.name}`}
                            disabled={navBusy}
                            onClick={() => {
                              setProjectMenuOpenId(null);
                              setCollapsedFolders(prev => ({ ...prev, [project.id]: false }));
                              touchProjectMru(project.id);
                              props.onNew(project.id);
                            }}
                          >
                            <Plus size={13} />
                            <span>New chat</span>
                          </button>
                          <button
                            role="menuitem"
                            className="menu-item-danger"
                            aria-label={`Delete folder ${project.name}`}
                            disabled={saving || props.busy}
                            onClick={() => {
                              setProjectMenuOpenId(null);
                              void handleDeleteProject(project);
                            }}
                          >
                            <Trash2 size={13} />
                            <span>Delete folder</span>
                          </button>
                        </div>
                      )}
                    </div>}
                  </div>

                  <FolderReveal expanded={!isCollapsed}>
                    <div className="codex-nested-tasks">
                      {totalCount === 0 && (
                        <p className="codex-folder-empty">No chats yet</p>
                      )}

                      {(isExpanded ? projectConversations : preview).map(c =>
                        renderChatItem(c, { detailed: false, inStatusGroup: grouping === 'Status' }),
                      )}

                      {hasMore && (
                        <button
                          className="codex-see-all-btn"
                          onClick={() => setExpandedProjects(p => ({ ...p, [project.id]: !p[project.id] }))}
                        >
                          {isExpanded ? 'Show less' : `See all (${totalCount})`}
                        </button>
                      )}
                    </div>
                  </FolderReveal>
                </div>
              );
            })}

            {unfiledConversations.length > 0 && (
              <div className="codex-project-group">
                {(unfiledExpanded ? unfiledConversations : unfiledPreview).map(c =>
                  renderChatItem(c, { detailed: flatRowLayout }),
                )}
                {unfiledConversations.length > unfiledPreview.length && (
                  <button
                    className="codex-see-all-btn"
                    onClick={() => setUnfiledExpanded(v => !v)}
                  >
                    {unfiledExpanded ? 'Show less' : `See all (${unfiledConversations.length})`}
                  </button>
                )}
              </div>
            )}

            {archivedConversations.length > 0 && (
              <div className="codex-project-group sidebar-archived-group">
                <div className="codex-folder-header">
                  <button
                    type="button"
                    className="codex-folder-label"
                    aria-expanded={archivedExpanded}
                    onClick={() => setArchivedExpanded(v => !v)}
                  >
                    <ChevronDown
                      size={13}
                      className={`codex-folder-chevron ${archivedExpanded ? '' : 'collapsed'}`}
                    />
                    <Archive size={13} className="codex-folder-icon" />
                    <span className="codex-folder-name">Archived</span>
                  </button>
                  <span className="codex-folder-count" aria-hidden="true">{archivedConversations.length}</span>
                </div>
                <FolderReveal expanded={archivedExpanded}>
                  <div className={`codex-nested-tasks ${flatRowLayout ? 'is-detailed' : ''}`}>
                    {archivedConversations.map(c => renderChatItem(c, { detailed: flatRowLayout }))}
                  </div>
                </FolderReveal>
              </div>
            )}

            <div className="codex-project-list-footer">
              <button
                className="codex-empty-add-btn"
                onClick={() => void addProject()}
                disabled={navBusy || saving || !nativeAvailable}
              >
                <Plus size={12} />
                <span>Add project folder</span>
              </button>
            </div>
          </>
        )}
      </div>
      {hoverPreview && (() => {
        if (hoverPreview.folder) {
          const project = projects.get(hoverPreview.id);
          if (!project) return null;
          const count = conversationsByProject.get(project.id)?.length ?? 0;
          return createPortal(
            <div id="folder-preview" role="tooltip" className="conversation-hover-preview"
              style={{ left: hoverPreview.left, top: hoverPreview.top }}>
              <div className="conversation-hover-title">{project.name}</div>
              <div className="conversation-hover-meta">{count} {count === 1 ? 'chat' : 'chats'}</div>
              {project.path && <div className="conversation-hover-project">{project.path}</div>}
            </div>, document.body,
          );
        }
        const conversation = props.conversations.find(item => item.id === hoverPreview.id);
        if (!conversation) return null;
        const projectId = conversationProjectId(workspace, conversation.id);
        const projectName = projects.get(projectId ?? '')?.name ?? 'No project';
        return createPortal(
          <div
            id={`conversation-hover-preview-${conversation.id}`}
            className="conversation-hover-preview"
            role="tooltip"
            style={{ left: hoverPreview.left, top: hoverPreview.top }}
          >
            <div className="conversation-hover-title">{historyTitle(conversation.title)}</div>
            <div className="conversation-hover-meta">
              <time dateTime={new Date(conversation.updatedAt).toISOString()}>
                {formatPreviewTime(conversation.updatedAt, now)}
              </time>
              <span className="conversation-hover-project">{projectName}</span>
            </div>
          </div>,
          document.body,
        );
      })()}
      {props.footer}
    </aside>
  );
}
