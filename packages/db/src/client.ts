import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import * as schema from './schema';

export type Db = ReturnType<typeof createDb>['db'];

/** One pool per process. Times are stored and read as UTC. */
export function createDb(url: string) {
  const pool = mysql.createPool({ uri: url, timezone: 'Z', connectionLimit: 10, dateStrings: false });
  const db = drizzle(pool, { schema, mode: 'default' });
  return { db, pool };
}
