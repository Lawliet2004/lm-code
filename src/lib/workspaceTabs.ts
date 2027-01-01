import type { SidebarDocumentPayload } from './sidebarContext';
import type { ExternalLinkKind } from './sidebarLinks';
import { resolveFolderTabDisplay, resolveTerminalTabDisplay } from './tabLabels';

export type TabKind = 'review' | 'terminal' | 'browser' | 'files' | 'media' | 'device' | 'file' | 'sidechat' | 'pdf' | 'image' | 'viewer' | 'document';
export interface WorkspaceTab {
  id: string;
  kind: TabKind;
  title: string;
  fallbackTitle?: string;
  path?: string;
  root?: string;
  url?: string;
  pageTitle?: string | null;
  favicon?: string | null;
  loading?: boolean;
  linkKind?: ExternalLinkKind;
  navRequest?: { url: string; seq: number } | null;
  cwd?: string | null;
  home?: string | null;
  processName?: string | null;
  oscTitle?: string | null;
  doc?: SidebarDocumentPayload;
  dirty?: boolean;
  focusLine?: { line: number; seq: number } | null;
}

export function browserTabTooltip(tab: WorkspaceTab, isFloating: boolean): string {
  const suffix = isFloating ? ' (floating over chat)' : '';
  if (tab.url && tab.url !== 'about:blank') {
    return tab.pageTitle && tab.pageTitle !== tab.url
      ? `${tab.pageTitle}\n${tab.url}${suffix}`
      : `${tab.url}${suffix}`;
  }
  return `${tab.title}${suffix}`;
}

let tabSeq = 0;
function nextTerminalTitle(existing: WorkspaceTab[]): string {
  const used = new Set(
    existing
      .filter(tab => tab.kind === 'terminal')
      .map(tab => {
        const label = tab.fallbackTitle ?? tab.title;
        const match = /^Terminal (\d+)$/.exec(label);
        return match ? Number(match[1]) : 0;
      })
      .filter(n => n > 0),
  );
  let num = 1;
  while (used.has(num)) num += 1;
  return `Terminal ${num}`;
}
export function makeTab(kind: TabKind, patch: Partial<WorkspaceTab> = {}, existing: WorkspaceTab[] = []): WorkspaceTab {
  const terminalFallback = kind === 'terminal' ? nextTerminalTitle(existing) : undefined;
  const folderDisplay = kind === 'files' ? resolveFolderTabDisplay(patch.root) : null;
  const terminalDisplay = kind === 'terminal' && terminalFallback
    ? resolveTerminalTabDisplay({
        cwd: patch.cwd,
        home: patch.home,
        processName: patch.processName,
        oscTitle: patch.oscTitle,
        fallbackRoot: patch.root,
        fallbackTitle: terminalFallback,
      })
    : null;
  const titles: Record<TabKind, string> = {
    review: 'Diff',
    terminal: terminalDisplay?.title ?? terminalFallback ?? 'Terminal',
    browser: 'Browser',
    files: folderDisplay?.title ?? 'Files',
    media: 'Media',
    device: 'Device',
    file: 'File',
    sidechat: 'Side chat',
    pdf: 'PDF',
    image: 'Image',
    viewer: 'Preview',
    document: 'Document',
  };
  return {
    id: `${kind}-${++tabSeq}`,
    kind,
    title: titles[kind],
    ...(terminalFallback ? { fallbackTitle: terminalFallback } : {}),
    ...patch,
  };
}

export function readPanelSize(): number {
  try {
    const value = Number(localStorage.getItem('lmcode-workspace-panel-size'));
    return Number.isFinite(value) && value >= 20 && value <= 80 ? value : 45;
  } catch { return 45; }
}
export function readPanelDock(): 'right' | 'bottom' {
  try {
    return localStorage.getItem('lmcode-workspace-panel-dock') === 'bottom' ? 'bottom' : 'right';
  } catch { return 'right'; }
}
