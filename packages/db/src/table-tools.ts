// Record table tools (FR-RC-2, FR-RC-3): saved views, bulk edit and delete, and CSV export.
import { and, asc, eq, gt, inArray, or, type SQL } from 'drizzle-orm';
import { conflict, forbidden, invalid, notFound, requireScope, scopeFor, teamMateIds, type Actor } from './access';
import { csvLine } from './csv';
import { customFields, customText, isCustomName, propsMerge, CUSTOM_PREFIX } from './custom-fields';
import { validateFilterGroup } from './filters';
import { newId } from './ids';
import { clean, col, cols, listWhere, normalise, objectDef, recountBranches, refsFor, type ListOptions, type Row } from './records';
import { deals, exportsLog, objectTypes, pipelineStages, propertyHistory, savedViews, teamMembers, userTablePreferences } from './schema';
import type { TenantDb } from './tenant';
import { writeAudit } from './users';
import { eventsForChange, recordEvents } from './integrations/events';
import { syncLeadContactLifecycle } from './lifecycle';

async function objectTypeId(t: TenantDb, key: string) {
  const [o] = await t.select(objectTypes, eq(objectTypes.key, key)).limit(1);
  if (!o) throw notFound('Unknown record type');
  return o.id;
}

// ---------------------------------------------------------------- saved views

export interface ViewInput {
  name?: string;
  visibility?: 'private' | 'team' | 'everyone';
  teamId?: string | null;
  filter?: Record<string, unknown>;
  sort?: { key: string; dir: 'asc' | 'desc' } | null;
  columns?: string[];
  isDefault?: boolean;
}

/** Views the actor can use on this record type: their own, their team's, and everyone's. */
export async function listViews(t: TenantDb, actor: Actor, key: string) {
  const def = objectDef(key);
  const ot = await objectTypeId(t, def.key);
  const myTeams = (await t.select(teamMembers, eq(teamMembers.userId, actor.userId))).map((m) => m.teamId);
  const rows = await t.select(savedViews, and(eq(savedViews.objectTypeId, ot), or(
    eq(savedViews.ownerId, actor.userId), eq(savedViews.visibility, 'everyone'),
    myTeams.length ? and(eq(savedViews.visibility, 'team'), inArray(savedViews.teamId, myTeams)) : undefined,
  )) as SQL).orderBy(asc(savedViews.name));
  return rows.map((v) => ({
    id: v.id, name: v.name, visibility: v.visibility, teamId: v.teamId, filter: v.filter ?? {},
    sort: v.sort, columns: v.viewColumns, isDefault: v.isDefault, mine: v.ownerId === actor.userId,
  }));
}

async function checkView(t: TenantDb, actor: Actor, def: ReturnType<typeof objectDef>, input: ViewInput, creating: boolean) {
  const out: Record<string, unknown> = {};
  if (creating || input.name !== undefined) {
    const name = String(input.name ?? '').trim();
    if (!name || name.length > 160) throw invalid('Give the view a name');
    out.name = name;
  }
  if (input.visibility !== undefined) {
    if (!['private', 'team', 'everyone'].includes(input.visibility)) throw invalid('Visibility must be private, team or everyone');
    if (input.visibility !== 'private' && (await scopeFor(t, actor, 'saved_view', 'create')) !== 'all') throw forbidden('Your role can only keep views private');
    out.visibility = input.visibility;
    if (input.visibility === 'team') {
      const teams = (await t.select(teamMembers, eq(teamMembers.userId, actor.userId))).map((m) => m.teamId);
      const teamId = input.teamId ?? teams[0];
      if (!teamId || !teams.includes(teamId)) throw invalid('You can only share a view with a team you are in');
      out.teamId = teamId;
    } else out.teamId = null;
  }
  if (input.filter !== undefined) {
    const f = input.filter ?? {};
    if (typeof f !== 'object' || Array.isArray(f)) throw invalid('Filter must be an object');
    const custom = new Set((await customFields(t, def.key)).map((x) => x.name));
    const cleaned: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(f)) {
      if (k === '__advanced') {
        if (val) cleaned.__advanced = await validateFilterGroup(t, def.key, val);
        continue;
      }
      if (k !== 'q' && !def.filters.includes(k) && !custom.has(k)) throw invalid(`Cannot filter on "${k}"`);
      if (val !== undefined && val !== null && val !== '') cleaned[k] = String(val);
    }
    out.filter = cleaned;
  }
  if (input.sort !== undefined) {
    const customSort = !!input.sort && isCustomName(input.sort.key) && (await customFields(t, def.key)).some((x) => x.name === input.sort!.key);
    if (input.sort && !(def.fields[input.sort.key] || ['createdAt', 'updatedAt'].includes(input.sort.key) || customSort)) throw invalid('Cannot sort on that column');
    out.sort = input.sort ? { key: input.sort.key, dir: input.sort.dir === 'desc' ? 'desc' : 'asc' } : null;
  }
  if (input.columns !== undefined) {
    if (!Array.isArray(input.columns)) throw invalid('Columns must be a list');
    out.viewColumns = input.columns.map(String).slice(0, 40);
  }
  if (input.isDefault !== undefined) {
    out.isDefault = Boolean(input.isDefault);
  }
  return out;
}

