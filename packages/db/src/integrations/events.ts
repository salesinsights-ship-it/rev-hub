// The CRM's event log. Each record change writes its events in the same transaction as the change, so an
// event exists exactly when the change was saved. Integrations (and later the automation builder) read
// these events; nothing here calls an outside system.
import { and, asc, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { invalid } from '../access';
import type { Db } from '../client';
import { col, cols, objectDef, objectFieldsFor, OBJECT_KEYS, publicRow, refsFor, type ChangeSource, type Row } from '../records';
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

const NAME_FIELDS: { path: string; label: string; for: string[] | null }[] = [
  { path: 'names.owner', label: 'Owner name', for: null },
  { path: 'names.previousOwner', label: 'Previous owner name', for: null },
  { path: 'names.stage', label: 'Stage name', for: ['deal'] },
  { path: 'names.previousStage', label: 'Previous stage name', for: ['deal'] },
  { path: 'names.pipeline', label: 'Pipeline name', for: ['deal'] },
  { path: 'names.branch', label: 'School branch name', for: ['contact', 'lead'] },
  { path: 'names.group', label: 'School group name', for: ['school_branch'] },
  { path: 'names.contact', label: 'Contact name', for: ['lead'] },
  { path: 'names.product', label: 'Product name', for: ['lead'] },
];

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
    ...NAME_FIELDS.filter((n) => !n.for || n.for.includes(objectType)).map(({ path, label }) => ({ path, label, type: 'text' })),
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

// ---------------------------------------------------------------- variables for one event

/**
 * The variables an event offers to templates and conditions:
 * event.*, record.*, changes.<field>.from/to, and names.* (owner, stage, pipeline, branch, group, contact, product)
 * so a webhook can send "Closed Won" instead of a stage id.
 */
export async function eventContext(t: TenantDb, e: { id: number | string; type: string; createdAt: Date | string; payload: Record<string, unknown> }) {
  const record = (e.payload.record ?? {}) as Row;
  const changes = (e.payload.changes ?? {}) as Record<string, { from: unknown; to: unknown }>;
  const refs = await refsFor(t, [record, ...(changes.stageId ? [{ stageId: changes.stageId.from }] : []), ...(changes.ownerId ? [{ ownerId: changes.ownerId.from }] : [])]);
  const name = (map: Record<string, string>, id: unknown) => (typeof id === 'string' ? map[id] ?? null : null);
  const stageMap = refs.stage as Record<string, string>;
  return {
    event: { id: Number(e.id), type: e.type, occurredAt: new Date(e.createdAt).toISOString(), source: e.payload.source ?? null },
    record,
    changes,
    names: {
      owner: name(refs.users, record.ownerId),
      previousOwner: changes.ownerId ? name(refs.users, changes.ownerId.from) : null,
      stage: name(stageMap, record.stageId),
      previousStage: changes.stageId ? name(stageMap, changes.stageId.from) : null,
      pipeline: name(refs.pipeline, record.pipelineId),
      branch: name(refs.school_branch, record.branchId ?? record.primaryBranchId),
      group: name(refs.school_group, record.schoolGroupId),
      contact: name(refs.contact, record.contactId),
      product: name(refs.product, record.productId),
    },
  };
}

/**
 * An example event for tests and previews: built from this org's most recently changed record of that type, or,
 * when there is none, from clearly labelled test values ("Test First name").
 */
export async function sampleEvent(t: TenantDb, type: string) {
  if (!isKnownEvent(type)) throw invalid('Unknown event');
  const objectType = type.split('.')[0];
  const def = objectDef(objectType);
  const c = cols(def.table);
  const [row] = (await t.select(def.table, isNull(c.deletedAt)).orderBy(desc(col(def.table, 'updatedAt'))).limit(1)) as Row[];
  let record: Row;
  let isTestData = false;
  if (row) record = snapshot(row);
  else {
    isTestData = true;
    record = { id: '00000000-0000-0000-0000-000000000000' };
    for (const f of await objectFieldsFor(t, objectType)) {
      const ft = String(f.type);
      const opts = Array.isArray(f.values) ? (f.values as string[]) : [];
      const v = ['number', 'int', 'money'].includes(ft) ? 1000 : ft === 'checkbox' ? true : ft === 'date' ? '2026-01-01' : ft === 'email' ? 'test@example.com'
        : ft === 'multi_select' ? opts.slice(0, 1) : ['enum', 'dropdown'].includes(ft) && opts.length ? opts[0] : `Test ${f.label}`;
      if (f.name.startsWith('props.')) record.props = { ...((record.props ?? {}) as Row), [f.name.slice(6)]: v };
      else if (ft !== 'ref' && ft !== 'user') record[f.name] = v;
    }
  }
  const changes: Record<string, { from: unknown; to: unknown }> | null = type.endsWith('.stage_changed') ? { stageId: { from: null, to: record.stageId ?? null } }
    : type.endsWith('.status_changed') ? { status: { from: 'new', to: record.status ?? null } }
    : type.endsWith('.owner_changed') ? { ownerId: { from: null, to: record.ownerId ?? null } }
    : type.endsWith('.updated') ? { updatedAt: { from: null, to: record.updatedAt ?? null } } : null;
  return { event: { id: 0, type, createdAt: new Date().toISOString(), payload: { record, changes, source: 'test' } }, isTestData };
}
