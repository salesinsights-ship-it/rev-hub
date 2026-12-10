import { Controller, Get, HttpException, Inject, Optional } from '@nestjs/common';
import { getDatabaseHygieneReport, poolStats, type Db, type DbPoolLike, type TenantDb } from '@crm/db';
import { Roles, Tenant } from './session.guard';
import { DB, DB_POOL } from './tokens';

const MIN_KEY_LEN = 32;
const PER_MIN = 20;
const calls = new Map<string, number[]>();

function rateLimited(orgId: string, now = Date.now()): boolean {
  const hits = (calls.get(orgId) ?? []).filter((t) => now - t < 60_000);
  if (hits.length >= PER_MIN) return true;
  hits.push(now);
  calls.set(orgId, hits);
  if (calls.size > 1000) calls.clear();
  return false;
}

/**
 * Admin-only database health, migration parity, org-scoped integrity checks, backup readiness,
 * and masked operational error logs. Strictly read-only; exposes no credentials or connection strings.
 */
@Controller('hygiene')
export class HygieneController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Optional() @Inject(DB_POOL) private readonly pool: DbPoolLike | null,
  ) {}

  @Roles('Super Admin', 'Org Admin')
  @Get()
  async report(@Tenant() t: TenantDb) {
    if (rateLimited(t.orgId)) {
      throw new HttpException({ statusCode: 429, message: 'Health refresh limit reached. Try again in a few seconds.' }, 429);
    }
    const backupKey = process.env.BACKUP_KEY ?? '';
    const encKey = process.env.INTEGRATIONS_ENCRYPTION_KEY ?? '';
    const host = (process.env.HOST ?? '').toLowerCase();
    const deploymentTarget: 'vercel' | 'local' | 'server' = process.env.VERCEL
      ? 'vercel'
      : host === '' || host === '127.0.0.1' || host === 'localhost'
        ? 'local'
        : 'server';

    return getDatabaseHygieneReport(t, this.db, {
      backupConfigured: backupKey.length >= MIN_KEY_LEN,
      encryptionConfigured: encKey.length >= MIN_KEY_LEN,
      cronConfigured: Boolean(process.env.CRON_SECRET),
      deploymentTarget,
      pool: this.pool ? poolStats(this.pool) : null,
    });
  }
}
