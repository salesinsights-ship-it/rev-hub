// CSV import (Stage 7, PRD "Import and export"): match columns to fields, check every row with the same
// rules as the screens, create in batches, optionally update matches, and keep a per-row error report.
// Names are accepted for linked records (school branch, group, contact, product, pipeline, stage, owner).
import { and, asc, desc, eq, inArray, isNull, lt, type SQL } from 'drizzle-orm';
import { forbidden, invalid, notFound, ownerInScope, requireScope, type Actor } from './access';
import { csvLine, parseCsv } from './csv';
import { CUSTOM_PREFIX, customFields, type CustomField } from './custom-fields';
import { newId } from './ids';
import {
  checkRequiredCustom, clean, cols, duplicateError, normLinkedIn, normPhone, objectDef, SOURCES, recountBranches, updateRecord, type ObjectDef, type Resolver, type Row,
} from './records';
import {
  contacts, dealStageHistory, importErrors, imports, objectTypes, pipelineStages, pipelines, products, schoolBranches,
  schoolGroups, users,
} from './schema';
import type { TenantDb } from './tenant';
import { writeAudit } from './users';
import { eventsForChange, recordEvents } from './integrations/events';

export const IMPORT_MAX_ROWS = 100_000;
const MATCH_ON: Record<string, string[]> = { contact: ['id', 'email'], school_branch: ['id', 'websiteDomain'], school_group: ['id', 'name'], lead: ['id'], deal: ['id'] };

/** `originalSource` stamps every new row whose file has no source column (for example "Scraped" for scraped lists). */
export interface ImportRequest { objectType: string; fileName: string; csv: string; mapping: Record<string, string>; mode?: 'create' | 'update' | 'both'; matchOn?: string; originalSource?: string }

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();

/** Header row, first rows, and a suggested column match, for the import screen. */
export function previewCsv(key: string, csv: string, custom: CustomField[] = []) {
  const def = objectDef(key);
  const rows = parseCsv(csv.slice(0, 256_000));
  const headers = rows[0] ?? [];
  const fields = Object.entries(def.fields);
  const suggest: Record<string, string> = {};
  // Common spreadsheet headings, checked after an exact match on the field name or label.
  const hints: [RegExp, string][] = [
    [/^(recordid|id)$/, 'id'], [/owner/, 'ownerId'], [/email/, 'email'], [/mobile|whatsapp|cell/, 'mobile'], [/phone|tel/, 'phone'],
    [/website|domain|url/, 'websiteDomain'], [/pin|postcode|postal|zip/, 'pinCode'],
    [/^(designation|title|jobtitle|role|position)$/, def.key === 'lead' ? 'title' : 'designation'], [/firstname|^first$/, 'firstName'], [/lastname|surname|^last$/, 'lastName'],
    [/group|trust/, def.key === 'school_group' ? 'name' : 'schoolGroupId'], [/branch|school|institution|company/, def.key === 'contact' ? 'primaryBranchId' : 'branchId'],
    [/pipeline/, 'pipelineId'], [/stage/, def.key === 'deal' ? 'stageId' : 'lifecycleStage'], [/amount|value/, 'amount'], [/closedate|close/, 'closeDate'],
    [/product/, 'productId'], [/source/, 'originalSource'], [/^(name|dealname|groupname)$/, def.key === 'deal' ? 'name' : def.key === 'school_group' ? 'name' : ''],
  ];
  const valid = new Set(['id', ...fields.map(([k]) => k), ...custom.map((f) => f.name)]);
  const used = new Set<string>();
  for (const h of headers) {
    const n = norm(h).replace(/[^a-z0-9]/g, '');
    let hit = fields.find(([k, f]) => n === k.toLowerCase() || n === f.label.toLowerCase().replace(/[^a-z0-9]/g, ''))?.[0]
      ?? custom.find((f) => n === f.key.replace(/_/g, '') || n === f.label.toLowerCase().replace(/[^a-z0-9]/g, ''))?.name;
    if (!hit && def.key === 'school_branch' && /branch/.test(n)) hit = 'branchName';
    if (!hit && def.key === 'school_branch' && /school|institution/.test(n)) hit = 'schoolName';
    if (!hit) hit = hints.find(([re, f]) => re.test(n) && valid.has(f))?.[1];
    if (hit && valid.has(hit) && !used.has(hit)) { suggest[h] = hit; used.add(hit); }
  }
  return {
    headers, sample: rows.slice(1, 6),
    fields: [{ name: 'id', label: 'Record ID (to update)' }, ...fields.map(([name, f]) => ({ name, label: f.label })), ...custom.map((f) => ({ name: f.name, label: `${f.label} (custom field)` }))],
    matchOn: MATCH_ON[def.key], suggest,
  };
}

