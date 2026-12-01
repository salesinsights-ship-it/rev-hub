-- 0000_baseline (PostgreSQL): the approved Stage 4 schema (55 tables) and starting configuration.
-- Ported in Dec 2026 from the earlier MySQL migrations 0000 to 0002, and equal to their end state.
-- Do not edit a file once it has run anywhere; add a new numbered file instead.
--
-- Notes on the port:
--  * Ids stay VARCHAR(36) strings made by the app (UUIDv7), as before.
--  * Emails and the names that must be unique ignore letter case (CITEXT), as MySQL's collation did.
--  * updated_at is kept current by a trigger, in place of MySQL's ON UPDATE CURRENT_TIMESTAMP.
--  * Fixed lists of values (MySQL ENUM) are VARCHAR columns with a CHECK.
--  * "Unique among live rows" rules use partial unique indexes instead of generated columns.
--  * Name search uses trigram indexes (pg_trgm) instead of MySQL FULLTEXT.

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE OR REPLACE FUNCTION crm_touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Like MySQL ON UPDATE: only when the row really changed and the statement did not set updated_at itself.
  IF NEW IS DISTINCT FROM OLD AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
    NEW.updated_at := CURRENT_TIMESTAMP(3);
  END IF;
  RETURN NEW;
END;
$$;

-- ===== Tenancy, users and access =====================================

CREATE TABLE IF NOT EXISTS organizations (
  id                     VARCHAR(36) NOT NULL,
  name                   VARCHAR(200) NOT NULL,
  allowed_email_domains  JSONB NOT NULL DEFAULT '[]'::jsonb,
  settings               JSONB NOT NULL DEFAULT '{}'::jsonb,
  timezone               VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  base_currency          CHAR(3) NOT NULL DEFAULT 'INR',
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
);
CREATE OR REPLACE TRIGGER trg_organizations_updated_at BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS users (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  email                  CITEXT NOT NULL, -- case-insensitive collation
  name                   VARCHAR(200) NOT NULL,
  google_sub             VARCHAR(64) NULL,
  email_verified         BOOLEAN NOT NULL DEFAULT FALSE,
  image_url              VARCHAR(1000) NULL,
  status                 VARCHAR(16) NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','active','deactivated')),
  last_login_at          TIMESTAMPTZ(3) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_users_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_users_email UNIQUE (org_id, email),
  CONSTRAINT uq_users_google UNIQUE (google_sub),
  CONSTRAINT fk_users_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);
