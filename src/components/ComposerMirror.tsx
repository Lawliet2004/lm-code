import { memo, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { composerSegments } from '../lib/composerMarkup';

/** Draws the draft behind the message box with its Markdown styled. The box
 * itself keeps the caret, the selection and the text. */
export const ComposerMirror = memo(function ComposerMirror({ text, input }: { text: string; input: RefObject<HTMLTextAreaElement | null> }) {
  const mirror = useRef<HTMLDivElement>(null);
  const segments = useMemo(() => composerSegments(text), [text]);
  useLayoutEffect(() => {
    const box = input.current;
    const drawn = mirror.current;
    if (!box || !drawn) return;
    const follow = () => {
      const { font, letterSpacing, padding } = getComputedStyle(box);
      // A scrollbar takes room from the text.
      Object.assign(drawn.style, { font, letterSpacing, padding, width: `${box.clientWidth}px` });
      drawn.scrollTop = box.scrollTop;
    };
    follow();
    box.addEventListener('scroll', follow, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(follow) : null;
    observer?.observe(box);
    return () => { box.removeEventListener('scroll', follow); observer?.disconnect(); };
  }, [input, text]);
  return <div ref={mirror} className="composer-mirror" aria-hidden="true">
    {segments.map((segment, index) => segment.kind === 'text' ? segment.text : <span key={index} data-mark={segment.kind}>{segment.text}</span>)}
    {/* A last empty line has a height in the box as well. */}
    {'\u200b'}
  </div>;
});