export async function createView(t: TenantDb, actor: Actor, key: string, input: ViewInput) {
  const def = objectDef(key);
  await requireScope(t, actor, def.key, 'view');
  const ot = await objectTypeId(t, def.key);
  const data = await checkView(t, actor, def, { visibility: 'private', columns: [], filter: {}, ...input }, true);
  const id = newId();
  await t.transaction(async (tx) => {
    if (data.isDefault) {
      await tx.update(savedViews, { isDefault: false, updatedAt: new Date() }, and(eq(savedViews.objectTypeId, ot), eq(savedViews.ownerId, actor.userId)) as SQL);
    }
    await tx.insert(savedViews, { id, objectTypeId: ot, ownerId: actor.userId, ...data });
  });
  return id;
}

async function ownView(t: TenantDb, actor: Actor, id: string) {
  const [v] = await t.select(savedViews, eq(savedViews.id, id)).limit(1);
  if (!v) throw notFound('View not found');
  const admin = (await scopeFor(t, actor, 'saved_view', 'manage')) !== 'none';
  if (v.ownerId !== actor.userId && !admin) throw forbidden('Only the person who made this view can change it');
  return v;
}

export async function updateView(t: TenantDb, actor: Actor, id: string, input: ViewInput) {
  const v = await ownView(t, actor, id);
  const [ot] = await t.select(objectTypes, eq(objectTypes.id, v.objectTypeId)).limit(1);
  const data = await checkView(t, actor, objectDef(ot.key), input, false);
  if (Object.keys(data).length) {
    await t.transaction(async (tx) => {
      if (data.isDefault && v.ownerId) {
        await tx.update(savedViews, { isDefault: false, updatedAt: new Date() }, and(eq(savedViews.objectTypeId, v.objectTypeId), eq(savedViews.ownerId, v.ownerId)) as SQL);
      }
      await tx.update(savedViews, { ...data, updatedAt: new Date() }, eq(savedViews.id, id));
    });
  }
}

export async function duplicateView(t: TenantDb, actor: Actor, id: string) {
  const [v] = await t.select(savedViews, eq(savedViews.id, id)).limit(1);
  if (!v) throw notFound('View not found');
  const myTeams = (await t.select(teamMembers, eq(teamMembers.userId, actor.userId))).map((m) => m.teamId);
  const visible = v.ownerId === actor.userId || v.visibility === 'everyone' || (v.visibility === 'team' && v.teamId && myTeams.includes(v.teamId));
  if (!visible) throw forbidden('You cannot duplicate a private view belonging to someone else');
  const copyId = newId();
  const copyName = `${v.name} (copy)`.slice(0, 160);
  await t.insert(savedViews, {
    id: copyId,
    objectTypeId: v.objectTypeId,
    ownerId: actor.userId,
    visibility: 'private',
    teamId: null,
    name: copyName,
    viewColumns: v.viewColumns ?? [],
    filter: v.filter ?? {},
    sort: v.sort ?? null,
    isDefault: false,
  });
  return copyId;
}

export async function setDefaultView(t: TenantDb, actor: Actor, id: string, isDefault = true) {
  await updateView(t, actor, id, { isDefault });
}

export async function deleteView(t: TenantDb, actor: Actor, id: string) {
  await ownView(t, actor, id);
  await t.delete(savedViews, eq(savedViews.id, id));
}

// ---------------------------------------------------------------- bulk actions

const NOT_IN_BULK = new Set(['pipelineId', 'stageId', 'originalSource', 'originalSourceDetail', 'email']);
const BULK_LIMIT = 10_000;

