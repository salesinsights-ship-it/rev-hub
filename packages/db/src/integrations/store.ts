// Storage for custom integrations: the integrations themselves, the background job queue and the execution
// history. Secrets arrive here already sealed (encrypted) by the API and are never returned by list/get.
import { and, asc, desc, eq, gte, ilike, inArray, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import { invalid, notFound } from '../access';
import type { Db } from '../client';
import { newId } from '../ids';
import { customIntegrations, integrationExecutions, integrationJobs, executionStatuses } from '../schema';
import type { TenantDb } from '../tenant';
import { writeAudit } from '../users';

export type IntegrationKind = 'webhook_out' | 'webhook_in' | 'api';
export type IntegrationStatus = 'draft' | 'active' | 'paused';
export type IntegrationRow = typeof customIntegrations.$inferSelect;
export type ExecutionStatus = (typeof executionStatuses)[number];

/** What the browser may see: everything except the sealed secrets. */
export function publicIntegration(r: IntegrationRow) {
  const { secretsSealed: _s, orgId: _o, ...rest } = r;
  return { ...rest, hasSecrets: !!r.secretsSealed };
}

// ---------------------------------------------------------------- integrations (one org)

export interface IntegrationWrite {
  kind?: IntegrationKind;
  name?: string;
  description?: string | null;
  config?: Record<string, unknown>;
  secretsSealed?: string | null;
  secretHints?: Record<string, string>;
  publicKey?: string | null;
}

function checkName(name: unknown) {
  if (typeof name !== 'string' || !name.trim()) throw invalid('Give the integration a name');
  if (name.length > 200) throw invalid('The name can be at most 200 characters');
  return name.trim();
}

export async function listIntegrations(t: TenantDb, opts: { kind?: IntegrationKind; status?: IntegrationStatus } = {}) {
  const where: SQL[] = [];
  if (opts.kind) where.push(eq(customIntegrations.kind, opts.kind));
  if (opts.status) where.push(eq(customIntegrations.status, opts.status));
  const rows = await t.select(customIntegrations, where.length ? (and(...where) as SQL) : undefined).orderBy(desc(customIntegrations.createdAt));
  return rows.map(publicIntegration);
}

/** The full row, sealed secrets included. Server use only. */
export async function loadIntegration(t: TenantDb, id: string): Promise<IntegrationRow> {
  const [r] = await t.select(customIntegrations, eq(customIntegrations.id, id)).limit(1);
  if (!r) throw notFound('Integration not found');
  return r;
}

export async function createIntegration(t: TenantDb, actorId: string, input: IntegrationWrite) {
  if (!input.kind || !['webhook_out', 'webhook_in', 'api'].includes(input.kind)) throw invalid('Choose the kind of integration');
  const id = newId();
  await t.transaction(async (tx) => {
    await tx.insert(customIntegrations, {
      id, kind: input.kind, name: checkName(input.name), description: input.description ?? null, status: 'draft',
      config: input.config ?? {}, secretsSealed: input.secretsSealed ?? null, secretHints: input.secretHints ?? {}, publicKey: input.publicKey ?? null,
      createdBy: actorId, updatedBy: actorId,
    });
    await writeAudit(tx, { actorType: 'user', actorId, action: 'integration.create', objectType: 'integration', recordId: id, details: { kind: input.kind, name: input.name } });
  });
  return id;
}

export async function updateIntegration(t: TenantDb, actorId: string, id: string, input: IntegrationWrite & { secretsRotated?: boolean }) {
  await loadIntegration(t, id);
  const set: Record<string, unknown> = { updatedBy: actorId, updatedAt: new Date() };
  if (input.name !== undefined) set.name = checkName(input.name);
  if (input.description !== undefined) set.description = input.description;
  if (input.config !== undefined) set.config = input.config;
  if (input.secretsSealed !== undefined) set.secretsSealed = input.secretsSealed;
  if (input.secretHints !== undefined) set.secretHints = input.secretHints;
  if (input.publicKey !== undefined) set.publicKey = input.publicKey;
  await t.transaction(async (tx) => {
    await tx.update(customIntegrations, set, eq(customIntegrations.id, id));
    // Only which parts changed is logged; never values (they can hold secrets).
    const fields = Object.keys(set).filter((k) => !['updatedBy', 'updatedAt', 'secretsSealed', 'secretHints'].includes(k));
    await writeAudit(tx, { actorType: 'user', actorId, action: input.secretsRotated ? 'integration.secret_rotate' : 'integration.update', objectType: 'integration', recordId: id, details: { fields } });
  });
}

export async function setIntegrationStatus(t: TenantDb, actorId: string, id: string, status: IntegrationStatus) {
  if (!['draft', 'active', 'paused'].includes(status)) throw invalid('Unknown status');
  await loadIntegration(t, id);
  await t.transaction(async (tx) => {
    await tx.update(customIntegrations, { status, updatedBy: actorId, updatedAt: new Date() }, eq(customIntegrations.id, id));
    // Pausing stops waiting retries too; they come back as 'cancelled' in the job list.
    if (status !== 'active') await tx.update(integrationJobs, { status: 'cancelled', lockedUntil: null }, and(eq(integrationJobs.integrationId, id), inArray(integrationJobs.status, ['pending', 'retrying'])) as SQL);
    await writeAudit(tx, { actorType: 'user', actorId, action: `integration.${status === 'active' ? 'activate' : status === 'paused' ? 'pause' : 'draft'}`, objectType: 'integration', recordId: id });
  });
}

export async function deleteIntegration(t: TenantDb, actorId: string, id: string) {
  const r = await loadIntegration(t, id);
  await t.transaction(async (tx) => {
    await tx.delete(customIntegrations, eq(customIntegrations.id, id));
    await writeAudit(tx, { actorType: 'user', actorId, action: 'integration.delete', objectType: 'integration', recordId: id, details: { kind: r.kind, name: r.name } });
  });
}

/** Active integrations of a kind across one org (used when matching events). */
export async function activeIntegrations(t: TenantDb, kind: IntegrationKind) {
  return t.select(customIntegrations, and(eq(customIntegrations.kind, kind), eq(customIntegrations.status, 'active')) as SQL);
}

/** Incoming webhooks are found by the public part of their URL, before we know the org. */
export async function findByPublicKey(db: Db, publicKey: string): Promise<IntegrationRow | null> {
  const [r] = await db.select().from(customIntegrations).where(and(eq(customIntegrations.publicKey, publicKey), eq(customIntegrations.kind, 'webhook_in'))).limit(1);
  return r ?? null;
}

// ---------------------------------------------------------------- job queue

export interface JobInput { integrationId?: string | null; kind: string; payload: Record<string, unknown>; maxAttempts?: number; runAt?: Date; idempotencyKey?: string | null }
export type JobRow = typeof integrationJobs.$inferSelect;

/** Queues a job. A job with the same idempotency key in this org is not queued again; returns null then. */
export async function enqueueJob(t: TenantDb, job: JobInput): Promise<number | null> {
  const rows = await t.insert(integrationJobs, {
    integrationId: job.integrationId ?? null, kind: job.kind, payload: job.payload, maxAttempts: Math.min(Math.max(job.maxAttempts ?? 8, 1), 20),
    runAt: job.runAt ?? new Date(), idempotencyKey: job.idempotencyKey ?? null, status: 'pending',
  }).onConflictDoNothing({ target: [integrationJobs.orgId, integrationJobs.idempotencyKey], where: sql`idempotency_key is not null` }).returning({ id: integrationJobs.id });
  return (rows as { id: number }[])[0]?.id ?? null;
}

/**
 * Takes up to `limit` jobs that are due (and jobs whose runner died: lock expired), marks them running for
 * `lockSeconds` and counts the attempt. Two runners never take the same job.
 */
export async function claimJobs(db: Db, limit: number, lockSeconds = 120): Promise<JobRow[]> {
  const res = await db.execute(sql`
    UPDATE integration_jobs SET status = 'running', attempts = attempts + 1, locked_until = now() + make_interval(secs => ${lockSeconds})
    WHERE id IN (
      SELECT id FROM integration_jobs
      WHERE (status IN ('pending','retrying') AND run_at <= now()) OR (status = 'running' AND locked_until < now())
      ORDER BY run_at, id LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING id`);
  const ids = (res.rows as { id: string | number }[]).map((r) => Number(r.id));
  if (ids.length === 0) return [];
  return db.select().from(integrationJobs).where(inArray(integrationJobs.id, ids)).orderBy(asc(integrationJobs.runAt));
}

export async function hasDueJobs(db: Db): Promise<boolean> {
  const r = await db.select({ id: integrationJobs.id }).from(integrationJobs)
    .where(or(and(inArray(integrationJobs.status, ['pending', 'retrying']), lte(integrationJobs.runAt, new Date())), and(eq(integrationJobs.status, 'running'), lt(integrationJobs.lockedUntil, new Date()))))
    .limit(1);
  return r.length > 0;
}

/** Delay before attempt n+1: base * 2^(n-1), capped, with up to 20% jitter. Default 1 min, 2, 4 ... up to 6 hours. */
export function backoffMs(attempt: number, baseMs = 60_000, maxMs = 6 * 3600_000, random = Math.random) {
  const raw = Math.min(baseMs * 2 ** Math.max(attempt - 1, 0), maxMs);
  return Math.round(raw * (1 + 0.2 * random()));
}

export async function finishJob(db: Db, id: number) {
  await db.update(integrationJobs).set({ status: 'done', lockedUntil: null, lastError: null }).where(eq(integrationJobs.id, id));
}

/** Records a failure: schedules the next attempt, or marks the job dead (dead-letter) after its last one. */
export async function failJob(db: Db, job: JobRow, error: string, opts: { retryable?: boolean; baseMs?: number } = {}): Promise<'retrying' | 'dead'> {
  const dead = opts.retryable === false || job.attempts >= job.maxAttempts;
  await db.update(integrationJobs).set({
    status: dead ? 'dead' : 'retrying', lockedUntil: null, lastError: error.slice(0, 2000),
    runAt: dead ? job.runAt : new Date(Date.now() + backoffMs(job.attempts, opts.baseMs)),
  }).where(eq(integrationJobs.id, job.id));
  return dead ? 'dead' : 'retrying';
}

/** "Retry now": puts a failed, dead or cancelled job back in the queue with fresh attempts. */
export async function retryJobNow(t: TenantDb, actorId: string, jobId: number) {
  const [j] = await t.select(integrationJobs, eq(integrationJobs.id, jobId)).limit(1);
  if (!j) throw notFound('Job not found');
  if (j.status === 'running') throw invalid('This delivery is running right now');
  if (j.status === 'done') throw invalid('This delivery already succeeded; use Replay to send it again');
  await t.update(integrationJobs, { status: 'pending', runAt: new Date(), attempts: 0, lockedUntil: null }, eq(integrationJobs.id, jobId));
  await writeAudit(t, { actorType: 'user', actorId, action: 'integration.retry', objectType: 'integration', recordId: j.integrationId ?? undefined, details: { jobId } });
}

export async function getJob(t: TenantDb, jobId: number) {
  const [j] = await t.select(integrationJobs, eq(integrationJobs.id, jobId)).limit(1);
  return j ?? null;
}

// ---------------------------------------------------------------- execution history

export interface ExecutionInput {
  integrationId: string; jobId?: number | null; direction: 'out' | 'in'; eventType?: string | null; eventId?: number | null; isTest?: boolean;
  method?: string | null; url?: string | null; request?: Record<string, unknown> | null; responseStatus?: number | null; response?: Record<string, unknown> | null;
  durationMs?: number | null; attempt?: number; status: ExecutionStatus; error?: string | null;
}

/** Writes one execution (already sanitised by the caller) and updates the integration's counters. */
export async function logExecution(t: TenantDb, e: ExecutionInput): Promise<string> {
  const id = newId();
  const finished = ['success', 'failed', 'abandoned', 'retrying'].includes(e.status);
  await t.insert(integrationExecutions, {
    id, integrationId: e.integrationId, jobId: e.jobId ?? null, direction: e.direction, eventType: e.eventType ?? null, eventId: e.eventId ?? null,
    isTest: !!e.isTest, method: e.method ?? null, url: e.url?.slice(0, 2000) ?? null, request: e.request ?? null, responseStatus: e.responseStatus ?? null,
    response: e.response ?? null, durationMs: e.durationMs ?? null, attempt: e.attempt ?? 1, status: e.status, error: e.error?.slice(0, 2000) ?? null,
    finishedAt: finished ? new Date() : null,
  });
  if (!e.isTest && finished) {
    const ok = e.status === 'success';
    await t.update(customIntegrations, {
      lastExecutedAt: new Date(),
      ...(ok ? { successCount: sql`${customIntegrations.successCount} + 1` } : { failureCount: sql`${customIntegrations.failureCount} + 1` }),
    }, eq(customIntegrations.id, e.integrationId));
  }
  return id;
}

/** Counts a finished (non-test) execution on its integration. For executions finished with updateExecution. */
export async function bumpIntegrationCounters(t: TenantDb, integrationId: string, ok: boolean) {
  await t.update(customIntegrations, {
    lastExecutedAt: new Date(),
    ...(ok ? { successCount: sql`${customIntegrations.successCount} + 1` } : { failureCount: sql`${customIntegrations.failureCount} + 1` }),
  }, eq(customIntegrations.id, integrationId));
}

/** Changes an execution written as pending/processing once the work is done. */
export async function updateExecution(t: TenantDb, id: string, e: Partial<ExecutionInput>) {
  const set: Record<string, unknown> = { ...e };
  delete set.integrationId;
  if (e.status && e.status !== 'pending' && e.status !== 'processing') set.finishedAt = new Date();
  await t.update(integrationExecutions, set, eq(integrationExecutions.id, id));
}

export interface ExecutionFilter { integrationId?: string; status?: ExecutionStatus; from?: Date; to?: Date; search?: string; limit?: number; before?: Date }

export async function listExecutions(t: TenantDb, f: ExecutionFilter = {}) {
  const where: SQL[] = [];
  if (f.integrationId) where.push(eq(integrationExecutions.integrationId, f.integrationId));
  if (f.status) where.push(eq(integrationExecutions.status, f.status));
  if (f.from) where.push(gte(integrationExecutions.createdAt, f.from));
  if (f.to) where.push(lte(integrationExecutions.createdAt, f.to));
  if (f.before) where.push(lt(integrationExecutions.createdAt, f.before));
  if (f.search) where.push(or(eq(integrationExecutions.id, f.search), ilike(integrationExecutions.eventType, `%${f.search.replace(/[%_]/g, '')}%`)) as SQL);
  const rows = await t.select(integrationExecutions, where.length ? (and(...where) as SQL) : undefined)
    .orderBy(desc(integrationExecutions.createdAt)).limit(Math.min(f.limit ?? 50, 200));
  // The list leaves out bodies; the detail view has them.
  return rows.map(({ request: _q, response: _r, orgId: _o, ...rest }) => rest);
}

export async function getExecution(t: TenantDb, id: string) {
  const [r] = await t.select(integrationExecutions, eq(integrationExecutions.id, id)).limit(1);
  if (!r) throw notFound('Execution not found');
  const { orgId: _o, ...rest } = r;
  return rest;
}

/** Housekeeping: execution history and finished jobs older than `days` are removed. */
export async function pruneIntegrationHistory(db: Db, days = 30) {
  const cutoff = sql`now() - make_interval(days => ${days})`;
  await db.delete(integrationExecutions).where(lt(integrationExecutions.createdAt, cutoff));
  await db.delete(integrationJobs).where(and(inArray(integrationJobs.status, ['done', 'cancelled', 'dead']), lt(integrationJobs.updatedAt, cutoff)));
}
