import { useSyncExternalStore } from 'react';

export interface DevServer { tab: string; root: string; url: string; /** Ends the terminal that printed the address. */ stop: () => void }

let servers: DevServer[] = [];
const tails = new Map<string, string>();
const listeners = new Set<() => void>();

function publish(next: DevServer[]) {
  servers = next;
  listeners.forEach(listener => listener());
}
export function useDevServers() {
  return useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => servers);
}

// Dev servers color the port, so escape codes appear inside the address.
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;
const ADDRESS = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d{2,5}(?![\d])(?:\/[^\s"'<>)\]]*)?/g;

/** Remember local addresses that a terminal printed. */
export function noteTerminalOutput(tab: string, root: string, data: string, stop: () => void) {
  const text = ((tails.get(tab) ?? '') + data).replace(ESCAPES, '');
  // An address can be split between two chunks. Its line ends when it is whole.
  const end = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1;
  tails.set(tab, text.slice(end).slice(-500));
  const found = [...text.slice(0, end).matchAll(ADDRESS)].map(([url]) =>
    url.replace(/\/\/(?:0\.0\.0\.0|\[::\])/, '//localhost').replace(/[.,;:]+$/, '').replace(/\/$/, ''));
  const known = new Set(servers.filter(server => server.tab === tab).map(server => server.url));
  const fresh = [...new Set(found)].filter(url => !known.has(url));
  if (!fresh.length) return;
  const mine = [...servers.filter(server => server.tab === tab), ...fresh.map(url => ({ tab, root, url, stop }))].slice(-5);
  publish([...servers.filter(server => server.tab !== tab), ...mine]);
}

export function forgetTerminal(tab: string) {
  tails.delete(tab);
  if (servers.some(server => server.tab === tab)) publish(servers.filter(server => server.tab !== tab));
}
