import { vi, afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { freshDatabase } from './test-db';
import { TenantDb } from './tenant';
import { organizations, users, userRoles } from './schema';
import { checkSignIn, getMe, listUsers, recordLogin } from './users';
import { getDatabaseHygieneReport } from './hygiene';
import { databaseUrl } from './client';
import { migrate, knownEarlierMigration } from './migrate';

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
  it('creates all 55 baseline tables (68 with reports, integrations, rate limits, email and phase enhancements) and the starting data', async () => {
    const { rows } = await env.pool.query("SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name <> 'schema_migrations'");
    expect(rows[0].n).toBe(68); // 55 from 0000, reports (0002), 3 integration (0003), auth_rate_limits (0004), email_templates (0005), 4 email (0006), 3 enhancements (0007)
    const t = new TenantDb(env.db, SURAASA);
    const people = await listUsers(t);
    expect(people.map((p) => p.email).sort()).toEqual(['anisha.behera@suraasa.com', 'manish@suraasa.com', 'shrayansh.sood@suraasa.com']);
  });

  it('enforces verified TLS for remote databases and leaves local development alone', () => {
    const remote = new URL(databaseUrl('postgres://example.invalid/crm?sslmode=disable&ssl=false&channel_binding=require'));
    expect(remote.searchParams.get('sslmode')).toBe('verify-full');
    expect(remote.searchParams.has('ssl')).toBe(false);
    expect(remote.searchParams.get('channel_binding')).toBe('require');
    expect(databaseUrl('postgres://127.0.0.1/test')).toBe('postgres://127.0.0.1/test');
  });

  it('allows the local Vercel simulation without relaxing remote TLS', () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('GITHUB_ACTIONS', 'true');
    try {
      expect(databaseUrl('postgres://127.0.0.1/test')).toBe('postgres://127.0.0.1/test');
      expect(databaseUrl('postgres://example.invalid/test')).toContain('sslmode=verify-full');
      vi.stubEnv('GITHUB_ACTIONS', undefined);
      expect(databaseUrl('postgres://127.0.0.1/test')).toContain('sslmode=verify-full');
    } finally { vi.unstubAllEnvs(); }
  });

  it('distinguishes documented 0007 history, unknown drift and missing SQL files without rewriting evidence', async () => {
    const name = '0007_crm_enhancements.sql';
    const old = '41604183c1ac9f5fe5171ac4be1bd32c55692152641e2276321aafc633850859';
    const read = (migrationsDir?: string) => getDatabaseHygieneReport(new TenantDb(env.db, SURAASA), env.db, {
      backupConfigured: true, encryptionConfigured: true, cronConfigured: true, deploymentTarget: 'local', migrationsDir,
    });
    expect(knownEarlierMigration(name, old, 'unexpected')).toBe(false);
    const original = (await env.pool.query('SELECT checksum FROM schema_migrations WHERE name=$1', [name])).rows[0].checksum;
    const set = (sum: string) => env.pool.query('UPDATE schema_migrations SET checksum=$1 WHERE name=$2', [sum, name]);
    try {
      await set(old);
      const result = await read();
      expect(result.database.migrations.mismatchCount).toBe(0);
      expect(result.database.migrations.items.find(m => m.name === name)).toMatchObject({ checksumMatch: false, compatible: true });
      expect((await read('/missing-sql')).checks.find(c => c.key === 'migrations')?.severity).toBe('warning');
      expect((await env.pool.query('SELECT checksum FROM schema_migrations WHERE name=$1', [name])).rows[0].checksum).toBe(old);
      await set('f'.repeat(64));
      expect((await read()).database.migrations.mismatchCount).toBe(1);
      await expect(migrate(env.url)).rejects.toThrow(/changed after/);
    } finally { await set(original); }
  });

  it('pilots transaction-local RLS with a restricted role and one reused connection', async () => {
    const c = await env.pool.connect();
    const role = 'crm_pilot_' + Date.now();
    try {
      await c.query('BEGIN');
      const bypass = (await c.query('SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname=current_user')).rows[0].bypass;
      if (bypass) {
        await c.query(`CREATE ROLE ${role} NOLOGIN NOBYPASSRLS`);
        await c.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
        await c.query(`GRANT SELECT, UPDATE ON users TO ${role}`);
      }
      await c.query('ALTER TABLE users ENABLE ROW LEVEL SECURITY');
      // The Windows setup account owns its disposable tables but cannot create roles.
      await c.query('ALTER TABLE users FORCE ROW LEVEL SECURITY');
      await c.query(`CREATE POLICY tenant_pilot ON users
        USING (org_id = nullif(current_setting('crm.org_id', true), ''))
        WITH CHECK (org_id = nullif(current_setting('crm.org_id', true), ''))`);
      if (bypass) await c.query(`SET LOCAL ROLE ${role}`);
      expect((await c.query('SELECT id FROM users')).rows).toEqual([]);
      await c.query('SAVEPOINT scoped');
      await c.query("SELECT set_config('crm.org_id', $1, true)", [OTHER]);
      expect((await c.query('SELECT id FROM users')).rows).toEqual([{ id: OTHER_USER }]);
      expect((await c.query('UPDATE users SET name=name WHERE id=$1', [ANISHA])).rowCount).toBe(0);
      await expect(c.query('UPDATE users SET org_id=$1 WHERE id=$2', [SURAASA, OTHER_USER])).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO SAVEPOINT scoped');
      expect((await c.query('SELECT id FROM users')).rows).toEqual([]);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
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
