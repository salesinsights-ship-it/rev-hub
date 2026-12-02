import 'reflect-metadata';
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
import { normalisePath, validateApiConnection } from '../src/integrations/api-connection';
import { SafeHttp } from '../src/integrations/safe-http';
import { SecretBox } from '../src/integrations/secrets';
import type { SessionReader } from '../src/tokens';

const SURAASA = '00000000-0000-7000-8000-000000000001';
const ANISHA = '00000000-0000-7000-8000-000000000501';
const OTHER = '00000000-0000-7000-8000-0000000000ff';
const OTHER_USER = '00000000-0000-7000-8000-0000000009ff';
const TOKEN = 'tok_live_api_5566778899';
const API_KEY = 'key_abcdef123456';
const CLIENT_TOKEN = 'client-token-24680';
const fakeSessions: SessionReader = {
  async read(h) {
    const v = h['x-test-session'];
    if (typeof v !== 'string') return null;
    const [userId, orgId] = v.split('|');
    return { userId, orgId };
  },
};
const as = (userId = ANISHA, orgId = SURAASA) => ({ 'x-test-session': `${userId}|${orgId}` });

// ---------------------------------------------------------------- a real HTTP server standing in for the other API

interface Hit { method: string; path: string; query: URLSearchParams; headers: http.IncomingHttpHeaders; body: string }
const hits: Hit[] = [];
let flaky = 0;
let server: http.Server;
let port = 0;
const resolver = ((host: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) => {
  if (host === 'api.test' || host === 'other.test') return cb(null, [{ address: '127.0.0.1', family: 4 }]);
  cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }), []);
}) as never;
const base = () => `http://api.test:${port}/v1`;
const ITEMS = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }, { id: 4, name: 'D' }, { id: 5, name: 'E' }];

function json(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

let env: Awaited<ReturnType<typeof freshDatabase>>;
let app: INestApplication;
const srv = () => request(app.getHttpServer());

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const u = new URL(req.url ?? '/', 'http://x');
      const path = u.pathname;
      const q = u.searchParams;
      hits.push({ method: req.method!, path, query: q, headers: req.headers, body });
      const bearer = req.headers.authorization === `Bearer ${TOKEN}`;
      if (path === '/v1/contacts/search') {
        if (!bearer) return json(res, 401, { error: 'unauthorised' });
        if (q.get('email') === 'none@example.com') return json(res, 200, { success: true, data: [] });
        return json(res, 200, { success: true, data: [{ id: 123, name: 'John', email: q.get('email'), status: 'active', school: { city: 'Pune' } }] });
      }
      if (path === '/v1/keyed') return q.get('api_key') === API_KEY ? json(res, 200, { ok: true }) : json(res, 403, { error: 'bad key' });
      if (path === '/v1/custom') return req.headers['x-client-token'] === CLIENT_TOKEN ? json(res, 200, { ok: true }) : json(res, 401, { error: 'no token' });
      if (path.startsWith('/v1/echo')) return json(res, 200, { method: req.method, path, query: Object.fromEntries(q), contentType: req.headers['content-type'] ?? null, body, version: req.headers['api-version'] ?? null });
      if (path === '/v1/items') {
        const page = Number(q.get('page') ?? 1);
        const per = Number(q.get('per_page') ?? 2);
        return json(res, 200, { items: ITEMS.slice((page - 1) * per, page * per) });
      }
      if (path === '/v1/cursor') {
        const c = q.get('cursor');
        if (!c) return json(res, 200, { data: ITEMS.slice(0, 2), meta: { next: 'c2' } });
        if (c === 'c2') return json(res, 200, { data: ITEMS.slice(2, 4), meta: { next: 'c3' } });
        return json(res, 200, { data: ITEMS.slice(4), meta: { next: null } });
      }
      if (path === '/v1/linked') {
        if (q.get('p') === '2') return json(res, 200, { records: ITEMS.slice(2) });
        return json(res, 200, { records: ITEMS.slice(0, 2) }, { link: `<${base()}/linked?p=2>; rel="next"` });
      }
      if (path === '/v1/escape') return json(res, 200, { records: [ITEMS[0]], next: `http://other.test:${port}/v1/steal` });
      if (path === '/v1/slow') { setTimeout(() => json(res, 200, { late: true }), 2500); return; }
      if (path === '/v1/flaky') { flaky++; return flaky === 1 ? json(res, 503, { error: 'busy' }) : json(res, 200, { ok: true, attempt: flaky }); }
      if (path === '/v1/text') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('plain words'); }
      if (path === '/v1/broken-json') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{not json'); }
      json(res, 404, { error: 'no such endpoint' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;

  env = await freshDatabase();
  await env.db.insert(schema.organizations).values({ id: OTHER, name: 'Other Org', allowedEmailDomains: ['other.example'], settings: {}, timezone: 'UTC', baseCurrency: 'USD', createdAt: new Date(), updatedAt: new Date() });
  await env.db.insert(schema.users).values({ id: OTHER_USER, orgId: OTHER, email: 'boss@other.example', name: 'Other Boss', status: 'active' });
  const http_ = new SafeHttp({ allowHttp: true, resolver, treatAsPublic: ['127.0.0.1'] });
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions, undefined, { http: http_, secrets: new SecretBox('a'.repeat(40)) })] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
});
afterAll(async () => { await app?.close(); await env?.drop(); await new Promise<void>((r) => server.close(() => r())); });
beforeEach(() => { hits.length = 0; flaky = 0; });

