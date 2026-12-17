import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newId, schema } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import { authHooks } from '../src/auth';
import type { SessionReader } from '../src/tokens';

const SURAASA = '00000000-0000-7000-8000-000000000001';
const ANISHA = '00000000-0000-7000-8000-000000000501';
const OTHER = '00000000-0000-7000-8000-0000000000ff';
const OTHER_USER = '00000000-0000-7000-8000-0000000009ff';
const REP = '00000000-0000-7000-8000-0000000009aa';

// Tests sign in with an "x-test-session" header instead of a real Google round trip.
const fakeSessions: SessionReader = {
  async read(h) {
    const v = h['x-test-session'];
    if (typeof v !== 'string') return null;
    const [userId, orgId] = v.split('|');
    return { userId, orgId };
  },
};

let env: Awaited<ReturnType<typeof freshDatabase>>;
let app: INestApplication;
const as = (userId: string, orgId: string) => ({ 'x-test-session': `${userId}|${orgId}` });

beforeAll(async () => {
  env = await freshDatabase();
  await env.db.insert(schema.organizations).values({ id: OTHER, name: 'Other Org', allowedEmailDomains: ['other.example'], settings: {}, timezone: 'UTC', baseCurrency: 'USD', createdAt: new Date(), updatedAt: new Date() });
  await env.db.insert(schema.users).values({ id: OTHER_USER, orgId: OTHER, email: 'boss@other.example', name: 'Other Boss', status: 'active' });
  await env.db.insert(schema.users).values({ id: REP, orgId: SURAASA, email: 'rep@suraasa.com', name: 'A Rep', status: 'active' });
  await env.db.insert(schema.userRoles).values({ orgId: SURAASA, userId: REP, roleId: '00000000-0000-7000-8000-000000000405' });
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
});
afterAll(async () => { await app?.close(); await env?.drop(); });

describe('API access', () => {
  it('health is public', async () => {
    await request(app.getHttpServer()).get('/api/health').expect(200, { ok: true, db: true });
  });
  it('everything else needs sign-in', async () => {
    await request(app.getHttpServer()).get('/api/me').expect(401);
    await request(app.getHttpServer()).get('/api/users').expect(401);
  });
  it('returns the signed-in super admin', async () => {
    const r = await request(app.getHttpServer()).get('/api/me').set(as(ANISHA, SURAASA)).expect(200);
    expect(r.body).toMatchObject({ email: 'anisha.behera@suraasa.com', role: 'Super Admin' });
  });
  it('admins list only their own org', async () => {
    const r = await request(app.getHttpServer()).get('/api/users').set(as(ANISHA, SURAASA)).expect(200);
    const emails = r.body.map((u: { email: string }) => u.email);
    expect(emails).toContain('manish@suraasa.com');
    expect(emails).not.toContain('boss@other.example');
  });
  it('a sales rep cannot open the admin user list', async () => {
    await request(app.getHttpServer()).get('/api/users').set(as(REP, SURAASA)).expect(403);
  });
  it('a session claiming the wrong org gets nothing', async () => {
    // Anisha's id paired with another org id: the user is not found in that org, so access is refused.
    await request(app.getHttpServer()).get('/api/me').set(as(ANISHA, OTHER)).expect(401);
    await request(app.getHttpServer()).get('/api/users').set(as(OTHER_USER, SURAASA)).expect(401);
  });
});

describe('sign-in hooks', () => {
  const hooks = () => authHooks(env.db);
  it('never creates users from a Google sign-in', async () => {
    expect(await hooks().user.create.before()).toBe(false);
  });
  it('stamps the org on a new session for an invited admin', async () => {
    const r = await hooks().session.create.before({ userId: ANISHA, token: newId() });
    expect(r).toMatchObject({ data: { userId: ANISHA, orgId: SURAASA } });
  });
  it('stamps the org on a linked Google account', async () => {
    const r = await hooks().account.create.before({ userId: ANISHA, providerId: 'google', accountId: '123' });
    expect(r).toMatchObject({ data: { orgId: SURAASA } });
  });
  it('refuses a session for someone outside the allowed domain', async () => {
    await expect(hooks().session.create.before({ userId: OTHER_USER })).resolves.toBeDefined();
    // other.example is that org's own allowed domain, so it passes for its own org; now remove it:
    await env.db.update(schema.organizations).set({ allowedEmailDomains: [] }).where(eq(schema.organizations.id, OTHER));
    await expect(hooks().session.create.before({ userId: OTHER_USER })).rejects.toThrow(/domain_not_allowed/);
  });
  it('refuses a session for a deactivated user', async () => {
    await env.db.update(schema.users).set({ status: 'deactivated' }).where(eq(schema.users.id, REP));
    await expect(hooks().session.create.before({ userId: REP })).rejects.toThrow(/deactivated/);
  });
});

describe('sign-in options', () => {
  it('reports configured Google sign-in without returning credentials', async () => {
    try {
      for (const [value, google] of [['', false], ['CHANGE_ME', false], ['test-only', true]] as const) {
        vi.stubEnv('GOOGLE_CLIENT_ID', value);
        vi.stubEnv('GOOGLE_CLIENT_SECRET', value);
        await request(app.getHttpServer()).get('/api/health/sign-in-options')
          .expect('Cache-Control', 'no-store').expect(200, { google });
      }
    } finally { vi.unstubAllEnvs(); }
  });
});
