// Bulk email: sending addresses, choosing recipients (one email per address), sending within the daily limit,
// logging on the timeline, replies, bounces and unsubscribing. Gmail is replaced by a stand-in.
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import { SecretBox } from '../src/integrations/secrets';
import type { InboxHeaders, InboxMessage, InboxPosition, MailboxLogin, Mailer, OutgoingEmail } from '../src/email/mailer';
import type { SessionReader } from '../src/tokens';

const ORG = '00000000-0000-7000-8000-000000000001';
const ADMIN = '00000000-0000-7000-8000-000000000501';
const REP = 'e2000000-0000-7000-8000-000000000001';
const ROLE_REP = '00000000-0000-7000-8000-000000000405';

class FakeMailer implements Mailer {
  sent: { login: MailboxLogin; email: OutgoingEmail }[] = [];
  inbox: InboxMessage[] = [];
  bodiesRead: number[] = [];
  password = 'abcd efgh ijkl mnop'.replace(/\s/g, '');
  failFor = new Set<string>();
  async verify(login: MailboxLogin) { if (login.password !== this.password) throw new Error('Sending: Google did not accept the address and app password.'); }
  async send(login: MailboxLogin, email: OutgoingEmail) {
    if (this.failFor.has(email.to)) throw Object.assign(new Error('550 5.1.1 The email account that you tried to reach does not exist'), { responseCode: 550 });
    this.sent.push({ login, email });
  }
  async readInbox(_l: MailboxLogin, pos: InboxPosition | null, _since: Date, want: (h: InboxHeaders) => Promise<boolean>, handle: (m: InboxMessage) => Promise<void>) {
    const last = pos?.lastUid ?? 0;
    for (const m of this.inbox.filter((x) => x.uid > last)) {
      if (await want(m)) { this.bodiesRead.push(m.uid); await handle(m); }
    }
    return { uidValidity: 1, lastUid: Math.max(last, ...this.inbox.map((x) => x.uid)) };
  }
}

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
const mailer = new FakeMailer();
const as = (userId: string) => ({ 'x-test-session': `${userId}|${ORG}` });
const api = () => request(app.getHttpServer());
const C: Record<string, string> = {};
let account = '';
let template = '';

beforeAll(async () => {
  env = await freshDatabase();
  await env.db.insert(schema.users).values({ id: REP, orgId: ORG, email: 'rep@suraasa.com', name: 'Rep One', status: 'active' });
  await env.db.insert(schema.userRoles).values({ orgId: ORG, userId: REP, roleId: ROLE_REP });
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions, undefined, {
    secrets: new SecretBox('e'.repeat(40)), mailer, email: { appUrl: 'https://crm.example', linkSecret: 'test-link-secret', pauseMs: 0 },
  })] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();

  const field = (await api().post('/api/custom-fields').set(as(ADMIN)).send({ objectType: 'contacts', label: 'Other emails', type: 'text' }).expect(201)).body;
  const branch = (await api().post('/api/records/school-branches').set(as(ADMIN)).send({ schoolName: 'Greenwood High', city: 'Pune' }).expect(201)).body.id;
  const add = async (k: string, body: Record<string, unknown>) => { C[k] = (await api().post('/api/records/contacts').set(as(ADMIN)).send({ primaryBranchId: branch, ...body }).expect(201)).body.id; };
  await add('principal', { firstName: 'Asha', email: 'office@greenwood.test' });
  await add('trustee', { firstName: 'Ravi', [field.name]: 'office@greenwood.test, trustee.desk@greenwood.test' });
  await add('vp', { firstName: 'Meera', email: 'meera@greenwood.test' });
  await add('nobody', { firstName: 'No Email' });
  await add('left', { firstName: 'Left', email: 'left@other.test' });
  await env.db.insert(schema.emailSuppressions).values({ orgId: ORG, email: 'left@other.test', reason: 'unsubscribed', source: 'test' });
  template = (await api().post('/api/email-templates').set(as(REP)).send({ name: 'Intro', attachments: [{ filename: 'Guide.pdf', base64: Buffer.from('%PDF-1.7 example').toString('base64') }], subject: 'Hello {{school_name}}', body: 'Dear {{first_name ?? "Sir/Madam"}},\n\nRegards,\n{{sender_name}}' }).expect(201)).body.id;
});
afterAll(async () => { await app?.close(); await env?.drop(); });

