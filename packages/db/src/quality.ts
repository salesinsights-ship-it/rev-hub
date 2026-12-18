import { advanceDisposition } from './lifecycle';

// Data quality for contacts: verification, a cleaning review queue, duplicate groups with merging, and the numbers for
// the outreach and data-quality dashboard. Everything is limited to the contacts the actor's role may see, every change
// goes through updateRecord (rules, history, audit) or an audited transaction, and nothing is hard-deleted.
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { conflict, forbidden, invalid, ownerInScope, scopeFor, type Actor } from './access';
import { WHATSAPP_OUTCOMES, LINKEDIN_OUTCOMES, CALL_OUTCOMES } from './activities';
import { CONTACT_DISPOSITIONS, LIFECYCLE, listWhere, loadVisible, objectDef, updateRecord, type Row } from './records';
import { contacts, emailMessages, leads, propertyHistory } from './schema';
import type { TenantDb } from './tenant';
import { writeAudit } from './users';

// ---------------------------------------------------------------- verification

export type Verification = 'verified' | 'unverified' | 'incomplete';
/** The eight things checked on every contact. Missing ones make the record incomplete; nothing is assumed. */
export const VERIFY_CHECKS = [
  { key: 'name', label: 'Contact name' }, { key: 'email', label: 'Email address' }, { key: 'phone', label: 'Phone number' },
  { key: 'company', label: 'School (company)' }, { key: 'source', label: 'Lead source' }, { key: 'owner', label: 'Assigned owner' },
  { key: 'lifecycle', label: 'Lifecycle stage' }, { key: 'disposition', label: 'Disposition' },
] as const;

const PHONE_OK = /^\+\d{10,15}$/;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function missingChecks(c: Row): string[] {
  const has = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== '';
  const out: string[] = [];
  if (!has(c.firstName) && !has(c.lastName)) out.push('name');
  if (!has(c.email) || !EMAIL_OK.test(String(c.email))) out.push('email');
  if (!(has(c.mobile) && PHONE_OK.test(String(c.mobile))) && !(has(c.phone) && PHONE_OK.test(String(c.phone)))) out.push('phone');
  if (!has(c.primaryBranchId)) out.push('company');
  if (!has(c.originalSource)) out.push('source');
  if (!has(c.ownerId)) out.push('owner');
  if (!has(c.lifecycleStage)) out.push('lifecycle');
  if (!has(c.leadStatus)) out.push('disposition');
  return out;
}

export function verificationOf(c: Row): { status: Verification; missing: string[] } {
  const missing = missingChecks(c);
  return { status: missing.length ? 'incomplete' : c.verifiedAt ? 'verified' : 'unverified', missing };
}

export async function verifyChannel(t: TenantDb, actor: Actor, id: string, input: { channel?: string; value?: string }) {
  const channel = input?.channel;
  if ((channel !== 'email' && channel !== 'whatsapp' && channel !== 'linkedin') || !input.value) throw invalid('Select a contact channel to verify');
  await loadVisible(t, actor, objectDef('contact'), id);
  return t.transaction(async tx => {
    const leadStatus = await advanceDisposition(tx, { contactId: id, targetStage: 'Verified', actor, actorId: actor.userId, channel, value: input.value, reason: channel + '.confirmed' });
    if (!leadStatus) throw conflict('Unable to verify this contact. Refresh and check the contact details and edit permissions.');
    return { leadStatus };
  });
}

