// Activity log: notes, calls and meetings logged against a record (contact, lead, deal, school branch or group).
// Stored in the baseline `activities` table (type note | call | meeting) with one activity_links row for the record.
// No migration: every column used here has been in 0000_baseline.sql from the start.
//
// Who can do what (kept simple for a small team):
// - See: anyone who can see the record sees everything logged on it.
// - Log: anyone who can see the record and whose role can add follow-ups (task create). Manager and Read Only cannot.
// - Change or delete: the person who logged it, or an admin.
import { and, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { forbidden, invalid, notFound, ownerWhere, scopeFor, type Actor } from './access';
import { newId } from './ids';
import { loadVisible, objectDef } from './records';
import { activities, activityLinks, associations, contacts, deals, leads, outboxEvents, users } from './schema';
import type { TenantDb } from './tenant';
import { writeAudit } from './users';

export const ACTIVITY_TYPES = ['note', 'call', 'meeting'] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];
/** What the timeline shows: the types people log by hand, plus emails Rev Hub sent or received (read-only). */
export const TIMELINE_TYPES = [...ACTIVITY_TYPES, 'email'] as const;
export type TimelineType = (typeof TIMELINE_TYPES)[number];
export const CALL_OUTCOMES = ['connected', 'no_answer', 'busy', 'left_voicemail', 'wrong_number', 'call_back_later'] as const;
export const ACTIVITY_RECORD_TYPES = ['contact', 'lead', 'deal', 'school_branch', 'school_group'] as const;
const MAX_MINUTES = 24 * 60;
const MAX_BODY = 20_000;

export interface ActivityInput {
  type?: string; subject?: string | null; body?: string | null; occurredAt?: string | null;
  direction?: string | null; outcome?: string | null; durationMinutes?: number | string | null; location?: string | null;
  objectType?: string; recordId?: string;
}

export interface EmailDetails { from: string | null; fromName: string | null; to: string | null; bounced: boolean; batchId: string | null }
export interface Activity {
  id: string; type: TimelineType; email?: EmailDetails; subject: string | null; body: string | null; occurredAt: Date | null;
  direction: string | null; outcome: string | null; durationMinutes: number | null; location: string | null;
  createdBy: string | null; createdByName: string | null; createdAt: Date; updatedAt: Date; edited: boolean;
  linkedFrom?: { objectType: string; recordId: string; title: string } | null;
  can: { edit: boolean; delete: boolean };
}

const isAdmin = async (t: TenantDb, actor: Actor) => (await scopeFor(t, actor, 'activity', 'manage')) !== 'none';
const canLog = async (t: TenantDb, actor: Actor) => (await scopeFor(t, actor, 'task', 'create')) !== 'none';

function recordType(v: unknown) {
  if (!ACTIVITY_RECORD_TYPES.includes(v as never)) throw invalid('Activities can be logged on contacts, leads, deals, school branches and school groups');
  return v as (typeof ACTIVITY_RECORD_TYPES)[number];
}

/** The record must exist and be visible to the actor; otherwise 404, so its existence is not revealed. */
async function visibleRecord(t: TenantDb, actor: Actor, objectType: unknown, recordId: unknown) {
  const key = recordType(objectType);
  await loadVisible(t, actor, objectDef(key), String(recordId ?? ''));
  return key;
}

function text(v: unknown, label: string, max: number): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (s.length > max) throw invalid(`${label} can be up to ${max.toLocaleString('en-IN')} characters`);
  return s || null;
}

