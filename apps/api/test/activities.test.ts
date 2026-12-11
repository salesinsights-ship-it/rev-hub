// Notes, calls and meetings logged on records: who can log, see, change and delete them, and what is checked.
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
const TDC = '00000000-0000-7000-8000-000000000301';
const ROLE = { salesManager: '00000000-0000-7000-8000-000000000403', manager: '00000000-0000-7000-8000-000000000404', rep: '00000000-0000-7000-8000-000000000405', readOnly: '00000000-0000-7000-8000-000000000406' };
const U = { lead: 'e0000000-0000-7000-8000-000000000001', rep1: 'e0000000-0000-7000-8000-000000000002', rep2: 'e0000000-0000-7000-8000-000000000003', ro: 'e0000000-0000-7000-8000-000000000004', mgr: 'e0000000-0000-7000-8000-000000000005', outsider: 'e0000000-0000-7000-8000-000000000006' };
const TEAM = 'f0000000-0000-7000-8000-000000000001';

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
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

let contact = '';
let deal = '';
let lead = '';
let hiddenDeal = '';

beforeAll(async () => {
  env = await freshDatabase();
  const add = async (id: string, name: string, roleId: string) => {
    await env.db.insert(schema.users).values({ id, orgId: ORG, email: `${name}@suraasa.com`, name, status: 'active' });
    await env.db.insert(schema.userRoles).values({ orgId: ORG, userId: id, roleId });
  };
  await add(U.lead, 'Sales Lead', ROLE.salesManager);
  await add(U.rep1, 'Rep One', ROLE.rep);
  await add(U.rep2, 'Rep Two', ROLE.rep);
  await add(U.ro, 'Read Only', ROLE.readOnly);
  await add(U.mgr, 'Manager', ROLE.manager);
  await add(U.outsider, 'Outsider', ROLE.rep);
  await env.db.insert(schema.teams).values({ id: TEAM, orgId: ORG, name: 'North' });
  await env.db.insert(schema.teamMembers).values([U.lead, U.rep1, U.rep2].map((userId) => ({ orgId: ORG, teamId: TEAM, userId })));
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();

  contact = (await api().post('/api/records/contacts').set(as(U.rep1)).send({ firstName: 'Asha', lastName: 'Rao' }).expect(201)).body.id;
  deal = (await api().post('/api/records/deals').set(as(U.rep1)).send({ name: 'Greenwood TDC', pipelineId: TDC, amount: 50000 }).expect(201)).body.id;
  lead = (await api().post('/api/records/leads').set(as(U.rep1)).send({ title: 'Greenwood enquiry' }).expect(201)).body.id;
  hiddenDeal = (await api().post('/api/records/deals').set(as(ADMIN)).send({ name: 'Board-level deal', pipelineId: TDC }).expect(201)).body.id;
});
afterAll(async () => { await app?.close(); await env?.drop(); });

