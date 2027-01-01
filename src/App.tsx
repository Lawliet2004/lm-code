import { lightweightStartup } from './lib/startup';
import { useChatExport } from './hooks/useChatExport';
import { allBookmarks, BROWSE_BOOKMARKS } from './lib/bookmarks';
import { onCloneRequested } from './lib/cloneRepository';
import { useProjectSettings, updateProjectSettings, loadProjectSettingsMap, type ProjectDefaultModel } from './lib/projectSettings';
import { usePullWatches } from './lib/linkedWork';
import { useThreadWindows, windowThread } from './lib/threadWindow';
import { useSubagentApprovals } from './hooks/useSubagentApprovals';
import { handoffDraft } from './lib/contextTransfer';
import { loadThreadSettings, resolveThreadSettings, useThreadSettings } from './lib/threadSettings';
import { draftPlace, forgetJoin, forgetPlace, getPlace, knownRepository, plannedPlace, setPlace, setupCommand } from './lib/newThreadPlace';
import { loadConversation, automaticPromptTitle } from './lib/chatNavigation';
import { refreshTranscript, useTranscriptPages } from './hooks/useTranscriptPages';
import { createMessageStream } from './lib/messageStream';
import { toolOutput } from './lib/toolOutput';
import { publishTurnItem } from './lib/turnItems';
import { keepTurnKey } from './lib/turnKeys';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { mergeAccounts, useProviderHub } from './hooks/useProviderHub';
import { useAgentCommands } from './hooks/useAgentCommands';
import { useAgentPreparation } from './hooks/useAgentPreparation';
import { useAgentSelection } from './hooks/useAgentSelection';
import { useAppEvents } from './hooks/useAppEvents';
import { useConversationNavigation } from './hooks/useConversationNavigation';
import { useSideChatContext } from './hooks/useSideChatContext';
import { useRunRecovery } from './hooks/useRunRecovery';
import { type FollowUp, useSessionRuns } from './hooks/useSessionRuns';
import { useZoom } from './hooks/useZoom';
import { useDroppedFiles } from './hooks/useDroppedFiles';
import { useAppMenus } from './hooks/useAppMenus';
import { useCommands, useShortcutState } from './hooks/useKeybindings';
import { stepArea } from './lib/areas';
import { openedInEditor } from './lib/editors';
import { appSettings } from './lib/appSettings';
import { useWindowTitle } from './hooks/useWindowTitle';
import { useChatSettings } from './lib/chatSettings';
import { Announcer } from './components/Announcer';
import { useProjectShortcuts } from './hooks/useProjectShortcuts';
import { useOverrides, withShortcut } from './lib/keybindings';
import { isSettled } from './lib/settledThreads';
import { moveThreads } from './lib/threadMoves';
import { ThreadUndo } from './components/ThreadUndo';
import { useRunNotifications } from './hooks/useRunNotifications';
import { notify } from './lib/notify';
import { initialData, normalizeBootstrap, restoreRememberedSources, sourcesForNewConversation } from './lib/bootstrap';
import { formatZoomPercent } from './lib/zoom';
import { Check, FolderGit2, X } from 'lucide-react';

import { confirm, open } from '@tauri-apps/plugin-dialog';

import { api, errorMessage, nativeAvailable } from './lib/api';

import { type Message, type PendingTurn, type ToolApproval, type ToolSelection, type AccessMode, type ModelSelection, type RememberedTools, type FavoriteModel, type HarnessApprovalMode, type HarnessReasoningEffort, type HarnessSelectionChange } from './lib/types';
import { formatHarnessName, resolveActiveModelInfo } from './components/HarnessModelPicker';
import { buildUpdatedDefaultConfig, snapshotToLegacyState } from './lib/providerHub';

import { Sidebar, type Page } from './components/Sidebar';
import { takesCorrections } from './lib/agentModes';
import { mayMove } from './lib/threadQuestions';
import { historyTitle, UNTITLED } from './lib/threadTitle';
import type { ThreadChoice } from './lib/mentions';
import { alsoModels, setAlsoModels } from './lib/alsoModels';
import { chooseThreadFile, type ThreadFileTask } from './lib/threadFile';
import { markUsedUp, useUsedUp } from './lib/usedUp';
import type { AccountRest } from './components/UsedUpNote';
import { useParallelThreads } from './hooks/useParallelThreads';
import { ChatMark } from './components/ChatMark';

import { createQuote, MAX_QUOTE_CHARS, MAX_QUOTES_PER_DRAFT, type AttachContext, type QuotedSelection } from './lib/quotes';
import { draftFromMessage, type Attachment } from './lib/attachments';

import { Chat } from './components/Chat';

import { PermissionSelector } from './components/PermissionSelector';
const ManagedBadge = lazy(() => import('./enterprise/ManagedBadge'));
const ManagedHost = lazy(() => import('./enterprise/ManagedHost'));
const PrivateValues = lazy(() => import('./components/PrivateValues').then(m => ({ default: m.PrivateValues })));
const GuestDialog = lazy(() => import('./components/GuestDialog').then(m => ({ default: m.GuestDialog })));
const ThreadFileDialog = lazy(() => import('./components/ThreadFileDialog').then(m => ({ default: m.ThreadFileDialog })));
const ShareDialog = lazy(() => import('./enterprise/ShareDialog'));
const approvalCode = onDemand(() => import('./components/ToolControls'));
const ApprovalDialog = approvalCode.component('ApprovalDialog');

import { WindowControls } from './components/WindowControls';
import { treeCode, WorkspacePanel, type WorkspacePanelRequest } from './components/WorkspacePanel';
import { imageCode, ImagePreviewDialog } from './components/imageCode';
import { SidebarRouterProvider, type SidebarDocumentPayload, type SidebarOpenLinkOptions, type SidebarRouter } from './lib/sidebarContext';
import { openedOutside } from './lib/openLink';
import { ThreadDetailsToggle } from './components/ThreadDetailsToggle';
const detailsCode = onDemand(() => import('./components/ThreadDetails'));
const ThreadDetails = detailsCode.component('ThreadDetails');
import { TabDock } from './components/TabDock';
import { UpdateNotice } from './components/UpdateNotice';
const settingsFrame = onDemand(() => import('./components/SettingsModal')), settingsCode = onDemand(() => import('./settings/SettingsRouter')), paletteCode = onDemand(() => import('./components/CommandPalette'));
const SettingsModal = settingsFrame.component('SettingsModal');
const SettingsRouter = settingsCode.component('SettingsRouter');
const CommandPalette = paletteCode.component('AppPalette');
import { SETTINGS_REGISTRY } from './settings/registry';
import { refreshEnterprise, useManaged } from './enterprise/status';
import { useAppearance } from './lib/useAppearance';

const QuitHint = lazy(() => import('./components/QuitHint').then(m => ({ default: m.QuitHint })));
const PromptLink = lazy(() => import('./components/PromptLink').then(m => ({ default: m.PromptLink })));
const CloneRepository = lazy(() => import('./components/CloneRepository').then(m => ({ default: m.CloneRepository })));
const BookmarksDialog = lazy(() => import('./components/BookmarksDialog').then(m => ({ default: m.BookmarksDialog })));
const LiveVoice = lazy(() => import('./components/LiveVoice').then(m => ({ default: m.LiveVoice })));

import type { ThreadStep, WorkspaceIndex } from './lib/types';

import { allProjects, conversationProjectId, effectiveFolder, findProject, touchWorkspaceProject } from './lib/projects';
import { loadPreferredEditorId, resolvePrimaryEditor, useDetectedEditors } from './lib/editors';
import { remoteModelReady } from './lib/providers';
import { onDemand } from './lib/onDemand';
import { transcriptCode } from './components/transcriptCode';

import './styles.css';

import './workspace.css';
import './desktop.css';
import './appearance.css';
import './responses.css';
import './transcript.css';
import './sessions.css';
import './voice-harnesses.css';
import './home-composer.css';
import './activity.css';

import { loadDraft, saveDraft, saveDraftDebounced, flushDraft, flushAllDrafts, moveNewDraft } from './lib/drafts';



