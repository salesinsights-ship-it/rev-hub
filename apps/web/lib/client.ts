'use client';
// Browser-side calls to the API (same origin: Next forwards /api in development, Caddy in production).

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly details?: Record<string, unknown>) { super(message); }
}

/** A path inside this site to go back to after signing in, or '/' (never another site: no "//" or "http"). */
export function safeNext(v: string | null | undefined): string {
  return v && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') && !v.startsWith('/sign-in') ? v : '/';
}

/** Sends the person to sign in, and back to this page afterwards. */
export function toSignIn(): never {
  window.location.href = `/sign-in?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
  throw new ApiError(401, 'Please sign in');
}

export const SESSION_ENDED = 'You have been signed out, so this was not saved. What you typed is still here: open the CRM in a new tab, sign in there, then come back to this tab and save again.';

export async function api<T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, extraHeaders?: Record<string, string>, signal?: AbortSignal): Promise<T> {
  const headers = { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extraHeaders };
  const r = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: Object.keys(headers).length ? headers : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (r.status === 401) {
    // Reading a page: go and sign in, then come back here. Saving: stay on the page so nothing typed is lost
    // (audit finding: a session ending mid-edit sent people to sign-in and threw away their changes).
    if (method === 'GET') toSignIn();
    throw new ApiError(401, SESSION_ENDED);
  }
  if (r.status === 204) return undefined as T;
  const data = await r.json().catch(() => {
    if (r.ok) throw new ApiError(r.status, method === 'GET' ? 'Unexpected server response.' : 'Save could not be confirmed. Reload to check before retrying.');
    return {};
  });
  if (!r.ok) throw new ApiError(r.status, Array.isArray(data.message) ? data.message.join(', ') : data.message ?? 'Something went wrong', data.details);
  return data as T;
}

export const qs = (o: Record<string, string | number | undefined | null>) =>
  Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');

/**
 * Downloads a CSV export part by part (each request stays well under the hosting limit on response size) and saves
 * the joined file. `path` is the export address with its filters, for example /records/contacts/export?q=asha.
 * onProgress gets rows saved so far and the total.
 */
export async function downloadCsv(path: string, onProgress?: (done: number, total: number) => void): Promise<number> {
  const parts: string[] = [];
  let after = '';
  let total = 0;
  let fileName = 'export.csv';
  let done = 0;
  for (;;) {
    const sep = path.includes('?') ? '&' : '?';
    const r = await fetch(`/api${path}${sep}${qs({ part: 1, after })}`, { credentials: 'same-origin' });
    if (r.status === 401) toSignIn();
    if (!r.ok) {
      const data = await r.json().catch(() => ({}));
      throw new ApiError(r.status, data.message ?? 'The export did not work', data.details);
    }
    const text = await r.text();
    parts.push(text);
    total = Number(r.headers.get('x-row-count') ?? 0);
    fileName = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? fileName;
    done += text.split('\r\n').length - 1 - (after ? 0 : 1);
    onProgress?.(Math.min(done, total), total);
    after = r.headers.get('x-next-part') ?? '';
    if (!after) break;
  }
  const url = URL.createObjectURL(new Blob(parts, { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return total;
}
