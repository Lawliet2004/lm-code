import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';

interface PopoverFitOptions {
  open: boolean;
  triggerRef: RefObject<HTMLElement | null>;
  popoverRef: RefObject<HTMLElement | null>;
  boundsSelector: string;
  preferredHeight?: number;
  minHeight?: number;
  edgePadding?: number;
  triggerGap?: number;
}

/**
 * Keeps an upward-anchored popover cleanly inside its workspace/panel bounds
 * at any viewport height or zoom level so neither the top nor bottom clips.
 */
export function usePopoverFit({
  open,
  triggerRef,
  popoverRef,
  boundsSelector,
  preferredHeight = 392,
  minHeight = 220,
  edgePadding = 12,
  triggerGap = 8,
}: PopoverFitOptions): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);

  useLayoutEffect(() => {
    if (!open) {
      setStyle(undefined);
      return;
    }

    function measure() {
      const trigger = triggerRef.current;
      const popover = popoverRef.current;
      if (!trigger || !popover) return;
      const offsetParent = popover.offsetParent as HTMLElement | null;
      if (!offsetParent) return;

      const triggerRect = trigger.getBoundingClientRect();
      const parentRect = offsetParent.getBoundingClientRect();
      const boundsEl = popover.closest<HTMLElement>(boundsSelector);
      const boundsRect = boundsEl
        ? boundsEl.getBoundingClientRect()
        : {
            top: 0,
            bottom: window.innerHeight,
            left: 0,
            right: window.innerWidth,
            height: window.innerHeight,
            width: window.innerWidth,
          };

      // Skip measurement in non-layout test environments (jsdom).
      if (boundsRect.height <= 0 || triggerRect.height <= 0 || parentRect.height <= 0) {
        return;
      }

      const maxTotalHeight = Math.max(160, Math.floor(boundsRect.height - edgePadding * 2));
      const targetHeight = Math.min(preferredHeight, maxTotalHeight);

      // Anchor directly above the trigger button (matching the clean toolbar overlap).
      const anchorBottom = Math.round(parentRect.bottom - triggerRect.top + triggerGap);
      const availableAbove = Math.floor(triggerRect.top - triggerGap - (boundsRect.top + edgePadding));

      if (availableAbove >= targetHeight) {
        setStyle({ bottom: `${anchorBottom}px`, height: `${targetHeight}px`, maxHeight: `${targetHeight}px` });
        return;
      }

      const comfortableMin = Math.min(minHeight, maxTotalHeight);
      if (availableAbove >= comfortableMin) {
        setStyle({ bottom: `${anchorBottom}px`, height: `${availableAbove}px`, maxHeight: `${availableAbove}px` });
        return;
      }

      // Extremely tight space above trigger: pin top edge cleanly inside bounds.
      const clampedHeight = Math.min(preferredHeight, maxTotalHeight);
      const popoverBottomY = Math.min(
        boundsRect.bottom - edgePadding,
        boundsRect.top + edgePadding + clampedHeight,
      );
      const actualHeight = Math.max(160, Math.floor(popoverBottomY - (boundsRect.top + edgePadding)));
      const shiftedBottom = Math.round(parentRect.bottom - popoverBottomY);
      setStyle({ bottom: `${shiftedBottom}px`, height: `${actualHeight}px`, maxHeight: `${actualHeight}px` });
    }

    measure();
    window.addEventListener('resize', measure);
    const boundsEl = popoverRef.current?.closest<HTMLElement>(boundsSelector);
    const observer =
      typeof ResizeObserver !== 'undefined' && boundsEl
        ? new ResizeObserver(measure)
        : null;
    if (observer && boundsEl) observer.observe(boundsEl);

    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [open, triggerRef, popoverRef, boundsSelector, preferredHeight, minHeight, edgePadding, triggerGap]);

  return style;
}
