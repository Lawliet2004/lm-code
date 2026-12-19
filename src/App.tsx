import { toolOperationId } from './lib/toolActivity';
import { toolOutput } from './lib/toolOutput';
import { publishTurnItem } from './lib/turnItems';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { mergeAccounts, useProviderHub } from './hooks/useProviderHub';
import { useAgentSelection } from './hooks/useAgentSelection';
import { useSessionRuns } from './hooks/useSessionRuns';
import { useZoom } from './hooks/useZoom';
import { useNativeFileDrop, type ResolvedDropTarget } from './hooks/useNativeFileDrop';
import { formatZoomPercent } from './lib/zoom';
import { Check, X, ArrowLeft, ArrowRight } from 'lucide-react';

import { confirm, open, save } from '@tauri-apps/plugin-dialog';

import { api, errorMessage, nativeAvailable } from './lib/api';

import { defaultRuntimeConfig, type Bootstrap, type Message, type PendingTurn, type ToolApproval, type ToolSelection, type AccessMode, type ModelSelection, type RememberedTools, type FavoriteModel, type HarnessApprovalMode, type HarnessReasoningEffort, type HarnessSelectionChange, type VoiceStateSnapshot } from './lib/types';
import { formatHarnessName, resolveActiveModelInfo } from './components/HarnessModelPicker';
import { buildUpdatedDefaultConfig, snapshotToLegacyState } from './lib/providerHub';

import { Sidebar, historyTitle, type Page } from './components/Sidebar';
import { ChatMark } from './components/ChatMark';

import { composeMessage, droppedItemToAttachment, readAttachment, type Attachment } from './lib/attachments';
import { deliverToDropTarget } from './lib/dropTargets';

import { Chat } from './components/Chat';

import { ApprovalDialog, PermissionSelector } from './components/ToolControls';

import { WindowControls } from './components/WindowControls';
import { WorkspacePanel, type WorkspacePanelRequest } from './components/WorkspacePanel';
import { ImagePreviewDialog } from './components/ImageLightbox';
import { SidebarRouterProvider, type SidebarDocumentPayload, type SidebarOpenLinkOptions, type SidebarRouter } from './lib/sidebarContext';
import { ThreadDetails } from './components/ThreadDetails';
import { TabDock } from './components/TabDock';
import { SettingsModal } from './components/SettingsModal';
import { SettingsRouter } from './settings/SettingsRouter';
import { SETTINGS_REGISTRY } from './settings/registry';
import { useAppearance } from './lib/useAppearance';

const CommandPalette = lazy(() => import('./components/CommandPalette').then(m => ({ default: m.CommandPalette })));
const LiveVoice = lazy(() => import('./components/LiveVoice').then(m => ({ default: m.LiveVoice })));

import type { WorkspaceIndex } from './lib/types';

import { allProjects, conversationProjectId, findProject } from './lib/projects';
import { loadPreferredEditorId, resolvePrimaryEditor, useDetectedEditors } from './lib/editors';
import { remoteModelReady } from './lib/providers';

import './styles.css';

import './workspace.css';
import './desktop.css';
import './appearance.css';
import './responses.css';
import './transcript.css';
import './sessions.css';
import './voice-harnesses.css';
import './home-composer.css';

import { loadDraft, saveDraft, moveNewDraft } from './lib/drafts';



const initialData: Bootstrap = {

  conversations: [], config: defaultRuntimeConfig,

  preferences: { runtimePath: '', modelPath: '', projectorPath: '', temperature: 1, topP: 0.95, maxTokens: 2048, generativeUi: false, systemPrompt: 'You are a helpful local assistant. Be clear and accurate. If you do not know something, say so.' },

  runtime: { phase: 'stopped', message: 'No model loaded', modelPath: null },

  rememberedTools: { sources: [], tools: [] },

  providers: [], preferredModel: { providerId: null, modelId: '' },

};

function normalizeBootstrap(value: Bootstrap): Bootstrap {

  return { ...value, providers: value.providers ?? [], preferredModel: value.preferredModel ?? { providerId: null, modelId: '' }, rememberedTools: value.rememberedTools ?? { sources: [], tools: [] } };

}

function restoreRememberedSources(sources: string[], hasWorkspace: boolean) {
  return hasWorkspace ? [...sources] : sources.filter(source => source !== '__workspace' && source !== '__execution');
}

function sourcesForNewConversation(sources: string[], hasWorkspace: boolean) {

  return hasWorkspace ? [...new Set([...sources, '__workspace', '__execution'])] : sources.filter(source => source !== '__workspace' && source !== '__execution');

}

function automaticPromptTitle(prompt: string): string {
  return Array.from(prompt.trim()).slice(0, 64).join('');
}



