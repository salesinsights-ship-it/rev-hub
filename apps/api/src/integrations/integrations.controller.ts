import { Body, CallHandler, Controller, Delete, ExecutionContext, Get, Headers, HttpCode, Inject, Injectable, NestInterceptor, Param, Patch, Post, Query, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { finalize, type Observable } from 'rxjs';
import {
  createIntegration, deleteIntegration, enqueueJob, eventCatalogue, eventContext, eventFields, getExecution, getJob, invalid, listExecutions,
  listIntegrations, loadIntegration, logExecution, publicIntegration, render, retryJobNow, sampleEvent, setIntegrationStatus, updateIntegration,
  writeAudit, type ExecutionStatus, type IntegrationKind, type IntegrationRow, type IntegrationStatus, type TenantDb,
} from '@crm/db';
import { Can, Ctx, Public, Tenant } from '../session.guard';
import type { RequestContext } from '../tokens';
import { IntegrationRunner, SECRET_BOX } from './runner';
import { explainFailure } from './safe-http';
import { hints, newSecret, safeEqual, type SecretBox, type Secrets } from './secrets';
import { DELIVER, buildRequest, deliver, openSecrets, presentConfig, secretKeysFor, validateWebhookOut, type WebhookOutConfig } from './webhook-out';

const date = (s?: string) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s) : undefined);

interface SaveBody {
  kind?: IntegrationKind;
  name?: string;
  description?: string | null;
  config?: Record<string, unknown>;
  /** New secret values. A key left out keeps its saved value; null or "" removes it. */
  secrets?: Record<string, string | null>;
}

/** Settings > Custom integrations. Admins only (the 'integration' permission; Super Admin and Org Admin have it). */
@Controller('integrations')
export class IntegrationsController {
  constructor(private readonly runner: IntegrationRunner, @Inject(SECRET_BOX) private readonly box: SecretBox | null) {}

  // ---------------------------------------------------------------- reference data

  /** Whether the server is ready: secrets can only be saved once the encryption key is set. */
  @Can('integration', 'manage') @Get('setup')
  setup() {
    return { encryption: !!this.box, scheduler: !!process.env.CRON_SECRET, kinds: ['webhook_out'] };
  }

  /** Events the CRM can really detect, each with the fields it carries (including this org's custom fields). */
  @Can('integration', 'manage') @Get('events')
  async events(@Tenant() t: TenantDb) {
    const out = [];
    for (const e of eventCatalogue()) out.push({ ...e, fields: await eventFields(t, e.type) });
    return out;
  }

  /** Example variables for an event, from a real recent record (or labelled test values when there is none). */
  @Can('integration', 'manage') @Get('sample')
  async sample(@Tenant() t: TenantDb, @Query('event') event: string) {
    const s = await sampleEvent(t, event);
    return { isTestData: s.isTestData, context: await eventContext(t, s.event) };
  }

  /** Fills a payload design with the example variables, without sending anything. */
  @Can('integration', 'manage') @Post('preview') @HttpCode(200)
  async preview(@Tenant() t: TenantDb, @Body() b: { event: string; payload: unknown }) {
    const s = await sampleEvent(t, b?.event);
    return { isTestData: s.isTestData, payload: render(b?.payload, await eventContext(t, s.event)) };
  }

  // ---------------------------------------------------------------- history

  @Can('integration', 'manage') @Get('executions')
  executions(@Tenant() t: TenantDb, @Query() q: Record<string, string>) {
    return listExecutions(t, {
      integrationId: q.integrationId || undefined, status: (q.status || undefined) as ExecutionStatus | undefined,
      from: date(q.from), to: date(q.to), before: date(q.before), search: q.q || undefined, limit: Number(q.limit) || undefined,
    });
  }

  @Can('integration', 'manage') @Get('executions/:id')
  execution(@Tenant() t: TenantDb, @Param('id') id: string) { return getExecution(t, id); }

  /** Replay: sends the same event again as a new delivery (the original stays in the history). */
  @Can('integration', 'manage') @Post('executions/:id/replay') @HttpCode(202)
  async replay(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string) {
    const exe = await getExecution(t, id);
    const job = exe.jobId ? await getJob(t, exe.jobId) : null;
    if (!job || job.kind !== DELIVER) throw invalid('This execution cannot be replayed (test sends and old history cannot)');
    const integ = await loadIntegration(t, exe.integrationId);
    if (integ.status !== 'active') throw invalid('Activate the integration before replaying');
    const jobId = await enqueueJob(t, { integrationId: integ.id, kind: DELIVER, payload: job.payload, maxAttempts: job.maxAttempts, idempotencyKey: `replay:${id}:${Date.now()}` });
    await writeAudit(t, { actorType: 'user', actorId: c.userId, action: 'integration.replay', objectType: 'integration', recordId: integ.id, details: { executionId: id } });
    this.runner.kick();
    return { jobId };
  }

