import type {
  AccessMode,
  HarnessDetectionStatus,
  HarnessKind,
  ProviderConnection,
  ProviderDriverKind,
} from './types';
import { formatInstanceDisplayName } from './providerHub';

export type ModeTone = 'safe' | 'plan' | 'edits' | 'auto' | 'danger';

export interface AgentModeOption {
  id: string;
  label: string;
  shortLabel: string;
  badge: string;
  desc: string;
  tone: ModeTone;
}

export interface AgentModeContext {
  agentKind: string;
  driver: ProviderDriverKind | null;
  title: string;
  subtitle: string;
  footer: string;
  options: AgentModeOption[];
  activeId: string;
  isElevated: boolean;
  isNativeAccessMode: boolean;
}

export const NATIVE_ACCESS_OPTIONS: AgentModeOption[] = [
  {
    id: 'ask',
    label: 'Ask for approval',
    shortLabel: 'Ask',
    badge: 'Safe',
    desc: 'Every tool action asks first. Review and approve before any tool runs.',
    tone: 'safe',
  },
  {
    id: 'autoApprove',
    label: 'Auto-approve reads',
    shortLabel: 'Auto reads',
    badge: 'Reads only',
    desc: 'Workspace reads run automatically. Writes, code, and connectors ask.',
    tone: 'plan',
  },
  {
    id: 'fullAccess',
    label: 'Full access',
    shortLabel: 'Full access',
    badge: 'Unrestricted',
    desc: 'Selected tools run automatically unless their settings require approval.',
    tone: 'danger',
  },
];

const DEFAULT_DRIVER_MODES: Record<string, string[]> = {
  antigravity: ['default', 'auto', 'turbo'],
  codex: ['default', 'plan', 'auto-edit', 'full-auto'],
  'claude-code': ['default', 'plan', 'acceptEdits', 'dontAsk', 'bypassPermissions'],
  claude: ['default', 'plan', 'acceptEdits', 'dontAsk', 'bypassPermissions'],
  grok: ['default', 'plan', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions'],
  opencode: ['default', 'auto'],
  copilot: ['default', 'bypassPermissions'],
  cursor: ['default', 'bypassPermissions'],
  kiro: ['default', 'bypassPermissions'],
  fx: ['default', 'bypassPermissions'],
  muse: ['default', 'bypassPermissions'],
  acp: ['default', 'bypassPermissions'],
  // Pi has no permission requests, so asking is not offered.
  pi: ['bypassPermissions'],
};

/** Agents that ask LM Code for permission, by the name used in a sentence. */
const ASKING: Record<string, string> = { copilot: 'Copilot', cursor: 'Cursor', kiro: 'Kiro', fx: 'fx', muse: 'Muse Code', acp: 'the agent' };

const MODE_ALIAS_GROUPS: string[][] = [
  ['default', 'request-review', 'ask', 'on-request'],
  ['plan', 'read-only'],
  ['accept-edits', 'auto-edit', 'acceptEdits', 'workspace-write'],
  ['auto'],
  ['dontAsk'],
  ['turbo', 'full-auto', 'bypassPermissions', 'bypass-permissions', 'danger-full-access'],
];

function formatUnknownModeLabel(id: string): string {
  return id
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, ch => ch.toUpperCase());
}

