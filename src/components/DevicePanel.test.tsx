import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { gesture, type DeviceAction } from '../lib/devices';
import { DevicePanel } from './DevicePanel';

const calls = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', async original => ({ ...await original<object>(), invoke: calls.invoke }));
const phone = { id: 'R5', name: 'Pixel 8', detail: 'Phone', kind: 'android', state: 'ready', physical: true };
const avd = { id: 'Pixel_9', name: 'Pixel 9', detail: 'Emulator', kind: 'android', state: 'off', physical: false };
let found: object;
let broken: string | undefined;
beforeEach(() => {
  found = { devices: [phone, avd], android: true, emulators: true, ios: false };
  broken = undefined;
  calls.invoke.mockReset().mockImplementation(async (name: string) => {
    if (name === 'device_list') return found;
    if (name === 'device_picture') { if (broken) throw new Error(broken); return new ArrayBuffer(8); }
  });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1000, height: 2000, close() {} }));
  HTMLCanvasElement.prototype.getContext = (() => ({ drawImage() {} })) as never;
  HTMLCanvasElement.prototype.setPointerCapture = () => {};
  HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 100, top: 50, width: 200, height: 400 }) as DOMRect;
});
const done = () => calls.invoke.mock.calls.filter(([name]) => name === 'device_do').map(([, sent]) => (sent as { action: DeviceAction }).action);

it('starts an emulator and says what is missing without tools', async () => {
  const view = render(<DevicePanel />);
  await userEvent.click(await screen.findByRole('button', { name: 'Start' }));
  expect(calls.invoke).toHaveBeenCalledWith('device_power', { id: 'Pixel_9', kind: 'android', on: true });
  view.unmount();
  found = { devices: [], android: false, emulators: false, ios: false };
  render(<DevicePanel />);
  expect(await screen.findByText(/Install the Android SDK/)).toBeVisible();
});

it('turns clicks, drags and typing into what the phone understands', async () => {
  render(<DevicePanel />);
  await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
  const canvas = await screen.findByRole('application', { name: /Pixel 8/ });
  fireEvent.pointerDown(canvas, { clientX: 200, clientY: 250, button: 0 });
  fireEvent.pointerUp(canvas, { clientX: 200, clientY: 250 });
  await waitFor(() => expect(done()).toEqual([{ do: 'tap', x: 500, y: 1000 }]));
  fireEvent.keyDown(canvas, { key: 'H' }); fireEvent.keyDown(canvas, { key: 'i' }); fireEvent.keyDown(canvas, { key: 'Enter' });
  await waitFor(() => expect(done().slice(1)).toEqual([{ do: 'text', text: 'Hi' }, { do: 'key', key: 'enter' }]));
  // The app keeps its own shortcuts, and the keyboard can leave.
  expect(fireEvent.keyDown(canvas, { key: 'k', ctrlKey: true })).toBe(true);
  expect(fireEvent.keyDown(canvas, { key: 'Tab', shiftKey: true })).toBe(true);
  await userEvent.click(screen.getByRole('button', { name: 'Home' }));
  await waitFor(() => expect(done()).toHaveLength(4));
});

it('stops asking a device that is gone', async () => {
  vi.useFakeTimers();
  try {
    broken = 'device not found';
    found = { devices: [phone], android: true, emulators: false, ios: false };
    render(<DevicePanel />);
    await act(() => vi.advanceTimersByTimeAsync(10));
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(calls.invoke.mock.calls.filter(([name]) => name === 'device_picture')).toHaveLength(4);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});

it('tells a tap from a hold and a swipe', () => {
  const from = { x: 100, y: 100, at: 0 };
  expect(gesture(from, { x: 105, y: 100, at: 90 }, 1000).do).toBe('tap');
  expect(gesture(from, { x: 105, y: 100, at: 900 }, 1000)).toEqual({ do: 'swipe', x: 100, y: 100, toX: 100, toY: 100, ms: 900 });
  expect(gesture(from, { x: 100, y: 600, at: 200 }, 1000)).toMatchObject({ do: 'swipe', toY: 600, ms: 200 });
});
