/** Builds elements from text, so nothing in a thread can become markup. */
export type Child = Node | string | number | null | undefined | false | readonly Child[];
type Value = string | number | boolean | null | undefined | ((event: Event) => void);

export function h<K extends keyof HTMLElementTagNameMap>(name: K, props?: Record<string, Value> | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(name);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === false || value === null) continue;
    if (typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  add(node, children);
  return node;
}
export function add(node: Node, child: Child) {
  if (child === undefined || child === null || child === false) return;
  if (Array.isArray(child)) for (const one of child as readonly Child[]) add(node, one);
  else node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
}
export function put(place: Element, ...children: Child[]) { place.replaceChildren(); add(place, children); }

const ICONS = { back: 'M15 5l-7 7 7 7', add: 'M12 5v14M5 12h14', send: 'M12 19V5M5 12l7-7 7 7', stop: 'M7 7h10v10H7z' };
export function icon(name: keyof typeof ICONS) {
  const [svg, path] = ['svg', 'path'].map(tag => document.createElementNS('http://www.w3.org/2000/svg', tag));
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', ICONS[name]); svg.append(path);
  return svg;
}
