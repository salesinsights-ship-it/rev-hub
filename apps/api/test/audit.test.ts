// Independent audit probes (2 December 2026). Each test states the behaviour a business CRM SHOULD have.
// Tests marked it.fails reproduce a confirmed defect: they pass while the defect exists, so the main test run stays
// green. When a fix lands, its it.fails test starts failing: change it to it() in the same PR so it guards the fix.
// Report: docs/audit-2026-12-02.md
// Runs only against a throwaway local database (freshDatabase), never the live one.
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, schema } from '@crm/db';
import { eq } from 'drizzle-orm';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import type { SessionReader } from '../src/tokens';

const ORG = '00000000-0000-7000-8000-000000000001';
const ANISHA = '00000000-0000-7000-8000-000000000501'; // Super Admin
const MANISH = '00000000-0000-7000-8000-000000000503'; // Super Admin
const ROLE = { superAdmin: '00000000-0000-7000-8000-000000000401', orgAdmin: '00000000-0000-7000-8000-000000000402', salesManager: '00000000-0000-7000-8000-000000000403', rep: '00000000-0000-7000-8000-000000000405' };
const TDC = '00000000-0000-7000-8000-000000000301';
const S = { new: '00000000-0000-7000-8000-000000030101', won: '00000000-0000-7000-8000-000000030106' };
const U = { orgAdmin: 'c0000000-0000-7000-8000-000000000001', rep1: 'c0000000-0000-7000-8000-000000000002', mgr: 'c0000000-0000-7000-8000-000000000003' };
const TEAM = 'd0000000-0000-7000-8000-000000000001';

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
const as = (userId: string) => ({ 'x-test-session': `${userId}|${ORG}` });
const api = () => request(app.getHttpServer());

beforeAll(async () => {
  env = await freshDatabase();
  const add = async (id: string, name: string, roleId: string) => {
    await env.db.insert(schema.users).values({ id, orgId: ORG, email: `${name}@suraasa.com`, name, status: 'active' });
    await env.db.insert(schema.userRoles).values({ orgId: ORG, userId: id, roleId });
  };
  await add(U.orgAdmin, 'orgadmin', ROLE.orgAdmin);
  await add(U.rep1, 'rep1', ROLE.rep);
  await add(U.mgr, 'salesmgr', ROLE.salesManager);
  await env.db.insert(schema.teams).values({ id: TEAM, orgId: ORG, name: 'North' });
  await env.db.insert(schema.teamMembers).values([U.rep1, U.mgr].map((userId) => ({ orgId: ORG, teamId: TEAM, userId })));
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
});
afterAll(async () => { await app?.close(); await env?.drop(); });

describe('Concurrency (audit section 4)', () => {
  it('AUD-C1: a stale edit must not silently overwrite a newer one (optimistic concurrency)', async () => {
    const id = (await api().post('/api/records/contacts').set(as(ANISHA)).send({ firstName: 'Ravi', email: 'ravi@school.example', designation: 'Principal' }).expect(201)).body.id;
    // Both people open the record at the same version.
    const seenByAnisha = (await api().get(`/api/records/contacts/${id}`).set(as(ANISHA))).body.record;
    const seenByManish = (await api().get(`/api/records/contacts/${id}`).set(as(MANISH))).body.record;
    expect(seenByAnisha.updatedAt).toBe(seenByManish.updatedAt);
    await api().patch(`/api/records/contacts/${id}`).set(as(ANISHA)).send({ designation: 'Director' }).expect(200);
    // Manish saves from his stale screen. A CRM with conflict detection answers 409 here.
    const r = await api().patch(`/api/records/contacts/${id}`).set({ ...as(MANISH), 'if-match': seenByManish.updatedAt }).send({ designation: 'Trustee' });
    expect(r.status, 'stale save was accepted: the API has no version check, last write wins').toBe(409);
    expect(r.body.details).toMatchObject({ stale: true });
    expect((await api().get(`/api/records/contacts/${id}`).set(as(ANISHA))).body.record.designation).toBe('Director');
    // Saving from the current version still works, and so do callers that send no version (imports, webhooks).
    const now = (await api().get(`/api/records/contacts/${id}`).set(as(MANISH))).body.record.updatedAt;
    await api().patch(`/api/records/contacts/${id}`).set({ ...as(MANISH), 'if-match': now }).send({ designation: 'Trustee' }).expect(200);
    await api().patch(`/api/records/contacts/${id}`).set(as(MANISH)).send({ designation: 'MD' }).expect(200);
    // Two saves from the same screen version at the same moment: one wins, the other is told.
    const v = (await api().get(`/api/records/contacts/${id}`).set(as(ANISHA))).body.record.updatedAt;
    const both = await Promise.all(['Principal', 'CEO'].map((d) => api().patch(`/api/records/contacts/${id}`).set({ ...as(ANISHA), 'if-match': v }).send({ designation: d })));
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
  });

  it('AUD-C2: converting the same lead twice at the same moment must create only one deal', async () => {
    const lead = (await api().post('/api/records/leads').set(as(ANISHA)).send({ title: 'Race lead', productId: '00000000-0000-7000-8000-000000000201' }).expect(201)).body.id;
    const results = await Promise.all([1, 2, 3].map(() => api().post(`/api/leads/${lead}/convert`).set(as(ANISHA)).send({ pipelineId: TDC })));
    const deals = await api().get('/api/records/deals?q=Race%20lead').set(as(ANISHA)).expect(200);
    expect(results.map((r) => r.status).sort(), `deals created: ${deals.body.total}`).toEqual([201, 409, 409]);
    expect(deals.body.total).toBe(1);
  });

  it('AUD-C3: two people creating the same contact (same mobile, no email) at once get a duplicate warning, not two records', async () => {
    const results = await Promise.all([ANISHA, MANISH].map((u) => api().post('/api/records/contacts').set(as(u)).send({ firstName: 'Meena', mobile: '9811122233' })));
    const list = await api().get('/api/records/contacts?q=9811122233').set(as(ANISHA)).expect(200);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(list.body.total, 'two contacts with the same mobile number exist').toBe(1);
    // "Create anyway" after the warning still works.
    await api().post('/api/records/contacts').set(as(ANISHA)).send({ firstName: 'Meena (school office)', mobile: '9811122233', allowDuplicate: true }).expect(201);
  });
});

