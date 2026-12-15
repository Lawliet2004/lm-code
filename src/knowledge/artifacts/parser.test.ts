import { describe, expect, it } from 'vitest';
import { isKnowledgeFence, parseKnowledgeFence } from './parser';
import { repairJsonPayload, repairMermaidSource } from './repair';
import { chartToCsv, templateToMarkdown } from './export';
import { matchSlashCommands } from './slashCommands';
import type { ChartArtifact, TemplateArtifact } from './schema';

describe('Knowledge artifact parser & local syntax repair', () => {
  it('recognizes all knowledge fence languages', () => {
    for (const lang of [
      'mermaid',
      'locallm-chart',
      'locallm-flow',
      'locallm-flashcards',
      'locallm-quiz',
      'locallm-template',
      'locallm-simulation',
      'locallm-sketch',
    ]) {
      expect(isKnowledgeFence(lang)).toBe(true);
    }
    expect(isKnowledgeFence('typescript')).toBe(false);
    expect(isKnowledgeFence('html')).toBe(false);
  });

  it('repairs small-model Mermaid labels with unquoted parens and strips javascript click hooks', () => {
    const raw = `
flowchart TD
  A[Slow Start (cwnd = 1)] --> B{Loss detected (3 dup ACK)?}
  B --> C[(Database)]
  C --> D[[Subroutine]]
  click A javascript:alert(1)
  <script>alert('xss')</script>
`;
    const repaired = repairMermaidSource(raw);
    expect(repaired.source).toContain('A["Slow Start (cwnd = 1)"]');
    expect(repaired.source).toContain('B{"Loss detected (3 dup ACK)?"}');
    expect(repaired.source).toContain('C[(Database)]');
    expect(repaired.source).toContain('D[[Subroutine]]');
    expect(repaired.source).not.toContain('javascript:');
    expect(repaired.source).not.toContain('<script');
    expect(repaired.diagramType).toBe('flowchart');

    const parsed = parseKnowledgeFence('mermaid', raw, 'TCP Control');
    expect(parsed.ok).toBe(true);
    if (parsed.ok && parsed.artifact.kind === 'mermaid') {
      expect(parsed.artifact.title).toBe('TCP Control');
      expect(parsed.artifact.diagramType).toBe('flowchart');
    }
  });

  it('preserves simulation simKind from either simKind or kind alias', () => {
    const fromKind = parseKnowledgeFence(
      'locallm-simulation',
      JSON.stringify({ title: 'CPU Round Robin', kind: 'cpu-scheduling', params: { quantum: 3 } }),
    );
    expect(fromKind.ok).toBe(true);
    if (fromKind.ok && fromKind.artifact.kind === 'simulation') {
      expect(fromKind.artifact.simKind).toBe('cpu-scheduling');
      expect(fromKind.artifact.params.quantum).toBe(3);
    }

    const fromSimKind = parseKnowledgeFence(
      'locallm-simulation',
      JSON.stringify({ title: 'TCP Sim', simKind: 'tcp-congestion', ssthresh: 16 }),
    );
    expect(fromSimKind.ok).toBe(true);
    if (fromSimKind.ok && fromSimKind.artifact.kind === 'simulation') {
      expect(fromSimKind.artifact.simKind).toBe('tcp-congestion');
      expect(fromSimKind.artifact.params.ssthresh).toBe(16);
    }
  });

  it('repairs malformed JSON with trailing commas, comments, and flat chart data', () => {
    const raw = `
Here is your chart:
{
  // illustrative curve
  "title": "TCP Congestion Window",
  "type": "line",
  "data": [
    {"label": "RTT 1", "value": 1},
    {"label": "RTT 2", "value": 2},
    {"label": "RTT 3", "value": 4},
  ],
}`;
    const jsonFix = repairJsonPayload(raw);
    expect(jsonFix.repaired).toBe(true);

    const parsed = parseKnowledgeFence('locallm-chart', raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok && parsed.artifact.kind === 'chart') {
      expect(parsed.artifact.chartType).toBe('line');
      expect(parsed.artifact.dataOrigin).toBe('synthetic_demo');
      expect(parsed.artifact.categories).toEqual(['RTT 1', 'RTT 2', 'RTT 3']);
      expect(parsed.artifact.series[0].data).toEqual([1, 2, 4]);
      const csv = chartToCsv(parsed.artifact as ChartArtifact);
      expect(csv).toContain('RTT 1,1');
      expect(csv).toContain('RTT 3,4');
    }
  });

  it('normalizes flow edges using source/target aliases and drops dangling edges safely', () => {
    const raw = JSON.stringify({
      title: 'Database Comparison',
      direction: 'lr',
      nodes: [
        { id: 'client', name: 'App Client', type: 'input' },
        { id: 'db', name: 'Postgres', type: 'database' },
      ],
      edges: [
        { source: 'client', target: 'db', label: 'SQL' },
        { source: 'client', target: 'missing', label: 'Bad' },
      ],
    });
    const parsed = parseKnowledgeFence('locallm-flow', raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok && parsed.artifact.kind === 'flow') {
      expect(parsed.artifact.direction).toBe('LR');
      expect(parsed.artifact.nodes).toHaveLength(2);
      expect(parsed.artifact.edges).toHaveLength(1);
      expect(parsed.artifact.edges[0].from).toBe('client');
      expect(parsed.artifact.edges[0].to).toBe('db');
    }
  });

  it('parses all five quiz question types and maps letter answers cleanly', () => {
    const raw = JSON.stringify({
      title: 'OS Quiz',
      questions: [
        { type: 'mcq', question: 'What schedules CPU threads?', options: ['Linker', 'Scheduler'], answer: 'B', explanation: 'The OS scheduler assigns CPU time.' },
        { type: 'true-false', prompt: 'Virtual memory isolates process address spaces.', answer: true, explanation: 'Each process gets its own page table.' },
        { type: 'fill_blank', prompt: 'Page faults trigger a trap into the ____.', answer: 'kernel', explanation: 'The kernel handles page faults.' },
        { type: 'multi_select', prompt: 'Select valid IPC mechanisms', options: ['Pipes', 'Sockets', 'ALU'], answer: [0, 1], explanation: 'Pipes and sockets are IPC.' },
        { type: 'matching', prompt: 'Match terms', pairs: [{ left: 'TLB', right: 'Page cache' }, { left: 'MMU', right: 'Address translation' }] },
      ],
    });
    const parsed = parseKnowledgeFence('locallm-quiz', raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok && parsed.artifact.kind === 'quiz') {
      expect(parsed.artifact.questions).toHaveLength(5);
      expect(parsed.artifact.questions[0].type).toBe('mcq');
      if (parsed.artifact.questions[0].type === 'mcq') {
        expect(parsed.artifact.questions[0].answer).toBe(1);
      }
    }
  });

  it('parses flashcards and templates and exports template markdown', () => {
    const cards = parseKnowledgeFence(
      'locallm-flashcards',
      JSON.stringify({
        title: 'OS Flashcards',
        cards: [{ question: 'What is thrashing?', answer: 'Excessive paging that stalls CPU work.' }],
      }),
    );
    expect(cards.ok).toBe(true);

    const tpl = parseKnowledgeFence(
      'locallm-template',
      JSON.stringify({
        title: 'Candidate Scorecard',
        templateKind: 'scorecard',
        category: 'HR',
        sections: [{ heading: 'Role Info', fields: [{ label: 'Role', value: 'Staff Engineer' }] }],
        items: [{ text: 'System Design', score: 4, maxScore: 5, status: 'done' }],
      }),
    );
    expect(tpl.ok).toBe(true);
    if (tpl.ok && tpl.artifact.kind === 'template') {
      const md = templateToMarkdown(tpl.artifact as TemplateArtifact);
      expect(md).toContain('# Candidate Scorecard');
      expect(md).toContain('**Role:** Staff Engineer');
      expect(md).toContain('[x] System Design (4/5)');
    }
  });

  it('rejects oversized payloads safely and matches slash commands', () => {
    const huge = 'a'.repeat(300_000);
    const res = parseKnowledgeFence('mermaid', huge);
    expect(res.ok).toBe(false);

    expect(matchSlashCommands('/dia').map((c) => c.command)).toEqual(['/diagram']);
    expect(matchSlashCommands('/quiz').map((c) => c.command)).toEqual(['/quiz']);
    expect(matchSlashCommands('hello')).toEqual([]);
  });

  it('normalizes DeepSeek & local model aliases, whitespace, and table escaping cleanly', () => {
    expect(isKnowledgeFence('locallm-diagram')).toBe(true);

    // Formatting whitespace alone is not marked as syntax repair.
    const cleanJson = repairJsonPayload('  {"a": 1}\n');
    expect(cleanJson.repaired).toBe(false);

    // Truncated JSON is NOT closed when allowTruncatedClose is false (streaming safety),
    // while completed outputs auto-close up to 4 open containers by default.
    const partialStr =
      '{"schemaVersion":1,"id":"p","title":"Partial","questions":[{"id":"q1","type":"mcq","prompt":"Q?","options":["A","B"],"answer":0';
    expect(
      parseKnowledgeFence('locallm-quiz', partialStr, undefined, { allowTruncatedClose: false }).ok,
    ).toBe(false);
    expect(parseKnowledgeFence('locallm-quiz', partialStr).ok).toBe(true);
    const closedPartial = repairJsonPayload('{"a": [1, 2', { allowTruncatedClose: true });
    expect(closedPartial.repaired).toBe(true);
    expect(() => JSON.parse(closedPartial.text)).not.toThrow();

    // LaTeX backslashes + block comments repair cleanly.
    const latexChart = parseKnowledgeFence(
      'locallm-chart',
      '/* quarterly */\n{"title":"Half \\frac{1}{2}","chartType":"horizontal_bar","xAxis":{"data":["Q1","Q2"]},"datasets":[{"label":"Rev","data":["10.5","20"]}]}',
    );
    expect(latexChart.ok).toBe(true);
    if (latexChart.ok && latexChart.artifact.kind === 'chart') {
      expect(latexChart.artifact.chartType).toBe('bar');
      expect(latexChart.artifact.categories).toEqual(['Q1', 'Q2']);
      expect(latexChart.artifact.series[0].data).toEqual([10.5, 20]);
    }

    // Quiz letter/string answer aliases + boolean string coercion.
    const quiz = parseKnowledgeFence(
      'locallm-quiz',
      JSON.stringify({
        title: 'Aliased Quiz',
        questions: [
          { question: 'Pick B', type: 'multiple_choice', options: ['One', 'Two'], correctAnswer: 'B) Two' },
          { prompt: 'Sky is green.', type: 'boolean', answer: 'False' },
        ],
      }),
    );
    expect(quiz.ok).toBe(true);
    if (quiz.ok && quiz.artifact.kind === 'quiz') {
      const [first, second] = quiz.artifact.questions;
      expect(first.type).toBe('mcq');
      if (first.type === 'mcq') expect(first.answer).toBe(1);
      expect(second.type).toBe('true_false');
      if (second.type === 'true_false') expect(second.answer).toBe(false);
    }

    // Template cell coercion + Markdown pipe escaping.
    const tpl = parseKnowledgeFence(
      'locallm-template',
      JSON.stringify({
        title: 'Matrix Pipes',
        templateKind: 'matrix',
        category: 'Business',
        columns: ['Option', 'Notes'],
        rows: [[1, 'Fast | Low\nMemory'], ['B']],
      }),
    );
    expect(tpl.ok).toBe(true);
    if (tpl.ok && tpl.artifact.kind === 'template') {
      expect(tpl.artifact.rows?.[1]).toEqual(['B', '']);
      const md = templateToMarkdown(tpl.artifact as TemplateArtifact);
      expect(md).toContain('Fast \\| Low Memory');
    }
  });
});

