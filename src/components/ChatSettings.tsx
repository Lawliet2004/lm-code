import { useEffect, useState } from 'react';
import { MessageSquare, SlidersHorizontal } from 'lucide-react';
import { errorMessage } from '../lib/api';
import type { Preferences } from '../lib/types';
import { PresentationDefaults } from './PresentationDefaults';

type ReasoningMode = NonNullable<Preferences['reasoningMode']>;

export interface ChatSettingsProps {
  preferences: Preferences;
  busy: boolean;
  nativeAvailable: boolean;
  onSave: (preferences: Preferences) => Promise<void>;
}

export function ChatSettings({
  preferences,
  busy,
  nativeAvailable,
  onSave,
}: ChatSettingsProps) {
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
    <div className="settings-page chat-settings">
      <div className="page-heading">
        <h1>Chat</h1>
        <p>Configure default response presentation and built-in API generation parameters.</p>
      </div>

      <section className="preference-section" aria-labelledby="chat-presentation-heading">
        <div className="preference-section-heading">
          <h2 id="chat-presentation-heading">
            <MessageSquare size={17} aria-hidden="true" />
            Presentation
          </h2>
        </div>
        <div className="preference-group">
          <PresentationDefaults />
        </div>
      </section>

      <section className="preference-section" aria-labelledby="chat-generation-heading">
        <div className="preference-section-heading">
          <h2 id="chat-generation-heading">
            <SlidersHorizontal size={17} aria-hidden="true" />
            Generation defaults (API providers)
          </h2>
        </div>
        <form className="preference-group" onSubmit={event => void save(event)}>
          <div className="preference-row">
            <div className="preference-copy">
              <label className="preference-title" htmlFor="chat-reasoning-mode">
                Default reasoning effort
              </label>
              <span className="preference-desc">
                Auto follows the model default. Quick lowers reasoning overhead; Think requests deeper reasoning where supported.
              </span>
            </div>
            <select
              id="chat-reasoning-mode"
              value={reasoningMode}
              disabled={disabled}
              onChange={event => setReasoningMode(event.target.value as ReasoningMode)}
            >
              <option value="auto">Auto</option>
              <option value="quick">Quick</option>
              <option value="think">Think</option>
            </select>
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <label className="preference-title" htmlFor="chat-temperature">
                Temperature
              </label>
              <span className="preference-desc">
                Controls randomness (0.0 is deterministic, 0.7 is balanced, up to 2.0).
              </span>
            </div>
            <input
              id="chat-temperature"
              type="number"
              min="0"
              max="2"
              step="0.05"
              value={temperature}
              disabled={disabled}
              onChange={event => setTemperature(event.target.value)}
              style={{ width: 96 }}
            />
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <label className="preference-title" htmlFor="chat-top-p">
                Top-P
              </label>
              <span className="preference-desc">
                Nucleus sampling cutoff between 0.05 and 1.0.
              </span>
            </div>
            <input
              id="chat-top-p"
              type="number"
              min="0.05"
              max="1"
              step="0.05"
              value={topP}
              disabled={disabled}
              onChange={event => setTopP(event.target.value)}
              style={{ width: 96 }}
            />
          </div>

          <div className="preference-row">
            <div className="preference-copy">
              <label className="preference-title" htmlFor="chat-max-tokens">
                Max response tokens
              </label>
              <span className="preference-desc">
                Upper token budget for each reply (includes reasoning tokens when emitted).
              </span>
            </div>
            <input
              id="chat-max-tokens"
              type="number"
              min="64"
              max="131072"
              step="64"
              value={maxTokens}
              disabled={disabled}
              onChange={event => setMaxTokens(event.target.value)}
              style={{ width: 112 }}
            />
          </div>

          <div className="preference-row preference-row-block">
            <div className="preference-copy">
              <label className="preference-title" htmlFor="chat-system-prompt">
                Custom system instructions
              </label>
              <span className="preference-desc">
                Prepended to API provider conversations. Connected CLI agents (ChatGPT, Antigravity, Claude, Grok, OpenCode) use their own profile instructions.
              </span>
            </div>
            <textarea
              id="chat-system-prompt"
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
                <span className="preference-desc">Desktop app required to persist settings.</span>
              )}
            </div>
          </div>
        </form>
      </section>

      {notice && (
        <p role="status" className="catalog-notice">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="error-banner">
          {error}
        </p>
      )}
    </div>
  );
}
