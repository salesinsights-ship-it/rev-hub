// Feature 1: Send a webhook. When a chosen CRM event happens (and its conditions hold), the CRM sends a request
// to the user's address with a payload they designed. Deliveries run as background jobs with retries.
import { createHmac } from 'node:crypto';
import {
  TenantDb, activeIntegrations, checkConditions, enqueueJob, eventContext, formFields, invalid, isKnownEvent, loadIntegration, logExecution, render,
  validateConditions, type ConditionGroup, type Db, type IntegrationRow, type JobRow, type StoredEvent,
} from '@crm/db';
import { AUTH_SECRET_KEYS, applyAuth, forgetToken, validHeaderName, validateAuth, type AuthConfig } from './auth';
import { checkUrl, explainFailure, type SafeHttp, type SafeResponse, type UrlRules } from './safe-http';
import { clip, maskHeaders, maskUrl, scrubJson } from './sanitize';
import type { SecretBox } from './secrets';
import type { JobResult } from './runner';

export interface HeaderConfig { name: string; value?: string; secret?: boolean }
export interface WebhookOutConfig {
  url: string;
  method: 'POST' | 'PUT' | 'PATCH';
  contentType: 'json' | 'form' | 'urlencoded';
  auth: AuthConfig;
  headers: HeaderConfig[];
  events: string[];
  conditions: ConditionGroup | null;
  includeImports: boolean;
  payload: unknown;              // template, see @crm/db integrations/template
  payloadJson?: string;          // the same template as text: the database reorders object keys, this keeps the user's order
  successCodes: string;          // e.g. "2xx" or "200,201,202"
  retry: { maxAttempts: number; baseSeconds: number };
  timeoutSeconds: number;
  sign: boolean;                 // add an HMAC signature header so the receiver can check the sender
}

export const DELIVER = 'webhook.deliver';

export const DEFAULT_PAYLOAD = { event: '{{event.type}}', event_id: '{{event.id}}', occurred_at: '{{event.occurredAt}}', data: '{{record}}' };

/** Checks what the wizard sent. Unknown events, bad addresses and bad headers are refused with plain messages. */
export function validateWebhookOut(input: Partial<WebhookOutConfig>, forActivation = false, rules: UrlRules = {}): WebhookOutConfig {
  const c = input ?? {};
  const url = String(c.url ?? '').trim();
  if (url || forActivation) {
    try { checkUrl(url, rules); } catch (e) { throw invalid((e as Error).message); }
  }
  const method = (String(c.method ?? 'POST').toUpperCase()) as WebhookOutConfig['method'];
  if (!['POST', 'PUT', 'PATCH'].includes(method)) throw invalid('Choose POST, PUT or PATCH');
  const contentType = (c.contentType ?? 'json') as WebhookOutConfig['contentType'];
  if (!['json', 'form', 'urlencoded'].includes(contentType)) throw invalid('Choose JSON, form data or URL encoded');
  const events = Array.isArray(c.events) ? [...new Set(c.events.map(String))] : [];
  for (const e of events) if (!isKnownEvent(e)) throw invalid(`"${e}" is not an event the CRM can detect`);
  if (forActivation && events.length === 0) throw invalid('Choose at least one event that sends this webhook');
  const headers = (Array.isArray(c.headers) ? c.headers : []).map((h) => ({ name: String(h?.name ?? '').trim(), value: h?.secret ? undefined : String(h?.value ?? ''), secret: !!h?.secret }));
  if (headers.length > 30) throw invalid('Add up to 30 headers');
  for (const h of headers) {
    if (!validHeaderName(h.name)) throw invalid(`"${h.name}" is not a valid header name`);
    if (['host', 'content-length', 'transfer-encoding', 'connection'].includes(h.name.toLowerCase())) throw invalid(`The ${h.name} header is set automatically`);
  }
  let conditions: ConditionGroup | null;
  try { conditions = validateConditions(c.conditions); } catch (e) { throw invalid((e as Error).message); }
  const successCodes = String(c.successCodes ?? '2xx').trim() || '2xx';
  if (!/^(2xx|\d{3}(\s*,\s*\d{3})*)$/.test(successCodes)) throw invalid('Success codes must be "2xx" or a list such as 200, 201');
  const given = payloadOf(c);
  const payload = given === undefined ? DEFAULT_PAYLOAD : given;
  if (JSON.stringify(payload).length > 50_000) throw invalid('The payload design is too large');
  const maxAttempts = Math.round(Number(c.retry?.maxAttempts ?? 8));
  const baseSeconds = Math.round(Number(c.retry?.baseSeconds ?? 60));
  if (!(maxAttempts >= 1 && maxAttempts <= 15)) throw invalid('Attempts must be between 1 and 15');
  if (!(baseSeconds >= 10 && baseSeconds <= 3600)) throw invalid('The first retry wait must be between 10 seconds and 1 hour');
  const timeoutSeconds = Math.round(Number(c.timeoutSeconds ?? 10));
  if (!(timeoutSeconds >= 1 && timeoutSeconds <= 30)) throw invalid('The time limit must be between 1 and 30 seconds');
  return {
    url, method, contentType, auth: validateAuth(c.auth), headers, events, conditions, includeImports: !!c.includeImports, payload, payloadJson: JSON.stringify(payload),
    successCodes, retry: { maxAttempts, baseSeconds }, timeoutSeconds, sign: c.sign !== false,
  };
}