/** Lookups loaded once per import, so 50,000 rows do not mean 50,000 queries. */
async function cachedResolver(t: TenantDb, def: ObjectDef, mapped: Set<string>): Promise<Resolver & { stage(pipelineId: string, v: string): string | null; pipeline(v: string): string | null }> {
  const refs = new Set(Object.entries(def.fields).filter(([k, f]) => mapped.has(k) && f.type === 'ref').map(([, f]) => f.ref!));
  const maps = new Map<string, Map<string, string>>();
  const add = (ref: string, keys: unknown[], id: string) => {
    if (!maps.has(ref)) maps.set(ref, new Map());
    for (const k of keys) if (k) maps.get(ref)!.set(norm(k), id);
  };
  if (refs.has('school_group')) for (const g of await t.select(schoolGroups, isNull(schoolGroups.deletedAt))) add('school_group', [g.id, g.name, g.websiteDomain], g.id);
  if (refs.has('school_branch')) for (const b of await t.select(schoolBranches, isNull(schoolBranches.deletedAt))) add('school_branch', [b.id, [b.schoolName, b.branchName].filter(Boolean).join(', '), b.websiteDomain], b.id);
  if (refs.has('contact')) for (const c of await t.select(contacts, isNull(contacts.deletedAt))) add('contact', [c.id, c.email], c.id);
  for (const p of await t.select(products)) add('product', [p.id, p.code, p.name], p.id);
  const pls = await t.select(pipelines, isNull(pipelines.archivedAt));
  for (const p of pls) add('pipeline', [p.id, p.name], p.id);
  const stages = await t.select(pipelineStages, isNull(pipelineStages.archivedAt));
  for (const s of stages) add('stage', [s.id], s.id);
  const us = (await t.select(users)).filter((u) => u.status !== 'deactivated');
  for (const u of us) add('user', [u.id, u.email, u.name], u.id);
  const get = (ref: string, v: string) => maps.get(ref)?.get(norm(v)) ?? null;
  return {
    ref: async (ref, v) => get(ref, v),
    user: async (v) => get('user', v),
    pipeline: (v) => get('pipeline', v),
    stage: (pipelineId, v) => stages.find((s) => s.pipelineId === pipelineId && (s.id === v || norm(s.name) === norm(v)))?.id ?? null,
  };
}

export async function startImport(t: TenantDb, actor: Actor, req: ImportRequest) {
  const def = objectDef(req.objectType);
  await requireScope(t, actor, def.key, 'import');
  await requireScope(t, actor, def.key, 'create');
  const mode = req.mode ?? 'create';
  if (!['create', 'update', 'both'].includes(mode)) throw invalid('Mode must be create, update or both');
  if (mode !== 'create' && (!req.matchOn || !MATCH_ON[def.key].includes(req.matchOn))) throw invalid(`Choose how to find existing records: ${MATCH_ON[def.key].join(' or ')}`);
  const fileName = String(req.fileName ?? 'import.csv').slice(0, 255);
  const rows = parseCsv(String(req.csv ?? ''));
  if (rows.length < 2) throw invalid('The file has no rows under the header');
  if (rows.length - 1 > IMPORT_MAX_ROWS) throw invalid(`Up to ${IMPORT_MAX_ROWS.toLocaleString('en-IN')} rows per file`);
  const headers = rows[0];
  const mapping = Object.fromEntries(Object.entries(req.mapping ?? {}).filter(([, f]) => f));
  for (const [h, f] of Object.entries(mapping)) {
    if (!headers.includes(h)) throw invalid(`Column "${h}" is not in the file`);
    if (f !== 'id' && !def.fields[f] && !(f.startsWith(CUSTOM_PREFIX) && (await customFields(t, def.key)).some((x) => x.name === f))) throw invalid(`Unknown field "${f}"`);
  }
  if (Object.keys(mapping).length === 0) throw invalid('Match at least one column to a field');
  if (mode !== 'create' && !Object.values(mapping).includes(req.matchOn!)) throw invalid('Match a column to the field used to find existing records');
  const [ot] = await t.select(objectTypes, eq(objectTypes.key, def.key)).limit(1);
  if (req.originalSource && !(SOURCES as readonly string[]).includes(req.originalSource)) throw invalid(`Source must be one of: ${SOURCES.join(', ')}`);
  const id = newId();
  await t.insert(imports, { id, objectTypeId: ot.id, fileKey: `upload:${fileName}`, fileName, mapping, mode, matchOn: req.matchOn ?? null, status: 'pending', rowsTotal: rows.length - 1, createdBy: actor.userId });
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'import.start', objectType: def.key, recordId: id, details: { fileName, rows: rows.length - 1, mode, originalSource: req.originalSource ?? null } });
  return { id, run: () => runImport(t, actor, id, def, rows, mapping, mode, req.matchOn ?? null, fileName, req.originalSource ?? 'Import') };
}

