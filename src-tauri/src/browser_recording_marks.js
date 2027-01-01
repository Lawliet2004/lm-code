// Shows where the pointer is, clicks and shortcut keys while a page is recorded.
// It runs again every second: a new page needs it too, and it ends by itself when nobody asks anymore.
(function () {
  var KEY = Symbol.for('lmcode.recording');
  if (window[KEY]) { window[KEY].seen = Date.now(); return; }
  if (!document.documentElement) return;
  var host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647';
  var root = host.attachShadow({ mode: 'closed' });
  var part = function (css) { var node = document.createElement('div'); node.style.cssText = css; root.appendChild(node); return node; };
  var halo = part('position:absolute;left:-22px;top:-22px;width:44px;height:44px;border-radius:50%;background:rgba(255,205,60,.38);box-shadow:0 0 0 1.5px rgba(170,120,0,.35);opacity:0;transition:opacity .2s');
  var keys = part('position:absolute;left:50%;bottom:26px;transform:translateX(-50%);padding:8px 15px;border-radius:11px;background:rgba(20,22,28,.86);color:#fff;font:600 19px/1.2 system-ui,sans-serif;white-space:pre;opacity:0;transition:opacity .18s');
  var hide;
  var off = [];
  var on = function (type, run) {
    window.addEventListener(type, run, { capture: true, passive: true });
    off.push(function () { window.removeEventListener(type, run, { capture: true }); });
  };
  var move = function (event) { halo.style.transform = 'translate(' + event.clientX + 'px,' + event.clientY + 'px)'; halo.style.opacity = '1'; };
  on('pointermove', move);
  on('pointerdown', function (event) {
    move(event);
    var ring = part('position:absolute;left:' + (event.clientX - 26) + 'px;top:' + (event.clientY - 26) + 'px;width:52px;height:52px;border-radius:50%;box-sizing:border-box;border:3px solid rgba(230,120,0,.95)');
    var done = function () { ring.remove(); };
    if (ring.animate) ring.animate([{ transform: 'scale(.35)', opacity: 1 }, { transform: 'scale(1.15)', opacity: 0 }], { duration: 520, easing: 'cubic-bezier(.2,.6,.3,1)' }).onfinish = done; else setTimeout(done, 520);
  });
  on('pointerout', function (event) { if (!event.relatedTarget) halo.style.opacity = '0'; });
  var NAMES = { ' ': 'Space', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Escape: 'Esc', Enter: '↵ Enter', Backspace: '⌫', Delete: 'Del', Tab: '⇥ Tab', PageUp: 'Page up', PageDown: 'Page down', Home: 'Home', End: 'End' };
  on('keydown', function (event) {
    var mods = (event.ctrlKey ? 'Ctrl + ' : '') + (event.altKey ? 'Alt + ' : '') + (event.metaKey ? '⌘ + ' : '');
    // What somebody types is their business. Only keys that do something are shown.
    var name = NAMES[event.key] || (/^F\d+$/.test(event.key) ? event.key : mods && event.key.length === 1 ? event.key.toUpperCase() : '');
    if (!name || !mods && event.key === ' ' || event.repeat) return;
    keys.textContent = mods + (event.shiftKey ? 'Shift + ' : '') + name;
    keys.style.opacity = '1';
    clearTimeout(hide);
    hide = setTimeout(function () { keys.style.opacity = '0'; }, 1100);
  });
  var end = function () { clearInterval(watch); clearTimeout(hide); off.forEach(function (stop) { stop(); }); host.remove(); delete window[KEY]; };
  var watch = setInterval(function () { if (Date.now() - window[KEY].seen > 4000) end(); }, 1000);
  Object.defineProperty(window, KEY, { configurable: true, value: { seen: Date.now(), end: end } });
  document.documentElement.appendChild(host);
})();
