// Feature 2: Receive a webhook. Another system sends requests to a unique address; each request is checked
// (signature or key, time stamp, size), saved, answered at once, and then turned into a contact in the background.
// While the integration is a draft, requests are only recorded ("listening") so the fields can be mapped.
import { createHash, createHmac } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  actorOf, createRecord, customFields, findDuplicates, getExecution, getPath, invalid, loadIntegration, objectDef, schema, updateExecution,
  updateRecord, bumpIntegrationCounters, type IntegrationRow, type JobRow, type Row, type TenantDb,
} from '@crm/db';
import { MASK, clip, maskHeaders } from './sanitize';
import { safeEqual, type SecretBox } from './secrets';
import type { JobResult } from './runner';
import { openSecrets } from './webhook-out';

export const RECEIVE = 'webhook.receive';
/** Largest request body accepted (also enforced by the body parser in main.ts). */
export const MAX_BODY_BYTES = 1024 * 1024;
/** How far a signed request's time stamp may be from now. */
export const TOLERANCE_SECONDS = 300;

export type Verification = 'hmac' | 'header_key';
export const IN_METHODS = ['POST', 'PUT', 'PATCH'] as const;
export type InMethod = (typeof IN_METHODS)[number];
export type InContentType = 'json' | 'form' | 'any';
export const TRANSFORMS = ['none', 'trim', 'lower', 'upper', 'title', 'first_word', 'after_first_word', 'digits', 'date'] as const;
export type Transform = (typeof TRANSFORMS)[number];
export type OnMatch = 'fill' | 'update' | 'skip' | 'create';

/** One CRM field and where its value comes from: a field of the request (source) or a fixed value. */
export interface FieldMap { target: string; source?: string; value?: string; transform?: Transform; fallback?: string }

export interface WebhookInConfig {
  verification: Verification;
  headerName: string;          // header_key: the header that carries the key
  method: InMethod;            // the HTTP method senders use; others are refused (405)
  contentType: InContentType;  // 'json', 'form' or 'any'; anything else is refused (415)
  object: 'contact';
  recordPath: string;          // where the record sits in the request, '' for the top level (e.g. "data")
  eventIdPath: string;         // optional field holding the sender's unique event id
  mappings: FieldMap[];
  onMatch: OnMatch;            // what to do when a contact with the same email (or phone) exists
  ownerId: string | null;      // owner of new contacts; null = the admin who activated the integration
}

/** Contact fields a webhook may set (owner is set by the rules, ids and system fields never). */
const NOT_MAPPABLE = new Set(['ownerId']);
export const builtInTargets = () => Object.entries(objectDef('contact').fields).filter(([k]) => !NOT_MAPPABLE.has(k)).map(([name, f]) => ({ name, label: f.label, type: f.type as string, values: f.values ?? null }));

export async function contactTargets(t: TenantDb) {
  const custom = (await customFields(t, 'contact')).map((f) => ({ name: f.name, label: `${f.label} (custom field)`, type: f.type as string, values: f.options ?? null }));
  return [...builtInTargets(), ...custom];
}

const PATH = /^[A-Za-z0-9_$@\-. ]{0,200}$/;

