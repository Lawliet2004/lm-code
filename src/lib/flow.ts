/** Characters per millisecond a reader still sees as flowing. */
const FASTEST = 3.2;
/** However much arrives at once, it is on screen after this long. */
const LONGEST = 900;
/** What is left when the text ends is shown in about this time. */
const FINISH = 240;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Models send text in bursts: a few letters every 30 ms, or half a paragraph
 * every 400. This spreads each burst over the time until the next one is due, so
 * it reaches the screen at an even pace whatever the size of the pieces. */
export class Flow {
  private target: number;
  private speed = 0;
  private gap = 160;
  private arrived?: number;
  private moved?: number;
  constructor(private position = 0) { this.target = position; }

  receive(length: number, now: number, ended = false) {
    this.advance(now);
    if (length > this.target) {
      if (this.arrived !== undefined) this.gap = this.gap * .6 + clamp(now - this.arrived, 16, 900) * .4;
      this.arrived = now;
      this.target = length;
    }
    const waiting = this.target - this.position;
    const time = clamp(ended ? FINISH : this.gap * 1.25, 90, 650);
    this.speed = waiting / Math.min(LONGEST, Math.max(time, waiting / FASTEST));
  }

  /** How many characters to show at this moment. */
  advance(now: number): number {
    if (this.moved !== undefined) this.position = Math.min(this.target, this.position + this.speed * Math.max(0, now - this.moved));
    this.moved = now;
    return this.position;
  }
}

/** The longest run without a space that is held back to keep a word whole. */
const LONGEST_WORD = 24;

/** The last place up to `end` where text can stop without cutting a word, which
 * would make it jump to the next line as it grows. */
export function wordEnd(text: string, end: number): number {
  const at = Math.floor(end);
  if (at >= text.length) return text.length;
  for (let index = at; index > Math.max(0, at - LONGEST_WORD); index--) if (/\s/.test(text[index])) return index;
  // No spaces: a long address, or a script that does not use them. Keep pairs whole.
  if (at <= LONGEST_WORD && !/[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/.test(text.slice(0, at))) return 0;
  return /[\uD800-\uDBFF]/.test(text[at - 1] ?? '') ? at - 1 : at;
}
