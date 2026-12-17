// Versioned inline artifacts. Only the isolated QuickJS worker interprets visual source.

import { z } from 'zod/v4';

export const ARTIFACT_SCHEMA_VERSION = 1;

export const ARTIFACT_LIMITS = {
  maxSourceChars: 262_144,
  maxTitleChars: 240,
  maxTextChars: 16_384,
  maxShortChars: 600,
  maxNodes: 64,
  maxEdges: 128,
  maxChartSeries: 12,
  maxChartPoints: 500,
  maxFlashcards: 60,
  maxQuizQuestions: 40,
  maxTemplateSections: 24,
  maxTemplateFields: 40,
  maxTemplateItems: 120,
} as const;

const safeId = z
  .string()
  .min(1)
  .max(120)
  .refine((v) => !['__proto__', 'constructor', 'prototype'].includes(v), {
    message: 'Reserved identifier',
  });

const titleStr = z.string().min(1).max(ARTIFACT_LIMITS.maxTitleChars);
const shortStr = z.string().max(ARTIFACT_LIMITS.maxShortChars);
const textStr = z.string().max(ARTIFACT_LIMITS.maxTextChars);

// ── 1. Mermaid Diagram ──────────────────────────────────────────────────────

export const MermaidArtifactSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  kind: z.literal('mermaid'),
  id: safeId,
  title: titleStr,
  diagramType: z.string().max(64).default('diagram'),
  source: z.string().min(1).max(65_536),
});

// ── 2. Apache ECharts Data Visualization ────────────────────────────────────

export const ChartTypeSchema = z.enum([
  'bar',
  'line',
  'area',
  'pie',
  'doughnut',
  'scatter',
  'bubble',
  'histogram',
  'heatmap',
  'radar',
  'treemap',
  'boxplot',
]);

export const ChartDatumSchema = z.union([
  z.number().finite(),
  z.null(),
  z.tuple([z.number().finite(), z.number().finite()]),
  z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
  z.array(z.number().finite()).min(2).max(6),
  z.object({
    name: shortStr,
    value: z.union([z.number().finite(), z.array(z.number().finite()).min(1).max(6)]),
    children: z.array(z.object({ name: shortStr, value: z.number().finite() })).max(60).optional(),
  }),
]);

export const ChartSeriesSchema = z.object({
  name: shortStr.default('Series'),
  type: ChartTypeSchema.optional(),
  data: z.array(ChartDatumSchema).min(1).max(ARTIFACT_LIMITS.maxChartPoints),
  unit: z.string().max(40).optional(),
});

export const ChartArtifactSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  kind: z.literal('chart'),
  id: safeId,
  title: titleStr,
  subtitle: shortStr.optional(),
  chartType: ChartTypeSchema,
  dataOrigin: z.enum(['grounded', 'synthetic_demo']).default('synthetic_demo'),
  dataNote: shortStr.optional(),
  xLabel: shortStr.optional(),
  yLabel: shortStr.optional(),
  categories: z.array(shortStr).max(ARTIFACT_LIMITS.maxChartPoints).optional(),
  series: z.array(ChartSeriesSchema).min(1).max(ARTIFACT_LIMITS.maxChartSeries),
  radarIndicators: z
    .array(z.object({ name: shortStr, max: z.number().finite().positive() }))
    .max(24)
    .optional(),
  heatmapYLabels: z.array(shortStr).max(64).optional(),
  stacked: z.boolean().optional(),
});

// ── 3. React Flow Interactive Graph ─────────────────────────────────────────

export const FlowNodeKindSchema = z.enum([
  'default',
  'input',
  'process',
  'decision',
  'database',
  'service',
  'output',
  'group',
  'concept',
]);

export const FlowNodeSchema = z.object({
  id: safeId,
  label: shortStr.min(1),
  kind: FlowNodeKindSchema.default('default'),
  detail: shortStr.optional(),
  group: shortStr.optional(),
});

export const FlowEdgeSchema = z.object({
  id: safeId.optional(),
  from: safeId,
  to: safeId,
  label: shortStr.optional(),
  animated: z.boolean().optional(),
  dashed: z.boolean().optional(),
});

export const FlowArtifactSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    kind: z.literal('flow'),
    id: safeId,
    title: titleStr,
    direction: z.enum(['TB', 'LR', 'BT', 'RL']).default('TB'),
    nodes: z.array(FlowNodeSchema).min(1).max(ARTIFACT_LIMITS.maxNodes),
    edges: z.array(FlowEdgeSchema).max(ARTIFACT_LIMITS.maxEdges),
  })
  .refine((doc) => new Set(doc.nodes.map((n) => n.id)).size === doc.nodes.length, {
    message: 'Flow node IDs must be unique',
  });

// ── 4. Interactive Flashcards Deck ──────────────────────────────────────────

export const FlashcardItemSchema = z.object({
  id: safeId,
  front: textStr.min(1),
  back: textStr.min(1),
  tag: shortStr.optional(),
  hint: shortStr.optional(),
});

export const FlashcardsArtifactSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  kind: z.literal('flashcards'),
  id: safeId,
  title: titleStr,
  description: shortStr.optional(),
  cards: z.array(FlashcardItemSchema).min(1).max(ARTIFACT_LIMITS.maxFlashcards),
});

// ── 5. Interactive Multi-Type Quiz ──────────────────────────────────────────

const BaseQuestion = {
  id: safeId,
  prompt: textStr.min(1),
  explanation: textStr.default(''),
  difficulty: z.enum(['beginner', 'intermediate', 'advanced']).optional(),
};

