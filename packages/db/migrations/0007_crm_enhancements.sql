-- 0007_crm_enhancements: additive, backward-compatible schema for:
--   Phase 2: per-user table column preferences (user_table_preferences)
--   Phase 4: contact & lead disqualification metadata (disqualified_by, disqualified_at, contacts.disqualify_reason)
--   Phase 5: deal line items (deal_line_items)
--   Phase 6: idempotent engagement automation log (automation_executions)
-- Safe to re-run; never alters or deletes existing rows.

-- Phase 2: Per-user column visibility and order per object type
CREATE TABLE IF NOT EXISTS user_table_preferences (
  org_id      VARCHAR(36) NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  object_key  VARCHAR(64) NOT NULL,
  columns     JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at  TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (org_id, user_id, object_key),
  CONSTRAINT fk_utp_user FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE,
  CONSTRAINT ck_utp_columns CHECK (jsonb_typeof(columns) = 'array')
);
CREATE OR REPLACE TRIGGER trg_user_table_preferences_updated_at
  BEFORE UPDATE ON user_table_preferences FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

-- Phase 4: Disqualification tracking on contacts and leads (preserving all existing rows)
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS disqualify_reason VARCHAR(255) NULL;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS disqualified_by VARCHAR(36) NULL;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS disqualified_at TIMESTAMPTZ(3) NULL;

ALTER TABLE leads ADD COLUMN IF NOT EXISTS disqualified_by VARCHAR(36) NULL;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS disqualified_at TIMESTAMPTZ(3) NULL;

-- Phase 5: Deal line items (legacy deals with 0 line items retain their existing amount untouched)
CREATE TABLE IF NOT EXISTS deal_line_items (
  id              VARCHAR(36) NOT NULL,
  org_id          VARCHAR(36) NOT NULL,
  deal_id         VARCHAR(36) NOT NULL,
  product_id      VARCHAR(36) NULL,
  description     VARCHAR(255) NOT NULL,
  quantity        NUMERIC(12,2) NOT NULL DEFAULT 1,
  unit_price      NUMERIC(14,2) NOT NULL DEFAULT 0,
  discount_type   VARCHAR(16) NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none','percent','amount')),
  discount_value  NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_rate        NUMERIC(5,2) NOT NULL DEFAULT 0,
  subtotal        NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_amount      NUMERIC(14,2) NOT NULL DEFAULT 0,
  total           NUMERIC(14,2) NOT NULL DEFAULT 0,
  position        INT NOT NULL DEFAULT 0,
  created_by      VARCHAR(36) NULL,
  updated_by      VARCHAR(36) NULL,
  created_at      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at      TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_dli_deal FOREIGN KEY (org_id, deal_id) REFERENCES deals (org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_dli_product FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, id)
);
ALTER TABLE deal_line_items ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ(3) NULL;
CREATE INDEX IF NOT EXISTS ix_dli_deal ON deal_line_items (org_id, deal_id) WHERE deleted_at IS NULL;
CREATE OR REPLACE TRIGGER trg_deal_line_items_updated_at
  BEFORE UPDATE ON deal_line_items FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();

-- Phase 6: Idempotent engagement automation log
CREATE TABLE IF NOT EXISTS automation_executions (
  id               VARCHAR(36) NOT NULL,
  org_id           VARCHAR(36) NOT NULL,
  idempotency_key  VARCHAR(200) NOT NULL,
  event_id         BIGINT NULL,
  rule_key         VARCHAR(80) NOT NULL,
  object_type      VARCHAR(64) NOT NULL,
  record_id        VARCHAR(36) NOT NULL,
  status           VARCHAR(16) NOT NULL CHECK (status IN ('applied','skipped','failed')),
  details          JSONB NULL,
  error            VARCHAR(2000) NULL,
  created_at       TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT uq_automation_exec_idem UNIQUE (org_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS ix_automation_exec_record ON automation_executions (org_id, object_type, record_id, created_at DESC);