describe('Data integrity (audit section 3)', () => {
  it('AUD-D1: bulk-changing deal amounts must keep the INR amount used by reports in step', async () => {
    const id = (await api().post('/api/records/deals').set(as(ANISHA)).send({ name: 'Bulk amount deal', pipelineId: TDC, amount: 100 }).expect(201)).body.id;
    await api().post('/api/records/deals/bulk').set(as(ANISHA)).send({ ids: [id], action: 'update', changes: { amount: 500000 } }).expect(200);
    const d = (await api().get(`/api/records/deals/${id}`).set(as(ANISHA))).body.record;
    expect(Number(d.amount)).toBe(500000);
    expect(Number(d.amountInr), 'amountInr (used by reports and the board totals) still holds the old value').toBe(500000);
  });

  it('AUD-D2: bulk edit must not empty the amount of a Closed won deal (the single-record form refuses this)', async () => {
    const id = (await api().post('/api/records/deals').set(as(ANISHA)).send({ name: 'Won deal', pipelineId: TDC, amount: 1000, closeDate: '2026-11-30' }).expect(201)).body.id;
    await api().patch(`/api/records/deals/${id}`).set(as(ANISHA)).send({ stageId: S.won }).expect(200);
    await api().patch(`/api/records/deals/${id}`).set(as(ANISHA)).send({ amount: null }).expect(400);
    const bulk = await api().post('/api/records/deals/bulk').set(as(ANISHA)).send({ ids: [id], action: 'update', changes: { amount: null } });
    expect(bulk.status, 'bulk edit bypasses the Closed won rule').toBe(400);
  });

  it('AUD-D3: bulk edit must not move a converted lead out of Qualified (the single-record form refuses this)', async () => {
    const lead = (await api().post('/api/records/leads').set(as(ANISHA)).send({ title: 'Converted lead' }).expect(201)).body.id;
    await api().post(`/api/leads/${lead}/convert`).set(as(ANISHA)).send({ pipelineId: TDC }).expect(201);
    await api().patch(`/api/records/leads/${lead}`).set(as(ANISHA)).send({ status: 'new' }).expect(409);
    const bulk = await api().post('/api/records/leads/bulk').set(as(ANISHA)).send({ ids: [lead], action: 'update', changes: { status: 'new' } });
    expect(bulk.status, 'bulk edit bypasses the converted-lead rule').toBe(409);
  });

  it('AUD-D4: deleting a contact must not leave its open leads pointing at a recycled record without warning', async () => {
    const c = (await api().post('/api/records/contacts').set(as(ANISHA)).send({ firstName: 'Orphan', email: 'orphan@school.example' }).expect(201)).body.id;
    const lead = (await api().post('/api/records/leads').set(as(ANISHA)).send({ title: 'Orphan lead', contactId: c }).expect(201)).body.id;
    const del = await api().delete(`/api/records/contacts/${c}`).set(as(ANISHA));
    const l = (await api().get(`/api/records/leads/${lead}`).set(as(ANISHA))).body;
    // Either the delete is refused / warned (409) or the lead stops pointing at it.
    expect(del.status === 409 || l.record.contactId === null, `delete returned ${del.status}; lead still points at deleted contact ${l.record.contactId}`).toBe(true);
    expect(del.body.message).toContain('linked to 1 lead');
    expect(del.body.details.linked).toEqual({ lead: 1 });
    // After the warning the person can still delete it, and a restore brings the link back as it was.
    await api().delete(`/api/records/contacts/${c}?confirmLinked=1`).set(as(ANISHA)).expect(204);
    await api().post(`/api/records/contacts/${c}/restore`).set(as(ANISHA)).expect(204);
    expect((await api().get(`/api/records/leads/${lead}`).set(as(ANISHA))).body.record.contactId).toBe(c);
  });

  it('AUD-D5: the deal board must show every deal (or say it is cut) once a pipeline passes 2,000 deals', async () => {
    const old = new Date('2025-01-01T00:00:00Z');
    const rows = Array.from({ length: 2000 }, (_, i) => ({ id: newId(), orgId: ORG, name: `Old closed deal ${i}`, pipelineId: TDC, stageId: S.won, amount: '1000', amountInr: '1000', currency: 'INR', ownerId: ANISHA, stageEnteredAt: old, createdBy: ANISHA, updatedBy: ANISHA }));
    for (let i = 0; i < rows.length; i += 500) await env.db.insert(schema.deals).values(rows.slice(i, i + 500) as never);
    const fresh = (await api().post('/api/records/deals').set(as(ANISHA)).send({ name: 'Brand new deal', pipelineId: TDC, amount: 777 }).expect(201)).body.id;
    const board = (await api().get(`/api/pipelines/${TDC}/board`).set(as(ANISHA)).expect(200)).body;
    const ids = board.stages.flatMap((st: { deals: { id: string }[] }) => st.deals.map((d) => d.id));
    expect(ids.includes(fresh), `board returned ${ids.length} deals and silently left out today's new deal`).toBe(true);
    const won = board.stages.find((st: { id: string }) => st.id === S.won);
    expect(won.count, 'the column says how many deals it holds in all').toBeGreaterThanOrEqual(2000);
    expect(won.more, 'and how many are not shown as cards').toBe(won.count - won.deals.length);
    expect(won.total, 'the column total covers every deal, not only the cards').toBeGreaterThanOrEqual(2_000_000);
  });
});

