import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

export type Db = ReturnType<typeof createDb>['db'];

/**
 * One pool per process. Times are stored as timestamptz and come back as JS Dates (UTC inside).
 * PG_POOL_MAX caps the connections each process opens (default 10). On Vercel, where many copies of the API can run
 * at once, keep it small (for example 5) and use the database's pooled address (docs/vercel.md).
 */
export function createDb(url: string, max = Number(process.env.PG_POOL_MAX) || 10) {
  const pool = new Pool({ connectionString: url, max, idleTimeoutMillis: 10_000 });
  const db = drizzle(pool, { schema });
  return { db, pool };
}
