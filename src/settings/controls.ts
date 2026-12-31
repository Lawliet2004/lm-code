import type { Page } from '../components/Sidebar';

/** One control on a settings page that the settings search can open. */
export interface SettingsControl {
  page: Page;
  label: string;
  keywords: string;
  /** The label as the page shows it, when the search needs a clearer name. */
  text?: string;
  /** The tabs or toggles that hide this control, from the outside in. */
  inside?: string | string[];
}

const on = (page: Page, rows: [label: string, keywords: string, more?: Pick<SettingsControl, 'text' | 'inside'>][]): SettingsControl[] =>
  rows.map(([label, keywords, more]) => ({ page, label, keywords, ...more }));

const GENERATION = { inside: 'Generation defaults (API providers)' };
const ADVANCED = { inside: 'Advanced' };
const FINE = { inside: ['Theme', 'Fine-tune colors'] };
const BACKGROUND = { inside: 'Background' };
const TEXT = { inside: 'Text & code' };
const LAYOUT = { inside: 'Layout & motion' };

/** Labels are matched against the text on the page. A test fails when a page
 * renames a control that is listed here. */
export const SETTINGS_CONTROLS: SettingsControl[] = [
  ...on('general', [
    ['Tool approval', 'permissions access ask full'],
    ['Project folder', 'workspace directory'],
  ]),
  ...on('appearance', [
    ['Look', 'theme preset style colors graphite indigo forest', { inside: 'Theme' }],
    ['App color', 'accent theme', { inside: 'Theme' }],
    ['Base palette', 'theme colors custom', FINE],
    ['Workspace tint', 'color background', FINE],
    ['Wallpaper', 'background image picture chat home', BACKGROUND],
    ['Gloss intensity', 'glass blur shine transparency', BACKGROUND],
    ['Syntax palette', 'code highlighting theme colors', TEXT],
    ['Code font', 'monospace typeface editor terminal', TEXT],
    ['Code size', 'font size editor terminal text', TEXT],
    ['Bold keywords', 'syntax code font weight', TEXT],
    ['Italic comments', 'syntax code font style', TEXT],
    ['Chat font', 'typeface text message composer', TEXT],
    ['Text size', 'font size chat bigger smaller', TEXT],
    ['Interface density', 'compact comfortable spacing', LAYOUT],
    ['Chat width', 'wide narrow full column', LAYOUT],
    ['Thinking indicator', 'animation ribbon pulse loader', LAYOUT],
    ['Reduce motion', 'animations accessibility', LAYOUT],
    ['Animation speed', 'motion fast slow', LAYOUT],
  ]),
  ...on('inference', [
    ['Rich text composer', 'markdown formatting'],
    ['Send shortcut', 'enter ctrl newline keyboard'],
    ['Show skills in slash menu', 'commands', ADVANCED],
    ['Follow-up behavior', 'steer queue while running enter'],
    ['Tool calls in chat', 'activity hide zen'],
    ['Screen reader announcements', 'accessibility'],
    ['Screen reader window title', 'accessibility'],
    ['Response presentation', 'visual text auto'],
    ['Default reasoning effort', 'thinking quick think', GENERATION],
    ['Temperature', 'sampling randomness creativity', GENERATION],
    ['Top-P', 'sampling nucleus', GENERATION],
    ['Max response tokens', 'length limit output', GENERATION],
    ['Custom system instructions', 'system prompt', GENERATION],
  ]),
  ...on('threads', [
    ['Add project starts in', 'folder new project location'],
    ['Clone into host folders', 'git ghq github'],
    ['New thread model', 'default provider agent', { text: 'Model' }],
    ['New thread permissions', 'default approval access', { text: 'Permissions' }],
    ['New thread workspace', 'worktree checkout branch default', { text: 'Workspace' }],
    ['Resume after usage limits', 'quota continue automatically'],
    ['Snooze until limits reset', 'quota'],
    ['Auto-settle merged threads', 'pull request archive'],
    ['Auto-settle inactive threads', 'archive idle'],
    ['Days of inactivity before auto-settle', 'idle archive'],
    ['Keep threads with a PR', 'pull request settle'],
    ['Text generation model', 'titles commit messages'],
    ['Auto-generate thread titles', 'naming', ADVANCED],
    ['Max title length', 'naming characters', ADVANCED],
    ['Thread title instructions', 'naming prompt'],
    ['Response streaming', 'live output tokens'],
  ]),
  ...on('voice-agent', [
    ['Global Voice Agent', 'enable dictation speech'],
    ['Voice sign-in source', 'account auth codex chatgpt', { text: 'Sign-in source' }],
    ['Pill style', 'floating voice', { text: 'Style' }],
    ['Pill size', 'floating voice', { text: 'Size' }],
    ['Pill position', 'floating voice screen', { text: 'Position' }],
    ['Hold to talk', 'push shortcut hotkey voice'],
    ['Microphone', 'voice input audio device'],
    ['Dictation language', 'voice speech', { text: 'Language' }],
    ['Remove filler words', 'dictation voice um'],
    ['Default voice workspace', 'project folder tasks', { text: 'Default workspace' }],
    ['Smart project routing', 'voice tasks'],
    ['Keep running in the tray', 'background close quit'],
  ]),
  ...on('browser-use', [
    ['Run browser in the background', 'headless window'],
    ['Browser channel', 'chrome edge chromium', { text: 'Browser' }],
    ['Browser engine package folder', 'path playwright'],
    ['Custom browser executable', 'path chrome'],
  ]),
  ...on('tools', [
    ['Permission mode', 'approval access ask full'],
    ['Local code', 'execution run scripts'],
    ['Daytona cloud code', 'execution sandbox remote'],
    ['Browser use', 'automation websites'],
    ['Computer use', 'desktop control mouse'],
  ]),
  ...on('git', [
    ['Connected accounts', 'github gitlab bitbucket forgejo gitea codeberg azure devops linear jira token sign in host tracker'],
    ['Clone repository', 'copy download git url'],
    ['Author name', 'identity commit user'],
    ['Author email', 'identity commit user'],
    ['Check remotes automatically', 'fetch background sync'],
    ['Default diff layout', 'split unified review'],
    ['Include untracked files when stashing', 'stash new'],
  ]),
  ...on('bash', [['Bash working directory', 'folder shell cwd', { text: 'Default working directory' }], ['Bash timeout', 'seconds limit shell', { text: 'Timeout (seconds)' }]]),
  ...on('python', [
    ['Virtual environment folder', 'venv python interpreter'],
    ['Python timeout', 'seconds limit script', { text: 'Timeout (seconds)' }],
  ]),
  ...on('security', [['Offline mode', 'network internet privacy'], ['Approval policy', 'permissions tools ask']]),
  ...on('maintenance', [
    ['Lightweight startup', 'fast launch performance'],
    ['Restore open editors at startup', 'session tabs files'],
    ['Clear cached UI layout preferences', 'reset'],
    ['Restore default appearance', 'reset theme'],
  ]),
  ...on('storage', [
    ['Message search index', 'disk space rebuild'],
    ['Tool artifacts per thread', 'disk space limit retention'],
    ['Keep newest per thread', 'checkpoint retention snapshots'],
  ]),
  ...on('usage', [['Monthly targets', 'budget spending cost limit']]),
];

