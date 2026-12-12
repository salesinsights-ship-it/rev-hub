// Email-and-password sign-in: first-admin setup, real Better Auth sign-in against the database, temporary
// passwords from the users page, and the "choose your own password first" rule.
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIRST_ADMIN_REISSUE_MS, ensureFirstAdmins, newId, passwordProblem, rateLimitStore, schema, temporaryPassword } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import { createAuth, type Auth } from '../src/auth';
import { issueFirstAdminPasswords } from '../src/first-admin';
import { betterAuthHasher, type Hasher } from '../src/passwords';
import type { SessionReader } from '../src/tokens';

const SURAASA = '00000000-0000-7000-8000-000000000001';
const ANISHA = '00000000-0000-7000-8000-000000000501';
const SHRAYANSH = '00000000-0000-7000-8000-000000000502';
const MANISH = '00000000-0000-7000-8000-000000000503';
const SUPER_ADMIN_ROLE = '00000000-0000-7000-8000-000000000401';
const REP_ROLE = '00000000-0000-7000-8000-000000000405';
const OTHER = '00000000-0000-7000-8000-0000000000fe';
const OTHER_USER = '00000000-0000-7000-8000-0000000009fe';
const APP = 'http://localhost:3000';

const fakeSessions: SessionReader = {
  async read(h) {
    const v = h['x-test-session'];
    if (typeof v !== 'string') return null;
    const [userId, orgId] = v.split('|');
    return { userId, orgId };
  },
};
const as = (userId: string, orgId = SURAASA) => ({ 'x-test-session': `${userId}|${orgId}` });

let env: Awaited<ReturnType<typeof freshDatabase>>;
let app: INestApplication;
let auth: Auth;
let hasher: Hasher;

