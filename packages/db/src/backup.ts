import { databaseUrl } from './client';
// Nightly backup to Google Drive and a Google Sheet (docs/google-sheet-backup.md).
//
// The Google Apps Script in ops/backup/google-sheet asks the API for the list of tables (backupManifest), then
// reads every table in pages (backupRows) and saves the whole copy as one file in Drive. restoreBackup puts such
// a file back into an empty database.
//
// What is left out, so the copy in Google Drive holds no sign-in material:
//   - whole tables that only hold sign-in sessions, one-time codes and rate-limit counters;
//   - password hashes, Google sign-in tokens, API key hashes and integration secrets (the columns below).
// After a restore, people sign in again with temporary passwords (first admins, then "Set password"), API keys are
// marked revoked and integration secrets have to be typed in again.
import { createHash, randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { sql } from 'drizzle-orm';
import type { Db } from './client';
import { migrate } from './migrate';

export const BACKUP_FORMAT = 'rev-hub-backup';
export const BACKUP_VERSION = 1;

/** Tables never copied: sign-in sessions, one-time codes, rate-limit counters, and the migration list (sent separately). */
export const BACKUP_SKIPPED_TABLES = ['auth_sessions', 'auth_verifications', 'auth_rate_limits', 'schema_migrations'] as const;

/** Columns blanked in the copy: anything that would let someone sign in or call another service. */
export const BACKUP_BLANKED_COLUMNS: Record<string, string[]> = {
  auth_accounts: ['password', 'access_token', 'refresh_token', 'id_token'],
  api_keys: ['key_hash'],
  custom_integrations: ['secrets_sealed'],
  email_accounts: ['secret_sealed'],
  integrations: ['secret_encrypted'],
};

/** Each page of rows stays well under Vercel's 4.5 MB answer limit. */
export const BACKUP_PAGE_BYTES = 3_000_000;
const PAGE_ROWS = 2000;

export interface BackupTableInfo { name: string; rows: number; primaryKey: string[]; blanked: string[] }
export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  version: number;
  generatedAt: string;
  migrations: string[];
  tables: BackupTableInfo[];
  skippedTables: string[];
}
export interface BackupPage { table: string; offset: number; rows: Record<string, unknown>[]; next: number | null }
/** The file the Google script saves in Drive. */
export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: number;
  generatedAt: string;
  migrations: string[];
  skippedTables?: string[];
  blankedColumns?: Record<string, string[]>;
  tables: Record<string, { rows: Record<string, unknown>[] }>;
}

async function rowsOf<T>(db: Db, q: ReturnType<typeof sql>): Promise<T[]> {
  const r = await db.execute(q);
  return r.rows as T[];
}

/** Every table in the public schema with its primary key columns, except the skipped ones. */
async function tables(db: Db): Promise<{ name: string; primaryKey: string[] }[]> {
  const list = await rowsOf<{ name: string; pk: string[] | null }>(db, sql`
    SELECT c.relname AS name,
           (SELECT array_agg(a.attname::text ORDER BY k.ord)
              FROM pg_constraint p
              CROSS JOIN LATERAL unnest(p.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = p.conrelid AND a.attnum = k.attnum
             WHERE p.conrelid = c.oid AND p.contype = 'p') AS pk
      FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
     ORDER BY c.relname`);
  const skipped = new Set<string>(BACKUP_SKIPPED_TABLES);
  return list.filter((t) => !skipped.has(t.name)).map((t) => ({ name: t.name, primaryKey: t.pk ?? [] }));
}

export async function backupManifest(db: Db, now = new Date()): Promise<BackupManifest> {
  const list = await tables(db);
  // One statement gives every count the same snapshot without a round trip per table.
  const totals = list.length ? await rowsOf<{ name: string; n: string }>(db, sql.join(
    list.map(t => sql`SELECT ${t.name}::text AS name, count(*)::text AS n FROM ${sql.identifier(t.name)}`),
    sql` UNION ALL `,
  )) : [];
  const byName = new Map(totals.map(t => [t.name, Number(t.n)]));
  const out: BackupTableInfo[] = list.map(t => ({
    ...t, rows: byName.get(t.name)!, blanked: BACKUP_BLANKED_COLUMNS[t.name] ?? [],
  }));
  const migrations = (await rowsOf<{ name: string }>(db, sql`SELECT name FROM schema_migrations ORDER BY name`)).map((m) => m.name);
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, generatedAt: now.toISOString(), migrations, tables: out, skippedTables: [...BACKUP_SKIPPED_TABLES] };
}

export class UnknownBackupTable extends Error {}

