// Lazy-loaded Mermaid diagram renderer with strict security, LM Code light/dark
// theme synchronization, zoom & pan viewport, SVG caching, and WebKit-safe
// SVG + PNG export.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Download, Maximize, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import type { MermaidArtifact } from '../artifacts/schema';
import { saveExportDataUrl, saveExportText, svgStringToPngDataUrl } from '../artifacts/export';
import { useKnowledgeTheme } from '../theme';

const SVG_CACHE = new Map<string, string>();
const MAX_CACHE = 48;
const ID_SENTINEL = '__LMCODE_MMD_ID__';

// Mermaid configures a shared global singleton during initialize(); serialize
// initialize+render calls so sibling diagrams with different themes never race.
let mermaidRenderQueue: Promise<unknown> = Promise.resolve();
function queueMermaidTask<T>(task: () => Promise<T>): Promise<T> {
  const next = mermaidRenderQueue.then(task, task);
  mermaidRenderQueue = next.catch(() => undefined);
  return next;
}

function cacheSet(key: string, svg: string) {
  if (SVG_CACHE.size >= MAX_CACHE) {
    const oldest = SVG_CACHE.keys().next().value;
    if (oldest) SVG_CACHE.delete(oldest);
  }
  SVG_CACHE.set(key, svg);
}

interface ParsedSvgMetrics {
  markup: string;
  naturalWidth: number;
  naturalHeight: number;
}

function normalizeRenderedSvg(rawSvg: string, instanceId: string): ParsedSvgMetrics {
  const withUniqueIds = rawSvg.split(ID_SENTINEL).join(instanceId);
  let naturalWidth = 560;
  let naturalHeight = 320;

  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(withUniqueIds, 'image/svg+xml');
      const svgEl = doc.querySelector('svg');
      if (svgEl) {
        const vb = svgEl.getAttribute('viewBox');
        if (vb) {
          const parts = vb.trim().split(/[\s,]+/).map(Number);
          if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
            naturalWidth = Math.ceil(parts[2]);
            naturalHeight = Math.ceil(parts[3]);
          }
        } else {
          const wAttr = parseFloat(svgEl.getAttribute('width') || '');
          const hAttr = parseFloat(svgEl.getAttribute('height') || '');
          if (Number.isFinite(wAttr) && wAttr > 0) naturalWidth = Math.ceil(wAttr);
          if (Number.isFinite(hAttr) && hAttr > 0) naturalHeight = Math.ceil(hAttr);
        }
        // Strip Mermaid's max-width / 100% inline style so explicit natural bounds
        // and React zoom/fit transforms stay predictable in every container width.
        svgEl.removeAttribute('style');
        svgEl.setAttribute('width', String(naturalWidth));
        svgEl.setAttribute('height', String(naturalHeight));
        return {
          markup: new XMLSerializer().serializeToString(svgEl),
          naturalWidth,
          naturalHeight,
        };
      }
    } catch {
      /* Fallback to raw string metrics below */
    }
  }

  return { markup: withUniqueIds, naturalWidth, naturalHeight };
}

function clampPan(x: number, y: number, w: number, h: number, zoom: number) {
  const maxX = Math.max(180, (w * zoom) * 0.65);
  const maxY = Math.max(160, (h * zoom) * 0.65);
  return {
    x: Math.max(-maxX, Math.min(maxX, x)),
    y: Math.max(-maxY, Math.min(maxY, y)),
  };
}

export interface MermaidDiagramProps {
  artifact: MermaidArtifact;
  expanded?: boolean;
  onRequestRepair?: (error: string) => void;
}

