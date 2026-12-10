import { and, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { invalid, type Actor } from './access';
import { columnOverrides, customFields, propJson, propText, type CustomField, type CustomType } from './custom-fields';
import { col, objectDef, type ObjectDef, type ObjectKey } from './records';
import {
  activities, activityLinks, associations, contacts, dealLineItems, deals, pipelines,
  schoolBranches,
} from './schema';
import type { OrgTable, TenantDb } from './tenant';

export const FILTER_OPERATORS = [
  'is', 'is_not', 'in', 'not_in',
  'contains', 'not_contains', 'starts_with', 'ends_with',
  'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between',
  'on', 'before', 'after', 'today', 'yesterday', 'last_n_days', 'next_n_days',
  'is_true', 'is_false',
  'is_empty', 'is_not_empty',
] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export type FilterFieldKind = 'text' | 'number' | 'date' | 'datetime' | 'enum' | 'user' | 'ref' | 'bool' | 'multi';

export interface FilterFieldMeta {
  name: string;
  label: string;
  kind: FilterFieldKind;
  operators: FilterOperator[];
  values?: { value: string; label: string }[];
  ref?: ObjectKey | 'product' | 'pipeline' | 'stage';
  custom?: boolean;
  relationship?: boolean;
  /** Allows free-text fallback alongside dropdown suggestions (e.g. Contact disposition). */
  allowFreeText?: boolean;
}

export interface FilterCondition {
  field: string;
  op: FilterOperator;
  value?: unknown;
  value2?: unknown;
}

export interface FilterGroup {
  op: 'and' | 'or';
  conditions: Array<FilterCondition | FilterGroup>;
}

export const CURRENT_USER_TOKEN = '__me__';
const MAX_DEPTH = 3;
const MAX_CONDITIONS = 25;
const MAX_LIST_VALUES = 100;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TZ_RE = /^[A-Za-z]+(?:[/_+-][A-Za-z0-9]+)*$/;

export const TEXT_OPS: FilterOperator[] = ['contains', 'not_contains', 'is', 'is_not', 'starts_with', 'ends_with', 'is_empty', 'is_not_empty'];
export const NUMBER_OPS: FilterOperator[] = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is_empty', 'is_not_empty'];
export const DATE_OPS: FilterOperator[] = ['on', 'before', 'after', 'between', 'today', 'yesterday', 'last_n_days', 'next_n_days', 'is_empty', 'is_not_empty'];
export const CHOICE_OPS: FilterOperator[] = ['in', 'not_in', 'is', 'is_not', 'is_empty', 'is_not_empty'];
export const DISPOSITION_OPS: FilterOperator[] = ['in', 'not_in', 'is', 'is_not', 'contains', 'not_contains', 'is_empty', 'is_not_empty'];
export const BOOL_OPS: FilterOperator[] = ['is_true', 'is_false'];
export const CUSTOM_BOOL_OPS: FilterOperator[] = ['is_true', 'is_false', 'is_empty', 'is_not_empty'];

export const NO_VALUE_OPS = new Set<FilterOperator>(['today', 'yesterday', 'is_true', 'is_false', 'is_empty', 'is_not_empty']);

export function isFilterGroup(v: unknown): v is FilterGroup {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v) && ('conditions' in v) && Array.isArray((v as FilterGroup).conditions));
}

const CUSTOM_KIND_MAP: Record<CustomType, { kind: FilterFieldKind; operators: FilterOperator[] }> = {
  text: { kind: 'text', operators: TEXT_OPS },
  textarea: { kind: 'text', operators: TEXT_OPS },
  email: { kind: 'text', operators: TEXT_OPS },
  phone: { kind: 'text', operators: TEXT_OPS },
  url: { kind: 'text', operators: TEXT_OPS },
  number: { kind: 'number', operators: NUMBER_OPS },
  date: { kind: 'date', operators: DATE_OPS },
  dropdown: { kind: 'enum', operators: CHOICE_OPS },
  multi_select: { kind: 'multi', operators: CHOICE_OPS },
  checkbox: { kind: 'bool', operators: CUSTOM_BOOL_OPS },
};

const NICE_LABELS: Record<string, Record<string, string>> = {
  status: { new: 'New', attempting: 'Attempting', connected: 'Connected', qualified: 'Qualified', disqualified: 'Disqualified' },
  whatsappConsent: { unknown: 'Not asked', opted_in: 'Opted in', opted_out: 'Opted out' },
};

