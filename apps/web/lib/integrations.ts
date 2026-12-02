// Types and helpers for Settings > Custom integrations.

export interface EventField { path: string; label: string; type: string }
export interface EventInfo { type: string; label: string; objectType: string; description: string; fields: EventField[] }
export type AuthType = 'none' | 'bearer' | 'api_key' | 'basic' | 'oauth2';
export interface Rule { field: string; op: string; value?: unknown }
export interface WebhookConfig {
  url: string; method: 'POST' | 'PUT' | 'PATCH'; contentType: 'json' | 'form' | 'urlencoded';
  auth: { type: AuthType; apiKeyName?: string; apiKeyIn?: 'header' | 'query'; username?: string; tokenUrl?: string; clientId?: string; scope?: string };
  headers: { name: string; value?: string; secret?: boolean }[];
  events: string[]; conditions: { match: 'all' | 'any'; rules: Rule[] } | null; includeImports: boolean;
  payload: unknown; successCodes: string; retry: { maxAttempts: number; baseSeconds: number }; timeoutSeconds: number; sign: boolean;
}
export interface Integration {
  id: string; kind: 'webhook_out' | 'webhook_in' | 'api'; name: string; description: string | null; status: 'draft' | 'active' | 'paused';
  config: WebhookConfig; secretHints: Record<string, string>; hasSecrets: boolean; lastExecutedAt: string | null;
  successCount: number; failureCount: number; createdBy: string | null; createdAt: string; updatedAt: string;
}
export interface Execution {
  id: string; integrationId: string; jobId: number | null; direction: 'out' | 'in'; eventType: string | null; eventId: number | null; isTest: boolean;
  method: string | null; url: string | null; responseStatus: number | null; durationMs: number | null; attempt: number;
  status: 'pending' | 'processing' | 'success' | 'failed' | 'retrying' | 'abandoned'; error: string | null; createdAt: string; finishedAt: string | null;
  request?: { headers?: Record<string, string>; body?: unknown } | null; response?: { headers?: Record<string, string>; body?: string; truncated?: boolean } | null;
}
export interface TestResult {
  ok: boolean; status: number | null; error: string | null; durationMs: number; executionId: string; eventType: string; isTestData: boolean;
  request: { method: string; url: string; headers: Record<string, string>; body: unknown } | null;
  response: { headers: Record<string, string>; body: string; truncated: boolean } | null;
}

export const KIND_LABEL: Record<Integration['kind'], string> = { webhook_out: 'Outgoing webhook', webhook_in: 'Incoming webhook', api: 'API connection' };
export const STATUS_TONE = { draft: 'neutral', active: 'success', paused: 'warning' } as const;
export const EXEC_TONE = { pending: 'neutral', processing: 'info', success: 'success', failed: 'danger', retrying: 'warning', abandoned: 'danger' } as const;
export const EXEC_LABEL = { pending: 'Pending', processing: 'Processing', success: 'Successful', failed: 'Failed', retrying: 'Retrying', abandoned: 'Abandoned' } as const;

export const OPERATORS: [string, string][] = [
  ['equals', 'is'], ['not_equals', 'is not'], ['contains', 'contains'], ['not_contains', 'does not contain'], ['starts_with', 'starts with'],
  ['is_empty', 'is empty'], ['is_not_empty', 'is not empty'], ['greater_than', 'is more than'], ['less_than', 'is less than'], ['in', 'is one of (comma-separated)'],
  ['changed', 'changed'], ['changed_to', 'changed to'], ['changed_from', 'changed from'],
];
export const NO_VALUE = new Set(['is_empty', 'is_not_empty', 'changed']);

export const AUTH_SECRETS: Record<AuthType, { key: string; label: string }[]> = {
  none: [], bearer: [{ key: 'token', label: 'Bearer token' }], api_key: [{ key: 'apiKey', label: 'API key' }], basic: [{ key: 'password', label: 'Password' }],
  oauth2: [{ key: 'clientSecret', label: 'Client secret' }, { key: 'refreshToken', label: 'Refresh token (optional)' }],
};

