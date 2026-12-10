// Engagement Journey Synchronization & Approved Automation (Phase 6).
// Runs idempotently on outbox_events via IntegrationRunner, records every evaluation in automation_executions,
// respects disqualification / consent / suppression rules, and avoids loops by ignoring workflow-sourced events.
import { and, desc, eq, inArray, isNull, type SQL } from 'drizzle-orm';
import { forbidden, type Actor } from './access';
import type { Db } from './client';
import { newId } from './ids';
import { isDisqualifiedContact, syncLeadContactLifecycle } from './lifecycle';
import { eventsForChange, recordEvents, type StoredEvent } from './integrations/events';
import { automationExecutions, contacts, leads, propertyHistory } from './schema';
import { TenantDb } from './tenant';
import { writeAudit } from './users';

async function recordExecution(
  tx: TenantDb,
  opts: {
    idempotencyKey: string;
    eventId: number;
    ruleKey: string;
    objectType: string;
    recordId: string;
    status: 'applied' | 'skipped' | 'failed';
    details?: Record<string, unknown>;
    error?: string | null;
  },
): Promise<boolean> {
  const inserted = await tx
    .insert(automationExecutions, {
      id: newId(),
      idempotencyKey: opts.idempotencyKey,
      eventId: opts.eventId,
      ruleKey: opts.ruleKey,
      objectType: opts.objectType,
      recordId: opts.recordId,
      status: opts.status,
      details: opts.details ?? null,
      error: opts.error ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: automationExecutions.id });
  return (inserted as unknown[]).length > 0;
}

async function advanceLeadStatusInTx(
  tx: TenantDb,
  opts: { lead: typeof leads.$inferSelect; nextStatus: 'attempting' | 'connected'; reason: string; eventId: number; ruleKey: string },
) {
  const { lead, nextStatus, reason, eventId, ruleKey } = opts;
  const idem = `${ruleKey}:event:${eventId}:lead:${lead.id}`;
  const now = new Date();
  const claimed = await recordExecution(tx, {
    idempotencyKey: idem,
    eventId,
    ruleKey,
    objectType: 'lead',
    recordId: lead.id,
    status: 'applied',
    details: { from: lead.status, to: nextStatus, reason },
  });
  if (!claimed) return false;

  await tx.update(leads, { status: nextStatus, updatedAt: now }, eq(leads.id, lead.id));
  await tx.insert(propertyHistory, {
    objectType: 'lead',
    recordId: lead.id,
    propertyKey: 'status',
    oldValue: lead.status,
    newValue: nextStatus,
    changedBy: null,
    changeSource: 'workflow',
    changedAt: now,
  });
  await writeAudit(tx, {
    actorType: 'system',
    action: 'engagement.auto_sync',
    objectType: 'lead',
    recordId: lead.id,
    details: { ruleKey, from: lead.status, to: nextStatus, reason, eventId },
  });
  const after = { ...lead, status: nextStatus, updatedAt: now };
  await recordEvents(tx, eventsForChange('lead', 'updated', lead, after, 'workflow', null));
  if (lead.contactId) {
    await syncLeadContactLifecycle(tx, { contactId: lead.contactId, leadStatus: nextStatus, reason, actorId: null });
  }
  return true;
}

/**
 * Processes engagement events inside the outbox transaction (`takeEvents`).
 * Only reacts to `activity.logged` and `email.replied` events (never loops on `workflow` source).
 */
