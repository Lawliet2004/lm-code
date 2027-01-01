/**
 * Reads what people copy from a server's instructions: an address, a command,
 * a `claude mcp add` or `codex mcp add` line, an install link, or the JSON of
 * another app. Nothing is run or saved here.
 */
export type McpAuth = { type: 'none' } | { type: 'oauth' } | { type: 'header'; name: string | null };

export type McpDraft =
  | { kind: 'remote'; name: string; url: string; auth: McpAuth; token: string }
  | { kind: 'local'; name: string; command: string; args: string[]; env: Record<string, string>; directory?: string };

/** Split a command line the way a shell would, without running anything. */
export function splitCommand(text: string): string[] {
  const words: string[] = [];
  let word = '';
  let quote = '';
  let open = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\' && quote !== "'" && i + 1 < text.length) {
      const next = text[i + 1];
      // A line continuation joins two lines. Windows paths keep their slashes.
      if (next === '\n' || next === '\r') { i += next === '\r' && text[i + 2] === '\n' ? 2 : 1; continue; }
      if (/[\s"'\\$`]/.test(next)) { word += next; open = true; i += 1; continue; }
    }
    if (quote) {
      if (ch === quote) quote = '';
      else word += ch;
    } else if (ch === '"' || ch === "'") { quote = ch; open = true; }
    else if (/\s/.test(ch)) { if (open || word) words.push(word); word = ''; open = false; }
    else word += ch;
  }
  if (open || word) words.push(word);
  return words;
}

const RUNNERS = /^(?:npx|bunx|uvx|uv|pipx|pnpm|yarn|bun|npm|node|deno|python3?|docker|podman)$/;
const baseName = (path: string) => path.split(/[\\/]/).pop()!.replace(/\.(?:exe|cmd|bat|sh|js|mjs|py)$/i, '');

/** A readable name from an address or a package. */
export function suggestName(source: { url?: string; command?: string; args?: string[] }): string {
  let raw = '';
  if (source.url) {
    try {
      const parts = new URL(source.url).hostname.split('.').filter(part => !['www', 'mcp', 'api', 'com', 'io', 'ai', 'dev', 'app', 'net', 'org', 'co', 'remote', 'server'].includes(part));
      raw = parts.pop() ?? new URL(source.url).hostname;
    } catch { raw = 'MCP server'; }
  } else {
    const command = baseName(source.command ?? '');
    const pkg = RUNNERS.test(command)
      ? source.args?.find(arg => !arg.startsWith('-') && !['run', 'x', 'dlx', 'exec', 'tool', 'start'].includes(arg) && !/^\w+=/.test(arg)) : command;
    raw = baseName((pkg ?? command).replace(/@[\w.^~-]+$/, '').replace(/^@[^/]+\/(?:mcp|server|mcp-server)$/, match => match.slice(1).split('/')[0]))
      .replace(/^(?:mcp-server-|server-|mcp-)|(?:-mcp-server|-mcp|-server)$/g, '');
  }
  const words = raw.replace(/[-_]+/g, ' ').trim() || 'MCP server';
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Text that stands for a value the person still has to fill in. */
export function isPlaceholder(value: string): boolean {
  const text = value.trim();
  return !text || /^(?:<.*>|\$\{?[\w:-]+\}?|\{\{.*\}\}|\[.*\]|x{3,}|\*{3,}|\.{3}|…)$/i.test(text)
    || /\b(?:your|my|insert|replace|enter)[\s_-].*(?:key|token|secret|here|id|url|path|name|password)\b/i.test(text)
    || /^(?:api[\s_-]?key|token|secret|changeme|todo)$/i.test(text);
}

function authFrom(headers: Record<string, string>): { auth: McpAuth; token: string } {
  const entry = Object.entries(headers).find(([name]) => name.toLowerCase() === 'authorization')
    ?? Object.entries(headers).find(([name]) => /key|token|auth|secret/i.test(name));
  if (!entry) return { auth: { type: 'oauth' }, token: '' };
  const [name, value] = entry;
  const bearer = name.toLowerCase() === 'authorization';
  const token = bearer ? value.replace(/^bearer\s+/i, '') : value;
  return { auth: { type: 'header', name: bearer ? null : name }, token: isPlaceholder(token) ? '' : token.trim() };
}

function remote(url: string, name?: string, headers: Record<string, string> = {}): McpDraft {
  return { kind: 'remote', name: name || suggestName({ url }), url, ...authFrom(headers) };
}

const strings = (value: unknown): Record<string, string> => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).filter(([, item]) => ['string', 'number', 'boolean'].includes(typeof item)).map(([key, item]) => [key, String(item)])) : {};

