// Email-and-password sign-in (added alongside Google sign-in). Better Auth checks the password at sign-in;
// this file covers what Better Auth does not do for us:
//  - an admin gives someone a temporary password (new person, or a forgotten password), shown once;
//  - the person replaces it with their own before they can use the CRM;
//  - the first admins get temporary passwords when nobody has one yet (see ensureFirstAdmins).
// Hashing is done by the caller with Better Auth's own hasher, so this package never sees a plain password
// except to check its length. Passwords and hashes are never written to the audit log.
import { randomInt } from 'node:crypto';
import { and, eq, isNotNull, ne, sql, type SQL } from 'drizzle-orm';
import type { Db } from './client';
import { conflict, invalid, notFound } from './access';
import { newId } from './ids';
import { TenantDb } from './tenant';
import { authAccounts, authSessions, organizations, roles, userRoles, users } from './schema';
import { writeAudit } from './users';
import { requireSuperAdminFor } from './admin';

export const CREDENTIAL = 'credential';
export const MIN_PASSWORD = 10;
export const MAX_PASSWORD = 128;

/** A temporary password that is easy to read out or type: 16 letters and digits in groups, about 80 bits. */
export function temporaryPassword(): string {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789'; // no i, l, o, 0, 1
  const groups = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => abc[randomInt(abc.length)]).join(''));
  return groups.join('-');
}

/** The rules for a password a person chooses. Returns a message to show, or null if it is fine. */
export function passwordProblem(password: unknown, email?: string): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters`;
  if (password.length > MAX_PASSWORD) return `Use at most ${MAX_PASSWORD} characters`;
  if (!password.trim()) return 'The password cannot be only spaces';
  if (email && password.trim().toLowerCase() === email.trim().toLowerCase()) return 'Do not use your email address as the password';
  return null;
}

async function credentialOf(t: TenantDb, userId: string) {
  const [a] = await t.select(authAccounts, and(eq(authAccounts.userId, userId), eq(authAccounts.providerId, CREDENTIAL))).limit(1);
  return a ?? null;
}

/** Saves a password hash on the user's credential row (creating it the first time). */
async function storeHash(t: TenantDb, userId: string, hash: string) {
  const existing = await credentialOf(t, userId);
  if (existing) await t.update(authAccounts, { password: hash, updatedAt: new Date() }, eq(authAccounts.id, existing.id));
  // Better Auth looks credential rows up by provider 'credential'; its own sign-up uses the user id as account_id.
  else await t.insert(authAccounts, { id: newId(), userId, accountId: userId, providerId: CREDENTIAL, password: hash });
}

/** The stored hash, for checking the current password before a change. null = this person has no password. */
export async function passwordHashOf(t: TenantDb, userId: string): Promise<string | null> {
  return (await credentialOf(t, userId))?.password ?? null;
}

/**
 * An admin gives someone a temporary password: a new person who has no Google sign-in yet, or someone who forgot
 * theirs. The person is signed out everywhere and must choose their own password at next sign-in.
 */
export async function setTemporaryPassword(t: TenantDb, actorId: string, userId: string, hash: string) {
  if (userId === actorId) throw invalid('To change your own password, use “Change password” in your account menu');
  const [u] = await t.select(users, eq(users.id, userId)).limit(1);
  if (!u) throw notFound('User not found');
  if (u.status === 'deactivated') throw conflict('This user is switched off. Switch them back on first.');
  await requireSuperAdminFor(t, actorId, { targetId: userId });
  await t.transaction(async (tx) => {
    await storeHash(tx, userId, hash);
    await tx.update(users, { mustChangePassword: true, updatedAt: new Date() }, eq(users.id, userId));
    await tx.delete(authSessions, eq(authSessions.userId, userId));
    await writeAudit(tx, { actorType: 'user', actorId, action: 'user.password_reset', objectType: 'user', recordId: userId, details: { email: u.email } });
  });
}

/**
 * The signed-in person sets their own password (the caller has already checked the current one, if any).
 * Their other sessions are signed out; the one they are using (keepSessionToken) stays.
 */
export async function setOwnPassword(t: TenantDb, userId: string, hash: string, keepSessionToken?: string) {
  await t.transaction(async (tx) => {
    await storeHash(tx, userId, hash);
    await tx.update(users, { mustChangePassword: false, updatedAt: new Date() }, eq(users.id, userId));
    await tx.delete(authSessions, keepSessionToken ? (and(eq(authSessions.userId, userId), ne(authSessions.token, keepSessionToken)) as SQL) : eq(authSessions.userId, userId));
    await writeAudit(tx, { actorType: 'user', actorId: userId, action: 'user.password_change', objectType: 'user', recordId: userId });
  });
}

export type FirstAdminResult =
  | { action: 'not_needed' }
  | { action: 'issued'; email: string; password: string }
  | { action: 'recently_issued'; email: string; issuedAt: Date }
  | { action: 'in_use'; email: string }
  | { action: 'problem'; message: string };

/** How long a first-admin temporary password stays put before a restart of the API issues a fresh one. */
export const FIRST_ADMIN_REISSUE_MS = 55 * 60 * 1000;

/** The first admins, as named by Sales Office on 2 Dec 2026. FIRST_ADMIN_EMAIL (comma-separated) replaces this list. */
export const DEFAULT_FIRST_ADMINS = ['shrayansh.sood@suraasa.com', 'manish@suraasa.com'];

/**
 * First-admin setup (the "bootstrap"). A brand-new database has admins added by the setup script but nobody has a
 * password, and Google sign-in may not be set up, so nobody could get in. When the API starts and NO ONE has chosen
 * their own password yet, each first admin gets a temporary password, which the API prints in its log
 * (Vercel → api project → Logs). They sign in with it and must choose their own password straight away.
 *
 * - Who: `emails` (the FIRST_ADMIN_EMAIL setting, comma-separated) if given, otherwise DEFAULT_FIRST_ADMINS.
 *   Each is made a Super Admin; an address that is not a user yet is added in the organisation that allows its domain.
 * - Once anyone has chosen their own password, this never does anything again (they can then give others a
 *   password from the users page). A first admin who has already signed in with theirs is left alone.
 * - Until then, a restart more than 55 minutes after the last one issues a fresh password (logs are kept only for
 *   a while), and the earlier one stops working. Within 55 minutes the earlier one is kept, so two copies of the
 *   API starting together do not undo each other. A lock makes the whole check run one copy at a time.
 */
export async function ensureFirstAdmins(
  db: Db,
  opts: { emails?: string[]; hash: (password: string) => Promise<string>; now?: Date },
): Promise<FirstAdminResult[]> {
  const now = opts.now ?? new Date();
  const emails = [...new Set((opts.emails?.length ? opts.emails : DEFAULT_FIRST_ADMINS).map((e) => e.trim().toLowerCase()).filter(Boolean))];
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(8675310)`);
    // Has anyone already chosen their own password? Then setup is over for good.
    const done = await tx
      .select({ id: users.id })
      .from(authAccounts)
      .innerJoin(users, eq(users.id, authAccounts.userId))
      .where(and(eq(authAccounts.providerId, CREDENTIAL), isNotNull(authAccounts.password), eq(users.mustChangePassword, false)))
      .limit(1);
    if (done.length) return [{ action: 'not_needed' } as const];

    const results: FirstAdminResult[] = [];
    for (const email of emails) {
      const target = await firstAdmin(tx as unknown as Db, email);
      if ('message' in target) { results.push({ action: 'problem', message: target.message }); continue; }
      const t = new TenantDb(tx as unknown as Db, target.orgId);
      const existing = await credentialOf(t, target.id);
      if (existing?.password) {
        // They already signed in with it and are choosing their own password: leave it alone.
        const [u] = await t.select(users, eq(users.id, target.id)).limit(1);
        if (u?.lastLoginAt && u.lastLoginAt >= existing.updatedAt) { results.push({ action: 'in_use', email: target.email }); continue; }
        if (now.getTime() - existing.updatedAt.getTime() < FIRST_ADMIN_REISSUE_MS) {
          results.push({ action: 'recently_issued', email: target.email, issuedAt: existing.updatedAt });
          continue;
        }
      }
      const password = temporaryPassword();
      await storeHash(t, target.id, await opts.hash(password));
      await t.update(users, { mustChangePassword: true, updatedAt: now }, eq(users.id, target.id));
      await writeAudit(t, { actorType: 'system', action: 'user.first_admin_password', objectType: 'user', recordId: target.id, details: { email: target.email } });
      results.push({ action: 'issued', email: target.email, password });
    }
    return results;
  });
}

