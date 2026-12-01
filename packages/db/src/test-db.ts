// Test helper: a throwaway database migrated from scratch on a local PostgreSQL.
import { Client } from 'pg';
import { createDb } from './client';
import { migrate } from './migrate';

/** TEST_DATABASE_URL points at the server (any database on it, usually postgres); tests make their own. */
function serverUrl(dbName: string) {
  const u = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5432/postgres');
  u.pathname = `/${dbName}`;
  return u.toString();
}

export async function freshDatabase() {
  const name = `crm_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = new Client({ connectionString: serverUrl('postgres') });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}" ENCODING 'UTF8' TEMPLATE template0`);
  await admin.end();
  const url = serverUrl(name);
  await migrate(url, undefined, () => {});
  const { db, pool } = createDb(url);
  return {
    url, db, pool,
    async drop() {
      await pool.end();
      const c = new Client({ connectionString: serverUrl('postgres') });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await c.end();
    },
  };
}
