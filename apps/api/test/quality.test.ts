// Data quality and omnichannel outreach: LinkedIn and WhatsApp logging, standard dispositions, forward-only lifecycle,
// verification, the cleaning review queue, duplicate groups and merging, import duplicates, and the dashboard numbers.
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import type { SessionReader } from '../src/tokens';

const ORG = '00000000-0000-7000-8000-000000000001';
const ADMIN = '00000000-0000-7000-8000-000000000501';
const ROLE = { rep: '00000000-0000-7000-8000-000000000405' };
const U = { rep1: 'e1000000-0000-7000-8000-000000000001', rep2: 'e1000000-0000-7000-8000-000000000002' };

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
let branch = '';

beforeAll(async () => {
  env = await freshDatabase();
  for (const [id, name] of [[U.rep1, 'Rep One'], [U.rep2, 'Rep Two']] as const) {
    await env.db.insert(schema.users).values({ id, orgId: ORG, email: `${name.replace(' ', '.').toLowerCase()}@suraasa.com`, name, status: 'active' });
    await env.db.insert(schema.userRoles).values({ orgId: ORG, userId: id, roleId: ROLE.rep });
  }
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
  branch = (await api().post('/api/records/school-branches').set(as(ADMIN)).send({ schoolName: 'Greenwood High', city: 'Pune' }).expect(201)).body.id;
});
afterAll(async () => { await app?.close(); await env?.drop(); });

const full = (over: Record<string, unknown> = {}) => ({
  firstName: 'Meera', lastName: 'Kapoor', email: `m${Math.random().toString(36).slice(2, 8)}@greenwood.edu.in`, mobile: `98${Math.floor(10_000_000 + Math.random() * 89_999_999)}`,
  primaryBranchId: branch, lifecycleStage: 'Lead', leadStatus: 'New', ...over,
});

describe('LinkedIn profile and standard dispositions', () => {
  it('normalises LinkedIn links and refuses anything else', async () => {
    const id = (await api().post('/api/records/contacts').set(as(U.rep1)).send({ firstName: 'Ravi', linkedinUrl: 'linkedin.com/in/Ravi-Sharma-12/?trk=x' }).expect(201)).body.id;
    const r = await api().get(`/api/records/contacts/${id}`).set(as(U.rep1)).expect(200);
    expect(r.body.record.linkedinUrl).toBe('https://www.linkedin.com/in/Ravi-Sharma-12');
    const bad = await api().patch(`/api/records/contacts/${id}`).set(as(U.rep1)).send({ linkedinUrl: 'https://example.com/ravi' }).expect(400);
    expect(bad.body.message).toMatch(/LinkedIn link/);
  });

  it('accepts dispositions from the standard list (any case) and refuses others', async () => {
    const id = (await api().post('/api/records/contacts').set(as(U.rep1)).send({ firstName: 'Sita', leadStatus: 'call back LATER' }).expect(201)).body.id;
    expect((await api().get(`/api/records/contacts/${id}`).set(as(U.rep1))).body.record.leadStatus).toBe('Call back later');
    const bad = await api().patch(`/api/records/contacts/${id}`).set(as(U.rep1)).send({ leadStatus: 'Hot lead' }).expect(400);
    expect(bad.body.message).toMatch(/Disposition must be one of/);
  });
});

describe('lifecycle stages', () => {
  it('moves forward for anyone who can edit, but only an admin moves a stage back', async () => {
    const id = (await api().post('/api/records/contacts').set(as(U.rep1)).send({ firstName: 'Anil', lifecycleStage: 'Lead' }).expect(201)).body.id;
    await api().patch(`/api/records/contacts/${id}`).set(as(U.rep1)).send({ lifecycleStage: 'Sales qualified' }).expect(200);
    const back = await api().patch(`/api/records/contacts/${id}`).set(as(U.rep1)).send({ lifecycleStage: 'Subscriber' }).expect(400);
    expect(back.body.message).toMatch(/cannot move back from Sales qualified to Subscriber/);
    await api().patch(`/api/records/contacts/${id}`).set(as(U.rep1)).send({ lifecycleStage: 'Other' }).expect(200);
    await api().patch(`/api/records/contacts/${id}`).set(as(ADMIN)).send({ lifecycleStage: 'Subscriber' }).expect(200);
    const h = await api().get(`/api/records/contacts/${id}/history`).set(as(ADMIN)).expect(200);
    expect(JSON.stringify(h.body)).toContain('lifecycleStage');
  });
});