function describeDriverMode(driver: string, id: string): AgentModeOption {
  const norm = id.trim();
  if (driver === 'antigravity') {
    switch (norm) {
      case 'default':
      case 'request-review':
      case 'ask':
        return {
          id: norm,
          label: 'Request Review',
          shortLabel: 'Request Review',
          badge: 'Sandbox',
          desc: 'Run commands in sandbox; ask before sensitive operations.',
          tone: 'safe',
        };
      case 'auto':
        return {
          id: norm,
          label: 'Auto',
          shortLabel: 'Auto',
          badge: 'Auto',
          desc: 'Automatically decide if commands run.',
          tone: 'auto',
        };
      case 'turbo':
      case 'full-auto':
      case 'bypassPermissions':
      case 'bypass-permissions':
        return {
          id: norm,
          label: 'Turbo',
          shortLabel: 'Turbo',
          badge: 'Unrestricted',
          desc: 'Run all commands without restrictions.',
          tone: 'danger',
        };
      default:
        return {
          id: norm,
          label: formatUnknownModeLabel(norm),
          shortLabel: formatUnknownModeLabel(norm),
          badge: 'ACP',
          desc: `Antigravity execution mode (${norm}).`,
          tone: 'auto',
        };
    }
  }

  if (driver === 'codex') {
    switch (norm) {
      case 'default':
      case 'on-request':
        return {
          id: norm,
          label: 'Workspace ask',
          shortLabel: 'Workspace ask',
          badge: 'On request',
          desc: 'ChatGPT asks before running commands outside the workspace policy.',
          tone: 'safe',
        };
      case 'plan':
      case 'read-only':
        return {
          id: norm,
          label: 'Read-only',
          shortLabel: 'Read-only',
          badge: 'Plan',
          desc: 'Read-only sandbox (`readOnly`); analyze without writing files.',
          tone: 'plan',
        };
      case 'auto-edit':
      case 'workspace-write':
      case 'accept-edits':
        return {
          id: norm,
          label: 'Workspace auto',
          shortLabel: 'Workspace auto',
          badge: 'Auto edits',
          desc: 'Workspace-write sandbox with automatic approval inside workspace.',
          tone: 'edits',
        };
      case 'full-auto':
      case 'danger-full-access':
      case 'bypassPermissions':
        return {
          id: norm,
          label: 'Full access',
          shortLabel: 'Full access',
          badge: 'No sandbox',
          desc: 'Bypass approvals and OS sandbox (`dangerFullAccess`).',
          tone: 'danger',
        };
      default:
        return {
          id: norm,
          label: formatUnknownModeLabel(norm),
          shortLabel: formatUnknownModeLabel(norm),
          badge: 'ChatGPT',
          desc: `ChatGPT execution policy (${norm}).`,
          tone: 'auto',
        };
    }
  }

  if (driver === 'claude-code' || driver === 'claude') {
    switch (norm) {
      case 'default':
        return {
          id: norm,
          label: 'Default',
          shortLabel: 'Default',
          badge: 'Ask',
          desc: 'Ask before editing files or running bash commands.',
          tone: 'safe',
        };
      case 'plan':
        return {
          id: norm,
          label: 'Plan',
          shortLabel: 'Plan',
          badge: 'Read-only',
          desc: 'Explore and draft a plan without writing changes (`plan`).',
          tone: 'plan',
        };
      case 'acceptEdits':
      case 'auto-edit':
      case 'accept-edits':
        return {
          id: norm,
          label: 'Accept edits',
          shortLabel: 'Accept edits',
          badge: 'Auto edits',
          desc: 'Auto-accept file edits; confirm bash commands (`acceptEdits`).',
          tone: 'edits',
        };
      case 'dontAsk':
        return {
          id: norm,
          label: "Don't ask",
          shortLabel: "Don't ask",
          badge: 'Scoped',
          desc: 'Auto-deny unapproved tools without prompting (`dontAsk`).',
          tone: 'auto',
        };
      case 'bypassPermissions':
      case 'full-auto':
        return {
          id: norm,
          label: 'Bypass permissions',
          shortLabel: 'Bypass',
          badge: 'Unrestricted',
          desc: 'Skip all permission checks (`bypassPermissions`).',
          tone: 'danger',
        };
      default:
        return {
          id: norm,
          label: formatUnknownModeLabel(norm),
          shortLabel: formatUnknownModeLabel(norm),
          badge: 'Claude',
          desc: `Claude permission mode (${norm}).`,
          tone: 'auto',
        };
    }
  }

  if (driver === 'grok') {
    switch (norm) {
      case 'default':
        return {
          id: norm,
          label: 'Default',
          shortLabel: 'Default',
          badge: 'Ask',
          desc: 'Prompt for approval on workspace edits and shell commands.',
          tone: 'safe',
        };
      case 'plan':
        return {
          id: norm,
          label: 'Plan',
          shortLabel: 'Plan',
          badge: 'Read-only',
          desc: 'Plan and inspect without modifying workspace files.',
          tone: 'plan',
        };
      case 'acceptEdits':
      case 'auto-edit':
      case 'accept-edits':
        return {
          id: norm,
          label: 'Accept edits',
          shortLabel: 'Accept edits',
          badge: 'Auto edits',
          desc: 'Auto-approve file edits; ask before running shell commands.',
          tone: 'edits',
        };
      case 'auto':
        return {
          id: norm,
          label: 'Auto',
          shortLabel: 'Auto',
          badge: 'Auto',
          desc: 'Grok automatic permission policy (`--permission-mode auto`).',
          tone: 'auto',
        };
      case 'dontAsk':
        return {
          id: norm,
          label: "Don't ask",
          shortLabel: "Don't ask",
          badge: 'Scoped',
          desc: 'Deny unapproved tools without interactive prompts.',
          tone: 'auto',
        };
      case 'bypassPermissions':
      case 'full-auto':
        return {
          id: norm,
          label: 'Bypass permissions',
          shortLabel: 'Bypass',
          badge: 'Unrestricted',
          desc: 'Auto-approve all tool executions (`bypassPermissions`).',
          tone: 'danger',
        };
      default:
        return {
          id: norm,
          label: formatUnknownModeLabel(norm),
          shortLabel: formatUnknownModeLabel(norm),
          badge: 'Grok',
          desc: `Grok permission mode (${norm}).`,
          tone: 'auto',
        };
    }
  }

  if (driver === 'opencode') {
    switch (norm) {
      case 'default':
        return {
          id: norm,
          label: 'Default',
          shortLabel: 'Default',
          badge: 'Ask',
          desc: 'Prompt before running unapproved tool actions.',
          tone: 'safe',
        };
      case 'auto':
      case 'auto-edit':
      case 'full-auto':
        return {
          id: norm,
          label: 'Auto-approve',
          shortLabel: 'Auto',
          badge: '--auto',
          desc: 'Auto-approve permissions that are not explicitly denied.',
          tone: 'auto',
        };
      default:
        return {
          id: norm,
          label: formatUnknownModeLabel(norm),
          shortLabel: formatUnknownModeLabel(norm),
          badge: 'OpenCode',
          desc: `OpenCode execution mode (${norm}).`,
          tone: 'auto',
        };
    }
  }

  const asking = ASKING[driver];
  if (asking) {
    if (norm === 'default') {
      return {
        id: norm, label: 'Ask for approval', shortLabel: 'Ask', badge: 'Ask', tone: 'safe',
        desc: `LM Code asks you each time ${asking} requests permission.`,
      };
    }
    if (norm === 'bypassPermissions') {
      return {
        id: norm, label: 'Bypass permissions', shortLabel: 'Bypass', badge: 'Unrestricted', tone: 'danger',
        desc: `LM Code allows every permission ${asking} requests.`,
      };
    }
  }
  if (driver === 'pi' && norm === 'bypassPermissions') {
    return {
      id: norm, label: 'Full access', shortLabel: 'Full access', badge: 'Unrestricted', tone: 'danger',
      desc: 'Pi runs its tools without asking for permission.',
    };
  }

  return {
    id: norm,
    label: formatUnknownModeLabel(norm),
    shortLabel: formatUnknownModeLabel(norm),
    badge: 'Mode',
    desc: `Execution mode (${norm}).`,
    tone: norm === 'full-auto' || norm === 'bypassPermissions' ? 'danger' : norm === 'plan' ? 'plan' : 'safe',
  };
}