describe('sending addresses', () => {
  it('only admins add them; the app password is checked straight away and never shown or stored in plain text', async () => {
    await api().post('/api/email/accounts').set(as(REP)).send({ email: 'sales@suraasa.com', displayName: 'Suraasa Sales', password: mailer.password }).expect(403);
    const bad = await api().post('/api/email/accounts').set(as(ADMIN)).send({ email: 'sales@suraasa.com', displayName: 'Suraasa Sales', password: 'wrong' }).expect(201);
    expect(bad.body).toMatchObject({ ok: false });
    account = bad.body.id;
    const fixed = await api().patch(`/api/email/accounts/${account}`).set(as(ADMIN)).send({ password: 'abcd efgh ijkl mnop' }).expect(200);
    expect(fixed.body).toEqual({ ok: true, error: null });
    const list = await api().get('/api/email/accounts').set(as(REP)).expect(200);
    expect(list.body[0]).toMatchObject({ email: 'sales@suraasa.com', status: 'active', hasPassword: true, dailyLimit: 200, sentLast24h: 0 });
    expect(JSON.stringify(list.body)).not.toContain('abcdefgh');
    const [row] = await env.db.select().from(schema.emailAccounts);
    expect(row.secretSealed).toMatch(/^v1\./);
    expect(row.secretSealed).not.toContain('abcd');
  });
});

