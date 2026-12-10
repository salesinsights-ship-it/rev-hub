// Analytical reports: count or add up records, grouped by a field, over a date range, with filters.
// A report is saved as a small JSON definition and run on demand against the live records, always limited to the
// records the person looking at it may see (their role's view scope), so a shared report never shows more than that.
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { forbidden, invalid, notFound, requireScope, scopeFor, type Actor } from './access';
import { customFields, propJson, propText, type CustomField } from './custom-fields';
import { newId } from './ids';
import { col, LEAD_STATUSES, listWhere, objectDef, type ObjectKey, type Row } from './records';
import { contacts, pipelineStages, pipelines, products, reports, schoolBranches, schoolGroups, users } from './schema';
import type { OrgTable, TenantDb } from './tenant';
import { writeAudit } from './users';

export type ReportKind = 'number' | 'date' | 'category' | 'text' | 'bool' | 'multi';
export interface ReportField {
  name: string; label: string; kind: ReportKind; groupable: boolean; measurable: boolean;
  values?: { value: string; label: string }[]; ref?: string; custom?: boolean;
}
export const MEASURES = ['count', 'sum', 'avg', 'min', 'max'] as const;
export const BUCKETS = ['day', 'week', 'month', 'quarter', 'year'] as const;
export const RANGES = ['all', 'today', 'last_7_days', 'last_30_days', 'last_90_days', 'this_month', 'last_month', 'this_quarter', 'last_quarter', 'this_year', 'last_year', 'custom'] as const;
export const CHARTS = ['bar', 'column', 'line', 'table'] as const;
export const OPS = ['is', 'is_not', 'contains', 'gt', 'lt', 'is_empty', 'is_not_empty'] as const;

export interface ReportFilter { field: string; op: (typeof OPS)[number]; value?: unknown }
export interface ReportDefinition {
  measure: { fn: (typeof MEASURES)[number]; field?: string | null };
  groupBy?: string | null;
  bucket?: (typeof BUCKETS)[number];
  dateField?: string | null;
  range?: { preset: (typeof RANGES)[number]; from?: string | null; to?: string | null };
  filters?: ReportFilter[];
  chart?: (typeof CHARTS)[number];
  sort?: 'value_desc' | 'value_asc' | 'label';
  limit?: number;
}

const GROUPABLE_TEXT = new Set(['city', 'state', 'district', 'country', 'pinCode', 'leadStatus', 'lostReason', 'disqualifyReason', 'originalSourceDetail']);
const NICE: Record<string, Record<string, string>> = {
  status: Object.fromEntries(LEAD_STATUSES.map((s) => [s, s[0].toUpperCase() + s.slice(1)])),
  whatsappConsent: { unknown: 'Not asked', opted_in: 'Opted in', opted_out: 'Opted out' },
};
// Extra columns worth reporting on that are not form fields.
const EXTRAS: Partial<Record<ObjectKey, ReportField[]>> = {
  deal: [
    { name: 'amountInr', label: 'Amount in INR', kind: 'number', groupable: false, measurable: true },
    { name: 'probability', label: 'Win probability (%)', kind: 'number', groupable: false, measurable: true },
    { name: 'closedAt', label: 'Closed on', kind: 'date', groupable: true, measurable: false },
  ],
  school_group: [{ name: 'branchCount', label: 'Number of branches', kind: 'number', groupable: false, measurable: true }],
};
const DATES: ReportField[] = [
  { name: 'createdAt', label: 'Created on', kind: 'date', groupable: true, measurable: false },
  { name: 'updatedAt', label: 'Last updated on', kind: 'date', groupable: true, measurable: false },
];

function customReportField(f: CustomField): ReportField | null {
  const base = { name: f.name, label: f.label, custom: true };
  switch (f.type) {
    case 'number': return { ...base, kind: 'number', groupable: false, measurable: true };
    case 'date': return { ...base, kind: 'date', groupable: true, measurable: false };
    case 'dropdown': return { ...base, kind: 'category', groupable: true, measurable: false, values: (f.options ?? []).map((o) => ({ value: o, label: o })) };
    case 'multi_select': return { ...base, kind: 'multi', groupable: false, measurable: false, values: (f.options ?? []).map((o) => ({ value: o, label: o })) };
    case 'checkbox': return { ...base, kind: 'bool', groupable: true, measurable: false };
    case 'text': case 'email': case 'phone': case 'url': return { ...base, kind: 'text', groupable: f.type === 'text', measurable: false };
    case 'textarea': return { ...base, kind: 'text', groupable: false, measurable: false };
  }
}

