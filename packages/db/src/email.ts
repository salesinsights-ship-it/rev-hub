// Sending email to contacts, and logging sent emails and replies on their timeline (migration 0006).
//
// How a bulk send works:
// 1. Someone selects contacts in the table and presses "Send email". A draft batch is made with one row per contact.
// 2. On the send screen they pick a template and a mailbox. The summary works out, before anything is sent, who will
//    get an email: one email per address, so contacts sharing a school office address get one between them, and
//    nobody who has unsubscribed or bounced.
// 3. "Send" freezes the subject and body into the batch and queues one row per address. The API sends the queue a
//    few at a time (see apps/api/src/email), never more per mailbox in 24 hours than its daily limit; the rest wait.
// 4. Each email that goes out becomes an 'email' activity on the contact's timeline. Replies picked up from the
//    mailbox are logged there too.
import { emailFiles, type EmailFile } from './email-files';
import { and, getTableColumns, asc, count, desc, eq, inArray, isNull, lt, sql, type SQL } from 'drizzle-orm';
import { conflict, forbidden, invalid, notFound, requireScope, scopeFor, type Actor } from './access';
import type { Db } from './client';
import { customFields } from './custom-fields';
import { newId } from './ids';
import { listWhere, objectDef, type ListOptions } from './records';
import { advanceDisposition } from './lifecycle';
import { activities, activityLinks, contacts, emailAccounts, emailBatches, emailMessages, emailSuppressions, emailTemplates, outboxEvents, users } from './schema';
import { TenantDb } from './tenant';
import { writeAudit } from './users';

const MAX_RECIPIENTS = 30_000;
const EMAIL_RE = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[a-z]{2,}$/i;
export const isEmailAddress = (v: string) => v.length <= 254 && EMAIL_RE.test(v);
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();

const canSend = async (t: TenantDb, actor: Actor) => (await scopeFor(t, actor, 'task', 'create')) !== 'none';
const isAdmin = async (t: TenantDb, actor: Actor) => (await scopeFor(t, actor, 'integration', 'manage')) !== 'none';

// ---------------------------------------------------------------- sending mailboxes

export interface EmailAccountInput { email?: string; displayName?: string; dailyLimit?: number | string }
export interface EmailAccountView {
  id: string; email: string; displayName: string; dailyLimit: number; status: string; lastError: string | null;
  hasPassword: boolean; sentLast24h: number; queued: number; repliesCheckedAt: Date | null; createdAt: Date;
}

/** Emails sent from each mailbox in the last 24 hours (Gmail's limit is a rolling 24 hours; bounced ones count too). */
async function sentLast24h(t: TenantDb, accountIds: string[]) {
  if (!accountIds.length) return new Map<string, number>();
  const rows = await t.execute(sql`
    SELECT b.account_id AS id, count(*)::int AS n FROM email_messages m JOIN email_batches b ON b.id = m.batch_id
    WHERE m.org_id = ${t.orgId} AND (m.status = 'sending' OR m.sent_at > now() - interval '24 hours')
      AND b.account_id IN (${sql.join(accountIds.map((i) => sql`${i}`), sql`, `)})
    GROUP BY b.account_id`);
  return new Map((rows.rows as { id: string; n: number }[]).map((r) => [r.id, Number(r.n)]));
}

async function queuedFor(t: TenantDb, accountIds: string[]) {
  if (!accountIds.length) return new Map<string, number>();
  const rows = await t.execute(sql`
    SELECT b.account_id AS id, count(*)::int AS n FROM email_messages m JOIN email_batches b ON b.id = m.batch_id
    WHERE m.org_id = ${t.orgId} AND m.status = 'queued' AND b.account_id IN (${sql.join(accountIds.map((i) => sql`${i}`), sql`, `)})
    GROUP BY b.account_id`);
  return new Map((rows.rows as { id: string; n: number }[]).map((r) => [r.id, Number(r.n)]));
}

/** The mailboxes, for the send screen (anyone who can send) and the settings page (admins). */
export async function listEmailAccounts(t: TenantDb, actor: Actor): Promise<EmailAccountView[]> {
  await requireScope(t, actor, 'contact', 'view');
  const rows = await t.select(emailAccounts, isNull(emailAccounts.deletedAt)).orderBy(asc(emailAccounts.email));
  const sent = await sentLast24h(t, rows.map((r) => r.id));
  const queued = await queuedFor(t, rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id, email: r.email, displayName: r.displayName, dailyLimit: r.dailyLimit, status: r.status, lastError: r.lastError,
    hasPassword: !!r.secretSealed, sentLast24h: sent.get(r.id) ?? 0, queued: queued.get(r.id) ?? 0, repliesCheckedAt: r.repliesCheckedAt, createdAt: r.createdAt,
  }));
}

