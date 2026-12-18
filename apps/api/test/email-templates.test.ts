// Email templates: who can make, change and delete them, merge-field checks, and previews filled in for a contact.
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plainTextToHtml, schema } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { AppModule } from '../src/app.module';
import type { SessionReader } from '../src/tokens';

const ORG = '00000000-0000-7000-8000-000000000001';
const ADMIN = '00000000-0000-7000-8000-000000000501';
const ROLE = { rep: '00000000-0000-7000-8000-000000000405', manager: '00000000-0000-7000-8000-000000000404', readOnly: '00000000-0000-7000-8000-000000000406' };
const U = { rep1: 'e1000000-0000-7000-8000-000000000001', rep2: 'e1000000-0000-7000-8000-000000000002', mgr: 'e1000000-0000-7000-8000-000000000003', ro: 'e1000000-0000-7000-8000-000000000004' };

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
let contact = '';
let bare = '';

beforeAll(async () => {
  env = await freshDatabase();
  const add = async (id: string, name: string, roleId: string) => {
    await env.db.insert(schema.users).values({ id, orgId: ORG, email: `${name.replace(/\s/g, '.')}@suraasa.com`, name, status: 'active' });
    await env.db.insert(schema.userRoles).values({ orgId: ORG, userId: id, roleId });
  };
  await add(U.rep1, 'Rep One', ROLE.rep);
  await add(U.rep2, 'Rep Two', ROLE.rep);
  await add(U.mgr, 'Manager', ROLE.manager);
  await add(U.ro, 'Read Only', ROLE.readOnly);
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
  const branch = (await api().post('/api/records/school-branches').set(as(ADMIN)).send({ schoolName: 'Greenwood High', branchName: 'Sarjapur', city: 'Bengaluru', state: 'Karnataka' }).expect(201)).body.id;
  contact = (await api().post('/api/records/contacts').set(as(ADMIN)).send({ firstName: 'Asha', lastName: 'Rao', designation: 'Principal', email: 'asha@greenwood.test', primaryBranchId: branch }).expect(201)).body.id;
  bare = (await api().post('/api/records/contacts').set(as(ADMIN)).send({ email: 'office@school.test' }).expect(201)).body.id;
});
afterAll(async () => { await app?.close(); await env?.drop(); });

const intro = { name: 'Intro to TDC', subject: 'Teacher training for {{school_name}}', body: 'Dear {{first_name ?? "Sir/Madam"}},\n\nI am {{sender_name}} from Suraasa. See https://www.suraasa.com/tdc.\n\nRegards,\n{{sender_name}}' };