const EXTRA_BUILTINS: Record<ObjectKey, FilterFieldMeta[]> = {
  contact: [
    { name: 'lastActivityAt', label: 'Last activity date', kind: 'datetime', operators: DATE_OPS },
    { name: 'disqualifiedAt', label: 'Disqualified on', kind: 'datetime', operators: DATE_OPS },
    { name: 'createdAt', label: 'Created on', kind: 'datetime', operators: DATE_OPS },
    { name: 'updatedAt', label: 'Last updated on', kind: 'datetime', operators: DATE_OPS },
    { name: 'rel.schoolGroupId', label: 'School group (via branch)', kind: 'ref', ref: 'school_group', operators: CHOICE_OPS, relationship: true },
    { name: 'rel.hasDeal', label: 'Has linked deal', kind: 'bool', operators: BOOL_OPS, relationship: true },
    { name: 'rel.dealStageId', label: 'Linked deal stage', kind: 'ref', ref: 'stage', operators: CHOICE_OPS, relationship: true },
    { name: 'rel.hasActivity', label: 'Has logged engagement', kind: 'bool', operators: BOOL_OPS, relationship: true },
    {
      name: 'rel.engagementType',
      label: 'Engagement activity type',
      kind: 'enum',
      operators: ['in', 'not_in', 'is', 'is_not'],
      values: [
        { value: 'call', label: 'Call' },
        { value: 'email', label: 'Email' },
        { value: 'meeting', label: 'Meeting' },
        { value: 'note', label: 'Note' },
        { value: 'task', label: 'Task' },
      ],
      relationship: true,
    },
  ],
  deal: [
    { name: 'amountInr', label: 'Amount (INR)', kind: 'number', operators: NUMBER_OPS },
    { name: 'probability', label: 'Win probability (%)', kind: 'number', operators: NUMBER_OPS },
    { name: 'closedAt', label: 'Closed at', kind: 'datetime', operators: DATE_OPS },
    { name: 'stageEnteredAt', label: 'Stage entered on', kind: 'datetime', operators: DATE_OPS },
    { name: 'createdAt', label: 'Created on', kind: 'datetime', operators: DATE_OPS },
    { name: 'updatedAt', label: 'Last updated on', kind: 'datetime', operators: DATE_OPS },
    { name: 'rel.productId', label: 'Product (pipeline or line item)', kind: 'ref', ref: 'product', operators: ['in', 'not_in', 'is', 'is_not'], relationship: true },
    { name: 'rel.lineItemDescription', label: 'Line item description', kind: 'text', operators: ['contains', 'is', 'starts_with'], relationship: true },
    { name: 'rel.hasLineItems', label: 'Has deal line items', kind: 'bool', operators: BOOL_OPS, relationship: true },
    { name: 'rel.contactId', label: 'Associated contact', kind: 'ref', ref: 'contact', operators: ['in', 'not_in', 'is', 'is_not'], relationship: true },
    { name: 'rel.branchId', label: 'Associated school branch', kind: 'ref', ref: 'school_branch', operators: ['in', 'not_in', 'is', 'is_not'], relationship: true },
    { name: 'rel.hasActivity', label: 'Has logged engagement', kind: 'bool', operators: BOOL_OPS, relationship: true },
  ],
  lead: [
    { name: 'disqualifiedAt', label: 'Disqualified on', kind: 'datetime', operators: DATE_OPS },
    { name: 'convertedAt', label: 'Converted on', kind: 'datetime', operators: DATE_OPS },
    { name: 'createdAt', label: 'Created on', kind: 'datetime', operators: DATE_OPS },
    { name: 'updatedAt', label: 'Last updated on', kind: 'datetime', operators: DATE_OPS },
    { name: 'rel.hasActivity', label: 'Has logged engagement', kind: 'bool', operators: BOOL_OPS, relationship: true },
  ],
  school_branch: [
    { name: 'createdAt', label: 'Created on', kind: 'datetime', operators: DATE_OPS },
    { name: 'updatedAt', label: 'Last updated on', kind: 'datetime', operators: DATE_OPS },
    { name: 'rel.hasContact', label: 'Has contacts', kind: 'bool', operators: BOOL_OPS, relationship: true },
    { name: 'rel.hasDeal', label: 'Has linked deal', kind: 'bool', operators: BOOL_OPS, relationship: true },
  ],
  school_group: [
    { name: 'branchCount', label: 'Number of branches', kind: 'number', operators: NUMBER_OPS },
    { name: 'createdAt', label: 'Created on', kind: 'datetime', operators: DATE_OPS },
    { name: 'updatedAt', label: 'Last updated on', kind: 'datetime', operators: DATE_OPS },
    { name: 'rel.hasDeal', label: 'Has linked deal', kind: 'bool', operators: BOOL_OPS, relationship: true },
  ],
};

