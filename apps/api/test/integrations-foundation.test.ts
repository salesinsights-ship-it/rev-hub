import 'reflect-metadata';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { EmailService } from '../src/email/email.service';
import { vi, afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TenantDb, claimJobs, createIntegration, enqueueJob, logExecution, backoffMs, schema, type JobRow } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import { IntegrationRunner } from '../src/integrations/runner';
import { BlockedDestination, SafeHttp, checkUrl, isBlockedAddress } from '../src/integrations/safe-http';
import { SecretBox, hint } from '../src/integrations/secrets';
import { maskHeaders, maskUrl, scrubJson, MASK } from '../src/integrations/sanitize';
import type { SessionReader } from '../src/tokens';

const SURAASA = '00000000-0000-7000-8000-000000000001';
const ANISHA = '00000000-0000-7000-8000-000000000501';
const OTHER = '00000000-0000-7000-8000-0000000000ff';
const OTHER_USER = '00000000-0000-7000-8000-0000000009ff';
const REP = '00000000-0000-7000-8000-0000000009aa';
const fakeSessions: SessionReader = {
  async read(h) {
    const v = h['x-test-session'];
    if (typeof v !== 'string') return null;
    const [userId, orgId] = v.split('|');
    return { userId, orgId };
  },
};
const as = (userId: string, orgId: string) => ({ 'x-test-session': `${userId}|${orgId}` });

// ---------------------------------------------------------------- pure parts

describe('SSRF protection: addresses', () => {
  it.each([
    'http://example.com/hook', 'ftp://example.com/', 'file:///etc/passwd', 'gopher://x/', 'https://localhost/', 'https://foo.localhost/',
    'https://127.0.0.1/', 'https://127.1/', 'https://2130706433/', 'https://0x7f000001/', 'https://10.1.2.3/', 'https://172.20.0.1/', 'https://192.168.1.1/',
    'https://169.254.169.254/latest/meta-data/', 'https://metadata.google.internal/', 'https://100.64.0.1/', 'https://0.0.0.0/',
    'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[::ffff:a9fe:a9fe]/', 'https://[64:ff9b::a9fe:a9fe]/', 'https://[fd00::1]/', 'https://[fe80::1]/',
    'https://user:pass@example.com/', 'https://example.com:22/', 'not a url',
  ])('blocks %s', (u) => {
    expect(() => checkUrl(u)).toThrow(BlockedDestination);
  });
  it('allows normal https addresses, and http only when asked', () => {
    expect(checkUrl('https://hooks.example.com/a?b=1').hostname).toBe('hooks.example.com');
    expect(checkUrl('https://example.com:8443/x').port).toBe('8443');
    expect(checkUrl('http://example.com/', { allowHttp: true }).protocol).toBe('http:');
  });
  it('knows which resolved addresses are internal', () => {
    for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', '::ffff:10.0.0.1', '2002:a9fe:a9fe::1', 'fc00::1', '224.0.0.1']) expect(isBlockedAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) expect(isBlockedAddress(ip), ip).toBe(false);
  });
});

describe('secrets', () => {
  const key = 'k'.repeat(40);
  it('seals and opens, and tampering is detected', () => {
    const box = new SecretBox(key);
    const sealed = box.seal({ token: 'abc123secret' });
    expect(sealed).not.toContain('abc123secret');
    expect(box.open(sealed)).toEqual({ token: 'abc123secret' });
    const parts = sealed.split('.');
    parts[4] = Buffer.from('tampered').toString('base64url');
    expect(() => box.open(parts.join('.'))).toThrow();
    expect(() => new SecretBox('n'.repeat(40)).open(sealed)).toThrow(/no longer has/);
  });
  it('rotates: old secrets still open with the previous key and are flagged stale', () => {
    const old = new SecretBox(key).seal({ p: 'x' });
    const box = new SecretBox('m'.repeat(40), [key]);
    expect(box.open(old)).toEqual({ p: 'x' });
    expect(box.isStale(old)).toBe(true);
    expect(box.isStale(box.seal({ p: 'x' }))).toBe(false);
  });
  it('refuses short keys, and a bad key from the environment does not stop start-up', () => {
    expect(() => new SecretBox('short')).toThrow();
    expect(SecretBox.fromEnv({ INTEGRATIONS_ENCRYPTION_KEY: 'short' })).toBeNull();
    expect(SecretBox.fromEnv({})).toBeNull();
    expect(hint('supersecretvalue1234')).toBe('••••1234');
    expect(hint('short')).toBe('••••');
  });
});

