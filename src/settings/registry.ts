import type { ComponentType } from 'react';
import {
  Activity,
  Archive,
  Blocks,
  BookOpen,
  Bot,
  FileCode2,
  FolderGit2,
  GitBranch,
  Globe,
  GraduationCap,
  Info,
  Keyboard,
  KeyRound,
  LayoutPanelLeft,
  Lock,
  MessageSquare,
  Mic,
  Palette,
  Plug,
  Scan,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  SquareTerminal,
  Terminal,
  Webhook,
  Wrench,
} from 'lucide-react';
import type { Page } from '../components/Sidebar';

export interface SettingsNavItem {
  page: Page;
  label: string;
  group: SettingsGroupName;
  keywords: string;
  icon: ComponentType<{ size?: number }>;
  dock?: boolean;
}

export const SETTINGS_GROUPS = [
  'General',
  'Agents',
  'Code',
  'Connections',
  'System',
] as const;

export type SettingsGroupName = (typeof SETTINGS_GROUPS)[number];

/** Single source of truth for all LM Code settings pages, navigation groups, search keywords, and dock links. */
export const SETTINGS_REGISTRY: SettingsNavItem[] = [
  {
    page: 'general',
    label: 'General',
    group: 'General',
    keywords: 'permissions access folder project documents retrieval search files software engineering',
    icon: SlidersHorizontal,
  },
  {
    page: 'appearance',
    label: 'Appearance',
    group: 'General',
    keywords: 'theme light dark system accent app color wallpaper background image palette hex contrast syntax font text code highlighting size density spacing width animations speed motion display readability paper glossy finish tint thinking ribbon loader pulse italic comments bold keywords file changes diff tool activity',
    icon: Palette,
  },
  {
    page: 'inference',
    label: 'Chat',
    group: 'General',
    keywords: 'chat sampling temperature top p tokens response system prompt reasoning presentation inference',
    icon: MessageSquare,
  },
  {
    page: 'knowledge',
    label: 'Saved visuals',
    group: 'General',
    keywords: 'study learning quiz flashcard data flow graph saved visuals diagrams plots simulations charts flashcards quizzes research progress',
    icon: GraduationCap,
    dock: true,
  },
  {
    page: 'keybindings',
    label: 'Keybindings',
    group: 'General',
    keywords: 'shortcuts hotkeys keyboard bindings command palette search navigation voice',
    icon: Keyboard,
  },
  {
    page: 'snapshots',
    label: 'SnapShots',
    group: 'General',
    keywords: 'snapshots checkpoints revert restore backup history undo file changes',
    icon: Scan,
  },
  {
    page: 'harnesses',
    label: 'Connected agents',
    dock: true,
    group: 'Agents',
    keywords: 'connected agents connections providers api keys external harnesses claude code codex chatgpt grok antigravity opencode connector authorize oauth profiles accounts',
    icon: Bot,
  },
  {
    page: 'api-providers',
    label: 'API providers',
    group: 'Agents',
    keywords: 'api keys openai claude endpoint ollama lm studio custom providers',
    icon: KeyRound,
  },
  {
    page: 'voice-agent',
    label: 'Voice Agent',
    group: 'Agents',
    keywords: 'voice agent dictation speech chatgpt codex shortcut hotkey pill floating background hands free follow up notification microphone',
    icon: Mic,
  },
  {
    page: 'browser-use',
    label: 'Browser',
    group: 'Agents',
    keywords: 'browser use automation playwright chrome edge headless websites tabs engine',
    icon: Globe,
  },
  {
    page: 'web-search',
    label: 'Web Search',
    group: 'Agents',
    keywords: 'searxng search retrieval cache fast balanced deep connection provider',
    icon: Search,
  },
  {
    page: 'projects',
    label: 'Projects',
    group: 'Code',
    keywords: 'projects workspaces folders roots repository default branch instructions',
    icon: LayoutPanelLeft,
  },
  {
    page: 'git',
    label: 'Source control & Git',
    group: 'Code',
    keywords: 'git repository branch stage unstage commit history diff pull request pr remote fetch push stash identity',
    icon: GitBranch,
  },
  {
    page: 'worktrees',
    label: 'Worktrees',
    group: 'Code',
    keywords: 'git worktrees parallel branches checkout isolated workspace prune',
    icon: FolderGit2,
  },
  {
    page: 'execution',
    label: 'Execution',
    group: 'Code',
    keywords: 'terminal python node powershell interpreters web search',
    icon: Terminal,
    dock: true,
  },
  {
    page: 'bash',
    label: 'Bash',
    group: 'Code',
    keywords: 'shell commands terminal environment timeout approval executable',
    icon: SquareTerminal,
  },
  {
    page: 'python',
    label: 'Python',
    group: 'Code',
    keywords: 'scripts virtual environment venv interpreter timeout approval',
    icon: FileCode2,
  },
  {
    page: 'hooks',
    label: 'Hooks',
    group: 'Code',
    keywords: 'hooks pre post tool use shell commands',
    icon: Webhook,
  },
  {
    page: 'connectors',
    label: 'Connectors',
    group: 'Connections',
    keywords: 'mcp servers integrations accounts',
    icon: Plug,
    dock: true,
  },
  {
    page: 'skills',
    label: 'Skills',
    group: 'Connections',
    keywords: 'instructions workflows packages',
    icon: BookOpen,
    dock: true,
  },
  {
    page: 'plugins',
    label: 'Plugin tools',
    group: 'Connections',
    keywords: 'plugin command tool extension custom deploy',
    icon: Blocks,
  },
  {
    page: 'tools',
    label: 'Tools',
    group: 'Connections',
    keywords: 'approval access workspace files security',
    icon: ShieldCheck,
  },
  {
    page: 'permission-rules',
    label: 'Permission rules',
    group: 'Connections',
    keywords: 'allow deny ask rule command path host approval access',
    icon: KeyRound,
  },
  {
    page: 'security',
    label: 'Security',
    group: 'Connections',
    keywords: 'offline external retrieval permissions privacy approval local data',
    icon: Lock,
  },
  {
    page: 'maintenance',
    label: 'Maintenance',
    group: 'System',
    keywords: 'cleanup cache artifacts storage reset defaults maintenance database',
    icon: Wrench,
  },
  {
    page: 'diagnostics',
    label: 'Diagnostics',
    group: 'System',
    keywords: 'diagnostics health status providers agents workspace offline troubleshooting',
    icon: Activity,
  },
  {
    page: 'about',
    label: 'About',
    group: 'System',
    keywords: 'about version build license runtime desktop tauri info',
    icon: Info,
  },
  {
    page: 'archive',
    label: 'Archive',
    group: 'System',
    keywords: 'archive archived chats threads conversations restore delete',
    icon: Archive,
  },
];

export const DOCK_PAGES: Page[] = SETTINGS_REGISTRY.filter(item => item.dock).map(
  item => item.page,
);

export const SETTINGS_ONLY_PAGES: Page[] = SETTINGS_REGISTRY.filter(
  item => !item.dock && item.page !== 'tools',
).map(item => item.page);

export function getSettingsNavItem(page: Page): SettingsNavItem | undefined {
  return SETTINGS_REGISTRY.find(item => item.page === page);
}
