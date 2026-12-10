// Deal line items (Phase 5): multiple products/services per deal with exact subtotal, discount, tax, and total.
// Legacy deals without line items preserve their existing deal.amount and deal.amountInr untouched.
import { and, asc, eq, isNull, type SQL } from 'drizzle-orm';
import { forbidden, invalid, notFound, ownerInScope, scopeFor, type Actor } from './access';
import { newId } from './ids';
import { loadVisible, objectDef } from './records';
import { dealLineItems, deals, products, propertyHistory } from './schema';
import type { TenantDb } from './tenant';
import { writeAudit } from './users';
import { eventsForChange, recordEvents } from './integrations/events';

export type DiscountType = 'none' | 'percent' | 'amount';

export interface DealLineItemInput {
  productId?: string | null;
  description?: string;
  quantity?: number | string;
  unitPrice?: number | string;
  discountType?: DiscountType | string;
  discountValue?: number | string | null;
  taxRate?: number | string | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function calculateLineItem(raw: {
  quantity: number;
  unitPrice: number;
  discountType: DiscountType;
  discountValue: number;
  taxRate: number;
}) {
  const gross = round2(raw.quantity * raw.unitPrice);
  let discount = 0;
  if (raw.discountType === 'percent') {
    discount = round2(gross * (raw.discountValue / 100));
  } else if (raw.discountType === 'amount') {
    if (raw.discountValue > gross) throw invalid('Discount amount cannot exceed the line subtotal');
    discount = round2(raw.discountValue);
  }
  const subtotal = round2(Math.max(0, gross - discount));
  const taxAmount = round2(subtotal * (raw.taxRate / 100));
  const total = round2(subtotal + taxAmount);
  return { subtotal, taxAmount, total };
}

function cleanLineInput(input: DealLineItemInput, creating: boolean) {
  const out: Record<string, unknown> = {};
  if (creating || input.productId !== undefined) {
    out.productId = input.productId ? String(input.productId).trim() : null;
  }
  if (creating || input.description !== undefined) {
    const d = String(input.description ?? '').trim();
    if (!d || d.length > 255) throw invalid('Give the line item a description (1 to 255 characters)');
    out.description = d;
  }
  if (creating || input.quantity !== undefined) {
    const q = Number(input.quantity ?? 1);
    if (!Number.isFinite(q) || q <= 0 || q > 1_000_000) throw invalid('Quantity must be greater than 0');
    out.quantity = round2(q);
  }
  if (creating || input.unitPrice !== undefined) {
    const p = Number(input.unitPrice ?? 0);
    if (!Number.isFinite(p) || p < 0 || p > 1e12) throw invalid('Unit price must be 0 or more');
    out.unitPrice = round2(p);
  }
  if (creating || input.discountType !== undefined) {
    const dt = String(input.discountType ?? 'none') as DiscountType;
    if (!['none', 'percent', 'amount'].includes(dt)) throw invalid('Discount type must be none, percent, or amount');
    out.discountType = dt;
  }
  if (creating || input.discountValue !== undefined) {
    const dv = Number(input.discountValue ?? 0);
    if (!Number.isFinite(dv) || dv < 0) throw invalid('Discount value must be 0 or more');
    out.discountValue = round2(dv);
  }
  if (creating || input.taxRate !== undefined) {
    const tr = Number(input.taxRate ?? 0);
    if (!Number.isFinite(tr) || tr < 0 || tr > 100) throw invalid('Tax rate must be between 0% and 100%');
    out.taxRate = round2(tr);
  }
  return out;
}

async function syncDealAmountFromItems(tx: TenantDb, dealId: string, actorId: string) {
  const items = await tx
    .select(dealLineItems, and(eq(dealLineItems.dealId, dealId), isNull(dealLineItems.deletedAt)) as SQL)
    .orderBy(asc(dealLineItems.position), asc(dealLineItems.createdAt));
  if (items.length === 0) {
    return { synced: false, amount: null as number | null, amountInr: null as number | null };
  }
  const [before] = await tx.select(deals, eq(deals.id, dealId)).limit(1);
  if (!before) return { synced: false, amount: null, amountInr: null };

  const total = round2(items.reduce((acc, x) => acc + Number(x.total || 0), 0));
  const currency = String(before.currency ?? 'INR');
  const rates = ((await tx.org())?.settings?.fxRates ?? {}) as Record<string, number>;
  const amountInr = currency === 'INR' ? total : rates[currency] ? round2(total * rates[currency]) : null;
  const now = new Date();

  if (Number(before.amount ?? -1) !== total || Number(before.amountInr ?? -1) !== (amountInr ?? -1)) {
    await tx.update(deals, { amount: total, amountInr, updatedBy: actorId, updatedAt: now }, eq(deals.id, dealId));
    if (Number(before.amount ?? -1) !== total) {
      await tx.insert(propertyHistory, {
        objectType: 'deal',
        recordId: dealId,
        propertyKey: 'amount',
        oldValue: before.amount ?? null,
        newValue: total,
        changedBy: actorId,
        changeSource: 'system',
        changedAt: now,
      });
    }
    const after = { ...before, amount: total, amountInr, updatedBy: actorId, updatedAt: now };
    await recordEvents(tx, eventsForChange('deal', 'updated', before, after, 'system', actorId));
  }
  return { synced: true, amount: total, amountInr };
}

export async function listDealLineItems(t: TenantDb, actor: Actor, dealId: string) {
  const deal = await loadVisible(t, actor, objectDef('deal'), dealId);
  const [items, prods] = await Promise.all([
    t.select(dealLineItems, and(eq(dealLineItems.dealId, dealId), isNull(dealLineItems.deletedAt)) as SQL)
      .orderBy(asc(dealLineItems.position), asc(dealLineItems.createdAt)),
    t.select(products),
  ]);
  const prodMap = new Map(prods.map((p) => [p.id, p]));
  const rows = items.map((x) => {
    const p = x.productId ? prodMap.get(x.productId) : null;
    return {
      id: x.id,
      dealId: x.dealId,
      productId: x.productId,
      productName: p?.name ?? null,
      productCode: p?.code ?? null,
      description: x.description,
      quantity: Number(x.quantity),
      unitPrice: Number(x.unitPrice),
      discountType: x.discountType as DiscountType,
      discountValue: Number(x.discountValue),
      taxRate: Number(x.taxRate),
      subtotal: Number(x.subtotal),
      taxAmount: Number(x.taxAmount),
      total: Number(x.total),
      position: x.position,
    };
  });
  const subtotal = round2(rows.reduce((a, x) => a + x.subtotal, 0));
  const taxTotal = round2(rows.reduce((a, x) => a + x.taxAmount, 0));
  const total = round2(rows.reduce((a, x) => a + x.total, 0));
  const gross = round2(rows.reduce((a, x) => a + round2(x.quantity * x.unitPrice), 0));
  const discountTotal = round2(Math.max(0, gross - subtotal));
  return {
    currency: String(deal.currency ?? 'INR'),
    items: rows,
    summary: { count: rows.length, gross, discountTotal, subtotal, taxTotal, total },
  };
}

async function requireEditableDeal(t: TenantDb, actor: Actor, dealId: string) {
  const deal = await loadVisible(t, actor, objectDef('deal'), dealId);
  const scope = await scopeFor(t, actor, 'deal', 'edit');
  if (!(await ownerInScope(t, actor, scope, deal.ownerId as string | null))) {
    throw forbidden('You cannot edit this deal');
  }
  return deal;
}

export async function addDealLineItem(t: TenantDb, actor: Actor, dealId: string, input: DealLineItemInput) {
  await requireEditableDeal(t, actor, dealId);
  const data = cleanLineInput(input ?? {}, true);
  if (data.productId) {
    const [p] = await t.select(products, eq(products.id, String(data.productId))).limit(1);
    if (!p) throw invalid('Selected product was not found');
  }
  const dt = (data.discountType ?? 'none') as DiscountType;
  const dv = dt === 'none' ? 0 : Number(data.discountValue ?? 0);
  if (dt === 'percent' && dv > 100) throw invalid('Discount percentage cannot exceed 100%');
  const calc = calculateLineItem({
    quantity: Number(data.quantity),
    unitPrice: Number(data.unitPrice),
    discountType: dt,
    discountValue: dv,
    taxRate: Number(data.taxRate ?? 0),
  });

  const id = newId();
  await t.transaction(async (tx) => {
    const existingCount = await tx.count(dealLineItems, and(eq(dealLineItems.dealId, dealId), isNull(dealLineItems.deletedAt)) as SQL);
    await tx.insert(dealLineItems, {
      id,
      dealId,
      productId: (data.productId as string | null) ?? null,
      description: String(data.description),
      quantity: Number(data.quantity),
      unitPrice: Number(data.unitPrice),
      discountType: dt,
      discountValue: dv,
      taxRate: Number(data.taxRate ?? 0),
      subtotal: calc.subtotal,
      taxAmount: calc.taxAmount,
      total: calc.total,
      position: existingCount + 1,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
    await syncDealAmountFromItems(tx, dealId, actor.userId);
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'deal.line_item.create', objectType: 'deal', recordId: dealId, details: { itemId: id, total: calc.total } });
  });
  return id;
}

export async function updateDealLineItem(t: TenantDb, actor: Actor, dealId: string, itemId: string, input: DealLineItemInput) {
  await requireEditableDeal(t, actor, dealId);
  const [before] = await t
    .select(dealLineItems, and(eq(dealLineItems.id, itemId), eq(dealLineItems.dealId, dealId), isNull(dealLineItems.deletedAt)) as SQL)
    .limit(1);
  if (!before) throw notFound('Line item not found');
  const data = cleanLineInput(input ?? {}, false);
  if ('productId' in data && data.productId) {
    const [p] = await t.select(products, eq(products.id, String(data.productId))).limit(1);
    if (!p) throw invalid('Selected product was not found');
  }
  const dt = (data.discountType ?? before.discountType) as DiscountType;
  const dv = dt === 'none' ? 0 : Number(data.discountValue ?? before.discountValue);
  if (dt === 'percent' && dv > 100) throw invalid('Discount percentage cannot exceed 100%');
  const quantity = Number(data.quantity ?? before.quantity);
  const unitPrice = Number(data.unitPrice ?? before.unitPrice);
  const taxRate = Number(data.taxRate ?? before.taxRate);
  const calc = calculateLineItem({ quantity, unitPrice, discountType: dt, discountValue: dv, taxRate });

  await t.transaction(async (tx) => {
    await tx.update(
      dealLineItems,
      {
        ...data,
        discountType: dt,
        discountValue: dv,
        subtotal: calc.subtotal,
        taxAmount: calc.taxAmount,
        total: calc.total,
        updatedBy: actor.userId,
        updatedAt: new Date(),
      },
      eq(dealLineItems.id, itemId),
    );
    await syncDealAmountFromItems(tx, dealId, actor.userId);
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'deal.line_item.update', objectType: 'deal', recordId: dealId, details: { itemId, total: calc.total } });
  });
}

export async function deleteDealLineItem(t: TenantDb, actor: Actor, dealId: string, itemId: string) {
  await requireEditableDeal(t, actor, dealId);
  const [before] = await t
    .select(dealLineItems, and(eq(dealLineItems.id, itemId), eq(dealLineItems.dealId, dealId), isNull(dealLineItems.deletedAt)) as SQL)
    .limit(1);
  if (!before) throw notFound('Line item not found');
  await t.transaction(async (tx) => {
    await tx.update(dealLineItems, { deletedAt: new Date(), updatedBy: actor.userId }, eq(dealLineItems.id, itemId));
    await syncDealAmountFromItems(tx, dealId, actor.userId);
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'deal.line_item.delete', objectType: 'deal', recordId: dealId, details: { itemId } });
  });
}
