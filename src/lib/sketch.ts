import {
  MAX_IMAGE_BYTES,
  clamp01,
  computeArrowGeometry,
  constrainPoint,
  dataUrlByteLength,
  decimatePoints,
  normalizeRect,
  rectCornerRadius,
  smoothPathD,
  type ColorSwatch,
  type Point,
} from './imageEditor';

export type SketchTool = 'select' | 'pen' | 'text' | 'shape' | 'eraser';
export type SketchShapeKind = 'rect' | 'ellipse' | 'line' | 'arrow';
export type SketchFillMode = 'none' | 'soft' | 'solid';
export type SketchGridMode = 'none' | 'dots' | 'lines';
export type SketchResizeHandle = 'nw' | 'ne' | 'se' | 'sw' | 'start' | 'end';

export interface SketchPenElement {
  id: string;
  kind: 'pen';
  points: Point[];
  color: string;
  strokeWidth: number;
}

export interface SketchSegmentElement {
  id: string;
  kind: 'line' | 'arrow';
  start: Point;
  end: Point;
  color: string;
  strokeWidth: number;
}

export interface SketchBoxElement {
  id: string;
  kind: 'rect' | 'ellipse';
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  strokeWidth: number;
  fillMode: SketchFillMode;
}

export interface SketchTextElement {
  id: string;
  kind: 'text';
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}

export type SketchElement =
  | SketchPenElement
  | SketchSegmentElement
  | SketchBoxElement
  | SketchTextElement;

export interface PixelBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SketchRenderResult {
  dataUrl: string;
  size: number;
  width: number;
  height: number;
  mimeType: string;
}

export const MIN_STROKE_WIDTH = 1;
export const MAX_STROKE_WIDTH = 24;
export const DEFAULT_STROKE_WIDTH = 4;
export const SKETCH_FONT_FAMILY = "'IBM Plex Sans', 'Segoe UI', sans-serif";
export const SKETCH_TEXT_LINE_HEIGHT = 1.25;
export const SKETCH_PAPER_BG = '#ffffff';
export const SKETCH_SOFT_FILL_OPACITY = 0.16;

/** Curated ink palette baked into exported sketch PNG pixels. */
export const SKETCH_PALETTE: ColorSwatch[] = [
  { id: 'black', label: 'Black', hex: '#141518' },
  { id: 'slate', label: 'Slate', hex: '#6b7280' },
  { id: 'brown', label: 'Brown', hex: '#7c2d12' },
  { id: 'red', label: 'Red', hex: '#dc2626' },
  { id: 'orange', label: 'Orange', hex: '#ea580c' },
  { id: 'amber', label: 'Amber', hex: '#f59e0b' },
  { id: 'green', label: 'Green', hex: '#16a34a' },
  { id: 'teal', label: 'Teal', hex: '#0d9488' },
  { id: 'cyan', label: 'Cyan', hex: '#06b6d4' },
  { id: 'blue', label: 'Blue', hex: '#2563eb' },
  { id: 'indigo', label: 'Indigo', hex: '#4f46e5' },
  { id: 'purple', label: 'Purple', hex: '#9333ea' },
  { id: 'pink', label: 'Pink', hex: '#db2777' },
];

export const DEFAULT_SKETCH_COLOR = SKETCH_PALETTE[0].hex;

export {
  clamp01,
  computeArrowGeometry,
  constrainPoint,
  decimatePoints,
  normalizeRect,
  rectCornerRadius,
  smoothPathD,
};

