// Drizzle definitions for the tables used so far (Stage 6: tenancy, users, access, sign-in, audit).
// The full approved schema lives in migrations/0000_baseline.sql; later stages add definitions here
// as they start using more tables. Property keys are what the code uses; strings are column names.
import {
  mysqlTable, char, varchar, json, datetime, boolean, mysqlEnum, bigint, text, primaryKey,
} from 'drizzle-orm/mysql-core';

const id = (name = 'id') => char(name, { length: 36 });
const ts = (name: string) => datetime(name, { mode: 'date', fsp: 3 });

export const organizations = mysqlTable('organizations', {
  id: id().primaryKey(),
  name: varchar('name', { length: 200 }).notNull(),
  allowedEmailDomains: json('allowed_email_domains').$type<string[]>().notNull(),
  settings: json('settings').$type<Record<string, unknown>>().notNull(),
  timezone: varchar('timezone', { length: 64 }).notNull(),
  baseCurrency: char('base_currency', { length: 3 }).notNull(),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
});

// Better Auth reads this table as its "user" model. Keys name/email/emailVerified/image/createdAt/updatedAt
// are the ones Better Auth expects; the rest are CRM fields.
export const users = mysqlTable('users', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  email: varchar('email', { length: 320 }).notNull(),
  name: varchar('name', { length: 200 }).notNull(),
  googleSub: varchar('google_sub', { length: 64 }),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: varchar('image_url', { length: 1000 }),
  status: mysqlEnum('status', ['invited', 'active', 'deactivated']).notNull().default('invited'),
  lastLoginAt: ts('last_login_at'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const roles = mysqlTable('roles', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  name: varchar('name', { length: 80 }).notNull(),
  isSystem: boolean('is_system').notNull(),
});

export const rolePermissions = mysqlTable('role_permissions', {
  orgId: id('org_id').notNull(),
  roleId: id('role_id').notNull(),
  objectKey: varchar('object_key', { length: 64 }).notNull(),
  action: mysqlEnum('action', ['view', 'create', 'edit', 'delete', 'bulk_edit', 'import', 'export', 'manage']).notNull(),
  scope: mysqlEnum('scope', ['all', 'team', 'own', 'none']).notNull(),
}, (t) => [primaryKey({ columns: [t.roleId, t.objectKey, t.action] })]);

export const userRoles = mysqlTable('user_roles', {
  orgId: id('org_id').notNull(),
  userId: id('user_id').primaryKey(),
  roleId: id('role_id').notNull(),
});

// Better Auth "session", "account" and "verification" models.
export const authSessions = mysqlTable('auth_sessions', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  userId: id('user_id').notNull(),
  token: varchar('token', { length: 255 }).notNull(),
  expiresAt: ts('expires_at').notNull(),
  ipAddress: varchar('ip_address', { length: 45 }),
  userAgent: varchar('user_agent', { length: 500 }),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const authAccounts = mysqlTable('auth_accounts', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  userId: id('user_id').notNull(),
  accountId: varchar('account_id', { length: 255 }).notNull(),
  providerId: varchar('provider_id', { length: 64 }).notNull(),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: ts('access_token_expires_at'),
  refreshTokenExpiresAt: ts('refresh_token_expires_at'),
  scope: varchar('scope', { length: 2000 }),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const authVerifications = mysqlTable('auth_verifications', {
  id: id().primaryKey(),
  identifier: varchar('identifier', { length: 320 }).notNull(),
  value: varchar('value', { length: 500 }).notNull(),
  expiresAt: ts('expires_at').notNull(),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const loginEvents = mysqlTable('login_events', {
  id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
  orgId: id('org_id').notNull(),
  userId: id('user_id'),
  email: varchar('email', { length: 320 }),
  ip: varchar('ip', { length: 45 }),
  userAgent: varchar('user_agent', { length: 500 }),
  success: boolean('success').notNull(),
  at: ts('at').notNull().$defaultFn(() => new Date()),
});

export const auditLog = mysqlTable('audit_log', {
  id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().notNull(),
  orgId: id('org_id').notNull(),
  actorType: mysqlEnum('actor_type', ['user', 'api_key', 'system']).notNull(),
  actorId: id('actor_id'),
  action: varchar('action', { length: 80 }).notNull(),
  objectType: varchar('object_type', { length: 64 }),
  recordId: id('record_id'),
  details: json('details').$type<Record<string, unknown>>(),
  ip: varchar('ip', { length: 45 }),
  at: ts('at').notNull().$defaultFn(() => new Date()),
});
