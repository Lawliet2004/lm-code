import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { errorMessage } from '../lib/api';
import {
  FOLLOW_UP_BEHAVIOR_OPTIONS,
  SCREEN_READER_ANNOUNCEMENTS_OPTIONS,
  SEND_SHORTCUT_OPTIONS,
  TOOL_CALLS_VISIBILITY_OPTIONS,
  updateChatSettings,
  useChatSettings,
  type FollowUpBehavior,
  type ScreenReaderAnnouncements,
  type SendShortcutMode,
  type ToolCallsVisibility,
} from '../lib/chatSettings';
import type {
  ModelSelection,
  Preferences,
  ProviderConnection,
  ProviderHubSnapshot,
} from '../lib/types';
import { DefaultProviderControl } from '../settings/providers/DefaultProviderControl';
import type { Page } from './Sidebar';
import { PresentationDefaults } from './PresentationDefaults';
import './ProjectsSettings.css';
import './ChatSettings.css';

type ReasoningMode = NonNullable<Preferences['reasoningMode']>;

export interface ChatSettingsProps {
  preferences: Preferences;
  busy: boolean;
  nativeAvailable: boolean;
  onSave: (preferences: Preferences) => Promise<void>;
  providerHub?: { snapshot: ProviderHubSnapshot | null };
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection;
  runtimeModelPath?: string | null;
  onSetDefaultProvider?: (
    instanceId: string,
    options?: { modelId?: string; preferredModel?: ModelSelection; applyToDraft?: boolean },
  ) => Promise<void>;
  onNavigate?: (page: Page) => void;
}

