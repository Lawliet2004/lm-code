import { useRef, useState } from 'react';
import { Maximize2, RotateCw, X } from 'lucide-react';
import type { BrowserPageMeta } from '../lib/tabLabels';
import { browserTabTooltip, type WorkspaceTab } from '../lib/workspaceTabs';
import { BrowserTabIcon } from './BrowserTabIcon';
import { BrowserPanel } from './LazyBrowserPanel';
import { Section } from './Section';

/** A browser tab that floats over the chat. It can be moved and resized. */
export function FloatingBrowserPreview({
  tab,
  reloadSeq,
  onReload,
  onDock,
  onClose,
  onStateChange,
  onError,
  onAttachImage,
}: {
  tab: WorkspaceTab;
  reloadSeq: number;
  onReload: () => void;
  onDock: () => void;
  onClose: () => void;
  onStateChange: (meta: BrowserPageMeta) => void;
  onError: (message: string) => void;
  onAttachImage?: (attachment: { name: string; dataUrl: string }) => void;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 360, height: 240 });
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const dragRef = useRef<{ mode: 'move' | 'resize'; pointerId: number; startX: number; startY: number; origLeft: number; origTop: number; origW: number; origH: number } | null>(null);

  const clampRect = (left: number, top: number, width: number, height: number) => {
    const parent = cardRef.current?.parentElement;
    const maxW = parent ? Math.max(260, Math.min(760, parent.clientWidth - 24)) : 760;
    const maxH = parent ? Math.max(170, Math.min(560, parent.clientHeight - 24)) : 560;
    const nextW = Math.round(Math.max(260, Math.min(maxW, width)));
    const nextH = Math.round(Math.max(170, Math.min(maxH, height)));
    const maxLeft = parent ? Math.max(12, parent.clientWidth - nextW - 12) : Math.max(12, left);
    const maxTop = parent ? Math.max(12, parent.clientHeight - nextH - 12) : Math.max(12, top);
    return {
      left: Math.round(Math.max(12, Math.min(maxLeft, left))),
      top: Math.round(Math.max(12, Math.min(maxTop, top))),
      width: nextW,
      height: nextH,
    };
  };

  const beginDrag = (mode: 'move' | 'resize', event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
    const card = cardRef.current;
    const parent = card?.parentElement;
    if (!card || !parent) return;
    event.preventDefault();
    const cardRect = card.getBoundingClientRect();
    const parentRect = parent.getBoundingClientRect();
    dragRef.current = {
      mode,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origLeft: cardRect.left - parentRect.left,
      origTop: cardRect.top - parentRect.top,
      origW: cardRect.width,
      origH: cardRect.height,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onDragMove = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (drag.mode === 'move') {
      const next = clampRect(drag.origLeft + dx, drag.origTop + dy, drag.origW, drag.origH);
      setPos({ left: next.left, top: next.top });
    } else {
      const next = clampRect(drag.origLeft + dx, drag.origTop + dy, drag.origW - dx, drag.origH - dy);
      setPos({ left: next.left, top: next.top });
      setSize({ width: next.width, height: next.height });
    }
  };

  const endDrag = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <section
      ref={cardRef}
      className="floating-preview-card"
      aria-label={`Floating preview: ${tab.title}`}
      style={{
        width: `${size.width}px`,
        height: `${size.height}px`,
        ...(pos ? { left: `${pos.left}px`, top: `${pos.top}px`, right: 'auto', bottom: 'auto' } : {}),
      }}
    >
      <div
        className="floating-preview-resize"
        aria-hidden="true"
        onPointerDown={e => beginDrag('resize', e)}
        onPointerMove={onDragMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
      />
      <header
        className="floating-preview-header"
        onPointerDown={e => beginDrag('move', e)}
        onPointerMove={onDragMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
      >
        <BrowserTabIcon
          url={tab.url}
          linkKind={tab.linkKind}
          favicon={tab.favicon}
          loading={tab.loading}
          size={12}
          className="floating-preview-icon"
          faviconClassName="floating-preview-favicon"
        />
        <span className="floating-preview-title" title={browserTabTooltip(tab, false)}>{tab.title}</span>
        <div className="floating-preview-actions">
          <button type="button" className="icon-button" aria-label="Reload floating preview" title="Reload" disabled={!tab.url} onClick={onReload}>
            <RotateCw size={12} />
          </button>
          <button type="button" className="icon-button" aria-label="Open preview in panel" title="Expand to panel" onClick={onDock}>
            <Maximize2 size={12} />
          </button>
          <button type="button" className="icon-button" aria-label="Close floating preview" title="Close preview" onClick={onClose}>
            <X size={13} />
          </button>
        </div>
      </header>
      <div className="floating-preview-body">
        <Section name={tab.title}>
          <BrowserPanel
            tabId={tab.id}
            initialUrl={tab.url}
            linkKind={tab.linkKind}
            navigationRequest={tab.navRequest}
            floating
            reloadSeq={reloadSeq}
            onError={onError}
            onStateChange={onStateChange}
            onAttachImage={onAttachImage}
          />
        </Section>
      </div>
    </section>
  );
}
