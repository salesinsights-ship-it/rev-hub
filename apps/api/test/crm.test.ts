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
const OTHER = '00000000-0000-7000-8000-0000000000ff';
const ANISHA = '00000000-0000-7000-8000-000000000501'; // Super Admin
const MANISH = '00000000-0000-7000-8000-000000000503'; // Super Admin
const ROLE = { orgAdmin: '00000000-0000-7000-8000-000000000402', salesManager: '00000000-0000-7000-8000-000000000403', manager: '00000000-0000-7000-8000-000000000404', rep: '00000000-0000-7000-8000-000000000405', readOnly: '00000000-0000-7000-8000-000000000406' };
const TDC = '00000000-0000-7000-8000-000000000301';
const TDC_PRODUCT = '00000000-0000-7000-8000-000000000201';
const S = { new: '00000000-0000-7000-8000-000000030101', qualified: '00000000-0000-7000-8000-000000030102', won: '00000000-0000-7000-8000-000000030106', lost: '00000000-0000-7000-8000-000000030107' };

const U = { lead: 'a0000000-0000-7000-8000-000000000001', rep1: 'a0000000-0000-7000-8000-000000000002', rep2: 'a0000000-0000-7000-8000-000000000003', rep3: 'a0000000-0000-7000-8000-000000000004', mgr: 'a0000000-0000-7000-8000-000000000005', ro: 'a0000000-0000-7000-8000-000000000006', outsider: 'a0000000-0000-7000-8000-000000000007', restricted: 'a0000000-0000-7000-8000-000000000008' };
const TEAM = 'b0000000-0000-7000-8000-000000000001';
const RESTRICTED_ROLE = '00000000-0000-7000-8000-000000000407';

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

beforeAll(async () => {
  env = await freshDatabase();
  const add = async (id: string, name: string, roleId: string) => {
    await env.db.insert(schema.users).values({ id, orgId: ORG, email: `${name}@suraasa.com`, name, status: 'active' });
    await env.db.insert(schema.userRoles).values({ orgId: ORG, userId: id, roleId });
  };
  await add(U.lead, 'salesmanager', ROLE.salesManager);
  await add(U.rep1, 'rep1', ROLE.rep);
  await add(U.rep2, 'rep2', ROLE.rep);
  await add(U.rep3, 'rep3', ROLE.rep);
  await add(U.mgr, 'manager', ROLE.manager);
  await add(U.ro, 'readonly', ROLE.readOnly);
  await env.db.insert(schema.roles).values({ id: RESTRICTED_ROLE, orgId: ORG, name: 'Restricted', isSystem: false });
  await env.db.insert(schema.rolePermissions).values([
    'school_group', 'school_branch', 'contact', 'lead',
  ].map((objectKey) => ({ orgId: ORG, roleId: RESTRICTED_ROLE, objectKey, action: 'view' as const, scope: 'own' as const })));
  await env.db.insert(schema.rolePermissions).values([
    'school_group', 'school_branch', 'contact',
  ].map((objectKey) => ({ orgId: ORG, roleId: RESTRICTED_ROLE, objectKey, action: 'create' as const, scope: 'own' as const })));
  await env.db.insert(schema.rolePermissions).values({ orgId: ORG, roleId: RESTRICTED_ROLE, objectKey: 'deal', action: 'view', scope: 'team' });
  await add(U.restricted, 'restricted', RESTRICTED_ROLE);
  await env.db.insert(schema.teams).values({ id: TEAM, orgId: ORG, name: 'North' });
  await env.db.insert(schema.teamMembers).values([U.lead, U.rep1, U.rep2].map((userId) => ({ orgId: ORG, teamId: TEAM, userId })));
  await env.db.insert(schema.organizations).values({ id: OTHER, name: 'Other Org', allowedEmailDomains: ['other.example'], settings: {}, timezone: 'UTC', baseCurrency: 'USD', createdAt: new Date(), updatedAt: new Date() });
  await env.db.insert(schema.users).values({ id: U.outsider, orgId: OTHER, email: 'x@other.example', name: 'Outsider', status: 'active' });
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
});
afterAll(async () => { await app?.close(); await env?.drop(); });

