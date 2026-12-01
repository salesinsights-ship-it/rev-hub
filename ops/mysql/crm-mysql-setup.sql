-- =====================================================================
-- Suraasa CRM: MySQL database setup (Stage 4 design, D-04 revised 30 Nov 2026)
-- Target: MySQL 8.4 LTS (Oracle Cloud Always Free MySQL HeatWave, or MySQL in Docker)
--
-- WHAT THIS DOES
--   Part A  creates the database and three login users (run as the admin user)
--   Part B  creates every table in the Stage 4 schema
--   Part C  adds the starting configuration only: the Suraasa organisation,
--           record types, the 4 products, the 4 pipelines with example stages
--           the 6 system roles and the 3 first super admins. No contacts, schools or deals (the CRM
--           starts empty; data comes in later through the Import button).
--
-- BEFORE RUNNING
--   1. Replace the three CHANGE_ME passwords in Part A with strong passwords.
--      Keep them in a password manager. Never paste them into chat or email.
--   2. Run the whole file once, signed in as the admin user you created for
--      the MySQL database, e.g.   mysql -h <host> -u admin -p < crm-mysql-setup.sql
--   3. Safe to re-run: every statement uses IF NOT EXISTS / INSERT IGNORE.
--
-- CONVENTIONS
--   ids          CHAR(36) UUIDv7 strings made by the application
--   org_id       on every business row; the application must filter on it
--                (MySQL has no row-level security, see Stage 4 section 2)
--   times        DATETIME(3), always UTC
--   custom data  `props` JSON column on every record table
--   same-org FKs foreign keys include org_id, so a row can never point at a
--                row belonging to another organisation
--   soft delete  deleted_at; uniqueness only among rows that are not deleted
--                (via a generated column that is NULL once deleted)
-- From Stage 6 onward the schema is managed by Drizzle Kit migrations that
-- are generated to match this file; this file is the Stage 4 reference.
-- =====================================================================

-- ---------------------------------------------------------------------
-- PART A: database and users
-- ---------------------------------------------------------------------
CREATE DATABASE IF NOT EXISTS crm CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

CREATE USER IF NOT EXISTS 'crm_app'@'%'      IDENTIFIED BY 'CHANGE_ME_app_password';
CREATE USER IF NOT EXISTS 'crm_migrator'@'%' IDENTIFIED BY 'CHANGE_ME_migrator_password';
CREATE USER IF NOT EXISTS 'crm_backup'@'%'   IDENTIFIED BY 'CHANGE_ME_backup_password';

-- The running app may only read and write rows: it cannot change tables.
GRANT SELECT, INSERT, UPDATE, DELETE ON crm.* TO 'crm_app'@'%';
-- Migrations (run during a release) may change tables.
GRANT ALL PRIVILEGES ON crm.* TO 'crm_migrator'@'%';
-- Nightly backup is read-only.
GRANT SELECT, SHOW VIEW, TRIGGER, LOCK TABLES, EVENT ON crm.* TO 'crm_backup'@'%';

USE crm;

-- ---------------------------------------------------------------------
-- PART B: tables
-- ---------------------------------------------------------------------

-- ===== Tenancy, users and access =====================================

