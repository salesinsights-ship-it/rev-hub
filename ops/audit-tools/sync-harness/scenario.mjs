// End-to-end check of the REVHUB live sync: real Code.gs + real local Rev Hub API + real Postgres, fake Google.
import { execSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { load } from './harness.mjs';
import { createDb, TenantDb, createRecord, updateRecord, deleteRecord, createTask, updateTask } from '../../../packages/db/dist/index.js';

const BASE = 'http://127.0.0.1:4100';
const KEY = 'local-sync-key-0123456789abcdefghijklmnopqrst';
const DBURL = 'postgres://postgres:pg@127.0.0.1:5432/sheetsync';
const ORG = '00000000-0000-7000-8000-000000000001';
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

const { db, pool } = createDb(DBURL);
const t = new TenantDb(db, ORG);
const admin = (await db.execute(`SELECT u.id, ur.role_id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id ORDER BY (r.name ILIKE '%admin%') DESC LIMIT 1`)).rows[0];
const actor = { userId: admin.id, roleId: admin.role_id };

const g = load({ base: BASE, key: KEY });
const S = g.ctx;
const tab = (n) => g.sheets.get(n);
const header = (n) => tab(n).cells[0];
const rowsWithId = (n, id) => tab(n).cells.filter((r, i) => i > 0 && r && r[0] === id);
const colOf = (n, label) => header(n).indexOf(label);
const dbCount = async (q) => Number((await db.execute(q)).rows[0].n);

// 0. Live sync switched on: rebuilds every tab, makes the trigger, Dashboard and Sync log.
S.Logger = { log: (m) => S.alerts.push(m) }; S.turnOnLiveSyncFromEditor();
check('Turning on live sync rebuilds the tabs and adds the one-minute schedule',
  g.triggers.some((x) => x.getHandlerFunction() === 'liveSync') && tab('Contacts') && tab('Dashboard') && tab('Sync log'), S.alerts.at(-1));
const contactsInDb = await dbCount('SELECT count(*) n FROM contacts');
check('Contacts tab has one row per CRM contact', tab('Contacts').getLastRow() - 1 === contactsInDb, `${tab('Contacts').getLastRow() - 1} rows vs ${contactsInDb} in the database`);
check('Readable headers, ID first, org ID hidden', header('Contacts')[0] === 'ID' && header('Contacts').includes('Lead status') && !header('Contacts').includes('Org ID'));
const anyTime = tab('Contacts').cells[1][colOf('Contacts', 'Created at')];
check('Times shown as India time yyyy-MM-dd HH:mm:ss', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(anyTime), anyTime);
check('Filter covers the data', tab('Contacts').filterInfo()?.nr === tab('Contacts').getLastRow());

// 1. New lead (contact) → appears.
const created = { id: await createRecord(t, actor, 'contact', { firstName: 'Sheet', lastName: 'Sync Test', email: `sheet.sync.${Date.now()}@example.com`, leadStatus: 'New' }) };
let r = S.runSync_('test');
check('1. New CRM contact appears in the Sheet', rowsWithId('Contacts', created.id).length === 1, `sync wrote ${r.total}`);

// 2. Update → same row changes, no new row.
const before = tab('Contacts').getLastRow();
await updateRecord(t, actor, 'contact', created.id, { leadStatus: 'Interested', firstName: 'Sheetty' });
r = S.runSync_('test');
const row = rowsWithId('Contacts', created.id);
check('2. Updated contact changes the same row (no duplicate)', row.length === 1 && row[0][colOf('Contacts', 'Lead status')] === 'Interested' && tab('Contacts').getLastRow() === before,
  `status=${row[0]?.[colOf('Contacts', 'Lead status')]}, rows ${before}→${tab('Contacts').getLastRow()}`);

// 4. Another record type (deal) update.
const deal = (await db.execute('SELECT id FROM deals WHERE deleted_at IS NULL LIMIT 1')).rows[0];
await updateRecord(t, actor, 'deal', deal.id, { name: 'Renamed by sheet sync test' });
S.runSync_('test');
check('4. Deal update reaches the Deals tab', rowsWithId('Deals', deal.id)[0]?.[colOf('Deals', 'Name')] === 'Renamed by sheet sync test');

// 5. Follow-up task: created, then completed.
const task = { id: await createTask(t, actor, { subject: 'Follow up: sheet sync', dueAt: new Date(Date.now() + 86400000).toISOString(), links: [{ objectType: 'contact', recordId: created.id }] }) };
S.runSync_('test');
const taskRow1 = rowsWithId('Tasks & activities', task.id);
await updateTask(t, actor, task.id, { status: 'done' });
S.runSync_('test');
const taskRow2 = rowsWithId('Tasks & activities', task.id);
check('5. Follow-up task appears, then shows done on the same row', taskRow1.length === 1 && taskRow2.length === 1 && taskRow2[0][colOf('Tasks & activities', 'Status')] === 'done');

// 6. Delete → policy: the row stays, "Deleted at" is filled (greyed out); the nightly rebuild keeps it as in the DB.
await deleteRecord(t, actor, 'contact', created.id, { confirmLinked: true });
S.runSync_('test');
const delRow = rowsWithId('Contacts', created.id);
check('6. Deleted contact: same row, Deleted at filled in', delRow.length === 1 && !!delRow[0][colOf('Contacts', 'Deleted at')]);

// 7. Rev Hub unreachable → run fails, cursor holds, nothing lost; back online → catches up.
const cursorBefore = g.props.get('SYNC_CURSORS');
g.setOnline(false);
const offline = { id: await createRecord(t, actor, 'contact', { firstName: 'Made', lastName: 'While Offline', email: `offline.${Date.now()}@example.com` }) };
for (let i = 0; i < 10; i++) S.runSync_('test');
check('7a. While Rev Hub is unreachable the run fails and the position does not move', g.props.get('SYNC_CURSORS') === cursorBefore && rowsWithId('Contacts', offline.id).length === 0);
check('7b. After 10 failures in a row, one alert email goes out', g.mails.length === 1 && /failing/.test(g.mails[0].subj));
g.setOnline(true);
S.runSync_('test');
check('7c. Back online, the missed change arrives by itself', rowsWithId('Contacts', offline.id).length === 1 && g.props.get('SYNC_FAILS') === '0');

// 8. Backend restart: stop the API, change data, start it again → the pending change is picked up.
const pid = Number(readFileSync('/tmp/api.pid', 'utf8'));
process.kill(pid);
await new Promise((res) => setTimeout(res, 1000));
const whileDown = { id: await createRecord(t, actor, 'contact', { firstName: 'Made', lastName: 'While API Down', email: `down.${Date.now()}@example.com` }) };
r = S.runSync_('test');
check('8a. With the API stopped, the sync reports a failure', r.ok === false);
const child = spawn('bash', ['/tmp/startapi.sh'], { detached: true, stdio: ['ignore', 'ignore', 'ignore'] });
child.unref();
execSync(`echo ${child.pid} > /tmp/api.pid`);
for (let i = 0; i < 30; i++) { try { execSync(`curl -sf -o /dev/null -H "Authorization: Bearer ${KEY}" ${BASE}/api/backup/changes-summary`); break; } catch { await new Promise((res) => setTimeout(res, 500)); } }
S.runSync_('test');
check('8b. After the API restarts, the pending change is recovered', rowsWithId('Contacts', whileDown.id).length === 1);

// 9. No duplicates anywhere: rerun several times, rewind window included.
for (let i = 0; i < 3; i++) S.runSync_('test');
const ids = tab('Contacts').cells.slice(1).map((x) => x[0]).filter(Boolean);
check('9. No duplicate IDs in the Contacts tab after repeated runs', new Set(ids).size === ids.length, `${ids.length} rows`);
check('9b. Tab still matches the database row count', ids.length === await dbCount('SELECT count(*) n FROM contacts'));

// Bulk change (import-sized): 400 updates go through the block path.
const bulkTag = 'Bulk ' + Date.now();
await db.execute(`UPDATE contacts SET designation = '${bulkTag}' WHERE id IN (SELECT id FROM contacts WHERE deleted_at IS NULL ORDER BY id LIMIT 400)`);
r = S.runSync_('test');
const bulk = tab('Contacts').cells.slice(1).filter((x) => x[colOf('Contacts', 'Designation')] === bulkTag).length;
check('Bulk update of 400 contacts lands in one run', bulk === 400, `wrote ${r.total}`);

// Quiet minute: one request, nothing written, nothing logged.
const logRows = tab('Sync log').getLastRow();
r = S.runSync_('Every minute');
check('Quiet minute writes nothing and adds no log row', r.ok && r.total === 0 && tab('Sync log').getLastRow() === logRows);

// Working hours.
check('Working hours: Saturday 10:00 IST yes, Sunday 10:00 no, Monday 23:00 no',
  S.inSyncHours_(new Date('2026-12-12T04:30:00Z')) && !S.inSyncHours_(new Date('2026-12-13T04:30:00Z')) && !S.inSyncHours_(new Date('2026-12-14T17:30:00Z')));

// Secrets never in the Sheet.
const all = JSON.stringify([...g.sheets.values()].map((s) => s.cells));
const leak = [];
for (const s of g.sheets.values()) s.cells.forEach((row, i) => row && row.forEach((v, j) => { if (typeof v === 'string' && /scrypt|\$2[aby]\$|local-sync-key/.test(v)) leak.push(`${s.name}!${s.cells[0][j]}: ${v.slice(0, 80)}`); }));
check('No password hashes or keys anywhere in the Sheet', leak.length === 0, leak.slice(0, 3).join(' | '));

// Dashboard formulas reference real headers.
const dash = tab('Dashboard').cells.flat().filter((x) => typeof x === 'string' && x.startsWith('='));
const missing = [];
for (const f of dash) for (const m of f.matchAll(/MATCH\("([^"]+)",'([^']+)'/g)) if (!g.sheets.get(m[2])?.cells[0]?.includes(m[1])) missing.push(`${m[2]}!${m[1]}`);
check('Every Dashboard formula points at a column that exists', missing.length === 0, [...new Set(missing)].join(', '));

const d = tab('Dashboard').cells;
check('Dashboard shows last sync time and live sync On', /^\d{4}-\d{2}-\d{2} /.test(d[1]?.[1] ?? '') && /^On/.test(d[2]?.[1] ?? ''), `${d[1]?.[1]} | ${d[2]?.[1]}`);
check('No run logged a Dashboard warning', !tab('Backup log').cells.flat().some((x) => /Dashboard not rebuilt/.test(String(x))));
await pool.end();
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
