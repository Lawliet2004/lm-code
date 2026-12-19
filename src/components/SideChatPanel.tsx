import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  FileText,
  MessagesSquare,
  Paperclip,
  RotateCcw,
  Square,
  Upload,
  X,
} from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { prefersReducedMotion } from '../lib/appearance';
import {
  attachmentAccept,
  clipboardImageToFile,
  composeMessage,
  extractClipboardFiles,
  extractDroppedFiles,
  hasClipboardImageUri,
  isFileDrag,
  readAttachment,
  userMessageParts,
  type Attachment,
} from '../lib/attachments';
import { registerDropTarget } from '../lib/dropTargets';
import { ImageLightbox, ImageLightboxAttachContext, ImagePreviewDialog, type EditedImageAttachInput } from './ImageLightbox';
import { applyImageEditSave, restoreImageEditVersion } from '../lib/imageEditor';
import { languageFromPath } from '../lib/highlight';
import { isPdfPath } from '../lib/sidebarLinks';
import { useSidebarRouter } from '../lib/sidebarContext';
import { CodeBlock } from './CodeBlock';
import { FileTypeIcon } from './FileTypeIcon';
import { remoteModelReady } from '../lib/providers';
import {
  COMPACT_EFFORT_LABELS,
  computeAccountBadges,
  formatCompactModelName,
  formatInstanceDisplayName,
  resolveApiProviderBrand,
  resolveModelInfo,
  transientAgentError,
} from '../lib/providerHub';
import { toolFailed, toolKindOf, toolOperationId, toolRecord } from '../lib/toolActivity';
import { toolOutput } from '../lib/toolOutput';
import { publishTurnItem } from '../lib/turnItems';
import type {
  AccessMode,
  ChatEvent,
  ExternalHarnessConfig,
  FavoriteModel,
  HarnessDetectionStatus,
  HarnessKind,
  HarnessSelectionChange,
  Message,
  ModelSelection,
  Preferences,
  ProviderConnection,
  ToolApproval,
  ToolSelection,
  WorkspaceIndex,
} from '../lib/types';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { usePopoverFit } from '../hooks/usePopoverFit';
import { MessageRenderer } from '../genui/MessageRenderer';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import { ActivityMarker, isModelActivity, ThinkingIndicator } from './ActivityIndicator';
import { ChatMark } from './ChatMark';
import { HarnessModelPicker } from './HarnessModelPicker';
import { ReasoningDisclosure } from './ReasoningDisclosure';
import { ResponseMetrics } from './ResponseMetrics';
import { ApprovalDialog } from './ToolControls';
import { MessageCopyIcon } from './MessageCopyIcon';
import { TraceIcon } from './TraceIcon';
import { appendQuote, prependQuotesToDraft, quotePreviewText, type QuotedSelection } from '../lib/quotes';

export interface SideChatContext {
  ready?: boolean;
  busy?: boolean;
  modelLabel?: string;
  projectId?: string | null;
  agentForNewChat?: () => {
    harness: string;
    model?: string | null;
    reasoningEffort?: string | null;
    approvalMode?: string | null;
  } | undefined;
  modelSelection?: ModelSelection;
  preferredModel?: ModelSelection;
  reasoningMode?: Preferences['reasoningMode'];
  connectorIds?: string[];
  connectorTools?: ToolSelection[];
  accessMode?: AccessMode;
  externalHarnesses?: HarnessDetectionStatus[];
  externalHarnessConfig?: ExternalHarnessConfig | null;
  activeHarness?: HarnessKind;
  activeHarnessModel?: string | null;
  activeHarnessEffort?: string | null;
  activeHarnessApprovalMode?: string | null;
  providers?: ProviderConnection[];
  runtimeReady?: boolean;
  runtimeModelPath?: string | null;
  onToggleFavoriteModel?: (fav: FavoriteModel) => Promise<void>;
  onSetDefaultProvider?: (
    instanceId: string,
    options?: { modelId?: string; preferredModel?: ModelSelection },
  ) => Promise<void>;
  onRefreshHarnesses?: () => Promise<void>;
  refreshingHarnesses?: boolean;
  onConfigureHarnesses?: (account?: string) => void;
  onConfigureApi?: () => void;
  onConfigureModel?: () => void;
  onTaskMetaChanged?: (index: WorkspaceIndex) => void;
  onPromoteConversation?: (conversationId: string) => Promise<void> | void;
}

export interface SideChatHandle {
  generating: () => boolean;
  cleanup: () => Promise<void>;
}

interface SideModelOverride {
  harness: HarnessKind;
  harnessModel: string | null;
  harnessEffort: string | null;
  modelSelection: ModelSelection;
}

interface Props {
  tabKey: string;
  active: boolean;
  context?: SideChatContext;
  queuedQuote?: { text: string; seq: number } | null;
  onTitleChange?: (title: string) => void;
  onCloseSelf?: () => void;
  register?: (handle: SideChatHandle | null) => void;
}

function summarizeTitle(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/)[0]?.trim() ?? '';
  if (!firstLine) return 'Side chat';
  return firstLine.length > 28 ? `${firstLine.slice(0, 27)}…` : firstLine;
}

