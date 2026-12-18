// Stage 7 CRM core: one record engine for school groups, school branches, contacts, leads and deals.
// Every call checks the actor's role scope (all / team / own) on the server, keeps a property
// history of every change, writes the audit log, and uses a recycle bin instead of hard deletes.
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { conflict, forbidden, invalid, notFound, ownerInScope, ownerWhere, requireScope, scopeFor, type Action, type Actor } from './access';
import { columnOverrides, customFields, customSortExpr, customWhere, cleanCustomValue, CUSTOM_PREFIX, CUSTOM_TYPE_LABELS, isCustomName, propsMerge } from './custom-fields';
import { newId } from './ids';
import {
  associations, associationTypes, contacts, deals, dealStageHistory, leads, pipelineStages, pipelines, products,
  propertyHistory, schoolBranches, schoolGroups, users,
} from './schema';
import type { OrgTable, TenantDb } from './tenant';
import { writeAudit } from './users';
import { eventsForChange, recordEvents, type EventSource } from './integrations/events';
import { buildAdvancedWhere } from './filters';
import { syncDealContactsLifecycle, syncLeadContactLifecycle } from './lifecycle';

export type ObjectKey = 'school_group' | 'school_branch' | 'contact' | 'lead' | 'deal';
export const OBJECT_KEYS: ObjectKey[] = ['school_group', 'school_branch', 'contact', 'lead', 'deal'];
export type Row = Record<string, unknown>;
export type ChangeSource = 'ui' | 'import' | 'workflow' | 'api' | 'agent' | 'system';

type FieldType = 'text' | 'email' | 'phone' | 'enum' | 'int' | 'money' | 'date' | 'ref' | 'user' | 'domain';
export interface Field { type: FieldType; max?: number; values?: readonly string[]; suggestions?: readonly string[]; ref?: ObjectKey | 'product' | 'pipeline' | 'stage'; required?: boolean; label: string }

export const DESIGNATIONS = ['Principal', 'School Head', 'Vice Principal', 'HR Head', 'MD', 'CEO', 'Director', 'Trustee', 'Other'] as const;
export const BOARDS = ['CBSE', 'ICSE', 'IB', 'Cambridge', 'State', 'Other'] as const;
export const LIFECYCLE = ['Subscriber', 'Lead', 'Marketing qualified', 'Sales qualified', 'Opportunity', 'Customer', 'Other'] as const;
// The standard disposition list (admins can replace it under Custom fields). The first seven are the original values.
export const CONTACT_DISPOSITIONS = ['New', 'Verified', 'Open', 'In progress', 'Connected', 'Qualified', 'Disqualified', 'Do not contact', 'Attempting', 'Interested', 'Not interested', 'Call back later', 'Wrong contact'] as const;
export const SOURCES = ['Manual', 'Import', 'Scraped', 'Web form', 'Webinar', 'Referral', 'Event', 'Cold outreach', 'Partner', 'API', 'Other'] as const;
export const CURRENCIES = ['INR', 'AED', 'USD'] as const;
export const LEAD_STATUSES = ['new', 'attempting', 'connected', 'qualified', 'disqualified'] as const;

const common: Record<string, Field> = {
  ownerId: { type: 'user', label: 'Owner' },
  originalSource: { type: 'enum', values: SOURCES, label: 'Original source' },
  originalSourceDetail: { type: 'text', max: 255, label: 'Original source detail' },
  latestSource: { type: 'enum', values: SOURCES, label: 'Latest source' },
};

export interface ObjectDef {
  key: ObjectKey;
  table: OrgTable;
  fields: Record<string, Field>;
  search: string[];
  filters: string[];
  title: (r: Row) => string;
}

const DEFS: Record<ObjectKey, ObjectDef> = {
  school_group: {
    key: 'school_group', table: schoolGroups,
    fields: {
      name: { type: 'text', max: 255, required: true, label: 'Group name' },
      headOfficeAddress: { type: 'text', max: 500, label: 'Head office address' },
      websiteDomain: { type: 'domain', label: 'Website' },
      ...common,
    },
    search: ['name', 'websiteDomain'],
    filters: ['ownerId'],
    title: (r) => String(r.name ?? ''),
  },
  school_branch: {
    key: 'school_branch', table: schoolBranches,
    fields: {
      schoolName: { type: 'text', max: 255, required: true, label: 'School name' },
      branchName: { type: 'text', max: 255, label: 'Branch name' },
      schoolGroupId: { type: 'ref', ref: 'school_group', label: 'School group' },
      addressLine1: { type: 'text', max: 255, label: 'Address line 1' },
      addressLine2: { type: 'text', max: 255, label: 'Address line 2' },
      locality: { type: 'text', max: 160, label: 'Locality' },
      city: { type: 'text', max: 120, label: 'City' },
      district: { type: 'text', max: 120, label: 'District' },
      state: { type: 'text', max: 120, label: 'State' },
      pinCode: { type: 'text', max: 10, label: 'PIN code' },
      country: { type: 'text', max: 2, label: 'Country' },
      phone: { type: 'phone', label: 'Phone' },
      websiteDomain: { type: 'domain', label: 'Website' },
      board: { type: 'enum', values: BOARDS, label: 'Board' },
      ...common,
    },
    search: ['schoolName', 'branchName', 'city', 'websiteDomain', 'phone', 'pinCode'],
    filters: ['ownerId', 'schoolGroupId', 'city', 'state', 'board'],
    title: (r) => [r.schoolName, r.branchName].filter(Boolean).join(', '),
  },
  contact: {
    key: 'contact', table: contacts,
    fields: {
      firstName: { type: 'text', max: 120, label: 'First name' },
      lastName: { type: 'text', max: 120, label: 'Last name' },
      email: { type: 'email', label: 'Email' },
      phone: { type: 'phone', label: 'Phone' },
      mobile: { type: 'phone', label: 'Mobile' },
      designation: { type: 'enum', values: DESIGNATIONS, label: 'Designation' },
      lifecycleStage: { type: 'enum', values: LIFECYCLE, label: 'Lifecycle stage' },
      leadStatus: { type: 'text', max: 40, suggestions: CONTACT_DISPOSITIONS, label: 'Disposition' },
      disqualifyReason: { type: 'text', max: 255, label: 'Disqualification reason' },
      primaryBranchId: { type: 'ref', ref: 'school_branch', label: 'Primary school branch' },
      whatsappConsent: { type: 'enum', values: ['unknown', 'opted_in', 'opted_out'], label: 'WhatsApp consent' },
      linkedinUrl: { type: 'text', max: 500, label: 'LinkedIn profile' },
      ...common,
    },
    search: ['firstName', 'lastName', 'email', 'phone', 'mobile'],
    filters: ['ownerId', 'primaryBranchId', 'designation', 'lifecycleStage', 'leadStatus'],
    title: (r) => [r.firstName, r.lastName].filter(Boolean).join(' ') || String(r.email ?? 'Unnamed contact'),
  },
  lead: {
    key: 'lead', table: leads,
    fields: {
      title: { type: 'text', max: 255, required: true, label: 'Title' },
      contactId: { type: 'ref', ref: 'contact', label: 'Contact' },
      branchId: { type: 'ref', ref: 'school_branch', label: 'School branch' },
      productId: { type: 'ref', ref: 'product', label: 'Product of interest' },
      status: { type: 'enum', values: LEAD_STATUSES, label: 'Status' },
      disqualifyReason: { type: 'text', max: 255, label: 'Disqualification reason' },
      ...common,
    },
    search: ['title'],
    filters: ['ownerId', 'status', 'productId', 'contactId', 'branchId'],
    title: (r) => String(r.title ?? ''),
  },
  deal: {
    key: 'deal', table: deals,
    fields: {
      name: { type: 'text', max: 255, required: true, label: 'Deal name' },
      pipelineId: { type: 'ref', ref: 'pipeline', label: 'Pipeline' },
      stageId: { type: 'ref', ref: 'stage', label: 'Stage' },
      amount: { type: 'money', label: 'Amount' },
      currency: { type: 'enum', values: CURRENCIES, label: 'Currency' },
      quantity: { type: 'int', label: 'Quantity' },
      closeDate: { type: 'date', label: 'Close date' },
      lostReason: { type: 'text', max: 255, label: 'Lost reason' },
      ...common,
    },
    search: ['name'],
    filters: ['ownerId', 'pipelineId', 'stageId'],
    title: (r) => String(r.name ?? ''),
  },
};

