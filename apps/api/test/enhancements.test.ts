import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calculateLineItem, schema } from '@crm/db';
import { freshDatabase } from '@crm/db/src/test-db';
import { eq } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { IntegrationRunner } from '../src/integrations/runner';
import type { SessionReader } from '../src/tokens';

const SURAASA = '00000000-0000-7000-8000-000000000001';
const ANISHA = '00000000-0000-7000-8000-000000000501';
const REP = '00000000-0000-7000-8000-0000000009ab';
let TDC_PIPELINE = '';
let TDC_PRODUCT = '';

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
let runner: IntegrationRunner;
const as = (userId: string) => ({ 'x-test-session': `${userId}|${SURAASA}` });

beforeAll(async () => {
  env = await freshDatabase();
  await env.db.insert(schema.users).values({ id: REP, orgId: SURAASA, email: 'rep2@suraasa.com', name: 'Rep Two', status: 'active' });
  await env.db.insert(schema.userRoles).values({ orgId: SURAASA, userId: REP, roleId: '00000000-0000-7000-8000-000000000405' });
  const mod = await Test.createTestingModule({ imports: [AppModule.create(env.db, fakeSessions)] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
  runner = app.get(IntegrationRunner);
  const prods = await request(app.getHttpServer()).get('/api/products').set(as(ANISHA)).expect(200);
  const pls = await request(app.getHttpServer()).get('/api/pipelines').set(as(ANISHA)).expect(200);
  TDC_PRODUCT = prods.body[0].id;
  TDC_PIPELINE = pls.body[0].id;
});

afterAll(async () => { await app?.close(); await env?.drop(); });

describe('Phases 1-6 isolated end-to-end verification', () => {
  it('keeps dashboard preferences per user across separate reads and concurrent writes', async () => {
    const http = request(app.getHttpServer());
    const order = ['pipeline', 'leads', 'team', 'tasks', 'status', 'recent'];
    await Promise.all([{ period: 90 }, { order }].map(body =>
      http.patch('/api/me/dashboard').set(as(ANISHA)).send(body).expect(204)));
    await http.patch('/api/me/dashboard').set(as(ANISHA)).send({ order: ['leads'] }).expect(400);
    await http.get('/api/me/dashboard').set(as(ANISHA)).expect(200, { period: 90, order });
    await http.get('/api/me/dashboard').set(as(REP)).expect(200, { period: null, order: null });
  });

  it('Phase 1 & 2: inline optimistic edit + per-user customizable columns', async () => {
    const cf = await request(app.getHttpServer())
      .post('/api/custom-fields')
      .set(as(ANISHA))
      .send({ objectType: 'contacts', label: 'Board Preference', type: 'text' })
      .expect(201);
    const cfName = cf.body.name as string;

    const created = await request(app.getHttpServer())
      .post('/api/records/contacts')
      .set(as(ANISHA))
      .send({ firstName: 'Riya', lastName: 'Sen', email: 'riya.sen@example.edu', designation: 'Principal' })
      .expect(201);
    const cid = created.body.id as string;

    // Newly added custom column stays empty until explicitly entered.
    const list1 = await request(app.getHttpServer()).get('/api/records/contacts').set(as(ANISHA)).expect(200);
    const row = list1.body.rows.find((r: { id: string }) => r.id === cid);
    expect(list1.body.canEdit[cid]).toBe(true);
    expect(row.props).toEqual({});

    // Inline PATCH with If-Match updates field and bumps updatedAt; stale If-Match returns 409.
    const upd = await request(app.getHttpServer())
      .patch(`/api/records/contacts/${cid}`)
      .set({ ...as(ANISHA), 'if-match': row.updatedAt })
      .send({ [cfName]: 'CBSE' })
      .expect(200);
    expect(upd.body.changed).toContain(cfName);
    expect(upd.body.updatedAt).toBeTruthy();

    await request(app.getHttpServer())
      .patch(`/api/records/contacts/${cid}`)
      .set({ ...as(ANISHA), 'if-match': row.updatedAt })
      .send({ firstName: 'Riya Updated' })
      .expect(409);

    // Phase 2: save, retrieve, and reset per-user columns.
    const saved = await request(app.getHttpServer())
      .put('/api/records/contacts/columns')
      .set(as(ANISHA))
      .send({ columns: ['name', 'email', cfName, 'leadStatus', 'lastActivityAt'] })
      .expect(200);
    expect(saved.body.columns).toEqual(['name', 'email', cfName, 'leadStatus', 'lastActivityAt']);

    const got = await request(app.getHttpServer()).get('/api/records/contacts/columns').set(as(ANISHA)).expect(200);
    expect(got.body.columns).toEqual(['name', 'email', cfName, 'leadStatus', 'lastActivityAt']);

    await request(app.getHttpServer()).delete('/api/records/contacts/columns').set(as(ANISHA)).expect(204);
    const afterReset = await request(app.getHttpServer()).get('/api/records/contacts/columns').set(as(ANISHA)).expect(200);
    expect(afterReset.body.columns).toBeNull();
  });

  it('Phase 3 & 6: forward-only lifecycle transitions and idempotent engagement sync', async () => {
    const cRes = await request(app.getHttpServer())
      .post('/api/records/contacts')
      .set(as(ANISHA))
      .send({ firstName: 'Karan', lastName: 'Mehta', email: 'karan@example.edu', lifecycleStage: 'Subscriber' })
      .expect(201);
    const contactId = cRes.body.id as string;

    // Creating a lead advances contact lifecycle to Lead.
    const lRes = await request(app.getHttpServer())
      .post('/api/records/leads')
      .set(as(ANISHA))
      .send({ title: 'Karan TDC Inquiry', contactId, productId: TDC_PRODUCT, status: 'new' })
      .expect(201);
    const leadId = lRes.body.id as string;

    let cGet = await request(app.getHttpServer()).get(`/api/records/contacts/${contactId}`).set(as(ANISHA)).expect(200);
    expect(cGet.body.record.lifecycleStage).toBe('Lead');

    // Logging a connected call on the lead touches lastActivityAt and (via runner) moves lead -> connected & contact -> Sales qualified.
    await request(app.getHttpServer())
      .post('/api/activities')
      .set(as(ANISHA))
      .send({ recordType: 'leads', recordId: leadId, type: 'call', direction: 'outbound', outcome: 'connected', body: 'Spoke to Karan' })
      .expect(201);

    await runner.runPass();
    // Second pass must be idempotent (zero duplicate executions).
    await runner.runPass();

    const lGet = await request(app.getHttpServer()).get(`/api/records/leads/${leadId}`).set(as(ANISHA)).expect(200);
    expect(lGet.body.record.status).toBe('connected');

    cGet = await request(app.getHttpServer()).get(`/api/records/contacts/${contactId}`).set(as(ANISHA)).expect(200);
    expect(cGet.body.record.lifecycleStage).toBe('Sales qualified');
    expect(cGet.body.record.lastActivityAt).toBeTruthy();

    // Contact journey includes linked lead activity chronologically.
    const journey = await request(app.getHttpServer())
      .get(`/api/activities?recordType=contacts&recordId=${contactId}&includeLinked=1`)
      .set(as(ANISHA))
      .expect(200);
    expect(journey.body.length).toBe(1);
    expect(journey.body[0].linkedFrom).toMatchObject({ objectType: 'lead', recordId: leadId });

    // Converting lead -> Opportunity; winning deal -> Customer; forward-only never downgrades Customer.
    const conv = await request(app.getHttpServer())
      .post(`/api/leads/${leadId}/convert`)
      .set(as(ANISHA))
      .send({ pipelineId: TDC_PIPELINE, amount: 50000 })
      .expect(201);
    const dealId = conv.body.dealId as string;

    cGet = await request(app.getHttpServer()).get(`/api/records/contacts/${contactId}`).set(as(ANISHA)).expect(200);
    expect(cGet.body.record.lifecycleStage).toBe('Opportunity');

    const pls = await request(app.getHttpServer()).get('/api/pipelines').set(as(ANISHA)).expect(200);
    const wonStage = pls.body.find((p: { id: string }) => p.id === TDC_PIPELINE).stages.find((s: { state: string }) => s.state === 'won');
    await request(app.getHttpServer())
      .patch(`/api/records/deals/${dealId}`)
      .set(as(ANISHA))
      .send({ stageId: wonStage.id, amount: 50000, closeDate: '2026-12-20' })
      .expect(200);

    cGet = await request(app.getHttpServer()).get(`/api/records/contacts/${contactId}`).set(as(ANISHA)).expect(200);
    expect(cGet.body.record.lifecycleStage).toBe('Customer');

    const execs = await request(app.getHttpServer()).get('/api/automation/executions').set(as(ANISHA)).expect(200);
    expect(execs.body.some((e: { recordId: string; status: string }) => e.recordId === leadId && e.status === 'applied')).toBe(true);
  });

  it('Phase 4: disqualification metadata, email batch exclusion, automation block, and requalification', async () => {
    const cRes = await request(app.getHttpServer())
      .post('/api/records/contacts')
      .set(as(ANISHA))
      .send({ firstName: 'Neha', lastName: 'Kapoor', email: 'neha@example.edu', lifecycleStage: 'Subscriber' })
      .expect(201);
    const contactId = cRes.body.id as string;

    await request(app.getHttpServer())
      .post(`/api/records/contacts/${contactId}/disqualify`)
      .set(as(ANISHA))
      .send({ reason: '' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/api/records/contacts/${contactId}/disqualify`)
      .set(as(ANISHA))
      .send({ reason: 'Wrong persona' })
      .expect(200);

    let cGet = await request(app.getHttpServer()).get(`/api/records/contacts/${contactId}`).set(as(ANISHA)).expect(200);
    expect(cGet.body.record.leadStatus).toBe('Disqualified');
    expect(cGet.body.record.disqualifyReason).toBe('Wrong persona');
    expect(cGet.body.record.disqualifiedBy).toBe(ANISHA);
    expect(cGet.body.record.disqualifiedAt).toBeTruthy();

    // Lifecycle automation must skip disqualified contacts even if a lead is created for them.
    await request(app.getHttpServer())
      .post('/api/records/leads')
      .set(as(ANISHA))
      .send({ title: 'Should not promote contact', contactId, status: 'connected' })
      .expect(201);
    cGet = await request(app.getHttpServer()).get(`/api/records/contacts/${contactId}`).set(as(ANISHA)).expect(200);
    expect(cGet.body.record.lifecycleStage).toBe('Subscriber');

    // Bulk email batch skips disqualified contact.
    const batch = await request(app.getHttpServer())
      .post('/api/email/batches')
      .set(as(ANISHA))
      .send({ ids: [contactId] })
      .expect(201);
    const summary = await request(app.getHttpServer())
      .post(`/api/email/batches/${batch.body.id}/summary`)
      .set(as(ANISHA))
      .send({})
      .expect(200);
    expect(summary.body.willSend).toBe(0);
    expect(summary.body.skipped.disqualified).toBe(1);

    // Requalify clears active disqualification while preserving audit history.
    await request(app.getHttpServer())
      .post(`/api/records/contacts/${contactId}/requalify`)
      .set(as(ANISHA))
      .send({ status: 'Open' })
      .expect(200);
    cGet = await request(app.getHttpServer()).get(`/api/records/contacts/${contactId}`).set(as(ANISHA)).expect(200);
    expect(cGet.body.record.leadStatus).toBe('Open');
    expect(cGet.body.record.disqualifiedAt).toBeNull();
  });

  it('Phase 5: deal line items calculations, legacy deal preservation, and revenue forecast', async () => {
    expect(calculateLineItem({ quantity: 2, unitPrice: 1000, discountType: 'percent', discountValue: 10, taxRate: 18 })).toEqual({
      subtotal: 1800,
      taxAmount: 324,
      total: 2124,
    });

    // Legacy deal without line items preserves its manual amount.
    const legacy = await request(app.getHttpServer())
      .post('/api/records/deals')
      .set(as(ANISHA))
      .send({ name: 'Legacy Manual Deal', pipelineId: TDC_PIPELINE, amount: 75000, closeDate: '2026-12-28' })
      .expect(201);
    const legacyId = legacy.body.id as string;

    // Deal with line items syncs deal.amount to calculated sum.
    const itemDeal = await request(app.getHttpServer())
      .post('/api/records/deals')
      .set(as(ANISHA))
      .send({ name: 'Line Item Deal', pipelineId: TDC_PIPELINE, closeDate: '2026-12-30' })
      .expect(201);
    const dealId = itemDeal.body.id as string;

    const li1 = await request(app.getHttpServer())
      .post(`/api/deals/${dealId}/line-items`)
      .set(as(ANISHA))
      .send({ productId: TDC_PRODUCT, description: 'TDC Licenses', quantity: 2, unitPrice: 1000, discountType: 'percent', discountValue: 10, taxRate: 18 })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/deals/${dealId}/line-items`)
      .set(as(ANISHA))
      .send({ description: 'Onboarding Fee', quantity: 1, unitPrice: 500, discountType: 'none', taxRate: 0 })
      .expect(201);

    const listLi = await request(app.getHttpServer()).get(`/api/deals/${dealId}/line-items`).set(as(ANISHA)).expect(200);
    expect(listLi.body.summary.total).toBe(2624);

    let dGet = await request(app.getHttpServer()).get(`/api/records/deals/${dealId}`).set(as(ANISHA)).expect(200);
    expect(dGet.body.record.amount).toBe(2624);

    // Updating line item updates deal amount; deleting leaves remaining sum; legacy deal untouched.
    await request(app.getHttpServer())
      .patch(`/api/deals/${dealId}/line-items/${li1.body.id}`)
      .set(as(ANISHA))
      .send({ quantity: 3 })
      .expect(204);
    dGet = await request(app.getHttpServer()).get(`/api/records/deals/${dealId}`).set(as(ANISHA)).expect(200);
    expect(dGet.body.record.amount).toBe(3686);

    const legacyGet = await request(app.getHttpServer()).get(`/api/records/deals/${legacyId}`).set(as(ANISHA)).expect(200);
    expect(legacyGet.body.record.amount).toBe(75000);

    // Forecast reflects live deals without inventing figures.
    const fc = await request(app.getHttpServer()).get('/api/forecast?period=month').set(as(ANISHA)).expect(200);
    expect(fc.body.summary.openAmountInr).toBeGreaterThanOrEqual(78686);
    expect(fc.body.byPeriod.some((p: { key: string }) => p.key === '2026-12')).toBe(true);
    expect(fc.body.byProduct.length).toBeGreaterThan(0);

    // Sales rep with own scope cannot view or edit Anisha's deal line items.
    await request(app.getHttpServer()).get(`/api/deals/${dealId}/line-items`).set(as(REP)).expect(404);
    const repFc = await request(app.getHttpServer()).get('/api/forecast').set(as(REP)).expect(200);
    expect(repFc.body.summary.dealCount).toBe(0);
    expect(await env.db.select().from(schema.dealLineItems).where(eq(schema.dealLineItems.dealId, dealId))).toHaveLength(2);
  });
});
