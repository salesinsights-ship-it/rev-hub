// Background work for integrations, without a separate worker process (Vercel has none).
// - Record changes write events into the database (see @crm/db integrations/events).
// - After any request that changed something, the API runs one short pass here once the reply has gone
//   (waitUntil on Vercel). A pass turns new events into jobs and runs the jobs that are due.
// - A scheduled call (Vercel Cron, see apps/api/vercel.json) runs a pass too, so retries happen even when
//   nobody is using the CRM. On a normal server a timer does the same.
// Every job is a database row, so nothing is lost if a pass is cut short: its lock runs out and the next pass
// picks it up.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { waitUntil } from '@vercel/functions';
import {
  TenantDb, claimJobs, failJob, finishJob, hasDueJobs, hasPendingEvents, matchEngagementEvents, pruneEvents, pruneIntegrationHistory, takeEvents,
  type Db, type JobRow, type StoredEvent,
} from '@crm/db';
import type { SafeHttp } from './safe-http';
import type { SecretBox } from './secrets';
import { DB } from '../tokens';
import { DELIVER, deliveryHandler, matchEvents } from './webhook-out';
import { RECEIVE, receiveHandler } from './webhook-in';

export const INTEGRATION_HTTP = Symbol('INTEGRATION_HTTP');
export const SECRET_BOX = Symbol('SECRET_BOX');

export interface JobContext { t: TenantDb; db: Db; http: SafeHttp; secrets: SecretBox | null }
export type JobResult = { ok: true } | { ok: false; error: string; retryable?: boolean };
/** Does one job. Throwing counts as a retryable failure. */
export type JobHandler = (job: JobRow, ctx: JobContext) => Promise<JobResult>;
/** Turns new events into jobs, inside the transaction that marks them processed. */
export type EventMatcher = (events: StoredEvent[], db: Db) => Promise<void>;

export interface PassResult { events: number; jobs: number; succeeded: number; failed: number }

@Injectable()
export class IntegrationRunner {
  private readonly log = new Logger('Integrations');
  private readonly handlers = new Map<string, JobHandler>();
  private readonly matchers: EventMatcher[] = [];
  private readonly background = new Set<Promise<void>>();
  private active: Promise<PassResult> | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(INTEGRATION_HTTP) readonly http: SafeHttp,
    @Inject(SECRET_BOX) readonly secrets: SecretBox | null,
  ) {
    // Feature 1: outgoing webhooks.
    this.onEvents(matchEvents);
    this.handle(DELIVER, deliveryHandler());
    // Feature 2: incoming webhooks (requests are queued by HooksController).
    this.handle(RECEIVE, receiveHandler());
    // Engagement journey synchronization (Phase 6).
    this.onEvents(matchEngagementEvents);
  }

  handle(kind: string, fn: JobHandler) { this.handlers.set(kind, fn); return this; }
  onEvents(fn: EventMatcher) { this.matchers.push(fn); return this; }

  /** Starts a pass after the current reply without making anyone wait for it. */
  kick() {
    const p = this.runIfNeeded().then(() => {}, () => {
      this.log.error({ event: 'integrations.background.failed' });
    });
    this.background.add(p);
    waitUntil(p.finally(() => this.background.delete(p)));
  }

  async onModuleDestroy() {
    // Let work triggered by the last response settle before the pool is closed.
    await Promise.all(this.background);
  }

  /** A pass, but only if there is something to do (two small queries otherwise). */
  async runIfNeeded(budgetMs?: number): Promise<PassResult | null> {
    if (!(await hasPendingEvents(this.db)) && !(await hasDueJobs(this.db))) return null;
    return this.runPass(budgetMs);
  }

  /** One pass. Overlapping calls in the same process share the running pass. */
  runPass(budgetMs = 20_000): Promise<PassResult> {
    if (!this.active) this.active = this.pass(budgetMs).finally(() => { this.active = null; });
    return this.active;
  }

  /** The scheduled pass: a longer budget plus housekeeping (30 days of history kept). */
  async scheduled(budgetMs = 45_000) {
    const r = await this.runPass(budgetMs);
    await pruneIntegrationHistory(this.db, 30);
    await pruneEvents(this.db, 30);
    return r;
  }

  private async pass(budgetMs: number): Promise<PassResult> {
    const until = Date.now() + budgetMs;
    const result: PassResult = { events: 0, jobs: 0, succeeded: 0, failed: 0 };
    for (;;) {
      const n = await takeEvents(this.db, 500, async (events, tx) => { for (const m of this.matchers) await m(events, tx); });
      result.events += n;
      if (n < 500 || Date.now() > until) break;
    }
    while (Date.now() < until) {
      const jobs = await claimJobs(this.db, 10);
      if (jobs.length === 0) break;
      // Jobs in a batch run side by side; each is independent.
      await Promise.all(jobs.map(async (job) => {
        result.jobs++;
        if (await this.runJob(job)) result.succeeded++;
        else result.failed++;
      }));
    }
    return result;
  }

  /** Runs one claimed job and records the outcome. Returns true on success. */
  async runJob(job: JobRow): Promise<boolean> {
    const handler = this.handlers.get(job.kind);
    if (!handler) {
      await failJob(this.db, job, `No handler for job kind "${job.kind}"`, { retryable: false });
      return false;
    }
    let r: JobResult;
    try {
      r = await handler(job, { t: new TenantDb(this.db, job.orgId), db: this.db, http: this.http, secrets: this.secrets });
    } catch (e) {
      r = { ok: false, error: (e as Error).message || 'Unknown error', retryable: true };
    }
    if (r.ok) { await finishJob(this.db, job.id); return true; }
    // A job may carry its integration's first retry wait (in seconds); otherwise 1 minute.
    const base = Number((job.payload as { baseSeconds?: number }).baseSeconds);
    await failJob(this.db, job, r.error, { retryable: r.retryable, baseMs: base > 0 ? base * 1000 : undefined });
    return false;
  }
}
