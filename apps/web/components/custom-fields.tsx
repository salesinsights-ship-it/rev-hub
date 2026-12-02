'use client';
// Screen pieces for custom fields: the input on record forms, the column picker and the extra filters on record tables.
import { useEffect, useRef, useState } from 'react';
import { customDisplay } from '@/lib/custom';
import type { Field } from './lookups';
import { Button } from './ui';
import './custom-fields.css';

/** The input for one custom field on a record form. */
export function CustomInput({ id, field: f, value, onChange }: { id: string; field: Field; value: unknown; onChange: (v: unknown) => void }) {
  if (f.type === 'checkbox') {
    return (
      <label className="cf-check">
        <input id={id} type="checkbox" checked={value === true || value === 'true'} onChange={(e) => onChange(e.target.checked)} />
        <span>Yes</span>
      </label>
    );
  }
  if (f.type === 'multi_select') {
    const list = Array.isArray(value) ? (value as string[]) : [];
    return (
      <div className="cf-chips" id={id}>
        {(f.values ?? []).map((o) => {
          const on = list.includes(o);
          return (
            <label key={o} className={`cf-chip${on ? ' on' : ''}`}>
              <input type="checkbox" checked={on} onChange={() => onChange(on ? list.filter((x) => x !== o) : [...list, o])} />
              {o}
            </label>
          );
        })}
      </div>
    );
  }
  if (f.type === 'dropdown') {
    return (
      <select id={id} className="input" value={String(value ?? '')} required={f.required} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{f.required ? 'Choose…' : '—'}</option>
        {(f.values ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        {typeof value === 'string' && value && !(f.values ?? []).includes(value) && <option value={value}>{value} (no longer a choice)</option>}
      </select>
    );
  }
  if (f.type === 'textarea') {
    return <textarea id={id} className="input cf-textarea" rows={3} maxLength={5000} required={f.required} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />;
  }
  const type = f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : f.type === 'url' ? 'url' : 'text';
  return (
    <input id={id} className="input" type={type === 'url' ? 'text' : type} inputMode={type === 'url' ? 'url' : undefined} step={type === 'number' ? 'any' : undefined}
      maxLength={f.type === 'text' ? 500 : undefined} required={f.required} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)}
      placeholder={f.type === 'url' ? 'www.example.com' : undefined} />
  );
}

/** Text for a custom value in a table cell or on the record page. */
export const customCell = (f: Field | undefined, v: unknown) => customDisplay(f?.type ?? 'text', v);

const storeKey = (slug: string) => `crm.columns.${slug}`;
export function savedColumns(slug: string): string[] {
  try { return JSON.parse(localStorage.getItem(storeKey(slug)) ?? '[]'); } catch { return []; }
}
export function saveColumns(slug: string, cols: string[]) {
  try { localStorage.setItem(storeKey(slug), JSON.stringify(cols)); } catch { /* storage off */ }
}

/** "Columns" button: tick custom fields to show them as extra table columns (remembered on this computer). */
export function ColumnsMenu({ fields, shown, onChange }: { fields: Field[]; shown: string[]; onChange: (names: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  const custom = fields.filter((f) => f.custom);
  if (custom.length === 0) return null;
  return (
    <div className="cf-menu-wrap" ref={ref}>
      <Button size="sm" icon="table" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Columns{shown.length ? ` (+${shown.length})` : ''}</Button>
      {open && (
        <div className="cf-menu" role="group" aria-label="Custom field columns">
          <p className="muted small">Show custom fields as columns</p>
          {custom.map((f) => (
            <label key={f.name} className="cf-menu-item">
              <input type="checkbox" checked={shown.includes(f.name)} onChange={(e) => onChange(e.target.checked ? [...shown, f.name] : shown.filter((x) => x !== f.name))} />
              <span>{f.label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

/** Filter controls for custom fields: "+ Filter" adds one; each shows the right control for its type. */
export function CustomFilters({ fields, values, onChange }: { fields: Field[]; values: Record<string, string>; onChange: (name: string, value: string | null) => void }) {
  const custom = fields.filter((f) => f.custom && f.type !== 'textarea');
  const [added, setAdded] = useState<string[]>([]);
  const active = custom.filter((f) => values[f.name] || added.includes(f.name));
  const available = custom.filter((f) => !active.includes(f));
  return (
    <>
      {active.map((f) => {
        const v = values[f.name] ?? '';
        const set = (x: string) => onChange(f.name, x || null);
        const label = `${f.label} filter`;
        let control;
        if (f.type === 'dropdown' || f.type === 'multi_select') {
          control = <select className="input" aria-label={label} value={v} onChange={(e) => set(e.target.value)}><option value="">Any {f.label.toLowerCase()}</option>{(f.values ?? []).map((o) => <option key={o} value={o}>{o}</option>)}<option value="none">No value</option></select>;
        } else if (f.type === 'checkbox') {
          control = <select className="input" aria-label={label} value={v} onChange={(e) => set(e.target.value)}><option value="">{f.label}: any</option><option value="true">{f.label}: yes</option><option value="false">{f.label}: no</option></select>;
        } else {
          control = <input key={`${f.name}:${v}`} className="input" aria-label={label} placeholder={f.label} type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'} defaultValue={v}
            onBlur={(e) => { if (e.target.value !== v) set(e.target.value); }} onKeyDown={(e) => { if (e.key === 'Enter') set(e.currentTarget.value); }} />;
        }
        return (
          <span key={f.name} className="cf-filter">
            {control}
            <button type="button" className="cf-filter-x" aria-label={`Remove ${f.label} filter`} onClick={() => { setAdded((a) => a.filter((x) => x !== f.name)); onChange(f.name, null); }}>×</button>
          </span>
        );
      })}
      {available.length > 0 && (
        <select className="input w-auto" aria-label="Add a filter on a custom field" value="" onChange={(e) => { if (e.target.value) setAdded((a) => [...a, e.target.value]); }}>
          <option value="">+ Filter</option>
          {available.map((f) => <option key={f.name} value={f.name}>{f.label}</option>)}
        </select>
      )}
    </>
  );
}
