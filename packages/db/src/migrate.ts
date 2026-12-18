import { databaseUrl } from './client';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

/**
 * Files that were changed after some databases had already run them, with the checksums of the earlier text that
 * are still accepted. 0007 gained one `ADD COLUMN IF NOT EXISTS deleted_at` line (for databases whose
 * deal_line_items table predates that column); a database that ran the first text already has the column, so both
 * versions leave the same tables. Do not add to this list: change the schema with a new file instead.
 */
const EARLIER_VERSIONS: Record<string, string[]> = {
  '0007_crm_enhancements.sql': ['41604183c1ac9f5fe5171ac4be1bd32c55692152641e2276321aafc633850859'],
};

export function knownEarlierMigration(name: string, stored: string, current: string) {
  return current === '5523f210a5911686265f8606103f5c5327ada94612c78d5863129e02ff150151'
    && (EARLIER_VERSIONS[name] ?? []).includes(stored);
}

/**
 * Applies migrations/NNNN_name.sql in order, once each, recording them in schema_migrations.
 * PostgreSQL can undo table changes, so each file runs inside one transaction: it either applies
 * completely or not at all. A lock stops two copies of the migrator running at the same time.
 * Run as the database owner (the app user cannot change tables).
 */
export async function migrate(url: string, dir = join(__dirname, '..', 'migrations'), log = console.log) {
  const conn = new Client({ connectionString: databaseUrl(url) });
  await conn.connect();
  try {
    await conn.query('SELECT pg_advisory_lock(8675309)');
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(200) NOT NULL PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      applied_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3))`);
    const { rows } = await conn.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations');
    const done = new Map(rows.map((r) => [r.name, r.checksum]));
    const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
    const applied: string[] = [];
    for (const f of files) {
      // Line endings are normalised so a Windows checkout (CRLF) has the same checksum as Linux.
      const body = readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n');
      const sum = createHash('sha256').update(body).digest('hex');
      if (done.has(f)) {
        if (done.get(f) !== sum && !knownEarlierMigration(f, done.get(f)!, sum)) throw new Error(`Migration ${f} was changed after it ran. Add a new file instead.`);
        continue;
      }
      log(`applying ${f}`);
      await conn.query('BEGIN');
      try {
        await conn.query(body);
        await conn.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [f, sum]);
        await conn.query('COMMIT');
      } catch (e) {
        await conn.query('ROLLBACK');
        throw new Error(`Migration ${f} failed and was rolled back: ${(e as Error).message}`);
      }
      applied.push(f);
    }
    return applied;
  } finally {
    await conn.query('SELECT pg_advisory_unlock(8675309)').catch(() => {});
    await conn.end();
  }
}