export function objectDef(key: string): ObjectDef {
  const d = DEFS[key as ObjectKey];
  if (!d) throw notFound('Unknown record type');
  return d;
}

/** Field list for forms (labels, types and allowed values). */
export function objectFields(key: string) {
  const d = objectDef(key);
  return Object.entries(d.fields).map(([name, f]) => ({ name, label: f.label, type: f.type, required: !!f.required, values: f.values ?? null, suggestions: f.suggestions ?? null, ref: f.ref ?? null }));
}

/** Built-in fields (with per-org label/choice/visibility customizations) followed by custom fields ("props.<key>"). */
export async function objectFieldsFor(t: TenantDb, key: string) {
  const d = objectDef(key);
  const [overrides, custom] = await Promise.all([columnOverrides(t, d.key), customFields(t, d.key)]);
  const ovByKey = new Map(overrides.map((o) => [o.key, o]));

  const builtins = objectFields(d.key)
    .map((f) => {
      const ov = ovByKey.get(f.name);
      if (ov?.archived) return null;
      return {
        ...f,
        label: ov?.label ?? f.label,
        required: f.required || Boolean(ov?.required),
        values: ov?.options && f.values ? ov.options : f.values,
        suggestions: ov?.options && f.suggestions ? ov.options : f.suggestions,
        helpText: ov?.helpText ?? null,
        custom: false,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const customList = custom.map((f) => ({
    name: f.name, label: f.label, type: f.type, required: f.required, values: f.options, suggestions: null, ref: null, custom: true, helpText: f.helpText, typeLabel: CUSTOM_TYPE_LABELS[f.type],
  }));
  return [...builtins, ...customList];
}

export const col = (table: OrgTable, key: string) => (table as unknown as Record<string, PgColumn>)[key];
/** ORDER BY with empty values first when ascending and last when descending (the order MySQL used). */
export const sortBy = (c: PgColumn | SQL, dir: 'asc' | 'desc') => (dir === 'asc' ? sql`${c} asc nulls first` : sql`${c} desc nulls last`);

/** True when the database refused a row because a unique rule (for example one email per contact) was broken. */
export function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === '23505' || err?.cause?.code === '23505';
}
export const cols = (table: OrgTable) => table as unknown as Record<string, PgColumn> & { id: PgColumn; ownerId: PgColumn; deletedAt: PgColumn };

// ---------------------------------------------------------------- validation

export function normPhone(v: string): string {
  const s = v.replace(/[\s\-().]/g, '');
  const e = /^\d{10}$/.test(s) ? `+91${s}` : /^0\d{10}$/.test(s) ? `+91${s.slice(1)}` : /^91\d{10}$/.test(s) ? `+${s}` : s;
  if (!/^\+[1-9]\d{6,14}$/.test(e)) throw invalid(`"${v}" is not a valid phone number`);
  return e;
}

function normDomain(v: string): string {
  const d = v.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) throw invalid(`"${v}" is not a valid website`);
  return d;
}

async function refExists(t: TenantDb, ref: NonNullable<Field['ref']>, id: string): Promise<boolean> {
  if (ref === 'product') return (await t.count(products, eq(products.id, id))) > 0;
  if (ref === 'pipeline') return (await t.count(pipelines, and(eq(pipelines.id, id), isNull(pipelines.archivedAt)))) > 0;
  if (ref === 'stage') return (await t.count(pipelineStages, and(eq(pipelineStages.id, id), isNull(pipelineStages.archivedAt)))) > 0;
  const tb = DEFS[ref].table;
  return (await t.count(tb, and(eq(cols(tb).id, id), isNull(cols(tb).deletedAt)))) > 0;
}

/** How references are checked: one query per value for screens, cached lookups for imports. */
export interface Resolver {
  ref(ref: NonNullable<Field['ref']>, value: string): Promise<string | null>;
  user(value: string): Promise<string | null>;
}

function dbResolver(t: TenantDb): Resolver {
  return {
    ref: async (ref, v) => ((await refExists(t, ref, v)) ? v : null),
    user: async (v) => {
      const [u] = await t.select(users, eq(users.id, v)).limit(1);
      return u && u.status !== 'deactivated' ? u.id : null;
    },
  };
}

/** Checks and cleans the input for this object; unknown keys are refused. */
export async function clean(t: TenantDb, def: ObjectDef, input: Row, resolver: Resolver = dbResolver(t)): Promise<Row> {
  const out: Row = {};
  const ovByKey = new Map((await columnOverrides(t, def.key)).map((o) => [o.key, o]));
  // Custom fields arrive as "props.<key>" keys, or together as a props object.
  const entries: [string, unknown][] = [];
  for (const [k, raw] of Object.entries(input ?? {})) {
    if (k === 'props') {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Custom fields must be an object');
      for (const [pk, pv] of Object.entries(raw as Row)) entries.push([CUSTOM_PREFIX + pk, pv]);
    } else entries.push([k, raw]);
  }
  for (const [k, raw] of entries) {
    if (isCustomName(k)) {
      const cf = (await customFields(t, def.key)).find((x) => x.name === k);
      if (!cf) throw invalid(`Unknown field "${k.slice(CUSTOM_PREFIX.length)}"`);
      const v = cleanCustomValue(cf, raw);
      if (v === null && cf.required) throw invalid(`${cf.label} is required`);
      out.props = { ...(out.props as Row | undefined), [cf.key]: v };
      continue;
    }
    const f = def.fields[k];
    if (!f) throw invalid(`Unknown field "${k}"`);
    const ov = ovByKey.get(k);
    const fieldLabel = ov?.label ?? f.label;
    const isRequired = f.required || Boolean(ov && !ov.archived && ov.required);
    if (raw === null || raw === undefined || raw === '') {
      if (isRequired) throw invalid(`${fieldLabel} is required`);
      out[k] = null;
      continue;
    }
    const v = typeof raw === 'string' ? raw.trim() : raw;
    switch (f.type) {
      case 'text':
        if (typeof v !== 'string') throw invalid(`${fieldLabel} must be text`);
        if (f.max && v.length > f.max) throw invalid(`${fieldLabel} is longer than ${f.max} characters`);
        if (def.key === 'contact' && k === 'linkedinUrl') { out[k] = normLinkedIn(v, fieldLabel); break; }
        if (def.key === 'contact' && k === 'leadStatus') {
          // Dispositions come from one list, so reports and filters add up. Case and spacing are forgiven.
          const allowed = ov?.options ?? f.suggestions ?? [];
          const hit = allowed.find((x) => x.toLowerCase() === v.replace(/\s+/g, ' ').toLowerCase());
          if (!hit) throw invalid(`${fieldLabel} must be one of: ${allowed.join(', ')}`);
          out[k] = hit;
          break;
        }
        out[k] = v;
        break;
      case 'email':
        if (typeof v !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw invalid(`${fieldLabel} is not a valid email`);
        out[k] = v.toLowerCase();
        break;
      case 'phone':
        out[k] = normPhone(String(v));
        break;
      case 'domain':
        out[k] = normDomain(String(v));
        break;
      case 'enum': {
        const allowed = ov?.options ?? f.values!;
        if (!allowed.includes(String(v))) throw invalid(`${fieldLabel} must be one of: ${allowed.join(', ')}`);
        out[k] = String(v);
        break;
      }
      case 'int': {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0) throw invalid(`${fieldLabel} must be a whole number`);
        out[k] = n;
        break;
      }
      case 'money': {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw invalid(`${fieldLabel} must be a positive amount`);
        out[k] = Math.round(n * 100) / 100;
        break;
      }
      case 'date':
        if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw invalid(`${fieldLabel} must be a date (YYYY-MM-DD)`);
        out[k] = v;
        break;
      case 'user': {
        const id = await resolver.user(String(v));
        if (!id) throw invalid(`${fieldLabel} must be an active user`);
        out[k] = id;
        break;
      }
      case 'ref': {
        const id = await resolver.ref(f.ref!, String(v));
        if (!id) throw invalid(`${fieldLabel} "${v}" was not found`);
        out[k] = id;
        break;
      }
    }
  }
  if (out.country && typeof out.country === 'string') out.country = out.country.toUpperCase();
  return out;
}

// ---------------------------------------------------------------- reading

export interface ListOptions {
  q?: string; limit?: number; offset?: number; sort?: string; dir?: 'asc' | 'desc';
  filters?: Record<string, string | undefined>; advancedFilter?: unknown; deleted?: boolean;
}

/**
 * The WHERE clause for a record table: not deleted (or only deleted), inside the actor's scope for the
 * action, matching the search and filters, and limited to `ids` when given. Used by lists, export and bulk edit.
 */
export async function listWhere(t: TenantDb, actor: Actor, def: ObjectDef, opts: ListOptions & { ids?: string[] }, action: Action): Promise<SQL> {
  const c = cols(def.table);
  const scope = await requireScope(t, actor, def.key, action);
  const parts: (SQL | undefined)[] = [opts.deleted ? isNotNull(c.deletedAt) : isNull(c.deletedAt), await ownerWhere(t, actor, scope, c.ownerId)];
  if (action !== 'view' && !opts.deleted) parts.push(await ownerWhere(t, actor, await requireScope(t, actor, def.key, 'view'), c.ownerId));
  if (opts.ids) parts.push(opts.ids.length ? inArray(c.id, opts.ids) : eq(c.id, '-'));
  const q = opts.q?.trim();
  if (q) {
    const term = `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    const digits = q.replace(/\D/g, '');
    const phoneCols = def.search.filter((s) => ['phone', 'mobile'].includes(s));
    parts.push(or(...def.search.map((s) => ilike(col(def.table, s), term)), ...(digits.length >= 6 ? phoneCols.map((s) => ilike(col(def.table, s), `%${digits.slice(-10)}%`)) : [])));
  }
  for (const [k, v] of Object.entries(opts.filters ?? {})) {
    if (v === undefined || v === '') continue;
    if (isCustomName(k)) {
      const cf = (await customFields(t, def.key)).find((x) => x.name === k);
      if (!cf) throw invalid(`Cannot filter on "${k}"`);
      parts.push(customWhere(def.table, cf, String(v)));
      continue;
    }
    if (!def.filters.includes(k)) throw invalid(`Cannot filter on "${k}"`);
    const resolved = k === 'ownerId' && v === '__me__' ? actor.userId : v;
    parts.push(resolved === 'none' ? isNull(col(def.table, k)) : eq(col(def.table, k), resolved));
  }
  if (opts.advancedFilter) {
    const adv = await buildAdvancedWhere(t, actor, def, opts.advancedFilter);
    if (adv) parts.push(adv);
  }
  return and(...parts.filter(Boolean)) as SQL;
}

/** Record table: search, filter, sort and page, limited to what the actor's role may see. */
export async function listRecords(t: TenantDb, actor: Actor, key: string, opts: ListOptions = {}) {
  const def = objectDef(key);
  const c = cols(def.table);
  const where = await listWhere(t, actor, def, opts, opts.deleted ? 'delete' : 'view');
  const limit = [25, 50, 100, 200].includes(Number(opts.limit)) ? Number(opts.limit) : 50;
  const offset = Math.max(0, Number(opts.offset) || 0);
  const sortField = opts.sort && isCustomName(opts.sort) ? (await customFields(t, def.key)).find((x) => x.name === opts.sort) : undefined;
  const sortKey = opts.sort && (def.fields[opts.sort] || ['createdAt', 'updatedAt'].includes(opts.sort)) ? opts.sort : 'updatedAt';
  const order = sortBy(sortField ? customSortExpr(def.table, sortField) : col(def.table, sortKey), opts.dir === 'asc' ? 'asc' : 'desc');
  const [rows, total, editScope] = await Promise.all([
    t.select(def.table, where).orderBy(order, asc(c.id)).limit(limit).offset(offset),
    t.count(def.table, where),
    opts.deleted ? Promise.resolve('none' as const) : scopeFor(t, actor, def.key, 'edit'),
  ]);
  const out = (rows as Row[]).map(publicRow);
  if (def.key === 'contact') await addEmailDisposition(t, out);
  const canEdit: Record<string, boolean> = {};
  for (const r of out) canEdit[String(r.id)] = await ownerInScope(t, actor, editScope, r.ownerId as string | null);
  return { rows: out, total, limit, offset, refs: await refsFor(t, out), canEdit };
}

// Use the durable queue result without changing the sales rep's lead disposition.
async function addEmailDisposition(t: TenantDb, rows: Row[]) {
  if (!rows.length) return;
  const result = await t.execute(sql`
    SELECT DISTINCT ON (contact_id) contact_id, CASE
      WHEN m.status = 'failed' AND error LIKE 'Bounced:%' THEN 'Bounced'
      WHEN m.status = 'failed' THEN 'Failed'
      WHEN m.status = 'sent' AND replied_at IS NOT NULL THEN 'Replied'
      WHEN m.status = 'sent' THEN 'Sent'
      WHEN m.status = 'sending' THEN 'Sending' ELSE 'Queued' END AS disposition
    FROM email_messages m
    JOIN email_batches b ON b.id = m.batch_id AND b.org_id = m.org_id
    WHERE m.org_id = ${t.orgId}
      AND contact_id IN (${sql.join(rows.map(r => sql`${r.id}`), sql`, `)})
      AND m.status IN ('sent', 'failed', 'queued', 'sending')
    ORDER BY contact_id, coalesce(m.sent_at, b.started_at, m.created_at) DESC, m.id DESC`);
  const states = new Map(result.rows.map(r => [r.contact_id, r.disposition]));
  for (const row of rows) row.emailDisposition = states.get(row.id) ?? null;
}

export async function getRecord(t: TenantDb, actor: Actor, key: string, id: string) {
  const def = objectDef(key);
  const row = await loadVisible(t, actor, def, id);
  if (def.key === 'contact') await addEmailDisposition(t, [row]);
  const ownerId = row.ownerId as string | null;
  // These reads do not depend on each other, so they go out together (fewer database round trips in a row).
  const [related, canEdit, canDelete] = await Promise.all([
    relatedFor(t, actor, def.key, row),
    scopeFor(t, actor, def.key, 'edit').then((s) => ownerInScope(t, actor, s, ownerId)),
    scopeFor(t, actor, def.key, 'delete').then((s) => ownerInScope(t, actor, s, ownerId)),
  ]);
  return {
    record: row,
    title: def.title(row),
    can: { edit: canEdit, delete: canDelete },
    related,
    refs: await refsFor(t, [row, ...Object.values(related).flatMap((v) => (Array.isArray(v) ? (v as Row[]) : []))]),
  };
}

/** The record if the actor's role lets them see it; otherwise 404 (so its existence is not revealed). */
export async function loadVisible(t: TenantDb, actor: Actor, def: ObjectDef, id: string): Promise<Row> {
  const c = cols(def.table);
  const scope = await requireScope(t, actor, def.key, 'view');
  const [row] = await t.select(def.table, and(eq(c.id, id), isNull(c.deletedAt), await ownerWhere(t, actor, scope, c.ownerId))).limit(1);
  if (!row) throw notFound();
  return publicRow(row as Row);
}

export function publicRow(r: Row): Row {
  const { orgId: _o, ...rest } = r;
  return rest;
}

/** Names for every id a screen needs to show (owners, branches, groups, contacts, products, pipelines, stages). */
export async function refsFor(t: TenantDb, rows: Row[]) {
  const pick = (...keys: string[]) => [...new Set(rows.flatMap((r) => keys.map((k) => r[k]).filter((v): v is string => typeof v === 'string')))];
  const userIds = pick('ownerId', 'createdBy', 'updatedBy', 'changedBy', 'disqualifiedBy');
  const branchIds = pick('primaryBranchId', 'branchId', 'toBranchId');
  const groupIds = pick('schoolGroupId');
  const contactIds = pick('contactId');
  const productIds = pick('productId');
  const dealIds = pick('convertedDealId');
  const [us, bs, gs, cs, ps, ds, pls, sts] = await Promise.all([
    userIds.length ? t.select(users, inArray(users.id, userIds)) : [],
    branchIds.length ? t.select(schoolBranches, inArray(schoolBranches.id, branchIds)) : [],
    groupIds.length ? t.select(schoolGroups, inArray(schoolGroups.id, groupIds)) : [],
    contactIds.length ? t.select(contacts, inArray(contacts.id, contactIds)) : [],
    productIds.length ? t.select(products, inArray(products.id, productIds)) : [],
    dealIds.length ? t.select(deals, inArray(deals.id, dealIds)) : [],
    t.select(pipelines),
    t.select(pipelineStages),
  ]);
  const m = <T,>(list: T[], f: (x: T) => [string, string]) => Object.fromEntries(list.map(f));
  return {
    users: m(us, (u) => [u.id, u.name]),
    school_branch: m(bs, (b) => [b.id, DEFS.school_branch.title(b as Row)]),
    school_group: m(gs, (g) => [g.id, g.name]),
    contact: m(cs, (c) => [c.id, DEFS.contact.title(c as Row)]),
    product: m(ps, (p) => [p.id, p.name]),
    deal: m(ds, (d) => [d.id, d.name]),
    pipeline: m(pls, (p) => [p.id, p.name]),
    stage: m(sts, (s) => [s.id, s.name]),
  };
}

/** Linked records shown on the right of a record page. Deals are limited to what the actor may see. */
async function relatedFor(t: TenantDb, actor: Actor, key: ObjectKey, row: Row): Promise<Record<string, unknown>> {
  const id = row.id as string;
  const links = async (where: SQL) => t.select(associations, and(where, isNull(associations.deletedAt)));
  const live = async <T extends OrgTable>(tb: T, objectKey: ObjectKey, where: SQL) => {
    const scope = await scopeFor(t, actor, objectKey, 'view');
    if (scope === 'none') return [];
    return t.select(tb, and(where, isNull(cols(tb).deletedAt), await ownerWhere(t, actor, scope, cols(tb).ownerId))).limit(50);
  };
  const visibleDeals = async (ids: string[]) => ids.length
    ? ((await live(deals, 'deal', inArray(deals.id, ids))) as Row[]).sort((a, b) => (b.updatedAt as Date).getTime() - (a.updatedAt as Date).getTime()).map((d) => publicRow(d))
    : [];
  const types = await t.select(associationTypes);
  const label = (typeId: string) => types.find((x) => x.id === typeId)?.label ?? '';

  if (key === 'school_group') {
    const branches = (await live(schoolBranches, 'school_branch', eq(schoolBranches.schoolGroupId, id))) as Row[];
    const branchIds = branches.map((b) => b.id as string);
    const dealLinks = await links(or(and(eq(associations.toType, 'school_group'), eq(associations.toId, id)), branchIds.length ? and(eq(associations.toType, 'school_branch'), inArray(associations.toId, branchIds)) : undefined) as SQL);
    const branchContacts = branchIds.length ? ((await live(contacts, 'contact', inArray(contacts.primaryBranchId, branchIds))) as Row[]) : [];
    return { branches: branches.map(publicRow), contacts: branchContacts.map(publicRow), deals: await visibleDeals([...new Set(dealLinks.filter((l) => l.fromType === 'deal').map((l) => l.fromId))]) };
  }
  if (key === 'school_branch') {
    const dealLinks = await links(and(eq(associations.fromType, 'deal'), eq(associations.toType, 'school_branch'), eq(associations.toId, id)) as SQL);
    const otherContacts = await links(and(eq(associations.fromType, 'contact'), eq(associations.toType, 'school_branch'), eq(associations.toId, id)) as SQL);
    const cs = (await live(contacts, 'contact', or(eq(contacts.primaryBranchId, id), otherContacts.length ? inArray(contacts.id, otherContacts.map((l) => l.fromId)) : undefined) as SQL)) as Row[];
    return {
      contacts: cs.map((c) => ({ ...publicRow(c), linkLabel: c.primaryBranchId === id ? 'Primary' : label(otherContacts.find((l) => l.fromId === c.id)?.associationTypeId ?? '') })),
      leads: ((await live(leads, 'lead', eq(leads.branchId, id))) as Row[]).map(publicRow),
      deals: await visibleDeals(dealLinks.map((l) => l.fromId)),
    };
  }
  if (key === 'contact') {
    const dealLinks = await links(and(eq(associations.fromType, 'deal'), eq(associations.toType, 'contact'), eq(associations.toId, id)) as SQL);
    const branchLinks = await links(and(eq(associations.fromType, 'contact'), eq(associations.fromId, id)) as SQL);
    const otherBranches = branchLinks.length ? ((await live(schoolBranches, 'school_branch', inArray(schoolBranches.id, branchLinks.map((l) => l.toId)))) as Row[]) : [];
    return {
      branches: otherBranches.map((b) => ({ ...publicRow(b), linkId: branchLinks.find((l) => l.toId === b.id)?.id, linkLabel: label(branchLinks.find((l) => l.toId === b.id)?.associationTypeId ?? '') })),
      leads: ((await live(leads, 'lead', eq(leads.contactId, id))) as Row[]).map(publicRow),
      deals: (await visibleDeals(dealLinks.map((l) => l.fromId))).map((d) => ({ ...d, linkLabel: label(dealLinks.find((l) => l.fromId === d.id)?.associationTypeId ?? '') })),
    };
  }
  if (key === 'lead') {
    return { deals: await visibleDeals(row.convertedDealId ? [row.convertedDealId as string] : []) };
  }
  // deal
  const out = await links(and(eq(associations.fromType, 'deal'), eq(associations.fromId, id)) as SQL);
  const bIds = out.filter((l) => l.toType === 'school_branch').map((l) => l.toId);
  const cIds = out.filter((l) => l.toType === 'contact').map((l) => l.toId);
  const gIds = out.filter((l) => l.toType === 'school_group').map((l) => l.toId);
  const withLink = (r: Row) => { const l = out.find((x) => x.toId === r.id); return { ...publicRow(r), linkId: l?.id, linkLabel: label(l?.associationTypeId ?? ''), isPrimary: l?.isPrimary ?? false }; };
  return {
    branches: bIds.length ? ((await live(schoolBranches, 'school_branch', inArray(schoolBranches.id, bIds))) as Row[]).map(withLink) : [],
    contacts: cIds.length ? ((await live(contacts, 'contact', inArray(contacts.id, cIds))) as Row[]).map(withLink) : [],
    groups: gIds.length ? ((await live(schoolGroups, 'school_group', inArray(schoolGroups.id, gIds))) as Row[]).map(withLink) : [],
    stageHistory: await t.select(dealStageHistory, eq(dealStageHistory.dealId, id)).orderBy(asc(dealStageHistory.enteredAt)),
  };
}

/** Possible duplicates before creating a contact (email or phone) or a branch (website or name + PIN). */
export async function findDuplicates(t: TenantDb, actor: Actor, key: string, input: Row) {
  const def = objectDef(key);
  const scope = await requireScope(t, actor, def.key, 'view');
  const c = cols(def.table);
  const conds: SQL[] = [];
  if (def.key === 'contact') {
    if (input.email) conds.push(eq(contacts.email, String(input.email).trim().toLowerCase()));
    for (const k of ['phone', 'mobile']) {
      if (!input[k]) continue;
      try { const p = normPhone(String(input[k])); conds.push(eq(contacts.phone, p), eq(contacts.mobile, p)); } catch { /* not a phone yet */ }
    }
  } else if (def.key === 'school_branch' || def.key === 'school_group') {
    if (input.websiteDomain) { try { conds.push(eq(c.websiteDomain, normDomain(String(input.websiteDomain)))); } catch { /* not a domain yet */ } }
    if (def.key === 'school_branch' && input.schoolName && input.pinCode) conds.push(and(eq(schoolBranches.schoolName, String(input.schoolName).trim()), eq(schoolBranches.pinCode, String(input.pinCode).trim())) as SQL);
  }
  if (conds.length === 0) return [];
  const rows = (await t.select(def.table, and(isNull(c.deletedAt), or(...conds))).limit(10)) as Row[];
  // A match the person may not see is still reported, so they do not create a duplicate, but without its name or
  // id (audit finding: duplicate checks showed names of records outside the person's scope).
  const out: { id: string | null; title: string; owner?: string | null }[] = [];
  for (const r of rows) {
    if (await ownerInScope(t, actor, scope, r.ownerId as string | null)) out.push({ id: r.id as string, title: def.title(r) });
    else out.push({ id: null, title: `a ${def.key === 'contact' ? 'contact' : 'record'} owned by someone outside your team` });
  }
  return out;
}

// ---------------------------------------------------------------- writing

/** Records the integration events for one change, inside the change's transaction (see integrations/events.ts). */
async function emit(tx: TenantDb, def: ObjectDef, kind: 'created' | 'updated' | 'deleted' | 'restored', id: string, before: Row | null, source: EventSource, actorId: string) {
  const [after] = (await tx.select(def.table, eq(cols(def.table).id, id)).limit(1)) as Row[];
  if (after) await recordEvents(tx, eventsForChange(def.key, kind, before, after, source, actorId));
}

interface WriteOpts {
  source?: ChangeSource;
  /** The record's updatedAt as the person's screen last saw it. When given and the record has changed since, the save is
   *  refused with 409 instead of silently overwriting the newer change (optimistic concurrency, audit finding AUD-C1). */
  expectedUpdatedAt?: string;
  /** The person saw the possible-duplicate warning and chose to create the record anyway. */
  allowDuplicate?: boolean;
}

export const DUPLICATE_MOBILE = 'A contact with this mobile number already exists';

export const STALE_MESSAGE = 'Someone else saved changes to this record after you opened it, so your changes were not saved. Copy anything you need, then reopen the record to see the latest version.';

function checkVersion(current: Row, expected: string | undefined) {
  if (!expected) return;
  const at = current.updatedAt instanceof Date ? current.updatedAt.getTime() : Date.parse(String(current.updatedAt));
  const want = Date.parse(expected);
  if (Number.isNaN(want)) throw invalid('The record version sent with this save is not a valid date');
  if (at !== want) throw conflict(STALE_MESSAGE, { stale: true, updatedAt: new Date(at).toISOString(), updatedBy: current.updatedBy ?? null });
}

export async function createRecord(t: TenantDb, actor: Actor, key: string, input: Row, opts: WriteOpts = {}) {
  const def = objectDef(key);
  const scope = await requireScope(t, actor, def.key, 'create');
  // Deals take a primary branch and contacts as links; other records keep branchId as a normal field.
  const { contactIds, branchId, ...dealFields } = input ?? {};
  const data = await clean(t, def, def.key === 'deal' ? dealFields : input ?? {});
  const ovByKey = new Map((await columnOverrides(t, def.key)).map((o) => [o.key, o]));
  for (const [k, f] of Object.entries(def.fields)) {
    const ov = ovByKey.get(k);
    const req = f.required || Boolean(ov && !ov.archived && ov.required);
    if (req && (data[k] === undefined || data[k] === null)) throw invalid(`${ov?.label ?? f.label} is required`);
  }
  await checkRequiredCustom(t, def.key, data);
  if (data.ownerId === undefined) data.ownerId = actor.userId;
  if (!(await ownerInScope(t, actor, scope, data.ownerId as string | null))) throw forbidden('You can only create records you own');
  if (def.key === 'contact' && !data.firstName && !data.lastName && !data.email) throw invalid('Enter a name or an email');
  const now = new Date();
  if (def.key === 'lead') await checkLeadStatus(data, {}, actor.userId, now);
  if (def.key === 'contact') await checkContactDisposition(data, {}, actor.userId, now);
  const dealPrep = def.key === 'deal' ? await prepareDeal(t, data, null) : null;
  const id = newId();
  await t.transaction(async (tx) => {
    // A contact with no email is identified by its mobile number. Two people adding the same one at the same moment
    // must not both succeed (audit AUD-C3): the lock makes the second wait for the first, then see it.
    if (def.key === 'contact' && data.mobile && !data.email && !opts.allowDuplicate) {
      await tx.lock(`contact-mobile:${data.mobile}`);
      const same = (await tx.select(contacts, and(eq(contacts.mobile, String(data.mobile)), isNull(contacts.deletedAt)) as SQL).limit(5)) as Row[];
      if (same.length) throw conflict(DUPLICATE_MOBILE, { duplicates: same.map((r) => ({ id: r.id, title: def.title(r) })) });
    }
    try {
      await tx.insert(def.table, { ...data, id, originalSource: data.originalSource ?? (opts.source === 'import' ? 'Import' : opts.source === 'api' ? 'API' : 'Manual'), createdBy: actor.userId, updatedBy: actor.userId, createdAt: now, updatedAt: now });
    } catch (e) { throw duplicateError(e, def.key); }
    if (def.key === 'deal') {
      await tx.insert(dealStageHistory, { id: newId(), dealId: id, pipelineId: data.pipelineId, toStageId: data.stageId, enteredAt: now, changedBy: actor.userId });
      if (branchId) await linkInTx(tx, actor, 'deal', id, '00000000-0000-7000-8000-000000000611', String(branchId), true);
      for (const cid of Array.isArray(contactIds) ? contactIds : []) await linkInTx(tx, actor, 'deal', id, '00000000-0000-7000-8000-000000000625', String(cid), false);
      if (opts.source !== 'workflow' && dealPrep) await syncDealContactsLifecycle(tx, { dealId: id, stageState: dealPrep.state, reason: 'deal.created', actorId: actor.userId });
    }
    if (def.key === 'lead' && opts.source !== 'workflow' && data.contactId) {
      await syncLeadContactLifecycle(tx, { contactId: String(data.contactId), leadStatus: String(data.status ?? 'new'), reason: 'lead.created', actorId: actor.userId });
    }
    if (def.key === 'school_branch' && data.schoolGroupId) await recountBranches(tx, [data.schoolGroupId as string]);
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'record.create', objectType: def.key, recordId: id, details: { title: def.title(data), source: opts.source ?? 'ui' } });
    await emit(tx, def, 'created', id, null, opts.source ?? 'ui', actor.userId);
  });
  return id;
}

export async function updateRecord(t: TenantDb, actor: Actor, key: string, id: string, input: Row, opts: WriteOpts = {}) {
  const def = objectDef(key);
  const before = await loadVisible(t, actor, def, id);
  checkVersion(before, opts.expectedUpdatedAt);
  const scope = await scopeFor(t, actor, def.key, 'edit');
  if (!(await ownerInScope(t, actor, scope, before.ownerId as string | null))) throw forbidden('You cannot edit this record');
  const data = await clean(t, def, input);
  if ('originalSource' in data || 'originalSourceDetail' in data) {
    if ((await scopeFor(t, actor, def.key, 'manage')) === 'none') throw forbidden('Only an admin can change the original source');
  }
  if ('ownerId' in data && !(await ownerInScope(t, actor, scope, data.ownerId as string | null))) throw forbidden('You cannot give this record to that owner');
  const now = new Date();
  if (def.key === 'contact') {
    const merged = { ...before, ...data };
    if (!merged.firstName && !merged.lastName && !merged.email) throw invalid('Enter a name or an email');
    await checkContactDisposition(data, before, actor.userId, now);
    if ('lifecycleStage' in data && !(await canMoveLifecycleBack(t, actor))) checkLifecycleForward(before.lifecycleStage as string | null, data.lifecycleStage as string | null);
    // A verified record stops being verified once someone changes what was checked.
    if (before.verifiedAt && VERIFIED_FIELDS.some((k) => k in data && JSON.stringify(data[k] ?? null) !== JSON.stringify(normalise(before[k])))) {
      data.verifiedAt = null; data.verifiedBy = null;
    }
  }
  if (def.key === 'lead') {
    if ('status' in data && before.convertedDealId && data.status !== 'qualified') throw conflict('This lead was converted to a deal and stays qualified');
    await checkLeadStatus(data, before, actor.userId, now);
  }
  const dealPrep = def.key === 'deal' ? await prepareDeal(t, data, before) : null;
  const stageMove = dealPrep?.moved ?? false;
  const { props: propsPatch, ...plain } = data as Row & { props?: Row };
  const beforeProps = (before.props ?? {}) as Row;
  const propChanges = Object.entries(propsPatch ?? {}).filter(([k, v]) => JSON.stringify(v ?? null) !== JSON.stringify(beforeProps[k] ?? null));
  const changed = Object.keys(plain).filter((k) => JSON.stringify(plain[k] ?? null) !== JSON.stringify(normalise(before[k])));
  if (changed.length === 0 && propChanges.length === 0) return { changed: [], updatedAt: normalise(before.updatedAt) as string };
  await t.transaction(async (tx) => {
    // Checked again under a row lock, so two saves from the same old screen cannot both pass the check above.
    if (opts.expectedUpdatedAt) {
      const [locked] = (await tx.select(def.table, eq(cols(def.table).id, id)).for('update').limit(1)) as Row[];
      if (locked) checkVersion(locked, opts.expectedUpdatedAt);
    }
    const set: Row = { updatedBy: actor.userId, updatedAt: now };
    for (const k of changed) set[k] = plain[k];
    for (const k of ['probability', 'amountInr', 'stageEnteredAt', 'closedAt', 'disqualifiedBy', 'disqualifiedAt', 'verifiedAt', 'verifiedBy']) if (k in plain) set[k] = plain[k];
    if (propChanges.length) set.props = propsMerge(def.table, Object.fromEntries(propChanges));
    try { await tx.update(def.table, set, eq(cols(def.table).id, id)); } catch (e) { throw duplicateError(e, def.key); }
    await tx.insert(propertyHistory, [
      ...changed.map((k) => ({ objectType: def.key, recordId: id, propertyKey: k, oldValue: normalise(before[k]) ?? null, newValue: plain[k] ?? null, changedBy: actor.userId, changeSource: opts.source ?? 'ui', changedAt: now })),
      ...propChanges.map(([k, v]) => ({ objectType: def.key, recordId: id, propertyKey: CUSTOM_PREFIX + k, oldValue: beforeProps[k] ?? null, newValue: v ?? null, changedBy: actor.userId, changeSource: opts.source ?? 'ui', changedAt: now })),
    ]);
    if (stageMove) {
      await tx.update(dealStageHistory, { exitedAt: now }, and(eq(dealStageHistory.dealId, id), isNull(dealStageHistory.exitedAt)) as SQL);
      await tx.insert(dealStageHistory, { id: newId(), dealId: id, pipelineId: data.pipelineId ?? before.pipelineId, fromStageId: before.stageId, toStageId: data.stageId, enteredAt: now, changedBy: actor.userId });
      if (opts.source !== 'workflow' && dealPrep) await syncDealContactsLifecycle(tx, { dealId: id, stageState: dealPrep.state, reason: 'deal.stage_changed', actorId: actor.userId });
    }
    if (def.key === 'lead' && opts.source !== 'workflow' && (changed.includes('status') || changed.includes('contactId'))) {
      const cid = (changed.includes('contactId') ? plain.contactId : before.contactId) as string | null;
      const st = String(changed.includes('status') ? plain.status : before.status);
      if (cid) await syncLeadContactLifecycle(tx, { contactId: cid, leadStatus: st, reason: 'lead.updated', actorId: actor.userId });
    }
    if (def.key === 'school_branch' && changed.includes('schoolGroupId')) await recountBranches(tx, [before.schoolGroupId as string, data.schoolGroupId as string].filter(Boolean));
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'record.update', objectType: def.key, recordId: id, details: { fields: [...changed, ...propChanges.map(([k]) => CUSTOM_PREFIX + k)], source: opts.source ?? 'ui' } });
    await emit(tx, def, 'updated', id, before, opts.source ?? 'ui', actor.userId);
  });
  return { changed: [...changed, ...propChanges.map(([k]) => CUSTOM_PREFIX + k)], updatedAt: now.toISOString() };
}

// ---------------------------------------------------------------- lifecycle and verification rules

/** What a person checks before marking a contact verified; changing any of these clears the mark. */
export const VERIFIED_FIELDS = ['firstName', 'lastName', 'email', 'mobile', 'phone', 'primaryBranchId', 'ownerId', 'lifecycleStage', 'leadStatus', 'originalSource'];

/** Lifecycle stages move forward (Subscriber → Customer). "Other" sits outside the order. Admins may move back. */
export function checkLifecycleForward(from: string | null, to: string | null) {
  if (!from || !to || from === to || from === 'Other' || to === 'Other') return;
  const order = LIFECYCLE as readonly string[];
  if (order.indexOf(to) < order.indexOf(from)) {
    throw invalid(`The lifecycle stage cannot move back from ${from} to ${to}. Ask a CRM admin if this is a correction.`);
  }
}
async function canMoveLifecycleBack(t: TenantDb, actor: Actor) { return (await scopeFor(t, actor, 'contact', 'manage')) !== 'none'; }

/** A LinkedIn profile or company page, stored as https://www.linkedin.com/in/<slug> (or /company/<slug>). */
export function normLinkedIn(raw: string, label = 'LinkedIn profile') {
  const m = raw.trim().match(/^(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/(in|pub|company)\/([^/?#\s]+)\/?(?:[?#].*)?$/i);
  if (!m) throw invalid(`${label} must be a LinkedIn link like linkedin.com/in/name`);
  return `https://www.linkedin.com/${m[1]!.toLowerCase()}/${decodeURIComponent(m[2]!).replace(/[^A-Za-z0-9\-_%.]/g, '')}`;
}

/** Moves a record to the recycle bin (kept 90 days, FR-RC-7). */
const PLURAL: Record<ObjectKey, [string, string]> = {
  school_group: ['school group', 'school groups'], school_branch: ['school branch', 'school branches'],
  contact: ['contact', 'contacts'], lead: ['lead', 'leads'], deal: ['deal', 'deals'],
};

/** Live records that point at this one (by a field or a link), counted by type. */
export async function linkedRecords(t: TenantDb, key: ObjectKey, id: string): Promise<Partial<Record<ObjectKey, number>>> {
  const out: Partial<Record<ObjectKey, number>> = {};
  const add = (k: ObjectKey, n: number) => { if (n) out[k] = (out[k] ?? 0) + n; };
  if (key === 'contact') add('lead', await t.count(leads, and(eq(leads.contactId, id), isNull(leads.deletedAt)) as SQL));
  if (key === 'school_branch') {
    add('contact', await t.count(contacts, and(eq(contacts.primaryBranchId, id), isNull(contacts.deletedAt)) as SQL));
    add('lead', await t.count(leads, and(eq(leads.branchId, id), isNull(leads.deletedAt)) as SQL));
  }
  if (key === 'school_group') add('school_branch', await t.count(schoolBranches, and(eq(schoolBranches.schoolGroupId, id), isNull(schoolBranches.deletedAt)) as SQL));
  // Links (for example deals linked to a branch or contact).
  const links = await t.select(associations, and(isNull(associations.deletedAt), or(and(eq(associations.toType, key), eq(associations.toId, id)), and(eq(associations.fromType, key), eq(associations.fromId, id)))) as SQL);
  const other = new Map<ObjectKey, Set<string>>();
  for (const l of links) {
    const [k, oid] = l.toType === key && l.toId === id ? [l.fromType, l.fromId] : [l.toType, l.toId];
    if (!OBJECT_KEYS.includes(k as ObjectKey)) continue;
    if (!other.has(k as ObjectKey)) other.set(k as ObjectKey, new Set());
    other.get(k as ObjectKey)!.add(oid);
  }
  for (const [k, ids] of other) {
    const d = objectDef(k);
    const c = cols(d.table);
    add(k, await t.count(d.table, and(inArray(c.id, [...ids]), isNull(c.deletedAt)) as SQL));
  }
  return out;
}

export function linkedSummary(linked: Partial<Record<ObjectKey, number>>): string {
  const parts = Object.entries(linked).map(([k, n]) => `${n} ${PLURAL[k as ObjectKey][n === 1 ? 0 : 1]}`);
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * Moves a record to the recycle bin. If other live records point at it (a contact's leads, a branch's contacts...),
 * the delete is refused with 409 and the counts, unless `confirmLinked` says the person has seen them (audit AUD-D4:
 * deleting gave no warning and left those records pointing at a record in the bin). The links are kept, so a restore
 * puts everything back as it was.
 */
export async function deleteRecord(t: TenantDb, actor: Actor, key: string, id: string, opts: { confirmLinked?: boolean } = {}) {
  const def = objectDef(key);
  const before = await loadVisible(t, actor, def, id);
  const scope = await scopeFor(t, actor, def.key, 'delete');
  if (!(await ownerInScope(t, actor, scope, before.ownerId as string | null))) throw forbidden('You cannot delete this record');
  if (!opts.confirmLinked) {
    const linked = await linkedRecords(t, def.key, id);
    if (Object.keys(linked).length) {
      throw conflict(`This ${PLURAL[def.key][0]} is linked to ${linkedSummary(linked)}. They will still point at it while it is in the recycle bin.`, { linked });
    }
  }
  await t.transaction(async (tx) => {
    await tx.update(def.table, { deletedAt: new Date(), updatedBy: actor.userId }, eq(cols(def.table).id, id));
    if (def.key === 'school_branch' && before.schoolGroupId) await recountBranches(tx, [before.schoolGroupId as string]);
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'record.delete', objectType: def.key, recordId: id, details: { title: def.title(before) } });
    await emit(tx, def, 'deleted', id, before, 'ui', actor.userId);
  });
}

export async function restoreRecord(t: TenantDb, actor: Actor, key: string, id: string) {
  const def = objectDef(key);
  const c = cols(def.table);
  const scope = await requireScope(t, actor, def.key, 'delete');
  const [row] = (await t.select(def.table, and(eq(c.id, id), isNotNull(c.deletedAt))).limit(1)) as Row[];
  if (!row || !(await ownerInScope(t, actor, scope, row.ownerId as string | null))) throw notFound();
  await t.transaction(async (tx) => {
    try { await tx.update(def.table, { deletedAt: null, updatedBy: actor.userId }, eq(c.id, id)); } catch (e) { throw duplicateError(e, def.key); }
    if (def.key === 'school_branch' && row.schoolGroupId) await recountBranches(tx, [row.schoolGroupId as string]);
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'record.restore', objectType: def.key, recordId: id });
    await emit(tx, def, 'restored', id, row, 'ui', actor.userId);
  });
}