async function runImport(t: TenantDb, actor: Actor, importId: string, def: ObjectDef, rows: string[][], mapping: Record<string, string>, mode: string, matchOn: string | null, fileName: string, source = 'Import') {
  const errors: { rowNo: number; errors: string[]; kind: 'failed' | 'duplicate' }[] = [];
  // A row that matches an existing record (or an earlier row) is a duplicate: skipped and reported apart from failures.
  const dup = (msg: string) => Object.assign(invalid(msg), { duplicate: true });
  let created = 0;
  let updated = 0;
  try {
    await t.update(imports, { status: 'running' }, eq(imports.id, importId));
    const createScope = await requireScope(t, actor, def.key, 'create');
    const headers = rows[0];
    const idx = Object.entries(mapping).map(([h, f]) => [headers.indexOf(h), f] as const);
    const resolver = await cachedResolver(t, def, new Set(Object.values(mapping)));
    const c = cols(def.table);
    // Existing records to match on.
    const existing = new Map<string, string>();
    if (mode !== 'create' && matchOn) {
      const live = (await t.select(def.table, isNull(c.deletedAt))) as Row[];
      for (const r of live) if (r[matchOn]) existing.set(norm(r[matchOn]), r.id as string);
    }
    const seen = new Set<string>();
    const liveContacts = def.key === 'contact' ? ((await t.select(contacts, isNull(contacts.deletedAt))) as Row[]) : [];
    const existingEmails = def.key === 'contact' ? new Set(liveContacts.map((r) => norm(r.email)).filter(Boolean)) : null;
    // Contacts with no email are matched on mobile number, as on the screens (audit AUD-C3).
    const existingMobiles = new Set(liveContacts.map((r) => r.mobile as string | null).filter(Boolean));
    const seenMobiles = new Set<string>();
    const existingLinkedIn = new Set(liveContacts.map((r) => (r.linkedinUrl as string | null)?.toLowerCase()).filter(Boolean) as string[]);
    const seenLinkedIn = new Set<string>();
    const toCreate: { rowNo: number; data: Row }[] = [];
    const toUpdate: { rowNo: number; id: string; data: Row }[] = [];
    const now = new Date();

    for (let i = 1; i < rows.length; i++) {
      const rowNo = i + 1; // spreadsheet row number, header is row 1
      try {
        const input: Row = {};
        for (const [col, f] of idx) { const v = (rows[i][col] ?? '').trim(); if (v !== '') input[f] = v; }
        if (Object.keys(input).length === 0) continue;
        const matchValue = matchOn ? input[matchOn] : undefined;
        const { id: recordId, ...fields } = input;
        // Deal pipeline and stage by name.
        if (def.key === 'deal') {
          if (fields.pipelineId) { const p = resolver.pipeline(String(fields.pipelineId)); if (!p) throw invalid(`Pipeline "${fields.pipelineId}" was not found`); fields.pipelineId = p; }
          if (fields.stageId) {
            if (!fields.pipelineId) throw invalid('Give the pipeline with the stage');
            const s = resolver.stage(String(fields.pipelineId), String(fields.stageId)); if (!s) throw invalid(`Stage "${fields.stageId}" is not in that pipeline`); fields.stageId = s;
          }
        }
        const data = await clean(t, def, fields, resolver);
        const matchKey = matchOn === 'id' ? recordId : matchValue;
        const existingId = matchKey ? (matchOn === 'id' ? String(recordId) : existing.get(norm(matchValue))) : undefined;
        if (existingId && mode !== 'create') { toUpdate.push({ rowNo, id: existingId, data }); continue; }
        if (mode === 'update') throw invalid('No existing record matches this row');
        for (const [k, f] of Object.entries(def.fields)) if (f.required && (data[k] === undefined || data[k] === null)) throw invalid(`${f.label} is required`);
        if (def.key === 'contact') {
          if (!data.firstName && !data.lastName && !data.email) throw invalid('Give a name or an email');
          if (data.email) {
            const e = norm(data.email);
            if (seen.has(e)) throw dup('This email appears earlier in the file');
            if (existingEmails!.has(e)) throw dup('A contact with this email already exists');
            seen.add(e);
          } else if (data.mobile) {
            const m = String(data.mobile);
            if (seenMobiles.has(m)) throw dup('This mobile number appears earlier in the file');
            if (existingMobiles.has(m)) throw dup('A contact with this mobile number already exists');
            seenMobiles.add(m);
          }
          if (data.linkedinUrl) {
            const l = String(data.linkedinUrl).toLowerCase();
            if (seenLinkedIn.has(l)) throw dup('This LinkedIn profile appears earlier in the file');
            if (existingLinkedIn.has(l)) throw dup('A contact with this LinkedIn profile already exists');
            seenLinkedIn.add(l);
          }
        }
        if (def.key === 'lead' && data.status === 'disqualified' && !data.disqualifyReason) throw invalid('Give a reason for disqualifying this lead');
        await checkRequiredCustom(t, def.key, data);
        if (data.ownerId === undefined) data.ownerId = actor.userId;
        if (!(await ownerInScope(t, actor, createScope, data.ownerId as string | null))) throw forbidden('You can only import records you own');
        if (def.key === 'deal') await prepareImportedDeal(t, data);
        data.originalSource ??= source;
        data.originalSourceDetail ??= fileName;
        toCreate.push({ rowNo, data: { ...data, id: newId(), createdBy: actor.userId, updatedBy: actor.userId, createdAt: now, updatedAt: now } });
      } catch (e) {
        errors.push({ rowNo, errors: [(e as Error).message], kind: (e as { duplicate?: boolean }).duplicate ? 'duplicate' : 'failed' });
      }
    }

    // Create in batches; if a batch fails, find the bad rows one by one.
    for (let i = 0; i < toCreate.length; i += 500) {
      const batch = toCreate.slice(i, i + 500);
      try {
        await t.transaction(async (tx) => {
          await tx.insert(def.table, batch.map((b) => b.data));
          await recordEvents(tx, batch.flatMap((b) => eventsForChange(def.key, 'created', null, b.data, 'import', actor.userId)));
          if (def.key === 'deal') await tx.insert(dealStageHistory, batch.map((b) => ({ id: newId(), dealId: b.data.id, pipelineId: b.data.pipelineId, toStageId: b.data.stageId, enteredAt: now, changedBy: actor.userId })));
        });
        created += batch.length;
      } catch {
        for (const b of batch) {
          try {
            await t.transaction(async (tx) => {
              await tx.insert(def.table, b.data);
              await recordEvents(tx, eventsForChange(def.key, 'created', null, b.data, 'import', actor.userId));
              if (def.key === 'deal') await tx.insert(dealStageHistory, { id: newId(), dealId: b.data.id, pipelineId: b.data.pipelineId, toStageId: b.data.stageId, enteredAt: now, changedBy: actor.userId });
            });
            created++;
          } catch (e) {
            const msg = duplicateError(e, def.key).message.split('\n')[0]!;
            errors.push({ rowNo: b.rowNo, errors: [msg], kind: (e as { code?: string }).code === '23505' ? 'duplicate' : 'failed' });
          }
        }
      }
      // Progress after every batch, so an import cut off by the hosting time limit still shows what it created.
      await t.update(imports, { rowsCreated: created }, eq(imports.id, importId));
    }
    for (const [n, u] of toUpdate.entries()) {
      try { await updateRecord(t, actor, def.key, u.id, u.data, { source: 'import' }); updated++; } catch (e) { errors.push({ rowNo: u.rowNo, errors: [(e as Error).message], kind: 'failed' }); }
      if (n % 500 === 499) await t.update(imports, { rowsUpdated: updated }, eq(imports.id, importId));
    }
    if (def.key === 'school_branch') await recountBranches(t, [...new Set([...toCreate, ...toUpdate].map((r) => r.data.schoolGroupId as string).filter(Boolean))]);
    errors.sort((a, b) => a.rowNo - b.rowNo);
    for (let i = 0; i < errors.length; i += 1000) await t.insert(importErrors, errors.slice(i, i + 1000).map((e) => ({ importId, rowNo: e.rowNo, errors: e.errors, kind: e.kind })));
    const duplicates = errors.filter((e) => e.kind === 'duplicate').length;
    await t.update(imports, { status: 'done', rowsCreated: created, rowsUpdated: updated, rowsFailed: errors.length - duplicates, rowsDuplicate: duplicates }, eq(imports.id, importId));
    await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'import.done', objectType: def.key, recordId: importId, details: { created, updated, failed: errors.length - duplicates, duplicates } });
  } catch (e) {
    const duplicates = errors.filter((x) => x.kind === 'duplicate').length;
    await t.update(imports, { status: 'failed', rowsCreated: created, rowsUpdated: updated, rowsFailed: errors.length - duplicates, rowsDuplicate: duplicates }, eq(imports.id, importId)).catch(() => {});
    await t.insert(importErrors, { importId, rowNo: 0, errors: [`The import stopped: ${(e as Error).message}`] }).catch(() => {});
  }
}

