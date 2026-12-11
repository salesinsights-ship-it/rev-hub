'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/icons';
import { useLookups, useMe } from '@/components/lookups';
import { AnimatedBar, CountUp, StaggerGrid, StaggerItem } from '@/components/motion';
import { NewTask, TaskRow, type Task } from '@/components/tasks';
import { Alert, Badge, ButtonLink, Card, EmptyState, PageHeader, Skeleton, toneFor } from '@/components/ui';
import { api, qs } from '@/lib/client';
import { LEAD_STATUS, money, when, type Row } from '@/lib/objects';

interface BoardStage { id: string; name: string; state: 'open' | 'won' | 'lost'; total: number; deals: unknown[] }
interface Summary {
  overdue: Task[]; today: Task[];
  leads: { rows: Row[]; total: number; refs: Record<string, Record<string, string>> };
  stages: { name: string; count: number; total: number }[];
  openValue: number; openCount: number;
}

const greeting = () => {
  const h = Number(new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

/** Home: what needs attention today. Live data for the signed-in user. */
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
      <PageHeader
        title={`${greeting()}, ${firstName}`}
        description={new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long' })}
        actions={<>
          <ButtonLink href="/records/leads?new=1" icon="plus">New lead</ButtonLink>
          <ButtonLink href="/deals/forecast" icon="pipeline">Forecast</ButtonLink>
          <ButtonLink href="/deals/board" variant="primary" icon="deal">Deal board</ButtonLink>
        </>}
      />
      {error && <Alert onRetry={load}>Could not load your summary: {error}</Alert>}

      <StaggerGrid className="stat-row">
        <StaggerItem>
          <Link className="stat" href="/tasks">
            <div className="stat-top"><span className="label">Overdue tasks</span><span className="stat-icon" aria-hidden><Icon name="alert" size={14} /></span></div>
            <span className={`value${s?.overdue.length ? ' alert' : ''}`}>{s ? <CountUp value={s.overdue.length} /> : <Skeleton width={40} height={28} />}</span>
            <span className="sub">Assigned to you</span>
          </Link>
        </StaggerItem>
        <StaggerItem>
          <Link className="stat" href="/tasks">
            <div className="stat-top"><span className="label">Due today</span><span className="stat-icon" aria-hidden><Icon name="calendar" size={14} /></span></div>
            <span className="value">{s ? <CountUp value={s.today.length} /> : <Skeleton width={40} height={28} />}</span>
            <span className="sub">India time</span>
          </Link>
        </StaggerItem>
        <StaggerItem>
          <Link className="stat" href={me ? `/records/leads?status=new&ownerId=${me.id}` : '/records/leads'}>
            <div className="stat-top"><span className="label">New leads for you</span><span className="stat-icon" aria-hidden><Icon name="lead" size={14} /></span></div>
            <span className="value">{s ? <CountUp value={s.leads.total} /> : <Skeleton width={40} height={28} />}</span>
            <span className="sub">Not contacted yet</span>
          </Link>
        </StaggerItem>
        <StaggerItem>
          <Link className="stat" href="/deals/board">
            <div className="stat-top"><span className="label">Your open pipeline</span><span className="stat-icon" aria-hidden><Icon name="deal" size={14} /></span></div>
            <span className="value">{s ? <CountUp value={s.openValue} format={(n) => money(n) || '₹0'} /> : <Skeleton width={96} height={28} />}</span>
            <span className="sub">{s ? `${s.openCount} open deal${s.openCount === 1 ? '' : 's'}` : ' '}</span>
          </Link>
        </StaggerItem>
      </StaggerGrid>

      <div className="home-grid">
        <Card title="Your follow-ups" actions={<Link href="/tasks" className="small">All tasks →</Link>}>
          {canAdd && <NewTask onCreated={load} />}
          {!s && <div className="stack-sm mt-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={22} />)}</div>}
          {s && followUps.length === 0 && <EmptyState icon="tasks" title="You're clear for today">Nothing overdue and nothing due today.</EmptyState>}
          {followUps.length > 0 && <ul className="task-list">{followUps.map((t) => <TaskRow key={t.id} task={t} onChange={load} />)}</ul>}
        </Card>

        <div className="stack">
          <Card title="Your open deals by stage" actions={<Link href="/deals/board" className="small">Board →</Link>}>
            {!s && <div className="stack-sm">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={14} />)}</div>}
            {s && s.openCount === 0 && <EmptyState icon="deal" title="No open deals">Deals you own show up here by stage.</EmptyState>}
            {s && s.openCount > 0 && (
              <ul className="stage-bars">
                {s.stages.map((x) => (
                  <li key={x.name}>
                    <span>{x.name}</span>
                    <span className="bar" role="img" aria-label={`${x.count} deals`}><AnimatedBar percent={(x.count / maxStage) * 100} /></span>
                    <span className="val">{x.count} · {money(x.total) || '₹0'}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="New leads for you" actions={me && <Link href={`/records/leads?status=new&ownerId=${me.id}`} className="small">All →</Link>}>
            {!s && <div className="stack-sm">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} height={18} />)}</div>}
            {s && s.leads.rows.length === 0 && <EmptyState icon="lead" title="No new leads">Leads assigned to you that nobody has contacted yet appear here.</EmptyState>}
            {s && s.leads.rows.length > 0 && (
              <ul className="links">
                {s.leads.rows.map((l) => (
                  <li key={l.id}>
                    <Link href={`/records/leads/${l.id}`}>{String(l.title || 'Untitled lead')}</Link>
                    <Badge tone={toneFor(String(l.status))}>{LEAD_STATUS[String(l.status)]}</Badge>
                    <span className="sub ml-auto">{when(l.createdAt)}</span>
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