/**
 * One page of a table, in primary-key order, starting at `offset`. A page holds up to 2,000 rows and stops early
 * once it reaches about 3 MB; `next` is where the following page starts, or null at the end.
 */
export async function backupRows(db: Db, table: string, offset: number, maxBytes = BACKUP_PAGE_BYTES): Promise<BackupPage> {
  const t = (await tables(db)).find((x) => x.name === table);
  if (!t) throw new UnknownBackupTable(`No table called ${table} can be backed up`);
  const start = Math.max(0, Math.floor(offset) || 0);
  const blanked = BACKUP_BLANKED_COLUMNS[t.name] ?? [];
  const order = t.primaryKey.length ? sql.join(t.primaryKey.map((c) => sql.identifier(c)), sql`, `) : sql`ctid`;
  // Blanked columns are removed inside the database, so they never reach the API's memory or the answer.
  const value = blanked.length
    ? sql`to_jsonb(x) - ${sql.raw(`ARRAY[${blanked.map((c) => `'${c.replace(/'/g, "''")}'`).join(',')}]::text[]`)}`
    : sql`to_jsonb(x)`;
  const got = await rowsOf<{ r: Record<string, unknown> }>(db, sql`
    SELECT ${value} AS r FROM ${sql.identifier(t.name)} AS x ORDER BY ${order} OFFSET ${start} LIMIT ${PAGE_ROWS + 1}`);
  const rows: Record<string, unknown>[] = [];
  let bytes = 0;
  for (const g of got.slice(0, PAGE_ROWS)) {
    const size = Buffer.byteLength(JSON.stringify(g.r));
    if (rows.length > 0 && bytes + size > maxBytes) break;
    rows.push(g.r);
    bytes += size;
  }
  const more = rows.length < got.length;
  return { table: t.name, offset: start, rows, next: more ? start + rows.length : null };
}

// ---------------------------------------------------------------------------------------------------------------
// Live sync to the REVHUB Google Sheet (docs/google-sheet-sync.md)
//
// The Sheet's script asks every minute for the rows changed since its last cursor and writes them over the same row
// (matched on the record id), so nothing is duplicated. The database stays the source of truth: if Google or the
// script is down, the cursor simply does not move and the next run picks up everything it missed.

/** Tables the Sheet may follow live. Each has an `id` primary key and an `updated_at` kept current by a trigger. */
export const SYNC_TABLES = ['contacts', 'school_branches', 'school_groups', 'leads', 'deals', 'activities', 'users', 'products', 'pipelines'] as const;
export const SYNC_PAGE_ROWS = 1000;

export interface SyncCursor { since: string; after: string }
export interface SyncPage {
  table: string;
  serverTime: string;
  rows: Record<string, unknown>[];
  /** Where the next page starts, or null when nothing more has changed. */
  next: SyncCursor | null;
  /** Cursor to store once every page is written: the newest change seen (or the one given, if nothing changed). */
  cursor: SyncCursor;
}
export class SyncNotAllowed extends Error {}

/** Newest change per followed table, so an idle minute costs the Sheet one small request instead of one per table. */
export async function syncSummary(db: Db, now = new Date()): Promise<{ serverTime: string; tables: Record<string, string | null> }> {
  const parts = SYNC_TABLES.map((t) => sql`SELECT ${t}::text AS t, to_char(max(updated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS u FROM ${sql.identifier(t)}`);
  const got = await rowsOf<{ t: string; u: string | null }>(db, sql.join(parts, sql` UNION ALL `));
  return { serverTime: now.toISOString(), tables: Object.fromEntries(got.map((g) => [g.t, g.u])) };
}

/**
 * Rows of `table` changed after the cursor, oldest change first, ordered by (updated_at, id) so a page boundary
 * never skips or repeats a row. Soft-deleted rows are included with deleted_at filled in.
 */
