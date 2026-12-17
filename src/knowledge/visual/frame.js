// Imported as text. This function runs entirely inside QuickJS, once per frame.
// Only JSON crosses the boundary. No DOM, WebView or worker bindings are exposed.
(function frame({ t, values, ink, muted, accent, methods, styles }, draw) {
  const commands = [], sliders = [], metrics = [];
  let duration = 0;
  const emit = (...args) => {
    if (commands.length >= 6000) throw Error("Too many drawing operations");
    commands.push(args);
  };
  const ctx = { canvas: { width: 640, height: 360 } };
  for (const name of methods) ctx[name] = (...args) => emit(name, ...args);
  for (const name of styles) {
    let current;
    Object.defineProperty(ctx, name, {
      get: () => current,
      set: value => { current = value; emit(name, value); },
    });
  }
  ctx.fillStyle = ink;
  ctx.strokeStyle = ink;
  ctx.font = '16px sans-serif';
  ctx.lineWidth = 2;
  const slider = (label, min, max, step, initial) => {
    const v = values.find(entry => entry[0] === label)?.[1] ?? initial;
    const value = Math.max(min, Math.min(max, v));
    sliders.push({ label, min, max, step, value });
    return value;
  };
  const metric = (label, value) => metrics.push({ label, value: String(value) });
  const animate = seconds => { duration = seconds; };

  let left = -5, right = 5, bottom = -3, top = 3;
  let x0 = 52, y0 = 324;
  const x1 = 606, y1 = 24;
  const X = x => x0 + (x1 - x0) * (x - left) / (right - left);
  const Y = y => y0 - (y0 - y1) * (y - bottom) / (top - bottom);
  function axes(xMin, xMax, yMin, yMax, xLabel, yLabel) {
    if (!(xMin < xMax && yMin < yMax)) throw Error('Invalid axis limits');
    left = xMin; right = xMax; bottom = yMin; top = yMax;
    x0 = yLabel ? 84 : 56;
    y0 = xLabel ? 300 : 324;
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = muted;
    ctx.lineWidth = 1;
    ctx.font = '15px sans-serif';
    for (let i = 0; i <= 4; i++) {
      const x = left + i * (right - left) / 4, y = bottom + i * (top - bottom) / 4;
      ctx.beginPath();
      ctx.globalAlpha = 0.22;
      ctx.moveTo(X(x), y1); ctx.lineTo(X(x), y0);
      ctx.moveTo(x0, Y(y)); ctx.lineTo(x1, Y(y));
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.textAlign = 'center';
      ctx.fillText(String(+x.toPrecision(4)), X(x), y0 + 23, 62);
      ctx.textAlign = 'right';
      ctx.fillText(String(+y.toPrecision(4)), x0 - 8, Y(y) + 4, 46);
    }
    const ox = Math.min(x1, Math.max(x0, X(0))), oy = Math.min(y0, Math.max(y1, Y(0)));
    ctx.beginPath();
    ctx.moveTo(x0, oy); ctx.lineTo(x1, oy);
    ctx.moveTo(ox, y1); ctx.lineTo(ox, y0);
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.textAlign = 'center';
    ctx.font = '16px sans-serif';
    if (xLabel) ctx.fillText(xLabel, (x0 + x1) / 2, 349, x1 - x0);
    if (yLabel) {
      ctx.translate(18, (y0 + y1) / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(yLabel, 0, 0, y0 - y1);
    }
    ctx.restore();
  }
  function plot(fn, color = accent) {
    ctx.save();
    ctx.beginPath(); ctx.rect(x0, y1, x1 - x0, y0 - y1); ctx.clip();
    ctx.beginPath();
    ctx.strokeStyle = color;
    let last;
    for (let i = 0; i <= 554; i++) {
      const x = left + i * (right - left) / 554, y = Y(fn(x));
      if (!Number.isFinite(y) || Math.abs(y) > 1e5) { last = undefined; continue; }
      if (last === undefined || Math.abs(y - last) > y0 - y1) ctx.moveTo(X(x), y);
      else ctx.lineTo(X(x), y);
      last = y;
    }
    ctx.stroke();
    ctx.restore();
  }
  draw(ctx, t, slider, animate, metric, axes, X, Y, plot, ink, muted, accent);
  return JSON.stringify({ commands, sliders, metrics, duration });
})
