// Optional chat slash commands. Natural language works without these;
// commands offer fast keyboard shortcuts for harness workflows, design skills,
// interactive inline visuals, and the inline sketching canvas.

export type SlashCommandCategory = 'workflow' | 'design' | 'visual' | 'session';
export type SlashCommandAction = 'prompt' | 'sketch' | 'plan' | 'review' | 'compact';

export interface KnowledgeSlashCommand {
  command: string;
  label: string;
  description: string;
  placeholder: string;
  category?: SlashCommandCategory;
  /** Optional alternate phrases matched after `/` (e.g. `plan mode`, `code review`, `catch up`). */
  aliases?: string[];
  /** Action performed when picked or submitted without extra args. Defaults to `'prompt'`. */
  action?: SlashCommandAction;
}

export const KNOWLEDGE_SLASH_COMMANDS: KnowledgeSlashCommand[] = [
  {
    command: '/goal',
    label: 'Goal',
    category: 'workflow',
    action: 'prompt',
    aliases: ['goal file'],
    description: 'Track acceptance criteria from a workspace goal file (e.g. GOAL.md)',
    placeholder: '/goal GOAL.md',
  },
  {
    command: '/plan',
    label: 'Plan mode',
    category: 'workflow',
    action: 'plan',
    aliases: ['plan mode', 'plan-mode'],
    description: 'Toggle plan mode before acting (or type a task to plan)',
    placeholder: '/plan Describe the task to plan',
  },
  {
    command: '/review',
    label: 'Code review',
    category: 'workflow',
    action: 'review',
    aliases: ['code review', 'code-review', 'codereview'],
    description: 'Review current git diff and code changes for bugs, risks, and tests',
    placeholder: '/review [path, branch, or focus]',
  },
  {
    command: '/catchup',
    label: 'Catch up',
    category: 'workflow',
    action: 'prompt',
    aliases: ['catch up', 'catch-up'],
    description: 'Summarize recent git history, uncommitted changes, and open work',
    placeholder: '/catchup [since ref or focus]',
  },
  {
    command: '/graphify',
    label: 'Graphify',
    category: 'workflow',
    action: 'prompt',
    description: 'Build, update, or query the Graphify knowledge graph for this repo',
    placeholder: '/graphify [path or question]',
  },
  {
    command: '/ponytail',
    label: 'Ponytail',
    category: 'workflow',
    action: 'prompt',
    description: 'Minimal-change mode: smallest fix that works, zero extra abstractions',
    placeholder: '/ponytail <task>',
  },
  {
    command: '/impeccable',
    label: 'Impeccable',
    category: 'design',
    action: 'prompt',
    description: 'Apply Impeccable UI design craft (audit, polish, clarify, harden, layout)',
    placeholder: '/impeccable [subcommand] <target>',
  },
  {
    command: '/sketch',
    label: 'Sketch',
    category: 'visual',
    action: 'sketch',
    aliases: ['whiteboard', 'draw'],
    description: 'Open an inline drawing canvas and attach the exact image to your message',
    placeholder: '/sketch',
  },
  {
    command: '/compact',
    label: 'Compact',
    category: 'session',
    action: 'compact',
    description: 'Compact older thread history to free up context window',
    placeholder: '/compact',
  },
  {
    command: '/diagram',
    label: 'Diagram',
    category: 'visual',
    description: 'Flowchart, sequence, ER, UML, state, or Gantt diagram',
    placeholder: '/diagram How TCP congestion control transitions between states',
  },
  {
    command: '/chart',
    label: 'Chart',
    category: 'visual',
    description: 'Interactive ECharts visualization (bar, line, radar, scatter, heatmap)',
    placeholder: '/chart Compare latency and throughput of B-tree vs LSM-tree',
  },
  {
    command: '/flow',
    label: 'Interactive graph',
    category: 'visual',
    description: 'Zoomable, editable node-edge architecture or concept graph',
    placeholder: '/flow Event-driven microservices architecture with retries',
  },
  {
    command: '/mindmap',
    label: 'Mind map',
    category: 'visual',
    description: 'Hierarchical visual overview of a topic',
    placeholder: '/mindmap Core concepts of modern operating systems',
  },
  {
    command: '/quiz',
    label: 'Interactive quiz',
    category: 'visual',
    description: 'Scored quiz with MCQ, true/false, fill-in-the-blank, and matching',
    placeholder: '/quiz Distributed systems consistency models',
  },
  {
    command: '/flashcards',
    label: 'Flashcard deck',
    category: 'visual',
    description: 'Flippable study cards with known / needs-revision tracking',
    placeholder: '/flashcards Key Linux virtual memory concepts',
  },
  {
    command: '/visual',
    label: 'Custom visual',
    category: 'visual',
    description: 'Draw an interactive scene directly in chat',
    placeholder: '/visual Show how a pendulum moves',
  },
  {
    command: '/plot',
    label: 'Math plot',
    category: 'visual',
    description: 'Graph a function with adjustable parameters',
    placeholder: '/plot Graph sin(ax) and vary a',
  },
  {
    command: '/simulate',
    label: 'Simulation',
    category: 'visual',
    description: 'Interactive models, algorithms and animations',
    placeholder: '/simulate Projectile motion with adjustable gravity',
  },
  {
    command: '/summary',
    label: 'Structured summary',
    category: 'visual',
    description: 'Executive summary with key takeaways and action outline',
    placeholder: '/summary Key risks and trade-offs from our discussion',
  },
];