describe('Study formats from chat', () => {
  it('accepts charts with nested labels and datasets and infers ECharts series types', () => {
    const chart = parseKnowledgeFence('locallm-chart', JSON.stringify({
      type: 'line', data: { labels: ['Jan', 'Feb'], datasets: [{ label: 'Rainfall', data: [12, 20] }] },
    }));
    expect(chart).toMatchObject({ ok: true, artifact: {
      chartType: 'line', categories: ['Jan', 'Feb'], series: [{name: 'Rainfall', data: [12, 20]}],
    } });
    expect(parseKnowledgeFence('locallm-chart', JSON.stringify({
      series: [{ type: 'pie', data: [1, 2] }],
    }))).toMatchObject({ ok: true, artifact: { chartType: 'pie' } });
  });

  it('keeps data flow links and gives each edge a distinct ID', () => {
    const graph = parseKnowledgeFence('locallm-flow', JSON.stringify({
      nodes: [{id: 'a'}, {id: 'b'}],
      links: [{id: 'x', source: 'a', target: 'b'}, {id: 'x', source: 'b', target: 'a'}],
    }));
    expect(graph).toMatchObject({ ok: true, artifact: { edges: [{from: 'a'}, {from: 'b'}] } });
    if (graph.ok && graph.artifact.kind === 'flow') {
      expect(new Set(graph.artifact.edges.map(e => e.id)).size).toBe(2);
    }
  });

  it('preserves difficulty and avoids guessing answers when the key is missing', () => {
    const questions = [
      {prompt: 'Missing key', options: ['A', 'B']},
      {prompt: 'Invalid key', type: 'true_false', answer: 'maybe'},
      {prompt: 'Valid key', type: 'true_false', answer: false, difficulty: 'advanced'},
    ];
    expect(parseKnowledgeFence('locallm-quiz', JSON.stringify({questions}))).toMatchObject({
      ok: true, artifact: {questions: [{prompt: 'Valid key', answer: false, difficulty: 'advanced'}]},
    });
  });
});