CREATE OR REPLACE TRIGGER trg_users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS teams (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  name                   CITEXT NOT NULL,
  manager_user_id        VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_teams_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_teams_name UNIQUE (org_id, name),
  CONSTRAINT fk_teams_org FOREIGN KEY (org_id) REFERENCES organizations (id),
  CONSTRAINT fk_teams_manager FOREIGN KEY (org_id, manager_user_id) REFERENCES users (org_id, id)
);
CREATE OR REPLACE TRIGGER trg_teams_updated_at BEFORE UPDATE ON teams FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS team_members (
  org_id                 VARCHAR(36) NOT NULL,
  team_id                VARCHAR(36) NOT NULL,
  user_id                VARCHAR(36) NOT NULL,
  PRIMARY KEY (team_id, user_id),
  CONSTRAINT fk_tm_team FOREIGN KEY (org_id, team_id) REFERENCES teams (org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_tm_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_team_members_user ON team_members (org_id, user_id);

CREATE TABLE IF NOT EXISTS roles (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  name                   CITEXT NOT NULL,
  is_system              BOOLEAN NOT NULL DEFAULT FALSE,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_roles_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_roles_name UNIQUE (org_id, name),
  CONSTRAINT fk_roles_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);
CREATE OR REPLACE TRIGGER trg_roles_updated_at BEFORE UPDATE ON roles FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

-- One row per role, record type and action (section 6).
CREATE TABLE IF NOT EXISTS role_permissions (
  org_id                 VARCHAR(36) NOT NULL,
  role_id                VARCHAR(36) NOT NULL,
  object_key             VARCHAR(64) NOT NULL, -- contact, school_branch, deal, ... or '*'
  action                 VARCHAR(16) NOT NULL CHECK (action IN ('view','create','edit','delete','bulk_edit','import','export','manage')),
  scope                  VARCHAR(16) NOT NULL CHECK (scope IN ('all','team','own','none')),
  PRIMARY KEY (role_id, object_key, action),
  CONSTRAINT fk_rp_role FOREIGN KEY (org_id, role_id) REFERENCES roles (org_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_roles (
  org_id                 VARCHAR(36) NOT NULL,
  user_id                VARCHAR(36) NOT NULL,
  role_id                VARCHAR(36) NOT NULL,
  PRIMARY KEY (user_id), -- exactly one role per user
  CONSTRAINT fk_ur_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_ur_role FOREIGN KEY (org_id, role_id) REFERENCES roles (org_id, id)
);

-- Better Auth tables (column names follow Better Auth, org_id added).
CREATE TABLE IF NOT EXISTS auth_sessions (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  user_id                VARCHAR(36) NOT NULL,
  token                  VARCHAR(255) NOT NULL,
  expires_at             TIMESTAMPTZ(3) NOT NULL,
  ip_address             VARCHAR(45) NULL,
  user_agent             VARCHAR(500) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_auth_sessions_token UNIQUE (token),
  CONSTRAINT fk_as_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_auth_sessions_user ON auth_sessions (org_id, user_id);
CREATE OR REPLACE TRIGGER trg_auth_sessions_updated_at BEFORE UPDATE ON auth_sessions FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS auth_accounts (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  user_id                VARCHAR(36) NOT NULL,
  account_id             VARCHAR(255) NOT NULL,
  provider_id            VARCHAR(64) NOT NULL, -- 'google'
  access_token           TEXT NULL, -- encrypted by the app
  refresh_token          TEXT NULL, -- encrypted by the app
  id_token               TEXT NULL,
  access_token_expires_at TIMESTAMPTZ(3) NULL,
  refresh_token_expires_at TIMESTAMPTZ(3) NULL,
  scope                  VARCHAR(2000) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_auth_accounts UNIQUE (provider_id, account_id),
  CONSTRAINT fk_aa_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);
CREATE OR REPLACE TRIGGER trg_auth_accounts_updated_at BEFORE UPDATE ON auth_accounts FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS auth_verifications (
  id                     VARCHAR(36) NOT NULL,
  identifier             VARCHAR(320) NOT NULL,
  value                  VARCHAR(500) NOT NULL,
  expires_at             TIMESTAMPTZ(3) NOT NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS ix_auth_verifications_identifier ON auth_verifications (identifier);
CREATE OR REPLACE TRIGGER trg_auth_verifications_updated_at BEFORE UPDATE ON auth_verifications FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS login_events (
  id                     BIGINT GENERATED BY DEFAULT AS IDENTITY,
  org_id                 VARCHAR(36) NOT NULL,
  user_id                VARCHAR(36) NULL,
  email                  VARCHAR(320) NULL,
  ip                     VARCHAR(45) NULL,
  user_agent             VARCHAR(500) NULL,
  country                CHAR(2) NULL,
  success                BOOLEAN NOT NULL,
  at                     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS ix_login_events_user ON login_events (org_id, user_id, at);

CREATE TABLE IF NOT EXISTS api_keys (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  name                   VARCHAR(120) NOT NULL,
  key_hash               CHAR(64) NOT NULL, -- SHA-256, the key itself is never stored
  key_prefix             VARCHAR(12) NOT NULL, -- shown in the UI to tell keys apart
  scopes                 JSONB NOT NULL DEFAULT '[]'::jsonb,
  expires_at             TIMESTAMPTZ(3) NULL,
  last_used_at           TIMESTAMPTZ(3) NULL,
  revoked_at             TIMESTAMPTZ(3) NULL,
  created_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_api_keys_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_api_keys_hash UNIQUE (key_hash),
  CONSTRAINT fk_api_keys_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);

CREATE TABLE IF NOT EXISTS policy_acceptances (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  user_id                VARCHAR(36) NOT NULL,
  policy_key             VARCHAR(64) NOT NULL,
  version                VARCHAR(32) NOT NULL,
  accepted_at            TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_policy_acceptances UNIQUE (user_id, policy_key, version),
  CONSTRAINT fk_pa_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id)
);

-- ===== Metadata (the engine's configuration) ==========================

CREATE TABLE IF NOT EXISTS object_types (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  "key"                  VARCHAR(64) NOT NULL, -- contact, school_branch, school_group, product, lead, deal, task, or custom
  singular               VARCHAR(80) NOT NULL,
  plural                 VARCHAR(80) NOT NULL,
  is_custom              BOOLEAN NOT NULL DEFAULT FALSE,
  display_property       VARCHAR(64) NOT NULL DEFAULT 'name',
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_object_types_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_object_types_key UNIQUE (org_id, "key"),
  CONSTRAINT fk_ot_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);
CREATE OR REPLACE TRIGGER trg_object_types_updated_at BEFORE UPDATE ON object_types FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS property_groups (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  object_type_id         VARCHAR(36) NOT NULL,
  name                   CITEXT NOT NULL,
  position               INT NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  CONSTRAINT uq_property_groups_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_property_groups_name UNIQUE (org_id, object_type_id, name),
  CONSTRAINT fk_pg_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
);

CREATE TABLE IF NOT EXISTS property_definitions (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  object_type_id         VARCHAR(36) NOT NULL,
  group_id               VARCHAR(36) NULL,
  "key"                  VARCHAR(64) NOT NULL, -- fixed once created
  label                  VARCHAR(160) NOT NULL,
  field_type             VARCHAR(16) NOT NULL CHECK (field_type IN ('text','textarea','number','currency','date','datetime','dropdown','multi_select','radio','checkbox','phone','email','url','user','record_link','calculated')),
  storage                VARCHAR(16) NOT NULL DEFAULT 'props' CHECK (storage IN ('column','props')),
  options                JSONB NULL,
  validation             JSONB NULL,
  help_text              VARCHAR(500) NULL,
  is_required            BOOLEAN NOT NULL DEFAULT FALSE,
  is_unique              BOOLEAN NOT NULL DEFAULT FALSE,
  is_read_only           BOOLEAN NOT NULL DEFAULT FALSE,
  is_filterable          BOOLEAN NOT NULL DEFAULT TRUE,
  is_sortable            BOOLEAN NOT NULL DEFAULT TRUE,
  has_index              BOOLEAN NOT NULL DEFAULT FALSE, -- set when the background job adds a functional index
  is_system              BOOLEAN NOT NULL DEFAULT FALSE,
  position               INT NOT NULL DEFAULT 0,
  archived_at            TIMESTAMPTZ(3) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_property_definitions_key UNIQUE (org_id, object_type_id, "key"),
  CONSTRAINT fk_pd_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id),
  CONSTRAINT fk_pd_group FOREIGN KEY (org_id, group_id) REFERENCES property_groups (org_id, id)
);
CREATE OR REPLACE TRIGGER trg_property_definitions_updated_at BEFORE UPDATE ON property_definitions FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

-- Hides a property or makes it read-only for a role (section 6).
CREATE TABLE IF NOT EXISTS property_permissions (
  org_id                 VARCHAR(36) NOT NULL,
  role_id                VARCHAR(36) NOT NULL,
  property_id            VARCHAR(36) NOT NULL,
  access                 VARCHAR(16) NOT NULL CHECK (access IN ('hidden','read_only')),
  PRIMARY KEY (role_id, property_id),
  CONSTRAINT fk_pp_role FOREIGN KEY (org_id, role_id) REFERENCES roles (org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_pp_prop FOREIGN KEY (property_id) REFERENCES property_definitions (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS products (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  code                   CITEXT NOT NULL, -- TDC, SURE, HIRE, CPAT
  name                   VARCHAR(160) NOT NULL,
  description            TEXT NULL,
  is_active              BOOLEAN NOT NULL DEFAULT TRUE,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_products_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_products_code UNIQUE (org_id, code),
  CONSTRAINT fk_products_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);
CREATE OR REPLACE TRIGGER trg_products_updated_at BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS pipelines (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  product_id             VARCHAR(36) NOT NULL,
  name                   CITEXT NOT NULL,
  position               INT NOT NULL DEFAULT 0,
  archived_at            TIMESTAMPTZ(3) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_pipelines_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_pipelines_name UNIQUE (org_id, name),
  CONSTRAINT fk_pipelines_product FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, id)
);
CREATE OR REPLACE TRIGGER trg_pipelines_updated_at BEFORE UPDATE ON pipelines FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS pipeline_stages (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  pipeline_id            VARCHAR(36) NOT NULL,
  name                   VARCHAR(120) NOT NULL,
  position               INT NOT NULL,
  probability            NUMERIC(5,2) NOT NULL DEFAULT 0,
  state                  VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (state IN ('open','won','lost')),
  required_properties    JSONB NOT NULL DEFAULT '[]'::jsonb,
  archived_at            TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT uq_stage_pipeline UNIQUE (org_id, pipeline_id, id), -- lets deals check stage belongs to pipeline
  CONSTRAINT uq_stage_position UNIQUE (pipeline_id, position),
  CONSTRAINT fk_stages_pipeline FOREIGN KEY (org_id, pipeline_id) REFERENCES pipelines (org_id, id) ON DELETE CASCADE,
  CONSTRAINT ck_stage_probability CHECK (probability BETWEEN 0 AND 100)
);

CREATE TABLE IF NOT EXISTS association_types (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  from_type              VARCHAR(64) NOT NULL,
  to_type                VARCHAR(64) NOT NULL,
  label                  CITEXT NOT NULL,
  inverse_label          VARCHAR(80) NOT NULL,
  max_per_from           INT NULL, -- e.g. 1 for "primary branch"
  is_system              BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (id),
  CONSTRAINT uq_assoc_types_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_assoc_types UNIQUE (org_id, from_type, to_type, label),
  CONSTRAINT fk_at_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);

-- ===== Records ========================================================
-- Every record table has: org_id, owner_id, props JSON (custom properties),
-- original_source, original_source_detail, latest_source, created/updated
-- by and at, deleted_at (soft delete, purged after 90 days).

CREATE TABLE IF NOT EXISTS school_groups (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  name                   VARCHAR(255) NOT NULL,
  head_office_address    VARCHAR(500) NULL,
  website_domain         VARCHAR(255) NULL,
  branch_count           INT NOT NULL DEFAULT 0,
  owner_id               VARCHAR(36) NULL,
  props                  JSONB NOT NULL DEFAULT '{}'::jsonb,
  original_source        VARCHAR(40) NOT NULL DEFAULT 'Manual',
  original_source_detail VARCHAR(255) NULL,
  latest_source          VARCHAR(40) NULL,
  created_by             VARCHAR(36) NULL,
  updated_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at             TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT uq_school_groups_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_sg_org FOREIGN KEY (org_id) REFERENCES organizations (id),
  CONSTRAINT ck_sg_props CHECK (jsonb_typeof(props) = 'object')
);
CREATE INDEX IF NOT EXISTS ix_school_groups_owner ON school_groups (org_id, owner_id);
CREATE OR REPLACE TRIGGER trg_school_groups_updated_at BEFORE UPDATE ON school_groups FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS school_branches (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  school_name            VARCHAR(255) NOT NULL,
  branch_name            VARCHAR(255) NULL,
  school_group_id        VARCHAR(36) NULL,
  address_line1          VARCHAR(255) NULL,
  address_line2          VARCHAR(255) NULL,
  locality               VARCHAR(160) NULL,
  city                   VARCHAR(120) NULL,
  district               VARCHAR(120) NULL,
  state                  VARCHAR(120) NULL,
  pin_code               VARCHAR(10) NULL,
  country                CHAR(2) NOT NULL DEFAULT 'IN',
  phone_e164             VARCHAR(20) NULL,
  website_domain         VARCHAR(255) NULL,
  board                  VARCHAR(40) NULL, -- CBSE, ICSE, IB, Cambridge, State
  owner_id               VARCHAR(36) NULL,
  props                  JSONB NOT NULL DEFAULT '{}'::jsonb,
  original_source        VARCHAR(40) NOT NULL DEFAULT 'Manual',
  original_source_detail VARCHAR(255) NULL,
  latest_source          VARCHAR(40) NULL,
  created_by             VARCHAR(36) NULL,
  updated_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at             TIMESTAMPTZ(3) NULL,
  -- duplicate guard: normalised name + PIN code, only among live rows
  PRIMARY KEY (id),
  CONSTRAINT uq_school_branches_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_sb_group FOREIGN KEY (org_id, school_group_id) REFERENCES school_groups (org_id, id),
  CONSTRAINT fk_sb_owner FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id),
  CONSTRAINT ck_sb_props CHECK (jsonb_typeof(props) = 'object')
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_school_branches_dedupe ON school_branches (org_id, lower(btrim(school_name)), lower(btrim(coalesce(branch_name, ''))), coalesce(pin_code, '')) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_school_branches_group ON school_branches (org_id, school_group_id);
CREATE INDEX IF NOT EXISTS ix_school_branches_place ON school_branches (org_id, state, city);
CREATE INDEX IF NOT EXISTS ix_school_branches_owner ON school_branches (org_id, owner_id);
CREATE OR REPLACE TRIGGER trg_school_branches_updated_at BEFORE UPDATE ON school_branches FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS contacts (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  first_name             VARCHAR(120) NULL,
  last_name              VARCHAR(120) NULL,
  email                  CITEXT NULL,
  phone_e164             VARCHAR(20) NULL,
  mobile_e164            VARCHAR(20) NULL,
  designation            VARCHAR(80) NULL, -- Principal, Vice Principal, School Head, HR Head, MD, CEO ...
  owner_id               VARCHAR(36) NULL,
  lifecycle_stage        VARCHAR(40) NULL,
  lead_status            VARCHAR(40) NULL,
  primary_branch_id      VARCHAR(36) NULL,
  whatsapp_consent       VARCHAR(16) NOT NULL DEFAULT 'unknown' CHECK (whatsapp_consent IN ('unknown','opted_in','opted_out')),
  last_activity_at       TIMESTAMPTZ(3) NULL,
  props                  JSONB NOT NULL DEFAULT '{}'::jsonb,
  original_source        VARCHAR(40) NOT NULL DEFAULT 'Manual',
  original_source_detail VARCHAR(255) NULL,
  latest_source          VARCHAR(40) NULL,
  created_by             VARCHAR(36) NULL,
  updated_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at             TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT uq_contacts_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_contacts_owner FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id),
  CONSTRAINT fk_contacts_branch FOREIGN KEY (org_id, primary_branch_id) REFERENCES school_branches (org_id, id),
  CONSTRAINT ck_contacts_props CHECK (jsonb_typeof(props) = 'object')
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_contacts_email ON contacts (org_id, email) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_contacts_owner ON contacts (org_id, owner_id);
CREATE INDEX IF NOT EXISTS ix_contacts_phone ON contacts (org_id, phone_e164);
CREATE INDEX IF NOT EXISTS ix_contacts_mobile ON contacts (org_id, mobile_e164);
CREATE INDEX IF NOT EXISTS ix_contacts_branch ON contacts (org_id, primary_branch_id);
CREATE INDEX IF NOT EXISTS ix_contacts_last_activity ON contacts (org_id, last_activity_at);
CREATE OR REPLACE TRIGGER trg_contacts_updated_at BEFORE UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS leads (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  title                  VARCHAR(255) NOT NULL,
  contact_id             VARCHAR(36) NULL,
  branch_id              VARCHAR(36) NULL,
  product_id             VARCHAR(36) NULL,
  status                 VARCHAR(16) NOT NULL DEFAULT 'new' CHECK (status IN ('new','attempting','connected','qualified','disqualified')),
  disqualify_reason      VARCHAR(255) NULL,
  owner_id               VARCHAR(36) NULL,
  converted_deal_id      VARCHAR(36) NULL,
  converted_at           TIMESTAMPTZ(3) NULL,
  props                  JSONB NOT NULL DEFAULT '{}'::jsonb,
  original_source        VARCHAR(40) NOT NULL DEFAULT 'Manual',
  original_source_detail VARCHAR(255) NULL,
  latest_source          VARCHAR(40) NULL,
  created_by             VARCHAR(36) NULL,
  updated_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at             TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT uq_leads_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_leads_contact FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  CONSTRAINT fk_leads_branch FOREIGN KEY (org_id, branch_id) REFERENCES school_branches (org_id, id),
  CONSTRAINT fk_leads_product FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, id),
  CONSTRAINT fk_leads_owner FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id),
  CONSTRAINT ck_leads_props CHECK (jsonb_typeof(props) = 'object')
);
CREATE INDEX IF NOT EXISTS ix_leads_owner_status ON leads (org_id, owner_id, status);
CREATE INDEX IF NOT EXISTS ix_leads_contact ON leads (org_id, contact_id);
CREATE OR REPLACE TRIGGER trg_leads_updated_at BEFORE UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS deals (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  name                   VARCHAR(255) NOT NULL,
  pipeline_id            VARCHAR(36) NOT NULL,
  stage_id               VARCHAR(36) NOT NULL,
  amount                 NUMERIC(14,2) NULL,
  currency               CHAR(3) NOT NULL DEFAULT 'INR',
  amount_inr             NUMERIC(14,2) NULL,
  quantity               INT NULL, -- e.g. number of teachers
  close_date             DATE NULL,
  probability            NUMERIC(5,2) NULL,
  owner_id               VARCHAR(36) NULL,
  lost_reason            VARCHAR(255) NULL,
  stage_entered_at       TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  closed_at              TIMESTAMPTZ(3) NULL,
  props                  JSONB NOT NULL DEFAULT '{}'::jsonb,
  original_source        VARCHAR(40) NOT NULL DEFAULT 'Manual',
  original_source_detail VARCHAR(255) NULL,
  latest_source          VARCHAR(40) NULL,
  created_by             VARCHAR(36) NULL,
  updated_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at             TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT uq_deals_org_id UNIQUE (org_id, id),
  -- the stage must belong to the deal's pipeline
  CONSTRAINT fk_deals_stage FOREIGN KEY (org_id, pipeline_id, stage_id) REFERENCES pipeline_stages (org_id, pipeline_id, id),
  CONSTRAINT fk_deals_owner FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id),
  CONSTRAINT ck_deals_props CHECK (jsonb_typeof(props) = 'object')
);
CREATE INDEX IF NOT EXISTS ix_deals_board ON deals (org_id, pipeline_id, stage_id);
CREATE INDEX IF NOT EXISTS ix_deals_owner_close ON deals (org_id, owner_id, close_date);
CREATE OR REPLACE TRIGGER trg_deals_updated_at BEFORE UPDATE ON deals FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS custom_records (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  object_type_id         VARCHAR(36) NOT NULL,
  name                   VARCHAR(255) NOT NULL,
  owner_id               VARCHAR(36) NULL,
  props                  JSONB NOT NULL DEFAULT '{}'::jsonb,
  original_source        VARCHAR(40) NOT NULL DEFAULT 'Manual',
  original_source_detail VARCHAR(255) NULL,
  latest_source          VARCHAR(40) NULL,
  created_by             VARCHAR(36) NULL,
  updated_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at             TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT uq_custom_records_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_cr_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id),
  CONSTRAINT ck_cr_props CHECK (jsonb_typeof(props) = 'object')
);
CREATE INDEX IF NOT EXISTS ix_custom_records_type ON custom_records (org_id, object_type_id);
CREATE OR REPLACE TRIGGER trg_custom_records_updated_at BEFORE UPDATE ON custom_records FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

-- Links between any two records (contact <-> branch, deal <-> contact, ...).
CREATE TABLE IF NOT EXISTS associations (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  association_type_id    VARCHAR(36) NOT NULL,
  from_type              VARCHAR(64) NOT NULL,
  from_id                VARCHAR(36) NOT NULL,
  to_type                VARCHAR(64) NOT NULL,
  to_id                  VARCHAR(36) NOT NULL,
  is_primary             BOOLEAN NOT NULL DEFAULT FALSE,
  created_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at             TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_assoc_type FOREIGN KEY (org_id, association_type_id) REFERENCES association_types (org_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_associations_live ON associations (association_type_id, from_id, to_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_associations_from ON associations (org_id, from_type, from_id);
CREATE INDEX IF NOT EXISTS ix_associations_to ON associations (org_id, to_type, to_id);

-- ===== History ========================================================
-- property_history and audit_log are append-only and checked by the application.
-- (The MySQL design partitioned them by month; at this CRM's size one table each is enough.)

CREATE TABLE IF NOT EXISTS property_history (
  id                     BIGINT GENERATED BY DEFAULT AS IDENTITY,
  org_id                 VARCHAR(36) NOT NULL,
  object_type            VARCHAR(64) NOT NULL,
  record_id              VARCHAR(36) NOT NULL,
  property_key           VARCHAR(64) NOT NULL,
  old_value              JSONB NULL,
  new_value              JSONB NULL,
  changed_by             VARCHAR(36) NULL,
  change_source          VARCHAR(16) NOT NULL CHECK (change_source IN ('ui','import','workflow','api','agent','system')),
  changed_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS ix_property_history_record ON property_history (org_id, record_id, changed_at);

CREATE TABLE IF NOT EXISTS deal_stage_history (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  deal_id                VARCHAR(36) NOT NULL,
  pipeline_id            VARCHAR(36) NOT NULL,
  from_stage_id          VARCHAR(36) NULL,
  to_stage_id            VARCHAR(36) NOT NULL,
  entered_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  exited_at              TIMESTAMPTZ(3) NULL,
  changed_by             VARCHAR(36) NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_dsh_deal FOREIGN KEY (org_id, deal_id) REFERENCES deals (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_dsh_deal ON deal_stage_history (org_id, deal_id, entered_at);

CREATE TABLE IF NOT EXISTS association_history (
  id                     BIGINT GENERATED BY DEFAULT AS IDENTITY,
  org_id                 VARCHAR(36) NOT NULL,
  association_id         VARCHAR(36) NOT NULL,
  action                 VARCHAR(16) NOT NULL CHECK (action IN ('added','removed')),
  by_user                VARCHAR(36) NULL,
  at                     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS ix_ah_association ON association_history (org_id, association_id);

-- ===== Activities =====================================================

CREATE TABLE IF NOT EXISTS activities (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  type                   VARCHAR(16) NOT NULL CHECK (type IN ('note','call','meeting','email','whatsapp','task')),
  subject                VARCHAR(500) NULL,
  body                   TEXT NULL,
  occurred_at            TIMESTAMPTZ(3) NULL,
  due_at                 TIMESTAMPTZ(3) NULL,
  status                 VARCHAR(40) NULL,
  priority               VARCHAR(16) NULL CHECK (priority IN ('low','normal','high')),
  owner_id               VARCHAR(36) NULL,
  direction              VARCHAR(16) NULL CHECK (direction IN ('inbound','outbound')),
  outcome                VARCHAR(80) NULL,
  duration_seconds       INT NULL,
  external_id            VARCHAR(255) NULL, -- Gmail / Calendar id for synced items
  metadata               JSONB NULL,
  created_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at             TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT uq_activities_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_activities_external UNIQUE (org_id, type, external_id),
  CONSTRAINT fk_activities_owner FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_activities_type_time ON activities (org_id, type, occurred_at);
CREATE INDEX IF NOT EXISTS ix_activities_tasks ON activities (org_id, owner_id, type, status, due_at);
CREATE OR REPLACE TRIGGER trg_activities_updated_at BEFORE UPDATE ON activities FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS activity_links (
  org_id                 VARCHAR(36) NOT NULL,
  activity_id            VARCHAR(36) NOT NULL,
  object_type            VARCHAR(64) NOT NULL,
  record_id              VARCHAR(36) NOT NULL,
  PRIMARY KEY (activity_id, object_type, record_id),
  CONSTRAINT fk_al_activity FOREIGN KEY (org_id, activity_id) REFERENCES activities (org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_activity_links_record ON activity_links (org_id, object_type, record_id, activity_id);

CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  contact_id             VARCHAR(36) NULL, -- NULL = unmatched queue
  activity_id            VARCHAR(36) NULL,
  direction              VARCHAR(16) NOT NULL CHECK (direction IN ('inbound','outbound')),
  phone_e164             VARCHAR(20) NOT NULL,
  body                   TEXT NULL,
  media_url              VARCHAR(1000) NULL,
  template_name          VARCHAR(120) NULL,
  variables              JSONB NULL,
  crm_message_id         VARCHAR(36) NULL,
  vendor_message_id      VARCHAR(255) NULL,
  status                 VARCHAR(16) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','delivered','read','failed','received')),
  status_at              TIMESTAMPTZ(3) NULL,
  error                  VARCHAR(1000) NULL,
  attempts               INT NOT NULL DEFAULT 0,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_wa_vendor UNIQUE (org_id, vendor_message_id),
  CONSTRAINT uq_wa_crm UNIQUE (crm_message_id),
  CONSTRAINT fk_wa_contact FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_wa_contact ON whatsapp_messages (org_id, contact_id, created_at);

CREATE TABLE IF NOT EXISTS notifications (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  user_id                VARCHAR(36) NOT NULL,
  kind                   VARCHAR(64) NOT NULL,
  payload                JSONB NOT NULL,
  read_at                TIMESTAMPTZ(3) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT fk_notifications_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_notifications_user ON notifications (org_id, user_id, read_at);

-- ===== Segments and views =============================================

CREATE TABLE IF NOT EXISTS segments (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  object_type_id         VARCHAR(36) NOT NULL,
  name                   CITEXT NOT NULL,
  kind                   VARCHAR(16) NOT NULL CHECK (kind IN ('dynamic','static','snapshot')),
  filter                 JSONB NULL,
  folder                 VARCHAR(120) NULL,
  size                   INT NOT NULL DEFAULT 0,
  depends_on_time        BOOLEAN NOT NULL DEFAULT FALSE,
  last_evaluated_at      TIMESTAMPTZ(3) NULL,
  created_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_segments_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_segments_name UNIQUE (org_id, name),
  CONSTRAINT fk_segments_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
);
CREATE OR REPLACE TRIGGER trg_segments_updated_at BEFORE UPDATE ON segments FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS segment_members (
  org_id                 VARCHAR(36) NOT NULL,
  segment_id             VARCHAR(36) NOT NULL,
  record_id              VARCHAR(36) NOT NULL,
  added_at               TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (segment_id, record_id),
  CONSTRAINT fk_sm_segment FOREIGN KEY (org_id, segment_id) REFERENCES segments (org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_segment_members_record ON segment_members (org_id, record_id);

CREATE TABLE IF NOT EXISTS segment_events (
  id                     BIGINT GENERATED BY DEFAULT AS IDENTITY,
  org_id                 VARCHAR(36) NOT NULL,
  segment_id             VARCHAR(36) NOT NULL,
  record_id              VARCHAR(36) NOT NULL,
  event                  VARCHAR(16) NOT NULL CHECK (event IN ('joined','left')),
  at                     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS ix_segment_events ON segment_events (org_id, segment_id, at);

CREATE TABLE IF NOT EXISTS segment_size_daily (
  org_id                 VARCHAR(36) NOT NULL,
  segment_id             VARCHAR(36) NOT NULL,
  day                    DATE NOT NULL,
  size                   INT NOT NULL,
  PRIMARY KEY (segment_id, day),
  CONSTRAINT fk_ssd_segment FOREIGN KEY (org_id, segment_id) REFERENCES segments (org_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS saved_views (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  object_type_id         VARCHAR(36) NOT NULL,
  owner_id               VARCHAR(36) NULL,
  team_id                VARCHAR(36) NULL,
  visibility             VARCHAR(16) NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','team','everyone')),
  name                   VARCHAR(160) NOT NULL,
  view_columns           JSONB NOT NULL,
  filter                 JSONB NULL,
  sort                   JSONB NULL,
  is_default             BOOLEAN NOT NULL DEFAULT FALSE,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT fk_sv_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_saved_views ON saved_views (org_id, object_type_id, owner_id);
CREATE OR REPLACE TRIGGER trg_saved_views_updated_at BEFORE UPDATE ON saved_views FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

-- ===== Automation, data movement and integrations =====================

CREATE TABLE IF NOT EXISTS workflows (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  name                   CITEXT NOT NULL,
  object_type_id         VARCHAR(36) NOT NULL,
  status                 VARCHAR(16) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','test','active','paused')),
  active_version_id      VARCHAR(36) NULL,
  created_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_workflows_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_workflows_name UNIQUE (org_id, name),
  CONSTRAINT fk_wf_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
);
CREATE OR REPLACE TRIGGER trg_workflows_updated_at BEFORE UPDATE ON workflows FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS workflow_versions (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  workflow_id            VARCHAR(36) NOT NULL,
  version                INT NOT NULL,
  definition             JSONB NOT NULL,
  approved_by            VARCHAR(36) NULL,
  approved_at            TIMESTAMPTZ(3) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_wfv_org_id UNIQUE (org_id, id),
  CONSTRAINT uq_wfv_version UNIQUE (workflow_id, version),
  CONSTRAINT fk_wfv_wf FOREIGN KEY (org_id, workflow_id) REFERENCES workflows (org_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  workflow_version_id    VARCHAR(36) NOT NULL,
  record_id              VARCHAR(36) NOT NULL,
  status                 VARCHAR(16) NOT NULL DEFAULT 'running' CHECK (status IN ('running','waiting','done','failed','cancelled')),
  current_step           VARCHAR(64) NULL,
  started_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at            TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT uq_wfr_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_wfr_version FOREIGN KEY (org_id, workflow_version_id) REFERENCES workflow_versions (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_wfr_record ON workflow_runs (org_id, record_id);
CREATE INDEX IF NOT EXISTS ix_wfr_status ON workflow_runs (org_id, status);

CREATE TABLE IF NOT EXISTS workflow_step_logs (
  id                     BIGINT GENERATED BY DEFAULT AS IDENTITY,
  org_id                 VARCHAR(36) NOT NULL,
  run_id                 VARCHAR(36) NOT NULL,
  step_id                VARCHAR(64) NOT NULL,
  status                 VARCHAR(16) NOT NULL CHECK (status IN ('ok','failed','skipped','waiting')),
  attempt                INT NOT NULL DEFAULT 1,
  output                 JSONB NULL,
  error                  VARCHAR(2000) NULL,
  at                     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT fk_wsl_run FOREIGN KEY (org_id, run_id) REFERENCES workflow_runs (org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_wsl_run ON workflow_step_logs (org_id, run_id);

CREATE TABLE IF NOT EXISTS imports (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  object_type_id         VARCHAR(36) NOT NULL,
  file_key               VARCHAR(500) NOT NULL, -- file lives in Cloudflare R2
  file_name              VARCHAR(255) NOT NULL,
  mapping                JSONB NOT NULL,
  mode                   VARCHAR(16) NOT NULL DEFAULT 'both' CHECK (mode IN ('create','update','both')),
  match_on               VARCHAR(64) NULL,
  status                 VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed','undone')),
  rows_total             INT NOT NULL DEFAULT 0,
  rows_created           INT NOT NULL DEFAULT 0,
  rows_updated           INT NOT NULL DEFAULT 0,
  rows_failed            INT NOT NULL DEFAULT 0,
  undo_until             TIMESTAMPTZ(3) NULL,
  created_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_imports_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_imports_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_imports_created ON imports (org_id, created_at);

CREATE TABLE IF NOT EXISTS import_errors (
  id                     BIGINT GENERATED BY DEFAULT AS IDENTITY,
  org_id                 VARCHAR(36) NOT NULL,
  import_id              VARCHAR(36) NOT NULL,
  row_no                 INT NOT NULL,
  errors                 JSONB NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_ie_import FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_import_errors ON import_errors (org_id, import_id);

CREATE TABLE IF NOT EXISTS exports (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  object_type_id         VARCHAR(36) NOT NULL,
  filter                 JSONB NULL,
  row_count              INT NULL,
  file_key               VARCHAR(500) NULL,
  created_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT fk_exports_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_exports_created ON exports (org_id, created_at);

CREATE TABLE IF NOT EXISTS integrations (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  kind                   VARCHAR(16) NOT NULL CHECK (kind IN ('gmail','calendar','sheets','whatsapp','webhook_out')),
  user_id                VARCHAR(36) NULL,
  config                 JSONB NOT NULL, -- URLs, header names, field mapping
  secret_encrypted       BYTEA NULL, -- encrypted with a server-held key
  status                 VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','error')),
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_integrations_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_integrations_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);
CREATE INDEX IF NOT EXISTS ix_integrations_kind ON integrations (org_id, kind);
CREATE OR REPLACE TRIGGER trg_integrations_updated_at BEFORE UPDATE ON integrations FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id                     BIGINT GENERATED BY DEFAULT AS IDENTITY,
  org_id                 VARCHAR(36) NOT NULL,
  integration_id         VARCHAR(36) NOT NULL,
  event_id               BIGINT NULL,
  attempt                INT NOT NULL DEFAULT 1,
  status                 VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed')),
  status_code            INT NULL,
  error                  VARCHAR(2000) NULL,
  next_attempt_at        TIMESTAMPTZ(3) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT fk_wd_integration FOREIGN KEY (org_id, integration_id) REFERENCES integrations (org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_wd_pending ON webhook_deliveries (status, next_attempt_at);

-- Written in the same transaction as each change; the worker reads it with
-- SELECT ... FOR UPDATE SKIP LOCKED and hands events to the job queues.
CREATE TABLE IF NOT EXISTS outbox_events (
  id                     BIGINT GENERATED BY DEFAULT AS IDENTITY,
  org_id                 VARCHAR(36) NOT NULL,
  type                   VARCHAR(64) NOT NULL,
  object_type            VARCHAR(64) NULL,
  record_id              VARCHAR(36) NULL,
  payload                JSONB NOT NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  processed_at           TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS ix_outbox_pending ON outbox_events (processed_at, id);

-- ===== Agent connection point and privacy =============================

CREATE TABLE IF NOT EXISTS enrichment_suggestions (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  api_key_id             VARCHAR(36) NOT NULL,
  object_type            VARCHAR(64) NOT NULL,
  record_id              VARCHAR(36) NOT NULL,
  property_key           VARCHAR(64) NOT NULL,
  current_value          JSONB NULL,
  suggested_value        JSONB NOT NULL,
  source_url             VARCHAR(2000) NULL,
  retrieved_at           TIMESTAMPTZ(3) NULL,
  confidence             NUMERIC(3,2) NULL,
  status                 VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','superseded')),
  reviewed_by            VARCHAR(36) NULL,
  reviewed_at            TIMESTAMPTZ(3) NULL,
  note                   VARCHAR(1000) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT fk_es_key FOREIGN KEY (org_id, api_key_id) REFERENCES api_keys (org_id, id),
  CONSTRAINT ck_es_confidence CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1)
);
CREATE INDEX IF NOT EXISTS ix_es_status ON enrichment_suggestions (org_id, status, created_at);
CREATE INDEX IF NOT EXISTS ix_es_record ON enrichment_suggestions (org_id, record_id);

CREATE TABLE IF NOT EXISTS consent_records (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  contact_id             VARCHAR(36) NOT NULL,
  purpose                VARCHAR(64) NOT NULL, -- e.g. whatsapp_marketing, email_marketing
  status                 VARCHAR(16) NOT NULL CHECK (status IN ('granted','withdrawn')),
  source                 VARCHAR(64) NOT NULL,
  evidence               VARCHAR(1000) NULL,
  at                     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT fk_consent_contact FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_consent ON consent_records (org_id, contact_id, purpose, at);

CREATE TABLE IF NOT EXISTS data_requests (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  contact_id             VARCHAR(36) NULL,
  kind                   VARCHAR(16) NOT NULL CHECK (kind IN ('access','correction','erasure')),
  status                 VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done','rejected')),
  due_at                 TIMESTAMPTZ(3) NULL,
  handled_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS ix_data_requests ON data_requests (org_id, status, due_at);

CREATE TABLE IF NOT EXISTS retention_policies (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  object_type_id         VARCHAR(36) NOT NULL,
  keep_days              INT NOT NULL,
  notice_days            INT NOT NULL DEFAULT 30,
  PRIMARY KEY (id),
  CONSTRAINT uq_retention UNIQUE (org_id, object_type_id),
  CONSTRAINT fk_ret_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id                     BIGINT GENERATED BY DEFAULT AS IDENTITY,
  org_id                 VARCHAR(36) NOT NULL,
  actor_type             VARCHAR(16) NOT NULL CHECK (actor_type IN ('user','api_key','system')),
  actor_id               VARCHAR(36) NULL,
  action                 VARCHAR(80) NOT NULL,
  object_type            VARCHAR(64) NULL,
  record_id              VARCHAR(36) NULL,
  details                JSONB NULL,
  ip                     VARCHAR(45) NULL,
  at                     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS ix_audit_record ON audit_log (org_id, object_type, record_id);
CREATE INDEX IF NOT EXISTS ix_audit_time ON audit_log (org_id, at);

-- Fast "contains" search on names (the record search uses ILIKE '%...%').
CREATE INDEX IF NOT EXISTS ix_school_groups_name_trgm ON school_groups USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS ix_school_branches_name_trgm ON school_branches USING gin (school_name gin_trgm_ops, branch_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS ix_contacts_name_trgm ON contacts USING gin (first_name gin_trgm_ops, last_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS ix_leads_title_trgm ON leads USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS ix_deals_name_trgm ON deals USING gin (name gin_trgm_ops);

-- ---------------------------------------------------------------------
-- PART C: starting configuration (no customer data)
-- Fixed ids, and ON CONFLICT DO NOTHING, so this part can be re-run safely.
-- ---------------------------------------------------------------------

INSERT INTO organizations (id, name, allowed_email_domains)
VALUES ('00000000-0000-7000-8000-000000000001', 'Suraasa', '["suraasa.com"]'::jsonb)
ON CONFLICT DO NOTHING;

INSERT INTO object_types (id, org_id, "key", singular, plural, display_property) VALUES
 ('00000000-0000-7000-8000-000000000101', '00000000-0000-7000-8000-000000000001', 'contact',       'Contact',       'Contacts',        'first_name'),
 ('00000000-0000-7000-8000-000000000102', '00000000-0000-7000-8000-000000000001', 'school_branch', 'School branch', 'School branches', 'school_name'),
 ('00000000-0000-7000-8000-000000000103', '00000000-0000-7000-8000-000000000001', 'school_group',  'School group',  'School groups',   'name'),
 ('00000000-0000-7000-8000-000000000104', '00000000-0000-7000-8000-000000000001', 'product',       'Product',       'Products',        'name'),
 ('00000000-0000-7000-8000-000000000105', '00000000-0000-7000-8000-000000000001', 'lead',          'Lead',          'Leads',           'title'),
 ('00000000-0000-7000-8000-000000000106', '00000000-0000-7000-8000-000000000001', 'deal',          'Deal',          'Deals',           'name'),
 ('00000000-0000-7000-8000-000000000107', '00000000-0000-7000-8000-000000000001', 'task',          'Task',          'Tasks',           'subject')
ON CONFLICT DO NOTHING;

INSERT INTO products (id, org_id, code, name) VALUES
 ('00000000-0000-7000-8000-000000000201', '00000000-0000-7000-8000-000000000001', 'TDC',  'TDC'),
 ('00000000-0000-7000-8000-000000000202', '00000000-0000-7000-8000-000000000001', 'SURE', 'SURE'),
 ('00000000-0000-7000-8000-000000000203', '00000000-0000-7000-8000-000000000001', 'HIRE', 'HIRE'),
 ('00000000-0000-7000-8000-000000000204', '00000000-0000-7000-8000-000000000001', 'CPAT', 'CPAT')
ON CONFLICT DO NOTHING;

INSERT INTO pipelines (id, org_id, product_id, name, position) VALUES
 ('00000000-0000-7000-8000-000000000301', '00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000201', 'TDC',  1),
 ('00000000-0000-7000-8000-000000000302', '00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000202', 'SURE', 2),
 ('00000000-0000-7000-8000-000000000303', '00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000203', 'HIRE', 3),
 ('00000000-0000-7000-8000-000000000304', '00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000204', 'CPAT', 4)
ON CONFLICT DO NOTHING;

-- Starter deal stages from the PRD (section 3), the same for each pipeline. Admins rename, add and
-- reorder them in Settings > Pipelines. Stage id = '...0000000' + last 3 digits of the pipeline id + 2-digit position.
INSERT INTO pipeline_stages (id, org_id, pipeline_id, name, position, probability, state)
SELECT '00000000-0000-7000-8000-0000000' || right(p.id, 3) || lpad(s.pos::text, 2, '0'), p.org_id, p.id, s.name, s.pos, s.prob, s.state
FROM pipelines p
CROSS JOIN (VALUES (1, 'New', 10, 'open'), (2, 'Qualified', 20, 'open'), (3, 'Discovery call', 40, 'open'),
                   (4, 'Proposal sent', 60, 'open'), (5, 'Negotiation', 80, 'open'),
                   (6, 'Closed won', 100, 'won'), (7, 'Closed lost', 0, 'lost')) AS s (pos, name, prob, state)
WHERE p.org_id = '00000000-0000-7000-8000-000000000001'
  AND p.id IN ('00000000-0000-7000-8000-000000000301', '00000000-0000-7000-8000-000000000302',
               '00000000-0000-7000-8000-000000000303', '00000000-0000-7000-8000-000000000304')
ON CONFLICT DO NOTHING;

INSERT INTO roles (id, org_id, name, is_system) VALUES
 ('00000000-0000-7000-8000-000000000401', '00000000-0000-7000-8000-000000000001', 'Super Admin',   TRUE),
 ('00000000-0000-7000-8000-000000000402', '00000000-0000-7000-8000-000000000001', 'Org Admin',     TRUE),
 ('00000000-0000-7000-8000-000000000403', '00000000-0000-7000-8000-000000000001', 'Sales Manager', TRUE),
 ('00000000-0000-7000-8000-000000000404', '00000000-0000-7000-8000-000000000001', 'Manager',       TRUE),
 ('00000000-0000-7000-8000-000000000405', '00000000-0000-7000-8000-000000000001', 'Sales Rep',     TRUE),
 ('00000000-0000-7000-8000-000000000406', '00000000-0000-7000-8000-000000000001', 'Read Only',     TRUE)
ON CONFLICT DO NOTHING;

-- First super admins (named by Sales Office, 30 Nov 2026). They start as
-- 'invited' and become 'active' the first time they sign in with Google.
INSERT INTO users (id, org_id, email, name, status) VALUES
 ('00000000-0000-7000-8000-000000000501', '00000000-0000-7000-8000-000000000001', 'anisha.behera@suraasa.com',  'Anisha Ankita',  'invited'),
 ('00000000-0000-7000-8000-000000000502', '00000000-0000-7000-8000-000000000001', 'shrayansh.sood@suraasa.com', 'Shrayansh Sood', 'invited'),
 ('00000000-0000-7000-8000-000000000503', '00000000-0000-7000-8000-000000000001', 'manish@suraasa.com',         'Manish Pandey',  'invited')
ON CONFLICT DO NOTHING;
INSERT INTO user_roles (org_id, user_id, role_id) VALUES
 ('00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000501', '00000000-0000-7000-8000-000000000401'),
 ('00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000502', '00000000-0000-7000-8000-000000000401'),
 ('00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000503', '00000000-0000-7000-8000-000000000401')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------
-- Role permissions (PRD section 5). Super Admin and Org Admin can do everything on every
-- record type ('*'). Roles: 403 Sales Manager, 404 Manager, 405 Sales Rep, 406 Read Only.
-- ---------------------------------------------------------------------
INSERT INTO role_permissions (org_id, role_id, object_key, action, scope)
SELECT '00000000-0000-7000-8000-000000000001', r.id, '*', a.action, 'all'
FROM (VALUES ('00000000-0000-7000-8000-000000000401'), ('00000000-0000-7000-8000-000000000402')) AS r (id)
CROSS JOIN (VALUES ('view'), ('create'), ('edit'), ('delete'), ('bulk_edit'), ('import'), ('export'), ('manage')) AS a (action)
ON CONFLICT DO NOTHING;

-- Contacts, school branches, school groups and leads.
INSERT INTO role_permissions (org_id, role_id, object_key, action, scope)
SELECT '00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000' || r.role, o.obj, r.action, r.scope
FROM (VALUES ('contact'), ('school_branch'), ('school_group'), ('lead')) AS o (obj)
CROSS JOIN (VALUES
  ('403', 'view', 'all'), ('403', 'create', 'team'), ('403', 'edit', 'team'), ('403', 'delete', 'team'),
  ('403', 'bulk_edit', 'team'), ('403', 'export', 'team'), ('403', 'import', 'all'),
  ('404', 'view', 'all'),
  ('405', 'view', 'all'), ('405', 'create', 'own'), ('405', 'edit', 'own'), ('405', 'bulk_edit', 'own'),
  ('406', 'view', 'all')) AS r (role, action, scope)
ON CONFLICT DO NOTHING;

-- Deals: Sales Managers and Sales Reps see their team's deals.
INSERT INTO role_permissions (org_id, role_id, object_key, action, scope)
SELECT '00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000' || r.role, 'deal', r.action, r.scope
FROM (VALUES
  ('403', 'view', 'team'), ('403', 'create', 'team'), ('403', 'edit', 'team'), ('403', 'delete', 'team'),
  ('403', 'bulk_edit', 'team'), ('403', 'export', 'team'), ('403', 'import', 'all'),
  ('404', 'view', 'all'),
  ('405', 'view', 'team'), ('405', 'create', 'own'), ('405', 'edit', 'own'), ('405', 'bulk_edit', 'own'),
  ('406', 'view', 'all')) AS r (role, action, scope)
ON CONFLICT DO NOTHING;

-- Tasks follow the record rules: a Sales Manager works on the team's tasks, a Sales Rep on their own,
-- Manager and Read Only can look.
INSERT INTO role_permissions (org_id, role_id, object_key, action, scope)
SELECT '00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000' || r.role, 'task', r.action, r.scope
FROM (VALUES
  ('403', 'view', 'team'), ('403', 'create', 'team'), ('403', 'edit', 'team'), ('403', 'delete', 'team'),
  ('404', 'view', 'all'),
  ('405', 'view', 'own'), ('405', 'create', 'own'), ('405', 'edit', 'own'), ('405', 'delete', 'own'),
  ('406', 'view', 'all')) AS r (role, action, scope)
ON CONFLICT DO NOTHING;

-- Saved views: everyone can create them; Read Only keeps them private (scope 'own').
INSERT INTO role_permissions (org_id, role_id, object_key, action, scope)
SELECT '00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000' || r.role, 'saved_view', 'create', r.scope
FROM (VALUES ('403', 'all'), ('404', 'all'), ('405', 'all'), ('406', 'own')) AS r (role, scope)
ON CONFLICT DO NOTHING;

-- Built-in association labels (PRD section 3). Admins add more in Stage 8.
INSERT INTO association_types (id, org_id, from_type, to_type, label, inverse_label, max_per_from, is_system) VALUES
 ('00000000-0000-7000-8000-000000000601', '00000000-0000-7000-8000-000000000001', 'contact', 'school_branch', 'Also covers',     'Also covered by', NULL, TRUE),
 ('00000000-0000-7000-8000-000000000602', '00000000-0000-7000-8000-000000000001', 'contact', 'school_branch', 'Former',          'Former contact',  NULL, TRUE),
 ('00000000-0000-7000-8000-000000000611', '00000000-0000-7000-8000-000000000001', 'deal',    'school_branch', 'Primary',         'Primary deal',    1,    TRUE),
 ('00000000-0000-7000-8000-000000000612', '00000000-0000-7000-8000-000000000001', 'deal',    'school_branch', 'Also covers',     'Group deal',      NULL, TRUE),
 ('00000000-0000-7000-8000-000000000613', '00000000-0000-7000-8000-000000000001', 'deal',    'school_group',  'Group deal',      'Group deal',      NULL, TRUE),
 ('00000000-0000-7000-8000-000000000621', '00000000-0000-7000-8000-000000000001', 'deal',    'contact',       'Decision maker',  'Deal',            NULL, TRUE),
 ('00000000-0000-7000-8000-000000000622', '00000000-0000-7000-8000-000000000001', 'deal',    'contact',       'Influencer',      'Deal',            NULL, TRUE),
 ('00000000-0000-7000-8000-000000000623', '00000000-0000-7000-8000-000000000001', 'deal',    'contact',       'Champion',        'Deal',            NULL, TRUE),
 ('00000000-0000-7000-8000-000000000624', '00000000-0000-7000-8000-000000000001', 'deal',    'contact',       'Billing contact', 'Deal',            NULL, TRUE),
 ('00000000-0000-7000-8000-000000000625', '00000000-0000-7000-8000-000000000001', 'deal',    'contact',       'Involved',        'Deal',            NULL, TRUE)
ON CONFLICT DO NOTHING;
