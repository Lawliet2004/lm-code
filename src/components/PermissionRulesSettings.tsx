import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { PermissionRuleView } from '../lib/types';
import { SettingsLoadError } from '../settings/SettingsLayout';

const ACTIONS: PermissionRuleView['action'][] = ['command', 'path', 'tool', 'host'];
const EFFECTS: PermissionRuleView['effect'][] = ['allow', 'ask', 'deny'];

const HINTS: Record<PermissionRuleView['action'], string> = {
  command:
    'A shell command prefix. "cargo test*" allows cargo test and cargo test --all. A trailing " *" also matches the bare command.',
  path: 'A workspace path. "**" crosses directories, "*" does not. "src/**" matches every file under src.',
  tool: 'A tool name, optionally with a trailing "*" to cover a family.',
  host: 'A web host. "*.example.com" matches api.example.com but not example.com.',
};
const EXAMPLES: Record<PermissionRuleView['action'], string> = {
  command: 'cargo test*',
  path: 'src/**',
  tool: 'workspace_*',
  host: '*.example.com',
};

interface DraftRule extends PermissionRuleView {
  draftId: string;
}

function makeDraft(rule: PermissionRuleView, idx: number): DraftRule {
  return { ...rule, draftId: `rule-${idx}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` };
}

/**
 * Rule-based permissions.
 *
 * The access mode decides the calls no rule matched. A rule is the user's
 * explicit instruction and is evaluated first: a deny refuses the call even
 * under full access, an allow permits it without a prompt, and an ask forces
 * a prompt even under full access. Rules are never written by the model.
 */
export function PermissionRulesSettings() {
  // Null until the saved rules are known. Saving replaces every rule, so an
  // unread list must never look like an empty one that can be edited.
  const [rules, setRules] = useState<DraftRule[] | null>(nativeAvailable ? null : []);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const request = useRef(0);

  const load = useCallback(async () => {
    if (!nativeAvailable) return;
    const id = ++request.current;
    setLoadError('');
    try {
      const value = await api.listPermissionRules();
      if (id !== request.current) return;
      setRules(value.map(makeDraft));
      setDirty(false);
    } catch (err) {
      if (id === request.current) setLoadError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    void load();
    return () => { request.current++; };
  }, [load]);

  const save = async (next: DraftRule[] | null) => {
    if (!nativeAvailable || !next) return;
    for (let i = 0; i < next.length; i += 1) {
      if (!next[i].resource.trim()) {
        setError(`Rule ${i + 1}: enter a resource pattern before saving.`);
        return;
      }
    }
    setBusy(true);
    setStatus('');
    setError('');
    try {
      const payload: PermissionRuleView[] = next.map(({ action, resource, effect }) => ({
        action,
        resource: resource.trim(),
        effect,
      }));
      await api.savePermissionRules(payload);
      setRules(payload.map(makeDraft));
      setDirty(false);
      setStatus('Rules saved.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const update = (index: number, patch: Partial<PermissionRuleView>) => {
    setDirty(true);
    setStatus('');
    setError('');
    setRules(current =>
      current?.map((rule, position) => (position === index ? { ...rule, ...patch } : rule)) ?? null,
    );
  };

  return (
    <div className="settings-page permission-rules">
      <div className="page-heading">
        <h1>Permission rules</h1>
        <p>
          Rules are evaluated before the access mode and the last matching rule wins. A matching{' '}
          <strong>deny</strong> always blocks the call, <strong>ask</strong> always prompts even in
          Full access, and <strong>allow</strong> lets the call run without prompting. The model can
          never write or modify permission rules.
        </p>
      </div>

      {!nativeAvailable && (
        <p className="catalog-notice" role="status">
          Open the desktop application to configure permission rules.
        </p>
      )}

      <section className="preference-section" aria-labelledby="permission-rules-heading">
        <div className="preference-section-heading">
          <h2 id="permission-rules-heading">Rules</h2>
          <p>Match by tool alias, shell command prefix, file path glob, or web host.</p>
        </div>
        <div className="preference-group">
          {loadError ? (
            <SettingsLoadError what="permission rules" error={loadError} onRetry={() => void load()}>
              <button type="button" className="secondary" onClick={() => { setLoadError(''); setRules([]); }}>
                Start a new list
              </button>
            </SettingsLoadError>
          ) : rules === null ? (
            <p className="panel-empty" role="status">
              Loading rules…
            </p>
          ) : rules.length === 0 ? (
            <p className="panel-empty">No rules. Every call follows the access mode.</p>
          ) : (
            <ul className="permission-rule-list">
              {rules.map((rule, index) => (
                <li key={rule.draftId}>
                  <select
                    aria-label={`Rule ${index + 1} action`}
                    disabled={!nativeAvailable || busy}
                    value={rule.action}
                    onChange={event =>
                      update(index, {
                        action: event.target.value as PermissionRuleView['action'],
                      })
                    }
                  >
                    {ACTIONS.map(action => (
                      <option key={action} value={action}>
                        {action}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label={`Rule ${index + 1} resource`}
                    disabled={!nativeAvailable || busy}
                    value={rule.resource}
                    placeholder={EXAMPLES[rule.action]}
                    title={HINTS[rule.action]}
                    onChange={event => update(index, { resource: event.target.value })}
                  />
                  <select
                    aria-label={`Rule ${index + 1} effect`}
                    disabled={!nativeAvailable || busy}
                    value={rule.effect}
                    onChange={event =>
                      update(index, {
                        effect: event.target.value as PermissionRuleView['effect'],
                      })
                    }
                  >
                    {EFFECTS.map(effect => (
                      <option key={effect} value={effect}>
                        {effect}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove rule ${index + 1}`}
                    disabled={!nativeAvailable || busy}
                    onClick={() => {
                      setDirty(true);
                      setStatus('');
                      setRules(current =>
                        current?.filter((_, position) => position !== index) ?? null,
                      );
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="preference-row-actions">
            <button
              type="button"
              className="secondary"
              disabled={!nativeAvailable || busy || !rules}
              onClick={() => {
                setDirty(true);
                setStatus('');
                setRules(current => [
                  ...(current ?? []),
                  makeDraft({ action: 'command', resource: '', effect: 'allow' }, current?.length ?? 0),
                ]);
              }}
            >
              <Plus size={15} />
              <span>Add rule</span>
            </button>
            <button
              type="button"
              className="primary"
              disabled={!nativeAvailable || busy || !rules || !dirty}
              onClick={() => void save(rules)}
            >
              {busy ? 'Saving…' : 'Save rules'}
            </button>
          </div>
        </div>
      </section>

      {dirty && !busy && (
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
