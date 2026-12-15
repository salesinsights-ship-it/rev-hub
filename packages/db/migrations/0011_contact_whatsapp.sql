-- 0011: a WhatsApp number on contacts, for people whose WhatsApp is not their mobile.
-- Additive only: one new nullable column. No existing row is changed; when it is empty the CRM keeps using the mobile
-- number for WhatsApp, exactly as before. Can be dropped again without loss of any other data.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS whatsapp_e164 VARCHAR(20) NULL;
