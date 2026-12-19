import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowUpRight,
  Ban,
  Check,
  ChevronDown,
  Circle,
  Crop,
  Highlighter,
  History,
  Minus,
  Pencil,
  Plus,
  Redo2,
  RotateCcw,
  Square,
  Trash2,
  Undo2,
} from 'lucide-react';
import {
  CROP_PRESETS,
  DEFAULT_FILL_COLOR,
  DEFAULT_FILL_OPACITY,
  DEFAULT_HIGHLIGHTER_COLOR,
  DEFAULT_HIGHLIGHTER_WIDTH,
  DEFAULT_INK_COLOR,
  DEFAULT_STROKE_WIDTH,
  FILL_OPACITY_PRESETS,
  FULL_CROP,
  HIGHLIGHTER_OPACITY,
  HIGHLIGHTER_PALETTE,
  HIGHLIGHTER_WIDTH_PRESETS,
  INK_PALETTE,
  MIN_CROP_SIZE,
  STROKE_WIDTH_PRESETS,
  clamp01,
  clampCrop,
  cloneEditState,
  computeArrowGeometry,
  computePresetCrop,
  constrainPoint,
  cropsEqual,
  decimatePoints,
  emptyEditState,
  fitBoxSize,
  formatPixelDimensions,
  isEmptyEditState,
  isFullCrop,
  moveCropBox,
  normalizeRect,
  rectCornerRadius,
  renderEditedImageToDataUrl,
  resizeCropBox,
  resolveCropPresetRatio,
  scaledStrokeWidth,
  smoothPathD,
  type CropHandle,
  type CropPresetId,
  type CropRect,
  type DrawTool,
  type EditorShape,
  type EditorTool,
  type ImageEditHistory,
  type ImageEditState,
  type Point,
} from '../lib/imageEditor';
import './ImageEditor.css';

export interface ImageEditorSavePayload {
  imageUrl: string;
  size: number;
  width: number;
  height: number;
  mimeType: string;
  editState: ImageEditState;
  baseImageUrl: string;
  baseSize: number;
}

export interface ImageEditorProps {
  src: string;
  alt: string;
  editHistory?: ImageEditHistory;
  saveLabel: string;
  onSave: (payload: ImageEditorSavePayload) => void;
  onRestoreVersion?: (target: 'previous' | 'original') => void;
  onCancel: () => void;
}

type OpenPopover = 'crop' | 'restore' | 'border' | 'fill' | null;

interface DrawGesture {
  mode: 'draw';
  pointerId: number;
  tool: DrawTool;
  start: Point;
  shapeId: string;
}

interface CropGesture {
  mode: 'crop';
  pointerId: number;
  handle: CropHandle;
  startPoint: Point;
  startCrop: CropRect;
}

type ActiveGesture = DrawGesture | CropGesture | null;

const DRAW_TOOLS: ReadonlyArray<{ id: DrawTool; label: string; shortcut: string; Icon: typeof Pencil }> = [
  { id: 'pencil', label: 'Pencil', shortcut: 'P', Icon: Pencil },
  { id: 'highlighter', label: 'Highlight', shortcut: 'H', Icon: Highlighter },
  { id: 'line', label: 'Line', shortcut: 'L', Icon: Minus },
  { id: 'arrow', label: 'Arrow', shortcut: 'A', Icon: ArrowUpRight },
  { id: 'rect', label: 'Square', shortcut: 'R', Icon: Square },
  { id: 'ellipse', label: 'Circle', shortcut: 'O', Icon: Circle },
];

const CROP_HANDLES: ReadonlyArray<Exclude<CropHandle, 'move' | 'new'>> = [
  'nw',
  'n',
  'ne',
  'e',
  'se',
  's',
  'sw',
  'w',
];

const FALLBACK_IMAGE_SIZE = { width: 800, height: 600 };
const FALLBACK_VIEWPORT_SIZE = { width: 960, height: 560 };
const MAX_UNDO_STEPS = 60;

