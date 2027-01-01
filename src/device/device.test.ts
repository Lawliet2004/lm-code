import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { screen, waitFor, within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { start } from './device';
import { h } from './dom';
import { markdown } from './markdown';

const code = 'ab'.repeat(32);
type Answers = Record<string, unknown>;
let answers: Answers, sent: { path: string; body: Record<string, unknown> }[], status: Record<string, number>, news: () => void;
const row = { id: 't1', title: 'Fix the cart', project: 'web', updatedAt: Date.now(), done: false, pinned: false, state: 'idle' };
const talk = { id: 't1', title: 'Fix the cart', project: 'web', earlier: false, problem: null, run: null, messages: [{ id: 'm1', role: 'user', text: 'Fix <b>it</b>', error: null }, { id: 'm2', role: 'assistant', text: 'Done.\n\n| File | Lines |\n| --- | --- |\n| cart.ts | 4 |', error: null }] };
const run = (extra: object) => ({ activity: null, stopping: false, approvals: [], agent: false, root: '/home/me/web', ...extra });

beforeEach(() => {
  document.body.innerHTML = '<header id="top"></header><main id="main"></main><footer id="bottom" hidden></footer>';
  history.replaceState(null, '', '/');
  localStorage.clear(); sent = []; status = {};
  answers = { '/api/state': { computer: 'studio', scope: 'approve', threads: [row], projects: [{ id: 'p1', name: 'web' }, { id: 'p2', name: 'api' }] }, '/api/thread?id=t1': talk };
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('fine'), addEventListener() {} }));
  vi.stubGlobal('EventSource', class { onmessage?: () => void; constructor() { news = () => this.onmessage?.(); } close() {} });
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') { expect((init.headers as Record<string, string>)['X-LMCode']).toBe('1'); sent.push({ path, body: JSON.parse(String(init.body)) }); }
    const ok = !status[path];
    return { ok, status: status[path] ?? 200, json: async () => (ok ? answers[path] ?? {} : { error: 'This device is not paired.' }) };
  }));
});
const open = async () => { start(); await userEvent.click(await screen.findByRole('button', { name: /Fix the cart/ })); await screen.findByRole('textbox', { name: 'Message' }); };

it('pairs with the code from its address and takes it out of there', async () => {
  history.replaceState(null, '', `/#${code}`);
  start();
  expect(await screen.findByText('on studio')).toBeInTheDocument();
  expect(sent).toEqual([{ path: '/api/pair', body: { code } }]);
  expect(location.hash).toBe('');
});

it('asks for a link until it is paired', async () => {
  status['/api/state'] = 401;
  start();
  const field = await screen.findByRole('textbox', { name: 'Pairing link' });
  await userEvent.type(field, 'http://studio:47832/#short{Enter}');
  expect(screen.getByRole('alert')).toHaveTextContent('not a whole pairing link');
  status = {};
  await userEvent.type(screen.getByRole('textbox', { name: 'Pairing link' }), `http://studio:47832/#${code}{Enter}`);
  expect(await screen.findByText('Fix the cart')).toBeInTheDocument();
});

it('shows a thread as text and sends a message into it', async () => {
  await open();
  expect(screen.getByText('Fix <b>it</b>')).toBeInTheDocument();
  expect(within(screen.getByRole('table')).getByRole('cell', { name: 'cart.ts' })).toBeInTheDocument();
  await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'And the tests{Enter}');
  await waitFor(() => expect(sent).toEqual([{ path: '/api/send', body: { id: 't1', text: 'And the tests' } }]));
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(''));
  // What could not be sent comes back.
  answers['/api/thread?id=t1'] = { ...talk, problem: { error: 'Choose a model.', text: 'And the tests' } };
  news();
  expect(await screen.findByRole('alert')).toHaveTextContent('Not sent. Choose a model.');
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('And the tests');
  // While it works the same button stops it.
  answers['/api/thread?id=t1'] = { ...talk, run: run({ activity: 'Running shell_run' }) };
  news();
  expect(await screen.findByRole('status')).toHaveTextContent('Working…');
  // Not below words that are just appearing.
  answers['/api/thread?id=t1'] = { ...talk, messages: [...talk.messages, { id: 'm3', role: 'assistant', text: 'The tests', error: null }], run: run({ activity: 'Streaming response…' }) };
  news();
  expect(await screen.findByText('The tests')).toBeInTheDocument();
  expect(screen.queryByRole('status')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Stop the answer' }));
  expect(sent[sent.length - 1]).toEqual({ path: '/api/stop', body: { id: 't1' } });
});