describe('WhatsApp and LinkedIn outreach on the timeline', () => {
  it('logs WhatsApp and LinkedIn with a standard status and keeps the latest interaction on the contact', async () => {
    const id = (await api().post('/api/records/contacts').set(as(U.rep1)).send(full()).expect(201)).body.id;
    await api().post('/api/activities').set(as(U.rep1)).send({ type: 'whatsapp', recordType: 'contacts', recordId: id, outcome: 'delivered', body: 'Hello from Suraasa', occurredAt: minutesAgo(30) }).expect(201);
    await api().post('/api/activities').set(as(U.rep1)).send({ type: 'linkedin', recordType: 'contacts', recordId: id, outcome: 'connection_sent', occurredAt: minutesAgo(10) }).expect(201);
    // An older entry does not replace the latest interaction.
    await api().post('/api/activities').set(as(U.rep1)).send({ type: 'call', recordType: 'contacts', recordId: id, outcome: 'no_answer', occurredAt: minutesAgo(120) }).expect(201);
    const c = (await api().get(`/api/records/contacts/${id}`).set(as(U.rep1)).expect(200)).body.record;
    expect([c.lastChannel, c.lastDisposition]).toEqual(['linkedin', 'connection_sent']);
    const tl = (await api().get(`/api/activities?recordType=contacts&recordId=${id}`).set(as(U.rep1)).expect(200)).body;
    expect(tl.map((a: { type: string }) => a.type)).toEqual(['linkedin', 'whatsapp', 'call']);
    expect(tl.every((a: { createdByName: string }) => a.createdByName === 'Rep One')).toBe(true);
  });

  it('refuses a status from another channel, and an opt-out on WhatsApp records the consent', async () => {
    const id = (await api().post('/api/records/contacts').set(as(U.rep1)).send(full()).expect(201)).body.id;
    const bad = await api().post('/api/activities').set(as(U.rep1)).send({ type: 'whatsapp', recordType: 'contacts', recordId: id, outcome: 'connection_sent' }).expect(400);
    expect(bad.body.message).toMatch(/WhatsApp status/);
    await api().post('/api/activities').set(as(U.rep1)).send({ type: 'whatsapp', recordType: 'contacts', recordId: id, outcome: 'opted_out', direction: 'inbound' }).expect(201);
    expect((await api().get(`/api/records/contacts/${id}`).set(as(U.rep1))).body.record.whatsappConsent).toBe('opted_out');
  });
});

describe('verification', () => {
  it('refuses to verify an incomplete contact and says what is missing', async () => {
    const id = (await api().post('/api/records/contacts').set(as(U.rep1)).send({ firstName: 'Kiran', email: 'kiran@school.in' }).expect(201)).body.id;
    const r = await api().post(`/api/quality/verify/${id}`).set(as(U.rep1)).send({}).expect(400);
    expect(r.body.message).toMatch(/phone number, school \(company\), lifecycle stage, disposition/);
  });

  it('verifies a complete contact, and changing a checked field clears the mark', async () => {
    const id = (await api().post('/api/records/contacts').set(as(U.rep1)).send(full()).expect(201)).body.id;
    const v = await api().post(`/api/quality/verify/${id}`).set(as(U.rep1)).send({}).expect(200);
    expect(v.body.status).toBe('verified');
    expect((await api().get(`/api/records/contacts/${id}`).set(as(U.rep1))).body.record.verifiedBy).toBe(U.rep1);
    await api().patch(`/api/records/contacts/${id}`).set(as(U.rep1)).send({ designation: 'Principal' }).expect(200);
    expect((await api().get(`/api/records/contacts/${id}`).set(as(U.rep1))).body.record.verifiedAt).toBeTruthy();
    await api().patch(`/api/records/contacts/${id}`).set(as(U.rep1)).send({ email: 'new.address@greenwood.edu.in' }).expect(200);
    expect((await api().get(`/api/records/contacts/${id}`).set(as(U.rep1))).body.record.verifiedAt).toBeNull();
  });

  it('cannot verify a contact the role may not edit (a rep sees every contact but edits only their own)', async () => {
    const id = (await api().post('/api/records/contacts').set(as(U.rep2)).send(full()).expect(201)).body.id;
    await api().post(`/api/quality/verify/${id}`).set(as(U.rep1)).send({}).expect(403);
  });
});

