// The CRM's event log. Each record change writes its events in the same transaction as the change, so an
// event exists exactly when the change was saved. Integrations (and later the automation builder) read
// these events; nothing here calls an outside system.
import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { objectFieldsFor, OBJECT_KEYS, publicRow, type ChangeSource, type Row } from '../records';
import { outboxEvents } from '../schema';
import type { TenantDb } from '../tenant';

/** Where a change came from. 'bulk' is a bulk edit; the rest match property history. */
export type EventSource = ChangeSource | 'bulk';

export interface CrmEvent {
  type: string;            // e.g. contact.created, deal.stage_changed
  objectType: string;
  recordId: string;
  record: Row;             // the record after the change (deleted records: as they were)
  changes?: Record<string, { from: unknown; to: unknown }>;
  source: EventSource;
  actorId?: string | null;
}

export interface EventInfo { type: string; label: string; objectType: string; description: string }

const ACTIONS: { action: string; label: string; description: string }[] = [
  { action: 'created', label: 'created', description: 'A new record is saved.' },
  { action: 'updated', label: 'updated', description: 'Any field changes, including custom fields. Add a condition to react to one field.' },
  { action: 'deleted', label: 'deleted', description: 'The record is moved to the recycle bin.' },
  { action: 'restored', label: 'restored', description: 'The record is brought back from the recycle bin.' },
  { action: 'owner_changed', label: 'assigned to a new owner', description: 'The record owner changes.' },
];
const OBJECT_LABEL: Record<string, string> = { school_group: 'School group', school_branch: 'School branch', contact: 'Contact', lead: 'Lead', deal: 'Deal' };
const SPECIAL: EventInfo[] = [
  { type: 'deal.stage_changed', label: 'Deal stage changed', objectType: 'deal', description: 'A deal moves to another stage.' },
  { type: 'lead.status_changed', label: 'Lead status changed', objectType: 'lead', description: 'A lead status changes (for example to Qualified).' },
  { type: 'lead.converted', label: 'Lead converted to a deal', objectType: 'lead', description: 'A lead is qualified and a deal is created from it.' },
];

/** Every event the CRM can really detect. Integrations offer only these. */
export function eventCatalogue(): EventInfo[] {
  const out: EventInfo[] = [];
  for (const key of OBJECT_KEYS) {
    for (const a of ACTIONS) out.push({ type: `${key}.${a.action}`, label: `${OBJECT_LABEL[key]} ${a.label}`, objectType: key, description: a.description });
  }
  return [...out, ...SPECIAL];
}
let known: Set<string> | null = null;
export const isKnownEvent = (type: string) => (known ??= new Set(eventCatalogue().map((e) => e.type))).has(type);

/** The fields an event carries, for mapping screens: the event's own, the record's, and this org's custom fields. */
export async function eventFields(t: TenantDb, type: string) {
  const objectType = type.split('.')[0];
  const fields = (await objectFieldsFor(t, objectType)).map((f) => ({ path: `record.${f.name}`, label: f.label, type: String(f.type) }));
  return [
    { path: 'event.id', label: 'Event ID', type: 'number' },
    { path: 'event.type', label: 'Event type', type: 'text' },
    { path: 'event.occurredAt', label: 'When it happened', type: 'datetime' },
    { path: 'event.source', label: 'Where the change came from', type: 'text' },
    { path: 'record.id', label: 'Record ID', type: 'text' },
    ...fields,
  ];
}

const plain = (v: unknown) => (v instanceof Date ? v.toISOString() : v === undefined ? null : v);
const snapshot = (r: Row): Row => Object.fromEntries(Object.entries(publicRow(r)).map(([k, v]) => [k, plain(v)]));

