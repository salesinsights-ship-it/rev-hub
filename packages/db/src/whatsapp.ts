// WhatsApp messages to contacts, and logging them on the contact's timeline (migration 0007).
//
// How a bulk send works (the same steps as bulk email, see email.ts):
// 1. Someone selects contacts and presses "Send WhatsApp". A draft batch is made with one row per contact.
// 2. On the send screen they pick a WhatsApp template and a sender. The summary works out, before anything is sent,
//    who will get a message: one per mobile number (contacts sharing a school office mobile get one between them),
//    nobody with only a landline, and nobody who said stop. See whatsapp-numbers.ts.
// 3. "Start" freezes the message into the batch and queues one row per number.
//    - Phone sender (someone's own WhatsApp): nothing is sent by Rev Hub. The person goes through the queue one
//      contact at a time; Rev Hub opens WhatsApp with the message typed in, the person presses Send there, then
//      marks it sent here. A small daily cap applies, because WhatsApp bans personal numbers used for bulk sending.
//    - Business API sender: Rev Hub sends Meta-approved templates itself (apps/api/src/whatsapp).
// 4. Each message that goes out becomes a 'whatsapp' activity on the contact's timeline. Replies are logged there too:
//    automatically for Business API numbers, by hand ("Log WhatsApp reply") for phone senders.
import { and, asc, count, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { conflict, forbidden, invalid, notFound, requireScope, scopeFor, type Actor } from './access';
import { mergeContextFor, renderEmail } from './email-templates';
import { newId } from './ids';
import { renderText } from './integrations/template';
import { listWhere, objectDef } from './records';
import { activities, activityLinks, contacts, emailTemplates, schoolBranches, users, whatsappBatchItems, whatsappBatches, whatsappMessages, whatsappSenders, whatsappSuppressions } from './schema';
import { TenantDb } from './tenant';
import { writeAudit } from './users';
import { WA_SKIP_LABELS, planWhatsAppSend, toE164, waKind, waMeLink, type WaSkipReason } from './whatsapp-numbers';

const MAX_RECIPIENTS = 30_000;
/** A personal number may open at most this many chats a day from Rev Hub (WhatsApp bans numbers that message many strangers). */
export const PHONE_DAILY_MAX = 50;
export const PHONE_DAILY_DEFAULT = 30;

const canSend = async (t: TenantDb, actor: Actor) => (await scopeFor(t, actor, 'task', 'create')) !== 'none';
const isAdmin = async (t: TenantDb, actor: Actor) => (await scopeFor(t, actor, 'integration', 'manage')) !== 'none';
const nameOf = (c: { firstName?: string | null; lastName?: string | null }) => [c.firstName, c.lastName].filter(Boolean).join(' ');

// ---------------------------------------------------------------- senders

export type SenderKind = 'phone' | 'cloud_api';
export interface WhatsAppSenderInput { kind?: string; label?: string; phone?: string; dailyLimit?: number | string; phoneNumberId?: string; wabaId?: string }
export interface WhatsAppSenderView {
  id: string; kind: SenderKind; label: string; phone: string; dailyLimit: number; status: string; lastError: string | null;
  phoneNumberId: string | null; wabaId: string | null; hasToken: boolean; sentLast24h: number; queued: number;
  createdBy: string; createdByName: string | null; createdAt: Date; can: { edit: boolean };
}

/** Messages sent (or being sent) from each sender in the last 24 hours. */
async function sentLast24h(t: TenantDb, ids: string[]) {
  if (!ids.length) return new Map<string, number>();
  const rows = await t.execute(sql`
    SELECT b.sender_id AS id, count(*)::int AS n FROM whatsapp_batch_items i JOIN whatsapp_batches b ON b.id = i.batch_id
    WHERE i.org_id = ${t.orgId} AND (i.status = 'sending' OR i.sent_at > now() - interval '24 hours')
      AND b.sender_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
    GROUP BY b.sender_id`);
  return new Map((rows.rows as { id: string; n: number }[]).map((r) => [r.id, Number(r.n)]));
}

async function queuedFor(t: TenantDb, ids: string[]) {
  if (!ids.length) return new Map<string, number>();
  const rows = await t.execute(sql`
    SELECT b.sender_id AS id, count(*)::int AS n FROM whatsapp_batch_items i JOIN whatsapp_batches b ON b.id = i.batch_id AND b.status = 'sending'
    WHERE i.org_id = ${t.orgId} AND i.status IN ('queued','opened') AND b.sender_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
    GROUP BY b.sender_id`);
  return new Map((rows.rows as { id: string; n: number }[]).map((r) => [r.id, Number(r.n)]));
}

export async function listWhatsAppSenders(t: TenantDb, actor: Actor): Promise<WhatsAppSenderView[]> {
  await requireScope(t, actor, 'contact', 'view');
  const rows = await t.select(whatsappSenders, isNull(whatsappSenders.deletedAt)).orderBy(asc(whatsappSenders.kind), asc(whatsappSenders.label));
  const ids = rows.map((r) => r.id);
  const [sent, queued] = [await sentLast24h(t, ids), await queuedFor(t, ids)];
  const names = new Map((rows.length ? await t.select(users, inArray(users.id, [...new Set(rows.map((r) => r.createdBy))])) : []).map((u) => [u.id, u.name]));
  const admin = await isAdmin(t, actor);
  return rows.map((r) => ({
    id: r.id, kind: r.kind as SenderKind, label: r.label, phone: r.phone, dailyLimit: r.dailyLimit, status: r.status, lastError: r.lastError,
    phoneNumberId: r.phoneNumberId, wabaId: r.wabaId, hasToken: !!r.secretSealed, sentLast24h: sent.get(r.id) ?? 0, queued: queued.get(r.id) ?? 0,
    createdBy: r.createdBy, createdByName: names.get(r.createdBy) ?? null, createdAt: r.createdAt,
    can: { edit: admin || (r.kind === 'phone' && r.createdBy === actor.userId) },
  }));
}

function checkSender(input: WhatsAppSenderInput, kind: SenderKind, creating: boolean) {
  const set: { label?: string; phone?: string; dailyLimit?: number; phoneNumberId?: string | null; wabaId?: string | null } = {};
  if (creating || input.label !== undefined) {
    const v = String(input.label ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!v) throw invalid(kind === 'phone' ? 'Give this phone a name, for example "Shrayansh’s phone"' : 'Give this number a name, for example "Suraasa Admissions"');
    if (v.length > 120) throw invalid('Keep the name under 120 characters');
    set.label = v;
  }
  if (creating || input.phone !== undefined) {
    const e = toE164(input.phone);
    if (!e) throw invalid('Enter the WhatsApp number with its country code, for example +91 98765 43210');
    if (waKind(e) !== 'ok') throw invalid('That looks like a landline. WhatsApp needs a mobile number.');
    set.phone = e;
  }
  const max = kind === 'phone' ? PHONE_DAILY_MAX : 100_000;
  if (input.dailyLimit !== undefined && input.dailyLimit !== null && input.dailyLimit !== '') {
    const n = Number(input.dailyLimit);
    if (!Number.isInteger(n) || n < 1 || n > max) {
      throw invalid(kind === 'phone'
        ? `A personal number can open at most ${PHONE_DAILY_MAX} chats a day from Rev Hub. More than that is how numbers get banned.`
        : 'The daily limit must be a whole number from 1 to 100,000');
    }
    set.dailyLimit = n;
  } else if (creating) set.dailyLimit = kind === 'phone' ? PHONE_DAILY_DEFAULT : 250;
  if (kind === 'cloud_api') {
    for (const k of ['phoneNumberId', 'wabaId'] as const) {
      if (!creating && input[k] === undefined) continue;
      const v = String(input[k] ?? '').trim();
      if (!/^\d{5,30}$/.test(v)) throw invalid(k === 'phoneNumberId' ? 'Paste the Phone number ID from Meta (a long number, shown under WhatsApp, API Setup)' : 'Paste the WhatsApp Business Account ID from Meta (a long number)');
      set[k] = v;
    }
  }
  return set;
}

/**
 * Adds a sender. Anyone who can send may add their own phone; only admins add Business API numbers.
 * `secretSealed` is the sealed access token for a Business API number.
 */
export async function createWhatsAppSender(t: TenantDb, actor: Actor, input: WhatsAppSenderInput, secretSealed: string | null = null) {
  const kind: SenderKind = input?.kind === 'cloud_api' ? 'cloud_api' : 'phone';
  if (kind === 'cloud_api' && !(await isAdmin(t, actor))) throw forbidden('Only CRM admins can add WhatsApp Business numbers');
  if (kind === 'phone' && !(await canSend(t, actor))) throw forbidden('Your role cannot send WhatsApp messages');
  const set = checkSender(input ?? {}, kind, true);
  const [dupe] = await t.select(whatsappSenders, and(eq(whatsappSenders.phone, set.phone!), eq(whatsappSenders.kind, kind), isNull(whatsappSenders.deletedAt)) as SQL).limit(1);
  if (dupe) throw invalid(`${set.phone} is already set up`);
  const id = newId();
  await t.insert(whatsappSenders, {
    id, kind, label: set.label!, phone: set.phone!, dailyLimit: set.dailyLimit!, phoneNumberId: set.phoneNumberId ?? null, wabaId: set.wabaId ?? null,
    secretSealed, status: kind === 'phone' ? 'active' : 'needs_setup', createdBy: actor.userId,
  });
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'whatsapp_sender.create', objectType: 'whatsapp_sender', recordId: id, details: { kind, phone: set.phone } });
  return id;
}

