import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { attachDatabasePool } from '@vercel/functions';
import express from 'express';
import { createDb } from '@crm/db';
import { AppModule } from './app.module';
import { createAuth } from './auth';
import { loadConfig } from './config';
import { DevMailer } from './email/mailer';

/** EMAIL_DEV_MAILER=1 on a development computer: emails are logged, not sent (refused in production). */
function devMailer() {
  if (process.env.EMAIL_DEV_MAILER !== '1') return {};
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL) throw new Error('EMAIL_DEV_MAILER is for development computers only');
  console.warn('EMAIL_DEV_MAILER=1: emails are written to the log, not sent.');
  return { mailer: new DevMailer() };
}
import { issueFirstAdminPasswords } from './first-admin';
import { installHooksParser } from './integrations/hooks.controller';
import { IntegrationRunner } from './integrations/runner';
import { betterAuthHasher } from './passwords';
import type { SessionReader } from './tokens';
import { stampClientIp } from './client-ip';

async function main() {
  const cfg = loadConfig();
  const { db, pool } = createDb(cfg.databaseUrl);
  // On Vercel this closes idle database connections before a paused copy of the API is shut down; elsewhere it does nothing.
  attachDatabasePool(pool);
  const auth = await createAuth(db, cfg);
  // Loaded with import(), not require(): see the note at the top of auth.ts.
  const { fromNodeHeaders, toNodeHandler } = await import('better-auth/node');

  const sessions: SessionReader = {
    async read(headers) {
      const s = await auth.api.getSession({ headers: fromNodeHeaders(headers) });
      if (!s) return null;
      return { userId: s.user.id, orgId: (s.session as unknown as { orgId: string }).orgId, sessionToken: s.session.token };
    },
  };

  const hasher = await betterAuthHasher();

  // First-admin setup: while nobody has chosen a password yet, the first admins get temporary passwords in this log.
  // Started here but not awaited. On Vercel, listen() must happen promptly or the file is not treated as a server,
  // and code placed after `await app.listen()` never runs there; this step talks to the database, which can take
  // seconds while Neon wakes up.
  void issueFirstAdminPasswords(db, hasher, cfg.firstAdminEmails).catch((e) => console.error('First-admin setup failed:', e));

  // Body parsing is off so Better Auth can read its own request bodies; Nest re-enables JSON for /api.
  const app = await NestFactory.create<NestExpressApplication>(AppModule.create(db, sessions, hasher, { ...devMailer(), pool }), { bodyParser: false });
  const server = app.getHttpAdapter().getInstance();
  // Security headers on every API answer (audit finding). API answers are data, never pages to frame or cache.
  server.disable('x-powered-by');
  server.use((_req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    if (!res.getHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // One client address per request for the sign-in rate limit and login log (client-ip.ts).
  server.use(stampClientIp);
  server.all('/api/auth/*splat', toNodeHandler(auth));
  // CSV imports send the file in the request body (up to 100,000 rows); everything else is small.
  server.use('/api/imports', express.json({ limit: '30mb' }));
  server.use('/api/quality/import-check', express.json({ limit: '30mb' }));
  // Incoming webhooks are checked against the exact bytes sent, so they keep the raw body (up to 1 MB).
  installHooksParser(app);
  app.useBodyParser('json', { limit: '1mb' });
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();
  await (cfg.host ? app.listen(cfg.port, cfg.host) : app.listen(cfg.port));
  console.log(`API listening on :${cfg.port}`);
  // Off Vercel (Windows copy, own server) a timer replaces Vercel Cron for integration retries.
  if (!process.env.VERCEL) {
    const runner = app.get(IntegrationRunner);
    setInterval(() => { void runner.runIfNeeded().catch((e) => console.error('Integration pass failed:', e)); }, 30_000).unref();
  }
  if (!cfg.googleClientId) console.warn('Google sign-in is not set up yet (GOOGLE_CLIENT_ID is empty). Email and password sign-in works; see docs/password-sign-in.md and docs/google-sign-in.md.');
}

main().catch((e) => { console.error(e); process.exit(1); });