/** Who changed what and when, for the record page. */
export async function recordHistory(t: TenantDb, actor: Actor, key: string, id: string) {
  const def = objectDef(key);
  await loadVisible(t, actor, def, id);
  const rows = await t.select(propertyHistory, and(eq(propertyHistory.objectType, def.key), eq(propertyHistory.recordId, id)) as SQL).orderBy(desc(propertyHistory.changedAt)).limit(200);
  return { rows, refs: await refsFor(t, rows as unknown as Row[]) };
}

/** A new record needs every required custom field; empty ones are left out of props. */
export async function checkRequiredCustom(t: TenantDb, key: ObjectKey, data: Row) {
  const props = Object.fromEntries(Object.entries((data.props ?? {}) as Row).filter(([, v]) => v !== null && v !== undefined));
  for (const f of await customFields(t, key)) if (f.required && props[f.key] === undefined) throw invalid(`${f.label} is required`);
  data.props = props;
}

export function normalise(v: unknown) {
  if (v instanceof Date) return v.toISOString();
  return v === undefined ? null : v;
}

export function duplicateError(e: unknown, key: ObjectKey): Error {
  if (isUniqueViolation(e)) {
    return conflict(key === 'contact' ? 'A contact with this email already exists' : 'This school branch already exists (same name, branch and PIN code)');
  }
  return e as Error;
}