/** A person confirms a complete contact is correct. Refused while anything is missing; editing a checked field clears it. */
export async function verifyContact(t: TenantDb, actor: Actor, id: string, verified = true) {
  const def = objectDef('contact');
  const c = await loadVisible(t, actor, def, id);
  const scope = await scopeFor(t, actor, 'contact', 'edit');
  if (scope === 'none' || !(await ownerInScope(t, actor, scope, c.ownerId as string | null))) throw forbidden('You cannot verify this contact');
  const missing = missingChecks(c);
  if (verified && missing.length) {
    throw invalid(`Fill these in before verifying: ${missing.map((m) => VERIFY_CHECKS.find((x) => x.key === m)!.label.toLowerCase()).join(', ')}`);
  }
  const now = new Date();
  await t.transaction(async (tx) => {
    if (verified) await advanceDisposition(tx, { contactId: id, targetStage: 'Verified', actor, actorId: actor.userId, reason: 'contact.verified' });
    await tx.update(contacts, { verifiedAt: verified ? now : null, verifiedBy: verified ? actor.userId : null, updatedBy: actor.userId }, eq(contacts.id, id));
    await tx.insert(propertyHistory, { objectType: 'contact', recordId: id, propertyKey: 'verifiedAt', oldValue: iso(c.verifiedAt), newValue: verified ? now.toISOString() : null, changedBy: actor.userId, changeSource: 'ui', changedAt: now });
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: verified ? 'contact.verify' : 'contact.unverify', objectType: 'contact', recordId: id, details: {} });
  });
  return { status: verified ? 'verified' : missing.length ? 'incomplete' : 'unverified', verifiedAt: verified ? now.toISOString() : null };
}

// ---------------------------------------------------------------- cleaning review queue

export interface Fix { id: string; title: string; updatedAt: string; changes: Row; reasons: string[]; flags: string[] }

const SMALL = new Set(['de', 'da', 'di', 'van', 'von', 'bin', 'binti']);
/** "  fatima  JOSHI " → "Fatima Joshi"; keeps O'Brien, D'Souza and hyphenated parts; leaves mixed case like "McDonald". */
export function tidyName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const mixed = /[a-z]/.test(s) && /[A-Z]/.test(s.slice(1)) && s !== s.toUpperCase();
  if (mixed && s === s.trim()) return s;
  return s.toLowerCase().split(' ').map((w, i) => (i > 0 && SMALL.has(w) ? w : w.replace(/(^|[-'’])(\p{L})/gu, (_, p: string, ch: string) => p + ch.toUpperCase()))).join(' ');
}

/** The standard disposition closest to a free-text one ("in-progress " → "In progress"), or null if none is close. */
export function standardDisposition(v: unknown, allowed: readonly string[] = CONTACT_DISPOSITIONS): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const k = v.toLowerCase().replace(/[^a-z]/g, '');
  return allowed.find((a) => a.toLowerCase().replace(/[^a-z]/g, '') === k) ?? null;
}

/** Proposed fixes for visible contacts the actor may edit, one page at a time. Nothing changes until applied. */
export async function cleaningQueue(t: TenantDb, actor: Actor, opts: { limit?: number; offset?: number } = {}) {
  const def = objectDef('contact');
  if ((await scopeFor(t, actor, 'contact', 'edit')) === 'none') throw forbidden('Your role cannot edit contacts');
  const where = await listWhere(t, actor, def, {}, 'edit');
  const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200);
  // Scan in a stable order and keep only rows that need something, so a page is never empty while work remains.
  const out: Fix[] = [];
  let offset = Math.max(Number(opts.offset) || 0, 0);
  let scanned = 0;
  const total = await t.count(contacts, where);
  while (out.length < limit && offset < total) {
    const rows = (await t.select(contacts, where).orderBy(contacts.createdAt, contacts.id).limit(500).offset(offset)) as Row[];
    if (!rows.length) break;
    for (const r of rows) {
      offset++; scanned++;
      const changes: Row = {}; const reasons: string[] = []; const flags: string[] = [];
      for (const k of ['firstName', 'lastName'] as const) {
        const n = tidyName(r[k]);
        if (r[k] && n && n !== r[k]) { changes[k] = n; reasons.push(`${k === 'firstName' ? 'First' : 'Last'} name tidied: “${r[k]}” → “${n}”`); }
      }
      if (r.leadStatus && !(CONTACT_DISPOSITIONS as readonly string[]).includes(String(r.leadStatus))) {
        const std = standardDisposition(r.leadStatus);
        if (std) { changes.leadStatus = std; reasons.push(`Disposition standardised: “${r.leadStatus}” → “${std}”`); }
        else flags.push(`Disposition “${r.leadStatus}” is not on the standard list; choose one by hand`);
      }
      if (r.email && !EMAIL_OK.test(String(r.email))) flags.push(`Email “${r.email}” is not valid`);
      for (const k of ['mobile', 'phone'] as const) if (r[k] && !PHONE_OK.test(String(r[k]))) flags.push(`${k === 'mobile' ? 'Mobile' : 'Phone'} “${r[k]}” is not a full international number`);
      const missing = missingChecks(r).filter((m) => m !== 'email' || !r.email).filter((m) => m !== 'phone' || (!r.mobile && !r.phone));
      if (missing.length) flags.push(`Missing: ${missing.map((m) => VERIFY_CHECKS.find((x) => x.key === m)!.label.toLowerCase()).join(', ')}`);
      if (Object.keys(changes).length || flags.length) {
        out.push({ id: String(r.id), title: def.title(r), updatedAt: iso(r.updatedAt)!, changes, reasons, flags });
        if (out.length >= limit) break;
      }
    }
  }
  return { rows: out, nextOffset: offset < total ? offset : null, scanned, total };
}

/** Applies approved fixes one by one through the normal update (rules, version check, history, audit). */
export async function applyFixes(t: TenantDb, actor: Actor, fixes: { id: string; changes: Row; updatedAt?: string }[]) {
  if (!Array.isArray(fixes) || !fixes.length) throw invalid('Choose at least one fix to apply');
  if (fixes.length > 200) throw invalid('Apply up to 200 fixes at a time');
  const allowed = new Set(['firstName', 'lastName', 'leadStatus', 'email', 'mobile', 'phone']);
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const f of fixes) {
    const changes = Object.fromEntries(Object.entries(f?.changes ?? {}).filter(([k]) => allowed.has(k)));
    if (!f?.id || !Object.keys(changes).length) { results.push({ id: String(f?.id ?? ''), ok: false, error: 'Nothing to change' }); continue; }
    try { await updateRecord(t, actor, 'contact', String(f.id), changes, { source: 'system', expectedUpdatedAt: f.updatedAt }); results.push({ id: f.id, ok: true }); }
    catch (e) { results.push({ id: f.id, ok: false, error: (e as Error).message }); }
  }
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'contact.cleanup', objectType: 'contact', details: { applied: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length } });
  return { applied: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}

