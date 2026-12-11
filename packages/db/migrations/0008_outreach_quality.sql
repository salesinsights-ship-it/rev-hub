-- 0008: omnichannel outreach, data verification and import duplicates.
-- Additive only: new nullable columns and a wider CHECK. No existing row is changed or removed, so it is safe to run on
-- the live database and every column can be dropped again without loss (see docs/crm-upgrade-plan.md, Rollback).

-- Contacts: LinkedIn profile, who verified the record and when, and the latest interaction's channel and disposition.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS linkedin_url VARCHAR(500) NULL;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ(3) NULL;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS verified_by VARCHAR(36) NULL;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS last_channel VARCHAR(16) NULL CHECK (last_channel IS NULL OR last_channel IN ('call','email','whatsapp','linkedin','meeting'));
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS last_disposition VARCHAR(60) NULL;
CREATE INDEX IF NOT EXISTS ix_contacts_verified ON contacts (org_id, verified_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_contacts_linkedin ON contacts (org_id, lower(linkedin_url)) WHERE deleted_at IS NULL AND linkedin_url IS NOT NULL;

-- Activities: LinkedIn joins the logged channels (WhatsApp was already allowed by the baseline).
ALTER TABLE activities DROP CONSTRAINT IF EXISTS activities_type_check;
ALTER TABLE activities ADD CONSTRAINT activities_type_check CHECK (type IN ('note','call','meeting','email','whatsapp','linkedin','task'));
CREATE INDEX IF NOT EXISTS ix_activities_outcome ON activities (org_id, type, outcome, occurred_at) WHERE deleted_at IS NULL;

-- Imports: rows skipped because the record already exists are counted and listed apart from rows that failed.
ALTER TABLE imports ADD COLUMN IF NOT EXISTS rows_duplicate INT NOT NULL DEFAULT 0;
ALTER TABLE import_errors ADD COLUMN IF NOT EXISTS kind VARCHAR(16) NOT NULL DEFAULT 'failed' CHECK (kind IN ('failed','duplicate'));