function checkAccount(input: EmailAccountInput, creating: boolean) {
  const set: { email?: string; displayName?: string; dailyLimit?: number } = {};
  if (creating || input.email !== undefined) {
    const e = norm(input.email);
    if (!isEmailAddress(e)) throw invalid('Enter the full email address, for example sales@suraasa.com');
    set.email = e;
  }
  if (creating || input.displayName !== undefined) {
    const n = String(input.displayName ?? '').replace(/[\r\n"<>]+/g, ' ').trim();
    if (!n) throw invalid('Enter the name people will see the emails come from, for example "Shrayansh from Suraasa"');
    if (n.length > 120) throw invalid('Keep the name under 120 characters');
    set.displayName = n;
  }
  if (input.dailyLimit !== undefined && input.dailyLimit !== null && input.dailyLimit !== '') {
    const n = Number(input.dailyLimit);
    if (!Number.isInteger(n) || n < 1 || n > 2000) throw invalid('The daily limit must be a whole number from 1 to 2,000 (Gmail allows at most 2,000 a day)');
    set.dailyLimit = n;
  }
  return set;
}

export async function createEmailAccount(t: TenantDb, actor: Actor, input: EmailAccountInput, secretSealed: string | null) {
  if (!(await isAdmin(t, actor))) throw forbidden('Only CRM admins can add sending addresses');
  const set = checkAccount(input ?? {}, true);
  const [dupe] = await t.select(emailAccounts, and(eq(emailAccounts.email, set.email!), isNull(emailAccounts.deletedAt)) as SQL).limit(1);
  if (dupe) throw invalid(`${set.email} is already set up`);
  const id = newId();
  await t.insert(emailAccounts, { id, ...set, secretSealed, status: 'needs_setup', createdBy: actor.userId });
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'email_account.create', objectType: 'email_account', recordId: id, details: { email: set.email } });
  return id;
}

export async function loadEmailAccount(t: TenantDb, id: string) {
  const [a] = await t.select(emailAccounts, and(eq(emailAccounts.id, id), isNull(emailAccounts.deletedAt)) as SQL).limit(1);
  if (!a) throw notFound('Sending address not found');
  return a;
}

export async function updateEmailAccount(t: TenantDb, actor: Actor, id: string, input: EmailAccountInput, secretSealed?: string) {
  if (!(await isAdmin(t, actor))) throw forbidden('Only CRM admins can change sending addresses');
  const a = await loadEmailAccount(t, id);
  const set: Record<string, unknown> = checkAccount(input ?? {}, false);
  if (set.email && set.email !== a.email) throw invalid('The address cannot be changed. Remove it and add the new one.');
  delete set.email;
  // A new password has to be checked again before sending.
  if (secretSealed !== undefined) Object.assign(set, { secretSealed, status: 'needs_setup', lastError: null });
  if (!Object.keys(set).length) return;
  await t.update(emailAccounts, { ...set, updatedAt: new Date() }, eq(emailAccounts.id, id));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'email_account.update', objectType: 'email_account', recordId: id, details: { fields: Object.keys(set).filter((k) => k !== 'secretSealed').concat(secretSealed !== undefined ? ['password'] : []) } });
}

export async function deleteEmailAccount(t: TenantDb, actor: Actor, id: string) {
  if (!(await isAdmin(t, actor))) throw forbidden('Only CRM admins can remove sending addresses');
  const a = await loadEmailAccount(t, id);
  await t.transaction(async (tx) => {
    await tx.update(emailAccounts, { deletedAt: new Date(), secretSealed: null, status: 'paused' }, eq(emailAccounts.id, id));
    // Emails still waiting for this mailbox will not go out.
    await tx.execute(sql`UPDATE email_messages m SET status = 'cancelled', error = 'The sending address was removed'
      FROM email_batches b WHERE b.id = m.batch_id AND b.account_id = ${id} AND m.org_id = ${t.orgId} AND m.status = 'queued'`);
  });
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'email_account.delete', objectType: 'email_account', recordId: id, details: { email: a.email } });
}

/** Result of signing in to the mailbox: active when both sending and reading work. */
export async function setEmailAccountHealth(t: TenantDb, id: string, ok: boolean, error?: string | null) {
  await t.update(emailAccounts, { status: ok ? 'active' : 'error', lastError: ok ? null : (error ?? 'Could not sign in').slice(0, 1000) }, eq(emailAccounts.id, id));
}

export async function setEmailAccountPaused(t: TenantDb, actor: Actor, id: string, paused: boolean) {
  if (!(await isAdmin(t, actor))) throw forbidden('Only CRM admins can pause sending addresses');
  const a = await loadEmailAccount(t, id);
  if (!paused && a.status !== 'paused') return;
  await t.update(emailAccounts, { status: paused ? 'paused' : 'needs_setup' }, eq(emailAccounts.id, id));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: paused ? 'email_account.pause' : 'email_account.resume', objectType: 'email_account', recordId: id });
}

// ---------------------------------------------------------------- suppressions (unsubscribed, bounced)

export async function suppressEmail(t: TenantDb, email: string, reason: 'unsubscribed' | 'bounced' | 'manual', source: string) {
  const e = norm(email);
  if (!isEmailAddress(e)) return false;
  await t.insert(emailSuppressions, { email: e, reason, source: source.slice(0, 255) }).onConflictDoNothing();
  // Anything still waiting to go to this address is stopped.
  await t.update(emailMessages, { status: 'cancelled', error: reason === 'bounced' ? 'The address bounced' : 'Unsubscribed' }, and(eq(emailMessages.toEmail, e), eq(emailMessages.status, 'queued')) as SQL);
  return true;
}

