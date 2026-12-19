export type DrawTool = 'pencil' | 'highlighter' | 'line' | 'arrow' | 'rect' | 'ellipse';
export type EditorTool = DrawTool | 'crop';
export type CropPresetId = 'free' | 'original' | '1:1' | '4:3' | '16:9' | '3:2' | '9:16';
export type CropHandle = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'new';

export interface Point {
  x: number;
  y: number;
}

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ColorSwatch {
  id: string;
  label: string;
  hex: string;
}

export interface CropPresetOption {
  id: CropPresetId;
  label: string;
  ratio: number | null;
}

export interface BaseShape {
  id: string;
  strokeColor: string | null;
  strokeWidth: number;
}

export interface FreehandShape extends BaseShape {
  kind: 'pencil' | 'highlighter';
  points: Point[];
  opacity: number;
}

export interface SegmentShape extends BaseShape {
  kind: 'line' | 'arrow';
  start: Point;
  end: Point;
}

export interface BoxShape extends BaseShape {
  kind: 'rect' | 'ellipse';
  x: number;
  y: number;
  w: number;
  h: number;
  fillColor: string | null;
  fillOpacity: number;
}

export type EditorShape = FreehandShape | SegmentShape | BoxShape;

export interface ImageEditState {
  crop: CropRect;
  shapes: EditorShape[];
}

export interface ImageEditSnapshot {
  imageUrl: string;
  size: number;
  state?: ImageEditState;
}

export interface ImageEditHistory {
  originalImageUrl: string;
  originalSize: number;
  savedState?: ImageEditState;
  savedHistory: ImageEditSnapshot[];
}

export const FULL_CROP: CropRect = { x: 0, y: 0, w: 1, h: 1 };
export const MIN_CROP_SIZE = 0.04;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const HIGHLIGHTER_OPACITY = 0.38;

export const STROKE_WIDTH_PRESETS = [
  { id: 'thin', label: 'Thin', value: 2.2, dotSize: 5 },
  { id: 'medium', label: 'Medium', value: 4, dotSize: 8 },
  { id: 'thick', label: 'Thick', value: 7, dotSize: 12 },
] as const;

export const HIGHLIGHTER_WIDTH_PRESETS = [
  { id: 'narrow', label: 'Narrow', value: 14, dotSize: 6 },
  { id: 'medium', label: 'Medium', value: 24, dotSize: 9 },
  { id: 'wide', label: 'Wide', value: 38, dotSize: 13 },
] as const;

export const FILL_OPACITY_PRESETS = [
  { id: 'soft', label: 'Tint', value: 0.24 },
  { id: 'medium', label: 'Medium', value: 0.5 },
  { id: 'solid', label: 'Solid', value: 1 },
] as const;

/** Curated annotation ink colors baked into exported image pixels. */
export const INK_PALETTE: ColorSwatch[] = [
  { id: 'crimson', label: 'Red', hex: '#e5484d' },
  { id: 'amber', label: 'Amber', hex: '#f59e0b' },
  { id: 'emerald', label: 'Green', hex: '#16a34a' },
  { id: 'cobalt', label: 'Blue', hex: '#2563eb' },
  { id: 'violet', label: 'Violet', hex: '#7c3aed' },
  { id: 'ink', label: 'Black', hex: '#141518' },
  { id: 'chalk', label: 'White', hex: '#ffffff' },
];

/** Curated translucent marker hues calibrated for both light and dark screenshots. */
export const HIGHLIGHTER_PALETTE: ColorSwatch[] = [
  { id: 'sun', label: 'Yellow', hex: '#facc15' },
  { id: 'mint', label: 'Green', hex: '#4ade80' },
  { id: 'sky', label: 'Blue', hex: '#38bdf8' },
  { id: 'coral', label: 'Pink', hex: '#fb7185' },
  { id: 'iris', label: 'Purple', hex: '#c084fc' },
  { id: 'peach', label: 'Orange', hex: '#fb923c' },
];

export const CROP_PRESETS: CropPresetOption[] = [
  { id: 'free', label: 'Free', ratio: null },
  { id: 'original', label: 'Original', ratio: null },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '3:2', label: '3:2', ratio: 3 / 2 },
  { id: '9:16', label: '9:16', ratio: 9 / 16 },
];

