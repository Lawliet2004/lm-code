// Opt-in live end-to-end integration test against an OpenAI-compatible model
// (e.g. River AI DeepSeek-V4.1-Flash-1017 / Kimi-K3.1-Pro, or LM Studio).
// Skipped automatically unless RIVER_API_KEY (or LIVE_MODEL_BASE_URL) is set.
// Never hardcode credentials in this file.

import { render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { isKnowledgeFence, parseKnowledgeFence } from './artifacts/parser';
import { extractArtifacts } from '../lib/canvas';
import { MarkdownView } from '../components/MarkdownView';

const API_KEY = process.env.RIVER_API_KEY || '';
const BASE_URL = process.env.LIVE_MODEL_BASE_URL || 'https://api.river.ai/v1/chat/completions';
const MODEL = process.env.RIVER_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash-1017';
const ENABLED = Boolean(API_KEY || process.env.LIVE_MODEL_BASE_URL);

function knowledgePrompt(profile: 'general' | 'research_learning' | 'hr' | 'data_analysis') {
  const notes: Record<typeof profile, string> = {
    general: 'Domain profile: General Knowledge. Combine clear explanations with helpful diagrams, charts, comparison tables, or interactive study tools when they genuinely aid understanding.',
    research_learning: 'Domain profile: Research & Learning. Favor structured evidence, concept maps, timelines, study roadmaps, glossaries, formula sheets (LaTeX), interactive simulations, flashcards, and diagnostic quizzes.',
    hr: 'Domain profile: Human Resources (HR). Focus on structured, fair, unbiased HR deliverables: job descriptions, interview question banks, candidate assessment scorecards, onboarding plans, training matrices, and performance review templates using editable locallm-template blocks.',
    data_analysis: 'Domain profile: Data Analysis. Favor clean ECharts visualizations (bar, line, scatter, heatmap, radar, treemap, histogram), summary tables, and transparent analytical notes. Never fabricate real-world numbers; label illustrative curves as synthetic_demo.',
  };
  return `You are a helpful local assistant. Be clear and accurate.

Work Mode: KNOWLEDGE WORK.
${notes[profile]}

You can compose native, interactive visual artifacts directly INSIDE your Markdown chat response whenever visuals make the answer clearer. Plain Markdown text alone is always valid for simple questions—do not force unnecessary visuals.
Never emit raw HTML/JavaScript to render visuals. Use ONLY these fenced artifact blocks alongside normal prose:

1. Diagrams (\`mermaid\`): flowcharts (\`flowchart TD\`), \`sequenceDiagram\`, \`classDiagram\`, \`erDiagram\`, \`stateDiagram-v2\`, \`mindmap\`, \`timeline\`, \`gantt\`, \`gitGraph\`, \`sankey-beta\`. Always quote node labels containing parentheses, colons, or brackets, e.g. \`A["Slow Start (cwnd)"]\`.
2. Charts (\`locallm-chart\`): strict JSON \`{"schemaVersion":1,"id":"slug","title":"Title","chartType":"bar|line|area|pie|doughnut|scatter|bubble|histogram|heatmap|radar|treemap","dataOrigin":"grounded|synthetic_demo","xLabel":"X","yLabel":"Y","categories":["A","B"],"series":[{"name":"Series","data":[10,20]}]}\`. NEVER fabricate real-world metrics; set \`"dataOrigin":"synthetic_demo"\` for conceptual/illustrative curves.
3. Interactive node graphs (\`locallm-flow\`): strict JSON \`{"schemaVersion":1,"id":"slug","title":"Title","direction":"TB|LR","nodes":[{"id":"n1","label":"Client","kind":"input|process|decision|database|service|output","detail":"Optional detail"}],"edges":[{"from":"n1","to":"n2","label":"HTTP"}]}\`.
4. Flashcards (\`locallm-flashcards\`): strict JSON \`{"schemaVersion":1,"id":"slug","title":"Deck Title","cards":[{"id":"c1","front":"Question","back":"Answer","tag":"Topic"}]}\`.
5. Quizzes (\`locallm-quiz\`): strict JSON \`{"schemaVersion":1,"id":"slug","title":"Quiz Title","difficulty":"beginner|intermediate|advanced","questions":[{"id":"q1","type":"mcq|true_false|fill_blank|multi_select|matching","prompt":"...","options":["A","B"],"answer":0,"explanation":"..."}]}\`.
6. Editable templates (\`locallm-template\`): strict JSON \`{"schemaVersion":1,"id":"slug","templateKind":"document|scorecard|checklist|kanban|matrix|roadmap|cornell|swot","title":"Title","category":"HR|Research|Education|Business|Productivity|Documentation","sections":[{"id":"s1","heading":"Section","fields":[{"label":"Field","value":"Content"}]}],"items":[{"id":"i1","text":"Item","status":"todo|doing|done","score":4,"maxScore":5,"notes":""}]}\`.
7. Interactive simulations (\`locallm-simulation\`): strict JSON \`{"schemaVersion":1,"id":"slug","title":"Title","simKind":"sorting|binary-search|bfs|dfs|lru|tcp-congestion|cpu-scheduling|memory-allocation|normal-distribution|math-function|step-solution","params":{...}}\`.

When asked to modify or improve an existing artifact, preserve its \`id\` and \`title\` so the workspace tracks it as the next revision.`;
}

async function assertValidMermaid(code: string) {
  const mermaidMod = await import('mermaid');
  mermaidMod.default.initialize({ startOnLoad: false, securityLevel: 'strict' });
  try {
    const res = await mermaidMod.default.parse(code);
    expect(res).toBeTruthy();
  } catch (err) {
    throw new Error(`Mermaid parse failed: ${err instanceof Error ? err.message : String(err)}\n--- SOURCE ---\n${code}`);
  }
}

function extractFences(markdown: string) {
  const re = /```([^\s`]*)\n([\s\S]*?)```/g;
  const blocks: { lang: string; code: string }[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown))) {
    blocks.push({ lang: match[1].toLowerCase(), code: match[2].trim() });
  }
  return blocks;
}

async function askModel(system: string, userPrompt: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (API_KEY) headers.Authorization = `Bearer ${API_KEY}`;
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(BASE_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: MODEL,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.25,
          max_tokens: 8192,
        }),
      });
      if (!res.ok) {
        throw new Error(`Model HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      }
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      return data.choices?.[0]?.message?.content ?? '';
    } catch (err) {
      lastError = err;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw lastError;
}

