-- REVHUB Google Sheet live sync (docs/google-sheet-sync.md), added 2026-12-12.
-- Additive only: indexes so "rows changed since X" reads stay fast as the tables grow. No data is changed.
CREATE INDEX IF NOT EXISTS ix_contacts_sync ON contacts (updated_at, id);
CREATE INDEX IF NOT EXISTS ix_school_branches_sync ON school_branches (updated_at, id);
CREATE INDEX IF NOT EXISTS ix_activities_sync ON activities (updated_at, id);
CREATE INDEX IF NOT EXISTS ix_deals_sync ON deals (updated_at, id);
CREATE INDEX IF NOT EXISTS ix_leads_sync ON leads (updated_at, id);
