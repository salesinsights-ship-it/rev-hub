'use client';
// The bell in the top bar: your open follow-ups that are overdue or due today, from the same tasks API the Tasks page
// uses (nothing is invented or stored here). Refreshes when you move between pages and every five minutes.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/client';
import { Icon } from './icons';
import { useMe } from './lookups';
import type { Task } from './tasks';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'No due date');

export function Notifications() {
  const me = useMe();
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<{ overdue: Task[]; today: Task[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    if (!me) return;
    const q = (due: string) => `/tasks?${new URLSearchParams({ ownerId: me.id, status: 'open', due })}`;
    try {
      const [overdue, today] = await Promise.all([api<Task[]>('GET', q('overdue')), api<Task[]>('GET', q('today'))]);
      setItems({ overdue, today: today.filter((t) => !overdue.some((o) => o.id === t.id)) }); setFailed(false);
    } catch { setFailed(true); }
  }, [me]);

  useEffect(() => { load(); }, [load, path]);
  useEffect(() => { const t = setInterval(load, 5 * 60_000); return () => clearInterval(t); }, [load]);
  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  const count = (items?.overdue.length ?? 0) + (items?.today.length ?? 0);
  const label = count ? `Follow-ups: ${items?.overdue.length ?? 0} overdue, ${items?.today.length ?? 0} due today` : 'Follow-ups: nothing due';
  const row = (t: Task, overdue: boolean) => (
    <li key={t.id}>
      <Link className="notif-item" href="/tasks">
        <span className={`notif-dot${overdue ? ' late' : ''}`} aria-hidden />
        <span className="notif-text"><strong>{t.subject}</strong><small>{overdue ? 'Overdue · ' : ''}{when(t.dueAt)}</small></span>
      </Link>
    </li>
  );

  return (
    <div className={`dd${open ? ' open' : ''}`} ref={ref}>
      <button type="button" className="icon-btn notif-btn" aria-haspopup="true" aria-expanded={open} aria-label={label} title={label} onClick={() => { setOpen(!open); if (!open) load(); }}>
        <Icon name="bell" />
        {count > 0 && <span className={`notif-badge${items?.overdue.length ? ' late' : ''}`} aria-hidden>{count > 9 ? '9+' : count}</span>}
      </button>
      {open && (
        <div className="menu-pop menu-end notif-pop" role="dialog" aria-label="Your follow-ups">
          <div className="notif-head"><strong>Your follow-ups</strong><Link href="/tasks" className="small">All tasks</Link></div>
          {failed ? <p className="notif-empty">Could not load your follow-ups. <button type="button" className="link-btn" onClick={load}>Try again</button></p>
            : !items ? <p className="notif-empty">Loading…</p>
            : count === 0 ? <p className="notif-empty"><Icon name="check" size={16} /> Nothing overdue or due today.</p>
            : (
              <ul className="notif-list">
                {items.overdue.map((t) => row(t, true))}
                {items.today.map((t) => row(t, false))}
              </ul>
            )}
        </div>
      )}
    </div>
  );
}
