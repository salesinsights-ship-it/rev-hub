# Rev Hub database reliability review

Local candidate based on GitHub main 717241c. No production write, schema change, history rewrite, new migration, push or deployment. The prior production release remains in place.

## Priorities and evidence

|Priority|Classification|Finding and disposition|
|---|---|---|
|P0|BLOCKED BY EXTERNAL ACCESS|Production recovery. No verified Drive file, independent checksum, retention inventory, Apps Script execution history or Neon recovery window was available. Do not authorize repairs based on a local drill.|
|P0|REQUIRES APPROVAL|Any customer data change, restore cutover or deployment of RLS. Keep the review read-only until a tested recovery path and per-change approval exist.|
|P1|FIXED AND VERIFIED|Migration runner and dashboard used different rules. Git 9a7c6a5 contains the original 0007_crm_enhancements.sql (SHA-256 41604183…0859). Current file 5523f210…0151 adds only ADD COLUMN IF NOT EXISTS deleted_at. Accept only the pinned pair in the runner. The dashboard separately validates the nullable timestamp(3) with time zone column, preserves the raw difference and marks the earlier version. Unknown edits still fail. Missing SQL is unverified. No historical file was replaced.|
|P1|BLOCKED BY EXTERNAL ACCESS|Production checksum and four flags. The supplied count included all check categories. The original checks were migration parity, relationships, shared emails or phones, missing identifiers, incomplete won deals, async work, FK indexes and backup/encryption configuration. The aggregate does not identify four of them. Do not infer affected rows from synthetic results.|
|P1|FIXED AND VERIFIED|TLS detection used pg_stat_ssl alone, which describes the server connection. The API now observes the driver pool separately. Remote connections and Vercel connections use verify-full. Loopback development is preserved. A temporary TLS PostgreSQL instance rejected an untrusted certificate, accepted the trusted certificate and reported both hops encrypted after 12 migrations.|
|P1|IMPLEMENTED — AWAITING VERIFICATION|The production driver and provider path must be checked after an isolated deployment. A separate direct diagnostic connection cannot attest to the API socket. Check the server hop independently if the pooler terminates TLS.|
|P1|FIXED AND VERIFIED|The backup manifest issued a count per table. One combined count statement now uses a single snapshot. Restore rejects existing public tables before migrations, incomplete current-schema exports and wrong supplied file hashes. It compares actual target counts before commit.|
|P1|IMPLEMENTED — AWAITING VERIFICATION|Apps Script previously advanced all cursors after incomplete rebuilds and marked partial live runs successful. It now preserves failed cursors, flushes writes, blocks incremental sync on incomplete rebuilds, counts repeated failures, and records timestamp, bytes and SHA-256 after Drive read-back. A failed verification stops retention cleanup. Five local simulations passed. Google scheduling, permissions, storage, notifications and delivery remain unverified.|
|P1|FIXED AND VERIFIED|Queue checks now include expired worker leases and overdue pending jobs. Old import failures use the same 30-day window as other history. Scheduled partial failures emit structured events with no raw provider text. Existing retry limits and side effects are unchanged.|
|P2|FIXED AND VERIFIED|PostgreSQL substring returned only the captured minor version. Server version now comes from server_version. The FK index check missed index position zero. It now checks valid full indexes with all key columns leading in any order and excludes INCLUDE columns. Partial indexes require separate plan review.|
|P2|FIXED AND VERIFIED|Health summaries now distinguish readiness, report duration, recovery evidence, scheduler configuration and transport. A repeatable-read, read-only transaction has a five-second per-statement timeout. Samples avoid direct phone and email values. The responsive checks cover heading clearance, page overflow, cards and refresh.|
|P2|REQUIRES APPROVAL|Application isolation remains active. A transaction-only policy pilot on synthetic users passed. No policy has been enabled in production.|

## Measurements

The public production readiness endpoint returned HTTP 200 with database connected and 2 ms reported initially, 22 ms on recheck. The following production inventory is user-supplied and has no independently verified after count.

