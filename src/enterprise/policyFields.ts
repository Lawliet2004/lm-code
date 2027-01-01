/** Every setting of a policy document, in the order the editor shows them. The
 * server validates the document again and refuses unknown settings. */
export type Option = { value: string; label: string };
export interface Setting {
  path: string;
  label: string;
  kind: 'choice' | 'number' | 'flag' | 'text' | 'list' | 'allowlist' | 'map' | 'rows';
  help?: string;
  options?: Option[];
  /** Keys of a map. */
  keys?: Option[];
  /** Columns of a rows setting. A column without options is a text field. */
  columns?: { key: string; label: string; options?: Option[]; optional?: boolean }[];
}
export interface Section { id: string; title: string; note?: string; settings: Setting[] }

const options = (pairs: Record<string, string>): Option[] => Object.entries(pairs).map(([value, label]) => ({ value, label }));

export const EFFECTS = options({ allow: 'Allow', ask: 'Ask each time', deny: 'Block' });
export const ACTIONS = options({ allow: 'Allow', warn: 'Warn', confirm: 'Ask the user', redact: 'Redact', requireApproval: 'Needs admin approval', block: 'Block' });
export const LEVEL_OPTIONS = options({ public: 'Public', internal: 'Internal', confidential: 'Confidential', restricted: 'Restricted' });
export const TOOL_CATEGORIES = options({
  terminal: 'Integrated terminal', shell: 'Shell commands', code: 'Python and code execution', customCommand: 'Custom command tools',
  fileRead: 'Read files', fileWrite: 'Write files', fileDelete: 'Delete files', gitRead: 'Read Git data', gitWrite: 'Change Git data',
  browser: 'Browser', computer: 'Computer control', network: 'Web search and network', mcp: 'MCP connectors', plugin: 'Plugins', skill: 'Skills',
  scheduledTask: 'Scheduled tasks', subagent: 'Subagents and background agents', workspaceExport: 'Workspace export', integration: 'GitHub and other integrations',
  liveVoice: 'Live Voice and dictation', packageInstall: 'Package installation', hook: 'Hooks',
});
export const ACCESS = options({ ask: 'Ask for approval', autoApproveReads: 'Approve reads automatically', fullAccess: 'Full access' });
export const AGENT_MODES = options({ readOnly: 'Read only', ask: 'Ask for approval', acceptEdits: 'Accept edits', fullAuto: 'Full auto' });
export const DETECTORS = options({
  apiKey: 'API keys', accessToken: 'Access tokens', privateKey: 'Private keys', password: 'Passwords', connectionString: 'Database connection strings',
  cloudCredential: 'Cloud credentials', authHeader: 'Authorization headers', envSecret: 'Secret environment variables', email: 'Email addresses',
  phone: 'Phone numbers', nationalId: 'National ID numbers', bankAccount: 'Bank account numbers', paymentCard: 'Payment card numbers',
});
export const PATH_GROUPS = options({
  envFiles: '.env files', sshKeys: 'SSH keys', certificates: 'Certificates and keys', credentialFiles: 'Credential files', cloudConfig: 'Cloud configuration',
  terraformState: 'Terraform state', databaseBackups: 'Database backups', secretDirectories: 'Secret folders',
});
const named = (what: string) => [
  { key: 'id', label: 'Name' }, { key: what, label: what === 'pattern' ? 'Regular expression' : 'Text' }, { key: 'action', label: 'Action', options: ACTIONS },
];