export interface BulkInput extends ListOptions { ids?: string[]; action: 'update' | 'delete'; changes?: Row }

/** Changes or deletes the selected rows, or every row matching the table's filters (up to 10,000). */
export async function bulkAction(t: TenantDb, actor: Actor, key: string, input: BulkInput) {
  const def = objectDef(key);
  const c = cols(def.table);
  if (input.action !== 'update' && input.action !== 'delete') throw invalid('Choose update or delete');
  const where = await listWhere(t, actor, def, { ...input, deleted: false }, input.action === 'delete' ? 'delete' : 'bulk_edit');
  const total = await t.count(def.table, where);
  if (total > BULK_LIMIT) throw conflict(`That is ${total.toLocaleString('en-IN')} records; narrow the filter to ${BULK_LIMIT.toLocaleString('en-IN')} or fewer`);
  const rows = (await t.select(def.table, where)) as Row[];
  if (rows.length === 0) return { affected: 0 };
  const ids = rows.map((r) => r.id as string);
  const now = new Date();
  if (input.action === 'delete') {
    await t.transaction(async (tx) => {
      for (let i = 0; i < ids.length; i += 1000) await tx.update(def.table, { deletedAt: now, updatedBy: actor.userId }, inArray(c.id, ids.slice(i, i + 1000)));
      if (def.key === 'school_branch') await recountBranches(tx, rows.map((r) => r.schoolGroupId as string).filter(Boolean));
      await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'bulk.delete', objectType: def.key, details: { count: ids.length } });
      await recordEvents(tx, rows.flatMap((r) => eventsForChange(def.key, 'deleted', r, { ...r, deletedAt: now, updatedBy: actor.userId }, 'bulk', actor.userId)));
    });
    return { affected: ids.length };
  }
  const changes = input.changes ?? {};
  const keys = Object.keys(changes);
  if (keys.length === 0) throw invalid('Choose what to change');
  for (const k of keys) if (NOT_IN_BULK.has(k) || k === 'props') throw invalid(`"${def.fields[k]?.label ?? k}" cannot be changed in bulk`);
  const { props: propsPatch, ...data } = await clean(t, def, changes) as Row & { props?: Row };
  for (const [k, f] of Object.entries(def.fields)) if (k in data && f.required && data[k] === null) throw invalid(`${f.label} is required`);
  const propKeys = Object.keys(propsPatch ?? {});
  if ('ownerId' in data) {
    const scope = await scopeFor(t, actor, def.key, 'bulk_edit');
    const allowed = scope === 'all' || (data.ownerId && (scope === 'own' ? data.ownerId === actor.userId : (await teamMateIds(t, actor.userId)).includes(data.ownerId as string)));
    if (!allowed) throw forbidden('You cannot give these records to that owner');
  }
  if (def.key === 'lead' && data.status === 'disqualified' && !data.disqualifyReason) throw invalid('Give a reason for disqualifying these leads');
  if (def.key === 'contact' && typeof data.leadStatus === 'string' && /^disqualified$/i.test(data.leadStatus.trim())) {
    data.leadStatus = 'Disqualified';
    if (!data.disqualifyReason) throw invalid('Give a reason for disqualifying these contacts');
  }
  // The same record rules as the single-record form (audit findings AUD-D2, AUD-D3).
  if (def.key === 'lead' && 'status' in data && data.status !== 'qualified') {
    const n = rows.filter((r) => r.convertedDealId).length;
    if (n) throw conflict(`${n} of these leads ${n === 1 ? 'was' : 'were'} converted to a deal and stay${n === 1 ? 's' : ''} qualified. Leave ${n === 1 ? 'it' : 'them'} out of the selection.`);
  }
  if (def.key === 'lead' && data.status === 'disqualified') {
    data.disqualifiedBy = actor.userId;
    data.disqualifiedAt = now;
  } else if (def.key === 'lead' && 'status' in data && data.status !== 'disqualified') {
    data.disqualifiedBy = null;
    data.disqualifiedAt = null;
  }
  if (def.key === 'contact' && data.leadStatus === 'Disqualified') {
    data.disqualifiedBy = actor.userId;
    data.disqualifiedAt = now;
  } else if (def.key === 'contact' && 'leadStatus' in data && data.leadStatus !== 'Disqualified') {
    data.disqualifiedBy = null;
    data.disqualifiedAt = null;
  }
  if (def.key === 'deal' && ['amount', 'closeDate', 'lostReason'].some((k) => k in data && data[k] === null)) {
    const stageIds = [...new Set(rows.map((r) => r.stageId as string))];
    const stages = stageIds.length ? await t.select(pipelineStages, inArray(pipelineStages.id, stageIds)) : [];
    const state = new Map(stages.map((st) => [st.id, st.state]));
    const won = rows.filter((r) => state.get(r.stageId as string) === 'won').length;
    const lost = rows.filter((r) => state.get(r.stageId as string) === 'lost').length;
    if (won && (('amount' in data && data.amount === null) || ('closeDate' in data && data.closeDate === null))) throw invalid(`${won} of these deals ${won === 1 ? 'is' : 'are'} Closed won, which needs an amount and a close date`);
    if (lost && 'lostReason' in data && data.lostReason === null) throw invalid(`${lost} of these deals ${lost === 1 ? 'is' : 'are'} Closed lost, which needs a lost reason`);
  }
  await t.transaction(async (tx) => {
    for (let i = 0; i < ids.length; i += 1000) {
      try {
        await tx.update(def.table, { ...data, ...(propKeys.length ? { props: propsMerge(def.table, propsPatch!) } : {}), updatedBy: actor.userId, updatedAt: now }, inArray(c.id, ids.slice(i, i + 1000)));
      } catch {
        throw invalid('The change could not be saved because one or more values do not match the column rules.');
      }
    }
    const history = rows.flatMap((r) => [
      ...Object.keys(data).filter((k) => JSON.stringify(normalise(r[k])) !== JSON.stringify(data[k] ?? null)).map((k) => ({
        objectType: def.key, recordId: r.id, propertyKey: k, oldValue: normalise(r[k]), newValue: data[k] ?? null, changedBy: actor.userId, changeSource: 'ui' as const, changedAt: now,
      })),
      ...propKeys.filter((k) => JSON.stringify(((r.props ?? {}) as Row)[k] ?? null) !== JSON.stringify(propsPatch![k] ?? null)).map((k) => ({
        objectType: def.key, recordId: r.id, propertyKey: CUSTOM_PREFIX + k, oldValue: ((r.props ?? {}) as Row)[k] ?? null, newValue: propsPatch![k] ?? null, changedBy: actor.userId, changeSource: 'ui' as const, changedAt: now,
      })),
    ]);
    for (let i = 0; i < history.length; i += 1000) await tx.insert(propertyHistory, history.slice(i, i + 1000));
    // Deal amounts in INR (board totals, reports) follow a bulk change of amount or currency, as in a single edit (AUD-D1).
    if (def.key === 'deal' && ('amount' in data || 'currency' in data)) {
      const rates = ((await tx.org())?.settings?.fxRates ?? {}) as Record<string, number>;
      const byValue = new Map<string, string[]>();
      for (const r of rows) {
        const amount = ('amount' in data ? data.amount : r.amount) as number | string | null;
        const currency = String(('currency' in data ? data.currency : r.currency) ?? 'INR');
        const n = amount === null || amount === undefined ? null : Number(amount);
        const inr = n === null ? null : currency === 'INR' ? n : rates[currency] ? Math.round(n * rates[currency] * 100) / 100 : null;
        const k = JSON.stringify(inr);
        byValue.set(k, [...(byValue.get(k) ?? []), r.id as string]);
      }
      for (const [k, list] of byValue) {
        for (let i = 0; i < list.length; i += 1000) await tx.update(deals, { amountInr: JSON.parse(k) }, inArray(deals.id, list.slice(i, i + 1000)));
      }
    }
    if (def.key === 'school_branch' && 'schoolGroupId' in data) await recountBranches(tx, [...rows.map((r) => r.schoolGroupId as string), data.schoolGroupId as string].filter(Boolean));
    if (def.key === 'lead' && 'status' in data) {
      for (const r of rows) {
        if (r.contactId) await syncLeadContactLifecycle(tx, { contactId: String(r.contactId), leadStatus: String(data.status), reason: 'lead.bulk_update', actorId: actor.userId });
      }
    }
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'bulk.update', objectType: def.key, details: { count: ids.length, fields: keys } });
    for (let i = 0; i < ids.length; i += 1000) {
      const afterRows = (await tx.select(def.table, inArray(c.id, ids.slice(i, i + 1000)))) as Row[];
      const beforeById = new Map(rows.map((r) => [r.id as string, r]));
      await recordEvents(tx, afterRows.flatMap((a) => eventsForChange(def.key, 'updated', beforeById.get(a.id as string) ?? null, a, 'bulk', actor.userId)));
    }
  });
  return { affected: ids.length };
}

