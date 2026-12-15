import type { ComponentType } from 'react';
import {
  Activity,
  Blocks,
  BookOpen,
  Bot,
  Braces,
  CloudSun,
  Compass,
  Cpu,
  FileCode2,
  GitBranch,
  GraduationCap,
  KeyRound,
  Lock,
  Mic,
  Monitor,
  Palette,
  Plug,
  Search,
  Settings,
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
  'Models & providers',
  'Tools & permissions',
  'Web & automation',
  'Connectors & skills',
  'Developer tools',
] as const;

export type SettingsGroupName = (typeof SETTINGS_GROUPS)[number];

/** Single source of truth for all LM Code settings pages, navigation groups, search keywords, and dock links. */
export const SETTINGS_REGISTRY: SettingsNavItem[] = [
  {
    page: 'general',
    label: 'General',
    group: 'General',
    keywords: 'permissions access folder project documents retrieval search files work mode software engineering knowledge',
    icon: Settings,
  },
  {
    page: 'voice-agent',
    label: 'Voice Agent',
    group: 'General',
    keywords: 'voice mic microphone speech background tray hotkey shortcut launch app tts stt whisper',
    icon: Mic,
  },
  {
    page: 'knowledge',
    label: 'Knowledge Work',
    group: 'General',
    keywords: 'study learning quiz flashcard data flow graph knowledge work mode diagrams mermaid charts echarts flashcards quizzes templates hr research business data productivity learning',
    icon: GraduationCap,
    dock: true,
  },
  {
    page: 'appearance',
    label: 'Appearance',
    group: 'General',
    keywords: 'theme light dark system accent app color wallpaper background image palette hex contrast syntax font text code highlighting size density spacing width animations speed motion display readability',
    icon: Palette,
  },
  {
    page: 'harnesses',
    label: 'Connected agents',
    dock: true,
    group: 'Models & providers',
    keywords: 'connections providers api keys external harnesses claude code codex chatgpt grok antigravity opencode connector authorize oauth profiles accounts',
    icon: Bot,
  },
  {
    page: 'api-providers',
    label: 'API providers',
    group: 'Models & providers',
    keywords: 'api keys openai claude endpoint ollama custom providers',
    icon: KeyRound,
  },
  {
    page: 'models',
    label: 'Local models',
    group: 'Models & providers',
    keywords: 'local gguf llama gpu cpu generation diagnostics download runtime files',
    icon: Cpu,
    dock: true,
  },
  {
    page: 'inference',
    label: 'Inference',
    group: 'Models & providers',
    keywords: 'sampling temperature top p tokens response system prompt reasoning presentation',
    icon: SlidersHorizontal,
  },
  {
    page: 'tools',
    label: 'Tools',
    group: 'Tools & permissions',
    keywords: 'approval access workspace files security',
    icon: ShieldCheck,
  },
  {
    page: 'permission-rules',
    label: 'Permission rules',
    group: 'Tools & permissions',
    keywords: 'allow deny ask rule command path host approval access',
    icon: KeyRound,
  },
  {
    page: 'security',
    label: 'Security',
    group: 'Tools & permissions',
    keywords: 'offline external retrieval permissions privacy approval local data',
    icon: Lock,
  },
  {
    page: 'execution',
    label: 'Execution',
    group: 'Developer tools',
    keywords: 'terminal python node powershell interpreters web search',
    icon: Terminal,
    dock: true,
  },
  {
    page: 'bash',
    label: 'Bash',
    group: 'Developer tools',
    keywords: 'shell commands terminal environment timeout approval executable',
    icon: SquareTerminal,
  },
  {
    page: 'python',
    label: 'Python',
    group: 'Developer tools',
    keywords: 'scripts virtual environment venv interpreter timeout approval',
    icon: FileCode2,
  },
  {
    page: 'language-servers',
    label: 'Language servers',
    group: 'Developer tools',
    keywords: 'lsp diagnostics symbols references rename executable',
    icon: Braces,
  },
  {
    page: 'hooks',
    label: 'Hooks',
    group: 'Developer tools',
    keywords: 'hooks pre post tool use shell commands',
    icon: Webhook,
  },
  {
    page: 'development-tools',
    label: 'Development tools',
    group: 'Developer tools',
    keywords: 'debugger profiling database postgres mysql http credentials openapi',
    icon: Wrench,
  },
  {
    page: 'web-search',
    label: 'Web Search',
    group: 'Web & automation',
    keywords: 'searxng search retrieval cache fast balanced deep connection provider',
    icon: Search,
  },
  {
    page: 'weather',
    label: 'Weather',
    group: 'Web & automation',
    keywords: 'forecast temperature celsius fahrenheit location units',
    icon: CloudSun,
  },
  {
    page: 'browser-use',
    label: 'Browser Use',
    group: 'Web & automation',
    keywords: 'automation playwright chrome edge headless websites tabs engine',
    icon: Compass,
  },
  {
    page: 'computer-use',
    label: 'Computer Use',
    group: 'Web & automation',
    keywords: 'automation desktop monitor screenshots mouse keyboard vision x11 wayland',
    icon: Monitor,
  },
  {
    page: 'connectors',
    label: 'Connectors',
    group: 'Connectors & skills',
    keywords: 'mcp servers integrations accounts',
    icon: Plug,
    dock: true,
  },
  {
    page: 'skills',
    label: 'Skills',
    group: 'Connectors & skills',
    keywords: 'instructions workflows packages',
    icon: BookOpen,
    dock: true,
  },
  {
    page: 'plugins',
    label: 'Plugin tools',
    group: 'Connectors & skills',
    keywords: 'plugin command tool extension custom deploy',
    icon: Blocks,
  },
  {
    page: 'git',
    label: 'Git',
    group: 'Developer tools',
    keywords: 'repository branch stage unstage commit history diff',
    icon: GitBranch,
  },
  {
    page: 'diagnostics',
    label: 'Diagnostics',
    group: 'Developer tools',
    keywords: 'logs runtime gpu cpu hardware errors troubleshooting latency',
    icon: Activity,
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
