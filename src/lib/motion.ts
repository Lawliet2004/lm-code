import { prefersReducedMotion } from './appearance';

/** Script-driven motion needs the Web Animations API and the user's consent. */
export function canAnimate(): boolean {
  return typeof Element.prototype.animate === 'function' && !prefersReducedMotion();
}

/** Match the `--motion-scale` token so scripted and CSS motion share a speed. */
export function motionDuration(ms: number): number {
  const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion-scale'));
  return ms * (Number.isFinite(scale) ? scale : 1);
}

/** Run a callback once an element's finite animations have settled, so a
 * measurement sees the final layout and not the first frame of a transition. */
export function afterMotion(element: Element, callback: () => void) {
  const running = (element.getAnimations?.({ subtree: true }) ?? [])
    .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime as number));
  if (!running.length) callback();
  else void Promise.allSettled(running.map(animation => animation.finished)).then(callback);
}
