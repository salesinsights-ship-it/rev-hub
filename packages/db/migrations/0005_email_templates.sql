-- Email templates (added 2026-12-04) for bulk email to contacts. Additive only: one new table, nothing existing changes.
-- A template is a subject and a plain-text body with merge fields such as {{first_name}} or
-- {{first_name ?? "Sir/Madam"}}, filled in for each contact when an email is sent.
-- Templates are shared with the whole organisation; removing one keeps the row (deleted_at) so past emails can still
-- say which template they came from.
CREATE TABLE IF NOT EXISTS email_templates (
  id                     VARCHAR(36) NOT NULL,
  org_id                 VARCHAR(36) NOT NULL,
  name                   VARCHAR(120) NOT NULL,
  subject                VARCHAR(300) NOT NULL,
  body                   TEXT NOT NULL,
  created_by             VARCHAR(36) NOT NULL,
  updated_by             VARCHAR(36) NULL,
  created_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at             TIMESTAMPTZ(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT uq_email_templates_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_email_templates_org FOREIGN KEY (org_id) REFERENCES organizations (id),
  CONSTRAINT fk_email_templates_creator FOREIGN KEY (org_id, created_by) REFERENCES users (org_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_email_templates_name ON email_templates (org_id, lower(name)) WHERE deleted_at IS NULL;
CREATE OR REPLACE TRIGGER trg_email_templates_updated_at BEFORE UPDATE ON email_templates FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();