export async function isSuppressed(t: TenantDb, email: string) {
  return (await t.select(emailSuppressions, eq(emailSuppressions.email, norm(email))).limit(1)).length > 0;
}

/** Removes an address from the do-not-email list (admins only; for example after someone asks to be emailed again). */
export async function unsuppressEmail(t: TenantDb, actor: Actor, email: string) {
  if (!(await isAdmin(t, actor))) throw forbidden('Only CRM admins can do this');
  await t.delete(emailSuppressions, eq(emailSuppressions.email, norm(email)));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'email_suppression.delete', objectType: 'email_suppression', details: { email: norm(email) } });
}

export async function listSuppressions(t: TenantDb, actor: Actor) {
  await requireScope(t, actor, 'contact', 'view');
  return t.select(emailSuppressions).orderBy(desc(emailSuppressions.createdAt)).limit(1000);
}

// ---------------------------------------------------------------- batches: choose recipients

export interface SendTarget extends ListOptions { ids?: string[] }

/** A draft batch for the selected contacts (or every contact matching the table's filters). */
export async function createEmailBatch(t: TenantDb, actor: Actor, target: SendTarget) {
  if (!(await canSend(t, actor))) throw forbidden('Your role cannot send emails');
  const def = objectDef('contact');
  const where = await listWhere(t, actor, def, { ...(target ?? {}), deleted: false }, 'view');
  const total = await t.count(contacts, where);
  if (total === 0) throw invalid('Select at least one contact');
  if (total > MAX_RECIPIENTS) throw conflict(`That is ${total.toLocaleString('en-IN')} contacts; narrow the filter to ${MAX_RECIPIENTS.toLocaleString('en-IN')} or fewer`);
  const ids = (await t.selectFields(contacts, { id: contacts.id }, where)) as { id: string }[];
  const id = newId();
  await t.transaction(async (tx) => {
    await tx.insert(emailBatches, { id, status: 'draft', selectedCount: ids.length, createdBy: actor.userId });
    for (let i = 0; i < ids.length; i += 2000) {
      await tx.insert(emailMessages, ids.slice(i, i + 2000).map((r) => ({ id: newId(), batchId: id, contactId: r.id, status: 'selected' })));
    }
  });
  return { id, selected: ids.length };
}

export type SkipReason = 'no_email' | 'invalid_email' | 'same_address' | 'unsubscribed' | 'bounced' | 'disqualified';
export const SKIP_LABELS: Record<SkipReason, string> = {
  no_email: 'No email address', invalid_email: 'Email address looks wrong', same_address: 'Same address as another contact in this send',
  unsubscribed: 'Unsubscribed', bounced: 'Earlier email bounced', disqualified: 'Contact is disqualified',
};

interface Planned { messageId: string; contactId: string; toEmail: string | null; status: 'queued' | 'skipped'; reason: SkipReason | null; fromOther: boolean }

/** Splits "a@x.com, b@y.com; c@z.com" (or a list) into addresses. */
function addressesIn(v: unknown): string[] {
  const list = Array.isArray(v) ? v.map(String) : String(v ?? '').split(/[\s,;]+/);
  return list.map(norm).filter(Boolean);
}

/** Works out who gets an email: each address once, own addresses first, then (if chosen) a shared address from Other emails. */
async function plan(t: TenantDb, batchId: string, useOtherEmails: boolean): Promise<Planned[]> {
  const rows = (await t.execute(sql`
    SELECT m.id AS mid, c.id AS cid, c.email AS email, c.props AS props, c.lead_status AS lead_status, c.disqualified_at AS disqualified_at
    FROM email_messages m JOIN contacts c ON c.id = m.contact_id AND c.org_id = m.org_id
    WHERE m.org_id = ${t.orgId} AND m.batch_id = ${batchId}
    ORDER BY m.created_at, m.id`)).rows as { mid: string; cid: string; email: string | null; props: Record<string, unknown> | null; lead_status: string | null; disqualified_at: Date | null }[];
  const suppressed = new Map((await t.select(emailSuppressions)).map((s) => [norm(s.email), s.reason]));
  const otherField = useOtherEmails ? (await customFields(t, 'contact')).find((f) => /^other e-?mails?$/i.test(f.label.trim())) : undefined;
  const used = new Set<string>();
  const out: Planned[] = [];
  const pending: { r: (typeof rows)[number]; idx: number }[] = [];
  for (const r of rows) {
    const e = norm(r.email);
    const p: Planned = { messageId: r.mid, contactId: r.cid, toEmail: e || null, status: 'skipped', reason: null, fromOther: false };
    const isDisq = String(r.lead_status ?? '').trim().toLowerCase() === 'disqualified' || Boolean(r.disqualified_at);
    if (isDisq) p.reason = 'disqualified';
    else if (!e) p.reason = 'no_email';
    else if (!isEmailAddress(e)) p.reason = 'invalid_email';
    else if (suppressed.has(e)) p.reason = suppressed.get(e) === 'bounced' ? 'bounced' : 'unsubscribed';
    else if (used.has(e)) p.reason = 'same_address';
    else { used.add(e); p.status = 'queued'; }
    out.push(p);
    if (p.reason === 'no_email' && otherField) pending.push({ r, idx: out.length - 1 });
  }
  // Contacts with no email of their own: the first address in Other emails that nobody in this send already gets.
  for (const { r, idx } of pending) {
    const others = addressesIn(r.props?.[otherField!.key]).filter(isEmailAddress);
    if (!others.length) continue;
    const free = others.find((e) => !used.has(e) && !suppressed.has(e));
    const p = out[idx];
    p.fromOther = true;
    if (free) { used.add(free); Object.assign(p, { toEmail: free, status: 'queued', reason: null }); }
    else {
      const e = others[0];
      Object.assign(p, { toEmail: e, reason: suppressed.has(e) ? (suppressed.get(e) === 'bounced' ? 'bounced' : 'unsubscribed') : 'same_address' });
    }
  }
  return out;
}

