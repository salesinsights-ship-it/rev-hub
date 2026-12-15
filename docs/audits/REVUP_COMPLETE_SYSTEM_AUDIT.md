# REVUP (Rev Hub CRM): Complete System Audit

**Date:** 12 December 2026 · **Auditor:** Claude · **Repository:** `salesinsights-ship-it/rev-hub`
**Production:** https://web-rho-one-73.vercel.app (Vercel projects `web` and `api`, Neon Postgres)
**Fixes:** branch `claude/audit-2026-12-12`, commit `cdc936f`. **Not deployed:** your brief says no deploys without explicit authorisation, and merging to `main` deploys automatically.

"Revup" is taken to mean Rev Hub, the only application in this workspace.

---

## 1. Overall application health

**Final status: OPERATIONAL WITH WARNINGS.**
Production works end to end today: pages load, the API talks to the database, and records save, persist and delete. The warnings are fixes that are ready but not yet deployed (one of them a crash risk), plus a few items that need you or a provider console.

| Layer | Technology (discovered) | Status | Evidence |
|---|---|---|---|
| Frontend | Next.js 15.5.29, React 19 (`apps/web`), Vercel project `web` | Working | Live pages load with no console errors; 87/87 local page loads clean at 3 screen sizes |
| Backend | NestJS 11 on Express (`apps/api`), Vercel project `api`, region Singapore (sin1) | Working | Live `/api/health/ready`: database reachable (3 ms) |
| Database | PostgreSQL on Neon, drizzle-orm, 11 SQL migrations (0000–0010) | Working | Live create/read/update/delete verified |
| Auth | Better Auth sessions: email + password; Google optional | Working | 8/8 sign-in flow tests; live session works |
| API | 153 routes, private by default (global session guard) | Working | 147 of 153 refuse callers who aren't signed in; the other 6 are meant to be public |
| Deployment | GitHub `main` → Vercel auto-deploy; migrations run in the API build | Working | Last production deploys green (web, api) |
| External | Gmail SMTP (app password) + IMAP replies; REVHUB Google Sheet (Apps Script); Vercel Cron 03:00 UTC daily | Working, see below | Nightly backup green every night; cron secret and encryption key set |

**Architecture map**

```
Browser ──HTTPS──▶ Vercel "web" (Next.js) ──rewrite /api/*──▶ Vercel "api" (NestJS + Better Auth)
                                                                  │  drizzle-orm (pg pool)
                                                                  ▼
                                                           Neon Postgres (69 tables)
                                                                  ▲
 Google Sheet "REVHUB" (Apps Script) ──BACKUP_KEY──▶ /api/backup/* (nightly full backup + live change feed)
 Vercel Cron (daily) ──CRON_SECRET──▶ /api/integrations/cron (retries, 30-day housekeeping, scheduled email)
 Gmail ◀── nodemailer (send) / imapflow + mailparser (replies)
```

---

## 2. Database health report

| Check | Result | How verified |
|---|---|---|
| Connection (production) | Connected; readiness query 3 ms | Live `/api/health/ready` |
| Tables | 69, every one with a primary key | Schema query on a database built from the same migrations |
| Foreign keys | 74, every `*_id` column constrained | Same |
| Timestamps | All `timestamptz` (time-zone safe) | Same |
| Migrations (production) | 10/10 applied (0000–0009). Production's health page said **"critical: 1 differs"**: false alarm, fixed (issue I-3) | Live `/api/hygiene` |
| Duplicate protection | Unique email per org among active contacts, enforced by the database | Live: second contact with the same email refused (409) |
| Lost updates | Saving over someone else's newer change is refused (409) | Live and local |
| Production data (live counts) | 25,030 contacts · 13,032 schools · 18 school groups · 27 deals · 78 activities · 7 users · 0 integrations | Live `/api/hygiene` |
| Referential integrity (production) | OK: no orphan links | Live hygiene check |
| Contacts with no name, email or phone | None | Live hygiene check |
| Background jobs | 0 stalled events, 0 retrying or dead jobs, 0 failures in 30 days | Live hygiene check |

