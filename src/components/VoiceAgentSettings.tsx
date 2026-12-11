import { useEffect, useState } from 'react';
import { ChevronRight, Keyboard, Mic, Plus, RefreshCw, RotateCcw, Send, Square, Trash2, X } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { formatInstanceDisplayName } from '../lib/providerHub';
import type {
  AudioInputDevice,
  HarnessDetectionStatus,
  MicrophoneTestResult,
  ProviderAuthFlowState,
  SttBackend,
  TtsBackend,
  VoiceAgentConfig,
  VoiceDiagnostics,
  VoiceShortcutInstallResult,
  VoiceStateSnapshot,
} from '../lib/types';

const DEFAULT_VOICE_CONFIG: VoiceAgentConfig = {
  enabled: true,
  keepRunningInBackground: true,
  hotkey: 'Meta+Shift+Space',
  microphone: '',
  speechLanguage: 'auto',
  removeFillerWords: true,
  sttBackend: 'auto',
  whisperExecutable: '',
  whisperModelPath: '',
  customSttCommand: '',
  sttProviderId: null,
  ttsBackend: 'auto',
  ttsVoice: '',
  ttsRate: 0,
  silenceTimeoutMs: 1800,
  maxRecordSeconds: 45,
  speakReplies: true,
  desktopNotifications: true,
  allowDesktopActions: true,
  voiceConversationId: null,
  customApps: [],
};

