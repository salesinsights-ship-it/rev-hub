// WhatsApp: templates, phone senders, choosing recipients (one message per mobile), the one-at-a-time queue for
// sending from a person's own phone, logging on the timeline, replies logged by hand, and people who said stop.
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
const ADMIN = '00000000-0000-7000-8000-000000000501';
const REP = 'e2000000-0000-7000-8000-000000000001';
const REP2 = 'e2000000-0000-7000-8000-000000000002';
const ROLE_REP = '00000000-0000-7000-8000-000000000405';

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
const C: Record<string, string> = {};
let template = '';
let phone = '';

beforeAll(async () => {
  env = await freshDatabase();
  for (const [id, email, name] of [[REP, 'rep@suraasa.com', 'Rep One'], [REP2, 'rep2@suraasa.com', 'Rep Two']]) {
    await env.db.insert(schema.users).values({ id, orgId: ORG, email, name, status: 'active' });
    await env.db.insert(schema.userRoles).values({ orgId: ORG, userId: id, roleId: ROLE_REP });
  }
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();

  const branch = (await api().post('/api/records/school-branches').set(as(ADMIN)).send({ schoolName: 'Greenwood High', city: 'Pune' }).expect(201)).body.id;
  const add = async (k: string, body: Record<string, unknown>) => { C[k] = (await api().post('/api/records/contacts').set(as(ADMIN)).send({ primaryBranchId: branch, ...body }).expect(201)).body.id; };
  await add('principal', { firstName: 'Asha', email: 'asha@greenwood.test', mobile: '98765 43210' });
  await add('trustee', { firstName: 'Ravi', email: 'ravi@greenwood.test', mobile: '+91 98765-43210' }); // same school office mobile
  await add('vp', { firstName: 'Meera', email: 'meera@greenwood.test', phone: '020 2345 6789', mobile: '09123456780' });
  await add('landline', { firstName: 'Office', email: 'office@greenwood.test', phone: '020 2345 6789' });
  await add('nobody', { firstName: 'No Number', email: 'none@greenwood.test' });
  await add('stopped', { firstName: 'Stopped', email: 'stop@greenwood.test', mobile: '9000000001', whatsappConsent: 'opted_out' });
  await add('ghost', { firstName: 'Ghost', email: 'ghost@greenwood.test', mobile: '9000000002' });
  await env.db.insert(schema.whatsappSuppressions).values({ orgId: ORG, phone: '+919000000002', reason: 'not_on_whatsapp', source: 'test' });
});
afterAll(async () => { await app?.close(); await env?.drop(); });

describe('WhatsApp templates', () => {
  it('live beside email templates but are listed apart, need no subject, and are kept to WhatsApp’s length', async () => {
    const r = await api().post('/api/email-templates').set(as(REP)).send({ channel: 'whatsapp', name: 'WA intro', body: 'Namaste {{first_name ?? "Sir/Madam"}}, this is {{sender_name}} from Suraasa about {{school_name}}.' }).expect(201);
    template = r.body.id;
    await api().post('/api/email-templates').set(as(REP)).send({ name: 'Email intro', subject: 'Hi', body: 'Hello' }).expect(201);
    const wa = (await api().get('/api/email-templates?channel=whatsapp').set(as(REP)).expect(200)).body;
    expect(wa.map((x: { name: string }) => x.name)).toEqual(['WA intro']);
    expect(wa[0]).toMatchObject({ channel: 'whatsapp', subject: '' });
    const em = (await api().get('/api/email-templates').set(as(REP)).expect(200)).body;
    expect(em.map((x: { name: string }) => x.name)).toEqual(['Email intro']);
    const long = await api().post('/api/email-templates').set(as(REP)).send({ channel: 'whatsapp', name: 'Too long', body: 'x'.repeat(4097) }).expect(400);
    expect(long.body.message).toMatch(/4,096/);
    await api().patch(`/api/email-templates/${template}`).set(as(REP)).send({ channel: 'email' }).expect(400);
  });

  it('cannot be used to send an email', async () => {
    const acct = await env.db.insert(schema.emailAccounts).values({ id: '0e000000-0000-7000-8000-000000000001', orgId: ORG, email: 'x@suraasa.com', displayName: 'X', status: 'active', createdBy: ADMIN }).returning();
    const b = (await api().post('/api/email/batches').set(as(REP)).send({ ids: [C.principal] }).expect(201)).body.id;
    const r = await api().post(`/api/email/batches/${b}/start`).set(as(REP)).send({ templateId: template, accountId: acct[0].id }).expect(400);
    expect(r.body.message).toMatch(/email template/);
  });
});

