import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

export type Db = ReturnType<typeof createDb>['db'];
export interface PoolStats { total: number; idle: number; waiting: number }
export interface DbPoolLike { totalCount: number; idleCount: number; waitingCount: number }

/**
 * Non-loopback connections require a trusted certificate and matching host.
 */
export function databaseUrl(url: string) {
  const target = new URL(url);
  // Vercel CLI sets VERCEL during the GitHub build against a loopback PostgreSQL service.
  const local = !process.env.VERCEL || process.env.GITHUB_ACTIONS === 'true';
  if (local && !target.searchParams.has('host') && ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) return url;
  target.searchParams.delete('ssl');
  target.searchParams.set('sslmode', 'verify-full');
  return target.toString();
}

// Track the driver side of the pool. pg_stat_ssl describes only the final hop behind a proxy.
export function clientTls(db: Db) { return db.$client?.verifiedTls ?? null; }

/**
 * One pool per process. Times are stored as timestamptz and come back as JS Dates (UTC inside).
 * PG_POOL_MAX caps the connections each process opens (default 10). On Vercel, where many copies of the API can run
 * at once, keep it small (for example 5) and use the database's pooled address (docs/vercel.md).
 */
export function createDb(url: string, max = Number(process.env.PG_POOL_MAX) || (process.env.VERCEL ? 5 : 10)) {
  const pool = Object.assign(new Pool({
    connectionString: databaseUrl(url),
    max,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS) || 5_000,
  }), { verifiedTls: null as boolean | null });
  const db = drizzle(pool, { schema });
  pool.on('connect', client => {
    const socket = (client as unknown as { connection?: { stream?: import('node:tls').TLSSocket } }).connection?.stream;
    pool.verifiedTls = !socket ? null : socket.encrypted ? (socket.authorized ? true : null) : false;
  });
  pool.on('error', () => console.error('Idle database connection failed'));
  return { db, pool };
}

export function poolStats(pool: DbPoolLike): PoolStats {
  return { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount };
}
