// Lets the person point at elements of a page. A layer above the page takes the
// clicks, so nothing on the page is pressed. The answer waits in `answer` until it is taken.
(function () {
  var KEY = Symbol.for('lmcode.pick');
  if (window[KEY]) return;
  if (!document.body) return;
  var COLOR = '#2f6feb';
  var host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;width:100vw;height:100vh;margin:0;padding:0;border:0;overflow:hidden;background:transparent;cursor:crosshair;z-index:2147483647;pointer-events:auto';
  var root = host.attachShadow({ mode: 'closed' });
  var part = function (css) { var node = document.createElement('div'); node.style.cssText = css; root.appendChild(node); return node; };
  var frame = function () { return part('position:absolute;box-sizing:border-box;border:2px solid ' + COLOR + ';border-radius:3px;background:rgba(47,111,235,.13);display:none'); };
  var hover = frame();
  var tag = part('position:absolute;max-width:70vw;padding:3px 8px;border-radius:6px;background:' + COLOR + ';color:#fff;font:600 12px/1.4 system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:none');
  var chosen = [], current = null, below = [], at = null;

  var clean = function (text, most) { text = String(text || '').replace(/\s+/g, ' ').trim(); return text.length > most ? text.slice(0, most - 1) + '…' : text; };
  var escape = function (text) { return window.CSS && CSS.escape ? CSS.escape(text) : text.replace(/[^\w-]/g, '\\$&'); };
  var one = function (selector, scope) { try { return scope.querySelectorAll(selector).length === 1; } catch (_) { return false; } };
  function selectorOf(node) {
    var parts = [], scope = node.getRootNode();
    for (var el = node; el && el.nodeType === 1 && el.localName !== 'html'; el = el.parentElement) {
      if (el.id && one('#' + escape(el.id), scope)) { parts.unshift('#' + escape(el.id)); break; }
      var test = el.getAttribute('data-testid');
      if (test && one('[data-testid="' + escape(test) + '"]', scope)) { parts.unshift('[data-testid="' + test + '"]'); break; }
      // Generated class names change with every build.
      var names = [].filter.call(el.classList, function (name) { return name.length < 32 && !/^(css|sc|jsx|svelte)-|[A-Za-z]+_[\w-]*__?[\w-]{5,}$|^_|\d{4,}/.test(name); }).slice(0, 2);
      var own = el.localName + names.map(function (name) { return '.' + escape(name); }).join('');
      var twins = el.parentElement ? [].filter.call(el.parentElement.children, function (other) { return other.matches(own); }) : [];
      if (twins.length > 1) own += ':nth-child(' + ([].indexOf.call(el.parentElement.children, el) + 1) + ')';
      parts.unshift(own);
      if (parts.length > 1 && one(parts.join(' > '), scope)) break;
    }
    return clean(parts.join(' > '), 300);
  }
  // Frameworks in development mode say which component made an element, and where it is written.
  function madeBy(node) {
    var names = [], source = '', put = function (name) { if (name && name.length > 1 && names.indexOf(name) < 0 && names.length < 5) names.push(name); };
    var file = function (name, line) { if (!source && name) source = String(name).replace(/^https?:\/\/[^/]+/, '').replace(/[?#].*$/, '').replace(/^\/@fs/, '') + (line ? ':' + line : ''); };
    try {
      for (var el = node; el && !names.length; el = el.parentElement) {
        var key = Object.keys(el).filter(function (name) { return /^__reactFiber\$|^__reactInternalInstance\$/.test(name); })[0];
        for (var fiber = key && el[key], depth = 0; fiber && depth < 60; fiber = fiber._debugOwner || fiber.return, depth++) {
          var type = fiber.type && (fiber.type.render || fiber.type.type || fiber.type);
          if (fiber._debugSource) file(fiber._debugSource.fileName, fiber._debugSource.lineNumber);
          else if (depth === 0 && fiber._debugStack) {
            var line = String(fiber._debugStack.stack || '').split('\n').filter(function (text) { return /\bhttps?:|\bfile:/.test(text) && !/node_modules|react-dom|jsx-dev-runtime|\/chunk-/.test(text); })[0];
            file((/((?:https?|file):\/\/[^\s)]+?)(?::\d+)*\)?$/.exec(line || '') || [])[1]);
          }
          if (typeof type === 'function') put(type.displayName || type.name);
        }
        for (var vue = el.__vueParentComponent; vue; vue = vue.parent) { put(vue.type && (vue.type.name || vue.type.__name)); file(vue.type && vue.type.__file); }
        if (el.__svelte_meta && el.__svelte_meta.loc) { file(el.__svelte_meta.loc.file, el.__svelte_meta.loc.line); put((/([\w-]+)\.svelte$/.exec(el.__svelte_meta.loc.file) || [])[1]); }
        if (el.getAttribute('data-astro-source-file')) { file(el.getAttribute('data-astro-source-file'), parseInt(el.getAttribute('data-astro-source-loc'), 10)); put('Astro'); }
      }
    } catch (_) { /* Another version of a framework. */ }
    return { names: names, source: clean(source, 300) };
  }
  function markup(node) {
    var copy = node.cloneNode(true);
    [].forEach.call([copy].concat([].slice.call(copy.querySelectorAll('*'))), function (el) {
      if (el !== copy && /^(script|style|noscript|template)$/i.test(el.localName)) { el.remove(); return; }
      // What somebody typed or a signed address is nobody else's business.
      if (el.localName === 'input') el.removeAttribute('value');
      [].slice.call(el.attributes).forEach(function (attribute) {
        if (/nonce|token|secret|password/i.test(attribute.name) || attribute.value.length > 200) el.setAttribute(attribute.name, '…');
      });
    });
    return clean(copy.outerHTML, 1500);
  }
  function describe(node) {
    var box = node.getBoundingClientRect(), look = getComputedStyle(node), made = madeBy(node), styles = {};
    ['display', 'position', 'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'padding', 'margin', 'gap', 'border', 'border-radius', 'box-shadow', 'opacity'].forEach(function (name) {
      var value = look.getPropertyValue(name);
      if (value && !/^(none|normal|auto|static|0px|0px none .*|rgba\(0, 0, 0, 0\)|1)$/.test(value)) styles[name] = clean(value, 120);
    });
    return {
      tag: node.localName, name: label(node), selector: selectorOf(node), text: clean(node.innerText || node.textContent, 200), role: node.getAttribute('role') || '', label: clean(node.getAttribute('aria-label') || node.getAttribute('alt') || node.getAttribute('title') || '', 120),
      components: made.names.map(function (name) { return clean(name, 80); }), source: made.source, html: markup(node), styles: styles,
      box: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }, view: { width: innerWidth, height: innerHeight },
    };
  }
  function label(node) {
    var name = node.localName + (node.id ? '#' + node.id : '') + [].slice.call(node.classList, 0, 2).map(function (one) { return '.' + one; }).join('');
    return clean(name, 60);
  }
  function outline(box, node) {
    var place = node.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = place.x + 'px'; box.style.top = place.y + 'px'; box.style.width = place.width + 'px'; box.style.height = place.height + 'px';
    return place;
  }
  function show(node) {
    current = node;
    if (!node) { hover.style.display = tag.style.display = 'none'; return; }
    var place = outline(hover, node);
    tag.textContent = label(node) + '  ' + Math.round(place.width) + ' × ' + Math.round(place.height);
    tag.style.display = 'block';
    var under = place.bottom + 30 < innerHeight;
    tag.style.left = Math.max(4, Math.min(place.x, innerWidth - tag.offsetWidth - 4)) + 'px';
    tag.style.top = (under ? place.bottom + 6 : place.y > 30 ? place.y - 28 : 6) + 'px';
  }
  function under(x, y) {
    host.style.pointerEvents = 'none';
    var node = document.elementFromPoint(x, y);
    while (node && node.shadowRoot) { var inner = node.shadowRoot.elementFromPoint(x, y); if (!inner || inner === node) break; node = inner; }
    host.style.pointerEvents = 'auto';
    return node && node !== document.documentElement ? node : null;
  }
  function finish(answer) { state.answer = answer; stop(); }
  function stop() {
    window.removeEventListener('keydown', keys, true);
    window.removeEventListener('scroll', again, true);
    host.remove();
  }
  var again = function () { if (at) show(under(at.x, at.y)); chosen.forEach(function (one) { outline(one.frame, one.node); }); };
  function keys(event) {
    if (event.key === 'Tab') return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.key === 'Escape') finish([]);
    else if (event.key === 'ArrowUp' && current && current.parentElement && current.parentElement !== document.documentElement) { below.push(current); show(current.parentElement); }
    else if (event.key === 'ArrowDown' && below.length) show(below.pop());
    else if (event.key === 'Enter' && (current || chosen.length)) take(false);
  }
  function take(more) {
    var known = chosen.filter(function (one) { return one.node === current; })[0];
    if (known && more) { known.frame.remove(); chosen.splice(chosen.indexOf(known), 1); return; }
    if (current && !known && chosen.length < 5) { var box = frame(); outline(box, current); chosen.push({ node: current, frame: box }); }
    if (!more) finish(chosen.map(function (one) { return describe(one.node); }));
  }
  host.addEventListener('pointermove', function (event) {
    at = { x: event.clientX, y: event.clientY };
    var node = under(at.x, at.y);
    if (node !== current && below.indexOf(node) < 0) { below = []; show(node); }
  });
  host.addEventListener('click', function (event) { event.preventDefault(); if (!current) show(under(event.clientX, event.clientY)); if (current) take(event.shiftKey); });
  window.addEventListener('keydown', keys, true);
  window.addEventListener('scroll', again, true);
  var state = { answer: undefined, stop: stop };
  Object.defineProperty(window, KEY, { configurable: true, value: state });
  // A dialog of the page is above everything outside of it.
  var dialogs = document.querySelectorAll('dialog[open]');
  (dialogs[dialogs.length - 1] || document.documentElement).appendChild(host);
  try { host.setAttribute('popover', 'manual'); host.showPopover(); } catch (_) { host.removeAttribute('popover'); }
})();
