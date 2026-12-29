import { expect, it } from 'vitest';
import { queueStatus } from './queueStatus';

const run = { followUps: [{ content: 'a', steer: false }, { content: 'b', steer: false }], queuePaused: false, error: '' };

it('counts waiting messages and reports what holds them', () => {
  expect(queueStatus(undefined)).toBeNull();
  expect(queueStatus({ ...run, followUps: [], queuePaused: true })).toBeNull();
  expect(queueStatus(run)).toEqual({ count: 2, paused: false, label: '2 queued messages' });
  expect(queueStatus({ ...run, queuePaused: true })?.label).toBe('2 queued messages, paused');
  expect(queueStatus({ ...run, error: 'Failed' })?.paused).toBe(true);
  expect(queueStatus({ ...run, queuePaused: true }, true)?.paused).toBe(false);
});