describe('phone senders', () => {
  it('anyone who sends can add their own phone; a landline or a high daily limit is refused', async () => {
    await api().post('/api/whatsapp/senders').set(as(REP)).send({ label: 'Office', phone: '020 2345 6789' }).expect(400);
    const hi = await api().post('/api/whatsapp/senders').set(as(REP)).send({ label: 'Rep phone', phone: '99999 88888', dailyLimit: 500 }).expect(400);
    expect(hi.body.message).toMatch(/banned/);
    phone = (await api().post('/api/whatsapp/senders').set(as(REP)).send({ label: 'Rep phone', phone: '99999 88888', dailyLimit: 2 }).expect(201)).body.id;
    const list = (await api().get('/api/whatsapp/senders').set(as(REP)).expect(200)).body;
    expect(list[0]).toMatchObject({ kind: 'phone', phone: '+919999988888', dailyLimit: 2, status: 'active', sentLast24h: 0, can: { edit: true } });
    // Someone else's phone: they can see it but not change it.
    const other = (await api().get('/api/whatsapp/senders').set(as(REP2)).expect(200)).body;
    expect(other[0].can.edit).toBe(false);
    await api().patch(`/api/whatsapp/senders/${phone}`).set(as(REP2)).send({ dailyLimit: 10 }).expect(403);
  });

  it('Business API numbers are not offered yet', async () => {
    await api().post('/api/whatsapp/senders').set(as(ADMIN)).send({ kind: 'cloud_api', label: 'Biz', phone: '+919811111111' }).expect(400);
  });
});

