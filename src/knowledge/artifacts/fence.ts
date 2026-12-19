// Zero-dependency knowledge fence classification helpers shared by MarkdownView
// and canvas extraction so zod schemas stay inside the lazy artifact chunk.

export type KnowledgeFenceKind =
  | 'mermaid'
  | 'chart'
  | 'flow'
  | 'flashcards'
  | 'quiz'
  | 'template'
  | 'simulation'
  | 'sketch'
  | 'visual';

const LANGUAGE_TO_KIND: Record<string, KnowledgeFenceKind> = {
  mermaid: 'mermaid',
  'lm-visual': 'visual',
  'lmcode-diagram': 'mermaid',
  'lmcode-chart': 'chart',
  'lmcode-flow': 'flow',
  'lmcode-flashcards': 'flashcards',
  'lmcode-quiz': 'quiz',
  'lmcode-template': 'template',
  'lmcode-simulation': 'simulation',
  'lmcode-sketch': 'sketch',
};

export function knowledgeKindForLanguage(language: string): KnowledgeFenceKind | null {
  const name = language.trim().toLowerCase();
  const key = name === 'lm-visual' ? name : name.replace(/^lm-/, 'lmcode-');
  return Object.prototype.hasOwnProperty.call(LANGUAGE_TO_KIND, key) ? LANGUAGE_TO_KIND[key] : null;
}

export function visualTitle(code: string, fallback?: string) {
  return (code.trimStart().match(/^\/\/[ \t]*([^\n]+)/)?.[1].trim() || fallback || 'Interactive visual').slice(0, 240);
}

export function isKnowledgeFence(language: string): boolean {
  return knowledgeKindForLanguage(language) !== null;
}
