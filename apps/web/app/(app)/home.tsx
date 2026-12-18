'use client';
import { encodeAdvancedFilter } from '@/components/advanced-filter-builder';
import { Flight } from '@/components/identity';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { BarList, ColumnChart, Delta, Metric, shortMoney, SplitBar, Sparkline } from '@/components/dashboard';
import { Icon } from '@/components/icons';
import { useLookups, useMe, type Stage } from '@/components/lookups';
import { NewTask, TaskRow, type Task } from '@/components/tasks';
import { Alert, Badge, ButtonLink, EmptyState, Skeleton, toneFor, useFeedback } from '@/components/ui';
import { api, qs } from '@/lib/client';
import { LEAD_STATUS, money, when, type Row } from '@/lib/objects';

// Everything on this page is live CRM data, counted by the same report engine as Reports, so each person only ever
// sees numbers for the records their role may view. Nothing is estimated or invented.

interface ReportRow { key: string | null; label: string; value: number; count: number }
interface ReportResult { rows: ReportRow[]; total: { value: number | null; count: number } }
interface Listed { rows: Row[]; total: number; refs: Record<string, Record<string, string>> }
interface Data {
  overdue: Task[]; today: Task[];
  weekly: { key: string; label: string; value: number }[];
  leads30: number; leadsPrev30: number;
  status: ReportRow[];
  stages: ReportRow[];
  wonMonth: { value: number; count: number };
  teamLeads: ReportRow[]; teamOpen: ReportRow[]; teamWon: ReportRow[];
  recentLeads: Listed; recentDeals: Listed;
}

const WIDGETS = ['leads', 'pipeline', 'team', 'tasks', 'status', 'recent'] as const;
type WidgetId = (typeof WIDGETS)[number];
const LAYOUT_KEY = 'crm.home.layout.v2';
const PERIOD_KEY = 'crm.home.period';
/** The window for "new leads", "qualified" and team lead counts, compared with the same length of time just before it. */
const PERIODS = [7, 30, 90] as const;
type Period = (typeof PERIODS)[number];
const PRESET: Record<Period, 'last_7_days' | 'last_30_days' | 'last_90_days'> = { 7: 'last_7_days', 30: 'last_30_days', 90: 'last_90_days' };

const greeting = () => {
  const h = Number(new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};
const isoDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const daysAgo = (n: number) => isoDay(new Date(Date.now() - n * 864e5));
const run = (objectType: string, definition: unknown) => api<ReportResult>('POST', '/reports/run', { objectType, definition });

/** Twelve Monday-starting weeks ending this week, with empty weeks filled in as zero. */
function lastWeeks(rows: ReportRow[], n = 12) {
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  const now = new Date();
  const monday = new Date(now); monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(monday); d.setDate(monday.getDate() - (n - 1 - i) * 7);
    const key = isoDay(d);
    return { key, label: d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }), value: byKey.get(key) ?? 0 };
  });
}

