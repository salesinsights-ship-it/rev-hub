import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkDbReadiness, newId, redactOperationalText, schema, type Db, type DbPoolLike } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import { CrmErrorFilter } from '../src/errors';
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

const fakePool: DbPoolLike = { totalCount: 3, idleCount: 2, waitingCount: 0 };

let env: Awaited<ReturnType<typeof freshDatabase>>;
let app: INestApplication;
const as = (userId: string, orgId: string) => ({ 'x-test-session': `${userId}|${orgId}` });

beforeAll(async () => {
  env = await freshDatabase();
  await env.db.insert(schema.organizations).values({
    id: OTHER,
    name: 'Other Org',
    allowedEmailDomains: ['other.example'],
    settings: {},
    timezone: 'UTC',
    baseCurrency: 'USD',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await env.db.insert(schema.users).values([
    { id: OTHER_USER, orgId: OTHER, email: 'boss@other.example', name: 'Other Boss', status: 'active' },
    { id: REP, orgId: SURAASA, email: 'rep@suraasa.com', name: 'A Rep', status: 'active' },
  ]);
  await env.db.insert(schema.userRoles).values({ orgId: SURAASA, userId: REP, roleId: '00000000-0000-7000-8000-000000000405' });

  // Isolated fixtures inside the throwaway test DB:
  // 1) Two contacts sharing the same mobile number + one deleted contact referenced by a lead
  const deletedContactId = newId();
  const c1 = newId();
  const c2 = newId();
  await env.db.insert(schema.contacts).values([
    { id: c1, orgId: SURAASA, firstName: 'Dup', lastName: 'One', email: 'dup1@suraasa.com', mobile: '+919876543210' },
    { id: c2, orgId: SURAASA, firstName: 'Dup', lastName: 'Two', email: 'dup2@suraasa.com', mobile: '+919876543210' },
    { id: deletedContactId, orgId: SURAASA, firstName: 'Gone', lastName: 'Person', email: 'gone@suraasa.com', deletedAt: new Date() },
  ]);

  // 2) An orphaned lead referencing the soft-deleted contact
  await env.db.insert(schema.leads).values({
    id: newId(),
    orgId: SURAASA,
    title: 'Orphaned Lead Fixture',
    contactId: deletedContactId,
    status: 'new',
  });

  await env.db.insert(schema.integrationJobs).values([
    { orgId: SURAASA, kind: 'test', payload: {}, status: 'running', lockedUntil: new Date(0) },
    { orgId: OTHER, kind: 'test', payload: {}, status: 'dead' },
    { orgId: SURAASA, kind: 'test', payload: {}, status: 'pending', runAt: new Date(Date.now() + 3600000) },
  ]);

  // 3) Masked integration error in SURAASA + another org's error to verify org isolation
  const integId = newId();
  const otherIntegId = newId();
  await env.db.insert(schema.customIntegrations).values([
    { id: integId, orgId: SURAASA, kind: 'webhook_out', name: 'Hook One', status: 'active', config: {}, secretHints: {} },
    { id: otherIntegId, orgId: OTHER, kind: 'webhook_out', name: 'Other Hook', status: 'active', config: {}, secretHints: {} },
  ]);
  await env.db.insert(schema.integrationExecutions).values([
    {
      id: newId(),
      orgId: SURAASA,
      integrationId: integId,
      direction: 'out',
      eventType: 'contact.created',
      status: 'failed',
      error: 'Failed calling postgresql://admin:supersecret@db.internal:5432/prod with Bearer topsecret123',
    },
    {
      id: newId(),
      orgId: OTHER,
      integrationId: otherIntegId,
      direction: 'out',
      eventType: 'contact.created',
      status: 'failed',
      error: 'LEAK_FROM_OTHER_ORG',
    },
  ]);

  const mod = await Test.createTestingModule({
    imports: [AppModule.create(env.db, fakeSessions, undefined, { pool: fakePool })],
  }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await env?.drop();
});

describe('Health and CRM Hygiene endpoints', () => {
  it('exposes lightweight public liveness and readiness endpoints', async () => {
    await request(app.getHttpServer()).get('/api/health').expect(200, { ok: true, db: true });

    const live = await request(app.getHttpServer()).get('/api/health/live').expect(200);
    expect(live.body.ok).toBe(true);
    expect(typeof live.body.checkedAt).toBe('string');

    const ready = await request(app.getHttpServer()).get('/api/health/ready').expect(200);
    expect(ready.body.ok).toBe(true);
    expect(ready.body.db).toBe(true);
    expect(typeof ready.body.latencyMs).toBe('number');
    expect(typeof ready.body.checkedAt).toBe('string');
  });

  it('requires authentication and Admin role for /api/hygiene', async () => {
    await request(app.getHttpServer()).get('/api/hygiene').expect(401);
    await request(app.getHttpServer()).get('/api/hygiene').set(as(REP, SURAASA)).expect(403);
  });

  it('returns read-only verified health, integrity counts, and masked org-scoped logs', async () => {
    const beforeContacts = (await env.db.select().from(schema.contacts)).length;
    const r = await request(app.getHttpServer()).get('/api/hygiene').set(as(ANISHA, SURAASA)).expect(200);

    expect(r.body.database.connected).toBe(true);
    expect(r.body.database.pool).toEqual({ total: 3, idle: 2, waiting: 0 });
    expect(r.body.database.migrations.pendingCount).toBe(0);
    expect(r.body.database.migrations.mismatchCount).toBe(0);
    expect(r.body.backup.lastVerifiedBackupAt).toBeNull();

    const orphans = r.body.checks.find((c: { key: string }) => c.key === 'orphans');
    expect(orphans.count).toBe(1);
    expect(orphans.severity).toBe('high');

    const dups = r.body.checks.find((c: { key: string }) => c.key === 'duplicates');
    expect(dups.count).toBe(1);
    expect(dups.severity).toBe('warning');
    expect(dups.items[0].href).toMatch(/^\/records\/contacts\//);
    expect(JSON.stringify(dups)).not.toContain('+919876543210');
    expect(r.body.database.engine).toMatch(/^PostgreSQL [0-9]+[.]/);
    expect(r.body.database.sslActive).toBe(false);
    expect(r.body.database.migrations.appliedCount).toBeGreaterThan(0);
    expect(r.body.checks.find((c: { key: string }) => c.key === 'recovery').severity).toBe('warning');

    const queues = r.body.checks.find((c: { key: string }) => c.key === 'async_queues');
    expect(queues.summary).toContain('overdue jobs: 1');
    expect(queues.severity).toBe('high');

    // Verify masking and cross-org isolation in logs
    const serialized = JSON.stringify(r.body);
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('topsecret123');
    expect(serialized).not.toContain('LEAK_FROM_OTHER_ORG');
    expect(r.body.logs.some((l: { detail: string }) => l.detail.includes('[redacted]'))).toBe(true);

    const afterContacts = (await env.db.select().from(schema.contacts)).length;
    expect(afterContacts).toBe(beforeContacts);
  });

  it('redacts credentials, bearer tokens, and sealed envelopes in helper', () => {
    const out = redactOperationalText('postgres://u:pw@host:5432/db Bearer abc.123 v1.12345678.iv.tag.data token=xyz');
    expect(out).not.toContain('pw');
    expect(out).not.toContain('abc.123');
    expect(out).not.toContain('tag.data');
    expect(out).not.toContain('xyz');
  });

  it('reports DB readiness failure cleanly without hanging or leaking driver errors', async () => {
    const failingDb = {
      execute: () => new Promise((_, reject) => setTimeout(() => reject(new Error('ECONNREFUSED secret_host')), 10)),
    } as unknown as Db;
    const res = await checkDbReadiness(failingDb, 500);
    expect(res.ok).toBe(false);
    expect(res.latencyMs).toBeNull();

    const filter = new CrmErrorFilter();
    let statusCode = 0;
    let payload: unknown;
    const fakeHost = {
      switchToHttp: () => ({
        getResponse: () => ({
          headersSent: false,
          status(s: number) { statusCode = s; return this; },
          json(b: unknown) { payload = b; },
        }),
      }),
    };
    filter.catch(new Error('column "internal_col" of relation "secrets" violates constraint'), fakeHost as never);
    expect(statusCode).toBe(500);
    expect(JSON.stringify(payload)).not.toContain('internal_col');
    expect(JSON.stringify(payload)).not.toContain('secrets');
  });
});