const SEARCH = {
  id: 'search1', name: 'Search contact', use: 'search', method: 'GET', path: '/contacts/search',
  query: [{ name: 'email', value: '{{input.email}}' }, { name: 'status', value: 'active' }],
  inputs: [{ name: 'email', label: 'Email', required: true }],
  listPath: '$.data', result: 'single', fields: [{ name: 'external_id', path: '$.id' }, { name: 'contact_name', path: 'name' }, { name: 'city', path: 'school.city' }],
};
const conn = (over: Record<string, unknown> = {}) => ({ baseUrl: base(), auth: { type: 'bearer' }, headers: [{ name: 'X-Source', value: 'crm' }], timeoutSeconds: 5, retry: { attempts: 0, delaySeconds: 1 }, requests: [SEARCH], ...over });
async function create(config: Record<string, unknown>, secrets: Record<string, string> = { token: TOKEN }, name = 'External CRM') {
  const r = await srv().post('/api/integrations').set(as()).send({ kind: 'api', name, config, secrets }).expect(201);
  return r.body.id as string;
}
const test = async (id: string, requestId: string, inputs: Record<string, unknown> = {}) => (await srv().post(`/api/integrations/${id}/test`).set(as()).send({ requestId, inputs }).expect(200)).body;

describe('setting up an API connection', () => {
  it('refuses bad base addresses, absolute paths, unknown path parameters and bad JSON with plain messages', async () => {
    const bad = async (over: Record<string, unknown>, msg: RegExp) => {
      const r = await srv().post('/api/integrations').set(as()).send({ kind: 'api', name: 'x', config: conn(over) }).expect(400);
      expect(r.body.message).toMatch(msg);
    };
    await bad({ baseUrl: 'https://169.254.169.254/latest' }, /Private and internal/);
    await bad({ baseUrl: 'https://localhost/api' }, /Internal addresses/);
    await bad({ baseUrl: `${base()}?key=1` }, /cannot contain/);
    await bad({ requests: [{ ...SEARCH, path: 'https://evil.example/x' }] }, /only the part after it/);
    await bad({ requests: [{ ...SEARCH, path: '/contacts/{id}' }] }, /add a path parameter/);
    await bad({ requests: [{ ...SEARCH, method: 'POST', bodyType: 'json', body: '{oops' }] }, /not valid JSON/);
    await bad({ requests: [{ ...SEARCH, method: 'TRACE' }] }, /GET, POST, PUT, PATCH or DELETE/);
    await bad({ timeoutSeconds: 90 }, /between 1 and 30/);
    await bad({ auth: { type: 'custom', customHeaders: [] } }, /authentication header/);
    expect(() => validateApiConnection({ baseUrl: 'http://example.com' })).toThrow(/https/);
  });

  it('keeps credentials sealed: only hints come back and the database holds no plain token', async () => {
    const id = await create(conn({ headers: [{ name: 'X-Partner-Secret', secret: true }] }), { token: TOKEN, 'header:X-Partner-Secret': 'partner-secret-99' });
    const got = await srv().get(`/api/integrations/${id}`).set(as()).expect(200);
    expect(got.body.kind).toBe('api');
    expect(got.body.secretHints).toEqual({ token: `••••${TOKEN.slice(-4)}`, 'header:X-Partner-Secret': '••••t-99' });
    expect(JSON.stringify(got.body)).not.toContain(TOKEN);
    const [row] = await env.db.select().from(schema.customIntegrations).where(eq(schema.customIntegrations.id, id));
    expect(row.secretsSealed).not.toContain(TOKEN);
    expect(JSON.stringify(row.config)).not.toContain('partner-secret-99');
    await srv().get(`/api/integrations/${id}`).set(as(OTHER_USER, OTHER)).expect((x) => expect([403, 404]).toContain(x.status));
    await srv().post(`/api/integrations/${id}/test`).set(as(OTHER_USER, OTHER)).send({ requestId: 'search1' }).expect((x) => expect([403, 404]).toContain(x.status));
  });

  it('accepts JSONPath and dotted field paths', () => {
    expect(normalisePath('$.data.items[0].id')).toBe('data.items.0.id');
    expect(normalisePath("$['data']['id']")).toBe('data.id');
    expect(normalisePath('data.id')).toBe('data.id');
    expect(normalisePath('$')).toBe('');
  });
});

