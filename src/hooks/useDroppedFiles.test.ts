import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { DroppedPathItem } from '../lib/api';

const mocks = vi.hoisted(() => ({ readDroppedPaths: vi.fn(), drop: undefined as undefined | ((paths: string[], target: unknown) => Promise<void>) }));
vi.mock('../lib/api', () => ({ nativeAvailable: true, api: { readDroppedPaths: mocks.readDroppedPaths }, errorMessage: String }));
vi.mock('./useNativeFileDrop', () => ({ useNativeFileDrop: (handler: typeof mocks.drop) => { mocks.drop = handler; return {}; } }));
import { useDroppedFiles } from './useDroppedFiles';

const actions = () => ({ draft: () => '', updateRun: vi.fn(), showChat: vi.fn(), setAttachmentDrafts: vi.fn(), setWorkspaceIndex: vi.fn(), rememberLastProject: vi.fn(),
  touchProject: vi.fn(), openProject: vi.fn(), useWorkspaceTools: vi.fn(), openThreadFile: vi.fn(), attachContext: vi.fn() });
beforeEach(() => mocks.readDroppedPaths.mockReset());
const drop = async (items: DroppedPathItem[], more: Partial<ReturnType<typeof actions>> = {}) => {
  const given = { ...actions(), ...more };
  mocks.readDroppedPaths.mockResolvedValue(items);
  renderHook(() => useDroppedFiles({ sessionKey: 's', activeId: null, workspaceIndex: { projects: [], tasks: {} } as never, attachmentDrafts: {}, busy: false, generating: false }, given));
  await act(() => mocks.drop!(items.map(item => item.path), { zone: 'chat' }));
  return given;
};
const film: DroppedPathItem = { kind: 'reference', path: '/v/final.mp4', name: 'final.mp4', size: 600_000_000, mediaKind: 'video' };

it('names a long recording in the draft instead of refusing it', async () => {
  const given = await drop([film]);
  expect(given.attachContext).toHaveBeenCalledWith('/v/final.mp4');
  expect(given.setAttachmentDrafts).not.toHaveBeenCalled();
  expect(given.updateRun).toHaveBeenCalledWith('s', { error: '', notice: 'Added the path of final.mp4 to your draft.' });
  expect(given.showChat).toHaveBeenCalled();
});

it('opens a thread from another computer instead of attaching its file', async () => {
  const given = await drop([{ kind: 'error', path: '/v/Fix login.lmthread', name: 'Fix login.lmthread', message: 'Not text.' }]);
  expect(given.openThreadFile).toHaveBeenCalledWith('/v/Fix login.lmthread');
  expect(mocks.readDroppedPaths).not.toHaveBeenCalled();
});

it('keeps small pictures as attachments beside it, and passes a problem on', async () => {
  const given = await drop([film, { kind: 'image', path: '/v/a.png', name: 'a.png', size: 9, mimeType: 'image/png', imageUrl: 'data:image/png;base64,AA' }],
    { attachContext: vi.fn(() => 'This draft has six excerpts.') });
  expect(given.setAttachmentDrafts).toHaveBeenCalledTimes(1);
  expect(given.updateRun).toHaveBeenCalledWith('s', { error: 'This draft has six excerpts.' });
});
