// Right-side canvas: a resizable panel rendering the selected artifact
// (OpenUI program, HTML or code) with a Source view and version history.
// Later blocks sharing an artifact title supersede earlier versions.
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Copy, Maximize2, X } from 'lucide-react';
import type { CanvasArtifact } from '../lib/canvas';
import { isSvgPreview } from '../lib/sidebarLinks';
import { HtmlPreviewFrame } from './HtmlPreviewFrame';

const KIND_LABELS: Record<string, string> = {
  mermaid: 'Diagram',
  'lm-visual': 'Visual',
  'lmcode-diagram': 'Diagram',
  'lmcode-chart': 'Chart',
  'lmcode-flow': 'Flow',
  'lmcode-flashcards': 'Flashcards',
  'lmcode-quiz': 'Quiz',
  'lmcode-template': 'Template',
  'lmcode-simulation': 'Simulation',
  'lmcode-sketch': 'Sketch',
};

function formatKnowledgeLanguage(language: string) {
  return KIND_LABELS[language] ?? KIND_LABELS[language.replace(/^lm-/, 'lmcode-')] ?? language;
}

const GenUiSurface = lazy(() => import('../genui/GenUiSurface').then(module => ({ default: module.GenUiSurface })));
const KnowledgeArtifactBlock = lazy(() => import('../knowledge/components/KnowledgeArtifactBlock'));

const MIN_WIDTH = 340;
const MAX_WIDTH = 860;
const WIDTH_KEY = 'lmcode-canvas-width';

function clampWidth(width: number) {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)));
}

