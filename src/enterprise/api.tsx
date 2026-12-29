import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

/** Sends one request to the organization's server. The desktop app sends it
 * through its backend, the console with fetch. */
export type Request = <T = unknown>(method: string, path: string, body?: unknown) => Promise<T>;

export class RequestError extends Error {
  constructor(message: string, readonly code = '', readonly rule = '') {
    super(message);
  }
}

export interface Me {
  user: { id: string; email: string; name: string };
  organization: { id: string; name: string; slug: string };
  roles: string[];
  permissions: string[];
  scoped: { role: string; scope: string; id: string; permissions: string[] }[];
  teams: string[];
  client: string;
  unreadNotifications: number;
}

interface Session {
  request: Request;
  me: Me | null;
  /** Opens another page of the console. The desktop app has no such pages. */
  go?: (path: string) => void;
}

export const SessionContext = createContext<Session>({
  request: () => Promise.reject(new RequestError('Sign in to your organization first.')),
  me: null,
});
export const useSession = () => useContext(SessionContext);

/** Hides what the user cannot do. The server checks every request itself. */
export function useCan() {
  const { me } = useSession();
  return useCallback(
    (permission: string) =>
      !!me && (me.permissions.includes(permission) || me.scoped.some(grant => grant.permissions.includes(permission))),
    [me],
  );
}

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface Loaded<T> {
  data?: T;
  error: string;
  loading: boolean;
  reload: () => void;
}

/** Loads a path and keeps the old answer visible while a new one loads. */
export function useLoad<T>(path: string | null): Loaded<T> {
  const { request } = useSession();
  const [state, setState] = useState<{ data?: T; error: string; loading: boolean }>({ error: '', loading: !!path });
  const [round, setRound] = useState(0);
  const latest = useRef(0);
  useEffect(() => {
    if (!path) return;
    const id = ++latest.current;
    setState(old => ({ ...old, loading: true, error: '' }));
    request<T>('GET', path).then(
      data => { if (id === latest.current) setState({ data, error: '', loading: false }); },
      error => { if (id === latest.current) setState(old => ({ ...old, error: message(error), loading: false })); },
    );
    return () => { latest.current++; };
  }, [path, request, round]);
  const reload = useCallback(() => setRound(n => n + 1), []);
  return { ...state, reload };
}

/** Builds a query string without empty values. */
export function query(values: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== '' && value !== null && value !== undefined && value !== false) search.set(key, String(value));
  }
  const text = search.toString();
  return text && `?${text}`;
}

const dollars = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
/** Amounts are stored in millionths of a dollar. */
export function money(micros: number | null | undefined): string {
  if (micros === null || micros === undefined) return 'Unknown';
  if (micros > 0 && micros < 10_000) return '< $0.01';
  return dollars.format(micros / 1e6);
}
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
export const count = (value: number | null | undefined) =>
  value === null || value === undefined ? 'Unknown' : value < 10_000 ? value.toLocaleString() : compact.format(value);

export function when(value: string | number | null | undefined): string {
  if (!value) return 'Never';
  const date = new Date(typeof value === 'number' ? value * 1000 : value);
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** `camelCase` and `dotted.names` as words, for values the server names. */
export function words(value: string): string {
  const text = value.replace(/[._-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}
