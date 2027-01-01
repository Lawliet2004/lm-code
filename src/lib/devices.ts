import { invoke } from '@tauri-apps/api/core';

export type DeviceKind = 'android' | 'ios';
export interface Device { id: string; name: string; detail: string; kind: DeviceKind; state: 'ready' | 'off' | 'starting' | 'refused'; physical: boolean }
export interface Devices { devices: Device[]; android: boolean; emulators: boolean; ios: boolean; problem?: string | null }
export type DeviceKey = 'home' | 'back' | 'recents' | 'enter' | 'delete' | 'tab' | 'escape' | 'up' | 'down' | 'left' | 'right' | 'wake' | 'volumeUp' | 'volumeDown';
export type DeviceAction =
  | { do: 'tap'; x: number; y: number }
  | { do: 'swipe'; x: number; y: number; toX: number; toY: number; ms: number }
  | { do: 'text'; text: string } | { do: 'key'; key: DeviceKey } | { do: 'rotate'; landscape: boolean } | { do: 'dark'; on: boolean }
  | { do: 'open'; url: string } | { do: 'install'; path: string };
type Named = Pick<Device, 'id' | 'kind'>;

export const deviceApi = {
  list: () => invoke<Devices>('device_list'),
  power: ({ id, kind }: Named, on: boolean) => invoke<void>('device_power', { id, kind, on }),
  picture: ({ id, kind }: Named) => invoke<ArrayBuffer>('device_picture', { id, kind }),
  act: ({ id, kind }: Named, action: DeviceAction) => invoke<void>('device_do', { id, kind, action }),
};

/** Keys of this keyboard that a phone has too. */
export const KEYS: Record<string, DeviceKey> = { Enter: 'enter', Backspace: 'delete', Tab: 'tab', Escape: 'escape', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

/** A short press is a tap. Anything that moved is a swipe as fast as the hand was. */
export function gesture(from: { x: number; y: number; at: number }, to: { x: number; y: number; at: number }, width: number): DeviceAction {
  const ms = Math.round(to.at - from.at);
  const far = Math.hypot(to.x - from.x, to.y - from.y) > width * 0.02;
  // Holding still is a swipe that goes nowhere. That is how `adb` holds a finger down.
  return far || ms > 500 ? { do: 'swipe', x: from.x, y: from.y, toX: far ? to.x : from.x, toY: far ? to.y : from.y, ms } : { do: 'tap', x: from.x, y: from.y };
}