export async function loadWhatsAppSender(t: TenantDb, id: string) {
  const [s] = await t.select(whatsappSenders, and(eq(whatsappSenders.id, id), isNull(whatsappSenders.deletedAt)) as SQL).limit(1);
  if (!s) throw notFound('WhatsApp sender not found');
  return s;
}

async function requireEditSender(t: TenantDb, actor: Actor, id: string) {
  const s = await loadWhatsAppSender(t, id);
  if (!(await isAdmin(t, actor)) && !(s.kind === 'phone' && s.createdBy === actor.userId)) throw forbidden('Only the person who added this phone, or an admin, can change it');
  return s;
}

export async function updateWhatsAppSender(t: TenantDb, actor: Actor, id: string, input: WhatsAppSenderInput, secretSealed?: string) {
  const s = await requireEditSender(t, actor, id);
  const set: Record<string, unknown> = checkSender(input ?? {}, s.kind as SenderKind, false);
  if (set.phone && set.phone !== s.phone) throw invalid('The number cannot be changed. Remove it and add the new one.');
  delete set.phone;
  if (secretSealed !== undefined) Object.assign(set, { secretSealed, status: 'needs_setup', lastError: null });
  if (!Object.keys(set).length) return;
  await t.update(whatsappSenders, { ...set, updatedAt: new Date() }, eq(whatsappSenders.id, id));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'whatsapp_sender.update', objectType: 'whatsapp_sender', recordId: id, details: { fields: Object.keys(set).filter((k) => k !== 'secretSealed').concat(secretSealed !== undefined ? ['token'] : []) } });
}