export const QuizQuestionSchema = z.discriminatedUnion('type', [
  z
    .object({
      ...BaseQuestion,
      type: z.literal('mcq'),
      options: z.array(shortStr.min(1)).min(2).max(8),
      answer: z.number().int().min(0).max(7),
    })
    .refine((q) => q.answer < q.options.length, { message: 'MCQ answer index out of range' }),
  z.object({
    ...BaseQuestion,
    type: z.literal('true_false'),
    answer: z.boolean(),
  }),
  z.object({
    ...BaseQuestion,
    type: z.literal('fill_blank'),
    answer: shortStr.min(1),
    acceptableAnswers: z.array(shortStr.min(1)).max(8).optional(),
  }),
  z
    .object({
      ...BaseQuestion,
      type: z.literal('multi_select'),
      options: z.array(shortStr.min(1)).min(2).max(8),
      answer: z.array(z.number().int().min(0).max(7)).min(1).max(8),
    })
    .refine((q) => q.answer.every((idx) => idx < q.options.length), {
      message: 'Multi-select answer index out of range',
    }),
  z.object({
    ...BaseQuestion,
    type: z.literal('matching'),
    pairs: z
      .array(z.object({ left: shortStr.min(1), right: shortStr.min(1) }))
      .min(2)
      .max(8),
  }),
]);

export const QuizArtifactSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  kind: z.literal('quiz'),
  id: safeId,
  title: titleStr,
  difficulty: z.enum(['beginner', 'intermediate', 'advanced']).default('intermediate'),
  questions: z.array(QuizQuestionSchema).min(1).max(ARTIFACT_LIMITS.maxQuizQuestions),
});

// ── 6. Smart Editable Template ──────────────────────────────────────────────

export const TemplateFieldSchema = z.object({
  label: shortStr.min(1),
  value: textStr.default(''),
  placeholder: shortStr.optional(),
});

export const TemplateSectionSchema = z.object({
  id: safeId,
  heading: shortStr.min(1),
  description: shortStr.optional(),
  fields: z.array(TemplateFieldSchema).max(ARTIFACT_LIMITS.maxTemplateFields).default([]),
});

export const TemplateItemSchema = z.object({
  id: safeId,
  text: shortStr.min(1),
  status: z.enum(['todo', 'doing', 'done', 'blocked']).default('todo'),
  column: shortStr.optional(),
  owner: shortStr.optional(),
  due: shortStr.optional(),
  weight: z.number().finite().min(0).max(100).optional(),
  score: z.number().finite().min(0).max(100).optional(),
  maxScore: z.number().finite().positive().max(100).optional(),
  notes: shortStr.optional(),
  tag: shortStr.optional(),
});

export const TemplateArtifactSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  kind: z.literal('template'),
  id: safeId,
  title: titleStr,
  templateKind: z
    .enum(['document', 'scorecard', 'checklist', 'kanban', 'matrix', 'roadmap', 'cornell', 'swot'])
    .default('document'),
  category: z.string().max(80).default('General'),
  summary: textStr.optional(),
  sections: z.array(TemplateSectionSchema).max(ARTIFACT_LIMITS.maxTemplateSections).default([]),
  items: z.array(TemplateItemSchema).max(ARTIFACT_LIMITS.maxTemplateItems).default([]),
  columns: z.array(shortStr).max(12).optional(),
  rows: z.array(z.array(shortStr).max(12)).max(60).optional(),
});

// ── 7. Deterministic Interactive Simulations ────────────────────────────────

export const SimulationKindSchema = z.enum([
  'sorting',
  'binary-search',
  'bfs',
  'dfs',
  'lru',
  'tcp-congestion',
  'cpu-scheduling',
  'memory-allocation',
  'normal-distribution',
  'math-function',
  'step-solution',
]);

export const SimulationArtifactSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  kind: z.literal('simulation'),
  id: safeId,
  title: titleStr,
  simKind: SimulationKindSchema,
  description: shortStr.optional(),
  params: z.record(z.string(), z.unknown()).default({}),
});

// ── 8. Excalidraw Freeform Sketch ───────────────────────────────────────────

export const SketchArtifactSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  kind: z.literal('sketch'),
  id: safeId,
  title: titleStr,
  elements: z.array(z.record(z.string(), z.unknown())).max(300).default([]),
  appState: z.record(z.string(), z.unknown()).optional(),
});

export const VisualArtifactSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('visual'),
  id: safeId,
  title: titleStr,
  source: z.string().min(1).max(65_536),
});

export type VisualArtifact = z.infer<typeof VisualArtifactSchema>;

// ── Discriminated Artifact Union ────────────────────────────────────────────

export const KnowledgeArtifactSchema = z.discriminatedUnion('kind', [
  VisualArtifactSchema,
  MermaidArtifactSchema,
  ChartArtifactSchema,
  FlowArtifactSchema,
  FlashcardsArtifactSchema,
  QuizArtifactSchema,
  TemplateArtifactSchema,
  SimulationArtifactSchema,
  SketchArtifactSchema,
]);

export type MermaidArtifact = z.infer<typeof MermaidArtifactSchema>;
export type ChartArtifact = z.infer<typeof ChartArtifactSchema>;
export type FlowArtifact = z.infer<typeof FlowArtifactSchema>;
export type FlashcardsArtifact = z.infer<typeof FlashcardsArtifactSchema>;
export type QuizArtifact = z.infer<typeof QuizArtifactSchema>;
export type QuizQuestion = z.infer<typeof QuizQuestionSchema>;
export type TemplateArtifact = z.infer<typeof TemplateArtifactSchema>;
export type SimulationArtifact = z.infer<typeof SimulationArtifactSchema>;
export type SketchArtifact = z.infer<typeof SketchArtifactSchema>;
export type KnowledgeArtifactSpec = z.infer<typeof KnowledgeArtifactSchema>;
