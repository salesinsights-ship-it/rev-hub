// Role permissions (PRD section 5), enforced on the server for every record read and write.
// role_permissions rows give a scope per object and action: all, team, own or none.
import { eq, inArray, or, type SQL } from 'drizzle-orm';
import type { MySqlColumn } from 'drizzle-orm/mysql-core';
import { rolePermissions, teamMembers, userRoles } from './schema';
import type { TenantDb } from './tenant';

export type Action = 'view' | 'create' | 'edit' | 'delete' | 'bulk_edit' | 'import' | 'export' | 'manage';
export type Scope = 'all' | 'team' | 'own' | 'none';
const RANK: Record<Scope, number> = { none: 0, own: 1, team: 2, all: 3 };

/** Errors the API turns into HTTP answers. */
export class CrmError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}
export const forbidden = (m = 'Your role cannot do this') => new CrmError(403, m);
export const notFound = (m = 'Record not found') => new CrmError(404, m);
export const invalid = (m: string, details?: Record<string, unknown>) => new CrmError(400, m, details);
export const conflict = (m: string, details?: Record<string, unknown>) => new CrmError(409, m, details);

export interface Actor { userId: string; roleId: string | null }

export async function actorOf(t: TenantDb, userId: string): Promise<Actor> {
  const [ur] = await t.select(userRoles, eq(userRoles.userId, userId)).limit(1);
  return { userId, roleId: ur?.roleId ?? null };
}

/** The widest scope the actor's role has for this object and action ('*' rows cover every object). */
export async function scopeFor(t: TenantDb, actor: Actor, objectKey: string, action: Action): Promise<Scope> {
  if (!actor.roleId) return 'none';
  const rows = await t.select(rolePermissions, eq(rolePermissions.roleId, actor.roleId));
  let best: Scope = 'none';
  for (const r of rows) {
    if ((r.objectKey === objectKey || r.objectKey === '*') && r.action === action && RANK[r.scope] > RANK[best]) best = r.scope;
  }
  return best;
}

export async function can(t: TenantDb, actor: Actor, objectKey: string, action: Action): Promise<boolean> {
  return (await scopeFor(t, actor, objectKey, action)) !== 'none';
}

/** The actor plus everyone who shares a team with them. */
export async function teamMateIds(t: TenantDb, userId: string): Promise<string[]> {
  const mine = await t.select(teamMembers, eq(teamMembers.userId, userId));
  if (mine.length === 0) return [userId];
  const mates = await t.select(teamMembers, inArray(teamMembers.teamId, mine.map((m) => m.teamId)));
  return [...new Set([userId, ...mates.map((m) => m.userId)])];
}

/** Row filter for a scope: undefined = every row; throws when the scope is none. */
export async function ownerWhere(t: TenantDb, actor: Actor, scope: Scope, ownerCol: MySqlColumn): Promise<SQL | undefined> {
  if (scope === 'none') throw forbidden();
  if (scope === 'all') return undefined;
  if (scope === 'own') return eq(ownerCol, actor.userId);
  const ids = await teamMateIds(t, actor.userId);
  return ids.length === 1 ? eq(ownerCol, ids[0]) : (or(inArray(ownerCol, ids)) as SQL);
}

/** True when a record owned by ownerId falls inside the scope. */
export async function ownerInScope(t: TenantDb, actor: Actor, scope: Scope, ownerId: string | null | undefined): Promise<boolean> {
  if (scope === 'all') return true;
  if (scope === 'none' || !ownerId) return false;
  if (scope === 'own') return ownerId === actor.userId;
  return (await teamMateIds(t, actor.userId)).includes(ownerId);
}

/** Throws unless the actor may do this action on this object at all; returns the scope. */
export async function requireScope(t: TenantDb, actor: Actor, objectKey: string, action: Action): Promise<Scope> {
  const s = await scopeFor(t, actor, objectKey, action);
  if (s === 'none') throw forbidden();
  return s;
}