/** Deal rules for imported rows: first open stage by default, probability from the stage, won/lost details. */
async function prepareImportedDeal(t: TenantDb, data: Row) {
  if (!data.pipelineId) throw invalid('Pipeline is required');
  const stages = await stageCache(t, data.pipelineId as string);
  const stage = data.stageId ? stages.find((s) => s.id === data.stageId) : stages.find((s) => s.state === 'open');
  if (!stage) throw invalid('This pipeline has no open stage');
  data.stageId = stage.id;
  if (stage.state === 'lost' && !data.lostReason) throw invalid('Closed lost deals need a lost reason');
  if (stage.state === 'won' && (data.amount === null || data.amount === undefined || !data.closeDate)) throw invalid('Closed won deals need an amount and close date');
  data.probability = stage.probability;
  data.closedAt = stage.state === 'open' ? null : new Date();
  const currency = (data.currency ?? 'INR') as string;
  if (data.amount !== null && data.amount !== undefined) {
    const rates = ((await t.org())?.settings?.fxRates ?? {}) as Record<string, number>;
    data.amountInr = currency === 'INR' ? data.amount : rates[currency] ? Math.round((data.amount as number) * rates[currency] * 100) / 100 : null;
  }
}

const stageCaches = new WeakMap<TenantDb, Map<string, (typeof pipelineStages.$inferSelect)[]>>();
async function stageCache(t: TenantDb, pipelineId: string) {
  if (!stageCaches.has(t)) stageCaches.set(t, new Map());
  const m = stageCaches.get(t)!;
  if (!m.has(pipelineId)) m.set(pipelineId, await t.select(pipelineStages, and(eq(pipelineStages.pipelineId, pipelineId), isNull(pipelineStages.archivedAt)) as SQL).orderBy(asc(pipelineStages.position)));
  return m.get(pipelineId)!;
}

