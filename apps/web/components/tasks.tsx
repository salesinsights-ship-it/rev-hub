'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/client';
import { byKey, when } from '@/lib/objects';
import { useLookups, useMe } from './lookups';

export interface Task {
  id: string; subject: string; body: string | null; dueAt: string | null; status: string; priority: string; taskType: string;
  ownerId: string | null; links: { objectType: string; recordId: string }[];
}
export const TASK_TYPE: Record<string, string> = { to_do: 'To-do', call: 'Call', email: 'Email', whatsapp: 'WhatsApp' };

/** One task with a done checkbox. */
export function TaskRow({ task, onChange, linkNames }: { task: Task; onChange: () => void; linkNames?: Record<string, string> }) {
  const lk = useLookups();
  const overdue = task.status !== 'done' && task.dueAt && new Date(task.dueAt).getTime() < Date.now();
  return (
    <li className={`task ${task.status === 'done' ? 'done' : ''}`}>
      <input type="checkbox" aria-label={`Mark “${task.subject}” ${task.status === 'done' ? 'not done' : 'done'}`} checked={task.status === 'done'}
        onChange={async () => { await api('PATCH', `/tasks/${task.id}`, { status: task.status === 'done' ? 'open' : 'done' }); onChange(); }} />
      <div>
        <div><span className="pill">{TASK_TYPE[task.taskType] ?? task.taskType}</span> {task.priority === 'high' && <span className="pill status-disqualified">High</span>} <strong>{task.subject}</strong></div>
        <div className="muted">
          {task.dueAt ? <span className={overdue ? 'error' : undefined}>Due {when(task.dueAt, true)}</span> : 'No due date'}
          {task.ownerId && ` · ${lk?.users.find((u) => u.id === task.ownerId)?.name ?? ''}`}
          {task.links.map((l) => { const o = byKey(l.objectType); return o ? <span key={l.recordId}> · <Link href={`/records/${o.slug}/${l.recordId}`}>{linkNames?.[l.recordId] ?? o.singular}</Link></span> : null; })}
        </div>
      </div>
    </li>
  );
}

/** Quick form to add a task, optionally linked to a record. */
export function NewTask({ link, onCreated }: { link?: { objectType: string; recordId: string }; onCreated: () => void }) {
  const lk = useLookups();
  const me = useMe();
  const [error, setError] = useState('');
  return (
    <form className="form" onSubmit={async (e) => {
      e.preventDefault(); setError('');
      const form = e.currentTarget; const f = new FormData(form);
      const date = String(f.get('date') || ''); const time = String(f.get('time') || '10:00');
      try {
        await api('POST', '/tasks', {
          subject: f.get('subject'), taskType: f.get('taskType'), priority: f.get('priority'), ownerId: f.get('ownerId') || me?.id,
          dueAt: date ? new Date(`${date}T${time}:00+05:30`).toISOString() : null, links: link ? [link] : [],
        });
        form.reset(); onCreated();
      } catch (x) { setError((x as Error).message); }
    }}>
      <input className="input" name="subject" required placeholder="What needs doing?" aria-label="Task" />
      <div className="toolbar">
        <select className="input compact" name="taskType" aria-label="Type" defaultValue="call">{Object.entries(TASK_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <input className="input compact" type="date" name="date" aria-label="Due date" />
        <input className="input compact" type="time" name="time" aria-label="Due time" defaultValue="10:00" />
        <select className="input compact" name="priority" aria-label="Priority" defaultValue="normal"><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select>
        <select className="input compact" name="ownerId" aria-label="Owner" defaultValue=""><option value="">Me</option>{lk?.users.filter((u) => u.id !== me?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
        <button className="btn">Add task</button>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
    </form>
  );
}