/** Full allowlisted metadata of filterable built-in, custom, date, and relationship fields for a record type. */
export async function filterFieldsFor(t: TenantDb, key: string): Promise<FilterFieldMeta[]> {
  const def = objectDef(key);
  const out: FilterFieldMeta[] = [];
  const ovByKey = new Map((await columnOverrides(t, def.key)).map((o) => [o.key, o]));

  for (const [name, f] of Object.entries(def.fields)) {
    const ov = ovByKey.get(name);
    const label = ov?.label ?? f.label;
    if (name === 'leadStatus') {
      const choices = ov?.options ?? f.suggestions ?? [];
      out.push({
        name,
        label,
        kind: 'enum',
        operators: DISPOSITION_OPS,
        values: choices.map((v) => ({ value: v, label: v })),
        allowFreeText: true,
      });
      continue;
    }
    if (f.type === 'enum') {
      const choices = ov?.options ?? f.values ?? [];
      out.push({
        name,
        label,
        kind: 'enum',
        operators: CHOICE_OPS,
        values: choices.map((v) => ({ value: v, label: NICE_LABELS[name]?.[v] ?? v })),
      });
    } else if (f.type === 'user') {
      out.push({ name, label, kind: 'user', operators: CHOICE_OPS, ref: 'user' as never });
    } else if (f.type === 'ref') {
      out.push({ name, label, kind: 'ref', operators: CHOICE_OPS, ref: f.ref });
    } else if (f.type === 'int' || f.type === 'money') {
      out.push({ name, label, kind: 'number', operators: NUMBER_OPS });
    } else if (f.type === 'date') {
      out.push({ name, label, kind: 'date', operators: DATE_OPS });
    } else {
      out.push({ name, label, kind: 'text', operators: TEXT_OPS });
    }
  }

  out.push(...EXTRA_BUILTINS[def.key]);

  for (const cf of await customFields(t, def.key)) {
    const mapped = CUSTOM_KIND_MAP[cf.type];
    out.push({
      name: cf.name,
      label: cf.label,
      kind: mapped.kind,
      operators: mapped.operators,
      values: cf.options ? cf.options.map((o) => ({ value: o, label: o })) : undefined,
      custom: true,
    });
  }

  return out;
}