/** An import still "pending" or "running" this long after it started was cut off (Vercel stops a function after
 *  300 seconds on the current plan, 800 at most). */
export const IMPORT_STALE_MS = 15 * 60 * 1000;
export const IMPORT_STOPPED_MESSAGE = 'The import stopped before it finished (it ran past the time limit). The rows counted as created or updated were saved; the rest were not. Check the records, then import the remaining rows again.';

/**
 * Marks imports that were cut off as failed, with a note in their problem list (audit finding: an interrupted import
 * stayed "running" for ever). Runs whenever imports are looked at, so no background job is needed.
 */
export async function recoverStaleImports(t: TenantDb, now = new Date()) {
  const stale = await t.select(imports, and(inArray(imports.status, ['pending', 'running']), lt(imports.createdAt, new Date(now.getTime() - IMPORT_STALE_MS))) as SQL);
  for (const imp of stale) {
    await t.transaction(async (tx) => {
      const done = await tx.update(imports, { status: 'failed' }, and(eq(imports.id, imp.id), inArray(imports.status, ['pending', 'running'])) as SQL).returning({ id: imports.id });
      if (done.length) await tx.insert(importErrors, { importId: imp.id, rowNo: 0, errors: [IMPORT_STOPPED_MESSAGE] });
    });
  }
  return stale.length;
}

export async function getImport(t: TenantDb, actor: Actor, id: string) {
  await recoverStaleImports(t);
  const [imp] = await t.select(imports, eq(imports.id, id)).limit(1);
  if (!imp) throw notFound('Import not found');
  if (imp.createdBy !== actor.userId) await requireScope(t, actor, 'user', 'manage').catch(() => { throw notFound('Import not found'); });
  const errs = await t.select(importErrors, eq(importErrors.importId, id)).orderBy(asc(importErrors.rowNo)).limit(100);
  const [ot] = await t.select(objectTypes, eq(objectTypes.id, imp.objectTypeId)).limit(1);
  return { ...imp, objectType: ot?.key, errors: errs.map((e) => ({ rowNo: e.rowNo, errors: e.errors, kind: e.kind })) };
}

