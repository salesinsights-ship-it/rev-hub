import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import type { SessionReader } from '../src/tokens';

const ORG = '00000000-0000-7000-8000-000000000001';
const ADMIN = '00000000-0000-7000-8000-000000000501';
const ROLE = { salesManager: '00000000-0000-7000-8000-000000000403', manager: '00000000-0000-7000-8000-000000000404', rep: '00000000-0000-7000-8000-000000000405', readOnly: '00000000-0000-7000-8000-000000000406' };
const U = { lead: 'c0000000-0000-7000-8000-000000000001', rep1: 'c0000000-0000-7000-8000-000000000002', rep2: 'c0000000-0000-7000-8000-000000000003', ro: 'c0000000-0000-7000-8000-000000000004', mgr: 'c0000000-0000-7000-8000-000000000005' };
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
  await add(U.lead, 'manager-sales', ROLE.salesManager);
  await add(U.rep1, 'rep1', ROLE.rep);
  await add(U.rep2, 'rep2', ROLE.rep);
  await add(U.ro, 'readonly', ROLE.readOnly);
  await add(U.mgr, 'manager', ROLE.manager);
  await env.db.insert(schema.teams).values({ id: TEAM, orgId: ORG, name: 'North' });
  await env.db.insert(schema.teamMembers).values([U.lead, U.rep1, U.rep2].map((userId) => ({ orgId: ORG, teamId: TEAM, userId })));
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
});
afterAll(async () => { await app?.close(); await env?.drop(); });


const TDC = '00000000-0000-7000-8000-000000000301';
const SURE = '00000000-0000-7000-8000-000000000302';
const run = async (objectType: string, definition: Record<string, unknown>, who = ADMIN, status = 200) =>
  (await api().post('/api/reports/run').set(as(who)).send({ objectType, definition }).expect(status)).body;