export const DEFAULT_INK_COLOR = INK_PALETTE[0].hex;
export const DEFAULT_FILL_COLOR = INK_PALETTE[0].hex;
export const DEFAULT_HIGHLIGHTER_COLOR = HIGHLIGHTER_PALETTE[0].hex;
export const DEFAULT_STROKE_WIDTH = STROKE_WIDTH_PRESETS[1].value;
export const DEFAULT_HIGHLIGHTER_WIDTH = HIGHLIGHTER_WIDTH_PRESETS[1].value;
export const DEFAULT_FILL_OPACITY = FILL_OPACITY_PRESETS[0].value;

export function emptyEditState(): ImageEditState {
  return { crop: { ...FULL_CROP }, shapes: [] };
}

export function cloneEditState(state: ImageEditState): ImageEditState {
  return {
    crop: { ...state.crop },
    shapes: state.shapes.map(shape =>
      shape.kind === 'pencil' || shape.kind === 'highlighter'
        ? { ...shape, points: shape.points.map(pt => ({ ...pt })) }
        : shape.kind === 'line' || shape.kind === 'arrow'
          ? { ...shape, start: { ...shape.start }, end: { ...shape.end } }
          : { ...shape },
    ),
  };
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function clampCrop(crop: CropRect): CropRect {
  const w = Math.min(1, Math.max(MIN_CROP_SIZE, Number.isFinite(crop.w) ? crop.w : 1));
  const h = Math.min(1, Math.max(MIN_CROP_SIZE, Number.isFinite(crop.h) ? crop.h : 1));
  const x = Math.min(1 - w, Math.max(0, Number.isFinite(crop.x) ? crop.x : 0));
  const y = Math.min(1 - h, Math.max(0, Number.isFinite(crop.y) ? crop.y : 0));
  return { x, y, w, h };
}

export function cropsEqual(a: CropRect, b: CropRect, epsilon = 0.0015): boolean {
  return (
    Math.abs(a.x - b.x) < epsilon &&
    Math.abs(a.y - b.y) < epsilon &&
    Math.abs(a.w - b.w) < epsilon &&
    Math.abs(a.h - b.h) < epsilon
  );
}

export function isFullCrop(crop: CropRect): boolean {
  return cropsEqual(crop, FULL_CROP);
}

export function isEmptyEditState(state: ImageEditState): boolean {
  return isFullCrop(state.crop) && state.shapes.length === 0;
}

export function isSameEditState(a: ImageEditState, b: ImageEditState): boolean {
  if (!cropsEqual(a.crop, b.crop) || a.shapes.length !== b.shapes.length) return false;
  return JSON.stringify(a.shapes) === JSON.stringify(b.shapes);
}

/** Resolve pixel aspect ratio (width / height) for a crop preset. */
export function resolveCropPresetRatio(
  preset: CropPresetId,
  imageWidth: number,
  imageHeight: number,
): number | null {
  if (preset === 'free') return null;
  if (preset === 'original') {
    return imageWidth > 0 && imageHeight > 0 ? imageWidth / imageHeight : null;
  }
  return CROP_PRESETS.find(item => item.id === preset)?.ratio ?? null;
}

/** Compute a centered crop rectangle inside [0,1] matching the requested aspect ratio. */
export function computePresetCrop(
  preset: CropPresetId,
  imageWidth: number,
  imageHeight: number,
  currentCrop: CropRect = FULL_CROP,
): CropRect {
  const ratio = resolveCropPresetRatio(preset, imageWidth, imageHeight);
  if (!ratio || imageWidth <= 0 || imageHeight <= 0) {
    return clampCrop(currentCrop);
  }
  const imgRatio = imageWidth / imageHeight;
  // Convert pixel aspect ratio to normalized [0,1] coordinate ratio (w_norm / h_norm).
  const normRatio = ratio / imgRatio;

  const base = clampCrop(currentCrop);
  const cx = base.x + base.w / 2;
  const cy = base.y + base.h / 2;

  let w = base.w;
  let h = w / normRatio;
  if (h > base.h) {
    h = base.h;
    w = h * normRatio;
  }
  // If current crop is too tiny after aspect clamp, fit to the full image cleanly.
  if (w < MIN_CROP_SIZE || h < MIN_CROP_SIZE) {
    if (normRatio >= 1) {
      w = 1;
      h = 1 / normRatio;
    } else {
      h = 1;
      w = normRatio;
    }
  }
  return clampCrop({ x: cx - w / 2, y: cy - h / 2, w, h });
}

export function moveCropBox(crop: CropRect, dx: number, dy: number): CropRect {
  return clampCrop({
    x: Math.min(1 - crop.w, Math.max(0, crop.x + dx)),
    y: Math.min(1 - crop.h, Math.max(0, crop.y + dy)),
    w: crop.w,
    h: crop.h,
  });
}

export function resizeCropBox(
  startCrop: CropRect,
  handle: Exclude<CropHandle, 'move' | 'new'>,
  dx: number,
  dy: number,
  aspectRatio: number | null,
  imageWidth: number,
  imageHeight: number,
): CropRect {
  let left = startCrop.x;
  let top = startCrop.y;
  let right = startCrop.x + startCrop.w;
  let bottom = startCrop.y + startCrop.h;

  if (handle.includes('w')) left = Math.min(right - MIN_CROP_SIZE, Math.max(0, left + dx));
  if (handle.includes('e')) right = Math.max(left + MIN_CROP_SIZE, Math.min(1, right + dx));
  if (handle.includes('n')) top = Math.min(bottom - MIN_CROP_SIZE, Math.max(0, top + dy));
  if (handle.includes('s')) bottom = Math.max(top + MIN_CROP_SIZE, Math.min(1, bottom + dy));

  let w = right - left;
  let h = bottom - top;

  if (aspectRatio && imageWidth > 0 && imageHeight > 0) {
    const normRatio = aspectRatio / (imageWidth / imageHeight);
    if (handle === 'n' || handle === 's') {
      const cx = (left + right) / 2;
      w = h * normRatio;
      if (w > 1) {
        w = 1;
        h = w / normRatio;
      }
      left = Math.min(1 - w, Math.max(0, cx - w / 2));
      if (handle === 'n') top = bottom - h;
      else bottom = top + h;
    } else if (handle === 'e' || handle === 'w') {
      const cy = (top + bottom) / 2;
      h = w / normRatio;
      if (h > 1) {
        h = 1;
        w = h * normRatio;
      }
      top = Math.min(1 - h, Math.max(0, cy - h / 2));
      if (handle === 'w') left = right - w;
      else right = left + w;
    } else {
      // Corner drag: fit within the corner bounds anchored at the opposite corner.
      const anchorX = handle.includes('w') ? startCrop.x + startCrop.w : startCrop.x;
      const anchorY = handle.includes('n') ? startCrop.y + startCrop.h : startCrop.y;
      const maxW = handle.includes('w') ? anchorX : 1 - anchorX;
      const maxH = handle.includes('n') ? anchorY : 1 - anchorY;
      if (w / h > normRatio) {
        w = h * normRatio;
      } else {
        h = w / normRatio;
      }
      if (w > maxW) {
        w = maxW;
        h = w / normRatio;
      }
      if (h > maxH) {
        h = maxH;
        w = h * normRatio;
      }
      if (w < MIN_CROP_SIZE) {
        w = Math.min(maxW, MIN_CROP_SIZE);
        h = Math.min(maxH, w / normRatio);
      }
      if (h < MIN_CROP_SIZE) {
        h = Math.min(maxH, MIN_CROP_SIZE);
        w = Math.min(maxW, h * normRatio);
      }
      left = handle.includes('w') ? anchorX - w : anchorX;
      top = handle.includes('n') ? anchorY - h : anchorY;
    }
  }

  return clampCrop({ x: left, y: top, w, h });
}

export function normalizeRect(start: Point, end: Point): CropRect {
  const x1 = clamp01(start.x);
  const y1 = clamp01(start.y);
  const x2 = clamp01(end.x);
  const y2 = clamp01(end.y);
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  };
}

