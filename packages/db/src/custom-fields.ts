// Custom fields: admins add their own fields to contacts, school branches, school groups, leads and deals.
// Definitions live in property_definitions (from the baseline schema); values live in each record's props JSON,
// under the field's key. Everywhere else in the app a custom field is named "props.<key>", so forms, lists,
// filters, sorting, saved views, bulk edit, import and export treat it like any other field.
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import { conflict, invalid, notFound, requireScope, type Actor } from './access';
import { newId } from './ids';
import { cols, normPhone, objectDef, type ObjectKey } from './records';
import { objectTypes, propertyDefinitions } from './schema';
import type { OrgTable, TenantDb } from './tenant';
import { writeAudit } from './users';

export const CUSTOM_TYPES = ['text', 'textarea', 'number', 'date', 'dropdown', 'multi_select', 'checkbox', 'email', 'phone', 'url'] as const;
export type CustomType = (typeof CUSTOM_TYPES)[number];
export const CUSTOM_TYPE_LABELS: Record<CustomType, string> = {
  text: 'Short text', textarea: 'Long text', number: 'Number', date: 'Date', dropdown: 'Dropdown (pick one)',
  multi_select: 'Multiple choice (pick several)', checkbox: 'Yes / no', email: 'Email', phone: 'Phone', url: 'Web link',
};
export const CUSTOM_PREFIX = 'props.';
const MAX_FIELDS = 100;
const MAX_OPTIONS = 200;
const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

export interface CustomField {
  id: string; key: string; name: string; label: string; type: CustomType; options: string[] | null;
  required: boolean; helpText: string | null; position: number; archived: boolean;
}

const OBJECT_LABELS: Record<ObjectKey, [string, string]> = {
  school_group: ['School group', 'School groups'], school_branch: ['School branch', 'School branches'],
  contact: ['Contact', 'Contacts'], lead: ['Lead', 'Leads'], deal: ['Deal', 'Deals'],
};

/** The object_types row for this record type, created for an org that does not have one yet. */
export async function objectTypeIdFor(t: TenantDb, key: string): Promise<string> {
  const [o] = await t.select(objectTypes, eq(objectTypes.key, key)).limit(1);
  if (o) return o.id;
  const labels = OBJECT_LABELS[key as ObjectKey];
  if (!labels) throw notFound('Unknown record type');
  const id = newId();
  await t.insert(objectTypes, { id, key, singular: labels[0], plural: labels[1] });
  return id;
}

// Definitions are read once per request (an import of 50,000 rows checks them 50,000 times).
const cache = new WeakMap<TenantDb, Map<string, Promise<CustomField[]>>>();
const colCache = new WeakMap<TenantDb, Map<string, Promise<ColumnOverride[]>>>();

export interface ColumnOverride {
  id: string;
  key: string;
  label: string;
  options: string[] | null;
  helpText: string | null;
  required: boolean;
  position: number;
  archived: boolean;
}

const CORE_LOCKED_FIELDS: Record<ObjectKey, Set<string>> = {
  school_group: new Set(['name', 'ownerId']),
  school_branch: new Set(['schoolName', 'ownerId']),
  contact: new Set(['ownerId']),
  lead: new Set(['title', 'status', 'ownerId']),
  deal: new Set(['name', 'pipelineId', 'stageId', 'ownerId']),
};

const EDITABLE_CHOICE_FIELDS = new Set(['designation', 'lifecycleStage', 'leadStatus', 'board', 'originalSource', 'latestSource']);

const BUILTIN_TYPE_LABEL: Record<string, string> = {
  text: 'Short text',
  email: 'Email',
  phone: 'Phone',
  domain: 'Web link',
  enum: 'Dropdown',
  int: 'Whole number',
  money: 'Currency',
  date: 'Date',
  user: 'User / Owner',
  ref: 'Linked record',
};