describe('reports', () => {
  beforeAll(async () => {
    const deal = (who: string, body: Record<string, unknown>) => api().post('/api/records/deals').set(as(who)).send(body).expect(201);
    await deal(U.rep1, { name: 'A', pipelineId: TDC, amount: 100000, closeDate: '2026-01-10' });
    await deal(U.rep1, { name: 'B', pipelineId: TDC, amount: 50000, closeDate: '2026-02-10' });
    await deal(U.rep2, { name: 'C', pipelineId: SURE, amount: 25000, closeDate: '2026-02-20' });
    await deal(ADMIN, { name: 'D', pipelineId: SURE, closeDate: '2025-06-01' });
  });

  it('counts and adds up records, grouped by a field, with names instead of ids', async () => {
    let r = await run('deals', { measure: { fn: 'count' } });
    expect(r.total).toMatchObject({ value: 4, count: 4 });
    r = await run('deals', { measure: { fn: 'sum', field: 'amountInr' }, groupBy: 'pipelineId' });
    expect(r.rows).toEqual([
      { key: TDC, label: 'TDC', value: 150000, count: 2 },
      { key: SURE, label: 'SURE', value: 25000, count: 2 },
    ]);
    expect(r.measureLabel).toBe('Total of amount in INR');
    r = await run('deals', { measure: { fn: 'count' }, groupBy: 'ownerId', sort: 'label' });
    expect(r.rows.map((x: { label: string }) => x.label)).toEqual(['Anisha Ankita', 'rep1', 'rep2']);
  });

  it('groups dates by month and applies a date range and filters', async () => {
    let r = await run('deals', { measure: { fn: 'count' }, groupBy: 'closeDate', bucket: 'month', dateField: 'closeDate', range: { preset: 'custom', from: '2026-01-01', to: '2026-12-31' } });
    expect(r.rows).toEqual([{ key: '2026-01-01', label: '2026-01-01', value: 1, count: 1 }, { key: '2026-02-01', label: '2026-02-01', value: 2, count: 2 }]);
    r = await run('deals', { measure: { fn: 'avg', field: 'amountInr' }, filters: [{ field: 'pipelineId', op: 'is', value: [TDC] }, { field: 'amountInr', op: 'gt', value: 60000 }] });
    expect(r.total.value).toBe(100000);
    r = await run('deals', { measure: { fn: 'count' }, filters: [{ field: 'amountInr', op: 'is_empty' }] });
    expect(r.total.count).toBe(1);
    r = await run('deals', { measure: { fn: 'count' }, filters: [{ field: 'name', op: 'contains', value: 'a' }] });
    expect(r.total.count).toBe(1);
    r = await run('deals', { measure: { fn: 'count' }, dateField: 'createdAt', range: { preset: 'last_7_days' } });
    expect(r.total.count).toBe(4);
  });

  it('works on custom fields', async () => {
    const f = (await api().post('/api/custom-fields').set(as(ADMIN)).send({ objectType: 'school-branches', label: 'Segment', type: 'dropdown', options: ['K12', 'Pre-school'] }).expect(201)).body;
    const n = (await api().post('/api/custom-fields').set(as(ADMIN)).send({ objectType: 'school-branches', label: 'Teachers', type: 'number' }).expect(201)).body;
    for (const [name, seg, t] of [['S1', 'K12', 40], ['S2', 'K12', 60], ['S3', 'Pre-school', 10], ['S4', null, null]] as const) {
      await api().post('/api/records/school-branches').set(as(ADMIN)).send({ schoolName: name, [f.name]: seg, [n.name]: t }).expect(201);
    }
    const r = await run('school-branches', { measure: { fn: 'sum', field: n.name }, groupBy: f.name });
    expect(r.rows).toEqual([
      { key: 'K12', label: 'K12', value: 100, count: 2 },
      { key: 'Pre-school', label: 'Pre-school', value: 10, count: 1 },
      { key: null, label: '(No value)', value: 0, count: 1 },
    ]);
    const only = await run('school-branches', { measure: { fn: 'max', field: n.name }, filters: [{ field: f.name, op: 'is', value: ['k12'] }] });
    expect(only.total.value).toBe(60);
  });

  it('refuses settings that do not make sense', async () => {
    await run('deals', { measure: { fn: 'sum', field: 'name' } }, ADMIN, 400);
    await run('deals', { measure: { fn: 'count' }, groupBy: 'nope' }, ADMIN, 400);
    await run('deals', { measure: { fn: 'count' }, groupBy: 'name' }, ADMIN, 400);
    await run('deals', { measure: { fn: 'count' }, filters: [{ field: 'amountInr', op: 'contains', value: '1' }] }, ADMIN, 400);
    await run('deals', { measure: { fn: 'count' }, dateField: 'closeDate', range: { preset: 'custom', from: '2026-05-01', to: '2026-01-01' } }, ADMIN, 400);
    await run('deals', { measure: { fn: 'drop table' } }, ADMIN, 400);
  });

  it('only counts what the viewer’s role may see', async () => {
    // Sales reps see their team's deals (rep1, rep2, manager-sales), not the admin's.
    const r = await run('deals', { measure: { fn: 'count' } }, U.rep1);
    expect(r.total.count).toBe(3);
  });

  it('saves, shares, edits and deletes reports, with owner-only changes', async () => {
    const def = { measure: { fn: 'count' }, groupBy: 'pipelineId', chart: 'column' };
    const mine = (await api().post('/api/reports').set(as(U.rep1)).send({ name: 'My deals by pipeline', objectType: 'deals', definition: def }).expect(201)).body.id;
    await api().post('/api/reports').set(as(U.ro)).send({ name: 'Shared', objectType: 'deals', definition: def, visibility: 'everyone' }).expect(403);
    const shared = (await api().post('/api/reports').set(as(U.lead)).send({ name: 'Team pipeline', objectType: 'deals', definition: def, visibility: 'everyone' }).expect(201)).body.id;
    const list = (await api().get('/api/reports').set(as(U.rep2)).expect(200)).body;
    expect(list.map((x: { name: string }) => x.name)).toEqual(['Team pipeline']);
    expect(list[0]).toMatchObject({ canEdit: false, ownerName: 'manager-sales', definition: { chart: 'column', groupBy: 'pipelineId' } });
    await api().get(`/api/reports/${mine}`).set(as(U.rep2)).expect(404);
    await api().patch(`/api/reports/${shared}`).set(as(U.rep2)).send({ name: 'Mine now' }).expect(403);
    await api().patch(`/api/reports/${mine}`).set(as(U.rep1)).send({ name: 'Renamed', definition: { ...def, measure: { fn: 'sum', field: 'amountInr' } } }).expect(204);
    const got = (await api().get(`/api/reports/${mine}`).set(as(U.rep1)).expect(200)).body;
    expect(got).toMatchObject({ name: 'Renamed', canEdit: true, definition: { measure: { fn: 'sum', field: 'amountInr' } } });
    const res = (await api().get(`/api/reports/${mine}/run`).set(as(U.rep1)).expect(200)).body;
    expect(res.rows[0]).toMatchObject({ label: 'TDC', value: 150000 });
    // An admin can tidy up anyone's report.
    await api().patch(`/api/reports/${shared}`).set(as(ADMIN)).send({ description: 'Kept up to date by sales ops' }).expect(204);
    await api().delete(`/api/reports/${mine}`).set(as(U.rep2)).expect(404);
    await api().delete(`/api/reports/${mine}`).set(as(U.rep1)).expect(204);
    await api().get(`/api/reports/${mine}`).set(as(U.rep1)).expect(404);
  });

  it('lists the fields a report can use', async () => {
    const f = (await api().get('/api/reports/fields?objectType=deals').set(as(U.rep1)).expect(200)).body;
    expect(f.find((x: { name: string }) => x.name === 'amountInr')).toMatchObject({ kind: 'number', measurable: true });
    expect(f.find((x: { name: string }) => x.name === 'stageId')).toMatchObject({ kind: 'category', groupable: true, ref: 'stage' });
    expect(f.some((x: { name: string }) => x.name === 'amount')).toBe(false);
  });
});
