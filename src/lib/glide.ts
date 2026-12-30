/** Roughly how long the view takes to reach an end that stands still, in ms. */
const EASE = 80;

/** One step of a critically damped spring. It keeps its speed when the target
 * moves, so lines that arrive one after another become one continuous motion. */
export function springStep(position: number, target: number, velocity: number, elapsed: number): [position: number, velocity: number] {
  const omega = 2 / EASE, x = omega * elapsed;
  const decay = 1 / (1 + x + .48 * x * x + .235 * x * x * x);
  const change = position - target;
  const pull = (velocity + omega * change) * elapsed;
  return [target + (change + pull) * decay, (velocity - omega * pull) * decay];
}

/** Scrolls an element to its end and keeps up while the end moves away. */
export class Glide {
  private frame = 0;
  private position = 0;
  private velocity = 0;
  private before = 0;
  private written = 0;

  constructor(private element: HTMLElement, private options: {
    /** Asked before every step. */
    allowed?: () => boolean;
    /** Told about every position this wrote. */
    moved?: (top: number) => void;
    /** Something else moved the view away from the end. The glide stops, unless
     * this returns false because a change of layout did it. */
    taken?: () => boolean | void;
  } = {}) {}

  get active() { return this.frame !== 0; }

  follow() {
    if (this.frame) return;
    this.position = this.written = this.element.scrollTop;
    this.velocity = 0;
    this.before = performance.now();
    this.frame = requestAnimationFrame(this.step);
  }

  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private step = (now: number) => {
    this.frame = 0;
    const { element } = this;
    if (this.options.allowed && !this.options.allowed()) return;
    const end = Math.max(0, element.scrollHeight - element.clientHeight);
    const found = element.scrollTop;
    if (Math.abs(found - this.written) > 2) {
      if (found < end - 2 && this.options.taken?.() !== false) return;
      this.position = found;
      this.velocity = 0;
    }
    // From far away, start one screen before the end.
    this.position = Math.max(this.position, end - element.clientHeight);
    const elapsed = Math.min(64, Math.max(1, now - this.before));
    this.before = now;
    [this.position, this.velocity] = springStep(this.position, end, this.velocity, elapsed);
    if (this.position >= end - .5) { this.position = end; this.velocity = 0; }
    element.scrollTop = this.position;
    this.written = element.scrollTop;
    this.options.moved?.(this.written);
    if (this.position < end) this.frame = requestAnimationFrame(this.step);
  };
}
