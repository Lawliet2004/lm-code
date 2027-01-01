import { useCommands } from '../hooks/useKeybindings';
import { useRunAnnouncements } from '../hooks/useRunAnnouncements';
import { Streaming } from '../lib/responseStreaming';
import { hasMarkup } from '../lib/composerMarkup';
import { ComposerMirror } from './ComposerMirror';
import { resolveThreadSettings, useThreadSettings } from '../lib/threadSettings';
import { AttachmentChips } from './AttachmentChips';
import { FindBar } from './FindBar';
import { ComposerMentions, ComposerQuotes } from './ComposerChips';
import { ComposerSetupHint } from './ComposerSetupHint';
import { MentionSuggestions, SlashSuggestions } from './ComposerSuggestions';
import { useFindInThread } from '../hooks/useFindInThread';
import { VirtualTurns, type TurnWindow } from './VirtualTurns';
import { usePromptStash } from '../hooks/usePromptStash';
const PromptStashMenu = lazy(() => import('./PromptStashMenu').then(m => ({ default: m.PromptStashMenu })));
import type { AgentCommands } from '../hooks/useAgentCommands';
import { useComposerSuggestions } from '../hooks/useComposerSuggestions';
import { useNextPrompt } from '../hooks/useNextPrompt';
import { usePromptRecall } from '../hooks/usePromptRecall';
import { useDraftHistory } from '../hooks/useDraftHistory';
import { usePasteFiles } from '../hooks/usePasteFiles';
import { FollowUpQueue } from './FollowUpQueue';
import { ChatMark } from './ChatMark';
import { COMPACT_EFFORT_LABELS, computeAccountBadges, formatCompactModelName, resolveApiProviderBrand, resolveModelInfo, transientAgentError } from '../lib/providerHub';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import { Glide } from '../lib/glide';
import { toolRecord } from '../lib/toolActivity';
import { statusWords } from '../lib/toolWords';
import { reduceTurnItems } from '../lib/turnItems';
import { turnKey } from '../lib/turnKeys';
import { useTranscript } from '../hooks/useTranscript';
import { useStableList } from '../hooks/useStableList';
import { ImageLightboxAttachContext, type EditedImageAttachInput } from '../lib/imageAttach';
import { applyImageEditSave, restoreImageEditVersion } from '../lib/imageEdits';
import { ImagePreviewDialog } from './imageCode';
import { Suspense, lazy, type Dispatch, type SetStateAction, type ReactNode, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Clock, Mic, Play, Square, Upload, X } from 'lucide-react';
import { collectKnownFiles, sameFileMap } from '../lib/fileLinks';
import { useSidebarRouter } from '../lib/sidebarContext';
import { friendlyResponseError } from '../lib/friendlyError';
import { attachmentAccept, clipboardImageToFile, composeMessage, draftFromMessage, extractDroppedFiles, isFileDrag, readAttachment, type Attachment } from '../lib/attachments';
import { appSettings } from '../lib/appSettings';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { draftPlace, useNewThreadPlace } from '../lib/newThreadPlace';
import { prefersReducedMotion } from '../lib/appearance';
import { afterMotion, canAnimate } from '../lib/motion';
import type { Message, Project, ContextUsage, ModelSelection, ProviderConnection, PreflightBreakdown, ToolSelection, ExternalHarnessConfig, FavoriteModel, HarnessDetectionStatus, HarnessKind, HarnessSelectionChange, VoiceStateSnapshot } from '../lib/types';
import { HarnessModelPicker } from './HarnessModelPicker';
import { ProjectPicker } from './ProjectPicker';
import { WorkspaceChoice } from './WorkspaceChoice';
import { ComposerTools } from './ComposerTools';
import { activityTools } from '../lib/activityTools';
import { UsedUpNote, type AccountRest } from './UsedUpNote';
import { GuestSuggestions } from './GuestSuggestions';
import { useSessionActivity } from '../hooks/useSessionActivity';
import { isModelActivity, pauseHiddenMotion } from './ActivityIndicator';
import { LiveStatus } from './LiveStatus';
import type { LiveWords } from './ActivityTimeline';
import { ContextControl } from './ContextControl';
import { PlanChecklist, todosFromPlanEvents, useConversationTodos } from './PlanChecklist';
import { Presence } from './Presence';
import { TurnNavigator } from './TurnNavigator';
import { transcriptCode } from './transcriptCode';
const ConversationTurn = transcriptCode.component('ConversationTurn');
const MessageBody = transcriptCode.component('MessageBody');
const AlsoModels = lazy(() => import('./AlsoModels').then(m => ({ default: m.AlsoModels })));
const QuotaRecovery = lazy(() => import('./QuotaRecovery').then(m => ({ default: m.QuotaRecovery })));
const CanvasPanel = lazy(() => import('./CanvasPanel').then(m => ({ default: m.CanvasPanel })));
import { artifactVersions, extractArtifacts, findArtifact } from '../lib/canvas';
import type { PendingTurn, RunRecord, SessionEvent, TaskOutcome } from '../lib/types';
import { usePresentationMode } from '../hooks/usePresentationMode';
import { usePopoverFit } from '../hooks/usePopoverFit';
import { parseLeadingSlashCommand, stripLeadingSketchCommand, type KnowledgeSlashCommand } from '../knowledge/artifacts/slashCommands';
import { removeFileMention, type ThreadChoice } from '../lib/mentions';
import type { Reference } from '../lib/references';
import { useChatSettings } from '../lib/chatSettings';
import type { SketchElement, SketchRenderResult } from '../lib/sketch';
import { nextSketchFilename } from '../lib/sketchName';
const SketchPad = lazy(() => import('./SketchPad').then(module => ({ default: module.SketchPad })));
import { SelectionQuoteToolbar } from './SelectionQuoteToolbar';
import { MAX_QUOTES_PER_DRAFT, appendQuote, prependQuotesToDraft, type QuotedSelection } from '../lib/quotes';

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
  /** Other threads that a message can mention. */
  threads?: readonly ThreadChoice[];
  /** The chosen account has no usage left. */
  accountRest?: AccountRest;
  /** What the first message can be sent to besides the chosen model. */
  modelSources?: import('./ModelChoice').ModelSources;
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
  /** A message is being written, so whoever answers it can get ready. */
  onTyping?: () => void;
  /** What the connected agent offers after "/" and "$". */
  agentCommands?: AgentCommands;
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
  threads,
  modelSources,
  accountRest,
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
  onTyping,
  agentCommands,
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
  const planFallback = useMemo(() => todosFromPlanEvents(sessionActivity, generating), [sessionActivity, generating]);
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
  /** The last turn failed because the account has no usage left. */
  const recovering = atLatest && latestRun?.status === 'failed' && latestRun.conversationId === conversationKey && latestRun.modelProvider === activeHarness
    && !!activeHarness && !!onQuotaSnooze && !generating && /usage limit|rate limit|quota exceeded/i.test(latestRun.error ?? '')
    && messages[messages.length - 1]?.status === 'error';
  // A thread whose worktree could not be made still has to choose again.
  const waitingPlace = useNewThreadPlace(conversationKey);
  const placeProject = projectPath && (showComposerMeta || (isHome && waitingPlace)) ? draftProjectId ?? activeProjectId ?? projects?.find(item => item.path === projectPath)?.id ?? null : null;
  const fileInput = useRef<HTMLInputElement>(null);
  const reading = useRef(false);
  const dragDepth = useRef(0);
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

  /** One after the other: each is read when it is picked, and `attach` takes one group at a time. */
  const references = useRef(Promise.resolve());
  const attachReference = useCallback((reference: Reference) => {
    const owner = latestDraftOwner.current;
    references.current = references.current.then(async () => {
      setReadingFiles(true);
      try {
        const file = await (await import('../lib/references')).referenceFile(reference);
        if (latestDraftOwner.current === owner) await latestAttach.current([file]);
      } catch (error) {
        if (latestDraftOwner.current === owner) setAttachmentError(errorMessage(error));
      } finally { setReadingFiles(false); }
    });
  }, []);
  const latestAttach = useRef(attach);
  latestAttach.current = attach;

  async function attachScreenshot() {
    if (!nativeAvailable || loading || disabled) return;
    try {
      const image = await api.captureScreen();
      if (image && latestDraftOwner.current === draftOwner) await latestAttach.current([clipboardImageToFile(image)]);
    } catch (error) { if (latestDraftOwner.current === draftOwner) setAttachmentError(errorMessage(error)); }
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

  const input = useRef<HTMLTextAreaElement>(null);
  const [localDraft, setLocalDraft] = useState('');
  const draft = controlledDraft ?? localDraft;
  const setDraft = onDraftChange ?? setLocalDraft;
  const { handlePaste, handlePasteShortcut } = usePasteFiles({ owner: draftOwner, input, setDraft, onError: setAttachmentError, attach, attachFromNativeClipboard });
  const history = useDraftHistory(draftOwner, draft, setDraft);
  const chatSettings = useChatSettings();
  const threadSettings = useThreadSettings();
  const styled = chatSettings.richTextComposer && hasMarkup(draft);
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
  const connectedAgent = activeHarness !== 'lmcode';
  const {
    slashItems, activeSlashIndex, showSlashPopover, agentNote, slashPopoverRef, setSlashIndex, setSlashDismissedFor,
    mentionMatch, mentionSuggestions, activeMentionIndex, showMentionPopover, mentionNote, mentionPopoverRef, setMentionIndex, setMentionDismissedFor,
    mentionedFiles, setCaret, applyMention, insertShortcut,
  } = useComposerSuggestions({
    draft, setDraft, input, generating, loading: Boolean(loading), projectPath, knownFiles, connectedAgent,
    agentName: externalHarnesses?.find(status => status.id === activeHarness)?.name || activeHarness, agentCommands,
    showSkills: chatSettings.showSkillsInSlashMenu, threads, onReference: nativeAvailable ? attachReference : undefined,
  });

  const recallPrompt = usePromptRecall(draftOwner, conversationKey === 'new' ? null : conversationKey, draft, text => {
    setDraft(text);
    // What was sent may start like a command or a mention. The arrows go on through the list.
    setSlashDismissedFor(text);
    setMentionDismissedFor(text);
  });
  const textSettings = resolveThreadSettings(threadSettings, activeProjectId ?? null);
  const nameModel = textSettings.textGenerationModel;
  const next = useNextPrompt({ conversationId: conversationKey, on: textSettings.suggestNext && atLatest, generating, last: messages[messages.length - 1],
    model: nameModel?.providerId && nameModel.modelId ? { providerId: nameModel.providerId, modelId: nameModel.modelId } : undefined });
  const offer = !draft && !attachments.length && !quotes.length && !pendingTurn && !disabled && !loading ? next.text : '';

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
    if (item.kind === 'agent') {
      setDraft(`${item.invocation} `);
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
  useCommands({
    'composer.stash': () => canStash && void stash.run('shortcut'),
    'composer.screenshot': () => nativeAvailable && void attachScreenshot(),
    'composer.model': () => {
      if (!modelTrigger.current || modelTrigger.current.disabled) return false;
      if (showModelPicker) closeModelPicker();
      else openPicker();
    },
    'composer.focus': () => {
      if (!input.current) return false;
      input.current.focus();
    },
  });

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

  const isFollowing = useCallback(() => follow.current, []);
  // Where the app itself last scrolled to. A scroll event reports that move one
  // frame later, when newer content may already sit below it. Only a position
  // the app did not choose says what the reader wants.
  const aligned = useRef(NaN);
  const seen = useRef<{ height: number; view: number } | null>(null);
  const jumping = useRef(false);
  const floor = useRef<HTMLDivElement>(null);
  const glide = useRef<Glide | null>(null);
  const running = useRef(generating);
  running.current = generating;
  const settleFollow = useCallback(() => {
    const element = scroll.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    if (distance <= 1) browsingTurns.current = jumping.current = false;
    follow.current = distance <= 1 || jumping.current || (!browsingTurns.current && distance < 24);
    setShowJumpToLatest(!follow.current);
  }, []);
  const handleTranscriptScroll = useCallback(() => {
    const element = scroll.current;
    if (!element) return;
    // Content that changed since the last layout can clamp or strand the
    // position by itself. The observer below brings the end back into view.
    const resized = seen.current && (seen.current.height !== element.scrollHeight || seen.current.view !== element.clientHeight);
    if (follow.current && (resized || Math.abs(element.scrollTop - aligned.current) <= 1)) return;
    settleFollow();
  }, [settleFollow]);
  /** The thread was just opened at its last question, and nobody moved it yet.
   * It stays there while the text around it is still being laid out. */
  const opening = useRef(false);
  const leaveEnd = useCallback(() => {
    if (!scroll.current?.scrollTop) return;
    browsingTurns.current = true;
    follow.current = jumping.current = false;
  }, []);

  useLayoutEffect(() => {
    follow.current = true;
    browsingTurns.current = false;
    opening.current = !running.current && appSettings().openAt === 'question';
    setShowJumpToLatest(false);
  }, [conversationKey]);

  useLayoutEffect(() => {
    if (searchHit) follow.current = opening.current = false;
  }, [conversationKey, searchHit]);
  useEffect(() => { if (generating) opening.current = false; }, [generating]);
  useEffect(() => {
    const viewport = scroll.current;
    if (!viewport) return;
    const moved = () => { opening.current = false; };
    const signs = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const;
    for (const sign of signs) viewport.addEventListener(sign, moved, { passive: true });
    return () => { for (const sign of signs) viewport.removeEventListener(sign, moved); };
  }, []);

  // One writer, before paint. Token changes that don't resize the transcript
  // should never force a synchronous layout or interrupt a user's scroll.
  useLayoutEffect(() => {
    const viewport = scroll.current;
    const content = messagesRef.current;
    if (!viewport || !content) return;
    // WebKit can lay the page out halfway through replacing a row. For that
    // moment the thread is a row shorter, and the position is pulled up to fit,
    // as if the reader had scrolled. The floor holds the last known end in place
    // until the new one has been measured.
    let held = 0;
    seen.current = null;
    const measure = () => {
      if (!floor.current) return;
      let end = viewport.scrollHeight;
      if (held && end <= held) {
        floor.current.style.height = '0px';
        end = viewport.scrollHeight;
      }
      held = end > viewport.clientHeight ? end : 0;
      floor.current.style.height = `${held}px`;
    };
    const align = () => {
      const bottom = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      const asked = opening.current ? [...content.querySelectorAll('.message-user')].pop() : undefined;
      if (asked) {
        const top = viewport.scrollTop + asked.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 20;
        // An answer that fits below its question is simply read to its end.
        follow.current = top >= bottom;
        browsingTurns.current = !follow.current;
        viewport.scrollTop = Math.max(0, Math.min(top, bottom));
        aligned.current = viewport.scrollTop;
        setShowJumpToLatest(!follow.current);
        return;
      }
      if (!follow.current || browsingTurns.current) {
        // Content that shrank may have brought the end into view.
        if (bottom - viewport.scrollTop <= 1) settleFollow();
        return;
      }
      // While a run is live, new lines are reached in one continuous motion.
      if (running.current && seen.current && canAnimate() && bottom > viewport.scrollTop) { glide.current!.follow(); return; }
      if (Math.abs(viewport.scrollTop - bottom) > 1) viewport.scrollTop = bottom;
      aligned.current = bottom ? viewport.scrollTop : NaN;
    };
    glide.current = new Glide(viewport, {
      allowed: () => follow.current && !browsingTurns.current,
      moved: top => { aligned.current = top; },
      taken: () => {
        if (seen.current && seen.current.height !== viewport.scrollHeight) return false;
        settleFollow();
        return !follow.current;
      },
    });
    measure();
    align();
    // The next thread, or the home page, starts from its own height.
    const release = () => { glide.current?.stop(); if (floor.current) floor.current.style.height = '0px'; };
    if (typeof ResizeObserver === 'undefined') return release;
    const observer = new ResizeObserver(() => {
      measure();
      seen.current = { height: viewport.scrollHeight, view: viewport.clientHeight };
      align();
    });
    observer.observe(content);
    observer.observe(viewport);
    return () => { observer.disconnect(); release(); };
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
  const waiting = liveActivity?.state === 'awaiting_approval' || liveActivity?.state === 'queued';
  const currentTurn = turns[turns.length - 1] ?? [];
  const currentEvents = turnActivity[turns.length - 1];
  const currentItems = useMemo(() => reduceTurnItems(currentEvents ?? []), [currentEvents]);
  const currentToolMessages = useStableList(currentTurn.filter(message => message.role === 'tool'));
  const currentTools = useMemo(() => activityTools(currentEvents ?? [], currentToolMessages, currentItems, generating), [currentEvents, currentToolMessages, currentItems, generating]);
  const awaitingApproval = currentTools.some(tool => tool.status === 'streaming' && toolRecord(tool).request?.decision === 'pending');
  // Provider heartbeats accompany every token, and tools have rows of their own.
  // Only what neither of them says belongs in the status line.
  const answering = external ? accountName : shortModelDisplay;
  const liveStatus = useMemo((): LiveWords => liveActivity?.state === 'awaiting_approval' ? { label: 'Waiting for your approval', waiting: true }
    : { from: answering, ...(isModelActivity(liveActivity?.activity, external ? accountName : undefined) ? {} : statusWords(liveActivity?.activity)) },
  [liveActivity?.state, liveActivity?.activity, external, accountName, answering]);

  useRunAnnouncements(conversationKey, generating ? waiting || awaitingApproval ? 'waiting' : 'working' : 'idle',
    lastResponse?.status === 'error' || chatError ? 'failed' : lastResponse?.status === 'interrupted' ? 'stopped' : 'done');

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
          return <ConversationTurn findText={turnIndex === findTurn ? findText : undefined} searchHit={searchHit && turn.some(m => m.id === searchHit) ? sourceToolId ?? searchHit : undefined} key={turnKey(turn[0].id)} liveItems={latest ? currentItems : undefined} liveTools={latest ? currentTools : undefined} messages={turn} events={events} run={latest ? latestRun : undefined} latest={latest} generating={generating && latest} waiting={latest && (waiting || awaitingApproval)} status={latest ? liveStatus : undefined} isFollowing={isFollowing} canAct={ready && !generating && !loading && !disabled} canFork={!generating && !loading && !disabled} forkBusy={forkBusy} workspacePath={projectPath} knownFiles={knownFiles} previousUserCreatedAt={previousUserCreatedAt} onSendPrompt={sendTranscriptPrompt} onOpenCanvas={openCanvas} onOpenFile={onOpenFile} onOpenReview={onOpenReview} onForkMessage={onForkMessage} onResume={canResume ? onResume : undefined} />;
        }}
      </VirtualTurns>
    </Suspense>
  ), [
    conversationKey, turns, turnIds, first, findTurn, findText, searchHit, sourceToolId, loading, onSearchHitShown, turnActivity,
    generating, pendingTurn, resumableRuns, currentItems, currentTools, latestRun, waiting,
    awaitingApproval, liveStatus, isFollowing, atLatest, ready, disabled, forkBusy, projectPath, knownFiles, sendTranscriptPrompt,
    openCanvas, onOpenFile, onOpenReview, onForkMessage, onResume,
  ]);

  return (
    <Streaming.Provider value={textSettings.responseStreaming}>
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
              if (scroll.current && !follow.current) settleFollow();
            }));
          }
        }}
        onWheel={event => {
          if (event.deltaY < 0 && !(event.target as Element).closest('.activity-history-list, .terminal-viewport, .code-block-pre')) leaveEnd();
        }}
        onKeyDown={event => {
          if (['PageUp', 'Home', 'ArrowUp'].includes(event.key) && event.target === event.currentTarget) leaveEnd();
        }}
        onPointerDown={event => {
          // Only its scrollbar and its empty margins belong to the viewport itself.
          if (event.target === event.currentTarget && event.nativeEvent.offsetX >= event.currentTarget.clientWidth) leaveEnd();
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
            {generating && !turns.length && <LiveStatus {...liveStatus} />}
          </div>
        ) : (
          <div className="welcome">
            <ChatMark />
            <h1 aria-label="New thread">What are we working on?</h1>
          </div>
        )}
        <div className="transcript-floor" ref={floor} aria-hidden="true" />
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
            follow.current = jumping.current = true;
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
        {conversationKey !== 'new' && <GuestSuggestions thread={conversationKey} onUse={text => { setDraft([draft.trim(), text].filter(Boolean).join('\n\n')); input.current?.focus(); }} />}
        {!recovering && accountRest && !generating && <UsedUpNote rest={accountRest} />}
        {recovering && latestRun && onQuotaSnooze &&
          <Suspense fallback={null}><QuotaRecovery key={latestRun.id} run={latestRun} account={activeHarness}
            blocked={!!(currentTools.length || currentItems.some(item => item.kind === 'tool') || voiceActive || pendingTurn || awaitingApproval || disabled || loading || !ready || draft || attachments.length || quotes.length || followUps.length || planMode || (latestRun.modelId && activeHarnessModel && latestRun.modelId !== activeHarnessModel))}
            onSend={() => onSend('Continue')} onSnooze={onQuotaSnooze} /></Suspense>}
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
          <Presence key={conversationKey} show={todos.length > 0 || Boolean(planMode && generating)}><PlanChecklist
            todos={todos}
            generating={generating}
            drafting={planMode && generating && todos.length === 0}
            conversationId={conversationKey}
          /></Presence>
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
            {mentionNote && (
              <div className="kw-slash-popover" role="note" aria-label="Mentions">
                <div className="kw-slash-empty">{mentionNote}</div>
              </div>
            )}
            {showMentionPopover && mentionMatch && <MentionSuggestions ref={mentionPopoverRef} trigger={mentionMatch.trigger}
              items={mentionSuggestions} active={activeMentionIndex} onHover={setMentionIndex} onPick={applyMention} />}
            {(showSlashPopover || agentNote) && <SlashSuggestions ref={slashPopoverRef} items={showSlashPopover ? slashItems : []} active={activeSlashIndex} note={agentNote}
              onHover={setSlashIndex} onPick={applySlashItem} />}
          <div className="composer-field" data-rich={styled || undefined}>
          {styled && <ComposerMirror text={draft} input={input} />}
          <textarea
            ref={input}
            aria-label="Message"
            aria-activedescendant={showSlashPopover ? `kw-slash-opt-${activeSlashIndex}` : showMentionPopover ? `mention-opt-${activeMentionIndex}` : undefined}
            aria-description={offer ? `Suggestion: ${offer}. Press Tab to use it.` : undefined}
            placeholder={offer || (planMode ? 'Describe the task to plan…' : generating ? (steerDefault ? (canSteer ? 'Steer now or queue a follow-up…' : 'Stop and send or queue a follow-up…') : 'Queue a follow-up…') : isHome ? 'Ask anything…' : 'Ask a follow-up…')}
            value={draft}
            rows={1}
            maxLength={100000}
            onBeforeInput={e => history.remember(e.currentTarget)}
            onPaste={e => history.remember(e.currentTarget)}
            onCut={e => history.remember(e.currentTarget)}
            onChange={e => {
              transcriptCode.preload();
              onTyping?.();
              if (stash.notice || stash.error) stash.dismiss();
              history.record(e.currentTarget, (e.nativeEvent as InputEvent).inputType);
              setCaret(e.target.selectionStart ?? e.target.value.length);
            }}
            onClick={e => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onKeyUp={e => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onSelect={e => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onKeyDown={e => {
              if (history.keyDown(e)) return;
              if (offer && !e.nativeEvent.isComposing && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
                if (e.key === 'Tab' || e.key === 'ArrowRight') { e.preventDefault(); setDraft(offer); return; }
                if (e.key === 'Escape') { e.preventDefault(); next.dismiss(); return; }
              }
              if (!(showMentionPopover || showSlashPopover) && recallPrompt(e)) return;
              if (e.altKey && e.key === 'ArrowUp' && !e.nativeEvent.isComposing && !draft && !attachments.length && followUps.length && onChangeQueue) {
                // The newest queued message comes back for a change.
                e.preventDefault();
                const taken = draftFromMessage(followUps[followUps.length - 1].content);
                onChangeQueue(followUps.slice(0, -1));
                setDraft(taken.text);
                if (taken.attachments.length) setAttachmentDrafts(current => ({ ...current, [draftOwner]: taken.attachments }));
                return;
              }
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
                  // A command typed in full is sent. An agent runs its own, so there is nothing to do here first.
                  const isImmediateAction = chosen.kind === 'command' && ['sketch', 'plan', 'compact'].includes(chosen.command.action ?? '');
                  const exactMatch = chosen.kind === 'agent' ? normalized === chosen.invocation.toLowerCase()
                    : normalized === chosen.command.command || (chosen.command.aliases ?? []).some(alias => normalized === `/${alias.toLowerCase()}`);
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
          {offer && <kbd className="next-prompt-key" title="Tab takes the suggestion, Esc hides it" aria-hidden="true" onClick={() => { setDraft(offer); input.current?.focus(); }}>Tab</kbd>}
          </div>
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
                onScreenshot={nativeAvailable ? () => void attachScreenshot() : undefined}
                onStash={canStash && stash.hasPrompt ? () => void stash.run('save') : undefined}
                onOpenStash={canStash ? () => void stash.run('open') : undefined}
                onLiveVoice={!generating && !voicePanel ? onLiveVoice : undefined}
                onMention={nativeAvailable && (projectPath || threads?.length) ? () => insertShortcut('@') : undefined}
                onWork={nativeAvailable && projectPath ? () => insertShortcut('#') : undefined}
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
              {composerPermissions}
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
                  <button type="button" className="send-button send-stop" aria-label="Stop response" title="Stop response (Esc)" onClick={onCancel}><Square size={15} fill="currentColor" /></button>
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
          {(showComposerMeta || placeProject) && (
            <div
              className="composer-meta-bar composer-footer-bar"
              data-has-workspace={projectName ? 'true' : 'false'}
            >
              <div className="composer-meta-group">
                {showComposerMeta && <ProjectPicker
                  projects={projects}
                  activeProjectId={activeProjectId}
                  projectName={projectName}
                  projectPath={projectPath}
                  disabled={disabled}
                  nativeAvailable={nativeAvailable}
                  onSelectProject={onSelectProject}
                  onChooseProject={onChooseProject}
                  onError={setAttachmentError}
                />}
                {planMode && (
                  <span className="composer-plan-label">
                    <span className="composer-plan-dot" aria-hidden="true" />
                    Plan before acting
                  </span>
                )}
              </div>
              {placeProject && (
                <div className="composer-footer-right">
                  <WorkspaceChoice placeKey={showComposerMeta ? draftPlace(placeProject) : conversationKey} projectId={placeProject}
                    root={projectPath!} disabled={disabled || generating} onError={setAttachmentError}
                    after={showComposerMeta && modelSources && <Suspense fallback={null}><AlsoModels placeKey={draftPlace(placeProject)} sources={modelSources} disabled={disabled || generating} /></Suspense>} />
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
      <Suspense fallback={null}><ImagePreviewDialog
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
      /></Suspense>
    )}
    </div>
    </ImageLightboxAttachContext.Provider>
    </Streaming.Provider>
  );
});
