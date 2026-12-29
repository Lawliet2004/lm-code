import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import { useSessionRuns } from './useSessionRuns';

beforeEach(() => localStorage.clear());

it('follows a queue that another window changes', () => {
  localStorage.setItem('lmcode:queue:t', JSON.stringify([{ content: 'one', steer: false }]));
  const { result } = renderHook(() => useSessionRuns());
  expect(result.current.runs.t.followUps).toHaveLength(1);
  const notify = () => window.dispatchEvent(new StorageEvent('storage', { key: 'lmcode:queue:t', storageArea: localStorage }));
  localStorage.setItem('lmcode:queue:t', JSON.stringify([{ content: 'one', steer: false }, { content: 'two', steer: false }]));
  act(notify);
  expect(result.current.runs.t.followUps).toHaveLength(2);
  localStorage.removeItem('lmcode:queue:t');
  act(notify);
  expect(result.current.runs.t.followUps).toHaveLength(0);
});