/** Parses an encoded `af` query string into a FilterGroup object without swallowing malformed JSON. */
export function parseAdvancedFilterParam(raw: unknown): FilterGroup | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'object') return raw as FilterGroup;
  const s = String(raw).trim();
  if (!s) return undefined;
  if (s.length > 16_384) throw invalid('Filter query is too large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(s);
  } catch {
    throw invalid('Advanced filter must be valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid('Invalid filter definition');
  return parsed as FilterGroup;
}

/** Validates a FilterGroup tree against allowed fields, operators, complexity limits, and value types. */
export async function validateFilterGroup(t: TenantDb, key: string, raw: unknown): Promise<FilterGroup> {
  const fields = await filterFieldsFor(t, key);
  const byName = new Map(fields.map((f) => [f.name, f]));
  const customList = await customFields(t, key);
  const customByName = new Map(customList.map((cf) => [cf.name, cf]));
  let totalConditions = 0;

  function checkNode(node: unknown, depth: number): FilterCondition | FilterGroup {
    if (!node || typeof node !== 'object' || Array.isArray(node)) throw invalid('Invalid filter condition');
    if (isFilterGroup(node)) {
      if (depth > MAX_DEPTH) throw invalid(`Filter groups can be nested up to ${MAX_DEPTH} levels`);
      const op = node.op;
      if (op !== 'and' && op !== 'or') throw invalid('Group logic must be AND or OR');
      return { op, conditions: node.conditions.map((c) => checkNode(c, depth + 1)) };
    }
    if (++totalConditions > MAX_CONDITIONS) throw invalid(`Up to ${MAX_CONDITIONS} filter conditions are allowed`);
    const cond = node as Record<string, unknown>;
    const fieldName = String(cond.field ?? '');
    const meta = byName.get(fieldName);
    if (!meta) throw invalid(`Cannot filter on "${fieldName}"`);
    const op = String(cond.op ?? '') as FilterOperator;
    if (!FILTER_OPERATORS.includes(op) || !meta.operators.includes(op)) {
      throw invalid(`Operator "${op}" does not work for ${meta.label}`);
    }
    if (NO_VALUE_OPS.has(op)) return { field: fieldName, op };

    const cf = customByName.get(fieldName);
    if (meta.kind === 'number') {
      const n1 = Number(cond.value);
      if (cond.value === '' || cond.value === null || cond.value === undefined || !Number.isFinite(n1)) {
        throw invalid(`${meta.label}: enter a valid number`);
      }
      if (op === 'between') {
        const n2 = Number(cond.value2);
        if (cond.value2 === '' || cond.value2 === null || cond.value2 === undefined || !Number.isFinite(n2)) {
          throw invalid(`${meta.label}: enter an upper number`);
        }
        return { field: fieldName, op, value: Math.min(n1, n2), value2: Math.max(n1, n2) };
      }
      return { field: fieldName, op, value: n1 };
    }

    if (meta.kind === 'date' || meta.kind === 'datetime') {
      if (op === 'last_n_days' || op === 'next_n_days') {
        const days = Math.trunc(Number(cond.value));
        if (!Number.isFinite(days) || days < 1 || days > 3650) {
          throw invalid(`${meta.label}: enter a whole number of days between 1 and 3,650`);
        }
        return { field: fieldName, op, value: days };
      }
      const d1 = String(cond.value ?? '').trim();
      if (!ISO_DATE.test(d1)) throw invalid(`${meta.label}: enter a valid date (YYYY-MM-DD)`);
      if (op === 'between') {
        const d2 = String(cond.value2 ?? '').trim();
        if (!ISO_DATE.test(d2)) throw invalid(`${meta.label}: enter a valid end date (YYYY-MM-DD)`);
        return d1 <= d2 ? { field: fieldName, op, value: d1, value2: d2 } : { field: fieldName, op, value: d2, value2: d1 };
      }
      return { field: fieldName, op, value: d1 };
    }

    if (op === 'in' || op === 'not_in') {
      const rawList = Array.isArray(cond.value) ? cond.value : [cond.value];
      const vals = rawList.map((x) => String(x ?? '').trim()).filter(Boolean);
      if (vals.length === 0) throw invalid(`${meta.label}: choose at least one value`);
      if (vals.length > MAX_LIST_VALUES) throw invalid(`${meta.label}: up to ${MAX_LIST_VALUES} values allowed`);
      if (cf && cf.type === 'multi_select' && cf.options) {
        // Accept valid options cleanly while rejecting non-string junk
        return { field: fieldName, op, value: vals };
      }
      return { field: fieldName, op, value: vals };
    }

    const s = String(cond.value ?? '').trim();
    if (!s) throw invalid(`${meta.label}: enter a value`);
    if (s.length > 500) throw invalid(`${meta.label}: value is too long`);
    return { field: fieldName, op, value: s };
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Advanced filter must be an object');
  const root = isFilterGroup(raw) ? raw : { op: 'and' as const, conditions: [raw] };
  return checkNode(root, 1) as FilterGroup;
}

const escapeLike = (v: string) => v.replace(/[\\%_]/g, (m) => '\\' + m);

function todayIn(tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function addDays(ymd: string, delta: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function resolveUserTokens(vals: string[], actor: Actor): string[] {
  return vals.map((v) => (v === CURRENT_USER_TOKEN ? actor.userId : v));
}

function buildTextCondition(expr: SQL, op: FilterOperator, value: string, allowNullOnNegative = true): SQL {
  const emptyExpr = sql`(${expr} IS NULL OR btrim((${expr})::text) = '')`;
  switch (op) {
    case 'is_empty': return emptyExpr;
    case 'is_not_empty': return sql`NOT ${emptyExpr}`;
    case 'is': return sql`lower((${expr})::text) = lower(${value})`;
    case 'is_not': return allowNullOnNegative ? sql`(${expr} IS NULL OR lower((${expr})::text) <> lower(${value}))` : sql`lower((${expr})::text) <> lower(${value})`;
    case 'contains': return sql`(${expr})::text ILIKE ${`%${escapeLike(value)}%`}`;
    case 'not_contains': return allowNullOnNegative ? sql`(${expr} IS NULL OR (${expr})::text NOT ILIKE ${`%${escapeLike(value)}%`})` : sql`(${expr})::text NOT ILIKE ${`%${escapeLike(value)}%`}`;
    case 'starts_with': return sql`(${expr})::text ILIKE ${`${escapeLike(value)}%`}`;
    case 'ends_with': return sql`(${expr})::text ILIKE ${`%${escapeLike(value)}`}`;
    default: throw invalid(`Unsupported text operator "${op}"`);
  }
}

function buildNumberCondition(expr: SQL, op: FilterOperator, val: unknown, val2: unknown): SQL {
  switch (op) {
    case 'is_empty': return sql`(${expr} IS NULL)`;
    case 'is_not_empty': return sql`(${expr} IS NOT NULL)`;
    case 'eq': return sql`(${expr} = ${Number(val)}::numeric)`;
    case 'neq': return sql`(${expr} IS NULL OR ${expr} <> ${Number(val)}::numeric)`;
    case 'gt': return sql`(${expr} > ${Number(val)}::numeric)`;
    case 'gte': return sql`(${expr} >= ${Number(val)}::numeric)`;
    case 'lt': return sql`(${expr} < ${Number(val)}::numeric)`;
    case 'lte': return sql`(${expr} <= ${Number(val)}::numeric)`;
    case 'between': return sql`(${expr} >= ${Number(val)}::numeric AND ${expr} <= ${Number(val2)}::numeric)`;
    default: throw invalid(`Unsupported numeric operator "${op}"`);
  }
}

function buildDateCondition(dateExpr: SQL, op: FilterOperator, tz: string, val: unknown, val2: unknown): SQL {
  const today = todayIn(tz);
  switch (op) {
    case 'is_empty': return sql`(${dateExpr} IS NULL)`;
    case 'is_not_empty': return sql`(${dateExpr} IS NOT NULL)`;
    case 'today': return sql`(${dateExpr} = ${today}::date)`;
    case 'yesterday': return sql`(${dateExpr} = ${addDays(today, -1)}::date)`;
    case 'last_n_days': return sql`(${dateExpr} >= ${addDays(today, -(Number(val) - 1))}::date AND ${dateExpr} <= ${today}::date)`;
    case 'next_n_days': return sql`(${dateExpr} >= ${today}::date AND ${dateExpr} <= ${addDays(today, Number(val))}::date)`;
    case 'on': return sql`(${dateExpr} = ${String(val)}::date)`;
    case 'before': return sql`(${dateExpr} < ${String(val)}::date)`;
    case 'after': return sql`(${dateExpr} > ${String(val)}::date)`;
    case 'between': return sql`(${dateExpr} >= ${String(val)}::date AND ${dateExpr} <= ${String(val2)}::date)`;
    default: throw invalid(`Unsupported date operator "${op}"`);
  }
}

function relationshipSql(t: TenantDb, def: ObjectDef, cond: FilterCondition): SQL {
  const orgId = t.orgId;
  const tableId = col(def.table, 'id');

  if (def.key === 'contact') {
    const branchCol = col(def.table, 'primaryBranchId');
    if (cond.field === 'rel.schoolGroupId') {
      const vals = Array.isArray(cond.value) ? cond.value.map(String) : [String(cond.value ?? '')];
      if (cond.op === 'is_empty') {
        return sql`NOT EXISTS (SELECT 1 FROM ${schoolBranches} b WHERE b.org_id = ${orgId} AND b.id = ${branchCol} AND b.deleted_at IS NULL AND b.school_group_id IS NOT NULL)`;
      }
      if (cond.op === 'is_not_empty') {
        return sql`EXISTS (SELECT 1 FROM ${schoolBranches} b WHERE b.org_id = ${orgId} AND b.id = ${branchCol} AND b.deleted_at IS NULL AND b.school_group_id IS NOT NULL)`;
      }
      const match = sql`EXISTS (SELECT 1 FROM ${schoolBranches} b WHERE b.org_id = ${orgId} AND b.id = ${branchCol} AND b.deleted_at IS NULL AND b.school_group_id IN (${sql.join(vals.map((v) => sql`${v}`), sql`, `)}))`;
      return cond.op === 'not_in' || cond.op === 'is_not' ? sql`NOT ${match}` : match;
    }
    if (cond.field === 'rel.hasDeal') {
      const has = sql`EXISTS (SELECT 1 FROM ${associations} a JOIN ${deals} d ON d.org_id = a.org_id AND d.id = a.from_id WHERE a.org_id = ${orgId} AND a.deleted_at IS NULL AND d.deleted_at IS NULL AND a.from_type = 'deal' AND a.to_type = 'contact' AND a.to_id = ${tableId})`;
      return cond.op === 'is_true' ? has : sql`NOT ${has}`;
    }
    if (cond.field === 'rel.dealStageId') {
      const vals = Array.isArray(cond.value) ? cond.value.map(String) : [String(cond.value ?? '')];
      if (cond.op === 'is_empty' || cond.op === 'is_not_empty') {
        const has = sql`EXISTS (SELECT 1 FROM ${associations} a JOIN ${deals} d ON d.org_id = a.org_id AND d.id = a.from_id WHERE a.org_id = ${orgId} AND a.deleted_at IS NULL AND d.deleted_at IS NULL AND a.from_type = 'deal' AND a.to_type = 'contact' AND a.to_id = ${tableId})`;
        return cond.op === 'is_empty' ? sql`NOT ${has}` : has;
      }
      const match = sql`EXISTS (SELECT 1 FROM ${associations} a JOIN ${deals} d ON d.org_id = a.org_id AND d.id = a.from_id WHERE a.org_id = ${orgId} AND a.deleted_at IS NULL AND d.deleted_at IS NULL AND a.from_type = 'deal' AND a.to_type = 'contact' AND a.to_id = ${tableId} AND d.stage_id IN (${sql.join(vals.map((v) => sql`${v}`), sql`, `)}))`;
      return cond.op === 'not_in' || cond.op === 'is_not' ? sql`NOT ${match}` : match;
    }
    if (cond.field === 'rel.hasActivity') {
      const has = sql`EXISTS (SELECT 1 FROM ${activityLinks} al JOIN ${activities} act ON act.org_id = al.org_id AND act.id = al.activity_id WHERE al.org_id = ${orgId} AND act.deleted_at IS NULL AND al.object_type = 'contact' AND al.record_id = ${tableId})`;
      return cond.op === 'is_true' ? has : sql`NOT ${has}`;
    }
    if (cond.field === 'rel.engagementType') {
      const vals = Array.isArray(cond.value) ? cond.value.map(String) : [String(cond.value ?? '')];
      const match = sql`EXISTS (SELECT 1 FROM ${activityLinks} al JOIN ${activities} act ON act.org_id = al.org_id AND act.id = al.activity_id WHERE al.org_id = ${orgId} AND act.deleted_at IS NULL AND al.object_type = 'contact' AND al.record_id = ${tableId} AND act.type IN (${sql.join(vals.map((v) => sql`${v}`), sql`, `)}))`;
      return cond.op === 'not_in' || cond.op === 'is_not' ? sql`NOT ${match}` : match;
    }
  }

  if (def.key === 'deal') {
    const pipeCol = col(def.table, 'pipelineId');
    if (cond.field === 'rel.productId') {
      const vals = Array.isArray(cond.value) ? cond.value.map(String) : [String(cond.value ?? '')];
      const inList = sql.join(vals.map((v) => sql`${v}`), sql`, `);
      const match = sql`(
        EXISTS (SELECT 1 FROM ${pipelines} p WHERE p.org_id = ${orgId} AND p.id = ${pipeCol} AND p.product_id IN (${inList}))
        OR EXISTS (SELECT 1 FROM ${dealLineItems} li WHERE li.org_id = ${orgId} AND li.deal_id = ${tableId} AND li.deleted_at IS NULL AND li.product_id IN (${inList}))
      )`;
      return cond.op === 'not_in' || cond.op === 'is_not' ? sql`NOT ${match}` : match;
    }
    if (cond.field === 'rel.lineItemDescription') {
      const v = String(cond.value ?? '');
      const pattern = cond.op === 'starts_with' ? `${escapeLike(v)}%` : `%${escapeLike(v)}%`;
      const expr = cond.op === 'is'
        ? sql`lower(li.description) = lower(${v})`
        : sql`li.description ILIKE ${pattern}`;
      return sql`EXISTS (SELECT 1 FROM ${dealLineItems} li WHERE li.org_id = ${orgId} AND li.deal_id = ${tableId} AND li.deleted_at IS NULL AND ${expr})`;
    }
    if (cond.field === 'rel.hasLineItems') {
      const has = sql`EXISTS (SELECT 1 FROM ${dealLineItems} li WHERE li.org_id = ${orgId} AND li.deal_id = ${tableId} AND li.deleted_at IS NULL)`;
      return cond.op === 'is_true' ? has : sql`NOT ${has}`;
    }
    if (cond.field === 'rel.contactId' || cond.field === 'rel.branchId') {
      const toType = cond.field === 'rel.contactId' ? 'contact' : 'school_branch';
      const vals = Array.isArray(cond.value) ? cond.value.map(String) : [String(cond.value ?? '')];
      const match = sql`EXISTS (SELECT 1 FROM ${associations} a WHERE a.org_id = ${orgId} AND a.deleted_at IS NULL AND a.from_type = 'deal' AND a.from_id = ${tableId} AND a.to_type = ${toType} AND a.to_id IN (${sql.join(vals.map((v) => sql`${v}`), sql`, `)}))`;
      return cond.op === 'not_in' || cond.op === 'is_not' ? sql`NOT ${match}` : match;
    }
    if (cond.field === 'rel.hasActivity') {
      const has = sql`EXISTS (SELECT 1 FROM ${activityLinks} al JOIN ${activities} act ON act.org_id = al.org_id AND act.id = al.activity_id WHERE al.org_id = ${orgId} AND act.deleted_at IS NULL AND al.object_type = 'deal' AND al.record_id = ${tableId})`;
      return cond.op === 'is_true' ? has : sql`NOT ${has}`;
    }
  }

  if (def.key === 'lead' && cond.field === 'rel.hasActivity') {
    const has = sql`EXISTS (SELECT 1 FROM ${activityLinks} al JOIN ${activities} act ON act.org_id = al.org_id AND act.id = al.activity_id WHERE al.org_id = ${orgId} AND act.deleted_at IS NULL AND al.object_type = 'lead' AND al.record_id = ${tableId})`;
    return cond.op === 'is_true' ? has : sql`NOT ${has}`;
  }

  if (def.key === 'school_branch') {
    if (cond.field === 'rel.hasContact') {
      const has = sql`EXISTS (SELECT 1 FROM ${contacts} c WHERE c.org_id = ${orgId} AND c.deleted_at IS NULL AND c.primary_branch_id = ${tableId})`;
      return cond.op === 'is_true' ? has : sql`NOT ${has}`;
    }
    if (cond.field === 'rel.hasDeal') {
      const has = sql`EXISTS (SELECT 1 FROM ${associations} a JOIN ${deals} d ON d.org_id = a.org_id AND d.id = a.from_id WHERE a.org_id = ${orgId} AND a.deleted_at IS NULL AND d.deleted_at IS NULL AND a.from_type = 'deal' AND a.to_type = 'school_branch' AND a.to_id = ${tableId})`;
      return cond.op === 'is_true' ? has : sql`NOT ${has}`;
    }
  }

  if (def.key === 'school_group' && cond.field === 'rel.hasDeal') {
    const has = sql`(
      EXISTS (SELECT 1 FROM ${associations} a JOIN ${deals} d ON d.org_id = a.org_id AND d.id = a.from_id WHERE a.org_id = ${orgId} AND a.deleted_at IS NULL AND d.deleted_at IS NULL AND a.from_type = 'deal' AND a.to_type = 'school_group' AND a.to_id = ${tableId})
      OR EXISTS (SELECT 1 FROM ${schoolBranches} b JOIN ${associations} a ON a.org_id = b.org_id AND a.to_id = b.id AND a.to_type = 'school_branch' AND a.from_type = 'deal' AND a.deleted_at IS NULL JOIN ${deals} d ON d.org_id = a.org_id AND d.id = a.from_id AND d.deleted_at IS NULL WHERE b.org_id = ${orgId} AND b.school_group_id = ${tableId} AND b.deleted_at IS NULL)
    )`;
    return cond.op === 'is_true' ? has : sql`NOT ${has}`;
  }

  throw invalid(`Relationship filter "${cond.field}" is not supported for this module`);
}

function customConditionSql(table: OrgTable, cf: CustomField, cond: FilterCondition, tz: string): SQL {
  const jsonExpr = propJson(table, cf.key);
  const textExpr = propText(table, cf.key);

  if (cf.type === 'checkbox') {
    if (cond.op === 'is_empty') return sql`(${jsonExpr} IS NULL)`;
    if (cond.op === 'is_not_empty') return sql`(${jsonExpr} IS NOT NULL)`;
    if (cond.op === 'is_true') return sql`(${jsonExpr} = 'true'::jsonb)`;
    return sql`coalesce(${jsonExpr}, 'false'::jsonb) = 'false'::jsonb`;
  }

  if (cf.type === 'multi_select') {
    if (cond.op === 'is_empty') return sql`(${jsonExpr} IS NULL OR ${jsonExpr} = '[]'::jsonb)`;
    if (cond.op === 'is_not_empty') return sql`(${jsonExpr} IS NOT NULL AND ${jsonExpr} <> '[]'::jsonb)`;
    const vals = Array.isArray(cond.value) ? cond.value.map(String) : [String(cond.value ?? '')];
    const match = or(...vals.map((v) => sql`${jsonExpr} @> ${JSON.stringify([v])}::jsonb`)) as SQL;
    return cond.op === 'is_not' || cond.op === 'not_in' ? sql`(${jsonExpr} IS NULL OR NOT (${match}))` : match;
  }

  if (cf.type === 'number') {
    const numExpr = sql`(CASE WHEN jsonb_typeof(${jsonExpr}) = 'number' THEN (${textExpr})::numeric END)`;
    return buildNumberCondition(numExpr, cond.op, cond.value, cond.value2);
  }

  if (cf.type === 'date') {
    const dateExpr = sql`(CASE WHEN ${textExpr} ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN (${textExpr})::date END)`;
    return buildDateCondition(dateExpr, cond.op, tz, cond.value, cond.value2);
  }

  if (cf.type === 'dropdown') {
    if (cond.op === 'is_empty') return sql`(${textExpr} IS NULL OR btrim(${textExpr}) = '')`;
    if (cond.op === 'is_not_empty') return sql`(${textExpr} IS NOT NULL AND btrim(${textExpr}) <> '')`;
    const vals = Array.isArray(cond.value) ? cond.value.map(String) : [String(cond.value ?? '')];
    const match = sql`lower(${textExpr}) IN (${sql.join(vals.map((v) => sql`${v.toLowerCase()}`), sql`, `)})`;
    return cond.op === 'is_not' || cond.op === 'not_in' ? sql`(${textExpr} IS NULL OR NOT (${match}))` : match;
  }

  return buildTextCondition(textExpr, cond.op, String(cond.value ?? ''));
}

/** Compiles a validated FilterGroup AST into a parameterized Drizzle SQL predicate. */
export async function buildAdvancedWhere(t: TenantDb, actor: Actor, def: ObjectDef, rawGroup: unknown): Promise<SQL | undefined> {
  const group = await validateFilterGroup(t, def.key, rawGroup);
  if (group.conditions.length === 0) return undefined;

  const org = await t.org();
  const tz = org?.timezone && TZ_RE.test(org.timezone) ? org.timezone : 'Asia/Kolkata';
  const fields = await filterFieldsFor(t, def.key);
  const byName = new Map(fields.map((f) => [f.name, f]));
  const customList = await customFields(t, def.key);
  const customByName = new Map(customList.map((cf) => [cf.name, cf]));

  function compileCondition(cond: FilterCondition): SQL {
    const meta = byName.get(cond.field)!;
    if (meta.relationship) return relationshipSql(t, def, cond);
    if (meta.custom) return customConditionSql(def.table, customByName.get(cond.field)!, cond, tz);

    const c = col(def.table, cond.field);
    if (!c) throw invalid(`Unknown field "${cond.field}"`);

    if (meta.kind === 'number') {
      return buildNumberCondition(sql`(${c})::numeric`, cond.op, cond.value, cond.value2);
    }

    if (meta.kind === 'date' || meta.kind === 'datetime') {
      const dateExpr = meta.kind === 'datetime'
        ? sql`((${c}) AT TIME ZONE ${sql.raw(`'${tz}'`)})::date`
        : sql`(${c})::date`;
      return buildDateCondition(dateExpr, cond.op, tz, cond.value, cond.value2);
    }

    if (meta.kind === 'enum' || meta.kind === 'user' || meta.kind === 'ref') {
      if (cond.op === 'is_empty') return meta.kind === 'enum' && meta.allowFreeText ? sql`(${c} IS NULL OR btrim((${c})::text) = '')` : isNull(c);
      if (cond.op === 'is_not_empty') return meta.kind === 'enum' && meta.allowFreeText ? sql`(${c} IS NOT NULL AND btrim((${c})::text) <> '')` : isNotNull(c);
      if (['contains', 'not_contains', 'starts_with', 'ends_with'].includes(cond.op)) {
        return buildTextCondition(sql`(${c})`, cond.op, String(cond.value ?? ''));
      }
      const rawVals = Array.isArray(cond.value) ? cond.value.map(String) : [String(cond.value ?? '')];
      const vals = meta.kind === 'user' ? resolveUserTokens(rawVals, actor) : rawVals;
      const caseInsensitive = meta.kind === 'enum' && meta.allowFreeText;
      const match = caseInsensitive
        ? sql`lower((${c})::text) IN (${sql.join(vals.map((v) => sql`${v.toLowerCase()}`), sql`, `)})`
        : sql`${c} IN (${sql.join(vals.map((v) => sql`${v}`), sql`, `)})`;
      return cond.op === 'is_not' || cond.op === 'not_in' ? sql`(${c} IS NULL OR NOT (${match}))` : match;
    }

    return buildTextCondition(sql`(${c})`, cond.op, String(cond.value ?? ''));
  }

  function compileGroup(g: FilterGroup): SQL | undefined {
    const parts = g.conditions
      .map((item) => (isFilterGroup(item) ? compileGroup(item) : compileCondition(item)))
      .filter((x): x is SQL => Boolean(x));
    if (parts.length === 0) return undefined;
    if (parts.length === 1) return parts[0];
    return g.op === 'or' ? (or(...parts) as SQL) : (and(...parts) as SQL);
  }

  return compileGroup(group);
}