// ---------------------------------------------------------------- export

const EXPORT_LIMIT = 100_000;
/** Rows per part of a part-by-part export: keeps each response far under Vercel's 4.5 MB response limit. */
export const EXPORT_PART_ROWS = 4000;

export interface ExportPart { after?: string | null; columns?: string[] }

/**
 * CSV of the filtered table (or the selected rows), with names instead of ids. Limited by the role's export scope.
 *
 * With `part`, returns one part of at most EXPORT_PART_ROWS rows, in id order, starting after the id in
 * `part.after` (the first part, with no `after`, carries the header row and is the one logged). `next` is the id to
 * pass for the following part, or null on the last one. The browser joins the parts into one file. A single response
 * of a large export would pass Vercel's 4.5 MB limit at about 18,000 contacts (audit finding).
 */
export async function exportCsv(t: TenantDb, actor: Actor, key: string, opts: ListOptions & { ids?: string[] }, part?: ExportPart) {
  const def = objectDef(key);
  const where = await listWhere(t, actor, def, { ...opts, deleted: false }, 'export');
  const total = await t.count(def.table, where);
  if (total > EXPORT_LIMIT) throw conflict(`That is ${total.toLocaleString('en-IN')} records; narrow the filter to ${EXPORT_LIMIT.toLocaleString('en-IN')} or fewer`);
  const fields = Object.entries(def.fields);
  const custom = await customFields(t, def.key);
  const customByName = new Map(custom.map((f) => [f.name, f]));
  const selectedCols = part?.columns?.length
    ? part.columns.filter((k) => k === 'name' || k === 'createdAt' || k === 'updatedAt' || k === 'branchCount' || k in def.fields || customByName.has(k))
    : null;
  const headerNames = selectedCols
    ? ['Record ID', ...selectedCols.map((k) => k === 'name' ? 'Name' : k === 'createdAt' ? 'Created' : k === 'updatedAt' ? 'Updated' : k === 'branchCount' ? 'Branches' : def.fields[k]?.label ?? customByName.get(k)?.label ?? k)]
    : ['Record ID', ...fields.map(([, f]) => f.label), ...custom.map((f) => f.label), 'Created', 'Updated'];
  const first = !part?.after;
  const lines = first ? [csvLine(headerNames)] : [];
  const c = cols(def.table);
  const cellVal = (r: Row, k: string, refs: Record<string, Record<string, string>>): string => {
    if (k === 'name') return def.title(r);
    if (k === 'createdAt') return (r.createdAt as Date).toISOString();
    if (k === 'updatedAt') return (r.updatedAt as Date).toISOString();
    if (customByName.has(k)) { const cf = customByName.get(k)!; return customText(cf, ((r.props ?? {}) as Row)[cf.key]); }
    const f = def.fields[k];
    const v = r[k];
    if (v === null || v === undefined) return '';
    if (f?.type === 'user') return refs.users[String(v)] ?? '';
    if (f?.type === 'ref') return refs[f.ref!]?.[String(v)] ?? String(v);
    return String(v);
  };
  const toLines = async (rows: Row[]) => {
    const refs = await refsFor(t, rows) as Record<string, Record<string, string>>;
    for (const r of rows) {
      if (selectedCols) lines.push(csvLine([r.id as string, ...selectedCols.map((k) => cellVal(r, k, refs))]));
      else lines.push(csvLine([r.id as string, ...fields.map(([k]) => cellVal(r, k, refs)), ...custom.map((f) => customText(f, ((r.props ?? {}) as Row)[f.key])), (r.createdAt as Date).toISOString(), (r.updatedAt as Date).toISOString()]));
    }
  };
  let next: string | null = null;
  if (part && part.after !== undefined) {
    const rows = (await t.select(def.table, part.after ? (and(where, gt(c.id, String(part.after))) as SQL) : where).orderBy(asc(c.id)).limit(EXPORT_PART_ROWS + 1)) as Row[];
    if (rows.length > EXPORT_PART_ROWS) { rows.length = EXPORT_PART_ROWS; next = rows[rows.length - 1].id as string; }
    await toLines(rows);
  } else {
    for (let offset = 0; offset < total; offset += 2000) {
      await toLines((await t.select(def.table, where).orderBy(asc(col(def.table, 'createdAt')), asc(c.id)).limit(2000).offset(offset)) as Row[]);
    }
  }
  if (first) {
    await t.insert(exportsLog, { id: newId(), objectTypeId: await objectTypeId(t, def.key), filter: { ...opts }, rowCount: total, fileKey: null, createdBy: actor.userId });
    await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'export', objectType: def.key, details: { rows: total } });
  }
  return { csv: lines.length ? lines.join('\r\n') + '\r\n' : '', rows: total, next, fileName: `${def.key}-${new Date().toISOString().slice(0, 10)}.csv` };
}