describe('Authorisation (audit section 5)', () => {
  it('AUD-S1: an Org Admin must not be able to make themselves Super Admin', async () => {
    const r = await api().patch(`/api/users/${U.orgAdmin}`).set(as(U.orgAdmin)).send({ roleId: ROLE.superAdmin });
    expect(r.status, 'Org Admin promoted themselves to Super Admin').toBe(403);
  });

  it('AUD-S2: an Org Admin must not be able to reset a Super Admin\'s password', async () => {
    const r = await api().post('/api/users/00000000-0000-7000-8000-000000000502/password').set(as(U.orgAdmin)); // Shrayansh, Super Admin
    expect(r.status, 'Org Admin received a working temporary password for a Super Admin').toBe(403);
  });

  it('AUD-S1/S2 follow-up: Org Admins still manage everyone else; only Super Admins hand out Super Admin', async () => {
    await api().post('/api/users').set(as(U.orgAdmin)).send({ name: 'Would-be boss', email: 'boss@suraasa.com', roleId: ROLE.superAdmin }).expect(403);
    const id = (await api().post('/api/users').set(as(U.orgAdmin)).send({ name: 'New rep', email: 'newrep@suraasa.com', roleId: ROLE.rep }).expect(201)).body.id;
    await api().patch(`/api/users/${id}`).set(as(U.orgAdmin)).send({ roleId: ROLE.salesManager }).expect(200);
    await api().post(`/api/users/${id}/password`).set(as(U.orgAdmin)).expect(200);
    await api().patch('/api/users/00000000-0000-7000-8000-000000000502').set(as(U.orgAdmin)).send({ name: 'Renamed' }).expect(403);
    await api().post('/api/users/00000000-0000-7000-8000-000000000502/deactivate').set(as(U.orgAdmin)).send({}).expect(403);
    await api().patch(`/api/users/${id}`).set(as(ANISHA)).send({ roleId: ROLE.superAdmin }).expect(200);
    await api().patch(`/api/users/${id}`).set(as(ANISHA)).send({ roleId: ROLE.rep }).expect(200);
  });

  it('AUD-S3: a Sales Rep cannot see deals outside their team (control: should pass)', async () => {
    const other = (await api().post('/api/records/deals').set(as(ANISHA)).send({ name: 'Secret deal', pipelineId: TDC, amount: 99 }).expect(201)).body.id;
    await api().get(`/api/records/deals/${other}`).set(as(U.rep1)).expect(404);
    const list = await api().get('/api/records/deals?q=Secret').set(as(U.rep1)).expect(200);
    expect(list.body.total).toBe(0);
  });

  it('AUD-S4: a Sales Rep must not be able to attach tasks to deals they cannot see', async () => {
    const other = (await api().post('/api/records/deals').set(as(ANISHA)).send({ name: 'Hidden deal for task', pipelineId: TDC }).expect(201)).body.id;
    const r = await api().post('/api/tasks').set(as(U.rep1)).send({ subject: 'Snoop', links: [{ objectType: 'deal', recordId: other }] });
    expect(r.status, 'task linked to an invisible deal').not.toBe(201);
    // Their own records still link fine.
    const mine = (await api().post('/api/records/contacts').set(as(U.rep1)).send({ firstName: 'Linkable' }).expect(201)).body.id;
    await api().post('/api/tasks').set(as(U.rep1)).send({ subject: 'Call back', links: [{ objectType: 'contact', recordId: mine }] }).expect(201);
  });

  it('AUD-S5: a Sales Rep cannot change pipelines, users or integrations (control: should pass)', async () => {
    await api().post('/api/pipelines').set(as(U.rep1)).send({ name: 'X', productId: '00000000-0000-7000-8000-000000000201' }).expect(403);
    await api().post(`/api/users/${ANISHA}/password`).set(as(U.rep1)).expect(403);
    await api().get('/api/integrations').set(as(U.rep1)).expect(403);
    await api().get('/api/audit').set(as(U.rep1)).expect(403);
  });

  it('AUD-S6: Sales Rep cannot delete records at all (control: should pass)', async () => {
    const mine = (await api().post('/api/records/contacts').set(as(U.rep1)).send({ firstName: 'Mine' }).expect(201)).body.id;
    await api().delete(`/api/records/contacts/${mine}`).set(as(U.rep1)).expect(403);
  });

  it('AUD-S7: unknown or missing session is refused everywhere (control: should pass)', async () => {
    for (const p of ['/api/records/contacts', '/api/users/options', '/api/tasks', '/api/reports', '/api/integrations']) await api().get(p).expect(401);
    await api().get('/api/health').expect(200);
    await api().get('/api/integrations/cron').expect((r) => { if (![401, 403, 503].includes(r.status)) throw new Error(`cron answered ${r.status}`); });
  });
});