export function VoiceAgentSettings({
  voiceState,
  externalHarnesses,
  onOpenHarnesses,
}: {
  voiceState?: VoiceStateSnapshot | null;
  externalHarnesses?: HarnessDetectionStatus[];
  onOpenHarnesses?: () => void;
}) {
  const codexStatus = externalHarnesses?.find(h => h.id === 'codex' || h.driver === 'codex');
  const chatgptConnected = codexStatus?.connected === true;
  const [chatgptAuth, setChatgptAuth] = useState<ProviderAuthFlowState | null>(null);

  useEffect(() => {
    if (!nativeAvailable || typeof api.onProviderAuth !== 'function') return;
    let stop: (() => void) | undefined;
    let disposed = false;
    void Promise.resolve(
      api.onProviderAuth(state => {
        if (codexStatus && state.instanceId === codexStatus.id) setChatgptAuth(state);
      }),
    ).then(fn => {
      if (disposed) (fn as (() => void) | undefined)?.();
      else stop = fn as (() => void) | undefined;
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [codexStatus?.id]);

  async function handleChatgptSignIn() {
    if (!codexStatus || typeof api.startProviderAuth !== 'function') return;
    setError('');
    try {
      // Runs the official `codex login` flow; no client spoofing, no token copying.
      setChatgptAuth(await api.startProviderAuth(codexStatus.id));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function handleUseChatgptForVoice() {
    if (!codexStatus || typeof api.getProviderHubSnapshot !== 'function') return;
    setError('');
    try {
      const snap = await api.getProviderHubSnapshot();
      await api.saveProviderHubConfig({ ...snap.config, defaultInstanceId: codexStatus.id });
      setNotice('Voice now uses your ChatGPT account.');
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const [config, setConfig] = useState<VoiceAgentConfig>(DEFAULT_VOICE_CONFIG);
  const [microphones, setMicrophones] = useState<AudioInputDevice[]>([
    { id: '', label: 'System default microphone', isDefault: true },
  ]);
  const [diag, setDiag] = useState<VoiceDiagnostics | null>(null);
  const [shortcutResult, setShortcutResult] = useState<VoiceShortcutInstallResult | null>(null);
  const [testPrompt, setTestPrompt] = useState('');
  const [aliasName, setAliasName] = useState('');
  const [aliasTarget, setAliasTarget] = useState('');
  const [saving, setSaving] = useState(false);
  const [loadingMics, setLoadingMics] = useState(false);
  const [testingMic, setTestingMic] = useState(false);
  const [micTestResult, setMicTestResult] = useState<MicrophoneTestResult | null>(null);
  const [runningTest, setRunningTest] = useState(false);
  const [installingShortcut, setInstallingShortcut] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  async function refreshMicrophones() {
    if (!nativeAvailable || typeof api.listAudioInputs !== 'function') return;
    setLoadingMics(true);
    try {
      setMicrophones(await api.listAudioInputs());
    } catch {
      // Keep default microphone option if pactl is unavailable.
    } finally {
      setLoadingMics(false);
    }
  }

  async function handleTestMicrophone() {
    if (!nativeAvailable || typeof api.testMicrophone !== 'function') return;
    setTestingMic(true);
    setError('');
    try {
      const res = await api.testMicrophone();
      setMicTestResult(res);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setTestingMic(false);
    }
  }

  async function load() {
    if (!nativeAvailable || typeof api.getVoiceAgentConfig !== 'function') return;
    setError('');
    try {
      const [cfg, diagnostics] = await Promise.all([
        api.getVoiceAgentConfig(),
        api.voiceAgentDiagnostics(),
      ]);
      setConfig(cfg);
      setDiag(diagnostics);
      void refreshMicrophones();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function save(next: VoiceAgentConfig, successMessage = 'Voice Agent settings saved.') {
    if (!nativeAvailable || typeof api.saveVoiceAgentConfig !== 'function') {
      setError('Open the desktop application to save Voice Agent settings.');
      return;
    }
    setConfig(next);
    setSaving(true);
    setError('');
    try {
      const saved = await api.saveVoiceAgentConfig(next);
      setConfig(saved);
      const diagnostics = await api.voiceAgentDiagnostics();
      setDiag(diagnostics);
      setNotice(successMessage);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleInstallShortcut() {
    if (!nativeAvailable || typeof api.installVoiceShortcut !== 'function') return;
    setInstallingShortcut(true);
    setError('');
    try {
      const result = await api.installVoiceShortcut(config.hotkey);
      setShortcutResult(result);
      setNotice(result.message);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setInstallingShortcut(false);
    }
  }

  async function handleRunTextTest(event: React.FormEvent) {
    event.preventDefault();
    const prompt = testPrompt.trim();
    if (!prompt || !nativeAvailable || typeof api.voiceAgentSubmitText !== 'function') return;
    setRunningTest(true);
    setError('');
    try {
      const snap = await api.voiceAgentSubmitText(prompt);
      setNotice(
        snap.lastAction ? `${snap.lastAction}: ${snap.lastReply}` : snap.lastReply || 'Command processed.',
      );
      setTestPrompt('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRunningTest(false);
    }
  }

  async function handleResetVoiceThread() {
    if (!nativeAvailable || typeof api.resetVoiceConversation !== 'function') return;
    setError('');
    try {
      await api.resetVoiceConversation();
      setNotice('Started a fresh background voice thread.');
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function addAlias() {
    const name = aliasName.trim();
    const target = aliasTarget.trim();
    if (!name || !target) return;
    const next: VoiceAgentConfig = {
      ...config,
      customApps: [
        ...config.customApps.filter(a => a.name.toLowerCase() !== name.toLowerCase()),
        { name, target },
      ],
    };
    setAliasName('');
    setAliasTarget('');
    void save(next, `Added voice app shortcut “${name}”.`);
  }

  function removeAlias(name: string) {
    const next: VoiceAgentConfig = {
      ...config,
      customApps: config.customApps.filter(a => a.name !== name),
    };
    void save(next, `Removed voice app shortcut “${name}”.`);
  }

  const isBusy = Boolean(voiceState && voiceState.phase !== 'idle' && voiceState.phase !== 'error');

  return (
    <div className="settings-page">
      <div className="page-heading">
        <div className="t3-page-head">
          <div>
            <h1>Voice Agent</h1>
            <p>
              Hands-free voice commands for your default harness and quick desktop actions, even when LocalLM runs in the system tray.
            </p>
          </div>
          <div className="t3-page-head-actions">
            <span className={`t3-pill ${isBusy ? 'active' : ''}`}>
              <span className={`t3-status-dot ${isBusy ? 'ready' : ''}`} aria-hidden="true" />
              {voiceState?.phase ?? 'idle'}
            </span>
            <button
              type="button"
              className="primary t3-compact-btn"
              disabled={!nativeAvailable}
              onClick={() => void api.voiceAgentToggle().catch(e => setError(errorMessage(e)))}
            >
              {isBusy ? <><Square size={13} /> Stop</> : <><Mic size={13} /> Talk now</>}
            </button>
          </div>
        </div>
      </div>

      {!nativeAvailable && (
        <p className="catalog-notice" role="status">
          Open the desktop application to configure background voice capture and shortcuts.
        </p>
      )}
      {notice && (
        <div className="t3-inline-status" role="status">
          <span>{notice}</span>
          <button
            type="button"
            className="icon-button"
            aria-label="Dismiss notice"
            onClick={() => setNotice('')}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {error && <p className="error-banner" role="alert">{error}</p>}

      <section className="preference-section" aria-labelledby="voice-bg-heading">
        <div className="preference-section-heading">
          <h2 id="voice-bg-heading">Background &amp; shortcut</h2>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <div className="preference-copy">
              <label htmlFor="voice-enabled">Enable Voice Agent</label>
              <p>Allows hotkey activation, desktop quick actions, and spoken replies.</p>
            </div>
            <input
              id="voice-enabled"
              type="checkbox"
              className="switch"
              aria-label="Enable Background Voice Agent"
              disabled={!nativeAvailable || saving}
              checked={config.enabled}
              onChange={e => void save({ ...config, enabled: e.target.checked })}
            />
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <label htmlFor="voice-tray">Keep running in background</label>
              <p>Closing the window hides LocalLM to the system tray so your global shortcut still works.</p>
            </div>
            <input
              id="voice-tray"
              type="checkbox"
              className="switch"
              aria-label="Keep running in background"
              disabled={!nativeAvailable || saving}
              checked={config.keepRunningInBackground}
              onChange={e => void save({ ...config, keepRunningInBackground: e.target.checked })}
            />
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <label htmlFor="voice-hotkey">Global desktop shortcut</label>
              <p>Wakes the background daemon over a local socket without opening the main window.</p>
            </div>
            <div className="t3-input-control">
              <input
                id="voice-hotkey"
                type="text"
                aria-label="Global desktop shortcut"
                value={config.hotkey}
                onChange={e => setConfig({ ...config, hotkey: e.target.value })}
                placeholder="Meta+Shift+Space"
              />
              <button
                type="button"
                className="secondary t3-compact-btn"
                disabled={!nativeAvailable || installingShortcut}
                onClick={() => void handleInstallShortcut()}
              >
                <Keyboard size={13} /> {installingShortcut ? 'Installing…' : 'Install Desktop Shortcut'}
              </button>
            </div>
          </div>

          {shortcutResult && (
            <div className="preference-row preference-row-block">
              <div className="t3-inline-meta">
                <span>Trigger: <code className="t3-inline-code">{shortcutResult.triggerScript}</code></span>
                {shortcutResult.desktopFile && (
                  <span>Desktop entry: <code className="t3-inline-code">{shortcutResult.desktopFile}</code></span>
                )}
              </div>
            </div>
          )}

          {codexStatus && (
            <div className="preference-row">
              <div className="preference-copy">
                <span className="preference-title">ChatGPT account</span>
                <span className="preference-desc">
                  {!codexStatus.installed
                    ? 'Install the official Codex CLI (`codex`) to sign in with ChatGPT.'
                    : chatgptConnected
                      ? `Signed in${codexStatus.authLabel ? ` · ${codexStatus.authLabel}` : ''}. Voice can use this account with no API key.`
                      : chatgptAuth && chatgptAuth.phase !== 'idle'
                        ? chatgptAuth.message || 'Waiting for ChatGPT sign-in…'
                        : 'Sign in with the official Codex login. No API key needed.'}
                </span>
              </div>
              {codexStatus.installed && (
                chatgptConnected ? (
                  <button
                    type="button"
                    className="secondary t3-compact-btn"
                    disabled={voiceState?.activeHarness === codexStatus.id}
                    onClick={() => void handleUseChatgptForVoice()}
                  >
                    {voiceState?.activeHarness === codexStatus.id ? 'In use' : 'Use for voice'}
                  </button>
                ) : (
                  <button type="button" className="secondary t3-compact-btn" onClick={() => void handleChatgptSignIn()}>
                    Sign in with ChatGPT
                  </button>
                )
              )}
            </div>
          )}

          {onOpenHarnesses && (
            <button
              type="button"
              className="preference-row preference-nav"
              onClick={onOpenHarnesses}
            >
              <span className="preference-copy">
                <span className="preference-title">Target provider</span>
                <span className="preference-desc">
                  Routing spoken tasks to{' '}
                  {voiceState?.activeHarness && voiceState.activeHarness !== 'locallm'
                    ? formatInstanceDisplayName(voiceState.activeHarness, externalHarnesses)
                    : 'LocalLM Native'}
                  .
                </span>
              </span>
              <ChevronRight size={17} className="preference-nav-chevron" />
            </button>
          )}
        </div>
      </section>

      <section className="preference-section" aria-labelledby="voice-audio-heading">
        <div className="preference-section-heading">
          <h2 id="voice-audio-heading">Microphone &amp; speech</h2>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <div className="preference-copy">
              <label htmlFor="voice-mic">Microphone</label>
              <p>Audio input device used for background PipeWire / ALSA recording.</p>
            </div>
            <div className="t3-input-control">
              <select
                id="voice-mic"
                aria-label="Microphone"
                value={config.microphone}
                onChange={e => void save({ ...config, microphone: e.target.value })}
              >
                {microphones.map(dev => (
                  <option key={dev.id || 'default'} value={dev.id}>
                    {dev.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="secondary t3-compact-btn"
                disabled={!nativeAvailable || testingMic}
                onClick={() => void handleTestMicrophone()}
              >
                <Mic size={13} /> {testingMic ? 'Testing…' : 'Test mic'}
              </button>
              <button
                type="button"
                className="secondary t3-compact-btn"
                aria-label="Refresh microphones"
                disabled={!nativeAvailable || loadingMics}
                onClick={() => void refreshMicrophones()}
              >
                <RefreshCw size={13} className={loadingMics ? 't3-spin' : ''} />
              </button>
            </div>
          </div>

          {micTestResult && (
            <div className="preference-row preference-row-block" role="status">
              <div className="t3-mic-meter-row">
                <div className="t3-mic-meter-track" aria-hidden="true">
                  <div
                    className={`t3-mic-meter-fill ${micTestResult.heardAudio ? 'live' : ''}`}
                    style={{ width: `${Math.min(100, Math.max(4, Math.round(micTestResult.peakLevel * 100)))}%` }}
                  />
                </div>
                <span className="preference-desc">{micTestResult.message}</span>
              </div>
            </div>
          )}

          <div className="preference-row">
            <div className="preference-copy">
              <label htmlFor="voice-language">Transcription language</label>
              <p>Keep Auto-detect or lock a language for faster, more accurate speech recognition.</p>
            </div>
            <select
              id="voice-language"
              aria-label="Transcription language"
              disabled={!nativeAvailable || saving}
              value={config.speechLanguage}
              onChange={e => void save({ ...config, speechLanguage: e.target.value })}
            >
              <option value="auto">Auto-detect</option>
              <option value="en">English (en)</option>
              <option value="hi">Hindi (hi)</option>
              <option value="es">Spanish (es)</option>
              <option value="fr">French (fr)</option>
              <option value="de">German (de)</option>
              <option value="ja">Japanese (ja)</option>
            </select>
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <label htmlFor="voice-fillers">Remove filler words</label>
              <p>Cleans spoken “um”, “uh”, and “hmm” before running commands or prompts.</p>
            </div>
            <input
              id="voice-fillers"
              type="checkbox"
              className="switch"
              aria-label="Remove filler words"
              disabled={!nativeAvailable || saving}
              checked={config.removeFillerWords}
              onChange={e => void save({ ...config, removeFillerWords: e.target.checked })}
            />
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <label htmlFor="voice-stt">Speech-to-Text</label>
              <p>Choose local Whisper for offline dictation, or an API key for cloud transcription.</p>
            </div>
            <select
              id="voice-stt"
              aria-label="Speech-to-Text backend"
              disabled={!nativeAvailable || saving}
              value={config.sttBackend}
              onChange={e => void save({ ...config, sttBackend: e.target.value as SttBackend })}
            >
              <option value="auto">Auto (Local → OpenAI → Gemini)</option>
              <option value="local-whisper">Local Whisper CLI</option>
              <option value="openai-whisper">OpenAI Whisper API</option>
              <option value="gemini-audio">Google Gemini Audio</option>
              <option value="custom-command">Custom STT command</option>
              <option value="browser">Browser Speech</option>
            </select>
          </div>

          {(config.sttBackend === 'local-whisper' || config.sttBackend === 'auto') && (
            <div className="preference-row preference-row-block">
              <div className="t3-field-grid">
                <label>
                  Whisper executable (optional)
                  <input
                    type="text"
                    aria-label="Whisper executable"
                    placeholder="whisper-cli or whisper"
                    value={config.whisperExecutable}
                    onChange={e => setConfig({ ...config, whisperExecutable: e.target.value })}
                  />
                </label>
                <label>
                  Whisper model path or name
                  <input
                    type="text"
                    aria-label="Whisper model path"
                    placeholder="/path/to/ggml-base.en.bin"
                    value={config.whisperModelPath}
                    onChange={e => setConfig({ ...config, whisperModelPath: e.target.value })}
                  />
                </label>
              </div>
              <div className="t3-row-actions">
                <button
                  type="button"
                  className="secondary t3-compact-btn"
                  disabled={saving}
                  onClick={() => void save(config)}
                >
                  Save Whisper paths
                </button>
              </div>
            </div>
          )}

          {config.sttBackend === 'custom-command' && (
            <div className="preference-row preference-row-block">
              <div className="field-row">
                <input
                  type="text"
                  aria-label="Custom STT command"
                  placeholder="whisper-cli -m ~/models/ggml-base.bin -f {audio} -nt"
                  value={config.customSttCommand}
                  onChange={e => setConfig({ ...config, customSttCommand: e.target.value })}
                />
                <button
                  type="button"
                  className="secondary t3-compact-btn"
                  disabled={saving}
                  onClick={() => void save(config)}
                >
                  Save
                </button>
              </div>
            </div>
          )}

          <div className="preference-row">
            <div className="preference-copy">
              <label htmlFor="voice-silence">Silence auto-stop</label>
              <p>Stops recording automatically after this much quiet once you finish speaking.</p>
            </div>
            <div className="t3-input-control">
              <input
                id="voice-silence"
                type="number"
                aria-label="Silence auto-stop"
                min={400}
                max={10000}
                step={100}
                value={config.silenceTimeoutMs}
                onChange={e => setConfig({ ...config, silenceTimeoutMs: Number(e.target.value) || 1800 })}
                onBlur={() => void save(config)}
              />
              <span className="preference-desc">ms</span>
            </div>
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <label htmlFor="voice-speak">Spoken replies</label>
              <p>Strips code blocks and reads back a concise spoken summary.</p>
            </div>
            <div className="t3-input-control">
              <select
                aria-label="Text-to-Speech backend"
                value={config.ttsBackend}
                disabled={!nativeAvailable || saving || !config.speakReplies}
                onChange={e => void save({ ...config, ttsBackend: e.target.value as TtsBackend })}
              >
                <option value="auto">Auto (System voice)</option>
                <option value="system">System TTS</option>
                <option value="browser">Browser Speech</option>
                <option value="off">Silent</option>
              </select>
              <input
                id="voice-speak"
                type="checkbox"
                className="switch"
                aria-label="Speak replies aloud"
                disabled={!nativeAvailable || saving}
                checked={config.speakReplies}
                onChange={e => void save({ ...config, speakReplies: e.target.checked })}
              />
            </div>
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <label htmlFor="voice-notify">Desktop notifications</label>
              <p>Shows a brief system notification when LocalLM is hidden in the tray.</p>
            </div>
            <input
              id="voice-notify"
              type="checkbox"
              className="switch"
              aria-label="Desktop notifications"
              disabled={!nativeAvailable || saving}
              checked={config.desktopNotifications}
              onChange={e => void save({ ...config, desktopNotifications: e.target.checked })}
            />
          </div>
        </div>
      </section>

      <section className="preference-section" aria-labelledby="voice-actions-heading">
        <div className="preference-section-heading">
          <h2 id="voice-actions-heading">Desktop quick actions</h2>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <div className="preference-copy">
              <label htmlFor="voice-desktop-actions">Allow safe desktop actions</label>
              <p>
                Handles “open YouTube”, “launch Firefox”, “switch harness to Antigravity”, and “show LocalLM” directly without a shell.
              </p>
            </div>
            <input
              id="voice-desktop-actions"
              type="checkbox"
              className="switch"
              aria-label="Allow safe desktop quick actions"
              disabled={!nativeAvailable || saving}
              checked={config.allowDesktopActions}
              onChange={e => void save({ ...config, allowDesktopActions: e.target.checked })}
            />
          </div>

          <details>
            <summary>Custom app shortcuts ({config.customApps.length})</summary>
            <div className="settings-details-body">
              {config.customApps.map(alias => (
                <div key={alias.name} className="t3-alias-row">
                  <strong>{alias.name}</strong>
                  <code className="t3-inline-code">{alias.target}</code>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove alias ${alias.name}`}
                    onClick={() => removeAlias(alias.name)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
              <div className="t3-alias-row">
                <input
                  type="text"
                  aria-label="Voice app alias name"
                  placeholder="Spoken name (e.g. editor)"
                  value={aliasName}
                  onChange={e => setAliasName(e.target.value)}
                />
                <input
                  type="text"
                  aria-label="Voice app alias target"
                  placeholder="Executable or https:// URL"
                  value={aliasTarget}
                  onChange={e => setAliasTarget(e.target.value)}
                />
                <button type="button" className="secondary t3-compact-btn" onClick={addAlias}>
                  <Plus size={13} /> Add
                </button>
              </div>
            </div>
          </details>
        </div>
      </section>

      <section className="preference-section" aria-labelledby="voice-test-heading">
        <div className="preference-section-heading">
          <h2 id="voice-test-heading">Test &amp; diagnostics</h2>
        </div>
        <div className="preference-group">
          <form className="preference-row preference-row-block" onSubmit={e => void handleRunTextTest(e)}>
            <label htmlFor="voice-sim-input">Simulate a spoken command</label>
            <div className="field-row">
              <input
                id="voice-sim-input"
                type="text"
                aria-label="Simulate voice command"
                placeholder='Try "open YouTube", "switch harness to antigravity", or any task…'
                value={testPrompt}
                onChange={e => setTestPrompt(e.target.value)}
              />
              <button
                type="submit"
                className="secondary t3-compact-btn"
                disabled={!nativeAvailable || runningTest || !testPrompt.trim()}
              >
                <Send size={13} /> {runningTest ? 'Running…' : 'Run'}
              </button>
            </div>
          </form>

          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Voice thread history</span>
              <span className="preference-desc">
                Background voice prompts keep one ongoing thread. Reset it to start fresh.
              </span>
            </div>
            <button
              type="button"
              className="secondary t3-compact-btn"
              disabled={!nativeAvailable}
              onClick={() => void handleResetVoiceThread()}
            >
              <RotateCcw size={13} /> Reset thread
            </button>
          </div>

          {diag && (
            <details open>
              <summary>System diagnostics</summary>
              <div className="settings-details-body">
                <dl className="t3-diag-table">
                  <dt>Desktop session</dt>
                  <dd>{diag.desktopEnv} ({diag.sessionType} · {diag.platform})</dd>
                  <dt>Audio recorder</dt>
                  <dd>{diag.recorderTool ?? 'Not detected (install pipewire-utils or alsa-utils)'}</dd>
                  <dt>Speech-to-Text</dt>
                  <dd>{diag.sttDetail}</dd>
                  <dt>System TTS</dt>
                  <dd>{diag.ttsTool ?? 'Not detected'}</dd>
                  <dt>Trigger socket</dt>
                  <dd><code className="t3-inline-code">{diag.socketPath}</code></dd>
                  <dt>Hotkey command</dt>
                  <dd><code className="t3-inline-code">{diag.shortcutTriggerCommand}</code></dd>
                </dl>
              </div>
            </details>
          )}
        </div>
      </section>
    </div>
  );
}