export function MermaidDiagram({ artifact, expanded = false, onRequestRepair }: MermaidDiagramProps) {
  const palette = useKnowledgeTheme();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const instanceId = `lmcode-mmd-${uid}`;
  const [svg, setSvg] = useState<string>('');
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 560, h: 320 });
  const [renderError, setRenderError] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [zoom, setZoom] = useState<number>(1);
  const [fitZoom, setFitZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [exportStatus, setExportStatus] = useState<string>('');
  const dragging = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const computeFitZoom = useCallback(
    (natW: number, natH: number) => {
      const box = containerRef.current;
      const availW = Math.max(300, (box?.clientWidth || 620) - 28);
      // Do not sample containerRef.clientHeight while loading (its loading box is short);
      // fit against the target diagram viewport height budget instead.
      const availH = expanded ? 560 : 400;
      const scaleW = availW / Math.max(1, natW);
      const scaleH = availH / Math.max(1, natH);
      const fitted = Math.min(1, scaleW, scaleH);
      return Number(Math.max(0.55, Math.min(1, fitted)).toFixed(2));
    },
    [expanded],
  );

  useEffect(() => {
    setPan({ x: 0, y: 0 });
  }, [artifact.source, expanded]);

  useEffect(() => {
    let cancelled = false;
    const cacheKey = `${palette.themeKey}::${artifact.source}`;
    const cachedTemplate = SVG_CACHE.get(cacheKey);
    if (cachedTemplate) {
      const metrics = normalizeRenderedSvg(cachedTemplate, instanceId);
      const nextFit = computeFitZoom(metrics.naturalWidth, metrics.naturalHeight);
      setNaturalSize({ w: metrics.naturalWidth, h: metrics.naturalHeight });
      setFitZoom(nextFit);
      setZoom(nextFit);
      setPan({ x: 0, y: 0 });
      setSvg(metrics.markup);
      setRenderError('');
      setLoading(false);
      return;
    }

    setLoading(true);
    setRenderError('');

    void queueMermaidTask(async () => {
      if (cancelled) return;
      try {
        const mod = await import('mermaid');
        const mermaid = mod.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'base',
          // Top-level + flowchart htmlLabels: false avoids SVG <foreignObject>
          // blanking WebKitGTK PNG exports and prevents HTML width clipping.
          htmlLabels: false,
          flowchart: { htmlLabels: false, useMaxWidth: false, curve: 'basis', padding: 14 },
          sequence: { useMaxWidth: false, boxMargin: 10, noteMargin: 12 },
          gantt: { useMaxWidth: false },
          class: { useMaxWidth: false },
          state: { useMaxWidth: false },
          journey: { useMaxWidth: false },
          fontFamily: palette.fontSans,
          themeVariables: {
            darkMode: palette.dark,
            background: palette.surface,
            primaryColor: palette.elevated,
            primaryTextColor: palette.text,
            primaryBorderColor: palette.accent,
            secondaryColor: palette.background,
            secondaryTextColor: palette.text,
            secondaryBorderColor: palette.borderStrong,
            tertiaryColor: palette.surface,
            tertiaryTextColor: palette.secondary,
            lineColor: palette.secondary,
            textColor: palette.text,
            mainBkg: palette.elevated,
            nodeBorder: palette.accent,
            clusterBkg: palette.background,
            clusterBorder: palette.borderStrong,
            titleColor: palette.text,
            edgeLabelBackground: palette.surface,
            actorBkg: palette.elevated,
            actorBorder: palette.accent,
            actorTextColor: palette.text,
            signalColor: palette.secondary,
            labelBoxBkgColor: palette.elevated,
            labelBoxBorderColor: palette.borderStrong,
            labelTextColor: palette.text,
            noteBkgColor: palette.elevated,
            noteBorderColor: palette.accent,
            noteTextColor: palette.text,
            sectionBkgColor: palette.elevated,
            altSectionBkgColor: palette.background,
            sectionBkgColor2: palette.surface,
            gridColor: palette.border,
            excludeBkgColor: palette.elevated,
            taskBkgColor: palette.accentSoft,
            taskBorderColor: palette.accent,
            taskTextColor: palette.text,
            taskTextDarkColor: palette.text,
            taskTextOutsideColor: palette.text,
            activeTaskBkgColor: palette.accent,
            activeTaskBorderColor: palette.accent,
            doneTaskBkgColor: palette.elevated,
            doneTaskBorderColor: palette.borderStrong,
            critBkgColor: palette.series[3],
            critBorderColor: palette.series[3],
            todayLineColor: palette.accent,
            cScale0: palette.series[0],
            cScale1: palette.series[1],
            cScale2: palette.series[2],
            cScale3: palette.series[3],
            cScale4: palette.series[4],
            cScale5: palette.series[5],
            pie1: palette.series[0],
            pie2: palette.series[1],
            pie3: palette.series[2],
            pie4: palette.series[3],
            pie5: palette.series[4],
            pie6: palette.series[5],
            pieStrokeColor: palette.surface,
          },
        });

        const tempRenderId = `lmcode-mmd-${uid}-${Date.now().toString(36)}`;
        const { svg: rendered } = await mermaid.render(tempRenderId, artifact.source);
        const templated = rendered.split(tempRenderId).join(ID_SENTINEL);
        cacheSet(cacheKey, templated);
        if (!cancelled) {
          const metrics = normalizeRenderedSvg(templated, instanceId);
          const nextFit = computeFitZoom(metrics.naturalWidth, metrics.naturalHeight);
          setNaturalSize({ w: metrics.naturalWidth, h: metrics.naturalHeight });
          setFitZoom(nextFit);
          setZoom(nextFit);
          setPan({ x: 0, y: 0 });
          setSvg(metrics.markup);
          setRenderError('');
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setSvg('');
          setRenderError(err instanceof Error ? err.message : 'Diagram syntax could not be rendered.');
          setLoading(false);
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [artifact.source, computeFitZoom, instanceId, palette, uid]);

  // Attach non-passive wheel listener so Ctrl/Cmd+wheel zooms smoothly without scrolling the page.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom((z) => Math.max(0.35, Math.min(3, Number((z - e.deltaY * 0.0015).toFixed(2)))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const handleExportSvg = useCallback(async () => {
    if (!svg) return;
    try {
      const saved = await saveExportText(`${artifact.id}.svg`, svg, 'image/svg+xml', 'svg');
      if (saved) setExportStatus('SVG exported.');
    } catch {
      setExportStatus('SVG export failed.');
    }
  }, [artifact.id, svg]);

  const handleExportPng = useCallback(async () => {
    if (!svg) return;
    try {
      const dataUrl = await svgStringToPngDataUrl(svg, palette.surface, 2);
      await saveExportDataUrl(`${artifact.id}.png`, dataUrl);
      setExportStatus('PNG exported.');
    } catch {
      setExportStatus('PNG export unavailable in this view; SVG export is ready.');
    }
  }, [artifact.id, palette.surface, svg]);

  const fitView = () => {
    const nextFit = computeFitZoom(naturalSize.w, naturalSize.h);
    setFitZoom(nextFit);
    setZoom(nextFit);
    setPan({ x: 0, y: 0 });
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  if (renderError) {
    return (
      <div className="kw-engine-error" role="alert">
        <p className="kw-engine-error-title">Diagram could not be rendered cleanly</p>
        <p className="kw-engine-error-detail">{renderError}</p>
        <div className="kw-engine-error-actions">
          {onRequestRepair && (
            <button
              type="button"
              className="secondary"
              onClick={() => onRequestRepair(renderError)}
            >
              Ask AI to repair diagram
            </button>
          )}
        </div>
        <details className="kw-source-disclosure">
          <summary>Inspect Mermaid source</summary>
          <pre className="kw-raw-pre">
            <code>{artifact.source}</code>
          </pre>
        </details>
      </div>
    );
  }

  return (
    <div className={`kw-mermaid-wrap ${expanded ? 'is-expanded' : ''}`}>
      <div className="kw-subtoolbar" role="toolbar" aria-label="Diagram viewport controls">
        <div className="kw-subtoolbar-group">
          <button
            type="button"
            className="kw-mini-btn"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
          >
            <ZoomOut size={13} />
          </button>
          <span className="kw-zoom-readout" aria-live="polite">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="kw-mini-btn"
            aria-label="Zoom in"
            title="Zoom in"
            onClick={() => setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))))}
          >
            <ZoomIn size={13} />
          </button>
          <button
            type="button"
            className="kw-mini-btn"
            aria-label="Fit diagram to viewport"
            title="Fit to viewport"
            onClick={fitView}
          >
            <Maximize size={12} />
            <span>Fit</span>
          </button>
          <button
            type="button"
            className="kw-mini-btn"
            aria-label="Reset zoom and pan"
            title={`Reset to 100% (fit ${Math.round(fitZoom * 100)}%)`}
            onClick={resetView}
          >
            <RotateCcw size={13} />
          </button>
        </div>
        <div className="kw-subtoolbar-group">
          <button
            type="button"
            className="kw-mini-btn"
            disabled={!svg}
            onClick={() => void handleExportSvg()}
            title="Export SVG"
          >
            <Download size={12} />
            <span>SVG</span>
          </button>
          <button
            type="button"
            className="kw-mini-btn"
            disabled={!svg}
            onClick={() => void handleExportPng()}
            title="Export PNG"
          >
            <Download size={12} />
            <span>PNG</span>
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="kw-mermaid-viewport"
        style={
          loading
            ? undefined
            : {
                height: `${Math.max(230, Math.min(expanded ? 620 : 430, Math.round(naturalSize.h * fitZoom) + 36))}px`,
              }
        }
        tabIndex={0}
        aria-label={`${artifact.title} (${artifact.diagramType})`}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          dragging.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
          e.currentTarget.querySelector('.kw-mermaid-stage')?.classList.add('is-dragging');
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!dragging.current) return;
          setPan(
            clampPan(
              dragging.current.origX + (e.clientX - dragging.current.startX),
              dragging.current.origY + (e.clientY - dragging.current.startY),
              naturalSize.w,
              naturalSize.h,
              zoom,
            ),
          );
        }}
        onPointerUp={(e) => {
          dragging.current = null;
          e.currentTarget.querySelector('.kw-mermaid-stage')?.classList.remove('is-dragging');
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            /* pointer capture may already be released */
          }
        }}
        onKeyDown={(e) => {
          if (e.key === '+' || e.key === '=') {
            e.preventDefault();
            setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))));
          } else if (e.key === '-') {
            e.preventDefault();
            setZoom((z) => Math.max(0.35, Number((z - 0.15).toFixed(2))));
          } else if (e.key === '0') {
            e.preventDefault();
            fitView();
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            setPan((p) => clampPan(p.x + 28, p.y, naturalSize.w, naturalSize.h, zoom));
          } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            setPan((p) => clampPan(p.x - 28, p.y, naturalSize.w, naturalSize.h, zoom));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setPan((p) => clampPan(p.x, p.y + 28, naturalSize.w, naturalSize.h, zoom));
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setPan((p) => clampPan(p.x, p.y - 28, naturalSize.w, naturalSize.h, zoom));
          }
        }}
      >
        {loading ? (
          <div className="kw-loading-box" role="status">
            Rendering {artifact.diagramType} diagram…
          </div>
        ) : (
          <div
            className="kw-mermaid-stage"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
            // Rendered exclusively by Mermaid with securityLevel: 'strict'
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        )}
      </div>
      {exportStatus && (
        <p className="kw-status-note" role="status">
          {exportStatus}
        </p>
      )}
    </div>
  );
}

export default MermaidDiagram;