describe('masking', () => {
  it('masks credential headers, secret query values and known secrets anywhere', () => {
    expect(maskHeaders({ Authorization: 'Bearer abc.def', 'X-Custom': 'has tok_12345 inside', Accept: 'json' }, ['tok_12345']))
      .toEqual({ Authorization: `Bearer ${MASK}`, 'X-Custom': `has ${MASK} inside`, Accept: 'json' });
    expect(maskUrl('https://x.com/a?api_key=zzz&q=1')).toBe(`https://x.com/a?api_key=${encodeURIComponent(MASK)}&q=1`);
    const basic = Buffer.from('user:hunter22').toString('base64');
    expect(JSON.stringify(scrubJson({ a: [{ b: `Basic ${basic}` }], password: 'p', n: 1 }, ['user:hunter22']))).not.toContain(basic);
    expect(scrubJson({ password: 'p' })).toEqual({ password: MASK });
  });
  it('backoff doubles and is capped', () => {
    const no = () => 0;
    expect([1, 2, 3, 4].map((a) => backoffMs(a, 60_000, 6 * 3600_000, no))).toEqual([60_000, 120_000, 240_000, 480_000]);
    expect(backoffMs(30, 60_000, 6 * 3600_000, no)).toBe(6 * 3600_000);
  });
});

// ---------------------------------------------------------------- real HTTP against a local test server

describe('safe sender against a real server', () => {
  let server: http.Server;
  let port = 0;
  const seen: { method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
  // Test DNS: "public.test" is our local server (treated as public); "evil.test" points at a private address.
  const resolver = ((host: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) => {
    if (host === 'public.test') return cb(null, [{ address: '127.0.0.1', family: 4 }]);
    if (host === 'evil.test') return cb(null, [{ address: '10.0.0.7', family: 4 }]);
    if (host === 'mixed.test') return cb(null, [{ address: '127.0.0.1', family: 4 }, { address: '169.254.169.254', family: 4 }]);
    const e = Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
    cb(e, []);
  }) as never;
  const sender = () => new SafeHttp({ allowHttp: true, resolver, treatAsPublic: ['127.0.0.1'] });

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, headers: req.headers, body });
        const u = new URL(req.url ?? '/', 'http://x');
        if (u.pathname === '/redirect-metadata') { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); return res.end(); }
        if (u.pathname === '/redirect-evil') { res.writeHead(307, { location: `http://evil.test:${port}/` }); return res.end(); }
        if (u.pathname === '/redirect-ok') { res.writeHead(303, { location: '/ok' }); return res.end(); }
        if (u.pathname === '/slow') { setTimeout(() => res.end('late'), 3000); return; }
        if (u.pathname === '/big') { res.end('x'.repeat(1_500_000)); return; }
        if (u.pathname === '/fail') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{"error":"boom"}'); }
        res.writeHead(200, { 'content-type': 'application/json', 'x-reply': 'yes' });
        res.end(JSON.stringify({ ok: true, method: req.method }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('sends a real request and reads the real answer', async () => {
    const r = await sender().send({ method: 'POST', url: `http://public.test:${port}/hook`, headers: { 'Content-Type': 'application/json', Host: 'spoofed' }, body: '{"a":1}' });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true, method: 'POST' });
    expect(r.headers['x-reply']).toBe('yes');
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
    const last = seen.at(-1)!;
    expect(last.body).toBe('{"a":1}');
    expect(last.headers.host).toBe(`public.test:${port}`);
    expect(last.headers['user-agent']).toMatch(/Suraasa-CRM/);
  });
  it('reports server errors as they are', async () => {
    const r = await sender().send({ method: 'GET', url: `http://public.test:${port}/fail` });
    expect(r.status).toBe(500);
    expect(r.body).toContain('boom');
  });
  it('refuses a name that resolves to a private address (DNS rebinding)', async () => {
    await expect(sender().send({ method: 'GET', url: `http://evil.test:${port}/` })).rejects.toThrow(/private or internal/);
    await expect(sender().send({ method: 'GET', url: `http://mixed.test:${port}/` })).rejects.toThrow(/private or internal/);
  });
  it('checks every redirect again', async () => {
    await expect(sender().send({ method: 'GET', url: `http://public.test:${port}/redirect-metadata` })).rejects.toThrow(BlockedDestination);
    await expect(sender().send({ method: 'GET', url: `http://public.test:${port}/redirect-evil` })).rejects.toThrow(/private or internal/);
    const ok = await sender().send({ method: 'POST', url: `http://public.test:${port}/redirect-ok`, body: 'x' });
    expect(ok.status).toBe(200);
    expect(ok.redirects).toBe(1);
    expect(JSON.parse(ok.body).method).toBe('GET');
  });
  it('without the test allowance, the local server itself is refused', async () => {
    await expect(new SafeHttp({ allowHttp: true, resolver }).send({ method: 'GET', url: `http://public.test:${port}/` })).rejects.toThrow(/private or internal/);
  });
  it('times out and caps large answers', async () => {
    await expect(sender().send({ method: 'GET', url: `http://public.test:${port}/slow`, timeoutMs: 1000 })).rejects.toThrow(/No answer within/);
    const big = await sender().send({ method: 'GET', url: `http://public.test:${port}/big` });
    expect(big.truncated).toBe(true);
    expect(big.body.length).toBe(1_000_000);
  });
  it('refuses request bodies over the limit', async () => {
    await expect(sender().send({ method: 'POST', url: `http://public.test:${port}/`, body: 'x'.repeat(1_000_001) })).rejects.toThrow(/larger than/);
  });
});

