import { useEffect, useReducer, useRef } from 'react';
import { Flow, wordEnd } from '../lib/flow';
import { canAnimate } from '../lib/motion';

/** Words join the text at most this often. The page glides between them at the
 * full frame rate, and drawing more of them costs twice as much for no gain. */
const BETWEEN = 30;
/** How long a text may be off screen while it moves to another place. */
const HANDOVER = 150;
/** The text that is flowing now. When a step begins, the sentence before it
 * moves into the work log, and goes on from here instead of starting over. */
let flowing: { shown: string; at: number } | undefined;

function takeOver(text: string): number {
  const shown = flowing && performance.now() - flowing.at < HANDOVER ? flowing.shown.trim() : '';
  return shown && text.startsWith(shown) ? shown.length : text.length;
}

/** The part of a growing text to show now. `fresh` says that it only just
 * started, so what is already there has not been on screen yet. */
export function useFlow(text: string, live: boolean, fresh = false): string {
  const state = useRef<{ text: string; cut: number; flow: Flow; painted: number; live: boolean }>(null);
  const [, paint] = useReducer((count: number) => count + 1, 0);
  if (!state.current) {
    const cut = !canAnimate() ? text.length : live ? fresh ? 0 : text.length : takeOver(text);
    state.current = { text, cut, flow: new Flow(cut), painted: 0, live };
  }
  const current = state.current;
  if (current.text !== text) {
    // Text nobody watches just changes. Text that was taken back stays gone.
    // Anything else that does not continue is new.
    const cut = !live && !current.live ? text.length : text.startsWith(current.text.slice(0, current.cut)) ? current.cut : current.text.startsWith(text) ? text.length : 0;
    if (cut !== current.cut) { current.cut = cut; current.flow = new Flow(cut); }
    current.text = text;
  }
  current.live = live;
  useEffect(() => {
    if (current.cut >= text.length) return;
    if (!canAnimate()) { current.cut = text.length; paint(); return; }
    current.flow.receive(text.length, performance.now(), !live);
    let frame = requestAnimationFrame(function step(now) {
      const position = current.flow.advance(now);
      const cut = position < text.length && now - current.painted < BETWEEN ? current.cut : wordEnd(text, position);
      if (cut > current.cut) {
        current.cut = cut;
        current.painted = now;
        flowing = cut < text.length ? { shown: text.slice(0, cut), at: now } : undefined;
        paint();
      }
      if (cut < text.length) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [text, live, current]);
  return current.cut >= text.length || !canAnimate() ? text : text.slice(0, current.cut);
}
