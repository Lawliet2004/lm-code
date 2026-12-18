import type { ReactNode } from 'react';
import './ThinkingIndicator.css';

/** React ref shared by live markers, tool labels and the terminal caret. Avoid a render per
 * frame or a timer per row, and stop the CSS loops when out of view. */
export function pauseHiddenMotion(node: HTMLElement | null) {
  if (!node) return;
  let visible = true;
  const update = () => {
    node.style.animationPlayState = visible && !document.hidden ? 'running' : 'paused';
  };
  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  });
  observer?.observe(node);
  document.addEventListener('visibilitychange', update);
  update();
  return () => {
    observer?.disconnect();
    document.removeEventListener('visibilitychange', update);
    node.style.removeProperty('animation-play-state');
  };
}

export function ActivityMarker({ active = true }: { active?: boolean }) {
  return <span className="activity-marker" aria-hidden="true">
    <span ref={active ? pauseHiddenMotion : undefined} data-active={active} />
  </span>;
}

/** Decorative only. The adjacent status or disclosure owns the accessible label. */
export function ThinkingIndicator() {
  return <span className="thinking-indicator" aria-hidden="true" ref={pauseHiddenMotion}>
    <svg viewBox="0 0 32 30" fill="currentColor">
      <g>
        <path opacity=".36" d="M0 15 Q8 31 16 15 T32 15 T48 15 T64 15 V19 Q56 6 48 19 T32 19 T16 19 T0 19Z" />
        <path d="M0 15 Q8 -1 16 15 T32 15 T48 15 T64 15 V19 Q56 32 48 19 T32 19 T16 19 T0 19Z" />
      </g>
      <circle cx="16" cy="15" r="5" />
    </svg>
  </span>;
}

export function isModelActivity(activity?: string, accountName?: string) {
  return !activity || /^(Thinking|Generating response|Streaming response)[….]*$/.test(activity) ||
    Boolean(accountName && activity === `Running ${accountName}…`);
}

export function ActivityLabel({ active = true, children }: { active?: boolean; children: ReactNode }) {
  return <span ref={active ? pauseHiddenMotion : undefined} className={active ? 'activity-sweep' : undefined}>{children}</span>;
}

export function TerminalCursor() {
  return <span className="terminal-cursor" aria-hidden="true" ref={pauseHiddenMotion} />;
}
