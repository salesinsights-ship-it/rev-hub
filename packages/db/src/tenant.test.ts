import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { freshDatabase } from './test-db';
import { TenantDb } from './tenant';
import { organizations, users, userRoles } from './schema';
import { checkSignIn, getMe, listUsers, recordLogin } from './users';
import { migrate } from './migrate';

const SURAASA = '00000000-0000-7000-8000-000000000001';
const OTHER = '00000000-0000-7000-8000-0000000000ff';
const OTHER_USER = '00000000-0000-7000-8000-0000000009ff';
const ANISHA = '00000000-0000-7000-8000-000000000501';

let env: Awaited<ReturnType<typeof freshDatabase>>;

beforeAll(async () => {
  env = await freshDatabase();
  // A second organisation, so we can prove one org never sees the other's rows.
  await env.db.insert(organizations).values({ id: OTHER, name: 'Other Org', allowedEmailDomains: ['other.example'], settings: {}, timezone: 'UTC', baseCurrency: 'USD', createdAt: new Date(), updatedAt: new Date() });
  await env.db.insert(users).values({ id: OTHER_USER, orgId: OTHER, email: 'boss@other.example', name: 'Other Boss' });
});
afterAll(async () => { await env?.drop(); });

describe('baseline migration', () => {
  it('creates all 55 baseline tables (69 with reports, integrations, sign-in rate limits, email and WhatsApp) and the starting data', async () => {
    const { rows } = await env.pool.query("SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name <> 'schema_migrations'");
    expect(rows[0].n).toBe(69); // 55 from 0000_baseline, reports (0002), three integration tables (0003), auth_rate_limits (0004), email_templates (0005), four email sending tables (0006), four WhatsApp tables (0007)
    const t = new TenantDb(env.db, SURAASA);
    const people = await listUsers(t);
    expect(people.map((p) => p.email).sort()).toEqual(['anisha.behera@suraasa.com', 'manish@suraasa.com', 'shrayansh.sood@suraasa.com']);
  });

  it('is safe to run again', async () => {
    expect(await migrate(env.url, undefined, () => {})).toEqual([]);
  });
});

describe('org isolation', () => {
  it('reads only the caller org', async () => {
    const suraasa = await new TenantDb(env.db, SURAASA).select(users);
    const other = await new TenantDb(env.db, OTHER).select(users);
    expect(suraasa.every((u) => u.orgId === SURAASA)).toBe(true);
    expect(other.map((u) => u.id)).toEqual([OTHER_USER]);
  });

  it('cannot read another org row even by its id', async () => {
    const rows = await new TenantDb(env.db, SURAASA).select(users, eq(users.id, OTHER_USER));
    expect(rows).toEqual([]);
    expect(await getMe(new TenantDb(env.db, SURAASA), OTHER_USER)).toBeNull();
  });

  it('cannot update or delete another org row', async () => {
    const t = new TenantDb(env.db, SURAASA);
    await t.update(users, { name: 'Hacked', orgId: SURAASA }, eq(users.id, OTHER_USER));
    await t.delete(userRoles, eq(userRoles.userId, OTHER_USER));
    const [u] = await env.db.select().from(users).where(eq(users.id, OTHER_USER));
    expect(u.name).toBe('Other Boss');
    expect(u.orgId).toBe(OTHER);
  });

  it('always stamps its own org on insert', async () => {
    const t = new TenantDb(env.db, OTHER);
    const id = '00000000-0000-7000-8000-0000000009fe';
    await t.insert(users, { id, orgId: SURAASA, email: 'sneaky@other.example', name: 'Sneaky' });
    const [u] = await env.db.select().from(users).where(eq(users.id, id));
    expect(u.orgId).toBe(OTHER);
  });

  it('database blocks linking a user to another org role', async () => {
    await expect(env.db.insert(userRoles).values({ orgId: OTHER, userId: OTHER_USER, roleId: '00000000-0000-7000-8000-000000000401' })).rejects.toThrow();
  });
});

describe('sign-in gate', () => {
  it('lets an invited suraasa.com admin in, any letter case', async () => {
    expect(await checkSignIn(env.db, 'Anisha.Behera@Suraasa.com')).toEqual({ ok: true, userId: ANISHA, orgId: SURAASA });
  });
  it('refuses other domains', async () => {
    expect(await checkSignIn(env.db, 'someone@gmail.com')).toEqual({ ok: false, reason: 'domain_not_allowed' });
  });
  it('refuses suraasa.com people nobody added', async () => {
    expect(await checkSignIn(env.db, 'new.person@suraasa.com')).toEqual({ ok: false, reason: 'not_invited' });
  });
  it('refuses deactivated users', async () => {
    const t = new TenantDb(env.db, SURAASA);
    await t.update(users, { status: 'deactivated' }, eq(users.id, '00000000-0000-7000-8000-000000000503'));
    expect(await checkSignIn(env.db, 'manish@suraasa.com')).toEqual({ ok: false, reason: 'deactivated' });
    await t.update(users, { status: 'invited' }, eq(users.id, '00000000-0000-7000-8000-000000000503'));
  });
  it('first sign-in turns an invited user active, with role Super Admin', async () => {
    await recordLogin(env.db, SURAASA, { userId: ANISHA, email: 'anisha.behera@suraasa.com', success: true });
    const me = await getMe(new TenantDb(env.db, SURAASA), ANISHA);
    expect(me).toMatchObject({ status: 'active', role: 'Super Admin', email: 'anisha.behera@suraasa.com' });
  });
});