describe('email templates', () => {
  let id = '';
  it('lets a rep create a template that everyone can then see', async () => {
    id = (await api().post('/api/email-templates').set(as(U.rep1)).send(intro).expect(201)).body.id;
    const list = await api().get('/api/email-templates').set(as(U.mgr)).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ id, name: 'Intro to TDC', subject: intro.subject, body: intro.body, createdByName: 'Rep One', can: { edit: false, delete: false } });
    const own = await api().get(`/api/email-templates/${id}`).set(as(U.rep1)).expect(200);
    expect(own.body.can).toEqual({ edit: true, delete: true });
  });

  it('checks the name, subject, body and merge fields', async () => {
    const bad = (b: object) => api().post('/api/email-templates').set(as(U.rep1)).send(b).expect(400);
    expect((await bad({ ...intro, name: 'intro to tdc' })).body.message).toMatch(/already a template/);
    expect((await bad({ ...intro, name: 'X', subject: '' })).body.message).toMatch(/subject/);
    expect((await bad({ ...intro, name: 'X', body: '  ' })).body.message).toMatch(/Write the email/);
    const typo = await bad({ ...intro, name: 'X', body: 'Hi {{frist_name}}' });
    expect(typo.body.message).toMatch(/\{\{frist_name\}\} is not a field/);
  });

  it('fills in a preview for a real contact, and for a sample contact', async () => {
    const r = await api().post('/api/email-templates/preview').set(as(U.rep1)).send({ ...intro, contactId: contact }).expect(200);
    expect(r.body.subject).toBe('Teacher training for Greenwood High');
    expect(r.body.text).toBe('Dear Asha,\n\nI am Rep One from Suraasa. See https://www.suraasa.com/tdc.\n\nRegards,\nRep One');
    expect(r.body.html).toContain('<a href="https://www.suraasa.com/tdc">https://www.suraasa.com/tdc</a>.');
    expect(r.body.emptyFields).toEqual([]);
    expect(r.body.contactName).toBe('Asha Rao');

    const b = await api().post('/api/email-templates/preview').set(as(U.rep1)).send({ ...intro, contactId: bare }).expect(200);
    expect(b.body.text.startsWith('Dear Sir/Madam,')).toBe(true);
    expect(b.body.emptyFields).toEqual(['school_name']);

    const s = await api().post('/api/email-templates/preview').set(as(U.rep1)).send(intro).expect(200);
    expect(s.body.subject).toBe('Teacher training for Greenwood High School');
    expect(s.body.text).toContain('I am Rep One');
  });

  it('lets any rep edit, but only the author or an admin delete', async () => {
    await api().patch(`/api/email-templates/${id}`).set(as(U.rep2)).send({ subject: 'Training for {{school_name}}' }).expect(204);
    const after = await api().get(`/api/email-templates/${id}`).set(as(U.rep1)).expect(200);
    expect(after.body).toMatchObject({ subject: 'Training for {{school_name}}', updatedByName: 'Rep Two' });
    await api().patch(`/api/email-templates/${id}`).set(as(U.mgr)).send({ subject: 'x' }).expect(403);
    await api().post('/api/email-templates').set(as(U.ro)).send({ ...intro, name: 'RO' }).expect(403);
    await api().delete(`/api/email-templates/${id}`).set(as(U.rep2)).expect(403);
    await api().delete(`/api/email-templates/${id}`).set(as(U.rep1)).expect(204);
    await api().get(`/api/email-templates/${id}`).set(as(U.rep1)).expect(404);
    // The name is free again once the template is deleted.
    await api().post('/api/email-templates').set(as(U.rep1)).send(intro).expect(201);
  });

  it('records changes in the audit log, and refuses signed-out requests', async () => {
    const rows = await env.db.select().from(schema.auditLog);
    expect(rows.filter((r) => r.objectType === 'email_template').map((r) => r.action)).toEqual(expect.arrayContaining(['email_template.create', 'email_template.update', 'email_template.delete']));
    await api().get('/api/email-templates').expect(401);
  });

  it('turns plain text into safe HTML', () => {
    expect(plainTextToHtml('Hi <b>you</b>\nline two\n\nnew para')).toContain('<p style="margin:0 0 1em">Hi &lt;b&gt;you&lt;/b&gt;<br>line two</p><p style="margin:0 0 1em">new para</p>');
  });
});

it('stores template files, omits file data from lists and supports explicit removal', async () => {
  const path = '/api/email-templates';
  const file = { filename: 'Handout.pdf', base64: Buffer.from('%PDF-1.7 sample').toString('base64') };
  const owner = as(U.rep1);
  await api().post(path).set(owner).send({ ...intro, attachments: [{ ...file, filename: 'bad.exe' }] }).expect(400);
  const result = await api().post(path).set(owner).send({ ...intro, name: 'Handout', attachments: [file] }).expect(201);
  const url = path + '/' + result.body.id;
  const row = (await api().get(path).set(owner).expect(200)).body.find((r: { id: string }) => r.id === result.body.id);
  expect(row.attachmentCount).toBe(1);
  expect(row.attachments).toBeUndefined();
  await api().patch(url).set(owner).send({ subject: 'Updated' }).expect(204);
  expect((await api().get(url).set(owner).expect(200)).body.attachments).toMatchObject([file]);
  await api().patch(url).set(owner).send({ attachments: [] }).expect(204);
  expect((await api().get(url).set(owner).expect(200)).body.attachments).toEqual([]);
});