function makeShapeId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `shape-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function renderSvgShape(shape: EditorShape, width: number, height: number) {
  const strokeWidth = scaledStrokeWidth(shape.strokeWidth, width, height);

  switch (shape.kind) {
    case 'pencil':
    case 'highlighter': {
      if (!shape.strokeColor || shape.points.length === 0) return null;
      return (
        <path
          key={shape.id}
          d={smoothPathD(shape.points, width, height)}
          fill="none"
          stroke={shape.strokeColor}
          strokeOpacity={shape.opacity}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    }
    case 'line': {
      if (!shape.strokeColor) return null;
      return (
        <line
          key={shape.id}
          x1={shape.start.x * width}
          y1={shape.start.y * height}
          x2={shape.end.x * width}
          y2={shape.end.y * height}
          stroke={shape.strokeColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
        />
      );
    }
    case 'arrow': {
      if (!shape.strokeColor) return null;
      const x1 = shape.start.x * width;
      const y1 = shape.start.y * height;
      const x2 = shape.end.x * width;
      const y2 = shape.end.y * height;
      const arrow = computeArrowGeometry(x1, y1, x2, y2, strokeWidth);
      if (!arrow) return null;
      const headPoints = `${arrow.tip.x},${arrow.tip.y} ${arrow.left.x},${arrow.left.y} ${arrow.right.x},${arrow.right.y}`;
      return (
        <g key={shape.id}>
          <line
            x1={x1}
            y1={y1}
            x2={arrow.shaftEnd.x}
            y2={arrow.shaftEnd.y}
            stroke={shape.strokeColor}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
          />
          <polygon points={headPoints} fill={shape.strokeColor} strokeLinejoin="round" />
        </g>
      );
    }
    case 'rect': {
      const sx = shape.x * width;
      const sy = shape.y * height;
      const sw = shape.w * width;
      const sh = shape.h * height;
      if (sw < 0.5 || sh < 0.5) return null;
      const r = rectCornerRadius(sw, sh, strokeWidth);
      return (
        <rect
          key={shape.id}
          x={sx}
          y={sy}
          width={sw}
          height={sh}
          rx={r}
          ry={r}
          fill={shape.fillColor ?? 'none'}
          fillOpacity={shape.fillColor ? shape.fillOpacity : undefined}
          stroke={shape.strokeColor ?? 'none'}
          strokeWidth={shape.strokeColor ? strokeWidth : 0}
          strokeLinejoin="round"
        />
      );
    }
    case 'ellipse': {
      const sx = shape.x * width;
      const sy = shape.y * height;
      const sw = shape.w * width;
      const sh = shape.h * height;
      if (sw < 0.5 || sh < 0.5) return null;
      return (
        <ellipse
          key={shape.id}
          cx={sx + sw / 2}
          cy={sy + sh / 2}
          rx={sw / 2}
          ry={sh / 2}
          fill={shape.fillColor ?? 'none'}
          fillOpacity={shape.fillColor ? shape.fillOpacity : undefined}
          stroke={shape.strokeColor ?? 'none'}
          strokeWidth={shape.strokeColor ? strokeWidth : 0}
        />
      );
    }
  }
}

export function ImageEditor({
  src,
  alt,
  editHistory,
  saveLabel,
  onSave,
  onRestoreVersion,
  onCancel,
}: ImageEditorProps) {
  const baseImageUrl = editHistory?.originalImageUrl ?? src;
  const baseSize = editHistory?.originalSize ?? 0;
  const initialState = useMemo(
    () => (editHistory?.savedState ? cloneEditState(editHistory.savedState) : emptyEditState()),
    [editHistory?.savedState],
  );

  const shellRef = useRef<HTMLDivElement>(null);
  const topbarRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<ActiveGesture>(null);

  const [tool, setTool] = useState<EditorTool>('pencil');
  const [lastDrawTool, setLastDrawTool] = useState<DrawTool>('pencil');
  const [openPopover, setOpenPopover] = useState<OpenPopover>(null);

  const [present, setPresent] = useState<ImageEditState>(() => initialState);
  const [past, setPast] = useState<ImageEditState[]>([]);
  const [future, setFuture] = useState<ImageEditState[]>([]);
  const [draftShape, setDraftShape] = useState<EditorShape | null>(null);
  const draftShapeRef = useRef<EditorShape | null>(null);
  draftShapeRef.current = draftShape;
  const presentRef = useRef<ImageEditState>(present);
  presentRef.current = present;
  const pastRef = useRef<ImageEditState[]>(past);
  pastRef.current = past;
  const futureRef = useRef<ImageEditState[]>(future);
  futureRef.current = future;

  const [cropPreset, setCropPreset] = useState<CropPresetId>('free');
  const [pendingCrop, setPendingCrop] = useState<CropRect>(() => ({ ...initialState.crop }));

  const [strokeColor, setStrokeColor] = useState<string>(DEFAULT_INK_COLOR);
  const [strokeWidth, setStrokeWidth] = useState<number>(DEFAULT_STROKE_WIDTH);
  const [highlighterColor, setHighlighterColor] = useState<string>(DEFAULT_HIGHLIGHTER_COLOR);
  const [highlighterWidth, setHighlighterWidth] = useState<number>(DEFAULT_HIGHLIGHTER_WIDTH);

  const [borderEnabled, setBorderEnabled] = useState<boolean>(true);
  const [borderColor, setBorderColor] = useState<string>(DEFAULT_INK_COLOR);
  const [fillEnabled, setFillEnabled] = useState<boolean>(false);
  const [fillColor, setFillColor] = useState<string>(DEFAULT_FILL_COLOR);
  const [fillOpacity, setFillOpacity] = useState<number>(DEFAULT_FILL_OPACITY);

  const [imageSize, setImageSize] = useState<{ width: number; height: number }>(FALLBACK_IMAGE_SIZE);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(FALLBACK_VIEWPORT_SIZE);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const hasPreviousSaved = Boolean(onRestoreVersion && (editHistory?.savedHistory.length ?? 0) > 0);
  const hasOriginalSaved = Boolean(onRestoreVersion && editHistory && editHistory.originalImageUrl !== src);

  // Measure the available stage space so the image frame always keeps exact aspect ratio.
  useLayoutEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const update = () => {
      const w = node.clientWidth || FALLBACK_VIEWPORT_SIZE.width;
      const h = node.clientHeight || FALLBACK_VIEWPORT_SIZE.height;
      setViewportSize({ width: w, height: h });
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Close open popovers when clicking outside them.
  useEffect(() => {
    if (!openPopover) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (topbarRef.current?.contains(target) || dockRef.current?.contains(target)) return;
      setOpenPopover(null);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [openPopover]);

  // Move focus inside the editor when it mounts so keyboard shortcuts work immediately.
  useEffect(() => {
    shellRef.current?.focus({ preventScroll: true });
  }, []);

  const commitState = useCallback((next: ImageEditState) => {
    const current = presentRef.current;
    setPast(prev => [...prev.slice(-(MAX_UNDO_STEPS - 1)), cloneEditState(current)]);
    setFuture([]);
    setPresent(cloneEditState(next));
    setError('');
  }, []);

  const handleUndo = useCallback(() => {
    const prevPast = pastRef.current;
    if (prevPast.length === 0) return;
    const previous = prevPast[prevPast.length - 1];
    const current = presentRef.current;
    setPast(prevPast.slice(0, -1));
    setFuture(prevFuture => [cloneEditState(current), ...prevFuture]);
    setPresent(cloneEditState(previous));
    setPendingCrop({ ...previous.crop });
  }, []);

  const handleRedo = useCallback(() => {
    const prevFuture = futureRef.current;
    if (prevFuture.length === 0) return;
    const next = prevFuture[0];
    const current = presentRef.current;
    setFuture(prevFuture.slice(1));
    setPast(prevPast => [...prevPast.slice(-(MAX_UNDO_STEPS - 1)), cloneEditState(current)]);
    setPresent(cloneEditState(next));
    setPendingCrop({ ...next.crop });
  }, []);

  const selectDrawTool = useCallback((nextTool: DrawTool) => {
    setTool(nextTool);
    setLastDrawTool(nextTool);
    setOpenPopover(null);
  }, []);

  const enterCropMode = useCallback((preset?: CropPresetId) => {
    setTool('crop');
    if (preset) {
      setCropPreset(preset);
      const nextCrop = preset === 'free'
        ? { ...present.crop }
        : computePresetCrop(preset, imageSize.width, imageSize.height, present.crop);
      setPendingCrop(nextCrop);
    } else {
      setPendingCrop({ ...present.crop });
    }
    setOpenPopover(null);
  }, [imageSize.height, imageSize.width, present.crop]);

  const applyCrop = useCallback(() => {
    const normalized = clampCrop(pendingCrop);
    if (!cropsEqual(normalized, present.crop)) {
      commitState({ ...present, crop: normalized });
    }
    setPendingCrop(normalized);
    setTool(lastDrawTool);
    setOpenPopover(null);
  }, [commitState, lastDrawTool, pendingCrop, present]);

  const resetCrop = useCallback(() => {
    setCropPreset('free');
    setPendingCrop({ ...FULL_CROP });
    if (!isFullCrop(present.crop)) {
      commitState({ ...present, crop: { ...FULL_CROP } });
    }
    setOpenPopover(null);
  }, [commitState, present]);

  const clearCurrentEdits = useCallback(() => {
    if (isEmptyEditState(present)) return;
    commitState(emptyEditState());
    setPendingCrop({ ...FULL_CROP });
    setCropPreset('free');
    setOpenPopover(null);
  }, [commitState, present]);

  const handleCancelCrop = useCallback(() => {
    setPendingCrop({ ...present.crop });
    setTool(lastDrawTool);
    setOpenPopover(null);
  }, [lastDrawTool, present.crop]);

  const toggleBorderEnabled = useCallback((next: boolean) => {
    setBorderEnabled(next);
    if (!next && !fillEnabled) {
      setFillEnabled(true);
    }
  }, [fillEnabled]);

  const toggleFillEnabled = useCallback((next: boolean) => {
    setFillEnabled(next);
    if (!next && !borderEnabled) {
      setBorderEnabled(true);
    }
  }, [borderEnabled]);

  const activeCrop = tool === 'crop' ? FULL_CROP : present.crop;
  const displayAspect =
    tool === 'crop'
      ? imageSize.width / Math.max(1, imageSize.height)
      : (present.crop.w * imageSize.width) / Math.max(1, present.crop.h * imageSize.height);
  const frameSize = fitBoxSize(
    Math.max(160, viewportSize.width - 16),
    Math.max(120, viewportSize.height - 16),
    displayAspect,
  );

  const clientToImagePoint = useCallback((clientX: number, clientY: number): Point | null => {
    const frame = frameRef.current;
    if (!frame) return null;
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const relX = clamp01((clientX - rect.left) / rect.width);
    const relY = clamp01((clientY - rect.top) / rect.height);
    if (tool === 'crop') {
      return { x: relX, y: relY };
    }
    return {
      x: clamp01(present.crop.x + relX * present.crop.w),
      y: clamp01(present.crop.y + relY * present.crop.h),
    };
  }, [present.crop.h, present.crop.w, present.crop.x, present.crop.y, tool]);

  const beginDrawGesture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, activeTool: DrawTool) => {
      const point = clientToImagePoint(event.clientX, event.clientY);
      if (!point) return;
      const shapeId = makeShapeId();
      gestureRef.current = {
        mode: 'draw',
        pointerId: event.pointerId,
        tool: activeTool,
        start: point,
        shapeId,
      };
      try {
        frameRef.current?.setPointerCapture?.(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not support capture.
      }

      if (activeTool === 'pencil') {
        const shape: EditorShape = {
          id: shapeId,
          kind: 'pencil',
          points: [point],
          strokeColor,
          strokeWidth,
          opacity: 1,
        };
        draftShapeRef.current = shape;
        setDraftShape(shape);
      } else if (activeTool === 'highlighter') {
        const shape: EditorShape = {
          id: shapeId,
          kind: 'highlighter',
          points: [point],
          strokeColor: highlighterColor,
          strokeWidth: highlighterWidth,
          opacity: HIGHLIGHTER_OPACITY,
        };
        draftShapeRef.current = shape;
        setDraftShape(shape);
      } else if (activeTool === 'line' || activeTool === 'arrow') {
        const shape: EditorShape = {
          id: shapeId,
          kind: activeTool,
          start: point,
          end: point,
          strokeColor,
          strokeWidth,
        };
        draftShapeRef.current = shape;
        setDraftShape(shape);
      } else {
        const shape: EditorShape = {
          id: shapeId,
          kind: activeTool,
          x: point.x,
          y: point.y,
          w: 0,
          h: 0,
          strokeColor: borderEnabled ? borderColor : null,
          strokeWidth,
          fillColor: fillEnabled ? fillColor : null,
          fillOpacity,
        };
        draftShapeRef.current = shape;
        setDraftShape(shape);
      }
    },
    [
      borderColor,
      borderEnabled,
      clientToImagePoint,
      fillColor,
      fillEnabled,
      fillOpacity,
      highlighterColor,
      highlighterWidth,
      strokeColor,
      strokeWidth,
    ],
  );

  const beginCropGesture = useCallback(
    (event: ReactPointerEvent<HTMLElement>, handle: CropHandle) => {
      event.stopPropagation();
      event.preventDefault();
      if (event.button !== 0) return;
      const point = clientToImagePoint(event.clientX, event.clientY);
      if (!point) return;
      setOpenPopover(null);
      gestureRef.current = {
        mode: 'crop',
        pointerId: event.pointerId,
        handle,
        startPoint: point,
        startCrop: handle === 'new' ? { x: point.x, y: point.y, w: MIN_CROP_SIZE, h: MIN_CROP_SIZE } : { ...pendingCrop },
      };
      try {
        frameRef.current?.setPointerCapture?.(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not support capture.
      }
    },
    [clientToImagePoint, pendingCrop],
  );

  const handleFramePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    setOpenPopover(null);
    if (tool === 'crop') {
      beginCropGesture(event, 'new');
      return;
    }
    event.preventDefault();
    beginDrawGesture(event, tool);
  };

  const handleFramePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const rawPoint = clientToImagePoint(event.clientX, event.clientY);
    if (!rawPoint) return;

    if (gesture.mode === 'crop') {
      const dx = rawPoint.x - gesture.startPoint.x;
      const dy = rawPoint.y - gesture.startPoint.y;
      const presetRatio = resolveCropPresetRatio(cropPreset, imageSize.width, imageSize.height);
      const effectiveRatio = presetRatio ?? (event.shiftKey ? 1 : null);

      if (gesture.handle === 'move') {
        setPendingCrop(moveCropBox(gesture.startCrop, dx, dy));
      } else if (gesture.handle === 'new') {
        const end = effectiveRatio
          ? (() => {
              const normRatio = effectiveRatio / (imageSize.width / Math.max(1, imageSize.height));
              const rawW = Math.abs(rawPoint.x - gesture.startPoint.x);
              const rawH = Math.abs(rawPoint.y - gesture.startPoint.y);
              let w = rawW;
              let h = w / normRatio;
              if (h > rawH) {
                h = rawH;
                w = h * normRatio;
              }
              const sx = rawPoint.x >= gesture.startPoint.x ? 1 : -1;
              const sy = rawPoint.y >= gesture.startPoint.y ? 1 : -1;
              return {
                x: clamp01(gesture.startPoint.x + sx * w),
                y: clamp01(gesture.startPoint.y + sy * h),
              };
            })()
          : rawPoint;
        const rect = normalizeRect(gesture.startPoint, end);
        if (rect.w >= MIN_CROP_SIZE && rect.h >= MIN_CROP_SIZE) {
          setPendingCrop(clampCrop(rect));
        }
      } else {
        setPendingCrop(
          resizeCropBox(
            gesture.startCrop,
            gesture.handle,
            dx,
            dy,
            effectiveRatio,
            imageSize.width,
            imageSize.height,
          ),
        );
      }
      return;
    }

    const point = constrainPoint(
      gesture.tool,
      gesture.start,
      rawPoint,
      event.shiftKey,
      imageSize.width,
      imageSize.height,
    );

    const prev = draftShapeRef.current;
    if (!prev || prev.id !== gesture.shapeId) return;
    let nextDraft: EditorShape;
    switch (prev.kind) {
      case 'pencil':
      case 'highlighter':
        nextDraft = { ...prev, points: decimatePoints(prev.points, point) };
        break;
      case 'line':
      case 'arrow':
        nextDraft = { ...prev, end: point };
        break;
      case 'rect':
      case 'ellipse': {
        const rect = normalizeRect(gesture.start, point);
        nextDraft = { ...prev, x: rect.x, y: rect.y, w: rect.w, h: rect.h };
        break;
      }
    }
    draftShapeRef.current = nextDraft;
    setDraftShape(nextDraft);
  };

  const finishGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    try {
      frameRef.current?.releasePointerCapture?.(event.pointerId);
    } catch {
      // Ignore if pointer capture was already released.
    }
    gestureRef.current = null;

    if (gesture.mode === 'crop') {
      return;
    }

    const finished = draftShapeRef.current;
    draftShapeRef.current = null;
    setDraftShape(null);
    if (!finished || finished.id !== gesture.shapeId) return;

    let shouldCommit = true;
    switch (finished.kind) {
      case 'line':
      case 'arrow':
        shouldCommit = Math.hypot(finished.end.x - finished.start.x, finished.end.y - finished.start.y) >= 0.004;
        break;
      case 'rect':
      case 'ellipse':
        shouldCommit = finished.w >= 0.004 && finished.h >= 0.004;
        break;
      case 'pencil':
      case 'highlighter':
        shouldCommit = finished.points.length >= 1;
        break;
    }
    if (shouldCommit) {
      const current = presentRef.current;
      commitState({ ...current, shapes: [...current.shapes, finished] });
    }
  };

  const handleSave = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    setError('');
    setOpenPopover(null);
    const finalState: ImageEditState =
      tool === 'crop'
        ? { ...present, crop: clampCrop(pendingCrop) }
        : present;
    try {
      const rendered = await renderEditedImageToDataUrl(baseImageUrl, finalState);
      onSave({
        imageUrl: rendered.dataUrl,
        size: rendered.size,
        width: rendered.width,
        height: rendered.height,
        mimeType: rendered.mimeType,
        editState: cloneEditState(finalState),
        baseImageUrl,
        baseSize: baseSize || rendered.size,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save edited image.');
    } finally {
      setSaving(false);
    }
  }, [baseImageUrl, baseSize, onSave, pendingCrop, present, saving, tool]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const isInput = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA';

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (openPopover) {
        setOpenPopover(null);
      } else if (tool === 'crop') {
        handleCancelCrop();
      } else {
        onCancel();
      }
      return;
    }

    if (isInput) return;

    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) handleRedo();
      else handleUndo();
      return;
    }
    if (mod && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      event.stopPropagation();
      handleRedo();
      return;
    }

    if (event.key === 'Enter' && tool === 'crop' && !openPopover) {
      event.preventDefault();
      event.stopPropagation();
      applyCrop();
      return;
    }

    if (mod || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 'p' || key === '1') { event.preventDefault(); selectDrawTool('pencil'); }
    else if (key === 'h' || key === '2') { event.preventDefault(); selectDrawTool('highlighter'); }
    else if (key === 'l' || key === '3') { event.preventDefault(); selectDrawTool('line'); }
    else if (key === 'a' || key === '4') { event.preventDefault(); selectDrawTool('arrow'); }
    else if (key === 'r' || key === '5') { event.preventDefault(); selectDrawTool('rect'); }
    else if (key === 'o' || key === 'e' || key === '6') { event.preventDefault(); selectDrawTool('ellipse'); }
    else if (key === 'c') { event.preventDefault(); enterCropMode(); }
  };

  const allShapes = draftShape ? [...present.shapes, draftShape] : present.shapes;
  const viewBox = `${activeCrop.x * imageSize.width} ${activeCrop.y * imageSize.height} ${activeCrop.w * imageSize.width} ${activeCrop.h * imageSize.height}`;
  const isShapeTool = tool === 'rect' || tool === 'ellipse';
  const isHighlighterTool = tool === 'highlighter';
  const canClear = !isEmptyEditState(present);
  const canUndo = past.length > 0;
  const canRedo = future.length > 0;
  const cropDiffersFromCurrent = !cropsEqual(pendingCrop, present.crop);
  const isCropped = !isFullCrop(present.crop) || !isFullCrop(pendingCrop);

  return (
    <div
      ref={shellRef}
      className="image-editor-shell"
      data-tool={tool}
      data-shape-count={present.shapes.length}
      data-crop-active={tool === 'crop' ? 'true' : 'false'}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      onClick={event => event.stopPropagation()}
    >
      {/* Top floating tool pill */}
      <div ref={topbarRef} className="image-editor-topbar" role="toolbar" aria-label="Image editing tools">
        <div className="image-editor-group" role="group" aria-label="Drawing tools">
          {DRAW_TOOLS.map(({ id, label, shortcut, Icon }) => (
            <button
              key={id}
              type="button"
              className={`image-editor-btn${tool === id ? ' is-active' : ''}`}
              aria-label={label}
              aria-pressed={tool === id}
              title={`${label} (${shortcut})`}
              onClick={() => selectDrawTool(id)}
            >
              <Icon size={15} strokeWidth={1.9} />
              <span className="image-editor-btn-label">{label}</span>
            </button>
          ))}
        </div>

        <span className="image-editor-divider" aria-hidden="true" />

        {/* Crop dropdown */}
        <div className="image-editor-popover-anchor">
          <button
            type="button"
            className={`image-editor-btn${tool === 'crop' || openPopover === 'crop' ? ' is-active' : ''}`}
            aria-label="Crop"
            aria-expanded={openPopover === 'crop'}
            aria-haspopup="menu"
            title="Crop (C)"
            onClick={() => setOpenPopover(curr => (curr === 'crop' ? null : 'crop'))}
          >
            <Crop size={15} strokeWidth={1.9} />
            <span className="image-editor-btn-label">Crop</span>
            <ChevronDown size={13} strokeWidth={2} />
          </button>

          {openPopover === 'crop' && (
            <div className="image-editor-menu" role="menu" aria-label="Crop options">
              <div className="image-editor-menu-label">Aspect ratio</div>
              {CROP_PRESETS.map(preset => (
                <button
                  key={preset.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={tool === 'crop' && cropPreset === preset.id}
                  className={`image-editor-menu-item${tool === 'crop' && cropPreset === preset.id ? ' is-active' : ''}`}
                  onClick={() => enterCropMode(preset.id)}
                >
                  <span className="image-editor-menu-item-main">{preset.label}</span>
                  {tool === 'crop' && cropPreset === preset.id && <Check size={14} />}
                </button>
              ))}
              <div className="image-editor-menu-sep" role="separator" />
              {tool === 'crop' && (
                <button
                  type="button"
                  role="menuitem"
                  className="image-editor-menu-item"
                  onClick={applyCrop}
                >
                  <span className="image-editor-menu-item-main">
                    <Check size={14} />
                    <span>Apply crop</span>
                  </span>
                  <span className="image-editor-menu-item-hint">Enter</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="image-editor-menu-item"
                disabled={!isCropped}
                onClick={resetCrop}
              >
                <span className="image-editor-menu-item-main">
                  <RotateCcw size={14} />
                  <span>Reset crop</span>
                </span>
              </button>
            </div>
          )}
        </div>

        <span className="image-editor-divider" aria-hidden="true" />

        {/* Undo / Redo / Restore */}
        <div className="image-editor-group" role="group" aria-label="History and restore">
          <button
            type="button"
            className="image-editor-btn is-icon-only"
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
            disabled={!canUndo}
            onClick={handleUndo}
          >
            <Undo2 size={15} strokeWidth={1.9} />
          </button>
          <button
            type="button"
            className="image-editor-btn is-icon-only"
            aria-label="Redo"
            title="Redo (Ctrl+Shift+Z)"
            disabled={!canRedo}
            onClick={handleRedo}
          >
            <Redo2 size={15} strokeWidth={1.9} />
          </button>

          <div className="image-editor-popover-anchor">
            <button
              type="button"
              className={`image-editor-btn${openPopover === 'restore' ? ' is-active' : ''}`}
              aria-label="Restore"
              aria-expanded={openPopover === 'restore'}
              aria-haspopup="menu"
              title="Restore edits or previous image"
              onClick={() => setOpenPopover(curr => (curr === 'restore' ? null : 'restore'))}
            >
              <History size={15} strokeWidth={1.9} />
              <span className="image-editor-btn-label">Restore</span>
              <ChevronDown size={13} strokeWidth={2} />
            </button>

            {openPopover === 'restore' && (
              <div className="image-editor-menu is-align-right" role="menu" aria-label="Restore options">
                <button
                  type="button"
                  role="menuitem"
                  className="image-editor-menu-item"
                  disabled={!canUndo}
                  onClick={() => { handleUndo(); setOpenPopover(null); }}
                >
                  <span className="image-editor-menu-item-main">
                    <Undo2 size={14} />
                    <span>Undo last edit</span>
                  </span>
                  <span className="image-editor-menu-item-hint">Ctrl+Z</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="image-editor-menu-item"
                  disabled={!canClear}
                  onClick={clearCurrentEdits}
                >
                  <span className="image-editor-menu-item-main">
                    <Trash2 size={14} />
                    <span>Clear all edits</span>
                  </span>
                </button>
                {(hasPreviousSaved || hasOriginalSaved) && (
                  <div className="image-editor-menu-sep" role="separator" />
                )}
                {hasPreviousSaved && (
                  <button
                    type="button"
                    role="menuitem"
                    className="image-editor-menu-item"
                    onClick={() => {
                      setOpenPopover(null);
                      onRestoreVersion?.('previous');
                    }}
                  >
                    <span className="image-editor-menu-item-main">
                      <History size={14} />
                      <span>Restore previous image</span>
                    </span>
                  </button>
                )}
                {hasOriginalSaved && (
                  <button
                    type="button"
                    role="menuitem"
                    className="image-editor-menu-item"
                    onClick={() => {
                      setOpenPopover(null);
                      onRestoreVersion?.('original');
                    }}
                  >
                    <span className="image-editor-menu-item-main">
                      <RotateCcw size={14} />
                      <span>Restore original image</span>
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <span className="image-editor-divider" aria-hidden="true" />

        <div className="image-editor-group">
          <button
            type="button"
            className="image-editor-btn is-ghost"
            onClick={onCancel}
            disabled={saving}
          >
            Cancel
          </button>
          <button
            type="button"
            className="image-editor-btn is-primary"
            onClick={() => void handleSave()}
            disabled={saving}
          >
            {saving ? 'Saving…' : saveLabel}
          </button>
        </div>
      </div>

      {/* Main image stage */}
      <div ref={viewportRef} className="image-editor-viewport">
        <div
          ref={frameRef}
          className={`image-editor-canvas-frame tool-${tool}`}
          style={{ width: `${frameSize.width}px`, height: `${frameSize.height}px` }}
          onPointerDown={handleFramePointerDown}
          onPointerMove={handleFramePointerMove}
          onPointerUp={finishGesture}
          onPointerCancel={finishGesture}
        >
          <div className="image-editor-media-clip">
            <img
              src={baseImageUrl}
              alt={alt}
              draggable={false}
              className="image-editor-base-img"
              style={{
                width: `${100 / activeCrop.w}%`,
                height: `${100 / activeCrop.h}%`,
                left: `${(-activeCrop.x / activeCrop.w) * 100}%`,
                top: `${(-activeCrop.y / activeCrop.h) * 100}%`,
              }}
              onLoad={event => {
                const img = event.currentTarget;
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  setImageSize({ width: img.naturalWidth, height: img.naturalHeight });
                }
              }}
            />

            <svg
              className="image-editor-svg-layer"
              viewBox={viewBox}
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {allShapes.map(shape => renderSvgShape(shape, imageSize.width, imageSize.height))}
            </svg>
          </div>

          {tool === 'crop' && (
            <div className="image-editor-crop-overlay" aria-label="Crop selection">
              <div
                className="image-editor-crop-shade"
                style={{ left: 0, top: 0, width: '100%', height: `${pendingCrop.y * 100}%` }}
              />
              <div
                className="image-editor-crop-shade"
                style={{
                  left: 0,
                  top: `${(pendingCrop.y + pendingCrop.h) * 100}%`,
                  width: '100%',
                  height: `${(1 - pendingCrop.y - pendingCrop.h) * 100}%`,
                }}
              />
              <div
                className="image-editor-crop-shade"
                style={{
                  left: 0,
                  top: `${pendingCrop.y * 100}%`,
                  width: `${pendingCrop.x * 100}%`,
                  height: `${pendingCrop.h * 100}%`,
                }}
              />
              <div
                className="image-editor-crop-shade"
                style={{
                  left: `${(pendingCrop.x + pendingCrop.w) * 100}%`,
                  top: `${pendingCrop.y * 100}%`,
                  width: `${(1 - pendingCrop.x - pendingCrop.w) * 100}%`,
                  height: `${pendingCrop.h * 100}%`,
                }}
              />

              <div
                className="image-editor-crop-box"
                style={{
                  left: `${pendingCrop.x * 100}%`,
                  top: `${pendingCrop.y * 100}%`,
                  width: `${pendingCrop.w * 100}%`,
                  height: `${pendingCrop.h * 100}%`,
                }}
                onPointerDown={event => beginCropGesture(event, 'move')}
              >
                <span className="image-editor-crop-grid-h" style={{ top: '33.33%' }} />
                <span className="image-editor-crop-grid-h" style={{ top: '66.66%' }} />
                <span className="image-editor-crop-grid-v" style={{ left: '33.33%' }} />
                <span className="image-editor-crop-grid-v" style={{ left: '66.66%' }} />

                {CROP_HANDLES.map(handle => (
                  <button
                    key={handle}
                    type="button"
                    aria-label={`Resize crop ${handle.toUpperCase()}`}
                    className={`image-editor-crop-handle is-${handle}`}
                    onPointerDown={event => beginCropGesture(event, handle)}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bottom contextual style dock */}
      <div ref={dockRef} className="image-editor-dock-wrap">
        {error && <div className="image-editor-error" role="alert">{error}</div>}

        {tool === 'crop' ? (
          <div className="image-editor-dock" role="toolbar" aria-label="Crop controls">
            <span className="image-editor-dock-metrics">
              {formatPixelDimensions(pendingCrop, imageSize.width, imageSize.height)}
            </span>
            <span className="image-editor-divider" aria-hidden="true" />
            <span className="image-editor-dock-hint">
              {cropPreset === 'free' ? 'Drag handles · Shift locks square' : `${cropPreset.toUpperCase()} ratio locked`}
            </span>
            <span className="image-editor-divider" aria-hidden="true" />
            <button
              type="button"
              className="image-editor-btn is-compact"
              onClick={handleCancelCrop}
            >
              Cancel
            </button>
            <button
              type="button"
              className="image-editor-btn is-compact"
              disabled={!isCropped}
              onClick={resetCrop}
            >
              Reset
            </button>
            <button
              type="button"
              className="image-editor-btn is-accent"
              onClick={applyCrop}
              disabled={!cropDiffersFromCurrent && isFullCrop(pendingCrop)}
            >
              Apply crop
            </button>
          </div>
        ) : isShapeTool ? (
          <div
            className="image-editor-dock"
            role="toolbar"
            aria-label={tool === 'rect' ? 'Square style options' : 'Circle style options'}
            data-fill-enabled={fillEnabled ? 'true' : 'false'}
          >
            {/* Border popover trigger */}
            <div className="image-editor-popover-anchor">
              <button
                type="button"
                className={`image-editor-style-trigger${openPopover === 'border' ? ' is-open' : ''}`}
                aria-label="Border color"
                aria-expanded={openPopover === 'border'}
                aria-haspopup="dialog"
                onClick={() => setOpenPopover(curr => (curr === 'border' ? null : 'border'))}
              >
                <span
                  className={`image-editor-chip-preview${borderEnabled ? ' is-border-ring' : ''}`}
                  style={borderEnabled ? { borderColor } : undefined}
                  aria-hidden="true"
                >
                  {!borderEnabled && <Ban size={11} />}
                </span>
                <span>{borderEnabled ? 'Border' : 'No border'}</span>
                <ChevronDown size={12} />
              </button>

              {openPopover === 'border' && (
                <div className="image-editor-menu is-above" role="dialog" aria-label="Border style">
                  <div className="image-editor-popover-section">
                    <div className="image-editor-popover-header">
                      <span>Border color</span>
                    </div>
                    <div className="image-editor-swatches is-grid">
                      <button
                        type="button"
                        className={`image-editor-swatch is-none${!borderEnabled ? ' is-selected' : ''}`}
                        aria-label="No border"
                        title="No border"
                        onClick={() => toggleBorderEnabled(false)}
                      >
                        <Ban size={12} />
                      </button>
                      {INK_PALETTE.map(swatch => (
                        <button
                          key={swatch.id}
                          type="button"
                          className={`image-editor-swatch${borderEnabled && borderColor.toLowerCase() === swatch.hex ? ' is-selected' : ''}`}
                          aria-label={`Border ${swatch.label}`}
                          title={swatch.label}
                          onClick={() => { setBorderColor(swatch.hex); setBorderEnabled(true); }}
                        >
                          <span className="image-editor-swatch-dot" style={{ backgroundColor: swatch.hex }} />
                        </button>
                      ))}
                      <label className="image-editor-color-picker" title="Custom border color">
                        <Plus size={12} />
                        <input
                          type="color"
                          aria-label="Custom border color"
                          value={borderColor}
                          onChange={event => { setBorderColor(event.target.value); setBorderEnabled(true); }}
                        />
                      </label>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Fill popover trigger */}
            <div className="image-editor-popover-anchor">
              <button
                type="button"
                className={`image-editor-style-trigger${openPopover === 'fill' ? ' is-open' : ''}`}
                aria-label="Fill color"
                aria-expanded={openPopover === 'fill'}
                aria-haspopup="dialog"
                onClick={() => setOpenPopover(curr => (curr === 'fill' ? null : 'fill'))}
              >
                <span
                  className="image-editor-chip-preview"
                  style={
                    fillEnabled
                      ? { backgroundColor: fillColor, opacity: Math.max(0.38, fillOpacity) }
                      : undefined
                  }
                  aria-hidden="true"
                >
                  {!fillEnabled && <Ban size={11} />}
                </span>
                <span>{fillEnabled ? 'Fill' : 'No fill'}</span>
                <ChevronDown size={12} />
              </button>

              {openPopover === 'fill' && (
                <div className="image-editor-menu is-above" role="dialog" aria-label="Fill style">
                  <div className="image-editor-popover-section">
                    <div className="image-editor-popover-header">
                      <span>Fill color</span>
                    </div>
                    <div className="image-editor-swatches is-grid">
                      <button
                        type="button"
                        className={`image-editor-swatch is-none${!fillEnabled ? ' is-selected' : ''}`}
                        aria-label="No fill"
                        title="No fill"
                        onClick={() => toggleFillEnabled(false)}
                      >
                        <Ban size={12} />
                      </button>
                      {INK_PALETTE.map(swatch => (
                        <button
                          key={swatch.id}
                          type="button"
                          className={`image-editor-swatch${fillEnabled && fillColor.toLowerCase() === swatch.hex ? ' is-selected' : ''}`}
                          aria-label={`Fill ${swatch.label}`}
                          title={swatch.label}
                          onClick={() => { setFillColor(swatch.hex); setFillEnabled(true); }}
                        >
                          <span className="image-editor-swatch-dot" style={{ backgroundColor: swatch.hex }} />
                        </button>
                      ))}
                      <label className="image-editor-color-picker" title="Custom fill color">
                        <Plus size={12} />
                        <input
                          type="color"
                          aria-label="Custom fill color"
                          value={fillColor}
                          onChange={event => { setFillColor(event.target.value); setFillEnabled(true); }}
                        />
                      </label>
                    </div>
                  </div>

                  {fillEnabled && (
                    <div className="image-editor-popover-section">
                      <div className="image-editor-popover-header">
                        <span>Opacity</span>
                      </div>
                      <div className="image-editor-segmented" role="group" aria-label="Fill opacity">
                        {FILL_OPACITY_PRESETS.map(option => (
                          <button
                            key={option.id}
                            type="button"
                            className={Math.abs(fillOpacity - option.value) < 0.05 ? 'is-active' : ''}
                            aria-pressed={Math.abs(fillOpacity - option.value) < 0.05}
                            onClick={() => setFillOpacity(option.value)}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {borderEnabled && (
              <>
                <span className="image-editor-divider" aria-hidden="true" />
                <div className="image-editor-widths" role="group" aria-label="Border width">
                  {STROKE_WIDTH_PRESETS.map(preset => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`image-editor-width-btn${strokeWidth === preset.value ? ' is-selected' : ''}`}
                      aria-label={`${preset.label} stroke`}
                      aria-pressed={strokeWidth === preset.value}
                      title={preset.label}
                      onClick={() => setStrokeWidth(preset.value)}
                    >
                      <span
                        className="image-editor-width-dot"
                        style={{ width: `${preset.dotSize}px`, height: `${preset.dotSize}px` }}
                      />
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : (
          <div
            className="image-editor-dock"
            role="toolbar"
            aria-label={isHighlighterTool ? 'Highlighter style options' : 'Stroke style options'}
          >
            <span className="image-editor-dock-label">
              {isHighlighterTool ? 'Marker' : 'Color'}
            </span>
            <div className="image-editor-swatches" role="group" aria-label={isHighlighterTool ? 'Highlight colors' : 'Stroke colors'}>
              {(isHighlighterTool ? HIGHLIGHTER_PALETTE : INK_PALETTE).map(swatch => {
                const activeHex = isHighlighterTool ? highlighterColor : strokeColor;
                const selected = activeHex.toLowerCase() === swatch.hex;
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    className={`image-editor-swatch${isHighlighterTool ? ' is-highlighter' : ''}${selected ? ' is-selected' : ''}`}
                    aria-label={`${isHighlighterTool ? 'Highlight' : 'Color'} ${swatch.label}`}
                    aria-pressed={selected}
                    title={swatch.label}
                    onClick={() => {
                      if (isHighlighterTool) setHighlighterColor(swatch.hex);
                      else setStrokeColor(swatch.hex);
                    }}
                  >
                    <span className="image-editor-swatch-dot" style={{ backgroundColor: swatch.hex }} />
                  </button>
                );
              })}
              <label
                className="image-editor-color-picker"
                title={isHighlighterTool ? 'Custom highlight color' : 'Custom stroke color'}
              >
                <Plus size={12} />
                <input
                  type="color"
                  aria-label={isHighlighterTool ? 'Custom highlight color' : 'Custom stroke color'}
                  value={isHighlighterTool ? highlighterColor : strokeColor}
                  onChange={event => {
                    if (isHighlighterTool) setHighlighterColor(event.target.value);
                    else setStrokeColor(event.target.value);
                  }}
                />
              </label>
            </div>

            <span className="image-editor-divider" aria-hidden="true" />

            <div className="image-editor-widths" role="group" aria-label={isHighlighterTool ? 'Marker width' : 'Stroke width'}>
              {(isHighlighterTool ? HIGHLIGHTER_WIDTH_PRESETS : STROKE_WIDTH_PRESETS).map(preset => {
                const activeWidth = isHighlighterTool ? highlighterWidth : strokeWidth;
                const selected = activeWidth === preset.value;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`image-editor-width-btn${selected ? ' is-selected' : ''}`}
                    aria-label={`${preset.label} ${isHighlighterTool ? 'highlighter' : 'stroke'}`}
                    aria-pressed={selected}
                    title={preset.label}
                    onClick={() => {
                      if (isHighlighterTool) setHighlighterWidth(preset.value);
                      else setStrokeWidth(preset.value);
                    }}
                  >
                    <span
                      className="image-editor-width-dot"
                      style={{ width: `${preset.dotSize}px`, height: `${preset.dotSize}px` }}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