describe('a WhatsApp send from a phone', () => {
  let batch = '';
  it('counts one message per mobile and says who is left out and why', async () => {
    const b = await api().post('/api/whatsapp/batches').set(as(REP)).send({ ids: Object.values(C) }).expect(201);
    batch = b.body.id;
    const s = (await api().post(`/api/whatsapp/batches/${batch}/summary`).set(as(REP)).expect(200)).body;
    expect(s).toMatchObject({ selected: 7, willSend: 2, skipped: { same_number: 1, landline: 1, no_number: 1, opted_out: 1, not_on_whatsapp: 1, invalid_number: 0 } });
    // The VP's landline is passed over for her mobile.
    expect(s.sample.find((x: { contactId: string }) => x.contactId === C.vp)).toMatchObject({ phone: '+919123456780', status: 'queued' });
    const csv = await api().get(`/api/whatsapp/batches/${batch}/left-out.csv`).set(as(REP)).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\r\n').filter(Boolean)).toHaveLength(6);
    expect(csv.text).toContain('Only a landline number');
  });

  it('previews the message for a contact', async () => {
    const p = (await api().post(`/api/whatsapp/batches/${batch}/preview`).set(as(REP)).send({ templateId: template, contactId: C.vp }).expect(200)).body;
    expect(p.text).toBe('Namaste Meera, this is Rep One from Suraasa about Greenwood High.');
  });

  it('starts only with the confirmed count, by the person who made it', async () => {
    const r = await api().post(`/api/whatsapp/batches/${batch}/start`).set(as(REP)).send({ templateId: template, senderId: phone, expectedCount: 3 }).expect(409);
    expect(r.body.message).toMatch(/changed to 2/);
    await api().post(`/api/whatsapp/batches/${batch}/start`).set(as(REP2)).send({ templateId: template, senderId: phone, expectedCount: 2 }).expect(403);
    const ok = (await api().post(`/api/whatsapp/batches/${batch}/start`).set(as(REP)).send({ templateId: template, senderId: phone, expectedCount: 2 }).expect(200)).body;
    expect(ok).toEqual({ willSend: 2, kind: 'phone' });
  });

  it('goes one contact at a time: opens WhatsApp with the message typed in, then logs it once marked sent', async () => {
    const n1 = (await api().get(`/api/whatsapp/batches/${batch}/next`).set(as(REP)).expect(200)).body;
    expect(n1).toMatchObject({ done: false, left: 2, roomToday: 2, item: { name: 'Asha', phone: '+919876543210', school: 'Greenwood High, Pune', opened: false } });
    expect(n1.item.link).toBe(`https://wa.me/919876543210?text=${encodeURIComponent('Namaste Asha, this is Rep One from Suraasa about Greenwood High.')}`);
    await api().get(`/api/whatsapp/batches/${batch}/next`).set(as(REP2)).expect(403);
    await api().post(`/api/whatsapp/batches/${batch}/items/${n1.item.id}/opened`).set(as(REP)).expect(204);
    const again = (await api().get(`/api/whatsapp/batches/${batch}/next`).set(as(REP)).expect(200)).body;
    expect(again.item).toMatchObject({ id: n1.item.id, opened: true });
    const n2 = (await api().post(`/api/whatsapp/batches/${batch}/items/${n1.item.id}/outcome`).set(as(REP)).send({ outcome: 'sent' }).expect(200)).body;
    expect(n2).toMatchObject({ left: 1, roomToday: 1, item: { name: 'Meera' } });
    await api().post(`/api/whatsapp/batches/${batch}/items/${n1.item.id}/outcome`).set(as(REP)).send({ outcome: 'sent' }).expect(409);

    const tl = (await api().get(`/api/activities?recordType=contacts&recordId=${C.principal}`).set(as(REP)).expect(200)).body;
    expect(tl).toHaveLength(1);
    expect(tl[0]).toMatchObject({
      type: 'whatsapp', direction: 'outbound', body: 'Namaste Asha, this is Rep One from Suraasa about Greenwood High.', createdByName: 'Rep One',
      whatsapp: { phone: '+919876543210', from: '+919999988888', via: 'phone', senderLabel: 'Rep phone', batchId: batch, status: 'sent', auto: true },
      can: { edit: false, delete: false },
    });
    const [wm] = await env.db.select().from(schema.whatsappMessages);
    expect(wm).toMatchObject({ direction: 'outbound', phone: '+919876543210', status: 'sent', contactId: C.principal });
  });

  it('records a contact who said no, so nobody messages that number again', async () => {
    const n = (await api().get(`/api/whatsapp/batches/${batch}/next`).set(as(REP)).expect(200)).body;
    const done = (await api().post(`/api/whatsapp/batches/${batch}/items/${n.item.id}/outcome`).set(as(REP)).send({ outcome: 'opted_out' }).expect(200)).body;
    expect(done).toMatchObject({ done: true, item: null });
    const [c] = await env.db.select().from(schema.contacts).where(eq(schema.contacts.id, C.vp));
    expect(c.whatsappConsent).toBe('opted_out');
    const sup = (await api().get('/api/whatsapp/suppressions').set(as(REP)).expect(200)).body;
    expect(sup.map((s: { phone: string }) => s.phone).sort()).toEqual(['+919000000002', '+919123456780']);
    const view = (await api().get(`/api/whatsapp/batches/${batch}`).set(as(REP)).expect(200)).body;
    expect(view).toMatchObject({ status: 'done', counts: { sent: 1, cancelled: 1, skipped: 5, queued: 0 }, templateName: 'WA intro', sender: { kind: 'phone', label: 'Rep phone' } });
  });

  it('a reply logged by hand shows on the timeline and counts as a reply', async () => {
    await api().post('/api/activities').set(as(REP)).send({ type: 'whatsapp', recordType: 'contacts', recordId: C.principal, direction: 'inbound', body: 'Please call me tomorrow' }).expect(201);
    const tl = (await api().get(`/api/activities?recordType=contacts&recordId=${C.principal}`).set(as(REP)).expect(200)).body;
    expect(tl[0]).toMatchObject({ type: 'whatsapp', direction: 'inbound', body: 'Please call me tomorrow', whatsapp: { via: 'manual', auto: false }, can: { edit: true, delete: true } });
    const view = (await api().get(`/api/whatsapp/batches/${batch}`).set(as(REP)).expect(200)).body;
    expect(view.counts.replied).toBe(1);
    const rows = (await api().get(`/api/whatsapp/batches/${batch}/recipients?status=replied`).set(as(REP)).expect(200)).body;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Asha', phone: '+919876543210', delivery: 'sent' });
  });

  it('stops at the phone’s daily limit', async () => {
    await env.db.update(schema.whatsappSenders).set({ dailyLimit: 1 });
    const b = (await api().post('/api/whatsapp/batches').set(as(REP)).send({ ids: [C.trustee] }).expect(201)).body.id;
    await api().post(`/api/whatsapp/batches/${b}/start`).set(as(REP)).send({ templateId: template, senderId: phone }).expect(200);
    const n = (await api().get(`/api/whatsapp/batches/${b}/next`).set(as(REP)).expect(200)).body;
    expect(n.roomToday).toBe(0);
    const r = await api().post(`/api/whatsapp/batches/${b}/items/${n.item.id}/opened`).set(as(REP)).expect(409);
    expect(r.body.message).toMatch(/daily limit/);
    await api().post(`/api/whatsapp/batches/${b}/cancel`).set(as(REP)).expect(204);
    expect((await api().get('/api/whatsapp/batches').set(as(REP)).expect(200)).body).toHaveLength(2);
  });
});
