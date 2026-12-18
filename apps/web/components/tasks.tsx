'use client';
import { ColoredSelect } from '@/components/colored-select';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/client';
import { byKey, when } from '@/lib/objects';
import { Icon, type IconName } from './icons';
import { useLookups, useMe } from './lookups';
import { Badge, Button, useFeedback } from './ui';

export interface Task {
  id: string; subject: string; body: string | null; dueAt: string | null; status: string; priority: string; taskType: string;
  ownerId: string | null; links: { objectType: string; recordId: string }[];
}
export const TASK_TYPE: Record<string, string> = { to_do: 'To-do', call: 'Call', email: 'Email', whatsapp: 'WhatsApp' };
const TASK_ICON: Record<string, IconName> = { to_do: 'tasks', call: 'phone', email: 'mail', whatsapp: 'phone' };

/** One task with a done checkbox. Ticking it saves at once and can be undone by unticking. */
export function TaskRow({ task, onChange, linkNames }: { task: Task; onChange: () => void; linkNames?: Record<string, string> }) {
  const lk = useLookups();
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);
  const done = task.status === 'done';
  const overdue = !done && task.dueAt && new Date(task.dueAt).getTime() < Date.now();
  return (
    <li className={`task${done ? ' done' : ''}`}>
      <input type="checkbox" disabled={busy} aria-label={`Mark “${task.subject}” ${done ? 'not done' : 'done'}`} checked={done}
        onChange={async () => {
          setBusy(true);
          try { await api('PATCH', `/tasks/${task.id}`, { status: done ? 'open' : 'done' }); toast(done ? 'Task reopened.' : 'Task done.'); onChange(); }
          catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(false); }
        }} />
      <div className="task-main">
        <div className="task-title">
          <strong>{task.subject}</strong>
          {task.priority === 'high' && !done && <Badge tone="danger">High</Badge>}
        </div>
        <div className="task-meta">
          <Icon name={TASK_ICON[task.taskType] ?? 'tasks'} size={13} />{TASK_TYPE[task.taskType] ?? task.taskType}
          <span aria-hidden>·</span>
          {task.dueAt ? <span className={overdue ? 'overdue' : undefined}>{overdue ? 'Overdue, was due ' : 'Due '}{when(task.dueAt, true)}</span> : <span>No due date</span>}
          {task.ownerId && <><span aria-hidden>·</span><span>{lk?.users.find((u) => u.id === task.ownerId)?.name ?? ''}</span></>}
          {task.links.map((l) => { const o = byKey(l.objectType); return o ? <span key={l.recordId}><span aria-hidden>· </span><Link href={`/records/${o.slug}/${l.recordId}`}>{linkNames?.[l.recordId] ?? o.singular}</Link></span> : null; })}
        </div>
      </div>
    </li>
  );
}

/** Quick form to add a task, optionally linked to a record. Due times are India time. */
export function NewTask({ link, onCreated, autoFocus }: { link?: { objectType: string; recordId: string }; onCreated: () => void; autoFocus?: boolean }) {
  const lk = useLookups();
  const me = useMe();
  const { toast } = useFeedback();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form className="quick-task" onSubmit={async (e) => {
      e.preventDefault(); setError('');
      const form = e.currentTarget; const f = new FormData(form);
      const date = String(f.get('date') || ''); const time = String(f.get('time') || '10:00');
      setBusy(true);
      try {
        await api('POST', '/tasks', {
          subject: f.get('subject'), taskType: f.get('taskType'), priority: f.get('priority'), ownerId: f.get('ownerId') || me?.id,
          dueAt: date ? new Date(`${date}T${time}:00+05:30`).toISOString() : null, links: link ? [link] : [],
        });
        form.reset(); toast('Task added.'); onCreated();
      } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
    }}>
      <input className="input" name="subject" required placeholder="Add a follow-up, e.g. Call the principal about the demo" aria-label="Task" autoFocus={autoFocus} maxLength={255} />
      <div className="toolbar">
        <ColoredSelect className="input compact" name="taskType" aria-label="Type" defaultValue="call">{Object.entries(TASK_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</ColoredSelect>
        <input className="input compact" type="date" name="date" aria-label="Due date" />
        <input className="input compact" type="time" name="time" aria-label="Due time" defaultValue="10:00" />
        <ColoredSelect className="input compact" name="priority" aria-label="Priority" defaultValue="normal"><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></ColoredSelect>
        <ColoredSelect className="input compact" name="ownerId" aria-label="Owner" defaultValue=""><option value="">Me</option>{lk?.users.filter((u) => u.id !== me?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</ColoredSelect>
        <Button size="sm" variant="primary" icon="plus" loading={busy}>Add task</Button>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
    </form>
  );
}
