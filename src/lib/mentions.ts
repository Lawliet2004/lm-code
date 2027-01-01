export interface ActiveMention {
  trigger: '@' | '$' | '#';
  query: string;
  start: number;
  end: number;
}

export interface FileMentionRef {
  /** Normalized workspace-relative path (forward slashes, no leading `./`, no line suffix). */
  path: string;
  /** Optional `:line`, `:line-end`, or `:line:col` suffix entered by the user. */
  lineSpec?: string;
  /** Exact raw token from the draft (without leading `@`). */
  raw: string;
}

const KNOWN_FILE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'rs', 'py', 'go', 'java', 'kt', 'swift',
  'c', 'cc', 'cpp', 'h', 'hpp', 'cs', 'rb', 'php', 'lua', 'sh', 'bash', 'zsh', 'ps1',
  'css', 'scss', 'sass', 'less', 'html', 'htm', 'xml', 'svg', 'vue', 'svelte', 'astro',
  'json', 'jsonl', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env',
  'md', 'mdx', 'txt', 'rst', 'csv', 'tsv', 'sql', 'graphql', 'gql', 'proto', 'lock',
  'dockerfile', 'makefile', 'log', 'png', 'jpg', 'jpeg', 'webp', 'pdf',
]);

const EXTENSIONLESS_FILES = new Set([
  'makefile', 'dockerfile', 'jenkinsfile', 'procfile', 'vagrantfile',
  'readme', 'license', 'changelog', 'codeowners', 'agents',
]);

const IGNORED_AT_PREFIXES = new Set([
  'media', 'keyframes', 'supports', 'import', 'layer', 'property', 'container',
  'font-face', 'charset', 'namespace', 'scope', 'starting-style',
  'param', 'returns', 'return', 'throws', 'example', 'deprecated', 'see', 'type',
  'override', 'derive', 'cfg', 'allow', 'warn', 'deny', 'test', 'tokio',
]);

/** Another thread that a message can mention. */
export interface ThreadChoice { id: string; title: string; updatedAt: number; project?: string }

/** Threads whose title or project has every word. The latest come first. */
export function findThreads(threads: readonly ThreadChoice[], query: string, limit = 5): ThreadChoice[] {
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const score = (thread: ThreadChoice) => {
    const title = thread.title.toLowerCase(), all = `${title} ${thread.project?.toLowerCase() ?? ''}`;
    if (!words.every(word => all.includes(word))) return 0;
    return words.length && title.startsWith(words[0]) ? 3 : words.some(word => title.includes(word)) ? 2 : 1;
  };
  return threads.map(thread => ({ thread, rank: score(thread) })).filter(item => item.rank)
    .sort((a, b) => b.rank - a.rank || b.thread.updatedAt - a.thread.updatedAt).slice(0, limit).map(item => item.thread);
}

