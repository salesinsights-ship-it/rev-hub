import { ownerInScope, scopeFor, type Actor } from './access';
// Automatic, forward-only Contact lifecycle stage synchronization (Phase 3).
// Never invents stages, never downgrades existing stages, skips disqualified or 'Other' contacts,
// records property_history (changeSource = 'workflow') and audit_log, and guards against loops.
import { and, eq, isNull, type SQL } from 'drizzle-orm';
import { associations, contacts, leads, propertyHistory } from './schema';
import type { TenantDb } from './tenant';
import { writeAudit } from './users';
import { eventsForChange, recordEvents } from './integrations/events';

export type AutoLifecycleTarget = 'Lead' | 'Sales qualified' | 'Opportunity' | 'Customer';

export const LIFECYCLE_RANK: Record<string, number> = {
  Subscriber: 1,
  Lead: 2,
  'Marketing qualified': 3,
  'Sales qualified': 4,
  Opportunity: 5,
  Customer: 6,
};

export function isDisqualifiedContact(c: { leadStatus?: string | null; disqualifiedAt?: Date | string | null }): boolean {
  return String(c.leadStatus ?? '').trim().toLowerCase() === 'disqualified' || Boolean(c.disqualifiedAt);
}

/**
 * Advances a contact's lifecycle stage forward if eligible.
 * Must be called inside an active transaction (`tx`). Returns the new stage if changed, or null if skipped.
 */
export async function advanceContactLifecycle(
  tx: TenantDb,
  opts: { contactId: string; targetStage: AutoLifecycleTarget; reason: string; actorId?: string | null },
): Promise<AutoLifecycleTarget | null> {
  const [before] = await tx
    .select(contacts, and(eq(contacts.id, opts.contactId), isNull(contacts.deletedAt)) as SQL)
    .for('update')
    .limit(1);
  if (!before) return null;
  if (isDisqualifiedContact(before)) return null;
  if (before.lifecycleStage === 'Other') return null;

  const currentRank = before.lifecycleStage ? (LIFECYCLE_RANK[before.lifecycleStage] ?? 0) : 0;
  const targetRank = LIFECYCLE_RANK[opts.targetStage] ?? 0;
  if (currentRank >= targetRank) return null;

  const now = new Date();
  await tx.update(
    contacts,
    { lifecycleStage: opts.targetStage, updatedAt: now, updatedBy: opts.actorId ?? before.updatedBy ?? null },
    eq(contacts.id, before.id),
  );

  await tx.insert(propertyHistory, {
    objectType: 'contact',
    recordId: before.id,
    propertyKey: 'lifecycleStage',
    oldValue: before.lifecycleStage ?? null,
    newValue: opts.targetStage,
    changedBy: opts.actorId ?? null,
    changeSource: 'workflow',
    changedAt: now,
  });

  await writeAudit(tx, {
    actorType: 'system',
    actorId: opts.actorId ?? undefined,
    action: 'lifecycle.auto_update',
    objectType: 'contact',
    recordId: before.id,
    details: { from: before.lifecycleStage ?? null, to: opts.targetStage, reason: opts.reason },
  });

  const after = { ...before, lifecycleStage: opts.targetStage, updatedAt: now };
  await recordEvents(tx, eventsForChange('contact', 'updated', before, after, 'workflow', opts.actorId ?? null));
  return opts.targetStage;
}

/** Syncs the contact linked to a lead when the lead is created or changes status. */
export async function syncLeadContactLifecycle(
  tx: TenantDb,
  opts: { contactId?: string | null; leadStatus: string; reason: string; actorId?: string | null },
): Promise<AutoLifecycleTarget | null> {
  if (!opts.contactId || opts.leadStatus === 'disqualified') return null;
  const targetStage: AutoLifecycleTarget =
    opts.leadStatus === 'connected' || opts.leadStatus === 'qualified' ? 'Sales qualified' : 'Lead';
  return advanceContactLifecycle(tx, { contactId: opts.contactId, targetStage, reason: opts.reason, actorId: opts.actorId });
}