export function makeSketchId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `sk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function clampStrokeWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_STROKE_WIDTH;
  return Math.min(MAX_STROKE_WIDTH, Math.max(MIN_STROKE_WIDTH, Math.round(value * 2) / 2));
}

export function sketchFontSize(strokeWidth: number): number {
  return Math.round(Math.min(48, Math.max(14, 12 + strokeWidth * 1.5)));
}

export function cloneSketchElements(elements: readonly SketchElement[]): SketchElement[] {
  return elements.map((el) => {
    if (el.kind === 'pen') {
      return { ...el, points: el.points.map((pt) => ({ ...pt })) };
    }
    if (el.kind === 'line' || el.kind === 'arrow') {
      return { ...el, start: { ...el.start }, end: { ...el.end } };
    }
    return { ...el };
  });
}

export function nextSketchFilename(existingNames: readonly string[]): string {
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  if (!taken.has('sketch.png')) return 'sketch.png';
  let index = 2;
  while (taken.has(`sketch-${index}.png`)) {
    index += 1;
  }
  return `sketch-${index}.png`;
}

export function estimateTextBounds(
  text: string,
  x: number,
  y: number,
  fontSize: number,
): PixelBounds {
  const lines = text.split('\n');
  const maxChars = lines.reduce((max, line) => Math.max(max, line.length), 1);
  // Conservative average glyph width for IBM Plex Sans so hit-testing and selection stay comfortable.
  const w = Math.max(fontSize * 0.9, maxChars * fontSize * 0.58);
  const h = Math.max(1, lines.length) * fontSize * SKETCH_TEXT_LINE_HEIGHT;
  return { x, y, w, h };
}

export function getElementBounds(
  el: SketchElement,
  width: number,
  height: number,
): PixelBounds {
  switch (el.kind) {
    case 'pen': {
      const pad = Math.max(4, el.strokeWidth / 2 + 2);
      if (el.points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const pt of el.points) {
        const px = pt.x * width;
        const py = pt.y * height;
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
      return {
        x: minX - pad,
        y: minY - pad,
        w: Math.max(pad * 2, maxX - minX + pad * 2),
        h: Math.max(pad * 2, maxY - minY + pad * 2),
      };
    }
    case 'line':
    case 'arrow': {
      const pad = Math.max(5, el.strokeWidth / 2 + 3);
      const x1 = el.start.x * width;
      const y1 = el.start.y * height;
      const x2 = el.end.x * width;
      const y2 = el.end.y * height;
      const minX = Math.min(x1, x2);
      const minY = Math.min(y1, y2);
      const maxX = Math.max(x1, x2);
      const maxY = Math.max(y1, y2);
      return {
        x: minX - pad,
        y: minY - pad,
        w: Math.max(pad * 2, maxX - minX + pad * 2),
        h: Math.max(pad * 2, maxY - minY + pad * 2),
      };
    }
    case 'rect':
    case 'ellipse': {
      const pad = Math.max(2, el.strokeWidth / 2);
      return {
        x: el.x * width - pad,
        y: el.y * height - pad,
        w: el.w * width + pad * 2,
        h: el.h * height + pad * 2,
      };
    }
    case 'text': {
      return estimateTextBounds(el.text, el.x * width, el.y * height, el.fontSize);
    }
  }
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.min(1, Math.max(0, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitTestElement(
  el: SketchElement,
  pointPx: Point,
  width: number,
  height: number,
  tolerancePx = 8,
): boolean {
  const { x: px, y: py } = pointPx;
  switch (el.kind) {
    case 'pen': {
      const threshold = Math.max(tolerancePx, el.strokeWidth / 2 + 4);
      if (el.points.length === 0) return false;
      if (el.points.length === 1) {
        return Math.hypot(px - el.points[0].x * width, py - el.points[0].y * height) <= threshold;
      }
      for (let i = 0; i < el.points.length - 1; i += 1) {
        const a = el.points[i];
        const b = el.points[i + 1];
        if (distToSegment(px, py, a.x * width, a.y * height, b.x * width, b.y * height) <= threshold) {
          return true;
        }
      }
      return false;
    }
    case 'line':
    case 'arrow': {
      const threshold = Math.max(tolerancePx, el.strokeWidth / 2 + 5);
      return (
        distToSegment(
          px,
          py,
          el.start.x * width,
          el.start.y * height,
          el.end.x * width,
          el.end.y * height,
        ) <= threshold
      );
    }
    case 'rect': {
      const x1 = el.x * width;
      const y1 = el.y * height;
      const x2 = x1 + el.w * width;
      const y2 = y1 + el.h * height;
      const tol = Math.max(tolerancePx, el.strokeWidth / 2 + 4);
      if (el.fillMode !== 'none') {
        return px >= x1 - tol && px <= x2 + tol && py >= y1 - tol && py <= y2 + tol;
      }
      const inOuter = px >= x1 - tol && px <= x2 + tol && py >= y1 - tol && py <= y2 + tol;
      const inInner = px > x1 + tol && px < x2 - tol && py > y1 + tol && py < y2 - tol;
      return inOuter && !inInner;
    }
    case 'ellipse': {
      const rx = Math.max(1, (el.w * width) / 2);
      const ry = Math.max(1, (el.h * height) / 2);
      const cx = el.x * width + rx;
      const cy = el.y * height + ry;
      const tol = Math.max(tolerancePx, el.strokeWidth / 2 + 4);
      const outer = Math.pow((px - cx) / (rx + tol), 2) + Math.pow((py - cy) / (ry + tol), 2);
      if (el.fillMode !== 'none') {
        return outer <= 1;
      }
      const innerRx = rx - tol;
      const innerRy = ry - tol;
      if (innerRx <= 0 || innerRy <= 0) {
        return outer <= 1;
      }
      const inner = Math.pow((px - cx) / innerRx, 2) + Math.pow((py - cy) / innerRy, 2);
      return outer <= 1 && inner >= 1;
    }
    case 'text': {
      const bounds = estimateTextBounds(el.text, el.x * width, el.y * height, el.fontSize);
      const pad = 6;
      return (
        px >= bounds.x - pad &&
        px <= bounds.x + bounds.w + pad &&
        py >= bounds.y - pad &&
        py <= bounds.y + bounds.h + pad
      );
    }
  }
}

export function findTopElementAt(
  elements: readonly SketchElement[],
  pointPx: Point,
  width: number,
  height: number,
  tolerancePx = 8,
): SketchElement | null {
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    if (hitTestElement(elements[i], pointPx, width, height, tolerancePx)) {
      return elements[i];
    }
  }
  return null;
}

export function translateElement(el: SketchElement, dx: number, dy: number): SketchElement {
  switch (el.kind) {
    case 'pen': {
      if (el.points.length === 0) return el;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const pt of el.points) {
        if (pt.x < minX) minX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y > maxY) maxY = pt.y;
      }
      const cdx = Math.min(1 - maxX, Math.max(-minX, dx));
      const cdy = Math.min(1 - maxY, Math.max(-minY, dy));
      return {
        ...el,
        points: el.points.map((pt) => ({ x: pt.x + cdx, y: pt.y + cdy })),
      };
    }
    case 'line':
    case 'arrow': {
      const minX = Math.min(el.start.x, el.end.x);
      const minY = Math.min(el.start.y, el.end.y);
      const maxX = Math.max(el.start.x, el.end.x);
      const maxY = Math.max(el.start.y, el.end.y);
      const cdx = Math.min(1 - maxX, Math.max(-minX, dx));
      const cdy = Math.min(1 - maxY, Math.max(-minY, dy));
      return {
        ...el,
        start: { x: el.start.x + cdx, y: el.start.y + cdy },
        end: { x: el.end.x + cdx, y: el.end.y + cdy },
      };
    }
    case 'rect':
    case 'ellipse': {
      return {
        ...el,
        x: Math.min(1 - el.w, Math.max(0, el.x + dx)),
        y: Math.min(1 - el.h, Math.max(0, el.y + dy)),
      };
    }
    case 'text': {
      return {
        ...el,
        x: Math.min(0.96, Math.max(0.01, el.x + dx)),
        y: Math.min(0.94, Math.max(0.01, el.y + dy)),
      };
    }
  }
}

export function resizeElement(
  el: SketchElement,
  handle: SketchResizeHandle,
  point: Point,
  shiftKey: boolean,
  width: number,
  height: number,
): SketchElement {
  const clamped = { x: clamp01(point.x), y: clamp01(point.y) };
  if (el.kind === 'line' || el.kind === 'arrow') {
    if (handle === 'start') {
      const start = shiftKey ? constrainPoint(el.kind, el.end, clamped, true, width, height) : clamped;
      return { ...el, start };
    }
    if (handle === 'end') {
      const end = shiftKey ? constrainPoint(el.kind, el.start, clamped, true, width, height) : clamped;
      return { ...el, end };
    }
    return el;
  }
  if (el.kind === 'rect' || el.kind === 'ellipse') {
    const anchor: Point = {
      x: handle.includes('w') ? el.x + el.w : el.x,
      y: handle.includes('n') ? el.y + el.h : el.y,
    };
    const nextPt = shiftKey ? constrainPoint(el.kind, anchor, clamped, true, width, height) : clamped;
    const rect = normalizeRect(anchor, nextPt);
    return {
      ...el,
      x: rect.x,
      y: rect.y,
      w: Math.max(0.015, rect.w),
      h: Math.max(0.015, rect.h),
    };
  }
  return el;
}

export function applyStyleToElement(
  el: SketchElement,
  patch: { color?: string; strokeWidth?: number; fillMode?: SketchFillMode },
): SketchElement {
  if (el.kind === 'text') {
    return {
      ...el,
      color: patch.color ?? el.color,
      fontSize: patch.strokeWidth !== undefined ? sketchFontSize(patch.strokeWidth) : el.fontSize,
    };
  }
  if (el.kind === 'rect' || el.kind === 'ellipse') {
    return {
      ...el,
      color: patch.color ?? el.color,
      strokeWidth: patch.strokeWidth !== undefined ? clampStrokeWidth(patch.strokeWidth) : el.strokeWidth,
      fillMode: patch.fillMode ?? el.fillMode,
    };
  }
  return {
    ...el,
    color: patch.color ?? el.color,
    strokeWidth: patch.strokeWidth !== undefined ? clampStrokeWidth(patch.strokeWidth) : el.strokeWidth,
  };
}

function drawGridOnCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  scale: number,
  mode: SketchGridMode,
) {
  if (mode === 'none') return;
  const step = 24 * scale;
  ctx.save();
  if (mode === 'dots') {
    ctx.fillStyle = 'rgba(25, 28, 35, 0.14)';
    const r = Math.max(1, 1.1 * scale);
    for (let x = step; x < width; x += step) {
      for (let y = step; y < height; y += step) {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    ctx.strokeStyle = 'rgba(25, 28, 35, 0.08)';
    ctx.lineWidth = Math.max(0.75, 0.8 * scale);
    ctx.beginPath();
    for (let x = step; x < width; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = step; y < height; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawSketchElementOnCanvas(
  ctx: CanvasRenderingContext2D,
  el: SketchElement,
  width: number,
  height: number,
  scale: number,
) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (el.kind) {
    case 'pen': {
      if (el.points.length === 0) break;
      ctx.strokeStyle = el.color;
      ctx.lineWidth = el.strokeWidth * scale;
      ctx.beginPath();
      const pts = el.points;
      if (pts.length === 1) {
        const x = pts[0].x * width;
        const y = pts[0].y * height;
        ctx.moveTo(x, y);
        ctx.lineTo(x + 0.01, y);
      } else if (pts.length === 2) {
        ctx.moveTo(pts[0].x * width, pts[0].y * height);
        ctx.lineTo(pts[1].x * width, pts[1].y * height);
      } else {
        ctx.moveTo(pts[0].x * width, pts[0].y * height);
        for (let i = 1; i < pts.length - 1; i += 1) {
          const currX = pts[i].x * width;
          const currY = pts[i].y * height;
          const nextX = pts[i + 1].x * width;
          const nextY = pts[i + 1].y * height;
          ctx.quadraticCurveTo(currX, currY, (currX + nextX) / 2, (currY + nextY) / 2);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last.x * width, last.y * height);
      }
      ctx.stroke();
      break;
    }
    case 'line':
    case 'arrow': {
      const x1 = el.start.x * width;
      const y1 = el.start.y * height;
      const x2 = el.end.x * width;
      const y2 = el.end.y * height;
      const sw = el.strokeWidth * scale;
      ctx.strokeStyle = el.color;
      ctx.fillStyle = el.color;
      ctx.lineWidth = sw;
      if (el.kind === 'line') {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      } else {
        const arrow = computeArrowGeometry(x1, y1, x2, y2, sw);
        if (!arrow) break;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(arrow.shaftEnd.x, arrow.shaftEnd.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(arrow.tip.x, arrow.tip.y);
        ctx.lineTo(arrow.left.x, arrow.left.y);
        ctx.lineTo(arrow.right.x, arrow.right.y);
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case 'rect':
    case 'ellipse': {
      const sx = el.x * width;
      const sy = el.y * height;
      const sw = el.w * width;
      const sh = el.h * height;
      if (sw < 0.5 || sh < 0.5) break;
      const lineWidth = el.strokeWidth * scale;
      const radius = rectCornerRadius(sw, sh, lineWidth);

      const trace = () => {
        ctx.beginPath();
        if (el.kind === 'rect') {
          if (typeof ctx.roundRect === 'function') {
            ctx.roundRect(sx, sy, sw, sh, radius);
          } else {
            ctx.rect(sx, sy, sw, sh);
          }
        } else {
          ctx.ellipse(sx + sw / 2, sy + sh / 2, sw / 2, sh / 2, 0, 0, Math.PI * 2);
        }
      };

      if (el.fillMode !== 'none') {
        ctx.save();
        ctx.fillStyle = el.color;
        ctx.globalAlpha = el.fillMode === 'solid' ? 1 : SKETCH_SOFT_FILL_OPACITY;
        trace();
        ctx.fill();
        ctx.restore();
      }
      if (el.fillMode !== 'solid') {
        ctx.strokeStyle = el.color;
        ctx.lineWidth = lineWidth;
        trace();
        ctx.stroke();
      }
      break;
    }
    case 'text': {
      const fontSize = el.fontSize * scale;
      const lineHeight = fontSize * SKETCH_TEXT_LINE_HEIGHT;
      const tx = el.x * width;
      const ty = el.y * height;
      ctx.fillStyle = el.color;
      ctx.font = `500 ${fontSize}px ${SKETCH_FONT_FAMILY}`;
      ctx.textBaseline = 'top';
      el.text.split('\n').forEach((line, index) => {
        ctx.fillText(line, tx, ty + index * lineHeight);
      });
      break;
    }
  }

  ctx.restore();
}

/**
 * Render the sketch board verbatim to a crisp white-backed PNG data URL so the
 * model receives the exact image drawn by the user regardless of theme.
 */
export function renderSketchToPng(
  elements: readonly SketchElement[],
  boardWidth: number,
  boardHeight: number,
  options?: { scale?: number; grid?: SketchGridMode; maxBytes?: number },
): SketchRenderResult {
  const safeW = Math.max(320, Math.round(boardWidth || 740));
  const safeH = Math.max(220, Math.round(boardHeight || 440));
  const maxBytes = options?.maxBytes ?? MAX_IMAGE_BYTES;
  const maxDimension = 2048;
  const baseScale = Math.min(options?.scale ?? 2, maxDimension / Math.max(safeW, safeH));
  const scaleCandidates = Array.from(new Set([baseScale, Math.min(baseScale, 1.5), 1])).sort(
    (a, b) => b - a,
  );

  for (const scale of scaleCandidates) {
    const outW = Math.max(1, Math.round(safeW * scale));
    const outH = Math.max(1, Math.round(safeH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas export is unavailable in this environment.');
    }
    ctx.fillStyle = SKETCH_PAPER_BG;
    ctx.fillRect(0, 0, outW, outH);
    if (options?.grid && options.grid !== 'none') {
      drawGridOnCanvas(ctx, outW, outH, scale, options.grid);
    }
    for (const el of elements) {
      drawSketchElementOnCanvas(ctx, el, outW, outH, scale);
    }
    const dataUrl = canvas.toDataURL('image/png');
    const size = dataUrlByteLength(dataUrl);
    if (size <= maxBytes) {
      return { dataUrl, size, width: outW, height: outH, mimeType: 'image/png' };
    }
  }

  throw new Error('Sketch exceeds the 10 MiB attachment limit. Clear some detail and try again.');
}