describe('Stage 6: user administration', () => {
  let newUser = '';
  it('a super admin invites a user with a role and team, and it is audited', async () => {
    const r = await api().post('/api/users').set(as(ANISHA)).send({ email: 'New.Person@Suraasa.com', name: 'New Person', roleId: ROLE.rep, teamIds: [TEAM] }).expect(201);
    newUser = r.body.id;
    const list = await api().get('/api/users').set(as(ANISHA)).expect(200);
    expect(list.body.find((u: { id: string }) => u.id === newUser)).toMatchObject({ email: 'new.person@suraasa.com', status: 'invited', role: 'Sales Rep', teamIds: [TEAM] });
    const audit = await api().get('/api/audit').set(as(ANISHA)).expect(200);
    expect(audit.body[0]).toMatchObject({ action: 'user.invite', recordId: newUser, actorId: ANISHA });
  });
  it('refuses other domains and duplicates', async () => {
    await api().post('/api/users').set(as(ANISHA)).send({ email: 'a@gmail.com', name: 'A', roleId: ROLE.rep }).expect(400);
    await api().post('/api/users').set(as(ANISHA)).send({ email: 'new.person@suraasa.com', name: 'Again', roleId: ROLE.rep }).expect(409);
  });
  it('only admins manage users, roles and the audit log', async () => {
    for (const u of [U.lead, U.rep1, U.mgr, U.ro]) {
      await api().post('/api/users').set(as(u)).send({ email: 'z@suraasa.com', name: 'Z', roleId: ROLE.rep }).expect(403);
      await api().get('/api/audit').set(as(u)).expect(403);
      await api().patch(`/api/users/${newUser}`).set(as(u)).send({ roleId: ROLE.orgAdmin }).expect(403);
    }
    // Everyone can list names for owner pickers.
    const opts = await api().get('/api/users/options').set(as(U.rep1)).expect(200);
    expect(opts.body.map((u: { name: string }) => u.name)).toContain('rep2');
    expect(opts.body[0]).not.toHaveProperty('email');
  });
  it('changes role and teams', async () => {
    await api().patch(`/api/users/${newUser}`).set(as(ANISHA)).send({ roleId: ROLE.orgAdmin, teamIds: [] }).expect(200);
    const list = await api().get('/api/users').set(as(ANISHA)).expect(200);
    expect(list.body.find((u: { id: string }) => u.id === newUser)).toMatchObject({ role: 'Org Admin', teamIds: [] });
    // The new Org Admin can now manage users.
    await api().get('/api/users').set(as(newUser)).expect(200);
  });
  it('cannot switch off yourself or the last super admin', async () => {
    await api().post(`/api/users/${ANISHA}/deactivate`).set(as(ANISHA)).send({}).expect(400);
    await api().post(`/api/users/${MANISH}/deactivate`).set(as(ANISHA)).send({}).expect(200);
    await api().post(`/api/users/00000000-0000-7000-8000-000000000502/deactivate`).set(as(ANISHA)).send({}).expect(200);
    // Anisha is now the only Super Admin left. An Org Admin cannot touch a Super Admin at all (audit AUD-S1),
    // and Anisha cannot demote herself while she is the last one.
    await api().post(`/api/users/${ANISHA}/deactivate`).set(as(newUser)).send({}).expect(403);
    await api().patch(`/api/users/${ANISHA}`).set(as(newUser)).send({ roleId: ROLE.rep }).expect(403);
    await api().patch(`/api/users/${ANISHA}`).set(as(ANISHA)).send({ roleId: ROLE.rep }).expect(409);
    await api().post(`/api/users/${MANISH}/reactivate`).set(as(ANISHA)).expect(200, { status: 'invited' });
    await api().get('/api/users').set(as('00000000-0000-7000-8000-000000000502')).expect(401);
  });
  it('teams can be created and renamed by admins', async () => {
    const r = await api().post('/api/teams').set(as(ANISHA)).send({ name: 'South' }).expect(201);
    await api().patch(`/api/teams/${r.body.id}`).set(as(ANISHA)).send({ name: 'South India' }).expect(204);
    await api().post('/api/teams').set(as(ANISHA)).send({ name: 'North' }).expect(409);
    const teams = await api().get('/api/teams').set(as(U.rep1)).expect(200);
    expect(teams.body.map((t: { name: string }) => t.name).sort()).toEqual(['North', 'South India']);
  });
});

