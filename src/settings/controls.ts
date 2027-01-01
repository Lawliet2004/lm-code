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

const FINE = { inside: ['Theme', 'Fine-tune colors'] };
const BACKGROUND = { inside: 'Background' };
const TEXT = { inside: 'Text & code' };
const LAYOUT = { inside: 'Layout & motion' };

/** Labels are matched against the text on the page. A test fails when a page
 * renames a control that is listed here. */
export const SETTINGS_CONTROLS: SettingsControl[] = [
  ...on('general', [
    ['A thread needs you', 'notifications alert approval question'],
    ['A response is ready', 'notifications alert done finished'],
    ['A response failed', 'notifications alert error'],
    ['Play a sound', 'notifications beep'],
    ['Show the start of the answer', 'notifications preview privacy lock screen'],
    ['Keep running without a window', 'tray background close hide'],
    ['Quit shortcut', 'hold press twice close exit'],
    ['Ask before quitting while agents work', 'confirm close exit'],
    ['Ask before closing a busy terminal', 'confirm process running'],
    ['Ask before archiving a thread', 'confirm archive'],
    ['Ask before unpinning a thread', 'confirm pin unpin'],
    ['Ask before moving a thread to Trash', 'confirm delete'],
    ['Time', 'clock 12 24 hour format'], ['Pull requests button', 'sidebar navigation hide'], ['Issues button', 'sidebar navigation hide'], ['Usage button', 'sidebar navigation hide'],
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
    ['Send with', 'enter ctrl newline keyboard shortcut'],
    ['Messages while it works', 'steer queue follow-up while running enter'],
    ['Skills in the / menu', 'commands slash'], ['Make large pictures smaller', 'resize image attachment compress'], ['Open files in', 'file links editor vscode panel'],
    ['Tool calls', 'activity hide zen steps'],
    ['Response presentation', 'visual text auto'],
    ['Announcements', 'accessibility screen reader'],
    ['Thread status in the window title', 'accessibility screen reader taskbar'],
    ['Reasoning', 'thinking effort quick think'],
    ['Temperature', 'sampling randomness creativity'],
    ['Top-P', 'sampling nucleus'],
    ['Instructions for every thread', 'system prompt custom instructions'],
  ]),
  ...on('threads', [
    ['Default agent and model', 'new thread provider', { text: 'Agent and model' }],
    ['Model when an account is used up', 'fallback switch usage limit quota reset', { text: 'When its account is used up' }],
    ['New thread permissions', 'default approval access', { text: 'Permissions' }],
    ['Where new threads work', 'worktree checkout branch default workspace', { text: 'Work in' }],
    ['Name threads automatically', 'titles naming generate'],
    ['Model for names', 'titles text generation'],
    ['Longest name', 'title characters length'],
    ['Instructions for names', 'title prompt', { text: 'Instructions' }],
    ['Suggest the next message', 'next prompt suggestion autocomplete ghost tab'],
    ['Open threads at', 'last message scroll position end start'],
    ['Show answers', 'response streaming live output tokens paragraphs'],
    ['Settle merged threads', 'pull request auto-settle archive', { text: 'When its pull requests are merged' }],
    ['Settle quiet threads', 'inactive idle auto-settle archive days', { text: 'When nothing happened for a while' }],
    ['Keep threads with an open pull request', 'settle'],
    ['Snoozing', 'snooze options presets later tomorrow'],
    ['Continue when the limit resets', 'quota usage limits resume automatically'],
    ['Snooze the thread until then', 'quota usage limits'],
  ]),
  ...on('projects', [
    ['Project name', 'rename', { text: 'Name' }],
    ['Project icon', 'picture color', { text: 'Icon' }],
    ['Folder for new projects', 'add project starts in location'],
    ['Sort clones by server and owner', 'git ghq github host folders'],
    ['Archive this project', 'hide'],
    ['Remove this project', 'delete'],
  ]),
  ...on('diffs', [
    ['Diff layout', 'split unified side by side columns review', { text: 'Layout' }],
    ['Diff colors', 'color blind green red blue orange accessibility', { text: 'Colors' }],
    ['Wrap long lines', 'diff word wrap scroll'],
    ['Hide changes in spaces', 'diff whitespace indentation'],
    ['Files in a list', 'diff fold collapse expand viewed'],
  ]),
  ...on('worktrees', [
    ['New threads work in', 'default checkout isolated'],
    ['Worktree folder', 'location directory disk', { text: 'Folder' }],
    ['Branch prefix', 'naming'],
    ['Start from the remote branch', 'fetch origin latest base'],
    ['Submodules', 'recursive git'],
    ['Files to copy along', 'env ignored untracked'],
    ['Clean up merged worktrees', 'delete remove branch', { text: 'When its branch is merged' }],
    ['Clean up inactive worktrees', 'delete remove days', { text: 'When nothing happened in its thread' }],
    ['Always keep worktrees with', 'uncommitted changes protect'],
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
    ['Remove filler words', 'dictation voice um'], ['Your words', 'dictionary dictation voice names spelling vocabulary'],
    ['Default voice workspace', 'project folder tasks', { text: 'Default workspace' }],
    ['Smart project routing', 'voice tasks'],
    ['Keep running in the tray', 'background close quit'],
  ]),
  ...on('browser-use', [
    ['Open links in', 'external system default browser'],
    ['Search engine', 'google duckduckgo bing kagi address'],
    ['Zoom', 'page scale percent'],
    ['Size', 'viewport device phone tablet responsive'],
    ['Appearance', 'page light dark color scheme'],
    ['Suggest pages you had open', 'address history autocomplete visited clear'], ['Show clicks and keys', 'record recording video pointer mouse'], ['Pictures per second', 'record recording video fps frame rate'],
    ['Let models use a browser', 'playwright automation agent enable'],
    ['Engine', 'playwright mcp install node'],
    ['Work in the background', 'headless window'],
  ]),
  ...on('tools', [
    ['Permission mode', 'approval access ask full auto'],
    ['Toolset', 'preset profile coding research minimal'],
    ['Files in the project', 'workspace read edit folder'],
    ['Commands and code', 'execution run scripts shell bash'],
    ['Phones and emulators', 'device android adb simulator mobile app test'],
  ]),
  ...on('git', [
    ['Connected accounts', 'github gitlab bitbucket forgejo gitea codeberg azure devops linear jira token sign in host tracker'],
    ['Clone repository', 'copy download git url'],
    ['Author name', 'identity commit user'],
    ['Author email', 'identity commit user'],
    ['Check remotes automatically', 'fetch background sync'],
    ['Keep the default branch current', 'automatic pull main fast-forward update'],
    ['Include untracked files when stashing', 'stash new'],
    ['Merge with', 'pull request squash rebase merge commit method'],
    ['Leave agents out of the credits', 'co-authored-by claude copilot codex squash merge message attribution'],
    ['Commit messages', 'draft write instructions style conventional'],
  ]),
  ...on('execution', [
    ['Programs', 'interpreters shell bash python node path executable'],
    ['Let models run commands', 'shell bash enable'],
    ['Let models run Python', 'code scripts enable'],
    ['Virtual environment', 'venv python packages'],
    ['Stop after', 'timeout seconds limit'],
    ['Memory limit', 'ram megabytes process'],
    ['Environment variables', 'env path'],
  ]),
  ...on('environments', [
    ['Look where your shell looks', 'path homebrew nvm terminal found'],
    ['Programs', 'git node python docker versions installed'],
    ['Other computers', 'remote machine pair link'],
  ]),
  ...on('sharing', [
    ['Let other devices in', 'phone remote access server turn on'],
    ['Ask before a new device gets in', 'security approve pairing confirm'],
    ['Reachable from', 'network lan tailscale localhost'],
    ['Other agents and apps', 'mcp server claude code codex key token connect outside'],
    ['Port', 'server number'],
  ]),
  ...on('security', [['Offline mode', 'network internet privacy'], ['When to ask you', 'permissions tools approval policy']]),
  ...on('context', [
    ['Search code by meaning', 'semantic index embeddings local'],
  ]),
  ...on('maintenance', [
    ['Keep the computer awake', 'sleep power caffeine suspend'],
    ['Keep the screen on too', 'display sleep power'],
    ['Background checks', 'battery power saver slow polling refresh'],
    ['Continue threads after a restart', 'resume crash update reboot'],
    ['Reopen files', 'restore editors session startup'],
    ['Light start', 'fast launch performance lightweight startup'],
    ['Move archived threads to Trash', 'cleanup retention days automatic'],
    ['Empty Trash', 'cleanup delete retention days automatic'],
    ['Compact the database', 'vacuum disk space size'],
  ]),
  ...on('about', [
    ['Check once a day', 'updates new version automatic release'],
    ['Your data', 'folder location disk'],
    ['Open source licenses', 'packages credits'],
  ]),
  ...on('diagnostics', [
    ['Send numbers about answers', 'telemetry opentelemetry otlp grafana monitoring traces metrics'],
    ['Receiver address', 'telemetry opentelemetry otlp endpoint'],
  ]),
  ...on('storage', [
    ['Tool output per thread', 'artifacts disk space limit retention'],
    ['File versions per thread', 'checkpoint retention snapshots disk'],
    ['Search index', 'message search cache rebuild disk space'],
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

const LABELS = 'label, h2, h3, summary, .preference-title, .ph-field-label';
const ROWS = '.preference-row, .ph-field-row, .appearance-block, .va-block';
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
