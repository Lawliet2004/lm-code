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
  antigravity: ['default', 'plan', 'accept-edits', 'auto'],
  codex: ['default', 'plan', 'auto-edit', 'full-auto'],
  'claude-code': ['default', 'plan', 'acceptEdits', 'dontAsk', 'bypassPermissions'],
  claude: ['default', 'plan', 'acceptEdits', 'dontAsk', 'bypassPermissions'],
  grok: ['default', 'plan', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions'],
  opencode: ['default', 'auto'],
};

const MODE_ALIAS_GROUPS: string[][] = [
  ['default', 'ask', 'on-request'],
  ['plan', 'read-only'],
  ['accept-edits', 'auto-edit', 'acceptEdits', 'workspace-write'],
  ['auto'],
  ['dontAsk'],
  ['full-auto', 'bypassPermissions', 'bypass-permissions', 'danger-full-access'],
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
      case 'ask':
        return {
          id: norm,
          label: 'Default',
          shortLabel: 'Default',
          badge: 'Ask',
          desc: 'Prompt for confirmation before workspace edits and terminal commands.',
          tone: 'safe',
        };
      case 'plan':
        return {
          id: norm,
          label: 'Plan',
          shortLabel: 'Plan',
          badge: 'Read-only',
          desc: 'Inspect and outline a plan without applying file edits.',
          tone: 'plan',
        };
      case 'accept-edits':
      case 'auto-edit':
      case 'acceptEdits':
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
          badge: 'Autonomous',
          desc: 'Antigravity autonomous tool execution (`--mode auto`).',
          tone: 'auto',
        };
      case 'full-auto':
      case 'bypassPermissions':
      case 'bypass-permissions':
        return {
          id: norm,
          label: 'Bypass prompts',
          shortLabel: 'Bypass',
          badge: 'Unrestricted',
          desc: 'Skip all permission prompts (`--dangerously-skip-permissions`).',
          tone: 'danger',
        };
      default:
        return {
          id: norm,
          label: formatUnknownModeLabel(norm),
          shortLabel: formatUnknownModeLabel(norm),
          badge: 'ACP',
          desc: `Antigravity ACP execution mode (${norm}).`,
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
          desc: 'Workspace-write sandbox; Codex asks before out-of-policy commands.',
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
          badge: 'Codex',
          desc: `Codex execution policy (${norm}).`,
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

  return {
    id: norm,
    label: formatUnknownModeLabel(norm),
    shortLabel: formatUnknownModeLabel(norm),
    badge: 'Mode',
    desc: `Execution mode (${norm}).`,
    tone: norm === 'full-auto' || norm === 'bypassPermissions' ? 'danger' : norm === 'plan' ? 'plan' : 'safe',
  };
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
  const rawList =
    supportedModes && supportedModes.length > 0
      ? supportedModes
      : DEFAULT_DRIVER_MODES[driver] ?? ['default', 'plan', 'auto-edit', 'full-auto'];
  const seen = new Set<string>();
  const deduped: AgentModeOption[] = [];
  for (const id of rawList) {
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    deduped.push(describeDriverMode(driver, trimmed));
  }
  return deduped;
}

export function resolveAgentModeContext({
  activeHarness = 'locallm',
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
  if (!activeHarness || activeHarness === 'locallm') {
    const providerLabel = selectedProvider?.name?.trim();
    const isRemoteApi = Boolean(selectedProvider);
    const activeId = NATIVE_ACCESS_OPTIONS.some(o => o.id === accessMode) ? accessMode : 'ask';
    return {
      agentKind: isRemoteApi ? 'api' : 'locallm',
      driver: 'locallm',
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
  const driver = (status?.driver ?? activeHarness) as ProviderDriverKind;
  const displayName = formatInstanceDisplayName(activeHarness, externalHarnesses);
  const options = getDriverModeOptions(driver, status?.supportedModes);
  const activeId = resolveEffectiveModeId(approvalMode, options);
  const activeOpt = options.find(o => o.id === activeId);

  let subtitle = `${options.length} execution modes`;
  let footer = 'Applied on session start';
  if (driver === 'antigravity') {
    subtitle = `Adapts to ${options.length} Antigravity mode${options.length === 1 ? '' : 's'}`;
    footer = 'Synced via agy acp · session/set_mode';
  } else if (driver === 'codex') {
    subtitle = 'Codex sandbox & approval policy';
    footer = 'Applied via Codex App Server · turn/start';
  } else if (driver === 'claude-code' || String(driver) === 'claude') {
    subtitle = 'Claude CLI permission mode';
    footer = 'Passed via claude --permission-mode';
  } else if (driver === 'grok') {
    subtitle = 'Grok CLI permission mode';
    footer = 'Passed via grok --permission-mode';
  } else if (driver === 'opencode') {
    subtitle = 'OpenCode CLI approval policy';
    footer = 'Passed via opencode run';
  }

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
