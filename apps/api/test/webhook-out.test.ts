import 'reflect-metadata';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import { IntegrationRunner } from '../src/integrations/runner';
import { SafeHttp } from '../src/integrations/safe-http';
import { SecretBox } from '../src/integrations/secrets';
import { validateWebhookOut } from '../src/integrations/webhook-out';
import type { SessionReader } from '../src/tokens';

const SURAASA = '00000000-0000-7000-8000-000000000001';
const ANISHA = '00000000-0000-7000-8000-000000000501';
const OTHER = '00000000-0000-7000-8000-0000000000ff';
const OTHER_USER = '00000000-0000-7000-8000-0000000009ff';
const TOKEN = 'tok_live_9f8e7d6c5b4a';
const fakeSessions: SessionReader = {
  async read(h) {
    const v = h['x-test-session'];
    if (typeof v !== 'string') return null;
    const [userId, orgId] = v.split('|');
    return { userId, orgId };
  },
};
const as = (userId = ANISHA, orgId = SURAASA) => ({ 'x-test-session': `${userId}|${orgId}` });

// ---------------------------------------------------------------- a real HTTP server standing in for the other system

interface Hit { method: string; path: string; headers: http.IncomingHttpHeaders; body: string; json: unknown }
const hits: Hit[] = [];
let flakyCalls = 0;
let server: http.Server;
let port = 0;
const resolver = ((host: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) => {
  if (host === 'receiver.test') return cb(null, [{ address: '127.0.0.1', family: 4 }]);
  cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }), []);
}) as never;
const url = (path: string) => `http://receiver.test:${port}${path}`;
const hitsTo = (path: string) => hits.filter((h) => h.path === path);

let env: Awaited<ReturnType<typeof freshDatabase>>;
let app: INestApplication;
let runner: IntegrationRunner;
const srv = () => request(app.getHttpServer());
/** Waits for background passes started by requests, then runs one more. */
const settle = async () => { await new Promise((r) => setTimeout(r, 50)); await runner.runPass(); await runner.runPass(); };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const path = (req.url ?? '/').split('?')[0];
      let json: unknown = null;
      try { json = JSON.parse(body); } catch { /* not JSON */ }
      hits.push({ method: req.method!, path, headers: req.headers, body, json });
      if (path === '/token') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ access_token: 'oauth-access-123456', expires_in: 3600 })); }
      if (path === '/needs-token') { res.writeHead(req.headers.authorization === `Bearer ${TOKEN}` ? 200 : 401); return res.end(req.headers.authorization === `Bearer ${TOKEN}` ? 'ok' : 'bad token'); }
      if (path === '/fail') { res.writeHead(500); return res.end('{"error":"database down"}'); }
      if (path === '/reject') { res.writeHead(400); return res.end('{"error":"email missing"}'); }
      if (path === '/flaky') { flakyCalls++; res.writeHead(flakyCalls === 1 ? 503 : 200); return res.end(flakyCalls === 1 ? 'busy' : 'ok'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ received: true, externalId: 'ext-42' }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;

  env = await freshDatabase();
  await env.db.insert(schema.organizations).values({ id: OTHER, name: 'Other Org', allowedEmailDomains: ['other.example'], settings: {}, timezone: 'UTC', baseCurrency: 'USD', createdAt: new Date(), updatedAt: new Date() });
  await env.db.insert(schema.users).values({ id: OTHER_USER, orgId: OTHER, email: 'boss@other.example', name: 'Other Boss', status: 'active' });
  // The test sender may reach the local server above (treated as public); everything else is as in production.
  const http_ = new SafeHttp({ allowHttp: true, resolver, treatAsPublic: ['127.0.0.1'] });
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions, undefined, { http: http_, secrets: new SecretBox('w'.repeat(40)) })] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
  runner = app.get(IntegrationRunner);
});
afterAll(async () => { await app?.close(); await env?.drop(); await new Promise<void>((r) => server.close(() => r())); });
beforeEach(() => { hits.length = 0; });

