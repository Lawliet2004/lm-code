import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Message, SessionEvent } from '../../lib/types';

const mocks = vi.hoisted(() => ({
  mediaOpen: vi.fn(), mediaPreview: vi.fn(), mediaCancel: vi.fn(), mediaStrip: vi.fn(), mediaThumbnail: vi.fn(), mediaFrame: vi.fn(), mediaLoudness: vi.fn(),
  mediaExport: vi.fn(), mediaLibrary: vi.fn(), mediaLookup: vi.fn(), onMediaProgress: vi.fn(), openWorkspacePath: vi.fn(), workspaceGitAction: vi.fn(), getArtifact: vi.fn(),
}));
vi.mock('../../lib/api', () => ({ nativeAvailable: true, api: mocks, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
import { activityTools } from '../../lib/activityTools';
import { MediaLibrary } from './MediaLibrary';
import { MediaViewer } from './MediaViewer';
import { TurnMedia } from './TurnMedia';

const opened = (more: object = {}, details: object = {}) => ({ url: 'http://127.0.0.1:1/film', kind: 'video', mimeType: 'video/webm', format: 'webm', sizeBytes: 5_000_000, tools: true,
  details: { duration: 20, width: 1920, height: 1080, fps: 25, videoCodec: 'vp9', audioCodec: 'opus', ...details }, ...more });
let plays: string;
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset().mockResolvedValue(undefined));
  mocks.mediaOpen.mockResolvedValue(opened());
  mocks.mediaStrip.mockResolvedValue({ image: 'data:image/jpeg;base64,AA', frames: 12 });
  mocks.mediaThumbnail.mockResolvedValue('data:image/webp;base64,AA');
  mocks.mediaFrame.mockResolvedValue('data:image/jpeg;base64,FRAME');
  mocks.onMediaProgress.mockResolvedValue(() => {});
  mocks.workspaceGitAction.mockResolvedValue({});
  plays = 'probably';
  HTMLMediaElement.prototype.canPlayType = () => plays as CanPlayTypeResult;
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.play = vi.fn(async () => {});
});

const viewer = (more = {}) => {
  const props = { root: '/p', path: `renders/${crypto.randomUUID()}.webm`, active: true, onOpenFile: vi.fn(), onAttachImage: vi.fn(), onAttachContext: vi.fn(), onCreated: vi.fn(), ...more };
  return { props, user: userEvent.setup(), ...render(<MediaViewer {...props} />) };
};
const press = (key: string, times = 1, shiftKey = false) => { for (let i = 0; i < times; i += 1) fireEvent.keyDown(screen.getByRole('slider', { name: 'Position' }), { key, shiftKey }); };

it('plays the original when it can and steps by frame', async () => {
  const { container } = viewer();
  await waitFor(() => expect(container.querySelector('video')).toHaveAttribute('src', 'http://127.0.0.1:1/film'));
  expect(mocks.mediaPreview).not.toHaveBeenCalled();
  expect(screen.getByText(/1920 × 1080 · 25 fps · VP9/)).toBeInTheDocument();
  press('ArrowRight', 2);
  expect(screen.getByRole('slider', { name: 'Position' })).toHaveAttribute('aria-valuetext', '0:00.08 of 0:20.00');
  press('ArrowRight', 1, true);
  expect(screen.getByRole('slider', { name: 'Position' })).toHaveAttribute('aria-valuetext', '0:01.08 of 0:20.00');
});

it('prepares a copy for a format the web view cannot play, and can stop', async () => {
  plays = '';
  let finish = (_: string) => {};
  let progress = (_: number) => {};
  mocks.mediaPreview.mockImplementation(() => new Promise<string>(resolve => { finish = resolve; }));
  mocks.onMediaProgress.mockImplementation(async (_id: string, handler: (done: number) => void) => { progress = handler; return () => {}; });
  const { container } = viewer();
  await waitFor(() => expect(mocks.mediaPreview).toHaveBeenCalled());
  act(() => progress(0.42));
  expect(screen.getByText('Preparing a preview · 42%')).toBeInTheDocument();
  expect(container.querySelector('video')).toBeNull();
  await act(async () => finish('http://127.0.0.1:1/copy'));
  expect(container.querySelector('video')).toHaveAttribute('src', 'http://127.0.0.1:1/copy');
  expect(screen.getByText(/light preview copy/)).toBeInTheDocument();
});

it('falls back to a copy when playing the original fails', async () => {
  mocks.mediaPreview.mockResolvedValue('http://127.0.0.1:1/copy');
  const { container } = viewer();
  await waitFor(() => expect(container.querySelector('video')).toBeTruthy());
  fireEvent.error(container.querySelector('video')!);
  await waitFor(() => expect(container.querySelector('video')).toHaveAttribute('src', 'http://127.0.0.1:1/copy'));
  // A copy that fails too is not tried forever.
  fireEvent.error(container.querySelector('video')!);
  expect(await screen.findByRole('alert')).toHaveTextContent('cannot be played here');
  expect(mocks.mediaPreview).toHaveBeenCalledTimes(1);
});