|Entity|Reported production before|Synthetic before|Synthetic after restore|
|---|---:|---:|---:|
|Contacts|25,032|25,000|25,000|
|Branches|13,032|300|300|
|Groups|18|30|30|
|Deals|27|200|200|
|Leads|0|300|300|
|Line items|0|0|0|
|Activities|615|0|0|

The supplied 38,109 is the sum of contacts, branches, groups, deals and leads. Activities and line items have separate counts. The dashboard labels this subtotal as core records.

On one isolated PostgreSQL 17.12 database with 25,000 contacts, ten warm observations per run gave the following medians. These timings include local load variation and do not establish production performance.

|Metric|Baseline|Final observed|
|---|---:|---:|
|Read-only report|49 ms|43 ms|
|Export manifest|11 ms|5 ms|
|Manifest database statements|67|3|
|FK coverage findings|73|33|
|Version displayed|.12|PostgreSQL 17.12|
|Unexplained checksums on fresh schema|0|0|

No additional index was justified by the local workload. Existing partial indexes can still serve specific queries. Compare slow production plans and write costs before proposing additions. The Vercel pool defaults to five connections per instance unless PG_POOL_MAX is configured. Review aggregate concurrency against the provider limit.

## Production review and repair gates

1. Connect the correct Neon project with read access. Confirm the production branch, database and tenant with its owner. Use the CRM admin health page or a restricted operator shell, never a client environment. Build the DB package and supply HYGIENE_DATABASE_URL and HYGIENE_ORG_ID from secure configuration. Run `node packages/db/dist/hygiene-preview.js --dry-run`. The underlying parameterized diagnostic queries are in packages/db/src/hygiene.ts. The CLI emits counts and bounded review IDs only. Protect that report. No apply mode runs.
2. Compare the exact production check keys, timestamps, totals and migration list with deployment history. Query `SELECT name, checksum, applied_at FROM schema_migrations ORDER BY name` in a read-only transaction. If the older 0007 is present, confirm the catalog check in the report. For unknown drift stop deployment, compare the deployed artifact with Git and prepare a forward-only migration if required. Never edit the ledger.
3. Group duplicates are review candidates. Shared school addresses and phone numbers can be legitimate. Review each candidate with the record owner. Do not merge, delete, assign or fill identifiers from guesses. For orphan flags check both tenant and deleted timestamps before considering restoration. For won deals require the authoritative amount and close date. Keep a restricted before-image and approved expected values for each change.
4. Separate historical errors from pending work. Inspect worker health, external acknowledgments, retry schedule and idempotency key before using existing Retry now. Never replay a delivered email or acknowledged webhook. The configured integration cron is daily at 03:00 UTC. Inspect cron.completed and cron.partial in deployment logs once released. Confirm the Google trigger history independently. A route log is not evidence that a job completed.
5. Only after recovery verification and explicit approval, use the normal audited CRM operation or a reviewed tenant-scoped transaction with old-value predicates and expected row counts. Roll back on disagreement. Repeat the dry run and compare counts and permissions. No safe automatic production repair can be selected from the four-flag total alone.

## Recovery exercise and rollback

