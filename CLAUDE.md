# CLAUDE.md: Rev Hub (Suraasa CRM), end to end

This file is the single source of truth for anyone (person or AI) working on this project. Read it first.
Everything needed to understand, run, test, deploy and continue Rev Hub is in this folder; this file says where.

- **Product:** Rev Hub, Suraasa's internal CRM for the sales team (Suraasa = Les Transformations Learning Pvt. Ltd.,
  Indian edtech for teacher upskilling: PgCTL, TDC, SURE, HIRE, CPAT).
- **Code names:** the repository, packages and database keep the older name `suraasa-crm` (`@crm/web`, `@crm/api`,
  `@crm/db`).
- **Repository:** `https://github.com/salesinsights-ship-it/rev-hub` (private). `main` = production.
- **Live site:** `https://web-rho-one-73.vercel.app` (Vercel). Database: Neon Postgres.
- **Owner/operator:** Sales Operations, Suraasa (shared "Sales Insights" account, salesinsights@suraasa.com).
- **Last updated:** 15 December 2026.

---

## 1. Status right now (15 Dec 2026)

| Item | State |
|---|---|
| Production (`main`, commit `fc1a490`, Indigo redesign) | Live and working: verified by a live create/read/update/delete test, health checks and page checks |
| Branch `claude/audit-2026-12-15` (current `main` + the 12 Dec audit fixes + cross-organisation test; supersedes `claude/audit-2026-12-12`) | **Not deployed yet.** Security upgrades, a crash fix, accurate health checks, migration 0010 (indexes only), small UI fixes. Deploy = merge into `main` (needs the owner's approval) |
| REVHUB Google Sheet | Nightly backup working every night. Live sync code installed in the Sheet, **waiting for the owner to approve Google's authorisation prompt** |
| Audit report | `docs/audits/AUDIT_2026-12-15.md` (latest, score 82/100, owner actions listed); earlier `docs/audits/REVUP_COMPLETE_SYSTEM_AUDIT.md` |

**Open actions (owner):**
0. Make the GitHub repository private and protect `main` (it is public and unprotected as of 15 Dec).
1. Approve deploying `claude/audit-2026-12-15` (merge to `main`). After deploy, check Settings → Database health and that
   the login log shows people's own IP addresses (not one shared Vercel address).
2. REVHUB Sheet → Extensions → Apps Script → Review permissions → Allow → run `turnOnLiveSyncFromEditor`.
3. Neon console: confirm point-in-time restore (history retention) on the production branch.
4. Decide the duplicate-phone rule (4,007 "groups" are mostly staff sharing a school landline).
5. Empty the recycle bin entry "ZZ Audit Test — delete me" (audit test record).
6. Scraped-data import: waiting for the file (import path is ready: source "Scraped", duplicate check first).

---

## 2. Run it anywhere (from this folder)

`node_modules`, build output and `.env` are **not** in the package (they are machine-specific or secret). Everything
else is. These steps rebuild them.

**Needs:** Node 22, pnpm 10 (`corepack enable`), PostgreSQL 16 or 17 (or Docker), Git.

### Windows (one click)
Double-click **`Start CRM.bat`**. It installs what is missing, makes `.env`, creates the database, migrates, builds and
opens the CRM at `http://localhost:3000`. Full guide: `docs/windows-setup.md`.

### Mac / Linux
```bash
corepack enable                       # gives pnpm 10
pnpm install
docker compose up -d postgres         # or use your own PostgreSQL
cp .env.example .env                  # then fill in local values (section 7)
pnpm --filter @crm/db build
pnpm db:migrate                       # applies packages/db/migrations in order
pnpm build
node scripts/local/start.mjs          # starts API (:4000) and website (:3000)
```
Or `node scripts/local/setup.mjs` then `node scripts/local/start.mjs` (same as the Windows flow).

Development mode: `pnpm dev:api` and `pnpm dev:web` in two terminals (the website forwards `/api/*` to `:4000`).

**First sign-in on an empty database:** the API prints a temporary password for the first admins in its log (search
"FIRST ADMIN SIGN-IN"). Sign in under "Sign in with email" and choose your own password. `docs/password-sign-in.md`.

**Sample data** (local only, never production): `Remove sample data.bat` removes it; `loadSampleData` in
`packages/db/src/sample-data.ts` adds it.

**Production build that forwards `/api` (local test of a production build):** set `PROXY_API=1` when running
`next build` (rewrites are decided at build time; Vercel turns this on by itself).

---

## 3. Architecture

```
Browser ──HTTPS──▶ Vercel project "web" (Next.js 15, React 19)
                     └─ rewrite /api/* ──▶ Vercel project "api" (NestJS 11 on Express, Better Auth)
                                             └─ drizzle-orm + pg pool ──▶ Neon Postgres (69 tables)
Google Sheet "REVHUB" (Apps Script) ──Bearer BACKUP_KEY──▶ /api/backup/* (nightly backup + 1-minute change feed)
Vercel Cron 03:00 UTC daily ──Bearer CRON_SECRET──▶ /api/integrations/cron (retries, 30-day housekeeping, queued email)
Gmail: send with nodemailer (app password), read replies with imapflow + mailparser
```

- Every API route is **private by default** (global `SessionGuard`); public ones are marked `@Public()`: health
  (3), unsubscribe (signed token), incoming webhooks (secret address), cron (`CRON_SECRET`), backup (`BACKUP_KEY`).
- Region: Vercel `sin1` (Singapore). The API build runs migrations (`scripts/vercel/migrate-on-deploy.mjs`).
- Org isolation: every query goes through `TenantDb` (`packages/db/src/tenant.ts`), which always adds `org_id`.
  Raw SQL through `t.execute()` must include `org_id` itself.

---

## 4. Folder map

| Path | What it is |
|---|---|
| `CLAUDE.md` | This file |
| `README.md` | Product overview (partly older: CLAUDE.md wins where they differ) |
| `apps/web/` | Website. `app/` screens (App Router), `components/` shared UI, `lib/` API helpers and object config |
| `apps/web/app/(app)/` | Signed-in screens: home, records, deals (board, forecast), tasks, reports, data-quality, import, email, settings |
| `apps/web/app/globals.css` | Design system (Suraasa brand theme, sidebar shell, all component styles) |
| `apps/web/components/ui.tsx`, `icons.tsx` | Buttons, cards, empty states, toasts, icons |
| `apps/web/components/dashboard.tsx` | Home dashboard widgets (data from `/api/reports/run`, drag-and-drop order saved per browser) |
| `apps/web/components/outreach.tsx` | Contact quality checklist, "Mark verified", Email / WhatsApp (click-to-chat) / LinkedIn panel |
| `apps/web/next.config.mjs` | `/api` rewrite (`API_INTERNAL_URL`), security headers |
| `apps/api/src/` | API. `main.ts` (startup, headers, client IP stamp, body limits), `app.module.ts`, `controllers.ts` (records, views, tasks, activities, imports, reports, …), `auth.ts` (Better Auth), `session.guard.ts`, `quality.controller.ts`, `backup.controller.ts`, `hygiene.controller.ts`, `email*/`, `integrations/` |
| `apps/api/src/client-ip.ts` | One client IP per request for the sign-in rate limit and login log |
| `apps/api/test/` | API tests (Vitest + Supertest, each test file gets a fresh database) |
| `packages/db/src/` | Everything that touches the database: `schema.ts`, `records.ts` (field rules, create/update/delete), `access.ts` (permissions), `activities.ts`, `tasks.ts`, `quality.ts` (cleaning, duplicates, merge, verification), `imports.ts`, `backup.ts` (backup + live change feed), `hygiene.ts`, `migrate.ts`, `rate-limits.ts`, `client.ts` (pool) |
| `packages/db/migrations/` | Numbered SQL migrations `0000`–`0010` (section 9) |
| `e2e/` | Browser checks: `workflows.mjs` (14 user flows), `password-sign-in.mjs` (8 steps), `page-crawl.mjs` (every page × 3 screen sizes). Local databases only |
| `ops/backup/google-sheet/Code.gs` | The REVHUB Sheet's Apps Script (backup + live sync + dashboard) |
| `ops/postgres/crm-postgres-setup.sql` | Users and grants for a shared PostgreSQL server |
| `ops/audit-tools/` | Tools used in the 12 Dec audit (REVHUB sync test harness, CRUD/permission sweeps); local only |
| `scripts/local/`, `scripts/windows/` | One-click setup and start (`Start CRM.bat` → `setup-crm.ps1` → `setup.mjs` / `start.mjs`) |
| `scripts/vercel/migrate-on-deploy.mjs` | Runs migrations during the API's Vercel build |
| `deploy/` | Docker, Docker Compose and Caddy files for an optional own server, plus staging |
| `docs/` | How-to guides (section 15) |
| `docs/audits/` | Audit reports |
| `docs/reports/` | Delivered reports (Word) |
| `docs/HISTORY.md` | Every commit, newest first |
| `.github/workflows/ci.yml` | CI on push to `main`: install, lint, typecheck, test, build, browser checks |
| `apps/api/vercel.json` | API Vercel config: build command, region, daily cron, no previews for `claude/*` branches |

---

## 5. Technology (branch `claude/audit-2026-12-12`)

| Part | Version |
|---|---|
| Node.js / pnpm | 22 / 10.28 |
| Next.js / React | 15.5.29 / 19.1 |
| NestJS | 11.2.12 |
| Better Auth | 1.7.30 (production `main` is still 1.3.34 until the branch is deployed) |
| Drizzle ORM / pg | 0.45.4 / 8.23 |
| nodemailer / imapflow / mailparser | 10.6.6 / 1.7.8 / 3.15.4 |
| PostgreSQL | 16/17 locally, Neon in production |
| Tests | Vitest 3, Supertest, Playwright 1.63 |
| Security overrides (`pnpm-workspace.yaml`) | path-to-regexp ≥ 8.4, postcss ≥ 8.5.35, mysql2 ≥ 3.23.1 |

---

## 6. Commands

```bash
pnpm install                # dependencies
pnpm --filter @crm/db build # build the db package (needed before API/web)
pnpm db:migrate             # apply migrations (uses MIGRATOR_DATABASE_URL or DATABASE_URL)
pnpm build                  # build everything
pnpm lint                   # ESLint (must be clean)
pnpm typecheck              # TypeScript, all packages (must be clean)
TEST_DATABASE_URL=postgres://postgres:pg@127.0.0.1:5432/postgres pnpm test   # all tests (needs a local Postgres superuser)
E2E_DATABASE_URL=... BETTER_AUTH_SECRET=... node e2e/workflows.mjs           # browser user flows (local DB only)
E2E_FIRST_ADMIN_EMAIL=... E2E_FIRST_ADMIN_PASSWORD=... node e2e/password-sign-in.mjs   # fresh DB + sample users
E2E_DATABASE_URL=... BETTER_AUTH_SECRET=... node e2e/page-crawl.mjs          # every page × desktop/tablet/phone
pnpm audit --prod           # dependency vulnerabilities (5 left, test-runner chain only)
```

Expected results (15 Dec 2026): 295 API tests + 14 db tests pass (1 skipped), lint/typecheck clean,
workflows 14/14, sign-in 8/8, page crawl 87/87 clean (3 deliberate 404 checks).

---

## 7. Environment variables

Names only; values live in Vercel and in a password manager. Never commit `.env` (it is git-ignored).
`.env.example` documents every one. `docs/vercel.md` lists which go in which Vercel project.

| Name | Where | Purpose |
|---|---|---|
| `DATABASE_URL` | api | App database (Neon pooled address on Vercel) |
| `MIGRATOR_DATABASE_URL` / `DATABASE_URL_UNPOOLED` | api (build) | Owner connection for migrations (Neon direct address) |
| `APP_URL` | api, web | Public address of the CRM (cookies, links) |
| `BETTER_AUTH_SECRET` | api | Session signing (32+ chars) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_HOSTED_DOMAIN` | api | Optional Google sign-in (suraasa.com only) |
| `FIRST_ADMIN_EMAIL` | api | Who gets first-admin temporary passwords (default Shrayansh and Manish) |
| `INTEGRATIONS_ENCRYPTION_KEY` (+ `_PREVIOUS`) | api | Encrypts saved integration secrets |
| `CRON_SECRET` | api | Lets Vercel Cron call `/api/integrations/cron` |
| `BACKUP_KEY` | api | Key the REVHUB Sheet uses for `/api/backup/*` |
| `EMAIL_LINK_SECRET` | api | Signs unsubscribe links |
| `PG_POOL_MAX`, `PG_CONNECT_TIMEOUT_MS` | api | Pool size (5 on Vercel), connect timeout |
| `API_INTERNAL_URL` | web | Address of the API project (required on Vercel) |
| `NEXT_PUBLIC_IMPORT_MAX_MB` | web | Largest CSV import (4 on Vercel) |
| `PORT`, `HOST` | api | Local only |
| `PROXY_API` | web build | `1` = forward `/api` in a local production build |
| `EMAIL_DEV_MAILER` | api, local only | `1` = log emails instead of sending (refused in production) |

---

## 8. Data model and business rules

- **Record types:** contacts, school branches, school groups, leads, deals (plus custom record types). One shared
  engine: search, filters, sort, pagination (50–200), saved views, bulk edit, field history, audit log, recycle bin.
- **Contacts:** lifecycle stage `Subscriber → Lead → Marketing qualified → Sales qualified → Opportunity → Customer`
  (+ `Other`); non-managers can only move forward. Dispositions (lead status, editable under Custom fields):
  New, Open, In progress, Connected, Qualified, Disqualified, Do not contact, Attempting, Interested, Not interested,
  Call back later, Wrong contact (stored in canonical case). Designations: Principal, School Head, Vice Principal,
  HR Head, MD, CEO, Director, Trustee, Other. Sources: Manual, Import, Scraped, Web form, Webinar, Referral, Event,
  Cold outreach, Partner, API, Other. Unique email per org among active contacts (database index).
- **Verification:** "Mark verified" stores `verified_at` / `verified_by`; editing a verified field clears it.
  Completeness checklist has 8 checks (`quality.ts`).
- **Leads:** new, attempting, connected, qualified, disqualified. "Qualify and create deal" opens a deal in the product's
  pipeline.
- **Deals:** one pipeline per product (TDC, SURE, HIRE, CPAT); board, stage history; Closed won needs amount and close
  date, Closed lost needs a reason.
- **Activities timeline:** note, call, meeting, WhatsApp, LinkedIn, email, tasks. WhatsApp outcomes: sent, delivered,
  read, replied interested/not interested, no response, wrong number, opted out (opt-out updates consent). LinkedIn
  outcomes: connection sent, connected, message sent, replied interested/not interested, no response, profile not found.
  The newest entry sets the contact's `last_channel` and `last_disposition`.
- **Outreach rules:** WhatsApp is manual click-to-chat (wa.me) then "Log as sent"; no paid API. LinkedIn is manual
  logging only (no scraping or automated messages). Bulk email goes through Gmail with sending limits, unsubscribe and
  suppression list.
- **Duplicates:** same phone, or same name + branch (`quality.ts`). Merging is admin-only, inside one transaction; the
  merged contact goes to the recycle bin; links, emails, consent and history move to the kept one.
- **Concurrency:** saves send `If-Match: <updatedAt>`; an older version gets 409 (no silent overwrite).
- **Nothing is lost:** `property_history` (field changes), `audit_log` (actions), soft delete with restore.
- **Roles:** Super Admin, Org Admin (everything); Sales Manager (team scope); Manager; Sales Rep (view all, edit own);
  Read Only. Checked on the server for every read and write (`access.ts`, `role_permissions`).

---

## 9. Database and migrations

- Migrations are plain SQL in `packages/db/migrations/NNNN_name.sql`, run once each, in one transaction each,
  recorded with a checksum in `schema_migrations`, under an advisory lock.
- **Never edit a migration that has run anywhere.** Add a new file. The one exception already made: `0007` gained a
  line after production ran it; `EARLIER_VERSIONS` in `migrate.ts` accepts its earlier checksum (the Database health page
  uses the same list).
- New migrations must be **additive** (add columns, tables, indexes). Never drop or rewrite production data.
- History: 0000 baseline · 0001 password sign-in · 0002 reports · 0003 integrations · 0004 auth rate limits ·
  0005 email templates · 0006 email sending · 0007 CRM enhancements · 0008 outreach & quality (linkedin_url,
  verified_at/by, last_channel, last_disposition, import duplicate counts) · 0009 sheet-sync indexes ·
  0010 audit indexes (31 foreign-key indexes; not yet in production).
- Rollback of 0008 columns, if ever needed: `docs/crm-upgrade-plan.md`.
- Production size (12 Dec): ~25,030 contacts, 13,032 school branches, 18 school groups, 27 deals, 78 activities, 7 users.

---

## 10. Sign-in and security

- Email + password (Better Auth, scrypt, 10–128 characters) and optional Google (suraasa.com). **Sign-up is disabled**:
  an admin adds people. First admins get temporary passwords in the API log; temporary passwords force a change.
- Sessions 7 days, refreshed daily. Sign-in rate limit: 3 tries per 10 s per IP (Better Auth rule), stored in
  Postgres (`auth_rate_limits`) with an atomic `consume()` so every API copy shares it.
- Client IP: `client-ip.ts` stamps `x-crm-client-ip` (first `x-forwarded-for` entry, then `x-real-ip`, then socket) on
  every request, overwriting what the caller sent; Better Auth reads only that header.
- Headers: HSTS, CSP, `X-Frame-Options: DENY`, nosniff, Referrer-Policy; no `X-Powered-By`.
- The DB pool handles connections that Neon closes while idle (no crash).
- Secrets only in environment variables. Backup and sync blank password hashes, tokens, sessions, key hashes and
  integration secrets inside the database before anything leaves it.

---

## 11. REVHUB Google Sheet (backup + live sync)

- Sheet **REVHUB** (formerly "Rev Hub Backup"), ID `1ydse0GfezvnGn8lk2HTP59D22sJ5gmvIoneeXglmyu8`, owner
  salesinsights@suraasa.com, time zone Asia/Kolkata. Script = `ops/backup/google-sheet/Code.gs`.
- **Nightly ~2 AM IST:** full backup as a `.json.gz` in Drive folder "Rev Hub Backups" (30 days kept + first of each
  month for a year), then every readable tab rebuilt, Backup log row, email on failure. Restore: `docs/google-sheet-backup.md`.
- **Live sync:** every minute, 8 AM–9 PM IST, Monday–Saturday: `GET /api/backup/changes-summary`, then
  `/api/backup/changes?table&since&after` for changed tables; rows written over the same CRM ID (no duplicates); cursor
  moves only after a successful write; 2-minute look-back; Sync log; one email after 10 failures in a row. Hours are
  limited so the free Neon database can sleep at night. `docs/google-sheet-sync.md`.
- Tabs: Dashboard, Contacts, Schools, School groups, Leads, Deals, Tasks & activities, Users, Products, Pipeline stages
  (nightly only), Sync log, Backup log, Start here. Share as **Viewer** only (editors can read the key in the script).
- Test harness for `Code.gs` (runs the real script against a local API with a fake Google): `ops/audit-tools/sync-harness/`.

---

## 12. Deployment

- Two Vercel projects from this repo: **web** (`apps/web`) and **api** (`apps/api`). A third, stale project
  "rev-hub" is set to ignore builds ("Canceled by Ignored Build Step" is expected).
- **Push to `main` = production deploy.** The API build migrates the database first. Branches named `claude/*` get no
  Vercel previews.
- Daily cron 03:00 UTC → `/api/integrations/cron`.
- Checking a deploy: `gh api repos/salesinsights-ship-it/rev-hub/commits/<sha>/status` (Vercel – web / api).
- Setup from scratch: `docs/vercel.md`. Optional own server: `deploy/` + README "Staging".
- A copy of the repository is also on Akhand's MacBook Air at `/Users/akhandmishra/Rev-hub/rev-hub`.

---

## 13. Rules for anyone changing this project

1. **Never change the favicon or app icons** (`apps/web/app/favicon.ico`, `icon.png`, `apple-icon.png`).
2. **Never load sample data into the production (Neon) database.** It holds real data.
3. **Never delete or overwrite production records** without validation and the owner's authorisation; prefer soft delete.
4. **No deploy to production without the owner's explicit approval** (merging to `main` deploys).
5. Migrations are additive and never edited after they run (section 9).
6. **No automated LinkedIn scraping or messaging; never send external messages (email, WhatsApp) automatically** without
   explicit approval. WhatsApp stays manual click-to-chat.
7. Keep the Suraasa brand theme (`globals.css`), the sidebar + top-bar layout, and India time (Asia/Kolkata) for dates.
8. Free tools only: no paid APIs or platforms.
9. Secrets never in the repository, logs, reports or chat.
10. Before calling work done: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and the e2e checks that touch
    the change. Never claim a test passed unless it ran.
11. Permissions are enforced on the server; hiding a button is never the only guard. All data access goes through
    `TenantDb`.

---

## 14. Known issues and limits

- Office sign-ins: if everyone shares one public IP, sign-in allows 3 tries per 10 s for that IP (unchanged behaviour).
- Client IP on Vercel not yet observed after the new IP logic: check the login log after the deploy.
- 5 dependency advisories remain in an unused optional test-runner chain of Better Auth (not loaded in production).
- Duplicate-phone detection flags shared school landlines (rule decision pending).
- A full restore from a nightly backup has not been rehearsed on live data; Neon point-in-time restore setting unverified.
- Next.js 16 is available; the project is on the latest 15.5 (supported). Moving is a separate project.

---

## 15. Documents in this folder

| File | About |
|---|---|
| `docs/windows-setup.md` | One-click Windows setup |
| `docs/vercel.md` | Vercel + Neon setup and environment variables per project |
| `docs/password-sign-in.md` | Email/password sign-in, first admins, resets |
| `docs/google-sign-in.md` | Google sign-in setup |
| `docs/email-sending.md` | Gmail sending, limits, replies, unsubscribe |
| `docs/integrations.md` | Custom integrations (webhooks out/in, API connections) |
| `docs/google-sheet-backup.md` | Nightly backup and restore |
| `docs/google-sheet-sync.md` | REVHUB live sync |
| `docs/crm-upgrade-plan.md` | Data quality / omnichannel upgrade: field map, rules, backup and rollback |
| `docs/audit-2026-12-02.md` | Earlier audit |
| `docs/audits/REVUP_COMPLETE_SYSTEM_AUDIT.md` | 12 Dec 2026 full system audit |
| `docs/reports/Rev Hub CRM upgrade report.docx` | Report on the data quality + omnichannel upgrade (11 Dec) |
| `docs/reports/REVHUB Google Sheet sync report.docx` | Report on the REVHUB sync (12 Dec) |
| `docs/HISTORY.md` | Full commit history |

---

## 16. Project history

| Date (2026) | What happened |
|---|---|
| 1 Dec | Repository started. Stage 6 (sign-in, app foundation, user admin) and Stage 7 (CRM core: records, tasks, CSV import/export, saved views, bulk edit, sample data). PostgreSQL + one-click Windows setup. Design system, Ctrl+K search, home work view, browser checks. Made deployable on Vercel with hosted Postgres. CI |
| 2 Dec | API startup fixes on Vercel; email + password sign-in; first admins (Shrayansh, Manish); product renamed **Rev Hub**; audit fixes (duplicate scope, large exports in parts, session expiry, stale overwrite, stuck imports, login rate limit in DB, security headers); no previews for `claude/*` |
| 3 Dec | Notes/calls/meetings timeline; fewer DB round trips; **nightly backup to Google Drive and a Google Sheet** (live from 3 Dec 3:26 PM); live read-only probe |
| 4 Dec | Email templates; bulk email (Gmail queue, replies, bounces, unsubscribe); WhatsApp templates and one-by-one sending |
| 10 Dec | Enhancements: hygiene (Database health) dashboard, advanced filters, custom properties; separate Vercel projects for api and web |
| 11 Dec | Suraasa brand theme and layout; premium redesign (sidebar shell, live dashboard, drag-and-drop); migration 0007 checksum fix; e2e fixes; **data quality and omnichannel outreach** (cleaning queue, duplicates and merge, verification, WhatsApp click-to-chat, LinkedIn logging, import duplicate check, migration 0008) |
| 12 Dec | **REVHUB live sync** (change feed API, migration 0009, Sheet script with dashboard and sync log). **Full system audit**: 111 → 5 dependency advisories, atomic per-IP sign-in limit, DB pool crash fix, accurate health checks, migration 0010, UI fixes (branch `claude/audit-2026-12-12`, awaiting deploy approval) |

Every commit: `docs/HISTORY.md` or `git log --all`.

---

## 17. What is in this package

- The full Git repository (`.git`) with **all history and all branches** (`main` = production,
  `claude/audit-2026-12-12` = checked out, plus every earlier branch under `origin/`). Remote: GitHub.
- All source code, migrations, tests, scripts, deploy files, the Sheet script, docs, audit report and Word reports.
- **Not included, by design:** `node_modules/`, `.next/`, `dist/` (rebuilt by `pnpm install` / `pnpm build`), `.env`
  (secrets: make it from `.env.example`, or Vercel holds the production values), screenshots from test runs.
- To continue with GitHub: the remote is already set; `git fetch` / `git pull` with access to the private repository.
