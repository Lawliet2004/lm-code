import { useEffect, useState } from 'react';
import { api, nativeAvailable } from '../lib/api';
import { useSidebarRouter } from '../lib/sidebarContext';
import type { DevServer } from '../lib/types';

const EVERY = 3000;
/** What the open project serves right now, such as `vite` on port 5173. */
export function DevServers({ onOpen }: { onOpen: (url: string) => void }) {
  const root = useSidebarRouter()?.workspacePath;
  const [servers, setServers] = useState<DevServer[]>([]);
  useEffect(() => {
    if (!nativeAvailable || !api.devServers || !root) { setServers([]); return; }
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      if (!document.hidden) try { const found = await api.devServers(root); if (current) setServers(found); } catch { /* The address field still works. */ }
      if (current) timer = setTimeout(() => void read(), EVERY);
    };
    void read();
    return () => { current = false; if (timer) clearTimeout(timer); };
  }, [root]);
  if (!servers.length) return null;
  return <div className="dev-servers" role="group" aria-label="Running in this project"><small>Running in this project</small>
    {servers.map(server => <button key={server.port} type="button" title={server.folder} onClick={() => onOpen(server.url)}><i aria-hidden="true" /><strong>localhost:{server.port}</strong><span>{server.name}</span></button>)}</div>;
}
