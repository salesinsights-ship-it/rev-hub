// CRUD + persistence check, through the real web address (proxy → API → Postgres), confirmed with direct SQL.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { execSync } from 'node:child_process';
import pg from 'pg';

const WEB = 'http://localhost:3000';
const ORG = '00000000-0000-7000-8000-000000000001';
const db = new pg.Client({ connectionString: 'postgres://postgres:pg@127.0.0.1:5432/audit' });
await db.connect();
const res = [];
const check = (n, ok, d = '') => { res.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
async function cookie(email) {
  const u = (await db.query('SELECT id FROM users WHERE email=$1', [email])).rows[0];
  const token = randomBytes(24).toString('hex');
  await db.query("INSERT INTO auth_sessions (id, org_id, user_id, token, expires_at) VALUES ($1,$2,$3,$4, NOW() + INTERVAL '1 hour')", [randomUUID(), ORG, u.id, token]);
  return `better-auth.session_token=${encodeURIComponent(`${token}.${createHmac('sha256', 'audit-local-secret-0123456789abcdefghijklmnopqrstu').update(token).digest('base64')}`)}`;
}
const A = await cookie('anisha.behera@suraasa.com');
const M = await cookie('sample.manager@suraasa.com');
const req = async (c, method, path, body, headers = {}) => {
  const r = await fetch(WEB + path, { method, headers: { cookie: c, 'content-type': 'application/json', origin: WEB, ...headers }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
};
const row = async (id) => (await db.query('SELECT first_name, last_name, email, designation, deleted_at, created_at, updated_at FROM contacts WHERE id=$1', [id])).rows[0];
const tag = `audit${Date.now().toString(36)}`;

// CREATE
const c = await req(A, 'POST', '/api/records/contacts', { firstName: 'Audit', lastName: 'Test Record', email: `${tag}@example.com`, designation: 'Director' });
const id = c.body?.id;
check('CREATE via the web address returns an ID', c.status < 300 && !!id, `HTTP ${c.status}`);
let r = await row(id);
check('CREATE is in the Postgres table (direct SQL)', r?.email === `${tag}@example.com` && r.first_name === 'Audit');
check('Timestamps are stored with time zone and are "now"', Math.abs(new Date(r.created_at).getTime() - Date.now()) < 60_000);

// READ
const got = await req(A, 'GET', `/api/records/contacts/${id}`);
check('READ returns the same record', got.status === 200 && JSON.stringify(got.body).includes(`${tag}@example.com`));
const search = await req(A, 'GET', `/api/records/contacts?q=${tag}&limit=50&offset=0`);
check('Search finds it', search.status === 200 && JSON.stringify(search.body).includes(id));

// UPDATE
const before = await row(id);
const u = await req(A, 'PATCH', `/api/records/contacts/${id}`, { designation: 'Principal' }, { 'if-match': `"${new Date(before.updated_at).toISOString()}"` });
r = await row(id);
check('UPDATE changes the row in Postgres', u.status < 300 && r.designation === 'Principal', `HTTP ${u.status}`);
const hist = (await db.query("SELECT count(*)::int n FROM property_history WHERE record_id=$1 AND property_key='designation'", [id])).rows[0].n;
check('UPDATE is recorded in property history', hist >= 1, `${hist} entries`);

// Two people edit the same version: the second must be refused, not silently overwrite.
const stale = `"${new Date(before.updated_at).toISOString()}"`;
const clash = await req(M, 'PATCH', `/api/records/contacts/${id}`, { designation: 'Trustee' }, { 'if-match': stale });
r = await row(id);
check('A second user saving an old version is refused (no lost update)', clash.status === 409 && r.designation === 'Principal', `HTTP ${clash.status}: ${JSON.stringify(clash.body).slice(0, 90)}`);

// DUPLICATE email refused
const dup = await req(A, 'POST', '/api/records/contacts', { firstName: 'Dup', lastName: 'Copy', email: `${tag}@example.com` });
check('Creating a second contact with the same email is refused', dup.status >= 400 && dup.status < 500, `HTTP ${dup.status}: ${JSON.stringify(dup.body).slice(0, 90)}`);
check('…and no duplicate row exists', (await db.query('SELECT count(*)::int n FROM contacts WHERE email=$1 AND deleted_at IS NULL', [`${tag}@example.com`])).rows[0].n === 1);

// PERSISTENCE across an API restart
execSync('/tmp/api-restart.sh', { shell: '/bin/bash' });
for (let i = 0; i < 40; i++) { try { const h = await fetch(WEB + '/api/health'); if (h.ok) break; } catch {} await new Promise((s) => setTimeout(s, 500)); }
const after = await req(A, 'GET', `/api/records/contacts/${id}`);
check('After restarting the API the record and the edit are still there', after.status === 200 && JSON.stringify(after.body).includes('Principal'));

// DELETE (soft: goes to the recycle bin, restorable)
const d = await req(A, 'DELETE', `/api/records/contacts/${id}`);
r = await row(id);
check('DELETE marks the row deleted in Postgres (recycle bin, not erased)', d.status < 300 && !!r.deleted_at, `HTTP ${d.status}`);
const gone = await req(A, 'GET', `/api/records/contacts?q=${tag}&limit=50&offset=0`);
check('Deleted record no longer appears in the list', gone.status === 200 && !JSON.stringify(gone.body).includes(id));
const restore = await req(A, 'POST', `/api/records/contacts/${id}/restore`);
r = await row(id);
check('Restore from the recycle bin brings it back', restore.status < 300 && !r.deleted_at, `HTTP ${restore.status}`);
await req(A, 'DELETE', `/api/records/contacts/${id}`); // leave the test record in the bin
await db.end();
console.log(`\n${res.filter(Boolean).length}/${res.length} passed`);
