// Bounded deterministic local syntax repair for small and mid-size local models.
// Fixes common formatting glitches (trailing commas, smart quotes, unquoted
// Mermaid labels with parentheses/colons, minor field aliases) WITHOUT ever
// inventing factual data or executing generated code.

import { ARTIFACT_LIMITS } from './schema';

export function slugify(text: string, fallback = 'artifact'): string {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function hasBrokenEscapesOrComments(text: string): {
  text: string;
  inString: boolean;
  stack: string[];
  rootEndIndex: number | null;
} {
  let out = '';
  let inString = false;
  let escaped = false;
  const stack: string[] = [];
  let rootEndIndex: number | null = null;
  const validEscapes = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't', 'u']);

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        if (ch === 'u' && !/^[0-9a-fA-F]{4}/.test(text.slice(i + 1, i + 5))) {
          // Escape malformed \u (e.g., LaTeX \unit or \uparrow)
          out += '\\u';
        } else {
          out += ch;
        }
        escaped = false;
      } else if (ch === '\\') {
        const next = text[i + 1];
        if (next && !validEscapes.has(next)) {
          // Escape stray LaTeX/Windows backslash such as \sqrt, \alpha, \pi, \frac
          out += '\\\\';
        } else {
          out += ch;
          escaped = true;
        }
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        // drop raw CR inside JSON string
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i += 1;
      continue;
    }
    if (ch === '{' || ch === '[') {
      stack.push(ch);
      out += ch;
      continue;
    }
    if (ch === '}' || ch === ']') {
      const expected = ch === '}' ? '{' : '[';
      if (stack.length && stack[stack.length - 1] === expected) {
        stack.pop();
        out += ch;
        if (stack.length === 0 && ch === '}' && rootEndIndex === null) {
          rootEndIndex = out.length;
        }
        continue;
      }
      out += ch;
      continue;
    }
    out += ch;
  }

  return { text: out, inString, stack, rootEndIndex };
}

/**
 * Deterministically repair minor JSON syntax issues frequently emitted by
 * local LLMs: leading/trailing prose, JS comments, trailing commas, unescaped
 * control newlines or LaTeX backslashes inside strings, smart quotes, and up to
 * 4 missing closers (when `allowTruncatedClose` is true).
 */
export function repairJsonPayload(
  raw: string,
  options?: { allowTruncatedClose?: boolean },
): { text: string; repaired: boolean } {
  if (raw.length > ARTIFACT_LIMITS.maxSourceChars) {
    return { text: raw, repaired: false };
  }
  const allowTruncatedClose = options?.allowTruncatedClose ?? true;
  const trimmedOriginal = raw.trim();
  let text = trimmedOriginal;

  // Strip surrounding markdown code fences if duplicated inside the block.
  text = text.replace(/^```[a-zA-Z0-9_-]*\s*\n?/, '').replace(/\n?```\s*$/, '').trim();

  // Extract from the outermost JSON object start if wrapped in leading prose.
  const firstBrace = text.indexOf('{');
  if (firstBrace > 0) {
    text = text.slice(firstBrace);
  }

  // Normalize curly quotes cleanly.
  text = text.replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'");

  const scanned = hasBrokenEscapesOrComments(text);
  let out = scanned.text;

  // Trim trailing prose ONLY after the root JSON object actually closed (depth === 0),
  // never slicing off truncated nested arrays/objects mid-stream.
  if (scanned.rootEndIndex !== null && scanned.rootEndIndex < out.length) {
    out = out.slice(0, scanned.rootEndIndex);
  }

  // Remove trailing commas before closing } or ].
  out = out.replace(/,\s*([}\]])/g, '$1');

  // If truncated by at most 4 unclosed containers (and not inside an open string), close them.
  if (allowTruncatedClose && !scanned.inString && scanned.stack.length > 0 && scanned.stack.length <= 4) {
    out = out.replace(/,\s*$/, '');
    for (let i = scanned.stack.length - 1; i >= 0; i--) {
      out += scanned.stack[i] === '{' ? '}' : ']';
    }
  }

  return { text: out, repaired: out !== trimmedOriginal };
}