describe('Scope of duplicate warnings (audit section 5)', () => {
  it('AUD-S8: a duplicate warning does not show the name of a contact the person may not see', async () => {
    // The standard roles see every contact; a custom role limited to its own contacts must not learn other names.
    const role = newId();
    const user = newId();
    await env.db.insert(schema.roles).values({ id: role, orgId: ORG, name: 'Own contacts only', isSystem: false });
    await env.db.insert(schema.rolePermissions).values(['view', 'create'].map((action) => ({ orgId: ORG, roleId: role, objectKey: 'contact', action: action as 'view', scope: 'own' as const })));
    await env.db.insert(schema.users).values({ id: user, orgId: ORG, email: 'ownonly@suraasa.com', name: 'Own Only', status: 'active' });
    await env.db.insert(schema.userRoles).values({ orgId: ORG, userId: user, roleId: role });
    await api().post('/api/records/contacts').set(as(ANISHA)).send({ firstName: 'Private', lastName: 'Person', email: 'private.person@school.example' }).expect(201);
    const d = (await api().post('/api/records/contacts/duplicates').set(as(user)).send({ email: 'private.person@school.example' }).expect(200)).body;
    expect(d).toHaveLength(1);
    expect(d[0].id).toBeNull();
    expect(d[0].title).not.toContain('Private');
    const mine = (await api().post('/api/records/contacts/duplicates').set(as(ANISHA)).send({ email: 'private.person@school.example' }).expect(200)).body;
    expect(mine[0].title).toBe('Private Person');
  });
});