/** Checks and normalises the input for one activity type. `creating` fills defaults; edits only touch sent fields. */
function checkInput(type: ActivityType, input: ActivityInput, creating: boolean, existingMeta: Record<string, unknown> = {}) {
  const set: Record<string, unknown> = {};
  const has = (k: keyof ActivityInput) => creating || input[k] !== undefined;
  if (has('subject')) set.subject = text(input.subject, 'The title', 500);
  if (has('body')) set.body = text(input.body, 'The note', MAX_BODY);
  if (has('occurredAt')) {
    if (input.occurredAt === null || input.occurredAt === undefined || input.occurredAt === '') {
      if (!creating) throw invalid('Say when it happened');
      set.occurredAt = new Date();
    } else {
      const d = new Date(String(input.occurredAt));
      if (Number.isNaN(d.getTime())) throw invalid('When it happened is not a valid date and time');
      // Meetings can be logged ahead of time; notes and calls are things that already happened (a few minutes' clock drift is fine).
      if (type !== 'meeting' && d.getTime() > Date.now() + 10 * 60_000) throw invalid(`A ${type} cannot be in the future`);
      if (d.getFullYear() < 2000 || d.getTime() > Date.now() + 366 * 86_400_000) throw invalid('When it happened is too far from today');
      set.occurredAt = d;
    }
  }
  if (type === 'call' || type === 'meeting') {
    if (has('durationMinutes')) {
      const raw = input.durationMinutes;
      if (raw === null || raw === undefined || raw === '') set.durationSeconds = null;
      else {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0 || n > MAX_MINUTES) throw invalid('Duration must be a whole number of minutes, up to 24 hours');
        set.durationSeconds = n * 60;
      }
    }
  }
  if (type === 'call') {
    if (has('direction')) {
      const d = input.direction ?? 'outbound';
      if (d !== 'inbound' && d !== 'outbound') throw invalid('A call is either outgoing or incoming');
      set.direction = d;
    }
    if (has('outcome')) {
      if (!CALL_OUTCOMES.includes(input.outcome as never)) throw invalid('Choose how the call went');
      set.outcome = input.outcome;
    }
  }
  let metadata: Record<string, unknown> | undefined;
  if (type === 'meeting' && has('location')) metadata = { ...existingMeta, location: text(input.location, 'The place or link', 500) };

  // What each type needs once the change is applied.
  if (type === 'note' && (creating || 'body' in set) && !set.body) throw invalid('Write the note');
  if (type === 'meeting' && (creating || 'subject' in set) && !set.subject) throw invalid('Give the meeting a title');
  return { set, metadata };
}

function toActivity(a: typeof activities.$inferSelect, names: Map<string, string>, can: { edit: boolean; delete: boolean }): Activity {
  const m = (a.metadata ?? {}) as Record<string, unknown>;
  const email: EmailDetails | undefined = a.type === 'email'
    ? { from: (m.from as string) ?? null, fromName: (m.fromName as string) ?? null, to: (m.to as string) ?? null, bounced: a.outcome === 'bounced', batchId: (m.batchId as string) ?? null }
    : undefined;
  return {
    id: a.id, type: a.type as TimelineType, ...(email ? { email } : {}), subject: a.subject, body: a.body, occurredAt: a.occurredAt,
    direction: a.direction, outcome: a.outcome, durationMinutes: a.durationSeconds === null ? null : Math.round(a.durationSeconds / 60),
    location: (m.location as string) ?? null, createdBy: a.createdBy, createdByName: a.createdBy ? names.get(a.createdBy) ?? null : null,
    createdAt: a.createdAt, updatedAt: a.updatedAt, edited: a.updatedAt.getTime() - a.createdAt.getTime() > 1000, can,
  };
}

