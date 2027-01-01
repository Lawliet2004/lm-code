import { useCommands } from '../hooks/useKeybindings';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Eye,
  Lock,
  PenLine,
  Shield,
  ShieldCheck,
  ShieldOff,
  Zap,
} from 'lucide-react';
import {
  resolveAgentModeContext,
  type AgentModeOption,
  type ModeTone,
} from '../lib/agentModes';
import { accessLock, useManaged } from '../enterprise/status';
import type {
  AccessMode,
  HarnessApprovalMode,
  HarnessDetectionStatus,
  HarnessKind,
  ProviderConnection,
  ProviderDriverKind,
} from '../lib/types';

function modeOptionIcon(
  option: AgentModeOption,
  isNative: boolean,
  driver: ProviderDriverKind | null,
) {
  if (isNative) {
    if (option.id === 'autoApprove') return Eye;
    if (option.id === 'fullAccess') return ShieldOff;
    return Lock;
  }
  if (driver === 'antigravity') {
    if (option.id === 'auto') return Shield;
    if (option.tone === 'danger') return Zap;
    return Lock;
  }
  switch (option.tone) {
    case 'plan':
      return Compass;
    case 'edits':
      return PenLine;
    case 'auto':
      return option.id === 'dontAsk' ? Zap : ShieldCheck;
    case 'danger':
      return ShieldOff;
    default:
      return Lock;
  }
}

function toneClass(tone: ModeTone): string {
  return `tone-${tone}`;
}