const hook = (over: Record<string, unknown> = {}) => ({
  url: url('/hook'), method: 'POST', contentType: 'json', events: ['contact.created'],
  auth: { type: 'bearer' }, headers: [{ name: 'X-Source', value: 'crm' }, { name: 'X-Shared-Key', secret: true }],
  payload: { event: '{{event.type}}', data: { first_name: '{{record.firstName}}', email: '{{record.email}}', source: '{{record.originalSource ?? "unknown"}}', owner: '{{names.owner}}' }, tags: ['crm', '{{record.lifecycleStage}}'], static: 'yes' },
  ...over,
});
async function create(config: Record<string, unknown>, secrets: Record<string, string> = { token: TOKEN, 'header:X-Shared-Key': 'shared-key-777' }, name = 'Send contacts') {
  const r = await srv().post('/api/integrations').set(as()).send({ kind: 'webhook_out', name, config, secrets }).expect(201);
  return r.body as { id: string; signingSecret: string };
}
const activate = (id: string) => srv().post(`/api/integrations/${id}/status`).set(as()).send({ status: 'active' }).expect(204);
const executions = async (id: string) => (await srv().get(`/api/integrations/executions?integrationId=${id}`).set(as()).expect(200)).body as { id: string; status: string; responseStatus: number; isTest: boolean; jobId: number }[];

describe('setting up an outgoing webhook', () => {
  it('refuses bad addresses, unknown events and bad headers with plain messages', async () => {
    await srv().post('/api/integrations').set(as()).send({ kind: 'webhook_out', name: 'x', config: hook({ url: 'https://127.0.0.1/x' }) }).expect(400);
    await srv().post('/api/integrations').set(as()).send({ kind: 'webhook_out', name: 'x', config: hook({ url: 'https://169.254.169.254/' }) }).expect(400);
    const r = await srv().post('/api/integrations').set(as()).send({ kind: 'webhook_out', name: 'x', config: hook({ events: ['form.submitted'] }) }).expect(400);
    expect(r.body.message).toMatch(/not an event the CRM can detect/);
    await srv().post('/api/integrations').set(as()).send({ kind: 'webhook_out', name: 'x', config: hook({ headers: [{ name: 'Bad Header' }] }) }).expect(400);
    await srv().post('/api/integrations').set(as()).send({ kind: 'webhook_out', name: '', config: hook() }).expect(400);
    // In production rules plain http is refused.
    expect(() => validateWebhookOut({ url: 'http://example.com/', events: ['contact.created'] })).toThrow(/https/);
  });

  it('keeps secrets sealed: only hints come back, and the database holds no plain token', async () => {
    const { id, signingSecret } = await create(hook());
    expect(signingSecret).toMatch(/^whsec_/);
    const got = await srv().get(`/api/integrations/${id}`).set(as()).expect(200);
    expect(got.body.secretHints).toEqual({ token: `••••${TOKEN.slice(-4)}`, 'header:X-Shared-Key': '••••-777', signingSecret: expect.stringMatching(/^••••/) });
    expect(JSON.stringify(got.body)).not.toContain(TOKEN);
    const [row] = await env.db.select().from(schema.customIntegrations).where(eq(schema.customIntegrations.id, id));
    expect(row.secretsSealed).toBeTruthy();
    expect(row.secretsSealed).not.toContain(TOKEN);
    expect(JSON.stringify(row.config)).not.toContain('shared-key-777');
  });

  it('cannot be activated until it has an event, and other orgs cannot see it', async () => {
    const { id } = await create(hook({ events: [] }), {}, 'Incomplete');
    const r = await srv().post(`/api/integrations/${id}/status`).set(as()).send({ status: 'active' }).expect(400);
    expect(r.body.message).toMatch(/at least one event/);
    await srv().get(`/api/integrations/${id}`).set(as(OTHER_USER, OTHER)).expect((x) => expect([403, 404]).toContain(x.status));
  });

  it('previews the payload with a real record', async () => {
    await srv().post('/api/records/contacts').set(as()).send({ firstName: 'Preview', email: 'preview@school.example' }).expect(201);
    const r = await srv().post('/api/integrations/preview').set(as()).send({ event: 'contact.created', payload: hook().payload }).expect(200);
    expect(r.body.isTestData).toBe(false);
    expect(r.body.payload).toMatchObject({ event: 'contact.created', data: { first_name: 'Preview', email: 'preview@school.example', owner: 'Anisha Ankita' }, static: 'yes' });
  });
});

