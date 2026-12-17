import { render } from '@testing-library/react';
import { useRef } from 'react';
import { describe, expect, it } from 'vitest';
import { usePopoverFit } from './usePopoverFit';

function Harness({
  bounds,
  parent,
  trigger,
  preferredHeight = 392,
  minHeight = 240,
}: {
  bounds: { top: number; bottom: number; height: number };
  parent: { top: number; bottom: number; height: number };
  trigger: { top: number; bottom: number; height: number };
  preferredHeight?: number;
  minHeight?: number;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const style = usePopoverFit({
    open: true,
    triggerRef,
    popoverRef,
    boundsSelector: '.workspace',
    preferredHeight,
    minHeight,
  });

  const makeRect = (r: { top: number; bottom: number; height: number }) =>
    ({ ...r, left: 0, right: 800, width: 800, x: 0, y: r.top, toJSON: () => ({}) }) as DOMRect;

  return (
    <div
      className="workspace"
      ref={el => {
        if (el) el.getBoundingClientRect = () => makeRect(bounds);
      }}
    >
      <div
        className="composer"
        ref={el => {
          if (el) el.getBoundingClientRect = () => makeRect(parent);
        }}
      >
        <div
          data-testid="popover"
          style={style}
          ref={el => {
            popoverRef.current = el;
            if (el) {
              Object.defineProperty(el, 'offsetParent', {
                configurable: true,
                get: () => el.parentElement,
              });
            }
          }}
        />
        <button
          type="button"
          ref={el => {
            triggerRef.current = el;
            if (el) el.getBoundingClientRect = () => makeRect(trigger);
          }}
        >
          Model
        </button>
      </div>
    </div>
  );
}

describe('usePopoverFit', () => {
  it('uses preferred height above the trigger when space permits', () => {
    const { getByTestId } = render(
      <Harness
        bounds={{ top: 42, bottom: 742, height: 700 }}
        parent={{ top: 560, bottom: 680, height: 120 }}
        trigger={{ top: 636, bottom: 668, height: 32 }}
      />,
    );
    const popover = getByTestId('popover');
    expect(popover.style.bottom).toBe('52px');
    expect(popover.style.height).toBe('392px');
  });

  it('clamps height to available space above trigger so the top never clips under the menubar', () => {
    const { getByTestId } = render(
      <Harness
        bounds={{ top: 42, bottom: 562, height: 520 }}
        parent={{ top: 300, bottom: 420, height: 120 }}
        trigger={{ top: 376, bottom: 408, height: 32 }}
      />,
    );
    const popover = getByTestId('popover');
    // availableAbove = 376 - 8 - (42 + 12) = 314px
    expect(popover.style.bottom).toBe('52px');
    expect(popover.style.height).toBe('314px');
  });

  it('shifts downward cleanly on very short viewports so both top and bottom stay inside workspace', () => {
    const { getByTestId } = render(
      <Harness
        bounds={{ top: 42, bottom: 422, height: 380 }}
        parent={{ top: 150, bottom: 270, height: 120 }}
        trigger={{ top: 226, bottom: 258, height: 32 }}
      />,
    );
    const popover = getByTestId('popover');
    // maxTotalHeight = 380 - 24 = 356; popoverBottomY = min(410, 54 + 356) = 410
    // shiftedBottom = 270 - 410 = -140px, height = 356px -> top edge = 410 - 356 = 54px (12px below menubar!)
    expect(popover.style.height).toBe('356px');
    expect(popover.style.bottom).toBe('-140px');
  });
});
