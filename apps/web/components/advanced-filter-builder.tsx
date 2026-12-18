'use client';
import { ColoredSelect } from '@/components/colored-select';
import { useEffect, useMemo, useState } from 'react';
import { useLookups, useMe } from '@/components/lookups';
import { RefPicker } from '@/components/ref-picker';
import { Badge, Button, Dialog, IconButton } from '@/components/ui';
import './advanced-filter.css';

export type FilterOperator =
  | 'is' | 'is_not' | 'in' | 'not_in'
  | 'contains' | 'not_contains' | 'starts_with' | 'ends_with'
  | 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'between'
  | 'on' | 'before' | 'after' | 'today' | 'yesterday' | 'last_n_days' | 'next_n_days'
  | 'is_true' | 'is_false'
  | 'is_empty' | 'is_not_empty';

export type FilterFieldKind = 'text' | 'number' | 'date' | 'datetime' | 'enum' | 'user' | 'ref' | 'bool' | 'multi';

export interface FilterFieldMeta {
  name: string;
  label: string;
  kind: FilterFieldKind;
  operators: FilterOperator[];
  values?: { value: string; label: string }[];
  ref?: string;
  custom?: boolean;
  relationship?: boolean;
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
const NO_VALUE_OPS = new Set<FilterOperator>(['today', 'yesterday', 'is_true', 'is_false', 'is_empty', 'is_not_empty']);

export const OP_LABELS: Record<FilterOperator, string> = {
  is: 'is',
  is_not: 'is not',
  in: 'is any of',
  not_in: 'is none of',
  contains: 'contains',
  not_contains: 'does not contain',
  starts_with: 'starts with',
  ends_with: 'ends with',
  eq: 'equals',
  neq: 'does not equal',
  gt: 'is greater than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  between: 'is between',
  on: 'is on',
  before: 'is before',
  after: 'is after',
  today: 'is today',
  yesterday: 'is yesterday',
  last_n_days: 'in last N days',
  next_n_days: 'in next N days',
  is_true: 'is true',
  is_false: 'is false',
  is_empty: 'is empty',
  is_not_empty: 'is not empty',
};

export function isFilterGroup(v: unknown): v is FilterGroup {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v) && 'conditions' in v && Array.isArray((v as FilterGroup).conditions));
}

export function countFilterConditions(group: FilterGroup | null | undefined): number {
  if (!group) return 0;
  return group.conditions.reduce((n, item) => n + (isFilterGroup(item) ? countFilterConditions(item) : 1), 0);
}

export function encodeAdvancedFilter(group: FilterGroup | null | undefined): string {
  if (!group || countFilterConditions(group) === 0) return '';
  return JSON.stringify(group);
}

export function decodeAdvancedFilter(raw: string | null | undefined): FilterGroup | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return isFilterGroup(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function defaultCondition(fields: FilterFieldMeta[]): FilterCondition {
  const f = fields[0];
  if (!f) return { field: 'ownerId', op: 'in', value: [CURRENT_USER_TOKEN] };
  return { field: f.name, op: f.operators[0] ?? 'is', value: '' };
}

function validateNode(node: FilterGroup | FilterCondition, byName: Map<string, FilterFieldMeta>): string | null {
  if (isFilterGroup(node)) {
    for (const c of node.conditions) {
      const err = validateNode(c, byName);
      if (err) return err;
    }
    return null;
  }
  const f = byName.get(node.field);
  if (!f) return `Unknown field "${node.field}"`;
  if (NO_VALUE_OPS.has(node.op)) return null;
  if (f.kind === 'number') {
    const n1 = Number(node.value);
    if (node.value === '' || node.value === null || node.value === undefined || !Number.isFinite(n1)) return `${f.label}: enter a number`;
    if (node.op === 'between') {
      const n2 = Number(node.value2);
      if (node.value2 === '' || node.value2 === null || node.value2 === undefined || !Number.isFinite(n2)) return `${f.label}: enter an upper number`;
    }
    return null;
  }
  if (f.kind === 'date' || f.kind === 'datetime') {
    if (node.op === 'last_n_days' || node.op === 'next_n_days') {
      const d = Math.trunc(Number(node.value));
      if (!Number.isFinite(d) || d < 1 || d > 3650) return `${f.label}: enter between 1 and 3,650 days`;
      return null;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(node.value ?? ''))) return `${f.label}: choose a date`;
    if (node.op === 'between' && !/^\d{4}-\d{2}-\d{2}$/.test(String(node.value2 ?? ''))) return `${f.label}: choose an end date`;
    return null;
  }
  if (node.op === 'in' || node.op === 'not_in') {
    const list = Array.isArray(node.value) ? node.value.filter(Boolean) : [];
    if (list.length === 0) return `${f.label}: select at least one option`;
    return null;
  }
  if (!String(node.value ?? '').trim()) return `${f.label}: enter a value`;
  return null;
}