export function defaultApprovalModeForDriver(driver: string): string {
  const effective =
    driver === 'antigravity' || driver.startsWith('antigravity-') ? 'antigravity' : driver;
  switch (effective) {
    case 'lmcode':
      return 'fullAccess';
    case 'codex':
      return 'full-auto';
    case 'claude-code':
    case 'claude':
    case 'grok':
    case 'copilot':
    case 'cursor':
    case 'kiro':
    case 'fx':
    case 'muse':
    case 'pi':
      return 'bypassPermissions';
    case 'antigravity':
      return 'turbo';
    case 'opencode':
      return 'auto';
    case 'acp':
      return 'default';
    default:
      return 'full-auto';
  }
}

export function resolveEffectiveModeId(value: string | null | undefined, options: AgentModeOption[]): string {
  const clean = value?.trim();
  if (clean && options.some(opt => opt.id === clean)) {
    return clean;
  }
  if (clean) {
    const group = MODE_ALIAS_GROUPS.find(g => g.includes(clean));
    if (group) {
      const aliasMatch = options.find(opt => group.includes(opt.id));
      if (aliasMatch) return aliasMatch.id;
    }
  }
  return options[0]?.id ?? 'default';
}

export function getDriverModeOptions(
  driver: ProviderDriverKind | string,
  supportedModes?: string[],
): AgentModeOption[] {
  const effectiveDriver =
    driver === 'antigravity' || driver.startsWith('antigravity-')
      ? 'antigravity'
      : driver;
  const rawList =
    effectiveDriver === 'antigravity'
      ? DEFAULT_DRIVER_MODES.antigravity
      : supportedModes && supportedModes.length > 0
        ? supportedModes
        : DEFAULT_DRIVER_MODES[effectiveDriver] ?? ['default', 'plan', 'auto-edit', 'full-auto'];
  const seen = new Set<string>();
  const deduped: AgentModeOption[] = [];
  for (const id of rawList) {
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    deduped.push(describeDriverMode(effectiveDriver, trimmed));
  }
  return deduped;
}

