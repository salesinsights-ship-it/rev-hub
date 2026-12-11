'use client';
import { motion } from 'framer-motion';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, qs } from '@/lib/client';
import { OBJECTS, type Row } from '@/lib/objects';
import { Icon, type IconName } from './icons';
import { SURAASA_SPRING } from './motion';
import { Dialog, Kbd, Skeleton } from './ui';

export const OBJECT_ICON: Record<string, IconName> = { contact: 'contact', school_branch: 'branch', school_group: 'group', lead: 'lead', deal: 'deal' };

const GO: [key: string, href: string, label: string][] = [
  ['h', '/', 'Home'], ['t', '/tasks', 'Tasks'], ['c', '/records/contacts', 'Contacts'], ['s', '/records/school-branches', 'School branches'],
  ['g', '/records/school-groups', 'School groups'], ['l', '/records/leads', 'Leads'], ['d', '/deals/board', 'Deals board'],
];

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
};

/**
 * Global keys: Ctrl/Cmd+K search, ? shortcut list, G then a letter to go somewhere,
 * N for a new record on a list page, / to focus the list's search box.
 */
export function useShortcuts({ openPalette, openHelp }: { openPalette: () => void; openHelp: () => void }) {
  const router = useRouter();
  const open = useRef({ openPalette, openHelp });
  open.current = { openPalette, openHelp };
  useEffect(() => {
    let pendingG = 0;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open.current.openPalette(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target) || document.querySelector('[role="dialog"]')) return;
      if (pendingG && Date.now() - pendingG < 1200) {
        pendingG = 0;
        const hit = GO.find(([k]) => k === e.key.toLowerCase());
        if (hit) { e.preventDefault(); router.push(hit[1]); }
        return;
      }
      if (e.key === 'g') { pendingG = Date.now(); return; }
      if (e.key === '?') { e.preventDefault(); open.current.openHelp(); return; }
      if (e.key === '/') { const s = document.querySelector<HTMLInputElement>('[data-page-search]'); if (s) { e.preventDefault(); s.focus(); } return; }
      if (e.key === 'n') { e.preventDefault(); window.dispatchEvent(new CustomEvent('crm:new')); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [router]);
}

interface Hit { id: string; group: string; label: string; sub?: string; icon: IconName; href: string }

/** Ctrl+K: search every record type at once, or jump to a page or a "new record" form. */
export function CommandPalette({ onClose, isAdmin }: { onClose: () => void; isAdmin: boolean }) {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [records, setRecords] = useState<Hit[]>([]);
  const [loading, setLoading] = useState(false);
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  const commands = useMemo<Hit[]>(() => [
    ...GO.map(([, href, label]) => ({ id: `go${href}`, group: 'Go to', label, icon: 'chevronRight' as IconName, href })),
    ...OBJECTS.map((o) => ({ id: `new-${o.key}`, group: 'Create', label: `New ${o.singular.toLowerCase()}`, icon: 'plus' as IconName, href: `/records/${o.slug}?new=1` })),
    { id: 'task', group: 'Create', label: 'New task', icon: 'plus', href: '/tasks?new=1' },
    ...(isAdmin ? [
      { id: 'users', group: 'Settings', label: 'Users and teams', icon: 'users' as IconName, href: '/settings/users' },
      { id: 'pipes', group: 'Settings', label: 'Pipelines', icon: 'pipeline' as IconName, href: '/settings/pipelines' },
      { id: 'hygiene', group: 'Settings', label: 'Database & hygiene', icon: 'shield' as IconName, href: '/settings/hygiene' },
    ] : []),
  ], [isAdmin]);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setRecords([]); setLoading(false); return; }
    setLoading(true);
    let live = true;
    const h = setTimeout(async () => {
      const results = await Promise.all(OBJECTS.map((o) =>
        api<{ rows: Row[]; refs: Record<string, Record<string, string>> }>('GET', `/records/${o.slug}?${qs({ q: term, limit: 5 })}`)
          .then((r) => r.rows.map<Hit>((x) => ({ id: `${o.key}:${x.id}`, group: o.plural, label: o.title(x) || 'Untitled', sub: o.singular, icon: OBJECT_ICON[o.key]!, href: `/records/${o.slug}/${x.id}` })))
          .catch(() => [] as Hit[])));
      if (live) { setRecords(results.flat()); setLoading(false); }
    }, 180);
    return () => { live = false; clearTimeout(h); };
  }, [q]);

  const term = q.trim().toLowerCase();
  const items = [...records, ...commands.filter((c) => !term || c.label.toLowerCase().includes(term))];
  useEffect(() => { setSel(0); }, [q, records.length]);
  useEffect(() => { listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  const go = (h: Hit | undefined) => { if (!h) return; onClose(); router.push(h.href); };

  let lastGroup = '';
  return (
    <motion.div
      className="overlay palette-overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.14 }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <motion.div
        className="dialog palette"
        role="dialog"
        aria-modal="true"
        aria-label="Search and commands"
        initial={{ opacity: 0, y: -12, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={SURAASA_SPRING}
      >
        <div className="palette-input">
          <Icon name="search" size={18} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search contacts, schools, leads, deals… or type a command"
            role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={items[sel] ? `pi-${items[sel].id}` : undefined}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
              else if (e.key === 'Enter') { e.preventDefault(); go(items[sel]); }
              else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
            }} />
        </div>
        <ul id="palette-list" ref={listRef} className="palette-list" role="listbox" aria-label="Results">
          {items.length === 0 && !loading && <li className="empty"><strong>No matches</strong><p>Try a name, email, phone number or school.</p></li>}
          {items.map((h, i) => {
            const head = h.group !== lastGroup ? <li key={`g-${h.group}`} className="palette-group" role="presentation">{h.group}</li> : null;
            lastGroup = h.group;
            return [head, (
              <li key={h.id} id={`pi-${h.id}`} role="option" aria-selected={i === sel} className="palette-item" onMouseMove={() => setSel(i)} onClick={() => go(h)}>
                <Icon name={h.icon} /><span>{h.label}</span>{h.sub && <small>{h.sub}</small>}
              </li>
            )];
          })}
          {loading && <li className="palette-loading" role="presentation"><span className="sr-only">Searching…</span>{[70, 55, 62].map((w) => <span key={w} className="palette-skeleton"><Skeleton width={16} height={16} /><Skeleton width={`${w}%`} height={14} /></span>)}</li>}
        </ul>
        <div className="palette-foot"><span><Kbd>↑</Kbd> <Kbd>↓</Kbd> move</span><span><Kbd>Enter</Kbd> open</span><span><Kbd>Esc</Kbd> close</span></div>
      </motion.div>
    </motion.div>
  );
}

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  const rows: [string, string[]][] = [
    ['Search everything', ['Ctrl', 'K']], ['New record on this page', ['N']], ['Search this list', ['/']], ['Show these shortcuts', ['?']],
    ...GO.map(([k, , label]) => [`Go to ${label.toLowerCase()}`, ['G', k.toUpperCase()]] as [string, string[]]),
  ];
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose}>
      <dl className="shortcut-list">
        {rows.map(([label, keys]) => [<dt key={`${label}t`}>{label}</dt>, <dd key={`${label}d`}>{keys.map((k, i) => <Kbd key={i}>{k}</Kbd>)}</dd>])}
      </dl>
      <p className="muted small">On a Mac, use Cmd instead of Ctrl.</p>
    </Dialog>
  );
}
