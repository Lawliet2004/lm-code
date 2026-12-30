import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Glide, springStep } from './glide';

describe('gliding to the end', () => {
  it('arrives without passing the end, and quickly', () => {
    let position = 0, velocity = 0;
    const path = Array.from({ length: 30 }, () => ([position, velocity] = springStep(position, 100, velocity, 16))[0]);
    expect(path.every((value, index) => value <= 100.01 && (!index || value >= path[index - 1]))).toBe(true);
    expect(path[Math.ceil(320 / 16)]).toBeGreaterThan(98);
  });

  it('moves evenly while lines keep arriving', () => {
    // One 26 px line every 208 ms, as a steady answer adds them.
    let position = 0, velocity = 0;
    const path: number[] = [];
    for (let frame = 0; frame < 130; frame++) {
      [position, velocity] = springStep(position, (Math.floor(frame / 13) + 1) * 26, velocity, 16);
      path.push(position);
    }
    const steps = path.slice(1).map((value, index) => value - path[index]);
    expect(Math.max(...steps)).toBeLessThan(8);
  });
});

describe('an element that follows its end', () => {
  let now = 0;
  let queue: FrameRequestCallback[] = [];
  const frames = (count: number) => { for (let index = 0; index < count; index++) { now += 16; const run = queue; queue = []; run.forEach(step => step(now)); } };
  const box = (height: number) => {
    let top = 0;
    const element = { scrollHeight: height, clientHeight: 400 } as { scrollHeight: number; clientHeight: number; scrollTop: number };
    Object.defineProperty(element, 'scrollTop', { get: () => top, set: value => { top = Math.round(Math.min(Math.max(0, value), element.scrollHeight - element.clientHeight)); } });
    return element as unknown as HTMLElement & { scrollHeight: number };
  };
  beforeEach(() => {
    now = 0; queue = [];
    vi.stubGlobal('requestAnimationFrame', (step: FrameRequestCallback) => queue.push(step));
    vi.stubGlobal('cancelAnimationFrame', () => { queue = []; });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('reaches an end that moves, then rests', () => {
    const element = box(1000);
    const glide = new Glide(element);
    glide.follow(); frames(4);
    expect(element.scrollTop).toBeGreaterThan(200);
    element.scrollHeight = 1100; frames(40);
    expect(element.scrollTop).toBe(700);
    expect(glide.active).toBe(false);
  });

  it('gives way to a person at once', () => {
    const element = box(1000), taken = vi.fn();
    const glide = new Glide(element, { taken });
    glide.follow(); frames(3);
    element.scrollTop = 50; frames(5);
    expect(element.scrollTop).toBe(50);
    expect(taken).toHaveBeenCalledOnce();
  });

  it('stops when following ends', () => {
    let following = true;
    const element = box(1000);
    const glide = new Glide(element, { allowed: () => following });
    glide.follow(); frames(2);
    const at = element.scrollTop;
    following = false; frames(5);
    expect(element.scrollTop).toBe(at);
  });

  it('keeps going when a change of layout moved the view', () => {
    const element = box(1000), taken = vi.fn(() => false);
    const glide = new Glide(element, { taken });
    glide.follow(); frames(6);
    // A row was replaced: for a moment the content was shorter, which pulled the view up.
    element.scrollHeight = 620; element.scrollTop = 220; element.scrollHeight = 1020; frames(40);
    expect(taken).toHaveBeenCalledOnce();
    expect(element.scrollTop).toBe(620);
    // Content that only got shorter leaves the view at its end.
    element.scrollHeight = 700; element.scrollTop = 300; glide.follow(); frames(4);
    expect(taken).toHaveBeenCalledOnce();
    expect(element.scrollTop).toBe(300);
  });
});