export async function deleteWhatsAppSender(t: TenantDb, actor: Actor, id: string) {
  const s = await requireEditSender(t, actor, id);
  await t.transaction(async (tx) => {
    await tx.update(whatsappSenders, { deletedAt: new Date(), secretSealed: null, status: 'paused' }, eq(whatsappSenders.id, id));
    await tx.execute(sql`UPDATE whatsapp_batch_items i SET status = 'cancelled', error = 'The WhatsApp sender was removed'
      FROM whatsapp_batches b WHERE b.id = i.batch_id AND b.sender_id = ${id} AND i.org_id = ${t.orgId} AND i.status IN ('queued','opened')`);
  });
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'whatsapp_sender.delete', objectType: 'whatsapp_sender', recordId: id, details: { phone: s.phone } });
}

export async function setWhatsAppSenderHealth(t: TenantDb, id: string, ok: boolean, error?: string | null) {
  await t.update(whatsappSenders, { status: ok ? 'active' : 'error', lastError: ok ? null : (error ?? 'Could not connect').slice(0, 1000) }, eq(whatsappSenders.id, id));
}

// ---------------------------------------------------------------- numbers never to message

export type WaBlockReason = 'opted_out' | 'not_on_whatsapp' | 'manual';

export async function suppressWhatsApp(t: TenantDb, phone: string, reason: WaBlockReason, source: string) {
  const e = toE164(phone);
  if (!e) return false;
  await t.insert(whatsappSuppressions, { phone: e, reason, source: source.slice(0, 255) }).onConflictDoNothing();
  await t.update(whatsappBatchItems, { status: 'cancelled', error: reason === 'not_on_whatsapp' ? 'Not on WhatsApp' : 'Said no to WhatsApp messages' },
    and(eq(whatsappBatchItems.toPhone, e), inArray(whatsappBatchItems.status, ['queued', 'opened'])) as SQL);
  return true;
}

async function blockedNumbers(t: TenantDb) {
  const rows = await t.select(whatsappSuppressions);
  return new Map(rows.map((r) => [r.phone, r.reason === 'not_on_whatsapp' ? 'not_on_whatsapp' as const : 'opted_out' as const]));
}

export async function listWhatsAppSuppressions(t: TenantDb, actor: Actor) {
  await requireScope(t, actor, 'contact', 'view');
  return t.select(whatsappSuppressions).orderBy(desc(whatsappSuppressions.createdAt)).limit(1000);
}

export async function unsuppressWhatsApp(t: TenantDb, actor: Actor, phone: string) {
  if (!(await isAdmin(t, actor))) throw forbidden('Only CRM admins can do this');
  const e = toE164(phone) ?? phone;
  await t.delete(whatsappSuppressions, eq(whatsappSuppressions.phone, e));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'whatsapp_suppression.delete', objectType: 'whatsapp_suppression', details: { phone: e } });
}

// ---------------------------------------------------------------- batches: choose recipients

export interface WaSendTarget { ids?: string[]; [k: string]: unknown }

