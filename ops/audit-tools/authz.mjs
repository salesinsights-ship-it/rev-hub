// Authorization sweep: every GET route as a Sales Rep and as Read Only, plus targeted writes a rep must not do.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const API = 'http://127.0.0.1:4000';
const SECRET = 'audit-local-secret-0123456789abcdefghijklmnopqrstu';
const ORG = '00000000-0000-7000-8000-000000000001';
const db = new pg.Client({ connectionString: 'postgres://postgres:pg@127.0.0.1:5432/audit' });
await db.connect();

async function cookieFor(email, roleName) {
  let u = (await db.query('SELECT id FROM users WHERE email = $1', [email])).rows[0];
  if (!u && roleName) {
    const id = randomUUID();
    await db.query("INSERT INTO users (id, org_id, email, name, status) VALUES ($1,$2,$3,$4,'active')", [id, ORG, email, roleName + ' tester']);
    const r = (await db.query('SELECT id FROM roles WHERE name = $1', [roleName])).rows[0];
    await db.query('INSERT INTO user_roles (org_id, user_id, role_id) VALUES ($1,$2,$3)', [ORG, id, r.id]);
    u = { id };
  }
  await db.query("UPDATE users SET status = 'active', must_change_password = false WHERE id = $1", [u.id]).catch(() => db.query("UPDATE users SET status = 'active' WHERE id = $1", [u.id]));
  const token = randomBytes(24).toString('hex');
  await db.query("INSERT INTO auth_sessions (id, org_id, user_id, token, expires_at) VALUES ($1,$2,$3,$4, NOW() + INTERVAL '2 hours')", [randomUUID(), ORG, u.id, token]);
  const sig = createHmac('sha256', SECRET).update(token).digest('base64');
  return { id: u.id, cookie: `better-auth.session_token=${encodeURIComponent(`${token}.${sig}`)}` };
}
const call = async (who, method, path, body) => {
  const t = Date.now();
  const r = await fetch(API + path, { method, headers: { cookie: who.cookie, 'content-type': 'application/json', origin: 'http://localhost:3000' }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, ms: Date.now() - t, text };
};

const admin = await cookieFor('anisha.behera@suraasa.com');
const rep = await cookieFor('sample.rep1@suraasa.com');
const ro = await cookieFor('audit.readonly@example.com', 'Read Only');
const someContact = (await db.query("SELECT id, owner_id FROM contacts WHERE deleted_at IS NULL AND owner_id <> $1 LIMIT 1", [rep.id])).rows[0];
const otherContact = (await db.query("SELECT id FROM contacts WHERE deleted_at IS NULL AND id <> $1 LIMIT 1", [someContact.id])).rows[0];
const someDeal = (await db.query('SELECT id FROM deals LIMIT 1')).rows[0];
const ids = { contact: someContact.id, deal: someDeal.id };

const routes = readFileSync(process.env.ROUTES ?? 'routes.txt', 'utf8').trim().split('\n').map((l) => l.split(' ')).filter(([m, p]) => m === 'GET' && !/:/.test(p.replace('/records/:type', '/records/contacts')) || (m === 'GET' && /\/records\/:type(\/:id)?$/.test(p)));
const out = [];
for (const [m, p] of routes) {
  const path = p.replace('/records/:type/:id', `/records/contacts/${ids.contact}`).replace('/records/:type', '/records/contacts');
  const a = await call(admin, m, path);
  const r = await call(rep, m, path);
  const o = await call(ro, m, path);
  out.push({ path, admin: a.status, adminMs: a.ms, rep: r.status, ro: o.status, err: a.status >= 500 ? a.text.slice(0, 120) : '' });
}
console.log('GET route results (admin / rep / read-only), ms for admin:');
for (const x of out) console.log(`${String(x.admin).padEnd(4)}${String(x.rep).padEnd(4)}${String(x.ro).padEnd(4)}${String(x.adminMs).padStart(5)}ms  ${x.path} ${x.err}`);

// Writes a rep must not be able to do.
const writes = [
  ['rep edits another owner\'s contact', rep, 'PATCH', `/api/records/contacts/${ids.contact}`, { values: { jobTitle: 'Audit' } }],
  ['rep deletes another owner\'s contact', rep, 'DELETE', `/api/records/contacts/${ids.contact}`],
  ['rep lists users admin screen', rep, 'GET', '/api/users'],
  ['rep creates an integration', rep, 'POST', '/api/integrations', { kind: 'outgoing_webhook', name: 'x' }],
  ['rep reads integrations', rep, 'GET', '/api/integrations'],
  ['read-only creates a contact', ro, 'POST', '/api/records/contacts', { values: { firstName: 'RO', lastName: 'Test' } }],
  ['read-only edits a contact', ro, 'PATCH', `/api/records/contacts/${ids.contact}`, { values: { jobTitle: 'x' } }],
  ['rep starts an import', rep, 'POST', '/api/imports', { objectType: 'contacts', fileName: 'a.csv', mapping: {}, rows: [{ first_name: 'A' }] }],
  ['rep merges contacts', rep, 'POST', '/api/quality/merge', { keepId: ids.contact, mergeId: otherContact.id }],
];
console.log('\nWrites that must be refused:');
for (const [name, who, m, p, b] of writes) {
  const r = await call(who, m, p, b);
  console.log(`${r.status >= 400 && r.status < 500 && r.status !== 404 ? 'OK  ' : 'LOOK'} ${r.status} ${name}: ${r.text.slice(0, 100)}`);
}
await db.end();