export function ChatSettings({
  preferences,
  busy,
  nativeAvailable,
  onSave,
  providerHub,
  providers,
  preferredModel,
  runtimeModelPath,
  onSetDefaultProvider,
  onNavigate,
}: ChatSettingsProps) {
  const chatSettings = useChatSettings();
  const [composerAdvancedOpen, setComposerAdvancedOpen] = useState(true);
  const [generationOpen, setGenerationOpen] = useState(false);
  const [savingDefault, setSavingDefault] = useState(false);
  const [defaultError, setDefaultError] = useState('');

  async function updateDefaultProvider(
    instanceId: string,
    options?: { modelId?: string; preferredModel?: ModelSelection },
  ) {
    if (!onSetDefaultProvider || savingDefault) return;
    setSavingDefault(true);
    setDefaultError('');
    try {
      await onSetDefaultProvider(instanceId, { ...options, applyToDraft: true });
    } catch (e) {
      setDefaultError(errorMessage(e));
    } finally {
      setSavingDefault(false);
    }
  }

  const [systemPrompt, setSystemPrompt] = useState(preferences.systemPrompt);
  const [temperature, setTemperature] = useState(String(preferences.temperature));
  const [topP, setTopP] = useState(String(preferences.topP));
  const [maxTokens, setMaxTokens] = useState(String(preferences.maxTokens));
  const [reasoningMode, setReasoningMode] = useState<ReasoningMode>(
    preferences.reasoningMode ?? 'auto',
  );
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setSystemPrompt(preferences.systemPrompt);
    setTemperature(String(preferences.temperature));
    setTopP(String(preferences.topP));
    setMaxTokens(String(preferences.maxTokens));
    setReasoningMode(preferences.reasoningMode ?? 'auto');
  }, [preferences]);

  const disabled = busy || saving || !nativeAvailable;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (disabled) return;
    setError('');
    setNotice('');

    const parsedTemp = Number(temperature);
    const parsedTopP = Number(topP);
    const parsedMaxTokens = Math.round(Number(maxTokens));

    if (!Number.isFinite(parsedTemp) || parsedTemp < 0 || parsedTemp > 2) {
      setError('Temperature must be a number between 0 and 2.');
      return;
    }
    if (!Number.isFinite(parsedTopP) || parsedTopP <= 0 || parsedTopP > 1) {
      setError('Top-P must be a number greater than 0 and at most 1.');
      return;
    }
    if (!Number.isFinite(parsedMaxTokens) || parsedMaxTokens < 64 || parsedMaxTokens > 131072) {
      setError('Max response tokens must be between 64 and 131,072.');
      return;
    }

    setSaving(true);
    try {
      await onSave({
        ...preferences,
        systemPrompt,
        temperature: parsedTemp,
        topP: parsedTopP,
        maxTokens: parsedMaxTokens,
        reasoningMode,
      });
      setNotice('Chat generation defaults saved.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="settings-page chat-settings chat-settings-page">
      {providerHub?.snapshot?.config && onSetDefaultProvider && (
        <>
          <DefaultProviderControl
            variant="settings"
            config={providerHub.snapshot.config}
            statuses={providerHub.snapshot.statuses}
            providers={providers}
            preferredModel={preferredModel}
            runtimeModelPath={runtimeModelPath}
            busy={busy || savingDefault}
            nativeAvailable={nativeAvailable}
            onSelectDefaultProvider={id => updateDefaultProvider(id)}
            onSelectDefaultExternalModel={(id, modelId) =>
              updateDefaultProvider(id, { modelId })
            }
            onSelectDefaultBuiltInModel={selection =>
              updateDefaultProvider('lmcode', { preferredModel: selection })
            }
            onOpenHarnesses={onNavigate ? () => onNavigate('harnesses') : undefined}
            onOpenApiProviders={onNavigate ? () => onNavigate('api-providers') : undefined}
          />
          {defaultError && (
            <p className="settings-error" role="alert">
              {defaultError}
            </p>
          )}
        </>
      )}

      {/* Composer */}
      <section className="projects-section" aria-labelledby="chat-composer-heading">
        <h2 id="chat-composer-heading" className="projects-section-heading">
          Composer
        </h2>
        <div className="projects-card">
          <div className="projects-row">
            <div className="projects-row-copy">
              <label htmlFor="chat-rich-text-composer" className="projects-row-title">
                Rich text composer
              </label>
              <p className="projects-row-desc">Show formatted Markdown as you type.</p>
            </div>
            <div className="projects-row-controls">
              <input
                id="chat-rich-text-composer"
                type="checkbox"
                role="switch"
                className="switch chat-settings-switch"
                aria-label="Rich text composer"
                checked={chatSettings.richTextComposer}
                onChange={event =>
                  updateChatSettings({ richTextComposer: event.target.checked })
                }
              />
            </div>
          </div>

          <div className="projects-row">
            <div className="projects-row-copy">
              <label htmlFor="chat-send-shortcut" className="projects-row-title">
                Send shortcut
              </label>
              <p className="projects-row-desc">
                Choose when Enter sends a prompt or inserts a new line
              </p>
            </div>
            <div className="projects-row-controls">
              <select
                id="chat-send-shortcut"
                className="chat-settings-select"
                value={chatSettings.sendShortcut}
                onChange={event =>
                  updateChatSettings({ sendShortcut: event.target.value as SendShortcutMode })
                }
              >
                {SEND_SHORTCUT_OPTIONS.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <button
              type="button"
              className="chat-advanced-toggle"
              aria-expanded={composerAdvancedOpen}
              onClick={() => setComposerAdvancedOpen(open => !open)}
            >
              {composerAdvancedOpen ? (
                <ChevronDown size={14} aria-hidden="true" />
              ) : (
                <ChevronRight size={14} aria-hidden="true" />
              )}
              <span>Advanced</span>
            </button>

            {composerAdvancedOpen && (
              <div className="chat-advanced-panel">
                <div className="projects-row">
                  <div className="projects-row-copy">
                    <label htmlFor="chat-show-skills-slash" className="projects-row-title">
                      Show skills in slash menu
                    </label>
                    <p className="projects-row-desc">
                      Also include skills in the / command menu. Skills always appear when you type $.
                    </p>
                  </div>
                  <div className="projects-row-controls">
                    <input
                      id="chat-show-skills-slash"
                      type="checkbox"
                      role="switch"
                      className="switch chat-settings-switch"
                      aria-label="Show skills in slash menu"
                      checked={chatSettings.showSkillsInSlashMenu}
                      onChange={event =>
                        updateChatSettings({ showSkillsInSlashMenu: event.target.checked })
                      }
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Follow-ups */}
      <section className="projects-section" aria-labelledby="chat-followups-heading">
        <h2 id="chat-followups-heading" className="projects-section-heading">
          Follow-ups
        </h2>
        <div className="projects-card">
          <div className="projects-row">
            <div className="projects-row-copy">
              <label htmlFor="chat-followup-behavior" className="projects-row-title">
                Follow-up behavior
              </label>
              <p className="projects-row-desc">
                Queue follow-ups while the agent runs or steer the current run. Press Ctrl + Enter to do the opposite for one message.
              </p>
            </div>
            <div className="projects-row-controls">
              <select
                id="chat-followup-behavior"
                className="chat-settings-select"
                value={chatSettings.followUpBehavior}
                onChange={event =>
                  updateChatSettings({ followUpBehavior: event.target.value as FollowUpBehavior })
                }
              >
                {FOLLOW_UP_BEHAVIOR_OPTIONS.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </section>

      {/* Activity */}
      <section className="projects-section" aria-labelledby="chat-activity-heading">
        <h2 id="chat-activity-heading" className="projects-section-heading">
          Activity
        </h2>
        <div className="projects-card">
          <div className="projects-row">
            <div className="projects-row-copy">
              <label htmlFor="chat-tool-calls" className="projects-row-title">
                Tool calls in chat
              </label>
              <p className="projects-row-desc">
                Hide the commands, edits, and searches agents run. Hide successful keeps failures. Zen shows only final answers. Approvals, questions, and errors always show.
              </p>
            </div>
            <div className="projects-row-controls">
              <select
                id="chat-tool-calls"
                className="chat-settings-select"
                value={chatSettings.toolCallsInChat}
                onChange={event =>
                  updateChatSettings({ toolCallsInChat: event.target.value as ToolCallsVisibility })
                }
              >
                {TOOL_CALLS_VISIBILITY_OPTIONS.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </section>

      {/* Screen reader */}
      <section className="projects-section" aria-labelledby="chat-screen-reader-heading">
        <h2 id="chat-screen-reader-heading" className="projects-section-heading">
          Screen reader
        </h2>
        <div className="projects-card">
          <div className="projects-row">
            <div className="projects-row-copy">
              <label htmlFor="chat-sr-announcements" className="projects-row-title">
                Screen reader announcements
              </label>
              <p className="projects-row-desc">
                What a screen reader hears from the open thread: a turn starting, needing you, and ending. Status and messages adds what the agent writes before its last message. Everything adds each step.
              </p>
            </div>
            <div className="projects-row-controls">
              <select
                id="chat-sr-announcements"
                className="chat-settings-select"
                value={chatSettings.screenReaderAnnouncements}
                onChange={event =>
                  updateChatSettings({
                    screenReaderAnnouncements: event.target.value as ScreenReaderAnnouncements,
                  })
                }
              >
                {SCREEN_READER_ANNOUNCEMENTS_OPTIONS.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="projects-row">
            <div className="projects-row-copy">
              <label htmlFor="chat-sr-window-title" className="projects-row-title">
                Screen reader window title
              </label>
              <p className="projects-row-desc">
                Start the window title with the thread&apos;s status, like Needs approval, and its name, so screen readers read them first when you switch apps. Taskbars, shared screens, and time trackers see it too.
              </p>
            </div>
            <div className="projects-row-controls">
              <input
                id="chat-sr-window-title"
                type="checkbox"
                role="switch"
                className="switch chat-settings-switch"
                aria-label="Screen reader window title"
                checked={chatSettings.screenReaderWindowTitle}
                onChange={event =>
                  updateChatSettings({ screenReaderWindowTitle: event.target.checked })
                }
              />
            </div>
          </div>
        </div>
      </section>

      {/* Response & API provider defaults */}
      <section className="projects-section" aria-labelledby="chat-defaults-heading">
        <h2 id="chat-defaults-heading" className="projects-section-heading">
          Presentation &amp; API defaults
        </h2>
        <div className="projects-card">
          <PresentationDefaults />

          <div>
            <button
              type="button"
              className="chat-advanced-toggle"
              aria-expanded={generationOpen}
              onClick={() => setGenerationOpen(open => !open)}
            >
              {generationOpen ? (
                <ChevronDown size={14} aria-hidden="true" />
              ) : (
                <ChevronRight size={14} aria-hidden="true" />
              )}
              <span>Generation defaults (API providers)</span>
            </button>

            {generationOpen && (
              <form className="chat-generation-panel" onSubmit={event => void save(event)}>
                <div className="projects-row">
                  <div className="projects-row-copy">
                    <label className="projects-row-title" htmlFor="chat-reasoning-mode">
                      Default reasoning effort
                    </label>
                    <p className="projects-row-desc">
                      Auto follows the model default. Quick lowers reasoning overhead; Think requests deeper reasoning where supported.
                    </p>
                  </div>
                  <div className="projects-row-controls">
                    <select
                      id="chat-reasoning-mode"
                      className="chat-settings-select"
                      value={reasoningMode}
                      disabled={disabled}
                      onChange={event => setReasoningMode(event.target.value as ReasoningMode)}
                    >
                      <option value="auto">Auto</option>
                      <option value="quick">Quick</option>
                      <option value="think">Think</option>
                    </select>
                  </div>
                </div>

                <div className="projects-row">
                  <div className="projects-row-copy">
                    <label className="projects-row-title" htmlFor="chat-temperature">
                      Temperature
                    </label>
                    <p className="projects-row-desc">
                      Controls randomness (0.0 is deterministic, 0.7 is balanced, up to 2.0).
                    </p>
                  </div>
                  <div className="projects-row-controls">
                    <input
                      id="chat-temperature"
                      type="number"
                      min="0"
                      max="2"
                      step="0.05"
                      className="chat-generation-input"
                      value={temperature}
                      disabled={disabled}
                      onChange={event => setTemperature(event.target.value)}
                    />
                  </div>
                </div>

                <div className="projects-row">
                  <div className="projects-row-copy">
                    <label className="projects-row-title" htmlFor="chat-top-p">
                      Top-P
                    </label>
                    <p className="projects-row-desc">
                      Nucleus sampling cutoff between 0.05 and 1.0.
                    </p>
                  </div>
                  <div className="projects-row-controls">
                    <input
                      id="chat-top-p"
                      type="number"
                      min="0.05"
                      max="1"
                      step="0.05"
                      className="chat-generation-input"
                      value={topP}
                      disabled={disabled}
                      onChange={event => setTopP(event.target.value)}
                    />
                  </div>
                </div>

                <div className="projects-row">
                  <div className="projects-row-copy">
                    <label className="projects-row-title" htmlFor="chat-max-tokens">
                      Max response tokens
                    </label>
                    <p className="projects-row-desc">
                      Upper token budget for each reply (includes reasoning tokens when emitted).
                    </p>
                  </div>
                  <div className="projects-row-controls">
                    <input
                      id="chat-max-tokens"
                      type="number"
                      min="64"
                      max="131072"
                      step="64"
                      className="chat-generation-input"
                      value={maxTokens}
                      disabled={disabled}
                      onChange={event => setMaxTokens(event.target.value)}
                    />
                  </div>
                </div>

                <div className="chat-generation-stacked">
                  <div className="projects-row-copy">
                    <label className="projects-row-title" htmlFor="chat-system-prompt">
                      Custom system instructions
                    </label>
                    <p className="projects-row-desc">
                      Prepended to API provider conversations. Connected CLI agents (ChatGPT, Antigravity, Claude, Grok, OpenCode) use their own profile instructions.
                    </p>
                  </div>
                  <textarea
                    id="chat-system-prompt"
                    className="chat-generation-textarea"
                    rows={4}
                    value={systemPrompt}
                    disabled={disabled}
                    placeholder="Optional instructions for API provider chats…"
                    onChange={event => setSystemPrompt(event.target.value)}
                  />
                  <div className="field-row">
                    <button type="submit" className="primary" disabled={disabled}>
                      {saving ? 'Saving…' : 'Save defaults'}
                    </button>
                    {!nativeAvailable && (
                      <span className="projects-row-desc">Desktop app required to persist settings.</span>
                    )}
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      </section>

      {notice && (
        <p role="status" className="catalog-notice chat-settings-feedback">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="error-banner chat-settings-feedback">
          {error}
        </p>
      )}
    </div>
  );
}