/** Shift-key constraints in real image pixel space so angles/squares/circles stay true. */
export function constrainPoint(
  tool: EditorTool,
  start: Point,
  end: Point,
  shiftKey: boolean,
  imageWidth: number,
  imageHeight: number,
): Point {
  const clamped = { x: clamp01(end.x), y: clamp01(end.y) };
  if (!shiftKey || imageWidth <= 0 || imageHeight <= 0) return clamped;

  const dxPx = (clamped.x - start.x) * imageWidth;
  const dyPx = (clamped.y - start.y) * imageHeight;

  if (tool === 'line' || tool === 'arrow') {
    const len = Math.hypot(dxPx, dyPx);
    if (len < 1e-4) return clamped;
    const angle = Math.round(Math.atan2(dyPx, dxPx) / (Math.PI / 4)) * (Math.PI / 4);
    return {
      x: clamp01(start.x + (Math.cos(angle) * len) / imageWidth),
      y: clamp01(start.y + (Math.sin(angle) * len) / imageHeight),
    };
  }

  if (tool === 'rect' || tool === 'ellipse' || tool === 'crop') {
    const maxW = dxPx >= 0 ? (1 - start.x) * imageWidth : start.x * imageWidth;
    const maxH = dyPx >= 0 ? (1 - start.y) * imageHeight : start.y * imageHeight;
    const side = Math.min(Math.max(Math.abs(dxPx), Math.abs(dyPx)), maxW, maxH);
    const sx = dxPx >= 0 ? 1 : -1;
    const sy = dyPx >= 0 ? 1 : -1;
    return {
      x: clamp01(start.x + (sx * side) / imageWidth),
      y: clamp01(start.y + (sy * side) / imageHeight),
    };
  }

  return clamped;
}