/** Connected agents own their workflows, skills and /compact. Offer only what
 * LM Code itself handles: plan mode, sketching, and visuals it renders. */
export function availableToConnectedAgents(command: KnowledgeSlashCommand): boolean {
  return command.category === 'visual' || command.action === 'plan';
}

function normalizeSlashQuery(raw: string): string {
  return raw.slice(1).toLowerCase().replace(/\s+/g, ' ').trimStart();
}

export function matchSlashCommands(draft: string): KnowledgeSlashCommand[] {
  const trimmed = draft.trimStart();
  if (!trimmed.startsWith('/')) return [];
  const lower = trimmed.toLowerCase();
  const hasSpace = /\s/.test(trimmed);
  if (!hasSpace) {
    return KNOWLEDGE_SLASH_COMMANDS.filter((c) => {
      if (c.command.startsWith(lower)) return true;
      const query = lower.slice(1);
      if (!query) return true;
      return (c.aliases ?? []).some((alias) => {
        const norm = alias.toLowerCase();
        return norm.startsWith(query) || norm.replace(/[\s-]+/g, '').startsWith(query);
      });
    });
  }
  // Allow multi-word command aliases like `/catch up`, `/plan mode`, `/code review`
  // while keeping normal arguments (`/diagram How TCP works`) from reopening the menu.
  const query = normalizeSlashQuery(trimmed);
  return KNOWLEDGE_SLASH_COMMANDS.filter((c) =>
    (c.aliases ?? []).some((alias) => alias.includes(' ') && alias.toLowerCase().startsWith(query)),
  );
}

/** Match a leading slash command or multi-word alias for action dispatch on submit. */
export function parseLeadingSlashCommand(
  draft: string,
): { command: KnowledgeSlashCommand; rest: string } | null {
  const trimmed = draft.trim();
  if (!trimmed.startsWith('/')) return null;
  const lower = trimmed.toLowerCase();

  for (const cmd of KNOWLEDGE_SLASH_COMMANDS) {
    const candidates = [
      cmd.command,
      ...(cmd.aliases ?? []).map((alias) => `/${alias.toLowerCase()}`),
    ].sort((a, b) => b.length - a.length);
    for (const prefix of candidates) {
      if (lower === prefix) {
        return { command: cmd, rest: '' };
      }
      if (lower.startsWith(prefix) && /\s/.test(trimmed.charAt(prefix.length))) {
        return { command: cmd, rest: trimmed.slice(prefix.length).trim() };
      }
    }
  }
  return null;
}

/** Strip a leading `/sketch` command prefix (leaving any caption text intact). */
export function stripLeadingSketchCommand(draft: string): string {
  const parsed = parseLeadingSlashCommand(draft);
  if (parsed?.command.command === '/sketch') {
    return parsed.rest;
  }
  return draft;
}
