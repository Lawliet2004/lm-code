import { AudioLines, BookOpen, Box, Boxes, Bug, ChartNoAxesCombined, Clapperboard, CloudUpload, CreditCard, Database, Film, Flame, FlaskConical, FolderGit2, Frame, GitCommitHorizontal, GitPullRequest, Globe, Hammer, ImageMinus, Images, LayoutTemplate, ListTodo, NotebookPen, Palette, PenTool, Plug, Scissors, Sparkles, SquareKanban, Telescope, Type, UserRound, type LucideIcon } from 'lucide-react';
import './ServiceIcon.css';

const ICONS: Record<string, [LucideIcon, string]> = {
  github: [GitPullRequest, 'reasoning'], linear: [ListTodo, 'command'], atlassian: [SquareKanban, 'command'], notion: [NotebookPen, 'tool'],
  sentry: [Bug, 'reasoning'], supabase: [Database, 'read'], stripe: [CreditCard, 'command'], posthog: [ChartNoAxesCombined, 'edit'],
  'web-research': [Telescope, 'web'], 'web-search': [Globe, 'web'], firecrawl: [Flame, 'edit'], deepwiki: [FolderGit2, 'read'],
  notebooks: [FlaskConical, 'edit'], 'web-artifacts': [LayoutTemplate, 'web'], 'extension-builder': [Hammer, 'tool'], 'git-workflow': [GitCommitHorizontal, 'read'],
  'video-editing': [Scissors, 'reasoning'], hyperframes: [Clapperboard, 'command'], canva: [Palette, 'web'], runway: [Film, 'reasoning'], fal: [Sparkles, 'edit'],
  replicate: [Boxes, 'tool'], heygen: [UserRound, 'command'], elevenlabs: [AudioLines, 'reasoning'], recraft: [PenTool, 'edit'], ideogram: [Type, 'command'],
  photoroom: [ImageMinus, 'web'], cloudinary: [Images, 'command'], vimeo: [CloudUpload, 'web'], blender: [Box, 'edit'], figma: [Frame, 'reasoning'],
  // Services and skills that are not plugins of their own.
  exa: [Telescope, 'web'], 'parallel-web': [Globe, 'web'], tavily: [Telescope, 'web'], 'bright-data': [Globe, 'edit'], confluence: [BookOpen, 'command'], jira: [SquareKanban, 'command'],
  'algorithmic-art': [Sparkles, 'reasoning'], 'skill-creator': [Hammer, 'tool'], 'mcp-builder': [Hammer, 'tool'], 'web-artifacts-builder': [LayoutTemplate, 'web'], 'tavily-research': [Telescope, 'web'],
  'wiki-architect': [FolderGit2, 'read'], 'wiki-qa': [FolderGit2, 'read'], 'gh-fix-ci': [GitPullRequest, 'reasoning'], 'notion-knowledge-capture': [NotebookPen, 'tool'], 'jupyter-notebook': [FlaskConical, 'edit'],
  'hyperframes-cli': [Clapperboard, 'command'], 'elevenlabs-speech': [AudioLines, 'reasoning'], 'elevenlabs-sound-effects': [AudioLines, 'reasoning'], 'elevenlabs-music': [AudioLines, 'reasoning'],
  'canva-thumbnail-maker': [Palette, 'web'], 'canva-resize': [Palette, 'web'], 'fal-media': [Sparkles, 'edit'],
};

export function ServiceIcon({ id, size = 18 }: { id: string; size?: number }) {
  const [Icon, tone] = ICONS[id] ?? [Plug, 'tool'];
  return <span className="plugin-icon" data-tone={tone} aria-hidden="true"><Icon size={size} /></span>;
}

/** How these names are really written. */
const WORDS: Record<string, string> = {
  github: 'GitHub', gh: 'GitHub', ci: 'CI', posthog: 'PostHog', deepwiki: 'DeepWiki', wiki: 'Wiki', qa: 'questions', mcp: 'MCP', cli: 'CLI', heygen: 'HeyGen', hyperframes: 'HyperFrames', elevenlabs: 'ElevenLabs', fal: 'fal', api: 'API',
};
/** `gh-fix-ci` as "GitHub fix CI". Only the first word and proper names get a capital letter. */
export const serviceName = (id: string) => id.split('-').map((word, index) => WORDS[word] ?? (index === 0 || NAMES.has(word) ? word.charAt(0).toUpperCase() + word.slice(1) : word)).join(' ');
const NAMES = new Set(['jira', 'confluence', 'notion', 'linear', 'stripe', 'canva', 'jupyter', 'tavily']);
