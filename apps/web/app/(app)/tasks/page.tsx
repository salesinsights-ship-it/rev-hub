'use client';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { NewTask, TaskRow, type Task } from '@/components/tasks';
import { useMe } from '@/components/lookups';
import { Alert, Card, EmptyState, PageHeader, Skeleton } from '@/components/ui';
import { api, qs } from '@/lib/client';

const TABS = [['overdue', 'Overdue'], ['today', 'Today'], ['upcoming', 'Upcoming'], ['none', 'No date'], ['done', 'Done']] as const;
type TabKey = (typeof TABS)[number][0];
const EMPTY: Record<TabKey, string> = { overdue: 'Nothing overdue. Nice work.', today: 'Nothing due today.', upcoming: 'Nothing scheduled ahead.', none: 'Every task has a date.', done: 'No finished tasks yet.' };

export default function TasksPage() { return <Suspense><Tasks /></Suspense>; }

/** My tasks, by due date (India time). */
function Tasks() {
  const me = useMe();
  const sp = useSearchParams();
  const [tab, setTab] = useState<TabKey>('today');
  const [mine, setMine] = useState(true);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState('');
  const canAdd = !!me && me.role !== 'Read Only' && me.role !== 'Manager';
  const load = useCallback(async () => {
    if (!me) return;
    setError('');
    const base = { ownerId: mine ? me.id : undefined };
    const q = (t: string) => qs({ ...base, ...(t === 'done' ? { status: 'done' } : { status: 'open', due: t }) });
    try {
      setTasks(await api<Task[]>('GET', `/tasks?${q(tab)}`));
      const all = await Promise.all(TABS.filter(([t]) => t !== 'done').map(([t]) => api<Task[]>('GET', `/tasks?${q(t)}`).then((r) => [t, r.length] as const)));
      setCounts(Object.fromEntries(all));
    } catch (e) { setError((e as Error).message); }
  }, [me, mine, tab]);
  useEffect(() => { setTasks(null); load(); }, [load]);

  return (
    <>
      <PageHeader title="Tasks" description="Follow-ups by due date, in India time. Tick a task to mark it done."
        actions={<div className="segmented" role="group" aria-label="Whose tasks">
          <button type="button" aria-pressed={mine} onClick={() => setMine(true)}>My tasks</button>
          <button type="button" aria-pressed={!mine} onClick={() => setMine(false)}>Everyone I can see</button>
        </div>} />
      {canAdd && <Card><NewTask onCreated={load} autoFocus={sp.get('new') === '1'} /></Card>}
      <div className="tabs" role="tablist" aria-label="Due">
        {TABS.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className="tab" onClick={() => setTab(k)}>
            {label}{counts[k] ? <span className="count">{counts[k]}</span> : null}
          </button>
        ))}
      </div>
      {error && <Alert onRetry={load}>{error}</Alert>}
      <Card label={`${TABS.find(([k]) => k === tab)![1]} tasks`}>
        {!tasks && !error && <div className="stack-sm" aria-busy="true">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={18} />)}</div>}
        {tasks?.length === 0 && <EmptyState icon="tasks" title={EMPTY[tab]} />}
        {tasks && tasks.length > 0 && <ul className="task-list">{tasks.map((t) => <TaskRow key={t.id} task={t} onChange={load} />)}</ul>}
      </Card>
    </>
  );
}
