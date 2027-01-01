/**
 * The parts of the window that F6 goes through, in the order they are seen.
 * Each one gives the keyboard back to where it was, or to its first match.
 */
interface Area { at: string; start?: readonly string[] }
const WINDOW: readonly Area[] = [
  { at: '.codex-sidebar:not(.is-collapsed)', start: ['.active-conversation .codex-chat-btn', '.codex-chat-btn'] },
  { at: '.chat-scroll[tabindex]' },
  { at: '.composer-region', start: ['textarea[aria-label="Message"]'] },
  { at: '.workspace-panel:not([hidden])', start: ['[role="tab"][aria-selected="true"]'] },
];
const SETTINGS: readonly Area[] = [
  { at: '.settings-navigation', start: ['[aria-current="page"]'] },
  { at: '.settings-tabs', start: ['[aria-current="page"]', '[aria-selected="true"]'] },
  { at: '.settings-scroll' },
];
const FOCUSABLE = 'button:enabled, input:enabled, textarea:enabled, a[href], [tabindex]:not([tabindex="-1"])';
const last = new WeakMap<Element, HTMLElement>();
const usable = (element: Element | null | undefined): element is HTMLElement => element instanceof HTMLElement && element.isConnected && !element.matches(':disabled') && !element.closest('[hidden], [inert]');

/** Moves the keyboard to the next part. `false` when there is no other one. */
export function stepArea(step: 1 | -1, page: Document = document): boolean {
  const dialogs = [...page.querySelectorAll('dialog[open]')];
  const dialog = dialogs[dialogs.length - 1];
  if (dialog && !dialog.classList.contains('settings-modal')) return false;
  const areas = (dialog ? SETTINGS : WINDOW).flatMap(area => { const element = (dialog ?? page).querySelector(area.at); return usable(element) ? [{ ...area, element }] : []; });
  const here = areas.findIndex(area => area.element.contains(page.activeElement));
  if (areas.length < (here < 0 ? 1 : 2)) return false;
  if (here >= 0) last.set(areas[here].element, page.activeElement as HTMLElement);
  for (let count = 1; count <= areas.length; count++) {
    const { element, start = [] } = areas[(here < 0 && step < 0 ? areas.length - count : here + step * count + areas.length * 2) % areas.length];
    const before = last.get(element);
    const target = [usable(before) && element.contains(before) ? before : undefined, ...start.map(selector => element.querySelector(selector)), element.matches(FOCUSABLE) ? element : undefined, ...element.querySelectorAll(FOCUSABLE)].find(usable);
    target?.focus();
    if (target && page.activeElement === target) return true;
  }
  return false;
}
