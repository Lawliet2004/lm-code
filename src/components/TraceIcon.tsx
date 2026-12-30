import type { ComponentType, ReactNode } from 'react';
import {
  Archive,
  BookOpen,
  Bot,
  Compass,
  FileText,
  FolderOpen,
  GitBranch,
  Globe,
  Image,
  Lightbulb,
  ListChecks,
  MessageCircleQuestionMark,
  NotebookText,
  Pencil,
  Plug,
  Search,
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
  image: Image,
  task: ListChecks,
  command: TerminalIcon,
  search: Search,
  folder: FolderOpen,
  explore: Compass,
  read: FileText,
  tool: Plug,
  thought: Lightbulb,
  system: Archive,
  memory: NotebookText,
  git: GitBranch,
  agent: Bot,
  skill: BookOpen,
  question: MessageCircleQuestionMark,
};

export function TraceIcon({ kind, size = 13, children, live = false }: { kind: TraceKind; live?: boolean; size?: number; children?: ReactNode }) {
  const Icon = TRACE_ICONS[kind] ?? Plug;
  return (
    <i ref={live ? pauseHiddenMotion : undefined} data-live={live || undefined} className={`trace-icon trace-icon-${kind}`} aria-hidden="true">
      {children ?? <Icon size={size} />}
    </i>
  );
}