/** Checks what the wizard sent. Activation also needs a mapping that can make a contact. */
export function validateWebhookIn(input: Partial<WebhookInConfig>, forActivation: boolean, targets: { name: string }[]): WebhookInConfig {
  const c = input ?? {};
  const verification = (c.verification ?? 'hmac') as Verification;
  // Requests are always checked: "address only" is not offered (anyone who saw the address could add contacts).
  if (!['hmac', 'header_key'].includes(verification)) throw invalid('Choose how requests are checked: signature or secret key');
  const headerName = String(c.headerName ?? 'X-Webhook-Key').trim() || 'X-Webhook-Key';
  if (!/^[A-Za-z0-9-]{1,64}$/.test(headerName)) throw invalid('The key header name can use letters, numbers and dashes');
  const method = String(c.method ?? 'POST').toUpperCase() as InMethod;
  if (!IN_METHODS.includes(method)) throw invalid('Choose POST, PUT or PATCH as the expected method');
  // Integrations made before this setting accepted both kinds of body, so a missing value keeps that.
  const contentType = (c.contentType ?? 'any') as InContentType;
  if (!['json', 'form', 'any'].includes(contentType)) throw invalid('Choose JSON, form fields or either as the expected content type');
  const recordPath = String(c.recordPath ?? '').trim();
  const eventIdPath = String(c.eventIdPath ?? '').trim();
  if (!PATH.test(recordPath) || !PATH.test(eventIdPath)) throw invalid('Field paths can use letters, numbers, dots, dashes and underscores');
  const onMatch = (c.onMatch ?? 'fill') as OnMatch;
  if (!['fill', 'update', 'skip', 'create'].includes(onMatch)) throw invalid('Choose what happens when the contact already exists');
  const ownerId = c.ownerId ? String(c.ownerId) : null;
  const known = new Set(targets.map((x) => x.name));
  const raw = Array.isArray(c.mappings) ? c.mappings : [];
  if (raw.length > 100) throw invalid('Map up to 100 fields');
  const seen = new Set<string>();
  const mappings: FieldMap[] = [];
  for (const m of raw) {
    const target = String(m?.target ?? '').trim();
    if (!target) continue;
    if (!known.has(target)) throw invalid(`"${target}" is not a contact field`);
    if (seen.has(target)) throw invalid(`${target} is mapped twice`);
    seen.add(target);
    const source = m.source !== undefined && m.source !== null && String(m.source).trim() !== '' ? String(m.source).trim() : undefined;
    const value = source === undefined && m.value !== undefined && m.value !== null ? String(m.value).slice(0, 2000) : undefined;
    if (source !== undefined && !PATH.test(source)) throw invalid(`"${source}" is not a valid field path`);
    if (source === undefined && value === undefined) throw invalid(`Choose where ${target} comes from`);
    const transform = (m.transform ?? 'none') as Transform;
    if (!TRANSFORMS.includes(transform)) throw invalid(`Unknown change "${transform}"`);
    const fallback = m.fallback !== undefined && m.fallback !== null && String(m.fallback) !== '' ? String(m.fallback).slice(0, 2000) : undefined;
    mappings.push({ target, ...(source !== undefined ? { source } : { value }), transform, ...(fallback !== undefined ? { fallback } : {}) });
  }
  if (forActivation) {
    if (mappings.length === 0) throw invalid('Map at least one field before activating');
    if (!['email', 'firstName', 'lastName'].some((k) => seen.has(k))) throw invalid('Map the email or a name: a contact needs one of them');
  }
  return { verification, headerName, method, contentType, object: 'contact', recordPath, eventIdPath, mappings, onMatch, ownerId };
}

// ---------------------------------------------------------------- checking a request

export type Check = { ok: true } | { ok: false; status: number; error: string };

/**
 * Signature: header X-CRM-Signature "t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${body}` with the signing secret>"
 * (the same scheme the CRM uses for the webhooks it sends). Key: the secret in the chosen header (or "Bearer <secret>").
 */
export function verifyRequest(cfg: WebhookInConfig, secret: string | undefined, headers: Record<string, string | string[] | undefined>, body: Buffer, now = Date.now()): Check {
  if (!secret) return { ok: false, status: 503, error: 'This integration has no secret yet' };
  const h = (n: string) => { const v = headers[n.toLowerCase()]; return Array.isArray(v) ? v[0] : v; };
  if (cfg.verification === 'header_key') {
    const v = h(cfg.headerName);
    if (!v) return { ok: false, status: 401, error: `The ${cfg.headerName} header is missing` };
    const given = /^Bearer\s+/i.test(v) ? v.replace(/^Bearer\s+/i, '') : v;
    return safeEqual(given, secret) ? { ok: true } : { ok: false, status: 401, error: `The key in ${cfg.headerName} is wrong` };
  }
  const sig = h('x-crm-signature');
  if (!sig) return { ok: false, status: 401, error: 'The X-CRM-Signature header is missing' };
  const parts = Object.fromEntries(sig.split(',').map((p) => p.trim().split('=')).filter((p) => p.length === 2)) as Record<string, string>;
  const ts = Number(parts.t);
  if (!parts.t || !Number.isFinite(ts) || !parts.v1) return { ok: false, status: 401, error: 'X-CRM-Signature must look like t=<time>,v1=<signature>' };
  if (Math.abs(now / 1000 - ts) > TOLERANCE_SECONDS) return { ok: false, status: 401, error: 'The signature time stamp is more than 5 minutes old (or the sender\'s clock is wrong)' };
  const expected = createHmac('sha256', secret).update(`${parts.t}.`).update(body).digest('hex');
  return safeEqual(parts.v1, expected) ? { ok: true } : { ok: false, status: 401, error: 'The signature does not match. Check the signing secret and that the body is signed exactly as sent.' };
}

