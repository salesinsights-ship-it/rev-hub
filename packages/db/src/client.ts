import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

export type Db = ReturnType<typeof createDb>['db'];
export interface PoolStats { total: number; idle: number; waiting: number }
export interface DbPoolLike { totalCount: number; idleCount: number; waitingCount: number }

/**
 * One pool per process. Times are stored as timestamptz and come back as JS Dates (UTC inside).
 * PG_POOL_MAX caps the connections each process opens (default 10). On Vercel, where many copies of the API can run
 * at once, keep it small (for example 5) and use the database's pooled address (docs/vercel.md).
 */
export function createDb(url: string, max = Number(process.env.PG_POOL_MAX) || 10) {
  const pool = new Pool({
    connectionString: url,
    max,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS) || 5_000,
  });
  // A connection the database closes while idle (Neon does this when it suspends or restarts compute) is reported
  // here. The pool drops it and opens a fresh one on the next query; without a listener Node treats it as an
  // unhandled error and the whole API process stops (audit 2026-12-12).
  pool.on('error', (err) => console.error(`[db] an idle database connection was closed and will be replaced: ${err.message}`));
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export function poolStats(pool: DbPoolLike): PoolStats {
  return { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount };
}
