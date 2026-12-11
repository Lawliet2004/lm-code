import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  LogIn,
  LogOut,
  Terminal,
  X,
} from 'lucide-react';
import type {
  ProviderAuthFlowState,
  ProviderInstanceConfig,
  ProviderInstanceStatus,
  ProviderInstanceTestResult,
} from '../../lib/types';

export function ProviderAuthSection({
  instance,
  status,
  authFlow,
  testResult,
  nativeAvailable,
  testing,
  authBusy,
  onAuthorize,
  onOpenTerminalAuth,
  onSubmitAuthInput,
  onCancelAuth,
  onLogout,
  onTest,
  onRetry,
  onOpenUrl,
}: {
  instance: ProviderInstanceConfig;
  status: ProviderInstanceStatus | undefined;
  authFlow: ProviderAuthFlowState | undefined;
  testResult: ProviderInstanceTestResult | undefined;
  nativeAvailable: boolean;
  testing: boolean;
  authBusy: boolean;
  onAuthorize: () => void;
  onOpenTerminalAuth: () => void;
  onSubmitAuthInput?: (input: string) => Promise<void>;
  onCancelAuth: () => void;
  onLogout: () => void;
  onTest: () => void;
  onRetry?: () => void;
  onOpenUrl: (url: string) => void;
}) {
  const [emailVisible, setEmailVisible] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [authCodeInput, setAuthCodeInput] = useState('');
  const [submittingCode, setSubmittingCode] = useState(false);

  useEffect(() => {
    setAuthCodeInput('');
    setSubmittingCode(false);
  }, [instance.id, authFlow?.flowId]);

  const auth = status?.auth;
  const authenticated = auth?.status === 'authenticated';
  const activeFlow =
    authFlow &&
    (authFlow.phase === 'starting' ||
      authFlow.phase === 'waiting' ||
      authFlow.phase === 'verifying');
  const failedFlow = authFlow?.phase === 'failed';

  async function handleSubmitCode(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = authCodeInput.trim();
    if (!trimmed || !onSubmitAuthInput || submittingCode) return;
    setSubmittingCode(true);
    try {
      await onSubmitAuthInput(trimmed);
      setAuthCodeInput('');
    } finally {
      setSubmittingCode(false);
    }
  }

  async function copyAuthUrl(url: string) {
    try {
      await navigator.clipboard?.writeText(url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted environments.
    }
  }

  return (
    <div className="ph-detail-section">
      <div className="ph-status-row">
        <div className="ph-status-copy">
          <span className="ph-field-label">Status</span>
          <div className="ph-status-line" role="status">
            {!instance.enabled ? (
              <span>Disabled</span>
            ) : !status ? (
              <span>Checking provider status…</span>
            ) : !status.installed ? (
              <span>Not installed — {auth?.hint || 'Install the official CLI or set Binary path below.'}</span>
            ) : authenticated ? (
              <>
                <span>Authenticated</span>
                {auth?.email && (
                  <>
                    <span>as</span>
                    <button
                      type="button"
                      className={`ph-email-redact ${emailVisible ? '' : 'blurred'}`}
                      aria-label={emailVisible ? 'Hide account email' : 'Reveal account email'}
                      title={emailVisible ? 'Click to hide email' : 'Click to reveal email'}
                      onClick={() => setEmailVisible(v => !v)}
                    >
                      {auth.email}
                    </button>
                  </>
                )}
                {auth?.planLabel && <span>· {auth.planLabel}</span>}
              </>
            ) : (
              <span>{auth?.hint || 'Sign in required to discover models and run turns.'}</span>
            )}
          </div>
        </div>

        <div className="t3-row-actions">
          {instance.enabled && status?.installed && !authenticated && !activeFlow && (
            <button
              type="button"
              className="primary t3-compact-btn"
              disabled={!nativeAvailable || authBusy}
              onClick={onAuthorize}
            >
              <LogIn size={13} />
              Authorize
            </button>
          )}
          {instance.enabled && status?.installed && !activeFlow && (
            <button
              type="button"
              className="secondary t3-compact-btn"
              disabled={!nativeAvailable || authBusy}
              onClick={onOpenTerminalAuth}
              title="Open interactive sign-in in your terminal"
            >
              <Terminal size={13} />
              Terminal sign-in
            </button>
          )}
          {instance.enabled && status?.installed && authenticated && !activeFlow && (
            <button
              type="button"
              className="secondary t3-compact-btn"
              disabled={!nativeAvailable || authBusy}
              onClick={onLogout}
            >
              <LogOut size={13} />
              Disconnect
            </button>
          )}
          {activeFlow && (
            <button
              type="button"
              className="secondary t3-compact-btn"
              onClick={onCancelAuth}
            >
              <X size={13} />
              Cancel
            </button>
          )}
          <button
            type="button"
            className="secondary t3-compact-btn"
            disabled={!nativeAvailable || testing}
            onClick={onTest}
          >
            {testing ? 'Testing…' : 'Test CLI'}
          </button>
        </div>
      </div>

      {(activeFlow || failedFlow) && authFlow && (
        <div
          className={`ph-auth-flow-box ${failedFlow ? 'failed' : ''}`}
          role="status"
          aria-live="polite"
        >
          <span className="ph-field-label">{authFlow.message}</span>
          {(authFlow.authUrl || authFlow.deviceCode) && (
            <div className="ph-auth-flow-actions">
              {authFlow.authUrl && (
                <>
                  <button
                    type="button"
                    className={`${authFlow.awaitingInput ? 'secondary' : 'primary'} t3-compact-btn`}
                    onClick={() => onOpenUrl(authFlow.authUrl!)}
                  >
                    <ExternalLink size={12} />
                    Open browser
                  </button>
                  <button
                    type="button"
                    className={`${authFlow.awaitingInput ? 'primary' : 'secondary'} t3-compact-btn`}
                    onClick={() => void copyAuthUrl(authFlow.authUrl!)}
                  >
                    {copiedLink ? <Check size={12} /> : <Copy size={12} />}
                    {copiedLink ? 'Copied link' : 'Copy sign-in link'}
                  </button>
                </>
              )}
              {authFlow.deviceCode && (
                <span className="ph-device-code" aria-label="Verification code">
                  Code: {authFlow.deviceCode}
                </span>
              )}
            </div>
          )}
          {activeFlow && authFlow.awaitingInput && onSubmitAuthInput && (
            <form className="ph-auth-input-form" onSubmit={e => void handleSubmitCode(e)}>
              <label htmlFor={`ph-auth-code-${instance.id}`} className="ph-field-desc">
                {authFlow.inputPrompt ||
                  'Paste the authorization code or callback URL from your browser'}
              </label>
              <div className="ph-auth-input-row">
                <input
                  id={`ph-auth-code-${instance.id}`}
                  type="text"
                  className="ph-mono"
                  aria-label="Authorization code or callback URL"
                  placeholder="Paste authorization code (4/0A…) or callback URL"
                  value={authCodeInput}
                  disabled={!nativeAvailable || authBusy || submittingCode}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={e => setAuthCodeInput(e.target.value)}
                />
                <button
                  type="submit"
                  className="primary t3-compact-btn"
                  disabled={!nativeAvailable || authBusy || submittingCode || !authCodeInput.trim()}
                >
                  {submittingCode ? 'Verifying…' : 'Complete sign-in'}
                </button>
              </div>
            </form>
          )}
          {authFlow.outputLines.length > 0 && (
            <pre className="ph-auth-log">{authFlow.outputLines.slice(-8).join('\n')}</pre>
          )}
        </div>
      )}

      {status?.error && (
        <div className="error-banner" role="alert">
          <span>{status.error}</span>
          <button
            type="button"
            className="secondary t3-compact-btn"
            disabled={!nativeAvailable || testing}
            onClick={onRetry ?? onTest}
          >
            Retry
          </button>
        </div>
      )}
      {testResult && (
        <p className={testResult.ok ? 't3-inline-status' : 'error-banner'} role="status">
          {testResult.message}
        </p>
      )}
    </div>
  );
}
