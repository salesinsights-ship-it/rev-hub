// Drizzle definitions for the tables used so far (Stage 6: tenancy, users, access, sign-in, audit;
// Stage 7: school groups and branches, contacts, leads, deals, pipelines, associations, history).
// The full approved schema lives in migrations/0000_baseline.sql; later stages add definitions here
// as they start using more tables. Property keys are what the code uses; strings are column names.
import {
  mysqlTable, char, varchar, json, datetime, boolean, mysqlEnum, bigint, text, primaryKey, int, decimal, date,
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

export const teams = mysqlTable('teams', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  name: varchar('name', { length: 120 }).notNull(),
  managerUserId: id('manager_user_id'),
});

export const teamMembers = mysqlTable('team_members', {
  orgId: id('org_id').notNull(),
  teamId: id('team_id').notNull(),
  userId: id('user_id').notNull(),
}, (t) => [primaryKey({ columns: [t.teamId, t.userId] })]);

// ---- Stage 7: CRM core ----

const money = (name: string) => decimal(name, { precision: 14, scale: 2, mode: 'number' });
/** Columns every CRM record carries (owner, custom props, origin source, who/when, recycle bin). */
const recordCols = () => ({
  ownerId: id('owner_id'),
  props: json('props').$type<Record<string, unknown>>().notNull().$defaultFn(() => ({})),
  originalSource: varchar('original_source', { length: 40 }).notNull().default('Manual'),
  originalSourceDetail: varchar('original_source_detail', { length: 255 }),
  latestSource: varchar('latest_source', { length: 40 }),
  createdBy: id('created_by'),
  updatedBy: id('updated_by'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
  deletedAt: ts('deleted_at'),
});

export const products = mysqlTable('products', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  code: varchar('code', { length: 16 }).notNull(),
  name: varchar('name', { length: 160 }).notNull(),
  isActive: boolean('is_active').notNull().default(true),
});

export const pipelines = mysqlTable('pipelines', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  productId: id('product_id').notNull(),
  name: varchar('name', { length: 120 }).notNull(),
  position: int('position').notNull().default(0),
  archivedAt: ts('archived_at'),
});

export const pipelineStages = mysqlTable('pipeline_stages', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  pipelineId: id('pipeline_id').notNull(),
  name: varchar('name', { length: 120 }).notNull(),
  position: int('position').notNull(),
  probability: decimal('probability', { precision: 5, scale: 2, mode: 'number' }).notNull().default(0),
  state: mysqlEnum('state', ['open', 'won', 'lost']).notNull().default('open'),
  requiredProperties: json('required_properties').$type<string[]>().notNull().$defaultFn(() => []),
  archivedAt: ts('archived_at'),
});

export const schoolGroups = mysqlTable('school_groups', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  headOfficeAddress: varchar('head_office_address', { length: 500 }),
  websiteDomain: varchar('website_domain', { length: 255 }),
  branchCount: int('branch_count').notNull().default(0),
  ...recordCols(),
});

export const schoolBranches = mysqlTable('school_branches', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  schoolName: varchar('school_name', { length: 255 }).notNull(),
  branchName: varchar('branch_name', { length: 255 }),
  schoolGroupId: id('school_group_id'),
  addressLine1: varchar('address_line1', { length: 255 }),
  addressLine2: varchar('address_line2', { length: 255 }),
  locality: varchar('locality', { length: 160 }),
  city: varchar('city', { length: 120 }),
  district: varchar('district', { length: 120 }),
  state: varchar('state', { length: 120 }),
  pinCode: varchar('pin_code', { length: 10 }),
  country: char('country', { length: 2 }).notNull().default('IN'),
  phone: varchar('phone_e164', { length: 20 }),
  websiteDomain: varchar('website_domain', { length: 255 }),
  board: varchar('board', { length: 40 }),
  ...recordCols(),
});

export const contacts = mysqlTable('contacts', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  firstName: varchar('first_name', { length: 120 }),
  lastName: varchar('last_name', { length: 120 }),
  email: varchar('email', { length: 320 }),
  phone: varchar('phone_e164', { length: 20 }),
  mobile: varchar('mobile_e164', { length: 20 }),
  designation: varchar('designation', { length: 80 }),
  lifecycleStage: varchar('lifecycle_stage', { length: 40 }),
  leadStatus: varchar('lead_status', { length: 40 }),
  primaryBranchId: id('primary_branch_id'),
  whatsappConsent: mysqlEnum('whatsapp_consent', ['unknown', 'opted_in', 'opted_out']).notNull().default('unknown'),
  lastActivityAt: ts('last_activity_at'),
  ...recordCols(),
});

export const leadStatuses = ['new', 'attempting', 'connected', 'qualified', 'disqualified'] as const;
export const leads = mysqlTable('leads', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  title: varchar('title', { length: 255 }).notNull(),
  contactId: id('contact_id'),
  branchId: id('branch_id'),
  productId: id('product_id'),
  status: mysqlEnum('status', leadStatuses).notNull().default('new'),
  disqualifyReason: varchar('disqualify_reason', { length: 255 }),
  convertedDealId: id('converted_deal_id'),
  convertedAt: ts('converted_at'),
  ...recordCols(),
});

export const deals = mysqlTable('deals', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  pipelineId: id('pipeline_id').notNull(),
  stageId: id('stage_id').notNull(),
  amount: money('amount'),
  currency: char('currency', { length: 3 }).notNull().default('INR'),
  amountInr: money('amount_inr'),
  quantity: int('quantity'),
  closeDate: date('close_date', { mode: 'string' }),
  probability: decimal('probability', { precision: 5, scale: 2, mode: 'number' }),
  lostReason: varchar('lost_reason', { length: 255 }),
  stageEnteredAt: ts('stage_entered_at').notNull().$defaultFn(() => new Date()),
  closedAt: ts('closed_at'),
  ...recordCols(),
});

