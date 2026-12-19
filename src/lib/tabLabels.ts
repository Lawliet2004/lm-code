import { classifyExternalLink, type ExternalLinkKind } from './sidebarLinks';

export interface BrowserPageMeta {
  url?: string | null;
  title?: string | null;
  favicon?: string | null;
  loading?: boolean;
}

export interface TerminalMeta {
  cwd?: string | null;
  home?: string | null;
  title?: string | null;
  processName?: string | null;
}

/**
 * Extract the final display segment of a POSIX or Windows path.
 * Root paths return `/` or the drive root (e.g. `C:/`).
 */
export function pathBaseName(rawPath?: string | null): string {
  if (!rawPath) return '';
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  const normalized = trimmed.replace(/\\/g, '/');
  if (/^\/+$/.test(normalized)) return '/';
  const driveRoot = /^([A-Za-z]:)\/*$/.exec(normalized);
  if (driveRoot) return `${driveRoot[1]}/`;
  const withoutTrailing = normalized.replace(/\/+$/, '');
  const parts = withoutTrailing.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? withoutTrailing;
}

/** Extract the parent directory basename for disambiguating duplicate file tabs. */
export function pathParentName(rawPath?: string | null): string {
  if (!rawPath) return '';
  const normalized = rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length < 2) return '';
  return parts[parts.length - 2] ?? '';
}

/** Replace a leading home directory prefix with `~` for clean tooltips/paths. */
export function shortenHomePath(rawPath?: string | null, home?: string | null): string {
  if (!rawPath) return '';
  const path = rawPath.replace(/\\/g, '/');
  const cleanHome = home?.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!cleanHome) return path;
  const isWin = /^[A-Za-z]:\//.test(cleanHome);
  const cmpPath = isWin ? path.toLowerCase() : path;
  const cmpHome = isWin ? cleanHome.toLowerCase() : cleanHome;
  const trimmedPath = cmpPath.replace(/\/+$/, '');
  if (trimmedPath === cmpHome) return '~';
  if (cmpPath.startsWith(`${cmpHome}/`)) {
    return `~${path.slice(cleanHome.length)}`;
  }
  return path;
}

/** Safe allowlist for native-encoded favicon data URLs. */
export function safeFaviconDataUrl(favicon?: string | null): string | null {
  if (!favicon) return null;
  if (favicon.length > 128 * 1024) return null;
  return /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(favicon) ? favicon : null;
}

/** Decode a local `file://` URL into its leaf filename, or null if not a local file URL. */
export function fileUrlLeafName(rawUrl?: string | null): string | null {
  if (!rawUrl || !/^file:\/\//i.test(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'file:') return null;
    const rawLeaf = parsed.pathname.split('/').filter(Boolean).pop();
    if (!rawLeaf) return null;
    return decodeURIComponent(rawLeaf);
  } catch {
    return null;
  }
}

/** Format an HTTP(S) URL's hostname (retaining non-default ports such as localhost:3000). */
function urlDisplayHost(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.replace(/^www\./i, '');
    if (!host) return null;
    return parsed.port ? `${host}:${parsed.port}` : host;
  } catch {
    return null;
  }
}

/**
 * Strip ASCII control characters and trim whitespace from titles emitted by
 * web pages or terminal programs.
 */
export function sanitizeDisplayTitle(raw?: string | null): string {
  if (!raw) return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      cleaned += ' ';
    } else {
      cleaned += raw[i];
    }
  }
  return cleaned.replace(/\s+/g, ' ').trim();
}

/**
 * Return the origin key used to decide whether a favicon/title should carry over
 * across navigations (same-origin SPA routes keep the favicon; cross-origin
 * navigations and distinct local files clear it immediately).
 */
export function browserOriginKey(rawUrl?: string | null): string | null {
  if (!rawUrl || rawUrl === 'about:blank') return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
    if (parsed.protocol === 'file:') {
      return `file://${parsed.pathname}`;
    }
    return null;
  } catch {
    return null;
  }
}