export async function checkLeadStatus(data: Row, before: Row, actorId?: string, now = new Date()) {
  const status = (data.status ?? before.status) as string | undefined;
  const reason = 'disqualifyReason' in data ? data.disqualifyReason : before.disqualifyReason;
  if (status === 'disqualified' && !reason) throw invalid('Give a reason for disqualifying this lead');
  if (status === 'disqualified' && before.status !== 'disqualified') {
    data.disqualifiedBy = actorId ?? null;
    data.disqualifiedAt = now;
  } else if (before.status === 'disqualified' && 'status' in data && data.status !== 'disqualified') {
    data.disqualifiedBy = null;
    data.disqualifiedAt = null;
    if (!('disqualifyReason' in data)) data.disqualifyReason = null;
  }
}

export async function checkContactDisposition(data: Row, before: Row, actorId?: string, now = new Date()) {
  if (typeof data.leadStatus === 'string' && /^disqualified$/i.test(data.leadStatus.trim())) {
    data.leadStatus = 'Disqualified';
  }
  const status = ('leadStatus' in data ? data.leadStatus : before.leadStatus) as string | null | undefined;
  const isDisq = String(status ?? '').trim().toLowerCase() === 'disqualified';
  const wasDisq = String(before.leadStatus ?? '').trim().toLowerCase() === 'disqualified';
  const reason = 'disqualifyReason' in data ? data.disqualifyReason : before.disqualifyReason;
  if (isDisq && !reason) throw invalid('Give a reason for disqualifying this contact');
  if (isDisq && (!wasDisq || !before.disqualifiedAt)) {
    data.disqualifiedBy = actorId ?? null;
    data.disqualifiedAt = now;
  } else if (wasDisq && 'leadStatus' in data && !isDisq) {
    data.disqualifiedBy = null;
    data.disqualifiedAt = null;
    if (!('disqualifyReason' in data)) data.disqualifyReason = null;
  }
}

