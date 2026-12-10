// Tasks (PRD record type "Task"): to-dos, calls, emails and WhatsApp follow-ups with a due time,
// stored as activities of type 'task' and linked to any record. Logged notes, calls and meetings are in activities.ts.
import { and, asc, eq, gte, ilike, inArray, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { forbidden, invalid, notFound, ownerInScope, ownerWhere, requireScope, scopeFor, type Actor } from './access';
import { newId } from './ids';
import { loadVisible, objectDef, sortBy, type Row } from './records';
import { activities, activityLinks, outboxEvents, users } from './schema';
import type { TenantDb } from './tenant';
import { writeAudit } from './users';

export const TASK_TYPES = ['to_do', 'call', 'email', 'whatsapp'] as const;
export const TASK_STATUS = ['open', 'done'] as const;
const PRIORITY = ['low', 'normal', 'high'] as const;

export interface TaskInput {
  subject?: string; body?: string | null; dueAt?: string | null; taskType?: string; priority?: string;
  status?: string; ownerId?: string | null; reminderAt?: string | null; links?: { objectType: string; recordId: string }[];
}

function toTask(a: typeof activities.$inferSelect, links: (typeof activityLinks.$inferSelect)[]) {
  const m = (a.metadata ?? {}) as Record<string, unknown>;
  return {
    id: a.id, subject: a.subject ?? '', body: a.body, dueAt: a.dueAt, status: a.status ?? 'open', priority: a.priority ?? 'normal',
    taskType: (m.taskType as string) ?? 'to_do', reminderAt: (m.reminderAt as string) ?? null, completedAt: (m.completedAt as string) ?? null,
    ownerId: a.ownerId, createdBy: a.createdBy, createdAt: a.createdAt,
    links: links.filter((l) => l.activityId === a.id).map((l) => ({ objectType: l.objectType, recordId: l.recordId })),
  };
}

function when(v: unknown, label: string): Date | null {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw invalid(`${label} is not a valid date and time`);
  return d;
}

async function checkInput(t: TenantDb, input: TaskInput, creating: boolean) {
  const set: Record<string, unknown> = {};
  const meta: Record<string, unknown> = {};
  if (input.subject !== undefined || creating) {
    const s = String(input.subject ?? '').trim();
    if (!s || s.length > 500) throw invalid('Give the task a title (up to 500 characters)');
    set.subject = s;
  }
  if (input.body !== undefined) set.body = input.body ? String(input.body) : null;
  if (input.dueAt !== undefined) set.dueAt = when(input.dueAt, 'Due date');
  if (input.priority !== undefined) {
    if (!PRIORITY.includes(input.priority as never)) throw invalid('Priority must be low, normal or high');
    set.priority = input.priority;
  }
  if (input.status !== undefined) {
    if (!TASK_STATUS.includes(input.status as never)) throw invalid('Status must be open or done');
    set.status = input.status;
    meta.completedAt = input.status === 'done' ? new Date().toISOString() : null;
  }
  if (input.taskType !== undefined) {
    if (!TASK_TYPES.includes(input.taskType as never)) throw invalid('Type must be to-do, call, email or WhatsApp');
    meta.taskType = input.taskType;
  }
  if (input.reminderAt !== undefined) meta.reminderAt = when(input.reminderAt, 'Reminder')?.toISOString() ?? null;
  if (input.ownerId !== undefined && input.ownerId !== null) {
    const [u] = await t.select(users, eq(users.id, String(input.ownerId))).limit(1);
    if (!u || u.status === 'deactivated') throw invalid('Owner must be an active user');
    set.ownerId = u.id;
  } else if (input.ownerId === null) set.ownerId = null;
  return { set, meta };
}

export interface TaskListOptions {
  ownerId?: string;
  status?: string;
  due?: 'overdue' | 'today' | 'upcoming' | 'none';
  objectType?: string;
  recordId?: string;
  tz?: string;
  q?: string;
  priority?: string;
  taskType?: string;
  dueFrom?: string;
  dueTo?: string;
}

/** Tasks the actor may see, soonest first. "today" uses India time. */
export async function listTasks(t: TenantDb, actor: Actor, opts: TaskListOptions = {}) {
  const scope = await requireScope(t, actor, 'task', 'view');
  const resolvedOwner = opts.ownerId === '__me__' ? actor.userId : opts.ownerId;
  const parts: (SQL | undefined)[] = [
    eq(activities.type, 'task'),
    isNull(activities.deletedAt),
    await ownerWhere(t, actor, scope, activities.ownerId),
  ];
  if (resolvedOwner === 'none') parts.push(isNull(activities.ownerId));
  else if (resolvedOwner) parts.push(eq(activities.ownerId, resolvedOwner));
  if (opts.status) parts.push(opts.status === 'open' ? ne(activities.status, 'done') : eq(activities.status, opts.status));
  if (opts.priority) {
    if (!PRIORITY.includes(opts.priority as never)) throw invalid('Priority must be low, normal or high');
    parts.push(eq(activities.priority, opts.priority as 'low' | 'normal' | 'high'));
  }
  if (opts.taskType) {
    if (!TASK_TYPES.includes(opts.taskType as never)) throw invalid('Type must be to-do, call, email or WhatsApp');
    parts.push(sql`(${activities.metadata} ->> 'taskType') = ${opts.taskType}`);
  }
  if (opts.q?.trim()) {
    const term = `%${opts.q.trim().replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    parts.push(or(ilike(activities.subject, term), ilike(activities.body, term)));
  }
  // Start of today in India (UTC+5:30).
  const ist = 330 * 60_000;
  const startToday = new Date(Math.floor((Date.now() + ist) / 86_400_000) * 86_400_000 - ist);
  const startTomorrow = new Date(startToday.getTime() + 86_400_000);
  if (opts.due === 'overdue') parts.push(lt(activities.dueAt, startToday));
  if (opts.due === 'today') parts.push(and(gte(activities.dueAt, startToday), lt(activities.dueAt, startTomorrow)));
  if (opts.due === 'upcoming') parts.push(gte(activities.dueAt, startTomorrow));
  if (opts.due === 'none') parts.push(isNull(activities.dueAt));
  if (opts.dueFrom && /^\d{4}-\d{2}-\d{2}$/.test(opts.dueFrom)) {
    parts.push(sql`((${activities.dueAt}) AT TIME ZONE 'Asia/Kolkata')::date >= ${opts.dueFrom}::date`);
  }
  if (opts.dueTo && /^\d{4}-\d{2}-\d{2}$/.test(opts.dueTo)) {
    parts.push(sql`((${activities.dueAt}) AT TIME ZONE 'Asia/Kolkata')::date <= ${opts.dueTo}::date`);
  }
  if (opts.objectType && opts.recordId) {
    const links = await t.select(activityLinks, and(eq(activityLinks.objectType, opts.objectType), eq(activityLinks.recordId, opts.recordId)) as SQL);
    parts.push(links.length ? inArray(activities.id, links.map((l) => l.activityId)) : eq(activities.id, '-'));
  }
  const rows = await t.select(activities, and(...parts.filter(Boolean)) as SQL).orderBy(sortBy(activities.dueAt, 'asc'), asc(activities.createdAt)).limit(500);
  const links = rows.length ? await t.select(activityLinks, inArray(activityLinks.activityId, rows.map((r) => r.id))) : [];
  return rows.map((r) => toTask(r, links));
}

export async function createTask(t: TenantDb, actor: Actor, input: TaskInput) {
  const scope = await requireScope(t, actor, 'task', 'create');
  const { set, meta } = await checkInput(t, input, true);
  if (set.ownerId === undefined) set.ownerId = actor.userId;
  if (!(await ownerInScope(t, actor, scope, set.ownerId as string | null))) throw forbidden('You can only give tasks to yourself' + (scope === 'team' ? ' or your team' : ''));
  const links = input.links ?? [];
  // A task can only be linked to records the person can see (audit AUD-S4); otherwise anyone could attach tasks to,
  // and learn about, records outside their scope.
  for (const l of links) {
    const def = objectDef(l.objectType);
    await loadVisible(t, actor, def, String(l.recordId)).catch(() => { throw invalid('The linked record was not found'); });
  }
  const id = newId();
  await t.transaction(async (tx) => {
    await tx.insert(activities, { id, type: 'task', status: set.status ?? 'open', priority: set.priority ?? 'normal', ...set, metadata: { taskType: 'to_do', ...meta }, createdBy: actor.userId });
    if (links.length) await tx.insert(activityLinks, links.map((l) => ({ activityId: id, objectType: l.objectType, recordId: l.recordId })));
    await tx.insert(outboxEvents, {
      type: 'task.created',
      objectType: links[0]?.objectType ?? 'task',
      recordId: links[0]?.recordId ?? id,
      payload: { taskId: id, subject: set.subject, taskType: meta.taskType ?? 'to_do', links, actorId: actor.userId },
    });
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'task.create', objectType: 'task', recordId: id, details: { subject: set.subject } });
  });
  return id;
}

async function loadEditable(t: TenantDb, actor: Actor, id: string, action: 'edit' | 'delete') {
  const view = await requireScope(t, actor, 'task', 'view');
  const [a] = await t.select(activities, and(eq(activities.id, id), eq(activities.type, 'task'), isNull(activities.deletedAt), await ownerWhere(t, actor, view, activities.ownerId)) as SQL).limit(1);
  if (!a) throw notFound('Task not found');
  if (!(await ownerInScope(t, actor, await scopeFor(t, actor, 'task', action), a.ownerId))) throw forbidden(`You cannot ${action} this task`);
  return a;
}

export async function updateTask(t: TenantDb, actor: Actor, id: string, input: TaskInput) {
  const a = await loadEditable(t, actor, id, 'edit');
  const { set, meta } = await checkInput(t, input, false);
  if ('ownerId' in set && !(await ownerInScope(t, actor, await scopeFor(t, actor, 'task', 'edit'), set.ownerId as string | null))) throw forbidden('You cannot give this task to that person');
  await t.transaction(async (tx) => {
    await tx.update(activities, { ...set, metadata: { ...((a.metadata ?? {}) as Row), ...meta }, updatedAt: new Date() }, eq(activities.id, id));
    if (set.status === 'done' && a.status !== 'done') {
      const links = await tx.select(activityLinks, eq(activityLinks.activityId, id));
      await tx.insert(outboxEvents, {
        type: 'task.completed',
        objectType: links[0]?.objectType ?? 'task',
        recordId: links[0]?.recordId ?? id,
        payload: { taskId: id, subject: a.subject, actorId: actor.userId },
      });
    }
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'task.update', objectType: 'task', recordId: id, details: { fields: [...Object.keys(set), ...Object.keys(meta)] } });
  });
}

export async function deleteTask(t: TenantDb, actor: Actor, id: string) {
  await loadEditable(t, actor, id, 'delete');
  await t.update(activities, { deletedAt: new Date() }, eq(activities.id, id));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'task.delete', objectType: 'task', recordId: id });
}
