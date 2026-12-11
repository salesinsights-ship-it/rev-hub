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

describe('import', () => {
  let branchImport = '';
  it('previews a file and suggests column matches', async () => {
    const csv = 'School name,Branch name,City,PIN code,Board,Website\nGreenwood High,Sarjapur,Bengaluru,560035,ICSE,greenwood.example\n';
    const r = await api().post('/api/imports/preview').set(as(ADMIN)).send({ objectType: 'school-branches', csv }).expect(200);
    expect(r.body.suggest).toMatchObject({ 'School name': 'schoolName', 'Branch name': 'branchName', City: 'city', 'PIN code': 'pinCode', Board: 'board' });
  });
  it('imports school branches, then contacts that refer to them by name, with a row-by-row error report', async () => {
    const branches = 'School,Branch,City,PIN,Board\nGreenwood High,Sarjapur,Bengaluru,560035,ICSE\nDelhi Public School,Noida,Noida,201301,CBSE\n"Bad, Board School",Main,Pune,411001,Unknown\n';
    let r = await api().post('/api/imports').set(as(ADMIN)).send({ objectType: 'school-branches', fileName: 'branches.csv', csv: branches, mapping: { School: 'schoolName', Branch: 'branchName', City: 'city', PIN: 'pinCode', Board: 'board' } }).expect(201);
    branchImport = r.body.id;
    let done = await waitForImport(r.body.id);
    expect(done).toMatchObject({ status: 'done', rowsTotal: 3, rowsCreated: 2, rowsFailed: 1 });
    expect(done.errors[0]).toMatchObject({ rowNo: 4 });
    expect(done.errors[0].errors[0]).toMatch(/Board must be one of/);

    const people = [
      'First name,Last name,Email,Mobile,Designation,School branch,Owner',
      'Asha,Rao,asha@greenwood.example,98450 12345,Principal,"Greenwood High, Sarjapur",rep1@suraasa.com',
      'Vikram,Singh,vikram@dps.example,+91 99999 00000,Director,"Delhi Public School, Noida",',
      'Dup,Licate,asha@greenwood.example,,,,',
      'No,School,no.school@example.com,,,Nowhere School,',
      'Bad,Phone,bad.phone@example.com,12,,,',
    ].join('\n');
    r = await api().post('/api/imports').set(as(ADMIN)).send({ objectType: 'contacts', fileName: 'principals.csv', csv: people, mapping: { 'First name': 'firstName', 'Last name': 'lastName', Email: 'email', Mobile: 'mobile', Designation: 'designation', 'School branch': 'primaryBranchId', Owner: 'ownerId' } }).expect(201);
    done = await waitForImport(r.body.id);
    // One row repeats an earlier email: a duplicate, counted apart from the two rows that failed.
    expect(done).toMatchObject({ status: 'done', rowsCreated: 2, rowsFailed: 2, rowsDuplicate: 1 });
    expect(done.errors.map((e: { rowNo: number }) => e.rowNo)).toEqual([4, 5, 6]);
    const list = await api().get('/api/records/contacts?q=asha').set(as(ADMIN)).expect(200);
    expect(list.body.rows[0]).toMatchObject({ mobile: '+919845012345', ownerId: U.rep1, originalSource: 'Import', originalSourceDetail: 'principals.csv' });
    expect(list.body.refs.school_branch[list.body.rows[0].primaryBranchId]).toBe('Greenwood High, Sarjapur');
    const csv = await api().get(`/api/imports/${r.body.id}/errors.csv`).set(as(ADMIN)).expect(200);
    expect(parseCsv(csv.text).length).toBe(4);
  });
  it('updates existing contacts matched on email', async () => {
    const r = await api().post('/api/imports').set(as(ADMIN)).send({ objectType: 'contacts', fileName: 'update.csv', mode: 'both', matchOn: 'email', csv: 'email,designation\nASHA@greenwood.example,Trustee\nnew.person@example.com,CEO\n', mapping: { email: 'email', designation: 'designation' } }).expect(201);
    const done = await waitForImport(r.body.id);
    expect(done).toMatchObject({ rowsUpdated: 1, rowsCreated: 1, rowsFailed: 0 });
    const list = await api().get('/api/records/contacts?q=asha').set(as(ADMIN)).expect(200);
    expect(list.body.rows[0].designation).toBe('Trustee');
    const h = await api().get(`/api/records/contacts/${list.body.rows[0].id}/history`).set(as(ADMIN)).expect(200);
    expect(h.body.rows[0]).toMatchObject({ propertyKey: 'designation', changeSource: 'import' });
  });
  it('imports deals by pipeline and stage name', async () => {
    const csv = 'Deal,Pipeline,Stage,Amount,Close date,Lost reason\nGreenwood TDC,TDC,Proposal sent,250000,2027-01-15,\nDPS SURE,SURE,,90000,,\nLost one,HIRE,Closed lost,,,Budget\nWon no amount,CPAT,Closed won,,,\nWrong stage,TDC,Pilot,,,\n';
    const r = await api().post('/api/imports').set(as(ADMIN)).send({ objectType: 'deals', fileName: 'deals.csv', csv, mapping: { Deal: 'name', Pipeline: 'pipelineId', Stage: 'stageId', Amount: 'amount', 'Close date': 'closeDate', 'Lost reason': 'lostReason' } }).expect(201);
    const done = await waitForImport(r.body.id);
    expect(done).toMatchObject({ rowsCreated: 3, rowsFailed: 2 });
    const board = await api().get('/api/pipelines/00000000-0000-7000-8000-000000000301/board').set(as(ADMIN)).expect(200);
    expect(board.body.stages.find((s: { name: string }) => s.name === 'Proposal sent').deals[0]).toMatchObject({ name: 'Greenwood TDC', amount: 250000 });
  });
  it('only roles with import rights can import, and reps cannot see others’ imports', async () => {
    for (const u of [U.rep1, U.mgr, U.ro]) await api().post('/api/imports').set(as(u)).send({ objectType: 'contacts', fileName: 'x.csv', csv: 'email\na@b.co\n', mapping: { email: 'email' } }).expect(403);
    await api().get(`/api/imports/${branchImport}`).set(as(U.rep1)).expect(404);
    // A sales manager can import, but only records owned by their team.
    const r = await api().post('/api/imports').set(as(U.lead)).send({ objectType: 'contacts', fileName: 'team.csv', csv: 'email,owner\nteam1@example.com,rep2@suraasa.com\nteam2@example.com,admin\nteam3@example.com,anisha.behera@suraasa.com\n', mapping: { email: 'email', owner: 'ownerId' } }).expect(201);
    const done = await waitForImport(r.body.id, U.lead);
    expect(done).toMatchObject({ rowsCreated: 1, rowsFailed: 2 });
  });
});

