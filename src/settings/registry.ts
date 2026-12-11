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
  sub?: boolean;
  dock?: boolean;
}

export const SETTINGS_GROUPS = [
  'General',
  'Appearance',
  'Models & providers',
  'Tools & permissions',
  'Execution',
  'Connectors & skills',
  'Advanced',
] as const;

export type SettingsGroupName = (typeof SETTINGS_GROUPS)[number];

/** Single source of truth for all LocalLM settings pages, navigation groups, search keywords, and dock links. */
export const SETTINGS_REGISTRY: SettingsNavItem[] = [
  {
    page: 'general',
    label: 'General',
    group: 'General',
    keywords: 'permissions access folder project work mode software engineering knowledge',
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
    keywords: 'knowledge work mode diagrams mermaid charts echarts flashcards quizzes templates hr research business data productivity learning',
    icon: GraduationCap,
    dock: true,
  },
  {
    page: 'appearance',
    label: 'Appearance',
    group: 'Appearance',
    keywords: 'theme light dark system accent app color wallpaper background image palette hex contrast syntax font text code highlighting size density spacing width animations speed motion display readability',
    icon: Palette,
  },
  {
    page: 'harnesses',
    label: 'Connections',
    group: 'Models & providers',
    keywords: 'connections providers api keys external harnesses claude code codex chatgpt grok antigravity opencode connector authorize oauth profiles accounts',
    icon: Bot,
  },
  {
    page: 'models',
    label: 'Models & runtime',
    group: 'Models & providers',
    keywords: 'local gguf llama gpu cpu generation diagnostics download provider api key custom openai claude endpoint ollama',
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
    label: 'Tools & permissions',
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
    sub: true,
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
    group: 'Execution',
    keywords: 'terminal python node powershell interpreters web search',
    icon: Terminal,
    dock: true,
  },
  {
    page: 'bash',
    label: 'Bash',
    group: 'Execution',
    keywords: 'shell commands terminal environment timeout approval executable',
    icon: SquareTerminal,
    sub: true,
  },
  {
    page: 'python',
    label: 'Python',
    group: 'Execution',
    keywords: 'scripts virtual environment venv interpreter timeout approval',
    icon: FileCode2,
    sub: true,
  },
  {
    page: 'language-servers',
    label: 'Language servers',
    group: 'Execution',
    keywords: 'lsp diagnostics symbols references rename executable',
    icon: Braces,
    sub: true,
  },
  {
    page: 'hooks',
    label: 'Hooks',
    group: 'Execution',
    keywords: 'hooks pre post tool use shell commands',
    icon: Webhook,
    sub: true,
  },
  {
    page: 'development-tools',
    label: 'Development tools',
    group: 'Execution',
    keywords: 'debugger profiling database postgres mysql http credentials openapi',
    icon: Wrench,
    sub: true,
  },
  {
    page: 'web-search',
    label: 'Web Search',
    group: 'Execution',
    keywords: 'searxng search retrieval cache fast balanced deep connection provider',
    icon: Search,
    sub: true,
  },
  {
    page: 'weather',
    label: 'Weather',
    group: 'Execution',
    keywords: 'forecast temperature celsius fahrenheit location units',
    icon: CloudSun,
    sub: true,
  },
  {
    page: 'browser-use',
    label: 'Browser Use',
    group: 'Execution',
    keywords: 'automation playwright chrome edge headless websites tabs engine',
    icon: Compass,
    sub: true,
  },
  {
    page: 'computer-use',
    label: 'Computer Use',
    group: 'Execution',
    keywords: 'automation desktop monitor screenshots mouse keyboard vision x11 wayland',
    icon: Monitor,
    sub: true,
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
    sub: true,
  },
  {
    page: 'git',
    label: 'Git',
    group: 'Connectors & skills',
    keywords: 'repository branch stage unstage commit history diff',
    icon: GitBranch,
  },
  {
    page: 'diagnostics',
    label: 'Diagnostics',
    group: 'Advanced',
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
