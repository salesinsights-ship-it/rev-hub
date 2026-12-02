-- Saved analytical reports (added 2026-12-02). Additive only: one new table, nothing existing is changed.
-- A report stores what to measure, how to group it, the date range and filters as JSON (definition), and is run
-- on demand against the live records, limited to what the person viewing it may see.
-- (Custom fields need no change: they use property_definitions and each record's props column from 0000.)
CREATE TABLE IF NOT EXISTS reports (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  name                   VARCHAR(160) NOT NULL,
  description            VARCHAR(500) NULL,
  object_key             VARCHAR(64) NOT NULL,
  definition             JSONB NOT NULL,
  owner_id               VARCHAR(36) NOT NULL,
  visibility             VARCHAR(16) NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','everyone')),
  position               INT NOT NULL DEFAULT 0,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at             TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT uq_reports_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_reports_org FOREIGN KEY (org_id) REFERENCES organizations (id),
  CONSTRAINT fk_reports_owner FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id)
);
CREATE INDEX IF NOT EXISTS ix_reports_org ON reports (org_id, deleted_at);
CREATE OR REPLACE TRIGGER trg_reports_updated_at BEFORE UPDATE ON reports FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();