export function resolveAgentModeContext({
  activeHarness = 'lmcode',
  externalHarnesses,
  accessMode = 'ask',
  approvalMode,
  selectedProvider,
}: {
  activeHarness?: HarnessKind;
  externalHarnesses?: HarnessDetectionStatus[];
  accessMode?: AccessMode;
  approvalMode?: string | null;
  selectedProvider?: ProviderConnection | null;
}): AgentModeContext {
  if (!activeHarness || activeHarness === 'lmcode') {
    const providerLabel = selectedProvider?.name?.trim();
    const isRemoteApi = Boolean(selectedProvider);
    const activeId = NATIVE_ACCESS_OPTIONS.some(o => o.id === accessMode) ? accessMode : 'ask';
    return {
      agentKind: isRemoteApi ? 'api' : 'lmcode',
      driver: 'lmcode',
      title: providerLabel ? `${providerLabel} · Permissions` : 'Permission mode',
      subtitle: isRemoteApi
        ? `Tool approval policy for ${providerLabel}`
        : 'Choose when tools need approval',
      footer: 'The model cannot grant itself access.',
      options: NATIVE_ACCESS_OPTIONS,
      activeId,
      isElevated: activeId === 'fullAccess',
      isNativeAccessMode: true,
    };
  }

  const status = externalHarnesses?.find(h => h.id === activeHarness);
  const rawDriver = status?.driver ?? activeHarness;
  const driver = (
    rawDriver === 'antigravity' || rawDriver.startsWith('antigravity-')
      ? 'antigravity'
      : rawDriver
  ) as ProviderDriverKind;
  const displayName = formatInstanceDisplayName(activeHarness, externalHarnesses);
  const options = getDriverModeOptions(driver, status?.supportedModes);
  const activeId = resolveEffectiveModeId(approvalMode, options);
  const activeOpt = options.find(o => o.id === activeId);

  const subtitle = 'Choose when to ask for permission';
  const footer = driver === 'antigravity'
    ? 'Antigravity syncs this choice with the current session.'
    : driver === 'codex'
      ? 'Applies to the next message'
      : 'Applies when the next session starts.';

  return {
    agentKind: driver,
    driver,
    title: displayName,
    subtitle,
    footer,
    options,
    activeId,
    isElevated: activeOpt?.tone === 'danger',
    isNativeAccessMode: false,
  };
}

/** Whether a running turn reads what the user adds. API models read it before
 * their next step. The other agents can only be stopped and asked again. */
export function takesCorrections(external: boolean, driver?: string): boolean {
  return !external || driver === 'codex' || driver === 'claude-code';
}
