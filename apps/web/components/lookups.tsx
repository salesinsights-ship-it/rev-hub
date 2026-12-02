'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';

export interface Field { name: string; label: string; type: string; required: boolean; values: string[] | null; ref: string | null; custom?: boolean; helpText?: string | null }
export interface Stage { id: string; name: string; position: number; probability: number; state: 'open' | 'won' | 'lost' }
export interface Pipeline { id: string; name: string; productId: string; product: string | null; stages: Stage[] }
export interface Lookups { users: { id: string; name: string }[]; products: { id: string; name: string }[]; pipelines: Pipeline[] }

let cache: Promise<Lookups> | null = null;
/** Owner names, products and pipelines, loaded once per page view. */
export function useLookups(): Lookups | null {
  const [v, setV] = useState<Lookups | null>(null);
  useEffect(() => {
    cache ??= Promise.all([api<Lookups['users']>('GET', '/users/options'), api<Lookups['products']>('GET', '/products'), api<Pipeline[]>('GET', '/pipelines')])
      .then(([users, products, pipelines]) => ({ users, products, pipelines }));
    cache.then(setV).catch(() => { cache = null; });
  }, []);
  return v;
}
export function resetLookups() { cache = null; }

const fieldCache = new Map<string, Promise<Field[]>>();
export function useFields(slug: string): Field[] | null {
  const [v, setV] = useState<Field[] | null>(null);
  useEffect(() => {
    if (!fieldCache.has(slug)) fieldCache.set(slug, api<Field[]>('GET', `/records/${slug}/fields`));
    fieldCache.get(slug)!.then(setV).catch(() => fieldCache.delete(slug));
  }, [slug]);
  return v;
}
/** Forget loaded field lists (after an admin changes custom fields). */
export function resetFields() { fieldCache.clear(); }

export interface MeInfo { id: string; name: string; role: string | null }
let meCache: Promise<MeInfo> | null = null;
export function useMe(): MeInfo | null {
  const [v, setV] = useState<MeInfo | null>(null);
  useEffect(() => { meCache ??= api<MeInfo>('GET', '/me'); meCache.then(setV).catch(() => { meCache = null; }); }, []);
  return v;
}
export const isAdminRole = (role: string | null | undefined) => role === 'Super Admin' || role === 'Org Admin';