describe('Input handling (audit section 5)', () => {
  it('AUD-I1: script text in names is stored as text and never interpreted (control: should pass)', async () => {
    const id = (await api().post('/api/records/contacts').set(as(ANISHA)).send({ firstName: '<img src=x onerror=alert(1)>', email: 'xss@school.example' }).expect(201)).body.id;
    const r = await api().get(`/api/records/contacts/${id}`).set(as(ANISHA)).expect(200);
    expect(r.body.record.firstName).toBe('<img src=x onerror=alert(1)>');
  });

  it('AUD-I2: SQL-looking search terms are treated as text (control: should pass)', async () => {
    const r = await api().get(`/api/records/contacts?q=${encodeURIComponent("' OR 1=1 --")}`).set(as(ANISHA)).expect(200);
    expect(r.body.total).toBe(0);
    await api().get(`/api/records/contacts?sort=${encodeURIComponent('id; drop table contacts')}`).set(as(ANISHA)).expect(200);
  });

  it('AUD-I3: CSV export neutralises spreadsheet formulas (control: should pass)', async () => {
    await api().post('/api/records/contacts').set(as(ANISHA)).send({ firstName: '=HYPERLINK("http://evil.example","x")', email: 'formula@school.example' }).expect(201);
    const csv = await api().get('/api/records/contacts/export?q=formula').set(as(ANISHA)).expect(200);
    expect(csv.text).toContain(`"'=HYPERLINK(`);
  });
});

describe('Imports cut off by the time limit (audit section 7)', () => {
  it('AUD-D6: an import still "running" long after it started is shown as stopped, not running for ever', async () => {
    const [ot] = await env.db.select().from(schema.objectTypes).where(eq(schema.objectTypes.key, 'contact')).limit(1);
    const id = newId();
    await env.db.insert(schema.imports).values({ id, orgId: ORG, objectTypeId: ot.id, fileKey: 'upload:big.csv', fileName: 'big.csv', mapping: {}, mode: 'create', status: 'running', rowsTotal: 50000, rowsCreated: 12000, createdBy: ANISHA, createdAt: new Date(Date.now() - 60 * 60 * 1000) });
    const fresh = newId();
    await env.db.insert(schema.imports).values({ id: fresh, orgId: ORG, objectTypeId: ot.id, fileKey: 'upload:new.csv', fileName: 'new.csv', mapping: {}, mode: 'create', status: 'running', rowsTotal: 10, createdBy: ANISHA });
    const r = (await api().get(`/api/imports/${id}`).set(as(ANISHA)).expect(200)).body;
    expect(r.status).toBe('failed');
    expect(r.rowsCreated).toBe(12000);
    expect(r.errors[0].errors[0]).toContain('stopped before it finished');
    expect((await api().get(`/api/imports/${fresh}`).set(as(ANISHA)).expect(200)).body.status, 'a recent import is left alone').toBe('running');
    const list = (await api().get('/api/imports').set(as(ANISHA)).expect(200)).body;
    expect(list.find((x: { id: string }) => x.id === id).status).toBe('failed');
  });
});

describe('Exports on Vercel (audit section 6)', () => {
  it('AUD-P1: a large export comes down in parts, each well under the 4.5 MB response limit, with nothing lost or doubled', async () => {
    const rows = Array.from({ length: 9000 }, (_, i) => ({ id: newId(), orgId: ORG, firstName: `Bulk${i}`, lastName: 'Exportson', email: `bulk${i}@export.example`, ownerId: ANISHA, createdBy: ANISHA, updatedBy: ANISHA }));
    for (let i = 0; i < rows.length; i += 1000) await env.db.insert(schema.contacts).values(rows.slice(i, i + 1000) as never);
    const ids: string[] = [];
    let after = '';
    let parts = 0;
    let headers = 0;
    for (;;) {
      const r = await api().get(`/api/records/contacts/export?q=Exportson&part=1${after ? `&after=${after}` : ''}`).set(as(ANISHA)).expect(200);
      parts++;
      expect(Buffer.byteLength(r.text), 'each part fits in a Vercel response').toBeLessThan(4.5 * 1024 * 1024);
      expect(r.headers['x-row-count']).toBe('9000');
      for (const line of r.text.replace(/^﻿/, '').split('\r\n').filter(Boolean)) {
        if (line.startsWith('Record ID')) headers++;
        else ids.push(line.split(',')[0]);
      }
      after = r.headers['x-next-part'];
      if (!after) break;
    }
    expect(parts).toBe(3);
    expect(headers, 'one header row in the joined file').toBe(1);
    expect(ids.length).toBe(9000);
    expect(new Set(ids).size, 'no row twice').toBe(9000);
  });
});
