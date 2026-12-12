# REVHUB: live sync from Rev Hub to Google Sheets

Rev Hub has one Google Sheet, **REVHUB** (owned by salesinsights@suraasa.com). It used to be called "Rev Hub Backup".
It does two jobs with one script:

| Job | When | What it does |
|---|---|---|
| **Live sync** | every minute, 8 AM–9 PM India time, Monday–Saturday | Asks Rev Hub what changed, then writes only those rows, each over the row with the same ID |
| **Nightly backup** | about 2 AM | Saves the whole database as a file in Drive ("Rev Hub Backups") and rebuilds every tab from scratch ([google-sheet-backup.md](google-sheet-backup.md)) |

Rev Hub's database is always the source of truth. The Sheet is a read-only mirror: nobody needs to type anything into it,
and anything typed into a data tab is overwritten by the next sync (each tab warns before an edit).

## Tabs

| Tab | From | Live? |
|---|---|---|
| Dashboard | formulas over the tabs below: contacts, new this week, verified, schools, open deals and pipeline (₹), deals closed this month, open / overdue / completed tasks, outreach in the last 7 days, contacts by lead status and lifecycle stage, last 10 activities, last sync time | moves with every sync |
| Contacts | `contacts` (leads in Rev Hub are contacts with a lead status) | yes |
| Schools, School groups | `school_branches`, `school_groups` | yes |
| Leads | `leads` (empty today) | yes |
| Deals | `deals` | yes |
| Tasks & activities | `activities`: tasks (follow-ups), calls, meetings, notes, WhatsApp, LinkedIn | yes |
| Users, Products | `users` (no sign-in data), `products` | yes |
| Pipeline stages | `pipeline_stages` | nightly only (the table has no change time) |
| Sync log | one row per sync that changed something or had a problem; quiet minutes are not logged; last 1,000 kept | — |
| Backup log | one row per nightly backup | — |

Every data tab: column A is the CRM record **ID**, headers are readable ("Lead status"), times are India time
(`yyyy-MM-dd HH:mm:ss`), every cell is plain text (so phone numbers keep their leading digits) except amounts, the
top row and ID column are frozen, a filter covers the data, statuses are coloured, and deleted records are greyed out
and struck through.

## What counts as a change

Every insert or update in those tables, whoever made it (a person, an import, the API, an automation), because the
database stamps `updated_at` on each one. That covers new leads, contact edits, lead-status and lifecycle changes, deal
stage changes, follow-up tasks created or completed, meetings and calls logged, notes, and user changes.

**Deletes.** Rev Hub deletes by marking a record deleted. The row stays in the Sheet with **Deleted at** filled in
(greyed out), the same as in the database. A merged duplicate shows the same way.

**Documents.** Rev Hub has no document upload today, so there is no Documents tab. If uploads are added, their
metadata (file name, category, linked record, date, storage reference, never the file or a public link) belongs in a
table with `updated_at`, which can then be added to `LIVE_TABLES` and `SYNC_TABLES`.

## How it works

```
Rev Hub web → API → Postgres (Neon) ── updated_at on every row
                                  ▲
REVHUB Sheet script, every minute │  GET /api/backup/changes-summary         newest change per table (1 request)
                                  │  GET /api/backup/changes?table&since&after   only tables that moved, in pages
```

- **Pull, not push.** Nothing in the CRM waits for Google: saving a record is never slowed down or blocked by the
  Sheet. If Google or Rev Hub is down, the Sheet's stored position (cursor) does not move, and the next run catches up
  with everything, in order. Restarting the API loses nothing, because the changes are the database rows themselves.
- **No duplicates.** Rows are matched on the record ID. Each run re-reads the last 2 minutes as a safety margin;
  rows that are already up to date are skipped.
- **Paging.** Changes come oldest first, 1,000 per page, ordered by (`updated_at`, `id`), so nothing is skipped or
  repeated between pages. A big import goes through in one run (over 200 changed rows are written as one block).
- **Rate limits.** A quiet minute is one small request and no Sheet writes.
- **Alerts.** After 10 failed runs in a row (about 10 minutes), the Sheet owner gets one email. The Dashboard shows
  "Failing" and the Sync log shows the reason. It recovers by itself.
- **Working hours.** The free Neon database sleeps when nobody uses it. Polling every minute all night would keep it
  awake and use up the free compute hours, so live sync waits outside 8 AM–9 PM; the 2 AM rebuild covers the night.
  Change `SYNC_FROM_HOUR`, `SYNC_TO_HOUR`, `SYNC_DAYS` at the top of the script to widen it (on a paid Neon plan,
  24 × 7 is fine).

**Security.** The script uses the same `BACKUP_KEY` as the nightly backup (Vercel, project api), sent as
`Authorization: Bearer`, checked in constant time. Nothing new is stored in Vercel. Password hashes, sign-in tokens,
sessions, API key hashes and integration secrets are removed inside the database and never reach the Sheet. Share
the Sheet as **Viewer** only: editors can open the script and read the key.

Code: `packages/db/src/backup.ts` (`syncChanges`, `syncSummary`), `apps/api/src/backup.controller.ts`,
`ops/backup/google-sheet/Code.gs`, indexes in `packages/db/migrations/0009_sheet_sync_indexes.sql`.
Tests: `apps/api/test/backup.test.ts`.

## Turning it on (once), and day to day

The script lives in the Sheet (**Extensions → Apps Script**). After pasting a new version of `Code.gs` and saving,
reload the Sheet and use the **REVHUB** menu:

- **Turn on live sync**: adds the one-minute schedule and rebuilds every tab in the new layout (about 3 minutes).
- **Sync now**: one sync straight away.
- **Turn off live sync**: stops the minute schedule (the nightly backup carries on).
- **Back up now (rebuilds every tab)**, **Set up (first time)**, **Change the backup key**: as before.

Apps Script limits for a Google Workspace account (6 hours of script time a day, 100,000 web requests) are far above
what this needs: a quiet run takes a second or two.
