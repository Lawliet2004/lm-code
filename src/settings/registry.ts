import type { ComponentType } from 'react';
import {
  Activity,
  Archive,
  Blocks,
  BookOpen,
  Bot,
  BrainCircuit,
  Building2,
  CalendarClock,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitPullRequest, CircleDot, ChartNoAxesCombined,
  Globe,
  HardDrive,
  GraduationCap,
  Info,
  Keyboard,
  KeyRound,
  Laptop,
  MonitorSmartphone,
  LayoutPanelLeft,
  Library,
  ListChecks,
  Lock,
  MessageSquare,
  MessageSquareText,
  Mic,
  Palette,
  Plug,
  RefreshCw,
  Scan,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Users,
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
  /** Shown as a tab of this page instead of as its own navigation entry. */
  parent?: Page;
  /** Navigation name when the entry covers several tabs. */
  navLabel?: string;
  /** Shown only while an organization manages this device. */
  managed?: boolean;
}

export const SETTINGS_GROUPS = [
  'General',
  'Agents',
  'API harness',
  'Code',
  'System',
  'Organization',
] as const;

export type SettingsGroupName = (typeof SETTINGS_GROUPS)[number];

/** Single source of truth for all LM Code settings pages, navigation groups, and search keywords. */
export const SETTINGS_REGISTRY: SettingsNavItem[] = [
  {
    page: 'general',
    label: 'General',
    group: 'General',
    keywords: 'notifications sound alert desktop quit close tray background confirm ask time clock format',
    icon: SlidersHorizontal,
  },
  {
    page: 'appearance',
    label: 'Appearance',
    group: 'General',
    keywords: 'theme light dark system accent app color wallpaper background image palette hex contrast syntax font text code highlighting size density spacing width animations speed motion display readability paper satin glossy glass glossiness intensity shine blur transparency surface finish tint thinking ribbon loader pulse italic comments bold keywords file changes diff tool activity',
    icon: Palette,
  },
  {
    page: 'inference',
    label: 'Chat',
    group: 'General',
    keywords: 'chat composer rich text markdown send shortcut enter slash menu skills follow-up steer queue activity tool calls zen screen reader announcements window title sampling temperature top p tokens response system prompt reasoning presentation inference',
    icon: MessageSquare,
  },
  {
    page: 'knowledge',
    label: 'Saved visuals', parent: 'archive',
    group: 'System',
    keywords: 'study learning quiz flashcard data flow graph saved visuals diagrams plots simulations charts flashcards quizzes research progress',
    icon: GraduationCap,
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
    label: 'Snapshots', parent: 'archive',
    group: 'System',
    keywords: 'snapshots checkpoints revert restore backup history undo file changes',
    icon: Scan,
  },
  {
    page: 'harnesses',
    label: 'Connected agents',
    group: 'Agents',
    keywords: 'connected agents connections providers api keys external harnesses claude code codex chatgpt grok antigravity opencode github copilot cursor kiro fx muse pi acp registry gemini goose connector authorize oauth profiles accounts',
    icon: Bot,
  },
  {
    page: 'threads',
    label: 'Threads',
    group: 'Agents',
    keywords: 'threads conversations new projects add project clone ghq model permissions workspace usage limits resume snooze auto-settle merged inactive pull request pr text generation title instructions response streaming',
    icon: MessageSquareText,
  },
  {
    page: 'context',
    label: 'Context and memory', navLabel: 'Context & memory',
    group: 'Agents',
    keywords: 'project documents files retrieval semantic code search index embeddings notes obsidian folders memory remember facts sharing knowledge',
    icon: BrainCircuit,
  },
  {
    page: 'usage', label: 'Usage', group: 'Agents', icon: ChartNoAxesCombined,
    keywords: 'limits cost tokens spending budget cache model prices quotas',
  },
  {
    page: 'api-providers',
    label: 'API providers',
    group: 'API harness',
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
    page: 'scheduled-tasks',
    label: 'Scheduled tasks',
    group: 'Agents',
    keywords: 'scheduled tasks cron interval timer automation webhook recurring background prompt schedule signature deliveries history',
    icon: CalendarClock,
  },
  {
    page: 'projects',
    label: 'Projects',
    group: 'Code',
    keywords: 'projects workspaces folders roots repository default branch instructions',
    icon: LayoutPanelLeft,
  },
  {
    page: 'issues', label: 'Issues', group: 'Code', icon: CircleDot, keywords: 'github gitlab forgejo azure linear jira bugs tickets work items',
  },
  {
    page: 'pull-requests', label: 'Pull requests', group: 'Code', icon: GitPullRequest, keywords: 'github gitlab bitbucket forgejo gitea azure prs merge requests review',
  },
  {
    page: 'git',
    label: 'Source control & Git',
    group: 'Code',
    keywords: 'git repository branch stage unstage commit history diff pull request pr remote fetch push stash identity github gitlab bitbucket forgejo gitea codeberg azure devops linear jira account token clone publish',
    icon: GitBranch,
  },
  {
    page: 'diffs', label: 'Diffs', group: 'Code', icon: FileDiff,
    keywords: 'diff changes review layout split unified side by side whitespace spaces colors color blind wrap fold viewed',
  },
  {
    page: 'worktrees',
    label: 'Worktrees',
    group: 'Code',
    keywords: 'git worktrees parallel branches checkout isolated workspace prune',
    icon: FolderGit2,
  },
  {
    page: 'browser-use',
    label: 'Browser',
    group: 'Code',
    keywords: 'browser links default external search engine zoom viewport device profile cookies cache private preview automation playwright chrome edge headless websites tabs engine',
    icon: Globe,
  },
  {
    page: 'execution',
    label: 'Code execution',
    group: 'API harness',
    keywords: 'execution bash shell commands terminal python node powershell interpreters virtual environment venv variables timeout memory limit approval executable',
    icon: Terminal,
  },
  {
    page: 'hooks',
    label: 'Hooks', parent: 'tools',
    group: 'API harness',
    keywords: 'hooks pre post tool use shell commands',
    icon: Webhook,
  },
  {
    page: 'plugins',
    label: 'Plugins',
    group: 'API harness',
    keywords: 'plugin marketplace add bundle rules mcp server skills github linear notion command tool extension custom deploy creative image video voice canva runway blender figma',
    icon: Blocks,
  },
  {
    page: 'connectors',
    label: 'Connectors', parent: 'plugins',
    group: 'API harness',
    keywords: 'mcp servers integrations accounts',
    icon: Plug,
  },
  {
    page: 'skills',
    label: 'Skills', parent: 'plugins',
    group: 'API harness',
    keywords: 'instructions workflows packages',
    icon: BookOpen,
  },
  {
    page: 'tools',
    label: 'Tools', navLabel: 'Tools & permissions',
    group: 'API harness',
    keywords: 'approval access workspace files security',
    icon: ShieldCheck,
  },
  {
    page: 'permission-rules',
    label: 'Permission rules', parent: 'tools',
    group: 'API harness',
    keywords: 'allow deny ask rule command path host approval access',
    icon: KeyRound,
  },
  {
    page: 'environments',
    label: 'Environments',
    group: 'System',
    keywords: 'computer machine path shell programs git node python docker ffmpeg homebrew nvm remote host other computers tools versions',
    icon: Laptop,
  },
  {
    page: 'sharing',
    label: 'Sharing & access',
    group: 'System',
    keywords: 'phone mobile remote access pair pairing qr code devices sessions revoke sign out network tailscale browser share',
    icon: MonitorSmartphone,
  },
  {
    page: 'security',
    label: 'Security',
    group: 'System',
    keywords: 'offline external retrieval permissions privacy approval local data',
    icon: Lock,
  },
  {
    page: 'maintenance',
    label: 'Maintenance',
    group: 'System',
    keywords: 'cleanup cache reset defaults maintenance database',
    icon: Wrench,
  },
  {
    page: 'storage',
    label: 'Storage', parent: 'maintenance',
    group: 'System',
    keywords: 'storage size disk space artifacts snapshots checkpoints cleanup retention',
    icon: HardDrive,
  },
  {
    page: 'diagnostics',
    label: 'Diagnostics', parent: 'maintenance',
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
    label: 'Archive and Trash', navLabel: 'Archive',
    group: 'System',
    keywords: 'archive archived chats threads conversations restore delete trash recover removed projects',
    icon: Archive,
  },
  {
    page: 'organization',
    label: 'Organization',
    group: 'Organization',
    keywords: 'enterprise company team managed join sign in sso leave switch',
    icon: Building2,
  },
  ...([
    ['org-members', 'Members and teams', 'people roles invite departments projects', Users],
    ['org-policies', 'Managed policies', 'rules restrictions templates rollback', ScrollText],
    ['org-ai', 'AI providers and models', 'approved endpoints gateway', BrainCircuit],
    ['org-tools', 'Tool permissions', 'allowed blocked approval', ListChecks],
    ['org-devices', 'Devices', 'computers revoke', Laptop],
    ['org-sync', 'Policy synchronization', 'offline update server', RefreshCw],
    ['org-security', 'Security status', 'inspection audit approval budget', ShieldAlert],
    ['org-shared', 'Shared resources', 'library skills prompts templates shared conversations', Library],
  ] as const).map(([page, label, keywords, icon]) => ({ page, label, keywords: `enterprise ${keywords}`, icon, group: 'Organization' as const, parent: 'organization' as const, managed: true })),
];

/** Sibling pages shown as tabs, or none when the page stands alone. */
export function getSettingsTabs(page: Page): SettingsNavItem[] {
  const root = getSettingsNavItem(page)?.parent ?? page;
  const tabs = SETTINGS_REGISTRY.filter(item => item.page === root || item.parent === root);
  return tabs.length > 1 ? tabs.sort((a, b) => Number(!!a.parent) - Number(!!b.parent)) : [];
}

export function getSettingsNavItem(page: Page): SettingsNavItem | undefined {
  return SETTINGS_REGISTRY.find(item => item.page === page);
}
