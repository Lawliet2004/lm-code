import { changedFiles, toolRecord } from './toolActivity';
import type { Message, SessionEvent } from './types';

export interface ParsedFileRef {
  path: string;
  line?: number;
  endLine?: number;
}

export interface InlineFileMention extends ParsedFileRef {
  display: string;
}

const UNAMBIGUOUS_EXTENSIONS = new Set([
  'tsx', 'ts', 'mts', 'cts',
  'jsx', 'js', 'mjs', 'cjs',
  'html', 'htm',
  'css', 'scss', 'sass', 'less',
  'json', 'jsonc', 'json5',
  'md', 'mdx',
  'rs',
  'py', 'pyi', 'pyw',
  'go',
  'java', 'kt', 'kts', 'gradle',
  'cpp', 'hpp', 'cc', 'cxx', 'cs',
  'rb', 'php', 'swift',
  'vue', 'svelte', 'astro',
  'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
  'xml', 'svg', 'plist', 'xaml', 'csproj',
  'sql', 'sqlite',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd',
  'graphql', 'gql', 'prisma', 'proto', 'tf', 'dockerfile',
  'lock', 'txt', 'csv', 'tsv', 'wasm',
  'env', 'gitignore', 'editorconfig', 'npmrc', 'prettierrc', 'eslintrc',
]);

const PATH_ALLOWED_EXTENSIONS = new Set([
  ...UNAMBIGUOUS_EXTENSIONS,
  'c', 'h', 'r', 'd', 'log', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'pdf',
]);

const KNOWN_EXTENSIONLESS_FILES = new Set([
  'Dockerfile',
  'Makefile',
  'LICENSE',
  'Procfile',
  'Gemfile',
  'Rakefile',
  'Justfile',
  'CMakeLists.txt',
]);

const KNOWN_DOTFILES = new Set([
  '.gitignore',
  '.env',
  '.env.local',
  '.env.example',
  '.editorconfig',
  '.npmrc',
  '.prettierrc',
  '.eslintrc',
]);

const NON_FILE_FRAMEWORK_NAMES = new Set([
  'node.js', 'next.js', 'nuxt.js', 'vue.js', 'react.js', 'three.js',
  'chart.js', 'd3.js', 'express.js', 'ember.js', 'alpine.js', 'solid.js',
  'angular.js', 'backbone.js', 'p5.js', 'babylon.js', 'highlight.js',
  'marked.js', 'moment.js', 'day.js', 'deno.js', 'bun.js',
]);

