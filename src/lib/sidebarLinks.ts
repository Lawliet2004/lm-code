import type { MouseEvent } from 'react';
import {
  lookupFileSpec,
  registryHasCodeMirror,
  type FileCategory,
} from './fileRegistry';
import { safeSourceUrl } from './sources';

export type ExternalLinkKind = 'browser' | 'pr' | 'issue';

export interface ClassifiedExternalLink {
  kind: ExternalLinkKind;
  url: string;
  title: string;
  number?: number;
  repo?: string;
}

export type SidebarPreviewKind =
  | 'image'
  | 'pdf'
  | 'word'
  | 'spreadsheet'
  | 'presentation'
  | 'markdown'
  | 'html'
  | 'json'
  | 'diff'
  | 'table'
  | 'code'
  | 'audio'
  | 'video'
  | 'archive'
  | 'binary'
  | 'text';

function extOf(pathOrName: string): string {
  const clean = pathOrName.split(/[?#]/)[0];
  const leaf = (clean.split(/[\\/]/).pop() ?? clean).toLowerCase();
  const dot = leaf.lastIndexOf('.');
  if (dot <= 0 || dot === leaf.length - 1) return '';
  return leaf.slice(dot + 1);
}

export function isPdfPath(pathOrName?: string | null, mimeType?: string | null): boolean {
  return lookupFileSpec(pathOrName, mimeType).category === 'pdf';
}

export function isImagePath(pathOrName?: string | null, mimeType?: string | null): boolean {
  return lookupFileSpec(pathOrName, mimeType).category === 'image';
}

export function isWordPath(pathOrName?: string | null, mimeType?: string | null): boolean {
  return lookupFileSpec(pathOrName, mimeType).category === 'word';
}

export function isSpreadsheetPath(pathOrName?: string | null, mimeType?: string | null): boolean {
  return lookupFileSpec(pathOrName, mimeType).category === 'spreadsheet';
}

export function isPresentationPath(pathOrName?: string | null, mimeType?: string | null): boolean {
  return lookupFileSpec(pathOrName, mimeType).category === 'presentation';
}

export function isAudioPath(pathOrName?: string | null, mimeType?: string | null): boolean {
  return lookupFileSpec(pathOrName, mimeType).category === 'audio';
}

export function isVideoPath(pathOrName?: string | null, mimeType?: string | null): boolean {
  return lookupFileSpec(pathOrName, mimeType).category === 'video';
}

export function isArchivePath(pathOrName?: string | null, mimeType?: string | null): boolean {
  return lookupFileSpec(pathOrName, mimeType).category === 'archive';
}

export function isMarkdownPath(pathOrName?: string | null, mimeType?: string | null): boolean {
  return lookupFileSpec(pathOrName, mimeType).category === 'markdown';
}

export function isHtmlPath(pathOrName?: string | null, mimeType?: string | null): boolean {
  const category: FileCategory = lookupFileSpec(pathOrName, mimeType).category;
  return category === 'html' || category === 'svg';
}

export function isSvgPreview(pathOrName?: string | null, mimeType?: string | null, language?: string | null): boolean {
  const lang = (language ?? '').trim().toLowerCase();
  if (lang === 'svg' || lang === 'svgz') return true;
  if (mimeType && /^image\/svg\+xml\b/i.test(mimeType.trim())) return true;
  if (!pathOrName) return false;
  const ext = extOf(pathOrName);
  return ext === 'svg' || ext === 'svgz';
}

export function isJsonPath(pathOrName?: string | null, mimeType?: string | null): boolean {
  return lookupFileSpec(pathOrName, mimeType).category === 'json';
}

export function isDiffPath(pathOrName?: string | null): boolean {
  return lookupFileSpec(pathOrName).category === 'diff';
}

export function isTablePath(pathOrName?: string | null, mimeType?: string | null): boolean {
  return lookupFileSpec(pathOrName, mimeType).category === 'table';
}

export function hasCodeMirrorGrammar(pathOrName: string): boolean {
  return registryHasCodeMirror(pathOrName);
}

export function isCodePath(pathOrName?: string | null): boolean {
  if (!pathOrName) return false;
  return lookupFileSpec(pathOrName).category === 'code';
}

export function detectPreviewKind(
  pathOrName: string,
  mimeType?: string | null,
  language?: string | null,
): SidebarPreviewKind {
  const lang = (language ?? '').trim().toLowerCase();
  const category = lookupFileSpec(pathOrName, mimeType).category;
  if (category === 'image') return 'image';
  if (category === 'pdf') return 'pdf';
  if (category === 'word') return 'word';
  if (category === 'spreadsheet') return 'spreadsheet';
  if (category === 'presentation') return 'presentation';
  if (category === 'audio') return 'audio';
  if (category === 'video') return 'video';
  if (category === 'archive') return 'archive';
  if (category === 'markdown' || lang === 'md' || lang === 'markdown' || lang === 'mdx') return 'markdown';
  if (category === 'html' || category === 'svg' || lang === 'html' || lang === 'htm' || lang === 'svg' || lang === 'xhtml') return 'html';
  if (category === 'diff' || lang === 'diff' || lang === 'patch' || lang === 'udiff') return 'diff';
  if (category === 'json' || lang === 'json' || lang === 'jsonc' || lang === 'json5') return 'json';
  if (category === 'table' || lang === 'csv' || lang === 'tsv' || lang === 'psv') return 'table';
  if (category === 'binary') return 'binary';
  if (category === 'code' || (lang && lang !== 'text' && lang !== 'txt' && lang !== 'plain' && lang !== 'plaintext')) return 'code';
  return 'text';
}

export function prettyFormatJson(content: string): { formatted: string; changed: boolean } {
  const trimmed = content.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
    return { formatted: content, changed: false };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const formatted = JSON.stringify(parsed, null, 2);
    return { formatted, changed: formatted !== content.replace(/\r\n/g, '\n').replace(/\n$/, '') };
  } catch {
    return { formatted: content, changed: false };
  }
}

/** Classify an http(s) URL so PRs, issues, and browser links get appropriate right-sidebar tabs. */
export function classifyExternalLink(rawUrl: string): ClassifiedExternalLink | null {
  const parsed = safeSourceUrl(rawUrl);
  if (!parsed) return null;
  if (parsed.username || parsed.password) return null;
  const url = parsed.href;
  const path = parsed.pathname;

  // GitHub: /owner/repo/pull/123 or /owner/repo/issues/123
  const ghPr = /^\/([^/]+\/[^/]+)\/pull\/(\d+)(?:\/|$)/.exec(path);
  if (ghPr) {
    const number = Number(ghPr[2]);
    return { kind: 'pr', url, title: `PR #${number}`, number, repo: ghPr[1] };
  }
  const ghIssue = /^\/([^/]+\/[^/]+)\/issues\/(\d+)(?:\/|$)/.exec(path);
  if (ghIssue) {
    const number = Number(ghIssue[2]);
    return { kind: 'issue', url, title: `Issue #${number}`, number, repo: ghIssue[1] };
  }

  // GitLab: /group[/sub]/repo/-/merge_requests/123 or /-/issues/123
  const glMr = /^\/(.+?)\/-\/merge_requests\/(\d+)(?:\/|$)/.exec(path);
  if (glMr) {
    const number = Number(glMr[2]);
    return { kind: 'pr', url, title: `MR #${number}`, number, repo: glMr[1] };
  }
  const glIssue = /^\/(.+?)\/-\/issues\/(\d+)(?:\/|$)/.exec(path);
  if (glIssue) {
    const number = Number(glIssue[2]);
    return { kind: 'issue', url, title: `Issue #${number}`, number, repo: glIssue[1] };
  }

  // Bitbucket: /workspace/repo/pull-requests/123 or /issues/123
  const bbPr = /^\/([^/]+\/[^/]+)\/pull-requests\/(\d+)(?:\/|$)/.exec(path);
  if (bbPr) {
    const number = Number(bbPr[2]);
    return { kind: 'pr', url, title: `PR #${number}`, number, repo: bbPr[1] };
  }

  const hostname = parsed.hostname.replace(/^www\./i, '') || 'Browser';
  return { kind: 'browser', url, title: hostname };
}

/**
 * Only intercept unmodified primary-button clicks so Ctrl/Cmd-click and
 * middle-click keep normal browser link behavior.
 */
export function isPlainPrimaryClick(event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'defaultPrevented'>): boolean {
  return !event.defaultPrevented
    && event.button === 0
    && !event.metaKey
    && !event.ctrlKey
    && !event.shiftKey
    && !event.altKey;
}