export const SECTIONS: Section[] = [
  { id: 'ai', title: 'AI providers and models', note: 'Applies to chat, side chat, subagents, schedules, automations and connection tests.', settings: [
    { path: 'providers.allowed', label: 'Approved providers', kind: 'allowlist', help: 'Such as api:openai, api:anthropic, local:*, agent:codex. * matches any text.' },
    { path: 'providers.blocked', label: 'Blocked providers', kind: 'list' },
    { path: 'providers.allowedEndpoints', label: 'Approved endpoints', kind: 'allowlist', help: 'Host names such as api.openai.com or *.acme.com.' },
    { path: 'providers.allowedAccountTypes', label: 'Approved account types', kind: 'allowlist', help: 'apiKey, personal, organization, local, gateway or unknown.' },
    { path: 'providers.personalAccounts', label: 'Personal accounts', kind: 'choice', options: EFFECTS },
    { path: 'providers.customProviders', label: 'Custom API providers', kind: 'choice', options: EFFECTS },
    { path: 'providers.localInference', label: 'Local models', kind: 'choice', options: EFFECTS },
    { path: 'providers.externalProcessing', label: 'Processing outside your network', kind: 'choice', options: EFFECTS },
    { path: 'providers.internalGateways', label: 'Internal gateways', kind: 'list', help: 'Hosts that count as inside your network.' },
    { path: 'providers.requireGateway', label: 'Allow only the internal gateways', kind: 'flag' },
    { path: 'providers.fallback', label: 'Fallback to another provider', kind: 'choice', options: EFFECTS },
    { path: 'providers.dataHandling', label: 'Limits per provider', kind: 'rows', columns: [
      { key: 'provider', label: 'Provider' }, { key: 'maxClassification', label: 'Highest classification', options: LEVEL_OPTIONS, optional: true },
      { key: 'images', label: 'Images', options: EFFECTS, optional: true }, { key: 'files', label: 'Files', options: EFFECTS, optional: true },
    ] },
    { path: 'models.allowed', label: 'Approved models', kind: 'allowlist', help: 'Assign a policy to a department to give it its own models.' },
    { path: 'models.blocked', label: 'Blocked models', kind: 'list' },
    { path: 'models.maxContextTokens', label: 'Context limit in tokens', kind: 'number' },
    { path: 'models.maxOutputTokens', label: 'Output limit in tokens', kind: 'number' },
    { path: 'attachments.images', label: 'Image attachments', kind: 'choice', options: EFFECTS },
    { path: 'attachments.files', label: 'File attachments', kind: 'choice', options: EFFECTS },
  ] },
  { id: 'agents', title: 'Connected agents', note: 'Agents such as Claude Code and Codex talk to their own service. LM Code can choose their mode but cannot read their traffic.', settings: [
    { path: 'agents.allowed', label: 'Approved agents', kind: 'allowlist', help: 'Such as claude, codex, grok, copilot, cursor, opencode or acp.' },
    { path: 'agents.blocked', label: 'Blocked agents', kind: 'list' },
    { path: 'agents.maxApprovalMode', label: 'Highest approval mode', kind: 'choice', options: AGENT_MODES },
    { path: 'agents.acceptUnenforced', label: 'Agents allowed without content inspection', kind: 'list', help: 'Only needed when this or another policy inspects content. Your organization accepts that LM Code cannot check what these agents send.' },
  ] },
  { id: 'tools', title: 'Tool permissions', note: 'Also applies in Full access mode. These rules control LM Code. They do not isolate programs that already run on the computer.', settings: [
    { path: 'tools.maxAccessMode', label: 'Highest access mode', kind: 'choice', options: ACCESS },
    { path: 'tools.categories', label: 'Tools', kind: 'map', keys: TOOL_CATEGORIES, options: EFFECTS },
    { path: 'tools.tools', label: 'Rules for single tools', kind: 'rows', columns: [{ key: 'pattern', label: 'Tool name' }, { key: 'effect', label: 'Rule', options: EFFECTS }] },
    { path: 'tools.commands', label: 'Rules for commands', kind: 'rows', help: 'Matches the command as written. A user can write the same action in another way, so block the shell when that matters.', columns: [{ key: 'pattern', label: 'Command' }, { key: 'effect', label: 'Rule', options: EFFECTS }] },
    { path: 'tools.allowedHosts', label: 'Approved hosts', kind: 'allowlist' },
    { path: 'tools.blockedHosts', label: 'Blocked hosts', kind: 'list' },
    { path: 'tools.allowedConnectors', label: 'Approved MCP connectors', kind: 'allowlist' },
    { path: 'tools.allowedPlugins', label: 'Approved plugins', kind: 'allowlist' },
    { path: 'tools.allowedSkills', label: 'Approved skills', kind: 'allowlist' },
  ] },
  { id: 'data', title: 'Data protection', note: 'LM Code checks content on the device before it is sent. Nothing is sent elsewhere to classify it.', settings: [
    { path: 'dlp.detectors', label: 'Sensitive content', kind: 'map', keys: DETECTORS, options: ACTIONS },
    { path: 'dlp.patterns', label: 'Your own patterns', kind: 'rows', columns: named('pattern') },
    { path: 'dlp.projectIdentifiers', label: 'Confidential project names', kind: 'rows', columns: named('text') },
    { path: 'dlp.sourceMarkers', label: 'Markers in restricted source code', kind: 'rows', columns: named('text') },
    { path: 'dlp.uninspectable', label: 'Content that cannot be read', kind: 'choice', options: ACTIONS.filter(option => option.value !== 'redact'), help: 'Images, audio, archives, binary files and anything above the size limit.' },
    { path: 'dlp.maxInspectBytes', label: 'Size limit for inspection in bytes', kind: 'number' },
    { path: 'files.groups', label: 'Protected files', kind: 'map', keys: PATH_GROUPS, options: EFFECTS },
    { path: 'files.protected', label: 'Your own protected paths', kind: 'rows', columns: [
      { key: 'pattern', label: 'Path, such as **/secrets/**' }, { key: 'read', label: 'Read', options: EFFECTS }, { key: 'write', label: 'Write', options: EFFECTS },
    ] },
    { path: 'classification.default', label: 'Classification without a rule', kind: 'choice', options: LEVEL_OPTIONS },
    { path: 'classification.rules', label: 'Classification rules', kind: 'rows', columns: [
      { key: 'by', label: 'By', options: options({ project: 'Project', workspace: 'Workspace folder', path: 'File path', fileType: 'File type', detector: 'Detected content' }) },
      { key: 'value', label: 'Value' }, { key: 'level', label: 'Classification', options: LEVEL_OPTIONS },
    ] },
    { path: 'classification.externalMax', label: 'Highest classification outside your network', kind: 'choice', options: LEVEL_OPTIONS },
    { path: 'classification.ceilings', label: 'Limits per destination', kind: 'rows', help: 'A provider, a model, connector:name or tool:name.', columns: [{ key: 'destination', label: 'Destination' }, { key: 'max', label: 'Highest classification', options: LEVEL_OPTIONS }] },
  ] },
  { id: 'device', title: 'Devices, audit and spending', settings: [
    { path: 'offline.maxAgeHours', label: 'Hours a device may work without contact', kind: 'number' },
    { path: 'offline.whenExpired', label: 'After that time', kind: 'choice', options: options({ blockExternal: 'Block external AI and network tools', blockAll: 'Block all AI use' }) },
    { path: 'audit.required', label: 'Stop AI use when events cannot be recorded', kind: 'flag' },
    { path: 'spending.unmeasuredProviders', label: 'Providers that do not report usage', kind: 'choice', options: EFFECTS },
    { path: 'spending.withoutBudgetCheck', label: 'Requests the server cannot check against a budget', kind: 'choice', options: EFFECTS },
    { path: 'device.allowLeave', label: 'Users may leave the organization on a device', kind: 'choice', options: EFFECTS.filter(option => option.value !== 'ask') },
    { path: 'device.minAppVersion', label: 'Oldest allowed LM Code version', kind: 'text' },
  ] },
];

