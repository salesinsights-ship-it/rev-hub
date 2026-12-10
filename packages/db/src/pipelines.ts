// Pipelines and deal stages (PRD section 3): everyone sees them; admins add, rename, reorder,
// archive stages and set win probability. Every pipeline keeps one Closed won and one Closed lost stage.
import { and, asc, desc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { conflict, forbidden, invalid, notFound, ownerWhere, scopeFor, type Actor } from './access';
import { buildAdvancedWhere } from './filters';
import { newId } from './ids';
import { objectDef } from './records';
import { deals, pipelineStages, pipelines, products } from './schema';
import type { TenantDb } from './tenant';
import { writeAudit } from './users';

export async function listPipelines(t: TenantDb) {
  const [ps, ss, prods] = await Promise.all([
    t.select(pipelines, isNull(pipelines.archivedAt)).orderBy(asc(pipelines.position)),
    t.select(pipelineStages, isNull(pipelineStages.archivedAt)).orderBy(asc(pipelineStages.position)),
    t.select(products),
  ]);
  return ps.map((p) => ({
    id: p.id, name: p.name, productId: p.productId, product: prods.find((x) => x.id === p.productId)?.name ?? null, position: p.position,
    stages: ss.filter((s) => s.pipelineId === p.id).map((s) => ({ id: s.id, name: s.name, position: s.position, probability: s.probability, state: s.state })),
  }));
}

export async function listProducts(t: TenantDb) {
  return (await t.select(products)).map((p) => ({ id: p.id, code: p.code, name: p.name, isActive: p.isActive }));
}

/** Most cards one board column carries. Counts and totals always cover every deal in the column. */
export const BOARD_CARDS_PER_STAGE = 200;

/**
 * Deal board: deals in one pipeline grouped by stage, limited to what the actor may see.
 * Each column carries at most BOARD_CARDS_PER_STAGE cards (open columns: longest in stage first; closed columns:
 * most recently closed first), and says how many it holds in all (`count`, `more`), so nothing is cut silently
 * (audit AUD-D5: the old single 2,000-row limit dropped the newest deals without saying so).
 */
export async function dealBoard(t: TenantDb, actor: Actor, pipelineId: string, opts: { ownerId?: string; advancedFilter?: unknown } = {}) {
  // Independent reads go out together: on Vercel every database round trip is a network hop, so the board used to
  // wait for six or seven of them in a row. The checks below still run in the same order (404, then 403).
  const [[p], scope, editScope, stages] = await Promise.all([
    t.select(pipelines, and(eq(pipelines.id, pipelineId), isNull(pipelines.archivedAt)) as SQL).limit(1),
    scopeFor(t, actor, 'deal', 'view'),
    scopeFor(t, actor, 'deal', 'edit'),
    t.select(pipelineStages, and(eq(pipelineStages.pipelineId, pipelineId), isNull(pipelineStages.archivedAt)) as SQL).orderBy(asc(pipelineStages.position)),
  ]);
  if (!p) throw notFound('Pipeline not found');
  if (scope === 'none') throw forbidden();
  const ownerFilter = opts.ownerId === '__me__' ? actor.userId : opts.ownerId;
  const adv = opts.advancedFilter ? await buildAdvancedWhere(t, actor, objectDef('deal'), opts.advancedFilter) : undefined;
  const where = and(
    eq(deals.pipelineId, pipelineId),
    isNull(deals.deletedAt),
    await ownerWhere(t, actor, scope, deals.ownerId),
    ownerFilter === 'none' ? isNull(deals.ownerId) : ownerFilter ? eq(deals.ownerId, ownerFilter) : undefined,
    adv,
  ) as SQL;
  const [sums, cards] = await Promise.all([
    t.selectFields(deals, { stageId: deals.stageId, n: sql<string>`count(*)`, total: sql<string>`coalesce(sum(${deals.amountInr}), 0)` }, where).groupBy(deals.stageId) as unknown as Promise<{ stageId: string; n: string; total: string }[]>,
    Promise.all(stages.map((s) =>
      t.select(deals, and(where, eq(deals.stageId, s.id)) as SQL)
        .orderBy(s.state === 'open' ? asc(deals.stageEnteredAt) : desc(deals.stageEnteredAt), asc(deals.id))
        .limit(BOARD_CARDS_PER_STAGE))),
  ]);
  const now = Date.now();
  return {
    pipeline: { id: p.id, name: p.name },
    canEdit: editScope !== 'none',
    stages: stages.map((s, i) => {
      const ds = cards[i];
      const agg = sums.find((x) => x.stageId === s.id);
      const count = Number(agg?.n ?? 0);
      return {
        id: s.id, name: s.name, probability: s.probability, state: s.state,
        total: Number(agg?.total ?? 0),
        count,
        more: Math.max(0, count - ds.length),
        deals: ds.map((d) => ({ id: d.id, name: d.name, amount: d.amount, currency: d.currency, closeDate: d.closeDate, ownerId: d.ownerId, daysInStage: Math.floor((now - d.stageEnteredAt.getTime()) / 86_400_000) })),
      };
    }),
  };
}

async function requireManage(t: TenantDb, actor: Actor) {
  if ((await scopeFor(t, actor, 'pipeline', 'manage')) === 'none') throw forbidden('Only an admin can change pipelines');
}

async function stagesOf(t: TenantDb, pipelineId: string) {
  return t.select(pipelineStages, and(eq(pipelineStages.pipelineId, pipelineId), isNull(pipelineStages.archivedAt)) as SQL).orderBy(asc(pipelineStages.position));
}

function cleanStage(input: { name?: unknown; probability?: unknown }) {
  const out: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = String(input.name).trim();
    if (!name || name.length > 120) throw invalid('Stage name must be 1 to 120 characters');
    out.name = name;
  }
  if (input.probability !== undefined) {
    const p = Number(input.probability);
    if (!Number.isFinite(p) || p < 0 || p > 100) throw invalid('Probability must be between 0 and 100');
    out.probability = p;
  }
  return out;
}

