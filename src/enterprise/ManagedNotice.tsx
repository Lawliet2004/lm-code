import { Lock } from 'lucide-react';
import type { Page } from '../components/Sidebar';
import { useManaged, type ManagedStatus } from './status';
import './enterprise.css';

/** Which tool rules a settings page depends on. */
const PAGE_TOOLS: Partial<Record<Page, string[]>> = {
  tools: ['network', 'mcp', 'skill', 'plugin', 'browser', 'computer', 'subagent', 'integration'],
  execution: ['shell', 'code', 'packageInstall'], bash: ['shell'], python: ['code', 'packageInstall'], 'browser-use': ['browser', 'computer'],
  connectors: ['mcp'], skills: ['skill'], plugins: ['plugin', 'mcp'], hooks: ['hook'], 'scheduled-tasks': ['scheduledTask'],
  'voice-agent': ['liveVoice'], git: ['gitRead', 'gitWrite'], worktrees: ['gitWrite'], issues: ['integration'], 'pull-requests': ['integration'],
};
const AGENT_MODE = { readOnly: 'read only', ask: 'asking for approval', acceptEdits: 'accepting edits', fullAuto: 'full auto' };

/** What the organization restricts on a settings page, in plain sentences. */
export function pageLocks(managed: ManagedStatus | null, page: Page): string[] {
  if (!managed) return [];
  const { limits, condition } = managed;
  const out: string[] = [];
  if (condition.state !== 'current' && PAGE_TOOLS[page]) return [condition.message ?? 'Your organization’s policy is not available, so AI use is blocked.'];
  if (['general', 'security', 'permission-rules', 'tools'].includes(page) && limits.access && limits.access !== 'fullAccess') {
    out.push(limits.access === 'ask' ? 'Every tool action must ask for your approval.' : 'Only reading can be approved automatically.');
  }
  if (page === 'permission-rules' && Object.keys(limits.tools).length) out.push('Your own rules can be stricter than the organization’s rules, but not looser.');
  if (page === 'harnesses' || page === 'threads') {
    if (limits.agents) out.push('Only approved agents can run.');
    if (limits.agentMode && limits.agentMode !== 'fullAuto') out.push(`Agents run at most in the mode ${AGENT_MODE[limits.agentMode]}. LM Code lowers a stronger mode when the agent starts.`);
  }
  if ((page === 'api-providers' || page === 'harnesses') && limits.providers) out.push('Only approved providers, addresses and models can be used.');
  for (const name of PAGE_TOOLS[page] ?? []) {
    const rule = limits.tools[name];
    if (rule) out.push(rule.message);
  }
  return [...new Set(out)];
}

/** Explains the locked settings of a page. Personal use shows nothing. */
export function ManagedNotice({ page }: { page: Page }) {
  const managed = useManaged();
  const locks = pageLocks(managed, page);
  if (!managed || !locks.length) return null;
  return (
    <div className="ent-lock" role="note" aria-label="Managed by your organization">
      <Lock size={15} aria-hidden />
      <div><strong>Managed by your organization ({managed.organization.name})</strong>
        {locks.length === 1 ? locks[0] : <ul>{locks.map(text => <li key={text}>{text}</li>)}</ul>}</div>
    </div>
  );
}