  /** Retry now: puts a failed or abandoned delivery back in the queue and starts a pass. */
  @Can('integration', 'manage') @Post('jobs/:id/retry') @HttpCode(202)
  async retry(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string) {
    if (!/^\d+$/.test(id)) throw invalid('Unknown job');
    await retryJobNow(t, c.userId, Number(id));
    return { queued: true };
  }

  /**
   * Called by Vercel Cron (and by nothing else): runs retries and housekeeping.
   * Vercel sends "Authorization: Bearer <CRON_SECRET>"; without CRON_SECRET set the route stays closed.
   */
  @Public() @Get('cron')
  async cron(@Headers('authorization') auth?: string) {
    const secret = process.env.CRON_SECRET;
    if (!secret) throw new ServiceUnavailableException('CRON_SECRET is not set');
    if (!auth || !safeEqual(auth, `Bearer ${secret}`)) throw new UnauthorizedException();
    return this.runner.scheduled();
  }

  // ---------------------------------------------------------------- integrations

  @Can('integration', 'manage') @Get()
  async list(@Tenant() t: TenantDb, @Query('kind') kind?: string, @Query('status') status?: string) {
    const list = await listIntegrations(t, { kind: (kind || undefined) as IntegrationKind | undefined, status: (status || undefined) as IntegrationStatus | undefined });
    return list.map((x) => ({ ...x, config: presentConfig(x.config as Record<string, unknown>) }));
  }

  /** Creates a draft. For outgoing webhooks a signing secret is made and shown once in the reply. */
  @Can('integration', 'manage') @Post()
  async create(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Body() b: SaveBody) {
    if (b?.kind !== 'webhook_out') throw invalid('This kind of integration is not available yet');
    const config = validateWebhookOut((b.config ?? {}) as Partial<WebhookOutConfig>, false, this.runner.http.rules);
    // Deliveries are signed when the server can store the signing secret (it needs the encryption key).
    const signingSecret = this.box ? `whsec_${newSecret(24)}` : null;
    const secrets = this.mergeSecrets({}, { ...(b.secrets ?? {}), signingSecret }, secretKeysFor(config));
    const id = await createIntegration(t, c.userId, { kind: 'webhook_out', name: b.name, description: b.description ?? null, config: config as unknown as Record<string, unknown>, ...this.seal(secrets) });
    return { id, signingSecret };
  }

  @Can('integration', 'manage') @Get(':id')
  async get(@Tenant() t: TenantDb, @Param('id') id: string) {
    const x = publicIntegration(await loadIntegration(t, id));
    return { ...x, config: presentConfig(x.config as Record<string, unknown>) };
  }

  @Can('integration', 'manage') @Patch(':id') @HttpCode(204)
  async update(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string, @Body() b: SaveBody) {
    const integ = await loadIntegration(t, id);
    const config = b?.config !== undefined ? validateWebhookOut(b.config as Partial<WebhookOutConfig>, integ.status === 'active', this.runner.http.rules) : (integ.config as unknown as WebhookOutConfig);
    const touchSecrets = b?.secrets !== undefined || b?.config !== undefined;
    const secrets = touchSecrets ? this.mergeSecrets(this.open(integ), b?.secrets ?? {}, secretKeysFor(config)) : null;
    await updateIntegration(t, c.userId, id, {
      name: b?.name, description: b?.description,
      ...(b?.config !== undefined ? { config: config as unknown as Record<string, unknown> } : {}),
      ...(secrets ? this.seal(secrets) : {}),
    });
  }

  /** A new signing secret, shown once. The old one stops working at once. */
  @Can('integration', 'manage') @Post(':id/signing-secret') @HttpCode(200)
  async rotateSigning(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string) {
    const integ = await loadIntegration(t, id);
    const signingSecret = `whsec_${newSecret(24)}`;
    const secrets = { ...this.open(integ), signingSecret };
    await updateIntegration(t, c.userId, id, { ...this.seal(secrets), secretsRotated: true });
    return { signingSecret };
  }