export async function createWhatsAppBatch(t: TenantDb, actor: Actor, target: WaSendTarget) {
  if (!(await canSend(t, actor))) throw forbidden('Your role cannot send WhatsApp messages');
  const where = await listWhere(t, actor, objectDef('contact'), { ...(target ?? {}), deleted: false }, 'view');
  const total = await t.count(contacts, where);
  if (total === 0) throw invalid('Select at least one contact');
  if (total > MAX_RECIPIENTS) throw conflict(`That is ${total.toLocaleString('en-IN')} contacts; narrow the filter to ${MAX_RECIPIENTS.toLocaleString('en-IN')} or fewer`);
  const ids = (await t.selectFields(contacts, { id: contacts.id }, where)) as { id: string }[];
  const id = newId();
  await t.transaction(async (tx) => {
    await tx.insert(whatsappBatches, { id, status: 'draft', selectedCount: ids.length, createdBy: actor.userId });
    for (let i = 0; i < ids.length; i += 2000) {
      await tx.insert(whatsappBatchItems, ids.slice(i, i + 2000).map((r) => ({ id: newId(), batchId: id, contactId: r.id, status: 'selected' as const })));
    }
  });
  return { id, selected: ids.length };
}

interface Planned { itemId: string; contactId: string; name: string; phone: string | null; status: 'queued' | 'skipped'; reason: WaSkipReason | null }

async function plan(t: TenantDb, batchId: string): Promise<Planned[]> {
  const rows = (await t.execute(sql`
    SELECT i.id AS iid, c.id AS cid, c.first_name AS "firstName", c.last_name AS "lastName", c.mobile_e164 AS mobile, c.phone_e164 AS phone, c.whatsapp_consent AS "whatsappConsent"
    FROM whatsapp_batch_items i JOIN contacts c ON c.id = i.contact_id AND c.org_id = i.org_id
    WHERE i.org_id = ${t.orgId} AND i.batch_id = ${batchId}
    ORDER BY i.created_at, i.id`)).rows as { iid: string; cid: string; firstName: string | null; lastName: string | null; mobile: string | null; phone: string | null; whatsappConsent: string }[];
  const p = planWhatsAppSend(rows, await blockedNumbers(t));
  return p.rows.map((r) => ({ itemId: r.contact.iid, contactId: r.contact.cid, name: nameOf(r.contact), phone: r.number, status: r.reason ? 'skipped' : 'queued', reason: r.reason }));
}

async function loadBatch(t: TenantDb, actor: Actor, id: string) {
  await requireScope(t, actor, 'contact', 'view');
  const [b] = await t.select(whatsappBatches, eq(whatsappBatches.id, id)).limit(1);
  if (!b) throw notFound('This WhatsApp send was not found');
  return b;
}

export interface WaBatchSummary {
  selected: number; willSend: number; skipped: Record<WaSkipReason, number>;
  sample: { contactId: string; name: string; phone: string | null; status: 'queued' | 'skipped'; reason: WaSkipReason | null }[];
}

/** Who would get a message if this batch were started now, and who is left out and why. */
export async function whatsappBatchSummary(t: TenantDb, actor: Actor, id: string): Promise<WaBatchSummary> {
  const b = await loadBatch(t, actor, id);
  if (b.status !== 'draft') throw conflict('This send has already started');
  const p = await plan(t, id);
  const skipped: Record<WaSkipReason, number> = { no_number: 0, landline: 0, invalid_number: 0, same_number: 0, opted_out: 0, not_on_whatsapp: 0 };
  for (const x of p) if (x.reason) skipped[x.reason]++;
  return {
    selected: p.length, willSend: p.filter((x) => x.status === 'queued').length, skipped,
    sample: p.slice(0, 100).map((x) => ({ contactId: x.contactId, name: x.name, phone: x.phone, status: x.status, reason: x.reason })),
  };
}

/** Contacts left out of a draft send, with the reason, for the "Download the list" button (CSV). */
export async function whatsappSkippedCsv(t: TenantDb, actor: Actor, id: string): Promise<string> {
  await loadBatch(t, actor, id);
  const p = (await plan(t, id)).filter((x) => x.reason);
  const ids = p.map((x) => x.contactId);
  const raw = new Map<string, { mobile: string | null; phone: string | null }>();
  for (let i = 0; i < ids.length; i += 2000) {
    for (const c of await t.select(contacts, inArray(contacts.id, ids.slice(i, i + 2000)))) raw.set(c.id, { mobile: c.mobile, phone: c.phone });
  }
  const q = (v: unknown) => { const s = String(v ?? ''); return /^[=+\-@]/.test(s) ? `"'${s.replace(/"/g, '""')}"` : `"${s.replace(/"/g, '""')}"`; };
  const lines = [['Contact ID', 'Name', 'Mobile', 'Phone', 'Why it was left out'].map(q).join(',')];
  for (const x of p) lines.push([x.contactId, x.name, raw.get(x.contactId)?.mobile, raw.get(x.contactId)?.phone, WA_SKIP_LABELS[x.reason!]].map(q).join(','));
  return lines.join('\r\n') + '\r\n';
}

async function loadWaTemplate(t: TenantDb, templateId: unknown) {
  const [tpl] = templateId ? await t.select(emailTemplates, and(eq(emailTemplates.id, String(templateId)), eq(emailTemplates.channel, 'whatsapp'), isNull(emailTemplates.deletedAt)) as SQL).limit(1) : [];
  if (!tpl) throw invalid('Choose a WhatsApp template');
  return tpl;
}