/** Everything a report on this record type can measure, group by and filter on. */
export async function reportFields(t: TenantDb, key: string): Promise<ReportField[]> {
  const def = objectDef(key);
  const out: ReportField[] = [];
  for (const [name, f] of Object.entries(def.fields)) {
    if (name === 'amount') continue; // mixed currencies; "Amount in INR" adds up correctly
    if (f.type === 'enum') out.push({ name, label: f.label, kind: 'category', groupable: true, measurable: false, values: f.values!.map((v) => ({ value: v, label: NICE[name]?.[v] ?? v })) });
    else if (f.type === 'user') out.push({ name, label: f.label, kind: 'category', groupable: true, measurable: false, ref: 'user' });
    else if (f.type === 'ref') out.push({ name, label: f.label, kind: 'category', groupable: true, measurable: false, ref: f.ref });
    else if (f.type === 'int' || f.type === 'money') out.push({ name, label: f.label, kind: 'number', groupable: false, measurable: true });
    else if (f.type === 'date') out.push({ name, label: f.label, kind: 'date', groupable: true, measurable: false });
    else out.push({ name, label: f.label, kind: 'text', groupable: GROUPABLE_TEXT.has(name), measurable: false });
  }
  out.push(...(EXTRAS[def.key] ?? []), ...DATES);
  for (const f of await customFields(t, def.key)) { const r = customReportField(f); if (r) out.push(r); }
  return out;
}

