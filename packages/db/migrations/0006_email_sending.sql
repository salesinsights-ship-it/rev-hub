-- Sending email to contacts from the CRM, and picking up replies (added 2026-12-04). Additive only: four new tables.
-- Sent emails and replies themselves are stored as activities (type 'email', allowed since 0000) linked to the
-- contact, so they show on the same timeline as notes, calls and meetings.

-- The mailboxes the CRM may send from. Each signs in to Gmail with a Google app password, sealed with
-- INTEGRATIONS_ENCRYPTION_KEY (never stored in plain text, never returned by the API, left out of backups).
CREATE TABLE IF NOT EXISTS email_accounts (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  email                  CITEXT NOT NULL,
  display_name           VARCHAR(120) NOT NULL,
  secret_sealed          TEXT NULL,
  daily_limit            INT NOT NULL DEFAULT 200 CHECK (daily_limit BETWEEN 1 AND 2000),
  status                 VARCHAR(16) NOT NULL DEFAULT 'needs_setup' CHECK (status IN ('needs_setup','active','error','paused')),
  last_error             VARCHAR(1000) NULL,
  imap_uid_validity      BIGINT NULL,
  imap_last_uid          BIGINT NULL,
  replies_checked_at     TIMESTAMPTZ(3) NULL,
  created_by             VARCHAR(36) NOT NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at             TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT uq_email_accounts_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_email_accounts_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_email_accounts_email ON email_accounts (org_id, email) WHERE deleted_at IS NULL;
CREATE OR REPLACE TRIGGER trg_email_accounts_updated_at BEFORE UPDATE ON email_accounts FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

-- One bulk send: who it goes to, which template and mailbox. The subject and body are copied in when it starts,
-- so later edits to the template do not change emails still waiting to go out.
CREATE TABLE IF NOT EXISTS email_batches (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  status                 VARCHAR(16) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sending','done','cancelled')),
  template_id            VARCHAR(36) NULL,
  account_id             VARCHAR(36) NULL,
  subject                VARCHAR(300) NULL,
  body                   TEXT NULL,
  use_other_emails       BOOLEAN NOT NULL DEFAULT FALSE,
  selected_count         INT NOT NULL DEFAULT 0,
  created_by             VARCHAR(36) NOT NULL,
  started_at             TIMESTAMPTZ(3) NULL,
  finished_at            TIMESTAMPTZ(3) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_email_batches_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_email_batches_template FOREIGN KEY (org_id, template_id) REFERENCES email_templates (org_id, id),
  CONSTRAINT fk_email_batches_account FOREIGN KEY (org_id, account_id) REFERENCES email_accounts (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_email_batches_org ON email_batches (org_id, created_at);
CREATE OR REPLACE TRIGGER trg_email_batches_updated_at BEFORE UPDATE ON email_batches FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

-- Each contact picked for a batch (selected), and each email to send (queued onward). One row per contact; a contact
-- that will not be emailed (no address, same address as another contact in the batch, unsubscribed) is 'skipped'
-- with the reason, so the counts shown before sending add up. The queue for sending is the 'queued' rows.
CREATE TABLE IF NOT EXISTS email_messages (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  batch_id               VARCHAR(36) NOT NULL,
  contact_id             VARCHAR(36) NOT NULL,
  to_email               CITEXT NULL,
  status                 VARCHAR(16) NOT NULL DEFAULT 'selected' CHECK (status IN ('selected','skipped','queued','sending','sent','failed','cancelled')),
  skip_reason            VARCHAR(32) NULL,
  attempts               INT NOT NULL DEFAULT 0,
  locked_until           TIMESTAMPTZ(3) NULL,
  error                  VARCHAR(1000) NULL,
  message_id             VARCHAR(255) NULL,
  activity_id            VARCHAR(36) NULL,
  sent_at                TIMESTAMPTZ(3) NULL,
  replied_at             TIMESTAMPTZ(3) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_email_messages_contact UNIQUE (batch_id, contact_id),
  CONSTRAINT fk_email_messages_batch FOREIGN KEY (org_id, batch_id) REFERENCES email_batches (org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_email_messages_contact FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_email_messages_batch ON email_messages (org_id, batch_id, status);
CREATE INDEX IF NOT EXISTS ix_email_messages_queue ON email_messages (status, created_at) WHERE status IN ('queued','sending');
CREATE INDEX IF NOT EXISTS ix_email_messages_sent ON email_messages (org_id, sent_at) WHERE status = 'sent';
CREATE UNIQUE INDEX IF NOT EXISTS uq_email_messages_message_id ON email_messages (org_id, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_email_messages_to ON email_messages (org_id, to_email) WHERE status = 'sent';

-- Addresses never to email again: people who unsubscribed, and addresses that bounced.
CREATE TABLE IF NOT EXISTS email_suppressions (
  org_id                 VARCHAR(36) NOT NULL,
  email                  CITEXT NOT NULL,
  reason                 VARCHAR(16) NOT NULL CHECK (reason IN ('unsubscribed','bounced','manual')),
  source                 VARCHAR(255) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (org_id, email),
  CONSTRAINT fk_email_suppressions_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);
