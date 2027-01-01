import { useCallback, useEffect, useState } from 'react';
import { api, nativeAvailable } from './api';

/** Another computer that is reached through SSH. */
export interface Tunnel {
  id: string; name: string; host: string; page: number; local: number; ports: number[]; always: boolean;
  /** Its LM Code, as this computer sees it. */
  url: string;
  state: 'off' | 'connecting' | 'on' | 'waiting'; problem: string | null;
}
export type TunnelWish = Partial<Pick<Tunnel, 'host' | 'name' | 'page' | 'ports' | 'always'>>;

export function useTunnels() {
  const [list, setList] = useState<Tunnel[]>([]);
  useEffect(() => {
    if (!nativeAvailable || !api.tunnels) return;
    let current = true;
    const read = () => void api.tunnels('list').then(next => { if (current) setList(next); }, () => {});
    read();
    const stop = api.onTunnelsChanged(read);
    return () => { current = false; void stop.then(off => off(), () => {}); };
  }, []);
  const act = useCallback(async (action: 'save' | 'open' | 'close' | 'remove', id?: string, wish?: TunnelWish) => {
    const next = await api.tunnels(action, id, wish);
    setList(next);
    return next;
  }, []);
  return { tunnels: list, act };
}
/** `3000, 5173` or `3000 5173`. */
export function readPorts(text: string): number[] {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  if (parts.some(part => !/^\d{1,5}$/.test(part))) throw new Error('Write numbers with commas between them, such as 3000, 5173.');
  return parts.map(Number);
}
