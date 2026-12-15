// Local-first export utilities for Knowledge Work artifacts:
// Markdown, CSV, JSON, SVG, and WebKitGTK-safe PNG export.

import { save } from '@tauri-apps/plugin-dialog';
import { api, nativeAvailable } from '../../lib/api';
import type { ChartArtifact, KnowledgeArtifactSpec, TemplateArtifact } from './schema';

function csvEscape(cell: unknown): string {
  const s = cell === null || cell === undefined ? '' : String(cell);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function chartToCsv(chart: ChartArtifact): string {
  const rows: string[][] = [];
  if (chart.categories && chart.categories.length > 0) {
    rows.push([chart.xLabel || 'Category', ...chart.series.map((s) => s.name)]);
    for (let i = 0; i < chart.categories.length; i++) {
      rows.push([
        chart.categories[i],
        ...chart.series.map((s) => {
          const val = s.data[i];
          if (val === null || val === undefined) return '';
          if (typeof val === 'number') return String(val);
          if (Array.isArray(val)) return val.join(';');
          return String(val.value);
        }),
      ]);
    }
  } else {
    rows.push(['Series', 'Name', 'Value']);
    for (const series of chart.series) {
      series.data.forEach((d, idx) => {
        if (typeof d === 'number' || d === null) {
          rows.push([series.name, String(idx + 1), d === null ? '' : String(d)]);
        } else if (Array.isArray(d)) {
          rows.push([series.name, String(d[0] ?? idx + 1), d.slice(1).join(';')]);
        } else {
          rows.push([series.name, d.name, Array.isArray(d.value) ? d.value.join(';') : String(d.value)]);
        }
      });
    }
  }
  return rows.map((row) => row.map(csvEscape).join(',')).join('\n');
}

export function templateToMarkdown(tpl: TemplateArtifact): string {
  const lines: string[] = [`# ${tpl.title}`, ''];
  if (tpl.summary) {
    lines.push(tpl.summary, '');
  }
  for (const section of tpl.sections) {
    lines.push(`## ${section.heading}`, '');
    if (section.description) lines.push(section.description, '');
    for (const field of section.fields) {
      lines.push(`- **${field.label}:** ${field.value || '_TBD_'}`);
    }
    lines.push('');
  }
  if (tpl.columns && tpl.columns.length > 0 && tpl.rows && tpl.rows.length > 0) {
    const mdCell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
    lines.push(`| ${tpl.columns.map(mdCell).join(' | ')} |`);
    lines.push(`| ${tpl.columns.map(() => '---').join(' | ')} |`);
    for (const row of tpl.rows) {
      lines.push(`| ${row.map(mdCell).join(' | ')} |`);
    }
    lines.push('');
  }
  if (tpl.items.length > 0) {
    lines.push('## Items', '');
    for (const item of tpl.items) {
      const box = item.status === 'done' ? '[x]' : '[ ]';
      const score =
        item.score !== undefined && item.maxScore !== undefined
          ? ` (${item.score}/${item.maxScore})`
          : '';
      const meta = [item.status === 'doing' ? 'In progress' : item.status === 'blocked' ? 'Blocked' : '', item.column, item.owner, item.due, item.tag, item.weight == null ? '' : `Weight ${item.weight}`].filter(Boolean).join(' · ');
      lines.push(`- ${box} ${item.text}${score}${meta ? ` — ${meta}` : ''}${item.notes ? `\n  - ${item.notes}` : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim() + '\n';
}

export function artifactToJson(artifact: KnowledgeArtifactSpec): string {
  return JSON.stringify(artifact, null, 2);
}

/**
 * Trigger a local file save using Tauri's native Save dialog when inside the
 * desktop app, falling back cleanly to a browser Blob download otherwise.
 */
export async function saveExportText(
  suggestedName: string,
  content: string,
  mimeType: string,
  extension: string,
): Promise<boolean> {
  if (nativeAvailable) {
    const path = await save({
      defaultPath: suggestedName,
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (!path) return false;
    await api.saveArtifactCopy(path, content, mimeType);
    return true;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

export async function saveExportDataUrl(
  suggestedName: string,
  dataUrl: string,
  mimeType = 'image/png',
  extension = 'png',
): Promise<boolean> {
  if (nativeAvailable) {
    const path = await save({
      defaultPath: suggestedName,
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (!path) return false;
    await api.saveArtifactCopy(path, dataUrl, mimeType);
    return true;
  }
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = suggestedName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}

function parseSvgAttrSize(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith('%')) return null;
  const val = Number.parseFloat(trimmed);
  return Number.isFinite(val) && val > 0 ? val : null;
}

/**
 * WebKitGTK-safe SVG-to-PNG rasterizer.
 * Uses UTF-8 data URI encoding (avoids cross-origin blob tainting) and renders
 * at 2x DPI onto an offscreen canvas with an explicit background color.
 */
export async function svgStringToPngDataUrl(
  svgMarkup: string,
  backgroundColor = '#fcfcf8',
  scale = 2,
): Promise<string> {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgMarkup, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') {
    throw new Error('Could not parse SVG for PNG export.');
  }
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

  const viewBox = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  const vbWidth = viewBox && viewBox.length === 4 && Number.isFinite(viewBox[2]) && viewBox[2] > 0 ? viewBox[2] : null;
  const vbHeight = viewBox && viewBox.length === 4 && Number.isFinite(viewBox[3]) && viewBox[3] > 0 ? viewBox[3] : null;
  const attrWidth = parseSvgAttrSize(svg.getAttribute('width'));
  const attrHeight = parseSvgAttrSize(svg.getAttribute('height'));
  const width = attrWidth ?? vbWidth ?? 800;
  const height = attrHeight ?? vbHeight ?? 500;

  const safeW = Math.max(120, Math.min(4096, Math.ceil(width)));
  const safeH = Math.max(120, Math.min(4096, Math.ceil(height)));
  svg.setAttribute('width', String(safeW));
  svg.setAttribute('height', String(safeH));

  const serialized = new XMLSerializer().serializeToString(svg);
  const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`;

  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('PNG export failed while rasterizing SVG.'));
    img.src = dataUri;
  });

  const canvas = document.createElement('canvas');
  canvas.width = safeW * scale;
  canvas.height = safeH * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');
  ctx.fillStyle = backgroundColor;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(image, 0, 0, safeW, safeH);
  return canvas.toDataURL('image/png');
}