/** Freezes the message into the batch and queues one row per number. */
export async function startWhatsAppBatch(t: TenantDb, actor: Actor, id: string, input: { templateId?: string; senderId?: string; expectedCount?: number }) {
  if (!(await canSend(t, actor))) throw forbidden('Your role cannot send WhatsApp messages');
  const b = await loadBatch(t, actor, id);
  if (b.status !== 'draft') throw conflict('This send has already started');
  if (b.createdBy !== actor.userId) throw forbidden('Only the person who started this send can send it');
  const tpl = await loadWaTemplate(t, input?.templateId);
  const s = input?.senderId ? await loadWhatsAppSender(t, String(input.senderId)).catch(() => null) : null;
  if (!s) throw invalid('Choose the WhatsApp number to send from');
  if (s.status !== 'active') throw invalid(`${s.label} is not ready to send. ${s.kind === 'cloud_api' ? 'An admin needs to check it under Settings, WhatsApp.' : 'It is paused.'}`);
  if (s.kind === 'cloud_api' && !tpl.metaTemplateName) throw invalid(`“${tpl.name}” is not linked to a template Meta has approved, so the Business API cannot send it. Link it on the template’s page first.`);
  const p = await plan(t, id);
  const willSend = p.filter((x) => x.status === 'queued').length;
  if (willSend === 0) throw invalid('None of the selected contacts can get a WhatsApp message');
  if (input.expectedCount !== undefined && Number(input.expectedCount) !== willSend) throw conflict(`The number of messages changed to ${willSend.toLocaleString('en-IN')}. Check the summary and start again.`, { willSend });
  await t.transaction(async (tx) => {
    for (let i = 0; i < p.length; i += 1000) {
      const chunk = p.slice(i, i + 1000);
      await tx.execute(sql`UPDATE whatsapp_batch_items i SET status = v.status, to_phone = v.to_phone, skip_reason = v.reason
        FROM (VALUES ${sql.join(chunk.map((x) => sql`(${x.itemId}, ${x.status}, ${x.phone}, ${x.reason})`), sql`, `)}) AS v(id, status, to_phone, reason)
        WHERE i.id = v.id AND i.org_id = ${tx.orgId} AND i.batch_id = ${id}`);
    }
    await tx.update(whatsappBatches, {
      status: 'sending', templateId: tpl.id, senderId: s.id, body: tpl.body, metaTemplateName: tpl.metaTemplateName, metaLanguage: tpl.metaLanguage,
      metaVariables: tpl.metaVariables, startedAt: new Date(),
    }, eq(whatsappBatches.id, id));
  });
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'whatsapp_batch.start', objectType: 'whatsapp_batch', recordId: id, details: { template: tpl.name, from: s.phone, kind: s.kind, messages: willSend, selected: p.length } });
  return { willSend, kind: s.kind };
}

export async function cancelWhatsAppBatch(t: TenantDb, actor: Actor, id: string) {
  const b = await loadBatch(t, actor, id);
  if (b.createdBy !== actor.userId && !(await isAdmin(t, actor))) throw forbidden('Only the person who started this send, or an admin, can stop it');
  if (b.status === 'done' || b.status === 'cancelled') return;
  await t.transaction(async (tx) => {
    await tx.update(whatsappBatchItems, { status: 'cancelled' }, and(eq(whatsappBatchItems.batchId, id), inArray(whatsappBatchItems.status, ['queued', 'opened', 'selected'])) as SQL);
    await tx.update(whatsappBatches, { status: b.status === 'draft' ? 'cancelled' : 'done', finishedAt: new Date() }, eq(whatsappBatches.id, id));
  });
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'whatsapp_batch.cancel', objectType: 'whatsapp_batch', recordId: id });
}

async function finishIfEmpty(t: TenantDb, id: string) {
  await t.execute(sql`UPDATE whatsapp_batches b SET status = 'done', finished_at = now() WHERE b.id = ${id} AND b.org_id = ${t.orgId} AND b.status = 'sending'
    AND NOT EXISTS (SELECT 1 FROM whatsapp_batch_items i WHERE i.batch_id = b.id AND i.status IN ('queued','opened','sending'))`);
}

// ---------------------------------------------------------------- views

export interface WaBatchCounts { queued: number; opened: number; sending: number; sent: number; failed: number; skipped: number; cancelled: number; replied: number }
export interface WaBatchView {
  id: string; status: string; createdAt: Date; startedAt: Date | null; finishedAt: Date | null; selected: number; body: string | null;
  createdByName: string | null; templateName: string | null; sender: { id: string; kind: SenderKind; label: string; phone: string; dailyLimit: number } | null;
  counts: WaBatchCounts; mine: boolean; canCancel: boolean;
}

