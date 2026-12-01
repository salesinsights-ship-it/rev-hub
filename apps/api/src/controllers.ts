import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import {
  addLink, addStage, convertLead, createPipeline, createRecord, createTeam, deactivateUser, dealBoard, deleteRecord,
  findDuplicates, getMe, getRecord, inviteUser, linkTypes, listAudit, listPipelines, listProducts, listRecords,
  listRoles, listTeams, listUsersAdmin, objectFields, ping, reactivateUser, recordHistory, removeLink, removeStage,
  renamePipeline, reorderStages, restoreRecord, updateRecord, updateStage, updateTeam, updateUser,
  type Actor, type Db, type Row, type TenantDb,
} from '@crm/db';
import { Act, Can, Ctx, Public, Tenant } from './session.guard';
import { DB, type RequestContext } from './tokens';

@Controller('health')
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}
  @Public()
  @Get()
  async health() {
    const db = await ping(this.db).catch(() => false);
    return { ok: db, db };
  }
}

@Controller('me')
export class MeController {
  @Get()
  me(@Ctx() ctx: RequestContext, @Tenant() t: TenantDb) {
    return getMe(t, ctx.userId);
  }
}

/** Stage 6 user administration (Super Admin and Org Admin). */
@Controller()
export class UsersController {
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

/** Stage 7 records: /api/records/{contacts|school-branches|school-groups|leads|deals}. */
@Controller('records/:type')
export class RecordsController {
  @Get()
  list(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Query() q: Record<string, string>) {
    const { q: search, limit, offset, sort, dir, deleted, ...filters } = q;
    return listRecords(t, a, keyOf(type), { q: search, limit: Number(limit), offset: Number(offset), sort, dir: dir === 'asc' ? 'asc' : 'desc', deleted: deleted === '1', filters });
  }

  @Get('fields')
  fields(@Param('type') type: string) { return objectFields(keyOf(type)); }

  @Post('duplicates') @HttpCode(200)
  duplicates(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Body() b: Row) { return findDuplicates(t, a, keyOf(type), b); }

  @Post()
  async create(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Body() b: Row) {
    return { id: await createRecord(t, a, keyOf(type), b) };
  }

  @Get(':id')
  get(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string) { return getRecord(t, a, keyOf(type), id); }

  @Patch(':id')
  update(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string, @Body() b: Row) { return updateRecord(t, a, keyOf(type), id, b); }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string) { await deleteRecord(t, a, keyOf(type), id); }

  @Post(':id/restore') @HttpCode(204)
  async restore(@Tenant() t: TenantDb, @Act() a: Actor, @Param('type') type: string, @Param('id') id: string) { await restoreRecord(t, a, keyOf(type), id); }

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
  board(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Query('ownerId') ownerId?: string) { return dealBoard(t, a, id, { ownerId }); }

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
}
