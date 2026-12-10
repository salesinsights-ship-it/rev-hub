// Revenue forecasting (Phase 5): computed strictly from live deals in the actor's role scope.
// Uses existing amountInr, deals.probability / pipeline_stages.probability, closeDate, ownerId, and pipeline/product.
import { and, asc, eq, isNull, type SQL } from 'drizzle-orm';
import { ownerWhere, requireScope, type Actor } from './access';
import { buildAdvancedWhere } from './filters';
import { objectDef } from './records';
import { deals, pipelineStages, pipelines, products, users } from './schema';
import type { TenantDb } from './tenant';

export interface ForecastOptions {
  pipelineId?: string;
  ownerId?: string;
  productId?: string;
  period?: 'month' | 'quarter';
  advancedFilter?: unknown;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function periodBucket(closeDate: string | null, kind: 'month' | 'quarter'): { key: string; label: string } {
  if (!closeDate || !/^\d{4}-\d{2}-\d{2}$/.test(closeDate)) return { key: 'unscheduled', label: 'No close date' };
  const [y, m] = closeDate.split('-').map(Number);
  if (kind === 'quarter') {
    const q = Math.floor((m - 1) / 3) + 1;
    return { key: `${y}-Q${q}`, label: `Q${q} ${y}` };
  }
  const d = new Date(Date.UTC(y, m - 1, 1));
  const label = d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  return { key: `${y}-${String(m).padStart(2, '0')}`, label };
}

export async function getRevenueForecast(t: TenantDb, actor: Actor, opts: ForecastOptions = {}) {
  const scope = await requireScope(t, actor, 'deal', 'view');
  const periodKind = opts.period === 'quarter' ? 'quarter' : 'month';

  const [allPipelines, allStages, allProducts, allUsers] = await Promise.all([
    t.select(pipelines, isNull(pipelines.archivedAt)).orderBy(asc(pipelines.position)),
    t.select(pipelineStages, isNull(pipelineStages.archivedAt)).orderBy(asc(pipelineStages.position)),
    t.select(products),
    t.select(users),
  ]);

  const pipelineById = new Map(allPipelines.map((p) => [p.id, p]));
  const stageById = new Map(allStages.map((s) => [s.id, s]));
  const productById = new Map(allProducts.map((p) => [p.id, p]));
  const userById = new Map(allUsers.map((u) => [u.id, u]));

  const adv = opts.advancedFilter ? await buildAdvancedWhere(t, actor, objectDef('deal'), opts.advancedFilter) : undefined;
  const ownerFilter = opts.ownerId === '__me__' ? actor.userId : opts.ownerId;
  const whereParts: (SQL | undefined)[] = [
    isNull(deals.deletedAt),
    await ownerWhere(t, actor, scope, deals.ownerId),
    opts.pipelineId ? eq(deals.pipelineId, opts.pipelineId) : undefined,
    ownerFilter === 'none' ? isNull(deals.ownerId) : ownerFilter ? eq(deals.ownerId, ownerFilter) : undefined,
    adv,
  ];
  const rawDeals = await t.select(deals, and(...whereParts.filter(Boolean)) as SQL);

  const visibleDeals = opts.productId
    ? rawDeals.filter((d) => pipelineById.get(d.pipelineId)?.productId === opts.productId)
    : rawDeals;

  let openCount = 0;
  let openAmountInr = 0;
  let weightedForecastInr = 0;
  let wonCount = 0;
  let wonAmountInr = 0;
  let lostCount = 0;
  let lostAmountInr = 0;
  let missingAmountCount = 0;
  let missingCloseDateCount = 0;

  const periodMap = new Map<string, { key: string; label: string; openCount: number; openAmountInr: number; weightedForecastInr: number; wonCount: number; wonAmountInr: number }>();
  const stageMap = new Map<string, { stageId: string; stageName: string; pipelineName: string; state: string; probability: number; count: number; amountInr: number; weightedInr: number; position: number }>();
  const ownerMap = new Map<string, { ownerId: string; ownerName: string; openCount: number; openAmountInr: number; weightedForecastInr: number; wonCount: number; wonAmountInr: number }>();
  const productMap = new Map<string, { productId: string; productName: string; openCount: number; openAmountInr: number; weightedForecastInr: number; wonCount: number; wonAmountInr: number }>();

  for (const d of visibleDeals) {
    const st = stageById.get(d.stageId);
    const pl = pipelineById.get(d.pipelineId);
    const prod = pl ? productById.get(pl.productId) : undefined;
    const state = st?.state ?? 'open';
    const prob = Number(d.probability ?? st?.probability ?? 0);
    const amt = d.amountInr === null || d.amountInr === undefined ? null : Number(d.amountInr);
    const amtVal = amt ?? 0;
    const weighted = round2(amtVal * (prob / 100));

    if (amt === null) missingAmountCount++;
    if (state === 'open' && !d.closeDate) missingCloseDateCount++;

    if (state === 'open') {
      openCount++;
      openAmountInr = round2(openAmountInr + amtVal);
      weightedForecastInr = round2(weightedForecastInr + weighted);
    } else if (state === 'won') {
      wonCount++;
      wonAmountInr = round2(wonAmountInr + amtVal);
    } else {
      lostCount++;
      lostAmountInr = round2(lostAmountInr + amtVal);
    }

    if (state !== 'lost') {
      const b = periodBucket(d.closeDate, periodKind);
      const pe = periodMap.get(b.key) ?? { key: b.key, label: b.label, openCount: 0, openAmountInr: 0, weightedForecastInr: 0, wonCount: 0, wonAmountInr: 0 };
      if (state === 'open') {
        pe.openCount++;
        pe.openAmountInr = round2(pe.openAmountInr + amtVal);
        pe.weightedForecastInr = round2(pe.weightedForecastInr + weighted);
      } else if (state === 'won') {
        pe.wonCount++;
        pe.wonAmountInr = round2(pe.wonAmountInr + amtVal);
      }
      periodMap.set(b.key, pe);
    }

    const skey = st?.id ?? d.stageId;
    const se = stageMap.get(skey) ?? {
      stageId: skey,
      stageName: st?.name ?? 'Unknown stage',
      pipelineName: pl?.name ?? '',
      state,
      probability: prob,
      count: 0,
      amountInr: 0,
      weightedInr: 0,
      position: st?.position ?? 999,
    };
    se.count++;
    se.amountInr = round2(se.amountInr + amtVal);
    se.weightedInr = round2(se.weightedInr + weighted);
    stageMap.set(skey, se);

    const okey = d.ownerId ?? 'unassigned';
    const oe = ownerMap.get(okey) ?? {
      ownerId: okey,
      ownerName: d.ownerId ? (userById.get(d.ownerId)?.name ?? 'Unknown') : 'No owner',
      openCount: 0,
      openAmountInr: 0,
      weightedForecastInr: 0,
      wonCount: 0,
      wonAmountInr: 0,
    };
    if (state === 'open') {
      oe.openCount++;
      oe.openAmountInr = round2(oe.openAmountInr + amtVal);
      oe.weightedForecastInr = round2(oe.weightedForecastInr + weighted);
    } else if (state === 'won') {
      oe.wonCount++;
      oe.wonAmountInr = round2(oe.wonAmountInr + amtVal);
    }
    ownerMap.set(okey, oe);

    const pkey = prod?.id ?? 'unknown';
    const pr = productMap.get(pkey) ?? {
      productId: pkey,
      productName: prod?.name ?? pl?.name ?? 'Other',
      openCount: 0,
      openAmountInr: 0,
      weightedForecastInr: 0,
      wonCount: 0,
      wonAmountInr: 0,
    };
    if (state === 'open') {
      pr.openCount++;
      pr.openAmountInr = round2(pr.openAmountInr + amtVal);
      pr.weightedForecastInr = round2(pr.weightedForecastInr + weighted);
    } else if (state === 'won') {
      pr.wonCount++;
      pr.wonAmountInr = round2(pr.wonAmountInr + amtVal);
    }
    productMap.set(pkey, pr);
  }

  const byPeriod = [...periodMap.values()].sort((a, b) => {
    if (a.key === 'unscheduled') return 1;
    if (b.key === 'unscheduled') return -1;
    return a.key.localeCompare(b.key);
  });
  const byStage = [...stageMap.values()].sort((a, b) => a.position - b.position || a.stageName.localeCompare(b.stageName));
  const byOwner = [...ownerMap.values()].sort((a, b) => (b.weightedForecastInr + b.wonAmountInr) - (a.weightedForecastInr + a.wonAmountInr));
  const byProduct = [...productMap.values()].sort((a, b) => (b.weightedForecastInr + b.wonAmountInr) - (a.weightedForecastInr + a.wonAmountInr));

  return {
    period: periodKind,
    summary: {
      dealCount: visibleDeals.length,
      openCount,
      openAmountInr,
      weightedForecastInr,
      wonCount,
      wonAmountInr,
      lostCount,
      lostAmountInr,
      missingAmountCount,
      missingCloseDateCount,
    },
    byPeriod,
    byStage,
    byOwner,
    byProduct,
  };
}