export function describeCondition(
  cond: FilterCondition,
  byName: Map<string, FilterFieldMeta>,
  labelLookup: (field: FilterFieldMeta, val: string) => string,
): string {
  const f = byName.get(cond.field);
  const label = f?.label ?? cond.field;
  const op = OP_LABELS[cond.op] ?? cond.op;
  if (NO_VALUE_OPS.has(cond.op)) return `${label} ${op}`;
  if (cond.op === 'between') return `${label} ${op} ${cond.value} and ${cond.value2}`;
  if (cond.op === 'last_n_days' || cond.op === 'next_n_days') return `${label} ${op.replace('N', String(cond.value))}`;
  if (Array.isArray(cond.value)) {
    const names = cond.value.map((v) => (f ? labelLookup(f, String(v)) : String(v)));
    return `${label} ${op} ${names.join(', ')}`;
  }
  const vText = f ? labelLookup(f, String(cond.value ?? '')) : String(cond.value ?? '');
  return `${label} ${op} ${vText}`;
}

export function describeGroup(
  group: FilterGroup,
  byName: Map<string, FilterFieldMeta>,
  labelLookup: (field: FilterFieldMeta, val: string) => string,
): string {
  const parts = group.conditions.map((c) =>
    isFilterGroup(c) ? `(${describeGroup(c, byName, labelLookup)})` : describeCondition(c, byName, labelLookup),
  );
  return parts.join(group.op === 'or' ? ' OR ' : ' AND ');
}

export interface QuickFilterDef {
  id: string;
  label: string;
  condition: FilterCondition;
}

export function quickFiltersForModule(key: string): QuickFilterDef[] {
  const common: QuickFilterDef[] = [
    { id: 'my-records', label: 'My records', condition: { field: 'ownerId', op: 'in', value: [CURRENT_USER_TOKEN] } },
    { id: 'recent-updated', label: 'Updated last 7d', condition: { field: 'updatedAt', op: 'last_n_days', value: 7 } },
    { id: 'created-30d', label: 'Created last 30d', condition: { field: 'createdAt', op: 'last_n_days', value: 30 } },
  ];
  if (key === 'contact') {
    return [
      ...common,
      { id: 'recently-active', label: 'Recently active (7d)', condition: { field: 'lastActivityAt', op: 'last_n_days', value: 7 } },
      { id: 'disqualified', label: 'Disqualified', condition: { field: 'leadStatus', op: 'is', value: 'Disqualified' } },
      { id: 'has-deal', label: 'Has deal', condition: { field: 'rel.hasDeal', op: 'is_true' } },
    ];
  }
  if (key === 'lead') {
    return [
      ...common,
      { id: 'qualified', label: 'Qualified', condition: { field: 'status', op: 'is', value: 'qualified' } },
      { id: 'disqualified', label: 'Disqualified', condition: { field: 'status', op: 'is', value: 'disqualified' } },
    ];
  }
  if (key === 'deal') {
    return [
      ...common,
      { id: 'closing-30d', label: 'Closing next 30d', condition: { field: 'closeDate', op: 'next_n_days', value: 30 } },
      { id: 'has-line-items', label: 'Has line items', condition: { field: 'rel.hasLineItems', op: 'is_true' } },
    ];
  }
  return common;
}

function sameCondition(a: FilterCondition | FilterGroup, b: FilterCondition): boolean {
  if (isFilterGroup(a)) return false;
  return a.field === b.field && a.op === b.op && JSON.stringify(a.value ?? null) === JSON.stringify(b.value ?? null);
}