// ---------------------------------------------------------------- checking a definition

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Checks a definition against the fields that exist now and returns a clean copy. */
export async function checkDefinition(t: TenantDb, key: string, raw: unknown): Promise<ReportDefinition> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('The report settings are missing');
  const d = raw as Record<string, unknown>;
  const fields = await reportFields(t, key);
  const field = (name: unknown, what: string) => {
    const f = fields.find((x) => x.name === name);
    if (!f) throw invalid(`The ${what} field "${String(name)}" does not exist (it may have been removed)`);
    return f;
  };
  const m = (d.measure ?? {}) as Record<string, unknown>;
  const fn = String(m.fn ?? 'count') as ReportDefinition['measure']['fn'];
  if (!MEASURES.includes(fn)) throw invalid('Choose what to calculate: count, sum, average, smallest or largest');
  let measureField: string | null = null;
  if (fn !== 'count') {
    const f = field(m.field, 'number');
    if (!f.measurable) throw invalid(`${f.label} is not a number, so it cannot be added up`);
    measureField = f.name;
  }
  let groupBy: string | null = null;
  let bucket: ReportDefinition['bucket'];
  if (d.groupBy) {
    const f = field(d.groupBy, 'group by');
    if (!f.groupable) throw invalid(`Reports cannot be grouped by ${f.label}`);
    groupBy = f.name;
    if (f.kind === 'date') {
      bucket = String(d.bucket ?? 'month') as ReportDefinition['bucket'];
      if (!BUCKETS.includes(bucket!)) throw invalid('Group dates by day, week, month, quarter or year');
    }
  }
  const r = (d.range ?? { preset: 'all' }) as Record<string, unknown>;
  const preset = String(r.preset ?? 'all') as NonNullable<ReportDefinition['range']>['preset'];
  if (!RANGES.includes(preset)) throw invalid('Unknown date range');
  let dateField: string | null = null;
  const range: ReportDefinition['range'] = { preset };
  if (preset !== 'all') {
    const f = field(d.dateField ?? 'createdAt', 'date');
    if (f.kind !== 'date') throw invalid(`${f.label} is not a date`);
    dateField = f.name;
    if (preset === 'custom') {
      const from = r.from ? String(r.from) : null;
      const to = r.to ? String(r.to) : null;
      if ((from && !ISO.test(from)) || (to && !ISO.test(to))) throw invalid('Dates must be YYYY-MM-DD');
      if (!from && !to) throw invalid('Give a start date, an end date, or both');
      if (from && to && from > to) throw invalid('The start date is after the end date');
      range.from = from; range.to = to;
    }
  }
  const filters: ReportFilter[] = [];
  const list = Array.isArray(d.filters) ? d.filters : [];
  if (list.length > 20) throw invalid('Up to 20 filters');
  for (const x of list as Record<string, unknown>[]) {
    const f = field(x?.field, 'filter');
    const op = String(x?.op ?? 'is') as ReportFilter['op'];
    if (!OPS.includes(op)) throw invalid(`Unknown filter "${op}"`);
    const okOps: Record<ReportKind, string[]> = {
      number: ['is', 'gt', 'lt', 'is_empty', 'is_not_empty'], date: ['is', 'gt', 'lt', 'is_empty', 'is_not_empty'],
      category: ['is', 'is_not', 'is_empty', 'is_not_empty'], text: ['is', 'is_not', 'contains', 'is_empty', 'is_not_empty'],
      bool: ['is'], multi: ['is', 'is_not', 'is_empty', 'is_not_empty'],
    };
    if (!okOps[f.kind].includes(op)) throw invalid(`That filter does not work for ${f.label}`);
    let value: unknown = null;
    if (op !== 'is_empty' && op !== 'is_not_empty') {
      if (f.kind === 'number') { value = Number(x.value); if (x.value === '' || x.value === null || !Number.isFinite(value)) throw invalid(`${f.label}: enter a number`); }
      else if (f.kind === 'date') { value = String(x.value ?? ''); if (!ISO.test(value as string)) throw invalid(`${f.label}: enter a date`); }
      else if (f.kind === 'bool') { value = x.value === true || x.value === 'true'; }
      else if (op === 'contains') { value = String(x.value ?? '').trim(); if (!value) throw invalid(`${f.label}: enter some text`); }
      else {
        const vals = (Array.isArray(x.value) ? x.value : [x.value]).map((v) => String(v ?? '').trim()).filter(Boolean);
        if (vals.length === 0) throw invalid(`${f.label}: choose at least one value`);
        if (vals.length > 200) throw invalid(`${f.label}: up to 200 values`);
        value = vals;
      }
    }
    filters.push({ field: f.name, op, value });
  }
  const chart = String(d.chart ?? (groupBy ? (fields.find((f) => f.name === groupBy)?.kind === 'date' ? 'line' : 'bar') : 'table')) as ReportDefinition['chart'];
  if (!CHARTS.includes(chart!)) throw invalid('Chart must be bar, column, line or table');
  const sort = String(d.sort ?? 'value_desc') as ReportDefinition['sort'];
  if (!['value_desc', 'value_asc', 'label'].includes(sort!)) throw invalid('Unknown sort');
  const limit = Math.min(100, Math.max(5, Math.round(Number(d.limit ?? 20)) || 20));
  return { measure: { fn, field: measureField }, groupBy, bucket, dateField, range, filters, chart, sort, limit };
}

// ---------------------------------------------------------------- running

const TZ_RE = /^[A-Za-z]+(?:[/_+-][A-Za-z0-9]+)*$/;

interface Expr { sql: SQL; kind: ReportKind; ref?: string; custom?: CustomField }

