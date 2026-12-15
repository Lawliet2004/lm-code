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

export function ActivityLabel({ active = true, children }: { active?: boolean; children: string }) {
  return <span ref={active ? pauseHiddenMotion : undefined} className={active ? 'activity-sweep' : undefined}>{children}</span>;
}

export function TerminalCursor() {
  return <span className="terminal-cursor" aria-hidden="true" ref={pauseHiddenMotion} />;
}