/** Secret names this configuration uses (anything else in the sealed box is dropped on save). */
export function secretKeysFor(cfg: WebhookOutConfig): string[] {
  return [...AUTH_SECRET_KEYS[cfg.auth.type], ...(cfg.auth.customHeaders ?? []).map((h) => `custom:${h}`), ...cfg.headers.filter((h) => h.secret).map((h) => `header:${h.name}`), 'signingSecret'];
}

export function isSuccess(status: number, codes: string): boolean {
  if (codes === '2xx') return status >= 200 && status < 300;
  return codes.split(',').map((s) => Number(s.trim())).includes(status);
}

/** Failures worth trying again: no answer, time-outs, rate limits and server errors. */
export const retryableStatus = (status: number) => status === 408 || status === 425 || status === 429 || status >= 500;

/** The payload design in the order the user made it (stored configs keep it as text; see payloadJson). */
export function payloadOf(c: Partial<WebhookOutConfig>): unknown {
  if (typeof c.payloadJson === 'string') { try { return JSON.parse(c.payloadJson); } catch { /* fall back */ } }
  return c.payload;
}

/** A stored config as the screens see it: the payload in the user's order, without the text copy. */
export function presentConfig(c: Record<string, unknown>): Record<string, unknown> {
  if (typeof c.payloadJson !== 'string') return c;
  const { payloadJson: _p, ...rest } = c;
  return { ...rest, payload: payloadOf(c as Partial<WebhookOutConfig>) };
}

export interface BuiltRequest { method: string; url: string; headers: Record<string, string>; body: string; payload: unknown; secrets: string[] }

/** Builds the exact request for one event (or a test). */
export async function buildRequest(integ: Pick<IntegrationRow, 'id'>, cfg: WebhookOutConfig, secrets: Record<string, string>, ctx: Record<string, unknown>, http: SafeHttp, meta: { eventId: string; eventType: string; test?: boolean }): Promise<BuiltRequest> {
  const payload = render(payloadOf(cfg), ctx);
  let body: string;
  const headers: Record<string, string> = {};
  if (cfg.contentType === 'json') { body = JSON.stringify(payload); headers['content-type'] = 'application/json'; }
  else {
    const fields = formFields(payload && typeof payload === 'object' ? payload : { value: payload });
    body = new URLSearchParams(fields).toString();
    // "Form data" is sent URL-encoded: it is what form endpoints (Zapier, Make, Google Apps Script, PHP) accept as form fields.
    headers['content-type'] = 'application/x-www-form-urlencoded';
  }
  for (const h of cfg.headers) {
    const v = h.secret ? secrets[`header:${h.name}`] : h.value;
    if (v !== undefined && v !== '') headers[h.name.toLowerCase()] = String(render(v, ctx) ?? '');
  }
  const url = new URL(cfg.url);
  const used = await applyAuth(cfg.auth, secrets, { url, headers }, http, integ.id);
  headers['x-crm-event'] = meta.eventType;
  headers['x-crm-event-id'] = meta.eventId;
  headers['idempotency-key'] = `${integ.id}:${meta.eventId}`;
  if (meta.test) headers['x-crm-test'] = 'true';
  if (cfg.sign && secrets.signingSecret) {
    const ts = Math.floor(Date.now() / 1000);
    headers['x-crm-signature'] = `t=${ts},v1=${createHmac('sha256', secrets.signingSecret).update(`${ts}.${body}`).digest('hex')}`;
  }
  const secretValues = [...used, ...Object.values(secrets)].filter((s) => s && s.length >= 4);
  return { method: cfg.method, url: url.toString(), headers, body, payload, secrets: secretValues };
}

export interface DeliveryOutcome {
  ok: boolean; retryable: boolean; status: number | null; error: string | null; durationMs: number;
  request: { method: string; url: string; headers: Record<string, string>; body: unknown };
  response: { headers: Record<string, string>; body: string; truncated: boolean } | null;
}

/** Sends a built request and describes the outcome with every secret removed. */
export async function deliver(http: SafeHttp, cfg: WebhookOutConfig, req: BuiltRequest): Promise<DeliveryOutcome> {
  const started = Date.now();
  // Kept as text so the history shows the fields in the order they were sent.
  const shownBody = cfg.contentType === 'json' ? clip(JSON.stringify(scrubJson(req.payload, req.secrets))) : clip(scrubJson(req.body, req.secrets));
  const request = { method: req.method, url: maskUrl(req.url, req.secrets), headers: maskHeaders(req.headers, req.secrets), body: shownBody };
  let res: SafeResponse;
  try {
    res = await http.send({ method: req.method, url: req.url, headers: req.headers, body: req.body, timeoutMs: cfg.timeoutSeconds * 1000 });
  } catch (e) {
    const blocked = !!(e as { blocked?: boolean }).blocked;
    return { ok: false, retryable: !blocked, status: null, error: explainFailure(e), durationMs: Date.now() - started, request, response: null };
  }
  const ok = isSuccess(res.status, cfg.successCodes);
  const response = { headers: maskHeaders(res.headers, req.secrets), body: clip(scrubJson(res.body, req.secrets)), truncated: res.truncated };
  return {
    ok, retryable: !ok && retryableStatus(res.status), status: res.status, durationMs: res.durationMs, request, response,
    error: ok ? null : `The other system answered ${res.status}${failureHint(res.status)}`,
  };
}

