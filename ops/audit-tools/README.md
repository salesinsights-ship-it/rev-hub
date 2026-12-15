# Audit tools (12 Dec 2026 system audit)

Used to produce `docs/audits/REVUP_COMPLETE_SYSTEM_AUDIT.md`. **Local test databases only**: never point them at
production. They use local test values (database `postgres://postgres:pg@127.0.0.1:5432/...`, a test
`BETTER_AUTH_SECRET`); change them to match your local setup.

| File | What it checks | Run |
|---|---|---|
| `sync-harness/harness.mjs`, `sync-harness/scenario.mjs` | Runs the real REVHUB Sheet script (`ops/backup/google-sheet/Code.gs`) against a local API with a fake Google: create, update, delete, outage + recovery, API restart, no duplicates, bulk change, working hours, no secrets, dashboard formulas (24 checks) | Start a local API on :4100 with `BACKUP_KEY`, then `node sync-harness/scenario.mjs` |
| `crud-persistence.mjs` | Create/read/search/update/history/stale-save/duplicate/restart/delete/restore, each checked with direct SQL (14 checks). Restarts the API with a local script (`/tmp/api-restart.sh` in the audit) | Copy into `e2e/`, run with the web on :3000 and the API on :4000 |
| `authz.mjs` | Every GET route as admin, sales rep and read-only; 9 writes a rep/read-only must be refused | Copy into `e2e/`; `ROUTES=routes.txt node e2e/authz.mjs` |
| `unauth.sh` | Every API route with no sign-in (expect 401 except the public ones) | Make `routes.txt` from the API start log (`grep -o "Mapped {[^}]*}"`), then `ROUTES=routes.txt bash unauth.sh` |

The everyday page check is in the main suite: `e2e/page-crawl.mjs`.
