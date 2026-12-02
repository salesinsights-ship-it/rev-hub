import 'reflect-metadata';
import { createHmac } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import { installHooksParser } from '../src/integrations/hooks.controller';
import { IntegrationRunner } from '../src/integrations/runner';
import { SecretBox } from '../src/integrations/secrets';
import { applyTransform, mapRecord, toDate, validateWebhookIn, verifyRequest, type FieldMap, type WebhookInConfig } from '../src/integrations/webhook-in';
import type { SessionReader } from '../src/tokens';

const SURAASA = '00000000-0000-7000-8000-000000000001';
const ANISHA = '00000000-0000-7000-8000-000000000501';
const OTHER = '00000000-0000-7000-8000-0000000000ff';
const OTHER_USER = '00000000-0000-7000-8000-0000000009ff';
const fakeSessions: SessionReader = {
  async read(h) {
    const v = h['x-test-session'];
    if (typeof v !== 'string') return null;
    const [userId, orgId] = v.split('|');
    return { userId, orgId };
  },
};
const as = (userId = ANISHA, orgId = SURAASA) => ({ 'x-test-session': `${userId}|${orgId}` });

let env: Awaited<ReturnType<typeof freshDatabase>>;
let app: INestApplication;
let runner: IntegrationRunner;
const srv = () => request(app.getHttpServer());
const settle = async () => { await new Promise((r) => setTimeout(r, 50)); await runner.runPass(); await runner.runPass(); };

beforeAll(async () => {
  env = await freshDatabase();
  await env.db.insert(schema.organizations).values({ id: OTHER, name: 'Other Org', allowedEmailDomains: ['other.example'], settings: {}, timezone: 'UTC', baseCurrency: 'USD', createdAt: new Date(), updatedAt: new Date() });
  await env.db.insert(schema.users).values({ id: OTHER_USER, orgId: OTHER, email: 'boss@other.example', name: 'Other Boss', status: 'active' });
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions, undefined, { secrets: new SecretBox('w'.repeat(40)) })] }).compile();
  app = mod.createNestApplication();
  installHooksParser(app);
  app.setGlobalPrefix('api');
  await app.init();
  runner = app.get(IntegrationRunner);
});
afterAll(async () => { await app?.close(); await env?.drop(); });

const MAPPING: FieldMap[] = [
  { target: 'email', source: 'email', transform: 'lower' },
  { target: 'firstName', source: 'full_name', transform: 'first_word' },
  { target: 'lastName', source: 'full_name', transform: 'after_first_word' },
  { target: 'mobile', source: 'phone' },
  { target: 'lifecycleStage', value: 'Lead' },
  { target: 'originalSource', value: 'Web form' },
];
const cfg = (over: Partial<WebhookInConfig> = {}) => ({ verification: 'hmac', recordPath: 'data', eventIdPath: 'id', mappings: MAPPING, onMatch: 'fill', ...over });