export const DEFAULT_CONFIG: WebhookConfig = {
  url: '', method: 'POST', contentType: 'json', auth: { type: 'none' }, headers: [], events: [], conditions: null, includeImports: false,
  payload: null, successCodes: '2xx', retry: { maxAttempts: 8, baseSeconds: 60 }, timeoutSeconds: 10, sign: true,
};

// ---------------------------------------------------------------- field mapping rows <-> payload template

export type RowKind = 'field' | 'static' | 'template';
export interface MapRow { id: number; key: string; kind: RowKind; value: string }
let seq = 1;
export const newRow = (r: Omit<MapRow, 'id'>): MapRow => ({ id: seq++, ...r });

const ONLY_VAR = /^\{\{\s*([^{}]+?)\s*\}\}$/;

/** Sets a value at "a.b.0.c"; number parts make lists. */
function setPath(target: Record<string, unknown>, path: string, value: unknown) {
  const parts = path.split('.').filter(Boolean);
  let cur: Record<string, unknown> | unknown[] = target;
  parts.forEach((p, i) => {
    const last = i === parts.length - 1;
    const key: string | number = Array.isArray(cur) ? Number(p) : p;
    if (last) { (cur as Record<string | number, unknown>)[key] = value; return; }
    const nextIsIndex = /^\d+$/.test(parts[i + 1]);
    let next = (cur as Record<string | number, unknown>)[key];
    if (next === undefined || next === null || typeof next !== 'object') { next = nextIsIndex ? [] : {}; (cur as Record<string | number, unknown>)[key] = next; }
    cur = next as Record<string, unknown> | unknown[];
  });
}

export function rowsToPayload(rows: MapRow[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const r of rows) {
    if (!r.key.trim()) continue;
    const v = r.kind === 'field' ? `{{${r.value}}}` : r.kind === 'template' ? r.value : staticValue(r.value);
    setPath(out, r.key.trim(), v);
  }
  return out;
}

function staticValue(v: string): unknown {
  if (/^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  if (v === 'true' || v === 'false') return v === 'true';
  return v;
}

/** Rows for a payload, or null when it cannot be shown as rows (then the JSON editor is used). */
export function payloadToRows(payload: unknown): MapRow[] | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const rows: MapRow[] = [];
  const walk = (v: unknown, path: string): boolean => {
    if (v && typeof v === 'object') {
      const entries = Array.isArray(v) ? v.map((x, i) => [String(i), x] as const) : Object.entries(v);
      if (entries.length === 0) return false;
      return entries.every(([k, x]) => !k.includes('.') && walk(x, path ? `${path}.${k}` : k));
    }
    if (typeof v === 'string') {
      const m = ONLY_VAR.exec(v);
      rows.push(newRow(m && !m[1].includes('??') ? { key: path, kind: 'field', value: m[1] } : v.includes('{{') ? { key: path, kind: 'template', value: v } : { key: path, kind: 'static', value: v }));
      return true;
    }
    rows.push(newRow({ key: path, kind: 'static', value: String(v) }));
    return v !== null;
  };
  return walk(payload, '') ? rows : null;
}

const snake = (s: string) => s.replace(/^props\./, '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase();

/** Suggested mapping for an event: what happened, plus every field of the record under "data". */
export function suggestRows(event: EventInfo | undefined): MapRow[] {
  const rows: MapRow[] = [
    newRow({ key: 'event', kind: 'field', value: 'event.type' }),
    newRow({ key: 'event_id', kind: 'field', value: 'event.id' }),
    newRow({ key: 'occurred_at', kind: 'field', value: 'event.occurredAt' }),
  ];
  for (const f of event?.fields ?? []) {
    if (f.path.startsWith('event.') || ['record.createdBy', 'record.updatedBy', 'record.deletedAt'].includes(f.path)) continue;
    const name = f.path.replace(/^record\./, '').replace(/^names\./, '');
    const key = f.path.startsWith('names.') ? `data.${snake(name)}_name` : f.path === 'record.id' ? 'data.id' : `data.${snake(name)}`;
    if (rows.some((r) => r.key === key)) continue;
    rows.push(newRow({ key, kind: 'field', value: f.path }));
  }
  return rows;
}

export const fmtWhen = (s: string | null) => (s ? new Date(s).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'Never');
