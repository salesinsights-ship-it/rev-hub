import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { checkSignIn, emailOfUser, newId, orgOfUser, recordLogin, schema, type Db } from '@crm/db';
import type { Config } from './config';

/**
 * Sign-in rules (Stage 4 section 6, PRD):
 *  - Google sign-in only; no passwords are stored.
 *  - The email's domain must be one of the org's allowed domains (suraasa.com).
 *  - The person must already be added by an admin. Sign-in never creates users.
 *  - Deactivated people cannot sign in.
 * Every session and linked Google account row carries the user's org id.
 */
export function authHooks(db: Db) {
  return {
    user: {
      create: {
        // Better Auth calls this when a Google account has no matching user. We never self-register.
        before: async () => false as const,
      },
    },
    account: {
      create: {
        before: async (account: { userId: string } & Record<string, unknown>) => {
          const orgId = await orgOfUser(db, account.userId);
          if (!orgId) return false as const;
          return { data: { ...account, orgId } };
        },
      },
    },
    session: {
      create: {
        before: async (session: { userId: string; ipAddress?: string | null; userAgent?: string | null } & Record<string, unknown>) => {
          const orgId = await orgOfUser(db, session.userId);
          if (!orgId) return false as const;
          const email = (await emailOfUser(db, session.userId)) ?? '';
          const check = await checkSignIn(db, email);
          const meta = { userId: session.userId, email, ip: session.ipAddress ?? undefined, userAgent: session.userAgent ?? undefined };
          if (!check.ok) {
            await recordLogin(db, orgId, { ...meta, success: false });
            throw new APIError('FORBIDDEN', { message: check.reason });
          }
          await recordLogin(db, orgId, { ...meta, success: true });
          return { data: { ...session, orgId } };
        },
      },
    },
  };
}

export function createAuth(db: Db, cfg: Config) {
  return betterAuth({
    appName: 'Suraasa CRM',
    baseURL: cfg.appUrl,
    basePath: '/api/auth',
    secret: cfg.authSecret,
    trustedOrigins: [cfg.appUrl],
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: { user: schema.users, session: schema.authSessions, account: schema.authAccounts, verification: schema.authVerifications },
    }),
    emailAndPassword: { enabled: false },
    socialProviders: cfg.googleClientId && cfg.googleClientSecret
      ? { google: { clientId: cfg.googleClientId, clientSecret: cfg.googleClientSecret, hd: cfg.googleHostedDomain, prompt: 'select_account' } }
      : {},
    account: {
      // An admin-added user with the same email is linked to their Google account on first sign-in.
      accountLinking: { enabled: true, trustedProviders: ['google'] },
      additionalFields: { orgId: { type: 'string', required: true, input: false } },
    },
    user: { additionalFields: { orgId: { type: 'string', required: true, input: false } } },
    session: {
      expiresIn: 60 * 60 * 24 * 7,   // 7 days
      updateAge: 60 * 60 * 24,       // refreshed daily while in use
      additionalFields: { orgId: { type: 'string', required: true, input: false } },
    },
    advanced: {
      database: { generateId: () => newId() },
      useSecureCookies: cfg.appUrl.startsWith('https://'),
    },
    rateLimit: { enabled: true, window: 60, max: 100 },
    databaseHooks: authHooks(db) as never,
  });
}

export type Auth = ReturnType<typeof createAuth>;
