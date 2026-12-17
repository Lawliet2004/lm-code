export interface FrameInput {
  source: string;
  t: number;
  values: [string, number][];
  ink: string;
  muted: string;
  accent: string;
}

export interface VisualFrame {
  commands: unknown[][];
  sliders: { label: string; min: number; max: number; step: number; value: number }[];
  metrics: { label: string; value: string }[];
  duration: number;
}

export type FrameResult = { frame: VisualFrame } | { error: string };

export const methods = [
  'beginPath', 'closePath', 'moveTo', 'lineTo', 'rect', 'arc', 'arcTo', 'ellipse',
  'bezierCurveTo', 'quadraticCurveTo', 'fill', 'stroke', 'clip', 'fillRect',
  'strokeRect', 'clearRect', 'fillText', 'strokeText', 'save', 'restore',
  'translate', 'rotate', 'scale', 'setLineDash',
];
export const styles = [
  'fillStyle', 'strokeStyle', 'lineWidth', 'lineJoin', 'lineCap',
  'globalAlpha', 'font', 'textAlign', 'textBaseline', 'lineDashOffset',
];

function finite(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e6;
}

// Treat all guest output as untrusted. Only known 2D operations can reach
// the canvas. Never allow object/property traversal or external resources.
export function paint(ctx: CanvasRenderingContext2D, commands: unknown[][]) {
  // Reset clips, paths and the transform stack without reallocating on every frame.
  if (typeof ctx.reset === 'function') ctx.reset();
  else ctx.canvas.width = 1280;
  ctx.scale(2, 2);
  for (const command of commands) {
    const [name, ...args] = command;
    if (typeof name !== 'string' || args.length > 8) throw Error('Invalid drawing operation');
    if (styles.includes(name)) {
      const value = args[0];
      if (finite(value) || (typeof value === 'string' && value.length <= 96)) {
        Reflect.set(ctx, name, value);
      }
    } else if (name === 'setLineDash') {
      const dash = args[0];
      if (Array.isArray(dash) && dash.length <= 32 && dash.every(finite)) ctx.setLineDash(dash);
    } else if (methods.includes(name) && args.every((v, i) =>
      finite(v) || typeof v === 'boolean' ||
      (i === 0 && name.endsWith('Text') && typeof v === 'string' && v.length <= 512),
    )) {
      Reflect.apply(Reflect.get(ctx, name), ctx, args);
    } else {
      throw Error('Unsupported drawing operation or coordinate');
    }
  }
}
