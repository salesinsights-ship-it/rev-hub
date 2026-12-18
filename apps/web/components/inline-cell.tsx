'use client';
import { Monogram } from './identity';
import { ColoredSelect } from '@/components/colored-select';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/client';
import { valueOf } from '@/lib/custom';
import { cell, type Column, type ObjectUi, type Refs, type Row } from '@/lib/objects';
import { customCell } from './custom-fields';
import { Icon } from './icons';
import { useLookups, type Field } from './lookups';
import { RefPicker } from './ref-picker';
import { Badge, Button, toneFor, useFeedback } from './ui';

const READ_ONLY_KEYS = new Set([
  'createdAt', 'updatedAt', 'lastActivityAt', 'branchCount', 'probability', 'originalSource', 'originalSourceDetail',
]);

function actualFieldKey(o: ObjectUi, colKey: string): string | null {
  if (READ_ONLY_KEYS.has(colKey)) return null;
  if (colKey === 'name') {
    if (o.key === 'lead') return 'title';
    if (o.key === 'deal' || o.key === 'school_group') return 'name';
    return null; // contact & school_branch titles are combined from two columns
  }
  return colKey;
}

export function InlineCell({
  o, slug, col, customField, row, refs, fields, editable, isPrimary, onSaved, onNeedsExtra, onStale,
}: {
  o: ObjectUi;
  slug: string;
  col?: Column;
  customField?: Field;
  row: Row;
  refs: Refs;
  fields: Field[];
  editable: boolean;
  isPrimary?: boolean;
  onSaved: (patch: Record<string, unknown>, updatedAt?: string, newRefs?: Partial<Refs>) => void;
  onNeedsExtra: (row: Row, key: string, value: unknown, message: string) => void;
  onStale: () => void;
}) {
  const lk = useLookups();
  const { toast } = useFeedback();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [err, setErr] = useState('');
  const [draft, setDraft] = useState<unknown>(null);
  const [refLabel, setRefLabel] = useState('');
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(null);

  const colKey = customField ? customField.name : col!.key;
  const fieldKey = customField ? customField.name : actualFieldKey(o, colKey);
  const fieldDef = customField ?? fields.find((f) => f.name === fieldKey);
  const canEditCell = editable && !!fieldKey && !!fieldDef;

  const rawValue = customField ? valueOf(row, customField.name) : fieldKey ? row[fieldKey] : undefined;

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  const startEdit = () => {
    if (!canEditCell || saving) return;
    setErr('');
    setDraft(rawValue ?? (customField?.type === 'multi_select' ? [] : ''));
    if (fieldDef?.type === 'ref' && fieldDef.ref && rawValue) {
      setRefLabel(refs[fieldDef.ref]?.[String(rawValue)] ?? '');
    } else {
      setRefLabel('');
    }
    setEditing(true);
  };

  async function commit(nextRaw: unknown, extraRefLabel?: string) {
    if (!fieldKey || saving) return;
    const normalized = nextRaw === '' ? null : Array.isArray(nextRaw) && nextRaw.length === 0 ? null : nextRaw;
    const prev = rawValue ?? null;
    if (JSON.stringify(normalized ?? null) === JSON.stringify(prev) && String(normalized ?? '') === String(prev ?? '')) {
      setEditing(false);
      setErr('');
      return;
    }

    setSaving(true);
    setErr('');
    try {
      const res = await api<{ changed: string[]; updatedAt?: string }>(
        'PATCH',
        `/records/${slug}/${row.id}`,
        { [fieldKey]: normalized },
        row.updatedAt ? { 'if-match': String(row.updatedAt) } : undefined,
      );
      setEditing(false);
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1400);

      const patch: Record<string, unknown> = {};
      if (customField) {
        const key = customField.name.slice('props.'.length);
        patch.props = { ...((row.props as Record<string, unknown>) ?? {}), [key]: normalized };
      } else {
        patch[fieldKey] = normalized;
        if (fieldKey === 'pipelineId') {
          const pl = lk?.pipelines.find((p) => p.id === normalized);
          if (pl?.stages[0]) patch.stageId = pl.stages[0].id;
        }
        if (fieldKey === 'stageId') {
          const pl = lk?.pipelines.find((p) => p.id === row.pipelineId);
          const st = pl?.stages.find((s) => s.id === normalized);
          if (st) patch.probability = st.probability;
        }
      }
      const newRefs: Partial<Refs> | undefined =
        fieldDef?.type === 'ref' && fieldDef.ref && normalized && extraRefLabel
          ? { [fieldDef.ref]: { ...(refs[fieldDef.ref] ?? {}), [String(normalized)]: extraRefLabel } }
          : undefined;
      onSaved(patch, res.updatedAt, newRefs);
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.status === 409 && e.details?.stale) {
          setEditing(false);
          toast(e.message, 'danger');
          onStale();
          return;
        }
        if (e.status === 400 && /Give a reason for disqualifying|Give a lost reason|Add the amount and close date/.test(e.message)) {
          setEditing(false);
          onNeedsExtra(row, fieldKey, normalized, e.message);
          return;
        }
        setErr(e.message);
        toast(e.message, 'danger');
      } else {
        setErr('Could not save');
        toast('Could not save change', 'danger');
      }
    } finally {
      setSaving(false);
    }
  }

  // Checkbox custom fields toggle with one click.
  if (customField?.type === 'checkbox' && canEditCell) {
    const checked = rawValue === true || rawValue === 'true';
    return (
      <div className={`inline-cell${saving ? ' is-saving' : ''}`}>
        <label className="inline-check">
          <input
            type="checkbox"
            checked={checked}
            disabled={saving}
            aria-label={`${customField.label} for ${o.title(row)}`}
            onChange={(e) => commit(e.target.checked)}
          />
          <span>{checked ? 'Yes' : 'No'}</span>
        </label>
        {saving && <span className="spinner inline-spin" aria-hidden />}
        {savedFlash && <span className="inline-saved" aria-live="polite"><Icon name="check" size={12} /></span>}
      </div>
    );
  }

  if (editing && fieldDef) {
    const cancel = () => { setEditing(false); setErr(''); };
    if (fieldDef.type === 'multi_select') {
      const list = Array.isArray(draft) ? (draft as string[]) : [];
      return (
        <div className="inline-pop">
          <div className="cf-chips">
            {(fieldDef.values ?? []).map((opt) => {
              const on = list.includes(opt);
              return (
                <label key={opt} className={`cf-chip${on ? ' on' : ''}`}>
                  <input type="checkbox" checked={on} onChange={() => setDraft(on ? list.filter((x) => x !== opt) : [...list, opt])} />
                  {opt}
                </label>
              );
            })}
          </div>
          {err && <span className="error small">{err}</span>}
          <div className="inline-pop-actions">
            <Button size="sm" variant="primary" loading={saving} onClick={() => commit(list)}>Save</Button>
            <Button size="sm" onClick={cancel}>Cancel</Button>
          </div>
        </div>
      );
    }

    if (fieldDef.type === 'ref' && fieldDef.ref && !['product', 'pipeline', 'stage'].includes(fieldDef.ref)) {
      return (
        <div className="inline-pop">
          <RefPicker
            objectKey={fieldDef.ref}
            value={(draft as string) || null}
            label={refLabel}
            onChange={(rid, lbl) => {
              setDraft(rid);
              setRefLabel(lbl ?? '');
              commit(rid, lbl);
            }}
          />
          {err && <span className="error small">{err}</span>}
          <div className="inline-pop-actions">
            <Button size="sm" onClick={cancel}>Cancel</Button>
          </div>
        </div>
      );
    }

    if (fieldDef.type === 'enum' || fieldDef.type === 'user' || fieldDef.type === 'dropdown' || fieldDef.suggestions?.length || (fieldDef.type === 'ref' && ['product', 'pipeline', 'stage'].includes(fieldDef.ref ?? ''))) {
      let opts: { value: string; label: string }[] = [];
      if (fieldDef.type === 'user') opts = (lk?.users ?? []).map((u) => ({ value: u.id, label: u.name }));
      else if (fieldDef.ref === 'product') opts = (lk?.products ?? []).map((p) => ({ value: p.id, label: p.name }));
      else if (fieldDef.ref === 'pipeline') opts = (lk?.pipelines ?? []).map((p) => ({ value: p.id, label: p.name }));
      else if (fieldDef.ref === 'stage') {
        const pl = lk?.pipelines.find((p) => p.id === row.pipelineId);
        opts = (pl?.stages ?? []).map((s) => ({ value: s.id, label: s.name }));
      } else {
        const vals = fieldDef.values ?? fieldDef.suggestions ?? [];
        opts = vals.map((v) => ({
          value: v,
          label: fieldDef.name === 'whatsappConsent'
            ? ({ unknown: 'Not asked', opted_in: 'Opted in', opted_out: 'Opted out' } as Record<string, string>)[v] ?? v
            : fieldDef.name === 'status' ? (v[0]!.toUpperCase() + v.slice(1)) : v,
        }));
      }
      const cur = String(draft ?? '');
      if (cur && !opts.some((x) => x.value === cur)) opts = [{ value: cur, label: cur }, ...opts];
      return (
        <div className="inline-editor">
          <ColoredSelect
            ref={inputRef as React.RefObject<HTMLSelectElement>}
            className="input compact"
            disabled={saving}
            value={cur}
            aria-invalid={!!err || undefined}
            onChange={(e) => commit(e.target.value || null)}
            onBlur={() => { if (!saving && !err) cancel(); }}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); cancel(); } }}
          >
            {!fieldDef.required && <option value="">—</option>}
            {opts.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
          </ColoredSelect>
          {saving && <span className="spinner inline-spin" aria-hidden />}
          {err && <span className="error small">{err}</span>}
        </div>
      );
    }

    const inputType =
      fieldDef.type === 'date' ? 'date'
        : fieldDef.type === 'int' || fieldDef.type === 'money' || fieldDef.type === 'number' ? 'number'
          : fieldDef.type === 'email' ? 'email'
            : fieldDef.type === 'phone' ? 'tel'
              : 'text';
    return (
      <div className="inline-editor">
        <input
          ref={inputRef as React.RefObject<HTMLInputElement>}
          className="input compact"
          type={inputType}
          step={fieldDef.type === 'money' || fieldDef.type === 'number' ? 'any' : undefined}
          disabled={saving}
          value={String(draft ?? '')}
          aria-invalid={!!err || undefined}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); commit(draft); }
            if (e.key === 'Escape') { e.stopPropagation(); cancel(); }
          }}
          onBlur={() => { if (!saving) commit(draft); }}
        />
        {saving && <span className="spinner inline-spin" aria-hidden />}
        {err && <span className="error small">{err}</span>}
      </div>
    );
  }

  const display = customField ? customCell(customField, rawValue) : cell(o, col!, row, refs);
  const content = isPrimary ? (
    <Link className="row-title" title={o.title(row)} href={`/records/${slug}/${row.id}`}>{['contacts', 'school-branches', 'school-groups', 'leads'].includes(slug) && <Monogram name={o.title(row)} />}{display || 'Untitled'}</Link>
  ) : col?.kind === 'status' || col?.kind === 'disposition' ? (
    display ? <Badge tone={toneFor(String(rawValue))}>{display}</Badge> : <span className="muted">—</span>
  ) : (['lifecycleStage', 'stageId', 'originalSource', 'priority', 'emailDisposition'].includes(col?.key ?? '') || customField?.type === 'dropdown') && display ? (
    <Badge tone={toneFor(String(rawValue))}>{display}</Badge>
  ) : (
    display || <span className="muted">—</span>
  );

  if (!canEditCell) return <>{content}</>;

  return (
    <div className="inline-cell" onDoubleClick={startEdit}>
      <span className="inline-val">{content}</span>
      {savedFlash && <span className="inline-saved" aria-live="polite" title="Saved"><Icon name="check" size={12} /></span>}
      <button
        type="button"
        className="inline-edit-btn"
        aria-label={`Edit ${customField?.label ?? col?.label} for ${o.title(row)}`}
        title={`Edit ${customField?.label ?? col?.label}`}
        onClick={(e) => { e.stopPropagation(); startEdit(); }}
      >
        <Icon name="edit" size={12} />
      </button>
    </div>
  );
}