// ---------------------------------------------------------------- per-user table columns (Phase 2)

const EXTRA_BUILTINS = new Set(['name', 'createdAt', 'updatedAt', 'branchCount', 'amountInr', 'probability', 'closedAt', 'status', 'disqualifyReason']);

export async function getUserColumns(t: TenantDb, actor: Actor, key: string): Promise<string[] | null> {
  const def = objectDef(key);
  await requireScope(t, actor, def.key, 'view');
  const [row] = await t.select(userTablePreferences, and(eq(userTablePreferences.userId, actor.userId), eq(userTablePreferences.objectKey, def.key)) as SQL).limit(1);
  return row ? (row.columns as string[]) : null;
}

export async function saveUserColumns(t: TenantDb, actor: Actor, key: string, columns: unknown): Promise<string[]> {
  const def = objectDef(key);
  await requireScope(t, actor, def.key, 'view');
  if (!Array.isArray(columns)) throw invalid('Columns must be a list');
  const custom = new Set((await customFields(t, def.key)).map((f) => f.name));
  const cleanCols: string[] = [];
  for (const raw of columns) {
    const k = String(raw ?? '').trim();
    if (!k) continue;
    if (!(k in def.fields) && !(def.key === 'contact' && ['lastActivityAt', 'emailDisposition'].includes(k)) && !EXTRA_BUILTINS.has(k) && !custom.has(k)) throw invalid(`Unknown column "${k}"`);
    if (!cleanCols.includes(k)) cleanCols.push(k);
  }
  if (cleanCols.length === 0) throw invalid('Keep at least one column visible');
  if (cleanCols.length > 40) throw invalid('Up to 40 columns can be shown at once');
  await storePreference(t, actor.userId, def.key, cleanCols);
  return cleanCols;
}