async function countsFor(t: TenantDb, ids: string[]) {
  const out = new Map<string, WaBatchCounts>();
  if (!ids.length) return out;
  const rows = await t.selectFields(whatsappBatchItems, { batchId: whatsappBatchItems.batchId, status: whatsappBatchItems.status, n: count(), replied: sql<number>`count(${whatsappBatchItems.repliedAt})::int` }, inArray(whatsappBatchItems.batchId, ids))
    .groupBy(whatsappBatchItems.batchId, whatsappBatchItems.status) as { batchId: string; status: string; n: number; replied: number }[];
  for (const id of ids) out.set(id, { queued: 0, opened: 0, sending: 0, sent: 0, failed: 0, skipped: 0, cancelled: 0, replied: 0 });
  for (const r of rows) {
    const c = out.get(r.batchId)!;
    if (r.status in c) (c as unknown as Record<string, number>)[r.status] += Number(r.n);
    c.replied += Number(r.replied);
  }
  return out;
}

async function viewBatches(t: TenantDb, actor: Actor, rows: (typeof whatsappBatches.$inferSelect)[]): Promise<WaBatchView[]> {
  const counts = await countsFor(t, rows.map((r) => r.id));
  const userIds = [...new Set(rows.map((r) => r.createdBy))];
  const names = new Map((userIds.length ? await t.select(users, inArray(users.id, userIds)) : []).map((u) => [u.id, u.name]));
  const tplIds = [...new Set(rows.map((r) => r.templateId).filter((v): v is string => !!v))];
  const tpls = new Map((tplIds.length ? await t.select(emailTemplates, inArray(emailTemplates.id, tplIds)) : []).map((x) => [x.id, x.name]));
  const sIds = [...new Set(rows.map((r) => r.senderId).filter((v): v is string => !!v))];
  const senders = new Map((sIds.length ? await t.select(whatsappSenders, inArray(whatsappSenders.id, sIds)) : []).map((x) => [x.id, x]));
  const admin = await isAdmin(t, actor);
  return rows.map((r) => {
    const s = r.senderId ? senders.get(r.senderId) : undefined;
    return {
      id: r.id, status: r.status, createdAt: r.createdAt, startedAt: r.startedAt, finishedAt: r.finishedAt, selected: r.selectedCount, body: r.body,
      createdByName: names.get(r.createdBy) ?? null, templateName: r.templateId ? tpls.get(r.templateId) ?? null : null,
      sender: s ? { id: s.id, kind: s.kind as SenderKind, label: s.label, phone: s.phone, dailyLimit: s.dailyLimit } : null, counts: counts.get(r.id)!,
      mine: r.createdBy === actor.userId, canCancel: (r.status === 'sending' || r.status === 'draft') && (r.createdBy === actor.userId || admin),
    };
  });
}

export async function getWhatsAppBatch(t: TenantDb, actor: Actor, id: string): Promise<WaBatchView> {
  return (await viewBatches(t, actor, [await loadBatch(t, actor, id)]))[0];
}

export async function listWhatsAppBatches(t: TenantDb, actor: Actor): Promise<WaBatchView[]> {
  await requireScope(t, actor, 'contact', 'view');
  const rows = await t.select(whatsappBatches, inArray(whatsappBatches.status, ['sending', 'done'])).orderBy(desc(whatsappBatches.createdAt)).limit(100);
  return viewBatches(t, actor, rows);
}

export async function whatsappBatchRecipients(t: TenantDb, actor: Actor, id: string, opts: { status?: string; offset?: number; limit?: number }) {
  await loadBatch(t, actor, id);
  const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), 500);
  const offset = Math.max(Number(opts.offset) || 0, 0);
  const statusSql = opts.status === 'replied' ? sql`AND i.replied_at IS NOT NULL` : opts.status === 'queued' ? sql`AND i.status IN ('queued','opened')` : opts.status ? sql`AND i.status = ${opts.status}` : sql``;
  return (await t.execute(sql`
    SELECT i.contact_id AS "contactId", trim(concat_ws(' ', c.first_name, c.last_name)) AS name, i.to_phone AS phone, i.status, i.skip_reason AS reason,
           i.error, i.sent_at AS "sentAt", i.replied_at AS "repliedAt", m.status AS delivery
    FROM whatsapp_batch_items i JOIN contacts c ON c.id = i.contact_id AND c.org_id = i.org_id
    LEFT JOIN whatsapp_messages m ON m.id = i.whatsapp_message_id
    WHERE i.org_id = ${t.orgId} AND i.batch_id = ${id} ${statusSql}
    ORDER BY (i.status = 'sent') DESC, i.sent_at DESC NULLS LAST, i.created_at, i.id LIMIT ${limit} OFFSET ${offset}`)).rows;
}

// ---------------------------------------------------------------- phone senders: one at a time, by hand

async function senderRoom(t: TenantDb, s: typeof whatsappSenders.$inferSelect) {
  const used = (await sentLast24h(t, [s.id])).get(s.id) ?? 0;
  return Math.max(s.dailyLimit - used, 0);
}