export const associationTypes = mysqlTable('association_types', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  fromType: varchar('from_type', { length: 64 }).notNull(),
  toType: varchar('to_type', { length: 64 }).notNull(),
  label: varchar('label', { length: 80 }).notNull(),
  inverseLabel: varchar('inverse_label', { length: 80 }).notNull(),
  maxPerFrom: int('max_per_from'),
  isSystem: boolean('is_system').notNull().default(false),
});

export const associations = mysqlTable('associations', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  associationTypeId: id('association_type_id').notNull(),
  fromType: varchar('from_type', { length: 64 }).notNull(),
  fromId: id('from_id').notNull(),
  toType: varchar('to_type', { length: 64 }).notNull(),
  toId: id('to_id').notNull(),
  isPrimary: boolean('is_primary').notNull().default(false),
  createdBy: id('created_by'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  deletedAt: ts('deleted_at'),
});

export const propertyHistory = mysqlTable('property_history', {
  id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().notNull(),
  orgId: id('org_id').notNull(),
  objectType: varchar('object_type', { length: 64 }).notNull(),
  recordId: id('record_id').notNull(),
  propertyKey: varchar('property_key', { length: 64 }).notNull(),
  oldValue: json('old_value'),
  newValue: json('new_value'),
  changedBy: id('changed_by'),
  changeSource: mysqlEnum('change_source', ['ui', 'import', 'workflow', 'api', 'agent', 'system']).notNull(),
  changedAt: ts('changed_at').notNull().$defaultFn(() => new Date()),
});

export const dealStageHistory = mysqlTable('deal_stage_history', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  dealId: id('deal_id').notNull(),
  pipelineId: id('pipeline_id').notNull(),
  fromStageId: id('from_stage_id'),
  toStageId: id('to_stage_id').notNull(),
  enteredAt: ts('entered_at').notNull().$defaultFn(() => new Date()),
  exitedAt: ts('exited_at'),
  changedBy: id('changed_by'),
});

// ---- Stage 7 (continued): tasks, saved views, import and export ----

export const objectTypes = mysqlTable('object_types', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  key: varchar('key', { length: 64 }).notNull(),
  singular: varchar('singular', { length: 80 }).notNull(),
  plural: varchar('plural', { length: 80 }).notNull(),
});

export const activities = mysqlTable('activities', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  type: mysqlEnum('type', ['note', 'call', 'meeting', 'email', 'whatsapp', 'task']).notNull(),
  subject: varchar('subject', { length: 500 }),
  body: text('body'),
  occurredAt: ts('occurred_at'),
  dueAt: ts('due_at'),
  status: varchar('status', { length: 40 }),
  priority: mysqlEnum('priority', ['low', 'normal', 'high']),
  ownerId: id('owner_id'),
  metadata: json('metadata').$type<Record<string, unknown>>(),
  createdBy: id('created_by'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
  deletedAt: ts('deleted_at'),
});

export const activityLinks = mysqlTable('activity_links', {
  orgId: id('org_id').notNull(),
  activityId: id('activity_id').notNull(),
  objectType: varchar('object_type', { length: 64 }).notNull(),
  recordId: id('record_id').notNull(),
}, (t) => [primaryKey({ columns: [t.activityId, t.objectType, t.recordId] })]);

export const savedViews = mysqlTable('saved_views', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  objectTypeId: id('object_type_id').notNull(),
  ownerId: id('owner_id'),
  teamId: id('team_id'),
  visibility: mysqlEnum('visibility', ['private', 'team', 'everyone']).notNull().default('private'),
  name: varchar('name', { length: 160 }).notNull(),
  viewColumns: json('view_columns').$type<string[]>().notNull(),
  filter: json('filter').$type<Record<string, string>>(),
  sort: json('sort').$type<{ key: string; dir: 'asc' | 'desc' }>(),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const imports = mysqlTable('imports', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  objectTypeId: id('object_type_id').notNull(),
  fileKey: varchar('file_key', { length: 500 }).notNull(),
  fileName: varchar('file_name', { length: 255 }).notNull(),
  mapping: json('mapping').$type<Record<string, string>>().notNull(),
  mode: mysqlEnum('mode', ['create', 'update', 'both']).notNull().default('both'),
  matchOn: varchar('match_on', { length: 64 }),
  status: mysqlEnum('status', ['pending', 'running', 'done', 'failed', 'undone']).notNull().default('pending'),
  rowsTotal: int('rows_total').notNull().default(0),
  rowsCreated: int('rows_created').notNull().default(0),
  rowsUpdated: int('rows_updated').notNull().default(0),
  rowsFailed: int('rows_failed').notNull().default(0),
  undoUntil: ts('undo_until'),
  createdBy: id('created_by'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
});

export const importErrors = mysqlTable('import_errors', {
  id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
  orgId: id('org_id').notNull(),
  importId: id('import_id').notNull(),
  rowNo: int('row_no').notNull(),
  errors: json('errors').$type<string[]>().notNull(),
});

export const exportsLog = mysqlTable('exports', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  objectTypeId: id('object_type_id').notNull(),
  filter: json('filter').$type<Record<string, unknown>>(),
  rowCount: int('row_count'),
  fileKey: varchar('file_key', { length: 500 }),
  createdBy: id('created_by'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
});