export function Home({ firstName }: { firstName: string }) {
  const me = useMe();
  const lk = useLookups();
  const { toast } = useFeedback();
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [order, setOrder] = useState<WidgetId[]>([...WIDGETS]);
  const [dragId, setDragId] = useState<WidgetId | null>(null);
  const [overId, setOverId] = useState<WidgetId | null>(null);
  const [period, setPeriod] = useState<Period>(30);
  const [savingLayout, setSavingLayout] = useState(true);
  useEffect(() => {
    let active = true;
    async function restore() {
      try {
        const saved = await api<{ period: Period | null; order: WidgetId[] | null }>('GET', '/me/dashboard');
        if (!active) return;
        if (saved.period) setPeriod(saved.period);
        if (saved.order) setOrder(saved.order);
      } catch {
        if (active) toast('Could not load your saved dashboard.', 'danger');
      } finally {
        if (active) setSavingLayout(false);
      }
    }
    // Keep existing local choices until the account has its own settings.
    try {
      const prior = Number(localStorage.getItem(PERIOD_KEY));
      if (PERIODS.includes(prior as Period)) setPeriod(prior as Period);
      const old = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '[]') as WidgetId[];
      const valid = [...new Set(old.filter(key => WIDGETS.includes(key)))];
      if (valid.length) setOrder([...valid, ...WIDGETS.filter(key => !valid.includes(key))]);
    } catch { /* Browser storage is optional. */ }
    void restore();
    return () => { active = false; };
  }, [toast]);

  async function saveLayout(change: { period: Period } | { order: WidgetId[] }) {
    if (savingLayout) return;
    setSavingLayout(true);
    try {
      await api('PATCH', '/me/dashboard', change);
      if ('period' in change) setPeriod(change.period);
      else setOrder(change.order);
      toast('Dashboard settings saved.', 'success');
    } catch (error) {
      toast((error as Error).message, 'danger');
    } finally { setSavingLayout(false); }
  }
  const canAdd = !!me && me.role !== 'Read Only' && me.role !== 'Manager';

  const stageById = useMemo(() => {
    const m = new Map<string, Stage & { pipeline: string }>();
    for (const p of lk?.pipelines ?? []) for (const s of p.stages) m.set(s.id, { ...s, pipeline: p.name });
    return m;
  }, [lk]);

  const load = useCallback(async () => {
    if (!me || !lk) return;
    setError('');
    try {
      const allStages = lk.pipelines.flatMap((p) => p.stages);
      const won = allStages.filter((s) => s.state === 'won').map((s) => s.id);
      const closed = allStages.filter((s) => s.state !== 'open').map((s) => s.id);
      const mine = { ownerId: me.id, status: 'open' };
      const [overdue, today, weekly, leads30, leadsPrev30, status, stages, wonMonth, teamLeads, teamOpen, teamWon, recentLeads, recentDeals] = await Promise.all([
        api<Task[]>('GET', `/tasks?${qs({ ...mine, due: 'overdue' })}`),
        api<Task[]>('GET', `/tasks?${qs({ ...mine, due: 'today' })}`),
        run('leads', { measure: { fn: 'count' }, groupBy: 'createdAt', bucket: 'week', dateField: 'createdAt', range: { preset: 'last_90_days' } }),
        run('leads', { measure: { fn: 'count' }, dateField: 'createdAt', range: { preset: PRESET[period] } }),
        run('leads', { measure: { fn: 'count' }, dateField: 'createdAt', range: { preset: 'custom', from: daysAgo(period * 2 - 1), to: daysAgo(period) } }),
        run('leads', { measure: { fn: 'count' }, groupBy: 'status', dateField: 'createdAt', range: { preset: PRESET[period] }, limit: 20 }),
        run('deals', { measure: { fn: 'sum', field: 'amountInr' }, groupBy: 'stageId', limit: 200 }),
        won.length ? run('deals', { measure: { fn: 'sum', field: 'amountInr' }, dateField: 'closedAt', range: { preset: 'this_month' }, filters: [{ field: 'stageId', op: 'is', value: won }] }) : Promise.resolve({ rows: [], total: { value: 0, count: 0 } }),
        run('leads', { measure: { fn: 'count' }, groupBy: 'ownerId', dateField: 'createdAt', range: { preset: PRESET[period] }, limit: 50 }),
        run('deals', { measure: { fn: 'sum', field: 'amountInr' }, groupBy: 'ownerId', limit: 50, ...(closed.length ? { filters: [{ field: 'stageId', op: 'is_not', value: closed }] } : {}) }),
        won.length ? run('deals', { measure: { fn: 'sum', field: 'amountInr' }, groupBy: 'ownerId', dateField: 'closedAt', range: { preset: 'this_month' }, limit: 50, filters: [{ field: 'stageId', op: 'is', value: won }] }) : Promise.resolve({ rows: [], total: { value: 0, count: 0 } }),
        api<Listed>('GET', `/records/leads?${qs({ sort: 'updatedAt', dir: 'desc', limit: 5 })}`),
        api<Listed>('GET', `/records/deals?${qs({ sort: 'updatedAt', dir: 'desc', limit: 5 })}`),
      ]);
      setD({
        overdue, today, weekly: lastWeeks(weekly.rows), leads30: leads30.total.count, leadsPrev30: leadsPrev30.total.count,
        status: status.rows, stages: stages.rows, wonMonth: { value: wonMonth.total.value ?? 0, count: wonMonth.total.count },
        teamLeads: teamLeads.rows, teamOpen: teamOpen.rows, teamWon: teamWon.rows, recentLeads, recentDeals,
      });
    } catch (e) { setError((e as Error).message); }
  }, [me, lk, period]);
  useEffect(() => { load(); }, [load]);

  // Pipeline: open stages only, in board order, across pipelines (stages that share a name are added together).
  const pipeline = useMemo(() => {
    if (!d || !lk) return null;
    const byName = new Map<string, { value: number; count: number; pos: number; ids: string[] }>();
    for (const r of d.stages) {
      const s = r.key ? stageById.get(r.key) : undefined;
      if (!s || s.state !== 'open') continue;
      const cur = byName.get(s.name) ?? { value: 0, count: 0, pos: s.position, ids: [] };
      byName.set(s.name, { value: cur.value + r.value, count: cur.count + r.count, ids: [...cur.ids, s.id], pos: Math.min(cur.pos, s.position) });
    }
    const rows = [...byName.entries()].sort((a, b) => a[1].pos - b[1].pos).map(([name, v]) => ({ name, ...v }));
    return { rows, value: rows.reduce((a, r) => a + r.value, 0), count: rows.reduce((a, r) => a + r.count, 0) };
  }, [d, lk, stageById]);

  const team = useMemo(() => {
    if (!d) return [];
    const people = new Map<string, { id: string; name: string; leads: number; open: number; openCount: number; won: number }>();
    const get = (r: ReportRow) => {
      const id = r.key ?? 'none';
      if (!people.has(id)) people.set(id, { id, name: r.key ? r.label : 'No owner', leads: 0, open: 0, openCount: 0, won: 0 });
      return people.get(id)!;
    };
    for (const r of d.teamLeads) get(r).leads = r.count;
    for (const r of d.teamOpen) { const p = get(r); p.open = r.value; p.openCount = r.count; }
    for (const r of d.teamWon) get(r).won = r.value;
    return [...people.values()].filter((p) => p.id !== 'none').sort((a, b) => b.won - a.won || b.open - a.open || b.leads - a.leads).slice(0, 8);
  }, [d]);

  const qualified = d?.status.find((r) => r.key === 'qualified')?.count ?? 0;
  const statusTotal = d?.status.reduce((a, r) => a + r.count, 0) ?? 0;
  const followUps = d ? [...d.overdue, ...d.today] : [];
  const highPriority = followUps.filter(t => t.priority === 'high').length;

  const onDrop = (target: WidgetId) => {
    if (!dragId || dragId === target) return;
    const next = order.filter((x) => x !== dragId);
    next.splice(next.indexOf(target), 0, dragId);
    void saveLayout({ order: next });
  };
  const moveWidget = (id: WidgetId, delta: number) => {
    const index = order.indexOf(id);
    if (savingLayout || index + delta < 0 || index + delta >= order.length) return;
    const next = [...order];
    next.splice(index, 1);
    next.splice(index + delta, 0, id);
    void saveLayout({ order: next });
  };
  const reset = () => saveLayout({ order: [...WIDGETS] });

  const loading = <div className="stack-sm">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={14} width={`${90 - i * 12}%`} />)}</div>;

  const widgets: Record<WidgetId, { title: string; wide?: boolean; action?: ReactNode; body: ReactNode }> = {
    leads: {
      title: 'New leads per week', wide: true, action: <Link className="small" href="/reports">Reports</Link>,
      body: d ? (d.weekly.some((w) => w.value) ? <ColumnChart data={d.weekly} label="New leads per week, last 12 weeks" /> : <EmptyState icon="lead" title="No leads in the last 12 weeks">New leads appear here week by week.</EmptyState>) : <Skeleton height={180} />,
    },
    pipeline: {
      title: 'Open pipeline by stage', action: <Link className="small" href="/deals/board">Board</Link>,
      body: pipeline ? (pipeline.rows.length ? <BarList rows={pipeline.rows.map((r) => ({ key: r.name, label: r.name, value: r.value, note: `${r.count} deal${r.count === 1 ? '' : 's'}`, href: '/records/deals?af=' + encodeURIComponent(encodeAdvancedFilter({ op: 'and', conditions: [{ field: 'stageId', op: 'in', value: r.ids }] })) }))} format={shortMoney} /> : <EmptyState icon="deal" title="No open deals">Deals in open stages show up here.</EmptyState>) : loading,
    },
    tasks: {
      title: 'Your follow-ups', action: <Link className="small" href="/tasks">All tasks</Link>,
      body: (
        <>
          {canAdd && <NewTask onCreated={load} />}
          {!d && loading}
          {d && followUps.length === 0 && <EmptyState icon="tasks" title="You're clear for today">Nothing overdue and nothing due today.</EmptyState>}
          {followUps.length > 0 && <ul className="task-list">{followUps.map((t) => <TaskRow key={t.id} task={t} onChange={load} />)}</ul>}
        </>
      ),
    },
    team: {
      title: 'Team performance', wide: true, action: <span className="muted small">Leads: last {period} days · Won: this month</span>,
      body: !d ? loading : team.length === 0 ? <EmptyState icon="users" title="No owner activity yet">Leads and deals assigned to people show up here.</EmptyState> : (
        <div className="table-wrap team-table">
          <table>
            <thead><tr><th>Owner</th><th className="num">New leads</th><th className="num">Open pipeline</th><th className="num">Won this month</th><th aria-label="Share of won value" /></tr></thead>
            <tbody>
              {team.map((p) => {
                const topWon = Math.max(1, ...team.map((x) => x.won));
                return (
                  <tr key={p.id}>
                    <td><span className="who-cell"><span className="avatar sm" aria-hidden>{p.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}</span>{p.name}</span></td>
                    <td className="num"><Link href={`/records/leads?${qs({ ownerId: p.id })}`}>{p.leads.toLocaleString('en-IN')}</Link></td>
                    <td className="num">{p.open ? money(p.open) : '—'}<small className="muted"> {p.openCount ? `· ${p.openCount}` : ''}</small></td>
                    <td className="num strong">{p.won ? money(p.won) : '—'}</td>
                    <td className="meter-cell"><span className="meter"><span style={{ width: `${(p.won / topWon) * 100}%` }} /></span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ),
    },
    status: {
      title: 'Where new leads stand', action: <span className="muted small">Last {period} days</span>,
      body: !d ? loading : statusTotal === 0 ? <EmptyState icon="lead" title={`No leads in the last ${period} days`} /> : (
        <SplitBar parts={['new', 'attempting', 'connected', 'qualified', 'disqualified'].map((k, i) => ({
          key: k, label: LEAD_STATUS[k] ?? k, value: d.status.find((r) => r.key === k)?.count ?? 0,
          color: ['var(--c6)', 'var(--c4)', 'var(--c3)', 'var(--c2)', 'var(--danger)'][i]!,
        }))} />
      ),
    },
    recent: {
      title: 'Recently updated', wide: true, action: <Link className="small" href="/records/leads?sort=updatedAt&dir=desc">Leads</Link>,
      body: !d ? loading : (d.recentLeads.rows.length + d.recentDeals.rows.length === 0) ? <EmptyState icon="refresh" title="Nothing updated yet" /> : (
        <ul className="feed">
          {[...d.recentLeads.rows.map((r) => ({ r, kind: 'lead' as const })), ...d.recentDeals.rows.map((r) => ({ r, kind: 'deal' as const }))]
            .sort((a, b) => String(b.r.updatedAt).localeCompare(String(a.r.updatedAt))).slice(0, 7)
            .map(({ r, kind }) => (
              <li key={`${kind}${r.id}`}>
                <span className={`feed-dot ${kind}`}><Icon name={kind} size={13} /></span>
                <span className="feed-main">
                  <Link href={`/records/${kind}s/${r.id}`}>{String(kind === 'lead' ? r.title || 'Untitled lead' : r.name || 'Untitled deal')}</Link>
                  <small>{kind === 'lead' ? <Badge tone={toneFor(String(r.status))}>{LEAD_STATUS[String(r.status)] ?? String(r.status)}</Badge> : <span>{stageById.get(String(r.stageId))?.name ?? 'Deal'}{r.amount ? ` · ${money(r.amount, String(r.currency || 'INR'))}` : ''}</span>}</small>
                </span>
                <time className="feed-time" dateTime={String(r.updatedAt)}>{when(r.updatedAt)}</time>
              </li>
            ))}
        </ul>
      ),
    },
  };

  const weeklyValues = d?.weekly.map((w) => w.value) ?? [];
  return (
    <>
      <section className="home-hero">
        <Flight />
        <div className="home-hero-text">
          <span className="home-hero-eyebrow">{new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long' })}</span>
          <h1>{greeting()}, {firstName}</h1>
          <p>{d ? `${followUps.length ? `${followUps.length} follow-up${followUps.length === 1 ? '' : 's'} need${followUps.length === 1 ? 's' : ''} you today` : 'No follow-ups due today'} · ${d.leads30.toLocaleString('en-IN')} new lead${d.leads30 === 1 ? '' : 's'} in the last ${period} days.` : 'Pulling together your day…'}</p>
        </div>
        <div className="home-hero-actions">
          <div className="segmented on-dark" role="group" aria-label="Period for lead figures">
            {PERIODS.map((p) => <button key={p} type="button" aria-pressed={period === p} disabled={savingLayout} onClick={() => saveLayout({ period: p })}>{p} days</button>)}
          </div>
          <ButtonLink href="/records/leads?new=1" icon="plus" className="btn-accent">New lead</ButtonLink>
          <ButtonLink href="/tasks?new=1" icon="tasks" className="btn-on-dark">Add task</ButtonLink>
          <ButtonLink href="/deals/board" icon="deal" className="btn-on-dark">Deal board</ButtonLink>
        </div>
      </section>
      {error && <Alert onRetry={load}>Could not load the dashboard: {error}</Alert>}

      <div className="metrics home-stats">
        <Metric label="New leads" icon="lead" href="/records/leads?sort=createdAt&dir=desc" value={d ? d.leads30.toLocaleString('en-IN') : <Skeleton width={60} height={30} />} sub={d ? <Delta now={d.leads30} before={d.leadsPrev30} suffix={`vs prior ${period} days`} /> : `Last ${period} days`}>
          <Sparkline values={weeklyValues} label="New leads per week, last 12 weeks" />
        </Metric>
        <Metric label="Open pipeline" icon="deal" href="/deals/board" value={pipeline ? shortMoney(pipeline.value) : <Skeleton width={90} height={30} />} sub={pipeline ? `${pipeline.count.toLocaleString('en-IN')} open deal${pipeline.count === 1 ? '' : 's'}` : ' '} />
        <Metric label="Won this month" icon="star" href="/records/deals?sort=updatedAt&dir=desc" value={d ? shortMoney(d.wonMonth.value) : <Skeleton width={90} height={30} />} sub={d ? `${d.wonMonth.count} deal${d.wonMonth.count === 1 ? '' : 's'} closed won` : ' '} />
        <Metric ratio={d && statusTotal ? qualified / statusTotal : undefined} label="Qualified" icon="check" href="/records/leads?status=qualified" value={d ? `${statusTotal ? Math.round((qualified / statusTotal) * 100) : 0}%` : <Skeleton width={60} height={30} />} sub={d ? `${qualified.toLocaleString('en-IN')} of ${statusTotal.toLocaleString('en-IN')} leads, last ${period} days` : ' '} />
        <Metric label="Your follow-ups" icon="tasks" href={d?.overdue.length ? '/tasks?due=overdue' : '/tasks'} tone={d?.overdue.length ? 'alert' : undefined} value={d ? followUps.length : <Skeleton width={40} height={30} />} sub={d ? [d.overdue.length ? `${d.overdue.length} overdue` : followUps.length ? 'Due today' : 'All caught up', highPriority ? highPriority + ' high priority' : ''].filter(Boolean).join(' · ') : ' '} />
      </div>

      <div className="widgets-head">
        <h2>Overview</h2>
        <span className="muted small">Drag <Icon name="grid" size={12} /> or focus it and use the arrow keys.</span>
        {order.join() !== WIDGETS.join() && <button type="button" className="link-btn small" disabled={savingLayout} onClick={reset}>Reset layout</button>}
      </div>
      <div className="widgets">
        {order.map((id) => {
          const w = widgets[id];
          return (
            <section key={id} className={`widget card${w.wide ? ' wide' : ''}${dragId === id ? ' dragging' : ''}${overId === id && dragId !== id ? ' drop-target' : ''}`} aria-label={w.title}
              onDragOver={(e: DragEvent) => { if (dragId) { e.preventDefault(); setOverId(id); } }}
              onDragLeave={() => setOverId((o) => (o === id ? null : o))}
              onDrop={(e) => { e.preventDefault(); onDrop(id); setOverId(null); setDragId(null); }}>
              <div className="card-head">
                <button type="button" className="drag-handle" draggable={!savingLayout}
                  aria-label={'Reorder ' + w.title + ' with arrow keys'} title="Drag or use arrow keys to reorder"
                  onKeyDown={e => {
                    if (['ArrowUp', 'ArrowLeft', 'ArrowRight', 'ArrowDown'].includes(e.key)) {
                      e.preventDefault();
                      moveWidget(id, ['ArrowUp', 'ArrowLeft'].includes(e.key) ? -1 : 1);
                    }
                  }} onDragStart={(e) => { setDragId(id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); }} onDragEnd={() => { setDragId(null); setOverId(null); }}><Icon name="grid" size={13} /></button>
                <h2>{w.title}</h2>{w.action}
              </div>
              {w.body}
            </section>
          );
        })}
      </div>
    </>
  );
}
