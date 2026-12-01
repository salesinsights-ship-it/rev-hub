import { Controller, Get, Inject } from '@nestjs/common';
import { getMe, listUsers, ping, type Db, type TenantDb } from '@crm/db';
import { Ctx, Public, Roles, Tenant } from './session.guard';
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

@Controller('users')
export class UsersController {
  @Roles('Super Admin', 'Org Admin')
  @Get()
  list(@Tenant() t: TenantDb) {
    return listUsers(t);
  }
}
