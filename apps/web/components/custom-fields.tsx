'use client';
// Screen pieces for custom fields: form inputs, Manage Columns (show/hide/reorder + quick Add Column), and custom filters.
import { hue } from '@/lib/hue';
import { ColoredSelect } from '@/components/colored-select';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/client';
import { CUSTOM_TYPES, customDisplay } from '@/lib/custom';
import { resetFields, type Field } from './lookups';
import { Icon } from './icons';
import { Alert, Button, Dialog, IconButton, useFeedback } from './ui';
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
            <label key={o} data-hue={hue(o)} className={`cf-chip${on ? ' on' : ''}`}>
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
      <ColoredSelect id={id} className="input" value={String(value ?? '')} required={f.required} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{f.required ? 'Choose…' : '—'}</option>
        {(f.values ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        {typeof value === 'string' && value && !(f.values ?? []).includes(value) && <option value={value}>{value} (no longer a choice)</option>}
      </ColoredSelect>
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

export interface ColumnChoice { key: string; label: string; custom?: boolean }

/**
 * Manage Columns popover (Phase 2): show, hide, and reorder both built-in and custom fields,
 * reset to defaults, and (for admins) quickly create a new custom column right from the table.
 */
export function ColumnsMenu({
  slug, singular, available, visible, isCustomSet, isAdmin, onChange, onReset, onFieldAdded,
}: {
  slug: string;
  singular: string;
  available: ColumnChoice[];
  visible: string[];
  isCustomSet: boolean;
  isAdmin: boolean;
  onChange: (keys: string[]) => void;
  onReset: () => void;
  onFieldAdded: (newFieldKey: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);

  const byKey = new Map(available.map((c) => [c.key, c]));
  const activeCols = visible.map((k) => byKey.get(k)).filter((x): x is ColumnChoice => !!x);
  const hiddenCols = available.filter((c) => !visible.includes(c.key));

  const move = (idx: number, dir: -1 | 1) => {
    const next = [...visible];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    onChange(next);
  };

  // Drag a visible column onto another to put it there; saved to your account like the arrow buttons.
  const dropOn = (target: string) => {
    if (!dragKey || dragKey === target) return;
    const next = visible.filter((k) => k !== dragKey);
    next.splice(next.indexOf(target), 0, dragKey);
    onChange(next);
  };

  const toggle = (key: string, checked: boolean) => {
    if (checked) onChange([...visible, key]);
    else if (visible.length > 1) onChange(visible.filter((k) => k !== key));
  };

  return (
    <div className="cf-menu-wrap" ref={ref}>
      <Button size="sm" icon="table" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Columns{isCustomSet ? ` (${visible.length})` : ''}
      </Button>
      {open && (
        <div className="cf-menu cf-menu-wide" role="group" aria-label="Manage table columns">
          <div className="cf-menu-head">
            <span className="muted small">Visible &amp; order</span>
            {isCustomSet && <button type="button" className="link-btn small" onClick={onReset}>Reset</button>}
          </div>
          <div className="cf-menu-list">
            {activeCols.map((c, idx) => (
              <div key={c.key} className={`cf-menu-row draggable-row${dragKey === c.key ? ' dragging' : ''}${overKey === c.key && dragKey !== c.key ? ' over' : ''}`}
                draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.key); setDragKey(c.key); }}
                onDragOver={(e) => { if (dragKey) { e.preventDefault(); setOverKey(c.key); } }} onDragLeave={() => setOverKey((k) => (k === c.key ? null : k))}
                onDrop={(e) => { e.preventDefault(); dropOn(c.key); setOverKey(null); setDragKey(null); }} onDragEnd={() => { setDragKey(null); setOverKey(null); }}>
                <span className="row-grip" aria-hidden title="Drag to reorder"><Icon name="grid" size={12} /></span>
                <label className="cf-menu-item">
                  <input type="checkbox" checked disabled={visible.length <= 1} onChange={(e) => toggle(c.key, e.target.checked)} />
                  <span>{c.label}</span>
                  {c.custom && <span className="cf-tag">Custom</span>}
                </label>
                <div className="cf-move">
                  <IconButton size="sm" icon="chevronDown" className="flip" disabled={idx === 0} label={`Move ${c.label} up`} onClick={() => move(idx, -1)} />
                  <IconButton size="sm" icon="chevronDown" disabled={idx === activeCols.length - 1} label={`Move ${c.label} down`} onClick={() => move(idx, 1)} />
                </div>
              </div>
            ))}
            {hiddenCols.length > 0 && <div className="cf-menu-sep">Available columns</div>}
            {hiddenCols.map((c) => (
              <div key={c.key} className="cf-menu-row">
                <label className="cf-menu-item">
                  <input type="checkbox" checked={false} onChange={(e) => toggle(c.key, e.target.checked)} />
                  <span>{c.label}</span>
                  {c.custom && <span className="cf-tag">Custom</span>}
                </label>
              </div>
            ))}
          </div>
          {isAdmin && (
            <div className="cf-menu-foot">
              <Button size="sm" icon="plus" onClick={() => { setOpen(false); setAdding(true); }}>Add column</Button>
            </div>
          )}
        </div>
      )}
      {adding && (
        <QuickAddColumnDialog
          slug={slug}
          singular={singular}
          onClose={() => setAdding(false)}
          onCreated={(name) => {
            setAdding(false);
            resetFields();
            onFieldAdded(name);
          }}
        />
      )}
    </div>
  );
}