async function exprFor(t: TenantDb, key: ObjectKey, table: OrgTable, name: string, tz: string): Promise<Expr> {
  const f = (await reportFields(t, key)).find((x) => x.name === name);
  if (!f) throw invalid(`Unknown field "${name}"`);
  if (f.custom) {
    const cf = (await customFields(t, key)).find((x) => x.name === name)!;
    const k = cf.key;
    switch (f.kind) {
      case 'number': return { kind: 'number', custom: cf, sql: sql`(CASE WHEN jsonb_typeof(${propJson(table, k)}) = 'number' THEN (${propText(table, k)})::numeric END)` };
      case 'date': return { kind: 'date', custom: cf, sql: sql`(CASE WHEN ${propText(table, k)} ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN (${propText(table, k)})::date END)` };
      case 'bool': return { kind: 'bool', custom: cf, sql: sql`(${propJson(table, k)} = 'true'::jsonb)` };
      case 'multi': return { kind: 'multi', custom: cf, sql: propJson(table, k) };
      default: return { kind: f.kind, custom: cf, sql: propText(table, k) };
    }
  }
  const c = col(table, name);
  if (!c) throw invalid(`Unknown field "${name}"`);
  if (f.kind === 'date') {
    // created/updated/closed are moments in time: count them on the org's calendar day. Close date is already a date.
    const isMoment = ['createdAt', 'updatedAt', 'closedAt'].includes(name);
    return { kind: 'date', sql: isMoment ? sql`((${c}) AT TIME ZONE ${sql.raw(`'${tz}'`)})::date` : sql`(${c})::date` };
  }
  if (f.kind === 'number') return { kind: 'number', sql: sql`(${c})::numeric` };
  return { kind: f.kind, ref: f.ref, sql: sql`(${c})::text` };
}