export function PermissionSelector({
  iconOnly = false,
  accessMode = 'ask',
  onAccessModeChange,
  activeHarness = 'lmcode',
  externalHarnesses,
  approvalMode,
  onApprovalModeChange,
  selectedProvider,
  busy = false,
  nativeAvailable: isNativeAvailable = true,
  onOpen,
}: {
  iconOnly?: boolean;
  accessMode?: AccessMode;
  onAccessModeChange?: (mode: AccessMode) => void;
  activeHarness?: HarnessKind;
  externalHarnesses?: HarnessDetectionStatus[];
  approvalMode?: string | null;
  onApprovalModeChange?: (mode: HarnessApprovalMode) => void;
  selectedProvider?: ProviderConnection | null;
  busy?: boolean;
  nativeAvailable?: boolean;
  onOpen?: () => void;
}) {
  const managed = useManaged();
  const [open, setOpen] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const context = useMemo(
    () =>
      resolveAgentModeContext({
        activeHarness,
        externalHarnesses,
        accessMode,
        approvalMode,
        selectedProvider,
      }),
    [activeHarness, externalHarnesses, accessMode, approvalMode, selectedProvider],
  );

  const lockOf = (id: string) => (context.isNativeAccessMode ? accessLock(managed, id) : null);
  const agentLimit = !context.isNativeAccessMode && managed?.limits.agentMode && managed.limits.agentMode !== 'fullAuto';
  const currentOption =
    context.options.find(opt => opt.id === context.activeId) ?? context.options[0];
  const displayedOption =
    (previewId ? context.options.find(opt => opt.id === previewId) : null) ?? currentOption;
  const CurrentIcon = modeOptionIcon(currentOption, context.isNativeAccessMode, context.driver);
  const hasHandler = context.isNativeAccessMode
    ? Boolean(onAccessModeChange)
    : Boolean(onApprovalModeChange);
  const disabled = !isNativeAvailable || busy || !hasHandler;

  useEffect(() => {
    if (!open) {
      setPreviewId(null);
      return;
    }
    const list = listRef.current;
    if (list) {
      const selected = list.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      const first = list.querySelector<HTMLButtonElement>('.permission-option');
      (selected ?? first)?.focus();
    }
    function dismiss(event: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  function handleToggle() {
    if (disabled) return;
    setOpen(prev => {
      const next = !prev;
      if (next) onOpen?.();
      return next;
    });
  }

  // Settings shows this control as well. The shortcut means the open thread's.
  useCommands({ 'composer.permissions': () => iconOnly && !disabled && (handleToggle(), true) });

  function handleSelect(modeId: string) {
    if (context.isNativeAccessMode) {
      onAccessModeChange?.(modeId as AccessMode);
    } else {
      onApprovalModeChange?.(modeId as HarnessApprovalMode);
    }
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleOptionKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('.permission-option');
    if (!buttons || buttons.length === 0) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      buttons[(index + 1) % buttons.length]?.focus();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      buttons[(index - 1 + buttons.length) % buttons.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      buttons[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      buttons[buttons.length - 1]?.focus();
    }
  }

  const liveAnnouncement = context.isNativeAccessMode
    ? context.activeId === 'fullAccess'
      ? 'Selected tools run automatically unless their settings require approval.'
      : context.activeId === 'autoApprove'
      ? 'Workspace reads run automatically. Other actions ask.'
      : 'Every tool action asks first.'
    : `${context.title}: ${currentOption.label}. ${currentOption.desc}`;

  return (
    <div
      ref={containerRef}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      className={`permission-bar permission-menu-container permission-${context.activeId} ${toneClass(currentOption.tone)}`}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
    >
      <label className="sr-only">
        Permissions
        <select
          aria-label="Permission mode"
          value={context.activeId}
          disabled={disabled}
          onChange={event => {
            if (context.isNativeAccessMode) {
              onAccessModeChange?.(event.target.value as AccessMode);
            } else {
              onApprovalModeChange?.(event.target.value as HarnessApprovalMode);
            }
          }}
          tabIndex={-1}
        >
          {context.options.map(opt => (
            <option key={opt.id} value={opt.id} disabled={!!lockOf(opt.id)}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>
      <span className="sr-only" aria-live="polite">
        {liveAnnouncement}
      </span>

      <button
        ref={triggerRef}
        type="button"
        className={`permission-trigger ${toneClass(currentOption.tone)} ${open ? 'active is-open' : ''} ${context.isElevated ? 'permission-trigger-full' : ''}`}
        aria-label={`Permission mode: ${currentOption.label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={handleToggle}
        title={`${context.title} · ${currentOption.label}`}
      >
        <CurrentIcon
          size={iconOnly ? 17 : 14}
          className={`permission-mode-icon icon-${context.activeId} ${toneClass(currentOption.tone)}`}
          aria-hidden="true"
        />
        {!iconOnly && <span className="permission-trigger-label">{currentOption.shortLabel}</span>}
      </button>

      {open && (
        <div
          className="permission-popover"
          role="dialog"
          aria-label="Select permission mode"
        >
          <div className="permission-popover-label">Permissions</div>

          <div
            ref={listRef}
            className="permission-segmented"
            role="group"
            aria-label="Permission options"
            onMouseLeave={() => setPreviewId(null)}
          >
            {context.options.map((opt, index) => {
              const isSelected = opt.id === context.activeId;
              const lock = lockOf(opt.id);
              const OptIcon = lock ? Lock : modeOptionIcon(opt, context.isNativeAccessMode, context.driver);
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-label={lock ? `${opt.label}. ${lock}` : opt.label}
                  aria-pressed={isSelected}
                  aria-disabled={!!lock}
                  title={lock ?? opt.label}
                  className={`permission-option option-${opt.id} ${toneClass(opt.tone)} ${isSelected ? 'selected' : ''}`}
                  onClick={() => { if (!lock) handleSelect(opt.id); }}
                  onMouseEnter={() => setPreviewId(opt.id)}
                  onFocus={() => setPreviewId(opt.id)}
                  onKeyDown={event => handleOptionKeyDown(event, index)}
                >
                  <OptIcon size={16} aria-hidden="true" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>

          <div className="permission-mode-details">
            <p className="permission-mode-desc">{lockOf(displayedOption.id) ?? displayedOption.desc}</p>
            {agentLimit && <p className="permission-mode-desc">Managed by {managed.organization.name}. LM Code lowers a mode that is not allowed when the agent starts.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
