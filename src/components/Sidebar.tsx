import { historyTitle } from '../lib/threadTitle';
import { queueStatus } from '../lib/queueStatus';
import { formatRelativeTime, formatSidebarTooltipDate, MRU_STORAGE_KEY, newProjectId, readCollapsedFolders, readProjectMru } from '../lib/sidebarState';
import { useSidebarSearch } from '../hooks/useSidebarSearch';
import { SavedSearches, SearchFilters, SearchHits } from './SidebarSearch';
import { FolderReveal, LongList } from './SidebarLists';
import { SidebarResizer } from './SidebarResizer';
import { FolderHoverPreview, QueueBadge, ThreadHoverPreview } from './ThreadHoverPreview';
import { useWorkLinks } from '../lib/linkedWork';
import { useConversationSearch } from '../hooks/useConversationSearch';
import { useThreadAgents } from '../hooks/useThreadAgents';
import { removeProject, type DeleteChats } from '../lib/removeProject';
import { GIT_BRANCH_CHANGED_EVENT } from '../lib/gitEvents';
import { ChatMark } from './ChatMark';
import { ProjectViewMenu, useProjectView } from './ProjectViewMenu';
import { memo, useState, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SessionRunIndicator } from './SessionRunIndicator';
import './Sidebar.css';
import {
  AppWindow,
  Activity,
  Archive,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  Clock3,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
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
  Undo2,
  X,
} from 'lucide-react';
import { confirm, open } from '@tauri-apps/plugin-dialog';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { extractDroppedFiles, isFileDrag } from '../lib/attachments';
import { allProjects, conversationProjectId, groupByProject } from '../lib/projects';
import { useProjectSettings } from '../lib/projectSettings';
import { computeAccountBadges, formatDriverLabel, resolveApiProviderBrand } from '../lib/providerHub';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import { SnoozeOptions } from './SnoozeOptions';
import { isSettled, isSnoozed, settleMeta } from '../lib/settledThreads';
import { resolveThreadSettings, useThreadSettings } from '../lib/threadSettings';
import type { Conversation, Project, ProviderConnection, ProviderHubSnapshot, WorkspaceIndex } from '../lib/types';
import { ProjectIconBadge } from './ProjectIconBadge';

/** Pages of the organization that manages this device. */
export type OrganizationPage = 'organization' | 'org-members' | 'org-policies' | 'org-ai' | 'org-tools' | 'org-devices' | 'org-sync' | 'org-security' | 'org-shared';
export type Page = 'chat' | 'general' | 'knowledge' | 'appearance' | 'api-providers' | 'harnesses' | 'threads' | 'voice-agent' | 'scheduled-tasks' | 'connectors' | 'skills' | 'execution' | 'bash' | 'python' | 'inference' | 'diagnostics' | 'security' | 'git' | 'issues' | 'pull-requests' | 'usage' | 'browser-use' | 'tools' | 'hooks' | 'permission-rules' | 'plugins' | 'snapshots' | 'keybindings' | 'projects' | 'worktrees' | 'maintenance' | 'storage' | 'about' | 'archive' | OrganizationPage;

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
  providers?: readonly (Pick<ProviderConnection, 'id' | 'name'> & Partial<Pick<ProviderConnection, 'baseUrl' | 'apiFormat'>>)[];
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
  onTrash?: (id: string) => Promise<void>;
  onDeleteConversations?: DeleteChats;
  onRenameConversation?: (id: string, title: string) => Promise<void> | void;
  onOpenWindow?: (id: string) => void;
  /** Threads another window owns. Their queues cannot be told apart from paused ones here. */
  openWindows?: ReadonlySet<string>;
  projectId?: string | null;
  lastProjectId?: string | null;
  onHit?: (id: string, messageId: string) => void;
  footer?: ReactNode;
  headerLeading?: ReactNode;
  headerTrailing?: ReactNode;
  onHeaderDoubleClick?: () => void;
  externalDragActive?: boolean;
  onDropFiles?: (files: File[]) => void;
  collapsed?: boolean;
}

const EMPTY_WORKSPACE: WorkspaceIndex = { projects: [], tasks: {} };

