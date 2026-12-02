// Email-and-password sign-in (added alongside Google sign-in). Better Auth checks the password at sign-in;
// this file covers what Better Auth does not do for us:
//  - an admin gives someone a temporary password (new person, or a forgotten password), shown once;
//  - the person replaces it with their own before they can use the CRM;
//  - the very first admin gets a temporary password when nobody has one yet (see ensureFirstAdmin).
// Hashing is done by the caller with Better Auth's own hasher, so this package never sees a plain password
// except to check its length. Passwords and hashes are never written to the audit log.
import { randomInt } from 'node:crypto';
import { and, asc, eq, inArray, isNotNull, ne, sql, type SQL } from 'drizzle-orm';
import type { Db } from './client';
import { conflict, invalid, notFound } from './access';
import { newId } from './ids';
import { TenantDb } from './tenant';
import { authAccounts, authSessions, organizations, roles, userRoles, users } from './schema';
import { writeAudit } from './users';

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
  | { action: 'problem'; message: string };

/** How long a first-admin temporary password stays put before a restart of the API issues a fresh one. */
export const FIRST_ADMIN_REISSUE_MS = 15 * 60 * 1000;

/**
 * First-admin setup (the "bootstrap"). A brand-new database has admins added by the setup script but nobody has a
 * password, and Google sign-in may not be set up, so nobody could get in. When the API starts and NO ONE has ever
 * signed in with a password, this gives one Super Admin a temporary password, which the API prints in its log
 * (Vercel → api project → Logs). They sign in with it and must choose their own password straight away.
 *
 * - Which admin: `email` (the FIRST_ADMIN_EMAIL setting) if given, otherwise the first Super Admin by email.
 *   An email that is not a user yet is added as a Super Admin of the organisation that allows its domain.
 * - Once anyone has chosen their own password, this never does anything again. It also leaves the password alone
 *   once the admin has signed in with it (they are then on the "choose your password" screen).
 * - Until then, a restart more than 15 minutes after the last one issues a fresh password (logs are kept only for
 *   a while), and the earlier one stops working. Within 15 minutes the earlier one is kept, so two copies of the
 *   API starting together do not undo each other. A lock makes the whole check run one copy at a time.
 */
export async function ensureFirstAdmin(
  db: Db,
  opts: { email?: string; hash: (password: string) => Promise<string>; now?: Date },
): Promise<FirstAdminResult> {
  const now = opts.now ?? new Date();
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(8675310)`);
    // Has anyone already chosen their own password? Then setup is over for good.
    const done = await tx
      .select({ id: users.id })
      .from(authAccounts)
      .innerJoin(users, eq(users.id, authAccounts.userId))
      .where(and(eq(authAccounts.providerId, CREDENTIAL), isNotNull(authAccounts.password), eq(users.mustChangePassword, false)))
      .limit(1);
    if (done.length) return { action: 'not_needed' } as const;

    const target = await pickFirstAdmin(tx as unknown as Db, opts.email);
    if ('message' in target) return { action: 'problem', message: target.message } as const;
    const t = new TenantDb(tx as unknown as Db, target.orgId);
    const existing = await credentialOf(t, target.id);
    if (existing?.password) {
      // They already signed in with it and are choosing their own password: leave it alone.
      const [u] = await t.select(users, eq(users.id, target.id)).limit(1);
      if (u?.lastLoginAt && u.lastLoginAt >= existing.updatedAt) return { action: 'not_needed' } as const;
      if (now.getTime() - existing.updatedAt.getTime() < FIRST_ADMIN_REISSUE_MS) {
        return { action: 'recently_issued', email: target.email, issuedAt: existing.updatedAt } as const;
      }
    }
    const password = temporaryPassword();
    await storeHash(t, target.id, await opts.hash(password));
    await t.update(users, { mustChangePassword: true, updatedAt: now }, eq(users.id, target.id));
    await writeAudit(t, { actorType: 'system', action: 'user.first_admin_password', objectType: 'user', recordId: target.id, details: { email: target.email } });
    return { action: 'issued', email: target.email, password } as const;
  });
}

const SUPER_ADMIN = 'Super Admin';

async function pickFirstAdmin(db: Db, rawEmail?: string): Promise<{ id: string; orgId: string; email: string } | { message: string }> {
  const email = rawEmail?.trim().toLowerCase();
  if (email) {
    const [u] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (u) {
      if (u.status === 'deactivated') return { message: `FIRST_ADMIN_EMAIL ${email} is switched off in the CRM` };
      return { id: u.id, orgId: u.orgId, email: u.email };
    }
    // Not a user yet: add them as a Super Admin of the organisation that allows this email domain.
    const domain = email.split('@')[1] ?? '';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { message: `FIRST_ADMIN_EMAIL "${email}" is not an email address` };
    const orgs = await db.select({ id: organizations.id }).from(organizations).where(sql`${organizations.allowedEmailDomains} @> ${JSON.stringify([domain])}::jsonb`);
    if (orgs.length !== 1) return { message: `FIRST_ADMIN_EMAIL must end in an allowed domain (it ends in ${domain})` };
    const t = new TenantDb(db, orgs[0].id);
    const [sa] = await t.select(roles, eq(roles.name, SUPER_ADMIN)).limit(1);
    if (!sa) return { message: 'There is no Super Admin role to give the first admin' };
    const id = newId();
    const name = email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    await t.insert(users, { id, email, name, status: 'invited' });
    await t.insert(userRoles, { userId: id, roleId: sa.id });
    await writeAudit(t, { actorType: 'system', action: 'user.invite', objectType: 'user', recordId: id, details: { email, role: SUPER_ADMIN, via: 'FIRST_ADMIN_EMAIL' } });
    return { id, orgId: orgs[0].id, email };
  }
  // Otherwise the first Super Admin (by email) who is not switched off.
  const sas = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, SUPER_ADMIN));
  if (!sas.length) return { message: 'There is no Super Admin in the database' };
  const holders = await db.select({ userId: userRoles.userId }).from(userRoles).where(inArray(userRoles.roleId, sas.map((r) => r.id)));
  if (!holders.length) return { message: 'There is no Super Admin in the database' };
  const [u] = await db
    .select()
    .from(users)
    .where(and(inArray(users.id, holders.map((h) => h.userId)), ne(users.status, 'deactivated')))
    .orderBy(asc(users.email))
    .limit(1);
  if (!u) return { message: 'Every Super Admin is switched off' };
  return { id: u.id, orgId: u.orgId, email: u.email };
}