// Never load file payloads in the sent list, previews or progress polling.
const { attachments: _files, ...batchFields } = getTableColumns(emailBatches);
async function loadBatch(t: TenantDb, actor: Actor, id: string) {
  await requireScope(t, actor, 'contact', 'view');
  const [b] = await t.selectFields(emailBatches, batchFields, eq(emailBatches.id, id)).limit(1);
  if (!b) throw notFound('This email send was not found');
  return b as Omit<typeof emailBatches.$inferSelect, 'attachments'>;
}

export interface BatchSummary {
  selected: number; willSend: number; skipped: Record<SkipReason, number>; fromOtherEmails: number; hasOtherEmailsField: boolean;
  sample: { contactId: string; name: string; email: string | null; status: 'queued' | 'skipped'; reason: SkipReason | null }[];
}

/** What would happen if this batch were sent now: how many emails, and who is left out and why. */
export async function emailBatchSummary(t: TenantDb, actor: Actor, id: string, opts: { useOtherEmails?: boolean }): Promise<BatchSummary> {
  const b = await loadBatch(t, actor, id);
  if (b.status !== 'draft') throw conflict('This send has already started');
  const p = await plan(t, id, !!opts.useOtherEmails);
  const skipped = { no_email: 0, invalid_email: 0, same_address: 0, unsubscribed: 0, bounced: 0, disqualified: 0 } as Record<SkipReason, number>;
  for (const x of p) if (x.reason) skipped[x.reason]++;
  const sampleIds = p.slice(0, 100).map((x) => x.contactId);
  const names = new Map((sampleIds.length ? await t.select(contacts, inArray(contacts.id, sampleIds)) : []).map((c) => [c.id, [c.firstName, c.lastName].filter(Boolean).join(' ') || c.email || 'No name']));
  return {
    selected: p.length, willSend: p.filter((x) => x.status === 'queued').length, skipped,
    fromOtherEmails: p.filter((x) => x.fromOther && x.status === 'queued').length,
    hasOtherEmailsField: (await customFields(t, 'contact')).some((f) => /^other e-?mails?$/i.test(f.label.trim())),
    sample: p.slice(0, 100).map((x) => ({ contactId: x.contactId, name: names.get(x.contactId) ?? '', email: x.toEmail, status: x.status, reason: x.reason })),
  };
}

/** Freezes the template into the batch and queues the emails. Sending starts in the background straight away. */
export async function startEmailBatch(t: TenantDb, actor: Actor, id: string, input: { templateId?: string; accountId?: string; useOtherEmails?: boolean; expectedCount?: number; attachments?: unknown }) {
  if (!(await canSend(t, actor))) throw forbidden('Your role cannot send emails');
  const b = await loadBatch(t, actor, id);
  if (b.status !== 'draft') throw conflict('This send has already started');
  if (b.createdBy !== actor.userId) throw forbidden('Only the person who started this send can send it');
  const [tpl] = input.templateId ? await t.select(emailTemplates, and(eq(emailTemplates.id, input.templateId), isNull(emailTemplates.deletedAt)) as SQL).limit(1) : [];
  if (!tpl) throw invalid('Choose a template');
  const attachments = emailFiles(input.attachments === undefined ? tpl.attachments : input.attachments);
  const [acct] = input.accountId ? await t.select(emailAccounts, and(eq(emailAccounts.id, input.accountId), isNull(emailAccounts.deletedAt)) as SQL).limit(1) : [];
  if (!acct) throw invalid('Choose the address to send from');
  if (acct.status !== 'active') throw invalid(`${acct.email} is not ready to send yet. An admin needs to check it under Settings, Email sending.`);
  const p = await plan(t, id, !!input.useOtherEmails);
  const willSend = p.filter((x) => x.status === 'queued').length;
  if (willSend === 0) throw invalid('None of the selected contacts can be emailed');
  // The person confirmed a number; if the contacts changed since, show them the new one first.
  if (input.expectedCount !== undefined && Number(input.expectedCount) !== willSend) throw conflict(`The number of emails changed to ${willSend.toLocaleString('en-IN')}. Check the summary and send again.`, { willSend });
  await t.transaction(async (tx) => {
    const [draft] = await tx.selectFields(emailBatches, { status: emailBatches.status }, eq(emailBatches.id, id)).for('update') as { status: string }[];
    if (draft?.status !== 'draft') throw conflict('This send has already started');
    for (let i = 0; i < p.length; i += 1000) {
      const chunk = p.slice(i, i + 1000);
      await tx.execute(sql`UPDATE email_messages m SET status = v.status, to_email = v.to_email::citext, skip_reason = v.reason
        FROM (VALUES ${sql.join(chunk.map((x) => sql`(${x.messageId}, ${x.status}, ${x.toEmail}, ${x.reason})`), sql`, `)}) AS v(id, status, to_email, reason)
        WHERE m.id = v.id AND m.org_id = ${tx.orgId} AND m.batch_id = ${id}`);
    }
    await tx.update(emailBatches, { status: 'sending', attachments, templateId: tpl.id, accountId: acct.id, subject: tpl.subject, body: tpl.body, useOtherEmails: !!input.useOtherEmails, startedAt: new Date() }, eq(emailBatches.id, id));
  });
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'email_batch.start', objectType: 'email_batch', recordId: id, details: { template: tpl.name, from: acct.email, emails: willSend, selected: p.length } });
  return { willSend };
}