export async function matchEngagementEvents(events: StoredEvent[], db: Db): Promise<void> {
  for (const ev of events) {
    if (ev.type !== 'activity.logged' && ev.type !== 'email.replied') continue;
    const payload = (ev.payload ?? {}) as Record<string, unknown>;
    if (payload.source === 'workflow') continue;

    const t = new TenantDb(db, ev.orgId);

    if (ev.type === 'activity.logged') {
      const activityType = String(payload.activityType ?? '');
      const outcome = String(payload.outcome ?? '');
      if (activityType !== 'call' && activityType !== 'email') continue;

      const targetStatus: 'attempting' | 'connected' | null =
        activityType === 'call' && outcome === 'connected' ? 'connected' : 'attempting';

      if (ev.objectType === 'lead' && ev.recordId) {
        const [lead] = await t.select(leads, and(eq(leads.id, ev.recordId), isNull(leads.deletedAt)) as SQL).limit(1);
        if (!lead) continue;
        if (lead.status === 'disqualified' || lead.status === 'qualified' || lead.convertedDealId) {
          await recordExecution(t, {
            idempotencyKey: `lead_engagement_sync:event:${ev.id}:lead:${lead.id}`,
            eventId: ev.id,
            ruleKey: 'lead_engagement_sync',
            objectType: 'lead',
            recordId: lead.id,
            status: 'skipped',
            details: { reason: `Lead status is ${lead.status}` },
          });
          continue;
        }
        if (lead.contactId) {
          const [c] = await t.select(contacts, and(eq(contacts.id, lead.contactId), isNull(contacts.deletedAt)) as SQL).limit(1);
          if (c && isDisqualifiedContact(c)) {
            await recordExecution(t, {
              idempotencyKey: `lead_engagement_sync:event:${ev.id}:lead:${lead.id}`,
              eventId: ev.id,
              ruleKey: 'lead_engagement_sync',
              objectType: 'lead',
              recordId: lead.id,
              status: 'skipped',
              details: { reason: 'Linked contact is disqualified' },
            });
            continue;
          }
        }
        const shouldAdvance =
          (targetStatus === 'connected' && (lead.status === 'new' || lead.status === 'attempting')) ||
          (targetStatus === 'attempting' && lead.status === 'new');
        if (shouldAdvance) {
          await advanceLeadStatusInTx(t, {
            lead,
            nextStatus: targetStatus,
            reason: `activity.${activityType}${outcome ? `:${outcome}` : ''}`,
            eventId: ev.id,
            ruleKey: 'lead_engagement_sync',
          });
        }
      } else if (ev.objectType === 'contact' && ev.recordId) {
        const [c] = await t.select(contacts, and(eq(contacts.id, ev.recordId), isNull(contacts.deletedAt)) as SQL).limit(1);
        if (!c || isDisqualifiedContact(c)) continue;
        const openLeads = await t.select(leads, and(eq(leads.contactId, c.id), isNull(leads.deletedAt), inArray(leads.status, ['new', 'attempting'])) as SQL);
        for (const lead of openLeads) {
          const shouldAdvance =
            (targetStatus === 'connected' && (lead.status === 'new' || lead.status === 'attempting')) ||
            (targetStatus === 'attempting' && lead.status === 'new');
          if (shouldAdvance) {
            await advanceLeadStatusInTx(t, {
              lead,
              nextStatus: targetStatus,
              reason: `contact.activity.${activityType}${outcome ? `:${outcome}` : ''}`,
              eventId: ev.id,
              ruleKey: 'contact_lead_engagement_sync',
            });
          }
        }
      }
    }

    if (ev.type === 'email.replied' && ev.objectType === 'contact' && ev.recordId) {
      const [c] = await t.select(contacts, and(eq(contacts.id, ev.recordId), isNull(contacts.deletedAt)) as SQL).limit(1);
      if (!c) continue;
      if (isDisqualifiedContact(c)) {
        await recordExecution(t, {
          idempotencyKey: `email_reply_sync:event:${ev.id}:contact:${c.id}`,
          eventId: ev.id,
          ruleKey: 'email_reply_sync',
          objectType: 'contact',
          recordId: c.id,
          status: 'skipped',
          details: { reason: 'Contact is disqualified' },
        });
        continue;
      }
      const openLeads = await t.select(leads, and(eq(leads.contactId, c.id), isNull(leads.deletedAt), inArray(leads.status, ['new', 'attempting'])) as SQL);
      for (const lead of openLeads) {
        await advanceLeadStatusInTx(t, {
          lead,
          nextStatus: 'connected',
          reason: 'email.replied',
          eventId: ev.id,
          ruleKey: 'email_reply_sync',
        });
      }
    }
  }
}

export async function listAutomationExecutions(t: TenantDb, actor: Actor, opts: { limit?: number; objectType?: string; recordId?: string } = {}) {
  const { scopeFor } = await import('./access');
  if ((await scopeFor(t, actor, 'integration', 'manage')) === 'none') {
    throw forbidden('Only CRM admins can inspect automation executions');
  }
  const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200);
  const conds: (SQL | undefined)[] = [
    opts.objectType ? eq(automationExecutions.objectType, opts.objectType) : undefined,
    opts.recordId ? eq(automationExecutions.recordId, opts.recordId) : undefined,
  ];
  return t
    .select(automationExecutions, conds.filter(Boolean).length ? (and(...conds.filter(Boolean)) as SQL) : undefined)
    .orderBy(desc(automationExecutions.createdAt))
    .limit(limit);
}