  @Can('integration', 'manage') @Post(':id/duplicate')
  async duplicate(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string) {
    const integ = await loadIntegration(t, id);
    const signingSecret = `whsec_${newSecret(24)}`;
    const secrets = { ...this.open(integ), signingSecret };
    const copy = await createIntegration(t, c.userId, { kind: integ.kind, name: `Copy of ${integ.name}`.slice(0, 200), description: integ.description, config: integ.config, ...this.seal(secrets) });
    return { id: copy, signingSecret };
  }

  /** Activate, pause or back to draft. Activation checks that the webhook is complete. */
  @Can('integration', 'manage') @Post(':id/status') @HttpCode(204)
  async status(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string, @Body() b: { status: IntegrationStatus }) {
    if (b?.status === 'active') {
      const integ = await loadIntegration(t, id);
      if (integ.kind === 'webhook_out') validateWebhookOut(integ.config as Partial<WebhookOutConfig>, true, this.runner.http.rules);
      this.open(integ);
    }
    await setIntegrationStatus(t, c.userId, id, b?.status);
  }

  /**
   * Test: sends one real request now, with a recent record (or labelled test data), and reports exactly what the
   * other system answered. Success is shown only if its answer matches the success codes.
   */
  @Can('integration', 'manage') @Post(':id/test') @HttpCode(200)
  async test(@Tenant() t: TenantDb, @Param('id') id: string, @Body() b: { event?: string }) {
    const integ = await loadIntegration(t, id);
    const cfg = validateWebhookOut(integ.config as Partial<WebhookOutConfig>, true, this.runner.http.rules);
    const eventType = b?.event && cfg.events.includes(b.event) ? b.event : cfg.events[0];
    const s = await sampleEvent(t, eventType);
    const ctx = { ...(await eventContext(t, s.event)), integration: { id: integ.id, name: integ.name } };
    let outcome;
    try {
      const req = await buildRequest(integ, cfg, this.open(integ), ctx, this.runner.http, { eventId: `test-${Date.now()}`, eventType, test: true });
      outcome = await deliver(this.runner.http, cfg, req);
    } catch (e) {
      outcome = { ok: false, retryable: false, status: null, error: explainFailure(e), durationMs: 0, request: null, response: null };
    }
    const executionId = await logExecution(t, {
      integrationId: integ.id, direction: 'out', eventType, isTest: true, method: cfg.method, url: outcome.request?.url ?? null,
      request: outcome.request ? { headers: outcome.request.headers, body: outcome.request.body } : null, responseStatus: outcome.status,
      response: outcome.response as Record<string, unknown> | null, durationMs: outcome.durationMs, status: outcome.ok ? 'success' : 'failed', error: outcome.error,
    });
    return { ...outcome, executionId, eventType, isTestData: s.isTestData };
  }

  @Can('integration', 'manage') @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string) { await deleteIntegration(t, c.userId, id); }

  // ---------------------------------------------------------------- secrets

  private open(integ: IntegrationRow): Secrets {
    try { return openSecrets(this.box, integ); } catch (e) { throw invalid((e as Error).message); }
  }

  private mergeSecrets(current: Secrets, patch: Record<string, string | null>, allowed: string[]): Secrets {
    const out: Secrets = {};
    for (const k of allowed) {
      const p = patch[k];
      if (p === undefined) { if (current[k]) out[k] = current[k]; }
      else if (p !== null && p !== '') {
        if (typeof p !== 'string' || p.length > 4000) throw invalid('A secret value is too long');
        out[k] = p;
      }
    }
    return out;
  }

  private seal(secrets: Secrets) {
    const any = Object.values(secrets).some(Boolean);
    if (any && !this.box) throw invalid('Secrets cannot be saved yet: the server has no INTEGRATIONS_ENCRYPTION_KEY (see docs/integrations.md)');
    return { secretsSealed: any ? this.box!.seal(secrets) : null, secretHints: hints(secrets) };
  }
}

/** After any request that may have changed data, start a background pass once the reply is sent. */
@Injectable()
export class IntegrationKickInterceptor implements NestInterceptor {
  constructor(private readonly runner: IntegrationRunner) {}
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<{ method?: string; url?: string }>();
    const writes = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
    return next.handle().pipe(finalize(() => { if (writes) this.runner.kick(); }));
  }
}