**CRUD test, production** (one labelled record, "ZZ Audit Test — delete me", left in the recycle bin):

| Step | Result | Time |
|---|---|---|
| Create | 201, ID returned | 166 ms |
| Read back from the server | 200, same data | 171 ms |
| Update (with version check) | 200; re-read shows the change | 159 ms |
| Second save over an old version | 409, refused (no lost update) | — |
| Duplicate email | 409, refused | — |
| Search | Found | 202 ms |
| Delete | 204; gone from the list; direct read 404 (in recycle bin) | 165 ms |

**CRUD and persistence test, local copy at production scale** (25,000 contacts, 13,000 schools), every step checked with direct SQL: **14/14 passed**. It covered: row present in Postgres after create; timestamp correct; read; search; update written and recorded in history; stale save refused; duplicate refused; **record and edit still there after restarting the API**; soft delete sets `deleted_at`; restore works.

**Data integrity findings (production):**
- **4,007 "duplicate phone" groups are mostly not duplicates.** In the 50 groups the Duplicates tab returns, 0 had the same name twice and 49 were different people at the same school sharing its landline. No data was changed. Recommendation: count a shared phone as a duplicate only when it's a mobile number or the names also match. That's a business rule for you to decide.
- On 11 Dec, property history grew by about 25,000 entries (roughly one per contact), consistent with a bulk edit that day. Old events are cleaned up after 30 days by the daily cron. No action needed.

---

## 3. Feature-by-feature report

| Feature | Expected | Actual | Result | Fix |
|---|---|---|---|---|
| Sign in (email + password) | Wrong password refused; temporary password forces a change; admin can reset a rep | As expected | 8/8 pass | Test made to wait out the rate-limit window (I-6) |
| Sign-in rate limit | Per person, 3 tries / 10 s | Per address, but simultaneous requests could slip through (old storage) | Pass after fix | I-2 |
| Leads and contacts: create, search, edit, assign | Saved to the database and shown back | As expected | 14/14 user flows | — |
| Qualify lead → deal stage, close as won | Asks for amount and date | As expected | Pass | — |
| Tasks and follow-ups | Create, schedule, complete | As expected | Pass | — |
| Filter, sort, paginate | Correct results on 25k rows | As expected; list loads in about 1 s | Pass | — |
| Associations (contact ↔ school) | Shown both ways | As expected | Pass | — |
| Form validation and error states | Clear message; "Try again" on failure | As expected | Pass | — |
| Role permissions | Reps can't edit others' records or open admin areas; read-only can't write | All 9 refusals correct; 0 server errors | Pass | — |
| Dashboard | Real CRM numbers, not placeholders | Every card and chart comes from the API (no mock data found) | Pass | — |
| Data quality and duplicates | Review first; merge admin-only | As expected; merge refused for reps | Pass | Phone rule recommendation above |
| Database health page | Accurate status | Showed a false "critical" and 73 false index warnings | Pass after fix | I-3, I-4 |
| Import | Needs the import permission | Reps refused (403) | Pass | — |
| Export | Admin or permitted only | 1.3 s for 25k rows | Pass | — |
| Unknown address | Branded "not found" | Showed plain default 404 page | Pass after fix | I-8 |
| REVHUB Google Sheet | Nightly backup + live sync | Nightly green every night; live sync waiting on your Google authorisation | Partial | Needs you (§8) |

---

## 4. Issues found