async function create(config: Record<string, unknown> = cfg(), name = 'Website form') {
  const r = await srv().post('/api/integrations').set(as()).send({ kind: 'webhook_in', name, config }).expect(201);
  const got = await srv().get(`/api/integrations/${r.body.id}`).set(as()).expect(200);
  return { id: r.body.id as string, secret: r.body.signingSecret as string, key: got.body.publicKey as string };
}
const sign = (secret: string, body: string, ts = Math.floor(Date.now() / 1000)) => `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
const send = (key: string, secret: string | null, payload: unknown, headers: Record<string, string> = {}) => {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const r = srv().post(`/api/hooks/in/${key}`).set('content-type', headers['content-type'] ?? 'application/json');
  if (secret) r.set('x-crm-signature', sign(secret, body));
  for (const [k, v] of Object.entries(headers)) if (k !== 'content-type') r.set(k, v);
  return r.send(body);
};
const executions = async (id: string) => (await srv().get(`/api/integrations/executions?integrationId=${id}`).set(as()).expect(200)).body as { id: string; status: string; isTest: boolean; error: string | null; jobId: number | null; responseStatus: number }[];
const detail = async (id: string) => (await srv().get(`/api/integrations/executions/${id}`).set(as()).expect(200)).body;
const contactsByEmail = (email: string) => env.db.select().from(schema.contacts).where(eq(schema.contacts.email, email));
const activate = (id: string, code = 204) => srv().post(`/api/integrations/${id}/status`).set(as()).send({ status: 'active' }).expect(code);
const form = (id: string, email: string, extra: Record<string, unknown> = {}) => ({ id, type: 'form.submitted', data: { email, full_name: 'Meera  Kapoor Rao', phone: '98765 43210', ...extra } });

describe('the pure parts', () => {
  it('checks signatures with the time stamp and refuses old or altered ones', () => {
    const c = validateWebhookIn({}, false, []);
    const body = Buffer.from('{"a":1}');
    const ts = Math.floor(Date.now() / 1000);
    expect(verifyRequest(c, 'sec', { 'x-crm-signature': sign('sec', '{"a":1}', ts) }, body).ok).toBe(true);
    expect(verifyRequest(c, 'sec', { 'x-crm-signature': sign('sec', '{"a":2}', ts) }, body)).toMatchObject({ ok: false, status: 401 });
    expect(verifyRequest(c, 'sec', { 'x-crm-signature': sign('sec', '{"a":1}', ts - 600) }, body)).toMatchObject({ ok: false, error: expect.stringMatching(/5 minutes/) });
    expect(verifyRequest(c, 'sec', {}, body)).toMatchObject({ ok: false, error: expect.stringMatching(/missing/) });
    const k = validateWebhookIn({ verification: 'header_key', headerName: 'X-Api-Key' }, false, []);
    expect(verifyRequest(k, 'sec123', { 'x-api-key': 'sec123' }, body).ok).toBe(true);
    expect(verifyRequest({ ...k, headerName: 'Authorization' }, 'sec123', { authorization: 'Bearer sec123' }, body).ok).toBe(true);
    expect(verifyRequest(k, 'sec123', { 'x-api-key': 'nope' }, body).ok).toBe(false);
  });

  it('never allows address-only receiving, and needs a name or email to activate', () => {
    expect(() => validateWebhookIn({ verification: 'none' as never }, false, [])).toThrow(/signature or secret key/);
    const targets = [{ name: 'email' }, { name: 'mobile' }];
    expect(() => validateWebhookIn({ mappings: [{ target: 'mobile', source: 'p' }] }, true, targets)).toThrow(/email or a name/);
    expect(() => validateWebhookIn({ mappings: [{ target: 'nope', source: 'p' }] }, false, targets)).toThrow(/not a contact field/);
    expect(() => validateWebhookIn({ mappings: [{ target: 'email', source: 'a' }, { target: 'email', source: 'b' }] }, false, targets)).toThrow(/twice/);
  });

  it('transforms and maps values, leaving empty ones out', () => {
    expect(applyTransform('  ravi KUMAR  ', 'title')).toBe('Ravi Kumar');
    expect(applyTransform('Ravi  Kumar Shah', 'after_first_word')).toBe('Kumar Shah');
    expect(applyTransform('+91 98765-43210', 'digits')).toBe('+919876543210');
    expect(toDate('05/03/2026')).toBe('2026-03-05');
    expect(toDate('2026-03-05T10:00:00Z')).toBe('2026-03-05');
    expect(toDate('31/02/2026')).toBe(null);
    const c = validateWebhookIn({ recordPath: 'data', mappings: [{ target: 'email', source: 'email' }, { target: 'firstName', source: 'name', fallback: 'Friend' }, { target: 'lastName', source: 'missing' }] }, false, [{ name: 'email' }, { name: 'firstName' }, { name: 'lastName' }]);
    expect(mapRecord(c, { data: { email: 'a@b.co', name: '' } }).input).toEqual({ email: 'a@b.co', firstName: 'Friend' });
  });
});

describe('receiving', () => {
  it('a new incoming webhook has a secret shown once and a unique address; other orgs cannot see it', async () => {
    const { id, secret, key } = await create();
    expect(secret).toMatch(/^whsec_/);
    expect(key).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const got = await srv().get(`/api/integrations/${id}`).set(as()).expect(200);
    expect(JSON.stringify(got.body)).not.toContain(secret);
    expect([403, 404]).toContain((await srv().get(`/api/integrations/${id}`).set(as(OTHER_USER, OTHER))).status);
    const [row] = await env.db.select().from(schema.customIntegrations).where(eq(schema.customIntegrations.id, id));
    expect(row.secretsSealed).not.toContain(secret);
  });

  it('while a draft, requests are only recorded (listening) and their fields can be read', async () => {
    const { id, secret, key } = await create();
    const r = await send(key, secret, form('evt-listen', 'listen@example.com')).expect(200);
    expect(r.body).toMatchObject({ received: true, test: true });
    expect(await contactsByEmail('listen@example.com')).toHaveLength(0);
    const last = await srv().get(`/api/integrations/${id}/last-request`).set(as()).expect(200);
    expect(last.body.body.data.email).toBe('listen@example.com');
    expect(last.body.fields.map((f: { path: string }) => f.path)).toEqual(expect.arrayContaining(['id', 'data.email', 'data.full_name', 'data.phone']));
    // Try the mapping without writing anything.
    const t = await srv().post(`/api/integrations/${id}/test`).set(as()).send({}).expect(200);
    expect(t.body).toMatchObject({ action: 'create', problem: null, input: { email: 'listen@example.com', firstName: 'Meera', lastName: 'Kapoor Rao', mobile: '98765 43210', lifecycleStage: 'Lead', originalSource: 'Web form' } });
    expect(await contactsByEmail('listen@example.com')).toHaveLength(0);
  });

  it('refuses requests without a valid signature, unknown addresses, and paused webhooks; refusals are logged without the body', async () => {
    const { id, secret, key } = await create();
    await send(key, null, form('e1', 'nosig@example.com')).expect(401);
    await send(key, 'whsec_wrong', form('e1', 'nosig@example.com')).expect(401);
    await send('A'.repeat(32), secret, form('e1', 'x@example.com')).expect(404);
    const old = Math.floor(Date.now() / 1000) - 3600;
    const body = JSON.stringify(form('e1', 'old@example.com'));
    await srv().post(`/api/hooks/in/${key}`).set('content-type', 'application/json').set('x-crm-signature', sign(secret, body, old)).send(body).expect(401);
    await send(key, secret, 'not json').expect(400);
    await send(key, secret, 'a=1', { 'content-type': 'text/xml' }).expect(415);
    const list = await executions(id);
    expect(list.filter((e) => e.status === 'failed')).toHaveLength(5);
    const refused = await detail(list.find((e) => e.error?.includes('missing'))!.id);
    expect(refused.request.body).toBeUndefined();
    expect(JSON.stringify(refused)).not.toContain(secret);
    await activate(id);
    await srv().post(`/api/integrations/${id}/status`).set(as()).send({ status: 'paused' }).expect(204);
    await send(key, secret, form('e2', 'paused@example.com')).expect(503);
  });

  it('refuses bodies over 1 MB', async () => {
    const { secret, key } = await create();
    await send(key, secret, { data: { email: 'big@example.com', pad: 'x'.repeat(1_100_000) } }).expect(413);
  });

  it('an active webhook answers 202 at once, then creates the contact in the background', async () => {
    const { id, secret, key } = await create();
    await activate(id);
    const r = await send(key, secret, form('evt-1', 'Meera.Rao@Example.com')).expect(202);
    expect(r.body).toMatchObject({ received: true, id: expect.any(String) });
    await settle();
    const [c] = await contactsByEmail('meera.rao@example.com');
    expect(c).toMatchObject({ firstName: 'Meera', lastName: 'Kapoor Rao', mobile: '+919876543210', lifecycleStage: 'Lead', originalSource: 'Web form', ownerId: ANISHA });
    const e = await detail(r.body.id);
    expect(e).toMatchObject({ status: 'success', direction: 'in', response: { action: 'created', recordId: c.id } });
    expect(e.request.eventId).toBe('evt-1');
    const integ = (await srv().get(`/api/integrations/${id}`).set(as()).expect(200)).body;
    expect(integ.successCount).toBe(1);
  });

  it('the same event sent twice is processed once', async () => {
    const { id, secret, key } = await create();
    await activate(id);
    await send(key, secret, form('evt-dup', 'dup@example.com', { phone: '+91 90000 00001' })).expect(202);
    const again = await send(key, secret, form('evt-dup', 'dup@example.com', { phone: '+91 90000 00001' })).expect(200);
    expect(again.body).toMatchObject({ duplicate: true });
    await settle();
    expect(await contactsByEmail('dup@example.com')).toHaveLength(1);
  });

  it('existing contacts: fill only empty fields by default, update, skip, or create new', async () => {
    const mk = async (email: string, firstName: string) => (await srv().post('/api/records/contacts').set(as()).send({ email, firstName }).expect(201)).body.id as string;
    const fillId = await mk('fill@example.com', 'Original');
    const a = await create(cfg());
    await activate(a.id);
    await send(a.key, a.secret, form('f1', 'fill@example.com')).expect(202);
    await settle();
    let [c] = await contactsByEmail('fill@example.com');
    expect(c).toMatchObject({ id: fillId, firstName: 'Original', lastName: 'Kapoor Rao', originalSource: 'Manual' });

    const upd = await create(cfg({ onMatch: 'update' }));
    await activate(upd.id);
    await send(upd.key, upd.secret, form('u1', 'fill@example.com')).expect(202);
    await settle();
    [c] = await contactsByEmail('fill@example.com');
    expect(c.firstName).toBe('Meera');
    expect(c.originalSource).toBe('Manual');

    const skip = await create(cfg({ onMatch: 'skip' }));
    await activate(skip.id);
    const s = await send(skip.key, skip.secret, form('s1', 'fill@example.com', { full_name: 'Someone Else' })).expect(202);
    await settle();
    expect((await detail(s.body.id)).response).toMatchObject({ action: 'skipped', recordId: fillId });

    const dup = await create(cfg({ onMatch: 'create' }));
    await activate(dup.id);
    await send(dup.key, dup.secret, form('c1', 'other@example.com')).expect(202);
    await settle();
    expect(await contactsByEmail('other@example.com')).toHaveLength(1);
  });

  it('matches by phone only when the request has no email (a shared phone never merges two people)', async () => {
    const { id, secret, key } = await create(cfg({ onMatch: 'update' }));
    await activate(id);
    const existing = (await srv().post('/api/records/contacts').set(as()).send({ email: 'office@school.example', firstName: 'Office', mobile: '+91 91111 22222' }).expect(201)).body.id;
    await send(key, secret, form('p1', 'teacher@school.example', { phone: '+91 91111 22222', full_name: 'New Teacher' })).expect(202);
    await settle();
    expect(await contactsByEmail('teacher@school.example')).toHaveLength(1);
    const r = await send(key, secret, { id: 'p2', data: { full_name: 'Office Desk', phone: '+91 91111 22222' } }).expect(202);
    await settle();
    expect((await detail(r.body.id)).status).toBe('failed'); // two contacts now share that phone: nothing is guessed
    const [o] = await env.db.select().from(schema.contacts).where(eq(schema.contacts.id, existing));
    expect(o.firstName).toBe('Office');
  });

  it('a request the mapping cannot use fails with a plain reason, and can be replayed after fixing the mapping', async () => {
    const { id, secret, key } = await create(cfg({ mappings: [...MAPPING.filter((m) => m.target !== 'email'), { target: 'email', source: 'mail' }] }));
    await activate(id);
    const r = await send(key, secret, { id: 'bad-1', data: { mail: 'not-an-email', full_name: 'Bad Data' } }).expect(202);
    await settle();
    const failed = await detail(r.body.id);
    expect(failed).toMatchObject({ status: 'failed', error: expect.stringMatching(/not a valid email/) });
    // Fix the mapping (the sender's field turns out to be "email_address"), then replay.
    await srv().patch(`/api/integrations/${id}`).set(as()).send({ config: cfg({ mappings: [...MAPPING.filter((m) => m.target !== 'email'), { target: 'email', value: 'fixed@example.com' }] }) }).expect(204);
    await srv().post(`/api/integrations/executions/${r.body.id}/replay`).set(as()).expect(202);
    await settle();
    const list = await executions(id);
    expect(list.map((e) => e.status)).toEqual(['success', 'failed']);
    expect(await contactsByEmail('fixed@example.com')).toHaveLength(1);
  });

  it('accepts a key in a header instead of a signature, and form-encoded bodies', async () => {
    const { id, secret, key } = await create(cfg({ verification: 'header_key', headerName: 'X-Webhook-Key', recordPath: '', eventIdPath: '' }));
    await activate(id);
    const mapping: FieldMap[] = [{ target: 'email', source: 'email' }, { target: 'firstName', source: 'first', transform: 'title' }];
    await srv().patch(`/api/integrations/${id}`).set(as()).send({ config: cfg({ verification: 'header_key', headerName: 'X-Webhook-Key', recordPath: '', eventIdPath: '', mappings: mapping }) }).expect(204);
    await srv().post(`/api/hooks/in/${key}`).set('content-type', 'application/x-www-form-urlencoded').set('x-webhook-key', 'wrong').send('email=form@example.com&first=asha').expect(401);
    await srv().post(`/api/hooks/in/${key}`).set('content-type', 'application/x-www-form-urlencoded').set('x-webhook-key', secret).send('email=form@example.com&first=asha').expect(202);
    await settle();
    const [c] = await contactsByEmail('form@example.com');
    expect(c.firstName).toBe('Asha');
    // The key is masked in the history.
    const e = await detail((await executions(id))[0].id);
    expect(e.request.headers['x-webhook-key']).not.toContain(secret);
    expect(e.url).not.toContain(key);
  });

  it('a new signing secret stops the old one at once; a copy gets its own address', async () => {
    const { id, secret, key } = await create();
    await activate(id);
    const r = await srv().post(`/api/integrations/${id}/signing-secret`).set(as()).expect(200);
    await send(key, secret, form('r1', 'rot@example.com')).expect(401);
    await send(key, r.body.signingSecret, form('r1', 'rot@example.com')).expect(202);
    const copy = await srv().post(`/api/integrations/${id}/duplicate`).set(as()).expect(201);
    const got = await srv().get(`/api/integrations/${copy.body.id}`).set(as()).expect(200);
    expect(got.body.publicKey).not.toBe(key);
    expect(got.body.status).toBe('draft');
  });

  it('refuses methods and content types other than the expected ones', async () => {
    const { id, secret, key } = await create(cfg({ method: 'PUT', contentType: 'json' }));
    await activate(id);
    const body = JSON.stringify(form('m1', 'method@example.com'));
    const post = await srv().post(`/api/hooks/in/${key}`).set('content-type', 'application/json').set('x-crm-signature', sign(secret, body)).send(body).expect(405);
    expect(post.headers.allow).toBe('PUT');
    await srv().get(`/api/hooks/in/${key}`).expect(405);
    const formBody = 'email=method@example.com';
    const f = await srv().put(`/api/hooks/in/${key}`).set('content-type', 'application/x-www-form-urlencoded').set('x-crm-signature', sign(secret, formBody)).send(formBody).expect(415);
    expect(f.body.error).toMatch(/expects JSON/);
    await srv().put(`/api/hooks/in/${key}`).set('content-type', 'application/json').set('x-crm-signature', sign(secret, body)).send(body).expect(202);
    await settle();
    expect(await contactsByEmail('method@example.com')).toHaveLength(1);
    const e = await detail((await executions(id))[0].id);
    expect(e.method).toBe('PUT');
    // Form only.
    await srv().patch(`/api/integrations/${id}`).set(as()).send({ config: cfg({ method: 'PUT', contentType: 'form' }) }).expect(204);
    await srv().put(`/api/hooks/in/${key}`).set('content-type', 'application/json').set('x-crm-signature', sign(secret, body)).send(body).expect(415);
    await srv().post('/api/integrations').set(as()).send({ kind: 'webhook_in', name: 'x', config: cfg({ method: 'DELETE' as never }) }).expect(400);
    await srv().post('/api/integrations').set(as()).send({ kind: 'webhook_in', name: 'x', config: cfg({ contentType: 'xml' as never }) }).expect(400);
  });

  it('settings saved before the method and content type existed keep accepting POST with JSON or form fields', () => {
    const c = validateWebhookIn({ verification: 'hmac' }, false, []);
    expect(c).toMatchObject({ method: 'POST', contentType: 'any' });
  });

  it('a new address stops the old one at once and keeps the secret', async () => {
    const { id, secret, key } = await create();
    await activate(id);
    const r = await srv().post(`/api/integrations/${id}/address`).set(as()).expect(200);
    expect(r.body.publicKey).not.toBe(key);
    await send(key, secret, form('a1', 'addr@example.com')).expect(404);
    await send(r.body.publicKey, secret, form('a1', 'addr@example.com')).expect(202);
    const got = await srv().get(`/api/integrations/${id}`).set(as()).expect(200);
    expect(got.body.publicKey).toBe(r.body.publicKey);
  });

  it('only admins manage incoming webhooks', async () => {
    const [rep] = await env.db.select().from(schema.users).where(eq(schema.users.email, 'rahul.verma@suraasa.com'));
    if (rep) await srv().post('/api/integrations').set(as(rep.id)).send({ kind: 'webhook_in', name: 'x', config: cfg() }).expect(403);
    await srv().get('/api/integrations/inbound/fields').set(as()).expect(200);
  });
});