describe('cleaning review queue', () => {
  it('proposes tidy names and standard dispositions, changes nothing until applied, then applies through the normal rules', async () => {
    const [c] = await env.db.insert(schema.contacts).values({ id: '01999999-0000-7000-8000-000000000001', orgId: ORG, firstName: '  priya  ', lastName: 'SHARMA', leadStatus: 'in-progress', ownerId: U.rep1, mobile: '12345' }).returning();
    const q = await api().get('/api/quality/cleaning?limit=200').set(as(U.rep1)).expect(200);
    const row = q.body.rows.find((r: { id: string }) => r.id === c!.id);
    expect(row.changes).toEqual({ firstName: 'Priya', lastName: 'Sharma', leadStatus: 'In progress' });
    expect(row.flags.join(' ')).toMatch(/Mobile “12345” is not a full international number/);
    const still = await env.db.select().from(schema.contacts).where(eq(schema.contacts.id, c!.id));
    expect(still[0]!.firstName).toBe('  priya  ');
    const res = await api().post('/api/quality/cleaning/apply').set(as(U.rep1)).send({ fixes: [{ id: row.id, changes: row.changes, updatedAt: row.updatedAt }] }).expect(200);
    expect(res.body.results).toEqual([{ id: row.id, ok: true }]);
    const after = (await api().get(`/api/records/contacts/${c!.id}`).set(as(U.rep1))).body.record;
    expect([after.firstName, after.lastName, after.leadStatus]).toEqual(['Priya', 'Sharma', 'In progress']);
  });

  it('a stale fix is refused rather than overwriting a newer edit', async () => {
    const [c] = await env.db.insert(schema.contacts).values({ id: '01999999-0000-7000-8000-000000000002', orgId: ORG, firstName: 'ARJUN', ownerId: U.rep1 }).returning();
    const row = (await api().get('/api/quality/cleaning?limit=200').set(as(U.rep1))).body.rows.find((r: { id: string }) => r.id === c!.id);
    await new Promise((r) => setTimeout(r, 5));
    await api().patch(`/api/records/contacts/${c!.id}`).set(as(U.rep1)).send({ lastName: 'Mehta' }).expect(200);
    const res = await api().post('/api/quality/cleaning/apply').set(as(U.rep1)).send({ fixes: [{ id: row.id, changes: row.changes, updatedAt: row.updatedAt }] }).expect(200);
    expect(res.body.failed).toBe(1);
  });
});

