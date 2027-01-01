import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ detectEditors: vi.fn(async () => [{ id: 'code' }, { id: 'zed' }]), openInEditor: vi.fn(async () => {}) }));
vi.mock('./api', () => ({ api, nativeAvailable: true, errorMessage: String }));
import { TabDock } from '../components/TabDock';
import { updateAppSettings } from './appSettings';
import { readAttachment } from './attachments';
import { openedInEditor, savePreferredEditorId } from './editors';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

it('hides buttons under the list, but never Settings', () => {
  updateAppSettings({ dockPulls: false, dockIssues: false, dockUsage: false });
  render(<TabDock page="chat" onPage={() => {}} />);
  expect(screen.getAllByRole('button').map(button => button.title)).toEqual(['Open settings']);
});
it('opens a file in the chosen editor, and says when it could not', async () => {
  savePreferredEditorId('zed');
  expect(await openedInEditor('src/a.ts', '/work')).toBe(true);
  expect(api.openInEditor).toHaveBeenCalledWith('zed', 'src/a.ts', '/work');
  api.openInEditor.mockRejectedValueOnce(new Error('gone'));
  expect(await openedInEditor('src/a.ts')).toBe(false);
});
it('scales a large picture down once, and leaves small ones alone', async () => {
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  let width = 4096; const drawn = vi.fn();
  vi.stubGlobal('createImageBitmap', async () => ({ width, height: width / 2, close() {} }));
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: drawn } as never);
  const blob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done => done(new Blob([png.slice(0, 6)])));
  const file = () => new File([png], 'a.png', { type: 'image/png' });
  expect((await readAttachment(file())).size).toBe(6);
  expect(drawn).toHaveBeenCalledWith(expect.anything(), 0, 0, 2048, 1024);
  width = 1200;
  expect((await readAttachment(file())).size).toBe(13);
  width = 4096; updateAppSettings({ shrinkPictures: false });
  expect((await readAttachment(file())).size).toBe(13);
  context.mockRestore(); blob.mockRestore();
});
