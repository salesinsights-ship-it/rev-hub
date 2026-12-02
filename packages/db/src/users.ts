import { and, eq, sql } from 'drizzle-orm';
import type { Db } from './client';
import { TenantDb } from './tenant';
import { authAccounts, organizations, roles, userRoles, users, loginEvents, auditLog } from './schema';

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
  const [u] = await t.select(users, eq(users.id, userId)).limit(1);
  if (!u) return null;
  const [ur] = await t.select(userRoles, eq(userRoles.userId, userId)).limit(1);
  const [r] = ur ? await t.select(roles, eq(roles.id, ur.roleId)).limit(1) : [];
  const [pw] = await t.select(authAccounts, and(eq(authAccounts.userId, userId), eq(authAccounts.providerId, 'credential'))).limit(1);
  return {
    id: u.id, orgId: u.orgId, email: u.email, name: u.name, image: u.image ?? null, status: u.status, role: r?.name ?? null,
    mustChangePassword: u.mustChangePassword, hasPassword: !!pw?.password,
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

/** True if the database answers. */
export async function ping(db: Db): Promise<boolean> {
  await db.execute(sql`SELECT 1`);
  return true;
}
