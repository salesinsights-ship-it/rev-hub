-- WhatsApp messages to contacts (added 2026-12-04). Additive only: one new column on email_templates, four new tables.
--
-- Templates: WhatsApp templates live in the same table as email templates, told apart by `channel`, so there is one
-- place to write messages. A WhatsApp template has no subject (stored as '').
--
-- Two ways to send, chosen per sender:
--   'phone'      Someone's own WhatsApp. Rev Hub never sends anything itself: it opens WhatsApp with the message
--                typed in, the person reads it and presses Send, then marks it sent. One at a time, with a small
--                daily cap, because WhatsApp bans personal numbers used for bulk messages.
--   'cloud_api'  A number on Meta's WhatsApp Business Platform (Cloud API). Rev Hub sends Meta-approved templates and
--                picks up delivery ticks and replies through Meta's webhook. Its access token is sealed with
--                INTEGRATIONS_ENCRYPTION_KEY and left out of backups.
-- Every message sent or received is also an activity (type 'whatsapp', allowed since 0000) on the contact's timeline,
-- and a row in whatsapp_messages (in 0000, unused until now) that holds Meta's message id and delivery status.

ALTER TABLE email_templates ADD COLUMN IF NOT EXISTS channel VARCHAR(16) NOT NULL DEFAULT 'email';
DO $$ BEGIN
  ALTER TABLE email_templates ADD CONSTRAINT ck_email_templates_channel CHECK (channel IN ('email','whatsapp'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- For Cloud API sending: the Meta template this Rev Hub template stands for, its language, and which merge field
-- fills each of Meta's numbered variables ({{1}}, {{2}} ...), e.g. ["first_name", "school_name"].
ALTER TABLE email_templates ADD COLUMN IF NOT EXISTS meta_template_name VARCHAR(512) NULL;
ALTER TABLE email_templates ADD COLUMN IF NOT EXISTS meta_language VARCHAR(16) NULL;
ALTER TABLE email_templates ADD COLUMN IF NOT EXISTS meta_variables JSONB NULL;

-- The WhatsApp numbers the CRM may use.
CREATE TABLE IF NOT EXISTS whatsapp_senders (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  kind                   VARCHAR(16) NOT NULL CHECK (kind IN ('phone','cloud_api')),
  label                  VARCHAR(120) NOT NULL,
  phone_e164             VARCHAR(20) NOT NULL,
  daily_limit            INT NOT NULL DEFAULT 30 CHECK (daily_limit BETWEEN 1 AND 100000),
  status                 VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('needs_setup','active','error','paused')),
  last_error             VARCHAR(1000) NULL,
  phone_number_id        VARCHAR(64) NULL,   -- Cloud API: Meta's id for the number
  waba_id                VARCHAR(64) NULL,   -- Cloud API: the WhatsApp Business Account id
  secret_sealed          TEXT NULL,          -- Cloud API: access token and app secret, sealed
  created_by             VARCHAR(36) NOT NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at             TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT uq_whatsapp_senders_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_whatsapp_senders_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_whatsapp_senders_phone ON whatsapp_senders (org_id, phone_e164, kind) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_whatsapp_senders_pnid ON whatsapp_senders (phone_number_id) WHERE deleted_at IS NULL AND phone_number_id IS NOT NULL;
CREATE OR REPLACE TRIGGER trg_whatsapp_senders_updated_at BEFORE UPDATE ON whatsapp_senders FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

-- One bulk send. The message is copied in when it starts, so later template edits do not change it.
CREATE TABLE IF NOT EXISTS whatsapp_batches (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  status                 VARCHAR(16) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sending','done','cancelled')),
  template_id            VARCHAR(36) NULL,
  sender_id              VARCHAR(36) NULL,
  body                   TEXT NULL,
  meta_template_name     VARCHAR(512) NULL,
  meta_language          VARCHAR(16) NULL,
  meta_variables         JSONB NULL,
  selected_count         INT NOT NULL DEFAULT 0,
  created_by             VARCHAR(36) NOT NULL,
  started_at             TIMESTAMPTZ(3) NULL,
  finished_at            TIMESTAMPTZ(3) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_whatsapp_batches_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_whatsapp_batches_template FOREIGN KEY (org_id, template_id) REFERENCES email_templates (org_id, id),
  CONSTRAINT fk_whatsapp_batches_sender FOREIGN KEY (org_id, sender_id) REFERENCES whatsapp_senders (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_whatsapp_batches_org ON whatsapp_batches (org_id, created_at);
CREATE OR REPLACE TRIGGER trg_whatsapp_batches_updated_at BEFORE UPDATE ON whatsapp_batches FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

-- Each contact picked for a batch. A contact who will not get a message (no mobile, landline only, same number as
-- another contact in the send, opted out) is 'skipped' with the reason, so the counts shown before sending add up.
-- Phone sends move queued -> opened (WhatsApp was opened for it) -> sent / failed / cancelled by hand.
CREATE TABLE IF NOT EXISTS whatsapp_batch_items (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  batch_id               VARCHAR(36) NOT NULL,
  contact_id             VARCHAR(36) NOT NULL,
  to_phone               VARCHAR(20) NULL,
  status                 VARCHAR(16) NOT NULL DEFAULT 'selected' CHECK (status IN ('selected','skipped','queued','opened','sending','sent','failed','cancelled')),
  skip_reason            VARCHAR(32) NULL,
  attempts               INT NOT NULL DEFAULT 0,
  locked_until           TIMESTAMPTZ(3) NULL,
  error                  VARCHAR(1000) NULL,
  whatsapp_message_id    VARCHAR(36) NULL,
  activity_id            VARCHAR(36) NULL,
  opened_at              TIMESTAMPTZ(3) NULL,
  sent_at                TIMESTAMPTZ(3) NULL,
  replied_at             TIMESTAMPTZ(3) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_whatsapp_batch_items_contact UNIQUE (batch_id, contact_id),
  CONSTRAINT fk_whatsapp_batch_items_batch FOREIGN KEY (org_id, batch_id) REFERENCES whatsapp_batches (org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_whatsapp_batch_items_contact FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_whatsapp_batch_items_batch ON whatsapp_batch_items (org_id, batch_id, status);
CREATE INDEX IF NOT EXISTS ix_whatsapp_batch_items_queue ON whatsapp_batch_items (status, created_at) WHERE status IN ('queued','sending');
CREATE INDEX IF NOT EXISTS ix_whatsapp_batch_items_sent ON whatsapp_batch_items (org_id, sent_at) WHERE status = 'sent';
CREATE INDEX IF NOT EXISTS ix_whatsapp_batch_items_phone ON whatsapp_batch_items (org_id, to_phone) WHERE status = 'sent';

-- Numbers never to message again: people who said stop (by reply or to the person sending), and numbers that
-- turned out not to be on WhatsApp.
CREATE TABLE IF NOT EXISTS whatsapp_suppressions (
  org_id                 VARCHAR(36) NOT NULL,
  phone_e164             VARCHAR(20) NOT NULL,
  reason                 VARCHAR(16) NOT NULL CHECK (reason IN ('opted_out','not_on_whatsapp','manual')),
  source                 VARCHAR(255) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (org_id, phone_e164),
  CONSTRAINT fk_whatsapp_suppressions_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);