describe('test send', () => {
  it('sends a real request with auth, custom headers, a signature and the nested payload', async () => {
    const { id, signingSecret } = await create(hook());
    const r = await srv().post(`/api/integrations/${id}/test`).set(as()).send({}).expect(200);
    expect(r.body).toMatchObject({ ok: true, status: 200, error: null });
    expect(r.body.durationMs).toBeGreaterThanOrEqual(0);
    expect(JSON.parse(r.body.response.body)).toEqual({ received: true, externalId: 'ext-42' });
    const h = hitsTo('/hook')[0];
    expect(h.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(h.headers['x-shared-key']).toBe('shared-key-777');
    expect(h.headers['x-source']).toBe('crm');
    expect(h.headers['x-crm-test']).toBe('true');
    expect(h.headers['content-type']).toBe('application/json');
    expect(h.json).toMatchObject({ event: 'contact.created', data: { first_name: expect.any(String) }, tags: expect.arrayContaining(['crm']), static: 'yes' });
    // The receiver can check the signature with the secret it was shown once.
    const [, ts, sig] = /t=(\d+),v1=([0-9a-f]+)/.exec(String(h.headers['x-crm-signature']))!;
    expect(createHmac('sha256', signingSecret).update(`${ts}.${h.body}`).digest('hex')).toBe(sig);
    // What the screen shows has the credentials masked.
    expect(r.body.request.headers.authorization).toBe('Bearer ••••••');
    expect(JSON.stringify(r.body)).not.toContain(TOKEN);
    expect(JSON.stringify(r.body)).not.toContain('shared-key-777');
  });

  it('reports failures exactly, never as success', async () => {
    const a = await create(hook({ url: url('/fail') }));
    const r = await srv().post(`/api/integrations/${a.id}/test`).set(as()).send({}).expect(200);
    expect(r.body).toMatchObject({ ok: false, status: 500 });
    expect(r.body.error).toMatch(/answered 500/);
    expect(r.body.response.body).toContain('database down');
    const b = await create(hook({ url: url('/needs-token') }), { token: 'wrong-token-0000' });
    const w = await srv().post(`/api/integrations/${b.id}/test`).set(as()).send({}).expect(200);
    expect(w.body).toMatchObject({ ok: false, status: 401 });
    expect(w.body.error).toMatch(/authentication/);
    const c = await create(hook({ url: `http://nowhere.test:${port}/` }));
    const n = await srv().post(`/api/integrations/${c.id}/test`).set(as()).send({}).expect(200);
    expect(n.body).toMatchObject({ ok: false, status: null });
    expect(n.body.error).toMatch(/could not be found/);
    // Custom success codes: 200 is not enough when only 201 counts.
    const d = await create(hook({ successCodes: '201' }));
    expect((await srv().post(`/api/integrations/${d.id}/test`).set(as()).send({}).expect(200)).body.ok).toBe(false);
    const list = await executions(a.id);
    expect(list[0]).toMatchObject({ status: 'failed', isTest: true, responseStatus: 500 });
  });
});

describe('live deliveries', () => {
  it('an active webhook sends each matching event once, with the mapped fields', async () => {
    const { id } = await create(hook({ url: url('/live') }), undefined, 'Live');
    await activate(id);
    const c = await srv().post('/api/records/contacts').set(as()).send({ firstName: 'Ravi', email: 'ravi@school.example', originalSource: 'Webinar' }).expect(201);
    await settle();
    const got = hitsTo('/live');
    expect(got).toHaveLength(1);
    expect(got[0].json).toMatchObject({ event: 'contact.created', data: { first_name: 'Ravi', email: 'ravi@school.example', source: 'Webinar', owner: 'Anisha Ankita' } });
    expect(got[0].headers['x-crm-test']).toBeUndefined();
    expect(got[0].headers['idempotency-key']).toMatch(new RegExp(`^${id}:\\d+$`));
    const ex = await executions(id);
    expect(ex[0]).toMatchObject({ status: 'success', responseStatus: 200, isTest: false });
    const detail = await srv().get(`/api/integrations/executions/${ex[0].id}`).set(as()).expect(200);
    expect(JSON.stringify(detail.body)).not.toContain(TOKEN);
    expect(JSON.parse(detail.body.request.body).data.first_name).toBe('Ravi');
    // Fields arrive, and are shown, in the order the payload was designed (the database would otherwise sort keys).
    expect(Object.keys(got[0].json as object)).toEqual(['event', 'data', 'tags', 'static']);
    expect(Object.keys(JSON.parse(detail.body.request.body))).toEqual(['event', 'data', 'tags', 'static']);
    const saved = await srv().get(`/api/integrations/${id}`).set(as()).expect(200);
    expect(Object.keys(saved.body.config.payload)).toEqual(['event', 'data', 'tags', 'static']);
    expect(saved.body.config.payloadJson).toBeUndefined();
    const [row] = await env.db.select().from(schema.customIntegrations).where(eq(schema.customIntegrations.id, id));
    expect(row.successCount).toBe(1);

    // The same event is never queued twice, even if it were processed again.
    await env.db.update(schema.outboxEvents).set({ processedAt: null }).where(eq(schema.outboxEvents.recordId, c.body.id));
    await settle();
    expect(hitsTo('/live')).toHaveLength(1);
    // Other events (an update) do not send this webhook.
    await srv().patch(`/api/records/contacts/${c.body.id}`).set(as()).send({ lastName: 'K' }).expect(200);
    await settle();
    expect(hitsTo('/live')).toHaveLength(1);
    await srv().post(`/api/integrations/${id}/status`).set(as()).send({ status: 'paused' }).expect(204);
  });

  it('conditions decide whether it sends (AND / OR, changed to)', async () => {
    const { id } = await create(hook({
      url: url('/qualified'), events: ['lead.status_changed', 'lead.created'],
      conditions: { match: 'all', rules: [{ field: 'record.status', op: 'changed_to', value: 'qualified' }] },
      payload: { lead: '{{record.title}}', from: '{{changes.status.from}}', to: '{{changes.status.to}}' },
    }), undefined, 'Qualified leads');
    await activate(id);
    const l = await srv().post('/api/records/leads').set(as()).send({ title: 'Delhi Public School' }).expect(201);
    await srv().patch(`/api/records/leads/${l.body.id}`).set(as()).send({ status: 'attempting' }).expect(200);
    await settle();
    expect(hitsTo('/qualified')).toHaveLength(0);
    await srv().patch(`/api/records/leads/${l.body.id}`).set(as()).send({ status: 'qualified' }).expect(200);
    await settle();
    expect(hitsTo('/qualified').map((h) => h.json)).toEqual([{ lead: 'Delhi Public School', from: 'attempting', to: 'qualified' }]);
    await srv().post(`/api/integrations/${id}/status`).set(as()).send({ status: 'paused' }).expect(204);

    const any = await create(hook({
      url: url('/any'), events: ['contact.created'],
      conditions: { match: 'any', rules: [{ field: 'record.originalSource', op: 'equals', value: 'webinar' }, { field: 'record.lifecycleStage', op: 'equals', value: 'Customer' }] },
    }), undefined, 'Webinar or customer');
    await activate(any.id);
    await srv().post('/api/records/contacts').set(as()).send({ firstName: 'No', originalSource: 'Referral' }).expect(201);
    await srv().post('/api/records/contacts').set(as()).send({ firstName: 'Yes', originalSource: 'Webinar' }).expect(201);
    await settle();
    expect(hitsTo('/any').map((h) => (h.json as { data: { first_name: string } }).data.first_name)).toEqual(['Yes']);
    await srv().post(`/api/integrations/${any.id}/status`).set(as()).send({ status: 'paused' }).expect(204);
  });

  it('retries after a server error with backoff, then succeeds', async () => {
    flakyCalls = 0;
    const { id } = await create(hook({ url: url('/flaky'), retry: { maxAttempts: 3, baseSeconds: 30 } }), undefined, 'Flaky');
    await activate(id);
    await srv().post('/api/records/contacts').set(as()).send({ firstName: 'Retry' }).expect(201);
    await settle();
    let ex = await executions(id);
    expect(ex[0]).toMatchObject({ status: 'retrying', responseStatus: 503 });
    const [job] = await env.db.select().from(schema.integrationJobs).where(eq(schema.integrationJobs.integrationId, id));
    expect(job.status).toBe('retrying');
    expect(job.runAt.getTime() - Date.now()).toBeGreaterThan(25_000);
    expect(job.runAt.getTime() - Date.now()).toBeLessThan(40_000);
    await env.db.update(schema.integrationJobs).set({ runAt: new Date() }).where(eq(schema.integrationJobs.id, job.id));
    await settle();
    ex = await executions(id);
    expect(ex.map((e) => e.status)).toEqual(['success', 'retrying']);
    expect(flakyCalls).toBe(2);
    await srv().post(`/api/integrations/${id}/status`).set(as()).send({ status: 'paused' }).expect(204);
  });

  it('a rejected payload (400) is not retried; it can be retried by hand and replayed', async () => {
    const { id } = await create(hook({ url: url('/reject') }), undefined, 'Rejected');
    await activate(id);
    await srv().post('/api/records/contacts').set(as()).send({ firstName: 'Bad' }).expect(201);
    await settle();
    const [ex] = await executions(id);
    expect(ex).toMatchObject({ status: 'failed', responseStatus: 400 });
    const [job] = await env.db.select().from(schema.integrationJobs).where(eq(schema.integrationJobs.integrationId, id));
    expect(job.status).toBe('dead');
    await srv().post(`/api/integrations/jobs/${job.id}/retry`).set(as()).expect(202);
    await settle();
    expect(hitsTo('/reject')).toHaveLength(2);
    await srv().post(`/api/integrations/executions/${ex.id}/replay`).set(as()).expect(202);
    await settle();
    expect(hitsTo('/reject')).toHaveLength(3);
    await srv().post(`/api/integrations/${id}/status`).set(as()).send({ status: 'paused' }).expect(204);
  });

  it('a paused webhook sends nothing', async () => {
    const { id } = await create(hook({ url: url('/paused') }), undefined, 'Paused');
    await activate(id);
    await srv().post(`/api/integrations/${id}/status`).set(as()).send({ status: 'paused' }).expect(204);
    await srv().post('/api/records/contacts').set(as()).send({ firstName: 'Quiet' }).expect(201);
    await settle();
    expect(hitsTo('/paused')).toHaveLength(0);
  });

  it('sends URL-encoded form data with nested fields', async () => {
    const { id } = await create(hook({ url: url('/form'), contentType: 'urlencoded', payload: { name: '{{record.firstName}}', meta: { src: 'crm' }, list: ['a', 'b'] } }), undefined, 'Form');
    await activate(id);
    await srv().post('/api/records/contacts').set(as()).send({ firstName: 'Form User' }).expect(201);
    await settle();
    const h = hitsTo('/form')[0];
    expect(h.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(h.body))).toEqual({ name: 'Form User', 'meta[src]': 'crm', 'list[0]': 'a', 'list[1]': 'b' });
    await srv().post(`/api/integrations/${id}/status`).set(as()).send({ status: 'paused' }).expect(204);
  });

  it('gets an OAuth 2.0 token first when set up with client credentials', async () => {
    const { id } = await create(hook({ url: url('/oauth-hook'), auth: { type: 'oauth2', tokenUrl: url('/token'), clientId: 'crm-client', scope: 'contacts.write' } }), { clientSecret: 'client-secret-xyz' }, 'OAuth');
    const r = await srv().post(`/api/integrations/${id}/test`).set(as()).send({}).expect(200);
    expect(r.body.ok).toBe(true);
    const tokenCall = hitsTo('/token')[0];
    expect(Object.fromEntries(new URLSearchParams(tokenCall.body))).toMatchObject({ grant_type: 'client_credentials', client_id: 'crm-client', client_secret: 'client-secret-xyz', scope: 'contacts.write' });
    expect(hitsTo('/oauth-hook')[0].headers.authorization).toBe('Bearer oauth-access-123456');
    expect(JSON.stringify(r.body)).not.toContain('oauth-access-123456');
  });

  it('API key in a header and duplicate, edit, delete work', async () => {
    const { id } = await create(hook({ url: url('/apikey'), auth: { type: 'api_key', apiKeyName: 'X-API-Key', apiKeyIn: 'header' } }), { apiKey: 'key-abcdef-123' }, 'API key');
    await srv().post(`/api/integrations/${id}/test`).set(as()).send({}).expect(200);
    expect(hitsTo('/apikey')[0].headers['x-api-key']).toBe('key-abcdef-123');
    const dup = await srv().post(`/api/integrations/${id}/duplicate`).set(as()).expect(201);
    const copy = await srv().get(`/api/integrations/${dup.body.id}`).set(as()).expect(200);
    expect(copy.body).toMatchObject({ name: 'Copy of API key', status: 'draft' });
    expect(copy.body.secretHints.apiKey).toBe('••••-123');
    await srv().patch(`/api/integrations/${dup.body.id}`).set(as()).send({ name: 'Renamed', secrets: { apiKey: 'new-key-999999' } }).expect(204);
    hits.length = 0;
    await srv().post(`/api/integrations/${dup.body.id}/test`).set(as()).send({}).expect(200);
    expect(hitsTo('/apikey')[0].headers['x-api-key']).toBe('new-key-999999');
    await srv().delete(`/api/integrations/${dup.body.id}`).set(as()).expect(204);
    await srv().get(`/api/integrations/${dup.body.id}`).set(as()).expect(404);
  });
});
