import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { forgetTerminal, noteTerminalOutput, useDevServers } from './devServers';

it('finds a coloured address split between chunks and forgets it with its terminal', () => {
  const { result } = renderHook(() => useDevServers());
  const stop = vi.fn();
  act(() => {
    noteTerminalOutput('t', '/repo', '  Local: http://localhost:\x1b[1m51', stop);
    noteTerminalOutput('t', '/repo', '73\x1b[22m/\r\nNetwork: http://192.168.1.4:5173/\r\n', stop);
    noteTerminalOutput('t', '/repo', 'again http://localhost:5173/\r\nhttp://0.0.0.0:8000.\r\n', stop);
  });
  expect(result.current.map(server => server.url)).toEqual(['http://localhost:5173', 'http://localhost:8000']);
  act(() => forgetTerminal('t'));
  expect(result.current).toEqual([]);
});
