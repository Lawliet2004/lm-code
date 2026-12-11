import { useEffect, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { DatabaseProfile, DebuggerPolicy, HttpCredentialView, ProfilerConfig } from '../lib/types';

const freshProfile = (): DatabaseProfile => ({
  id: '',
  name: '',
  engine: 'postgres',
  host: 'localhost',
  port: 5432,
  database: '',
  username: '',
  tls: 'verify-full',
  scratchProfileId: null,
  dumpExecutable: '',
  restoreExecutable: '',
});

export function DevelopmentSettings() {
  const [policy, setPolicy] = useState<DebuggerPolicy>({
    requestTimeoutSeconds: 30,
    idleTimeoutSeconds: 900,
    lifetimeSeconds: 7200,
  });
  const [profiler, setProfiler] = useState<ProfilerConfig>({
    nativeExecutable: '',
    exportExecutable: '',
    exportProfile: '',
  });
  const [origins, setOrigins] = useState('');
  const [credentials, setCredentials] = useState<HttpCredentialView[]>([]);
  const [profiles, setProfiles] = useState<DatabaseProfile[]>([]);
  const [profile, setProfile] = useState(freshProfile);
  const [password, setPassword] = useState('');
  const [credentialName, setCredentialName] = useState('');
  const [credentialOrigin, setCredentialOrigin] = useState('');
  const [header, setHeader] = useState('Authorization');
  const [secret, setSecret] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    if (nativeAvailable) {
      void Promise.all([
        api.getDebuggerPolicy(),
        api.getProfilerConfig(),
        api.getReferenceOrigins(),
        api.listHttpCredentials(),
        api.listDatabaseProfiles(),
      ])
        .then(([p, f, o, c, d]) => {
          if (active) {
            setPolicy(p);
            setProfiler(f);
            setOrigins(o.join('\n'));
            setCredentials(c);
            setProfiles(d);
            setLoaded(true);
          }
        })
        .catch(e => {
          if (active) setError(errorMessage(e));
        });
    }
    return () => {
      active = false;
    };
  }, []);

  async function action(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const disabled = !nativeAvailable || !loaded || busy;

  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1>Development tools</h1>
        <p>Configure debugger sessions, CPU profiling, API credentials and database connections.</p>
      </div>

      {!nativeAvailable && (
        <p className="catalog-notice" role="status">
          Open the desktop application to configure development tools.
        </p>
      )}

      <form
        onSubmit={event => {
          event.preventDefault();
          void action(async () => {
            await api.saveDebuggerPolicy(policy);
            await api.saveProfilerConfig(profiler);
            await api.saveReferenceOrigins(
              origins
                .split('\n')
                .map(v => v.trim())
                .filter(Boolean),
            );
            setNotice('Development tool settings saved.');
          });
        }}
      >
        <fieldset disabled={disabled}>
          <section className="preference-section" aria-labelledby="dev-debug-heading">
            <div className="preference-section-heading">
              <h2 id="dev-debug-heading">Debugger sessions</h2>
            </div>
            <div className="preference-group">
              {(
                [
                  ['requestTimeoutSeconds', 'Request timeout', 120],
                  ['idleTimeoutSeconds', 'Idle session timeout', 86400],
                  ['lifetimeSeconds', 'Maximum session lifetime', 86400],
                ] as const
              ).map(([key, label, max]) => (
                <div className="preference-row" key={key}>
                  <div className="preference-copy">
                    <label htmlFor={`debug-${key}`}>{label} (seconds)</label>
                  </div>
                  <input
                    id={`debug-${key}`}
                    type="number"
                    min={1}
                    max={max}
                    step={1}
                    required
                    value={policy[key]}
                    onChange={event =>
                      setPolicy(p => ({ ...p, [key]: Number(event.target.value) }))
                    }
                  />
                </div>
              ))}
            </div>
          </section>

          <section className="preference-section" aria-labelledby="dev-prof-heading">
            <div className="preference-section-heading">
              <h2 id="dev-prof-heading">CPU profiling</h2>
              <p>
                Node uses its built-in inspector. Native capture uses perf on Linux, WPR/WPA on
                Windows, or xctrace on macOS. Tools must already be installed; profiling permissions
                are not changed.
              </p>
            </div>
            <div className="preference-group">
              {(
                [
                  ['nativeExecutable', 'Native profiler executable'],
                  ['exportExecutable', 'Profile exporter executable'],
                  ['exportProfile', 'WPA export profile'],
                ] as const
              ).map(([key, label]) => (
                <div className="preference-row preference-row-block" key={key}>
                  <div className="preference-copy">
                    <label htmlFor={`profile-${key}`}>{label}</label>
                  </div>
                  <input
                    id={`profile-${key}`}
                    value={profiler[key]}
                    onChange={event =>
                      setProfiler(p => ({ ...p, [key]: event.target.value }))
                    }
                  />
                </div>
              ))}
            </div>
          </section>

          <section className="preference-section" aria-labelledby="dev-openapi-heading">
            <div className="preference-section-heading">
              <h2 id="dev-openapi-heading">OpenAPI references</h2>
            </div>
            <div className="preference-group">
              <div className="preference-row preference-row-block">
                <div className="preference-copy">
                  <label htmlFor="reference-origins">Allowed remote reference origins</label>
                  <p>
                    One exact HTTP(S) origin per line, such as https://api.example.com. Local
                    workspace references need no network access.
                  </p>
                </div>
                <textarea
                  id="reference-origins"
                  rows={3}
                  value={origins}
                  onChange={event => setOrigins(event.target.value)}
                />
              </div>
              <div className="preference-row-actions">
                <button className="primary" type="submit">
                  Save development settings
                </button>
              </div>
            </div>
          </section>
        </fieldset>
      </form>

      <section className="preference-section" aria-labelledby="dev-creds-heading">
        <div className="preference-section-heading">
          <h2 id="dev-creds-heading">API credentials</h2>
          <p>
            Secrets are stored in the native credential vault. Tools use an opaque reference; the
            secret is never returned by these settings.
          </p>
        </div>
        <form
          onSubmit={event => {
            event.preventDefault();
            void action(async () => {
              await api.saveHttpCredential(credentialName, header, secret, credentialOrigin);
              setSecret('');
              setCredentialName('');
              setCredentials(await api.listHttpCredentials());
              setNotice('API credential saved.');
            });
          }}
        >
          <fieldset disabled={disabled}>
            <div className="preference-group">
              {credentials.map(c => (
                <div className="preference-row" key={c.id}>
                  <div className="preference-copy">
                    <span className="preference-title">{c.name}</span>
                    <span className="preference-desc">
                      {c.header} · {c.origin}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="secondary"
                    disabled={disabled}
                    aria-label={`Remove credential ${c.name}`}
                    onClick={() =>
                      void action(async () => {
                        await api.deleteHttpCredential(c.id);
                        setCredentials(await api.listHttpCredentials());
                      })
                    }
                  >
                    Remove
                  </button>
                </div>
              ))}
              <div className="preference-row preference-row-block">
                <div className="preference-copy">
                  <label htmlFor="credential-name">Credential name</label>
                </div>
                <input
                  id="credential-name"
                  value={credentialName}
                  maxLength={128}
                  required
                  onChange={event => setCredentialName(event.target.value)}
                />
              </div>
              <div className="preference-row preference-row-block">
                <div className="preference-copy">
                  <label htmlFor="credential-origin">Credential origin</label>
                </div>
                <input
                  id="credential-origin"
                  type="url"
                  placeholder="https://api.example.com"
                  value={credentialOrigin}
                  required
                  onChange={event => setCredentialOrigin(event.target.value)}
                />
              </div>
              <div className="preference-row">
                <div className="preference-copy">
                  <label htmlFor="credential-header">Request header</label>
                </div>
                <select
                  id="credential-header"
                  value={header}
                  onChange={event => setHeader(event.target.value)}
                >
                  {['Authorization', 'X-API-Key', 'Api-Key', 'Cookie'].map(v => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </div>
              <div className="preference-row preference-row-block">
                <div className="preference-copy">
                  <label htmlFor="credential-secret">Credential value</label>
                </div>
                <input
                  id="credential-secret"
                  type="password"
                  autoComplete="new-password"
                  value={secret}
                  maxLength={8192}
                  required
                  onChange={event => setSecret(event.target.value)}
                />
              </div>
              <div className="preference-row-actions">
                <button className="secondary" type="submit">
                  Save API credential
                </button>
              </div>
            </div>
          </fieldset>
        </form>
      </section>

      <section className="preference-section" aria-labelledby="dev-db-heading">
        <div className="preference-section-heading">
          <h2 id="dev-db-heading">Database connections</h2>
          <p>
            Query profiles should use read-only database accounts. Migration rehearsal requires a
            separate scratch administrator that can create disposable databases and restricted
            temporary roles.
          </p>
        </div>
        <form
          onSubmit={event => {
            event.preventDefault();
            void action(async () => {
              const saved = await api.saveDatabaseProfile(
                profile,
                password || (profile.id ? null : ''),
              );
              setProfile(saved);
              setPassword('');
              setProfiles(await api.listDatabaseProfiles());
              setNotice('Database profile saved.');
            });
          }}
        >
          <fieldset disabled={disabled}>
            <div className="preference-group">
              <div className="preference-row">
                <div className="preference-copy">
                  <label htmlFor="database-profile">Connection profile</label>
                </div>
                <select
                  id="database-profile"
                  value={profile.id}
                  onChange={event => {
                    setProfile(profiles.find(p => p.id === event.target.value) ?? freshProfile());
                    setPassword('');
                  }}
                >
                  <option value="">New connection</option>
                  {profiles.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.engine})
                    </option>
                  ))}
                </select>
              </div>
              <div className="preference-row">
                <div className="preference-copy">
                  <label htmlFor="database-engine">Database engine</label>
                </div>
                <select
                  id="database-engine"
                  value={profile.engine}
                  onChange={event =>
                    setProfile(p => ({
                      ...p,
                      engine: event.target.value as DatabaseProfile['engine'],
                      port: event.target.value === 'postgres' ? 5432 : 3306,
                    }))
                  }
                >
                  <option value="postgres">PostgreSQL</option>
                  <option value="mysql">MySQL</option>
                </select>
              </div>
              {(
                [
                  ['name', 'Connection name'],
                  ['host', 'Host'],
                  ['database', 'Database'],
                  ['username', 'Username'],
                  ['dumpExecutable', 'Dump executable'],
                  ['restoreExecutable', 'Restore executable'],
                ] as const
              ).map(([key, label]) => (
                <div className="preference-row preference-row-block" key={key}>
                  <div className="preference-copy">
                    <label htmlFor={`db-${key}`}>{label}</label>
                  </div>
                  <input
                    id={`db-${key}`}
                    value={profile[key]}
                    required={!['dumpExecutable', 'restoreExecutable'].includes(key)}
                    onChange={event => setProfile(p => ({ ...p, [key]: event.target.value }))}
                  />
                </div>
              ))}
              <div className="preference-row">
                <div className="preference-copy">
                  <label htmlFor="db-port">Port</label>
                </div>
                <input
                  id="db-port"
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={profile.port}
                  onChange={event => setProfile(p => ({ ...p, port: Number(event.target.value) }))}
                />
              </div>
              <div className="preference-row">
                <div className="preference-copy">
                  <label htmlFor="db-tls">TLS verification</label>
                </div>
                <select
                  id="db-tls"
                  value={profile.tls}
                  onChange={event =>
                    setProfile(p => ({
                      ...p,
                      tls: event.target.value as DatabaseProfile['tls'],
                    }))
                  }
                >
                  <option value="verify-full">Verify server identity</option>
                  <option value="require">Require encryption</option>
                  <option value="disable">Disabled</option>
                </select>
              </div>
              <div className="preference-row preference-row-block">
                <div className="preference-copy">
                  <label htmlFor="db-password">
                    Password {profile.id && '(leave blank to keep saved password)'}
                  </label>
                </div>
                <input
                  id="db-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={event => setPassword(event.target.value)}
                />
              </div>
              <div className="preference-row">
                <div className="preference-copy">
                  <label htmlFor="db-scratch">Scratch administration profile</label>
                </div>
                <select
                  id="db-scratch"
                  value={profile.scratchProfileId ?? ''}
                  onChange={event =>
                    setProfile(p => ({
                      ...p,
                      scratchProfileId: event.target.value || null,
                    }))
                  }
                >
                  <option value="">Not configured</option>
                  {profiles
                    .filter(p => p.id !== profile.id && p.engine === profile.engine)
                    .map(p => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className="preference-row-actions">
                <button className="primary" type="submit">
                  Save database profile
                </button>
                <button
                  className="secondary"
                  type="button"
                  disabled={!profile.id}
                  onClick={() =>
                    void action(async () => {
                      await api.testDatabaseProfile(profile.id);
                      setNotice('Database read-only connection test passed.');
                    })
                  }
                >
                  Test connection
                </button>
                <button
                  className="secondary"
                  type="button"
                  disabled={!profile.id}
                  onClick={() =>
                    void action(async () => {
                      await api.deleteDatabaseProfile(profile.id);
                      setProfile(freshProfile());
                      setProfiles(await api.listDatabaseProfiles());
                      setPassword('');
                    })
                  }
                >
                  Remove profile
                </button>
              </div>
            </div>
          </fieldset>
        </form>
      </section>

      {busy && (
        <p className="settings-status" role="status">
          Saving or testing development settings…
        </p>
      )}
      {notice && (
        <p className="settings-status" role="status">
          {notice}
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