/** Quick Filter toggle strip synchronized with the active FilterGroup. */
export function QuickFilterStrip({
  moduleKey,
  value,
  onChange,
}: {
  moduleKey: string;
  value: FilterGroup | null;
  onChange: (next: FilterGroup | null) => void;
}) {
  const quick = useMemo(() => quickFiltersForModule(moduleKey), [moduleKey]);
  const root: FilterGroup = value ?? { op: 'and', conditions: [] };

  const isOn = (q: QuickFilterDef) => root.op === 'and' && root.conditions.some((c) => sameCondition(c, q.condition));
  const toggle = (q: QuickFilterDef) => {
    if (isOn(q)) {
      const remaining = root.conditions.filter((c) => !sameCondition(c, q.condition));
      onChange(remaining.length ? { op: 'and', conditions: remaining } : null);
    } else if (root.op === 'and') {
      onChange({ op: 'and', conditions: [...root.conditions, q.condition] });
    } else {
      onChange({ op: 'and', conditions: [root, q.condition] });
    }
  };

  return (
    <div className="af-quick-strip" role="region" aria-label="Quick filters">
      <span className="af-quick-label">Quick filters</span>
      {quick.map((q) => (
        <button key={q.id} type="button" className="af-quick-pill" aria-pressed={isOn(q)} onClick={() => toggle(q)}>
          {q.label}
        </button>
      ))}
    </div>
  );
}

/** Applied Filter Chips summary bar + per-condition remove + Clear all. */
export function FilterSummaryChips({
  fields,
  value,
  onChange,
}: {
  fields: FilterFieldMeta[];
  value: FilterGroup | null;
  onChange: (next: FilterGroup | null) => void;
}) {
  const lk = useLookups();
  const me = useMe();
  const byName = useMemo(() => new Map(fields.map((f) => [f.name, f])), [fields]);

  const labelLookup = useMemo(() => {
    const userMap = new Map((lk?.users ?? []).map((u) => [u.id, u.name]));
    const prodMap = new Map((lk?.products ?? []).map((p) => [p.id, p.name]));
    const pipeMap = new Map((lk?.pipelines ?? []).map((p) => [p.id, p.name]));
    const stageMap = new Map((lk?.pipelines ?? []).flatMap((p) => p.stages.map((s) => [s.id, `${p.name} · ${s.name}`])));
    return (f: FilterFieldMeta, val: string) => {
      if (val === CURRENT_USER_TOKEN) return me ? `Current user (${me.name})` : 'Current user';
      if (f.kind === 'user') return userMap.get(val) ?? val;
      if (f.ref === 'product') return prodMap.get(val) ?? val;
      if (f.ref === 'pipeline') return pipeMap.get(val) ?? val;
      if (f.ref === 'stage') return stageMap.get(val) ?? val;
      return f.values?.find((x) => x.value === val)?.label ?? val;
    };
  }, [lk, me]);

  if (!value || value.conditions.length === 0) return null;

  const removeAt = (idx: number) => {
    const next = value.conditions.filter((_, i) => i !== idx);
    onChange(next.length ? { ...value, conditions: next } : null);
  };

  return (
    <div className="af-chips-bar" role="region" aria-label="Active advanced filters">
      <Badge tone="brand">{value.op.toUpperCase()}</Badge>
      {value.conditions.map((item, idx) => {
        const text = isFilterGroup(item)
          ? `${item.op.toUpperCase()} (${describeGroup(item, byName, labelLookup)})`
          : describeCondition(item, byName, labelLookup);
        return (
          <span key={idx} className="af-chip">
            <span className="af-chip-text" title={text}>{text}</span>
            <button type="button" className="af-chip-remove" aria-label={`Remove filter: ${text}`} onClick={() => removeAt(idx)}>×</button>
          </span>
        );
      })}
      <button type="button" className="link-btn small" onClick={() => onChange(null)}>Clear all</button>
    </div>
  );
}

