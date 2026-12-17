import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Inject, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { waitUntil } from '@vercel/functions';
import type { Response } from 'express';
import {
  dashboardPreferences, saveDashboardPreference, addDealLineItem, addLink, addStage, checkDbReadiness, convertLead, createPipeline, createRecord, createTeam, deactivateUser, dealBoard, deleteDealLineItem, deleteRecord,
  disqualifyRecord, duplicateView, filterFieldsFor, findDuplicates, getMe, getRecord, getRevenueForecast, getUserColumns, inviteUser, linkTypes, listAudit, listAutomationExecutions,
  listDealLineItems, listPipelines, listProducts, listRecords, listRoles, listTeams, listUsersAdmin, parseAdvancedFilterParam, ping, reactivateUser, recordHistory, removeLink,
  removeStage, renamePipeline, reorderStages, requalifyRecord, resetUserColumns, restoreRecord, saveUserColumns, setDefaultView, updateDealLineItem, updateRecord,
  updateStage, updateTeam, updateUser,
  bulkAction, createTask, createView, deleteTask, deleteView, exportCsv, getImport, importErrorsCsv, listImports,
  listTasks, listViews, previewCsv, startImport, updateTask, updateView,
  listActivities, createActivity, updateActivity, deleteActivity, type ActivityInput, type DealLineItemInput, type ForecastOptions, type ListOptions,
  invalid, passwordHashOf, objectFieldsFor, customFields, listCustomFields, listAllObjectProperties, createCustomField, updateCustomField, setCustomFieldArchived, deleteCustomField, upsertColumnOverride, resetColumnOverride,
  listReports, getReport, createReport, updateReport, deleteReport, runReport, runSavedReport, reportFields,
  type CustomFieldInput, type ColumnOverrideInput, type ReportInput, passwordProblem, setOwnPassword, setTemporaryPassword, temporaryPassword,
  type Actor, type BulkInput, type Db, type ImportRequest, type Me, type Row, type TaskInput, type TaskListOptions, type TenantDb, type ViewInput,
} from '@crm/db';
import { EmailService } from './email/email.service';
import type { Hasher } from './passwords';
import { Act, Can, Ctx, CurrentMe, PendingPasswordOk, Public, Tenant } from './session.guard';
import { googleSettings } from './config';
import { DB, HASHER, type RequestContext } from './tokens';

@Controller('health')
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}
  @Public()
  @Get()
  async health() {
    const db = await ping(this.db).catch(() => false);
    return { ok: db, db };
  }

  @Public()
  @Get('sign-in-options')
  @Header('Cache-Control', 'no-store')
  signInOptions() {
    return { google: Boolean(googleSettings(process.env).googleClientId) };
  }

  /** App-only liveness check without querying PostgreSQL. */
  @Public()
  @Get('live')
  live() {
    return { ok: true, checkedAt: new Date().toISOString() };
  }

  /** Lightweight DB readiness check with bounded timeout and measured latency. */
  @Public()
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response) {
    const r = await checkDbReadiness(this.db);
    if (!r.ok) res.status(503);
    return { ok: r.ok, db: r.ok, latencyMs: r.latencyMs, checkedAt: r.checkedAt };
  }
}

@Controller('me')
export class MeController {
  constructor(@Inject(HASHER) private readonly hasher: Hasher) {}

  @PendingPasswordOk() @Get()
  me(@CurrentMe() me: Me) {
    return me;
  }

  @Get('dashboard')
  @Header('Cache-Control', 'private, no-store')
  dashboard(@Tenant() t: TenantDb, @Act() actor: Actor) {
    return dashboardPreferences(t, actor);
  }

  @Patch('dashboard') @HttpCode(204)
  saveDashboard(@Tenant() t: TenantDb, @Act() actor: Actor, @Body() body: { period?: number; order?: string[] }) {
    return saveDashboardPreference(t, actor, body);
  }

