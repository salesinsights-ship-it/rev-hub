import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, schema } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import type { SessionReader } from '../src/tokens';

const SURAASA = '00000000-0000-7000-8000-000000000001';
const ANISHA = '00000000-0000-7000-8000-000000000501';
const MANISH = '00000000-0000-7000-8000-000000000502';
const REP = '00000000-0000-7000-8000-0000000009aa';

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
const as = (userId: string) => ({ 'x-test-session': `${userId}|${SURAASA}` });

let groupId: string;
let branchId: string;
let pipelineId: string;
let openStageId: string;
let wonStageId: string;
let productId: string;
let cAnishaId: string;
let cRepId: string;
let cEmptyId: string;
let dealHighId: string;
let dealLowId: string;

beforeAll(async () => {
  env = await freshDatabase();
  await env.db.insert(schema.users).values({ id: REP, orgId: SURAASA, email: 'rep@suraasa.com', name: 'A Rep', status: 'active' });
  await env.db.insert(schema.userRoles).values({ orgId: SURAASA, userId: REP, roleId: '00000000-0000-7000-8000-000000000405' });

  const [pl] = await env.db.select().from(schema.pipelines).limit(1);
  pipelineId = pl.id;
  productId = pl.productId;
  const stages = await env.db.select().from(schema.pipelineStages);
  openStageId = stages.find((s) => s.pipelineId === pipelineId && s.state === 'open')!.id;
  wonStageId = stages.find((s) => s.pipelineId === pipelineId && s.state === 'won')!.id;

  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();

  // Create custom contact fields through API
  await request(app.getHttpServer()).post('/api/custom-fields').set(as(ANISHA)).send({
    objectType: 'contacts', label: 'Tier', type: 'dropdown', options: ['Gold', 'Silver'],
  }).expect(201);
  await request(app.getHttpServer()).post('/api/custom-fields').set(as(ANISHA)).send({
    objectType: 'contacts', label: 'Tags', type: 'multi_select', options: ['VIP', 'PrincipalClub'],
  }).expect(201);
  await request(app.getHttpServer()).post('/api/custom-fields').set(as(ANISHA)).send({
    objectType: 'contacts', label: 'Score', type: 'number',
  }).expect(201);
  await request(app.getHttpServer()).post('/api/custom-fields').set(as(ANISHA)).send({
    objectType: 'contacts', label: 'Verified', type: 'checkbox',
  }).expect(201);

  // Isolated fixtures inside throwaway test DB
  groupId = newId();
  branchId = newId();
  cAnishaId = newId();
  cRepId = newId();
  cEmptyId = newId();
  dealHighId = newId();
  dealLowId = newId();

  await env.db.insert(schema.schoolGroups).values({
    id: groupId, orgId: SURAASA, name: 'Lotus Group', ownerId: ANISHA,
  });
  await env.db.insert(schema.schoolBranches).values({
    id: branchId, orgId: SURAASA, schoolName: 'Lotus High', branchName: 'North', schoolGroupId: groupId, city: 'Jaipur', state: 'Rajasthan', ownerId: ANISHA,
  });

  const yesterday = new Date(Date.now() - 86_400_000);
  const oldDate = new Date(Date.now() - 60 * 86_400_000);

  await env.db.insert(schema.contacts).values([
    {
      id: cAnishaId, orgId: SURAASA, firstName: 'Asha', lastName: 'Verma', email: 'asha.verma@suraasa.example',
      lifecycleStage: 'Qualified' as never, leadStatus: 'Qualified', designation: 'Principal',
      primaryBranchId: branchId, ownerId: ANISHA, lastActivityAt: yesterday,
      props: { tier: 'Gold', tags: ['VIP'], score: 90, verified: true },
    },
    {
      id: cRepId, orgId: SURAASA, firstName: 'Rohan', lastName: 'Sen', email: 'rohan.sen@suraasa.example',
      lifecycleStage: 'Subscriber' as never, leadStatus: 'Disqualified', disqualifyReason: 'Budget frozen',
      designation: 'Director', ownerId: REP, createdAt: oldDate, updatedAt: oldDate,
      props: { tier: 'Silver', tags: ['PrincipalClub'], score: 35, verified: false },
    },
    {
      id: cEmptyId, orgId: SURAASA, firstName: 'Mira', lastName: null, email: null,
      lifecycleStage: 'Lead' as never, leadStatus: null, ownerId: MANISH,
      props: {},
    },
  ]);

  const todayIso = new Date().toISOString().slice(0, 10);
  const nextWeekIso = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const pastIso = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);

  await env.db.insert(schema.deals).values([
    {
      id: dealHighId, orgId: SURAASA, name: 'Enterprise Lotus Deal', pipelineId, stageId: wonStageId,
      amount: 250000, currency: 'INR', amountInr: 250000, probability: 100, closeDate: nextWeekIso, ownerId: ANISHA,
    },
    {
      id: dealLowId, orgId: SURAASA, name: 'Starter Rep Deal', pipelineId, stageId: openStageId,
      amount: 25000, currency: 'INR', amountInr: 25000, probability: 20, closeDate: pastIso, ownerId: REP,
    },
  ]);

  await env.db.insert(schema.dealLineItems).values({
    id: newId(), orgId: SURAASA, dealId: dealHighId, productId, description: 'Annual Teacher License',
    quantity: 10, unitPrice: 25000, subtotal: 250000, total: 250000,
  });

  const assocTypes = await env.db.select().from(schema.associationTypes);
  const dcType = assocTypes.find((t) => t.fromType === 'deal' && t.toType === 'contact')!;
  await env.db.insert(schema.associations).values({
    id: newId(), orgId: SURAASA, associationTypeId: dcType.id, fromType: 'deal', fromId: dealHighId, toType: 'contact', toId: cAnishaId,
  });

  const actId = newId();
  await env.db.insert(schema.activities).values({
    id: actId, orgId: SURAASA, type: 'call', subject: 'Intro call', outcome: 'connected', occurredAt: yesterday, ownerId: ANISHA,
  });
  await env.db.insert(schema.activityLinks).values({
    orgId: SURAASA, activityId: actId, objectType: 'contact', recordId: cAnishaId,
  });

  // Tasks for server-side filtering
  await env.db.insert(schema.activities).values([
    {
      id: newId(), orgId: SURAASA, type: 'task', subject: 'Follow up Lotus principal', status: 'open', priority: 'high',
      dueAt: new Date(`${todayIso}T09:00:00Z`), ownerId: ANISHA, metadata: { taskType: 'call' },
    },
    {
      id: newId(), orgId: SURAASA, type: 'task', subject: 'Send brochure PDF', status: 'open', priority: 'low',
      dueAt: new Date(`${todayIso}T10:00:00Z`), ownerId: REP, metadata: { taskType: 'email' },
    },
  ]);
}, 120_000);