export type Json = Record<string, unknown>;

export function read(document: Json, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (value as Json | undefined)?.[key], document);
}

/** A copy with one setting changed. `undefined` removes the setting, which
 * means that this policy does not restrict it. */
export function write(document: Json, path: string, value: unknown): Json {
  const [key, ...rest] = path.split('.');
  const copy = { ...document };
  const next = rest.length ? write((copy[key] as Json | undefined) ?? {}, rest.join('.'), value) : value;
  if (next === undefined || (rest.length > 0 && Object.keys(next as Json).length === 0)) delete copy[key];
  else copy[key] = next;
  return copy;
}

/** The label of a dotted setting path from the server. */
export function settingLabel(path: string): string {
  for (const section of SECTIONS) {
    for (const setting of section.settings) {
      if (setting.path === path) return setting.label;
      if (path.startsWith(`${setting.path}.`)) {
        const key = path.slice(setting.path.length + 1);
        return `${setting.label}: ${setting.keys?.find(item => item.value === key)?.label ?? key}`;
      }
    }
  }
  return path;
}

export function valueLabel(value: unknown): string {
  if (value === null || value === undefined) return 'Not set';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (Array.isArray(value)) return value.length ? value.map(item => (typeof item === 'object' ? JSON.stringify(item) : String(item))).join(', ') : 'Nothing allowed';
  if (typeof value === 'object') return JSON.stringify(value);
  const all = [...EFFECTS, ...ACTIONS, ...LEVEL_OPTIONS, ...ACCESS, ...AGENT_MODES];
  return all.find(option => option.value === value)?.label ?? String(value);
}