it('marks a part, exports it as a new file, and adds the moment to the chat', async () => {
  mocks.mediaExport.mockResolvedValue('renders/film-clip.mp4');
  const { props, user } = viewer();
  await user.click(await screen.findByRole('button', { name: 'Export' }));
  expect(screen.getByRole('button', { name: /Save clip/ })).toBeDisabled();
  press('ArrowRight', 4, true); press('i'); press('ArrowRight', 5, true); press('o');
  expect(screen.getByText('0:04.00 to 0:09.00', { selector: '.media-part' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /Save clip/ }));
  expect(mocks.mediaExport).toHaveBeenCalledWith('/p', props.path, expect.any(String), { action: 'clip', span: { start: 4, end: 9 }, exact: true });
  await user.click(await screen.findByRole('button', { name: 'Open' }));
  expect(props.onOpenFile).toHaveBeenCalledWith('renders/film-clip.mp4');
  expect(props.onCreated).toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Crop to fill' }));
  await user.click(screen.getByRole('button', { name: /Vertical 9:16/ }));
  expect(mocks.mediaExport).toHaveBeenLastCalledWith('/p', props.path, expect.any(String), { action: 'reframe', width: 1080, height: 1920, fill: 'crop', span: { start: 4, end: 9 } });
  await user.click(screen.getByRole('button', { name: 'Add to chat' }));
  expect(props.onAttachContext).toHaveBeenCalledWith(`${props.path} from 0:04.00 to 0:09.00`);
  await waitFor(() => expect(props.onAttachImage).toHaveBeenCalledWith({ name: expect.stringMatching(/ 0\.09\.00\.jpg$/), dataUrl: 'data:image/jpeg;base64,FRAME' }));
});

