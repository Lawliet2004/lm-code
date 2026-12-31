import { useEffect, useState } from 'react';
import { maskedEmail, transientAgentError } from '../../lib/providerHub';
import { useCopyFeedback } from '../../hooks/useCopyFeedback';
import {
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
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
import { AgentSignIn } from './AgentSignIn';

export function ProviderAuthSection({
  instance,
  status,
  authFlow,
  testResult,
  nativeAvailable,
  testing,
  refreshing,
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
  refreshing?: boolean;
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
  const { copied, copyError, copyText } = useCopyFeedback();
  const [authCodeInput, setAuthCodeInput] = useState('');
  const [submittingCode, setSubmittingCode] = useState(false);

  useEffect(() => {
    setAuthCodeInput('');
    setSubmittingCode(false);
  }, [instance.id, authFlow?.flowId]);

  const auth = status?.auth;
  // A custom ACP agent brings its own ways to sign in.
  const ownSignIn = instance.driver === 'acp';
  const verificationUrl = status?.verification?.url;
  const authenticated = auth?.status === 'authenticated';
  const interrupted = auth?.status !== 'unauthenticated' && !authenticated && transientAgentError(status?.error);
  const activeFlow =
    instance.enabled && !authenticated && authFlow &&
    (authFlow.phase === 'starting' ||
      authFlow.phase === 'waiting' ||
      authFlow.phase === 'verifying');
  const failedFlow = instance.enabled && !authenticated && authFlow?.phase === 'failed';
  const copiedLink = !!authFlow?.flowId && copied === authFlow.flowId;

  // A separate terminal has no completion event. Recheck this account when
  // the user comes back, or let them explicitly refresh from the status panel.
  const waitingInTerminal = activeFlow && authFlow.phase === 'waiting' &&
    !authFlow.authUrl && !authFlow.deviceCode && !authFlow.awaitingInput;
  useEffect(() => {
    if (!waitingInTerminal || !onRetry) return;
    window.addEventListener('focus', onRetry);
    return () => window.removeEventListener('focus', onRetry);
  }, [waitingInTerminal, onRetry]);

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
            ) : interrupted ? (
              <span>Connection interrupted</span>
            ) : authenticated ? (
              <>
                <span>{status.verification ? 'Signed in · Google verification required' : 'Authenticated'}</span>
                {auth?.email && (
                  <>
                    <span>as</span>
                    <button
                      type="button"
                      className="ph-email-redact"
                      aria-label={emailVisible ? 'Hide account email' : 'Reveal account email'}
                      title={emailVisible ? 'Click to hide email' : 'Click to reveal email'}
                      onClick={() => setEmailVisible(v => !v)}
                    >
                      {emailVisible ? auth.email : maskedEmail(auth.email)}
                      {emailVisible ? <EyeOff size={13} /> : <Eye size={13} />}
                    </button>
                  </>
                )}
                {auth?.planLabel && <span>{auth.planLabel}</span>}
                {auth.usageLabel && <span>· {auth.usageLabel}</span>}
              </>
            ) : (
              <span>{auth?.hint || 'Sign in required to discover models and run turns.'}</span>
            )}
          </div>
        </div>

        <div className="t3-row-actions">
          {instance.enabled && status?.installed && !authenticated && !interrupted && !activeFlow && !ownSignIn && (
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
          {instance.enabled && status?.installed && !authenticated && !interrupted && !activeFlow && !ownSignIn && (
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
          {instance.enabled && status?.installed && authenticated && !activeFlow && !ownSignIn && (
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
            disabled={!instance.enabled || !nativeAvailable || testing}
            onClick={onTest}
          >
            {testing ? 'Testing…' : 'Test CLI'}
          </button>
        </div>
      </div>

      {ownSignIn && instance.enabled && auth?.status === 'unauthenticated' && (
        <AgentSignIn instanceId={instance.id} methods={auth.methods ?? []} disabled={!nativeAvailable || authBusy} onSignedIn={onRetry ?? onTest} />
      )}

      {(activeFlow || failedFlow) && authFlow && (
        <div
          className={`ph-auth-flow-box ${failedFlow ? 'failed' : ''}`}
          role="status"
          aria-live="polite"
        >
          <span className="ph-field-label">{authFlow.message}</span>
          {waitingInTerminal && onRetry && (
            <button type="button" className="secondary t3-compact-btn" onClick={onRetry}>
              Check sign-in
            </button>
          )}
          {activeFlow && authFlow.phase !== 'verifying' && (authFlow.authUrl || authFlow.deviceCode) && (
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
                    onClick={() => void copyText(authFlow.flowId ?? instance.id, authFlow.authUrl!)}
                  >
                    {copiedLink ? <Check size={12} /> : <Copy size={12} />}
                    {copiedLink ? 'Copied link' : copyError ? 'Copy failed. Retry' : 'Copy sign-in link'}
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
                  type="password"
                  className="ph-mono"
                  aria-label="Authorization code or callback URL"
                  placeholder="Paste authorization code (4/0A…) or callback URL"
                  value={authCodeInput}
                  disabled={!nativeAvailable || authBusy || submittingCode}
                  autoComplete="one-time-code"
                  autoCapitalize="none"
                  maxLength={4096}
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
          {failedFlow && authFlow.outputLines.length > 0 && (
            <details>
              <summary>Sign-in details</summary>
              <pre className="ph-auth-log">{authFlow.outputLines.slice(-8).join('\n')}</pre>
            </details>
          )}
        </div>
      )}

      {status?.error && (
        <div className="error-banner" role="alert">
          <span>{status.error}</span>
          {verificationUrl && (
            <button type="button" className="secondary t3-compact-btn"
              onClick={() => onOpenUrl(verificationUrl)}>
              <ExternalLink size={13} /> Verify with Google
            </button>
          )}
          <button
            type="button"
            className="secondary t3-compact-btn"
            disabled={!nativeAvailable || testing || refreshing}
            onClick={onRetry ?? onTest}
          >
            {refreshing ? 'Checking…' : 'Retry'}
          </button>
        </div>
      )}
      {testResult && !status?.verification && (
        <p className={testResult.ok ? 't3-inline-status' : 'error-banner'} role="status">
          {testResult.message}
        </p>
      )}
    </div>
  );
}