// ---------------------------------------------------------------- database: events, jobs, API

describe('events, jobs and the integrations API', () => {
  let env: Awaited<ReturnType<typeof freshDatabase>>;
  let app: INestApplication;
  let runner: IntegrationRunner;
  const srv = () => request(app.getHttpServer());
  const events = async (type?: string) => {
    const rows = await env.db.select().from(schema.outboxEvents).where(type ? eq(schema.outboxEvents.type, type) : undefined);
    return rows;
  };

  beforeAll(async () => {
    env = await freshDatabase();
    await env.db.insert(schema.organizations).values({ id: OTHER, name: 'Other Org', allowedEmailDomains: ['other.example'], settings: {}, timezone: 'UTC', baseCurrency: 'USD', createdAt: new Date(), updatedAt: new Date() });
    await env.db.insert(schema.users).values({ id: OTHER_USER, orgId: OTHER, email: 'boss@other.example', name: 'Other Boss', status: 'active' });
    await env.db.insert(schema.users).values({ id: REP, orgId: SURAASA, email: 'rep@suraasa.com', name: 'A Rep', status: 'active' });
    await env.db.insert(schema.userRoles).values({ orgId: SURAASA, userId: REP, roleId: '00000000-0000-7000-8000-000000000405' });
    const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions, undefined, { secrets: new SecretBox('t'.repeat(40)) })] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
    runner = app.get(IntegrationRunner);
  });
  afterAll(async () => { await app?.close(); await env?.drop(); });
  beforeEach(() => { delete process.env.CRON_SECRET; });

  it('record changes write events in the same transaction', async () => {
    const c = await srv().post('/api/records/contacts').set(as(ANISHA, SURAASA)).send({ firstName: 'Asha', email: 'asha@school.example' }).expect(201);
    const id = c.body.id;
    const created = (await events('contact.created')).find((e) => e.recordId === id)!;
    expect(created.orgId).toBe(SURAASA);
    expect(created.payload).toMatchObject({ source: 'ui', actorId: ANISHA, record: { id, firstName: 'Asha', email: 'asha@school.example' } });
    expect((created.payload.record as Record<string, unknown>).orgId).toBeUndefined();

    await srv().patch(`/api/records/contacts/${id}`).set(as(ANISHA, SURAASA)).send({ ownerId: REP, lastName: 'Rao' }).expect(200);
    const upd = (await events('contact.updated')).find((e) => e.recordId === id)!;
    expect(upd.payload.changes).toMatchObject({ ownerId: { from: ANISHA, to: REP }, lastName: { from: null, to: 'Rao' } });
    expect((await events('contact.owner_changed')).some((e) => e.recordId === id)).toBe(true);

    // Saving without a real change writes nothing.
    const before = (await events()).length;
    await srv().patch(`/api/records/contacts/${id}`).set(as(ANISHA, SURAASA)).send({ lastName: 'Rao' }).expect(200);
    expect((await events()).length).toBe(before);

    await srv().delete(`/api/records/contacts/${id}`).set(as(ANISHA, SURAASA)).expect((r) => expect(r.status).toBeLessThan(300));
    expect((await events('contact.deleted')).some((e) => e.recordId === id)).toBe(true);
  });

  it('deal stage and lead status changes have their own events', async () => {
    const pipes = await srv().get('/api/pipelines').set(as(ANISHA, SURAASA)).expect(200);
    const p = pipes.body[0];
    const d = await srv().post('/api/records/deals').set(as(ANISHA, SURAASA)).send({ name: 'Big school', pipelineId: p.id }).expect(201);
    await srv().patch(`/api/records/deals/${d.body.id}`).set(as(ANISHA, SURAASA)).send({ stageId: p.stages[1].id }).expect(200);
    const sc = (await events('deal.stage_changed')).find((e) => e.recordId === d.body.id)!;
    expect(sc.payload.changes).toMatchObject({ stageId: { from: p.stages[0].id, to: p.stages[1].id } });

    const l = await srv().post('/api/records/leads').set(as(ANISHA, SURAASA)).send({ title: 'Webinar lead' }).expect(201);
    await srv().patch(`/api/records/leads/${l.body.id}`).set(as(ANISHA, SURAASA)).send({ status: 'attempting' }).expect(200);
    expect((await events('lead.status_changed')).find((e) => e.recordId === l.body.id)?.payload.changes).toMatchObject({ status: { from: 'new', to: 'attempting' } });
  });

  it('custom field changes are reported one by one and offered as event fields', async () => {
    const f = (await srv().post('/api/custom-fields').set(as(ANISHA, SURAASA)).send({ objectType: 'contacts', label: 'Webinar attended', type: 'text' }).expect(201)).body.name as string;
    const c = await srv().post('/api/records/contacts').set(as(ANISHA, SURAASA)).send({ firstName: 'Props', [f]: 'Teacher webinar' }).expect(201);
    await srv().patch(`/api/records/contacts/${c.body.id}`).set(as(ANISHA, SURAASA)).send({ [f]: 'Principal webinar' }).expect(200);
    const upd = (await events('contact.updated')).find((e) => e.recordId === c.body.id)!;
    expect(upd.payload.changes).toEqual({ [f]: { from: 'Teacher webinar', to: 'Principal webinar' } });
    const ev = await srv().get('/api/integrations/events').set(as(ANISHA, SURAASA)).expect(200);
    const paths = ev.body.find((e: { type: string }) => e.type === 'contact.updated').fields.map((x: { path: string }) => x.path);
    expect(paths).toContain(`record.${f}`);
  });

  it('bulk edits produce one event per record, marked as bulk', async () => {
    const ids: string[] = [];
    for (const n of ['B1', 'B2']) ids.push((await srv().post('/api/records/contacts').set(as(ANISHA, SURAASA)).send({ firstName: n }).expect(201)).body.id);
    await srv().post('/api/records/contacts/bulk').set(as(ANISHA, SURAASA)).send({ ids, action: 'update', changes: { lifecycleStage: 'Customer' } }).expect((r) => expect(r.status).toBeLessThan(300));
    const bulk = (await events('contact.updated')).filter((e) => ids.includes(e.recordId!) && e.payload.source === 'bulk');
    expect(bulk).toHaveLength(2);
  });

  it('events never cross organisations', async () => {
    await srv().post('/api/records/contacts').set(as(OTHER_USER, OTHER)).send({ firstName: 'Other' }).expect((r) => expect([201, 403]).toContain(r.status));
    for (const e of await events()) expect([SURAASA, OTHER]).toContain(e.orgId);
    const mine = await new TenantDb(env.db, OTHER).select(schema.outboxEvents);
    expect(mine.every((e) => e.orgId === OTHER)).toBe(true);
  });

  it('a pass hands new events to matchers once and marks them processed', async () => {
    const got: string[] = [];
    runner.onEvents(async (evs) => { for (const e of evs) got.push(e.type); });
    // The change itself starts a pass after the reply (no waiting on anyone); runPass joins or repeats it.
    await srv().post('/api/records/contacts').set(as(ANISHA, SURAASA)).send({ firstName: 'Matcher' }).expect(201);
    await runner.runPass();
    await runner.runPass();
    expect(got).toContain('contact.created');
    expect((await events()).every((e) => e.processedAt)).toBe(true);
    const again = got.length;
    await runner.runPass();
    expect(got.length).toBe(again);
  });

  it('jobs run, retry with backoff, then go to the dead-letter state', async () => {
    const t = new TenantDb(env.db, SURAASA);
    const integ = await createIntegration(t, ANISHA, { kind: 'webhook_out', name: 'Job test' });
    let calls = 0;
    runner.handle('flaky', async (job) => { calls++; return job.payload.succeedOn === calls ? { ok: true } : { ok: false, error: `attempt ${calls} failed` }; });
    const id = (await enqueueJob(t, { integrationId: integ, kind: 'flaky', payload: { succeedOn: 99 }, maxAttempts: 2 }))!;
    await runner.runPass();
    let [j] = await env.db.select().from(schema.integrationJobs).where(eq(schema.integrationJobs.id, id));
    expect(j).toMatchObject({ status: 'retrying', attempts: 1, lastError: 'attempt 1 failed' });
    expect(j.runAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    // Make it due now and run again: the second (last) attempt fails, so it is dead.
    await env.db.update(schema.integrationJobs).set({ runAt: new Date() }).where(eq(schema.integrationJobs.id, id));
    await runner.runPass();
    [j] = await env.db.select().from(schema.integrationJobs).where(eq(schema.integrationJobs.id, id));
    expect(j).toMatchObject({ status: 'dead', attempts: 2 });
    // Retry now (admin) puts it back with fresh attempts.
    // (The request itself starts a pass straight after replying, so wait for that pass instead of racing it.)
    await srv().post(`/api/integrations/jobs/${id}/retry`).set(as(ANISHA, SURAASA)).expect(202);
    await runner.runPass();
    [j] = await env.db.select().from(schema.integrationJobs).where(eq(schema.integrationJobs.id, id));
    expect(j).toMatchObject({ status: 'retrying', attempts: 1, lastError: 'attempt 3 failed' });
    // Another org cannot touch it.
    await srv().post(`/api/integrations/jobs/${id}/retry`).set(as(OTHER_USER, OTHER)).expect((r) => expect([403, 404]).toContain(r.status));
  });

  it('a handler that throws counts as a failure; unknown kinds are dead at once', async () => {
    const t = new TenantDb(env.db, SURAASA);
    runner.handle('throws', async () => { throw new Error('kaput'); });
    const a = (await enqueueJob(t, { kind: 'throws', payload: {} }))!;
    const b = (await enqueueJob(t, { kind: 'nobody-handles-this', payload: {} }))!;
    await runner.runPass();
    const rows = await env.db.select().from(schema.integrationJobs);
    expect(rows.find((r) => r.id === a)).toMatchObject({ status: 'retrying', lastError: 'kaput' });
    expect(rows.find((r) => r.id === b)).toMatchObject({ status: 'dead' });
  });

  it('the same idempotency key is queued only once', async () => {
    const t = new TenantDb(env.db, SURAASA);
    expect(await enqueueJob(t, { kind: 'x', payload: {}, idempotencyKey: 'evt:1:abc' })).not.toBeNull();
    expect(await enqueueJob(t, { kind: 'x', payload: {}, idempotencyKey: 'evt:1:abc' })).toBeNull();
    // The same key in another org is a different job.
    expect(await enqueueJob(new TenantDb(env.db, OTHER), { kind: 'x', payload: {}, idempotencyKey: 'evt:1:abc' })).not.toBeNull();
    await env.db.update(schema.integrationJobs).set({ status: 'cancelled' }).where(eq(schema.integrationJobs.kind, 'x'));
  });

  it('two runners never take the same job', async () => {
    const t = new TenantDb(env.db, SURAASA);
    for (let i = 0; i < 20; i++) await enqueueJob(t, { kind: 'race', payload: { i } });
    const [a, b] = await Promise.all([claimJobs(env.db, 15), claimJobs(env.db, 15)]);
    const ids = [...a, ...b].map((j: JobRow) => j.id);
    expect(ids.length).toBe(20);
    expect(new Set(ids).size).toBe(20);
    await env.db.update(schema.integrationJobs).set({ status: 'cancelled' }).where(eq(schema.integrationJobs.kind, 'race'));
  });

  it('only admins reach the integrations API, and each org sees only its own', async () => {
    await srv().get('/api/integrations').set(as(REP, SURAASA)).expect(403);
    await srv().get('/api/integrations/events').set(as(REP, SURAASA)).expect(403);
    const list = await srv().get('/api/integrations').set(as(ANISHA, SURAASA)).expect(200);
    expect(list.body.length).toBeGreaterThan(0);
    expect(list.body[0].secretsSealed).toBeUndefined();
    const id = list.body[0].id;
    await srv().get(`/api/integrations/${id}`).set(as(OTHER_USER, OTHER)).expect((r) => expect([403, 404]).toContain(r.status));
    const ev = await srv().get('/api/integrations/events').set(as(ANISHA, SURAASA)).expect(200);
    const types = ev.body.map((e: { type: string }) => e.type);
    expect(types).toEqual(expect.arrayContaining(['contact.created', 'deal.stage_changed', 'lead.status_changed', 'school_branch.owner_changed']));
    expect(types.some((t: string) => /form|segment/.test(t))).toBe(false);
    expect(ev.body.find((e: { type: string }) => e.type === 'contact.created').fields.map((f: { path: string }) => f.path)).toContain('record.email');
    const setup = await srv().get('/api/integrations/setup').set(as(ANISHA, SURAASA)).expect(200);
    expect(setup.body).toMatchObject({ encryption: true, scheduler: false });
  });

  it('execution history is per org, without bodies in the list', async () => {
    const t = new TenantDb(env.db, SURAASA);
    const integ = await createIntegration(t, ANISHA, { kind: 'webhook_out', name: 'History test' });
    const exe = await logExecution(t, { integrationId: integ, direction: 'out', method: 'POST', url: 'https://x.example/', request: { body: 'hello' }, status: 'success', responseStatus: 200, durationMs: 12 });
    const list = await srv().get(`/api/integrations/executions?integrationId=${integ}`).set(as(ANISHA, SURAASA)).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].request).toBeUndefined();
    const one = await srv().get(`/api/integrations/executions/${exe}`).set(as(ANISHA, SURAASA)).expect(200);
    expect(one.body.request).toEqual({ body: 'hello' });
    await srv().get(`/api/integrations/executions/${exe}`).set(as(OTHER_USER, OTHER)).expect((r) => expect([403, 404]).toContain(r.status));
    const [row] = await env.db.select().from(schema.customIntegrations).where(and(eq(schema.customIntegrations.id, integ)));
    expect(row).toMatchObject({ successCount: 1, failureCount: 0 });
    expect(row.lastExecutedAt).not.toBeNull();
  });

  it('pausing an integration cancels its waiting retries', async () => {
    const t = new TenantDb(env.db, SURAASA);
    const integ = await createIntegration(t, ANISHA, { kind: 'webhook_out', name: 'Pause test', config: { url: 'https://hooks.example.com/crm', events: ['contact.created'] } });
    await srv().post(`/api/integrations/${integ}/status`).set(as(ANISHA, SURAASA)).send({ status: 'active' }).expect(204);
    const j = (await enqueueJob(t, { integrationId: integ, kind: 'later', payload: {}, runAt: new Date(Date.now() + 3600_000) }))!;
    await srv().post(`/api/integrations/${integ}/status`).set(as(ANISHA, SURAASA)).send({ status: 'paused' }).expect(204);
    const [row] = await env.db.select().from(schema.integrationJobs).where(eq(schema.integrationJobs.id, j));
    expect(row.status).toBe('cancelled');
    const audit = await env.db.select().from(schema.auditLog).where(eq(schema.auditLog.recordId, integ));
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['integration.create', 'integration.activate', 'integration.pause']));
  });

  it('waits for a background pass before releasing database resources', async () => {
    let finish!: () => void;
    const pending = new Promise<null>(resolve => { finish = () => resolve(null); });
    const run = vi.spyOn(runner, 'runIfNeeded').mockReturnValueOnce(pending);
    try {
      runner.kick();
      let stopped = false;
      const shutdown = runner.onModuleDestroy().then(() => { stopped = true; });
      await new Promise(resolve => setImmediate(resolve));
      expect(stopped).toBe(false);
      finish();
      await shutdown;
      expect(stopped).toBe(true);
    } finally { finish(); run.mockRestore(); }
  });

  it('the scheduled route needs the cron secret', async () => {
    await srv().get('/api/integrations/cron').expect(503);
    process.env.CRON_SECRET = 'cron-secret-for-tests-1234';
    await srv().get('/api/integrations/cron').expect(401);
    await srv().get('/api/integrations/cron').set('authorization', 'Bearer wrong').expect(401);
    const r = await srv().get('/api/integrations/cron').set('authorization', 'Bearer cron-secret-for-tests-1234').expect(200);
    expect(r.body).toHaveProperty('jobs');
    const failure = vi.spyOn(app.get(EmailService), 'scheduled').mockRejectedValueOnce(new Error('sensitive provider detail'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const partial = await srv().get('/api/integrations/cron').set('authorization', 'Bearer cron-secret-for-tests-1234').expect(200);
      expect(partial.body.email.error).toBe('Scheduled email processing failed');
      expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: 'cron.partial' }));
      expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive provider detail');
    } finally { log.mockRestore(); failure.mockRestore(); }
  });
});