const command = { id: 'a1', kind: 'tool', connector: 'Local execution', name: 'shell_run', arguments: { command: 'npm test', cwd: '/home/me/web/shop' } };
it('asks with the words of the app and keeps a half-typed answer', async () => {
  answers['/api/thread?id=t1'] = { ...talk, run: run({ approvals: [command, { id: 'q1', kind: 'ask_user', connector: 'Harness', name: 'ask_user', arguments: { question: 'Which port?', options: ['3000', '8080'] } }] }) };
  await open();
  expect(screen.getByRole('heading', { name: 'Run this command?' })).toBeInTheDocument();
  expect(screen.getByText('npm test')).toBeInTheDocument();
  expect(screen.getByText('shop')).toBeInTheDocument();
  await userEvent.type(screen.getByRole('textbox', { name: 'Your answer' }), '50');
  answers['/api/thread?id=t1'] = { ...talk, messages: [...talk.messages, { id: 'm3', role: 'assistant', text: 'One moment.', error: null }], run: (answers['/api/thread?id=t1'] as typeof talk).run };
  news();
  expect(await screen.findByText('One moment.')).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveFocus();
  await userEvent.keyboard('00{Enter}');
  expect(sent[sent.length - 1]).toEqual({ path: '/api/answer', body: { id: 'q1', choice: '5000' } });
  await userEvent.click(screen.getByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(sent[sent.length - 1]).toEqual({ path: '/api/answer', body: { id: 'a1', allow: true } }));
});

it('shows an edit of a connected agent line by line, and everything else it sent', async () => {
  const edit = { id: 'a2', connector: 'Antigravity', name: 'edit', arguments: { toolCallId: 'c', kind: 'edit', title: 'Edit cart.ts', content: [{ type: 'diff', path: '/home/me/web/src/cart.ts', oldText: 'a\nb\n', newText: 'a\nc\n' }], rawInput: { risk: 'low' } } };
  answers['/api/thread?id=t1'] = { ...talk, run: run({ agent: true, approvals: [edit] }) };
  await open();
  expect(screen.getByRole('heading', { name: 'Edit src/cart.ts?' })).toBeInTheDocument();
  expect(screen.getByText('-b')).toHaveClass('less');
  expect(screen.getByText('+c')).toHaveClass('more');
  expect(screen.getByText('low')).toBeInTheDocument();
});

it('leaves out what a device may not do', async () => {
  answers['/api/state'] = { ...answers['/api/state'] as object, scope: 'read' };
  answers['/api/thread?id=t1'] = { ...talk, run: run({ approvals: [command] }) };
  start();
  await userEvent.click(await screen.findByRole('button', { name: /Fix the cart/ }));
  expect(await screen.findByText(/This device may not answer/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(document.getElementById('bottom')).not.toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'All threads' }));
  expect(await screen.findByText('on studio')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'New thread' })).toBeNull();
});