export async function createPipeline(t: TenantDb, actor: Actor, input: { name: string; productId: string }) {
  await requireManage(t, actor);
  const name = String(input.name ?? '').trim();
  if (!name) throw invalid('Enter a pipeline name');
  if ((await t.count(products, eq(products.id, String(input.productId)))) === 0) throw invalid('Choose a product');
  if ((await t.count(pipelines, eq(pipelines.name, name))) > 0) throw conflict('A pipeline with this name already exists');
  const id = newId();
  const position = (await t.count(pipelines)) + 1;
  const starter: [string, number, 'open' | 'won' | 'lost'][] = [['New', 10, 'open'], ['Qualified', 20, 'open'], ['Discovery call', 40, 'open'], ['Proposal sent', 60, 'open'], ['Negotiation', 80, 'open'], ['Closed won', 100, 'won'], ['Closed lost', 0, 'lost']];
  await t.transaction(async (tx) => {
    await tx.insert(pipelines, { id, name, productId: input.productId, position });
    await tx.insert(pipelineStages, starter.map(([n, p, s], i) => ({ id: newId(), pipelineId: id, name: n, position: i + 1, probability: p, state: s })));
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'pipeline.create', objectType: 'pipeline', recordId: id, details: { name } });
  });
  return id;
}

export async function renamePipeline(t: TenantDb, actor: Actor, id: string, input: { name: string }) {
  await requireManage(t, actor);
  const name = String(input.name ?? '').trim();
  if (!name) throw invalid('Enter a pipeline name');
  if ((await t.count(pipelines, eq(pipelines.id, id))) === 0) throw notFound('Pipeline not found');
  await t.update(pipelines, { name }, eq(pipelines.id, id));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'pipeline.update', objectType: 'pipeline', recordId: id, details: { name } });
}

