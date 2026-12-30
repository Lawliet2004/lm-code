import { useEffect, useRef, useState, type ReactNode } from 'react';
import { canAnimate } from '../lib/motion';

const MOVING = 280;

/** Lets something grow into the page and fold out of it, so that what stands
 * beside it moves over instead of jumping. What is there from the start is
 * simply there. */
export function Presence({ show, children }: { show: boolean; children: ReactNode }) {
  const atFirst = useRef(show);
  const last = useRef<ReactNode>(children);
  if (show) last.current = children;
  const [present, setPresent] = useState(show);
  const [settled, setSettled] = useState(show);
  useEffect(() => {
    if (!show) atFirst.current = false;
    if (!canAnimate()) { setPresent(show); setSettled(show); return; }
    if (show) setPresent(true); else setSettled(false);
    const timer = setTimeout(() => show ? setSettled(true) : setPresent(false), MOVING);
    return () => clearTimeout(timer);
  }, [show]);
  if (!show && (!present || !canAnimate())) return null;
  // Contents are clipped only while they move. Menus and shadows may reach out later.
  return <div className="presence" data-open={show} data-arriving={show && !atFirst.current && !settled || undefined} inert={!show}><div>{last.current}</div></div>;
}
