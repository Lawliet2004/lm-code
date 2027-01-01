import { forgetTerminal, noteTerminalOutput } from '../lib/devServers';
import { useEffect, useRef, useState } from 'react';
import { SelectionToChat } from './SelectionToChat';
import type { AttachContext } from '../lib/quotes';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { ChevronUp, ChevronDown, Search, X, RotateCcw } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { prefersReducedMotion } from '../lib/appearance';
import type { TerminalMeta } from '../lib/tabLabels';
import '@xterm/xterm/css/xterm.css';

// One PTY session per workspace tab, keyed by tab id. Sessions outlive the
// component: switching tabs detaches the UI, returning replays scrollback.
// A pending spawn is shared so StrictMode's double-mount opens one shell.
const sessionsByTab = new Map<string, string | Promise<string>>();

type ScriptRequest = { command: string; seq: number; request?: object };
// The same request survives a tab remount. Never retry ambiguous PTY writes.
const dispatched = new WeakSet<object>();

function ensureSession(tabKey: string, cols: number, rows: number, root?: string): Promise<string> {
  const existing = sessionsByTab.get(tabKey);
  if (existing) return Promise.resolve(existing);
  const spawn = api.terminalOpen(cols, rows, root)
    // The tab may have closed (or respawned) while this spawn was in
    // flight; only a still-current entry may be replaced or removed.
    .then(result => { if (sessionsByTab.get(tabKey) === spawn) sessionsByTab.set(tabKey, result.id); return result.id; })
    .catch(e => { if (sessionsByTab.get(tabKey) === spawn) sessionsByTab.delete(tabKey); throw e; });
  sessionsByTab.set(tabKey, spawn);
  return spawn;
}

/** Kill the shell owned by a closed workspace tab, if one was started. */
export function closeTerminalForTab(tabKey: string) {
  forgetTerminal(tabKey);
  const entry = sessionsByTab.get(tabKey);
  sessionsByTab.delete(tabKey);
  // A pending spawn still resolves to a shell; kill it once it lands.
  if (entry) void Promise.resolve(entry).then(id => api.terminalClose(id)).catch(() => {});
}