- The local CLI drill exported 26,604 rows across 65 exported tables into a 1,436,528-byte gzip. A wrong hash stopped before restore. A matching hash allowed restoration into a new database. All 68 destination table counts were checked, including empty excluded tables. Core counts and diagnostic results matched. A separate API restore test checks 2,500 contacts and orphaned branch references.
- The JSON export is a redacted database-wide CRM export. Restrict the Drive folder and Sheet to authorized operators. Sessions, verification and rate-limit tables are excluded. Credentials are redacted. Reissue credentials and reconnect integrations before any approved cutover. The manifest counts share a snapshot, but paginated reads do not. Concurrent equal-count changes can escape count validation. A receipt establishes file integrity, not transaction consistency or recoverability.
- Stage the revised Code.gs in an isolated Google project with a test Sheet and approved synthetic endpoint. Check nightly trigger around 02:00 India time, minute trigger during configured hours, script owner mailbox, storage quota, previous file inventory and retention. Code targets 30 days plus monthly copies for approximately 12 months. Verify actual files. The receipt is in Backup log Notes. Keep a separately protected copy of its hash. Ensure a failed test leaves prior files intact. Restore a signed-off copy into a brand-new isolated database with no outbound workers.
- Set BACKUP_SHA256 to the independently recorded compressed-file digest. Provide only the empty recovery database direct address via DATABASE_URL_UNPOOLED in an isolated environment. Run `node packages/db/dist/restore-cli.js file.json.gz`. Older files without an expected hash remain explicitly unverified. Check counts, relationships, role scopes, withheld credentials and business samples. On failure quarantine the target and retry with a new empty target. Never change production URLs during a drill.
- Verify Neon retention, earliest available recovery point and recovery permissions with the provider. Test an isolated recovery branch at a known timestamp before accepting an RPO or RTO. No paid operation or production restore was attempted. Archive mode, a configured key and local test results are insufficient. No automated evidence feed to the CRM is connected.
- RLS pilot design is in packages/db/src/tenant.test.ts. Use a non-owner role without BYPASSRLS, set the authorized tenant with transaction-local set_config, and enforce both USING and WITH CHECK. No context must expose zero rows. First adapt every transaction entry point in staging, including authentication, admin workflows, imports, exports, workers and pooled connections. Global backups and dispatch require separately audited roles. Test every scope before a table-by-table rollout. Roll back a pilot by rolling back its transaction. A later approved rollout must preserve prior policy definitions and grants for rollback.
- Preview builds run migrations. Verify separate pooled and direct preview URLs for the same isolated database, a dedicated preview API, disabled outbound integrations and synthetic data before pushing. Preview database isolation and a dedicated API are unconfirmed. Revert the web and API together to the prior known-good release if a deployment fails. Revert Apps Script independently to its saved version and restore its previous trigger settings. Do not reverse migrations or rewrite checksums. No customer-data rollback is needed for this local change.

## Source inventory

- `packages/db/src/client.ts`, `migrate.ts`, `hygiene.ts`, `hygiene-preview.ts` handle pool transport, historical compatibility, diagnostics and the operator dry run.
- `packages/db/src/backup.ts` and `restore-cli.ts` handle export counts, target checks, file checksums and recovery verification.
- `apps/api/src/email/email.service.ts`, `apps/api/src/integrations/integrations.controller.ts`, `apps/api/src/integrations/runner.ts` and `apps/api/src/errors.ts` handle worker outcomes, shutdown and log redaction. Shutdown waits for background integration passes before releasing database resources.
- `apps/web/app/(app)/settings/hygiene/page.tsx` and its `hygiene.css` provide the updated status, responsive layout and check details.
- `ops/backup/google-sheet/Code.gs` and `sync.test.mjs` implement and simulate read-back, retention and cursor safeguards.
- `packages/db/src/tenant.test.ts`, `apps/api/test/{backup,hygiene,integrations-foundation}.test.ts`, `e2e/workflows.mjs` and `.github/workflows/ci.yml` cover regression checks and migration immutability.

## Test record

Local builds of the database library, API and web app, lint, type checks and whitespace validation passed. A parallel run stalled during backup testing and was stopped. The complete bounded rerun passed 292 API tests in 21 files, 17 database tests and four web tests. Five standalone Apps Script simulations passed. The performance suite exercised 1,000 through 50,000 synthetic contacts. The database driver still warned about overlapping queries on one client. This needs attention before a future major driver upgrade. CI was edited locally and the Git diff check recognized the historical edit to 0007. Hosted CI has not run for this candidate.

Password sign-in passed 11/11. One combined run reported a React hydration mismatch (418) in the final browser error check, 24/25. After adding page-path diagnostics, two consecutive runs of the same sequence passed 11/11 sign-in checks and 25/25 browser workflows. The mismatch was not reproduced and its cause is unverified. Keep monitoring it in staging. Coverage included leads, contacts, branch associations, deals, activity, filters, email simulations, templates and hygiene at 1440, 820 and 390 pixels. Google sign-in options were mocked. External mail, OAuth, Google Apps Script and Neon production recovery were not exercised.

**Release decision** — Hold production release of these changes pending production evidence, isolated preview validation and approval. Both existing production projects still served commit 717241c at the last check.