it('shows a guest one thread, and what they write is only suggested', async () => {
  answers['/api/state'] = { computer: 'studio', scope: 'suggest', threads: [row], projects: [], guest: { thread: 't1', until: Date.now() + 3_600_000 } };
  answers['/api/thread?id=t1'] = { ...talk, run: run({ approvals: [{ id: 'a', kind: 'tool', guest: true, arguments: {} }] }) };
  answers['/api/send'] = { suggested: true };
  start();
  await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }), 'Try dark mode');
  expect(screen.queryByRole('button', { name: 'All threads' })).toBeNull();
  expect(screen.getByRole('heading', { name: 'It waits for an answer' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Suggest' }));
  expect(sent).toEqual([{ path: '/api/send', body: { id: 't1', text: 'Try dark mode' } }]);
  expect(await screen.findByRole('status')).toHaveTextContent('Suggested.');
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('');
});

it('turns messages on for this browser, where it can', async () => {
  const subscribe = vi.fn(async (_options: { applicationServerKey: Uint8Array }) => ({ toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'k', auth: 'a' } }) }));
  const worker = { pushManager: { getSubscription: async () => null, subscribe } };
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', Object.assign(class {}, { permission: 'default', requestPermission: async () => 'granted' }));
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register: vi.fn(), getRegistration: async () => worker, ready: Promise.resolve(worker) } });
  answers['/api/push'] = { key: 'AQID' };
  start();
  await userEvent.click(await screen.findByRole('button', { name: /Tell me on this device/ }));
  expect(await screen.findByRole('button', { name: 'Stop messages on this device' })).toBeInTheDocument();
  expect([...subscribe.mock.calls[0][0].applicationServerKey]).toEqual([1, 2, 3]);
  expect(sent).toEqual([{ path: '/api/push', body: { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'k', auth: 'a' } } }]);
  await userEvent.click(screen.getByRole('button', { name: 'Stop messages on this device' }));
  await waitFor(() => expect(sent[1]).toEqual({ path: '/api/push', body: { on: false } }));
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

it('uses nothing that a phone from 2021 cannot read', () => {
  const seen = new Set<string>(), open = [path.resolve('src/device/main.ts')];
  while (open.length) {
    const file = open.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const code = readFileSync(file, 'utf8');
    expect(code, file).not.toMatch(/\(\?<[=!]/);
    for (const [, from] of code.matchAll(/^(?:import|export)\s(?!type)[^'"]*from\s'(\.[^']+)'/gm)) {
      const next = [`${from}.ts`, `${from}.tsx`].map(name => path.resolve(path.dirname(file), name)).find(existsSync);
      if (next) open.push(next);
    }
  }
  expect(seen.size).toBeGreaterThan(5);
});

it('starts a thread in the project used last', async () => {
  localStorage.setItem('project', 'p2');
  answers['/api/send'] = { id: 't1' };
  start();
  await userEvent.click(await screen.findByRole('button', { name: 'New thread' }));
  await userEvent.type(await screen.findByRole('textbox', { name: 'Message' }), 'Add a route');
  await userEvent.click(screen.getByRole('button', { name: 'Start' }));
  expect(sent).toEqual([{ path: '/api/send', body: { project: 'p2', text: 'Add a route' } }]);
  expect(await screen.findByRole('heading', { name: 'Fix the cart' })).toBeInTheDocument();
});

it('reads the Markdown agents write', () => {
  const html = (text: string) => h('div', null, markdown(text)).innerHTML;
  expect(html('# Plan\n\n1. One\n   - `a_b` and **bold**\n2. Two\n\n> note\n\n---')).toBe('<h2>Plan</h2><ol><li>One<ul><li><code>a_b</code> and <strong>bold</strong></li></ul></li><li>Two</li></ol><blockquote><p>note</p></blockquote><hr>');
  expect(html('```ts\nconst a = "<b>";\n```\nSee https://x.dev/a_b_c.')).toBe('<pre tabindex="0"><code>const a = "&lt;b&gt;";</code></pre><p>See <a href="https://x.dev/a_b_c" target="_blank" rel="noopener noreferrer">https://x.dev/a_b_c</a>.</p>');
  // Only web addresses become links.
  expect(html('[x](javascript:alert(1)) snake_case_name')).toBe('<p>[x](javascript:alert(1)) snake_case_name</p>');
});