function todayIn(tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

/** First and last day of a preset range, on the org's calendar. */
export function rangeDates(preset: string, tz: string, from?: string | null, to?: string | null): [string | null, string | null] {
  const today = todayIn(tz);
  const [y, m] = today.split('-').map(Number);
  const ymd = (yy: number, mm: number, dd: number) => iso(new Date(Date.UTC(yy, mm - 1, dd)));
  const q = Math.floor((m - 1) / 3);
  switch (preset) {
    case 'today': return [today, today];
    case 'last_7_days': return [addDays(today, -6), today];
    case 'last_30_days': return [addDays(today, -29), today];
    case 'last_90_days': return [addDays(today, -89), today];
    case 'this_month': return [ymd(y, m, 1), ymd(y, m + 1, 0)];
    case 'last_month': return [ymd(y, m - 1, 1), ymd(y, m, 0)];
    case 'this_quarter': return [ymd(y, q * 3 + 1, 1), ymd(y, q * 3 + 4, 0)];
    case 'last_quarter': return [ymd(y, q * 3 - 2, 1), ymd(y, q * 3 + 1, 0)];
    case 'this_year': return [ymd(y, 1, 1), ymd(y, 12, 31)];
    case 'last_year': return [ymd(y - 1, 1, 1), ymd(y - 1, 12, 31)];
    case 'custom': return [from ?? null, to ?? null];
    default: return [null, null];
  }
}

function filterSql(e: Expr, f: ReportFilter): SQL {
  const empty = e.kind === 'multi' ? sql`(${e.sql} IS NULL OR ${e.sql} = '[]'::jsonb)` : e.kind === 'text' || e.kind === 'category' ? sql`(${e.sql} IS NULL OR ${e.sql} = '')` : sql`(${e.sql} IS NULL)`;
  if (f.op === 'is_empty') return empty;
  if (f.op === 'is_not_empty') return sql`NOT ${empty}`;
  if (e.kind === 'bool') return f.value ? sql`(${e.sql} IS TRUE)` : sql`(${e.sql} IS NOT TRUE)`;
  if (e.kind === 'number' || e.kind === 'date') {
    const v = e.kind === 'number' ? sql`${f.value}::numeric` : sql`${f.value}::date`;
    return f.op === 'gt' ? sql`(${e.sql} > ${v})` : f.op === 'lt' ? sql`(${e.sql} < ${v})` : sql`(${e.sql} = ${v})`;
  }
  if (f.op === 'contains') return sql`(${e.sql} ILIKE ${`%${String(f.value).replace(/[\\%_]/g, (m) => '\\' + m)}%`})`;
  const vals = f.value as string[];
  let match: SQL;
  if (e.kind === 'multi') match = or(...vals.map((v) => sql`${e.sql} @> ${JSON.stringify([v])}::jsonb`)) as SQL;
  else if (e.kind === 'text' || (e.custom && e.kind === 'category')) match = sql`lower(${e.sql}) IN (${sql.join(vals.map((v) => sql`${v.toLowerCase()}`), sql`, `)})`;
  else match = sql`${e.sql} IN (${sql.join(vals.map((v) => sql`${v}`), sql`, `)})`;
  return f.op === 'is_not' ? sql`(${e.sql} IS NULL OR NOT (${match}))` : match;
}

/** Names for ids in a grouped result (owners, pipelines, stages, products, schools, contacts). */
async function namesFor(t: TenantDb, ref: string | undefined, ids: string[]): Promise<Record<string, string>> {
  if (!ref || ids.length === 0) return {};
  const m = <T,>(list: T[], f: (x: T) => [string, string]) => Object.fromEntries(list.map(f));
  if (ref === 'user') return m(await t.select(users, inArray(users.id, ids)), (u) => [u.id, u.name]);
  if (ref === 'product') return m(await t.select(products, inArray(products.id, ids)), (p) => [p.id, p.name]);
  if (ref === 'pipeline') return m(await t.select(pipelines, inArray(pipelines.id, ids)), (p) => [p.id, p.name]);
  if (ref === 'stage') {
    const st = await t.select(pipelineStages, inArray(pipelineStages.id, ids));
    const pl = await t.select(pipelines);
    return m(st, (s) => [s.id, `${pl.find((p) => p.id === s.pipelineId)?.name ?? ''} · ${s.name}`]);
  }
  if (ref === 'school_group') return m(await t.select(schoolGroups, inArray(schoolGroups.id, ids)), (g) => [g.id, g.name]);
  if (ref === 'school_branch') return m(await t.select(schoolBranches, inArray(schoolBranches.id, ids)), (b) => [b.id, objectDef('school_branch').title(b as Row)]);
  if (ref === 'contact') return m(await t.select(contacts, inArray(contacts.id, ids)), (c) => [c.id, objectDef('contact').title(c as Row)]);
  return {};
}

export interface ReportResult {
  rows: { key: string | null; label: string; value: number; count: number }[];
  total: { value: number | null; count: number };
  measureLabel: string; groupLabel: string | null; groupKind: ReportKind | null; bucket: string | null;
  other: { value: number; count: number; groups: number } | null;
  range: { from: string | null; to: string | null; field: string | null };
}

const FN_LABEL = { count: 'Number of records', sum: 'Total', avg: 'Average', min: 'Smallest', max: 'Largest' } as const;

/** Runs a definition for this actor. Only records the actor's role may view are counted. */
export async function runReport(t: TenantDb, actor: Actor, key: string, raw: unknown): Promise<ReportResult> {
  const def = objectDef(key);
  const d = await checkDefinition(t, def.key, raw);
  const org = await t.org();
  const tz = org?.timezone && TZ_RE.test(org.timezone) ? org.timezone : 'Asia/Kolkata';
  const fields = await reportFields(t, def.key);
  const parts: SQL[] = [await listWhere(t, actor, def, {}, 'view')];
  const [from, to] = d.range && d.range.preset !== 'all' ? rangeDates(d.range.preset, tz, d.range.from, d.range.to) : [null, null];
  if (d.dateField && (from || to)) {
    const e = await exprFor(t, def.key, def.table, d.dateField, tz);
    if (from) parts.push(sql`${e.sql} >= ${from}::date`);
    if (to) parts.push(sql`${e.sql} <= ${to}::date`);
  }
  for (const f of d.filters ?? []) parts.push(filterSql(await exprFor(t, def.key, def.table, f.field, tz), f));
  const where = and(...parts) as SQL;

  const mField = d.measure.field ? await exprFor(t, def.key, def.table, d.measure.field, tz) : null;
  const value = d.measure.fn === 'count' ? sql`count(*)::float8` : sql`${sql.raw(d.measure.fn)}(${mField!.sql})::float8`;
  const n = sql`count(*)::int`;
  const measureName = mField ? fields.find((f) => f.name === d.measure.field)!.label : '';
  const measureLabel = d.measure.fn === 'count' ? FN_LABEL.count : `${FN_LABEL[d.measure.fn]} of ${measureName.charAt(0).toLowerCase()}${measureName.slice(1)}`;
  const range = { from, to, field: d.dateField ?? null };

  if (!d.groupBy) {
    const [r] = (await t.selectFields(def.table, { value, n }, where)) as { value: number | null; n: number }[];
    return { rows: [], total: { value: r?.value ?? (d.measure.fn === 'count' ? 0 : null), count: r?.n ?? 0 }, measureLabel, groupLabel: null, groupKind: null, bucket: null, other: null, range };
  }
  const g = await exprFor(t, def.key, def.table, d.groupBy, tz);
  const gField = fields.find((f) => f.name === d.groupBy)!;
  let keyExpr: SQL;
  if (g.kind === 'date') {
    // Weeks start on Monday (ISO). The key is the first day of each period.
    keyExpr = sql`to_char(date_trunc(${sql.raw(`'${d.bucket}'`)}, ${g.sql}), 'YYYY-MM-DD')`;
  } else if (g.kind === 'bool') keyExpr = sql`(CASE WHEN ${g.sql} THEN 'true' ELSE 'false' END)`;
  else keyExpr = sql`nullif(${g.sql}, '')`;
  const grouped = (await t.selectFields(def.table, { key: keyExpr, value, n }, where).groupBy(sql`1`).limit(5000)) as { key: string | null; value: number | null; n: number }[];

  const labels = g.kind === 'category' && g.ref ? await namesFor(t, g.ref, grouped.map((r) => r.key).filter((k): k is string => !!k)) : {};
  const valueLabel = (k: string | null) => {
    if (k === null) return g.kind === 'bool' ? 'No' : '(No value)';
    if (g.kind === 'bool') return k === 'true' ? 'Yes' : 'No';
    if (g.ref) return labels[k] ?? '(Removed)';
    return gField.values?.find((v) => v.value === k)?.label ?? k;
  };
  let rows = grouped.map((r) => ({ key: r.key, label: valueLabel(r.key), value: r.value ?? 0, count: r.n }));
  if (g.kind === 'date') rows.sort((a, b) => (a.key === null ? 1 : b.key === null ? -1 : a.key.localeCompare(b.key)));
  else if (d.sort === 'label') rows.sort((a, b) => a.label.localeCompare(b.label, 'en-IN'));
  else rows.sort((a, b) => (d.sort === 'value_asc' ? a.value - b.value : b.value - a.value) || a.label.localeCompare(b.label, 'en-IN'));
  let other: ReportResult['other'] = null;
  const limit = g.kind === 'date' ? 400 : d.limit ?? 20;
  if (rows.length > limit) {
    const rest = rows.slice(limit);
    rows = rows.slice(0, limit);
    other = { value: d.measure.fn === 'count' || d.measure.fn === 'sum' ? rest.reduce((s, r) => s + r.value, 0) : NaN, count: rest.reduce((s, r) => s + r.count, 0), groups: rest.length };
    if (Number.isNaN(other.value)) other.value = 0;
  }
  const [tot] = (await t.selectFields(def.table, { value, n }, where)) as { value: number | null; n: number }[];
  return {
    rows, total: { value: tot?.value ?? null, count: tot?.n ?? 0 }, measureLabel, groupLabel: gField.label, groupKind: g.kind,
    bucket: g.kind === 'date' ? d.bucket ?? 'month' : null, other, range,
  };
}

// ---------------------------------------------------------------- saved reports

export interface ReportInput { name?: string; description?: string | null; objectType?: string; definition?: unknown; visibility?: 'private' | 'everyone' }

const isAdmin = async (t: TenantDb, actor: Actor) => (await scopeFor(t, actor, 'report', 'manage')) !== 'none';

function publicReport(r: typeof reports.$inferSelect, actor: Actor, admin: boolean, ownerName?: string) {
  return {
    id: r.id, name: r.name, description: r.description, objectType: r.objectKey, definition: r.definition, visibility: r.visibility,
    ownerId: r.ownerId, ownerName: ownerName ?? null, mine: r.ownerId === actor.userId, canEdit: r.ownerId === actor.userId || admin,
    createdAt: r.createdAt, updatedAt: r.updatedAt,
  };
}

/** Reports the actor can open: their own and the ones shared with everyone, on record types their role can see. */
export async function listReports(t: TenantDb, actor: Actor) {
  const rows = await t.select(reports, and(isNull(reports.deletedAt), or(eq(reports.ownerId, actor.userId), eq(reports.visibility, 'everyone'))) as SQL)
    .orderBy(asc(reports.position), desc(reports.updatedAt)).limit(500);
  const admin = await isAdmin(t, actor);
  const owners = rows.length ? await t.select(users, inArray(users.id, [...new Set(rows.map((r) => r.ownerId))])) : [];
  const visible: typeof rows = [];
  for (const r of rows) if ((await scopeFor(t, actor, r.objectKey, 'view')) !== 'none') visible.push(r);
  return visible.map((r) => publicReport(r, actor, admin, owners.find((u) => u.id === r.ownerId)?.name));
}

async function loadReport(t: TenantDb, actor: Actor, id: string) {
  const [r] = await t.select(reports, and(eq(reports.id, id), isNull(reports.deletedAt)) as SQL).limit(1);
  if (!r || (r.ownerId !== actor.userId && r.visibility !== 'everyone')) throw notFound('Report not found');
  await requireScope(t, actor, r.objectKey, 'view');
  return r;
}

export async function getReport(t: TenantDb, actor: Actor, id: string) {
  const r = await loadReport(t, actor, id);
  const [owner] = await t.select(users, eq(users.id, r.ownerId)).limit(1);
  return publicReport(r, actor, await isAdmin(t, actor), owner?.name);
}

async function checkReportInput(t: TenantDb, actor: Actor, input: ReportInput, objectKey: string, creating: boolean) {
  const out: Record<string, unknown> = {};
  if (creating || input.name !== undefined) {
    const name = String(input.name ?? '').trim();
    if (!name) throw invalid('Give the report a name');
    if (name.length > 160) throw invalid('Keep the name under 160 characters');
    out.name = name;
  }
  if (input.description !== undefined) out.description = input.description ? String(input.description).trim().slice(0, 500) : null;
  if (creating || input.definition !== undefined) out.definition = await checkDefinition(t, objectKey, input.definition);
  if (input.visibility !== undefined) {
    if (!['private', 'everyone'].includes(input.visibility)) throw invalid('Share with only me or everyone');
    if (input.visibility === 'everyone' && (await scopeFor(t, actor, 'saved_view', 'create')) !== 'all') throw forbidden('Your role can only keep reports private');
    out.visibility = input.visibility;
  }
  return out;
}

export async function createReport(t: TenantDb, actor: Actor, input: ReportInput) {
  const def = objectDef(String(input.objectType ?? ''));
  await requireScope(t, actor, def.key, 'view');
  const data = await checkReportInput(t, actor, input, def.key, true);
  const id = newId();
  await t.insert(reports, { id, objectKey: def.key, ownerId: actor.userId, ...data });
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'report.create', objectType: def.key, recordId: id, details: { name: data.name } });
  return id;
}

