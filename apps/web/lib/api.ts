import 'server-only';
import { readApi } from './read-api';
import { cookies } from 'next/headers';

const API = (process.env.API_INTERNAL_URL ?? 'http://localhost:4000').replace(/\/$/, '');

export interface Me { id: string; orgId: string; email: string; name: string; image: string | null; status: string; role: string | null; mustChangePassword: boolean; hasPassword: boolean }

/** Calls the API from the server, passing on the signed-in user's cookie. null = not signed in / not allowed. */
export async function apiGet<T>(path: string): Promise<T | null> {
  const cookie = (await cookies()).toString();
  const r = await readApi(`${API}/api${path}`, cookie);
  if (r.status === 401 || r.status === 403) return null;
  if (!r.ok) throw new Error(`API ${path} failed: ${r.status}`);
  return (await r.json()) as T;
}
