// Conditions such as "Lead status is Qualified" or "Deal stage changed to Closed Won", checked against a context
// (the same variables as templates). Used by outgoing webhooks now and the automation builder later.
import { getPath, type Context } from './template';

export const OPERATORS = {
  equals: 'is',
  not_equals: 'is not',
  contains: 'contains',
  not_contains: 'does not contain',
  starts_with: 'starts with',
  is_empty: 'is empty',
  is_not_empty: 'is not empty',
  greater_than: 'is more than',
  less_than: 'is less than',
  in: 'is one of',
  changed: 'changed',
  changed_to: 'changed to',
  changed_from: 'changed from',
} as const;
export type Operator = keyof typeof OPERATORS;

export interface Rule { field: string; op: Operator; value?: unknown }
export interface ConditionGroup { match: 'all' | 'any'; rules: Rule[] }

const norm = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : v);
const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
const asList = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : [v]);

function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) return a.some((x) => same(x, b));
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b) && a !== '' && b !== '' && a !== null && b !== null;
  if (typeof a === 'boolean' || typeof b === 'boolean') return String(a).toLowerCase() === String(b).toLowerCase();
  return norm(a) === norm(b);
}

/** The field name inside the record: "record.status" -> "status", "record.props.size" -> "props.size". */
const recordKey = (field: string) => field.replace(/^record\./, '');

export function checkRule(rule: Rule, ctx: Context): boolean {
  const v = getPath(ctx, rule.field);
  const changes = (ctx.changes ?? {}) as Record<string, { from: unknown; to: unknown }>;
  const change = changes[recordKey(rule.field)];
  switch (rule.op) {
    case 'equals': return same(v, rule.value);
    case 'not_equals': return !same(v, rule.value);
    case 'contains': return typeof v === 'string' ? norm(v as string)!.toString().includes(String(norm(rule.value) ?? '')) : Array.isArray(v) ? v.some((x) => same(x, rule.value)) : false;
    case 'not_contains': return !checkRule({ ...rule, op: 'contains' }, ctx);
    case 'starts_with': return typeof v === 'string' && v.toLowerCase().startsWith(String(rule.value ?? '').toLowerCase());
    case 'is_empty': return empty(v);
    case 'is_not_empty': return !empty(v);
    case 'greater_than': return !empty(v) && Number(v) > Number(rule.value);
    case 'less_than': return !empty(v) && Number(v) < Number(rule.value);
    case 'in': return asList(rule.value).some((x) => same(v, x));
    case 'changed': return !!change;
    case 'changed_to': return !!change && same(change.to, rule.value);
    case 'changed_from': return !!change && same(change.from, rule.value);
    default: return false;
  }
}

/** No rules means "always". */
export function checkConditions(group: ConditionGroup | null | undefined, ctx: Context): boolean {
  if (!group || !Array.isArray(group.rules) || group.rules.length === 0) return true;
  return group.match === 'any' ? group.rules.some((r) => checkRule(r, ctx)) : group.rules.every((r) => checkRule(r, ctx));
}

/** Throws a plain message when a condition group is malformed. */
export function validateConditions(group: unknown): ConditionGroup | null {
  if (group === null || group === undefined) return null;
  const g = group as ConditionGroup;
  if (g.match !== 'all' && g.match !== 'any') throw new Error('Conditions must match "all" or "any"');
  if (!Array.isArray(g.rules) || g.rules.length > 25) throw new Error('Add up to 25 conditions');
  for (const r of g.rules) {
    if (!r || typeof r.field !== 'string' || !r.field) throw new Error('Each condition needs a field');
    if (!(r.op in OPERATORS)) throw new Error(`Unknown condition "${String(r.op)}"`);
  }
  return { match: g.match, rules: g.rules.map((r) => ({ field: r.field, op: r.op, value: r.value ?? null })) };
}
