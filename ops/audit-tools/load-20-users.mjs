// 20 people working at once for 30 seconds: lists, search, filters, open a record, dashboard reports, edits.
// Local audit database only. Reports response times (p50/p95/max) and any errors.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';

const WEB = 'http://localhost:3000/api';
const ORG = '00000000-0000-7000-8000-000000000001';
const USERS = 20, SECONDS = 30;
const db = new pg.Client({ connectionString: 'postgres://postgres:pg@127.0.0.1:5432/audit' });
await db.connect();
const admin = (await db.query("SELECT id FROM users WHERE email='anisha.behera@suraasa.com'")).rows[0].id;
const ids = (await db.query(`SELECT id FROM contacts WHERE org_id='${ORG}' AND deleted_at IS NULL ORDER BY random() LIMIT 400`)).rows.map((r) => r.id);
const cookies = [];
for (let i = 0; i < USERS; i++) {
  const token = randomBytes(24).toString('hex');
  await db.query("INSERT INTO auth_sessions (id, org_id, user_id, token, expires_at) VALUES ($1,$2,$3,$4, NOW() + INTERVAL '1 hour')", [randomUUID(), ORG, admin, token]);
  cookies.push(`better-auth.session_token=${encodeURIComponent(`${token}.${createHmac('sha256', 'audit-local-secret-0123456789abcdefghijklmnopqrstu').update(token).digest('base64')}`)}`);
}
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const actions = [
  ['list', () => ['GET', `/records/contacts?limit=50&offset=${Math.floor(Math.random() * 400) * 50}&sort=updatedAt&dir=desc`]],
  ['search', () => ['GET', `/records/contacts?q=${pick(['priya', 'sharma', 'gmail', 'principal', 'delhi', 'kumar'])}&limit=50&offset=0`]],
  ['filter', () => ['GET', `/records/contacts?designation=Principal&limit=50&offset=0`]],
  ['open record', () => ['GET', `/records/contacts/${pick(ids)}`]],
  ['report', () => ['POST', '/reports/run', { objectType: 'contacts', definition: { measure: { fn: 'count' }, groupBy: 'designation', limit: 20 } }]],
  ['tasks', () => ['GET', '/tasks?due=overdue']],
  ['edit', () => ['PATCH', `/records/contacts/${pick(ids)}`, { jobTitle: `Load ${Math.floor(Math.random() * 1000)}` }]],
];
const times = {}; const errors = {};
const end = Date.now() + SECONDS * 1000;
await Promise.all(cookies.map(async (cookie) => {
  while (Date.now() < end) {
    const [name, make] = pick(actions);
    const [method, path, body] = make();
    const t = performance.now();
    try {
      const r = await fetch(WEB + path, { method, headers: { cookie, 'content-type': 'application/json', origin: 'http://localhost:3000' }, body: body ? JSON.stringify(body) : undefined });
      await r.arrayBuffer();
      (times[name] ??= []).push(performance.now() - t);
      if (r.status >= 500 || r.status === 429) errors[`${name} ${r.status}`] = (errors[`${name} ${r.status}`] ?? 0) + 1;
    } catch (e) { errors[`${name} ${e.code ?? e.message}`] = (errors[`${name} ${e.code ?? e.message}`] ?? 0) + 1; }
  }
}));
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]); };
let total = 0;
for (const [name, a] of Object.entries(times)) { total += a.length; console.log(`${name.padEnd(12)} n=${String(a.length).padStart(4)}  p50 ${String(q(a, 0.5)).padStart(4)}ms  p95 ${String(q(a, 0.95)).padStart(5)}ms  max ${String(q(a, 1)).padStart(5)}ms`); }
console.log(`\n${total} requests in ${SECONDS}s by ${USERS} users (${Math.round(total / SECONDS)}/s). Errors: ${JSON.stringify(errors)}`);
await db.end();