export const Sidebar = memo(function Sidebar(props: Props) {
  const [sidebarDragging, setSidebarDragging] = useState(false);
  const sidebarDragDepth = useRef(0);

  const search = useSidebarSearch(props.search, props.onSearch);
  const searchInput = search.input;
  const resultsList = useRef<HTMLDivElement>(null);
  function navigateResults(event: React.KeyboardEvent) {
    if (!search.active || event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const fromInput = event.target === searchInput.current;
    const { key } = event;
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && !(fromInput && key === 'Enter') && !(!fromInput && key === 'Escape')) return;
    const rows = Array.from(resultsList.current?.querySelectorAll<HTMLButtonElement>('.codex-chat-btn:enabled, .search-hit-item:enabled') ?? []);
    const index = rows.indexOf(event.target as HTMLButtonElement);
    if (!fromInput && index === -1) return;
    event.preventDefault();
    if (key === 'Enter') rows[0]?.click();
    else if (key === 'Escape' || (key === 'ArrowUp' && index === 0)) searchInput.current?.focus();
    else if (key === 'ArrowUp') rows[index < 0 ? rows.length - 1 : index - 1]?.focus();
    else rows[index + 1]?.focus();
  }
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>(readCollapsedFolders);
  useEffect(() => {
    try {
      localStorage.setItem('lmcode-collapsed-folders', JSON.stringify(collapsedFolders));
    } catch {
      // Ignore storage quota or private-mode errors.
    }
  }, [collapsedFolders]);
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [snoozedExpanded, setSnoozedExpanded] = useState(false);
  const [groupDraft, setGroupDraft] = useState<string | null>(null);
  const [threadGroups, setThreadGroups] = useState<Record<string, string>>(() => {
    try {
      const data = JSON.parse(localStorage.getItem('lmcode.threadGroups.v1') ?? '{}');
      return Object.fromEntries(Object.entries(data).filter(([, name]) => typeof name === 'string' && name.trim())) as Record<string, string>;
    } catch { return {}; }
  });
  function assignGroup(id: string, name: string) {
    const next = { ...threadGroups };
    if (name.trim()) next[id] = name.trim();
    else delete next[id];
    try { localStorage.setItem('lmcode.threadGroups.v1', JSON.stringify(next)); }
    catch (e) { setError(errorMessage(e)); return; }
    setThreadGroups(next);
    setMenuOpenId(null);
    const names = new Set(Object.values(next));
    changeView({ 'Group By': 'Thread group', pinnedGroups: view.pinnedGroups.filter(name => names.has(name)) });
  }
  const [snoozeMenu, setSnoozeMenu] = useState(false);
  const [settledExpanded, setSettledExpanded] = useState(false);
  const threadSettings = useThreadSettings();
  const workLinks = useWorkLinks();
  const pullsByThread = useMemo(() => {
    const grouped = new Map<string, typeof workLinks>();
    for (const link of workLinks) {
      if (!link.pull) continue;
      const pulls = grouped.get(link.conversation) ?? [];
      pulls.push(link);
      grouped.set(link.conversation, pulls);
    }
    return grouped;
  }, [workLinks]);
  const [pinnedCollapsed, setPinnedCollapsed] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [hoverPreview, setHoverPreview] = useState<{ id: string; left: number; top: number; folder?: boolean } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);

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
      const right = rect.right + 6;
      const left = right + width <= window.innerWidth - 12
        ? right
        : Math.max(12, rect.left - width - 6);
      const top = Math.max(12, Math.min(rect.top, window.innerHeight - 148));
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
  const [menuOpenId, setOpenMenu] = useState<string | null>(null);
  function setMenuOpenId(id: string | null) {
    setGroupDraft(null);
    setSnoozeMenu(false);
    setOpenMenu(id);
  }
  const [projectMenuOpenId, setProjectMenuOpenId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const menuAnchorRef = useRef<HTMLElement | null>(null);

  // Rows use layout containment, which clips and re-anchors fixed children.
  // Menus are therefore portalled to the body and placed against their trigger.
  useLayoutEffect(() => {
    const menu = menuRef.current ?? projectMenuRef.current;
    if (!menu) return;
    const anchor = menuAnchorRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const menuWidth = menu.offsetWidth;
    const menuHeight = menu.offsetHeight;
    const below = rect.bottom + 4;
    const above = rect.top - menuHeight - 4;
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
  }, [menuOpenId, projectMenuOpenId, snoozeMenu, groupDraft !== null]);

  useEffect(() => {
    function handlePointerDown(e: MouseEvent) {
      // The trigger toggles its own menu.
      if (menuAnchorRef.current?.contains(e.target as Node)) return;
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpenId(null);
      }
      if (projectMenuRef.current && !projectMenuRef.current.contains(e.target as Node)) {
        setProjectMenuOpenId(null);
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      const menu = menuRef.current ?? projectMenuRef.current;
      if (e.key === 'Escape') {
        if (menu) menuAnchorRef.current?.focus();
        setMenuOpenId(null);
        setProjectMenuOpenId(null);
        hideConversationPreview();
      } else if (menu && !(e.target instanceof HTMLInputElement) && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        const items = [...menu.querySelectorAll<HTMLButtonElement>('button:enabled')];
        const step = e.key === 'ArrowDown' ? 1 : -1;
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        items[index < 0 ? (step > 0 ? 0 : items.length - 1) : (index + step + items.length) % items.length]?.focus();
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
  const workspace = props.workspace ?? EMPTY_WORKSPACE;
  const newestConversation = useMemo(() => props.conversations.reduce(
    (time, c) => Math.max(time, c.updatedAt), 0,
  ), [props.conversations]);
  const touchProjectMru = (id: string | null | undefined) => {
    if (!id) return;
    setProjectMru(prev => {
      let maxExisting = newestConversation;
      for (const time of Object.values(prev)) maxExisting = Math.max(maxExisting, time);
      for (const time of Object.values(workspace.projectUsedAt ?? {})) maxExisting = Math.max(maxExisting, time);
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

  async function change(action: () => Promise<WorkspaceIndex | null>): Promise<WorkspaceIndex | null> {
    setSaving(true);
    setError('');
    try {
      const next = await action();
      if (next) props.onWorkspace?.(next);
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
    await change(async () => {
      const updated = await removeProject(project, workspace, props.onDeleteConversations);
      if (!updated) return null;
      if (props.projectId === project.id) props.onProject?.(null);
      return updated;
    });
  }

  const [view, changeView] = useProjectView();
  useEffect(() => {
    if (view.archived) setArchivedExpanded(true);
  }, [view.archived]);
  const projectSettings = useProjectSettings();
  const grouping = view['Group By'];
  const sort = view['Sort By'];
  const { query, filters: searchFilters } = search;
  const pattern = useMemo(
    () => (query && query.length <= 400
      ? new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
      : null),
    [query],
  );
  const showBranchMetadata = grouping === 'None' || search.active;
  const [branches, setBranches] = useState<Record<string, string>>({});
  const checkoutIds = useMemo(() => {
    if (!showBranchMetadata) return '[]';
    const assigned = new Set(props.conversations.map(c => workspace.tasks[c.id]?.projectId));
    return JSON.stringify(workspace.projects.filter(p => assigned.has(p.id)).map(p => p.id).sort());
  }, [showBranchMetadata, props.conversations, workspace.tasks, workspace.projects]);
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
  const projectPaths = useMemo(() => grouping === 'Repo'
    ? JSON.stringify(workspace.projects.map(p => [p.id, p.path])) : '', [grouping, workspace.projects]);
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

  const pendingIds = useMemo(() => new Set(props.pendingConversationIds), [props.pendingConversationIds]);
  function status(id: string) {
    const run = props.sessionRuns?.[id];
    if (run?.approvals.length) return 'Input needed';
    if (run?.generating) return run.activity?.state === 'queued' ? 'Waiting for a slot' : 'Working';
    if (pendingIds.has(id)) return 'Not sent';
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
    if (workspace.tasks[id]?.sideChat || workspace.tasks[id]?.trashedAt) return false;
    if (search.active && searchFilters.project && workspace.tasks[id]?.projectId !== searchFilters.project) return false;
    if (view.archived && !workspace.tasks[id]?.archived) return false;
    switch (view.Filters) {
      case 'Unread': return !!props.sessionRuns?.[id]?.unread;
      case 'Pinned': return pinned(id);
      case 'Working': return !!props.sessionRuns?.[id]?.generating;
      case 'Input needed': return !!props.sessionRuns?.[id]?.approvals.length;
      default: return true;
    }
  }
  const searchingTitles = search.active;
  const inSearch = (c: Conversation) => matches(c.id) && (!searchingTitles ||
    ((!searchFilters.model || c.modelId === searchFilters.model) && (search.since === null || c.updatedAt >= search.since)));
  // Changing the query text does not change which threads are eligible for search.
  const candidates = useMemo(() => props.conversations.filter(inSearch).map(item =>
    historyTitle(item.title) === item.title ? item : { ...item, title: historyTitle(item.title) }
  ), [props.conversations, props.sessionRuns, workspace.tasks, view.archived, view.Filters,
    view.autoPin, searchingTitles, searchFilters, search.since]);
  const searchScope = useMemo(() => searchingTitles
    ? JSON.stringify(candidates.map(c => c.id).sort()) : '[]', [searchingTitles, candidates]);
  const { hits: visibleHits, more, searching, searchError, retry: setSearchAttempt, loadMore } =
    useConversationSearch(query, searchScope, searchFilters.role);
  const searchModels = useMemo(() => search.visible
    ? [...new Set(props.conversations.map(c => c.modelId).filter((id): id is string => !!id))].sort()
    : [], [search.visible, props.conversations]);
  const matchingTitleConversations = useMemo(() => {
    if (query && searchFilters.role) return [];
    return candidates.filter(item => !query || pattern?.test(item.title))
      .sort((a, b) => Number(pinned(b.id)) - Number(pinned(a.id)) ||
        (sort === 'Title' ? a.title.localeCompare(b.title) : b.updatedAt - a.updatedAt));
  }, [candidates, query, searchFilters.role, pattern, sort]);

  const { activeConversations, archivedConversations, settledConversations, snoozedConversations, wakeAt } = useMemo(() => {
    const activeConversations: Conversation[] = [];
    const archivedConversations: Conversation[] = [];
    const settledConversations: Conversation[] = [];
    const snoozedConversations: Conversation[] = [];
    let wakeAt = Infinity;
    // Search displays a flat list. Skip grouping and inactivity checks entirely.
    if (!searchingTitles) for (const item of matchingTitleConversations) {
      const meta = workspace.tasks[item.id];
      if (Boolean(meta?.archived) !== view.archived) {
        archivedConversations.push(item);
        continue;
      }
      const run = props.sessionRuns?.[item.id];
      const waiting = run?.approvals.length || pendingIds.has(item.id);
      const needsInput = waiting || run?.unread || run?.error;
      if (view.Filters === 'All' && !needsInput && isSnoozed(item, meta, now)) {
        snoozedConversations.push(item);
        wakeAt = Math.min(wakeAt, meta.snoozedUntil ?? Infinity);
        continue;
      }
      const byHand = !!meta?.settledAt && item.updatedAt <= meta.settledAt;
      // Settling a finished thread also acknowledges its reply or error.
      const visible = view.archived || view.Filters !== 'All' || run?.generating || waiting
        || (!byHand && (needsInput || item.id === props.activeId));
      const rules = resolveThreadSettings(threadSettings, meta?.projectId ?? null);
      const linked = pullsByThread.get(item.id) ?? [];
      const merged = rules.autoSettleMerged && !meta?.pinned && linked.length > 0 && linked.every(link => link.state === 'MERGED')
        && Math.max(...linked.map(link => link.mergedAt ?? 0)) >= Math.max(item.updatedAt, meta?.activeAt ?? 0);
      const inactive = isSettled(item, meta, rules, now) && !(rules.keepThreadsWithPr && linked.length && !byHand);
      if (!visible && (merged || inactive)) {
        settledConversations.push(item);
      } else activeConversations.push(item);
    }
    snoozedConversations.sort((a, b) => (workspace.tasks[a.id].snoozedUntil ?? Infinity)
      - (workspace.tasks[b.id].snoozedUntil ?? Infinity));
    return { activeConversations, archivedConversations, settledConversations, snoozedConversations, wakeAt };
  }, [matchingTitleConversations, workspace.tasks, view.archived, view.Filters, searchingTitles, props.sessionRuns,
    pendingIds, props.activeId, threadSettings, pullsByThread, now]);

  // Use the existing relative-time clock for the next deadline. Waking never
  // sends a message or starts a provider. Refresh after system sleep as well.
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setTimeout(tick, Math.max(1, Math.min(60_000, wakeAt - Date.now())));
    if (Number.isFinite(wakeAt)) window.addEventListener('focus', tick);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', tick);
    };
  }, [wakeAt, now]);

  const effectiveProjects = allProjects(workspace);
  const byProject = useMemo(() => grouping === 'Project'
    ? groupByProject(workspace, activeConversations) : null, [grouping, workspace, activeConversations]);
  const conversationsByProject = byProject ?? new Map<string | null, Conversation[]>();
  const projects = useMemo(() => new Map(effectiveProjects.map(p => [p.id, p])), [effectiveProjects]);
  const ranks = useMemo(() => new Map(view.order.map((id, i) => [id, i])), [view.order]);
  const projectOrderIndex = useMemo(() => new Map(effectiveProjects.map((p, i) => [p.id, i])), [effectiveProjects]);
  const latestTimes = new Map<string, number>();
  function latest(id: string) {
    const cached = latestTimes.get(id);
    if (cached !== undefined) return cached;
    const time = (conversationsByProject.get(id) ?? []).reduce((value, c) => Math.max(value, c.updatedAt), 0);
    latestTimes.set(id, time);
    return time;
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
  const accountBadges = useMemo(() => computeAccountBadges((props.providerHub?.config.instances ?? [])
    .filter(inst => inst.enabled)
    .map(inst => ({ id: inst.id, driver: inst.driver, name: inst.displayName.trim() || formatDriverLabel(inst.driver) }))),
  [props.providerHub?.config.instances]);
  const agentRevision = `${props.conversations.length}:${Object.entries(props.sessionRuns ?? {})
    .filter(([, run]) => run.generating).map(([id]) => id).sort().join()}`;
  const threadAgents = useThreadAgents(agentRevision);
  /** The connected agent a thread runs on, or null when it uses an API model. */
  function threadInstance(c: Conversation) {
    const saved = threadAgents.agents[c.id];
    if (saved) return saved === 'lmcode' ? null : saved;
    if (c.providerId) return null;
    const fallback = props.providerHub?.config.defaultInstanceId;
    return fallback && fallback !== 'lmcode' ? fallback : null;
  }
  function threadAgent(c: Conversation): { driver: string; label: string; badge?: string } {
    const instanceId = threadInstance(c);
    if (instanceId) {
      const inst = hubInstances.get(instanceId);
      const driver = inst?.driver ?? instanceId;
      const kind = formatDriverLabel(driver);
      const account = inst?.displayName.trim() || kind;
      return { driver, label: account === kind ? kind : `${account} · ${kind}`, badge: accountBadges.get(instanceId) };
    }
    if (!c.providerId) return { driver: 'lmcode', label: 'LM Code' };
    const provider = props.providers?.find(p => p.id === c.providerId);
    return {
      driver: resolveApiProviderBrand(provider && {
        name: provider.name, baseUrl: provider.baseUrl ?? '', apiFormat: provider.apiFormat ?? 'openai-chat-completions',
      }),
      label: [provider?.name ?? 'API provider', c.modelId].filter(Boolean).join(' · '),
    };
  }
  const resolveConversationEnvironment = (c: Conversation): { key: string; label: string } => {
    const instanceId = threadInstance(c);
    if (!instanceId && c.providerId) {
      return {
        key: `api:${c.providerId}`,
        label: props.providers?.find(p => p.id === c.providerId)?.name ?? 'API provider',
      };
    }
    if (instanceId) {
      const inst = hubInstances.get(instanceId);
      const label = inst?.displayName.trim() || (inst ? formatDriverLabel(inst.driver) : formatDriverLabel(instanceId));
      return { key: `agent:${instanceId}`, label };
    }
    return { key: 'builtin', label: 'Built-in' };
  };
  const resolveConversationModel = (c: Conversation): string => {
    if (c.modelId) return c.modelId;
    const instanceId = threadInstance(c);
    if (instanceId) {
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
  const flat = grouping === 'None';
  // The Pinned section sits directly above the flat list, so do not repeat its threads.
  const unfiledConversations = flat ? activeConversations.filter(c => view.archived || !pinned(c.id)) :
    grouping === 'Project' ? conversationsByProject.get(null) ?? [] : [];
  if (grouping !== 'Project' && grouping !== 'None') {
    for (const c of activeConversations) {
      const projectId = workspace.tasks[c.id]?.projectId;
      const path = grouping === 'Repo' && projectId && projects.has(projectId) ? repos[projectId] : undefined;
      const env = grouping === 'Environment' ? resolveConversationEnvironment(c) : null;
      const name = grouping === 'Thread group' ? threadGroups[c.id] || 'Ungrouped'
        : grouping === 'Status' ? status(c.id)
        : env ? env.label
        : path?.split(/[\\/]/).pop() || (repoLoading ? 'Checking repositories…' : 'No repository');
      const id = grouping === 'Thread group' ? 'group:' + (threadGroups[c.id] ?? '')
        : `${grouping}\0${grouping === 'Repo' ? (path ?? '') : env ? env.key : name}`;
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
    if (grouping === 'Thread group') {
      const rank = (group: Project) => group.id !== 'group:' && view.pinnedGroups.includes(group.name) ? 0 : 1;
      groups.sort((a, b) => rank(a) - rank(b));
    }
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
  const unfiledPreview = flat ? unfiledConversations : previewRows(unfiledConversations);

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
    if (props.onTrash) {
      await props.onTrash(c.id);
      return;
    }
    const message = `Delete "${c.title}"? This cannot be undone.`;
    const confirmed = nativeAvailable
      ? await confirm(message, { title: 'Delete thread?', kind: 'warning' })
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
    if (grouping === 'Environment' || grouping === 'Thread group') {
      return <Layers size={15} className="codex-folder-icon" aria-hidden="true" />;
    }
    if (group.name === 'Input needed' || group.name === 'Not sent') {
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
    options: { inPinned?: boolean; inStatusGroup?: boolean; detailed?: boolean; settled?: boolean; shelf?: boolean } = {},
  ) {
    const inPinned = !!options.inPinned;
    const isDetailed = options.detailed ?? (flat && !options.shelf);
    const rowKey = `${inPinned ? 'pin' : 'chat'}:${c.id}`;
    const meta = workspace.tasks[c.id] ?? { projectId: null, archived: false, pinned: false };
    const active = isChatActive(c.id);
    const liveState = status(c.id);
    const state = options.settled && liveState === 'New response' ? 'Idle' : liveState;
    const snoozed = isSnoozed(c, meta, now);
    const snoozeLabel = meta.snoozedUntil ? `Until ${formatSidebarTooltipDate(meta.snoozedUntil)}` : 'Snoozed indefinitely';
    const canDefer = state !== 'Input needed' && state !== 'Not sent' && !props.sessionRuns?.[c.id]?.error && !props.sessionRuns?.[c.id]?.unread;
    function snooze(until: number | null, wake = false) {
      setMenuOpenId(null);
      void change(() => api.snoozeThread(c.id, until, wake));
    }
    const isRunning = !!props.sessionRuns?.[c.id]?.generating;
    const queue = queueStatus(props.sessionRuns?.[c.id], props.openWindows?.has(c.id));
    const needsAttention = state === 'Input needed';
    const project = projects.get(meta.projectId ?? '');
    const projectName = project?.name ?? 'No project';
    const checkout = isDetailed && project ? branches[project.id] : undefined;
    // Rows stay the same height unless a folder is off its usual branch.
    const branch = checkout === 'main' || checkout === 'master' ? undefined : checkout;
    const subtitle = view.Subtitle === 'Model' ? resolveConversationModel(c)
      : view.Subtitle === 'Status' ? state
      : inPinned && !isDetailed ? projectName : '';
    const showTime = view.Decorations === 'Time and pins' || view.Decorations === 'Time';
    const showPins = view.Decorations === 'Time and pins' || view.Decorations === 'Pins';
    const time = showTime && !snoozed ? formatRelativeTime(c.updatedAt, now) : '';
    const timeLabel = time && <time className="codex-chat-time" title={formatSidebarTooltipDate(c.updatedAt)} dateTime={new Date(c.updatedAt).toISOString()}>{time}</time>;
    const itemBusy = navBusy || isRunning;
    // Detailed rows show the live state beside the folder name instead.
    const rawDetail = isDetailed ? (view.Subtitle === 'Status' ? '' : subtitle)
      : view.Subtitle !== 'Status' && (needsAttention || state === 'Waiting for a slot' || state === 'Not sent')
      ? state : subtitle;
    const linkedPulls = pullsByThread.get(c.id);
    const pullSummary = linkedPulls?.map(pr => 'PR #' + pr.number + ' · ' + pr.summary).join(' · ');
    const detail = snoozed && canDefer ? snoozeLabel :
      (options.inStatusGroup && rawDetail === state ? '' : rawDetail) || pullSummary;
    const indicator = needsAttention || state === 'Not sent' ? <CircleAlert size={15} className="chat-attention" />
      : snoozed || state === 'Waiting for a slot' ? <Clock3 size={14} />
      : isRunning && view['Running Indicator'] !== 'Off' ? <SessionRunIndicator style={view['Running Indicator']} />
      : state === 'New response' ? <span className="chat-unread" />
      : showPins && meta.pinned ? <Pin size={13} className="chat-pin-icon" /> : null;
    const runIndicator = view['Running Indicator'] !== 'Off' && <SessionRunIndicator style={view['Running Indicator']} />;
    const badge = project
      ? <ProjectIconBadge projectId={project.id} name={project.name} config={projectSettings[project.id]?.icon} size="xs" />
      : <SquareDashed size={16} aria-hidden="true" />;
    const agent = isDetailed ? threadAgent(c) : null;
    const canSettle = !meta.archived && !itemBusy && !needsAttention && state !== 'Not sent';
    const canSnooze = !meta.archived && !itemBusy && canDefer;
    function settle() {
      setMenuOpenId(null);
      void change(() => api.saveTaskMeta(c.id, settleMeta(meta, !options.settled, Date.now())));
    }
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
        className={`sidebar-task codex-chat-item ${isDetailed ? 'is-detailed' : 'is-compact'} ${active ? 'active-conversation' : ''} ${isRunning ? 'is-running' : ''} ${needsAttention ? 'is-attention' : ''} ${state === 'New response' ? 'is-unread' : ''} ${menuOpenId === rowKey ? 'menu-open' : ''}`}
        onContextMenu={e => {
          e.preventDefault();
          if (navBusy || (e.target instanceof Element && e.target.closest('.task-dropdown-menu'))) return;
          hideConversationPreview();
          menuAnchorRef.current = e.currentTarget.querySelector('.codex-chat-more-btn');
          setMenuOpenId(rowKey);
        }}
      >
        <button
          className="codex-chat-btn"
          aria-label={c.title}
          aria-current={active ? 'page' : undefined}
          aria-describedby={hoverPreview?.id === c.id ? previewId : undefined}
          aria-description={[projectName, previewTime, pullSummary, state === 'Idle' ? '' : state, queue?.label].filter(Boolean).join(', ') || undefined}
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
          {isDetailed ? <>
            <span className="thread-project">
              {badge}
              <span className="thread-project-name">{projectName}</span>
              <span className="thread-state" data-state={state}>
                {needsAttention || state === 'Not sent' ? <><CircleAlert size={14} aria-hidden="true" />{state}</>
                  : state === 'Waiting for a slot' ? <><Clock3 size={14} aria-hidden="true" />Queued</>
                  : isRunning ? <>{runIndicator}Working</>
                  : state === 'New response' ? <><CircleCheck size={14} aria-hidden="true" />Done</>
                  : <>{showPins && meta.pinned && !inPinned && <Pin size={12} className="chat-pin-icon" aria-hidden="true" />}{timeLabel}</>}
              </span>
            </span>
            <span className="thread-body">
              <span className="codex-chat-copy">
                <span className="codex-chat-title">{c.title}</span>
                {branch && <span className="thread-branch">{branch}</span>}
                {detail && <small>{detail}</small>}
              </span>
              {queue && <QueueBadge queue={queue} />}
              {agent && <span className="thread-agent" aria-hidden="true">
                <ProviderIcon driver={agent.driver} size={14} badge={agent.badge} />
              </span>}
            </span>
          </> : <>
            {options.shelf && badge}
            {indicator && <span className="chat-marker" aria-hidden="true">{indicator}</span>}
            <span className="codex-chat-copy">
              <span className="codex-chat-title">{c.title}</span>
              {detail && <small className={needsAttention ? 'chat-attention' : ''}>{detail}</small>}
            </span>
            {queue && <QueueBadge queue={queue} />}
          </>}
        </button>
        <div className="codex-chat-trailing">
          {!isDetailed && timeLabel}
          {isDetailed && canSnooze && !snoozed && (
            <button
              type="button"
              className="thread-action"
              aria-label={`Snooze ${c.title}`}
              title="Snooze"
              aria-haspopup="menu"
              aria-expanded={menuOpenId === rowKey && snoozeMenu}
              disabled={saving || !nativeAvailable}
              onClick={e => {
                hideConversationPreview();
                menuAnchorRef.current = e.currentTarget;
                const open = menuOpenId === rowKey && snoozeMenu;
                setMenuOpenId(open ? null : rowKey);
                setSnoozeMenu(!open);
              }}
            >
              <Clock3 size={14} aria-hidden="true" />
            </button>
          )}
          {isDetailed && canSettle && (
            <button
              type="button"
              className="thread-action"
              aria-label={`${options.settled ? 'Reopen' : 'Settle'} ${c.title}`}
              title={options.settled ? 'Reopen this thread' : 'Settle this thread'}
              disabled={saving || !nativeAvailable}
              onClick={() => { hideConversationPreview(); settle(); }}
            >
              {options.settled ? <><Undo2 size={14} aria-hidden="true" />Reopen</> : <><Check size={14} aria-hidden="true" />Settle</>}
            </button>
          )}
          <button
            className="icon-button codex-chat-more-btn"
            aria-label={`Options for ${c.title}`}
            title="Options"
            aria-expanded={menuOpenId === rowKey}
            aria-haspopup="menu"
            disabled={navBusy}
            onClick={e => {
              e.stopPropagation();
              hideConversationPreview();
              menuAnchorRef.current = e.currentTarget;
              setMenuOpenId(menuOpenId === rowKey ? null : rowKey);
            }}
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
        {menuOpenId === rowKey && createPortal(
          <div className="task-dropdown-menu" role="menu" aria-label={`Options for ${c.title}`} ref={menuRef}>
            {groupDraft !== null ? (
              <form className="thread-group-form" onSubmit={event => { event.preventDefault(); assignGroup(c.id, groupDraft); }}>
                <input autoFocus aria-label="Thread group name" maxLength={64} value={groupDraft}
                  placeholder="New or existing group" list="thread-group-names"
                  onChange={e => setGroupDraft(e.target.value)} />
                <datalist id="thread-group-names">
                  {[...new Set(Object.values(threadGroups))].sort().map(name => <option key={name} value={name} />)}
                </datalist>
                <button type="submit" disabled={!groupDraft.trim()}>Save group</button>
                {threadGroups[c.id] && <button type="button" onClick={() => assignGroup(c.id, '')}>Remove from group</button>}
                <button type="button" onClick={() => setMenuOpenId(null)}>Cancel</button>
              </form>
            ) : snoozeMenu ? <SnoozeOptions onPick={snooze} onBack={() => setSnoozeMenu(false)} /> : <>
            {!meta.archived && (
              <button
                role="menuitem"
                aria-label={`${snoozed ? 'Wake' : 'Snooze'} ${c.title}`}
                disabled={saving || navBusy || !nativeAvailable || (!snoozed && !canDefer)}
                title={!snoozed && !canDefer ? 'Review this thread before snoozing it.' : undefined}
                onClick={() => snoozed ? snooze(null, true) : setSnoozeMenu(true)}
              >
                <Clock3 size={14} />
                <span>{snoozed ? 'Wake now' : 'Snooze…'}</span>
              </button>
            )}
            {!meta.archived && (
              <button
                role="menuitem"
                aria-label={`${options.settled ? 'Reopen' : 'Settle'} ${c.title}`}
                disabled={saving || itemBusy || !nativeAvailable}
                onClick={settle}
              >
                {options.settled ? <Undo2 size={14} /> : <CheckCheck size={14} />}
                <span>{options.settled ? 'Reopen' : 'Settle'}</span>
              </button>
            )}
            {props.onOpenWindow && !meta.archived && (
              <button
                role="menuitem"
                aria-label={`Open ${c.title} in a new window`}
                disabled={!nativeAvailable}
                onClick={() => { setMenuOpenId(null); props.onOpenWindow?.(c.id); }}
              >
                <AppWindow size={14} />
                <span>Open in new window</span>
              </button>
            )}
            <button
              role="menuitem"
              onClick={() => setGroupDraft(threadGroups[c.id] ?? '')}
            >
              <Layers size={14} />
              <span>Thread group…</span>
            </button>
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
              <span>Rename</span>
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
              <span>{meta.pinned ? 'Unpin' : 'Pin'}</span>
            </button>
            <button
              role="menuitem"
              aria-label={`${meta.archived ? 'Restore' : 'Archive'} ${c.title}`}
              disabled={saving || itemBusy || !nativeAvailable}
              onClick={() => {
                void change(() => api.saveTaskMeta(c.id, { ...meta, archived: !meta.archived, ...(snoozed && { snoozedAt: null, snoozedUntil: null }) }));
                setMenuOpenId(null);
              }}
            >
              <Archive size={13} />
              <span>{meta.archived ? 'Restore' : 'Archive'}</span>
            </button>
            {props.onDeleteConversations && (
              <button
                role="menuitem"
                className="menu-item-danger"
                aria-label={`${props.onTrash ? 'Move to trash' : 'Delete'} ${c.title}`}
                disabled={saving || itemBusy}
                onClick={() => {
                  setMenuOpenId(null);
                  void handleDeleteChat(c);
                }}
              >
                <Trash2 size={13} />
                <span>{props.onTrash ? 'Move to trash' : 'Delete'}</span>
              </button>
            )}
            </>}
          </div>, document.body,
        )}
      </div>
    );
  }

  function renderShelf(
    name: 'Snoozed' | 'Archived' | 'Settled',
    chats: Conversation[],
    expanded: boolean,
    setExpanded: (expanded: boolean) => void,
  ) {
    if (!chats.length) return null;
    return (
      <div className="sidebar-shelf">
        <button type="button" className="sidebar-shelf-toggle" aria-label={name} aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>
          <span>{name}</span>
          <span className="codex-folder-count" aria-hidden="true">{chats.length}</span>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
        <FolderReveal expanded={expanded}>
          <div className="sidebar-shelf-list sidebar-scroll" onScroll={onListScroll}>
            <LongList chats={chats} activeId={props.activeId}
              render={c => renderChatItem(c, { shelf: true, settled: name === 'Settled' })} />
          </div>
        </FolderReveal>
      </div>
    );
  }

  const sectionHeading = view.archived
    ? 'Archived'
    : grouping === 'Project' ? 'Projects'
    : grouping === 'Repo' ? 'Repositories'
    : grouping === 'Environment' ? 'Environments'
    : grouping === 'Thread group' ? 'Thread groups'
    : grouping === 'Status' ? 'Status'
    : 'Threads';

  return (
    <aside
      className={`sidebar codex-sidebar${props.collapsed ? ' is-collapsed' : ''}`}
      aria-label="Threads"
      aria-hidden={props.collapsed || undefined}
      inert={props.collapsed || undefined}
      data-collapsed={props.collapsed ? 'true' : undefined}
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
            <span>Files attach to the active thread</span>
          </div>
        </div>
      )}
      <SidebarResizer />

      {/* Integrated top bar aligned with center and right column headers */}
      {!props.collapsed ? (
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
      ) : (
        <div className="sidebar-top-bar-spacer" aria-hidden="true" />
      )}

      <div className="sidebar-new-row">
        <div className="sidebar-top-actions">
          <button
            className="icon-button sidebar-search-toggle"
            aria-label={search.visible ? 'Close search' : 'Search threads'}
            title={search.visible ? 'Close search' : 'Search (Ctrl+K)'}
            aria-expanded={search.visible}
            onClick={search.visible ? search.close : search.open}
          >
            {search.visible ? <X size={16} /> : <Search size={16} />}
            <span>{search.visible ? 'Close search' : 'Search'}</span>
          </button>
          <ProjectViewMenu view={view} change={changeView}
            markRead={Object.values(props.sessionRuns ?? {}).some(run => run.unread) ? props.onMarkAllRead : undefined} />
          <button
            className="add-project-btn"
            aria-label="Add project"
            title="Add project folder"
            disabled={navBusy || saving || !nativeAvailable}
            onClick={() => void addProject().then(id => {
              // An empty folder has no row in the flat list, so open a chat in it.
              if (id && flat) props.onNew(id);
            })}
          >
            <FolderPlus size={16} />
          </button>
          <button
            className="icon-button new-chat"
            aria-label="New thread"
            title={newChatTargetName ? `New thread in ${newChatTargetName}` : 'New thread — add a project folder first'}
            disabled={navBusy}
            onClick={handleNewChat}
          >
            <PenSquare size={16} />
          </button>
        </div>
      </div>

      {search.visible && (
        <label className="search-field sidebar-search">
          <Search size={14} />
          <input
            ref={searchInput}
            type="search"
            aria-description="Use the arrow keys to browse results or Enter to open the first match."
            autoFocus
            aria-label="Search threads"
            placeholder="Search threads and messages"
            value={props.search}
            onChange={e => props.onSearch(e.target.value)}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return;
              navigateResults(e);
              if (e.key === 'Escape') {
                e.preventDefault();
                search.close();
              }
            }}
          />
        </label>
      )}
      {search.visible && <>
        <SavedSearches current={{ query, ...searchFilters }} projects={workspace.projects} onApply={search.apply} />
        <SearchFilters filters={searchFilters} onChange={search.setFilters} projects={workspace.projects} models={searchModels} />
      </>}

      {!search.active && pinnedConversations.length > 0 && (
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
              <LongList chats={pinnedConversations} activeId={props.activeId}
                render={c => renderChatItem(c, { inPinned: true })} />
            </div>
          )}
        </section>
      )}

      {!search.active && (!flat || filtering) && (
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
      <div ref={resultsList} onKeyDown={navigateResults} className="conversation-list sidebar-scroll codex-project-list" onScroll={onListScroll}>
        {!search.active && !filtering && !effectiveProjects.length && !activeConversations.length && <p className="sidebar-project-empty">Add a folder to start a project.</p>}
        {!search.active && flat && !filtering && effectiveProjects.length > 0 && !activeConversations.length && <p className="sidebar-project-empty">No open threads.</p>}
        {search.active ? (
          <>
            <div className="history-heading" role="status" aria-live="polite" aria-atomic="true">
              <span>{searching ? 'Searching threads…' : 'Search results'}</span>
              <span>{matchingTitleConversations.length + visibleHits.length}</span>
            </div>
            {!query && searchFilters.role && <p className="history-empty">Enter text to look inside messages.</p>}
            <LongList key={JSON.stringify([query, searchFilters])} chats={matchingTitleConversations} activeId={props.activeId} render={c => {
              const settledAt = workspace.tasks[c.id]?.settledAt;
              return renderChatItem(c, { detailed: true, settled: !!settledAt && c.updatedAt <= settledAt });
            }} />
            <SearchHits hits={visibleHits} pattern={pattern} activeId={props.page === 'chat' ? props.activeId : null} disabled={navBusy}
              onOpen={hit => props.onHit ? props.onHit(hit.conversationId, hit.messageId) : props.onSelect(hit.conversationId)} />
            {more && !searchError && !searching && <button className="secondary" onClick={loadMore}>More matches</button>}
            {searchError && <p className="error" role="alert">{searchError}<button onClick={() => setSearchAttempt(attempt => attempt + 1)}>Retry search</button></p>}
            {!searchError && !matchingTitleConversations.length && !visibleHits.length && !searching && (
              <p className="history-empty">No matching threads found.</p>
            )}
          </>
        ) : (
          <>
            {filtering && !matchingTitleConversations.length && <p className="sidebar-project-empty">No threads match this view.</p>}
            {groups.map(project => {
              const projectConversations = conversationsByProject.get(project.id) ?? [];

              const customGroup = grouping === 'Thread group' && project.id !== 'group:';
              const groupPinned = customGroup && view.pinnedGroups.includes(project.name);
              const waiting = grouping === 'Thread group' ? projectConversations.filter(c =>
                props.sessionRuns?.[c.id]?.approvals.length || pendingIds.has(c.id)).length : 0;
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
                      if (grouping !== 'Project') return;
                      menuAnchorRef.current = e.currentTarget.querySelector('.codex-folder-more-btn');
                      setProjectMenuOpenId(project.id);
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
                      {groupPinned && <Pin size={12} aria-hidden="true" />}
                      {waiting > 0 && <span className="chat-attention" aria-label={waiting + ' awaiting input'} title={waiting + ' awaiting input'}>
                        <CircleAlert size={13} aria-hidden="true" /> {waiting}
                      </span>}
                    </button>

                    {totalCount > 0 && (
                      <span className="codex-folder-count" aria-hidden="true">{totalCount}</span>
                    )}

                    {customGroup && <div className="codex-folder-actions">
                      <button type="button" className="codex-folder-action-btn"
                        aria-label={`${groupPinned ? 'Unpin' : 'Pin'} group ${project.name}`}
                        title={groupPinned ? 'Unpin group' : 'Pin group'}
                        onClick={() => changeView({ pinnedGroups: groupPinned
                          ? view.pinnedGroups.filter(name => name !== project.name)
                          : [...view.pinnedGroups, project.name] })}>
                        <Pin size={14} />
                      </button>
                    </div>}
                    {grouping === 'Project' && <div className="codex-folder-actions" onClick={e => e.stopPropagation()}>
                      <button
                        className="codex-folder-action-btn"
                        aria-label={`New thread in ${project.name}`}
                        title={`New thread in ${project.name}`}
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
                          menuAnchorRef.current = e.currentTarget;
                          setProjectMenuOpenId(projectMenuOpenId === project.id ? null : project.id);
                        }}
                      >
                        <MoreHorizontal size={13} />
                      </button>

                      {projectMenuOpenId === project.id && createPortal(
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
                            aria-label={`New thread in ${project.name}`}
                            disabled={navBusy}
                            onClick={() => {
                              setProjectMenuOpenId(null);
                              setCollapsedFolders(prev => ({ ...prev, [project.id]: false }));
                              touchProjectMru(project.id);
                              props.onNew(project.id);
                            }}
                          >
                            <Plus size={13} />
                            <span>New thread</span>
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
                        </div>, document.body,
                      )}
                    </div>}
                  </div>

                  <FolderReveal expanded={!isCollapsed}>
                    <div className="codex-nested-tasks">
                      {totalCount === 0 && (
                        <p className="codex-folder-empty">No threads yet</p>
                      )}

                      <LongList chats={isExpanded ? projectConversations : preview} activeId={props.activeId}
                        render={c => renderChatItem(c, { detailed: false, inStatusGroup: grouping === 'Status' })} />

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
                <LongList chats={unfiledExpanded ? unfiledConversations : unfiledPreview} activeId={props.activeId}
                  render={c => renderChatItem(c)} />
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
          </>
        )}
      </div>
      {!query && (snoozedConversations.length > 0 || archivedConversations.length > 0 || settledConversations.length > 0) && (
        <div className="sidebar-shelves">
          {renderShelf('Snoozed', snoozedConversations, snoozedExpanded, setSnoozedExpanded)}
          {renderShelf('Archived', archivedConversations, archivedExpanded, setArchivedExpanded)}
          {renderShelf('Settled', settledConversations, settledExpanded, setSettledExpanded)}
        </div>
      )}
      {hoverPreview && (hoverPreview.folder
        ? <FolderHoverPreview at={hoverPreview} project={projects.get(hoverPreview.id)} count={conversationsByProject.get(hoverPreview.id)?.length ?? 0} />
        : <ThreadHoverPreview at={hoverPreview} thread={props.conversations.find(item => item.id === hoverPreview.id)}
            project={projects.get(conversationProjectId(workspace, hoverPreview.id) ?? '')} icons={projectSettings} host={threadAgents.host}
            agentOf={threadAgent} queue={queueStatus(props.sessionRuns?.[hoverPreview.id], props.openWindows?.has(hoverPreview.id))} />)}
      {props.footer}
    </aside>
  );
});
