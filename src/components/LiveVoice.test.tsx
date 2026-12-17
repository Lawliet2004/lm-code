import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { LiveVoice } from './LiveVoice';
import { pcm16, transcript } from '../lib/liveVoice';
import type { HarnessDetectionStatus } from '../lib/types';

vi.mock('./TerminalPanel', () => ({
  TerminalPanel: ({ agentId }: { agentId: string }) => <div>Embedded {agentId}</div>,
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

const account = {
  id: 'work',
  driver: 'codex',
  name: 'Work',
  enabled: true,
  connected: true,
} as HarnessDetectionStatus;
const track = { stop: vi.fn(), enabled: true };
const node = { connect: vi.fn(), disconnect: vi.fn(), getFloatTimeDomainData: vi.fn() };
const off = vi.fn();
const props = {
  active: 'antigravity',
  accounts: [account],
  conversation: vi.fn(async () => 'chat'),
  refresh: vi.fn(),
  close: vi.fn(),
};
let receive: (event: unknown) => void;
beforeEach(() => {
  vi.clearAllMocks();
  track.enabled = true;
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === 'live_voice_options'
      ? {
          selected: 'a',
          voices: [
            { voice: 'a', name: 'A' },
            { voice: 'b', name: 'B' },
          ],
        }
      : undefined,
  );
  vi.mocked(listen).mockImplementation(async (_, fn) => {
    receive = fn as typeof receive;
    return off;
  });
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) },
  });
  vi.stubGlobal(
    'AudioContext',
    class {
      resume = async () => {};
      close = async () => {};
      createAnalyser = () => node;
      createMediaStreamSource = () => node;
      createScriptProcessor = () => node;
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('merges overlapping roles and replaces interim text with the final transcript', () => {
  const partial = transcript([], { role: 'user', text: 'hel', done: false });
  const both = transcript(partial, { role: 'assistant', text: 'hi', done: false });
  expect(transcript(both, { role: 'user', text: 'hello', done: true })).toEqual([
    { role: 'user', text: 'hello', done: true },
    both[1],
  ]);
  expect([...atob(pcm16(new Float32Array([-1, 0, 1])))].map((c) => c.charCodeAt(0))).toEqual([
    0, 128, 0, 0, 255, 127,
  ]);
});

it('stays inline, switches connectors, and surfaces missing Gemini credentials', async () => {
  render(<LiveVoice {...props} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  await screen.findByText('Start call');
  vi.mocked(invoke).mockRejectedValueOnce('Add a Gemini key');
  fireEvent.change(screen.getByLabelText('Voice connector'), { target: { value: '' } });
  expect(await screen.findByRole('alert')).toHaveTextContent('Add a Gemini key');
  expect(props.conversation).not.toHaveBeenCalled();
});

it('negotiates SDP, falls back to PCM, filters stale events and releases capture', async () => {
  const remote = vi.fn(async () => {
    throw Error('unsupported');
  });
  const close = vi.fn();
  vi.stubGlobal(
    'RTCPeerConnection',
    class {
      createDataChannel = vi.fn();
      addTrack = vi.fn();
      createOffer = async () => ({});
      setLocalDescription = async () => {};
      localDescription = { sdp: 'offer' };
      setRemoteDescription = remote;
      close = close;
    },
  );
  render(<LiveVoice {...props} />);
  await screen.findByText('Start call');
  fireEvent.change(screen.getByLabelText('Voice'), { target: { value: 'b' } });
  await waitFor(() => expect(screen.getByLabelText('Voice')).toHaveValue('b'));
  fireEvent.click(screen.getByText('Start call'));
  const starts = () =>
    vi
      .mocked(invoke)
      .mock.calls.filter((c) => c[0] === 'live_voice_start')
      .map((c) => c[1] as { sessionId: string; sdp?: string });
  await waitFor(() => expect(starts()).toHaveLength(1));
  expect(starts()[0].sdp).toBe('offer');
  expect(invoke).toHaveBeenCalledWith(
    'live_voice_save',
    expect.objectContaining({ instanceId: 'work', voice: 'b' }),
  );
  const send = (i: number, method: string, params = {}) =>
    act(() =>
      receive({ payload: { sessionId: starts()[i].sessionId, method: 'thread/realtime/' + method, params } }),
    );
  send(0, 'sdp', { sdp: 'answer' });
  await waitFor(() => expect(starts()).toHaveLength(2));
  expect(remote).toHaveBeenCalledWith({ type: 'answer', sdp: 'answer' });
  expect(close).toHaveBeenCalled();
  expect(starts()[1].sdp).toBeUndefined();
  expect(starts()[1]).toMatchObject({ nativeRtc: true });
  send(0, 'closed');
  send(1, 'started');
  await screen.findByText('Listening');
  act(() =>
    receive({
      payload: {
        sessionId: starts()[1].sessionId,
        method: 'voice/work',
        params: { active: true, label: 'Editing files' },
      },
    }),
  );
  expect(screen.getByText('Editing files')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Interrupt coding'));
  expect(invoke).toHaveBeenCalledWith(
    'live_voice_control',
    expect.objectContaining({ sessionId: starts()[1].sessionId }),
  );
  act(() =>
    receive({
      payload: {
        sessionId: starts()[1].sessionId,
        method: 'voice/approval',
        params: { key: 'once', kind: 'commandExecution', details: { command: 'cargo check' } },
      },
    }),
  );
  fireEvent.click(screen.getByText('Allow once'));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith('live_voice_control', {
      sessionId: starts()[1].sessionId,
      approval: 'once',
      allow: true,
    }),
  );
  fireEvent.click(screen.getByLabelText('Mute microphone'));
  expect(track.enabled).toBe(false);
  fireEvent.click(screen.getByLabelText('Transcript'));
  send(1, 'transcript/delta', { role: 'user', delta: 'hel' });
  expect(screen.getByText('hel')).toBeTruthy();
  send(1, 'transcript/done', { role: 'user', text: 'hello' });
  expect(screen.getByText('hello')).toBeTruthy();
  expect(props.refresh).toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('End call'));
  await waitFor(() => expect(props.close).toHaveBeenCalled());
  expect(track.stop).toHaveBeenCalled();
  expect(off).toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledWith('live_voice_stop', { sessionId: starts()[1].sessionId });
});

it('stops a late microphone grant when the window closes during setup', async () => {
  let grant!: (stream: unknown) => void;
  const getUserMedia = vi.fn(
    () =>
      new Promise((resolve) => {
        grant = resolve;
      }),
  );
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  render(<LiveVoice {...props} />);
  fireEvent.click(await screen.findByText('Start call'));
  await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
  act(() => receive({ payload: null }));
  await act(async () => grant({ getTracks: () => [track] }));
  expect(track.stop).toHaveBeenCalled();
  expect(props.conversation).not.toHaveBeenCalled();
  expect(props.close).toHaveBeenCalled();
});

it('attaches the selected Antigravity session inline and lets agy own microphone input', async () => {
  const profile = {
    ...account,
    driver: 'antigravity',
    name: 'Studio',
    id: 'agy-private',
  } as HarnessDetectionStatus;
  const mic = vi.fn();
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: mic } });
  render(<LiveVoice {...props} active={profile.id} accounts={[account, profile]} planMode />);
  fireEvent.click(await screen.findByText('Open voice'));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      'live_voice_start',
      expect.objectContaining({ instanceId: profile.id, conversationId: 'chat', planMode: true }),
    ),
  );
  const session = vi.mocked(invoke).mock.calls.find((c) => c[0] === 'live_voice_start')![1] as {
    sessionId: string;
  };
  act(() =>
    receive({ payload: { sessionId: session.sessionId, method: 'voice/terminal', params: { id: 'pty-1' } } }),
  );
  expect(await screen.findByText('Embedded pty-1')).toBeTruthy();
  expect(mic).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('Start or toggle Antigravity microphone'));
  expect(invoke).toHaveBeenCalledWith('terminal_input', { id: 'pty-1', data: '\x1b[17~' });
  fireEvent.click(screen.getByLabelText('End call'));
  await waitFor(() => expect(props.close).toHaveBeenCalled());
});