/** Explicit disqualification action for contacts and leads (records reason, actor, timestamp, and audit trail). */
export async function disqualifyRecord(t: TenantDb, actor: Actor, key: string, id: string, reason: string) {
  if (key !== 'contact' && key !== 'lead') throw invalid('Only contacts and leads can be disqualified');
  const trimmed = String(reason ?? '').trim();
  if (!trimmed || trimmed.length > 255) throw invalid('Give a reason (up to 255 characters)');
  const input: Row = key === 'lead'
    ? { status: 'disqualified', disqualifyReason: trimmed }
    : { leadStatus: 'Disqualified', disqualifyReason: trimmed };
  const res = await updateRecord(t, actor, key, id, input);
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: `${key}.disqualify`, objectType: key, recordId: id, details: { reason: trimmed } });
  return res;
}

/** Explicit requalification action for disqualified contacts and leads. */
export async function requalifyRecord(t: TenantDb, actor: Actor, key: string, id: string, nextStatus?: string) {
  if (key !== 'contact' && key !== 'lead') throw invalid('Only contacts and leads can be requalified');
  const def = objectDef(key);
  const current = await loadVisible(t, actor, def, id);
  if (key === 'lead') {
    if (current.status !== 'disqualified') throw conflict('This lead is not disqualified');
    const target = nextStatus && ['new', 'attempting', 'connected'].includes(nextStatus) ? nextStatus : 'new';
    const res = await updateRecord(t, actor, key, id, { status: target, disqualifyReason: null });
    await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'lead.requalify', objectType: 'lead', recordId: id, details: { status: target } });
    return res;
  }
  if (String(current.leadStatus ?? '').toLowerCase() !== 'disqualified' && !current.disqualifiedAt) {
    throw conflict('This contact is not disqualified');
  }
  const target = nextStatus?.trim() && !/^disqualified$/i.test(nextStatus.trim()) ? nextStatus.trim() : 'Open';
  const res = await updateRecord(t, actor, key, id, { leadStatus: target, disqualifyReason: null });
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'contact.requalify', objectType: 'contact', recordId: id, details: { leadStatus: target } });
  return res;
}

