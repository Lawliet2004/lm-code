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
  Check,
  Circle,
  Eraser,
  Minus,
  MousePointer2,
  Redo2,
  Shapes,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import {
  DEFAULT_SKETCH_COLOR,
  DEFAULT_STROKE_WIDTH,
  MAX_STROKE_WIDTH,
  MIN_STROKE_WIDTH,
  SKETCH_FONT_FAMILY,
  SKETCH_PALETTE,
  SKETCH_SOFT_FILL_OPACITY,
  SKETCH_TEXT_LINE_HEIGHT,
  applyStyleToElement,
  clamp01,
  clampStrokeWidth,
  cloneSketchElements,
  computeArrowGeometry,
  constrainPoint,
  decimatePoints,
  findTopElementAt,
  getElementBounds,
  makeSketchId,
  normalizeRect,
  rectCornerRadius,
  renderSketchToPng,
  resizeElement,
  sketchFontSize,
  smoothPathD,
  translateElement,
  type SketchBoxElement,
  type SketchElement,
  type SketchFillMode,
  type SketchGridMode,
  type SketchRenderResult,
  type SketchResizeHandle,
  type SketchShapeKind,
  type SketchTextElement,
  type SketchTool,
} from '../lib/sketch';
import type { Point } from '../lib/imageEditor';
import './SketchPad.css';

export interface SketchPadProps {
  initialElements?: SketchElement[];
  onDraftChange?: (elements: SketchElement[]) => void;
  onConfirm: (result: SketchRenderResult) => boolean | void | Promise<boolean | void>;
  onClose: () => void;
  inlineError?: string;
  placement?: 'home' | 'transcript';
}

interface TextDraft {
  id: string | null;
  x: number;
  y: number;
  value: string;
  color: string;
  fontSize: number;
}

type ActiveGesture =
  | {
      mode: 'pen';
      pointerId: number;
      id: string;
      snapshot: SketchElement[];
    }
  | {
      mode: 'shape';
      pointerId: number;
      id: string;
      kind: SketchShapeKind;
      start: Point;
      snapshot: SketchElement[];
    }
  | {
      mode: 'move';
      pointerId: number;
      id: string;
      startPoint: Point;
      origin: SketchElement;
      snapshot: SketchElement[];
      moved: boolean;
    }
  | {
      mode: 'resize';
      pointerId: number;
      id: string;
      handle: SketchResizeHandle;
      snapshot: SketchElement[];
      changed: boolean;
    }
  | {
      mode: 'erase';
      pointerId: number;
      snapshot: SketchElement[];
      markedIds: Set<string>;
    }
  | null;

const MAX_HISTORY_STEPS = 80;

const SHAPE_OPTIONS: ReadonlyArray<{ id: SketchShapeKind; label: string; Icon: typeof Square }> = [
  { id: 'rect', label: 'Rectangle', Icon: Square },
  { id: 'ellipse', label: 'Ellipse', Icon: Circle },
  { id: 'line', label: 'Line', Icon: Minus },
  { id: 'arrow', label: 'Arrow', Icon: ArrowUpRight },
];

const FILL_OPTIONS: ReadonlyArray<{ id: SketchFillMode; label: string }> = [
  { id: 'none', label: 'Outline' },
  { id: 'soft', label: 'Tint' },
  { id: 'solid', label: 'Solid' },
];

const GRID_OPTIONS: ReadonlyArray<{ id: SketchGridMode; label: string }> = [
  { id: 'none', label: 'Blank' },
  { id: 'dots', label: 'Dots' },
  { id: 'lines', label: 'Lines' },
];

function PenSquiggleIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 17c1.8-6.5 4.2-10.5 6.4-9.2 1.8 1.1-.8 7.1 1.4 8.2 2.2 1.1 4.2-4.7 6.2-4.2 1.2.3 1.4 2.2 2 3.2" />
    </svg>
  );
}

