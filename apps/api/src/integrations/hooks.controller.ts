// The public address other systems send to: POST /api/hooks/in/<key>. No sign-in; every request must carry the
// integration's signature or key. The reply is quick (202): the contact is made in the background.
import { All, Controller, HttpException, Inject, Param, Req, Res } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import express, { type Request, type Response } from 'express';
import { TenantDb, enqueueJob, findByPublicKey, logExecution, updateExecution, type Db } from '@crm/db';
import { Public } from '../session.guard';
import { DB } from '../tokens';
import { IntegrationRunner, SECRET_BOX } from './runner';
import type { SecretBox } from './secrets';
import {
  MAX_BODY_BYTES, RECEIVE, eventIdOf, keptBody, maskKey, openSigning, parseBody, shownHeaders, verifyRequest, type ReceivePayload, type WebhookInConfig,
} from './webhook-in';

export const HOOKS_PATH = '/api/hooks/in';

/** The receiving address needs the exact bytes that were sent (to check signatures), so it gets its own parser. */
export function installHooksParser(app: INestApplication) {
  app.use(HOOKS_PATH, express.raw({ type: () => true, limit: MAX_BODY_BYTES }));
}

/** Per integration, per running copy of the API: enough for real senders, stops one sender flooding the queue. */
const PER_MINUTE = 120;
const recent = new Map<string, number[]>();
function overLimit(id: string, now = Date.now()) {
  const list = (recent.get(id) ?? []).filter((t) => now - t < 60_000);
  list.push(now);
  recent.set(id, list);
  if (recent.size > 5000) recent.clear();
  return list.length > PER_MINUTE;
}

const fail = (status: number, error: string) => new HttpException({ error }, status);

@Controller('hooks/in')
export class HooksController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(SECRET_BOX) private readonly box: SecretBox | null, private readonly runner: IntegrationRunner) {}

  @Public() @All(':key')
  async receive(@Param('key') key: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) throw fail(404, 'Unknown webhook address');
    const integ = await findByPublicKey(this.db, key);
    if (!integ) throw fail(404, 'Unknown webhook address');
    if (integ.status === 'paused') { res.setHeader('Retry-After', '3600'); throw fail(503, 'This webhook is paused in the CRM'); }
    const expected = (integ.config as { method?: string }).method ?? 'POST';
    if (req.method !== expected) { res.setHeader('Allow', expected); throw fail(405, `This webhook expects ${expected} requests`); }
    if (overLimit(integ.id)) { res.setHeader('Retry-After', '60'); throw fail(429, 'Too many requests; try again in a minute'); }
    const t = new TenantDb(this.db, integ.orgId);
    const cfg = integ.config as unknown as WebhookInConfig;
    const listening = integ.status === 'draft';
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const secret = openSigning(this.box, integ);
    const headers = shownHeaders(req.headers, secret);
    const base = { integrationId: integ.id, direction: 'in' as const, eventType: 'webhook.received', isTest: listening, method: req.method, url: maskKey(key) };

    const check = verifyRequest(cfg, secret, req.headers, raw);
    if (!check.ok) {
      // Kept without the body: it did not come from the real sender as far as the CRM can tell.
      await logExecution(t, { ...base, request: { headers }, responseStatus: check.status, status: 'failed', error: `Refused: ${check.error}` });
      throw fail(check.status, check.error);
    }
    const contentType = req.headers['content-type'] ?? null;
    const request = { headers, contentType, body: keptBody(raw) };
    const parsed = parseBody(raw, contentType ?? undefined, cfg.contentType ?? 'any');
    if (!parsed.ok) {
      await logExecution(t, { ...base, request, responseStatus: parsed.status, status: 'failed', error: `Refused: ${parsed.error}` });
      throw fail(parsed.status, parsed.error);
    }
    if (listening) {
      const id = await logExecution(t, { ...base, request, responseStatus: 200, status: 'success', response: { summary: 'Recorded while the integration is a draft. Nothing was saved to the CRM.' } });
      res.status(200);
      return { received: true, test: true, id, message: 'Received. This webhook is still a draft in the CRM, so nothing was saved.' };
    }
    const ev = eventIdOf(cfg, req.headers, parsed.value, raw);
    const id = await logExecution(t, { ...base, request: { ...request, eventId: ev.id, eventIdFrom: ev.from }, responseStatus: 202, status: 'pending' });
    const payload: ReceivePayload = { executionId: id, body: raw.toString('utf8'), contentType, eventId: ev.id };
    const jobId = await enqueueJob(t, { integrationId: integ.id, kind: RECEIVE, payload: payload as unknown as Record<string, unknown>, maxAttempts: 5, idempotencyKey: `in:${integ.id}:${ev.id}`.slice(0, 200) });
    if (jobId === null) {
      await updateExecution(t, id, { status: 'success', responseStatus: 200, response: { duplicate: true, summary: 'Already received (same event id); not processed again.' } });
      res.status(200);
      return { received: true, duplicate: true, id };
    }
    await updateExecution(t, id, { jobId });
    this.runner.kick();
    res.status(202);
    return { received: true, id };
  }
}
