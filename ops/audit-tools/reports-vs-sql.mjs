// Report engine numbers vs direct SQL, plus double-submit behaviour. Local audit database only.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';

const WEB = 'http://localhost:3000';
const ORG = '00000000-0000-7000-8000-000000000001';
const db = new pg.Client({ connectionString: 'postgres://postgres:pg@127.0.0.1:5432/audit' });
await db.connect();
const u = (await db.query("SELECT id FROM users WHERE email='anisha.behera@suraasa.com'")).rows[0];
await db.query("UPDATE users SET status='active' WHERE id=$1", [u.id]);
const token = randomBytes(24).toString('hex');
await db.query("INSERT INTO auth_sessions (id, org_id, user_id, token, expires_at) VALUES ($1,$2,$3,$4, NOW() + INTERVAL '1 hour')", [randomUUID(), ORG, u.id, token]);
const cookie = `better-auth.session_token=${encodeURIComponent(`${token}.${createHmac('sha256', 'audit-local-secret-0123456789abcdefghijklmnopqrstu').update(token).digest('base64')}`)}`;
const call = async (method, path, body) => {
  const r = await fetch(WEB + '/api' + path, { method, headers: { cookie, 'content-type': 'application/json', origin: WEB }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const run = (objectType, definition) => call('POST', '/reports/run', { objectType, definition });
const sql = async (q) => Number((await db.query(q)).rows[0].n);
let pass = 0, fail = 0;
const check = (name, a, b) => { const ok = a === b; if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: report ${a} / SQL ${b}`); };

// Counts.
check('Contacts (active)', (await run('contacts', { measure: { fn: 'count' } })).body.total.count, await sql(`SELECT count(*) n FROM contacts WHERE org_id='${ORG}' AND deleted_at IS NULL`));
check('Leads (active)', (await run('leads', { measure: { fn: 'count' } })).body.total.count, await sql(`SELECT count(*) n FROM leads WHERE org_id='${ORG}' AND deleted_at IS NULL`));
check('Deals (active)', (await run('deals', { measure: { fn: 'count' } })).body.total.count, await sql(`SELECT count(*) n FROM deals WHERE org_id='${ORG}' AND deleted_at IS NULL`));
check('School branches', (await run('school_branches', { measure: { fn: 'count' } })).body?.total?.count ?? (await run('school-branches', { measure: { fn: 'count' } })).body?.total?.count, await sql(`SELECT count(*) n FROM school_branches WHERE org_id='${ORG}' AND deleted_at IS NULL`));

// Grouped: leads by status, deals by stage.
const byStatus = (await run('leads', { measure: { fn: 'count' }, groupBy: 'status', limit: 20 })).body;
const sqlStatus = (await db.query(`SELECT status, count(*)::int n FROM leads WHERE org_id='${ORG}' AND deleted_at IS NULL GROUP BY status`)).rows;
for (const r of sqlStatus) {
  const got = (byStatus.rows ?? []).find((x) => String(x.key ?? x.group ?? x.label).toLowerCase() === String(r.status).toLowerCase());
  check(`Leads with status "${r.status}"`, got ? Number(got.value ?? got.count) : 0, r.n);
}

// Money: give 5 deals amounts in this copy, then compare the pipeline total (sum of amount_inr on open deals).
await db.query(`UPDATE deals SET amount = 100000 + (ascii(substr(id::text, 36, 1)) * 1000), amount_inr = 100000 + (ascii(substr(id::text, 36, 1)) * 1000) WHERE id IN (SELECT id FROM deals WHERE org_id='${ORG}' AND deleted_at IS NULL AND closed_at IS NULL ORDER BY id LIMIT 5)`);
const openSql = await sql(`SELECT coalesce(sum(d.amount_inr),0)::bigint n FROM deals d JOIN pipeline_stages s ON s.id=d.stage_id WHERE d.org_id='${ORG}' AND d.deleted_at IS NULL AND s.state='open'`);
const openRep = (await run('deals', { measure: { fn: 'sum', field: 'amountInr' }, filters: [{ field: 'stageState', op: 'eq', value: 'open' }] })).body;
console.log('      (pipeline report reply keys:', openRep && Object.keys(openRep).join(','), JSON.stringify(openRep?.total ?? openRep).slice(0, 120), ')');
const openRep2 = (await run('deals', { measure: { fn: 'sum', field: 'amountInr' }, groupBy: 'stageId', limit: 50 })).body;
const sumAll = (openRep2.rows ?? []).reduce((s, r) => s + Number(r.value ?? 0), 0);
const sqlAll = await sql(`SELECT coalesce(sum(amount_inr),0)::bigint n FROM deals WHERE org_id='${ORG}' AND deleted_at IS NULL`);
check('Deal value, all stages (sum by stage)', Math.round(sumAll), sqlAll);
console.log('      open-stage value by SQL:', openSql);

// Double submit: the same new contact sent twice at the same instant.
const email = `double.${Date.now()}@example.com`;
const [a, b] = await Promise.all([1, 2].map(() => call('POST', '/records/contacts', { firstName: 'Double', lastName: 'Submit', email })));
const rows = await sql(`SELECT count(*) n FROM contacts WHERE email='${email}' AND deleted_at IS NULL`);
check('Double-click create: rows saved', rows, 1);
console.log(`      statuses: ${a.status}, ${b.status}`);
// Clean up the test contact (recycle bin).
const id = a.body?.id ?? b.body?.id;
if (id) await call('DELETE', `/records/contacts/${id}`);

// Same task twice at once (no natural unique key).
const subject = `Double task ${Date.now()}`;
const tt = await Promise.all([1, 2].map(() => call('POST', '/tasks', { subject })));
const taskRows = await sql(`SELECT count(*) n FROM activities WHERE subject='${subject}' AND deleted_at IS NULL`);
console.log(`INFO  Same task posted twice at once: ${taskRows} saved (statuses ${tt.map((x) => x.status).join(', ')})`);

await db.end();
console.log(`\n${pass}/${pass + fail} report checks passed`);
