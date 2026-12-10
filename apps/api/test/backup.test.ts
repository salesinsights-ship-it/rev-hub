import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { TenantDb, createDb, restoreBackup, schema, type BackupFile, type BackupManifest } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import type { SessionReader } from '../src/tokens';

const ORG = '00000000-0000-7000-8000-000000000001';
const KEY = 'k'.repeat(20) + '-test-backup-key-0123456789';
const noSessions: SessionReader = { async read() { return null; } };

let env: Awaited<ReturnType<typeof freshDatabase>>;
let app: INestApplication;
const api = () => request(app.getHttpServer());
const auth = { authorization: `Bearer ${KEY}` };

/** What the Google script does: the manifest, then every table page by page. */
async function downloadBackup(): Promise<BackupFile> {
  const m = (await api().get('/api/backup/manifest').set(auth).expect(200)).body as BackupManifest;
  const tables: BackupFile['tables'] = {};
  for (const t of m.tables) {
    const rows: Record<string, unknown>[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = (await api().get('/api/backup/rows').query({ table: t.name, offset }).set(auth).expect(200)).body as { rows: Record<string, unknown>[]; next: number | null };
      rows.push(...page.rows);
      offset = page.next;
    }
    tables[t.name] = { rows };
  }
  return { format: m.format, version: m.version, generatedAt: m.generatedAt, migrations: m.migrations, tables };
}

function serverUrl(db: string) {
  const u = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5432/postgres');
  u.pathname = `/${db}`;
  return u.toString();
}
async function adminQuery(q: string) {
  const c = new Client({ connectionString: serverUrl('postgres') });
  await c.connect();
  try { await c.query(q); } finally { await c.end(); }
}

beforeAll(async () => {
  process.env.BACKUP_KEY = KEY;
  env = await freshDatabase();
  const t = new TenantDb(env.db, ORG);
  // 2,500 contacts, so the contacts table needs two pages.
  // The sample-data loader is not part of @crm/db's public exports; load the built file (as audit-perf.test.ts does).
  const { loadSampleData } = (await import(join(__dirname, '../../../packages/db/dist/sample-data.js'))) as { loadSampleData: (t: TenantDb, n: Record<string, number>) => Promise<unknown> };
  await loadSampleData(t, { groups: 3, branches: 20, contacts: 2500, leads: 30, deals: 20 });
  const [admin] = await env.db.select().from(schema.users).limit(1);
  await env.db.insert(schema.authAccounts).values({ id: '00000000-0000-7000-8000-00000000aa01', orgId: ORG, userId: admin.id, accountId: admin.id, providerId: 'credential', password: 'scrypt-hash-must-not-leave' });
  await env.db.insert(schema.authSessions).values({ id: '00000000-0000-7000-8000-00000000aa02', orgId: ORG, userId: admin.id, token: 'session-token-must-not-leave', expiresAt: new Date(Date.now() + 86_400_000) });
  await env.db.insert(schema.loginEvents).values({ orgId: ORG, userId: admin.id, email: admin.email, success: true });
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, noSessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
}, 120_000);
afterAll(async () => { delete process.env.BACKUP_KEY; await app?.close(); await env?.drop(); });

describe('Google Sheet backup export', () => {
  it('answers nothing without the right key', async () => {
    await api().get('/api/backup/manifest').expect(401);
    await api().get('/api/backup/manifest').set({ authorization: 'Bearer wrong' }).expect(401);
    await api().get('/api/backup/rows?table=contacts').set({ authorization: `Bearer ${KEY}x` }).expect(401);
  });

  it('is switched off while BACKUP_KEY is missing or short', async () => {
    process.env.BACKUP_KEY = 'short';
    try {
      await api().get('/api/backup/manifest').set({ authorization: 'Bearer short' }).expect(503);
    } finally { process.env.BACKUP_KEY = KEY; }
  });

  it('lists every table with row counts, leaving out sign-in tables', async () => {
    const m = (await api().get('/api/backup/manifest').set(auth).expect(200)).body as BackupManifest;
    const names = m.tables.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['contacts', 'leads', 'deals', 'users', 'auth_accounts', 'login_events']));
    for (const hidden of ['auth_sessions', 'auth_verifications', 'auth_rate_limits', 'schema_migrations']) expect(names).not.toContain(hidden);
    expect(m.tables.find((t) => t.name === 'contacts')!.rows).toBe(2500);
    expect(m.migrations[0]).toBe('0000_baseline.sql');
  });

  it('pages through big tables and blanks passwords', async () => {
    const first = (await api().get('/api/backup/rows?table=contacts&offset=0').set(auth).expect(200)).body;
    expect(first.rows).toHaveLength(2000);
    expect(first.next).toBe(2000);
    const second = (await api().get('/api/backup/rows?table=contacts&offset=2000').set(auth).expect(200)).body;
    expect(second.rows).toHaveLength(500);
    expect(second.next).toBeNull();
    const accounts = (await api().get('/api/backup/rows?table=auth_accounts').set(auth).expect(200)).body;
    expect(JSON.stringify(accounts)).not.toContain('scrypt-hash-must-not-leave');
    expect(accounts.rows[0]).not.toHaveProperty('password');
  });

  it('refuses unknown or skipped tables and bad offsets', async () => {
    await api().get('/api/backup/rows?table=auth_sessions').set(auth).expect(404);
    await api().get('/api/backup/rows?table=nope').set(auth).expect(404);
    await api().get('/api/backup/rows?table=contacts;drop').set(auth).expect(400);
    await api().get('/api/backup/rows?table=contacts&offset=-1').set(auth).expect(400);
  });

  it('restores into a new empty database with the same rows', async () => {
    const backup = await downloadBackup();
    expect(JSON.stringify(backup)).not.toContain('session-token-must-not-leave');
    const name = `crm_restore_${Date.now()}`;
    await adminQuery(`CREATE DATABASE "${name}" ENCODING 'UTF8' TEMPLATE template0`);
    const url = serverUrl(name);
    try {
      // Through a file, like the real thing (JSON text from Drive).
      const result = await restoreBackup(url, JSON.parse(JSON.stringify(backup)), () => {});
      for (const [t, { rows }] of Object.entries(backup.tables)) expect(result.tables[t], t).toBe(rows.length);
      const { db, pool } = createDb(url);
      try {
        const contacts = await db.select().from(schema.contacts);
        expect(contacts).toHaveLength(2500);
        const original = await env.db.select().from(schema.contacts);
        const byId = new Map(original.map((c) => [c.id, c]));
        for (const c of contacts.slice(0, 50)) expect(c).toEqual(byId.get(c.id));
        expect(await db.select().from(schema.authSessions)).toHaveLength(0);
        const [acc] = await db.select().from(schema.authAccounts);
        expect(acc.password).toBeNull();
        // Numbered tables carry on after the restored numbers.
        await db.insert(schema.loginEvents).values({ orgId: ORG, success: false });
        expect(await db.select().from(schema.loginEvents)).toHaveLength(2);
        // Restoring again into the now-used database is refused and changes nothing.
        await expect(restoreBackup(url, backup, () => {})).rejects.toThrow(/already has data/);
        expect(await db.select().from(schema.contacts)).toHaveLength(2500);
      } finally { await pool.end(); }
    } finally {
      await adminQuery(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
  }, 120_000);

  it('never restores over the live database', async () => {
    const backup = await downloadBackup();
    await expect(restoreBackup(env.url, backup, () => {})).rejects.toThrow(/already has data/);
    await expect(restoreBackup(env.url, { format: 'something-else' }, () => {})).rejects.toThrow(/not a Rev Hub backup/);
  }, 60_000);
});
