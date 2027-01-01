import { statusWords } from '../lib/toolWords';
import type { ToolApproval } from '../lib/types';
import { h, icon, put, type Child } from './dom';
import { markdown } from './markdown';
import * as messages from './messages';
import { request, type Answer } from './request';

/** The page LM Code opens for a phone or another computer. It only knows what
 * `sharing.rs` tells it, and does only what this device was allowed to do. */
type Scope = 'read' | 'suggest' | 'write' | 'approve';
interface Row { id: string; title: string; project: string | null; updatedAt: number; done: boolean; pinned: boolean; state: 'asks' | 'works' | 'idle' }
interface Overview { computer: string; scope: Scope; threads: Row[]; projects: { id: string; name: string }[]; guest?: { thread: string; until: number } | null }
interface Said { id: string; role: string; text: string; error: string | null }
interface Thread {
  id: string; title: string; project: string | null; messages: Said[]; earlier: boolean; problem: { error: string; text: string } | null;
  run: { activity: string | null; stopping: boolean; approvals: ToolApproval[]; agent: boolean; root: string | null } | null;
}
class Refusal extends Error { constructor(message: string, readonly pair = false, readonly away = false) { super(message); } }

const SCOPES: Record<Scope, number> = { read: 1, suggest: 2, write: 3, approve: 4 };
const CODE = /^#(?:pair=)?([0-9a-f]{64})$/;
const AWAY = 'The computer cannot be reached. Is LM Code open, and are you in the same network?';

