import { RequestError, type Request } from '../../../src/enterprise/api';

export const SIGNED_OUT = 'signed-out';

/** The browser sends the session cookie. The extra header proves that this
 * page, and not another site, made the request. */
export const request: Request = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
  const form = body instanceof FormData;
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { 'x-lmcode-request': '1', ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    });
  } catch {
    throw new RequestError('The server cannot be reached. Check your connection.', 'offline');
  }
  const text = await response.text();
  if (response.ok) return (text ? JSON.parse(text) : undefined) as T;
  if (response.status === 401 && !path.startsWith('/v1/auth/')) window.dispatchEvent(new Event(SIGNED_OUT));
  let error: { code?: string; message?: string; rule?: string } = {};
  try { error = JSON.parse(text).error ?? {}; } catch { /* a proxy answered */ }
  throw new RequestError(error.message ?? `The server answered with an error (${response.status}).`, error.code ?? '', error.rule ?? '');
};