export function TerminalPanel({ tabKey, root, agentId, queuedCommand, onMetaChange, onAttachContext }: {
  onAttachContext?: AttachContext;
  tabKey: string;
  root?: string;
  agentId?: string;
  queuedCommand?: ScriptRequest | null;
  onMetaChange?: (meta: TerminalMeta) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const terminal = useRef<Terminal | null>(null);
  const search = useRef<SearchAddon | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [count, setCount] = useState('');
  function find(text: string, backwards = false, incremental = false) {
    const addon = search.current;
    if (!addon) return;
    if (!text) {
      addon.clearDecorations();
      setCount('');
      return;
    }
    const styles = getComputedStyle(document.documentElement);
    const accent = styles.getPropertyValue('--accent').trim();
    const options = { incremental, decorations: {
      activeMatchBorder: accent, matchBorder: styles.getPropertyValue('--secondary').trim(),
      matchOverviewRuler: accent, activeMatchColorOverviewRuler: accent,
    } };
    if (backwards) addon.findPrevious(text, options);
    else addon.findNext(text, options);
  }
  function openSearch() {
    if (input.current) { input.current.select(); return; }
    const selected = terminal.current?.getSelection() ?? '';
    const text = selected.length <= 256 && !selected.includes('\n') ? selected : '';
    setQuery(text);
    if (text) find(text, false, true);
  }
  function closeSearch() {
    find('');
    setQuery(null);
    terminal.current?.focus();
  }
  const [hasSelection, setHasSelection] = useState(false);
  const liveIdRef = useRef<string | null>(null);
  const pendingCommandRef = useRef<ScriptRequest | null>(null);
  const onMetaChangeRef = useRef(onMetaChange);
  onMetaChangeRef.current = onMetaChange;
  const [exited, setExited] = useState(false);
  const [error, setError] = useState('');
  const [nonce, setNonce] = useState(0);

  function deliver(id: string) {
    const pending = pendingCommandRef.current;
    pendingCommandRef.current = null;
    if (!pending) return;
    const key = pending.request ?? pending;
    if (dispatched.has(key)) return;
    dispatched.add(key);
    void api.terminalInput(id, `${pending.command}\r`).catch(e => {
      setError(`Script delivery failed. Check the shell before running again. ${errorMessage(e)}`);
    });
  }

  useEffect(() => {
    pendingCommandRef.current = queuedCommand ?? null;
    if (liveIdRef.current) deliver(liveIdRef.current);
  }, [queuedCommand, tabKey]);

  useEffect(() => {
    if (!nativeAvailable || !hostRef.current) return;
    const host = hostRef.current;
    const appearanceOptions = () => {
      const styles = getComputedStyle(document.documentElement);
      const token = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
      return {
        cursorBlink: !prefersReducedMotion(),
        fontFamily: token('--terminal-font', token('--font-mono', '"Cascadia Code", Consolas, monospace')),
        fontSize: Number.parseFloat(token('--terminal-font-size', token('--code-font-size', '13'))),
        theme: {
          background: token('--background', '#191a1b'),
          foreground: token('--text', '#ecedf2'),
          cursor: token('--accent-strong', '#6ee7b7'),
          selectionBackground: token('--hover', '#20222b'),
        },
      };
    };
    const term = new Terminal({
      ...appearanceOptions(),
      scrollback: 4000,
    });
    terminal.current = term;
    setHasSelection(false);
    const selection = term.onSelectionChange(() => setHasSelection(term.hasSelection()));
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    const addon = new SearchAddon();
    term.loadAddon(addon);
    search.current = addon;
    setQuery(null);
    setCount('');
    const results = addon.onDidChangeResults(({ resultIndex, resultCount }) => {
      setCount(!resultCount ? 'No matches' : resultIndex < 0 ? resultCount + '+ matches' : (resultIndex + 1) + ' of ' + resultCount);
    });
    fit.fit();
    setError('');

    let cancelled = false;
    const attach = async (retry: boolean): Promise<void> => {
      let id: string;
      try {
        id = agentId ?? await ensureSession(tabKey, term.cols, term.rows, root);
      } catch (e) {
        if (!cancelled) setError(errorMessage(e));
        return;
      }
      if (cancelled) return;
      try {
        let didExit = false;
        const result = await api.terminalAttach(id, event => {
          // The backend keeps routing events to this channel until the
          // session dies or is re-attached; drop them once torn down.
          if (cancelled) return;
          if (event.type === 'output' && event.data && root && !agentId) noteTerminalOutput(tabKey, root, event.data, () => closeTerminalForTab(tabKey));
          if (event.type === 'output' && event.data) term.write(event.data, () => {
            if (!cancelled && event.seq !== undefined) void api.terminalAck(id, event.seq).catch(e => { if (!cancelled) setError(errorMessage(e)); });
          });
          else if (event.type === 'meta') {
            onMetaChangeRef.current?.({
              cwd: event.cwd,
              home: event.home,
              title: event.title,
              processName: event.processName,
            });
          }
          else if (event.type === 'exit') {
            didExit = true;
            forgetTerminal(tabKey);
            liveIdRef.current = null;
            setExited(true);
          }
        });
        if (cancelled) return;
        if (result.cwd !== undefined || result.home !== undefined || result.title !== undefined || result.processName !== undefined) {
          onMetaChangeRef.current?.({
            cwd: result.cwd,
            home: result.home,
            title: result.title,
            processName: result.processName,
          });
        }
        liveIdRef.current = result.exited || didExit ? null : result.id;
        setExited(result.exited || didExit);
        fit.fit();
        if (liveIdRef.current) {
          void api.terminalResize(id, term.cols, term.rows).catch(e => { if (!cancelled) setError(errorMessage(e)); });
          deliver(id);
        }
        if (!input.current) term.focus();
      } catch (e) {
        // A remembered id can point at a shell killed while the tab was
        // inactive; drop it and respawn once.
        if (retry && !agentId) {
          if (sessionsByTab.get(tabKey) === id) sessionsByTab.delete(tabKey);
          return attach(false);
        }
        if (!cancelled) setError(errorMessage(e));
      }
    };
    void attach(true);

    const dataSub = term.onData(data => {
      const id = liveIdRef.current;
      if (id) void api.terminalInput(id, data).catch(e => { if (!cancelled) setError(errorMessage(e)); });
    });
    let resizeFrame: number | null = null;
    let lastCols = term.cols;
    let lastRows = term.rows;
    const syncSize = () => {
      try {
        fit.fit();
      } catch {
        return;
      }
      if (term.cols === lastCols && term.rows === lastRows) return;
      lastCols = term.cols;
      lastRows = term.rows;
      const id = liveIdRef.current;
      if (id) void api.terminalResize(id, term.cols, term.rows).catch(() => {});
    };
    const observer = new ResizeObserver(() => {
      if (resizeFrame !== null) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = null;
        if (!cancelled) syncSize();
      });
    });
    observer.observe(host);
    let lastAppearanceKey = JSON.stringify(appearanceOptions());
    const updateAppearance = () => {
      const options = appearanceOptions();
      const nextKey = JSON.stringify(options);
      if (nextKey === lastAppearanceKey) return;
      lastAppearanceKey = nextKey;
      term.options.theme = options.theme;
      term.options.fontFamily = options.fontFamily;
      term.options.fontSize = options.fontSize;
      term.options.cursorBlink = options.cursorBlink;
      syncSize();
    };
    const appearanceObserver = new MutationObserver(updateAppearance);
    appearanceObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-motion', 'data-terminal-font'] });
    const motionQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    motionQuery?.addEventListener('change', updateAppearance);
    return () => {
      cancelled = true;
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
      liveIdRef.current = null;
      results.dispose();
      search.current = null;
      dataSub.dispose();
      selection.dispose();
      terminal.current = null;
      observer.disconnect();
      appearanceObserver.disconnect();
      motionQuery?.removeEventListener('change', updateAppearance);
      term.dispose();
    };
    // nonce restarts the shell; a tabKey change re-attaches the selected tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce, tabKey, root, agentId]);

  function restart() {
    liveIdRef.current = null;
    setExited(false);
    closeTerminalForTab(tabKey);
    setNonce(n => n + 1);
  }

  if (!nativeAvailable) {
    return <p className="panel-empty">The terminal runs a real shell and needs the desktop application.</p>;
  }

  return <div className="terminal-shell" onKeyDownCapture={event => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault(); event.stopPropagation(); openSearch();
    } else if (query !== null && event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); closeSearch();
    }
  }}>
    {query === null ? <button type="button" className="icon-button terminal-search-toggle" aria-label="Find in terminal" title="Find in terminal (Ctrl+F)" onClick={openSearch}><Search size={14}/></button>
      : <div role="search" className="review-tools terminal-find">
        <input ref={input} autoFocus aria-label="Find in terminal" placeholder="Find in terminal" value={query}
          onChange={e => { setQuery(e.target.value); find(e.target.value, false, true); }}
          onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); find(query, e.shiftKey); } }} />
        <small role="status">{query && count}</small>
        <button className="icon-button" aria-label="Previous match" disabled={!query} onClick={() => find(query, true)}><ChevronUp size={14}/></button>
        <button className="icon-button" aria-label="Next match" disabled={!query} onClick={() => find(query)}><ChevronDown size={14}/></button>
        <button className="icon-button" aria-label="Close terminal search" onClick={closeSearch}><X size={14}/></button>
      </div>}
    <div className="terminal-host" ref={hostRef} />
    {query === null && hasSelection && onAttachContext && <SelectionToChat label="Add terminal selection to chat"
      onAttach={onAttachContext} read={() => {
        const text = terminal.current?.getSelection();
        return text?.trim() ? `Terminal output\n${text}` : '';
      }} />}
    {(exited || error) && <div className="terminal-status">
      <span>{error || 'Shell exited.'}</span>
      {!agentId && <button type="button" onClick={restart}><RotateCcw size={13} /> New shell</button>}
    </div>}
  </div>;
}
