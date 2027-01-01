import { useEffect, useMemo, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import {
  Bell,
  Check,
  FolderOpen,
  Keyboard,
  LogIn,
  LogOut,
  Mic,
  Play,
  RefreshCw,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import type { ProviderHub } from '../hooks/useProviderHub';
import type {
  AudioInputDevice,
  BusyFollowUpBehavior,
  MicrophoneTestResult,
  VoiceAction,
  VoiceAgentAuthStatus,
  VoiceAgentConfig,
  VoiceAgentPhase,
  VoicePillPosition,
  VoicePillSize,
  VoicePillStyle,
  VoicePillSurface,
  VoicePillWaveform,
  VoiceStateSnapshot,
} from '../lib/types';
import { PillVisual } from './VoicePill';
import './VoiceAgentSettings.css';
import { OptionSelect } from './ui/OptionSelect';
import { TextArea } from './ui/Fields';
import { SettingsRow } from '../settings/ui';

const DEFAULT_CONFIG: VoiceAgentConfig = {
  enabled: true,
  keepRunningInBackground: true,
  authSource: 'auto',
  codexAuthPath: '',
  microphone: '',
  language: '',
  removeFillerWords: false,
  shortcutNew: 'Shift+Super',
  shortcutFollowup: 'Alt+Super',
  holdToTalk: true,
  targetInstanceId: '',
  targetModel: '',
  targetReasoningEffort: '',
  targetApprovalMode: 'auto',
  defaultWorkspace: '',
  smartProjectRouting: true,
  busyFollowupBehavior: 'queue',
  desktopNotifications: true,
  pillPosition: 'bottom',
  pillStyle: 'standard',
  pillSize: 'regular',
  pillSurface: 'charcoal',
  pillWaveform: 'bars',
  pillLiveTranscript: false,
  lastVoiceConversationId: null,
};

const LANGUAGES = [
  { value: '', label: 'Auto-detect' },
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'Hindi' },
  { value: 'bn', label: 'Bengali' },
  { value: 'es', label: 'Spanish' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
  { value: 'ja', label: 'Japanese' },
  { value: 'zh', label: 'Chinese' },
];

const APPROVAL_LABELS: Record<string, { label: string; detail: string }> = {
  default: { label: 'Ask first', detail: 'Asks before running tools and sends a desktop alert.' },
  auto: { label: 'Auto', detail: 'Workspace actions run hands-free.' },
  'auto-edit': { label: 'Auto-edit', detail: 'Edits run hands-free; shell commands ask first.' },
  turbo: { label: 'Turbo', detail: 'Everything runs hands-free with no prompts.' },
  'full-auto': { label: 'Full auto', detail: 'Commands and edits run hands-free.' },
  plan: { label: 'Plan only', detail: 'Read-only. The agent plans but changes nothing.' },
};

/** Structural layout styles for the floating pill (independent of color and waveform). */
const PILL_STYLES: readonly {
  id: VoicePillStyle;
  name: string;
  meta: string;
}[] = [
  { id: 'minimal', name: 'Small pill', meta: 'Compact wave bar' },
  { id: 'standard', name: 'Standard', meta: 'Label and wave' },
  { id: 'transcript', name: 'Live text', meta: 'Streams words live' },
];

const SURFACES: readonly { id: VoicePillSurface; label: string }[] = [
  { id: 'charcoal', label: 'Charcoal' },
  { id: 'obsidian', label: 'Obsidian' },
  { id: 'slate', label: 'Slate' },
  { id: 'cobalt', label: 'Cobalt' },
  { id: 'frosted', label: 'Frosted' },
  { id: 'paper', label: 'Paper' },
  { id: 'theme', label: 'Match theme' },
];

const WAVEFORMS: readonly { value: VoicePillWaveform; label: string }[] = [
  { value: 'bars', label: 'Bars' },
  { value: 'dots', label: 'Dots' },
  { value: 'ribbon', label: 'Ribbon' },
  { value: 'ink', label: 'Ink' },
];

const SIZES: readonly { value: VoicePillSize; label: string }[] = [
  { value: 'compact', label: 'Small' },
  { value: 'regular', label: 'Medium' },
  { value: 'large', label: 'Large' },
];

const POSITIONS: readonly { value: VoicePillPosition; label: string }[] = [
  { value: 'top', label: 'Top' },
  { value: 'bottom', label: 'Bottom' },
];

const BUSY_OPTIONS: readonly { value: BusyFollowUpBehavior; label: string }[] = [
  { value: 'queue', label: 'Queue' },
  { value: 'interrupt', label: 'Interrupt' },
];

function formatCapturedEvent(event: KeyboardEvent): string | null {
  const mods: string[] = [];
  if (event.ctrlKey) mods.push('Ctrl');
  if (event.shiftKey) mods.push('Shift');
  if (event.altKey) mods.push('Alt');
  if (event.metaKey) mods.push('Super');

  const key = event.key;
  const isModKey =
    key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta' || key === 'OS';

  if (isModKey) {
    return mods.length >= 2 ? mods.join('+') : null;
  }

  let normalizedKey = '';
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(key)) {
    normalizedKey = key.toUpperCase();
  } else if (key === ' ') {
    normalizedKey = 'Space';
  } else if (key.length === 1 && /^[a-z0-9]$/i.test(key)) {
    normalizedKey = key.toUpperCase();
  } else {
    const map: Record<string, string> = {
      Enter: 'Enter',
      Tab: 'Tab',
      Backspace: 'Backspace',
      Insert: 'Insert',
      Delete: 'Delete',
      Pause: 'Pause',
      PrintScreen: 'Print',
      Home: 'Home',
      End: 'End',
      ArrowLeft: 'Left',
      ArrowUp: 'Up',
      ArrowRight: 'Right',
      ArrowDown: 'Down',
      PageUp: 'PageUp',
      PageDown: 'PageDown',
      '`': 'Grave',
      '-': 'Minus',
      '=': 'Equal',
      '[': 'BracketLeft',
      ']': 'BracketRight',
      '\\': 'Backslash',
      ';': 'Semicolon',
      "'": 'Apostrophe',
      ',': 'Comma',
      '.': 'Period',
      '/': 'Slash',
    };
    normalizedKey = map[key] ?? '';
  }

  if (!normalizedKey) return null;
  const standalone = /^F\d+$/.test(normalizedKey) || ['Pause', 'Insert', 'Print'].includes(normalizedKey);
  if (mods.length === 0 && !standalone) return null;
  return [...mods, normalizedKey].join('+');
}

type PreviewMode = 'new' | 'followup' | 'handsfree' | 'sent';

export function VoiceAgentSettings({
  nativeAvailable,
  providerHub,
  voiceState,
}: {
  nativeAvailable: boolean;
  providerHub: ProviderHub;
  voiceState: VoiceStateSnapshot | null;
}) {
  const [config, setConfig] = useState<VoiceAgentConfig>(DEFAULT_CONFIG);
  const [auth, setAuth] = useState<VoiceAgentAuthStatus | null>(null);
  const [mics, setMics] = useState<AudioInputDevice[]>([]);
  const [loading, setLoading] = useState(nativeAvailable);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [testingMic, setTestingMic] = useState(false);
  const [micResult, setMicResult] = useState<MicrophoneTestResult | null>(null);
  const [capturingField, setCapturingField] = useState<'shortcutNew' | 'shortcutFollowup' | null>(null);
  const [pendingModChord, setPendingModChord] = useState('');
  const [previewMode, setPreviewMode] = useState<PreviewMode>('new');

  useEffect(() => {
    if (!nativeAvailable) return;
    let disposed = false;
    let stopAuthListener: (() => void) | undefined;

    Promise.all([
      api.voiceAgentGetConfig(),
      api.voiceAgentAuthStatus(),
      api.voiceAgentListMicrophones(),
    ])
      .then(([cfg, authStatus, devices]) => {
        if (disposed) return;
        setConfig(cfg);
        setAuth(authStatus);
        setMics(devices);
        setLoading(false);
      })
      .catch(e => {
        if (!disposed) {
          setError(errorMessage(e));
          setLoading(false);
        }
      });

    void api
      .onVoiceAuth(nextAuth => {
        if (!disposed) setAuth(nextAuth);
      })
      .then(stop => {
        if (disposed) stop();
        else stopAuthListener = stop;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      stopAuthListener?.();
    };
  }, [nativeAvailable]);

  // Pause global voice triggers while recording a new shortcut binding.
  useEffect(() => {
    if (!nativeAvailable || !capturingField) return;
    void api.voiceAgentSetShortcutCapture(true).catch(() => {});

    let bestModifierChord = '';
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        setCapturingField(null);
        setPendingModChord('');
        return;
      }
      const combo = formatCapturedEvent(event);
      if (!combo) return;
      const isModKey = ['Control', 'Shift', 'Alt', 'Meta', 'OS'].includes(event.key);
      if (isModKey) {
        bestModifierChord = combo;
        setPendingModChord(combo);
        return;
      }
      bestModifierChord = '';
      setPendingModChord('');
      const field = capturingField;
      setCapturingField(null);
      void patchConfig({ [field]: combo } as Partial<VoiceAgentConfig>);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (!bestModifierChord) return;
      if (!event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey) {
        const finalChord = bestModifierChord;
        bestModifierChord = '';
        setPendingModChord('');
        const field = capturingField;
        setCapturingField(null);
        void patchConfig({ [field]: finalChord } as Partial<VoiceAgentConfig>);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      void api.voiceAgentSetShortcutCapture(false).catch(() => {});
    };
  }, [capturingField, nativeAvailable, config]);

  async function patchConfig(patch: Partial<VoiceAgentConfig>) {
    const next = { ...config, ...patch };
    setConfig(next);
    if (!nativeAvailable) return;
    setSaving(true);
    setError('');
    try {
      const saved = await api.voiceAgentSaveConfig(next);
      setConfig(saved);
      if ('authSource' in patch || 'codexAuthPath' in patch) {
        const refreshedAuth = await api.voiceAgentAuthStatus();
        setAuth(refreshedAuth);
      }
    } catch (e) {
      setError(errorMessage(e));
      // A switch must not keep showing a choice that was not saved.
      setConfig(current => current === next ? config : current);
    } finally {
      setSaving(false);
    }
  }

  async function runVoice(action: () => Promise<void>) {
    setError('');
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function handleStartAuth() {
    setError('');
    setNotice('');
    try {
      const msg = await api.voiceAgentStartAuth();
      setNotice(msg);
      const status = await api.voiceAgentAuthStatus();
      setAuth(status);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function handleRefreshAuth() {
    setError('');
    try {
      const status = await api.voiceAgentAuthStatus();
      setAuth(status);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function handleDisconnectAuth() {
    setError('');
    setNotice('');
    try {
      const status = await api.voiceAgentDisconnectAuth();
      setAuth(status);
      setNotice('Disconnected Voice Agent ChatGPT sign-in.');
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function handleChooseCustomAuthFile() {
    const picked = await open({
      directory: false,
      multiple: false,
      title: 'Select Codex auth.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (typeof picked === 'string' && picked) {
      await patchConfig({ authSource: 'custom', codexAuthPath: picked });
    }
  }

  async function handleChooseDefaultWorkspace() {
    const picked = await open({
      directory: true,
      multiple: false,
      title: 'Choose default workspace for Voice Agent',
    });
    if (typeof picked === 'string' && picked) {
      await patchConfig({ defaultWorkspace: picked });
    }
  }

  async function handleTestMic() {
    setTestingMic(true);
    setMicResult(null);
    setError('');
    try {
      const result = await api.voiceAgentTestMicrophone(config.microphone);
      setMicResult(result);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setTestingMic(false);
    }
  }

  async function handleClearLastSession() {
    setError('');
    try {
      const saved = await api.voiceAgentClearLastSession();
      setConfig(saved);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  // Resolve available accounts, models, efforts, and approval modes from ProviderHub.
  const hubInstances = providerHub.snapshot?.config.instances ?? [];
  const hubStatuses = providerHub.snapshot?.statuses ?? [];
  const hubDrivers = providerHub.snapshot?.drivers ?? [];
  const defaultHubId = providerHub.snapshot?.config.defaultInstanceId ?? 'lmcode';
  const effectiveInstanceId = config.targetInstanceId || defaultHubId;

  const selectedInstance = useMemo(
    () => hubInstances.find(inst => inst.id === effectiveInstanceId) ?? null,
    [hubInstances, effectiveInstanceId],
  );
  const selectedStatus = useMemo(
    () => hubStatuses.find(status => status.instanceId === effectiveInstanceId) ?? null,
    [hubStatuses, effectiveInstanceId],
  );

  const driverLabel = (kind: string) =>
    hubDrivers.find(d => d.kind === kind)?.displayName ?? kind;

  const availableModels = useMemo(() => {
    const live = selectedStatus?.models ?? [];
    const custom = (selectedInstance?.customModels ?? []).map(c => ({
      id: c.id,
      name: c.name || c.id,
      supportedEfforts: [] as string[],
    }));
    const map = new Map<string, { id: string; name: string; supportedEfforts: string[] }>();
    for (const m of live) {
      map.set(m.id, { id: m.id, name: m.name || m.id, supportedEfforts: m.supportedEfforts ?? [] });
    }
    for (const c of custom) {
      if (!map.has(c.id)) map.set(c.id, c);
    }
    return [...map.values()];
  }, [selectedInstance, selectedStatus]);

  const selectedModelInfo = useMemo(() => {
    const chosenId = config.targetModel || selectedInstance?.model || '';
    return availableModels.find(m => m.id === chosenId) ?? null;
  }, [availableModels, config.targetModel, selectedInstance]);

  const supportedEfforts = useMemo(() => {
    const list = selectedModelInfo?.supportedEfforts ?? [];
    if (list.length > 0) return list;
    return ['low', 'medium', 'high'];
  }, [selectedModelInfo]);

  const supportedModes = useMemo(() => {
    const list = selectedStatus?.supportedModes ?? [];
    if (list.length > 0) return list;
    return ['default', 'auto', 'turbo'];
  }, [selectedStatus]);

  const previewProps = useMemo((): {
    phase: VoiceAgentPhase;
    action: VoiceAction;
    handsFree: boolean;
    statusLabel: string;
    detail: string;
    transcript: string;
  } => {
    const modelTag =
      selectedModelInfo?.name ||
      config.targetModel ||
      selectedInstance?.displayName ||
      'Default agent';
    switch (previewMode) {
      case 'followup':
        return {
          phase: 'listening',
          action: 'followUp',
          handsFree: false,
          statusLabel: 'Follow-up · Check Dynavec PRs',
          detail: '',
          transcript: 'Make the primary button circular instead of rectangular.',
        };
      case 'handsfree':
        return {
          phase: 'listening',
          action: 'newTask',
          handsFree: true,
          statusLabel: `New · ${modelTag}`,
          detail: '',
          transcript: 'Create a Q4 budget Excel file on my Desktop with monthly totals.',
        };
      case 'sent':
        return {
          phase: 'sent',
          action: 'newTask',
          handsFree: false,
          statusLabel: `New · ${modelTag}`,
          detail: 'Sent · Create Q4 budget Excel file',
          transcript: '',
        };
      default:
        return {
          phase: 'listening',
          action: 'newTask',
          handsFree: false,
          statusLabel: `New · ${modelTag}`,
          detail: '',
          transcript: 'Check if my latest PR in LM Code passed all tests.',
        };
    }
  }, [previewMode, config.targetModel, selectedInstance]);

  const isListeningNow = voiceState?.phase === 'listening' || voiceState?.phase === 'transcribing';
  const controlsLocked = loading || saving || !nativeAvailable;
  const ready = config.enabled && !!auth?.connected;
  const activeSurfaceLabel =
    SURFACES.find(s => s.id === config.pillSurface)?.label ?? 'Charcoal';
  const previewExpanded =
    config.pillStyle === 'transcript'
      ? previewProps.phase !== 'sent'
      : config.pillStyle === 'minimal'
        ? previewProps.phase === 'sent'
        : false;

  const statusLine = !nativeAvailable
    ? 'Voice Agent needs the LM Code desktop app.'
    : !config.enabled
      ? 'Off. Global shortcuts are not listening.'
      : !auth?.connected
        ? 'Sign in with ChatGPT below to start dictating.'
        : config.holdToTalk
          ? `Ready. Hold ${config.shortcutNew} to talk, release to send.`
          : `Ready. Press ${config.shortcutNew} to start talking.`;

  function renderShortcut(
    field: 'shortcutNew' | 'shortcutFollowup',
    title: string,
    desc: string,
    shortcutError: string | null | undefined,
  ) {
    const capturing = capturingField === field;
    const value = config[field];
    return (
      <div className={`preference-row va-shortcut-row${capturing ? ' capturing' : ''}`}>
        <div className="preference-copy">
          <span className="preference-title">{title}</span>
          <p>{desc}</p>
          {shortcutError && <p className="va-error-note">{shortcutError}</p>}
        </div>
        <button
          type="button"
          className={`va-kbd-button${capturing ? ' capturing' : ''}`}
          disabled={!nativeAvailable}
          aria-label={
            capturing ? `Recording ${title} shortcut` : `${title} shortcut: ${value}`
          }
          onClick={() => setCapturingField(cur => (cur === field ? null : field))}
        >
          {capturing ? (
            <span className="va-kbd-capture">{pendingModChord || 'Press keys…'}</span>
          ) : (
            <Keycaps combo={value} />
          )}
        </button>
      </div>
    );
  }

  return (
    <div className="settings-page va-page">
      <div className="page-heading">
        <h1>Voice Agent</h1>
        <p>
          Talk from any app and LM Code sends the task to your coding agent in the background.
          Speech is transcribed by ChatGPT.
        </p>
      </div>

      {error && (
        <p className="va-banner va-banner-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="va-banner" role="status">
          {notice}
        </p>
      )}

      {/* Status and account */}
      <section className="preference-section" aria-label="Status">
        <div className="preference-group">
          <div className="preference-row va-hero-row">
            <span className={`va-hero-mark${ready ? ' ready' : ''}`} aria-hidden="true">
              <Mic size={18} />
            </span>
            <div className="preference-copy">
              <span className="preference-title">Global Voice Agent</span>
              <p>{statusLine}</p>
            </div>
            <input
              type="checkbox"
              className="switch"
              aria-label="Enable global Voice Agent"
              checked={config.enabled}
              disabled={controlsLocked}
              onChange={e => void patchConfig({ enabled: e.target.checked })}
            />
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title va-title-with-dot">
                <span
                  className={`t3-status-dot ${auth?.connected ? 'ready' : 'warn'}`}
                  aria-hidden="true"
                />
                {auth?.connected ? 'ChatGPT voice-to-text ready' : 'ChatGPT sign-in required'}
              </span>
              <p>
                {auth?.detail ||
                  'Uses your Codex sign-in to send audio to ChatGPT for transcription.'}
              </p>
            </div>
            <div className="va-actions">
              <button
                type="button"
                className={auth?.connected ? 'button secondary' : 'button primary'}
                disabled={!nativeAvailable || auth?.loginInProgress}
                onClick={() => void handleStartAuth()}
              >
                <LogIn size={14} aria-hidden="true" />
                {auth?.loginInProgress
                  ? 'Signing in…'
                  : auth?.connected
                    ? 'Reconnect ChatGPT'
                    : 'Sign in with ChatGPT'}
              </button>
              <button
                type="button"
                className="va-icon-button"
                disabled={!nativeAvailable}
                onClick={() => void handleRefreshAuth()}
                title="Refresh sign-in status"
                aria-label="Refresh sign-in status"
              >
                <RefreshCw size={14} aria-hidden="true" />
              </button>
              {auth?.connected && config.authSource === 'voice-codex' && (
                <button
                  type="button"
                  className="va-icon-button"
                  disabled={!nativeAvailable}
                  onClick={() => void handleDisconnectAuth()}
                  title="Disconnect Voice Agent ChatGPT sign-in"
                  aria-label="Disconnect Voice Agent ChatGPT sign-in"
                >
                  <LogOut size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Sign-in source</span>
              <p>Which Codex sign-in the Voice Agent uses for ChatGPT.</p>
            </div>
            <OptionSelect
              label="ChatGPT sign-in source"
              value={config.authSource}
              disabled={controlsLocked}
              onChange={e => void patchConfig({ authSource: e })}
            >
              <option value="auto">Automatic</option>
              <option value="voice-codex">Dedicated Voice Agent sign-in</option>
              {(auth?.codexInstances ?? []).map(inst => (
                <option key={inst.id} value={`codex-instance:${inst.id}`}>
                  {inst.name} {inst.connected ? '(signed in)' : '(not signed in)'}
                </option>
              ))}
              <option value="default-codex">System Codex (~/.codex)</option>
              <option value="custom">Custom auth.json…</option>
            </OptionSelect>
          </div>

          {config.authSource === 'custom' && (
            <div className="preference-row va-stack-row">
              <div className="preference-copy">
                <span className="preference-title">Custom auth.json</span>
              </div>
              <div className="va-path-field">
                <input
                  type="text"
                  aria-label="Custom Codex auth.json path"
                  value={config.codexAuthPath}
                  placeholder="~/.codex/auth.json"
                  onChange={e => setConfig(prev => ({ ...prev, codexAuthPath: e.target.value }))}
                  onBlur={() => void patchConfig({ codexAuthPath: config.codexAuthPath })}
                />
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => void handleChooseCustomAuthFile()}
                >
                  Browse…
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Floating pill */}
      <section className="preference-section" aria-labelledby="va-pill-heading">
        <div className="preference-section-heading">
          <h2 id="va-pill-heading">Floating pill</h2>
          <p>Shown over your other apps while you talk. It never takes keyboard focus.</p>
        </div>
        <div className="preference-group">
          <div className="va-stage" data-position={config.pillPosition}>
            <div className="va-stage-screen" aria-hidden="true">
              <span className="va-stage-bar" />
            </div>
            <div
              className="va-stage-slot"
              data-style={config.pillStyle}
              data-size={config.pillSize}
              data-expanded={previewExpanded ? 'true' : 'false'}
            >
              <PillVisual
                phase={previewProps.phase}
                action={previewProps.action}
                handsFree={previewProps.handsFree}
                audioLevel={0.42}
                liveTranscript={previewProps.transcript}
                statusLabel={previewProps.statusLabel}
                detail={previewProps.detail}
                pill={{
                  position: config.pillPosition,
                  style: config.pillStyle,
                  size: config.pillSize,
                  surface: config.pillSurface,
                  waveform: config.pillWaveform,
                  liveTranscript: config.pillStyle === 'transcript',
                }}
                preview
                onCancel={() => {}}
              />
            </div>
            <div className="va-stage-tabs" role="tablist" aria-label="Pill preview state">
              {(
                [
                  ['new', 'New task'],
                  ['followup', 'Follow-up'],
                  ['handsfree', 'Hands-free'],
                  ['sent', 'Sent'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={previewMode === id}
                  className={previewMode === id ? 'active' : ''}
                  onClick={() => setPreviewMode(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="va-block">
            <div className="va-block-head">
              <span className="preference-title">Style</span>
              <p>Pick a layout. Your color and waveform apply to every style.</p>
            </div>
            <div className="va-style-grid" role="radiogroup" aria-label="Pill style">
              {PILL_STYLES.map(style => (
                <button
                  key={style.id}
                  type="button"
                  role="radio"
                  aria-checked={config.pillStyle === style.id}
                  className="va-preset va-style-card"
                  disabled={controlsLocked}
                  onClick={() =>
                    void patchConfig({
                      pillStyle: style.id,
                      pillLiveTranscript: style.id === 'transcript',
                    })
                  }
                >
                  <StylePreview
                    style={style.id}
                    surface={config.pillSurface}
                    waveform={config.pillWaveform}
                  />
                  <span className="va-preset-name">{style.name}</span>
                  <span className="va-preset-meta">{style.meta}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Size</span>
              <p>Scales the pill width, height, and wave.</p>
            </div>
            <Segmented
              label="Pill size"
              value={config.pillSize}
              disabled={controlsLocked}
              options={SIZES}
              onChange={v => void patchConfig({ pillSize: v })}
            />
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Color</span>
              <p>{activeSurfaceLabel}</p>
            </div>
            <div className="va-swatches" role="radiogroup" aria-label="Pill color">
              {SURFACES.map(s => (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={config.pillSurface === s.id}
                  aria-label={s.label}
                  title={s.label}
                  className="va-swatch"
                  data-surface={s.id}
                  disabled={controlsLocked}
                  onClick={() => void patchConfig({ pillSurface: s.id })}
                >
                  {config.pillSurface === s.id && <Check size={12} aria-hidden="true" />}
                </button>
              ))}
            </div>
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Waveform</span>
            </div>
            <Segmented
              label="Waveform style"
              value={config.pillWaveform}
              disabled={controlsLocked}
              options={WAVEFORMS}
              onChange={v => void patchConfig({ pillWaveform: v })}
            />
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Position</span>
            </div>
            <Segmented
              label="Screen position"
              value={config.pillPosition}
              disabled={controlsLocked}
              options={POSITIONS}
              onChange={v => void patchConfig({ pillPosition: v })}
            />
          </div>
        </div>
      </section>

      {/* Shortcuts */}
      <section className="preference-section" aria-labelledby="va-shortcuts-heading">
        <div className="preference-section-heading va-heading-row">
          <div>
            <h2 id="va-shortcuts-heading">Shortcuts</h2>
            <p>
              Work in any app.
              {voiceState?.shortcutBackend && (
                <>
                  {' '}Using <span className="va-backend">{voiceState.shortcutBackend}</span>.
                </>
              )}
            </p>
          </div>
          <div className="va-actions">
            {isListeningNow ? (
              <>
                <button
                  type="button"
                  className="button primary"
                  onClick={() => void runVoice(() => api.voiceAgentTrigger('new'))}
                >
                  <Square size={12} aria-hidden="true" />
                  Stop &amp; send
                </button>
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => void runVoice(() => api.voiceAgentCancel())}
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="button secondary"
                  disabled={!nativeAvailable || !auth?.connected}
                  onClick={() => void runVoice(() => api.voiceAgentTrigger('new'))}
                >
                  <Play size={12} aria-hidden="true" />
                  Test new task
                </button>
                <button
                  type="button"
                  className="button secondary"
                  disabled={!nativeAvailable || !auth?.connected}
                  onClick={() => void runVoice(() => api.voiceAgentTrigger('followup'))}
                >
                  <Play size={12} aria-hidden="true" />
                  Test follow-up
                </button>
              </>
            )}
          </div>
        </div>
        <div className="preference-group">
          {renderShortcut(
            'shortcutNew',
            'New agent task',
            'Starts a fresh background thread.',
            voiceState?.shortcutNewError,
          )}
          {renderShortcut(
            'shortcutFollowup',
            'Follow-up',
            'Adds to your last voice thread, like “make the button circular”.',
            voiceState?.shortcutFollowupError,
          )}
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Hold to talk</span>
              <p>
                Hold to record and release to send. Double-press to go hands-free, then press again
                to send.
              </p>
            </div>
            <input
              type="checkbox"
              className="switch"
              aria-label="Hold to talk and double-press hands-free"
              checked={config.holdToTalk}
              disabled={controlsLocked}
              onChange={e => void patchConfig({ holdToTalk: e.target.checked })}
            />
          </div>
        </div>
        {capturingField && (
          <p className="preference-footnote">
            <Keyboard size={13} aria-hidden="true" />
            Press the new shortcut. Esc cancels. Global shortcuts are paused until you finish.
          </p>
        )}
      </section>

      {/* Dictation */}
      <section className="preference-section" aria-labelledby="va-dictation-heading">
        <div className="preference-section-heading">
          <h2 id="va-dictation-heading">Dictation</h2>
        </div>
        <div className="preference-group">
          <div className="preference-row va-stack-row">
            <div className="preference-copy">
              <span className="preference-title">Microphone</span>
            </div>
            <div className="va-path-field">
              <OptionSelect
                label="Microphone"
                value={config.microphone}
                disabled={controlsLocked}
                onChange={e => void patchConfig({ microphone: e })}
              >
                {mics.length === 0 ? (
                  <option value="">System default microphone</option>
                ) : (
                  mics.map(device => (
                    <option key={device.id || 'default'} value={device.id}>
                      {device.label}
                    </option>
                  ))
                )}
              </OptionSelect>
              <button
                type="button"
                className="button secondary"
                disabled={!nativeAvailable || testingMic}
                onClick={() => void handleTestMic()}
              >
                {testingMic ? 'Listening…' : 'Test mic'}
              </button>
            </div>
            {micResult && (
              <div className="va-mic-meter">
                <div className="va-mic-bar-track">
                  <div
                    className="va-mic-bar-fill"
                    style={{ width: `${Math.round(micResult.peakLevel * 100)}%` }}
                  />
                </div>
                <span className={micResult.ok ? 'va-hint-note' : 'va-error-note'}>
                  {micResult.message}
                </span>
              </div>
            )}
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Language</span>
            </div>
            <OptionSelect
              label="Dictation language"
              value={config.language}
              disabled={controlsLocked}
              onChange={e => void patchConfig({ language: e })}
            >
              {LANGUAGES.map(lang => (
                <option key={lang.value} value={lang.value}>
                  {lang.label}
                </option>
              ))}
            </OptionSelect>
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Remove filler words</span>
              <p>Drops “um”, “uh” and “erm” before the task is sent.</p>
            </div>
            <input
              type="checkbox"
              className="switch"
              aria-label="Clean filler words"
              checked={config.removeFillerWords}
              disabled={controlsLocked}
              onChange={e => void patchConfig({ removeFillerWords: e.target.checked })}
            />
          </div>
          <SettingsRow title="Your words" stacked description={<>Names dictation gets wrong, one on each line. Write <code>heard = written</code> when it hears something else.</>}
            control={id => <TextArea id={id} label="Your words" mono value={config.dictionary ?? ''} maxLength={20000} disabled={controlsLocked} placeholder={'PostgreSQL\nteam speak = T3 speed'} onCommit={dictionary => patchConfig({ dictionary })} />} />
        </div>
      </section>

      {/* Agent */}
      <section className="preference-section" aria-labelledby="va-agent-heading">
        <div className="preference-section-heading">
          <h2 id="va-agent-heading">Where tasks go</h2>
          <p>The agent, model and folder used for voice tasks.</p>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Agent account</span>
            </div>
            <OptionSelect
              label="Target agent account"
              value={config.targetInstanceId}
              disabled={controlsLocked}
              onChange={e =>
                void patchConfig({
                  targetInstanceId: e,
                  targetModel: '',
                  targetReasoningEffort: '',
                })
              }
            >
              <option value="">LM Code default ({defaultHubId})</option>
              {hubInstances.map(inst => (
                <option key={inst.id} value={inst.id}>
                  {inst.displayName || inst.id} ({driverLabel(inst.driver)})
                </option>
              ))}
              <option value="lmcode">LM Code built-in (API / local)</option>
            </OptionSelect>
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Model</span>
            </div>
            <OptionSelect
              label="Target model"
              value={config.targetModel}
              disabled={controlsLocked}
              onChange={e => void patchConfig({ targetModel: e })}
            >
              <option value="">
                Account default
                {selectedInstance?.model ? ` (${selectedInstance.model})` : ''}
              </option>
              {availableModels.map(model => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
              {config.targetModel && !availableModels.some(m => m.id === config.targetModel) && (
                <option value={config.targetModel}>{config.targetModel}</option>
              )}
            </OptionSelect>
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Reasoning effort</span>
            </div>
            <OptionSelect
              label="Reasoning effort"
              value={config.targetReasoningEffort}
              disabled={controlsLocked}
              onChange={e => void patchConfig({ targetReasoningEffort: e })}
            >
              <option value="">Model default</option>
              {supportedEfforts.map(eff => (
                <option key={eff} value={eff}>
                  {eff.charAt(0).toUpperCase() + eff.slice(1)}
                </option>
              ))}
            </OptionSelect>
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Approvals</span>
              <p>{APPROVAL_LABELS[config.targetApprovalMode]?.detail ?? ''}</p>
            </div>
            <OptionSelect
              label="Background approval mode"
              value={config.targetApprovalMode}
              disabled={controlsLocked}
              onChange={e => void patchConfig({ targetApprovalMode: e })}
            >
              {supportedModes.map(mode => (
                <option key={mode} value={mode}>
                  {APPROVAL_LABELS[mode]?.label ?? mode}
                </option>
              ))}
            </OptionSelect>
          </div>

          <div className="preference-row va-stack-row">
            <div className="preference-copy">
              <span className="preference-title">Default workspace</span>
              <p>Parent folder for your projects. Used when you don't name a project.</p>
            </div>
            <div className="va-path-field">
              <span className="va-folder-icon" aria-hidden="true">
                <FolderOpen size={14} />
              </span>
              <input
                type="text"
                aria-label="Default workspace root"
                value={config.defaultWorkspace}
                placeholder="/home/you/Projects"
                onChange={e => setConfig(prev => ({ ...prev, defaultWorkspace: e.target.value }))}
                onBlur={() => void patchConfig({ defaultWorkspace: config.defaultWorkspace })}
              />
              <button
                type="button"
                className="button secondary"
                disabled={!nativeAvailable}
                onClick={() => void handleChooseDefaultWorkspace()}
              >
                Choose…
              </button>
              {config.defaultWorkspace && (
                <button
                  type="button"
                  className="va-icon-button"
                  onClick={() => void patchConfig({ defaultWorkspace: '' })}
                  title="Clear default workspace"
                  aria-label="Clear default workspace"
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Smart project routing</span>
              <p>Say a project's name, like “LM Code”, and the task opens in that folder.</p>
            </div>
            <input
              type="checkbox"
              className="switch"
              aria-label="Smart project routing"
              checked={config.smartProjectRouting}
              disabled={controlsLocked}
              onChange={e => void patchConfig({ smartProjectRouting: e.target.checked })}
            />
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">If the agent is busy</span>
              <p>What a follow-up does while the previous turn is still running.</p>
            </div>
            <Segmented
              label="When previous agent is still running"
              value={config.busyFollowupBehavior}
              disabled={controlsLocked}
              options={BUSY_OPTIONS}
              onChange={v => void patchConfig({ busyFollowupBehavior: v })}
            />
          </div>

          {voiceState?.lastConversationId && (
            <div className="preference-row">
              <div className="preference-copy">
                <span className="preference-title">Follow-ups go to</span>
                <p className="va-target-name">
                  {voiceState.lastConversationTitle || 'Previous voice task'}
                </p>
              </div>
              <button
                type="button"
                className="button secondary"
                onClick={() => void handleClearLastSession()}
              >
                Clear
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Background */}
      <section className="preference-section" aria-labelledby="va-background-heading">
        <div className="preference-section-heading">
          <h2 id="va-background-heading">Background</h2>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title va-title-with-icon">
                <Bell size={14} aria-hidden="true" />
                Desktop notifications
              </span>
              <p>Tell me when a voice task finishes, fails or needs approval.</p>
            </div>
            <input
              type="checkbox"
              className="switch"
              aria-label="Desktop corner notifications"
              checked={config.desktopNotifications}
              disabled={controlsLocked}
              onChange={e => void patchConfig({ desktopNotifications: e.target.checked })}
            />
          </div>
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Keep running in the tray</span>
              <p>Closing the window keeps shortcuts and background agents running.</p>
            </div>
            <input
              type="checkbox"
              className="switch"
              aria-label="Keep running in system tray"
              checked={config.keepRunningInBackground}
              disabled={controlsLocked}
              onChange={e => void patchConfig({ keepRunningInBackground: e.target.checked })}
            />
          </div>
        </div>
      </section>
    </div>
  );
}

function Keycaps({ combo }: { combo: string }) {
  const keys = combo.split('+').filter(Boolean);
  return (
    <span className="va-keycaps">
      {keys.map((key, i) => (
        <kbd key={`${key}-${i}`}>{key}</kbd>
      ))}
    </span>
  );
}

function Segmented<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div className="va-segmented" role="radiogroup" aria-label={label}>
      {options.map(opt => (
        <button
          key={opt.value}
          type="button"
          role="radio"
          aria-checked={value === opt.value}
          disabled={disabled}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

const SWATCH_BARS = [0.35, 0.7, 1, 0.6, 0.9, 0.5, 0.3];

function MiniWave({ waveform }: { waveform: VoicePillWaveform }) {
  if (waveform === 'bars') {
    return (
      <span className="va-mini-bars">
        {SWATCH_BARS.map((h, i) => (
          <i key={i} style={{ height: `${Math.round(3 + h * 10)}px` }} />
        ))}
      </span>
    );
  }
  if (waveform === 'dots') {
    return (
      <span className="va-mini-dots">
        {[0.55, 0.85, 1, 0.85, 0.55].map((s, i) => (
          <i key={i} style={{ transform: `scale(${s})` }} />
        ))}
      </span>
    );
  }
  return (
    <svg className="va-mini-wave" viewBox="0 0 48 16" preserveAspectRatio="none">
      {waveform === 'ribbon' ? (
        <>
          <path
            d="M2 8 C 8 2, 12 14, 18 8 S 28 2, 34 8 S 42 12, 46 8"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.32"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <path
            d="M2 8 C 7 0, 13 16, 19 8 S 29 0, 35 8 S 43 14, 46 8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          <path
            d="M2 8 C 9 1, 14 15, 24 8 S 39 1, 46 8"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.25"
            strokeWidth="3.6"
            strokeLinecap="round"
          />
          <path
            d="M2 8 C 9 1, 14 15, 24 8 S 39 1, 46 8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );
}

/** Structural miniature preview of each layout style tinted with the active color & waveform. */
function StylePreview({
  style,
  surface,
  waveform,
}: {
  style: VoicePillStyle;
  surface: VoicePillSurface;
  waveform: VoicePillWaveform;
}) {
  return (
    <span className="va-style-thumb" aria-hidden="true">
      <span className="va-mini-pill" data-surface={surface} data-style={style}>
        <span className="va-mini-row">
          {style !== 'minimal' && (
            <>
              <span className="va-mini-dot" />
              <span className="va-mini-label" />
            </>
          )}
          <MiniWave waveform={waveform} />
          <X size={9} className="va-mini-x" />
        </span>
        {style === 'transcript' && (
          <span className="va-mini-lines">
            <i style={{ width: '88%' }} />
            <i style={{ width: '60%' }} />
          </span>
        )}
      </span>
    </span>
  );
}
