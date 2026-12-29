import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { flushSync } from 'react-dom';
import { canAnimate, motionDuration } from '../lib/motion';

const EASE = 'cubic-bezier(.22, .8, .24, 1)';

/** A native `<details>` that grows and shrinks when the user toggles it.
 *
 * `<details>` drops its content the moment `open` is removed, so CSS alone can
 * animate opening but not closing. While closing, `open` stays on the element
 * and `data-closing` marks it, letting the arrow turn at once.
 *
 * Only a click animates. Rows opened by the app (a search hit, an approval)
 * settle in a single layout pass so scrolling to them stays accurate. */
export function Disclosure({ open, onOpenChange, onClick, children, ...rest }: Omit<ComponentProps<'details'>, 'open' | 'onToggle' | 'ref'> & {
  open: boolean;
  /** Receives the requested state. Leaving `open` unchanged declines it. */
  onOpenChange: (open: boolean) => void;
}) {
  const node = useRef<HTMLDetailsElement>(null);
  const from = useRef<number | null>(null);
  const running = useRef<Animation | null>(null);
  const [closing, setClosing] = useState(false);

  useLayoutEffect(() => {
    const details = node.current;
    const height = from.current;
    from.current = null;
    if (!details || height === null) {
      setClosing(false);
      return;
    }
    running.current?.cancel();
    const summary = details.querySelector(':scope > summary');
    const to = open || !summary ? details.offsetHeight
      : summary.getBoundingClientRect().bottom - details.getBoundingClientRect().top;
    details.dataset.moving = '';
    const animation = details.animate({ height: [`${height}px`, `${to}px`] },
      { duration: motionDuration(open ? 200 : 150), easing: EASE, fill: 'forwards' });
    running.current = animation;
    animation.onfinish = () => {
      // Remove the content before releasing the height, or it flashes back.
      flushSync(() => setClosing(false));
      animation.cancel();
      delete details.dataset.moving;
      running.current = null;
    };
  }, [open]);
  useLayoutEffect(() => () => running.current?.cancel(), []);

  return <details {...rest} ref={node} open={open || closing} data-closing={!open && closing || undefined}
    onToggle={event => {
      // Find-in-page can open a row without a click.
      const shown = event.currentTarget.open;
      if (event.target === event.currentTarget && !closing && shown !== open) onOpenChange(shown);
    }}
    onClick={event => {
      onClick?.(event);
      const target = event.target as Element;
      const summary = target.closest('summary');
      if (event.defaultPrevented || summary?.parentElement !== event.currentTarget || target.closest('button, a')) return;
      event.preventDefault();
      if (canAnimate()) {
        from.current = event.currentTarget.getBoundingClientRect().height;
        setClosing(open);
        // Forget the height if the change is declined.
        setTimeout(() => { from.current = null; });
      }
      onOpenChange(!open);
    }}>{children}</details>;
}