/** Notes, calls and meetings on one record, newest first. 404 when the actor cannot see the record. */
export async function listActivities(t: TenantDb, actor: Actor, opts: { objectType?: string; recordId?: string; type?: string; limit?: number; includeLinked?: boolean }) {
  const key = await visibleRecord(t, actor, opts.objectType, opts.recordId);
  const recordId = String(opts.recordId);
  const targets: { objectType: string; recordId: string; label?: string }[] = [{ objectType: key, recordId }];
  if (opts.includeLinked && key === 'contact') {
    const [leadScope, dealScope] = await Promise.all([
      scopeFor(t, actor, 'lead', 'view'),
      scopeFor(t, actor, 'deal', 'view'),
    ]);
    const [contactLeads, dealAssocs] = await Promise.all([
      leadScope === 'none' ? [] : t.select(leads, and(eq(leads.contactId, recordId), isNull(leads.deletedAt), await ownerWhere(t, actor, leadScope, leads.ownerId)) as SQL),
      t.select(associations, and(eq(associations.fromType, 'deal'), eq(associations.toType, 'contact'), eq(associations.toId, recordId), isNull(associations.deletedAt)) as SQL),
    ]);
    for (const l of contactLeads) targets.push({ objectType: 'lead', recordId: l.id, label: l.title });
    const dealIds = dealAssocs.map((a) => a.fromId);
    if (dealIds.length) {
      const ds = dealScope === 'none' ? [] : await t.select(deals, and(inArray(deals.id, dealIds), isNull(deals.deletedAt), await ownerWhere(t, actor, dealScope, deals.ownerId)) as SQL);
      for (const d of ds) targets.push({ objectType: 'deal', recordId: d.id, label: d.name });
    }
  }
  const linkRows = await Promise.all(targets.map((tg) => t.select(activityLinks, and(eq(activityLinks.objectType, tg.objectType), eq(activityLinks.recordId, tg.recordId)) as SQL)));
  const originByActId = new Map<string, { objectType: string; recordId: string; title: string }>();
  const directIds = new Set<string>();
  linkRows.forEach((list, idx) => {
    const tg = targets[idx];
    for (const l of list) {
      if (idx === 0) directIds.add(l.activityId);
      else if (!originByActId.has(l.activityId) && tg.label) originByActId.set(l.activityId, { objectType: tg.objectType, recordId: tg.recordId, title: tg.label });
    }
  });
  const allActivityIds = [...new Set(linkRows.flat().map((l) => l.activityId))];
  if (!allActivityIds.length) return [];
  const types = opts.type && TIMELINE_TYPES.includes(opts.type as never) ? [opts.type as TimelineType] : [...TIMELINE_TYPES];
  const limit = Math.min(Math.max(Number(opts.limit) || 200, 1), 500);
  const rows = await t.select(activities, and(inArray(activities.id, allActivityIds), inArray(activities.type, types), isNull(activities.deletedAt)) as SQL)
    .orderBy(desc(activities.occurredAt), desc(activities.createdAt)).limit(limit);
  const authorIds = [...new Set(rows.map((r) => r.createdBy).filter((v): v is string => !!v))];
  const names = new Map((authorIds.length ? await t.select(users, inArray(users.id, authorIds)) : []).map((u) => [u.id, u.name]));
  const admin = await isAdmin(t, actor);
  const logger = await canLog(t, actor);
  return rows.map((r) => {
    const linkedFrom = directIds.has(r.id) ? null : (originByActId.get(r.id) ?? null);
    // Emails are a record of what was sent and received, so nobody edits them; an admin can remove one.
    if (r.type === 'email') return { ...toActivity(r, names, { edit: false, delete: admin }), ...(linkedFrom ? { linkedFrom } : {}) };
    const mine = admin || (logger && r.createdBy === actor.userId);
    return { ...toActivity(r, names, { edit: mine, delete: mine }), ...(linkedFrom ? { linkedFrom } : {}) };
  });
}

