// Database round trips per request (speed check, 3 December 2026). On Vercel the database is a network hop away,
// so every query a request waits for adds that hop's time. These tests stop the counts creeping back up.
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import type { SessionReader } from '../src/tokens';

const ORG = '00000000-0000-7000-8000-000000000001';
const ANISHA = '00000000-0000-7000-8000-000000000501';
const TDC = '00000000-0000-7000-8000-000000000301';
const sessions: SessionReader = { async read(h) { const v = h['x-test-session']; if (typeof v !== 'string') return null; const [userId, orgId] = v.split('|'); return { userId, orgId }; } };

let queries = 0;
const original = pg.Client.prototype.query;
let env: Awaited<ReturnType<typeof freshDatabase>>;
let app: INestApplication;

beforeAll(async () => {
  env = await freshDatabase();
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, sessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
  // Count every query sent to PostgreSQL from here on.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (pg.Client.prototype as any).query = function (this: unknown, ...a: unknown[]) { queries++; return (original as any).apply(this, a); };
});
afterAll(async () => { pg.Client.prototype.query = original; await app?.close(); await env?.drop(); });

async function count(path: string) {
  queries = 0;
  const r = await request(app.getHttpServer()).get(path).set({ 'x-test-session': `${ANISHA}|${ORG}` });
  expect(r.status).toBe(200);
  return { n: queries, body: r.body };
}

describe('database round trips per request', () => {
  it('who-am-I is answered from the one query the sign-in check already made', async () => {
    const { n, body } = await count('/api/me');
    expect(n).toBe(1); // was 9: the user, their role and their password status were each looked up twice
    expect(body).toMatchObject({ id: ANISHA, role: 'Super Admin', mustChangePassword: false });
    expect(body).not.toHaveProperty('roleId');
  });
  it('the sign-in check costs one query on any screen', async () => {
    expect((await count('/api/link-types')).n).toBeLessThanOrEqual(2); // was 6
  });
  it('the deal board does not grow by more than one query per stage', async () => {
    const { n, body } = await count(`/api/pipelines/${TDC}/board`);
    expect(n).toBeLessThanOrEqual(6 + body.stages.length); // was 10 + one per stage, mostly one after another
  });
});