export async function syncChanges(db: Db, table: string, cursor: SyncCursor, now = new Date(), maxBytes = BACKUP_PAGE_BYTES): Promise<SyncPage> {
  if (!(SYNC_TABLES as readonly string[]).includes(table)) throw new SyncNotAllowed(`${table} is not followed by the Sheet sync`);
  const since = new Date(cursor.since);
  if (Number.isNaN(since.getTime())) throw new SyncNotAllowed('since must be a date and time');
  const after = String(cursor.after ?? '');
  const blanked = BACKUP_BLANKED_COLUMNS[table] ?? [];
  const value = blanked.length
    ? sql`to_jsonb(x) - ${sql.raw(`ARRAY[${blanked.map((c) => `'${c.replace(/'/g, "''")}'`).join(',')}]::text[]`)}`
    : sql`to_jsonb(x)`;
  const t = sql.identifier(table);
  const got = await rowsOf<{ r: Record<string, unknown>; u: string; id: string }>(db, sql`
    SELECT ${value} AS r, to_char(x.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS u, x.id::text AS id
      FROM ${t} AS x
     WHERE x.updated_at > ${since.toISOString()}::timestamptz
        OR (x.updated_at = ${since.toISOString()}::timestamptz AND x.id::text > ${after})
     ORDER BY x.updated_at, x.id::text
     LIMIT ${SYNC_PAGE_ROWS + 1}`);
  const rows: Record<string, unknown>[] = [];
  let bytes = 0;
  let last: SyncCursor | null = null;
  for (const g of got.slice(0, SYNC_PAGE_ROWS)) {
    const size = Buffer.byteLength(JSON.stringify(g.r));
    if (rows.length > 0 && bytes + size > maxBytes) break;
    rows.push(g.r);
    bytes += size;
    last = { since: g.u, after: g.id };
  }
  const more = rows.length < got.length;
  const position = last ?? { since: since.toISOString(), after };
  return { table, serverTime: now.toISOString(), rows, next: more ? position : null, cursor: position };
}

// ---------------------------------------------------------------------------------------------------------------
// Restore

export interface RestoreResult { tables: Record<string, number>; migrations: string[] }

/** Tables that hold real work. A restore refuses a database where any of them has rows, so it can never overwrite live data. */
const WORK_TABLES = ['contacts', 'leads', 'deals', 'school_branches', 'school_groups', 'activities', 'login_events', 'auth_sessions'];

export function checkBackupFile(b: unknown): asserts b is BackupFile {
  const f = b as Partial<BackupFile> | null;
  if (!f || f.format !== BACKUP_FORMAT) throw new Error('This file is not a Rev Hub backup');
  if (f.version !== BACKUP_VERSION) throw new Error(`This backup has format version ${String(f.version)}; this copy of the code reads version ${BACKUP_VERSION}`);
  if (!f.tables || typeof f.tables !== 'object' || !Array.isArray(f.migrations)) throw new Error('This backup file is incomplete');
}

/**
 * Puts a backup into an EMPTY database: creates the tables, checks that nobody has used the database yet, then
 * loads every table in one transaction (all or nothing). Run it with the database's direct (unpooled) address.
 */