export async function recountBranches(t: TenantDb, groupIds: string[]) {
  for (const g of new Set(groupIds)) {
    const n = await t.count(schoolBranches, and(eq(schoolBranches.schoolGroupId, g), isNull(schoolBranches.deletedAt)) as SQL);
    await t.update(schoolGroups, { branchCount: n }, eq(schoolGroups.id, g));
  }
}

/**
 * Deal rules (FR-DL-3 and PRD section 3): stage belongs to the pipeline, probability comes from the
 * stage, Closed lost needs a reason, Closed won needs amount and close date, INR amount kept up to date.
 * Returns { moved, state } when the deal changes stage or initializes.
 */
async function prepareDeal(t: TenantDb, data: Row, before: Row | null): Promise<{ moved: boolean; state: 'open' | 'won' | 'lost' }> {
  const pipelineId = (data.pipelineId ?? before?.pipelineId) as string | undefined;
  let stageId = (data.stageId ?? before?.stageId) as string | undefined;
  if (!pipelineId) throw invalid('Choose a pipeline');
  const pipelineChanged = !!before && 'pipelineId' in data && data.pipelineId !== before.pipelineId;
  if (!stageId || (pipelineChanged && !('stageId' in data))) {
    const [first] = await t.select(pipelineStages, and(eq(pipelineStages.pipelineId, pipelineId), isNull(pipelineStages.archivedAt), eq(pipelineStages.state, 'open')) as SQL).orderBy(asc(pipelineStages.position)).limit(1);
    if (!first) throw invalid('This pipeline has no open stage');
    stageId = first.id;
    data.stageId = stageId;
  }
  if (!pipelineId || !stageId) throw invalid('Choose a stage');
  const [stage] = await t.select(pipelineStages, eq(pipelineStages.id, stageId)).limit(1);
  if (!stage || stage.pipelineId !== pipelineId || stage.archivedAt) throw invalid('That stage is not in this pipeline');
  const moved = !before || stageId !== before.stageId;
  const merged = { ...(before ?? {}), ...data };
  if (stage.state === 'lost' && !merged.lostReason) throw invalid('Give a lost reason to move a deal to Closed lost');
  if (stage.state === 'won' && (merged.amount === null || merged.amount === undefined || !merged.closeDate)) throw invalid('Add the amount and close date to move a deal to Closed won');
  if (moved) {
    data.probability = stage.probability;
    data.stageEnteredAt = new Date();
    data.closedAt = stage.state === 'open' ? null : new Date();
  }
  if (!before || 'amount' in data || 'currency' in data) {
    const currency = (merged.currency ?? 'INR') as string;
    const amount = merged.amount as number | null | undefined;
    const rates = ((await t.org())?.settings?.fxRates ?? {}) as Record<string, number>;
    data.amountInr = amount === null || amount === undefined ? null : currency === 'INR' ? amount : rates[currency] ? Math.round(amount * rates[currency] * 100) / 100 : null;
  }
  return { moved: !!before && moved, state: stage.state as 'open' | 'won' | 'lost' };
}