  /** Choose or change your own password. The current one is needed if you have one. Other sessions are signed out. */
  @PendingPasswordOk() @Post('password') @HttpCode(204)
  async password(@Ctx() ctx: RequestContext, @Tenant() t: TenantDb, @Body() b: { currentPassword?: string; newPassword?: string }) {
    const me = await getMe(t, ctx.userId);
    if (!me) throw invalid('User not found');
    const current = await passwordHashOf(t, ctx.userId);
    if (current) {
      if (typeof b?.currentPassword !== 'string' || !(await this.hasher.verify(current, b.currentPassword))) throw invalid('Your current password is not right');
      if (b.newPassword === b.currentPassword) throw invalid('Choose a password that is different from the current one');
    }
    const problem = passwordProblem(b?.newPassword, me.email);
    if (problem) throw invalid(problem);
    await setOwnPassword(t, ctx.userId, await this.hasher.hash(b.newPassword as string), ctx.sessionToken);
  }
}

/** Stage 6 user administration (Super Admin and Org Admin). */
@Controller()
export class UsersController {
  constructor(@Inject(HASHER) private readonly hasher: Hasher) {}

  @Can('user', 'manage') @Get('users')
  list(@Tenant() t: TenantDb) { return listUsersAdmin(t); }

  /** Names of everyone in the org, for owner pickers (any signed-in user). */
  @Get('users/options')
  async options(@Tenant() t: TenantDb) {
    return (await listUsersAdmin(t)).filter((u) => u.status !== 'deactivated').map((u) => ({ id: u.id, name: u.name }));
  }

  @Can('user', 'manage') @Post('users')
  async invite(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Body() b: { email: string; name: string; roleId: string; teamIds?: string[] }) {
    return { id: await inviteUser(t, c.userId, b) };
  }

  @Can('user', 'manage') @Patch('users/:id')
  async update(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string, @Body() b: { name?: string; roleId?: string; teamIds?: string[] }) {
    return { changed: await updateUser(t, c.userId, id, b) };
  }

  @Can('user', 'manage') @Post('users/:id/deactivate') @HttpCode(200)
  deactivate(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string, @Body() b: { reassignTo?: string | null }) {
    return deactivateUser(t, c.userId, id, b?.reassignTo ?? null);
  }

  /** Gives the person a new temporary password, shown to the admin once. They must change it at next sign-in. */
  @Can('user', 'manage') @Post('users/:id/password') @HttpCode(200)
  async temporaryPassword(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string) {
    const password = temporaryPassword();
    await setTemporaryPassword(t, c.userId, id, await this.hasher.hash(password));
    return { password };
  }

  @Can('user', 'manage') @Post('users/:id/reactivate') @HttpCode(200)
  reactivate(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string) {
    return reactivateUser(t, c.userId, id);
  }

  @Can('user', 'manage') @Get('roles')
  roles(@Tenant() t: TenantDb) { return listRoles(t); }

  @Get('teams')
  teams(@Tenant() t: TenantDb) { return listTeams(t); }

  @Can('user', 'manage') @Post('teams')
  async createTeam(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Body() b: { name: string; managerUserId?: string | null }) {
    return { id: await createTeam(t, c.userId, b) };
  }

  @Can('user', 'manage') @Patch('teams/:id') @HttpCode(204)
  async updateTeam(@Tenant() t: TenantDb, @Ctx() c: RequestContext, @Param('id') id: string, @Body() b: { name?: string; managerUserId?: string | null }) {
    await updateTeam(t, c.userId, id, b);
  }

  @Can('audit_log', 'view') @Get('audit')
  audit(@Tenant() t: TenantDb, @Query('limit') limit?: string, @Query('before') before?: string) {
    return listAudit(t, { limit: Number(limit) || undefined, before: Number(before) || undefined });
  }
}