function dbFieldTypeForBuiltin(t: string): string {
  switch (t) {
    case 'enum': return 'dropdown';
    case 'int': return 'number';
    case 'money': return 'currency';
    case 'ref': return 'record_link';
    case 'domain': return 'url';
    default: return t;
  }
}

export function columnOverrides(t: TenantDb, objectKey: string): Promise<ColumnOverride[]> {
  if (!colCache.has(t)) colCache.set(t, new Map());
  const m = colCache.get(t)!;
  if (!m.has(objectKey)) {
    m.set(objectKey, (async () => {
      const [o] = await t.select(objectTypes, eq(objectTypes.key, objectKey)).limit(1);
      if (!o) return [];
      const rows = await t.select(propertyDefinitions, and(eq(propertyDefinitions.objectTypeId, o.id), eq(propertyDefinitions.storage, 'column')) as SQL)
        .orderBy(asc(propertyDefinitions.position), asc(propertyDefinitions.createdAt));
      return rows.map((d) => ({
        id: d.id,
        key: d.key,
        label: d.label,
        options: Array.isArray(d.options) ? d.options : null,
        helpText: d.helpText,
        required: d.isRequired,
        position: d.position,
        archived: !!d.archivedAt,
      }));
    })());
    m.get(objectKey)!.catch(() => m.delete(objectKey));
  }
  return m.get(objectKey)!;
}

function toField(d: typeof propertyDefinitions.$inferSelect): CustomField {
  return {
    id: d.id, key: d.key, name: CUSTOM_PREFIX + d.key, label: d.label, type: d.fieldType as CustomType,
    options: Array.isArray(d.options) ? d.options : null, required: d.isRequired, helpText: d.helpText, position: d.position,
    archived: !!d.archivedAt,
  };
}

/** Every custom field of a record type (archived ones too, flagged), in display order. */
export function allCustomFields(t: TenantDb, objectKey: string): Promise<CustomField[]> {
  if (!cache.has(t)) cache.set(t, new Map());
  const m = cache.get(t)!;
  if (!m.has(objectKey)) {
    m.set(objectKey, (async () => {
      const [o] = await t.select(objectTypes, eq(objectTypes.key, objectKey)).limit(1);
      if (!o) return [];
      const rows = await t.select(propertyDefinitions, and(eq(propertyDefinitions.objectTypeId, o.id), eq(propertyDefinitions.storage, 'props')) as SQL)
        .orderBy(asc(propertyDefinitions.position), asc(propertyDefinitions.createdAt));
      return rows.map(toField).filter((f) => KEY_RE.test(f.key) && (CUSTOM_TYPES as readonly string[]).includes(f.type));
    })());
    m.get(objectKey)!.catch(() => m.delete(objectKey));
  }
  return m.get(objectKey)!;
}

/** The custom fields in use (not archived). */
export async function customFields(t: TenantDb, objectKey: string): Promise<CustomField[]> {
  return (await allCustomFields(t, objectKey)).filter((f) => !f.archived);
}

export const isCustomName = (name: string) => name.startsWith(CUSTOM_PREFIX);

/** The live custom field called "props.<key>", or null. */
export async function customFieldByName(t: TenantDb, objectKey: string, name: string): Promise<CustomField | null> {
  if (!isCustomName(name)) return null;
  return (await customFields(t, objectKey)).find((f) => f.name === name) ?? null;
}

// ---------------------------------------------------------------- values

const YES = new Set(['true', 'yes', 'y', '1', 'on']);
const NO = new Set(['false', 'no', 'n', '0', 'off']);

