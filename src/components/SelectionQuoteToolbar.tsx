import { memo, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { normalizeQuotedText } from '../lib/quotes';

interface Props {
  containerRef: RefObject<HTMLElement | null>;
  scrollRef?: RefObject<HTMLElement | null>;
  conversationKey?: string;
  onQuote: (text: string) => void;
  onSideQuestion?: (text: string) => void;
}

interface SelectionState {
  text: string;
  anchorLeft: number;
  anchorRight: number;
  anchorTop: number;
  anchorBottom: number;
}

const EXCLUDED_SELECTOR = 'input, textarea, [contenteditable="true"], [contenteditable=""], .message-edit-form, .message-actions, .message-user-meta';

function elementForNode(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

function getSelectionRect(range: Range, fallbackEl: Element): DOMRect {
  if (typeof range.getClientRects === 'function') {
    const rects = Array.from(range.getClientRects()).filter(r => r.width > 0 || r.height > 0);
    if (rects.length > 0) {
      return rects[rects.length - 1];
    }
  }
  if (typeof range.getBoundingClientRect === 'function') {
    return range.getBoundingClientRect();
  }
  return fallbackEl.getBoundingClientRect();
}

export const SelectionQuoteToolbar = memo(function SelectionQuoteToolbar({
  containerRef,
  scrollRef,
  conversationKey,
  onQuote,
  onSideQuestion,
}: Props) {
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const selectionRef = useRef<SelectionState | null>(null);
  selectionRef.current = selection;

  const isMac = isMacPlatform();
  const quoteShortcut = isMac ? '⌘L' : 'Ctrl+L';
  const sideShortcut = isMac ? '⌘E' : 'Ctrl+E';

  const clearSelection = useCallback(() => {
    setSelection(null);
    setCoords(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      /* Ignore selection clear failures in restricted contexts. */
    }
  }, []);

  const readTranscriptSelection = useCallback((): SelectionState | null => {
    const container = containerRef.current;
    if (!container) return null;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

    const text = normalizeQuotedText(sel.toString());
    if (!text) return null;

    const range = sel.getRangeAt(0);
    const startEl = elementForNode(range.startContainer);
    const endEl = elementForNode(range.endContainer);
    const commonEl = elementForNode(range.commonAncestorContainer);
    if (!startEl || !endEl || !commonEl) return null;

    if (!container.contains(startEl) || !container.contains(endEl)) return null;
    if (startEl.closest(EXCLUDED_SELECTOR) || endEl.closest(EXCLUDED_SELECTOR)) return null;
    if (!startEl.closest('.message') && !endEl.closest('.message') && !commonEl.closest('.message')) return null;

    const rect = getSelectionRect(range, endEl);
    const scrollEl = scrollRef?.current;
    if (scrollEl && (rect.width > 0 || rect.height > 0)) {
      const bounds = scrollEl.getBoundingClientRect();
      if (bounds.height > 0 && (rect.bottom < bounds.top || rect.top > bounds.bottom)) {
        return null;
      }
    }

    return {
      text,
      anchorLeft: rect.left,
      anchorRight: rect.right,
      anchorTop: rect.top,
      anchorBottom: rect.bottom,
    };
  }, [containerRef, scrollRef]);

  const syncSelection = useCallback(() => {
    const next = readTranscriptSelection();
    setSelection(next);
    if (!next) setCoords(null);
  }, [readTranscriptSelection]);

  const triggerQuote = useCallback(() => {
    const current = selectionRef.current ?? readTranscriptSelection();
    if (!current) return;
    clearSelection();
    onQuote(current.text);
  }, [clearSelection, onQuote, readTranscriptSelection]);

  const triggerSideQuestion = useCallback(() => {
    if (!onSideQuestion) return;
    const current = selectionRef.current ?? readTranscriptSelection();
    if (!current) return;
    clearSelection();
    onSideQuestion(current.text);
  }, [clearSelection, onSideQuestion, readTranscriptSelection]);

  useEffect(() => {
    setSelection(null);
    setCoords(null);
  }, [conversationKey]);

  const callbacksRef = useRef({ onQuote, onSideQuestion });
  callbacksRef.current = { onQuote, onSideQuestion };

  useEffect(() => {
    let frame: number | null = null;
    const scheduleSync = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = null;
        syncSelection();
      });
    };
    const schedulePassiveSync = () => {
      if (!selectionRef.current && (window.getSelection()?.isCollapsed ?? true)) return;
      scheduleSync();
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (toolbarRef.current?.contains(event.target as Node)) return;
      setSelection(null);
      setCoords(null);
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Shift' || event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') {
        scheduleSync();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && selectionRef.current) {
        setSelection(null);
        setCoords(null);
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key !== 'l' && key !== 'e') return;
      const current = selectionRef.current ?? readTranscriptSelection();
      if (!current) return;
      if (key === 'l') {
        event.preventDefault();
        event.stopPropagation();
        clearSelection();
        callbacksRef.current.onQuote(current.text);
      } else if (key === 'e' && callbacksRef.current.onSideQuestion) {
        event.preventDefault();
        event.stopPropagation();
        clearSelection();
        callbacksRef.current.onSideQuestion(current.text);
      }
    };

    document.addEventListener('mouseup', scheduleSync);
    document.addEventListener('keyup', handleKeyUp);
    document.addEventListener('selectionchange', scheduleSync);
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', schedulePassiveSync);

    const scrollEl = scrollRef?.current;
    scrollEl?.addEventListener('scroll', schedulePassiveSync, { passive: true });

    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      document.removeEventListener('mouseup', scheduleSync);
      document.removeEventListener('keyup', handleKeyUp);
      document.removeEventListener('selectionchange', scheduleSync);
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', schedulePassiveSync);
      scrollEl?.removeEventListener('scroll', schedulePassiveSync);
    };
  }, [clearSelection, readTranscriptSelection, scrollRef, syncSelection]);

  useLayoutEffect(() => {
    if (!selection) {
      setCoords(null);
      return;
    }
    const el = toolbarRef.current;
    const width = el?.offsetWidth || (onSideQuestion ? 256 : 112);
    const height = el?.offsetHeight || 34;
    const margin = 12;
    const gap = 8;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;

    const preferredLeft = selection.anchorRight > 0 ? selection.anchorRight - width + 16 : selection.anchorLeft;
    const left = Math.max(margin, Math.min(preferredLeft, vw - width - margin));

    const belowTop = selection.anchorBottom + gap;
    const aboveTop = selection.anchorTop - height - gap;
    const top = belowTop + height <= vh - margin
      ? Math.max(margin, belowTop)
      : Math.max(margin, aboveTop);

    setCoords({ left, top });
  }, [selection, onSideQuestion]);

  if (!selection) return null;

  return (
    <div
      ref={toolbarRef}
      className="selection-quote-toolbar"
      role="toolbar"
      aria-label="Message selection actions"
      style={coords ? { left: `${coords.left}px`, top: `${coords.top}px` } : { left: '-9999px', top: '-9999px' }}
      onMouseDown={event => event.preventDefault()}
    >
      <button
        type="button"
        className="selection-quote-btn"
        onClick={triggerQuote}
        title={`Quote in chat (${quoteShortcut})`}
      >
        <span>Quote</span>
        <kbd>{quoteShortcut}</kbd>
      </button>
      {onSideQuestion && (
        <>
          <span className="selection-quote-divider" aria-hidden="true" />
          <button
            type="button"
            className="selection-quote-btn"
            onClick={triggerSideQuestion}
            title={`Ask a side question (${sideShortcut})`}
          >
            <span>Side Question</span>
            <kbd>{sideShortcut}</kbd>
          </button>
        </>
      )}
    </div>
  );
});
