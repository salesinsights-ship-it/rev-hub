// Stage 6 user administration (FR-AU-2): invite, change role and teams, deactivate with
// reassignment of the leaver's records, reactivate, teams, and the audit log view.
// Every change writes an audit_log entry.
import { and, desc, eq, inArray, isNull, lt, ne, or, type SQL } from 'drizzle-orm';
import { conflict, forbidden, invalid, notFound } from './access';
import { newId } from './ids';
import type { TenantDb } from './tenant';
import {
  auditLog, authSessions, contacts, customIntegrations, deals, integrationJobs, leads, roles, schoolBranches, schoolGroups,
  teamMembers, teams, userRoles, users,
} from './schema';
import { writeAudit } from './users';

const SUPER_ADMIN = 'Super Admin';
const OWNED = [contacts, schoolBranches, schoolGroups, leads, deals] as const;

export interface AdminUser {
  id: string; email: string; name: string; status: string; lastLoginAt: Date | null;
  roleId: string | null; role: string | null; teamIds: string[];
}

export async function listRoles(t: TenantDb) {
  const rows = await t.select(roles);
  return rows.map((r) => ({ id: r.id, name: r.name, isSystem: r.isSystem }));
}

export async function listTeams(t: TenantDb) {
  const [rows, members] = await Promise.all([t.select(teams), t.select(teamMembers)]);
  return rows.map((r) => ({ id: r.id, name: r.name, managerUserId: r.managerUserId, memberIds: members.filter((m) => m.teamId === r.id).map((m) => m.userId) }));
}

