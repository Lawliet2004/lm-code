import { describe, expect, it } from 'vitest';
import { Flow, wordEnd } from './flow';

/** What is on screen every 16 ms while text arrives as `[time, length]`. */
function play(arrivals: [at: number, length: number][], until: number, endAt?: number) {
  const flow = new Flow();
  const shown: number[] = [];
  let ended = false;
  for (let now = 0; now <= until; now += 16) {
    for (const [at, length] of arrivals) if (at > now - 16 && at <= now) flow.receive(length, now);
    if (endAt !== undefined && !ended && now >= endAt) { ended = true; flow.receive(arrivals[arrivals.length - 1][1], now, true); }
    shown.push(flow.advance(now));
  }
  return shown;
}
const steps = (shown: number[]) => shown.slice(1).map((value, index) => value - shown[index]);

describe('an even flow of text', () => {
  it('spreads large pieces until the next one arrives', () => {
    const pieces = Array.from({ length: 12 }, (_, index): [number, number] => [index * 400, (index + 1) * 260]);
    const shown = play(pieces, 4800);
    // After it has learned the rhythm, no frame shows more than a few words and none stands still.
    const settled = steps(shown).slice(80, 270);
    expect(Math.max(...settled)).toBeLessThan(20);
    expect(settled.filter(step => step === 0)).toHaveLength(0);
  });

  it('stays close behind a steady stream', () => {
    const shown = play(Array.from({ length: 100 }, (_, index): [number, number] => [index * 34, (index + 1) * 8]), 3400);
    shown.forEach((value, frame) => expect((Math.floor(frame * 16 / 34) + 1) * 8 - value).toBeLessThan(60));
  });

  it('never keeps text back for long', () => {
    for (const length of [40, 2_000, 60_000]) {
      const shown = play([[0, length]], 1200);
      expect(shown[Math.ceil(920 / 16)]).toBeCloseTo(length, 3);
    }
    const ended = play([[0, 300], [400, 600]], 900, 416);
    expect(ended[Math.ceil(680 / 16)]).toBeCloseTo(600, 3);
  });

  it('only ever moves forward', () => {
    const shown = play([[0, 100], [30, 400], [500, 410], [505, 900]], 1600);
    expect(steps(shown).every(step => step >= 0)).toBe(true);
    expect(shown[shown.length - 1]).toBeCloseTo(900, 3);
  });
});

describe('where text may stop', () => {
  it('keeps words whole', () => {
    expect('Read the file first'.slice(0, wordEnd('Read the file first', 11))).toBe('Read the');
    expect(wordEnd('Reading', 3)).toBe(0);
    expect(wordEnd('Read the file', 99)).toBe(13);
  });
  it('does not wait for a space that may never come', () => {
    const url = `See https://example.com/${'a'.repeat(200)}`;
    expect(wordEnd(url, 120)).toBe(120);
    expect(wordEnd('検索結果の一致部分を強調表示します', 5)).toBe(5);
    // Half of an emoji is not a character.
    expect(wordEnd(`${'x'.repeat(40)}😀😀`, 41)).toBe(40);
  });
});