const SUPER_ADMIN = 'Super Admin';

/** Finds (or adds) the user for a first-admin address and makes sure they are a Super Admin. */
async function firstAdmin(db: Db, email: string): Promise<{ id: string; orgId: string; email: string } | { message: string }> {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { message: `First admin "${email}" is not an email address` };
  const domain = email.split('@')[1];
  const orgs = await db.select({ id: organizations.id }).from(organizations).where(sql`${organizations.allowedEmailDomains} @> ${JSON.stringify([domain])}::jsonb`);
  if (orgs.length !== 1) return { message: `First admin ${email} must end in an allowed domain` };
  const t = new TenantDb(db, orgs[0].id);
  const [sa] = await t.select(roles, eq(roles.name, SUPER_ADMIN)).limit(1);
  if (!sa) return { message: 'There is no Super Admin role to give the first admin' };
  const [u] = await t.select(users, eq(users.email, email)).limit(1);
  if (u) {
    if (u.status === 'deactivated') return { message: `First admin ${email} is switched off in the CRM` };
    const [ur] = await t.select(userRoles, eq(userRoles.userId, u.id)).limit(1);
    if (ur?.roleId !== sa.id) {
      if (ur) await t.update(userRoles, { roleId: sa.id }, eq(userRoles.userId, u.id));
      else await t.insert(userRoles, { userId: u.id, roleId: sa.id });
      await writeAudit(t, { actorType: 'system', action: 'user.update', objectType: 'user', recordId: u.id, details: { role: SUPER_ADMIN, via: 'first admin' } });
    }
    return { id: u.id, orgId: u.orgId, email: u.email };
  }
  const id = newId();
  const name = email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  await t.insert(users, { id, email, name, status: 'invited' });
  await t.insert(userRoles, { userId: id, roleId: sa.id });
  await writeAudit(t, { actorType: 'system', action: 'user.invite', objectType: 'user', recordId: id, details: { email, role: SUPER_ADMIN, via: 'first admin' } });
  return { id, orgId: orgs[0].id, email };
}
