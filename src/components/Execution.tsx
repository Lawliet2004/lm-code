import { useEffect, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { ExecutionConfig } from '../lib/types';

export function Execution() {
  const [config, setConfig] = useState<ExecutionConfig>({ pythonPath: '', nodePath: '', powershellPath: '' });
  const [busy, setBusy] = useState(nativeAvailable);
  const [executionLoaded, setExecutionLoaded] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [testResults, setTestResults] = useState<Record<string, { status: 'testing' | 'success' | 'error'; message: string }>>({});

  useEffect(() => {
    if (!nativeAvailable) return;
    let disposed = false;
    api.getExecutionConfig().then(value => { if (!disposed) { setConfig(value); setExecutionLoaded(true); } }).catch(e => { if (!disposed) setError(errorMessage(e)); }).finally(() => { if (!disposed) setBusy(false); });
    return () => { disposed = true; };
  }, []);

  async function browse(key: 'pythonPath' | 'nodePath' | 'powershellPath') {
    try {
      const path = await open({ multiple: false });
      if (typeof path === 'string') {
        setConfig(current => ({ ...current, [key]: path }));
        await testInterpreter(key, path);
      }
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function testInterpreter(key: 'pythonPath' | 'nodePath' | 'powershellPath', overridePath?: string) {
    const path = overridePath ?? config[key];
    if (!path.trim()) return;
    setTestResults(current => ({ ...current, [key]: { status: 'testing', message: 'Testing interpreter…' } }));
    try {
      const res = await api.testInterpreter(path);
      setTestResults(current => ({ ...current, [key]: { status: 'success', message: res } }));
    } catch (e) {
      setTestResults(current => ({ ...current, [key]: { status: 'error', message: errorMessage(e) } }));
    }
  }

  async function autoDetect() {
    setBusy(true); setError(''); setNotice('');
    try {
      if (api.detectInterpreters) {
        const detected = await api.detectInterpreters();
        setConfig(current => ({
          ...current,
          pythonPath: detected.pythonPath || current.pythonPath,
          nodePath: detected.nodePath || current.nodePath,
          powershellPath: detected.powershellPath || current.powershellPath,
          bashPath: detected.bashPath || current.bashPath,
        }));
        const found = [
          detected.pythonPath && 'Python',
          detected.nodePath && 'Node.js',
          detected.powershellPath && 'PowerShell',
        ].filter(Boolean);
        setNotice(
          found.length > 0
            ? `Detected from system PATH: ${found.join(', ')}. You do not need to type these paths.`
            : 'No interpreter was found on PATH. Install Node from the managed runtime path, or install Python, then detect again. Do not hand-edit a config file.'
        );
      } else {
        setNotice('Interpreter detection is unavailable in mock environment.');
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!executionLoaded) return;
    setBusy(true); setError(''); setNotice('');
    try { await api.saveExecutionConfig(config); setNotice('Interpreter settings saved.'); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1>Execution</h1>
        <p>Run code with your installed Python, Node.js, or PowerShell interpreter.</p>
      </div>
      <section className="preference-section" aria-labelledby="interpreters-heading">
        <div className="preference-section-heading"><h2 id="interpreters-heading">Interpreters</h2><p>Local execution runs with your account’s permissions, including network and filesystem access. It is not a sandbox.</p></div>
        <form onSubmit={event => { event.preventDefault(); void save(); }}>
          <div className="preference-group">
            {([['pythonPath', 'Python executable'], ['nodePath', 'Node.js executable'], ['powershellPath', 'PowerShell executable']] as const).map(([key, label]) => (
              <div className="preference-row preference-row-block" key={key}>
                <div className="preference-copy">
                  <label htmlFor={`exec-${key}`}>{label}</label>
                </div>
                <div className="field-row">
                  <input
                    id={`exec-${key}`}
                    aria-label={label}
                    value={config[key]}
                    placeholder="Not configured"
                    disabled={busy}
                    onChange={event => {
                      setNotice('');
                      setConfig(current => ({ ...current, [key]: event.target.value }));
                    }}
                  />
                  <button
                    type="button"
                    className="secondary"
                    disabled={!nativeAvailable || busy || !config[key].trim()}
                    onClick={() => void testInterpreter(key)}
                  >
                    {testResults[key]?.status === 'testing' ? 'Testing…' : 'Test'}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={!nativeAvailable || busy}
                    onClick={() => void browse(key)}
                  >
                    Browse
                  </button>
                </div>
                {testResults[key] && testResults[key].message && (
                  <small className={`test-feedback ${testResults[key].status}`}>
                    {testResults[key].message}
                  </small>
                )}
              </div>
            ))}
            <div className="connector-actions">
              <button className="primary" disabled={!nativeAvailable || busy || !executionLoaded}>
                {busy ? 'Saving…' : 'Save interpreters'}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={!nativeAvailable || busy}
                onClick={() => void autoDetect()}
              >
                Auto-detect Interpreters
              </button>
            </div>
          </div>
        </form>
        <p className="preference-footnote">Ask and Auto-approve reads require approval of the complete code. Full access follows the separate Bash and Python approval settings.</p>
      </section>
      {error && <p role="alert" className="error-banner">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <p className="preference-footnote">To use local execution, choose a workspace folder under Tools and enable Local code. Runs have a 90-second maximum and capture up to 64 KiB per output stream.</p>
    </div>
  );
}