// ---------------------------------------------------------------- links (associations)

const LINKABLE: Record<string, ObjectKey> = { school_branch: 'school_branch', contact: 'contact', school_group: 'school_group' };

export async function linkTypes(t: TenantDb) {
  return (await t.select(associationTypes)).map((a) => ({ id: a.id, fromType: a.fromType, toType: a.toType, label: a.label }));
}

async function linkInTx(t: TenantDb, actor: Actor, fromType: ObjectKey, fromId: string, typeId: string, toId: string, isPrimary: boolean) {
  const [type] = await t.select(associationTypes, eq(associationTypes.id, typeId)).limit(1);
  if (!type || type.fromType !== fromType) throw invalid('Unknown link label');
  const toKey = LINKABLE[type.toType];
  if (!toKey || !(await refExists(t, toKey, toId))) throw invalid('The linked record was not found');
  if (type.maxPerFrom) {
    const n = await t.count(associations, and(eq(associations.associationTypeId, typeId), eq(associations.fromId, fromId), isNull(associations.deletedAt)) as SQL);
    if (n >= type.maxPerFrom) throw conflict(`Only ${type.maxPerFrom} "${type.label}" link allowed`);
  }
  const id = newId();
  try {
    await t.insert(associations, { id, associationTypeId: typeId, fromType, fromId, toType: type.toType, toId, isPrimary, createdBy: actor.userId });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict('These records are already linked with this label');
    throw e;
  }
  return id;
}