const EXTERNAL_SCHEME = /^(?:https?|mailto|tel|javascript|data|blob|about|sidecar):/i;
const DISALLOWED_CHARS = /[\s*?<>|"'\[\](){};=!$&`]/;

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/');
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stripWorkspacePrefix(rawPath: string, workspaceRoot?: string): string {
  let path = normalizeSlashes(rawPath).replace(/^\/([A-Za-z]:\/)/, '$1');
  if (workspaceRoot) {
    const normalizedRoot = normalizeSlashes(workspaceRoot).replace(/\/+$/, '');
    if (normalizedRoot) {
      const lowerPath = path.toLowerCase();
      const lowerRoot = normalizedRoot.toLowerCase();
      if (lowerPath === lowerRoot) return '';
      if (lowerPath.startsWith(`${lowerRoot}/`)) {
        path = path.slice(normalizedRoot.length + 1);
      }
    }
  }
  return path.replace(/^\.\//, '');
}

function hasUnsafeSegment(path: string): boolean {
  if (!path || path.length > 4096) return true;
  if (/[\x00-\x1f]/.test(path)) return true;
  return path.split('/').some(part => part === '..' || part === '.');
}

function extractLineSuffix(raw: string): { target: string; line?: number; endLine?: number } {
  // Hash format: #L10 or #L10-L20 or #L10-20
  const hashMatch = /^(.*?)#L(\d+)(?:-L?(\d+))?$/i.exec(raw);
  if (hashMatch) {
    const line = Number(hashMatch[2]);
    const endLine = hashMatch[3] ? Number(hashMatch[3]) : undefined;
    return {
      target: hashMatch[1],
      line: Number.isFinite(line) && line > 0 ? line : undefined,
      endLine: endLine && Number.isFinite(endLine) && endLine > 0 ? endLine : undefined,
    };
  }
  // Colon format: path:10 or path:10-20 or path:10:5 (protect Windows drive letter C:/)
  const colonMatch = /^(.+?):(\d+)(?:(?:-|:)(\d+))?$/.exec(raw);
  if (colonMatch && !/^[A-Za-z]$/.test(colonMatch[1])) {
    const line = Number(colonMatch[2]);
    const hasRange = raw.includes('-') && colonMatch[3];
    const endLine = hasRange ? Number(colonMatch[3]) : undefined;
    return {
      target: colonMatch[1],
      line: Number.isFinite(line) && line > 0 ? line : undefined,
      endLine: endLine && Number.isFinite(endLine) && endLine > 0 ? endLine : undefined,
    };
  }
  return { target: raw };
}

function fileExtension(path: string): string {
  const leaf = path.split('/').pop() ?? '';
  const dot = leaf.lastIndexOf('.');
  if (dot <= 0 || dot === leaf.length - 1) return '';
  return leaf.slice(dot + 1).toLowerCase();
}

export function resolveKnownFile(path: string, knownFiles?: ReadonlyMap<string, string>): string {
  if (!knownFiles || !knownFiles.size) return path;
  const direct = knownFiles.get(path);
  if (direct) return direct;
  if (!path.includes('/')) {
    return knownFiles.get(path.toLowerCase()) ?? path;
  }
  return path;
}

/**
 * Parse a Markdown link href if it points to a local or workspace file.
 * Returns null for external web links, anchors, and unsafe paths.
 */
export function parseFileHref(href: string, workspaceRoot?: string): ParsedFileRef | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#') || EXTERNAL_SCHEME.test(trimmed)) return null;

  const isFileScheme = /^file:\/\//i.test(trimmed);
  let body = isFileScheme ? trimmed.slice('file://'.length) : trimmed;
  if (isFileScheme && body.startsWith('localhost/')) {
    body = body.slice('localhost'.length);
  }
  const { target, line, endLine } = extractLineSuffix(body);
  const decoded = safeDecode(target);
  const cleaned = stripWorkspacePrefix(decoded, workspaceRoot);
  if (!cleaned || hasUnsafeSegment(cleaned)) return null;

  // Reject bare absolute paths that did not match the workspace root unless it was an explicit file:// URL.
  const isAbsolute = cleaned.startsWith('/') || /^[A-Za-z]:\//.test(cleaned);
  if (isAbsolute && !isFileScheme) return null;

  if (!isFileScheme) {
    const leaf = cleaned.split('/').pop() ?? '';
    const ext = fileExtension(cleaned);
    const knownBare = KNOWN_EXTENSIONLESS_FILES.has(leaf) || KNOWN_DOTFILES.has(leaf);
    if (!knownBare && !PATH_ALLOWED_EXTENSIONS.has(ext)) return null;
  }

  return {
    path: cleaned,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
  };
}

/**
 * Detect whether an inline Markdown code span refers to a workspace file.
 * Tuned to avoid false positives on code expressions, commands, or URLs.
 */
export function parseInlineFileMention(
  text: string,
  knownFiles?: ReadonlyMap<string, string>,
  workspaceRoot?: string,
): InlineFileMention | null {
  const trimmed = text.trim();
  if (trimmed.length < 2 || trimmed.length > 260) return null;
  if (DISALLOWED_CHARS.test(trimmed) || EXTERNAL_SCHEME.test(trimmed) || trimmed.includes('://')) return null;
  if (trimmed.startsWith('www.') || trimmed.includes('@') || /^v?\d+(?:\.\d+)+$/.test(trimmed)) return null;

  const { target, line, endLine } = extractLineSuffix(trimmed);
  if (!target) return null;
  const normalized = stripWorkspacePrefix(target, workspaceRoot);
  if (!normalized || hasUnsafeSegment(normalized)) return null;
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) return null;

  const resolvedFromKnown = resolveKnownFile(normalized, knownFiles);
  const isKnown = Boolean(knownFiles && (knownFiles.has(normalized) || (!normalized.includes('/') && knownFiles.has(normalized.toLowerCase()))));

  if (!isKnown) {
    const hasSlash = normalized.includes('/');
    const leaf = normalized.split('/').pop() ?? '';
    if (!leaf) return null;
    const isExtensionless = KNOWN_EXTENSIONLESS_FILES.has(leaf) || KNOWN_DOTFILES.has(leaf);
    if (!isExtensionless) {
      const ext = fileExtension(normalized);
      if (!ext) return null;
      if (hasSlash) {
        if (!PATH_ALLOWED_EXTENSIONS.has(ext)) return null;
      } else {
        if (NON_FILE_FRAMEWORK_NAMES.has(leaf.toLowerCase())) return null;
        if (!UNAMBIGUOUS_EXTENSIONS.has(ext)) return null;
      }
    }
  }

  return {
    path: resolvedFromKnown,
    display: trimmed,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
  };
}