function QuickAddColumnDialog({
  slug, singular, onClose, onCreated,
}: { slug: string; singular: string; onClose: () => void; onCreated: (fieldName: string) => void }) {
  const { toast } = useFeedback();
  const [label, setLabel] = useState('');
  const [type, setType] = useState('text');
  const [options, setOptions] = useState('');
  const [helpText, setHelpText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const hasChoices = type === 'dropdown' || type === 'multi_select';

  return (
    <Dialog wide title={`Add column to ${singular.toLowerCase()}s`} description="Creates a custom field stored on your records without modifying existing values." onClose={onClose}>
      <form className="form" onSubmit={async (e) => {
        e.preventDefault();
        setError('');
        setBusy(true);
        try {
          const created = await api<{ name: string; label: string }>('POST', '/custom-fields', {
            objectType: slug,
            label,
            type,
            helpText: helpText || null,
            ...(hasChoices ? { options: options.split('\n') } : {}),
          });
          toast(`Column “${created.label}” added.`);
          onCreated(created.name);
        } catch (x) {
          setError(x instanceof ApiError ? x.message : 'Could not add column');
          setBusy(false);
        }
      }}>
        <label className="field"><span>Column name<span className="req">*</span></span><input className="input" required maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="For example: Curriculum board" autoFocus /></label>
        <div className="field">
          <span>Type</span>
          <div className="cf-types" role="group" aria-label="Column type">
            {CUSTOM_TYPES.map((t) => (
              <button key={t.value} type="button" className="cf-type" aria-pressed={type === t.value} onClick={() => setType(t.value)}>
                <strong>{t.label}</strong><small>{t.hint}</small>
              </button>
            ))}
          </div>
        </div>
        {hasChoices && (
          <label className="field"><span>Choices, one per line<span className="req">*</span></span>
            <textarea className="input cf-textarea" rows={4} required value={options} onChange={(e) => setOptions(e.target.value)} placeholder={'Option A\nOption B'} />
          </label>
        )}
        <label className="field"><span>Help text</span><input className="input" maxLength={500} value={helpText} onChange={(e) => setHelpText(e.target.value)} placeholder="Optional description" /></label>
        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <Button variant="primary" loading={busy}>Add column</Button>
          <Button type="button" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Dialog>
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
          control = <ColoredSelect className="input" aria-label={label} value={v} onChange={(e) => set(e.target.value)}><option value="">Any {f.label.toLowerCase()}</option>{(f.values ?? []).map((o) => <option key={o} value={o}>{o}</option>)}<option value="none">No value</option></ColoredSelect>;
        } else if (f.type === 'checkbox') {
          control = <ColoredSelect className="input" aria-label={label} value={v} onChange={(e) => set(e.target.value)}><option value="">{f.label}: any</option><option value="true">{f.label}: yes</option><option value="false">{f.label}: no</option></ColoredSelect>;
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
        <ColoredSelect className="input w-auto" aria-label="Add a filter on a custom field" value="" onChange={(e) => { if (e.target.value) setAdded((a) => [...a, e.target.value]); }}>
          <option value="">+ Filter</option>
          {available.map((f) => <option key={f.name} value={f.name}>{f.label}</option>)}
        </ColoredSelect>
      )}
    </>
  );
}