const SideChatMessage = memo(function SideChatMessage({ message, active }: { message: Message; active: boolean }) {
  const { copied, copyText } = useCopyFeedback();
  const sidebar = useSidebarRouter();

  if (message.role === 'tool') {
    const record = toolRecord(message);
    const request = record.request && typeof record.request === 'object' ? (record.request as Record<string, unknown>) : record;
    const name = typeof request.name === 'string' ? request.name : 'Tool';
    const args = (request.arguments && typeof request.arguments === 'object' ? request.arguments : {}) as Record<string, unknown>;
    const result = (record.result && typeof record.result === 'object' ? record.result : {}) as Record<string, unknown>;
    const kind = toolKindOf(name, args, result);
    const streaming = message.status === 'streaming';
    const icon = streaming && kind !== 'command' ? <ActivityMarker active /> : <TraceIcon kind={kind} size={16} live={streaming} />;
    const failed = message.status === 'error' || toolFailed(record);

    const errorText = typeof result.error === 'string'
      ? result.error
      : result.error && typeof result.error === 'object' && typeof (result.error as { message?: unknown }).message === 'string'
        ? (result.error as { message: string }).message
        : '';
    const dataObj = result.data && typeof result.data === 'object' ? (result.data as Record<string, unknown>) : result;
    const outputPreview = typeof dataObj.stdout === 'string' && dataObj.stdout.trim()
      ? dataObj.stdout.trim()
      : typeof dataObj.diff === 'string' && dataObj.diff.trim()
        ? dataObj.diff.trim()
        : typeof dataObj.output === 'string' && dataObj.output.trim()
          ? dataObj.output.trim()
          : typeof dataObj.content === 'string' && dataObj.content.trim()
            ? dataObj.content.trim()
            : '';
    const hasDetails = Object.keys(args).length > 0 || Boolean(errorText) || Boolean(outputPreview);

    if (!hasDetails) {
      return (
        <div className="sidechat-tool-row" data-status={failed ? 'error' : streaming ? 'running' : 'done'}>
          {icon}
          <span className="sidechat-tool-name">{name}</span>
          <span className="sidechat-tool-status">{streaming ? 'Running…' : failed ? 'Failed' : 'Done'}</span>
        </div>
      );
    }

    return (
      <details className="sidechat-tool-row sidechat-tool-details" data-status={failed ? 'error' : streaming ? 'running' : 'done'}>
        <summary className="sidechat-tool-summary">
          {icon}
          <span className="sidechat-tool-name">{name}</span>
          <span className="sidechat-tool-status">{streaming ? 'Running…' : failed ? 'Failed' : 'Done'}</span>
        </summary>
        <div className="sidechat-tool-body">
          {errorText && <p role="alert" className="sidechat-tool-error">{errorText}</p>}
          {Object.keys(args).length > 0 && (
            <pre className="sidechat-tool-pre">{JSON.stringify(args, null, 2).slice(0, 1500)}</pre>
          )}
          {outputPreview && (
            <pre className="sidechat-tool-pre">{outputPreview.slice(0, 3000)}</pre>
          )}
        </div>
      </details>
    );
  }

  const { text: displayContent, attachments: attached } = useMemo(
    () => (message.role === 'user' ? userMessageParts(message.content) : { text: message.content, attachments: [] }),
    [message.role, message.content],
  );
  const attachedImages = useMemo(() => attached.filter(file => Boolean(file.imageUrl)), [attached]);
  const attachedFiles = useMemo(() => attached.filter(file => !file.imageUrl), [attached]);
  const streaming = message.status === 'streaming';
  if (streaming && !displayContent.trim() && !attachedImages.length && !attachedFiles.length && !message.reasoning && !message.presentation && !message.metrics) {
    return null;
  }

  return (
    <article className={`sidechat-message sidechat-message-${message.role}`} aria-label={`${message.role} message`}>
      <div className="sidechat-message-header">
        <span className="sidechat-message-byline">
          {message.role === 'user' ? 'You' : <><ChatMark />LM Code</>}
        </span>
        {displayContent && !streaming && (
          <button
            type="button"
            className="icon-button sidechat-copy"
            aria-label="Copy message"
            title="Copy message"
            onClick={() => void copyText('message', displayContent)}
          >
            <MessageCopyIcon copied={Boolean(copied)} size={16} />
          </button>
        )}
      </div>
      {message.reasoning && (
        <ReasoningDisclosure text={message.reasoning} active={active && streaming && !displayContent.trim()} />
      )}
      <MessageRenderer
        message={{ ...message, content: displayContent }}
        assistant={message.role === 'assistant'}
        streaming={streaming}
        onOpenFile={sidebar?.openFile}
        onOpenLink={sidebar?.openLink}
        workspacePath={sidebar?.workspacePath}
      />
      {attachedImages.length > 0 && (
        <div className="markdown">
          {attachedImages.map((file, index) => (
            <details key={index} className="message-attachment">
              <summary>{file.name}</summary>
              <ImageLightbox src={file.imageUrl} alt={file.name} />
            </details>
          ))}
        </div>
      )}
      {attachedFiles.length > 0 && (
        <div className="message-attachment-list">
          {attachedFiles.map((file, index) => {
            const isPdf = Boolean(file.mediaUrl?.startsWith('data:application/pdf') || isPdfPath(file.name));
            if (sidebar && (isPdf ? file.mediaUrl : file.content !== undefined)) {
              return (
                <button
                  key={index}
                  type="button"
                  className="message-attachment-btn"
                  aria-label={`Open ${file.name} in right sidebar`}
                  title={`Open ${file.name} in right sidebar`}
                  onClick={() => {
                    if (isPdf && file.mediaUrl) {
                      sidebar.openDocument({ kind: 'pdf', title: file.name, mediaUrl: file.mediaUrl, path: file.name });
                    } else {
                      sidebar.openDocument({
                        kind: 'document',
                        title: file.name,
                        content: file.content ?? '',
                        path: file.name,
                        language: languageFromPath(file.name),
                      });
                    }
                  }}
                >
                  <FileTypeIcon path={file.name} size={14} />
                  <span>{file.name}</span>
                </button>
              );
            }
            return (
              <details key={index} className="message-attachment">
                <summary><FileTypeIcon path={file.name} size={14} /> <span>{file.name}</span></summary>
                {isPdf ? <p className="muted">PDF attachment</p> : <CodeBlock code={file.content ?? ''} language={languageFromPath(file.name)} defaultWrap lineNumbers ariaLabel={file.name} />}
              </details>
            );
          })}
        </div>
      )}
      {message.metrics && <ResponseMetrics message={message} />}
      {(message.status === 'interrupted' || message.status === 'error') && (
        <p className={`message-state message-state-${message.status}`} role="status">
          {message.error || (message.status === 'interrupted' ? 'Response stopped before it finished.' : 'The response stopped because of an error.')}
        </p>
      )}
    </article>
  );
});

