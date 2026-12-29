import { transientAgentError } from '../lib/providerHub';
import type { HarnessDetectionStatus } from '../lib/types';

/** Why nothing can be sent yet, with the button that fixes it. */
export function ComposerSetupHint({ refreshing, external, account, accountName, hasAgents, selectionIssue, onChooseModel, onChooseAgent, onRefresh, onManageAccounts, onAddProvider }: {
  refreshing?: boolean;
  external: boolean;
  account?: HarnessDetectionStatus;
  accountName?: string;
  hasAgents: boolean;
  selectionIssue: boolean;
  onChooseModel: () => void;
  onChooseAgent: () => void;
  onRefresh?: () => unknown;
  onManageAccounts?: () => void;
  onAddProvider: () => void;
}) {
  return (
    <div className="setup-hint" aria-live="polite">
      {refreshing ? <span>Checking accounts…</span> : external && account?.connected ? (
        <>
          <span>{account.models.some(m => !m.hidden && !m.isCustom) ? 'Choose an available model for this account.' : 'No available models for this account.'}</span>
          <button onClick={onChooseModel}>Choose model</button>
          <button onClick={() => void onRefresh?.()}>Refresh</button>
        </>
      ) : external ? (
        <>
          <span>{!account ? 'This account is unavailable.' : !account.enabled ? `${accountName} is disabled.` :
            !account.installed ? `Install the CLI for ${accountName} to connect.` :
            account.verificationRequired ? `Complete Google verification for ${accountName} in Manage accounts.` :
            transientAgentError(account.error) ? `${accountName} is temporarily unavailable.` :
            `Sign in to ${accountName} to continue.`}</span>
          {account?.enabled && transientAgentError(account.error) && onRefresh &&
            <button onClick={() => void onRefresh()}>Reconnect</button>}
          <button onClick={onManageAccounts}>Manage accounts</button>
        </>
      ) : selectionIssue ? (
        <><span>Choose a verified provider with model limits.</span><button onClick={onAddProvider}>API providers</button></>
      ) : (
        <>
          <span>Connect an account or add an API provider to start chatting.</span>
          {onManageAccounts && <button onClick={onChooseAgent}>{hasAgents ? 'Choose an agent' : 'Connect an agent'}</button>}
          <button onClick={onAddProvider}>Add an API provider</button>
        </>
      )}
    </div>
  );
}