/** Works out which events one change produces. `before` is null for a new record. */
export function eventsForChange(objectType: string, kind: 'created' | 'updated' | 'deleted' | 'restored', before: Row | null, after: Row, source: EventSource, actorId?: string | null): CrmEvent[] {
  const base = { objectType, recordId: String(after.id ?? before?.id), record: snapshot(after), source, actorId: actorId ?? null };
  if (kind !== 'updated') return [{ ...base, type: `${objectType}.${kind}` }];
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of Object.keys(after)) {
    if (['orgId', 'updatedAt', 'updatedBy', 'createdAt', 'createdBy', 'props'].includes(k)) continue;
    const from = plain(before?.[k]);
    const to = plain(after[k]);
    if (JSON.stringify(from ?? null) !== JSON.stringify(to ?? null)) changes[k] = { from, to };
  }
  // Custom fields are reported one by one as "props.<key>", the same names the rest of the CRM uses.
  const bp = (before?.props ?? {}) as Row;
  const ap = (after.props ?? {}) as Row;
  for (const k of new Set([...Object.keys(bp), ...Object.keys(ap)])) {
    if (JSON.stringify(bp[k] ?? null) !== JSON.stringify(ap[k] ?? null)) changes[`props.${k}`] = { from: bp[k] ?? null, to: ap[k] ?? null };
  }
  if (Object.keys(changes).length === 0) return [];
  const out: CrmEvent[] = [{ ...base, type: `${objectType}.updated`, changes }];
  if (changes.ownerId) out.push({ ...base, type: `${objectType}.owner_changed`, changes: { ownerId: changes.ownerId } });
  if (objectType === 'deal' && changes.stageId) out.push({ ...base, type: 'deal.stage_changed', changes: { stageId: changes.stageId, ...(changes.pipelineId ? { pipelineId: changes.pipelineId } : {}) } });
  if (objectType === 'lead' && changes.status) out.push({ ...base, type: 'lead.status_changed', changes: { status: changes.status } });
  return out;
}

/** Writes events inside the caller's transaction. */
export async function recordEvents(t: TenantDb, events: CrmEvent[]) {
  for (let i = 0; i < events.length; i += 1000) {
    await t.insert(outboxEvents, events.slice(i, i + 1000).map((e) => ({
      type: e.type, objectType: e.objectType, recordId: e.recordId,
      payload: { record: e.record, changes: e.changes ?? null, source: e.source, actorId: e.actorId ?? null },
    })));
  }
}

// ---------------------------------------------------------------- system level (all orgs), used by the job runner

export interface StoredEvent { id: number; orgId: string; type: string; objectType: string | null; recordId: string | null; payload: Record<string, unknown>; createdAt: Date }

/**
 * Takes up to `limit` unprocessed events (oldest first), hands them to `fn` and marks them processed, all in one
 * transaction. Two runners never take the same event (SKIP LOCKED). If fn throws, nothing is marked.
 */
export async function takeEvents(db: Db, limit: number, fn: (events: StoredEvent[], tx: Db) => Promise<void>): Promise<number> {
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(outboxEvents).where(isNull(outboxEvents.processedAt)).orderBy(asc(outboxEvents.id)).limit(limit).for('update', { skipLocked: true });
    if (rows.length === 0) return 0;
    await fn(rows as StoredEvent[], tx as unknown as Db);
    await tx.update(outboxEvents).set({ processedAt: new Date() }).where(inArray(outboxEvents.id, rows.map((r) => r.id)));
    return rows.length;
  });
}

export async function hasPendingEvents(db: Db): Promise<boolean> {
  const r = await db.select({ id: outboxEvents.id }).from(outboxEvents).where(isNull(outboxEvents.processedAt)).limit(1);
  return r.length > 0;
}

/** Removes processed events older than `days`. */
export async function pruneEvents(db: Db, days = 30) {
  await db.delete(outboxEvents).where(and(lt(outboxEvents.createdAt, sql`now() - make_interval(days => ${days})`), sql`${outboxEvents.processedAt} is not null`));
}

/** One event of this org (for replays). */
export async function getEvent(t: TenantDb, id: number) {
  const [e] = await t.select(outboxEvents, eq(outboxEvents.id, id)).limit(1);
  return e ?? null;
}