describe('testing a request for real', () => {
  it('sends a GET with query variables and bearer auth, masks the token and maps the nested answer', async () => {
    const id = await create(conn());
    const r = await test(id, 'search1', { email: 'john@example.com' });
    expect(r.ok).toBe(true);
    expect(r.status).toBe(200);
    expect(hits).toHaveLength(1);
    expect(hits[0].method).toBe('GET');
    expect(hits[0].query.get('email')).toBe('john@example.com');
    expect(hits[0].query.get('status')).toBe('active');
    expect(hits[0].headers['x-source']).toBe('crm');
    // What the screen shows: the real request with the token masked, response headers and body, timing.
    expect(r.request.headers.authorization).toBe('Bearer ••••••');
    expect(r.request.url).toBe(`${base()}/contacts/search?email=john%40example.com&status=active`);
    expect(r.response.headers['content-type']).toMatch(/json/);
    expect(JSON.parse(r.response.body).data[0].name).toBe('John');
    expect(typeof r.durationMs).toBe('number');
    expect(r.fields.map((f: { path: string }) => f.path)).toEqual(expect.arrayContaining(['success', 'data', 'data.0.id', 'data.0.school.city']));
    expect(r.record).toEqual({ external_id: 123, contact_name: 'John', city: 'Pune' });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    // Kept in the history as a test, with no secret in it; the request remembers the result.
    const [exe] = await env.db.select().from(schema.integrationExecutions).where(eq(schema.integrationExecutions.id, r.executionId));
    expect(exe).toMatchObject({ isTest: true, status: 'success', responseStatus: 200, method: 'GET', eventType: 'api.request' });
    expect(JSON.stringify(exe)).not.toContain(TOKEN);
    const got = await srv().get(`/api/integrations/${id}`).set(as()).expect(200);
    expect(got.body.config.requests[0].lastTest).toMatchObject({ ok: true, status: 200 });
  });

  it('refuses a missing required input, and an empty search is still a success with no record', async () => {
    const id = await create(conn());
    const r = await srv().post(`/api/integrations/${id}/test`).set(as()).send({ requestId: 'search1', inputs: {} }).expect(400);
    expect(r.body.message).toMatch(/Enter a value for Email/);
    const none = await test(id, 'search1', { email: 'none@example.com' });
    expect(none.ok).toBe(true);
    expect(none.record).toBeNull();
    expect(none.records).toEqual([]);
  });

  it('shows a failed answer honestly with a troubleshooting suggestion', async () => {
    const id = await create(conn(), { token: 'wrong-token-000' });
    const r = await test(id, 'search1', { email: 'a@b.example' });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(401);
    expect(r.error).toBe('The other system answered 401');
    expect(r.hint).toMatch(/authentication settings/);
    const got = await srv().get(`/api/integrations/${id}`).set(as()).expect(200);
    expect(got.body.config.requests[0].lastTest).toMatchObject({ ok: false, status: 401 });
  });

  it('sends POST, PUT, PATCH and DELETE with JSON, form and text bodies, path parameters encoded', async () => {
    const reqs = [
      { id: 'post1', name: 'Create', method: 'POST', path: '/echo/{kind}', pathParams: [{ name: 'kind', value: '{{input.kind}}' }], inputs: [{ name: 'kind' }, { name: 'age' }], bodyType: 'json', body: '{"name":"{{input.kind}}","age":"{{input.age}}","tags":["a"]}' },
      { id: 'put1', name: 'Replace', method: 'PUT', path: '/echo/1', bodyType: 'form', body: '{"name":"Asha","school":{"city":"Pune"}}' },
      { id: 'patch1', name: 'Change', method: 'PATCH', path: '/echo/1', bodyType: 'text', body: 'status=done' },
      { id: 'del1', name: 'Remove', method: 'DELETE', path: '/echo/1' },
    ];
    const id = await create(conn({ auth: { type: 'none' }, requests: reqs, version: { value: '2024-01', in: 'header', name: 'Api-Version' } }), {});
    const post = await test(id, 'post1', { kind: 'a/b c', age: 41 });
    expect(post.ok).toBe(true);
    const echo = JSON.parse(post.response.body);
    expect(echo).toMatchObject({ method: 'POST', path: '/v1/echo/a%2Fb%20c', contentType: 'application/json', version: '2024-01' });
    // A whole-value variable keeps its type: age stays a number.
    expect(JSON.parse(echo.body)).toEqual({ name: 'a/b c', age: 41, tags: ['a'] });
    const put = JSON.parse((await test(id, 'put1')).response.body);
    expect(put).toMatchObject({ method: 'PUT', contentType: 'application/x-www-form-urlencoded', body: 'name=Asha&school%5Bcity%5D=Pune' });
    const patch = JSON.parse((await test(id, 'patch1')).response.body);
    expect(patch).toMatchObject({ method: 'PATCH', body: 'status=done' });
    const del = JSON.parse((await test(id, 'del1')).response.body);
    expect(del).toMatchObject({ method: 'DELETE', body: '' });
  });

  it('signs in with an API key in the query (masked) and with custom authentication headers', async () => {
    const keyed = await create(conn({ auth: { type: 'api_key', apiKeyIn: 'query', apiKeyName: 'api_key' }, requests: [{ id: 'k1', name: 'Keyed', method: 'GET', path: '/keyed' }] }), { apiKey: API_KEY });
    const r = await test(keyed, 'k1');
    expect(r.ok).toBe(true);
    expect(r.request.url).not.toContain(API_KEY);
    expect(r.request.url).toContain('api_key=');
    const custom = await create(conn({ auth: { type: 'custom', customHeaders: ['X-Client-Token'] }, requests: [{ id: 'c1', name: 'Custom', method: 'GET', path: '/custom' }] }), { 'custom:X-Client-Token': CLIENT_TOKEN });
    const c = await test(custom, 'c1');
    expect(c.ok).toBe(true);
    expect(JSON.stringify(c)).not.toContain(CLIENT_TOKEN);
    const got = await srv().get(`/api/integrations/${custom}`).set(as()).expect(200);
    expect(got.body.secretHints).toEqual({ 'custom:X-Client-Token': '••••4680' });
  });

  it('follows page-number, cursor and Link-header pagination up to the page limit', async () => {
    const id = await create(conn({
      auth: { type: 'none' },
      requests: [
        { id: 'p1', name: 'Pages', method: 'GET', path: '/items', listPath: 'items', result: 'list', fields: [{ name: 'id', path: 'id' }], pagination: { type: 'page', param: 'page', sizeParam: 'per_page', size: 2, start: 1, maxPages: 10 } },
        { id: 'p2', name: 'Two pages only', method: 'GET', path: '/items', listPath: 'items', result: 'list', pagination: { type: 'page', param: 'page', sizeParam: 'per_page', size: 2, maxPages: 2 } },
        { id: 'c1', name: 'Cursor', method: 'GET', path: '/cursor', listPath: 'data', result: 'list', pagination: { type: 'cursor', param: 'cursor', cursorPath: '$.meta.next', maxPages: 5 } },
        { id: 'l1', name: 'Link', method: 'GET', path: '/linked', listPath: 'records', result: 'list', pagination: { type: 'link', maxPages: 5 } },
        { id: 'e1', name: 'Escape', method: 'GET', path: '/escape', listPath: 'records', result: 'list', pagination: { type: 'link', nextPath: 'next', maxPages: 5 } },
      ],
    }), {});
    const pages = await test(id, 'p1');
    expect(pages.ok).toBe(true);
    expect(pages.records).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }]);
    expect(pages.pages).toBe(3);
    expect(hits.map((h) => h.query.get('page'))).toEqual(['1', '2', '3']);
    hits.length = 0;
    const two = await test(id, 'p2');
    expect(two.records).toHaveLength(4);
    expect(two.morePages).toBe(true);
    expect(hits).toHaveLength(2);
    const cursor = await test(id, 'c1');
    expect(cursor.records.map((x: { id: number }) => x.id)).toEqual([1, 2, 3, 4, 5]);
    const link = await test(id, 'l1');
    expect(link.records).toHaveLength(5);
    expect(link.pages).toBe(2);
    // A next page on another site is never fetched (credentials would go with it).
    hits.length = 0;
    const esc = await test(id, 'e1');
    expect(esc.ok).toBe(false);
    expect(esc.error).toMatch(/different site/);
    expect(hits.map((h) => h.path)).toEqual(['/v1/escape']);
  });

  it('retries a busy server, stops at the time limit, and reports text and broken JSON answers', async () => {
    const id = await create(conn({
      auth: { type: 'none' }, timeoutSeconds: 1, retry: { attempts: 2, delaySeconds: 1 },
      requests: [
        { id: 'f1', name: 'Flaky', method: 'GET', path: '/flaky' },
        { id: 's1', name: 'Slow', method: 'GET', path: '/slow' },
        { id: 't1', name: 'Text', method: 'GET', path: '/text' },
        { id: 'b1', name: 'Broken', method: 'GET', path: '/broken-json' },
      ],
    }), {});
    const f = await test(id, 'f1');
    expect(f.ok).toBe(true);
    expect(f.attempts.map((a: { status: number }) => a.status)).toEqual([503, 200]);
    const s = await test(id, 's1');
    expect(s.ok).toBe(false);
    expect(s.error).toMatch(/No answer within 1 second/);
    expect(s.attempts).toHaveLength(3);
    const t = await test(id, 't1');
    expect(t.ok).toBe(true);
    expect(t.response.format).toBe('text');
    expect(t.response.body).toBe('plain words');
    const b = await test(id, 'b1');
    expect(b.ok).toBe(false);
    expect(b.error).toMatch(/expected to be JSON/);
  }, 20_000);

  it('keeps a request\'s last test only while the request is unchanged, and activates only with a request', async () => {
    const id = await create(conn());
    await test(id, 'search1', { email: 'john@example.com' });
    const cfg = (await srv().get(`/api/integrations/${id}`).set(as()).expect(200)).body.config;
    // Saving with a forged result is ignored; saving unchanged keeps the real one.
    await srv().patch(`/api/integrations/${id}`).set(as()).send({ config: { ...cfg, requests: [{ ...cfg.requests[0], lastTest: { ok: false, status: 999, at: 'x' } }] } }).expect(204);
    let now = (await srv().get(`/api/integrations/${id}`).set(as()).expect(200)).body.config;
    expect(now.requests[0].lastTest).toMatchObject({ ok: true, status: 200 });
    await srv().patch(`/api/integrations/${id}`).set(as()).send({ config: { ...cfg, requests: [{ ...cfg.requests[0], path: '/contacts/find' }] } }).expect(204);
    now = (await srv().get(`/api/integrations/${id}`).set(as()).expect(200)).body.config;
    expect(now.requests[0].lastTest).toBeNull();
    // Activation
    const empty = await create(conn({ requests: [] }), { token: TOKEN }, 'Empty');
    const r = await srv().post(`/api/integrations/${empty}/status`).set(as()).send({ status: 'active' }).expect(400);
    expect(r.body.message).toMatch(/at least one request/);
    await srv().post(`/api/integrations/${id}/status`).set(as()).send({ status: 'active' }).expect(204);
  });
});