describe('duplicates and merge', () => {
  it('finds contacts with the same phone, and only an admin merges them, moving everything across', async () => {
    const keep = '01999999-0000-7000-8000-000000000011', dupe = '01999999-0000-7000-8000-000000000012';
    await env.db.insert(schema.contacts).values([
      { id: keep, orgId: ORG, firstName: 'Neha', mobile: '+919876500011', ownerId: U.rep1, createdAt: new Date(Date.now() - 86_400_000) },
      { id: dupe, orgId: ORG, firstName: 'Neha', lastName: 'Iyer', email: 'neha.iyer@school.in', mobile: '+919876500011', ownerId: U.rep1, linkedinUrl: 'https://www.linkedin.com/in/neha-iyer' },
    ]);
    const leadId = (await api().post('/api/records/leads').set(as(U.rep1)).send({ title: 'Neha enquiry', contactId: dupe }).expect(201)).body.id;
    await api().post('/api/activities').set(as(U.rep1)).send({ type: 'note', recordType: 'contacts', recordId: dupe, body: 'Met at the fair' }).expect(201);

    const g = (await api().get('/api/quality/duplicates').set(as(U.rep1)).expect(200)).body.groups;
    const grp = g.find((x: { contacts: { id: string }[] }) => x.contacts.some((c) => c.id === dupe));
    expect(grp.reason).toBe('Same phone +919876500011');

    await api().post('/api/quality/merge').set(as(U.rep1)).send({ keepId: keep, mergeId: dupe }).expect(403);
    const m = await api().post('/api/quality/merge').set(as(ADMIN)).send({ keepId: keep, mergeId: dupe }).expect(200);
    expect(m.body.filled).toEqual(expect.arrayContaining(['lastName', 'email', 'linkedinUrl']));

    const kept = (await api().get(`/api/records/contacts/${keep}`).set(as(ADMIN))).body.record;
    expect([kept.lastName, kept.email, kept.linkedinUrl]).toEqual(['Iyer', 'neha.iyer@school.in', 'https://www.linkedin.com/in/neha-iyer']);
    expect((await api().get(`/api/records/leads/${leadId}`).set(as(ADMIN))).body.record.contactId).toBe(keep);
    const notes = (await api().get(`/api/activities?recordType=contacts&recordId=${keep}`).set(as(ADMIN))).body;
    expect(notes.some((a: { body: string }) => a.body === 'Met at the fair')).toBe(true);
    await api().get(`/api/records/contacts/${dupe}`).set(as(ADMIN)).expect(404);
    const [gone] = await env.db.select().from(schema.contacts).where(eq(schema.contacts.id, dupe));
    expect(gone!.deletedAt).toBeTruthy(); // in the recycle bin, not erased
    const audit = await env.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, 'contact.merge'), eq(schema.auditLog.recordId, keep)));
    expect(audit).toHaveLength(1);
    await api().post('/api/quality/merge').set(as(ADMIN)).send({ keepId: keep, mergeId: dupe }).expect(404);
  });
});

describe('imports with duplicates', () => {
  it('checks a file before importing, then imports with Successful, Duplicate and Failed rows kept apart and the source kept', async () => {
    await api().post('/api/records/contacts').set(as(U.rep1)).send({ firstName: 'Old', email: 'existing@school.in' }).expect(201);
    const csv = 'Name,Email,LinkedIn,Source detail\nAmit,amit@school.in,linkedin.com/in/amit,Bright Data – Pune\nOld Copy,existing@school.in,,Bright Data – Pune\nAmit Again,amit@school.in,,Bright Data – Pune\nBad,not-an-email,,Bright Data – Pune\n';
    const mapping = { Name: 'firstName', Email: 'email', LinkedIn: 'linkedinUrl', 'Source detail': 'originalSourceDetail' };
    const chk = await api().post('/api/quality/import-check').set(as(U.rep1)).send({ objectType: 'contacts', csv, mapping }).expect(200);
    expect(chk.body).toMatchObject({ checked: 4, existing: 1, inFile: 1, duplicates: 2 });

    const { id } = (await api().post('/api/imports').set(as(ADMIN)).send({ objectType: 'contacts', csv, mapping: { ...mapping }, mode: 'create', fileName: 'scraped-pune.csv', originalSource: 'Scraped' }).expect(201)).body;
    let imp: { status: string; rowsCreated: number; rowsFailed: number; rowsDuplicate: number; errors: { rowNo: number; kind: string }[] } | null = null;
    for (let i = 0; i < 50; i++) { imp = (await api().get(`/api/imports/${id}`).set(as(ADMIN))).body; if (imp!.status === 'done' || imp!.status === 'failed') break; await new Promise((r) => setTimeout(r, 100)); }
    expect(imp).toMatchObject({ status: 'done', rowsCreated: 1, rowsFailed: 1, rowsDuplicate: 2 });
    expect(imp!.errors.map((e) => [e.rowNo, e.kind])).toEqual([[3, 'duplicate'], [4, 'duplicate'], [5, 'failed']]);
    const csvOut = (await api().get(`/api/imports/${id}/errors.csv`).set(as(ADMIN)).expect(200)).text;
    expect(csvOut.split('\r\n')[0]).toBe('Row,Status,Problem');
    expect(csvOut).toContain('3,Duplicate,');
    const amit = (await api().get('/api/records/contacts?q=amit@school.in').set(as(ADMIN))).body.rows[0];
    expect([amit.originalSource, amit.originalSourceDetail, amit.linkedinUrl]).toEqual(['Scraped', 'Bright Data – Pune', 'https://www.linkedin.com/in/amit']);
  });
});

