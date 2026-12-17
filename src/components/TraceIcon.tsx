import type { ComponentType, ReactNode } from 'react';
import {
  Archive,
  Compass,
  Pencil,
  Images,
  FileSearch,
  FolderSearch,
  Globe,
  ListChecks,
  Search,
  BookOpen,
  Wrench,
} from 'lucide-react';

import { pauseHiddenMotion } from './ActivityIndicator';
import type { ToolKind } from '../lib/toolActivity';
export { toolKindOf } from '../lib/toolActivity';
export type TraceKind = ToolKind;

type IconComponent = ComponentType<{ size?: number | string; className?: string }>;

function TerminalIcon({ size }: { size?: number | string }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round">
    <rect x="2.5" y="3.5" width="19" height="17" rx="4" />
    <path d="m7 9 3 3-3 3" />
    <path className="terminal-icon-caret" d="M13 15h4" />
  </svg>;
}

export const TRACE_ICONS: Record<TraceKind, IconComponent> = {
  web: Globe,
  edit: Pencil,
  image: Images,
  task: ListChecks,
  command: TerminalIcon,
  search: Search,
  folder: FolderSearch,
  explore: Compass,
  read: FileSearch,
  tool: Wrench,
  thought: BookOpen,
  system: Archive,
};

export function TraceIcon({ kind, size = 13, children, live = false }: { kind: TraceKind; live?: boolean; size?: number; children?: ReactNode }) {
  const Icon = TRACE_ICONS[kind] ?? Wrench;
  return (
    <i ref={live ? pauseHiddenMotion : undefined} data-live={live || undefined} className={`trace-icon trace-icon-${kind}`} aria-hidden="true">
      {children ?? <Icon size={size} />}
    </i>
  );
}