/** Syncs all contacts linked to a deal when a deal is created, linked, or moves stage. */
export async function syncDealContactsLifecycle(
  tx: TenantDb,
  opts: { dealId: string; stageState: 'open' | 'won' | 'lost'; reason: string; actorId?: string | null },
): Promise<string[]> {
  if (opts.stageState === 'lost') return [];
  const targetStage: AutoLifecycleTarget = opts.stageState === 'won' ? 'Customer' : 'Opportunity';
  const [dealLinks, convertedLeads] = await Promise.all([
    tx.select(associations, and(eq(associations.fromType, 'deal'), eq(associations.fromId, opts.dealId), eq(associations.toType, 'contact'), isNull(associations.deletedAt)) as SQL),
    tx.select(leads, and(eq(leads.convertedDealId, opts.dealId), isNull(leads.deletedAt)) as SQL),
  ]);
  const contactIds = new Set<string>([
    ...dealLinks.map((l) => l.toId),
    ...convertedLeads.map((l) => l.contactId).filter((v): v is string => !!v),
  ]);
  const updated: string[] = [];
  for (const contactId of contactIds) {
    const res = await advanceContactLifecycle(tx, { contactId, targetStage, reason: opts.reason, actorId: opts.actorId });
    if (res) updated.push(contactId);
  }
  return updated;
}

export async function advanceDisposition(
  tx: TenantDb,
  opts: { contactId: string; targetStage: 'Verified' | 'Qualified'; channel?: 'email' | 'whatsapp' | 'linkedin'; value?: string; actor?: Actor; reason: string; actorId?: string | null },
): Promise<string | null> {
  const [before] = await tx
    .select(contacts, and(eq(contacts.id, opts.contactId), isNull(contacts.deletedAt)) as SQL)
    .for('update')
    .limit(1);
  if (!before) return null;
  if (isDisqualifiedContact(before)) return null;
  if (before.lifecycleStage === 'Other') return null;

  if (opts.actor) {
    const scope = await scopeFor(tx, opts.actor, 'contact', 'edit');
    if (scope === 'none' || !(await ownerInScope(tx, opts.actor, scope, before.ownerId))) return null;
  }
  const status = (before.leadStatus ?? '').trim().toLowerCase();
  const allowed = opts.targetStage === 'Verified' ? ['', 'new']
    : ['', 'new', 'verified', 'open', 'attempting', 'in progress', 'connected', 'interested', 'call back later'];
  if (!allowed.includes(status) || ['Opportunity', 'Customer'].includes(before.lifecycleStage ?? '')) return null;
  if (opts.channel) {
    const current = opts.channel === 'email' ? before.email : opts.channel === 'linkedin' ? before.linkedinUrl : before.mobile || before.phone;
    if (!current || (opts.value !== undefined && current !== opts.value)) return null;
    if (opts.channel === 'whatsapp' && before.whatsappConsent === 'opted_out') return null;
  }

  const now = new Date();
  await tx.update(
    contacts,
    { leadStatus: opts.targetStage, updatedAt: now, updatedBy: opts.actorId ?? before.updatedBy ?? null },
    eq(contacts.id, before.id),
  );

  await tx.insert(propertyHistory, {
    objectType: 'contact',
    recordId: before.id,
    propertyKey: 'leadStatus',
    oldValue: before.leadStatus ?? null,
    newValue: opts.targetStage,
    changedBy: opts.actorId ?? null,
    changeSource: 'workflow',
    changedAt: now,
  });

  await writeAudit(tx, {
    actorType: 'system',
    actorId: opts.actorId ?? undefined,
    action: 'disposition.auto_update',
    objectType: 'contact',
    recordId: before.id,
    details: { from: before.leadStatus ?? null, to: opts.targetStage, reason: opts.reason },
  });

  const after = { ...before, leadStatus: opts.targetStage, updatedAt: now };
  await recordEvents(tx, eventsForChange('contact', 'updated', before, after, 'workflow', opts.actorId ?? null));
  if (opts.targetStage === 'Qualified') {
    await advanceContactLifecycle(tx, { contactId: before.id, reason: opts.reason, targetStage: 'Sales qualified' });
  }
  return opts.targetStage;
}