export interface ManualNext {
  done: boolean; left: number; roomToday: number; dailyLimit: number;
  item: null | { id: string; contactId: string; name: string; designation: string | null; school: string | null; phone: string; text: string; link: string; opened: boolean; emptyFields: string[] };
}

async function phoneBatch(t: TenantDb, actor: Actor, id: string) {
  const b = await loadBatch(t, actor, id);
  if (b.createdBy !== actor.userId) throw forbidden('Only the person who started this send can go through it');
  const s = b.senderId ? await loadWhatsAppSender(t, b.senderId) : null;
  if (!s || s.kind !== 'phone') throw invalid('This send does not use a phone');
  return { b, s };
}

/** The next contact to message by hand, with the message filled in and the link that opens WhatsApp. */
export async function nextManualMessage(t: TenantDb, actor: Actor, id: string): Promise<ManualNext> {
  const { b, s } = await phoneBatch(t, actor, id);
  const roomToday = await senderRoom(t, s);
  const [{ n: left }] = (await t.execute(sql`SELECT count(*)::int AS n FROM whatsapp_batch_items WHERE org_id = ${t.orgId} AND batch_id = ${id} AND status IN ('queued','opened')`)).rows as { n: number }[];
  if (b.status !== 'sending' || !left) return { done: true, left: 0, roomToday, dailyLimit: s.dailyLimit, item: null };
  const [it] = await t.select(whatsappBatchItems, and(eq(whatsappBatchItems.batchId, id), inArray(whatsappBatchItems.status, ['opened', 'queued'])) as SQL)
    .orderBy(sql`(${whatsappBatchItems.status} = 'opened') DESC`, asc(whatsappBatchItems.createdAt), asc(whatsappBatchItems.id)).limit(1);
  const [c] = await t.select(contacts, eq(contacts.id, it.contactId)).limit(1);
  const [me] = await t.select(users, eq(users.id, actor.userId)).limit(1);
  const ctx = await mergeContextFor(t, c as unknown as Record<string, unknown>, me?.name ?? '');
  const r = renderEmail({ subject: '', body: b.body ?? '' }, ctx);
  let school: string | null = null;
  if (c.primaryBranchId) {
    const [br] = await t.select(schoolBranches, eq(schoolBranches.id, c.primaryBranchId)).limit(1);
    school = br ? [br.schoolName, br.city].filter(Boolean).join(', ') : null;
  }
  return {
    done: false, left: Number(left), roomToday, dailyLimit: s.dailyLimit,
    item: { id: it.id, contactId: c.id, name: nameOf(c) || 'No name', designation: c.designation, school, phone: it.toPhone!, text: r.text, link: waMeLink(it.toPhone!, r.text), opened: it.status === 'opened', emptyFields: r.emptyFields },
  };
}

async function loadItem(t: TenantDb, batchId: string, itemId: string) {
  const [it] = await t.select(whatsappBatchItems, and(eq(whatsappBatchItems.id, itemId), eq(whatsappBatchItems.batchId, batchId)) as SQL).limit(1);
  if (!it) throw notFound('That contact is not in this send');
  return it;
}

/** WhatsApp was opened for this contact (the person still has to press Send there). */
export async function markManualOpened(t: TenantDb, actor: Actor, id: string, itemId: string) {
  const { s } = await phoneBatch(t, actor, id);
  const it = await loadItem(t, id, itemId);
  if (it.status === 'opened') return;
  if (it.status !== 'queued') throw conflict('This contact has already been dealt with');
  if ((await senderRoom(t, s)) <= 0) throw conflict(`${s.label} has opened ${s.dailyLimit} chats in the last 24 hours, which is its daily limit. Carry on tomorrow.`);
  await t.update(whatsappBatchItems, { status: 'opened', openedAt: new Date(), attempts: it.attempts + 1 }, eq(whatsappBatchItems.id, itemId));
}

export type ManualOutcome = 'sent' | 'skip' | 'not_on_whatsapp' | 'opted_out';

/**
 * What happened with one contact: sent (logged on the timeline), skipped for now, not on WhatsApp, or they said stop.
 * The text is the message as it was typed in WhatsApp; the person may have edited it there, so they can send the
 * final wording back with `text`.
 */