function renderSvgElement(
  el: SketchElement,
  width: number,
  height: number,
  faded: boolean,
) {
  const opacity = faded ? 0.24 : 1;
  switch (el.kind) {
    case 'pen': {
      if (el.points.length === 0) return null;
      return (
        <path
          key={el.id}
          d={smoothPathD(el.points, width, height)}
          fill="none"
          stroke={el.color}
          strokeWidth={el.strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={opacity}
        />
      );
    }
    case 'line': {
      return (
        <line
          key={el.id}
          x1={el.start.x * width}
          y1={el.start.y * height}
          x2={el.end.x * width}
          y2={el.end.y * height}
          stroke={el.color}
          strokeWidth={el.strokeWidth}
          strokeLinecap="round"
          opacity={opacity}
        />
      );
    }
    case 'arrow': {
      const x1 = el.start.x * width;
      const y1 = el.start.y * height;
      const x2 = el.end.x * width;
      const y2 = el.end.y * height;
      const arrow = computeArrowGeometry(x1, y1, x2, y2, el.strokeWidth);
      if (!arrow) return null;
      const head = `${arrow.tip.x},${arrow.tip.y} ${arrow.left.x},${arrow.left.y} ${arrow.right.x},${arrow.right.y}`;
      return (
        <g key={el.id} opacity={opacity}>
          <line
            x1={x1}
            y1={y1}
            x2={arrow.shaftEnd.x}
            y2={arrow.shaftEnd.y}
            stroke={el.color}
            strokeWidth={el.strokeWidth}
            strokeLinecap="round"
          />
          <polygon points={head} fill={el.color} strokeLinejoin="round" />
        </g>
      );
    }
    case 'rect': {
      const sx = el.x * width;
      const sy = el.y * height;
      const sw = el.w * width;
      const sh = el.h * height;
      if (sw < 0.5 || sh < 0.5) return null;
      const r = rectCornerRadius(sw, sh, el.strokeWidth);
      return (
        <rect
          key={el.id}
          x={sx}
          y={sy}
          width={sw}
          height={sh}
          rx={r}
          ry={r}
          fill={el.fillMode === 'none' ? 'none' : el.color}
          fillOpacity={el.fillMode === 'soft' ? SKETCH_SOFT_FILL_OPACITY : el.fillMode === 'solid' ? 1 : undefined}
          stroke={el.fillMode === 'solid' ? 'none' : el.color}
          strokeWidth={el.fillMode === 'solid' ? 0 : el.strokeWidth}
          strokeLinejoin="round"
          opacity={opacity}
        />
      );
    }
    case 'ellipse': {
      const sx = el.x * width;
      const sy = el.y * height;
      const sw = el.w * width;
      const sh = el.h * height;
      if (sw < 0.5 || sh < 0.5) return null;
      return (
        <ellipse
          key={el.id}
          cx={sx + sw / 2}
          cy={sy + sh / 2}
          rx={sw / 2}
          ry={sh / 2}
          fill={el.fillMode === 'none' ? 'none' : el.color}
          fillOpacity={el.fillMode === 'soft' ? SKETCH_SOFT_FILL_OPACITY : el.fillMode === 'solid' ? 1 : undefined}
          stroke={el.fillMode === 'solid' ? 'none' : el.color}
          strokeWidth={el.fillMode === 'solid' ? 0 : el.strokeWidth}
          opacity={opacity}
        />
      );
    }
    case 'text': {
      const tx = el.x * width;
      const ty = el.y * height;
      const lineHeight = el.fontSize * SKETCH_TEXT_LINE_HEIGHT;
      return (
        <text
          key={el.id}
          x={tx}
          y={ty}
          fill={el.color}
          fontFamily={SKETCH_FONT_FAMILY}
          fontSize={el.fontSize}
          fontWeight={500}
          dominantBaseline="text-before-edge"
          opacity={opacity}
        >
          {el.text.split('\n').map((line, index) => (
            <tspan key={index} x={tx} dy={index === 0 ? 0 : lineHeight}>
              {line || ' '}
            </tspan>
          ))}
        </text>
      );
    }
  }
}

export function SketchPad({
  initialElements,
  onDraftChange,
  onConfirm,
  onClose,
  inlineError,
  placement = 'transcript',
}: SketchPadProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const sliderRef = useRef<HTMLDivElement>(null);
  const textInputRef = useRef<HTMLTextAreaElement>(null);
  const popoverRootRef = useRef<HTMLDivElement>(null);
  const brushPopoverRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<ActiveGesture>(null);

  const [elements, setElements] = useState<SketchElement[]>(() =>
    initialElements?.length ? cloneSketchElements(initialElements) : [],
  );
  const [undoStack, setUndoStack] = useState<SketchElement[][]>([]);
  const [redoStack, setRedoStack] = useState<SketchElement[][]>([]);

  const [tool, setTool] = useState<SketchTool>('pen');
  const [shapeKind, setShapeKind] = useState<SketchShapeKind>('rect');
  const [fillMode, setFillMode] = useState<SketchFillMode>('none');
  const [color, setColor] = useState<string>(DEFAULT_SKETCH_COLOR);
  const [strokeWidth, setStrokeWidth] = useState<number>(DEFAULT_STROKE_WIDTH);
  const [grid, setGrid] = useState<SketchGridMode>('none');
  const [includeGridInExport, setIncludeGridInExport] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [erasingIds, setErasingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [openPopover, setOpenPopover] = useState<'shape' | 'brush' | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [exportError, setExportError] = useState('');
  const [boardSize, setBoardSize] = useState<{ width: number; height: number }>({
    width: 720,
    height: 420,
  });

  const elementsRef = useRef(elements);
  elementsRef.current = elements;
  const textDraftRef = useRef<TextDraft | null>(null);
  textDraftRef.current = textDraft;

  const replaceElements = useCallback((next: SketchElement[]) => {
    elementsRef.current = next;
    setElements(next);
  }, []);

  useEffect(() => {
    onDraftChange?.(elements);
  }, [elements, onDraftChange]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      const rect = stage.getBoundingClientRect();
      if (rect.width >= 80 && rect.height >= 80) {
        setBoardSize({ width: rect.width, height: rect.height });
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  // Focus the board container on mount so keyboard shortcuts & Escape work immediately.
  useEffect(() => {
    cardRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (textDraft) {
      textInputRef.current?.focus();
    }
  }, [textDraft?.id, textDraft?.x, textDraft?.y]);

  useEffect(() => {
    if (!openPopover) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        !popoverRootRef.current?.contains(target) &&
        !brushPopoverRef.current?.contains(target)
      ) {
        setOpenPopover(null);
      }
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [openPopover]);

  const pushHistory = useCallback((snapshot: SketchElement[]) => {
    setUndoStack((prev) => [...prev.slice(-(MAX_HISTORY_STEPS - 1)), cloneSketchElements(snapshot)]);
    setRedoStack([]);
  }, []);

  const commitTextDraft = useCallback(
    (draft: TextDraft | null): SketchElement[] => {
      const active = draft ?? textDraftRef.current;
      if (!active || !textDraftRef.current) return elementsRef.current;
      textDraftRef.current = null;
      setTextDraft(null);
      const trimmed = active.value.replace(/\s+$/g, '');
      const current = elementsRef.current;
      if (!trimmed.trim()) {
        if (!active.id) return current;
        pushHistory(current);
        const next = current.filter((item) => item.id !== active.id);
        replaceElements(next);
        setSelectedId((id) => (id === active.id ? null : id));
        return next;
      }
      if (active.id) {
        const existing = current.find((item) => item.id === active.id);
        if (existing && existing.kind === 'text' && existing.text === trimmed) {
          return current;
        }
        pushHistory(current);
        const next = current.map((item) =>
          item.id === active.id && item.kind === 'text' ? { ...item, text: trimmed } : item,
        );
        replaceElements(next);
        setSelectedId(active.id);
        return next;
      }
      pushHistory(current);
      const created: SketchTextElement = {
        id: makeSketchId(),
        kind: 'text',
        x: clamp01(active.x),
        y: clamp01(active.y),
        text: trimmed,
        color: active.color,
        fontSize: active.fontSize,
      };
      const next = [...current, created];
      replaceElements(next);
      setSelectedId(created.id);
      return next;
    },
    [pushHistory, replaceElements],
  );

  const handleUndo = useCallback(() => {
    if (textDraft) {
      commitTextDraft(textDraft);
      return;
    }
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const previous = prev[prev.length - 1];
      setRedoStack((redo) => [...redo, cloneSketchElements(elementsRef.current)]);
      setElements(cloneSketchElements(previous));
      setSelectedId(null);
      return prev.slice(0, -1);
    });
  }, [commitTextDraft, textDraft]);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const restored = prev[prev.length - 1];
      setUndoStack((undo) => [...undo, cloneSketchElements(elementsRef.current)]);
      setElements(cloneSketchElements(restored));
      setSelectedId(null);
      return prev.slice(0, -1);
    });
  }, []);

  const handleClear = useCallback(() => {
    textDraftRef.current = null;
    setTextDraft(null);
    if (elementsRef.current.length === 0) return;
    pushHistory(elementsRef.current);
    replaceElements([]);
    setSelectedId(null);
    setExportError('');
  }, [pushHistory, replaceElements]);

  const handleDeleteSelected = useCallback(() => {
    if (!selectedId) return;
    pushHistory(elementsRef.current);
    setElements((current) => current.filter((el) => el.id !== selectedId));
    setSelectedId(null);
  }, [pushHistory, selectedId]);

  const handleColorSelect = useCallback(
    (nextColor: string) => {
      setColor(nextColor);
      if (textDraft) {
        setTextDraft((curr) => (curr ? { ...curr, color: nextColor } : null));
      }
      if (selectedId && tool === 'select') {
        pushHistory(elementsRef.current);
        setElements((current) =>
          current.map((el) => (el.id === selectedId ? applyStyleToElement(el, { color: nextColor }) : el)),
        );
      }
    },
    [pushHistory, selectedId, textDraft, tool],
  );

  const handleStrokeWidthChange = useCallback(
    (nextRaw: number) => {
      const next = clampStrokeWidth(nextRaw);
      setStrokeWidth(next);
      if (textDraft) {
        setTextDraft((curr) => (curr ? { ...curr, fontSize: sketchFontSize(next) } : null));
      }
      if (selectedId && tool === 'select') {
        setElements((current) =>
          current.map((el) =>
            el.id === selectedId ? applyStyleToElement(el, { strokeWidth: next }) : el,
          ),
        );
      }
    },
    [selectedId, textDraft, tool],
  );

  const handleFillModeChange = useCallback(
    (nextFill: SketchFillMode) => {
      setFillMode(nextFill);
      if (selectedId && tool === 'select') {
        pushHistory(elementsRef.current);
        setElements((current) =>
          current.map((el) =>
            el.id === selectedId ? applyStyleToElement(el, { fillMode: nextFill }) : el,
          ),
        );
      }
    },
    [pushHistory, selectedId, tool],
  );

  const handleConfirm = useCallback(async () => {
    const finalElements = commitTextDraft(textDraft);
    if (finalElements.length === 0) return;
    setExportError('');
    try {
      const rendered = renderSketchToPng(finalElements, boardSize.width, boardSize.height, {
        scale: 2,
        grid: includeGridInExport ? grid : 'none',
      });
      const accepted = await onConfirm(rendered);
      if (accepted === false) {
        return;
      }
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Could not export this sketch.');
    }
  }, [boardSize.height, boardSize.width, commitTextDraft, grid, includeGridInExport, onConfirm, textDraft]);

  const toStageCoords = (event: ReactPointerEvent | MouseEvent) => {
    const stage = stageRef.current;
    if (!stage) {
      return {
        norm: { x: 0.5, y: 0.5 },
        px: { x: boardSize.width / 2, y: boardSize.height / 2 },
        width: boardSize.width,
        height: boardSize.height,
      };
    }
    const rect = stage.getBoundingClientRect();
    const width = Math.max(1, rect.width || boardSize.width);
    const height = Math.max(1, rect.height || boardSize.height);
    const localX = Math.min(width, Math.max(0, event.clientX - rect.left));
    const localY = Math.min(height, Math.max(0, event.clientY - rect.top));
    return {
      norm: { x: clamp01(localX / width), y: clamp01(localY / height) },
      px: { x: localX, y: localY },
      width,
      height,
    };
  };

  const openTextEditor = (target: SketchTextElement) => {
    setTextDraft({
      id: target.id,
      x: target.x,
      y: target.y,
      value: target.text,
      color: target.color,
      fontSize: target.fontSize,
    });
    setSelectedId(target.id);
  };

  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest('textarea, button, [data-sketch-handle]')) {
      return;
    }
    setOpenPopover(null);
    setExportError('');

    if (textDraft) {
      commitTextDraft(textDraft);
      if (tool !== 'text') return;
    }

    const { norm, px, width, height } = toStageCoords(event);

    if (tool === 'text') {
      event.preventDefault();
      const hit = findTopElementAt(elementsRef.current, px, width, height, 8);
      if (hit && hit.kind === 'text') {
        openTextEditor(hit);
        return;
      }
      setSelectedId(null);
      setTextDraft({
        id: null,
        x: Math.min(0.9, Math.max(0.02, norm.x)),
        y: Math.min(0.9, Math.max(0.02, norm.y)),
        value: '',
        color,
        fontSize: sketchFontSize(strokeWidth),
      });
      return;
    }

    if (tool === 'select') {
      const hit = findTopElementAt(elementsRef.current, px, width, height, 10);
      if (!hit) {
        setSelectedId(null);
        return;
      }
      setSelectedId(hit.id);
      gestureRef.current = {
        mode: 'move',
        pointerId: event.pointerId,
        id: hit.id,
        startPoint: norm,
        origin: cloneSketchElements([hit])[0],
        snapshot: cloneSketchElements(elementsRef.current),
        moved: false,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }

    if (tool === 'eraser') {
      const radius = Math.max(10, strokeWidth * 1.4);
      const hit = findTopElementAt(elementsRef.current, px, width, height, radius);
      const markedIds = new Set<string>();
      if (hit) markedIds.add(hit.id);
      setErasingIds(new Set(markedIds));
      gestureRef.current = {
        mode: 'erase',
        pointerId: event.pointerId,
        snapshot: cloneSketchElements(elementsRef.current),
        markedIds,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }

    if (tool === 'pen') {
      const id = makeSketchId();
      const snapshot = cloneSketchElements(elementsRef.current);
      const nextEl: SketchElement = {
        id,
        kind: 'pen',
        points: [norm],
        color,
        strokeWidth,
      };
      setSelectedId(null);
      setElements((current) => [...current, nextEl]);
      gestureRef.current = {
        mode: 'pen',
        pointerId: event.pointerId,
        id,
        snapshot,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }

    if (tool === 'shape') {
      const id = makeSketchId();
      const snapshot = cloneSketchElements(elementsRef.current);
      const nextEl: SketchElement =
        shapeKind === 'line' || shapeKind === 'arrow'
          ? { id, kind: shapeKind, start: norm, end: norm, color, strokeWidth }
          : {
              id,
              kind: shapeKind,
              x: norm.x,
              y: norm.y,
              w: 0,
              h: 0,
              color,
              strokeWidth,
              fillMode,
            };
      setSelectedId(null);
      setElements((current) => [...current, nextEl]);
      gestureRef.current = {
        mode: 'shape',
        pointerId: event.pointerId,
        id,
        kind: shapeKind,
        start: norm,
        snapshot,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
  };

  const handleStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const { norm, px, width, height } = toStageCoords(event);

    if (gesture.mode === 'pen') {
      setElements((current) =>
        current.map((el) =>
          el.id === gesture.id && el.kind === 'pen'
            ? { ...el, points: decimatePoints(el.points, norm, 0.002) }
            : el,
        ),
      );
      return;
    }

    if (gesture.mode === 'shape') {
      const constrained = constrainPoint(gesture.kind, gesture.start, norm, event.shiftKey, width, height);
      setElements((current) =>
        current.map((el) => {
          if (el.id !== gesture.id) return el;
          if (el.kind === 'line' || el.kind === 'arrow') {
            return { ...el, end: constrained };
          }
          if (el.kind === 'rect' || el.kind === 'ellipse') {
            const rect = normalizeRect(gesture.start, constrained);
            return { ...el, x: rect.x, y: rect.y, w: rect.w, h: rect.h } satisfies SketchBoxElement;
          }
          return el;
        }),
      );
      return;
    }

    if (gesture.mode === 'move') {
      const dx = norm.x - gesture.startPoint.x;
      const dy = norm.y - gesture.startPoint.y;
      if (Math.hypot(dx, dy) > 0.002) gesture.moved = true;
      const moved = translateElement(gesture.origin, dx, dy);
      setElements((current) => current.map((el) => (el.id === gesture.id ? moved : el)));
      return;
    }

    if (gesture.mode === 'resize') {
      gesture.changed = true;
      setElements((current) =>
        current.map((el) =>
          el.id === gesture.id
            ? resizeElement(el, gesture.handle, norm, event.shiftKey, width, height)
            : el,
        ),
      );
      return;
    }

    if (gesture.mode === 'erase') {
      const radius = Math.max(10, strokeWidth * 1.4);
      const hit = findTopElementAt(elementsRef.current, px, width, height, radius);
      if (hit && !gesture.markedIds.has(hit.id)) {
        gesture.markedIds.add(hit.id);
        setErasingIds(new Set(gesture.markedIds));
      }
    }
  };

  const finishGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (gesture.mode === 'pen') {
      pushHistory(gesture.snapshot);
      return;
    }

    if (gesture.mode === 'shape') {
      const created = elementsRef.current.find((el) => el.id === gesture.id);
      const tiny =
        !created ||
        ((created.kind === 'rect' || created.kind === 'ellipse') &&
          created.w * boardSize.width < 4 &&
          created.h * boardSize.height < 4) ||
        ((created.kind === 'line' || created.kind === 'arrow') &&
          Math.hypot(
            (created.end.x - created.start.x) * boardSize.width,
            (created.end.y - created.start.y) * boardSize.height,
          ) < 4);
      if (tiny) {
        setElements(gesture.snapshot);
      } else {
        pushHistory(gesture.snapshot);
      }
      return;
    }

    if (gesture.mode === 'move') {
      if (gesture.moved) {
        pushHistory(gesture.snapshot);
      }
      return;
    }

    if (gesture.mode === 'resize') {
      if (gesture.changed) {
        pushHistory(gesture.snapshot);
      }
      return;
    }

    if (gesture.mode === 'erase') {
      if (gesture.markedIds.size > 0) {
        pushHistory(gesture.snapshot);
        const remove = gesture.markedIds;
        setElements((current) => current.filter((el) => !remove.has(el.id)));
        setSelectedId((id) => (id && remove.has(id) ? null : id));
      }
      setErasingIds(new Set());
    }
  };

  const handleStageDoubleClick = () => {
    if (!selectedId) return;
    const hit = elementsRef.current.find((el) => el.id === selectedId);
    if (hit?.kind === 'text') {
      openTextEditor(hit);
    }
  };

  const startResizeHandle = (handle: SketchResizeHandle, event: ReactPointerEvent<SVGCircleElement>) => {
    if (!selectedId || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    gestureRef.current = {
      mode: 'resize',
      pointerId: event.pointerId,
      id: selectedId,
      handle,
      snapshot: cloneSketchElements(elementsRef.current),
      changed: false,
    };
    stageRef.current?.setPointerCapture?.(event.pointerId);
  };

  // Vertical stroke-width slider pointer handling (bottom = thin, top = thick).
  const updateSliderFromPointer = (clientY: number) => {
    const track = sliderRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (rect.height <= 0) return;
    const ratio = 1 - Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    handleStrokeWidthChange(MIN_STROKE_WIDTH + ratio * (MAX_STROKE_WIDTH - MIN_STROKE_WIDTH));
  };

  const handleSliderPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (selectedId && tool === 'select') {
      pushHistory(elementsRef.current);
    }
    updateSliderFromPointer(event.clientY);
  };

  const handleSliderPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) return;
    updateSliderFromPointer(event.clientY);
  };

  const handleSliderKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 4 : 1;
    if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
      event.preventDefault();
      handleStrokeWidthChange(strokeWidth + step);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
      event.preventDefault();
      handleStrokeWidthChange(strokeWidth - step);
    } else if (event.key === 'Home') {
      event.preventDefault();
      handleStrokeWidthChange(MIN_STROKE_WIDTH);
    } else if (event.key === 'End') {
      event.preventDefault();
      handleStrokeWidthChange(MAX_STROKE_WIDTH);
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const typingInText = target.tagName === 'TEXTAREA' || target.tagName === 'INPUT';
    const mod = event.metaKey || event.ctrlKey;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (textDraft) {
        setTextDraft(null);
        cardRef.current?.focus({ preventScroll: true });
        return;
      }
      if (openPopover) {
        setOpenPopover(null);
        return;
      }
      if (selectedId) {
        setSelectedId(null);
        return;
      }
      onClose();
      return;
    }

    if (typingInText) return;

    if (mod && event.key === 'Enter') {
      event.preventDefault();
      void handleConfirm();
      return;
    }
    if (mod && event.key.toLowerCase() === 'z' && !event.shiftKey) {
      event.preventDefault();
      handleUndo();
      return;
    }
    if (mod && ((event.key.toLowerCase() === 'z' && event.shiftKey) || event.key.toLowerCase() === 'y')) {
      event.preventDefault();
      handleRedo();
      return;
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectedId) {
      event.preventDefault();
      handleDeleteSelected();
      return;
    }
    if (!mod && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'v') { setTool('select'); setOpenPopover(null); }
      else if (key === 'p') { setTool('pen'); setSelectedId(null); setOpenPopover(null); }
      else if (key === 't') { setTool('text'); setSelectedId(null); setOpenPopover(null); }
      else if (key === 'e') { setTool('eraser'); setSelectedId(null); setOpenPopover(null); }
      else if (key === 'r' || key === 's') { setShapeKind('rect'); setTool('shape'); setSelectedId(null); }
      else if (key === 'o') { setShapeKind('ellipse'); setTool('shape'); setSelectedId(null); }
      else if (key === 'l') { setShapeKind('line'); setTool('shape'); setSelectedId(null); }
      else if (key === 'a') { setShapeKind('arrow'); setTool('shape'); setSelectedId(null); }
    }
  };

  const selectedElement = useMemo(
    () => (selectedId ? elements.find((el) => el.id === selectedId) ?? null : null),
    [elements, selectedId],
  );
  const selectedBounds = useMemo(
    () => (selectedElement ? getElementBounds(selectedElement, boardSize.width, boardSize.height) : null),
    [selectedElement, boardSize.width, boardSize.height],
  );
  const isCustomColor = useMemo(
    () => !SKETCH_PALETTE.some((swatch) => swatch.hex.toLowerCase() === color.toLowerCase()),
    [color],
  );

  const sliderPercent = ((strokeWidth - MIN_STROKE_WIDTH) / (MAX_STROKE_WIDTH - MIN_STROKE_WIDTH)) * 100;
  const previewDotSize = Math.round(Math.min(20, Math.max(5, 4 + strokeWidth * 0.7)));
  const canConfirm = elements.length > 0 || Boolean(textDraft?.value.trim());
  const activeError = exportError || inlineError || '';

  return (
    <div
      className={`sketch-pad-overlay is-${placement}`}
      aria-live="polite"
    >
      <div
        ref={cardRef}
        className="sketch-pad-card"
        role="dialog"
        aria-label="Sketch canvas"
        aria-modal="false"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        {/* Top bar: close + live brush dot, centered tool pill, undo/redo/clear */}
        <header className="sketch-pad-header">
          <div className="sketch-pad-header-left" ref={brushPopoverRef}>
            <button
              type="button"
              className="sketch-icon-btn"
              aria-label="Close sketch canvas"
              title="Close (Esc)"
              onClick={onClose}
            >
              <X size={18} strokeWidth={1.85} />
            </button>
            <button
              type="button"
              className={`sketch-brush-preview${openPopover === 'brush' ? ' is-open' : ''}`}
              aria-label={`Brush options (${strokeWidth} px)`}
              aria-expanded={openPopover === 'brush'}
              title={`Stroke ${strokeWidth} px · Canvas options`}
              onClick={() => setOpenPopover((curr) => (curr === 'brush' ? null : 'brush'))}
            >
              <span
                className="sketch-brush-dot"
                style={{
                  width: previewDotSize,
                  height: previewDotSize,
                  backgroundColor: color,
                }}
              />
            </button>
            {openPopover === 'brush' && (
              <div className="sketch-popover sketch-brush-popover" role="group" aria-label="Canvas options">
                <div className="sketch-popover-row">
                  <span className="sketch-popover-label">Stroke</span>
                  <span className="sketch-popover-value">{strokeWidth} px</span>
                </div>
                <div className="sketch-popover-label">Guide grid</div>
                <div className="sketch-segmented">
                  {GRID_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={grid === opt.id ? 'is-active' : undefined}
                      aria-pressed={grid === opt.id}
                      onClick={() => setGrid(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {grid !== 'none' && (
                  <label className="sketch-checkbox-row">
                    <input
                      type="checkbox"
                      checked={includeGridInExport}
                      onChange={(e) => setIncludeGridInExport(e.target.checked)}
                    />
                    <span>Include grid in attached image</span>
                  </label>
                )}
              </div>
            )}
          </div>

          <div className="sketch-toolbar-wrap" ref={popoverRootRef}>
            <div className="sketch-toolbar" role="toolbar" aria-label="Drawing tools">
              <button
                type="button"
                className={`sketch-tool-btn${tool === 'select' ? ' is-active' : ''}`}
                aria-label="Select and move (V)"
                aria-pressed={tool === 'select'}
                title="Select and move (V)"
                onClick={() => {
                  commitTextDraft(textDraft);
                  setTool('select');
                  setOpenPopover(null);
                }}
              >
                <MousePointer2 size={17} strokeWidth={1.8} />
              </button>
              <button
                type="button"
                className={`sketch-tool-btn${tool === 'pen' ? ' is-active' : ''}`}
                aria-label="Pen (P)"
                aria-pressed={tool === 'pen'}
                title="Pen (P)"
                onClick={() => {
                  commitTextDraft(textDraft);
                  setTool('pen');
                  setSelectedId(null);
                  setOpenPopover(null);
                }}
              >
                <PenSquiggleIcon size={18} />
              </button>
              <button
                type="button"
                className={`sketch-tool-btn${tool === 'text' ? ' is-active' : ''}`}
                aria-label="Text (T)"
                aria-pressed={tool === 'text'}
                title="Text (T)"
                onClick={() => {
                  setTool('text');
                  setSelectedId(null);
                  setOpenPopover(null);
                }}
              >
                <Type size={17} strokeWidth={1.8} />
              </button>
              <button
                type="button"
                className={`sketch-tool-btn${tool === 'shape' ? ' is-active' : ''}`}
                aria-label="Shapes (R, O, L, A)"
                aria-pressed={tool === 'shape'}
                aria-expanded={openPopover === 'shape'}
                title="Shapes — click again to pick Rectangle, Ellipse, Line, or Arrow"
                onClick={() => {
                  commitTextDraft(textDraft);
                  setSelectedId(null);
                  if (tool === 'shape') {
                    setOpenPopover((curr) => (curr === 'shape' ? null : 'shape'));
                  } else {
                    setTool('shape');
                    setOpenPopover('shape');
                  }
                }}
              >
                <Shapes size={17} strokeWidth={1.8} />
              </button>
              <button
                type="button"
                className={`sketch-tool-btn${tool === 'eraser' ? ' is-active' : ''}`}
                aria-label="Eraser (E)"
                aria-pressed={tool === 'eraser'}
                title="Eraser (E)"
                onClick={() => {
                  commitTextDraft(textDraft);
                  setTool('eraser');
                  setSelectedId(null);
                  setOpenPopover(null);
                }}
              >
                <Eraser size={17} strokeWidth={1.8} />
              </button>
            </div>
            {openPopover === 'shape' && (
              <div className="sketch-popover sketch-shape-popover" role="group" aria-label="Shape options">
                <div className="sketch-shape-row">
                  {SHAPE_OPTIONS.map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      className={`sketch-shape-btn${shapeKind === id ? ' is-active' : ''}`}
                      aria-label={label}
                      aria-pressed={shapeKind === id}
                      title={label}
                      onClick={() => {
                        setShapeKind(id);
                        setTool('shape');
                      }}
                    >
                      <Icon size={16} strokeWidth={1.85} />
                    </button>
                  ))}
                </div>
                {(shapeKind === 'rect' || shapeKind === 'ellipse') && (
                  <div className="sketch-segmented">
                    {FILL_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={fillMode === opt.id ? 'is-active' : undefined}
                        aria-pressed={fillMode === opt.id}
                        onClick={() => handleFillModeChange(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="sketch-pad-header-right">
            <button
              type="button"
              className="sketch-icon-btn"
              aria-label="Undo"
              title="Undo (Ctrl+Z)"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
            >
              <Undo2 size={17} strokeWidth={1.85} />
            </button>
            <button
              type="button"
              className="sketch-icon-btn"
              aria-label="Redo"
              title="Redo (Ctrl+Shift+Z)"
              disabled={redoStack.length === 0}
              onClick={handleRedo}
            >
              <Redo2 size={17} strokeWidth={1.85} />
            </button>
            {elements.length > 0 && (
              <button
                type="button"
                className="sketch-icon-btn"
                aria-label="Clear sketch"
                title="Clear canvas"
                onClick={handleClear}
              >
                <Trash2 size={16} strokeWidth={1.8} />
              </button>
            )}
          </div>
        </header>

        {/* Drawing surface + left vertical stroke-width rail */}
        <div className="sketch-body">
          <div className="sketch-slider-rail">
            <div
              ref={sliderRef}
              className="sketch-slider-track"
              role="slider"
              tabIndex={0}
              aria-label="Brush thickness"
              aria-orientation="vertical"
              aria-valuemin={MIN_STROKE_WIDTH}
              aria-valuemax={MAX_STROKE_WIDTH}
              aria-valuenow={strokeWidth}
              onPointerDown={handleSliderPointerDown}
              onPointerMove={handleSliderPointerMove}
              onKeyDown={handleSliderKeyDown}
            >
              <div
                className="sketch-slider-thumb"
                style={{ bottom: `${sliderPercent}%` }}
                aria-hidden="true"
              />
            </div>
          </div>

          <div
            ref={stageRef}
            className={`sketch-stage is-tool-${tool} is-grid-${grid}`}
            data-testid="sketch-stage"
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={finishGesture}
            onPointerCancel={finishGesture}
            onDoubleClick={handleStageDoubleClick}
          >
            <svg
              className="sketch-svg"
              viewBox={`0 0 ${boardSize.width} ${boardSize.height}`}
              width={boardSize.width}
              height={boardSize.height}
              aria-hidden="true"
            >
              {elements.map((el) => {
                if (textDraft?.id === el.id) return null;
                return renderSvgElement(el, boardSize.width, boardSize.height, erasingIds.has(el.id));
              })}

              {selectedElement && selectedBounds && tool === 'select' && (
                <g className="sketch-selection">
                  <rect
                    x={selectedBounds.x - 4}
                    y={selectedBounds.y - 4}
                    width={selectedBounds.w + 8}
                    height={selectedBounds.h + 8}
                    rx={4}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                  />
                  {(selectedElement.kind === 'rect' || selectedElement.kind === 'ellipse') &&
                    (['nw', 'ne', 'se', 'sw'] as const).map((handle) => {
                      const cx = handle.includes('w')
                        ? selectedElement.x * boardSize.width
                        : (selectedElement.x + selectedElement.w) * boardSize.width;
                      const cy = handle.includes('n')
                        ? selectedElement.y * boardSize.height
                        : (selectedElement.y + selectedElement.h) * boardSize.height;
                      return (
                        <circle
                          key={handle}
                          data-sketch-handle={handle}
                          cx={cx}
                          cy={cy}
                          r={5}
                          className="sketch-handle"
                          onPointerDown={(e) => startResizeHandle(handle, e)}
                        />
                      );
                    })}
                  {(selectedElement.kind === 'line' || selectedElement.kind === 'arrow') && (
                    <>
                      <circle
                        data-sketch-handle="start"
                        cx={selectedElement.start.x * boardSize.width}
                        cy={selectedElement.start.y * boardSize.height}
                        r={5}
                        className="sketch-handle"
                        onPointerDown={(e) => startResizeHandle('start', e)}
                      />
                      <circle
                        data-sketch-handle="end"
                        cx={selectedElement.end.x * boardSize.width}
                        cy={selectedElement.end.y * boardSize.height}
                        r={5}
                        className="sketch-handle"
                        onPointerDown={(e) => startResizeHandle('end', e)}
                      />
                    </>
                  )}
                </g>
              )}
            </svg>

            {textDraft && (
              <textarea
                ref={textInputRef}
                className="sketch-text-input"
                aria-label="Sketch text label"
                placeholder="Type label…"
                value={textDraft.value}
                rows={Math.max(1, textDraft.value.split('\n').length)}
                style={{
                  left: `${textDraft.x * 100}%`,
                  top: `${textDraft.y * 100}%`,
                  color: textDraft.color,
                  fontSize: `${textDraft.fontSize}px`,
                  lineHeight: SKETCH_TEXT_LINE_HEIGHT,
                }}
                onChange={(e) =>
                  setTextDraft((curr) => (curr ? { ...curr, value: e.target.value } : null))
                }
                onBlur={() => commitTextDraft(textDraft)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    textDraftRef.current = null;
                    setTextDraft(null);
                    cardRef.current?.focus({ preventScroll: true });
                    return;
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    commitTextDraft(textDraft);
                    cardRef.current?.focus({ preventScroll: true });
                  }
                }}
              />
            )}
          </div>
        </div>

        {activeError && (
          <div className="sketch-error" role="alert">
            {activeError}
          </div>
        )}

        {/* Bottom bar: centered palette swatches + confirm checkmark */}
        <footer className="sketch-pad-footer">
          <div className="sketch-footer-spacer" aria-hidden="true" />
          <div className="sketch-palette" role="group" aria-label="Ink colors">
            <label
              className={`sketch-swatch sketch-swatch-wheel${isCustomColor ? ' is-active' : ''}`}
              title="Custom color"
            >
              <input
                type="color"
                aria-label="Custom ink color"
                value={color}
                onChange={(e) => handleColorSelect(e.target.value)}
              />
            </label>
            {SKETCH_PALETTE.map((swatch) => {
              const selected = color.toLowerCase() === swatch.hex.toLowerCase();
              return (
                <button
                  key={swatch.id}
                  type="button"
                  className={`sketch-swatch${selected ? ' is-active' : ''}`}
                  aria-label={`${swatch.label} ink`}
                  aria-pressed={selected}
                  title={swatch.label}
                  style={{ backgroundColor: swatch.hex }}
                  onClick={() => handleColorSelect(swatch.hex)}
                />
              );
            })}
          </div>
          <div className="sketch-footer-actions">
            <button
              type="button"
              className={`sketch-confirm-btn${canConfirm ? ' is-ready' : ''}`}
              aria-label="Attach sketch to message"
              title={canConfirm ? 'Attach sketch (Ctrl+Enter)' : 'Draw something to attach'}
              disabled={!canConfirm}
              onClick={() => void handleConfirm()}
            >
              <Check size={18} strokeWidth={2.2} />
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