describe('logging', () => {
  it('logs a note, a call and a meeting on a record and lists them newest first, with the author', async () => {
    const note = await api().post('/api/activities').set(as(U.rep1)).send({ type: 'note', recordType: 'contacts', recordId: contact, body: 'Principal wants a demo after exams.', occurredAt: minutesAgo(60) }).expect(201);
    const call = await api().post('/api/activities').set(as(U.rep1)).send({ type: 'call', recordType: 'contacts', recordId: contact, outcome: 'connected', direction: 'outbound', durationMinutes: 12, body: 'Agreed on 15 Dec.', occurredAt: minutesAgo(30) }).expect(201);
    const meeting = await api().post('/api/activities').set(as(U.rep1)).send({ type: 'meeting', recordType: 'contacts', recordId: contact, subject: 'Demo at school', durationMinutes: 45, location: 'Greenwood, Sarjapur', occurredAt: new Date(Date.now() + 7 * 86_400_000).toISOString() }).expect(201);

    const r = await api().get(`/api/activities?recordType=contacts&recordId=${contact}`).set(as(U.rep1)).expect(200);
    expect(r.body.map((a: { id: string }) => a.id)).toEqual([meeting.body.id, call.body.id, note.body.id]);
    expect(r.body[1]).toMatchObject({ type: 'call', outcome: 'connected', direction: 'outbound', durationMinutes: 12, body: 'Agreed on 15 Dec.', createdBy: U.rep1, createdByName: 'Rep One', can: { edit: true, delete: true } });
    expect(r.body[0]).toMatchObject({ type: 'meeting', subject: 'Demo at school', location: 'Greenwood, Sarjapur', durationMinutes: 45 });
    expect(r.body[2]).toMatchObject({ type: 'note', body: 'Principal wants a demo after exams.', edited: false });

    const calls = await api().get(`/api/activities?recordType=contacts&recordId=${contact}&type=call`).set(as(U.rep1)).expect(200);
    expect(calls.body).toHaveLength(1);
  });

  it('works on leads and deals too, and defaults the time to now', async () => {
    const before = Date.now();
    await api().post('/api/activities').set(as(U.rep1)).send({ type: 'note', recordType: 'deals', recordId: deal, body: 'Budget approved.' }).expect(201);
    await api().post('/api/activities').set(as(U.rep1)).send({ type: 'call', recordType: 'leads', recordId: lead, outcome: 'no_answer' }).expect(201);
    const d = await api().get(`/api/activities?recordType=deals&recordId=${deal}`).set(as(U.rep1)).expect(200);
    expect(new Date(d.body[0].occurredAt).getTime()).toBeGreaterThanOrEqual(before - 1000);
    const l = await api().get(`/api/activities?recordType=leads&recordId=${lead}`).set(as(U.rep1)).expect(200);
    expect(l.body[0]).toMatchObject({ type: 'call', outcome: 'no_answer', direction: 'outbound', durationMinutes: null });
  });

  it('keeps activities separate from tasks', async () => {
    const tasks = await api().get(`/api/tasks?recordType=contacts&recordId=${contact}`).set(as(U.rep1)).expect(200);
    expect(tasks.body).toEqual([]);
  });

  it('refuses incomplete or wrong input with a plain message', async () => {
    const post = (b: object) => api().post('/api/activities').set(as(U.rep1)).send({ recordType: 'contacts', recordId: contact, ...b });
    expect((await post({ type: 'note', body: '   ' }).expect(400)).body.message).toMatch(/Write the note/);
    expect((await post({ type: 'call' }).expect(400)).body.message).toMatch(/how the call went/);
    expect((await post({ type: 'call', outcome: 'great' }).expect(400)).body.message).toMatch(/how the call went/);
    expect((await post({ type: 'call', outcome: 'connected', durationMinutes: -5 }).expect(400)).body.message).toMatch(/whole number of minutes/);
    expect((await post({ type: 'call', outcome: 'connected', durationMinutes: 2000 }).expect(400)).body.message).toMatch(/up to 24 hours/);
    expect((await post({ type: 'call', outcome: 'connected', direction: 'sideways' }).expect(400)).body.message).toMatch(/outgoing or incoming/);
    expect((await post({ type: 'meeting' }).expect(400)).body.message).toMatch(/title/);
    expect((await post({ type: 'note', body: 'x', occurredAt: new Date(Date.now() + 86_400_000).toISOString() }).expect(400)).body.message).toMatch(/future/);
    expect((await post({ type: 'note', body: 'x', occurredAt: 'yesterday-ish' }).expect(400)).body.message).toMatch(/not a valid date/);
    expect((await post({ type: 'email', body: 'x' }).expect(400)).body.message).toMatch(/note, a call, a meeting, WhatsApp or LinkedIn/);
    expect((await post({ type: 'note', body: 'x'.repeat(20_001) }).expect(400)).body.message).toMatch(/up to 20,000/);
    await api().post('/api/activities').set(as(U.rep1)).send({ type: 'note', body: 'x', recordType: 'products', recordId: contact }).expect(400);
    await api().post('/api/activities').set(as(U.rep1)).send({ type: 'note', body: 'x', recordType: 'contacts', recordId: 'nope' }).expect(404);
  });
});

