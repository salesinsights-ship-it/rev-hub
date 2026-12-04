// Drizzle definitions for the tables used so far (Stage 6: tenancy, users, access, sign-in, audit;
// Stage 7: school groups and branches, contacts, leads, deals, pipelines, associations, history).
// The full approved schema (PostgreSQL) lives in migrations/0000_baseline.sql; later stages add definitions here
// as they start using more tables. Property keys are what the code uses; strings are column names.
import {
  pgTable, char, varchar, jsonb, timestamp, boolean, bigint, text, primaryKey, integer, numeric, date, customType,
} from 'drizzle-orm/pg-core';

const id = (name = 'id') => varchar(name, { length: 36 });
const ts = (name: string) => timestamp(name, { mode: 'date', precision: 3, withTimezone: true });
/** Text that ignores letter case when compared or kept unique (PostgreSQL citext), like MySQL's default collation. */
const citext = customType<{ data: string }>({ dataType: () => 'citext' });
/** A fixed list of values: a VARCHAR column with a CHECK in the migration, typed here. */
const oneOf = <const T extends readonly [string, ...string[]]>(name: string, values: T) => varchar(name, { length: 16, enum: values as unknown as [T[number], ...T[number][]] });
const json = jsonb;

export const organizations = pgTable('organizations', {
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
export const users = pgTable('users', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  email: citext('email').notNull(),
  name: varchar('name', { length: 200 }).notNull(),
  googleSub: varchar('google_sub', { length: 64 }),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: varchar('image_url', { length: 1000 }),
  status: oneOf('status', ['invited', 'active', 'deactivated']).notNull().default('invited'),
  lastLoginAt: ts('last_login_at'),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const roles = pgTable('roles', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  name: citext('name').notNull(),
  isSystem: boolean('is_system').notNull(),
});

export const rolePermissions = pgTable('role_permissions', {
  orgId: id('org_id').notNull(),
  roleId: id('role_id').notNull(),
  objectKey: varchar('object_key', { length: 64 }).notNull(),
  action: oneOf('action', ['view', 'create', 'edit', 'delete', 'bulk_edit', 'import', 'export', 'manage']).notNull(),
  scope: oneOf('scope', ['all', 'team', 'own', 'none']).notNull(),
}, (t) => [primaryKey({ columns: [t.roleId, t.objectKey, t.action] })]);

export const userRoles = pgTable('user_roles', {
  orgId: id('org_id').notNull(),
  userId: id('user_id').primaryKey(),
  roleId: id('role_id').notNull(),
});

// Better Auth "session", "account" and "verification" models.
export const authSessions = pgTable('auth_sessions', {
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

export const authAccounts = pgTable('auth_accounts', {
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
  password: text('password'), // scrypt hash (Better Auth default) on provider_id = 'credential' rows only
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const authVerifications = pgTable('auth_verifications', {
  id: id().primaryKey(),
  identifier: varchar('identifier', { length: 320 }).notNull(),
  value: varchar('value', { length: 500 }).notNull(),
  expiresAt: ts('expires_at').notNull(),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

/** Sign-in rate-limit counters, shared by every copy of the API (see rate-limits.ts). Not per organisation:
 *  they are keyed by address and path, before anyone is signed in. */
export const authRateLimits = pgTable('auth_rate_limits', {
  key: varchar('key', { length: 512 }).primaryKey(),
  count: integer('count').notNull(),
  lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
});

export const loginEvents = pgTable('login_events', {
  id: bigint('id', { mode: 'number' }).generatedByDefaultAsIdentity().primaryKey(),
  orgId: id('org_id').notNull(),
  userId: id('user_id'),
  email: varchar('email', { length: 320 }),
  ip: varchar('ip', { length: 45 }),
  userAgent: varchar('user_agent', { length: 500 }),
  success: boolean('success').notNull(),
  at: ts('at').notNull().$defaultFn(() => new Date()),
});

export const auditLog = pgTable('audit_log', {
  id: bigint('id', { mode: 'number' }).generatedByDefaultAsIdentity().notNull(),
  orgId: id('org_id').notNull(),
  actorType: oneOf('actor_type', ['user', 'api_key', 'system']).notNull(),
  actorId: id('actor_id'),
  action: varchar('action', { length: 80 }).notNull(),
  objectType: varchar('object_type', { length: 64 }),
  recordId: id('record_id'),
  details: json('details').$type<Record<string, unknown>>(),
  ip: varchar('ip', { length: 45 }),
  at: ts('at').notNull().$defaultFn(() => new Date()),
});

export const teams = pgTable('teams', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  name: citext('name').notNull(),
  managerUserId: id('manager_user_id'),
});

export const teamMembers = pgTable('team_members', {
  orgId: id('org_id').notNull(),
  teamId: id('team_id').notNull(),
  userId: id('user_id').notNull(),
}, (t) => [primaryKey({ columns: [t.teamId, t.userId] })]);

// ---- Stage 7: CRM core ----

const money = (name: string) => numeric(name, { precision: 14, scale: 2, mode: 'number' });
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

export const products = pgTable('products', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  code: citext('code').notNull(),
  name: varchar('name', { length: 160 }).notNull(),
  isActive: boolean('is_active').notNull().default(true),
});

export const pipelines = pgTable('pipelines', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  productId: id('product_id').notNull(),
  name: citext('name').notNull(),
  position: integer('position').notNull().default(0),
  archivedAt: ts('archived_at'),
});

export const pipelineStages = pgTable('pipeline_stages', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  pipelineId: id('pipeline_id').notNull(),
  name: varchar('name', { length: 120 }).notNull(),
  position: integer('position').notNull(),
  probability: numeric('probability', { precision: 5, scale: 2, mode: 'number' }).notNull().default(0),
  state: oneOf('state', ['open', 'won', 'lost']).notNull().default('open'),
  requiredProperties: json('required_properties').$type<string[]>().notNull().$defaultFn(() => []),
  archivedAt: ts('archived_at'),
});

export const schoolGroups = pgTable('school_groups', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  headOfficeAddress: varchar('head_office_address', { length: 500 }),
  websiteDomain: varchar('website_domain', { length: 255 }),
  branchCount: integer('branch_count').notNull().default(0),
  ...recordCols(),
});

export const schoolBranches = pgTable('school_branches', {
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

export const contacts = pgTable('contacts', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  firstName: varchar('first_name', { length: 120 }),
  lastName: varchar('last_name', { length: 120 }),
  email: citext('email'),
  phone: varchar('phone_e164', { length: 20 }),
  mobile: varchar('mobile_e164', { length: 20 }),
  designation: varchar('designation', { length: 80 }),
  lifecycleStage: varchar('lifecycle_stage', { length: 40 }),
  leadStatus: varchar('lead_status', { length: 40 }),
  primaryBranchId: id('primary_branch_id'),
  whatsappConsent: oneOf('whatsapp_consent', ['unknown', 'opted_in', 'opted_out']).notNull().default('unknown'),
  lastActivityAt: ts('last_activity_at'),
  ...recordCols(),
});

export const leadStatuses = ['new', 'attempting', 'connected', 'qualified', 'disqualified'] as const;
export const leads = pgTable('leads', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  title: varchar('title', { length: 255 }).notNull(),
  contactId: id('contact_id'),
  branchId: id('branch_id'),
  productId: id('product_id'),
  status: oneOf('status', leadStatuses).notNull().default('new'),
  disqualifyReason: varchar('disqualify_reason', { length: 255 }),
  convertedDealId: id('converted_deal_id'),
  convertedAt: ts('converted_at'),
  ...recordCols(),
});

export const deals = pgTable('deals', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  pipelineId: id('pipeline_id').notNull(),
  stageId: id('stage_id').notNull(),
  amount: money('amount'),
  currency: char('currency', { length: 3 }).notNull().default('INR'),
  amountInr: money('amount_inr'),
  quantity: integer('quantity'),
  closeDate: date('close_date', { mode: 'string' }),
  probability: numeric('probability', { precision: 5, scale: 2, mode: 'number' }),
  lostReason: varchar('lost_reason', { length: 255 }),
  stageEnteredAt: ts('stage_entered_at').notNull().$defaultFn(() => new Date()),
  closedAt: ts('closed_at'),
  ...recordCols(),
});

export const associationTypes = pgTable('association_types', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  fromType: varchar('from_type', { length: 64 }).notNull(),
  toType: varchar('to_type', { length: 64 }).notNull(),
  label: citext('label').notNull(),
  inverseLabel: varchar('inverse_label', { length: 80 }).notNull(),
  maxPerFrom: integer('max_per_from'),
  isSystem: boolean('is_system').notNull().default(false),
});

export const associations = pgTable('associations', {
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

export const propertyHistory = pgTable('property_history', {
  id: bigint('id', { mode: 'number' }).generatedByDefaultAsIdentity().notNull(),
  orgId: id('org_id').notNull(),
  objectType: varchar('object_type', { length: 64 }).notNull(),
  recordId: id('record_id').notNull(),
  propertyKey: varchar('property_key', { length: 64 }).notNull(),
  oldValue: json('old_value'),
  newValue: json('new_value'),
  changedBy: id('changed_by'),
  changeSource: oneOf('change_source', ['ui', 'import', 'workflow', 'api', 'agent', 'system']).notNull(),
  changedAt: ts('changed_at').notNull().$defaultFn(() => new Date()),
});

export const dealStageHistory = pgTable('deal_stage_history', {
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

export const objectTypes = pgTable('object_types', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  key: varchar('key', { length: 64 }).notNull(),
  singular: varchar('singular', { length: 80 }).notNull(),
  plural: varchar('plural', { length: 80 }).notNull(),
});

export const activities = pgTable('activities', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  type: oneOf('type', ['note', 'call', 'meeting', 'email', 'whatsapp', 'task']).notNull(),
  subject: varchar('subject', { length: 500 }),
  body: text('body'),
  occurredAt: ts('occurred_at'),
  dueAt: ts('due_at'),
  status: varchar('status', { length: 40 }),
  priority: oneOf('priority', ['low', 'normal', 'high']),
  ownerId: id('owner_id'),
  direction: oneOf('direction', ['inbound', 'outbound']),
  outcome: varchar('outcome', { length: 80 }),
  durationSeconds: integer('duration_seconds'),
  externalId: varchar('external_id', { length: 255 }),
  metadata: json('metadata').$type<Record<string, unknown>>(),
  createdBy: id('created_by'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
  deletedAt: ts('deleted_at'),
});

export const activityLinks = pgTable('activity_links', {
  orgId: id('org_id').notNull(),
  activityId: id('activity_id').notNull(),
  objectType: varchar('object_type', { length: 64 }).notNull(),
  recordId: id('record_id').notNull(),
}, (t) => [primaryKey({ columns: [t.activityId, t.objectType, t.recordId] })]);

export const savedViews = pgTable('saved_views', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  objectTypeId: id('object_type_id').notNull(),
  ownerId: id('owner_id'),
  teamId: id('team_id'),
  visibility: oneOf('visibility', ['private', 'team', 'everyone']).notNull().default('private'),
  name: varchar('name', { length: 160 }).notNull(),
  viewColumns: json('view_columns').$type<string[]>().notNull(),
  filter: json('filter').$type<Record<string, string>>(),
  sort: json('sort').$type<{ key: string; dir: 'asc' | 'desc' }>(),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const imports = pgTable('imports', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  objectTypeId: id('object_type_id').notNull(),
  fileKey: varchar('file_key', { length: 500 }).notNull(),
  fileName: varchar('file_name', { length: 255 }).notNull(),
  mapping: json('mapping').$type<Record<string, string>>().notNull(),
  mode: oneOf('mode', ['create', 'update', 'both']).notNull().default('both'),
  matchOn: varchar('match_on', { length: 64 }),
  status: oneOf('status', ['pending', 'running', 'done', 'failed', 'undone']).notNull().default('pending'),
  rowsTotal: integer('rows_total').notNull().default(0),
  rowsCreated: integer('rows_created').notNull().default(0),
  rowsUpdated: integer('rows_updated').notNull().default(0),
  rowsFailed: integer('rows_failed').notNull().default(0),
  undoUntil: ts('undo_until'),
  createdBy: id('created_by'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
});

export const importErrors = pgTable('import_errors', {
  id: bigint('id', { mode: 'number' }).generatedByDefaultAsIdentity().primaryKey(),
  orgId: id('org_id').notNull(),
  importId: id('import_id').notNull(),
  rowNo: integer('row_no').notNull(),
  errors: json('errors').$type<string[]>().notNull(),
});

export const exportsLog = pgTable('exports', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  objectTypeId: id('object_type_id').notNull(),
  filter: json('filter').$type<Record<string, unknown>>(),
  rowCount: integer('row_count'),
  fileKey: varchar('file_key', { length: 500 }),
  createdBy: id('created_by'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
});

// ---- Custom fields (property_definitions, from the baseline) and saved reports ----

export const propertyDefinitions = pgTable('property_definitions', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  objectTypeId: id('object_type_id').notNull(),
  key: varchar('key', { length: 64 }).notNull(),
  label: varchar('label', { length: 160 }).notNull(),
  fieldType: varchar('field_type', { length: 16 }).notNull(),
  storage: varchar('storage', { length: 16 }).notNull().default('props'),
  options: json('options').$type<string[]>(),
  helpText: varchar('help_text', { length: 500 }),
  isRequired: boolean('is_required').notNull().default(false),
  position: integer('position').notNull().default(0),
  archivedAt: ts('archived_at'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const reports = pgTable('reports', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  name: varchar('name', { length: 160 }).notNull(),
  description: varchar('description', { length: 500 }),
  objectKey: varchar('object_key', { length: 64 }).notNull(),
  definition: json('definition').$type<Record<string, unknown>>().notNull(),
  ownerId: id('owner_id').notNull(),
  visibility: oneOf('visibility', ['private', 'everyone']).notNull().default('private'),
  position: integer('position').notNull().default(0),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
  deletedAt: ts('deleted_at'),
});

// ---- Email templates (migration 0005) ----

export const emailTemplates = pgTable('email_templates', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  name: varchar('name', { length: 120 }).notNull(),
  subject: varchar('subject', { length: 300 }).notNull(),
  body: text('body').notNull(),
  /** 'email' or 'whatsapp' (migration 0007). A WhatsApp template has subject ''. */
  channel: oneOf('channel', ['email', 'whatsapp']).notNull().default('email'),
  metaTemplateName: varchar('meta_template_name', { length: 512 }),
  metaLanguage: varchar('meta_language', { length: 16 }),
  metaVariables: json('meta_variables').$type<string[]>(),
  createdBy: id('created_by').notNull(),
  updatedBy: id('updated_by'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
  deletedAt: ts('deleted_at'),
});

// ---- Email sending (migration 0006) ----

export const emailAccounts = pgTable('email_accounts', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  email: citext('email').notNull(),
  displayName: varchar('display_name', { length: 120 }).notNull(),
  secretSealed: text('secret_sealed'),
  dailyLimit: integer('daily_limit').notNull().default(200),
  status: oneOf('status', ['needs_setup', 'active', 'error', 'paused']).notNull().default('needs_setup'),
  lastError: varchar('last_error', { length: 1000 }),
  imapUidValidity: bigint('imap_uid_validity', { mode: 'number' }),
  imapLastUid: bigint('imap_last_uid', { mode: 'number' }),
  repliesCheckedAt: ts('replies_checked_at'),
  createdBy: id('created_by').notNull(),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
  deletedAt: ts('deleted_at'),
});

export const emailBatches = pgTable('email_batches', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  status: oneOf('status', ['draft', 'sending', 'done', 'cancelled']).notNull().default('draft'),
  templateId: id('template_id'),
  accountId: id('account_id'),
  subject: varchar('subject', { length: 300 }),
  body: text('body'),
  useOtherEmails: boolean('use_other_emails').notNull().default(false),
  selectedCount: integer('selected_count').notNull().default(0),
  createdBy: id('created_by').notNull(),
  startedAt: ts('started_at'),
  finishedAt: ts('finished_at'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const emailMessages = pgTable('email_messages', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  batchId: id('batch_id').notNull(),
  contactId: id('contact_id').notNull(),
  toEmail: citext('to_email'),
  status: oneOf('status', ['selected', 'skipped', 'queued', 'sending', 'sent', 'failed', 'cancelled']).notNull().default('selected'),
  skipReason: varchar('skip_reason', { length: 32 }),
  attempts: integer('attempts').notNull().default(0),
  lockedUntil: ts('locked_until'),
  error: varchar('error', { length: 1000 }),
  messageId: varchar('message_id', { length: 255 }),
  activityId: id('activity_id'),
  sentAt: ts('sent_at'),
  repliedAt: ts('replied_at'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
});

export const emailSuppressions = pgTable('email_suppressions', {
  orgId: id('org_id').notNull(),
  email: citext('email').notNull(),
  reason: oneOf('reason', ['unsubscribed', 'bounced', 'manual']).notNull(),
  source: varchar('source', { length: 255 }),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
}, (t) => [primaryKey({ columns: [t.orgId, t.email] })]);

// ---- WhatsApp (whatsapp_messages from 0000, the rest from migration 0007) ----

export const whatsappSenders = pgTable('whatsapp_senders', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  kind: oneOf('kind', ['phone', 'cloud_api']).notNull(),
  label: varchar('label', { length: 120 }).notNull(),
  phone: varchar('phone_e164', { length: 20 }).notNull(),
  dailyLimit: integer('daily_limit').notNull().default(30),
  status: oneOf('status', ['needs_setup', 'active', 'error', 'paused']).notNull().default('active'),
  lastError: varchar('last_error', { length: 1000 }),
  phoneNumberId: varchar('phone_number_id', { length: 64 }),
  wabaId: varchar('waba_id', { length: 64 }),
  secretSealed: text('secret_sealed'),
  createdBy: id('created_by').notNull(),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
  deletedAt: ts('deleted_at'),
});

export const whatsappBatches = pgTable('whatsapp_batches', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  status: oneOf('status', ['draft', 'sending', 'done', 'cancelled']).notNull().default('draft'),
  templateId: id('template_id'),
  senderId: id('sender_id'),
  body: text('body'),
  metaTemplateName: varchar('meta_template_name', { length: 512 }),
  metaLanguage: varchar('meta_language', { length: 16 }),
  metaVariables: json('meta_variables').$type<string[]>(),
  selectedCount: integer('selected_count').notNull().default(0),
  createdBy: id('created_by').notNull(),
  startedAt: ts('started_at'),
  finishedAt: ts('finished_at'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const whatsappBatchItems = pgTable('whatsapp_batch_items', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  batchId: id('batch_id').notNull(),
  contactId: id('contact_id').notNull(),
  toPhone: varchar('to_phone', { length: 20 }),
  status: oneOf('status', ['selected', 'skipped', 'queued', 'opened', 'sending', 'sent', 'failed', 'cancelled']).notNull().default('selected'),
  skipReason: varchar('skip_reason', { length: 32 }),
  attempts: integer('attempts').notNull().default(0),
  lockedUntil: ts('locked_until'),
  error: varchar('error', { length: 1000 }),
  whatsappMessageId: id('whatsapp_message_id'),
  activityId: id('activity_id'),
  openedAt: ts('opened_at'),
  sentAt: ts('sent_at'),
  repliedAt: ts('replied_at'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
});

export const whatsappSuppressions = pgTable('whatsapp_suppressions', {
  orgId: id('org_id').notNull(),
  phone: varchar('phone_e164', { length: 20 }).notNull(),
  reason: oneOf('reason', ['opted_out', 'not_on_whatsapp', 'manual']).notNull(),
  source: varchar('source', { length: 255 }),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
}, (t) => [primaryKey({ columns: [t.orgId, t.phone] })]);

/** Every WhatsApp message sent or received (baseline table): Meta's id and the delivery status live here. */
export const whatsappMessages = pgTable('whatsapp_messages', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  contactId: id('contact_id'),
  activityId: id('activity_id'),
  direction: oneOf('direction', ['inbound', 'outbound']).notNull(),
  phone: varchar('phone_e164', { length: 20 }).notNull(),
  body: text('body'),
  mediaUrl: varchar('media_url', { length: 1000 }),
  templateName: varchar('template_name', { length: 120 }),
  variables: json('variables').$type<unknown>(),
  crmMessageId: id('crm_message_id'),
  vendorMessageId: varchar('vendor_message_id', { length: 255 }),
  status: oneOf('status', ['queued', 'sent', 'delivered', 'read', 'failed', 'received']).notNull().default('queued'),
  statusAt: ts('status_at'),
  error: varchar('error', { length: 1000 }),
  attempts: integer('attempts').notNull().default(0),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
});

// ---- Custom integrations (migration 0003): event log, integrations, job queue, execution history ----

/** The CRM's event log: one row per change integrations can react to, written in the same transaction as the change. */
export const outboxEvents = pgTable('outbox_events', {
  id: bigint('id', { mode: 'number' }).generatedByDefaultAsIdentity().notNull(),
  orgId: id('org_id').notNull(),
  type: varchar('type', { length: 64 }).notNull(),
  objectType: varchar('object_type', { length: 64 }),
  recordId: id('record_id'),
  payload: json('payload').$type<Record<string, unknown>>().notNull(),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  processedAt: ts('processed_at'),
});

export const integrationKinds = ['webhook_out', 'webhook_in', 'api'] as const;
export const customIntegrations = pgTable('custom_integrations', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  kind: oneOf('kind', integrationKinds).notNull(),
  name: varchar('name', { length: 200 }).notNull(),
  description: varchar('description', { length: 2000 }),
  status: oneOf('status', ['draft', 'active', 'paused']).notNull().default('draft'),
  config: json('config').$type<Record<string, unknown>>().notNull(),
  secretsSealed: text('secrets_sealed'),
  secretHints: json('secret_hints').$type<Record<string, string>>().notNull(),
  publicKey: varchar('public_key', { length: 64 }),
  lastExecutedAt: ts('last_executed_at'),
  successCount: integer('success_count').notNull().default(0),
  failureCount: integer('failure_count').notNull().default(0),
  createdBy: id('created_by'),
  updatedBy: id('updated_by'),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const jobStatuses = ['pending', 'running', 'retrying', 'done', 'dead', 'cancelled'] as const;
export const integrationJobs = pgTable('integration_jobs', {
  id: bigint('id', { mode: 'number' }).generatedByDefaultAsIdentity().notNull(),
  orgId: id('org_id').notNull(),
  integrationId: id('integration_id'),
  kind: varchar('kind', { length: 32 }).notNull(),
  payload: json('payload').$type<Record<string, unknown>>().notNull(),
  status: oneOf('status', jobStatuses).notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(8),
  runAt: ts('run_at').notNull().$defaultFn(() => new Date()),
  lockedUntil: ts('locked_until'),
  lastError: varchar('last_error', { length: 2000 }),
  idempotencyKey: varchar('idempotency_key', { length: 200 }),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: ts('updated_at').notNull().$defaultFn(() => new Date()),
});

export const executionStatuses = ['pending', 'processing', 'success', 'failed', 'retrying', 'abandoned'] as const;
export const integrationExecutions = pgTable('integration_executions', {
  id: id().primaryKey(),
  orgId: id('org_id').notNull(),
  integrationId: id('integration_id').notNull(),
  jobId: bigint('job_id', { mode: 'number' }),
  direction: oneOf('direction', ['out', 'in']).notNull(),
  eventType: varchar('event_type', { length: 64 }),
  eventId: bigint('event_id', { mode: 'number' }),
  isTest: boolean('is_test').notNull().default(false),
  method: varchar('method', { length: 8 }),
  url: varchar('url', { length: 2000 }),
  request: json('request').$type<Record<string, unknown>>(),
  responseStatus: integer('response_status'),
  response: json('response').$type<Record<string, unknown>>(),
  durationMs: integer('duration_ms'),
  attempt: integer('attempt').notNull().default(1),
  status: oneOf('status', executionStatuses).notNull(),
  error: varchar('error', { length: 2000 }),
  createdAt: ts('created_at').notNull().$defaultFn(() => new Date()),
  finishedAt: ts('finished_at'),
});