/** A plain next step for a failed answer, starting ". " (empty when there is nothing useful to say). */
export function failureHint(status: number): string {
  if (status === 401 || status === 403) return '. Check the authentication settings.';
  if (status === 404) return '. Check the address.';
  if (status === 405) return '. Check the HTTP method.';
  if (status === 400 || status === 422) return '. The other system did not accept the data; check the payload.';
  if (status === 429) return '. The other system is limiting requests. Live sends are retried automatically.';
  if (status >= 500) return '. The other system had an error. Live sends are retried automatically.';
  return '';
}

export function openSecrets(box: SecretBox | null, integ: IntegrationRow): Record<string, string> {
  if (!integ.secretsSealed) return {};
  if (!box) throw new Error('Integration secrets cannot be read: INTEGRATIONS_ENCRYPTION_KEY is not set on the server');
  return box.open(integ.secretsSealed);
}

// ---------------------------------------------------------------- wiring into the background runner

/** Turns CRM events into delivery jobs for every active webhook that listens to them. */
export async function matchEvents(events: StoredEvent[], db: Db) {
  const byOrg = new Map<string, StoredEvent[]>();
  for (const e of events) byOrg.set(e.orgId, [...(byOrg.get(e.orgId) ?? []), e]);
  for (const [orgId, list] of byOrg) {
    const t = new TenantDb(db, orgId);
    const hooks = await activeIntegrations(t, 'webhook_out');
    if (hooks.length === 0) continue;
    for (const e of list) {
      let ctx: Record<string, unknown> | null = null;
      for (const h of hooks) {
        const cfg = h.config as unknown as WebhookOutConfig;
        if (!cfg.events?.includes(e.type)) continue;
        if (e.payload.source === 'import' && !cfg.includeImports) continue;
        // A change made by this same integration never sends itself again (stops loops).
        if (e.payload.integrationId && e.payload.integrationId === h.id) continue;
        if (cfg.conditions?.rules?.length) {
          ctx ??= await eventContext(t, e);
          if (!checkConditions(cfg.conditions, ctx)) continue;
        }
        await enqueueJob(t, {
          integrationId: h.id, kind: DELIVER, maxAttempts: cfg.retry?.maxAttempts ?? 8, idempotencyKey: `evt:${e.id}:${h.id}`,
          payload: { eventId: e.id, eventType: e.type, createdAt: new Date(e.createdAt).toISOString(), event: e.payload, baseSeconds: cfg.retry?.baseSeconds ?? 60 },
        });
      }
    }
  }
}

/** Delivers one queued event. */
export function deliveryHandler() {
  return async (job: JobRow, { t, http, secrets: box }: { t: TenantDb; http: SafeHttp; secrets: SecretBox | null }): Promise<JobResult> => {
    const integ = await loadIntegration(t, job.integrationId!);
    if (integ.status !== 'active') return { ok: false, error: 'The integration is paused', retryable: false };
    const cfg = integ.config as unknown as WebhookOutConfig;
    const p = job.payload as { eventId: number; eventType: string; createdAt: string; event: Record<string, unknown> };
    const last = job.attempts >= job.maxAttempts;
    let outcome: DeliveryOutcome;
    try {
      const ctx = { ...(await eventContext(t, { id: p.eventId, type: p.eventType, createdAt: p.createdAt, payload: p.event })), integration: { id: integ.id, name: integ.name } };
      const req = await buildRequest(integ, cfg, openSecrets(box, integ), ctx, http, { eventId: String(p.eventId), eventType: p.eventType });
      outcome = await deliver(http, cfg, req);
      if (outcome.status === 401 && cfg.auth.type === 'oauth2') forgetToken(integ.id);
    } catch (e) {
      outcome = { ok: false, retryable: true, status: null, error: explainFailure(e), durationMs: 0, request: { method: cfg.method, url: maskUrl(cfg.url), headers: {}, body: null }, response: null };
    }
    const status = outcome.ok ? 'success' : !outcome.retryable ? 'failed' : last ? 'abandoned' : 'retrying';
    await logExecution(t, {
      integrationId: integ.id, jobId: job.id, direction: 'out', eventType: p.eventType, eventId: p.eventId, method: outcome.request.method, url: outcome.request.url,
      request: { headers: outcome.request.headers, body: outcome.request.body }, responseStatus: outcome.status,
      response: outcome.response as Record<string, unknown> | null, durationMs: outcome.durationMs, attempt: job.attempts, status, error: outcome.error,
    });
    return outcome.ok ? { ok: true } : { ok: false, error: outcome.error ?? 'Failed', retryable: outcome.retryable };
  };
}