function ConditionValueInput({
  field,
  cond,
  onChange,
}: {
  field: FilterFieldMeta;
  cond: FilterCondition;
  onChange: (patch: Partial<FilterCondition>) => void;
}) {
  const lk = useLookups();
  if (NO_VALUE_OPS.has(cond.op)) return <span className="small muted" style={{ paddingTop: 6 }}>No input required</span>;

  if (cond.op === 'last_n_days' || cond.op === 'next_n_days') {
    return (
      <div className="af-days">
        <input
          className="input compact"
          type="number"
          min={1}
          max={3650}
          aria-label={`${field.label} days`}
          placeholder="7"
          value={String(cond.value ?? '')}
          onChange={(e) => onChange({ value: e.target.value })}
        />
        <span className="small muted">days</span>
      </div>
    );
  }

  if (field.kind === 'number') {
    if (cond.op === 'between') {
      return (
        <div className="af-between">
          <input className="input compact" type="number" step="any" aria-label="Minimum" placeholder="Min" value={String(cond.value ?? '')} onChange={(e) => onChange({ value: e.target.value })} />
          <span className="small muted">and</span>
          <input className="input compact" type="number" step="any" aria-label="Maximum" placeholder="Max" value={String(cond.value2 ?? '')} onChange={(e) => onChange({ value2: e.target.value })} />
        </div>
      );
    }
    return <input className="input compact" type="number" step="any" aria-label={`${field.label} value`} placeholder="Enter number" value={String(cond.value ?? '')} onChange={(e) => onChange({ value: e.target.value })} />;
  }

  if (field.kind === 'date' || field.kind === 'datetime') {
    if (cond.op === 'between') {
      return (
        <div className="af-between">
          <input className="input compact" type="date" aria-label="Start date" value={String(cond.value ?? '')} onChange={(e) => onChange({ value: e.target.value })} />
          <span className="small muted">to</span>
          <input className="input compact" type="date" aria-label="End date" value={String(cond.value2 ?? '')} onChange={(e) => onChange({ value2: e.target.value })} />
        </div>
      );
    }
    return <input className="input compact" type="date" aria-label={`${field.label} date`} value={String(cond.value ?? '')} onChange={(e) => onChange({ value: e.target.value })} />;
  }

  // Choice options: user, product, pipeline, stage, or static enum values
  let options: { value: string; label: string }[] | null = field.values ?? null;
  if (field.kind === 'user') {
    options = [{ value: CURRENT_USER_TOKEN, label: 'Current user (Me)' }, ...(lk?.users ?? []).map((u) => ({ value: u.id, label: u.name }))];
  } else if (field.ref === 'product') {
    options = (lk?.products ?? []).map((p) => ({ value: p.id, label: p.name }));
  } else if (field.ref === 'pipeline') {
    options = (lk?.pipelines ?? []).map((p) => ({ value: p.id, label: p.name }));
  } else if (field.ref === 'stage') {
    options = (lk?.pipelines ?? []).flatMap((p) => p.stages.map((s) => ({ value: s.id, label: `${p.name} · ${s.name}` })));
  }

  const isMultiOp = cond.op === 'in' || cond.op === 'not_in';

  if (options && (!field.allowFreeText || isMultiOp)) {
    if (isMultiOp) {
      const selected = Array.isArray(cond.value) ? cond.value.map(String) : [];
      return (
        <div className="af-multi-list" role="group" aria-label={`${field.label} options`}>
          {options.map((o) => {
            const on = selected.includes(o.value);
            return (
              <label key={o.value} className={`cf-chip${on ? ' on' : ''}`}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => onChange({ value: on ? selected.filter((x) => x !== o.value) : [...selected, o.value] })}
                />
                {o.label}
              </label>
            );
          })}
        </div>
      );
    }
    return (
      <ColoredSelect className="input compact" aria-label={`${field.label} value`} value={String(cond.value ?? '')} onChange={(e) => onChange({ value: e.target.value })}>
        <option value="">Choose…</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </ColoredSelect>
    );
  }

  if (field.ref && ['contact', 'school_branch', 'school_group'].includes(field.ref)) {
    const selectedId = Array.isArray(cond.value) ? String(cond.value[0] ?? '') : String(cond.value ?? '');
    return (
      <RefPicker
        objectKey={field.ref}
        value={selectedId || null}
        onChange={(id) => onChange({ value: isMultiOp ? (id ? [id] : []) : (id ?? '') })}
      />
    );
  }

  if (field.allowFreeText && options) {
    const listId = `dl-${field.name}`;
    return (
      <>
        <input className="input compact" list={listId} aria-label={`${field.label} value`} placeholder="Type or pick…" value={String(cond.value ?? '')} onChange={(e) => onChange({ value: e.target.value })} />
        <datalist id={listId}>
          {options.map((o) => <option key={o.value} value={o.value} />)}
        </datalist>
      </>
    );
  }

  return (
    <input
      className="input compact"
      type="text"
      aria-label={`${field.label} value`}
      placeholder="Enter text…"
      value={String(cond.value ?? '')}
      onChange={(e) => onChange({ value: e.target.value })}
    />
  );
}

