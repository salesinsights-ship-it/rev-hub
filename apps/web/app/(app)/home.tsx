'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useLookups, useMe } from '@/components/lookups';
import { NewTask, TaskRow, type Task } from '@/components/tasks';
import { Icon, type IconName } from '@/components/icons';
import { Alert, Badge, ButtonLink, Card, EmptyState, Skeleton, toneFor } from '@/components/ui';
import { api, qs } from '@/lib/client';
import { LEAD_STATUS, money, when, type Row } from '@/lib/objects';

interface BoardStage { id: string; name: string; state: 'open' | 'won' | 'lost'; total: number; deals: unknown[] }
interface Summary {
  overdue: Task[]; today: Task[];
  leads: { rows: Row[]; total: number; refs: Record<string, Record<string, string>> };
  stages: { name: string; count: number; total: number }[];
  openValue: number; openCount: number;
}

const METRICS: { label: string; icon: IconName; href: (meId?: string) => string; value: (s: Summary | null) => ReactNode; sub: (s: Summary | null) => string; alert?: (s: Summary | null) => boolean }[] = [
  { label: 'Overdue tasks', icon: 'alert', href: () => '/tasks', value: (s) => s ? s.overdue.length : <Skeleton width={40} height={28} />, sub: () => 'Assigned to you', alert: (s) => !!s?.overdue.length },
  { label: 'Due today', icon: 'calendar', href: () => '/tasks', value: (s) => s ? s.today.length : <Skeleton width={40} height={28} />, sub: () => 'India time' },
  { label: 'New leads', icon: 'lead', href: (id) => id ? `/records/leads?status=new&ownerId=${id}` : '/records/leads', value: (s) => s ? s.leads.total.toLocaleString('en-IN') : <Skeleton width={40} height={28} />, sub: () => 'Not contacted yet' },
  { label: 'Open pipeline', icon: 'deal', href: () => '/deals/board', value: (s) => s ? money(s.openValue) || '₹0' : <Skeleton width={90} height={28} />, sub: (s) => s ? `${s.openCount} open deal${s.openCount === 1 ? '' : 's'}` : ' ' },
];

const greeting = () => {
  const h = Number(new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

/** Home: what needs me today. Everything here is live data for the signed-in person. */
export function Home({ firstName }: { firstName: string }) {
  const me = useMe();
  const lk = useLookups();
  const [s, setS] = useState<Summary | null>(null);
  const [error, setError] = useState('');
  const canAdd = !!me && me.role !== 'Read Only' && me.role !== 'Manager';

  const load = useCallback(async () => {
    if (!me || !lk) return;
    setError('');
    try {
      const mine = { ownerId: me.id, status: 'open' };
      const [overdue, today, leads, boards] = await Promise.all([
        api<Task[]>('GET', `/tasks?${qs({ ...mine, due: 'overdue' })}`),
        api<Task[]>('GET', `/tasks?${qs({ ...mine, due: 'today' })}`),
        api<Summary['leads']>('GET', `/records/leads?${qs({ ownerId: me.id, status: 'new', limit: 6, sort: 'createdAt', dir: 'desc' })}`),
        Promise.all(lk.pipelines.map((p) => api<{ stages: BoardStage[] }>('GET', `/pipelines/${p.id}/board?${qs({ ownerId: me.id })}`).catch(() => ({ stages: [] as BoardStage[] })))),
      ]);
      // Pipelines share the starter stage names, so open deals are summed by stage name in board order.
      const order: string[] = []; const by = new Map<string, { count: number; total: number }>();
      for (const b of boards) for (const st of b.stages) {
        if (st.state !== 'open') continue;
        if (!by.has(st.name)) { by.set(st.name, { count: 0, total: 0 }); order.push(st.name); }
        const v = by.get(st.name)!; v.count += st.deals.length; v.total += Number(st.total || 0);
      }
      const stages = order.map((name) => ({ name, ...by.get(name)! }));
      setS({ overdue, today, leads, stages, openValue: stages.reduce((a, x) => a + x.total, 0), openCount: stages.reduce((a, x) => a + x.count, 0) });
    } catch (e) { setError((e as Error).message); }
  }, [me, lk]);
  useEffect(() => { load(); }, [load]);

  const maxStage = Math.max(1, ...(s?.stages.map((x) => x.count) ?? [1]));
  const followUps = s ? [...s.overdue, ...s.today] : [];
  return (
    <>
      <section className="home-hero">
        <div className="home-hero-text">
          <span className="home-hero-eyebrow">{new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long' })}</span>
          <h1>{greeting()}, {firstName}</h1>
          <p>Here is what needs you today: follow-ups, new leads and your open pipeline.</p>
        </div>
        <div className="home-hero-actions">
          <ButtonLink href="/records/leads?new=1" icon="plus" className="btn-accent">New lead</ButtonLink>
          <ButtonLink href="/deals/board" icon="deal" className="btn-on-dark">Deal board</ButtonLink>
        </div>
      </section>
      {error && <Alert onRetry={load}>Could not load your summary: {error}</Alert>}

      <div className="stat-row home-stats">
        {METRICS.map((metric) => (
          <Link className="stat" href={metric.href(me?.id)} key={metric.label}>
            <span className="stat-top"><span className="label">{metric.label}</span><span className="stat-icon"><Icon name={metric.icon} size={17} /></span></span>
            <span className={`value${metric.alert?.(s) ? ' alert' : ''}`}>{metric.value(s)}</span>
            <span className="sub">{metric.sub(s)}</span>
          </Link>
        ))}
      </div>

      <div className="home-grid">
        <Card title="Your follow-ups" actions={<Link href="/tasks" className="small">All tasks</Link>}>
          {canAdd && <NewTask onCreated={load} />}
          {!s && <div className="stack-sm">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} height={18} />)}</div>}
          {s && followUps.length === 0 && <EmptyState icon="tasks" title="You're clear for today">Nothing overdue and nothing due today.</EmptyState>}
          {followUps.length > 0 && <ul className="task-list">{followUps.map((t) => <TaskRow key={t.id} task={t} onChange={load} />)}</ul>}
        </Card>

        <div className="stack">
          <Card title="Your open deals by stage" actions={<Link href="/deals/board" className="small">Board</Link>}>
            {!s && <div className="stack-sm">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={14} />)}</div>}
            {s && s.openCount === 0 && <EmptyState icon="deal" title="No open deals">Deals you own show up here by stage.</EmptyState>}
            {s && s.openCount > 0 && (
              <ul className="stage-bars">
                {s.stages.map((x) => (
                  <li key={x.name}>
                    <span>{x.name}</span>
                    <span className="bar" role="img" aria-label={`${x.count} deals`}><span style={{ width: `${(x.count / maxStage) * 100}%` }} /></span>
                    <span className="val">{x.count} · {money(x.total) || '₹0'}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="New leads for you" actions={me && <Link href={`/records/leads?status=new&ownerId=${me.id}`} className="small">All</Link>}>
            {!s && <div className="stack-sm">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} height={16} />)}</div>}
            {s && s.leads.rows.length === 0 && <EmptyState icon="lead" title="No new leads">Leads assigned to you that nobody has contacted yet appear here.</EmptyState>}
            {s && s.leads.rows.length > 0 && (
              <ul className="links">
                {s.leads.rows.map((l) => (
                  <li key={l.id}>
                    <Link href={`/records/leads/${l.id}`}>{String(l.title || 'Untitled lead')}</Link>
                    <Badge tone={toneFor(String(l.status))}>{LEAD_STATUS[String(l.status)]}</Badge>
                    <span className="sub">{when(l.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