export const SideChatPanel = memo(function SideChatPanel({ tabKey, active, context, queuedQuote, onTitleChange, onCloseSelf, register }: Props) {
  const sidebar = useSidebarRouter();
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [quotes, setQuotes] = useState<QuotedSelection[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [previewImage, setPreviewImage] = useState<{ attachmentId?: string; src: string; alt: string } | null>(null);
  const activePreviewAttachment = previewImage?.attachmentId
    ? attachments.find(item => item.id === previewImage.attachmentId)
    : undefined;
  const attachEditedImage = useCallback((item: EditedImageAttachInput) => {
    if (attachments.length >= 8) {
      setError('Attach up to 8 files per message.');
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
    setError('');
    setAttachments(curr => [...curr, created]);
    return true;
  }, [attachments.length]);
  const [readingFiles, setReadingFiles] = useState(false);
  const [dragging, setDragging] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);
  const [generating, setGenerating] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [error, setError] = useState('');
  const [liveActivity, setLiveActivity] = useState<{ state?: string; activity?: string } | null>(null);
  const [approvals, setApprovals] = useState<ToolApproval[]>([]);
  const approval = approvals[0] ?? null;
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [modelOverride, setModelOverride] = useState<SideModelOverride | null>(null);
  const [showModelPicker, setShowModelPicker] = useState(false);

  const convIdRef = useRef<string | null>(null);
  convIdRef.current = conversationId;
  const generatingRef = useRef(false);
  generatingRef.current = generating;
  const promotedRef = useRef(false);
  const mountedRef = useRef(true);
  const sendingRef = useRef(false);
  const lastQueuedQuoteSeqRef = useRef(0);
  const requestRef = useRef<{ cancelled: boolean; backendStarted: boolean } | null>(null);
  const followRef = useRef(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modelTriggerRef = useRef<HTMLButtonElement>(null);
  const modelPopoverRef = useRef<HTMLDivElement>(null);
  const modelPopoverStyle = usePopoverFit({
    open: showModelPicker,
    triggerRef: modelTriggerRef,
    popoverRef: modelPopoverRef,
    boundsSelector: '.sidechat-shell',
    preferredHeight: 360,
    minHeight: 220,
    edgePadding: 8,
    triggerGap: 8,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (active) {
      inputRef.current?.focus();
    }
  }, [active]);

  useEffect(() => {
    if (!queuedQuote?.text || queuedQuote.seq === lastQueuedQuoteSeqRef.current) return;
    lastQueuedQuoteSeqRef.current = queuedQuote.seq;
    setQuotes(current => appendQuote(current, queuedQuote.text));
    if (active) {
      inputRef.current?.focus();
    }
  }, [queuedQuote, active]);

  const closeModelPicker = useCallback(() => {
    setShowModelPicker(false);
    modelTriggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!showModelPicker) return;
    modelPopoverRef.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus();
    function dismiss(event: PointerEvent) {
      if (
        !modelPopoverRef.current?.contains(event.target as Node) &&
        !modelTriggerRef.current?.contains(event.target as Node)
      ) {
        setShowModelPicker(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeModelPicker();
      }
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showModelPicker, closeModelPicker]);

  const cleanupConversation = useCallback(async () => {
    const id = convIdRef.current;
    if (requestRef.current) requestRef.current.cancelled = true;
    if (!id || promotedRef.current) return;
    convIdRef.current = null;
    if (nativeAvailable) {
      if (generatingRef.current && api.cancelGeneration) {
        await api.cancelGeneration(id).catch(() => {});
      }
      if (api.deleteConversation) {
        await api.deleteConversation(id).catch(() => {});
      }
    }
  }, []);

  const registerRef = useRef(register);
  registerRef.current = register;

  useEffect(() => {
    const fn = registerRef.current;
    if (!fn) return;
    fn({
      generating: () => generatingRef.current,
      cleanup: cleanupConversation,
    });
    return () => registerRef.current?.(null);
  }, [cleanupConversation]);

  const scrollToLatest = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
    followRef.current = true;
    setShowJumpToLatest(false);
  }, []);

  useEffect(() => {
    if (followRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, liveActivity]);

  const externalHarnesses = context?.externalHarnesses;
  const providers = context?.providers;
  const effectiveHarness: HarnessKind = modelOverride
    ? modelOverride.harness
    : context?.activeHarness ?? 'lmcode';
  useEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    if (!draft) {
      field.style.height = '';
      return;
    }
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
  }, [draft]);

  const effectiveHarnessModel = modelOverride
    ? modelOverride.harnessModel
    : context?.activeHarnessModel ?? null;
  const effectiveHarnessEffort = modelOverride
    ? modelOverride.harnessEffort
    : context?.activeHarnessEffort ?? null;
  const effectiveModelSelection: ModelSelection = modelOverride
    ? modelOverride.modelSelection
    : context?.modelSelection ?? context?.preferredModel ?? { providerId: null, modelId: '' };

  const usingExternal = effectiveHarness !== 'lmcode';
  const activeAccount = externalHarnesses?.find(h => h.id === effectiveHarness);
  const resolvedExternalModel = usingExternal
    ? resolveModelInfo(externalHarnesses, effectiveHarness, effectiveHarnessModel)
    : undefined;
  const selectedApiProvider = !usingExternal && effectiveModelSelection.providerId
    ? providers?.find(p => p.id === effectiveModelSelection.providerId)
    : undefined;
  const selectedApiModel = selectedApiProvider?.models.find(
    m => m.id === effectiveModelSelection.modelId,
  );

  const ready = modelOverride
    ? usingExternal
      ? nativeAvailable && activeAccount?.connected === true && Boolean(resolvedExternalModel)
      : effectiveModelSelection.providerId
        ? Boolean(selectedApiProvider && selectedApiModel && remoteModelReady(selectedApiProvider, selectedApiModel))
        : nativeAvailable && Boolean(context?.runtimeReady)
    : context?.ready ?? true;

  const modelLabel = modelOverride
    ? usingExternal
      ? resolvedExternalModel?.name
        ? `${formatInstanceDisplayName(effectiveHarness, externalHarnesses)} · ${resolvedExternalModel.name}`
        : formatInstanceDisplayName(effectiveHarness, externalHarnesses)
      : effectiveModelSelection.providerId
        ? `${selectedApiProvider?.name ?? effectiveModelSelection.providerId} · ${effectiveModelSelection.modelId || 'Choose a model'}`
        : context?.runtimeReady
          ? `Local · ${context.runtimeModelPath?.split(/[\\/]/).pop() || 'llama.cpp'}`
          : 'Local model'
    : context?.modelLabel || (nativeAvailable ? 'Active model' : 'Preview mode');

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
  const activeModelDriver = usingExternal
    ? activeAccount?.driver ?? effectiveHarness
    : effectiveModelSelection.providerId
      ? resolveApiProviderBrand(selectedApiProvider)
      : 'lmcode';
  const activeModelBadge = usingExternal ? accountBadges.get(effectiveHarness) ?? null : null;
  const activeEffortCode = resolvedExternalModel?.supportedEfforts.length
    ? effectiveHarnessEffort || resolvedExternalModel.defaultEffort || ''
    : '';
  const activeEffortDisplay = activeEffortCode
    ? COMPACT_EFFORT_LABELS[activeEffortCode] ?? activeEffortCode
    : '';
  const shortModelDisplay = formatCompactModelName(modelLabel.replace(/^.*? · /, ''));
  const hasPickerCatalog = Boolean(externalHarnesses !== undefined || providers !== undefined);
  const busy = Boolean(context?.busy);

  const handleSelectHarnessSelection = useCallback(async (selection: HarnessSelectionChange) => {
    const nextOverride: SideModelOverride = {
      harness: selection.harness,
      harnessModel: selection.model ?? null,
      harnessEffort: selection.reasoningEffort ?? null,
      modelSelection: { providerId: null, modelId: '' },
    };
    setModelOverride(nextOverride);
    setError('');
    const id = convIdRef.current;
    if (id && nativeAvailable && typeof api.setConversationHarness === 'function') {
      try {
        await api.setConversationHarness(id, selection.harness, {
          model: selection.model ?? '',
          reasoningEffort: selection.reasoningEffort ?? '',
        });
      } catch (e) {
        if (mountedRef.current) setError(errorMessage(e));
      }
    }
  }, []);

  const handleSelectBuiltInModel = useCallback(async (selection: ModelSelection) => {
    const nextOverride: SideModelOverride = {
      harness: 'lmcode',
      harnessModel: null,
      harnessEffort: null,
      modelSelection: selection,
    };
    setModelOverride(nextOverride);
    setError('');
    const id = convIdRef.current;
    if (id && nativeAvailable) {
      try {
        if (typeof api.setConversationHarness === 'function') {
          await api.setConversationHarness(id, 'lmcode', { model: '', reasoningEffort: '' });
        }
        if (typeof api.saveConversationModel === 'function') {
          await api.saveConversationModel(id, selection);
        }
      } catch (e) {
        if (mountedRef.current) setError(errorMessage(e));
      }
    }
  }, []);

  const attachFiles = useCallback(async (files: File[]) => {
    if (!files.length || readingFiles || generating || promoting) return;
    if (attachments.length + files.length > 8) {
      setError('Attach up to 8 files per message.');
      return;
    }
    setReadingFiles(true);
    setError('');
    try {
      const added = await Promise.all(files.map(readAttachment));
      composeMessage(draft, [...attachments, ...added]);
      if (mountedRef.current) setAttachments(curr => [...curr, ...added]);
    } catch (e) {
      if (mountedRef.current) setError(errorMessage(e));
    } finally {
      if (mountedRef.current) setReadingFiles(false);
    }
  }, [attachments, draft, generating, promoting, readingFiles]);

  const dropStateRef = useRef({ attachments, draft, generating, promoting, readingFiles });
  dropStateRef.current = { attachments, draft, generating, promoting, readingFiles };

  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    return registerDropTarget(el, ({ attachments: added, errors }) => {
      if (!mountedRef.current) return;
      const state = dropStateRef.current;
      if (errors.length && !added.length) {
        setError(errors.join(' '));
        return;
      }
      if (state.readingFiles || state.generating || state.promoting) {
        setError('Wait for the current action to finish before attaching files.');
        return;
      }
      if (added.length) {
        if (state.attachments.length + added.length > 8) {
          setError('Attach up to 8 files per message.');
          return;
        }
        try {
          composeMessage(state.draft, [...state.attachments, ...added]);
          setAttachments(curr => [...curr, ...added]);
          setError(errors.join(' '));
        } catch (e) {
          setError(errorMessage(e));
        }
      } else if (errors.length) {
        setError(errors.join(' '));
      }
    });
  }, []);

  const cancel = useCallback(() => {
    const request = requestRef.current;
    if (request) request.cancelled = true;
    const id = convIdRef.current;
    if (id && request?.backendStarted && api.cancelGeneration) {
      void api.cancelGeneration(id).catch(e => {
        if (mountedRef.current) setError(errorMessage(e));
      });
    }
  }, []);

  const resetChat = useCallback(async () => {
    if (generatingRef.current || promoting) return;
    await cleanupConversation();
    if (!mountedRef.current) return;
    promotedRef.current = false;
    setConversationId(null);
    setMessages([]);
    setDraft('');
    setQuotes([]);
    setAttachments([]);
    setError('');
    setLiveActivity(null);
    setApprovals([]);
    onTitleChange?.('Side chat');
    inputRef.current?.focus();
  }, [cleanupConversation, onTitleChange, promoting]);

  const promoteToMain = useCallback(async () => {
    const id = convIdRef.current;
    if (!id || generatingRef.current || promoting || !context?.onPromoteConversation) return;
    setPromoting(true);
    setError('');
    promotedRef.current = true;
    try {
      await context.onPromoteConversation(id);
      onCloseSelf?.();
    } catch (e) {
      promotedRef.current = false;
      if (mountedRef.current) setError(errorMessage(e));
    } finally {
      if (mountedRef.current) setPromoting(false);
    }
  }, [context, onCloseSelf, promoting]);

  const submit = useCallback(async () => {
    const draftWithQuotes = prependQuotesToDraft(draft, quotes);
    if ((!draftWithQuotes.trim() && !attachments.length) || !ready || busy || generatingRef.current || promoting || sendingRef.current || readingFiles) return;
    if (!nativeAvailable) {
      setError('Open the desktop application to run side chat responses.');
      return;
    }

    let content: string;
    try {
      content = attachments.length ? composeMessage(draftWithQuotes, attachments) : draftWithQuotes.trim();
    } catch (e) {
      setError(errorMessage(e));
      return;
    }

    sendingRef.current = true;
    const originalDraft = draft;
    const originalQuotes = quotes;
    const originalAttachments = attachments;
    const request = { cancelled: false, backendStarted: false };
    requestRef.current = request;
    const ensurePending = () => {
      if (request.cancelled) throw new Error('Message cancelled before generation; it was not saved.');
    };

    setDraft('');
    setQuotes([]);
    setAttachments([]);
    setError('');
    setGenerating(true);
    setLiveActivity({ state: 'Preparing', activity: 'Preparing request…' });
    followRef.current = true;

    let id = convIdRef.current;
    let createdNew = false;
    const streamedTools = new Set<string>();
    let retriedEarlyStop = false;

    try {
      if (!id) {
        const agent = modelOverride
          ? modelOverride.harness !== 'lmcode'
            ? {
                harness: modelOverride.harness,
                model: modelOverride.harnessModel ?? undefined,
                reasoningEffort: modelOverride.harnessEffort ?? undefined,
                approvalMode: context?.activeHarnessApprovalMode ?? undefined,
              }
            : { harness: 'lmcode' }
          : context?.agentForNewChat?.();
        const conversation = await api.createConversation(context?.projectId ?? null, agent);
        id = conversation.id;
        convIdRef.current = id;
        createdNew = true;
        if (mountedRef.current) setConversationId(id);
        onTitleChange?.(summarizeTitle(draft.trim() || originalQuotes[0]?.text || originalAttachments[0]?.name || 'Side chat'));

        if (api.saveTaskMeta) {
          const metaIndex = await api.saveTaskMeta(id, {
            projectId: context?.projectId ?? null,
            archived: false,
            pinned: false,
            sideChat: true,
          });
          context?.onTaskMetaChanged?.(metaIndex);
        }

        if (modelOverride && modelOverride.harness === 'lmcode') {
          if (api.saveConversationModel) {
            await api.saveConversationModel(id, modelOverride.modelSelection);
          }
        } else if (!modelOverride) {
          const selection = context?.modelSelection;
          const preferred = context?.preferredModel;
          if (
            selection &&
            preferred &&
            api.saveConversationModel &&
            (selection.providerId !== preferred.providerId || selection.modelId !== preferred.modelId)
          ) {
            await api.saveConversationModel(id, selection);
          }
        }
      }

      ensurePending();
      if (api.saveConversationTools) {
        await api.saveConversationTools(id, {
          sources: context?.connectorIds ?? [],
          tools: context?.connectorTools ?? [],
          accessMode: context?.accessMode ?? 'ask',
        });
      }
      ensurePending();

      const activeId = id;
      const pendingUserId = `pending-user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      if (mountedRef.current) {
        setMessages(current => [
          ...current,
          { id: pendingUserId, conversationId: activeId, role: 'user', content, reasoning: '', status: 'complete', createdAt: Date.now() },
        ]);
      }

      request.backendStarted = true;
      const pendingDeltas = new Map<string, { content: string; reasoning: string }>();
      let deltaFrame: number | null = null;
      const flushPendingDeltas = () => {
        if (deltaFrame !== null) {
          cancelAnimationFrame(deltaFrame);
          deltaFrame = null;
        }
        if (pendingDeltas.size === 0 || !mountedRef.current) return;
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
              next.push({ id: messageId, conversationId: activeId, role: 'assistant', content: delta.content, reasoning: delta.reasoning, status: 'streaming', createdAt: Date.now() });
            }
          }
          return next;
        });
      };
      try {
      await api.sendMessage(
        activeId,
        content,
        (event: ChatEvent) => {
          if (requestRef.current !== request || !mountedRef.current) return;
          if (request.cancelled && !retriedEarlyStop) {
            retriedEarlyStop = true;
            void api.cancelGeneration?.(activeId).catch(() => {});
          }
          if (event.item) {
            publishTurnItem(event.item);
            return;
          }
          if (event.presentation) {
            flushPendingDeltas();
            setMessages(current =>
              current.map(m =>
                m.id === event.messageId
                  ? { ...m, presentation: { ...event.presentation!, sourceText: event.presentation!.sourceText || m.presentation?.sourceText || m.content } }
                  : m,
              ),
            );
            return;
          }
          if ('approval' in event) {
            const next = event.approval;
            if (!next) {
              setApprovals([]);
            } else if (next.closed) {
              setApprovals(curr => curr.filter(item => item.id !== next.id));
            } else {
              setApprovals(curr => (curr.some(item => item.id === next.id) ? curr.map(item => (item.id === next.id ? next : item)) : [...curr, next]));
            }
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
                    conversationId: activeId,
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
                      result: { stderr: '', exitCode: null },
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
              toolOutput.append(activeId, toolMsgId, stream.stream === 'stderr' ? 'stderr' : 'stdout', stream.chunk ?? '');
              return;
            }
            if (stream.type === 'finished') {
              flushPendingDeltas();
              const output = toolOutput.read(activeId, toolMsgId);
              setMessages(current =>
                current.map(m => {
                  if (m.id !== toolMsgId) return m;
                  let record: Record<string, unknown> = {};
                  try { record = JSON.parse(m.content); } catch { /* ignore */ }
                  const res = record.result && typeof record.result === 'object' && !Array.isArray(record.result)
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
                }),
              );
              return;
            }
          }

          if (!event.messageId || (!event.replaceDraft && !event.content && !event.reasoning)) return;
          if (event.replaceDraft) {
            pendingDeltas.delete(event.messageId);
            flushPendingDeltas();
            setMessages(current => {
              const existing = current.find(message => message.id === event.messageId);
              if (existing) {
                return current.map(message =>
                  message.id === event.messageId
                    ? { ...message, content: event.content, reasoning: event.reasoning }
                    : message,
                );
              }
              if (!event.content && !event.reasoning) return current;
              return [
                ...current,
                { id: event.messageId, conversationId: activeId, role: 'assistant', content: event.content, reasoning: event.reasoning, status: 'streaming', createdAt: Date.now() },
              ];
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
          if (deltaFrame === null) deltaFrame = requestAnimationFrame(flushPendingDeltas);
        },
        context?.connectorIds ?? [],
        context?.connectorTools ?? [],
        false,
        context?.reasoningMode,
      );
      } finally {
        flushPendingDeltas();
      }
    } catch (e) {
      if (createdNew && !request.backendStarted && id) {
        const orphanId = id;
        id = null;
        convIdRef.current = null;
        if (mountedRef.current) setConversationId(null);
        void api.deleteConversation(orphanId).catch(() => {});
      }
      if (mountedRef.current) {
        setError(errorMessage(e));
        if (createdNew && !request.backendStarted) {
          setDraft(curr => curr || originalDraft);
          setQuotes(curr => (curr.length ? curr : originalQuotes));
          setAttachments(curr => (curr.length ? curr : originalAttachments));
        }
      }
    } finally {
      if (id) {
        for (const toolId of streamedTools) toolOutput.clear(id, toolId);
        try {
          const saved = await api.messages(id);
          if (mountedRef.current && convIdRef.current === id) setMessages(saved);
        } catch {
          if (mountedRef.current) {
            setMessages(current =>
              current.map(m => (m.status === 'streaming' ? { ...m, status: 'error' } : m)),
            );
          }
        }
      }
      if (requestRef.current === request) requestRef.current = null;
      sendingRef.current = false;
      if (mountedRef.current) {
        setApprovals([]);
        setGenerating(false);
        setLiveActivity(null);
      }
    }
  }, [attachments, busy, context, draft, modelOverride, onTitleChange, promoting, quotes, readingFiles, ready]);

  const waiting = approvals.length > 0 || liveActivity?.state === 'awaiting_approval' || liveActivity?.state === 'queued';
  const modelActivity = !waiting && isModelActivity(liveActivity?.activity, usingExternal ? activeAccount?.name || effectiveHarness : undefined);
  const last = messages[messages.length - 1];
  // A streaming reply already shows its own reasoning or writing cue.
  const hasReplyCue = last?.role === 'assistant' && last.status === 'streaming' && Boolean(last.content.trim() || last.reasoning);

  return (
    <div
      ref={shellRef}
      className="sidechat-shell"
      data-tab-key={tabKey}
      data-drop-zone="sidechat"
      onDragEnter={event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        dragDepthRef.current += 1;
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
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragging(false);
      }}
      onDrop={event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        dragDepthRef.current = 0;
        setDragging(false);
        const dropped = extractDroppedFiles(event.dataTransfer);
        if (dropped.length) void attachFiles(dropped);
      }}
    >
      <div className={`drop-overlay${dragging ? '' : ' drop-overlay-native'}`} aria-live="polite">
        <div className="drop-overlay-card">
          <Upload size={18} aria-hidden="true" />
          <strong>Drop files to attach</strong>
          <span>Images, PDFs, MP4, or text</span>
        </div>
      </div>
      <header className="sidechat-header">
        <div className="sidechat-header-title" title={modelLabel}>
          <span className="sidechat-header-icon" aria-hidden="true">
            <ProviderIcon driver={activeModelDriver} size={15} badge={activeModelBadge} />
          </span>
          <span>{modelLabel}</span>
        </div>
        <div className="sidechat-header-actions">
          <span
            className="sidechat-access-badge"
            title={`Permissions inherited from main chat: ${
              context?.accessMode === 'fullAccess'
                ? 'Full access'
                : context?.accessMode === 'autoApprove'
                  ? 'Auto-approve'
                  : 'Ask before running'
            }`}
          >
            {context?.accessMode === 'fullAccess'
              ? 'Full access'
              : context?.accessMode === 'autoApprove'
                ? 'Auto'
                : 'Ask'}
          </span>
          {context?.onPromoteConversation && (
            <button
              type="button"
              className="icon-button"
              title="Open in main chat"
              aria-label="Open in main chat"
              disabled={!conversationId || generating || promoting}
              onClick={() => void promoteToMain()}
            >
              <ArrowUpRight size={14} />
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            title="New side chat"
            aria-label="New side chat"
            disabled={generating || promoting || (!conversationId && !messages.length && !draft)}
            onClick={() => void resetChat()}
          >
            <RotateCcw size={14} />
          </button>
        </div>
      </header>

      <div
        className="sidechat-scroll"
        ref={scrollRef}
        onScroll={() => {
          const el = scrollRef.current;
          if (!el) return;
          const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 96;
          if (followRef.current !== nearBottom) {
            followRef.current = nearBottom;
            setShowJumpToLatest(!nearBottom);
          }
        }}
      >
        {messages.length === 0 && !generating ? (
          <div className="sidechat-empty">
            <MessagesSquare size={22} strokeWidth={1.6} />
            <h3>Side chat</h3>
            <p>Ask a quick question or try another model alongside your main thread.</p>
          </div>
        ) : (
          <div className="sidechat-messages">
            <ImageLightboxAttachContext.Provider value={attachEditedImage}>
            {messages.map(message => (
              <SideChatMessage key={message.id} message={message} active={generating && !waiting && message === last} />
            ))}
            </ImageLightboxAttachContext.Provider>
            {generating && !(modelActivity && (hasReplyCue || (last?.role === 'tool' && last.status === 'streaming'))) && (
              <div className="activity-live" role="status">
                {modelActivity ? <ThinkingIndicator /> : <ActivityMarker active={!waiting} />}
                <span className="activity-live-text">{liveActivity?.activity || (waiting ? 'Waiting…' : 'Thinking…')}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {showJumpToLatest && (
        <button type="button" className="sidechat-jump" onClick={scrollToLatest}>
          <ArrowDown size={13} />
          <span>Latest</span>
        </button>
      )}

      {error && (
        <div className="sidechat-error" role="alert">
          <span>{error}</span>
          <button type="button" className="icon-button" aria-label="Dismiss side chat error" onClick={() => setError('')}>
            <X size={13} />
          </button>
        </div>
      )}

      {!ready && nativeAvailable && (
        <div className="sidechat-notice" role="status">
          <span>Choose a connected agent or API model to chat.</span>
          {context?.onConfigureModel && (
            <button type="button" className="sidechat-configure" onClick={context.onConfigureModel}>
              Configure
            </button>
          )}
        </div>
      )}

      {approval && (
        <ApprovalDialog
          key={approval.id}
          sessionLabel="Side chat"
          request={approval}
          onResolve={allow => api.resolveToolApproval(approval.id, allow)}
          onResolveAskUser={choice => api.resolveAskUser(approval.id, choice)}
          onResolveMcpInput={(action, content) => api.resolveMcpInput(approval.id, action, content)}
        />
      )}

      <div className={`sidechat-composer${dragging ? ' composer-dragging' : ''}`}>
        <input
          ref={fileInputRef}
          className="sidechat-file-input"
          type="file"
          aria-label="Attach files to side chat"
          accept={attachmentAccept}
          multiple
          disabled={readingFiles || generating || promoting}
          onChange={event => {
            void attachFiles(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
        />

        {showModelPicker && hasPickerCatalog && (
          <div
            ref={modelPopoverRef}
            className="composer-model-popover t3-model-picker-popover sidechat-model-popover"
            style={modelPopoverStyle}
            role="dialog"
            aria-label="Select model"
          >
            <HarnessModelPicker
              externalHarnesses={externalHarnesses}
              externalHarnessConfig={context?.externalHarnessConfig}
              activeHarness={effectiveHarness}
              activeHarnessModel={effectiveHarnessModel}
              activeHarnessEffort={effectiveHarnessEffort}
              effortDisabled={generating || promoting || busy}
              preferredModel={context?.preferredModel}
              onSelectHarnessSelection={handleSelectHarnessSelection}
              onSetDefaultProvider={context?.onSetDefaultProvider}
              onToggleFavorite={context?.onToggleFavoriteModel}
              onRefreshHarnesses={context?.onRefreshHarnesses}
              refreshingHarnesses={context?.refreshingHarnesses}
              providers={providers}
              downloadedModels={[]}
              onSelectModel={handleSelectBuiltInModel}
              onConfigureHarnesses={context?.onConfigureHarnesses}
              onConfigureApi={context?.onConfigureApi}
              modelSelection={effectiveModelSelection}
              onConfigure={context?.onConfigureModel}
              onClose={closeModelPicker}
            />
          </div>
        )}

        {quotes.length > 0 && (
          <div className="composer-quotes sidechat-quotes" aria-label="Quoted excerpts">
            {quotes.map(quote => (
              <div className="composer-quote-chip" key={quote.id} title={quote.text}>
                <span className="composer-quote-mark" aria-hidden="true">“</span>
                <span className="composer-quote-text">{quotePreviewText(quote.text, 52)}</span>
                <button
                  type="button"
                  className="icon-button composer-quote-remove"
                  aria-label="Remove quote"
                  title="Remove quote"
                  onClick={() => setQuotes(curr => curr.filter(item => item.id !== quote.id))}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        {attachments.length > 0 && (
          <div className="sidechat-attachments" aria-label="Attached files">
            {attachments.map(file => (
              <div className="sidechat-attachment-chip" key={file.id}>
                {file.imageUrl ? (
                  <button
                    type="button"
                    className="sidechat-attachment-preview"
                    aria-label={`Preview ${file.name}`}
                    title={`Preview ${file.name}`}
                    onClick={() => setPreviewImage({ attachmentId: file.id, src: file.imageUrl!, alt: file.name })}
                  >
                    <img src={file.imageUrl} alt="" width={18} height={18} className="sidechat-attachment-thumb" />
                    <span>
                      {file.name}
                      {file.imageEdit && file.imageUrl !== file.imageEdit.originalImageUrl && (
                        <span className="attachment-edited-note"> · Edited</span>
                      )}
                    </span>
                  </button>
                ) : sidebar && !file.mediaUrl?.startsWith('data:video/') ? (
                  <button
                    type="button"
                    className="sidechat-attachment-preview"
                    aria-label={`Open ${file.name} in right sidebar`}
                    title={`Open ${file.name} in right sidebar`}
                    onClick={() => {
                      if (file.mediaUrl?.startsWith('data:application/pdf') || isPdfPath(file.name)) {
                        sidebar.openDocument({
                          kind: 'pdf',
                          title: file.name,
                          mediaUrl: file.mediaUrl,
                          path: file.name,
                          bytes: file.size,
                        });
                      } else {
                        sidebar.openDocument({
                          kind: 'document',
                          title: file.name,
                          content: file.content,
                          path: file.name,
                          language: languageFromPath(file.name),
                          bytes: file.size,
                        });
                      }
                    }}
                  >
                    <FileTypeIcon path={file.name} size={13} />
                    <span>{file.name}</span>
                  </button>
                ) : (
                  <>
                    {file.mediaUrl?.startsWith('data:video/') ? <FileText size={13} aria-hidden="true" /> : <FileTypeIcon path={file.name} size={13} />}
                    <span>{file.name}</span>
                  </>
                )}
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove ${file.name}`}
                  disabled={readingFiles}
                  onClick={() => setAttachments(curr => curr.filter(item => item.id !== file.id))}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          ref={inputRef}
          rows={1}
          aria-label="Side chat message"
          placeholder={ready ? 'Ask anything…' : 'Select a model to start…'}
          value={draft}
          disabled={promoting}
          onChange={event => setDraft(event.target.value)}
          onPaste={event => {
            const pastedFiles = extractClipboardFiles(event.clipboardData);
            if (pastedFiles.length > 0) {
              event.preventDefault();
              void attachFiles(pastedFiles);
              return;
            }
            const plainText = event.clipboardData?.getData('text/plain') ?? '';
            const maybeImage = hasClipboardImageUri(event.clipboardData) || (!plainText.trim() && nativeAvailable);
            if (maybeImage && api.readClipboardImage) {
              void api.readClipboardImage().then(image => {
                if (!image || !mountedRef.current) return;
                void attachFiles([clipboardImageToFile(image)]);
              }).catch(() => { /* ignore non-image clipboard */ });
            }
          }}
          onKeyDown={event => {
            if (event.key === 'Escape' && generating) {
              event.preventDefault();
              event.stopPropagation();
              cancel();
              return;
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <div className="sidechat-composer-bar">
          <button
            type="button"
            className="icon-button sidechat-attach-btn"
            aria-label="Attach files"
            title="Attach files"
            disabled={readingFiles || generating || promoting}
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip size={16} strokeWidth={1.75} />
          </button>

          <div className="sidechat-composer-right">
            {(hasPickerCatalog || context?.onConfigureModel) && (
              <button
                ref={modelTriggerRef}
                type="button"
                className={`sidechat-model-trigger${showModelPicker ? ' is-open' : ''}`}
                aria-label={`Side chat model: ${modelLabel}`}
                aria-expanded={showModelPicker}
                aria-haspopup={hasPickerCatalog ? 'dialog' : undefined}
                title={`Choose model · ${modelLabel}${activeEffortDisplay ? ` · ${activeEffortDisplay}` : ''}`}
                disabled={generating || promoting || busy}
                onClick={() => {
                  if (hasPickerCatalog) {
                    if (showModelPicker) closeModelPicker();
                    else setShowModelPicker(true);
                  } else {
                    context?.onConfigureModel?.();
                  }
                }}
              >
                <span className="composer-model-driver" aria-hidden="true">
                  <ProviderIcon driver={activeModelDriver} size={15} badge={activeModelBadge} />
                </span>
                <span className="sidechat-model-name">{shortModelDisplay}</span>
                {activeEffortDisplay && (
                  <span className="sidechat-model-effort">{activeEffortDisplay}</span>
                )}
              </button>
            )}

            {generating ? (
              <button
                type="button"
                className="sidechat-stop"
                aria-label="Stop response"
                title="Stop response (Esc)"
                onClick={cancel}
              >
                <Square size={12} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className="sidechat-send"
                aria-label="Send side chat message"
                title="Send message (Enter)"
                disabled={(!draft.trim() && !attachments.length && !quotes.length) || !ready || busy || promoting || readingFiles}
                onClick={() => void submit()}
              >
                <ArrowUp size={15} strokeWidth={2} />
              </button>
            )}
          </div>
        </div>
      </div>
      <ImagePreviewDialog
        open={Boolean(previewImage)}
        src={activePreviewAttachment?.imageUrl ?? previewImage?.src}
        alt={activePreviewAttachment?.name ?? previewImage?.alt}
        editHistory={activePreviewAttachment?.imageEdit}
        onSaveEdit={
          activePreviewAttachment
            ? payload => {
                const targetId = activePreviewAttachment.id;
                setAttachments(curr =>
                  curr.map(item => {
                    if (item.id !== targetId || !item.imageUrl) return item;
                    const updated = applyImageEditSave(item.imageUrl, item.size, item.imageEdit, payload);
                    return { ...item, ...updated };
                  }),
                );
                setPreviewImage(prev => (prev?.attachmentId === targetId ? { ...prev, src: payload.imageUrl } : prev));
              }
            : undefined
        }
        onRestoreVersion={
          activePreviewAttachment
            ? target => {
                const targetId = activePreviewAttachment.id;
                setAttachments(curr =>
                  curr.map(item => {
                    if (item.id !== targetId) return item;
                    const restored = restoreImageEditVersion(item.imageEdit, target);
                    if (!restored) return item;
                    return { ...item, ...restored };
                  }),
                );
              }
            : undefined
        }
        onClose={() => setPreviewImage(null)}
      />
    </div>
  );
});
