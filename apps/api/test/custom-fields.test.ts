import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseCsv, schema } from '@crm/db';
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

async function waitForImport(id: string, who = ADMIN) {
  for (let i = 0; i < 100; i++) {
    const r = await api().get(`/api/imports/${id}`).set(as(who)).expect(200);
    if (r.body.status === 'done' || r.body.status === 'failed') return r.body;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error('import did not finish');
}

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


const field = async (body: Record<string, unknown>, who = ADMIN, status = 201) => (await api().post('/api/custom-fields').set(as(who)).send(body).expect(status)).body;

describe('custom fields', () => {
  let size = '', tier = '', boards = '', visited = '';
  it('only admins can add fields, and the field list includes them', async () => {
    await field({ objectType: 'school-branches', label: 'Student strength', type: 'number' }, U.lead, 403);
    await field({ objectType: 'school-branches', label: 'Student strength', type: 'number' }, U.rep1, 403);
    size = (await field({ objectType: 'school-branches', label: 'Student strength', type: 'number', helpText: 'Total students' })).name;
    tier = (await field({ objectType: 'school-branches', label: 'Fee tier', type: 'dropdown', options: ['Budget', 'Mid', 'Premium'], required: false })).name;
    boards = (await field({ objectType: 'school-branches', label: 'Also teaches', type: 'multi_select', options: 'IGCSE\nA levels\nIB DP' })).name;
    visited = (await field({ objectType: 'school-branches', label: 'Visited', type: 'checkbox' })).name;
    expect(size).toBe('props.student_strength');
    const fields = await api().get('/api/records/school-branches/fields').set(as(U.rep1)).expect(200);
    expect(fields.body.find((f: { name: string }) => f.name === tier)).toMatchObject({ label: 'Fee tier', type: 'dropdown', values: ['Budget', 'Mid', 'Premium'], custom: true });
    expect(fields.body.find((f: { name: string }) => f.name === 'schoolName')).toMatchObject({ custom: false });
  });
  it('refuses bad definitions', async () => {
    await field({ objectType: 'school-branches', label: 'City', type: 'text' }, ADMIN, 409);
    await field({ objectType: 'school-branches', label: 'student strength', type: 'text' }, ADMIN, 409);
    await field({ objectType: 'school-branches', label: 'X', type: 'colour' }, ADMIN, 400);
    await field({ objectType: 'school-branches', label: 'Empty dropdown', type: 'dropdown', options: [] }, ADMIN, 400);
    await field({ objectType: 'tasks', label: 'Nope', type: 'text' }, ADMIN, 404);
  });
  let id = '';
  it('saves, checks and shows custom values on records, with history', async () => {
    const r = await api().post('/api/records/school-branches').set(as(U.rep1)).send({ schoolName: 'Custom School', city: 'Pune', [size]: '1,250', [tier]: 'premium', [boards]: 'IGCSE; IB DP', [visited]: 'yes' }).expect(201);
    id = r.body.id;
    const got = await api().get(`/api/records/school-branches/${id}`).set(as(U.rep1)).expect(200);
    expect(got.body.record.props).toEqual({ student_strength: 1250, fee_tier: 'Premium', also_teaches: ['IGCSE', 'IB DP'], visited: true });
    await api().post('/api/records/school-branches').set(as(U.rep1)).send({ schoolName: 'Bad', [tier]: 'Luxury' }).expect(400);
    await api().post('/api/records/school-branches').set(as(U.rep1)).send({ schoolName: 'Bad', [size]: 'many' }).expect(400);
    await api().post('/api/records/school-branches').set(as(U.rep1)).send({ schoolName: 'Bad', 'props.unknown_thing': 'x' }).expect(400);
    // A partial update keeps the other values; clearing one removes it.
    await api().patch(`/api/records/school-branches/${id}`).set(as(U.rep1)).send({ [size]: 1300, [visited]: null }).expect(200);
    const after = await api().get(`/api/records/school-branches/${id}`).set(as(U.rep1)).expect(200);
    expect(after.body.record.props).toEqual({ student_strength: 1300, fee_tier: 'Premium', also_teaches: ['IGCSE', 'IB DP'] });
    const h = await api().get(`/api/records/school-branches/${id}/history`).set(as(U.rep1)).expect(200);
    expect(h.body.rows.map((x: { propertyKey: string }) => x.propertyKey).sort()).toEqual([size, visited].sort());
    expect(h.body.rows.find((x: { propertyKey: string }) => x.propertyKey === size)).toMatchObject({ oldValue: 1250, newValue: 1300 });
  });
  it('filters and sorts lists on custom fields, and saved views keep them', async () => {
    await api().post('/api/records/school-branches').set(as(U.rep1)).send({ schoolName: 'Small School', [size]: 200, [tier]: 'Budget', [boards]: ['IB DP'] }).expect(201);
    let r = await api().get(`/api/records/school-branches?${encodeURIComponent(tier)}=Premium`).set(as(U.rep1)).expect(200);
    expect(r.body.rows.map((x: { schoolName: string }) => x.schoolName)).toEqual(['Custom School']);
    r = await api().get(`/api/records/school-branches?${encodeURIComponent(boards)}=IB%20DP&sort=${encodeURIComponent(size)}&dir=asc`).set(as(U.rep1)).expect(200);
    expect(r.body.rows.map((x: { schoolName: string }) => x.schoolName)).toEqual(['Small School', 'Custom School']);
    r = await api().get(`/api/records/school-branches?${encodeURIComponent(tier)}=none`).set(as(U.rep1)).expect(200);
    expect(r.body.rows.every((x: { props: Record<string, unknown> }) => !x.props.fee_tier)).toBe(true);
    const v = await api().post('/api/records/school-branches/views').set(as(U.rep1)).send({ name: 'Premium', filter: { [tier]: 'Premium' }, sort: { key: size, dir: 'desc' }, columns: ['name', size] }).expect(201);
    const views = await api().get('/api/records/school-branches/views').set(as(U.rep1)).expect(200);
    expect(views.body.find((x: { id: string }) => x.id === v.body.id)).toMatchObject({ filter: { [tier]: 'Premium' }, columns: ['name', size] });
  });
  it('bulk edits a custom field', async () => {
    const r = await api().post('/api/records/school-branches/bulk').set(as(ADMIN)).send({ action: 'update', ids: [id], changes: { [tier]: 'Mid' } }).expect(200);
    expect(r.body.affected).toBe(1);
    const got = await api().get(`/api/records/school-branches/${id}`).set(as(ADMIN)).expect(200);
    expect(got.body.record.props).toMatchObject({ fee_tier: 'Mid', student_strength: 1300 });
  });
  it('exports and imports custom fields', async () => {
    const csv = (await api().get('/api/records/school-branches/export?q=Custom').set(as(ADMIN)).expect(200)).text;
    const rows = parseCsv(csv.replace(/^﻿/, ''));
    const head = rows[0];
    const row = rows[1];
    expect(row[head.indexOf('Student strength')]).toBe('1300');
    expect(row[head.indexOf('Also teaches')]).toBe('IGCSE; IB DP');
    const file = 'School,Strength,Tier,Visited,Since\nImported One,900,premium,Y,25/12/2026\nImported Two,lots,Mid,,\n';
    const pv = await api().post('/api/imports/preview').set(as(ADMIN)).send({ objectType: 'school-branches', csv: 'School,Fee tier\n' }).expect(200);
    expect(pv.body.suggest['Fee tier']).toBe(tier);
    const since = (await field({ objectType: 'school-branches', label: 'Customer since', type: 'date' })).name;
    const r = await api().post('/api/imports').set(as(ADMIN)).send({ objectType: 'school-branches', fileName: 'custom.csv', csv: file, mapping: { School: 'schoolName', Strength: size, Tier: tier, Visited: visited, Since: since } }).expect(201);
    const done = await waitForImport(r.body.id);
    expect(done).toMatchObject({ rowsCreated: 1, rowsFailed: 1 });
    expect(done.errors[0].errors[0]).toMatch(/Student strength must be a number/);
    const list = await api().get('/api/records/school-branches?q=Imported').set(as(ADMIN)).expect(200);
    expect(list.body.rows[0].props).toEqual({ student_strength: 900, fee_tier: 'Premium', visited: true, customer_since: '2026-12-25' });
  });
  it('required fields are needed on new records; archiving hides a field but keeps its values', async () => {
    const f = await field({ objectType: 'contacts', label: 'Preferred language', type: 'dropdown', options: ['English', 'Hindi'], required: true });
    await api().post('/api/records/contacts').set(as(U.rep1)).send({ email: 'needs.lang@example.com' }).expect(400);
    const c = await api().post('/api/records/contacts').set(as(U.rep1)).send({ email: 'has.lang@example.com', [f.name]: 'Hindi' }).expect(201);
    await api().patch(`/api/custom-fields/${f.id}`).set(as(ADMIN)).send({ label: 'Language', options: ['English', 'Hindi', 'Tamil'], required: false }).expect(204);
    await api().patch(`/api/custom-fields/${f.id}`).set(as(U.lead)).send({ label: 'Nope' }).expect(403);
    await api().post(`/api/custom-fields/${f.id}/archive`).set(as(ADMIN)).expect(204);
    let fields = (await api().get('/api/records/contacts/fields').set(as(U.rep1)).expect(200)).body;
    expect(fields.some((x: { name: string }) => x.name === f.name)).toBe(false);
    await api().post('/api/records/contacts').set(as(U.rep1)).send({ email: 'x@example.com', [f.name]: 'Hindi' }).expect(400);
    const all = (await api().get('/api/custom-fields?objectType=contacts&archived=1').set(as(ADMIN)).expect(200)).body;
    expect(all.find((x: { id: string }) => x.id === f.id)).toMatchObject({ archived: true, label: 'Language' });
    await api().post(`/api/custom-fields/${f.id}/restore`).set(as(ADMIN)).expect(204);
    fields = (await api().get('/api/records/contacts/fields').set(as(U.rep1)).expect(200)).body;
    expect(fields.find((x: { name: string }) => x.name === f.name)).toMatchObject({ label: 'Language', values: ['English', 'Hindi', 'Tamil'] });
    const rec = await api().get(`/api/records/contacts/${c.body.id}`).set(as(U.rep1)).expect(200);
    expect(rec.body.record.props.preferred_language).toBe('Hindi');
  });
  it('another organisation cannot see or use these fields', async () => {
    const OTHER = 'e0000000-0000-7000-8000-000000000001';
    const OU = 'e0000000-0000-7000-8000-000000000002';
    await env.db.insert(schema.organizations).values({ id: OTHER, name: 'Other', allowedEmailDomains: ['other.example'], settings: {}, timezone: 'Asia/Kolkata', baseCurrency: 'INR', createdAt: new Date(), updatedAt: new Date() });
    await env.db.insert(schema.roles).values({ id: 'e0000000-0000-7000-8000-000000000003', orgId: OTHER, name: 'Super Admin', isSystem: true });
    await env.db.insert(schema.rolePermissions).values(['view', 'manage'].map((action) => ({ orgId: OTHER, roleId: 'e0000000-0000-7000-8000-000000000003', objectKey: '*', action: action as 'view', scope: 'all' as const })));
    await env.db.insert(schema.users).values({ id: OU, orgId: OTHER, email: 'a@other.example', name: 'Other admin', status: 'active' });
    await env.db.insert(schema.userRoles).values({ orgId: OTHER, userId: OU, roleId: 'e0000000-0000-7000-8000-000000000003' });
    const other = { 'x-test-session': `${OU}|${OTHER}` };
    const fields = (await api().get('/api/records/school-branches/fields').set(other).expect(200)).body;
    expect(fields.some((x: { custom: boolean }) => x.custom)).toBe(false);
    await api().patch(`/api/custom-fields/${(await api().get('/api/custom-fields?objectType=school-branches').set(as(ADMIN))).body[0].id}`).set(other).send({ label: 'Hijack' }).expect(404);
  });

  it('lists all standard and custom properties, customizes standard choices, and removes custom properties cleanly', async () => {
    const all = (await api().get('/api/custom-fields/all?objectType=contacts').set(as(ADMIN)).expect(200)).body as { key: string; label: string; storage: string; choicesEditable: boolean; canHide: boolean }[];
    expect(all.find((x) => x.key === 'firstName')).toMatchObject({ storage: 'column', label: 'First name' });
    expect(all.find((x) => x.key === 'primaryBranchId')).toMatchObject({ storage: 'column', label: 'Primary school branch' });
    expect(all.find((x) => x.key === 'designation')).toMatchObject({ storage: 'column', choicesEditable: true });
    expect(all.find((x) => x.key === 'ownerId')).toMatchObject({ canHide: false });

    // Customize standard property label & dropdown choices
    await api().put('/api/custom-fields/standard').set(as(ADMIN)).send({
      objectType: 'contacts',
      key: 'designation',
      label: 'Job title',
      options: ['Principal', 'Academic Coordinator'],
      helpText: 'Primary school role',
    }).expect(200);

    // Non-admin cannot modify standard properties
    await api().put('/api/custom-fields/standard').set(as(U.rep1)).send({ objectType: 'contacts', key: 'designation', label: 'Hack' }).expect(403);

    const updatedFields = (await api().get('/api/records/contacts/fields').set(as(U.rep1)).expect(200)).body as { name: string; label: string; values: string[] | null; helpText?: string | null }[];
    expect(updatedFields.find((f) => f.name === 'designation')).toMatchObject({ label: 'Job title', values: ['Principal', 'Academic Coordinator'], helpText: 'Primary school role' });

    // Creating a contact with the newly added standard dropdown option works
    const createdContact = await api().post('/api/records/contacts').set(as(U.rep1)).send({
      firstName: 'Kavita',
      email: 'kavita.coord@example.com',
      designation: 'Academic Coordinator',
    }).expect(201);

    // Hide optional standard property whatsappConsent
    await api().put('/api/custom-fields/standard').set(as(ADMIN)).send({ objectType: 'contacts', key: 'whatsappConsent', archived: true }).expect(200);
    const afterHide = (await api().get('/api/records/contacts/fields').set(as(U.rep1)).expect(200)).body as { name: string }[];
    expect(afterHide.some((f) => f.name === 'whatsappConsent')).toBe(false);

    // Reset designation override
    await api().delete('/api/custom-fields/standard/contacts/designation').set(as(ADMIN)).expect(204);
    const afterReset = (await api().get('/api/records/contacts/fields').set(as(U.rep1)).expect(200)).body as { name: string; label: string }[];
    expect(afterReset.find((f) => f.name === 'designation')?.label).toBe('Designation');

    // Add and permanently remove a custom property without deleting existing contact
    const tempField = await field({ objectType: 'contacts', label: 'Temp Note', type: 'text' });
    await api().delete(`/api/custom-fields/${tempField.id}`).set(as(ADMIN)).expect(204);
    const afterDel = (await api().get('/api/custom-fields/all?objectType=contacts').set(as(ADMIN)).expect(200)).body as { id: string }[];
    expect(afterDel.some((f) => f.id === tempField.id)).toBe(false);
    await api().get(`/api/records/contacts/${createdContact.body.id}`).set(as(U.rep1)).expect(200);
  });
});
