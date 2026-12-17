import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { PluginView } from '../lib/types';

function parseArgv(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaping = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (escaping) current += '\\';
  if (current.length > 0) args.push(current);
  return args;
}

function pluginDeleteTarget(plugin: PluginView): string {
  if (plugin.name.trim()) return plugin.name.trim();
  const base = plugin.path.split(/[\\/]/).pop() ?? '';
  return base.replace(/\.json$/i, '');
}

const BLANK = (): PluginView => ({
  name: '',
  description: '',
  command: [],
  arguments: {},
  required: [],
  timeoutSeconds: 60,
  path: '',
  status: 'ok',
});

/**
 * User-authored plugin tools.
 *
 * A plugin is a command the user chose to expose to the model. It runs with
 * the user's privileges, so it is gated behind the same capability as shell
 * execution and it always asks for approval. The command is an argv list,
 * never a shell string: nothing the model supplies is ever interpolated into
 * a command line.
 */
export function PluginSettings() {
  const [plugins, setPlugins] = useState<PluginView[]>([]);
  const [draft, setDraft] = useState<PluginView>(BLANK());
  const [commandText, setCommandText] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(!nativeAvailable);

  useEffect(() => {
    if (!nativeAvailable) return;
    let live = true;
    void api
      .listPlugins()
      .then(value => {
        if (live) {
          setPlugins(value);
          setLoaded(true);
        }
      })
      .catch(err => {
        if (live) {
          setError(errorMessage(err));
          setLoaded(true);
        }
      });
    return () => {
      live = false;
    };
  }, []);

  const parsedCommand = parseArgv(commandText);

  const save = async () => {
    if (!nativeAvailable) return;
    setBusy(true);
    setStatus('');
    setError('');
    try {
      const payload: PluginView = {
        ...draft,
        name: draft.name.trim(),
        command: parsedCommand,
      };
      const saved = await api.savePlugin(payload);
      setPlugins(current => [...current.filter(plugin => plugin.name !== saved.name), saved]);
      setDraft(BLANK());
      setCommandText('');
      setStatus(`Saved ${saved.name}.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (plugin: PluginView) => {
    const target = pluginDeleteTarget(plugin);
    if (!nativeAvailable || !target) return;
    setBusy(true);
    setStatus('');
    setError('');
    try {
      await api.removePlugin(target);
      setPlugins(current => current.filter(item => pluginDeleteTarget(item) !== target && item.path !== plugin.path));
      setStatus(`Removed ${target}.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-page plugin-settings">
      <div className="page-heading">
        <h1>Plugin tools</h1>
        <p>
          A plugin exposes one command to the model. It runs with your privileges, so it always
          asks for approval and is disabled together with shell execution. The command is an
          argument list — the model never supplies shell text.
        </p>
      </div>

      {!nativeAvailable && (
        <p className="catalog-notice" role="status">
          Open the desktop application to manage custom plugin tools.
        </p>
      )}

      <section className="preference-section" aria-labelledby="plugins-installed-heading">
        <div className="preference-section-heading">
          <h2 id="plugins-installed-heading">Installed plugins</h2>
        </div>
        <div className="preference-group">
          {!loaded ? (
            <p className="panel-empty" role="status">
              Loading plugins…
            </p>
          ) : plugins.length === 0 ? (
            <p className="panel-empty">No plugins installed.</p>
          ) : (
            <ul className="plugin-list">
              {plugins.map(plugin => (
                <li
                  key={plugin.name || plugin.path}
                  className={plugin.status === 'error' ? 'invalid' : ''}
                >
                  <div>
                    <span className="preference-title">
                      {plugin.name || plugin.path.split('/').pop()}
                    </span>
                    {plugin.status === 'error' ? (
                      <p className="settings-error">{plugin.error}</p>
                    ) : (
                      <p className="preference-desc">{plugin.description || 'No description.'}</p>
                    )}
                    {plugin.status === 'ok' && (
                      <code className="plugin-command">{plugin.command.join(' ')}</code>
                    )}
                  </div>
                  {pluginDeleteTarget(plugin) && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Remove plugin ${pluginDeleteTarget(plugin)}`}
                      disabled={!nativeAvailable || busy}
                      onClick={() => void remove(plugin)}
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="preference-section" aria-labelledby="plugins-add-heading">
        <div className="preference-section-heading">
          <h2 id="plugins-add-heading">Add a plugin</h2>
        </div>
        <form
          onSubmit={event => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={!nativeAvailable || busy}>
            <div className="preference-group">
              <div className="preference-row preference-row-block">
                <div className="preference-copy">
                  <label htmlFor="plugin-name">Name</label>
                </div>
                <input
                  id="plugin-name"
                  value={draft.name}
                  placeholder="deploy"
                  onChange={event => setDraft(current => ({ ...current, name: event.target.value }))}
                />
              </div>
              <div className="preference-row preference-row-block">
                <div className="preference-copy">
                  <label htmlFor="plugin-description">Description</label>
                </div>
                <input
                  id="plugin-description"
                  value={draft.description}
                  placeholder="Deploy the current build to staging."
                  onChange={event =>
                    setDraft(current => ({ ...current, description: event.target.value }))
                  }
                />
              </div>
              <div className="preference-row preference-row-block">
                <div className="preference-copy">
                  <label htmlFor="plugin-command">Command (argument list)</label>
                  <p>Space-separated executable and fixed arguments. Quote paths containing spaces.</p>
                </div>
                <input
                  id="plugin-command"
                  value={commandText}
                  placeholder="bash scripts/deploy.sh"
                  onChange={event => setCommandText(event.target.value)}
                />
              </div>
              <div className="preference-row">
                <div className="preference-copy">
                  <label htmlFor="plugin-timeout">Timeout (seconds)</label>
                </div>
                <input
                  id="plugin-timeout"
                  type="number"
                  min={1}
                  max={600}
                  value={draft.timeoutSeconds}
                  onChange={event =>
                    setDraft(current => ({
                      ...current,
                      timeoutSeconds: Math.max(
                        1,
                        Math.min(600, Number.parseInt(event.target.value, 10) || 60),
                      ),
                    }))
                  }
                />
              </div>
              <div className="preference-row-actions">
                <button
                  type="submit"
                  className="primary"
                  disabled={!nativeAvailable || busy || !draft.name.trim() || !parsedCommand.length}
                >
                  <Plus size={15} />
                  <span>{busy ? 'Saving…' : 'Save plugin'}</span>
                </button>
              </div>
            </div>
          </fieldset>
        </form>
      </section>

      {status && (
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
