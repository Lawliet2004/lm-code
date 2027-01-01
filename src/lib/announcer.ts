/** Text for screen readers, spoken in the order it is given. */
type Listener = (text: string) => void;
const listeners = new Set<Listener>();

export function announce(text: string) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean) for (const listener of listeners) listener(clean);
}
export function onAnnounce(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