export async function listImports(t: TenantDb, actor: Actor) {
  await recoverStaleImports(t);
  const rows = await t.select(imports, eq(imports.createdBy, actor.userId)).orderBy(desc(imports.createdAt)).limit(20);
  const ots = await t.select(objectTypes, inArray(objectTypes.id, [...new Set(rows.map((r) => r.objectTypeId)), '-']));
  return rows.map((r) => ({ id: r.id, fileName: r.fileName, objectType: ots.find((o) => o.id === r.objectTypeId)?.key, status: r.status, rowsTotal: r.rowsTotal, rowsCreated: r.rowsCreated, rowsUpdated: r.rowsUpdated, rowsFailed: r.rowsFailed, rowsDuplicate: r.rowsDuplicate, createdAt: r.createdAt }));
}

/** Every failed row as CSV, so it can be fixed and imported again. */
export async function importErrorsCsv(t: TenantDb, actor: Actor, id: string) {
  await getImport(t, actor, id);
  const errs = await t.select(importErrors, eq(importErrors.importId, id)).orderBy(asc(importErrors.rowNo));
  return [csvLine(['Row', 'Status', 'Problem']), ...errs.map((e) => csvLine([e.rowNo, e.kind === 'duplicate' ? 'Duplicate' : 'Failed', e.errors.join('; ')]))].join('\r\n') + '\r\n';
}


/**
 * Before importing contacts: how many rows already exist (same email, mobile or LinkedIn profile) or repeat an earlier
 * row. Reads only; the import itself skips these rows and lists them as duplicates.
 */
export async function checkImportDuplicates(t: TenantDb, actor: Actor, req: { objectType?: string; csv?: string; mapping?: Record<string, string> }) {
  const def = objectDef(String(req.objectType ?? ''));
  await requireScope(t, actor, def.key, 'create');
  if (def.key !== 'contact') return { checked: 0, duplicates: 0, inFile: 0, existing: 0, samples: [] as { rowNo: number; reason: string }[] };
  const rows = parseCsv(String(req.csv ?? ''));
  const headers = rows[0] ?? [];
  const col = (field: string) => { const h = Object.entries(req.mapping ?? {}).find(([, f]) => f === field)?.[0]; return h === undefined ? -1 : headers.indexOf(h); };
  const [ce, cm, cl] = [col('email'), col('mobile'), col('linkedinUrl')];
  const live = (await t.select(contacts, isNull(contacts.deletedAt))) as Row[];
  const emails = new Set(live.map((r) => norm(r.email)).filter(Boolean));
  const mobiles = new Set(live.map((r) => r.mobile as string | null).filter(Boolean));
  const links = new Set(live.map((r) => (r.linkedinUrl as string | null)?.toLowerCase()).filter(Boolean));
  const seen = new Set<string>();
  const samples: { rowNo: number; reason: string }[] = [];
  let existing = 0, inFile = 0, checked = 0;
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]!; if (r.every((v) => !String(v ?? '').trim())) continue;
    checked++;
    const keys: [string, string, Set<unknown>][] = [];
    const e = ce >= 0 ? norm(r[ce]) : '';
    if (e) keys.push([`e:${e}`, 'email', emails]);
    let m = ''; if (cm >= 0 && r[cm]?.trim()) { try { m = normPhone(r[cm]!); } catch { m = ''; } }
    if (!e && m) keys.push([`m:${m}`, 'mobile number', mobiles]);
    let l = ''; if (cl >= 0 && r[cl]?.trim()) { try { l = normLinkedIn(r[cl]!).toLowerCase(); } catch { l = ''; } }
    if (l) keys.push([`l:${l}`, 'LinkedIn profile', links]);
    let reason = '';
    for (const [k, what, set] of keys) {
      const raw = k.slice(2);
      if (seen.has(k)) { reason = `Same ${what} as an earlier row`; inFile++; break; }
      if (set.has(raw)) { reason = `A contact with this ${what} already exists`; existing++; break; }
    }
    for (const [k] of keys) seen.add(k);
    if (reason && samples.length < 20) samples.push({ rowNo: i + 1, reason });
  }
  return { checked, duplicates: existing + inFile, existing, inFile, samples };
}
