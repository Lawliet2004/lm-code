import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from 'quickjs-emscripten-core';
import { z } from 'zod/v4';
import frameSource from './frame.js?raw';
import { methods, styles, type FrameInput, type VisualFrame } from './protocol';

const label = z.string().min(1).max(80);
const frameSchema = z.object({
  commands: z.array(z.array(z.unknown()).min(1).max(9)).max(6000),
  sliders: z.array(z.object({
    label, min: z.number(), max: z.number(), step: z.number().positive(), value: z.number(),
  }).refine(s => s.min < s.max && s.value >= s.min && s.value <= s.max)).max(16),
  metrics: z.array(z.object({ label, value: z.string().max(120) })).max(16),
  duration: z.number().min(0).max(3600),
});

// The WebAssembly module is reused, but evalCode creates a fresh guest VM.
// No host functions, modules or pending asynchronous jobs are provided.
const engine = newQuickJSWASMModuleFromVariant(variant);
export async function evaluateFrame({ source, ...input }: FrameInput): Promise<VisualFrame> {
  if (source.length > 65536) throw Error('Visual source is too long');
  const vm = await engine;
  const args = JSON.stringify({ ...input, methods, styles });
  const program = frameSource + '(' + args + ', (ctx,t,slider,animate,metric,axes,X,Y,plot,ink,muted,accent) => {\n"use strict";\n' + source + '\n})';
  const result = vm.evalCode(program, {
    memoryLimitBytes: 8 * 1024 * 1024,
    maxStackSizeBytes: 256 * 1024,
    // Only for programs that never end. This runs beside the window, and a slow or busy
    // computer needs far more than one frame's time for a good program.
    shouldInterrupt: shouldInterruptAfterDeadline(Date.now() + 800),
  });
  if (typeof result !== 'string' || result.length > 512 * 1024) throw Error('Invalid or oversized visual');
  const parsed = frameSchema.safeParse(JSON.parse(result));
  if (!parsed.success) throw Error('Check the slider ranges, duration and drawing commands');
  return parsed.data;
}