function toDate(v: string, label: string): string {
  let s = v.trim();
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s); // Indian sheets write 25/12/2026
  if (dmy) s = `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m ? new Date(`${s}T00:00:00Z`) : null;
  if (!m || !d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw invalid(`${label} must be a date (YYYY-MM-DD or DD/MM/YYYY)`);
  return s;
}

/** Checks and cleans one value for a custom field. Empty values come back as null. */
export function cleanCustomValue(f: CustomField, raw: unknown): unknown {
  if (raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0)) return null;
  const s = typeof raw === 'string' ? raw.trim() : raw;
  if (s === '') return null;
  const text = (max: number) => {
    if (typeof s !== 'string' && typeof s !== 'number') throw invalid(`${f.label} must be text`);
    const v = String(s);
    if (v.length > max) throw invalid(`${f.label} is longer than ${max} characters`);
    return v;
  };
  const pick = (v: string) => {
    const hit = f.options?.find((o) => o.toLowerCase() === v.trim().toLowerCase());
    if (!hit) throw invalid(`${f.label} must be one of: ${(f.options ?? []).join(', ')}`);
    return hit;
  };
  switch (f.type) {
    case 'text': return text(500);
    case 'textarea': return text(5000);
    case 'number': {
      const n = typeof s === 'number' ? s : Number(String(s).replace(/[,\s₹]/g, ''));
      if (!Number.isFinite(n) || Math.abs(n) > 1e15) throw invalid(`${f.label} must be a number`);
      return n;
    }
    case 'date': return toDate(String(s), f.label);
    case 'dropdown': return pick(String(s));
    case 'multi_select': {
      let parts: string[];
      if (Array.isArray(s)) parts = s.map(String);
      else {
        parts = String(s).split(';');
        // "A, B" is also accepted when every part is an option (option names may contain commas themselves).
        if (parts.length === 1 && parts[0].includes(',') && !f.options?.some((o) => o.toLowerCase() === parts[0].trim().toLowerCase())) parts = parts[0].split(',');
      }
      const out = [...new Set(parts.map((p) => p.trim()).filter(Boolean).map(pick))];
      return out.length ? out : null;
    }
    case 'checkbox': {
      if (typeof s === 'boolean') return s;
      const v = String(s).toLowerCase();
      if (YES.has(v)) return true;
      if (NO.has(v)) return false;
      throw invalid(`${f.label} must be yes or no`);
    }
    case 'email': {
      const v = text(320).toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw invalid(`${f.label} is not a valid email`);
      return v;
    }
    case 'phone': return normPhone(String(s));
    case 'url': {
      const v = text(1000);
      try {
        const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
        if (!u.hostname.includes('.')) throw new Error();
        return u.toString();
      } catch { throw invalid(`${f.label} is not a valid web link`); }
    }
  }
}

/** How a custom value reads in a CSV file. */
export function customText(f: CustomField, v: unknown): string {
  if (v === null || v === undefined) return '';
  if (f.type === 'checkbox') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.join('; ');
  return String(v);
}

// ---------------------------------------------------------------- SQL pieces (lists, filters, reports)

/** The field's value as text, straight from the props JSON. The key is checked, then written into the SQL. */
export function propText(table: OrgTable, key: string): SQL {
  if (!KEY_RE.test(key)) throw invalid('Bad field key');
  return sql`(${cols(table).props} ->> ${sql.raw(`'${key}'`)})`;
}
export function propJson(table: OrgTable, key: string): SQL {
  if (!KEY_RE.test(key)) throw invalid('Bad field key');
  return sql`(${cols(table).props} -> ${sql.raw(`'${key}'`)})`;
}

/** Something to sort by: numbers as numbers, yes/no as booleans, everything else as text. */
export function customSortExpr(table: OrgTable, f: CustomField): SQL {
  if (f.type === 'number') return sql`(${propText(table, f.key)})::numeric`;
  if (f.type === 'checkbox') return sql`(${propText(table, f.key)})::boolean`;
  return sql`lower(${propText(table, f.key)})`;
}

/** WHERE for a list filter on a custom field. "none" finds records with no value. */
export function customWhere(table: OrgTable, f: CustomField, v: string): SQL {
  if (v === 'none') return sql`${propJson(table, f.key)} IS NULL`;
  switch (f.type) {
    case 'checkbox':
      if (YES.has(v.toLowerCase())) return sql`${propJson(table, f.key)} = 'true'::jsonb`;
      if (NO.has(v.toLowerCase())) return sql`coalesce(${propJson(table, f.key)}, 'false'::jsonb) = 'false'::jsonb`;
      throw invalid(`${f.label} filter must be yes or no`);
    case 'multi_select': return sql`${propJson(table, f.key)} @> ${JSON.stringify([v])}::jsonb`;
    case 'number': {
      const n = Number(v);
      if (!Number.isFinite(n)) throw invalid(`${f.label} filter must be a number`);
      return sql`(${propText(table, f.key)})::numeric = ${n}`;
    }
    case 'date': return sql`${propText(table, f.key)} = ${v}`;
    default: return sql`lower(${propText(table, f.key)}) = lower(${v})`;
  }
}

/** Merges a props patch into the stored props; null values remove the key. */
export function propsMerge(table: OrgTable, patch: Record<string, unknown>): SQL {
  return sql`jsonb_strip_nulls(coalesce(${cols(table).props}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)`;
}

// ---------------------------------------------------------------- admin

export interface CustomFieldInput { objectType?: string; label?: string; type?: string; options?: string[] | string; required?: boolean; helpText?: string | null; position?: number }

function cleanOptions(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw.map(String) : String(raw ?? '').split(/\r?\n/);
  const out: string[] = [];
  for (const o of list.map((x) => x.trim()).filter(Boolean)) {
    if (o.length > 120) throw invalid(`The choice "${o.slice(0, 30)}…" is longer than 120 characters`);
    if (o.includes(';')) throw invalid('Choices cannot contain a semicolon (;)');
    if (!out.some((x) => x.toLowerCase() === o.toLowerCase())) out.push(o);
  }
  if (out.length === 0) throw invalid('Add at least one choice');
  if (out.length > MAX_OPTIONS) throw invalid(`Up to ${MAX_OPTIONS} choices`);
  return out;
}

function cleanLabel(raw: unknown): string {
  const label = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!label) throw invalid('Give the field a name');
  if (label.length > 80) throw invalid('Keep the field name under 80 characters');
  return label;
}

function keyFromLabel(label: string): string {
  let k = label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 36) || 'field';
  if (!/^[a-z]/.test(k)) k = `f_${k}`.slice(0, 36);
  return k;
}

const manage = (t: TenantDb, actor: Actor) => requireScope(t, actor, 'custom_field', 'manage');

/** Custom fields for a record type, for forms and for the admin screen (archived only when asked). */
export async function listCustomFields(t: TenantDb, actor: Actor, objectKey: string, includeArchived = false) {
  const def = objectDef(objectKey);
  await requireScope(t, actor, def.key, 'view');
  const all = await allCustomFields(t, def.key);
  return (includeArchived ? all : all.filter((f) => !f.archived)).map((f) => ({ ...f, typeLabel: CUSTOM_TYPE_LABELS[f.type] }));
}

export async function createCustomField(t: TenantDb, actor: Actor, input: CustomFieldInput) {
  await manage(t, actor);
  const def = objectDef(String(input.objectType ?? ''));
  const label = cleanLabel(input.label);
  const type = String(input.type ?? '') as CustomType;
  if (!CUSTOM_TYPES.includes(type)) throw invalid(`Field type must be one of: ${CUSTOM_TYPES.join(', ')}`);
  const options = type === 'dropdown' || type === 'multi_select' ? cleanOptions(input.options) : null;
  const all = await allCustomFields(t, def.key);
  if (all.filter((f) => !f.archived).length >= MAX_FIELDS) throw conflict(`Up to ${MAX_FIELDS} custom fields per record type`);
  const clash = (l: string) => l.toLowerCase() === label.toLowerCase();
  if (Object.values(def.fields).some((f) => clash(f.label))) throw conflict(`"${label}" is already a built-in field`);
  if (all.some((f) => !f.archived && clash(f.label))) throw conflict(`There is already a field called "${label}"`);
  // The key is fixed once made, so old values stay attached even if the field is renamed later.
  const base = keyFromLabel(label);
  let key = base;
  for (let i = 2; all.some((f) => f.key === key) || key in def.fields; i++) key = `${base.slice(0, 36)}_${i}`;
  const id = newId();
  const objectTypeId = await objectTypeIdFor(t, def.key);
  await t.transaction(async (tx) => {
    await tx.insert(propertyDefinitions, {
      id, objectTypeId, key, label, fieldType: type, storage: 'props', options, helpText: input.helpText ? String(input.helpText).trim().slice(0, 500) : null,
      isRequired: !!input.required, position: all.length ? Math.max(...all.map((f) => f.position)) + 1 : 1,
    });
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'custom_field.create', objectType: def.key, recordId: id, details: { key, label, type } });
  });
  cache.get(t)?.delete(def.key);
  return { id, key, name: CUSTOM_PREFIX + key };
}

async function loadDefinition(t: TenantDb, id: string) {
  const [d] = await t.select(propertyDefinitions, and(eq(propertyDefinitions.id, id), eq(propertyDefinitions.storage, 'props')) as SQL).limit(1);
  if (!d) throw notFound('Field not found');
  const [o] = await t.select(objectTypes, eq(objectTypes.id, d.objectTypeId)).limit(1);
  return { d, objectKey: o?.key ?? '' };
}

/** Rename, change choices, help text, required, or order. The type and key never change. */
export async function updateCustomField(t: TenantDb, actor: Actor, id: string, input: CustomFieldInput) {
  await manage(t, actor);
  const { d, objectKey } = await loadDefinition(t, id);
  const set: Record<string, unknown> = {};
  if (input.label !== undefined) {
    const label = cleanLabel(input.label);
    const def = objectDef(objectKey);
    if (Object.values(def.fields).some((f) => f.label.toLowerCase() === label.toLowerCase())) throw conflict(`"${label}" is already a built-in field`);
    if ((await allCustomFields(t, objectKey)).some((f) => f.id !== id && !f.archived && f.label.toLowerCase() === label.toLowerCase())) throw conflict(`There is already a field called "${label}"`);
    set.label = label;
  }
  if (input.options !== undefined) {
    if (d.fieldType !== 'dropdown' && d.fieldType !== 'multi_select') throw invalid('Only dropdown and multiple choice fields have choices');
    set.options = cleanOptions(input.options);
  }
  if (input.helpText !== undefined) set.helpText = input.helpText ? String(input.helpText).trim().slice(0, 500) : null;
  if (input.required !== undefined) set.isRequired = !!input.required;
  if (input.position !== undefined) {
    const p = Number(input.position);
    if (!Number.isInteger(p) || p < 0 || p > 10_000) throw invalid('Position must be a whole number');
    set.position = p;
  }
  if (Object.keys(set).length === 0) return;
  await t.transaction(async (tx) => {
    await tx.update(propertyDefinitions, { ...set, updatedAt: new Date() }, eq(propertyDefinitions.id, id));
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'custom_field.update', objectType: objectKey, recordId: id, details: { fields: Object.keys(set) } });
  });
  cache.get(t)?.delete(objectKey);
}

/** Hides a field everywhere. Stored values are kept, so restoring it brings them back. Nothing is deleted. */
export async function setCustomFieldArchived(t: TenantDb, actor: Actor, id: string, archived: boolean) {
  await manage(t, actor);
  const { d, objectKey } = await loadDefinition(t, id);
  if (!archived) {
    const live = await customFields(t, objectKey);
    if (live.some((f) => f.label.toLowerCase() === d.label.toLowerCase())) throw conflict(`There is already a field called "${d.label}"; rename one first`);
    if (live.length >= MAX_FIELDS) throw conflict(`Up to ${MAX_FIELDS} custom fields per record type`);
  }
  await t.transaction(async (tx) => {
    await tx.update(propertyDefinitions, { archivedAt: archived ? new Date() : null, updatedAt: new Date() }, eq(propertyDefinitions.id, id));
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: archived ? 'custom_field.archive' : 'custom_field.restore', objectType: objectKey, recordId: id });
  });
  cache.get(t)?.delete(objectKey);
}

/** Permanently deletes a custom property definition (existing record rows remain intact). */
export async function deleteCustomField(t: TenantDb, actor: Actor, id: string) {
  await manage(t, actor);
  const { d, objectKey } = await loadDefinition(t, id);
  await t.transaction(async (tx) => {
    await tx.delete(propertyDefinitions, eq(propertyDefinitions.id, id));
    await writeAudit(tx, {
      actorType: 'user',
      actorId: actor.userId,
      action: 'custom_field.delete',
      objectType: objectKey,
      recordId: id,
      details: { key: d.key, label: d.label },
    });
  });
  cache.get(t)?.delete(objectKey);
}

export interface UnifiedObjectProperty {
  id: string;
  key: string;
  name: string;
  label: string;
  defaultLabel: string;
  type: string;
  typeLabel: string;
  options: string[] | null;
  defaultOptions: string[] | null;
  required: boolean;
  systemRequired: boolean;
  helpText: string | null;
  position: number;
  archived: boolean;
  storage: 'column' | 'props';
  customized: boolean;
  choicesEditable: boolean;
  canHide: boolean;
  ref: string | null;
}

/** Lists every property on an object (both built-in standard properties and org custom properties). */
export async function listAllObjectProperties(t: TenantDb, actor: Actor, objectKey: string): Promise<UnifiedObjectProperty[]> {
  const def = objectDef(objectKey);
  await requireScope(t, actor, def.key, 'view');
  const [overrides, custom] = await Promise.all([columnOverrides(t, def.key), allCustomFields(t, def.key)]);
  const ovByKey = new Map(overrides.map((o) => [o.key, o]));

  const builtins: UnifiedObjectProperty[] = Object.entries(def.fields).map(([key, f], idx) => {
    const ov = ovByKey.get(key);
    const baseOptions = f.values ? [...f.values] : f.suggestions ? [...f.suggestions] : null;
    const choicesEditable = EDITABLE_CHOICE_FIELDS.has(key);
    const options = choicesEditable && ov?.options ? ov.options : baseOptions;
    const systemRequired = Boolean(f.required);
    const canHide = !systemRequired && !CORE_LOCKED_FIELDS[def.key].has(key);
    return {
      id: ov?.id ?? `std:${def.key}:${key}`,
      key,
      name: key,
      label: ov?.label ?? f.label,
      defaultLabel: f.label,
      type: f.type,
      typeLabel: BUILTIN_TYPE_LABEL[f.type] ?? f.type,
      options,
      defaultOptions: baseOptions,
      required: systemRequired || Boolean(ov?.required),
      systemRequired,
      helpText: ov?.helpText ?? null,
      position: ov?.position ?? idx + 1,
      archived: canHide && Boolean(ov?.archived),
      storage: 'column',
      customized: Boolean(ov),
      choicesEditable,
      canHide,
      ref: f.ref ?? null,
    };
  });

  const customProps: UnifiedObjectProperty[] = custom.map((c, idx) => ({
    id: c.id,
    key: c.key,
    name: c.name,
    label: c.label,
    defaultLabel: c.label,
    type: c.type,
    typeLabel: CUSTOM_TYPE_LABELS[c.type],
    options: c.options,
    defaultOptions: c.options,
    required: c.required,
    systemRequired: false,
    helpText: c.helpText,
    position: 1000 + (c.position || idx + 1),
    archived: c.archived,
    storage: 'props',
    customized: true,
    choicesEditable: c.type === 'dropdown' || c.type === 'multi_select',
    canHide: true,
    ref: null,
  }));

  return [...builtins, ...customProps];
}

export interface ColumnOverrideInput {
  objectType?: string;
  key?: string;
  label?: string;
  options?: string[] | string | null;
  helpText?: string | null;
  required?: boolean;
  archived?: boolean;
}

/** Customizes a built-in standard property (label, choices, help text, required, or visibility) via property_definitions. */
export async function upsertColumnOverride(t: TenantDb, actor: Actor, input: ColumnOverrideInput) {
  await manage(t, actor);
  const def = objectDef(String(input.objectType ?? ''));
  const key = String(input.key ?? '').trim();
  const baseField = def.fields[key];
  if (!baseField) throw notFound('Standard property not found');

  const overrides = await columnOverrides(t, def.key);
  const existing = overrides.find((o) => o.key === key);

  const label = input.label !== undefined ? cleanLabel(input.label) : (existing?.label ?? baseField.label);
  const allCustom = await allCustomFields(t, def.key);
  if (allCustom.some((c) => !c.archived && c.label.toLowerCase() === label.toLowerCase())) {
    throw conflict(`There is already a custom field called "${label}"`);
  }
  for (const [k, f] of Object.entries(def.fields)) {
    if (k === key) continue;
    const otherOv = overrides.find((o) => o.key === k);
    if (otherOv?.archived) continue;
    const otherLabel = otherOv?.label ?? f.label;
    if (otherLabel.toLowerCase() === label.toLowerCase()) throw conflict(`There is already a property called "${label}"`);
  }

  let options: string[] | null = existing?.options ?? null;
  if (input.options !== undefined) {
    if (!EDITABLE_CHOICE_FIELDS.has(key)) throw invalid('Choices on this system property cannot be changed');
    options = input.options === null ? null : cleanOptions(input.options);
  }

  const canHide = !baseField.required && !CORE_LOCKED_FIELDS[def.key].has(key);
  const archived = input.archived !== undefined ? (canHide ? Boolean(input.archived) : false) : (existing?.archived ?? false);
  const required = baseField.required ? true : (input.required !== undefined ? Boolean(input.required) : (existing?.required ?? false));
  const helpText = input.helpText !== undefined
    ? (input.helpText ? String(input.helpText).trim().slice(0, 500) : null)
    : (existing?.helpText ?? null);

  const objectTypeId = await objectTypeIdFor(t, def.key);
  await t.transaction(async (tx) => {
    if (existing) {
      await tx.update(propertyDefinitions, {
        label,
        options,
        helpText,
        isRequired: required,
        archivedAt: archived ? new Date() : null,
        updatedAt: new Date(),
      }, eq(propertyDefinitions.id, existing.id));
    } else {
      await tx.insert(propertyDefinitions, {
        id: newId(),
        objectTypeId,
        key,
        label,
        fieldType: dbFieldTypeForBuiltin(baseField.type),
        storage: 'column',
        options,
        helpText,
        isRequired: required,
        isSystem: true,
        position: Object.keys(def.fields).indexOf(key) + 1,
        archivedAt: archived ? new Date() : null,
      });
    }
    await writeAudit(tx, {
      actorType: 'user',
      actorId: actor.userId,
      action: 'standard_field.update',
      objectType: def.key,
      details: { key, label, required, archived },
    });
  });
  colCache.get(t)?.delete(def.key);
}

/** Resets a customized built-in standard property back to its factory defaults. */
export async function resetColumnOverride(t: TenantDb, actor: Actor, objectKey: string, key: string) {
  await manage(t, actor);
  const def = objectDef(objectKey);
  if (!def.fields[key]) throw notFound('Standard property not found');
  const overrides = await columnOverrides(t, def.key);
  const existing = overrides.find((o) => o.key === key);
  if (!existing) return;
  await t.transaction(async (tx) => {
    await tx.delete(propertyDefinitions, eq(propertyDefinitions.id, existing.id));
    await writeAudit(tx, {
      actorType: 'user',
      actorId: actor.userId,
      action: 'standard_field.reset',
      objectType: def.key,
      details: { key },
    });
  });
  colCache.get(t)?.delete(def.key);
}

