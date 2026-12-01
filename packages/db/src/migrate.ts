import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import mysql from 'mysql2/promise';

/**
 * Applies migrations/NNNN_name.sql in order, once each, recording them in schema_migrations.
 * MySQL cannot roll back table changes, so each file is kept small and safe to re-run.
 * Run as the crm_migrator user (the app user cannot change tables).
 */
export async function migrate(url: string, dir = join(__dirname, '..', 'migrations'), log = console.log) {
  const conn = await mysql.createConnection({ uri: url, multipleStatements: true, timezone: 'Z' });
  try {
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(200) NOT NULL PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB`);
    const [rows] = await conn.query('SELECT name, checksum FROM schema_migrations');
    const done = new Map((rows as { name: string; checksum: string }[]).map((r) => [r.name, r.checksum]));
    const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
    const applied: string[] = [];
    for (const f of files) {
      const body = readFileSync(join(dir, f), 'utf8');
      const sum = createHash('sha256').update(body).digest('hex');
      if (done.has(f)) {
        if (done.get(f) !== sum) throw new Error(`Migration ${f} was changed after it ran. Add a new file instead.`);
        continue;
      }
      log(`applying ${f}`);
      await conn.query(body);
      await conn.query('INSERT INTO schema_migrations (name, checksum) VALUES (?, ?)', [f, sum]);
      applied.push(f);
    }
    return applied;
  } finally {
    await conn.end();
  }
}