describe('export', () => {
  it('exports the filtered table with names, and protects against spreadsheet formulas', async () => {
    await api().post('/api/records/contacts').set(as(ADMIN)).send({ firstName: '=HYPERLINK("x")', email: 'formula@example.com' }).expect(201);
    const r = await api().get('/api/records/contacts/export?q=example.com').set(as(ADMIN)).expect(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    const rows = parseCsv(r.text);
    expect(rows[0].slice(0, 4)).toEqual(['Record ID', 'First name', 'Last name', 'Email']);
    const f = rows.find((x) => x[3] === 'formula@example.com')!;
    expect(f[1]).toBe(`'=HYPERLINK("x")`);
    const asha = (await api().get('/api/records/contacts/export?q=asha').set(as(ADMIN))).text;
    expect(asha).toContain('Greenwood High, Sarjapur');
    expect(asha).toContain('rep1');
  });
  it('reps and read-only users cannot export; a sales manager exports only the team’s records', async () => {
    await api().get('/api/records/contacts/export').set(as(U.rep1)).expect(403);
    await api().get('/api/records/contacts/export').set(as(U.ro)).expect(403);
    const r = await api().get('/api/records/contacts/export').set(as(U.lead)).expect(200);
    expect(Number(r.headers['x-row-count'])).toBe(2); // asha (rep1) and team1 (rep2)
  });
});

describe('bulk edit', () => {
  let ids: string[] = [];
  it('an admin assigns an owner to selected rows, with history', async () => {
    ids = (await api().get('/api/records/contacts?q=example&limit=25').set(as(ADMIN))).body.rows.map((r: { id: string }) => r.id);
    const r = await api().post('/api/records/contacts/bulk').set(as(ADMIN)).send({ action: 'update', ids: ids.slice(0, 2), changes: { ownerId: U.rep2, lifecycleStage: 'Lead' } }).expect(200);
    expect(r.body.affected).toBe(2);
    const h = await api().get(`/api/records/contacts/${ids[0]}/history`).set(as(ADMIN)).expect(200);
    expect(h.body.rows.map((x: { propertyKey: string }) => x.propertyKey)).toEqual(expect.arrayContaining(['ownerId', 'lifecycleStage']));
  });
  it('applies to every row matching the filters, but only those the role may edit', async () => {
    const r = await api().post('/api/records/contacts/bulk').set(as(U.rep2)).send({ action: 'update', q: 'example', changes: { lifecycleStage: 'Customer' } }).expect(200);
    const mine = (await api().get(`/api/records/contacts?ownerId=${U.rep2}&q=example`).set(as(U.rep2))).body.total;
    expect(r.body.affected).toBe(mine);
    await api().post('/api/records/contacts/bulk').set(as(U.rep2)).send({ action: 'update', ids, changes: { ownerId: U.rep1 } }).expect(403);
    await api().post('/api/records/contacts/bulk').set(as(U.rep2)).send({ action: 'delete', ids }).expect(403);
    await api().post('/api/records/contacts/bulk').set(as(U.ro)).send({ action: 'update', ids, changes: { lifecycleStage: 'Lead' } }).expect(403);
  });
  it('refuses fields that need their own screen, and bad values', async () => {
    await api().post('/api/records/contacts/bulk').set(as(ADMIN)).send({ action: 'update', ids, changes: { email: 'x@y.z' } }).expect(400);
    await api().post('/api/records/contacts/bulk').set(as(ADMIN)).send({ action: 'update', ids, changes: { designation: 'Janitor' } }).expect(400);
    await api().post('/api/records/deals/bulk').set(as(ADMIN)).send({ action: 'update', changes: { stageId: 'x' } }).expect(400);
  });
  it('bulk delete sends rows to the recycle bin', async () => {
    const r = await api().post('/api/records/contacts/bulk').set(as(ADMIN)).send({ action: 'delete', ids: [ids[0]] }).expect(200);
    expect(r.body.affected).toBe(1);
    await api().get(`/api/records/contacts/${ids[0]}`).set(as(ADMIN)).expect(404);
    await api().post(`/api/records/contacts/${ids[0]}/restore`).set(as(ADMIN)).expect(204);
  });
});

describe('saved views', () => {
  it('saves private, team and everyone views; read-only users keep theirs private', async () => {
    const mine = (await api().post('/api/records/contacts/views').set(as(U.rep1)).send({ name: 'My principals', filter: { designation: 'Principal' }, sort: { key: 'lastName', dir: 'asc' }, columns: ['name', 'email'] }).expect(201)).body.id;
    await api().post('/api/records/contacts/views').set(as(U.rep1)).send({ name: 'Team list', visibility: 'team' }).expect(201);
    await api().post('/api/records/contacts/views').set(as(ADMIN)).send({ name: 'All CBSE', visibility: 'everyone' }).expect(201);
    await api().post('/api/records/contacts/views').set(as(U.ro)).send({ name: 'Shared', visibility: 'everyone' }).expect(403);
    await api().post('/api/records/contacts/views').set(as(U.ro)).send({ name: 'Just me' }).expect(201);
    await api().post('/api/records/contacts/views').set(as(U.rep1)).send({ name: 'Bad', filter: { email: 'x' } }).expect(400);
    const names = (u: string) => api().get('/api/records/contacts/views').set(as(u)).then((r) => r.body.map((v: { name: string }) => v.name));
    expect(await names(U.rep1)).toEqual(['All CBSE', 'My principals', 'Team list']);
    expect(await names(U.rep2)).toEqual(['All CBSE', 'Team list']);
    expect(await names(U.mgr)).toEqual(['All CBSE']);
    await api().patch(`/api/views/${mine}`).set(as(U.rep2)).send({ name: 'Hijack' }).expect(403);
    await api().patch(`/api/views/${mine}`).set(as(U.rep1)).send({ name: 'Principals' }).expect(204);
    await api().delete(`/api/views/${mine}`).set(as(U.rep1)).expect(204);
  });
});

describe('tasks', () => {
  let contactId = '';
  let task = '';
  it('a rep creates a task linked to a contact; it shows on the record and in their list', async () => {
    contactId = (await api().get('/api/records/contacts?q=asha').set(as(ADMIN))).body.rows[0].id;
    const due = new Date(Date.now() - 86_400_000).toISOString();
    task = (await api().post('/api/tasks').set(as(U.rep1)).send({ subject: 'Call Asha about the TDC proposal', taskType: 'call', dueAt: due, priority: 'high', links: [{ objectType: 'contact', recordId: contactId }] }).expect(201)).body.id;
    const overdue = await api().get('/api/tasks?due=overdue&status=open').set(as(U.rep1)).expect(200);
    expect(overdue.body[0]).toMatchObject({ id: task, taskType: 'call', priority: 'high', ownerId: U.rep1, links: [{ objectType: 'contact', recordId: contactId }] });
    const onRecord = await api().get(`/api/tasks?recordType=contacts&recordId=${contactId}`).set(as(ADMIN)).expect(200);
    expect(onRecord.body.map((x: { id: string }) => x.id)).toEqual([task]);
  });
  it('scopes: reps see their own tasks, managers their team’s, read-only can look', async () => {
    expect((await api().get('/api/tasks').set(as(U.rep2))).body).toHaveLength(0);
    expect((await api().get('/api/tasks').set(as(U.lead))).body).toHaveLength(1);
    expect((await api().get('/api/tasks').set(as(U.ro))).body).toHaveLength(1);
    await api().patch(`/api/tasks/${task}`).set(as(U.rep2)).send({ status: 'done' }).expect(404);
    await api().post('/api/tasks').set(as(U.rep1)).send({ subject: 'For someone else', ownerId: U.rep2 }).expect(403);
    await api().post('/api/tasks').set(as(U.lead)).send({ subject: 'For my rep', ownerId: U.rep2 }).expect(201);
    await api().post('/api/tasks').set(as(U.ro)).send({ subject: 'Nope' }).expect(403);
  });
  it('marks done and deletes', async () => {
    await api().patch(`/api/tasks/${task}`).set(as(U.rep1)).send({ status: 'done' }).expect(204);
    const all = await api().get('/api/tasks?status=done').set(as(U.rep1)).expect(200);
    expect(all.body[0].completedAt).toBeTruthy();
    await api().post('/api/tasks').set(as(U.rep1)).send({ subject: '' }).expect(400);
    await api().post('/api/tasks').set(as(U.rep1)).send({ subject: 'x', taskType: 'fax' }).expect(400);
    await api().delete(`/api/tasks/${task}`).set(as(U.rep1)).expect(204);
    expect((await api().get('/api/tasks?status=done').set(as(U.rep1))).body).toHaveLength(0);
  });
});