describe('Stage 7: records and role scopes', () => {
  let group = '', branch = '', contact = '', rep1Contact = '', rep3Deal = '', rep1Deal = '';
  it('creates a school group, branch and contact with clean values', async () => {
    group = (await api().post('/api/records/school-groups').set(as(ANISHA)).send({ name: 'Delhi Public Schools', websiteDomain: 'https://www.dps.example/about' }).expect(201)).body.id;
    branch = (await api().post('/api/records/school-branches').set(as(ANISHA)).send({ schoolName: 'DPS', branchName: 'Noida', schoolGroupId: group, city: 'Noida', state: 'Uttar Pradesh', pinCode: '201301', board: 'CBSE', phone: '0120 456 7890' }).expect(201)).body.id;
    contact = (await api().post('/api/records/contacts').set(as(ANISHA)).send({ firstName: 'Asha', lastName: 'Rao', email: 'Asha@DPS.example', mobile: '98765 43210', designation: 'Principal', primaryBranchId: branch }).expect(201)).body.id;
    const c = await api().get(`/api/records/contacts/${contact}`).set(as(ANISHA)).expect(200);
    expect(c.body.record).toMatchObject({ email: 'asha@dps.example', mobile: '+919876543210', ownerId: ANISHA, originalSource: 'Manual' });
    expect(c.body.refs.school_branch[branch]).toBe('DPS, Noida');
    const g = await api().get(`/api/records/school-groups/${group}`).set(as(ANISHA)).expect(200);
    expect(g.body.record).toMatchObject({ websiteDomain: 'dps.example', branchCount: 1 });
    expect(g.body.related.contacts.map((x: { id: string }) => x.id)).toEqual([contact]);
  });
  it('refuses bad input and duplicates', async () => {
    await api().post('/api/records/contacts').set(as(ANISHA)).send({ email: 'not-an-email' }).expect(400);
    await api().post('/api/records/contacts').set(as(ANISHA)).send({ firstName: 'X', designation: 'Janitor' }).expect(400);
    await api().post('/api/records/contacts').set(as(ANISHA)).send({ firstName: 'X', hacked: 1 }).expect(400);
    await api().post('/api/records/contacts').set(as(ANISHA)).send({ firstName: 'X', primaryBranchId: 'b0000000-0000-7000-8000-00000000dead' }).expect(400);
    await api().post('/api/records/contacts').set(as(ANISHA)).send({ email: 'asha@dps.example' }).expect(409);
    await api().post('/api/records/school-branches').set(as(ANISHA)).send({ schoolName: 'DPS', branchName: 'Noida', pinCode: '201301' }).expect(409);
    const d = await api().post('/api/records/contacts/duplicates').set(as(U.rep1)).send({ mobile: '+91 98765-43210' }).expect(200);
    expect(d.body).toEqual([{ id: contact, title: 'Asha Rao' }]);
  });
  it('searches, filters and pages', async () => {
    const r = await api().get('/api/records/contacts?q=rao&limit=25').set(as(U.ro)).expect(200);
    expect(r.body).toMatchObject({ total: 1, limit: 25 });
    expect((await api().get('/api/records/contacts?q=9876543210').set(as(U.ro)).expect(200)).body.total).toBe(1);
    expect((await api().get(`/api/records/school-branches?board=CBSE&city=Noida`).set(as(U.ro)).expect(200)).body.total).toBe(1);
    await api().get('/api/records/contacts?email=x').set(as(U.ro)).expect(400);
    await api().get('/api/records/widgets').set(as(U.ro)).expect(404);
  });
  it('a sales rep creates and edits only their own records', async () => {
    rep1Contact = (await api().post('/api/records/contacts').set(as(U.rep1)).send({ firstName: 'Ravi', primaryBranchId: branch }).expect(201)).body.id;
    await api().post('/api/records/contacts').set(as(U.rep1)).send({ firstName: 'Given away', ownerId: U.rep2 }).expect(403);
    await api().patch(`/api/records/contacts/${rep1Contact}`).set(as(U.rep1)).send({ designation: 'Director' }).expect(200);
    await api().patch(`/api/records/contacts/${contact}`).set(as(U.rep1)).send({ designation: 'Director' }).expect(403);
    await api().patch(`/api/records/contacts/${rep1Contact}`).set(as(U.rep2)).send({ designation: 'CEO' }).expect(403);
    await api().delete(`/api/records/contacts/${rep1Contact}`).set(as(U.rep1)).expect(403);
    // Original source is admin-only after creation.
    await api().patch(`/api/records/contacts/${rep1Contact}`).set(as(U.rep1)).send({ originalSource: 'Referral' }).expect(403);
    await api().patch(`/api/records/contacts/${rep1Contact}`).set(as(ANISHA)).send({ originalSource: 'Referral' }).expect(200);
  });
  it('a sales manager edits their team’s records, not others', async () => {
    await api().patch(`/api/records/contacts/${rep1Contact}`).set(as(U.lead)).send({ lifecycleStage: 'Lead' }).expect(200);
    await api().patch(`/api/records/contacts/${contact}`).set(as(U.lead)).send({ lifecycleStage: 'Lead' }).expect(403);
  });
  it('managers and read-only users can look but not change', async () => {
    for (const u of [U.mgr, U.ro]) {
      await api().get(`/api/records/contacts/${contact}`).set(as(u)).expect(200);
      await api().post('/api/records/contacts').set(as(u)).send({ firstName: 'No' }).expect(403);
      await api().patch(`/api/records/contacts/${contact}`).set(as(u)).send({ firstName: 'No' }).expect(403);
    }
  });
  it('keeps who changed what', async () => {
    const h = await api().get(`/api/records/contacts/${rep1Contact}/history`).set(as(U.rep1)).expect(200);
    const keys = h.body.rows.map((r: { propertyKey: string }) => r.propertyKey);
    expect(keys).toEqual(expect.arrayContaining(['designation', 'originalSource', 'lifecycleStage']));
    expect(h.body.refs.users[U.lead]).toBe('salesmanager');
  });
  it('deals: reps see their team’s deals only; won and lost need details', async () => {
    rep1Deal = (await api().post('/api/records/deals').set(as(U.rep1)).send({ name: 'DPS Noida TDC', pipelineId: TDC, branchId: branch, contactIds: [rep1Contact] }).expect(201)).body.id;
    rep3Deal = (await api().post('/api/records/deals').set(as(U.rep3)).send({ name: 'Other deal', pipelineId: TDC }).expect(201)).body.id;
    const d = await api().get(`/api/records/deals/${rep1Deal}`).set(as(U.rep2)).expect(200);
    expect(d.body.record).toMatchObject({ stageId: S.new, probability: 10, currency: 'INR' });
    expect(d.body.can).toEqual({ edit: false, delete: false });
    expect(d.body.related.branches[0]).toMatchObject({ id: branch, linkLabel: 'Primary' });
    expect(d.body.related.contacts[0]).toMatchObject({ id: rep1Contact });
    await api().get(`/api/records/deals/${rep3Deal}`).set(as(U.rep1)).expect(404);
    expect((await api().get('/api/records/deals').set(as(U.rep1)).expect(200)).body.total).toBe(1);
    expect((await api().get('/api/records/deals').set(as(U.mgr)).expect(200)).body.total).toBe(2);
    await api().patch(`/api/records/deals/${rep1Deal}`).set(as(U.rep1)).send({ stageId: S.lost }).expect(400);
    await api().patch(`/api/records/deals/${rep1Deal}`).set(as(U.rep1)).send({ stageId: S.won }).expect(400);
    await api().patch(`/api/records/deals/${rep1Deal}`).set(as(U.rep1)).send({ stageId: S.qualified, amount: '150000.5', quantity: 40 }).expect(200);
    await api().patch(`/api/records/deals/${rep1Deal}`).set(as(U.rep1)).send({ stageId: S.won, closeDate: '2026-12-15' }).expect(200);
    const won = await api().get(`/api/records/deals/${rep1Deal}`).set(as(U.rep1)).expect(200);
    expect(won.body.record).toMatchObject({ probability: 100, amount: 150000.5, amountInr: 150000.5 });
    expect(won.body.record.closedAt).toBeTruthy();
    expect(won.body.related.stageHistory.map((h: { toStageId: string }) => h.toStageId)).toEqual([S.new, S.qualified, S.won]);
    // A stage from another pipeline is refused.
    await api().patch(`/api/records/deals/${rep1Deal}`).set(as(U.rep1)).send({ stageId: '00000000-0000-7000-8000-000000030201' }).expect(400);
  });
  it('the deal board groups visible deals by stage', async () => {
    const b = await api().get(`/api/pipelines/${TDC}/board`).set(as(U.rep1)).expect(200);
    expect(b.body.stages.map((s: { name: string }) => s.name)).toEqual(['New', 'Qualified', 'Discovery call', 'Proposal sent', 'Negotiation', 'Closed won', 'Closed lost']);
    expect(b.body.stages.flatMap((s: { deals: { id: string }[] }) => s.deals.map((d) => d.id))).toEqual([rep1Deal]);
    expect(b.body.stages[5].total).toBe(150000.5);
  });
  it('leads: disqualifying needs a reason; converting creates a linked deal', async () => {
    const lead = (await api().post('/api/records/leads').set(as(U.rep1)).send({ title: 'Webinar sign-up', contactId: rep1Contact, branchId: branch, productId: TDC_PRODUCT, originalSource: 'Webinar' }).expect(201)).body.id;
    await api().patch(`/api/records/leads/${lead}`).set(as(U.rep1)).send({ status: 'disqualified' }).expect(400);
    await api().patch(`/api/records/leads/${lead}`).set(as(U.rep1)).send({ status: 'connected' }).expect(200);
    const r = await api().post(`/api/leads/${lead}/convert`).set(as(U.rep1)).send({ amount: 50000 }).expect(201);
    const deal = await api().get(`/api/records/deals/${r.body.dealId}`).set(as(U.rep1)).expect(200);
    expect(deal.body.record).toMatchObject({ name: 'Webinar sign-up', pipelineId: TDC, ownerId: U.rep1, originalSource: 'Webinar', amount: 50000 });
    expect(deal.body.related.branches.map((b: { id: string }) => b.id)).toEqual([branch]);
    expect(deal.body.related.contacts.map((c: { id: string }) => c.id)).toEqual([rep1Contact]);
    const l = await api().get(`/api/records/leads/${lead}`).set(as(U.rep1)).expect(200);
    expect(l.body.record).toMatchObject({ status: 'qualified', convertedDealId: r.body.dealId });
    await api().post(`/api/leads/${lead}/convert`).set(as(U.rep1)).send({}).expect(409);
    await api().patch(`/api/records/leads/${lead}`).set(as(U.rep1)).send({ status: 'new' }).expect(409);
    const queue = await api().get(`/api/records/leads?ownerId=${U.rep1}&status=qualified`).set(as(U.rep1)).expect(200);
    expect(queue.body.total).toBe(1);
  });
  it('links: add a labelled contact to a deal and remove it', async () => {
    const r = await api().post(`/api/records/deals/${rep1Deal}/links`).set(as(U.rep1)).send({ typeId: '00000000-0000-7000-8000-000000000621', toId: contact }).expect(201);
    await api().post(`/api/records/deals/${rep1Deal}/links`).set(as(U.rep1)).send({ typeId: '00000000-0000-7000-8000-000000000621', toId: contact }).expect(409);
    await api().post(`/api/records/deals/${rep1Deal}/links`).set(as(U.rep1)).send({ typeId: '00000000-0000-7000-8000-000000000611', toId: branch }).expect(409); // one primary branch
    const c = await api().get(`/api/records/contacts/${contact}`).set(as(U.rep1)).expect(200);
    expect(c.body.related.deals[0]).toMatchObject({ id: rep1Deal, linkLabel: 'Decision maker' });
    await api().delete(`/api/records/deals/${rep1Deal}/links/${r.body.id}`).set(as(U.rep1)).expect(204);
    await api().post(`/api/records/deals/${rep3Deal}/links`).set(as(U.rep1)).send({ typeId: '00000000-0000-7000-8000-000000000621', toId: contact }).expect(404);
  });
  it('recycle bin: delete and restore keep the group branch count right', async () => {
    await api().delete(`/api/records/school-branches/${branch}`).set(as(U.lead)).expect(403); // owned by Anisha, outside the team
    // The branch still has a contact, so the first try warns (audit AUD-D4); the confirmed delete goes ahead.
    const warn = await api().delete(`/api/records/school-branches/${branch}`).set(as(ANISHA)).expect(409);
    expect(warn.body.details.linked.contact).toBeGreaterThan(0);
    await api().delete(`/api/records/school-branches/${branch}?confirmLinked=1`).set(as(ANISHA)).expect(204);
    await api().get(`/api/records/school-branches/${branch}`).set(as(ANISHA)).expect(404);
    expect((await api().get(`/api/records/school-groups/${group}`).set(as(ANISHA)).expect(200)).body.record.branchCount).toBe(0);
    expect((await api().get('/api/records/school-branches?deleted=1').set(as(ANISHA)).expect(200)).body.total).toBe(1);
    await api().get('/api/records/school-branches?deleted=1').set(as(U.rep1)).expect(403);
    await api().post(`/api/records/school-branches/${branch}/restore`).set(as(ANISHA)).expect(204);
    expect((await api().get(`/api/records/school-groups/${group}`).set(as(ANISHA)).expect(200)).body.record.branchCount).toBe(1);
  });
  it('switching off a leaver hands their records to someone else', async () => {
    const integrationId = '00000000-0000-7000-8000-000000000a01';
    await env.db.insert(schema.customIntegrations).values({
      id: integrationId, orgId: ORG, kind: 'webhook_out', name: 'Leaver webhook', status: 'active',
      config: {}, secretHints: {}, createdBy: U.rep1, updatedBy: U.rep1,
    });
    await env.db.insert(schema.integrationJobs).values({
      orgId: ORG, integrationId, kind: 'webhook.deliver', payload: {}, status: 'pending',
    });
    const r = await api().post(`/api/users/${U.rep1}/deactivate`).set(as(ANISHA)).send({ reassignTo: U.rep2 }).expect(200);
    expect(r.body.moved).toMatchObject({ contacts: 1, deals: 2, leads: 1 });
    expect(r.body.integrationsPaused).toBe(1);
    const [integration] = await env.db.select().from(schema.customIntegrations).where(eq(schema.customIntegrations.id, integrationId));
    expect(integration.status).toBe('paused');
    const [job] = await env.db.select().from(schema.integrationJobs).where(eq(schema.integrationJobs.integrationId, integrationId));
    expect(job.status).toBe('cancelled');
    const c = await api().get(`/api/records/contacts/${rep1Contact}`).set(as(U.rep2)).expect(200);
    expect(c.body.record.ownerId).toBe(U.rep2);
    await api().get('/api/me').set(as(U.rep1)).expect(401);
    await api().post(`/api/users/${U.rep1}/reactivate`).set(as(ANISHA)).expect(200, { status: 'invited' }); // never signed in, so back to invited
  });
  it('related records and linked timelines respect each record type’s view scope', async () => {
    const ownGroup = (await api().post('/api/records/school-groups').set(as(U.restricted)).send({ name: 'Restricted Group' }).expect(201)).body.id;
    const ownBranch = (await api().post('/api/records/school-branches').set(as(U.restricted)).send({ schoolName: 'Restricted School', schoolGroupId: ownGroup }).expect(201)).body.id;
    const ownContact = (await api().post('/api/records/contacts').set(as(U.restricted)).send({ firstName: 'Restricted Contact', primaryBranchId: ownBranch }).expect(201)).body.id;
    const hiddenBranch = (await api().post('/api/records/school-branches').set(as(ANISHA)).send({ schoolName: 'Hidden School', schoolGroupId: ownGroup }).expect(201)).body.id;
    const hiddenContact = (await api().post('/api/records/contacts').set(as(ANISHA)).send({ firstName: 'Hidden Contact', primaryBranchId: hiddenBranch }).expect(201)).body.id;
    const hiddenLead = (await api().post('/api/records/leads').set(as(ANISHA)).send({ title: 'Hidden Lead', contactId: ownContact }).expect(201)).body.id;
    const hiddenDeal = (await api().post('/api/records/deals').set(as(ANISHA)).send({ name: 'Hidden Deal', pipelineId: TDC, contactIds: [ownContact] }).expect(201)).body.id;

    await api().post('/api/activities').set(as(ANISHA)).send({ recordType: 'leads', recordId: hiddenLead, type: 'note', body: 'Hidden lead activity' }).expect(201);
    await api().post('/api/activities').set(as(ANISHA)).send({ recordType: 'deals', recordId: hiddenDeal, type: 'note', body: 'Hidden deal activity' }).expect(201);

    const group = await api().get(`/api/records/school-groups/${ownGroup}`).set(as(U.restricted)).expect(200);
    expect(group.body.related.branches.map((b: { id: string }) => b.id)).toEqual([ownBranch]);
    expect(group.body.related.contacts.map((c: { id: string }) => c.id)).toEqual([ownContact]);
    expect(group.body.related.branches).not.toContainEqual(expect.objectContaining({ id: hiddenBranch }));
    expect(group.body.related.contacts).not.toContainEqual(expect.objectContaining({ id: hiddenContact }));

    const contact = await api().get(`/api/records/contacts/${ownContact}`).set(as(U.restricted)).expect(200);
    expect(contact.body.related.leads).toEqual([]);
    expect(contact.body.related.deals).toEqual([]);

    const timeline = await api().get(`/api/activities?recordType=contacts&recordId=${ownContact}&includeLinked=1`).set(as(U.restricted)).expect(200);
    expect(timeline.body).toEqual([]);
  });
  it('another org sees none of it', async () => {
    await api().get(`/api/records/contacts/${contact}`).set(as(U.outsider, OTHER)).expect(403); // no role there, and the record is not in that org
    await api().get(`/api/records/contacts/${contact}`).set(as(ANISHA, OTHER)).expect(401);
  });
});