export default function App() {

  const [workspacePanelHost, setWorkspacePanelHost] = useState<HTMLDivElement | null>(null);
  const [floatingPreviewHost, setFloatingPreviewHost] = useState<HTMLDivElement | null>(null);
  const [workspaceToggleHost, setWorkspaceToggleHost] = useState<HTMLElement | null>(null);
  const [threadDetailsToggleHost, setThreadDetailsToggleHost] = useState<HTMLElement | null>(null);
  const [panelOccupiesTopRight, setPanelOccupiesTopRight] = useState(false);
  const [conversationWindowControlsHost, setConversationWindowControlsHost] = useState<HTMLElement | null>(null);
  const [workspaceWindowControlsHost, setWorkspaceWindowControlsHost] = useState<HTMLElement | null>(null);
  const [threadDetailsOpen, setThreadDetailsOpen] = useState(false);
  // The panel is no part of the start. Its button is.
  const [detailsUsed, setDetailsUsed] = useState(false);
  useEffect(() => { if (threadDetailsOpen) setDetailsUsed(true); }, [threadDetailsOpen]);
  const [lightweight] = useState(lightweightStartup);
  const { primaryEditor: preferredExternalEditor, refresh: refreshExternalEditors } = useDetectedEditors(nativeAvailable && !lightweight);
  const openExternalWorkspaceRef = useRef<() => Promise<void>>(async () => {});
  const [workspacePanelRequest, setWorkspacePanelRequest] = useState<WorkspacePanelRequest | null>(null);
  const [sidebarPreviewImage, setSidebarPreviewImage] = useState<{ src: string; alt?: string } | null>(null);
  const [forking, setForking] = useState(false);
  const [workspaceIndex, setWorkspaceIndex] = useState<WorkspaceIndex>({ projects: [], tasks: {} });

  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectCleared, setProjectCleared] = useState(false);
  const [lastUsedProjectId, setLastUsedProjectId] = useState<string | null>(null);
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const projectClearedRef = useRef(projectCleared);
  projectClearedRef.current = projectCleared;
  const lastUsedProjectIdRef = useRef(lastUsedProjectId);
  lastUsedProjectIdRef.current = lastUsedProjectId;

  function rememberLastProject(id: string | null) {
    if (!id) return;
    lastUsedProjectIdRef.current = id;
    setLastUsedProjectId(id);
  }

  function resolveDefaultProjectId(index: WorkspaceIndex, preferredIds: (string | null | undefined)[] = []): string | null {
    for (const candidate of [...preferredIds, lastUsedProjectIdRef.current, index.lastProjectId]) {
      if (candidate && findProject(index, candidate)) return candidate;
    }
    return allProjects(index)[0]?.id ?? null;
  }

  // Journal-only tool calls have no message row. Pin their parent turn first.
  const [hit, setHit] = useState<{ id: string; toolId?: string } | null>(null);
  const revealReviewSource = useCallback((turnId: string, toolId: string) => {
    setHit({ id: turnId, toolId });
  }, []);

  const [windowIndex, setWindowIndex] = useState<WorkspaceIndex | null>(null);
  useEffect(() => {
    if (!nativeAvailable || !api.workspaceIndex) return;
    let disposed = false;
    void (async () => {
      try {
        // Fetch workspaceIndex and getWorkspace in parallel instead of serially.
        const [index, ws] = await Promise.all([
          api.workspaceIndex(),
          typeof api.getWorkspace === 'function' ? api.getWorkspace().catch(() => null) : Promise.resolve(null),
        ]);
        if (disposed) return;
        const currentWorkspacePath = ws?.path ?? null;
        const pathMatchedProject = currentWorkspacePath
          ? index.projects.find(p => p.path === currentWorkspacePath)?.id ?? null
          : null;
        const restoredProjectId = (index.lastProjectId && findProject(index, index.lastProjectId)?.id)
          ?? pathMatchedProject
          ?? allProjects(index)[0]?.id
          ?? null;
        setWorkspaceIndex(index);
        if (windowThread) { setWindowIndex(index); return; }
        if (restoredProjectId) {
          rememberLastProject(restoredProjectId);
          if (selection.current === 0 && !projectClearedRef.current && projectIdRef.current === null && activeIdRef.current === null) {
            setProjectId(restoredProjectId);
            setSelectedConnectors(restoreRememberedSources(rememberedTools.current.sources, true));
            const restoredFolder = findProject(index, restoredProjectId);
            if (index.lastProjectId && restoredFolder && ws && ws.path !== restoredFolder.path) {
              await syncNavigationWorkspace(restoredFolder.path, selection.current);
            }
          }
        }
      } catch (e) {
        if (!disposed) setError(errorMessage(e));
      }
    })();
    return () => { disposed = true; };
  }, []);

  async function selectProject(id: string | null) {

    const target = id || null;
    const version = selection.current;
    const conversationId = activeId;

    try {

      const project = findProject(workspaceIndex, target);

      await syncNavigationWorkspace(project?.path ?? '', version);
      if (version !== selection.current) return;

      if (conversationId) {
        const updatedIndex = await api.saveTaskMeta(conversationId, { ...(workspaceIndex.tasks[conversationId] ?? { archived: false, pinned: false }), projectId: target, detached: target === null, workspacePath: undefined });
        if (version !== selection.current) return;
        setWorkspaceIndex(target ? touchWorkspaceProject(updatedIndex, target) : updatedIndex);
      } else if (target) {
        setWorkspaceIndex(current => touchWorkspaceProject(current, target));
      }
      if (version !== selection.current) return;

      if (target) rememberLastProject(target);
      setProjectCleared(target === null);
      setProjectId(target);
      if (!conversationId) {
        setSelectedConnectors(current => sourcesForNewConversation(current.length ? current : rememberedTools.current.sources, Boolean(target)));
      }

    } catch (e) { if (version === selection.current) setError(errorMessage(e)); }

  }

  async function chooseTaskWorkspace(path: string): Promise<string> {
    const result = await api.setTaskWorkspace(path, activeId);
    setWorkspaceIndex(result.workspace);
    rememberLastProject(result.project.id);
    setProjectCleared(false);
    setProjectId(result.project.id);
    if (!activeId) {
      setSelectedConnectors(current => sourcesForNewConversation(current.length ? current : rememberedTools.current.sources, true));
    }
    return result.project.path;
  }

  const [quoteDrafts, setQuoteDrafts] = useState<Record<string, QuotedSelection[]>>({});
  const [attachmentDrafts, setAttachmentDrafts] = useState<Record<string, Attachment[]>>({});

  const draftId = useRef<string | null>(null);

  const [draft, setDraft] = useState(() => loadDraft(null));
  const draftValue = useRef(draft);
  const draftRevision = useRef(0);



  const changeDraft = useCallback((value: string | ((previous: string) => string)) => {
    const next = typeof value === 'function' ? value(draftValue.current) : value;
    draftRevision.current++;
    draftValue.current = next;
    setDraft(next);
    saveDraftDebounced(draftId.current, next, e => setError(errorMessage(e)));
  }, []);

  function switchDraft(id: string | null) {

    flushDraft(draftId.current, e => setError(errorMessage(e)));
    draftRevision.current++;
    draftId.current = id; draftValue.current = loadDraft(id); setDraft(draftValue.current);

  }

  useEffect(() => {
    window.addEventListener('beforeunload', flushAllDrafts);
    return () => {
      window.removeEventListener('beforeunload', flushAllDrafts);
      flushAllDrafts();
    };
  }, []);

  const [selectedConnectors, setSelectedConnectors] = useState<string[]>([]);

  const [accessMode, setAccessMode] = useState<AccessMode>('fullAccess');

  // Planning is scoped to the conversation. Its read-only investigation
  // precedes plan approval and the normal tool loop.



  const [selectedTools, setSelectedTools] = useState<ToolSelection[]>([]);

  // Last explicitly chosen selection for future chats; restored at startup and

  // applied by newConversation. Existing conversations never read from it.

  const rememberedTools = useRef<RememberedTools>({ sources: [], tools: [] });



  const [data, setData] = useState(initialData);

  const [page, setPage] = useState<Page>('chat');

  const [accountSettings, setAccountSettings] = useState<string>();
  const [requestedModel, setRequestedModel] = useState<string>();

  const [activeId, setActiveId] = useState<string | null>(null);
  const [newChatKey, setNewChatKey] = useState('new:0');
  const newChatKeyRef = useRef(newChatKey);
  const sessionKey = activeId ?? newChatKey;

  const [messages, setMessages] = useState<Message[]>([]);
  const displayMessages = setMessages;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const fileRootRef = useRef<string>(undefined);
  const attachContext = useCallback<AttachContext>((source, comment) => {
    if ((activeIdRef.current ?? newChatKeyRef.current) !== sessionKey) return 'Select the original thread first.';
    if (source.length > MAX_QUOTE_CHARS) return 'Select a shorter excerpt (up to 8,000 characters).';
    const quote = createQuote(source);
    if (!quote) return 'Select some text first.';
    if (comment) quote.comment = comment;
    const existing = quoteDrafts[sessionKey] ?? [];
    if (existing.length >= MAX_QUOTES_PER_DRAFT) return 'This draft has six excerpts. Remove one or stash the draft first.';
    if (existing.some(item => item.text === quote.text && item.comment === comment)) return 'Already in the draft.';
    setQuoteDrafts(current => ({ ...current, [sessionKey]: [...(current[sessionKey] ?? []), quote] }));
  }, [sessionKey, quoteDrafts]);
  const sessions = useSessionRuns();
  const threadWindows = useThreadWindows(id => {
    sessions.reloadQueue(id);
    void refreshNavigation();
  });
  /** Each thread notifies from the window that shows it. */
  const notifiesHere = (id: string) => windowThread ? id === windowThread : !threadWindows.current.current.has(id);
  usePullWatches((id, notice) => {
    sessions.update(id, { notice, unread: id !== activeIdRef.current });
    notify('done', { title: 'A pull request changed', body: notice, thread: id, shown: id === activeIdRef.current });
  }, !windowThread);
  const subagentApprovals = useSubagentApprovals(id => {
    if (!notifiesHere(id)) return;
    const notice = 'A background subagent is waiting for approval.';
    if (id !== activeIdRef.current) sessions.update(id, { notice, unread: true });
    notify('needed', { title: 'A thread needs you', body: notice, thread: id, shown: id === activeIdRef.current });
  });
  const [privateValuesFor, setPrivateValuesFor] = useState<string | null>(null);
  const session = sessions.get(sessionKey);
  const { generating, activity: liveActivity, error: chatError, notice: chatNotice, planMode } = session;
  // Settings and the palette open at once, although their code is no part of the start.
  useEffect(() => {
    if (windowThread) return;
    const timer = setTimeout(() => { for (const code of [settingsFrame, settingsCode, paletteCode, detailsCode, treeCode, imageCode]) code.preload(); }, 2500);
    return () => clearTimeout(timer);
  }, []);
  // A run may have to ask. The dialog should not be loading by then.
  useEffect(() => { if (generating) approvalCode.preload(); }, [generating]);
  const setChatError = (error: string) => sessions.update(sessionKey, { error });
  const setChatNotice = (notice: string) => sessions.update(sessionKey, { notice });
  const setPlanMode = useCallback((nextPlanMode: boolean) => sessions.update(sessionKey, { planMode: nextPlanMode }), [sessions.update, sessionKey]);
  const approvalOrder = useRef<string[]>([]);
  const approvalEntries = useMemo(
    () => [
      ...Object.entries(sessions.runs).flatMap(([id, run]) => run.approvals.map(request => ({ id, request }))),
      ...subagentApprovals.map(item => ({ id: item.conversationId, request: item.request })),
    ],
    [sessions.runs, subagentApprovals],
  );
  const visibleApprovals = approvalEntries.filter(entry => entry.id === sessionKey);
  const approvalEntry = visibleApprovals.find(entry => entry.request.id === approvalOrder.current[0]) ?? visibleApprovals[0];
  const approval = approvalEntry?.request;
  const [reviewRequest, setReviewRequest] = useState(0);


  const [loading, setLoading] = useState(nativeAvailable);

  const onSearchHitShown = useCallback((id: string) => {
    setHit(current => current?.id === id ? null : current);
  }, []);

  const [pausedConversationId, setPausedConversationId] = useState<string | null>(null);
  const [savedPending, setSavedPending] = useState<PendingTurn | null>(null);
  const pendingSends = useRef(new Map<string, { steerRun?: string; cancelled: boolean; backendStarted: boolean; stops: Promise<void>[] }>());
  const { recoveredRuns, checkingSessions, recoveryError, retryRecovery } =
    useRunRecovery(sessions, pendingSends, activeIdRef, setMessages, setData);

  useEffect(() => {
    setPausedConversationId(null);
    if (!activeId || generating || !api.getConversationRun) return;
    let disposed = false;
    void api.getConversationRun(activeId).then(run => {
      if (!disposed && run?.status === 'paused') setPausedConversationId(activeId);
    }).catch(() => {});
    return () => { disposed = true; };
  }, [activeId, generating]);

  useEffect(() => {
    setSavedPending(null);
    if (!activeId || generating || !api.getPendingTurn) return;
    let disposed = false;
    void api.getPendingTurn(activeId).then(value => {
      if (disposed) return;
      setSavedPending(value);
      setData(current => ({ ...current, pendingConversationIds: value
        ? [...new Set([...(current.pendingConversationIds ?? []), activeId])]
        : (current.pendingConversationIds ?? []).filter(id => id !== activeId) }));
    })
      .catch(e => { if (!disposed) setChatError(`Could not check saved requests: ${errorMessage(e)}`); });
    return () => { disposed = true; };
  }, [activeId, generating]);







  const [modelBusy, setModelBusy] = useState(false);

  const [savingTools, setSavingTools] = useState(false);





  const [preset, setPreset] = useState<string>('standard');

  const toolSave = useRef(false);

  const [error, setError] = useState('');
  const { exporting, exportedPath, setExportedPath, runExport } = useChatExport(setError);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [cloneUrl, setCloneUrl] = useState<string>();
  useEffect(() => onCloneRequested(setCloneUrl), []);
  useEffect(() => {
    const show = () => setBookmarksOpen(true);
    window.addEventListener(BROWSE_BOOKMARKS, show);
    return () => window.removeEventListener(BROWSE_BOOKMARKS, show);
  }, []);
  const [findRequest, setFindRequest] = useState(0);
  const [search, setSearch] = useState('');

  const [collapsed, setCollapsed] = useState(() => window.innerWidth <= 760);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const compactWindow = window.matchMedia('(max-width: 760px)');
    const collapseForCompactWindow = (event: MediaQueryListEvent) => {
      if (event.matches) setCollapsed(true);
    };
    compactWindow.addEventListener('change', collapseForCompactWindow);
    return () => compactWindow.removeEventListener('change', collapseForCompactWindow);
  }, []);

  const [renaming, setRenaming] = useState(false);

  const [title, setTitle] = useState('');

  const shortcuts = useOverrides();
  const appearance = useAppearance();
  const { theme } = appearance;
  const toggleThemeRef = useRef({ update: appearance.update, theme });
  toggleThemeRef.current = { update: appearance.update, theme };
  const toggleTheme = useCallback(
    () => toggleThemeRef.current.update({ theme: toggleThemeRef.current.theme === 'dark' ? 'light' : 'dark' }),
    [],
  );
  const viewZoom = useZoom({ nativeAvailable });
  const zoomPercent = formatZoomPercent(viewZoom.zoom);

  const selection = useRef(0);
  const transcript = useTranscriptPages(messages, setMessages, selection, setError);
  const attemptedTitleSelects = useRef(new Set<string>());
  /** How threads of a project get their titles, or nothing when they keep the first words of the message. */
  function titleOptions(project: string | null) {
    const { autoGenerateTitles, maxTitleLength, titleInstructions, textGenerationModel: model } = resolveThreadSettings(loadThreadSettings(), project);
    const chosen = model?.providerId && model.modelId ? { providerId: model.providerId, modelId: model.modelId } : undefined;
    // A connected agent's messages go to another model only when that model was picked for titles.
    if (!autoGenerateTitles || (usingExternalHarness && !chosen)) return undefined;
    return { maxLength: maxTitleLength, instructions: titleInstructions, model: chosen };
  }
  function requestGeneratedTitle(conversationId: string, expectedTitle: string, project: string | null) {
    const options = titleOptions(project);
    if (!options || typeof api.generateConversationTitle !== 'function') return;
    void api.generateConversationTitle(conversationId, expectedTitle, options).then(generatedTitle => {
      if (!generatedTitle) return;
      setData(current => ({
        ...current,
        conversations: current.conversations.map(conversation =>
          conversation.id === conversationId && conversation.title === expectedTitle
            ? { ...conversation, title: generatedTitle }
            : conversation),
      }));
    }).catch(() => {
      // Naming is best-effort. Keep the completed answer and current title;
      // a later turn can retry while that title is still automatic.
    });
  }
  // Completion refreshes can overlap each other and conversation creation.
  // Only the latest still-current snapshot may replace navigation metadata.
  const completionRefresh = useRef(0);
  const workspaceWrites = useRef<Promise<void>>(Promise.resolve());
  async function syncNavigationWorkspace(path: string, version: number) {
    // The saved workspace follows the main window only.
    if (windowThread) return;
    const write = workspaceWrites.current.catch(() => {}).then(async () => {
      if (version === selection.current && nativeAvailable && api.setWorkspace) await api.setWorkspace(path);
    });
    workspaceWrites.current = write;
    await write;
  }

  const active = data.conversations.find(item => item.id === activeId);
  const draftProjectId = projectCleared
    ? null
    : resolveDefaultProjectId(workspaceIndex, [projectId]);

  const recoveryPending = checkingSessions && !recoveryError;
  const busy = generating || modelBusy || loading || recoveryPending || savingTools || exporting;
  const hub = useProviderHub(true, lightweight);
  // A delayed account directory must not route a new prompt to the fallback provider.
  const waitingForDirectory = lightweight && hub.loading && !hub.snapshot;
  const sendBlocked = busy || checkingSessions || waitingForDirectory;
  const anyGenerating = Object.values(sessions.runs).some(run => run.generating);
  const navigationBusy = modelBusy || savingTools || exporting;
  const { visit, removeVisits, historyNavButtons, go: goInHistory } = useConversationNavigation(activeId, navigationBusy, selectConversation);
  const globalBusy = anyGenerating || modelBusy || loading || recoveryPending || savingTools || exporting;

  const { snapshot, loading: refreshingHarnesses, refresh: refreshExternalHarnesses } = hub;
  const { config: externalHarnessConfig, statuses: externalHarnesses } = useMemo(
    () => snapshot ? snapshotToLegacyState(snapshot) : { config: null, statuses: [] }, [snapshot],
  );
  useEffect(() => {
    const message = hub.error;
    if (!message) return;
    setError(message);
    return () => setError(current => current === message ? '' : current);
  }, [hub.error]);
  const scope = activeId ? projectId : draftProjectId;
  const projectSettings = useProjectSettings();
  // Changing a project's defaults must not switch an existing chat's model.
  const createdHere = useRef(new Map<string, ProjectDefaultModel>());
  const projectModel = activeId ? createdHere.current.get(activeId) : scope ? projectSettings[scope]?.newThreadModel : null;
  // A new thread should not start on an account that cannot answer.
  const usualAccount = projectModel?.instanceId ?? externalHarnessConfig?.defaultHarness ?? 'lmcode';
  const authOf = (account: string) => snapshot?.statuses.find(status => status.instanceId === account)?.auth;
  const usualUsedUp = useUsedUp(usualAccount, authOf(usualAccount));
  const threadSettings = useThreadSettings();
  const fallbackModel = resolveThreadSettings(threadSettings, scope).fallbackModel;
  const stepIn = !activeId && usualUsedUp && fallbackModel && fallbackModel.instanceId !== usualAccount ? fallbackModel : null;
  const startModel = stepIn ?? projectModel;
  const agent = useAgentSelection(activeId, sessionKey, externalHarnessConfig, setError,
    startModel ? { harness: startModel.instanceId, model: startModel.modelId, reasoningEffort: startModel.effort } : undefined);
  const activeHarness = agent.harness;
  const usedUp = useUsedUp(activeHarness, authOf(activeHarness));
  const usingExternalHarness = activeHarness !== 'lmcode';
  const activeHarnessModel = agent.model;
  const activeHarnessEffort = agent.reasoningEffort;
  const activeHarnessApprovalMode = usingExternalHarness ? agent.approvalMode : null;
  const overrides = scope ? externalHarnessConfig?.projectOverrides?.[scope] : undefined;
  const scopedHarnesses = useMemo(() => externalHarnesses.map(status => {
    const enabled = overrides?.[status.id] ?? status.enabled;
    return { ...status, enabled, connected: enabled && status.connected };
  }), [externalHarnesses, overrides]);
  async function selectHarnessSelection(change: HarnessSelectionChange) {
    setError('');
    if (activeId && change.harness !== activeHarness) {
      const key = 'lmcode.limit.' + activeId;
      try {
        const pending = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (pending?.resume) localStorage.setItem(key, JSON.stringify({ ...pending, resume: false }));
      } catch { localStorage.removeItem(key); }
    }
    await agent.select(change);
  }
  async function changeHarnessApprovalMode(mode: HarnessApprovalMode) {
    setError('');
    await selectHarnessSelection({
      harness: activeHarness,
      model: activeHarnessModel ?? undefined,
      reasoningEffort: (activeHarnessEffort as HarnessReasoningEffort | null) ?? undefined,
      approvalMode: mode,
    });
    if (!nativeAvailable || !snapshot || typeof api.saveProviderHubConfig !== 'function') return;
    const exists = snapshot.config.instances.some(inst => inst.id === activeHarness);
    if (!exists) return;
    try {
      const nextCfg = {
        ...snapshot.config,
        instances: snapshot.config.instances.map(inst =>
          inst.id === activeHarness ? { ...inst, approvalMode: mode } : inst,
        ),
      };
      const savedCfg = await api.saveProviderHubConfig(nextCfg);
      hub.setSnapshot(current => (current ? { ...current, config: savedCfg } : current));
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  const [voiceOwner,setVoiceOwner] = useState<string|null>(null);
  const voiceSend = useRef<((text:string)=>Promise<void>)|null>(null);
  const liveVoice = voiceOwner === sessionKey && page === 'chat';
  useEffect(()=>{ if(!liveVoice) setVoiceOwner(null); },[liveVoice]);
  const [newVersion, setNewVersion] = useState('');
  const voiceState = useAppEvents({
    activeId: () => activeIdRef.current, setData, setWorkspaceIndex, setMessages, setError, navigate,
    openThread: (id, messageId) => void openFromElsewhere(id, messageId),
    revealMessage: messageId => sidebarOnHit(windowThread!, messageId),
    restoreAttachments: (id, edited) => void restoreAttachments(id, edited), updateReady: setNewVersion,
  });

  async function toggleFavoriteModel(fav: FavoriteModel) {
    if (!nativeAvailable || !snapshot) return;
    const config = snapshot.config;
    const other = config.favorites.filter(f => f.instanceId !== fav.harness || f.modelId !== fav.modelId);
    const favorites = other.length === config.favorites.length
      ? [...other, { instanceId: fav.harness, modelId: fav.modelId }] : other;
    try {
      const saved = await api.saveProviderHubConfig({ ...config, favorites });
      hub.setSnapshot(current => current && { ...current, config: saved });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const [sessionBuiltInModel, setSessionBuiltInModel] = useState<ModelSelection | null>(null);
  const toggleLiveVoice = useCallback(() => {
    if (!nativeAvailable || windowThread) return;
    if (page !== 'chat') navigate('chat');
    setVoiceOwner(current => (current === sessionKey ? null : sessionKey));
  }, [page, sessionKey]);

  const modelSelection: ModelSelection = useMemo(
    () => sessionBuiltInModel ?? (startModel?.instanceId === 'lmcode' && startModel.modelId
      ? { providerId: startModel.providerId ?? null, modelId: startModel.modelId } : data.preferredModel),
    [sessionBuiltInModel, startModel?.instanceId, startModel?.modelId, startModel?.providerId, data.preferredModel],
  );

  const selectedProvider = modelSelection.providerId ? data.providers.find(provider => provider.id === modelSelection.providerId) : undefined;

  const selectedRemoteModel = selectedProvider?.models.find(model => model.id === modelSelection.modelId);

  // Exact loopback detection — substring checks would trust URLs that merely
  // mention a loopback host in a path or userinfo segment.
  const remoteReady = Boolean(selectedProvider && selectedRemoteModel && remoteModelReady(selectedProvider, selectedRemoteModel));

  const externalHarnessName = usingExternalHarness
    ? formatHarnessName(activeHarness, externalHarnesses)
    : '';
  const resolvedExternalModelInfo = resolveActiveModelInfo(
    scopedHarnesses,
    activeHarness,
    activeHarnessModel,
  );
  const externalHarnessModelDisplay = usingExternalHarness
    ? resolvedExternalModelInfo?.name || ''
    : '';

  const accountRest = ((): AccountRest | undefined => {
    const nameOf = (account: string) => formatHarnessName(account, externalHarnesses);
    const startWith = (model: ProjectDefaultModel) => ({ harness: model.instanceId, model: model.modelId, reasoningEffort: model.effort });
    if (stepIn && usualUsedUp && activeHarness === stepIn.instanceId) return {
      name: nameOf(usualAccount), until: usualUsedUp, instead: stepIn.label || nameOf(stepIn.instanceId),
      action: { label: `Use ${nameOf(usualAccount)} anyway`, run: () => void agent.select(projectModel ? startWith(projectModel) : { harness: usualAccount }) },
    };
    if (!usedUp) return undefined;
    const other = fallbackModel && fallbackModel.instanceId !== activeHarness && fallbackModel.instanceId !== 'lmcode' ? fallbackModel : null;
    return { name: nameOf(activeHarness), until: usedUp, ...(other && { action: { label: `Use ${other.label || nameOf(other.instanceId)}`, run: () => void agent.select(startWith(other)) } }) };
  })();
  const activeAccount = scopedHarnesses.find(h => h.id === activeHarness);
  const chatReady = !waitingForDirectory && !agent.pending && !agent.readFailed && (usingExternalHarness
    ? nativeAvailable && activeAccount?.connected === true && !!resolvedExternalModelInfo
    : remoteReady && !active?.providerSelectionRequired);
  const prepareAgent = useAgentPreparation({ enabled: usingExternalHarness && chatReady, generating, conversationId: activeId, projectId: draftProjectId,
    // The folder of a new worktree does not exist yet.
    skip: () => !activeId && !!draftProjectId && plannedPlace(draftPlace(draftProjectId), draftProjectId).mode !== 'current',
    agent: () => agent.forNewChat(resolvedExternalModelInfo?.id) });

  const agentCommands = useAgentCommands({ enabled: usingExternalHarness && chatReady, conversationId: activeId, projectId: draftProjectId,
    agent: agent.forNewChat(resolvedExternalModelInfo?.id) });

  const modelLabel = usingExternalHarness
    ? externalHarnessModelDisplay
      ? `${externalHarnessName} · ${externalHarnessModelDisplay}`
      : externalHarnessName
    : modelSelection.providerId ? selectedProvider ? `${selectedProvider.name} · ${modelSelection.modelId || 'Choose a model'}` : 'Provider deleted · choose another' : 'Choose a model';

  function showInMain(target: Parameters<typeof api.showInMainWindow>[0]) {
    void api.showInMainWindow(target).catch(e => setError(errorMessage(e)));
  }

  async function refreshNavigation() {
    try {
      const [next, index] = await Promise.all([api.bootstrap(), api.workspaceIndex()]);
      setData(normalizeBootstrap(next));
      setWorkspaceIndex(index);
      return index;
    } catch { return undefined; }
  }

  /** Another window or a notification asked for this thread. */
  const parentThread = activeId ? workspaceIndex.tasks[activeId]?.parentThread : undefined;
  async function openFromElsewhere(id: string, messageId?: string) {
    const index = await refreshNavigation();
    // Select with the refreshed list, after it has rendered.
    setTimeout(() => void sidebarActionsRef.current.selectConversation(id, false, undefined, index, messageId), 0);
  }

  /** Give a copied thread's draft the files of the message being edited. */
  async function restoreAttachments(owner: string, edited: { conversationId: string; messageId: string }) {
    try {
      const page = await api.transcriptPage(edited.conversationId, undefined, edited.messageId);
      const { attachments } = draftFromMessage(page.messages.find(message => message.id === edited.messageId)?.content ?? '');
      if (attachments.length) setAttachmentDrafts(current => current[owner]?.length ? current : { ...current, [owner]: attachments });
    } catch (e) { setError(`Could not restore the attachments: ${errorMessage(e)}`); }
  }

  // Titles, drafts of settings and other threads change in the other windows.
  const severalWindows = Boolean(windowThread) || threadWindows.ids.size > 0;
  useEffect(() => {
    if (!severalWindows) return;
    const refresh = () => void refreshNavigation();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [severalWindows]);

  async function openInWindow(id: string) {
    if (pendingSends.current.has(id)) { setError('Wait for the response to finish, then open the thread in its own window.'); return; }
    if (attachmentDrafts[id]?.length || quoteDrafts[id]?.length) { setError('Send or remove the attachments and excerpts in this draft first.'); return; }
    try {
      flushDraft(id, e => { throw e; });
      await api.openThreadWindow(id);
      if (activeIdRef.current === id) goHome();
    } catch (e) { setError(errorMessage(e)); }
  }

  const windowOpened = useRef(false);
  useEffect(() => {
    if (!windowThread || !windowIndex || loading || windowOpened.current) return;
    windowOpened.current = true;
    void selectConversation(windowThread, false, undefined, windowIndex);
  }, [windowIndex, loading]);

  function navigate(nextPage: Page) {
    if (windowThread && nextPage !== 'chat') { showInMain({ page: nextPage }); return; }

    setError('');

    if (nextPage !== 'harnesses') setAccountSettings(undefined);
    setPage(nextPage);

    // The sidebar is an overlay on narrow windows — fold it away on navigation.
    if (window.innerWidth <= 760) setCollapsed(true);

  }

  function searchConversations() {
    if (windowThread) { showInMain({}); return; }
    setPage('chat');
    setCollapsed(false);
    setTimeout(() => window.dispatchEvent(new Event('lmcode-search')), 0);
  }

  function goHome() {
    // This window has nothing else to show.
    if (windowThread) { void getCurrentWindow().close(); return; }
    switchDraft(null);
    const version = ++selection.current;
    setLoading(false);
    void syncNavigationWorkspace(activeProject?.path ?? '', version).catch(e => { if (version === selection.current) setError(errorMessage(e)); });
    activeIdRef.current = null; setActiveId(null);
    setMessages([]);
    navigate('chat');

    setRenaming(false);
    setAccessMode(rememberedTools.current.accessMode ?? 'fullAccess');

    setPreset('standard');
    setSelectedConnectors(sourcesForNewConversation(rememberedTools.current.sources, Boolean(activeProject?.path)));
    setSelectedTools(rememberedTools.current.tools);
  }

  async function newConversation(targetProjectId: string | null = null) {
    if (windowThread) { showInMain({}); return; }

    const version = ++selection.current;
    setLoading(false);
    forgetJoin();
    const index = nativeAvailable && api.workspaceIndex
      ? await api.workspaceIndex().catch(() => workspaceIndex)
      : workspaceIndex;

    if (version !== selection.current) return;

    const resolvedProject = resolveDefaultProjectId(index, [targetProjectId, projectIdRef.current]);
    const resolvedFolder = resolvedProject ? findProject(index, resolvedProject) : undefined;
    if (resolvedProject) rememberLastProject(resolvedProject);

    setWorkspaceIndex(resolvedProject ? touchWorkspaceProject(index, resolvedProject) : index);
    activeIdRef.current = null; setActiveId(null); setMessages([]); navigate('chat'); setError(''); setRenaming(false);
    const oldDraftKey = newChatKeyRef.current;
    // Several new chats may start while an earlier draft is acquiring its
    // conversation ID. Their composer and run state need distinct owners.
    newChatKeyRef.current = `new:${version}`;
    setNewChatKey(newChatKeyRef.current);
    sessions.forget(oldDraftKey);
    setQuoteDrafts(current => {
      if (!(oldDraftKey in current)) return current;
      const next = { ...current };
      delete next[oldDraftKey];
      return next;
    });
    setAttachmentDrafts(current => {
      const next = { ...current };
      delete next[oldDraftKey];
      return next;
    });
    try { saveDraft(null, ''); } catch (e) { setError(errorMessage(e)); }
    switchDraft(null);

    const defaults = resolvedProject ? loadProjectSettingsMap()[resolvedProject]?.newThreadTools : null;
    const tools = defaults ?? rememberedTools.current;
    const permissions = resolveThreadSettings(loadThreadSettings(), resolvedProject).newThreadPermissions;
    setAccessMode(permissions ?? rememberedTools.current.accessMode ?? 'fullAccess');
    setPreset('standard');
    setSelectedConnectors(sourcesForNewConversation(tools.sources, Boolean(resolvedFolder?.path)));
    setSelectedTools(tools.tools);

    setProjectCleared(false);
    setProjectId(resolvedProject);

    try {
      await syncNavigationWorkspace(resolvedFolder?.path ?? '', version);
    } catch (e) {
      if (version === selection.current) setError(errorMessage(e));
    }

  }

  async function changeTools(sources: string[], tools: ToolSelection[], mode: AccessMode = accessMode) {

    if (busy || toolSave.current) return;

    toolSave.current = true; setSavingTools(true); setError('');

    const conversationId = activeId;

    let savedConversation = false;

    let failure = '';

    try {

      if (conversationId) {

        await api.saveConversationTools(conversationId, { sources, tools, accessMode: mode });

        savedConversation = true;

      }

      if (nativeAvailable) {

        await api.saveRememberedTools({ sources, tools, accessMode: mode });

        rememberedTools.current = { sources, tools, accessMode: mode };

      }

    } catch (e) {

      failure = savedConversation

        ? `Your tools are saved for this thread, but remembering them for new threads failed: ${errorMessage(e)}`

        : `Your tool selection was not saved: ${errorMessage(e)}`;

    }

    // Apply the choice once every persistence target for the visible

    // conversation holds it; a conversation save failure keeps the old state.

    if (savedConversation || !failure) {

      setSelectedConnectors(sources); setSelectedTools(tools); setAccessMode(mode);

    }

    if (failure) setError(failure);

    toolSave.current = false; setSavingTools(false);

  }

  async function changePreset(nextPreset: string) {

    if (busy) return;

    setPreset(nextPreset);

    if (activeId && api.setPreset) {

      try {

        await api.setPreset(activeId, nextPreset);

      } catch (e) {

        setError(errorMessage(e));

      }

    }

  }

  async function saveModelSelection(next: ModelSelection) {
    if (busy) return;
    setModelBusy(true);

    setError('');

    try {

      setSessionBuiltInModel(next);

      if (activeId) {

        await api.saveConversationModel(activeId, next);

        setData(current => ({ ...current, conversations: current.conversations.map(item => item.id === activeId ? { ...item, providerId: next.providerId, modelId: next.modelId || null, providerSelectionRequired: false } : item) }));

      }

      if ((usingExternalHarness || startModel) && await agent.select({ harness: 'lmcode' }) === false) {
        throw new Error('Could not switch this thread to the built-in runtime.');
      }
    } catch (e) { setError(errorMessage(e)); throw e; }
    finally { setModelBusy(false); }
  }

  async function savePreferredModel(next: ModelSelection) {
    if (busy) return;
    setModelBusy(true);
    setError('');
    try {
      await api.savePreferredModel(next);
      setData(current => ({ ...current, preferredModel: next }));
      if (!activeId) {
        setSessionBuiltInModel(null);
      }
      if (snapshot && snapshot.config.defaultInstanceId !== 'lmcode' && typeof api.saveProviderHubConfig === 'function') {
        const savedCfg = await api.saveProviderHubConfig(
          buildUpdatedDefaultConfig(snapshot.config, snapshot.statuses, 'lmcode'),
        );
        hub.setSnapshot(current =>
          current
            ? {
                ...current,
                config: savedCfg,
                statuses: current.statuses.map(s => ({ ...s, isDefault: false })),
              }
            : current,
        );
        if (!activeId) agent.clearDraft();
      }
    } catch (e) { setError(errorMessage(e)); throw e; }
    finally { setModelBusy(false); }
  }

  async function setDefaultProvider(
    instanceId: string,
    options?: {
      modelId?: string;
      preferredModel?: ModelSelection;
      applyToDraft?: boolean;
    },
  ) {
    if (!nativeAvailable || !snapshot || typeof api.saveProviderHubConfig !== 'function') return;
    setError('');
    try {
      if (options?.preferredModel !== undefined && typeof api.savePreferredModel === 'function') {
        await api.savePreferredModel(options.preferredModel);
        setData(current => ({ ...current, preferredModel: options.preferredModel! }));
      }
      const nextCfg = buildUpdatedDefaultConfig(
        snapshot.config,
        snapshot.statuses,
        instanceId,
        options?.modelId,
      );
      const prevStatus = snapshot.statuses.find(s => s.instanceId === instanceId);
      const savedCfg = await api.saveProviderHubConfig(nextCfg);
      hub.setSnapshot(current =>
        current
          ? {
              ...current,
              config: savedCfg,
              statuses: current.statuses.map(s => ({
                ...s,
                isDefault: s.instanceId === instanceId,
                enabled: s.instanceId === instanceId ? true : s.enabled,
              })),
            }
          : current,
      );
      if (
        instanceId !== 'lmcode' &&
        (!prevStatus?.enabled || prevStatus.models.length === 0) &&
        typeof api.probeProviderInstance === 'function'
      ) {
        try {
          const probed = await api.probeProviderInstance(instanceId);
          hub.setSnapshot(current =>
            current ? mergeAccounts({ ...current, checkedAt: probed.checkedAt || Date.now() }, [probed]) : current,
          );
        } catch {
          // Non-fatal: the provider config is saved and user can refresh models anytime.
        }
      }
      if (!activeId && options?.applyToDraft !== false) {
        setSessionBuiltInModel(null);
        agent.clearDraft();
      }
    } catch (e) {
      setError(errorMessage(e));
      throw e;
    }
  }

  useEffect(() => {

    if (!nativeAvailable) return;

    let disposed = false;

    api.bootstrap().then(value => {

      if (!disposed) {

        setData(normalizeBootstrap(value));

        // Startup restores the remembered selection for the initial new chat

        // while interaction is still blocked by `loading`.

        rememberedTools.current = value.rememberedTools ?? { sources: [], tools: [] };

        const hasRestoredWorkspace = Boolean(projectIdRef.current);
        setSelectedConnectors(restoreRememberedSources(rememberedTools.current.sources, hasRestoredWorkspace));

        setSelectedTools(rememberedTools.current.tools);
        setAccessMode(rememberedTools.current.accessMode ?? 'fullAccess');

      }

    }).catch(e => { if (!disposed) setError(errorMessage(e)); }).finally(() => { if (!disposed) setLoading(false); });

    return () => { disposed = true; };

  }, []);

  useAppMenus();

  useRunNotifications(sessions.runs, data.conversations, activeIdRef, notifiesHere);

  async function selectConversation(id: string, fromHistory = false, historyCursor?: number, workspaceOverride?: WorkspaceIndex, revealHit?: string) {

    if (windowThread && id !== windowThread) { showInMain({ conversationId: id, messageId: revealHit }); return; }
    if (threadWindows.current.current.has(id)) {
      sessions.update(id, { unread: false });
      await (revealHit ? api.openThreadWindow(id, revealHit) : api.openThreadWindow(id)).catch(e => setError(errorMessage(e)));
      return;
    }
    if (navigationBusy || toolSave.current) return;

    setChatNotice('');

    const version = ++selection.current;

    // Fetch the rich renderer alongside the first native reads, never on empty startup.
    transcriptCode.preload();
    setHit(revealHit ? { id: revealHit } : null);
    switchDraft(id);

    navigate('chat'); activeIdRef.current = id; setActiveId(id); sessions.update(id, { unread: false }); setLoading(true); setError(''); setRenaming(false);

    setMessages([]); setSelectedConnectors([]); setSelectedTools([]); setAccessMode('ask'); setPreset('standard');

    try {

      const effectiveWorkspace = workspaceOverride ?? workspaceIndex;
      const nextProject = conversationProjectId(effectiveWorkspace, id);

      await syncNavigationWorkspace(effectiveFolder(effectiveWorkspace, id, nextProject)?.path ?? '', version);
      if (version !== selection.current) return;

      setProjectCleared(Boolean(effectiveWorkspace.tasks[id]?.detached));
      if (nextProject) {
        rememberLastProject(nextProject);
        setWorkspaceIndex(current => touchWorkspaceProject(current, nextProject));
      }
      setProjectId(nextProject);

      const [pageData, tools, conversationPreset] = await loadConversation(id, revealHit);
      if (version === selection.current) {

        visit(id, fromHistory ? historyCursor : undefined);

        const run = sessions.get(id);
        const next = pageData.messages;
        transcript.remember(next, pageData.hasMore, pageData.firstPrompt, !!pageData.hasNewer);
        setMessages(run.generating && run.messages.length ? run.messages : next);

        setSelectedConnectors(tools.sources);

        setSelectedTools(tools.tools);

        setAccessMode(tools.accessMode || 'ask');

        if (conversationPreset?.id) setPreset(conversationPreset.id);

        const selectedConversation = data.conversations.find(item => item.id === id);
        const firstUserPrompt = pageData.firstPrompt ?? next.find(message => message.role === 'user')?.content;
        if (
          selectedConversation &&
          firstUserPrompt &&
          !sessions.get(id).generating
        ) {
          const promptTitle = automaticPromptTitle(firstUserPrompt);
          if (selectedConversation.title === UNTITLED || selectedConversation.title === promptTitle) {
            const attemptKey = `${id}\0${selectedConversation.title}`;
            if (!attemptedTitleSelects.current.has(attemptKey)) {
              attemptedTitleSelects.current.add(attemptKey);
              requestGeneratedTitle(id, selectedConversation.title, conversationProjectId(workspaceIndex, id));
            }
          }
        }

      }

    }

    catch (e) { if (version === selection.current) { setError(errorMessage(e)); activeIdRef.current = null; setActiveId(null); switchDraft(null); setSelectedConnectors(sourcesForNewConversation(rememberedTools.current.sources, false)); setSelectedTools(rememberedTools.current.tools); setAccessMode(rememberedTools.current.accessMode ?? 'fullAccess'); } }

    finally { if (version === selection.current) setLoading(false); }

  }

  async function send(content: string, recoveryId?: string, resumeFailedMessageId?: string, resumeTaskId?: string, planModeOverride?: boolean) {

    if (agent.readFailed) throw new Error('Select an account for this thread before sending.');
    if (usingExternalHarness && !resolvedExternalModelInfo) throw new Error('Select an available model for this account before sending.');
    if (agent.pending || sendBlocked || toolSave.current || pendingSends.current.has(sessionKey)) throw new Error('Wait for the active operation before sending a message.');

    let id = activeId;
    const draftOwner = sessionKey;
    const creationSelection = selection.current;
    const updateRun = (patch: Parameters<typeof sessions.update>[1]) => sessions.update(id ?? draftOwner, patch);
    const setChatError = (error: string) => updateRun({ error });
    const setChatNotice = (notice: string) => updateRun({ notice });
    const setGenerating = (generating: boolean) => updateRun({ generating });
    const setLiveActivity = (activity: typeof liveActivity) => updateRun({ activity });
    const setApproval = (change: ToolApproval | null | ((current: ToolApproval | null) => ToolApproval | null)) => {
      const previous = sessions.get(id ?? draftOwner).approvals;
      const approvals = typeof change === 'function'
        ? previous.flatMap(item => { const next = change(item); return next ? [next] : []; })
        : change ? [...previous.filter(item => item.id !== change.id), change] : [];
      const removed = new Set(previous.filter(item => !approvals.some(next => next.id === item.id)).map(item => item.id));
      approvalOrder.current = approvalOrder.current.filter(key => !removed.has(key));
      for (const item of approvals) if (!approvalOrder.current.includes(item.id)) approvalOrder.current.push(item.id);
      updateRun({ approvals });
    };
    const setMessages = (change: SetStateAction<Message[]>) => {
      const next = typeof change === 'function' ? change(sessions.get(id ?? draftOwner).messages) : change;
      updateRun({ messages: next });
      if (activeIdRef.current === id && (id || draftOwner === newChatKeyRef.current)) displayMessages(next);
    };
    updateRun({ messages, notice: '', error: '' });
    const streamedTools = new Set<string>();
    let retriedEarlyStop = false;
    let stagedId: string | undefined;

    // Project folder is optional: general chats work without a folder; coding tools activate when a folder is selected.
    const folderId = id ? projectId : draftProjectId;
    // A new thread may get a worktree of its own first. So may one whose worktree could not be made before.
    const placeKey = id ?? (folderId ? draftPlace(folderId) : '');
    const place = folderId && (!id || getPlace(id)) ? plannedPlace(placeKey, folderId) : undefined;
    const home = place && workspaceIndex.projects.find(project => project.id === folderId)?.path;
    // Other models answer the same message, each in a worktree of its own.
    const others = !id && home && !windowThread ? alsoModels() : [];
    const unanswered = 'Choose below where this thread works: in the current checkout or in a new worktree.';
    if (home && place!.mode === 'ask' && knownRepository(home)) {
      setChatError(unanswered);
      throw new Error(unanswered);
    }
    let lasting = '';

    const request = { steerRun: undefined as string | undefined, cancelled: false, backendStarted: false, stops: [] as Promise<void>[] };
    pendingSends.current.set(draftOwner, request);
    const ensurePending = () => { if (request.cancelled) throw new Error('Message cancelled before generation; it was not saved.'); };
    setPausedConversationId(null);
    setGenerating(true); setChatError(''); setLiveActivity({ state: 'Preparing', activity: 'Preparing request…' });
    if (id) {
      const touchedAt = Date.now();
      setData(current => ({
        ...current,
        conversations: current.conversations.map(item => item.id === id ? { ...item, updatedAt: Math.max(item.updatedAt, touchedAt) } : item),
      }));
      if (folderId) setWorkspaceIndex(current => touchWorkspaceProject(current, folderId));
    }

    // The pages this send builds on. An old search result shows older ones.
    let shown = messages;
    let earlierUnloaded = Boolean(transcript.loadEarlier);
    let previousIds = new Set(shown.map(message => message.id));
    const pendingId = `pending-user-${crypto.randomUUID()}`;
    const showPending = (conversationId: string) => {
      if (!resumeFailedMessageId) setMessages(current => [...current.filter(message => message.id !== pendingId),
        { id: pendingId, conversationId, role: 'user', content, reasoning: '', status: 'complete', createdAt: sentAt }]);
    };
    const sentAt = Date.now();
    const adopt = (saved: Message[]) => {
      const user = saved.filter(message => message.role === 'user').pop();
      if (user && !previousIds.has(user.id)) keepTurnKey(user.id, pendingId);
      return saved;
    };
    // The new turn appears in the same frame as Send. Until it exists, the run
    // would look like more work on the previous answer.
    if (!transcript.loadNewer) showPending(id ?? draftOwner);
    const firstPrompt = transcript.firstPrompt ?? messages.find(message => message.role === 'user')?.content ?? content.trim();
    const promptTitle = automaticPromptTitle(firstPrompt);
    const existingTitle = id ? data.conversations.find(conversation => conversation.id === id)?.title : null;
    const expectedTitle = existingTitle && existingTitle !== UNTITLED ? promptTitle : UNTITLED;
    const shouldGenerateTitle = !recoveryId &&
      (!existingTitle || existingTitle === UNTITLED || existingTitle === promptTitle);

    try {
      // Folders without Git have no other place to work.
      const repository = !!home && (others.length > 0 || place!.mode !== 'current')
        && (knownRepository(home) ?? await api.workspaceGitAction(home, { action: 'currentBranch' }).then(() => true, () => false));
      const join = place?.join;
      const separate = repository && !join && place!.mode !== 'current';
      if (others.length && !repository) throw new Error('Only a Git project can give each model a worktree of its own. Remove the other models to send this.');
      if (separate && place!.mode === 'ask') throw new Error(unanswered);
      if (id && transcript.loadNewer) {
        const page = await api.transcriptPage(id);
        shown = page.messages;
        earlierUnloaded = page.hasMore;
        previousIds = new Set(shown.map(message => message.id));
        if (activeIdRef.current === id) transcript.remember(shown, page.hasMore, page.firstPrompt, false);
        setMessages(shown);
        ensurePending();
      }

      if (!id) {

        completionRefresh.current++;
        const conversation = await api.createConversation(folderId, agent.forNewChat(resolvedExternalModelInfo?.id)); id = conversation.id;
        if (folderId) rememberLastProject(folderId);
        if (
          !usingExternalHarness &&
          typeof api.saveConversationModel === 'function' &&
          ((conversation.providerId ?? null) !== (modelSelection.providerId ?? null) ||
            (conversation.modelId ?? '') !== (modelSelection.modelId ?? ''))
        ) {
          await api.saveConversationModel(id, modelSelection);
          conversation.providerId = modelSelection.providerId;
          conversation.modelId = modelSelection.modelId || null;
          conversation.providerSelectionRequired = false;
        }
        completionRefresh.current++;
        if (startModel) createdHere.current.set(id, startModel);
        sessions.move(draftOwner, id);
        pendingSends.current.delete(draftOwner); pendingSends.current.set(id, request);
        // Creating a conversation may finish after the user has selected a
        // different one. The new run keeps its identity but must not seize the
        // visible session or move the new screen's draft in that case.
        if (creationSelection === selection.current && activeIdRef.current === null) {
          activeIdRef.current = id;
          setProjectId(folderId);
          try { moveNewDraft(id); } catch (e) { setError(errorMessage(e)); }
          draftId.current = id;
          setActiveId(id);
        }
        setData(current => ({ ...current, conversations: [conversation, ...current.conversations] }));
        ensurePending();
        // From here on the choice belongs to this thread, so trying again keeps it.
        if (separate || join) setPlace(id, { mode: 'worktree', base: place!.base, ...(join && { join }) });
        forgetPlace(placeKey);
        if (others.length) {
          setAlsoModels([]);
          void startParallel(others, {
            content, title: promptTitle, projectId: folderId!, base: join?.branch ?? place!.base, setup: setupCommand(home!), planMode: planModeOverride ?? planMode,
            tools: { sources: usingExternalHarness ? rememberedTools.current.sources : selectedConnectors, tools: usingExternalHarness ? rememberedTools.current.tools : selectedTools, accessMode },
            agent: { harness: activeHarness, approvalMode: activeHarnessApprovalMode },
          }).then(problems => { if (problems.length) setError(`Not sent to every model. ${problems.join(' ')}`); });
        }
        setWorkspaceIndex(touchWorkspaceProject(await api.saveTaskMeta(id, { projectId: folderId, archived: false, pinned: false }), folderId));
        ensurePending();

        // Persist the profile picked for this new chat before the turn is

        // assembled, so the backend renders the same payload the user chose.

        if (!usingExternalHarness && preset !== 'standard' && api.setPreset) {

          try { await api.setPreset(id, preset); } catch (e) { setError(errorMessage(e)); }

        }

      }

      ensurePending();
      if (activeId) {
        await agent.pin(id, resolvedExternalModelInfo?.id);
        if (
          !usingExternalHarness &&
          typeof api.saveConversationModel === 'function' &&
          (!active ||
            active.providerSelectionRequired ||
            (active.providerId ?? null) !== (modelSelection.providerId ?? null) ||
            (active.modelId ?? '') !== (modelSelection.modelId ?? ''))
        ) {
          await api.saveConversationModel(id, modelSelection);
          setData(current => ({
            ...current,
            conversations: current.conversations.map(item =>
              item.id === id
                ? {
                    ...item,
                    providerId: modelSelection.providerId,
                    modelId: modelSelection.modelId || null,
                    providerSelectionRequired: false,
                  }
                : item,
            ),
          }));
        }
      }
      ensurePending();
      if (!usingExternalHarness) {
        await api.saveConversationTools(id, { sources: selectedConnectors, tools: selectedTools, accessMode });
      }
      ensurePending();

      const conversationId = id;

      if (join) setWorkspaceIndex(touchWorkspaceProject(await api.joinThreadWorktree(conversationId, join.thread), folderId));
      if (separate) {
        const setup = setupCommand(home!);
        setLiveActivity({ state: 'Preparing', activity: setup ? 'Creating a worktree and running setup…' : 'Creating a worktree…' });
        const made = await api.startThreadWorktree(conversationId, { message: content, base: place!.base, setup });
        setWorkspaceIndex(touchWorkspaceProject(made.workspace, folderId));
        lasting = made.warning ?? '';
        if (lasting) setChatNotice(lasting);
        setLiveActivity({ state: 'Preparing', activity: 'Preparing request…' });
      }
      forgetPlace(conversationId);
      ensurePending();

      showPending(conversationId);

      request.backendStarted = true;
      const { accept, flushPendingDeltas } = createMessageStream(conversationId, setMessages, streamedTools);
      try {
      await api.sendMessage(conversationId, content, event => {
        if (pendingSends.current.get(conversationId) !== request) return;
        if (event.runId && takesCorrections(usingExternalHarness, externalHarnesses.find(h => h.id === activeHarness)?.driver)) request.steerRun ??= event.runId;
        if (event.pendingTurnId) stagedId = event.pendingTurnId;
        if (request.cancelled && !retriedEarlyStop) {
          retriedEarlyStop = true;
          request.stops.push(api.cancelGeneration(conversationId).catch(() => {}));
        }
        if (event.item) { accept(event); publishTurnItem(event.item); return; }
        if (event.presentation) {
          flushPendingDeltas();
          setMessages(current => current.map(message => message.id === event.messageId ? { ...message, presentation: { ...event.presentation!, sourceText: event.presentation!.sourceText || message.presentation?.sourceText || message.content } } : message));
          return;
        }

        if (event.notice) { setChatNotice(event.notice); return; }

        if (event.context) updateRun({ context: event.context });

        if ('approval' in event) {
          const next = event.approval;
          // ID-scoped cleanup: a backend close notice dismisses only the
          // pending request it names, never a newer dialog.
          if (next && next.closed) setApproval(current => (current?.id === next.id ? null : current));
          else setApproval(next || null);
        }

        if (event.state || event.activity) {

          setLiveActivity({ state: event.state, activity: event.toolStream ? undefined : event.activity });

        }

        accept(event);
      }, usingExternalHarness ? [] : selectedConnectors, usingExternalHarness ? [] : selectedTools,
        planModeOverride ?? planMode, undefined, recoveryId, resumeFailedMessageId, resumeTaskId, activeHarness);
      } finally {
        flushPendingDeltas();
      }
      if (usingExternalHarness && usedUp) markUsedUp(activeHarness, null);
      if (shouldGenerateTitle && id) {
        requestGeneratedTitle(id, expectedTitle, folderId);
      }
      setChatNotice(lasting);

    } catch (e) {

      const interrupted = request.cancelled && /cancelled|canceled|interrupted/i.test(errorMessage(e));
      if (!interrupted) setChatError(errorMessage(e));

      // Restore the draft only when persistence confirms the message was not accepted.

      // An inference failure can happen after the user message has already been saved.

      if (!id) {
        setMessages(current => current.filter(message => message.id !== pendingId));
        throw Object.assign(new Error(errorMessage(e)), { conversationId: draftOwner });
      }

      let saved: Message[];

      try { saved = await api.messages(id); }

      catch {

        setChatError(`${errorMessage(e)} Could not verify whether your message was saved. Reopen the thread before sending it again.`);

        return;

      }

      setMessages(adopt(saved));

      // A persisted prompt was accepted even when inference failed. The
      // explicit Retry control remains available; it is no longer an unsent draft.
      const accepted = request.backendStarted && saved.slice(earlierUnloaded ? Math.max(0, saved.findIndex(m => m.id === shown[0]?.id)) : 0)
        .some(message => message.role === 'user' && !previousIds.has(message.id) && message.content === content.trim());
      if (!resumeFailedMessageId && !accepted) {
        // A live rejection returns the draft to its owner. Keep crash recovery
        // for detached clients, explicit retries and unrelated saved requests.
        if (stagedId && !recoveryId && !resumeTaskId && !loadDraft(id)) {
          // Delete only the row acknowledged on this IPC channel. If it
          // changed or recovery failed, leave the saved copy available.
          try { await api.discardPendingTurn(id, stagedId); }
          catch { /* The pending-turn check below refreshes recovery state. */ }
        }
        throw Object.assign(new Error(errorMessage(e)), { conversationId: id });
      }

    }

    finally {

      try { if (id) setMessages(adopt(await refreshTranscript(id, earlierUnloaded ? shown : undefined))); }

      catch (e) {

        // Finalize any messages stuck in 'streaming' status so the UI doesn't

        // show perpetual spinners when the backend died mid-turn.

        setMessages(current => current.map(message => {
          if (message.status !== 'streaming') return message;
          let content = message.content;
          if (message.role === 'tool') {
            try {
              const record = JSON.parse(content);
              content = JSON.stringify({ ...record, result: { ...record.result, ...toolOutput.read(message.conversationId, message.id) } });
            } catch { /* Preserve legacy tool text on recovery failure. */ }
          }
          return { ...message, content, status: 'error' };
        }));

        setChatError(errorMessage(e));

      }

      const refreshVersion = ++completionRefresh.current;
      // Sidebar refresh is best-effort; a slow metadata request must not keep
      // the completed turn (and its composer) locked in the working state.
      void Promise.all([api.bootstrap(), api.workspaceIndex()]).then(([bootstrap, index]) => {
        if (refreshVersion === completionRefresh.current) {
          setData(normalizeBootstrap(bootstrap));
          setWorkspaceIndex(index);
        }
      }).catch(e => {
        if (refreshVersion === completionRefresh.current) setError(`Could not refresh threads: ${errorMessage(e)}`);
      });

      if (id) for (const toolId of streamedTools) toolOutput.clear(id, toolId);
      // A late conversation-scoped cancel must never hit the next queued turn.
      request.backendStarted = false;
      if (request.stops.length) await Promise.all(request.stops);
      if (pendingSends.current.get(id ?? draftOwner) === request) pendingSends.current.delete(id ?? draftOwner);
      setApproval(null);
      setGenerating(false);
      updateRun({ unread: activeIdRef.current !== id });

      setLiveActivity(null);
      if (!id && draftOwner !== newChatKeyRef.current) sessions.forget(draftOwner);

    }

  }

  function stopResponse(steering = false) {
    const request = pendingSends.current.get(sessionKey);
    if (!steering) sessions.update(sessionKey, { queuePaused: true });
    if (request) request.cancelled = true;
    if (request?.backendStarted || (!request && activeId && recoveredRuns.current.has(activeId))) {
      const stop = api.cancelGeneration(activeId ?? undefined).catch(e => {
        // Registration can race Stop. The first event retries cancellation.
        if (request && /no active response/i.test(errorMessage(e))) return;
        sessions.update(sessionKey, { error: errorMessage(e) });
      });
      request?.stops.push(stop);
    }
  }

  // Dequeue only from the visible session with its own loaded model and tools.
  // Recheck the authoritative run to survive remounts and batched updates.
  useEffect(() => {
    if (!activeId || sendBlocked || !chatReady || liveVoice || agent.pending || toolSave.current ||
        savedPending?.conversationId === activeId || pendingSends.current.has(activeId)) return;
    const run = sessions.get(activeId);
    const [next, ...remaining] = run.followUps;
    if (!next || run.generating || run.queuePaused || run.error) return;
    sessions.update(activeId, { followUps: remaining });
    void send(next.content).catch(error => {
      sessions.update(activeId, current => ({
        ...current, followUps: [next, ...current.followUps], queuePaused: true, error: errorMessage(error),
      }));
    });
  }, [activeId, sendBlocked, chatReady, liveVoice, agent.pending, savedPending, sessions.runs]);

  /** Archives, settles, pins or trashes, after asking when Settings say so. */
  async function stepThreads(ids: readonly string[], step: ThreadStep, quiet = false) {
    const title = historyTitle(data.conversations.find(item => item.id === ids[0])?.title ?? '');
    try {
      if (!quiet && !await mayMove(step.kind, title, ids.length)) return false;
      const open = activeIdRef.current;
      const next = await moveThreads(ids, step, { title, ...(step.kind === 'trash' && open && { open }) });
      setWorkspaceIndex(next);
      if (step.kind !== 'trash') return true;
      const gone = ids.filter(id => next.tasks[id]?.trashedAt);
      for (const id of gone) if (threadWindows.current.current.has(id)) void api.closeThreadWindow(id).catch(() => {});
      removeVisits(gone);
      if (open && gone.includes(open)) goHome();
      return true;
    } catch (e) { setError(errorMessage(e)); return false; }
  }
  /** `quiet` when the person already chose Trash from a list made for that. */
  const trashConversations = async (ids: readonly string[], quiet = false) => { await stepThreads(ids, { kind: 'trash' }, quiet); };

  async function removeConversation() {
    if (activeId && !busy) await trashConversations([activeId]);
  }

  async function removeConversations(ids: string[], committed = false) {
    if (!ids.length) return;
    try {
      const { deleted, error } = committed ? { deleted: ids, error: null } : await api.deleteConversations(ids);
      const removed = new Set(deleted);
      if (removed.size) {
        // Discard older sidebar reads that may still include these chats.
        completionRefresh.current++;
        setData(current => ({
          ...current,
          conversations: current.conversations.filter(item => !removed.has(item.id)),
          pendingConversationIds: current.pendingConversationIds?.filter(id => !removed.has(id)),
        }));
        setWorkspaceIndex(current => {
          const tasks = { ...current.tasks };
          for (const id of deleted) delete tasks[id];
          return { ...current, tasks };
        });
        for (const id of deleted) {
          createdHere.current.delete(id);
          if (threadWindows.current.current.has(id)) void api.closeThreadWindow(id).catch(() => {});
        }
        sessions.forget(deleted);
        setQuoteDrafts(current => {
          const next = { ...current };
          for (const id of deleted) delete next[id];
          return next;
        });
        setAttachmentDrafts(current => {
          const next = { ...current };
          for (const id of deleted) delete next[id];
          return next;
        });
        removeVisits(deleted);
        if (activeIdRef.current && removed.has(activeIdRef.current)) {
          selection.current++;
          activeIdRef.current = null;
          setActiveId(null);
          setMessages([]);
          setRenaming(false);
          await newConversation();
        }
      }
      if (error) setError(error);
    } catch (e) { setError(errorMessage(e)); }
  }

  /** Reopen an earlier request with the history before it. Files stay as they are. */
  async function editFromHere(conversationId: string, messageId: string) {
    const index = messages.findIndex(message => message.id === messageId);
    const prompt = draftFromMessage(messages[index]?.content ?? '');
    const before = messages.slice(0, index).reverse().find(message => message.role === 'assistant');
    if (!before && transcript.loadEarlier) { setChatError('Load the earlier messages first.'); return; }
    if (before && before.status !== 'complete') {
      setChatError('The reply before this message did not finish, so the thread cannot be copied from here.');
      return;
    }
    if (windowThread && !before) { setChatError('Open this thread in the main window to edit its first message.'); return; }
    const opened = before ? await forkConversationAt(conversationId, before.id, { text: prompt.text, messageId }) : (await newConversation(), true);
    // The main window opened the copy, with the text as its draft.
    if (!opened || windowThread) return;
    changeDraft(prompt.text);
    const owner = activeIdRef.current ?? newChatKeyRef.current;
    setAttachmentDrafts(current => ({ ...current, [owner]: prompt.attachments }));
    sessions.update(owner, { notice: 'Edit the message and send it. Files in the checkout were not changed back.' });
  }

  async function forkConversationAt(conversationId: string, throughMessageId: string, edited?: { text: string; messageId: string }) {
    if (!nativeAvailable || globalBusy || forking || generating) return;
    setForking(true);
    setChatError('');
    try {
      const result = await api.forkConversation(conversationId, throughMessageId);
      setWorkspaceIndex(result.workspace);
      setData(current => ({
        ...current,
        conversations: [result.conversation, ...current.conversations.filter(item => item.id !== result.conversation.id)],
      }));
      if (windowThread && edited) {
        // The main window opens the copy. It reads the attachments itself,
        // because a draft saved between windows holds only text.
        saveDraft(result.conversation.id, edited.text);
        showInMain({ conversationId: result.conversation.id, edited: { conversationId, messageId: edited.messageId } });
        return true;
      }
      await selectConversation(result.conversation.id, false, undefined, result.workspace);
      return true;
    } catch (e) {
      setChatError(errorMessage(e));
    } finally {
      setForking(false);
    }
  }

  const forkConversationRef = useRef<(conversationId: string, messageId: string) => Promise<unknown>>(forkConversationAt);
  forkConversationRef.current = (conversationId, messageId) =>
    messages.find(message => message.id === messageId)?.role === 'user'
      ? editFromHere(conversationId, messageId) : forkConversationAt(conversationId, messageId);
  const openWorkspaceFile = useCallback((path: string, line?: number) => {
    const inPanel = () => {
      setPage('chat');
      setWorkspacePanelRequest(current => ({
        kind: 'file', preview: true,
        seq: (current?.seq ?? 0) + 1,
        path,
        line,
      }));
    };
    if (appSettings().filesIn === 'editor') void openedInEditor(path, fileRootRef.current).then(opened => { if (!opened) inPanel(); });
    else inPanel();
  }, []);
  const openWorkspaceReview = useCallback((turn?: import('./components/TurnReview').TurnReviewData) => {
    setPage('chat');
    setWorkspacePanelRequest(current => ({
      kind: 'review', turn,
      seq: (current?.seq ?? 0) + 1,
    }));
  }, []);
  const openWorkspaceLink = useCallback((url: string, options?: SidebarOpenLinkOptions) => {
    if (openedOutside(url, message => setError(message))) return;
    setPage('chat');
    setWorkspacePanelRequest(current => ({
      kind: 'browser',
      seq: (current?.seq ?? 0) + 1,
      url,
      title: options?.title,
      linkKind: options?.linkKind,
      reuse: options?.reuse,
    }));
  }, []);
  const openWorkspaceDocument = useCallback((doc: SidebarDocumentPayload) => {
    setPage('chat');
    setWorkspacePanelRequest(current => ({
      kind: 'document',
      seq: (current?.seq ?? 0) + 1,
      doc,
    }));
  }, []);
  const openWorkspaceImage = useCallback((imageRoot: string, imagePath: string) => {
    const normalized = imagePath.replace(/\\/g, '/').replace(/^\.\//, '');
    const title = normalized.split('/').pop() ?? normalized;
    openWorkspaceDocument({
      kind: 'image',
      title,
      root: imageRoot,
      path: normalized,
    });
  }, [openWorkspaceDocument]);
  const openPreviewImage = useCallback((image: { src: string; alt?: string }) => {
    setSidebarPreviewImage(image);
  }, []);
  const handleForkMessage = useCallback((messageId: string) => {
    const currentId = activeIdRef.current;
    if (currentId) void forkConversationRef.current(currentId, messageId);
  }, []);

  /** An old search result shows older pages, whose last turn is not the latest. */
  async function withLatestMessages(use: (latest: Message[]) => void) {
    const id = activeId;
    if (!id || !transcript.loadNewer) { use(messages); return; }
    try {
      const page = await api.transcriptPage(id);
      if (activeIdRef.current === id) use(page.messages);
    } catch (e) { setChatError(errorMessage(e)); }
  }

  /** Copies visible excerpts into the draft that was open. Nothing is sent. */
  async function addExcerpts(id: string, empty: string, compose: (text: string) => string[], notice: string) {
    const target = draftId.current;
    try {
      const text = handoffDraft(await api.conversationExcerpts(id));
      if (draftId.current !== target) return;
      if (!text) { setChatNotice(empty); return; }
      navigate('chat');
      changeDraft(previous => [...compose(text), previous].filter(Boolean).join('\n\n'));
      setChatNotice(notice);
    } catch (e) { setChatError(errorMessage(e)); }
  }
  const addThreadReference = (id: string, name: string) => addExcerpts(id, 'That thread has no messages to reference.',
    text => [`From the thread “${name}”`, text], 'Review the excerpts before sending.');
  const prepareHandoff = async () => {
    if (activeId) await addExcerpts(activeId, 'This thread has no messages to hand off.', text => [text],
      'Review these excerpts and choose the destination account and model before sending.');
  };

  async function renameConversationById(id: string, nextTitle: string) {
    const trimmed = nextTitle.trim();
    const current = data.conversations.find(item => item.id === id);
    if (!trimmed || (current && trimmed === historyTitle(current.title))) return;
    try {
      await api.renameConversation(id, trimmed);
      setData(current => ({ ...current, conversations: current.conversations.map(item => item.id === id ? { ...item, title: trimmed } : item) }));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function rename() {

    if (!activeId) return;

    await renameConversationById(activeId, title);
    setRenaming(false);

  }

  function exportChat(kind: 'chat' | 'bookmarks' | 'project' = 'chat') {
    if (!busy) return runExport(activeId, scope, kind);
  }

  const projects = useMemo(() => allProjects(workspaceIndex), [workspaceIndex]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the hub is a new object on every render, its snapshot is not
  const modelSources = useMemo(() => ({ hub, providers: data.providers, preferredModel: data.preferredModel }), [hub.snapshot, data.providers, data.preferredModel]);
  /** What `@` can name in a message, besides files. */
  const otherThreads = useMemo(() => {
    const names = new Map(projects.map(project => [project.id, project.name]));
    return data.conversations.flatMap((thread): ThreadChoice[] => {
      const meta = workspaceIndex.tasks[thread.id];
      if (thread.id === activeId || meta?.trashedAt || meta?.sideChat || thread.title === UNTITLED) return [];
      return [{ id: thread.id, title: historyTitle(thread.title), updatedAt: thread.updatedAt, project: names.get(meta?.projectId ?? '') }];
    });
  }, [data.conversations, workspaceIndex.tasks, projects, activeId]);
  const activeProject = effectiveFolder(workspaceIndex, activeId, scope);
  const activeProjectName = activeProject?.name ?? '';
  const activeWorktree = activeProject && 'worktree' in activeProject ? activeProject.worktree : undefined;
  const sidebarRouter = useMemo<SidebarRouter>(() => ({
    openFile: openWorkspaceFile,
    openLink: openWorkspaceLink,
    openDocument: openWorkspaceDocument,
    openImage: openPreviewImage,
    openWorkspaceImage,
    openReview: openWorkspaceReview,
    workspacePath: activeProject?.path,
  }), [openWorkspaceFile, openWorkspaceLink, openWorkspaceDocument, openPreviewImage, openWorkspaceImage, openWorkspaceReview, activeProject?.path]);

  openExternalWorkspaceRef.current = async () => {
    const targetPath = activeProject?.path;
    if (!targetPath || !nativeAvailable) return;
    try {
      const latest = await refreshExternalEditors();
      const targetEditor = resolvePrimaryEditor(latest, loadPreferredEditorId());
      if (targetEditor && typeof api.openInEditor === 'function') {
        await api.openInEditor(targetEditor.id, targetPath, targetPath);
      } else {
        await api.openWorkspacePath(targetPath, targetPath);
      }
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const handleRunThreadScript = useCallback((command: string) => {
    navigate('chat');
    setWorkspacePanelRequest(current => ({ kind: 'terminal', seq: (current?.seq ?? 0) + 1, command }));
  }, []);

  const settingsPage = page === 'chat' ? null : (
    <SettingsRouter
      page={page}
      onOpenRun={id => void selectConversation(id)}
      onOpenLink={(url, title) => openWorkspaceLink(url, { title })}
      onOpenThreadFile={windowThread ? undefined : openThreadFile}
      onRunCommand={handleRunThreadScript}
      sessionRuns={sessions.runs}
      navigate={navigate}
      accessMode={accessMode}
      onAccessMode={mode => void changeTools(selectedConnectors, selectedTools, mode)}
      selectedConnectors={selectedConnectors}
      selectedTools={selectedTools}
      onChangeTools={(sources, tools, mode) => void changeTools(sources, tools, mode)}
      preset={preset}
      onChangePreset={changePreset}
      busy={busy}
      globalBusy={globalBusy}
      loading={loading}
      savingTools={savingTools}
      nativeAvailable={nativeAvailable}
      projects={projects}
      activeProjectId={scope}
      activeProjectPath={activeProject?.path}
      initialAccountId={accountSettings}
      activeConversationId={activeId}
      activeConversationTitle={active && historyTitle(active.title)}
      voiceState={voiceState}
      providerHub={hub}
      onStartInChat={prompt => {
        changeDraft(previous => previous.trim() ? `${prompt}\n\n${previous}` : prompt);
        navigate('chat');
      }}
      appearancePreferences={appearance.preferences}
      theme={theme}
      onAppearanceChange={appearance.update}
      onAppearanceReset={appearance.reset}
      appearanceSaveError={appearance.saveError}
      onChooseWorkspace={chooseTaskWorkspace}
      onOpenWorktree={async path => {
        const { project } = await api.setTaskWorkspace(path, null);
        await newConversation(project.id);
      }}
      data={data}
      modelSelection={modelSelection}
      requestedModel={requestedModel}
      onRequestedModelHandled={() => setRequestedModel(undefined)}
      onRefreshBootstrap={async () => {
        setData(normalizeBootstrap(await api.bootstrap()));
      }}
      onSaveModelSelection={saveModelSelection}
      onSavePreferredModel={savePreferredModel}
      onSetDefaultProvider={setDefaultProvider}
      onSavePreferences={async preferences => {
        try {
          await api.savePreferences(preferences);
          setData(normalizeBootstrap(await api.bootstrap()));
        } catch (e) {
          setError(errorMessage(e));
          throw e;
        }
      }}
      onOpenGitReview={() => {
        navigate('chat');
        setReviewRequest(value => value + 1);
      }}
      workspaceIndex={workspaceIndex}
      onWorkspaceChange={index => {
        setWorkspaceIndex(index);
        if (projectId && !index.projects.some(p => p.id === projectId)) {
          setProjectId(null);
        }
      }}
      onUnarchiveConversation={async id => {
        setWorkspaceIndex((await api.moveThreads([id], { kind: 'restore' })).index);
      }}
      onTrashConversation={id => trashConversations([id], true)}
      onDeleteConversations={removeConversations}
    />
  );

  const sideChatCallbacks = {
    onBringBack: (text: string) => {
      const problem = attachContext(text);
      if (problem) setError(problem);
      else setChatNotice('Added the side chat answer to your draft.');
    },
    agentForNewChat: () => agent.forNewChat(resolvedExternalModelInfo?.id),
    onToggleFavoriteModel: toggleFavoriteModel,
    onSetDefaultProvider: setDefaultProvider,
    onRefreshHarnesses: refreshExternalHarnesses,
    onConfigureHarnesses: (account?: string) => { setAccountSettings(account); navigate('harnesses'); },
    onConfigureApi: () => navigate('api-providers'),
    onConfigureModel: () => navigate(usingExternalHarness ? 'harnesses' : 'api-providers'),
    onTaskMetaChanged: (index: WorkspaceIndex) => setWorkspaceIndex(index),
    onPromoteConversation: async (convId: string) => {
      const existingMeta = workspaceIndex.tasks[convId];
      const nextIndex = await api.saveTaskMeta(convId, {
        projectId: existingMeta?.projectId ?? scope ?? null,
        archived: false,
        pinned: existingMeta?.pinned ?? false,
        sideChat: false,
      });
      setWorkspaceIndex(nextIndex);
      const refreshed = normalizeBootstrap(await api.bootstrap());
      setData(refreshed);
      await selectConversation(convId);
    },
  };
  const sideChatContext = useSideChatContext({
    ready: chatReady,
    busy: modelBusy || agent.pending || savingTools,
    modelLabel,
    projectId: scope,
    modelSelection: usingExternalHarness ? undefined : modelSelection,
    preferredModel: data.preferredModel,
    reasoningMode: data.preferences.reasoningMode,
    connectorIds: selectedConnectors,
    connectorTools: selectedTools,
    accessMode,
    externalHarnesses: scopedHarnesses,
    externalHarnessConfig,
    activeHarness,
    activeHarnessModel,
    activeHarnessEffort,
    activeHarnessApprovalMode,
    providers: data.providers,
    refreshingHarnesses,
  }, sideChatCallbacks);

  const attachImageToDraft = useCallback(({ name, dataUrl }: { name: string; dataUrl: string }) => {
    const owner = sessionKey;
    const approxBytes = Math.round(((dataUrl.split(',')[1]?.length ?? 0) * 3) / 4);
    const attachment: Attachment = {
      id: crypto.randomUUID(),
      name,
      size: approxBytes,
      content: '',
      imageUrl: dataUrl,
    };
    setAttachmentDrafts(current => ({
      ...current,
      [owner]: [...(current[owner] ?? []), attachment],
    }));
    navigate('chat');
  }, [sessionKey]);

  const { nativeDrop, handleBrowserSidebarDropFiles } = useDroppedFiles(
    { sessionKey, activeId, workspaceIndex, attachmentDrafts, busy: globalBusy, generating },
    {
      draft: () => draftValue.current, updateRun: sessions.update, showChat: () => navigate('chat'),
      setAttachmentDrafts, setWorkspaceIndex, rememberLastProject, touchProject: touchWorkspaceProject,
      openProject: id => { setProjectCleared(false); setProjectId(id); },
      attachContext, openThreadFile: path => { if (windowThread) setError('Open this file in the main window.'); else setThreadFile({ kind: 'open', path }); },
      useWorkspaceTools: () => setSelectedConnectors(current => sourcesForNewConversation(current.length ? current : rememberedTools.current.sources, true)),
    },
  );

  const toggleWindowMaximize = useCallback(() => {
    if (!nativeAvailable) return;
    void getCurrentWindow().toggleMaximize().catch(e => setError(errorMessage(e)));
  }, []);

  const sidebarToggleButton = useMemo(() => (
    <button
      className="icon-button menubar-nav-btn menubar-sidebar-toggle"
      aria-label="Toggle sidebar"
      title={withShortcut('Toggle sidebar', 'sidebar.toggle', shortcuts)}
      onClick={() => setCollapsed(value => !value)}
    >
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="2" y="2" width="12" height="12" rx="2" />
        <line x1="6" y1="2" x2="6" y2="14" />
      </svg>
    </button>
  ), [shortcuts]);

  const modelIdentity = useMemo(
    () => JSON.stringify([modelSelection, selectedRemoteModel]),
    [modelSelection, selectedRemoteModel],
  );
  const handleSideQuestion = useCallback((quote: string) => {
    setWorkspacePanelRequest(current => ({
      kind: 'sidechat',
      seq: (current?.seq ?? 0) + 1,
      quote,
    }));
  }, []);
  const resumeRef = useRef({ activeId, busy: sendBlocked, send });
  resumeRef.current = { activeId, busy: sendBlocked, send };
  const handleResume = useCallback((taskId?: string) => {
    const { activeId: currentId, busy: isBusy, send: sendFn } = resumeRef.current;
    if (!currentId || isBusy) return;
    const owner = currentId;
    void api.resumeGeneration(owner, taskId).then(checkpoint => {
      if (activeIdRef.current !== owner) return;
      setPausedConversationId(null);
      return sendFn('Continue the saved task.', undefined, undefined, checkpoint.taskId);
    }).catch(e => setChatError(errorMessage(e)));
  }, []);
  const sidebarActionsRef = useRef({
    selectProject,
    openInWindow,
    removeConversations,
    trashConversations,
    renameConversationById,
    selectConversation,
    goHome,
    navigate,
    newConversation,
    handleBrowserSidebarDropFiles,
    saveThreadFile: (_id: string) => {},
  });
  sidebarActionsRef.current = {
    selectProject,
    openInWindow,
    removeConversations,
    trashConversations,
    renameConversationById,
    selectConversation,
    goHome,
    navigate,
    newConversation,
    handleBrowserSidebarDropFiles,
    saveThreadFile: id => saveThreadFile(id),
  };
  const sidebarOnOpenWindow = useCallback((id: string) => void sidebarActionsRef.current.openInWindow(id), []);
  const sidebarOnGuest = useCallback((id: string) => setGuestThread(id), []);
  const sidebarOnMoveAway = useCallback((id: string) => sidebarActionsRef.current.saveThreadFile(id), []);
  const sidebarOnProject = useCallback((id: string | null) => {
    if (id) void sidebarActionsRef.current.selectProject(id);
    else { setProjectId(null); setProjectCleared(true); }
  }, []);
  const sidebarOnDelete = useCallback((ids: string[], committed?: boolean) => sidebarActionsRef.current.removeConversations(ids, committed), []);
  const sidebarOnTrash = useCallback((ids: readonly string[]) => sidebarActionsRef.current.trashConversations(ids), []);
  const sidebarOnRename = useCallback((id: string, nextTitle: string) => sidebarActionsRef.current.renameConversationById(id, nextTitle), []);
  const sidebarOnHit = useCallback((id: string, messageId: string) => {
    void sidebarActionsRef.current.selectConversation(id, false, undefined, undefined, messageId);
  }, []);
  const sidebarOnPage = useCallback((nextPage: Page) => {
    if (nextPage === 'chat') sidebarActionsRef.current.goHome();
    else sidebarActionsRef.current.navigate(nextPage);
  }, []);
  const sidebarOnSelect = useCallback((id: string) => void sidebarActionsRef.current.selectConversation(id), []);
  const sidebarOnNew = useCallback((targetProjectId?: string | null) => void sidebarActionsRef.current.newConversation(targetProjectId), []);
  const sidebarOnDropFiles = useCallback((files: File[]) => void sidebarActionsRef.current.handleBrowserSidebarDropFiles(files), []);
  const managed = useManaged();
  const [sharing, setSharing] = useState<{ id: string; title: string } | null>(null);
  const [guestThread, setGuestThread] = useState<string | null>(null);
  const [threadFile, setThreadFile] = useState<ThreadFileTask | null>(null);
  function saveThreadFile(id: string) {
    setThreadFile({ kind: 'save', id, title: historyTitle(data.conversations.find(item => item.id === id)?.title ?? ''), project: Boolean(workspaceIndex.tasks[id]?.projectId) });
  }
  function openThreadFile() {
    void chooseThreadFile().then(path => { if (path) setThreadFile({ kind: 'open', path }); }, e => setError(errorMessage(e)));
  }
  // Personal use costs this one request. The rules are enforced in the backend.
  useEffect(() => { void refreshEnterprise(); }, []);
  const undoActions = useMemo(() => ({ onIndex: setWorkspaceIndex, onError: setError, onOpen: (id: string) => sidebarActionsRef.current.selectConversation(id) }), []);
  const sidebarFooter = useMemo(() => <>{managed && <Suspense fallback={null}><ManagedBadge onOpen={() => navigate('organization')} /></Suspense>}{newVersion && <UpdateNotice version={newVersion} onOpen={() => { setNewVersion(''); navigate('about'); }} onClose={() => setNewVersion('')} />}{!collapsed && <ThreadUndo {...undoActions} />}<TabDock page={page} onPage={navigate} /></>, [page, managed, newVersion, collapsed, undoActions]);
  const panelActionsRef = useRef({
    globalBusy,
    activeProjectPath: activeProject?.path ?? '',
    chatReady,
    chooseTaskWorkspace,
    send,
    changeDraft,
  });
  panelActionsRef.current = {
    globalBusy,
    activeProjectPath: activeProject?.path ?? '',
    chatReady,
    chooseTaskWorkspace,
    send,
    changeDraft,
  };
  const handleToggleThreadDetails = useCallback(() => setThreadDetailsOpen(value => !value), []);
  const handleCloseThreadDetails = useCallback(() => setThreadDetailsOpen(false), []);
  const handleThreadChooseWorkspace = useCallback(() => {
    const { globalBusy: isBusy, activeProjectPath, chooseTaskWorkspace: choose } = panelActionsRef.current;
    if (!nativeAvailable || isBusy) return;
    void open({ directory: true, title: 'Choose workspace' })
      .then(selected => {
        if (typeof selected === 'string' && selected !== activeProjectPath) {
          return choose(selected);
        }
      })
      .catch(e => setError(errorMessage(e)));
  }, []);
  const handleOpenReviewPanel = useCallback(() => {
    navigate('chat');
    setWorkspacePanelRequest(current => ({ kind: 'review', seq: (current?.seq ?? 0) + 1 }));
  }, []);
  const handleOpenEditorPanel = useCallback(() => {
    navigate('chat');
    setWorkspacePanelRequest(current => ({ kind: 'files', seq: (current?.seq ?? 0) + 1 }));
  }, []);
  /** One step along the reasoning levels of the chosen model. */
  function changeEffort(step: -1 | 1) {
    const levels = resolvedExternalModelInfo?.supportedEfforts ?? [];
    if (!usingExternalHarness || generating || levels.length < 2) return false;
    const current = levels.indexOf(activeHarnessEffort || resolvedExternalModelInfo?.defaultEffort || '');
    const next = levels[Math.min(levels.length - 1, Math.max(0, (current < 0 ? 0 : current) + step))];
    if (next !== levels[current]) void selectHarnessSelection({ harness: activeHarness, model: activeHarnessModel ?? undefined, reasoningEffort: next as HarnessReasoningEffort });
  }
  fileRootRef.current = activeProject?.path;
  const { screenReaderWindowTitle } = useChatSettings();
  useWindowTitle(screenReaderWindowTitle, nativeAvailable, active && historyTitle(active.title),
    approval ? 'Needs approval' : generating ? 'Working' : chatError ? 'Failed' : undefined);
  const openMeta = activeId ? workspaceIndex.tasks[activeId] : undefined;
  const latestOpen = useRef(openFromElsewhere);
  latestOpen.current = openFromElsewhere;
  const openThreadFromDetails = useCallback((id: string) => void latestOpen.current(id), []);
  // Commands belong to the project, also while its thread works in a worktree.
  const projectHome = findProject(workspaceIndex, scope)?.path ?? activeProject?.path;
  useShortcutState({ running: generating, threadOpen: Boolean(activeId) }, useProjectShortcuts(projectHome, handleRunThreadScript));
  const [quitPresses, setQuitPresses] = useState(0);
  const [promptAddress, setPromptAddress] = useState<string | null>(null);
  useEffect(() => {
    if (!nativeAvailable || windowThread || !api.onPromptLink) return;
    const take = () => void api.takePromptLink().then(address => { if (address) setPromptAddress(address); }, () => {});
    // One may have started the app, before anybody could listen.
    const stop = api.onPromptLink(take);
    void stop.then(take, () => {});
    return () => { void stop.then(off => off(), () => {}); };
  }, []);
  useCommands({
    'app.quit': () => {
      if (!nativeAvailable) return false;
      if (appSettings().quitKey === 'once') void api.quitApp(); else setQuitPresses(count => count + 1);
    },
    'palette.open': () => setPaletteOpen(true),
    'threads.search': searchConversations,
    'settings.open': () => navigate('general'),
    'settings.keybindings': () => navigate('keybindings'),
    'usage.open': () => navigate('usage'),
    'pulls.open': () => navigate('pull-requests'),
    'issues.open': () => navigate('issues'),
    'theme.toggle': toggleTheme,
    'theme.noCss': () => appearance.update({ cssOn: !appearance.preferences.cssOn }),
    'sidebar.toggle': () => setCollapsed(value => !value),
    'focus.next': () => stepArea(1),
    'focus.previous': () => stepArea(-1),
    'details.toggle': () => setThreadDetailsOpen(value => !value),
    'editor.open': () => void openExternalWorkspaceRef.current(),
    'voice.toggle': toggleLiveVoice,
    'thread.new': () => { if (!navigationBusy) void newConversation(); },
    'history.back': () => goInHistory(-1),
    'history.forward': () => goInHistory(1),
    'thread.stop': () => generating && (stopResponse(), true),
    'thread.rename': () => {
      if (!active || busy || page !== 'chat') return false;
      setTitle(historyTitle(active.title));
      setRenaming(true);
    },
    'thread.pin': () => {
      if (!activeId) return false;
      const pinned = openMeta?.pinned;
      void stepThreads([activeId], { kind: pinned ? 'unpin' : 'pin' }).then(done => { if (done) setChatNotice(pinned ? 'Unpinned this thread.' : 'Pinned this thread.'); });
    },
    'thread.settle': () => {
      if (!active || generating) return false;
      const settled = isSettled(active, openMeta, resolveThreadSettings(loadThreadSettings(), openMeta?.projectId ?? null), Date.now());
      void stepThreads([active.id], { kind: settled ? 'reopen' : 'settle' });
    },
    'thread.archive': () => {
      if (!activeId || generating) return false;
      void stepThreads([activeId], { kind: openMeta?.archived ? 'restore' : 'archive' });
    },
    'thread.window': () => Boolean(activeId) && !windowThread && void openInWindow(activeId!),
    'thread.duplicate': () => {
      const reply = [...messages].reverse().find(message => message.role === 'assistant' && message.status === 'complete');
      if (!activeId || !reply || busy) return false;
      void forkConversationAt(activeId, reply.id);
    },
    'thread.reviewTurn': () => {
      const request = [...messages].reverse().find(message => message.role === 'user');
      if (!activeId || !request) return false;
      openWorkspaceReview({ conversationId: activeId, turnId: request.id, files: [] });
    },
    'composer.effortUp': () => changeEffort(1),
    'composer.effortDown': () => changeEffort(-1),
    'composer.plan': () => { if (generating) return false; setPlanMode(!planMode); },
  });
  const handleWorkspaceChoose = useCallback((path: string) => panelActionsRef.current.chooseTaskWorkspace(path), []);
  const handleWorkspaceReveal = useCallback(() => navigate('chat'), []);
  const handleWorkspaceFollowUp = useCallback((text: string) => {
    const { chatReady: isReady, globalBusy: isBusy, send: sendFn, changeDraft: updateDraft } = panelActionsRef.current;
    if (isReady && !isBusy) {
      navigate('chat');
      void sendFn(text);
    } else {
      updateDraft(previous => (previous.trim() ? `${previous}\n\n${text}` : text));
      navigate('chat');
    }
  }, []);

  const chatActionsRef = useRef({
    activeId,
    sessionKey,
    savedPending,
    sendBlocked,
    liveVoice,
    selectedConnectors,
    selectedTools,
    send,
    stopResponse,
    navigate,
    saveModelSelection,
    chooseTaskWorkspace,
    changeTools,
    changeHarnessApprovalMode,
    selectHarnessSelection,
    setDefaultProvider,
    toggleFavoriteModel,
    selectProject,
    sessions,
  });
  chatActionsRef.current = {
    activeId,
    sessionKey,
    savedPending,
    sendBlocked,
    liveVoice,
    selectedConnectors,
    selectedTools,
    send,
    stopResponse,
    navigate,
    saveModelSelection,
    chooseTaskWorkspace,
    changeTools,
    changeHarnessApprovalMode,
    selectHarnessSelection,
    setDefaultProvider,
    toggleFavoriteModel,
    selectProject,
    sessions,
  };

  const handleAttachmentDraftsChange = useCallback((change: SetStateAction<Record<string, Attachment[]>>) => {
    setAttachmentDrafts(current => {
      const { activeId: curActiveId, sessionKey: curSessionKey } = chatActionsRef.current;
      const next = typeof change === 'function' ? change(current) : change;
      if (curActiveId || curSessionKey === newChatKeyRef.current || !(curSessionKey in next)) return next;
      const owned = { ...next };
      delete owned[curSessionKey];
      return owned;
    });
  }, []);

  const handleRecoverPending = useCallback(() => {
    const { savedPending: saved, sendBlocked: blocked, send: sendFn } = chatActionsRef.current;
    if (!saved || blocked) return;
    const revision = draftRevision.current;
    void sendFn(saved.content, saved.id).then(() => {
      try {
        if (draftRevision.current === revision && loadDraft(saved.conversationId) === saved.content) {
          saveDraft(saved.conversationId, '');
          if (draftId.current === saved.conversationId && draftValue.current === saved.content) {
            draftValue.current = '';
            setDraft('');
          }
        }
      } catch (e) { setError(errorMessage(e)); }
    }).catch(e => setChatError(errorMessage(e)));
  }, []);

  const handleDiscardPending = useCallback(() => {
    const { savedPending: saved, activeId: curActiveId, sendBlocked: blocked } = chatActionsRef.current;
    if (!saved || !curActiveId || blocked) return;
    void (async () => {
      if (!await confirm('Discard the saved unsent request? This cannot be undone.', { title: 'Discard saved request?', kind: 'warning' })) return;
      try {
        await api.discardPendingTurn(saved.conversationId, saved.id);
        setSavedPending(current => current?.id === saved.id ? null : current);
        setData(current => ({ ...current, pendingConversationIds: (current.pendingConversationIds ?? []).filter(id => id !== saved.conversationId) }));
      } catch (e) { setChatError(errorMessage(e)); }
    })();
  }, []);

  const handleRestoreDraft = useCallback((owner: string, value: string) => {
    if (owner.startsWith('new:') && owner !== newChatKeyRef.current) return;
    const key = owner === newChatKeyRef.current ? null : owner;
    try {
      const restored = loadDraft(key) || value;
      saveDraft(key, restored);
      if (draftId.current === key) { draftValue.current = restored; setDraft(restored); }
    } catch (e) { setError(errorMessage(e)); }
  }, []);

  const startParallel = useParallelThreads({ sessions, pendingSends, recoveredRuns, setData, setWorkspaceIndex, restore: (id, content) => {
    const saved = draftFromMessage(content);
    handleRestoreDraft(id, saved.text);
    if (saved.attachments.length) setAttachmentDrafts(current => ({ ...current, [id]: saved.attachments }));
  } });

  const handleChatSend = useCallback((content: string, options?: { planMode?: boolean }) => {
    const { liveVoice: voiceOn, send: sendFn } = chatActionsRef.current;
    return voiceOn && voiceSend.current ? voiceSend.current(content) : sendFn(content, undefined, undefined, undefined, options?.planMode);
  }, []);

  const handleContinueFailed = useCallback((messageId: string) => {
    void chatActionsRef.current.send('', undefined, messageId).catch(e => setChatError(errorMessage(e)));
  }, []);

  const handleFollowUp = useCallback((content: string, steer: boolean, queued?: FollowUp) => {
    const { sessionKey: curSessionKey, sessions: curSessions, stopResponse: stopFn } = chatActionsRef.current;
    const runId = pendingSends.current.get(curSessionKey)?.steerRun;
    if (steer && runId && !content.startsWith('{"kind":"lmcode-attachments-v1"')) {
      const run = curSessions.get(curSessionKey);
      if (queued && (!run.generating || !run.followUps.includes(queued))) return;
      curSessions.update(curSessionKey, {
        notice: 'Sending correction…',
        followUps: queued ? run.followUps.filter(item => item !== queued) : run.followUps,
      });
      void api.steerGeneration(curSessionKey, runId, content).then(() => {
        curSessions.update(curSessionKey, { notice: 'Correction received.' });
      }).catch(error => {
        curSessions.update(curSessionKey, run => ({
          ...run, notice: '', error: errorMessage(error), queuePaused: true,
          followUps: [{ content, steer: false }, ...run.followUps],
        }));
      });
      return;
    }
    // A queued correction can race the end of the turn. Leave it in place
    // if its live route disappeared. Never interrupt a different response.
    if (queued) return;
    const item = { content, steer };
    curSessions.update(curSessionKey, run => ({
      ...run,
      followUps: steer ? [item, ...run.followUps] : [...run.followUps, item],
      queuePaused: run.queuePaused && run.followUps.length > 0,
    }));
    if (steer && !curSessions.get(curSessionKey).queuePaused) stopFn(true);
  }, []);

  const handlePauseQueue = useCallback(() => {
    const { sessionKey: curSessionKey, sessions: curSessions } = chatActionsRef.current;
    curSessions.update(curSessionKey, { queuePaused: true });
  }, []);

  const handleChangeQueue = useCallback((items: { content: string; steer: boolean }[]) => {
    const { sessionKey: curSessionKey, sessions: curSessions } = chatActionsRef.current;
    curSessions.update(curSessionKey, { followUps: items });
  }, []);

  const handleResumeQueueAction = useCallback(() => {
    const { sessionKey: curSessionKey, sessions: curSessions } = chatActionsRef.current;
    curSessions.update(curSessionKey, { queuePaused: false, error: '' });
  }, []);

  const handleCancelGeneration = useCallback(() => {
    chatActionsRef.current.stopResponse();
  }, []);

  const handleConfigureApi = useCallback(() => {
    chatActionsRef.current.navigate('api-providers');
  }, []);

  const handleSelectModel = useCallback((next: ModelSelection) => (
    chatActionsRef.current.saveModelSelection(next).catch(e => { setError(errorMessage(e)); })
  ), []);

  const handleConfigureHarnesses = useCallback((account?: string) => {
    setAccountSettings(account);
    chatActionsRef.current.navigate('harnesses');
  }, []);

  const handleChooseProject = useCallback(async () => {
    const folder = await open({ directory: true, multiple: false, title: 'Open project folder' });
    if (!folder) return false;
    await chatActionsRef.current.chooseTaskWorkspace(folder);
    return true;
  }, []);

  const handleOpenLiveVoice = useCallback(() => {
    setVoiceOwner(chatActionsRef.current.sessionKey);
  }, []);

  const handleDismissChatError = useCallback(() => setChatError(''), []);

  const handleAccessModeChange = useCallback((mode: AccessMode) => {
    const { selectedConnectors: conns, selectedTools: tools, changeTools: changeFn } = chatActionsRef.current;
    void changeFn(conns, tools, mode);
  }, []);

  const handleHarnessApprovalModeChange = useCallback((mode: HarnessApprovalMode) => {
    void chatActionsRef.current.changeHarnessApprovalMode(mode);
  }, []);

  const handleSelectHarnessSelection = useCallback((change: HarnessSelectionChange) => chatActionsRef.current.selectHarnessSelection(change), []);
  const handleSetDefaultProvider = useCallback((...args: Parameters<typeof setDefaultProvider>) => chatActionsRef.current.setDefaultProvider(...args), []);
  const handleToggleFavoriteModel = useCallback((fav: FavoriteModel) => chatActionsRef.current.toggleFavoriteModel(fav), []);
  const handleSelectProject = useCallback((id: string | null) => chatActionsRef.current.selectProject(id), []);

  const composerPermissions = useMemo(() => (
    <PermissionSelector
      iconOnly
      accessMode={accessMode}
      onAccessModeChange={handleAccessModeChange}
      activeHarness={activeHarness}
      externalHarnesses={externalHarnesses}
      approvalMode={activeHarnessApprovalMode}
      onApprovalModeChange={usingExternalHarness ? handleHarnessApprovalModeChange : undefined}
      selectedProvider={selectedProvider}
      busy={busy}
      nativeAvailable={nativeAvailable}
    />
  ), [accessMode, handleAccessModeChange, activeHarness, externalHarnesses, activeHarnessApprovalMode, usingExternalHarness, handleHarnessApprovalModeChange, selectedProvider, busy]);

  const activeWindowControlsHost = panelOccupiesTopRight
    ? workspaceWindowControlsHost
    : conversationWindowControlsHost;
  const topbarThreadLabel = active ? historyTitle(active.title) : 'New thread';

  return <SidebarRouterProvider value={sidebarRouter}><div className={`app desktop-app ${windowThread ? 'sidebar-collapsed thread-window' : collapsed ? 'sidebar-collapsed' : ''}`}>

    {!windowThread && <Sidebar
      collapsed={collapsed}
      footer={sidebarFooter}
      workspace={workspaceIndex}
      onWorkspace={setWorkspaceIndex}
      projectId={projectId}
      lastProjectId={lastUsedProjectId}
      onProject={sidebarOnProject}
      onDeleteConversations={sidebarOnDelete}
      onTrash={sidebarOnTrash}
      onRenameConversation={sidebarOnRename}
      onOpenWindow={sidebarOnOpenWindow}
      onMoveAway={sidebarOnMoveAway}
      onGuest={sidebarOnGuest}
      openWindows={threadWindows.ids}
      onHit={sidebarOnHit}
      page={page}
      onPage={sidebarOnPage}
      conversations={data.conversations}
      activeId={activeId}
      onSelect={sidebarOnSelect}
      onNew={sidebarOnNew}
      busy={globalBusy}
      navigationBusy={navigationBusy}
      providers={data.providers}
      providerHub={snapshot}
      onMarkAllRead={sessions.markAllRead}
      sessionRuns={sessions.runs}
      pendingConversationIds={data.pendingConversationIds}
      search={search}
      onSearch={setSearch}
      theme={theme}
      onTheme={toggleTheme}
      headerLeading={sidebarToggleButton}
      headerTrailing={historyNavButtons}
      onHeaderDoubleClick={toggleWindowMaximize}
      externalDragActive={nativeDrop.activeZone === 'sidebar'}
      onDropFiles={sidebarOnDropFiles}
    />}

    {privateValuesFor && <Suspense fallback={null}><PrivateValues conversationId={privateValuesFor} onClose={() => setPrivateValuesFor(null)}
      onUse={name => { if (activeId === privateValuesFor) changeDraft(previous => [previous.trim(), `The environment variable ${name} holds a private value for shell commands. Use it by name and do not print it.`].filter(Boolean).join('\n\n')); }} /></Suspense>}
    {approval && <Suspense fallback={null}><ApprovalDialog key={approval.id} onMakeRule={windowThread ? undefined : suggestion => { void import('./lib/ruleSuggestion').then(({ setRuleSuggestion }) => { setRuleSuggestion(suggestion); navigate('permission-rules'); }, e => setError(errorMessage(e))); }} root={approvalEntry?.id === activeId ? activeProject?.path : undefined} fromAgent={usingExternalHarness} sessionLabel={historyTitle(data.conversations.find(item => item.id === approvalEntry?.id)?.title ?? '')} request={approval} onResolve={allow => api.resolveToolApproval(approval.id, allow)} onResolveAskUser={(choice) => api.resolveAskUser(approval.id, choice)} onResolveMcpInput={(action, content) => api.resolveMcpInput(approval.id, action, content)} /></Suspense>}

    {!windowThread && collapsed && <ThreadUndo floating {...undoActions} />}
    <Announcer />
    <main className="workspace" id="main-content">{paletteOpen && <Suspense fallback={null}><CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} state={{
      threads: data.conversations, workspace: workspaceIndex, projects, settings: SETTINGS_REGISTRY.filter(item => !item.managed || managed),
      bookmarks: allBookmarks(), activeId, scope,
      hasPrompt: messages.some(m => m.role === 'user'), hasDraft: Boolean(draft.trim()), hasReply: messages.some(m => m.role === 'assistant' && m.status === 'complete'),
      onChatPage: page === 'chat', native: nativeAvailable, connectedAgent: usingExternalHarness, managed: Boolean(managed?.signedIn), threadWindow: Boolean(windowThread),
      generating, anyGenerating, loading, exporting, busy, navigationBusy, globalBusy, planMode,
      projectHasTools: Boolean(scope && projectSettings[scope]?.newThreadTools),
      editorName: preferredExternalEditor?.name, projectPath: activeProject?.path, dark: theme === 'dark', zoom: viewZoom,
    }} actions={{
      togglePlan: () => setPlanMode(!planMode),
      handoff: () => void prepareHandoff(),
      copyPromptLink: () => void import('./lib/promptLink').then(async ({ promptLink }) => {
        await navigator.clipboard.writeText(await promptLink(draftValue.current, projectHome));
        setChatNotice('Copied a link that opens this message in LM Code.');
      }).catch(e => setError(errorMessage(e))),
      reviewLatestTurn: () => void withLatestMessages(latest => {
        const request = [...latest].reverse().find(m => m.role === 'user');
        if (activeId && request) openWorkspaceReview({ conversationId: activeId, turnId: request.id, files: [] });
      }),
      privateValue: () => setPrivateValuesFor(activeId),
      addReference: (id, name) => void addThreadReference(id, name),
      openThread: id => void selectConversation(id),
      openProject: id => void selectProject(id),
      openPage: navigate,
      newThread: () => void newConversation(),
      saveProjectTools: () => {
        if (!scope) return;
        updateProjectSettings(scope, { newThreadTools: { sources: selectedConnectors, tools: selectedTools } });
        if (!loadProjectSettingsMap()[scope]?.newThreadTools) setError('Could not save project tools.');
        else setChatNotice('Saved tools for new threads in this project.');
      },
      resetProjectTools: () => { if (scope) updateProjectSettings(scope, { newThreadTools: null }); },
      duplicateThread: () => void withLatestMessages(latest => {
        const reply = [...latest].reverse().find(m => m.role === 'assistant' && m.status === 'complete');
        if (activeId && reply) void forkConversationAt(activeId, reply.id);
      }),
      openBookmark: sidebarOnHit,
      browseBookmarks: () => setBookmarksOpen(true),
      exportThread: kind => void exportChat(kind),
      moveThread: () => { if (activeId) saveThreadFile(activeId); },
      shareWithGuest: () => setGuestThread(activeId),
      openThreadFile,
      renameThread: () => { if (active) { setTitle(active.title); setRenaming(true); } },
      trashThread: () => void removeConversation(),
      search: searchConversations,
      find: () => { navigate('chat'); setFindRequest(current => current + 1); },
      toggleSidebar: () => setCollapsed(value => !value),
      toggleDetails: () => setThreadDetailsOpen(value => !value),
      openEditor: () => void openExternalWorkspaceRef.current(),
      cloneRepository: () => setCloneUrl(''),
      openMedia: () => { navigate('chat'); setWorkspacePanelRequest(current => ({ kind: 'media', seq: (current?.seq ?? 0) + 1 })); },
      openSideChat: () => { navigate('chat'); setWorkspacePanelRequest(current => ({ kind: 'sidechat', seq: (current?.seq ?? 0) + 1 })); },
      toggleVoice: toggleLiveVoice,
      share: () => { if (active) setSharing({ id: active.id, title: historyTitle(active.title) }); },
      openWindow: () => { if (activeId) void openInWindow(activeId); },
      zoomIn: viewZoom.zoomIn, zoomOut: viewZoom.zoomOut, zoomReset: viewZoom.resetZoom,
      toggleTheme,
    }} /></Suspense>}
    {quitPresses > 0 && <Suspense fallback={null}><QuitHint mode={appSettings().quitKey === 'twice' ? 'twice' : 'hold'} presses={quitPresses}
      onQuit={() => { setQuitPresses(0); void api.quitApp().catch(e => setError(errorMessage(e))); }} onClose={() => setQuitPresses(0)} /></Suspense>}
    {promptAddress !== null && <Suspense fallback={null}><PromptLink key={promptAddress} address={promptAddress} busy={navigationBusy} projects={projects} onClose={() => setPromptAddress(null)}
      onUse={(prompt, projectId) => {
        setPromptAddress(null);
        // A new thread starts empty. What was typed for one before must not get lost.
        const typed = draftId.current === null ? draftValue.current.trim() : '';
        void newConversation(projectId).then(() => changeDraft([typed, prompt].filter(Boolean).join('\n\n')));
      }} /></Suspense>}
    {cloneUrl !== undefined && <Suspense fallback={null}><CloneRepository url={cloneUrl} onClose={() => setCloneUrl(undefined)}
      onCloned={async path => {
        if (!activeId) { await chooseTaskWorkspace(path); navigate('chat'); return; }
        const { project, workspace } = await api.setTaskWorkspace(path, null);
        setWorkspaceIndex(workspace);
        await newConversation(project.id);
      }} /></Suspense>}
    {bookmarksOpen && <Suspense fallback={null}><BookmarksDialog threads={data.conversations} workspace={workspaceIndex}
      blocked={id => (id === activeId ? busy : navigationBusy) ? 'Wait for the current work to finish' : undefined}
      onOpen={sidebarOnHit} onClose={() => setBookmarksOpen(false)} /></Suspense>}



      <div className="workspace-split"><div className="workspace-conversation">
      <header
        className={`conversation-topbar ${panelOccupiesTopRight ? '' : 'has-window-controls'}`}
        aria-label="Thread toolbar"
      >
        <div className="conversation-topbar-left">
          {collapsed && !windowThread && (
            <div className="conversation-topbar-nav">
              {sidebarToggleButton}
              <button
                className="sidebar-brand-btn conversation-brand-btn"
                aria-label="LM Code home"
                title="Home"
                disabled={navigationBusy}
                onClick={() => goHome()}
              >
                <ChatMark />
              </button>
              {historyNavButtons}
              <span className="conversation-topbar-divider" aria-hidden="true" />
            </div>
          )}
          <div className="conversation-topbar-breadcrumb" title={activeProjectName ? `${activeProjectName} / ${topbarThreadLabel}` : topbarThreadLabel}>
            {activeProjectName && (
              <>
                <span className="conversation-topbar-project">{activeProjectName}</span>
                {activeWorktree && <span className="conversation-topbar-worktree" role="img" aria-label={`In the worktree ${activeWorktree}`} title={`Works in the worktree ${activeWorktree}`}><FolderGit2 size={13} aria-hidden="true" /></span>}
                <span className="conversation-topbar-sep" aria-hidden="true">/</span>
              </>
            )}
            {parentThread && (
              <>
                <button type="button" className="conversation-topbar-parent" title="Back to the thread that gave this task" onClick={() => void openFromElsewhere(parentThread)}>
                  {historyTitle(data.conversations.find(item => item.id === parentThread)?.title ?? 'Main thread')}
                </button>
                <span className="conversation-topbar-sep" aria-hidden="true">/</span>
              </>
            )}
            <span className="conversation-topbar-thread">{topbarThreadLabel}</span>
          </div>
        </div>
        <div
          className="titlebar-drag-region conversation-topbar-drag"
          data-tauri-drag-region
          aria-hidden="true"
          onDoubleClick={toggleWindowMaximize}
        />
        <div className="menubar-right-actions conversation-topbar-actions">
          {!viewZoom.isDefaultZoom && (
            <button
              type="button"
              className="menubar-zoom-badge"
              aria-label={`Zoom ${zoomPercent}, reset to 100%`}
              title={withShortcut(`Zoom ${zoomPercent} · Click to reset`, 'zoom.reset', shortcuts)}
              onClick={() => viewZoom.resetZoom()}
            >
              {zoomPercent}
            </button>
          )}
          <span className="menubar-action-slot" ref={setThreadDetailsToggleHost} />
          {!panelOccupiesTopRight && <span className="menubar-action-slot" ref={setWorkspaceToggleHost} />}
        </div>
        {!panelOccupiesTopRight && (
          <span className="conversation-window-controls-slot" ref={setConversationWindowControlsHost} />
        )}
      </header>
      {detailsUsed ? <Suspense fallback={<ThreadDetailsToggle open={threadDetailsOpen} onToggle={handleToggleThreadDetails} host={threadDetailsToggleHost} />}>
      <ThreadDetails
        open={threadDetailsOpen}
        onToggle={handleToggleThreadDetails}
        onClose={handleCloseThreadDetails}
        toggleHost={threadDetailsToggleHost}
        workspacePath={activeProject?.path ?? ''}
        projectName={activeProjectName}
        conversationId={activeId}
        revision={`${projectId}:${activeId}`}
        busy={globalBusy}
        onChooseWorkspace={handleThreadChooseWorkspace}
        onOpenReview={handleOpenReviewPanel}
        onOpenEditor={handleOpenEditorPanel}
        onRunScript={handleRunThreadScript}
        onOpenUrl={openWorkspaceLink}
        onOpenThread={openThreadFromDetails}
        threadTitle={activeId ? historyTitle(active?.title ?? '') : undefined}
        projectPath={projectHome}
        onWorkspaceIndex={setWorkspaceIndex}
        onNewInWorktree={windowThread ? undefined : branch => {
          const thread = activeId, project = openMeta?.projectId;
          if (thread && project) void newConversation(project).then(() => setPlace(draftPlace(project), { mode: 'worktree', join: { thread, branch } }));
        }}
      />
      </Suspense> : <ThreadDetailsToggle open={threadDetailsOpen} onToggle={handleToggleThreadDetails} host={threadDetailsToggleHost} />}
      <WorkspacePanel
        host={workspacePanelHost}
        floatingHost={floatingPreviewHost}
        toggleHost={workspaceToggleHost}
        onTopRightChange={setPanelOccupiesTopRight}
        onWindowControlsHostChange={setWorkspaceWindowControlsHost}
        reviewRequest={reviewRequest}
        panelRequest={workspacePanelRequest}
        onReviewSource={revealReviewSource}
        onChooseWorkspace={handleWorkspaceChoose}
        workspacePath={activeProject?.path ?? ''}
        busy={globalBusy}
        revision={`${projectId}:${activeId}`}
        visible={page === 'chat'}
        onReveal={handleWorkspaceReveal}
        sideChat={sideChatContext}
        onAttachContext={attachContext}
        draftOwner={sessionKey}
        onAttachImage={attachImageToDraft}
        onOpenWorkspaceImage={openWorkspaceImage}
        onFollowUp={handleWorkspaceFollowUp}
      />
      {renaming && (
        <form className="rename-form" onSubmit={event => { event.preventDefault(); void rename(); }}>
          <input autoFocus aria-label="Thread title" maxLength={160} value={title} onChange={event => setTitle(event.target.value)} />
          <button className="icon-button" aria-label="Save title"><Check size={16} /></button>
          <button type="button" className="icon-button" aria-label="Cancel rename" onClick={() => setRenaming(false)}><X size={16} /></button>
        </form>
      )}
      {!nativeAvailable && <div className="preview-banner">Browser preview · Open LM Code on desktop to connect a provider and save threads.</div>}

      {exportedPath && <div className="preview-banner" role="status">Saved thread to {exportedPath}<button className="icon-button" aria-label="Dismiss export confirmation" onClick={() => setExportedPath('')}><X size={16} /></button></div>}

      {recoveryError && <div className="error-banner" role="alert"><span>{recoveryError}</span>
        <button type="button" className="secondary" onClick={retryRecovery}>Retry now</button>
      </div>}
      {error && <div className="error-banner" role="alert"><span>{error}</span><button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><X size={16} /></button></div>}

      <Chat key={newChatKey}

        reasoningMode={data.preferences.reasoningMode}
        projects={projects}
        activeProjectId={scope}
        projectName={activeProjectName}
        projectPath={activeProject?.path}

        quoteDrafts={quoteDrafts}
        onQuoteDraftsChange={setQuoteDrafts}
        attachmentDrafts={attachmentDrafts}
        externalDragActive={nativeDrop.activeZone === 'chat'}

        onAttachmentDraftsChange={handleAttachmentDraftsChange}

        conversationKey={activeId ?? 'new'}
        searchHit={hit?.id}
        sourceToolId={hit?.toolId}
        onSearchHitShown={onSearchHitShown}
        loadNewerMessages={transcript.loadNewer}
        openTranscript={transcript.open}
        findRequest={findRequest}
        loadOlderMessages={transcript.loadEarlier}
        loadingOlderMessages={transcript.pending}
        draftOwner={sessionKey}
        threads={otherThreads}
        modelSources={windowThread ? undefined : modelSources}
        accountRest={accountRest}
        draftProjectId={activeId ? undefined : draftProjectId}
        pendingTurn={savedPending?.conversationId === activeId ? savedPending : null}
        recoveryBusy={sendBlocked}
        onRecoverPending={handleRecoverPending}
        onDiscardPending={handleDiscardPending}

        composerPermissions={composerPermissions}

        contextUsage={usingExternalHarness ? undefined : session.context}

        modelLabel={modelLabel}
        modelSelection={modelSelection}
        modelIdentity={modelIdentity}

        selectionIssue={!usingExternalHarness && Boolean(modelSelection.providerId) && !remoteReady}

        draft={draft}

        onDraftChange={changeDraft}
        onRestoreDraft={handleRestoreDraft}

        messages={messages}

        generating={generating}

        ready={chatReady}

        loading={loading || Boolean(windowThread && !activeId) || (checkingSessions && !recoveryError)}

        disabled={checkingSessions || modelBusy || agent.pending || savingTools || exporting || Boolean(savedPending && savedPending.conversationId === activeId)}

        preset={preset}

        connectorIds={selectedConnectors}

        connectorTools={selectedTools}

        onSend={handleChatSend}
        onSideQuestion={handleSideQuestion}
        onOpenFile={openWorkspaceFile}
        onOpenReview={openWorkspaceReview}
        onForkMessage={nativeAvailable && activeId ? handleForkMessage : undefined}
        forkBusy={forking}
        onContinueFailed={handleContinueFailed}

        followUps={session.followUps}
        onQuotaSnooze={page !== 'chat' ? undefined : async time => {
          if (!activeId) return;
          setWorkspaceIndex(await moveThreads([activeId], { kind: 'snooze', until: time }, { title: historyTitle(active?.title ?? '') }));
          sessions.update(activeId, { error: '', unread: false });
        }}
        liveSteering={!!pendingSends.current.get(sessionKey)?.steerRun}
        onFollowUp={handleFollowUp}
        onSteerQueued={item => handleFollowUp(item.content, true, item)}
        queueWarning={session.queueWarning}
        queueReason={session.queueRestored ? 'Restored after reopening. Review these messages before resuming.'
          : chatError ? 'A response failed. Review the queue before resuming.' : undefined}
        onPauseQueue={handlePauseQueue}
        onChangeQueue={handleChangeQueue}
        onResumeQueue={session.queuePaused || chatError ? handleResumeQueueAction : undefined}
        onCancel={handleCancelGeneration}
        paused={!generating && pausedConversationId === activeId && activeId !== null}
        onResume={handleResume}

        onConfigure={handleConfigureApi}

        planMode={planMode}
        onTogglePlanMode={setPlanMode}

        liveActivity={liveActivity}
        onTyping={prepareAgent}
        agentCommands={agentCommands}

        providers={data.providers}

        onSelectModel={handleSelectModel}

        externalHarnesses={scopedHarnesses}
        externalHarnessConfig={externalHarnessConfig}
        activeHarness={activeHarness}
        activeHarnessModel={activeHarnessModel}
        activeHarnessEffort={activeHarnessEffort}
        preferredModel={data.preferredModel}
        onSelectHarnessSelection={handleSelectHarnessSelection}
        onSetDefaultProvider={handleSetDefaultProvider}
        onToggleFavoriteModel={handleToggleFavoriteModel}
        onRefreshHarnesses={refreshExternalHarnesses}
        refreshingHarnesses={refreshingHarnesses}
        onConfigureHarnesses={handleConfigureHarnesses}
        onConfigureApi={handleConfigureApi}
        onSelectProject={handleSelectProject}
        onChooseProject={handleChooseProject}
        voiceState={voiceState}
        voicePanel={liveVoice && <Suspense fallback={null}><LiveVoice planMode={planMode} sendRef={voiceSend} accounts={scopedHarnesses} active={activeHarness} projectId={scope}
          conversation={async (account) => {
            if (activeId) {
              if(account && account!==activeHarness){
                if(await agent.select({harness:account})===false)throw Error('Could not select this account.');
              } else if(account) await agent.pin(activeId,resolvedExternalModelInfo?.id);
              if(activeIdRef.current!==activeId)throw Error('The active thread changed.');
              return activeId;
            }
            if (account && account !== 'lmcode' && !draftProjectId) throw Error('Add a project folder before starting a voice coding call.');
            const owner = selection.current;
            const conversation = await api.createConversation(draftProjectId, account && account!==activeHarness ? {harness:account} : agent.forNewChat(resolvedExternalModelInfo?.id));
            const id = conversation.id;
            if (draftProjectId) rememberLastProject(draftProjectId);
            if (
              (!account || account === 'lmcode') &&
              !usingExternalHarness &&
              typeof api.saveConversationModel === 'function' &&
              ((conversation.providerId ?? null) !== (modelSelection.providerId ?? null) ||
                (conversation.modelId ?? '') !== (modelSelection.modelId ?? ''))
            ) {
              await api.saveConversationModel(id, modelSelection);
              conversation.providerId = modelSelection.providerId;
              conversation.modelId = modelSelection.modelId || null;
              conversation.providerSelectionRequired = false;
            }
            setData(current => ({ ...current, conversations: [conversation, ...current.conversations] }));
            if (draftProjectId) {
              setWorkspaceIndex(await api.saveTaskMeta(id, { projectId: draftProjectId, archived: false, pinned: false }));
            }
            if (owner !== selection.current || activeIdRef.current) throw Error('The active thread changed.');
            sessions.move(sessionKey, id);
            moveNewDraft(id);
            draftId.current = activeIdRef.current = id;
            setProjectId(draftProjectId);
            setVoiceOwner(id);
            setActiveId(id);
            return id;
          }}
          refresh={() => {
            const id = activeIdRef.current;
            if (id) void api.messages(id).then(saved => {
              if (activeIdRef.current === id && !sessions.get(id).generating) setMessages(saved);
            }).catch(e => setError(errorMessage(e)));
          }}
          close={() => setVoiceOwner(null)}
        /></Suspense>}
        voiceActive={liveVoice}
        onLiveVoice={nativeAvailable && !windowThread ? handleOpenLiveVoice : undefined}
        onToggleVoice={nativeAvailable && !windowThread ? toggleLiveVoice : undefined}

        chatError={chatError}

        chatNotice={chatNotice}

        onDismissError={handleDismissChatError}

      />

      <div className="floating-preview-host" ref={setFloatingPreviewHost} />
      </div><div className="workspace-panel-host" ref={setWorkspacePanelHost} /></div>
    </main>

    {activeWindowControlsHost && createPortal(
      <WindowControls onError={setError} showDragRegion={false} />,
      activeWindowControlsHost,
    )}

    {page !== 'chat' && (
      <Suspense fallback={null}>
        <SettingsModal
          page={page}
          onPage={navigate}
          onClose={() => navigate('chat')}
        >
          <Suspense fallback={<p role="status">Opening settings…</p>}>{settingsPage}</Suspense>
        </SettingsModal>
      </Suspense>
    )}

    {managed && <Suspense fallback={null}><ManagedHost onOpen={navigate} /></Suspense>}
    {guestThread && <Suspense fallback={null}><GuestDialog thread={guestThread} title={historyTitle(data.conversations.find(item => item.id === guestThread)?.title ?? '')} onClose={() => setGuestThread(null)} /></Suspense>}
    {threadFile && <Suspense fallback={null}><ThreadFileDialog task={threadFile} projects={projects} activeProjectId={scope} onClose={() => setThreadFile(null)}
      onSaved={path => setExportedPath(path)}
      onOpened={(id, warning) => void openFromElsewhere(id).then(() => { if (warning) sessions.update(id, { notice: warning }); }, e => setError(errorMessage(e)))} /></Suspense>}
    {sharing && <Suspense fallback={null}><ShareDialog conversationId={sharing.id} title={sharing.title} onClose={() => setSharing(null)} onShared={setChatNotice} /></Suspense>}

    {sidebarPreviewImage && (
      <Suspense fallback={null}><ImagePreviewDialog
        open={true}
        src={sidebarPreviewImage.src}
        alt={sidebarPreviewImage.alt}
        onClose={() => setSidebarPreviewImage(null)}
      /></Suspense>
    )}

  </div></SidebarRouterProvider>;

}