export function CanvasPanel({ artifact, versionCount, onVersion, onClose, onFollowUp, conversationId }: {
  artifact: CanvasArtifact;
  versionCount: number;
  onVersion: (version: number) => void;
  onClose: () => void;
  onFollowUp?: (text: string) => void;
  conversationId?: string;
}) {
  const hasPreview = artifact.kind !== 'code';
  const [tab, setTab] = useState<'preview' | 'source'>('preview');
  const [width, setWidth] = useState(() => {
    try { return clampWidth(Number(localStorage.getItem(WIDTH_KEY)) || 460); }
    catch { return 460; }
  });
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const panelElRef = useRef<HTMLElement>(null);
  const drag = useRef(false);
  const dragWidthRef = useRef(width);
  const dragRafRef = useRef<number | null>(null);
  const pendingDragWidthRef = useRef<number | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fullscreenBtnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => () => {
    if (dragRafRef.current !== null) cancelAnimationFrame(dragRafRef.current);
    clearTimeout(timer.current);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (fullscreen) {
      if (typeof dialog.showModal === 'function') {
        if (!dialog.open) dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }, [fullscreen]);

  const closeFullscreen = () => {
    setFullscreen(false);
    requestAnimationFrame(() => fullscreenBtnRef.current?.focus());
  };

  // Escape dismisses fullscreen first, otherwise closes the canvas drawer.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (fullscreen) {
        event.preventDefault();
        closeFullscreen();
      } else {
        if (document.querySelector('dialog[open], [role="dialog"], .app-menu[open]')) return;
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [fullscreen, onClose]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(artifact.code);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch { /* Clipboard unavailable. */ }
  };

  const commitWidth = (next: number) => {
    const clamped = clampWidth(next);
    dragWidthRef.current = clamped;
    setWidth(clamped);
    try { localStorage.setItem(WIDTH_KEY, String(clamped)); } catch { /* ignore */ }
  };
  const finishDrag = () => {
    if (!drag.current) return;
    drag.current = false;
    if (dragRafRef.current !== null) {
      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    if (pendingDragWidthRef.current !== null) {
      dragWidthRef.current = pendingDragWidthRef.current;
      pendingDragWidthRef.current = null;
    }
    commitWidth(dragWidthRef.current);
  };

  const shownTab = hasPreview ? tab : 'source';
  const previewLabel = artifact.kind === 'openui' || artifact.kind === 'knowledge' ? 'Rendered' : 'Preview';
  const allowHtmlScripts = !isSvgPreview(artifact.title, undefined, artifact.language);

  return <aside ref={panelElRef} className="canvas-panel" style={{ '--canvas-w': `${width}px` } as React.CSSProperties} aria-label={`Canvas: ${artifact.title}`}>
    <div
      className="canvas-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize canvas"
      tabIndex={0}
      onKeyDown={event => {
        if (event.key === 'ArrowLeft') { event.preventDefault(); commitWidth(width + 24); }
        if (event.key === 'ArrowRight') { event.preventDefault(); commitWidth(width - 24); }
      }}
      onPointerDown={event => {
        drag.current = true;
        dragWidthRef.current = width;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        if (!drag.current) return;
        pendingDragWidthRef.current = clampWidth(window.innerWidth - event.clientX);
        if (dragRafRef.current === null) {
          dragRafRef.current = requestAnimationFrame(() => {
            dragRafRef.current = null;
            if (pendingDragWidthRef.current === null) return;
            dragWidthRef.current = pendingDragWidthRef.current;
            pendingDragWidthRef.current = null;
            panelElRef.current?.style.setProperty('--canvas-w', `${dragWidthRef.current}px`);
          });
        }
      }}
      onPointerUp={event => {
        finishDrag();
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
    />
    <header className="canvas-header">
      <div className="canvas-title">
        <strong>{artifact.title}</strong>
        <small>{artifact.kind === 'openui' ? 'Generative UI' : artifact.kind === 'knowledge' ? `Knowledge · ${formatKnowledgeLanguage(artifact.language)}` : artifact.language || 'code'}</small>
      </div>
      <button className="icon-button" aria-label="Close canvas" title="Close canvas" onClick={onClose}><X size={16} /></button>
    </header>
    <div className="canvas-toolbar">
      {hasPreview && <div role="group" aria-label="Canvas view" className="canvas-tabs">
        <button className="secondary" aria-pressed={shownTab === 'preview'} onClick={() => setTab('preview')}>{previewLabel}</button>
        <button className="secondary" aria-pressed={shownTab === 'source'} onClick={() => setTab('source')}>Source</button>
      </div>}
      {versionCount > 1 && <div className="canvas-versions" aria-label={`Version ${artifact.version} of ${versionCount}`}>
        <button className="icon-button" aria-label="Previous version" disabled={artifact.version <= 1} onClick={() => onVersion(artifact.version - 1)}><ChevronLeft size={15} /></button>
        <span aria-hidden="true">{artifact.version} / {versionCount}</span>
        <button className="icon-button" aria-label="Next version" disabled={artifact.version >= versionCount} onClick={() => onVersion(artifact.version + 1)}><ChevronRight size={15} /></button>
      </div>}
      <button className="secondary canvas-copy" onClick={() => void copy()} aria-label="Copy source" title="Copy source">
        {copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}{copied ? 'Copied!' : 'Copy'}
      </button>
      {hasPreview && (
        <button
          ref={fullscreenBtnRef}
          className="icon-button"
          aria-label="Full-screen canvas"
          title="Open in full-screen"
          onClick={() => setFullscreen(true)}
        >
          <Maximize2 size={14} />
        </button>
      )}
    </div>
    <div className="canvas-body">
      {shownTab === 'preview' && artifact.kind === 'openui' && (
        <Suspense fallback={<pre className="canvas-source"><code>{artifact.code}</code></pre>}>
          <div className="canvas-genui"><GenUiSurface code={artifact.code} onFollowUp={onFollowUp} /></div>
        </Suspense>
      )}
      {shownTab === 'preview' && artifact.kind === 'knowledge' && (
        <Suspense fallback={<pre className="canvas-source"><code>{artifact.code}</code></pre>}>
          <div className="canvas-genui">
            <KnowledgeArtifactBlock
              language={artifact.language}
              code={artifact.code}
              title={artifact.title}
              expanded
              conversationId={conversationId}
              messageId={artifact.messageId}
              onFollowUp={onFollowUp}
            />
          </div>
        </Suspense>
      )}
      {shownTab === 'preview' && artifact.kind === 'html' && (
        <HtmlPreviewFrame
          code={artifact.code}
          title={artifact.title}
          className="canvas-frame"
          allowScripts={allowHtmlScripts}
        />
      )}
      {shownTab === 'source' && <pre className="canvas-source" tabIndex={0}><code>{artifact.code}</code></pre>}
    </div>
    {fullscreen && (
      <dialog
        ref={dialogRef}
        className="kw-fullscreen-dialog"
        aria-modal="true"
        aria-label={`Full-screen: ${artifact.title}`}
        onCancel={(e) => {
          e.preventDefault();
          e.stopPropagation();
          closeFullscreen();
        }}
        onClose={() => closeFullscreen()}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) closeFullscreen();
        }}
      >
        <div className="kw-fullscreen-modal" onMouseDown={(e) => e.stopPropagation()}>
          <header className="kw-fullscreen-header">
            <div className="kw-fullscreen-title-group">
              <span className="kw-kind-tag">{artifact.kind === 'knowledge' ? formatKnowledgeLanguage(artifact.language) : artifact.kind}</span>
              <h3>{artifact.title}</h3>
            </div>
            <div className="kw-fullscreen-actions">
              <button
                type="button"
                className="kw-action-btn"
                aria-label="Copy source"
                onClick={() => void copy()}
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
              <button type="button" className="kw-action-btn" aria-label="Close full-screen view" onClick={closeFullscreen}>
                <X size={14} />
                <span>Close</span>
              </button>
            </div>
          </header>
          <div className="kw-fullscreen-body">
            {artifact.kind === 'knowledge' ? (
              <Suspense fallback={<pre className="canvas-source"><code>{artifact.code}</code></pre>}>
                <KnowledgeArtifactBlock
                  language={artifact.language}
                  code={artifact.code}
                  title={artifact.title}
                  expanded
                  conversationId={conversationId}
                  messageId={artifact.messageId}
                  onFollowUp={onFollowUp}
                />
              </Suspense>
            ) : artifact.kind === 'openui' ? (
              <Suspense fallback={<pre className="canvas-source"><code>{artifact.code}</code></pre>}>
                <GenUiSurface code={artifact.code} onFollowUp={onFollowUp} />
              </Suspense>
            ) : (
              <HtmlPreviewFrame
                code={artifact.code}
                title={artifact.title}
                className="canvas-frame"
                allowScripts={allowHtmlScripts}
                showNote={false}
              />
            )}
          </div>
        </div>
      </dialog>
    )}
  </aside>;
}