/** Find an active `@`, `$` or `#` mention immediately before `caret` (works mid-sentence). */
export function findActiveMention(text: string, caret = text.length): ActiveMention | null {
  const safeCaret = Math.min(text.length, Math.max(0, caret));
  const before = text.slice(0, safeCaret);
  const match = /(?:^|[\s([{"'])([@$#])([^\s@$#]*)$/.exec(before);
  if (!match) return null;
  const trigger = match[1] as ActiveMention['trigger'];
  const offsetInMatch = match[0].startsWith(trigger) ? 0 : 1;
  return {
    trigger,
    query: match[2],
    start: match.index + offsetInMatch,
    end: safeCaret,
  };
}

/** Normalize user-typed mention query or path to forward slashes without leading `./`. */
export function normalizeMentionPath(raw: string): string {
  let path = raw.replace(/\\/g, '/').trim();
  while (path.startsWith('./')) {
    path = path.slice(2);
  }
  return path;
}

/** Split a workspace-relative path into basename and parent directory for compact UI rows. */
export function formatMentionPath(path: string): { name: string; dir: string } {
  const clean = normalizeMentionPath(path).replace(/\/+$/, '');
  const slash = clean.lastIndexOf('/');
  if (slash < 0) return { name: clean, dir: '' };
  return { name: clean.slice(slash + 1), dir: clean.slice(0, slash) };
}

/**
 * Rank workspace file candidates so exact/prefix basename hits and files already
 * referenced in the current conversation appear before alphabetical noise.
 */
export function rankWorkspaceSuggestions(
  paths: readonly string[],
  rawQuery: string,
  knownFiles?: ReadonlyMap<string, string>,
  limit = 10,
): { path: string; inChat: boolean }[] {
  const query = normalizeMentionPath(rawQuery).toLowerCase();
  const seen = new Set<string>();
  const knownSet = new Set<string>();
  if (knownFiles) {
    for (const key of knownFiles.keys()) {
      knownSet.add(normalizeMentionPath(key).toLowerCase());
    }
    for (const value of knownFiles.values()) {
      knownSet.add(normalizeMentionPath(value).toLowerCase());
    }
  }

  const candidates: string[] = [];
  const pushUnique = (value: string) => {
    const clean = normalizeMentionPath(value);
    if (!clean || clean === '.') return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(clean);
  };

  if (knownFiles) {
    for (const path of knownFiles.values()) pushUnique(path);
  }
  for (const path of paths) pushUnique(path);

  const scored: { path: string; inChat: boolean; score: number }[] = [];
  for (const path of candidates) {
    const lowerPath = path.toLowerCase();
    const { name } = formatMentionPath(path);
    const lowerName = name.toLowerCase();
    const dot = lowerName.lastIndexOf('.');
    const lowerStem = dot > 0 ? lowerName.slice(0, dot) : lowerName;
    const inChat = knownSet.has(lowerPath);

    if (query && !lowerPath.includes(query)) continue;

    let score = 0;
    if (!query) {
      score = inChat ? 100 : 10;
    } else if (lowerName === query) {
      score = 1000;
    } else if (lowerStem === query) {
      score = 920;
    } else if (lowerName.startsWith(query)) {
      score = 800;
    } else if (lowerPath.startsWith(query)) {
      score = 650;
    } else if (lowerName.includes(query)) {
      score = 500;
    } else {
      score = 300;
    }
    if (inChat) score += 80;
    // Prefer shallower paths when match quality ties.
    const depth = path.split('/').length - 1;
    score -= depth * 4 + path.length * 0.05;
    scored.push({ path, inChat, score });
  }

  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return scored.slice(0, limit).map(({ path, inChat }) => ({ path, inChat }));
}

function isPlausibleFileMention(path: string, knownSet: Set<string>): boolean {
  if (!path || path.length > 260) return false;
  if (path.startsWith('/') || path.includes('..') || path.includes(':')) return false;
  const lower = path.toLowerCase();
  if (knownSet.has(lower)) return true;
  if (IGNORED_AT_PREFIXES.has(lower)) return false;
  if (path.includes('/')) {
    // Avoid scoped npm package names like `@tauri-apps/api` unless known in the workspace.
    const parts = path.split('/');
    if (parts.length === 2 && !parts[1].includes('.') && !path.endsWith('/')) {
      return false;
    }
    return true;
  }
  const dot = lower.lastIndexOf('.');
  if (dot > 0 && dot < lower.length - 1) {
    return KNOWN_FILE_EXTENSIONS.has(lower.slice(dot + 1));
  }
  return EXTENSIONLESS_FILES.has(lower);
}

/**
 * Extract prioritized `@path` file/directory mentions from a draft message.
 * Preserves first-seen order and ignores emails, CSS at-rules, and bare `@`.
 */
export function extractFileMentions(
  text: string,
  knownFiles?: ReadonlyMap<string, string>,
  maxItems = 8,
): FileMentionRef[] {
  const knownSet = new Set<string>();
  if (knownFiles) {
    for (const k of knownFiles.keys()) knownSet.add(normalizeMentionPath(k).toLowerCase());
    for (const v of knownFiles.values()) knownSet.add(normalizeMentionPath(v).toLowerCase());
  }

  const results: FileMentionRef[] = [];
  const seen = new Set<string>();
  const pattern = /(?:^|[\s([{"'])@([^\s@$()[\]{}"'`,;]+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const raw = match[1].replace(/[.,!?]+$/, '');
    if (!raw) continue;
    let pathPart = raw;
    let lineSpec: string | undefined;
    const lineMatch = /^(.+?):(\d+(?:-\d+)?(?::\d+)?)$/.exec(raw);
    if (lineMatch) {
      pathPart = lineMatch[1];
      lineSpec = lineMatch[2];
    }
    const normalized = normalizeMentionPath(pathPart).replace(/\/+$/, '');
    if (!isPlausibleFileMention(normalized, knownSet)) continue;
    const key = `${normalized.toLowerCase()}:${lineSpec ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ path: normalized, lineSpec, raw });
    if (results.length >= maxItems) break;
  }
  return results;
}

/** Remove an `@raw` mention token cleanly from the draft text. */
export function removeFileMention(text: string, raw: string): string {
  const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const next = text.replace(new RegExp(`(^|[\\s([{"'])@${escaped}(?=$|[\\s)\\]}"'\`,;.!?])`, 'g'), '$1');
  return next.replace(/[ \t]{2,}/g, ' ').replace(/^\s+/, '');
}
