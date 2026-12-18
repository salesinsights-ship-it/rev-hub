'use client';
import { ColoredSelect } from '@/components/colored-select';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { NewTask, TaskRow, type Task } from '@/components/tasks';
import { useLookups, useMe } from '@/components/lookups';
import { Alert, Button, Card, EmptyState, PageHeader, Skeleton } from '@/components/ui';
import { api, qs } from '@/lib/client';
import '@/components/advanced-filter.css';

const TABS = [['overdue', 'Overdue'], ['today', 'Today'], ['upcoming', 'Upcoming'], ['none', 'No date'], ['done', 'Done']] as const;
type TabKey = (typeof TABS)[number][0];
const EMPTY: Record<TabKey, string> = { overdue: 'Nothing overdue. Nice work.', today: 'Nothing due today.', upcoming: 'Nothing scheduled ahead.', none: 'Every task has a date.', done: 'No finished tasks yet.' };

export default function TasksPage() { return <Suspense><Tasks /></Suspense>; }

/** My tasks, by due date (India time), with server-side search, priority, type, owner, and date range filtering. */
function Tasks() {
  const me = useMe();
  const lk = useLookups();
  const sp = useSearchParams();
  const [tab, setTab] = useState<TabKey>(() => TABS.find(([key]) => key === sp.get('due'))?.[0] ?? 'today');
  const [mine, setMine] = useState(true);
  const [ownerId, setOwnerId] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [q, setQ] = useState('');
  const [priority, setPriority] = useState('');
  const [taskType, setTaskType] = useState('');
  const [dueFrom, setDueFrom] = useState('');
  const [dueTo, setDueTo] = useState('');
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState('');
  const seqRef = useRef(0);
  const canAdd = !!me && me.role !== 'Read Only' && me.role !== 'Manager';

  useEffect(() => {
    const h = setTimeout(() => setQ(searchInput.trim()), 250);
    return () => clearTimeout(h);
  }, [searchInput]);

  const effectiveOwner = mine && me ? me.id : ownerId || undefined;
  const filtersActive = Boolean(q || priority || taskType || dueFrom || dueTo || (!mine && ownerId));

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!me) return;
    const seq = ++seqRef.current;
    setError('');
    const base = {
      ownerId: effectiveOwner,
      q: q || undefined,
      priority: priority || undefined,
      taskType: taskType || undefined,
      dueFrom: dueFrom || undefined,
      dueTo: dueTo || undefined,
    };
    const buildQs = (t: string) => qs({ ...base, ...(t === 'done' ? { status: 'done' } : { status: 'open', due: t }) });
    try {
      const [list, allCounts] = await Promise.all([
        api<Task[]>('GET', `/tasks?${buildQs(tab)}`, undefined, undefined, signal),
        Promise.all(
          TABS.filter(([t]) => t !== 'done' && t !== tab).map(([t]) =>
            api<Task[]>('GET', `/tasks?${buildQs(t)}`, undefined, undefined, signal).then((r) => [t, r.length] as const),
          ),
        ),
      ]);
      if (seq === seqRef.current) {
        setTasks(list);
        setCounts({ ...Object.fromEntries(allCounts), ...(tab === 'done' ? {} : { [tab]: list.length }) });
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      setError((e as Error).message);
    }
  }, [me, effectiveOwner, q, priority, taskType, dueFrom, dueTo, tab]);

  useEffect(() => {
    const ctrl = new AbortController();
    setTasks(null);
    void load(ctrl.signal);
    return () => ctrl.abort();
  }, [load]);

  const clearFilters = () => {
    setSearchInput('');
    setQ('');
    setPriority('');
    setTaskType('');
    setDueFrom('');
    setDueTo('');
    setOwnerId('');
  };

  return (
    <>
      <PageHeader title="Tasks" description="Follow-ups by due date, in India time. Tick a task to mark it done."
        actions={<div className="segmented" role="group" aria-label="Whose tasks">
          <button type="button" aria-pressed={mine} onClick={() => { setMine(true); setOwnerId(''); }}>My tasks</button>
          <button type="button" aria-pressed={!mine} onClick={() => setMine(false)}>Everyone I can see</button>
        </div>} />
      {canAdd && <Card><NewTask onCreated={() => void load()} autoFocus={sp.get('new') === '1'} /></Card>}

      <div className="card card-flush" style={{ marginBottom: 12 }}>
        <div className="filter-bar">
          <input
            className="input input-search"
            type="search"
            data-page-search
            placeholder="Search tasks… ( / )"
            aria-label="Search tasks"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          {!mine && (
            <ColoredSelect className="input" aria-label="Owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
              <option value="">Any owner</option>
              {lk?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              <option value="none">Unassigned</option>
            </ColoredSelect>
          )}
          <ColoredSelect className="input" aria-label="Priority" value={priority} onChange={(e) => setPriority(e.target.value)}>
            <option value="">Any priority</option>
            <option value="high">High priority</option>
            <option value="normal">Normal priority</option>
            <option value="low">Low priority</option>
          </ColoredSelect>
          <ColoredSelect className="input" aria-label="Task type" value={taskType} onChange={(e) => setTaskType(e.target.value)}>
            <option value="">Any type</option>
            <option value="to_do">To-do</option>
            <option value="call">Call</option>
            <option value="email">Email</option>
            <option value="whatsapp">WhatsApp</option>
          </ColoredSelect>
          <input className="input" type="date" aria-label="Due from date" title="Due from" value={dueFrom} onChange={(e) => setDueFrom(e.target.value)} />
          <input className="input" type="date" aria-label="Due to date" title="Due to" value={dueTo} onChange={(e) => setDueTo(e.target.value)} />
          {filtersActive && <button type="button" className="link-btn chip-clear" onClick={clearFilters}>Clear filters</button>}
        </div>
        <div className="af-quick-strip" role="region" aria-label="Task quick filters">
          <span className="af-quick-label">Quick filters</span>
          <button type="button" className="af-quick-pill" aria-pressed={priority === 'high'} onClick={() => setPriority((p) => (p === 'high' ? '' : 'high'))}>High priority</button>
          <button type="button" className="af-quick-pill" aria-pressed={taskType === 'call'} onClick={() => setTaskType((t) => (t === 'call' ? '' : 'call'))}>Calls</button>
          <button type="button" className="af-quick-pill" aria-pressed={taskType === 'whatsapp'} onClick={() => setTaskType((t) => (t === 'whatsapp' ? '' : 'whatsapp'))}>WhatsApp</button>
          {tasks && <span className="small muted" style={{ marginLeft: 'auto' }}>{tasks.length} matching</span>}
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="Due">
        {TABS.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className="tab" data-due={k} onClick={() => setTab(k)}>
            {label}{counts[k] ? <span className="count">{counts[k]}</span> : null}
          </button>
        ))}
      </div>
      {error && <Alert onRetry={() => void load()}>{error}</Alert>}
      <Card label={`${TABS.find(([k]) => k === tab)![1]} tasks`}>
        {!tasks && !error && <div className="stack-sm" aria-busy="true">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={18} />)}</div>}
        {tasks?.length === 0 && (
          <EmptyState
            icon="tasks"
            title={filtersActive ? 'No tasks match your filters' : EMPTY[tab]}
            action={filtersActive ? <Button size="sm" onClick={clearFilters}>Reset filters</Button> : undefined}
          />
        )}
        {tasks && tasks.length > 0 && <ul className="task-list">{tasks.map((t) => <TaskRow key={t.id} task={t} onChange={() => void load()} />)}</ul>}
      </Card>
    </>
  );
}