CREATE TABLE IF NOT EXISTS organizations (
  id                     CHAR(36) CHARACTER SET ascii NOT NULL,
  name                   VARCHAR(200) NOT NULL,
  allowed_email_domains  JSON NOT NULL DEFAULT (JSON_ARRAY()),
  settings               JSON NOT NULL DEFAULT (JSON_OBJECT()),
  timezone               VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  base_currency          CHAR(3) NOT NULL DEFAULT 'INR',
  created_at             DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS users (
  id              CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id          CHAR(36) CHARACTER SET ascii NOT NULL,
  email           VARCHAR(320) NOT NULL,            -- case-insensitive collation
  name            VARCHAR(200) NOT NULL,
  google_sub      VARCHAR(64) NULL,
  email_verified  BOOLEAN NOT NULL DEFAULT FALSE,
  image_url       VARCHAR(1000) NULL,
  status          ENUM('invited','active','deactivated') NOT NULL DEFAULT 'invited',
  last_login_at   DATETIME(3) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_org_id (org_id, id),
  UNIQUE KEY uq_users_email (org_id, email),
  UNIQUE KEY uq_users_google (google_sub),
  CONSTRAINT fk_users_org FOREIGN KEY (org_id) REFERENCES organizations (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS teams (
  id               CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id           CHAR(36) CHARACTER SET ascii NOT NULL,
  name             VARCHAR(120) NOT NULL,
  manager_user_id  CHAR(36) CHARACTER SET ascii NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_teams_org_id (org_id, id),
  UNIQUE KEY uq_teams_name (org_id, name),
  CONSTRAINT fk_teams_org FOREIGN KEY (org_id) REFERENCES organizations (id),
  CONSTRAINT fk_teams_manager FOREIGN KEY (org_id, manager_user_id) REFERENCES users (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS team_members (
  org_id   CHAR(36) CHARACTER SET ascii NOT NULL,
  team_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  user_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  PRIMARY KEY (team_id, user_id),
  KEY ix_team_members_user (org_id, user_id),
  CONSTRAINT fk_tm_team FOREIGN KEY (org_id, team_id) REFERENCES teams (org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_tm_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS roles (
  id          CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  name        VARCHAR(80) NOT NULL,
  is_system   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_roles_org_id (org_id, id),
  UNIQUE KEY uq_roles_name (org_id, name),
  CONSTRAINT fk_roles_org FOREIGN KEY (org_id) REFERENCES organizations (id)
) ENGINE=InnoDB;

-- One row per role, record type and action (section 6).
CREATE TABLE IF NOT EXISTS role_permissions (
  org_id       CHAR(36) CHARACTER SET ascii NOT NULL,
  role_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  object_key   VARCHAR(64) NOT NULL,      -- contact, school_branch, deal, ... or '*'
  action       ENUM('view','create','edit','delete','bulk_edit','import','export','manage') NOT NULL,
  scope        ENUM('all','team','own','none') NOT NULL,
  PRIMARY KEY (role_id, object_key, action),
  CONSTRAINT fk_rp_role FOREIGN KEY (org_id, role_id) REFERENCES roles (org_id, id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS user_roles (
  org_id   CHAR(36) CHARACTER SET ascii NOT NULL,
  user_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  role_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  PRIMARY KEY (user_id),                  -- exactly one role per user
  CONSTRAINT fk_ur_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_ur_role FOREIGN KEY (org_id, role_id) REFERENCES roles (org_id, id)
) ENGINE=InnoDB;

-- Better Auth tables (column names follow Better Auth, org_id added).
CREATE TABLE IF NOT EXISTS auth_sessions (
  id          CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  user_id     CHAR(36) CHARACTER SET ascii NOT NULL,
  token       VARCHAR(255) NOT NULL,
  expires_at  DATETIME(3) NOT NULL,
  ip_address  VARCHAR(45) NULL,
  user_agent  VARCHAR(500) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_auth_sessions_token (token),
  KEY ix_auth_sessions_user (org_id, user_id),
  CONSTRAINT fk_as_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_accounts (
  id                        CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id                    CHAR(36) CHARACTER SET ascii NOT NULL,
  user_id                   CHAR(36) CHARACTER SET ascii NOT NULL,
  account_id                VARCHAR(255) NOT NULL,
  provider_id               VARCHAR(64) NOT NULL,   -- 'google'
  access_token              TEXT NULL,              -- encrypted by the app
  refresh_token             TEXT NULL,              -- encrypted by the app
  id_token                  TEXT NULL,
  access_token_expires_at   DATETIME(3) NULL,
  refresh_token_expires_at  DATETIME(3) NULL,
  scope                     VARCHAR(2000) NULL,
  created_at                DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at                DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_auth_accounts (provider_id, account_id),
  CONSTRAINT fk_aa_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_verifications (
  id          CHAR(36) CHARACTER SET ascii NOT NULL,
  identifier  VARCHAR(320) NOT NULL,
  value       VARCHAR(500) NOT NULL,
  expires_at  DATETIME(3) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_auth_verifications_identifier (identifier)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS login_events (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  user_id     CHAR(36) CHARACTER SET ascii NULL,
  email       VARCHAR(320) NULL,
  ip          VARCHAR(45) NULL,
  user_agent  VARCHAR(500) NULL,
  country     CHAR(2) NULL,
  success     BOOLEAN NOT NULL,
  at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_login_events_user (org_id, user_id, at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS api_keys (
  id            CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id        CHAR(36) CHARACTER SET ascii NOT NULL,
  name          VARCHAR(120) NOT NULL,
  key_hash      CHAR(64) CHARACTER SET ascii NOT NULL,   -- SHA-256, the key itself is never stored
  key_prefix    VARCHAR(12) NOT NULL,                    -- shown in the UI to tell keys apart
  scopes        JSON NOT NULL DEFAULT (JSON_ARRAY()),
  expires_at    DATETIME(3) NULL,
  last_used_at  DATETIME(3) NULL,
  revoked_at    DATETIME(3) NULL,
  created_by    CHAR(36) CHARACTER SET ascii NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_api_keys_org_id (org_id, id),
  UNIQUE KEY uq_api_keys_hash (key_hash),
  CONSTRAINT fk_api_keys_org FOREIGN KEY (org_id) REFERENCES organizations (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS policy_acceptances (
  id           CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id       CHAR(36) CHARACTER SET ascii NOT NULL,
  user_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  policy_key   VARCHAR(64) NOT NULL,
  version      VARCHAR(32) NOT NULL,
  accepted_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_policy_acceptances (user_id, policy_key, version),
  CONSTRAINT fk_pa_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id)
) ENGINE=InnoDB;

-- ===== Metadata (the engine's configuration) ==========================

CREATE TABLE IF NOT EXISTS object_types (
  id                CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id            CHAR(36) CHARACTER SET ascii NOT NULL,
  `key`             VARCHAR(64) NOT NULL,     -- contact, school_branch, school_group, product, lead, deal, task, or custom
  singular          VARCHAR(80) NOT NULL,
  plural            VARCHAR(80) NOT NULL,
  is_custom         BOOLEAN NOT NULL DEFAULT FALSE,
  display_property  VARCHAR(64) NOT NULL DEFAULT 'name',
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_object_types_org_id (org_id, id),
  UNIQUE KEY uq_object_types_key (org_id, `key`),
  CONSTRAINT fk_ot_org FOREIGN KEY (org_id) REFERENCES organizations (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS property_groups (
  id              CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id          CHAR(36) CHARACTER SET ascii NOT NULL,
  object_type_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  name            VARCHAR(120) NOT NULL,
  position        INT NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uq_property_groups_org_id (org_id, id),
  UNIQUE KEY uq_property_groups_name (org_id, object_type_id, name),
  CONSTRAINT fk_pg_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS property_definitions (
  id              CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id          CHAR(36) CHARACTER SET ascii NOT NULL,
  object_type_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  group_id        CHAR(36) CHARACTER SET ascii NULL,
  `key`           VARCHAR(64) NOT NULL,       -- fixed once created
  label           VARCHAR(160) NOT NULL,
  field_type      ENUM('text','textarea','number','currency','date','datetime','dropdown','multi_select',
                       'radio','checkbox','phone','email','url','user','record_link','calculated') NOT NULL,
  storage         ENUM('column','props') NOT NULL DEFAULT 'props',
  options         JSON NULL,
  validation      JSON NULL,
  help_text       VARCHAR(500) NULL,
  is_required     BOOLEAN NOT NULL DEFAULT FALSE,
  is_unique       BOOLEAN NOT NULL DEFAULT FALSE,
  is_read_only    BOOLEAN NOT NULL DEFAULT FALSE,
  is_filterable   BOOLEAN NOT NULL DEFAULT TRUE,
  is_sortable     BOOLEAN NOT NULL DEFAULT TRUE,
  has_index       BOOLEAN NOT NULL DEFAULT FALSE,   -- set when the background job adds a functional index
  is_system       BOOLEAN NOT NULL DEFAULT FALSE,
  position        INT NOT NULL DEFAULT 0,
  archived_at     DATETIME(3) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_property_definitions_key (org_id, object_type_id, `key`),
  CONSTRAINT fk_pd_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id),
  CONSTRAINT fk_pd_group FOREIGN KEY (org_id, group_id) REFERENCES property_groups (org_id, id)
) ENGINE=InnoDB;

-- Hides a property or makes it read-only for a role (section 6).
CREATE TABLE IF NOT EXISTS property_permissions (
  org_id       CHAR(36) CHARACTER SET ascii NOT NULL,
  role_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  property_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  access       ENUM('hidden','read_only') NOT NULL,
  PRIMARY KEY (role_id, property_id),
  CONSTRAINT fk_pp_role FOREIGN KEY (org_id, role_id) REFERENCES roles (org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_pp_prop FOREIGN KEY (property_id) REFERENCES property_definitions (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS products (
  id           CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id       CHAR(36) CHARACTER SET ascii NOT NULL,
  code         VARCHAR(16) NOT NULL,      -- TDC, SURE, HIRE, CPAT
  name         VARCHAR(160) NOT NULL,
  description  TEXT NULL,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_products_org_id (org_id, id),
  UNIQUE KEY uq_products_code (org_id, code),
  CONSTRAINT fk_products_org FOREIGN KEY (org_id) REFERENCES organizations (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS pipelines (
  id          CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  product_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  name        VARCHAR(120) NOT NULL,
  position    INT NOT NULL DEFAULT 0,
  archived_at DATETIME(3) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_pipelines_org_id (org_id, id),
  UNIQUE KEY uq_pipelines_name (org_id, name),
  CONSTRAINT fk_pipelines_product FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS pipeline_stages (
  id                   CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id               CHAR(36) CHARACTER SET ascii NOT NULL,
  pipeline_id          CHAR(36) CHARACTER SET ascii NOT NULL,
  name                 VARCHAR(120) NOT NULL,
  position             INT NOT NULL,
  probability          DECIMAL(5,2) NOT NULL DEFAULT 0,
  state                ENUM('open','won','lost') NOT NULL DEFAULT 'open',
  required_properties  JSON NOT NULL DEFAULT (JSON_ARRAY()),
  archived_at          DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_stage_pipeline (org_id, pipeline_id, id),   -- lets deals check stage belongs to pipeline
  UNIQUE KEY uq_stage_position (pipeline_id, position),
  CONSTRAINT fk_stages_pipeline FOREIGN KEY (org_id, pipeline_id) REFERENCES pipelines (org_id, id) ON DELETE CASCADE,
  CONSTRAINT ck_stage_probability CHECK (probability BETWEEN 0 AND 100)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS association_types (
  id             CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id         CHAR(36) CHARACTER SET ascii NOT NULL,
  from_type      VARCHAR(64) NOT NULL,
  to_type        VARCHAR(64) NOT NULL,
  label          VARCHAR(80) NOT NULL,
  inverse_label  VARCHAR(80) NOT NULL,
  max_per_from   INT NULL,                 -- e.g. 1 for "primary branch"
  is_system      BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (id),
  UNIQUE KEY uq_assoc_types_org_id (org_id, id),
  UNIQUE KEY uq_assoc_types (org_id, from_type, to_type, label),
  CONSTRAINT fk_at_org FOREIGN KEY (org_id) REFERENCES organizations (id)
) ENGINE=InnoDB;

-- ===== Records ========================================================
-- Every record table has: org_id, owner_id, props JSON (custom properties),
-- original_source, original_source_detail, latest_source, created/updated
-- by and at, deleted_at (soft delete, purged after 90 days).

CREATE TABLE IF NOT EXISTS school_groups (
  id                      CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id                  CHAR(36) CHARACTER SET ascii NOT NULL,
  name                    VARCHAR(255) NOT NULL,
  head_office_address     VARCHAR(500) NULL,
  website_domain          VARCHAR(255) NULL,
  branch_count            INT NOT NULL DEFAULT 0,
  owner_id                CHAR(36) CHARACTER SET ascii NULL,
  props                   JSON NOT NULL DEFAULT (JSON_OBJECT()),
  original_source         VARCHAR(40) NOT NULL DEFAULT 'Manual',
  original_source_detail  VARCHAR(255) NULL,
  latest_source           VARCHAR(40) NULL,
  created_by              CHAR(36) CHARACTER SET ascii NULL,
  updated_by              CHAR(36) CHARACTER SET ascii NULL,
  created_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at              DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_school_groups_org_id (org_id, id),
  KEY ix_school_groups_owner (org_id, owner_id),
  FULLTEXT KEY ft_school_groups_name (name),
  CONSTRAINT fk_sg_org FOREIGN KEY (org_id) REFERENCES organizations (id),
  CONSTRAINT ck_sg_props CHECK (JSON_TYPE(props) = 'OBJECT')
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS school_branches (
  id                      CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id                  CHAR(36) CHARACTER SET ascii NOT NULL,
  school_name             VARCHAR(255) NOT NULL,
  branch_name             VARCHAR(255) NULL,
  school_group_id         CHAR(36) CHARACTER SET ascii NULL,
  address_line1           VARCHAR(255) NULL,
  address_line2           VARCHAR(255) NULL,
  locality                VARCHAR(160) NULL,
  city                    VARCHAR(120) NULL,
  district                VARCHAR(120) NULL,
  state                   VARCHAR(120) NULL,
  pin_code                VARCHAR(10) NULL,
  country                 CHAR(2) NOT NULL DEFAULT 'IN',
  phone_e164              VARCHAR(20) NULL,
  website_domain          VARCHAR(255) NULL,
  board                   VARCHAR(40) NULL,      -- CBSE, ICSE, IB, Cambridge, State
  owner_id                CHAR(36) CHARACTER SET ascii NULL,
  props                   JSON NOT NULL DEFAULT (JSON_OBJECT()),
  original_source         VARCHAR(40) NOT NULL DEFAULT 'Manual',
  original_source_detail  VARCHAR(255) NULL,
  latest_source           VARCHAR(40) NULL,
  created_by              CHAR(36) CHARACTER SET ascii NULL,
  updated_by              CHAR(36) CHARACTER SET ascii NULL,
  created_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at              DATETIME(3) NULL,
  -- duplicate guard: normalised name + PIN code, only among live rows
  dedupe_key              VARCHAR(300) GENERATED ALWAYS AS
                            (IF(deleted_at IS NULL, CONCAT(LOWER(TRIM(school_name)), '|', LOWER(TRIM(IFNULL(branch_name,''))), '|', IFNULL(pin_code,'')), NULL)) VIRTUAL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_school_branches_org_id (org_id, id),
  UNIQUE KEY uq_school_branches_dedupe (org_id, dedupe_key),
  KEY ix_school_branches_group (org_id, school_group_id),
  KEY ix_school_branches_place (org_id, state, city),
  KEY ix_school_branches_owner (org_id, owner_id),
  FULLTEXT KEY ft_school_branches_name (school_name, branch_name),
  CONSTRAINT fk_sb_group FOREIGN KEY (org_id, school_group_id) REFERENCES school_groups (org_id, id),
  CONSTRAINT fk_sb_owner FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id),
  CONSTRAINT ck_sb_props CHECK (JSON_TYPE(props) = 'OBJECT')
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS contacts (
  id                      CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id                  CHAR(36) CHARACTER SET ascii NOT NULL,
  first_name              VARCHAR(120) NULL,
  last_name               VARCHAR(120) NULL,
  email                   VARCHAR(320) NULL,
  phone_e164              VARCHAR(20) NULL,
  mobile_e164             VARCHAR(20) NULL,
  designation             VARCHAR(80) NULL,      -- Principal, Vice Principal, School Head, HR Head, MD, CEO ...
  owner_id                CHAR(36) CHARACTER SET ascii NULL,
  lifecycle_stage         VARCHAR(40) NULL,
  lead_status             VARCHAR(40) NULL,
  primary_branch_id       CHAR(36) CHARACTER SET ascii NULL,
  whatsapp_consent        ENUM('unknown','opted_in','opted_out') NOT NULL DEFAULT 'unknown',
  last_activity_at        DATETIME(3) NULL,
  props                   JSON NOT NULL DEFAULT (JSON_OBJECT()),
  original_source         VARCHAR(40) NOT NULL DEFAULT 'Manual',
  original_source_detail  VARCHAR(255) NULL,
  latest_source           VARCHAR(40) NULL,
  created_by              CHAR(36) CHARACTER SET ascii NULL,
  updated_by              CHAR(36) CHARACTER SET ascii NULL,
  created_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at              DATETIME(3) NULL,
  email_live              VARCHAR(320) GENERATED ALWAYS AS (IF(deleted_at IS NULL, LOWER(email), NULL)) VIRTUAL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_contacts_org_id (org_id, id),
  UNIQUE KEY uq_contacts_email (org_id, email_live),
  KEY ix_contacts_owner (org_id, owner_id),
  KEY ix_contacts_phone (org_id, phone_e164),
  KEY ix_contacts_mobile (org_id, mobile_e164),
  KEY ix_contacts_branch (org_id, primary_branch_id),
  KEY ix_contacts_last_activity (org_id, last_activity_at),
  FULLTEXT KEY ft_contacts_name (first_name, last_name, email),
  CONSTRAINT fk_contacts_owner FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id),
  CONSTRAINT fk_contacts_branch FOREIGN KEY (org_id, primary_branch_id) REFERENCES school_branches (org_id, id),
  CONSTRAINT ck_contacts_props CHECK (JSON_TYPE(props) = 'OBJECT')
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS leads (
  id                      CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id                  CHAR(36) CHARACTER SET ascii NOT NULL,
  title                   VARCHAR(255) NOT NULL,
  contact_id              CHAR(36) CHARACTER SET ascii NULL,
  branch_id               CHAR(36) CHARACTER SET ascii NULL,
  product_id              CHAR(36) CHARACTER SET ascii NULL,
  status                  ENUM('new','working','qualified','disqualified','converted') NOT NULL DEFAULT 'new',
  disqualify_reason       VARCHAR(255) NULL,
  owner_id                CHAR(36) CHARACTER SET ascii NULL,
  converted_deal_id       CHAR(36) CHARACTER SET ascii NULL,
  converted_at            DATETIME(3) NULL,
  props                   JSON NOT NULL DEFAULT (JSON_OBJECT()),
  original_source         VARCHAR(40) NOT NULL DEFAULT 'Manual',
  original_source_detail  VARCHAR(255) NULL,
  latest_source           VARCHAR(40) NULL,
  created_by              CHAR(36) CHARACTER SET ascii NULL,
  updated_by              CHAR(36) CHARACTER SET ascii NULL,
  created_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at              DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_leads_org_id (org_id, id),
  KEY ix_leads_owner_status (org_id, owner_id, status),
  KEY ix_leads_contact (org_id, contact_id),
  CONSTRAINT fk_leads_contact FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  CONSTRAINT fk_leads_branch FOREIGN KEY (org_id, branch_id) REFERENCES school_branches (org_id, id),
  CONSTRAINT fk_leads_product FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, id),
  CONSTRAINT fk_leads_owner FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id),
  CONSTRAINT ck_leads_props CHECK (JSON_TYPE(props) = 'OBJECT')
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS deals (
  id                      CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id                  CHAR(36) CHARACTER SET ascii NOT NULL,
  name                    VARCHAR(255) NOT NULL,
  pipeline_id             CHAR(36) CHARACTER SET ascii NOT NULL,
  stage_id                CHAR(36) CHARACTER SET ascii NOT NULL,
  amount                  DECIMAL(14,2) NULL,
  currency                CHAR(3) NOT NULL DEFAULT 'INR',
  amount_inr              DECIMAL(14,2) NULL,
  quantity                INT NULL,             -- e.g. number of teachers
  close_date              DATE NULL,
  probability             DECIMAL(5,2) NULL,
  owner_id                CHAR(36) CHARACTER SET ascii NULL,
  lost_reason             VARCHAR(255) NULL,
  stage_entered_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  closed_at               DATETIME(3) NULL,
  props                   JSON NOT NULL DEFAULT (JSON_OBJECT()),
  original_source         VARCHAR(40) NOT NULL DEFAULT 'Manual',
  original_source_detail  VARCHAR(255) NULL,
  latest_source           VARCHAR(40) NULL,
  created_by              CHAR(36) CHARACTER SET ascii NULL,
  updated_by              CHAR(36) CHARACTER SET ascii NULL,
  created_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at              DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_deals_org_id (org_id, id),
  KEY ix_deals_board (org_id, pipeline_id, stage_id),
  KEY ix_deals_owner_close (org_id, owner_id, close_date),
  -- the stage must belong to the deal's pipeline
  CONSTRAINT fk_deals_stage FOREIGN KEY (org_id, pipeline_id, stage_id) REFERENCES pipeline_stages (org_id, pipeline_id, id),
  CONSTRAINT fk_deals_owner FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id),
  CONSTRAINT ck_deals_props CHECK (JSON_TYPE(props) = 'OBJECT')
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS custom_records (
  id                      CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id                  CHAR(36) CHARACTER SET ascii NOT NULL,
  object_type_id          CHAR(36) CHARACTER SET ascii NOT NULL,
  name                    VARCHAR(255) NOT NULL,
  owner_id                CHAR(36) CHARACTER SET ascii NULL,
  props                   JSON NOT NULL DEFAULT (JSON_OBJECT()),
  original_source         VARCHAR(40) NOT NULL DEFAULT 'Manual',
  original_source_detail  VARCHAR(255) NULL,
  latest_source           VARCHAR(40) NULL,
  created_by              CHAR(36) CHARACTER SET ascii NULL,
  updated_by              CHAR(36) CHARACTER SET ascii NULL,
  created_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at              DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_custom_records_org_id (org_id, id),
  KEY ix_custom_records_type (org_id, object_type_id),
  CONSTRAINT fk_cr_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id),
  CONSTRAINT ck_cr_props CHECK (JSON_TYPE(props) = 'OBJECT')
) ENGINE=InnoDB;

-- Links between any two records (contact <-> branch, deal <-> contact, ...).
CREATE TABLE IF NOT EXISTS associations (
  id                   CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id               CHAR(36) CHARACTER SET ascii NOT NULL,
  association_type_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  from_type            VARCHAR(64) NOT NULL,
  from_id              CHAR(36) CHARACTER SET ascii NOT NULL,
  to_type              VARCHAR(64) NOT NULL,
  to_id                CHAR(36) CHARACTER SET ascii NOT NULL,
  is_primary           BOOLEAN NOT NULL DEFAULT FALSE,
  created_by           CHAR(36) CHARACTER SET ascii NULL,
  created_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at           DATETIME(3) NULL,
  live_key             CHAR(1) GENERATED ALWAYS AS (IF(deleted_at IS NULL, '1', NULL)) VIRTUAL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_associations_live (association_type_id, from_id, to_id, live_key),
  KEY ix_associations_from (org_id, from_type, from_id),
  KEY ix_associations_to (org_id, to_type, to_id),
  CONSTRAINT fk_assoc_type FOREIGN KEY (org_id, association_type_id) REFERENCES association_types (org_id, id)
) ENGINE=InnoDB;

-- ===== History ========================================================
-- Partitioned by month (MySQL partitioned tables cannot have foreign keys,
-- so these two tables are append-only and checked by the application).
-- A monthly job adds next month's partition and can archive old ones to R2.

CREATE TABLE IF NOT EXISTS property_history (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id         CHAR(36) CHARACTER SET ascii NOT NULL,
  object_type    VARCHAR(64) NOT NULL,
  record_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  property_key   VARCHAR(64) NOT NULL,
  old_value      JSON NULL,
  new_value      JSON NULL,
  changed_by     CHAR(36) CHARACTER SET ascii NULL,
  change_source  ENUM('ui','import','workflow','api','agent','system') NOT NULL,
  changed_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id, changed_at),
  KEY ix_property_history_record (org_id, record_id, changed_at)
) ENGINE=InnoDB
PARTITION BY RANGE COLUMNS (changed_at) (
  PARTITION p2026_12 VALUES LESS THAN ('2027-01-01'),
  PARTITION p2027_01 VALUES LESS THAN ('2027-02-01'),
  PARTITION p2027_02 VALUES LESS THAN ('2027-03-01'),
  PARTITION p2027_03 VALUES LESS THAN ('2027-04-01'),
  PARTITION pmax     VALUES LESS THAN (MAXVALUE)
);

CREATE TABLE IF NOT EXISTS deal_stage_history (
  id             CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id         CHAR(36) CHARACTER SET ascii NOT NULL,
  deal_id        CHAR(36) CHARACTER SET ascii NOT NULL,
  pipeline_id    CHAR(36) CHARACTER SET ascii NOT NULL,
  from_stage_id  CHAR(36) CHARACTER SET ascii NULL,
  to_stage_id    CHAR(36) CHARACTER SET ascii NOT NULL,
  entered_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  exited_at      DATETIME(3) NULL,
  changed_by     CHAR(36) CHARACTER SET ascii NULL,
  PRIMARY KEY (id),
  KEY ix_dsh_deal (org_id, deal_id, entered_at),
  CONSTRAINT fk_dsh_deal FOREIGN KEY (org_id, deal_id) REFERENCES deals (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS association_history (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id          CHAR(36) CHARACTER SET ascii NOT NULL,
  association_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  action          ENUM('added','removed') NOT NULL,
  by_user         CHAR(36) CHARACTER SET ascii NULL,
  at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_ah_association (org_id, association_id)
) ENGINE=InnoDB;

-- ===== Activities =====================================================

CREATE TABLE IF NOT EXISTS activities (
  id                CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id            CHAR(36) CHARACTER SET ascii NOT NULL,
  type              ENUM('note','call','meeting','email','whatsapp','task') NOT NULL,
  subject           VARCHAR(500) NULL,
  body              MEDIUMTEXT NULL,
  occurred_at       DATETIME(3) NULL,
  due_at            DATETIME(3) NULL,
  status            VARCHAR(40) NULL,
  priority          ENUM('low','normal','high') NULL,
  owner_id          CHAR(36) CHARACTER SET ascii NULL,
  direction         ENUM('inbound','outbound') NULL,
  outcome           VARCHAR(80) NULL,
  duration_seconds  INT NULL,
  external_id       VARCHAR(255) NULL,      -- Gmail / Calendar id for synced items
  metadata          JSON NULL,
  created_by        CHAR(36) CHARACTER SET ascii NULL,
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at        DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_activities_org_id (org_id, id),
  UNIQUE KEY uq_activities_external (org_id, type, external_id),
  KEY ix_activities_type_time (org_id, type, occurred_at),
  KEY ix_activities_tasks (org_id, owner_id, type, status, due_at),
  CONSTRAINT fk_activities_owner FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS activity_links (
  org_id       CHAR(36) CHARACTER SET ascii NOT NULL,
  activity_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  object_type  VARCHAR(64) NOT NULL,
  record_id    CHAR(36) CHARACTER SET ascii NOT NULL,
  PRIMARY KEY (activity_id, object_type, record_id),
  KEY ix_activity_links_record (org_id, object_type, record_id, activity_id),
  CONSTRAINT fk_al_activity FOREIGN KEY (org_id, activity_id) REFERENCES activities (org_id, id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id                 CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id             CHAR(36) CHARACTER SET ascii NOT NULL,
  contact_id         CHAR(36) CHARACTER SET ascii NULL,      -- NULL = unmatched queue
  activity_id        CHAR(36) CHARACTER SET ascii NULL,
  direction          ENUM('inbound','outbound') NOT NULL,
  phone_e164         VARCHAR(20) NOT NULL,
  body               TEXT NULL,
  media_url          VARCHAR(1000) NULL,
  template_name      VARCHAR(120) NULL,
  variables          JSON NULL,
  crm_message_id     CHAR(36) CHARACTER SET ascii NULL,
  vendor_message_id  VARCHAR(255) NULL,
  status             ENUM('queued','sent','delivered','read','failed','received') NOT NULL DEFAULT 'queued',
  status_at          DATETIME(3) NULL,
  error              VARCHAR(1000) NULL,
  attempts           INT NOT NULL DEFAULT 0,
  created_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_wa_vendor (org_id, vendor_message_id),
  UNIQUE KEY uq_wa_crm (crm_message_id),
  KEY ix_wa_contact (org_id, contact_id, created_at),
  CONSTRAINT fk_wa_contact FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS notifications (
  id          CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  user_id     CHAR(36) CHARACTER SET ascii NOT NULL,
  kind        VARCHAR(64) NOT NULL,
  payload     JSON NOT NULL,
  read_at     DATETIME(3) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_notifications_user (org_id, user_id, read_at),
  CONSTRAINT fk_notifications_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ===== Segments and views =============================================

CREATE TABLE IF NOT EXISTS segments (
  id                 CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id             CHAR(36) CHARACTER SET ascii NOT NULL,
  object_type_id     CHAR(36) CHARACTER SET ascii NOT NULL,
  name               VARCHAR(200) NOT NULL,
  kind               ENUM('dynamic','static','snapshot') NOT NULL,
  filter             JSON NULL,
  folder             VARCHAR(120) NULL,
  size               INT NOT NULL DEFAULT 0,
  depends_on_time    BOOLEAN NOT NULL DEFAULT FALSE,
  last_evaluated_at  DATETIME(3) NULL,
  created_by         CHAR(36) CHARACTER SET ascii NULL,
  created_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_segments_org_id (org_id, id),
  UNIQUE KEY uq_segments_name (org_id, name),
  CONSTRAINT fk_segments_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS segment_members (
  org_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  segment_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  record_id   CHAR(36) CHARACTER SET ascii NOT NULL,
  added_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (segment_id, record_id),
  KEY ix_segment_members_record (org_id, record_id),
  CONSTRAINT fk_sm_segment FOREIGN KEY (org_id, segment_id) REFERENCES segments (org_id, id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS segment_events (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  segment_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  record_id   CHAR(36) CHARACTER SET ascii NOT NULL,
  event       ENUM('joined','left') NOT NULL,
  at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_segment_events (org_id, segment_id, at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS segment_size_daily (
  org_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  segment_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  day         DATE NOT NULL,
  size        INT NOT NULL,
  PRIMARY KEY (segment_id, day),
  CONSTRAINT fk_ssd_segment FOREIGN KEY (org_id, segment_id) REFERENCES segments (org_id, id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS saved_views (
  id              CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id          CHAR(36) CHARACTER SET ascii NOT NULL,
  object_type_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  owner_id        CHAR(36) CHARACTER SET ascii NULL,
  team_id         CHAR(36) CHARACTER SET ascii NULL,
  visibility      ENUM('private','team','everyone') NOT NULL DEFAULT 'private',
  name            VARCHAR(160) NOT NULL,
  view_columns    JSON NOT NULL,
  filter          JSON NULL,
  sort            JSON NULL,
  is_default      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_saved_views (org_id, object_type_id, owner_id),
  CONSTRAINT fk_sv_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
) ENGINE=InnoDB;

-- ===== Automation, data movement and integrations =====================

CREATE TABLE IF NOT EXISTS workflows (
  id                 CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id             CHAR(36) CHARACTER SET ascii NOT NULL,
  name               VARCHAR(200) NOT NULL,
  object_type_id     CHAR(36) CHARACTER SET ascii NOT NULL,
  status             ENUM('draft','test','active','paused') NOT NULL DEFAULT 'draft',
  active_version_id  CHAR(36) CHARACTER SET ascii NULL,
  created_by         CHAR(36) CHARACTER SET ascii NULL,
  created_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_workflows_org_id (org_id, id),
  UNIQUE KEY uq_workflows_name (org_id, name),
  CONSTRAINT fk_wf_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS workflow_versions (
  id           CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id       CHAR(36) CHARACTER SET ascii NOT NULL,
  workflow_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  version      INT NOT NULL,
  definition   JSON NOT NULL,
  approved_by  CHAR(36) CHARACTER SET ascii NULL,
  approved_at  DATETIME(3) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_wfv_org_id (org_id, id),
  UNIQUE KEY uq_wfv_version (workflow_id, version),
  CONSTRAINT fk_wfv_wf FOREIGN KEY (org_id, workflow_id) REFERENCES workflows (org_id, id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS workflow_runs (
  id                   CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id               CHAR(36) CHARACTER SET ascii NOT NULL,
  workflow_version_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  record_id            CHAR(36) CHARACTER SET ascii NOT NULL,
  status               ENUM('running','waiting','done','failed','cancelled') NOT NULL DEFAULT 'running',
  current_step         VARCHAR(64) NULL,
  started_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at          DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_wfr_org_id (org_id, id),
  KEY ix_wfr_record (org_id, record_id),
  KEY ix_wfr_status (org_id, status),
  CONSTRAINT fk_wfr_version FOREIGN KEY (org_id, workflow_version_id) REFERENCES workflow_versions (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS workflow_step_logs (
  id       BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id   CHAR(36) CHARACTER SET ascii NOT NULL,
  run_id   CHAR(36) CHARACTER SET ascii NOT NULL,
  step_id  VARCHAR(64) NOT NULL,
  status   ENUM('ok','failed','skipped','waiting') NOT NULL,
  attempt  INT NOT NULL DEFAULT 1,
  output   JSON NULL,
  error    VARCHAR(2000) NULL,
  at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_wsl_run (org_id, run_id),
  CONSTRAINT fk_wsl_run FOREIGN KEY (org_id, run_id) REFERENCES workflow_runs (org_id, id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS imports (
  id              CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id          CHAR(36) CHARACTER SET ascii NOT NULL,
  object_type_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  file_key        VARCHAR(500) NOT NULL,      -- file lives in Cloudflare R2
  file_name       VARCHAR(255) NOT NULL,
  mapping         JSON NOT NULL,
  mode            ENUM('create','update','both') NOT NULL DEFAULT 'both',
  match_on        VARCHAR(64) NULL,
  status          ENUM('pending','running','done','failed','undone') NOT NULL DEFAULT 'pending',
  rows_total      INT NOT NULL DEFAULT 0,
  rows_created    INT NOT NULL DEFAULT 0,
  rows_updated    INT NOT NULL DEFAULT 0,
  rows_failed     INT NOT NULL DEFAULT 0,
  undo_until      DATETIME(3) NULL,
  created_by      CHAR(36) CHARACTER SET ascii NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_imports_org_id (org_id, id),
  KEY ix_imports_created (org_id, created_at),
  CONSTRAINT fk_imports_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS import_errors (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  import_id   CHAR(36) CHARACTER SET ascii NOT NULL,
  row_no      INT NOT NULL,
  errors      JSON NOT NULL,
  PRIMARY KEY (id),
  KEY ix_import_errors (org_id, import_id),
  CONSTRAINT fk_ie_import FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS exports (
  id              CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id          CHAR(36) CHARACTER SET ascii NOT NULL,
  object_type_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  filter          JSON NULL,
  row_count       INT NULL,
  file_key        VARCHAR(500) NULL,
  created_by      CHAR(36) CHARACTER SET ascii NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_exports_created (org_id, created_at),
  CONSTRAINT fk_exports_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS integrations (
  id                CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id            CHAR(36) CHARACTER SET ascii NOT NULL,
  kind              ENUM('gmail','calendar','sheets','whatsapp','webhook_out') NOT NULL,
  user_id           CHAR(36) CHARACTER SET ascii NULL,
  config            JSON NOT NULL,           -- URLs, header names, field mapping
  secret_encrypted  VARBINARY(2048) NULL,     -- encrypted with a server-held key
  status            ENUM('active','paused','error') NOT NULL DEFAULT 'active',
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_integrations_org_id (org_id, id),
  KEY ix_integrations_kind (org_id, kind),
  CONSTRAINT fk_integrations_org FOREIGN KEY (org_id) REFERENCES organizations (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id           CHAR(36) CHARACTER SET ascii NOT NULL,
  integration_id   CHAR(36) CHARACTER SET ascii NOT NULL,
  event_id         BIGINT UNSIGNED NULL,
  attempt          INT NOT NULL DEFAULT 1,
  status           ENUM('pending','delivered','failed') NOT NULL DEFAULT 'pending',
  status_code      INT NULL,
  error            VARCHAR(2000) NULL,
  next_attempt_at  DATETIME(3) NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_wd_pending (status, next_attempt_at),
  CONSTRAINT fk_wd_integration FOREIGN KEY (org_id, integration_id) REFERENCES integrations (org_id, id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Written in the same transaction as each change; the worker reads it with
-- SELECT ... FOR UPDATE SKIP LOCKED and hands events to the job queues.
CREATE TABLE IF NOT EXISTS outbox_events (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id        CHAR(36) CHARACTER SET ascii NOT NULL,
  type          VARCHAR(64) NOT NULL,
  object_type   VARCHAR(64) NULL,
  record_id     CHAR(36) CHARACTER SET ascii NULL,
  payload       JSON NOT NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  processed_at  DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY ix_outbox_pending (processed_at, id)
) ENGINE=InnoDB;

-- ===== Agent connection point and privacy =============================

CREATE TABLE IF NOT EXISTS enrichment_suggestions (
  id               CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id           CHAR(36) CHARACTER SET ascii NOT NULL,
  api_key_id       CHAR(36) CHARACTER SET ascii NOT NULL,
  object_type      VARCHAR(64) NOT NULL,
  record_id        CHAR(36) CHARACTER SET ascii NOT NULL,
  property_key     VARCHAR(64) NOT NULL,
  current_value    JSON NULL,
  suggested_value  JSON NOT NULL,
  source_url       VARCHAR(2000) NULL,
  retrieved_at     DATETIME(3) NULL,
  confidence       DECIMAL(3,2) NULL,
  status           ENUM('pending','approved','rejected','superseded') NOT NULL DEFAULT 'pending',
  reviewed_by      CHAR(36) CHARACTER SET ascii NULL,
  reviewed_at      DATETIME(3) NULL,
  note             VARCHAR(1000) NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_es_status (org_id, status, created_at),
  KEY ix_es_record (org_id, record_id),
  CONSTRAINT fk_es_key FOREIGN KEY (org_id, api_key_id) REFERENCES api_keys (org_id, id),
  CONSTRAINT ck_es_confidence CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS consent_records (
  id          CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  contact_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  purpose     VARCHAR(64) NOT NULL,        -- e.g. whatsapp_marketing, email_marketing
  status      ENUM('granted','withdrawn') NOT NULL,
  source      VARCHAR(64) NOT NULL,
  evidence    VARCHAR(1000) NULL,
  at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_consent (org_id, contact_id, purpose, at),
  CONSTRAINT fk_consent_contact FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS data_requests (
  id          CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id      CHAR(36) CHARACTER SET ascii NOT NULL,
  contact_id  CHAR(36) CHARACTER SET ascii NULL,
  kind        ENUM('access','correction','erasure') NOT NULL,
  status      ENUM('open','in_progress','done','rejected') NOT NULL DEFAULT 'open',
  due_at      DATETIME(3) NULL,
  handled_by  CHAR(36) CHARACTER SET ascii NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_data_requests (org_id, status, due_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS retention_policies (
  id              CHAR(36) CHARACTER SET ascii NOT NULL,
  org_id          CHAR(36) CHARACTER SET ascii NOT NULL,
  object_type_id  CHAR(36) CHARACTER SET ascii NOT NULL,
  keep_days       INT NOT NULL,
  notice_days     INT NOT NULL DEFAULT 30,
  PRIMARY KEY (id),
  UNIQUE KEY uq_retention (org_id, object_type_id),
  CONSTRAINT fk_ret_ot FOREIGN KEY (org_id, object_type_id) REFERENCES object_types (org_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS audit_log (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id       CHAR(36) CHARACTER SET ascii NOT NULL,
  actor_type   ENUM('user','api_key','system') NOT NULL,
  actor_id     CHAR(36) CHARACTER SET ascii NULL,
  action       VARCHAR(80) NOT NULL,
  object_type  VARCHAR(64) NULL,
  record_id    CHAR(36) CHARACTER SET ascii NULL,
  details      JSON NULL,
  ip           VARCHAR(45) NULL,
  at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id, at),
  KEY ix_audit_record (org_id, object_type, record_id),
  KEY ix_audit_time (org_id, at)
) ENGINE=InnoDB
PARTITION BY RANGE COLUMNS (at) (
  PARTITION p2026_12 VALUES LESS THAN ('2027-01-01'),
  PARTITION p2027_01 VALUES LESS THAN ('2027-02-01'),
  PARTITION p2027_02 VALUES LESS THAN ('2027-03-01'),
  PARTITION p2027_03 VALUES LESS THAN ('2027-04-01'),
  PARTITION pmax     VALUES LESS THAN (MAXVALUE)
);

-- ---------------------------------------------------------------------
-- PART C: starting configuration (no customer data)
-- Fixed ids so this part can be re-run safely.
-- ---------------------------------------------------------------------
SET @org := '00000000-0000-7000-8000-000000000001';

INSERT IGNORE INTO organizations (id, name, allowed_email_domains)
VALUES (@org, 'Suraasa', JSON_ARRAY('suraasa.com'));

INSERT IGNORE INTO object_types (id, org_id, `key`, singular, plural, display_property) VALUES
 ('00000000-0000-7000-8000-000000000101', @org, 'contact',       'Contact',       'Contacts',        'first_name'),
 ('00000000-0000-7000-8000-000000000102', @org, 'school_branch', 'School branch', 'School branches', 'school_name'),
 ('00000000-0000-7000-8000-000000000103', @org, 'school_group',  'School group',  'School groups',   'name'),
 ('00000000-0000-7000-8000-000000000104', @org, 'product',       'Product',       'Products',        'name'),
 ('00000000-0000-7000-8000-000000000105', @org, 'lead',          'Lead',          'Leads',           'title'),
 ('00000000-0000-7000-8000-000000000106', @org, 'deal',          'Deal',          'Deals',           'name'),
 ('00000000-0000-7000-8000-000000000107', @org, 'task',          'Task',          'Tasks',           'subject');

INSERT IGNORE INTO products (id, org_id, code, name) VALUES
 ('00000000-0000-7000-8000-000000000201', @org, 'TDC',  'TDC'),
 ('00000000-0000-7000-8000-000000000202', @org, 'SURE', 'SURE'),
 ('00000000-0000-7000-8000-000000000203', @org, 'HIRE', 'HIRE'),
 ('00000000-0000-7000-8000-000000000204', @org, 'CPAT', 'CPAT');

INSERT IGNORE INTO pipelines (id, org_id, product_id, name, position) VALUES
 ('00000000-0000-7000-8000-000000000301', @org, '00000000-0000-7000-8000-000000000201', 'TDC',  1),
 ('00000000-0000-7000-8000-000000000302', @org, '00000000-0000-7000-8000-000000000202', 'SURE', 2),
 ('00000000-0000-7000-8000-000000000303', @org, '00000000-0000-7000-8000-000000000203', 'HIRE', 3),
 ('00000000-0000-7000-8000-000000000304', @org, '00000000-0000-7000-8000-000000000204', 'CPAT', 4);

-- Example stages, the same for each pipeline. Admins rename, add and reorder
-- them in Settings > Pipelines; nothing here is final.
INSERT IGNORE INTO pipeline_stages (id, org_id, pipeline_id, name, position, probability, state)
SELECT CONCAT('00000000-0000-7000-8000-0000000', RIGHT(p.id, 3), LPAD(s.pos, 2, '0')), @org, p.id, s.name, s.pos, s.prob, s.state
FROM pipelines p
JOIN (SELECT 1 pos, 'New' name, 10 prob, 'open' state UNION ALL
      SELECT 2, 'Qualified', 25, 'open' UNION ALL
      SELECT 3, 'Demo done', 50, 'open' UNION ALL
      SELECT 4, 'Proposal sent', 70, 'open' UNION ALL
      SELECT 5, 'Won', 100, 'won' UNION ALL
      SELECT 6, 'Lost', 0, 'lost') s
WHERE p.org_id = @org;

INSERT IGNORE INTO roles (id, org_id, name, is_system) VALUES
 ('00000000-0000-7000-8000-000000000401', @org, 'Super Admin',   TRUE),
 ('00000000-0000-7000-8000-000000000402', @org, 'Org Admin',     TRUE),
 ('00000000-0000-7000-8000-000000000403', @org, 'Sales Manager', TRUE),
 ('00000000-0000-7000-8000-000000000404', @org, 'Manager',       TRUE),
 ('00000000-0000-7000-8000-000000000405', @org, 'Sales Rep',     TRUE),
 ('00000000-0000-7000-8000-000000000406', @org, 'Read Only',     TRUE);
-- First super admins (named by Sales Office, 30 Nov 2026). They start as
-- 'invited' and become 'active' the first time they sign in with Google.
INSERT IGNORE INTO users (id, org_id, email, name, status) VALUES
 ('00000000-0000-7000-8000-000000000501', @org, 'anisha.behera@suraasa.com',  'Anisha Ankita',  'invited'),
 ('00000000-0000-7000-8000-000000000502', @org, 'shrayansh.sood@suraasa.com', 'Shrayansh Sood', 'invited'),
 ('00000000-0000-7000-8000-000000000503', @org, 'manish@suraasa.com',         'Manish Pandey',  'invited');
INSERT IGNORE INTO user_roles (org_id, user_id, role_id) VALUES
 (@org, '00000000-0000-7000-8000-000000000501', '00000000-0000-7000-8000-000000000401'),
 (@org, '00000000-0000-7000-8000-000000000502', '00000000-0000-7000-8000-000000000401'),
 (@org, '00000000-0000-7000-8000-000000000503', '00000000-0000-7000-8000-000000000401');
-- Super Admin can do everything on every record type.
INSERT IGNORE INTO role_permissions (org_id, role_id, object_key, action, scope)
SELECT @org, '00000000-0000-7000-8000-000000000401', '*', a.action, 'all'
FROM (SELECT 'view' AS action UNION ALL SELECT 'create' UNION ALL SELECT 'edit'
      UNION ALL SELECT 'delete' UNION ALL SELECT 'bulk_edit' UNION ALL SELECT 'import'
      UNION ALL SELECT 'export' UNION ALL SELECT 'manage') a;
-- The detailed permissions for the other roles (the PRD matrix) are added by
-- the application on first start in Stage 6.

-- Quick check: should list the tables and return 'Suraasa'.
SHOW TABLES;
SELECT name FROM organizations;
SELECT u.name, u.email, r.name AS role FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id;
