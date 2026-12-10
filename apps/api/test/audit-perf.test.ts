// Audit performance probe (2 December 2026). Off by default; run with AUDIT_PERF=1.
// Loads synthetic data at several sizes into throwaway LOCAL databases and times the API in-process
// (no network, no Vercel cold start, no Neon latency: real-world times will be higher).
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { TenantDb, schema } from '@crm/db';
import { join } from 'node:path';
import { freshDatabase } from '@crm/db/src/test-db';
import { sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import type { SessionReader } from '../src/tokens';

const ORG = '00000000-0000-7000-8000-000000000001';
const ANISHA = '00000000-0000-7000-8000-000000000501';
const REP = 'e0000000-0000-7000-8000-000000000001';
const TDC = '00000000-0000-7000-8000-000000000301';
const sessions: SessionReader = { async read(h) { const v = h['x-test-session']; if (typeof v !== 'string') return null; const [userId, orgId] = v.split('|'); return { userId, orgId }; } };
const SIZES = (process.env.AUDIT_SIZES ?? '1000,5000,10000,25000,50000').split(',').map(Number);

async function time(fn: () => Promise<{ text?: string; body?: unknown }>, runs = 5) {
  const ms: number[] = [];
  let bytes = 0;
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    const r = await fn();
    ms.push(performance.now() - s);
    bytes = Buffer.byteLength(r.text ?? JSON.stringify(r.body ?? ''));
  }
  ms.sort((a, b) => a - b);
  return { median: Math.round(ms[Math.floor(ms.length / 2)]), max: Math.round(ms[ms.length - 1]), kb: Math.round(bytes / 1024) };
}

describe.skipIf(!process.env.AUDIT_PERF)('audit performance', () => {
  it('times the main screens at each data size', async () => {
    // The sample-data loader is not part of @crm/db's public exports; load the built file (pnpm --filter @crm/db build).
    const loaderPath = join(__dirname, '../../../packages/db/dist/sample-data.js');
    const { loadSampleData } = (await import(loaderPath)) as { loadSampleData: (t: TenantDb, n: Record<string, number>) => Promise<unknown> };
    const out: Record<string, unknown>[] = [];
    for (const n of SIZES) {
      const env = await freshDatabase();
      await env.db.insert(schema.users).values({ id: REP, orgId: ORG, email: 'rep@suraasa.com', name: 'Rep', status: 'active' });
      await env.db.insert(schema.userRoles).values({ orgId: ORG, userId: REP, roleId: '00000000-0000-7000-8000-000000000405' });
      const s0 = performance.now();
      await loadSampleData(new TenantDb(env.db, ORG), { groups: Math.max(10, n / 200), branches: Math.max(50, n / 10), contacts: n, leads: Math.round(n * 0.3), deals: Math.round(n * 0.1) });
      const loadMs = Math.round(performance.now() - s0);
      const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, sessions)] }).compile();
      const app: INestApplication = mod.createNestApplication();
      app.setGlobalPrefix('api');
      await app.init();
      const as = (u: string) => ({ 'x-test-session': `${u}|${ORG}` });
      const get = (p: string, u = ANISHA) => () => request(app.getHttpServer()).get(p).set(as(u));
      const r = {
        contacts: n,
        loadSeconds: loadMs / 1000,
        list: await time(get('/api/records/contacts?limit=50')),
        list200: await time(get('/api/records/contacts?limit=200')),
        lastPage: await time(get(`/api/records/contacts?limit=50&offset=${Math.max(0, n - 50)}`)),
        searchName: await time(get('/api/records/contacts?q=sharma')),
        searchEmail: await time(get('/api/records/contacts?q=example.com')),
        searchPhone: await time(get('/api/records/contacts?q=98765')),
        filterSort: await time(get('/api/records/contacts?designation=Principal&sort=lastName&dir=asc')),
        leadsRep: await time(get('/api/records/leads?limit=50', REP)),
        board: await time(get(`/api/pipelines/${TDC}/board`)),
        report: await time(() => request(app.getHttpServer()).post('/api/reports/run').set(as(ANISHA)).send({ objectType: 'contacts', definition: { measure: { fn: 'count' }, groupBy: 'designation' } }), 3),
        export: await time(get('/api/records/contacts/export'), 1),
        search5: await time(get('/api/records/school-branches?q=global')),
        create: await time(() => request(app.getHttpServer()).post('/api/records/contacts').set(as(ANISHA)).send({ firstName: 'Perf', lastName: String(Math.random()) })),
        dbMB: Math.round(Number(((await env.db.execute(sql`select pg_database_size(current_database()) as b`)).rows[0] as { b: string }).b) / 1048576),
        heapMB: Math.round(process.memoryUsage().heapUsed / 1048576),
      };
      out.push(r);
      console.log('AUDIT_PERF ' + JSON.stringify(r));
      await app.close();
      await env.drop();
    }
    expect(out.length).toBe(SIZES.length);
  }, 1_800_000);
});
