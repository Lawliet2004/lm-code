import { AttachmentChips } from './AttachmentChips';
import { FindBar } from './FindBar';
import { ComposerMentions, ComposerQuotes } from './ComposerChips';
import { ComposerSetupHint } from './ComposerSetupHint';
import { MentionSuggestions, SlashSuggestions } from './ComposerSuggestions';
import { useFindInThread } from '../hooks/useFindInThread';
import { VirtualTurns, type TurnWindow } from './VirtualTurns';
import { usePromptStash } from '../hooks/usePromptStash';
const PromptStashMenu = lazy(() => import('./PromptStashMenu').then(m => ({ default: m.PromptStashMenu })));
import { useDraftHistory } from '../hooks/useDraftHistory';
import { FollowUpQueue } from './FollowUpQueue';
import { ChatMark } from './ChatMark';
import { COMPACT_EFFORT_LABELS, computeAccountBadges, formatCompactModelName, resolveApiProviderBrand, resolveModelInfo, transientAgentError } from '../lib/providerHub';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import { toolKindOf, toolRecord } from '../lib/toolActivity';
import { reduceTurnItems } from '../lib/turnItems';
import { useTranscript } from '../hooks/useTranscript';
import { useStableList } from '../hooks/useStableList';
import { ImageLightboxAttachContext, ImagePreviewDialog, type EditedImageAttachInput } from './ImageLightbox';
import { applyImageEditSave, restoreImageEditVersion } from '../lib/imageEditor';
import { Suspense, lazy, type Dispatch, type SetStateAction, type ReactNode, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Clock, GitBranch, Mic, Play, Square, Upload, X } from 'lucide-react';
import { collectKnownFiles, sameFileMap } from '../lib/fileLinks';
import { useSidebarRouter } from '../lib/sidebarContext';
import { friendlyResponseError } from '../lib/friendlyError';
import { attachmentAccept, clipboardImageToFile, composeMessage, extractClipboardFiles, extractDroppedFiles, hasClipboardImageUri, isFileDrag, readAttachment, type Attachment } from '../lib/attachments';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { GIT_BRANCH_CHANGED_EVENT } from '../lib/gitEvents';
import { prefersReducedMotion } from '../lib/appearance';
import { afterMotion } from '../lib/motion';
import type { Message, Project, ContextUsage, ModelSelection, ProviderConnection, PreflightBreakdown, ToolSelection, ExternalHarnessConfig, FavoriteModel, HarnessDetectionStatus, HarnessKind, HarnessSelectionChange, SkillView, VoiceStateSnapshot } from '../lib/types';
import { HarnessModelPicker } from './HarnessModelPicker';
import { ProjectPicker } from './ProjectPicker';
import { ComposerTools } from './ComposerTools';
import { activityTools } from '../lib/activityTools';
import { protectPaste } from '../lib/contextTransfer';
import { QuotaRecovery } from './QuotaRecovery';
import { useSessionActivity } from '../hooks/useSessionActivity';
import { isModelActivity, pauseHiddenMotion, ThinkingIndicator } from './ActivityIndicator';
import { LiveToolRow } from './LiveToolRow';
import { ContextControl } from './ContextControl';
import { isPlanStateTool, PlanChecklist, todosFromPlanEvents, useConversationTodos } from './PlanChecklist';
import { TurnNavigator } from './TurnNavigator';
const ConversationTurn = lazy(() => import('./ConversationTurn').then(m => ({ default: m.ConversationTurn })));
const MessageBody = lazy(() => import('./ConversationTurn').then(m => ({ default: m.MessageBody })));
const CanvasPanel = lazy(() => import('./CanvasPanel').then(m => ({ default: m.CanvasPanel })));
import { artifactVersions, extractArtifacts, findArtifact } from '../lib/canvas';
import type { PendingTurn, RunRecord, SessionEvent, TaskOutcome } from '../lib/types';
import { usePresentationMode } from '../hooks/usePresentationMode';
import { usePopoverFit } from '../hooks/usePopoverFit';
import { availableToConnectedAgents, matchSlashCommands, parseLeadingSlashCommand, stripLeadingSketchCommand, type KnowledgeSlashCommand } from '../knowledge/artifacts/slashCommands';
import { extractFileMentions, findActiveMention, formatMentionPath, normalizeMentionPath, rankWorkspaceSuggestions, removeFileMention } from '../lib/mentions';
import { useChatSettings } from '../lib/chatSettings';
import { nextSketchFilename, type SketchElement, type SketchRenderResult } from '../lib/sketch';
const SketchPad = lazy(() => import('./SketchPad').then(module => ({ default: module.SketchPad })));
import { SelectionQuoteToolbar } from './SelectionQuoteToolbar';
import { MAX_QUOTES_PER_DRAFT, appendQuote, prependQuotesToDraft, type QuotedSelection } from '../lib/quotes';

const ACTIVITY_STATE_LABELS: Record<string, string> = {
  Preparing: 'Preparing',
  ExecutingTools: 'Using tools',
  queued: 'Queued',
  generating: 'Writing',
  awaiting_approval: 'Needs approval',
  Streaming: 'Writing',
};

function activityStateLabel(state: string) {
  return ACTIVITY_STATE_LABELS[state] ?? state.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
}

const EMPTY_ATTACHMENTS: Attachment[] = [];
const EMPTY_QUOTES: QuotedSelection[] = [];
const EMPTY_SOURCES: string[] = [];
const EMPTY_TOOLS: ToolSelection[] = [];

interface Props {
  composerPermissions?: ReactNode;
  reasoningMode?: 'auto' | 'quick' | 'think';
  conversationKey?: string;
  searchHit?: string | null;
  sourceToolId?: string;
  onSearchHitShown?: (id: string) => void;
  /** Set while newer messages exist that are not loaded, as after opening an old search result. */
  loadNewerMessages?: () => Promise<void>;
  /** Replaces the loaded page with the newest one, or the one around a message. */
  openTranscript?: (around?: string) => Promise<Message[] | undefined>;
  /** Changes when find is asked for from outside, such as the command palette. */
  findRequest?: number;
  loadOlderMessages?: () => Promise<void>;
  loadingOlderMessages?: boolean;
  draftOwner?: string;
  draftProjectId?: string | null;
  pendingTurn?: PendingTurn | null;
  recoveryBusy?: boolean;
  onRecoverPending?: () => void;
  onDiscardPending?: () => void;
  quoteDrafts?: Record<string, QuotedSelection[]>;
  onQuoteDraftsChange?: Dispatch<SetStateAction<Record<string, QuotedSelection[]>>>;
  attachmentDrafts?: Record<string, Attachment[]>;
  onAttachmentDraftsChange?: Dispatch<SetStateAction<Record<string, Attachment[]>>>;
  externalDragActive?: boolean;
  contextUsage?: ContextUsage;
  modelLabel?: string;
  modelIdentity?: string;
  selectionIssue?: boolean;
  draft?: string;
  onDraftChange?: (value: string | ((previous: string) => string)) => void;
  onRestoreDraft?: (conversationId: string, value: string) => void;
  messages: Message[];
  generating: boolean;
  ready: boolean;
  loading: boolean;
  disabled?: boolean;
  preset?: string;
  connectorIds?: string[];
  connectorTools?: ToolSelection[];
  onSend: (content: string, options?: { planMode?: boolean }) => Promise<void>;
  onCancel: () => void;
  onQuotaSnooze?: (time: number) => Promise<void>;
  liveSteering?: boolean;
  onFollowUp?: (content: string, steer: boolean) => void;
  followUps?: readonly import('../hooks/useSessionRuns').FollowUp[];
  onSteerQueued?: (item: import('../hooks/useSessionRuns').FollowUp) => void;
  onChangeQueue?: (items: import('../hooks/useSessionRuns').FollowUp[]) => void;
  onPauseQueue?: () => void;
  queueWarning?: string;
  queueReason?: string;
  onResumeQueue?: () => void;
  onResume?: (taskId?: string) => void;
  onContinueFailed?: (messageId: string) => void;
  paused?: boolean;
  onConfigure: () => void;
  planMode?: boolean;
  onTogglePlanMode?: (enabled: boolean) => void;
  liveActivity?: { state?: string; activity?: string } | null;
  providers?: ProviderConnection[];
  onSelectModel?: (selection: ModelSelection) => Promise<void>;
  chatError?: string;
  chatNotice?: string;
  onDismissError?: () => void;
  projects?: Project[];
  activeProjectId?: string | null;
  projectName?: string;
  projectPath?: string;
  externalHarnesses?: HarnessDetectionStatus[];
  externalHarnessConfig?: ExternalHarnessConfig | null;
  activeHarness?: HarnessKind;
  activeHarnessModel?: string | null;
  activeHarnessEffort?: string | null;
  preferredModel?: ModelSelection;
  onSelectHarnessSelection?: (selection: HarnessSelectionChange) => Promise<void>;
  onSetDefaultProvider?: (
    instanceId: string,
    options?: { modelId?: string; preferredModel?: ModelSelection },
  ) => Promise<void>;
  onToggleFavoriteModel?: (fav: FavoriteModel) => Promise<void>;
  onRefreshHarnesses?: () => Promise<void>;
  refreshingHarnesses?: boolean;
  modelSelection?: ModelSelection;
  onConfigureApi?: () => void;
  onSelectProject?: (id: string | null) => Promise<void> | void;
  onChooseProject?: () => Promise<boolean | void>;
  onConfigureHarnesses?: (account?: string) => void;
  voiceState?: VoiceStateSnapshot | null;
  voicePanel?: ReactNode;
  voiceActive?: boolean;
  onLiveVoice?: () => void;
  onToggleVoice?: () => void;
  onSideQuestion?: (text: string) => void;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenReview?: (turn: import('./TurnReview').TurnReviewData) => void;
  onForkMessage?: (messageId: string) => void;
  forkBusy?: boolean;
}