function sanitizeMermaidLabel(inner: string): string {
  return inner
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?(?:b|strong|i|em|code|small|span)[^>]*>/gi, '')
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function mermaidHeaderLine(src: string): string {
  const lines = src.split('\n');
  let inFrontmatter = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (i === 0 && trimmed === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === '---') inFrontmatter = false;
      continue;
    }
    if (trimmed.startsWith('%%')) continue;
    return trimmed;
  }
  return '';
}

/**
 * Sanitize and repair common small-model Mermaid syntax mistakes while
 * enforcing security hygiene (removing inline script/javascript click hooks).
 */
export function repairMermaidSource(raw: string): {
  source: string;
  diagramType: string;
  repaired: boolean;
} {
  const original = raw.trim();
  let src = original
    .replace(/^```(?:mermaid|locallm-diagram)?\s*\n?/i, '')
    .replace(/\n?```\s*$/, '')
    .replace(/\r\n/g, '\n')
    .trim();

  // Strip dangerous click javascript: directives or inline HTML <script> tags.
  src = src
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/^\s*click\s+\S+\s+["']?javascript:[^\n]*/gim, '');

  const firstLine = mermaidHeaderLine(src);
  const isFlow = /^(?:flowchart|graph)\b/i.test(firstLine);

  if (isFlow) {
    let inFrontmatter = false;
    src = src
      .split('\n')
      .map((line, idx) => {
        const trimmed = line.trim();
        if (idx === 0 && trimmed === '---') {
          inFrontmatter = true;
          return line;
        }
        if (inFrontmatter) {
          if (trimmed === '---') inFrontmatter = false;
          return line;
        }
        if (/^\s*(?:%%|end\b|style\b|classDef\b|class\b|linkStyle\b|flowchart\b|graph\b)/i.test(line)) {
          return line;
        }
        if (/^\s*subgraph\s+/i.test(line)) {
          return line.replace(/^(\s*subgraph\s+)([^\[\n"]+)$/i, (m, pfx: string, title: string) => {
            const t = title.trim();
            if (!t || /^["']/.test(t)) return m;
            if (/[():/#&<>]/.test(t)) {
              return `${pfx}"${sanitizeMermaidLabel(t)}"`;
            }
            return m;
          });
        }

        // Quote edge labels `|label|` containing parens/colons/slashes/HTML breaks
        let fixed = line.replace(/\|([^|"\n]+)\|/g, (match, inner: string) => {
          if (/[():/#&<>]|<br/i.test(inner)) {
            return `|"${sanitizeMermaidLabel(inner)}"|`;
          }
          return match;
        });

        // Quote special shape delimiters: [(db)], ([stadium]), [[sub]], {{hex}}
        fixed = fixed.replace(
          /\b([A-Za-z_][A-Za-z0-9_-]*)\[\(([^)"\n]+)\)\]/g,
          (match, id: string, inner: string) =>
            /[():/#&<>]|<br/i.test(inner) ? `${id}[("${sanitizeMermaidLabel(inner)}")]` : match,
        );
        fixed = fixed.replace(
          /\b([A-Za-z_][A-Za-z0-9_-]*)\(\[([^\]"\n]+)\]\)/g,
          (match, id: string, inner: string) =>
            /[():/#&<>]|<br/i.test(inner) ? `${id}(["${sanitizeMermaidLabel(inner)}"])` : match,
        );
        fixed = fixed.replace(
          /\b([A-Za-z_][A-Za-z0-9_-]*)\[\[([^\]"\n]+)\]\]/g,
          (match, id: string, inner: string) =>
            /[():/#&<>]|<br/i.test(inner) ? `${id}[["${sanitizeMermaidLabel(inner)}"]]` : match,
        );
        fixed = fixed.replace(
          /\b([A-Za-z_][A-Za-z0-9_-]*)\{\{([^}"\n]+)\}\}/g,
          (match, id: string, inner: string) =>
            /[():/#&<>]|<br/i.test(inner) ? `${id}{{"${sanitizeMermaidLabel(inner)}"}}` : match,
        );

        // Quote rectangular bracket labels `[label]` when containing special chars or nested brackets
        fixed = fixed.replace(
          /\b([A-Za-z_][A-Za-z0-9_-]*)\[([^\]"\n]+(?:\[[^\]"\n]*\][^\]"\n]*)*)\]/g,
          (match, id: string, inner: string) => {
            if (/^[([/\\]/.test(inner)) return match;
            if (/[()[\]:/#&<>]|<br/i.test(inner)) {
              return `${id}["${sanitizeMermaidLabel(inner)}"]`;
            }
            return match;
          },
        );
        // Quote simple decision diamond labels `{label}`
        fixed = fixed.replace(
          /\b([A-Za-z_][A-Za-z0-9_-]*)\{([^}"\n]+)\}/g,
          (match, id: string, inner: string) => {
            if (inner.startsWith('{')) return match;
            if (/[():/#&<>]|<br/i.test(inner)) {
              return `${id}{"${sanitizeMermaidLabel(inner)}"}`;
            }
            return match;
          },
        );
        // Quote simple round labels `(label)` when containing inner parens/colons/HTML
        fixed = fixed.replace(
          /\b([A-Za-z_][A-Za-z0-9_-]*)\((?!\[|\()([^"\n]+(?:\([^()\n]*\)[^"\n]*)*)\)/g,
          (match, id: string, inner: string) => {
            if (/[():/#&<>]|<br/i.test(inner)) {
              return `${id}("${sanitizeMermaidLabel(inner)}")`;
            }
            return match;
          },
        );
        return fixed;
      })
      .join('\n');
  }

  const diagramType = detectMermaidType(src);
  return { source: src, diagramType, repaired: src !== original };
}

export function detectMermaidType(source: string): string {
  const line = mermaidHeaderLine(source);
  const head = line.split(/[\s{]/)[0]?.toLowerCase() ?? '';
  if (head === 'flowchart' || head === 'graph') return 'flowchart';
  if (head === 'sequencediagram') return 'sequence';
  if (head === 'classdiagram') return 'class';
  if (head === 'erdiagram') return 'er';
  if (head === 'statediagram' || head === 'statediagram-v2') return 'state';
  if (head === 'mindmap') return 'mindmap';
  if (head === 'timeline') return 'timeline';
  if (head === 'gantt') return 'gantt';
  if (head === 'gitgraph') return 'git';
  if (head === 'sankey-beta' || head === 'sankey') return 'sankey';
  if (head === 'pie') return 'pie';
  if (head === 'quadrantchart') return 'quadrant';
  if (head === 'xychart-beta' || head === 'xychart') return 'xychart';
  if (head === 'architecture-beta' || head === 'c4context') return 'architecture';
  return 'diagram';
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function toFiniteNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function uniqueId(raw: unknown, fallback: string, used: Set<string>): string {
  let base = typeof raw === 'string' && raw.trim() ? slugify(raw, fallback) : fallback;
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${n++}`;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Normalize common LLM field aliases into the canonical artifact schema without
 * fabricating numerical values or facts.
 */
export function normalizeArtifactPayload(
  kind: 'chart' | 'flow' | 'flashcards' | 'quiz' | 'template' | 'simulation' | 'sketch',
  raw: unknown,
  fallbackTitle?: string,
): Record<string, unknown> | null {
  const obj = asObj(raw);
  if (!obj) return null;
  const title =
    typeof obj.title === 'string' && obj.title.trim()
      ? obj.title.trim().slice(0, ARTIFACT_LIMITS.maxTitleChars)
      : fallbackTitle?.trim() || `${kind[0].toUpperCase()}${kind.slice(1)}`;
  const id =
    typeof obj.id === 'string' && obj.id.trim()
      ? slugify(obj.id)
      : slugify(title, kind);

  const base = { ...obj, schemaVersion: 1 as const, kind, id, title };

  if (kind === 'chart') {
    const chartData = asObj(obj.data);
    const firstSeries = asObj(Array.isArray(obj.series) ? obj.series[0] : obj.series);
    let chartType = String(obj.chartType ?? obj.chart_type ?? obj.type ?? firstSeries?.type ?? 'bar')
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    let stacked = typeof obj.stacked === 'boolean' ? obj.stacked : undefined;
    if (chartType === 'donut' || chartType === 'doughnutchart' || chartType === 'donut_chart') chartType = 'doughnut';
    if (chartType === 'piechart' || chartType === 'pie_chart') chartType = 'pie';
    if (chartType === 'column' || chartType === 'horizontal_bar' || chartType === 'bar_chart') chartType = 'bar';
    if (chartType === 'stacked_bar') {
      chartType = 'bar';
      stacked = true;
    }
    if (chartType === 'spline' || chartType === 'line_chart') chartType = 'line';
    if (chartType === 'heat_map') chartType = 'heatmap';
    if (chartType === 'tree_map') chartType = 'treemap';
    if (chartType === 'box_plot') chartType = 'boxplot';

    const xAxisObj = asObj(obj.xAxis);
    const labels = obj.labels ?? chartData?.labels;
    const datasets = obj.datasets ?? chartData?.datasets;
    let categories = Array.isArray(obj.categories)
      ? obj.categories.map(String)
      : Array.isArray(labels)
        ? labels.map(String)
        : Array.isArray(xAxisObj?.data)
          ? (xAxisObj.data as unknown[]).map(String)
          : undefined;

    let series: unknown[] | undefined = Array.isArray(obj.series)
      ? obj.series
      : asObj(obj.series)
        ? [obj.series]
        : Array.isArray(datasets)
          ? datasets.map((ds) => {
              const d = asObj(ds);
              return d ? { ...d, name: d.name ?? d.label ?? 'Series' } : ds;
            })
          : undefined;

    // Support flat `data: [{ label, value }]` or `points: [{ label, value }]` emitted by smaller models.
    const flatPoints = Array.isArray(obj.data)
      ? obj.data
      : Array.isArray(obj.points)
        ? obj.points
        : undefined;
    if (!series && flatPoints && flatPoints.length > 0) {
      const first = flatPoints[0];
      if (toFiniteNumber(first) !== null) {
        series = [{ name: title, data: flatPoints.map((v) => toFiniteNumber(v)) }];
      } else if (asObj(first)) {
        const rows = flatPoints.map((r) => asObj(r)!).filter(Boolean);
        if (chartType === 'pie' || chartType === 'doughnut' || chartType === 'treemap') {
          series = [
            {
              name: title,
              data: rows
                .map((r) => ({
                  name: String(r.name ?? r.label ?? r.category ?? r.x ?? ''),
                  value: toFiniteNumber(r.value ?? r.y),
                }))
                .filter((r): r is { name: string; value: number } => r.value !== null),
            },
          ];
        } else if (chartType === 'scatter' || chartType === 'bubble') {
          series = [
            {
              name: title,
              data: rows
                .map((r) => {
                  const x = toFiniteNumber(r.x);
                  const y = toFiniteNumber(r.y ?? r.value);
                  const z = toFiniteNumber(r.size ?? r.r);
                  if (x === null || y === null) return null;
                  return z !== null ? [x, y, z] : [x, y];
                })
                .filter(Boolean),
            },
          ];
        } else {
          categories = categories ?? rows.map((r) => String(r.label ?? r.name ?? r.x ?? r.category ?? ''));
          series = [
            {
              name: typeof obj.yLabel === 'string' ? obj.yLabel : title,
              data: rows.map((r) => toFiniteNumber(r.value ?? r.y)),
            },
          ];
        }
      }
    }

    if (series) {
      const usedSeries = new Set<string>();
      series = series.slice(0, ARTIFACT_LIMITS.maxChartSeries).map((item, idx) => {
        const s = asObj(item);
        if (!s) return item;
        const rawName = String(s.name ?? s.label ?? `Series ${idx + 1}`).slice(0, ARTIFACT_LIMITS.maxShortChars);
        let name = rawName;
        let suffix = 2;
        while (usedSeries.has(name)) {
          name = `${rawName} (${suffix++})`;
        }
        usedSeries.add(name);
        const rawData = Array.isArray(s.data) ? s.data.slice(0, ARTIFACT_LIMITS.maxChartPoints) : [];
        const data = rawData.map((d) => {
          if (d === null || typeof d === 'number') return d;
          const coerced = toFiniteNumber(d);
          if (coerced !== null) return coerced;
          if (Array.isArray(d)) {
            return d.map((x) => toFiniteNumber(x) ?? 0);
          }
          const dobj = asObj(d);
          if (dobj) {
            const val = Array.isArray(dobj.value)
              ? dobj.value.map((x) => toFiniteNumber(x) ?? 0)
              : (toFiniteNumber(dobj.value) ?? 0);
            return {
              ...dobj,
              name: String(dobj.name ?? dobj.label ?? '').slice(0, ARTIFACT_LIMITS.maxShortChars),
              value: val,
            };
          }
          return null;
        });
        return { ...s, name, data };
      });
    }

    const originRaw = String(obj.dataOrigin ?? obj.data_origin ?? '').toLowerCase();
    const dataOrigin = originRaw === 'grounded' ? 'grounded' : 'synthetic_demo';

    return {
      ...base,
      chartType,
      dataOrigin,
      ...(stacked !== undefined ? { stacked } : {}),
      ...(categories ? { categories: categories.slice(0, ARTIFACT_LIMITS.maxChartPoints) } : {}),
      ...(series ? { series } : {}),
    };
  }

  if (kind === 'flow') {
    const rawNodes = Array.isArray(obj.nodes) ? obj.nodes.slice(0, ARTIFACT_LIMITS.maxNodes) : [];
    const seen = new Set<string>();
    const nodes = rawNodes
      .map((item, idx) => {
        const n = asObj(item);
        if (!n) return null;
        const nid = String(n.id ?? `n${idx + 1}`).trim();
        if (!nid || seen.has(nid)) return null;
        seen.add(nid);
        const rawKind = String(n.kind ?? n.type ?? 'default').toLowerCase();
        const validKinds = ['default', 'input', 'process', 'decision', 'database', 'service', 'output', 'group', 'concept'];
        return {
          id: nid,
          label: String(n.label ?? n.name ?? n.title ?? nid).slice(0, ARTIFACT_LIMITS.maxShortChars),
          kind: validKinds.includes(rawKind) ? rawKind : 'default',
          ...(typeof n.detail === 'string' ? { detail: n.detail.slice(0, ARTIFACT_LIMITS.maxShortChars) } : {}),
          ...(typeof n.group === 'string' ? { group: n.group.slice(0, ARTIFACT_LIMITS.maxShortChars) } : {}),
        };
      })
      .filter(Boolean);

    const links = obj.edges ?? obj.links;
    const rawEdges = Array.isArray(links) ? links.slice(0, ARTIFACT_LIMITS.maxEdges) : [];
    const edgeIds = new Set<string>();
    const edges = rawEdges
      .map((item, idx) => {
        const e = asObj(item);
        if (!e) return null;
        const from = String(e.from ?? e.source ?? '').trim();
        const to = String(e.to ?? e.target ?? '').trim();
        if (!from || !to || !seen.has(from) || !seen.has(to)) return null;
        return {
          id: uniqueId(e.id, `e${idx + 1}`, edgeIds),
          from,
          to,
          ...(typeof e.label === 'string' ? { label: e.label.slice(0, ARTIFACT_LIMITS.maxShortChars) } : {}),
          ...(typeof e.animated === 'boolean' ? { animated: e.animated } : {}),
          ...(typeof e.dashed === 'boolean' ? { dashed: e.dashed } : {}),
        };
      })
      .filter(Boolean);

    const dirRaw = String(obj.direction ?? 'TB').toUpperCase();
    const direction = ['TB', 'LR', 'BT', 'RL'].includes(dirRaw) ? dirRaw : 'TB';
    return { ...base, direction, nodes, edges };
  }

  if (kind === 'flashcards') {
    const rawCards = Array.isArray(obj.cards)
      ? obj.cards
      : Array.isArray(obj.flashcards)
        ? obj.flashcards
        : Array.isArray(obj.items)
          ? obj.items
          : [];
    const usedIds = new Set<string>();
    const cards = rawCards
      .slice(0, ARTIFACT_LIMITS.maxFlashcards)
      .map((item, idx) => {
        const c = asObj(item);
        if (!c) return null;
        const front = String(c.front ?? c.question ?? c.term ?? '').trim();
        const back = String(c.back ?? c.answer ?? c.definition ?? '').trim();
        if (!front || !back) return null;
        return {
          id: uniqueId(c.id, `c${idx + 1}`, usedIds),
          front,
          back,
          ...(typeof c.tag === 'string' ? { tag: c.tag } : {}),
          ...(typeof c.hint === 'string' ? { hint: c.hint } : {}),
        };
      })
      .filter(Boolean);
    return { ...base, cards };
  }

  if (kind === 'quiz') {
    const rawQuestions = Array.isArray(obj.questions) ? obj.questions.slice(0, ARTIFACT_LIMITS.maxQuizQuestions) : [];
    const usedQIds = new Set<string>();
    const optionText = (o: unknown): string => {
      if (typeof o === 'string') return o;
      const oo = asObj(o);
      if (oo) return String(oo.text ?? oo.label ?? oo.value ?? '');
      return String(o ?? '');
    };
    const stripOptionPrefix = (s: string) => s.replace(/^[A-H][).:\-]\s+/i, '').trim();

    const questions = rawQuestions
      .map((item, idx) => {
        const q = asObj(item);
        if (!q) return null;
        const qid = uniqueId(q.id, `q${idx + 1}`, usedQIds);
        const level = String(q.difficulty ?? '').toLowerCase();
        const identity = {
          id: qid,
          ...(['beginner', 'intermediate', 'advanced'].includes(level) ? { difficulty: level } : {}),
        };
        const prompt = String(q.prompt ?? q.question ?? '').trim();
        if (!prompt) return null;
        const explanation = typeof q.explanation === 'string' ? q.explanation : '';
        const rawType = String(q.type ?? q.kind ?? 'mcq').toLowerCase().replace(/-/g, '_');
        const rawAnswer =
          q.answer ??
          q.correctIndex ??
          q.correct_index ??
          q.correctAnswer ??
          q.correct_answer ??
          q.correct ??
          q.rightAnswer;

        if (rawType === 'true_false' || rawType === 'boolean' || rawType === 'tf') {
          const value = String(rawAnswer ?? '').trim().toLowerCase();
          if (!['true', '1', 'yes', 't', 'false', '0', 'no', 'f'].includes(value)) return null;
          const ans = ['true', '1', 'yes', 't'].includes(value);
          return { ...identity, type: 'true_false', prompt, answer: ans, explanation };
        }
        if (rawType === 'fill_blank' || rawType === 'fill_in_the_blank' || rawType === 'fill' || rawType === 'short_answer') {
          const ans = String(rawAnswer ?? '').trim();
          if (!ans) return null;
          return {
            ...identity,
            type: 'fill_blank',
            prompt,
            answer: ans,
            explanation,
            ...(Array.isArray(q.acceptableAnswers)
              ? { acceptableAnswers: q.acceptableAnswers.map(String) }
              : {}),
          };
        }
        if (rawType === 'matching' || Array.isArray(q.pairs)) {
          const pairs = Array.isArray(q.pairs)
            ? q.pairs
                .map((p) => asObj(p))
                .filter((p): p is Record<string, unknown> => {
                  if (!p) return false;
                  const l = p.left ?? p.term ?? p.prompt;
                  const r = p.right ?? p.definition ?? p.match;
                  return Boolean(l && r);
                })
                .map((p) => ({
                  left: String(p.left ?? p.term ?? p.prompt),
                  right: String(p.right ?? p.definition ?? p.match),
                }))
            : [];
          if (pairs.length < 2) return null;
          return { ...identity, type: 'matching', prompt, pairs, explanation };
        }
        const rawOpts = Array.isArray(q.options)
          ? q.options
          : Array.isArray(q.choices)
            ? q.choices
            : [];
        const options = rawOpts.map(optionText).filter(Boolean).slice(0, 8);
        if (options.length < 2) return null;

        const resolveOptionIndex = (val: unknown): number => {
          if (typeof val === 'number' && Number.isInteger(val)) return val;
          if (typeof val === 'string') {
            const trimmed = val.trim();
            if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
            const exact = options.findIndex((o) => o.toLowerCase() === trimmed.toLowerCase());
            if (exact >= 0) return exact;
            const strippedTarget = stripOptionPrefix(trimmed).toLowerCase();
            const strippedMatch = options.findIndex(
              (o) => stripOptionPrefix(o).toLowerCase() === strippedTarget,
            );
            if (strippedMatch >= 0) return strippedMatch;
            const letterMatch = /^([A-H])(?:[).:\-\s]|$)/i.exec(trimmed);
            if (letterMatch) {
              return letterMatch[1].toUpperCase().charCodeAt(0) - 65;
            }
          }
          return -1;
        };

        if (rawType === 'multi_select' || rawType === 'multiple_select' || Array.isArray(rawAnswer)) {
          const rawAns = Array.isArray(rawAnswer) ? rawAnswer : [rawAnswer];
          const indices = rawAns
            .map(resolveOptionIndex)
            .filter((n) => Number.isInteger(n) && n >= 0 && n < options.length);
          if (!indices.length || indices.length !== rawAns.length) return null;
          return { ...identity, type: 'multi_select', prompt, options, answer: [...new Set(indices)], explanation };
        }

        const answerIdx = resolveOptionIndex(rawAnswer);
        if (answerIdx < 0 || answerIdx >= options.length) return null;
        return { ...identity, type: 'mcq', prompt, options, answer: answerIdx, explanation };
      })
      .filter(Boolean);

    const diffRaw = String(obj.difficulty ?? 'intermediate').toLowerCase();
    const difficulty = ['beginner', 'intermediate', 'advanced'].includes(diffRaw) ? diffRaw : 'intermediate';
    return { ...base, difficulty, questions };
  }

  if (kind === 'template') {
    const tkRaw = String(obj.templateKind ?? obj.template_kind ?? obj.type ?? 'document').toLowerCase();
    const validKinds = ['document', 'scorecard', 'checklist', 'kanban', 'matrix', 'roadmap', 'cornell', 'swot'];
    const templateKind = validKinds.includes(tkRaw) ? tkRaw : 'document';
    const rawSections = Array.isArray(obj.sections) ? obj.sections.slice(0, ARTIFACT_LIMITS.maxTemplateSections) : [];
    const usedSecIds = new Set<string>();
    const absorbedItems: unknown[] = [];
    const sections = rawSections
      .map((s, idx) => {
        const sec = asObj(s);
        if (!sec) return null;
        if (Array.isArray(sec.items)) {
          absorbedItems.push(...sec.items);
        }
        const fields = Array.isArray(sec.fields)
          ? sec.fields
              .slice(0, ARTIFACT_LIMITS.maxTemplateFields)
              .map((f) => {
                if (typeof f === 'string') return { label: f, value: '' };
                const fo = asObj(f);
                return fo ? { label: String(fo.label ?? fo.name ?? 'Field'), value: String(fo.value ?? fo.content ?? '') } : null;
              })
              .filter(Boolean)
          : typeof sec.content === 'string'
            ? [{ label: 'Notes', value: sec.content }]
            : [];
        return {
          id: uniqueId(sec.id, `s${idx + 1}`, usedSecIds),
          heading: String(sec.heading ?? sec.title ?? `Section ${idx + 1}`),
          ...(typeof sec.description === 'string' ? { description: sec.description } : {}),
          fields,
        };
      })
      .filter(Boolean);

    const rawItems = (
      Array.isArray(obj.items)
        ? obj.items
        : Array.isArray(obj.tasks)
          ? obj.tasks
          : absorbedItems
    ).slice(0, ARTIFACT_LIMITS.maxTemplateItems);
    const usedItemIds = new Set<string>();
    const items = rawItems
      .map((it, idx) => {
        if (typeof it === 'string') return { id: uniqueId(undefined, `i${idx + 1}`, usedItemIds), text: it, status: 'todo' };
        const io = asObj(it);
        if (!io) return null;
        const stRaw = String(io.status ?? 'todo').toLowerCase();
        const status = ['todo', 'doing', 'done', 'blocked'].includes(stRaw)
          ? stRaw
          : io.done === true || io.checked === true
            ? 'done'
            : 'todo';
        const maxScore = toFiniteNumber(io.maxScore);
        const rawScore = toFiniteNumber(io.score);
        const safeMax = maxScore !== null && maxScore > 0 ? Math.min(100, maxScore) : undefined;
        const safeScore =
          rawScore !== null
            ? Math.max(0, Math.min(safeMax ?? 100, rawScore))
            : undefined;
        const weight = toFiniteNumber(io.weight);
        return {
          id: uniqueId(io.id, `i${idx + 1}`, usedItemIds),
          text: String(io.text ?? io.title ?? io.criterion ?? io.label ?? `Item ${idx + 1}`),
          status,
          ...(typeof io.column === 'string' ? { column: io.column } : {}),
          ...(typeof io.owner === 'string' ? { owner: io.owner } : {}),
          ...(typeof io.due === 'string' ? { due: io.due } : {}),
          ...(weight !== null && weight >= 0 && weight <= 100 ? { weight } : {}),
          ...(safeScore !== undefined ? { score: safeScore } : {}),
          ...(safeMax !== undefined ? { maxScore: safeMax } : {}),
          ...(typeof io.notes === 'string' ? { notes: io.notes } : {}),
          ...(typeof io.tag === 'string' ? { tag: io.tag } : {}),
        };
      })
      .filter(Boolean);

    const columns = Array.isArray(obj.columns)
      ? obj.columns.slice(0, 12).map((c) => String(c ?? '').slice(0, ARTIFACT_LIMITS.maxShortChars))
      : undefined;
    const colCount = columns?.length;
    const rows = Array.isArray(obj.rows)
      ? obj.rows.slice(0, 60).map((r) => {
          const cells = Array.isArray(r) ? r.slice(0, 12).map((c) => String(c ?? '').slice(0, ARTIFACT_LIMITS.maxShortChars)) : [];
          if (colCount && cells.length < colCount) {
            while (cells.length < colCount) cells.push('');
          }
          return cells;
        })
      : undefined;

    return {
      ...base,
      templateKind,
      category: typeof obj.category === 'string' && obj.category.trim() ? obj.category.trim() : 'General',
      sections,
      items,
      ...(columns ? { columns } : {}),
      ...(rows ? { rows } : {}),
    };
  }

  if (kind === 'simulation') {
    const kindFallback =
      typeof obj.kind === 'string' && obj.kind.trim() && obj.kind.trim().toLowerCase() !== 'simulation'
        ? obj.kind
        : undefined;
    const rawSim = String(
      obj.simKind ?? obj.simulation ?? obj.simType ?? obj.type ?? kindFallback ?? 'sorting',
    )
      .toLowerCase()
      .replace(/_/g, '-');
    const params = asObj(obj.params) ? { ...(obj.params as Record<string, unknown>) } : {};
    // Fold top-level parameter keys if the model omitted the `params` wrapper.
    for (const [k, v] of Object.entries(obj)) {
      if (!['schemaVersion', 'kind', 'id', 'title', 'simKind', 'simulation', 'simType', 'type', 'description', 'params'].includes(k)) {
        if (!(k in params)) params[k] = v;
      }
    }
    return { ...base, simKind: rawSim, params };
  }

  return base;
}