/** Stops emails that have not gone out yet. Emails already sent stay sent. */
export async function cancelEmailBatch(t: TenantDb, actor: Actor, id: string) {
  const b = await loadBatch(t, actor, id);
  if (b.createdBy !== actor.userId && !(await isAdmin(t, actor))) throw forbidden('Only the person who started this send, or an admin, can stop it');
  if (b.status === 'done' || b.status === 'cancelled') return;
  await t.transaction(async (tx) => {
    await tx.update(emailMessages, { status: 'cancelled' }, and(eq(emailMessages.batchId, id), inArray(emailMessages.status, ['queued', 'selected'])) as SQL);
    await tx.update(emailBatches, { status: b.status === 'draft' ? 'cancelled' : 'done', finishedAt: new Date() }, eq(emailBatches.id, id));
  });
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'email_batch.cancel', objectType: 'email_batch', recordId: id });
}

export interface BatchView {
  id: string; status: string; createdAt: Date; startedAt: Date | null; finishedAt: Date | null; selected: number; subject: string | null;
  createdByName: string | null; templateName: string | null; account: { id: string; email: string; displayName: string } | null;
  counts: { queued: number; sending: number; sent: number; failed: number; skipped: number; cancelled: number; replied: number };
  mine: boolean; canCancel: boolean;
}

async function countsFor(t: TenantDb, ids: string[]) {
  const out = new Map<string, BatchView['counts']>();
  if (!ids.length) return out;
  const rows = await t.selectFields(emailMessages, { batchId: emailMessages.batchId, status: emailMessages.status, n: count(), replied: sql<number>`count(${emailMessages.repliedAt})::int` }, inArray(emailMessages.batchId, ids))
    .groupBy(emailMessages.batchId, emailMessages.status) as { batchId: string; status: string; n: number; replied: number }[];
  for (const id of ids) out.set(id, { queued: 0, sending: 0, sent: 0, failed: 0, skipped: 0, cancelled: 0, replied: 0 });
  for (const r of rows) {
    const c = out.get(r.batchId)!;
    if (r.status in c) (c as Record<string, number>)[r.status] += Number(r.n);
    c.replied += Number(r.replied);
  }
  return out;
}

async function viewBatches(t: TenantDb, actor: Actor, rows: Omit<typeof emailBatches.$inferSelect, 'attachments'>[]): Promise<BatchView[]> {
  const counts = await countsFor(t, rows.map((r) => r.id));
  const userIds = [...new Set(rows.map((r) => r.createdBy))];
  const names = new Map((userIds.length ? await t.select(users, inArray(users.id, userIds)) : []).map((u) => [u.id, u.name]));
  const tplIds = [...new Set(rows.map((r) => r.templateId).filter((v): v is string => !!v))];
  const tpls = new Map((tplIds.length ? await t.selectFields(emailTemplates, { id: emailTemplates.id, name: emailTemplates.name }, inArray(emailTemplates.id, tplIds)) as { id: string; name: string }[] : []).map((x) => [x.id, x.name]));
  const acctIds = [...new Set(rows.map((r) => r.accountId).filter((v): v is string => !!v))];
  const accts = new Map((acctIds.length ? await t.select(emailAccounts, inArray(emailAccounts.id, acctIds)) : []).map((x) => [x.id, x]));
  const admin = await isAdmin(t, actor);
  return rows.map((r) => {
    const a = r.accountId ? accts.get(r.accountId) : undefined;
    return {
      id: r.id, status: r.status, createdAt: r.createdAt, startedAt: r.startedAt, finishedAt: r.finishedAt, selected: r.selectedCount, subject: r.subject,
      createdByName: names.get(r.createdBy) ?? null, templateName: r.templateId ? tpls.get(r.templateId) ?? null : null,
      account: a ? { id: a.id, email: a.email, displayName: a.displayName } : null, counts: counts.get(r.id)!,
      mine: r.createdBy === actor.userId, canCancel: (r.status === 'sending' || r.status === 'draft') && (r.createdBy === actor.userId || admin),
    };
  });
}

export async function getEmailBatch(t: TenantDb, actor: Actor, id: string): Promise<BatchView> {
  return (await viewBatches(t, actor, [await loadBatch(t, actor, id)]))[0];
}