export async function restoreBackup(url: string, backup: unknown, log: (m: string) => void = console.log): Promise<RestoreResult> {
  checkBackupFile(backup);
  if (!backup.migrations.length || !backup.tables.organizations?.rows?.length ||
      Object.values(backup.tables).some(t => !Array.isArray(t?.rows))) throw new Error('Incomplete export. Check table data before restoring.');
  await refuseIfUsed(url, true); // before migrating, so a wrong address changes nothing at all
  const applied = await migrate(url, undefined, log);
  const conn = new Client({ connectionString: databaseUrl(url) });
  await conn.connect();
  try {
    const known = (await conn.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name')).rows.map((r) => r.name);
    if (known.some((name, i) => i < backup.migrations.length && backup.migrations[i] !== name)) {
      throw new Error('Backup migration list is incomplete or out of order.');
    }
    const newer = backup.migrations.filter((m) => !known.includes(m));
    if (newer.length) throw new Error(`This backup was made by a newer version of Rev Hub (${newer.join(', ')}). Restore it with that version of the code.`);

    await refuseIfUsed(url);

    const targetTables = (await conn.query<{ name: string }>(`
      SELECT relname AS name FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND NOT relispartition AND relname <> 'schema_migrations'`)).rows.map((r) => r.name);
    const skipped = new Set<string>(BACKUP_SKIPPED_TABLES);
    if (Object.keys(backup.tables).some(t => skipped.has(t))) throw new Error('Export includes excluded tables.');
    if (known.length === backup.migrations.length && targetTables.some(t => !skipped.has(t) && !Object.hasOwn(backup.tables, t))) {
      throw new Error('Incomplete export. A required table is missing.');
    }
    const missing = Object.keys(backup.tables).filter((t) => !targetTables.includes(t));
    if (missing.length) throw new Error(`The backup has tables this database does not: ${missing.join(', ')}`);

    // Parents before children, from the database's own foreign keys.
    const fks = (await conn.query<{ child: string; parent: string }>(`
      SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent
        FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace`)).rows;
    const order = parentsFirst(targetTables, fks);

    const columns = new Map<string, { name: string; identity: boolean }[]>();
    for (const r of (await conn.query<{ t: string; c: string; ident: string; gen: string }>(`
      SELECT table_name AS t, column_name AS c, is_identity AS ident, is_generated AS gen
        FROM information_schema.columns WHERE table_schema = 'public' ORDER BY ordinal_position`)).rows) {
      if (r.gen !== 'NEVER') continue;
      if (!columns.has(r.t)) columns.set(r.t, []);
      columns.get(r.t)!.push({ name: r.c, identity: r.ident === 'YES' });
    }

    const counts: Record<string, number> = {};
    await conn.query('BEGIN');
    try {
      // The empty database still has the starting rows the migrations add (the organisation, roles, pipelines...).
      // The backup has its own copy of those, so they are replaced.
      await conn.query(`TRUNCATE ${targetTables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
      for (const t of order) {
        const rows = fixBlanked(t, backup.tables[t]?.rows ?? []);
        const cols = columns.get(t) ?? [];
        const list = cols.map((c) => `"${c.name}"`).join(', ');
        for (let i = 0; i < rows.length; i += 1000) {
          await conn.query(
            `INSERT INTO "${t}" (${list}) OVERRIDING SYSTEM VALUE SELECT ${list} FROM jsonb_populate_recordset(NULL::"${t}", $1::jsonb)`,
            [JSON.stringify(rows.slice(i, i + 1000))],
          );
        }
        // Numbered columns carry on after the highest restored number.
        for (const c of cols.filter((x) => x.identity)) {
          await conn.query(`SELECT setval(pg_get_serial_sequence($1, $2), COALESCE((SELECT max("${c.name}") FROM "${t}"), 0) + 1, false)`, [`"${t}"`, c.name]);
        }
        counts[t] = rows.length;
        if (rows.length) log(`restored ${t}: ${rows.length}`);
      }
      const actual = await conn.query(order.map((t, i) => `SELECT $${i + 1}::text AS name, count(*)::int AS n FROM "${t}"`).join(' UNION ALL '), order);
      if (actual.rows.some(r => counts[r.name] !== r.n)) throw new Error('Restored table counts differ from the export.');
      await conn.query('COMMIT');
    } catch (e) {
      await conn.query('ROLLBACK');
      throw new Error(`Restore failed and nothing was changed: ${(e as Error).message}`);
    }
    return { tables: counts, migrations: applied };
  } finally {
    await conn.end();
  }
}

/** Throws if any table holding real work exists and has rows. */
async function refuseIfUsed(url: string, requireNew = false) {
  const conn = new Client({ connectionString: databaseUrl(url) });
  await conn.connect();
  try {
    if (requireNew) {
      const existing = await conn.query("SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p','f') LIMIT 1");
      if (existing.rowCount) throw new Error('The target already has data or tables. Restore only into a brand-new empty database.');
      return;
    }
    for (const t of WORK_TABLES) {
      const exists = (await conn.query<{ r: string | null }>('SELECT to_regclass($1)::text AS r', [`public.${t}`])).rows[0].r;
      if (!exists) continue; // brand-new database: no tables yet
      const { rows } = await conn.query<{ n: string }>(`SELECT count(*)::text AS n FROM "${t}"`);
      if (Number(rows[0].n) > 0) {
        throw new Error(`The target database already has data (${t} is not empty). Restore only into a new, empty database.`);
      }
    }
  } finally {
    await conn.end();
  }
}

/** API keys come back without their hash (it was left out of the backup), so they are marked revoked with an unusable hash. */
function fixBlanked(table: string, rows: Record<string, unknown>[]) {
  if (table !== 'api_keys') return rows;
  const now = new Date().toISOString();
  return rows.map((r) => (r.key_hash ? r : { ...r, key_hash: createHash('sha256').update(randomBytes(32)).digest('hex'), revoked_at: r.revoked_at ?? now }));
}

function parentsFirst(all: string[], fks: { child: string; parent: string }[]): string[] {
  const strip = (s: string) => s.replace(/^"|"$/g, '');
  const parents = new Map<string, Set<string>>(all.map((t) => [t, new Set<string>()]));
  for (const f of fks) {
    const c = strip(f.child), p = strip(f.parent);
    if (c !== p && parents.has(c) && parents.has(p)) parents.get(c)!.add(p);
  }
  const done: string[] = [];
  const seen = new Set<string>();
  const visit = (t: string, path: Set<string>) => {
    if (seen.has(t)) return;
    if (path.has(t)) throw new Error(`Tables refer to each other in a loop (${[...path, t].join(' → ')}); restore cannot order them`);
    path.add(t);
    for (const p of [...parents.get(t)!].sort()) visit(p, path);
    path.delete(t);
    seen.add(t);
    done.push(t);
  };
  for (const t of [...all].sort()) visit(t, new Set());
  return done;
}
