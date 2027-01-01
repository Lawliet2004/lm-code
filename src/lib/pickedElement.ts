import { MAX_QUOTE_CHARS } from './quotes';

interface Box { x: number; y: number; width: number; height: number }
/** One element of a page the person pointed at, as `browser_pick.rs` describes it. */
export interface PickedElement {
  tag: string; name: string; selector: string; text: string; role: string; label: string; source: string; html: string;
  components: string[]; styles: Record<string, string>; box: Box; view: Box;
}

/** What a model needs to find the element in the code. The first line names it. */
export function describeElements(elements: readonly PickedElement[], url: string): string {
  const page = url.replace(/[?#].*$/, '');
  const facts = elements.map(element => {
    const { box, view } = element;
    const [first, ...around] = element.components;
    return [
      `${element.name || element.tag} on ${page}`,
      first && `Component: ${first}${around.length ? `, inside ${around.join(', ')}` : ''}`,
      element.source && `Written in: ${element.source}`,
      `Selector: ${element.selector}`,
      element.role && `Role: ${element.role}`, element.label && `Label: ${element.label}`, element.text && `Text: ${element.text}`,
      `Place: ${box.width} × ${box.height} px at ${box.x}, ${box.y} in a page of ${view.width} × ${view.height}`,
      Object.keys(element.styles).length > 0 && `Look: ${Object.entries(element.styles).map(([name, value]) => `${name}: ${value}`).join('; ')}`,
    ].filter(Boolean).join('\n');
  });
  // The markup is the longest part, and the only one that may be cut.
  const room = Math.floor((MAX_QUOTE_CHARS - facts.join('\n').length - elements.length * 12) / Math.max(1, elements.length));
  return facts.map((fact, index) => (room > 60 ? `${fact}\nHTML: ${elements[index].html.length > room ? `${elements[index].html.slice(0, room - 1)}…` : elements[index].html}` : fact)).join('\n\n').slice(0, MAX_QUOTE_CHARS);
}

/** The part of a page picture around the elements, with some room to recognize the place. */
export async function pictureOf(dataUrl: string, elements: readonly PickedElement[]): Promise<string> {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const { view } = elements[0], scale = image.naturalWidth / Math.max(1, view.width), room = 28;
  const left = Math.max(0, Math.min(...elements.map(one => one.box.x)) - room), top = Math.max(0, Math.min(...elements.map(one => one.box.y)) - room);
  const right = Math.min(view.width, Math.max(...elements.map(one => one.box.x + one.box.width)) + room), bottom = Math.min(view.height, Math.max(...elements.map(one => one.box.y + one.box.height)) + room);
  // Scrolled out of view, so the whole page says more.
  if (right - left < 8 || bottom - top < 8) return dataUrl;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((right - left) * scale); canvas.height = Math.round((bottom - top) * scale);
  const context = canvas.getContext('2d');
  if (!context) return dataUrl;
  context.drawImage(image, -left * scale, -top * scale);
  return canvas.toDataURL('image/png');
}