export function decimatePoints(points: Point[], next: Point, minDist = 0.0022): Point[] {
  const clamped = { x: clamp01(next.x), y: clamp01(next.y) };
  if (points.length === 0) return [clamped];
  const last = points[points.length - 1];
  if (Math.hypot(clamped.x - last.x, clamped.y - last.y) < minDist) {
    return points;
  }
  return [...points, clamped];
}

/** Fit an aspect ratio cleanly inside a bounding box while preserving proportions. */
export function fitBoxSize(maxWidth: number, maxHeight: number, aspectRatio: number): { width: number; height: number } {
  if (maxWidth <= 0 || maxHeight <= 0 || !Number.isFinite(aspectRatio) || aspectRatio <= 0) {
    return { width: 0, height: 0 };
  }
  let width = maxWidth;
  let height = width / aspectRatio;
  if (height > maxHeight) {
    height = maxHeight;
    width = height * aspectRatio;
  }
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
}

/** Scale visual stroke width to natural image pixels so annotations look balanced across resolutions. */
export function scaledStrokeWidth(baseWidth: number, imageWidth: number, imageHeight: number): number {
  const ref = Math.hypot(Math.max(1, imageWidth), Math.max(1, imageHeight));
  const scale = Math.max(0.6, ref / 1100);
  return Math.max(1.5, baseWidth * scale);
}