/** Links a deal or contact to another record with a label; needs edit rights on the record it starts from. */
export async function addLink(t: TenantDb, actor: Actor, fromKey: string, fromId: string, input: { typeId: string; toId: string }) {
  const def = objectDef(fromKey);
  const from = await loadVisible(t, actor, def, fromId);
  if (!(await ownerInScope(t, actor, await scopeFor(t, actor, def.key, 'edit'), from.ownerId as string | null))) throw forbidden('You cannot edit this record');
  return t.transaction(async (tx) => {
    const [type] = await tx.select(associationTypes, eq(associationTypes.id, String(input.typeId))).limit(1);
    const id = await linkInTx(tx, actor, def.key, fromId, String(input.typeId), String(input.toId), type?.label === 'Primary');
    if (def.key === 'deal' && type?.toType === 'contact') {
      const [stage] = await tx.select(pipelineStages, eq(pipelineStages.id, String(from.stageId))).limit(1);
      if (stage) await syncDealContactsLifecycle(tx, { dealId: fromId, stageState: stage.state as 'open' | 'won' | 'lost', reason: 'deal.contact_linked', actorId: actor.userId });
    }
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'link.add', objectType: def.key, recordId: fromId, details: { linkId: id, typeId: input.typeId, toId: input.toId } });
    return id;
  });
}

export async function removeLink(t: TenantDb, actor: Actor, fromKey: string, fromId: string, linkId: string) {
  const def = objectDef(fromKey);
  const from = await loadVisible(t, actor, def, fromId);
  if (!(await ownerInScope(t, actor, await scopeFor(t, actor, def.key, 'edit'), from.ownerId as string | null))) throw forbidden('You cannot edit this record');
  const [link] = await t.select(associations, and(eq(associations.id, linkId), eq(associations.fromId, fromId), isNull(associations.deletedAt)) as SQL).limit(1);
  if (!link) throw notFound('Link not found');
  await t.update(associations, { deletedAt: new Date() }, eq(associations.id, linkId));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'link.remove', objectType: def.key, recordId: fromId, details: { linkId } });
}

// ---------------------------------------------------------------- leads

/** Qualifying a lead creates a deal linked to its contact and school branch (FR-DL-1). */
export async function convertLead(t: TenantDb, actor: Actor, leadId: string, input: { pipelineId?: string; name?: string; amount?: number | string | null } = {}) {
  const lead = await loadVisible(t, actor, DEFS.lead, leadId);
  if (!(await ownerInScope(t, actor, await scopeFor(t, actor, 'lead', 'edit'), lead.ownerId as string | null))) throw forbidden('You cannot edit this lead');
  if (lead.convertedDealId) throw conflict('This lead is already converted', { dealId: lead.convertedDealId });
  if (lead.status === 'disqualified') throw conflict('A disqualified lead cannot be converted');
  let pipelineId = input.pipelineId;
  if (!pipelineId && lead.productId) {
    const [p] = await t.select(pipelines, and(eq(pipelines.productId, lead.productId as string), isNull(pipelines.archivedAt)) as SQL).orderBy(asc(pipelines.position)).limit(1);
    pipelineId = p?.id;
  }
  if (!pipelineId) throw invalid('Choose a pipeline for the new deal');
  const dealScope = await requireScope(t, actor, 'deal', 'create');
  const ownerId = (lead.ownerId as string | null) ?? actor.userId;
  const dealOwner = (await ownerInScope(t, actor, dealScope, ownerId)) ? ownerId : actor.userId;
  // One transaction with the lead row locked: a second conversion (double-click, two people at once) waits here,
  // then sees convertedDealId and is refused, and the deal and the lead change are saved together or not at all.
  return t.transaction(async (tx) => {
    const [current] = (await tx.select(leads, and(eq(leads.id, leadId), isNull(leads.deletedAt)) as SQL).for('update').limit(1)) as Row[];
    if (!current) throw notFound();
    if (current.convertedDealId) throw conflict('This lead is already converted', { dealId: current.convertedDealId });
    if (current.status === 'disqualified') throw conflict('A disqualified lead cannot be converted');
    const dealId = await createRecord(tx, actor, 'deal', {
      name: input.name || lead.title, pipelineId, ownerId: dealOwner,
      amount: input.amount ?? null,
      originalSource: lead.originalSource, originalSourceDetail: lead.originalSourceDetail ?? null,
      branchId: lead.branchId ?? undefined, contactIds: lead.contactId ? [lead.contactId] : [],
    });
    const now = new Date();
    await tx.update(leads, { status: 'qualified', convertedDealId: dealId, convertedAt: now, updatedBy: actor.userId, updatedAt: now }, eq(leads.id, leadId));
    await tx.insert(propertyHistory, [
      { objectType: 'lead', recordId: leadId, propertyKey: 'status', oldValue: current.status, newValue: 'qualified', changedBy: actor.userId, changeSource: 'ui', changedAt: now },
      { objectType: 'lead', recordId: leadId, propertyKey: 'convertedDealId', oldValue: null, newValue: dealId, changedBy: actor.userId, changeSource: 'ui', changedAt: now },
    ]);
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'lead.convert', objectType: 'lead', recordId: leadId, details: { dealId } });
    const [after] = (await tx.select(leads, eq(leads.id, leadId)).limit(1)) as Row[];
    const events = eventsForChange('lead', 'updated', current, after, 'ui', actor.userId);
    events.push({ ...events[0], type: 'lead.converted', changes: { convertedDealId: { from: null, to: dealId } } });
    await recordEvents(tx, events);
    return dealId;
  });
}
