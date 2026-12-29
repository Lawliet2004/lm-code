// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { evaluateFrame } from './runtime';
import { paint, type FrameInput } from './protocol';

const input = { t: 0, values: [], ink: 'ink', muted: 'muted', accent: 'accent' } satisfies Omit<FrameInput, 'source'>;

describe('isolated visual frames', () => {
  it('computes projectile positions and updates them as time and controls change', async () => {
    const source = `// Trajectory
      const g = slider("Gravity",1,20,0.1,9.8);
      const height = s => 10*s - g*s*s/2;
      animate(20/g);
      axes(0,60,0,30,"Range (m)","Height (m)");
      plot(x => height(x/10));
      ctx.beginPath();
      ctx.arc(X(10*t),Y(height(t)),5,0,Math.PI*2);
      ctx.fill();
      metric("Height", height(t).toFixed(1));`;
    const earth = await evaluateFrame({ ...input, t: 1, source });
    const mars = await evaluateFrame({ ...input, t: 1, source, values: [['Gravity', 3.7]] });
    expect(earth.commands).toContainEqual(['fillText', 'Range (m)', 345, 349, 522]);
    expect(earth.metrics[0].value).toBe('5.1');
    expect(earth.sliders[0].value).toBe(9.8);
    expect(mars.sliders[0].value).toBe(3.7);
    expect(mars.duration).toBeCloseTo(20 / 3.7);
    expect(mars.commands.find(c => c[0] === 'arc')).not.toEqual(earth.commands.find(c => c[0] === 'arc'));
    expect(earth.commands.filter(c => c[0] === 'lineTo').length).toBeGreaterThan(500);
    const start = await evaluateFrame({ ...input, source });
    expect(start.metrics[0].value).toBe('0.0');
  });

  it('has no browser, network, native or worker bindings and resets globals', async () => {
    await evaluateFrame({ ...input, source: 'globalThis.leak = 1' });
    const scene = await evaluateFrame({ ...input, source: `
      metric("Host", [typeof window, typeof document, typeof fetch, typeof require,
        typeof postMessage, typeof __TAURI_INTERNALS__, typeof process, typeof leak].join(","))` });
    expect(scene.metrics[0].value).toBe(Array(8).fill('undefined').join(','));
  });

  it('stops infinite programs, rejects bad controls and bounds output', async () => {
    for (const source of ['while(true){}', 'slider("bad",2,1,1,0)', 'for(let i=0;i<7000;i++) ctx.fillRect(0,0,1,1)', 'ctx.arc(']) {
      await expect(evaluateFrame({ ...input, source })).rejects.toBeDefined();
    }
    expect((await evaluateFrame({ ...input, source: 'animate(3)' })).duration).toBe(3);
  });

  it('rejects methods outside the canvas drawing API', () => {
    const ctx = { canvas: {}, scale() {} } as unknown as CanvasRenderingContext2D;
    for (const name of ['constructor', 'drawImage', '[object Object]', 'getImageData']) {
      expect(() => paint(ctx, [[name]])).toThrow();
    }
  });
});
