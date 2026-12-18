import { Body, CallHandler, Controller, Delete, ExecutionContext, Get, Headers, HttpCode, Inject, Injectable, NestInterceptor, Param, Patch, Post, Query, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { finalize, type Observable } from 'rxjs';
import { eq } from 'drizzle-orm';
import {
  clean, objectDef, schema, updateExecution, createIntegration, deleteIntegration, enqueueJob, eventCatalogue, eventContext, eventFields, getExecution, getJob, invalid, listExecutions,
  detectFields, listIntegrations, loadIntegration, logExecution, publicIntegration, render, retryJobNow, sampleEvent, setIntegrationStatus, updateIntegration,
  writeAudit, type ExecutionStatus, type IntegrationKind, type IntegrationRow, type IntegrationStatus, type TenantDb,
} from '@crm/db';
import { Can, Ctx, Public, Tenant } from '../session.guard';
import type { RequestContext } from '../tokens';
import { IntegrationRunner, SECRET_BOX } from './runner';
import { EmailService } from '../email/email.service';
import { explainFailure } from './safe-http';
import { hints, newSecret, safeEqual, type SecretBox, type Secrets } from './secrets';
import {
  RECEIVE, actorFor, contactTargets, findMatch, mapRecord, sampleOf, validateWebhookIn, type ReceivePayload, type WebhookInConfig,
} from './webhook-in';
import { API_CALL, apiSecretKeys, callApi, validateApiConnection, type ApiConnectionConfig, type ApiRequest } from './api-connection';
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
  constructor(private readonly runner: IntegrationRunner, @Inject(SECRET_BOX) private readonly box: SecretBox | null, private readonly email: EmailService) {}

  // ---------------------------------------------------------------- reference data

  /** Whether the server is ready: secrets can only be saved once the encryption key is set. */
  @Can('integration', 'manage') @Get('setup')
  setup() {
    return { encryption: !!this.box, scheduler: !!process.env.CRON_SECRET, kinds: ['webhook_out', 'webhook_in', 'api'] };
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

  /** Contact fields an incoming webhook can fill (built-in and this org's custom fields). */
  @Can('integration', 'manage') @Get('inbound/fields')
  inboundFields(@Tenant() t: TenantDb) { return contactTargets(t); }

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
    if (!job || (job.kind !== DELIVER && job.kind !== RECEIVE)) throw invalid('This execution cannot be replayed (tests, refused requests and old history cannot)');
    const integ = await loadIntegration(t, exe.integrationId);
    if (integ.status !== 'active') throw invalid('Activate the integration before replaying');
    let payload = job.payload;
    if (job.kind === RECEIVE) {
      // A received request is processed again with the current mapping, as a new entry in the history.
      const executionId = await logExecution(t, {
        integrationId: integ.id, direction: 'in', eventType: exe.eventType, method: exe.method, url: exe.url, request: { ...(exe.request ?? {}), replayOf: id },
        responseStatus: null, status: 'pending',
      });
      payload = { ...(job.payload as unknown as ReceivePayload), executionId } as unknown as Record<string, unknown>;
    }
    const jobId = await enqueueJob(t, { integrationId: integ.id, kind: job.kind, payload, maxAttempts: job.maxAttempts, idempotencyKey: `replay:${id}:${Date.now()}` });
    if (job.kind === RECEIVE && jobId) await updateExecution(t, (payload as unknown as ReceivePayload).executionId, { jobId });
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
    const integrations = await this.runner.scheduled().catch(() => {
      console.error({ event: 'cron.integrations.failed' });
      throw new ServiceUnavailableException('Integration processing failed');
    });
    // Bulk emails waiting for the next day's sending allowance go out here, then replies are picked up.
    const email = await this.email.scheduled().catch(() => ({ error: 'Scheduled email processing failed' }));
    const partial = integrations.failed > 0 || 'error' in email || email.mailboxErrors > 0;
    const event = { event: partial ? 'cron.partial' : 'cron.completed', jobs: integrations.jobs, failures: integrations.failed };
    if (partial) console.error(event);
    else console.info(event);
    return { ...integrations, email };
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
    if (b?.kind === 'webhook_in') {
      // The secret that senders sign with (or send as a key) has to be stored, so it needs the encryption key.
      if (!this.box) throw invalid('Incoming webhooks need the server encryption key (INTEGRATIONS_ENCRYPTION_KEY, see docs/integrations.md)');
      const config = validateWebhookIn((b.config ?? {}) as Partial<WebhookInConfig>, false, await contactTargets(t));
      const signingSecret = `whsec_${newSecret(24)}`;
      const id = await createIntegration(t, c.userId, {
        kind: 'webhook_in', name: b.name, description: b.description ?? null, config: config as unknown as Record<string, unknown>, publicKey: newSecret(24), ...this.seal({ signingSecret }),
      });
      return { id, signingSecret };
    }
    if (b?.kind === 'api') {
      const config = validateApiConnection((b.config ?? {}) as Partial<ApiConnectionConfig>, false, this.runner.http.rules);
      for (const r of config.requests) r.lastTest = null;
      const secrets = this.mergeSecrets({}, b.secrets ?? {}, apiSecretKeys(config));
      const id = await createIntegration(t, c.userId, { kind: 'api', name: b.name, description: b.description ?? null, config: config as unknown as Record<string, unknown>, ...this.seal(secrets) });
      return { id, signingSecret: null };
    }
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
    if (integ.kind === 'webhook_in') {
      // Only the configuration changes here; the secret changes through "New signing secret".
      const config = b?.config !== undefined ? validateWebhookIn(b.config as Partial<WebhookInConfig>, integ.status === 'active', await contactTargets(t)) : undefined;
      if (config) await this.checkOwner(t, config.ownerId);
      await updateIntegration(t, c.userId, id, { name: b?.name, description: b?.description, ...(config ? { config: config as unknown as Record<string, unknown> } : {}) });
      return;
    }
    if (integ.kind === 'api') {
      const old = integ.config as unknown as ApiConnectionConfig;
      const config = b?.config !== undefined ? validateApiConnection(b.config as Partial<ApiConnectionConfig>, integ.status === 'active', this.runner.http.rules) : old;
      // A request keeps its last test result only while it is unchanged (the browser cannot set it).
      if (b?.config !== undefined) for (const r of config.requests) r.lastTest = sameRequest(r, old.requests?.find((x) => x.id === r.id)) ? old.requests.find((x) => x.id === r.id)!.lastTest ?? null : null;
      const touchSecrets = b?.secrets !== undefined || b?.config !== undefined;
      const secrets = touchSecrets ? this.mergeSecrets(this.open(integ), b?.secrets ?? {}, apiSecretKeys(config)) : null;
      await updateIntegration(t, c.userId, id, {
        name: b?.name, description: b?.description,
        ...(b?.config !== undefined ? { config: config as unknown as Record<string, unknown> } : {}),
        ...(secrets ? this.seal(secrets) : {}),
      });
      return;
    }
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

  /**
   * Incoming webhooks: a new address, for when the old one has leaked. The old address stops working at once
   * (answers 404); the secret, settings and history stay.
   */
  @Can('integration', 'manage') @Post(':id/address') @HttpCode(200)
  async newAddress(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string) {
    const integ = await loadIntegration(t, id);
    if (integ.kind !== 'webhook_in') throw invalid('Only incoming webhooks have an address');
    const publicKey = newSecret(24);
    await updateIntegration(t, c.userId, id, { publicKey });
    return { publicKey };
  }

  @Can('integration', 'manage') @Post(':id/duplicate')
  async duplicate(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string) {
    const integ = await loadIntegration(t, id);
    const signingSecret = `whsec_${newSecret(24)}`;
    const secrets = { ...this.open(integ), signingSecret };
    const copy = await createIntegration(t, c.userId, {
      kind: integ.kind, name: `Copy of ${integ.name}`.slice(0, 200), description: integ.description, config: integ.config, ...this.seal(secrets),
      // A copy of an incoming webhook gets its own address.
      publicKey: integ.kind === 'webhook_in' ? newSecret(24) : null,
    });
    return { id: copy, signingSecret };
  }

  /** Activate, pause or back to draft. Activation checks that the webhook is complete. */
  @Can('integration', 'manage') @Post(':id/status') @HttpCode(204)
  async status(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string, @Body() b: { status: IntegrationStatus }) {
    if (b?.status === 'active') {
      const integ = await loadIntegration(t, id);
      if (integ.kind === 'webhook_out') validateWebhookOut(integ.config as Partial<WebhookOutConfig>, true, this.runner.http.rules);
      if (integ.kind === 'api') validateApiConnection(integ.config as Partial<ApiConnectionConfig>, true, this.runner.http.rules);
      if (integ.kind === 'webhook_in') {
        const cfg = validateWebhookIn(integ.config as Partial<WebhookInConfig>, true, await contactTargets(t));
        await this.checkOwner(t, cfg.ownerId);
        if (!this.open(integ).signingSecret) throw invalid('This webhook has no secret; create a new signing secret first');
      }
      this.open(integ);
    }
    await setIntegrationStatus(t, c.userId, id, b?.status);
  }

  /**
   * Test: sends one real request now, with a recent record (or labelled test data), and reports exactly what the
   * other system answered. Success is shown only if its answer matches the success codes.
   */
  @Can('integration', 'manage') @Post(':id/test') @HttpCode(200)
  async test(@Tenant() t: TenantDb, @Param('id') id: string, @Body() b: { event?: string; executionId?: string; requestId?: string; inputs?: Record<string, unknown> }) {
    const integ = await loadIntegration(t, id);
    if (integ.kind === 'webhook_in') return this.tryMapping(t, integ, b?.executionId);
    if (integ.kind === 'api') return this.testApi(t, integ, b?.requestId, b?.inputs);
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

  /** The most recent request this incoming webhook received (with a readable body), for the mapping screen. */
  @Can('integration', 'manage') @Get(':id/last-request')
  async lastRequest(@Tenant() t: TenantDb, @Param('id') id: string) {
    const integ = await loadIntegration(t, id);
    if (integ.kind !== 'webhook_in') throw invalid('Only incoming webhooks receive requests');
    for (const e of await listExecutions(t, { integrationId: id, limit: 25 })) {
      const s = await sampleOf(t, e.id);
      if (s) return { ...s, fields: detectFields(s.body) };
    }
    return null;
  }

  @Can('integration', 'manage') @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string) { await deleteIntegration(t, c.userId, id); }

  /**
   * Incoming webhooks: a dry run of the saved mapping on a received request. Shows the contact fields it would set, the
   * first value the CRM would refuse, and whether an existing contact matches. Nothing is written.
   */
  private async tryMapping(t: TenantDb, integ: IntegrationRow, executionId?: string) {
    const cfg = validateWebhookIn(integ.config as Partial<WebhookInConfig>, false, await contactTargets(t));
    let sample = executionId ? await sampleOf(t, executionId) : null;
    if (!sample) for (const e of await listExecutions(t, { integrationId: integ.id, limit: 25 })) { sample = await sampleOf(t, e.id); if (sample) break; }
    if (!sample) throw invalid('No request has been received yet. Send one to the address first.');
    const { input, record } = mapRecord(cfg, sample.body);
    let problem: string | null = null;
    try {
      await clean(t, objectDef('contact'), input);
      if (!input.email && !input.firstName && !input.lastName) problem = 'No email or name: a contact needs one of them';
    } catch (e) { problem = (e as Error).message; }
    let match: { id: string; title: string; by: string } | null = null;
    let matchProblem: string | null = null;
    if (cfg.onMatch !== 'create') { try { match = await findMatch(t, await actorFor(t, integ), input); } catch (e) { matchProblem = (e as Error).message; } }
    const action = problem || matchProblem ? 'fail' : !match ? 'create' : cfg.onMatch === 'skip' ? 'skip' : cfg.onMatch === 'update' ? 'update' : 'fill';
    return { executionId: sample.executionId, receivedAt: sample.receivedAt, recordFound: record !== undefined, input, problem: problem ?? matchProblem, match, action };
  }

  /**
   * API connections: sends one saved request for real with the values given for its inputs, and shows exactly what
   * was sent (secrets masked) and what came back. The result is kept in the history as a test.
   */
  private async testApi(t: TenantDb, integ: IntegrationRow, requestId?: string, inputs?: Record<string, unknown>) {
    const cfg = validateApiConnection(integ.config as Partial<ApiConnectionConfig>, false, this.runner.http.rules);
    if (!cfg.baseUrl) throw invalid('Enter the base address first');
    const req = cfg.requests.find((r) => r.id === requestId);
    if (!req) throw invalid('Save the request before testing it');
    const out = await callApi(integ, cfg, req, this.open(integ), this.runner.http, { inputs: inputs && typeof inputs === 'object' ? inputs : {} });
    const executionId = await logExecution(t, {
      integrationId: integ.id, direction: 'out', eventType: API_CALL, isTest: true, method: req.method, url: out.request?.url ?? null,
      request: out.request ? { headers: out.request.headers, body: out.request.body, requestName: req.name } : { requestName: req.name },
      responseStatus: out.status, response: out.response ? { ...out.response, pages: out.pages, records: out.records.length } : null,
      durationMs: out.durationMs, status: out.ok ? 'success' : 'failed', error: out.error,
    });
    // Remember the outcome on the request itself (shown in the list of requests).
    const stored = integ.config as unknown as ApiConnectionConfig;
    const requests = (stored.requests ?? []).map((r) => (r.id === req.id ? { ...r, lastTest: { ok: out.ok, status: out.status, at: new Date().toISOString() } } : r));
    await t.update(schema.customIntegrations, { config: { ...stored, requests } }, eq(schema.customIntegrations.id, integ.id));
    return { ...out, executionId };
  }

  /** The owner chosen for new contacts must be an active user of this org. */
  private async checkOwner(t: TenantDb, ownerId: string | null) {
    if (!ownerId) return;
    const [u] = await t.select(schema.users, eq(schema.users.id, ownerId)).limit(1);
    if (!u || u.status === 'deactivated') throw invalid('Choose an active user as the owner of new contacts');
  }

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

/** Two versions of a saved request are the same when everything but the last test result matches. */
function sameRequest(a: ApiRequest, b: ApiRequest | undefined) {
  if (!b) return false;
  const strip = ({ lastTest: _l, ...rest }: ApiRequest) => rest;
  try { return JSON.stringify(strip(a)) === JSON.stringify(strip(validateApiConnection({ requests: [b] }).requests[0])); } catch { return false; }
}

/** After any request that may have changed data, start a background pass once the reply is sent. */
@Injectable()
export class IntegrationKickInterceptor implements NestInterceptor {
  constructor(private readonly runner: IntegrationRunner, private readonly email: EmailService) {}
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<{ method?: string; url?: string }>();
    const writes = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
    // Unsubscribe clicks come from outside and must not start work on someone else's behalf.
    const outside = (req.url ?? '').includes('/email/unsubscribe');
    return next.handle().pipe(finalize(() => { if (writes && !outside) { this.runner.kick(); this.email.kick(); } }));
  }
}
