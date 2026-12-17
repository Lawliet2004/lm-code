import { evaluateFrame } from './runtime';
import type { FrameInput, FrameResult } from './protocol';

self.onmessage = async (event: MessageEvent<FrameInput>) => {
  try {
    self.postMessage({ frame: await evaluateFrame(event.data) } satisfies FrameResult);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({ error: message.slice(0, 240) } satisfies FrameResult);
  }
};