/** Sends that have started (drafts nobody sent are left out), newest first. */
export async function listEmailBatches(t: TenantDb, actor: Actor): Promise<BatchView[]> {
  await requireScope(t, actor, 'contact', 'view');
  const rows = await t.selectFields(emailBatches, batchFields, inArray(emailBatches.status, ['sending', 'done'])).orderBy(desc(emailBatches.createdAt)).limit(100);
  return viewBatches(t, actor, rows);
}

/** One page of a batch's recipients, for the send's detail page. */
export async function emailBatchRecipients(t: TenantDb, actor: Actor, id: string, opts: { status?: string; offset?: number; limit?: number }) {
  await loadBatch(t, actor, id);
  const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), 500);
  const offset = Math.max(Number(opts.offset) || 0, 0);
  const statusSql = opts.status === 'replied' ? sql`AND m.replied_at IS NOT NULL` : opts.status ? sql`AND m.status = ${opts.status}` : sql``;
  const rows = (await t.execute(sql`
    SELECT m.contact_id AS "contactId", trim(concat_ws(' ', c.first_name, c.last_name)) AS name, m.to_email AS email, m.status, m.skip_reason AS reason,
           m.error, m.sent_at AS "sentAt", m.replied_at AS "repliedAt"
    FROM email_messages m JOIN contacts c ON c.id = m.contact_id AND c.org_id = m.org_id
    WHERE m.org_id = ${t.orgId} AND m.batch_id = ${id} ${statusSql}
    ORDER BY (m.status = 'sent') DESC, m.sent_at DESC NULLS LAST, m.created_at, m.id LIMIT ${limit} OFFSET ${offset}`)).rows;
  return rows;
}

// ---------------------------------------------------------------- the send queue (used by the API's sender)

export interface ClaimedEmail {
  attachments: EmailFile[];
  id: string; orgId: string; batchId: string; contactId: string; toEmail: string; attempts: number;
  accountId: string; subject: string; body: string; createdBy: string; templateId: string | null;
}

/**
 * Emails that stopped half-way (the server stopped while sending) are not sent again, because nobody can tell
 * whether Gmail took them: they are marked failed so a person can decide.
 */
export async function recoverStaleEmails(db: Db) {
  await db.execute(sql`UPDATE email_messages SET status = 'failed', locked_until = NULL,
    error = 'Sending was interrupted, so it is not certain this email went out. Check the Sent folder before sending again.'
    WHERE status = 'sending' AND locked_until < now()`);
}

/** Takes up to `limit` queued emails, never more per mailbox than it has left of its daily limit. */
export async function claimEmails(db: Db, limit: number, lockSeconds = 300): Promise<ClaimedEmail[]> {
  const res = await db.execute(sql`
    WITH accts AS (
      SELECT a.id, a.org_id, greatest(a.daily_limit - (
        SELECT count(*) FROM email_messages m2 JOIN email_batches b2 ON b2.id = m2.batch_id
        WHERE b2.account_id = a.id AND (m2.status = 'sending' OR m2.sent_at > now() - interval '24 hours')), 0) AS room
      FROM email_accounts a WHERE a.status = 'active' AND a.deleted_at IS NULL
    ), ranked AS (
      SELECT m.id, row_number() OVER (PARTITION BY b.account_id ORDER BY m.created_at, m.id) AS n, accts.room
      FROM email_messages m JOIN email_batches b ON b.id = m.batch_id AND b.status = 'sending'
      JOIN accts ON accts.id = b.account_id
      WHERE m.status = 'queued'
    )
    UPDATE email_messages SET status = 'sending', attempts = attempts + 1, locked_until = now() + make_interval(secs => ${lockSeconds})
    WHERE id IN (SELECT id FROM email_messages WHERE id IN (SELECT id FROM ranked WHERE n <= room ORDER BY n LIMIT ${limit}) FOR UPDATE SKIP LOCKED)
    RETURNING id`);
  const ids = (res.rows as { id: string }[]).map((r) => r.id);
  if (!ids.length) return [];
  const rows = await db.select({
    id: emailMessages.id, orgId: emailMessages.orgId, batchId: emailMessages.batchId, contactId: emailMessages.contactId, toEmail: emailMessages.toEmail,
    attachments: emailBatches.attachments, attempts: emailMessages.attempts, accountId: emailBatches.accountId, subject: emailBatches.subject, body: emailBatches.body, createdBy: emailBatches.createdBy, templateId: emailBatches.templateId,
  }).from(emailMessages).innerJoin(emailBatches, eq(emailBatches.id, emailMessages.batchId)).where(inArray(emailMessages.id, ids)).orderBy(asc(emailMessages.createdAt));
  return rows as ClaimedEmail[];
}

/** True when some mailbox has queued emails it may send now (two small queries when idle). */
export async function hasSendableEmails(db: Db): Promise<boolean> {
  const r = await db.execute(sql`SELECT 1 FROM email_messages m JOIN email_batches b ON b.id = m.batch_id AND b.status = 'sending'
    JOIN email_accounts a ON a.id = b.account_id AND a.status = 'active' AND a.deleted_at IS NULL WHERE m.status = 'queued' LIMIT 1`);
  return r.rows.length > 0;
}