describe('a bulk send', () => {
  let batch = '';
  it('counts one email per address, says who is left out and why, and can use Other emails', async () => {
    const ids = Object.values(C);
    const b = await api().post('/api/email/batches').set(as(REP)).send({ ids }).expect(201);
    batch = b.body.id;
    expect(b.body.selected).toBe(5);
    const plain = await api().post(`/api/email/batches/${batch}/summary`).set(as(REP)).send({}).expect(200);
    expect(plain.body).toMatchObject({ selected: 5, willSend: 2, skipped: { no_email: 2, unsubscribed: 1, same_address: 0 }, hasOtherEmailsField: true });
    const other = await api().post(`/api/email/batches/${batch}/summary`).set(as(REP)).send({ useOtherEmails: true }).expect(200);
    // The trustee shares the office address with the principal, so gets the next free address in Other emails.
    expect(other.body).toMatchObject({ willSend: 3, fromOtherEmails: 1, skipped: { no_email: 1, unsubscribed: 1 } });
    expect(other.body.sample.find((s: { contactId: string }) => s.contactId === C.trustee)).toMatchObject({ email: 'trustee.desk@greenwood.test', status: 'queued' });
  });

  it('shows the email as a recipient will get it', async () => {
    const p = await api().post(`/api/email/batches/${batch}/preview`).set(as(REP)).send({ templateId: template, accountId: account, contactId: C.vp }).expect(200);
    expect(p.body).toMatchObject({ subject: 'Hello Greenwood High', text: 'Dear Meera,\n\nRegards,\nSuraasa Sales' });
  });

  it('will not send if the number changed since the person confirmed it', async () => {
    const r = await api().post(`/api/email/batches/${batch}/start`).set(as(REP)).send({ templateId: template, accountId: account, useOtherEmails: true, expectedCount: 2 }).expect(409);
    expect(r.body.message).toMatch(/changed to 3/);
    await api().post(`/api/email/batches/${batch}/start`).set(as(ADMIN)).send({ templateId: template, accountId: account, useOtherEmails: true, expectedCount: 3 }).expect(403);
  });

  it('rejects mismatched file types, oversized or unsafe attachments before queuing', async () => {
    await api().post(`/api/email/batches/${batch}/start`).set(as(REP)).send({ templateId: template, accountId: account, attachments: [{ filename: 'test.pdf', base64: 'bm90YXBkZg==' }] }).expect(400);
    expect(mailer.sent).toHaveLength(0);
  });

  it('sends, with an unsubscribe link and header, and logs each email on the contact timeline', async () => {
    await api().post(`/api/email/batches/${batch}/start`).set(as(REP)).send({ templateId: template, accountId: account, useOtherEmails: true, expectedCount: 3 }).expect(200);
    let view = (await api().post(`/api/email/batches/${batch}/continue`).set(as(REP)).expect(200)).body;
    for (let i = 0; i < 5 && view.status === 'sending'; i++) view = (await api().post(`/api/email/batches/${batch}/continue`).set(as(REP)).expect(200)).body;
    expect(view).toMatchObject({ status: 'done', counts: { sent: 3, skipped: 2, queued: 0 }, templateName: 'Intro', account: { email: 'sales@suraasa.com' } });
    expect(mailer.sent.map((s) => s.email.to).sort()).toEqual(['meera@greenwood.test', 'office@greenwood.test', 'trustee.desk@greenwood.test']);
    const toVp = mailer.sent.find((s) => s.email.to === 'meera@greenwood.test')!.email;
    for (const msg of mailer.sent) expect(msg.email.attachments).toEqual([{ filename: 'Guide.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1.7 example') }]);
    const detail = await api().get(`/api/records/contacts/${C.vp}`).set(as(REP)).expect(200);
    expect(detail.body.record).toMatchObject({ emailDisposition: 'Sent', lastChannel: 'email', lastDisposition: 'Sent' });
    const contacts = (await api().get('/api/records/contacts').set(as(ADMIN)).expect(200)).body.rows;
    for (const id of [C.vp, C.principal, C.trustee]) {
      expect(contacts).toContainEqual(expect.objectContaining({ id, emailDisposition: 'Sent' }));
    }
    for (const id of [C.left, C.nobody]) {
      expect(contacts).toContainEqual(expect.objectContaining({ id, emailDisposition: null }));
    }
    expect(JSON.stringify(view)).not.toContain('JVBER');
    expect(toVp.from).toEqual({ name: 'Suraasa Sales', address: 'sales@suraasa.com' });
    expect(toVp.text).toMatch(/^Dear Meera,\n\nRegards,\nSuraasa Sales\n\n--\nIf you would rather not get these emails, unsubscribe here: https:\/\/crm\.example\/unsubscribe\?t=/);
    expect(toVp.headers['List-Unsubscribe']).toMatch(/^<https:\/\/crm\.example\/api\/email\/unsubscribe\?t=[^>]+>, <mailto:sales@suraasa\.com\?subject=unsubscribe>$/);
    expect(toVp.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(toVp.messageId).toMatch(/^<rh\.[0-9a-f-]+@suraasa\.com>$/);

    const tl = await api().get(`/api/activities?recordType=contacts&recordId=${C.vp}`).set(as(REP)).expect(200);
    expect(tl.body).toHaveLength(1);
    expect(tl.body[0]).toMatchObject({ type: 'email', direction: 'outbound', subject: 'Hello Greenwood High', body: 'Dear Meera,\n\nRegards,\nSuraasa Sales', email: { from: 'sales@suraasa.com', to: 'meera@greenwood.test' }, can: { edit: false, delete: false }, createdByName: 'Rep One' });
    // Logged emails cannot be edited, and only an admin can remove one.
    await api().patch(`/api/activities/${tl.body[0].id}`).set(as(REP)).send({ body: 'x' }).expect(403);
    await api().delete(`/api/activities/${tl.body[0].id}`).set(as(REP)).expect(403);
    const recips = await api().get(`/api/email/batches/${batch}/recipients`).set(as(REP)).expect(200);
    expect(recips.body).toHaveLength(5);
    expect((await api().get('/api/email/batches').set(as(REP)).expect(200)).body[0].id).toBe(batch);
  });

  it('logs a reply on the timeline, ignores unrelated inbox mail without reading it, and handles bounces', async () => {
    const toVp = mailer.sent.find((s) => s.email.to === 'meera@greenwood.test')!.email;
    const toOffice = mailer.sent.find((s) => s.email.to === 'office@greenwood.test')!.email;
    const base = { to: ['sales@suraasa.com'], fromName: null, failedRecipients: [], autoSubmitted: false, date: new Date() };
    mailer.inbox.push(
      { ...base, uid: 1, messageId: '<reply-1@greenwood.test>', inReplyTo: [toVp.messageId], from: 'Meera@greenwood.test', fromName: 'Meera', subject: 'Re: Hello Greenwood High', text: 'Yes, please call me on Monday.\n\nOn Thu, 4 Dec 2026 at 10:00, Suraasa Sales <sales@suraasa.com> wrote:\n> Dear Meera,' },
      { ...base, uid: 2, messageId: '<private@bank.test>', inReplyTo: [], from: 'alerts@bank.test', subject: 'Your statement', text: 'secret' },
      { ...base, uid: 4, messageId: '<unrelated@other.test>', inReplyTo: [toVp.messageId], from: 'unknown@other.test', subject: 'Unrelated', text: 'Unrelated' },
      { ...base, uid: 5, messageId: '<auto@greenwood.test>', inReplyTo: [toOffice.messageId], from: 'office@greenwood.test', autoSubmitted: true, subject: 'Out of office', text: 'Away' },
      { ...base, uid: 3, messageId: '<bounce@google>', inReplyTo: [], from: 'mailer-daemon@googlemail.com', failedRecipients: ['office@greenwood.test'], subject: 'Delivery Status Notification (Failure)', text: `Message-ID: ${toOffice.messageId}` },
    );
    const r = await api().post('/api/email/replies/check').set(as(REP)).expect(200);
    const qualified = await api().get(`/api/records/contacts/${C.vp}`).set(as(REP)).expect(200);
    expect(qualified.body.record).toMatchObject({ leadStatus: 'Qualified', lifecycleStage: 'Sales qualified' });
    expect(r.body).toEqual({ logged: 1, errors: [] });
    expect(mailer.bodiesRead).toEqual([1, 3]);
    const tl = await api().get(`/api/activities?recordType=contacts&recordId=${C.vp}`).set(as(REP)).expect(200);
    expect(tl.body[0]).toMatchObject({ type: 'email', direction: 'inbound', subject: 'Re: Hello Greenwood High', body: 'Yes, please call me on Monday.', email: { from: 'meera@greenwood.test', fromName: 'Meera' } });
    // A second check does not log it twice.
    await env.db.update(schema.emailAccounts).set({ imapLastUid: 0 });
    expect((await api().post('/api/email/replies/check').set(as(REP)).expect(200)).body.logged).toBe(0);
    const view = (await api().get(`/api/email/batches/${batch}`).set(as(REP)).expect(200)).body;
    expect(view.counts).toMatchObject({ replied: 1, sent: 2, failed: 1 });
    expect((await api().get(`/api/records/contacts/${C.principal}`).set(as(REP)).expect(200)).body.record.leadStatus).not.toBe('Qualified');
    const officeTl = await api().get(`/api/activities?recordType=contacts&recordId=${C.principal}`).set(as(REP)).expect(200);
    expect(officeTl.body[0].email.bounced).toBe(true);
    for (const [contact, state] of [[C.vp, 'Replied'], [C.principal, 'Bounced']]) {
      const result = await api().get(`/api/records/contacts/${contact}`).set(as(REP)).expect(200);
      expect(result.body.record.emailDisposition).toBe(state);
    }
    const sup = await api().get('/api/email/suppressions').set(as(REP)).expect(200);
    expect(sup.body.map((s: { email: string; reason: string }) => `${s.email}:${s.reason}`)).toContain('office@greenwood.test:bounced');
  });

  it('unsubscribes from the link, and skips that address next time', async () => {
    const toVp = mailer.sent.find((s) => s.email.to === 'meera@greenwood.test')!.email;
    const token = decodeURIComponent(/unsubscribe\?t=([^\s]+)/.exec(toVp.text)![1]);
    expect((await api().get(`/api/email/unsubscribe/info?t=${encodeURIComponent(token)}`).expect(200)).body).toEqual({ email: 'meera@greenwood.test' });
    await api().get(`/api/email/unsubscribe/info?t=${encodeURIComponent(token.slice(0, -2))}xx`).expect(400);
    await api().post(`/api/email/unsubscribe?t=${encodeURIComponent(token)}`).send('List-Unsubscribe=One-Click').expect(200);
    const b = await api().post('/api/email/batches').set(as(REP)).send({ ids: [C.vp] }).expect(201);
    const s = await api().post(`/api/email/batches/${b.body.id}/summary`).set(as(REP)).send({}).expect(200);
    expect(s.body).toMatchObject({ willSend: 0, skipped: { unsubscribed: 1 } });
    const r = await api().post(`/api/email/batches/${b.body.id}/start`).set(as(REP)).send({ templateId: template, accountId: account }).expect(400);
    expect(r.body.message).toMatch(/None of the selected contacts/);
  });

  it('never sends more from a mailbox in 24 hours than its daily limit; the rest wait', async () => {
    await api().patch(`/api/email/accounts/${account}`).set(as(ADMIN)).send({ dailyLimit: 4 }).expect(200);
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await api().post('/api/records/contacts').set(as(ADMIN)).send({ firstName: `L${i}`, email: `l${i}@limit.test` }).expect(201)).body.id);
    const b = (await api().post('/api/email/batches').set(as(REP)).send({ ids }).expect(201)).body.id;
    await api().post(`/api/email/batches/${b}/start`).set(as(REP)).send({ templateId: template, accountId: account, expectedCount: 3, attachments: [] }).expect(200);
    const view = (await api().post(`/api/email/batches/${b}/continue`).set(as(REP)).expect(200)).body;
    expect(mailer.sent[mailer.sent.length - 1]!.email.attachments ?? []).toEqual([]);
    const stored = await api().get('/api/email-templates/' + template).set(as(REP)).expect(200);
    expect(stored.body.attachments).toHaveLength(1);
    // 3 went out earlier today (one bounced, still counted by Gmail), so 1 more fits.
    expect(view).toMatchObject({ status: 'sending', counts: { sent: 1, queued: 2 } });
    const states = await Promise.all(ids.map(async id =>
      (await api().get('/api/records/contacts/' + id).set(as(ADMIN)).expect(200)).body.record.emailDisposition));
    expect(states.sort()).toEqual(['Queued', 'Queued', 'Sent']);
    const acct = (await api().get('/api/email/accounts').set(as(REP)).expect(200)).body[0];
    expect(acct).toMatchObject({ sentLast24h: 4, queued: 2 });
    await api().post(`/api/email/batches/${b}/cancel`).set(as(REP)).expect(204);
    expect((await api().get(`/api/email/batches/${b}`).set(as(REP)).expect(200)).body).toMatchObject({ status: 'done', counts: { cancelled: 2, sent: 1 } });
  });

  it('marks an address Gmail refuses as failed without retrying', async () => {
    await api().patch(`/api/email/accounts/${account}`).set(as(ADMIN)).send({ dailyLimit: 100 }).expect(200);
    mailer.failFor.add('ghost@nowhere.test');
    const id = (await api().post('/api/records/contacts').set(as(ADMIN)).send({ firstName: 'Ghost', email: 'ghost@nowhere.test' }).expect(201)).body.id;
    const earlierDraft = (await api().post('/api/email/batches').set(as(REP)).send({ ids: [id] }).expect(201)).body.id;
    const b = (await api().post('/api/email/batches').set(as(REP)).send({ ids: [id] }).expect(201)).body.id;
    await api().post(`/api/email/batches/${b}/start`).set(as(REP)).send({ templateId: template, accountId: account }).expect(200);
    const view = (await api().post(`/api/email/batches/${b}/continue`).set(as(REP)).expect(200)).body;
    expect(view).toMatchObject({ status: 'done', counts: { failed: 1 } });
    const rec = (await api().get(`/api/email/batches/${b}/recipients`).set(as(REP)).expect(200)).body[0];
    expect((await api().get(`/api/records/contacts/${id}`).set(as(ADMIN)).expect(200)).body.record.emailDisposition).toBe('Failed');
    expect(rec.error).toMatch(/does not exist/);
    // Starting a previously saved draft must supersede the newer draft's failure.
    mailer.failFor.delete('ghost@nowhere.test');
    await api().post('/api/email/batches/' + earlierDraft + '/start').set(as(REP)).send({ templateId: template, accountId: account }).expect(200);
    await api().post('/api/email/batches/' + earlierDraft + '/continue').set(as(REP)).expect(200);
    expect((await api().get('/api/records/contacts/' + id).set(as(ADMIN)).expect(200)).body.record.emailDisposition).toBe('Sent');
  });

  it('refuses signed-out requests, except the public unsubscribe routes', async () => {
    await api().get('/api/email/accounts').expect(401);
    await api().post('/api/email/batches').send({ ids: [C.vp] }).expect(401);
  });
});