describe.skipIf(!ENABLED)('Live end-to-end Knowledge Work model verification', () => {
  let savedTcpMermaid = '';

  it('1. generates multi-artifact TCP congestion control (prose + Mermaid + ECharts + Quiz) and renders inline', async () => {
    const content = await askModel(
      knowledgePrompt('general'),
      'Explain how TCP congestion control works. Include a Mermaid flowchart diagram, an illustrative congestion window ECharts line chart (marked synthetic_demo), and a short 3-question interactive quiz.',
    );
    const fences = extractFences(content).filter((b) => isKnowledgeFence(b.lang));
    const parsed = fences.map((b) => ({ lang: b.lang, result: parseKnowledgeFence(b.lang, b.code) }));
    const failures = parsed.filter((p) => !p.result.ok);
    expect(failures).toEqual([]);

    const kinds = parsed.map((p) => (p.result.ok ? p.result.artifact.kind : ''));
    expect(kinds).toContain('mermaid');
    expect(kinds).toContain('chart');
    expect(kinds).toContain('quiz');

    const chart = parsed.find((p) => p.result.ok && p.result.artifact.kind === 'chart');
    if (chart?.result.ok && chart.result.artifact.kind === 'chart') {
      expect(chart.result.artifact.dataOrigin).toBe('synthetic_demo');
      expect(chart.result.artifact.series.length).toBeGreaterThanOrEqual(1);
    }

    const mermaidParsed = parsed.find((p) => p.result.ok && p.result.artifact.kind === 'mermaid');
    savedTcpMermaid =
      mermaidParsed?.result.ok && mermaidParsed.result.artifact.kind === 'mermaid'
        ? mermaidParsed.result.artifact.source
        : fences.find((b) => b.lang === 'mermaid')?.code ?? '';

    await assertValidMermaid(savedTcpMermaid);

    const { container } = render(
      <MarkdownView content={content} assistant allowKnowledgeArtifacts conversationId="live-tcp" messageId="m1" />,
    );
    await waitFor(() => {
      expect(container.querySelector('[data-testid="kw-artifact-quiz"]')).toBeTruthy();
    }, { timeout: 5000 });
  }, 90_000);

  it('2. compares three database architectures with interactive Flow graph and Chart', async () => {
    const content = await askModel(
      knowledgePrompt('data_analysis'),
      'Compare Relational (PostgreSQL), Wide-Column (Cassandra), and Document (MongoDB) database architectures. Include a locallm-flow interactive architecture graph, a locallm-chart radar or bar comparison chart (marked synthetic_demo), and a concise recommendation.',
    );
    const fences = extractFences(content).filter((b) => isKnowledgeFence(b.lang));
    const parsed = fences.map((b) => ({ lang: b.lang, result: parseKnowledgeFence(b.lang, b.code) }));
    expect(parsed.filter((p) => !p.result.ok)).toEqual([]);
    const kinds = parsed.map((p) => (p.result.ok ? p.result.artifact.kind : ''));
    expect(kinds).toContain('flow');
    expect(kinds).toContain('chart');
  }, 90_000);

  it('3. teaches operating systems with Flashcard Deck and multi-type Quiz', async () => {
    const content = await askModel(
      knowledgePrompt('research_learning'),
      'Teach me operating systems virtual memory. Include a locallm-flashcards deck with 4 cards and a locallm-quiz with mixed question types (mcq, true_false, fill_blank).',
    );
    const fences = extractFences(content).filter((b) => isKnowledgeFence(b.lang));
    const parsed = fences.map((b) => ({ lang: b.lang, result: parseKnowledgeFence(b.lang, b.code) }));
    expect(parsed.filter((p) => !p.result.ok)).toEqual([]);
    const kinds = parsed.map((p) => (p.result.ok ? p.result.artifact.kind : ''));
    expect(kinds).toContain('flashcards');
    expect(kinds).toContain('quiz');

    const { container } = render(
      <MarkdownView content={content} assistant allowKnowledgeArtifacts conversationId="live-os" messageId="m3" />,
    );
    await waitFor(() => {
      expect(container.querySelector('[data-testid="kw-artifact-flashcards"]')).toBeTruthy();
      expect(container.querySelector('[data-testid="kw-artifact-quiz"]')).toBeTruthy();
    }, { timeout: 5000 });
  }, 90_000);

  it('4. generates an editable HR Candidate Assessment Scorecard template', async () => {
    const content = await askModel(
      knowledgePrompt('hr'),
      'Create a Candidate Assessment Scorecard for a Senior Rust Systems Engineer using a locallm-template scorecard block with scored criteria.',
    );
    const fences = extractFences(content).filter((b) => isKnowledgeFence(b.lang));
    const parsed = fences.map((b) => ({ lang: b.lang, result: parseKnowledgeFence(b.lang, b.code) }));
    expect(parsed.filter((p) => !p.result.ok)).toEqual([]);
    const tpl = parsed.find((p) => p.result.ok && p.result.artifact.kind === 'template');
    expect(tpl).toBeTruthy();

    const { container } = render(
      <MarkdownView content={content} assistant allowKnowledgeArtifacts conversationId="live-hr" messageId="m4" />,
    );
    await waitFor(() => {
      expect(container.querySelector('[data-testid="kw-artifact-template"]')).toBeTruthy();
    }, { timeout: 5000 });
  }, 90_000);

  it('5. iteratively modifies the TCP Mermaid diagram into version 2 with retry/error handling', async () => {
    const base = savedTcpMermaid || 'flowchart TD\nA["Slow Start"] --> B["Congestion Avoidance"]';
    const content = await askModel(
      knowledgePrompt('general'),
      `Update the existing mermaid diagram titled "TCP Congestion Control" to add explicit error handling and retry/timeout backoff logic. Put the heading "### TCP Congestion Control" right before the updated \`\`\`mermaid block.\n\nCurrent diagram:\n\`\`\`mermaid\n${base}\n\`\`\``,
    );
    const modMermaid = extractFences(content).find((b) => b.lang === 'mermaid');
    expect(modMermaid).toBeTruthy();
    const check = parseKnowledgeFence('mermaid', modMermaid!.code, 'TCP Congestion Control');
    expect(check.ok).toBe(true);
    expect(modMermaid!.code).toMatch(/retry|backoff|error|timeout|loss/i);
    if (check.ok && check.artifact.kind === 'mermaid') {
      await assertValidMermaid(check.artifact.source);
    }

    const history = extractArtifacts([
      { id: 'm1', conversationId: 'c', role: 'assistant', content: `### TCP Congestion Control\n\`\`\`mermaid\n${base}\n\`\`\``, reasoning: '', status: 'complete', createdAt: 1 },
      { id: 'm2', conversationId: 'c', role: 'assistant', content: `### TCP Congestion Control\n\`\`\`mermaid\n${modMermaid!.code}\n\`\`\``, reasoning: '', status: 'complete', createdAt: 2 },
    ]);
    expect(history).toHaveLength(2);
    expect(history[0].groupKey).toBe(history[1].groupKey);
    expect(history[1].version).toBe(2);
  }, 90_000);

  it('6. generates an interactive simulation artifact and renders inline controls', async () => {
    const content = await askModel(
      knowledgePrompt('research_learning'),
      'Demonstrate CPU round-robin scheduling interactively using a locallm-simulation block (simKind: "cpu-scheduling") with 3 processes and a quantum parameter.',
    );
    const fences = extractFences(content).filter((b) => isKnowledgeFence(b.lang));
    const parsed = fences.map((b) => ({ lang: b.lang, result: parseKnowledgeFence(b.lang, b.code) }));
    expect(parsed.filter((p) => !p.result.ok)).toEqual([]);
    const sim = parsed.find((p) => p.result.ok && p.result.artifact.kind === 'simulation');
    expect(sim).toBeTruthy();
    if (sim?.result.ok && sim.result.artifact.kind === 'simulation') {
      expect(sim.result.artifact.simKind).toBe('cpu-scheduling');
    }

    const { container } = render(
      <MarkdownView content={content} assistant allowKnowledgeArtifacts conversationId="live-sim" messageId="m6" />,
    );
    await waitFor(() => {
      expect(container.querySelector('[data-testid="kw-artifact-simulation"]')).toBeTruthy();
    }, { timeout: 5000 });
  }, 90_000);

  it('7. preserves plain text restraint for simple factual questions in Knowledge Work mode', async () => {
    const content = await askModel(
      knowledgePrompt('general'),
      'What is the capital of France? Answer in one short sentence without diagrams or extra artifacts.',
    );
    expect(content).toMatch(/Paris/i);
    expect(extractFences(content).filter((b) => isKnowledgeFence(b.lang))).toEqual([]);
  }, 90_000);

  it('8. preserves clean Software Engineering mode without unsolicited knowledge artifacts', async () => {
    const content = await askModel(
      'You are a helpful local assistant. Be clear and accurate. Work Mode: SOFTWARE ENGINEERING.',
      'Write a concise Rust function that clamps a u32 timeout between 1 and 300 seconds.',
    );
    const fences = extractFences(content);
    expect(fences.some((f) => f.lang === 'rust' || f.lang === 'rs')).toBe(true);
    expect(fences.filter((f) => isKnowledgeFence(f.lang))).toEqual([]);
  }, 90_000);
});