function ago(time: number) {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h`;
  return minutes < 10_080 ? `${Math.floor(minutes / 1440)} d` : new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
const own = { get(key: string) { try { return localStorage.getItem(key); } catch { return null; } }, set(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* Not kept. */ } } };

async function call<T>(path: string, body?: object): Promise<T> {
  const reply = await fetch(path, body ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-LMCode': '1' }, body: JSON.stringify(body) } : { credentials: 'same-origin' })
    .catch(() => { throw new Refusal(AWAY, false, true); });
  const value = await reply.json().catch(() => ({})) as T & { error?: string };
  if (!reply.ok) throw new Refusal(value.error || 'The computer did not understand this.', reply.status === 401);
  return value;
}

export function start() {
  const [top, main, bottom] = ['top', 'main', 'bottom'].map(id => document.getElementById(id)!);
  const drafts: Record<string, string> = {};
  /** Parts already on the page, by what they show. They stay while it stays, so
   * a half-typed answer and a selection survive the next message. */
  let parts = new Map<string, { of: string; node: HTMLElement }>();
  let overview: Overview | undefined, thread: Thread | undefined, stream: EventSource | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  let shown = '', busy = false, away = false, said = '', told = '', returned = '';
  /** Whether this browser gets messages while the page is closed. */
  let hears = false;
  /** The answer grew a moment ago. Words that appear on the screen say for
   * themselves that it is writing, so nothing below them repeats it. */
  let grown = { text: '', at: 0 };
  const speaking = () => Date.now() - grown.at < 2000;
  const can = (scope: Scope) => !!overview && SCOPES[overview.scope] >= SCOPES[scope];

  /* Where the page is */
  function place() {
    const id = /^#\/t\/(.+)$/.exec(location.hash)?.[1];
    return id ? decodeURIComponent(id) : location.hash === '#/new' ? 'new' : '';
  }
  function go(hash: string) { if (location.hash === hash) draw(); else location.hash = hash; }
  function heading(title: string, below?: string | null, left?: Child, right?: Child) {
    put(top, left, h('div', null, h('h1', null, title), below && h('p', null, below)), right);
    document.title = title;
  }
  const back = () => !overview?.guest && h('button', { type: 'button', class: 'icon', 'aria-label': 'All threads', onclick: () => go('#/') }, icon('back'));
  const trouble = () => (said || away) ? h('p', { class: 'note bad', role: 'alert' }, said || AWAY) : told && h('p', { class: 'note', role: 'status' }, told);

  /* All threads */
  function home(all: Overview) {
    const groups: [string, (row: Row) => boolean][] = [['Needs you', row => row.state === 'asks'], ['Working', row => row.state === 'works'], ['Pinned', row => row.pinned], ['Recent', row => !row.done], ['Done', () => true]];
    const sorted = groups.map(([name]) => ({ name, rows: [] as Row[] }));
    for (const row of all.threads) sorted[groups.findIndex(([, belongs]) => belongs(row))].rows.push(row);
    heading('LM Code', `on ${all.computer}`, null, can('write') && h('button', { type: 'button', class: 'icon', 'aria-label': 'New thread', onclick: () => go('#/new') }, icon('add')));
    put(main, h('div', { class: 'column' }, trouble(), sorted.filter(group => group.rows.length).map(group => [h('h2', { class: 'group' }, group.name),
      h('ul', { class: 'list' }, group.rows.map(row => h('li', null, h('button', { type: 'button', class: 'row', onclick: () => go(`#/t/${encodeURIComponent(row.id)}`) }, h('b', null, row.title), h('time', null, ago(row.updatedAt)),
        h('small', null, row.project ?? 'No project'), row.state !== 'idle' && h('span', { class: `state ${row.state}` }, row.state === 'asks' ? 'Needs you' : 'Working')))))]),
    !all.threads.length && h('div', { class: 'empty' }, h('h2', null, 'No threads yet'), 'They appear here as soon as there are some.'),
    messages.needsHomeScreen() && h('p', { class: 'note' }, 'To get messages on this device, add this page to your Home Screen and open it from there.'),
    h('p', { class: 'group' }, messages.possible() && h('button', { type: 'button', onclick: () => void hear(!hears) }, hears ? 'Stop messages on this device' : 'Tell me on this device when a thread needs me'), h('button', { type: 'button', onclick: leave }, 'Sign this device out'))));
    bottom.hidden = true;
  }

  /* One thread */
  function conversation(now: Thread) {
    const { run, id } = now, before = parts, wanted: HTMLElement[] = [];
    parts = new Map();
    const part = (key: string, of: unknown, make: () => HTMLElement | false | null | undefined | '') => {
      const same = JSON.stringify(of), old = before.get(key), node = old?.of === same ? old.node : make();
      if (node) { parts.set(key, { of: same, node }); wanted.push(node); }
    };
    let column = main.querySelector<HTMLElement>('.column.talk');
    if (column?.dataset.id !== id) { column = h('div', { class: 'column talk', 'data-id': id }); put(main, column); }
    heading(now.title, now.project ?? 'No project', back());
    const atEnd = !column.childNodes.length || main.scrollHeight - main.scrollTop - main.clientHeight < 120;
    part('earlier', now.earlier, () => now.earlier && h('p', { class: 'note' }, 'Earlier messages are on the computer.'));
    part('empty', !now.messages.length && !run, () => !now.messages.length && !run && h('div', { class: 'empty' }, 'Nothing was said here yet.'));
    for (const one of now.messages) part(one.id, one, () => h('div', { class: one.role === 'user' ? 'message mine' : 'message' }, one.role === 'user' ? one.text : markdown(one.text), one.error && h('p', { class: 'note bad' }, one.error)));
    part('problem', now.problem, () => now.problem && h('p', { class: 'note bad', role: 'alert' }, `Not sent. ${now.problem.error}`));
    part('guest', overview?.guest ?? null, () => overview?.guest && h('p', { class: 'note' }, `You are a guest here until ${new Date(overview.guest.until).toLocaleString(undefined, { weekday: 'long', hour: '2-digit', minute: '2-digit' })}.${can('suggest') ? ' What you write is suggested to the person who shared this.' : ''}`));
    part('trouble', [said, away, told], () => trouble());
    for (const one of run?.approvals ?? []) part(one.id, [one, can('approve')], () => request(one, { root: run!.root ?? undefined, fromAgent: run!.agent, may: can('approve'), onAnswer: (answer: Answer) => void act('/api/answer', { id: one.id, ...answer }) }));
    const activity = run && !run.approvals.length && (run.stopping ? 'Stopping…' : !speaking() && (statusWords(run.activity ?? '').label ?? 'Working…'));
    part('work', activity, () => activity && h('p', { class: 'work', role: 'status' }, h('i'), activity));
    const keep = new Set<Node>(wanted);
    for (const node of [...column.childNodes]) if (!keep.has(node)) node.remove();
    wanted.forEach((node, at) => { if (column.childNodes[at] !== node) column.insertBefore(node, column.childNodes[at] ?? null); });
    if (atEnd) main.scrollTop = main.scrollHeight;
    composer(now);
  }
  function composer(now: Thread) {
    const id = now.id;
    bottom.hidden = !can('suggest');
    if (bottom.hidden) return;
    const suggests = !can('write');
    // What was not sent goes back where it was written.
    if (now.problem && !drafts[id] && returned !== now.problem.text) { returned = drafts[id] = now.problem.text; bottom.dataset.id = ''; }
    if (bottom.dataset.id !== id) {
      bottom.dataset.id = id;
      const words = h('textarea', { rows: 1, placeholder: suggests ? 'Suggest a message' : 'Write a message', 'aria-label': 'Message' });
      words.value = drafts[id] ?? '';
      const fit = () => { words.style.height = 'auto'; words.style.height = `${words.scrollHeight + 2}px`; };
      const submit = () => {
        if (thread?.run && !suggests) { void act('/api/stop', { id }); return; }
        const next = words.value.trim();
        if (next && !busy) void act('/api/send', { id, text: next }).then(ok => { if (ok) { drafts[id] = returned = ''; words.value = ''; fit(); if (suggests) { told = 'Suggested. The person who shared this decides whether it is sent.'; draw(); } } });
      };
      words.addEventListener('input', () => { drafts[id] = words.value; fit(); });
      // A phone's Enter key writes a new line.
      words.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && matchMedia('(pointer: fine)').matches) { event.preventDefault(); submit(); } });
      put(bottom, h('form', { onsubmit: event => { event.preventDefault(); submit(); } }, words, h('button', { class: 'send' })));
      requestAnimationFrame(fit);
    }
    const send = bottom.querySelector('.send')!;
    const stops = !!now.run && !suggests;
    send.classList.toggle('stop', stops);
    send.setAttribute('aria-label', stops ? 'Stop the answer' : suggests ? 'Suggest' : 'Send');
    put(send, icon(stops ? 'stop' : 'send'));
  }

  function create(all: Overview) {
    heading('New thread', `on ${all.computer}`, back());
    bottom.hidden = true; bottom.dataset.id = '';
    const project = h('select', { id: 'project' }, all.projects.map(one => h('option', { value: one.id }, one.name)), h('option', { value: '' }, 'No project'));
    const words = h('textarea', { id: 'words', rows: 6, placeholder: 'What should be done?' });
    words.value = drafts.new ?? '';
    words.addEventListener('input', () => { drafts.new = words.value; });
    const last = own.get('project');
    if (all.projects.some(one => one.id === last)) project.value = last!;
    put(main, h('form', { class: 'column', onsubmit: event => {
      event.preventDefault();
      if (!words.value.trim()) return;
      own.set('project', project.value);
      void act<{ id: string }>('/api/send', { project: project.value || null, text: words.value.trim() }).then(made => { if (made) { drafts.new = ''; go(`#/t/${encodeURIComponent(made.id)}`); } });
    } }, trouble(), h('div', { class: 'field' }, h('label', { for: 'project' }, 'Project'), project), h('div', { class: 'field' }, h('label', { for: 'words' }, 'Message'), words), h('button', { class: 'button main' }, 'Start')));
    words.focus();
  }

  /* Getting in and out */
  function unpaired(problem?: string) {
    stream?.close(); clearTimeout(timer);
    stream = overview = thread = undefined; shown = 'pair'; bottom.hidden = true;
    heading('LM Code');
    const code = h('input', { type: 'text', 'aria-label': 'Pairing link', placeholder: 'Paste the pairing link', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
    put(main, h('div', { class: 'column' }, h('div', { class: 'empty' }, h('h2', null, 'Pair this device'), 'On the computer, open Settings, Sharing & access and make a link. Open it here, or scan its code.'), problem && h('p', { class: 'note bad', role: 'alert' }, problem),
      h('form', { onsubmit: event => { event.preventDefault(); const text = code.value.trim(); void pair(text.slice(text.lastIndexOf('#') + 1).replace(/^pair=/, '')); } }, h('div', { class: 'field' }, code), h('button', { class: 'button main' }, 'Pair'))));
  }
  async function pair(code: string) {
    // The code leaves the address at once, so it stays out of the history.
    history.replaceState(null, '', '/');
    if (!/^[0-9a-f]{64}$/.test(code)) { unpaired('This is not a whole pairing link.'); return; }
    try { await call('/api/pair', { code }); begin(); } catch (error) { unpaired((error as Error).message); }
  }
  function leave() {
    if (confirm('Sign this device out? It then needs a new link.')) void call('/api/leave', {}).catch(() => {}).then(() => unpaired());
  }

  async function hear(want: boolean) {
    said = told = '';
    try { await messages.turn(want, call); hears = want; told = want ? 'This device gets a message when a thread needs you or has an answer.' : ''; }
    catch (error) { said = (error as Error).message; }
    draw();
  }

  /* Keeping up */
  async function act<T extends object>(path: string, body: object): Promise<T | undefined> {
    if (busy) return;
    busy = true; said = told = '';
    try { const value = await call<T>(path, body); busy = false; void refresh(); return value; }
    catch (error) {
      busy = false;
      if (error instanceof Refusal && error.pair) unpaired(error.message);
      else { said = (error as Error).message; draw(); }
    }
  }
  function draw() {
    if (!overview) return;
    const at = place(), next = at === 'new' ? JSON.stringify(['new', said]) : at ? JSON.stringify([thread, said, told, away, overview.scope, speaking()]) : JSON.stringify([overview, said, told, away, hears, Math.floor(Date.now() / 60_000)]);
    if (at && at !== 'new' && thread?.id !== at) { heading('…', null, back()); put(main); bottom.hidden = true; shown = ''; return; }
    if (next === shown) return;
    if (at === 'new') create(overview);
    else if (at) conversation(thread!);
    else { const from = main.scrollTop; home(overview); main.scrollTop = from; }
    shown = next;
  }
  async function refresh() {
    clearTimeout(timer);
    const at = place();
    try {
      const [all, one] = await Promise.all([call<Overview>('/api/state'), at && at !== 'new' ? call<Thread>(`/api/thread?id=${encodeURIComponent(at)}`) : undefined]);
      // It was refused while the computer had not allowed this device yet.
      if (stream?.readyState === 2) listen();
      overview = all; away = false;
      // A guest has one place to be.
      if (all.guest && at !== all.guest.thread) { go(`#/t/${encodeURIComponent(all.guest.thread)}`); return; }
      if (one && place() === at) {
        const last = one.messages[one.messages.length - 1], text = one.run && last?.role === 'assistant' ? last.id + last.text : '';
        if (text && text !== grown.text) grown = { text, at: thread?.id === one.id && thread.run ? Date.now() : 0 };
        thread = one;
      }
      draw();
      const asking = all.threads.filter(row => row.state === 'asks').length;
      document.title = `${asking ? `(${asking}) ` : ''}${document.title.replace(/^\(\d+\) /, '')}`;
    } catch (error) {
      const refusal = error as Refusal;
      if (refusal.pair) { unpaired(overview ? 'This device was signed out.' : ''); return; }
      if (refusal.away) away = true;
      if (!overview) { heading('LM Code'); put(main, h('div', { class: 'column' }, h('p', { class: 'note bad', role: 'alert' }, refusal.message))); }
      else if (refusal.away) draw();
      else { said = refusal.message; thread = undefined; go('#/'); }
    }
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), away || !overview ? 4000 : thread?.run && place() ? 2500 : 20_000);
  }
  function begin() {
    void messages.on().then(yes => { hears = yes; draw(); }, () => {});
    listen();
    void refresh();
  }
  function listen() {
    stream?.close();
    stream = new EventSource('/api/events');
    stream.onmessage = () => { if (!document.hidden) void refresh(); };
  }

  const dark = matchMedia('(prefers-color-scheme: dark)');
  const dress = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light'; };
  dress(); dark.addEventListener('change', dress);
  window.addEventListener('hashchange', () => {
    const code = CODE.exec(location.hash);
    if (code) { void pair(code[1]); return; }
    said = told = shown = ''; main.scrollTop = 0; draw(); void refresh();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && overview) void refresh(); });
  const first = CODE.exec(location.hash);
  if (first) void pair(first[1]); else begin();
}