export async function recordManualOutcome(t: TenantDb, actor: Actor, id: string, itemId: string, outcome: ManualOutcome, text?: string | null) {
  const { b, s } = await phoneBatch(t, actor, id);
  const it = await loadItem(t, id, itemId);
  if (!['queued', 'opened'].includes(it.status)) throw conflict('This contact has already been dealt with');
  if (outcome === 'sent') {
    if (it.status === 'queued' && (await senderRoom(t, s)) <= 0) throw conflict(`${s.label} has reached its daily limit of ${s.dailyLimit}. Carry on tomorrow.`);
    let body = String(text ?? '').trim();
    if (!body) {
      const [c] = await t.select(contacts, eq(contacts.id, it.contactId)).limit(1);
      const [me] = await t.select(users, eq(users.id, actor.userId)).limit(1);
      body = renderText(b.body ?? '', await mergeContextFor(t, c as unknown as Record<string, unknown>, me?.name ?? ''));
    }
    await logWhatsApp(t, {
      contactIds: [it.contactId], direction: 'outbound', phone: it.toPhone!, body, at: new Date(), userId: actor.userId,
      meta: { via: 'phone', from: s.phone, senderId: s.id, senderLabel: s.label, batchId: b.id, templateId: b.templateId }, itemId: it.id, status: 'sent',
    });
  } else if (outcome === 'skip') {
    await t.update(whatsappBatchItems, { status: 'cancelled', error: 'Skipped' }, eq(whatsappBatchItems.id, itemId));
  } else {
    await t.update(whatsappBatchItems, { status: outcome === 'not_on_whatsapp' ? 'failed' : 'cancelled', error: outcome === 'not_on_whatsapp' ? 'Not on WhatsApp' : 'Said no to WhatsApp messages' }, eq(whatsappBatchItems.id, itemId));
    await suppressWhatsApp(t, it.toPhone!, outcome, `Marked by ${actor.userId} during a send`);
    if (outcome === 'opted_out') await t.update(contacts, { whatsappConsent: 'opted_out' }, eq(contacts.id, it.contactId));
  }
  await finishIfEmpty(t, id);
}

// ---------------------------------------------------------------- the timeline

export interface LogWhatsAppInput {
  contactIds: string[]; direction: 'inbound' | 'outbound'; phone: string; body: string; at: Date; userId?: string | null;
  meta: Record<string, unknown>; itemId?: string; status: 'sent' | 'received' | 'queued'; vendorMessageId?: string | null; templateName?: string | null;
}

/**
 * Records one WhatsApp message: a whatsapp_messages row (Meta's id and delivery status) and a 'whatsapp' activity on
 * each contact's timeline. Returns the activity id, or null when the message was already logged (same Meta id).
 */
export async function logWhatsApp(t: TenantDb, m: LogWhatsAppInput): Promise<string | null> {
  const activityId = newId();
  const waId = newId();
  return t.transaction(async (tx) => {
    const ins = await tx.insert(activities, {
      id: activityId, type: 'whatsapp', direction: m.direction, body: m.body.slice(0, 50_000), occurredAt: m.at,
      externalId: m.vendorMessageId ? m.vendorMessageId.slice(0, 255) : null, ownerId: m.userId ?? null, createdBy: m.userId ?? null,
      metadata: { ...m.meta, phone: m.phone, whatsappMessageId: waId, auto: true },
    }).onConflictDoNothing().returning({ id: activities.id });
    if (!(ins as unknown[]).length) return null;
    if (m.contactIds.length) await tx.insert(activityLinks, m.contactIds.map((c) => ({ activityId, objectType: 'contact', recordId: c })));
    await tx.insert(whatsappMessages, {
      id: waId, contactId: m.contactIds[0] ?? null, activityId, direction: m.direction, phone: m.phone, body: m.body.slice(0, 50_000),
      templateName: m.templateName?.slice(0, 120) ?? null, crmMessageId: m.itemId ?? null, vendorMessageId: m.vendorMessageId ?? null, status: m.status, statusAt: m.at,
    });
    if (m.itemId) await tx.update(whatsappBatchItems, { status: 'sent', sentAt: m.at, lockedUntil: null, error: null, activityId, whatsappMessageId: waId }, eq(whatsappBatchItems.id, m.itemId));
    if (m.contactIds.length) await tx.update(contacts, { lastActivityAt: m.at }, inArray(contacts.id, m.contactIds));
    return activityId;
  });
}

/** A reply came in (or was logged by hand): mark the latest message sent to that contact in the last 30 days as replied. */
export async function markWhatsAppReplied(t: TenantDb, contactIds: string[], at: Date) {
  if (!contactIds.length) return;
  await t.execute(sql`UPDATE whatsapp_batch_items SET replied_at = ${at} WHERE id IN (
    SELECT DISTINCT ON (contact_id) id FROM whatsapp_batch_items
    WHERE org_id = ${t.orgId} AND status = 'sent' AND replied_at IS NULL AND sent_at > ${at}::timestamptz - interval '30 days' AND sent_at <= ${at}
      AND contact_id IN (${sql.join(contactIds.map((c) => sql`${c}`), sql`, `)})
    ORDER BY contact_id, sent_at DESC)`);
}

/** Contacts whose WhatsApp number (mobile or phone) is this one: used to file replies. */
export async function contactsForPhone(t: TenantDb, phone: string) {
  const e = toE164(phone);
  if (!e) return [];
  const rows = await t.select(contacts, and(sql`(${contacts.mobile} = ${e} OR ${contacts.phone} = ${e})`, isNull(contacts.deletedAt)) as SQL).limit(20);
  return rows.map((r) => r.id);
}