/** Best matches first: a word from the label counts for more than a keyword. */
export function matchControls(query: string, limit = 8): SettingsControl[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const ranked: { control: SettingsControl; misses: number }[] = [];
  for (const control of SETTINGS_CONTROLS) {
    const label = control.label.toLowerCase();
    if (!terms.every(term => `${label} ${control.keywords}`.includes(term))) continue;
    ranked.push({ control, misses: terms.filter(term => !label.includes(term)).length });
  }
  return ranked.sort((a, b) => a.misses - b.misses).slice(0, limit).map(item => item.control);
}

const LABELS = 'label, h2, h3, summary, .preference-title, .projects-row-title, .ph-field-label';
const ROWS = '.preference-row, .projects-row, .ph-field-row, .appearance-block, .va-block';
const INPUTS = 'input:not([type="hidden"]), select, textarea, button';

/** The label's own words, without the options or badges inside it. */
const ownText = (node: Element) => Array.from(node.childNodes)
  .map(child => child.nodeType === Node.TEXT_NODE ? child.textContent : '').join('').replace(/\s+/g, ' ').trim();

/** The control's row and input, or nothing while its page is still loading. */
export function findControl(root: Element, control: SettingsControl): { row: HTMLElement; input: HTMLElement | null } | undefined {
  const text = control.text ?? control.label;
  for (const label of root.querySelectorAll<HTMLElement>(LABELS)) {
    if (ownText(label) !== text) continue;
    for (let details = label.closest('details'); details; details = details.parentElement?.closest('details') ?? null) details.open = true;
    const row = label.closest<HTMLElement>(ROWS) ?? label;
    return { row, input: label instanceof HTMLLabelElement && label.control || row.querySelector<HTMLElement>(INPUTS) };
  }
  for (const name of [control.inside ?? []].flat()) {
    const toggle = Array.from(root.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"], [role="tab"][aria-selected="false"]'))
      .find(button => button.textContent?.trim() === name);
    // The page changes first. The caller then looks for the next one.
    if (toggle) { toggle.click(); break; }
  }
  return undefined;
}

const SHOWN_MS = 2000;
/** Pages load their code, and often their values, after they are opened. */
const WAIT_MS = 4000;

/** Scrolls to the control once it is on the page and marks it for a moment. */
export function revealControl(root: Element, control: SettingsControl) {
  let row: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const look = () => {
    const found = findControl(root, control);
    if (!found) return;
    row = found.row;
    clearTimeout(timer);
    observer.disconnect();
    row.scrollIntoView?.({ block: 'center' });
    found.input?.focus({ preventScroll: true });
    row.dataset.settingFound = '';
    timer = setTimeout(() => { delete row?.dataset.settingFound; }, SHOWN_MS);
  };
  const observer = new MutationObserver(look);
  timer = setTimeout(() => observer.disconnect(), WAIT_MS);
  observer.observe(root, { childList: true, subtree: true });
  look();
  return () => { clearTimeout(timer); observer.disconnect(); delete row?.dataset.settingFound; };
}