/** Signs in through Better Auth's real /api/auth/sign-in/email endpoint. */
async function signIn(email: string, password: string) {
  const res = await auth.handler(new Request(`${APP}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: APP },
    body: JSON.stringify({ email, password }),
  }));
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, cookie: res.headers.get('set-cookie') ?? '' };
}

const userRow = async (id: string) => (await env.db.select().from(schema.users).where(eq(schema.users.id, id)))[0];

beforeAll(async () => {
  env = await freshDatabase();
  hasher = await betterAuthHasher();
  auth = await createAuth(env.db, { databaseUrl: env.url, appUrl: APP, authSecret: 'x'.repeat(40), port: 0 }, { rateLimit: false });
  await env.db.insert(schema.organizations).values({ id: OTHER, name: 'Other Org', allowedEmailDomains: ['other.example'], settings: {}, timezone: 'UTC', baseCurrency: 'USD', createdAt: new Date(), updatedAt: new Date() });
  await env.db.insert(schema.users).values({ id: OTHER_USER, orgId: OTHER, email: 'boss@other.example', name: 'Other Boss', status: 'active' });
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions, hasher)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
});
afterAll(async () => { await app?.close(); await env?.drop(); });

describe('password rules', () => {
  it('temporary passwords are long, readable and different each time', () => {
    const a = temporaryPassword();
    expect(a).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect(a).not.toEqual(temporaryPassword());
  });
  it('a chosen password needs 10+ characters and must not be the email', () => {
    expect(passwordProblem('short')).toMatch(/10/);
    expect(passwordProblem('x'.repeat(129))).toMatch(/128/);
    expect(passwordProblem('a@suraasa.com', 'A@suraasa.com')).toMatch(/email/);
    expect(passwordProblem('blue river candle')).toBeNull();
  });
});

describe('first-admin setup', () => {
  const pw: Record<string, string> = {};
  const one = (rs: Awaited<ReturnType<typeof ensureFirstAdmins>>, email: string) => rs.find((r) => 'email' in r && r.email === email);
  it('gives Shrayansh and Manish each a temporary password and prints them', async () => {
    const lines: string[] = [];
    const rs = await issueFirstAdminPasswords(env.db, hasher, undefined, (m) => lines.push(m));
    expect(rs.map((r) => [r.action, 'email' in r ? r.email : ''])).toEqual([['issued', 'shrayansh.sood@suraasa.com'], ['issued', 'manish@suraasa.com']]);
    for (const r of rs) if (r.action === 'issued') pw[r.email] = r.password;
    expect(pw['shrayansh.sood@suraasa.com']).not.toEqual(pw['manish@suraasa.com']);
    expect(lines.join('\n')).toContain(pw['manish@suraasa.com']);
    expect((await userRow(SHRAYANSH)).mustChangePassword).toBe(true);
    expect((await userRow(MANISH)).mustChangePassword).toBe(true);
    expect((await userRow(ANISHA)).mustChangePassword).toBe(false); // not a first admin
  });
  it('stores only a scrypt hash, never the password', async () => {
    const [acct] = await env.db.select().from(schema.authAccounts).where(and(eq(schema.authAccounts.userId, MANISH), eq(schema.authAccounts.providerId, 'credential')));
    expect(acct.password).toBeTruthy();
    expect(acct.password).not.toContain(pw['manish@suraasa.com']);
    expect(acct.password).toMatch(/^[0-9a-f]+:[0-9a-f]+$/); // Better Auth's scrypt format, salt:key
    const audit = await env.db.select().from(schema.auditLog).where(eq(schema.auditLog.recordId, MANISH));
    expect(JSON.stringify(audit)).not.toContain(pw['manish@suraasa.com']);
  });
  it('a second start within 55 minutes keeps the same passwords', async () => {
    const rs = await ensureFirstAdmins(env.db, { hash: hasher.hash });
    expect(rs.every((r) => r.action === 'recently_issued')).toBe(true);
    expect((await signIn('shrayansh.sood@suraasa.com', pw['shrayansh.sood@suraasa.com'])).status).toBe(200);
  });
  it('after 55 minutes, a password nobody used is replaced; one already used is kept', async () => {
    const later = new Date(Date.now() + FIRST_ADMIN_REISSUE_MS + 60_000);
    const rs = await ensureFirstAdmins(env.db, { hash: hasher.hash, now: later });
    expect(one(rs, 'shrayansh.sood@suraasa.com')?.action).toBe('in_use');
    const m = one(rs, 'manish@suraasa.com');
    expect(m?.action).toBe('issued');
    expect((await signIn('manish@suraasa.com', pw['manish@suraasa.com'])).status).toBe(401);
    pw['manish@suraasa.com'] = (m as { password: string }).password;
    expect((await signIn('manish@suraasa.com', pw['manish@suraasa.com'])).status).toBe(200);
    expect((await signIn('shrayansh.sood@suraasa.com', pw['shrayansh.sood@suraasa.com'])).status).toBe(200);
  });
});

describe('first-admin setup on a fresh database, FIRST_ADMIN_EMAIL', () => {
  let env2: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => { env2 = await freshDatabase(); });
  afterAll(async () => { await env2?.drop(); });
  it('refuses an address outside the allowed domains', async () => {
    const rs = await ensureFirstAdmins(env2.db, { emails: ['someone@gmail.com'], hash: hasher.hash });
    expect(rs).toMatchObject([{ action: 'problem' }]);
  });
  it('adds a new suraasa.com address as a Super Admin, and makes an existing user a Super Admin', async () => {
    const rs = await ensureFirstAdmins(env2.db, { emails: ['Sales.Desk@suraasa.com', 'anisha.behera@suraasa.com'], hash: hasher.hash });
    expect(rs.map((r) => r.action)).toEqual(['issued', 'issued']);
    const [u] = await env2.db.select().from(schema.users).where(eq(schema.users.email, 'sales.desk@suraasa.com'));
    expect(u).toMatchObject({ orgId: SURAASA, mustChangePassword: true, name: 'Sales Desk' });
    const [ur] = await env2.db.select().from(schema.userRoles).where(eq(schema.userRoles.userId, u.id));
    expect(ur.roleId).toBe(SUPER_ADMIN_ROLE);
  });
  it('a first admin who was not a Super Admin is promoted', async () => {
    const id = newId();
    await env2.db.insert(schema.users).values({ id, orgId: SURAASA, email: 'promote.me@suraasa.com', name: 'Promote Me', status: 'invited' });
    await env2.db.insert(schema.userRoles).values({ orgId: SURAASA, userId: id, roleId: REP_ROLE });
    await ensureFirstAdmins(env2.db, { emails: ['promote.me@suraasa.com'], hash: hasher.hash });
    const [ur] = await env2.db.select().from(schema.userRoles).where(eq(schema.userRoles.userId, id));
    expect(ur.roleId).toBe(SUPER_ADMIN_ROLE);
  });
  it('after anyone chooses their own password, setup never runs again', async () => {
    const [u] = await env2.db.select().from(schema.users).where(eq(schema.users.email, 'sales.desk@suraasa.com'));
    await env2.db.update(schema.users).set({ mustChangePassword: false }).where(eq(schema.users.id, u.id));
    const rs = await ensureFirstAdmins(env2.db, { hash: hasher.hash, now: new Date(Date.now() + 9e9) });
    expect(rs).toEqual([{ action: 'not_needed' }]);
  });
});

describe('Better Auth email sign-in', () => {
  it('a wrong password or unknown email is refused the same way', async () => {
    expect((await signIn('manish@suraasa.com', 'not-the-password')).status).toBe(401);
    expect((await signIn('nobody@suraasa.com', 'whatever-password')).status).toBe(401);
  });
  it('nobody can sign themselves up', async () => {
    const res = await auth.handler(new Request(`${APP}/api/auth/sign-up/email`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: APP },
      body: JSON.stringify({ email: 'newbie@suraasa.com', password: 'a-long-password-1', name: 'Newbie' }),
    }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await env.db.select().from(schema.users).where(eq(schema.users.email, 'newbie@suraasa.com'))).toHaveLength(0);
  });
  it('a successful sign-in gives a session cookie carrying the org', async () => {
    const r = await signIn('manish@suraasa.com', (await adminTemp(MANISH)));
    expect(r.status).toBe(200);
    expect(r.cookie).toMatch(/better-auth\.session_token=/);
    const sessions = await env.db.select().from(schema.authSessions).where(eq(schema.authSessions.userId, MANISH));
    expect(sessions.every((s) => s.orgId === SURAASA)).toBe(true);
  });
  it('a switched-off person cannot sign in even with the right password', async () => {
    const id = newId();
    await env.db.insert(schema.users).values({ id, orgId: SURAASA, email: 'gone@suraasa.com', name: 'Gone', status: 'active' });
    const pw = await adminTemp(id);
    await env.db.update(schema.users).set({ status: 'deactivated' }).where(eq(schema.users.id, id));
    const r = await signIn('gone@suraasa.com', pw);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toContain('deactivated');
  });
});

/** Directly gives someone a temporary password (as the users page does), returning it. */
async function adminTemp(userId: string) {
  // Anisha is a Super Admin who is not on a temporary password.
  const r = await request(app.getHttpServer()).post(`/api/users/${userId}/password`).set(as(ANISHA)).expect(200);
  return r.body.password as string;
}

describe('temporary passwords from the users page', () => {
  let rep = '';
  beforeAll(async () => {
    rep = newId();
    await env.db.insert(schema.users).values({ id: rep, orgId: SURAASA, email: 'new.rep@suraasa.com', name: 'New Rep', status: 'invited' });
    await env.db.insert(schema.userRoles).values({ orgId: SURAASA, userId: rep, roleId: REP_ROLE });
  });
  it('an admin gets a one-time password for a new person, who can then sign in', async () => {
    const pw = await adminTemp(rep);
    expect(pw).toMatch(/^[a-z2-9-]{19}$/);
    expect((await signIn('new.rep@suraasa.com', pw)).status).toBe(200);
    expect((await userRow(rep)).mustChangePassword).toBe(true);
    const audit = await env.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.recordId, rep), eq(schema.auditLog.action, 'user.password_reset')));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(pw);
  });
  it('a new temporary password signs them out and the old one stops working', async () => {
    const old = await adminTemp(rep);
    expect((await signIn('new.rep@suraasa.com', old)).status).toBe(200);
    const fresh = await adminTemp(rep);
    expect(await env.db.select().from(schema.authSessions).where(eq(schema.authSessions.userId, rep))).toHaveLength(0);
    expect((await signIn('new.rep@suraasa.com', old)).status).toBe(401);
    expect((await signIn('new.rep@suraasa.com', fresh)).status).toBe(200);
  });
  it('a sales rep cannot give anyone a password', async () => {
    await env.db.update(schema.users).set({ mustChangePassword: false }).where(eq(schema.users.id, rep));
    await request(app.getHttpServer()).post(`/api/users/${ANISHA}/password`).set(as(rep)).expect(403);
  });
  it('an admin cannot reset their own password here, nor touch another organisation', async () => {
    await request(app.getHttpServer()).post(`/api/users/${ANISHA}/password`).set(as(ANISHA)).expect(400);
    await request(app.getHttpServer()).post(`/api/users/${OTHER_USER}/password`).set(as(ANISHA)).expect(404);
  });
});

describe('choosing your own password', () => {
  let person = '';
  let temp = '';
  beforeAll(async () => {
    person = newId();
    await env.db.insert(schema.users).values({ id: person, orgId: SURAASA, email: 'chooser@suraasa.com', name: 'Chooser', status: 'invited' });
    await env.db.insert(schema.userRoles).values({ orgId: SURAASA, userId: person, roleId: REP_ROLE });
    temp = await adminTemp(person);
  });
  it('on a temporary password, only "who am I" and "change password" work', async () => {
    const me = await request(app.getHttpServer()).get('/api/me').set(as(person)).expect(200);
    expect(me.body).toMatchObject({ mustChangePassword: true, hasPassword: true });
    await request(app.getHttpServer()).get('/api/records/contacts').set(as(person)).expect(403);
    await request(app.getHttpServer()).get('/api/users/options').set(as(person)).expect(403);
  });
  it('needs the right current password and a good new one', async () => {
    const post = (b: object) => request(app.getHttpServer()).post('/api/me/password').set(as(person)).send(b);
    expect((await post({ currentPassword: 'wrong-password', newPassword: 'blue river candle' })).status).toBe(400);
    expect((await post({ currentPassword: temp, newPassword: 'short' })).status).toBe(400);
    expect((await post({ currentPassword: temp, newPassword: temp })).status).toBe(400);
    expect((await post({ newPassword: 'blue river candle' })).status).toBe(400);
  });
  it('after choosing, the CRM opens and only the new password works', async () => {
    await request(app.getHttpServer()).post('/api/me/password').set(as(person)).send({ currentPassword: temp, newPassword: 'blue river candle' }).expect(204);
    expect((await userRow(person)).mustChangePassword).toBe(false);
    await request(app.getHttpServer()).get('/api/users/options').set(as(person)).expect(200);
    expect((await signIn('chooser@suraasa.com', temp)).status).toBe(401);
    expect((await signIn('chooser@suraasa.com', 'blue river candle')).status).toBe(200);
  });
  it('someone with Google only can add a password without a current one', async () => {
    await request(app.getHttpServer()).get('/api/me').set(as(OTHER_USER, OTHER)).expect(200).expect((r) => expect(r.body.hasPassword).toBe(false));
    await request(app.getHttpServer()).post('/api/me/password').set(as(OTHER_USER, OTHER)).send({ newPassword: 'green lamp window' }).expect(204);
  });
});

describe('sign-in rate limit shared by every copy of the API (audit finding)', () => {
  it('counts atomically: 10 attempts at the same moment let exactly the limit through', async () => {
    const store = rateLimitStore(env.db);
    const key = `race-${Date.now()}`;
    const results = await Promise.all(Array.from({ length: 10 }, () => store.consume(key, { window: 10, max: 3 })));
    expect(results.filter((r) => r.allowed)).toHaveLength(3);
    const refused = results.find((r) => !r.allowed);
    expect(refused?.retryAfter).toBeGreaterThanOrEqual(1);
    expect(refused?.retryAfter).toBeLessThanOrEqual(10);
  });

  it('a new window starts once the old one has passed', async () => {
    const store = rateLimitStore(env.db);
    const key = `window-${Date.now()}`;
    for (let i = 0; i < 3; i++) expect((await store.consume(key, { window: 1, max: 3 })).allowed).toBe(true);
    expect((await store.consume(key, { window: 1, max: 3 })).allowed).toBe(false);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await store.consume(key, { window: 1, max: 3 })).allowed).toBe(true);
  });

  it('a limit reached on one copy also holds on another, because the count is in the database', async () => {
    const cfg = { databaseUrl: env.url, appUrl: APP, authSecret: 'x'.repeat(40), port: 0 };
    const [copyA, copyB] = [await createAuth(env.db, cfg), await createAuth(env.db, cfg)];
    const attempt = (a: typeof copyA) => a.handler(new Request(`${APP}/api/auth/sign-in/email`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: APP }, body: JSON.stringify({ email: 'nobody@suraasa.com', password: 'wrong password 1' }),
    }));
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await attempt(copyA)).status);
    expect(statuses).not.toContain(429);
    expect((await attempt(copyB)).status, 'the other copy knows about the earlier attempts').toBe(429);
    const rows = await env.db.select().from(schema.authRateLimits);
    const row = rows.find((r) => r.key.endsWith('sign-in/email'));
    expect(row?.count).toBe(3);
  });
});