/** Build a smooth SVG path string using quadratic midpoint curves. */
export function smoothPathD(points: Point[], width: number, height: number): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const x = points[0].x * width;
    const y = points[0].y * height;
    return `M ${x} ${y} L ${x + 0.01} ${y}`;
  }
  if (points.length === 2) {
    return `M ${points[0].x * width} ${points[0].y * height} L ${points[1].x * width} ${points[1].y * height}`;
  }
  let d = `M ${points[0].x * width} ${points[0].y * height}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const currX = points[i].x * width;
    const currY = points[i].y * height;
    const nextX = points[i + 1].x * width;
    const nextY = points[i + 1].y * height;
    const midX = (currX + nextX) / 2;
    const midY = (currY + nextY) / 2;
    d += ` Q ${currX} ${currY} ${midX} ${midY}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x * width} ${last.y * height}`;
  return d;
}

export interface ArrowGeometry {
  shaftEnd: Point;
  tip: Point;
  left: Point;
  right: Point;
}

export function computeArrowGeometry(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  strokeWidth: number,
): ArrowGeometry | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  if (length < 0.5) return null;

  const angle = Math.atan2(dy, dx);
  const headLength = Math.min(length * 0.55, Math.max(strokeWidth * 3.8, 12));
  const headWidth = headLength * 0.78;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const baseOffset = headLength * 0.78;

  const baseCenterX = x2 - cos * headLength;
  const baseCenterY = y2 - sin * headLength;

  return {
    shaftEnd: {
      x: x2 - cos * baseOffset,
      y: y2 - sin * baseOffset,
    },
    tip: { x: x2, y: y2 },
    left: {
      x: baseCenterX - sin * (headWidth / 2),
      y: baseCenterY + cos * (headWidth / 2),
    },
    right: {
      x: baseCenterX + sin * (headWidth / 2),
      y: baseCenterY - cos * (headWidth / 2),
    },
  };
}

export function dataUrlByteLength(dataUrl: string): number {
  const base64 = dataUrl.split(',')[1] ?? '';
  if (!base64) return 0;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

export function rectCornerRadius(width: number, height: number, strokeWidth: number): number {
  return Math.min(Math.min(width, height) * 0.04, Math.max(2, strokeWidth * 0.75), 6);
}

export function suggestedEditedName(name?: string): string {
  const raw = (name?.trim() || 'image.png').split(/[\\/]/).pop() || 'image.png';
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) {
    return raw.endsWith('-edited') ? raw : `${raw}-edited.png`;
  }
  const stem = raw.slice(0, dot);
  const nextStem = stem.endsWith('-edited') ? stem : `${stem}-edited`;
  return `${nextStem}.png`;
}

export function formatPixelDimensions(crop: CropRect, imageWidth: number, imageHeight: number): string {
  const w = Math.max(1, Math.round(crop.w * imageWidth));
  const h = Math.max(1, Math.round(crop.h * imageHeight));
  return `${w} × ${h} px`;
}

export function applyImageEditSave(
  currentImageUrl: string,
  currentSize: number,
  currentHistory: ImageEditHistory | undefined,
  payload: { imageUrl: string; size: number; editState: ImageEditState; baseImageUrl: string; baseSize: number },
): { imageUrl: string; size: number; imageEdit: ImageEditHistory } {
  const originalImageUrl = currentHistory?.originalImageUrl ?? payload.baseImageUrl;
  const originalSize = currentHistory?.originalSize ?? payload.baseSize;
  const prevHistory = currentHistory?.savedHistory ?? [];
  const snapshot: ImageEditSnapshot = {
    imageUrl: currentImageUrl,
    size: currentSize,
    state: currentHistory?.savedState ? cloneEditState(currentHistory.savedState) : undefined,
  };
  return {
    imageUrl: payload.imageUrl,
    size: payload.size,
    imageEdit: {
      originalImageUrl,
      originalSize,
      savedState: cloneEditState(payload.editState),
      savedHistory: [...prevHistory.slice(-11), snapshot],
    },
  };
}

export function restoreImageEditVersion(
  currentHistory: ImageEditHistory | undefined,
  target: 'previous' | 'original',
): { imageUrl: string; size: number; imageEdit?: ImageEditHistory } | null {
  if (!currentHistory) return null;
  if (target === 'original') {
    return {
      imageUrl: currentHistory.originalImageUrl,
      size: currentHistory.originalSize,
      imageEdit: undefined,
    };
  }
  if (currentHistory.savedHistory.length === 0) return null;
  const nextHistory = currentHistory.savedHistory.slice(0, -1);
  const previous = currentHistory.savedHistory[currentHistory.savedHistory.length - 1];
  const isBackToOriginal = previous.imageUrl === currentHistory.originalImageUrl && nextHistory.length === 0;
  return {
    imageUrl: previous.imageUrl,
    size: previous.size,
    imageEdit: isBackToOriginal
      ? undefined
      : {
          originalImageUrl: currentHistory.originalImageUrl,
          originalSize: currentHistory.originalSize,
          savedState: previous.state ? cloneEditState(previous.state) : undefined,
          savedHistory: nextHistory,
        },
  };
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load this image for editing.'));
    img.src = src;
  });
}

function drawShapeOnCanvas(
  ctx: CanvasRenderingContext2D,
  shape: EditorShape,
  width: number,
  height: number,
) {
  const lineWidth = scaledStrokeWidth(shape.strokeWidth, width, height);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (shape.kind) {
    case 'pencil':
    case 'highlighter': {
      if (!shape.strokeColor || shape.points.length === 0) {
        ctx.restore();
        return;
      }
      ctx.strokeStyle = shape.strokeColor;
      ctx.lineWidth = lineWidth;
      ctx.globalAlpha = shape.opacity;
      ctx.beginPath();
      const pts = shape.points;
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
      ctx.restore();
      return;
    }
    case 'line':
    case 'arrow': {
      if (!shape.strokeColor) {
        ctx.restore();
        return;
      }
      const x1 = shape.start.x * width;
      const y1 = shape.start.y * height;
      const x2 = shape.end.x * width;
      const y2 = shape.end.y * height;
      ctx.strokeStyle = shape.strokeColor;
      ctx.fillStyle = shape.strokeColor;
      ctx.lineWidth = lineWidth;
      if (shape.kind === 'line') {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      } else {
        const arrow = computeArrowGeometry(x1, y1, x2, y2, lineWidth);
        if (!arrow) {
          ctx.restore();
          return;
        }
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
      ctx.restore();
      return;
    }
    case 'rect':
    case 'ellipse': {
      const sx = shape.x * width;
      const sy = shape.y * height;
      const sw = shape.w * width;
      const sh = shape.h * height;
      if (sw < 0.5 || sh < 0.5) {
        ctx.restore();
        return;
      }

      if (shape.fillColor && shape.fillOpacity > 0) {
        ctx.save();
        ctx.globalAlpha = shape.fillOpacity;
        ctx.fillStyle = shape.fillColor;
        if (shape.kind === 'rect') {
          const radius = rectCornerRadius(sw, sh, lineWidth);
          ctx.beginPath();
          if (typeof ctx.roundRect === 'function') {
            ctx.roundRect(sx, sy, sw, sh, radius);
          } else {
            ctx.rect(sx, sy, sw, sh);
          }
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.ellipse(sx + sw / 2, sy + sh / 2, sw / 2, sh / 2, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      if (shape.strokeColor) {
        ctx.strokeStyle = shape.strokeColor;
        ctx.lineWidth = lineWidth;
        if (shape.kind === 'rect') {
          const radius = rectCornerRadius(sw, sh, lineWidth);
          ctx.beginPath();
          if (typeof ctx.roundRect === 'function') {
            ctx.roundRect(sx, sy, sw, sh, radius);
          } else {
            ctx.rect(sx, sy, sw, sh);
          }
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.ellipse(sx + sw / 2, sy + sh / 2, sw / 2, sh / 2, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.restore();
      return;
    }
  }
}

export interface RenderedImageResult {
  dataUrl: string;
  size: number;
  width: number;
  height: number;
  mimeType: string;
}

/** Composite the base image, shapes, and active crop into a crisp data URL. */
export async function renderEditedImageToDataUrl(
  baseImageSrc: string,
  state: ImageEditState,
  options?: { maxBytes?: number },
): Promise<RenderedImageResult> {
  const img = await loadImageElement(baseImageSrc);
  const fullWidth = img.naturalWidth || img.width;
  const fullHeight = img.naturalHeight || img.height;
  if (fullWidth <= 0 || fullHeight <= 0) {
    throw new Error('Could not determine image dimensions.');
  }

  const crop = clampCrop(state.crop);
  const cropX = Math.round(crop.x * fullWidth);
  const cropY = Math.round(crop.y * fullHeight);
  const cropW = Math.max(1, Math.min(fullWidth - cropX, Math.round(crop.w * fullWidth)));
  const cropH = Math.max(1, Math.min(fullHeight - cropY, Math.round(crop.h * fullHeight)));

  const canvas = document.createElement('canvas');
  canvas.width = cropW;
  canvas.height = cropH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas export is unavailable in this environment.');
  }

  ctx.drawImage(img, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
  ctx.save();
  ctx.translate(-cropX, -cropY);
  for (const shape of state.shapes) {
    drawShapeOnCanvas(ctx, shape, fullWidth, fullHeight);
  }
  ctx.restore();

  const maxBytes = options?.maxBytes ?? MAX_IMAGE_BYTES;
  let mimeType = 'image/png';
  let dataUrl: string;
  try {
    dataUrl = canvas.toDataURL('image/png');
  } catch {
    throw new Error('This image cannot be exported because its source blocks canvas editing.');
  }
  let size = dataUrlByteLength(dataUrl);

  if (size > maxBytes) {
    // Try JPEG compression fallback for large photographs before failing.
    const jpegCanvas = document.createElement('canvas');
    jpegCanvas.width = cropW;
    jpegCanvas.height = cropH;
    const jctx = jpegCanvas.getContext('2d');
    if (jctx) {
      jctx.fillStyle = '#ffffff';
      jctx.fillRect(0, 0, cropW, cropH);
      jctx.drawImage(canvas, 0, 0);
      for (const quality of [0.92, 0.84, 0.72]) {
        const candidate = jpegCanvas.toDataURL('image/jpeg', quality);
        const candidateSize = dataUrlByteLength(candidate);
        dataUrl = candidate;
        size = candidateSize;
        mimeType = 'image/jpeg';
        if (size <= maxBytes) break;
      }
    }
  }

  if (size > maxBytes) {
    throw new Error('Edited image exceeds the 10 MiB attachment limit. Try cropping a smaller area.');
  }

  return { dataUrl, size, width: cropW, height: cropH, mimeType };
}