/** JSON or form fields (only the expected one when set). Anything else is refused (415). */
export function parseBody(raw: Buffer, contentType: string | undefined, expected: InContentType = 'any'): { ok: true; value: unknown } | { ok: false; status: number; error: string } {
  const ct = (contentType ?? '').split(';')[0].trim().toLowerCase();
  const isForm = ct === 'application/x-www-form-urlencoded';
  if (expected === 'json' && isForm) return { ok: false, status: 415, error: 'This webhook expects JSON (content-type: application/json), not form fields' };
  if (expected === 'form' && !isForm) return { ok: false, status: 415, error: `This webhook expects form fields (content-type: application/x-www-form-urlencoded), not ${ct || 'no content type'}` };
  const text = raw.toString('utf8');
  if (ct === 'application/x-www-form-urlencoded') {
    const out: Record<string, string | string[]> = {};
    for (const [k, v] of new URLSearchParams(text)) out[k] = k in out ? [...([] as string[]).concat(out[k]), v] : v;
    return { ok: true, value: out };
  }
  if (ct === 'application/json' || ct.endsWith('+json') || ct === '' || ct === 'text/plain') {
    if (text.trim() === '') return { ok: false, status: 400, error: 'The request body is empty' };
    try { return { ok: true, value: JSON.parse(text) }; } catch { return { ok: false, status: 400, error: 'The request body is not valid JSON' }; }
  }
  return { ok: false, status: 415, error: `Send JSON or form fields (this request was ${ct})` };
}

/** The sender's own event id (for skipping repeats): configured field, then common headers, then a hash of the body. */
export function eventIdOf(cfg: WebhookInConfig, headers: Record<string, string | string[] | undefined>, value: unknown, raw: Buffer): { id: string; from: string } {
  if (cfg.eventIdPath) {
    const v = getPath(value, cfg.eventIdPath);
    if (v !== undefined && v !== null && String(v) !== '') return { id: String(v).slice(0, 120), from: cfg.eventIdPath };
  }
  for (const n of ['idempotency-key', 'x-event-id', 'x-request-id', 'x-webhook-id']) {
    const v = headers[n];
    const s = Array.isArray(v) ? v[0] : v;
    if (s) return { id: s.slice(0, 120), from: n };
  }
  return { id: `sha256:${createHash('sha256').update(raw).digest('hex').slice(0, 40)}`, from: 'body' };
}

/** Headers as kept in the history: credentials masked, the integration's own secret removed. */
export function shownHeaders(headers: Record<string, string | string[] | undefined>, secret?: string): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) if (v !== undefined && !/^(x-forwarded-|x-vercel-|x-real-ip|forwarded$|cookie$)/i.test(k)) flat[k] = Array.isArray(v) ? v.join(', ') : v;
  return maskHeaders(flat, secret ? [secret] : []);
}

export const maskKey = (key: string) => `/api/hooks/in/${MASK}${key.slice(-4)}`;

// ---------------------------------------------------------------- mapping