it('reports a failed export and keeps what was marked', async () => {
  mocks.mediaExport.mockRejectedValue(new Error('This recording has no sound.'));
  const { user } = viewer();
  await user.click(await screen.findByRole('button', { name: 'Export' }));
  press('ArrowRight', 2, true); press('i');
  await user.click(screen.getByRole('button', { name: /Sound only/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('has no sound');
  expect(screen.getByText('0:02.00 to 0:20.00', { selector: '.media-part' })).toBeInTheDocument();
});

it('says how the loudness compares', async () => {
  mocks.mediaLoudness.mockResolvedValue({ integrated: -21.3, peak: -4.8, range: 6 });
  const { user } = viewer();
  await user.click(await screen.findByRole('button', { name: 'Export' }));
  await user.click(screen.getByRole('button', { name: 'Measure' }));
  expect(await screen.findByText('-21.3 LUFS')).toBeInTheDocument();
  expect(screen.getByText(/7 dB quieter/)).toBeInTheDocument();
});

it('still plays without FFmpeg, and says what is missing', async () => {
  mocks.mediaOpen.mockResolvedValue(opened({ tools: false }, { duration: null }));
  const { container } = viewer();
  await waitFor(() => expect(container.querySelector('video')).toBeTruthy());
  expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  expect(screen.getByText(/Install FFmpeg/)).toBeInTheDocument();
  expect(mocks.mediaStrip).not.toHaveBeenCalled();
});

const item = (path: string, kind: string, more = {}) => ({ path, kind, size: 2048, modified: Date.now(), ...more });
it('lists the project media, filters it, and adds a file to the chat', async () => {
  mocks.mediaLibrary.mockResolvedValue({ truncated: false, items: [item('renders/film.mp4', 'video'), item('stills/a.png', 'image'), item('stills/b.png', 'image'), item('frames/f-0001.png', 'image', { sequence: 48 }), item('voice.wav', 'audio')] });
  const props = { root: '/p', revision: '1', onOpen: vi.fn(), onAttachImage: vi.fn(), onAttachContext: vi.fn(), onChooseWorkspace: vi.fn() };
  const user = userEvent.setup();
  render(<MediaLibrary {...props} />);
  const list = await screen.findByRole('list');
  expect(within(list).getAllByRole('listitem')).toHaveLength(5);
  expect(screen.getByText('48 frames')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Videos 1' }));
  expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(1);
  await user.click(screen.getByTitle('renders/film.mp4'));
  expect(props.onOpen).toHaveBeenCalledWith('renders/film.mp4');
  await user.click(screen.getByRole('button', { name: 'All' }));
  await user.click(screen.getByRole('button', { name: 'Add a.png to chat' }));
  expect(props.onAttachContext).toHaveBeenCalledWith('stills/a.png');
  await waitFor(() => expect(props.onAttachImage).toHaveBeenCalledWith({ name: 'a.png', dataUrl: 'data:image/webp;base64,AA' }));
  await user.click(screen.getByRole('button', { name: 'Pick a.png to compare' }));
  await user.click(screen.getByRole('button', { name: 'Pick b.png to compare' }));
  await user.click(screen.getByRole('button', { name: 'Compare' }));
  expect(await screen.findByRole('slider', { name: /Divider/ })).toBeInTheDocument();
  await user.type(screen.getByRole('button', { name: 'Back' }), '{Enter}');
  await user.type(await screen.findByRole('searchbox', { name: 'Search media' }), 'nothing');
  expect(screen.getByText('Nothing here matches.')).toBeInTheDocument();
});

const message = (role: string, content: string, id: string = role): Message => ({ id, conversationId: 'c', role, content, createdAt: 1_790_000_000_000, status: 'complete' } as Message);
it('shows what a reply made, from its text and its commands', async () => {
  mocks.mediaLookup.mockResolvedValue([item('renders/out.mp4', 'video')]);
  const onOpenFile = vi.fn();
  const messages = [message('user', 'Cut raw/in.mov'), message('assistant', 'Done. ![Still](stills/shown.png) See `renders/out.mp4`.')];
  const tools = [message('tool', JSON.stringify({ request: { name: 'Shell', arguments: { command: 'ffmpeg -i raw/in.mov "renders/out two.mp4"' } } }), 't')];
  render(<TurnMedia root="/p" messages={messages} tools={tools} onOpenFile={onOpenFile} />);
  await userEvent.click(await screen.findByTitle('renders/out.mp4'));
  expect(onOpenFile).toHaveBeenCalledWith('renders/out.mp4');
  const [root, paths, since] = mocks.mediaLookup.mock.calls[0];
  expect(root).toBe('/p');
  expect(paths).toEqual(expect.arrayContaining(['renders/out.mp4', 'renders/out two.mp4', 'raw/in.mov']));
  // The answer already shows this one itself.
  expect(paths).not.toContain('stills/shown.png');
  expect(since).toBe(1_790_000_000_000 - 1000);
});

it('finds what a connected agent made with a command', async () => {
  // Antigravity sends its command in these fields.
  const args = { acpKind: 'execute', CommandLine: 'ffmpeg -y -i raw/in.mov renders/teaser.mp4', command: 'ffmpeg -y -i raw/in.mov renders/teaser.mp4', WaitMsBeforeAsync: 500, toolSummary: 'Render it' };
  const event = (seq: number, eventType: string, payload: unknown): SessionEvent => ({ id: `e${seq}`, conversationId: 'c', runId: 'r', stepId: 'external_tool', seq, eventType, payload, toolCallId: 'a', createdAt: seq, ignorable: false });
  const events = [event(1, 'tool_call', { callId: 'a', connector: 'Antigravity', name: args.command, arguments: args }),
    event(2, 'tool_result', { callId: 'a', name: args.command, decision: 'approved', result: { durationMs: 12, exitCode: null, stdout: 'Command exited with code 0.\n' } })];
  const messages = [message('user', 'Make a teaser'), message('assistant', 'The teaser is ready.')];
  mocks.mediaLookup.mockResolvedValue([item('renders/teaser.mp4', 'video')]);
  render(<TurnMedia root="/p" messages={messages} tools={activityTools(events, messages)} onOpenFile={vi.fn()} />);
  expect(await screen.findByTitle('renders/teaser.mp4')).toBeInTheDocument();
  expect(mocks.mediaLookup.mock.calls[0][1]).toEqual(expect.arrayContaining(['renders/teaser.mp4']));
});

it('shows a picture that a connected service returned', async () => {
  const id = `art_${'a'.repeat(32)}`;
  mocks.getArtifact.mockResolvedValue({ id, conversationId: 'c', mimeType: 'image/png', content: 'data:image/png;base64,AA', sizeBytes: 1 });
  const record = (connector: string) => JSON.stringify({ request: { connector, localServerName: null, name: 'generate_image', arguments: {} }, result: { _screenshotArtifactIds: [id] } });
  const { rerender } = render(<TurnMedia root="/p" messages={[message('user', 'x'), message('assistant', 'Here it is.')]} tools={[message('tool', record('canva'), 't')]} onOpenFile={vi.fn()} />);
  expect(await screen.findByRole('img', { name: 'Picture from canva' })).toBeInTheDocument();
  // What a browser step saw is part of the work, not a result.
  rerender(<TurnMedia root="/p" messages={[message('user', 'x'), message('assistant', 'Here it is.')]} tools={[message('tool', record('Browser'), 't')]} onOpenFile={vi.fn()} />);
  expect(screen.queryByRole('img')).toBeNull();
});

it('looks for nothing when a reply names no media', () => {
  const { container } = render(<TurnMedia root="/p" messages={[message('user', 'hi'), message('assistant', 'Edited src/app.ts')]} tools={[]} onOpenFile={vi.fn()} />);
  expect(container).toBeEmptyDOMElement();
  expect(mocks.mediaLookup).not.toHaveBeenCalled();
});