const KEYS: Record<string, string> = { 'school-groups': 'school_group', 'school-branches': 'school_branch', contacts: 'contact', leads: 'lead', deals: 'deal' };
const keyOf = (type: string) => KEYS[type] ?? '__unknown__';

function listOpts(q: Record<string, string>) {
  const { q: search, limit, offset, sort, dir, deleted, ids, columns: _cols, af, ...filters } = q;
  return {
    q: search,
    limit: Number(limit),
    offset: Number(offset),
    sort,
    dir: dir === 'asc' ? 'asc' as const : 'desc' as const,
    deleted: deleted === '1',
    filters,
    advancedFilter: parseAdvancedFilterParam(af),
    ids: ids ? ids.split(',').filter(Boolean) : undefined,
  };
}

/** Stage 7 records: /api/records/{contacts|school-branches|school-groups|leads|deals}. */
@Controller('records/:type')
export class RecordsController {
  @Get()
  list(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Query() q: Record<string, string>) {
    return listRecords(t, a, keyOf(type), listOpts(q));
  }

  /** Rich filter query endpoint for deeply nested filter groups cleanly without URL length caps. */
  @Post('query') @HttpCode(200)
  query(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Body() b: ListOptions) {
    return listRecords(t, a, keyOf(type), b ?? {});
  }