const title = (s: string) => s.toLowerCase().replace(/(^|[\s\-'])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());

/** Dates as YYYY-MM-DD from ISO text, day/month/year (as written in India) or unix time. */
export function toDate(v: string): string | null {
  const s = v.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return iso(+m[3], +m[2], +m[1]);
  if (/^\d{9,13}$/.test(s)) { const d = new Date(s.length > 10 ? +s : +s * 1000); return d.toISOString().slice(0, 10); }
  const d = Date.parse(s);
  return Number.isNaN(d) ? null : new Date(d).toISOString().slice(0, 10);
}
function iso(y: number, mo: number, d: number) {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

export function applyTransform(v: unknown, t: Transform = 'none'): unknown {
  if (t === 'none' || v === null || v === undefined || typeof v === 'object') return v;
  const s = String(v);
  switch (t) {
    case 'trim': return s.trim().replace(/\s+/g, ' ');
    case 'lower': return s.trim().toLowerCase();
    case 'upper': return s.trim().toUpperCase();
    case 'title': return title(s.trim());
    case 'first_word': return s.trim().split(/\s+/)[0] ?? '';
    case 'after_first_word': return s.trim().split(/\s+/).slice(1).join(' ');
    case 'digits': return s.replace(/[^\d+]/g, '');
    case 'date': return toDate(s) ?? s;
  }
  return v;
}

const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);

/** Turns one request into contact fields. Empty values are left out, so they never clear existing data. */
export function mapRecord(cfg: WebhookInConfig, body: unknown): { input: Row; record: unknown } {
  const record = cfg.recordPath ? getPath(body, cfg.recordPath) : body;
  const input: Row = {};
  for (const m of cfg.mappings) {
    let v: unknown = m.source !== undefined ? getPath(record, m.source) : m.value;
    if (typeof v === 'number' || typeof v === 'boolean') v = m.target.startsWith('props.') ? v : String(v);
    v = applyTransform(v, m.transform);
    if (isEmpty(v) && m.fallback !== undefined) v = m.fallback;
    if (!isEmpty(v)) input[m.target] = v;
  }
  return { input, record };
}

// ---------------------------------------------------------------- applying it to the CRM

export interface Outcome { action: 'created' | 'updated' | 'unchanged' | 'skipped'; recordId: string; fields: string[]; matchedBy?: 'email' | 'phone' }

/** Who the changes are made as: the admin who last saved or activated the integration. */
export async function actorFor(t: TenantDb, integ: IntegrationRow) {
  const userId = integ.updatedBy ?? integ.createdBy;
  if (!userId) throw invalid('The integration has no owner; save it again');
  const [owner] = await t.select(schema.users, eq(schema.users.id, userId)).limit(1);
  if (!owner || owner.status === 'deactivated') throw invalid('The integration owner is no longer active');
  return actorOf(t, userId);
}

/**
 * Finds the existing contact: by email when the request has one, otherwise by phone or mobile (a shared school
 * phone must not merge two people). Several matches are not guessed between.
 */
export async function findMatch(t: TenantDb, actor: Awaited<ReturnType<typeof actorOf>>, input: Row): Promise<{ id: string; title: string; by: 'email' | 'phone' } | null> {
  if (input.email) {
    const rows = await findDuplicates(t, actor, 'contact', { email: input.email });
    if (rows.length > 1) throw invalid(`${rows.length} contacts have this email; nothing was changed. Merge them, then replay this request.`);
    return rows[0] ? { id: String(rows[0].id), title: rows[0].title, by: 'email' } : null;
  }
  if (input.phone || input.mobile) {
    const rows = await findDuplicates(t, actor, 'contact', { phone: input.phone, mobile: input.mobile });
    if (rows.length > 1) throw invalid(`${rows.length} contacts have this phone number; nothing was changed. Merge them, then replay this request.`);
    if (rows[0]) return { id: String(rows[0].id), title: rows[0].title, by: 'phone' };
  }
  return null;
}

/** Creates or updates the contact for one mapped request. */
export async function applyToCrm(t: TenantDb, integ: IntegrationRow, cfg: WebhookInConfig, input: Row): Promise<Outcome> {
  if (!input.email && !input.firstName && !input.lastName) throw invalid('The request had no email or name for the contact (check the field mapping)');
  const actor = await actorFor(t, integ);
  const match = cfg.onMatch === 'create' ? null : await findMatch(t, actor, input);
  if (!match) {
    const id = await createRecord(t, actor, 'contact', { originalSource: 'API', ...input, ownerId: cfg.ownerId ?? actor.userId }, { source: 'api' });
    return { action: 'created', recordId: id, fields: Object.keys(input) };
  }
  if (cfg.onMatch === 'skip') return { action: 'skipped', recordId: match.id, fields: [], matchedBy: match.by };
  let patch: Row = { ...input };
  delete patch.originalSource; delete patch.originalSourceDetail; // where a contact first came from never changes
  if (cfg.onMatch === 'fill') {
    const [cur] = (await t.select(schema.contacts, eq(schema.contacts.id, match.id)).limit(1)) as Row[];
    const props = ((cur?.props ?? {}) as Row);
    patch = Object.fromEntries(Object.entries(patch).filter(([k]) => (k.startsWith('props.') ? isEmpty(props[k.slice(6)]) : isEmpty(cur?.[k]))));
  }
  if (Object.keys(patch).length === 0) return { action: 'unchanged', recordId: match.id, fields: [], matchedBy: match.by };
  const r = await updateRecord(t, actor, 'contact', match.id, patch, { source: 'api' });
  return { action: r.changed.length ? 'updated' : 'unchanged', recordId: match.id, fields: r.changed, matchedBy: match.by };
}

export const describeOutcome = (o: Outcome) =>
  o.action === 'created' ? 'Created a new contact'
    : o.action === 'skipped' ? `A contact with the same ${o.matchedBy} exists; skipped as set up`
      : o.action === 'unchanged' ? `Matched an existing contact by ${o.matchedBy}; nothing to change`
        : `Updated the existing contact (matched by ${o.matchedBy}): ${o.fields.join(', ')}`;

// ---------------------------------------------------------------- background job

export interface ReceivePayload { executionId: string; body: string; contentType: string | null; eventId: string }

/** Processes one saved request. Data problems fail at once (fix the mapping, then replay); database trouble is retried. */
export function receiveHandler() {
  return async (job: JobRow, { t }: { t: TenantDb; secrets: SecretBox | null }): Promise<JobResult> => {
    const p = job.payload as unknown as ReceivePayload;
    const started = Date.now();
    const integ = await loadIntegration(t, job.integrationId!);
    const finish = async (status: 'success' | 'failed' | 'retrying' | 'abandoned', response: Record<string, unknown> | null, error: string | null) => {
      await updateExecution(t, p.executionId, { status, response, error: error?.slice(0, 2000) ?? null, durationMs: Date.now() - started, attempt: job.attempts });
      if (status !== 'retrying') await bumpIntegrationCounters(t, integ.id, status === 'success');
    };
    if (integ.status !== 'active') { await finish('failed', null, 'The integration was paused before this request was processed. Activate it, then retry.'); return { ok: false, error: 'paused', retryable: false }; }
    const cfg = integ.config as unknown as WebhookInConfig;
    const parsed = parseBody(Buffer.from(p.body, 'utf8'), p.contentType ?? undefined);
    if (!parsed.ok) { await finish('failed', null, parsed.error); return { ok: false, error: parsed.error, retryable: false }; }
    const { input } = mapRecord(cfg, parsed.value);
    try {
      const o = await applyToCrm(t, integ, cfg, input);
      await finish('success', { ...o, summary: describeOutcome(o), mapped: input }, null);
      return { ok: true };
    } catch (e) {
      const status = (e as { status?: number }).status;
      const dataProblem = typeof status === 'number' && status >= 400 && status < 500;
      const msg = (e as Error).message || 'Unknown error';
      const last = job.attempts >= job.maxAttempts;
      await finish(dataProblem ? 'failed' : last ? 'abandoned' : 'retrying', { mapped: input }, dataProblem ? msg : `Could not save: ${msg}`);
      return { ok: false, error: msg, retryable: !dataProblem };
    }
  };
}

/** A recorded request's body, parsed, for the mapping screen. */
export async function sampleOf(t: TenantDb, executionId: string) {
  const e = await getExecution(t, executionId);
  const req = (e.request ?? {}) as { body?: string; contentType?: string };
  if (typeof req.body !== 'string') return null;
  const parsed = parseBody(Buffer.from(req.body, 'utf8'), req.contentType);
  return parsed.ok ? { executionId: e.id, receivedAt: e.createdAt, isTest: e.isTest, body: parsed.value } : null;
}

/** The body as shown in the history (large bodies are cut there; the queued job keeps all of it). */
export const keptBody = (raw: Buffer) => clip(raw.toString('utf8'));

export function openSigning(box: SecretBox | null, integ: IntegrationRow): string | undefined {
  try { return openSecrets(box, integ).signingSecret; } catch { return undefined; }
}
