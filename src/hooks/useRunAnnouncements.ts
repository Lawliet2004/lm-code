import { useEffect, useRef } from 'react';
import { announce } from '../lib/announcer';

export type RunPhase = 'idle' | 'working' | 'waiting';

/** Says when the open thread starts, needs the person, and ends. */
export function useRunAnnouncements(thread: string, phase: RunPhase, outcome: 'done' | 'stopped' | 'failed') {
  const last = useRef({ thread, phase });
  const ended = useRef(outcome);
  ended.current = outcome;
  useEffect(() => {
    const before = last.current;
    last.current = { thread, phase };
    // Opening a thread is not something that happened in it. A new one gets its ID when it is sent.
    if (before.phase === phase || (before.thread !== thread && !(before.thread === 'new' && phase === 'working'))) return;
    if (phase === 'waiting') announce('Waiting for your approval.');
    else if (phase === 'working') { if (before.phase === 'idle') announce('Working on your message.'); }
    else announce(ended.current === 'failed' ? 'The response failed.' : ended.current === 'stopped' ? 'The response was stopped.' : 'The response is ready.');
  }, [thread, phase]);
}