  /** CSV download of the filtered table, or of ?ids=a,b,c. */
  @Get('export')
  async export(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Query() q: Record<string, string>, @Res() res: Response) {
    // ?part=1 (with &after=<id> after the first) asks for one part of a part-by-part export; see exportCsv.
    const { part, after, columns, ...rest } = q;
    const paged = part === '1';
    const colList = columns ? columns.split(',').filter(Boolean) : undefined;
    const out = await exportCsv(t, a, keyOf(type), listOpts(rest), paged ? { after: after || null, columns: colList } : colList ? { columns: colList } : undefined);
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="${out.fileName}"`);
    res.setHeader('x-row-count', String(out.rows));
    if (paged) res.setHeader('x-next-part', out.next ?? '');
    res.send((paged && after ? '' : '\uFEFF') + out.csv);
  }

  @Get('columns')
  async columns(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string) {
    return { columns: await getUserColumns(t, a, keyOf(type)) };
  }

  @Put('columns')
  async saveColumns(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Body() b: { columns?: unknown }) {
    return { columns: await saveUserColumns(t, a, keyOf(type), b?.columns) };
  }

  @Delete('columns') @HttpCode(204)
  async resetColumns(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string) {
    await resetUserColumns(t, a, keyOf(type));
  }

  /** Change or delete the selected rows (ids) or all rows matching the filters. */
  @Post('bulk') @HttpCode(200)
  bulk(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Body() b: BulkInput & { filters?: Record<string, string> }) {
    return bulkAction(t, a, keyOf(type), b);
  }

  @Get('views')
  views(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string) { return listViews(t, a, keyOf(type)); }

  @Post('views')
  async createView(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Body() b: ViewInput) { return { id: await createView(t, a, keyOf(type), b) }; }

  /** Built-in fields, then the org's custom fields ("props.<key>"). */
  @Get('fields')
  fields(@Tenant() t: TenantDb, @Param('type') type: string) { return objectFieldsFor(t, keyOf(type)); }

  /** Full metadata catalog (operators, types, refs, custom fields, relationships) for the Advanced Filter Builder. */
  @Get('filter-fields')
  filterFields(@Tenant() t: TenantDb, @Param('type') type: string) { return filterFieldsFor(t, keyOf(type)); }

  @Post('duplicates') @HttpCode(200)
  duplicates(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Body() b: Row) { return findDuplicates(t, a, keyOf(type), b); }

  @Post()
  async create(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Body() b: Row) {
    // allowDuplicate: the person saw the duplicate warning and chose "Create anyway".
    const { allowDuplicate, ...input } = b ?? {};
    return { id: await createRecord(t, a, keyOf(type), input, { allowDuplicate: allowDuplicate === true }) };
  }

  @Get(':id')
  get(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string) { return getRecord(t, a, keyOf(type), id); }

  /** Send If-Match: <the record's updatedAt> to be refused (409) instead of overwriting a newer change. */
  @Patch(':id')
  update(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string, @Body() b: Row, @Headers('if-match') ifMatch?: string) {
    return updateRecord(t, a, keyOf(type), id, b, { expectedUpdatedAt: ifMatch?.replace(/^W\//, '').replace(/^"|"$/g, '') || undefined });
  }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string, @Query('confirmLinked') confirmLinked?: string) {
    // ?confirmLinked=1: the person saw which records point at this one and chose to delete it anyway.
    await deleteRecord(t, a, keyOf(type), id, { confirmLinked: confirmLinked === '1' });
  }

  @Post(':id/restore') @HttpCode(204)
  async restore(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string) { await restoreRecord(t, a, keyOf(type), id); }

  @Post(':id/disqualify') @HttpCode(200)
  disqualify(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string, @Body() b: { reason?: string }) {
    return disqualifyRecord(t, a, keyOf(type), id, String(b?.reason ?? ''));
  }

  @Post(':id/requalify') @HttpCode(200)
  requalify(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string, @Body() b: { status?: string }) {
    return requalifyRecord(t, a, keyOf(type), id, b?.status);
  }

  @Get(':id/history')
  history(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string) { return recordHistory(t, a, keyOf(type), id); }

  @Post(':id/links')
  async link(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string, @Body() b: { typeId: string; toId: string }) {
    return { id: await addLink(t, a, keyOf(type), id, b) };
  }

  @Delete(':id/links/:linkId') @HttpCode(204)
  async unlink(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string, @Param('linkId') linkId: string) {
    await removeLink(t, a, keyOf(type), id, linkId);
  }
}

@Controller()
export class SalesController {
  @Post('leads/:id/convert')
  async convert(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { pipelineId?: string; name?: string; amount?: number | null }) {
    return { dealId: await convertLead(t, a, id, b ?? {}) };
  }

  @Get('pipelines')
  pipelines(@Tenant() t: TenantDb) { return listPipelines(t); }

  @Post('pipelines')
  async createPipeline(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: { name: string; productId: string }) { return { id: await createPipeline(t, a, b) }; }

  @Patch('pipelines/:id') @HttpCode(204)
  async renamePipeline(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { name: string }) { await renamePipeline(t, a, id, b); }

  @Get('pipelines/:id/board')
  board(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Query('ownerId') ownerId?: string, @Query('af') af?: string) {
    return dealBoard(t, a, id, { ownerId, advancedFilter: parseAdvancedFilterParam(af) });
  }

  @Post('pipelines/:id/stages')
  async addStage(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { name: string; probability?: number }) { return { id: await addStage(t, a, id, b) }; }

  @Put('pipelines/:id/stage-order') @HttpCode(204)
  async reorder(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { stageIds: string[] }) { await reorderStages(t, a, id, b?.stageIds); }

  @Patch('stages/:id') @HttpCode(204)
  async updateStage(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { name?: string; probability?: number }) { await updateStage(t, a, id, b); }

  @Delete('stages/:id') @HttpCode(204)
  async removeStage(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await removeStage(t, a, id); }

  @Get('products')
  products(@Tenant() t: TenantDb) { return listProducts(t); }

  @Get('link-types')
  linkTypes(@Tenant() t: TenantDb) { return linkTypes(t); }

  @Get('deals/:id/line-items')
  lineItems(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { return listDealLineItems(t, a, id); }

  @Post('deals/:id/line-items')
  async addLineItem(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: DealLineItemInput) {
    return { id: await addDealLineItem(t, a, id, b) };
  }

  @Patch('deals/:id/line-items/:itemId') @HttpCode(204)
  async updateLineItem(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Param('itemId') itemId: string, @Body() b: DealLineItemInput) {
    await updateDealLineItem(t, a, id, itemId, b);
  }

  @Delete('deals/:id/line-items/:itemId') @HttpCode(204)
  async removeLineItem(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Param('itemId') itemId: string) {
    await deleteDealLineItem(t, a, id, itemId);
  }

  @Get('forecast')
  forecast(@Tenant() t: TenantDb, @Act() a: Actor, @Query() q: ForecastOptions & { af?: string }) {
    return getRevenueForecast(t, a, {
      pipelineId: q.pipelineId || undefined,
      ownerId: q.ownerId || undefined,
      productId: q.productId || undefined,
      period: q.period,
      advancedFilter: parseAdvancedFilterParam(q.af),
    });
  }
}

@Controller('views')
export class ViewsController {
  @Patch(':id') @HttpCode(204)
  async update(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: ViewInput) { await updateView(t, a, id, b); }

  @Post(':id/duplicate')
  async duplicate(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { return { id: await duplicateView(t, a, id) }; }

  @Post(':id/default') @HttpCode(204)
  async makeDefault(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { isDefault?: boolean }) {
    await setDefaultView(t, a, id, b?.isDefault ?? true);
  }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await deleteView(t, a, id); }
}

@Controller('tasks')
export class TasksController {
  @Get()
  list(@Tenant() t: TenantDb, @Act() a: Actor, @Query() q: TaskListOptions & { recordType?: string }) {
    return listTasks(t, a, { ...q, objectType: q.recordType ? keyOf(q.recordType) : q.objectType });
  }

  @Post()
  async create(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: TaskInput) { return { id: await createTask(t, a, b) }; }

  @Patch(':id') @HttpCode(204)
  async update(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: TaskInput) { await updateTask(t, a, id, b); }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await deleteTask(t, a, id); }
}

/** Notes, calls and meetings logged on a record: GET /activities?recordType=contacts&recordId=… */
@Controller('activities')
export class ActivitiesController {
  constructor(private readonly email: EmailService) {}

  @Get()
  list(@Tenant() t: TenantDb, @Act() a: Actor, @Query() q: { recordType?: string; recordId?: string; type?: string; limit?: string; includeLinked?: string }) {
    // Opening a contact is a good moment to pick up new replies (at most every 2 minutes per mailbox, after this reply).
    if (q.recordType === 'contacts') this.email.kickReplies(t.orgId);
    return listActivities(t, a, { objectType: keyOf(String(q.recordType ?? '')), recordId: q.recordId, type: q.type, limit: Number(q.limit) || undefined, includeLinked: q.includeLinked === '1' });
  }

  @Post()
  async create(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: ActivityInput & { recordType?: string }) {
    const { recordType, ...input } = b ?? {};
    return { id: await createActivity(t, a, { ...input, objectType: keyOf(String(recordType ?? '')) }) };
  }

  @Patch(':id') @HttpCode(204)
  async update(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: ActivityInput) {
    // The record an activity belongs to is fixed once logged.
    const { objectType: _o, recordId: _r, ...input } = (b ?? {}) as ActivityInput & { recordType?: string };
    await updateActivity(t, a, id, input);
  }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await deleteActivity(t, a, id); }
}

@Controller('imports')
export class ImportsController {
  @Get()
  list(@Tenant() t: TenantDb, @Act() a: Actor) { return listImports(t, a); }

  /** Headers, sample rows and suggested column matches for the first part of a file. */
  @Post('preview') @HttpCode(200)
  async preview(@Tenant() t: TenantDb, @Body() b: { objectType: string; csv: string }) {
    const key = keyOf(b.objectType);
    return previewCsv(key, String(b.csv ?? ''), KEYS[b.objectType] ? await customFields(t, key) : []);
  }

  /** Starts an import and returns at once; the screen polls GET /imports/:id for progress. */
  @Post()
  async start(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: ImportRequest) {
    const job = await startImport(t, a, { ...b, objectType: keyOf(b.objectType) });
    // waitUntil keeps the import running after the reply on Vercel, up to the function's time limit. Elsewhere it
    // simply lets the promise run.
    waitUntil(job.run());
    return { id: job.id };
  }

  @Get(':id')
  get(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { return getImport(t, a, id); }

  @Get(':id/errors.csv') @Header('content-type', 'text/csv; charset=utf-8')
  errors(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { return importErrorsCsv(t, a, id); }
}

/** Custom fields & standard properties. Anyone can read them (forms need them); only admins (custom_field manage) change them. */
@Controller('custom-fields')
export class CustomFieldsController {
  @Get()
  list(@Tenant() t: TenantDb, @Act() a: Actor, @Query('objectType') objectType: string, @Query('archived') archived?: string) {
    return listCustomFields(t, a, keyOf(objectType), archived === '1');
  }

  /** Unified property list for Settings > Custom fields (all built-in standard properties + custom properties). */
  @Get('all')
  listAll(@Tenant() t: TenantDb, @Act() a: Actor, @Query('objectType') objectType: string) {
    return listAllObjectProperties(t, a, keyOf(objectType));
  }

  @Post()
  async create(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: CustomFieldInput) { return createCustomField(t, a, { ...b, objectType: keyOf(String(b?.objectType ?? '')) }); }

  @Put('standard')
  async upsertStandard(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: ColumnOverrideInput) {
    await upsertColumnOverride(t, a, { ...b, objectType: keyOf(String(b?.objectType ?? '')) });
    return { ok: true };
  }

  @Delete('standard/:objectType/:key') @HttpCode(204)
  async resetStandard(@Tenant() t: TenantDb, @Act() a: Actor, @Param('objectType') objectType: string, @Param('key') key: string) {
    await resetColumnOverride(t, a, keyOf(objectType), key);
  }

  @Patch(':id') @HttpCode(204)
  async update(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: CustomFieldInput) { await updateCustomField(t, a, id, b ?? {}); }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await deleteCustomField(t, a, id); }

  @Post(':id/archive') @HttpCode(204)
  async archive(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await setCustomFieldArchived(t, a, id, true); }

  @Post(':id/restore') @HttpCode(204)
  async restore(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await setCustomFieldArchived(t, a, id, false); }
}

/** Saved analytical reports. Running one only counts records the viewer's role may see. */
@Controller('reports')
export class ReportsController {
  @Get()
  list(@Tenant() t: TenantDb, @Act() a: Actor) { return listReports(t, a); }

  /** What a report on this record type can measure, group by and filter on. */
  @Get('fields')
  fields(@Tenant() t: TenantDb, @Query('objectType') objectType: string) { return reportFields(t, keyOf(objectType)); }

  /** Runs settings that are not saved yet (the builder's live preview). */
  @Post('run') @HttpCode(200)
  run(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: { objectType: string; definition: unknown }) { return runReport(t, a, keyOf(String(b?.objectType ?? '')), b?.definition); }

  @Post()
  async create(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: ReportInput) { return { id: await createReport(t, a, { ...b, objectType: keyOf(String(b?.objectType ?? '')) }) }; }

  @Get(':id')
  get(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { return getReport(t, a, id); }

  @Get(':id/run')
  runSaved(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { return runSavedReport(t, a, id); }

  @Patch(':id') @HttpCode(204)
  async update(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: ReportInput) { await updateReport(t, a, id, b ?? {}); }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await deleteReport(t, a, id); }
}

@Controller('automation')
export class AutomationController {
  @Get('executions')
  executions(@Tenant() t: TenantDb, @Act() a: Actor, @Query() q: { limit?: string; objectType?: string; recordId?: string }) {
    return listAutomationExecutions(t, a, { limit: Number(q.limit) || undefined, objectType: q.objectType || undefined, recordId: q.recordId || undefined });
  }
}
