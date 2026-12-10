-- Email-and-password sign-in, alongside Google (added 2026-12-02 while the Google sign-in app is not set up yet).
-- Better Auth keeps the password hash (scrypt, its default) on a "credential" row in auth_accounts.
-- Passwords are never stored in plain text and never written to the audit log.
ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS password TEXT NULL;

-- Set when an admin gives someone a temporary password (or the first-admin setup issues one).
-- The person must choose their own password before they can use the CRM.
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
