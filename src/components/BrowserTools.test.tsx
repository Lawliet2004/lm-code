import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { BrowserRecording } from '../lib/api';
import { remember } from '../lib/browserHistory';
import type { PickedElement } from '../lib/pickedElement';

const api = vi.hoisted(() => ({
  browserShow: vi.fn(async () => {}), browserHide: vi.fn(async () => {}), browserNavigate: vi.fn(async (_tab: string, _url: string) => {}), browserUrl: vi.fn(async () => ({ url: 'http://localhost:5173/', title: 'Shop' })), browserSetZoom: vi.fn(async () => 1),
  browserPick: vi.fn(), browserRecord: vi.fn(), onBrowserRecording: vi.fn(), browserScreenshot: vi.fn(async () => ({ dataUrl: 'data:image/png;base64,iVBORw0KGgo=' })), browserProfiles: vi.fn(async () => []),
}));
vi.mock('../lib/api', () => ({ api, nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('../lib/pickedElement', async original => ({ ...await original<object>(), pictureOf: async () => 'data:image/png;base64,cut' }));
import { BrowserPanel } from './BrowserPanel';

const button: PickedElement = { tag: 'button', name: 'button.pay', selector: '.pay', text: 'Pay', role: '', label: '', source: '', html: '<button class="pay">Pay</button>', components: ['Pay'], styles: {}, box: { x: 1, y: 2, width: 3, height: 4 }, view: { x: 0, y: 0, width: 100, height: 100 } };
let tell: (state: BrowserRecording) => void;
beforeEach(() => {
  localStorage.clear();
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.checkVisibility = () => true;
  Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, toJSON: () => ({}) });
  for (const mock of [api.browserPick, api.browserRecord, api.onBrowserRecording]) mock.mockReset();
  api.browserRecord.mockResolvedValue(null);
  api.browserPick.mockResolvedValue([]);
  api.browserNavigate.mockClear();
  api.onBrowserRecording.mockImplementation(async (handler: typeof tell) => { tell = handler; return () => {}; });
});
const show = () => {
  const props = { onError: vi.fn(), onAttachContext: vi.fn(() => undefined), onAttachImage: vi.fn() };
  const view = render(<BrowserPanel tabId="browser-1" initialUrl="http://localhost:5173/" {...props} />);
  return { ...props, ...view };
};

it('adds an element with what should change about it, and a picture', async () => {
  const user = userEvent.setup();
  let choose!: (list: PickedElement[]) => void;
  api.browserPick.mockImplementation((_tab: string, cancel = false) => (cancel ? Promise.resolve([]) : new Promise(resolve => { choose = resolve; })));
  const { onAttachContext, onAttachImage } = show();
  await user.click(screen.getByRole('button', { name: 'Pick an element' }));
  expect(screen.getByText(/Click an element/)).toBeInTheDocument();
  await act(async () => choose([button]));
  const field = await screen.findByRole('textbox', { name: 'What should change?' });
  expect(field).toHaveFocus();
  await user.type(field, 'Make it green{Enter}');
  await waitFor(() => expect(onAttachContext).toHaveBeenCalledWith(expect.stringMatching(/^button\.pay on http:\/\/localhost:5173\/\nComponent: Pay/), 'Make it green'));
  await waitFor(() => expect(onAttachImage).toHaveBeenCalledWith({ name: 'button.png', dataUrl: 'data:image/png;base64,cut' }));
  expect(await screen.findByText('Added to your message.')).toBeInTheDocument();
  expect(screen.queryByRole('textbox', { name: 'What should change?' })).toBeNull();
});

it('stops picking when the button is pressed again', async () => {
  const user = userEvent.setup();
  api.browserPick.mockImplementation((_tab: string, cancel = false) => (cancel ? Promise.resolve([]) : new Promise(() => {})));
  show();
  await user.click(screen.getByRole('button', { name: 'Pick an element' }));
  await user.click(screen.getByRole('button', { name: 'Pick an element' }));
  expect(api.browserPick).toHaveBeenLastCalledWith('browser-1', true);
  expect(screen.queryByText(/Click an element/)).toBeNull();
});

it('records the page and offers the video', async () => {
  const user = userEvent.setup();
  const { onAttachImage, onError } = show();
  await user.click(screen.getByRole('button', { name: 'More browser actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Record this page' }));
  expect(api.browserRecord).toHaveBeenLastCalledWith('start', 'browser-1', { rate: 15, marks: true });
  act(() => tell({ label: 'browser-1', seconds: 12 }));
  const pill = screen.getByRole('button', { name: 'Stop recording' });
  expect(pill).toHaveTextContent('0:12');
  await user.click(pill);
  expect(api.browserRecord).toHaveBeenLastCalledWith('stop');
  act(() => tell({ label: 'browser-1', saved: { path: '/home/me/Videos/LM Code/localhost 5173.mp4', seconds: 64, bytes: 2048 } }));
  expect(screen.getByText('Recorded 1:04, 2.0 KB')).toBeInTheDocument();
  api.browserRecord.mockResolvedValue('data:image/jpeg;base64,six');
  await user.click(screen.getByRole('button', { name: 'Add to message' }));
  await waitFor(() => expect(onAttachImage).toHaveBeenCalledWith({ name: 'localhost 5173.jpg', dataUrl: 'data:image/jpeg;base64,six' }));
  // A video of another tab is not this one's business, a failure of this one is.
  act(() => tell({ label: 'browser-2', seconds: 3 }));
  expect(screen.queryByRole('button', { name: 'Stop recording' })).toBeNull();
  act(() => tell({ label: 'browser-1', error: 'FFmpeg could not start.' }));
  expect(onError).toHaveBeenCalledWith('FFmpeg could not start.');
});

it('suggests pages that were open while typing', async () => {
  const user = userEvent.setup();
  remember('https://docs.rs/tokio', 'tokio');
  remember('https://docs.rs/serde', 'serde');
  show();
  const field = await screen.findByRole('combobox', { name: 'Address' });
  await user.clear(field);
  await user.type(field, 'docs');
  expect(screen.getAllByRole('option')).toHaveLength(2);
  await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
  expect(field).not.toHaveAttribute('aria-activedescendant');
  await user.keyboard('{ArrowDown}{Shift>}{Delete}{/Shift}');
  expect(screen.getAllByRole('option')).toHaveLength(1);
  const left = screen.getByRole('option').textContent!.includes('tokio') ? 'https://docs.rs/tokio' : 'https://docs.rs/serde';
  await user.keyboard('{ArrowDown}{Enter}');
  await waitFor(() => expect(api.browserNavigate).toHaveBeenLastCalledWith('browser-1', left));
  expect(screen.queryByRole('option')).toBeNull();
});