export default function App() {

  const [workspacePanelHost, setWorkspacePanelHost] = useState<HTMLDivElement | null>(null);
  const [floatingPreviewHost, setFloatingPreviewHost] = useState<HTMLDivElement | null>(null);
  const [workspaceToggleHost, setWorkspaceToggleHost] = useState<HTMLElement | null>(null);
  const [threadDetailsToggleHost, setThreadDetailsToggleHost] = useState<HTMLElement | null>(null);
  const [panelOccupiesTopRight, setPanelOccupiesTopRight] = useState(false);
  const [conversationWindowControlsHost, setConversationWindowControlsHost] = useState<HTMLElement | null>(null);
  const [workspaceWindowControlsHost, setWorkspaceWindowControlsHost] = useState<HTMLElement | null>(null);
  const [threadDetailsOpen, setThreadDetailsOpen] = useState(false);
  const { primaryEditor: preferredExternalEditor, refresh: refreshExternalEditors } = useDetectedEditors(nativeAvailable);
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

  function touchWorkspaceProject(index: WorkspaceIndex, id: string | null | undefined): WorkspaceIndex {
    if (!id || !findProject(index, id)) return index;
    const prevMax = Object.values(index.projectUsedAt ?? {}).reduce((max, t) => Math.max(max, t), 0);
    const nextTime = Math.max(Date.now(), prevMax + 1);
    return {
      ...index,
      lastProjectId: id,
      projectUsedAt: { ...(index.projectUsedAt ?? {}), [id]: nextTime },
    };
  }

  function resolveDefaultProjectId(index: WorkspaceIndex, preferredIds: (string | null | undefined)[] = []): string | null {
    for (const candidate of [...preferredIds, lastUsedProjectIdRef.current, index.lastProjectId]) {
      if (candidate && findProject(index, candidate)) return candidate;
    }
    return allProjects(index)[0]?.id ?? null;
  }

  const [navigation, setNavigation] = useState<{ ids: string[]; cursor: number }>({ ids: [], cursor: -1 });

  const [hitId, setHitId] = useState<string | null>(null);

  useEffect(() => {
    if (!nativeAvailable || !api.workspaceIndex) return;
    let disposed = false;
    void (async () => {
      try {
        const index = await api.workspaceIndex();
        if (disposed) return;
        let currentWorkspacePath: string | null = null;
        if ((!index.lastProjectId || !findProject(index, index.lastProjectId)) && typeof api.getWorkspace === 'function') {
          currentWorkspacePath = await api.getWorkspace().then(w => w.path).catch(() => null);
          if (disposed) return;
        }
        const pathMatchedProject = currentWorkspacePath
          ? index.projects.find(p => p.path === currentWorkspacePath)?.id ?? null
          : null;
        const restoredProjectId = (index.lastProjectId && findProject(index, index.lastProjectId)?.id)
          ?? pathMatchedProject
          ?? allProjects(index)[0]?.id
          ?? null;
        setWorkspaceIndex(index);
        if (restoredProjectId) {
          rememberLastProject(restoredProjectId);
          if (selection.current === 0 && !projectClearedRef.current && projectIdRef.current === null && activeIdRef.current === null) {
            setProjectId(restoredProjectId);
            setSelectedConnectors(restoreRememberedSources(rememberedTools.current.sources, true));
            const restoredFolder = findProject(index, restoredProjectId);
            if (index.lastProjectId && restoredFolder && typeof api.getWorkspace === 'function') {
              const ws = await api.getWorkspace().catch(() => null);
              if (!disposed && ws && ws.path !== restoredFolder.path && selection.current === 0 && !projectClearedRef.current && activeIdRef.current === null) {
                await syncNavigationWorkspace(restoredFolder.path, selection.current);
              }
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
        const updatedIndex = await api.saveTaskMeta(conversationId, { ...(workspaceIndex.tasks[conversationId] ?? { archived: false, pinned: false }), projectId: target });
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

  const [attachmentDrafts, setAttachmentDrafts] = useState<Record<string, Attachment[]>>({});

  const draftId = useRef<string | null>(null);

  const draftValue = useRef(loadDraft(null));
  const draftRevision = useRef(0);

  const [draft, setDraft] = useState(draftValue.current);

  function changeDraft(value: string | ((previous: string) => string)) {

    const next = typeof value === 'function' ? value(draftValue.current) : value;
    draftRevision.current++;

    draftValue.current = next; setDraft(next);

    try { saveDraft(draftId.current, next); } catch (e) { setError(errorMessage(e)); }

  }

  function switchDraft(id: string | null) {

    draftRevision.current++;
    draftId.current = id; draftValue.current = loadDraft(id); setDraft(draftValue.current);

  }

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
  const sessions = useSessionRuns();
  const session = sessions.get(sessionKey);
  const { generating, activity: liveActivity, error: chatError, notice: chatNotice, planMode } = session;
  const setChatError = (error: string) => sessions.update(sessionKey, { error });
  const setChatNotice = (notice: string) => sessions.update(sessionKey, { notice });
  const setPlanMode = (planMode: boolean) => sessions.update(sessionKey, { planMode });
  const approvalOrder = useRef<string[]>([]);
  const approvalEntries = useMemo(
    () => Object.entries(sessions.runs).flatMap(([id, run]) => run.approvals.map(request => ({ id, request }))),
    [sessions.runs],
  );
  const visibleApprovals = approvalEntries.filter(entry => entry.id === sessionKey);
  const approvalEntry = visibleApprovals.find(entry => entry.request.id === approvalOrder.current[0]) ?? visibleApprovals[0];
  const approval = approvalEntry?.request;
  const [reviewRequest, setReviewRequest] = useState(0);


  const [loading, setLoading] = useState(nativeAvailable);

  useEffect(() => {

    if (loading || !hitId) return;

    const element = document.querySelector(`[data-message-id="${CSS.escape(hitId)}"]`);

    if (element) { element.scrollIntoView({ block: 'center' }); element.classList.add('search-highlight'); setHitId(null); }

  }, [messages, loading, hitId]);

  const [pausedConversationId, setPausedConversationId] = useState<string | null>(null);
  const [savedPending, setSavedPending] = useState<PendingTurn | null>(null);
  const pendingSends = useRef(new Map<string, { cancelled: boolean; backendStarted: boolean }>());
  const recoveredRuns = useRef(new Map<string, string>());
  const [checkingSessions, setCheckingSessions] = useState(nativeAvailable && typeof api.listActiveRuns === 'function');

  // A reloaded webview no longer owns the original IPC channel. Discover
  // backend-owned turns and refresh their persisted text and pending prompts;
  // a local sender remains the sole owner of its own stream callbacks.
  useEffect(() => {
    if (!nativeAvailable || !api.listActiveRuns) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const recoveryNotice = 'Reconnected to a running response. Saved output updates shortly.';
    const bounded = async <T,>(request: Promise<T>): Promise<T> => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([request, new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('The request timed out.')), 5000);
        })]);
      } finally { if (timeout) clearTimeout(timeout); }
    };
    const poll = async () => {
      try {
        const snapshots = await bounded(api.listActiveRuns());
        if (disposed) return;
        setError(current => current.startsWith('Could not check running responses:') ? '' : current);
        const active = new Map(snapshots.map(snapshot => [snapshot.conversationId, snapshot]));
        await Promise.all(snapshots.map(async snapshot => {
          const id = snapshot.conversationId;
          if (pendingSends.current.has(id)) return;
          recoveredRuns.current.set(id, snapshot.instanceId);
          sessions.update(id, { generating: true, approvals: snapshot.approvals,
            activity: { state: snapshot.phase === 'queued' ? 'queued' : snapshot.state ?? undefined,
              activity: snapshot.cancellationRequested ? 'Stopping response…' : snapshot.activity ?? (snapshot.phase === 'queued' ? 'Waiting for a response slot…' : 'Response running…') },
            notice: recoveryNotice });
          try {
            const saved = await bounded(api.messages(id));
            if (disposed || pendingSends.current.has(id) || recoveredRuns.current.get(id) !== snapshot.instanceId) return;
            sessions.update(id, { messages: saved, error: '' });
            if (activeIdRef.current === id) setMessages(saved);
          } catch (e) {
            if (!disposed && recoveredRuns.current.get(id) === snapshot.instanceId) sessions.update(id, { error: `Could not refresh this response: ${errorMessage(e)}` });
          }
        }));
        if (!disposed) setCheckingSessions(false);
        await Promise.all([...recoveredRuns.current].map(async ([id, instance]) => {
          if (active.has(id) || pendingSends.current.has(id)) return;
          try {
            const saved = await bounded(api.messages(id));
            if (disposed || pendingSends.current.has(id) || recoveredRuns.current.get(id) !== instance) return;
            recoveredRuns.current.delete(id);
            sessions.update(id, run => ({ ...run, messages: saved, generating: false, approvals: [], activity: null,
              notice: run.notice === recoveryNotice ? '' : run.notice, error: '', unread: activeIdRef.current !== id }));
            if (activeIdRef.current === id) setMessages(saved);
            if (api.getPendingTurn) {
              const pending = await bounded(api.getPendingTurn(id));
              if (!disposed && !pendingSends.current.has(id)) setData(current => ({ ...current, pendingConversationIds: pending
                ? [...new Set([...(current.pendingConversationIds ?? []), id])]
                : (current.pendingConversationIds ?? []).filter(value => value !== id) }));
            }
          } catch (e) {
            if (!disposed) sessions.update(id, { error: `Could not refresh this response: ${errorMessage(e)}` });
          }
        }));
      } catch (e) {
        if (!disposed) {
          setError(`Could not check running responses: ${errorMessage(e)}`);
          for (const id of recoveredRuns.current.keys()) sessions.update(id, { error: `Could not reconnect to this response: ${errorMessage(e)}` });
        }
      } finally {
        if (!disposed) timer = setTimeout(() => void poll(), recoveredRuns.current.size ? 750 : 5000);
      }
    };
    void poll();
    return () => { disposed = true; if (timer) clearTimeout(timer); };
  }, []);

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

  const [exporting, setExporting] = useState(false);

  const [exportedPath, setExportedPath] = useState('');

  const [preset, setPreset] = useState<string>('standard');

  const toolSave = useRef(false);

  const [error, setError] = useState('');

  const [paletteOpen, setPaletteOpen] = useState(false);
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

  const appearance = useAppearance();
  const { theme } = appearance;
  const toggleTheme = () => appearance.update({ theme: theme === 'dark' ? 'light' : 'dark' });
  const viewZoom = useZoom({ nativeAvailable });
  const zoomPercent = formatZoomPercent(viewZoom.zoom);

  const selection = useRef(0);
  const attemptedTitleSelects = useRef(new Set<string>());
  function requestGeneratedTitle(conversationId: string, expectedTitle: string) {
    if (typeof api.generateConversationTitle !== 'function') return;
    void api.generateConversationTitle(conversationId, expectedTitle).then(generatedTitle => {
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

  const busy = generating || modelBusy || loading || checkingSessions || savingTools || exporting;
  const anyGenerating = Object.values(sessions.runs).some(run => run.generating);
  const runningConversations = Object.entries(sessions.runs).filter(([, run]) => run.generating)
    .map(([id]) => data.conversations.find(item => item.id === id)?.title ?? 'New conversation');
  const navigationBusy = modelBusy || savingTools || exporting;
  const globalBusy = anyGenerating || modelBusy || loading || checkingSessions || savingTools || exporting;

  const hub = useProviderHub();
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
  const agent = useAgentSelection(activeId, sessionKey, externalHarnessConfig, setError);
  const activeHarness = agent.harness;
  const usingExternalHarness = activeHarness !== 'lmcode';
  const activeHarnessModel = agent.model;
  const activeHarnessEffort = agent.reasoningEffort;
  const activeHarnessApprovalMode = usingExternalHarness ? agent.approvalMode : null;
  const scope = activeId ? projectId : draftProjectId;
  const overrides = scope ? externalHarnessConfig?.projectOverrides?.[scope] : undefined;
  const scopedHarnesses = useMemo(() => externalHarnesses.map(status => {
    const enabled = overrides?.[status.id] ?? status.enabled;
    return { ...status, enabled, connected: enabled && status.connected };
  }), [externalHarnesses, overrides]);
  async function selectHarnessSelection(change: HarnessSelectionChange) {
    setError('');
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
  const [voiceState, setVoiceState] = useState<VoiceStateSnapshot | null>(null);

  useEffect(() => {
    if (!nativeAvailable) return;
    let disposed = false;
    const cleanups: Array<() => void> = [];

    if (typeof api.voiceAgentGetState === 'function') {
      void api.voiceAgentGetState()
        .then(state => { if (!disposed) setVoiceState(state); })
        .catch(() => {});
    }
    if (typeof api.onVoiceState === 'function') {
      void api.onVoiceState(next => { if (!disposed) setVoiceState(next); })
        .then(stop => { if (disposed) stop(); else cleanups.push(stop); })
        .catch(() => {});
    }
    if (typeof api.onVoiceAgentUpdated === 'function') {
      void api.onVoiceAgentUpdated(update => {
        if (disposed) return;
        if (typeof api.bootstrap === 'function') {
          void api.bootstrap()
            .then(next => { if (!disposed) setData(normalizeBootstrap(next)); })
            .catch(() => {});
        }
        if (typeof api.workspaceIndex === 'function') {
          void api.workspaceIndex()
            .then(idx => { if (!disposed) setWorkspaceIndex(idx); })
            .catch(() => {});
        }
        if (update.conversationId && activeIdRef.current === update.conversationId && typeof api.messages === 'function') {
          void api.messages(update.conversationId)
            .then(saved => {
              if (!disposed && activeIdRef.current === update.conversationId) {
                setMessages(saved);
              }
            })
            .catch(() => {});
        }
      })
        .then(stop => { if (disposed) stop(); else cleanups.push(stop); })
        .catch(() => {});
    }
    if (typeof api.onOpenConversation === 'function') {
      void api.onOpenConversation(conversationId => {
        if (disposed) return;
        if (typeof api.bootstrap === 'function') {
          void api.bootstrap()
            .then(next => { if (!disposed) setData(normalizeBootstrap(next)); })
            .catch(() => {});
        }
        navigate('chat');
        void selectConversation(conversationId);
      })
        .then(stop => { if (disposed) stop(); else cleanups.push(stop); })
        .catch(() => {});
    }
    if (typeof api.onOpenSettings === 'function') {
      void api.onOpenSettings(targetPage => {
        if (!disposed && targetPage === 'voice-agent') {
          navigate('voice-agent');
        }
      })
        .then(stop => { if (disposed) stop(); else cleanups.push(stop); })
        .catch(() => {});
    }

    return () => {
      disposed = true;
      for (const stop of cleanups) stop();
    };
  }, [nativeAvailable]);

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
  function toggleLiveVoice() {
    if (!nativeAvailable) return;
    if (page !== 'chat') navigate('chat');
    setVoiceOwner(current => (current === sessionKey ? null : sessionKey));
  }

  const modelSelection: ModelSelection = sessionBuiltInModel ?? data.preferredModel;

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

  const activeAccount = scopedHarnesses.find(h => h.id === activeHarness);
  const chatReady = !agent.pending && !agent.readFailed && (!nativeAvailable || Boolean(snapshot && (!refreshingHarnesses || snapshot.checkedAt || usingExternalHarness))) && (usingExternalHarness
    ? nativeAvailable && activeAccount?.connected === true && !!resolvedExternalModelInfo
    : modelSelection.providerId ? remoteReady && !active?.providerSelectionRequired : nativeAvailable && data.runtime.phase === 'ready');

  const modelLabel = usingExternalHarness
    ? externalHarnessModelDisplay
      ? `${externalHarnessName} · ${externalHarnessModelDisplay}`
      : externalHarnessName
    : modelSelection.providerId ? selectedProvider ? `${selectedProvider.name} · ${modelSelection.modelId || 'Choose a model'}` : 'Provider deleted · choose another' : data.runtime.phase === 'ready' ? `Local · ${data.runtime.modelPath?.split(/[\\/]/).pop() || 'llama.cpp'}` : 'Local model';

  function navigate(nextPage: Page) {

    setError('');

    if (nextPage !== 'harnesses') setAccountSettings(undefined);
    setPage(nextPage);

    // The sidebar is an overlay on narrow windows — fold it away on navigation.
    if (window.innerWidth <= 760) setCollapsed(true);

  }

  function searchConversations() {
    setPage('chat');
    setCollapsed(false);
    setTimeout(() => window.dispatchEvent(new Event('lmcode-search')), 0);
  }

  function goHome() {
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

    const version = ++selection.current;
    setLoading(false);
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
    setAttachmentDrafts(current => {
      const next = { ...current };
      delete next[oldDraftKey];
      return next;
    });
    try { saveDraft(null, ''); } catch (e) { setError(errorMessage(e)); }
    switchDraft(null);

    setAccessMode(rememberedTools.current.accessMode ?? 'fullAccess');



    setPreset('standard');

    setSelectedConnectors(sourcesForNewConversation(rememberedTools.current.sources, Boolean(resolvedFolder?.path)));
    setSelectedTools(rememberedTools.current.tools);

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

        ? `Your tools are saved for this conversation, but remembering them for new chats failed: ${errorMessage(e)}`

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

      if (usingExternalHarness && await agent.select({ harness: 'lmcode' }) === false) {
        throw new Error('Could not switch this chat to the built-in runtime.');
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

    const closeMenus = (event: MouseEvent | KeyboardEvent) => {

      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;

      document.querySelectorAll<HTMLDetailsElement>('.app-menu[open]').forEach(menu => {

        if (event instanceof KeyboardEvent || !menu.contains(event.target as Node)) {

          menu.open = false;

          if (event instanceof KeyboardEvent) menu.querySelector<HTMLElement>('summary')?.focus();

        }

      });

    };

    document.addEventListener('click', closeMenus);

    document.addEventListener('keydown', closeMenus);

    return () => { document.removeEventListener('click', closeMenus); document.removeEventListener('keydown', closeMenus); };

  }, []);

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

  useEffect(() => {

    function keydown(event: KeyboardEvent) {
      const inTerminal = event.target instanceof Element && Boolean(event.target.closest('.terminal-host'));
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'p') {
        event.preventDefault(); setPaletteOpen(true); return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key === ',') {
        event.preventDefault(); navigate('general'); return;
      }

      if (event.altKey && event.shiftKey && event.key.toLowerCase() === 'v') {
        event.preventDefault();
        toggleLiveVoice();
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        setThreadDetailsOpen(value => !value);
        return;
      }

      if (inTerminal) return;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {

        event.preventDefault(); searchConversations();

      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {

        event.preventDefault(); if (!navigationBusy) newConversation();

      }

      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        setCollapsed(value => !value);
      }

      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        void openExternalWorkspaceRef.current();
      }

    }

    window.addEventListener('keydown', keydown); return () => window.removeEventListener('keydown', keydown);

  }, [busy, navigationBusy, page, collapsed, projectId, workspaceIndex, sessionKey]);

  // Notify when a background run finishes or requests approval while unfocused
  const prevRunNotice = useRef<Record<string, { generating: boolean; approvals: number }>>({});
  useEffect(() => {
    const prev = prevRunNotice.current;
    const next: Record<string, { generating: boolean; approvals: number }> = {};
    const notifyUser = (titleText: string, bodyText: string) => {
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          new Notification(titleText, { body: bodyText });
        }
      } catch { /* Notification API unavailable in this environment. */ }
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx && !document.hidden) return;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = 660;
          gain.gain.setValueAtTime(0.04, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.onended = () => { void ctx.close().catch(() => {}); };
          osc.start();
          osc.stop(ctx.currentTime + 0.16);
        }
      } catch { /* Web Audio unavailable or blocked. */ }
    };
    for (const [id, run] of Object.entries(sessions.runs)) {
      const prior = prev[id];
      const approvalCount = run.approvals.length;
      const finishedInBackground = prior ? (prior.generating && !run.generating && !run.error) : false;
      const needsApproval = prior ? approvalCount > prior.approvals : false;
      if ((finishedInBackground || needsApproval) && (document.hidden || id !== activeIdRef.current)) {
        const convTitle = data.conversations.find(c => c.id === id)?.title ?? 'LM Code';
        if (finishedInBackground) notifyUser('Response ready', convTitle);
        else if (needsApproval) notifyUser('Approval needed', convTitle);
      }
      next[id] = { generating: run.generating, approvals: approvalCount };
    }
    prevRunNotice.current = next;
  }, [sessions.runs, data.conversations]);

  async function selectConversation(id: string, fromHistory = false, historyCursor?: number, workspaceOverride?: WorkspaceIndex) {

    if (navigationBusy || toolSave.current) return;

    setChatNotice('');

    const version = ++selection.current;

    switchDraft(id);

    navigate('chat'); activeIdRef.current = id; setActiveId(id); sessions.update(id, { unread: false }); setLoading(true); setError(''); setRenaming(false);

    setMessages([]); setSelectedConnectors([]); setSelectedTools([]); setAccessMode('ask'); setPreset('standard');

    try {

      const effectiveWorkspace = workspaceOverride ?? workspaceIndex;
      const nextProject = conversationProjectId(effectiveWorkspace, id);

      await syncNavigationWorkspace(findProject(effectiveWorkspace, nextProject)?.path ?? '', version);
      if (version !== selection.current) return;

      if (nextProject) {
        setProjectCleared(false);
        rememberLastProject(nextProject);
        setWorkspaceIndex(current => touchWorkspaceProject(current, nextProject));
      }
      setProjectId(nextProject);

      const [next, tools, conversationPreset] = await Promise.all([

        api.messages(id),

        api.conversationTools(id),

        api.getPreset ? api.getPreset(id).catch(() => null) : Promise.resolve(null),

      ]);

      if (version === selection.current) {

        if (fromHistory && historyCursor !== undefined) {
          setNavigation(n => ({ ...n, cursor: historyCursor }));
        } else if (!fromHistory) {
          setNavigation(n => ({ ids: [...n.ids.slice(0, n.cursor + 1), id], cursor: n.cursor + 1 }));
        }

        setMessages(sessions.get(id).generating ? sessions.get(id).messages : next);

        setSelectedConnectors(tools.sources);

        setSelectedTools(tools.tools);

        setAccessMode(tools.accessMode || 'ask');

        if (conversationPreset?.id) setPreset(conversationPreset.id);

        const selectedConversation = data.conversations.find(item => item.id === id);
        const firstUserPrompt = next.find(message => message.role === 'user')?.content;
        if (
          selectedConversation &&
          firstUserPrompt &&
          !sessions.get(id).generating &&
          (!usingExternalHarness || Boolean(modelSelection.providerId || selectedConversation.providerId))
        ) {
          const promptTitle = automaticPromptTitle(firstUserPrompt);
          if (selectedConversation.title === 'New conversation' || selectedConversation.title === promptTitle) {
            const attemptKey = `${id}\0${selectedConversation.title}`;
            if (!attemptedTitleSelects.current.has(attemptKey)) {
              attemptedTitleSelects.current.add(attemptKey);
              requestGeneratedTitle(id, selectedConversation.title);
            }
          }
        }

      }

    }

    catch (e) { if (version === selection.current) { setError(errorMessage(e)); activeIdRef.current = null; setActiveId(null); switchDraft(null); setSelectedConnectors(sourcesForNewConversation(rememberedTools.current.sources, false)); setSelectedTools(rememberedTools.current.tools); setAccessMode(rememberedTools.current.accessMode ?? 'fullAccess'); } }

    finally { if (version === selection.current) setLoading(false); }

  }

  async function send(content: string, recoveryId?: string, resumeFailedMessageId?: string, resumeTaskId?: string, planModeOverride?: boolean) {

    if (agent.readFailed) throw new Error('Select an account for this conversation before sending.');
    if (usingExternalHarness && !resolvedExternalModelInfo) throw new Error('Select an available model for this account before sending.');
    if (agent.pending || busy || toolSave.current || pendingSends.current.has(sessionKey)) throw new Error('Wait for the active operation before sending a message.');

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

    // Project folder is optional: general chats work without a folder; coding tools activate when a folder is selected.
    const folderId = id ? projectId : draftProjectId;

    const request = { cancelled: false, backendStarted: false };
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

    const previousIds = new Set(messages.map(message => message.id));
    const firstPrompt = messages.find(message => message.role === 'user')?.content ?? content.trim();
    const promptTitle = automaticPromptTitle(firstPrompt);
    const existingTitle = id ? data.conversations.find(conversation => conversation.id === id)?.title : null;
    const expectedTitle = existingTitle && existingTitle !== 'New conversation' ? promptTitle : 'New conversation';
    const canGenerateTitle = !usingExternalHarness || Boolean(modelSelection.providerId || active?.providerId);
    const shouldGenerateTitle = !recoveryId && canGenerateTitle &&
      (!existingTitle || existingTitle === 'New conversation' || existingTitle === promptTitle);

    try {

      if (!id) {

        completionRefresh.current++;
        const conversation = await api.createConversation(folderId ?? undefined, agent.forNewChat(resolvedExternalModelInfo?.id)); id = conversation.id;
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
        setWorkspaceIndex(touchWorkspaceProject(await api.saveTaskMeta(id, { projectId: folderId, archived: false, pinned: false }), folderId));
        ensurePending();

        // Persist the profile picked for this new chat before the turn is

        // assembled, so the backend renders the same payload the user chose.

        if (preset !== 'standard' && api.setPreset) {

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
      await api.saveConversationTools(id, { sources: selectedConnectors, tools: selectedTools, accessMode });
      ensurePending();

      const conversationId = id;

      if (!resumeFailedMessageId) setMessages(current => [...current, { id: 'pending-user', conversationId, role: 'user', content, reasoning: '', status: 'complete', createdAt: Date.now() }]);

      request.backendStarted = true;
      // Leading-edge + trailing-edge rAF throttle: flush the first chunk
      // immediately (0 ms TTFT), and coalesce dense bursts to <= 1 commit/frame.
      const pendingDeltas = new Map<string, { content: string; reasoning: string }>();
      let deltaFrame: number | null = null;
      let lastDeltaFlush = 0;
      const flushPendingDeltas = () => {
        if (deltaFrame !== null) {
          cancelAnimationFrame(deltaFrame);
          deltaFrame = null;
        }
        if (pendingDeltas.size === 0) return;
        lastDeltaFlush = performance.now();
        const batch = Array.from(pendingDeltas.entries());
        pendingDeltas.clear();
        setMessages(current => {
          let next = current;
          let changed = false;
          for (const [messageId, delta] of batch) {
            const idx = next.findIndex(message => message.id === messageId);
            if (idx >= 0) {
              if (!changed) { next = next.slice(); changed = true; }
              const message = next[idx];
              next[idx] = { ...message, content: message.content + delta.content, reasoning: message.reasoning + delta.reasoning };
            } else if (delta.content || delta.reasoning) {
              if (!changed) { next = next.slice(); changed = true; }
              next.push({ id: messageId, conversationId, role: 'assistant', content: delta.content, reasoning: delta.reasoning, status: 'streaming', createdAt: Date.now() });
            }
          }
          return next;
        });
      };
      try {
      await api.sendMessage(conversationId, content, event => {
        if (pendingSends.current.get(conversationId) !== request) return;
        if (request.cancelled && !retriedEarlyStop) {
          retriedEarlyStop = true;
          void api.cancelGeneration(conversationId).catch(() => {});
        }
        if (event.item) { publishTurnItem(event.item); return; }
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

          setLiveActivity({ state: event.state, activity: event.activity });

        }

        if (event.toolStream) {

          const stream = event.toolStream;

          const toolMsgId = toolOperationId(stream.toolCallId, event.runId, event.stepId);
          streamedTools.add(toolMsgId);

          if (stream.type === 'started') {
            flushPendingDeltas();
            setMessages(current => {

              if (current.some(m => m.id === toolMsgId)) return current;

              return [

                ...current,

                {

                  id: toolMsgId,

                  conversationId,

                  role: 'tool',

                  content: JSON.stringify({

                    request: {
                      callId: stream.toolCallId,
                      runId: event.runId,
                      stepId: event.stepId,
                      name: stream.toolName,

                      arguments: {
                        ...stream.arguments,
                        ...(stream.command != null && { command: stream.command }),
                        ...(stream.language != null && { language: stream.language }),
                        ...(stream.cwd != null && { cwd: stream.cwd }),
                      },

                      decision: 'allowed',

                    },

                    result: {

                      stdout: '',

                      stderr: '',

                      exitCode: null,

                    },

                  }),

                  reasoning: '',

                  status: 'streaming',

                  createdAt: Date.now(),

                },

              ];

            });

            return;

          }

          if (stream.type === 'outputChunk') {
            toolOutput.append(conversationId, toolMsgId, stream.stream === 'stderr' ? 'stderr' : 'stdout', stream.chunk ?? '');
            return;
          }

          if (stream.type === 'finished') {
            flushPendingDeltas();
            const output = toolOutput.read(conversationId, toolMsgId);

            setMessages(current =>

              current.map(m => {

                if (m.id !== toolMsgId) return m;

                let record: Record<string, unknown> = {};

                try { record = JSON.parse(m.content); } catch { /* ignore */ }

                const res = (record.result && typeof record.result === 'object' && !Array.isArray(record.result))

                  ? { ...(record.result as Record<string, unknown>) }

                  : {};

                res.stdout = output.stdout;
                res.stderr = output.stderr;
                res.exitCode = stream.exitCode;

                res.durationMs = stream.durationMs;

                if (stream.error) res.error = stream.error;

                record.result = res;

                const isErr = (stream.exitCode !== null && stream.exitCode !== undefined && stream.exitCode !== 0) || Boolean(stream.error);

                return { ...m, content: JSON.stringify(record), status: isErr ? 'error' : 'complete' };

              })

            );

            return;

          }

        }

        if (!event.messageId || (!event.replaceDraft && !event.content && !event.reasoning)) return;
        if (event.replaceDraft) {
          pendingDeltas.delete(event.messageId);
          flushPendingDeltas();
          lastDeltaFlush = 0;
          setMessages(current => {
            const existing = current.find(message => message.id === event.messageId);
            if (existing) return current.map(message => message.id === event.messageId ? {
              ...message,
              content: event.content,
              reasoning: event.reasoning,
            } : message);
            if (!event.content && !event.reasoning) return current;
            return [...current, { id: event.messageId, conversationId, role: 'assistant', content: event.content, reasoning: event.reasoning, status: 'streaming', createdAt: Date.now() }];
          });
          return;
        }
        const entry = pendingDeltas.get(event.messageId);
        if (entry) {
          entry.content += event.content;
          entry.reasoning += event.reasoning;
        } else {
          pendingDeltas.set(event.messageId, { content: event.content, reasoning: event.reasoning });
        }
        if (lastDeltaFlush === 0 || performance.now() - lastDeltaFlush >= 16) {
          flushPendingDeltas();
        } else if (deltaFrame === null) {
          deltaFrame = requestAnimationFrame(flushPendingDeltas);
        }

      }, selectedConnectors, selectedTools, planModeOverride ?? planMode, undefined, recoveryId, resumeFailedMessageId, resumeTaskId);
      } finally {
        flushPendingDeltas();
      }
      if (shouldGenerateTitle && id) {
        requestGeneratedTitle(id, expectedTitle);
      }
      setChatNotice('');

    } catch (e) {

      setChatError(errorMessage(e));

      // Restore the draft only when persistence confirms the message was not accepted.

      // An inference failure can happen after the user message has already been saved.

      if (!id) throw Object.assign(new Error(errorMessage(e)), { conversationId: draftOwner });

      let saved: Message[];

      try { saved = await api.messages(id); }

      catch {

        setChatError(`${errorMessage(e)} Could not verify whether your message was saved. Reopen the conversation before sending it again.`);

        return;

      }

      setMessages(saved);

      // A persisted prompt was accepted even when inference failed. The
      // explicit Retry control remains available; it is no longer an unsent draft.
      if (!resumeFailedMessageId && !saved.some(message => message.role === 'user' && !previousIds.has(message.id) && message.content === content.trim())) throw Object.assign(new Error(errorMessage(e)), { conversationId: id });

    }

    finally {

      try { if (id) setMessages(await api.messages(id)); }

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
        if (refreshVersion === completionRefresh.current) setError(`Could not refresh conversations: ${errorMessage(e)}`);
      });

      if (id) for (const toolId of streamedTools) toolOutput.clear(id, toolId);
      if (pendingSends.current.get(id ?? draftOwner) === request) pendingSends.current.delete(id ?? draftOwner);
      setApproval(null);
      setGenerating(false);
      updateRun({ unread: activeIdRef.current !== id });

      setLiveActivity(null);
      if (!id && draftOwner !== newChatKeyRef.current) sessions.forget(draftOwner);

    }

  }

  async function modelAction(load: boolean) {

    setModelBusy(true); setError('');

    try {

      const runtime = await (load ? api.loadModel() : api.unloadModel());

      setData(current => ({ ...current, runtime }));

      // Loading may apply a saved per-model profile. Refresh the persisted

      // preferences so the settings page shows the executable actually used

      // by the server.

      if (load) {

        try {

          setData(normalizeBootstrap(await api.bootstrap()));

        } catch (refreshError) {

          // The model is already running; a bootstrap refresh failure should

          // not turn a successful load into a false runtime error.

          setError(`Model loaded, but settings could not be refreshed: ${errorMessage(refreshError)}`);

        }

      }

    }

    catch (e) { setError(errorMessage(e)); setData(current => ({ ...current, runtime: { phase: 'error', message: errorMessage(e), modelPath: null } })); }

    finally { setModelBusy(false); }

  }

  async function removeConversation() {

    if (!activeId || busy) return;

    if (!await confirm('This permanently deletes this conversation from your device.', { title: 'Delete conversation?', kind: 'warning' })) return;

    try {
      const deletedId = activeId;
      await api.deleteConversation(deletedId);
      try { saveDraft(deletedId, ''); } catch (e) { setError(errorMessage(e)); }
      setAttachmentDrafts(current => {
        if (!(deletedId in current)) return current;
        const next = { ...current };
        delete next[deletedId];
        return next;
      });
      sessions.forget(deletedId);
      setNavigation(n => {
        const ids = n.ids.filter(id => id !== deletedId);
        return { ids, cursor: Math.min(n.cursor, Math.max(-1, ids.length - 1)) };
      });
      setData(current => ({ ...current, conversations: current.conversations.filter(item => item.id !== deletedId) }));
      activeIdRef.current = null;
      await newConversation();
    }

    catch (e) { setError(errorMessage(e)); }

  }

  async function removeConversations(ids: string[]) {

    if (!ids.length) return;

    const deleted: string[] = [];
    let failure = '';
    try {
      for (const id of ids) { await api.deleteConversation(id); deleted.push(id); }
    }
    catch (e) { failure = errorMessage(e); }
    finally {
      if (deleted.length) {
        setData(current => ({ ...current, conversations: current.conversations.filter(item => !deleted.includes(item.id)) }));
        for (const id of deleted) {
          try { saveDraft(id, ''); } catch {}
          sessions.forget(id);
        }
        setAttachmentDrafts(current => {
          const next = { ...current };
          for (const id of deleted) delete next[id];
          return next;
        });
        setNavigation(n => {
          const ids = n.ids.filter(id => !deleted.includes(id));
          return { ids, cursor: Math.min(n.cursor, Math.max(-1, ids.length - 1)) };
        });
      }
      if (activeId && deleted.includes(activeId)) {
        selection.current++; activeIdRef.current = null; setActiveId(null); setMessages([]); setRenaming(false);
        await newConversation();
      }
      if (failure) setError(failure);
    }

  }

  async function forkConversationAt(conversationId: string, throughMessageId: string) {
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
      await selectConversation(result.conversation.id, false, undefined, result.workspace);
    } catch (e) {
      setChatError(errorMessage(e));
    } finally {
      setForking(false);
    }
  }

  const forkConversationRef = useRef(forkConversationAt);
  forkConversationRef.current = forkConversationAt;
  const openWorkspaceFile = useCallback((path: string, line?: number) => {
    setPage('chat');
    setWorkspacePanelRequest(current => ({
      kind: 'file',
      seq: (current?.seq ?? 0) + 1,
      path,
      line,
    }));
  }, []);
  const openWorkspaceReview = useCallback(() => {
    setPage('chat');
    setWorkspacePanelRequest(current => ({
      kind: 'review',
      seq: (current?.seq ?? 0) + 1,
    }));
  }, []);
  const openWorkspaceLink = useCallback((url: string, options?: SidebarOpenLinkOptions) => {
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

  async function renameConversationById(id: string, nextTitle: string) {
    const trimmed = nextTitle.trim();
    if (!trimmed) return;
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

  async function exportChat() {

    if (!activeId || busy) return;

    setExporting(true); setError(''); setExportedPath('');

    try {

      const path = await save({ title: 'Export conversation', defaultPath: `conversation-${activeId.slice(0, 8)}.md`, filters: [

        { name: 'Markdown', extensions: ['md'] }, { name: 'JSON (complete conversation data)', extensions: ['json'] },

      ] });

      if (path) { await api.exportConversation(activeId, path); setExportedPath(path); }

    } catch (e) { setError(errorMessage(e)); }

    finally { setExporting(false); }

  }

  const projects = allProjects(workspaceIndex);
  const activeProject = projects.find(p => p.id === scope);
  const activeProjectName = activeProject?.name ?? '';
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

  const settingsPage = page === 'chat' ? null : (
    <SettingsRouter
      page={page}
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
      activeConversationTitle={active?.title}
      modelLabel={modelLabel}
      activeHarness={activeHarness}
      externalHarnesses={externalHarnesses}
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
      runningConversations={runningConversations}
      data={data}
      modelSelection={modelSelection}
      requestedModel={requestedModel}
      onRequestedModelHandled={() => setRequestedModel(undefined)}
      onRefreshBootstrap={async () => {
        setData(normalizeBootstrap(await api.bootstrap()));
      }}
      onLoadModel={() => void modelAction(true)}
      onUnloadModel={() => void modelAction(false)}
      onSaveModelSelection={saveModelSelection}
      onSavePreferredModel={savePreferredModel}
      onSetDefaultProvider={setDefaultProvider}
      onSaveConfig={async config => {
        try {
          await api.saveConfig(config);
          setData(normalizeBootstrap(await api.bootstrap()));
        } catch (e) {
          setError(errorMessage(e));
          throw e;
        }
      }}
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
        setWorkspaceIndex(await api.saveTaskMeta(id, { ...(workspaceIndex.tasks[id] ?? { archived: false, pinned: false }), archived: false }));
      }}
      onDeleteConversations={ids => void removeConversations(ids)}
    />
  );

  const sideChatCallbacksRef = useRef({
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
  });
  sideChatCallbacksRef.current = {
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

  const sideChatBusy = modelBusy || agent.pending || savingTools;
  const sideChatRuntimeReady = data.runtime.phase === 'ready';
  const sideChatContext = useMemo(() => ({
    ready: chatReady,
    busy: sideChatBusy,
    modelLabel,
    projectId: scope,
    agentForNewChat: () => sideChatCallbacksRef.current.agentForNewChat(),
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
    runtimeReady: sideChatRuntimeReady,
    runtimeModelPath: data.runtime.modelPath,
    onToggleFavoriteModel: (fav: FavoriteModel) => sideChatCallbacksRef.current.onToggleFavoriteModel(fav),
    onSetDefaultProvider: (
      instanceId: string,
      options?: { modelId?: string; preferredModel?: ModelSelection },
    ) => sideChatCallbacksRef.current.onSetDefaultProvider(instanceId, options),
    onRefreshHarnesses: () => sideChatCallbacksRef.current.onRefreshHarnesses(),
    refreshingHarnesses,
    onConfigureHarnesses: (account?: string) => sideChatCallbacksRef.current.onConfigureHarnesses(account),
    onConfigureApi: () => sideChatCallbacksRef.current.onConfigureApi(),
    onConfigureModel: () => sideChatCallbacksRef.current.onConfigureModel(),
    onTaskMetaChanged: (index: WorkspaceIndex) => sideChatCallbacksRef.current.onTaskMetaChanged(index),
    onPromoteConversation: (convId: string) => sideChatCallbacksRef.current.onPromoteConversation(convId),
  }), [
    chatReady,
    sideChatBusy,
    modelLabel,
    scope,
    usingExternalHarness,
    modelSelection,
    data.preferredModel,
    data.preferences.reasoningMode,
    selectedConnectors,
    selectedTools,
    accessMode,
    scopedHarnesses,
    externalHarnessConfig,
    activeHarness,
    activeHarnessModel,
    activeHarnessEffort,
    activeHarnessApprovalMode,
    data.providers,
    sideChatRuntimeReady,
    data.runtime.modelPath,
    refreshingHarnesses,
  ]);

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

  const dropContextRef = useRef({
    sessionKey,
    activeId,
    workspaceIndex,
    attachmentDrafts,
    busy: globalBusy,
    generating,
  });
  dropContextRef.current = {
    sessionKey,
    activeId,
    workspaceIndex,
    attachmentDrafts,
    busy: globalBusy,
    generating,
  };

  const attachToMainDraft = useCallback((added: Attachment[], owner: string) => {
    const existing = dropContextRef.current.attachmentDrafts[owner] ?? [];
    if (existing.length + added.length > 8) {
      return 'Attach up to 8 files per message.';
    }
    try {
      composeMessage(draftValue.current, [...existing, ...added]);
    } catch (e) {
      return errorMessage(e);
    }
    setAttachmentDrafts(current => ({
      ...current,
      [owner]: [...(current[owner] ?? []), ...added],
    }));
    return '';
  }, []);

  const handleBrowserSidebarDropFiles = useCallback(async (files: File[]) => {
    if (!files.length) return;
    const owner = dropContextRef.current.sessionKey;
    try {
      const added = await Promise.all(files.map(readAttachment));
      const limitErr = attachToMainDraft(added, owner);
      sessions.update(owner, { error: limitErr });
      if (!limitErr) navigate('chat');
    } catch (e) {
      sessions.update(owner, { error: errorMessage(e) });
      navigate('chat');
    }
  }, [attachToMainDraft, sessions]);

  const handleNativeDropPaths = useCallback(async (paths: string[], target: ResolvedDropTarget) => {
    if (!nativeAvailable || !paths.length) return;
    const owner = dropContextRef.current.sessionKey;
    const conversationId = dropContextRef.current.activeId;
    try {
      const items = await api.readDroppedPaths(paths);
      const directories: { path: string; name: string }[] = [];
      const attachments: Attachment[] = [];
      const errors: string[] = [];

      for (const item of items) {
        if (item.kind === 'directory') {
          directories.push({ path: item.path, name: item.name });
        } else if (item.kind === 'error') {
          errors.push(item.message);
        } else {
          const att = droppedItemToAttachment(item);
          if (att) attachments.push(att);
        }
      }

      const notices: string[] = [];

      if (directories.length) {
        let nextIndex = dropContextRef.current.workspaceIndex;
        const addedNames: string[] = [];
        let firstOpenedPath: string | null = null;

        const saveFolderAsProject = async (dir: { path: string; name: string }) => {
          const existing = nextIndex.projects.find(p => p.path === dir.path);
          if (existing) {
            nextIndex = touchWorkspaceProject(nextIndex, existing.id);
            setWorkspaceIndex(nextIndex);
            rememberLastProject(existing.id);
            return existing;
          }
          const id = crypto.randomUUID();
          const savedIndex = await api.saveProject({ id, name: dir.name.slice(0, 120) || 'Project', path: dir.path });
          nextIndex = savedIndex;
          setWorkspaceIndex(savedIndex);
          const saved = savedIndex.projects.find(p => p.id === id) ?? savedIndex.projects.find(p => p.path === dir.path);
          if (saved?.id) rememberLastProject(saved.id);
          addedNames.push(dir.name);
          return saved ?? null;
        };

        for (let i = 0; i < directories.length; i += 1) {
          const dir = directories[i];
          try {
            if (target.zone !== 'sidebar' && i === 0 && !dropContextRef.current.busy && !dropContextRef.current.generating) {
              const result = await api.setTaskWorkspace(dir.path, conversationId);
              nextIndex = result.workspace;
              setWorkspaceIndex(result.workspace);
              rememberLastProject(result.project.id);
              setProjectCleared(false);
              setProjectId(result.project.id);
              if (!conversationId) {
                setSelectedConnectors(current => sourcesForNewConversation(current.length ? current : rememberedTools.current.sources, true));
              }
              firstOpenedPath = dir.name;
            } else {
              const saved = await saveFolderAsProject(dir);
              if (target.zone === 'sidebar' && i === directories.length - 1 && saved?.id) {
                setProjectCleared(false);
                setProjectId(saved.id);
              }
            }
          } catch (e) {
            // Fall back to registering as a project if the active thread cannot switch mid-turn.
            try {
              await saveFolderAsProject(dir);
              notices.push(`Added "${dir.name}" to projects.`);
            } catch {
              errors.push(errorMessage(e));
            }
          }
        }

        if (firstOpenedPath) {
          notices.push(`Opened "${firstOpenedPath}" as workspace.`);
        } else if (addedNames.length === 1) {
          notices.push(`Added "${addedNames[0]}" to projects.`);
        } else if (addedNames.length > 1) {
          notices.push(`Added ${addedNames.length} folders to projects.`);
        }
      }

      if (target.zone === 'sidechat' && (attachments.length || errors.length)) {
        if (deliverToDropTarget(target.element, { attachments, errors })) {
          if (notices.length) sessions.update(owner, { notice: notices.join(' ') });
          return;
        }
      }

      if (attachments.length) {
        const limitErr = attachToMainDraft(attachments, owner);
        if (limitErr) errors.push(limitErr);
      }

      sessions.update(owner, {
        error: errors.length ? errors.join(' ') : '',
        ...(notices.length ? { notice: notices.join(' ') } : {}),
      });
      if (attachments.length || (directories.length && target.zone !== 'sidebar') || errors.length) {
        navigate('chat');
      }
    } catch (e) {
      sessions.update(owner, { error: errorMessage(e) });
      navigate('chat');
    }
  }, [attachToMainDraft, sessions]);

  const nativeDrop = useNativeFileDrop(handleNativeDropPaths);

  const toggleWindowMaximize = useCallback(() => {
    if (!nativeAvailable) return;
    void getCurrentWindow().toggleMaximize().catch(e => setError(errorMessage(e)));
  }, []);

  const sidebarToggleButton = (
    <button
      className="icon-button menubar-nav-btn menubar-sidebar-toggle"
      aria-label="Toggle sidebar"
      title="Toggle sidebar (Ctrl+B)"
      onClick={() => setCollapsed(!collapsed)}
    >
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="2" y="2" width="12" height="12" rx="2" />
        <line x1="6" y1="2" x2="6" y2="14" />
      </svg>
    </button>
  );

  const historyNavButtons = (
    <div className="menubar-history-group">
      <button
        className="icon-button menubar-nav-btn"
        aria-label="Back"
        disabled={navigationBusy || (activeId ? navigation.cursor <= 0 : navigation.cursor < 0)}
        onClick={() => {
          const cursor = activeId ? navigation.cursor - 1 : navigation.cursor;
          const targetId = navigation.ids[cursor];
          if (targetId) void selectConversation(targetId, true, cursor);
        }}
      >
        <ArrowLeft size={15} />
      </button>
      <button
        className="icon-button menubar-nav-btn"
        aria-label="Forward"
        disabled={navigationBusy || navigation.cursor >= navigation.ids.length - 1}
        onClick={() => {
          const cursor = navigation.cursor + 1;
          const targetId = navigation.ids[cursor];
          if (targetId) void selectConversation(targetId, true, cursor);
        }}
      >
        <ArrowRight size={15} />
      </button>
    </div>
  );

  const activeWindowControlsHost = panelOccupiesTopRight
    ? workspaceWindowControlsHost
    : conversationWindowControlsHost;
  const topbarThreadLabel = active ? historyTitle(active.title) : 'New thread';

  return <SidebarRouterProvider value={sidebarRouter}><div className={`app desktop-app ${collapsed ? 'sidebar-collapsed' : ''}`}>

    {!collapsed && <Sidebar
      footer={<TabDock page={page} onPage={navigate} />}
      workspace={workspaceIndex}
      onWorkspace={setWorkspaceIndex}
      projectId={projectId}
      lastProjectId={lastUsedProjectId}
      onProject={id => void selectProject(id)}
      onDeleteConversations={ids => removeConversations(ids)}
      onRenameConversation={renameConversationById}
      onHit={(id, messageId) => { setHitId(messageId); void selectConversation(id); }}
      page={page}
      onPage={nextPage => nextPage === 'chat' ? goHome() : navigate(nextPage)}
      conversations={data.conversations}
      activeId={activeId}
      onSelect={id => void selectConversation(id)}
      onNew={targetProjectId => void newConversation(targetProjectId)}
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
      onDropFiles={files => void handleBrowserSidebarDropFiles(files)}
    />}

    {approval && <ApprovalDialog key={approval.id} sessionLabel={data.conversations.find(item => item.id === approvalEntry?.id)?.title} request={approval} onResolve={allow => api.resolveToolApproval(approval.id, allow)} onResolveAskUser={(choice) => api.resolveAskUser(approval.id, choice)} onResolveMcpInput={(action, content) => api.resolveMcpInput(approval.id, action, content)} />}

    <main className="workspace" id="main-content">{paletteOpen && <Suspense fallback={null}><CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={[
      { id: 'plan', label: planMode ? 'Turn off plan before acting' : 'Plan before acting', category: 'Action', disabled: busy, run: () => setPlanMode(!planMode) },
      { id: 'new', label: 'New conversation', category: 'Action', shortcut: 'Ctrl+N', disabled: navigationBusy, run: () => void newConversation() },
      { id: 'export-chat', label: 'Save a copy…', category: 'Action', keywords: 'export save conversation download', disabled: !active || busy, run: () => void exportChat() },
      { id: 'rename-chat', label: 'Rename task', category: 'Action', keywords: 'edit title conversation', disabled: !active || busy, run: () => { if (active) { setTitle(active.title); setRenaming(true); } } },
      { id: 'delete-chat', label: 'Delete task', category: 'Action', keywords: 'remove delete conversation', disabled: !active || busy || page !== 'chat', run: () => void removeConversation() },
      { id: 'search', label: 'Search conversations', category: 'Action', shortcut: 'Ctrl+K', run: searchConversations },
      { id: 'sidebar', label: 'Toggle sidebar', category: 'View', shortcut: 'Ctrl+B', run: () => setCollapsed(value => !value) },
      { id: 'thread-details', label: 'Toggle thread details', category: 'View', shortcut: 'Ctrl+Shift+B', run: () => setThreadDetailsOpen(value => !value) },
      { id: 'open-external-editor', label: preferredExternalEditor ? `Open workspace in ${preferredExternalEditor.name}` : 'Open workspace in Files', category: 'Action', shortcut: 'Ctrl+O', disabled: !activeProject?.path || !nativeAvailable, run: () => void openExternalWorkspaceRef.current() },
      { id: 'side-chat', label: 'Open side chat', category: 'View', shortcut: 'Ctrl+Shift+S', run: () => { navigate('chat'); setWorkspacePanelRequest(current => ({ kind: 'sidechat', seq: (current?.seq ?? 0) + 1 })); } },
      { id: 'voice-toggle', label: 'Toggle Live Voice', category: 'Action', shortcut: 'Alt+Shift+V', disabled: !nativeAvailable, run: toggleLiveVoice },
      ...data.conversations.filter(conv => !workspaceIndex.tasks[conv.id]?.sideChat).slice(0, 15).map(conv => ({
        id: `conv-${conv.id}`,
        label: conv.title,
        category: 'Task',
        keywords: 'conversation chat thread switch',
        disabled: navigationBusy,
        run: () => void selectConversation(conv.id),
      })),
      ...projects.map(proj => ({
        id: `proj-${proj.id}`,
        label: proj.name,
        category: 'Project',
        keywords: `project folder workspace ${proj.path}`,
        disabled: navigationBusy,
        run: () => void selectProject(proj.id),
      })),
      ...SETTINGS_REGISTRY.map(item => ({ id: item.page, label: `Open ${item.label}`, category: 'Settings', keywords: item.keywords, run: () => navigate(item.page) })),
      { id: 'zoom-in', label: 'Zoom in', category: 'View', shortcut: 'Ctrl++', keywords: 'zoom scale magnify', disabled: !viewZoom.canZoomIn, run: viewZoom.zoomIn },
      { id: 'zoom-out', label: 'Zoom out', category: 'View', shortcut: 'Ctrl+-', keywords: 'zoom scale shrink', disabled: !viewZoom.canZoomOut, run: viewZoom.zoomOut },
      { id: 'zoom-reset', label: 'Reset zoom', category: 'View', shortcut: 'Ctrl+0', keywords: 'zoom 100% actual size', disabled: viewZoom.isDefaultZoom, run: viewZoom.resetZoom },
      { id: 'theme', label: `Use ${theme === 'dark' ? 'light' : 'dark'} theme`, category: 'View', run: toggleTheme },
    ]} /></Suspense>}



      <div className="workspace-split"><div className="workspace-conversation">
      <header
        className={`conversation-topbar ${panelOccupiesTopRight ? '' : 'has-window-controls'}`}
        aria-label="Conversation toolbar"
      >
        <div className="conversation-topbar-left">
          {collapsed && (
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
              title={`Zoom ${zoomPercent} · Click to reset (Ctrl+0)`}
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
      <ThreadDetails
        open={threadDetailsOpen}
        onToggle={() => setThreadDetailsOpen(value => !value)}
        onClose={() => setThreadDetailsOpen(false)}
        toggleHost={threadDetailsToggleHost}
        workspacePath={activeProject?.path ?? ''}
        projectName={activeProjectName}
        conversationId={activeId}
        revision={`${projectId}:${activeId}`}
        busy={globalBusy}
        onChooseWorkspace={() => {
          if (!nativeAvailable || globalBusy) return;
          void open({ directory: true, title: 'Choose workspace' })
            .then(selected => {
              if (typeof selected === 'string' && selected !== (activeProject?.path ?? '')) {
                return chooseTaskWorkspace(selected);
              }
            })
            .catch(e => setError(errorMessage(e)));
        }}
        onOpenReview={() => {
          navigate('chat');
          setWorkspacePanelRequest(current => ({ kind: 'review', seq: (current?.seq ?? 0) + 1 }));
        }}
        onOpenEditor={() => {
          navigate('chat');
          setWorkspacePanelRequest(current => ({ kind: 'files', seq: (current?.seq ?? 0) + 1 }));
        }}
        onRunScript={command => {
          navigate('chat');
          setWorkspacePanelRequest(current => ({ kind: 'terminal', seq: (current?.seq ?? 0) + 1, command }));
        }}
      />
      <WorkspacePanel
        host={workspacePanelHost}
        floatingHost={floatingPreviewHost}
        toggleHost={workspaceToggleHost}
        onTopRightChange={setPanelOccupiesTopRight}
        onWindowControlsHostChange={setWorkspaceWindowControlsHost}
        reviewRequest={reviewRequest}
        panelRequest={workspacePanelRequest}
        onChooseWorkspace={chooseTaskWorkspace}
        workspacePath={activeProject?.path ?? ''}
        busy={globalBusy}
        revision={`${projectId}:${activeId}`}
        visible={page === 'chat'}
        onReveal={() => navigate('chat')}
        sideChat={sideChatContext}
        onAttachImage={attachImageToDraft}
        onOpenWorkspaceImage={openWorkspaceImage}
        onFollowUp={text => {
          if (chatReady && !globalBusy) {
            navigate('chat');
            void send(text);
          } else {
            changeDraft(previous => (previous.trim() ? `${previous}\n\n${text}` : text));
            navigate('chat');
          }
        }}
      />
      {renaming && (
        <form className="rename-form" onSubmit={event => { event.preventDefault(); void rename(); }}>
          <input autoFocus aria-label="Conversation title" maxLength={160} value={title} onChange={event => setTitle(event.target.value)} />
          <button className="icon-button" aria-label="Save title"><Check size={16} /></button>
          <button type="button" className="icon-button" aria-label="Cancel rename" onClick={() => setRenaming(false)}><X size={16} /></button>
        </form>
      )}
      {!nativeAvailable && <div className="preview-banner">Browser preview · Open the desktop application to load models and save conversations.</div>}

      {exportedPath && <div className="preview-banner" role="status">Saved conversation to {exportedPath}<button className="icon-button" aria-label="Dismiss export confirmation" onClick={() => setExportedPath('')}><X size={16} /></button></div>}

      {error && <div className="error-banner" role="alert"><span>{error}</span><button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><X size={16} /></button></div>}

      <Chat key={newChatKey}

        reasoningMode={data.preferences.reasoningMode}
        projects={projects}
        activeProjectId={scope}
        projectName={activeProjectName}
        projectPath={activeProject?.path}

        attachmentDrafts={attachmentDrafts}
        externalDragActive={nativeDrop.activeZone === 'chat'}

        onAttachmentDraftsChange={change => setAttachmentDrafts(current => {
          const next = typeof change === 'function' ? change(current) : change;
          if (activeId || sessionKey === newChatKeyRef.current || !(sessionKey in next)) return next;
          const owned = { ...next };
          delete owned[sessionKey];
          return owned;
        })}

        conversationKey={activeId ?? 'new'}
        draftOwner={sessionKey}
        draftProjectId={activeId ? undefined : draftProjectId}
        pendingTurn={savedPending?.conversationId === activeId ? savedPending : null}
        recoveryBusy={busy}
        onRecoverPending={() => {
          if (!savedPending || busy) return;
          const saved = savedPending;
          const revision = draftRevision.current;
          void send(saved.content, saved.id).then(() => {
            // A cancelled queued send can also have restored the same text to
            // the composer. Clear only that exact unchanged copy, after the
            // backend confirms the request was accepted.
            try {
              if (draftRevision.current === revision && loadDraft(saved.conversationId) === saved.content) {
                saveDraft(saved.conversationId, '');
                if (draftId.current === saved.conversationId && draftValue.current === saved.content) { draftValue.current = ''; setDraft(''); }
              }
            } catch (e) { setError(errorMessage(e)); }
          }).catch(e => setChatError(errorMessage(e)));
        }}
        onDiscardPending={() => {
          if (!savedPending || !activeId || busy) return;
          const saved = savedPending;
          void (async () => {
            if (!await confirm('Discard the saved unsent request? This cannot be undone.', { title: 'Discard saved request?', kind: 'warning' })) return;
            try {
              await api.discardPendingTurn(saved.conversationId, saved.id);
              setSavedPending(current => current?.id === saved.id ? null : current);
              setData(current => ({ ...current, pendingConversationIds: (current.pendingConversationIds ?? []).filter(id => id !== saved.conversationId) }));
            } catch (e) { setChatError(errorMessage(e)); }
          })();
        }}

        composerPermissions={
          <PermissionSelector
            iconOnly
            accessMode={accessMode}
            onAccessModeChange={mode => void changeTools(selectedConnectors, selectedTools, mode)}
            activeHarness={activeHarness}
            externalHarnesses={externalHarnesses}
            approvalMode={activeHarnessApprovalMode}
            onApprovalModeChange={
              usingExternalHarness
                ? mode => void changeHarnessApprovalMode(mode)
                : undefined
            }
            selectedProvider={selectedProvider}
            busy={busy}
            nativeAvailable={nativeAvailable}
          />
        }

        contextUsage={usingExternalHarness ? undefined : session.context}

        modelLabel={modelLabel}
        modelSelection={modelSelection}
        modelIdentity={JSON.stringify([modelSelection, data.runtime.modelPath, data.runtime.effectiveContextLength ?? data.config.contextLength, selectedRemoteModel])}

        selectionIssue={!usingExternalHarness && Boolean(modelSelection.providerId) && !remoteReady}

        draft={draft}

        onDraftChange={changeDraft}
        onRestoreDraft={(owner, value) => {
          if (owner.startsWith('new:') && owner !== newChatKeyRef.current) return;
          const key = owner === newChatKeyRef.current ? null : owner;
          try {
            const restored = loadDraft(key) || value;
            saveDraft(key, restored);
            if (draftId.current === key) { draftValue.current = restored; setDraft(restored); }
          } catch (e) { setError(errorMessage(e)); }
        }}

        messages={messages}

        generating={generating}

        ready={chatReady}

        loading={loading || checkingSessions}

        disabled={modelBusy || agent.pending || savingTools || exporting || Boolean(savedPending && savedPending.conversationId === activeId)}

        preset={preset}

        connectorIds={selectedConnectors}

        connectorTools={selectedTools}

        onSend={(content, options) => liveVoice && voiceSend.current ? voiceSend.current(content) : send(content, undefined, undefined, undefined, options?.planMode)}
        onSideQuestion={quote => {
          setWorkspacePanelRequest(current => ({
            kind: 'sidechat',
            seq: (current?.seq ?? 0) + 1,
            quote,
          }));
        }}
        onOpenFile={openWorkspaceFile}
        onOpenReview={openWorkspaceReview}
        onForkMessage={nativeAvailable && activeId ? handleForkMessage : undefined}
        forkBusy={forking}
        onContinueFailed={messageId => { void send('', undefined, messageId).catch(e => setChatError(errorMessage(e))); }}

        onCancel={() => {
          const request = pendingSends.current.get(sessionKey);
          if (request) request.cancelled = true;
          if (request?.backendStarted || (!request && activeId && recoveredRuns.current.has(activeId))) void api.cancelGeneration(activeId ?? undefined).catch(e => setChatError(errorMessage(e)));
        }}
        paused={!generating && pausedConversationId === activeId && activeId !== null}
        onResume={taskId => {
          if (!activeId || busy) return;
          const owner = activeId;
          void api.resumeGeneration(owner, taskId).then(checkpoint => {
            if (activeIdRef.current !== owner) return;
            setPausedConversationId(null);
            return send('Continue the saved task.', undefined, undefined, checkpoint.taskId);
          }).catch(e => setChatError(errorMessage(e)));
        }}

        onConfigure={() => navigate('api-providers')}

        planMode={planMode}
        onTogglePlanMode={setPlanMode}

        liveActivity={liveActivity}

        providers={data.providers}

        onSelectModel={next => saveModelSelection(next).catch(e => { setError(errorMessage(e)); })}

        externalHarnesses={scopedHarnesses}
        externalHarnessConfig={externalHarnessConfig}
        activeHarness={activeHarness}
        activeHarnessModel={activeHarnessModel}
        activeHarnessEffort={activeHarnessEffort}
        preferredModel={data.preferredModel}
        onSelectHarnessSelection={selectHarnessSelection}
        onSetDefaultProvider={setDefaultProvider}
        onToggleFavoriteModel={toggleFavoriteModel}
        onRefreshHarnesses={refreshExternalHarnesses}
        refreshingHarnesses={refreshingHarnesses}
        onConfigureHarnesses={account => { setAccountSettings(account); navigate('harnesses'); }}
        onConfigureApi={() => navigate('api-providers')}
        onSelectProject={selectProject}
        onChooseProject={async () => {
          const folder = await open({ directory: true, multiple: false, title: 'Open project folder' });
          if (!folder) return false;
          await chooseTaskWorkspace(folder);
          return true;
        }}
        voiceState={voiceState}
        voicePanel={liveVoice && <Suspense fallback={null}><LiveVoice planMode={planMode} sendRef={voiceSend} accounts={scopedHarnesses} active={activeHarness} projectId={scope}
          conversation={async (account) => {
            if (activeId) {
              if(account && account!==activeHarness){
                if(await agent.select({harness:account})===false)throw Error('Could not select this account.');
              } else if(account) await agent.pin(activeId,resolvedExternalModelInfo?.id);
              if(activeIdRef.current!==activeId)throw Error('The active conversation changed.');
              return activeId;
            }
            if (account && account !== 'lmcode' && !draftProjectId) throw Error('Add a project folder before starting a voice coding call.');
            const owner = selection.current;
            const conversation = await api.createConversation(draftProjectId ?? undefined, account && account!==activeHarness ? {harness:account} : agent.forNewChat(resolvedExternalModelInfo?.id));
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
            if (owner !== selection.current || activeIdRef.current) throw Error('The active conversation changed.');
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
        onLiveVoice={nativeAvailable ? () => setVoiceOwner(sessionKey) : undefined}
        onToggleVoice={nativeAvailable ? toggleLiveVoice : undefined}

        chatError={chatError}

        chatNotice={chatNotice}

        onDismissError={() => setChatError('')}

      />

      <div className="floating-preview-host" ref={setFloatingPreviewHost} />
      </div><div className="workspace-panel-host" ref={setWorkspacePanelHost} /></div>
    </main>

    {activeWindowControlsHost && createPortal(
      <WindowControls onError={setError} showDragRegion={false} />,
      activeWindowControlsHost,
    )}

    {page !== 'chat' && (
      <SettingsModal
        page={page}
        onPage={navigate}
        onClose={() => navigate('chat')}
      >
        {settingsPage}
      </SettingsModal>
    )}

    <ImagePreviewDialog
      open={Boolean(sidebarPreviewImage)}
      src={sidebarPreviewImage?.src}
      alt={sidebarPreviewImage?.alt}
      onClose={() => setSidebarPreviewImage(null)}
    />

  </div></SidebarRouterProvider>;

}
