'use client';
import { useState, type FormEvent } from 'react';
import { ApiError } from '@/lib/client';
import { LEAD_STATUS, type Refs, type Row } from '@/lib/objects';
import { flatten } from '@/lib/custom';
import { CustomInput } from './custom-fields';
import { useLookups, type Field } from './lookups';
import { RefPicker } from './ref-picker';
import { Alert, Button } from './ui';

const HIDDEN_ON_CREATE = new Set(['latestSource', 'lostReason', 'disqualifyReason']);
const ADMIN_ONLY_ON_EDIT = new Set(['originalSource', 'originalSourceDetail']);

/** One form for creating and editing any record type, built from the API's field list. */
export function RecordForm({ fields, initial: given, refs, mode, isAdmin, onSubmit, onCancel, extra }: {
  fields: Field[]; initial: Row | Record<string, unknown>; refs?: Refs; mode: 'create' | 'edit'; isAdmin: boolean;
  onSubmit: (changes: Record<string, unknown>) => Promise<void>; onCancel?: () => void; extra?: React.ReactNode;
}) {
  const lk = useLookups();
  const [initial] = useState(() => flatten(given));
  const [v, setV] = useState<Record<string, unknown>>({ ...initial });
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: string, val: unknown) => setV((p) => ({ ...p, [k]: val }));

  const isDisq = v.status === 'disqualified' || String(v.leadStatus ?? '').toLowerCase() === 'disqualified';
  const shown = fields.filter((f) => (mode === 'create' ? !HIDDEN_ON_CREATE.has(f.name) || (f.name === 'disqualifyReason' && isDisq) : true))
    .filter((f) => !(mode === 'edit' && ADMIN_ONLY_ON_EDIT.has(f.name) && !isAdmin))
    .filter((f) => !(f.name === 'disqualifyReason' && !isDisq && !initial.disqualifyReason))
    .filter((f) => !(f.name === 'lostReason' && mode === 'create'));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    const changes: Record<string, unknown> = {};
    for (const f of shown) {
      const before = initial[f.name] ?? null;
      const raw = v[f.name] === '' ? null : v[f.name] ?? null;
      const after = Array.isArray(raw) && raw.length === 0 ? null : raw;
      if (mode === 'create' ? after !== null && !(f.custom && f.type === 'checkbox' && after === false) : JSON.stringify(after ?? null) !== JSON.stringify(before ?? null) && String(after ?? '') !== String(before ?? '')) changes[f.name] = after;
    }
    setBusy(true);
    try { await onSubmit(changes); } catch (err) { setError(err instanceof ApiError ? err.message : 'Something went wrong'); } finally { setBusy(false); }
  }

  const pipeline = lk?.pipelines.find((p) => p.id === v.pipelineId);
  const control = (f: Field) => {
    const id = `f-${f.name}`;
    const val = v[f.name] ?? '';
    if (f.custom) return <CustomInput id={id} field={f} value={v[f.name]} onChange={(x) => set(f.name, x)} />;
    if (f.type === 'enum' || f.suggestions?.length) {
      const choices = f.values ?? f.suggestions ?? [];
      const cur = String(val);
      return (
        <select id={id} className="input" value={cur} onChange={(e) => set(f.name, e.target.value || null)} required={f.required}>
          <option value="">{f.required ? 'Choose…' : '—'}</option>
          {choices.map((x) => <option key={x} value={x}>{f.name === 'status' ? LEAD_STATUS[x] ?? x : f.name === 'whatsappConsent' ? ({ unknown: 'Not asked', opted_in: 'Opted in', opted_out: 'Opted out' } as Record<string, string>)[x] : x}</option>)}
          {cur && !choices.includes(cur) && <option value={cur}>{cur}</option>}
        </select>
      );
    }
    if (f.type === 'user') {
      return (
        <select id={id} className="input" value={String(val)} onChange={(e) => set(f.name, e.target.value || null)}>
          <option value="">No owner</option>
          {lk?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      );
    }
    if (f.type === 'ref' && f.ref === 'product') {
      return <select id={id} className="input" value={String(val)} onChange={(e) => set(f.name, e.target.value || null)}><option value="">—</option>{lk?.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>;
    }
    if (f.type === 'ref' && f.ref === 'pipeline') {
      return <select id={id} className="input" value={String(val)} required onChange={(e) => { set(f.name, e.target.value || null); set('stageId', null); }}><option value="">Choose…</option>{lk?.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>;
    }
    if (f.type === 'ref' && f.ref === 'stage') {
      return <select id={id} className="input" value={String(val)} onChange={(e) => set(f.name, e.target.value || null)}><option value="">{mode === 'create' ? 'First stage' : '—'}</option>{pipeline?.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>;
    }
    if (f.type === 'ref') {
      return <RefPicker id={id} objectKey={f.ref!} value={(v[f.name] as string) ?? null} label={labels[f.name] ?? (refs?.[f.ref!]?.[String(initial[f.name])] ?? '')} onChange={(rid, t) => { set(f.name, rid); setLabels((p) => ({ ...p, [f.name]: t ?? '' })); }} />;
    }
    const type = f.type === 'int' || f.type === 'money' ? 'number' : f.type === 'date' ? 'date' : f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : 'text';
    return <input id={id} className="input" type={type} step={f.type === 'money' ? '0.01' : undefined} min={type === 'number' ? 0 : undefined} value={String(val)} required={f.required} onChange={(e) => set(f.name, e.target.value)} />;
  };

  return (
    <form onSubmit={submit} className="form">
      {shown.map((f, i) => (
        <div key={f.name} className="field-wrap">
          {f.custom && !shown[i - 1]?.custom && <div className="cf-divider">Custom fields</div>}
          {f.custom && (f.type === 'checkbox' || f.type === 'multi_select') ? (
            <fieldset className="field cf-fieldset">
              <legend>{f.label}{f.required && <span className="req" aria-hidden>*</span>}</legend>
              {control(f)}
              {f.helpText && <small className="muted">{f.helpText}</small>}
            </fieldset>
          ) : (
            <label htmlFor={`f-${f.name}`} className="field">
              <span>{f.label}{f.required && <span className="req" aria-hidden>*</span>}</span>
              {control(f)}
              {f.helpText && <small className="muted">{f.helpText}</small>}
            </label>
          )}
        </div>
      ))}
      {extra}
      {error && <Alert>{error}</Alert>}
      <div className="form-actions">
        <Button variant="primary" loading={busy}>{busy ? 'Saving…' : mode === 'create' ? 'Create' : 'Save changes'}</Button>
        {onCancel && <Button type="button" onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}
