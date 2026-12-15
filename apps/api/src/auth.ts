import { MAX_PASSWORD, MIN_PASSWORD, checkSignIn, emailOfUser, newId, orgOfUser, rateLimitStore, recordLogin, schema, type Db } from '@crm/db';
import { CLIENT_IP_HEADER } from './client-ip';
import type { Config } from './config';

// Better Auth is loaded with import() rather than require(). Its CommonJS build require()s packages that are
// ES modules only (jose); Node 22+ allows that, but Vercel's function runtime does not, and the API crashed
// at startup there with ERR_REQUIRE_ESM. import() loads Better Auth's ES module build, which works everywhere.
// (tsconfig uses "module": "Node16" so TypeScript keeps import() as written instead of turning it into require().)

/**
 * Sign-in rules (Stage 4 section 6, PRD; email and password added 2026-12-02):
 *  - Google sign-in, or email and password. Passwords are stored only as scrypt hashes (Better Auth's default).
 *    There is no public sign-up and no password reset by email: an admin gives a temporary password from the
 *    users page, and the person must choose their own before using the CRM (see ../../docs/password-sign-in.md).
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
            const { APIError } = await import('better-auth/api');
            throw new APIError('FORBIDDEN', { message: check.reason });
          }
          await recordLogin(db, orgId, { ...meta, success: true });
          return { data: { ...session, orgId } };
        },
      },
    },
  };
}

export async function createAuth(db: Db, cfg: Config, opts: { rateLimit?: boolean } = {}) {
  const [{ betterAuth }, { drizzleAdapter }] = await Promise.all([
    import('better-auth'),
    import('better-auth/adapters/drizzle'),
  ]);
  return betterAuth({
    appName: 'Rev Hub',
    baseURL: cfg.appUrl,
    basePath: '/api/auth',
    secret: cfg.authSecret,
    trustedOrigins: [cfg.appUrl],
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: { user: schema.users, session: schema.authSessions, account: schema.authAccounts, verification: schema.authVerifications },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,         // people are added by an admin, never by signing themselves up
      minPasswordLength: MIN_PASSWORD,
      maxPasswordLength: MAX_PASSWORD,
    },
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
      // Client IP for the sign-in rate limit and the login log: one address, stamped by main.ts (client-ip.ts) on
      // every request, overwriting whatever the caller sent. Better Auth 1.7 ignores an x-forwarded-for holding
      // several addresses and would otherwise put every user in one shared bucket (audit 2026-12-12).
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      useSecureCookies: cfg.appUrl.startsWith('https://'),
    },
    // Better Auth also applies its own stricter built-in limit to sign-in (3 tries per 10 seconds per address).
    // opts.rateLimit = false only in tests, which sign in many times in a row.
    // Counts are kept in the database so every copy of the API shares them (audit finding: they were in memory).
    rateLimit: { enabled: opts.rateLimit ?? true, window: 60, max: 100, customStorage: rateLimitStore(db) },
    databaseHooks: authHooks(db) as never,
  });
}

export type Auth = Awaited<ReturnType<typeof createAuth>>;
