import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TenantDb, getMeAndRole, scopeFor, type Action, type Actor, type Db, type Me } from '@crm/db';
import { DB, SESSIONS, type RequestContext, type SessionReader } from './tokens';

export const PUBLIC = 'crm:public';
export const ROLES = 'crm:roles';
/** Route needs no sign-in (health check only). */
export const Public = () => SetMetadata(PUBLIC, true);
/** Route needs one of these roles. */
export const Roles = (...roles: string[]) => SetMetadata(ROLES, roles);
export const CAN = 'crm:can';
export const PENDING_PASSWORD_OK = 'crm:pending-password-ok';
/** Route still works while the person has a temporary password they must replace (who am I, change password). */
export const PendingPasswordOk = () => SetMetadata(PENDING_PASSWORD_OK, true);
/** Route needs this permission (any scope) from the role_permissions table. */
export const Can = (objectKey: string, action: Action) => SetMetadata(CAN, { objectKey, action });

export interface CrmRequest { headers: Record<string, string | string[] | undefined>; ctx?: RequestContext; tenant?: TenantDb; role?: string | null; actor?: Actor; me?: Me }

/** Every route is private unless marked @Public(). Sets req.ctx and an org-scoped req.tenant. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(SESSIONS) private readonly sessions: SessionReader,
    @Inject(DB) private readonly db: Db,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handlers = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, handlers)) return true;
    const req = context.switchToHttp().getRequest<CrmRequest>();
    const ctx = await this.sessions.read(req.headers);
    if (!ctx) throw new UnauthorizedException('Please sign in');
    const tenant = new TenantDb(this.db, ctx.orgId);
    // One round trip gives the user, their role and the role's id (the actor), instead of five separate queries.
    const found = await getMeAndRole(tenant, ctx.userId);
    if (!found || found.status === 'deactivated') throw new UnauthorizedException('Please sign in');
    const { roleId, ...me } = found;
    if (me.mustChangePassword && !this.reflector.getAllAndOverride<boolean>(PENDING_PASSWORD_OK, handlers)) {
      throw new ForbiddenException('Choose your own password first');
    }
    req.ctx = ctx;
    req.tenant = tenant;
    req.role = me.role;
    req.me = me;
    req.actor = { userId: ctx.userId, roleId };
    const needed = this.reflector.getAllAndOverride<string[] | undefined>(ROLES, handlers);
    if (needed && !needed.includes(me.role ?? '')) throw new ForbiddenException('Your role cannot do this');
    const can = this.reflector.getAllAndOverride<{ objectKey: string; action: Action } | undefined>(CAN, handlers);
    if (can && (await scopeFor(tenant, req.actor, can.objectKey, can.action)) === 'none') throw new ForbiddenException('Your role cannot do this');
    return true;
  }
}

export const Ctx = createParamDecorator((_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest<CrmRequest>().ctx!);
export const Tenant = createParamDecorator((_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest<CrmRequest>().tenant!);
/** The signed-in user as the guard loaded them for this request (saves looking them up again). */
export const CurrentMe = createParamDecorator((_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest<CrmRequest>().me!);
export const Act = createParamDecorator((_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest<CrmRequest>().actor!);