| ID | Severity | Issue | Root cause | Files | Resolution |
|---|---|---|---|---|---|
| I-1 | **HIGH** | 111 known vulnerabilities in production dependencies (2 critical, 40 high) | Outdated packages: better-auth 1.3.34, NestJS 11.1.6, nodemailer 6/7, drizzle 0.44, multer, path-to-regexp, postcss, others | `apps/*/package.json`, `packages/db/package.json`, `pnpm-workspace.yaml`, lockfile | Upgraded and pinned; **111 → 5**. The 5 left are an optional test runner Better Auth pulls in, never loaded in production. Neither critical advisory applied to Rev Hub (2FA and OIDC provider aren't used); sign-up is disabled, which blocks the Google auto-link takeover |
| I-2 | **HIGH** | After the upgrade, the sign-in limit could have put **every user in one shared bucket** (3 sign-ins per 10 s company-wide) | Better Auth 1.7 rejects an `x-forwarded-for` that holds several addresses; traffic passes web → api proxy | `apps/api/src/client-ip.ts` (new), `main.ts`, `auth.ts` | One client address is stamped on every request and always overwritten, so callers can't fake it. Same choice as 1.3 made, so no behaviour change. Rate-limit storage made atomic (one Postgres statement): 10 simultaneous attempts let exactly 3 through |
| I-3 | MEDIUM | Production health page reports **"critical: migration differs"** | Health check ignores the earlier 0007 checksum that the migrator deliberately accepts | `packages/db/src/hygiene.ts`, `migrate.ts` | Uses the same accepted list. Test proves a real change is still critical |
| I-4 | MEDIUM | Process crash when Neon closes an idle database connection | No `error` listener on the connection pool, so Node treats the error as unhandled and exits | `packages/db/src/client.ts` | Listener added; the pool replaces the connection. Test kills an idle connection: fails without the fix, passes with it |
| I-5 | LOW | 73 foreign keys flagged "without index"; status stuck at "degraded" | Check was stricter than useful; 30 keys truly had no index (small tables) | `hygiene.ts`, `migrations/0010_audit_indexes.sql` | Check refined; 31 additive indexes; 0 remain |
| I-6 | LOW | Sign-in test failed after the upgrade | Test signs in 4 times in 10 s from one address; old version skipped limits locally | `e2e/password-sign-in.mjs` | Test waits out the window. The app is correct |
| I-7 | LOW | Row checkboxes 16 px and edit pencils 18 px: hard to tap on phones | Desktop sizes on touch screens | `apps/web/app/globals.css` | Touch screens only: 22 px and 32 px; desktop unchanged |
| I-8 | LOW | Unknown addresses showed the unbranded default 404 | No root not-found page | `apps/web/app/not-found.tsx` (new) | Branded page |
| I-9 | LOW | Health page said "Local Windows Server" on any local computer | Label assumed Windows | `settings/hygiene/page.tsx` | "Local computer" |
| I-10 | INFO | 4,007 phone "duplicate" groups | School landlines shared by staff | — | Recommendation only (§2) |

Files changed: 22 (listed in commit `cdc936f`). No existing record was changed or deleted anywhere.

---

## 5. Performance report

| Area | Measurement | Notes |
|---|---|---|
| Production page load | Home page 0.6 s total, 29 ms to first byte | Chrome navigation timing |
| Production API | CRUD calls 159–202 ms; health page 563 ms | Round trip from India to Singapore region |
| Local, 25k contacts | Every page ≤ 1.1 s; contacts list 25 ms API; data-quality summary 205–385 ms warm (2.2 s only on a cold first call); export 1.3 s | No query over 150 ms in the Postgres slow-query log |
| Bundle size | Largest page 139 kB JS on first load; shared 103 kB | Lean; no change needed |
| Optimisation done | 31 indexes (I-5). Nothing else had a measurable benefit | Following your "only where measurable" rule |

---

## 6. Security report

**Verified good:**
- Every API route is private unless deliberately public. The public ones: three health checks, unsubscribe (signed token), incoming webhooks (secret address), cron (`CRON_SECRET`), and backup (`BACKUP_KEY`, constant-time check).
- Roles enforced on the server: reps get 403 on users, roles, integrations, audit log and hygiene; can't edit, delete, import or merge others' records; read-only users can't write.
- Production headers present: HSTS, CSP, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy; no `X-Powered-By`.
- Passwords handled by Better Auth (scrypt); account sign-up disabled; sessions 7 days.
- SQL is parameterised (drizzle); raw table names are allow-listed.
- Secrets live in environment variables; none are in the repository or in API responses (backup and sync blank sign-in material).
- The fake-email developer mode refuses to start in production.

**Improved:** I-1 (dependencies), I-2 (atomic, per-person sign-in limit), I-4 (crash).

**Remaining risks:**
1. **Office sign-ins share one limit.** If the team works behind one office internet address, sign-in allows 3 tries per 10 s for that address. That's unchanged from today. If people get "too many requests" at shift start, raise the sign-in rule.
2. **Client address on Vercel not yet observed.** After deploy, check that the login log shows people's own addresses, not one Vercel address (Settings → Database health → logs).
3. 5 remaining advisories in an unused test-runner chain (Better Auth optional dependency).
4. Next.js 16 is out; Rev Hub is on the latest 15.5 release, which is supported. A major-version move is a separate project.

---

## 7. Test results

**Passed (executed):**

| Suite | Result |
|---|---|
| API unit + integration tests | 291 passed, 1 skipped (pre-existing skip), run twice, 0 unhandled errors |
| Database package tests | 14 passed |
| Lint, typecheck (3 packages), production build | Clean |
| User flows (Playwright, production build, 25k contacts) | 14/14 |
| Sign-in flow (Playwright) | 8/8 |
| CRUD and persistence with direct SQL | 14/14 |
| Pages × 3 screen sizes | 87/87 clean; the 3 "not found" checks show the branded page |
| No-sign-in sweep (153 routes) | 147 refused; 6 public as designed; 0 server errors |
| Permission refusals (rep, read-only) | 9/9 |
| Production: health, headers, live CRUD, contacts page console | All passed |
| Dependency scan | 111 → 5 (test-only) |

**Failed:** none at the end. Two intermittent failures (one user flow, one unhandled error at test teardown) passed on re-run; the teardown error led to finding I-4.

**Blocked:**
- REVHUB live sync: waiting on your Google authorisation in the Apps Script editor.
- Point-in-time restore on Neon: needs the Neon console.
- A full restore of a nightly backup into a scratch database: never run on live data. A test exists for the restore code.

**Not executed:**
- Load test with many users at once.
- Live email sending (avoided, so nothing went out to real contacts).
- Google sign-in (not set up locally; production setting not visible to me).
- Every production page in the browser (contacts page and all APIs checked live; every page checked locally at production scale).
- Physical tablets and phones (emulated sizes and touch used instead).

---

## 8. Final system status

**OPERATIONAL WITH WARNINGS**

| Verified (evidence above) | Not verified |
|---|---|
| Live site, API and database connected | Fixes in production (awaiting your approval to deploy) |
| Live data saves, persists, updates and deletes | Client addresses on Vercel after deploy |
| Roles and sign-in enforced | Neon point-in-time restore setting |
| Every page and flow works at production scale locally | Full restore from a nightly backup |
| Nightly backup to Drive and Sheet green every night | REVHUB live sync (awaiting your authorisation) |

**What's needed from you:**
1. **Approve the deploy**: merge `claude/audit-2026-12-12` into `main` (or tell me to). Vercel then deploys, and migration 0010 adds indexes only. I'll then re-check production's health page and login log.
2. **REVHUB**: in the sheet's Apps Script tab, Review permissions → Allow, then run `turnOnLiveSyncFromEditor`. Do it before 2 AM, because the nightly backup also needs it.
3. **Neon console**: confirm point-in-time restore (history retention) on the production branch.
4. **Decide** the duplicate-phone rule (§2).
5. The test contact "ZZ Audit Test — delete me" is in the recycle bin; empty it when convenient.