describe('dashboard numbers', () => {
  it('counts verified, unverified, incomplete and duplicate contacts and outreach by channel, within the role scope', async () => {
    const v = (await api().post('/api/records/contacts').set(as(U.rep1)).send(full()).expect(201)).body.id;
    await api().post(`/api/quality/verify/${v}`).set(as(U.rep1)).send({}).expect(200);
    const s = (await api().get('/api/quality/summary').set(as(ADMIN)).expect(200)).body;
    expect(s.contacts.total).toBe(s.contacts.verified + s.contacts.unverified + s.contacts.incomplete);
    expect(s.contacts.verified).toBeGreaterThanOrEqual(1);
    expect(s.outreach.whatsapp.byStatus.delivered).toBeGreaterThanOrEqual(1);
    expect(s.outreach.linkedin.byStatus.connection_sent).toBeGreaterThanOrEqual(1);
    expect(s.imports.duplicateRows).toBeGreaterThanOrEqual(2);
    const rep2 = (await api().get(`/api/quality/summary?ownerId=${U.rep2}`).set(as(U.rep2)).expect(200)).body;
    expect(rep2.contacts.total).toBeLessThan(s.contacts.total);
    expect(rep2.outreach.whatsapp.total).toBe(0);
    const wa = (await api().get('/api/quality/summary?channel=whatsapp').set(as(ADMIN)).expect(200)).body;
    expect(wa.outreach.linkedin.total).toBe(0);
    await api().get('/api/quality/summary?from=2026-12-10&to=2026-01-01').set(as(ADMIN)).expect(400);
  });
});

it('requires current channel evidence and advances only new contacts', async () => {
  const rep = as(U.rep1);
  const email = 'channel@verification.test';
  const id = (await api().post('/api/records/contacts').set(rep).send({ email, leadStatus: 'New' }).expect(201)).body.id;
  const route = '/api/quality/verify-channel/' + id;
  await api().post(route).set(rep).send({ channel: 'email', value: 'old@example.test' }).expect(409);
  await api().post(route).set(rep).send({ channel: 'email', value: email }).expect(200);
  expect((await api().get('/api/records/contacts/' + id).set(rep)).body.record.leadStatus).toBe('Verified');
  await api().post(route).set(rep).send({ channel: 'email', value: email }).expect(409);
});

it.each([['linkedin', 'connection_sent', 'connected'], ['whatsapp', 'sent', 'delivered']])('checks %s outcomes', async (type, pending, confirmed) => {
  const rep = as(U.rep1);
  const id = (await api().post('/api/records/contacts').set(rep).send({ firstName: type, leadStatus: 'New', mobile: type === 'linkedin' ? '+919888888800' : '+919888888801', linkedinUrl: 'linkedin.com/in/' + type }).expect(201)).body.id;
  const status = async () => (await api().get('/api/records/contacts/' + id).set(rep)).body.record.leadStatus;
  const log = (outcome: string) => api().post('/api/activities').set(rep).send({ type, outcome, recordType: 'contacts', recordId: id, body: 'Test' }).expect(201);
  const activity = await log(pending);
  expect(await status()).toBe('New');
  if (type === 'linkedin') await api().patch('/api/activities/' + activity.body.id).set(rep).send({ outcome: confirmed }).expect(204);
  else await log(confirmed);
  expect(await status()).toBe('Verified');
});