// Dashboard settings use reserved keys separate from each object's column order.
async function storePreference(t: TenantDb, userId: string, objectKey: string, columns: string[]) {
  const p = userTablePreferences;
  const updatedAt = new Date();
  await t.insert(p, { userId, objectKey, columns, updatedAt }).onConflictDoUpdate({
    target: [p.orgId, p.userId, p.objectKey], set: { columns, updatedAt },
  });
}

export async function dashboardPreferences(t: TenantDb, actor: Actor) {
  const p = userTablePreferences;
  const rows = await t.select(p, and(eq(p.userId, actor.userId), inArray(p.objectKey, ['home.order', 'home.period'])) as SQL);
  const period = rows.find(r => r.objectKey === 'home.period')?.columns[0];
  return { period: period ? Number(period) : null, order: rows.find(r => r.objectKey === 'home.order')?.columns ?? null };
}

export async function saveDashboardPreference(t: TenantDb, actor: Actor, input: { period?: number; order?: string[] }) {
  const widgets = ['leads', 'pipeline', 'team', 'tasks', 'status', 'recent'];
  if (input?.order === undefined && [7, 30, 90].includes(input?.period ?? 0)) {
    await storePreference(t, actor.userId, 'home.period', [String(input.period)]);
  } else if (input?.period === undefined && Array.isArray(input?.order) && input.order.length === widgets.length &&
      widgets.every(key => input.order!.includes(key))) {
    await storePreference(t, actor.userId, 'home.order', input.order);
  } else throw invalid('Choose a valid dashboard period or widget order');
}

export async function resetUserColumns(t: TenantDb, actor: Actor, key: string) {
  const def = objectDef(key);
  await requireScope(t, actor, def.key, 'view');
  await t.delete(userTablePreferences, and(eq(userTablePreferences.userId, actor.userId), eq(userTablePreferences.objectKey, def.key)) as SQL);
}