function recordPath(map: Map<string, string>, raw: unknown, workspaceRoot?: string) {
  if (typeof raw !== 'string') return;
  const trimmed = raw.trim();
  if (!trimmed || EXTERNAL_SCHEME.test(trimmed)) return;
  const cleaned = stripWorkspacePrefix(trimmed, workspaceRoot);
  if (!cleaned || hasUnsafeSegment(cleaned)) return;
  if (cleaned.startsWith('/') || /^[A-Za-z]:\//.test(cleaned)) return;
  map.set(cleaned, cleaned);
  const leaf = cleaned.split('/').pop();
  if (leaf) {
    map.set(leaf, cleaned);
    map.set(leaf.toLowerCase(), cleaned);
  }
}

/**
 * Collect workspace-relative paths touched during a conversation or turn so
 * bare filename mentions like `Chat.tsx` resolve to `src/components/Chat.tsx`.
 */
export function collectKnownFiles(
  messages: readonly Message[],
  events: readonly SessionEvent[] = [],
  workspaceRoot?: string,
): Map<string, string> {
  const known = new Map<string, string>();
  const inspectArgs = (args: Record<string, unknown> | undefined) => {
    if (!args) return;
    recordPath(known, args.path, workspaceRoot);
    recordPath(known, args.file_path, workspaceRoot);
    recordPath(known, args.TargetFile, workspaceRoot);
    recordPath(known, args.AbsolutePath, workspaceRoot);
    recordPath(known, args.destination, workspaceRoot);
    if (Array.isArray(args.changes)) {
      for (const item of args.changes) {
        if (item && typeof item === 'object') {
          recordPath(known, (item as { path?: unknown }).path, workspaceRoot);
        }
      }
    }
  };

  for (const message of messages) {
    if (message.role !== 'tool') continue;
    const record = toolRecord(message);
    const request = record.request ?? record;
    inspectArgs(request?.arguments as Record<string, unknown> | undefined);
    const result = record.result as Record<string, unknown> | undefined;
    const data = (result?.data && typeof result.data === 'object' ? result.data : result) as Record<string, unknown> | undefined;
    recordPath(known, result?.path, workspaceRoot);
    recordPath(known, data?.path, workspaceRoot);
    for (const change of changedFiles(message)) {
      recordPath(known, change.path, workspaceRoot);
      recordPath(known, change.destination, workspaceRoot);
    }
  }

  for (const event of events) {
    if (event.eventType !== 'tool_call' && event.eventType !== 'tool_result') continue;
    const payload = event.payload as Record<string, unknown> | null;
    if (!payload || typeof payload !== 'object') continue;
    inspectArgs(payload.arguments as Record<string, unknown> | undefined);
    const res = payload.result as Record<string, unknown> | undefined;
    recordPath(known, res?.path, workspaceRoot);
    if (Array.isArray(res?.changes)) {
      for (const item of res.changes) {
        if (item && typeof item === 'object') {
          recordPath(known, (item as { path?: unknown }).path, workspaceRoot);
        }
      }
    }
  }

  return known;
}

export function sameFileMap(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    if (b.get(key) !== value) return false;
  }
  return true;
}