export async function listUsersAdmin(t: TenantDb): Promise<AdminUser[]> {
  const [us, urs, rs, tms] = await Promise.all([t.select(users), t.select(userRoles), t.select(roles), t.select(teamMembers)]);
  const roleName = new Map(rs.map((r) => [r.id, r.name]));
  return us
    .map((u) => {
      const roleId = urs.find((x) => x.userId === u.id)?.roleId ?? null;
      return {
        id: u.id, email: u.email, name: u.name, status: u.status, lastLoginAt: u.lastLoginAt,
        roleId, role: roleId ? roleName.get(roleId) ?? null : null,
        teamIds: tms.filter((m) => m.userId === u.id).map((m) => m.teamId),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function requireRole(t: TenantDb, roleId: string) {
  const [r] = await t.select(roles, eq(roles.id, roleId)).limit(1);
  if (!r) throw invalid('Unknown role');
  return r;
}

async function requireTeams(t: TenantDb, teamIds: string[]) {
  if (teamIds.length === 0) return;
  const found = await t.select(teams, inArray(teams.id, teamIds));
  if (found.length !== new Set(teamIds).size) throw invalid('Unknown team');
}

async function setTeams(t: TenantDb, userId: string, teamIds: string[]) {
  await t.delete(teamMembers, eq(teamMembers.userId, userId));
  if (teamIds.length) await t.insert(teamMembers, [...new Set(teamIds)].map((teamId) => ({ teamId, userId })));
}

/** Super Admins who can still sign in, other than `except`. */
async function otherSuperAdmins(t: TenantDb, except: string): Promise<number> {
  const [sa] = await t.select(roles, eq(roles.name, SUPER_ADMIN)).limit(1);
  if (!sa) return 0;
  const holders = await t.select(userRoles, and(eq(userRoles.roleId, sa.id), ne(userRoles.userId, except)));
  if (holders.length === 0) return 0;
  return t.count(users, and(inArray(users.id, holders.map((h) => h.userId)), ne(users.status, 'deactivated')));
}

/** The name of the user's role, or null. */
async function roleNameOf(t: TenantDb, userId: string): Promise<string | null> {
  const [ur] = await t.select(userRoles, eq(userRoles.userId, userId)).limit(1);
  if (!ur) return null;
  const [r] = await t.select(roles, eq(roles.id, ur.roleId)).limit(1);
  return r?.name ?? null;
}

export const SUPER_ADMIN_ONLY = 'Only a Super Admin can change a Super Admin or give someone that role';

/**
 * Admin hierarchy (audit AUD-S1, AUD-S2): an Org Admin manages users, but only a Super Admin may give the Super Admin
 * role, change or switch off a Super Admin, or reset a Super Admin's password. Otherwise an Org Admin could promote
 * themselves, or lock the Super Admins out.
 */
export async function requireSuperAdminFor(t: TenantDb, actorId: string, opts: { targetId?: string; newRoleId?: string }) {
  if ((await roleNameOf(t, actorId)) === SUPER_ADMIN) return;
  if (opts.targetId && (await roleNameOf(t, opts.targetId)) === SUPER_ADMIN) throw forbidden(SUPER_ADMIN_ONLY);
  if (opts.newRoleId) {
    const [r] = await t.select(roles, eq(roles.id, opts.newRoleId)).limit(1);
    if (r?.name === SUPER_ADMIN) throw forbidden(SUPER_ADMIN_ONLY);
  }
}

async function getUser(t: TenantDb, id: string) {
  const [u] = await t.select(users, eq(users.id, id)).limit(1);
  if (!u) throw notFound('User not found');
  return u;
}

export async function inviteUser(t: TenantDb, actorId: string, input: { email: string; name: string; roleId: string; teamIds?: string[] }) {
  const email = String(input.email ?? '').trim().toLowerCase();
  const name = String(input.name ?? '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw invalid('Enter a valid email address');
  if (!name) throw invalid('Enter a name');
  const domain = email.split('@')[1];
  const allowed = (await t.org())?.allowedEmailDomains ?? [];
  if (!allowed.includes(domain)) throw invalid(`Only ${allowed.map((d) => '@' + d).join(', ')} addresses can be added`);
  const role = await requireRole(t, input.roleId);
  await requireSuperAdminFor(t, actorId, { newRoleId: role.id });
  const teamIds = input.teamIds ?? [];
  await requireTeams(t, teamIds);
  const [existing] = await t.select(users, eq(users.email, email)).limit(1);
  if (existing) throw conflict('This person is already a user', { id: existing.id });
  const id = newId();
  await t.transaction(async (tx) => {
    await tx.insert(users, { id, email, name, status: 'invited' });
    await tx.insert(userRoles, { userId: id, roleId: role.id });
    await setTeams(tx, id, teamIds);
    await writeAudit(tx, { actorType: 'user', actorId, action: 'user.invite', objectType: 'user', recordId: id, details: { email, role: role.name, teamIds } });
  });
  return id;
}

export async function updateUser(t: TenantDb, actorId: string, id: string, input: { name?: string; roleId?: string; teamIds?: string[] }) {
  const u = await getUser(t, id);
  await requireSuperAdminFor(t, actorId, { targetId: id, newRoleId: input.roleId });
  const changes: Record<string, unknown> = {};
  await t.transaction(async (tx) => {
    if (input.name !== undefined) {
      const name = String(input.name).trim();
      if (!name) throw invalid('Enter a name');
      if (name !== u.name) { await tx.update(users, { name, updatedAt: new Date() }, eq(users.id, id)); changes.name = name; }
    }
    if (input.roleId !== undefined) {
      const role = await requireRole(tx, input.roleId);
      const [cur] = await tx.select(userRoles, eq(userRoles.userId, id)).limit(1);
      if (cur?.roleId !== role.id) {
        const [curRole] = cur ? await tx.select(roles, eq(roles.id, cur.roleId)).limit(1) : [];
        if (curRole?.name === SUPER_ADMIN && u.status !== 'deactivated' && (await otherSuperAdmins(tx, id)) === 0) {
          throw conflict('There must always be at least one Super Admin');
        }
        if (cur) await tx.update(userRoles, { roleId: role.id }, eq(userRoles.userId, id));
        else await tx.insert(userRoles, { userId: id, roleId: role.id });
        changes.role = role.name;
      }
    }
    if (input.teamIds !== undefined) {
      await requireTeams(tx, input.teamIds);
      await setTeams(tx, id, input.teamIds);
      changes.teamIds = input.teamIds;
    }
    if (Object.keys(changes).length) {
      await writeAudit(tx, { actorType: 'user', actorId, action: 'user.update', objectType: 'user', recordId: id, details: changes });
    }
  });
  return changes;
}

/** Switches a user off, signs them out everywhere, and hands their records to someone else in one step. */
export async function deactivateUser(t: TenantDb, actorId: string, id: string, reassignTo?: string | null) {
  if (id === actorId) throw invalid('You cannot switch off your own access');
  const u = await getUser(t, id);
  if (u.status === 'deactivated') throw conflict('This user is already switched off');
  await requireSuperAdminFor(t, actorId, { targetId: id });
  const [ur] = await t.select(userRoles, eq(userRoles.userId, id)).limit(1);
  const [role] = ur ? await t.select(roles, eq(roles.id, ur.roleId)).limit(1) : [];
  if (role?.name === SUPER_ADMIN && (await otherSuperAdmins(t, id)) === 0) throw conflict('There must always be at least one Super Admin');
  if (reassignTo) {
    if (reassignTo === id) throw invalid('Choose someone else to take over the records');
    const heir = await getUser(t, reassignTo);
    if (heir.status === 'deactivated') throw invalid('The person taking over is switched off');
  }
  const moved: Record<string, number> = {};
  let integrationIds: string[] = [];
  await t.transaction(async (tx) => {
    await tx.update(users, { status: 'deactivated', updatedAt: new Date() }, eq(users.id, id));
    await tx.delete(authSessions, eq(authSessions.userId, id));
    const ownedIntegrations = await tx.select(customIntegrations, and(
      eq(customIntegrations.status, 'active'),
      or(eq(customIntegrations.updatedBy, id), and(isNull(customIntegrations.updatedBy), eq(customIntegrations.createdBy, id))) as SQL,
    ));
    integrationIds = ownedIntegrations.map((integration) => integration.id);
    if (integrationIds.length) {
      await tx.update(customIntegrations, { status: 'paused', updatedAt: new Date() }, inArray(customIntegrations.id, integrationIds));
      await tx.update(integrationJobs, { status: 'cancelled', lockedUntil: null }, and(
        inArray(integrationJobs.integrationId, integrationIds),
        inArray(integrationJobs.status, ['pending', 'retrying']),
      ) as SQL);
    }
    if (reassignTo) {
      for (const table of OWNED) {
        const n = await tx.count(table, eq(table.ownerId, id));
        if (n) await tx.update(table, { ownerId: reassignTo, updatedBy: actorId }, eq(table.ownerId, id));
        moved[tableName(table)] = n;
      }
    }
    await writeAudit(tx, { actorType: 'user', actorId, action: 'user.deactivate', objectType: 'user', recordId: id, details: { reassignTo: reassignTo ?? null, moved, integrationsPaused: integrationIds.length } });
  });
  return { moved, integrationsPaused: integrationIds.length };
}

export async function reactivateUser(t: TenantDb, actorId: string, id: string) {
  const u = await getUser(t, id);
  if (u.status !== 'deactivated') throw conflict('This user is not switched off');
  await requireSuperAdminFor(t, actorId, { targetId: id });
  const status = u.lastLoginAt ? 'active' : 'invited';
  await t.update(users, { status, updatedAt: new Date() }, eq(users.id, id));
  await writeAudit(t, { actorType: 'user', actorId, action: 'user.reactivate', objectType: 'user', recordId: id, details: { status } });
  return { status };
}

export async function createTeam(t: TenantDb, actorId: string, input: { name: string; managerUserId?: string | null }) {
  const name = String(input.name ?? '').trim();
  if (!name) throw invalid('Enter a team name');
  if ((await t.count(teams, eq(teams.name, name))) > 0) throw conflict('A team with this name already exists');
  if (input.managerUserId) await getUser(t, input.managerUserId);
  const id = newId();
  await t.insert(teams, { id, name, managerUserId: input.managerUserId ?? null });
  await writeAudit(t, { actorType: 'user', actorId, action: 'team.create', objectType: 'team', recordId: id, details: { name } });
  return id;
}

export async function updateTeam(t: TenantDb, actorId: string, id: string, input: { name?: string; managerUserId?: string | null }) {
  const [team] = await t.select(teams, eq(teams.id, id)).limit(1);
  if (!team) throw notFound('Team not found');
  const set: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = String(input.name).trim();
    if (!name) throw invalid('Enter a team name');
    if (name !== team.name && (await t.count(teams, eq(teams.name, name))) > 0) throw conflict('A team with this name already exists');
    set.name = name;
  }
  if (input.managerUserId !== undefined) {
    if (input.managerUserId) await getUser(t, input.managerUserId);
    set.managerUserId = input.managerUserId;
  }
  if (Object.keys(set).length) {
    await t.update(teams, set, eq(teams.id, id));
    await writeAudit(t, { actorType: 'user', actorId, action: 'team.update', objectType: 'team', recordId: id, details: set });
  }
}

export async function listAudit(t: TenantDb, opts: { limit?: number; before?: number } = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200);
  const where = opts.before ? lt(auditLog.id, Number(opts.before)) : undefined;
  return t.select(auditLog, where).orderBy(desc(auditLog.id)).limit(limit);
}

function tableName(table: (typeof OWNED)[number]) {
  return table === contacts ? 'contacts' : table === schoolBranches ? 'schoolBranches' : table === schoolGroups ? 'schoolGroups' : table === leads ? 'leads' : 'deals';
}
