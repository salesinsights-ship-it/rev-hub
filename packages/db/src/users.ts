import { eq, sql } from 'drizzle-orm';
import type { Db } from './client';
import { TenantDb } from './tenant';
import { organizations, users, loginEvents, auditLog } from './schema';

export type SignInCheck =
  | { ok: true; userId: string; orgId: string }
  | { ok: false; reason: 'domain_not_allowed' | 'not_invited' | 'deactivated' };

/**
 * Sign-in gate, used by the auth module before any session exists (so it is not org-scoped):
 * the email must belong to an org's allowed domains AND match a user an admin added.
 */
export async function checkSignIn(db: Db, rawEmail: string): Promise<SignInCheck> {
  const email = rawEmail.trim().toLowerCase();
  const domain = email.split('@')[1] ?? '';
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  const orgs = await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(sql`${organizations.allowedEmailDomains} @> ${JSON.stringify([domain])}::jsonb`);
  if (orgs.length === 0) return { ok: false, reason: 'domain_not_allowed' };
  if (!user || !orgs.some((o) => o.id === user.orgId)) return { ok: false, reason: 'not_invited' };
  if (user.status === 'deactivated') return { ok: false, reason: 'deactivated' };
  return { ok: true, userId: user.id, orgId: user.orgId };
}

/** Org of a user, looked up by id (used when Better Auth creates a session). */
export async function orgOfUser(db: Db, userId: string): Promise<string | null> {
  const [u] = await db.select({ orgId: users.orgId }).from(users).where(eq(users.id, userId)).limit(1);
  return u?.orgId ?? null;
}

export async function recordLogin(db: Db, orgId: string, input: { userId?: string; email?: string; ip?: string; userAgent?: string; success: boolean }) {
  const t = new TenantDb(db, orgId);
  await t.insert(loginEvents, { ...input });
  if (input.success && input.userId) {
    await t.update(users, { status: 'active', lastLoginAt: new Date() }, eq(users.id, input.userId));
  }
}

export async function writeAudit(t: TenantDb, entry: { actorType: 'user' | 'api_key' | 'system'; actorId?: string; action: string; objectType?: string; recordId?: string; details?: Record<string, unknown>; ip?: string }) {
  await t.insert(auditLog, entry);
}

export interface Me { id: string; orgId: string; email: string; name: string; image: string | null; status: string; role: string | null; mustChangePassword: boolean; hasPassword: boolean }

/** The signed-in user with their role, within their own org only. */
export async function getMe(t: TenantDb, userId: string): Promise<Me | null> {
  const r = await getMeAndRole(t, userId);
  if (!r) return null;
  const { roleId: _roleId, ...me } = r;
  return me;
}

/**
 * getMe plus the role's id, in ONE database round trip (it used to take four: user, user_roles, roles, accounts).
 * Every signed-in request runs this, and on Vercel each round trip to the database is a network hop, so it matters.
 * The sub-queries are tied to the user row, which TenantDb has already limited to this org.
 */
export async function getMeAndRole(t: TenantDb, userId: string): Promise<(Me & { roleId: string | null }) | null> {
  const [u] = await t.selectFields(users, {
    id: users.id, orgId: users.orgId, email: users.email, name: users.name, image: users.image, status: users.status,
    mustChangePassword: users.mustChangePassword,
    // Written out with aliases: drizzle drops table names from columns in a single-table select, which would make
    // "org_id" ambiguous inside these sub-queries.
    roleId: sql<string | null>`(select ur.role_id from user_roles ur where ur.org_id = "users"."org_id" and ur.user_id = "users"."id" limit 1)`,
    role: sql<string | null>`(select r.name from user_roles ur join roles r on r.id = ur.role_id and r.org_id = ur.org_id where ur.org_id = "users"."org_id" and ur.user_id = "users"."id" limit 1)`,
    hasPassword: sql<boolean>`exists (select 1 from auth_accounts a where a.org_id = "users"."org_id" and a.user_id = "users"."id" and a.provider_id = 'credential' and a.password is not null)`,
  }, eq(users.id, userId)).limit(1) as unknown as {
    id: string; orgId: string; email: string; name: string; image: string | null; status: string; mustChangePassword: boolean;
    roleId: string | null; role: string | null; hasPassword: boolean;
  }[];
  if (!u) return null;
  return {
    id: u.id, orgId: u.orgId, email: u.email, name: u.name, image: u.image ?? null, status: u.status, role: u.role ?? null,
    mustChangePassword: u.mustChangePassword, hasPassword: !!u.hasPassword, roleId: u.roleId ?? null,
  };
}

/** Everyone in the caller's org (admin screen). */
export async function listUsers(t: TenantDb) {
  const rows = await t.select(users);
  return rows.map((u) => ({ id: u.id, email: u.email, name: u.name, status: u.status, lastLoginAt: u.lastLoginAt }));
}


/** Email of a user, looked up by id (sign-in gate only). */
export async function emailOfUser(db: Db, userId: string): Promise<string | null> {
  const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  return u?.email ?? null;
}

export interface DbReadiness { ok: boolean; latencyMs: number | null; checkedAt: string }

/** Lightweight read-only connectivity check with a bounded timeout. */
export async function checkDbReadiness(db: Db, timeoutMs = 2500): Promise<DbReadiness> {
  const started = Date.now();
  const checkedAt = new Date().toISOString();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      db.execute(sql`SELECT 1`),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Database health check timed out')), timeoutMs);
      }),
    ]);
    return { ok: true, latencyMs: Date.now() - started, checkedAt };
  } catch {
    return { ok: false, latencyMs: null, checkedAt };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** True if the database answers within timeoutMs. */
export async function ping(db: Db, timeoutMs = 2500): Promise<boolean> {
  const r = await checkDbReadiness(db, timeoutMs);
  return r.ok;
}
