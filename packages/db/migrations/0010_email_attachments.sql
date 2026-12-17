-- Store one immutable copy per batch, including while waiting for the next daily quota.
ALTER TABLE email_batches ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS ix_email_contact_latest ON email_messages (org_id, contact_id, created_at DESC, id DESC)
  WHERE status IN ('sent', 'failed', 'queued', 'sending');
