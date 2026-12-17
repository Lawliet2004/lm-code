// Unified parser & validator bridging fenced model output blocks to typed
// KnowledgeArtifactSpec objects with local repair and safe fallback.

import {
  ARTIFACT_LIMITS,
  ChartArtifactSchema,
  FlashcardsArtifactSchema,
  FlowArtifactSchema,
  MermaidArtifactSchema,
  QuizArtifactSchema,
  SimulationArtifactSchema,
  SketchArtifactSchema,
  TemplateArtifactSchema,
  VisualArtifactSchema,
  type KnowledgeArtifactSpec,
} from './schema';
import {
  normalizeArtifactPayload,
  repairJsonPayload,
  repairMermaidSource,
  slugify,
} from './repair';

export type KnowledgeFenceKind = KnowledgeArtifactSpec['kind'];

const LANGUAGE_TO_KIND: Record<string, KnowledgeFenceKind> = {
  mermaid: 'mermaid',
  'lm-visual': 'visual',
  'locallm-diagram': 'mermaid',
  'locallm-chart': 'chart',
  'locallm-flow': 'flow',
  'locallm-flashcards': 'flashcards',
  'locallm-quiz': 'quiz',
  'locallm-template': 'template',
  'locallm-simulation': 'simulation',
  'locallm-sketch': 'sketch',
};

export function knowledgeKindForLanguage(language: string): KnowledgeFenceKind | null {
  const name = language.trim().toLowerCase();
  const key = name === 'lm-visual' ? name : name.replace(/^lm-/, 'locallm-');
  return Object.prototype.hasOwnProperty.call(LANGUAGE_TO_KIND, key) ? LANGUAGE_TO_KIND[key] : null;
}

export function visualTitle(code: string, fallback?: string) {
  return (code.trimStart().match(/^\/\/[ \t]*([^\n]+)/)?.[1].trim() || fallback || 'Interactive visual').slice(0, 240);
}

export function isKnowledgeFence(language: string): boolean {
  return knowledgeKindForLanguage(language) !== null;
}

export type ParseArtifactResult =
  | { ok: true; artifact: KnowledgeArtifactSpec; repaired: boolean; kind: KnowledgeFenceKind }
  | { ok: false; error: string; kind: KnowledgeFenceKind };

export function parseKnowledgeFence(
  language: string,
  code: string,
  fallbackTitle?: string,
  options?: { allowTruncatedClose?: boolean },
): ParseArtifactResult {
  const kind = knowledgeKindForLanguage(language);
  if (!kind) {
    return { ok: false, error: `Unsupported artifact language: ${language}`, kind: 'mermaid' };
  }
  if (code.length > ARTIFACT_LIMITS.maxSourceChars) {
    return { ok: false, error: 'Artifact source exceeds safety size limit (256 KiB).', kind };
  }
  if (!code.trim()) {
    return { ok: false, error: 'Artifact source is empty.', kind };
  }

  if (kind === 'visual') {
    const title = visualTitle(code, fallbackTitle);
    const checked = VisualArtifactSchema.safeParse({
      kind, schemaVersion: 1, title, id: slugify(title, 'visual'), source: code,
    });
    return checked.success
      ? { ok: true, artifact: checked.data, repaired: false, kind }
      : { ok: false, error: checked.error.issues[0].message, kind };
  }

  if (kind === 'mermaid') {
    const { source, diagramType, repaired } = repairMermaidSource(code);
    const title = fallbackTitle?.trim() || `${diagramType[0].toUpperCase()}${diagramType.slice(1)} diagram`;
    const candidate = {
      schemaVersion: 1 as const,
      kind: 'mermaid' as const,
      id: slugify(title, 'mermaid'),
      title,
      diagramType,
      source,
    };
    const checked = MermaidArtifactSchema.safeParse(candidate);
    if (!checked.success) {
      return {
        ok: false,
        error: checked.error.issues[0]?.message ?? 'Invalid Mermaid diagram payload.',
        kind,
      };
    }
    return { ok: true, artifact: checked.data, repaired, kind };
  }

  // JSON-based structured artifacts.
  const { text, repaired: jsonRepaired } = repairJsonPayload(code, options);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON payload: ${err instanceof Error ? err.message : 'parse error'}`,
      kind,
    };
  }

  const normalized = normalizeArtifactPayload(kind, parsed, fallbackTitle);
  if (!normalized) {
    return { ok: false, error: 'Artifact payload must be a JSON object.', kind };
  }

  const schemaMap = {
    chart: ChartArtifactSchema,
    flow: FlowArtifactSchema,
    flashcards: FlashcardsArtifactSchema,
    quiz: QuizArtifactSchema,
    template: TemplateArtifactSchema,
    simulation: SimulationArtifactSchema,
    sketch: SketchArtifactSchema,
  } as const;

  const validated = schemaMap[kind].safeParse(normalized);
  if (!validated.success) {
    const issue = validated.error.issues[0];
    const path = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
    return {
      ok: false,
      error: `${path}${issue?.message ?? 'Schema validation failed.'}`,
      kind,
    };
  }

  return {
    ok: true,
    artifact: validated.data,
    repaired: jsonRepaired,
    kind,
  };
}