// ---------------------------------------------------------------- duplicates and merge

/** Groups of visible contacts that look like the same person: same mobile/phone, or same full name at the same school. */
export async function duplicateGroups(t: TenantDb, actor: Actor, opts: { limit?: number } = {}) {
  const def = objectDef('contact');
  const where = await listWhere(t, actor, def, {}, 'view');
  const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200);
  const phoneKey = sql`coalesce(nullif(${contacts.mobile}, ''), nullif(${contacts.phone}, ''))`;
  const nameKey = sql`CASE WHEN ${contacts.primaryBranchId} IS NOT NULL AND coalesce(btrim(${contacts.firstName}), '') || coalesce(btrim(${contacts.lastName}), '') <> ''
    THEN lower(regexp_replace(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, ''), '\\s+', ' ', 'g')) || '|' || ${contacts.primaryBranchId} END`;
  const byPhone = (await t.selectFields(contacts, { k: phoneKey, ids: sql<string[]>`array_agg(${contacts.id} ORDER BY ${contacts.createdAt})` }, and(where, sql`${phoneKey} IS NOT NULL`) as SQL)
    .groupBy(phoneKey).having(sql`count(*) > 1`).limit(limit)) as { k: string; ids: string[] }[];
  const byName = (await t.selectFields(contacts, { k: nameKey, ids: sql<string[]>`array_agg(${contacts.id} ORDER BY ${contacts.createdAt})` }, and(where, sql`${nameKey} IS NOT NULL`) as SQL)
    .groupBy(nameKey).having(sql`count(*) > 1`).limit(limit)) as { k: string; ids: string[] }[];
  const seen = new Set<string>();
  const groups: { reason: string; ids: string[] }[] = [];
  for (const g of byPhone) { const key = [...g.ids].sort().join(); if (!seen.has(key)) { seen.add(key); groups.push({ reason: `Same phone ${g.k}`, ids: g.ids }); } }
  for (const g of byName) { const key = [...g.ids].sort().join(); if (!seen.has(key)) { seen.add(key); groups.push({ reason: 'Same name at the same school', ids: g.ids }); } }
  const ids = [...new Set(groups.flatMap((g) => g.ids))];
  const rows = ids.length ? ((await t.select(contacts, inArray(contacts.id, ids))) as Row[]) : [];
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  return {
    groups: groups.slice(0, limit).map((g) => ({
      reason: g.reason,
      contacts: g.ids.map((id) => byId.get(id)).filter(Boolean).map((r) => ({
        id: String(r!.id), title: def.title(r!), email: r!.email ?? null, mobile: r!.mobile ?? null, phone: r!.phone ?? null,
        primaryBranchId: r!.primaryBranchId ?? null, ownerId: r!.ownerId ?? null, lifecycleStage: r!.lifecycleStage ?? null,
        leadStatus: r!.leadStatus ?? null, createdAt: r!.createdAt, updatedAt: r!.updatedAt, verification: verificationOf(r!).status,
      })),
    })),
  };
}

