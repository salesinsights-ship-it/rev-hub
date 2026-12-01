'use client';
import { useEffect, useId, useState } from 'react';
import { api, qs } from '@/lib/client';
import { byKey, type Row } from '@/lib/objects';

/** Search-as-you-type picker for a linked record (school group, school branch or contact). */
export function RefPicker({ objectKey, value, label, onChange, id }: { objectKey: string; value: string | null; label?: string; onChange: (id: string | null, title?: string) => void; id?: string }) {
  const o = byKey(objectKey)!;
  const [text, setText] = useState(label ?? '');
  const [options, setOptions] = useState<Row[]>([]);
  const [open, setOpen] = useState(false);
  const listId = useId();
  useEffect(() => { setText(label ?? ''); }, [label]);
  useEffect(() => {
    if (!open) return;
    const h = setTimeout(() => {
      api<{ rows: Row[] }>('GET', `/records/${o.slug}?${qs({ q: text, limit: 25 })}`).then((r) => setOptions(r.rows)).catch(() => setOptions([]));
    }, 200);
    return () => clearTimeout(h);
  }, [text, open, o.slug]);
  return (
    <div style={{ position: 'relative' }}>
      <input
        id={id} className="input" role="combobox" aria-expanded={open} aria-controls={listId} autoComplete="off"
        placeholder={`Search ${o.plural.toLowerCase()}`} value={text}
        onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => { setText(e.target.value); if (!e.target.value) onChange(null); }}
      />
      {value && <button type="button" className="link-btn" style={{ position: 'absolute', right: 8, top: 10 }} onClick={() => { setText(''); onChange(null); }} aria-label="Clear">✕</button>}
      {open && options.length > 0 && (
        <ul id={listId} role="listbox" className="menu">
          {options.map((r) => (
            <li key={r.id} role="option" aria-selected={r.id === value} onMouseDown={() => { const t = o.title(r); setText(t); onChange(r.id, t); setOpen(false); }}>{o.title(r)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
