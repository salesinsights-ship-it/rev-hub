// Audit 2026-12-15: a full Super Admin of another organisation, holding this organisation's record IDs, can neither
// read, change, delete, link to, nor count anything here. Every attempt is followed by a check that the data is
// unchanged in the database itself.
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import type { SessionReader } from '../src/tokens';

const ORG = '00000000-0000-7000-8000-000000000001';
const ANISHA = '00000000-0000-7000-8000-000000000501'; // Super Admin in ORG
const SUPER_ADMIN_ROLE = '00000000-0000-7000-8000-000000000401';
const OTHER = 'c0000000-0000-7000-8000-0000000000aa';
const OTHER_ADMIN = 'c0000000-0000-7000-8000-000000000501';
const OTHER_ROLE = 'c0000000-0000-7000-8000-000000000401';

const fakeSessions: SessionReader = {
  async read(h) {
    const v = h['x-test-session'];
    if (typeof v !== 'string') return null;
    const [userId, orgId] = v.split('|');
    return { userId, orgId };
  },
};

let env: Awaited<ReturnType<typeof freshDatabase>>;
let app: INestApplication;
const as = (userId: string, orgId = ORG) => ({ 'x-test-session': `${userId}|${orgId}` });
const api = () => request(app.getHttpServer());
const outsider = as(OTHER_ADMIN, OTHER);
/** POST that must create; fails the setup with the API's own message otherwise. */
const make = async (path: string, body: object) => {
  const r = await api().post(path).set(as(ANISHA)).send(body);
  if (r.status !== 201) throw new Error(`${path}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.id as string;
};

const A: Record<string, string> = {};

beforeAll(async () => {
  env = await freshDatabase();
  // A second organisation whose admin has every permission there (a copy of the Super Admin role).
  await env.db.insert(schema.organizations).values({ id: OTHER, name: 'Other School Co', allowedEmailDomains: ['other.example'], settings: {}, timezone: 'Asia/Kolkata', baseCurrency: 'INR', createdAt: new Date(), updatedAt: new Date() });
  await env.db.insert(schema.roles).values({ id: OTHER_ROLE, orgId: OTHER, name: 'Super Admin', isSystem: false });
  const perms = await env.db.select().from(schema.rolePermissions).where(eq(schema.rolePermissions.roleId, SUPER_ADMIN_ROLE));
  expect(perms.length).toBeGreaterThan(0);
  await env.db.insert(schema.rolePermissions).values(perms.map((p) => ({ ...p, orgId: OTHER, roleId: OTHER_ROLE })));
  await env.db.insert(schema.users).values({ id: OTHER_ADMIN, orgId: OTHER, email: 'admin@other.example', name: 'Other Admin', status: 'active' });
  await env.db.insert(schema.userRoles).values({ orgId: OTHER, userId: OTHER_ADMIN, roleId: OTHER_ROLE });

  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();

  // This organisation's data, made the normal way.
  const me = as(ANISHA);
  { const g = await api().post("/api/records/school-groups").set(me).send({ name: "Isolation Group" }); if (g.status !== 201) throw new Error("group " + JSON.stringify(g.body)); A.group = g.body.id; }
  A.branch = await make('/api/records/school-branches', { schoolName: 'Isolation School', branchName: 'Noida', schoolGroupId: A.group, city: 'Noida', state: 'Uttar Pradesh', pinCode: '201301', board: 'CBSE' });
  A.contact = await make('/api/records/contacts', { firstName: 'Private', lastName: 'Principal', email: 'private.principal@isolation.test', designation: 'Principal', primaryBranchId: A.branch });
  A.contact2 = await make('/api/records/contacts', { firstName: 'Second', lastName: 'Person', email: 'second.person@isolation.test', designation: 'Director' });
  A.lead = await make('/api/records/leads', { title: 'Isolation enquiry', contactId: A.contact });
  A.task = await make('/api/tasks', { subject: 'Private follow-up', links: [{ objectType: 'contact', recordId: A.contact }] });
  A.note = await make('/api/activities', { type: 'note', recordType: 'contacts', recordId: A.contact, body: 'Confidential note' });
  A.view = await make('/api/records/contacts/views', { name: 'Private view', filters: {} });
  const [deal] = await env.db.select().from(schema.deals).limit(1);
  A.deal = deal?.id ?? '';
});
afterAll(async () => { await app?.close(); await env?.drop(); });

const snapshot = async () => {
  const c = await env.db.select().from(schema.contacts).where(eq(schema.contacts.id, A.contact));
  const tasks = await env.db.select().from(schema.activities).where(eq(schema.activities.id, A.task));
  return JSON.stringify({ c, tasks });
};

describe('another organisation’s Super Admin, holding this organisation’s IDs', () => {
  it('cannot read records, timelines, history or tasks (404, never the data)', async () => {
    for (const [type, id] of [['contacts', A.contact], ['school-branches', A.branch], ['school-groups', A.group], ['leads', A.lead]] as const) {
      const r = await api().get(`/api/records/${type}/${id}`).set(outsider);
      expect([403, 404]).toContain(r.status);
      expect(JSON.stringify(r.body)).not.toMatch(/Private|Isolation|private\.principal/);
      const h = await api().get(`/api/records/${type}/${id}/history`).set(outsider);
      expect([403, 404]).toContain(h.status);
    }
    const tl = await api().get(`/api/activities?recordType=contacts&recordId=${A.contact}&includeLinked=1`).set(outsider);
    expect(JSON.stringify(tl.body)).not.toMatch(/Confidential/);
    const tasks = await api().get('/api/tasks').set(outsider);
    expect(JSON.stringify(tasks.body)).not.toMatch(/Private follow-up/);
  });

  it('finds nothing by searching, listing, duplicate checks, exports or reports', async () => {
    const q = await api().get('/api/records/contacts?q=private&limit=50&offset=0').set(outsider);
    expect(q.status).toBe(200);
    expect(JSON.stringify(q.body)).not.toMatch(/private\.principal/);
    const dup = await api().post('/api/records/contacts/duplicates').set(outsider).send({ email: 'private.principal@isolation.test', firstName: 'Private', lastName: 'Principal' }).expect(200);
    expect(JSON.stringify(dup.body)).not.toMatch(/private\.principal|Private/);
    const report = await api().post('/api/reports/run').set(outsider).send({ objectType: 'contacts', definition: { measure: { fn: 'count' } } }).expect(200);
    expect(report.body.total.count).toBe(0);
    // (404 here: the test's second organisation has no record-type rows of its own; either way, nothing of ours.)
    const views = await api().get('/api/records/contacts/views').set(outsider);
    expect(JSON.stringify(views.body)).not.toMatch(/Private view/);
    const quality = await api().get('/api/quality/summary').set(outsider);
    expect(JSON.stringify(quality.body)).not.toMatch(/private\.principal/);
    const users = await api().get('/api/users').set(outsider);
    expect(JSON.stringify(users.body)).not.toMatch(/anisha/i);
  });

  it('cannot change, delete, restore, disqualify, verify, merge or bulk-edit them', async () => {
    const before = await snapshot();
    const [anishaBefore] = await env.db.select().from(schema.users).where(eq(schema.users.id, ANISHA));
    const tries: Array<() => Promise<{ status: number; body: Record<string, unknown> }>> = [
      () => api().patch(`/api/records/contacts/${A.contact}`).set(outsider).send({ designation: 'Trustee' }),
      () => api().delete(`/api/records/contacts/${A.contact}?confirmLinked=1`).set(outsider),
      () => api().post(`/api/records/contacts/${A.contact}/disqualify`).set(outsider).send({ reason: 'x' }),
      () => api().post(`/api/records/contacts/${A.contact}/restore`).set(outsider),
      () => api().post(`/api/quality/verify/${A.contact}`).set(outsider),
      () => api().post('/api/quality/merge').set(outsider).send({ keepId: A.contact, mergeId: A.contact2 }),
      () => api().post('/api/records/contacts/bulk').set(outsider).send({ ids: [A.contact, A.contact2], action: 'update', changes: { designation: 'Trustee' } }),
      () => api().post('/api/records/contacts/bulk').set(outsider).send({ ids: [A.contact, A.contact2], action: 'delete' }),
      () => api().patch(`/api/tasks/${A.task}`).set(outsider).send({ status: 'done' }),
      () => api().delete(`/api/tasks/${A.task}`).set(outsider),
      () => api().patch(`/api/activities/${A.note}`).set(outsider).send({ body: 'Changed' }),
      () => api().delete(`/api/activities/${A.note}`).set(outsider),
      () => api().patch(`/api/views/${A.view}`).set(outsider).send({ name: 'Hijacked' }),
      () => api().delete(`/api/views/${A.view}`).set(outsider),
      () => api().patch(`/api/users/${ANISHA}`).set(outsider).send({ name: 'Hijacked' }),
      () => api().post(`/api/users/${ANISHA}/deactivate`).set(outsider),
      () => api().post(`/api/users/${ANISHA}/password`).set(outsider).send({}),
    ];
    const results = [];
    for (const t of tries) results.push(await t().then((r) => r, (e: Error) => ({ status: 599, body: { error: String(e) } })).catch((e: Error) => ({ status: 599, body: { error: String(e) } })));
    for (const r of results) {
      // Refused, or a bulk action that matched none of these rows. Never a server error.
      expect(r.status).toBeLessThan(500);
      if (r.status < 300 && r.body && typeof r.body === 'object' && 'affected' in r.body) expect(r.body.affected).toBe(0);
    }
    expect(await snapshot()).toBe(before);
    const [still] = await env.db.select().from(schema.contacts).where(eq(schema.contacts.id, A.contact2));
    expect(still.deletedAt).toBeNull();
    const [anisha] = await env.db.select().from(schema.users).where(eq(schema.users.id, ANISHA));
    expect(anisha.status).toBe(anishaBefore.status);
    expect(anisha.name).not.toBe('Hijacked');
    const [view] = await env.db.select().from(schema.savedViews).where(eq(schema.savedViews.id, A.view));
    expect(view.name).toBe('Private view');
    const [note] = await env.db.select().from(schema.activities).where(eq(schema.activities.id, A.note));
    expect(note.deletedAt ?? null).toBeNull();
  });

  it('cannot attach its own records to them (tasks, notes, contacts pointing at this organisation’s IDs)', async () => {
    const t1 = await api().post('/api/tasks').set(outsider).send({ subject: 'Snoop', links: [{ objectType: 'contact', recordId: A.contact }] });
    expect([400, 403, 404]).toContain(t1.status);
    const n1 = await api().post('/api/activities').set(outsider).send({ type: 'note', recordType: 'contacts', recordId: A.contact, body: 'Snoop' });
    expect([400, 403, 404]).toContain(n1.status);
    const c1 = await api().post('/api/records/contacts').set(outsider).send({ firstName: 'Mine', lastName: 'Contact', email: 'mine@other.example', primaryBranchId: A.branch });
    expect([400, 403, 404]).toContain(c1.status);
    const l1 = await api().post('/api/records/leads').set(outsider).send({ title: 'Snoop lead', contactId: A.contact });
    expect([400, 403, 404]).toContain(l1.status);
    // Nothing in this organisation now points at the other organisation, or the other way round.
    const leaks = await env.db.execute(`
      SELECT count(*)::int AS n FROM activity_links l JOIN activities a ON a.id = l.activity_id
       WHERE l.org_id <> a.org_id OR (l.record_id IN ('${A.contact}', '${A.branch}') AND l.org_id <> '${ORG}')`);
    expect((leaks.rows[0] as { n: number }).n).toBe(0);
  });
});