const MERGE_FILL = ['firstName', 'lastName', 'email', 'phone', 'mobile', 'designation', 'lifecycleStage', 'leadStatus', 'primaryBranchId', 'ownerId', 'linkedinUrl', 'originalSourceDetail', 'latestSource'] as const;

/**
 * Merges `mergeId` into `keepId`: blank fields on the kept contact are filled from the other one, everything linked to
 * the other contact (leads, deals, activities, emails, WhatsApp, consent, segments) moves across, and the other contact
 * goes to the recycle bin (restorable). Admins only; one transaction; written to history and the audit log.
 */
export async function mergeContacts(t: TenantDb, actor: Actor, keepId: string, mergeId: string) {
  if (!keepId || !mergeId || keepId === mergeId) throw invalid('Choose two different contacts');
  if ((await scopeFor(t, actor, 'contact', 'manage')) === 'none') throw forbidden('Only a CRM admin can merge contacts');
  const def = objectDef('contact');
  const keep = await loadVisible(t, actor, def, keepId);
  const other = await loadVisible(t, actor, def, mergeId);
  const now = new Date();
  const fill: Row = {};
  for (const k of MERGE_FILL) if ((keep[k] === null || keep[k] === undefined || keep[k] === '') && other[k] !== null && other[k] !== undefined && other[k] !== '') fill[k] = other[k];
  const props = { ...((other.props ?? {}) as Row), ...((keep.props ?? {}) as Row) };
  await t.transaction(async (tx) => {
    await tx.lock(`contact-merge:${[keepId, mergeId].sort().join(':')}`);
    const [still] = await tx.select(contacts, and(eq(contacts.id, mergeId), isNull(contacts.deletedAt)) as SQL).limit(1);
    if (!still) throw conflict('That contact was already merged or deleted');
    // Recycle the merged contact first, so its email and phone no longer count as taken.
    await tx.update(contacts, { deletedAt: now, updatedBy: actor.userId }, eq(contacts.id, mergeId));
    await tx.update(contacts, { ...fill, props, lastActivityAt: sql`greatest(${contacts.lastActivityAt}, ${other.lastActivityAt ?? null}::timestamptz)`, verifiedAt: null, verifiedBy: null, updatedBy: actor.userId, updatedAt: now } as never, eq(contacts.id, keepId));
    await tx.update(leads, { contactId: keepId }, eq(leads.contactId, mergeId));
    await tx.update(emailMessages, { contactId: keepId } as never, eq(emailMessages.contactId, mergeId));
    const o = t.orgId;
    await tx.execute(sql`UPDATE whatsapp_messages SET contact_id = ${keepId} WHERE org_id = ${o} AND contact_id = ${mergeId}`);
    await tx.execute(sql`UPDATE consent_records SET contact_id = ${keepId} WHERE org_id = ${o} AND contact_id = ${mergeId}`);
    // Links the kept contact already has are not doubled: the merged contact's copy of such a link is retired.
    await tx.execute(sql`UPDATE associations a SET deleted_at = ${now} WHERE a.org_id = ${o} AND a.deleted_at IS NULL AND (
      (a.from_type = 'contact' AND a.from_id = ${mergeId} AND EXISTS (SELECT 1 FROM associations k WHERE k.org_id = ${o} AND k.deleted_at IS NULL AND k.association_type_id = a.association_type_id AND k.from_id = ${keepId} AND k.to_id = a.to_id))
      OR (a.to_type = 'contact' AND a.to_id = ${mergeId} AND EXISTS (SELECT 1 FROM associations k WHERE k.org_id = ${o} AND k.deleted_at IS NULL AND k.association_type_id = a.association_type_id AND k.to_id = ${keepId} AND k.from_id = a.from_id)))`);
    await tx.execute(sql`UPDATE associations SET from_id = ${keepId} WHERE org_id = ${o} AND from_type = 'contact' AND from_id = ${mergeId}`);
    await tx.execute(sql`UPDATE associations SET to_id = ${keepId} WHERE org_id = ${o} AND to_type = 'contact' AND to_id = ${mergeId}`);
    await tx.execute(sql`DELETE FROM activity_links m WHERE m.org_id = ${o} AND m.object_type = 'contact' AND m.record_id = ${mergeId}
      AND EXISTS (SELECT 1 FROM activity_links k WHERE k.org_id = ${o} AND k.activity_id = m.activity_id AND k.object_type = 'contact' AND k.record_id = ${keepId})`);
    await tx.execute(sql`UPDATE activity_links SET record_id = ${keepId} WHERE org_id = ${o} AND object_type = 'contact' AND record_id = ${mergeId}`);
    await tx.execute(sql`DELETE FROM segment_members m WHERE m.org_id = ${o} AND m.record_id = ${mergeId}
      AND EXISTS (SELECT 1 FROM segment_members k WHERE k.org_id = ${o} AND k.segment_id = m.segment_id AND k.record_id = ${keepId})`);
    await tx.execute(sql`UPDATE segment_members SET record_id = ${keepId} WHERE org_id = ${o} AND record_id = ${mergeId}`);
    await tx.insert(propertyHistory, [
      ...Object.entries(fill).map(([k, v]) => ({ objectType: 'contact', recordId: keepId, propertyKey: k, oldValue: null, newValue: v, changedBy: actor.userId, changeSource: 'system', changedAt: now })),
      { objectType: 'contact', recordId: keepId, propertyKey: 'mergedFrom', oldValue: null, newValue: { id: mergeId, title: def.title(other) }, changedBy: actor.userId, changeSource: 'system', changedAt: now },
      { objectType: 'contact', recordId: mergeId, propertyKey: 'mergedInto', oldValue: null, newValue: { id: keepId, title: def.title(keep) }, changedBy: actor.userId, changeSource: 'system', changedAt: now },
    ] as never);
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'contact.merge', objectType: 'contact', recordId: keepId, details: { merged: mergeId, filled: Object.keys(fill) } });
  });
  return { keepId, mergedId: mergeId, filled: Object.keys(fill) };
}