function GroupEditor({
  group,
  depth,
  fields,
  onChange,
  onRemove,
}: {
  group: FilterGroup;
  depth: number;
  fields: FilterFieldMeta[];
  onChange: (next: FilterGroup) => void;
  onRemove?: () => void;
}) {
  const byName = useMemo(() => new Map(fields.map((f) => [f.name, f])), [fields]);
  const groups = useMemo(() => ({
    core: fields.filter((f) => !f.custom && !f.relationship && f.kind !== 'date' && f.kind !== 'datetime'),
    dates: fields.filter((f) => !f.custom && !f.relationship && (f.kind === 'date' || f.kind === 'datetime')),
    rels: fields.filter((f) => f.relationship),
    custom: fields.filter((f) => f.custom),
  }), [fields]);

  const updateItem = (idx: number, nextItem: FilterCondition | FilterGroup) => {
    const list = [...group.conditions];
    list[idx] = nextItem;
    onChange({ ...group, conditions: list });
  };
  const removeItem = (idx: number) => {
    onChange({ ...group, conditions: group.conditions.filter((_, i) => i !== idx) });
  };

  return (
    <div className={`af-group${depth > 1 ? ' nested' : ''}`}>
      <div className="af-group-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="af-logic-badge">{depth === 1 ? 'Match records satisfying' : 'Nested group'}</span>
          <div className="segmented" role="group" aria-label="Condition match logic">
            <button type="button" aria-pressed={group.op === 'and'} onClick={() => onChange({ ...group, op: 'and' })}>ALL (AND)</button>
            <button type="button" aria-pressed={group.op === 'or'} onClick={() => onChange({ ...group, op: 'or' })}>ANY (OR)</button>
          </div>
        </div>
        {onRemove && (
          <IconButton size="sm" icon="trash" label="Remove group" onClick={onRemove} />
        )}
      </div>

      {group.conditions.length === 0 && (
        <p className="small muted">No conditions in this group yet. Add a condition below.</p>
      )}

      {group.conditions.map((item, idx) => (
        <div key={idx} className="stack-sm">
          {idx > 0 && <span className="af-cond-sep">{group.op}</span>}
          {isFilterGroup(item) ? (
            <GroupEditor
              group={item}
              depth={depth + 1}
              fields={fields}
              onChange={(nextSub) => updateItem(idx, nextSub)}
              onRemove={() => removeItem(idx)}
            />
          ) : (
            (() => {
              const f = byName.get(item.field) ?? fields[0];
              return (
                <div className="af-cond-row">
                  <ColoredSelect
                    className="input compact"
                    aria-label="Filter field"
                    value={f?.name ?? item.field}
                    onChange={(e) => {
                      const nextField = byName.get(e.target.value);
                      if (!nextField) return;
                      const nextOp = nextField.operators[0] ?? 'is';
                      const nextVal = nextOp === 'in' || nextOp === 'not_in' ? [] : '';
                      updateItem(idx, { field: nextField.name, op: nextOp, value: nextVal });
                    }}
                  >
                    {groups.core.length > 0 && (
                      <optgroup label="Core fields">
                        {groups.core.map((x) => <option key={x.name} value={x.name}>{x.label}</option>)}
                      </optgroup>
                    )}
                    {groups.dates.length > 0 && (
                      <optgroup label="Dates">
                        {groups.dates.map((x) => <option key={x.name} value={x.name}>{x.label}</option>)}
                      </optgroup>
                    )}
                    {groups.rels.length > 0 && (
                      <optgroup label="Relationships">
                        {groups.rels.map((x) => <option key={x.name} value={x.name}>{x.label}</option>)}
                      </optgroup>
                    )}
                    {groups.custom.length > 0 && (
                      <optgroup label="Custom fields">
                        {groups.custom.map((x) => <option key={x.name} value={x.name}>{x.label}</option>)}
                      </optgroup>
                    )}
                  </ColoredSelect>

                  <ColoredSelect
                    className="input compact"
                    aria-label="Filter operator"
                    value={item.op}
                    onChange={(e) => {
                      const nextOp = e.target.value as FilterOperator;
                      const nextMulti = nextOp === 'in' || nextOp === 'not_in';
                      const wasMulti = item.op === 'in' || item.op === 'not_in';
                      let nextVal: unknown = item.value;
                      if (NO_VALUE_OPS.has(nextOp)) nextVal = undefined;
                      else if (nextMulti && !wasMulti) nextVal = item.value ? [String(item.value)] : [];
                      else if (!nextMulti && wasMulti) nextVal = Array.isArray(item.value) ? (item.value[0] ?? '') : '';
                      updateItem(idx, { ...item, op: nextOp, value: nextVal, value2: nextOp === 'between' ? (item.value2 ?? '') : undefined });
                    }}
                  >
                    {(f?.operators ?? [item.op]).map((op) => (
                      <option key={op} value={op}>{OP_LABELS[op] ?? op}</option>
                    ))}
                  </ColoredSelect>

                  {f && (
                    <ConditionValueInput
                      field={f}
                      cond={item}
                      onChange={(patch) => updateItem(idx, { ...item, ...patch })}
                    />
                  )}

                  <IconButton size="sm" icon="x" label="Remove condition" onClick={() => removeItem(idx)} />
                </div>
              );
            })()
          )}
        </div>
      ))}

      <div className="af-group-actions">
        <Button size="sm" icon="plus" onClick={() => onChange({ ...group, conditions: [...group.conditions, defaultCondition(fields)] })}>
          Add filter
        </Button>
        {depth < 3 && (
          <Button size="sm" variant="ghost" onClick={() => onChange({ ...group, conditions: [...group.conditions, { op: group.op === 'and' ? 'or' : 'and', conditions: [defaultCondition(fields)] }] })}>
            + Nested group
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Reusable Advanced Filter Builder trigger button + accessible side-drawer editor.
 * Keeps draft edits isolated until Apply Filters is clicked.
 */
export function AdvancedFilterBuilder({
  title = 'Advanced filters',
  fields,
  value,
  onApply,
}: {
  title?: string;
  fields: FilterFieldMeta[];
  value: FilterGroup | null;
  onApply: (next: FilterGroup | null) => void;
}) {
  const lk = useLookups();
  const me = useMe();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<FilterGroup>(() => value ?? { op: 'and', conditions: [defaultCondition(fields)] });
  const [error, setError] = useState('');
  const activeCount = countFilterConditions(value);
  const byName = useMemo(() => new Map(fields.map((f) => [f.name, f])), [fields]);

  useEffect(() => {
    if (open) {
      setDraft(value && value.conditions.length > 0 ? structuredClone(value) : { op: 'and', conditions: [defaultCondition(fields)] });
      setError('');
    }
  }, [open, value, fields]);

  const labelLookup = useMemo(() => {
    const userMap = new Map((lk?.users ?? []).map((u) => [u.id, u.name]));
    const prodMap = new Map((lk?.products ?? []).map((p) => [p.id, p.name]));
    const pipeMap = new Map((lk?.pipelines ?? []).map((p) => [p.id, p.name]));
    const stageMap = new Map((lk?.pipelines ?? []).flatMap((p) => p.stages.map((s) => [s.id, `${p.name} · ${s.name}`])));
    return (f: FilterFieldMeta, val: string) => {
      if (val === CURRENT_USER_TOKEN) return me ? `Current user (${me.name})` : 'Current user';
      if (f.kind === 'user') return userMap.get(val) ?? val;
      if (f.ref === 'product') return prodMap.get(val) ?? val;
      if (f.ref === 'pipeline') return pipeMap.get(val) ?? val;
      if (f.ref === 'stage') return stageMap.get(val) ?? val;
      return f.values?.find((x) => x.value === val)?.label ?? val;
    };
  }, [lk, me]);

  const applyDraft = () => {
    if (draft.conditions.length === 0) {
      onApply(null);
      setOpen(false);
      return;
    }
    const problem = validateNode(draft, byName);
    if (problem) {
      setError(problem);
      return;
    }
    onApply(draft);
    setOpen(false);
  };

  return (
    <>
      <Button size="sm" variant={activeCount > 0 ? 'primary' : 'secondary'} icon="filter" onClick={() => setOpen(true)}>
        Filters{activeCount > 0 ? ` (${activeCount})` : ''}
      </Button>

      {open && (
        <Dialog
          title={title}
          description="Combine field rules, dates, relationships, and custom columns with AND / OR logic."
          onClose={() => setOpen(false)}
          side
          wide
        >
          <div className="stack">
            <GroupEditor group={draft} depth={1} fields={fields} onChange={(next) => { setDraft(next); setError(''); }} />

            {draft.conditions.length > 0 && (
              <div className="af-summary-box">
                <strong>Logic preview:</strong>{' '}
                {describeGroup(draft, byName, labelLookup)}
              </div>
            )}

            {error && <p className="af-error" role="alert">{error}</p>}

            <div className="form-actions" style={{ justifyContent: 'space-between' }}>
              <Button type="button" variant="ghost" onClick={() => { setDraft({ op: 'and', conditions: [] }); setError(''); }}>
                Clear all
              </Button>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button type="button" onClick={() => setOpen(false)}>Cancel</Button>
                <Button type="button" variant="primary" icon="check" onClick={applyDraft}>Apply filters</Button>
              </div>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
