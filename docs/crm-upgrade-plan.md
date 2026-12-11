# CRM upgrade: data quality and omnichannel outreach (December 2026)

## What changes in the database (migration 0008)

Additive only. No existing row is changed or removed when it runs.

| Table | Change | Why |
|---|---|---|
| contacts | `linkedin_url` | LinkedIn profile per contact (normalised to `https://www.linkedin.com/in/<slug>`) |
| contacts | `verified_at`, `verified_by` | A person confirmed the record; cleared automatically when a checked field changes |
| contacts | `last_channel`, `last_disposition` | Latest interaction's channel (call, email, WhatsApp, LinkedIn, meeting) and its status |
| activities | type `linkedin` allowed | LinkedIn steps are logged like calls (WhatsApp was already allowed) |
| imports | `rows_duplicate` | Rows skipped because the record already exists, counted apart from failures |
| import_errors | `kind` (`failed` / `duplicate`) | Error report separates duplicates from failures |

Existing columns reused: `lead_status` (disposition), `lifecycle_stage`, `last_activity_at`, `original_source`,
`original_source_detail`, `whatsapp_consent`, `property_history` (every field change, with who and when), `audit_log`.

## Field mapping for scraped or imported contact files

| Column in the file | CRM field | Rule |
|---|---|---|
| First name / Last name (or one Name column into First name) | firstName, lastName | Tidied later in the cleaning queue; not changed on import |
| Email | email | Must be valid; an existing email makes the row a **Duplicate** |
| Mobile | mobile | Stored as +91…; without an email, an existing mobile makes the row a **Duplicate** |
| Phone | phone | Stored as +91… |
| LinkedIn URL | linkedinUrl | Must be a linkedin.com/in or /company link; an existing profile makes the row a **Duplicate** |
| School, Branch | primaryBranchId | Matched by name "School, Branch"; must already exist (import schools first) |
| Designation | designation | One of the standard list |
| Lifecycle stage | lifecycleStage | One of the standard list |
| Disposition | leadStatus | One of the standard list (case is forgiven) |
| Owner email | ownerId | An active user; defaults to the person importing |
| Source | originalSource | Chosen once for the whole file on the import screen (for example "Scraped") |
| Source detail (provider, list, city) | originalSourceDetail | Defaults to the file name; never changes afterwards |

Import statuses: the import is **Pending**, then running, then **Successful** (done) or **Failed** (stopped). Each row is
created (successful), **Duplicate** (skipped, listed) or **Failed** (listed with the reason). "Check for duplicates
first" on the import screen reports duplicates before anything is written. The error report CSV has a Status column.

## Rules now enforced

- **Dispositions** come from one list (admins can edit it under Custom fields): New, Open, In progress, Connected,
  Qualified, Disqualified, Do not contact, Attempting, Interested, Not interested, Call back later, Wrong contact.
- **Lifecycle stages** move forward only (Subscriber → Lead → Marketing qualified → Sales qualified → Opportunity →
  Customer; "Other" sits outside the order). Only a CRM admin can move a contact back. The existing automatic rules keep
  running: a lead's status and a deal's stage move the linked contacts' lifecycle stage forward.
- **Verification** checks eight things: name, email, phone, school, source, owner, lifecycle stage, disposition.
  Missing ones make a record Incomplete. A complete record is Unverified until a person marks it Verified. Editing any
  checked field clears the mark.
- **Outreach channels**: Email (existing sending, with sent, bounced and replied tracked), WhatsApp (click-to-chat
  with templates, then logged: sent, delivered, read, replied, no response, wrong number, opted out; an opt-out sets
  WhatsApp consent), LinkedIn (logged by hand: connection request, connected, message, replied, no response, profile
  not found). No automated LinkedIn messaging or scraping.
- **Cleaning** proposes fixes (name spacing and case, non-standard dispositions) and flags problems (invalid email,
  phone, missing items). Nothing changes until an admin or the owner applies a batch; each fix goes through the normal
  update rules, version check, field history and audit log.
- **Merging** (CRM admins only): empty fields on the kept contact are filled from the other one; leads, deals,
  activities, emails, WhatsApp history, consent and segment membership move across; the other contact goes to the
  recycle bin (restorable). Written to the history of both contacts and to the audit log.

## Backup and rollback

1. Before deploying, run the Google Sheet backup (docs/google-sheet-backup.md): in the **Rev Hub Backup** Sheet,
   **Rev Hub backup → Back up now**, and check the **Backup log** tab shows a green row for today.
2. Deploy. The API build applies migration 0008 automatically; it only adds columns, so it is quick and safe on the
   live data.
3. If anything goes wrong: redeploy the previous API and web deployments in Vercel (**Deployments → ⋯ → Promote**).
   The added columns do no harm to the older code and can stay. To remove them entirely:
   `ALTER TABLE contacts DROP COLUMN linkedin_url, DROP COLUMN verified_at, DROP COLUMN verified_by, DROP COLUMN last_channel, DROP COLUMN last_disposition;`
   `ALTER TABLE imports DROP COLUMN rows_duplicate; ALTER TABLE import_errors DROP COLUMN kind;`
   then delete the `0008_outreach_quality.sql` row from `schema_migrations`. Data written to those columns is lost;
   nothing else is touched.