export async function createActivity(t: TenantDb, actor: Actor, input: ActivityInput) {
  if (!ACTIVITY_TYPES.includes(input?.type as never)) throw invalid('Choose a note, a call or a meeting');
  const type = input.type as ActivityType;
  const key = await visibleRecord(t, actor, input.objectType, input.recordId);
  if (!(await canLog(t, actor))) throw forbidden('Your role cannot log activities');
  const { set, metadata } = checkInput(type, input, true);
  const id = newId();
  const occurredAt = (set.occurredAt as Date | undefined) ?? new Date();
  await t.transaction(async (tx) => {
    await tx.insert(activities, { id, type, ...set, metadata: metadata ?? null, ownerId: actor.userId, createdBy: actor.userId });
    await tx.insert(activityLinks, { activityId: id, objectType: key, recordId: String(input.recordId) });
    // Keep contacts.lastActivityAt up to date (monotonic so out-of-order backdated entries never move it backward).
    const touchIds: string[] = [];
    if (key === 'contact') touchIds.push(String(input.recordId));
    else if (key === 'lead') {
      const [l] = await tx.select(leads, eq(leads.id, String(input.recordId))).limit(1);
      if (l?.contactId) touchIds.push(l.contactId);
    } else if (key === 'deal') {
      const ds = await tx.select(associations, and(eq(associations.fromType, 'deal'), eq(associations.fromId, String(input.recordId)), eq(associations.toType, 'contact'), isNull(associations.deletedAt)) as SQL);
      for (const a of ds) touchIds.push(a.toId);
    }
    if (touchIds.length) {
      await tx.update(contacts, { lastActivityAt: sql`greatest(coalesce(${contacts.lastActivityAt}, ${occurredAt}), ${occurredAt})` }, inArray(contacts.id, [...new Set(touchIds)]));
    }
    await tx.insert(outboxEvents, {
      type: 'activity.logged',
      objectType: key,
      recordId: String(input.recordId),
      payload: {
        activityId: id,
        activityType: type,
        direction: (set.direction as string | undefined) ?? null,
        outcome: (set.outcome as string | undefined) ?? null,
        subject: (set.subject as string | undefined) ?? null,
        occurredAt: occurredAt.toISOString(),
        actorId: actor.userId,
      },
    });
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: `${type}.create`, objectType: 'activity', recordId: id, details: { on: key, recordId: input.recordId } });
  });
  return id;
}

/** The activity if the actor can see its record; 403 unless they logged it or are an admin. */
async function loadOwn(t: TenantDb, actor: Actor, id: string, action: 'edit' | 'delete') {
  const [a] = await t.select(activities, and(eq(activities.id, id), inArray(activities.type, [...TIMELINE_TYPES]), isNull(activities.deletedAt)) as SQL).limit(1);
  if (!a) throw notFound('Activity not found');
  if (a.type === 'email' && action === 'edit') throw forbidden('A logged email cannot be changed');
  const links = await t.select(activityLinks, eq(activityLinks.activityId, id));
  // Seeing at least one linked record is what lets you see the activity at all.
  let seen = false;
  for (const l of links) {
    if (!ACTIVITY_RECORD_TYPES.includes(l.objectType as never)) continue;
    try { await loadVisible(t, actor, objectDef(l.objectType), l.recordId); seen = true; break; } catch { /* not visible */ }
  }
  if (!seen) throw notFound('Activity not found');
  if (a.type === 'email' && !(await isAdmin(t, actor))) throw forbidden('Only an admin can remove a logged email');
  if (!(await isAdmin(t, actor)) && !(a.createdBy === actor.userId && (await canLog(t, actor)))) {
    throw forbidden(`Only the person who logged this, or an admin, can ${action} it`);
  }
  return a;
}

export async function updateActivity(t: TenantDb, actor: Actor, id: string, input: ActivityInput) {
  const a = await loadOwn(t, actor, id, 'edit');
  if (input?.type !== undefined && input.type !== a.type) throw invalid('The type of an activity cannot be changed; delete it and log it again');
  const { set, metadata } = checkInput(a.type as ActivityType, input ?? {}, false, (a.metadata ?? {}) as Record<string, unknown>);
  const fields = [...Object.keys(set), ...(metadata ? ['location'] : [])];
  if (!fields.length) return;
  await t.update(activities, { ...set, ...(metadata ? { metadata } : {}), updatedAt: new Date() }, eq(activities.id, id));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: `${a.type}.update`, objectType: 'activity', recordId: id, details: { fields } });
}

export async function deleteActivity(t: TenantDb, actor: Actor, id: string) {
  const a = await loadOwn(t, actor, id, 'delete');
  await t.update(activities, { deletedAt: new Date() }, eq(activities.id, id));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: `${a.type}.delete`, objectType: 'activity', recordId: id });
}
