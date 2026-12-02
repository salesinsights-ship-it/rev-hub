import { Body, CallHandler, Controller, Delete, ExecutionContext, Get, Headers, HttpCode, Inject, Injectable, NestInterceptor, Param, Post, Query, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { finalize, type Observable } from 'rxjs';
import {
  deleteIntegration, eventCatalogue, eventFields, getExecution, invalid, listExecutions, listIntegrations, loadIntegration, publicIntegration,
  retryJobNow, setIntegrationStatus, type ExecutionStatus, type IntegrationKind, type IntegrationStatus, type TenantDb,
} from '@crm/db';
import { Can, Ctx, Public, Tenant } from '../session.guard';
import type { RequestContext } from '../tokens';
import { IntegrationRunner, SECRET_BOX } from './runner';
import { safeEqual, type SecretBox } from './secrets';

const date = (s?: string) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s) : undefined);

/** Settings > Custom integrations. Admins only (the 'integration' permission; Super Admin and Org Admin have it). */
@Controller('integrations')
export class IntegrationsController {
  constructor(private readonly runner: IntegrationRunner, @Inject(SECRET_BOX) private readonly secrets: SecretBox | null) {}

  /** Whether the server is ready: secrets can only be saved once the encryption key is set. */
  @Can('integration', 'manage') @Get('setup')
  setup() {
    return { encryption: !!this.secrets, scheduler: !!process.env.CRON_SECRET };
  }

  /** Events the CRM can really detect, each with the fields it carries. */
  @Can('integration', 'manage') @Get('events')
  async events(@Tenant() t: TenantDb) {
    const out = [];
    for (const e of eventCatalogue()) out.push({ ...e, fields: await eventFields(t, e.type) });
    return out;
  }

  @Can('integration', 'manage') @Get('executions')
  executions(@Tenant() t: TenantDb, @Query() q: Record<string, string>) {
    return listExecutions(t, {
      integrationId: q.integrationId || undefined, status: (q.status || undefined) as ExecutionStatus | undefined,
      from: date(q.from), to: date(q.to), before: date(q.before), search: q.q || undefined, limit: Number(q.limit) || undefined,
    });
  }

  @Can('integration', 'manage') @Get('executions/:id')
  execution(@Tenant() t: TenantDb, @Param('id') id: string) { return getExecution(t, id); }

  /** Retry now: puts a failed or abandoned delivery back in the queue and starts a pass. */
  @Can('integration', 'manage') @Post('jobs/:id/retry') @HttpCode(202)
  async retry(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string) {
    if (!/^\d+$/.test(id)) throw invalid('Unknown job');
    await retryJobNow(t, c.userId, Number(id));
    return { queued: true };
  }

  /**
   * Called every minute by Vercel Cron (and by nothing else): runs retries and housekeeping.
   * Vercel sends "Authorization: Bearer <CRON_SECRET>"; without CRON_SECRET set the route stays closed.
   */
  @Public() @Get('cron')
  async cron(@Headers('authorization') auth?: string) {
    const secret = process.env.CRON_SECRET;
    if (!secret) throw new ServiceUnavailableException('CRON_SECRET is not set');
    if (!auth || !safeEqual(auth, `Bearer ${secret}`)) throw new UnauthorizedException();
    return this.runner.scheduled();
  }

  @Can('integration', 'manage') @Get()
  list(@Tenant() t: TenantDb, @Query('kind') kind?: string, @Query('status') status?: string) {
    return listIntegrations(t, { kind: (kind || undefined) as IntegrationKind | undefined, status: (status || undefined) as IntegrationStatus | undefined });
  }

  @Can('integration', 'manage') @Get(':id')
  async get(@Tenant() t: TenantDb, @Param('id') id: string) { return publicIntegration(await loadIntegration(t, id)); }

  @Can('integration', 'manage') @Post(':id/status') @HttpCode(204)
  async status(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string, @Body() b: { status: IntegrationStatus }) {
    await setIntegrationStatus(t, c.userId, id, b?.status);
  }

  @Can('integration', 'manage') @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string) { await deleteIntegration(t, c.userId, id); }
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