/** Adds an open stage just before Closed won / Closed lost. */
export async function addStage(t: TenantDb, actor: Actor, pipelineId: string, input: { name: string; probability?: number }) {
  await requireManage(t, actor);
  const data = cleanStage({ name: input.name, probability: input.probability ?? 50 });
  if (!data.name) throw invalid('Enter a stage name');
  const stages = await stagesOf(t, pipelineId);
  if (stages.length === 0) throw notFound('Pipeline not found');
  const id = newId();
  const order = [...stages.filter((s) => s.state === 'open').map((s) => s.id), id, ...stages.filter((s) => s.state !== 'open').map((s) => s.id)];
  await t.transaction(async (tx) => {
    await tx.insert(pipelineStages, { id, pipelineId, name: data.name, probability: data.probability, state: 'open', position: 10_000 });
    await applyOrder(tx, pipelineId, order);
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'stage.create', objectType: 'pipeline', recordId: pipelineId, details: { stageId: id, ...data } });
  });
  return id;
}

export async function updateStage(t: TenantDb, actor: Actor, stageId: string, input: { name?: string; probability?: number }) {
  await requireManage(t, actor);
  const data = cleanStage(input);
  const [s] = await t.select(pipelineStages, eq(pipelineStages.id, stageId)).limit(1);
  if (!s || s.archivedAt) throw notFound('Stage not found');
  if (Object.keys(data).length === 0) return;
  await t.update(pipelineStages, data, eq(pipelineStages.id, stageId));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'stage.update', objectType: 'pipeline', recordId: s.pipelineId, details: { stageId, ...data } });
}

/** Sets the order of open stages; Closed won and Closed lost always stay last. */
export async function reorderStages(t: TenantDb, actor: Actor, pipelineId: string, stageIds: string[]) {
  await requireManage(t, actor);
  const stages = await stagesOf(t, pipelineId);
  const open = stages.filter((s) => s.state === 'open').map((s) => s.id);
  if (!Array.isArray(stageIds) || stageIds.length !== open.length || !open.every((id) => stageIds.includes(id))) throw invalid('Give every open stage exactly once');
  await t.transaction(async (tx) => {
    await applyOrder(tx, pipelineId, [...stageIds, ...stages.filter((s) => s.state !== 'open').map((s) => s.id)]);
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'stage.reorder', objectType: 'pipeline', recordId: pipelineId, details: { stageIds } });
  });
}

/** Removes an open stage that no live deal sits in. */
export async function removeStage(t: TenantDb, actor: Actor, stageId: string) {
  await requireManage(t, actor);
  const [s] = await t.select(pipelineStages, eq(pipelineStages.id, stageId)).limit(1);
  if (!s || s.archivedAt) throw notFound('Stage not found');
  if (s.state !== 'open') throw conflict('Closed won and Closed lost cannot be removed');
  const n = await t.count(deals, and(eq(deals.stageId, stageId), isNull(deals.deletedAt)) as SQL);
  if (n > 0) throw conflict(`Move the ${n} deal${n === 1 ? '' : 's'} in this stage first`);
  const remaining = (await stagesOf(t, s.pipelineId)).filter((x) => x.id !== stageId);
  if (remaining.filter((x) => x.state === 'open').length === 0) throw conflict('A pipeline needs at least one open stage');
  await t.transaction(async (tx) => {
    // Archived stages keep their id for history, and leave the position numbers free.
    await tx.update(pipelineStages, { archivedAt: new Date(), position: sql`-floor(1 + random() * 2000000000)::int` }, eq(pipelineStages.id, stageId));
    await applyOrder(tx, s.pipelineId, remaining.map((x) => x.id));
    await writeAudit(tx, { actorType: 'user', actorId: actor.userId, action: 'stage.remove', objectType: 'pipeline', recordId: s.pipelineId, details: { stageId, name: s.name } });
  });
}

/** Writes positions 1..n in two passes so the unique (pipeline, position) key never clashes. */
async function applyOrder(t: TenantDb, pipelineId: string, ids: string[]) {
  for (const [i, id] of ids.entries()) await t.update(pipelineStages, { position: 1000 + i + 1 }, and(eq(pipelineStages.id, id), eq(pipelineStages.pipelineId, pipelineId)) as SQL);
  for (const [i, id] of ids.entries()) await t.update(pipelineStages, { position: i + 1 }, and(eq(pipelineStages.id, id), eq(pipelineStages.pipelineId, pipelineId)) as SQL);
}