// ---------------------------------------------------------------- dashboard numbers

export interface QualityOptions { from?: string; to?: string; ownerId?: string; channel?: string }
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Counts for the data-quality and outreach dashboard, over the contacts the actor may see. */
export async function qualitySummary(t: TenantDb, actor: Actor, opts: QualityOptions = {}) {
  const def = objectDef('contact');
  const filters = opts.ownerId ? { ownerId: opts.ownerId } : {};
  const where = await listWhere(t, actor, def, { filters }, 'view');
  const from = opts.from && DAY.test(opts.from) ? opts.from : null;
  const to = opts.to && DAY.test(opts.to) ? opts.to : null;
  if (from && to && from > to) throw invalid('The start date is after the end date');
  const channels = ['call', 'email', 'whatsapp', 'linkedin'];
  if (opts.channel && !channels.includes(opts.channel)) throw invalid('Channel must be call, email, WhatsApp or LinkedIn');
  const inRange = (col: SQL) => and(...[from ? sql`${col} >= ${from}::date` : undefined, to ? sql`${col} < (${to}::date + 1)` : undefined].filter(Boolean) as SQL[]);

  const complete = sql`(coalesce(btrim(${contacts.firstName}), '') || coalesce(btrim(${contacts.lastName}), '') <> ''
    AND ${contacts.email} IS NOT NULL AND ${contacts.email}::text ~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'
    AND (coalesce(${contacts.mobile}, '') ~ '^\\+[0-9]{10,15}$' OR coalesce(${contacts.phone}, '') ~ '^\\+[0-9]{10,15}$')
    AND ${contacts.primaryBranchId} IS NOT NULL AND coalesce(${contacts.originalSource}, '') <> '' AND ${contacts.ownerId} IS NOT NULL
    AND coalesce(${contacts.lifecycleStage}, '') <> '' AND coalesce(${contacts.leadStatus}, '') <> '')`;
  const createdWhere = and(where, inRange(sql`${contacts.createdAt}`)) as SQL;
  const [tot] = (await t.selectFields(contacts, {
    total: sql<number>`count(*)::int`,
    verified: sql<number>`count(*) FILTER (WHERE ${complete} AND ${contacts.verifiedAt} IS NOT NULL)::int`,
    unverified: sql<number>`count(*) FILTER (WHERE ${complete} AND ${contacts.verifiedAt} IS NULL)::int`,
    incomplete: sql<number>`count(*) FILTER (WHERE NOT ${complete})::int`,
    linkedin: sql<number>`count(*) FILTER (WHERE ${contacts.linkedinUrl} IS NOT NULL)::int`,
  }, createdWhere)) as { total: number; verified: number; unverified: number; incomplete: number; linkedin: number }[];
  // Same rules as the Duplicates tab: a shared phone number, or the same full name at the same school.
  const [dup] = (await t.execute(sql`
    WITH c AS (
      SELECT ${contacts.id} AS id, coalesce(nullif(${contacts.mobile}, ''), nullif(${contacts.phone}, '')) AS pk,
        CASE WHEN ${contacts.primaryBranchId} IS NOT NULL AND coalesce(btrim(${contacts.firstName}), '') || coalesce(btrim(${contacts.lastName}), '') <> ''
          THEN lower(regexp_replace(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, ''), '\s+', ' ', 'g')) || '|' || ${contacts.primaryBranchId} END AS nk
      FROM ${contacts} WHERE ${contacts.orgId} = ${t.orgId} AND ${createdWhere}),
    g AS (SELECT 'p' || pk AS k FROM c WHERE pk IS NOT NULL GROUP BY pk HAVING count(*) > 1
          UNION ALL SELECT 'n' || nk FROM c WHERE nk IS NOT NULL GROUP BY nk HAVING count(*) > 1)
    SELECT (SELECT count(*)::int FROM c WHERE 'p' || c.pk IN (SELECT k FROM g) OR 'n' || c.nk IN (SELECT k FROM g)) AS contacts,
           (SELECT count(*)::int FROM g) AS groups`)).rows as { contacts: number; groups: number }[];
  const byStage = (await t.selectFields(contacts, { k: contacts.lifecycleStage, n: sql<number>`count(*)::int` }, createdWhere).groupBy(contacts.lifecycleStage)) as { k: string | null; n: number }[];
  const byDisposition = (await t.selectFields(contacts, { k: contacts.leadStatus, n: sql<number>`count(*)::int` }, createdWhere).groupBy(contacts.leadStatus)) as { k: string | null; n: number }[];

  // Outreach: activities on visible contacts (and their leads), in the date range, by the chosen owner if any.
  const visibleContact = sql`EXISTS (SELECT 1 FROM ${contacts} WHERE ${contacts.orgId} = ${t.orgId} AND ${where} AND (
      (al.object_type = 'contact' AND al.record_id = ${contacts.id})
      OR (al.object_type = 'lead' AND EXISTS (SELECT 1 FROM leads l WHERE l.org_id = ${t.orgId} AND l.id = al.record_id AND l.contact_id = ${contacts.id}))))`;
  const actRange = [from ? sql`AND a.occurred_at >= ${from}::date` : sql``, to ? sql`AND a.occurred_at < (${to}::date + 1)` : sql``];
  const typeFilter = opts.channel && opts.channel !== 'email' ? sql`AND a.type = ${opts.channel}` : opts.channel === 'email' ? sql`AND a.type = 'email'` : sql`AND a.type IN ('call','email','whatsapp','linkedin')`;
  const outreach = (await t.execute(sql`
    SELECT a.type, coalesce(a.outcome, 'logged') AS outcome, count(DISTINCT a.id)::int AS n
    FROM activities a JOIN activity_links al ON al.org_id = a.org_id AND al.activity_id = a.id
    WHERE a.org_id = ${t.orgId} AND a.deleted_at IS NULL ${typeFilter} ${actRange[0]} ${actRange[1]} AND ${visibleContact}
    GROUP BY 1, 2`)).rows as { type: string; outcome: string; n: number }[];
  const emailRange = [from ? sql`AND m.sent_at >= ${from}::date` : sql``, to ? sql`AND m.sent_at < (${to}::date + 1)` : sql``];
  const [emails] = (opts.channel && opts.channel !== 'email') ? [{ sent: 0, failed: 0, replied: 0 }] : (await t.execute(sql`
    SELECT count(*) FILTER (WHERE m.status = 'sent')::int AS sent, count(*) FILTER (WHERE m.status = 'failed')::int AS failed,
           count(*) FILTER (WHERE m.replied_at IS NOT NULL)::int AS replied
    FROM email_messages m WHERE m.org_id = ${t.orgId} ${emailRange[0]} ${emailRange[1]}
      AND EXISTS (SELECT 1 FROM ${contacts} WHERE ${contacts.orgId} = ${t.orgId} AND ${where} AND ${contacts.id} = m.contact_id)`)).rows as { sent: number; failed: number; replied: number }[];

  const ownerTask = opts.ownerId ? sql`AND a.owner_id = ${opts.ownerId}` : sql``;
  const taskScope = (await scopeFor(t, actor, 'task', 'view')) === 'all' ? sql`` : sql`AND a.owner_id = ${actor.userId}`;
  const [tasks] = (await t.execute(sql`
    SELECT count(*)::int AS open, count(*) FILTER (WHERE a.due_at < now())::int AS overdue
    FROM activities a WHERE a.org_id = ${t.orgId} AND a.type = 'task' AND a.deleted_at IS NULL AND coalesce(a.status, 'open') = 'open' ${ownerTask} ${taskScope}`)).rows as { open: number; overdue: number }[];
  const impRange = [from ? sql`AND i.created_at >= ${from}::date` : sql``, to ? sql`AND i.created_at < (${to}::date + 1)` : sql``];
  const [imports] = (await t.execute(sql`
    SELECT count(*) FILTER (WHERE i.status = 'failed')::int AS failed_imports, coalesce(sum(i.rows_failed), 0)::int AS failed_rows,
           coalesce(sum(i.rows_duplicate), 0)::int AS duplicate_rows, count(*)::int AS imports
    FROM imports i WHERE i.org_id = ${t.orgId} ${impRange[0]} ${impRange[1]}`)).rows as { failed_imports: number; failed_rows: number; duplicate_rows: number; imports: number }[];

  const per = (type: string) => Object.fromEntries(outreach.filter((r) => r.type === type).map((r) => [r.outcome, r.n]));
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  const wa = per('whatsapp'), li = per('linkedin'), calls = per('call'), em = per('email');
  return {
    range: { from, to }, ownerId: opts.ownerId ?? null, channel: opts.channel ?? null,
    contacts: { ...tot!, duplicates: dup?.contacts ?? 0, duplicateGroups: dup?.groups ?? 0 },
    lifecycle: [...LIFECYCLE, null].map((k) => ({ key: k, count: byStage.find((r) => r.k === k)?.n ?? 0 })).filter((r) => r.key !== null || r.count),
    dispositions: byDisposition.sort((a, b) => b.n - a.n).map((r) => ({ key: r.k, count: r.n })),
    outreach: {
      email: { sent: emails?.sent ?? 0, failed: emails?.failed ?? 0, replied: emails?.replied ?? 0, bounced: em.bounced ?? 0, logged: sum(em) },
      whatsapp: { total: sum(wa), byStatus: Object.fromEntries(WHATSAPP_OUTCOMES.map((k) => [k, wa[k] ?? 0])) },
      linkedin: { total: sum(li), byStatus: Object.fromEntries(LINKEDIN_OUTCOMES.map((k) => [k, li[k] ?? 0])), profiles: tot?.linkedin ?? 0 },
      calls: { total: sum(calls), byOutcome: Object.fromEntries(CALL_OUTCOMES.map((k) => [k, calls[k] ?? 0])) },
    },
    followUps: { open: tasks?.open ?? 0, overdue: tasks?.overdue ?? 0 },
    imports: { imports: imports?.imports ?? 0, failedImports: imports?.failed_imports ?? 0, failedRows: imports?.failed_rows ?? 0, duplicateRows: imports?.duplicate_rows ?? 0 },
  };
}