describe('who can do what', () => {
  let callId = '';
  beforeAll(async () => {
    callId = (await api().post('/api/activities').set(as(U.rep1)).send({ type: 'call', recordType: 'contacts', recordId: contact, outcome: 'busy' }).expect(201)).body.id;
  });

  it('everyone who can see the record sees what was logged on it', async () => {
    for (const u of [U.rep2, U.ro, U.mgr, U.lead, U.outsider, ADMIN]) {
      const r = await api().get(`/api/activities?recordType=contacts&recordId=${contact}`).set(as(u)).expect(200);
      expect(r.body.some((a: { id: string }) => a.id === callId)).toBe(true);
    }
  });

  it('only shows edit and delete to the author and admins', async () => {
    const pick = async (u: string) => (await api().get(`/api/activities?recordType=contacts&recordId=${contact}`).set(as(u)).expect(200)).body.find((a: { id: string }) => a.id === callId).can;
    expect(await pick(U.rep1)).toEqual({ edit: true, delete: true });
    expect(await pick(ADMIN)).toEqual({ edit: true, delete: true });
    expect(await pick(U.rep2)).toEqual({ edit: false, delete: false });
    expect(await pick(U.lead)).toEqual({ edit: false, delete: false });
  });

  it('Read Only and Manager roles cannot log', async () => {
    for (const u of [U.ro, U.mgr]) {
      const r = await api().post('/api/activities').set(as(u)).send({ type: 'note', recordType: 'contacts', recordId: contact, body: 'Hi' }).expect(403);
      expect(r.body.message).toMatch(/cannot log activities/);
    }
  });

  it('nobody can log on, or read the log of, a record they cannot see', async () => {
    await api().post('/api/activities').set(as(U.rep1)).send({ type: 'note', recordType: 'deals', recordId: hiddenDeal, body: 'Snoop' }).expect(404);
    await api().get(`/api/activities?recordType=deals&recordId=${hiddenDeal}`).set(as(U.rep1)).expect(404);
    // The team's deal is visible to a teammate, but not to a rep outside the team.
    await api().get(`/api/activities?recordType=deals&recordId=${deal}`).set(as(U.rep2)).expect(200);
    await api().get(`/api/activities?recordType=deals&recordId=${deal}`).set(as(U.outsider)).expect(404);
  });

  it('activities on a record someone cannot see cannot be changed or deleted by guessing the id', async () => {
    const id = (await api().post('/api/activities').set(as(ADMIN)).send({ type: 'note', recordType: 'deals', recordId: hiddenDeal, body: 'Board notes' }).expect(201)).body.id;
    await api().patch(`/api/activities/${id}`).set(as(U.rep1)).send({ body: 'Changed' }).expect(404);
    await api().delete(`/api/activities/${id}`).set(as(U.rep1)).expect(404);
  });

  it('the author can edit; others cannot; an admin can', async () => {
    await api().patch(`/api/activities/${callId}`).set(as(U.rep2)).send({ outcome: 'connected' }).expect(403);
    await api().patch(`/api/activities/${callId}`).set(as(U.lead)).send({ outcome: 'connected' }).expect(403);
    await api().patch(`/api/activities/${callId}`).set(as(U.rep1)).send({ outcome: 'connected', durationMinutes: 8, body: 'Got through second time.' }).expect(204);
    await api().patch(`/api/activities/${callId}`).set(as(ADMIN)).send({ body: 'Got through on the second try.' }).expect(204);
    const r = await api().get(`/api/activities?recordType=contacts&recordId=${contact}`).set(as(U.rep1)).expect(200);
    expect(r.body.find((a: { id: string }) => a.id === callId)).toMatchObject({ outcome: 'connected', durationMinutes: 8, body: 'Got through on the second try.', createdBy: U.rep1 });
  });

  it('an edit is checked like a new entry, and cannot change the type or the record', async () => {
    await api().patch(`/api/activities/${callId}`).set(as(U.rep1)).send({ outcome: 'meh' }).expect(400);
    await api().patch(`/api/activities/${callId}`).set(as(U.rep1)).send({ type: 'note' }).expect(400);
    await api().patch(`/api/activities/${callId}`).set(as(U.rep1)).send({ recordId: deal, objectType: 'deal' }).expect(204);
    const onDeal = await api().get(`/api/activities?recordType=deals&recordId=${deal}`).set(as(U.rep1)).expect(200);
    expect(onDeal.body.some((a: { id: string }) => a.id === callId)).toBe(false);
    const note = (await api().post('/api/activities').set(as(U.rep1)).send({ type: 'note', recordType: 'contacts', recordId: contact, body: 'Keep me' }).expect(201)).body.id;
    await api().patch(`/api/activities/${note}`).set(as(U.rep1)).send({ body: '' }).expect(400);
  });

  it('the author or an admin can delete, and deleted entries disappear from the log', async () => {
    const mine = (await api().post('/api/activities').set(as(U.rep2)).send({ type: 'note', recordType: 'contacts', recordId: contact, body: 'Typo note' }).expect(201)).body.id;
    await api().delete(`/api/activities/${mine}`).set(as(U.rep1)).expect(403);
    await api().delete(`/api/activities/${mine}`).set(as(U.rep2)).expect(204);
    await api().delete(`/api/activities/${callId}`).set(as(ADMIN)).expect(204);
    const r = await api().get(`/api/activities?recordType=contacts&recordId=${contact}`).set(as(U.rep1)).expect(200);
    expect(r.body.map((a: { id: string }) => a.id)).not.toContain(mine);
    expect(r.body.map((a: { id: string }) => a.id)).not.toContain(callId);
    await api().delete(`/api/activities/${mine}`).set(as(U.rep2)).expect(404);
  });

  it('records every change in the audit log', async () => {
    const rows = await env.db.select().from(schema.auditLog);
    const actions = rows.filter((r) => r.objectType === 'activity').map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['note.create', 'call.create', 'meeting.create', 'call.update', 'note.delete', 'call.delete']));
  });

  it('signed-out requests are refused', async () => {
    await api().get(`/api/activities?recordType=contacts&recordId=${contact}`).expect(401);
    await api().post('/api/activities').send({ type: 'note', recordType: 'contacts', recordId: contact, body: 'x' }).expect(401);
  });
});