/** Compute the visible tab label and link kind for a browser tab. */
export function resolveBrowserTabDisplay({
  url,
  pageTitle,
  fallbackTitle,
  linkKind = 'browser',
}: {
  url?: string | null;
  pageTitle?: string | null;
  fallbackTitle?: string;
  linkKind?: ExternalLinkKind;
}): { title: string; linkKind: ExternalLinkKind } {
  const cleanPageTitle = sanitizeDisplayTitle(pageTitle);
  const classified = url ? classifyExternalLink(url) : null;
  const resolvedKind: ExternalLinkKind = classified?.kind ?? linkKind;

  if (cleanPageTitle && cleanPageTitle !== 'about:blank') {
    return { title: cleanPageTitle, linkKind: resolvedKind };
  }
  const fileLeaf = fileUrlLeafName(url);
  if (fileLeaf) {
    return { title: fileLeaf, linkKind: 'browser' };
  }
  if (classified && classified.kind !== 'browser') {
    return { title: classified.title, linkKind: classified.kind };
  }
  if (url) {
    const host = urlDisplayHost(url);
    if (host) return { title: host, linkKind: resolvedKind };
  }
  return { title: fallbackTitle || 'Browser', linkKind: resolvedKind };
}

/**
 * Detect default shell prompt OSC titles such as `user@host: ~/repo` or `user@host:/tmp`
 * and extract the path segment so narrow tabs show the location rather than `user@ho...`.
 */
export function extractPromptLocation(oscTitle: string): string | null {
  const match = /^[\w.-]+@[\w.-]+:\s*(.+)$/.exec(oscTitle);
  if (!match) return null;
  const candidate = match[1].trim();
  if (!candidate) return null;
  if (candidate === '~' || candidate.startsWith('~/') || candidate.startsWith('/') || /^[A-Za-z]:[\\/]/.test(candidate)) {
    return candidate;
  }
  return null;
}

function isShellProcessName(name?: string | null): boolean {
  if (!name) return false;
  const base = pathBaseName(name).toLowerCase().replace(/^-/, '').replace(/\.exe$/, '');
  return new Set([
    'sh', 'bash', 'zsh', 'fish', 'dash', 'ash', 'ksh', 'csh', 'tcsh', 'nu',
    'pwsh', 'powershell', 'cmd', 'login', 'su',
  ]).has(base);
}

/** Compute the visible tab label and hover tooltip for a terminal tab. */
export function resolveTerminalTabDisplay({
  cwd,
  home,
  processName,
  oscTitle,
  fallbackRoot,
  fallbackTitle,
}: {
  cwd?: string | null;
  home?: string | null;
  processName?: string | null;
  oscTitle?: string | null;
  fallbackRoot?: string | null;
  fallbackTitle: string;
}): { title: string; tooltip: string } {
  const activeCwd = cwd?.trim() || fallbackRoot?.trim() || '';
  const shortCwd = activeCwd ? shortenHomePath(activeCwd, home) : '';
  const location = shortCwd === '~' ? '~' : pathBaseName(shortCwd || activeCwd);
  const cleanOsc = sanitizeDisplayTitle(oscTitle);
  const promptLoc = cleanOsc ? extractPromptLocation(cleanOsc) : null;
  const cleanProcess = sanitizeDisplayTitle(processName);
  const runningApp = cleanProcess && !isShellProcessName(cleanProcess) ? cleanProcess : '';

  if (runningApp) {
    if (cleanOsc && !promptLoc) {
      const tooltip = shortCwd ? `${cleanOsc}\n${shortCwd}` : cleanOsc;
      return { title: cleanOsc, tooltip };
    }
    const label = location ? `${runningApp} — ${location}` : runningApp;
    const tooltip = shortCwd ? `${runningApp} — ${shortCwd}` : runningApp;
    return { title: label, tooltip };
  }

  if (location) {
    return { title: location, tooltip: shortCwd || activeCwd };
  }

  if (cleanOsc) {
    if (promptLoc) {
      const locLabel = promptLoc === '~' ? '~' : pathBaseName(promptLoc);
      return { title: locLabel || cleanOsc, tooltip: promptLoc };
    }
    return { title: cleanOsc, tooltip: cleanOsc };
  }

  return { title: fallbackTitle, tooltip: fallbackTitle };
}

/** Compute display labels for a workspace folder (`files`) tab. */
export function resolveFolderTabDisplay(root?: string | null): { title: string; tooltip: string } {
  const cleanRoot = root?.trim() ?? '';
  if (!cleanRoot) return { title: 'Files', tooltip: 'Files' };
  const name = pathBaseName(cleanRoot);
  return { title: name || 'Files', tooltip: cleanRoot };
}