function singleLineText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export const Chat = memo(function Chat({
  quoteDrafts: controlledQuotes,
  onQuoteDraftsChange,
  attachmentDrafts: controlledAttachments,
  onAttachmentDraftsChange,
  externalDragActive = false,
  composerPermissions,
  reasoningMode,
  conversationKey = 'new',
  searchHit, sourceToolId, onSearchHitShown, loadNewerMessages, openTranscript, findRequest = 0, loadOlderMessages, loadingOlderMessages,
  draftOwner = conversationKey,
  draftProjectId,
  contextUsage,
  modelLabel = 'Choose a model',
  modelIdentity = modelLabel,
  selectionIssue = false,
  messages,
  generating,
  ready,
  loading,
  disabled = false,
  preset = 'standard',
  connectorIds = EMPTY_SOURCES,
  connectorTools = EMPTY_TOOLS,
  onSend,
  onCancel,
  onQuotaSnooze,
  liveSteering,
  onFollowUp,
  followUps = [],
  onSteerQueued,
  onChangeQueue,
  onPauseQueue,
  queueWarning,
  queueReason,
  onResumeQueue,
  pendingTurn,
  recoveryBusy = false,
  onRecoverPending,
  onDiscardPending,
  onResume,
  onContinueFailed,
  paused = false,
  onConfigure,
  planMode = false,
  onTogglePlanMode,
  draft: controlledDraft,
  onDraftChange,
  onRestoreDraft,
  liveActivity,
  providers,
  onSelectModel,
  chatError,
  chatNotice,
  onDismissError,
  projects,
  activeProjectId,
  projectName,
  projectPath,
  externalHarnesses,
  externalHarnessConfig,
  activeHarness = 'lmcode',
  activeHarnessModel,
  activeHarnessEffort,
  preferredModel,
  onSelectHarnessSelection,
  onSetDefaultProvider,
  onToggleFavoriteModel,
  onRefreshHarnesses,
  refreshingHarnesses = false,
  onConfigureHarnesses,
  modelSelection,
  onConfigureApi,
  onSelectProject,
  onChooseProject,
  voiceState,
  voiceActive = false,
  voicePanel,
  onLiveVoice,
  onToggleVoice,
  onSideQuestion,
  onOpenFile,
  onOpenReview,
  onForkMessage,
  forkBusy = false,
}: Props) {
  // The last loaded turn is the latest one only when nothing newer is unloaded.
  // Retry, continue, undo and review all act on the latest turn.
  const atLatest = !loadNewerMessages;
  const presentation = usePresentationMode(conversationKey);
  const sidebar = useSidebarRouter();
  const sidebarRef = useRef(sidebar);
  sidebarRef.current = sidebar;
  const { events: sessionActivity, hasEarlier, loadingEarlier, historyError, loadEarlier } = useSessionActivity(conversationKey, generating);
  const knownFilesRef = useRef<Map<string, string>>(new Map());
  const toolMessagesRef = useRef<Message[]>([]);
  const toolMessages = useMemo(() => {
    const next = messages.filter(m => m.role === 'tool');
    const prev = toolMessagesRef.current;
    if (next.length === prev.length && next.every((m, i) => m === prev[i])) return prev;
    toolMessagesRef.current = next;
    return next;
  }, [messages]);
  const knownFiles = useMemo(() => {
    const next = collectKnownFiles(toolMessages, sessionActivity, projectPath);
    if (sameFileMap(knownFilesRef.current, next)) return knownFilesRef.current;
    knownFilesRef.current = next;
    return next;
  }, [toolMessages, sessionActivity, projectPath]);
  const planFallback = useMemo(() => todosFromPlanEvents(sessionActivity), [sessionActivity]);
  const todos = useConversationTodos(conversationKey, generating, planFallback);
  const [localAttachments, setLocalAttachments] = useState<Record<string, Attachment[]>>({});
  const [latestRun, setLatestRun] = useState<RunRecord | null>(null);
  useEffect(() => {
    setLatestRun(null);
    if (generating || conversationKey === 'new' || !api.getConversationRun) return;
    let disposed = false;
    api.getConversationRun(conversationKey).then(run => { if (!disposed) setLatestRun(run); }).catch(() => { /* Older backends may not have run records. */ });
    return () => { disposed = true; };
  }, [conversationKey, generating]);
  const attachmentDrafts = controlledAttachments ?? localAttachments;
  const setAttachmentDrafts = onAttachmentDraftsChange ?? setLocalAttachments;
  const latestDraftOwner = useRef(draftOwner);
  latestDraftOwner.current = draftOwner;
  const attachments = attachmentDrafts[draftOwner] ?? EMPTY_ATTACHMENTS;
  const [previewImage, setPreviewImage] = useState<{ attachmentId?: string; src: string; alt: string } | null>(null);
  const activePreviewAttachment = previewImage?.attachmentId
    ? attachments.find(item => item.id === previewImage.attachmentId)
    : undefined;
  const attachEditedImage = useCallback((item: EditedImageAttachInput) => {
    const owner = latestDraftOwner.current;
    const existing = attachmentDrafts[owner] ?? EMPTY_ATTACHMENTS;
    if (existing.length >= 8) {
      setAttachmentError('Attach up to 8 files per message.');
      return false;
    }
    const created: Attachment = {
      id: crypto.randomUUID(),
      name: item.name,
      size: item.size,
      content: '',
      imageUrl: item.imageUrl,
      imageEdit: {
        originalImageUrl: item.baseImageUrl,
        originalSize: item.baseSize || item.size,
        savedState: item.editState,
        savedHistory: [{ imageUrl: item.baseImageUrl, size: item.baseSize || item.size }],
      },
    };
    setAttachmentError('');
    setAttachmentDrafts(current => ({
      ...current,
      [owner]: [...(current[owner] ?? EMPTY_ATTACHMENTS), created],
    }));
    return true;
  }, [attachmentDrafts, setAttachmentDrafts]);
  const [localQuotes, setLocalQuotes] = useState<Record<string, QuotedSelection[]>>({});
  const quoteDrafts = controlledQuotes ?? localQuotes;
  const setQuoteDrafts = onQuoteDraftsChange ?? setLocalQuotes;
  const quotes = quoteDrafts[draftOwner] ?? EMPTY_QUOTES;
  const addQuote = useCallback((text: string) => {
    if (quotes.length >= MAX_QUOTES_PER_DRAFT) {
      setAttachmentError('This draft has six excerpts. Remove one or stash the draft first.');
      return;
    }
    const owner = latestDraftOwner.current;
    setQuoteDrafts(current => {
      const existing = current[owner] ?? EMPTY_QUOTES;
      const next = appendQuote(existing, text);
      if (next === existing) return current;
      return { ...current, [owner]: next };
    });
    input.current?.focus();
  }, [quotes.length, setQuoteDrafts]);
  const removeQuote = useCallback((id: string) => {
    const owner = latestDraftOwner.current;
    setQuoteDrafts(current => {
      const existing = current[owner] ?? EMPTY_QUOTES;
      const next = existing.filter(item => item.id !== id);
      if (next.length === existing.length) return current;
      if (next.length === 0) {
        const rest = { ...current };
        delete rest[owner];
        return rest;
      }
      return { ...current, [owner]: next };
    });
  }, [setQuoteDrafts]);
  const [attachmentError, setAttachmentError] = useState('');
  useEffect(() => {
    setAttachmentError('');
    setDragging(false);
  }, [conversationKey]);
  const [readingFiles, setReadingFiles] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [pickerAccount, setPickerAccount] = useState<string>();
  function openPicker(account?: string) {
    setPickerAccount(account);
    setShowModelPicker(true);
  }
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const modelPopover = useRef<HTMLDivElement>(null);
  const modelPopoverStyle = usePopoverFit({
    open: showModelPicker,
    triggerRef: modelTrigger,
    popoverRef: modelPopover,
    boundsSelector: '.workspace',
    preferredHeight: 392,
    minHeight: 240,
    edgePadding: 12,
    triggerGap: 8,
  });
  function closeModelPicker() { setShowModelPicker(false); modelTrigger.current?.focus(); }
  useEffect(() => {
    if (!showModelPicker) return;
    modelPopover.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus();
    function dismiss(event: PointerEvent) {
      if (!modelPopover.current?.contains(event.target as Node) && !modelTrigger.current?.contains(event.target as Node)) setShowModelPicker(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeModelPicker(); }
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [showModelPicker]);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const isHome = !loading && !messages.length && !generating && !pendingTurn;
  const showComposerMeta = isHome && conversationKey === 'new';
  const [gitBranch, setGitBranch] = useState<string | null>(null);
  useEffect(() => {
    setGitBranch(null);
    if (!showComposerMeta || !nativeAvailable || !projectPath || !api.workspaceGitAction) return;
    let revision = 0;
    const refreshBranch = async () => {
      const request = ++revision;
      try {
        const { branch } = await api.workspaceGitAction<{ branch: string }>(projectPath, { action: 'currentBranch' });
        if (request === revision) setGitBranch(branch.trim() || null);
      } catch {
        if (request === revision) setGitBranch(null);
      }
    };
    void refreshBranch();
    window.addEventListener('focus', refreshBranch);
    window.addEventListener(GIT_BRANCH_CHANGED_EVENT, refreshBranch);
    return () => {
      revision++;
      window.removeEventListener('focus', refreshBranch);
      window.removeEventListener(GIT_BRANCH_CHANGED_EVENT, refreshBranch);
    };
  }, [showComposerMeta, projectPath]);
  const fileInput = useRef<HTMLInputElement>(null);
  const reading = useRef(false);
  const dragDepth = useRef(0);
  const pasteHandled = useRef(false);
  const pasteFallbackTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (pasteFallbackTimer.current !== null) {
      window.clearTimeout(pasteFallbackTimer.current);
      pasteFallbackTimer.current = null;
    }
  }, [draftOwner]);

  async function attach(files: File[]) {
    if (reading.current || loading || disabled || (!generating && submitting.current.has(draftOwner))) return;
    if (attachments.length + files.length > 8) {
      setAttachmentError('Attach up to 8 files per message.');
      return;
    }
    reading.current = true;
    setReadingFiles(true);
    setAttachmentError('');
    try {
      const added = await Promise.all(files.map(readAttachment));
      composeMessage(draft, [...attachments, ...added]);
      setAttachmentDrafts(current => ({ ...current, [draftOwner]: [...attachments, ...added] }));
    } catch (error) {
      if (latestDraftOwner.current === draftOwner) {
        setAttachmentError(error instanceof Error ? error.message : 'Could not attach these files.');
      }
    } finally {
      reading.current = false;
      setReadingFiles(false);
    }
  }

  async function attachFromNativeClipboard() {
    if (!nativeAvailable || reading.current || loading || disabled || (!generating && submitting.current.has(draftOwner))) return;
    try {
      const image = await api.readClipboardImage();
      if (!image || latestDraftOwner.current !== draftOwner) return;
      await attach([clipboardImageToFile(image)]);
    } catch (error) {
      if (latestDraftOwner.current === draftOwner) {
        setAttachmentError(errorMessage(error));
      }
    }
  }

  function isOtherEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target === input.current) return false;
    return Boolean(target.closest('input, textarea, [contenteditable="true"], [contenteditable=""]'));
  }

  function handlePaste(event: React.ClipboardEvent) {
    if (isOtherEditableTarget(event.target)) return;
    pasteHandled.current = true;
    if (pasteFallbackTimer.current !== null) {
      window.clearTimeout(pasteFallbackTimer.current);
      pasteFallbackTimer.current = null;
    }
    protectPaste(event, setDraft, setAttachmentError);
    if (event.defaultPrevented) return;
    const files = extractClipboardFiles(event.clipboardData);
    if (files.length) {
      event.preventDefault();
      void attach(files);
      return;
    }
    const plainText = typeof event.clipboardData?.getData === 'function' ? event.clipboardData.getData('text/plain') : '';
    const uriListHasImage = hasClipboardImageUri(event.clipboardData);
    if (nativeAvailable && (!plainText.trim() || uriListHasImage)) {
      if (uriListHasImage) event.preventDefault();
      void attachFromNativeClipboard();
    }
  }

  function handlePasteShortcut(event: React.KeyboardEvent) {
    if (!nativeAvailable || event.defaultPrevented || event.nativeEvent.isComposing || isOtherEditableTarget(event.target)) return;
    const key = event.key.toLowerCase();
    const isPaste =
      ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'v') ||
      (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'Insert');
    if (!isPaste) return;
    pasteHandled.current = false;
    if (pasteFallbackTimer.current !== null) window.clearTimeout(pasteFallbackTimer.current);
    pasteFallbackTimer.current = window.setTimeout(() => {
      pasteFallbackTimer.current = null;
      if (!pasteHandled.current) {
        pasteHandled.current = true;
        void attachFromNativeClipboard();
      }
    }, 50);
  }

  const [localDraft, setLocalDraft] = useState('');
  const draft = controlledDraft ?? localDraft;
  const setDraft = onDraftChange ?? setLocalDraft;
  const history = useDraftHistory(draftOwner, draft, setDraft);
  const chatSettings = useChatSettings();
  const [sketchOpen, setSketchOpen] = useState(false);
  const [sketchError, setSketchError] = useState('');
  const [sketchDrafts, setSketchDrafts] = useState<Record<string, SketchElement[]>>({});
  const handleSketchDraftChange = useCallback((elements: SketchElement[]) => {
    const owner = latestDraftOwner.current;
    setSketchDrafts(current => {
      if (elements.length === 0 && !(current[owner]?.length)) return current;
      return { ...current, [owner]: elements };
    });
  }, []);
  const closeSketchPad = useCallback(() => {
    setSketchOpen(false);
    setSketchError('');
    input.current?.focus();
  }, []);
  const attachSketchResult = useCallback((result: SketchRenderResult) => {
    const owner = latestDraftOwner.current;
    const existing = attachmentDrafts[owner] ?? EMPTY_ATTACHMENTS;
    if (existing.length >= 8) {
      setSketchError('Attach up to 8 files per message.');
      return false;
    }
    const created: Attachment = {
      id: crypto.randomUUID(),
      name: nextSketchFilename(existing.map(item => item.name)),
      size: result.size,
      content: '',
      imageUrl: result.dataUrl,
    };
    const cleanedDraft = stripLeadingSketchCommand(draft);
    try {
      composeMessage(prependQuotesToDraft(cleanedDraft, quotes), [...existing, created]);
    } catch (error) {
      setSketchError(error instanceof Error ? error.message : 'Could not attach this sketch.');
      return false;
    }
    setSketchError('');
    setAttachmentError('');
    setAttachmentDrafts(current => ({
      ...current,
      [owner]: [...(current[owner] ?? EMPTY_ATTACHMENTS), created],
    }));
    setSketchDrafts(current => {
      if (!current[owner]) return current;
      const next = { ...current };
      delete next[owner];
      return next;
    });
    if (cleanedDraft !== draft) {
      setDraft(cleanedDraft);
    }
    setSketchOpen(false);
    input.current?.focus();
    return true;
  }, [attachmentDrafts, draft, quotes, setAttachmentDrafts, setDraft]);
  useEffect(() => {
    setSketchOpen(false);
    setSketchError('');
  }, [conversationKey]);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
  const slashMatches = useMemo(() => matchSlashCommands(draft), [draft]);
  const slashSkillQuery = useMemo(() => {
    const trimmed = draft.trimStart();
    if (!chatSettings.showSkillsInSlashMenu || !trimmed.startsWith('/') || /\s/.test(trimmed)) return null;
    return trimmed.slice(1).toLowerCase();
  }, [chatSettings.showSkillsInSlashMenu, draft]);

  // @ file mention and $ skill mention autocomplete (cursor-aware)
  const [caret, setCaret] = useState<number>(draft.length);
  const pendingCaretRef = useRef<number | null>(null);
  const effectiveCaret = Math.min(draft.length, Math.max(0, caret));
  const mentionMatch = useMemo(
    () => findActiveMention(draft, effectiveCaret),
    [draft, effectiveCaret],
  );
  const mentionedFiles = useMemo(
    () => extractFileMentions(draft, knownFiles, 8),
    [draft, knownFiles],
  );
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissedFor, setMentionDismissedFor] = useState<string | null>(null);
  const [rawFilePaths, setRawFilePaths] = useState<string[]>([]);
  const [skillCatalog, setSkillCatalog] = useState<SkillView[] | null>(null);

  useEffect(() => {
    const pos = pendingCaretRef.current;
    if (pos === null || !input.current) return;
    pendingCaretRef.current = null;
    input.current.focus();
    try {
      input.current.setSelectionRange(pos, pos);
    } catch { /* Ignore in non-supporting environments. */ }
    setCaret(pos);
  }, [draft]);

  useEffect(() => {
    if (!mentionMatch || mentionMatch.trigger !== '@' || !nativeAvailable || !projectPath || typeof api.workspaceSearch !== 'function') {
      setRawFilePaths([]);
      return;
    }
    const query = normalizeMentionPath(mentionMatch.query);
    let cancelled = false;
    const timer = setTimeout(() => {
      void api.workspaceSearch(query || '.', projectPath).then(res => {
        if (cancelled) return;
        const files = (res?.results ?? [])
          .filter(item => item.kind !== 'directory')
          .map(item => item.path);
        setRawFilePaths(files);
      }).catch(() => { if (!cancelled) setRawFilePaths([]); });
    }, 100);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [mentionMatch?.trigger, mentionMatch?.query, projectPath]);

  useEffect(() => {
    const wantsSkills = (mentionMatch?.trigger === '$' || slashSkillQuery !== null) && skillCatalog === null;
    if (!wantsSkills || !nativeAvailable || typeof api.listSkills !== 'function') return;
    let cancelled = false;
    void api.listSkills().then(list => {
      if (!cancelled) setSkillCatalog(Array.isArray(list) ? list : []);
    }).catch(() => { if (!cancelled) setSkillCatalog([]); });
    return () => { cancelled = true; };
  }, [mentionMatch?.trigger, slashSkillQuery, skillCatalog]);

  const connectedAgent = activeHarness !== 'lmcode';
  const slashPopoverRef = useRef<HTMLDivElement>(null);
  const mentionPopoverRef = useRef<HTMLDivElement>(null);
  const slashItems = useMemo(() => {
    const available = connectedAgent ? slashMatches.filter(availableToConnectedAgents) : slashMatches;
    const commands = available.map(command => ({
      kind: 'command' as const,
      key: command.command,
      command,
      label: command.command,
      tag: undefined as string | undefined,
      description: singleLineText(command.description),
    }));
    // LM Code's skills run in its own API loop. A connected agent has its own.
    if (slashSkillQuery === null || connectedAgent) return commands;
    const skills = (skillCatalog ?? [])
      .filter(s => `${s.id} ${s.description}`.toLowerCase().includes(slashSkillQuery))
      .slice(0, 6)
      .map(skill => ({
        kind: 'skill' as const,
        key: `skill:${skill.id}`,
        skillId: skill.id,
        label: `/${skill.id}`,
        tag: 'Skill',
        description: singleLineText(skill.description),
      }));
    return [...commands, ...skills];
  }, [slashMatches, slashSkillQuery, skillCatalog, connectedAgent]);
  const showSlashPopover = !generating && !loading && slashItems.length > 0 && slashDismissedFor !== draft;
  const activeSlashIndex = slashItems.length ? Math.min(slashIndex, slashItems.length - 1) : 0;

  const mentionSuggestions = useMemo<{ label: string; detail?: string; inChat?: boolean }[]>(() => {
    if (!mentionMatch) return [];
    if (mentionMatch.trigger === '@') {
      if (!projectPath) return [];
      return rankWorkspaceSuggestions(rawFilePaths, mentionMatch.query, knownFiles, 8).map(item => {
        const { dir } = formatMentionPath(item.path);
        return { label: item.path, detail: dir, inChat: item.inChat };
      });
    }
    if (connectedAgent) return [];
    const q = mentionMatch.query.toLowerCase();
    return (skillCatalog ?? [])
      .filter(s => `${s.id} ${s.description}`.toLowerCase().includes(q))
      .slice(0, 8)
      .map(s => ({ label: s.id, detail: singleLineText(s.description) }));
  }, [mentionMatch, projectPath, rawFilePaths, knownFiles, skillCatalog, connectedAgent]);

  const showNoProjectMentionHint = !showSlashPopover && !loading && mentionMatch?.trigger === '@' && !projectPath && mentionDismissedFor !== draft;
  const showMentionPopover = !showSlashPopover && !loading && Boolean(mentionMatch) && mentionSuggestions.length > 0 && mentionDismissedFor !== draft;
  const activeMentionIndex = mentionSuggestions.length ? Math.min(mentionIndex, mentionSuggestions.length - 1) : 0;

  useEffect(() => {
    if (!showSlashPopover) return;
    const active = slashPopoverRef.current?.querySelector<HTMLElement>('.kw-slash-option.is-active');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  }, [showSlashPopover, activeSlashIndex]);

  useEffect(() => {
    if (!showMentionPopover) return;
    const active = mentionPopoverRef.current?.querySelector<HTMLElement>('.kw-slash-option.is-active');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  }, [showMentionPopover, activeMentionIndex]);

  function openSketchPadFromDraft() {
    setSketchError('');
    setAttachmentError('');
    const cleaned = stripLeadingSketchCommand(draft);
    if (cleaned !== draft) setDraft(cleaned);
    setSketchOpen(true);
  }

  function applySlashItem(item: (typeof slashItems)[number]) {
    if (item.kind === 'skill') {
      setDraft(`$${item.skillId} `);
      input.current?.focus();
      return;
    }
    const cmd: KnowledgeSlashCommand = item.command;
    if (cmd.action === 'sketch') {
      openSketchPadFromDraft();
      return;
    }
    if (cmd.action === 'plan') {
      onTogglePlanMode?.(!planMode);
      setDraft('');
      input.current?.focus();
      return;
    }
    if (cmd.action === 'compact') {
      setDraft('');
      void handleCompact();
      input.current?.focus();
      return;
    }
    setDraft(`${cmd.command} `);
    input.current?.focus();
  }

  function insertShortcut(key: '@' | '$' | '/') {
    const el = input.current;
    const pos = el?.selectionStart ?? draft.length;
    const before = draft.slice(0, pos);
    const after = draft.slice(el?.selectionEnd ?? pos);
    const leadSpace = before && !/\s$/.test(before) ? ' ' : '';
    const next = `${before}${leadSpace}${key}${after}`;
    pendingCaretRef.current = before.length + leadSpace.length + key.length;
    setDraft(next);
    el?.focus();
  }

  function applyMention(item: { label: string }) {
    if (!mentionMatch) return;
    const before = draft.slice(0, mentionMatch.start);
    const after = draft.slice(mentionMatch.end);
    const inserted = `${mentionMatch.trigger}${item.label}`;
    const trailing = after && /^\s/.test(after) ? '' : ' ';
    const next = `${before}${inserted}${trailing}${after}`;
    pendingCaretRef.current = before.length + inserted.length + trailing.length;
    setDraft(next);
    input.current?.focus();
  }

  useEffect(() => {
    setSlashIndex(0);
    setMentionIndex(0);
    if (slashDismissedFor && slashDismissedFor !== draft) {
      setSlashDismissedFor(null);
    }
    if (mentionDismissedFor && mentionDismissedFor !== draft) {
      setMentionDismissedFor(null);
    }
  }, [draft, slashDismissedFor, mentionDismissedFor]);
  const [preflightIssue, setPreflightIssue] = useState('');
  const [contextPreview, setContextPreview] = useState<{ owner: string; breakdown: PreflightBreakdown } | null>(null);
  const preflight = contextPreview?.owner === draftOwner ? contextPreview.breakdown : undefined;
  const [compacting, setCompacting] = useState(false);
  const [compactionNotice, setCompactionNotice] = useState<string | null>(null);
  const [preflightRevision, setPreflightRevision] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const browsingTurns = useRef(false);
  const navigateTurn = useCallback((target: HTMLElement) => {
    const viewport = scroll.current;
    if (!viewport) return;
    const top = Math.max(0, viewport.scrollTop + target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 20);
    // A short thread may already be at the destination and emit no scroll event.
    browsingTurns.current = top < viewport.scrollHeight - viewport.clientHeight - 1;
    follow.current = !browsingTurns.current;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    viewport.scrollTo({ top, behavior: target.closest('.virtual-turns') || prefersReducedMotion() ? 'instant' : 'smooth' });
  }, []);
  const input = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(new Set<string>());
  const stash = usePromptStash(draftOwner, { draft, attachments, quotes },
    Boolean(loading || disabled || readingFiles), next => {
      setAttachmentError('');
      setAttachmentDrafts(current => ({ ...current, [draftOwner]: next.attachments }));
      setQuoteDrafts(current => ({ ...current, [draftOwner]: next.quotes }));
      setDraft(next.draft);
      setCaret(next.draft.length);
    }, () => input.current?.focus());
  const canStash = nativeAvailable && !!api.stashPrompt;

  async function handleCompact() {
    if (conversationKey === 'new' || compacting || loading || generating) return;
    setCompacting(true);
    setCompactionNotice(null);
    try {
      const outcome = await api.compactConversation(conversationKey);
      setCompactionNotice(outcome.note);
      setPreflightRevision(value => value + 1);
    } catch (e) {
      setCompactionNotice(errorMessage(e));
    } finally {
      setCompacting(false);
    }
  }

  const { lastPrompt, lastResponse, lastTool } = useMemo(() => {
    let prompt: Message | undefined;
    let response: Message | undefined;
    let tool: Message | undefined;
    for (let i = messages.length - 1; i >= 0 && (!prompt || !response || !tool); i -= 1) {
      const m = messages[i];
      if (!prompt && m.role === 'user') prompt = m;
      else if (!response && m.role === 'assistant') response = m;
      else if (!tool && m.role === 'tool') tool = m;
    }
    return { lastPrompt: prompt, lastResponse: response, lastTool: tool };
  }, [messages]);
  const canRetry = atLatest && lastPrompt && lastResponse && (
    ['error', 'interrupted'].includes(lastResponse.status) ||
    (lastTool && ['error', 'streaming'].includes(lastTool.status))
  );
  const windowRef = useRef<TurnWindow>(null);
  const { turns, ids: turnIds, activity: turnActivity, first, showEarlier, reveal } =
    useTranscript(messages, sessionActivity, conversationKey, searchHit, scroll, !atLatest);
  const revealTurn = useCallback((index: number) => {
    if (index < first) reveal(index);
    windowRef.current?.show(index);
  }, [first, reveal]);
  const find = useFindInThread({
    conversationKey, turns, busy: loading || generating, paging: Boolean(loadingOlderMessages),
    viewport: scroll, content: messagesRef, request: findRequest, openTranscript,
    showTurn: index => { follow.current = false; browsingTurns.current = true; revealTurn(index); },
  });
  const findTurn = find.turnIndex;
  const findText = findTurn >= 0 ? find.text : undefined;
  const resumableRuns = useMemo(() => {
    const lastSegments = new Map<string, SessionEvent>();
    for (const event of sessionActivity) {
      if (event.eventType !== 'turn_end') continue;
      const outcome = event.payload as TaskOutcome | null;
      const id = outcome?.taskId ?? outcome?.resumeTaskId;
      if (id) lastSegments.set(id, event);
    }
    return new Set([...lastSegments.values()].filter(event => (event.payload as TaskOutcome).resumeTaskId).map(event => event.runId));
  }, [sessionActivity]);
  const recoverable = atLatest && lastResponse?.status === 'error' && sessionActivity.some(event => {
    if (event.eventType !== 'turn_end') return false;
    const payload = event.payload as { messageId?: string; recoveryAvailable?: boolean };
    return payload.messageId === lastResponse.id && payload.recoveryAvailable === true;
  });



  // Buttons rendered by generated UI submit a follow-up like a typed message.
  const sendFromUi = useCallback((text: string) => {
    if (!text.trim() || !ready || generating || loading || disabled || submitting.current.has(draftOwner)) return;
    void onSend(text);
  }, [ready, generating, loading, disabled, onSend, draftOwner]);

  // Canvas: extract fenced artifacts lazily on demand (or while the fallback
  // CanvasPanel is open) instead of rescanning and JSON-parsing the full
  // conversation on every streamed token.
  const canvasMessagesRef = useRef(messages);
  canvasMessagesRef.current = messages;
  const [canvasSel, setCanvasSel] = useState<{ group: string; version: number } | null>(null);
  const canvasArtifacts = useMemo(() => (canvasSel ? extractArtifacts(messages) : []), [canvasSel, messages]);
  const canvasVersions = canvasSel ? artifactVersions(canvasArtifacts, canvasSel.group) : [];
  const canvasArtifact = canvasSel && canvasVersions.length
    ? canvasVersions[Math.min(canvasSel.version, canvasVersions.length) - 1]
    : null;
  // Switching conversations closes the canvas — its artifacts belong to this thread.
  useEffect(() => { setCanvasSel(null); }, [conversationKey]);
  // Stable identity so memoized message bodies are not re-parsed per turn.
  const openCanvas = useCallback((code: string, language: string) => {
    const allArtifacts = extractArtifacts(canvasMessagesRef.current);
    const artifact = findArtifact(allArtifacts, code, language);
    if (!artifact) return;
    if (sidebarRef.current) {
      const versions = artifactVersions(allArtifacts, artifact.groupKey);
      sidebarRef.current.openDocument({
        kind: 'document',
        title: artifact.title,
        content: artifact.code,
        language: artifact.language || null,
        canvas: {
          artifactId: artifact.id,
          groupKey: artifact.groupKey,
          canvasKind: artifact.kind,
          version: artifact.version,
          versionCount: versions.length,
          conversationId: conversationKey === 'new' ? undefined : conversationKey,
          messageId: artifact.messageId,
          versions: versions.map(item => ({
            id: item.id,
            title: item.title,
            kind: item.kind,
            language: item.language,
            code: item.code,
            version: item.version,
            messageId: item.messageId,
          })),
        },
      });
      return;
    }
    setCanvasSel({ group: artifact.groupKey, version: artifact.version });
  }, [conversationKey]);
  const transcriptActions = useRef({ sendFromUi });
  transcriptActions.current = { sendFromUi };
  const sendTranscriptPrompt = useCallback((text: string) => transcriptActions.current.sendFromUi(text), []);

  async function retry() {
    if (!lastPrompt || !ready || generating || loading || disabled || submitting.current.has(draftOwner)) return;
    submitting.current.add(draftOwner);
    try {
      await onSend(lastPrompt.content);
    } catch {
      /* App retains and displays the send error. */
    } finally {
      submitting.current.delete(draftOwner);
    }
  }

  const handleTranscriptScroll = useCallback(() => {
    const element = scroll.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    if (distance <= 1) browsingTurns.current = false;
    const isNearBottom = distance <= 1 || (!browsingTurns.current && distance < 120);
    follow.current = isNearBottom;
    setShowJumpToLatest(prev => (prev === !isNearBottom ? prev : !isNearBottom));
  }, []);

  useLayoutEffect(() => {
    follow.current = true;
    browsingTurns.current = false;
    setShowJumpToLatest(false);
  }, [conversationKey]);

  useLayoutEffect(() => {
    if (searchHit) follow.current = false;
  }, [conversationKey, searchHit]);

  // One writer, before paint. Token changes that don't resize the transcript
  // should never force a synchronous layout or interrupt a user's scroll.
  useLayoutEffect(() => {
    const viewport = scroll.current;
    const content = messagesRef.current;
    if (!viewport || !content) return;
    const align = () => {
      if (!follow.current || browsingTurns.current) return;
      const bottom = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      if (Math.abs(viewport.scrollTop - bottom) > 1) viewport.scrollTop = bottom;
    };
    align();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(align);
    observer.observe(content);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [conversationKey, loading, Boolean(messages.length || generating || pendingTurn)]);

  const lastHeightMeasureRef = useRef<{ key: string; lines: number; len: number }>({ key: '', lines: 0, len: 0 });
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    // Empty draft resets to CSS min-height without forcing a scrollHeight read.
    if (!draft) {
      lastHeightMeasureRef.current = { key: conversationKey, lines: 0, len: 0 };
      if (el.style.height) el.style.height = '';
      return;
    }
    let lines = 1;
    for (let i = 0; i < draft.length; i++) if (draft.charCodeAt(i) === 10) lines++;
    const prev = lastHeightMeasureRef.current;
    // Skip forced synchronous layout when editing within the same short line count.
    if (prev.key === conversationKey && prev.lines === lines && Math.abs(draft.length - prev.len) < 12 && draft.length < 72 && el.style.height) {
      return;
    }
    lastHeightMeasureRef.current = { key: conversationKey, lines, len: draft.length };
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draft, conversationKey]);

  useEffect(() => {
    let disposed = false;
    if (activeHarness !== 'lmcode') { setContextPreview(null); setPreflightIssue(''); return; }
    const draftWithQuotes = prependQuotesToDraft(draft, quotes);
    if ((!draftWithQuotes.trim() && !attachments.length) || !ready || loading || generating) {
      setContextPreview(null); setPreflightIssue('');
      return;
    }
    const timer = setTimeout(() => {
      let payload: string;
      try { payload = composeMessage(draftWithQuotes, attachments); } catch { return; }
      void api.contextPreflight(conversationKey === 'new' ? null : conversationKey, payload, preset, connectorIds, connectorTools, planMode, reasoningMode, presentation.effectiveMode, draftProjectId).then(result => {
        if (disposed) return;
        if (result.available && result.breakdown) setContextPreview({ owner: draftOwner, breakdown: result.breakdown });
        setPreflightIssue(!result.available && result.reason?.includes('at most 64 tools') ? result.reason : '');
      }).catch(() => { if (!disposed) setContextPreview(null); });
    }, 400);
    return () => { disposed = true; clearTimeout(timer); };
  }, [activeHarness, draft, quotes, attachments, ready, loading, generating, conversationKey, draftOwner, draftProjectId, connectorIds, connectorTools, preset, planMode, reasoningMode, modelIdentity, preflightRevision, presentation.effectiveMode]);

  const canSteer = liveSteering && !attachments.some(file => file.imageUrl || file.mediaUrl);
  const steerDefault = chatSettings.followUpBehavior === 'steer';
  async function submit(steer = steerDefault) {
    if (stash.notice || stash.error) stash.dismiss();
    const parsedSlash = parseLeadingSlashCommand(draft);
    if (parsedSlash?.command.action === 'sketch') {
      openSketchPadFromDraft();
      return;
    }
    // Agents have their own /compact; it must reach them as typed.
    if (!generating && !connectedAgent && parsedSlash?.command.action === 'compact') {
      setDraft('');
      void handleCompact();
      return;
    }
    let effectiveDraft = draft;
    let planModeOverride: boolean | undefined;
    if (!generating && parsedSlash?.command.action === 'plan') {
      if (!parsedSlash.rest) {
        onTogglePlanMode?.(!planMode);
        setDraft('');
        input.current?.focus();
        return;
      }
      onTogglePlanMode?.(true);
      planModeOverride = true;
      effectiveDraft = parsedSlash.rest;
    }
    const draftWithQuotes = prependQuotesToDraft(effectiveDraft, quotes);
    if ((!draftWithQuotes.trim() && !attachments.length) || reading.current || loading || disabled) return;
    if (generating ? !onFollowUp : !ready || preflightIssue || submitting.current.has(draftOwner)) return;
    let content: string;
    try {
      content = composeMessage(draftWithQuotes, attachments);
    } catch (error) {
      setAttachmentError((error as Error).message);
      return;
    }
    const originalDraft = draft;
    const originalQuotes = quotes;
    setAttachmentError('');
    setAttachmentDrafts(current => ({ ...current, [draftOwner]: [] }));
    if (originalQuotes.length > 0) {
      setQuoteDrafts(current => {
        const next = { ...current };
        delete next[draftOwner];
        return next;
      });
    }
    setDraft('');
    if (generating) {
      onFollowUp?.(content, steer);
      return;
    }
    submitting.current.add(draftOwner);
    try {
      if (planModeOverride !== undefined) {
        await onSend(content, { planMode: planModeOverride });
      } else {
        await onSend(content);
      }
    } catch (error) {
      const owner = error && typeof error === 'object' && 'conversationId' in error && typeof error.conversationId === 'string' ? error.conversationId : draftOwner;
      if (onRestoreDraft) onRestoreDraft(owner, originalDraft);
      else if (latestDraftOwner.current === draftOwner) setDraft(current => current || originalDraft);
      setAttachmentDrafts(current => ({ ...current, [owner]: attachments }));
      if (originalQuotes.length > 0) {
        setQuoteDrafts(current => ({ ...current, [owner]: current[owner]?.length ? current[owner] : originalQuotes }));
      }
    } finally {
      submitting.current.delete(draftOwner);
    }
    if (latestDraftOwner.current === draftOwner) input.current?.focus();
  }

  const account = externalHarnesses?.find(status => status.id === activeHarness);
  const external = connectedAgent;
  const accountName = account?.name || activeHarness;
  const connected = externalHarnesses?.filter(status => status.connected && status.enabled) ?? [];
  const railHarnesses = useMemo(
    () =>
      (externalHarnesses ?? []).filter(
        item =>
          item.enabled &&
          (item.connected || item.verificationRequired || (item.installed && transientAgentError(item.error))),
      ),
    [externalHarnesses],
  );
  const accountBadges = useMemo(() => computeAccountBadges(railHarnesses), [railHarnesses]);
  const selectedApiProvider = !external && modelSelection?.providerId
    ? providers?.find(p => p.id === modelSelection.providerId)
    : undefined;
  const activeModelDriver = external
    ? account?.driver ?? activeHarness
    : modelSelection?.providerId
      ? resolveApiProviderBrand(selectedApiProvider)
      : 'lmcode';
  const activeModelBadge = external ? accountBadges.get(activeHarness) ?? null : null;
  const resolvedActiveModel = external
    ? resolveModelInfo(externalHarnesses, activeHarness, activeHarnessModel)
    : undefined;
  const activeEffortCode = resolvedActiveModel?.supportedEfforts.length
    ? activeHarnessEffort || resolvedActiveModel.defaultEffort || ''
    : '';
  const activeEffortDisplay = activeEffortCode
    ? COMPACT_EFFORT_LABELS[activeEffortCode] ?? activeEffortCode
    : '';
  const shortModelDisplay = formatCompactModelName(modelLabel.replace(/^.*? · /, ''));
  const chooseAgent = () => connected.length ? openPicker(connected[0].id) : onConfigureHarnesses?.();
  // Provider heartbeats accompany every text and reasoning delta.
  const heartbeat = external && liveActivity?.activity === `Running ${accountName}…`;
  const waiting = liveActivity?.state === 'awaiting_approval' || liveActivity?.state === 'queued';
  const genericActivity = !waiting && isModelActivity(liveActivity?.activity, external ? accountName : undefined);
  const currentTurn = turns[turns.length - 1] ?? [];
  const streamingAnswer = [...currentTurn].reverse().find(message => message.role === 'assistant' && message.status === 'streaming');
  const answerHasText = Boolean(streamingAnswer?.content.trim());
  const reasoningIsVisible = genericActivity && Boolean(streamingAnswer?.reasoning.trim()) && !answerHasText;
  const currentEvents = turnActivity[turns.length - 1];
  const currentItems = useMemo(() => reduceTurnItems(currentEvents ?? []), [currentEvents]);
  const currentToolMessages = useStableList(currentTurn.filter(message => message.role === 'tool'));
  const currentTools = useMemo(() => activityTools(currentEvents ?? [], currentToolMessages, currentItems, generating), [currentEvents, currentToolMessages, currentItems, generating]);
  const awaitingApproval = currentTools.some(tool => tool.status === 'streaming' && toolRecord(tool).request?.decision === 'pending');
  const working = generating && (currentTools.some(tool => tool.status === 'streaming') ||
    currentItems.some(item => item.kind === 'tool' && item.status === 'running'));
  // Native chat can report the same action through its status and tool stream.
  // Keep the status available until the corresponding transcript row arrives.
  const toolStatus = /^(Executing|Running|Finished) (\S+)$/.exec(liveActivity?.activity ?? '');
  const toolIsActive = toolStatus?.[1] !== 'Finished';
  const toolPhase = /^executing[ _]?tools$/i.test(liveActivity?.state ?? '');
  const runningCommand = !genericActivity && !waiting && toolIsActive && (toolStatus
    ? toolKindOf(toolStatus[2].replace(/[… .]+$/, '')) === 'command'
    : toolPhase || /^Running /i.test(liveActivity?.activity ?? ''));
  const toolInProgress = generating && !isHome && !waiting && (working || toolPhase || runningCommand);
  const toolStatusCovered = toolStatus && !isPlanStateTool(toolStatus[2]) && currentTools.some(message => {
    if ((message.status === 'streaming') !== toolIsActive) return false;
    const record = toolRecord(message);
    return (record.request ?? record).name === toolStatus[2];
  });
  const showLiveStatus = generating && !toolStatusCovered && !awaitingApproval &&
    !(working && (genericActivity || toolPhase || runningCommand || liveActivity?.activity?.startsWith('Running '))) &&
    !(genericActivity && (answerHasText || reasoningIsVisible));
  const betweenTools = genericActivity && currentTools.length > 0;
  const phase = !genericActivity && liveActivity?.state ? activityStateLabel(liveActivity.state) : '';
  const liveLabel = waiting ? liveActivity?.activity || phase
    : betweenTools ? 'Working'
    : heartbeat || liveActivity?.activity?.startsWith('Thinking') ? 'Thinking'
    : genericActivity ? 'Writing the answer' : liveActivity?.activity?.replace(/^(Running|Executing)\s+/i, '') || 'Working';

  const isDropActive = dragging || externalDragActive;

  // Draft edits and composer popovers do not alter the visible transcript.
  const transcriptRows = useMemo(() => (
    <Suspense fallback={<p role="status">Loading messages…</p>}>
      <VirtualTurns key={conversationKey} ref={windowRef} viewport={scroll} turns={turns} ids={turnIds} first={first} hit={searchHit} targetId={sourceToolId} onHitShown={loading ? undefined : onSearchHitShown}>
        {(turn, turnIndex) => {
          const latest = atLatest && turnIndex === turns.length - 1;
          const events = turnActivity[turnIndex];
          const previousUserCreatedAt = turnIndex > 0 ? turns[turnIndex - 1].find(message => message.role === 'user')?.createdAt : undefined;
          const canResume = !generating && !pendingTurn && (latest || events.some(event => event.eventType === 'turn_end' && resumableRuns.has(event.runId)));
          return <ConversationTurn findText={turnIndex === findTurn ? findText : undefined} searchHit={searchHit && turn.some(m => m.id === searchHit) ? sourceToolId ?? searchHit : undefined} key={turn[0].id} liveItems={latest ? currentItems : undefined} liveTools={latest ? currentTools : undefined} messages={turn} events={events} run={latest ? latestRun : undefined} latest={latest} generating={generating && latest} waiting={latest && (waiting || awaitingApproval)} canAct={ready && !generating && !loading && !disabled} canFork={!generating && !loading && !disabled} forkBusy={forkBusy} workspacePath={projectPath} knownFiles={knownFiles} previousUserCreatedAt={previousUserCreatedAt} onSendPrompt={sendTranscriptPrompt} onOpenCanvas={openCanvas} onOpenFile={onOpenFile} onOpenReview={onOpenReview} onForkMessage={onForkMessage} onResume={canResume ? onResume : undefined} />;
        }}
      </VirtualTurns>
    </Suspense>
  ), [
    conversationKey, turns, turnIds, first, findTurn, findText, searchHit, sourceToolId, loading, onSearchHitShown, turnActivity,
    generating, pendingTurn, resumableRuns, currentItems, currentTools, latestRun, waiting,
    awaitingApproval, atLatest, ready, disabled, forkBusy, projectPath, knownFiles, sendTranscriptPrompt,
    openCanvas, onOpenFile, onOpenReview, onForkMessage, onResume,
  ]);

  return (
    <ImageLightboxAttachContext.Provider value={attachEditedImage}>
    <div
      className="chat-shell"
      id="active-session-content"
      role="tabpanel"
      aria-label="Active thread"
      data-drop-zone="chat"
      data-drop-active={isDropActive ? 'true' : undefined}
      onPaste={handlePaste}
      onKeyDown={handlePasteShortcut}
      onDragEnter={event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        setDragging(true);
      }}
      onDragLeave={event => {
        if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget as Node)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        dragDepth.current = 0;
        setDragging(false);
        const droppedFiles = extractDroppedFiles(event.dataTransfer);
        if (droppedFiles.length) void attach(droppedFiles);
      }}
    >
    {isDropActive && (
      <div className="drop-overlay" aria-live="polite">
        <div className="drop-overlay-card">
          <Upload size={22} aria-hidden="true" />
          <strong>Drop files, images, PDFs, or folders</strong>
          <span>Files attach to your message · Folders open as workspace</span>
        </div>
      </div>
    )}
    <div className={`chat-layout ${isHome ? 'chat-home' : ''}`} style={{ position: 'relative' }}>
      <div className={`chat-content${isHome ? '' : ' chat-transcript'}`}
        onKeyDown={event => {
          if (event.key !== 'Escape' || event.defaultPrevented || !generating || (event.target as Element).closest('dialog, [role="dialog"]')) return;
          event.preventDefault();
          onCancel();
        }}
      >
      <FindBar find={find} onClosed={() => input.current?.focus()} />
      {!loading && turns.length > 1 && <TurnNavigator
        key={conversationKey}
        turns={turns}
        activity={turnActivity}
        scrollRef={scroll}
        messagesRef={messagesRef}
        first={first}
        reveal={revealTurn}
        onNavigate={navigateTurn}
      />}
      <div
        className="chat-scroll"
        ref={scroll}
        role={isHome ? undefined : 'region'}
        aria-label={isHome ? undefined : 'Thread transcript'}
        tabIndex={isHome ? undefined : 0}
        onClickCapture={event => {
          const target = event.target as HTMLElement;
          const summary = target.closest('summary');
          if (target.closest('.activity-batch-toggle[aria-expanded=false], .turn-work-toggle[aria-expanded=false], .file-changes-more, .file-changes-summary-btn') ||
            (summary && !target.closest('button, a') && !summary.parentElement?.matches('[open]:not([data-closing])'))) {
            follow.current = false;
            // Measure once the row has finished opening. Short disclosures
            // often still fit; one frame in, every disclosure would.
            const messages = messagesRef.current;
            requestAnimationFrame(() => messages && afterMotion(messages, () => {
              if (scroll.current && !follow.current) handleTranscriptScroll();
            }));
          }
        }}
        onWheel={event => {
          if (event.deltaY < 0 && event.currentTarget.scrollTop > 0 &&
              !(event.target as Element).closest('.activity-history-list, .terminal-viewport, .code-block-pre')) {
            browsingTurns.current = true;
            follow.current = false;
          }
        }}
        onScroll={handleTranscriptScroll}
      >
        {loading ? (
          <p className="loading-state" role="status">Opening thread…</p>
        ) : messages.length || generating || pendingTurn ? (
          <div className="messages" ref={messagesRef}>
            {hasEarlier && <div className="earlier-activity">
              <button type="button" className="secondary" disabled={loadingEarlier} onClick={loadEarlier}>{loadingEarlier ? 'Loading earlier activity…' : 'Load earlier activity'}</button>
              {historyError && <p role="status">{historyError}</p>}
            </div>}
            {first === 0 && loadOlderMessages && <div className="earlier-activity">
              <button className="secondary" type="button" disabled={loadingOlderMessages || generating} onClick={() => {
                follow.current = false;
                showEarlier();
                void loadOlderMessages();
              }}>{loadingOlderMessages ? 'Loading earlier messages…' : 'Load earlier messages'}</button>
            </div>}
            {first > 0 && <div className="earlier-activity">
              <button className="secondary" type="button" onClick={() => { follow.current = false; showEarlier(); }}>
                Show earlier messages ({first} turns)
              </button>
            </div>}
            {transcriptRows}
            {loadNewerMessages && <div className="earlier-activity">
              <button className="secondary" type="button" disabled={loadingOlderMessages || generating} onClick={()=>void loadNewerMessages()}>Load newer messages</button>
            </div>}
            {pendingTurn && !generating && <Suspense fallback={<p role="status">Loading saved request…</p>}><section className="saved-request" aria-label="Saved unsent request">
              <h2>This message was not sent</h2>
              <p>{ready ? 'It is saved here, ready to send.' : 'It is saved here. Connect an account or choose a model below to send it.'}</p>
              <div className="saved-request-body"><MessageBody message={{ id: pendingTurn.id, conversationId: pendingTurn.conversationId, role: 'user', content: pendingTurn.content, reasoning: '', status: 'complete', createdAt: pendingTurn.createdAt }} /></div>
              <div className="saved-request-actions">
                <button type="button" className="primary" aria-label="Send saved request" disabled={!ready || loading || recoveryBusy} onClick={onRecoverPending}>Send now</button>
                <button type="button" className="secondary" disabled={loading || recoveryBusy} aria-label="Discard saved request" onClick={onDiscardPending}>Discard</button>
              </div>
            </section></Suspense>}
            {showLiveStatus && (
              <div className="activity-live" data-between-tools={betweenTools} role="status">
                {genericActivity || waiting || !(toolPhase || toolStatus || runningCommand) ? <>
                  {genericActivity && <ThinkingIndicator />}
                  <span className="activity-live-text">{liveLabel}</span>
                  {waiting && phase && !liveLabel.toLowerCase().startsWith(phase.toLowerCase()) && <span className="activity-badge">{phase}</span>}
                </> : <LiveToolRow key={liveLabel} kind={runningCommand ? 'command' : 'tool'} label={liveLabel} />}
              </div>
            )}
          </div>
        ) : (
          <div className="welcome">
            <ChatMark />
            <h1 aria-label="New thread">What are we working on?</h1>
          </div>
        )}
      </div>
      <SelectionQuoteToolbar
        containerRef={messagesRef}
        scrollRef={scroll}
        conversationKey={conversationKey}
        onQuote={addQuote}
        onSideQuestion={onSideQuestion}
      />
      {!isHome && planMode && <footer className="transcript-status" aria-label="Transcript status">
        <span className="composer-plan-label">Plan before acting</span>
      </footer>}
      {!isHome && !loading && (showJumpToLatest || !atLatest) && (
        <button
          type="button"
          className={`transcript-jump${generating ? ' is-running' : ''}`}
          aria-label="Jump to latest message"
          title="Jump to latest message"
          data-running={generating ? 'true' : undefined}
          onClick={() => {
            if (!scroll.current) return;
            if (!atLatest) {
              browsingTurns.current = false;
              follow.current = true;
              void openTranscript?.();
              return;
            }
            scroll.current.scrollTo({ top: scroll.current.scrollHeight, behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
            browsingTurns.current = false;
            follow.current = true;
            setShowJumpToLatest(false);
          }}
        >
          {generating && (
            <span className="transcript-jump-dots" aria-hidden="true" ref={pauseHiddenMotion}>
              <span />
              <span />
              <span />
            </span>
          )}
          <span className="transcript-jump-arrow" aria-hidden="true">
            <ArrowDown size={17} strokeWidth={1.9} />
          </span>
        </button>
      )}
      </div>

      <div className="composer-region">
        {atLatest && latestRun?.status === 'failed' && latestRun.conversationId === conversationKey && latestRun.modelProvider === activeHarness
          && activeHarness && onQuotaSnooze && !generating && /usage limit|rate limit|quota exceeded/i.test(latestRun.error ?? '')
          && messages[messages.length - 1]?.status === 'error' &&
          <QuotaRecovery key={latestRun.id} run={latestRun} account={activeHarness}
            blocked={!!(currentTools.length || currentItems.some(item => item.kind === 'tool') || voiceActive || pendingTurn || awaitingApproval || disabled || loading || !ready || draft || attachments.length || quotes.length || followUps.length || planMode || (latestRun.modelId && activeHarnessModel && latestRun.modelId !== activeHarnessModel))}
            onSend={() => onSend('Continue')} onSnooze={onQuotaSnooze} />}
        {chatNotice && <div className="setup-hint" role="status">{chatNotice}</div>}
        {chatError && (
          <div className="error-banner composer-error" role="alert">
            <span title={chatError}>{friendlyResponseError(chatError).summary}</span>
            {onDismissError && (
              <button type="button" className="icon-button" onClick={onDismissError} aria-label="Dismiss error">
                <X size={16} />
              </button>
            )}
          </div>
        )}
        {canRetry && !generating && (
          <div className="setup-hint">
            {recoverable && onContinueFailed && <button disabled={!ready || loading || disabled} onClick={() => onContinueFailed(lastResponse.id)}>Continue from saved results</button>}
            <span>Retry sends the last prompt as a new message. Enabled tool actions may run again.</span>
            <button disabled={!ready || loading || disabled} onClick={() => void retry()}>Retry last prompt</button>
          </div>
        )}
        {!ready && !loading && !generating && (
          <ComposerSetupHint refreshing={refreshingHarnesses} external={external} account={account} accountName={accountName}
            hasAgents={connected.length > 0} selectionIssue={Boolean(selectionIssue)} onChooseModel={() => openPicker(activeHarness)} onChooseAgent={chooseAgent}
            onRefresh={onRefreshHarnesses} onManageAccounts={onConfigureHarnesses && (() => onConfigureHarnesses(activeHarness))} onAddProvider={onConfigureApi ?? onConfigure} />
        )}
        <div className="codex-composer-wrapper">
          {voicePanel}
          <PlanChecklist
            todos={todos}
            generating={generating}
            drafting={planMode && generating && todos.length === 0}
            conversationId={conversationKey}
          />
          <form
            className={`composer codex-composer-body ${isDropActive ? 'composer-dragging' : ''}`}
            style={{ position: 'relative' }}
            onSubmit={event => {
              event.preventDefault();
              void submit();
            }}
          >
            <input
              ref={fileInput}
              className="attachment-input"
              type="file"
              aria-label="Attach files"
              accept={attachmentAccept}
              multiple
              disabled={readingFiles || loading || disabled}
              onChange={event => {
                void attach(Array.from(event.target.files ?? []));
                event.target.value = '';
              }}
            />
            <ComposerQuotes quotes={quotes} onRemove={removeQuote} onEditEnd={() => input.current?.focus()}
              onComment={(id, comment) => setQuoteDrafts(current => ({ ...current, [draftOwner]: current[draftOwner].map(item =>
                item.id === id ? { ...item, comment } : item) }))} />
            <AttachmentChips files={attachments} disabled={readingFiles}
              onPreviewImage={file => setPreviewImage({ attachmentId: file.id, src: file.imageUrl!, alt: file.name })}
              onRemove={id => setAttachmentDrafts(current => ({ ...current, [draftOwner]: attachments.filter(item => item.id !== id) }))} />
            {stash.notice && <p role="status" className="stash-notice">{stash.notice}</p>}
            {stash.error && !stash.entries && <p role="alert" className="attachment-error">{stash.error}</p>}
            {attachmentError && <p className="attachment-error" role="alert">{attachmentError}</p>}
            {followUps.length > 0 && onChangeQueue && onPauseQueue && (
              <FollowUpQueue key={conversationKey} items={followUps} onChange={onChangeQueue}
                onSteer={generating && liveSteering && !awaitingApproval ? onSteerQueued : undefined}
                onPause={onPauseQueue} onResume={onResumeQueue} paused={Boolean(onResumeQueue)}
                warning={queueWarning} reason={queueReason} disabled={!ready || loading || disabled} />
            )}
            <ComposerMentions files={mentionedFiles} onOpenFile={onOpenFile} onRemove={raw => {
              setDraft(current => removeFileMention(current, raw));
              input.current?.focus();
            }} />
            {showNoProjectMentionHint && (
              <div className="kw-slash-popover" role="note" aria-label="Workspace files">
                <div className="kw-slash-empty">Open a project folder to mention workspace files with @.</div>
              </div>
            )}
            {showMentionPopover && mentionMatch && <MentionSuggestions ref={mentionPopoverRef} trigger={mentionMatch.trigger}
              items={mentionSuggestions} active={activeMentionIndex} onHover={setMentionIndex} onPick={applyMention} />}
            {showSlashPopover && <SlashSuggestions ref={slashPopoverRef} items={slashItems} active={activeSlashIndex}
              onHover={setSlashIndex} onPick={applySlashItem} />}
          <textarea
            ref={input}
            aria-label="Message"
            aria-activedescendant={showSlashPopover ? `kw-slash-opt-${activeSlashIndex}` : showMentionPopover ? `mention-opt-${activeMentionIndex}` : undefined}
            placeholder={planMode ? 'Describe the task to plan…' : generating ? (steerDefault ? (canSteer ? 'Steer now or queue a follow-up…' : 'Stop and send or queue a follow-up…') : 'Queue a follow-up…') : isHome ? 'Ask anything…' : 'Ask a follow-up…'}
            value={draft}
            rows={1}
            maxLength={100000}
            onBeforeInput={e => history.remember(e.currentTarget)}
            onPaste={e => history.remember(e.currentTarget)}
            onCut={e => history.remember(e.currentTarget)}
            onChange={e => {
              if (stash.notice || stash.error) stash.dismiss();
              history.record(e.currentTarget, (e.nativeEvent as InputEvent).inputType);
              setCaret(e.target.selectionStart ?? e.target.value.length);
            }}
            onClick={e => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onKeyUp={e => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onSelect={e => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onKeyDown={e => {
              if (canStash && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey &&
                  e.key.toLowerCase() === 's' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) void stash.run('shortcut');
                return;
              }
              if (history.keyDown(e)) return;
              if (showMentionPopover && !e.nativeEvent.isComposing) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setMentionIndex(i => (i + 1) % mentionSuggestions.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setMentionIndex(i => (i - 1 + mentionSuggestions.length) % mentionSuggestions.length);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setMentionDismissedFor(draft);
                  return;
                }
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                  e.preventDefault();
                  applyMention(mentionSuggestions[activeMentionIndex]);
                  return;
                }
              }
              if (showSlashPopover && !e.nativeEvent.isComposing) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashIndex(i => (i + 1) % slashItems.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashIndex(i => (i - 1 + slashItems.length) % slashItems.length);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSlashDismissedFor(draft);
                  return;
                }
                if (e.key === 'Tab') {
                  e.preventDefault();
                  applySlashItem(slashItems[activeSlashIndex]);
                  return;
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  const chosen = slashItems[activeSlashIndex];
                  if (chosen.kind === 'skill') {
                    e.preventDefault();
                    applySlashItem(chosen);
                    return;
                  }
                  const normalized = draft.trim().toLowerCase();
                  const isImmediateAction = chosen.command.action === 'sketch' || chosen.command.action === 'plan' || chosen.command.action === 'compact';
                  const exactMatch = normalized === chosen.command.command || (chosen.command.aliases ?? []).some(alias => normalized === `/${alias.toLowerCase()}`);
                  if (isImmediateAction || !exactMatch) {
                    e.preventDefault();
                    applySlashItem(chosen);
                    return;
                  }
                }
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                if (!generating && chatSettings.sendShortcut === 'modEnter' && !e.ctrlKey && !e.metaKey) return;
                e.preventDefault();
                void submit(e.ctrlKey || e.metaKey ? !steerDefault : steerDefault);
              }
            }}
          />
          {showModelPicker && (
            <div
              ref={modelPopover}
              className="composer-model-popover t3-model-picker-popover"
              style={modelPopoverStyle}
              role="dialog"
              aria-label="Select model"
            >
              <HarnessModelPicker
                externalHarnesses={externalHarnesses}
                externalHarnessConfig={externalHarnessConfig}
                initialAccount={pickerAccount}
                activeHarness={activeHarness}
                activeHarnessModel={activeHarnessModel}
                activeHarnessEffort={activeHarnessEffort}
                effortDisabled={generating || loading || disabled}
                preferredModel={preferredModel}
                onSelectHarnessSelection={onSelectHarnessSelection}
                onSetDefaultProvider={onSetDefaultProvider}
                onToggleFavorite={onToggleFavoriteModel}
                onRefreshHarnesses={onRefreshHarnesses}
                refreshingHarnesses={refreshingHarnesses}
                providers={providers}
                onSelectModel={onSelectModel}
                onConfigureHarnesses={onConfigureHarnesses}
                onConfigureApi={onConfigureApi}
                modelSelection={modelSelection}
                onConfigure={onConfigure}
                onClose={closeModelPicker}
              />
            </div>
          )}
          <div className="composer-bottom">
            <div className="composer-bottom-left">
              <ComposerTools
                disabled={disabled || loading}
                canAttach={!readingFiles}
                onAttach={() => fileInput.current?.click()}
                onStash={canStash && stash.hasPrompt ? () => void stash.run('save') : undefined}
                onOpenStash={canStash ? () => void stash.run('open') : undefined}
                onLiveVoice={!generating && !voicePanel ? onLiveVoice : undefined}
                onMention={nativeAvailable && projectPath ? () => insertShortcut('@') : undefined}
                onSkill={nativeAvailable && !connectedAgent ? () => insertShortcut('$') : undefined}
                onCommand={!draft && !generating ? () => insertShortcut('/') : undefined}
              />
              {stash.entries && <div className="composer-tools stash-anchor">
                <Suspense fallback={null}><PromptStashMenu stash={stash} /></Suspense>
              </div>}
              {!external && (!isHome || ready || contextUsage) && <ContextControl
                conversationId={conversationKey}
                busy={generating || loading}
                usage={contextUsage}
                preview={preflight}
                compacting={compacting}
                onCompact={messages.length > 2 ? () => void handleCompact() : undefined}
              />}
            </div>
            <div className="composer-actions composer-send">
              {!toolInProgress && composerPermissions}
              <div className="composer-model-group">
                <button
                  type="button"
                  ref={modelTrigger}
                  className={`composer-model ${showModelPicker ? 'is-open' : ''}`}
                  aria-label={modelLabel}
                  aria-expanded={showModelPicker}
                  aria-haspopup="dialog"
                  onClick={() => {
                    if ((providers && onSelectModel) || onSelectHarnessSelection) {
                      if (showModelPicker) closeModelPicker(); else openPicker();
                    } else {
                      onConfigure();
                    }
                  }}
                  title={`Choose model · ${modelLabel}${activeEffortDisplay ? ` · ${activeEffortDisplay}` : ''}`}
                  disabled={generating || loading || disabled}
                >
                  <span className="composer-model-driver" aria-hidden="true">
                    <ProviderIcon driver={activeModelDriver} size={17} badge={activeModelBadge} />
                  </span>
                  <span className="composer-model-label">{shortModelDisplay}</span>
                  {activeEffortDisplay && <span className="composer-model-effort">{activeEffortDisplay}</span>}
                </button>
              </div>
              {onToggleVoice && (
                <button
                  type="button"
                  className={`icon-button composer-voice-btn ${voiceActive || (voiceState && voiceState.phase !== 'idle' && voiceState.phase !== 'error') ? 'active' : ''}`}
                  aria-label="Live voice"
                  aria-pressed={voiceActive || Boolean(voiceState && voiceState.phase !== 'idle' && voiceState.phase !== 'error')}
                  title="Live voice (Alt+Shift+V)"
                  onClick={onToggleVoice}
                >
                  <Mic size={18} />
                </button>
              )}
              {paused && !generating && onResume && !pendingTurn && !turnActivity[turnActivity.length - 1]?.some(event => event.eventType === 'turn_end') && <button type="button" className="send-button" aria-label="Resume response" onClick={() => onResume()}><Play size={15} fill="currentColor" /></button>}
              {generating ? (
                <>
                  {onFollowUp && (draft.trim() || quotes.length > 0 || attachments.length > 0) && <>
                    <button type="button" className="icon-button composer-queue-btn" disabled={readingFiles || loading || disabled} aria-label="Queue follow-up" title={`Queue after this response (${steerDefault ? 'Ctrl + Enter' : 'Enter'})`} onClick={() => void submit(false)}>
                      <Clock size={15} />
                    </button>
                    <button type="button" className="send-button" disabled={readingFiles || loading || disabled} aria-label={canSteer ? 'Steer now' : 'Stop and send'} title={`${canSteer ? "Correct the running turn" : "Stop this response and send now"} (${steerDefault ? 'Enter' : 'Ctrl + Enter'})`} onClick={() => void submit(true)}>
                      <ArrowUp size={18} />
                    </button>
                  </>}
                  {!toolInProgress && <button type="button" className="send-button send-stop" aria-label="Stop response" onClick={onCancel}><Square size={15} fill="currentColor" /></button>}
                </>
              ) : (
                <button
                  className="send-button"
                  type="submit"
                  aria-label="Send message"
                  disabled={(!draft.trim() && !attachments.length && !quotes.length) || !ready || loading || disabled || readingFiles || Boolean(preflightIssue)}
                >
                  <ArrowUp size={18} />
                </button>
              )}
            </div>
          </div>
        </form>
          {showComposerMeta && (
            <div
              className="composer-meta-bar composer-footer-bar"
              data-has-workspace={projectName ? 'true' : 'false'}
            >
              <div className="composer-meta-group">
                <ProjectPicker
                  projects={projects}
                  activeProjectId={activeProjectId}
                  projectName={projectName}
                  projectPath={projectPath}
                  disabled={disabled}
                  nativeAvailable={nativeAvailable}
                  onSelectProject={onSelectProject}
                  onChooseProject={onChooseProject}
                  onError={setAttachmentError}
                />
                {planMode && (
                  <span className="composer-plan-label">
                    <span className="composer-plan-dot" aria-hidden="true" />
                    Plan before acting
                  </span>
                )}
              </div>
              {gitBranch && (
                <div className="composer-footer-right">
                  <span className="composer-branch-meta" title={`Git branch: ${gitBranch}`}>
                    <GitBranch size={13} strokeWidth={1.8} aria-hidden="true" />
                    <span>{gitBranch}</span>
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
        {compactionNotice && (
          <p className="composer-note compaction-notice" role="status">
            {compactionNotice}
          </p>
        )}
        {preflightIssue && <p className="composer-note" role="alert">{preflightIssue}</p>}
        {preflight?.presentation && <details className="composer-note"><summary>Visual response budget</summary><p>Separate formatting request: at least {preflight.presentation.minimumInputTokens.toLocaleString()} input tokens plus the original answer, with {preflight.presentation.responseReserve.toLocaleString()} output tokens reserved. The full request is checked before generation; text remains available if it does not fit.</p></details>}
        {preflight?.overflow && (
          <p className="composer-note" role="alert">
            <span className="context-overflow">{preflight.overflow}</span>
          </p>
        )}
      </div>
      {sketchOpen && (
        <Suspense fallback={null}>
          <SketchPad
            placement={isHome ? 'home' : 'transcript'}
            initialElements={sketchDrafts[draftOwner]}
            onDraftChange={handleSketchDraftChange}
            onConfirm={attachSketchResult}
            onClose={closeSketchPad}
            inlineError={sketchError}
          />
        </Suspense>
      )}
    </div>
    {canvasArtifact && (
      <Suspense fallback={null}>
        <CanvasPanel
          artifact={canvasArtifact}
          versionCount={canvasVersions.length}
          conversationId={conversationKey === 'new' ? undefined : conversationKey}
          onVersion={version => setCanvasSel({ group: canvasArtifact.groupKey, version })}
          onClose={() => setCanvasSel(null)}
          onFollowUp={sendFromUi}
        />
      </Suspense>
    )}
    {previewImage && (
      <ImagePreviewDialog
        open={true}
        src={activePreviewAttachment?.imageUrl ?? previewImage.src}
        alt={activePreviewAttachment?.name ?? previewImage.alt}
        editHistory={activePreviewAttachment?.imageEdit}
        onSaveEdit={
          activePreviewAttachment
            ? payload => {
                const targetId = activePreviewAttachment.id;
                const owner = latestDraftOwner.current;
                setAttachmentDrafts(current => ({
                  ...current,
                  [owner]: (current[owner] ?? EMPTY_ATTACHMENTS).map(item => {
                    if (item.id !== targetId || !item.imageUrl) return item;
                    const updated = applyImageEditSave(item.imageUrl, item.size, item.imageEdit, payload);
                    return { ...item, ...updated };
                  }),
                }));
                setPreviewImage(prev => (prev?.attachmentId === targetId ? { ...prev, src: payload.imageUrl } : prev));
              }
            : undefined
        }
        onRestoreVersion={
          activePreviewAttachment
            ? target => {
                const targetId = activePreviewAttachment.id;
                const owner = latestDraftOwner.current;
                setAttachmentDrafts(current => ({
                  ...current,
                  [owner]: (current[owner] ?? EMPTY_ATTACHMENTS).map(item => {
                    if (item.id !== targetId) return item;
                    const restored = restoreImageEditVersion(item.imageEdit, target);
                    if (!restored) return item;
                    return { ...item, ...restored };
                  }),
                }));
              }
            : undefined
        }
        onClose={() => setPreviewImage(null)}
      />
    )}
    </div>
    </ImageLightboxAttachContext.Provider>
  );
});
