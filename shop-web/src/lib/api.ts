/**
 * JSON calls to the shop API. Changing requests carry the CSRF header the server requires.
 * Errors carry the server's code, with the message in Greek, or English on the storefront when
 * the visitor chose it (lib/errors.ts).
 */
import { errorMessage, offlineMessage } from './errors';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

async function call<T>(method: string, url: string, body?: unknown, raw?: Blob): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['x-shop-csrf'] = '1';
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (raw) headers['content-type'] = 'application/octet-stream';
  let res: Response;
  try {
    res = await fetch(url, { method, headers, credentials: 'same-origin', body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  } catch {
    throw new ApiError(0, offlineMessage(), 'NETWORK');
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = (json as { error?: { message?: string; code?: string; details?: unknown } }).error;
    throw new ApiError(res.status, errorMessage(res.status, e?.code, e?.message ?? `HTTP ${res.status}`, e?.details), e?.code, e?.details);
  }
  return ((json as { data?: T }).data ?? json) as T;
}

export const api = {
  get: <T>(url: string) => call<T>('GET', url),
  post: <T>(url: string, body?: unknown) => call<T>('POST', url, body ?? {}),
  patch: <T>(url: string, body: unknown) => call<T>('PATCH', url, body),
  put: <T>(url: string, body: unknown) => call<T>('PUT', url, body),
  del: <T>(url: string) => call<T>('DELETE', url),
  upload: <T>(url: string, file: Blob) => call<T>('POST', url, undefined, file),
};

/** Query string from an object, skipping empty values. */
export function qs(params: Record<string, string | number | boolean | undefined | null>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}