// A delayed mail worker must not overwrite a more recent call or message.
async function touchEmailContact(tx: TenantDb, contactId: string, at: Date, disposition: 'Sent' | 'Replied' | 'Received') {
  await tx.update(contacts, { lastActivityAt: at, lastChannel: 'email', lastDisposition: disposition },
    and(eq(contacts.id, contactId), sql`(${contacts.lastActivityAt} IS NULL OR ${contacts.lastActivityAt} <= ${at})`) as SQL);
}

/** An email went out: mark it, log it on the contact's timeline, touch lastActivityAt, and emit an engagement event. */
export async function markEmailSent(t: TenantDb, e: ClaimedEmail, sent: { messageId: string; from: string; subject: string; text: string; at?: Date }) {
  const activityId = newId();
  const at = sent.at ?? new Date();
  await t.transaction(async (tx) => {
    await tx.insert(activities, {
      id: activityId, type: 'email', direction: 'outbound', subject: sent.subject.slice(0, 500), body: sent.text.slice(0, 50_000), occurredAt: at,
      externalId: sent.messageId.slice(0, 255), ownerId: e.createdBy, createdBy: e.createdBy,
      metadata: { from: sent.from, to: e.toEmail, batchId: e.batchId, templateId: e.templateId, accountId: e.accountId, messageId: sent.messageId },
    });
    await tx.insert(activityLinks, { activityId, objectType: 'contact', recordId: e.contactId });
    await tx.update(emailMessages, { status: 'sent', sentAt: at, lockedUntil: null, error: null, messageId: sent.messageId.slice(0, 255), activityId }, eq(emailMessages.id, e.id));
    await touchEmailContact(tx, e.contactId, at, 'Sent');
    await tx.insert(outboxEvents, {
      type: 'email.sent', objectType: 'contact', recordId: e.contactId,
      payload: { activityId, emailMessageId: e.id, contactId: e.contactId, subject: sent.subject, occurredAt: at.toISOString(), actorId: e.createdBy },
    });
  });
}

/** Sending failed. Temporary problems are tried again (3 tries in all); a refused address is not. */
export async function markEmailFailed(t: TenantDb, e: ClaimedEmail, error: string, retryable: boolean) {
  const again = retryable && e.attempts < 3;
  await t.update(emailMessages, { status: again ? 'queued' : 'failed', lockedUntil: null, error: error.slice(0, 1000) }, eq(emailMessages.id, e.id));
}

/** Batches with nothing left to send are marked done. */
export async function finishEmailBatches(db: Db) {
  await db.execute(sql`UPDATE email_batches b SET status = 'done', finished_at = now() WHERE b.status = 'sending'
    AND NOT EXISTS (SELECT 1 FROM email_messages m WHERE m.batch_id = b.id AND m.status IN ('queued','sending'))`);
}

/** Every active mailbox (all organisations), for the reply check. */
export async function activeEmailAccounts(db: Db) {
  return db.select().from(emailAccounts).where(and(eq(emailAccounts.status, 'active'), isNull(emailAccounts.deletedAt)) as SQL);
}

export async function saveImapPosition(t: TenantDb, accountId: string, pos: { uidValidity: number; lastUid: number }) {
  await t.update(emailAccounts, { imapUidValidity: pos.uidValidity, imapLastUid: pos.lastUid, repliesCheckedAt: new Date() }, eq(emailAccounts.id, accountId));
}

/** Marks the mailbox as checked now, so checks are not repeated too often. Returns false if checked within `minSeconds`. */
export async function claimReplyCheck(t: TenantDb, accountId: string, minSeconds: number): Promise<boolean> {
  const r = await t.update(emailAccounts, { repliesCheckedAt: new Date() },
    and(eq(emailAccounts.id, accountId), sql`(${emailAccounts.repliesCheckedAt} IS NULL OR ${emailAccounts.repliesCheckedAt} < now() - make_interval(secs => ${minSeconds}))`) as SQL)
    .returning({ id: emailAccounts.id });
  return (r as unknown[]).length > 0;
}

// ---------------------------------------------------------------- replies and bounces

export interface IncomingEmail {
  messageId: string | null; inReplyTo: string[]; from: string; fromName?: string | null; to: string[]; subject: string; text: string; date: Date;
}

/**
 * Logs an email that arrived in a sending mailbox, if it is a reply to something Rev Hub sent: either it answers one of
 * our emails (In-Reply-To / References), or it comes from an address Rev Hub has emailed from this mailbox. Other mail
 * in the inbox is left alone and never copied into the CRM.
 */
