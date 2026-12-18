'use client';
import { useEffect, useId, useState } from 'react';
import { api, qs } from '@/lib/client';
import { byKey, type Row } from '@/lib/objects';
import { Monogram } from './identity';
import { IconButton } from './ui';

/** Search-as-you-type picker for a linked record (school group, school branch or contact). */
export function RefPicker({ objectKey, value, label, onChange, id }: { objectKey: string; value: string | null; label?: string; onChange: (id: string | null, title?: string) => void; id?: string }) {
  const o = byKey(objectKey)!;
  const [text, setText] = useState(label ?? '');
  const [options, setOptions] = useState<Row[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const pick = (r: Row) => { const t = o.title(r); setText(t); onChange(r.id, t); setOpen(false); };
  useEffect(() => { setText(label ?? ''); }, [label]);
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    setOptions([]);
    setActive(0);
    const h = setTimeout(() => {
      api<{ rows: Row[] }>('GET', `/records/${o.slug}?${qs({ q: text, limit: 25 })}`, undefined, undefined, request.signal)
        .then((r) => { if (!request.signal.aborted) setOptions(r.rows); })
        .catch(() => { if (!request.signal.aborted) setOptions([]); });
    }, 200);
    return () => { request.abort(); clearTimeout(h); };
  }, [text, open, o.slug]);
  return (
    <div className="picker">
      <input
        id={id} className="input" role="combobox" aria-expanded={open} aria-controls={listId} autoComplete="off"
        placeholder={`Search ${o.plural.toLowerCase()}`} value={text}
        onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
        onChange={(e) => { setText(e.target.value); setActive(0); if (!e.target.value) onChange(null); }}
        onKeyDown={(e) => {
          if (open && e.key === 'Escape') { e.stopPropagation(); setOpen(false); return; }
          if (!open || !options.length) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(options.length - 1, a + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
          else if (e.key === 'Enter') { e.preventDefault(); pick(options[active]!); }

        }}
      />
      {value && <IconButton className="clear" size="sm" icon="x" label="Clear" onClick={() => { setText(''); onChange(null); }} />}
      {open && options.length > 0 && (
        <ul id={listId} role="listbox" className="menu">
          {options.map((r, i) => (
            <li key={r.id} id={`${listId}-${i}`} role="option" aria-selected={i === active} className={r.id === value ? 'active' : undefined} onMouseEnter={() => setActive(i)} onMouseDown={() => pick(r)}><Monogram name={o.title(r)} />{o.title(r) || 'Untitled'}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
