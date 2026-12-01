'use client';
import { useCallback, useEffect, useState } from 'react';
import { NewTask, TaskRow, type Task } from '@/components/tasks';
import { useMe } from '@/components/lookups';
import { api, qs } from '@/lib/client';

const TABS = [['overdue', 'Overdue'], ['today', 'Today'], ['upcoming', 'Upcoming'], ['none', 'No date'], ['done', 'Done']] as const;

/** My tasks, by due date (India time). */
export default function TasksPage() {
  const me = useMe();
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('today');
  const [mine, setMine] = useState(true);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const load = useCallback(async () => {
    if (!me) return;
    const base = { ownerId: mine ? me.id : undefined };
    const q = (t: string) => qs({ ...base, ...(t === 'done' ? { status: 'done' } : { status: 'open', due: t }) });
    setTasks(await api<Task[]>('GET', `/tasks?${q(tab)}`));
    const all = await Promise.all(TABS.filter(([t]) => t !== 'done').map(([t]) => api<Task[]>('GET', `/tasks?${q(t)}`).then((r) => [t, r.length] as const)));
    setCounts(Object.fromEntries(all));
  }, [me, mine, tab]);
  useEffect(() => { load(); }, [load]);
  return (
    <>
      <div className="row-between">
        <h1>Tasks</h1>
        <select className="input" style={{ width: 'auto' }} aria-label="Whose tasks" value={mine ? 'me' : 'all'} onChange={(e) => setMine(e.target.value === 'me')}>
          <option value="me">My tasks</option><option value="all">Everyone I can see</option>
        </select>
      </div>
      <section className="card"><NewTask onCreated={load} /></section>
      <div className="tabs" role="tablist">
        {TABS.map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} className="tab" onClick={() => setTab(k)}>{label}{counts[k] ? ` (${counts[k]})` : ''}</button>)}
      </div>
      <section className="card">
        <ul className="task-list">
          {tasks?.map((t) => <TaskRow key={t.id} task={t} onChange={load} />)}
          {tasks?.length === 0 && <li className="muted">Nothing here.</li>}
          {!tasks && <li className="muted">Loading…</li>}
        </ul>
      </section>
    </>
  );
}
