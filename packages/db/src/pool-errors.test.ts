import { describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { createDb } from './client';

const URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!URL)('database pool when the server closes an idle connection (audit 2026-12-12)', () => {
  it('keeps the process running and serves the next query on a fresh connection', async () => {
    const { pool } = createDb(URL!, 2);
    const unhandled: unknown[] = [];
    const onUncaught = (e: unknown) => unhandled.push(e);
    process.on('uncaughtException', onUncaught);
    try {
      const c = await pool.connect();
      const pid = (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      c.release(); // now idle in the pool
      // What Neon does when compute suspends or restarts: the server ends the idle session.
      const admin = new Client({ connectionString: URL });
      await admin.connect();
      await admin.query('SELECT pg_terminate_backend($1)', [pid]);
      await admin.end();
      await new Promise((r) => setTimeout(r, 300));
      expect(unhandled).toEqual([]);
      const r = await pool.query('SELECT 1 AS ok');
      expect(r.rows[0].ok).toBe(1);
    } finally {
      process.off('uncaughtException', onUncaught);
      await pool.end();
    }
  });
});