describe('Stage 7: pipelines', () => {
  it('everyone sees pipelines; only admins change them', async () => {
    const ps = await api().get('/api/pipelines').set(as(U.ro)).expect(200);
    expect(ps.body.map((p: { name: string }) => p.name)).toEqual(['TDC', 'SURE', 'HIRE', 'CPAT']);
    await api().post(`/api/pipelines/${TDC}/stages`).set(as(U.lead)).send({ name: 'Pilot' }).expect(403);
  });
  it('adds, renames, reorders and removes stages; won and lost stay last', async () => {
    const id = (await api().post(`/api/pipelines/${TDC}/stages`).set(as(ANISHA)).send({ name: 'Pilot', probability: 85 }).expect(201)).body.id;
    let p = (await api().get('/api/pipelines').set(as(ANISHA))).body.find((x: { id: string }) => x.id === TDC);
    expect(p.stages.map((s: { name: string }) => s.name)).toEqual(['New', 'Qualified', 'Discovery call', 'Proposal sent', 'Negotiation', 'Pilot', 'Closed won', 'Closed lost']);
    await api().patch(`/api/stages/${id}`).set(as(ANISHA)).send({ name: 'Paid pilot', probability: 101 }).expect(400);
    await api().patch(`/api/stages/${id}`).set(as(ANISHA)).send({ name: 'Paid pilot' }).expect(204);
    const open = p.stages.filter((s: { state: string }) => s.state === 'open').map((s: { id: string }) => s.id);
    await api().put(`/api/pipelines/${TDC}/stage-order`).set(as(ANISHA)).send({ stageIds: [id, ...open.filter((x: string) => x !== id)] }).expect(204);
    await api().put(`/api/pipelines/${TDC}/stage-order`).set(as(ANISHA)).send({ stageIds: [id] }).expect(400);
    p = (await api().get('/api/pipelines').set(as(ANISHA))).body.find((x: { id: string }) => x.id === TDC);
    expect(p.stages[0].name).toBe('Paid pilot');
    expect(p.stages.at(-1).name).toBe('Closed lost');
    await api().delete(`/api/stages/${S.won}`).set(as(ANISHA)).expect(409);
    await api().delete(`/api/stages/${S.new}`).set(as(ANISHA)).expect(409); // a deal sits there
    await api().delete(`/api/stages/${id}`).set(as(ANISHA)).expect(204);
    p = (await api().get('/api/pipelines').set(as(ANISHA))).body.find((x: { id: string }) => x.id === TDC);
    expect(p.stages.map((s: { position: number }) => s.position)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
  it('creates a new pipeline with the starter stages', async () => {
    const id = (await api().post('/api/pipelines').set(as(ANISHA)).send({ name: 'TDC Renewals', productId: TDC_PRODUCT }).expect(201)).body.id;
    const p = (await api().get('/api/pipelines').set(as(ANISHA))).body.find((x: { id: string }) => x.id === id);
    expect(p.stages).toHaveLength(7);
  });
});