export async function updateReport(t: TenantDb, actor: Actor, id: string, input: ReportInput) {
  const r = await loadReport(t, actor, id);
  if (r.ownerId !== actor.userId && !(await isAdmin(t, actor))) throw forbidden('Only the person who made this report can change it. Save a copy instead.');
  const data = await checkReportInput(t, actor, input, r.objectKey, false);
  if (Object.keys(data).length === 0) return;
  await t.update(reports, { ...data, updatedAt: new Date() }, eq(reports.id, id));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'report.update', objectType: r.objectKey, recordId: id, details: { fields: Object.keys(data) } });
}

/** Removes a report from the list. The row is kept (deleted_at), like the recycle bin for records. */
export async function deleteReport(t: TenantDb, actor: Actor, id: string) {
  const r = await loadReport(t, actor, id);
  if (r.ownerId !== actor.userId && !(await isAdmin(t, actor))) throw forbidden('Only the person who made this report can delete it');
  await t.update(reports, { deletedAt: new Date() }, eq(reports.id, id));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'report.delete', objectType: r.objectKey, recordId: id, details: { name: r.name } });
}

export async function runSavedReport(t: TenantDb, actor: Actor, id: string) {
  const r = await loadReport(t, actor, id);
  return runReport(t, actor, r.objectKey, r.definition);
}
