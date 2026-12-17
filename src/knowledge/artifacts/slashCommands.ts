// Optional chat slash commands. Natural language works without
// these; commands simply offer a fast keyboard shortcut for explicit visuals.

export interface KnowledgeSlashCommand {
  command: string;
  label: string;
  description: string;
  placeholder: string;
}

export const KNOWLEDGE_SLASH_COMMANDS: KnowledgeSlashCommand[] = [
  {
    command: '/diagram',
    label: 'Diagram',
    description: 'Flowchart, sequence, ER, UML, state, or Gantt diagram',
    placeholder: '/diagram How TCP congestion control transitions between states',
  },
  {
    command: '/chart',
    label: 'Chart',
    description: 'Interactive ECharts visualization (bar, line, radar, scatter, heatmap)',
    placeholder: '/chart Compare latency and throughput of B-tree vs LSM-tree',
  },
  {
    command: '/flow',
    label: 'Interactive graph',
    description: 'Zoomable, editable node-edge architecture or concept graph',
    placeholder: '/flow Event-driven microservices architecture with retries',
  },
  {
    command: '/mindmap',
    label: 'Mind map',
    description: 'Hierarchical visual overview of a topic',
    placeholder: '/mindmap Core concepts of modern operating systems',
  },
  {
    command: '/quiz',
    label: 'Interactive quiz',
    description: 'Scored quiz with MCQ, true/false, fill-in-the-blank, and matching',
    placeholder: '/quiz Distributed systems consistency models',
  },
  {
    command: '/flashcards',
    label: 'Flashcard deck',
    description: 'Flippable study cards with known / needs-revision tracking',
    placeholder: '/flashcards Key Linux virtual memory concepts',
  },
  {
    command: '/visual',
    label: 'Custom visual',
    description: 'Draw an interactive scene directly in chat',
    placeholder: '/visual Show how a pendulum moves',
  },
  {
    command: '/plot',
    label: 'Math plot',
    description: 'Graph a function with adjustable parameters',
    placeholder: '/plot Graph sin(ax) and vary a',
  },
  {
    command: '/sketch',
    label: 'Whiteboard',
    description: 'Open a blank sketch in chat',
    placeholder: '/sketch Concept map',
  },
  {
    command: '/simulate',
    label: 'Simulation',
    description: 'Interactive models, algorithms and animations',
    placeholder: '/simulate Projectile motion with adjustable gravity',
  },
  {
    command: '/summary',
    label: 'Structured summary',
    description: 'Executive summary with key takeaways and action outline',
    placeholder: '/summary Key risks and trade-offs from our discussion',
  },
];

export function matchSlashCommands(draft: string): KnowledgeSlashCommand[] {
  const trimmed = draft.trimStart();
  if (!trimmed.startsWith('/') || /\s/.test(trimmed)) return [];
  const lower = trimmed.toLowerCase();
  return KNOWLEDGE_SLASH_COMMANDS.filter((c) => c.command.startsWith(lower));
}
