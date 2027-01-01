// Shows a page the way it looks in a light or a dark system, whatever this system uses.
// Runs before the page's own scripts, and again when the choice changes.
(function (first) {
  if (window.__lmcodeScheme) { window.__lmcodeScheme(first); return; }
  var QUERY = /\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi;
  var mode = 'system', lists = [], written = new WeakMap(), sheetOf = new WeakMap();
  var real = window.matchMedia && window.matchMedia.bind(window);
  var asks = function (text) { QUERY.lastIndex = 0; return QUERY.test(text || ''); };
  // One of these is always true and the other never, on any screen.
  var translate = function (text) {
    return mode === 'system' ? text : text.replace(QUERY, function (_, wanted) { return wanted.toLowerCase() === mode ? '(min-width: 0px)' : '(max-width: 0px)'; });
  };
  function media(owner) {
    try {
      var list = owner.media, original = written.get(owner);
      if (original === undefined) { if (!list || !asks(list.mediaText)) return; written.set(owner, original = list.mediaText); }
      var next = translate(original);
      if (list.mediaText !== next) list.mediaText = next;
    } catch (_) { /* A rule of another site. */ }
  }
  function walk(sheet) {
    var rules;
    try { rules = sheet.cssRules; } catch (_) { return; }
    if (!rules) return;
    for (var i = 0; i < rules.length; i++) {
      if (rules[i].media) media(rules[i]);
      if (rules[i].styleSheet) walk(rules[i].styleSheet); else if (rules[i].cssRules) walk(rules[i]);
    }
  }
  function element(node) {
    var original = sheetOf.get(node);
    if (original === undefined) { original = node.getAttribute('media'); if (!asks(original)) return; sheetOf.set(node, original); }
    var next = translate(original);
    if (node.getAttribute('media') !== next) node.setAttribute('media', next);
  }
  // Form fields and the bare page follow `color-scheme`, not a rule.
  function canvas() {
    var root = document.documentElement;
    if (!root) return;
    var old = document.getElementById('__lmcode-scheme');
    if (old) old.remove();
    var both = /light.*dark|dark.*light/;
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (mode === 'system' || !both.test(getComputedStyle(root).colorScheme || '') && !(meta && both.test(meta.content))) return;
    var style = document.createElement('style');
    style.id = '__lmcode-scheme'; style.textContent = ':root{color-scheme:' + mode + ' !important}';
    (document.head || root).appendChild(style);
  }
  function apply() {
    for (var i = 0; i < document.styleSheets.length; i++) walk(document.styleSheets[i]);
    (document.adoptedStyleSheets || []).forEach(walk);
    document.querySelectorAll('style[media],link[media],source[media]').forEach(element);
    canvas();
  }
  if (real) window.matchMedia = function (query) {
    if (!asks(query)) return real(query);
    var target = new EventTarget(), current, last;
    var list = {
      media: query, onchange: null,
      get matches() { return current.matches; },
      addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target), dispatchEvent: target.dispatchEvent.bind(target),
      addListener: function (f) { target.addEventListener('change', f); }, removeListener: function (f) { target.removeEventListener('change', f); }
    };
    function tell() {
      if (current.matches === last) return;
      last = current.matches;
      var event = new Event('change'); event.matches = last; event.media = query;
      target.dispatchEvent(event);
      if (typeof list.onchange === 'function') list.onchange(event);
    }
    function read() {
      if (current) current.removeEventListener('change', tell);
      current = real(translate(query)); current.addEventListener('change', tell);
    }
    read(); last = current.matches;
    lists.push(function () { read(); tell(); });
    return list;
  };
  var waiting = false;
  function soon() { if (waiting || mode === 'system') return; waiting = true; requestAnimationFrame(function () { waiting = false; apply(); }); }
  Object.defineProperty(window, '__lmcodeScheme', { value: function (next) {
    if (next === mode) return;
    mode = next;
    if (document.documentElement) apply();
    lists.forEach(function (read) { read(); });
  } });
  var watch = function () {
    new MutationObserver(function (records) {
      if (records.some(function (r) { return r.target.nodeName === 'STYLE' && r.target.id !== '__lmcode-scheme' || [].some.call(r.addedNodes, function (n) { return n.id !== '__lmcode-scheme' && (n.nodeName === 'STYLE' || n.nodeName === 'LINK' || n.nodeName === 'SOURCE' || n.querySelector && n.querySelector('style,link,source')); }); })) soon();
    }).observe(document, { childList: true, subtree: true });
    document.addEventListener('load', function (e) { if (e.target && e.target.nodeName === 'LINK') soon(); }, true);
    document.addEventListener('DOMContentLoaded', soon); window.addEventListener('load', soon);
  };
  watch();
  window.__lmcodeScheme(first);
})
