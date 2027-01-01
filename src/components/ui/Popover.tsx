import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import './ui.css';

const GAP = 6;
const EDGE = 8;
const FOCUSABLE = 'button:enabled, input:enabled, select:enabled, textarea:enabled, a[href], [tabindex]:not([tabindex="-1"])';
let layers = 0;

interface Props {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<HTMLElement | null>;
  children: ReactNode;
  id?: string;
  role?: string;
  label?: string;
  className?: string;
  align?: 'start' | 'end';
  side?: 'bottom' | 'top';
  /** Never narrower than the element it belongs to. */
  matchWidth?: boolean;
  /** Leave the focus where it is, for lists driven from their trigger. */
  keepFocus?: boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}

/**
 * A menu or panel next to its trigger. It is drawn in the dialog around the
 * trigger, or in the page, because scroll areas and dialogs clip their children.
 */
export function Popover({ open, onClose, anchor, children, id, role, label, className = '', align = 'start', side = 'bottom', matchWidth, keepFocus, onKeyDown }: Props) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' });
  const panel = useRef<HTMLDivElement>(null);
  const layer = useRef(0);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    if (!open) { setHost(null); setStyle({ visibility: 'hidden' }); return; }
    layer.current = ++layers;
    setHost(anchor.current?.closest<HTMLElement>('dialog[open]') ?? document.body);
  }, [open, anchor]);

  const place = useCallback(() => {
    const trigger = anchor.current;
    const box = panel.current;
    if (!trigger || !box || !host) return;
    const inPage = host === document.body;
    const at = trigger.getBoundingClientRect();
    const frame = inPage ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight } : host.getBoundingClientRect();
    const originX = inPage ? 0 : frame.left + host.clientLeft;
    const originY = inPage ? 0 : frame.top + host.clientTop;
    const below = frame.bottom - at.bottom - GAP - EDGE;
    const above = at.top - frame.top - GAP - EDGE;
    box.style.maxHeight = '';
    const height = box.scrollHeight + 2;
    const width = Math.max(box.offsetWidth, matchWidth ? at.width : 0);
    const down = side === 'bottom' ? height <= below || below >= above : !(height <= above || above >= below);
    const wanted = align === 'end' ? at.right - width : at.left;
    const left = Math.max(frame.left + EDGE, Math.min(wanted, frame.right - width - EDGE));
    setStyle({
      position: inPage ? 'fixed' : 'absolute',
      left: left - originX,
      ...(down ? { top: at.bottom + GAP - originY } : { top: Math.max(frame.top + EDGE, at.top - GAP - Math.min(height, above)) - originY }),
      maxHeight: Math.max(120, down ? below : above),
      ...(matchWidth && { minWidth: at.width }),
    });
  }, [host, anchor, align, side, matchWidth]);

  useLayoutEffect(() => { if (host) place(); }, [host, place]);

  useEffect(() => {
    if (!host) return;
    const box = panel.current;
    if (!keepFocus && box) (box.querySelector<HTMLElement>('[data-autofocus]') ?? box.querySelector<HTMLElement>(FOCUSABLE) ?? box).focus({ preventScroll: true });
    // Panels opened from this one are drawn beside it, not inside it.
    const inside = (target: EventTarget | null) => target instanceof Element && (anchor.current?.contains(target)
      || Number(target.closest<HTMLElement>('.ui-popover')?.dataset.layer ?? 0) >= layer.current);
    const pointer = (event: PointerEvent) => { if (!inside(event.target)) close.current(); };
    const keydown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      const top = Math.max(...[...document.querySelectorAll<HTMLElement>('.ui-popover')].map(item => Number(item.dataset.layer)));
      if (top !== layer.current) return;
      // The dialog around this would close too.
      event.preventDefault();
      event.stopPropagation();
      close.current();
    };
    const scroll = (event: Event) => { if (event.target instanceof Node && anchor.current && event.target.contains(anchor.current)) place(); };
    document.addEventListener('pointerdown', pointer, true);
    document.addEventListener('keydown', keydown, true);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', place);
    const observer = typeof ResizeObserver === 'function' && box ? new ResizeObserver(place) : null;
    if (box) observer?.observe(box);
    return () => {
      document.removeEventListener('pointerdown', pointer, true);
      document.removeEventListener('keydown', keydown, true);
      document.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', place);
      observer?.disconnect();
      if (!keepFocus && box?.contains(document.activeElement)) anchor.current?.focus({ preventScroll: true });
    };
  }, [host, anchor, keepFocus, place]);

  if (!open || !host) return null;
  return createPortal(
    <div ref={panel} id={id} role={role} aria-label={label} className={`ui-popover ${className}`} data-layer={layer.current}
      tabIndex={-1} style={style} onKeyDown={onKeyDown}>{children}</div>,
    host,
  );
}

/** Up and Down move through the enabled buttons of a menu. */
export function menuKeys(event: KeyboardEvent<HTMLElement>) {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (!step && event.key !== 'Home' && event.key !== 'End') return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')];
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
    : index < 0 ? (step > 0 ? 0 : items.length - 1) : (index + step + items.length) % items.length;
  items[next].focus();
}