export async function recordIncomingEmail(t: TenantDb, accountId: string, m: IncomingEmail): Promise<{ logged: boolean; contactIds: string[] }> {
  const from = norm(m.from);
  const refs = m.inReplyTo.map((r) => r.trim()).filter(Boolean).slice(0, 50);
  if (!isEmailAddress(from)) return { logged: false, contactIds: [] };
  const unsubscribe = /^\s*(re:\s*)?unsubscribe\b/i.test(m.subject) || /^\s*unsubscribe\s*$/i.test(m.text.split('\n')[0] ?? '');
  const candidates = await t.select(emailMessages, and(
    eq(emailMessages.status, 'sent'), eq(emailMessages.toEmail, from),
    sql`exists (select 1 from email_batches b where b.id = ${emailMessages.batchId} and b.org_id = ${t.orgId} and b.account_id = ${accountId})`,
    refs.length ? inArray(emailMessages.messageId, refs) : undefined,
  ) as SQL).orderBy(desc(emailMessages.sentAt)).limit(2);
  // Never infer a thread from an ambiguous address. A unique address alone can log mail but cannot qualify.
  if (!candidates.length || (!refs.length && candidates.length > 1)) {
    // A mailto unsubscribe still applies when several sends share the address.
    if (unsubscribe && candidates.length) await suppressEmail(t, from, 'unsubscribed', 'Replied "unsubscribe"');
    return { logged: false, contactIds: [] };
  }
  const message = candidates.find(row => row.messageId === refs[0]) ?? candidates[0]!;
  const contactIds = [message.contactId];
  const extId = (m.messageId || `no-id:${from}:${m.date.toISOString()}`).slice(0, 255);
  const [existing] = await t.select(activities, and(eq(activities.type, 'email'), eq(activities.externalId, extId)) as SQL).limit(1);
  if (existing) return { logged: false, contactIds };
  const id = newId();
  // Two checks running at once could both get here; the database's unique (type, external id) lets only one log it.
  const inserted = await t.transaction(async (tx) => {
    const r = await tx.insert(activities, {
      id, type: 'email', direction: 'inbound', subject: m.subject.slice(0, 500), body: m.text.slice(0, 50_000), occurredAt: m.date, externalId: extId,
      metadata: { from, fromName: m.fromName ?? null, to: m.to.join(', '), accountId, messageId: m.messageId, inReplyTo: refs[0] ?? null },
    }).onConflictDoNothing().returning({ id: activities.id });
    if (!(r as unknown[]).length) return false;
    await tx.insert(activityLinks, contactIds.map((c) => ({ activityId: id, objectType: 'contact', recordId: c })));
    if (unsubscribe) await suppressEmail(tx, from, 'unsubscribed', 'Replied "unsubscribe"');
    if (refs.length) await tx.update(emailMessages, { repliedAt: m.date }, and(eq(emailMessages.id, message.id), isNull(emailMessages.repliedAt)) as SQL);
    await touchEmailContact(tx, message.contactId, m.date, refs.length ? 'Replied' : 'Received');
    if (!refs.length || await isSuppressed(tx, from)) return true;
    await advanceDisposition(tx, { contactId: message.contactId, targetStage: 'Qualified', reason: 'email.replied' });
    await tx.insert(outboxEvents, contactIds.map((cid) => ({
      type: 'email.replied', objectType: 'contact', recordId: cid,
      payload: { activityId: id, contactId: cid, from, subject: m.subject, occurredAt: m.date.toISOString() },
    })));
    return true;
  });
  if (!inserted) return { logged: false, contactIds };
  return { logged: true, contactIds };
}

/** A bounce from Gmail's mailer daemon: the email did not arrive. Marks it and stops emailing that address. */
export async function recordBounce(t: TenantDb, failedAddresses: string[], refs: string[]) {
  const addrs = failedAddresses.map(norm).filter(isEmailAddress);
  for (const a of addrs) await suppressEmail(t, a, 'bounced', 'Gmail could not deliver');
  const where = refs.length ? and(inArray(emailMessages.messageId, refs), eq(emailMessages.status, 'sent')) : addrs.length ? and(inArray(emailMessages.toEmail, addrs), eq(emailMessages.status, 'sent'), sql`${emailMessages.sentAt} > now() - interval '7 days'`) : undefined;
  if (!where) return 0;
  const rows = await t.select(emailMessages, where as SQL);
  for (const r of rows) {
    await t.update(emailMessages, { status: 'failed', error: 'Bounced: the email could not be delivered to this address' }, eq(emailMessages.id, r.id));
    if (r.sentAt) await t.update(contacts, { lastDisposition: 'Bounced' }, and(
      eq(contacts.id, r.contactId), eq(contacts.lastChannel, 'email'), eq(contacts.lastActivityAt, r.sentAt), eq(contacts.lastDisposition, 'Sent'),
    ) as SQL);
    if (r.activityId) await t.update(activities, { outcome: 'bounced' }, eq(activities.id, r.activityId));
  }
  return rows.length;
}

/** For tests and the sender: the stale-lock cut-off. */
export const staleSending = (t: TenantDb) => t.select(emailMessages, and(eq(emailMessages.status, 'sending'), lt(emailMessages.lockedUntil, new Date())) as SQL);

/** Cheap check from the headers alone: is this message worth reading (a reply to, or from someone we emailed)? */
export async function incomingMatches(t: TenantDb, accountId: string, from: string, refs: string[]): Promise<boolean> {
  const r = refs.map((x) => x.trim()).filter(Boolean).slice(0, 50);
  const f = norm(from);
  if (!isEmailAddress(f)) return false;
  const rows = await t.execute(sql`SELECT 1 FROM email_messages m JOIN email_batches b ON b.id = m.batch_id
    WHERE m.org_id = ${t.orgId} AND m.status = 'sent' AND m.to_email = ${f}::citext AND b.account_id = ${accountId}
    ${r.length ? sql`AND m.message_id IN (${sql.join(r.map(id => sql`${id}`), sql`, `)})` : sql``} LIMIT 1`);
  return rows.rows.length > 0;
}