function fromEntry(value: unknown, name?: string): McpDraft | null {
  if (!value || typeof value !== 'object') return null;
  const entry = value as Record<string, unknown>;
  const url = entry.url ?? entry.serverUrl ?? entry.httpUrl;
  if (typeof url === 'string') return remote(url, name, strings(entry.headers ?? entry.http_headers));
  if (typeof entry.command !== 'string' && !Array.isArray(entry.command)) return null;
  const line = Array.isArray(entry.command) ? entry.command.map(String) : entry.args === undefined ? splitCommand(entry.command as string) : [entry.command as string];
  const args = [...line.slice(1), ...(Array.isArray(entry.args) ? entry.args.map(String) : [])];
  // mcp-remote only bridges to an address, which can be opened directly.
  const bridged = args.findIndex(arg => /^mcp-remote(?:@|$)/.test(arg));
  if (bridged >= 0 && /^https:\/\//.test(args[bridged + 1] ?? '')) return remote(args[bridged + 1], name);
  return { kind: 'local', name: name || suggestName({ command: line[0], args }), command: line[0], args,
    env: strings(entry.env ?? entry.environment), ...(typeof entry.cwd === 'string' ? { directory: entry.cwd } : {}) };
}

function fromJson(text: string): McpDraft[] | null {
  let value: unknown;
  try {
    // Copied examples often miss the outer braces or keep a trailing comma.
    const tidy = text.replace(/,(\s*[}\]])/g, '$1').replace(/,\s*$/, '');
    value = JSON.parse(/^\s*"/.test(tidy) ? `{${tidy}}` : tidy);
  } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const root = value as Record<string, unknown>;
  const single = fromEntry(root, typeof root.name === 'string' ? root.name : undefined);
  if (single) return [single];
  const nested = root.mcp && typeof root.mcp === 'object' ? root.mcp as Record<string, unknown> : root;
  const list = nested.mcpServers ?? nested.servers ?? nested.context_servers ?? nested.mcp_servers ?? nested;
  return Object.entries(list as object).map(([name, entry]) => fromEntry(entry, name)).filter((item): item is McpDraft => !!item);
}

/** `claude mcp add`, `codex mcp add`, `gemini mcp add` and similar lines. */
function fromAddCommand(words: string[]): McpDraft | null {
  const start = words.findIndex((word, index) => word === 'mcp' && /^add(?:-json)?$/.test(words[index + 1] ?? ''));
  if (start < 0) return null;
  const rest = words.slice(start + 2);
  if (words[start + 1] === 'add-json') {
    const json = rest.find(word => word.trim().startsWith('{'));
    try { return json ? fromEntry(JSON.parse(json), rest.find(word => !word.startsWith('-') && word !== json)) : null; } catch { return null; }
  }
  const env: Record<string, string> = {};
  const headers: Record<string, string> = {};
  const plain: string[] = [];
  let url = '';
  let command: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const [flag, inline] = rest[i].startsWith('--') && rest[i].includes('=') ? [rest[i].slice(0, rest[i].indexOf('=')), rest[i].slice(rest[i].indexOf('=') + 1)] : [rest[i], undefined];
    const value = () => inline ?? rest[++i] ?? '';
    if (flag === '--') { command = rest.slice(i + 1); break; }
    if (flag === '-e' || flag === '--env') { const [key, ...tail] = value().split('='); if (key) env[key] = tail.join('='); }
    else if (flag === '-H' || flag === '--header') { const [key, ...tail] = value().split(':'); if (key) headers[key.trim()] = tail.join(':').trim(); }
    else if (flag === '--url') url = value();
    else if (['-s', '--scope', '-t', '--transport', '--type', '--bearer-token-env-var', '--timeout'].includes(flag)) value();
    else if (!flag.startsWith('-')) plain.push(flag);
  }
  const [name, target, ...tail] = plain;
  if (url || /^https?:\/\//.test(target ?? '')) return remote(url || target, name, headers);
  if (!command.length && target) command = [target, ...tail];
  return command.length ? { kind: 'local', name: name || suggestName({ command: command[0], args: command.slice(1) }), command: command[0], args: command.slice(1), env } : null;
}

/** Install links of Cursor, VS Code and other apps. */
function fromLink(text: string): McpDraft | null {
  let link: URL;
  try { link = new URL(text); } catch { return null; }
  if (/^https?:$/.test(link.protocol) && !/\/install-mcp\b|\/redirect\b/.test(link.pathname)) return null;
  const name = link.searchParams.get('name') ?? undefined;
  const config = link.searchParams.get('config');
  for (const read of [() => atob((config ?? '').replace(/-/g, '+').replace(/_/g, '/')), () => config ?? '', () => decodeURIComponent(link.search.slice(1)), () => decodeURIComponent(link.pathname + link.search)]) {
    try {
      const body = read();
      const value = JSON.parse(body.slice(body.indexOf('{')));
      const draft = fromEntry(value, name ?? (typeof value.name === 'string' ? value.name : undefined));
      if (draft) return draft;
    } catch { /* Try the next way these links carry their settings. */ }
  }
  return null;
}

export function parseMcp(input: string): McpDraft[] {
  const text = input.trim().replace(/^```[\w-]*\n?|\n?```$/g, '').trim();
  if (!text) return [];
  const link = fromLink(text);
  if (link) return [link];
  if (/^https?:\/\/\S+$/i.test(text)) return [remote(text)];
  if (/^[{"]/.test(text)) return fromJson(text) ?? [];
  const words = splitCommand(text.replace(/^\s*[$>]\s+/, ''));
  const added = fromAddCommand(words);
  if (added) return [added];
  const env: Record<string, string> = {};
  while (/^[A-Za-z_]\w*=/.test(words[0] ?? '')) {
    const [key, ...rest] = words.shift()!.split('=');
    env[key] = rest.join('=');
  }
  const [command, ...args] = words;
  // A sentence is not a command. Runners and paths are.
  if (!command || !(RUNNERS.test(baseName(command)) || /[\\/]/.test(command))) return [];
  const draft = fromEntry({ command, args, env });
  return draft ? [draft] : [];
}

/** The command as a person would type it, for the last look before it starts. */
export function shownCommand(command: string, args: string[]): string {
  return [command, ...args].map(word => word && /^[\w@%+=:,./\\~-]+$/.test(word) ? word : `"${word.replace(/"/g, '\\"')}"`).join(' ');
}
