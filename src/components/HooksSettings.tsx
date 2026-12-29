import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { Hook } from '../lib/types';
import { SettingsLoadError } from '../settings/SettingsLayout';

const EVENTS: { value: Hook['event']; label: string }[] = [
  { value: 'pre_tool_use', label: 'Before tool' },
  { value: 'post_tool_use', label: 'After tool' },
  { value: 'run_finished', label: 'Run finished' },
];

/** User shell hooks around tool dispatch. These run commands in the task
 * workspace — they are not model tools and are invisible to the model. */
export function HooksSettings() {
  const [hooks, setHooks] = useState<Hook[] | null>(nativeAvailable ? null : []);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [loadError, setLoadError] = useState('');
  const request = useRef(0);

  const load = useCallback(async () => {
    if (!nativeAvailable) return;
    const id = ++request.current;
    setLoadError('');
    try {
      const value = await api.getHooks();
      if (id !== request.current) return;
      setHooks(value);
      setDirty(false);
    } catch (e) {
      if (id === request.current) setLoadError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void load();
    return () => { request.current++; };
  }, [load]);

  const update = (index: number, patch: Partial<Hook>) => {
    setDirty(true);
    setStatus('');
    setError('');
    setHooks(current =>
      current?.map((hook, i) => (i === index ? { ...hook, ...patch } : hook)) ?? null,
    );
  };

  const remove = (index: number) => {
    setDirty(true);
    setStatus('');
    setHooks(current => current?.filter((_, i) => i !== index) ?? null);
  };

  const add = () => {
    setDirty(true);
    setStatus('');
    setHooks(current => [
      ...(current ?? []),
      {
        id: `hook-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        event: 'pre_tool_use',
        matcher: '*',
        command: '',
        timeoutSecs: 30,
        enabled: true,
      },
    ]);
  };

  const save = async () => {
    if (!hooks || !nativeAvailable) return;
    for (let i = 0; i < hooks.length; i += 1) {
      if (!hooks[i].command.trim()) {
        setError(`Hook ${i + 1}: enter a shell command before saving.`);
        return;
      }
      if (!Number.isInteger(hooks[i].timeoutSecs) || hooks[i].timeoutSecs < 1 || hooks[i].timeoutSecs > 600) {
        setError(`Hook ${i + 1}: the timeout must be 1 to 600 seconds.`);
        return;
      }
    }
    setSaving(true);
    setStatus('');
    setError('');
    try {
      await api.saveHooks(hooks);
      setDirty(false);
      setStatus('Hooks saved.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1 id="hooks-title">Hooks</h1>
        <p>
          Shell commands that run around tool calls and run completion in the thread’s workspace. A{' '}
          <em>Before tool</em> hook exiting with code 2 blocks the call; its stderr reaches the
          model. An <em>After tool</em> hook&apos;s stdout is appended to the tool result.
        </p>
      </div>

      {!nativeAvailable && (
        <p className="catalog-notice" role="status">
          Open the desktop application to configure workspace hooks.
        </p>
      )}

      <section className="preference-section" aria-labelledby="hooks-list-heading">
        <div className="preference-section-heading">
          <h2 id="hooks-list-heading">Configured hooks</h2>
        </div>
        <div className="preference-group">
          {loadError ? (
            <SettingsLoadError what="hooks" error={loadError} onRetry={() => void load()}>
              <button type="button" className="secondary" onClick={() => { setLoadError(''); setHooks([]); }}>
                Start a new list
              </button>
            </SettingsLoadError>
          ) : hooks === null ? (
            <p className="panel-empty" role="status">
              Loading hooks…
            </p>
          ) : hooks.length === 0 ? (
            <p className="panel-empty">No hooks configured.</p>
          ) : (
            hooks.map((hook, index) => (
              <div className="hook-row" key={hook.id || `hook-${index}`}>
                <input
                  className="switch"
                  aria-label={`Hook ${index + 1} enabled`}
                  type="checkbox"
                  disabled={!nativeAvailable || saving}
                  checked={hook.enabled}
                  onChange={e => update(index, { enabled: e.target.checked })}
                />
                <select
                  aria-label={`Hook ${index + 1} event`}
                  disabled={!nativeAvailable || saving}
                  value={hook.event}
                  onChange={e => update(index, { event: e.target.value as Hook['event'] })}
                >
                  {EVENTS.map(event => (
                    <option key={event.value} value={event.value}>
                      {event.label}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={`Hook ${index + 1} matcher`}
                  spellCheck={false}
                  disabled={!nativeAvailable || saving}
                  value={hook.matcher}
                  placeholder="workspace_*"
                  onChange={e => update(index, { matcher: e.target.value })}
                />
                <input
                  aria-label={`Hook ${index + 1} command`}
                  spellCheck={false}
                  disabled={!nativeAvailable || saving}
                  value={hook.command}
                  placeholder="shell command"
                  onChange={e => update(index, { command: e.target.value })}
                />
                <input
                  aria-label={`Hook ${index + 1} timeout`}
                  type="number"
                  min={1}
                  max={600}
                  disabled={!nativeAvailable || saving}
                  title="Timeout in seconds, up to 600"
                  value={hook.timeoutSecs || ''}
                  onChange={e => update(index, { timeoutSecs: Number(e.target.value) })}
                />
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove hook ${index + 1}`}
                  disabled={!nativeAvailable || saving}
                  onClick={() => remove(index)}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))
          )}
          <div className="preference-row-actions">
            <button
              type="button"
              className="secondary"
              disabled={!nativeAvailable || saving || hooks === null}
              onClick={add}
            >
              <Plus size={15} />
              <span>Add hook</span>
            </button>
            <button
              type="button"
              className="primary"
              disabled={!nativeAvailable || saving || !hooks || !dirty}
              onClick={() => void save()}
            >
              {saving ? 'Saving…' : 'Save hooks'}
            </button>
          </div>
        </div>
      </section>

      {dirty && !saving && (
        <p className="settings-status" role="status">
          Unsaved changes.
        </p>
      )}
      {status && !dirty && (
        <p className="settings-status" role="status">
          {status}
        </p>
      )}
      {error && (
        <p className="error-banner" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