afterAll(async () => {
  await app?.close();
  await env?.drop();
});

const queryContacts = (af: unknown, q?: Record<string, string>) =>
  request(app.getHttpServer()).get('/api/records/contacts').set(as(ANISHA)).query({ ...(q ?? {}), af: JSON.stringify(af) });

describe('Advanced Filters & Smart Data Discovery', () => {
  it('returns rich filter-fields metadata including dates, relationships, and custom fields', async () => {
    const res = await request(app.getHttpServer()).get('/api/records/contacts/filter-fields').set(as(ANISHA)).expect(200);
    const names = (res.body as { name: string }[]).map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(['firstName', 'email', 'leadStatus', 'createdAt', 'lastActivityAt', 'rel.schoolGroupId', 'rel.hasDeal', 'props.tier', 'props.tags', 'props.score', 'props.verified']));
  });

  it('supports text operators, wildcard escaping, and empty/non-empty semantics', async () => {
    const starts = await queryContacts({ op: 'and', conditions: [{ field: 'firstName', op: 'starts_with', value: 'ash' }] }).expect(200);
    expect(starts.body.rows.map((r: { id: string }) => r.id)).toEqual([cAnishaId]);

    const notContains = await queryContacts({ op: 'and', conditions: [{ field: 'email', op: 'not_contains', value: 'asha' }] }).expect(200);
    expect(notContains.body.rows.map((r: { id: string }) => r.id)).toEqual(expect.arrayContaining([cRepId, cEmptyId]));
    expect(notContains.body.rows.map((r: { id: string }) => r.id)).not.toContain(cAnishaId);

    const emptyEmail = await queryContacts({ op: 'and', conditions: [{ field: 'email', op: 'is_empty' }] }).expect(200);
    expect(emptyEmail.body.rows.map((r: { id: string }) => r.id)).toEqual([cEmptyId]);
  });

  it('supports nested AND / OR groups and Current User (__me__) token', async () => {
    const af = {
      op: 'and',
      conditions: [
        {
          op: 'or',
          conditions: [
            { field: 'leadStatus', op: 'is', value: 'Disqualified' },
            { field: 'ownerId', op: 'in', value: ['__me__'] },
          ],
        },
        { field: 'firstName', op: 'is_not_empty' },
      ],
    };
    const r = await request(app.getHttpServer()).post('/api/records/contacts/query').set(as(ANISHA)).send({ advancedFilter: af }).expect(200);
    const ids = r.body.rows.map((x: { id: string }) => x.id);
    expect(ids).toEqual(expect.arrayContaining([cAnishaId, cRepId]));
    expect(ids).not.toContain(cEmptyId);
  });

  it('supports custom columns across dropdown, multi_select, number, and checkbox', async () => {
    const r = await queryContacts({
      op: 'and',
      conditions: [
        { field: 'props.tier', op: 'in', value: ['Gold'] },
        { field: 'props.tags', op: 'in', value: ['VIP'] },
        { field: 'props.score', op: 'between', value: 80, value2: 100 },
        { field: 'props.verified', op: 'is_true' },
      ],
    }).expect(200);
    expect(r.body.rows.map((x: { id: string }) => x.id)).toEqual([cAnishaId]);

    const falsy = await queryContacts({ op: 'and', conditions: [{ field: 'props.verified', op: 'is_false' }] }).expect(200);
    expect(falsy.body.rows.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([cRepId, cEmptyId]));
  });

  it('supports relationship filters on contacts and deals, plus CSV export, Deal Board & Forecast', async () => {
    const byGroup = await queryContacts({ op: 'and', conditions: [{ field: 'rel.schoolGroupId', op: 'in', value: [groupId] }] }).expect(200);
    expect(byGroup.body.rows.map((x: { id: string }) => x.id)).toEqual([cAnishaId]);

    const byEng = await queryContacts({
      op: 'and',
      conditions: [
        { field: 'rel.hasDeal', op: 'is_true' },
        { field: 'rel.engagementType', op: 'is', value: 'call' },
        { field: 'lastActivityAt', op: 'yesterday' },
      ],
    }).expect(200);
    expect(byEng.body.rows.map((x: { id: string }) => x.id)).toEqual([cAnishaId]);

    const dealAf = {
      op: 'and',
      conditions: [
        { field: 'rel.hasLineItems', op: 'is_true' },
        { field: 'amountInr', op: 'gte', value: 100000 },
        { field: 'closeDate', op: 'next_n_days', value: 14 },
      ],
    };
    const dealRes = await request(app.getHttpServer()).get('/api/records/deals').set(as(ANISHA)).query({ af: JSON.stringify(dealAf) }).expect(200);
    expect(dealRes.body.rows.map((d: { id: string }) => d.id)).toEqual([dealHighId]);

    const boardRes = await request(app.getHttpServer()).get(`/api/pipelines/${pipelineId}/board`).set(as(ANISHA)).query({ af: JSON.stringify(dealAf) }).expect(200);
    const totalBoard = (boardRes.body.stages as { count: number }[]).reduce((a, s) => a + s.count, 0);
    expect(totalBoard).toBe(1);

    const forecastRes = await request(app.getHttpServer()).get('/api/forecast').set(as(ANISHA)).query({ af: JSON.stringify(dealAf) }).expect(200);
    expect(forecastRes.body.summary.dealCount).toBe(1);
    expect(forecastRes.body.summary.wonAmountInr).toBe(250000);

    const csvRes = await request(app.getHttpServer()).get('/api/records/deals/export').set(as(ANISHA)).query({ af: JSON.stringify(dealAf) }).expect(200);
    expect(csvRes.text).toContain('Enterprise Lotus Deal');
    expect(csvRes.text).not.toContain('Starter Rep Deal');
  });

  it('filters tasks server-side by q, priority, taskType, and __me__', async () => {
    const r = await request(app.getHttpServer()).get('/api/tasks').set(as(ANISHA)).query({
      status: 'open', ownerId: '__me__', priority: 'high', taskType: 'call', q: 'Lotus',
    }).expect(200);
    expect(r.body).toHaveLength(1);
    expect(r.body[0].subject).toBe('Follow up Lotus principal');
  });

  it('persists advanced filter in saved views with rename, duplicate, default toggle & permission limits', async () => {
    const created = await request(app.getHttpServer()).post('/api/records/contacts/views').set(as(ANISHA)).send({
      name: 'VIP Gold',
      visibility: 'everyone',
      isDefault: true,
      filter: { __advanced: { op: 'and', conditions: [{ field: 'props.tier', op: 'is', value: 'Gold' }] } },
    }).expect(201);

    const viewId = created.body.id as string;
    const views1 = await request(app.getHttpServer()).get('/api/records/contacts/views').set(as(ANISHA)).expect(200);
    expect(views1.body.find((v: { id: string }) => v.id === viewId).isDefault).toBe(true);

    // Rename & duplicate as Rep (Read-only/Rep duplicate makes private copy)
    await request(app.getHttpServer()).patch(`/api/views/${viewId}`).set(as(ANISHA)).send({ name: 'VIP Gold Principals' }).expect(204);
    const dup = await request(app.getHttpServer()).post(`/api/views/${viewId}/duplicate`).set(as(REP)).expect(201);
    expect(dup.body.id).toBeTruthy();

    // Rep cannot modify Anisha's view
    await request(app.getHttpServer()).delete(`/api/views/${viewId}`).set(as(REP)).expect(403);
    // Delete duplicate & original cleanly
    await request(app.getHttpServer()).delete(`/api/views/${dup.body.id}`).set(as(REP)).expect(204);
    await request(app.getHttpServer()).delete(`/api/views/${viewId}`).set(as(ANISHA)).expect(204);
  });

  it('enforces role scope strictly and rejects invalid fields, operators, and excessive nesting', async () => {
    // Rep asking for ALL deals via OR cannot bypass team/own deal view scope
    const adminDeals = await request(app.getHttpServer()).get('/api/records/deals').set(as(ANISHA)).query({
      af: JSON.stringify({ op: 'or', conditions: [{ field: 'name', op: 'contains', value: 'Lotus' }, { field: 'name', op: 'contains', value: 'Starter' }] }),
    }).expect(200);
    expect(adminDeals.body.rows.map((r: { id: string }) => r.id)).toEqual(expect.arrayContaining([dealHighId, dealLowId]));

    const repScoped = await request(app.getHttpServer()).get('/api/records/deals').set(as(REP)).query({
      af: JSON.stringify({ op: 'or', conditions: [{ field: 'name', op: 'contains', value: 'Lotus' }, { field: 'name', op: 'contains', value: 'Starter' }] }),
    }).expect(200);
    expect(repScoped.body.rows.map((r: { id: string }) => r.id)).toEqual([dealLowId]);

    // Invalid field / operator / malformed JSON / excessive depth
    await queryContacts({ op: 'and', conditions: [{ field: 'nonexistent_col; DROP TABLE contacts', op: 'is', value: 'x' }] }).expect(400);
    await queryContacts({ op: 'and', conditions: [{ field: 'firstName', op: 'gt', value: '10' }] }).expect(400);
    await request(app.getHttpServer()).get('/api/records/contacts').set(as(ANISHA)).query({ af: '{bad json' }).expect(400);
    await queryContacts({
      op: 'and',
      conditions: [{
        op: 'or',
        conditions: [{
          op: 'and',
          conditions: [{ op: 'or', conditions: [{ field: 'firstName', op: 'is', value: 'Asha' }] }],
        }],
      }],
    }).expect(400);
  });
});
